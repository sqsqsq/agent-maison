import { beginUnitCase, runUnitCasesAsync } from '../utils/unit-cases';
import * as fs from 'fs';
import { createHash } from 'crypto';
import * as os from 'os';
import * as path from 'path';
import { AttendedGoalPhaseExecutor, createWorkUnitExecutionContext, observeWorkUnitProviderSession, rebuildWorkUnitExecutionContext, DetachedGoalPhaseExecutor, validateWorkUnitExecutionContext, PHASE_EXECUTION_CONTEXT_FORBIDDEN_FIELDS, type WorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';
import { GoalPhaseRuntime } from '../../scripts/utils/goal-phase-runtime';
import { readExecutionRequestOriginal, writePhaseExecutionRequestMaterial, type IssuedSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { __testing_setInvokeAgent, closeoutPublication, constructionAuthorDomains, enrichOutcomesWithProjection, releasesProductLayer } from '../../scripts/goal-phase-runtime';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { projectCanonicalLifecycle } from '../../scripts/utils/goal-canonical-lifecycle';
import type { HeadlessInvokePlan } from '../../scripts/utils/agent-invoke';
import { recordDesignRepairInvocation } from '../../scripts/utils/design-repair-unattended';
import { invocationCompleted } from '../../scripts/utils/invocation-completion';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { buildGoalManifestFromInput, type InitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { captureWorkUnitCandidate, readWorkUnitCompletion } from '../../scripts/utils/work-unit-completion';
import { runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { clearFrameworkConfigCache } from '../../config';
import { adapterModelBinding } from '../../scripts/utils/adapter-model';

export interface UnitCaseResult { name: string; ok: boolean; error?: string }
interface Case { name: string; run: () => void | Promise<void> }

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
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
  {
    name: 'saved feedback resumes both drivers once and stops under the original control conditions',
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
      const scenarios = [
        { ownerKind: 'session', action: 'repair', limit: 1 },
        { ownerKind: 'process', action: 'repair', limit: 1 },
        { ownerKind: 'process', action: 'repair', limit: 1, requirement: '本次不要修复历史遗留的埋点问题，只做银行搜索' },
        { ownerKind: 'session', action: 'repair', limit: 1, requirement: '搜索框只检查输入长度不超过20位' },
        { ownerKind: 'process', action: 'no-progress', limit: 2 },
        { ownerKind: 'process', action: 'cannot', limit: 1 },
        { ownerKind: 'process', action: 'cancel', limit: 0 },
        { ownerKind: 'process', action: 'observe-only', limit: 0 },
        { ownerKind: 'process', action: 'observe-missing', limit: 0 },
        // plan 0dad87e7 §5: a reworded or changed counterexample with the same promise status is not progress.
        { ownerKind: 'process', action: 'changed-observations', limit: 2 },
        { ownerKind: 'process', action: 'authorization-declined', limit: 1 },
        { ownerKind: 'process', action: 'local-design', limit: 2 },
        { ownerKind: 'process', action: 'suffixed-design', limit: 2 },
        { ownerKind: 'process', action: 'changed-design', limit: 2 },
      ] as const;
      try { for (const scenario of scenarios) {
        const { ownerKind, action, limit } = scenario;
        const verifyOnly = action === 'observe-only' || action === 'observe-missing';
        scoped = action === 'authorization-declined' ? [expected, other] : [expected];
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'work-unit-feedback-')));
        let owner: WorkUnitExecutionContext['owner'] | undefined;
        const manifest = { ...buildGoalManifestFromInput({ feature: 'demo', run_id: 'run-1', adapter: 'codex',
          requirement: 'requirement' in scenario ? scenario.requirement : verifyOnly ? '先帮我验一下现在的包，别动代码' : 'Keep card and fix return page.',
          adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' } }, { projectRoot: root }),
          initial_design: { completion_target: 'feature', requested_results: ['Keep card'], requested_phases: verifyOnly ? ['review'] : [] } } as InitialDesignGoalManifest;
        delete (manifest as Partial<InitialDesignGoalManifest>).start_phase;
        delete (manifest as Partial<InitialDesignGoalManifest>).end_phase;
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
          if (scoped.length > 1) write(second, 'export const banner = "Hidden";');
          if (action.endsWith('design')) write('doc/features/demo/blueprint/component-blueprint.yaml', JSON.stringify({
            blueprint_id: 'demo', design_views: [{ view_id: 'development', nodes: [{ node_id: 'return', acceptance: { criteria: [] },
              provenance: { evidence_strength: 'authoritative', source_ref: 'doc/requirement.md' } }] }],
          }));
          save(path.join(runDir, 'manifest.json'), JSON.stringify(manifest));
          save(path.join(runDir, 'events.jsonl'), '');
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
            assert(opts?.providerSessionId === 'original-author', 'feedback did not reach the original native identity: '
              + JSON.stringify({ id: opts?.providerSessionId, supplied: offered?.request.context.provider_session_id, prompt: plan.stdin?.split('\n').at(-1) }));
            assert(plan.stdin?.includes(expected.close_condition) && (repairs || plan.stdin.includes('Done opens Bank List')), 'original result and closing observation were omitted');
            authorPrompt ??= plan.stdin;
            const outcome = action === 'cannot' || action === 'authorization-declined' ? { cannot_continue: [{ expectation: 0,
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
              write(source, 'export const page = "Add Card";');
              evidence('mechanical-confirmation', 'satisfied', expected.close_condition);
            }
            if (action === 'changed-observations') {
              const pages = ['Crash', 'Bank List', 'Add Card'];
              write(source, `export const page = "${pages[repairs]}";`);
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
            const result = await runGoalModeSessionStep({ projectRoot: root, frameworkRoot, feature: manifest.feature, runId: manifest.run_id,
              runMode: 'attended', adapter: 'codex', action: 'execute', requestPath: path.resolve(runDir, bound.reference.path) });
            assert(result.status !== 'waiting', JSON.stringify(result));
          } else {
            assert(first.status === (action === 'repair' ? 'complete' : action === 'observe-only' ? 'verified' : 'wait'),
              `${manifest.requirement}: ${JSON.stringify(first)}`);
            if (action === 'no-progress' || action === 'changed-observations') assert(first.noProgress, JSON.stringify(first));
            if (action === 'cannot') assert(first.detail.includes('Missing authority for the shared navigation'), first.detail);
            if (action === 'observe-missing') assert(first.detail.includes('Required device observation did not execute'), first.detail);
            // plan 0dad87e7 §4.1: a single-result author revises derived design itself; nothing goes to the design owner,
            // and the unchanged result is bounded by the no-progress guard. CU routing is covered at the construction loop.
            if (action.endsWith('design')) assert(first.noProgress && !first.design, JSON.stringify(first));
          }
          if (action === 'local-design') {
            // The author is told the design files stay as signed; derived and comparison changes live in the code and local_design.
            const blueprintFile = path.join(root, 'doc/features/demo/blueprint/component-blueprint.yaml');
            const prompt = authorPrompt ?? '';
            assert(prompt.includes(`同版设计 ${blueprintFile}；八章稿 `) && prompt.includes('这两个文件只读，不要改。'), prompt);
            assert(prompt.includes('独立设计对照中的本单事项按最终候选上的可观察行为关闭；关闭条件里针对设计文字的部分不改设计稿，在实现里落实，并在 local_design 写明怎么落实。')
              && prompt.includes('view:development/node:return The design leaves the return page undefined；可观察关闭条件 Define the return page as Add Card'), prompt);
            assert(prompt.includes('按调整后的做法实现，不改蓝图和八章稿文件，只在最终 JSON 的 local_design 列出'), prompt);
          }
          assert(repairs === limit, `${action} used ${repairs} author requests, expected ${limit}`);
          if (action === 'repair') assert(fs.readFileSync(path.join(root, source), 'utf8').includes('Add Card'), 'native author did not make the repair');
          assert(events().filter(row => row.type === 'agent_invoke_start' && row.phase === 'work-unit-author').length === limit + 1, 'duplicate author dispatch');
          if (limit) assert(!!readExecutionRequestOriginal(runDir, 'work-unit-author-i3')?.request.context.provider_session_id, 'original author identity missing from feedback request');
        } finally {
          if (owner) releaseRunOwner(runDir, owner);
          __testing_setInvokeAgent(null);
          Object.assign(fakeNative, { invokeAgentHeadless: normalInvoke });
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      } } finally { Object.assign(observations, { readIndependentRequestExpectations: saved, readIndependentDesignComparison: savedComparison }); }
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
      const manifest = { ...buildGoalManifestFromInput({ feature: 'independent-pin', run_id: 'native-pin-1', adapter: 'codex',
        requirement: 'Confirm the visible result.', adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' } }, { projectRoot: root }),
        initial_design: { completion_target: 'feature', requested_results: ['Confirm the visible result'], requested_phases: ['review'] } } as InitialDesignGoalManifest;
      delete (manifest as Partial<InitialDesignGoalManifest>).start_phase;
      delete (manifest as Partial<InitialDesignGoalManifest>).end_phase;
      const runDir = path.resolve(root, manifest.report_dir);
      const local = path.join(root, 'framework.local.json');
      const save = (file: string, value: unknown) => fs.writeFileSync(file, JSON.stringify(value) + '\n', 'utf8');
      let owner: WorkUnitExecutionContext['owner'] | undefined;
      try {
        fs.mkdirSync(runDir, { recursive: true });
        save(path.join(runDir, 'manifest.json'), manifest);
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
      const code = await new GoalPhaseRuntime({
        args: [
          '--runtime-executor', 'attended',
          '--runtime-owner', 'session',
        ],
        ownerKind: 'session',
      }).run();
      assert(code === 1, `runtime accepted implicit attended stdio executor: ${code}`);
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
    name: '4688c97d DSH readonly patch stays on the launcher side of --json; app arguments stay after it',
    run: async () => {
      const { defaultHeadlessInvokePlan, withInvocationAuthorization, withProviderSession } = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const readonlyPatch = path.resolve(frameworkRoot, 'agents/deepseek-harness/visual-readonly-patch.yaml');
      const full = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
      let sent: HeadlessInvokePlan | undefined;
      const executor = new DetachedGoalPhaseExecutor(() => ({ plan: defaultHeadlessInvokePlan('deepseek-harness', full, 'source only'), cwd: frameworkRoot }),
        async plan => { sent = plan; return { exitCode: 0, stdout: '', stderr: '', command: 'dsh' }; });
      await executor.execute(context({ phase: 'initial-design-expectations', adapter: 'deepseek-harness', frameworkRoot, runDir: path.join(frameworkRoot, 'missing-run') }));
      assert(sent?.readonlyInvocation === true, 'independent DSH call must carry the readonly patch');
      const json = sent.argv.indexOf('--json');
      // Same element order as the visual provider and headless constructions verified on DSH 0.2.2-rc.5.
      assert(json === sent.argv.length - 1, JSON.stringify(sent.argv));
      assert(sent.argv.lastIndexOf('--patch') + 1 === json - 1 && sent.argv[json - 1] === readonlyPatch, JSON.stringify(sent.argv));
      assert(JSON.stringify(sent.argv.slice(1, 3)) === JSON.stringify(['--profile', 'headless']), JSON.stringify(sent.argv));
      const authorized = withInvocationAuthorization(sent, { authorization: full, executionRole: 'verifier', readonlyInvocation: true });
      const resumed = withProviderSession(authorized, 'native-1');
      const appSide = resumed.argv.slice(resumed.argv.indexOf('--json') + 1);
      assert(JSON.stringify(appSide) === JSON.stringify(['--session-id', 'native-1']), JSON.stringify(resumed.argv));
      assert(!resumed.argv.slice(resumed.argv.indexOf('--json')).some(arg => arg === '--patch' || arg === '--profile'), 'a launcher option crossed into the app');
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
      assert(releasesProductLayer({ ...base, phases: ['coding', 'ut'] }), 'requested coding with its checks still writes the product layer');
      const kept: Array<[string, Parameters<typeof releasesProductLayer>[0]]> = [
        ['a CU', { ...base, unit: true }],
        ['a request outside the original delivery', { ...base, original: false }],
        ['verification only', { ...base, verifyOnly: true }],
        ['review only', { ...base, phases: ['review'] }],
        ['design only', { ...base, intake: { control: {}, design_intent: { design_only: true } } }],
        ['an exempt request', { ...base, intake: { control: { exempt: true } } }],
        ['named files', { ...base, intake: { control: {}, explicit_targets: ['src/a.ets'] } }],
        ['named targets', { ...base, intake: { control: {}, targets: ['src/a.ets'] } }],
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
      const manifest = { feature: 'demo', run_id: 'run-1', report_dir: 'doc/features/demo/goal-runs/run-1' } as InitialDesignGoalManifest;
      const deliver = async (plan: { mode: string } | undefined) => {
        const runtime = new GoalPhaseRuntime({}) as unknown as {
          constructWorkUnit: () => Promise<{ status: string; detail: string }>;
          continueRequestConstruction: (...args: unknown[]) => Promise<unknown>;
        };
        runtime.constructWorkUnit = async () => ({ status: 'complete', detail: 'every expectation satisfied on the current candidate' });
        const events: Array<Record<string, unknown>> = [];
        let archives = 0;
        const result = await runtime.continueRequestConstruction(manifest, '/project', '/project/framework', {}, {}, undefined,
          (event: Record<string, unknown>) => { events.push(event); return undefined; }, () => 9,
          closeoutPublication(plan, async () => { archives++; return 2; }));
        return { result, archives, end: events.find(event => event.type === 'run_end') };
      };
      for (const plan of [undefined, { mode: 'none' }]) {
        const { result, archives, end } = await deliver(plan);
        assert(result === 0 && archives === 0 && end?.status === 'COMPLETED' && end.completion_target === 'request',
          `no requested archive completes the run: ${JSON.stringify({ plan, result, archives, end })}`);
      }
      const archived = await deliver({ mode: 'archive' });
      assert(archived.archives === 1 && archived.result === 2 && !archived.end, `a requested archive still closes out first: ${JSON.stringify(archived)}`);
    },
  },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}
