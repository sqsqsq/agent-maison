import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureFilePath } from '../../config';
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
import { projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import { isInitialDesignManifest, loadGoalRunManifestFromRun } from '../../scripts/utils/goal-manifest';
import type { IndependentDesignComparison } from '../../scripts/utils/independent-request-observations';
import { readRequestExecutionInputs } from '../../scripts/utils/request-execution-inputs';
import type { WorkUnitToolObservation } from '../../scripts/utils/work-unit-tools';
import { inspectCompletionRecord, resolveCompletionDisposition } from '../../scripts/utils/verify-feature-completion';
import { captureWorkUnitCandidate, readWorkUnitAuthorityObservations, readWorkUnitCompletion, readWorkUnitExpectations, type WorkUnitEvidenceResult, type WorkUnitExpectation } from '../../scripts/utils/work-unit-completion';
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
const SEARCH: WorkUnitExpectation = { ...EXPECTED, source_ref: 'doc/requirement.md#search', action: '输入银行关键词', expected_result: '显示匹配银行' };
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
  }) {
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId);
  const locator = `doc/reports/request/goal-${unit.runId}/${invokeId}/actual.json`;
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
  unit.tools.set(invokeId, tool);
  unit.emit({ type: 'harness_end', ...common, work_unit_tool_result: tool });
  return locator;
}

function verified(unit: ReturnType<typeof run>, id: string, results: WorkUnitEvidenceResult[], operations: string[] = ['testing'], options?: {
  expected?: WorkUnitExpectation[]; untrustedEventRows?: WorkUnitEvidenceResult[]; copyInsteadOfNative?: WorkUnitEvidenceResult[];
}): void {
  const candidate = captureWorkUnitCandidate(unit.root, unit.feature, unit.runId);
  const expected = options?.expected ?? readWorkUnitExpectations(unit.root, unit.feature, unit.runId).expectations;
  const encoded = (rows: WorkUnitEvidenceResult[]) => JSON.stringify({ results: rows.map(result => ({ ...result,
    expectation: expected.findIndex(item => item.action === result.expectation.action),
  })) });
  const phase = 'work-unit-verifier';
  const requestPath = `phases/${phase}/${id}/request-e1.json`;
  const request = JSON.stringify({ invoke_id: id, context: {
    feature: unit.feature, runId: unit.runId, runDir: unit.dir, phase, adapter: 'codex',
    workInput: { material: { segments: [{ candidate_sha256: candidate, required_operations: operations, expectations: expected, tools: [...unit.tools.values()] }] } },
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
      verified(unit, 'screenshot', [proven(EXPECTED, [fact(trace, '/title'), fact(trace, '/artifacts/0')])]);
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

export function runAll() {
  return cases.map(({ name, body }) => {
    const end = beginUnitCase(name);
    if (!end) return discoveryResult(name);
    try { body(); return { name, ok: true }; }
    catch (error) { return { name, ok: false, error: (error as Error).stack ?? String(error) }; }
    finally { end(); }
  });
}
