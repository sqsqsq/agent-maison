import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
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
import { writeCanonicalComponentClosure } from '../../scripts/check-component-closure';
import { assessFeature } from '../../scripts/utils/feature-assessment';
import { readFreshNextOrRecompute } from '../../scripts/utils/assess';
import { independentCallFailure, initialDesignDeliveryLines, projectInitialDesignDelivery, writeInitialDesignGoalReport } from '../../scripts/utils/initial-design-delivery';
import { capturePhaseInvocationSnapshot, invocationWriteConflicts, phaseWriteWindows } from '../../scripts/utils/phase-write-boundary';
import { STEPS_FILE_CONTRACT } from '../../scripts/utils/adhoc-derive-helpers';
import { namedStepReportDir } from '../../scripts/utils/standalone-report-dir';
import { isInitialDesignManifest, loadGoalRunManifestFromRun } from '../../scripts/utils/goal-manifest';
import type { IndependentDesignComparison } from '../../scripts/utils/independent-request-observations';
import { readRequestExecutionInputs } from '../../scripts/utils/request-execution-inputs';
import { issuedToolOutputs, requestedUnitTestWrites, unitTestModules, workUnitToolCurrent, workUnitToolDir, type WorkUnitToolObservation, type WorkUnitToolOperation } from '../../scripts/utils/work-unit-tools';
import { extractDerivedPlanCases, parsePlannedStepsFromCell, renderRequestDevicePlan, requestDevicePlanProblems } from '../../scripts/utils/derived-hylyre-plan';
import { inspectCompletionRecord, resolveCompletionDisposition } from '../../scripts/utils/verify-feature-completion';
import { captureWorkUnitCandidate, readWorkUnitAuthorityObservations, readWorkUnitCompletion, readWorkUnitExpectations, type QualityDefect, type WorkUnitEvidenceResult, type WorkUnitExpectation } from '../../scripts/utils/work-unit-completion';
import { refreshRequirementHome, requirementHomePath } from '../../scripts/utils/requirement-home';
import { runWorkUnitConstruction } from '../../scripts/utils/work-unit-construction';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import type { CaseResultV1 } from '../../scripts/utils/hylyre-result-protocol';
import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import { fixture as typedBlueprintFixture } from './blueprint-skill-projection.unit.test';
import { configureFeature } from './component-closure.unit.test';
import * as closureChecks from '../fixtures/component-blueprint/valid/test/ledger/closure.test';

const OBSERVATIONS = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
const EXPECTED: WorkUnitExpectation = {
  source_ref: 'doc/requirement.md#failure', initial_state: '已有卡', action: '触发失败并点完成', expected_result: '显示 AddCardEntryPage',
  close_condition: '一次完成看到添加卡片页，再返回到首页，原卡仍在',
};
const SEARCH: WorkUnitExpectation = { ...EXPECTED, source_ref: 'doc/requirement.md#search', action: '输入关键词', expected_result: '显示匹配项' };
const COMBINATION: WorkUnitExpectation = { ...EXPECTED, source_ref: 'doc/requirement.md#combination', action: '跨单元打开列表并实际添加卡片' };

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function digest(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

function run(root: string, feature: string, runId: string, origin?: { feature: string; run_id: string }, started = true) {
  const dir = featureFilePath(root, feature, `goal-runs/${runId}`);
  const rel = path.relative(root, dir).replace(/\\/g, '/');
  write(path.join(dir, 'manifest.json'), JSON.stringify({
    feature, run_id: runId, report_dir: rel, requirement: EXPECTED.expected_result, adapter: 'codex', created_at: '2026-12-06T00:00:00Z',
    ...(origin ? { delivery_origin: origin } : { initial_design: { completion_target: 'feature', requested_results: [EXPECTED.expected_result], requested_phases: [] } }),
  }));
  write(path.join(dir, 'events.jsonl'), '');
  const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify({
    ts: '2026-12-06T00:00:00Z', run_id: runId, ...event,
  }) + '\n');
  emit({ type: 'run_start', dry_run: false });
  if (started) emit({ type: 'work_unit_start', phase: 'work-unit-author' });
  return { root, feature, runId, dir, emit, tools: new Map<string, WorkUnitToolObservation>() };
}

