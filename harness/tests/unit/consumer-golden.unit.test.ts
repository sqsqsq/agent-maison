import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { evaluateConsumerGolden } from '../../scripts/consumer-golden/evaluate';
import { buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { reduceCase, runOutcome, toolCallsProjection } from '../../scripts/utils/hylyre-crossrow-verifier';
import { V1_RESULT_PROTOCOL, V1_TRACE_SCHEMA_VERSION, type CaseResultV1, type StepResultV1 } from '../../scripts/utils/hylyre-result-protocol';
import { readRequestExecutionInputs } from '../../scripts/utils/request-execution-inputs';
import { captureWorkUnitCandidate, readWorkUnitCompletion } from '../../scripts/utils/work-unit-completion';
import { workUnitToolDir } from '../../scripts/utils/work-unit-tools';
import { runUnitCasesAsync } from '../utils/unit-cases';

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const repo = path.resolve(__dirname, '../../..');
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j7d8AAAAASUVORK5CYII=', 'base64');
const source = 'doc/request.md', feature = 'sample', runId = 'sample-run', invoke = 'observe';
const target = 'app/sample/index.js', hap = 'build/current.hap';
const requests = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
const expectation = [
  { action: 'Open the summary using its control', expected_result: 'The summary is displayed' },
  { action: 'Observe the details view', expected_result: 'Only supported controls are visible' },
].map(item => ({ ...item, source_ref: source, initial_state: 'App open', close_condition: item.expected_result }));

function fixture(options: { noScreenshot?: boolean; oldCase?: boolean; failedCase?: boolean; wrongCase?: boolean; unknownPack?: boolean;
  noReview?: boolean; productFailure?: boolean; resumed?: boolean; badFramework?: boolean; changedPack?: boolean; changedShot?: boolean;
  wrongImage?: boolean; missingCase?: boolean; changedCase?: boolean; observerUsesTextOnly?: boolean; wrongPage?: boolean; wrongAction?: boolean;
  missingAction?: boolean; forbiddenVisible?: boolean; wrongAssertion?: boolean; missingTexts?: boolean; changedTrace?: boolean; fakeTrace?: boolean;
  renumbered?: boolean; state?: 'stopped-at-summary' | 'returned-home' | 'intermediate-only' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'golden-observations-'));
  const framework = path.join(root, 'framework');
  const write = (file: string, bytes: string | Buffer) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
    return { path: path.relative(root, file).split(path.sep).join('/'), sha256: hash(bytes) };
  };
  const relativeWrite = (file: string, data: string | Buffer) => write(path.join(root, file), data);
  const json = (file: string, data: unknown) => write(file, JSON.stringify(data));
  relativeWrite('framework.config.json', '{"project_profile":{"name":"generic"}}');
  relativeWrite('framework/profiles/generic/profile.yaml', fs.readFileSync(path.join(repo, 'profiles/generic/profile.yaml')));
  const schema = 'profiles/hmos-app/vendor/hylyre/src/hylyre/contracts/output-schema.json';
  relativeWrite('framework/' + schema, fs.readFileSync(path.join(repo, schema)));
  relativeWrite('package.json', '{"name":"sample"}');
  relativeWrite(target, 'export const value = 1;');
  const requirement = 'Open the summary from the app and verify the details view only shows supported controls.';
  relativeWrite(source, requirement);
  relativeWrite('framework/harness/harness-runner.ts', '');
  const installed = relativeWrite(hap, 'observed HAP');
  const manifest = json(path.join(framework, 'RELEASE-MANIFEST.json'), { schema_version: '1.0', version: 'fixture', files: [] });
  relativeWrite('framework/RELEASE-MANIFEST.sha256', manifest.sha256);
  const contractPath = path.join(root, '..', path.basename(root) + '.json');
  json(contractPath, { observations: [
    { id: 'opens_expected_surface', source_ref: source, screenshot: options.state !== 'intermediate-only', facts: [
      { kind: 'action', operation: 'touch', control_id: 'open-summary' },
      options.state ? { kind: 'presence', control_id: 'summary-heading', present: true } : { kind: 'visible_text', text: 'Summary', present: true },
    ] },
    { id: 'excluded_control_absent', source_ref: source, facts: [
      { kind: 'presence', control_id: 'extra-control', present: false },
      { kind: 'visible_text', text: 'Details', present: true }, { kind: 'visible_text', text: 'Extra control', present: false },
    ] },
  ] });
  const toolDir = workUnitToolDir(root, feature, runId, 'testing', invoke);
  const foreignDir = workUnitToolDir(root, feature, 'previous-run', 'testing', invoke);
  const caseId = (number: number) => 'TC-' + (options.renumbered ? number === 1 ? 21 : 4 : number);
  function deviceCase(number: number) {
    const id = caseId(number);
    const dir = path.join(options.oldCase && number === 1 ? foreignDir : toolDir, 'run-native', 'case-' + number);
    const common = { index: 0, duration_ms: 15, device_session: true, artifacts: [], diagnostic: null, extensions: {} };
    const open = options.wrongAction ? 'parent-surface' : 'open-summary';
    const selected = { id: open, bounds: '[3,3][9,9]' };
    const request = (value: string) => ({ kind: 'by_id', value, match: null, constraints: {} });
    const step: StepResultV1 = number === 1 ? {
      ...common, kind: 'touch', role: 'action',
      outcome: { status: 'passed', observation: { kind: 'action', operation: 'touch', performed: true, facts: {} } },
      selector: { request: request(open), resolution: { state: 'unique', candidate_count: 1, selected, candidates: [selected] } },
    } : {
      ...common, kind: 'wait_gone', role: 'assertion',
      outcome: { status: 'passed', observation: { kind: 'assertion', assertion_type: 'absence', matched: true,
        facts: { expected_present: false, observed_present: false, candidate_count: 0 } } },
      selector: { request: request(options.wrongAssertion ? 'other-control' : 'extra-control'),
        resolution: { state: 'not_found', candidate_count: 0, selected: null, candidates: [] } },
    };
    const actual: StepResultV1 = number === 1 && options.missingAction
      ? { ...common, kind: 'wait', role: 'action', selector: null,
        outcome: { status: 'passed', observation: { kind: 'action', operation: 'wait', performed: true, facts: {} } } } : step;
    const steps = [actual];
    if (number === 1 && options.state) {
      const heading = { id: 'summary-heading', bounds: '[0,0][3,3]' };
      steps.push({ ...common, index: 1, kind: 'wait_for', role: 'assertion',
        outcome: { status: 'passed', observation: { kind: 'assertion', assertion_type: 'presence', matched: true,
          facts: { expected_present: true, observed_present: true, candidate_count: 1 } } },
        selector: { request: request(heading.id), resolution: { state: 'unique', candidate_count: 1, selected: heading, candidates: [heading] } } });
      if (options.state !== 'stopped-at-summary') steps.push({ ...common, index: 2, kind: 'back', role: 'action',
        selector: null, outcome: { status: 'passed', observation: { kind: 'action', operation: 'back', performed: true, facts: {} } } });
    }
    const item: CaseResultV1 = {
      id: 'STEPS-BATCH', name: 'Neutral device case', priority: 'P0', ac_ref: 'AC-1', notes: '', expected_check_mode: 'empty',
      steps, status: '通过', execution: 'completed', verification: 'passed', evidence: 'complete',
    };
    const lastAction = steps.map(step => step.role).lastIndexOf('action');
    const traceFor = (segment: StepResultV1[]) => {
      const native = { ...item, steps: segment.map((step, index) => ({ ...step, index })) };
      const cases = [{ ...native, ...reduceCase(native) } as CaseResultV1];
      return { schema_version: V1_TRACE_SCHEMA_VERSION, result_protocol: V1_RESULT_PROTOCOL, feature, phase: 'testing', outcome: runOutcome(cases),
        model_backend: 'none', retries: 0, tool_calls: toolCallsProjection(cases), artifacts: { plan: 'request-steps.json', use_fakes: !!options.fakeTrace },
        environment: { hylyre_version: '0.5.0', hypium_version: '5.0', trace_schema_version: V1_TRACE_SCHEMA_VERSION,
          result_protocol: V1_RESULT_PROTOCOL, selector_engine: 'mixed' }, cases };
    };
    const original = json(path.join(dir, 'case-result.json'), {
      id: options.wrongCase && number === 1 ? 'TC-9' : id,
      steps: number === 1 && options.failedCase ? [{ ...actual, outcome: { status: 'failed' } }] : steps,
    });
    const trace = json(path.join(dir, 'native-trace.json'), options.changedTrace && number === 1 ? { cases: [] } : traceFor(steps.slice(Math.max(0, lastAction))));
    const beforeTrace = lastAction >= 0 ? [json(path.join(dir, 'before-action', 'native-trace.json'), traceFor(lastAction > 0 ? steps.slice(0, lastAction)
      : [{ ...common, index: 0, kind: 'wait', role: 'action', selector: null,
        outcome: { status: 'passed', observation: { kind: 'action', operation: 'wait', performed: true, facts: {} } } }]))] : [];
    const summaryVisible = !options.wrongPage && (!options.state || options.state === 'stopped-at-summary');
    const page = number === 1 ? (summaryVisible ? 'Summary' : 'Wrong page') : 'Details';
    const texts = options.missingTexts && number === 1 ? [] : [write(path.join(dir, 'ui-texts.txt'),
      'Text\t[0,0][3,3]\t' + page + '\n' + (number === 2 && options.forbiddenVisible ? 'Text\t[4,4][7,7]\tExtra control\n' : ''))];
    const screenshot = number === 1 && !options.noScreenshot
      ? write(path.join(dir, 'screenshot.png'), options.wrongImage ? 'just text' : png) : undefined;
    const observations = [original, trace, ...(screenshot ? [screenshot] : []), ...texts, ...beforeTrace];
    return { observations, check: { id: 'request_device_native', status: 'PASS', affected_files: observations.map(file => file.path),
      structured: { request_device_case: { tc_id: id }, request_device_case_source: { original: original.path },
        request_device_screen_facts: { ...(lastAction >= 0 ? { last_action: { step: lastAction + 1 } } : {}),
          after: [...(screenshot ? [screenshot] : []), ...texts].map(file => file.path) } } } };
  }
  const cases = [deviceCase(1), deviceCase(2)];
  const report = json(path.join(toolDir, 'script-report.json'), { checks: cases.slice(0, options.missingCase ? 1 : 2).map(item => item.check) });
  const observations = cases.flatMap(item => item.observations);
  const executionInputs = readRequestExecutionInputs(root, framework, 'testing', [target]);
  assert(executionInputs);
  const runManifest = buildInitialDesignGoalManifest({
    feature, run_id: runId, requirement, adapter: 'codex',
    initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
  }, { projectRoot: root });
  createGoalRun({ projectRoot: root, manifest: runManifest, chain: [], forceFresh: true });
  const runDir = path.join(root, runManifest.report_dir);
  const candidate = captureWorkUnitCandidate(root, feature, runId);
  const facts = { phase: 'testing', candidate_sha256: candidate, invoke_id: invoke, work_unit_evidence_tool: 'testing' };
  const tool = {
    invoke_id: invoke, operation: 'testing', executed: true, successful: true,
    binding: { targets: [target], execution_sha256: executionInputs.sha256, artifacts: [installed] },
    evidence: [report, ...observations, ...(options.unknownPack ? [] : [manifest])], observations,
  };
  const phase = 'work-unit-verifier', review = 'current-review';
  const expectations = options.renumbered ? [...expectation].reverse() : expectation;
  const request = json(path.join(runDir, `phases/${phase}/${review}/request-e1.json`), { invoke_id: review, context: {
    feature, runId, runDir, phase, adapter: 'codex',
    workInput: { material: { segments: [{ candidate_sha256: candidate, required_operations: ['testing'], expectations, tools: [tool] }] } },
  }, write_boundary: { executionRole: 'verifier' } });
  const output = JSON.stringify({ results: cases.map((item, index) => {
    const image = item.observations.find(file => file.path.endsWith('screenshot.png'));
    const texts = item.observations.find(file => file.path.endsWith('ui-texts.txt'));
    return { expectation: expectations.indexOf(expectation[index]), actual: index === 0 ? 'I opened the page for summaries' : 'The available controls matched',
      status: options.productFailure && index === 1 ? 'counterexample' : 'satisfied',
      evidence: [item.observations[0].path + '#/steps/0/outcome/status', ...(texts ? [`${texts.path}#L1`] : []),
        ...(image && !options.observerUsesTextOnly ? [image.path + '#' + caseId(index + 1)] : [])],
    };
  }) });
  const result = write(path.join(runDir, `phases/${phase}/${review}/construction-output.txt`), output);
  json(path.join(runDir, `phases/${phase}/${review}/design-result.json`), { outcome: { invokeId: review, ok: true, output } });
  const inRun = (ref: { path: string; sha256: string }) => ({ ...ref, path: path.relative(runDir, path.join(root, ref.path)).split(path.sep).join('/') });
  const events = [
    { type: 'run_start', ts: '2026-01-01T00:00:00Z' },
    { type: 'work_unit_start', phase: 'work-unit-author' },
    { type: 'harness_start', ...facts },
    { type: 'harness_end', ...facts, work_unit_tool_result: tool },
    ...options.noReview ? [] : [
      { type: 'agent_invoke_start', phase, invoke_id: review, handoff_request: inRun(request) },
      { type: 'agent_invoke_end', phase, invoke_id: review, provider_session_id: 'native-independent', status: 'passed',
        exit_code: 0, readonly_enforced: true, completion_observed: true },
      { type: 'work_unit_evidence', phase, invoke_id: review, candidate_sha256: candidate, original: inRun(result) },
    ],
    { type: 'run_end', status: 'COMPLETED' },
    ...options.resumed ? [{ type: 'resume', ts: '2026-01-01T01:00:00Z' }] : [],
  ];
  fs.appendFileSync(path.join(runDir, 'events.jsonl'), events.map(event => JSON.stringify({ run_id: runId, ts: '2026-01-01T00:00:00Z', ...event })).join('\n') + '\n');
  if (options.changedPack) relativeWrite(hap, 'wrong installed bytes');
  if (options.changedShot) fs.appendFileSync(path.join(root, cases[0].observations[2].path), 'other image bytes');
  if (options.changedCase) fs.appendFileSync(path.join(root, cases[0].observations[0].path), 'changed case');
  if (options.badFramework) relativeWrite('framework/RELEASE-MANIFEST.json', 'another version of the manifest');
  const read = requests.readIndependentRequestExpectations, compare = requests.readIndependentDesignComparison;
  Object.assign(requests, {
    readIndependentRequestExpectations: () => ({ items: expectations, sources: [{ source_ref: source, sha256: hash(requirement), text: requirement }],
      interpretations: [], invokeId: 'origin-expectations', providerSessionId: 'native-origin' }),
    readIndependentDesignComparison: () => ({ ownership: [], findings: [] }),
  });
  return {
    completion: () => readWorkUnitCompletion(root, feature, runId),
    run: (expectedManifestSha = manifest.sha256) => evaluateConsumerGolden({
      projectRoot: root, frameworkRoot: framework, feature, runId, expectedManifestSha, contractPath,
    }),
    // Framework/profile selection comes from the real product fixture; package identity is read from its installed tree.
    teardown: () => {
      Object.assign(requests, { readIndependentRequestExpectations: read, readIndependentDesignComparison: compare });
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(contractPath, { force: true });
    },
  };
}

