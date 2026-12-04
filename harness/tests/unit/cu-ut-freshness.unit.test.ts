import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { featurePhaseReportsDir } from '../../config';
import { agentEventsLogPath } from '../../scripts/utils/agent-invoke';
import { writeRunSummaryBase } from '../../harness-runner';
import * as runtime from '../../scripts/goal-phase-runtime';
import { asChangeUnitArtifact, changeUnitPath, deriveChangeUnitFeatureId, enumerateCanonicalChangeUnits, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { observeChangeUnitCompletion } from '../../scripts/utils/change-unit-completion';
import { readCuUtFreshness } from '../../scripts/utils/cu-ut-freshness';
import { prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { computeRunRequirementSha } from '../../scripts/utils/fidelity-shared';
import type { ArtifactSnapshot } from '../../scripts/utils/goal-failure-classifier';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { findUnclosedGuardianBounds } from '../../scripts/utils/goal-containment-reconcile';
import { beginManagedAuthorCheck, finishManagedAuthorCheck } from '../../scripts/utils/managed-goal-invocation';
import { finalizePhaseClosure } from '../../scripts/utils/phase-closure-finalizer';
import { loadPhaseEvidenceManifest, resolvePhaseEvidenceManifest, sha256File, writePhaseEvidenceManifest } from '../../scripts/utils/phase-evidence-manifest';
import { generateScriptReport } from '../../scripts/utils/report-generator';
import { capturePhaseInvocationSnapshot, unresolvedPhaseWrites, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { acceptSessionExecution, capturePhaseBinding, executionRequestForInvoke, issueSessionExecution,
  type IssuedSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { generateFeatureCompletion, readCurrentCheckObservation, readCurrentDispositionInput, readReusableCheckResult,
  resolveCompletionDisposition, resolvePhaseRunIds } from '../../scripts/utils/verify-feature-completion';
import { BLUEPRINT_ID, CU_REQUIREMENT, CU_SOURCE, CU_TEST, SOURCE_REPO_ROOT, withFreshCuHost, writeHostFile } from '../utils/real-chain-host';
import { loadCanonicalBlueprint } from '../../scripts/utils/component-blueprint-path';
import { readInitialDesignDelivery, readInitialDesignQuestioning } from '../../scripts/utils/initial-design-delivery';
import { readOriginalDeliveryRuns } from '../../scripts/utils/delivery-origin';
import { runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { runUnitCasesAsync } from '../utils/unit-cases';

const feature = deriveChangeUnitFeatureId(BLUEPRINT_ID, 'ledger-refresh');
const helper = 'src/ledger/NativeHelper.ets';
const outside = 'src/sibling/Foreign.ets';
const unattended = { write_mode: 'full-access', approval_mode: 'never' } as const;
const isolatedModel = { adapter: 'codex', value: 'gpt-6.1-terra' } as const;

function setup(root: string, frameworkRoot: string, requestedPhases: Array<'coding' | 'ut'> = ['ut'],
  completionTarget: 'request' | 'feature' = 'request') {
  const base = { projectRoot: root, frameworkRoot, feature };
  const { scope } = prepareFeatureScopeCandidate({ ...base, completionTarget, requestedResults: ['验证账本领域服务'],
    requestedPhases, requirement: CU_REQUIREMENT, overwrite: true,
    impact: { userVisibleBehaviorChange: false, reason: '只复验账本领域服务', basisPaths: [CU_SOURCE] } });
  assert(requestedPhases.every(phase => scope.phase_chain.includes(phase)), JSON.stringify(scope));
  let offset = 0;
  const origin = Date.parse('2026-11-29T12:00:00Z');
  const startRun = (runId: string, successorOf?: string, delivery?: { runId: string; session?: boolean }) => {
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, adapter: 'codex', requirement: CU_REQUIREMENT,
      execution_scope: scope, chain_override: scope.phase_chain,
      ...(delivery ? { delivery_origin: { feature: BLUEPRINT_ID, run_id: delivery.runId }, unattended,
        ...(delivery.session ? { adapter_model_pin: isolatedModel } : {}) } : {}),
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

function publishGate(options: ReturnType<ReturnType<typeof setup>['startRun']>['options'], attemptId: string,
  verdict: 'PASS' | 'FAIL' = 'PASS', phase = 'ut') {
  const { projectRoot, frameworkRoot, runId } = options;
  const gateEnv = { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: attemptId, MAISON_GOAL_ATTEMPT_PHASE: 'work-unit-author',
    MAISON_GOAL_GATE_HARNESS: '1' };
  const saved = Object.fromEntries(Object.keys(gateEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, gateEnv);
  try {
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), phase, feature, projectRoot, [{
      id: phase === 'ut' ? 'ut_hvigor_test' : 'coding_compile', category: 'structure', severity: 'BLOCKER', description: 'isolated native check',
      status: verdict, details: 'current native result from the isolated checker',
    }], frameworkRoot);
    const summary = writeRunSummaryBase(projectRoot, report, frameworkRoot);
    assert.equal(summary.verdict, verdict);
    const outputs = ['script-report.json', 'summary.json'].map(file =>
      path.relative(projectRoot, path.join(featurePhaseReportsDir(projectRoot, feature, phase, frameworkRoot), file)).replace(/\\/g, '/'));
    writePhaseEvidenceManifest(projectRoot, resolvePhaseEvidenceManifest({ projectRoot, frameworkRoot, feature, phase,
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
    publishGate(author.options, 'old-ut');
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
        return publishGate(recovery.options, round.attemptId);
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
  }, { inProcessOnly: true });
}

async function managedAuthorDispatch(writeAfterCheck: boolean): Promise<void> {
  await withFreshCuHost(async ({ root, frameworkRoot }) => {
    const { startRun, shellWrite } = setup(root, frameworkRoot, ['coding', 'ut']);
    const run = startRun('managed-author');
    const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'checkpoint');
    const gateOptions = { projectRoot: root, frameworkRoot, feature, phase: 'ut' };
    let formalUt = 0;
    runtime.__testing_setInvokeCapabilityGate(() => null);
    runtime.__testing_setRunHarnessPhase(async (_root, _framework, phase, _feature, _dry, manifest, round) => {
      assert.equal(manifest?.run_id, run.options.runId);
      assert(round);
      if (phase === 'ut') formalUt++;
      return publishGate(run.options, round.attemptId, 'PASS', phase);
    });
    try {
      const exit = await runtime.main({ args: ['--feature', feature, '--resume', run.options.runId, '--foreground-ok'],
        layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
        authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        executor: { async execute(context) {
          assert.equal(context.phase, 'work-unit-author');
          const original = executionRequestForInvoke(context.runDir, context.phase + '-' + context.attemptId);
          assert(original?.request.write_boundary);
          assert(workUnitMayWritePath(original.request.write_boundary, helper));
          const saved = Object.fromEntries(Object.keys(context.childEnv).map(key => [key, process.env[key]]));
          Object.assign(process.env, context.childEnv);
          try {
            const digest = shellWrite(helper, 'export const balance = 3;\n', Date.now() - 2000);
            const check = beginManagedAuthorCheck(gateOptions);
            publishGate(run.options, context.attemptId);
            const evidence = loadPhaseEvidenceManifest(root, feature, 'ut');
            const native = readCurrentCheckObservation({ ...gateOptions, runId: run.options.runId }).publishedInputs;
            assert(evidence?.integrityOk && native);
            assert(!native[helper], 'the author tool did not list the module helper as a native execution input');
            finishManagedAuthorCheck(check, { exitCode: 0, verdict: 'PASS', inputs: native, manifestSha256: evidence.fileSha256,
              stablePaths: [CU_SOURCE, CU_TEST] });
            if (writeAfterCheck) {
              shellWrite(helper, 'export const balance = 4;\n', Date.parse(check.startedAt) + 1_000);
              assert.notEqual(sha256File(path.join(root, helper)), digest);
            }
          } finally {
            for (const [key, value] of Object.entries(saved)) {
              if (value === undefined) delete process.env[key];
              else process.env[key] = value;
            }
          }
          return { status: 'passed', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'isolated author' };
        } } });
      const history = loadAuthoritativeEvents(run.eventsPath);
      assert.equal(exit, 0, JSON.stringify(history.filter(event => event.type === 'phase_halt')));
      assert.equal(history.at(-1)?.status, 'CHAIN_SLICE_COMPLETED');
      const tool = history.find(event => event.type === 'harness_end' && event.phase === 'ut' && event.author_tool_invoke_id);
      assert(tool);
      assert(history.some(event => event.type === 'phase_write_observed' && event.invoke_id === tool.author_tool_invoke_id
        && JSON.stringify(event).includes(helper)), 'the real author handback must record the module edit');
      assert.equal(history.some(event => event.type === 'phase_verdict' && event.invoke_id === tool.invoke_id
        && event.verdict === 'PASS' && event.stale_summary === false), !writeAfterCheck);
      assert.equal(formalUt, Number(writeAfterCheck));
    } finally {
      runtime.__testing_setInvokeCapabilityGate(null);
      runtime.__testing_setRunHarnessPhase(null);
      if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
      else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
    }
  }, { inProcessOnly: true });
}

async function adoptedCompletionAfterExternalEdits(): Promise<void> {
  await withFreshCuHost(async ({ root, frameworkRoot }) => {
    const { startRun, shellWrite } = setup(root, frameworkRoot, ['ut'], 'feature');
    const run = startRun('adopted-author');
    const ut = { ...run.options, phase: 'ut' } as const;
    const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(root, BLUEPRINT_ID, 'ledger-refresh').changeUnit);
    assert(unit);

    // Replay the already-adopted UT lineage. The dispatch cases exercise how the runner issues this verdict.
    const author = 'work-unit-author-i1';
    const tool = 'ut-i1-tool-isolated';
    run.beginAuthor(author);
    const digest = shellWrite(helper, 'export const balance = 3;\n');
    run.beginUt(tool, author);
    publishGate(run.options, 'i1');
    const evidence = loadPhaseEvidenceManifest(root, feature, 'ut');
    const published = readCurrentCheckObservation(ut).publishedInputs;
    assert(evidence?.integrityOk && published && !published[helper]);
    run.append({ type: 'harness_end', phase: 'ut', invoke_id: tool, exit_code: 0, timed_out: false, verdict: 'PASS',
      related_input_snapshot: published, author_tool_invoke_id: author, author_tool_evidence_sha256: evidence.fileSha256 });
    run.observed(author, { owned: [{ path: helper, pre_sha256: null, post_sha256: digest }] });
    run.endAuthor(author);
    run.append({ type: 'phase_verdict', phase: 'ut', invoke_id: tool, verdict: 'PASS', stale_summary: false });
    finalizePhaseClosure({ ...ut, goalRunId: run.options.runId, goalAttemptId: 'i1', persistPhaseState: () => undefined });
    const { runIds: phaseRunIds, attempts: phaseAttempts } = resolvePhaseRunIds(root, feature, ['ut']);
    generateFeatureCompletion({ ...run.options, workflowTrack: 'full', runDirAbs: path.dirname(run.eventsPath), phaseRunIds, phaseAttempts });
    run.append({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });

    const assertComplete = (stage: string, checkDisposition = false) => {
      const completion = observeChangeUnitCompletion(root, unit);
      const disposition = checkDisposition ? resolveCompletionDisposition(run.options) : completion.currentDisposition;
      assert.deepEqual({ problems: disposition?.completionBlocking.map(problem => [problem.id, problem.files]), state: completion.state },
        { problems: [], state: 'VALID' }, stage + ' ' + completion.reasons.join(' | '));
    };
    assertComplete('on author handback');
    const absolute = path.join(root, helper);
    const before = fs.statSync(absolute);
    const later = (Date.now() + 2_000) / 1000;
    fs.utimesSync(absolute, before.atime, later);
    assert(fs.statSync(absolute).mtimeMs > before.mtimeMs);
    assert.equal(sha256File(absolute), digest);
    assertComplete('after an mtime-only update', true);
    const external = shellWrite(helper, 'export const balance = 5;\n', Date.now() + 4_000);
    assert.notEqual(external, digest);

    const continuation = setup(root, frameworkRoot).startRun('managed-author-continuation', run.options.runId);
    continuation.append({ type: 'run_end', status: 'HALTED' });
    const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'checkpoint');
    runtime.__testing_setInvokeCapabilityGate(() => null);
    runtime.__testing_setRunHarnessPhase(async () => assert.fail('the continuation needs no formal UT'));
    try {
      assert.equal(await runtime.main({ args: ['--feature', feature, '--resume', continuation.options.runId, '--foreground-ok'],
        layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
        authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        executor: { async execute() { return assert.fail('the continuation needs no author'); } } }), 0);
      const continued = loadAuthoritativeEvents(continuation.eventsPath);
      assert.equal(continued.at(-1)?.status, 'CHAIN_SLICE_COMPLETED');
      assert(!continued.some(event => event.type === 'harness_start' && event.phase === 'ut'));
      assertComplete('after an independent content edit and normal continuation');
    } finally {
      runtime.__testing_setInvokeCapabilityGate(null);
      runtime.__testing_setRunHarnessPhase(null);
      if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
      else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
    }
  }, { inProcessOnly: true });
}

async function interruptedConstructionQuestioning(mode: 'process' | 'external-before-bind' | 'unverifiable-binding' | 'session'): Promise<void> {
  if (process.platform !== 'win32') return; // Windows process continuation uses the real Job guardian.
  await withFreshCuHost(async ({ root, frameworkRoot }) => {
    for (const unit of enumerateCanonicalChangeUnits(root, BLUEPRINT_ID)) {
      if (unit.changeUnit.change_unit_id !== 'ledger-refresh') fs.unlinkSync(unit.canonicalPath);
    }
    const session = mode === 'session';
    const original = buildInitialDesignGoalManifest({ feature: BLUEPRINT_ID, run_id: 'construction-origin', adapter: 'codex', requirement: CU_REQUIREMENT, unattended,
      ...(session ? { adapter_model_pin: isolatedModel } : {}),
      initial_design: { completion_target: 'feature', requested_results: [CU_REQUIREMENT], requested_phases: [] } }, { projectRoot: root });
    const born = createGoalRun({ projectRoot: root, frameworkRoot, manifest: original, chain: [] });
    const runDir = path.dirname(born.manifestPath), phase = 'initial-design-questioning', invokeId = phase + '-i1';
    const owner = casAcquireRunOwner(runDir, original.run_id, ensureRunControl(runDir, original.run_id).current_epoch,
      { kind: 'session', owner_id: 'construction-questioning', lease_ms: 60_000 });
    assert(owner.ok);
    const { canonicalPath, blueprint } = loadCanonicalBlueprint(root, BLUEPRINT_ID);
    const answer = JSON.parse(fs.readFileSync(path.join(__dirname, '../fixtures/component-blueprint/ledger-questioning.json'), 'utf8'));
    answer.items.find((item: Record<string, unknown>) => item.scope_ref === 'view:logical').evidence_refs.push(CU_SOURCE + '#L1');
    const boundary = { projectRoot: root, protectedRoots: fs.readdirSync(root), executionRole: 'verifier', domains: [], diagnostics: [],
      unresolvedSourcePhases: [], phaseOrder: [], feature: BLUEPRINT_ID } satisfies PhaseWriteBoundaryResolution;
    const emit = (event: Record<string, unknown>) => fs.appendFileSync(born.eventsPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
    emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
    const issued = issueSessionExecution({ context: { runId: original.run_id, feature: BLUEPRINT_ID, workflowId: 'obligation-driven', track: 'full', chain: [],
      phase, attemptId: 'i1', owner: { ...owner.token, kind: 'session' }, projectRoot: root, frameworkRoot, runDir, reportDir: original.report_dir,
      adapter: 'codex', runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {} },
      invokeId, purpose: 'questioning', gateTimeoutMs: 30_000, cleanupReserveMs: 0, writeBoundary: boundary,
      preSnapshot: capturePhaseInvocationSnapshot(boundary), emit });
    acceptSessionExecution({ runDir, issued, report: { phase, status: 'passed', details: JSON.stringify(answer) }, emit });
    releaseRunOwner(runDir, owner.token);
    const questioning = () => readInitialDesignQuestioning(root, original, canonicalPath, blueprint);
    assert(questioning().questioningCurrent, 'the signed root questioning must be current before any CU edits');
    const run = setup(root, frameworkRoot, ['coding']).startRun('construction-writer', undefined, { runId: original.run_id, session });
    const absolute = path.join(root, CU_SOURCE);
    const pre = sha256File(absolute);
    const write = fs.readFileSync(absolute, 'utf8').replace('return 0', 'return 7');
    const marker = path.join(path.dirname(run.eventsPath), 'isolated-author-wrote');
    const harness = path.join(SOURCE_REPO_ROOT, 'harness');
    const args = ['--feature', feature, '--resume', run.options.runId, '--foreground-ok'];
    const layout = { kind: 'consumer' as const, projectRoot: root, frameworkRoot, frameworkRel: 'framework' };
    const authorization = { mode: 'goal_mode' as const, autonomyAuthorized: true };
    const checkpoint = path.join(root, 'checkpoint');
    let requested: IssuedSessionExecution | undefined;
    if (session) {
      const saved = process.env.MAISON_GOAL_CHECKPOINT_DIR;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
      runtime.__testing_setInvokeCapabilityGate(() => null);
      try {
        assert.equal(await runtime.main({ args, layout, authorization, executor: { async execute() { throw new Error('expected signed handoff'); } },
          sessionHandoff: { onRequest: value => { requested = value; } } }), 3);
      } finally {
        runtime.__testing_setInvokeCapabilityGate(null);
        if (saved === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = saved;
      }
      assert(requested?.request.context.phase === 'work-unit-author');
    }
    const action = requested && { projectRoot: root, frameworkRoot, feature, runId: run.options.runId, adapter: 'codex', runMode: 'attended' as const,
      action: 'execute' as const, requestPath: path.resolve(requested.request.context.runDir, requested.reference.path) };
    const authorProgram = 'const fs=require("fs"); fs.writeFileSync(process.argv[1],process.argv[2]); fs.writeFileSync(process.argv[3],"wrote"); setInterval(()=>{},1000);';
    const program = `const agent=require('./scripts/utils/agent-invoke'), native=agent.invokeAgentHeadless;
      agent.probeAdapterVersion=async()=> 'isolated construction writer';
      const isolated=(_plan,cwd,opts)=>{
        ${mode === 'external-before-bind' ? `require('fs').appendFileSync(${JSON.stringify(absolute)},${JSON.stringify('\n// independently observed before binding')});` : ''}
        return native({ argv:${JSON.stringify([process.execPath, '-e', authorProgram, absolute, write, marker])}, label:'isolated construction writer' },cwd,opts);
      };
      ${action ? `agent.invokeAgentHeadless=isolated; require('./scripts/goal-mode-entry').runGoalModeSessionStep(${JSON.stringify(action)})`
        : `const runtime=require('./scripts/goal-phase-runtime'); runtime.__testing_setInvokeCapabilityGate(()=>null); runtime.__testing_setInvokeAgent(isolated);
        runtime.main(${JSON.stringify({ args, layout, authorization })})`}
        .then(result=>{if(typeof result==='number') process.exitCode=result; else console.log(JSON.stringify(result));})
        .catch(error=>{console.error(error);process.exitCode=1;});`;
    const register = process.env.MAISON_TEST_BUILD_DIR ? path.join(harness, 'tests/compiled-register.cjs') : require.resolve('ts-node/register/transpile-only');
    const child = spawn(process.execPath, ['-r', register, '-e', program], { cwd: harness, windowsHide: true,
      env: { ...process.env, MAISON_GOAL_CHECKPOINT_DIR: checkpoint }, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout!.on('data', bytes => { output += bytes; });
    child.stderr!.on('data', bytes => { output += bytes; });
    const exited = once(child, 'exit');
    const history = () => loadAuthoritativeEvents(run.eventsPath);
    const bound = () => history().find(event => event.type === 'agent_process_bound' && event.phase === 'work-unit-author' && 'binding_snapshot' in event);
    try {
      const deadline = Date.now() + 12_000;
      while ((!fs.existsSync(marker) || !bound()) && child.exitCode === null && child.signalCode === null && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert(fs.existsSync(marker) && bound()?.invoke_id, output);
      assert.notEqual(sha256File(absolute), pre, 'the isolated native author did not edit the signed source');
    } finally {
      if (child.exitCode === null && child.signalCode === null) assert(child.kill('SIGKILL'));
      await exited;
    }
    const binding = bound() as GoalRunEvent & { binding_snapshot: { path: string } };
    const interrupted = binding.invoke_id;
    assert(!history().some(event => event.invoke_id === interrupted && ['agent_invoke_end', 'phase_write_observed'].includes(event.type ?? '')),
      'the first process must die before publishing any author handback');
    const observed = () => history().filter(event => event.type === 'phase_write_observed' && event.invoke_id === interrupted && !('producer' in event)) as
      Array<GoalRunEvent & { owned?: Array<{ path: string; pre_sha256: string; post_sha256: string }> }>;
    const verifyOwned = () => assert.deepEqual(observed().flatMap(event => event.owned ?? []).filter(entry => entry.path === CU_SOURCE)
      .map(({ pre_sha256, post_sha256 }) => [pre_sha256, post_sha256]), [[pre, sha256File(absolute)]]);
    if (action) {
      const resumed = await runGoalModeSessionStep(action);
      assert.equal(resumed.type, 'goal_session_report_received', JSON.stringify(resumed));
      assert.equal(resumed.status, 'failed');
      assert.equal((await runGoalModeSessionStep(action)).duplicate, true);
      verifyOwned();
      assert(questioning().questioningCurrent);
      return;
    }
    if (mode === 'unverifiable-binding') fs.unlinkSync(path.resolve(path.dirname(run.eventsPath), binding.binding_snapshot.path));
    const savedCheckpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
    runtime.__testing_setInvokeCapabilityGate(() => null);
    runtime.__testing_setRunHarnessPhase(async (_root, _framework, check, _feature, _dry, manifest, round) => {
      assert.equal(manifest?.run_id, run.options.runId);
      assert(round);
      return publishGate(run.options, round.attemptId, 'PASS', check);
    });
    const executor = { async execute(context: { phase: string }) {
      assert.equal(context.phase, 'work-unit-author');
      return { status: 'passed' as const, phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'isolated continuation author' };
    } };
    try {
      assert.equal(await runtime.main({ args, layout, authorization, executor }), 0, JSON.stringify(history().filter(event => event.type === 'phase_halt')));
      const completedHistory = history();
      assert(completedHistory.some(event => event.type === 'orphan_reclaimed' && event.invoke_id === interrupted), 'formal resume must settle the original process');
      assert.equal(completedHistory.at(-1)?.status, 'CHAIN_SLICE_COMPLETED');
      // Seal the remaining fixture objective for the same CU and original request with the production writers.
      const sealed = setup(root, frameworkRoot, ['ut'], 'feature').startRun('construction-completion', undefined, { runId: original.run_id });
      const ut = { ...sealed.options, phase: 'ut' } as const;
      sealed.append({ type: 'phase_start', phase: 'ut' });
      sealed.beginUt('ut-i1');
      publishGate(sealed.options, 'i1');
      const inputs = readCurrentCheckObservation(ut).publishedInputs;
      assert(inputs?.[CU_SOURCE]?.contentHash === sha256File(absolute));
      sealed.endUt('ut-i1', 'PASS', inputs);
      sealed.append({ type: 'phase_verdict', phase: 'ut', invoke_id: 'ut-i1', verdict: 'PASS', stale_summary: false });
      finalizePhaseClosure({ ...ut, goalRunId: sealed.options.runId, goalAttemptId: 'i1', persistPhaseState: () => undefined });
      const { runIds: phaseRunIds, attempts: phaseAttempts } = resolvePhaseRunIds(root, feature, ['ut']);
      generateFeatureCompletion({ ...sealed.options, workflowTrack: 'full', runDirAbs: path.dirname(sealed.eventsPath), phaseRunIds, phaseAttempts });
      sealed.append({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });
      const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(root, BLUEPRINT_ID, 'ledger-refresh').changeUnit);
      const completion = observeChangeUnitCompletion(root, unit);
      assert.equal(completion.state, 'VALID', completion.reasons.join(' | '));
      const rootDecision = questioning();
      const delivery = readInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest: original, questioning: rootDecision });
      const expectedCurrent = mode === 'process';
      assert(rootDecision.questioningCurrent === expectedCurrent && delivery.kind === (expectedCurrent ? 'construction' : 'questioning'), JSON.stringify({ invoke: interrupted, kind: delivery.kind,
        issues: delivery.issues, scopes: rootDecision.selectedScopes, dependencies: rootDecision.affectedDependencies,
        observations: observed() }));
      if (expectedCurrent) {
        verifyOwned();
        assert.equal(observed().length, 1, 'resume must record the recovered observation exactly once');
        assert(!findUnclosedGuardianBounds(completedHistory).some(item => item.invoke_id === interrupted),
          'the saved reconciliation must exclude the original call from subsequent takeover');
        const incompleteHistory = readOriginalDeliveryRuns(root, original).map(facts => facts.manifest.run_id === run.options.runId
          ? { ...facts, events: facts.events.filter(event => event.type !== 'phase_write_observed' || event.invoke_id !== interrupted) } : facts);
        const without = readInitialDesignQuestioning(root, original, canonicalPath, blueprint, incompleteHistory);
        assert.equal(readInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest: original, questioning: without }).kind, 'questioning',
          'the same completed CU bytes need re-questioning when the recovered observation is absent');
      } else assert(!observed().some(event => event.owned?.some(entry => entry.path === CU_SOURCE)), 'unconfirmed bytes cannot be credited');
    } finally {
      runtime.__testing_setInvokeCapabilityGate(null);
      runtime.__testing_setRunHarnessPhase(null);
      if (savedCheckpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
      else process.env.MAISON_GOAL_CHECKPOINT_DIR = savedCheckpoint;
    }
  }, { inProcessOnly: true });
}

export function runAll() {
  return runUnitCasesAsync([
    ...(['process', 'external-before-bind', 'unverifiable-binding', 'session'] as const).map(mode => ({
      name: `a killed construction runner recovers its original signed write before the root questioning decision (${mode})`,
      run: () => interruptedConstructionQuestioning(mode),
    })),
    { name: 'the runner adopts a managed UT that covers an authorized unlisted module edit',
      run: () => managedAuthorDispatch(false) },
    { name: 'a module file edited between managed UT and author handback still dispatches one formal UT',
      run: () => managedAuthorDispatch(true) },
    { name: 'adopted UT stays complete after external mtime and content updates with no UT on continuation',
      run: adoptedCompletionAfterExternalEdits },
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
        publishGate(a.options, 'gate-a');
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
          return publishGate(b.options, round.attemptId);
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
      }, { inProcessOnly: true }) },
    { name: 'an author window without a handback requires one formal UT after an independent invocation replaces it',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { startRun, shellWrite } = setup(root, frameworkRoot);
        const a = startRun('open-author');
        a.beginUt('prior'); a.endUt('prior', 'PASS');
        a.beginAuthor('author-attempt');
        a.beginUt('self-ut', 'author-attempt'); a.endUt('self-ut', 'PASS', {}, 'author-attempt');
        assert.equal(a.pending(), undefined, 'a tool inside the live author is not a replacement');
        a.append({ type: 'run_end', status: 'HALTED' });
        const b = startRun('replace-author', 'open-author');
        assert.equal(b.pending(), undefined, 'a new run alone does not supersede the author window');
        b.beginAuthor('author-attempt');
        b.beginUt('next-self-ut', 'author-attempt'); b.endUt('next-self-ut', 'PASS', {}, 'author-attempt');
        b.endAuthor('author-attempt');
        assert.deepEqual(b.pending(), { files: [], snapshotUnverified: true, dispatch: true },
          'the successor author, even with the same invoke ID, has displaced the old unverified window');
        b.beginUt('formal');
        assert.deepEqual(b.pending(), { files: [], snapshotUnverified: true, dispatch: true });
        b.endUt('formal', 'PASS');
        assert.equal(b.pending(), undefined);
        b.append({ type: 'run_end', status: 'HALTED' });
        const c = startRun('formal-coverage', 'replace-author');
        c.beginAuthor('unfinished');
        assert.equal(c.pending(), undefined, 'the verified predecessor does not demand another UT');
        c.beginUt('same-run-formal');
        assert.deepEqual(c.pending(), { files: [], snapshotUnverified: true, dispatch: true },
          'a formal call in the same run can displace the unclosed author');
        c.endUt('same-run-formal', 'FAIL');
        assert.equal(c.pending(), undefined, 'a published formal failure still covers the author window');
        c.beginAuthor('returning');
        const hash = shellWrite(helper, 'export const balance = 3;\n');
        c.observed('returning', { owned: [{ path: helper, pre_sha256: null, post_sha256: hash }] });
        assert.deepEqual(c.pending(), { files: [helper], snapshotUnverified: false, dispatch: false },
          'a write logged before the author end remains pending without dispatching during handback');
        c.append({ type: 'phase_write_boundary_degraded', phase: 'work-unit-author', invoke_id: 'returning' });
        assert.deepEqual(c.pending(), { files: [helper], snapshotUnverified: true, dispatch: false });
        c.endAuthor('returning');
        assert.deepEqual(c.pending(), { files: [helper], snapshotUnverified: true, dispatch: true });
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
        publishGate(run.options, 'gate-fail', 'FAIL');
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
    { name: 'strict HAR template writes match the observed bytes before sealing and leave a valid completion after sealing',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { shellWrite, startRun: startFeatureRun } = setup(root, frameworkRoot, ['ut'], 'feature');
        const sample = path.resolve(__dirname, '../fixtures/host-recovery-history/20261024-fe4512-s1');
        const sampleHar = path.join(sample, '04-BusinessBase/AccountManager');
        const standardHarTasks = fs.readFileSync(path.join(sampleHar, 'hvigorfile.ts'), 'utf8');
        const original = fs.readFileSync(path.join(sampleHar, 'BuildProfile.ets'), 'utf8').replace("'default'", "'ledgerTarget'");
        const regenerated = original.replace("'debug'", "'test'");
        const module = 'src/ledger';
        const file = module + '/BuildProfile.ets';
        const absolute = path.join(root, file);
        writeHostFile(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] },
          modules: [{ name: 'ledger', srcPath: './' + module, targets: [{ name: 'ledgerTarget', applyToProducts: ['phone'] }] }] }));
        writeHostFile(root, 'hvigorfile.ts', fs.readFileSync(path.join(sample, 'hvigorfile.ts'), 'utf8'));
        writeHostFile(root, module + '/hvigorfile.ts', standardHarTasks);
        writeHostFile(root, module + '/oh-package.json5', '{"name":"ledger","version":"1.0.0"}');
        writeHostFile(root, module + '/src/main/module.json5', '{"module":{"name":"ledger","type":"har"}}');

        const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(root, BLUEPRINT_ID, 'ledger-refresh').changeUnit);
        assert(unit);
        writeHostFile(root, file, original);
        const sealed = startFeatureRun('sealed-har-template');
        sealed.beginUt('ut-i1');
        publishGate(sealed.options, 'i1');
        const ut = { ...sealed.options, phase: 'ut' };
        const published = readCurrentCheckObservation(ut).publishedInputs;
        assert(published?.[CU_SOURCE] && !published[file]);
        sealed.endUt('ut-i1', 'PASS', published);
        sealed.append({ type: 'phase_verdict', phase: 'ut', invoke_id: 'ut-i1', verdict: 'PASS', stale_summary: false });
        finalizePhaseClosure({ ...ut, goalRunId: sealed.options.runId, goalAttemptId: 'i1', persistPhaseState: () => undefined });
        sealed.beginAuthor('work-unit-author-i1');
        const pre = sha256File(absolute);
        const post = shellWrite(file, regenerated);
        sealed.observed('work-unit-author-i1', { owned: [{ path: file, how: 'modified', pre_sha256: pre, post_sha256: post }] });
        sealed.endAuthor('work-unit-author-i1');
        const { runIds: phaseRunIds, attempts: phaseAttempts } = resolvePhaseRunIds(root, feature, ['ut']);
        const { originalAbs, projectionAbs } = generateFeatureCompletion({
          ...sealed.options, workflowTrack: 'full', runDirAbs: path.dirname(sealed.eventsPath), phaseRunIds, phaseAttempts,
        });
        sealed.append({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });

        const frozenPaths = [originalAbs, projectionAbs, sealed.eventsPath];
        const frozenHashes = frozenPaths.map(sha256File);
        for (const content of [regenerated, original, regenerated + '\nexport const customBusinessCode = true;\n', null]) {
          if (content === null) fs.unlinkSync(absolute);
          else writeHostFile(root, file, content);
          const completion = observeChangeUnitCompletion(root, unit);
          assert.equal(completion.state, 'VALID', completion.reasons.join(' | '));
        }
        writeHostFile(root, file, regenerated);
        const product = fs.readFileSync(path.join(root, CU_SOURCE), 'utf8');
        writeHostFile(root, CU_SOURCE, product + '\nexport const externallyChangedLedgerProductSource = true;\n');
        const staleInput = observeChangeUnitCompletion(root, unit);
        assert.equal(staleInput.state, 'INCOMPLETE', staleInput.reasons.join(' | '));
        assert(staleInput.currentDisposition?.completionBlocking.some(problem =>
          problem.phase === 'ut' && problem.id === 'lineage_fresh' && problem.detail.includes(CU_SOURCE)));
        writeHostFile(root, CU_SOURCE, product);
        assert.deepEqual(frozenPaths.map(sha256File), frozenHashes);

        const { startRun } = setup(root, frameworkRoot);
        const observedWindow = (id: string, content: string | null, how = content === null ? 'removed' : 'modified') => {
          const run = startRun(id);
          writeHostFile(root, file, original);
          const pre = sha256File(absolute);
          run.beginAuthor('author');
          const started = run.beginUt('self-ut', 'author');
          const post = content === null ? null : shellWrite(file, content, started);
          if (content === null) fs.unlinkSync(absolute);
          run.endUt('self-ut', 'PASS', {}, 'author');
          run.observed('author', { observations: [{ path: file, how, pre_sha256: pre, post_sha256: post }] });
          run.endAuthor('author');
          return run.pending;
        };

        assert.equal(observedWindow('standard-har', regenerated)(), undefined);
        const edited = regenerated + '\nexport const customBusinessCode = true;\n';
        const stale = observedWindow('edited-har', edited);
        assert.deepEqual(stale()?.files, [file]);
        writeHostFile(root, file, regenerated);
        assert.deepEqual(stale()?.files, [file], 'a newer pure template cannot stand in for the observed custom bytes');
        assert.deepEqual(observedWindow('wrong-har-target', regenerated.replace("'ledgerTarget'", "'default'"))()?.files, [file]);
        assert.deepEqual(observedWindow('removed-har', null)()?.files, [file]);
        assert.deepEqual(observedWindow('changed-har-type', regenerated, 'type-changed')()?.files, [file]);
        writeHostFile(root, module + '/hvigorfile.ts', standardHarTasks + '\nconsole.log("custom task setup");\n');
        assert.deepEqual(observedWindow('custom-har-task', regenerated)()?.files, [file]);
      }) },
    { name: 'the effective successful end settles author UT freshness only for the evaluated CU run',
      run: () => withFreshCuHost(async ({ root, frameworkRoot }) => {
        const { startRun, shellWrite } = setup(root, frameworkRoot);
        const run = startRun('sealed-author');
        run.beginAuthor('author');
        const digest = shellWrite(helper, 'export const balance = 3;\n');
        const checkedAt = run.beginUt('self-ut', 'author');
        run.endUt('self-ut', 'PASS', {}, 'author');
        run.observed('author', { owned: [{ path: helper, pre_sha256: null, post_sha256: digest }] });
        run.endAuthor('author');
        assert.equal(run.pending(), undefined, 'the managed UT covered the author write before sealing');
        run.append({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });

        const afterCheck = (checkedAt + 1_000) / 1_000;
        fs.utimesSync(path.join(root, helper), afterCheck, afterCheck);
        const pending = { files: [helper], snapshotUnverified: false, dispatch: true };
        assert.equal(run.pending(), undefined, 'an mtime update cannot reopen the sealed author window');
        const successor = startRun('successor-of-sealed-author', run.options.runId);
        assert.deepEqual(successor.pending(), pending, 'the ancestor seal cannot suppress the successor lineage check');

        run.append({ type: 'run_start', chain: run.options.chain });
        assert.deepEqual(run.pending(), pending, 'a later run_start supersedes a successful end');
        run.append({ type: 'run_end', status: 'HALTED' });
        assert.deepEqual(run.pending(), pending, 'an effective HALTED run still checks author writes');
        run.append({ type: 'run_start', chain: run.options.chain });
        run.append({ type: 'run_end', status: 'COMPLETED' });
        assert.equal(run.pending(), undefined, 'legacy COMPLETED also seals the evaluated run');
        run.append({ type: 'resume' });
        assert.deepEqual(run.pending(), pending, 'a later resume supersedes a successful end');
      }, { inProcessOnly: true }) },
  ]);
}