function counterpart(unit: ReturnType<typeof run>, invokeId: string, operation: 'compile' | 'ut' | 'testing', actual: string | object,
  successful = true, targets = ['src/index.ets'], packageFile?: string, authority?: {
    plan?: string; tests?: string[]; checks(original: string): object[];
  }, texts?: Record<string, string>) {
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId);
  const locator = path.relative(unit.root, path.join(workUnitToolDir(unit.root, unit.feature, unit.runId, operation, invokeId), 'actual.json')).split(path.sep).join('/');
  const bytes = JSON.stringify(typeof actual === 'string' ? { observation: actual } : actual);
  write(path.join(unit.root, locator), bytes);
  const binding = readRequestExecutionInputs(unit.root, resolveProbeFrameworkRoot(unit.root), operation, targets);
  assert(binding, `no actual execution inputs for ${operation}: ${targets.join(', ')}`);
  const common = { invoke_id: invokeId, phase: operation, candidate_sha256: candidate, work_unit_evidence_tool: operation };
  const inputs = authority?.plan ? [{ path: authority.plan, sha256: digest(fs.readFileSync(path.join(unit.root, authority.plan))) }] : [];
  unit.emit({ type: 'harness_start', ...common, ...(authority ? { work_unit_subject: {
    inputs, tests: authority.tests ?? [], selection: { test_plan: authority.plan },
  } } : {}) });
  const tool = { operation, invoke_id: invokeId, executed: true, successful, conclusive_failure: !successful, detail: bytes,
    evidence: [{ path: locator, sha256: digest(bytes) }, ...inputs], observations: [{ path: locator, sha256: digest(bytes) }], binding: { targets, execution_sha256: binding.sha256,
      ...(packageFile ? { artifacts: [{ path: packageFile, sha256: digest(fs.readFileSync(path.join(unit.root, packageFile))) }] } : {}) },
  };
  if (authority) {
    const report = path.posix.join(path.posix.dirname(locator), 'script-report.json');
    const content = JSON.stringify({ checks: authority.checks(locator) });
    write(path.join(unit.root, report), content);
    tool.evidence.push({ path: report, sha256: digest(content) });
  }
  // Text originals the tool left beside its report, such as each case's tab-separated list of the screen texts.
  for (const [name, content] of Object.entries(texts ?? {})) {
    const file = path.posix.join(path.posix.dirname(locator), name);
    write(path.join(unit.root, file), content);
    tool.evidence.push({ path: file, sha256: digest(content) });
    tool.observations.push({ path: file, sha256: digest(content) });
  }
  unit.tools.set(invokeId, tool);
  unit.emit({ type: 'harness_end', ...common, work_unit_tool_result: tool });
  return locator;
}

