import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { featurePhaseReportsDir } from '../../config';
import { agentEventsLogPath } from '../../scripts/utils/agent-invoke';
import { writeRunSummaryBase } from '../../harness-runner';
import * as runtime from '../../scripts/goal-phase-runtime';
import { changeUnitPath, deriveChangeUnitFeatureId } from '../../scripts/utils/change-unit-path';
import { readCuUtFreshness } from '../../scripts/utils/cu-ut-freshness';
import { prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { computeRunRequirementSha } from '../../scripts/utils/fidelity-shared';
import type { ArtifactSnapshot } from '../../scripts/utils/goal-failure-classifier';
import { buildGoalManifestFromInput } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { releaseRunOwner } from '../../scripts/utils/goal-run-control';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { resolvePhaseEvidenceManifest, sha256File, writePhaseEvidenceManifest } from '../../scripts/utils/phase-evidence-manifest';
import { generateScriptReport } from '../../scripts/utils/report-generator';
import { unresolvedPhaseWrites } from '../../scripts/utils/phase-write-boundary';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { acceptSessionExecution, capturePhaseBinding, executionRequestForInvoke,
  type IssuedSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { readCurrentDispositionInput, readReusableCheckResult, resolveCompletionDisposition } from '../../scripts/utils/verify-feature-completion';
import { BLUEPRINT_ID, CU_REQUIREMENT, CU_SOURCE, CU_TEST, withFreshCuHost, writeHostFile } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';

const feature = deriveChangeUnitFeatureId(BLUEPRINT_ID, 'ledger-refresh');
const helper = 'src/ledger/NativeHelper.ets';
const outside = 'src/sibling/Foreign.ets';

function setup(root: string, frameworkRoot: string, requestedPhases: Array<'coding' | 'ut'> = ['ut']) {
  const base = { projectRoot: root, frameworkRoot, feature };
  const { scope } = prepareFeatureScopeCandidate({ ...base, completionTarget: 'request', requestedResults: ['验证账本领域服务'],
    requestedPhases, requirement: CU_REQUIREMENT, overwrite: true,
    impact: { userVisibleBehaviorChange: false, reason: '只复验账本领域服务', basisPaths: [CU_SOURCE] } });
  assert(scope.phase_chain.includes('ut'), JSON.stringify(scope));
  let offset = 0;
  const origin = Date.parse('2026-11-29T12:00:00Z');
  const startRun = (runId: string, successorOf?: string) => {
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, adapter: 'codex', requirement: CU_REQUIREMENT,
      execution_scope: scope, chain_override: scope.phase_chain,
    }, { projectRoot: root });
    if (successorOf) manifest.successor_of = successorOf;
    const run = createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: scope.phase_chain });
    const append = (event: GoalRunEvent & Record<string, unknown>) => {
      const ms = origin + ++offset * 1_000;
      fs.appendFileSync(run.eventsPath, JSON.stringify({ ts: new Date(ms).toISOString(), run_id: runId, ...event }) + '\n');
      return ms;
    };
    append({ type: 'run_start', chain: scope.phase_chain });
    if (successorOf) append({ type: 'supersede', target_run_id: successorOf });
    const options = { ...base, runId, executionScope: scope, chain: [...scope.phase_chain] };
    const beginAuthor = (invokeId: string, phase = 'work-unit-author') =>
      append({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
    const endAuthor = (invokeId: string, exitCode = 0, phase = 'work-unit-author') =>
      append({ type: 'agent_invoke_end', phase, invoke_id: invokeId, exit_code: exitCode, interrupted: exitCode !== 0 });
    const observed = (invokeId: string, writes: Record<string, unknown>, phase = 'work-unit-author') =>
      append({ type: 'phase_write_observed', phase, invoke_id: invokeId, ...writes });
    const beginUt = (invokeId: string, author?: string) =>
      append({ type: 'harness_start', phase: 'ut', invoke_id: invokeId, author_tool_invoke_id: author });
    const endUt = (invokeId: string, verdict: 'PASS' | 'FAIL', inputs: ArtifactSnapshot = {}, author?: string) =>
      append({ type: 'harness_end', phase: 'ut', invoke_id: invokeId, timed_out: false, verdict,
        exit_code: Number(verdict === 'FAIL'), related_input_snapshot: inputs,
        ...(author ? { author_tool_invoke_id: author, author_tool_evidence_sha256: 'a'.repeat(64) } : {}) });
    return { append, beginAuthor, endAuthor, beginUt, endUt, observed, options, manifest, eventsPath: run.eventsPath,
      pending: () => readCuUtFreshness(options),
      blocked: () => resolveCompletionDisposition(options).completionBlocking.some(problem =>
        problem.phase === 'ut' && problem.id === 'lineage_fresh' && problem.files?.includes(helper)) };
  };
  const shellWrite = (file: string, content: string, mtime = origin): string => {
    const absolute = path.join(root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    const changed = spawnSync(process.execPath, ['-e', 'require("fs").writeFileSync(process.argv[1], process.argv[2])', absolute, content],
      { cwd: root, windowsHide: true });
    assert.equal(changed.status, 0, changed.stderr.toString());
    fs.utimesSync(absolute, mtime / 1_000, mtime / 1_000);
    return sha256File(absolute)!;
  };
  return { startRun, shellWrite, origin };
}

function publishUtGate(options: ReturnType<ReturnType<typeof setup>['startRun']>['options'], attemptId: string, verdict: 'PASS' | 'FAIL' = 'PASS') {
  const { projectRoot, frameworkRoot, runId } = options;
  const gateEnv = { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: attemptId, MAISON_GOAL_ATTEMPT_PHASE: 'work-unit-author',
    MAISON_GOAL_GATE_HARNESS: '1' };
  const saved = Object.fromEntries(Object.keys(gateEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, gateEnv);
  try {
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'ut', feature, projectRoot, [{
      id: 'ut_hvigor_test', category: 'structure', severity: 'BLOCKER', description: 'isolated native UT execution',
      status: verdict, details: 'current native result from the isolated checker',
    }], frameworkRoot);
    const summary = writeRunSummaryBase(projectRoot, report, frameworkRoot);
    assert.equal(summary.verdict, verdict);
    const outputs = ['script-report.json', 'summary.json'].map(file =>
      path.relative(projectRoot, path.join(featurePhaseReportsDir(projectRoot, feature, 'ut', frameworkRoot), file)).replace(/\\/g, '/'));
    writePhaseEvidenceManifest(projectRoot, resolvePhaseEvidenceManifest({ projectRoot, frameworkRoot, feature, phase: 'ut',
      requirementSha: computeRunRequirementSha(projectRoot, feature, runId), extraInputs: [CU_SOURCE, CU_TEST], extraOutputs: outputs }));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  return { exitCode: Number(verdict === 'FAIL'), timedOut: false, currentCheckObserved: true };
}

async function rejectedAuthorStillRequiresUt(transport: 'process' | 'session'): Promise<void> {
  await withFreshCuHost(async ({ root, frameworkRoot }) => {
    const implementationAllowed = transport === 'session';
    const { startRun, shellWrite } = setup(root, frameworkRoot, implementationAllowed ? ['coding', 'ut'] : ['ut']);
    const author = startRun('mixed-write');
    const forbidden = path.relative(root, changeUnitPath(root, BLUEPRINT_ID, 'ledger-refresh')).split(path.sep).join('/');
    const originalDesign = fs.readFileSync(path.join(root, forbidden), 'utf8');
    publishUtGate(author.options, 'old-ut');
    author.beginUt('old-ut');
    author.endUt('old-ut', 'PASS');
    assert(readReusableCheckResult({ ...author.options, phase: 'ut' }));

    const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'checkpoint');
    const resume = (runId: string, options: Partial<Parameters<typeof runtime.main>[0]> = {}) =>
      runtime.main({ args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
        layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
        authorization: { mode: 'goal_mode', autonomyAuthorized: true }, ...options });
    const writeBoth = (original: Pick<IssuedSessionExecution, 'reference' | 'request'>) => {
      const { write_boundary: boundary, context } = original.request;
      assert(boundary);
      assert.equal(workUnitMayWritePath(boundary, helper), implementationAllowed, 'UT-only does not gain product write authority');
      assert(!workUnitMayWritePath(boundary, forbidden), 'the canonical design is outside this write authority');
      shellWrite(helper, 'export const balance = 3;\n');
      shellWrite(forbidden, originalDesign + '\n# unauthorized change\n');
      const fileEvent = { type: 'item.completed', item: { type: 'file_change', id: 'outside-write', status: 'completed',
        changes: [{ path: forbidden, kind: 'update' }] } };
      fs.writeFileSync(agentEventsLogPath(path.join(context.runDir, path.dirname(original.reference.path), 'agent-output.log')),
        JSON.stringify(fileEvent) + '\n');
    };
    runtime.__testing_setInvokeCapabilityGate(() => null);
    try {
      if (transport === 'process') {
        const stop = new AbortController();
        const result = await resume('mixed-write', { executionControls: { signal: stop.signal }, executor: {
          async execute(context) {
            const original = executionRequestForInvoke(context.runDir, context.phase + '-' + context.attemptId);
            assert(original);
            writeBoth(original);
            stop.abort();
            return { status: 'passed', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'isolated author' };
          },
        } });
        assert.notEqual(result, 0);
      } else {
        let issued: IssuedSessionExecution | undefined;
        assert.equal(await resume('mixed-write', { sessionHandoff: { onRequest(request) { issued = request; } },
          executor: { async execute() { return assert.fail('the session request is handed off'); } } }), 3);
        assert(issued);
        const { context, invoke_id: invokeId } = issued.request;
        const emit = (event: Record<string, unknown>) => author.append({ ...event, ts: new Date().toISOString() });
        emit({ type: 'agent_process_bound', phase: context.phase, invoke_id: invokeId,
          owner_id: context.owner.owner_id, owner_epoch: context.owner.epoch,
          binding_snapshot: capturePhaseBinding(context.runDir, issued) });
        writeBoth(issued);
        acceptSessionExecution({ runDir: context.runDir, issued, report: { phase: context.phase, status: 'passed' }, emit });
        releaseRunOwner(context.runDir, context.owner);
        author.append({ type: 'run_end', status: 'HALTED' });
      }

      const history = loadAuthoritativeEvents(author.eventsPath);
      const end = history.find(event => event.type === 'agent_invoke_end' && event.phase === 'work-unit-author');
      assert.equal(end?.status, 'failed', 'the mixed write must still reject the handback');
      assert.equal(end?.exit_code, 1);
      assert(unresolvedPhaseWrites(root, history).has(forbidden), 'the confirmed unauthorized write must stay pending');
      shellWrite(forbidden, originalDesign);
      assert(!unresolvedPhaseWrites(root, history).size, 'restoring the unauthorized bytes clears only the write conflict');
      assert(readReusableCheckResult({ ...author.options, phase: 'ut' }), 'the old UT report remains valid against its original manifest');
      const observation = history.find(event => event.type === 'phase_write_observed' && event.invoke_id === end?.invoke_id) as
        (GoalRunEvent & { owned?: Array<{ path: string }>; observations?: Array<{ path: string; post_sha256?: string; postSha256?: string }> }) | undefined;
      assert(observation?.observations, 'the rejecting writer preserves a write observation');
      const helperDigest = sha256File(path.join(root, helper));
      assert(observation.observations.some(write => write.path === helper && (write.post_sha256 ?? write.postSha256) === helperDigest),
        'the rejecting writer preserves the module edit as an actual observation');
      assert(!observation.owned?.length, 'the rejected invocation must not publish owned changes');
      assert(!observation.observations.some(write => write.path === forbidden), 'the unauthorized edit stays in the violation record');
      assert(author.blocked(), 'the ordinary completion reader still needs UT after the rejected author window');

      const recoveryRuns = setup(root, frameworkRoot);
      const recovery = recoveryRuns.startRun('recovery', 'mixed-write');
      recovery.append({ type: 'run_end', status: 'HALTED' });
      assert(recovery.blocked());
      let checks = 0;
      runtime.__testing_setRunHarnessPhase(async (_root, _framework, phase, _feature, _dry, manifest, round) => {
        assert.equal(phase, 'ut');
        assert.equal(manifest?.run_id, 'recovery');
        assert(round);
        checks++;
        return publishUtGate(recovery.options, round.attemptId);
      });
      const executor = { async execute(context: { phase: string }) {
        assert.equal(context.phase, 'work-unit-author');
        return { status: 'passed' as const, phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'isolated author' };
      } };
      assert.equal(await resume('recovery', { executor }), 0);
      assert.equal(loadAuthoritativeEvents(recovery.eventsPath).at(-1)?.status, 'CHAIN_SLICE_COMPLETED');
      const unchanged = recoveryRuns.startRun('unchanged', 'recovery');
      unchanged.append({ type: 'run_end', status: 'HALTED' });
      assert.equal(await resume('unchanged', { executor }), 0);
      assert.equal(loadAuthoritativeEvents(unchanged.eventsPath).filter(event => event.type === 'harness_start' && event.phase === 'ut').length, 0);
      assert.equal(checks, 1);
    } finally {
      runtime.__testing_setRunHarnessPhase(null);
      runtime.__testing_setInvokeCapabilityGate(null);
      if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
      else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
    }
  });
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'a rejected process author handback preserves an unattributed module shell edit for one formal UT',
      run: () => rejectedAuthorStillRequiresUt('process') },
    { name: 'a rejected session author handback preserves its authorized CU edit for one formal UT',
      run: () => rejectedAuthorStillRequiresUt('session') },
    { name: 'an interrupted CU writer expires its already published UT through A → B → C once',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { startRun, shellWrite } = setup(root, frameworkRoot);
        const a = startRun('run-a');
        a.beginUt('gate-a'); a.endUt('gate-a', 'PASS');
        a.beginAuthor('changed');
        const hash = shellWrite(helper, 'export const balance = 3;\n');
        a.endAuthor('changed', 1);
        a.observed('changed', { observations: [{ path: helper, preSha256: null, postSha256: hash }] });
        assert.deepEqual(a.pending(), { files: [helper], snapshotUnverified: false, dispatch: true });
        assert(a.blocked(), 'the normal completion facts must refuse to keep the old UT');
        a.beginAuthor('unrelated');
        const other = shellWrite(outside, 'export const unrelated = 8;\n');
        a.observed('unrelated', { owned: [{ path: outside, pre_sha256: null, post_sha256: other }] });
        a.endAuthor('unrelated');
        a.append({ type: 'run_end', status: 'HALTED' });
        const b = startRun('run-b', 'run-a');
        assert.deepEqual(b.pending()?.files, [helper], 'the latest unrelated return cannot hide the prior change');
        assert(b.blocked());
        publishUtGate(a.options, 'gate-a');
        assert(readReusableCheckResult({ ...a.options, phase: 'ut' }), 'A has an otherwise reusable verified report');
        assert(b.blocked(), 'an otherwise fresh old UT report cannot sign completion');
        b.append({ type: 'run_end', status: 'HALTED' });
        const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
        process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'checkpoint');
        let checks = 0;
        runtime.__testing_setInvokeCapabilityGate(() => null);
        runtime.__testing_setRunHarnessPhase(async (_root, _framework, phase, _feature, _dry, manifest, round) => {
          assert.equal(phase, 'ut');
          assert.equal(manifest?.run_id, 'run-b');
          assert(round?.attemptId);
          checks++;
          return publishUtGate(b.options, round.attemptId);
        });
        const resume = (runId: string) => runtime.main({ args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
          layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          executor: { async execute(context) {
            assert.equal(runId, 'run-b', 'unchanged C must reuse the prior formal result');
            assert.equal(context.phase, 'work-unit-author');
            return { status: 'passed', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'isolated author' };
          } } });
        try {
          assert.equal(await resume('run-b'), 0);
          assert.equal(loadAuthoritativeEvents(b.eventsPath).at(-1)?.status, 'CHAIN_SLICE_COMPLETED');
          assert.equal(loadAuthoritativeEvents(b.eventsPath).filter(event =>
            event.type === 'harness_end' && event.phase === 'ut' && event.verdict === 'PASS').length, 1);
          assert.equal(b.pending(), undefined);
          assert.equal(b.blocked(), false, 'the formal result satisfies the CU freshness gate');
          const c = startRun('run-c', 'run-b');
          shellWrite('src/ledger/External.ets', 'export const external = 9;\n');
          c.beginAuthor('reviewer', 'review');
          c.observed('reviewer', { owned: [{ path: helper, pre_sha256: null, post_sha256: hash }] }, 'review');
          c.endAuthor('reviewer', 0, 'review');
          c.append({ type: 'run_end', status: 'HALTED' });
          assert.equal(c.pending(), undefined, 'published B and unrelated changes leave C without another UT');
          assert.equal(c.blocked(), false);
          assert.equal(await resume('run-c'), 0);
          assert.equal(loadAuthoritativeEvents(c.eventsPath).filter(event => event.type === 'harness_start' && event.phase === 'ut').length, 0);
        } finally {
          runtime.__testing_setRunHarnessPhase(null);
          runtime.__testing_setInvokeCapabilityGate(null);
          if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
          else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
        }
        assert.equal(checks, 1, 'the normal Goal recovery dispatches one real formal UT gate');
      }) },
    { name: 'managed author UT compares bound hashes or outside-manifest mtime and conservatively handles missing snapshots',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { startRun, shellWrite, origin } = setup(root, frameworkRoot);
        const run = startRun('self-check');
        run.beginAuthor('before');
        const first = shellWrite(helper, 'export const balance = 3;\n', origin);
        run.beginUt('self-before', 'before'); run.endUt('self-before', 'PASS', {}, 'before');
        run.observed('before', { owned: [{ path: helper, pre_sha256: null, post_sha256: first }] });
        run.endAuthor('before');
        assert.equal(run.pending(), undefined);
        run.beginAuthor('bound');
        const bound = shellWrite(helper, 'export const balance = 4;\n', origin + 999_000);
        run.beginUt('self-bound', 'bound');
        run.endUt('self-bound', 'PASS', { [helper]: { exists: true, contentHash: bound } }, 'bound');
        run.observed('bound', { observations: [{ path: helper, pre_sha256: first, post_sha256: bound }] });
        run.endAuthor('bound');
        assert.equal(run.pending(), undefined, 'the exact original input hash proves inclusion even with uncertain mtime');
        run.beginAuthor('after');
        const begin = run.beginUt('self-after', 'after');
        run.endUt('self-after', 'PASS', {}, 'after');
        const latest = shellWrite(helper, 'export const balance = 5;\n', begin);
        run.observed('after', { observations: [{ path: helper, pre_sha256: bound, post_sha256: latest }] });
        run.endAuthor('after');
        assert.deepEqual(run.pending()?.files, [helper], 'equal timestamps cannot establish that the self-check came last');
        run.beginUt('gate-fail');
        publishUtGate(run.options, 'gate-fail', 'FAIL');
        run.endUt('gate-fail', 'FAIL');
        assert.equal(run.pending(), undefined, 'published FAIL covers the changed source without making the run pass');
        assert(resolveCompletionDisposition(run.options).completionBlocking.some(problem => problem.id === 'ut_hvigor_test'),
          'the actual failure remains with its normal checker responsibility');
        run.beginAuthor('test-only');
        run.observed('test-only', { owned: [{ path: CU_TEST, pre_sha256: null, post_sha256: latest },
          { path: 'src/ledger/README.md', pre_sha256: null, post_sha256: latest },
          { path: helper, pre_sha256: latest, post_sha256: latest }] });
        run.endAuthor('test-only');
        assert.equal(run.pending(), undefined);
        run.beginAuthor('deleted');
        run.beginUt('self-deleted', 'deleted');
        run.endUt('self-deleted', 'PASS', { [helper]: { exists: false, contentHash: '' } }, 'deleted');
        fs.unlinkSync(path.join(root, helper));
        run.observed('deleted', { owned: [{ path: helper, pre_sha256: latest, post_sha256: null }] });
        run.endAuthor('deleted');
        assert.deepEqual(run.pending()?.files, [helper], 'deletion requires a formal check after the window');
        run.beginUt('gate-delete'); run.endUt('gate-delete', 'PASS');
        run.beginAuthor('degraded');
        run.append({ type: 'phase_write_boundary_degraded', phase: 'work-unit-author', invoke_id: 'degraded' });
        run.endAuthor('degraded');
        assert.deepEqual(readCurrentDispositionInput(run.options).pendingCuUt, { files: [], snapshotUnverified: true, dispatch: true });
        run.beginUt('gate-last'); run.endUt('gate-last', 'PASS');
        assert.equal(run.pending(), undefined);
      }) },
  ]);
}
