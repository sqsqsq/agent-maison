import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import { loadScopeRevisions } from '../../scripts/utils/goal-run-creation';
import { effectiveScopeView, authorizedScopePhases } from '../../scripts/utils/execution-scope';
import { loadWorkflowSpec } from '../../workflow-loader';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { auditHostHistory, type HistoryEvent } from '../utils/host-history-audit';
import type { UnitCaseResult } from '../run-unit';

export const historyRoot = path.resolve(__dirname, '../fixtures/host-recovery-history');
export function readHostHistory(suffix: string, group = '20261016') {
  const dir = path.join(historyRoot, group, fs.readdirSync(path.join(historyRoot, group)).find(name => name.endsWith(suffix))!);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line)) as HistoryEvent[];
  return { dir, manifest, events };
}

const acceptanceHistoryRoot = path.join(historyRoot, '20261130-acceptance-closure');
const acceptanceHistoryText = (name: string): string => fs.readFileSync(path.join(acceptanceHistoryRoot, name), 'utf8');
const acceptanceHistoryJson = (name: string) => JSON.parse(acceptanceHistoryText(name));

const cases: Array<{ name: string; run(): void }> = [
  { name: 'acceptance history diagnoses repair references promoted to tested code and repeated UT', run() {
    const run = acceptanceHistoryJson('run-identity.json');
    assert.equal(run.run_id, '20261130T145155Z-ddc805');
    const [visual, refreshed, report] = acceptanceHistoryJson('scope-revisions.json');
    assert.deepStrictEqual([visual.revision_index, refreshed.revision_index, report.revision_index], [2, 9, 10]);
    assert.deepStrictEqual(visual.execution_scope.obligation_ids, refreshed.execution_scope.obligation_ids);
    const reportId = 'device-evidence:CR-306';
    assert.deepStrictEqual(report.execution_scope.obligation_ids.filter((id: string) =>
      !refreshed.execution_scope.obligation_ids.includes(id)), [reportId]);
    assert.deepStrictEqual(visual.revision_input.request.impact, report.revision_input.request.impact);
    for (const [revision, id, fileNames] of [
      [visual, 'device-evidence:visual_diff_capture', ['visual-diff-nav.json']],
      [report, reportId, ['summary.json', 'test-report.md']],
    ]) {
      const obligation = revision.execution_scope.referenced_obligations.find((item: { id: string }) => item.id === id);
      const code = obligation.basis.find((item: { input_id: string }) => item.input_id === 'tested_code');
      assert.equal(code.source.provider_id, 'derive.codebase');
      assert.deepStrictEqual(code.source_refs.map((file: string) => path.basename(file)), fileNames);
    }
    const { snapshots, adjacent_ut_start_diffs: diffs } = acceptanceHistoryJson('testing-and-ut-inputs.json');
    const testing = snapshots.filter((item: { phase: string }) => item.phase === 'testing');
    assert.equal(testing.length, 6);
    for (let i = 0; i < testing.length; i += 2) {
      const [start, end] = testing.slice(i, i + 2);
      assert.equal(start.type, 'harness_start');
      assert.equal(end.type, 'harness_end');
      assert.equal(start.invoke_id, end.invoke_id);
      assert.notEqual(start.testing_report.contentHash, end.testing_report.contentHash);
    }
    assert.equal(diffs.length, 3);
    for (const diff of diffs) {
      assert.deepStrictEqual(diff.changed_paths.map((pathname: string) => pathname.split('/').slice(-2).join('/')), ['testing/test-report.md']);
    }
    const summary = acceptanceHistoryJson('testing-summary.json');
    assert.equal(summary.verdict, 'FAIL');
    assert.equal(summary.quality_axes.functional.verdict, 'FAIL');
    assert.equal(summary.blockers[0].id, 'pass_rate_calculated');
    assert.match(acceptanceHistoryText('testing-report.md'), /功能：PASS（hylyre 15\/15 通过/);
  } },
  { name: 'acceptance history diagnoses the TC-008 false green and preserves the CR-306 refusal', run() {
    const yaml = acceptanceHistoryText('acceptance.yaml');
    assert.match(yaml, /id: AC-12[\s\S]+展示空态提示，bcp_next 不可用\s+ut_layer: unit/);
    assert.match(yaml, /id: AC-9[\s\S]+6 位数字前 scs_next 禁用，6 位数字后 scs_next 可点击\s+ut_layer: device/);
    const derived = acceptanceHistoryText('tc-008-derived-plan.md');
    assert.match(derived, /"text":"12345"[\s\S]+"wait_for":\{"by_id":"scs_next"[\s\S]+"text":"123456"[\s\S]+"wait_for":\{"by_id":"scs_next"/);
    const trace = acceptanceHistoryJson('tc-008-trace.json');
    assert.equal(trace.outcome, 'success');
    assert.equal(trace.case_count, 15);
    assert.equal(trace.case.verification, 'passed');
    const [first, second, expected] = trace.case.steps.filter((step: { role: string }) => step.role === 'assertion');
    assert.deepStrictEqual([first.index, second.index], [19, 24]);
    assert.deepStrictEqual(first.selector.request, second.selector.request);
    assert.deepStrictEqual(first.selector.request, { kind: 'by_id', value: 'scs_next', match: null, constraints: {} });
    assert.equal(first.outcome.status, 'passed');
    assert.equal(second.outcome.status, 'passed');
    assert.equal(expected.outcome.status, 'skipped');
    const review = acceptanceHistoryText('review-i23.md');
    assert.match(review, /CR-304 \| MINOR[\s\S]+无法区分禁用\/可点/);
    assert.match(acceptanceHistoryText('author-i18-cr306.md'), /CR-306[\s\S]+每轮重新生成[\s\S]+需框架 writer/);
    assert.match(review, /机制可核、具体时点不可核[\s\S]+无原件可证/);
  } },
  { name: 'acceptance history diagnoses three revised UT source versions without a later independent judgment', run() {
    const dispatch = acceptanceHistoryJson('ut-dispatch-events.json');
    const i8Request = acceptanceHistoryJson('ut-i8-request.json');
    const i8DispatchRequest = acceptanceHistoryJson('ut-i8-dispatch-request.json');
    const lastRequest = acceptanceHistoryJson('ut-final-request.json');
    const summary = acceptanceHistoryJson('ut-final-summary.json');
    const i8Material = acceptanceHistoryJson('ut-i8-material.json');
    const lastMaterial = acceptanceHistoryJson('ut-final-material.json');
    const i8Result = acceptanceHistoryText('ut-i8-fail.md');
    assert.match(i8Result, new RegExp(`verifier_subject_id: ${i8Request.subject_id}\\s+verdict: FAIL`));
    assert.match(i8Result, /先手工 setPendingAddedCardNo 再 take，绕过了/);
    assert.match(acceptanceHistoryText('acceptance.yaml'), /id: AC-29[\s\S]+写入成功后 setPendingAddedCardNo/);
    assert.match(acceptanceHistoryText('review-i7.md'), /AC-29 \| 充分/);
    assert.deepStrictEqual(dispatch.verifier_invocations.map((record: { invoke_id: string }) => record.invoke_id), [i8DispatchRequest.invoke_id]);
    const writes = dispatch.writes.slice(1);
    assert.deepStrictEqual(writes.map((record: { source_line: number }) => record.source_line), [1810, 1978, 2266]);
    const first = writes[0].owned[0];
    assert.equal(first.pre_sha256, i8Material.files.find((file: { path: string }) => file.path === first.path).sha256);
    let previous = first.pre_sha256;
    for (const { owned: [write] } of writes) {
      assert.equal(write.path, first.path);
      assert.equal(write.pre_sha256, previous);
      assert.notEqual(write.post_sha256, previous);
      previous = write.post_sha256;
    }
    assert.equal(previous, lastMaterial.files.find((file: { path: string }) => file.path === first.path).sha256);
    assert.equal(i8Request.material_sha256, i8Material.material_sha256);
    assert.equal(lastRequest.material_sha256, lastMaterial.material_sha256);
    assert.equal(summary.verifier_subject_id, lastRequest.subject_id);
    assert.notEqual(summary.verifier_subject_id, i8Request.subject_id);
    assert.equal(summary.verdict, 'PASS');
    assert.equal(summary.closure_status, 'open');
    for (const name of ['ut-i8-native-result.json', 'ut-final-native-result.json']) {
      const native = acceptanceHistoryJson(name);
      assert.equal(native.executed, true);
      assert.equal(native.testResult.total, 35);
      assert.equal(native.testResult.passed, 35);
      assert.equal(native.testResult.passed_tests.length, 1);
    }
  } },
  { name: 'S2 byte preservation verifies original gate, settled author, 29/30 budget and six UT-bound sources', run() {
    const output = execFileSync(process.execPath, [path.join(historyRoot, '20261026-fe4512-s2/capture.mjs'), '--verify'], { encoding: 'utf8' });
    const result = JSON.parse(output);
    assert.equal(result.ok, true);
    assert.equal(result.raw_gate, 'PASS');
    assert.equal(result.current_verdict, 'FAIL');
    assert.equal(result.turns, '29/30');
    assert.equal(result.ut, '26/26');
  } },
  { name: 'production obligation projection replays CR introduction without allowing an older plan PASS', run() {
    const { manifest, events } = readHostHistory('b9ac66');
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    for (const revision of [3, 4]) {
      const end = events.findIndex(event => event.type === 'scope_revised' && event.revision_index === revision);
      const prefix = events.slice(0, end + 1);
      const view = effectiveScopeView({ birth: manifest.execution_scope, events: prefix, workflow });
      assert.equal(view.phase_chain[0], 'plan');
      assert(!view.obligations.find(o => o.id === 'design-decision:CR-001')!.satisfied_by);
      assert(!view.phase_chain.includes('spec'), 'unaffected spec remains reused');
      assert(view.phase_chain.includes('coding'), 'downstream old coding cannot cover changed plan');
    }
  } },
  { name: 'production obligation projection reopens repeated owner and stale upstream on FAIL', run() {
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    for (const [run, owner] of [['b5ada8', 'plan'], ['b23184', 'coding']] as const) {
      const { manifest, events } = readHostHistory(run);
      const end = events.findIndex(event => event.type === 'phase_halt' && event.halt_reason === 'backtrack_target_absent');
      const view = effectiveScopeView({ birth: manifest.execution_scope, events: events.slice(0, end), workflow, reopen: owner });
      assert(view.phase_chain.includes(owner));
      assert(!view.phase_chain.includes('spec'));
      assert(!view.reused_phases.some(item => item.phase === owner));
    }
  } },
  { name: 'new repair PASS is accepted while downstream proofs remain invalid and non-applicable work stays absent', run() {
    const { manifest, events } = readHostHistory('b9ac66');
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    const end = events.findIndex(e => e.type === 'scope_revised' && e.revision_index === 3);
    // A controlled new observation is deliberately NOT stored as historical fixture data.
    const prefix = [...events.slice(0, end + 1), { type: 'phase_verdict', phase: 'plan', verdict: 'PASS', action: 'advance' }];
    const proof = { phase: 'plan', run_id: 'current', evidence_manifest_aggregate: 'f'.repeat(64) };
    const view = effectiveScopeView({ birth: manifest.execution_scope, events: prefix, workflow, proofs: new Map([['plan', proof]]) });
    assert(!view.phase_chain.includes('plan'));
    assert(!view.phase_chain.includes('spec'));
    assert(view.phase_chain.includes('coding'));
    assert(view.obligations.find(o => o.id === 'design-decision:CR-001')!.satisfied_by?.length);
    const halted = effectiveScopeView({ birth: manifest.execution_scope, events: [...prefix, { type: 'phase_halt', phase: 'plan' }], workflow });
    assert(halted.phase_chain.includes('plan'), 'a later halt cannot be hidden by the earlier PASS');
  } },
  { name: 'direct backtrack without a candidate uses authorization rather than the remaining queue', run() {
    const { manifest, events } = readHostHistory('b9ac66');
    const workflow = loadWorkflowSpec(path.resolve(__dirname, '../../..'), 'obligation-driven');
    const end = events.findIndex(e => e.type === 'scope_revised' && e.revision_index === 4);
    assert(!events[end].execution_scope.phase_chain.includes('plan'), 'real recorded remaining queue omitted plan');
    assert(authorizedScopePhases(manifest.execution_scope, workflow).includes('plan'));
    const resumed = effectiveScopeView({ birth: manifest.execution_scope, events: events.slice(0, end + 1), workflow, reopen: 'plan' });
    assert.equal(resumed.phase_chain[0], 'plan');
    const request = { ...manifest.execution_scope, completion_target: 'request', phase_chain: ['ut'], reused_phases: [], unresolved: [],
      obligations: manifest.execution_scope.obligations.filter((o: { owner_phase: string }) => o.owner_phase === 'ut') };
    assert.throws(() => effectiveScopeView({ birth: request, events: [], workflow, reopen: 'plan' }), /outside authorization/);
    assert.doesNotThrow(() => effectiveScopeView({ birth: request, events: [], workflow, reopen: 'ut' }));
      const noDuty = { ...request, completion_target: 'feature' as const, phase_chain: [], obligations: [], reused_phases: [] };
      assert.deepStrictEqual(effectiveScopeView({ birth: noDuty, events: [], workflow, reopen: 'plan' }).phase_chain, ['plan']);
      const backtrack = { type: 'phase_backtrack_requested', to_phase: 'plan', invalidated_phases: ['plan'] };
      assert.deepStrictEqual(effectiveScopeView({ birth: noDuty, events: [backtrack], workflow }).phase_chain, ['plan']);
      assert.deepStrictEqual(effectiveScopeView({ birth: noDuty, events: [backtrack, { type: 'phase_verdict', phase: 'plan', verdict: 'PASS', action: 'advance' }], workflow }).phase_chain, []);
  } },
  { name: '22 run manifests including fe4512 and OOBE partial history preserve source hashes and scope revisions', run() {
    const sources = JSON.parse(fs.readFileSync(path.join(historyRoot, 'sources.json'), 'utf8'));
    for (const file of sources.files) assert.equal(createHash('sha256').update(fs.readFileSync(path.join(historyRoot, file.file))).digest('hex'), file.sha256, file.file);
    assert.equal(sources.files.filter((f: { file: string }) => f.file.endsWith('/manifest.json')).length, 22);
    for (const group of ['20261016', 'r5', '20261019', '20261020', '20261022']) for (const name of fs.readdirSync(path.join(historyRoot, group))) {
      if (!fs.existsSync(path.join(historyRoot, group, name, 'manifest.json'))) continue;
      const { manifest, events } = readHostHistory(name, group);
      loadScopeRevisions(events as GoalRunEvent[], manifest.execution_scope);
    }
  } },
  { name: 'immutable history keeps detecting skipped owner, false waiting and forbidden guidance', run() {
    for (const [suffix, kind, count] of [
      ['b9ac66', 'owner_skipped', 1], ['71c521', 'waiting_advanced', 1],
      ['b5ada8', 'unsafe_guidance', 1], ['b9ac66', 'unsafe_guidance', 1], ['b23184', 'unsafe_guidance', 1],
      ['b5ada8', 'owner_absent', 1], ['b9ac66', 'owner_absent', 1], ['b23184', 'owner_absent', 1],
      ['408844', 'waiting_advanced', 0],
    ] as const) {
      const { manifest, events } = readHostHistory(suffix);
      assert.equal(auditHostHistory(manifest.execution_scope, events).filter(f => f.kind === kind).length, count, `${suffix}/${kind}`);
    }
  } },
  { name: '65403a raw execution failure contradicts code_regression; missing evidence is not invented', run() {
    const { dir, manifest, events } = readHostHistory('65403a');
    const result = fs.readFileSync(path.join(dir, 'frozen.ut-result.WalletMain.json'), 'utf8');
    assert(result.includes('aa_test_no_result'));
    const log = fs.readFileSync(path.join(dir, 'frozen.hdc-test.WalletMain.log'), 'utf8');
    assert(log.includes('start ability successfully'));
    assert(!log.includes('OHOS_REPORT_RESULT'));
    assert.equal(auditHostHistory(manifest.execution_scope, events, 'aa_test_no_result').filter(f => f.kind === 'execution_misclassified').length, 2);
    assert.equal(auditHostHistory(manifest.execution_scope, events).filter(f => f.kind === 'execution_misclassified').length, 0);
  } },
];

export function runAll(): UnitCaseResult[] {
  return cases.map(test => { const endUnitCase = beginUnitCase(test.name);
                             if (!endUnitCase) return discoveryResult(test.name); try { test.run(); return { name: test.name, ok: true }; } catch (error) { return { name: test.name, ok: false, error: (error as Error).stack }; } finally { endUnitCase(); } });
}