function verified(unit: ReturnType<typeof run>, id: string, results: WorkUnitEvidenceResult[], operations: string[] = ['testing'], options?: {
  expected?: WorkUnitExpectation[]; untrustedEventRows?: WorkUnitEvidenceResult[]; copyInsteadOfNative?: WorkUnitEvidenceResult[];
  review?: object; openDefects?: QualityDefect[];
}): void {
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId);
  const expected = options?.expected ?? readWorkUnitExpectations(unit.root, unit.feature, unit.runId).expectations;
  const encoded = (rows: WorkUnitEvidenceResult[]) => JSON.stringify({ results: rows.map(result => ({ ...result,
    expectation: expected.findIndex(item => item.action === result.expectation.action),
  })), ...(options?.review ? { review: options.review } : {}) });
  const phase = 'work-unit-verifier';
  const requestPath = `phases/${phase}/${id}/request-e1.json`;
  const request = JSON.stringify({ invoke_id: id, context: {
    feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase, adapter: 'codex',
    workInput: { material: { segments: [{ candidate_sha256: candidate, required_operations: operations, expectations: expected, tools: [...unit.tools.values()],
      ...(options?.openDefects ? { open_defects: options.openDefects } : {}) }] } },
  }, write_boundary: { executionRole: 'verifier' } });
  write(path.join(unit.dir, requestPath), request);
  unit.emit({ type: 'agent_invoke_start', phase, invoke_id: id, handoff_request: { path: requestPath, sha256: digest(request) } });
  unit.emit({ type: 'agent_invoke_end', phase, invoke_id: id, provider_session_id: `native-independent-${id}`, status: 'passed',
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
  ownership: IndependentDesignComparison['ownership'] = []): void {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-work-unit-proof-')));
  const expectationReader = OBSERVATIONS.readIndependentRequestExpectations;
  const comparisonReader = OBSERVATIONS.readIndependentDesignComparison;
  try {
    Object.assign(OBSERVATIONS, {
      readIndependentRequestExpectations: () => ({ items, sources: [], interpretations: [], invokeId: 'request-proof', providerSessionId: 'independent-source' }),
      readIndependentDesignComparison: () => ({ ownership, findings: [] }),
    });
    write(path.join(root, 'doc/requirement.md'), items.map(item => item.expected_result).join('\n'));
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

const assemblyPlan = 'test/ledger/assembly-plan.md';
const alternateAssemblyPlan = 'test/ledger/alternate-plan.md';
const caseIds = new Map(Object.keys(closureChecks).map((name, index) => [name, `TC-${String(index + 1).padStart(3, '0')}`]));

function replaceAssemblyRefs(value: string): string {
  return value.replace(/test\/ledger\/closure\.test\.ts#(\w+)/g, (match, name) => caseIds.has(name) ? `${assemblyPlan}#${caseIds.get(name)}` : match);
}

function typedAssembly(root: string) {
  const fixture = typedBlueprintFixture(root);
  const blueprint = 'ledger-app-blueprint';
  for (const id of ['ledger-recovery', 'ledger-summary']) fs.unlinkSync(path.join(root, 'doc/features', blueprint, id, 'change-unit.yaml'));
  const artifact = (id: string) => loadCanonicalChangeUnit(root, blueprint, id);
  configureFeature(root, artifact('ledger-refresh'));
  const projected = YAML.parse(fs.readFileSync(featureFilePath(root, fixture.feature, 'contracts.yaml'), 'utf8'));
  const design = YAML.parse(fs.readFileSync(fixture.blueprintFile, 'utf8'));
  const runtime = design.design_views.find((view: { view_id: string }) => view.view_id === 'runtime');
  runtime.runtime_data_flows[0].contracts = { state_management: projected.state_management.map(({ design_ref: _ref, ...row }: Record<string, unknown>) => row) };
  delete design.review_summary.questioning;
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
  for (const id of ['ledger-refresh', 'ledger-consumer']) {
    configureFeature(root, artifact(id));
    const file = featureFilePath(root, deriveChangeUnitFeatureId(blueprint, id), 'contracts.yaml');
    write(file, replaceAssemblyRefs(fs.readFileSync(file, 'utf8')));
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
      assert.equal(inspectCompletionRecord({ projectRoot: root, feature: unit.feature, expectedChain: [], expectedTrack: '' }).verdict, 'VALID');
      assert.equal(resolveCompletionDisposition({ projectRoot: root, feature: unit.feature, runId: unit.runId, chain: [] }).completionEligible, true);
      assert.equal(readFreshNextOrRecompute({ projectRoot: root, feature: unit.feature }).result.feature_completion, 'VALIDATED');

      write(path.join(root, packageFile), 'different package bytes with the same path');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.workUnitResults[0].status, 'missing_evidence');
      write(path.join(root, packageFile), 'original installed package bytes');
      write(path.join(root, original), 'stale or replaced device original');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.workUnitResults[0].status, 'missing_evidence');
      assert.equal(readFreshNextOrRecompute({ projectRoot: root, feature: unit.feature }).result.feature_completion, null);
    });
  },
}, {
  name: 'an independent wrong-page observation remains a concrete counterexample and duplicate closure cannot reopen a fact',
  body() {
    room([EXPECTED, SEARCH], root => {
      const unit = run(root, 'open-card', 'root-1');
      const trace = counterpart(unit, 'same-run', 'testing', { steps: [
        { title: 'Select a bank' }, { title: 'AddCardEntryPage' }, { title: 'Open failure result' }, { title: 'AddBankCardPage' },
      ] });
      const search = counterpart(unit, 'search-pass', 'testing', 'matching bank found');
      const oldGreen = proven(EXPECTED, [fact(trace, '/steps/1/title')]);
      verified(unit, 'green', [oldGreen, proven(SEARCH, [fact(search)])]);
      verified(unit, 'repeat', [{ ...proven(EXPECTED, []), status: 'missing_evidence', actual: 'rewording without another observation' }]);
      verified(unit, 'same-observation-relabeled', [{ ...oldGreen, status: 'counterexample', actual: 'same step and observed title, relabeled' }]);
      const dispositions = () => readWorkUnitCompletion(root, unit.feature)!.workUnitResults.map(item => item.status);
      assert.deepEqual(dispositions(), ['satisfied', 'satisfied']);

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
      verified(unit, 'screenshot', [proven(EXPECTED, [fact(trace, '/artifacts/0')])]);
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
      verified(unit, 'wrong-byte-count', [proven(EXPECTED, [fact(realLengthTrace, '/artifacts/0/path')])]);
      assert.equal(read().workUnitResults[0].status, 'missing_evidence');

      const other = run(root, 'demo-hint', 'root-2');
      const hinted = counterpart(other, 'hinted', 'testing', { title: 'AddCardEntryPage', artifacts: [{ ...descriptor, path: 'missing/none.png' }] });
      verified(other, 'title-and-unread-screenshot', [proven(EXPECTED, [fact(hinted, '/title'), fact(hinted, '/artifacts/0')])]);
      const withHint = readWorkUnitCompletion(root, other.feature)!.workUnitResults[0];
      assert.equal(withHint.status, 'satisfied', 'one readable direct original carries the claim (plan 0dad87e7 §3.5)');
      assert.match(withHint.actual, /未读回的辅助引用，仅作提示/, 'the unread screenshot stays a hint');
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
        { ...proven(SEARCH, []), required_tools: ['compile'] }], ['compile', 'ut']);
      assert.deepEqual(readWorkUnitCompletion(root, unit.feature)?.workUnitResults.map(item => item.status), ['satisfied', 'missing_evidence']);
      verified(unit, 'separate-observations', [proven(staticPromise, [fact('src/index.ets', declaration)]),
        { ...proven(SEARCH, [fact(execution)]), required_tools: ['unit'] }], ['compile', 'ut']);
      const completed = readWorkUnitCompletion(root, unit.feature)!;
      assert.deepEqual(completed.workUnitResults.map(item => item.status), ['satisfied', 'satisfied']);
      assert.equal(completed.completionEligible, true);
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
      assert.equal(read(), before);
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
      counterpart(unit, 'compile', 'compile', 'build passed');
      assert.match(readWorkUnitCompletion(root, unit.feature)!.reasons.join('\n'), /当前候选的 ut/);
      counterpart(unit, 'ut', 'ut', 'required specific test passed');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, true);
      write(path.join(root, 'src/index.ets'), 'export const target = "different candidate";\n');
      assert.equal(readWorkUnitCompletion(root, unit.feature)?.completionEligible, false);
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
      verified(unit, 'ut-proof', [proven(EXPECTED, [fact(tool, '/testResult/total')])], ['ut']);
      const result = readWorkUnitCompletion(root, unit.feature)!;
      assert.equal(result.completionEligible, true);
      assert.deepEqual(readWorkUnitAuthorityObservations(root, unit.feature, unit.runId, result.workUnitResults),
        [{ operation: 'ut', inputPath: sameName, caseId: 'verifyConsumerRefresh' }]);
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
      verified(parent, 'same-case-of-other-file', [proven(COMBINATION, evidence(otherPlan))]);
      assert.equal(readWorkUnitCompletion(root, blueprint, parent.runId)?.completionEligible, false);
      let closure = writeCanonicalComponentClosure(root, blueprint);
      assert.equal(closure.closure.verdict, 'FAIL');
      assert(closure.issues.some(issue => issue.id === 'component_closure_runtime_edge_evidence_missing'));

      const trace = observe('current-assembly', assemblyPlan);
      const good = evidence(trace);
      const requiredCase = caseIds.get('verifyConsumerRefresh');
      const missing = good.filter((_, index) => nativeCases[index].id !== requiredCase);
      verified(parent, 'incomplete-assembly', [proven(COMBINATION, missing)]);
      assert.equal(readWorkUnitCompletion(root, blueprint, parent.runId)?.completionEligible, false);
      closure = writeCanonicalComponentClosure(root, blueprint);
      assert.equal(closure.closure.verdict, 'FAIL');
      assert(closure.issues.some(issue => issue.id === 'component_closure_runtime_edge_evidence_missing'));
      const corrupt = nativeCases.map(item => item.id === requiredCase ? { ...item, verification: 'inconclusive' as const } : item);
      const projectedPositive = observe('display-pass-only', assemblyPlan, corrupt);
      verified(parent, 'localized-display-alone', [proven(COMBINATION, evidence(projectedPositive))]);
      assert.equal(writeCanonicalComponentClosure(root, blueprint).closure.verdict, 'FAIL');
      verified(parent, 'complete-assembly', [proven(COMBINATION, good)]);
      closure = writeCanonicalComponentClosure(root, blueprint);
      assert.notEqual(closure.closure.verdict, 'FAIL', closure.issues.map(issue => `[${issue.id}] ${issue.message}`).join('\n'));
      assert.equal(readWorkUnitCompletion(root, blueprint, parent.runId)?.completionEligible, true);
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
  /** The n-th author call's (1-based) return refused for its writes, with the refusal text. */
  authorRefused?: Record<number, string>;
  /** Reads the finished room before it is removed. */
  after?: (root: string, unit: ReturnType<typeof run>) => void;
} = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-work-unit-verifier-')));
  const reader = OBSERVATIONS.readIndependentRequestExpectations;
  Object.assign(OBSERVATIONS, { readIndependentRequestExpectations: () => ({ items: [EXPECTED], sources: [], interpretations: [], invokeId: 'request-proof', providerSessionId: 'independent-source' }) });
  try {
    write(path.join(root, 'doc/requirement.md'), EXPECTED.expected_result);
    write(path.join(root, 'src/index.ets'), 'export const target = "PageB";\n');
    write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'module', srcPath: './src' }] }));
    for (const [file, content] of Object.entries(files)) write(path.join(root, file), content);
    const unit = run(root, 'demo-feature', 'root-1');
    const ledger = path.join(unit.dir, 'events.jsonl');
    const calls: Array<{ label: string; prompt: string; session?: string; material?: unknown }> = [];
    const ran: WorkUnitToolOperation[] = [];
    let authors = 0;
    const invoke = async (label: 'work-unit-author' | 'work-unit-verifier', prompt: string, material: unknown, session?: string) => {
      calls.push({ label, prompt, session, material });
      const id = `${label}-i${calls.length}`;
      const author = label === 'work-unit-author' ? ++authors : 0;
      const written = author ? options.authorWrites?.[author] : undefined;
      const refused = author ? options.authorRefused?.[author] : undefined;
      for (const [file, content] of Object.entries(written ?? {})) write(path.join(root, file), content);
      const requestPath = `phases/${label}/${id}/request-e1.json`;
      const request = JSON.stringify({ invoke_id: id, context: { feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase: label, adapter: 'codex',
        workInput: { material: { segments: [material] } } }, write_boundary: { executionRole: label === 'work-unit-author' ? 'author' : 'verifier' } });
      write(path.join(unit.dir, requestPath), request);
      unit.emit({ type: 'agent_invoke_start', phase: label, invoke_id: id, handoff_request: { path: requestPath, sha256: digest(request) } });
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
      return { started: true, ok: true, invokeId: id, output, detail: 'returned' } as never;
    };
    const outcome = await runWorkUnitConstruction({ projectRoot: root, frameworkRoot: resolveProbeFrameworkRoot(root), runDir: unit.dir,
      feature: unit.feature, runId: unit.runId, source: '原始来源', design: '设计', writeScope: '写界 src', allowAuthor: author, allowRepair: author,
      requestedTools: ['compile', 'testing'], history: () => loadAuthoritativeEvents(ledger), emit: unit.emit, invoke,
      runTool: async (operation, _candidate, invokeId) => {
        ran.push(operation);
        return { operation: operation.operation, invoke_id: invokeId, successful: false, executed: false, evidence: [], detail: '本测试不启动设备' };
      }, ...options.construction });
    options.after?.(root, unit);
    return { outcome, calls, ran };
  } finally {
    Object.assign(OBSERVATIONS, { readIndependentRequestExpectations: reader });
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const cases4688: Array<{ name: string; body(): void | Promise<void> }> = [{
  name: '4688c97d step results and the generated home page keep the candidate; an adjacent author test change is candidate input',
  body() {
    room([EXPECTED], root => {
      const unit = run(root, 'demo-feature', 'root-1');
      const trace = counterpart(unit, 'device', 'testing', 'tapped Complete and observed PageB');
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
      assert.match(page, /\| ut \| \[root-1-later-ut\]\(ut\/reports\/root-1-later-ut\/\) \| Goal root-1 \| 是 \| PASS（total=12, failed=0） \|/);
      assert.match(page, /UT src\/flow\.test\.ets：PASS（类级统计，逐名未核实）/);
      assert.match(page, /\[adhoc-20260101-120000\]\(testing\/reports\/adhoc-20260101-120000\/\) \| 即席 \| 是 \| 见即席报告（仅诊断，未独立核验）/);
      assert.match(page, /满足 1、反例 0、缺证 0/);
      assert.equal(captureWorkUnitCandidate(root, unit.feature, unit.runId), before, 'results and the home page are not candidate input');
      assert.equal(status(), 'satisfied');

      write(path.join(featureFilePath(root, unit.feature, 'ut'), 'flow.test.ets'), "expect(page).assertEqual('PageB');\n");
      assert.notEqual(captureWorkUnitCandidate(root, unit.feature, unit.runId), before, 'an author test beside the reports tree is candidate input');
      assert.notEqual(readWorkUnitCompletion(root, unit.feature)!.candidateSha256, before);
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
        const request = JSON.stringify({ invoke_id: id, context: { feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase: label, adapter: 'codex',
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
        assert.equal(calls.length, 3, 'selection, one handback, then the final judgment');
        assert.deepEqual(ran.map(tool => tool.operation), ['compile', 'testing'], 'a readable reply without a mandatory tool keeps the fill');
        assert.deepEqual(ran[1].device_plan?.map(item => item.id), ['TC-1'], 'the resubmitted device plan reaches the tool');
        assert.equal(calls[2].session, undefined);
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
  name: '4688c97d a counterexample whose originals cannot be read back keeps its words and author action but is not a verified counterexample; a satisfied claim does not',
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
      assert.equal(claimed.author_action, true);
      assert.equal(claimed.actual, '提示句比参考图少两个字\n原件定位未能读回：src/index.ets#/target = "缺字"');
      assert.equal(green.status, 'missing_evidence');
      assert.equal(green.author_action, undefined, 'an unproven satisfied claim gives the author nothing to do');
      assert.equal(green.actual, '缺可定位且可复核的当前候选业务观察');
      verified(unit, 'readable', [{ expectation: EXPECTED, status: 'counterexample', actual: '完成后仍到入口页', evidence: ['src/index.ets#export const target'] }], ['compile']);
      assert.equal(read()[0].status, 'counterexample', 'a readable counterexample keeps today\'s verified handling');
      assert.equal(read()[0].actual, '完成后仍到入口页');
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
        assert(read().every(row => row.actual.includes('原件定位未能读回')));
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
  name: '4688c97d with an independent verifier the repair author gets the unproven counterexample in its own words and each unsuccessful tool first-hand',
  async body() {
    const claim = { expectation: 0, status: 'counterexample', actual: '完成后仍停在 PageA', evidence: ['src/index.ets#/target = "PageA"'] };
    const { outcome, calls } = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-1')] }] }), JSON.stringify({ results: [claim] })], true);
    assert.deepEqual(calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-author']);
    const repair = calls[3].prompt;
    assert(repair.includes('完成后仍停在 PageA\n原件定位未能读回：src/index.ets#/target = "PageA"'), repair);
    assert.match(repair, /实际检查须处理 compile：本测试不启动设备/);
    assert.match(repair, /实际检查须处理 testing：本测试不启动设备/);
    assert(!calls[0].prompt.includes('实际检查须处理'), 'the first author has no judged tool yet');
    assert.equal(outcome.status, 'wait');
  },
}];


const COUNTER = JSON.stringify({ results: [{ expectation: 0, status: 'counterexample', actual: '完成后到 PageA', evidence: ['src/index.ets#export const target'] }] });
const PICK = JSON.stringify({ tools: [] });

const cases0dad: Array<{ name: string; body(): void | Promise<void> }> = [{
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
    const single = await verifierRound([local, PICK, COUNTER], true, {}, { construction: { requestedTools: ['compile'], ownsDerivedDesign: true, designBasis: 'design-1' } });
    assert.equal(single.outcome.design, undefined, 'nothing goes to the design owner');
    assert.equal(single.calls[3]?.label, 'work-unit-author');
    assert.match(single.calls[3].prompt, /反馈：独立预期 0[\s\S]*完成后到 PageA/);
    assert.match(single.calls[3].prompt, /按调整后的做法实现，不改蓝图和八章稿文件，只在最终 JSON 的 local_design 列出/);
    assert(single.calls[0].prompt.includes(`即席自查的步骤文件和临时文件都放 ${path.posix.dirname(STEPS_FILE_CONTRACT.recommended_write_path)}/，主步骤文件按即席工具给的路径写：${STEPS_FILE_CONTRACT.recommended_write_path}；其他自查临时文件放项目外的系统临时目录。`));
    assert(!single.calls[0].prompt.includes('上次交回未被采信'), single.calls[0].prompt);
    // A return refused for its writes is not read back; the next author call carries the refusal (real run e28ffd).
    const refusal = '签发输入或写界发生变化，原交回不能采信。对应责任方核对文件：doc/features/demo-feature/tmp/steps.json。';
    const refused = await verifierRound(['{}', local, PICK, COUNTER], true, {}, { authorRefused: { 1: refusal },
      construction: { requestedTools: ['compile'], ownsDerivedDesign: true, designBasis: 'design-1' } });
    assert.deepEqual(refused.calls.slice(0, 2).map(call => call.label), ['work-unit-author', 'work-unit-author']);
    assert(refused.calls[1].prompt.includes(`上次交回未被采信：${refusal}`), refused.calls[1].prompt);
    assert.equal(refused.calls[4]?.label, 'work-unit-author');
    assert(!refused.calls[4].prompt.includes('上次交回未被采信'), 'an accepted return clears it');
    const unit = await verifierRound([local, PICK, COUNTER], true, {}, { construction: { requestedTools: ['compile'], designBasis: 'design-1' } });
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
    assert.match(plan.calls[2].prompt, /上次所选操作不能执行：\ntesting：[^\n]*native assertion/);
    assert(!plan.ran.some(tool => tool.operation === 'testing'), 'an invalid plan never reaches the device');
    assert.match(plan.calls[3].prompt, /退回补选后仍不能执行，未运行：\ntesting：/);
    const ut = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'ut' }] })], true, {}, { construction: { requestedTools: ['compile', 'ut'] } });
    assert.deepEqual(ut.calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-verifier']);
    assert.match(ut.calls[2].prompt, /上次所选操作不能执行：\nut：ut 没有 test_targets/);
    assert(!ut.ran.some(tool => tool.operation === 'ut'), 'an empty UT selection is not run');
  },
}, {
  name: '0dad87e7 a reference image bound to a case outside the plan goes back once to the verifier, never to the author or the device',
  async body() {
    const unbound = JSON.stringify({ tools: [{ operation: 'testing', device_plan: [deviceCase('TC-1')], visual_checks: [{ case_id: 'TC-9', reference: 'doc/reference.png' }] }] });
    const round = await verifierRound(['{}', unbound, unbound], true);
    assert.deepEqual(round.calls.slice(0, 4).map(call => call.label), ['work-unit-author', 'work-unit-verifier', 'work-unit-verifier', 'work-unit-verifier']);
    assert.match(round.calls[2].prompt, /上次所选操作不能执行：\ntesting：[^\n]*visual_checks 的 TC-9 不在本次用例里/);
    assert(!round.ran.some(tool => tool.operation === 'testing'), 'an unmatched reference never reaches the device');
  },
}, {
  name: '0dad87e7 default UT targets are the tests this author wrote, not the module\'s existing tests',
  async body() {
    const isTest = (file: string) => /\.test\.ets$/.test(file);
    const result = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'ut' }] })], true, { 'src/test/Old.test.ets': 'export default function old() {}' },
      { construction: { requestedTools: ['compile', 'ut'], canTest: isTest }, authorWrites: { 1: { 'src/test/New.test.ets': 'export default function added() {}' } } });
    assert.deepEqual(result.ran.find(tool => tool.operation === 'ut')?.test_targets, ['src/test/New.test.ets']);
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
  name: '0dad87e7 with tests the user named, the UT tool runs exactly those, whatever the verifier picks',
  async body() {
    const isTest = (file: string) => /\.test\.ets$/.test(file);
    const result = await verifierRound(['{}', JSON.stringify({ tools: [{ operation: 'ut', test_targets: ['src/test/Old.test.ets', 'src/test/Named.test.ets'] }] })], true,
      { 'src/test/Old.test.ets': 'export default function old() {}', 'src/test/Named.test.ets': 'export default function named() {}' },
      { construction: { requestedTools: ['compile', 'ut'], canTest: isTest, testTargetsFixed: true, testTargets: ['src/test/Named.test.ets'] },
        authorWrites: { 1: { 'src/test/New.test.ets': 'export default function added() {}' } } });
    assert.deepEqual(result.ran.filter(tool => tool.operation === 'ut').map(tool => tool.test_targets), [['src/test/Named.test.ets']]);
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

    const blocked = await verifierRound([JSON.stringify({ cannot_continue: [{ ...note, expectation: 0 }] }), COUNTER], true, {}, { construction: { requestedTools: [] } });
    assert.equal(blocked.outcome.status, 'wait');
    assert(blocked.outcome.detail.includes(`${note.attempted}；${note.reason}`), blocked.outcome.detail);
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
    assert.equal(round.calls[6].session, `native-${'work-unit-verifier'}-i6`, 'the account goes back to the same verifier session');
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
    assert.equal(authors.length, 2, upheld.calls.map(call => call.label).join(','));
    assert.match(upheld.calls[4].prompt, /只把序号写进 review\.open/);
    assert.deepEqual((upheld.calls[4].material as { disputed?: number[] }).disputed, [0]);
    assert.equal(upheld.calls.length, 6, 'only held defects remain: stop without another author round');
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
    const other = (overrides: Partial<QualityDefect>): QualityDefect => ({ ...DEFECT, ...overrides });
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

export async function runAll() {
  const outcomes = [];
  for (const { name, body } of [...cases, ...cases4688, ...cases0dad]) {
    const end = beginUnitCase(name);
    if (!end) { outcomes.push(discoveryResult(name)); continue; }
    try { await body(); outcomes.push({ name, ok: true }); }
    catch (error) { outcomes.push({ name, ok: false, error: (error as Error).stack ?? String(error) }); }
    finally { end(); }
  }
  return outcomes;
}