const cases = [{
  name: 'consumer golden accepts native steps, current screenshot, independent results and the matching packages',
  run: () => {
    const f = fixture();
    try {
      assert.equal(f.completion()?.completionEligible, true);
      const report = f.run();
      assert.equal(report.verdict, 'PASS', JSON.stringify(report.items));
      assert.deepEqual(report.screenshot_hashes, { opens_expected_surface: hash(png) });
      assert.equal(f.run('f'.repeat(64)).verdict, 'FAIL');
    } finally { f.teardown(); }
  },
}, {
  name: 'the same preselected golden contract identifies the evidence after independent expectation and TC renumbering',
  run: () => {
    const f = fixture({ renumbered: true });
    try {
      assert.equal(f.completion()?.completionEligible, true);
      const result = f.run();
      assert.equal(result.verdict, 'PASS', JSON.stringify(result.items));
    } finally { f.teardown(); }
    const renumberedWrong = fixture({ renumbered: true, wrongPage: true });
    try { assert.equal(renumberedWrong.run().verdict, 'FAIL'); }
    finally { renumberedWrong.teardown(); }
  },
}, {
  name: 'a required screenshot observes the final state and intermediate native assertions remain admissible independently',
  run: () => {
    for (const [state, verdict] of [['stopped-at-summary', 'PASS'], ['returned-home', 'FAIL'], ['intermediate-only', 'PASS']] as const) {
      const f = fixture({ state });
      try {
        assert.equal(f.completion()?.completionEligible, true);
        const report = f.run();
        assert.equal(report.items.find(item => item.id === 'opens_expected_surface')?.verdict, verdict);
        assert.equal(report.verdict, verdict, JSON.stringify(report.items));
      } finally { f.teardown(); }
    }
  },
}, ...([
  'noScreenshot', 'oldCase', 'failedCase', 'wrongCase', 'unknownPack', 'noReview', 'productFailure', 'resumed',
  'badFramework', 'changedPack', 'changedShot', 'wrongImage', 'missingCase', 'changedCase', 'observerUsesTextOnly',
  'wrongPage', 'wrongAction', 'missingAction', 'forbiddenVisible', 'wrongAssertion', 'missingTexts', 'changedTrace', 'fakeTrace',
] as const).map(key => ({
  name: 'consumer golden refuses ' + key,
  run: () => {
    const f = fixture({ [key]: true });
    try {
      const report = f.run();
      assert.equal(report.verdict, 'FAIL');
      if (['wrongPage', 'wrongAction', 'missingAction', 'forbiddenVisible', 'wrongAssertion'].includes(key)) {
        assert.equal(f.completion()?.completionEligible, true, 'golden must distinguish this counterexample even when the normal review passes');
        const required = ['forbiddenVisible', 'wrongAssertion'].includes(key) ? 'excluded_control_absent' : 'opens_expected_surface';
        assert.equal(report.items.find(item => item.id === required)?.verdict, 'FAIL');
      }
    }
    finally { f.teardown(); }
  },
}))];

export function getCases() { return cases; }
export function runAll() { return runUnitCasesAsync(cases); }
