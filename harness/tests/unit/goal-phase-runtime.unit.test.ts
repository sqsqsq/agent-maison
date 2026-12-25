import { beginUnitCase, runUnitCasesAsync } from '../utils/unit-cases';
import * as fs from 'fs';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { AttendedGoalPhaseExecutor, createWorkUnitExecutionContext, observeWorkUnitProviderSession, rebuildWorkUnitExecutionContext, DetachedGoalPhaseExecutor, validateWorkUnitExecutionContext, PHASE_EXECUTION_CONTEXT_FORBIDDEN_FIELDS, workUnitExecutionInputs, type WorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';
import { GoalPhaseRuntime } from '../../scripts/utils/goal-phase-runtime';
import { acceptSessionExecution, acceptedSessionReport, capturePhaseBinding, issueSessionExecution, phaseBindingCapture, readExecutionRequestOriginal,
  readSessionExecution, sessionToolEventsLogPath, writePhaseExecutionRequestMaterial, type IssuedSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { __testing_setInvokeAgent, buildDetachedChildArgv, closeoutPublication, constructionAuthorDomains, enrichOutcomesWithProjection, releasesProductLayer } from '../../scripts/goal-phase-runtime';
import { workUnitMayWritePath, workUnitWriteDisposition } from '../../scripts/utils/repair-responsibility';
import { projectCanonicalLifecycle } from '../../scripts/utils/goal-canonical-lifecycle';
import type { HeadlessInvokePlan } from '../../scripts/utils/agent-invoke';
import { DSH_CONTEXT_WINDOW_REBUILD_REASON, providerSessionUnavailableReason } from '../../scripts/utils/agent-invoke';
import { capturePhaseInvocationSnapshot, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { recordDesignRepairInvocation } from '../../scripts/utils/design-repair-unattended';
import { invocationCompleted, invocationEndFacts } from '../../scripts/utils/invocation-completion';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest, computeManifestIdentityFields, diffManifestIdentityFields,
  loadGoalManifestDefinition, resolveRawRunInput, type InitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { authorToolTargets, captureWorkUnitCandidate, readWorkUnitCompletion } from '../../scripts/utils/work-unit-completion';
import { updateLocalConfig } from '../../scripts/utils/framework-local-config';
import { workUnitToolDir } from '../../scripts/utils/work-unit-tools';
import { runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { loadBlueprintReviewSource, materializeBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { clearFrameworkConfigCache } from '../../config';
import { adapterModelBinding, freezeModelPin } from '../../scripts/utils/adapter-model';
import { applyManifestCliOverrides } from '../../scripts/utils/goal-manifest-cli';
import { putPlugin } from './extension-test-fixture';
import { readSignedExtensionVerifierKnowledge } from '../../scripts/utils/knowledge-context';
import { publicationReviewProjection } from '../../scripts/utils/publication-review-observations';
import type { PublicationDraft } from '../../scripts/utils/publication-artifacts';
import { stableStringify } from '../../scripts/utils/evidence-bytes';
import { oneLayer } from '../utils/architecture-fixture';

export interface UnitCaseResult { name: string; ok: boolean; error?: string }
interface Case { name: string; run: () => void | Promise<void> }

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

/** These transport-only fixtures still issue the same structured review material as the real role. */
function publicationTransportReviewMaterial(root: string, instruction: string, requirement: string, authorInvocation?: string) {
  const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
  const document = { path: 'story.md', sha256: digest(fs.readFileSync(path.join(root, 'story.md'))) };
  const reviewKnowledge = 'story-review.md';
  const draft: PublicationDraft = { basis: digest(requirement), document, resources: [], editor_sources: [], view_paths: [],
    ...(authorInvocation ? { author_invocation: authorInvocation } : {}) };
  const projection = publicationReviewProjection(root, draft, { knowledgePath: reviewKnowledge });
  const scope_sha256 = digest(stableStringify({ draft, projection, knowledge_sha256: digest(fs.readFileSync(path.join(root, reviewKnowledge))) }));
  return [instruction, { publication_review: { scope_sha256, draft, sources: [document.path], review_knowledge: reviewKnowledge, views: [], projection } }];
}

function context(overrides: Partial<WorkUnitExecutionContext> = {}): WorkUnitExecutionContext {
  return createWorkUnitExecutionContext({
    runId: 'run-1',
    feature: 'demo',
    workflowId: 'spec-driven',
    track: 'full',
    chain: ['spec', 'plan', 'coding'],
    phase: 'coding',
    attemptId: 'i1',
    owner: { run_id: 'run-1', owner_id: 'owner-1', epoch: 1, kind: 'process' },
    projectRoot: '/project',
    frameworkRoot: '/project/framework',
    runDir: '/project/doc/features/demo/goal/runs/run-1',
    reportDir: 'doc/features/demo/goal/runs/run-1',
    adapter: 'codex',
    adapterModel: 'gpt-test',
    runtimeFacts: {
      runBaseSha: 'a'.repeat(40),
      receiptRequired: true,
      resume: false,
      successor: false,
    },
    childEnv: { MAISON_GOAL_RUN_ID: 'run-1' },
    ...overrides,
  });
}

const cases: Case[] = [                      {
    name: 'M2 structural zero: thin shells and executors contain no private lifecycle or gate path',
    run: () => {
      const scripts = path.resolve(__dirname, '../../scripts');
      const runnerShell = fs.readFileSync(path.join(scripts, 'goal-runner.ts'), 'utf-8');
      const driverShell = fs.readFileSync(path.join(scripts, 'utils/goal-in-session-driver.ts'), 'utf-8');
      const hostEntry = fs.readFileSync(path.join(scripts, 'goal-mode-entry.ts'), 'utf-8');
      const executor = fs.readFileSync(path.join(scripts, 'utils/goal-phase-executor.ts'), 'utf-8');
      const processRuntime = fs.readFileSync(path.join(scripts, 'goal-phase-runtime.ts'), 'utf-8');
      const supervisor = fs.readFileSync(path.join(scripts, 'goal-supervise.ts'), 'utf-8');
      assert(!/while\s*\(|for\s*\([^)]*phase/.test(runnerShell), 'goal-runner shell retained a phase loop');
      assert(!/assessFeature|runHarnessPhase|phase_verdict/.test(runnerShell), 'goal-runner shell retained lifecycle ownership');
      assert(!/assessFeature|runHarnessPhase|phase_verdict|for\s*\(|while\s*\(/.test(driverShell),
        'compatibility driver retained private progression');
      assert(!/for\s*\(let round|runInSessionRound|assessFeature/.test(hostEntry),
        'attended host entry retained independent progression');
      assert(!/runHarnessPhase|assessFeature|phase_verdict|writeReceiptScaffold/.test(executor),
        'executor owns a gate or lifecycle transition');
      assert(!/while\s*\(!phaseDone\)/.test(processRuntime)
        && !processRuntime.includes('currentWork:')
        && /await this\.constructWorkUnit\(/.test(processRuntime)
        && /await runtime\.constructWorkUnit\(/.test(processRuntime),
        'request and admitted CU must use the same construction entry');
      assert(processRuntime.includes('GoalPhaseRuntime') && processRuntime.includes('DetachedGoalPhaseExecutor'),
        'detached runtime is not wired through the shared runtime/executor boundary');
      assert(!executor.includes('--rebaseline-to') && !supervisor.includes('--rebaseline-to'),
        'executor or supervisor can construct management rebaseline');
    },
  },
  ...([
    { name: 'attended repair resumes the original author', ownerKind: 'session', action: 'repair', limit: 1 },
    { name: 'process repair preserves previous tool evidence and incidental writes', ownerKind: 'process', action: 'repair', limit: 1, refreshTools: true },
    { name: 'process repair respects the excluded historical defect', ownerKind: 'process', action: 'repair', limit: 1, requirement: '本次不要修复历史遗留的埋点问题，只做银行搜索' },
    { name: 'attended repair respects the original constrained request', ownerKind: 'session', action: 'repair', limit: 1, requirement: '搜索框只检查输入长度不超过20位' },
    { name: 'unchanged evidence stops after bounded repair', ownerKind: 'process', action: 'no-progress', limit: 2 },
    { name: 'authorization gap reaches the original owner', ownerKind: 'process', action: 'cannot', limit: 1 },
    { name: 'authorization gap and attempted repair stop without progress', ownerKind: 'process', action: 'authorization-with-repair', limit: 3 },
    { name: 'cancellation preserves the original work', ownerKind: 'process', action: 'cancel', limit: 0 },
    { name: 'verification-only records the observed counterexample without construction', ownerKind: 'process', action: 'observe-only', limit: 0 },
    { name: 'verification-only retains missing evidence without construction', ownerKind: 'process', action: 'observe-missing', limit: 0 },
    // plan 0dad87e7 §5: a reworded or changed counterexample with the same promise status is not progress.
    { name: 'changed observations do not reset the no-progress boundary', ownerKind: 'process', action: 'changed-observations', limit: 2 },
    { name: 'declined authorization preserves the other repaired expectation', ownerKind: 'process', action: 'authorization-declined', limit: 1 },
    { name: 'local derived design feedback remains with the original single-result author', ownerKind: 'process', action: 'local-design', limit: 2 },
    { name: 'suffixed design reference retains the same authority boundary', ownerKind: 'process', action: 'suffixed-design', limit: 2 },
    { name: 'changed design reference retains the original no-progress boundary', ownerKind: 'process', action: 'changed-design', limit: 2 },
  ] as const).map(scenario => ({
    name: `saved feedback: ${scenario.name}`,
    run: async () => {
      const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const saved = observations.readIndependentRequestExpectations;
      const savedComparison = observations.readIndependentDesignComparison;
      const expected = { source_ref: 'doc/requirement.md', initial_state: 'Card exists',
        action: 'Tap Done on failure', expected_result: 'Add Card page', close_condition: 'Done opens Add Card then Back opens Home' };
      const other = { ...expected, action: 'Request status banner', expected_result: 'Status shown', close_condition: 'Banner displays status' };
      let scoped = [expected];
      Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: scoped, sources: [], interpretations: [],
        invokeId: 'source-original', providerSessionId: 'source-witness' }) });
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const fakeNative = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const normalInvoke = fakeNative.invokeAgentHeadless;
      try {
        const { ownerKind, action, limit } = scenario;
        const verifyOnly = action === 'observe-only' || action === 'observe-missing';
        scoped = action === 'authorization-declined' ? [expected, other] : [expected];
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-unit-feedback-')));
        let owner: WorkUnitExecutionContext['owner'] | undefined;
        const manifest = buildInitialDesignGoalManifest({ feature: 'demo', run_id: 'run-1', adapter: 'codex',
          requirement: 'requirement' in scenario ? scenario.requirement : verifyOnly ? '先帮我验一下现在的包，别动代码' : 'Keep card and fix return page.',
          adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' },
          initial_design: { completion_target: 'feature', requested_results: ['Keep card'], requested_phases: verifyOnly ? ['review'] : [] } }, { projectRoot: root });
        const runDir = path.resolve(root, manifest.report_dir);
        const save = (file: string, text: string) => {
          fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8');
        };
        const write = (file: string, text: string) => save(path.join(root, file), text);
        const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({
          ts: new Date().toISOString(), run_id: manifest.run_id, ...event,
        }) + '\n');
        const events = () => fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).map(row => JSON.parse(row));
        const source = 'app/result.ets';
        const second = 'app/banner.ets';
        const refreshTools = 'refreshTools' in scenario;
        const existingIncidental = ['.hylyre/venv/metadata/a', '.hylyre/venv/metadata/b', 'notes/scratch.txt'];
        const currentDraft = 'doc/features/demo/notes.md';
        let priorReport: string | undefined;
        let authorPrompt: string | undefined;
        // One design comparison item about the design text itself (plan 0dad87e7 real run 8cb57a).
        Object.assign(observations, { readIndependentDesignComparison: action === 'local-design' ? () => ({ ownership: [], matchesCurrentDesign: true,
          invokeId: 'comparison-original', findings: [{ expectation: 0, design_ref: 'view:development/node:return', difference: 'The design leaves the return page undefined',
            close_condition: 'Define the return page as Add Card' }] }) : savedComparison });
        try {
          write('framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'Fixture', project_profile: { name: 'hmos-app' },
            architecture: { outer_layers: [{ id: 'app', can_depend_on: [], intra_layer_deps: 'forbid' }],
              module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' } }));
          write('doc/requirement.md', expected.close_condition);
          write(source, 'export const page = "Bank List";');
          if (refreshTools) {
            for (const file of existingIncidental) write(file, 'before');
            updateLocalConfig(root, current => ({ ...current, toolchain: { probe: { last_attempt: { summary: 'before' } } } }));
            const earlier = buildInitialDesignGoalManifest({ feature: manifest.feature, run_id: 'earlier', adapter: manifest.adapter,
              requirement: manifest.requirement, initial_design: manifest.initial_design }, { projectRoot: root });
            createGoalRun({ projectRoot: root, frameworkRoot, manifest: earlier, chain: [] });
            const report = path.join(workUnitToolDir(root, earlier.feature, earlier.run_id, 'testing', 'native-probe'), 'script-report.json');
            priorReport = path.relative(root, report).split(path.sep).join('/');
            save(report, '{"observed":"earlier actual result"}');
            const evidence = [{ path: priorReport, sha256: createHash('sha256').update(fs.readFileSync(report)).digest('hex') }];
            const events = [{ type: 'run_start' }, { type: 'harness_start', phase: 'testing', invoke_id: 'native-probe' },
              { type: 'harness_end', phase: 'testing', invoke_id: 'native-probe', work_unit_tool_result: {
                operation: 'testing', invoke_id: 'native-probe', executed: true, successful: true, evidence, detail: 'earlier native probe',
              } }, { type: 'run_end', status: 'COMPLETED' }];
            fs.appendFileSync(path.resolve(root, earlier.report_dir, 'events.jsonl'), events.map(event => JSON.stringify({ ts: new Date().toISOString(),
              run_id: earlier.run_id, ...event })).join('\n') + '\n');
          }
          if (scoped.length > 1) write(second, 'export const banner = "Hidden";');
          if (action.endsWith('design')) write('doc/features/demo/blueprint/component-blueprint.yaml', JSON.stringify({
            blueprint_id: 'demo', design_views: [{ view_id: 'development', nodes: [{ node_id: 'return', acceptance: { criteria: [] },
              provenance: { evidence_strength: 'authoritative', source_ref: 'doc/requirement.md' } }] }],
          }));
          createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
          const control = ensureRunControl(runDir, manifest.run_id);
          const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: ownerKind, owner_id: 'runner', pid: process.pid });
          assert(acquired.ok, 'owner fence missing');
          owner = { ...acquired.token, kind: ownerKind };
          emit({ type: 'run_start' });
          emit({ type: 'work_unit_start', phase: 'work-unit-author' });
          const proof = (phase: string, id: string, sid: string, material: unknown) => {
            const request = context({ phase, attemptId: id, owner, projectRoot: root, frameworkRoot, runDir, reportDir: manifest.report_dir,
              adapterModel: adapterModelBinding(manifest.adapter_model_pin), authority: { write_mode: 'full-access', approval_mode: 'never' },
              workInput: { material: { purpose: phase, segments: [material] } } });
            const role = phase === 'work-unit-author' ? 'author' : 'verifier';
            const issued = writePhaseExecutionRequestMaterial({ context: request, issuedAt: new Date().toISOString(), invokeId: id,
              purpose: phase, gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null, writeBoundary: {
                feature: manifest.feature, projectRoot: root, executionRole: role, domains: [], phaseOrder: [],
                diagnostics: [], unresolvedSourcePhases: [], protectedRoots: ['app'],
              } });
            emit({ type: 'agent_invoke_start', phase, purpose: phase, invoke_id: id, handoff_request: issued.reference });
            save(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), JSON.stringify({ type: 'thread.started', thread_id: sid }) + '\n');
            emit({ type: 'agent_invoke_end', phase, invoke_id: id, provider_session_id: sid,
              exit_code: 0, status: 'passed', readonly_enforced: role === 'verifier', completion_observed: true });
            return issued;
          };
          const evidence = (id: string, status: 'counterexample' | 'satisfied' | 'missing_evidence', actual: string) => {
            const candidate = captureWorkUnitCandidate(root, manifest.feature, manifest.run_id);
            const saved = proof('work-unit-verifier', id, 'independent-' + id, { candidate_sha256: candidate, tools: [],
              required_operations: [], expectations: scoped });
            const file = path.join(path.dirname(saved.reference.path), 'construction-output.txt');
            const result = { expectation: 0, status, actual, evidence: status === 'missing_evidence' ? [] : [source + '#' + fs.readFileSync(path.join(root, source), 'utf8')] };
            const secondary = scoped.length > 1 ? fs.readFileSync(path.join(root, second), 'utf8') : undefined;
            const bytes = JSON.stringify({ results: [result, ...(secondary ? [{ expectation: 1,
              status: secondary.includes('Shown') ? 'satisfied' : 'counterexample', actual: secondary, evidence: [second + '#' + secondary] }] : [])] });
            save(path.join(runDir, file), bytes);
            save(path.join(runDir, path.dirname(saved.reference.path), 'design-result.json'), JSON.stringify({ outcome: { ok: true, invokeId: id, output: bytes } }));
            emit({ type: 'work_unit_evidence', phase: 'work-unit-verifier', invoke_id: id,
              candidate_sha256: candidate, original: { path: file, sha256: createHash('sha256').update(bytes).digest('hex') } });
          };
          proof('work-unit-author', 'work-unit-author-i1', 'original-author', {
            candidate_sha256: captureWorkUnitCandidate(root, manifest.feature, manifest.run_id), feedback: [], no_progress: 0, decisions: '',
          });
          const initialStatus = action === 'observe-missing' ? 'missing_evidence' : 'counterexample';
          evidence('work-unit-verifier-i2', initialStatus, initialStatus === 'counterexample' ? 'Done opens Bank List' : 'Required device observation did not execute');
          assert(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.workUnitResults[0]?.status === initialStatus,
            'saved evidence did not yield the wrong-page result');
          const pre = events().length;
          await runGoalModeSessionStep({ projectRoot: root, frameworkRoot, feature: manifest.feature, runId: manifest.run_id,
            runMode: 'attended', adapter: 'codex', action: 'observe' });
          assert(events().length === pre, 'passive observation changed the run or dispatched work');
          let repairs = 0;
          let offered: IssuedSessionExecution | undefined;
          const native: typeof normalInvoke = async (plan, _cwd, opts) => {
            if (opts?.readonlyInvocation) {
              assert(opts.providerSessionId === 'source-witness', 'the independent role must retain its own native identity');
              opts.beforeSpawn?.();
              const observations = [source, ...(scoped.length > 1 ? [second] : [])].map((file, expectation) => {
                if (action === 'observe-missing') return { expectation, status: 'missing_evidence', actual: 'Required device observation did not execute', evidence: [] };
                const observed = fs.readFileSync(path.join(root, file), 'utf8');
                const authorityReviewed = expectation === 0 && plan.stdin?.includes('作者实际尝试后报告以下事项')
                  && plan.stdin.includes('Missing authority for the shared navigation');
                return { expectation, status: observed.includes(expectation === 0 ? 'Add Card' : 'Shown') ? 'satisfied' : 'counterexample',
                  actual: observed, evidence: [file + '#' + observed],
                  ...(authorityReviewed && action !== 'authorization-with-repair' && { author_action: false }) };
              });
              const text = [
                { type: 'thread.started', thread_id: 'source-witness' },
                { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ tools: [], results: observations }) } },
                { type: 'turn.completed' },
              ].map(row => JSON.stringify(row)).join('\n') + '\n';
              return { exitCode: 0, stdout: text, stderr: '', command: plan.label, provider_session_id: 'source-witness',
                completion_observed: true, readonly_enforced: true };
            }
            assert(opts?.providerSessionId === 'original-author', `${ownerKind}/${action}: feedback did not reach the original native identity: `
              + JSON.stringify({ id: opts?.providerSessionId, supplied: offered?.request.context.provider_session_id, prompt: plan.stdin?.split('\n').at(-1) }));
            assert(plan.stdin?.includes(expected.close_condition) && (repairs || plan.stdin.includes('Done opens Bank List')), 'original result and closing observation were omitted');
            authorPrompt ??= plan.stdin;
            const outcome = action === 'cannot' || action === 'authorization-declined' || action === 'authorization-with-repair' ? { cannot_continue: [{ expectation: 0,
              attempted: 'Tried the authorized route', reason: 'Missing authority for the shared navigation', responsibility: 'authorization' }] }
              : action.endsWith('design') ? { cannot_continue: [{ expectation: 0, attempted: 'Checked the current flow contract',
                reason: 'The accepted design itself points to Bank List', responsibility: 'local_design',
                design_ref: action === 'local-design' ? 'view:development/node:return'
                  : action === 'suffixed-design' ? 'view:development/node:return#AC-1' : 'decision:untyped-choice' }] } : {};
            const text = [{ type: 'thread.started', thread_id: 'original-author' },
              { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(outcome) } },
              { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
            const id = String(opts.extraEnv?.MAISON_GOAL_ATTEMPT);
            if (id.length) save(path.join(runDir, 'phases', 'work-unit-author', id, 'agent-events.jsonl'), text);
            opts.beforeSpawn?.();
            if (action === 'repair') {
              if (refreshTools) {
                const issued = readExecutionRequestOriginal(runDir, id)?.request;
                const boundary = issued?.write_boundary;
                assert(priorReport && issued && boundary && issued.pre_snapshot?.entries.some(entry => entry.path === priorReport)
                  && workUnitWriteDisposition(boundary, priorReport, issued.snapshot_options) === 'denied',
                  'historical tool original outside the run tree must stay signed and protected');
                assert(workUnitWriteDisposition(boundary, path.posix.join(path.posix.dirname(priorReport), 'notes.md')) === 'observed',
                  'adjacent ordinary report notes remain editable');
                const candidate = captureWorkUnitCandidate(root, manifest.feature, manifest.run_id);
                for (const file of existingIncidental) write(file, 'after');
                updateLocalConfig(root, current => ({ ...current, toolchain: { probe: { last_attempt: { summary: 'after' } } } }));
                assert(captureWorkUnitCandidate(root, manifest.feature, manifest.run_id) === candidate, 'tool refresh and notes changed the product candidate');
              }
              write(source, 'export const page = "Add Card";');
              evidence('mechanical-confirmation', 'satisfied', expected.close_condition);
            }
            if (action === 'changed-observations') {
              const pages = ['Crash', 'Bank List', 'Add Card'];
              write(source, `export const page = "${pages[repairs]}";`);
              write(currentDraft, `Draft from attempt ${repairs + 1}`);
              evidence('mechanical-observation-' + repairs, repairs < 2 ? 'counterexample' : 'satisfied', 'Done produces ' + pages[repairs]);
            }
            if (action === 'authorization-declined') {
              write(second, 'export const banner = "Shown";');
              evidence('mechanical-updated-other', 'counterexample', 'Done opens Bank List');
            }
            repairs++;
            return { exitCode: 0, stdout: text, stderr: '', command: plan.label,
              completion_observed: true, provider_session_id: 'original-author' };
          };
          __testing_setInvokeAgent(native);
          Object.assign(fakeNative, { invokeAgentHeadless: native });
          const runtime = new GoalPhaseRuntime(ownerKind === 'session' ? { sessionHandoff: { onRequest: request => { offered = request; } } }
            : action === 'cancel' ? { executionControls: { signal: AbortSignal.abort('test cancellation') } } : {});
          const first = await runtime.constructWorkUnit(manifest, root, frameworkRoot, owner, emit);
          if (ownerKind === 'session') {
            assert(first.status === 'handoff' && offered, `${manifest.requirement}: ${JSON.stringify(first)}`);
            const bound = offered as IssuedSessionExecution;
            assert(bound.request.context.phase === 'work-unit-author',
              'saved current feedback must reach the original author before another independent request');
            const result = await runGoalModeSessionStep({ projectRoot: root, frameworkRoot, feature: manifest.feature, runId: manifest.run_id,
              runMode: 'attended', adapter: 'codex', action: 'execute', requestPath: path.resolve(runDir, bound.reference.path) });
            assert(result.status !== 'waiting', JSON.stringify(result));
          } else {
            assert(first.status === (action === 'repair' ? 'complete' : action === 'observe-only' ? 'verified' : 'wait'),
              `${manifest.requirement}: ${JSON.stringify(first)}`);
            if (action === 'no-progress' || action === 'changed-observations' || action === 'authorization-with-repair') assert(first.noProgress, JSON.stringify(first));
            if (action === 'cannot' || action === 'authorization-declined' || action === 'authorization-with-repair') {
              for (const detail of ['Tried the authorized route', 'Missing authority for the shared navigation', '原授权方可补', '续点 独立预期 0']) {
                assert(first.detail.includes(detail), first.detail);
              }
            }
            if (action === 'observe-missing') assert(first.detail.includes('Required device observation did not execute'), first.detail);
            // plan 0dad87e7 §4.1: a single-result author revises derived design itself; nothing goes to the design owner,
            // and the unchanged result is bounded by the no-progress guard. CU routing is covered at the construction loop.
            if (action.endsWith('design')) assert(first.noProgress && !first.design, JSON.stringify(first));
          }
          if (action === 'local-design') {
            // The author can revise derived design and implement feedback within the original authority.
            const blueprintFile = path.join(root, 'doc/features/demo/blueprint/component-blueprint.yaml');
            const prompt = authorPrompt ?? '';
            assert(prompt.includes(`查阅当前蓝图 ${blueprintFile} 和八章稿 ${blueprintFile.replace(/\.yaml$/, '.review.md')}`), prompt);
            assert(prompt.includes('独立设计对照中的本单事项按最终候选上的可观察行为关闭。涉及派生设计文字的调整可在授权内修订并在实现里落实。')
              && prompt.includes('view:development/node:return The design leaves the return page undefined；可观察关闭条件 Define the return page as Add Card'), prompt);
            assert(prompt.includes('可在原授权内修改蓝图和 CU 的派生文字') && prompt.includes('CU 文稿不扩大写权')
              && prompt.includes('八章稿沿现有投影从蓝图再生') && prompt.includes('需要记录调整及原因时，可在最终 JSON 的 local_design 列出'), prompt);
          }
          assert(repairs === limit, `${action} used ${repairs} author requests, expected ${limit}`);
          if (action === 'repair') assert(fs.readFileSync(path.join(root, source), 'utf8').includes('Add Card'), 'native author did not make the repair');
          if (refreshTools) {
            const proof = events();
            const writes = proof.find(row => row.type === 'phase_write_observed' && row.phase === 'work-unit-author');
            const unexpected = proof.find(row => row.type === 'phase_write_violation');
            assert(!unexpected && [...existingIncidental, 'framework.local.json'].every(file => writes?.observations?.some(
              (entry: { path: string; owner: unknown }) => entry.path === file && entry.owner === null)), 'the author return stopped or lost the incidental changes');
            assert(authorToolTargets(root, proof).join() === source, 'incidental changes entered the tool targets');
          }
          if (action === 'changed-observations') {
            const proof = events();
            const writes = proof.filter(row => row.type === 'phase_write_observed' && row.phase === 'work-unit-author');
            assert(!proof.some(row => row.type === 'phase_write_violation') && writes.flatMap(row => (row.observations ?? [])
              .filter((entry: { path: string; owner: unknown }) => entry.path === currentDraft && entry.owner === null)
              .map((entry: { how: string }) => entry.how)).join() === 'added,modified', 'current requirement draft must stay observed across both calls');
          }
          assert(events().filter(row => row.type === 'agent_invoke_start' && row.phase === 'work-unit-author').length === limit + 1, 'duplicate author dispatch');
          if (limit) assert(!!readExecutionRequestOriginal(runDir, 'work-unit-author-i3')?.request.context.provider_session_id, 'original author identity missing from feedback request');
        } finally {
          if (owner) releaseRunOwner(runDir, owner);
          __testing_setInvokeAgent(null);
          Object.assign(fakeNative, { invokeAgentHeadless: normalInvoke });
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      } finally { Object.assign(observations, { readIndependentRequestExpectations: saved, readIndependentDesignComparison: savedComparison }); }
    },
  })),
  {
    name: 'construction refreshes its derived blueprint review before the next independent consumer',
    run: async () => {
      for (const scenario of ['process', 'session', 'unchanged', 'review-only', 'manual-with-blueprint', 'direct-close', 'excluded', 'failed-author', 'rejected-write',
        'invalid-blueprint', 'verify-only', 'manual-before-signing', 'json-resubmit', 'resubmit-newer-blueprint', 'session-resume-manual'] as const) {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-unit-review-projection-')));
        const frameworkRoot = path.resolve(__dirname, '../../..');
        const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
        const original = observations.readIndependentRequestExpectations;
        const requirement = '直接读取 app/state.ts，确认有效状态为 ready。' + (scenario === 'excluded'
          ? '不要修改 doc/features/design-sync/blueprint/component-blueprint.review.md。' : '');
        const expected = { source_ref: 'doc/request.md', initial_state: '候选含状态声明', action: '读取 app/state.ts',
          expected_result: '有效状态为 ready', close_condition: '定位当前有效状态声明' };
        let owner: WorkUnitExecutionContext['owner'] | undefined;
        let runDir: string | undefined;
        try {
          Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [expected], sources: [{
            source_ref: 'doc/request.md', text: requirement, sha256: createHash('sha256').update(requirement).digest('hex'),
          }], interpretations: [], invokeId: 'source-original', providerSessionId: 'independent-review' }) });
          const manifest = buildInitialDesignGoalManifest({ feature: 'design-sync', run_id: 'unit-1', adapter: 'codex', requirement,
            unattended: { write_mode: 'full-access', approval_mode: 'never' },
            adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' },
            initial_design: { completion_target: 'feature', requested_results: ['确认有效状态'], requested_phases: scenario === 'verify-only' ? ['review'] : [] },
          }, { projectRoot: root });
          const write = (file: string, bytes: string) => {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(file, bytes);
          };
          write(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Static workspace',
            project_profile: { name: 'generic' }, architecture: oneLayer('app') }));
          write(path.join(root, 'build-profile.json5'), JSON.stringify({ modules: [{ name: 'main', srcPath: './app' }] }));
          write(path.join(root, 'doc/request.md'), requirement);
          write(path.join(root, 'app/state.ts'), 'export const state = "ready";\n');
          const blueprintFile = path.join(root, 'doc/features/design-sync/blueprint/component-blueprint.yaml');
          const blueprint = { artifact: 'component-blueprint@1', blueprint_id: manifest.feature, component_id: manifest.feature, revision: 1,
            review_summary: { summary: '旧设计取舍：从入口选择。' },
            design_views: [{ view_id: 'development', nodes: [{ node_id: 'status', acceptance: { criteria: [] },
              provenance: { source_ref: 'doc/request.md', evidence_strength: 'authoritative' } }] }] };
          write(blueprintFile, JSON.stringify(blueprint));
          const draft = materializeBlueprintReview(root, manifest.feature, {}, { requireTrustedSources: true });
          assert(draft.status === 'refreshed', JSON.stringify(draft));
          const beforeReview = fs.readFileSync(draft.path, 'utf8');
          const manualReview = beforeReview + '\n人工备注，仅供人读。\n';
          if (scenario === 'manual-before-signing') write(draft.path, manualReview);
          runDir = path.resolve(root, manifest.report_dir);
          createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
          const ownerKind = scenario === 'session' || scenario === 'session-resume-manual' ? 'session' : 'process';
          const control = ensureRunControl(runDir, manifest.run_id);
          const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch,
            { kind: ownerKind, owner_id: 'projection-runner', pid: process.pid, ...(ownerKind === 'session' ? { lease_ms: 60_000 } : {}) });
          assert(acquired.ok, 'owner fence missing');
          owner = { ...acquired.token, kind: ownerKind };
          const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir!, 'events.jsonl'), JSON.stringify({
            ts: new Date().toISOString(), run_id: manifest.run_id, ...event,
          }) + '\n');
          emit({ type: 'run_start' });
          const candidate = captureWorkUnitCandidate(root, manifest.feature, manifest.run_id);
          const reads: Array<{ review: string; prompt: string }> = [];
          let authorCalls = 0;
          const editBlueprint = () => {
            blueprint.review_summary.summary = scenario === 'resubmit-newer-blueprint' && authorCalls > 1
              ? '较新设计取舍：延迟显示状态。' : '当前设计取舍：直接显示状态。';
            write(blueprintFile, scenario === 'invalid-blueprint' ? '{invalid' : JSON.stringify(blueprint));
          };
          const read = (prompt?: string) => reads.push({ review: fs.readFileSync(draft.path, 'utf8'), prompt: prompt ?? '' });
          const authorReply = () => {
            authorCalls++;
            if (scenario === 'review-only' || scenario === 'manual-with-blueprint' && authorCalls === 1) write(draft.path, manualReview);
            if (scenario !== 'review-only' && scenario !== 'unchanged'
              && (scenario !== 'direct-close' || authorCalls > 1)
              && (scenario !== 'manual-with-blueprint' && scenario !== 'json-resubmit' || authorCalls === 1)) editBlueprint();
            if ((scenario === 'json-resubmit' || scenario === 'resubmit-newer-blueprint') && authorCalls === 1) return '已保留施工改动。';
            if (scenario === 'rejected-write') write(path.join(root, 'doc/request.md'), '未经授权改写的用户原件。');
            return (scenario === 'direct-close' || scenario === 'manual-with-blueprint') && authorCalls === 1 ? { verify: 'all' } : {};
          };
          const verifierReply = { results: [{ expectation: 0, status: 'satisfied', actual: '有效状态为 ready',
            evidence: ['app/state.ts#L1'] }] };
          const nativeOutput = (session: string, reply: object | string) => [{ type: 'thread.started', thread_id: session },
            { type: 'item.completed', item: { type: 'agent_message', text: typeof reply === 'string' ? reply : JSON.stringify(reply) } },
            { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
          if (scenario === 'verify-only') editBlueprint();

          let result;
          if (ownerKind === 'session') {
            let issued: IssuedSessionExecution | undefined;
            const step = () => new GoalPhaseRuntime({ sessionHandoff: { onRequest: value => { issued = value; } } })
              .constructWorkUnit(manifest, root, frameworkRoot, owner!, emit);
            const deliver = (reply: object, edit = false) => {
              const signed = issued;
              assert(signed, 'session execution request was not issued');
              const phase = signed.request.context.phase;
              const binding = capturePhaseBinding(runDir!, signed);
              emit({ type: 'agent_process_bound', phase, invoke_id: signed.request.invoke_id,
                owner_id: owner!.owner_id, owner_epoch: owner!.epoch, binding_snapshot: binding });
              if (edit) {
                editBlueprint();
                if (scenario === 'session-resume-manual') write(draft.path, manualReview);
              }
              const independent = phase === 'work-unit-verifier';
              const session = independent ? 'independent-review' : 'construction-writer';
              write(path.join(runDir!, path.dirname(signed.reference.path), 'agent-events.jsonl'), nativeOutput(session, reply));
              emit({ type: 'agent_process_settled', phase, invoke_id: signed.request.invoke_id,
                completion_observed: true, exit_code: 0, ...(independent ? { readonly_enforced: true } : {}) });
              acceptSessionExecution({ runDir: runDir!, issued: signed, report: { status: 'passed', phase, details: JSON.stringify(reply) }, emit });
            };
            assert((await step()).status === 'handoff', 'author was not issued');
            assert((issued as IssuedSessionExecution | undefined)?.request.context.phase === 'work-unit-author', 'first call must be the author');
            authorCalls++;
            deliver(scenario === 'session-resume-manual' ? { verify: 'all' } : {}, true);
            assert((await step()).status === 'handoff', 'verifier was not issued');
            const verifier = issued as IssuedSessionExecution | undefined;
            assert(verifier?.request.context.phase === 'work-unit-verifier', 'next call must be the independent verifier');
            read(verifier.request.context.instruction);
            deliver(verifierReply);
            if (scenario === 'session-resume-manual') {
              assert((await step()).status === 'handoff', 'the authorized verification reply did not reach its author');
              assert((issued as IssuedSessionExecution | undefined)?.request.context.phase === 'work-unit-author', 'author did not resume after verification');
              authorCalls++;
              deliver({});
            }
            result = await step();
          } else {
            __testing_setInvokeAgent(async (plan, _cwd, opts) => {
              opts?.beforeSpawn?.();
              const independent = opts?.readonlyInvocation === true;
              if (independent) read(plan.stdin);
              const reply = independent ? verifierReply : authorReply();
              const failed = !independent && scenario === 'failed-author';
              return { exitCode: failed ? 1 : 0, stdout: nativeOutput(independent ? 'independent-review' : 'construction-writer', reply),
                stderr: '', command: plan.label, completion_observed: !failed,
                provider_session_id: independent ? 'independent-review' : 'construction-writer',
                ...(independent ? { readonly_enforced: true } : {}) };
            });
            result = await new GoalPhaseRuntime().constructWorkUnit(manifest, root, frameworkRoot, owner, emit);
          }
          const failed = scenario === 'failed-author' || scenario === 'rejected-write';
          assert(result.status === (failed ? 'wait' : scenario === 'verify-only' ? 'verified' : 'complete'),
            scenario + ' outcome ' + JSON.stringify(result));
          assert(reads.length === (failed ? 0 : 1), scenario + ' dispatched extra independent verification');
          const secondAuthor = ['direct-close', 'manual-with-blueprint', 'session-resume-manual', 'json-resubmit', 'resubmit-newer-blueprint'].includes(scenario);
          assert(authorCalls === (scenario === 'verify-only' ? 0 : secondAuthor ? 2 : 1),
            scenario + ' dispatched extra author work');
          const afterReview = fs.readFileSync(draft.path, 'utf8');
          if (scenario === 'process' || scenario === 'session' || scenario === 'direct-close' || scenario === 'json-resubmit') {
            const after = loadBlueprintReviewSource(root, manifest.feature);
            assert(beforeReview !== after.markdown, 'the authorized source change must affect the human projection');
            assert(afterReview === after.markdown, scenario + ' completion kept an obsolete review');
            assert(reads[0].review === (scenario === 'direct-close' ? beforeReview : after.markdown),
              scenario + ' the independent consumer read the wrong design revision');
          } else {
            const hasManualReview = ['review-only', 'manual-with-blueprint', 'manual-before-signing', 'session-resume-manual'].includes(scenario);
            assert(afterReview === (hasManualReview ? manualReview : beforeReview),
              scenario + ' rewrote an unrelated, failed or protected review');
            if (['excluded', 'invalid-blueprint', 'manual-with-blueprint', 'manual-before-signing',
              'session-resume-manual', 'resubmit-newer-blueprint'].includes(scenario)) {
              assert(reads[0].prompt.includes('不作为当前设计依据') && result.detail.includes('不作为当前设计依据'),
                scenario + ' hid the unchanged review from independent feedback or the completion outcome');
              assert(!reads[0].prompt.includes(' 和八章稿 ' + draft.path),
                scenario + ' still instructed the verifier to consult the stale review');
            }
          }
          const records = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8');
          assert(!records.includes('"type":"harness_start"'), scenario + ' issued an extra tool operation');
          if (scenario === 'rejected-write') {
            assert(records.includes('"type":"phase_write_violation"'), 'the source write was not rejected by the real runtime');
          }
          assert(captureWorkUnitCandidate(root, manifest.feature, manifest.run_id) === candidate, scenario + ' changed the product candidate');
        } finally {
          if (owner && runDir) releaseRunOwner(runDir, owner);
          Object.assign(observations, { readIndependentRequestExpectations: original });
          __testing_setInvokeAgent(null);
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    },
  },
  {
    name: 'a DSH work unit reissues the same material once without the exhausted native session',
    run: async () => {
      for (const phase of ['work-unit-author', 'work-unit-verifier'] as const) {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-unit-context-full-')));
        const frameworkRoot = path.resolve(__dirname, '../../..');
        const author = phase === 'work-unit-author';
        const pin = { adapter: 'deepseek-harness', value: 'fixture/model', provider: 'fixture', source: 'user' as const,
          config_source: path.join(root, 'profiles/headless/cordis.patch.yml'), route_identity: 'a'.repeat(64) };
        const manifest = buildInitialDesignGoalManifest({ feature: 'demo', run_id: 'overflow', adapter: pin.adapter, adapter_model_pin: pin,
          requirement: 'Check the current candidate', initial_design: {
            completion_target: 'feature', requested_results: ['Check the current candidate'], requested_phases: [],
          } },
        { projectRoot: root });
        const runDir = path.resolve(root, manifest.report_dir);
        const oldSid = 'original-native';
        const target = 'src/result.ets';
        const resolution: PhaseWriteBoundaryResolution = { projectRoot: root, feature: manifest.feature, phaseOrder: [],
          protectedRoots: ['src'], diagnostics: [], unresolvedSourcePhases: [], executionRole: author ? 'author' : 'verifier',
          domains: author ? [{ owner: phase, kind: 'source', match: 'exact', path: target, source: 'fixture' }] : [] };
        const material = ['Check the current candidate', { candidate_sha256: 'f'.repeat(64),
          expectations: [{ result: 'current candidate' }], expectation_numbers: [7], tools: [] }];
        const native = (sid: string) => [
          { type: 'session', sessionId: sid },
          { type: 'tool_result', status: 'completed' },
          { type: 'final', sessionId: sid, text: '', reason: { kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED' } } },
        ].map(event => JSON.stringify(event)).join('\n') + '\n';
        let owner: WorkUnitExecutionContext['owner'] | undefined;
        try {
          fs.mkdirSync(path.join(root, 'src'));
          fs.writeFileSync(path.join(root, target), 'before');
          createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
          ensureRunControl(runDir, manifest.run_id);
          const acquired = casAcquireRunOwner(runDir, manifest.run_id, 0, { kind: 'session', owner_id: 'fixture-owner' });
          assert(acquired.ok, 'owner missing');
          owner = { ...acquired.token, kind: 'session' };
          const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'),
            JSON.stringify({ ...event, run_id: manifest.run_id, ts: new Date().toISOString() }) + '\n');
          const contexts: WorkUnitExecutionContext[] = [];
          const runtime = new GoalPhaseRuntime({ executor: { execute: async context => {
            contexts.push(context);
            const issued = readExecutionRequestOriginal(runDir, context.attemptId);
            assert(issued, 'the runtime must publish a real request');
            const binding = phaseBindingCapture(context, issued);
            binding.beforeSpawn();
            emit({ type: 'agent_process_bound', phase, invoke_id: context.attemptId, ...binding.fields() });
            const first = contexts.length === 1;
            const sid = first ? oldSid : 'fresh-native';
            const stdout = native(sid);
            if (first && author) fs.writeFileSync(path.join(root, target), 'survived the first invocation');
            if (!first && author) {
              const sha = createHash('sha256').update('survived the first invocation').digest('hex');
              assert(issued.request.pre_snapshot?.entries.some(entry => entry.path === target && entry.sha256 === sha),
                'the new request starts at the actual preserved author write');
            }
            fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), stdout);
            return { phase, status: 'failed', exitCode: 1, stdout, stderr: '', command: 'native fixture',
              provider_session_id: sid, readonly_enforced: !author, terminal_failure_observed: true,
              nativeSessionRebuildReason: first ? providerSessionUnavailableReason(context.adapter, oldSid, stdout, '') : undefined };
          } } });
          const result = await runtime.invokeDesignOwner(manifest, root, frameworkRoot, owner,
            author ? 'author' : 'questioning', material[0] as string,
            { pre: capturePhaseInvocationSnapshot(resolution), resolution, options: undefined, material },
            emit, true, undefined, phase, oldSid);
          assert(!result.ok && contexts.length === 2, 'a failed new native session does not buy a second rebuild');
          const [first, second] = contexts;
          assert(first.provider_session_id === oldSid && second.provider_session_id === undefined, 'the new session cannot inherit the overflowing SID');
          assert(JSON.stringify(first.workInput) === JSON.stringify(second.workInput), 'signed candidate and numbered material must stay identical');
          assert(first.adapterModel === second.adapterModel && JSON.stringify(first.authority) === JSON.stringify(second.authority),
            'a context rebuild preserves the original model and authority');
          assert(second.instruction?.includes('只继续剩余获准事项'), 'the rebuilt request explains how to preserve completed actions');
          if (author) assert(fs.readFileSync(path.join(root, target), 'utf8') === 'survived the first invocation', 'author writes remain in the working tree');
        } finally {
          if (owner) releaseRunOwner(runDir, owner);
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    },
  },
  {
    name: 'public attended next rebuilds the accepted DSH overflow ticket once and preserves a fresh failure',
    run: async () => {
      const projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'attended-overflow-')));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const observation = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const originalExpectations = observation.readIndependentRequestExpectations;
      const adapter = 'deepseek-harness', feature = 'demo', runId = 'attended-overflow', sid = 'original-native';
      const requirement = 'Observe the existing feature only';
      const pin = { adapter, value: 'fixture/model', provider: 'fixture', config_source: path.join(projectRoot, 'profiles/headless/cordis.patch.yml'),
        route_identity: 'a'.repeat(64) };
      const manifest = buildInitialDesignGoalManifest({ feature, run_id: runId, adapter, adapter_model_pin: pin, requirement,
        initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: ['review'] } }, { projectRoot });
      const runDir = path.resolve(projectRoot, manifest.report_dir);
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'),
        JSON.stringify({ ...event, run_id: runId, ts: new Date().toISOString() }) + '\n');
      const recordFailure = (issued: IssuedSessionExecution, nativeSid: string, reason: { code: string }, detail: string) => {
        const context = issued.request.context;
        const bytes = [{ type: 'session', sessionId: nativeSid },
          { type: 'final', sessionId: nativeSid, reason: { kind: 'error', error: reason }, text: '' }].map(row => JSON.stringify(row)).join('\n') + '\n';
        const binding = capturePhaseBinding(runDir, issued);
        emit({ type: 'agent_process_bound', phase: context.phase, invoke_id: issued.request.invoke_id, pid: process.pid,
          owner_id: context.owner.owner_id, owner_epoch: context.owner.epoch, binding_snapshot: binding });
        fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), bytes);
        emit({ type: 'agent_process_settled', phase: context.phase, invoke_id: issued.request.invoke_id, status: 'failed',
          ...invocationEndFacts({ exitCode: 1, provider_session_id: nativeSid, terminal_failure_observed: true, readonly_enforced: true,
            nativeSessionRebuildReason: context.provider_session_id
              ? providerSessionUnavailableReason(adapter, context.provider_session_id, bytes, '') : undefined }) });
        const report = { status: 'failed' as const, phase: context.phase, details: detail };
        acceptSessionExecution({ runDir, issued, report, emit });
        assert(fs.readFileSync(sessionToolEventsLogPath(runDir, issued)!, 'utf8') === bytes, 'readback uses the same archived native event bytes');
        return report;
      };
      try {
        fs.mkdirSync(path.join(projectRoot, 'doc'));
        fs.writeFileSync(path.join(projectRoot, 'doc/requirement.md'), requirement);
        fs.writeFileSync(path.join(projectRoot, 'framework.config.json'), JSON.stringify({
          schema_version: '1.1', project_name: 'Fixture', project_profile: { name: 'generic' },
        }));
        createGoalRun({ projectRoot, frameworkRoot, manifest, chain: [] });
        const expectation = { source_ref: 'doc/requirement.md', initial_state: 'fixture is ready', action: 'observe',
          expected_result: 'view is visible', close_condition: 'record the view' };
        Object.assign(observation, { readIndependentRequestExpectations: () => ({ items: [expectation], sources: [],
          interpretations: [], invokeId: 'source-original', providerSessionId: sid }) });
        __testing_setInvokeAgent(() => { throw new Error('the test may issue tickets but cannot call a model'); });
        const next = () => runGoalModeSessionStep({ projectRoot, frameworkRoot, feature, runId, adapter, runMode: 'attended', sessionFallback: true });
        assert((await next()).phase === 'work-unit-verifier', 'the public entry issues the original ticket');
        const first = readSessionExecution(runDir)!;
        assert(first.request.context.provider_session_id === sid, 'the first ticket resumes the existing verifier');
        const firstReport = recordFailure(first, sid, { code: 'CONTEXT_WINDOW_EXCEEDED' }, 'native context overflow');
        const accepted = acceptedSessionReport(runDir, first);
        assert((accepted?.event as { nativeSessionRebuildReason?: string } | undefined)?.nativeSessionRebuildReason === 'provider_session_context_window_exceeded',
          'the accepted event already stores the native reason');
        assert((await next()).type === 'phase_execute_request', 'next exposes the one fresh ticket');
        const retry = readSessionExecution(runDir)!;
        assert(retry.request.context.provider_session_id === undefined, 'the next ticket drops the exhausted SID');
        assert(!!accepted?.postSnapshot && retry.request.pre_snapshot?.sha256 === accepted.postSnapshot.sha256,
          'the replacement starts at the accepted post-snapshot');
        for (const key of ['workInput', 'authority', 'adapterModel', 'user_deadline_at'] as const) {
          assert(JSON.stringify(retry.request.context[key]) === JSON.stringify(first.request.context[key]), 'original request differs: ' + key);
        }
        assert((await next() as { request?: { sha256: string } }).request?.sha256 === retry.reference.sha256, 'repeated next returns the same outstanding ticket');
        assert(acceptSessionExecution({ runDir, issued: first, report: firstReport, emit }).duplicate, 'old receipt stays idempotent');
        recordFailure(retry, 'fresh-native', { code: 'UNAVAILABLE' }, 'fresh native execution failed');
        const end = await next() as { type: string; result?: { halt_reason: string } };
        assert(end.type === 'goal_session_result' && end.result?.halt_reason === 'executor_waiting', 'a fresh failed request stays failed');
        assert((await next()).type === 'goal_session_result', 'next does not return to the old exhausted session');
        const starts = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').split('\n').filter(line => line.includes('"type":"agent_invoke_start"'));
        assert(starts.length === 2, 'only the original ticket and its one replacement are issued');
      } finally {
        __testing_setInvokeAgent(null);
        Object.assign(observation, { readIndependentRequestExpectations: originalExpectations });
        clearFrameworkConfigCache();
        fs.rmSync(projectRoot, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'an attended independent execution uses its issued adapter and returns next to the delivery adapter',
    run: async () => {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'independent-model-handoff-')));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const model = 'claude-opus-4-5';
      const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const oldExpectations = observations.readIndependentRequestExpectations;
      const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const oldInvoke = native.invokeAgentHeadless;
      const manifest = buildInitialDesignGoalManifest({ feature: 'independent-pin', run_id: 'native-pin-1', adapter: 'codex',
        requirement: 'Confirm the visible result.', adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' },
        initial_design: { completion_target: 'feature', requested_results: ['Confirm the visible result'], requested_phases: ['review'] } }, { projectRoot: root });
      const runDir = path.resolve(root, manifest.report_dir);
      const local = path.join(root, 'framework.local.json');
      const save = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value) + '\n', 'utf8');
      let owner: WorkUnitExecutionContext['owner'] | undefined;
      try {
        createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
        const settings = path.join(root, 'settings.json');
        save(settings, {});
        save(local, { schema_version: '1.0', independent_verifier: {
          adapter: 'claude', value: model, source: 'user', provider: 'anthropic', config_source: settings,
        } });
        const expectation = { source_ref: 'requirement', initial_state: 'ready', action: 'open result', expected_result: 'visible', close_condition: 'confirm output' };
        Object.assign(observations, { readIndependentRequestExpectations: () => ({
          items: [expectation], sources: [], interpretations: [], invokeId: 'request-original', providerSessionId: 'source-context',
        }) });
        const control = ensureRunControl(runDir, manifest.run_id);
        const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'selector' });
        assert(acquired.ok, 'fixture requires an active attended owner');
        owner = { ...acquired.token, kind: 'session' };
        const log = path.join(runDir, 'events.jsonl');
        const emit = (event: Record<string, unknown>) => fs.appendFileSync(log, JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
        emit({ type: 'run_start', run_id: manifest.run_id });
        let own: IssuedSessionExecution | undefined;
        const runtime = new GoalPhaseRuntime({ sessionHandoff: { onRequest: request => { own = request; } } });
        const result = await runtime.constructWorkUnit(manifest, root, frameworkRoot, owner, emit);
        assert(result.status === 'handoff' && own && own.request.context.adapter === 'claude'
          && own.request.context.phase === 'work-unit-verifier', JSON.stringify(result));
        const issued = own as IssuedSessionExecution;
        save(local, { schema_version: '1.0', independent_verifier: { adapter: 'codex', value: 'gpt-5.5', source: 'user' } });
        const execution: typeof oldInvoke = async (plan, _cwd, options) => {
          assert(plan.adapterName === 'claude' && plan.modelBinding === issued.request.context.adapterModel && options?.readonlyInvocation === true,
            'attended execution must use the issued independent binding');
          options.beforeSpawn?.();
          const sid = 'authoritative-independent-sid';
          const report = JSON.stringify({ results: [{ expectation: 0, status: 'missing_evidence', actual: 'No current observation', evidence: [] }] });
          const raw = [{ type: 'system', subtype: 'init', session_id: sid }, { type: 'result', subtype: 'success', session_id: sid, result: report }]
            .map(record => JSON.stringify(record)).join('\n') + '\n';
          fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
          return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: sid,
            completion_observed: true, readonly_enforced: true };
        };
        Object.assign(native, { invokeAgentHeadless: execution });
        const received = await runGoalModeSessionStep({ projectRoot: root, frameworkRoot, feature: manifest.feature, adapter: 'claude',
          runId: manifest.run_id, runMode: 'attended', action: 'execute', requestPath: path.resolve(runDir, issued.reference.path) });
        assert(received.status === 'passed', JSON.stringify(received));
        assert(/--adapter['"]?\s+['"]?codex/.test(String(received.next_command)), 'next must use the delivery adapter');
      } finally {
        if (owner) releaseRunOwner(runDir, owner);
        Object.assign(native, { invokeAgentHeadless: oldInvoke });
        Object.assign(observations, { readIndependentRequestExpectations: oldExpectations });
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'ended CodeAgent call rebuilds the same unit from current candidate and original feedback',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'work-unit-rebuild-'));
      try {
        const runDir = path.join(root, 'run-1');
        fs.mkdirSync(runDir);
        const old = context({ projectRoot: root, runDir, adapter: 'codeagent', phase: 'work-unit-author', attemptId: 'i1' });
        const { reference } = writePhaseExecutionRequestMaterial({ context: old, invokeId: 'work-unit-author-i1',
          purpose: old.phase, issuedAt: new Date().toISOString(), gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null, writeBoundary: null });
        fs.writeFileSync(path.join(runDir, 'events.jsonl'), [
          { type: 'agent_invoke_start', phase: old.phase, invoke_id: 'work-unit-author-i1', handoff_request: reference },
          { type: 'agent_invoke_end', phase: old.phase, invoke_id: 'work-unit-author-i1', status: 'passed', exit_code: 0 },
        ].map(row => JSON.stringify(row)).join('\n') + '\n');
        const next = context({ ...old, attemptId: 'i2', instruction: 'Current candidate. Feedback and original closing condition.' });
        const resumed = observeWorkUnitProviderSession(next);
        assert(!('status' in resumed) && !resumed.provider_session_id && resumed.instruction?.includes(next.instruction!)
          && resumed.instruction.includes('provider_session_resume_unsupported'), 'CodeAgent must rebuild the same unit after verified settlement');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'M2 executor contract: WorkUnitExecutionContext is deeply immutable and provider-private fields are absent',
    run: () => {
      const ctx = context();
      assert(Object.isFrozen(ctx), 'context must be frozen');
      assert(Object.isFrozen(ctx.chain), 'chain must be frozen');
      assert(Object.isFrozen(ctx.owner), 'owner must be frozen');
      assert(Object.isFrozen(ctx.runtimeFacts), 'runtime facts must be frozen');
      assert(Object.isFrozen(ctx.childEnv), 'child env must be frozen');
      const serialized = JSON.stringify(ctx).toLowerCase();
      for (const field of PHASE_EXECUTION_CONTEXT_FORBIDDEN_FIELDS) {
        assert(!serialized.includes(field), `provider-private field leaked: ${field}`);
      }
      const scrubbed = context({ childEnv: { HARNESS_DIFF_BASE_REF: 'attacker', KEEP: 'yes' } });
      assert(!('HARNESS_DIFF_BASE_REF' in scrubbed.childEnv), 'goal baseline env override was not scrubbed');
      assert(scrubbed.childEnv.KEEP === 'yes', 'unrelated child env changed');
    },
  },
  {
    name: 'M2 runtime preserves an absent historical baseline and rejects an invalid recorded SHA before execution',
    run: async () => {
      let invoked = false;
      const executor = new AttendedGoalPhaseExecutor(async (ctx) => {
        invoked = true;
        return { status: 'passed', phase: ctx.phase };
      });
      const runtime = new GoalPhaseRuntime();
      const legacy = context({
        owner: { run_id: 'run-1', owner_id: 'dry-run', epoch: 0, kind: 'session' },
        runtimeFacts: { receiptRequired: true, resume: false, successor: false },
      });
      const result = await runtime.executeExecutor(legacy, executor);
      assert(invoked && result.status === 'passed' && legacy.runtimeFacts.runBaseSha === undefined,
        'ordinary work must proceed without inventing a historical baseline');
      invoked = false;
      let error = '';
      try {
        await runtime.executeExecutor(context({ ...legacy, runtimeFacts: { ...legacy.runtimeFacts, runBaseSha: 'invalid' } }), executor);
      } catch (caught) {
        error = (caught as Error).message;
      }
      assert(error.includes('framework_corruption') && error.includes('run_base_sha'), error);
      assert(!invoked, 'runtime-owned fact failure must not be fed back to the agent');
    },
  },
  {
    name: 'M2 attended protocol has one host entry and runtime rejects missing injected executor',
    run: async () => {
      let rejected: unknown;
      try { await new GoalPhaseRuntime({
        args: [
          '--runtime-executor', 'attended',
          '--runtime-owner', 'session',
        ],
        ownerKind: 'session',
      }).run(); } catch (error) { rejected = error; }
      assert(String(rejected).includes('runtime owner, executor'), `runtime accepted implicit attended stdio executor: ${String(rejected)}`);
    },
  },
  {
    name: 'M2 owner fence: stale executor result cannot cross the runtime post-invoke boundary',
    run: async () => {
      const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'goal-runtime-fence-'));
      try {
        const control = ensureRunControl(runDir, 'run-1');
        const acquired = casAcquireRunOwner(runDir, 'run-1', control.current_epoch, {
          kind: 'process', owner_id: 'owner-1', pid: process.pid,
        });
        assert(acquired.ok, 'initial owner acquisition failed');
        const ctx = context({ runDir, owner: { ...acquired.token, kind: 'process' } });
        const executor = new AttendedGoalPhaseExecutor(async (actual) => {
          releaseRunOwner(runDir, actual.owner);
          const next = ensureRunControl(runDir, 'run-1');
          const replacement = casAcquireRunOwner(runDir, 'run-1', next.current_epoch, {
            kind: 'session', owner_id: 'owner-2',
          });
          assert(replacement.ok, 'replacement owner acquisition failed');
          return { status: 'passed', phase: actual.phase };
        });
        let rejected = false;
        try { await new GoalPhaseRuntime().executeExecutor(ctx, executor); }
        catch { rejected = true; }
        assert(rejected, 'stale executor result crossed the post-invoke fence');
      } finally {
        fs.rmSync(runDir, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'M2 attended executor: callback transport returns normalized output and cannot own a gate',
    run: async () => {
      let receivedPhase = '';
      const executor = new AttendedGoalPhaseExecutor(async (ctx) => {
        receivedPhase = ctx.phase;
        return { status: 'passed', phase: ctx.phase, details: 'host callback done' };
      });
      const result = await executor.execute(context({ owner: {
        run_id: 'run-1', owner_id: 'session-1', epoch: 2, kind: 'session',
      } }));
      assert(receivedPhase === 'coding', 'callback did not receive immutable context');
      assert(result.status === 'passed' && result.exitCode === 0, JSON.stringify(result));
      assert(result.command === 'phase_execute_request', JSON.stringify(result));
    },
  },
  {
    name: 'P1 detached executor: old phase timeout is not an author deadline and invocation output stays truthful',
    run: async () => {
      const plan = { argv: ['codex'], label: 'codex exec', env: {}, adapterName: 'codex' } as HeadlessInvokePlan;
      let called = 0;
      const executor = new DetachedGoalPhaseExecutor(
        (ctx) => ({ plan, cwd: ctx.projectRoot, options: { timeoutMs: 1234, extraEnv: { ...ctx.childEnv } } }),
        async (actualPlan, cwd, options) => {
          called += 1;
          assert(actualPlan.argv === plan.argv && actualPlan.adapterName === 'codex' && actualPlan.modelBinding === context().adapterModel && cwd === '/project', 'invocation plan/cwd drift');
          assert(options?.timeoutMs === undefined && options?.deadlineMs === undefined, 'old phase timeout leaked into the dedicated author');
          return {
            exitCode: 7,
            stdout: 'stdout',
            stderr: 'stderr',
            command: actualPlan.label,
            timed_out: true,
            duration_ms: 55,
            kill_attempted: true,
          };
        },
      );
      const result = await executor.execute(context());
      assert(called === 1, `called=${called}`);
      assert(result.status === 'failed', JSON.stringify(result));
      assert(result.exitCode === 7 && result.timed_out === true && result.duration_ms === 55, JSON.stringify(result));
      assert(result.stdout === 'stdout' && result.stderr === 'stderr', JSON.stringify(result));
    },
  },
  {
    name: 'P1 work-unit executor resumes only the exact author stream across milestones and isolates verifier or changed authority',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p1-native-recovery-'));
      const runDir = path.join(root, 'goal-runs', 'run-1');
      const dir = path.join(runDir, 'phases', 'coding', 'old-invoke');
      try {
        fs.mkdirSync(dir, { recursive: true });
        const authority = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
        const old = context({ projectRoot: root, runDir, authority, attemptId: 'old-attempt' });
        const material = { issuedAt: new Date().toISOString(), gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null, writeBoundary: null };
        writePhaseExecutionRequestMaterial({ ...material, context: old, invokeId: 'old-invoke' });
        fs.writeFileSync(path.join(dir, 'agent-events.jsonl'), JSON.stringify({ type: 'thread.started', thread_id: 'precise-alpha' }) + '\n');
        const starts = [{ type: 'agent_invoke_start', phase: 'coding', invoke_id: 'old-invoke' }];
        fs.writeFileSync(path.join(runDir, 'events.jsonl'), [...starts, { type: 'agent_invoke_end', invoke_id: 'old-invoke' }].map(row => JSON.stringify(row)).join('\n') + '\n');
        const observedContext = (overrides: Partial<WorkUnitExecutionContext> = {}) => {
          const requested = context({ projectRoot: root, runDir, authority, attemptId: 'new-invoke', ...overrides });
          const observed = observeWorkUnitProviderSession(requested);
          assert(!('status' in observed), `the original invocation is not yet reconciled: ${JSON.stringify(observed)}`);
          return createWorkUnitExecutionContext(requested, observed);
        };
        const continued = observedContext({ phase: 'ut' });
        validateWorkUnitExecutionContext(continued);
        assert(continued.provider_session_id === 'precise-alpha', 'UT milestone lost its author session');
        const rebuilt = rebuildWorkUnitExecutionContext(continued, '上下文压缩后缺少关键背景，按当前产物与上一反馈重建');
        assert(!rebuilt.provider_session_id && rebuilt.instruction?.includes('不等于无损'), 'context reconstruction claimed to preserve private native state');
        assert(observedContext({ phase: 'questioning' }).provider_session_id === undefined, 'verifier reused the author');
        assert(observedContext({ authority: { ...authority, write_mode: 'workspace-write' } }).provider_session_id === undefined, 'changed permissions reused native state');
        fs.writeFileSync(path.join(dir, 'agent-events.jsonl'), '');
        assert(observedContext().provider_session_id === undefined, 'missing native identity was invented');
        fs.writeFileSync(path.join(runDir, 'events.jsonl'), starts.map(row => JSON.stringify(row)).join('\n') + '\n');
        const outstandingBytes = fs.readFileSync(path.join(runDir, 'events.jsonl'));
        const outstanding = observeWorkUnitProviderSession(context({ projectRoot: root, runDir, authority, attemptId: 'new-invoke' }));
        assert('status' in outstanding && outstanding.status === 'waiting' && outstanding.details?.includes('old-invoke'),
          'another author started before the outstanding call was reconciled');
        assert(fs.readFileSync(path.join(runDir, 'events.jsonl')).equals(outstandingBytes), 'waiting observation fabricated an end or changed the original');
        fs.writeFileSync(path.join(dir, 'agent-events.jsonl'), JSON.stringify({ type: 'thread.started', thread_id: 'precise-alpha' }) + '\n');
        fs.appendFileSync(path.join(runDir, 'events.jsonl'), '{damaged line\n' + JSON.stringify({ type: 'orphan_reclaimed', invoke_id: 'old-invoke' }) + '\n');
        assert(observedContext().provider_session_id === 'precise-alpha', 'the existing orphan reconciliation did not unlock exact continuation');
        fs.writeFileSync(path.join(runDir, 'events.jsonl'), [...starts, { type: 'legacy_run_override', run_id: 'run-1' }].map(row => JSON.stringify(row)).join('\n') + '\n');
        assert(observedContext().provider_session_id === 'precise-alpha', 'the explicit legacy cleanup acknowledgement was ignored');
        writePhaseExecutionRequestMaterial({ ...material, context: { ...old, attemptId: 'later-attempt' }, invokeId: 'unclosed-new' });
        fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_invoke_start', phase: 'coding', invoke_id: 'unclosed-new' }) + '\n');
        const laterOutstanding = observeWorkUnitProviderSession(context({ projectRoot: root, runDir, authority, attemptId: 'new-invoke' }));
        assert('status' in laterOutstanding && laterOutstanding.status === 'waiting' && laterOutstanding.details?.includes('unclosed-new'),
          'a historical cleanup acknowledgement cleared a later outstanding author');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'DSH preflight fallback keeps only the exact compatible signed author SID',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-dsh-signed-preflight-'));
      try {
        const runDir = path.join(root, 'run-1');
        const authority = { write_mode: 'full-access' as const, approval_mode: 'never' as const, managed_execution_only: true as const };
        const previous = context({ projectRoot: root, runDir, adapter: 'deepseek-harness', adapterModel: 'same-frozen-model',
          phase: 'design-publication-author', authority, attemptId: 'old', provider_session_id: 'session-signed-author' });
        const dir = path.join(runDir, 'phases', previous.phase, 'old');
        fs.mkdirSync(dir, { recursive: true });
        const original = writePhaseExecutionRequestMaterial({ context: previous, invokeId: 'old', purpose: 'author', issuedAt: new Date().toISOString(),
          gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null, writeBoundary: null });
        const start = { type: 'agent_invoke_start', phase: previous.phase, invoke_id: 'old', handoff_request: original.reference };
        const detail = 'provider_authorization_unsupported: DSH 受管执行作者存在未获准组件，核正后继续；未启动模型请求';
        const end = { type: 'agent_invoke_end', phase: previous.phase, invoke_id: 'old', status: 'waiting',
          ...invocationEndFacts({ exitCode: 1, skipped: true, stderr: detail }) };
        const events = (ended = end, extra: object[] = []) => fs.writeFileSync(path.join(runDir, 'events.jsonl'), [start, ended, ...extra].map(row => JSON.stringify(row)).join('\n') + '\n');
        const observe = (overrides: Partial<WorkUnitExecutionContext> = {}) => observeWorkUnitProviderSession(context({ ...previous,
          provider_session_id: undefined, attemptId: 'new', ...overrides }));
        events();
        assert(observe().provider_session_id === previous.provider_session_id, 'preflight dropped the signed previous SID');
        assert(!observe({ adapterModel: 'different-model' }).provider_session_id, 'changed model reused the signed SID');
        assert(!observe({ authority: { ...authority, write_mode: 'workspace-write' } }).provider_session_id, 'changed authority reused the signed SID');
        assert(!observe({ phase: 'design-publication-verifier' }).provider_session_id, 'the reader inherited the author SID');
        events({ ...end, skipped: false });
        assert(!observe().provider_session_id, 'an arbitrary empty native stream reused the signed SID');
        events();
        fs.writeFileSync(path.join(dir, 'agent-events.jsonl'), JSON.stringify({ type: 'session', sessionId: 'session-conflicting' }) + '\n');
        assert(!observe().provider_session_id, 'conflicting new native ID reused the signed SID');
        fs.unlinkSync(path.join(dir, 'agent-events.jsonl'));
        events(end, [{ type: 'phase_write_violation', phase: previous.phase, invoke_id: 'old' }]);
        assert(!observe().provider_session_id, 'a write-boundary conflict reused the signed SID');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'P1 work-unit executor accepts non-chain milestones and forwards absolute deadline, observation and cancellation',
    run: async () => {
      const deadline = '2099-10-29T12:30:00.000Z';
      const controller = new AbortController();
      const observations: string[] = [];
      const actualContext = context({ phase: 'repair-implementation-and-tests', user_deadline_at: deadline });
      validateWorkUnitExecutionContext(actualContext);
      const executor = new DetachedGoalPhaseExecutor(() => ({ plan: { argv: ['codex'], label: 'codex exec' }, cwd: '/project',
        options: { timeoutMs: 1, deadlineMs: 1 } }), async (_plan, _cwd, options) => {
        assert(options?.userDeadlineAt === deadline && options.signal === controller.signal, 'explicit user control was lost');
        options.onObservation?.({ type: 'stdout', chunk: 'actual native fact' });
        return { exitCode: 1, command: 'codex exec', stdout: '', stderr: '', interrupted: true, completion_observed: true };
      });
      const result = await executor.execute(actualContext, { signal: controller.signal,
        onObservation: observation => { observations.push(observation.invoke_id); } });
      assert(result.status === 'waiting' && result.interrupted === true, 'interrupted invocation became completed');
      assert(observations.length === 0, 'a missing original request must not produce invented observation facts');
      let expiredCalls = 0;
      const expired = new AttendedGoalPhaseExecutor(async () => { expiredCalls++; return { status: 'passed' }; });
      const stopped = await expired.execute(context({ user_deadline_at: '2000-01-01T00:00:00.000Z' }));
      assert(stopped.status === 'waiting' && expiredCalls === 0, 'expired user constraint started new work');
      const unlimited = new DetachedGoalPhaseExecutor(() => ({ plan: { argv: ['codex'], label: 'codex' }, cwd: '/project' }),
        async () => ({ exitCode: 0, stdout: '', stderr: '', command: 'codex' }));
      for (let i = 0; i < 35; i++) assert((await unlimited.execute(context())).status === 'passed', 'old cumulative call quota returned');
    },
  },
  {
    name: 'M2 detached executor: an explicit waiting result retains its reason instead of becoming failed',
    run: async () => {
      const detail = '独立提供方暂不可用；提供方恢复后继续原窗口。';
      const executor = new DetachedGoalPhaseExecutor(
        () => ({ plan: { argv: ['codex'], label: 'codex exec' } as HeadlessInvokePlan, cwd: '/project' }),
        async () => ({ status: 'waiting', details: detail, exitCode: 0, stdout: '', stderr: '', command: 'codex exec' }),
      );
      const result = await executor.execute(context());
      assert(result.status === 'waiting', JSON.stringify(result));
      assert(result.details === detail, JSON.stringify(result));
      assert(result.exitCode === 0, JSON.stringify(result));
      const withoutReason = new DetachedGoalPhaseExecutor(
        () => ({ plan: { argv: ['codex'], label: 'codex exec' } as HeadlessInvokePlan, cwd: '/project' }),
        async () => ({ status: 'waiting', details: '', exitCode: 0, stdout: '', stderr: '', command: 'codex exec' }),
      );
      const incomplete = await withoutReason.execute(context());
      assert(incomplete.status === 'waiting' && !!incomplete.details, 'an absent reason must not turn waiting into an author failure');
    },
  },
  {
    name: 'managed execution comes from the original manifest and survives a signed request and context rebuild',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-managed-authority-'));
      const file = path.join(root, 'request.yaml');
      const initial = 'feature: records\nadapter: deepseek-harness\nrequirement: Filter a local list\nunattended:\n  write_mode: full-access\n  approval_mode: never\n';
      try {
        fs.writeFileSync(file, initial + '  managed_execution_only: true\n');
        const manifest = loadGoalManifestDefinition(file, root).manifest;
        assert(resolveRawRunInput({ manifest: file, detach: true }, root).feature === 'records', 'first detached launch should accept the original manifest');
        const child = buildDetachedChildArgv(['--manifest', file, '--requirement', 'Filter the displayed records', '--override-manifest', '--detach'],
          manifest.run_id, { resume: false });
        assert(child[child.indexOf('--manifest') + 1] === file && child.includes('--override-manifest') && child.includes('--detached-child'),
          'fresh detached child must receive the same original manifest and authorized requirement overlay');
        applyManifestCliOverrides(manifest, { manifest: file, requirement: child[child.indexOf('--requirement') + 1], 'override-manifest': true });
        assert(manifest.requirement === 'Filter the displayed records' && manifest.unattended.managed_execution_only === true,
          'authorized requirement overlay must preserve the execution authorization');
        for (const purpose of ['author', 'design-repair-author', 'work-unit-author', 'work-unit-verifier', 'questioning']) {
          const input = workUnitExecutionInputs(manifest, purpose, root);
          assert(input.authority?.managed_execution_only === true, 'original constraint was lost for ' + purpose);
          const execution = context({ ...input, phase: purpose, projectRoot: root, runDir: root, adapter: 'deepseek-harness',
            provider_session_id: 'fixture-native' });
          const { request } = writePhaseExecutionRequestMaterial({ context: execution, invokeId: purpose + '-i1', purpose,
            issuedAt: new Date().toISOString(), gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null, writeBoundary: null });
          const rebuilt = rebuildWorkUnitExecutionContext(request.context, 'fixture context rebuild');
          assert(rebuilt.authority?.managed_execution_only === true && rebuilt.provider_session_id === undefined,
            'rebuilt context changed signed authorization');
          const attended = new AttendedGoalPhaseExecutor(async () => { throw new Error('unexpected uncontrolled execution'); });
          assert((await attended.execute(execution)).status === 'waiting', 'uncontrolled transport must decline explicit confinement');
        }
        const ordinary = { ...manifest, unattended: { write_mode: 'full-access' as const, approval_mode: 'never' as const } };
        const diff = diffManifestIdentityFields(computeManifestIdentityFields(manifest), computeManifestIdentityFields(ordinary));
        assert(JSON.stringify(diff) === '["managed_execution_only"]', 'removing the explicit restriction must be identity drift');
        assert(workUnitExecutionInputs(ordinary, 'author', root).authority?.managed_execution_only === undefined,
          'ordinary author received an unsolicited restriction');
        let refusedResume = false;
        try { resolveRawRunInput({ manifest: file, resume: 'run-1' }, root); }
        catch (error) { refusedResume = (error as Error).message.includes('首次声明'); }
        assert(refusedResume, 'resume must use the original manifest authority');
        fs.writeFileSync(file, initial + '  managed_execution_only: false\n');
        let invalid = false;
        try { loadGoalManifestDefinition(file, root); }
        catch (error) { invalid = (error as Error).message.includes('只接受 true'); }
        assert(invalid, 'invalid explicit values must not silently authorize ordinary execution');

        const runId = 'managed-session';
        const control = ensureRunControl(root, runId);
        const acquired = casAcquireRunOwner(root, runId, control.current_epoch, { kind: 'session', owner_id: 'managed-fixture' });
        assert(acquired.ok, 'fixture session owner required');
        const signed = context({ ...workUnitExecutionInputs(manifest, 'author', root), adapter: 'deepseek-harness', runId,
          projectRoot: root, runDir: root, owner: { ...acquired.token, kind: 'session' }, phase: 'design-repair-author' });
        const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(root, 'events.jsonl'),
          JSON.stringify({ ts: new Date().toISOString(), run_id: runId, owner_id: signed.owner.owner_id, owner_epoch: signed.owner.epoch, ...event }) + '\n');
        emit({ type: 'agent_invoke_start', phase: signed.phase, invoke_id: signed.attemptId });
        const issued = issueSessionExecution({ context: signed, invokeId: signed.attemptId, purpose: 'author', gateTimeoutMs: 0, cleanupReserveMs: 0,
          preSnapshot: null, writeBoundary: null, emit });
        const report = { phase: signed.phase, status: 'passed' as const };
        const accept = () => acceptSessionExecution({ runDir: root, issued, report, emit });
        let missingNative = false;
        try { accept(); } catch (error) { missingNative = (error as Error).message.includes('provider_authorization_unsupported'); }
        assert(missingNative, 'a manual success cannot attest to the restricted native execution');
        emit({ type: 'agent_process_settled', phase: signed.phase, invoke_id: signed.attemptId, status: 'passed', exit_code: 0 });
        assert(!accept().duplicate, 'the actual signed native completion can be consumed');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: '4688c97d DSH independent design and Story readers use readonly launcher patch; app arguments stay after --json',
    run: async () => {
      const { defaultHeadlessInvokePlan, withInvocationAuthorization, withProviderSession } = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const readonlyPatch = path.resolve(frameworkRoot, 'agents/deepseek-harness/visual-readonly-patch.yaml');
      const full = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
      let sent: HeadlessInvokePlan | undefined;
      let observedRole: string | undefined;
      const executor = new DetachedGoalPhaseExecutor(() => ({ plan: defaultHeadlessInvokePlan('deepseek-harness', full, 'source only'), cwd: frameworkRoot }),
        async (plan, _cwd, options) => { sent = plan; observedRole = options?.executionRole; return { exitCode: 0, stdout: '', stderr: '', command: 'dsh' }; });
      for (const phase of ['initial-design-expectations', 'design-publication-verifier']) {
        await executor.execute(context({ phase, ...(phase === 'initial-design-expectations' ? { executionRole: 'verifier' as const } : {}),
          adapter: 'deepseek-harness', frameworkRoot, runDir: path.join(frameworkRoot, 'missing-run') }));
        assert(sent?.readonlyInvocation === true, 'independent DSH call must carry the readonly patch');
        assert(observedRole === 'verifier', 'the actual executor launches the reader as verifier');
        const json = sent.argv.indexOf('--json');
        // Same element order as the visual provider and headless constructions verified on DSH 0.2.2-rc.5.
        assert(json === sent.argv.length - 1, JSON.stringify(sent.argv));
        assert(sent.argv.lastIndexOf('--patch') + 1 === json - 1 && sent.argv[json - 1] === readonlyPatch, JSON.stringify(sent.argv));
        assert(JSON.stringify(sent.argv.slice(1, 3)) === JSON.stringify(['--profile', 'headless']), JSON.stringify(sent.argv));
        const authorized = withInvocationAuthorization(sent, { authorization: full, executionRole: 'verifier', readonlyInvocation: true });
        const resumed = withProviderSession(authorized, 'native-1');
        const appSide = resumed.argv.slice(resumed.argv.indexOf('--json') + 1);
        assert(JSON.stringify(appSide) === JSON.stringify([
          '--session-id', 'native-1', '--permission-mode', 'read-only', '--approval-policy', 'never',
        ]), JSON.stringify(resumed.argv));
        assert(!resumed.argv.slice(resumed.argv.indexOf('--json')).some(arg => arg === '--patch' || arg === '--profile'), 'a launcher option crossed into the app');
      }
    },
  },
  {
    name: 'M4 process independent verification automatically re-signs only an external signed knowledge drift',
    run: async () => {
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const observations = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
      const previousReader = observations.readIndependentRequestExpectations;
      const source = 'src/result.ts';
      const oldRule = 'Check the actual visible result (E1).';
      const newRule = 'Check the actual visible result (E2).';
      const sha = (text: string) => createHash('sha256').update(text).digest('hex');
      for (const confirmedWrite of [false, true]) {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'm4-work-unit-drift-')));
        const manifest = buildInitialDesignGoalManifest({ feature: 'knowledge-drift', run_id: 'knowledge-drift', adapter: 'codex',
          requirement: '只核验现有结果是否正确', adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' },
          initial_design: { completion_target: 'feature', requested_results: ['核验现有结果'], requested_phases: ['review'] } }, { projectRoot: root });
        const runDir = path.resolve(root, manifest.report_dir);
        let owner: WorkUnitExecutionContext['owner'] | undefined;
        const write = (file: string, bytes: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, bytes, 'utf8'); };
        try {
          write(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.1', project_name: 'Knowledge drift fixture',
            project_profile: { name: 'generic' }, active_workflow: 'obligation-driven', architecture: oneLayer() }));
          write(path.join(root, 'build-profile.json5'), JSON.stringify({ modules: [{ name: 'main', srcPath: './src' }] }));
          write(path.join(root, 'doc/requirement.md'), manifest.requirement!);
          write(path.join(root, source), 'export const visible = true;\n');
          const plugin = putPlugin(root, 'review-guide', { declaration: { bindings: { rule: {
            at: 'feature.before_phase_work@1', phase: 'review', kind: 'knowledge', ref: 'rule.md', enabled_by_default: true,
          } } }, files: { 'rule.md': oldRule } });
          const knowledgeFile = path.join(plugin, 'rule.md');
          const knowledgePath = path.relative(root, knowledgeFile).replace(/\\/g, '/');
          const expectation = { source_ref: 'doc/requirement.md', initial_state: '结果已有', action: '核对实际结果', expected_result: 'visible 为 true', close_condition: '读当前结果的有效导出' };
          Object.assign(observations, { readIndependentRequestExpectations: () => ({ items: [expectation], sources: [], interpretations: [],
            invokeId: 'original-expectations', providerSessionId: 'original-independent-source' }) });
          clearFrameworkConfigCache();
          createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
          const control = ensureRunControl(runDir, manifest.run_id);
          const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'process', owner_id: 'drift-fixture', pid: process.pid });
          assert(acquired.ok, 'the real run requires its original active owner');
          owner = { ...acquired.token, kind: 'process' };
          const ledger = path.join(runDir, 'events.jsonl');
          const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({ ts: new Date().toISOString(), run_id: manifest.run_id,
            owner_id: owner!.owner_id, owner_epoch: owner!.epoch, ...event }) + '\n');
          const calls: string[] = [];
          __testing_setInvokeAgent(async (plan, _cwd, transport) => {
            const invokeId = transport?.extraEnv?.MAISON_GOAL_ATTEMPT;
            assert(invokeId && transport?.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE === 'work-unit-verifier', 'verification-only must keep the original independent role');
            const issued = readExecutionRequestOriginal(runDir, invokeId);
            assert(issued && issued.request.write_boundary?.executionRole === 'verifier' && issued.request.write_boundary.domains.length === 0, 'actual readonly signed request required');
            const basis = readSignedExtensionVerifierKnowledge(issued.request.context.workInput!.material.segments);
            const rule = basis?.bindings.find(item => item.id === 'rule');
            const first = calls.length === 0;
            assert(rule?.resource_sha256 === sha(first ? oldRule : newRule) && rule.path === knowledgePath, 'native role sees the exact current signed knowledge');
            calls.push(invokeId);
            transport?.beforeSpawn?.();
            if (first) write(knowledgeFile, newRule);
            const sid = 'original-independent-source';
            const output = JSON.stringify({ results: [{ expectation: 0, status: 'satisfied', actual: 'visible 为 true', evidence: [source + '#L1'] }] });
            const stream = [{ type: 'thread.started', thread_id: sid }, ...(first && confirmedWrite
              ? [{ type: 'item.completed', item: { type: 'file_change', status: 'completed', changes: [{ path: knowledgePath }] } }] : []),
              { type: 'item.completed', item: { type: 'agent_message', text: output } }, { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
            write(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), stream);
            return { exitCode: 0, stdout: stream, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true, readonly_enforced: true };
          });
          emit({ type: 'run_start' });
          const result = await new GoalPhaseRuntime().constructWorkUnit(manifest, root, frameworkRoot, owner, emit);
          assert(calls.length === (confirmedWrite ? 1 : 2), JSON.stringify({ calls, result }));
          const events = fs.readFileSync(ledger, 'utf8').trim().split(/\r?\n/).map(row => JSON.parse(row));
          const oldViolation = events.find(event => event.type === 'phase_write_violation' && event.invoke_id === calls[0]);
          assert(oldViolation?.violations.some((row: { path: string; violation: string; authority_confirmed: boolean }) => row.path === knowledgePath
            && row.violation === 'signed_input_drift' && row.authority_confirmed === false), 'old signed input drift must remain in the actual event history');
          assert(fs.existsSync(path.join(runDir, 'phases', 'work-unit-verifier', calls[0], 'design-result.json')), 'rejected old native result must be preserved');
          assert(!events.some(event => event.type === 'work_unit_evidence' && event.invoke_id === calls[0]), 'the rejected old judgement is not credited');
          const current = readWorkUnitCompletion(root, manifest.feature, manifest.run_id);
          if (confirmedWrite) {
            assert(oldViolation.violations.some((row: { path: string; authority_confirmed: boolean }) => row.path === knowledgePath && row.authority_confirmed), 'confirmed native write is still a real authority violation');
            assert(result.status === 'wait' && !current?.completionEligible, JSON.stringify({ result, current }));
          } else {
            assert(result.status === 'verified' && current?.verificationComplete === true, JSON.stringify({ result, current }));
            assert(events.some(event => event.type === 'work_unit_evidence' && event.invoke_id === calls[1]), 'the new current judgement supplies actual evidence');
          }
        } finally {
          __testing_setInvokeAgent(null);
          if (owner) releaseRunOwner(runDir, owner);
          Object.assign(observations, { readIndependentRequestExpectations: previousReader });
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    },
  },
  {
    name: 'Story independent transport rejects the actual writer native session on both process and attended readback',
    run: async () => {
      const frameworkRoot = path.resolve(__dirname, '../../..');
      for (const attended of [false, true]) {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'story-independent-native-')));
        const manifest = buildInitialDesignGoalManifest({ feature: 'story-native', run_id: 'story-native', adapter: 'codex',
          requirement: 'Deliver the current Story.', initial_design: { completion_target: 'feature', requested_results: ['Story'], requested_phases: [] } }, { projectRoot: root });
        const runDir = path.resolve(root, manifest.report_dir);
        const sid = 'actual-story-author-session';
        let owner: WorkUnitExecutionContext['owner'] | undefined;
        try {
          fs.writeFileSync(path.join(root, 'story.md'), '# Story\n');
          fs.writeFileSync(path.join(root, 'story-review.md'), 'Inspect the actual current Story against the original requirement.');
          createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
          const control = ensureRunControl(runDir, manifest.run_id);
          const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'story-test' });
          assert(acquired.ok, 'fixture owner required');
          owner = { ...acquired.token, kind: 'session' };
          const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({
            ts: new Date().toISOString(), run_id: manifest.run_id, owner_id: owner!.owner_id, owner_epoch: owner!.epoch, ...event }) + '\n');
          const detail = JSON.stringify({ status: 'ready', findings: [] });
          const raw = [{ type: 'thread.started', thread_id: sid }, { type: 'item.completed', item: { type: 'agent_message', text: detail } },
            { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
          const recordNative = (issued: IssuedSessionExecution, verifier: boolean) => {
            const issuedContext = issued.request.context;
            const binding = capturePhaseBinding(runDir, issued);
            emit({ type: 'agent_process_bound', phase: issuedContext.phase, invoke_id: issued.request.invoke_id, pid: process.pid, binding_snapshot: binding });
            fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
            emit({ type: 'agent_process_settled', phase: issuedContext.phase, invoke_id: issued.request.invoke_id, status: 'passed',
              ...invocationEndFacts({ exitCode: 0, provider_session_id: sid, completion_observed: true, readonly_enforced: verifier }) });
          };
          let issued: IssuedSessionExecution | undefined;
          const runtime = new GoalPhaseRuntime(attended ? { sessionHandoff: { onRequest: request => { issued = request; } } } : { executor: { execute: async ctx => {
            const request = readExecutionRequestOriginal(runDir, ctx.attemptId);
            assert(request, 'real signed execution request is required');
            const verifier = ctx.phase === 'design-publication-verifier';
            recordNative(request, verifier);
            return { phase: ctx.phase, status: 'passed', exitCode: 0, stdout: raw, stderr: '', command: 'controlled native final',
              provider_session_id: sid, completion_observed: true, readonly_enforced: verifier };
          } } });
          const invoke = async (verifier: boolean, authorInvocation?: string) => {
            const label = verifier ? 'design-publication-verifier' : 'design-publication-author';
            const instruction = 'Current Story and original business inputs.';
            const inputs = ['story.md', ...(verifier ? ['story-review.md'] : [])];
            const resolution: PhaseWriteBoundaryResolution = { projectRoot: root, feature: manifest.feature, phaseOrder: [],
              diagnostics: [], unresolvedSourcePhases: [], protectedRoots: inputs, immutableInputPaths: inputs,
              executionRole: verifier ? 'verifier' : 'author', domains: [] };
            const options = { wholeProject: true, strictRead: true, ownedPrefixes: [manifest.report_dir], runtimeExcluded: [manifest.report_dir], includeFiles: inputs };
            const guard = { resolution, options, pre: capturePhaseInvocationSnapshot(resolution, options), material: verifier
              ? publicationTransportReviewMaterial(root, instruction, manifest.requirement!, authorInvocation) : [instruction] };
            const result = await runtime.invokeDesignOwner(manifest, root, frameworkRoot, owner!, verifier ? 'questioning' : 'author', instruction, guard, emit, true, undefined, label);
            if (!attended) return result;
            assert(result.handoff && issued, 'the attended role has a genuine signed request');
            const original = issued;
            assert(stableStringify(original.request.context.workInput?.material.segments) === stableStringify(guard.material), 'the handback is associated with the actual signed role material');
            recordNative(original, verifier);
            acceptSessionExecution({ runDir, issued: original, report: { phase: label, status: 'passed', details: detail }, emit });
            return runtime.invokeDesignOwner(manifest, root, frameworkRoot, owner!, verifier ? 'questioning' : 'author', instruction,
              guard, emit, true, original.request.invoke_id, label);
          };
          const author = await invoke(false);
          assert(author.ok && author.output === detail, JSON.stringify(author));
          const reader = await invoke(true, author.invokeId);
          assert(!reader.ok && reader.detail.includes('实际使用了原作者会话'), JSON.stringify(reader));
        } finally {
          if (owner) releaseRunOwner(runDir, owner);
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    },
  },
  {
    name: 'DSH attended Story reader keeps the original signed role and preflight waiting detail through actual acceptance',
    run: async () => {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-dsh-attended-story-')));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const oldInvoke = native.invokeAgentHeadless;
      let owner: WorkUnitExecutionContext['owner'] | undefined;
      let runDir: string | undefined;
      try {
        const source = path.join(root, '.dsh-fixture/profiles/headless/cordis.patch.yml');
        fs.mkdirSync(path.dirname(source), { recursive: true });
        fs.writeFileSync(source, JSON.stringify([{ id: 'llm-pi-ai', config: { providers: { fixture: { api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1', apiKeyEnv: 'FIXTURE_KEY',
          models: ['fixture-model', 'independent-fixture-model'].map(id => ({ id, contextWindow: 100_000, input: ['text', 'image'] })) } } } }]));
        const pin = freezeModelPin({ adapter: 'deepseek-harness', provider: 'fixture', value: 'fixture-model', config_source: source, source: 'user' }, root);
        fs.writeFileSync(path.join(root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', independent_verifier: {
          adapter: 'deepseek-harness', provider: 'fixture', value: 'independent-fixture-model', config_source: source, source: 'user',
        } }));
        const manifest = buildInitialDesignGoalManifest({ feature: 'story-preflight-attended', run_id: 'dsh-attended', adapter: 'deepseek-harness', adapter_model_pin: pin,
          requirement: 'Read the current Story.', initial_design: { completion_target: 'feature', requested_results: ['Story'], requested_phases: [] } }, { projectRoot: root });
        runDir = path.resolve(root, manifest.report_dir);
        fs.writeFileSync(path.join(root, 'story.md'), '# Actual Story\n');
        fs.writeFileSync(path.join(root, 'story-review.md'), 'Inspect the actual current Story against the original requirement.');
        createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
        const control = ensureRunControl(runDir, manifest.run_id);
        const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'dsh-story-test' });
        assert(acquired.ok, 'fixture requires an active owner');
        owner = { ...acquired.token, kind: 'session' };
        const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir!, 'events.jsonl'), JSON.stringify({
          ts: new Date().toISOString(), run_id: manifest.run_id, owner_id: owner!.owner_id, owner_epoch: owner!.epoch, ...event }) + '\n');
        const instruction = 'Read current original Story.';
        const inputs = ['story.md', 'story-review.md'];
        const resolution: PhaseWriteBoundaryResolution = { projectRoot: root, feature: manifest.feature, phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
          protectedRoots: inputs, immutableInputPaths: inputs, executionRole: 'verifier', domains: [] };
        const options = { wholeProject: true, strictRead: true, ownedPrefixes: [manifest.report_dir], runtimeExcluded: [manifest.report_dir], includeFiles: inputs };
        const guard = { resolution, options, pre: capturePhaseInvocationSnapshot(resolution, options), material: publicationTransportReviewMaterial(root, instruction, manifest.requirement!) };
        const detail = 'provider_authorization_unsupported: DSH 受管执行只读独审配置存在未获准组件 id=fixture-tool；核正配置后继续；未启动模型请求';
        let issued: IssuedSessionExecution | undefined;
        const runtime = new GoalPhaseRuntime({ sessionHandoff: { onRequest: request => { issued = request; } } });
        const invoke = (accepted?: string) => runtime.invokeDesignOwner(manifest, root, frameworkRoot, owner!, 'questioning', instruction, guard, emit, true, accepted, 'design-publication-verifier');
        const handoff = await invoke();
        assert(handoff.handoff && issued?.request.context.authority?.managed_execution_only, 'Story reader must retain the signed managed contract');
        assert(stableStringify(issued.request.context.workInput?.material.segments) === stableStringify(guard.material), 'preflight belongs to the actual signed review scope');
        assert(issued.request.context.adapterModel !== adapterModelBinding(manifest.adapter_model_pin), 'fixture requires the independently authorized model');
        let calls = 0;
        Object.assign(native, { invokeAgentHeadless: async (_plan: HeadlessInvokePlan, _cwd: string, callOptions: import('../../scripts/utils/agent-invoke').AgentInvokeOptions) => {
          calls++;
          assert(callOptions.authorization?.managed_execution_only && callOptions.readonlyInvocation && callOptions.executionRole === 'verifier', 'the attended consumer changed the signed reader role');
          return { exitCode: 1, stdout: '', stderr: detail, command: 'dsh', skipped: true };
        } });
        const actual = await runGoalModeSessionStep({ projectRoot: root, frameworkRoot, adapter: 'deepseek-harness', feature: manifest.feature,
          runId: manifest.run_id, runMode: 'attended', action: 'execute', requestPath: path.resolve(runDir, issued.reference.path) });
        assert(actual.status === 'waiting' && calls === 1, JSON.stringify(actual));
        const accepted = acceptedSessionReport(runDir, issued);
        assert(accepted?.report.details === detail && accepted.event.skipped === true && accepted.event.provider_session_id === undefined, JSON.stringify(accepted));
        const outcome = await invoke(issued.request.invoke_id);
        assert(!outcome.ok && outcome.skipped && outcome.status === 'waiting' && outcome.detail === detail && outcome.output === undefined, JSON.stringify(outcome));
        assert(calls === 1, 'reading an accepted configuration refusal must not start another native invocation');
      } finally {
        if (owner && runDir) releaseRunOwner(runDir, owner);
        Object.assign(native, { invokeAgentHeadless: oldInvoke });
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'M2 design invocation originals stay readonly; real end facts preserve completed waiting and failed outcomes without restoring drafts',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-result-replay-'));
      const invokeId = 'design-repair-author-i1';
      const eventFile = path.join(root, 'events.jsonl');
      fs.mkdirSync(path.join(root, 'design-repair'), { recursive: true });
      fs.mkdirSync(path.join(root, 'phases/design-repair-author', invokeId), { recursive: true });
      const draft = path.join(root, 'design-repair/component-blueprint.yaml');
      const rows = [{ type: 'design_authority_repair', stage: 'attempted', signature: 'real-design' },
        { type: 'agent_invoke_start', phase: 'design-repair-author', invoke_id: invokeId },
        { type: 'agent_invoke_end', phase: 'design-repair-author', invoke_id: invokeId, exit_code: 0, status: 'passed' }];
      try {
        fs.writeFileSync(eventFile, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
        fs.writeFileSync(draft, 'original author bytes\n');
        recordDesignRepairInvocation(root, 'author', invokeId, { started: true, ok: true, status: 'passed', detail: 'actual invocation output' });
        const originalFile = path.join(root, 'phases/design-repair-author', invokeId, 'design-result.json');
        const original = fs.readFileSync(originalFile);
        fs.writeFileSync(draft, 'later machine invalidation\n');
        const saved = JSON.parse(original.toString('utf8'));
        assert(saved.outcome.ok && Buffer.from(saved.draft_outputs['component-blueprint.yaml'], 'base64').toString('utf8') === 'original author bytes\n', 'the producer preserves real output for current-fact recovery');
        assert(invocationCompleted({ ...rows[2], exitCode: rows[2].exit_code }), 'actual completed facts remain reusable');
        for (const status of ['waiting', 'failed']) {
          fs.writeFileSync(eventFile, rows.map(row => JSON.stringify(row.type === 'agent_invoke_end' ? { ...row, status, exit_code: status === 'failed' ? 1 : 0 } : row)).join('\n') + '\n');
          const ended = JSON.parse(fs.readFileSync(eventFile, 'utf8').trim().split('\n').at(-1)!);
          assert(!invocationCompleted({ ...ended, exitCode: ended.exit_code }), 'an archived passed claim cannot overwrite current waiting or failed end facts');
          assert(fs.readFileSync(originalFile).equals(original) && fs.readFileSync(draft, 'utf8') === 'later machine invalidation\n', 'reading an original never restores old drafts over current work');
        }
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'M2 canonical projection: attended/detached lifecycle is equal while executor telemetry and volatile identity differ',
    run: () => {
      const birth = { type: 'run_created', ts: 'A', manifest_identity_hash: 'hash', run_base_sha_digest: 'base' };
      const detached = [
        birth,
        { type: 'adapter_probe', pid: 10 },
        { type: 'phase_start', phase: 'coding', ts: 'A', pid: 10, epoch: 1, attempt: 1 },
        { type: 'agent_invoke_start', phase: 'coding', invoke_id: 'detached-i1' },
        { type: 'agent_invoke_end', phase: 'coding', invoke_id: 'detached-i1', exit_code: 0 },
        { type: 'phase_verdict', phase: 'coding', verdict: 'PASS', action: 'advance', ts: 'A' },
        { type: 'run_end', status: 'CHAIN_SLICE_COMPLETED', ts: 'A', pid: 10 },
      ];
      const attended = [
        { ...birth, ts: 'B' },
        { type: 'phase_start', phase: 'coding', ts: 'B', owner_id: 'session', epoch: 99, round: 3 },
        { type: 'stdio_request', phase: 'coding', request_id: 'stdio-1' },
        { type: 'phase_verdict', phase: 'coding', verdict: 'PASS', action: 'advance', ts: 'B' },
        { type: 'run_end', status: 'CHAIN_SLICE_COMPLETED', ts: 'B', pid: 99 },
      ];
      const a = projectCanonicalLifecycle(detached);
      const b = projectCanonicalLifecycle(attended);
      assert(JSON.stringify(a) === JSON.stringify(b), `detached=${JSON.stringify(a)}\nattended=${JSON.stringify(b)}`);
      assert(a.map(event => event.type).join(',') === 'run_created,phase_start,phase_verdict,run_end', JSON.stringify(a));
    },
  },
  {
    name: 'M2 canonical projection: bidirectional handoff direction/outcome is preserved exactly once',
    run: () => {
      const projected = projectCanonicalLifecycle([
        { type: 'handoff_requested', request_id: 'a', target_owner_kind: 'process', from_epoch: 1 },
        { type: 'lease_poll', request_id: 'a' },
        { type: 'handoff_accepted', request_id: 'a', owner_kind: 'process', epoch: 2 },
        { type: 'handoff_requested', request_id: 'b', target_owner_kind: 'session', from_epoch: 2 },
        { type: 'handoff_accepted', request_id: 'b', owner_kind: 'session', epoch: 3 },
      ]);
      assert(JSON.stringify(projected) === JSON.stringify([
        { type: 'owner_handoff', from: 'session', to: 'process', outcome: 'success' },
        { type: 'owner_handoff', from: 'process', to: 'session', outcome: 'success' },
      ]), JSON.stringify(projected));
    },
  },
  {
    name: 'M2 canonical projection: halt/backtrack semantics are retained without volatile fields',
    run: () => {
      const projected = projectCanonicalLifecycle([
        { type: 'phase_halt', phase: 'review', halt_reason: 'source_drift', ts: 'x', owner_id: 'p' },
        { type: 'phase_backtrack_requested', phase: 'review', from_phase: 'review', to_phase: 'coding', invalidated_phases: ['review', 'ut'], epoch: 4 },
      ]);
      assert(JSON.stringify(projected) === JSON.stringify([
        { type: 'phase_halt', phase: 'review', halt_reason: 'source_drift' },
        { type: 'phase_backtrack_requested', phase: 'review', from_phase: 'review', to_phase: 'coding', invalidated_phases: ['review', 'ut'] },
      ]), JSON.stringify(projected));
      const outcome: { phase: string; verdict: string; halted: boolean; run_disposition?: string; probe?: string } = {
        phase: 'testing', verdict: 'PASS', halted: false,
      };
      const history = [{ type: 'phase_halt', phase: 'testing', run_disposition: 'WAITING', run_wait_kind: 'external', probe: 'device_readiness' },
        { type: 'phase_verdict', phase: 'testing', verdict: 'PASS', harness_exit: 0, stale_summary: false }];
      const current = enrichOutcomesWithProjection([outcome], history)[0];
      assert(!current.run_disposition && !current.probe, 'current real PASS retained the old device wait projection');
      const unknown = enrichOutcomesWithProjection([outcome], [...history,
        { type: 'phase_halt', phase: 'testing', run_disposition: 'WAITING', run_wait_kind: 'external', probe: 'current_evidence_missing' }])[0];
      assert(unknown.run_disposition === 'WAITING' && unknown.probe === 'current_evidence_missing', 'a later real unknown was cleared by historical PASS');
    },
  },
  {
    name: '0dad87e7 only an unnamed single-result delivery writes the product layer; protected inputs inside it stay read-only',
    run: () => {
      const base = { unit: false, original: true, verifyOnly: false, phases: [] as string[], intake: { control: {} } };
      assert(releasesProductLayer(base), 'an unnamed single result writes the product layer');
      assert(releasesProductLayer({ ...base, intake: { control: {}, targets: ['src/a.ets'] } }), 'a product location mentioned in the request does not limit ordinary writes');
      assert(releasesProductLayer({ ...base, phases: ['coding', 'ut'] }), 'requested coding with its checks still writes the product layer');
      const kept: Array<[string, Parameters<typeof releasesProductLayer>[0]]> = [
        ['a CU', { ...base, unit: true }],
        ['a request outside the original delivery', { ...base, original: false }],
        ['verification only', { ...base, verifyOnly: true }],
        ['review only', { ...base, phases: ['review'] }],
        ['design only', { ...base, intake: { control: {}, design_intent: { design_only: true } } }],
        ['an exempt request', { ...base, intake: { control: { exempt: true } } }],
        ['named files', { ...base, intake: { control: {}, explicit_targets: ['src/a.ets'] } }],
      ];
      for (const [why, input] of kept) assert(!releasesProductLayer(input), `${why} keeps the original boundary`);
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'released-write-')));
      try {
        for (const file of ['src/pages/Home.ets', 'src/feature/requirement.md', 'doc/requirement.md']) {
          fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
          fs.writeFileSync(path.join(root, file), 'x');
        }
        const may = (file: string) => workUnitMayWritePath({ projectRoot: root, feature: 'demo', phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
          executionRole: 'author', protectedRoots: ['src', 'doc'], immutableInputPaths: ['doc/requirement.md', 'src/feature/requirement.md'],
          domains: [{ owner: 'work-unit-author', kind: 'source', path: 'src', match: 'prefix', source: 'current authorized work unit' }] }, file);
        assert(may('src/pages/Home.ets'), 'an existing page in the product layer is writable');
        assert(may('src/pages/Added.ets'), 'a new file in the product layer is writable');
        assert(!may('src/feature/requirement.md'), 'a protected input inside the product layer stays read-only');
        assert(!may('doc/requirement.md'), 'outside the product layer stays read-only');
        // A declared layer with no directory yet still takes the author's first file in it; a named file stays exact;
        // the ad-hoc staging directory takes the author's self-check steps and scratch.
        const domains = constructionAuthorDomains(root, 'work-unit-author', ['src', 'feature', 'doc/requirement.md'], ['src', 'feature'], []);
        assert(domains.map(domain => domain.match).join() === 'prefix,prefix,exact,prefix', 'a named file stays exact, the ad-hoc staging directory is a prefix');
        const mayIn = (file: string) => workUnitMayWritePath({ projectRoot: root, feature: 'demo', phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
          executionRole: 'author', protectedRoots: ['src', 'doc', 'feature'], immutableInputPaths: [], domains }, file);
        assert(!fs.existsSync(path.join(root, 'feature')) && mayIn('feature/pages/First.ets'), 'a declared layer not yet on disk is writable');
        assert(mayIn('src/pages/Added.ets') && !mayIn('doc/other.md'), 'other domains keep their match');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    // Real shape (plan 0dad87e7 run 6): a Goal started from its manifest requirement has no native intake, hence no
    // publication plan; its verified single result used to stop for a human at the archive closeout.
    name: '0dad87e7 a verified single result completes without an archive closeout unless the accepted user asked to publish',
    run: async () => {
      const { runWorkUnitFixture, recordFixtureTool } = require('../utils/work-unit-tool-fixture') as typeof import('../utils/work-unit-tool-fixture');
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const deliver = async (plan: { mode: string } | undefined, changeBeforeFinish = false) => {
        const projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verified-archive-closeout-')));
        try {
          const file = 'src/demo/value.ts';
          fs.mkdirSync(path.dirname(path.join(projectRoot, file)), { recursive: true });
          fs.writeFileSync(path.join(projectRoot, file), 'export const value = 2;\n');
          fs.writeFileSync(path.join(projectRoot, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Archive closeout',
            project_profile: { name: 'generic' }, architecture: oneLayer() }));
          clearFrameworkConfigCache();
          const unit = runWorkUnitFixture(projectRoot, 'demo', 'run-1', undefined, false);
          unit.emit({ type: 'work_unit_start', phase: 'work-unit-author', completion_target: 'direct', required_operations: ['compile'] });
          recordFixtureTool(unit, 'verified-compile', 'compile', 'current compile passed', true, [file]);
          const manifest = JSON.parse(fs.readFileSync(path.join(unit.dir, 'manifest.json'), 'utf8')) as InitialDesignGoalManifest;
          const verified = readWorkUnitCompletion(projectRoot, manifest.feature, manifest.run_id);
          assert(verified?.completionEligible, 'the original candidate has current bound execution evidence');
          const runtime = new GoalPhaseRuntime({}) as unknown as {
            constructWorkUnit: () => Promise<{ status: string; detail: string }>;
            continueRequestConstruction: (...args: unknown[]) => Promise<unknown>;
          };
          runtime.constructWorkUnit = async () => {
            if (changeBeforeFinish) fs.writeFileSync(path.join(projectRoot, file), 'export const value = 1;\n');
            return { status: 'complete', detail: 'the original candidate satisfies its required actual check' };
          };
          const events: Array<Record<string, unknown>> = [];
          let archives = 0;
          const result = await runtime.continueRequestConstruction(manifest, projectRoot, frameworkRoot, {}, {}, undefined,
            (event: Record<string, unknown>) => { events.push(event); return undefined; }, () => 9,
            (target: string, event: Record<string, unknown>) => { events.push({ type: 'run_end', status: 'COMPLETED', completion_target: target, ...event }); return 0; },
            closeoutPublication(plan, async () => { archives++; return 2; }));
          const current = readWorkUnitCompletion(projectRoot, manifest.feature, manifest.run_id);
          return { result, archives, end: events.find(event => event.type === 'run_end'), current };
        } finally { clearFrameworkConfigCache(); fs.rmSync(projectRoot, { recursive: true, force: true }); }
      };
      for (const plan of [undefined, { mode: 'none' }]) {
        const { result, archives, end, current } = await deliver(plan);
        assert(current?.completionEligible && result === 0 && archives === 0 && end?.status === 'COMPLETED' && end.completion_target === 'request',
          `no requested archive completes the run: ${JSON.stringify({ plan, result, archives, end })}`);
      }
      const archived = await deliver({ mode: 'archive' });
      assert(archived.archives === 1 && archived.result === 2 && !archived.end, `a requested archive still closes out first: ${JSON.stringify(archived)}`);
      const changed = await deliver(undefined, true);
      assert(changed.archives === 0 && changed.result !== 0 && !changed.end && changed.current?.completionEligible === false,
        `a change before the final read cannot complete on the earlier candidate: ${JSON.stringify(changed)}`);
    },
  },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}
