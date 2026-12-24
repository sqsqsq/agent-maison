import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureDir, featureFilePath } from '../../config';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { checkCanonicalChangeUnit } from '../../scripts/check-change-unit';
import { deriveChangeUnitFeatureId, loadCanonicalChangeUnit, asChangeUnitArtifact } from '../../scripts/utils/change-unit-path';
import { observeChangeUnitCompletion } from '../../scripts/utils/change-unit-completion';
import { deriveChangeUnitReadySet } from '../../scripts/utils/change-unit-ready-set';
import { resolveComponentClosureInputs } from '../../scripts/utils/component-closure-inputs';
import { evaluateComponentClosure } from '../../scripts/utils/component-closure-validator';
import { readExtensionQuery } from '../../scripts/utils/extension-read';
import { writeCanonicalComponentClosure } from '../../scripts/check-component-closure';
import { assessFeature } from '../../scripts/utils/feature-assessment';
import { independentCallFailure, initialDesignDeliveryLines, projectInitialDesignDelivery, writeInitialDesignGoalReport } from '../../scripts/utils/initial-design-delivery';
import { capturePhaseInvocationSnapshot, invocationWriteConflicts, phaseWriteWindows } from '../../scripts/utils/phase-write-boundary';
import { STEPS_FILE_CONTRACT } from '../../scripts/utils/adhoc-derive-helpers';
import { namedStepReportDir } from '../../scripts/utils/standalone-report-dir';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest, isInitialDesignManifest, loadGoalRunManifestFromRun } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import type { IndependentDesignComparison } from '../../scripts/utils/independent-request-observations';
import { readRequestExecutionInputs, rebuildableSource } from '../../scripts/utils/request-execution-inputs';
import { constructionAuthorDomains } from '../../scripts/goal-phase-runtime';
import { namedRequestPaths } from '../../scripts/utils/request-intake';
import { currentWorkUnitFiles, issuedToolOutputs, prepareWorkUnitSelection, requestedUnitTestWrites, runWorkUnitTool, unitTestModules, workUnitSelectionProblems, workUnitToolCurrent, workUnitToolDir, workUnitUtExecutedFiles, type WorkUnitToolObservation, type WorkUnitToolOperation } from '../../scripts/utils/work-unit-tools';
import { extractDerivedPlanCases, parsePlannedStepsFromCell, renderRequestDevicePlan, requestDevicePlanProblems } from '../../scripts/utils/derived-hylyre-plan';
import { authorCandidateChanged, authorChanges, authorToolTargets, captureWorkUnitCandidate, captureWorkUnitCandidateFacts, fixedWorkUnitToolTargets, ignoredWorkUnitProducts, readCurrentWorkUnitTools, readWorkUnitAuthorityObservations, readWorkUnitCompletion, readWorkUnitExpectations, workUnitDeviceScreenshots, workUnitKnowledgeChanges, type QualityDefect, type WorkUnitEvidenceResult, type WorkUnitExpectation } from '../../scripts/utils/work-unit-completion';
import { renderUtCaseLocations } from '../../scripts/utils/work-unit-ut-view';
import { refreshRequirementHome, renderRequirementHome, requirementHomePath } from '../../scripts/utils/requirement-home';
import { runWorkUnitConstruction } from '../../scripts/utils/work-unit-construction';
import { DSH_CONTEXT_WINDOW_REBUILD_REASON } from '../../scripts/utils/agent-invoke';
import { CONSTRUCTION_PRODUCT_DOMAIN_SOURCE, workUnitMayWritePath, type PhaseWriteBoundaryResolution } from '../../scripts/utils/repair-responsibility';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import type { CaseResultV1 } from '../../scripts/utils/hylyre-result-protocol';
import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import { runWorkUnitFixture as run, recordFixtureTool as counterpart } from '../utils/work-unit-tool-fixture';
import { fixture as typedBlueprintFixture } from './blueprint-skill-projection.unit.test';
import { retainChangeUnitConstructionMapping } from '../../scripts/utils/blueprint-skill-projection';
import { fixtureConstructionMapping, runtimeConstruction } from './component-closure.unit.test';
import * as closureChecks from '../fixtures/component-blueprint/valid/test/ledger/closure.test';
import { putPlugin } from './extension-test-fixture';
import { readExtensionVerifierKnowledge } from '../../scripts/utils/extension-runtime';
import { oneLayer } from '../utils/architecture-fixture';

const OBSERVATIONS = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
const EXPECTED: WorkUnitExpectation = {
  source_ref: 'doc/requirement.md#failure', initial_state: '已有卡', action: '触发失败并点完成', expected_result: '显示 AddCardEntryPage',
  close_condition: '一次完成看到添加卡片页，再返回到首页，原卡仍在',
};
const SEARCH: WorkUnitExpectation = { ...EXPECTED, source_ref: 'doc/requirement.md#search', action: '输入关键词', expected_result: '显示匹配项' };
const COMBINATION: WorkUnitExpectation = { ...EXPECTED, source_ref: 'doc/requirement.md#combination', action: '跨单元打开列表并实际添加卡片' };

function write(file: string, content: string | Buffer): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function digest(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

/** Process-transport request original and its existing event binding, as consumed by production readback. */
function issuedAuthor(unit: ReturnType<typeof run>, id: string, targets: string[],
  otherDomains: PhaseWriteBoundaryResolution['domains'] = [], runId = unit.runId,
  extraContext: Record<string, unknown> = {}) {
  const phase = 'work-unit-author';
  const write_boundary: PhaseWriteBoundaryResolution = { projectRoot: unit.root, feature: unit.feature,
    executionRole: 'author', protectedRoots: [], phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
    domains: [...targets.map(file => ({ owner: phase, path: file, kind: 'source' as const, match: 'exact' as const,
      source: CONSTRUCTION_PRODUCT_DOMAIN_SOURCE })), ...otherDomains] };
  const requestPath = `phases/${phase}/${id}/request-e1.json`;
  const bytes = JSON.stringify({ invoke_id: id, context: { ...extraContext, phase, feature: unit.feature, runId, runDir: unit.dir,
    projectRoot: unit.root }, write_boundary, snapshot_options: { wholeProject: true }, pre_snapshot: capturePhaseInvocationSnapshot(write_boundary, { wholeProject: true }) });
  const file = path.join(unit.dir, requestPath);
  write(file, bytes);
  unit.emit({ type: 'agent_invoke_start', phase, invoke_id: id, handoff_request: { path: requestPath, sha256: digest(bytes) } });
  return { file, write_boundary, bytes };
}

export function verified(unit: ReturnType<typeof run>, id: string, results: WorkUnitEvidenceResult[], operations: string[] = ['testing'], options?: {
  expected?: WorkUnitExpectation[]; untrustedEventRows?: WorkUnitEvidenceResult[]; copyInsteadOfNative?: WorkUnitEvidenceResult[];
  review?: object; openDefects?: QualityDefect[]; corrections?: object[]; session?: string; rebuiltFrom?: string; rebuildReason?: string;
  selection?: true; selectedTools?: object | object[]; expectationNumbers?: number[];
  available?: WorkUnitToolOperation['operation'][];
  authorUnavailable?: Array<{ expectation: number; attempted: string; reason: string }>;
  nativeContext?: { adapter: string; adapterModel?: string };
  extension_verifier_knowledge?: unknown;
  knowledgeChanges?: { signed: unknown; reply: object[] };
}): void {
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId);
  const expected = options?.expected ?? readWorkUnitExpectations(unit.root, unit.feature, unit.runId).expectations;
  const encoded = (rows: WorkUnitEvidenceResult[]) => JSON.stringify({ results: rows.map(result => {
    const at = expected.findIndex(item => item.action === result.expectation.action);
    return { ...result, expectation: options?.expectationNumbers?.[at] ?? at };
  }), ...(options?.review ? { review: options.review } : {}), ...(options?.corrections ? { corrections: options.corrections } : {}),
    ...(options?.knowledgeChanges ? { knowledge_changes: options.knowledgeChanges.reply } : {}),
    ...(options?.selectedTools ? { tools: options.selectedTools } : {}) });
  const phase = 'work-unit-verifier';
  const requestPath = `phases/${phase}/${id}/request-e1.json`;
  const request = JSON.stringify({ invoke_id: id, context: {
    feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase, adapter: options?.nativeContext?.adapter ?? 'codex',
    ...(options?.nativeContext ? { adapterModel: options.nativeContext.adapterModel, attemptId: id, projectRoot: unit.root, frameworkRoot: resolveProbeFrameworkRoot(unit.root),
      reportDir: path.relative(unit.root, unit.dir).split(path.sep).join('/'), owner: { run_id: unit.runId, owner_id: 'fixture-owner', epoch: 1, kind: 'process' } } : {}),
    workInput: { material: { segments: [{ candidate_sha256: candidate, required_operations: operations, expectations: expected, tools: [...unit.tools.values()],
      ...(options?.available ? { available_operations: options.available } : {}),
      ...(options?.selection ? { selection: true } : {}),
      ...(options?.authorUnavailable ? { author_unavailable: options.authorUnavailable } : {}),
      ...(options?.expectationNumbers ? { expectation_numbers: options.expectationNumbers } : {}),
      ...(options && 'extension_verifier_knowledge' in options ? { extension_verifier_knowledge: options.extension_verifier_knowledge } : {}),
      ...(options?.knowledgeChanges ? { knowledge_changes: options.knowledgeChanges.signed } : {}),
      ...(options?.openDefects ? { open_defects: options.openDefects } : {}) }] } },
  }, write_boundary: { executionRole: 'verifier' } });
  if (options?.rebuiltFrom) {
    const failedId = `${id}-resume`;
    const failedPath = `phases/${phase}/${failedId}/request-e1.json`;
    const failed = JSON.parse(request);
    failed.invoke_id = failedId;
    failed.context.provider_session_id = options.rebuiltFrom;
    const original = JSON.stringify(failed);
    write(path.join(unit.dir, failedPath), original);
    unit.emit({ type: 'agent_invoke_start', phase, invoke_id: failedId, handoff_request: { path: failedPath, sha256: digest(original) } });
    unit.emit({ type: 'agent_invoke_end', phase, invoke_id: failedId, status: 'waiting', exit_code: 1,
      nativeSessionRebuildReason: options.rebuildReason ?? 'provider_session_not_found' });
  }
  write(path.join(unit.dir, requestPath), request);
  unit.emit({ type: 'agent_invoke_start', phase, invoke_id: id, handoff_request: { path: requestPath, sha256: digest(request) } });
  unit.emit({ type: 'agent_invoke_end', phase, invoke_id: id, provider_session_id: options?.session ?? `native-independent-${id}`, status: 'passed',
    exit_code: 0, readonly_enforced: true, completion_observed: true });
  const resultPath = `phases/${phase}/${id}/construction-output.txt`;
  const native = encoded(results);
  const output = options?.copyInsteadOfNative ? encoded(options.copyInsteadOfNative) : native;
  write(path.join(unit.dir, `phases/${phase}/${id}/design-result.json`), JSON.stringify({ outcome: { invokeId: id, ok: true, output: native } }));
  write(path.join(unit.dir, resultPath), output);
  unit.emit({ type: 'work_unit_evidence', phase, invoke_id: id, candidate_sha256: candidate,
    original: { path: resultPath, sha256: digest(output) }, ...(options?.untrustedEventRows ? { results: options.untrustedEventRows } : {}) });
}

function room(items: WorkUnitExpectation[], body: (root: string) => void,
  ownership: IndependentDesignComparison['ownership'] = [], sourceText?: string): void {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-work-unit-proof-')));
  const expectationReader = OBSERVATIONS.readIndependentRequestExpectations;
  const comparisonReader = OBSERVATIONS.readIndependentDesignComparison;
  try {
    Object.assign(OBSERVATIONS, {
      readIndependentRequestExpectations: () => ({ items, sources: sourceText === undefined ? [] :
        [{ source_ref: items[0].source_ref, sha256: digest(sourceText), text: sourceText }], interpretations: [], invokeId: 'request-proof', providerSessionId: 'independent-source' }),
      readIndependentDesignComparison: () => ({ ownership, findings: [] }),
    });
    write(path.join(root, 'doc/requirement.md'), sourceText ?? items.map(item => item.expected_result).join('\n'));
    write(path.join(root, 'src/index.ets'), 'export const target = "AddCardEntryPage";\n');
    write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
    body(root);
  } finally {
    Object.assign(OBSERVATIONS, { readIndependentRequestExpectations: expectationReader, readIndependentDesignComparison: comparisonReader });
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const proven = (expectation: WorkUnitExpectation, evidence: string[]): WorkUnitEvidenceResult => ({
  expectation, status: 'satisfied', actual: expectation.expected_result, evidence,
});

const fact = (file: string, locator = '/observation') => `${file}#${locator}`;

function signedScreenText(unit: ReturnType<typeof run>, invokeId: string, outcome: 'passed' | 'failed' | 'blocked' = 'passed', selection?: WorkUnitToolOperation,
  target = 'src/index.ets') {
  const action = (index: number) => ({ index, kind: 'touch', role: 'action', device_session: true,
    outcome: { status: 'passed', observation: { kind: 'action', operation: 'touch', performed: true } } });
  const last = outcome === 'passed' ? action(1) : { ...action(1), device_session: outcome !== 'blocked', outcome: outcome === 'failed'
    ? { status: 'failed', failure: { domain: 'selector', code: 'selector.not_found' } }
    : { status: 'blocked', cause: { type: 'infrastructure', code: 'infrastructure.device_unavailable' } } };
  const steps = selection ? [action(0), { index: 1, kind: 'wait_for', role: 'assertion', device_session: true,
    outcome: { status: 'passed', observation: { kind: 'assertion', assertion_type: 'presence', matched: true } } }] : [action(0), last];
  const lastAction = selection ? 1 : 2;
  const files = (dir: string) => ['case-result.json', 'before-ui-texts.txt', 'ui-texts.txt', 'notes.txt', 'request-steps.json']
    .map(name => `${dir}/${name}`);
  const locator = counterpart(unit, invokeId, 'testing', { operation: 'observe' }, outcome === 'passed', [target], undefined, {
    selection, checks: original => {
      const [trace, before, after, notes, input] = files(path.posix.dirname(original));
      return [{ id: 'request_device_native', status: outcome === 'passed' ? 'PASS' : 'FAIL', affected_files: [trace, before, after, notes, input],
        structured: { request_device_case: { tc_id: 'TC-1' }, request_device_case_source: { original: trace },
          request_device_screen_facts: { last_action: { step: lastAction }, before: [before], after: [after] } } }];
    },
  }, { 'case-result.json': JSON.stringify({ id: 'TC-1', expected_check_mode: 'disabled_by_flag', steps }),
    'before-ui-texts.txt': 'Text\t[0,0][10,10]\t旧状态\n',
    'ui-texts.txt': '\nText\t[0,0][10,10]\t当前记录\nText\t[0,10][10,20]\t操作结果\n\n',
    'notes.txt': '独立于单屏观测的文字\n', 'request-steps.json': JSON.stringify(selection?.device_plan?.[0].steps ?? [{ touch: { by_id: 'record' } }, { touch: { by_id: 'confirm' } }]) });
  const [trace, before, after, notes, input] = files(path.posix.dirname(locator));
  return { trace, before, after, notes, input, full: `${after}#L2-L3`, step: (i: number) => `${trace}#/steps/${i}` };
}

export const assemblyPlan = 'test/ledger/assembly-plan.md';
const alternateAssemblyPlan = 'test/ledger/alternate-plan.md';
export const caseIds = new Map(Object.keys(closureChecks).map((name, index) => [name, `TC-${String(index + 1).padStart(3, '0')}`]));

function replaceAssemblyRefs(value: string): string {
  return value.replace(/test\/ledger\/closure\.test\.ts#(\w+)/g, (match, name) => caseIds.has(name) ? `${assemblyPlan}#${caseIds.get(name)}` : match);
}

export function typedAssembly(root: string, bindRequest?: (design: ReturnType<typeof YAML.parse>) => void,
  adjustUnit?: (unit: ReturnType<typeof asChangeUnitArtifact>) => void) {
  const fixture = typedBlueprintFixture(root);
  const blueprint = 'ledger-app-blueprint';
  for (const id of ['ledger-recovery', 'ledger-summary']) fs.unlinkSync(path.join(root, 'doc/features', blueprint, id, 'change-unit.yaml'));
  const artifact = (id: string) => loadCanonicalChangeUnit(root, blueprint, id);
  const design = YAML.parse(fs.readFileSync(fixture.blueprintFile, 'utf8'));
  const runtime = design.design_views.find((view: { view_id: string }) => view.view_id === 'runtime');
  const owner = asChangeUnitArtifact(artifact('ledger-refresh').changeUnit);
  const { design_ref: _derived, ...state } = runtimeConstruction(design, owner.design_refs.find(ref => ref.target.kind === 'flow'));
  runtime.runtime_data_flows[0].contracts = { state_management: [state] };
  delete design.review_summary.questioning;
  bindRequest?.(design);
  write(fixture.blueprintFile, replaceAssemblyRefs(YAML.stringify(design)));
  fixture.bind();
  const current = asChangeUnitArtifact(artifact('ledger-refresh').changeUnit).component_blueprint_ref;
  const second = artifact('ledger-consumer');
  const consumer = asChangeUnitArtifact(second.changeUnit);
  for (const ref of [consumer.component_blueprint_ref, ...consumer.design_refs, ...consumer.touches.map(touch => touch.design_ref)]) {
    ref.artifact_sha256 = current.artifact_sha256;
    ref.source_fingerprint = current.source_fingerprint;
  }
  for (const predicate of consumer.target_predicates) predicate.verification_refs.push('acceptance:AC-1');
  write(second.canonicalPath, YAML.stringify(consumer));
  const canonical = YAML.parse(fs.readFileSync(fixture.blueprintFile, 'utf8'));
  for (const id of ['ledger-refresh', 'ledger-consumer']) {
    const loaded = artifact(id);
    const unit = asChangeUnitArtifact(loaded.changeUnit);
    adjustUnit?.(unit);
    const feature = deriveChangeUnitFeatureId(blueprint, id);
    const mapping = YAML.parse(replaceAssemblyRefs(YAML.stringify(fixtureConstructionMapping(unit))));
    retainChangeUnitConstructionMapping(unit, canonical, mapping);
    write(loaded.canonicalPath, YAML.stringify(unit));
    for (const projection of ['contracts.yaml', 'acceptance.yaml', 'use-cases.yaml']) fs.rmSync(featureFilePath(root, feature, projection), { force: true });
  }
  const header = '## 测试用例\n\n| 用例编号 | 用例名称 | 测试步骤 | 预期结果 |\n| --- | --- | --- | --- |\n';
  for (const [file, expected] of [[assemblyPlan, '当前正式组合可观察'], [alternateAssemblyPlan, '其他计划的预期可观察']]) {
    write(path.join(root, file), header + [...caseIds].map(([name, id]) => `| ${id} | ${name} | {"wait_for":{"by_id":"tab_wallet","timeout":3}} | ${expected} |`).join('\n') + '\n');
  }
  write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] },
    modules: [{ name: 'ledger', srcPath: './src/ledger' }, { name: 'checks', srcPath: './test/ledger' }] }));
  return blueprint;
}

const cases = [{
  name: 'candidate Git discovery preserves ancestor, gitfile, overrides and unreadable metadata',
  body() {
    room([EXPECTED], root => {
      const fixture = (projectRoot: string) => {
        write(path.join(projectRoot, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Fixture',
          project_profile: { name: 'generic' }, architecture: oneLayer() }));
        write(path.join(projectRoot, 'src/visible.ts'), 'ready\n');
        write(path.join(projectRoot, 'src/ignored.ts'), 'ready\n');
        write(path.join(projectRoot, '.gitignore'), '/src/ignored.ts\n');
        const unit = run(projectRoot, 'git-discovery', 'root-1');
        return () => captureWorkUnitCandidate(projectRoot, unit.feature, unit.runId);
      };
      const checkIgnored = (projectRoot: string, candidate: () => string) => {
        const before = candidate();
        write(path.join(projectRoot, 'src/ignored.ts'), 'ignored change\n');
        assert.equal(candidate(), before);
        write(path.join(projectRoot, 'src/visible.ts'), 'visible change\n');
        assert.notEqual(candidate(), before);
      };
      const parent = path.join(root, 'parent');
      fs.mkdirSync(parent);
      execFileSync('git', ['init', '-q'], { cwd: parent });
      const nested = path.join(parent, 'host');
      const nestedCandidate = fixture(nested);
      const nodeFs = require('node:fs') as { lstatSync: typeof fs.lstatSync };
      const originalLstat = nodeFs.lstatSync;
      nodeFs.lstatSync = ((file: fs.PathLike, ...args: unknown[]) => {
        if (file === path.join(nested, '.git')) throw Object.assign(new Error('unreadable Git marker'), { code: 'EACCES' });
        return (originalLstat as (...input: unknown[]) => unknown)(file, ...args);
      }) as typeof originalLstat;
      try { checkIgnored(nested, nestedCandidate); }
      finally { nodeFs.lstatSync = originalLstat; }
      write(path.join(nested, 'src/ignored.ts'), 'ready\n');
      write(path.join(nested, 'src/visible.ts'), 'ready\n');
      checkIgnored(nested, nestedCandidate);
      execFileSync('git', ['add', '-f', 'src/ignored.ts'], { cwd: nested });
      const tracked = nestedCandidate();
      write(path.join(nested, 'src/ignored.ts'), 'tracked change\n');
      assert.notEqual(nestedCandidate(), tracked, 'a tracked file matching an ignore rule is still a candidate input');

      const gitfile = path.join(root, 'gitfile-host');
      fs.mkdirSync(gitfile);
      execFileSync('git', ['init', '-q', '--separate-git-dir', path.join(root, 'external-git-dir')], { cwd: gitfile });
      assert(fs.lstatSync(path.join(gitfile, '.git')).isFile());
      checkIgnored(gitfile, fixture(gitfile));

      const override = path.join(root, 'override-host');
      const overrideCandidate = fixture(override);
      const oldDir = process.env.GIT_DIR, oldTree = process.env.GIT_WORK_TREE;
      process.env.GIT_DIR = path.join(parent, '.git');
      process.env.GIT_WORK_TREE = override;
      try { checkIgnored(override, overrideCandidate); }
      finally {
        if (oldDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = oldDir;
        if (oldTree === undefined) delete process.env.GIT_WORK_TREE; else process.env.GIT_WORK_TREE = oldTree;
      }
    });
  },
}, {
  name: 'ignored explicit product scope is shared by candidate, actual changes, source evidence and module input binding',
  body() {
    room([EXPECTED, SEARCH], root => {
      write(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Fixture',
        project_profile: { name: 'generic' }, architecture: oneLayer() }));
      clearFrameworkConfigCache();
      const unit = run(root, 'ignored-scope', 'root-1');
      const target = 'src/module/title.ts';
      const ordinary = ['package.json', 'src/example.ts', 'src/other.ts', 'scratch.test.ts'];
      const restricted = ['.env', 'AGENTS.md', 'build/output.ts'];
      const files = [target, ...ordinary, ...restricted];
      for (const file of files) write(path.join(root, file), file === 'package.json' ? '{}' : 'ready\n');
      execFileSync('git', ['init', '-q'], { cwd: root });
      write(path.join(root, '.gitignore'), files.map(file => '/' + file).join('\n') + '\n');
      const userText = '只修改 src/module/title.ts 和 .env 和 AGENTS.md 和 build/output.ts。src/example.ts 只是示例。';
      const userOnly = [...namedRequestPaths(root, userText)].filter(([, row]) => row.write === 'only').map(([file]) => file);
      const phase = 'work-unit-author';
      const domains = constructionAuthorDomains(root, phase, [target, ...ordinary.slice(0, 2), ...restricted, 'src'],
        ['src'], [{ path: 'scratch.test.ts', match: 'exact' }], undefined, userOnly);
      const candidate = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const changes = () => {
        const events = loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
        const scope = () => ignoredWorkUnitProducts(root, unit.feature, unit.runId);
        return { files: [...scope()], writes: authorChanges(root, events, 0, scope), targets: authorToolTargets(root, events, scope) };
      };
      const before = candidate();
      issuedAuthor(unit, 'author-1', [], domains);
      const first = candidate();
      assert.notEqual(first, before);
      assert.deepEqual(changes(), { files: [target], writes: [], targets: [] });
      for (const file of [...ordinary, ...restricted]) write(path.join(root, file), file === 'package.json' ? '{"name":"other"}' : 'unrelated\n');
      assert.equal(candidate(), first, 'ignored defaults, examples, test-only writes, protected and unselected files stay excluded');
      verified(unit, 'unreadable', [proven(EXPECTED, ['.env#L1']), proven(SEARCH, ['src/example.ts#L1'])], []);
      assert.deepEqual(readWorkUnitCompletion(root, unit.feature)?.workUnitResults.map(row => row.status), ['missing_evidence', 'missing_evidence']);
      verified(unit, 'current', [proven(EXPECTED, [target + '#L1']), proven(SEARCH, [target + '#L1'])], []);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      const currentInputs = readRequestExecutionInputs(root, resolveProbeFrameworkRoot(root), 'ut', [target])!;
      assert(currentInputs?.sha256);
      const narrower = issuedAuthor(unit, 'author-2', ['src/index.ets']);
      assert.equal(workUnitMayWritePath(narrower.write_boundary, target), false);
      assert.equal(candidate(), first);
      write(path.join(root, target), 'changed\n');
      unit.emit({ type: 'phase_write_observed', phase, invoke_id: 'author-1',
        owned: files.map(file => ({ path: file, how: 'modified' })) });
      assert.deepEqual(changes(), { files: [target], writes: [{ path: target, how: 'modified' }], targets: [target] });
      assert.notEqual(candidate(), first);
      assert.notEqual(readRequestExecutionInputs(root, resolveProbeFrameworkRoot(root), 'ut', [target])?.sha256, currentInputs.sha256);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      const written = candidate();
      verified(unit, 'modified-current', [proven(EXPECTED, [target + '#L1']), proven(SEARCH, [target + '#L1'])], []);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      fs.unlinkSync(path.join(root, target));
      const missing = candidate();
      assert.notEqual(missing, written);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      assert.deepEqual(changes().targets, []);
      write(path.join(root, target, 'other.ts'), 'unselected source\n');
      write(path.join(root, target, '.env'), 'NEUTRAL_FIXTURE=sample\n');
      assert.equal(candidate(), missing, 'an exact ignored file replaced by a directory is still missing');
      write(path.join(root, target, 'other.ts'), 'different unselected source\n');
      write(path.join(root, target, '.env'), 'NEUTRAL_FIXTURE=other\n');
      assert.equal(candidate(), missing);
      assert.deepEqual(changes().targets, [], 'a changed file is not a directory tool target');
      const fixedTargets = () => fixedWorkUnitToolTargets(root, [target], () => ignoredWorkUnitProducts(root, unit.feature, unit.runId));
      assert.deepEqual(currentWorkUnitFiles(root, fixedTargets()), [], 'the actual fixed tool scope cannot recurse a replaced ignored product file');
      verified(unit, 'unselected-descendants', [proven(EXPECTED, [target + '/other.ts#L1']),
        proven(SEARCH, [target + '/.env#L1'])], []);
      assert.deepEqual(readWorkUnitCompletion(root, unit.feature)?.workUnitResults.map(row => row.status), ['missing_evidence', 'missing_evidence']);
      fs.unlinkSync(path.join(root, target, 'other.ts'));
      fs.unlinkSync(path.join(root, target, '.env'));
      fs.rmdirSync(path.join(root, target));
      write(path.join(root, target), 'changed\n');
      assert.equal(candidate(), written);
      assert.deepEqual(currentWorkUnitFiles(root, fixedTargets()), [target]);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
    });
  },
}, {
  name: 'ignored explicitly named rebuildable source and opaque profile input remain outside the candidate exception',
  body() {
    room([EXPECTED], root => {
      write(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Fixture',
        project_profile: { name: 'hmos-app' }, architecture: oneLayer() }));
      clearFrameworkConfigCache();
      const module = 'src/module';
      const generated = module + '/BuildProfile.ets';
      const opaque = 'build-profile.json5';
      write(path.join(root, opaque), JSON.stringify({ app: { products: [{ name: 'default' }],
        signingConfigs: [{ name: 'fixture', type: 'HarmonyOS', material: { storeFile: 'fixture-only.p12', storePassword: 'neutral-fixture' } }] },
        modules: [{ name: 'module', srcPath: './' + module }] }));
      write(path.join(root, 'hvigorfile.ts'), "import { appTasks } from '@ohos/hvigor-ohos-plugin';\nexport default { system: appTasks, plugins: [] }\n");
      write(path.join(root, module, 'hvigorfile.ts'), "import { harTasks } from '@ohos/hvigor-ohos-plugin';\nexport default { system: harTasks, plugins: [] }\n");
      write(path.join(root, module, 'src/main/module.json5'), '{"module":{"type":"har"}}');
      write(path.join(root, module, 'oh-package.json5'), '{"version":"1.0.0"}');
      const template = [
        "export const HAR_VERSION = '1.0.0';", "export const BUILD_MODE_NAME = 'debug';", 'export const DEBUG = true;',
        "export const TARGET_NAME = 'default';", 'export default class BuildProfile {',
        '  static readonly HAR_VERSION = HAR_VERSION;', '  static readonly BUILD_MODE_NAME = BUILD_MODE_NAME;',
        '  static readonly DEBUG = DEBUG;', '  static readonly TARGET_NAME = TARGET_NAME;', '}',
      ].join('\n');
      write(path.join(root, generated), template);
      assert(rebuildableSource(root)(generated));
      execFileSync('git', ['init', '-q'], { cwd: root });
      write(path.join(root, '.gitignore'), '/' + generated + '\n/' + opaque + '\n');
      const unit = run(root, 'ignored-generated', 'root-1');
      const candidate = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const before = candidate();
      issuedAuthor(unit, 'author-1', [], constructionAuthorDomains(root, 'work-unit-author',
        [generated, opaque], ['src'], [], undefined, [generated, opaque]));
      const eligible = () => ignoredWorkUnitProducts(root, unit.feature, unit.runId);
      assert.deepEqual([...eligible()], []);
      assert.equal(candidate(), before);
      verified(unit, 'prohibited-sources', [proven(EXPECTED, [generated + '#L1', opaque + '#/app/products/0/name'])], []);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      unit.emit({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'author-1',
        owned: [generated, opaque].map(file => ({ path: file, how: 'modified' })) });
      assert.deepEqual(authorChanges(root, loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')), 0, eligible), []);
      write(path.join(root, generated), template + "\nexport const CUSTOM = 1;\n");
      assert.equal(rebuildableSource(root)(generated), false);
      assert.deepEqual([...eligible()], [generated]);
      assert.notEqual(candidate(), before);
      assert.deepEqual(authorChanges(root, loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')), 0, eligible),
        [{ path: generated, how: 'modified' }]);
    });
  },
}, {
  name: 'signing already declared build inputs does not change a candidate while a new missing product target does',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'signed-defaults', 'root-1');
      const candidate = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.equal(fs.existsSync(path.join(root, 'package.json')), false);
      assert.equal(fs.existsSync(path.join(root, 'tsconfig.json')), false);
      const before = candidate();
      verified(unit, 'previous-judgment', [proven(EXPECTED, ['src/index.ets#L1'])], []);
      assert.equal(read().completionEligible, true);
      issuedAuthor(unit, 'author-1', ['package.json', 'tsconfig.json']);
      assert.equal(candidate(), before, 'signing absent paths already covered by the build scope does not replace the product');
      assert.equal(read().completionEligible, true);
      write(path.join(root, 'package.json'), '{"name":"fixture"}\n');
      const created = candidate();
      assert.notEqual(created, before);
      assert.equal(read().completionEligible, false);
      issuedAuthor(unit, 'author-existing-default', ['package.json']);
      assert.equal(candidate(), created);
      verified(unit, 'created-judgment', [proven(EXPECTED, ['src/index.ets#L1'])], []);
      assert.equal(read().completionEligible, true);
      write(path.join(root, 'package.json'), '{"name":"fixture","version":"1.0.0"}\n');
      assert.notEqual(candidate(), created);
      assert.equal(read().completionEligible, false);
      fs.unlinkSync(path.join(root, 'package.json'));
      assert.equal(candidate(), before);
      assert.equal(read().completionEligible, true);
      assert(read().workUnitResults[0].evidence.some(ref => ref.includes('previous-judgment/')));
      assert(!read().workUnitResults[0].evidence.some(ref => ref.includes('created-judgment/')));
      issuedAuthor(unit, 'author-2', ['new.py']);
      const missing = candidate();
      assert.notEqual(missing, before, 'a new missing product target changes the original scope');
      assert.equal(read().completionEligible, false);
      write(path.join(root, 'new.py'), 'ready\n');
      assert.notEqual(candidate(), missing);
      fs.unlinkSync(path.join(root, 'new.py'));
      assert.equal(candidate(), missing);
    });
  },
}, {
  name: '普通施工未绑定窗口仍比较真实文件，只有同次完成的原生写操作证明作者修正',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'ordinary-unbound', 'root-1');
      const { initialDesignRequestOptions } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
      const { prepareDesignRequest } = require('../../scripts/utils/automatic-request') as typeof import('../../scripts/utils/automatic-request');
      const manifest = loadGoalRunManifestFromRun(root, unit.runId, { feature: unit.feature }) as import('../../scripts/utils/goal-manifest').InitialDesignGoalManifest;
      prepareDesignRequest(initialDesignRequestOptions(root, resolveProbeFrameworkRoot(root), manifest));
      const file = 'src/index.ets';
      const before = captureWorkUnitCandidate(root, unit.feature, unit.runId);
      issuedAuthor(unit, 'unbound-author', [file], [], unit.runId, { adapter: 'codex' });
      write(path.join(root, file), 'export const changed = true;\n');
      unit.emit({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'unbound-author', owned: [], observations: [
        { path: file, how: 'modified', owner: 'work-unit-author', roles: [{ kind: 'source' }], window: 'unverified', disposition: 'unattributed' },
      ] });
      unit.emit({ type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: 'unbound-author', status: 'passed', exit_code: 0, completion_observed: true });
      const facts = captureWorkUnitCandidateFacts(root, unit.feature, unit.runId);
      assert.notEqual(facts.sha256, before);
      assert(facts.changesSince?.(0).some(change => change.path === file));
      assert.equal(authorCandidateChanged(root, unit.feature, unit.runId, 'unbound-author', before), false);
      const issued = issuedAuthor(unit, 'unbound-native-author', [file], [], unit.runId, { adapter: 'codex' });
      write(path.join(root, file), 'export const changed = 2;\n');
      const stream = path.join(path.dirname(issued.file), 'agent-events.jsonl');
      write(stream, JSON.stringify({ type: 'item.completed', item: { type: 'file_change', status: 'completed', changes: [{ path: file }] } }) + '\n');
      unit.emit({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'unbound-native-author', owned: [], observations: [
        { path: file, how: 'modified', owner: 'work-unit-author', roles: [{ kind: 'source' }], window: 'unverified', disposition: 'unattributed' },
      ] });
      unit.emit({ type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: 'unbound-native-author', status: 'passed', exit_code: 0, completion_observed: true });
      assert.equal(authorCandidateChanged(root, unit.feature, unit.runId, 'unbound-native-author', facts.sha256), true);
      assert.notEqual(captureWorkUnitCandidate(root, unit.feature, unit.runId), facts.sha256);
      assert.deepEqual(loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')).filter(event => event.type === 'phase_write_observed').map(event => 'owned' in event ? event.owned : undefined), [[], []]);
    });
  },
}, {
  name: 'a signed exact file uses its existing disk spelling without merging unrelated source paths',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'signed-spelling', 'root-1');
      const candidate = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      write(path.join(root, 'main.py'), 'ready\n');
      const equivalent = fs.existsSync(path.join(root, 'Main.py'));
      if (equivalent && process.platform !== 'win32') return;
      if (!equivalent) write(path.join(root, 'Main.py'), 'different file\n');
      const product = equivalent ? 'main.py' : 'Main.py';
      const bytes = fs.readFileSync(path.join(root, product), 'utf8');
      const before = candidate();
      issuedAuthor(unit, 'author-1', ['Main.py']);
      const first = candidate();
      assert.notEqual(first, before);
      write(path.join(root, 'unowned.py'), 'ready\n');
      verified(unit, 'unowned-citations', [proven(EXPECTED, [equivalent ? 'unowned.py#L1' : 'main.py#L1']),
        proven(SEARCH, ['SRC/INDEX.ETS#L1'])], []);
      assert.deepEqual(read().workUnitResults.map(row => row.status), ['missing_evidence', 'missing_evidence']);
      verified(unit, 'signed-citations', [proven(EXPECTED, [product + '#L1']), proven(SEARCH, ['Main.py#L1'])], []);
      assert.deepEqual(read().workUnitResults.map(row => row.status), ['satisfied', 'satisfied']);
      assert(read().workUnitResults.every(row => row.evidence.includes(product + '#L1')));
      assert.equal(read().completionEligible, true);
      assert.equal(authorCandidateChanged(root, unit.feature, unit.runId, 'author-1', before), false);
      if (equivalent) {
        issuedAuthor(unit, 'author-2', ['main.py', 'Main.py']);
        assert.equal(candidate(), first);
      } else {
        write(path.join(root, 'main.py'), 'unrelated change\n');
        assert.equal(candidate(), first);
      }
      write(path.join(root, product), 'changed\n');
      assert.notEqual(candidate(), first);
      assert.equal(read().completionEligible, false);
      fs.unlinkSync(path.join(root, product));
      assert.notEqual(candidate(), first);
      assert.equal(read().completionEligible, false);
      write(path.join(root, product), bytes);
      assert.equal(candidate(), first);
      assert.equal(read().completionEligible, true);
    });
  },
}, {
  name: 'the same project through a directory alias reads its signed root file candidate and invalidates stale completion',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'signed-alias', 'root-1');
      write(path.join(root, 'first.py'), 'ready\n');
      issuedAuthor(unit, 'author-1', ['first.py']);
      verified(unit, 'first-judgment', [proven(EXPECTED, ['first.py#L1'])], []);
      assert.equal(readWorkUnitCompletion(root, unit.feature, unit.runId)?.completionEligible, true);
      const aliasParent = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-signed-alias-'));
      const alias = path.join(aliasParent, 'project');
      try {
        fs.symlinkSync(root, alias, process.platform === 'win32' ? 'junction' : 'dir');
        const physical = captureWorkUnitCandidate(root, unit.feature, unit.runId);
        const read = () => readWorkUnitCompletion(alias, unit.feature, unit.runId);
        assert.equal(captureWorkUnitCandidate(alias, unit.feature, unit.runId), physical);
        assert.equal(read()?.completionEligible, true);
        write(path.join(alias, 'first.py'), 'changed\n');
        assert.notEqual(captureWorkUnitCandidate(alias, unit.feature, unit.runId), physical);
        assert.equal(read()?.completionEligible, false);
        write(path.join(alias, 'first.py'), 'ready\n');
        assert.equal(read()?.completionEligible, true);
      } finally {
        fs.rmSync(aliasParent, { recursive: true, force: true });
      }
    });
  },
}, {
  name: 'signed single request files accumulate across narrowed rounds, preserve exclusions, and do not invent author progress',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'signed-scope', 'root-1');
      const candidate = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const files = ['first.py', 'next.test.py', 'scratch.py', 'unowned/out.py', 'other.py', 'AGENTS.md',
        'build/output.py', '.excluded.py', 'ignored.py'];
      for (const file of files) write(path.join(root, file), 'ready\n');
      execFileSync('git', ['init', '-q'], { cwd: root });
      write(path.join(root, '.gitignore'), 'ignored.py\n');
      const before = candidate();
      const phase = 'work-unit-author';
      issuedAuthor(unit, 'author-1', [files[0], 'build/output.py', 'AGENTS.md', 'ignored.py'], [
        { owner: phase, kind: 'source', source: 'requested unit tests', match: 'exact', path: 'scratch.py' },
        { owner: phase, kind: 'source', source: CONSTRUCTION_PRODUCT_DOMAIN_SOURCE, match: 'prefix', path: 'unowned' },
        { owner: phase, kind: 'source', source: CONSTRUCTION_PRODUCT_DOMAIN_SOURCE, match: 'exact', path: '.excluded.py', excludedPrefixes: ['.excluded.py'] },
      ]);
      const first = candidate();
      assert.notEqual(first, before);
      assert.equal(authorCandidateChanged(root, unit.feature, unit.runId, 'author-1', before), false, 'unchanged signed file is not an author edit');
      write(path.join(root, files[0]), 'changed\n');
      assert.equal(authorCandidateChanged(root, unit.feature, unit.runId, 'author-1', before), true);
      write(path.join(root, files[0]), 'ready\n');
      issuedAuthor(unit, 'other-run', ['other.py'], [], 'root-2');
      for (const file of files.slice(2)) write(path.join(root, file), 'unrelated\n');
      assert.equal(candidate(), first);
      verified(unit, 'first-judgment', [proven(EXPECTED, [files[0] + '#L1'])], []);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      const second = issuedAuthor(unit, 'author-2', [files[1]]);
      assert.equal(workUnitMayWritePath(second.write_boundary, files[0]), false);
      const expanded = candidate();
      assert.notEqual(expanded, first);
      assert.equal(authorCandidateChanged(root, unit.feature, unit.runId, 'author-2', first), false);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false, 'old judgment lacks the newly signed file');
      write(path.join(root, files[0]), 'changed after a narrowed repair\n');
      assert.notEqual(candidate(), expanded, 'the earlier authorized file is still product');
      assert.equal(workUnitMayWritePath(second.write_boundary, files[0]), false, 'candidate membership cannot restore earlier write permission');
      write(path.join(root, files[0]), 'ready\n');
      assert.equal(candidate(), expanded);
      issuedAuthor(unit, 'author-3', [files[1], files[0], files[1]]);
      assert.equal(candidate(), expanded);
      verified(unit, 'expanded-judgment', [proven(EXPECTED, [files[0] + '#L1', files[1] + '#L1'])], []);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      const absent = issuedAuthor(unit, 'author-4', ['new.py']);
      const missing = candidate();
      assert.notEqual(missing, expanded);
      assert.equal(authorCandidateChanged(root, unit.feature, unit.runId, 'author-4', expanded), false);
      write(path.join(root, 'new.py'), 'ready\n');
      assert.notEqual(candidate(), missing);
      fs.unlinkSync(path.join(root, 'new.py'));
      assert.equal(candidate(), missing);
      write(absent.file, 'damaged original');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      assert.match(readWorkUnitCompletion(root, unit.feature)?.workUnitResults[0]?.actual ?? '', /作者签发原件/);
    });
  },
}, {
  name: 'historical tool inputs are time scoped while all current signed product files remain in the candidate',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'signed-operations', 'root-1');
      const candidate = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const tools = () => readCurrentWorkUnitTools(root, unit.feature, unit.runId, loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')), candidate());
      write(path.join(root, 'first.py'), 'ready\n');
      write(path.join(root, 'contract.test.ts'), 'export const check = true;\n');
      issuedAuthor(unit, 'author-1', ['first.py', 'contract.test.ts']);
      verified(unit, 'static-test-only', [proven(EXPECTED, ['contract.test.ts#L1'])], ['ut']);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false, 'a signed delivered test file is not evidence of a UT execution');
      counterpart(unit, 'first-check', 'compile', 'compiled');
      write(path.join(root, 'scratch-check.txt'), 'separate plan\n');
      counterpart(unit, 'another-check', 'ut', 'UT observed', true, ['src/index.ets'], undefined,
        { plan: 'scratch-check.txt', checks: () => [] });
      assert.deepEqual(tools().map(tool => tool.invoke_id), ['first-check', 'another-check']);
      write(path.join(root, 'scratch-check.txt'), 'changed plan\n');
      assert.deepEqual(tools().map(tool => tool.invoke_id), ['first-check']);
      write(path.join(root, 'scratch-check.txt'), 'separate plan\n');
      assert.equal(tools().length, 2);
      write(path.join(root, 'later.py'), 'ready\n');
      issuedAuthor(unit, 'author-2', ['later.py']);
      assert.deepEqual(tools(), [], 'earlier input time is not an earlier product scope');
      counterpart(unit, 'current-check', 'compile', 'now compiled');
      assert.deepEqual(tools().map(tool => tool.invoke_id), ['current-check']);
      write(path.join(root, 'first.py'), 'changed\n');
      assert.deepEqual(tools(), []);
    });
  },
}, {
  name: 'restoring signed bytes retains later counterexamples on those same bytes and never promotes partial evidence',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'signed-verdict', 'root-1');
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      write(path.join(root, 'first.py'), 'ready\n');
      write(path.join(root, 'another.py'), 'bad\n');
      write(path.join(root, 'unowned.py'), 'ready\n');
      issuedAuthor(unit, 'author-1', ['first.py', 'another.py']);
      verified(unit, 'partial', [proven(EXPECTED, ['first.py#L99']), proven(SEARCH, ['unowned.py#L1'])], []);
      assert.deepEqual(read().workUnitResults.map(row => row.status), ['missing_evidence', 'missing_evidence']);
      verified(unit, 'first-read', [proven(EXPECTED, ['first.py#L1']), proven(SEARCH, ['first.py#L1'])], []);
      assert.equal(read().completionEligible, true, 'the simulated verifier missed the bad second file');
      verified(unit, 'later-on-a', [{ ...proven(SEARCH, ['another.py#L1']), status: 'counterexample' }], [], { session: 'independent-later' });
      assert.equal(read().workUnitResults[1].status, 'counterexample');
      write(path.join(root, 'first.py'), 'changed\n');
      verified(unit, 'on-b', [proven(EXPECTED, ['first.py#L1'])], []);
      write(path.join(root, 'first.py'), 'ready\n');
      assert.equal(read().workUnitResults[1].status, 'counterexample');
      assert.equal(read().completionEligible, false);
    });
  },
}, {
  name: 'accepted without stage receipts only if all required current originals really ran',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'open-card', 'root-1');
      verified(unit, 'model-only', [proven(EXPECTED, [])], ['compile', 'ut', 'testing']);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.workUnitResults[0].status, 'missing_evidence');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.verificationComplete, false);
      counterpart(unit, 'build', 'compile', 'source compile passed');
      verified(unit, 'compile-only', [proven(EXPECTED, ['no-such-screen.png#/title'])], ['compile']);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      counterpart(unit, 'ut', 'ut', 'regression assertion passed');
      const packageFile = 'build/under-test.hap';
      write(path.join(root, packageFile), 'original installed package bytes');
      const original = counterpart(unit, 'device', 'testing', 'tapped Complete and observed AddCardEntryPage; Back opens Home', true, ['src/index.ets'], packageFile);
      const expected = proven(EXPECTED, [fact(original)]);
      const missing = { ...expected, status: 'missing_evidence' as const, actual: 'independent identified missing observation' };
      verified(unit, 'forged-event-row', [missing], ['compile', 'ut', 'testing'], { untrustedEventRows: [expected] });
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      verified(unit, 'mismatched-native', [missing], ['compile', 'ut', 'testing'], { copyInsteadOfNative: [expected] });
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      verified(unit, 'wrong-expectation', [expected], ['compile', 'ut', 'testing'], { expected: [{ ...EXPECTED, expected_result: 'another page' }] });
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      verified(unit, 'independent', [expected], ['compile', 'ut', 'testing']);
      const current = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(current.completionEligible, true, current.reasons.join('\n'));
      assert.equal(fs.existsSync(featureFilePath(root, unit.feature, 'feature-completion.json')), false);
      assert.equal(assessFeature(root, unit.feature, {}).complete, true);

      write(path.join(root, packageFile), 'different package bytes with the same path');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.workUnitResults[0].status, 'missing_evidence');
      write(path.join(root, packageFile), 'original installed package bytes');
      write(path.join(root, original), 'stale or replaced device original');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.workUnitResults[0].status, 'missing_evidence');
      assert.equal(assessFeature(root, unit.feature, {}).complete, false);
    });
  },
}, {
  name: 'a fresh completion read rechecks the originals shared by several verdicts from one tool run',
  body() {
    const firstRow = { source_ref: 'doc/requirement.md#first', initial_state: '列表已打开',
      action: '选择第一行', expected_result: '第一行显示选中标记', close_condition: '读到第一行的当前标记' };
    const secondRow = { ...firstRow, source_ref: 'doc/requirement.md#second', action: '选择第二行',
      expected_result: '第二行显示选中标记', close_condition: '读到第二行的当前标记' };
    room([firstRow, secondRow], root => {
      const unit = run(root, 'neutral-list', 'read-originals-again');
      const first = counterpart(unit, 'device', 'testing', 'the first selected row is visible',
        true, ['src/index.ets'], undefined, undefined, { 'ui-texts.txt': 'the second selected row is visible\n' });
      const second = path.posix.join(path.posix.dirname(first), 'ui-texts.txt');
      const firstFile = path.join(root, first);
      const signedBytes = fs.readFileSync(firstFile);
      verified(unit, 'joint-verdict', [proven(firstRow, [fact(first)]), proven(secondRow, [`${second}#L1`])]);
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!.workUnitResults.map(item => item.status);
      assert.deepEqual(read(), ['satisfied', 'satisfied']);

      write(firstFile, JSON.stringify({ observation: 'another row is visible' }));
      assert.deepEqual(read(), ['missing_evidence', 'satisfied']);

      write(firstFile, signedBytes);
      assert.deepEqual(read(), ['satisfied', 'satisfied']);
    });
  },
}, {
  name: 'an independent wrong-page observation remains a concrete counterexample and duplicate closure cannot reopen a fact',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'open-card', 'root-1');
      const trace = counterpart(unit, 'same-run', 'testing', { steps: [
        { title: 'Select a bank' }, { title: 'AddCardEntryPage' }, { title: 'Open failure result' }, { title: 'AddBankCardPage' },
      ] }, true, ['src/index.ets'], undefined, undefined, { 'ui-texts.txt': 'AddCardEntryPage\n' });
      const search = counterpart(unit, 'search-pass', 'testing', 'matching bank found');
      const oldGreen = proven(EXPECTED, [`${path.posix.join(path.posix.dirname(trace), 'ui-texts.txt')}#L1`]);
      verified(unit, 'green', [oldGreen, proven(SEARCH, [fact(search)])]);
      verified(unit, 'repeat', [{ ...proven(EXPECTED, []), status: 'missing_evidence', actual: 'rewording without another observation' }]);
      verified(unit, 'same-observation-relabeled', [{ ...oldGreen, status: 'counterexample', actual: 'same step and observed title, relabeled' }]);
      const dispositions = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults.map(item => item.status);
      assert.deepEqual(dispositions(), ['missing_evidence', 'satisfied']);

      const newFinding: WorkUnitEvidenceResult = { expectation: EXPECTED, status: 'counterexample', actual: 'AddBankCardPage', evidence: [fact(trace, '/steps/3/title')] };
      verified(unit, 'independent-found-step-four', [newFinding]);
      assert.deepEqual(dispositions(), ['counterexample', 'satisfied']);
      verified(unit, 'rewritten-finding', [{ ...newFinding, actual: 'wording only' }]);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.workUnitResults[0].actual, 'AddBankCardPage');
      const failure = counterpart(unit, 'observed-wrong', 'testing', 'assertion reached: showed AddBankCardPage', false);
      verified(unit, 'independent-repro', [{ ...newFinding, evidence: [fact(failure)] }]);
      verified(unit, 'old-green-reported-again', [oldGreen]);
      const current = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(dispositions(), ['counterexample', 'satisfied']);
      assert.match(current.completionBlocking[0].detail, /AddCardEntryPage.*AddBankCardPage/);
      assert.equal(current.completionBlocking[0].action, 'repair');
      assert.equal(current.verificationComplete, true);
      assert.equal(current.completionEligible, false);
      const retest = counterpart(unit, 'observed-corrected', 'testing', 'same failure after pressing Done reached AddCardEntryPage');
      verified(unit, 'actual-closing-observation', [proven(EXPECTED, [fact(retest)])]);
      verified(unit, 'old-red-reported-again', [newFinding]);
      assert.deepEqual(dispositions(), ['satisfied', 'satisfied']);
      write(path.join(root, 'src/index.ets'), 'export const target = "different candidate";\n');
      assert.deepEqual(dispositions(), ['missing_evidence', 'missing_evidence']);
    });
  },
}, {
  name: 'screenshot descriptors prove a fact only while the trace-relative image matches its recorded bytes',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'open-card', 'root-1');
      const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jPuoAAAAASUVORK5CYII=', 'base64');
      const descriptor = { kind: 'screenshot', path: 'after/done.png', sha256: digest(image), bytes: image.length };
      const trace = counterpart(unit, 'with-screenshot', 'testing', { title: 'AddCardEntryPage', artifacts: [descriptor] });
      verified(unit, 'screenshot', [proven(EXPECTED, [fact(trace, '/artifacts/0')])], []);
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const absoluteImage = path.join(root, path.dirname(trace), descriptor.path);
      assert.equal(read().workUnitResults[0].status, 'missing_evidence');
      fs.mkdirSync(path.dirname(absoluteImage), { recursive: true });
      fs.writeFileSync(absoluteImage, image);
      assert.equal(read().completionEligible, true);
      assert(read().workUnitResults[0].evidence.includes(path.relative(root, absoluteImage).replace(/\\/g, '/')));

      fs.writeFileSync(absoluteImage, Buffer.alloc(image.length));
      assert.equal(read().workUnitResults[0].status, 'missing_evidence');
      const realLengthTrace = counterpart(unit, 'size-only', 'testing', { artifacts: [{ ...descriptor, bytes: image.length + 1 }] });
      const actual = path.join(root, path.dirname(realLengthTrace), descriptor.path);
      fs.mkdirSync(path.dirname(actual), { recursive: true });
      fs.writeFileSync(actual, image);
      verified(unit, 'wrong-byte-count', [proven(EXPECTED, [fact(realLengthTrace, '/artifacts/0/path')])], []);
      assert.equal(read().workUnitResults[0].status, 'missing_evidence');

      const other = run(root, 'demo-hint', 'root-2');
      const hinted = counterpart(other, 'hinted', 'testing', { title: 'AddCardEntryPage', artifacts: [{ ...descriptor, path: 'missing/none.png' }] });
      verified(other, 'title-and-unread-screenshot', [proven(EXPECTED, [fact(hinted, '/title'), fact(hinted, '/artifacts/0')])], []);
      const withHint = readWorkUnitCompletion(root, other.feature)!.workUnitResults[0];
      assert.equal(withHint.status, 'satisfied', 'one readable direct original carries the claim (plan 0dad87e7 §3.5)');
      assert.match(withHint.actual, /未读回的辅助引用，仅作提示/, 'the unread screenshot stays a hint');
      assert.equal(readWorkUnitCompletion(root, other.feature)?.judgmentIssues?.['title-and-unread-screenshot'], undefined);
    });
  },
}, {
  name: 'a satisfied verdict returns the unread observation of the same tool and number without claiming its comparison source',
  body() {
    const condition = '按参考图查看标题。';
    const expected = { ...EXPECTED, source_ref: 'doc/reference.png#heading', action: '生成摘要', expected_result: '摘要含标题',
      source_requirements: [condition] };
    room([expected], root => {
      const source = 'doc/reference.png#目标标题';
      write(path.join(root, 'doc/reference.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64'));
      const unit = run(root, 'summary-observation', 'root-1');
      const result = counterpart(unit, 'batch', 'ut', { testResult: { passed_tests: [{ test: 'summary', title: '日报' }] } });
      const primary = fact(result, '/testResult/passed_tests/0/title');
      const unread = fact(result, '/testResult/passed_tests/1/title');
      const unregistered = path.posix.join(path.posix.dirname(result), 'observation.json') + '#/title';
      const optional = 'doc/notes.md#L999';
      const read = () => readWorkUnitCompletion(root, unit.feature)!;

      verified(unit, 'source-comparison', [proven(expected, [source, primary, result, optional])], ['ut'], { expectationNumbers: [0] });
      const before = read();
      assert.equal(before.workUnitResults[0].status, 'satisfied');
      assert(before.workUnitResults[0].evidence.includes(primary));
      assert(!before.workUnitResults[0].evidence.includes(source));
      assert.match(before.workUnitResults[0].actual, /未读回的辅助引用/);
      assert(!before.workUnitResults[0].actual.includes(source));
      assert.equal(before.judgmentIssues?.['source-comparison'], undefined);

      verified(unit, 'mixed-readback', [proven(expected, [source, primary, unread, unregistered])], ['ut'], { expectationNumbers: [0] });
      const after = read();
      assert.equal(after.candidateSha256, before.candidateSha256);
      assert.equal(after.workUnitResults[0].status, 'satisfied');
      assert(after.completionEligible);
      assert(after.workUnitResults[0].evidence.includes(primary));
      assert(!after.workUnitResults[0].evidence.includes(unread));
      const notice = after.workUnitResults[0].actual;
      assert(notice.includes(unread) && notice.includes(unregistered));
      assert.match(notice, /定位与原件不匹配/);
      assert.match(notice, /未在本次登记为工具观测/);
      assert(!notice.includes(source));
      assert.equal(after.judgmentIssues?.['mixed-readback'], undefined);

      verified(unit, 'confirmed-again', [proven(expected, [source, primary])], ['ut'], { expectationNumbers: [0] });
      assert.equal(read().judgmentIssues?.['confirmed-again'], undefined);

      const revised = { ...expected, close_condition: '对照原图标题与实际摘要标题' };
      verified(unit, 'revised-criteria', [proven(expected, [source, primary])], ['ut'], { session: 'independent-source',
        corrections: [{ ...revised, expectation: 0, source_anchor: condition, reason: '按原图对照实际标题' }] });
      assert.deepEqual(read().workUnitResults[0].expectation, revised);
      assert.equal(read().candidateSha256, before.candidateSha256);
      assert(!read().workUnitResults[0].actual.includes(unread), 'an old basis cannot emit a current readback issue');
      verified(unit, 'revised-mixed', [proven(revised, [source, primary, unread])], ['ut']);
      assert(read().workUnitResults[0].actual.includes(unread));
      assert.equal(read().judgmentIssues?.['revised-mixed'], undefined);

      write(path.join(root, 'src/index.ets'), 'export const target = "修改后的候选";\n');
      assert.notEqual(read().candidateSha256, before.candidateSha256);
      assert(!read().workUnitResults[0].actual.includes(unread));
      assert.equal(read().judgmentIssues?.['revised-mixed'], undefined);

      const isolated = run(root, 'unread-only', 'root-2');
      const isolatedResult = counterpart(isolated, 'batch', 'ut', { testResult: { passed_tests: [{ test: 'summary', title: '日报' }] } });
      const missing = fact(isolatedResult, '/testResult/passed_tests/2/title');
      verified(isolated, 'unread-only', [proven(expected, [source, missing])], ['ut']);
      const missingReadback = readWorkUnitCompletion(root, isolated.feature)!;
      assert.equal(missingReadback.workUnitResults[0].status, 'missing_evidence');
      const [rejected] = missingReadback.judgmentIssues?.['unread-only'] ?? [];
      assert.match(rejected ?? '', /满足未采信/);
      assert.match(rejected ?? '', /定位与原件不匹配/);
    }, [], condition);
  },
}, {
  name: 'a device report supplied for navigation does not reopen a witnessed verdict',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'device-navigation', 'root-1');
      const observed = counterpart(unit, 'native-case', 'testing', '已观察当前界面状态');
      const directory = path.posix.dirname(observed);
      const report = path.posix.join(directory, 'script-report.json');
      const navigation = [report + '#/checks/0', report + '#L1'];
      const readable = fact(observed);
      verified(unit, 'navigation', [proven(EXPECTED, [readable, ...navigation])]);
      const first = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(first.workUnitResults[0].status, 'satisfied');
      assert(first.workUnitResults[0].evidence.includes(readable));
      assert.equal(first.judgmentIssues?.navigation, undefined, 'signed navigation must not request another observation');
      assert.match(first.workUnitResults[0].actual, /供导航，未登记为观测/);

      const unresolved = path.posix.join(directory, 'unrecorded.json') + '#/observation';
      verified(unit, 'actual-gap-beside-navigation', [proven(EXPECTED, [readable, ...navigation, unresolved])]);
      const second = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(second.workUnitResults[0].status, 'satisfied');
      assert.equal(second.judgmentIssues?.['actual-gap-beside-navigation'], undefined);
      const actual = second.workUnitResults[0].actual;
      assert(actual.includes(unresolved));
      assert(navigation.every(ref => actual.includes(ref)));
      assert.equal(actual.match(/供导航，未登记为观测/g)?.length, 1);
    });
  },
}, {
  name: 'readback distinguishes an unlocated native original from unexecuted step inputs',
  body() {
    const expectations = ['核对步骤输入', '核对实跑读回', '核对未登记的位置'].map(action => ({ ...EXPECTED, action }));
    room(expectations, root => {
      const unit = run(root, 'device-input-locations', 'root-1');
      const observed = counterpart(unit, 'native-case', 'testing', '页面显示保存后的记录', true, undefined, undefined, undefined, {
        'before-ui-dump.json': '{"observation":"保存前"}',
        'request-steps.json': '{"steps":[{"wait_for":{"by_id":"record"}}]}',
        'other/request-steps.json': '{"steps":[{"wait_for":{"by_id":"notice"}}]}',
      });
      const dir = path.posix.dirname(observed);
      const firstInput = `${dir}/request-steps.json#/steps/0/wait_for/by_id`;
      const secondInput = `${dir}/other/request-steps.json#L1`;
      const bareOriginal = `${dir}/before-ui-dump.json`;
      const invalidJsonLocator = `${observed}#L1`;
      const validOriginal = fact(observed);
      const absent = `${dir}/unregistered.json#/observation`;
      counterpart(unit, 'related-value-check', 'ut', { testResult: { passed_tests: [{ test: 'storedValue' }] } });
      verified(unit, 'claim', [
        { ...proven(expectations[0], [firstInput, secondInput]), status: 'counterexample' },
        proven(expectations[1], [validOriginal, bareOriginal, invalidJsonLocator]),
        proven(expectations[2], [absent]),
      ], ['testing']);
      const result = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(result.workUnitResults.map(row => row.status), ['missing_evidence', 'satisfied', 'missing_evidence']);
      const [input, mixed, unregistered] = result.workUnitResults;
      assert(!input.evidence.includes(firstInput));
      assert(input.actual.includes(firstInput) && input.actual.includes(secondInput));
      assert.equal(input.actual.match(/设备用例的步骤输入/g)?.length, 1);
      assert.match(input.actual, /核对实际执行请引用同例 case-result\.json#\/steps\/N/);
      assert(!input.actual.includes('UT 原件和定位格式'));
      assert.deepEqual(mixed.evidence.slice(1), [validOriginal]);
      assert(mixed.actual.includes(bareOriginal) && mixed.actual.includes(invalidJsonLocator));
      assert.match(mixed.actual, /缺少定位[\s\S]*JSON Pointer[\s\S]*JSON 定位格式不匹配/);
      assert.match(unregistered.actual, /未在本次登记为工具观测/);
      assert(result.judgmentIssues?.claim?.every(issue => !issue.includes(bareOriginal)));
    });
  },
}, {
  name: 'native assertion results stand on their own while foreign or early screens cannot cover actions',
  body() {
    const expectations = ['核对执行中的明确断言', '只核对等待', '核对异例画面下的操作', '核对过早前屏下的操作']
      .map(action => ({ ...EXPECTED, action }));
    room(expectations, root => {
      const unit = run(root, 'native-assertion-timing', 'root-1');
      const action = (index: number) => ({ index, kind: 'touch', role: 'action', device_session: true,
        outcome: { status: 'passed', observation: { kind: 'action', performed: true } } });
      const trace = counterpart(unit, 'native-first', 'testing', { id: 'TC-1', steps: [action(0), action(1),
        { index: 2, kind: 'wait_for', role: 'assertion', device_session: true,
          outcome: { status: 'passed', observation: { kind: 'assertion', assertion_type: 'presence', matched: true } } }] },
      true, undefined, undefined, { checks: original => {
        const before = path.posix.join(path.posix.dirname(original), 'before-ui-texts.txt');
        return [{ id: 'request_device_native', status: 'PASS', affected_files: [original, before],
          structured: { request_device_case: { tc_id: 'TC-1' }, request_device_case_source: { original },
            request_device_screen_facts: { last_action: { step: 2 }, before: [before] } } }];
      } }, { 'before-ui-texts.txt': '保留前一步的结果' });
      const after = fact(counterpart(unit, 'native-second', 'testing', '另一用例的结束页面'));
      const ut = fact(counterpart(unit, 'logic', 'ut', { testResult: { passed_tests: [{ test: 'savedValue' }] } }), '/testResult/passed_tests/0');
      const before = `${path.posix.dirname(trace)}/before-ui-texts.txt#L1`;
      const earlier = fact(trace, '/steps/0');
      const later = fact(trace, '/steps/1');
      const assertion = fact(trace, '/steps/2/outcome/observation/matched');
      verified(unit, 'judgment', [[after, assertion], [assertion], [after, later, ut], [before, earlier, later, ut]]
        .map((evidence, number) => proven(expectations[number], evidence)), ['testing']);
      const result = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(result.workUnitResults.map(row => row.status), ['satisfied', 'missing_evidence', 'missing_evidence', 'missing_evidence']);
      assert.match(result.workUnitResults[0].actual, /成功的原生断言[\s\S]*不能替代对应操作后的画面/);
      assert(result.workUnitResults[0].evidence.includes(assertion));
      assert(result.workUnitResults[1].evidence.includes(assertion));
      assert.match(result.workUnitResults[1].actual, /缺当前候选上的动作后画面或 UT 原件/);
      assert.match(result.workUnitResults[2].actual, /画面来自其它用例/);
      assert.match(result.workUnitResults[3].actual, /同例画面采于这些步骤之前/);
    });
  },
}, {
  name: 'a signed front screen can follow an earlier action identified by its own last prefix assertion',
  body() {
    const expectations = ['较早的界面结果', '不同用例的断言', '断言与采集间另有操作', '没有获知采集时点',
      '较早操作没成功', '当前断言失败', '较晚操作', '参考图只引文本', '只引断言原件', '末次动作没有执行']
      .map((action, index) => ({ ...EXPECTED, action, ...(index === 7 ? { source_ref: 'doc/figure.png#state' } : {}) }));
    room(expectations, root => {
      const unit = run(root, 'signed-front-assertion', 'root-1');
      const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      const touch = (index: number, missing = false) => ({ index, kind: 'touch', role: 'action', device_session: !missing,
        outcome: missing ? { status: 'blocked' } : { status: 'passed', observation: { kind: 'action', performed: true } } });
      const assertion = (index: number, failure = false) => ({ index, kind: 'wait_for', role: 'assertion', device_session: true,
        outcome: { status: failure ? 'failed' : 'passed', observation: { kind: 'assertion', assertion_type: 'presence', matched: !failure } } });
      const native = (name: string, steps: object[], lastAction?: number) => {
        const screen = (original: string, file: string) => path.posix.join(path.posix.dirname(original), file);
        const original = counterpart(unit, name, 'testing', { id: name, steps }, true, undefined, undefined, {
          checks: file => {
            const before = ['before-screenshot.png', 'before-ui-texts.txt'].map(item => screen(file, item));
            const after = [screen(file, 'screenshot.png')];
            return [{ id: 'request_device_native', status: 'PASS', affected_files: [file, ...before, ...after],
              structured: { request_device_case: { tc_id: name }, request_device_case_source: { original: file },
                request_device_screen_facts: { last_action: lastAction === undefined ? undefined : { step: lastAction }, before, after } } }];
          },
        }, { 'before-screenshot.png': image, 'before-ui-texts.txt': '记录可见', 'screenshot.png': image });
        return { front: screen(original, 'before-screenshot.png'), text: screen(original, 'before-ui-texts.txt') + '#L1',
          step: (index: number) => fact(original, `/steps/${index}`) };
      };
      const steps = [touch(0), assertion(1), touch(2)];
      const good = native('TC-1', steps, 3);
      const foreign = native('TC-2', steps, 3);
      const delayed = native('TC-3', [...steps, touch(3)], 4);
      const unknown = native('TC-4', steps);
      const missing = native('TC-5', [touch(0, true), ...steps.slice(1)], 3);
      const failed = native('TC-6', [touch(0), assertion(1, true), touch(2)], 3);
      const blocked = native('TC-7', [...steps.slice(0, 2), touch(2, true)], 3);
      verified(unit, 'timed-claims', [
        [good.front, good.step(1)], [good.front, foreign.step(1)], [delayed.front, delayed.step(1)],
        [unknown.front, unknown.step(1)], [missing.front, missing.step(1)], [failed.front, failed.step(1)],
        [good.front, good.step(1), good.step(2)], [good.text, good.step(1)], [good.step(1)],
        [blocked.front, blocked.step(1), blocked.step(2)],
      ].map((evidence, index) => proven(expectations[index], evidence)), ['testing']);
      const read = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(read.workUnitResults.map(row => row.status), ['satisfied', ...Array(9).fill('missing_evidence')]);
      const [anchored, other, delayedFrame, unknownFrame, noAction, failedAssertion, tooEarly, visual, onlyAssertion, notRun] = read.workUnitResults;
      assert.match(anchored.actual, /采于第 3 步操作前。第 3 步及之后的结果需另核/);
      assert.deepEqual(anchored.evidence.slice(1), [good.front, good.step(1)]);
      for (const rejected of [other, delayedFrame, unknownFrame, noAction]) assert.match(rejected.actual, /只引了动作之前那屏/);
      assert.match(failedAssertion.actual, /所引步骤实际执行失败/);
      assert.match(tooEarly.actual, /同例画面采于这些步骤之前/);
      assert.match(visual.actual, /参考图来源缺之后截图/);
      assert.match(onlyAssertion.actual, /缺当前候选上的动作后画面或 UT 原件/);
      assert.deepEqual(onlyAssertion.evidence.slice(1), [good.step(1)], 'existing frames remain navigation until explicitly cited');
      assert.match(notRun.actual, /尚未实际执行/);
    });
  },
}, {
  name: 'a source observation and a distinct UT observation each use the evidence their own promise requires',
  body() {
    const staticPromise = { ...EXPECTED, action: '读取源码导出', expected_result: '模块导出 DEFAULT_PAGE 常量' };
    room([staticPromise, SEARCH], root => {
      const unit = run(root, 'open-card', 'root-1');
      const declaration = 'export const DEFAULT_PAGE = "AddCardEntryPage";';
      write(path.join(root, 'src/index.ets'), `${declaration}\n`);
      counterpart(unit, 'compile', 'compile', 'build passed');
      const execution = counterpart(unit, 'unit', 'ut', 'matching bank found');
      verified(unit, 'without-observation', [proven(staticPromise, [fact('src/index.ets', declaration)]),
        proven(SEARCH, [])], ['compile', 'ut']);
      assert.deepEqual(readWorkUnitCompletion(root, unit.feature)?.workUnitResults.map(item => item.status), ['satisfied', 'missing_evidence']);
      verified(unit, 'separate-observations', [proven(staticPromise, [fact('src/index.ets', declaration)]),
        proven(SEARCH, [fact(execution)])], ['compile', 'ut']);
      const completed = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(completed.workUnitResults.map(item => item.status), ['satisfied', 'satisfied']);
      assert.equal(completed.completionEligible, true);
    });
  },
}, {
  name: '6766f16d post-action facts and concrete UT observations establish their own parts of a promise',
  body() {
    const visible = { ...EXPECTED, action: '点第二项', expected_result: '第二项显示选中', close_condition: '点击后第二项标记为选中' };
    const hidden = { ...SEARCH, action: '按下一步', expected_result: '实际提交第二项', close_condition: '业务断言显示提交值为第二项' };
    const combined = { ...visible, action: '选第二项再按下一步', expected_result: '第二项显示选中且提交第二项' };
    const reference = { ...visible, action: '对照原图', source_ref: 'doc/reference.png#选择列表' };
    room([visible, hidden, combined, reference], root => {
      const unit = run(root, 'open-card', 'root-1');
      const ut = counterpart(unit, 'unit', 'ut', { testResult: { passed_tests: [{ submitted: 'second' }], total: 1 } });
      const caseId = 'TC-3A';
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      const after = 'ui-texts.txt', before = 'before-ui-texts.txt', shot = 'screenshot.png', beforeShot = 'before-screenshot.png', result = 'case-result.json';
      const original = counterpart(unit, 'device', 'testing', 'observed screen and result', true, ['src/index.ets'], undefined, {
        checks: file => {
          const relative = (name: string) => path.posix.join(path.posix.dirname(file), name);
          return [{ id: 'request_device_native', status: 'PASS', affected_files: [before, after, shot, beforeShot, result].map(relative),
            structured: { request_device_case: { tc_id: caseId }, request_device_case_source: { original: relative(result) },
              request_device_screen_facts: { last_action: { step: 1 }, before: [before, beforeShot].map(relative), after: [after, shot].map(relative) } } }];
        },
      }, { [after]: '第二项 selected=true', [before]: '第一项 selected=true', [shot]: png, [beforeShot]: png,
        [result]: JSON.stringify({ id: caseId, steps: [{ index: 0, device_session: true, outcome: { status: 'passed' } }] }) });
      const relative = (name: string) => path.posix.join(path.posix.dirname(original), name);
      const pre = `${relative(before)}#L1`, post = `${relative(after)}#L1`;
      const assertSubmitted = fact(ut, '/testResult/passed_tests/0/submitted');
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      verified(unit, 'only-source-before-image-text', [proven(visible, ['src/index.ets#L1']), proven(hidden, [assertSubmitted]),
        proven(combined, [pre]), proven(reference, [post])], ['ut'], { available: ['ut', 'testing'] });
      const first = read();
      assert.deepEqual(first.workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied', 'missing_evidence', 'missing_evidence']);
      assert.match(first.workUnitResults[0].actual, /只引了源码，缺当前候选上执行过的原件/);
      assert.match(first.workUnitResults[2].actual, /只引了动作之前那屏/);
      assert.match(first.workUnitResults[3].actual, /参考图来源缺之后截图/);
      assert.deepEqual(first.satisfiedWithoutPostActionScreen, [{ expectation_number: 1, evidence: [assertSubmitted] }]);
      assert(!workUnitDeviceScreenshots(root, unit.tools.get('device')!, true).has(relative(beforeShot)));
      assert(workUnitDeviceScreenshots(root, unit.tools.get('device')!).has(relative(beforeShot)));
      const sourceFile = path.join(root, 'src/index.ets');
      const source = fs.readFileSync(sourceFile);
      write(sourceFile, 'export const changedProduct = true;\n');
      assert.match(read().previousCandidateEvidenceGaps?.find(row => row.expectation_number === 2)?.actual ?? '', /只引了动作之前那屏/);
      write(sourceFile, source);

      verified(unit, 'complete-parts', [proven(visible, [pre, post, fact(ut, '/testResult/total')]), proven(combined, [post, assertSubmitted]),
        proven(reference, [`${relative(shot)}#TC-3a`])], ['ut'], { available: ['ut', 'testing'] });
      assert.deepEqual(read().workUnitResults.map(item => item.status), ['satisfied', 'satisfied', 'satisfied', 'satisfied']);
      assert.deepEqual(read().satisfiedWithoutPostActionScreen, [{ expectation_number: 1, evidence: [assertSubmitted] }]);

      const utOnly = run(root, 'only-ut', 'root-2');
      const unitOriginal = counterpart(utOnly, 'unit', 'ut', { order: 'second' });
      // The original UT-only scope still uses its prior readback contract when a commitment references an image.
      verified(utOnly, 'ut-only-read', [proven(reference, [fact(unitOriginal, '/order')])], ['ut'], { available: ['ut'] });
      assert.equal(readWorkUnitCompletion(root, utOnly.feature)?.workUnitResults[3].status, 'satisfied');
    });
  },
}, {
  name: 'device screens support the cited performed action at their own time and retain partial current evidence',
  body() {
    const earlier = { ...EXPECTED, action: '打开记录', expected_result: '显示记录页' };
    const later = { ...EXPECTED, action: '退出记录', expected_result: '回到首页' };
    const both = { ...EXPECTED, action: '打开记录再退出', expected_result: '先显示记录页再回到首页' };
    const other = { ...EXPECTED, action: '打开另一份记录', expected_result: '显示另一份记录页' };
    const skipped = { ...EXPECTED, action: '再次打开记录', expected_result: '再次显示记录页' };
    const visual = { ...earlier, source_ref: 'doc/reference.png#记录页', action: '比对记录页' };
    const visible = { ...earlier, action: '打开记录查看摘要', expected_result: '摘要显示最近的一条' };
    const explicitRefutation = { ...earlier, action: '打开记录查看标题', expected_result: '显示指定标题' };
    const submitControl = { ...earlier, action: '查找并点击提交', expected_result: '提交按钮可用' };
    const submitted = { ...submitControl, action: '验证已提交', expected_result: '提交已成功' };
    const endState = { ...earlier, action: '打开记录然后退出', expected_result: '首页可见' };
    const endRefutation = { ...endState, action: '打开记录再退出检查摘要', expected_result: '首页仍显示记录摘要' };
    const frontState = { ...earlier, action: '打开记录后检查摘要值', expected_result: '前屏显示正确摘要' };
    room([earlier, later, both, other, skipped, visual, visible, explicitRefutation,
      submitControl, submitted, endState, endRefutation, frontState], root => {
      const unit = run(root, 'relative-screen', 'root-1');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      const steps = [
        { index: 0, kind: 'touch', role: 'action', device_session: true, outcome: { status: 'passed', observation: { kind: 'action', performed: true } } },
        { index: 1, kind: 'wait_for', role: 'assertion', device_session: true, outcome: { status: 'passed', observation: { kind: 'assertion', facts: { observed_present: true } } } },
        { index: 2, kind: 'touch', role: 'action', device_session: true, outcome: { status: 'passed', observation: { kind: 'action', performed: true } } },
      ];
      const device = (name: string, outcome: 'passed' | 'blocked' | 'failed' = 'passed', twoPriorActions = false) => {
        const passed = outcome === 'passed';
        const reached = outcome !== 'blocked';
        const prefix = [steps[0], twoPriorActions ? { ...steps[0], index: 1,
          artifacts: [{ kind: 'screenshot', path: 'before-screenshot.png', sha256: digest(png), bytes: png.length }] } : steps[1]];
        const file = counterpart(unit, name, 'testing', 'actual device run', passed, ['src/index.ets'], undefined, {
          checks: original => {
            const dir = path.posix.dirname(original);
            const [before, after, trace, screenshot] = ['before-ui-texts.txt', 'ui-texts.txt', 'case-result.json', 'before-screenshot.png'].map(file => `${dir}/${file}`);
            return [{ id: 'request_device_native', status: passed ? 'PASS' : 'FAIL', affected_files: [before, after, trace, screenshot],
              structured: { request_device_case: { tc_id: 'TC-1' }, request_device_case_source: { original: trace },
                request_device_screen_facts: { last_action: { step: 3 }, before: [before, screenshot], after: [after] } } }];
          },
        }, { 'before-ui-texts.txt': '记录页', 'ui-texts.txt': passed ? '首页' : '记录页',
          'before-screenshot.png': png,
          'case-result.json': JSON.stringify({ id: 'TC-1', expected_check_mode: 'disabled_by_flag',
            steps: [...prefix, passed ? steps[2] : { ...steps[2], device_session: reached, outcome: { status: outcome,
              ...(reached ? { failure: { domain: 'selector', code: 'selector.not_found' } } : {}) } }] }) });
        const dir = path.posix.dirname(file);
        return { before: `${dir}/before-ui-texts.txt#L1`, after: `${dir}/ui-texts.txt#L1`,
          screenshot: `${dir}/before-screenshot.png#TC-1`,
          step: (index: number) => `${dir}/case-result.json#/steps/${index}` };
      };
      const trace = device('one');
      const blocked = device('two', 'blocked');
      const failed = device('three', 'failed');
      const several = device('several', 'passed', true);
      const timingFacts = new Map<string, string[][]>();
      const read = () => {
        timingFacts.clear();
        return readWorkUnitCompletion(root, unit.feature, unit.runId, (id, _issue, keys) =>
          timingFacts.set(id, [...timingFacts.get(id) ?? [], ...keys.map(key => JSON.parse(key))]))!;
      };
      const before = [trace.before, trace.step(0)];
      const end = [trace.after, trace.step(0)];
      const failedAction = [failed.before, failed.step(2)];
      const extra = [
        { ...proven(submitControl, failedAction), status: 'counterexample' as const, actual: '前屏无提交按钮，本次点击失败' },
        proven(submitted, failedAction),
        proven(endState, end),
        { ...proven(endRefutation, end), status: 'counterexample' as const, actual: '用例已退出，首页未显示摘要' },
        { ...proven(frontState, [several.screenshot]), status: 'counterexample' as const, actual: '两次早先操作之后前屏仍显示旧摘要' },
      ];
      verified(unit, 'first-read', [
        proven(earlier, before),
        proven(later, [trace.before, trace.step(2)]),
        proven(both, [...before, trace.step(2)]),
        { ...proven(other, [trace.before, blocked.step(0)]), status: 'counterexample' },
        proven(skipped, [blocked.before, blocked.step(2)]),
        proven(visual, before),
        proven(visible, [trace.step(1) + '/outcome/observation/facts/observed_present']),
        { ...proven(explicitRefutation, before), status: 'counterexample', actual: '前屏已显示不同标题' },
        ...extra,
      ], ['testing']);
      const first = read();
      assert.deepEqual(first.workUnitResults.map(item => item.status),
        ['satisfied', 'missing_evidence', 'missing_evidence', 'missing_evidence', 'missing_evidence', 'missing_evidence', 'missing_evidence', 'counterexample',
          'counterexample', 'missing_evidence', 'satisfied', 'counterexample', 'counterexample']);
      assert(first.workUnitResults[8].evidence.includes(failed.step(2)), 'failed action remains a present counterexample');
      assert(first.workUnitResults[11].evidence.includes(trace.step(0)), 'an earlier action remains usable with the end screen');
      assert.match(first.workUnitResults[5].actual, /参考图来源缺之后截图/);
      assert(first.workUnitResults[5].evidence.includes(trace.before), 'retain the timed text observation while the reference image remains unverified');
      assert(first.workUnitResults[2].evidence.includes(trace.before), 'retain the actually observed part');
      assert.match(first.workUnitResults[2].actual, /时点不能核对/);
      assert.match(first.workUnitResults[1].actual, /所引同例画面采于这些步骤之前/);
      assert(first.workUnitResults[1].actual.includes(trace.after));
      assert.match(first.workUnitResults[4].actual, /受阻、跳过或尚未实际执行/);
      assert(!first.workUnitResults[4].actual.includes(blocked.after));
      assert(timingFacts.get('first-read')?.some(([number, category, key]) =>
        Number(number) === 1 && category === 'device-timing' && key === 'same-case-screen-too-early'));

      const retryOne = { expected: [later], expectationNumbers: [1] };
      verified(unit, 'same-number-other-case', [proven(later, [trace.after, several.step(0)])], ['testing'], retryOne);
      const otherCase = read();
      assert.equal(otherCase.candidateSha256, first.candidateSha256);
      assert.match(otherCase.workUnitResults[1].actual, /画面来自其它用例/);
      assert(otherCase.workUnitResults[1].actual.includes(several.before));
      assert(otherCase.workUnitResults[1].actual.includes('before-screenshot.png'));
      assert(otherCase.workUnitResults[1].evidence.includes(trace.after));
      assert(otherCase.workUnitResults[1].evidence.includes(several.step(0)));
      const differentReason = timingFacts.get('same-number-other-case');
      assert.deepEqual(differentReason, [[1, 'device-timing', 'same-case-screen-not-cited']]);

      verified(unit, 'same-reason-new-locators', [proven(later, [trace.after, failed.step(0), failed.step(1)])], ['testing'], retryOne);
      read();
      assert.deepEqual(timingFacts.get('same-reason-new-locators'), differentReason);
      verified(unit, 'same-candidate-reread', [
        proven(earlier, before), proven(later, [trace.after, trace.step(2), several.step(1) + '/artifacts/0']),
        proven(both, [...before, trace.after, trace.step(2)]),
        { ...proven(other, []), status: 'missing_evidence' }, { ...proven(skipped, []), status: 'missing_evidence' },
        proven(visual, [trace.screenshot, trace.step(0)]),
        { ...proven(visible, []), status: 'missing_evidence' },
        { ...proven(explicitRefutation, before), status: 'counterexample', actual: '前屏已显示不同标题' },
        ...extra,
      ], ['testing']);
      const second = read();
      assert.equal(second.candidateSha256, first.candidateSha256);
      assert.deepEqual(second.workUnitResults.map(item => item.status),
        ['satisfied', 'satisfied', 'satisfied', 'missing_evidence', 'missing_evidence', 'satisfied', 'missing_evidence', 'counterexample',
          'counterexample', 'missing_evidence', 'satisfied', 'counterexample', 'counterexample']);
      assert(second.workUnitResults[1].evidence.includes(several.step(1) + '/artifacts/0'));
      assert.deepEqual(second.satisfiedWithoutPostActionScreen, undefined);
    });
  },
}, {
  name: 'explicit verification-only reports a proven counterexample without a repair owner and leaves unrun checks with verification',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'verification-report', 'root-1', undefined, true, ['testing', 'ut']);
      const original = fact(counterpart(unit, 'device', 'testing', '错误结果页'));
      verified(unit, 'verdict', [
        { ...proven(EXPECTED, [original]), status: 'counterexample', actual: '实际到达错误结果页' },
        { ...proven(SEARCH, []), status: 'missing_evidence', actual: '还需执行观察', author_action: true },
      ], ['testing', 'ut']);
      const completion = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(completion.completionEligible, false);
      assert.equal(completion.verificationComplete, false);
      assert(completion.workUnitResults[0].evidence.includes(original));
      const finding = completion.completionBlocking.find(item => item.id === 'open_finding');
      assert.equal(finding?.action, 'disclose');
      assert.equal(finding?.owner, undefined);
      assert(finding?.evidence?.includes(original));
      assert(completion.completionBlocking.some(item => item.phase === 'ut' && item.action === 'verify' && item.owner === 'work-unit-verifier'));
      assert(completion.completionBlocking.some(item => item.detail.includes('还需执行观察') && item.action === 'verify'));

      const delivery = run(root, 'normal-delivery', 'root-2');
      const deliveryOriginal = fact(counterpart(delivery, 'device', 'testing', '错误结果页'));
      verified(delivery, 'verdict', [{ ...proven(EXPECTED, [deliveryOriginal]), status: 'counterexample' }]);
      const repair = readWorkUnitCompletion(root, delivery.feature)?.completionBlocking.find(item => item.id === 'open_finding');
      assert.equal(repair?.action, 'repair');
      assert.equal(repair?.owner, 'construction');
    });
  },
}, {
  name: '6766f16d current and expired author originals on the same verdict leave only the unproven promise open',
  body() {
    const combined = { ...EXPECTED, source_ref: 'doc/list.png#列表', close_condition: '点完成后显示目标页，并提交第二项' };
    room([combined, SEARCH], root => {
      const unit = run(root, 'open-card', 'root-1');
      unit.emit({ type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: 'author-1' });
      const old = fact(counterpart(unit, 'author-1-self-1', 'testing', '点完成后显示目标页'));
      write(path.join(root, 'src/index.ets'), 'export const target = "new candidate";\n');
      unit.emit({ type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: 'author-2' });
      const currentUt = fact(counterpart(unit, 'author-2-self-1', 'ut', '实际提交第二项'));
      const currentScreen = fact(counterpart(unit, 'independent-test', 'testing', '输入关键词后显示匹配项'));
      verified(unit, 'old-and-new', [proven(combined, [old, currentUt]), proven(SEARCH, [currentScreen])], [], { available: ['ut', 'testing'] });
      const first = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(first.workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied']);
      assert.match(first.workUnitResults[0].actual, /引用位置读不回：.*author-1-self-1.*原件已过期/);
      assert.deepEqual(first.evidenceCounts, { independentDeviceBatches: 1, promisesUsingAuthorOriginals: 0, expiredOriginalsRejected: 1 });
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      const newTrace = counterpart(unit, 'independent-followup', 'testing', '在新候选上点完成后显示目标页', true,
        ['src/index.ets'], undefined, undefined, { 'screenshot.png': png });
      const newScreen = `${path.posix.join(path.posix.dirname(newTrace), 'screenshot.png')}#TC-1`;
      verified(unit, 'current-and-auxiliary', [proven(combined, [newScreen, currentUt, old])], [], { available: ['ut', 'testing'] });
      const finished = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(finished.workUnitResults.map(item => item.status), ['satisfied', 'satisfied']);
      assert(finished.workUnitResults[0].evidence.includes(newScreen) && !finished.workUnitResults[0].evidence.includes(old));
      assert.match(finished.workUnitResults[0].actual, /引用位置读不回：.*author-1-self-1.*原件已过期/);
      assert.deepEqual(finished.evidenceCounts, { independentDeviceBatches: 2, promisesUsingAuthorOriginals: 1, expiredOriginalsRejected: 1 });
    });
  },
}, {
  name: 'only the preceding candidate’s unresolved observations carry forward after replacing the installed package',
  body() {
    const order = { ...EXPECTED, action: '点名称列标题', expected_result: '列表按名称升序排列', close_condition: '点按后第一项为 Alpha' };
    const count = { ...SEARCH, action: '滚动到列表末尾', expected_result: '显示完整条目数', close_condition: '末尾显示 12 条' };
    const filter = { ...SEARCH, action: '关闭筛选', expected_result: '显示全部条目' };
    room([order, count, filter], root => {
      const unit = run(root, 'sort-list', 'root-1');
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const product = 'src/index.ets';
      const installed = 'build/under-test.hap';
      const change = (version: string) => {
        write(path.join(root, product), `export const version = "${version}";\n`);
        write(path.join(root, installed), version);
      };
      const gap = (expectation: WorkUnitExpectation, actual: string, evidence: string[] = []): WorkUnitEvidenceResult =>
        ({ expectation, status: 'missing_evidence', actual, evidence });
      change('initial-list');
      verified(unit, 'initial-verdict', [gap(order, '没有对应的排序用例'), gap(filter, '未取得关闭筛选的观察')]);

      change('list-with-sorting');
      const countOriginal = fact(counterpart(unit, 'count-observation', 'testing', { rows: 12 }, true, [product], installed), '/rows');
      const countGap = gap(count, '原件记录了 12 行，缺列表末尾的可见总数', [countOriginal]);
      const orderGap = gap(order, '缺点击列标题后的顺序观察');
      verified(unit, 'sorting-first-verdict', [orderGap, countGap]);
      const select = { selection: true as const, selectedTools: { operation: 'testing' }, expected: [order], expectationNumbers: [0] };
      verified(unit, 'select-sort-case', [gap(order, '选证时暂缺排序观察')], ['testing'], select);
      const sortFile = counterpart(unit, 'sort-observation', 'testing', { first: 'Zulu' }, false, [product], installed);
      const sortOriginal = fact(sortFile, '/first');
      const counterexample: WorkUnitEvidenceResult = { expectation: order, status: 'counterexample',
        actual: '点名称列标题后第一项为 Zulu', evidence: [sortOriginal], author_action: false };
      verified(unit, 'sort-case-verdict', [counterexample], ['testing'], {
        authorUnavailable: [{ expectation: 0, attempted: '复查排序用例', reason: '作者当前无法使用测试设备' }],
      });
      const confirmed = read().workUnitResults[0];
      assert.equal(confirmed.status, 'counterexample');
      assert.equal(confirmed.author_action, false);
      assert(confirmed.evidence.includes(sortOriginal));
      verified(unit, 'select-again', [gap(order, '下一次选证尚未执行')], ['testing'], select);

      change('list-with-fixed-order');
      assert.equal(workUnitToolCurrent(root, resolveProbeFrameworkRoot(root), unit.tools.get('sort-observation')!), false);
      const newer = read();
      assert.deepEqual(newer.previousCandidateEvidenceGaps?.map(row => [row.expectation_number, row.actual]), [[1, countGap.actual]]);
      const [remaining] = newer.previousCandidateEvidenceGaps!;
      assert(remaining.evidence.includes(countOriginal));
      assert(remaining.evidence.some(ref => ref.includes('sorting-first-verdict/construction-output.txt')));

      verified(unit, 'tried-old-sort-original', [proven(order, [sortOriginal])]);
      const stale = read();
      assert.equal(stale.workUnitResults[0].status, 'missing_evidence');
      assert.match(stale.workUnitResults[0].actual, /引用位置读不回：.*sort-observation.*原件已过期/);
      assert(!stale.workUnitResults[0].evidence.includes(sortOriginal));
      assert.equal(stale.completionEligible, false);

      write(path.join(root, sortFile), JSON.stringify({ first: 'Alpha' }));
      assert.deepEqual(read().previousCandidateEvidenceGaps?.map(row => [row.expectation_number, row.actual]),
        [[0, orderGap.actual], [1, countGap.actual]], 'an original with different bytes cannot close a historical gap');
    });
  },
}, {
  name: 'a changed candidate keeps the original per-reference reasons and locators for unresolved historical evidence only',
  body() {
    const expected = ['记录显示', '记录状态', '记录观察'].map(action => ({ source_ref: 'doc/requirement.md', initial_state: '记录页已打开', action,
      expected_result: '操作结果可见', close_condition: '核对本例已执行操作及结果' }));
    room(expected, root => {
      const unit = run(root, 'history-reference', 'root-1');
      const previous = signedScreenText(unit, 'previous');
      const wrongText = `${previous.after}#L99`;
      const wrongJson = `${previous.trace}#L1`;
      const stepInput = `${previous.input}#L1`;
      const references = [previous.step(1), wrongText, wrongJson, stepInput];
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const reportedGap = '尚缺可定位的记录观察';
      verified(unit, 'previous-rejected', [proven(expected[0], references), proven(expected[1], references),
        { expectation: expected[2], status: 'missing_evidence', actual: reportedGap, evidence: [previous.step(1), wrongText] }], ['testing']);
      const old = read();
      assert.deepEqual(old.workUnitResults.map(row => row.status), ['missing_evidence', 'missing_evidence', 'missing_evidence']);
      const reasons = [wrongText, wrongJson, stepInput, '定位与原件不匹配', '请使用原文件中的实际行号（#L...）或逐字引用',
        'JSON 定位格式不匹配', 'JSON Pointer（#/...）', '这是设备用例的步骤输入', '同例 case-result.json#/steps/N'];
      reasons.forEach(reason => assert(old.workUnitResults[0].actual.includes(reason), reason));

      verified(unit, 'previous-corrected', [proven(expected[1], [previous.full, previous.step(1)])], ['testing'],
        { expected: [expected[1]], expectationNumbers: [1] });
      assert.equal(read().workUnitResults[1].status, 'satisfied');
      write(path.join(root, 'src/index.ets'), 'export const version = 2;\n');
      const changed = read();
      assert.notEqual(changed.candidateSha256, old.candidateSha256);
      assert.deepEqual(changed.previousCandidateEvidenceGaps?.map(row => row.expectation_number), [0, 2], 'already corrected historical gap stays closed');
      const historical = changed.previousCandidateEvidenceGaps![0];
      assert(historical.evidence.includes(previous.step(1)));
      assert(!historical.actual.includes('原件已过期'), 'the earlier reasons refer to its own signed original');
      reasons.forEach(reason => assert(historical.actual.includes(reason), `${reason}: ${historical.actual}`));
      const explicitGap = changed.previousCandidateEvidenceGaps![1].actual;
      assert(explicitGap.includes(reportedGap) && explicitGap.includes(wrongText) && explicitGap.includes('定位与原件不匹配'));
      assert(changed.workUnitResults.every(row => row.status === 'missing_evidence' && !row.evidence.includes(previous.step(1))));
      write(path.join(root, previous.after), '已经变化的历史文字');
      const unavailable = read().previousCandidateEvidenceGaps!.find(row => row.expectation_number === 0)!;
      assert(unavailable.actual.includes(`${wrongText}。原件路径或摘要与登记不匹配。`));
      assert(!unavailable.actual.includes(`${wrongText}。定位与原件不匹配。`), 'changed historical bytes cannot establish the original locator problem');
    });
  },
}, {
  name: 'public verification completion becomes stale with the candidate while the historical end remains',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'open-card', 'root-1');
      const trace = counterpart(unit, 'wrong-page', 'testing', 'AddBankCardPage', false);
      verified(unit, 'counterexample', [{ ...proven(EXPECTED, [fact(trace)]), status: 'counterexample', actual: 'AddBankCardPage' }]);
      unit.emit({ type: 'run_end', status: 'COMPLETED', completion_target: 'verification' });
      const manifest = loadGoalRunManifestFromRun(root, unit.runId, { feature: unit.feature });
      assert(isInitialDesignManifest(manifest));
      const read = () => projectInitialDesignDelivery({ projectRoot: root, frameworkRoot: resolveProbeFrameworkRoot(root), manifest });
      const then = read();
      assert.equal(then.status, 'COMPLETED');
      assert.equal(then.next_action, 'verification_completed');
      assert.equal(then.complete, false);
      assert.equal(then.completion_target, 'verification');

      write(path.join(root, 'src/index.ets'), 'export const target = "different candidate";\n');
      const now = read();
      assert.equal(now.status, 'HALTED');
      assert.notEqual(now.next_action, 'verification_completed');
      assert.equal(now.complete, false);
      assert.equal(now.completion_target, undefined);
      assert(fs.readFileSync(path.join(unit.dir, 'events.jsonl'), 'utf8').includes('"completion_target":"verification"'));
    });
  },
}, {
  name: 'device tool outputs leave the candidate stable while product data and test inputs change its identity',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'open-card', 'root-1');
      const read = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const data = path.join(root, 'src/card-product-data.json');
      const testInput = featureFilePath(root, unit.feature, 'testing/test-plan.hylyre.md');
      write(data, '{"initial":"no-card"}');
      write(testInput, 'Check the first visible page.');
      const before = read();
      write(path.join(root, '.hylyre/mcp-server.log'), 'one real diagnostic line\n');
      write(path.join(root, 'tmp_hypium/last-ui.xml'), '<view />');
      write(path.join(root, 'doc/app-snapshot-cache/example/last.json'), '{}');
      write(path.join(root, '.hylyre/venv/pyvenv.cfg'), 'tool setup');
      write(path.join(root, 'doc/work-draft.md'), 'temporary note');
      write(featureFilePath(root, unit.feature, 'testing/notes.md'), 'test notes');
      unit.emit({ type: 'phase_write_observed', phase: 'work-unit-author', owned: [{ path: 'doc/work-draft.md', how: 'added' }] });
      assert.equal(read(), before);
      const config = path.join(root, 'build-profile.json5');
      const originalConfig = fs.readFileSync(config);
      write(config, JSON.stringify({ app: { products: [{ name: 'tablet' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
      assert.notEqual(read(), before);
      write(config, originalConfig);
      write(data, '{"initial":"has-card"}');
      assert.notEqual(read(), before);
      write(data, '{"initial":"no-card"}');
      write(testInput, 'Check the second visible page.');
      assert.notEqual(read(), before);
    });
  },
}, {
  name: 'the direct request is completed by its actual checks on the current candidate',
  body() {
    room([], root => {
      const unit = run(root, 'small-edit', 'root-1', undefined, false);
      unit.emit({ type: 'work_unit_start', phase: 'work-unit-author', completion_target: 'direct', required_operations: ['compile', 'ut'] });
      write(path.join(root, 'main.py'), 'ready\n');
      issuedAuthor(unit, 'direct-author', ['main.py']);
      counterpart(unit, 'compile', 'compile', 'build passed');
      assert.match(readWorkUnitCompletion(root, unit.feature)!.reasons.join('\n'), /当前候选的 ut/);
      counterpart(unit, 'ut', 'ut', 'required specific test passed');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      const home = refreshRequirementHome(root, unit.feature);
      assert(home);
      const summary = () => fs.readFileSync(home, 'utf8').split('## 独立结论')[0];
      assert.match(summary(), /当前候选 [a-f0-9]{12} · 未经独立核验（按实际检查判定） · 交付已满足完成条件/);
      assert(!summary().includes('独立核验满足') && !summary().includes('核验已完整'), summary());
      write(path.join(root, 'main.py'), 'changed\n');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      write(path.join(root, 'main.py'), 'ready\n');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      write(path.join(root, 'src/index.ets'), 'export const target = "different candidate";\n');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
      refreshRequirementHome(root, unit.feature);
      assert.match(summary(), /未经独立核验（按实际检查判定） · 交付未达到完成条件/);
    });
  },
}, {
  name: 'request execution inputs track an actual non-Git relative JSON data dependency for every operation',
  body() {
    room([EXPECTED], root => {
      const view = 'src/ledger/view.js';
      write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] },
        modules: [{ name: 'ledger', srcPath: './src/ledger' }] }));
      write(path.join(root, view), "module.exports = require('../amount.json').amount;\n");
      const data = path.join(root, 'src/amount.json');
      write(data, '{"amount":100}');
      const actual = () => Number(execFileSync(process.execPath, ['-p', `require('./${view}')`], { cwd: root, encoding: 'utf8' }).trim());
      const fw = resolveProbeFrameworkRoot(root);
      const execution = () => (['compile', 'ut', 'testing'] as const).map(operation => {
        const result = readRequestExecutionInputs(root, fw, operation, [view]);
        assert(result, operation);
        return result.sha256;
      });
      assert.equal(actual(), 100);
      const before = execution();
      write(path.join(root, 'src/unread.json'), '{"different":true}');
      assert.deepEqual(execution(), before);
      write(data, '{"amount":200}');
      assert.equal(actual(), 200);
      assert(execution().every((hash, index) => hash !== before[index]));
    });
  },
}, {
  name: 'a successful UT case covers only the source file selected for that execution',
  body() {
    room([EXPECTED], root => {
      const authoritative = 'src/ledger/required.test.js';
      const sameName = 'src/ledger/other.test.js';
      write(path.join(root, authoritative), 'exports.verifyConsumerRefresh = () => false;');
      write(path.join(root, sameName), 'exports.verifyConsumerRefresh = () => true;');
      const actual = JSON.parse(execFileSync(process.execPath, ['-p', `JSON.stringify(require('./${sameName}').verifyConsumerRefresh())`], { cwd: root, encoding: 'utf8' }).trim());
      assert.equal(actual, true);
      const unit = run(root, 'open-card', 'root-1');
      const tool = counterpart(unit, 'same-name-ut', 'ut', { executed: true, testResult: { total: 1, failed: 0, skipped: 0 } }, true,
        [authoritative, sameName], undefined, { tests: [sameName], checks: original => [{ id: 'request_ut_native', status: 'PASS',
          structured: { request_ut_sources: [{ file: sameName, cases: ['verifyConsumerRefresh'] }] }, affected_files: [original] }] });
      verified(unit, 'ut-proof', [proven(EXPECTED, [fact(tool, '/testResult/total'), fact(tool, '/testResult/failed')])], ['ut']);
      const result = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(result.completionEligible, true);
      assert.deepEqual(readWorkUnitAuthorityObservations(root, unit.feature, unit.runId, result.workUnitResults),
        [{ operation: 'ut', inputPath: sameName, caseId: 'verifyConsumerRefresh' }]);
      write(path.join(root, tool), JSON.stringify({ executed: true, testResult: { total: 2, failed: 1, skipped: 0 } }));
      assert.deepEqual(readWorkUnitAuthorityObservations(root, unit.feature, unit.runId, result.workUnitResults), [],
        'a new read must reject the now-changed native original even when it was cited twice in the previous read');
    });
  },
}, {
  name: 'the existing component writer passes after current native assembly cases cover the exact canonical symbols',
  body() {
    const ownership: IndependentDesignComparison['ownership'] = [{ expectation: 0, owner: { change_unit_id: 'ledger-refresh' } },
      { expectation: 1, owner: { change_unit_id: 'ledger-consumer' } }, { expectation: 2, owner: 'combination' }];
    room([EXPECTED, SEARCH, COMBINATION], root => {
      const blueprint = typedAssembly(root);
      const parent = run(root, blueprint, 'root-1');
      const origin = { feature: blueprint, run_id: parent.runId };
      const target = 'test/ledger/closure.test.ts';
      for (const [id, expectation] of [['ledger-refresh', EXPECTED], ['ledger-consumer', SEARCH]] as const) {
        const child = run(root, deriveChangeUnitFeatureId(blueprint, id), id, origin);
        const measured = counterpart(child, 'current-child', 'ut', expectation.expected_result, true, [target]);
        verified(child, 'check-child', [proven(expectation, [fact(measured)])], ['ut']);
        assert.equal(readWorkUnitCompletion(root, child.feature, child.runId)?.completionEligible, true);
      }
      const golden = JSON.parse(fs.readFileSync(path.resolve(__dirname,
        '../fixtures/hylyre-contracts-0.4-p0/contracts/golden/case/valid/all-passed.json'), 'utf8')) as CaseResultV1;
      const nativeCases = [...caseIds.values()].map(id => ({ ...structuredClone(golden), id }));
      const hap = 'build/assembled.hap';
      write(path.join(root, hap), 'current assembled package fixture');
      const observe = (id: string, plan: string, cases = nativeCases) => counterpart(parent, id, 'testing', { cases }, true,
        [target, assemblyPlan, alternateAssemblyPlan], hap, { plan, checks: original => cases.map(item => ({
          id: 'request_device_native', status: 'PASS', affected_files: [original],
          structured: { request_device_case: { tc_id: item.id }, request_device_case_source: { test_plan: plan, original } },
        })) });
      const evidence = (trace: string) => nativeCases.map((_, index) => fact(trace, `/cases/${index}/steps/1/outcome/observation/facts/observed_present`));
      const otherPlan = observe('wrong-file-same-case', alternateAssemblyPlan);
      verified(parent, 'same-case-of-other-file', [proven(COMBINATION, evidence(otherPlan))], []);
      assert.equal(readWorkUnitCompletion(root, blueprint, parent.runId)?.completionEligible, false);
      let closure = writeCanonicalComponentClosure(root, blueprint);
      assert.equal(closure.closure.verdict, 'FAIL');
      assert(closure.issues.some(issue => issue.id === 'component_closure_runtime_edge_evidence_missing'));

      const trace = observe('current-assembly', assemblyPlan);
      const good = evidence(trace);
      const requiredCase = caseIds.get('verifyConsumerRefresh');
      const missing = good.filter((_, index) => nativeCases[index].id !== requiredCase);
      verified(parent, 'incomplete-assembly', [proven(COMBINATION, missing)], []);
      assert.equal(readWorkUnitCompletion(root, blueprint, parent.runId)?.completionEligible, false);
      closure = writeCanonicalComponentClosure(root, blueprint);
      assert.equal(closure.closure.verdict, 'FAIL');
      assert(closure.issues.some(issue => issue.id === 'component_closure_runtime_edge_evidence_missing'));
      const corrupt = nativeCases.map(item => item.id === requiredCase ? { ...item, verification: 'inconclusive' as const } : item);
      const projectedPositive = observe('display-pass-only', assemblyPlan, corrupt);
      verified(parent, 'localized-display-alone', [proven(COMBINATION, evidence(projectedPositive))], []);
      assert.equal(writeCanonicalComponentClosure(root, blueprint).closure.verdict, 'FAIL');
      const missingLocator = fact(trace, '/cases/99/steps/1/outcome/observation/facts/observed_present');
      verified(parent, 'complete-assembly', [proven(COMBINATION, [...good, missingLocator])], []);
      closure = writeCanonicalComponentClosure(root, blueprint);
      assert.notEqual(closure.closure.verdict, 'FAIL', closure.issues.map(issue => `[${issue.id}] ${issue.message}`).join('\n'));
      const complete = readWorkUnitCompletion(root, blueprint, parent.runId);
      assert.equal(complete?.completionEligible, true);
      const combined = complete?.workUnitResults.find(row => row.expectation_number === 2);
      assert(combined?.actual.includes(missingLocator), 'composition keeps the notice under the original request number');
      assert.equal(complete?.judgmentIssues?.['complete-assembly'], undefined);
      write(path.join(root, assemblyPlan), '# The witnessed plan no longer matches.\n');
      assert.equal(readWorkUnitCompletion(root, blueprint, parent.runId)?.completionEligible, false);
    }, ownership);
  },
}, {
  name: 'CU provider unlock and root retained composition use the same independently observed result',
  body() {
    const blueprint = 'ledger-app-blueprint';
    const ownership: IndependentDesignComparison['ownership'] = [{ expectation: 0, owner: { change_unit_id: 'ledger-refresh' } },
      { expectation: 1, owner: { change_unit_id: 'ledger-consumer' } }, { expectation: 2, owner: 'combination' }];
    room([EXPECTED, SEARCH, COMBINATION], root => {
      const fixture = path.resolve(__dirname, '../fixtures/component-blueprint/valid');
      fs.cpSync(fixture, root, { recursive: true });
      write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] },
        modules: [{ name: 'ledger', srcPath: './src/ledger' }, { name: 'consumer', srcPath: './consumer' }] }));
      write(path.join(root, 'src/ledger/import-check.ts'), "import { title } from '../shared';\nexport const shown = title;\n");
      write(path.join(root, 'src/shared.ts'), "export const title = 'AddCardEntryPage';\n");
      write(path.join(root, 'consumer/search.ts'), "export const match = 'bank';\n");
      for (const unit of ['ledger-recovery', 'ledger-summary']) {
        fs.unlinkSync(path.join(root, 'doc/features', blueprint, unit, 'change-unit.yaml'));
      }
      const blueprintFile = path.join(root, 'doc/features', blueprint, 'blueprint/component-blueprint.yaml');
      const design = YAML.parse(fs.readFileSync(blueprintFile, 'utf8'));
      delete design.review_summary.questioning;
      const blueprintBytes = YAML.stringify(design);
      write(blueprintFile, blueprintBytes);
      const artifact = `sha256:${digest(blueprintBytes)}`;
      for (const id of ['ledger-refresh', 'ledger-consumer']) {
        const loaded = loadCanonicalChangeUnit(root, blueprint, id);
        const data = asChangeUnitArtifact(loaded.changeUnit);
        for (const ref of [data.component_blueprint_ref, ...data.design_refs, ...data.touches.map(touch => touch.design_ref)]) ref.artifact_sha256 = artifact;
        write(loaded.canonicalPath, YAML.stringify(data));
        const oldContracts = featureFilePath(root, deriveChangeUnitFeatureId(blueprint, id), 'contracts.yaml');
        if (fs.existsSync(oldContracts)) fs.unlinkSync(oldContracts);
      }
      const parent = run(root, blueprint, 'root-1', undefined, false);
      const origin = { feature: blueprint, run_id: parent.runId };
      for (const id of ['ledger-refresh', 'ledger-consumer']) {
        const checked = checkCanonicalChangeUnit(root, blueprint, id);
        assert.equal(checked.design?.verdict, 'constructable', checked.issues.map(issue => issue.message).join('\n'));
      }
      const a = run(root, deriveChangeUnitFeatureId(blueprint, 'ledger-refresh'), 'child-1', origin);
      assert.deepEqual(readWorkUnitExpectations(root, a.feature, a.runId).expectations, [EXPECTED]);
      const before = deriveChangeUnitReadySet(root, blueprint);
      assert.equal(before.ready.some(item => item.change_unit_id === 'ledger-consumer'), false);

      const provider = counterpart(a, 'actual-provider', 'testing', 'provided once', true, ['src/ledger/import-check.ts']);
      verified(a, 'verify-provider', [proven(EXPECTED, [fact(provider)])]);
      const providerFile = loadCanonicalChangeUnit(root, blueprint, 'ledger-refresh');
      const priorCandidate = captureWorkUnitCandidate(root, a.feature, a.runId);
      const reworded = { ...providerFile.changeUnit, revision: Number(providerFile.changeUnit.revision) + 1, purpose: '重写本单元的说明，交付与依赖保持原约定。' };
      write(providerFile.canonicalPath, YAML.stringify(reworded));
      assert.equal(captureWorkUnitCandidate(root, a.feature, a.runId), priorCandidate);
      assert.equal(readWorkUnitCompletion(root, a.feature, a.runId)?.completionEligible, true, 'the current CU retains its evidence through narrative edits');
      write(providerFile.canonicalPath, YAML.stringify({ ...reworded, change_unit_id: 'foreign-unit' }));
      assert.throws(() => readWorkUnitCompletion(root, a.feature, a.runId), /change_unit_id yaml=foreign-unit/, 'a different CU cannot reuse the evidence');
      write(providerFile.canonicalPath, YAML.stringify(reworded));
      const after = deriveChangeUnitReadySet(root, blueprint);
      assert.equal(after.completionById.get('ledger-refresh')?.state, 'VALID', JSON.stringify(after.units.map(unit => unit.blockers)));
      assert.equal(after.ready.some(item => item.change_unit_id === 'ledger-consumer'), true, JSON.stringify(after.units.map(unit => unit.blockers)));

      const b = run(root, deriveChangeUnitFeatureId(blueprint, 'ledger-consumer'), 'child-2', origin);
      const unit = (id: string) => asChangeUnitArtifact(loadCanonicalChangeUnit(root, blueprint, id).changeUnit);
      assert.equal(observeChangeUnitCompletion(root, unit('ledger-refresh')).state, 'VALID');
      assert.equal(observeChangeUnitCompletion(root, unit('ledger-consumer')).state, 'INCOMPLETE');
      assert.deepEqual(readWorkUnitExpectations(root, b.feature, b.runId).expectations, [SEARCH]);
      const parentResult = () => readWorkUnitCompletion(root, blueprint, parent.runId)!;
      assert.deepEqual(parentResult().workUnitResults.map(item => item.status), ['satisfied', 'missing_evidence', 'missing_evidence']);

      const consumer = counterpart(b, 'actual-consumer', 'ut', 'consumer behavior', true, ['consumer/search.ts']);
      verified(b, 'verify-consumer', [proven(SEARCH, [fact(consumer)])], ['ut']);
      assert.equal(deriveChangeUnitReadySet(root, blueprint).allCompleted, true);
      const projectionReads: ReturnType<typeof deriveChangeUnitReadySet>[] = [];
      readWorkUnitCompletion(root, blueprint, parent.runId, undefined, undefined, undefined, ready => projectionReads.push(ready));
      assert.equal(projectionReads.length, 1, 'the completion read exposes only its freshly observed CU readiness to the projection');
      assert.equal(projectionReads[0].allCompleted, true);
      assert.equal(parentResult().completionEligible, false);
      assert.deepEqual(parentResult().workUnitResults.map(item => item.status), ['satisfied', 'satisfied', 'missing_evidence']);
      assert.equal(parentResult().completionBlocking.some(item => item.owner === 'component-closure'), true);
      const closureInputs = resolveComponentClosureInputs(root, blueprint);
      assert.deepEqual(closureInputs.currentUnits.map(item => item.input.completion), ['VALID', 'VALID']);
      assert.equal(closureInputs.manifest.features.every(item => !!item.completion_sha256), true);
      const closure = evaluateComponentClosure(root, blueprint);
      assert.equal(closure.currentDisposition?.completionEligible, false);
      assert.equal(closure.currentDisposition?.completionBlocking.some(item => item.owner === 'component-closure'
        && item.detail.includes('跨 CU 组合结果尚无实证')), true);

      ownership[2] = { expectation: 2, owner: 'unassigned' };
      assert.equal(parentResult().completionBlocking.some(item => item.owner === 'component-design'), true);
      assert.deepEqual(readWorkUnitExpectations(root, b.feature, b.runId).expectations, [SEARCH]);
      ownership[2] = { expectation: 2, owner: 'combination' };

      parent.emit({ type: 'work_unit_start', phase: 'work-unit-author' });
      const combined = counterpart(parent, 'actual-combination', 'testing', 'observed the designated end-to-end interaction', true, ['src/ledger/import-check.ts']);
      verified(parent, 'verify-combination', [proven(COMBINATION, [fact(combined)])]);
      assert.deepEqual(parentResult().workUnitResults.map(item => item.status), ['satisfied', 'satisfied', 'satisfied']);
      // The public reader reports each child's and the combination's own calls once, whichever run is named.
      const activities = (run: typeof a) => readExtensionQuery(root, resolveProbeFrameworkRoot(root), { kind: 'activities', feature: run.feature, run_id: run.runId }) as {
        status: string; data: { activities: Array<{ role: string; run_id: string; invoke_id: string | null }> } };
      const reported = activities(parent);
      assert.deepEqual(activities(a), reported);
      assert.deepEqual(reported.data.activities.map(item => [item.role, item.run_id, item.invoke_id]).sort(), [
        ['tool', 'child-1', 'actual-provider'], ['tool', 'child-2', 'actual-consumer'], ['tool', 'root-1', 'actual-combination'],
        ['verify', 'child-1', 'verify-provider'], ['verify', 'child-2', 'verify-consumer'], ['verify', 'root-1', 'verify-combination']], JSON.stringify(reported));
      const realAssembly = evaluateComponentClosure(root, blueprint);
      assert.equal(realAssembly.closure.verdict, 'FAIL');
      assert(realAssembly.issues.some(issue => issue.id === 'component_closure_runtime_edge_evidence_missing'));
      assert.equal(parentResult().completionEligible, false);
      assert(parentResult().completionBlocking.some(item => item.detail.includes('缺精确 evidence identity')));

      const next = run(root, blueprint, 'root-2', undefined, false);
      const unrelated = readWorkUnitCompletion(root, blueprint, next.runId)!;
      assert.equal(unrelated.completionEligible, false);
      assert.deepEqual(unrelated.workUnitResults.map(item => item.status), ['missing_evidence', 'missing_evidence', 'missing_evidence']);
      for (const expectation of [EXPECTED, SEARCH]) assert(unrelated.completionBlocking.some(item => item.detail.includes(expectation.action)));
      assert.equal(deriveChangeUnitReadySet(root, blueprint).allCompleted, false);

      const oldCandidate = captureWorkUnitCandidate(root, a.feature, a.runId);
      write(path.join(root, 'src/shared.ts'), "export const title = 'AddBankCardPage';\n");
      assert.equal(captureWorkUnitCandidate(root, a.feature, a.runId), oldCandidate, 'import lies outside the authorized CU write scope');
      assert.equal(readWorkUnitCompletion(root, a.feature, a.runId)?.workUnitResults[0].status, 'missing_evidence');
      assert.equal(readWorkUnitCompletion(root, blueprint, parent.runId)?.workUnitResults[0].status, 'missing_evidence',
        'a later original-request read must not reuse the earlier readiness after real evidence expires on the same CU candidate');
      assert.equal(readWorkUnitCompletion(root, b.feature, b.runId)?.workUnitResults[0].status, 'satisfied');
      assert.deepEqual(parentResult().workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied', 'missing_evidence']);
    }, ownership);
  },
}];

const DEFECT: QualityDefect = { location: 'src/index.ets:1 导出目标页', consequence: 'correctness',
  counterexample: '初态 S 触发失败后目标仍取 PageA 常量，完成后落到错误页', evidence: ['src/index.ets#PageA'],
  close_condition: 'src/index.ets 不再导出 PageA，失败完成取 PageB' };

/** One construction round: calls return `replies` in order (the author only with `author`); later verifier calls judge with missing evidence. */
/** A device case that passes the framework's step check. */
const deviceCase = (id: string) => ({ id, steps: [{ touch: { by_id: 'list' } }, { wait_for: { by_id: 'PageB' } }], expected: '看到 PageB', acceptance: [] });

async function verifierRound(replies: string[], author = false, files: Record<string, string> = {}, options: {
  /** Overrides for the construction options under test. */
  construction?: Partial<Parameters<typeof runWorkUnitConstruction>[0]>;
  /** Files the n-th author call (1-based) writes before it returns. */
  authorWrites?: Record<number, Record<string, string>>;
  authorTargets?: Record<number, string[]>;
  /** The n-th author call's (1-based) return refused for its writes, with the refusal text. */
  authorRefused?: Record<number, string>;
  firstAuthorMaterial?: (material: object) => object;
  /** Reads the finished room before it is removed. */
  after?: (root: string, unit: ReturnType<typeof run>) => void;
  /** Resumes once after the final judgement was handed off; a function first changes what the project holds. */
  resumeTerminal?: true | ((unit: ReturnType<typeof run>) => void);
  toolResult?: (unit: ReturnType<typeof run>, tool: WorkUnitToolOperation, invokeId: string, candidate: string,
    explicitSelection?: boolean) => WorkUnitToolObservation | undefined;
  promises?: { items: WorkUnitExpectation[]; sourceText: string };
  ordinaryCandidate?: boolean;
} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-work-unit-verifier-')));
  const reader = OBSERVATIONS.readIndependentRequestExpectations;
  const items = options.promises?.items ?? [EXPECTED];
  const sourceText = options.promises?.sourceText;
  Object.assign(OBSERVATIONS, { readIndependentRequestExpectations: () => ({ items,
    sources: sourceText === undefined ? [] : [{ source_ref: items[0].source_ref, sha256: digest(sourceText), text: sourceText }],
    interpretations: [], invokeId: 'request-proof', providerSessionId: sourceText === undefined ? undefined : 'independent-source' }) });
  try {
    write(path.join(root, 'doc/requirement.md'), EXPECTED.expected_result);
    write(path.join(root, 'src/index.ets'), 'export const target = "PageB";\n');
    write(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Work unit', project_profile: { name: 'generic' } }));
    write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
    for (const [file, content] of Object.entries(files)) write(path.join(root, file), content);
    const unit = run(root, 'demo-feature', 'root-1');
    if (options.ordinaryCandidate) {
      const { initialDesignRequestOptions } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
      const { prepareDesignRequest } = require('../../scripts/utils/automatic-request') as typeof import('../../scripts/utils/automatic-request');
      const manifest = loadGoalRunManifestFromRun(root, unit.runId, { feature: unit.feature }) as import('../../scripts/utils/goal-manifest').InitialDesignGoalManifest;
      prepareDesignRequest(initialDesignRequestOptions(root, resolveProbeFrameworkRoot(root), manifest));
    }
    const ledger = path.join(unit.dir, 'events.jsonl');
    const calls: Array<{ label: string; prompt: string; session?: string; material?: unknown }> = [];
    const ran: WorkUnitToolOperation[] = [];
    let authors = 0;
    const invoke = async (label: 'work-unit-author' | 'work-unit-verifier', prompt: string, material: unknown, session?: string) => {
      const author = label === 'work-unit-author' ? ++authors : 0;
      if (author === 1 && options.firstAuthorMaterial) material = options.firstAuthorMaterial(material as object);
      calls.push({ label, prompt, session, material });
      const id = `${label}-i${calls.length}`;
      const written = author ? options.authorWrites?.[author] : undefined;
      const refused = author ? options.authorRefused?.[author] : undefined;
      const requestPath = `phases/${label}/${id}/request-e1.json`;
      const context = { feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase: label, adapter: 'codex', instruction: prompt,
        workInput: { material: { segments: [material] } } };
      const targets = options.authorTargets?.[author];
      if (targets) issuedAuthor(unit, id, targets, [], unit.runId, context);
      else {
        const request = JSON.stringify({ invoke_id: id, context, write_boundary: { executionRole: label === 'work-unit-author' ? 'author' : 'verifier' } });
        write(path.join(unit.dir, requestPath), request);
        unit.emit({ type: 'agent_invoke_start', phase: label, invoke_id: id, handoff_request: { path: requestPath, sha256: digest(request) } });
      }
      for (const [file, content] of Object.entries(written ?? {})) write(path.join(root, file), content);
      const rows = Object.keys(written ?? {}).map(file => ({ path: file, how: 'modified' }));
      if (written) unit.emit({ type: 'phase_write_observed', phase: label, invoke_id: id, ...refused
        ? { owned: [], observations: rows.map(row => ({ ...row, owner: label, roles: [{ kind: 'source', owner: label }], disposition: 'unattributed' })) }
        : { owned: rows } });
      if (refused) unit.emit({ type: 'phase_write_violation', phase: label, invoke_id: id,
        violations: [{ path: 'doc/features/demo-feature/tmp/steps.json', how: 'modified', violation: 'outside_authority', authority_confirmed: true }] });
      const output = replies[calls.length - 1] ?? (label === 'work-unit-author' ? '{}' : undefined)
        ?? JSON.stringify({ results: [{ expectation: 0, status: 'missing_evidence', actual: '设备未执行', evidence: [] }] });
      unit.emit({ type: 'agent_invoke_end', phase: label, invoke_id: id, provider_session_id: session ?? `native-${id}`, status: refused ? 'failed' : 'passed', exit_code: 0,
        readonly_enforced: label === 'work-unit-verifier', completion_observed: true, ...(refused ? { write_evidence_rejected: refused } : {}) });
      write(path.join(unit.dir, `phases/${label}/${id}/design-result.json`), JSON.stringify({ outcome: { invokeId: id, ok: true, output } }));
      return { started: true, ok: true, invokeId: id, output, detail: 'returned',
        ...(options.resumeTerminal && prompt.includes('本候选的真实工具原件') ? { handoff: true } : {}) } as never;
    };
    const construction: Parameters<typeof runWorkUnitConstruction>[0] = { projectRoot: root, frameworkRoot: resolveProbeFrameworkRoot(root), runDir: unit.dir,
      feature: unit.feature, runId: unit.runId, source: '原始来源', design: '设计', writeScope: '写界 src', allowAuthor: author, allowRepair: author,
      requestedTools: ['compile', 'testing'], history: () => loadAuthoritativeEvents(ledger), emit: unit.emit, invoke,
      runTool: async (operation, candidate, invokeId, _inputs, _compileForTesting, explicitSelection) => {
        ran.push(operation);
        return options.toolResult?.(unit, operation, invokeId, candidate, explicitSelection)
          ?? { operation: operation.operation, invoke_id: invokeId, successful: false, executed: false, evidence: [], detail: '本测试不启动设备' };
      }, ...options.construction };
    let outcome = await runWorkUnitConstruction(construction);
    if (options.resumeTerminal) {
      assert.equal(outcome.status, 'handoff', outcome.detail);
      if (options.resumeTerminal !== true) options.resumeTerminal(unit);
      outcome = await runWorkUnitConstruction(construction);
    }
    options.after?.(root, unit);
    return { outcome, calls, ran };
  } finally {
    Object.assign(OBSERVATIONS, { readIndependentRequestExpectations: reader });
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const receiptSource = 'src/records/index.ts';
const receiptTests = {
  first: 'src/records/first.test.ts', second: 'src/records/second.test.ts', third: 'src/records/third.test.ts',
  fourth: 'src/records/fourth.test.ts', larger: 'src/records/larger.test.ts',
};
const receiptSelection = (key: keyof typeof receiptTests, deliver?: boolean) => JSON.stringify({
  tools: [{ operation: 'ut', test_targets: [receiptTests[key]] }], ...(deliver === undefined ? {} : { deliver }),
});

function authorReceiptRound(replies: string[], mode: 'pass' | 'failure' | 'error' | 'errorThenPass' = 'pass', changeCandidate = false) {
  const cache = new Map<string, WorkUnitToolObservation>();
  const executions: string[] = [];
  const round = verifierRound(replies, true, {
    'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Records',
      project_profile: { name: 'generic' }, architecture: oneLayer() }),
    [receiptSource]: 'export const value = 14;',
    ...Object.fromEntries(Object.values(receiptTests).map(file => [file, 'export const observesRecord = true;'])),
  }, {
    construction: { requestedTools: [], allowedTools: ['ut'] },
    ...(changeCandidate ? { authorWrites: { 2: { [receiptSource]: 'export const value = 27;' } } } : {}),
    toolResult(unit, tool, id, candidate, explicit) {
      const test = tool.test_targets![0];
      const kind = mode === 'errorThenPass' ? test === receiptTests.first ? 'error' : 'pass' : mode;
      const cacheKey = JSON.stringify([candidate, test]);
      const previous = unit.tools.get(id) ?? (kind === 'error' && explicit ? undefined : cache.get(cacheKey));
      if (previous) return previous;
      executions.push(id);
      const name = `reads${path.basename(test, '.test.ts').replace(/^./u, letter => letter.toUpperCase())}`;
      const total = test === receiptTests.larger ? 2 : 1;
      const nativeSummary = { total, failure: Number(kind === 'failure'), error: Number(kind === 'error'), passed: kind === 'pass' ? total : 0 };
      const status = kind === 'pass' ? 'PASS' : 'FAIL';
      const actual = test === receiptTests.first ? 14 : 27;
      counterpart(unit, id, 'ut', `UT observed ${name}`, kind === 'pass', [receiptSource], undefined, {
        tests: [test], selection: tool, checks: () => [
          { id: 'request_ut_native', status, details: `records: requested=${total}; actual=${total}\n${name}=${actual}`,
            structured: { request_ut_native_summary: nativeSummary } },
          { id: 'request_test_execution', status, details: `total=${total}, failed=${Number(kind !== 'pass')}` },
        ],
      }, { 'ut-result.records.json': JSON.stringify({ testResult: {
        native_summary: nativeSummary, ...(kind === 'pass' ? { passed_tests: [{ suite: 'Records', test: name, actual }] }
          : { failures: [{ suite: 'Records', test: name, kind, actual, expected: 42, ...(kind === 'error' ? { status_code: -1 } : {}) }] }),
      } }) });
      const result = unit.tools.get(id)!;
      cache.set(cacheKey, result);
      return result;
    },
  });
  return round.then(result => ({ ...result, executions }));
}

const cases4688: Array<{ name: string; body(): void | Promise<void> }> = [{
  name: 'a malformed author return reissued with the original material counts actual edits across both calls',
  async body() {
    const investigating = JSON.stringify({ deliver: false });
    for (const changedAt of [undefined, 1, 2]) {
      const result = await verifierRound(['not JSON', ...Array(5).fill(investigating)], true, { 'first.py': 'ready\n' }, {
        promises: { items: [EXPECTED], sourceText: '核对静态产品。' },
        construction: { allowedTools: [], requestedTools: [] },
        authorTargets: { 1: ['first.py'], 2: ['first.py'], 3: ['first.py'], 4: ['first.py'] },
        ...(changedAt ? { authorWrites: { [changedAt]: { 'first.py': 'changed\n' } } } : {}),
      });
      const calls = result.calls.filter(call => call.label === 'work-unit-author');
      const materials = calls.map(call => call.material as { candidate_sha256: string; no_progress: number });
      assert.match(calls[1].prompt, /上次交回不能读回/);
      assert.deepEqual(materials[1], JSON.parse(JSON.stringify(materials[0])));
      assert.equal(calls[1].session, 'native-work-unit-author-i1');
      assert.equal(result.outcome.status, 'wait', result.outcome.detail);
      assert.equal(result.outcome.noProgress, true);
      assert.deepEqual(materials.map(item => item.no_progress), changedAt ? [0, 0, 0, 1] : [0, 0, 1], String(changedAt));
    }
  },
}, {
  name: 'an initial or repeated product signature with unchanged bytes counts no author progress',
  async body() {
    const investigating = JSON.stringify({ deliver: false });
    // A flat project's root-level Python files are known source from the outset. A file in an
    // unclaimed directory becomes a candidate input only when that exact product is signed.
    for (const [prefix, known] of [['', true], ['extras/', false]] as const) for (const changed of [false, true]) {
      const first = `${prefix}first.py`, another = `${prefix}another.py`;
      const result = await verifierRound(Array(5).fill(investigating), true, { [first]: 'ready\n', [another]: 'ready\n' }, {
        promises: { items: [EXPECTED], sourceText: '核对静态产品。' },
        construction: { allowedTools: [], requestedTools: [] },
        authorTargets: { 1: [first], 2: [another], 3: [another] },
        ...(changed ? { authorWrites: { 1: { [first]: 'changed\n' } } } : {}),
      });
      const calls = result.calls.filter(call => call.label === 'work-unit-author').map(call => call.material as {
        candidate_sha256: string; no_progress: number;
      });
      assert.equal(result.outcome.status, 'wait', result.outcome.detail);
      assert.equal(result.outcome.noProgress, true);
      assert.deepEqual(calls.map(call => call.no_progress), changed ? [0, 0, 1] : [0, 1]);
      if (known && !changed) assert.equal(calls[1].candidate_sha256, calls[0].candidate_sha256);
      else assert.notEqual(calls[1].candidate_sha256, calls[0].candidate_sha256);
    }
  },
}, {
  name: 'second self-check receipts with equal summaries reach the requesting author before independent verification',
  async body() {
    for (const [deliver, kind] of [[undefined, 'pass'], [false, 'pass'], [true, 'pass'], [false, 'failure']] as const) {
      const round = await authorReceiptRound([receiptSelection('first', false), receiptSelection('second', deliver), '{"deliver":false}'], kind);
      const handback = round.calls[2];
      assert.equal(handback?.label, 'work-unit-author');
      assert.equal(handback.session, 'native-work-unit-author-i1');
      assert.match(handback.prompt, /readsSecond/);
      assert.deepEqual((handback.material as { self_checks: WorkUnitToolObservation[] }).self_checks.map(tool => tool.invoke_id),
        ['work-unit-author-i2-self-1']);
      assert.deepEqual(round.executions, ['work-unit-author-i1-self-1', 'work-unit-author-i2-self-1']);
    }
  },
}, {
  name: 'the whole judgment can finish after the new receipt and an earlier selection does not require another handback',
  async body() {
    const verdict = JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: 'The expected record was observed',
      evidence: ['src/index.ets#L1'] }] });
    for (const delivery of ['{"deliver":true}', receiptSelection('first', true)]) {
      const round = await authorReceiptRound(['{"verify":"all"}', verdict, receiptSelection('first', false), receiptSelection('second'), delivery]);
      assert.equal(round.outcome.status, 'complete', round.outcome.detail);
      assert.deepEqual(round.calls.map(call => call.label), [
        'work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-author', 'work-unit-author',
      ]);
      assert.match(round.calls[4].prompt, /readsSecond/);
      assert.equal(round.calls[4].session, 'native-work-unit-author-i1');
      assert.deepEqual(round.executions, ['work-unit-author-i3-self-1', 'work-unit-author-i4-self-1']);
    }
  },
}, {
  name: '独立判词缺证后引用共同拒装，立即暂停并保留各项结论',
  async body() {
    const selection = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-1')] }], verify: 'all' });
    const verdict = JSON.stringify({ results: [0, 1].map(expectation => ({ expectation, status: 'missing_evidence',
      actual: '设备拒绝覆盖安装，未到观察点', evidence: [], author_action: false })) });
    const blocked = JSON.stringify({ cannot_continue: [{ expectations: [0, 1], attempted: 'work-unit-author-i1-self-1',
      cause: 'install_downgrade', reason: '需要设备持有人恢复覆盖条件' }] });
    const round = await verifierRound([selection, verdict, blocked], true, {}, {
      construction: { requestedTools: [], allowedTools: ['testing'], authorityBasis: 'scope' },
      promises: { items: [EXPECTED, SEARCH], sourceText: '两项行为需要在原设备验证。' },
      toolResult(unit, tool, id, candidate) {
        const file = 'doc/blocked.json';
        const content = JSON.stringify({ reason: 'install_downgrade' });
        write(path.join(unit.root, file), content);
        const result: WorkUnitToolObservation = { operation: tool.operation, invoke_id: id, executed: false, successful: false,
          evidence: [{ path: file, sha256: digest(content) }], detail: '拒装',
          obstacles: [{ device: 'serial', bundle: 'example.demo', cause: 'install_downgrade', condition: '设备版本更高', remedy: '设备持有人核实版本' }] };
        unit.emit({ type: 'harness_end', phase: tool.operation, work_unit_evidence_tool: tool.operation, invoke_id: id,
          candidate_sha256: candidate, work_unit_tool_result: result });
        return result;
      },
    });
    assert.equal(round.outcome.status, 'wait');
    assert.equal(round.outcome.waitKind, 'external');
    assert.equal(round.outcome.noProgress, undefined);
    assert.match(round.outcome.detail, /独立预期 0、1 缺证.*设备版本更高.*doc\/blocked.json/);
    assert.equal(round.calls.length, 3);
  },
}, {
  name: 'alternating previously handed back checks only reuses receipts and reaches no-progress',
  async body() {
    for (const second of ['second', 'larger'] as const) {
      const round = await authorReceiptRound([receiptSelection('first', false), receiptSelection(second, false),
        receiptSelection('first', false), receiptSelection(second, false)]);
      assert.deepEqual(round.executions, ['work-unit-author-i1-self-1', 'work-unit-author-i2-self-1']);
      assert.equal(round.calls.length, 4);
      assert.equal(round.outcome.status, 'wait');
      assert.equal(round.outcome.noProgress, true);
      assert.deepEqual(round.ran.map(tool => tool.test_targets?.[0]), [receiptTests.first, receiptTests[second], receiptTests.first, receiptTests[second]]);
    }
  },
}, {
  name: 'alternating UT execution errors stop on previously returned facts rather than fresh invocation IDs',
  async body() {
    const replies = Array.from({ length: 6 }, (_, index) => receiptSelection(index % 2 ? 'second' : 'first', false));
    const round = await authorReceiptRound(replies, 'error');
    assert.equal(round.executions.length, 4);
    assert.equal(round.calls.length, 4);
    assert.equal(round.outcome.status, 'wait');
    assert.equal(round.outcome.noProgress, true);
    assert.deepEqual(round.calls.map(call => (call.material as { no_progress: number }).no_progress), [0, 0, 0, 1]);
  },
}, {
  name: 'three fresh passing UT receipts reach the author after an earlier UT execution error',
  async body() {
    const replies = [receiptSelection('first', false), receiptSelection('second', false), receiptSelection('third', false),
      receiptSelection('fourth', false), '{"deliver":false}'];
    const round = await authorReceiptRound(replies, 'errorThenPass');
    assert.deepEqual(round.executions, ['work-unit-author-i1-self-1', 'work-unit-author-i2-self-1',
      'work-unit-author-i3-self-1', 'work-unit-author-i4-self-1']);
    for (const [index, name] of ['readsSecond', 'readsThird', 'readsFourth'].entries()) {
      const handback = round.calls[index + 2];
      assert(handback, `${name} receipt not returned: ${round.outcome.detail}`);
      assert.equal(handback.label, 'work-unit-author');
      assert.equal(handback.session, 'native-work-unit-author-i1');
      assert(handback.prompt.includes(name));
      assert.deepEqual((handback.material as { self_checks: WorkUnitToolObservation[] }).self_checks.map(tool => [tool.invoke_id, tool.successful]),
        [[round.executions[index + 1], true]]);
    }
  },
}, {
  name: 'a check returned on the previous candidate cannot consume a receipt on the changed candidate',
  async body() {
    const round = await authorReceiptRound([receiptSelection('first', false), receiptSelection('first', false), '{"deliver":false}'], 'pass', true);
    assert.deepEqual(round.executions, ['work-unit-author-i1-self-1', 'work-unit-author-i2-self-1']);
    const previous = round.calls[1].material as { candidate_sha256: string };
    const received = round.calls[2].material as { candidate_sha256: string; self_checks: WorkUnitToolObservation[] };
    assert.notEqual(received.candidate_sha256, previous.candidate_sha256);
    assert.deepEqual(received.self_checks.map(tool => tool.invoke_id), [round.executions[1]]);
  },
}, {
  name: '反复由工具改写未知产品输入时保留真实反馈并沿既有无进展出口停止',
  async body() {
    const value = 'shared/catalog/value.data';
    const test = 'src/example/record.test.ts';
    const selected = JSON.stringify({ tools: [{ operation: 'ut', test_targets: [test] }], deliver: false });
    let executions = 0;
    const round = await verifierRound(Array(6).fill(selected), true, { [value]: '0\n', [test]: 'export const check = true;\n' }, {
      ordinaryCandidate: true, promises: { items: [EXPECTED], sourceText: '核对实际结果。' },
      construction: { requestedTools: [], allowedTools: ['ut'], managedExecutionOnly: true },
      authorTargets: { 1: ['src/index.ets'], 2: ['src/index.ets'], 3: ['src/index.ets'], 4: ['src/index.ets'] },
      toolResult(unit, _tool, id) {
        write(path.join(unit.root, value), `${++executions}\n`);
        const file = `doc/features/${unit.feature}/ut/reports/${unit.runId}-${id}/script-report.json`;
        const bytes = JSON.stringify({ checks: [{ id: 'request_ut_native', status: 'PASS', details: 'same execution' }] });
        write(path.join(unit.root, file), bytes);
        return { operation: 'ut', invoke_id: id, successful: false, executed: false, evidence: [{ path: file, sha256: digest(bytes) }],
          detail: `原件 ${file}；实际检查前后候选不一致，原件不能证明落盘版本。涉及 ${value}` };
      },
    });
    assert.equal(round.outcome.status, 'wait', round.outcome.detail);
    assert.equal(round.outcome.noProgress, true, round.outcome.detail);
    assert.equal(executions, 3);
    const authors = round.calls.filter(call => call.label === 'work-unit-author');
    assert(authors[1].prompt.includes(value));
    assert.deepEqual(authors.map(call => (call.material as { no_progress: number }).no_progress), [0, 0, 1]);
  },
}, {
  name: '同批多工具及自动编译前置漂移不会重复清零无进展，真实新执行和作者修复仍可继续',
  async body() {
    const value = 'shared/catalog/value.data';
    const test = 'src/example/record.test.ts';
    for (const scenario of ['last', 'compile-prerequisite', 'two-tools', 'once', 'resolved-after-repeat', 'author-repair'] as const) {
      const automatic = scenario === 'compile-prerequisite';
      const selection = automatic ? [{ operation: 'testing', device_plan: [deviceCase('TC-1')] }]
        : [{ operation: 'compile' }, { operation: 'ut', test_targets: [test] }];
      const selected = JSON.stringify({ tools: selection, deliver: false });
      let compiles = 0, actualUt = 0, blocked = 0, lastDrift = false;
      const stableAfter = scenario === 'once' ? 1 : scenario === 'resolved-after-repeat' ? 2 : undefined;
      const replies = stableAfter !== undefined ? [...Array(stableAfter + 1).fill(selected), ...Array(3).fill('{"deliver":false}')] : Array(8).fill(selected);
      const round = await verifierRound(replies, true, { [value]: '0\n', [test]: 'export const check = true;\n' }, {
        ordinaryCandidate: true, promises: { items: [EXPECTED], sourceText: '核对实际结果。' },
        construction: { requestedTools: [], allowedTools: automatic ? ['compile', 'testing'] : ['compile', 'ut'],
          authorTestingNeedsCompile: automatic, managedExecutionOnly: true },
        authorTargets: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [i + 1, ['src/index.ets']])),
        ...(scenario === 'author-repair' ? { authorWrites: { 3: { 'src/index.ets': 'export const target = "Repair";\n' } } } : {}),
        toolResult(unit, tool, id) {
          if (tool.operation === 'compile') {
            compiles++;
            assert(compiles <= (scenario === 'author-repair' ? 6 : 4), `${scenario}: 无新事实仍派发第 ${compiles} 批`);
            lastDrift = scenario !== 'last' && (stableAfter === undefined || compiles <= stableAfter);
            if (lastDrift) {
              write(path.join(unit.root, value), `${compiles}\n`);
              const file = `doc/features/${unit.feature}/compile/reports/${unit.runId}-${id}/compile-report.json`;
              const bytes = JSON.stringify({ checks: [] });
              write(path.join(unit.root, file), bytes);
              return { operation: 'compile', invoke_id: id, successful: false, executed: false, evidence: [{ path: file, sha256: digest(bytes) }],
                detail: `原件 ${file}；实际检查前后候选不一致，原件不能证明落盘版本。涉及 ${value}` };
            }
            return { operation: 'compile', invoke_id: id, successful: true, executed: true, evidence: [], detail: '实际编译通过' };
          }
          assert.equal(tool.operation, 'ut');
          if (scenario === 'last') {
            actualUt++;
            write(path.join(unit.root, value), `${actualUt}\n`);
            const file = `doc/features/${unit.feature}/ut/reports/${unit.runId}-${id}/script-report.json`;
            const bytes = JSON.stringify({ checks: [{ id: 'request_ut_native', status: 'PASS', details: 'same execution' }] });
            write(path.join(unit.root, file), bytes);
            return { operation: 'ut', invoke_id: id, successful: false, executed: false, evidence: [{ path: file, sha256: digest(bytes) }],
              detail: `原件 ${file}；实际检查前后候选不一致，原件不能证明落盘版本。涉及 ${value}` };
          }
          if (lastDrift) {
            blocked++;
            return { operation: 'ut', invoke_id: id, successful: false, executed: false, evidence: [],
              detail: '前一操作改动了当前候选，请依据实际变化重新选择尚需核验的操作。' };
          }
          actualUt++;
          return { operation: 'ut', invoke_id: id, successful: true, executed: true, evidence: [], detail: '真实执行选中单测通过' };
        },
      });
      assert.equal(round.outcome.status, 'wait', scenario);
      assert.equal(round.outcome.noProgress, true, `${scenario}: ${round.outcome.detail}`);
      const authors = round.calls.filter(call => call.label === 'work-unit-author');
      assert(authors[1].prompt.includes(value), scenario);
      const progress = authors.map(call => (call.material as { no_progress: number }).no_progress);
      if (stableAfter !== undefined) {
        assert.equal(actualUt, 1);
        assert.equal(compiles, stableAfter + 1);
        assert.equal(progress[stableAfter + 1], 0);
        assert(authors[stableAfter + 1].prompt.includes('真实执行选中单测通过'));
      } else if (scenario === 'author-repair') {
        assert.equal(progress[2], 1);
        assert.equal(progress[3], 0);
        assert.equal(compiles, 5);
      } else {
        assert.equal(compiles, 3, scenario);
        assert.deepEqual(progress, [0, 0, 1], scenario);
        if (scenario === 'last') assert.equal(actualUt, 3);
        else if (!automatic) assert.equal(blocked, 3);
        else assert.deepEqual(round.ran.map(tool => tool.operation), ['compile', 'compile', 'compile']);
      }
    }
  },
}, {
  name: 'an explicit UT retry returns its own observation and repeated errors use the normal author no-progress exit',
  async body() {
    const source = 'src/example/record.ts', test = 'src/example/record.test.ts';
    const selection = { operation: 'ut' as const, test_targets: [test] };
    const selected = JSON.stringify({ tools: [selection], deliver: false });
    const summaries = { total: 2, failure: 0, error: 1, passed: 1 };
    const wasExplicit: Array<boolean | undefined> = [];
    const round = await verifierRound([selected, selected, selected], true, {
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Record',
        project_profile: { name: 'generic' }, architecture: oneLayer() }),
      [source]: 'export const current = 1;', [test]: 'export const checks = true;',
    }, {
      construction: { requestedTools: [], allowedTools: ['ut'], managedExecutionOnly: true },
      toolResult(unit, tool, id, _candidate, explicit) {
        wasExplicit.push(explicit);
        counterpart(unit, id, 'ut', 'an observation was not reached', false, [source], undefined, {
          selection: tool, tests: [test], checks: () => [
            { id: 'request_ut_native', status: 'FAIL', details: '1/2 observed', structured: { request_ut_native_summary: summaries } },
          ],
        }, { 'ut-result.records.json': JSON.stringify({ testResult: {
          failures: [{ suite: 'Records', test: 'loads', kind: 'error', status_code: -1, message: 'varies ' + id }],
        } }) });
        return unit.tools.get(id);
      },
    });
    assert.deepEqual(wasExplicit, [true, true, true]);
    assert.deepEqual(round.calls.map(call => call.label), Array(3).fill('work-unit-author'));
    assert.deepEqual(round.calls.map(call => (call.material as { no_progress: number }).no_progress), [0, 0, 1]);
    assert((round.calls[2].material as { self_checks: WorkUnitToolObservation[] }).self_checks[0].invoke_id.includes('i2-self-1'));
    assert(!round.calls.some(call => call.prompt.includes('即席自查的步骤文件')));
    assert.match(round.outcome.detail, /实际交回，当前结果无决策变化/);
  },
}, {
  name: 'repeating the same UT Error with scoped or whole verification stops at the existing no-progress boundary',
  async body() {
    const source = 'src/example/record.ts', test = 'src/example/record.test.ts', second = 'src/example/second.test.ts';
    const tools = [{ operation: 'ut' as const, test_targets: [test, second] }];
    const items = ['读取第一条记录', '读取第二条记录'].map(action => ({ source_ref: 'doc/requirement.md',
      initial_state: '记录已保存', action, expected_result: '返回保存值', close_condition: '逐例比较读回值' }));
    const sourceText = '用具名单测分别核对两条记录的读回值。';
    const missing = (expectation: number) => ({ expectation, status: 'missing_evidence',
      actual: '没有取得本项结果', evidence: [], author_action: false });
    for (const scenario of [{ verify: [0] }, { verify: 'all' }, { verify: 'all', changeScope: true }]) {
      const { verify, changeScope } = scenario;
      const selected = JSON.stringify({ tools, verify });
      const unobserved = JSON.stringify({ results: verify === 'all' ? [missing(0), missing(1)] : [missing(0)] });
      const chosenSubset = JSON.stringify({ tools: [{ operation: 'ut', test_targets: [test] }], verify });
      const pointer = 'doc/features/demo-feature/ut/reports/root-1-work-unit-author-i5-self-1/actual.json#/testResult/passed_tests/0/actual';
      const partiallyObserved = JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: '第一条读回 14', evidence: [pointer] }, missing(1)],
        review: { coverage: { read: [source], unread: [] }, defects: [] } });
      let executions = 0;
      const round = await verifierRound([selected, unobserved, selected, unobserved, changeScope ? chosenSubset : selected,
        changeScope ? partiallyObserved : unobserved, '{"deliver":true}', partiallyObserved], true, {
        'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Record',
          project_profile: { name: 'generic' }, architecture: oneLayer() }),
        'doc/requirement.md': sourceText, [source]: 'export const current = 14;',
        [test]: 'export const expected = 14;', [second]: 'export const expected = 27;',
      }, {
        promises: { items, sourceText },
        construction: { requestedTools: [], allowedTools: ['ut'] },
        toolResult(unit, tool, id, _candidate, explicit) {
          assert.equal(explicit, true);
          executions++;
          const passed = tool.test_targets?.length === 1;
          const original = counterpart(unit, id, 'ut', passed ? { testResult: { passed_tests: [{ suite: 'Records', test: 'readsFirst', actual: 14 }] } }
            : 'execution stopped at the same point', passed, [source], undefined, {
            selection: tool, tests: tool.test_targets, checks: () => [{ id: 'request_ut_native', status: passed ? 'PASS' : 'FAIL',
              structured: { request_ut_native_summary: { total: 1, failure: 0, error: passed ? 0 : 1, passed: passed ? 1 : 0 } } }],
          });
          if (passed) assert.equal(fact(original, '/testResult/passed_tests/0/actual'), pointer);
          return unit.tools.get(id);
        },
      });
      assert.equal(executions, 3, JSON.stringify(scenario));
      assert.deepEqual(round.calls.slice(0, 6).map(call => call.label), [
        'work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier',
      ], JSON.stringify(scenario));
      assert.deepEqual((round.calls[5].material as { expectation_numbers: number[] }).expectation_numbers, verify === 'all' ? [0, 1] : [0]);
      if (changeScope) {
        const continued = round.calls[6];
        assert.equal(continued?.label, 'work-unit-author');
        const material = continued.material as { no_progress: number; feedback: WorkUnitEvidenceResult[] };
        assert.equal(material.no_progress, 0);
        assert.deepEqual(material.feedback.map(item => item.status), ['satisfied', 'missing_evidence']);
      } else {
        assert.equal(round.calls.length, 6);
        assert.match(round.outcome.detail, /实际交回，当前结果无决策变化/);
      }
    }
  },
}, {
  name: 'an errored UT can be repeated on the actual allowed subset without reopening unchanged facts',
  async body() {
    const source = 'src/example/record.ts', test = 'src/example/record.test.ts';
    const other = 'src/example/other.test.ts', outside = 'src/example/outside.test.ts';
    const tools = [{ operation: 'ut' as const, test_targets: [test] }];
    const summaries = { total: 2, failure: 0, error: 1, passed: 1 };
    const first = JSON.stringify({ tools: [{ operation: 'ut', test_targets: [test, outside] }] });
    const report = JSON.stringify({ tools, results: [{ expectation: 0, status: 'missing_evidence',
      actual: '执行没有读回所需的记录', evidence: [], author_action: false }] });
    const wasExplicit: Array<boolean | undefined> = [];
    const round = await verifierRound([first, report, report], false, {
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Verifier record',
        project_profile: { name: 'generic' }, architecture: oneLayer() }),
      [source]: 'export const current = 1;', [test]: 'export const checks = true;',
      [other]: 'export const another = true;', [outside]: 'export const unapproved = true;',
    }, {
      construction: { requestedTools: ['ut'], allowedTools: ['ut'], verifyOnly: true, testTargetsFixed: true, testTargets: [test, other] },
      toolResult(unit, tool, id, _candidate, explicit) {
        wasExplicit.push(explicit);
        if (!unit.tools.has('previous-pass')) {
          counterpart(unit, 'previous-pass', 'ut', 'previously observed', true, [source], undefined, {
            selection: tool, tests: [test], checks: () => [],
          });
        }
        counterpart(unit, id, 'ut', 'an observation was not reached', false, [source], undefined, {
          selection: tool, tests: [test], checks: () => [
            { id: 'request_ut_native', status: 'FAIL', details: '1/2 observed', structured: { request_ut_native_summary: summaries } },
          ],
        }, { 'ut-result.records.json': JSON.stringify({ testResult: {
          failures: [{ suite: 'Records', test: 'loads', kind: 'error', status_code: -1, message: 'different stack ' + id }],
        } }) });
        return unit.tools.get(id);
      },
      after(_root, unit) {
        assert(unit.tools.get('previous-pass')?.successful);
      },
    });
    assert.deepEqual(wasExplicit, [true, true]);
    assert.deepEqual(round.ran.map(operation => operation.test_targets), [[test], [test]]);
    assert.match(round.calls[1].prompt, /不能运行 src\/example\/outside\.test\.ts/);
    assert.equal(round.calls[1].label, 'work-unit-verifier');
    assert.equal(round.calls[2].session, round.calls[1].session);
    const current = (round.calls[2].material as { tools: WorkUnitToolObservation[] }).tools;
    assert(current.some(item => item.invoke_id.includes('i2-tool-1')));
    assert(!current.some(item => item.invoke_id === 'previous-pass'), 'an older PASS cannot cover the latest Error for the same selection');
  },
}, {
  name: 'an older formal UT pass does not cover a later same-scope execution error',
  body() {
    const promise = { source_ref: 'doc/requirement.md', initial_state: '记录已载入', action: '按键读回记录',
      expected_result: '返回保存值 14', close_condition: '按检查用例比较读回值' };
    room([promise], root => {
      const tests = 'src/record-values.test.ts', other = 'src/record-count.test.ts';
      for (const file of [tests, other]) write(path.join(root, file), 'export const recordValue = 14;\n');
      const unit = run(root, 'current-ut-execution', 'root-1');
      const record = (id: string, test: string, errors = 0) => counterpart(unit, id, 'ut', {
        testResult: { passed_tests: [{ suite: 'Records', test: 'readsSavedValue', actual: 14 }] },
      }, errors === 0, [test], undefined, {
        tests: [test], selection: { operation: 'ut', test_targets: [test] }, checks: () => [{ id: 'request_ut_native',
          status: errors ? 'FAIL' : 'PASS', structured: { request_ut_native_summary: { total: 1 + errors, passed: 1, failure: 0, error: errors } } }],
      });
      const required = ['ut'];
      const location = '/testResult/passed_tests/0/actual';
      const oldValue = fact(record('first-pass', tests), location);
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      verified(unit, 'first-verdict', [proven(promise, [oldValue])], required);
      assert.equal(read().completionEligible, true);
      assert.equal(read().verificationComplete, true);

      record('other-scope-error', other, 1);
      assert.equal(read().completionEligible, true, 'an unrelated scope does not supersede this pass');

      const observedValue = fact(record('same-scope-error', tests, 1), location);
      const afterError = read();
      assert.equal(afterError.completionEligible, false, 'the latest error is known before a new independent verdict');
      assert.equal(afterError.verificationComplete, false);
      assert(afterError.reasons.some(reason => reason.includes('缺当前候选的 ut 实际检查')));
      assert.equal(afterError.workUnitResults[0].status, 'satisfied');
      assert(afterError.workUnitResults[0].evidence.includes(oldValue));

      verified(unit, 'error-verdict', [proven(promise, [observedValue])], required);
      const afterVerdict = read();
      assert.equal(afterVerdict.completionEligible, false);
      assert.equal(afterVerdict.verificationComplete, false);
      assert.equal(afterVerdict.workUnitResults[0].status, 'satisfied');
      assert(afterVerdict.workUnitResults[0].evidence.includes(observedValue));

      const freshValue = fact(record('recovered-pass', tests), location);
      verified(unit, 'recovered-verdict', [proven(promise, [freshValue])], required);
      assert.equal(read().completionEligible, true);
      assert.equal(read().verificationComplete, true);
      assert(read().workUnitResults[0].evidence.includes(freshValue));
      assert(fs.existsSync(path.join(root, oldValue.split('#')[0])));
      assert(fs.existsSync(path.join(root, observedValue.split('#')[0])));

      const otherValue = fact(record('other-scope-pass', other), location);
      verified(unit, 'other-scope-verdict', [proven(promise, [otherValue])], required);
      record('second-same-scope-error', tests, 1);
      assert.equal(read().completionEligible, true, 'a pass with its own unaffected scope is still valid');
      assert(read().workUnitResults[0].evidence.includes(otherValue));
    });
  },
}, {
  name: '6766f16d a terminal verdict returned during handoff is read after reusing the tool that preceded it',
  async body() {
    const verdict = JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: 'PageB', evidence: ['src/index.ets#L1'] }] });
    for (const selection of [JSON.stringify({ tools: [{ operation: 'compile' }] }), verdict]) {
      const { calls, ran, outcome } = await verifierRound([selection, verdict], false,
        { 'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Work unit', project_profile: { name: 'hmos-app' } }) }, {
          resumeTerminal: true,
          construction: { requestedTools: ['compile'], allowedTools: ['compile'], verifyOnly: true },
          toolResult(unit, tool, invokeId) {
            counterpart(unit, invokeId, tool.operation, 'current build');
            return unit.tools.get(invokeId);
          },
        });
      assert.equal(outcome.status, 'verified', outcome.detail);
      assert.equal(calls.length, 2, 'resume must consume the returned terminal judgment');
      assert.deepEqual(ran.map(tool => tool.operation), ['compile']);
    }
  },
}, {
  name: '5a1317dd a returned verdict on one compile run cannot settle a resume whose compile had to run again',
  async body() {
    const verdict = JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: 'PageB', evidence: ['src/index.ets#L1'] }] });
    const { calls, ran, outcome } = await verifierRound([JSON.stringify({ tools: [{ operation: 'compile' }] }), verdict, verdict], false,
      { 'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Work unit', project_profile: { name: 'hmos-app' } }) }, {
        resumeTerminal(unit) {
          const report = [...unit.tools.values()][0].evidence.find(ref => ref.path.endsWith('/script-report.json'))!;
          write(path.join(unit.root, report.path), '{"checks":[],"edited":true}');
        },
        construction: { requestedTools: ['compile'], allowedTools: ['compile'], verifyOnly: true },
        toolResult(unit, tool, invokeId) {
          const id = unit.tools.has(invokeId) ? `${invokeId}-2` : invokeId;
          counterpart(unit, id, tool.operation, 'current build', true, undefined, undefined, { checks: () => [] });
          return unit.tools.get(id);
        },
        after: (_root, unit) => assert(!loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')).some(event => event.type === 'work_unit_evidence')),
      });
    assert.equal(outcome.status, 'handoff', outcome.detail);
    assert.deepEqual(ran.map(tool => tool.operation), ['compile', 'compile']);
    assert.deepEqual(calls.slice(1).map(call => (call.material as { tools: WorkUnitToolObservation[] }).tools.map(tool => tool.invoke_id)),
      [['work-unit-verifier-i1-tool-1'], ['work-unit-verifier-i1-tool-1-2']], 'the new run gets its own judgement');
  },
}, {
  name: '6766f16d the author receives formal device and UT results and the independent party reuses both without rerunning mandatory checks',
  async body() {
    const testFile = 'src/src/ohosTest/ets/test/Ledger.test.ets';
    const selection: WorkUnitToolOperation[] = [{ operation: 'testing', device_plan: [deviceCase('TC-1')] },
      { operation: 'ut', test_targets: [testFile] }];
    const pathFor = (operation: 'ut' | 'testing', index: number, file: string) =>
      `doc/features/demo-feature/${operation}/reports/root-1-work-unit-author-i1-self-${index}/${file}#/observation`;
    const screen = pathFor('testing', 1, 'ui-dump.json'), ut = pathFor('ut', 2, 'actual.json');
    const reply = JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: '界面显示目标页，且断言证明提交项', evidence: [screen, ut] }],
      review: { coverage: { read: ['src/index.ets'], unread: [] }, defects: [] } });
    const { calls, ran, outcome } = await verifierRound([JSON.stringify({ tools: selection }), '{}', reply], true,
      { [testFile]: "export default function ledger() { describe('ledger', () => { it('submitted', 0, () => {}); }); }\n",
        'src/src/ohosTest/module.json5': '{"module":{"name":"entry_test"}}',
        'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Work unit', project_profile: { name: 'hmos-app' } }) }, {
        construction: { requestedTools: ['testing', 'ut'], allowedTools: ['testing', 'ut'], canTest: file => file === testFile },
        toolResult(unit, tool, invokeId) {
          counterpart(unit, invokeId, tool.operation, tool.operation === 'testing' ? '点击后看到目标页' : '提交第二项');
          return unit.tools.get(invokeId);
        },
        after(root, unit) {
          const read = readWorkUnitCompletion(root, unit.feature);
          assert.deepEqual(read?.evidenceCounts, { independentDeviceBatches: 0, promisesUsingAuthorOriginals: 1, expiredOriginalsRejected: 0 },
            JSON.stringify({ result: read?.workUnitResults, originals: [...unit.tools.values()].map(tool => [tool.invoke_id, tool.observations]) }));
        },
      });
    assert.deepEqual(ran.map(tool => tool.operation), ['testing', 'ut']);
    assert.deepEqual(calls.map(call => call.label), ['work-unit-author', 'work-unit-author', 'work-unit-verifier']);
    assert.equal(calls[1].session, 'native-work-unit-author-i1');
    for (const call of calls.slice(1)) {
      assert(call.prompt.includes(screen.split('#')[0]) && call.prompt.includes(ut.split('#')[0]), call.prompt);
    }
    assert.equal(outcome.status, 'complete', outcome.detail);
  },
}, {
  name: 'waiting home and status show the signed tool gap without copying the answer or proposing repair for verification only',
  body() {
    for (const verify of [true, false]) room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1', undefined, true, verify ? ['review', 'ut', 'testing'] : []);
      counterpart(unit, 'earlier-device-pass', 'testing', '早一次同候选真机执行已通过');
      const testReport = 'doc/features/demo-feature/ut/reports/root-1-ut/script-report.json';
      const native = JSON.stringify({ checks: [{ id: 'request_execution_inputs_changed', category: 'structure',
        severity: 'BLOCKER', status: 'FAIL', details: 'test/source bytes changed during execution; run again' }] });
      write(path.join(root, testReport), native);
      unit.tools.set('ut', { invoke_id: 'ut', operation: 'ut', executed: true, successful: false, detail: 'UT 未取得针对当前输入的结论',
        evidence: [{ path: testReport, sha256: digest(native) }] });
      unit.tools.set('testing', { invoke_id: 'testing', operation: 'testing', executed: false, successful: false,
        detail: '无法唯一定位获准设备，本次不改投设备或替换安装。', evidence: [] });
      verified(unit, 'verifier', [{ expectation: EXPECTED, status: 'counterexample', actual: '仍到错误页面',
        evidence: ['src/index.ets#L1'] }], ['ut', 'testing']);
      const raw = ('逐项关闭条件，不属于首页摘要。\n').repeat(50);
      unit.emit({ type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting', run_disposition: 'WAITING', run_wait_kind: 'external', error: raw });

      const page = renderRequirementHome(root, unit.feature);
      const first = page.split('## 独立结论')[0];
      assert.match(first, /无法唯一定位获准设备.*设备维护方可补/);
      assert.match(first, /输入绑定发生变化.*script-report\.json/);
      assert.match(first, /原调用已结束后.*对原运行显式续作/);
      assert(!first.includes('逐项关闭条件，不属于首页摘要') && !first.includes('--force-resume'));
      assert.equal(first.includes('原施工作者可补'), !verify);
      if (verify) assert(!first.includes('construction'));
      assert(page.includes('仍到错误页面'), 'per-item evidence stays in the conclusions');

      const parsed = loadGoalRunManifestFromRun(root, unit.runId, { feature: unit.feature });
      assert(isInitialDesignManifest(parsed));
      const status = () => initialDesignDeliveryLines(projectInitialDesignDelivery({ projectRoot: root,
        frameworkRoot: resolveProbeFrameworkRoot(root), manifest: parsed }), root).join('\n');
      const before = fs.readFileSync(path.join(unit.dir, 'events.jsonl'), 'utf8');
      const human = status();
      assert.match(human, /负责方 设备维护方/);
      if (verify) assert.match(human, /当前职责：独立核验/);
      assert(!human.includes('逐项关闭条件，不属于首页摘要') && !human.includes('--force-resume'));
      assert.equal(fs.readFileSync(path.join(unit.dir, 'events.jsonl'), 'utf8'), before);

      const pause = (error: string) => unit.emit({ type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting',
        run_disposition: 'WAITING', run_wait_kind: 'external', error });
      for (const detail of ['当前请求已取消；成果与未完项保留。', '原用户时限已到；保留当前候选。',
        '原工具已发起。等原进程交回或核实其已退出后继续。']) {
        pause(detail);
        for (const text of [status(), renderRequirementHome(root, unit.feature).split('## 独立结论')[0]]) {
          assert(text.includes(detail), text);
          assert(!text.includes('显式续作') && !text.includes('设备维护方可补'), text);
          if (detail.startsWith('原工具已发起')) assert(text.includes('观察原运行'), text);
        }
      }
      unit.emit({ type: 'harness_start', phase: 'testing', invoke_id: 'unsettled-testing', work_unit_evidence_tool: 'testing',
        candidate_sha256: captureWorkUnitCandidate(root, unit.feature, unit.runId) });
      pause('本轮实际检查未交回。');
      for (const text of [status(), renderRequirementHome(root, unit.feature).split('## 独立结论')[0]]) {
        assert(text.includes('尚未确认原调用已交回或退出') && text.includes('观察原运行'), text);
        assert(!text.includes('显式续作'), text);
      }
      unit.emit({ type: 'run_end', status: 'HALTED', halt_reason: 'user_cancelled', run_disposition: 'TERMINAL', error: '用户已取消' });
      assert(!status().includes('显式续作'));
      assert(!renderRequirementHome(root, unit.feature).split('## 独立结论')[0].includes('显式续作'));
    });
  },
}, {
  name: '6766f16d source-only satisfaction and an independent gap return once with the exact missing facts',
  async body() {
    const initial = JSON.stringify({ results: [
      { expectation: 0, status: 'satisfied', actual: '源码声明选中项', evidence: ['src/index.ets#L1'] },
      { expectation: 1, status: 'missing_evidence', actual: '点选后的画面已有，只有 UT 总数，缺实际提交项的具体断言', evidence: [] },
    ] });
    const limited = JSON.stringify({ tools: [], results: [
      { expectation: 0, status: 'missing_evidence', actual: '设备暂不可用，未取得选择后的画面', evidence: [] },
      { expectation: 1, status: 'missing_evidence', actual: '原授权下未取得真实业务调用的值', evidence: [] },
    ] });
    const { outcome, calls, ran } = await verifierRound([JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-3a')] }] }), initial, limited], false, {}, {
      promises: { items: [EXPECTED, SEARCH], sourceText: '应显示添加卡片页。应显示匹配项。' },
      construction: { requestedTools: ['testing'], verifyOnly: true },
    });
    assert.equal(calls.length, 3);
    assert.match(calls[2].prompt, /只引了源码，缺当前候选上执行过的原件/);
    assert.match(calls[2].prompt, /点选后的画面已有，只有 UT 总数，缺实际提交项的具体断言/);
    assert.deepEqual(ran.map(tool => tool.operation), ['testing']);
    assert.equal(outcome.status, 'wait');
    assert.match(outcome.detail, /设备暂不可用，未取得选择后的画面/);
    assert.match(outcome.detail, /原授权下未取得真实业务调用的值/);
  },
}, {
  name: 'the owner sees both the product failure and the evidence gap and can request a scoped judgment after repair',
  async body() {
    const evidenceOriginal = (call: number) => `doc/features/demo-feature/testing/reports/root-1-work-unit-verifier-i${call}-tool-1/ui-dump.json`;
    const implementation = 'src/example/index.ets';
    const select = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-3a')] }] });
    const verdict = (results: object[]) => JSON.stringify({ results });
    const missing = '画面已有，缺能确认实际提交项的业务断言';
    const a = verdict([{ expectation: 0, status: 'counterexample', actual: '点击后仍选中第一项', evidence: [`${implementation}#L1`] },
      { expectation: 1, status: 'missing_evidence', actual: missing, evidence: [] }]);
    const b = verdict([{ expectation: 0, status: 'satisfied', actual: '点击后第三项可见', evidence: [fact(evidenceOriginal(5))] }]);
    const { outcome, calls, ran } = await verifierRound(['{}', select, a, '{}', select, b, JSON.stringify({ verify: [1] }),
      verdict([{ expectation: 1, status: 'missing_evidence', actual: '具名测试未返回提交值', evidence: [] }])], true, {
        'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Proof fixture', project_profile: { name: 'generic' },
          architecture: oneLayer() }),
        [implementation]: 'export const target = "selectedFirst";\n',
      }, {
      promises: { items: [EXPECTED, SEARCH], sourceText: '点选后标记和提交值都应更新。' },
      construction: { requestedTools: ['testing'] },
      authorWrites: { 2: { [implementation]: 'export const target = "selectedSecond";\n' } },
      toolResult(unit, operation, id) {
        counterpart(unit, id, operation.operation, '点击后应用列表状态', true, [implementation]);
        return unit.tools.get(id);
      },
    });
    assert.deepEqual(calls.slice(0, 5).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier']);
    assert(calls[3].prompt.includes(missing) && calls[3].prompt.includes('点击后仍选中第一项'));
    assert.match(calls[4].prompt, new RegExp(missing));
    assert(calls[4].prompt.includes('work-unit-verifier-i2/design-result.json'));
    assert(calls[4].prompt.includes(evidenceOriginal(2)));
    assert.match(calls[4].prompt, /按本次编号和关闭条件核对当前候选/);
    assert(!calls[4].prompt.includes('本次只补仍缺必需实证的承诺'));
    assert.match(calls[6].prompt, /缺当前候选的独立验收原件/);
    assert.deepEqual((calls[7].material as { expectation_numbers: number[] }).expectation_numbers, [1]);
    assert.match(calls[8].prompt, /具名测试未返回提交值/);
    assert.deepEqual(ran.map(tool => tool.operation), ['testing', 'testing']);
    assert.equal(outcome.status, 'wait');
    assert.match(outcome.detail, /具名测试未返回提交值/);
  },
}, {
  name: 'the changed candidate receives the previous citation-specific repair guidance in its natural verifier prompt',
  async body() {
    const product = 'src/example/record.ts';
    const expected = { source_ref: 'doc/requirement.md', initial_state: '记录页已打开', action: '完成记录操作',
      expected_result: '操作结果可见', close_condition: '使用本例实际操作及结果核对' };
    const select = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-1')] }] });
    const dir = (number: number) => `doc/features/demo-feature/testing/reports/root-1-work-unit-verifier-i${number}-tool-1`;
    const wrongText = `${dir(2)}/ui-texts.txt#L99`, wrongJson = `${dir(2)}/case-result.json#L1`, input = `${dir(2)}/request-steps.json#L1`;
    const oldStep = `${dir(2)}/case-result.json#/steps/0`;
    const newScreen = `${dir(5)}/ui-texts.txt#L2-L3`, newStep = `${dir(5)}/case-result.json#/steps/0`;
    const verdict = (evidence: string[]) => JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: expected.expected_result, evidence }],
      review: { coverage: { read: [product], unread: [] }, defects: [] } });
    let final: ReturnType<typeof readWorkUnitCompletion>;
    const toolIds: string[] = [];
    const round = await verifierRound(['{}', select, verdict([oldStep, wrongText, wrongJson, input]), '{}', select, verdict([newScreen, newStep])], true, {
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Screen proof', project_profile: { name: 'generic' },
        architecture: oneLayer() }),
      [product]: 'export const version = 1;\n',
    }, {
      promises: { items: [expected], sourceText: '完成记录操作后显示结果。' },
      construction: { requestedTools: ['testing'], allowedTools: ['testing'] },
      authorWrites: { 2: { [product]: 'export const version = 2;\n' } },
      toolResult(unit, operation, id) {
        toolIds.push(id);
        signedScreenText(unit, id, 'passed', operation, product);
        return unit.tools.get(id);
      },
      after(root, unit) {
        final = readWorkUnitCompletion(root, unit.feature);
      },
    });
    assert.deepEqual(round.calls.slice(0, 5).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier'],
      JSON.stringify({ calls: round.calls.map(call => call.label), toolIds, outcome: round.outcome }));
    assert.deepEqual(round.ran.map(tool => tool.operation), ['testing', 'testing']);
    const firstFeedback = round.calls[3].prompt, newSelection = round.calls[4].prompt;
    assert.notEqual((round.calls[4].material as { candidate_sha256: string }).candidate_sha256,
      (round.calls[1].material as { candidate_sha256: string }).candidate_sha256);
    const reasons = [wrongText, wrongJson, input, '定位与原件不匹配', '请使用原文件中的实际行号（#L...）或逐字引用',
      'JSON 定位格式不匹配', 'JSON Pointer（#/...）', '这是设备用例的步骤输入'];
    reasons.forEach(reason => assert(firstFeedback.includes(reason), `initial feedback: ${reason}`));
    assert.match(newSelection, /历史候选/);
    assert.match(newSelection, /历史缺证 0/);
    assert.match(newSelection, /原件对当前候选已过期/);
    assert(final);
    assert.equal(final.workUnitResults[0].status, 'satisfied', final.workUnitResults[0].actual);
    assert(final.workUnitResults[0].evidence.includes(newScreen));
    assert(!final.workUnitResults[0].evidence.includes(oldStep));
    reasons.forEach(reason => assert(newSelection.includes(reason), `historical feedback: ${reason}`));
    assert(round.calls.slice(6).every(call => !call.prompt.includes('历史缺证 0') || !call.prompt.includes(wrongText)), 'a new live verdict should not keep re-sending the earlier gap');
  },
}, {
  name: 'the owner can request independent observations while a product defect remains open',
  async body() {
    const implementation = 'src/example/index.ets';
    const figure = { ...EXPECTED, source_ref: 'doc/reference.png#列表' };
    const reporting = { ...EXPECTED, action: '汇报当前独立验收结果' };
    const product = { ...EXPECTED, action: '打开正确目标页' };
    const select = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-3a')] }] });
    const request = JSON.stringify({ verify: [0, 1, 2], cannot_continue: [
      { expectation: 2, attempted: '汇报现有结果并请求独立验证', reason: '正式结果待实际验收' },
    ] });
    for (const withProductFailure of [false, true]) {
      const claims = [
        { expectation: 0, status: 'satisfied', actual: '声称已比对参考图', evidence: [`${implementation}#L1`] },
        { expectation: 1, status: 'missing_evidence', actual: '缺点击之后的选中画面', evidence: [] },
        { expectation: 2, status: 'missing_evidence', actual: '独立核验尚未结束，现有记录只能汇报部分结果', evidence: [], author_action: true },
        ...(withProductFailure ? [{ expectation: 3, status: 'counterexample', actual: '源码实际指向错误目标页', evidence: [`${implementation}#L1`] }] : []),
      ];
      const verdict = JSON.stringify({ results: claims });
      const supplement = JSON.stringify({ results: claims.slice(0, 3) });
      const tested = await verifierRound(['{}', select, verdict, request, supplement], true, {
        'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Proof fixture', project_profile: { name: 'generic' },
          architecture: oneLayer() }),
        [implementation]: 'export const target = "WrongPage";\n',
      }, {
        promises: { items: [figure, SEARCH, reporting, ...(withProductFailure ? [product] : [])], sourceText: '核对候选并汇报结果' },
        construction: { requestedTools: ['testing'] },
        toolResult(unit, operation, id) {
          counterpart(unit, id, operation.operation, '当前原件只显示另一状态', true, [implementation], undefined,
            { selection: operation, checks: original => [{ id: 'request_device_native', status: 'PASS', affected_files: [original] }] });
          return unit.tools.get(id);
        },
      });
      const authors = tested.calls.filter(call => call.label === 'work-unit-author');
      assert.equal(tested.calls[4].label, 'work-unit-verifier');
      assert.deepEqual((tested.calls[4].material as { expectation_numbers: number[] }).expectation_numbers, [0, 1, 2]);
      assert.match(tested.calls[4].prompt, /正式结果待实际验收/);
      assert.match(authors[2].prompt, /你请求的独立核验已返回/);
      for (const reason of ['参考图来源缺之后截图', '缺点击之后的选中画面', '独立核验尚未结束，现有记录只能汇报部分结果']) {
        assert(authors[1].prompt.includes(reason), reason);
      }
      assert.equal(tested.outcome.status, 'wait');
      if (withProductFailure) {
        assert.match(authors[1].prompt, /源码实际指向错误目标页/);
      }
      assert.equal(tested.ran.length, 1, 'reuse the current originals when the supplement chooses no new operation');
      assert.match(tested.outcome.detail, /缺点击之后的选中画面/);
    }
  },
}, {
  name: '6766f16d a previously satisfied promise requires new post-action evidence on the new device candidate',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const a = fact(counterpart(unit, 'a', 'testing', '两条承诺的动作结束画面'));
      verified(unit, 'candidate-a', [proven(EXPECTED, [a]), proven(SEARCH, [a])]);
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      write(path.join(root, 'src/index.ets'), 'export const target = "PageB";\n');
      const b = fact(counterpart(unit, 'b', 'testing', '第一条承诺的动作结束画面'));
      verified(unit, 'candidate-b', [proven(EXPECTED, [b]), proven(SEARCH, [a])]);
      assert.deepEqual(readWorkUnitCompletion(root, unit.feature)?.workUnitResults.map(row => row.status), ['satisfied', 'missing_evidence']);
    });
  },
}, {
  name: '4688c97d step results and the generated home page keep the candidate; an adjacent author test change is candidate input',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const trace = counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB', true, ['src/index.ets'], undefined,
        { checks: () => [{ id: 'request_test_execution', status: 'PASS', severity: 'BLOCKER', details: 'total=1, failed=0' }] });
      assert(trace.startsWith('doc/features/demo-feature/testing/reports/root-1-device/'), trace);
      verified(unit, 'independent', [proven(EXPECTED, [fact(trace)])]);
      const before = captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const status = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0].status;
      assert.equal(status(), 'satisfied');
      write(path.join(workUnitToolDir(root, unit.feature, unit.runId, 'ut', 'later-ut'), 'script-report.json'), JSON.stringify({ checks: [
        { id: 'request_ut_native', status: 'PASS', severity: 'BLOCKER', details: 'flow 12 passed', structured: { request_ut_sources: [{ file: 'src/flow.test.ets', cases: [] }] } },
        { id: 'request_test_execution', status: 'PASS', severity: 'BLOCKER', details: 'total=12, failed=0' }] }));
      write(path.join(workUnitToolDir(root, unit.feature, unit.runId, 'testing', 'later-device'), 'trace.json'), '{"steps":[]}');
      write(path.join(featureFilePath(root, unit.feature, 'testing/reports'), 'adhoc-20260101-120000/hylyre/test-report.md'), '# 即席\n');
      const home = refreshRequirementHome(root, unit.feature);
      assert.equal(home, requirementHomePath(root, unit.feature));
      const page = fs.readFileSync(home!, 'utf8');
      const front = page.split('## 独立结论')[0];
      assert.match(front, /当前候选 .*独立核验满足 1、反例 0、缺证 0/);
      assert.match(front, /真机.*当前实跑 1\/1 通过.*root-1-device\/script-report\.json/);
      assert(!front.includes('root-1-later-ut'), 'an unbound historical report cannot fill the current summary');
      assert.match(page, /\| ut \| \[root-1-later-ut\]\(ut\/reports\/root-1-later-ut\/\) \| Goal root-1 \| 是 \| PASS（total=12, failed=0） \|/);
      assert.match(page, /UT src\/flow\.test\.ets：PASS（类级统计，逐名未核实）/);
      assert.match(page, /\[adhoc-20260101-120000\]\(testing\/reports\/adhoc-20260101-120000\/\) \| 即席 \| 是 \| 见即席报告（仅诊断，未独立核验）/);
      assert.match(page, /满足 1、反例 0、缺证 0/);
      assert.equal(captureWorkUnitCandidate(root, unit.feature, unit.runId), before, 'results and the home page are not candidate input');
      assert.equal(status(), 'satisfied');

      write(path.join(featureFilePath(root, unit.feature, 'ut'), 'flow.test.ets'), "expect(page).assertEqual('PageB');\n");
      assert.notEqual(captureWorkUnitCandidate(root, unit.feature, unit.runId), before, 'an author test beside the reports tree is candidate input');
      assert.notEqual(readWorkUnitCompletion(root, unit.feature)!.candidateSha256, before);
      refreshRequirementHome(root, unit.feature);
      const after = fs.readFileSync(home!, 'utf8').split('## 独立结论')[0];
      assert.match(after, /真机.*当前候选缺可采信的实跑结果.*历史实跑 1\/1 通过.*root-1-device\/script-report\.json/);
      assert(!after.includes('当前实跑 1/1'), after);
    });
  },
}, {
  name: '4688c97d a read-through defect without an expectation number keeps completion open; the identical claim cannot reopen it and suggestions never block',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const trace = counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB');
      const green = proven(EXPECTED, [fact(trace)]);
      verified(unit, 'first-read', [green], ['testing'], { review: { coverage: { read: ['src/index.ets'], unread: [] },
        defects: [DEFECT, { location: 'src/index.ets:1', consequence: 'correctness', close_condition: '' }],
        suggestions: ['导出常量可集中到路由表'] } });
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(read().workUnitResults[0].status, 'satisfied');
      assert.deepEqual(read().qualityDefects, [DEFECT]);
      assert.deepEqual(read().qualitySuggestions, ['导出常量可集中到路由表', 'src/index.ets:1']);
      assert.equal(read().completionEligible, false);
      assert(read().completionBlocking.some(item => item.id === 'open_finding' && item.detail.includes(DEFECT.close_condition)));

      verified(unit, 'repeated', [green], ['testing'], { review: { defects: [DEFECT] } });
      assert.equal(read().qualityDefects!.length, 1, 'the identical claim listed again is the same claim');
      verified(unit, 'closed', [green], ['testing'], { openDefects: [DEFECT], review: { closed: [0], suggestions: ['仍可抽常量'] } });
      assert.deepEqual(read().qualityDefects, []);
      assert.equal(read().completionEligible, true, read().reasons.join('\n'));
      verified(unit, 'raised-again', [green], ['testing'], { review: { defects: [DEFECT] } });
      assert.deepEqual(read().qualityDefects, [], 'no new fact on the same candidate does not reopen a closed claim');
      assert.equal(read().completionEligible, true);
    });
  },
}, {
  name: 'M4 an earlier independent read-through closure cannot hide the same defect after the governing knowledge changes',
  body() {
    room([EXPECTED], root => {
      const plugin = putPlugin(root, 'review-guide', { declaration: { bindings: { rule: {
        at: 'feature.before_phase_work@1', phase: 'review', kind: 'knowledge', ref: 'rule.md', enabled_by_default: true,
      } } }, files: { 'rule.md': 'Read the actual exported target page.' } });
      const unit = run(root, 'demo-feature', 'root-1');
      const trace = counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB');
      const green = proven(EXPECTED, [fact(trace)]);
      const coverage = { read: ['src/index.ets'], unread: [] };
      const phases = ['coding', 'review', 'testing'];
      const basis = () => readExtensionVerifierKnowledge(root, resolveProbeFrameworkRoot(root), phases);
      const original = basis();
      verified(unit, 'first-knowledge-review', [green], ['testing'], { extension_verifier_knowledge: original,
        review: { coverage, defects: [DEFECT] } });
      verified(unit, 'known-closure', [green], ['testing'], { extension_verifier_knowledge: original, openDefects: [DEFECT], review: { coverage, closed: [0] } });
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.equal(read().completionEligible, true);
      const candidate = read().candidateSha256;
      write(path.join(plugin, 'rule.md'), 'Recheck the target page after the actual return transition.');
      assert.equal(read().candidateSha256, candidate);
      assert.equal(read().knowledgeRecheckNeeded, true);
      assert.equal(read().completionEligible, false);
      const current = basis();
      verified(unit, 'current-knowledge-review', [green], ['testing'], { extension_verifier_knowledge: current,
        openDefects: [DEFECT], review: { coverage, defects: [DEFECT] } });
      assert.equal(read().knowledgeRecheckNeeded, undefined);
      assert.deepEqual(read().qualityDefects, [DEFECT]);
      assert.equal(read().completionEligible, false);
      verified(unit, 'current-closure', [green], ['testing'], { extension_verifier_knowledge: current,
        openDefects: [DEFECT], review: { coverage, closed: [0] } });
      assert.equal(read().completionEligible, true, read().reasons.join('\n'));
    });
  },
}, {
  name: '4688c97d one round dispatches a commitment counterexample and a read-through defect to the author, then re-reads only the narrow repair',
  async body() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-work-unit-loop-')));
    const reader = OBSERVATIONS.readIndependentRequestExpectations;
    Object.assign(OBSERVATIONS, { readIndependentRequestExpectations: () => ({ items: [EXPECTED], sources: [], interpretations: [], invokeId: 'request-proof', providerSessionId: 'independent-source' }) });
    try {
      write(path.join(root, 'doc/requirement.md'), EXPECTED.expected_result);
      write(path.join(root, 'src/index.ets'), 'export const target = "PageA";\n');
      write(path.join(root, 'src/other.ets'), 'export const untouched = 1;\n');
      write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
      const unit = run(root, 'demo-feature', 'root-1');
      const ledger = path.join(unit.dir, 'events.jsonl');
      const prompts: Array<{ label: string; prompt: string }> = [];
      let verifierCalls = 0;
      const invoke = async (label: 'work-unit-author' | 'work-unit-verifier', prompt: string, material: unknown) => {
        prompts.push({ label, prompt });
        const id = `${label}-i${prompts.length}`;
        const requestPath = `phases/${label}/${id}/request-e1.json`;
        const request = JSON.stringify({ invoke_id: id, context: { feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase: label, adapter: 'codex', instruction: prompt,
          workInput: { material: { segments: [material] } } }, write_boundary: { executionRole: label === 'work-unit-author' ? 'author' : 'verifier' } });
        write(path.join(unit.dir, requestPath), request);
        unit.emit({ type: 'agent_invoke_start', phase: label, invoke_id: id, handoff_request: { path: requestPath, sha256: digest(request) } });
        let output = '{}';
        if (label === 'work-unit-author') {
          if (prompts.filter(item => item.label === label).length === 2) {
            write(path.join(root, 'src/index.ets'), 'export const target = "PageB";\n');
            unit.emit({ type: 'phase_write_observed', phase: label, invoke_id: id, owned: [{ path: 'src/index.ets', how: 'modified' }] });
          } else unit.emit({ type: 'phase_write_observed', phase: label, invoke_id: id, owned: [{ path: 'src/index.ets', how: 'added' }, { path: 'src/other.ets', how: 'added' }] });
        } else {
          verifierCalls += 1;
          output = verifierCalls === 1
            ? JSON.stringify({ results: [{ expectation: 0, status: 'counterexample', actual: '完成后到 PageA', evidence: ['src/index.ets#PageA'] }],
              review: { coverage: { read: ['src/index.ets', 'src/other.ets'], unread: [] }, defects: [DEFECT], suggestions: ['可抽路由常量'] } })
            : JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: '完成后到 PageB', evidence: ['src/index.ets#PageB'] }],
              review: { coverage: { read: ['src/index.ets'], unread: [] }, defects: [], suggestions: [], closed: [0] } });
        }
        unit.emit({ type: 'agent_invoke_end', phase: label, invoke_id: id, provider_session_id: `native-${id}`, status: 'passed', exit_code: 0,
          readonly_enforced: label === 'work-unit-verifier', completion_observed: true });
        write(path.join(unit.dir, `phases/${label}/${id}/design-result.json`), JSON.stringify({ outcome: { invokeId: id, ok: true, output } }));
        return { started: true, ok: true, invokeId: id, output, detail: 'returned' } as never;
      };
      const outcome = await runWorkUnitConstruction({ projectRoot: root, frameworkRoot: resolveProbeFrameworkRoot(root), runDir: unit.dir,
        feature: unit.feature, runId: unit.runId, source: '原始来源', design: '设计', writeScope: '写界 src', allowAuthor: true, allowRepair: true,
        requestedTools: [], history: () => loadAuthoritativeEvents(ledger), emit: unit.emit, invoke,
        runTool: async () => { throw new Error('no tool is selected in this round'); } });
      assert.equal(outcome.status, 'complete', outcome.detail);
      assert.deepEqual(prompts.map(item => item.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-author', 'work-unit-verifier']);
      const [, firstRead, repair, reread] = prompts.map(item => item.prompt);
      assert.match(firstRead, /代码通读/);
      assert(firstRead.includes('"path":"src/other.ets"'), 'the first read covers every file this author changed');
      assert.match(repair, /反馈：独立预期 0[\s\S]*完成后到 PageA/);
      assert(repair.includes(`通读缺陷 0（correctness）`) && repair.includes(DEFECT.close_condition), 'the defect goes back to the same author with its close condition');
      assert(!repair.includes('可抽路由常量'), 'a suggestion never becomes repair work');
      assert(reread.includes('"path":"src/index.ets"') && !reread.includes('src/other.ets'), 'a new candidate re-reads only the repair');
      assert(reread.includes(DEFECT.close_condition), 'the open defect is re-checked by its original close condition');
      const reviews = fs.readdirSync(featureFilePath(root, unit.feature, 'review/reports'));
      assert.equal(reviews.length, 2);
      const firstReview = fs.readFileSync(path.join(featureFilePath(root, unit.feature, 'review/reports'), reviews.sort()[0], 'review.md'), 'utf8');
      assert.match(firstReview, /必修（有实际后果）1 条，其中有具体反例 1 条；缺反例或关闭条件而降为建议 0 条；建议 1 条/);
      assert.equal(readWorkUnitCompletion(root, unit.feature)!.completionEligible, true);
      assert.match(fs.readFileSync(requirementHomePath(root, unit.feature), 'utf8'), /通读质量缺陷（未关闭）：0/);
    } finally {
      Object.assign(OBSERVATIONS, { readIndependentRequestExpectations: reader });
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
}, {
  name: '4688c97d an independent call that fails while the author returns shows one first-hand independent failure in status, JSON, Markdown and the home page; a named takeover stays unaccepted',
  body() {
    room([EXPECTED], root => {
      const runId = '20260101T000000Z-a1b2c3', feature = 'demo-feature';
      const unit = run(root, feature, runId, undefined, false);
      const manifestFile = path.join(unit.dir, 'manifest.json');
      write(manifestFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(manifestFile, 'utf8')), adapter: 'dsh' }));
      const review = `doc/features/${feature}/blueprint/component-blueprint.review.md`;
      write(path.join(root, review), '# 人读稿\n');
      const expectations = 'initial-design-expectations-i1', author = 'initial-design-author-i2';
      // An independent call fails while the author returns its design; only the fields any reader uses.
      for (const event of [
        { type: 'agent_invoke_start', phase: 'initial-design-expectations', purpose: 'questioning', invoke_id: expectations,
          handoff_request: { path: `phases/initial-design-expectations/${expectations}/request-e1.json`, sha256: digest('{}') } },
        { type: 'agent_invoke_start', phase: 'initial-design-author', purpose: 'author', invoke_id: author },
        { type: 'agent_process_bound', phase: 'initial-design-expectations', invoke_id: expectations, pid: 101 },
        { type: 'agent_process_bound', phase: 'initial-design-author', invoke_id: author, pid: 102 },
        { type: 'agent_process_settled', phase: 'initial-design-expectations', invoke_id: expectations, exit_code: 1 },
        { type: 'agent_invoke_end', phase: 'initial-design-expectations', purpose: 'questioning', invoke_id: expectations, status: 'failed',
          exit_code: 1, terminal_failure_observed: true, terminal_error_excerpt: "result.failed: unknown option '--patch'", readonly_enforced: true },
        { type: 'agent_process_settled', phase: 'initial-design-author', invoke_id: author, exit_code: 0 },
        { type: 'agent_invoke_end', phase: 'initial-design-author', purpose: 'author', invoke_id: author, status: 'passed', exit_code: 0, completion_observed: true },
        { type: 'phase_write_observed', phase: 'initial-design-author', invoke_id: author, owned: [{ path: review, how: 'added', owner: null,
          pre_sha256: null, post_sha256: digest('# 人读稿\n'), roles: [] }], observations: [], observed_count: 0 },
        { type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting', error: '缺原始用户来源的独立可观察预期', run_disposition: 'WAITING', run_wait_kind: 'external' },
      ]) unit.emit(event);
      const manifest = loadGoalRunManifestFromRun(root, runId, { feature });
      assert(isInitialDesignManifest(manifest));
      const read = () => projectInitialDesignDelivery({ projectRoot: root, frameworkRoot: resolveProbeFrameworkRoot(root), manifest });
      const delivery = read();
      assert.equal(delivery.independent_failure?.summary,
        "dsh 独立预期调用失败（initial-design-expectations-i1，退出码 1）：result.failed: unknown option '--patch'；设计稿已交回，施工作者尚未启动");
      writeInitialDesignGoalReport(root, unit.dir, delivery);
      for (const pending of [{ status: 'waiting' }, { timed_out: true, exit_code: 1, detail: 'issuance interrupted before commit' }]) {
        assert.equal(independentCallFailure([{ type: 'agent_invoke_end', phase: 'initial-design-expectations', invoke_id: 'initial-design-expectations-i9', ...pending }] as never), undefined,
          'a waiting or interrupted independent call is not reported as a failed call');
      }
      assert.equal(delivery.independent_failure?.original, `phases/initial-design-expectations/${expectations}`, 'the failed call links its own original');
      const line = `独立调用失败：${delivery.independent_failure!.summary}；原件 phases/initial-design-expectations/${expectations}/`;
      assert(initialDesignDeliveryLines(delivery).includes(line), 'status text');
      assert.equal(JSON.parse(fs.readFileSync(path.join(unit.dir, 'goal-report.json'), 'utf8')).independent_failure.summary, delivery.independent_failure!.summary);
      assert(fs.readFileSync(path.join(unit.dir, 'goal-report.md'), 'utf8').includes(`- ${line}`), 'same-source Markdown');
      const homePage = fs.readFileSync(requirementHomePath(root, feature), 'utf8');
      assert(homePage.includes(`${delivery.independent_failure!.summary}（[原件](`), homePage);
      assert(homePage.includes(`/phases/initial-design-expectations/${expectations}/)`), 'home page links the failed call original');
      const front = homePage.split('## 实际执行原件与逐项结果')[0];
      assert(front.includes('**运行** · HALTED') && front.includes('缺原始用户来源的独立可观察预期'), front);
      assert(!front.includes('仍是签发时的设计') && !front.includes('施工中的派生调整'), front);

      // The main session takes over with a named step bound to this requirement; its result is findable, not accepted.
      const request = path.join(root, 'doc/requests/takeover/design-request.json');
      write(request, JSON.stringify({ blueprint: { ref: { blueprint_id: feature } } }));
      const named = namedStepReportDir(root, request, 'compile');
      assert(named.startsWith(path.join(featureFilePath(root, feature, 'compile/reports'), 'request-')), named);
      write(path.join(named, 'compile-report.json'), JSON.stringify({ execution: { executed: true, exitCode: 0 }, checks: [] }));
      refreshRequirementHome(root, feature);
      const page = fs.readFileSync(requirementHomePath(root, feature), 'utf8');
      assert(page.includes(`| compile | [${path.basename(named)}](compile/reports/${path.basename(named)}/) | 具名 | 是 | 构建成功 |`), page);
      assert(page.includes(`| ${runId} | HALTED |`), 'the formal run stays where it stopped');
      assert(page.includes('尚无独立核验结论（未经独立核验）'), 'a takeover result carries no independent acceptance');
      assert.equal(read().complete, false);
    });
  },
}, {
  name: '4688c97d the author may change its own tool inputs and run owned tools in its window; only issued outputs are signed',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const plan = 'doc/features/demo-feature/testing/device-plan.md';
      write(path.join(root, plan), '# 真机计划\n- TC-1 失败后点完成\n');
      const original = counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB', true, ['src/index.ets'], undefined,
        { plan, checks: () => [{ id: 'request_test_execution', status: 'PASS', severity: 'BLOCKER', details: 'total=1, failed=0' }] });
      const tool = unit.tools.get('device')!;
      assert(tool.evidence.some(file => file.path === plan), 'the author plan is a recorded input of this execution');
      refreshRequirementHome(root, unit.feature);
      // The production selection: only files inside each execution's own directory are signed.
      const signed = issuedToolOutputs(root, unit.feature, unit.runId, loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')));
      assert(signed.includes(original) && !signed.includes(plan), JSON.stringify(signed));
      const boundary = { projectRoot: root, feature: unit.feature, phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
        executionRole: 'author' as const, protectedRoots: fs.readdirSync(root).filter(name => name !== '.git'), immutableInputPaths: signed,
        domains: ['src/index.ets', plan].map(file => ({ owner: 'work-unit-author', kind: 'source' as const, path: file, match: 'exact' as const, source: 'current authorized work unit' })) };
      const options = { wholeProject: true, runtimeExcluded: [path.relative(root, unit.dir).split(path.sep).join('/')], includeFiles: signed, strictRead: true };
      const pre = capturePhaseInvocationSnapshot(boundary, options);
      assert(!pre.failureReason, pre.failureReason ?? undefined);
      const conflicts = () => invocationWriteConflicts(boundary as never, phaseWriteWindows(pre, null, capturePhaseInvocationSnapshot(boundary, options)),
        options, new Set(), { phase: 'work-unit-author', events: [], invokeId: 'work-unit-author-i3' }).map(row => `${row.violation} ${row.path}`);
      const frameworkRoot = resolveProbeFrameworkRoot(root);
      assert.equal(workUnitToolCurrent(root, frameworkRoot, tool), true);
      // One author window: revise its own plan from feedback, repair the source, run an owned tool, refresh the page.
      write(path.join(root, plan), '# 真机计划\n- TC-1 失败后点完成，回到 PageB\n');
      assert.equal(workUnitToolCurrent(root, frameworkRoot, tool), false, 'the revised input alone ends the earlier evidence\'s currency');
      write(path.join(root, 'src/index.ets'), 'export const target = "PageB"; // repaired\n');
      write(path.join(workUnitToolDir(root, unit.feature, unit.runId, 'ut', 'author-ut'), 'script-report.json'), JSON.stringify({ checks: [] }));
      write(path.join(featureFilePath(root, unit.feature, 'testing/reports'), 'adhoc-20260101-130000/hylyre/test-report.md'), '# 即席\n');
      refreshRequirementHome(root, unit.feature);
      assert.deepEqual(conflicts(), [], 'the handback is not a write-boundary conflict');
      fs.appendFileSync(path.join(root, original), ' ');
      assert.deepEqual(conflicts(), [`signed_input_drift ${original}`], 'the issued output is still checked by its digest');
    });
  },
}, {
  name: '4688c97d each unit keeps its own executions; the parent page only links them',
  body() {
    room([EXPECTED], root => {
      const feature = 'demo-feature';
      write(path.join(featureDir(root, feature), 'unit-a', 'change-unit.yaml'), 'change_unit_id: unit-a\n');
      const cu = deriveChangeUnitFeatureId(feature, 'unit-a');
      const report = (owner: string, details: string) => {
        const file = path.join(workUnitToolDir(root, owner, 'run-1', 'ut', 'ut1'), 'script-report.json');
        write(file, JSON.stringify({ checks: [{ id: 'request_test_execution', status: 'PASS', severity: 'BLOCKER', details }] }));
        return file;
      };
      const parent = report(feature, 'parent total=3');
      const child = report(cu, 'cu total=5');
      assert.notEqual(parent, child);
      assert.equal(requirementHomePath(root, cu), requirementHomePath(root, feature), 'a CU result is listed on its requirement page');
      refreshRequirementHome(root, cu);
      const page = fs.readFileSync(requirementHomePath(root, feature), 'utf8');
      assert(page.indexOf('[CU unit-a](#cu-unit-a)') < page.indexOf('### 整体需求') && page.includes('[CU unit-a](#cu-unit-a)'), page);
      assert.match(page, /### 整体需求[\s\S]*\[run-1-ut1\]\(ut\/reports\/run-1-ut1\/\)[^\n]*PASS（parent total=3）[\s\S]*### CU unit-a[\s\S]*\[run-1-ut1\]\(unit-a\/ut\/reports\/run-1-ut1\/\)[^\n]*PASS（cu total=5）/);
      assert.equal(JSON.parse(fs.readFileSync(parent, 'utf8')).checks[0].details, 'parent total=3');
      assert.equal(JSON.parse(fs.readFileSync(child, 'utf8')).checks[0].details, 'cu total=5');
      assert.deepEqual(fs.readdirSync(featureFilePath(root, feature, 'ut/reports')), ['run-1-ut1'], 'the parent keeps no copy of the CU result');
    });
  },
}, {
  name: '4688c97d ignored build outputs inside a product layer keep the single-request candidate; source edits and ignored test inputs still change it',
  body() {
    room([EXPECTED], root => {
      write(path.join(root, 'framework.config.json'), JSON.stringify({
        schema_version: '1.1', project_name: 'T', active_workflow: 'spec-driven', project_profile: { name: 'hmos-app', sub_variant: 'app' },
        architecture: { outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'dag' }], module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' },
        paths: { features_dir: 'doc/features', docs_committed: false, reports_dir_pattern: 'doc/features/<feature>/<phase>/reports' },
        materialized_adapters: ['cursor'],
      }));
      write(path.join(root, '.gitignore'), 'src/generated/\nsrc/BuildInfo.ets\ndoc/features/\n');
      execFileSync('git', ['init', '-q'], { cwd: root });
      const unit = run(root, 'demo-feature', 'root-1');
      const read = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const before = read();
      write(path.join(root, 'src/generated/test-bundle.json'), '{"round":1}');
      write(path.join(root, 'src/BuildInfo.ets'), 'export const BUILD = 1;\n');
      assert.equal(read(), before, 'a build written by a check tool is not candidate input');
      write(path.join(root, 'src/BuildInfo.ets'), 'export const BUILD = 2;\n');
      assert.equal(read(), before, 'the next tool rewriting the same build output keeps the candidate');
      write(featureFilePath(root, unit.feature, 'testing/test-plan.md'), 'Open the list.');
      const withPlan = read();
      assert.notEqual(withPlan, before, 'an ignored feature directory still carries author test inputs');
      write(path.join(root, 'src/index.ets'), 'export const target = "PageB";\n');
      assert.notEqual(read(), withPlan, 'an untracked, unignored source edit is candidate input');
    });
  },
}, {
  name: '4688c97d an unreadable verifier return goes back once to the same session; the readable resubmission runs its own tools and plan, a second unreadable return waits',
  async body() {
    const plan = [deviceCase('TC-1')];
    const unreadableReturn = '{"tools":[{"operation":"testing","device_plan":"# 计划\\n" + steps.join("\\n")}]}';
    for (const secondReadable of [true, false]) {
      const { outcome, calls, ran } = await verifierRound([unreadableReturn,
        secondReadable ? JSON.stringify({ tools: [{ operation: 'testing', device_plan: plan }] }) : unreadableReturn]);
      assert.equal(outcome.status, 'wait', outcome.detail);
      assert.equal(calls[1].session, 'native-work-unit-verifier-i1', 'the handback resumes the same independent session');
      assert.match(calls[1].prompt, /上次交回不能读回（JSON 正文）：[^\n]*line 1 column \d+/);
      if (secondReadable) {
        assert.equal(calls.length, 4, 'selection, one format repair, the verdict, then one evidence follow-up');
        assert.deepEqual(ran.map(tool => tool.operation), ['compile', 'testing'], 'a readable reply without a mandatory tool keeps the fill');
        assert.deepEqual(ran[1].device_plan?.map(item => item.id), ['TC-1'], 'the resubmitted device plan reaches the tool');
        assert.equal(calls[2].session, 'native-work-unit-verifier-i1');
      } else {
        assert.equal(calls.length, 2, 'no third ask');
        assert.deepEqual(ran, [], 'no default tools run on an unreadable selection');
        assert.match(outcome.detail, /独立取证操作交回退回一次后仍不能读回：[^\n]*line 1 column \d+/);
      }
    }
  },
}, {
  name: '4688c97d the one device plan in a verifier reply reaches the device tool, whether it sits in the testing entry or beside the tool list',
  async body() {
    const listed = { operation: 'testing', test_plan: 'doc/device-plan.md' };
    const files = { 'doc/device-plan.md': renderRequestDevicePlan([deviceCase('TC-9')]) };
    const testing = async (reply: object) => (await verifierRound([JSON.stringify(reply)], false, files)).ran.find(tool => tool.operation === 'testing')!;
    const ids = (tool: WorkUnitToolOperation) => tool.device_plan?.map(item => item.id);
    const first = await verifierRound([JSON.stringify({ tools: [listed], device_plan: [deviceCase('TC-1')] })], false, files);
    assert.match(first.calls[0].prompt, /"operation":"testing","device_plan":\[/, 'the instruction shows the cases inside the testing entry');
    assert.deepEqual(ids(first.ran.find(tool => tool.operation === 'testing')!), ['TC-1'], 'a plan beside the tool list is not dropped');
    assert.deepEqual(ids(await testing({ tools: [], device_plan: [deviceCase('TC-1')] })), ['TC-1'], 'a filled mandatory testing entry carries it too');
    assert.deepEqual(ids(await testing({ tools: [{ ...listed, device_plan: [deviceCase('TC-2')] }], device_plan: [deviceCase('TC-1')] })), ['TC-2'], 'the testing entry wins when both exist');
    const neither = await testing({ tools: [listed] });
    assert.equal(neither.device_plan, undefined, 'no plan anywhere keeps the named test plan alone');
    assert.equal(neither.test_plan, 'doc/device-plan.md');
  },
}, {
  name: 'compile, UT and testing are handed the same complete selection before the first tool starts',
  async body() {
    const plan = 'doc/features/_adhoc/testing/staging/named-plan.md';
    const test = 'src/test/Selected.test.ets';
    const issued: Array<{ operation: string; candidate: string; selected: readonly string[] }> = [];
    await verifierRound([JSON.stringify({ tools: [
      { operation: 'compile' }, { operation: 'ut', test_targets: [test] }, { operation: 'testing', test_plan: plan },
    ] })], false, { [plan]: renderRequestDevicePlan([deviceCase('TC-1')]), [test]: 'export const expected = 1;\n' }, {
      construction: {
        requestedTools: ['compile', 'ut', 'testing'],
        runTool: async (tool, candidate, id, selected) => {
          issued.push({ operation: tool.operation, candidate, selected });
          return { operation: tool.operation, invoke_id: id, executed: false, successful: false, evidence: [], detail: 'fixture' };
        },
      },
    });
    assert.deepEqual(issued.map(row => row.operation), ['compile', 'ut', 'testing']);
    assert.equal(new Set(issued.map(row => row.candidate)).size, 1);
    for (const row of issued) assert.deepEqual([...row.selected].sort(), [plan, test].sort());
  },
}, {
  name: '0dad87e7 a device case whose steps and expected text carry a pipe reads back unchanged from the rendered plan',
  body() {
    const steps = [{ touch: { by_text: 'A | B', match: 'exact' } }, { wait_for: { by_text: 'C|D', match: 'contains' } }];
    const plan = renderRequestDevicePlan([{ id: 'TC-1', name: '名|称', steps, expected: '看到 C|D', acceptance: ['AC-1'] }]);
    assert.deepEqual(requestDevicePlanProblems(plan), []);
    const [row] = extractDerivedPlanCases(plan);
    assert.equal(row.name, '名|称');
    assert.equal(row.expected, '看到 C|D');
    assert.equal(row.ac_ref, 'AC-1');
    const parsed = parsePlannedStepsFromCell(row.steps_raw);
    assert.ok(parsed.ok);
    assert.deepEqual(parsed.steps, steps);
  },
}, {
  name: 'a real device case stopped before its observation gives the same verifier one focused correction',
  async body() {
    const skippedNotes: { scenario: string; notice: boolean }[] = [];
    const missing = { ...deviceCase('TC-1'),
      steps: [...deviceCase('TC-1').steps, { touch: { by_id: 'confirm' } }, { wait_for: { by_id: 'result' } }] };
    const alreadyRead = deviceCase('TC-2');
    const revised = { ...missing, steps: [missing.steps[0], { touch: { by_id: 'expand' } }, ...missing.steps.slice(1)] };
    const replaced = { ...missing, steps: [missing.steps[0], { scroll_to: { by_id: 'PageB', direction: 'down' } }, ...missing.steps.slice(2)] };
    const unchanged = { ...missing, name: 'Different wording' };
    const reply = (...plans: NonNullable<WorkUnitToolOperation['device_plan']>[]) =>
      JSON.stringify({ tools: plans.map(device_plan => ({ operation: 'testing', device_plan })) });
    const good = { ...EXPECTED, action: '已读回另一处状态' };
    const implementation = 'src/example/index.ets';
    const fixtureFiles = {
      'framework.config.json': JSON.stringify({
        schema_version: '1.0', project_name: 'Work unit', project_profile: { name: 'generic' },
        architecture: oneLayer(),
      }),
      [implementation]: 'export const target = "WrongPage";',
    };
    const original = (call: string, file: string) => `doc/features/demo-feature/testing/reports/root-1-${call}/${file}`;
    for (const scenario of ['repaired', 'replace-step', 'two-initial-tools', 'first-step-selector', 'verify-only-with-counterexample',
      'verify-only-same-case', 'verify-only-real-case-defect', 'unchanged', 'mixed-repeat', 'same-gap', 'external', 'unproven-product-claim', 'product-counterexample'] as const) {
      const author = scenario === 'product-counterexample';
      const verifyOnly = scenario.startsWith('verify-only-');
      const caseDefectOnly = scenario === 'verify-only-real-case-defect';
      const firstStep = scenario === 'first-step-selector';
      const knownProductDefect = author || verifyOnly && !caseDefectOnly;
      const claimed = knownProductDefect || scenario === 'unproven-product-claim';
      const many = scenario === 'two-initial-tools';
      const repaired = scenario === 'repaired' || scenario === 'replace-step' || scenario === 'mixed-repeat' || many || firstStep
        || verifyOnly && !caseDefectOnly || scenario === 'unproven-product-claim';
      const firstDevice = `work-unit-verifier-i${author ? 2 : 1}-tool-${many ? 3 : 2}`;
      const goodDevice = many ? 'work-unit-verifier-i1-tool-2' : firstDevice;
      const secondDevice = 'work-unit-verifier-i3-tool-1';
      const firstRows = [
        { expectation: 0, status: caseDefectOnly ? 'counterexample' : 'missing_evidence', author_action: caseDefectOnly,
          actual: caseDefectOnly ? '已观察到主页但入口缺失' : '原动作未到可观察状态',
          evidence: [original(firstDevice, 'failure.json') + '#/marker'] },
        { expectation: 1, status: 'satisfied', actual: '另一个状态已观察', evidence: [original(goodDevice, many ? 'ui-dump.json' : 'other/ui-dump.json') + '#/observation'] },
        ...claimed ? [{ expectation: 2, status: 'counterexample', actual: '另有未满足的产品承诺',
          evidence: scenario === 'verify-only-same-case' ? [original(firstDevice, 'failure.json') + '#/marker']
            : knownProductDefect ? [implementation + '#L1'] : [original(firstDevice, 'failure.json') + '#L1'] }] : [],
      ];
      const finalRow = scenario === 'same-gap' ? { ...firstRows[0], evidence: [original(secondDevice, 'failure.json') + '#/marker'] } : { expectation: 0, status: 'satisfied', actual: '改正动作后已看见状态',
        evidence: [original(secondDevice, 'ui-dump.json') + '#/observation'] };
      const finalRows = claimed ? [finalRow, scenario === 'unproven-product-claim'
        ? { expectation: 2, status: 'missing_evidence', actual: '所引用例没有观察第三条承诺', evidence: [] } : { ...finalRow, expectation: 2 }] : [finalRow];
      const initial = many ? reply([alreadyRead], [missing]) : reply([missing, alreadyRead]);
      const selected = scenario === 'unchanged' ? unchanged : scenario === 'replace-step' ? replaced
        : scenario === 'mixed-repeat' ? { ...revised, id: 'TC-3' } : revised;
      const correctedPlans = scenario === 'mixed-repeat' ? [unchanged, selected, alreadyRead]
        : scenario === 'unchanged' || scenario === 'unproven-product-claim' ? [selected] : [selected, alreadyRead];
      const round = await verifierRound([...author ? ['{}'] : [], initial, JSON.stringify({ results: firstRows }),
        ...author ? [] : scenario === 'external' ? [JSON.stringify({ tools: [], results: [{ ...firstRows[0], actual: '当前设备被锁定，不能取得屏幕原件' }] })]
          : [reply(correctedPlans), JSON.stringify({ results: finalRows })]], author, fixtureFiles, {
        promises: { items: [EXPECTED, good, ...claimed ? [{ ...EXPECTED, action: '另一个产品承诺' }] : []], sourceText: EXPECTED.expected_result },
        construction: { verifyOnly },
        toolResult(unit, tool, id) {
          if (tool.operation === 'compile') {
            counterpart(unit, id, 'compile', 'build completed', true, [implementation]);
            return unit.tools.get(id);
          }
          if (id === secondDevice && repaired || many && id === goodDevice) {
            counterpart(unit, id, 'testing', 'observation reached', true, [implementation], undefined, {
              selection: tool, checks: original => [{ id: 'request_device_native', status: 'PASS', affected_files: [original] }],
            });
            return unit.tools.get(id);
          }
          const failure = '{"marker":"captured state at the unmet prerequisite"}';
          const steps = tool.device_plan?.[0].steps.length ?? 0;
          const failed = firstStep ? 0 : steps - 3;
          const result = {
            id: 'TC-1', execution: scenario === 'external' ? 'infrastructure_failed' : 'aborted',
            steps: Array.from({ length: steps }, (_, index) => index < failed
              ? { index, device_session: true, outcome: { status: 'passed', observation: { kind: 'action', performed: true } } }
              : index === failed ? { index, device_session: true, outcome: { status: 'failed', failure: {
                ...(firstStep ? { code: 'selector.not_found' } : { code: 'assertion.mismatch', facts: { assertion: 'presence' } }),
              } }, artifacts: [{ path: 'failure.json', sha256: digest(failure) }] }
                : { index, outcome: { status: 'blocked', cause: { type: 'prior_step', step_index: failed } } }),
          };
          counterpart(unit, id, 'testing', result, false, [implementation], undefined, {
            selection: tool, conclusiveFailure: scenario !== 'external', checks: file => [
              { id: 'request_device_native', status: scenario === 'external' ? 'SKIP' : 'FAIL',
                ...(scenario === 'external' ? { failure_kind: 'device_blocked' } : {}),
                affected_files: [file], structured: { request_device_case_source: { original: file } } },
              { id: 'request_device_native', status: 'PASS', affected_files: [path.posix.join(path.posix.dirname(file), 'other/ui-dump.json')] },
            ],
          }, { 'failure.json': failure, 'other/ui-dump.json': '{"observation":"other actual screen"}' });
          return unit.tools.get(id);
        },
        after(root, unit) {
          assert.deepEqual(readWorkUnitCompletion(root, unit.feature, unit.runId)?.workUnitResults.map(item => item.status),
            [caseDefectOnly ? 'counterexample' : repaired ? 'satisfied' : 'missing_evidence', 'satisfied',
              ...claimed ? [knownProductDefect ? 'counterexample' : 'missing_evidence'] : []], scenario);
        },
      });
      assert.equal(round.outcome.status, caseDefectOnly || repaired && verifyOnly ? 'verified'
        : repaired && !claimed ? 'complete' : 'wait', round.outcome.detail);
      assert.deepEqual(round.ran.map(tool => tool.operation),
        ['compile', 'testing', ...many ? ['testing'] : [], ...(repaired || scenario === 'same-gap') ? ['testing'] : []], scenario);
      if (author) {
        assert.equal(round.calls[3].label, 'work-unit-author', 'the concurrent real product defect goes straight to the author');
        assert.match(round.calls[3].prompt, /反馈：独立预期 2/);
      } else if (scenario === 'external' || caseDefectOnly) {
        assert.equal(round.calls.length, scenario === 'external' ? 3 : 2, scenario);
      } else {
        assert.equal(round.calls.length, scenario === 'unchanged' ? 3 : 4, scenario);
        assert.equal(round.calls[2].session, 'independent-source');
        assert.match(round.calls[2].prompt, /未到观察点的用例/);
        assert.match(round.calls[2].prompt, /"case":"TC-1"/);
        assert(!round.calls.some(call => call.label === 'work-unit-author'));
      }
      if (repaired || scenario === 'same-gap') {
        const correction = round.ran.at(-1);
        assert.equal(correction?.device_plan?.[0].id, selected.id);
        assert(correction?.device_plan?.every(item => [selected.id, alreadyRead.id].includes(item.id)), scenario);
        assert.deepEqual(correction?.device_plan?.[0].steps, selected.steps, scenario);
        assert.deepEqual((round.calls[3].material as { expectation_numbers: number[] }).expectation_numbers,
          scenario === 'unproven-product-claim' ? [0, 1, 2] : [0], scenario);
      }
      if (scenario === 'unchanged' || scenario === 'mixed-repeat') {
        const seen = scenario === 'unchanged' ? round.outcome.detail : round.calls[3].prompt;
        skippedNotes.push({ scenario, notice: /TC-1.*同一候选.*步骤.*未重新执行/u.test(seen) });
      }
    }
    assert.deepEqual(skippedNotes, [{ scenario: 'unchanged', notice: true }, { scenario: 'mixed-repeat', notice: true }]);
  },
}, {
  name: 'device supplement scopes the existing retry to the true gap despite an auxiliary unread reference',
  async body() {
    const product = 'src/example/index.ets';
    const plan = { ...deviceCase('TC-1'),
      steps: [...deviceCase('TC-1').steps, { touch: { by_id: 'confirm' } }, { wait_for: { by_id: 'result' } }] };
    const revised = { ...plan, steps: [plan.steps[0], { touch: { by_id: 'expand' } }, ...plan.steps.slice(1)] };
    const otherCase = deviceCase('TC-2');
    const directory = (id: string) => `doc/features/demo-feature/testing/reports/root-1-${id}`;
    const initialDir = directory('work-unit-verifier-i1-tool-2');
    const repairedDir = directory('work-unit-verifier-i3-tool-1');
    const valid = initialDir + '/other/ui-dump.json#/observation';
    const unread = initialDir + '/other/ui-dump.json#/missing';
    const retained = initialDir + '/other/ui-dump.json#/retained';
    const toolReply = (...device_plan: NonNullable<WorkUnitToolOperation['device_plan']>) =>
      JSON.stringify({ tools: [{ operation: 'testing', device_plan }] });
    const response = (results: object[]) => JSON.stringify({ results });
    const round = await verifierRound([
      toolReply(plan, otherCase), response([
        { expectation: 0, status: 'missing_evidence', author_action: false, actual: '原用例未到观察点',
          evidence: [initialDir + '/failure.json#/marker'] },
        { expectation: 1, status: 'satisfied', actual: '已有一处状态读回', evidence: [valid, unread] },
        { expectation: 2, status: 'satisfied', actual: '另一项已读取', evidence: [retained] },
      ]), toolReply(revised), response([
        { expectation: 0, status: 'satisfied', actual: '已到观察点', evidence: [repairedDir + '/ui-dump.json#/observation'] },
      ]),
    ], false, {
      'framework.config.json': JSON.stringify({
        schema_version: '1.0', project_name: 'Readback fixture', project_profile: { name: 'generic' },
        architecture: oneLayer(),
      }),
      [product]: 'export const target = "PageB";',
    }, {
      construction: { verifyOnly: true },
      promises: { items: [EXPECTED, { ...EXPECTED, action: '核另一处状态' }, { ...EXPECTED, action: '核保留状态' }],
        sourceText: EXPECTED.expected_result },
      toolResult(unit, tool, id) {
        if (tool.operation === 'compile') {
          counterpart(unit, id, 'compile', 'build completed', true, [product]);
        } else if (directory(id) === repairedDir) {
          counterpart(unit, id, 'testing', 'observation reached', true, [product]);
        } else {
          const failure = '{"marker":"captured at the unmet prerequisite"}';
          const result = { id: plan.id, execution: 'aborted',
            steps: plan.steps.map((_step, index) => index === 0
              ? { index, device_session: true, outcome: { status: 'passed' } }
              : index === 1 ? { index, device_session: true, outcome: { status: 'failed', failure: { code: 'assertion.mismatch' } },
                artifacts: [{ path: 'failure.json', sha256: digest(failure) }] }
                : { index, outcome: { status: 'blocked', cause: { type: 'prior_step', step_index: 1 } } }) };
          counterpart(unit, id, 'testing', result, false, [product], undefined, {
            selection: tool, checks: file => [
              { id: 'request_device_native', status: 'FAIL', affected_files: [file],
                structured: { request_device_case_source: { original: file } } },
              { id: 'request_device_native', status: 'PASS', affected_files: [initialDir + '/other/ui-dump.json'] },
            ],
          }, { 'failure.json': failure, 'other/ui-dump.json': '{"observation":"readable state","retained":"unchanged third observation"}' });
        }
        return unit.tools.get(id);
      },
      after(root, unit) {
        const result = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
        assert.deepEqual(result.workUnitResults.map(row => row.status), ['satisfied', 'satisfied', 'satisfied']);
        assert(result.workUnitResults[1].actual.includes(unread));
        assert(result.workUnitResults[1].evidence.includes(valid));
        assert(result.workUnitResults[2].evidence.includes(retained));
        assert(!result.workUnitResults[2].evidence[0].includes('work-unit-verifier-i4'));
      },
    });
    const [selection, handback] = round.calls.slice(2);
    for (const call of [selection, handback]) {
      assert.deepEqual((call.material as { expectation_numbers: number[] }).expectation_numbers, [0]);
      assert.equal(call.session, 'independent-source');
      assert(!call.prompt.includes(unread));
    }
    assert.match(selection.prompt, /未到观察点的用例/);
    assert.equal(round.calls.length, 4);
    assert.deepEqual(round.ran.map(tool => tool.operation), ['compile', 'testing', 'testing']);
    assert.deepEqual(round.ran.at(-1)?.device_plan?.map(item => item.id), [plan.id]);
    assert.equal(round.outcome.status, 'verified', round.outcome.detail);
  },
}, {
  name: '4688c97d a request that asks for UT lets the author write and add test files in the authorized module; nothing else widens',
  body() {
    room([EXPECTED], root => {
      write(path.join(root, 'src/test/List.test.ets'), 'export default function list() {}');
      write(path.join(root, 'src/other/Helper.ets'), 'export const helper = 1;');
      write(path.join(root, 'src/other/Helper.test.ets'), 'export default function helper() {}');
      write(path.join(root, 'tools/Outside.test.ets'), 'export default function outside() {}');
      execFileSync('git', ['init', '-q'], { cwd: root });
      const isTest = (file: string) => /\.(?:test|spec)\.(?:[cm]?[jt]sx?|ets)$/i.test(file);
      const fw = resolveProbeFrameworkRoot(root);
      const may = (requested: string[], file: string, immutableInputPaths = ['doc/requirement.md']) => workUnitMayWritePath({
        projectRoot: root, feature: 'demo-feature', phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [], executionRole: 'author',
        protectedRoots: [], immutableInputPaths, domains: [{ owner: 'author', kind: 'source', path: 'src/index.ets', match: 'exact', source: 'current authorized work unit' },
          ...requestedUnitTestWrites(root, fw, unitTestModules(root, fw, ['src/index.ets']), isTest, requested).map(item => ({ owner: 'author', kind: 'source' as const, ...item, source: 'requested unit tests' }))],
      }, file);
      assert.equal(may(['compile', 'ut'], 'src/test/List.test.ets'), true, 'an existing test in the module');
      assert.equal(may(['compile', 'ut'], 'src/test/Added.test.ets'), true, 'a new file beside tests only');
      assert.equal(may(['compile', 'ut'], 'src/other/Helper.test.ets'), true, 'a test beside product code');
      assert.equal(may(['compile', 'ut'], 'src/other/Helper.ets'), false, 'product code beside a test stays outside');
      assert.equal(may(['compile'], 'src/test/List.test.ets'), false, 'no UT requested, no test write');
      assert.equal(may(['compile', 'ut'], 'tools/Outside.test.ets'), false, 'a test outside the module stays outside');
      assert.equal(may(['compile', 'ut'], 'src/test/List.test.ets', ['doc/requirement.md', 'src/test']), false, 'protected paths stay protected');
      const writes = (authorized: string[]) => requestedUnitTestWrites(root, fw, unitTestModules(root, fw, authorized), isTest, ['compile', 'ut']);
      const planned = writes(['src/planned/Added.ets', 'src/planned/More.ets']);
      assert.notDeepEqual(planned, [], 'files not written yet already open the module tests');
      write(path.join(root, 'src/planned/Added.ets'), 'export const added = 1;');
      write(path.join(root, 'src/planned/More.ets'), 'export const more = 1;');
      assert.deepEqual(planned, writes(['src/planned/Added.ets', 'src/planned/More.ets']), 'planned files open exactly what the written files open');
      assert.deepEqual(writes(['tools/planned/Added.ets']), [], 'a planned file outside every module opens nothing');
    });
  },
}, {
  name: 'a counterexample whose originals cannot be read back keeps the readback problem as missing evidence without a product repair',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      verified(unit, 'unreadable', [
        { expectation: EXPECTED, status: 'counterexample', actual: '提示句比参考图少两个字', evidence: ['src/index.ets#/target = "缺字"'] },
        { expectation: SEARCH, status: 'satisfied', actual: '匹配项可见', evidence: ['src/index.ets#/no-such-pointer'] },
      ], ['compile']);
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults;
      const [claimed, green] = read();
      assert.equal(claimed.status, 'missing_evidence', 'an unproven counterexample is not counted as verified');
      assert.equal(claimed.author_action, undefined);
      assert.equal(claimed.actual, '提示句比参考图少两个字\n引用位置读不回：src/index.ets#/target = "缺字"。候选源码的定位未能读回。');
      assert.equal(green.status, 'missing_evidence');
      assert.equal(green.author_action, undefined, 'an unproven satisfied claim gives the author nothing to do');
      assert.equal(green.actual, '缺可定位且可复核的当前候选业务观察\n引用位置读不回：src/index.ets#/no-such-pointer。候选源码的定位未能读回。');
      verified(unit, 'readable', [{ expectation: EXPECTED, status: 'counterexample', actual: '完成后仍到入口页', evidence: ['src/index.ets#export const target'] }], ['compile']);
      assert.equal(read()[0].status, 'counterexample', 'a readable counterexample keeps today\'s verified handling');
      assert.equal(read()[0].actual, '完成后仍到入口页');
    });
  },
}, {
  name: 'an incomplete owner observation screen only supports its actual prefix, never the unreached selected action',
  body() {
    const expectations = ['未命中动作声称成功', '已发生的前缀动作', '引用实际失败动作', '引用还未运行的尾步', '一次动作也未派发', '首步失败反例', '动作后果未知', '前缀与尚未运行的尾步一起引用']
      .map(action => ({ ...EXPECTED, action }));
    room(expectations, root => {
      const unit = run(root, 'owner-observation-timing', 'root-1');
      const planned = [{ touch: { by_id: 'open' } }, { touch: { by_id: 'save' } }];
      const success = { index: 0, kind: 'touch', role: 'action', device_session: true,
        outcome: { status: 'passed', observation: { kind: 'action', performed: true } } };
      const failed = { index: 1, kind: 'touch', role: 'action', device_session: true,
        outcome: { status: 'failed', failure: { domain: 'selector', code: 'selector.not_found' } } };
      const observation = (name: string, steps: object[], unexecuted: number[], unknown_step?: number) => {
        const original = counterpart(unit, name, 'testing', { id: 'observation', from: 'current', steps, unexecuted, ...(unknown_step ? { unknown_step } : {}) },
          false, ['src/index.ets'], undefined, {
            selection: { operation: 'testing', observe: { from: 'current', steps: planned } }, observationComplete: false,
            checks: file => {
              const after = path.posix.join(path.posix.dirname(file), 'ui-texts.txt');
              return [{ id: 'request_device_observation_segment', status: 'WARN', affected_files: [file, after],
                structured: { request_device_observation_segment: { id: 'observation', from: 'current', original: file, selected_steps: planned, unexecuted, unknown_step },
                  request_device_screen_facts: { last_action: { step: 2, operation: 'touch' }, after: [after], before_step: 1 } } }];
            },
          }, { 'ui-texts.txt': '记录页可见' });
        return { original, after: path.posix.join(path.posix.dirname(original), 'ui-texts.txt') + '#L1', step: (index: number) => `${original}#/steps/${index}` };
      };
      const failedTail = observation('failed-tail', [success, failed], []);
      const stopped = observation('stopped-tail', [success], [2]);
      const blocked = observation('blocked-first', [], [1, 2]);
      const uncertain = observation('unknown-tail', [success], [], 2);
      verified(unit, 'owner-partial-read', [
        proven(expectations[0], [failedTail.after]),
        proven(expectations[1], [stopped.after, stopped.step(0)]),
        proven(expectations[2], [failedTail.after, failedTail.step(1)]),
        proven(expectations[3], [stopped.after, stopped.step(1)]),
        proven(expectations[4], [blocked.after]),
        { ...proven(expectations[5], [failedTail.after, failedTail.step(1)]), status: 'counterexample' },
        proven(expectations[6], [uncertain.after]),
        proven(expectations[7], [stopped.after, stopped.step(0), stopped.step(1)]),
      ], ['testing']);
      const rows = readWorkUnitCompletion(root, unit.feature)!.workUnitResults;
      assert.deepEqual(rows.map(row => row.status), ['missing_evidence', 'satisfied', 'missing_evidence', 'missing_evidence', 'missing_evidence', 'counterexample', 'missing_evidence', 'missing_evidence'], JSON.stringify(rows));
      assert(rows[1].evidence.includes(stopped.step(0)));
      assert(rows[5].evidence.includes(failedTail.step(1)));
    });
  },
}, {
  name: 'a signed single-screen text path reads the same whole-screen observation as its full line range',
  body() {
    const expected = ['检查全行定位', '检查单屏文字路径', '核对先前动作'].map(action => ({
      source_ref: 'doc/requirement.md', initial_state: '记录页已打开', action,
      expected_result: '操作结果可见', close_condition: '用本例实际观察核对记录状态',
    }));
    room(expected, root => {
      const unit = run(root, 'screen-reference', 'root-1');
      const screen = signedScreenText(unit, 'current-screen');
      verified(unit, 'equivalent-references', [proven(expected[0], [screen.full, screen.step(1)]),
        proven(expected[1], [screen.after, screen.step(1)]), proven(expected[2], [screen.before, screen.step(0)])], ['testing']);
      const result = readWorkUnitCompletion(root, unit.feature)!;
      const [full, bare, earlier] = result.workUnitResults;
      assert.equal(full.status, 'satisfied', full.actual);
      assert.equal(bare.status, 'satisfied', bare.actual);
      assert.deepEqual(bare.evidence.slice(1).sort(), full.evidence.slice(1).sort(), 'the whole text uses the same effective lines');
      assert.equal(earlier.status, 'satisfied', earlier.actual);
      assert(earlier.evidence.includes(`${screen.before}#L1`));
      assert(!result.judgmentIssues?.['equivalent-references']?.length);
      write(path.join(root, 'src/index.ets'), 'export const version = 2;\n');
      verified(unit, 'stale-bare', expected.map(item => proven(item, [screen.after, screen.step(1)])), ['testing']);
      const changed = readWorkUnitCompletion(root, unit.feature)!;
      assert(changed.workUnitResults.every(row => row.status === 'missing_evidence' && !row.evidence.includes(screen.full)));
      assert.match(changed.judgmentIssues?.['stale-bare']?.join('\n') ?? '', /原件已过期/);
    });
  },
}, {
  name: 'a single-screen path cannot refresh the same observations or overturn an existing counterexample merely by changing its spelling',
  body() {
    const expected = { source_ref: 'doc/requirement.md', initial_state: '记录页已打开', action: '查看记录状态',
      expected_result: '显示已更新状态', close_condition: '使用本次操作后的同一屏观察' };
    for (const bareFirst of [false, true]) room([expected], root => {
      const unit = run(root, 'screen-fact', 'root-1');
      const screen = signedScreenText(unit, 'screen');
      const first = bareFirst ? screen.after : screen.full;
      const second = bareFirst ? screen.full : screen.after;
      const scope = { session: 'same-independent-verifier' };
      verified(unit, 'original', [{ ...proven(expected, [screen.step(1), first]), status: 'counterexample', actual: '实跑仍显示旧值' }], ['testing'], scope);
      assert.equal(readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0].status, 'counterexample');
      verified(unit, 'same-content', [proven(expected, [second, screen.step(1)])], ['testing'], scope);
      const result = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(result.workUnitResults[0].status, 'counterexample');
      assert.match(result.judgmentIssues?.['same-content']?.join('\n') ?? '', /未给出能关闭现有反例的新观察/);
    });
    room([expected], root => {
      const unit = run(root, 'screen-fact', 'root-1');
      const screen = signedScreenText(unit, 'screen');
      const scope = { session: 'same-independent-verifier' };
      verified(unit, 'original', [proven(expected, [screen.full, screen.step(1)])], ['testing'], scope);
      verified(unit, 'same-content', [{ ...proven(expected, [screen.step(1), screen.after]), status: 'counterexample' }], ['testing'], scope);
      const result = readWorkUnitCompletion(root, unit.feature)!;
      assert.notEqual(result.workUnitResults[0].status, 'counterexample');
      assert.match(result.judgmentIssues?.['same-content']?.join('\n') ?? '', /缺少能推翻先前满足结论的新事实/);
    });
  },
}, {
  name: 'single-screen references keep non-screen text, invalid locations, missing originals and unrelated action timing outside satisfaction',
  body() {
    const expected = ['超界行号', '一般文字', '原生 JSON', '步骤输入', '单测文字', '候选源码', '过早画面', '其它用例', '失败步骤', '未执行步骤', '参考图片', '变化的摘要']
      .map((action, i) => ({ source_ref: i === 10 ? 'doc/fixture.png' : 'doc/requirement.md', initial_state: '记录页已打开', action,
        expected_result: '操作结果可见', close_condition: '核对同一次操作的结果' }));
    room(expected, root => {
      const unit = run(root, 'screen-boundary', 'root-1');
      const screen = signedScreenText(unit, 'screen');
      const other = signedScreenText(unit, 'other');
      const failed = signedScreenText(unit, 'failed', 'failed');
      const blocked = signedScreenText(unit, 'blocked', 'blocked');
      const changed = signedScreenText(unit, 'changed');
      const ut = counterpart(unit, 'ut', 'ut', { testResult: { passed_tests: [{ test: 'readsResult' }] } }, true, ['src/index.ets'], undefined,
        { checks: () => [] }, { 'ui-texts.txt': '单测日志文字' });
      const utText = `${path.posix.dirname(ut)}/ui-texts.txt`;
      write(path.join(root, changed.after), '修改过的观察');
      const rejected = [`${screen.after}#L99`, screen.notes, screen.trace, screen.input, utText, 'src/index.ets'];
      const rows = [...rejected.map(ref => [ref, screen.step(1)]), [screen.before, screen.step(1)], [other.after, screen.step(1)],
        [failed.after, failed.step(1)], [blocked.after, blocked.step(1)], [screen.after, screen.step(1)], [changed.after, changed.step(1)]];
      verified(unit, 'invalid', rows.map((evidence, i) => proven(expected[i], evidence)), ['testing']);
      const read = readWorkUnitCompletion(root, unit.feature)!;
      assert(read.workUnitResults.every(row => row.status === 'missing_evidence'), JSON.stringify(read.workUnitResults));
      rejected.forEach((ref, i) => assert(!read.workUnitResults[i].evidence.includes(ref), ref));
      assert(!read.workUnitResults.at(-1)!.evidence.some(ref => ref.split('#')[0] === changed.after));
    });
  },
}, {
  name: '0dad87e7 a text original reads back by a quote within the lines it names, with spaces for tabs and a trailing note, by a bare quote anywhere, or by bare line numbers; a quote found only on other lines, invented text, a line out of range or an empty line does not',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = counterpart(unit, 'device', 'testing', 'steps ran', true, ['src/index.ets'], undefined, undefined,
        { 'ui-texts.txt': 'Text\t[0,100][600,160]\tTitleA\nText\t[300,900][400,940]\tTitleB\n' });
      const texts = path.posix.join(path.posix.dirname(original), 'ui-texts.txt');
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults;
      const unread = (id: string, first: string, second: string) => {
        verified(unit, id, [
          { expectation: EXPECTED, status: 'counterexample', actual: 'top title differs', evidence: [`${texts}#${first}`] },
          { expectation: SEARCH, status: 'counterexample', actual: 'tab differs', evidence: [`${texts}#${second}`] },
        ]);
        assert.deepEqual(read().map(row => row.status), ['missing_evidence', 'missing_evidence'], `${first} / ${second}`);
        assert(read().every(row => row.actual.includes('引用位置读不回：') && row.actual.includes('定位与原件不匹配')));
      };
      unread('invented', 'L1 `Text [0,100][600,160] TitleC`', 'L9');
      unread('paraphrase', 'top title is TitleA', 'L3');
      // Real shape of the review counterexample: line 1 holds one value, another line holds the quoted one; citing line 1
      // with that quote must not borrow the other line's text.
      unread('elsewhere', 'L2 `Text [0,100][600,160] TitleA`', 'L1 `TitleB`');
      verified(unit, 'quoted', [
        { expectation: EXPECTED, status: 'counterexample', actual: 'top title differs', evidence: [`${texts}#L1 \`Text [0,100][600,160] TitleA\``] },
        { expectation: SEARCH, status: 'satisfied', actual: 'tab visible', evidence: [`${texts}#L2 \`Text [300,900][400,940] TitleB\`（底部标签）`] },
      ]);
      const [counter, green] = read();
      assert.equal(counter.status, 'counterexample', `a quote within the named line reads back: ${counter.actual}`);
      assert(counter.evidence.includes(`${texts}#L1 \`Text [0,100][600,160] TitleA\``), JSON.stringify(counter.evidence));
      assert.equal(green.status, 'satisfied', green.actual);
      verified(unit, 'ranged', [
        { expectation: EXPECTED, status: 'counterexample', actual: 'top title differs', evidence: [`${texts}#L1-L2 \`TitleB\``] },
        { expectation: SEARCH, status: 'satisfied', actual: 'tab visible', evidence: [`${texts}#\`TitleB\``] },
      ]);
      assert.deepEqual(read().map(row => row.status), ['counterexample', 'satisfied'], 'a quote within a named range, or a bare quote anywhere in the file, reads back');
      verified(unit, 'bare', [
        { expectation: EXPECTED, status: 'counterexample', actual: 'top title differs', evidence: [`${texts}#L1`] },
        { expectation: SEARCH, status: 'satisfied', actual: 'tab visible', evidence: [`${texts}#L1-L2`] },
      ]);
      assert.deepEqual(read().map(row => row.status), ['counterexample', 'satisfied'], 'line numbers alone read back those lines');
      verified(unit, 'noted', [
        { expectation: EXPECTED, status: 'counterexample', actual: 'top title differs', evidence: [`${texts}#L1（顶部标题）`] },
        { expectation: SEARCH, status: 'satisfied', actual: 'tab visible', evidence: [`${texts}#L2 bottom tab, not the page title`] },
      ]);
      assert.deepEqual(read().map(row => row.status), ['counterexample', 'satisfied'], 'an unwrapped note after line numbers is ignored');
    });
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      counterpart(unit, 'build', 'compile', 'compiled');
      verified(unit, 'source', [{ expectation: EXPECTED, status: 'counterexample', actual: '完成后仍到入口页',
        evidence: ['src/index.ets#L1 `export const target = "AddCardEntryPage";`'] }], ['compile']);
      assert.equal(readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0].status, 'counterexample', 'a quoted source line reads back the same way');
    });
  },
}, {
  name: '0dad87e7 in a device run where one case failed, the passed case proves its expectation and the failed one its counterexample; a failed case cannot prove a satisfied claim',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const caseFile = (dir: string, index: number) => path.posix.join(dir, `case-${index}/ui-texts.txt`);
      const original = counterpart(unit, 'device', 'testing', 'one case failed', false, ['src/index.ets'], undefined, {
        checks: actual => [1, 2].map(index => ({ id: 'request_device_native', category: 'structure', severity: 'BLOCKER', status: index === 1 ? 'PASS' : 'FAIL',
          description: 'case', details: `TC-${index}`, affected_files: [caseFile(path.posix.dirname(actual), index)] })),
      }, { 'case-1/ui-texts.txt': 'Text\tTitleA\n', 'case-2/ui-texts.txt': 'Text\tTitleB\n' });
      const dir = path.posix.dirname(original);
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults;
      verified(unit, 'failed-case-green', [
        { expectation: EXPECTED, status: 'satisfied', actual: 'title shown', evidence: [`${caseFile(dir, 2)}#L1`] },
        { expectation: SEARCH, status: 'counterexample', actual: 'tab title differs', evidence: [`${caseFile(dir, 2)}#L1 \`Text TitleB\``] },
      ]);
      assert.deepEqual(read().map(row => row.status), ['missing_evidence', 'counterexample'], 'a failed case proves a counterexample, never a satisfied claim');
      verified(unit, 'passed-case-green', [{ expectation: EXPECTED, status: 'satisfied', actual: 'title shown', evidence: [`${caseFile(dir, 1)}#L1 \`Text TitleA\``] }]);
      assert.deepEqual(read().map(row => row.status), ['satisfied', 'counterexample'], 'both conclusions of one failed device run are kept');
    });
  },
}, {
  name: 'a partially observed device run admits only valid individual cases and keeps the testing obligation incomplete',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const caseFile = (dir: string, index: number) => path.posix.join(dir, `case-${index}/ui-texts.txt`);
      const original = counterpart(unit, 'partial-device', 'testing', 'two passed cases, one failure and one invalid case', false, ['src/index.ets'], undefined, {
        conclusiveFailure: false,
        checks: actual => ['PASS', 'FAIL', 'SKIP', 'PASS'].map((status, index) => ({ id: 'request_device_native', category: 'structure',
          severity: 'BLOCKER', status, description: 'case', details: `TC-${index + 1}`, affected_files: [caseFile(path.posix.dirname(actual), index + 1)] })),
      }, { 'case-1/ui-texts.txt': 'Page A\n', 'case-2/ui-texts.txt': 'Button is disabled\n', 'case-3/ui-texts.txt': 'Wrong observation\n', 'case-4/ui-texts.txt': 'Page D\n' });
      const dir = path.posix.dirname(original);
      const claim = (expectation: typeof EXPECTED | typeof SEARCH, status: 'satisfied' | 'counterexample', index: number) => ({
        expectation, status, actual: `Case ${index} device observation`, evidence: [`${caseFile(dir, index)}#L1`],
      });
      verified(unit, 'wrong-case', [claim(EXPECTED, 'satisfied', 3), claim(SEARCH, 'counterexample', 3)], ['testing']);
      assert.deepEqual(readWorkUnitCompletion(root, unit.feature)!.workUnitResults.map(row => row.status), ['missing_evidence', 'missing_evidence']);
      verified(unit, 'good-cases', [claim(EXPECTED, 'satisfied', 4), claim(SEARCH, 'counterexample', 2)], ['testing']);
      const completion = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(completion.workUnitResults.map(row => row.status), ['satisfied', 'counterexample']);
      assert.equal(completion.verificationComplete, false);
    });
  },
}, {
  name: 'scoped owner feedback keeps current tool references without repeating long original lists',
  async body() {
    const reports: Array<{ id: string; report: string; originals: string[]; actual: string }> = [];
    const pick = (id: string) => JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase(id)] }] });
    const verdict = (expectation: number) => JSON.stringify({ results: [{ expectation, status: 'missing_evidence',
      actual: '现有观察还不能判定这个承诺', evidence: [] }] });
    const result = await verifierRound([JSON.stringify({ verify: [0] }), pick('TC-1'), verdict(0),
      JSON.stringify({ verify: [1] }), pick('TC-2'), verdict(1)], true, {
        'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Feedback fixture',
          project_profile: { name: 'generic' }, architecture: oneLayer() }),
        'src/example/product.ts': 'export const ready = true;\n',
      }, {
        promises: { items: [EXPECTED, SEARCH], sourceText: '核对候选的两项不同业务行为。' },
        construction: { allowedTools: ['testing'], requestedTools: [] },
        toolResult(unit, operation, id) {
          const actual = `第 ${reports.length + 1} 批的独立观察摘要`;
          const files = Object.fromEntries(Array.from({ length: 24 }, (_, at) =>
            [`native-capture/observation-${at + 1}/record.txt`, '中性观察原件\n']));
          const original = counterpart(unit, id, 'testing', actual, true, ['src/example/product.ts'], undefined,
            { selection: operation, checks: () => [] }, files);
          const report = path.posix.join(path.posix.dirname(original), 'script-report.json');
          const originals = Object.keys(files).map(file => path.posix.join(path.posix.dirname(original), file));
          reports.push({ id, report, originals, actual });
          return unit.tools.get(id);
        },
        after(root, unit) {
          const request = path.join(unit.dir, 'phases/work-unit-verifier/work-unit-verifier-i6/request-e1.json');
          const material = JSON.parse(fs.readFileSync(request, 'utf8')).context.workInput.material.segments.at(-1);
          for (const { id, report, originals } of reports) {
            const stored = material.tools.find((tool: WorkUnitToolObservation) => tool.invoke_id === id);
            assert(stored && fs.existsSync(path.join(root, report)));
            assert(originals.every(file => stored.evidence.some((ref: { path: string }) => ref.path === file)
              && fs.existsSync(path.join(root, file))), 'the signed request still exposes every original');
          }
        },
      });
    const [, first, second] = result.calls.filter(call => call.label === 'work-unit-author');
    assert.deepEqual(result.ran.map(tool => tool.operation), ['testing', 'testing']);
    assert(first.prompt.includes(reports[0].actual) && first.prompt.includes(reports[0].report));
    assert(!first.prompt.includes(reports[0].originals[0]), 'the first receipt uses the report as an entry point');
    assert(second.prompt.includes(reports[1].actual) && !second.prompt.includes(reports[0].actual));
    for (const { id, report, originals } of reports) {
      assert(second.prompt.includes(id) && second.prompt.includes(report), 'the prompt distinguishes the retained tool batches');
      assert(!originals.some(file => second.prompt.includes(file)), 'the scoped check must not inline the old artifact lists');
    }
    assert(second.prompt.includes('phases/work-unit-verifier/work-unit-verifier-i6/request-e1.json'));
  },
}, {
  name: 'switching between scoped verification and delivery does not reset progress on the same tool facts',
  async body() {
    const verdict = (...numbers: number[]) => JSON.stringify({ results: numbers.map(expectation => ({
      expectation, status: 'missing_evidence', actual: '仍缺当前业务观察', evidence: [],
    })) });
    const check = JSON.stringify({ verify: [0] });
    const selection = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-1')] }] });
    const product = 'src/example/product.ts';
    for (const changed of [false, true]) {
      const next = changed ? JSON.stringify({ deliver: false }) : '{}';
      const result = await verifierRound([check, selection, verdict(0), '{}', verdict(0, 1), check, verdict(0), next], true, {
        'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Progress fixture',
          project_profile: { name: 'generic' }, architecture: oneLayer() }),
        [product]: 'export const ready = true;\n',
      }, {
        promises: { items: [EXPECTED, SEARCH], sourceText: '核对候选的两项不同业务行为。' },
        construction: { allowedTools: ['testing'], requestedTools: [] },
        ...(changed ? { authorWrites: { 4: { [product]: 'export const ready = false;\n' } } } : {}),
        toolResult(unit, operation, id) {
          counterpart(unit, id, 'testing', '已观察到页面初态', true, [product], undefined, { selection: operation, checks: () => [] });
          return unit.tools.get(id);
        },
      });
      const handbacks = result.calls.filter(call => call.label === 'work-unit-author').map(call => call.material as {
        candidate_sha256: string; no_progress: number; decisions: string; tool_feedback: WorkUnitToolObservation[];
      });
      assert.deepEqual(result.ran.map(tool => tool.operation), ['testing']);
      assert.deepEqual(handbacks.slice(0, 4).map(item => item.tool_feedback.length), [0, 1, 0, 1]);
      assert.deepEqual(handbacks.slice(0, 4).map(item => item.no_progress), [0, 0, 1, 2]);
      assert.equal(new Set(handbacks.slice(1, 4).map(item => item.decisions)).size, 1);
      if (changed) {
        assert.equal(handbacks[4]?.no_progress, 0, 'the owner can continue on the changed candidate');
        assert.notEqual(handbacks[4]?.candidate_sha256, handbacks[3].candidate_sha256);
      } else {
        assert.equal(handbacks.length, 4);
        assert.equal(result.outcome.noProgress, true);
      }
    }
  },
}, {
  name: 'UT citation feedback distinguishes signed locators and unregistered originals before the next independent judgment',
  async body() {
    const reportDir = 'doc/features/demo-feature/ut/reports/root-1-work-unit-verifier-i2-tool-1';
    const json = `${reportDir}/test-observations.json`;
    const log = `${reportDir}/runner.log`;
    const adHoc = 'doc/reports/request/example/ut/notes/runner.log';
    const product = 'src/example/records.ts';
    const tests = 'src/example/records.test.ts';
    const request = JSON.stringify({ verify: [0] });
    const verdict = (evidence: string[]) => JSON.stringify({ results: [{ expectation: 0, status: 'satisfied',
      actual: '记录写回后仍保持原值', evidence }] });
    for (const registered of [true, false]) {
      const invalidPointers = [12, 13].map(index => `${json}#/testResult/passed_tests/${index}`);
      const invalidSourceLine = `${product}#L99`;
      const bad = registered ? [json, log, ...invalidPointers, invalidSourceLine, `${reportDir}/script-report.json#/checks/0/details`]
        : [`${adHoc}#L2`];
      const fixed = [`${json}#/testResult/passed_tests/0`, `${json}#/testResult/total`, log];
      const round = await verifierRound([request, JSON.stringify({ tools: [{ operation: 'ut', test_targets: [tests] }] }),
        verdict(bad), request, verdict(fixed), '{}'], true, {
        'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Reference fixture',
          project_profile: { name: 'generic' }, architecture: oneLayer() }),
        [product]: 'export const initial = 7;\n',
        [tests]: 'export const recordRoundTrip = () => true;\nexport const keepsIdentity = () => true;\n',
      }, {
        construction: { requestedTools: [], allowedTools: ['ut'], canTest: file => file === tests },
        ...(registered ? {} : { authorWrites: { 1: { [adHoc]: 'start\ntest=recordRoundTrip\n' } } }),
        toolResult(unit, operation, id) {
          counterpart(unit, id, 'ut', 'selected test executed', true, [product], undefined,
            { selection: operation, tests: [tests], checks: () => [] }, {
              'test-observations.json': JSON.stringify({ testResult: { total: 2, passed: 2, failed: 0,
                passed_tests: [{ suite: 'Records', test: 'recordRoundTrip' }, { suite: 'Records', test: 'keepsIdentity' }] } }),
              'runner.log': 'start\ntest=recordRoundTrip\ntest=keepsIdentity\nTests run: 2, Failure: 0\n',
            });
          return unit.tools.get(id);
        },
      });
      const first = round.calls[3];
      const followup = round.calls[4];
      const final = round.calls[5];
      assert.deepEqual([first.label, followup.label, final.label], ['work-unit-author', 'work-unit-verifier', 'work-unit-author']);
      for (const { prompt } of [round.calls[2], first]) {
        assert(prompt.includes(json));
        assert(prompt.includes('#/testResult/passed_tests/0 Records / recordRoundTrip'));
        assert(prompt.includes('#/testResult/passed_tests/1 Records / keepsIdentity'));
      }
      assert.equal((first.material as { feedback: WorkUnitEvidenceResult[] }).feedback[0].status, 'missing_evidence');
      for (const { prompt } of [first, followup]) {
        assert(prompt.includes(`${json}#/testResult/passed_tests/<用例索引>`), prompt);
        if (registered) {
          assert.match(prompt, /缺少定位/);
          assert.match(prompt, /定位与原件不匹配/);
          assert.match(prompt, /工具报告汇总/);
          assert(prompt.includes(`${log}#L<实际行号>`) && !prompt.includes(`${log}#L2`));
          assert.match(prompt, /独立预期 0 的满足未采信/);
          for (const ref of [...invalidPointers, invalidSourceLine]) {
            assert(prompt.includes(ref), `混合失败遗漏引用 ${ref}`);
          }
        } else {
          assert.match(prompt, /未在本次登记为工具观测/);
          assert(!prompt.includes(`${adHoc}#L<实际行号>`));
        }
      }
      assert.equal((final.material as { feedback: WorkUnitEvidenceResult[] }).feedback[0].status, 'satisfied');
      assert.match(final.prompt, /汇总计数/);
      assert(!final.prompt.includes('独立判词待补或拒收事项'), 'auxiliary hints must not reject a valid judgment');
      assert.deepEqual(round.ran.map(tool => tool.operation), ['ut']);
      assert.equal(round.outcome.status, 'complete');
    }
  },
}, {
  name: 'a mixed UT batch preserves its named passing case and its separate business failure',
  body() {
    const promises = ['保存第一条记录', '保存第二条记录'].map(action => ({ source_ref: 'doc/requirement.md',
      initial_state: '记录已载入', action, expected_result: '读回所保存的值', close_condition: '值按记录逐条核对' }));
    room(promises, root => {
      const tests = 'src/record-values.test.ts';
      write(path.join(root, tests), 'export const expectedValues = [14, 27];\n');
      const unit = run(root, 'mixed-unit-tests', 'root-1');
      const result = counterpart(unit, 'selected-ut', 'ut', { testResult: { total: 3, passed: 1, failed: 2,
        passed_tests: [{ suite: 'Records', test: 'readsFirst', actual: 14 }],
        failures: [{ suite: 'Records', test: 'readsSecond', kind: 'failure', expected: 27, actual: 32 },
          { suite: 'Records', test: 'opensThird', kind: 'error' }] } }, false, [tests], undefined,
      { tests: [tests], checks: () => [{ id: 'request_ut_native', status: 'FAIL',
        structured: { request_ut_native_summary: { total: 3, passed: 1, failure: 1, error: 1 } } }] });
      const passed = fact(result, '/testResult/passed_tests/0/actual');
      const failed = fact(result, '/testResult/failures/0');
      verified(unit, 'mixed-verdict', [proven(promises[0], [passed, fact(tests, 'L1')]),
        { ...proven(promises[1], [failed, fact(tests, 'L1')]), status: 'counterexample', actual: '读回 32，预期 27' }], ['ut'], { available: ['ut'], session: 'independent-mixed' });
      const readback = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.deepEqual(readback.workUnitResults.map(row => row.status), ['satisfied', 'counterexample']);
      assert(readback.workUnitResults[0].evidence.includes(passed));
      assert(readback.workUnitResults[1].evidence.includes(failed));
      assert.equal(readback.completionEligible, false);
      assert.equal(readback.verificationComplete, true);
      assert(readback.reasons.some(reason => reason.includes('缺当前候选的 ut 实际检查')));
      const reusedPass = { ...proven(promises[1], [passed]), new_fact: '同一批的另一条记录读回了 14。' };
      verified(unit, 'try-to-overwrite-mixed-failure', [reusedPass], ['ut'], { available: ['ut'], session: 'independent-mixed',
        expected: [promises[1]], expectationNumbers: [1] });
      const defended = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.deepEqual(defended.workUnitResults.map(row => row.status), ['satisfied', 'counterexample']);
      assert(defended.workUnitResults[1].evidence.includes(failed));
      const original = path.join(root, result);
      write(original, fs.readFileSync(original, 'utf8') + '\n');
      const expired = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.equal(expired.workUnitResults[0].status, 'missing_evidence');
      assert(!expired.workUnitResults[0].evidence.includes(passed));
    });
  },
}, {
  name: 'a mixed UT batch cannot supply satisfaction from its failure, counts, unnamed case, or test source alone',
  body() {
    const promises = ['逐例失败', '汇总计数', '未知用例', '环境异常', '源代码可静态核对', '旧结果复用', '测试声明'].map(action => ({
      source_ref: 'doc/requirement.md', initial_state: '记录已载入', action, expected_result: '查阅对应记录', close_condition: '引用本条可核对原件',
    }));
    room(promises, root => {
      const tests = 'src/record-values.test.ts';
      const product = 'src/record-options.ts';
      write(path.join(root, tests), 'export const expectedValue = 14;\n');
      write(path.join(root, product), 'export const preserveName = true;\n');
      const unit = run(root, 'unit-test-references', 'root-1');
      const signedTest = { tests: [tests], checks: () => [] };
      const earlier = counterpart(unit, 'earlier-ut', 'ut', { testResult: { passed_tests: [{ suite: 'Records', test: 'readsSaved' }] } }, true, [tests], undefined, signedTest);
      const oldPass = fact(earlier, '/testResult/passed_tests/0');
      verified(unit, 'earlier-verdict', [proven(promises[5], [oldPass])], [], { available: ['ut'] });
      const original = counterpart(unit, 'mixed-ut', 'ut', { testResult: { total: 3, passed: 2, failed: 1,
        passed_tests: [{ suite: 'Records', test: 'readsFirst' }, { suite: 'Records', test: '<unknown>' }],
        failures: [{ suite: 'Records', test: 'readsSecond' }] } }, false, [tests], undefined, signedTest);
      const failed = fact(original, '/testResult/failures/0');
      const environment = counterpart(unit, 'interrupted-ut', 'ut', { testResult: { passed_tests: [{ suite: 'Records', test: 'leftover' }] } },
        false, [tests], undefined, { ...signedTest, conclusiveFailure: false });
      const source = fact(tests, 'L1');
      verified(unit, 'optional-ut', [proven(promises[0], [failed, source]),
        proven(promises[1], [fact(original, '/testResult/total'), source]),
        proven(promises[2], [fact(original, '/testResult/passed_tests/1'), source]),
        proven(promises[3], [fact(environment, '/testResult/passed_tests/0'), source]),
        proven(promises[4], [fact(product, 'L1'), failed]),
        proven(promises[5], [failed, source]), proven(promises[6], [source])], [], { available: ['ut'] });
      const readback = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.deepEqual(readback.workUnitResults.map(row => row.status), ['missing_evidence', 'missing_evidence', 'missing_evidence',
        'missing_evidence', 'satisfied', 'satisfied', 'satisfied']);
      assert(readback.workUnitResults[4].evidence.includes(fact(product, 'L1')));
      assert(readback.workUnitResults[5].evidence.includes(oldPass));
      assert(!readback.workUnitResults[5].evidence.includes(source));
      assert.match(readback.judgmentIssues?.['optional-ut']?.join('\n') ?? '', /缺可定位的逐例实跑原件/);
      verified(unit, 'required-ut', [proven(promises[0], [source])], ['ut'], { available: ['ut'] });
      assert.equal(readWorkUnitCompletion(root, unit.feature, unit.runId)?.workUnitResults[0].status, 'missing_evidence');
    });
  },
}, {
  name: 'an expired UT citation is identified without offering the old case as a current locator',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = counterpart(unit, 'previous-ut', 'ut', { testResult: { passed_tests: [{ suite: 'Records', test: 'roundTrip' }] } });
      const tool = unit.tools.get('previous-ut')!;
      const legacy = renderUtCaseLocations(root, tool);
      assert(legacy.includes('#/testResult/passed_tests/0 Records / roundTrip'));
      assert(!legacy.includes('原生汇总'), 'an older original cannot supply a split native count');
      assert.equal(renderUtCaseLocations(root, { ...tool, observations: [] }), '');
      write(path.join(root, 'src/index.ets'), 'export const changed = true;\n');
      assert.equal(renderUtCaseLocations(root, tool), '');
      verified(unit, 'stale-reference', [proven(EXPECTED, [`${original}#/testResult/passed_tests/0`])], ['ut']);
      const completion = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.equal(completion.workUnitResults[0].status, 'missing_evidence');
      const feedback = completion.judgmentIssues?.['stale-reference']?.join('\n') ?? '';
      assert.match(feedback, /原件已过期，候选或工具输入已变更/);
      assert(!feedback.includes('当前候选已签发的 UT 原件和定位格式'));
    });
  },
}, {
  name: 'UT navigation preserves native diagnostics and signed pass locators without labeling individual failures',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = counterpart(unit, 'native-ut', 'ut', { testResult: {
        native_summary: { total: 4, passed: 1, failure: 1, error: 2 },
        passed_tests: [{ suite: 'Records', test: 'readsSaved' }],
        failures: [
          { suite: 'Records', test: 'setup', kind: 'error', status_code: -1, stream: 'Error in setup, input not available', message: 'at fixture' },
          { suite: 'Records', test: 'readsOther', kind: 'failure', status_code: -1, stream: 'Failure in readsOther, values differ', message: 'at comparison' },
          { suite: 'Records', test: '<unknown>', status_code: -1, message: 'at unresolved case' },
        ],
      } }, false);
      const view = renderUtCaseLocations(root, unit.tools.get('native-ut')!);
      assert(view.includes(original));
      assert.match(view, /原生汇总 total=4，Pass=1，Failure=1，Error=2/);
      assert(view.includes('#/testResult/passed_tests/0 Records / readsSaved'));
      assert.match(view, /#\/testResult\/failures\/0 Records \/ setup。终态码 -1。Error in setup, input not available/);
      assert.match(view, /#\/testResult\/failures\/1 Records \/ readsOther。终态码 -1/);
      assert.match(view, /#\/testResult\/failures\/2 Records \/ 未能定位用例名。终态码 -1/);
      assert(view.includes('栈见 #/testResult/failures/0/message'));
    });
  },
}, {
  name: 'the owner receives registered waiting steps as partial evidence while the claimed result stays unverified',
  async body() {
    const product = 'src/records/index.ets';
    const sourceText = '打开记录后核对读回的值以及页面状态。';
    const items = ['核对记录值', '核对相关项', '核对另一个记录', '核对页面状态'].map(action => ({
      source_ref: 'doc/requirement.md', initial_state: '记录已载入', action, expected_result: '显示已保存的内容', close_condition: '操作后核对实际值',
    }));
    const selections = ['TC-1', 'TC-2', 'TC-3'].map(deviceCase);
    const directory = 'doc/features/demo-feature/testing/reports/root-1-work-unit-verifier-i2-tool-1';
    const wait = `${directory}/waiting/case-result.json#/steps/1`;
    const unknown = `${directory}/waiting/case-result.json#/steps/99`;
    const stale = `${directory}/expired/case-result.json#/steps/1`;
    const unregistered = `${directory}/unregistered.json#/observation`;
    const screen = `${directory}/observed/ui-dump.json#/observation`;
    const verdict = { results: [[wait], [wait, unknown], [stale, unregistered], [screen]].map((evidence, expectation) => ({
      expectation, status: 'satisfied', actual: '用例已读回内容', evidence,
    })) };
    const round = await verifierRound([JSON.stringify({ verify: 'all' }), JSON.stringify({ tools: [{ operation: 'testing', device_plan: selections }] }),
      JSON.stringify(verdict), '{"deliver":false}', '{"deliver":false}', '{"deliver":false}'], true, {
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Record observations', project_profile: { name: 'generic' },
        architecture: oneLayer() }),
      'doc/requirement.md': sourceText, [product]: 'export const title = "Record";\n',
    }, {
      construction: { requestedTools: ['testing'], allowedTools: ['testing'] }, promises: { items, sourceText },
      toolResult(unit, operation, id) {
        const native = (caseId: string) => JSON.stringify({ id: caseId, steps: [
          { index: 0, kind: 'touch', role: 'action', device_session: true,
            outcome: { status: 'passed', observation: { kind: 'action', performed: true } } },
          { index: 1, kind: 'wait_for', role: 'assertion', device_session: true,
            outcome: { status: 'passed', observation: { kind: 'assertion', assertion_type: 'presence', matched: true } } },
        ] });
        const caseDirs = ['waiting', 'expired', 'observed'];
        counterpart(unit, id, 'testing', '用例已执行', true, [product], undefined, {
          selection: operation,
          checks: file => caseDirs.map((name, index) => {
            const original = path.posix.join(path.posix.dirname(file), name, 'case-result.json');
            const after = name === 'observed' ? [path.posix.join(path.posix.dirname(original), 'ui-dump.json')] : [];
            return { id: 'request_device_native', status: 'PASS', affected_files: [original, ...after],
              structured: { request_device_case: { tc_id: selections[index].id }, request_device_case_source: { original },
                request_device_screen_facts: { last_action: { step: 1, operation: 'touch' }, after } } };
          }),
        }, { ...Object.fromEntries(caseDirs.map((name, index) => [`${name}/case-result.json`, native(selections[index].id)])),
          'observed/ui-dump.json': JSON.stringify({ observation: '记录详情已显示' }) });
        write(path.join(unit.root, stale.split('#')[0]), native('TC-2') + '\n');
        write(path.join(unit.root, unregistered.split('#')[0]), JSON.stringify({ observation: '未登记的状态' }));
        return unit.tools.get(id);
      },
      after(root, unit) {
        const read = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
        assert.equal(read.completionEligible, false);
        assert.equal(read.verificationComplete, false);
        assert.deepEqual(read.completionBlocking.map(problem => problem.action), ['verify', 'verify', 'verify', 'verify']);
      },
    });
    assert.deepEqual(round.ran.map(tool => tool.operation), ['testing']);
    assert.equal(new Set(round.calls.map(call => (call.material as { candidate_sha256: string }).candidate_sha256)).size, 1);
    assert.deepEqual(round.calls.filter(call => call.label === 'work-unit-verifier').map(call => call.label), ['work-unit-verifier', 'work-unit-verifier']);
    assert.equal(round.outcome.status, 'wait');
    assert.equal(round.outcome.noProgress, true);
    assert.deepEqual(round.calls.filter(call => call.label === 'work-unit-author')
      .map(call => (call.material as { no_progress: number }).no_progress), [0, 0, 1]);
    const handback = round.calls[3];
    assert.equal(handback.label, 'work-unit-author');
    assert.equal(handback.session, 'native-work-unit-author-i1');
    const feedback = (handback.material as { feedback: WorkUnitEvidenceResult[] }).feedback;
    assert.deepEqual(feedback.map(row => row.status), ['missing_evidence', 'missing_evidence', 'missing_evidence', 'satisfied']);
    assert(feedback.every(row => row.author_action !== true));
    assert.deepEqual(feedback[2].evidence, []);
    assert(feedback[3].evidence.includes(screen));
    const partial = [0, 1].map(index => handback.prompt.split(`独立预期 ${index} · 缺证\n`)[1]?.split('\n\n')[0] ?? '');
    assert.deepEqual(feedback.slice(0, 2).map(row => row.evidence.slice(1)), [[wait], [wait]], partial.join('\n---\n'));
    assert(partial.every(block => block.includes(wait)));
    assert.match(partial[0], /缺当前候选上的动作后画面或 UT 原件/);
    assert.match(partial[1], /引用位置读不回/);
  },
}, {
  name: 'the owner receives an earlier action counterexample from the front screen while the later action stays unverified',
  async body() {
    const product = 'src/example/selection.ts';
    const early = { source_ref: 'doc/requirement.md', initial_state: '列表已有两项', action: '选择第二项',
      expected_result: '第二项标记为选中', close_condition: '选择之后观察第二项标记' };
    const late = { ...early, action: '选择后点击继续', expected_result: '显示确认状态', close_condition: '点击继续之后观察确认状态' };
    const caseId = 'TC-1';
    const directory = 'doc/features/demo-feature/testing/reports/root-1-work-unit-verifier-i2-tool-1';
    const before = `${directory}/before-screenshot.png`;
    const screenshot = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
    const steps = [{ touch: { by_id: 'choice-two' } }, { touch: { by_id: 'continue' } }, { wait_for: { by_id: 'result' } }];
    const pick = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [{ ...deviceCase(caseId), steps }] }] });
    const verdict = JSON.stringify({ results: [
      { expectation: 0, status: 'counterexample', actual: '第一次点击之后，继续之前仍显示第一项选中', evidence: [`${before}#${caseId}`] },
      { expectation: 1, status: 'satisfied', actual: '点击继续后已显示确认状态', evidence: [`${before}#${caseId}`] },
    ] });
    const round = await verifierRound([JSON.stringify({ verify: 'all' }), pick, verdict], true, {
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Observation fixture',
        project_profile: { name: 'generic' }, architecture: oneLayer() }),
      [product]: 'export const selected = 1;\n',
    }, {
      construction: { requestedTools: [], allowedTools: ['testing'] },
      promises: { items: [early, late], sourceText: '选择第二项并显示选中标记，点击继续后显示确认状态。' },
      toolResult(unit, operation, id) {
        const native = { id: caseId, steps: steps.map((_step, index) => ({
          index, kind: index === 2 ? 'wait_for' : 'touch', device_session: true, role: index === 2 ? 'assertion' : 'action',
          outcome: { status: 'passed', observation: index === 2 ? { kind: 'assertion', assertion_type: 'presence' } : { kind: 'action', performed: true } },
        })) };
        counterpart(unit, id, 'testing', '用例步骤已执行', true, [product], undefined, {
          selection: operation,
          checks: file => {
            const parent = path.posix.dirname(file);
            const original = path.posix.join(parent, 'case-result.json');
            const after = path.posix.join(parent, 'screenshot.png');
            return [{ id: 'request_device_native', status: 'PASS', affected_files: [original, before, after],
              structured: { request_device_case: { tc_id: caseId }, request_device_case_source: { original },
                request_device_screen_facts: { last_action: { step: 2, operation: 'touch' }, before: [before], after: [after] } } }];
          },
        }, { 'case-result.json': JSON.stringify(native), 'before-screenshot.png': screenshot, 'screenshot.png': screenshot });
        return unit.tools.get(id);
      },
    });
    assert.equal(round.calls[2].label, 'work-unit-verifier');
    assert.match(round.calls[2].prompt, /前屏（第 2 步前）[^\n]*before-screenshot\.png/);
    assert.match(round.calls[2].prompt, /同用例画面和对应实跑步骤（case-result\.json#\/steps\/N/u);
    const author = round.calls[3];
    assert.equal(author.label, 'work-unit-author');
    const rows = (author.material as { feedback: WorkUnitEvidenceResult[] }).feedback;
    assert.deepEqual(rows.map(row => row.status), ['counterexample', 'missing_evidence']);
    assert(rows[0].evidence.includes(`${before}#${caseId}`));
    assert.match(author.prompt, /独立预期 0 · 反例[^\n]*\n第一次点击之后，继续之前仍显示第一项选中/);
    assert.match(author.prompt, /独立预期 1 · 缺证[^\n]*\n只引了动作之前那屏/);
    assert.deepEqual(round.ran.map(tool => tool.operation), ['testing']);
    assert.equal(round.outcome.status, 'wait');
  },
}, {
  name: 'the repair author gets the observed counterexample and each tool gap in its own words',
  async body() {
    const claim = { expectation: 0, status: 'counterexample', actual: '完成后仍停在 PageB', evidence: ['src/index.ets#export const target = "PageB";'] };
    const { outcome, calls } = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-1')] }] }), JSON.stringify({ results: [claim] })], true);
    assert.deepEqual(calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author']);
    const repair = calls[3].prompt;
    assert(repair.includes('完成后仍停在 PageB') && repair.includes('src/index.ets#export const target = "PageB";'), repair);
    assert.match(repair, /实际检查缺证 compile：本测试不启动设备/);
    assert.match(repair, /实际检查缺证 testing：本测试不启动设备/);
    assert(!calls[0].prompt.includes('实际检查缺证'), 'the first author has no judged tool yet');
    assert.equal(outcome.status, 'wait');
  },
}];


const COUNTER = JSON.stringify({ results: [{ expectation: 0, status: 'counterexample', actual: '完成后到 PageA', evidence: ['src/index.ets#export const target'] }] });
const PICK = JSON.stringify({ tools: [] });

const cases0dad: Array<{ name: string; body(): void | Promise<void> }> = [{
  name: '6766f16d changed product bytes dispatch a new compile and testing against the new package',
  async body() {
    const source = 'src/index.ets';
    const before = 'export const total = 42;\n';
    const after = 'export const total = 43;\n';
    const packageFile = 'build/check.hap';
    const testing = { operation: 'testing', device_plan: [deviceCase('TC-1')] };
    const replies = [JSON.stringify({ tools: [testing] }),
      JSON.stringify({ tools: [testing, { operation: 'compile' }] }), '{}'];
    const launches: Array<{ candidate: string; operation: string; artifact?: string }> = [];
    let firstCompile: WorkUnitToolObservation | undefined;
    let firstTesting: WorkUnitToolObservation | undefined;
    const config = JSON.stringify({ schema_version: '1.0', project_name: 'Author self-check', project_profile: { name: 'hmos-app' } });
    await verifierRound(replies, true, { [source]: before, 'framework.config.json': config }, {
      authorWrites: { 2: { [source]: after } },
      construction: { requestedTools: [], allowedTools: ['compile', 'testing'], authorTestingNeedsCompile: true },
      toolResult(unit, tool, invokeId, candidate) {
        const operation = tool.operation;
        assert(operation === 'compile' || operation === 'testing');
        assert.equal(candidate, captureWorkUnitCandidate(unit.root, unit.feature, unit.runId));
        const sourceBytes = fs.readFileSync(path.join(unit.root, source));
        if (operation === 'compile') {
          if (firstCompile && firstTesting) {
            const framework = resolveProbeFrameworkRoot(unit.root);
            assert(!workUnitToolCurrent(unit.root, framework, firstCompile));
            assert(!workUnitToolCurrent(unit.root, framework, firstTesting));
          }
          write(path.join(unit.root, packageFile), sourceBytes);
        }
        assert.deepEqual(fs.readFileSync(path.join(unit.root, packageFile)), sourceBytes);
        counterpart(unit, invokeId, operation, 'Observed current total', true, [source], packageFile);
        const observation = unit.tools.get(invokeId)!;
        launches.push({ candidate, operation, artifact: observation.binding?.artifacts?.[0]?.sha256 });
        if (operation === 'compile') firstCompile ??= observation;
        else firstTesting ??= observation;
        return observation;
      },
    });
    assert.deepEqual(launches.map(item => item.operation), ['compile', 'testing', 'compile', 'testing']);
    const [first, firstCheck, second, secondCheck] = launches;
    assert.notEqual(second.candidate, first.candidate);
    assert.equal(firstCheck.candidate, first.candidate);
    assert.equal(secondCheck.candidate, second.candidate);
    assert.deepEqual(launches.map(item => item.artifact), [digest(before), digest(before), digest(after), digest(after)]);
  },
}, {
  name: '0dad87e7 an author return wrapped in prose is read and its authorization gap reaches the next author; an unreadable one goes back once to the same session, then waits',
  async body() {
    const wrapped = '已完成改动。\n```json\n' + JSON.stringify({ status: 'done', cannot_continue: [{ responsibility: 'authorization',
      attempted: '改共享导航', reason: '共享导航不在授权内' }] }) + '\n```\n以上。';
    const read = await verifierRound([wrapped, PICK, COUNTER], true, {}, { construction: { requestedTools: ['compile'] } });
    assert.deepEqual(read.calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author']);
    assert(read.calls[3].prompt.includes('授权缺口：改共享导航；共享导航不在授权内'), read.calls[3].prompt);
    const unreadable = await verifierRound(['改完了，没有 JSON', '还是没有 JSON'], true, {}, { construction: { requestedTools: ['compile'] } });
    assert.deepEqual(unreadable.calls.map(call => call.label), ['work-unit-author', 'work-unit-author']);
    assert.equal(unreadable.calls[1].session, 'native-work-unit-author-i1', 'the handback resumes the same author session');
    assert.match(unreadable.calls[1].prompt, /上次交回不能读回/);
    assert.equal(unreadable.outcome.status, 'wait');
    assert.match(unreadable.outcome.detail, /作者交回退回一次后仍不能读回/);
  },
}, {
  name: '0dad87e7 a single-result author keeps its local design with the repair; a CU author returns it to the design owner',
  async body() {
    const local = JSON.stringify({ cannot_continue: [{ expectation: 0, attempted: '按设计实现返回页', reason: '设计把返回页指向 PageA',
      responsibility: 'local_design', design_ref: 'view:development/node:return' }] });
    const designRefs = { 'view:development/node:return': 'design-1' };
    const single = await verifierRound([local, PICK, COUNTER], true, {}, { construction: { requestedTools: ['compile'], ownsDerivedDesign: true, designRefs } });
    assert.equal(single.outcome.design, undefined, 'nothing goes to the design owner');
    assert.equal(single.calls[3]?.label, 'work-unit-author');
    assert.match(single.calls[3].prompt, /反馈：独立预期 0[\s\S]*完成后到 PageA/);
    assert.match(single.calls[3].prompt, /可在授权内修订本单派生设计/);
    assert.match(single.calls[3].prompt, /八章稿沿现有投影从蓝图再生/);
    assert.match(single.calls[3].prompt, /需要记录调整及原因时，可在最终 JSON 的 local_design 列出/);
    assert.match(single.calls[3].prompt, /要改用户承诺或扩大授权[\s\S]*写进 cannot_continue 并附 responsibility="authorization"/);
    assert(single.calls[0].prompt.includes(`即席自查的步骤文件和临时文件都放 ${path.posix.dirname(STEPS_FILE_CONTRACT.recommended_write_path)}/，主步骤文件按即席工具给的路径写：${STEPS_FILE_CONTRACT.recommended_write_path}；其他自查临时文件放项目外的系统临时目录。`));
    assert(!single.calls[0].prompt.includes('上次交回未被采信'), single.calls[0].prompt);
    // A return refused for its writes is not read back; the next author call carries the refusal (real run e28ffd).
    const refusal = '签发输入或写界发生变化，原交回不能采信。对应责任方核对文件：doc/features/demo-feature/tmp/steps.json。';
    const refused = await verifierRound(['{}', local, PICK, COUNTER], true, {}, { authorRefused: { 1: refusal },
      construction: { requestedTools: ['compile'], ownsDerivedDesign: true, designRefs } });
    assert.deepEqual(refused.calls.slice(0, 2).map(call => call.label), ['work-unit-author', 'work-unit-author']);
    assert(refused.calls[1].prompt.includes(`上次交回未被采信：${refusal}`), refused.calls[1].prompt);
    assert.equal(refused.calls[4]?.label, 'work-unit-author');
    assert(!refused.calls[4].prompt.includes('上次交回未被采信'), 'an accepted return clears it');
    const unit = await verifierRound([local, PICK, COUNTER], true, {}, { construction: { requestedTools: ['compile'], designRefs } });
    assert.match(unit.calls[0].prompt, /遇到共享设计、扩大范围或敏感动作先报告实际依赖及有权入口/);
    assert.equal(unit.calls.length, 3, 'the held item waits for the design owner instead of another author round');
    assert.equal(unit.outcome.design?.[0].ref, 'view:development/node:return');
  },
}, {
  name: '0dad87e7 an invalid device plan or an empty UT selection goes back once to the verifier, never to the product author; still invalid it is listed as not run',
  async body() {
    const invalid = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [{ id: 'TC-1', steps: [{ touch: { by_id: 'list' } }], expected: '看到 PageB', acceptance: [] }] }] });
    const plan = await verifierRound(['{}', invalid, invalid], true);
    assert.deepEqual(plan.calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-verifier']);
    assert.equal(plan.calls[2].session, 'native-work-unit-verifier-i2', 'the re-pick resumes the same independent session');
    assert.match(plan.calls[2].prompt, /上次预检发现的可补正事项：\ntesting：[^\n]*native assertion/);
    assert(!plan.ran.some(tool => tool.operation === 'testing'), 'an invalid plan never reaches the device');
    assert.match(plan.calls[3].prompt, /本次预检未接纳的操作或用例未运行：\ntesting：/);
    const ut = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'ut' }] })], true, {}, { construction: { requestedTools: ['compile', 'ut'] } });
    assert.deepEqual(ut.calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-verifier']);
    assert.match(ut.calls[2].prompt, /上次预检发现的可补正事项：\nut：ut 没有 test_targets/);
    assert(!ut.ran.some(tool => tool.operation === 'ut'), 'an empty UT selection is not run');
  },
}, {
  name: 'mixed independent device cases report all known case problems and reuse the valid original on the retry',
  async body() {
    const bundle = 'com.example.sample', page = 'EntryAbility';
    const reset = (fields: Record<string, unknown>) => [
      { stop_app: { bundle } }, { start_app: { bundle, page_name: page, ...fields } },
    ];
    const observation = deviceCase('TC-1').steps;
    const good = { ...deviceCase('TC-1'), steps: [...reset({ params: '--ps fixture sample', wait_time: 1.5 }), ...observation] };
    const invalid = { ...deviceCase('TC-EX-6'), steps: [{ shell: {} }, ...deviceCase('TC-1').steps] };
    const badParams = { ...deviceCase('TC-2'), steps: [...reset({ params: '--ps fixture sample extra' }), ...observation] };
    const unsupportedStart = { ...deviceCase('TC-3'), steps: [...reset({ launch_args: ['placeholder'] }), ...observation] };
    const initial = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [good, invalid, badParams, unsupportedStart] }] });
    const revised = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [good, invalid, deviceCase('TC-2')] }] });
    const files = {
      'AppScope/app.json5': JSON.stringify({ app: { bundleName: bundle } }),
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Mixed cases',
        project_profile: { name: 'hmos-app' }, tools: { hylyre: { hypium_page_name: page } } }),
    };
    const run = (replies: string[]) => verifierRound(replies, true, files, {
      construction: { requestedTools: ['testing'], allowedTools: ['testing'] },
      after(root) {
        const framework = resolveProbeFrameworkRoot(root);
        const prepare = (device_plan: NonNullable<WorkUnitToolOperation['device_plan']>, cases?: string) =>
          prepareWorkUnitSelection(root, { operation: 'testing', device_plan, cases }, framework);
        const duplicate = prepare([good, good]);
        assert(!duplicate.runnable);
        assert.match(duplicate.problems.join('\n'), /用例编号重复：TC-1/);
        const bound = prepare([good, invalid], 'named-cases.md');
        assert(!bound.runnable);
        assert.match(bound.problems.join('\n'), /TC-EX-6[^\n]*用例 id[^\n]*shell/);
        const navigationCases = [{ ...good, expected: '进入详情页' }, { ...deviceCase('TC-2'), precondition: '已在首页 Tab' }];
        const navigation = prepare(navigationCases);
        assert.deepEqual(navigation.runnable?.device_plan, navigationCases);
        assert.deepEqual(navigation.problems, []);
        assert.match(requestDevicePlanProblems(renderRequestDevicePlan(navigationCases), { bundle, page_name: page }).join('\n'),
          /NAV-003.*TC-2.*前序用例 TC-1/);
      },
      toolResult(unit, tool, invokeId) {
        assert.deepEqual(workUnitSelectionProblems(unit.root, tool, resolveProbeFrameworkRoot(unit.root)), []);
        const selected = tool.device_plan!;
        assert.equal(selected.length, 1);
        counterpart(unit, invokeId, 'testing', 'Observed the current screen', true, ['src/index.ets'], undefined, {
          selection: tool, checks: file => [{ id: 'request_device_native', status: 'PASS', affected_files: [file],
            structured: { request_device_case: { tc_id: selected[0].id } } }],
        });
        return unit.tools.get(invokeId);
      },
    });
    const verifier = await run(['{}', initial, revised]);
    assert.deepEqual(verifier.ran.map(tool => tool.device_plan?.map(row => row.id)), [['TC-1'], ['TC-2']]);
    const repick = verifier.calls[2].prompt;
    assert.match(repick, /TC-EX-6[^\n]*用例 id[^\n]*shell/);
    assert.match(repick, /TC-2[^\n]*start_app\.params/);
    assert.match(repick, /TC-3[^\n]*launch_args[^\n]*仅支持 bundle, page_name, params, wait_time/);
    assert.match(repick, /当前候选可复用的实跑原件/);
    assert.match(verifier.calls[3].prompt, /本次预检未接纳[^]*TC-EX-6[^]*author_action=false/);
    assert(verifier.calls.slice(1, 4).every(call => call.label === 'work-unit-verifier'));
    assert.equal(verifier.calls[4].label, 'work-unit-author');
    assert.match(verifier.calls[4].prompt, /TC-EX-6/);
    const author = await run([initial, '{}']);
    assert.deepEqual(author.ran.map(tool => tool.device_plan?.map(row => row.id)), [['TC-1']]);
    assert.match(author.calls[1].prompt, /TC-EX-6[^\n]*用例 id[^\n]*shell/);
    assert.match(author.calls[1].prompt, /TC-2[^\n]*start_app\.params/);
    assert.match(author.calls[1].prompt, /TC-3[^\n]*launch_args/);
    assert.match(author.calls[1].prompt, /ui-dump\.json/);
  },
}, {
  name: 'a mixed correction presents the latest tool receipts and every preflight rejection once',
  async body() {
    const testFile = 'src/src/ohosTest/ets/test/Records.test.ets';
    const reason = '测试入口在准备检查时拒收了所选套件';
    const chosen = { operation: 'ut', test_targets: [testFile] };
    const good = deviceCase('TC-1');
    const bad = { ...deviceCase('TC-2'), steps: [{ touch: { by_id: 'list' } }] };
    const first = { tools: [{ operation: 'compile' }, chosen, { operation: 'testing', device_plan: [good, bad] }, { operation: 'unavailable-example' }] };
    const second = { tools: [chosen, { operation: 'testing', device_plan: [good, deviceCase('TC-2')] }] };
    const round = await verifierRound([JSON.stringify(first), JSON.stringify(second)], false, {
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Record checks', project_profile: { name: 'hmos-app' } }),
      'src/src/ohosTest/module.json5': '{"module":{"name":"records_test"}}',
      [testFile]: "export default function records() { describe('records', () => { it('readsValue', 0, () => {}); }); }\n",
    }, {
      construction: { requestedTools: ['compile', 'ut', 'testing'], allowedTools: ['compile', 'ut', 'testing'], verifyOnly: true },
      toolResult(unit, tool, id) {
        if (tool.operation === 'ut') {
          const report = path.join(workUnitToolDir(unit.root, unit.feature, unit.runId, 'ut', id), 'rejection.json');
          const bytes = JSON.stringify({ reason });
          write(report, bytes);
          const ref = { path: path.relative(unit.root, report).replace(/\\/g, '/'), sha256: digest(bytes) };
          return { invoke_id: id, operation: 'ut', executed: false, successful: false, detail: reason, evidence: [ref], observations: [ref] };
        }
        const tc = tool.device_plan?.[0];
        counterpart(unit, id, tool.operation, tc ? 'Recorded screen' : 'Build complete', true, ['src/index.ets'], undefined,
          tc ? { selection: tool, checks: file => [{ id: 'request_device_native', status: 'PASS', affected_files: [file],
            structured: { request_device_case: { tc_id: tc.id } } }] } : undefined);
        return unit.tools.get(id);
      },
    });
    assert.deepEqual(round.ran.map(tool => [tool.operation, tool.device_plan?.map(item => item.id)]),
      [['compile', undefined], ['ut', undefined], ['testing', ['TC-1']], ['ut', undefined], ['testing', ['TC-2']]]);
    const [initial, correction, final] = round.calls;
    assert.equal(correction.session, 'native-work-unit-verifier-i1');
    assert.match(initial.prompt, /尚缺必需实际检查：compile、ut、testing/);
    assert.match(initial.prompt, /UT 尚缺 test_targets/);
    assert.match(correction.prompt, /compile .*（执行通过）/);
    assert.match(correction.prompt, /testing .*（执行原件已交回）/);
    assert.match(correction.prompt, /ut .*（无可采信的执行）/);
    assert.match(correction.prompt, /未取得实证的回执及其原件只供定位/);
    assert.match(correction.prompt, /上次预检发现的可补正事项：\ntesting：TC-2/);
    assert.match(correction.prompt, /本次未运行的其它选择：\n第 4 项 tools 的操作不受支持/);
    assert.equal(correction.prompt.split(reason).length, 2);
    assert.doesNotMatch(correction.prompt, /尚缺必需实际检查：[^\n]*compile|UT 尚缺 test_targets|真机尚缺 device_plan|rejection\.json\s*\*/);
    assert((correction.material as { tools: WorkUnitToolObservation[] }).tools.some(tool => tool.operation === 'ut' && !tool.executed && tool.observations?.length));
    assert.match(final.prompt, /本候选的真实工具原件：[\s\S]*测试入口在准备检查时拒收了所选套件/);
    assert(round.calls.slice(3).every(call => !call.prompt.includes('UT 尚缺 test_targets')));
  },
}, {
  name: 'a registration-only UT choice shares one independent re-pick with an invalid device plan, while fixed targets stay fixed',
  async body() {
    const registration = 'src/src/ohosTest/ets/test/List.test.ets';
    const caseFile = 'src/src/ohosTest/ets/test/Chosen.test.ets';
    const profile = JSON.stringify({ schema_version: '1.0', project_name: 'UT selection', project_profile: { name: 'hmos-app' } });
    const files = {
      'framework.config.json': profile,
      'src/src/ohosTest/module.json5': '{"module":{"name":"entry_test"}}',
      [registration]: "import selected from './Chosen.test';\nexport default function testsuite() { selected(); }\n",
      [caseFile]: "export default function selected() { describe('group', () => { it('check', 0, () => {}); }); }\n",
    };
    const initialTools = [{ operation: 'ut', test_targets: [registration] }, { operation: 'testing' }];
    const initial = JSON.stringify({ tools: initialTools });
    const corrected = JSON.stringify({ tools: [{ operation: 'ut', test_targets: [registration, caseFile] },
      { operation: 'testing', device_plan: [deviceCase('TC-1')] }] });
    const withUnauthorized = JSON.stringify({ tools: [...initialTools, { operation: 'compile' }] });
    const shared = await verifierRound([withUnauthorized, corrected], false, files,
      { construction: { requestedTools: ['ut', 'testing'], allowedTools: ['ut', 'testing'], verifyOnly: true } });
    assert.equal(shared.calls.length, 4, 'selection, a single shared correction, the conclusion, then one evidence follow-up');
    assert(shared.calls.every(call => call.label === 'work-unit-verifier'));
    assert.equal(shared.calls[1].session, 'native-work-unit-verifier-i1');
    assert.match(shared.calls[0].prompt, /注册入口只供定位，单列不能执行/);
    assert(!shared.calls[0].prompt.includes(caseFile), 'the verifier must choose the actual case from the authorized source');
    assert.match(shared.calls[1].prompt, /上次预检发现的可补正事项：\nut：[^\n]*注册入口不能单独执行[^\n]*\ntesting：testing 没有用例/);
    assert.match(shared.calls[1].prompt, /本次未运行的其它选择：\ncompile：该操作不在本次核验范围/);
    assert.deepEqual(shared.ran.map(tool => [tool.operation, tool.test_targets]), [['ut', [registration, caseFile]], ['testing', []]]);

    const unselected = 'src/src/ohosTest/ets/test/Unselected.test.ets';
    for (const includeUt of [true, false]) {
      const omission = JSON.stringify({ tools: [...(includeUt ? [{ operation: 'ut' }] : []),
        { operation: 'testing', device_plan: [deviceCase('TC-1')] }] });
      const retried = await verifierRound([initial, omission], false, { ...files, [unselected]: files[caseFile].replace("'group'", "'other_group'") }, { construction: {
        requestedTools: ['ut', 'testing'], verifyOnly: true, testTargets: [registration, caseFile, unselected],
      } });
      assert.deepEqual(retried.ran.map(tool => tool.operation), ['testing'], 'omitting corrected UT targets cannot run the product layer');
      assert.match(retried.calls[2].prompt, /ut：[^\n]*注册入口不能单独执行/);
      assert(retried.calls.every(call => call.label === 'work-unit-verifier'));
    }

    const fixed = await verifierRound([JSON.stringify({ tools: [{ operation: 'ut', test_targets: [caseFile] }] })], false, files,
      { construction: { requestedTools: ['ut'], verifyOnly: true, testTargetsFixed: true, testTargets: [registration] } });
    assert.deepEqual(fixed.ran, []);
    assert.equal(fixed.outcome.status, 'wait');
    assert.equal(fixed.calls.length, 3);
    assert(fixed.calls.every(call => call.label === 'work-unit-verifier'));
    assert.match(fixed.calls[1].prompt, /原用户已限定 UT 目标/);
    assert(!fixed.calls[1].prompt.includes('上次预检发现的可补正事项'));

    room([EXPECTED], root => {
      for (const [file, text] of Object.entries(files)) write(path.join(root, file), text);
      const framework = resolveProbeFrameworkRoot(root);
      const select = (...tests: string[]) => workUnitSelectionProblems(root, { operation: 'ut', test_targets: tests }, framework);
      assert.match(select(registration)[0], /注册入口不能单独执行/);
      assert.deepEqual(select(registration, caseFile), []);
      fs.unlinkSync(path.join(root, 'src/src/ohosTest/module.json5'));
      assert.deepEqual(select(caseFile), [], 'a missing carrier remains a capability gap at execution, not a choice to change modules');
      write(path.join(root, 'framework.config.json'), profile.replace('hmos-app', 'generic'));
      clearFrameworkConfigCache();
      assert.deepEqual(select(registration), [], 'a profile without a probe keeps the existing source-selection behavior');
    });
  },
}, {
  name: '0dad87e7 default UT targets are the tests this author wrote, not the module\'s existing tests',
  async body() {
    const isTest = (file: string) => /\.test\.ets$/.test(file);
    const result = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'ut' }] })], true, { 'src/test/Old.test.ets': 'export default function old() {}' },
      { construction: { requestedTools: ['compile', 'ut'], canTest: isTest }, authorWrites: { 1: { 'src/test/New.test.ets': 'export default function added() {}' } } });
    assert.deepEqual(result.ran.find(tool => tool.operation === 'ut')?.test_targets, ['src/test/New.test.ets']);
    const declared = 'src/test/Declared.test.ets';
    const fromHandback = await verifierRound([JSON.stringify({ test_targets: [declared] }), JSON.stringify({ tools: [{ operation: 'ut' }] })],
      true, { [declared]: 'export default function declared() {}' }, { construction: { requestedTools: ['ut'], canTest: isTest } });
    assert.deepEqual(fromHandback.ran.find(tool => tool.operation === 'ut')?.test_targets, [declared]);
  },
}, {
  name: '0dad87e7 a refused return\'s own writes stay this author\'s change: the verifier reads them through and the default UT targets keep its test',
  async body() {
    // Real run dev3: i4 was refused for its writes and its product edits stayed; i5 changed no source. Both readings still see i4's edits.
    const isTest = (file: string) => /\.test\.ets$/.test(file);
    const written = { 'src/index.ets': 'export const target = "PageB"; // refused round\n', 'src/test/New.test.ets': 'export default function added() {}' };
    const result = await verifierRound(['{}', '{}', JSON.stringify({ tools: [{ operation: 'ut' }] })], true, { 'src/test/Old.test.ets': 'export default function old() {}' },
      { construction: { requestedTools: ['compile', 'ut'], canTest: isTest }, authorWrites: { 1: written },
        authorRefused: { 1: '签发输入或写界发生变化，原交回不能采信。对应责任方核对文件：doc/features/demo-feature/tmp/steps.json。' } });
    assert.deepEqual(result.ran.find(tool => tool.operation === 'ut')?.test_targets, ['src/test/New.test.ets']);
    const listed = JSON.stringify(Object.keys(written).map(file => ({ path: file, how: 'modified' })));
    assert(result.calls.some(call => call.label === 'work-unit-verifier' && call.prompt.includes(listed)),
      result.calls.map(call => call.prompt.slice(0, 400)).join('\n---\n'));
  },
}, {
  name: '0dad87e7 a mixed selection keeps the sole approved test',
  async body() {
    const isTest = (file: string) => /\.test\.ets$/.test(file);
    const result = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'ut', test_targets: ['src/test/Old.test.ets', 'src/test/Named.test.ets'] }] })], true,
      { 'src/test/Old.test.ets': 'export default function old() {}', 'src/test/Named.test.ets': 'export default function named() {}' },
      { construction: { requestedTools: ['compile', 'ut'], canTest: isTest, testTargetsFixed: true, testTargets: ['src/test/Named.test.ets'] },
        authorWrites: { 1: { 'src/test/New.test.ets': 'export default function added() {}' } } });
    assert.deepEqual(result.ran.filter(tool => tool.operation === 'ut').map(tool => tool.test_targets), [['src/test/Named.test.ets']]);
  },
}, {
  name: 'fixed UT bounds preserve the actual choice and let the verifier correct a fully refused choice',
  async body() {
    const first = 'src/test/First.test.ets', second = 'src/test/Second.test.ets', outside = 'src/test/Outside.test.ets';
    const files = Object.fromEntries([first, second, outside].map(file => [file, 'export default function test() {}']));
    const construction: Partial<Parameters<typeof runWorkUnitConstruction>[0]> = { requestedTools: ['ut'], allowedTools: ['ut'], testTargetsFixed: true,
      testTargets: [first, second], allowRepair: false, verifyOnly: true, canTest: () => true };
    const reply = (test_targets?: string[]) => JSON.stringify({ tools: [{ operation: 'ut', test_targets }] });
    const cases = [
      { replies: [reply([first])], expected: [[first]] },
      { replies: [reply([first, outside])], expected: [[first]], refused: true },
      { replies: [reply([outside])], expected: [], refused: true },
      { replies: [reply([outside]), reply([second])], expected: [[second]], refused: true },
      { replies: [reply([])], expected: [] },
      { replies: [reply()], expected: [[first, second]] },
    ];
    for (const { replies, expected, refused } of cases) {
      const round = await verifierRound(replies, false, files, { construction });
      assert.deepEqual(round.ran.map(operation => operation.test_targets), expected);
      if (refused) assert(round.calls.some(call => call.prompt.includes(`不能运行 ${outside}`)));
    }
  },
}, {
  name: 'an author self-check runs the approved subset and receives the rejected file before choosing again',
  async body() {
    const first = 'src/test/First.test.ets', second = 'src/test/Second.test.ets', outside = 'src/test/Outside.test.ets';
    const files = Object.fromEntries([first, second, outside].map(file => [file, 'export default function test() {}']));
    const reply = (...test_targets: string[]) => JSON.stringify({ deliver: false, tools: [{ operation: 'ut', test_targets }] });
    const round = await verifierRound([reply(first, outside), reply(outside), '{"deliver":false}'], true, files, {
      construction: { requestedTools: [], allowedTools: ['ut'], testTargetsFixed: true, testTargets: [first, second], canTest: () => true },
    });
    assert.deepEqual(round.ran.map(operation => operation.test_targets), [[first]]);
    assert.equal(round.calls[1].label, 'work-unit-author');
    assert.equal(round.calls[2].label, 'work-unit-author');
    for (const call of round.calls.slice(1, 3)) assert(call.prompt.includes(`不能运行 ${outside}`));
  },

}, {
  name: 'owner delivery does not default to all UT files when only a different rejected check is corrected',
  async body() {
    const first = 'src/test/First.test.ets', second = 'src/test/Second.test.ets', outside = 'elsewhere/Outside.test.ets';
    const files = Object.fromEntries([first, second, outside].map(file => [file, 'export default function test() {}']));
    const ut = (test_targets: string[]) => ({ operation: 'ut', test_targets });
    const validTesting = { operation: 'testing', device_plan: [deviceCase('TC-1')] };
    const construction: Partial<Parameters<typeof runWorkUnitConstruction>[0]> = { requestedTools: ['ut', 'testing'], testTargets: [first, second],
      canTest: (file: string) => file === first || file === second };
    const choose = (...tools: object[]) => JSON.stringify({ tools });
    for (const denied of [[], [outside]]) {
      for (const reselect of [false, true]) {
        const fixed = reselect ? choose(validTesting, ut([second])) : choose(validTesting);
        const round = await verifierRound(['{"deliver":true}', choose(ut(denied), { operation: 'testing' }), fixed], true, files, { construction });
        assert.equal(round.calls[0].label, 'work-unit-author');
        assert.match(round.calls[2].prompt, /上次预检发现的可补正事项/);
        assert(round.ran.some(tool => tool.operation === 'testing'));
        assert.deepEqual(round.ran.filter(tool => tool.operation === 'ut').map(tool => tool.test_targets), reselect ? [[second]] : [],
          `correcting testing after UT ${JSON.stringify(denied)} cannot silently select UT defaults`);
      }
    }
    const omitted = await verifierRound(['{"deliver":true}', choose(validTesting)], true, files, { construction });
    assert.deepEqual(omitted.ran.filter(tool => tool.operation === 'ut').map(tool => tool.test_targets), [[first, second]]);
  },
}, {
  name: 'named UT facts retain earlier signed execution when a later test adds an input without changing the product',
  async body() {
    const first = 'src/records/first.test.ts', second = 'src/records/second.test.ts';
    const source = 'src/records/index.ts', plan = 'doc/features/_adhoc/testing/staging/named-plan.md';
    const check = (file: string) => ({ operation: 'ut', test_targets: [file] });
    const replies = [{ tools: [check(first)] }, { tools: [{ operation: 'testing', test_plan: plan }, check(second)] }].map(reply => JSON.stringify(reply));
    const executions = new Map<string, { candidate: string; id: string }>();
    const round = await verifierRound(replies, false, {
      'framework.config.json': JSON.stringify({ schema_version: '1.0', project_name: 'Records', project_profile: { name: 'generic' },
        architecture: oneLayer() }),
      [source]: 'export const record = 1;', [first]: 'export const test = 1;', [second]: 'export const test = 2;',
      [plan]: renderRequestDevicePlan([deviceCase('TC-1')]),
    }, {
      construction: { requestedTools: ['ut'], allowedTools: ['ut', 'testing'], verifyOnly: true, canTest: file => [first, second].includes(file) },
      promises: { items: [EXPECTED], sourceText: `运行 \`${first}\` 和 \`${second}\`，核对记录。` },
      toolResult(unit, tool, id, candidate) {
        if (tool.operation === 'testing') {
          counterpart(unit, id, 'testing', { id: 'TC-1', steps: [] }, true, [source], undefined,
            { plan, selection: tool, checks: () => [] });
          return unit.tools.get(id);
        }
        const file = tool.test_targets![0];
        executions.set(file, { candidate, id });
        counterpart(unit, id, 'ut', { executed: true, testResult: { total: 1, passed: 1 } }, true, [source, file], undefined,
          { tests: [file], selection: tool, checks: original => [{ id: 'request_ut_native', status: 'PASS', affected_files: [original],
            structured: { request_ut_sources: [{ file, cases: ['loads record'] }] } }] });
        return unit.tools.get(id);
      },
      after(root, unit) {
        const events = loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
        for (const { id, candidate } of executions.values()) {
          assert.equal(events.find(event => event.type === 'harness_start' && event.invoke_id === id)?.candidate_sha256, candidate);
        }
        const current = () => readCurrentWorkUnitTools(root, unit.feature, unit.runId, events, captureWorkUnitCandidate(root, unit.feature, unit.runId));
        assert(current().some(tool => tool.invoke_id === executions.get(first)?.id), 'the formal reader accepts A after the separate plan is added');
        for (const file of [first, source]) {
          const original = fs.readFileSync(path.join(root, file));
          write(path.join(root, file), 'export const updated = 9;');
          assert(!current().some(tool => tool.invoke_id === executions.get(first)?.id), `changing ${file} must invalidate A`);
          fs.writeFileSync(path.join(root, file), original);
        }
      },
    });
    assert.deepEqual([...executions.keys()], [first, second]);
    assert.notEqual(executions.get(first)?.candidate, executions.get(second)?.candidate, 'the newly selected plan expands the signed candidate');
    const final = round.calls.filter(call => call.prompt.includes('本候选的真实工具原件')).at(-1);
    const ran = final?.prompt.split('\n').find(line => line.startsWith('同候选已实跑：')) ?? '';
    assert(ran.includes(first) && ran.includes(second), ran);
    assert.match(final?.prompt ?? '', /同候选未确认实跑：无。/);
  },
}, {
  name: 'named UT execution facts count real assertions including failures and exclude errors, empty results and old candidates',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'named-ut', 'root-1');
      const source = 'src/records/index.ts';
      write(path.join(root, source), 'export const ready = true;\n');
      const rows = [
        { name: 'passed', passed: 1, failure: 0, error: 0 },
        { name: 'failed', passed: 0, failure: 1, error: 0 },
        { name: 'error', passed: 1, failure: 0, error: 1 },
        { name: 'empty', passed: 0, failure: 0, error: 0 },
        { name: 'older', passed: 1, failure: 0, error: 0 },
      ].map(row => ({ ...row, file: `src/records/${row.name}.test.ts`, total: row.passed + row.failure + row.error }));
      for (const { file } of rows) write(path.join(root, file), 'export const check = true;\n');
      const candidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
      for (const { name, file, passed, failure, error, total } of rows) {
        const native_summary = { total, passed, failure, error };
        const successful = failure + error === 0;
        counterpart(unit, name, 'ut', { executed: true, testResult: { total, passed, native_summary } }, successful,
          [source, file], undefined, { tests: [file], checks: original => [{
            id: 'request_ut_native', status: successful ? 'PASS' : 'FAIL', affected_files: [original],
            structured: { request_ut_native_summary: native_summary,
              ...(successful ? { request_ut_sources: [{ file, cases: ['loads record'] }] } : {}) },
          }] });
      }
      const events = loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')).map(event =>
        event.invoke_id === 'older' ? { ...event, candidate_sha256: 'previous-candidate' } : event);
      const current = readCurrentWorkUnitTools(root, unit.feature, unit.runId, events, candidate);
      const observed = workUnitUtExecutedFiles(root, events, current);
      assert.deepEqual([...observed.keys()], rows.slice(0, 2).map(row => row.file));
      for (const ref of observed.values()) assert(ref.endsWith('/actual.json'));
    });
  },
}, {
  name: 'pause detail reads the same numbered author limitation without earlier feedback and keeps its original',
  async body() {
    const item: WorkUnitExpectation = { source_ref: 'doc/requirement.md', initial_state: '记录已加载',
      action: '读取结果标记', expected_result: '标记为真', close_condition: '标记和结果可复核' };
    const note = { expectation: 0, attempted: '检查原有受管操作', reason: '缺少可用的本地资源转换能力' };
    const evidence = JSON.stringify({ results: [{ expectation: 0, status: 'counterexample',
      actual: '结果标记仍为假', evidence: ['src/index.ets#L1'] }] });
    const opts = { construction: { requestedTools: [], authorityBasis: 'fixture-authority' },
      promises: { items: [item], sourceText: '记录的结果标记必须为真。' } };
    const run = (reply: object, firstAuthorMaterial?: (material: object) => object) =>
      verifierRound([JSON.stringify(reply), evidence], true, { 'src/index.ets': 'export const ready = false;\n' },
        { ...opts, firstAuthorMaterial });
    const emptyFeedback = (material: object) => ({ ...material, feedback: [] });
    const missing = await run({ cannot_continue: [note] }, emptyFeedback);
    const replaced = await run({ cannot_continue: [note] }, material => ({ ...emptyFeedback(material), authority_basis: 'older-grant' }));
    const control = await run({}, emptyFeedback);
    const latest = { ...note, reason: '另一种受管转换也不可用' };
    const repeated = await verifierRound([JSON.stringify({ cannot_continue: [note] }), evidence,
      JSON.stringify({ cannot_continue: [latest] })], true, { 'src/index.ets': 'export const ready = false;\n' }, opts);
    for (const result of [missing, replaced, control, repeated]) {
      assert.equal(result.outcome.status, 'wait');
      assert.equal(result.outcome.noProgress, true);
      assert.deepEqual(result.calls.map(({ label }) => label), control.calls.map(({ label }) => label));
    }
    assert.deepEqual(missing.calls[1].material && (missing.calls[1].material as { author_unavailable?: unknown }).author_unavailable, [note]);
    assert(missing.outcome.detail.includes(note.reason), missing.outcome.detail);
    assert.match(missing.outcome.detail, /作者报告独立预期 0 受阻：[^\n]+原件 [^\n]+work-unit-author-i1\/design-result\.json/u);
    assert(!replaced.outcome.detail.includes(note.reason), replaced.outcome.detail);
    assert(!control.outcome.detail.includes(note.reason), control.outcome.detail);
    assert(!repeated.outcome.detail.includes(note.reason), repeated.outcome.detail);
    assert.match(repeated.outcome.detail, /另一种受管转换也不可用。原件 [^\n]+work-unit-author-i3\/design-result\.json/u);
  },
}, {
  name: 'pause detail drops the author limitation for a satisfied item when another item still blocks delivery',
  async body() {
    const first: WorkUnitExpectation = { source_ref: 'doc/requirement.md', initial_state: '记录已加载',
      action: '读取第一标记', expected_result: '第一标记为真', close_condition: '第一标记值可复核' };
    const second = { ...first, action: '读取第二标记', expected_result: '第二标记为真' };
    const note = { expectation: 0, attempted: '检查可用操作', reason: '第一标记的转换暂不可用' };
    const verdict = { results: [
      { expectation: 0, status: 'satisfied', actual: '第一标记为真', evidence: ['src/index.ets#L1'] },
      { expectation: 1, status: 'counterexample', actual: '第二标记仍为假', evidence: ['src/index.ets#L2'] },
    ] };
    const round = await verifierRound([JSON.stringify({ cannot_continue: [note] }), JSON.stringify(verdict)], true,
      { 'src/index.ets': 'export const first = true;\nexport const second = false;\n' },
      { construction: { requestedTools: [], authorityBasis: 'fixture-authority' },
        promises: { items: [first, second], sourceText: '分别核对两个结果标记为真。' } });
    assert.equal(round.outcome.noProgress, true);
    assert.match(round.outcome.detail, /第二标记仍为假/u);
    assert(!round.outcome.detail.includes(note.reason), round.outcome.detail);
  },
}, {
  name: '0dad87e7 an author authorization note naming no promise does not stop completion and reaches the delivery report and the home page; one naming the last promise waits with it',
  async body() {
    const note = { responsibility: 'authorization', attempted: '想把返回页登记进共享路由表', reason: '共享路由表不在本单授权内' };
    const satisfied = JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: '完成后到 PageB', evidence: ['src/index.ets#PageB'] }],
      review: { coverage: { read: ['src/index.ets'], unread: [] }, defects: [], suggestions: [] } });
    let report = '', home = '';
    const done = await verifierRound([JSON.stringify({ cannot_continue: [note] }), satisfied], true, {}, { construction: { requestedTools: [] },
      authorWrites: { 1: { 'src/index.ets': 'export const target = "PageB";\n' } },
      after: (root, unit) => {
        writeInitialDesignGoalReport(root, unit.dir, { feature: unit.feature, status: 'COMPLETED' });
        report = fs.readFileSync(path.join(unit.dir, 'goal-report.md'), 'utf8');
        home = fs.readFileSync(requirementHomePath(root, unit.feature), 'utf8');
      } });
    assert.equal(done.outcome.status, 'complete', done.outcome.detail);
    assert(report.includes(`作者授权说明：${note.attempted}；${note.reason}`), report);
    assert(home.includes(`${note.attempted}；${note.reason}`), home);

    const confirmed = JSON.stringify({ results: JSON.parse(COUNTER).results.map((row: object) => ({ ...row, author_action: false })) });
    const blocked = await verifierRound([JSON.stringify({ cannot_continue: [{ ...note, expectation: 0 }] }), confirmed], true, {},
      { construction: { requestedTools: [] } });
    assert.equal(blocked.outcome.status, 'wait');
    assert(blocked.outcome.detail.includes(`${note.attempted}；${note.reason}`), blocked.outcome.detail);
    assert(blocked.calls[1].prompt.includes(note.reason), 'the independent role received the applicable authority boundary');
    assert.deepEqual(blocked.calls.map(call => call.label), ['work-unit-author', 'work-unit-verifier'], 'everything else is done, so no further author round');
  },
}, {
  name: '0dad87e7 fixing one read-through defect while another appears, all else unchanged, keeps one open claim and stops after two such rounds',
  async body() {
    const defect = (n: number): QualityDefect => ({ ...DEFECT, location: `src/index.ets:${n} 导出目标页`, close_condition: `第 ${n} 处不再导出 PageA` });
    const judged = (review: object) => JSON.stringify({ ...JSON.parse(COUNTER), review: { coverage: { read: ['src/index.ets'], unread: [] }, suggestions: [], ...review } });
    const round = await verifierRound(['{}', PICK, judged({ defects: [defect(1)] }), '{}', PICK, judged({ closed: [0], defects: [defect(2)] }),
      '{}', PICK, judged({ closed: [0], defects: [defect(3)] })], true, {}, { construction: { requestedTools: ['compile'] },
      authorWrites: { 2: { 'src/index.ets': 'export const target = "PageA"; // 2\n' }, 3: { 'src/index.ets': 'export const target = "PageA"; // 3\n' } } });
    const authors = round.calls.filter(call => call.label === 'work-unit-author');
    assert.deepEqual(authors.slice(1).map(call => (call.material as { quality_feedback?: QualityDefect[] }).quality_feedback?.map(item => item.close_condition)),
      [[defect(1).close_condition], [defect(2).close_condition]], 'the open set is the latest full account, not an accumulation');
    assert.equal(round.calls.length, 9, round.calls.map(call => call.label).join(','));
    assert.equal(round.outcome.status, 'wait');
    assert(round.outcome.noProgress, round.outcome.detail);
  },
}, {
  name: '0dad87e7 a reply without a read-through keeps the open set; an incomplete account keeps the previous set less its closures and still takes new claims',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const trace = counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB');
      const green = proven(EXPECTED, [fact(trace)]);
      const second: QualityDefect = { ...DEFECT, location: 'src/index.ets:2 返回目标', close_condition: '返回目标取 PageB' };
      const third: QualityDefect = { ...DEFECT, location: 'src/index.ets:3 另一处', close_condition: '另一处取 PageB' };
      const open = () => readWorkUnitCompletion(root, unit.feature)!.qualityDefects!.map(item => item.close_condition);
      verified(unit, 'first-read', [green], ['testing'], { review: { coverage: { read: ['src/index.ets'], unread: [] }, defects: [DEFECT, second] } });
      assert.deepEqual(open(), [DEFECT.close_condition, second.close_condition]);
      verified(unit, 'no-read-through', [green], ['testing']);
      assert.deepEqual(open(), [DEFECT.close_condition, second.close_condition], 'a reply without a read-through does not clear open defects');
      verified(unit, 'incomplete', [green], ['testing'], { openDefects: [DEFECT, second],
        review: { coverage: { read: ['src/index.ets'], unread: [] }, closed: [0], defects: [] } });
      assert.deepEqual(open(), [second.close_condition], 'closures are recorded; unaccounted claims stay open');
      verified(unit, 'incomplete-with-new', [green], ['testing'], { openDefects: [second],
        review: { coverage: { read: ['src/index.ets'], unread: [] }, defects: [] } });
      assert.deepEqual(open(), [second.close_condition]);
      verified(unit, 'short-account', [green], ['testing'], { openDefects: [DEFECT, second],
        review: { coverage: { read: ['src/index.ets'], unread: [] }, defects: [third] } });
      assert.deepEqual(open(), [second.close_condition, third.close_condition], 'an account that leaves offered claims out keeps them and still takes new ones');
    });
  },
}, {
  name: '0dad87e7 claims reported without a read-through are kept even when nothing was open before, and they retire nothing',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const trace = counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB');
      const green = proven(EXPECTED, [fact(trace)]);
      const second: QualityDefect = { ...DEFECT, location: 'src/index.ets:2 返回目标', close_condition: '返回目标取 PageB' };
      const open = () => readWorkUnitCompletion(root, unit.feature)!.qualityDefects!.map(item => item.close_condition);
      verified(unit, 'first-no-coverage', [green], ['testing'], { review: { defects: [DEFECT] } });
      assert.deepEqual(open(), [DEFECT.close_condition], 'a first reply without coverage still opens its claim');
      verified(unit, 'next-no-coverage', [green], ['testing'], { openDefects: [DEFECT], review: { defects: [second] } });
      assert.deepEqual(open(), [DEFECT.close_condition, second.close_condition], 'without coverage the old claim stays and the new one joins');
    });
  },
}, {
  name: '0dad87e7 an offered defect stays open until the verifier closes its index; the identical claim listed again stays one claim and nothing accumulates',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const green = proven(EXPECTED, [fact(counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB'))]);
      const claim = (n: number): QualityDefect => ({ ...DEFECT, location: `src/index.ets:${n} 目标 ${n}`, close_condition: `第 ${n} 处取 PageB` });
      const [a, b, c, d, e] = [1, 2, 3, 4, 5].map(claim);
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const open = () => read().qualityDefects!.map(item => item.close_condition);
      const covered = { coverage: { read: ['src/index.ets'], unread: [] } };
      verified(unit, 'first', [green], ['testing'], { review: { ...covered, defects: [a, b] } });
      verified(unit, 'close-a-new-c', [green], ['testing'], { openDefects: [a, b], review: { ...covered, closed: [0], defects: [c] } });
      assert.deepEqual(open(), [b.close_condition, c.close_condition], 'B was never closed, so it stays beside the new C');
      verified(unit, 'close-c', [green], ['testing'], { openDefects: [b, c], review: { ...covered, closed: [1] } });
      assert.deepEqual(open(), [b.close_condition]);
      assert.equal(read().completionEligible, false, 'closing C leaves B open, so the run cannot complete');
      verified(unit, 'repeated', [green], ['testing'], { openDefects: [b], review: { ...covered, defects: [b] } });
      assert.deepEqual(open(), [b.close_condition], 'the identical claim listed again is still one claim');
      verified(unit, 'three-open', [green], ['testing'], { openDefects: [b], review: { ...covered, open: [0], defects: [d, e] } });
      for (const round of ['relisted-1', 'relisted-2']) verified(unit, round, [green], ['testing'], { openDefects: [b, d, e], review: { ...covered,
        open: [0], defects: [d, e] } });
      assert.deepEqual(open(), [b.close_condition, d.close_condition, e.close_condition], 'three open claims stay three');
      verified(unit, 'all-closed', [green], ['testing'], { openDefects: [b, d, e], review: { ...covered, closed: [0, 1, 2] } });
      assert.deepEqual(open(), []);
      assert.equal(read().completionEligible, true, read().reasons.join('\n'));
    });
  },
}, {
  name: '0dad87e7 an incomplete account goes back once to the verifier with the unaccounted indices; the author then gets every unclosed claim',
  async body() {
    const claim = (n: number): QualityDefect => ({ ...DEFECT, location: `src/index.ets:${n} 目标 ${n}`, close_condition: `第 ${n} 处取 PageB` });
    const [a, b, c] = [1, 2, 3].map(claim);
    const judged = (review: object) => JSON.stringify({ ...JSON.parse(COUNTER), review: { coverage: { read: ['src/index.ets'], unread: [] }, suggestions: [], ...review } });
    const round = await verifierRound(['{}', PICK, judged({ defects: [a, b] }), '{}', PICK, judged({ closed: [0], defects: [c] }),
      judged({ closed: [0], defects: [c] })], true, {}, { construction: { requestedTools: ['compile'] },
      authorWrites: { 2: { 'src/index.ets': 'export const target = "PageA"; // 2\n' } } });
    assert.equal(round.calls[6].label, 'work-unit-verifier');
    assert.match(round.calls[6].prompt, /没有交代完开放缺陷序号 \[1\]/);
    assert.equal(round.calls[6].session, round.calls[5].session, 'the account goes back to the same verifier session');
    const third = round.calls[7];
    assert.equal(third.label, 'work-unit-author');
    assert.deepEqual((third.material as { quality_feedback?: QualityDefect[] }).quality_feedback?.map(item => item.close_condition),
      [b.close_condition, c.close_condition], 'B stays open after an account that never closed it');
  },
}, {
  name: '0dad87e7 a dispute the verifier keeps open without new facts is not sent back and stays in the report; new facts send it back once',
  async body() {
    const judged = (review: object) => JSON.stringify({ results: [{ expectation: 0, status: 'missing_evidence', actual: '设备未执行', evidence: [] }],
      review: { coverage: { read: ['src/index.ets'], unread: [] }, suggestions: [], ...review } });
    const dispute = JSON.stringify({ cannot_continue: [{ defect: 0, reason: 'PageA 是用户原话要求的目标页', evidence: ['doc/requirement.md#failure'] }] });
    const upheld = await verifierRound(['{}', PICK, judged({ defects: [DEFECT] }), dispute, PICK, judged({ open: [0] })], true, {},
      { construction: { requestedTools: ['compile'] } });
    const authors = upheld.calls.filter(call => call.label === 'work-unit-author');
    assert(authors.slice(2).every(call => !(call.material as { quality_feedback?: QualityDefect[] }).quality_feedback?.length),
      'the held defect stays visible in the result without dispatching the same repair');
    assert.match(upheld.calls[4].prompt, /只把序号写进 review\.open/);
    assert.deepEqual((upheld.calls[4].material as { disputed?: number[] }).disputed, [0]);
    assert(upheld.calls.slice(6).every(call => call.label === 'work-unit-author'),
      'the owner decides what to do about unrelated evidence gaps');
    assert.equal(upheld.outcome.status, 'wait');
    assert(upheld.outcome.detail.includes(DEFECT.close_condition) && upheld.outcome.detail.includes('不再交回作者'), upheld.outcome.detail);

    const answered = await verifierRound(['{}', PICK, judged({ defects: [DEFECT] }), dispute, PICK,
      judged({ open: [{ defect: 0, facts: '原话写的是 PageB，不是 PageA' }] })], true, {}, { construction: { requestedTools: ['compile'] } });
    const again = answered.calls[6];
    assert.equal(again.label, 'work-unit-author');
    assert.deepEqual((again.material as { quality_feedback?: QualityDefect[] }).quality_feedback?.map(item => item.reply), ['原话写的是 PageB，不是 PageA']);
    assert.match(again.prompt, /独立方回应你的不同意：原话写的是 PageB/);
  },
}, {
  name: '0dad87e7 a different error sharing an open claim\'s location or close condition is a new claim, so closing the old one cannot pass the unit',
  body() {
    const other = (overrides: Partial<Record<'location' | 'counterexample' | 'close_condition', string>>): QualityDefect => ({ ...DEFECT, ...overrides });
    const covered = { coverage: { read: ['src/index.ets'], unread: [] } };
    // 1. Same location, different behavior and close condition, reported while A is still open.
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const green = proven(EXPECTED, [fact(counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB'))]);
      const b = other({ counterexample: '空列表时目标取 undefined，完成后白屏', close_condition: '空列表时目标仍取 PageB' });
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      verified(unit, 'a', [green], ['testing'], { review: { ...covered, defects: [DEFECT] } });
      verified(unit, 'a-open-b-new', [green], ['testing'], { openDefects: [DEFECT], review: { ...covered, open: [0], defects: [b] } });
      assert.deepEqual(read().qualityDefects, [DEFECT, b], 'B is kept beside A, not folded into it');
      verified(unit, 'a-closed', [green], ['testing'], { openDefects: [DEFECT, b], review: { ...covered, closed: [0], open: [1] } });
      assert.deepEqual(read().qualityDefects, [b]);
      assert.equal(read().completionEligible, false, 'closing A leaves B open');
    });
    // 2. Same location and close condition text, different behavior, reported in the review that closes A.
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const green = proven(EXPECTED, [fact(counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB'))]);
      const b = other({ counterexample: '重复点击完成时目标取上一次的 PageA，落到错误页' });
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      verified(unit, 'a', [green], ['testing'], { review: { ...covered, defects: [DEFECT] } });
      verified(unit, 'a-closed-b-new', [green], ['testing'], { openDefects: [DEFECT], review: { ...covered, closed: [0], defects: [b] } });
      assert.deepEqual(read().qualityDefects, [b], 'B is not dropped as a restatement of the A just closed');
      assert.equal(read().completionEligible, false, read().reasons.join('\n'));
    });
    // 3. Same close condition text at another location, while A was not accounted for.
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const green = proven(EXPECTED, [fact(counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB'))]);
      const b = other({ location: 'src/other.ets:3 失败完成分支' });
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      verified(unit, 'a', [green], ['testing'], { review: { ...covered, defects: [DEFECT] } });
      verified(unit, 'b-new', [green], ['testing'], { openDefects: [DEFECT], review: { ...covered, defects: [b] } });
      assert.deepEqual(read().qualityDefects, [DEFECT, b], 'A stays unaccounted and open, B joins');
    });
  },
}, {
  name: '0dad87e7 a new claim at a closed claim\'s location reaches the author, and a dispute maps to the claim it names among look-alikes',
  async body() {
    const twin: QualityDefect = { ...DEFECT, counterexample: '重复点击完成时目标取上一次的 PageA，落到错误页' };
    const judged = (review: object) => JSON.stringify({ ...JSON.parse(COUNTER), review: { coverage: { read: ['src/index.ets'], unread: [] }, suggestions: [], ...review } });
    const closing = await verifierRound(['{}', PICK, judged({ defects: [DEFECT] }), '{}', PICK, judged({ closed: [0], defects: [twin] })], true, {},
      { construction: { requestedTools: ['compile'] }, authorWrites: { 2: { 'src/index.ets': 'export const target = "PageA"; // 2\n' } } });
    const next = closing.calls[6];
    assert.equal(next.label, 'work-unit-author', closing.calls.map(call => call.label).join(','));
    assert.deepEqual((next.material as { quality_feedback?: QualityDefect[] }).quality_feedback?.map(item => item.counterexample), [twin.counterexample]);

    const dispute = JSON.stringify({ cannot_continue: [{ defect: 1, reason: '重复点击已被按钮禁用挡住', evidence: ['src/index.ets#disabled'] }] });
    const disputed = await verifierRound(['{}', PICK, judged({ defects: [DEFECT, twin] }), dispute, PICK, judged({ open: [0, 1] })], true, {},
      { construction: { requestedTools: ['compile'] } });
    assert.deepEqual((disputed.calls[4].material as { disputed?: number[] }).disputed, [1], 'the dispute stays on the claim the author named');
    assert.match(disputed.calls[4].prompt, /"defect":1,"reason":"重复点击已被按钮禁用挡住"/);
  },
}];

const SOURCE = '点确认后展开详情，且保留当前筛选。';
const AS_WRITTEN: WorkUnitExpectation = { source_ref: 'doc/requirement.md', initial_state: '列表已筛选',
  action: '点确认', expected_result: '展开详情', close_condition: '点确认后看见详情', source_requirements: ['点确认后展开详情'] };
const CORRECTED: WorkUnitExpectation = { ...AS_WRITTEN, expected_result: '展开详情，保留当前筛选', close_condition: '点确认后看见详情及筛选仍生效',
  source_requirements: ['点确认后展开详情', '保留当前筛选'] };
const SOURCE_KEPT = '保留当前筛选';
const GAP = { kind: 'missing_evidence' as const, location: '确认后的筛选', consequence: 'correctness' as const, source_ref: 'doc/requirement.md', source_anchor: SOURCE_KEPT,
  problem: '尚未取得确认后筛选是否仍应用的观察', evidence: [], close_condition: '确认后检查此前筛选仍应用' };
const CORRECTION = { ...CORRECTED, expectation: 0, source_anchor: SOURCE, reason: '首版只观察详情，遗漏用户明确要求保留的筛选。' };

const correctionCases = [{
  name: 'an independent source reread can correct its own counterexample on the unchanged candidate',
  body() {
    const requirement = '交付时读取有效导出的状态，唯一有效值须为 ready。注释里的旧示例不参与判断。';
    const expected: WorkUnitExpectation = {
      source_ref: 'doc/requirement.md', initial_state: '候选含 src/index.ets', action: requirement,
      expected_result: '有效状态为 ready', close_condition: '读取状态的有效导出原文',
      source_requirements: ['唯一有效值须为 ready。', '注释里的旧示例不参与判断。'],
    };
    const reason = '先前 #L1 是档案注释。#L2 才是有效导出，其值为 ready。';
    const old = { ...proven(expected, ['src/index.ets#L1']), status: 'counterexample' as const, actual: '第一行写着 draft' };
    const second = (evidence: string[], newFact: string | undefined = reason) => ({
      ...proven(expected, evidence), new_fact: newFact,
    });
    type Variant = { name: string; prior?: string[]; refs?: string[]; newFact?: string; rebuild?: boolean;
      otherSession?: boolean; wrongBasis?: boolean; provisional?: boolean; fixed?: boolean; passes?: boolean };
    const variants: Variant[] = [
      { name: 'new fact from the same source', passes: true },
      { name: 'verified native rebuild of the same session', rebuild: true, passes: true },
      { name: 'an actual repair keeps its normal first-verification path', fixed: true, newFact: '', passes: true },
      { name: 'no explanation', newFact: '' },
      { name: 'only explanation', refs: [] },
      { name: 'changed only the verdict label', refs: ['src/index.ets#L1'] },
      { name: 'different spelling for the same line', refs: ['src/index.ets#L1-L1'] },
      { name: 'same content at a different line', refs: ['src/index.ets#L4'] },
      { name: 'a narrower part of an earlier range', prior: ['src/index.ets#L1-L2'] },
      { name: 'a new quote from the same recorded line', prior: ['src/index.ets#L1 ' + "`" + 'archive' + "`"],
        refs: ['src/index.ets#L1 ' + "`" + 'draft' + "`"] },
      { name: 'dropped one of two earlier references', prior: ['src/index.ets#L1', 'src/index.ets#L2'] },
      { name: 'irrelevant source file', refs: ['src/other.ets#L1'] },
      { name: 'request wording is not a candidate observation', refs: ['doc/requirement.md#L1'] },
      { name: 'wrong issued criterion', wrongBasis: true },
      { name: 'original counterexample was only a pending selection', provisional: true },
      { name: 'unbound new independent session', otherSession: true },
    ];
    for (const variant of variants) room([expected], root => {
      const file = path.join(root, 'src/index.ets');
      const ready = '// archive: draft\nexport const state = "ready";\n\n// archive: draft\n';
      write(file, variant.fixed ? ready.replace('state = "ready"', 'state = "draft"') : ready);
      write(path.join(root, 'src/other.ets'), 'export const illustrativeState = "ready";\n');
      const unit = run(root, 'demo-feature', 'root-1');
      const candidate = () => captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const before = candidate();
      const previous = variant.prior ?? (variant.fixed ? ['src/index.ets#L2'] : old.evidence);
      verified(unit, 'source-old', [{ ...old, evidence: previous }], [], { session: 'independent-source',
        ...(variant.provisional ? { selection: true, selectedTools: { operation: 'compile' } } : {}) });
      const original = path.join(unit.dir, 'phases/work-unit-verifier/source-old/construction-output.txt');
      const oldReply = fs.readFileSync(original, 'utf8');
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(read().workUnitResults[0].status, 'counterexample', variant.name);

      if (variant.fixed) write(file, ready);
      assert.equal(candidate() === before, !variant.fixed, variant.name);
      const issued = variant.wrongBasis ? { ...expected, close_condition: '只读取另一种条件' } : expected;
      const requested = variant.refs ?? ['src/index.ets#L2'];
      verified(unit, 'source-new', [{ ...second(requested, variant.newFact), expectation: issued }], [], {
        session: variant.rebuild || variant.otherSession ? 'independent-new' : 'independent-source',
        ...(variant.rebuild ? { rebuiltFrom: 'independent-source', rebuildReason: DSH_CONTEXT_WINDOW_REBUILD_REASON } : {}),
        ...(variant.wrongBasis ? { expected: [issued] } : {}),
      });
      const result = read().workUnitResults[0];
      assert.equal(result.status, variant.passes ? 'satisfied' : 'counterexample', variant.name);
      if (variant.passes) {
        assert(requested.every(ref => result.evidence.includes(ref)), variant.name);
        if (!variant.fixed) assert(result.actual.includes(reason), variant.name);
      } else assert(previous.every(ref => result.evidence.includes(ref)), variant.name);
      assert.equal(fs.readFileSync(original, 'utf8'), oldReply, variant.name);
    }, [], requirement);
  },
}, {
  name: 'source reread compares the lines read through equivalent locators and shared context',
  body() {
    const expected: WorkUnitExpectation = {
      source_ref: 'doc/requirement.md', initial_state: '已有静态配置', action: '读取有效状态',
      expected_result: '有效状态是 ready', close_condition: '引有效声明，不把注释当成声明',
    };
    const l1 = 'src/index.ets#L1';
    const l2 = 'src/index.ets#L2';
    const sample = '// archive: draft\nexport const state = "ready";\n';
    const cases = [
      { name: 'shared old context', original: l1, revised: 'src/index.ets#L1-L2', satisfied: true },
      { name: 'unique line by bare quote', original: l1, revised: 'src/index.ets#export const state = "ready";', satisfied: true },
      { name: 'old line by bare quote and shared context', original: 'src/index.ets#“archive”', revised: 'src/index.ets#L1-L2', satisfied: true },
      { name: 'same line by located quote', original: l1 + ' ' + "`" + 'archive' + "`", revised: l1 + ' ' + "`" + 'draft' + "`", satisfied: false },
      { name: 'same line by bare quote', original: l1 + ' ' + "`" + 'archive' + "`", revised: 'src/index.ets#“draft”', satisfied: false },
      { name: 'new line mentions old word', original: l1 + ' ' + "`" + 'draft' + "`", revised: l2,
        source: sample.replace('ready";', 'ready"; // formerly draft'), satisfied: true },
      { name: 'bare quotation has ambiguous locations', original: l1, revised: 'src/index.ets#“ready”', source: sample + '// ready\n', satisfied: false },
    ];
    const values: Array<{ name: string; satisfied: boolean }> = [];
    for (const { name, original, revised, source } of cases) room([expected], root => {
      write(path.join(root, 'src/index.ets'), source ?? sample);
      const unit = run(root, 'demo-feature', 'root-1');
      const session = 'independent-source';
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0];
      verified(unit, 'prior', [{ ...proven(expected, [original]), status: 'counterexample' }], [], { session });
      assert.equal(read().status, 'counterexample', name);
      const correction = { ...proven(expected, [revised]), new_fact: '旧引用是注释，需按有效声明判断。' };
      verified(unit, 'new', [correction], [], { session });
      values.push({ name, satisfied: read().status === 'satisfied' });
    });
    assert.deepEqual(values, cases.map(({ name, satisfied }) => ({ name, satisfied })));
  },
}, {
  name: 'source reread compares existing static JSON pointer scalars using their original values',
  body() {
    const expected: WorkUnitExpectation = {
      source_ref: 'doc/requirement.md', initial_state: '已有静态配置', action: '读取生效的配置项',
      expected_result: '生效项已开启', close_condition: '引生效配置中的有效布尔值',
    };
    const facts = [
      { name: 'different boolean', before: ['example/enabled'], after: 'active/enabled', status: 'satisfied' },
      { name: 'boolean and number remain distinct', before: ['example/count'], after: 'example/enabled', status: 'satisfied' },
      { name: 'same scalar elsewhere', before: ['example/enabled'], after: 'copy/enabled', status: 'counterexample' },
      { name: 'previously read parent', before: ['active'], after: 'active/enabled', status: 'counterexample' },
    ];
    const reported: string[] = [];
    for (const test of facts) room([expected], root => {
      const file = 'src/settings.json';
      write(path.join(root, file), JSON.stringify({ example: { enabled: false, count: 0 }, active: { enabled: true }, copy: { enabled: false } }));
      const unit = run(root, 'demo-feature', 'root-1');
      const session = 'independent-source';
      const observe = (locator: string) => fact(file, '/' + locator);
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0];
      verified(unit, 'prior', [{ ...proven(expected, test.before.map(observe)), status: 'counterexample' }], [], { session });
      assert.equal(read().status, 'counterexample', test.name);
      const correction = { ...proven(expected, [observe(test.after)]), new_fact: '复核此前的取值依据与实际配置项。' };
      verified(unit, 'new', [correction], [], { session });
      reported.push(read().status);
    });
    assert.deepEqual(reported, facts.map(({ status }) => status));
  },
}, {
  name: 'narrowing an open source counterexample does not make its earlier evidence new',
  body() {
    const expected: WorkUnitExpectation = {
      source_ref: 'doc/requirement.md', initial_state: '已有静态配置', action: '读取有效状态',
      expected_result: '有效状态为 ready', close_condition: '按有效状态的声明判断',
    };
    room([expected], root => {
      write(path.join(root, 'src/index.ets'), '// archive: draft\n// sample: ready\nexport const state = "ready";\n');
      const unit = run(root, 'demo-feature', 'root-1');
      const session = 'independent-source';
      const source = (line: number) => 'src/index.ets#L' + line;
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0];
      const contra = (lines: number[]) => ({ ...proven(expected, lines.map(source)), status: 'counterexample' as const });
      verified(unit, 'prior', [contra([1, 2])], [], { session });
      verified(unit, 'narrower', [contra([1])], [], { session });
      assert.equal(read().status, 'counterexample');
      assert(read().evidence.includes(source(1)) && !read().evidence.includes(source(2)));
      const claimed = (line: number) => ({ ...proven(expected, [source(line)]), new_fact: '复核哪些源码是有效声明。' });
      verified(unit, 'earlier-line-again', [claimed(2)], [], { session });
      const stale = read().status;
      verified(unit, 'first-use-of-effective-declaration', [claimed(3)], [], { session });
      assert.deepEqual([stale, read().status], ['counterexample', 'satisfied']);
    });
  },
}, {
  name: 'a source reread accepts the independent decision without inferring which line is operative',
  body() {
    const requirement = '直接读取 src/index.ets，唯一有效的状态导出必须是 ready，注释中的示例不参与判断。';
    const expected: WorkUnitExpectation = {
      source_ref: 'doc/requirement.md', initial_state: '候选含 src/index.ets', action: '读取有效导出',
      expected_result: '唯一有效的状态导出必须是 ready', close_condition: '引用有效导出的原文',
      source_requirements: ['唯一有效的状态导出必须是 ready', '注释中的示例不参与判断。'],
    };
    for (const reportsSatisfied of [false, true]) room([expected], root => {
      write(path.join(root, 'src/index.ets'), 'export const state = "draft";\n// example: ready\n');
      const unit = run(root, 'demo-feature', 'root-1');
      const prior = { ...proven(expected, ['src/index.ets#L1']), actual: '有效导出是 draft', status: 'counterexample' as const };
      verified(unit, 'source-old', [prior], [], { session: 'independent-source' });
      assert.equal(readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0].status, 'counterexample');
      const newReply = reportsSatisfied
        ? { ...proven(expected, ['src/index.ets#L2']), new_fact: '第二行是有效配置，第一行已被覆盖。' }
        : { ...prior, evidence: ['src/index.ets#L1', 'src/index.ets#L2'], new_fact: '第二行是示例注释，第一行仍有效。' };
      verified(unit, 'source-new', [newReply], [], { session: 'independent-source' });
      const result = readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0];
      assert.equal(result.status, reportsSatisfied ? 'satisfied' : 'counterexample');
    }, [], requirement);
  },
}, {
  name: 'an early recorded verdict with a refused correction resumes the normal feedback loop',
  async body() {
    const config = JSON.stringify({ schema_version: '1.0', project_name: 'Work unit', project_profile: { name: 'hmos-app' } });
    const selection = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-1')] }] });
    const original = 'doc/features/demo-feature/testing/reports/root-1-work-unit-author-i1-self-1/ui-dump.json#/observation';
    const oldGap = '当前候选缺确认后的状态原件定位';
    const newGap = '当前原件只显示列表，仍缺确认后的状态';
    const row = (status: WorkUnitEvidenceResult['status'], actual: string) => ({
      expectation: 0, status, actual, evidence: status === 'missing_evidence' ? [] : [original],
    });
    const review = { coverage: { read: ['src/index.ets'], unread: [] }, defects: [], suggestions: ['另记可观察的反馈'] };
    const correction = { ...AS_WRITTEN, expectation: 0, source_anchor: '原文中没有此锚点', reason: '试图重定位出处' };
    const rounds = [
      { first: row('missing_evidence', oldGap), next: [JSON.stringify({ results: [row('satisfied', '已找到当前状态原件')], review })] },
      { first: row('missing_evidence', oldGap), next: [JSON.stringify({ results: [row('missing_evidence', newGap)], review })] },
      { first: row('satisfied', '当前行为满足预期'), next: [] },
      { first: row('counterexample', '当前状态与预期不同'), next: ['{}'] },
    ];
    for (const [index, { first, next }] of rounds.entries()) {
      const verdict = JSON.stringify({ corrections: [correction], results: [first], review });
      const result = await verifierRound([selection, '{}', verdict, ...(index < 2 ? [JSON.stringify({ verify: [0] })] : []), ...next], true, { 'framework.config.json': config }, {
        promises: { items: [AS_WRITTEN], sourceText: SOURCE },
        construction: { requestedTools: ['testing'], allowedTools: ['testing'] },
        toolResult(unit, tool, id) {
          counterpart(unit, id, tool.operation, 'Observed the current screen');
          return unit.tools.get(id);
        },
        after(root, unit) {
          const events = loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
          const first = events.filter(event => event.type === 'work_unit_evidence' && event.invoke_id === 'work-unit-verifier-i3');
          assert.equal(first.length, 1);
          const report = workUnitToolDir(root, unit.feature, unit.runId, 'review', 'work-unit-verifier-i3');
          assert.match(fs.readFileSync(path.join(report, 'review.md'), 'utf-8'), /另记可观察的反馈/);
        },
      });
      assert.deepEqual(result.ran.map(tool => tool.operation), ['testing']);
      if (index < 2) {
        assert.equal(result.calls[3].label, 'work-unit-author');
        assert(result.calls[3].prompt.includes(oldGap));
        assert.equal(result.calls[4].label, 'work-unit-verifier');
        assert(result.calls[4].prompt.includes(original.split('#')[0]));
        assert.match(result.calls[5].prompt, /你请求的独立核验已返回/);
        if (index === 1) {
          assert.equal(result.outcome.status, 'wait');
          assert.match(result.outcome.detail, /当前原件只显示列表，仍缺确认后的状态/);
        }
      }
      if (index === 0 || index === 2) assert.equal(result.outcome.status, 'complete', result.outcome.detail);
      if (index === 2) assert.equal(result.calls.length, 3);
      if (index === 3) {
        assert.equal(result.calls[3].label, 'work-unit-author');
        assert.match(result.calls[3].prompt, /当前状态与预期不同/);
      }
    }
  },
}, {
  name: '6766f16d rejected corrections leave numbered judgments on the issued criteria',
  body() {
    const items = [CORRECTED, '查看摘要', '返回列表', '再次打开详情'].map(item =>
      typeof item === 'string' ? { ...CORRECTED, action: item } : item);
    room(items, root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = fact(counterpart(unit, 'observed', 'testing', '观察了详情与原筛选'));
      const corrections = items.map((item, expectation) => ({
        ...item, expectation, source_anchor: '原文不存在的锚点', reason: '补记原句位置',
      }));
      const partial = { ...proven(items[3], [original]), actual: '仅观察到详情展开', source_requirements: ['点确认后展开详情'] };
      verified(unit, 'judged', [
        { ...proven(items[0], [original]), status: 'counterexample', actual: '展开详情时筛选被清除' },
        { expectation: items[1], status: 'missing_evidence', actual: '需要补摘要内容断言', evidence: [], author_action: true },
        { ...proven(items[2], [original]), actual: '原筛选保留并返回列表' },
        partial,
      ], ['testing'], { session: 'independent-source', corrections });
      const results = readWorkUnitCompletion(root, unit.feature)!.workUnitResults;
      assert.deepEqual(results.map(item => item.status), ['counterexample', 'missing_evidence', 'satisfied', 'missing_evidence']);
      assert.deepEqual(results.map(item => item.expectation), items);
      assert(results[0].evidence.includes(original));
      assert.equal(results[1].author_action, true);
      assert(results[2].evidence.includes(original));
      assert.match(results[3].actual, /仍缺现行用户条件：保留当前筛选/);
    }, [], SOURCE);
  },
}, {
  name: '6766f16d a readable after image alone cannot prove a rejected narrower criterion',
  body() {
    room([CORRECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      const original = counterpart(unit, 'observed', 'testing', '详情已展开', true, ['src/index.ets'], undefined, undefined, { 'screenshot.png': png });
      const reference = `${path.posix.dirname(original)}/screenshot.png`;
      const claim = { ...proven(CORRECTED, [reference]), actual: '详情已展开' };
      const weaker = { ...CORRECTION, expected_result: AS_WRITTEN.expected_result, close_condition: AS_WRITTEN.close_condition,
        source_requirements: ['点确认后展开详情'] };
      const attempts = [
        { name: 'fewer-conditions', correction: weaker, missing: '保留当前筛选' },
        { name: 'fewer-conditions-with-bad-anchor', correction: { ...weaker, source_anchor: '原文不存在的锚点' }, missing: '保留当前筛选' },
        { name: 'different-source', correction: { ...CORRECTION, source_ref: 'doc/other.md' } },
        { name: 'unsupported-removal', correction: { ...CORRECTION, remove_model_assumptions: ['保留当前筛选'] } },
      ];
      for (const { name, correction, missing } of attempts) {
        verified(unit, `judged-${name}`, [claim], ['testing'],
          { session: 'independent-source', available: ['testing'], corrections: [correction] });
        const result = readWorkUnitCompletion(root, unit.feature)!;
        assert.equal(result.completionEligible, false);
        assert.equal(result.workUnitResults[0].status, 'missing_evidence');
        assert.deepEqual(result.workUnitResults[0].expectation, CORRECTED);
        assert.match(result.workUnitResults[0].actual, /订正未成立，满足所依判据与现行判据不同/);
        if (missing) assert(result.workUnitResults[0].actual.includes(`仍缺现行用户条件：${missing}`));
      }
      const complete = fact(counterpart(unit, 'observed-both', 'testing', '详情已展开，原筛选仍生效'));
      verified(unit, 'recheck-issued-criterion', [{ ...proven(CORRECTED, [complete]), actual: '详情已展开，原筛选仍生效' }], ['testing'],
        { session: 'independent-source', available: ['testing'],
          corrections: [{ ...CORRECTION, source_anchor: '原文不存在的锚点' }] });
      const result = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(result.completionEligible, true);
      assert.equal(result.workUnitResults[0].status, 'satisfied');
      assert(result.workUnitResults[0].evidence.includes(complete));
    }, [], SOURCE);
  },
}, {
  name: 'M4 reads only current signed engineering knowledge citations as auxiliary rule evidence beside the actual product',
  body() {
    room([EXPECTED], root => {
      putPlugin(root, 'recovery-guide', { declaration: { bindings: {
        rule: { at: 'feature.before_phase_work@1', phase: 'review', kind: 'knowledge', ref: 'rule.md', enabled_by_default: true },
        off: { at: 'feature.before_phase_work@1', phase: 'review', kind: 'knowledge', ref: 'off.md', enabled_by_default: false },
        other: { at: 'feature.before_phase_work@1', phase: 'testing', kind: 'knowledge', ref: 'other.md', enabled_by_default: true },
        entry: { at: 'project.entry@1', kind: 'knowledge', ref: 'protocol.md', indexes: [{ path: 'project/manifest.yaml' }] },
      } }, files: { 'protocol.md': '# find\n', 'project/fact.md': 'Retry keeps the current filter.\n', 'project/closed.md': 'Closed fact.\n',
        'project/manifest.yaml': 'entries:\n  - {path: fact.md, enabled: true}\n  - {path: closed.md, enabled: false}\n', 'rule.md': '# Recovery\nFailure retains retry eligibility.\nCurrent candidate must be checked.\n',
        'off.md': 'Disabled rule.\n', 'other.md': 'Different verifier scope.\n' } });
      const unit = run(root, 'demo-feature', 'root-1');
      const basis = readExtensionVerifierKnowledge(root, resolveProbeFrameworkRoot(root), ['coding', 'review']);
      const rule = 'doc/extensions/recovery-guide/rule.md';
      const line = `${rule}#L2-L3`;
      const quote = `${rule}#Failure retains retry eligibility.`;
      const invalid = `${rule}#L99`;
      const off = 'doc/extensions/recovery-guide/off.md#L1';
      const other = 'doc/extensions/recovery-guide/other.md#L1';
      const fact = 'doc/extensions/recovery-guide/project/fact.md#Retry keeps the current filter.';
      const closed = 'doc/extensions/recovery-guide/project/closed.md#L1';
      const index = 'doc/extensions/recovery-guide/project/manifest.yaml#L2';
      const host = `${basis.host_manifest}#L1`;
      const plugin = 'doc/extensions/recovery-guide/manifest.yaml#L1';
      const source = 'src/index.ets#L1';
      const request = 'doc/requirement.md#L1';
      const alias = 'doc/extensions/recovery-guide/../recovery-guide/rule.md#L2';
      const signedRequest = `${path.relative(root, path.join(unit.dir, 'phases/work-unit-verifier/actual-source-and-rule/request-e1.json')).replace(/\\/g, '/')}#/context/phase`;
      const rejected = { ...proven(EXPECTED, [source, line, quote, fact, invalid, off, other, closed, index, host, plugin, request, alias, signedRequest]),
        status: 'counterexample' as const, actual: '候选未按要求恢复。' };
      assert(basis.bindings.some(item => item.enabled && item.path === rule && item.resource_sha256));
      verified(unit, 'actual-source-and-rule', [rejected], [], { extension_verifier_knowledge: basis });
      const completion = readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      const result = completion.workUnitResults[0];
      assert.equal(result.status, 'counterexample');
      assert.equal(completion.completionEligible, false);
      assert.deepEqual(result.evidence, ['phases/work-unit-verifier/actual-source-and-rule/construction-output.txt', source]);
      assert.deepEqual(result.knowledge_evidence, [line, quote, fact]);
      assert(result.actual.includes(`${index} 仅供查找已签选择及来源`));
      assert.match(result.actual, /已读回本次签发的工程知识依据（辅助）/);
      assert.match(result.actual, /rule\.md#L99 未能核实：定位与签发原件不匹配/);
      assert(result.actual.includes(`${host} 仅供查找已签选择及来源`));
      assert(result.actual.includes(`${plugin} 仅供查找已签选择及来源`));
      assert(!result.actual.includes(request));
      for (const unregistered of [off, other, closed, alias, signedRequest]) assert(result.actual.includes(unregistered));
      assert(!result.actual.includes(`${line}。未在本次登记为工具观测`));
    });
  },
}, {
  name: 'M4 engineering knowledge alone cannot supply product facts, actual tool evidence, or close an existing source counterexample',
  body() {
    room([EXPECTED], root => {
      const plugin = putPlugin(root, 'recovery-guide', { declaration: { bindings: { rule: {
        at: 'feature.before_phase_work@1', phase: 'review', kind: 'knowledge', ref: 'rule.md', enabled_by_default: true,
      } } }, files: { 'rule.md': 'Recovery required.\n' } });
      const source = 'src/index.ets#L1';
      const rule = 'doc/extensions/recovery-guide/rule.md#L1';
      const basis = () => readExtensionVerifierKnowledge(root, resolveProbeFrameworkRoot(root), ['coding', 'review']);
      const issue = 'same-independent-owner';
      const onlyRule = proven(EXPECTED, [rule]);
      const unit = run(root, 'demo-feature', 'root-1');
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      verified(unit, 'rule-only-pass', [onlyRule], [], { extension_verifier_knowledge: basis(), session: issue });
      assert.equal(read().workUnitResults[0].status, 'missing_evidence');
      assert.equal(read().completionEligible, false);
      assert.deepEqual(read().workUnitResults[0].knowledge_evidence, [rule]);
      assert(!read().workUnitResults[0].evidence.includes(rule));
      verified(unit, 'rule-only-fail', [{ ...onlyRule, status: 'counterexample' }], [], { extension_verifier_knowledge: basis(), session: issue });
      assert.equal(read().workUnitResults[0].status, 'missing_evidence');
      verified(unit, 'honest-gap', [{ ...onlyRule, status: 'missing_evidence', actual: '尚缺当前候选的实际复现。' }], [], { extension_verifier_knowledge: basis(), session: issue });
      assert.equal(read().workUnitResults[0].status, 'missing_evidence');
      assert.match(read().workUnitResults[0].actual, /尚缺当前候选的实际复现/);
      verified(unit, 'source-counterexample', [{ ...proven(EXPECTED, [source, rule]), status: 'counterexample' }], [],
        { extension_verifier_knowledge: basis(), session: issue });
      const failure = read();
      assert.equal(failure.workUnitResults[0].status, 'counterexample');
      assert.deepEqual(failure.workUnitResults[0].knowledge_evidence, [rule]);
      assert.deepEqual(readWorkUnitAuthorityObservations(root, unit.feature, unit.runId, failure.workUnitResults), []);
      write(path.join(plugin, 'rule.md'), 'Recovery required; confirm actual current candidate.\n');
      const stale = read();
      assert.equal(stale.knowledgeRecheckNeeded, true);
      assert.equal(stale.candidateSha256, failure.candidateSha256);
      assert.equal(stale.workUnitResults[0].status, 'counterexample');
      assert.equal(stale.workUnitResults[0].knowledge_evidence, undefined);
      assert.match(stale.workUnitResults[0].actual, /工程知识依据 .*签发知识的当前选择、版本、路径或原件摘要已变化/);
      const claimed = { ...proven(EXPECTED, [source, rule]), new_fact: '新版工程知识增加说明，产品源码未变化。' };
      verified(unit, 'new-rule-old-product', [claimed], [], { extension_verifier_knowledge: basis(), session: issue });
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      assert.equal(read().completionEligible, false);
      assert.match(read().judgmentIssues?.['new-rule-old-product']?.join('\n') ?? '', /未给出能关闭现有反例的新观察/);
    });
  },
}, {
  name: 'M4 keeps the actual user correction and reconfirms a concrete counterexample on the same candidate after a knowledge change',
  body() {
    room([AS_WRITTEN], root => {
      const plugin = putPlugin(root, 'source-guide', { declaration: { bindings: { rule: {
        at: 'feature.before_phase_work@1', phase: 'coding', kind: 'knowledge', ref: 'rule.md', enabled_by_default: true,
      } } }, files: { 'rule.md': 'Preserve the selection on return.' } });
      write(path.join(root, 'src/index.ets'), 'export const detailsVisible = true;\nexport const retainsFilter = false;\n');
      const unit = run(root, 'demo-feature', 'root-1');
      const basis = () => readExtensionVerifierKnowledge(root, resolveProbeFrameworkRoot(root), ['coding', 'review']);
      const initial = { ...proven(AS_WRITTEN, ['src/index.ets#L2']), status: 'counterexample' as const, actual: '保留筛选逻辑被关闭', source_requirements: ['保留当前筛选'] };
      verified(unit, 'old-user-source-correction', [initial], [], { session: 'independent-source', corrections: [CORRECTION], extension_verifier_knowledge: basis() });
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      assert.deepEqual(readWorkUnitExpectations(root, unit.feature, unit.runId).expectations, [CORRECTED]);
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      const candidate = read().candidateSha256;
      write(path.join(plugin, 'rule.md'), 'Check actual source for selection behavior; do not reuse the previous reading.');
      assert.equal(read().knowledgeRecheckNeeded, true);
      assert.equal(read().candidateSha256, candidate);
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      assert.deepEqual(readWorkUnitExpectations(root, unit.feature, unit.runId).expectations, [CORRECTED]);
      verified(unit, 'current-confirmation', [{ ...initial, expectation: CORRECTED }], [], { session: 'independent-source', extension_verifier_knowledge: basis() });
      assert.equal(read().knowledgeRecheckNeeded, undefined);
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      assert.equal(read().completionEligible, false);
      assert.deepEqual(readWorkUnitExpectations(root, unit.feature, unit.runId).expectations, [CORRECTED]);
    }, [], SOURCE);
  },
}, {
  name: 'knowledge judged unrelated keeps an open counterexample, its correction and its cited rule; a changed cited rule cannot be waved through',
  body() {
    room([AS_WRITTEN], root => {
      const binding = (ref: string) => ({ at: 'feature.before_phase_work@1', phase: 'coding', kind: 'knowledge', ref, enabled_by_default: true });
      const plugin = putPlugin(root, 'source-guide', { declaration: { bindings: { rule: binding('rule.md'), reports: binding('reports.md') } },
        files: { 'rule.md': 'Preserve the selection on return.\n', 'reports.md': 'Batch reports only.\n' } });
      const rule = 'doc/extensions/source-guide/rule.md#L1';
      write(path.join(root, 'src/index.ets'), 'export const detailsVisible = true;\nexport const retainsFilter = false;\n');
      const unit = run(root, 'demo-feature', 'root-1');
      const read = () => readWorkUnitCompletion(root, unit.feature, unit.runId)!;
      const issue = (id: string, results: WorkUnitEvidenceResult[], extra: Parameters<typeof verified>[4] = {}) => verified(unit, id, results, [], { session: 'independent-source',
        expectationNumbers: [0], extension_verifier_knowledge: readExtensionVerifierKnowledge(root, resolveProbeFrameworkRoot(root), ['coding', 'review']), ...extra });
      const pending = () => workUnitKnowledgeChanges(readWorkUnitExpectations(root, unit.feature, unit.runId).judgments);
      const unrelated = [{ changes: [0], affects: [], affects_review: false, reason: '现行条款只约束批量报表。' }];
      const grounded = { ...proven(AS_WRITTEN, ['src/index.ets#L2', rule]), status: 'counterexample' as const, actual: '保留筛选逻辑被关闭', source_requirements: ['保留当前筛选'] };
      issue('grounded-failure', [grounded], { corrections: [CORRECTION] });
      const failure = read().workUnitResults;
      assert.equal(failure[0].status, 'counterexample');
      assert.deepEqual(failure[0].knowledge_evidence, [rule]);

      write(path.join(plugin, 'reports.md'), 'Batch and scheduled reports only.\n');
      const signed = pending();
      assert.deepEqual(signed?.map(({ source, change, cited_by }) => [source, change, cited_by]), [['source-guide:reports', 'changed', undefined]]);
      issue('reports-unrelated', [], { knowledgeChanges: { signed, reply: unrelated } });
      assert.equal(read().knowledgeRecheckNeeded, undefined);
      assert.deepEqual(read().workUnitResults, failure);
      assert.equal(read().completionEligible, false);
      assert.deepEqual(read().judgmentIssues?.['reports-unrelated'], undefined);
      assert.deepEqual(readWorkUnitExpectations(root, unit.feature, unit.runId).expectations, [CORRECTED]);

      write(path.join(plugin, 'rule.md'), 'Preserve the selection and the scroll position on return.\n');
      assert.equal(read().knowledgeRecheckNeeded, true, 'an earlier relevance answer says nothing about a later change');
      const cited = pending()!;
      assert.deepEqual(cited.find(change => change.source === 'source-guide:rule')?.cited_by, [0]);
      issue('cited-rule-waved-through', [], { knowledgeChanges: { signed: cited, reply: [{ ...unrelated[0], changes: cited.map((_change, index) => index) }] } });
      assert.equal(read().knowledgeRecheckNeeded, true);
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      assert.match(read().judgmentIssues?.['cited-rule-waved-through']?.join('\n') ?? '', /漏答的原承诺编号：0。.*须在 results 中重新作答/);
    }, [], SOURCE);
  },
}, {
  name: '6766f16d an author citing a source conflict gets an independent correction and receives the revised criterion',
  async body() {
    const conflict = JSON.stringify({ cannot_continue: [{ expectation: 0, attempted: 'doc/requirement.md#当前筛选',
      reason: '用户同一句还要求保留当前筛选' }] });
    const narrowed = JSON.stringify({ corrections: [CORRECTION], tools: [] });
    const failure = JSON.stringify({ results: [{ expectation: 0, status: 'counterexample', actual: '保留筛选逻辑被关闭',
      evidence: ['src/index.ets#L2'], source_requirements: ['保留当前筛选'] }] });
    const tested = await verifierRound([conflict, narrowed, failure], true,
      { 'src/index.ets': 'export const detailsVisible = true;\nexport const retainsFilter = false;\n' }, {
        promises: { items: [AS_WRITTEN], sourceText: SOURCE }, construction: { requestedTools: [] },
      });
    assert.match(tested.calls[1].prompt, /doc\/requirement.md#当前筛选/);
    assert.match(tested.calls[1].prompt, /沿原编号订正，或引用来源位置/);
    const author = tested.calls.find((call, index) => index > 0 && call.label === 'work-unit-author');
    assert.match(author?.prompt ?? '', /点确认后看见详情及筛选仍生效/);
  },
}, {
  name: 'a true half-quote or candidate rationale cannot weaken a source constraint already disproved on this candidate',
  body() {
    room([CORRECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = fact(counterpart(unit, 'verified-device', 'testing', '详情展开，筛选已清空'));
      const red = { ...proven(CORRECTED, [original]), status: 'counterexample' as const, actual: '详情展开，筛选已清空', source_requirements: ['保留当前筛选'] };
      verified(unit, 'opening-counterexample', [red]);
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const weaken = (source_anchor: string, reason: string) => ({ ...AS_WRITTEN, expectation: 0, source_anchor, reason });
      const attempts = [
        weaken('点确认后展开详情', '原文说展开详情，以这一项作为关闭条件。'),
        weaken(SOURCE, '实测点击后筛选会清空，仅按实际行为验收展开。'),
      ];
      for (const [index, correction] of attempts.entries()) {
        verified(unit, `weakening-${index}`, [proven(CORRECTED, [original])], ['testing'], { session: 'independent-source', corrections: [correction] });
        assert.equal(read().completionEligible, false);
        assert.equal(read().workUnitResults[0].status, 'counterexample');
        assert.deepEqual(read().workUnitResults[0].expectation, CORRECTED);
      }
      const copiesRequirements = { ...weaken('保留当前筛选', '实测点击后筛选会清空，仅按实际行为验收展开。'),
        source_requirements: CORRECTED.source_requirements, misread_condition: '筛选仍生效' };
      const claimed = { ...proven(CORRECTED, [original]), source_requirements: CORRECTED.source_requirements };
      verified(unit, 'brief-retelling-with-required-facts', [claimed], ['testing'],
        { session: 'independent-source', corrections: [copiesRequirements] });
      assert.equal(read().completionEligible, false, 'copying source clauses into a renamed criterion cannot erase an observed source violation');
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      assert.deepEqual(read().workUnitResults[0].expectation.source_requirements, CORRECTED.source_requirements);
    }, [], SOURCE);
  },
}, {
  name: 'a criterion without source anchors retains its original author instructions and another identical business observation cannot turn it green',
  body() {
    const { source_requirements: _notYetAnchored, ...unanchored } = CORRECTED;
    room([unanchored], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const actual = '详情展开，筛选已清空';
      const first = fact(counterpart(unit, 'first-device', 'testing', actual));
      verified(unit, 'opening', [{ ...proven(unanchored, [first]), status: 'counterexample', actual }]);
      const weakened = { ...AS_WRITTEN, expectation: 0, source_anchor: SOURCE, reason: '实测点击后筛选会清空，仅按实际行为验收展开。' };
      verified(unit, 'weakened', [proven(unanchored, [first])], ['testing'], { session: 'independent-source', corrections: [weakened] });
      assert.deepEqual(readWorkUnitExpectations(root, unit.feature, unit.runId).expectations, [unanchored]);
      const repeated = fact(counterpart(unit, 'second-device', 'testing', actual));
      verified(unit, 'second-proof', [proven(unanchored, [repeated])], ['testing'], { session: 'independent-source' });
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      assert(!read().completionEligible);
      assert.deepEqual(read().workUnitResults[0].expectation, unanchored);
      assert.equal(read().workUnitResults[0].status, 'counterexample');
    }, [], SOURCE);
  },
}, {
  name: 'the same complete user sentence permits removal of an unsupported model addition',
  body() {
    const assumption = '经过两次确认';
    const overclaimed = { ...CORRECTED, close_condition: `${CORRECTED.close_condition}，并且${assumption}`, model_assumptions: [assumption] };
    room([overclaimed], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = fact(counterpart(unit, 'actual-single-confirmation', 'testing', '单次确认后，详情展开且原筛选生效'));
      const first = { ...proven(overclaimed, [original]), status: 'counterexample' as const, actual: '只发生一次确认', failed_assumptions: [assumption] };
      verified(unit, 'first-reading', [first]);
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      verified(unit, 'source-correction', [proven(overclaimed, [original])], ['testing'], { session: 'independent-source',
        corrections: [{ ...CORRECTION, reason: '旧关闭条件自行要求两次确认，原句只写点确认。', remove_model_assumptions: [assumption] }] });
      assert.equal(read().completionEligible, true);
      assert.deepEqual(read().workUnitResults[0].expectation, CORRECTED);
    }, [], SOURCE);
  },
}, {
  name: '6766f16d a previously applied correction may be repeated with a satisfactory new candidate',
  body() {
    const misread = '先确认两次';
    const assumption = '再次刷新页面';
    const overclaimed = { ...CORRECTED, action: `${misread}再查看`,
      close_condition: `${CORRECTED.close_condition}，并且${assumption}`, model_assumptions: [assumption] };
    const correction = { ...CORRECTION, source_anchor: CORRECTED.source_requirements![0], reason: '原句没有要求二次确认或刷新',
      misread_condition: misread, remove_model_assumptions: [assumption] };
    room([overclaimed], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const first = fact(counterpart(unit, 'first-candidate', 'testing', '详情已展开，筛选被清空'));
      verified(unit, 'corrected-but-failing', [
        { ...proven(overclaimed, [first]), status: 'counterexample', actual: '展开详情时筛选被清除' },
      ], ['testing'], { session: 'independent-source', available: ['testing'], corrections: [correction] });
      assert.deepEqual(read().workUnitResults[0].expectation, CORRECTED);
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      const firstCandidate = read().candidateSha256;

      write(path.join(root, 'src/index.ets'), 'export const retainsFilter = true;\n');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      const next = counterpart(unit, 'fixed-candidate', 'testing', '详情已展开，原筛选仍生效', true, ['src/index.ets'],
        undefined, undefined, { 'screenshot.png': png });
      const screenshot = `${path.posix.dirname(next)}/screenshot.png`;
      verified(unit, 'replayed-correction', [{ ...proven(CORRECTED, [screenshot]), actual: '详情已展开，原筛选仍生效' }], ['testing'],
        { session: 'independent-source', available: ['testing'], corrections: [correction] });
      const result = read();
      assert.notEqual(result.candidateSha256, firstCandidate);
      assert.equal(result.workUnitResults[0].status, 'satisfied');
      assert(result.workUnitResults[0].evidence.includes(screenshot));
      assert(result.completionEligible);
    }, [], SOURCE);
  },
}, {
  name: 'the original user condition corrects an unmarked miss and the prior observation proves its actual meaning',
  body() {
    const source = '恰好确认一次';
    const first = { ...AS_WRITTEN, source_requirements: [source], action: '确认两次', expected_result: '确认两次后详情展开', close_condition: '确认两次后看见详情' };
    const { source_requirements: _notYetAnchored, ...unanchored } = first;
    const corrected = { ...first, action: '确认', expected_result: '恰好确认一次后详情展开', close_condition: '恰好确认一次后看见详情' };
    room([unanchored], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = fact(counterpart(unit, 'original-device', 'testing', '点击确认一次，详情展开'));
      verified(unit, 'misread', [{ ...proven(unanchored, [original]), status: 'counterexample', actual: '只发生一次确认，所以旧判据判红' }]);
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      assert(!read().completionEligible);
      verified(unit, 'record-source-first', [], ['testing'], { session: 'independent-source', corrections: [
        { ...first, expectation: 0, source_anchor: source, reason: '保留旧判据，补录用户原话。' },
      ] });
      assert.deepEqual(readWorkUnitExpectations(root, unit.feature, unit.runId).expectations, [first]);
      const revised = { ...corrected, expectation: 0, source_anchor: source, misread_condition: '确认两次', reason: '原文刚好一次，旧判据却需要两次。' };
      verified(unit, 'source-correction-with-unresolved-proof', [{ ...proven(first, [original]), actual: '点击一次，详情展开' }], ['testing'],
        { session: 'independent-source', corrections: [revised] });
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      const sameEvidence = { ...proven(corrected, [original]), actual: '原件只点击了一次且详情展开，已覆盖原文的动作和结果', source_requirements: [source] };
      verified(unit, 'recheck-source-condition', [sameEvidence], ['testing'], { session: 'independent-source' });
      assert(read().completionEligible);
      assert.deepEqual(read().workUnitResults[0].expectation, corrected);
    }, [], `${source}后详情展开。`);
  },
}, {
  name: 'the independent party rebuilt from a recorded failed resume rejudges the current candidate under the corrected original number',
  body() {
    room([AS_WRITTEN], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const currentCandidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const device = fact(counterpart(unit, 'one-execution', 'testing', '详情展开，筛选已清除'));
      const green = proven(AS_WRITTEN, [device]);
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      verified(unit, 'first-judgment', [green]);
      assert(read().completionEligible);

      const weaker = { ...CORRECTION, source_anchor: '候选现在只展开详情', reason: '候选无法保留筛选，按候选现有行为验。', expected_result: '任意面板可见' };
      verified(unit, 'candidate-only-retelling', [green], ['testing'], { session: 'independent-source', corrections: [weaker] });
      assert.deepEqual(read().workUnitResults[0].expectation, AS_WRITTEN);
      verified(unit, 'other-session-retelling', [green], ['testing'], { corrections: [CORRECTION] });
      assert.deepEqual(read().workUnitResults[0].expectation, AS_WRITTEN);
      verified(unit, 'different-content-key', [proven(CORRECTED, [device])], ['testing'], { expected: [CORRECTED] });
      assert.deepEqual(read().workUnitResults[0].expectation, AS_WRITTEN, 'a revised request payload supplies no criterion authority by itself');

      verified(unit, 'grounded-rejudgment', [{ ...green, status: 'counterexample', actual: '详情展开，筛选已清除' }], ['testing'],
        { expected: [AS_WRITTEN], session: 'rebuilt-independent', rebuiltFrom: 'independent-source',
          rebuildReason: DSH_CONTEXT_WINDOW_REBUILD_REASON, corrections: [CORRECTION] });
      assert.equal(read().candidateSha256, currentCandidate);
      assert.equal(readWorkUnitExpectations(root, unit.feature, unit.runId).verifierSession, 'rebuilt-independent');
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      assert.equal(read().workUnitResults[0].expectation_number, 0);
      assert.deepEqual(read().workUnitResults[0].expectation, CORRECTED);
      assert(read().workUnitResults[0].evidence.includes(device), 'the first and only actual tool run remains the proof');
      verified(unit, 'stale-green', [green], ['testing'], { expected: [AS_WRITTEN] });
      verified(unit, 'same-source-rewording', [proven(CORRECTED, [device])], ['testing'], { expected: [CORRECTED], session: 'rebuilt-independent',
        corrections: [{ ...CORRECTION, close_condition: `${CORRECTED.close_condition}。` }] });
      assert.equal(read().workUnitResults[0].status, 'counterexample');
      assert.deepEqual(read().workUnitResults[0].expectation, CORRECTED);
    }, [], SOURCE);
  },
}, {
  name: 'a correction returned with tool selection is issued to the final verifier and then the original author under the same number',
  async body() {
    const counter = { expectation: 0, status: 'counterexample', actual: '确认后筛选被清除', evidence: ['src/index.ets#export const retainsFilter = false;'] };
    const result = await verifierRound(['{}', JSON.stringify({ corrections: [CORRECTION] }), JSON.stringify({ results: [counter] })], true,
      { 'src/index.ets': 'export const retainsFilter = false;' }, {
        promises: { items: [AS_WRITTEN], sourceText: SOURCE }, construction: { requestedTools: [] },
        after: (root, unit) => assert.deepEqual(readWorkUnitExpectations(root, unit.feature, unit.runId).expectations, [CORRECTED]),
      });
    assert.deepEqual(result.calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author']);
    assert.equal(result.calls[1].session, 'independent-source');
    assert.equal(result.calls[2].session, 'independent-source');
    assert.deepEqual((result.calls[2].material as { expectations: unknown }).expectations, [CORRECTED]);
    assert.deepEqual((result.calls[3].material as { expectations: unknown }).expectations, [CORRECTED]);
    assert.match(result.calls[3].prompt, /反馈：独立预期 0/);
    assert.equal(result.ran.length, 0);
  },
}, {
  name: 'a revised criterion missing one observation automatically reselects only that numbered observation',
  async body() {
    const unrelated = { ...AS_WRITTEN, action: '打开列表', expected_result: '列表可见', close_condition: '看到列表' };
    const provisional = { expectation: 0, status: 'satisfied', actual: '源码显示两个条件的绑定', evidence: ['src/index.ets#L1'] };
    const green = { expectation: 1, status: 'satisfied', actual: '列表可见', evidence: ['src/index.ets#export const listVisible = true;'] };
    const missingState = { expectation: 0, status: 'missing_evidence', actual: '已见详情；只缺确认后筛选是否仍生效', evidence: [] };
    const round = await verifierRound([JSON.stringify({ corrections: [CORRECTION], results: [provisional] }), JSON.stringify({ results: [missingState, green] }),
      JSON.stringify({ results: [missingState] })], false, { 'src/index.ets': 'export const listVisible = true;' }, {
        promises: { items: [AS_WRITTEN, unrelated], sourceText: SOURCE }, construction: { requestedTools: [] },
        after: (root, unit) => assert.deepEqual(readWorkUnitCompletion(root, unit.feature)!.workUnitResults.map(item => item.status), ['missing_evidence', 'satisfied']),
      });
    assert.equal(round.calls.length, 3);
    assert.match(round.calls[2].prompt, /\[\{"expectation":0,"missing":"已见详情；只缺确认后筛选是否仍生效"\}\]/);
    assert.equal(round.ran.length, 0);
  },
}, {
  name: 'an explicit current evidence gap withdraws satisfaction while unrelated or unsupported judgments retain their status',
  body() {
    const settled = { ...AS_WRITTEN, action: '返回列表' };
    const contrary = { ...AS_WRITTEN, action: '选择列表项' };
    const unreadable = { ...AS_WRITTEN, action: '关闭提示' };
    room([AS_WRITTEN, settled, contrary, unreadable], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults;
      const grounded = (expectation: WorkUnitExpectation, actual: string) =>
        ({ ...proven(expectation, ['src/index.ets#L1']), actual });
      const gap = (expectation: WorkUnitExpectation): WorkUnitEvidenceResult =>
        ({ expectation, status: 'missing_evidence', actual: '缺当前设备状态', evidence: [] });
      const session = 'independent-source';
      verified(unit, 'settled-earlier', [grounded(settled, '此前正式看到列表')], [], { session });
      verified(unit, 'selected', [
        grounded(AS_WRITTEN, '暂作满足'), grounded(settled, '暂写的新结论'),
        { ...grounded(contrary, '源码证明反例'), status: 'counterexample' },
        grounded(unreadable, '已定位的源码依据'),
      ], [], { session, selection: true, corrections: [CORRECTION] });
      verified(unit, 'final', [
        gap(CORRECTED), gap(settled), gap(contrary),
        { ...grounded(unreadable, '无法读回的新判断'), evidence: ['src/index.ets#L999'] },
      ], [], { session });
      assert.deepEqual(read().map(row => [row.status, row.actual]), [
        ['missing_evidence', '缺当前设备状态'], ['missing_evidence', '缺当前设备状态'],
        ['counterexample', '源码证明反例'], ['satisfied', '已定位的源码依据'],
      ]);
    }, [], SOURCE);
  },
}, {
  name: 'a contradiction from an older observation or pending selection preserves current satisfaction',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const earlier = fact(counterpart(unit, 'earlier-observation', 'ut', 'The record had not been loaded'));
      const originals = counterpart(unit, 'current-observation', 'ut', { testResult: { passed_tests: [
        { suite: 'Records', test: 'readsFirst', actual: 'loaded' },
        { suite: 'Records', test: 'readsSecond', actual: 'not loaded' },
      ] } });
      const current = fact(originals, '/testResult/passed_tests/0/actual');
      verified(unit, 'current-verdict', [proven(EXPECTED, [current]), proven(SEARCH, ['src/index.ets#L1'])], []);
      const scope = { expected: [EXPECTED], expectationNumbers: [0] };
      const contrary = (evidence: string[]): WorkUnitEvidenceResult => ({ ...proven(EXPECTED, evidence), status: 'counterexample' });
      const statuses = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults.map(row => row.status);

      verified(unit, 'too-early', [contrary([earlier])], [], scope);
      assert.deepEqual(statuses(), ['satisfied', 'satisfied']);
      verified(unit, 'pending-tool-choice', [contrary([current])], [], { ...scope, selection: true, selectedTools: { operation: 'ut' } });
      assert.deepEqual(statuses(), ['satisfied', 'satisfied']);
      assert(readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0].evidence.includes(current));

      const separate = fact(originals, '/testResult/passed_tests/1/actual');
      verified(unit, 'different-named-observation', [contrary([separate])], [], scope);
      assert.deepEqual(statuses(), ['counterexample', 'satisfied']);
      verified(unit, 'old-satisfaction-again', [proven(EXPECTED, [current])], [], scope);
      assert.deepEqual(statuses(), ['counterexample', 'satisfied']);
      const newer = fact(counterpart(unit, 'new-observation', 'ut', 'The previously missing record was loaded'));
      verified(unit, 'proven-by-new-execution', [proven(EXPECTED, [newer])], [], scope);
      assert.deepEqual(statuses(), ['satisfied', 'satisfied']);
    });
  },
}, {
  name: 'subsets of the same accepted observations withdraw satisfaction even with an unreadable auxiliary reference',
  body() {
    for (const variant of ['ut-only', 'source-only', 'unreadable-auxiliary', 'wholly-unreadable']) room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const original = counterpart(unit, 'current-observation', 'ut', { testResult: { passed_tests: [
        { suite: 'Records', test: 'readsFirst', actual: 'loaded' },
      ] } });
      const ut = fact(original, '/testResult/passed_tests/0/actual');
      const source = 'src/index.ets#L1', unreadable = 'src/index.ets#L999';
      const supported = [ut, source];
      const references = { 'ut-only': [ut], 'source-only': [source], 'unreadable-auxiliary': [...supported, unreadable],
        'wholly-unreadable': [unreadable] }[variant]!;
      const actual = '重读原观察后发现它不能支持此前的满足结论。';
      verified(unit, 'original-satisfaction', [proven(EXPECTED, supported), proven(SEARCH, [source])], []);
      verified(unit, 'new-contradiction', [{ ...proven(EXPECTED, references), status: 'counterexample', actual }], [],
        { expected: [EXPECTED], expectationNumbers: [0] });
      const read = readWorkUnitCompletion(root, unit.feature)!;
      const noObservation = variant === 'wholly-unreadable';
      assert.deepEqual(read.workUnitResults.map(row => row.status), [noObservation ? 'satisfied' : 'missing_evidence', 'satisfied'], variant);
      assert.equal(read.completionEligible, noObservation, variant);
      assert(read.judgmentIssues?.['new-contradiction']?.some(issue => issue.includes(noObservation ? '反例未采信' : '缺少能推翻先前满足结论的新事实')), variant);
      if (!noObservation) {
        assert.equal(read.workUnitResults[0].actual, variant === 'unreadable-auxiliary'
          ? `${actual}\n引用位置读不回：${unreadable}。候选源码的定位未能读回。` : actual, variant);
        assert.deepEqual(read.workUnitResults[0].evidence.slice(1), references.filter(ref => ref !== unreadable), variant);
        assert(read.completionBlocking.some(problem => problem.action === 'verify'), variant);
        assert(!read.completionBlocking.some(problem => problem.action === 'repair'), variant);
      }
    });
  },
}, {
  name: 'switching candidates cannot close the original candidate’s outstanding selection',
  body() {
    const unrelated = { ...AS_WRITTEN, action: '返回列表' };
    const outsideSelection = { ...AS_WRITTEN, action: '打开设置' };
    const variants = [
      { draft: 'satisfied', required: [], operation: 'ut', earlier: false },
      { draft: 'missing_evidence', required: ['testing'], operation: 'testing', earlier: false },
      { draft: 'omitted', required: [], operation: 'ut', earlier: true },
    ] as const;
    for (const { draft, required, operation, earlier } of variants) room([AS_WRITTEN, unrelated, outsideSelection], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      write(path.join(root, 'build-profile.json5'), JSON.stringify({
        app: { products: [{ name: 'phone' }] },
        modules: [{ name: 'module', srcPath: './src' }, { name: 'other', srcPath: './other' }],
      }));
      const filename = path.join(root, 'other/index.ets');
      write(filename, 'export const anotherCandidate = false;\n');
      const original = fs.readFileSync(filename);
      const session = 'independent-source';
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const proof = ['src/index.ets#L1'];
      verified(unit, 'candidate-a-established', [proven(unrelated, proof)], [], { session });
      const candidateA = read().candidateSha256;
      const enterB = () => {
        write(filename, 'export const anotherCandidate = true;\n');
        assert.notEqual(read().candidateSha256, candidateA);
      };
      const finishB = () => {
        const bObservation = fact(counterpart(unit, 'candidate-b-ut', 'ut', 'unchanged module observed'));
        verified(unit, 'candidate-b-final', [AS_WRITTEN, outsideSelection].map(expectation => proven(expectation, [bObservation])), [], { session });
        assert(read().workUnitResults[0].evidence.includes(bObservation), 'B genuinely finalizes on its own signed tool original');
        write(filename, original);
        assert(workUnitToolCurrent(root, resolveProbeFrameworkRoot(root), unit.tools.get('candidate-b-ut')!), 'B UT only bound the unchanged module');
      };
      if (earlier) {
        enterB();
        finishB();
      }
      const scope = { session, expected: [AS_WRITTEN], expectationNumbers: [0] };
      const draftRows: WorkUnitEvidenceResult[] = draft === 'satisfied' ? [proven(AS_WRITTEN, proof)]
        : draft === 'missing_evidence' ? [{ expectation: AS_WRITTEN, status: 'missing_evidence', actual: '设备尚未观察', evidence: [] }] : [];
      verified(unit, 'candidate-a-selected', draftRows, [...required], { ...scope, selection: true, selectedTools: { operation } });
      const pending = (hasBProof: boolean) => {
        const current = read();
        assert.equal(current.candidateSha256, candidateA);
        assert.deepEqual(current.workUnitResults.map(row => row.status), [
          'missing_evidence', 'satisfied', hasBProof && operation !== 'testing' ? 'satisfied' : 'missing_evidence',
        ], draft);
        assert(current.reasons.some(reason => reason.includes(`缺当前候选的 ${operation} 实际检查`)), draft);
        assert.equal(current.verificationComplete, false);
        assert.equal(current.completionEligible, false);
      };
      pending(earlier);

      if (!earlier) {
        enterB();
        verified(unit, 'candidate-b-selected', [proven(AS_WRITTEN, proof)], [], { session, selection: true, selectedTools: { operation: 'testing' } });
        write(filename, original);
        pending(false);
        enterB();
        finishB();
      }
      pending(true);
      verified(unit, 'candidate-a-other-final', [proven(unrelated, proof)], [...required],
        { session, expected: [unrelated], expectationNumbers: [1] });
      pending(true);

      const actualA = fact(counterpart(unit, 'candidate-a-actual', operation, 'current observation for A'));
      const final = [proven(AS_WRITTEN, [actualA]), ...(operation === 'testing' ? [proven(outsideSelection, [actualA])] : [])];
      verified(unit, 'candidate-a-final', final, [...required], { ...scope, expected: final.map(row => row.expectation),
        expectationNumbers: operation === 'testing' ? [0, 2] : [0] });
      assert.deepEqual(read().workUnitResults.map(row => row.status), ['satisfied', 'satisfied', 'satisfied'], draft);
      assert.equal(read().verificationComplete, true);
      assert.equal(read().completionEligible, true);
      assert.match(read().workUnitResults[0].evidence[0], /candidate-a-final/);
    }, [], SOURCE);
  },
}, {
  name: 'an ineffective correction does not turn a real tool selection into a final judgment',
  body() {
    const unrelated = { ...AS_WRITTEN, action: '返回列表' };
    room([AS_WRITTEN, unrelated], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const session = 'independent-source';
      verified(unit, 'established', [proven(AS_WRITTEN, ['src/index.ets#L1'])], [], { session });
      const invalid = { ...CORRECTION, source_anchor: '原材料里不存在的文字' };
      const claim = proven(unrelated, ['src/index.ets#L1']);
      verified(unit, 'select-real-tool', [claim], [], { session, selection: true, corrections: [invalid], selectedTools: { operation: 'testing' } });
      const selected = readWorkUnitExpectations(root, unit.feature, unit.runId).judgments.at(-1)!;
      assert.equal(selected.revised.length, 0);
      assert.equal(selected.awaitingFinal, true);
      assert.equal(read().workUnitResults[1].status, 'missing_evidence');
      assert.equal(read().completionEligible, false);

      verified(unit, 'last-selection-without-tools', [claim], [], { session, selection: true, corrections: [invalid] });
      const terminal = readWorkUnitExpectations(root, unit.feature, unit.runId).judgments.at(-1)!;
      assert.equal(terminal.awaitingFinal, false);
      assert.equal(read().completionEligible, true);
    }, [], SOURCE);
  },
}, {
  name: 'ordinary device PNG proves the independent visual observation only for the recorded case and package',
  body() {
    room([AS_WRITTEN], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      write(path.join(root, 'build', 'test.hap'), 'current package');
      const output = counterpart(unit, 'device', 'testing', 'observed', true, ['src/index.ets'], 'build/test.hap', {
        checks: file => [{ id: 'request_device_native', status: 'PASS', structured: { request_device_case: { tc_id: 'TC-1' } },
          affected_files: [path.posix.join(path.posix.dirname(file), 'case-1.png')] }],
      }, { 'case-1.png': png, 'other.png': png });
      const file = `${path.posix.dirname(output)}/case-1.png`;
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0];
      verified(unit, 'wrong-case', [proven(AS_WRITTEN, [`${file}#TC-2`])]);
      verified(unit, 'wrong-file', [proven(AS_WRITTEN, [`${path.posix.dirname(output)}/other.png`])]);
      assert.equal(read().status, 'missing_evidence');
      verified(unit, 'current-picture', [{ ...proven(AS_WRITTEN, [`${file}#TC-1`]), status: 'counterexample', actual: '图中详情没有展开' }]);
      assert.equal(read().status, 'counterexample');
      assert(read().evidence.includes(`${file}#TC-1`));
      write(path.join(root, 'build', 'test.hap'), 'wrong package');
      assert.equal(read().status, 'missing_evidence');
    }, [], SOURCE);
  },
}, {
  name: 'a failed first observation can prove a missing home control only when the independent verdict confirms the screen',
  body() {
    const promise = { source_ref: 'doc/requirement.md', initial_state: '应用从冷启动进入首页', action: '观察首页',
      expected_result: '冷启动首页应显示入口按钮', close_condition: '确认首页标志并看到入口按钮' };
    room([promise], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64');
      const tree = (text: string) => ({ tree: { children: [{ attributes: { text } }] } });
      const title = '/tree/children/0/attributes/text';
      const dump = JSON.stringify(tree('首页标志'));
      const packageFile = 'build/test.hap';
      const id = 'device';
      const dir = path.relative(root, workUnitToolDir(root, unit.feature, unit.runId, 'testing', id)).replace(/\\/g, '/');
      const caseDir = `${dir}/case-1`;
      const screenshot = `${caseDir}/failures/current.png`;
      const caseOriginal = `${caseDir}/case-result.json`;
      const metadata = `${caseDir}/device-test-run.meta.json`;
      write(path.join(root, packageFile), 'current package');
      counterpart(unit, id, 'testing', 'a native assertion failed', false, ['src/index.ets'], packageFile, {
        conclusiveFailure: false,
        checks: () => [{ id: 'request_device_native', status: 'FAIL', affected_files: [caseOriginal, metadata],
          structured: { request_device_case: { tc_id: 'TC-1' }, request_device_case_source: { original: caseOriginal } } }],
      }, {
        'case-1/case-result.json': JSON.stringify({ id: 'TC-1',
          steps: [{ index: 0, kind: 'wait_for', role: 'assertion', device_session: true,
            outcome: { status: 'failed', failure: { domain: 'assertion', code: 'assertion.mismatch' } },
            artifacts: [
              { kind: 'screenshot', path: 'current.png', sha256: digest(png), bytes: png.length },
              { kind: 'screenshot', path: 'mismatched.png', sha256: digest('not the recorded image') },
              { kind: 'ui_dump', path: 'current.json', sha256: digest(dump) },
            ] }],
        }),
        'case-1/device-test-run.meta.json': JSON.stringify({ failure_dir: path.join(root, caseDir, 'failures') }),
        'case-1/failures/current.png': png,
        'case-1/failures/mismatched.png': png,
        'case-1/failures/current.json': dump,
        'case-2/failures/current.png': png,
      });
      const read = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults[0];
      const claim = (reference: string[], status: WorkUnitEvidenceResult['status'] = 'counterexample'): WorkUnitEvidenceResult => ({
        ...proven(promise, reference), status, actual: '控件树可确认首页，入口按钮在此状态未出现',
      });
      for (const [number, reference] of [`${screenshot}#TC-2`, `${dir}/case-2/failures/current.png`,
        `${caseDir}/failures/mismatched.png`, `${caseDir}/failures/current.json#L1`].entries()) {
        verified(unit, `unreadable-${number}`, [claim([reference])]);
        assert.equal(read().status, 'missing_evidence', reference);
      }
      verified(unit, 'failed-case-satisfaction', [claim([screenshot], 'satisfied')]);
      assert.equal(read().status, 'missing_evidence');

      const unknown = counterpart(unit, 'unknown-screen', 'testing', tree('未识别页面'), false, ['src/index.ets'], packageFile, {
        checks: original => [{ id: 'request_device_native', status: 'FAIL', affected_files: [original] }],
      });
      verified(unit, 'unknown-screen-verdict', [{
        ...claim([fact(unknown, title)], 'missing_evidence'),
        actual: '实际看到了其他画面，尚无法确认到达首页',
      }]);
      assert.equal(read().status, 'missing_evidence');

      const home = `${caseDir}/failures/current.json#${title}`;
      verified(unit, 'current-step-counterexample', [claim([screenshot, home])]);
      assert.equal(read().status, 'counterexample');
      assert(read().evidence.includes(screenshot));
      assert(read().evidence.includes(home));
      write(path.join(root, packageFile), 'different installed package');
      assert.equal(read().status, 'missing_evidence');
    }, [], promise.expected_result);
  },
}, {
  name: 'a source promise omitted from the numbered list travels through the existing review defect to the original author',
  async body() {
    const defect = { location: '确认后的筛选', consequence: 'correctness', counterexample: '确认后，已有的筛选被清掉',
      evidence: [`doc/requirement.md#${SOURCE}`, 'src/index.ets#export const retainsFilter = false;'], close_condition: '确认后检查此前筛选仍应用' };
    const round = await verifierRound(['{}', JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: '详情可见',
      evidence: ['src/index.ets#export const detailsVisible = true;'] }], review: { defects: [defect] } })], true,
      { 'src/index.ets': 'export const detailsVisible = true;\nexport const retainsFilter = false;' },
      { promises: { items: [AS_WRITTEN], sourceText: SOURCE }, construction: { requestedTools: [] } });
    assert.equal(round.calls[2].label, 'work-unit-author');
    assert.deepEqual((round.calls[2].material as { quality_feedback: unknown }).quality_feedback, [defect]);
    assert.match(round.calls[2].prompt, /确认后检查此前筛选仍应用/);
  },
}, {
  name: 'an omitted source promise with only its observation missing returns to the independent side, never as a product repair',
  async body() {
    const files = { 'src/index.ets': 'export const detailsVisible = true;\nexport const retainsFilter = true;' };
    const options = { promises: { items: [AS_WRITTEN], sourceText: SOURCE }, construction: { requestedTools: [] } };
    const judged = (review: object) => JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: '详情可见',
      evidence: ['src/index.ets#export const detailsVisible = true;'] }], review: { coverage: { read: ['src/index.ets'], unread: [] }, ...review } });
    const labels = (round: Awaited<ReturnType<typeof verifierRound>>) => round.calls.map(call => call.label.replace('work-unit-', '')).join(',');
    const offered = (call: { material?: unknown }) => (call.material as { open_defects?: QualityDefect[] }).open_defects;

    const settled = await verifierRound(['{}', judged({ defects: [GAP] }), judged({ closed: [0] })], true, files, options);
    assert.equal(labels(settled), 'author,verifier,verifier', settled.outcome.detail);
    assert.deepEqual(offered(settled.calls[2]), [GAP], 'the same independent side receives the located requirement and what was not observed');
    assert.equal(settled.outcome.status, 'complete', settled.outcome.detail);

    const wrong = { location: '确认后的筛选', consequence: 'correctness', counterexample: '确认后，已有的筛选被清掉',
      evidence: ['src/index.ets#export const retainsFilter = false;'], close_condition: '确认后检查此前筛选仍应用' };
    const converted = await verifierRound(['{}', judged({ defects: [GAP] }), judged({ closed: [0], defects: [wrong] }), '{}', judged({ closed: [0, 1] })], true,
      { 'src/index.ets': 'export const detailsVisible = true;\nexport const retainsFilter = false;' }, { ...options, authorWrites: { 2: files } });
    assert.equal(labels(converted), 'author,verifier,verifier,author,verifier', converted.outcome.detail);
    assert.deepEqual((converted.calls[3].material as { quality_feedback: unknown }).quality_feedback, [wrong], 'only the observed contradiction is a repair');
    assert.deepEqual(offered(converted.calls[4])?.map(item => item.kind ?? item.counterexample), [wrong.counterexample, 'missing_evidence'],
      'the changed candidate owes the original requirement a fresh check beside the repair');
    assert.equal(converted.outcome.status, 'complete', converted.outcome.detail);

    const unknown = await verifierRound(['{}', judged({ defects: [GAP] }), judged({ open: [0] })], true, files, options);
    assert.match(labels(unknown), /^author,verifier,verifier,author(?:,author)*$/, 'the same gap is asked once per candidate, then the owner decides');
    const owner = unknown.calls[3];
    assert.deepEqual((owner.material as { quality_feedback: unknown }).quality_feedback, []);
    assert(owner.prompt.includes(GAP.problem) && owner.prompt.includes('不因缺证改产品'), owner.prompt);
    assert.equal(unknown.outcome.status, 'wait');
    assert(unknown.outcome.noProgress && unknown.outcome.detail.includes(GAP.close_condition), unknown.outcome.detail);

    const artifact = { ...GAP, author_action: true };
    const made = await verifierRound(['{}', judged({ defects: [artifact] }), '{}'], true, files, options);
    assert.equal(made.calls[2].label, 'work-unit-author', 'a viewable artifact has to be made by the side that may write');
    assert.deepEqual((made.calls[2].material as { quality_feedback: unknown }).quality_feedback, [artifact]);
    const reclassified = await verifierRound(['{}', judged({ defects: [GAP] }), judged({ defects: [artifact] }), '{}'], true, files, options);
    assert.match(labels(reclassified), /^author,verifier,verifier,author/);
    assert.deepEqual((reclassified.calls[3].material as { quality_feedback: unknown }).quality_feedback, [artifact], 'the independent side looked and found an artifact is needed first');

    const misplaced = { ...GAP, source_anchor: '原文没有的一句' };
    const returned = await verifierRound(['{}', judged({ defects: [misplaced], suggestions: ['可抽常量'] }), judged({ defects: [GAP] }), judged({ closed: [0] })],
      true, files, options);
    assert.equal(labels(returned), 'author,verifier,verifier,verifier', returned.outcome.detail);
    assert.match(returned.calls[2].prompt, /找不到锚点 "原文没有的一句"/);
    assert.equal(returned.outcome.status, 'complete', returned.outcome.detail);
  },
}, {
  name: 'an unnumbered evidence gap blocks completion until closed, is owed again on a changed candidate, and never revives a closed counterexample',
  body() {
    room([AS_WRITTEN], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const promised = () => proven(AS_WRITTEN, [fact(counterpart(unit, `device-${unit.tools.size}`, 'testing', '详情可见'))]);
      const read = () => readWorkUnitCompletion(root, unit.feature)!;
      const coverage = { read: ['src/index.ets'], unread: [{ path: 'src/other.ets', reason: '不可读' }] };
      const first = promised();
      verified(unit, 'gap', [first], ['testing'], { review: { coverage, defects: [GAP, { ...GAP, kind: undefined }, DEFECT,
        { ...GAP, source_ref: 'doc/absent.md' }, { ...GAP, close_condition: '' }], suggestions: ['可抽常量'] } });
      assert.deepEqual(read().qualityDefects, [GAP, DEFECT], 'an unread file, a suggestion or an unlocatable declaration opens nothing');
      assert.deepEqual(read().judgmentIssues?.gap?.length, 2, JSON.stringify(read().judgmentIssues));
      assert(read().judgmentIssues!.gap.some(item => item.includes('doc/absent.md')) && read().judgmentIssues!.gap.some(item => item.includes('close_condition')));
      assert.equal(read().verificationComplete, false);
      assert.deepEqual(read().completionBlocking.map(item => [item.id, item.action]), [['required_check_conclusion', 'verify'], ['open_finding', 'repair']]);
      assert(read().completionBlocking[0].detail.includes(SOURCE_KEPT) && read().completionBlocking[0].detail.includes(GAP.problem));

      verified(unit, 'closed', [first], ['testing'], { openDefects: [GAP, DEFECT], review: { coverage, closed: [0, 1] } });
      assert.equal(read().completionEligible, true, read().reasons.join('\n'));

      write(path.join(root, 'src/index.ets'), 'export const target = "NextPage";\n');
      const owed = read().qualityDefects!;
      assert.deepEqual(owed.map(item => ({ ...item, evidence: [] })), [GAP], 'the requirement is owed again; the closed counterexample is not');
      assert(owed[0].evidence.some(item => item.endsWith('/closed/construction-output.txt')), 'the earlier closing judgment stays available');
      const second = promised();
      verified(unit, 'still-owed', [second], ['testing'], { openDefects: owed, review: { coverage, open: [0] } });
      assert.equal(read().qualityDefects!.length, 1);
      assert.equal(read().completionEligible, false);
      verified(unit, 'next-candidate', [second], ['testing'], { openDefects: owed, review: { coverage, closed: [0] } });
      assert.deepEqual(read().qualityDefects, []);
      assert.equal(read().completionEligible, true, read().reasons.join('\n'));
    }, [], SOURCE);
  },
}, {
  name: 'an author unable to supply one observation leaves the repairable half of a compound criterion with the author',
  async body() {
    const missing = (actual: string, author_action: boolean) => JSON.stringify({ results: [{ expectation: 0, status: 'missing_evidence',
      actual, evidence: [], author_action }] });
    const cannot = JSON.stringify({ verify: [0], cannot_continue: [{ expectation: 0, attempted: '向机房请求设备', reason: '当前没有获准的设备' }] });
    const pending = ['{}', missing('筛选未保留，且缺设备取图', true), cannot];
    const options = { promises: { items: [CORRECTED], sourceText: SOURCE }, construction: { requestedTools: [] } };
    const round = await verifierRound([...pending, missing('筛选未保留，继续核对并修正筛选逻辑', true)], true, {}, options);
    assert.equal(round.calls[3].label, 'work-unit-verifier');
    assert.match(round.calls[3].prompt, /向机房请求设备/);
    assert.equal(round.calls[4].label, 'work-unit-author');
    assert.equal((round.calls[4].material as { feedback: WorkUnitEvidenceResult[] }).feedback[0].actual, '筛选未保留，继续核对并修正筛选逻辑');
    const limitation = missing('只缺设备，由机房提供后继续取当前界面', false);
    const blocked = await verifierRound([...pending, limitation, '{}', limitation], true, {}, options);
    assert.match(blocked.calls[4].prompt, /由机房提供后继续取当前界面/);
    assert.match(blocked.outcome.detail, /由机房提供后继续取当前界面/);
  },
}];

const toolRecoveryCases = [{
  name: 'a new explicitly selected UT obtains fresh evidence after the latest native Error and keeps successful and same-call reuse',
  async body() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-ut-select-')));
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const { spawnHeadlessChild } = native;
    const { PassThrough } = require('node:stream') as typeof import('node:stream');
    let spawns = 0;
    try {
      const source = 'src/example/record.ts', tests = ['src/example/first.test.ts', 'src/example/second.test.ts'];
      write(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Record',
        project_profile: { name: 'generic' }, architecture: oneLayer() }));
      for (const file of [source, ...tests]) write(path.join(root, file), 'export const current = true;');
      const unit = run(root, 'record-tool', 'root-1');
      const frameworkRoot = resolveProbeFrameworkRoot(root);
      const history = () => loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
      const candidate = captureWorkUnitCandidate(root, unit.feature, unit.runId, tests);
      const targets = [source];
      const tool = { operation: 'ut' as const, test_targets: tests };
      const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
      const input = { projectRoot: root, frameworkRoot, runDir: unit.dir, feature: unit.feature, runId: unit.runId,
        targets, candidate, candidateInputs: tests, allowed: ['ut'] as const, tool, history, emit: unit.emit };
      const result = (id: string, failure: number, error: number, selected = tests) => {
        const dir = workUnitToolDir(root, unit.feature, unit.runId, 'ut', id);
        const passed = selected.length - failure - error;
        const verdict = failure || error ? 'FAIL' : 'PASS';
        const nativeSummary = { total: selected.length, failure, error, passed };
        const observed = path.join(dir, 'ut-result.records.json');
        const data = JSON.stringify({ testResult: { native_summary: nativeSummary } });
        write(observed, data);
        const request_evidence = [{ path: rel(observed), sha256: digest(data) }];
        const reportPath = path.join(dir, 'script-report.json');
        const inputs = readRequestExecutionInputs(root, frameworkRoot, 'ut', [source, ...selected])!;
        const content = JSON.stringify({ subject: 'request', phase: 'ut', request_sha256: id, summary: { verdict },
          targets: [source, ...selected], execution_inputs: inputs, checks: [
            { id: 'request_ut_native', status: verdict, details: verdict, structured: { request_ut_native_summary: nativeSummary } },
            { id: 'request_test_execution', status: verdict, details: `total=${selected.length}, failed=${failure + error}`,
              structured: { request_evidence } },
          ] });
        write(reportPath, content);
        write(path.join(dir, 'summary.json'), JSON.stringify({ subject: 'request', phase: 'ut', request_sha256: id, verdict,
          evidence: { script_report: rel(reportPath), script_report_sha256: digest(content), native: request_evidence } }));
        return { dir, inputs, stdout: JSON.stringify({ subject: 'request', request_sha256: id, report: reportPath, verdict }) };
      };
      const settle = async (id: string, failure: number, error: number) => {
        const { dir, inputs, stdout } = result(id, failure, error);
        write(path.join(dir, 'invocation.log'), stdout);
        const common = { phase: 'ut', invoke_id: id };
        unit.emit({ ...common, type: 'harness_start', work_unit_evidence_tool: 'ut', candidate_sha256: candidate,
          work_unit_subject: { targets, tests, selection: tool, execution_inputs: inputs } });
        unit.emit({ ...common, type: 'agent_process_settled', exit_code: failure || error ? 1 : 0 });
        return runWorkUnitTool({ ...input, invokeId: id });
      };
      Object.assign(native, { spawnHeadlessChild: (_plan: unknown, _cwd: string, opts: { extraEnv: Record<string, string> }) => {
        spawns++;
        const { invokeId } = JSON.parse(opts.extraEnv.MAISON_WORK_UNIT_TOOL);
        const { stdout } = result(invokeId, 0, 0, invokeId === 'subset' ? tests.slice(0, 1) : tests);
        const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
        queueMicrotask(() => {
          child.stdout.end(stdout);
          child.stderr.end();
          child.emit('exit', 0, null);
          child.emit('close', 0, null);
        });
        return child;
      } });
      assert((await settle('old-pass', 0, 0)).successful);
      const error = await settle('actual-error', 0, 1);
      assert(error.executed && !error.successful);
      assert.equal((await runWorkUnitTool({ ...input, invokeId: 'actual-error', explicitSelection: true })).invoke_id, error.invoke_id);
      assert.equal((await runWorkUnitTool({ ...input, invokeId: 'automatic-check' })).invoke_id, error.invoke_id);
      assert.equal((await runWorkUnitTool({ ...input, invokeId: 'unavailable', allowed: [], explicitSelection: true })).executed, false);
      assert.equal((await runWorkUnitTool({ ...input, invokeId: 'expired', deadline: '2000-01-01T00:00:00Z', explicitSelection: true })).executed, false);
      assert.equal(spawns, 0);
      const fresh = await runWorkUnitTool({ ...input, invokeId: 'new-explicit', explicitSelection: true });
      assert(fresh.successful);
      assert.equal(fresh.invoke_id, 'new-explicit');
      assert.equal((await runWorkUnitTool({ ...input, invokeId: 'reuse-good', explicitSelection: true })).invoke_id, fresh.invoke_id);
      const mixed = await settle('mixed-failure', 1, 1);
      assert.equal((await runWorkUnitTool({ ...input, invokeId: 'keep-mixed', explicitSelection: true })).invoke_id, mixed.invoke_id);
      const subset = await runWorkUnitTool({ ...input, invokeId: 'subset', explicitSelection: true,
        tool: { operation: 'ut', test_targets: tests.slice(0, 1) } });
      assert(subset.successful);
      assert.equal(subset.invoke_id, 'subset');
      assert.equal(spawns, 2);
      assert(history().some(event => event.type === 'harness_end' && event.invoke_id === 'actual-error'
        && event.work_unit_tool_result?.successful === false));
    } finally {
      Object.assign(native, { spawnHeadlessChild });
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
}, {
  name: 'cancelled tool without a native exit returns and unfenced recovery keeps its original invocation pending',
  async body() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-tool-held-exit-')));
    const invoke = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const { spawnHeadlessChild, createChildSettleWaiter } = invoke;
    const controller = new AbortController();
    let spawns = 0;
    try {
      write(path.join(root, 'src/index.ets'), 'export const value = 1;');
      const unit = run(root, 'held-tool', 'root-1');
      const history = () => loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
      Object.assign(invoke, {
        spawnHeadlessChild: () => { spawns++; queueMicrotask(() => controller.abort()); return new EventEmitter(); },
        createChildSettleWaiter: (child: Parameters<typeof createChildSettleWaiter>[0], options: Parameters<typeof createChildSettleWaiter>[1]) =>
          createChildSettleWaiter(child, { ...options, forceSettleAfterKillMs: 10 }),
      });
      const input = { projectRoot: root, frameworkRoot: resolveProbeFrameworkRoot(root), runDir: unit.dir, feature: unit.feature, runId: unit.runId,
        targets: ['src/index.ets'], allowed: ['compile'] as const, candidate: captureWorkUnitCandidate(root, unit.feature, unit.runId),
        invokeId: 'original-tool', tool: { operation: 'compile' as const }, history, emit: unit.emit };
      const stopped = await runWorkUnitTool({ ...input, signal: controller.signal });
      assert.equal(stopped.pending, true);
      assert.equal(stopped.successful, false);
      assert(!history().some(event => event.type === 'agent_process_settled' || event.type === 'harness_end'));
      const resumed = await runWorkUnitTool({ ...input, invokeId: 'retry-tool' });
      assert.equal(resumed.pending, true);
      assert.equal(resumed.invoke_id, stopped.invoke_id);
      assert.equal(spawns, 1);
    } finally {
      Object.assign(invoke, { spawnHeadlessChild, createChildSettleWaiter });
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  },
}, {
  name: 'the verifier consumes installed-package evidence only from its signed device call',
  async body() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-installed-result-')));
    try {
      const source = 'src/index.ets', originRequest = 'doc/original-request.json';
      write(path.join(root, source), 'export const result = true;');
      write(path.join(root, originRequest), '{}');
      write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'entry', srcPath: './src' }] }));
      const unit = run(root, 'demo-feature', 'installed-review', undefined, true, ['testing']);
      const frameworkRoot = resolveProbeFrameworkRoot(root), targets = [source];
      const history = () => loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
      const candidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const execution_inputs = readRequestExecutionInputs(root, frameworkRoot, 'testing', targets);
      assert(execution_inputs);
      const rel = (file: string) => path.relative(root, file).split(path.sep).join('/');
      const tool = { operation: 'testing' as const };
      const installedTarget = { bundle: 'example.demo', device: 'observed-device' };
      const evidence = JSON.stringify({ schema_version: '1.0', outcome: 'success', inputs: {
        device: 'observed-device', hap_sha256_full: 'a'.repeat(64), flags: ['bundle=example.demo'],
      } });
      const observed = path.join(workUnitToolDir(root, unit.feature, unit.runId, 'testing', 'own'), 'native', 'execution-key.json');
      write(observed, evidence);
      const localPackage = 'build/other.hap';
      write(path.join(root, localPackage), 'unrelated local package');
      for (const invokeId of ['own', 'wrong-call']) {
        const dir = workUnitToolDir(root, unit.feature, unit.runId, 'testing', invokeId);
        const originals = [{ path: rel(observed), sha256: digest(evidence) }];
        const report = { subject: 'request', phase: 'testing', request_sha256: 'test-request', request_file: rel(path.join(dir, 'request.json')),
          summary: { verdict: 'PASS' }, targets, execution_inputs, checks: [{ id: 'request_test_execution', status: 'PASS',
            details: 'total=1, failed=0', structured: { request_evidence: originals } }], ...(invokeId === 'wrong-call'
            ? { execution_artifact: { path: localPackage, module: 'entry', sha256: digest('unrelated local package') } } : {}) };
        const body = JSON.stringify(report), reportPath = path.join(dir, 'script-report.json');
        write(path.join(dir, 'request.json'), JSON.stringify({ phase: 'testing', origin_request: originRequest }));
        write(reportPath, body);
        write(path.join(dir, 'summary.json'), JSON.stringify({ subject: 'request', phase: 'testing', request_sha256: report.request_sha256,
          verdict: 'PASS', evidence: { script_report: rel(reportPath), script_report_sha256: digest(body), native: originals } }));
        write(path.join(dir, 'invocation.log'), JSON.stringify({ subject: 'request', report: reportPath, request_sha256: report.request_sha256, verdict: 'PASS' }));
        unit.emit({ type: 'harness_start', phase: 'testing', work_unit_evidence_tool: 'testing', invoke_id: invokeId, candidate_sha256: candidate,
          work_unit_subject: { origin_request: originRequest, installed_target: installedTarget, targets, tests: [], selection: tool, execution_inputs } });
        const result = await runWorkUnitTool({ projectRoot: root, frameworkRoot, runDir: unit.dir, feature: unit.feature, runId: unit.runId,
          originRequest, installedTarget, targets, allowed: ['testing'], candidate, invokeId, tool, history, emit: unit.emit });
        assert.equal(result.successful, invokeId === 'own');
        assert.equal(result.executed, invokeId === 'own');
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  },
}, {
  name: 'a tool gap reports the actual cause, who can supply it and the resume point on the requirement home',
  async body() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-tool-gap-')));
    try {
      const source = 'src/index.ets';
      write(path.join(root, source), 'export const result = true;');
      write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'fixture' }] }, modules: [{ name: 'entry', srcPath: './src' }] }));
      run(root, 'demo-feature', 'gap', undefined, false);
      const unit = run(root, 'demo-feature', 'gap-run');
      const operation = 'compile', invokeId = 'gap-tool';
      const frameworkRoot = resolveProbeFrameworkRoot(root), targets = [source];
      const candidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const execution_inputs = readRequestExecutionInputs(root, frameworkRoot, operation, targets);
      assert(execution_inputs);
      const dir = workUnitToolDir(root, unit.feature, unit.runId, operation, invokeId);
      const tool = { operation } as const;
      unit.emit({ type: 'harness_start', phase: operation, work_unit_evidence_tool: operation, invoke_id: invokeId, candidate_sha256: candidate,
        work_unit_subject: { targets, tests: [], selection: tool, execution_inputs } });
      unit.emit({ type: 'agent_process_settled', phase: operation, invoke_id: invokeId, exit_code: 1 });
      write(path.join(dir, 'compile-report.json'), JSON.stringify({ targets, execution_inputs, execution: { executed: false, exitCode: 1 },
        checks: [{ id: 'compiler_not_ready', status: 'FAIL', severity: 'BLOCKER', failure_kind: 'capability_missing', blocking_class: 'externalBlocked',
          details: '配置的编译器路径不可读', suggestion: '恢复编译器路径后重跑' }] }));
      write(path.join(dir, 'invocation.log'), JSON.stringify({ target: 'project', reportDir: dir, executed: false, exitCode: 1, status: 'FAIL' }, null, 2));
      const actual = await runWorkUnitTool({ projectRoot: root, frameworkRoot, runDir: unit.dir, feature: unit.feature, runId: unit.runId,
        targets, allowed: [operation], candidate, invokeId, tool, history: () => loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl')), emit: unit.emit });
      assert.match(actual.detail, /编译器路径不可读.*执行环境负责人可补.*续点 compile compiler_not_ready.*恢复编译器路径后重跑.*compile-report\.json/);
      const home = refreshRequirementHome(root, unit.feature);
      assert(home);
      const page = fs.readFileSync(home, 'utf8');
      assert.match(page, /\[gap-run-gap-tool\][^\n]*\| Goal gap-run \|/);
      assert.match(page, /配置的编译器路径不可读.*执行环境负责人可补.*续点 compile compiler_not_ready.*compile-report\.json/);
      assert.equal(actual.executed, false);
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  },
}, {
  name: 'a pending work-unit tool reconciles its own finished report, waits for unknown ownership, and retries a settled interruption under a new number',
  async body() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-tool-recovery-')));
    try {
      write(path.join(root, 'src/index.ets'), 'export const result = true;');
      write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
      const unit = run(root, 'demo-feature', 'root-1');
      const frameworkRoot = resolveProbeFrameworkRoot(root);
      const history = () => loadAuthoritativeEvents(path.join(unit.dir, 'events.jsonl'));
      const candidate = captureWorkUnitCandidate(root, unit.feature, unit.runId);
      const targets = ['src/index.ets'];
      const tool = { operation: 'compile' as const };
      const execution_inputs = readRequestExecutionInputs(root, frameworkRoot, tool.operation, targets);
      assert(execution_inputs);
      const first = { projectRoot: root, frameworkRoot, runDir: unit.dir, feature: unit.feature, runId: unit.runId,
        targets, allowed: ['compile', 'testing'] as const, candidate, invokeId: 'compile-first', tool, history, emit: unit.emit };
      unit.emit({ type: 'harness_start', phase: 'compile', work_unit_evidence_tool: 'compile', candidate_sha256: candidate, invoke_id: first.invokeId,
        work_unit_subject: { targets, tests: [], selection: tool, execution_inputs } });
      assert.equal((await runWorkUnitTool(first)).pending, true);
      assert(!history().some(event => event.type === 'harness_end'));

      const directory = workUnitToolDir(root, unit.feature, unit.runId, 'compile', first.invokeId);
      write(path.join(directory, 'compile-report.json'), JSON.stringify({ targets, execution_inputs, execution: { executed: true, exitCode: 0 } }));
      write(path.join(directory, 'invocation.log'), JSON.stringify({ target: 'project', reportDir: directory, executed: true, exitCode: 0, status: 'PASS' }, null, 2));
      const containment = require('../../scripts/utils/goal-containment-reconcile') as typeof import('../../scripts/utils/goal-containment-reconcile');
      const classify = containment.classifyGuardianBinding;
      unit.emit({ type: 'agent_process_bound', phase: 'compile', invoke_id: first.invokeId, pid: 123, started_at_ms: 999, executable: 'fixture-process', token: first.invokeId });
      let replayed: WorkUnitToolObservation;
      try {
        Object.assign(containment, { classifyGuardianBinding: (binding: Parameters<typeof classify>[0]) => ({ kind: 'guardian_alive_matching', bound: binding, note: 'fake living process' }) });
        const returned = runWorkUnitTool({ ...first, invokeId: 'new-selection-same-inputs' });
        assert(!history().some(event => event.type === 'harness_end'), 'a complete-looking log does not close a confirmed living process');
        unit.emit({ type: 'agent_process_settled', phase: 'compile', invoke_id: first.invokeId, exit_code: 0 });
        replayed = await returned;
      } finally { Object.assign(containment, { classifyGuardianBinding: classify }); }
      assert.equal(replayed.successful, true);
      assert.equal(replayed.invoke_id, first.invokeId);
      assert.equal((await runWorkUnitTool({ ...first, invokeId: 'third-selection-same-inputs' })).invoke_id, first.invokeId);
      assert.equal(history().filter(event => event.type === 'harness_start').length, 1);

      const second = { ...first, invokeId: 'testing-first', tool: { operation: 'testing' as const } };
      unit.emit({ type: 'harness_start', phase: 'testing', work_unit_evidence_tool: 'testing', candidate_sha256: candidate, invoke_id: second.invokeId,
        work_unit_subject: { targets, tests: [], selection: second.tool } });
      unit.emit({ type: 'agent_process_settled', phase: 'testing', invoke_id: second.invokeId, exit_code: null });
      const retry = await runWorkUnitTool(second);
      assert.equal(retry.invoke_id, 'testing-first-2', 'provider preflight is checked under a new attempt number');
      assert.match(retry.detail, /需要当前原请求/);
      const reconciled = history().find(event => event.type === 'harness_end' && event.invoke_id === second.invokeId);
      assert.equal(reconciled?.interrupted, true);
      assert.match(reconciled?.work_unit_tool_result?.detail ?? '', /已退出.*无可采信结果/);
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  },
}];

export async function runAll() {
  const outcomes = [];
  for (const { name, body } of [...cases, ...cases4688, ...cases0dad, ...correctionCases, ...toolRecoveryCases]) {
    const end = beginUnitCase(name);
    if (!end) { outcomes.push(discoveryResult(name)); continue; }
    try { await body(); outcomes.push({ name, ok: true }); }
    catch (error) { outcomes.push({ name, ok: false, error: (error as Error).stack ?? String(error) }); }
    finally { end(); }
  }
  return outcomes;
}
