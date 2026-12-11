import { beginUnitCase } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { resolveCurrentDisposition } from '../../scripts/utils/check-disposition';
import { readCurrentDispositionInput } from '../../scripts/utils/current-disposition-input';
import { reduceRunState } from '../../scripts/utils/run-state-reducer';
import { runDeviceReadinessGate } from '../../scripts/utils/device-readiness-gate';
import { ensureRunControl, casAcquireRunOwner } from '../../scripts/utils/goal-run-control';
import { issueSessionExecution, writePhaseExecutionRequestMaterial, acceptSessionExecution, sessionToolEventsLogPath } from '../../scripts/utils/session-execution-handoff';
import { countAgentInvokeStarts, loadAuthoritativeEvents, resolveResumedBudget } from '../../scripts/utils/goal-runner-phase';
import { invocationCompleted } from '../../scripts/utils/invocation-completion';
import { buildVerificationNoProgressGuidance, issuedDesignEvaluations } from '../../scripts/goal-phase-runtime';
import { clearFrameworkConfigCache } from '../../config';
import { FRAMEWORK_SOURCE_ROOT } from '../utils/verifier-project-fixture';
import { fixture as requestFixture } from './request-entry.unit.test';
import { prepareExplicitRequest } from '../../scripts/utils/capability-resolution-entry-input';
import { readRunControl } from '../../scripts/utils/goal-run-control';
import type { WorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';
import type { UnitCaseResult } from '../run-unit';
import { GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import { capturePhaseInvocationSnapshot } from '../../scripts/utils/phase-write-boundary';
import { workUnitFeedbackDelivered } from '../../scripts/utils/goal-phase-executor';
import { dispositionFacts, type CompletionEvaluation } from '../../scripts/utils/goal-failure-classifier';

const cases: Array<{ name: string; run(): void | Promise<void> }> = [
  ...(['process', 'session'] as const).flatMap(transport => (['author', 'verifier', 'legacy'] as const).map(kind => ({
    name: `${kind} original remains readable after ${transport} settlement and cold preparation`,
    run() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frozen-business-input-'));
      const runDir = path.join(root, 'run'); fs.mkdirSync(runDir); fs.mkdirSync(path.join(root, 'product'));
      fs.writeFileSync(path.join(root, 'product/input.txt'), 'actual approved product');
      try {
        ensureRunControl(runDir, 'run');
        const acquired = casAcquireRunOwner(runDir, 'run', 0, { kind: transport, owner_id: 'owner', lease_ms: 60000 });
        assert(acquired.ok); if (!acquired.ok) return;
        const disposition = resolveCurrentDisposition({ endpoint: 'feature-completion', phases: [{ phase: 'spec', verdict: 'FAIL', schemaCurrent: true, closureCommitted: false,
          checks: [{ id: 'real_required_object', status: 'FAIL', severity: 'MAJOR', repair_owner: 'spec', affected_files: ['product/input.txt'], details: 'report-i1: actual required object missing' }] }] });
        const evaluation: CompletionEvaluation = { acceptanceKey: 'original-acceptance', inputs: { 'product/input.txt': { exists: true, contentHash: 'same-product' } },
          disposition, completed: false, checkFamilies: ['spec'] };
        const verifier = kind === 'verifier';
        const purpose = verifier ? 'work-unit-verifier' : 'work-unit-author';
        const instruction = verifier ? 'Independently observe the result against the original request.' : 'original requirement\nreport-i1: actual required object missing';
        const raw: WorkUnitExecutionContext = { runId: 'run', feature: 'demo', workflowId: 'spec-driven', track: 'full', chain: ['spec'],
          phase: verifier ? 'work-unit-verifier' : 'work-unit-author', attemptId: 'i1', owner: { ...acquired.token, kind: transport },
          projectRoot: root, frameworkRoot: FRAMEWORK_SOURCE_ROOT, runDir, reportDir: 'run', adapter: 'claude', executionRole: verifier ? 'verifier' : 'author', instruction,
          ...(kind === 'legacy' ? {} : { workInput: { material: { purpose, segments: verifier ? [instruction] : ['original requirement', dispositionFacts(disposition)] }, evaluation } }),
          runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {} };
        const runtime = new GoalPhaseRuntime();
        const prepared = runtime.prepareExecutionContext(raw); assert(!('status' in prepared)); if ('status' in prepared) return;
        assert(!prepared.workInput || Object.isFrozen(prepared.workInput.material.segments));
        const invokeId = `${raw.phase}-i1`;
        const boundary = { projectRoot: root, feature: 'demo', executionRole: raw.executionRole!, phaseOrder: ['spec'],
          domains: verifier ? [] : [{ owner: 'spec', kind: 'source' as const, match: 'exact' as const, path: 'product/input.txt', source: 'signed fixture input' }],
          immutableInputPaths: verifier ? ['product/input.txt'] : [], diagnostics: [], unresolvedSourcePhases: [], protectedRoots: ['product'] };
        const snapshotOptions = { runtimeExcluded: ['run'] };
        const pre = capturePhaseInvocationSnapshot(boundary, snapshotOptions); assert(!pre.failureReason, pre.failureReason ?? 'snapshot must be observable');
        const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
        const input = { context: prepared, invokeId, purpose, issuedAt: new Date().toISOString(), gateTimeoutMs: 0, cleanupReserveMs: 0,
          preSnapshot: pre, writeBoundary: boundary, snapshotOptions };
        if (transport === 'session') {
          emit({ type: 'agent_invoke_start', phase: raw.phase, invoke_id: invokeId, purpose });
          const issued = issueSessionExecution({ ...input, emit });
          acceptSessionExecution({ runDir, issued, report: { phase: raw.phase, status: 'passed', details: 'actual completed return' }, emit });
          assert.deepEqual(issued.request.context.workInput, prepared.workInput);
        } else {
          const issued = writePhaseExecutionRequestMaterial(input);
          emit({ type: 'agent_invoke_start', phase: raw.phase, invoke_id: invokeId, purpose, handoff_request: issued.reference });
          emit({ type: 'agent_invoke_end', phase: raw.phase, invoke_id: invokeId, purpose, exit_code: 0, status: 'passed' });
        }
        const { executionRequestForInvoke } = require('../../scripts/utils/session-execution-handoff') as typeof import('../../scripts/utils/session-execution-handoff');
        const saved = executionRequestForInvoke(runDir, invokeId)!; assert(saved);
        const next = { ...raw, attemptId: 'i2' };
        // The coordinator decides whether work goes back; transport dispatches it (plan 0dad87e7 §3.1).
        const dispatchable = (value: WorkUnitExecutionContext) => {
          for (const kernel of [runtime, new GoalPhaseRuntime()]) assert.equal((kernel.prepareExecutionContext(value) as { status?: string }).status, undefined);
        };
        const displayed = verifier ? `new audit hint check-i2/report.json\n${instruction}`
          : 'original requirement\nreport-i2: the same required object is missing\nprevious final answer and rebuilt native session display';
        if (verifier) {
          dispatchable(next);
          dispatchable({ ...next, instruction: displayed });
          assert(workUnitFeedbackDelivered(saved.request.context, disposition), 'the signed frozen evaluation proves actual feedback delivery');
          const newFeedback = structuredClone(disposition); newFeedback.problems[0].detail = 'overwritten report-i2: same object';
          assert(workUnitFeedbackDelivered(saved.request.context, newFeedback), 'current report wording cannot invalidate already-delivered feedback');
          assert(!('status' in new GoalPhaseRuntime().prepareExecutionContext({ ...next, workInput: { ...raw.workInput!,
            material: { ...raw.workInput!.material, segments: [...raw.workInput!.material.segments, 'real new repair notes or approved capability'] } } })), 'real non-disposition input still reaches the role');
          assert(!('status' in new GoalPhaseRuntime().prepareExecutionContext({ ...next, workInput: { ...raw.workInput!,
            material: { ...raw.workInput!.material, purpose: 'new-approved-responsibility' } } })), 'a new actual responsibility is not merged');
        } else {
          const before = fs.readFileSync(path.join(runDir, 'events.jsonl'));
          const current = new GoalPhaseRuntime().prepareExecutionContext({ ...next, instruction: displayed });
          assert(!('status' in current), 'transport must permit a settled original to be resumed when the common coordinator dispatches feedback');
          assert.equal(current.instruction?.includes(displayed), true);
          assert(before.equals(fs.readFileSync(path.join(runDir, 'events.jsonl'))), 'transport preparation must not dispatch or amend the saved handback');
        }
        assert.deepEqual(executionRequestForInvoke(runDir, invokeId)!.request.context.workInput, saved.request.context.workInput, 'current input preparation never backfills an old original');
        fs.writeFileSync(path.join(root, 'product/input.txt'), 'actual changed product');
        assert(!('status' in new GoalPhaseRuntime().prepareExecutionContext(next)), 'a real product change remains dispatchable');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  }))),

 {
  name: '0dad87e7 transport dispatches what the coordinator sends back to a settled author; same or no problems are the coordinator\'s no-progress call',
  run() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'frozen-author-feedback-'));
    const runDir = path.join(root, 'run'); fs.mkdirSync(runDir); fs.mkdirSync(path.join(root, 'product'));
    fs.writeFileSync(path.join(root, 'product/input.txt'), 'returned design');
    try {
      ensureRunControl(runDir, 'run');
      const acquired = casAcquireRunOwner(runDir, 'run', 0, { kind: 'process', owner_id: 'owner', lease_ms: 60000 });
      assert(acquired.ok); if (!acquired.ok) return;
      const disposition = resolveCurrentDisposition({ endpoint: 'feature-completion', phases: [{ phase: 'spec', verdict: 'FAIL', schemaCurrent: true, closureCommitted: false,
        checks: [{ id: 'design_content_incomplete', status: 'FAIL', severity: 'MAJOR', repair_owner: 'spec', affected_files: ['product/input.txt'], details: 'report-i1: item lacks its source' }] }] });
      const evaluation = (value: typeof disposition, family = 'request'): CompletionEvaluation => ({ acceptanceKey: 'original-acceptance',
        inputs: { 'product/input.txt': { exists: true, contentHash: 'same-product' } }, disposition: value, completed: true, checkFamilies: [family] });
      const raw: WorkUnitExecutionContext = { runId: 'run', feature: 'demo', workflowId: 'obligation-driven', track: 'full', chain: ['design-publication-author'],
        phase: 'design-publication-author', attemptId: 'i1', owner: { ...acquired.token, kind: 'process' }, projectRoot: root, frameworkRoot: FRAMEWORK_SOURCE_ROOT,
        runDir, reportDir: 'run', adapter: 'claude', executionRole: 'author', instruction: 'original requirement',
        workInput: { material: { purpose: 'author', segments: ['independent expectations'] } },
        runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {} };
      const boundary = { projectRoot: root, feature: 'demo', executionRole: 'author' as const, phaseOrder: [],
        domains: [{ owner: 'design-publication-author', kind: 'source' as const, match: 'exact' as const, path: 'product/input.txt', source: 'signed fixture input' }],
        immutableInputPaths: [], diagnostics: [], unresolvedSourcePhases: [], protectedRoots: ['product'] };
      const snapshotOptions = { runtimeExcluded: ['run'] };
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
      const settle = (value: WorkUnitExecutionContext, invokeId: string) => {
        const prepared = new GoalPhaseRuntime().prepareExecutionContext(value); assert(!('status' in prepared)); if ('status' in prepared) return;
        const pre = capturePhaseInvocationSnapshot(boundary, snapshotOptions); assert(!pre.failureReason, pre.failureReason ?? '');
        const issued = writePhaseExecutionRequestMaterial({ context: prepared, invokeId, purpose: 'author', issuedAt: new Date().toISOString(),
          gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: pre, writeBoundary: boundary, snapshotOptions });
        emit({ type: 'agent_invoke_start', phase: value.phase, invoke_id: invokeId, purpose: 'author', handoff_request: issued.reference });
        emit({ type: 'agent_invoke_end', phase: value.phase, invoke_id: invokeId, purpose: 'author', exit_code: 0, status: 'passed' });
      };
      const status = (value: WorkUnitExecutionContext) => (new GoalPhaseRuntime().prepareExecutionContext(value) as { status?: string }).status;
      const withProblems = (value: typeof disposition, attemptId: string, family?: string): WorkUnitExecutionContext => ({ ...raw, attemptId,
        instruction: `original requirement\n${value.problems.map(problem => problem.detail).join('\n')}`, workInput: { ...raw.workInput!, evaluation: evaluation(value, family) } });
      settle(raw, 'design-publication-author-i1');
      assert.equal(status({ ...raw, attemptId: 'i2' }), undefined, 'no problems on either side: whether to send it back is the coordinator\'s call');
      assert.equal(status(withProblems(disposition, 'i2')), undefined, 'problems the returned author never received are dispatched');
      settle(withProblems(disposition, 'i2'), 'design-publication-author-i2');
      assert.equal(status(withProblems(disposition, 'i3')), undefined, 'the same problems on the same product are judged by the design loop no-progress guard, not by transport');
      const added = structuredClone(disposition); added.problems.push({ ...added.problems[0], id: 'design_flow_incomplete' });
      added.completionBlocking.push({ ...added.completionBlocking[0], id: 'design_flow_incomplete' });
      assert.equal(status(withProblems(added, 'i3')), undefined, 'a newly found problem is new author work');
      settle(withProblems(added, 'i3', 'component-design'), 'design-publication-author-i3');
      // A new process has no memory: the design loop reads each family's previous evaluation back from the issued originals.
      const records = loadAuthoritativeEvents(path.join(runDir, 'events.jsonl'));
      const ids = (family: string, key = 'original-acceptance') => issuedDesignEvaluations(runDir, records, key, family)
        .map(item => item.disposition.problems.map(problem => problem.id));
      assert.deepEqual(ids('request'), [disposition.problems.map(problem => problem.id)], 'the request family reads back its signed evaluation');
      assert.deepEqual(ids('component-design'), [added.problems.map(problem => problem.id)], 'so does the component-design family');
      assert.deepEqual(ids('request', 'other-acceptance'), [], 'another acceptance key starts fresh');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  },
},
 {
  name: 'c6 no-progress guidance names the current verification subject gap and preserves content-repair wording selection',
  run() {
    const issue = { phase: 'plan', owner: 'plan', id: 'open_finding:pending-evidence', action: 'verify' as const,
      affects: 'completion' as const, severity: 'BLOCKER' as const, detail: '缺少当前执行条件与冻结原件的对应核实' };
    const input = { phase: 'plan', subjectId: 'subject-current', request: 'doc/features/demo/plan/reports/verifier.request.subject-current.json',
      problems: [issue], diagnostics: ['pending-evidence：原验证方尚未解释配置变化'] };
    const guidance = buildVerificationNoProgressGuidance(input)!.join('\n');
    for (const required of ['同一 subject subject-current 补核仍有具体缺口', issue.detail, input.request, input.diagnostics[0], '责任方=plan', '由原 verifier', '按新的当前处置继续']) assert(guidance.includes(required), guidance);
    assert(!guidance.includes('同输入修复未取得进展') && !guidance.includes('相关目标未知'));
    assert.equal(buildVerificationNoProgressGuidance({ ...input, problems: [{ ...issue, action: 'repair' }] }), undefined,
      'real repair retains its existing no-progress guidance');
    assert.equal(buildVerificationNoProgressGuidance({ ...input, problems: [issue, { ...issue, id: 'real-external-condition', action: 'wait' }] }), undefined,
      'a real missing external condition is not rendered as pure semantic verification');
  },
}, {
  name: 'specific current owner and wait cause subsume the generic failed verdict without closing the problem',
  run() {
    const owner = resolveCurrentDisposition({ endpoint: 'feature-completion', phases: [{ phase: 'review', verdict: 'FAIL', schemaCurrent: true,
      closureCommitted: false, openFindings: [{ id: 'CR-007', detail: 'confirmed implementation defect', owner: 'coding' }] }] });
    assert.equal(owner.completionBlocking[0].owner, 'coding');
    assert(!owner.completionBlocking.some(problem => problem.id === 'verdict_pass'));
    assert(!owner.completionEligible);
    const wait = resolveCurrentDisposition({ endpoint: 'feature-completion', phases: [{ phase: 'coding', verdict: 'INCOMPLETE', schemaCurrent: true,
      closureCommitted: false, requiredGaps: [{ id: 'native_execution', failure_kind: 'framework_bug', blocking_class: 'framework_internal' }] }] });
    assert.equal(wait.completionBlocking.filter(problem => problem.id === 'required_check_conclusion').length, 1);
    assert.equal(wait.completionBlocking[0].action, 'wait'); assert.equal(wait.completionBlocking[0].owner, 'framework');
  },
}, {
  name: 'shared invocation writer keeps the same request structure without leaking session lease or issuance to process transport',
  run() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shared-invocation-material-'));
    const runDir = path.join(root, 'run'); fs.mkdirSync(runDir);
    try {
      const issuedAt = new Date(Date.now() - 1000).toISOString();
      const context: WorkUnitExecutionContext = { runId: 'run', feature: 'demo', workflowId: 'spec-driven', track: 'full', chain: ['coding'],
        phase: 'coding', attemptId: 'i1', owner: { run_id: 'run', owner_id: 'process-one', epoch: 1, kind: 'process' }, projectRoot: root,
        frameworkRoot: FRAMEWORK_SOURCE_ROOT, runDir, reportDir: 'run', adapter: 'claude', instruction: 'Original complete instruction including the self-check command.',
        runtimeFacts: { runBaseSha: 'a'.repeat(40), receiptRequired: true, resume: false, successor: false },
        childEnv: { MAISON_GOAL_RUN_ID: 'run', PRIVATE_TEST_CREDENTIAL: 'never-persist' } };
      const input = { context, invokeId: 'coding-i1', issuedAt, timeoutMs: 60000, gateTimeoutMs: 30000,
        cleanupReserveMs: 1000, preSnapshot: null, writeBoundary: null };
      const processMaterial = writePhaseExecutionRequestMaterial(input);
      assert.deepEqual(writePhaseExecutionRequestMaterial(input).reference, processMaterial.reference);
      assert(fs.existsSync(path.join(runDir, processMaterial.reference.path)));
      assert.equal(readRunControl(runDir, 'run'), null); assert(!fs.existsSync(path.join(runDir, 'events.jsonl')));
      assert(!JSON.stringify(processMaterial.request).includes('never-persist'));
      ensureRunControl(runDir, 'run');
      const acquired = casAcquireRunOwner(runDir, 'run', 0, { kind: 'session', owner_id: 'session-one', lease_ms: 60000 });
      assert(acquired.ok); if (!acquired.ok) return;
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ ts: issuedAt, ...event }) + '\n');
      emit({ type: 'agent_invoke_start', phase: 'coding', invoke_id: 'coding-i2' });
      const sessionMaterial = issueSessionExecution({ ...input, context: { ...context, attemptId: 'i2', owner: { ...acquired.token, kind: 'session' } },
        invokeId: 'coding-i2', emit });
      assert.deepEqual(Object.keys(sessionMaterial.request).sort(), Object.keys(processMaterial.request).sort());
      assert.deepEqual(Object.keys(sessionMaterial.request.context).sort(), Object.keys(processMaterial.request.context).sort());
      assert.equal(sessionMaterial.request.deadline, processMaterial.request.deadline);
      assert.equal(sessionMaterial.request.pre_snapshot, processMaterial.request.pre_snapshot);
      assert(sessionMaterial.request.context.instruction?.startsWith(processMaterial.request.context.instruction!));
      assert.equal(readRunControl(runDir, 'run')?.owner?.kind, 'session');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  },
}, {
  name: 'PreparedRequest uses common current disposition without Feature materials and keeps original strict failure policy',
  run() {
    const f = requestFixture('ut');
    try {
      const request = prepareExplicitRequest(f.options);
      const input = (checks: import('../../scripts/utils/check-disposition').DispositionCheck[]) => readCurrentDispositionInput({
        endpoint: 'request', projectRoot: f.root, request, checks });
      assert.equal(resolveCurrentDisposition(input([{ id: 'native_assertion', status: 'FAIL', severity: 'MAJOR' }])).completionEligible, false);
      const gap = resolveCurrentDisposition(input([{ id: 'request_provider_unavailable', status: 'SKIP', severity: 'BLOCKER', failure_kind: 'capability_missing' }]));
      assert(gap.completionBlocking.some(problem => problem.action === 'wait'));
      const disclosure = resolveCurrentDisposition(input([{ id: 'context_exploration_files_inspected_min', status: 'FAIL', severity: 'BLOCKER' }]));
      assert(disclosure.completionEligible); assert(disclosure.disclosed.length);
      assert(!disclosure.problems.some(problem => ['summary_schema_current', 'closure_commit_present', 'goal_run_identity_intact'].includes(problem.id)));
      assert(!fs.existsSync(path.join(f.root, 'doc/features/ut')));
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: 'request current-result reader binds saved checks to the prepared native input snapshot',
  async run() {
    const f = requestFixture('ut');
    try {
      const request = prepareExplicitRequest(f.options);
      const { facts } = require('./request-entry.unit.test') as typeof import('./request-entry.unit.test');
      const { runExplicitRequest } = require('../../scripts/utils/request-phase') as typeof import('../../scripts/utils/request-phase');
      facts(request, f.root);
      assert.equal(await runExplicitRequest({ projectRoot: f.root, frameworkRoot: f.framework, args: {
        phase: 'ut', 'request-file': f.options.requestFile, 'report-dir': f.options.reportDir,
      } }), 0);
      const current = (prepared: typeof request) => resolveCurrentDisposition(readCurrentDispositionInput({
        endpoint: 'request', projectRoot: f.root, frameworkRoot: f.framework, request: prepared,
      }));
      assert(current(request).completionEligible);
      fs.writeFileSync(path.join(f.root, 'src/value.js'), 'exports.value = 43;\n');
      const changed = prepareExplicitRequest(f.options);
      assert.equal(changed.reportDir, request.reportDir);
      assert.notEqual(changed.request_sha256, request.request_sha256);
      assert(!current(changed).completionEligible);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: 'actual independent and author invocations share the original activity accounting',
  run() {
    const events = [{ type: 'run_start', ts: '2026-10-25T10:00:00.000Z' },
      { type: 'agent_invoke_start', phase: 'initial-design-expectations', purpose: 'questioning', invoke_id: 'independent-p1', ts: '2026-10-25T10:00:01.000Z' },
      { type: 'agent_invoke_end', phase: 'initial-design-expectations', purpose: 'questioning', invoke_id: 'independent-p1', ts: '2026-10-25T10:00:11.000Z' },
      { type: 'agent_invoke_start', phase: 'coding', invoke_id: 'coding-i1', ts: '2026-10-25T10:00:12.000Z' },
      { type: 'run_end', status: 'HALTED', ts: '2026-10-25T10:00:15.000Z' }];
    assert.equal(countAgentInvokeStarts(events), 2);
    const budget = resolveResumedBudget(events, { nextSessionStartMs: Date.parse('2026-10-25T10:10:00.000Z') });
    assert.equal(budget.totalTurns, 2); assert(budget.priorActiveMs >= 15000);
  },
},  {
  name: 'historical finished call without phase halt retains its actual completion observation',
  run() {
    const file = path.join(__dirname, '../fixtures/host-recovery-history/20261023/20261023T044016Z-fe4512/project/doc/features/bc-openCard-2/bank-card-opening-flow/goal-runs/20261023T044016Z-fe4512/events.jsonl');
    const events = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
    assert(!events.some(event => event.type === 'phase_halt'), 'preserved S0 really has no phase_halt');
    const ended = events.find(event => event.type === 'agent_invoke_end' && event.invoke_id === 'coding-i3');
    assert(ended && invocationCompleted({ ...ended, exitCode: ended.exit_code }), 'the actual historical call remains an observed completion');
  },
}, {
  name: 'recovery stays through modifier PASS refusal noop and unknown freshness then closes on original fresh verification',
  run() {
    const request = { type: 'phase_backtrack_requested', phase: 'review', to_phase: 'coding', reason: 'repair_candidates', candidates: [{ id: 'CR-007' }] };
    const unchanged = [request, { type: 'phase_verdict', phase: 'coding', verdict: 'PASS', action: 'advance', stale_summary: false },
      { type: 'phase_backtrack_completed', to_phase: 'coding', result: 'noop' },
      { type: 'phase_backtrack_completed', to_phase: 'coding', result: 'declined' },
      { type: 'phase_verdict', phase: 'review', verdict: 'PASS', action: 'advance' }];
    assert(reduceRunState(unchanged).recovery);
    assert(!reduceRunState([...unchanged, { type: 'phase_verdict', phase: 'review', verdict: 'PASS', action: 'advance', stale_summary: false,
      advance_blocked: false, agent_failed: false }]).recovery);
    assert(reduceRunState([...unchanged, { type: 'phase_verdict', phase: 'review', verdict: 'PASS', action: 'retry', stale_summary: false }]).recovery);
  },
}, {
  name: 'later halt replaces historical repair guidance without borrowing its changed paths',
  run() {
    const state = reduceRunState([{ type: 'phase_backtrack_requested', phase: 'review', to_phase: 'coding', reason: 'repair_candidates', files: ['src/a.ts'] },
      { type: 'phase_halt', phase: 'testing', halt_reason: 'device_not_ready' }]);
    assert.equal(state.recovery?.reason, 'device_not_ready');
    assert.equal(state.recovery?.current_phase, 'testing'); assert.equal(state.recovery?.owner_phase, undefined);
    assert.deepEqual(state.recovery?.changed_paths, []);
  },
}, {
  name: 'physical testing requirement enters existing device wait before invoking an author',
  async run() {
    const events: Record<string, unknown>[] = [];
    const result = await runDeviceReadinessGate({ phase: 'testing', retries: 0, sessionId: 'one',
      input: { configuredSerial: 'emulator', emulatorFallback: 'disabled', deps: { listTargets: () => ['emulator'], isLocked: () => false,
        wake() {}, knownEmulatorSerials: () => ['emulator'], attestPhysical: () => false } }, emitEvent: event => events.push(event) });
    assert.equal(result.outcome?.halt_reason, 'device_not_ready'); assert.equal(result.outcome?.probe, 'device_readiness');
    assert(events.some(event => event.type === 'phase_halt' && event.probe === 'device_readiness'));
    assert.equal(result.env, undefined);
  },
}, {
  name: 'session tool evidence belongs to accepted invocation and never signs stale shared logs',
  run() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'current-session-audit-'));
    const runDir = path.join(root, 'run'); fs.mkdirSync(runDir);
    try {
      ensureRunControl(runDir, 'run');
      const acquired = casAcquireRunOwner(runDir, 'run', 0, { kind: 'session', owner_id: 'owner', lease_ms: 60000 });
      assert(acquired.ok); if (!acquired.ok) return;
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
      emit({ type: 'agent_invoke_start', phase: 'spec', invoke_id: 'spec-i1' });
      const issued = issueSessionExecution({ context: { runId: 'run', feature: 'demo', workflowId: 'spec-driven', track: 'full', chain: ['spec'],
        phase: 'spec', attemptId: 'i1', owner: { ...acquired.token, kind: 'session' }, projectRoot: root, frameworkRoot: FRAMEWORK_SOURCE_ROOT,
        runDir, reportDir: 'run', adapter: 'claude', runtimeFacts: { receiptRequired: true, resume: false, successor: false }, childEnv: {} },
        invokeId: 'spec-i1', timeoutMs: 60000, gateTimeoutMs: 60000, cleanupReserveMs: 1, preSnapshot: null, writeBoundary: null, emit });
      const file = path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl');
      const original = '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"a.png"}}]}}\n';
      fs.writeFileSync(file, original);
      fs.utimesSync(file, new Date(), new Date(Date.now() + 100));
      acceptSessionExecution({ runDir, issued, report: { phase: 'spec', status: 'passed' }, emit });
      const frozen = sessionToolEventsLogPath(runDir, issued);
      assert(frozen && fs.readFileSync(frozen, 'utf8') === original);
      fs.writeFileSync(file, 'later logs must not affect accepted facts');
      assert.equal(sessionToolEventsLogPath(runDir, issued), frozen);
      fs.writeFileSync(frozen!, 'tampered');
      assert.equal(sessionToolEventsLogPath(runDir, issued), null);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  },
}];

export function getCases() { return cases; }
export async function runAll() {
  const selected = cases;
  const results: UnitCaseResult[] = [];
  for (const test of selected) {
    const endUnitCase = beginUnitCase(test.name);
    if (!endUnitCase) continue;
    try { await test.run(); results.push({ name: test.name, ok: true }); }
    catch (error) { results.push({ name: test.name, ok: false, error: String(error) }); }
    finally {  endUnitCase(); }
  }
  return results;
}
