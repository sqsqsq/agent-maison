import { runUnitCasesAsync } from '../utils/unit-cases';
import { bindControlledProcess, controlledModelBinding } from '../utils/controlled-model-process';
// agent-invoke-settle.unit.test.ts — exit-first child settlement + pipe inheritance integration

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { EventEmitter } from 'events';
import { spawn, execFileSync, type ChildProcess } from 'child_process';
import {
  createChildSettleWaiter,
  DEFAULT_CHILD_SETTLE_GRACE_MS,
  DEFAULT_FORCE_SETTLE_AFTER_KILL_MS,
  normalizeChildExitCode,
  awaitPromiseWithTimeout,
  killProcessTree,
  probeAdapterVersion,
  defaultHeadlessInvokePlan,
  invokeAgentHeadless as nativeInvokeAgentHeadless,
  resolveAgentOutputIdleMs,
  readProviderSessionId,
  withProviderSession,
  withInvocationAuthorization,
  providerSessionRebuildReason,
  providerSessionUnavailableReason,
  DSH_CONTEXT_WINDOW_REBUILD_REASON,
  extractProviderSessionId,
  extractProviderFinalText,
  readInvokeFinalText,
  INVOKE_OUTPUT_MEMORY_CAP,
  agentEventsLogPath,
} from '../../scripts/utils/agent-invoke';
const invokeAgentHeadless = bindControlledProcess(nativeInvokeAgentHeadless);
import { createCodexTerminalScanner } from '../../scripts/utils/codex-terminal-events';
import { extractCodexAgentMessageText } from '../../scripts/utils/codex-terminal-events';
import { archiveIndependentQuestioningOutput, createIndependentQuestioningResult, parseIndependentQuestioningOutput, validateBlueprintQuestioning } from '../../scripts/utils/blueprint-questioning';
import { independentNativeFinal } from '../../scripts/utils/independent-request-observations';
import * as agentInvoke from '../../scripts/utils/agent-invoke';
import { createWorkUnitExecutionContext as freezeWorkUnitExecutionContext, observeWorkUnitProviderSession, workUnitExecutionInputs, DetachedGoalPhaseExecutor, type WorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';
import { invocationCompleted, invocationEndFacts } from '../../scripts/utils/invocation-completion';
import { writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { capturePhaseInvocationSnapshot, classifyPhaseInvocationChanges, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { buildInitialDesignGoalManifest, writeGoalManifest } from '../../scripts/utils/goal-manifest';
import * as YAML from 'yaml';
import type { UnitCaseResult } from '../run-unit';
import { clearFrameworkConfigCache } from '../../config';
import { ensureRunControl, casAcquireRunOwner } from '../../scripts/utils/goal-run-control';
import { oneLayer } from '../utils/architecture-fixture';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function settlementProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-native-settlement-'));
  fs.mkdirSync(path.join(root, 'src/demo'), { recursive: true });
  fs.mkdirSync(path.join(root, 'doc'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/demo/value.ts'), 'export const value: number = 1;\n');
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.1', project_name: 'Settlement fixture',
    project_profile: { name: 'generic' }, materialized_adapters: ['codex'],
    architecture: oneLayer('src', 'forbid') }));
  return { root, frameworkRoot: path.resolve(__dirname, '../../..'), feature: 'settlement' };
}

function fakeChild(): ChildProcess {
  return new EventEmitter() as ChildProcess;
}

function createWorkUnitExecutionContext(input: WorkUnitExecutionContext): WorkUnitExecutionContext {
  input = { ...input, adapterModel: input.adapterModel ?? controlledModelBinding(input.adapter, input.projectRoot) };
  const observed = observeWorkUnitProviderSession(input);
  if ('status' in observed) throw new Error(observed.details);
  return freezeWorkUnitExecutionContext(input, observed);
}

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  {
    name: 'e2a4145e R6 raw adapters retain short JSON stdout despite brace diagnostics with and without split logs',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-raw-final-'));
      try {
        const answer = JSON.stringify({ items: [{ scope_ref: 'view:runtime', question: '真实 stdout 是否保持独立？', answer: '保持原回答。' }] });
        const diagnostic = 'native diagnostic { details: stderr-only }';
        const script = path.join(root, 'raw-output.cjs');
        fs.writeFileSync(script, `process.stdout.write(${JSON.stringify(answer + '\n')});setTimeout(()=>process.stderr.write(${JSON.stringify(diagnostic + '\n')}),20);`);
        for (const adapter of ['generic', 'chrys']) for (const split of [false, true]) {
          const directory = path.join(root, `${adapter}-${split}`); fs.mkdirSync(directory);
          const log = path.join(directory, 'agent-output.log');
          const result = await invokeAgentHeadless({ argv: [process.execPath, script], label: 'raw stdout with stderr' }, root,
            { outputLogPath: log, ...(split ? { toolEventCapture: 'structured_events' as const } : {}) });
          assert(result.exitCode === 0 && result.stdout.length < INVOKE_OUTPUT_MEMORY_CAP, `${adapter}/${split}: a real short result must complete`);
          assert(fs.existsSync(agentEventsLogPath(log)) === split, `${adapter}/${split}: the actual split availability must match the fixture`);
          const mixed = fs.readFileSync(log, 'utf8');
          assert(mixed.includes(diagnostic), 'the physical human log really contains the brace diagnostic');
          let mixedRejected = false;
          try { parseIndependentQuestioningOutput(extractProviderFinalText(mixed, adapter) ?? ''); } catch { mixedRejected = true; }
          assert(mixedRejected, 'reading the whole mixed log reproduces the reported parsing regression');
          const final = readInvokeFinalText(result.stdout, log, adapter);
          assert(final === answer && (parseIndependentQuestioningOutput(final).items as Array<{ answer: string }>)[0].answer === '保持原回答。', `${adapter}/${split}: only stdout reaches the consumer`);
        }
      } finally {
        assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'cleanup stays under the isolated temp root');
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: '7b681a38 OpenCode main-flow body reader returns the matching stopped message from native stdout',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-opencode-final-'));
      try {
        const answer = '完整中文依据'.repeat(15000);
        const text = (messageID: string, body: string) => ({ type: 'text', part: { messageID, text: body } });
        const finish = (messageID: string) => ({ type: 'step_finish', part: { messageID, reason: 'stop' } });
        const events = path.join(root, 'native-output.jsonl');
        const rows = [text('preamble', 'previous message'), finish('preamble'),
          { type: 'step_start', part: { messageID: 'final' } }, text('final', answer), finish('final')]
          .map(event => JSON.stringify({ ...event, sessionID: 'independent-opencode' }));
        fs.writeFileSync(events, rows.join('\n') + '\n', 'utf8');
        const script = path.join(root, 'emit.cjs');
        fs.writeFileSync(script, "process.stdout.write(require('fs').readFileSync(process.argv[2]));"
          + "process.stderr.write('diagnostic { stderr: only }\\n');", 'utf8');
        const log = path.join(root, 'agent-output.log');
        const nativePlan = defaultHeadlessInvokePlan('opencode', { write_mode: 'full-access', approval_mode: 'never' }, 'probe');
        const result = await invokeAgentHeadless({ ...nativePlan, adapterName: undefined, resolvedBinary: undefined,
          argv: [process.execPath, script, events], useStdin: false }, root, { outputLogPath: log });
        assert(result.exitCode === 0 && result.stdout.length === INVOKE_OUTPUT_MEMORY_CAP, 'controlled stdout uses the native capture path');
        assert(extractProviderFinalText(result.stdout, 'opencode') === null, 'the memory tail cannot provide this message');
        assert(readInvokeFinalText(result.stdout, log, 'opencode') === answer, 'main flow reads the full native final message');
        assert(independentNativeFinal(rows.join('\n'), 'opencode', undefined, 'independent-opencode') === answer, 'independent return accepts the stopped native answer');
        assert(independentNativeFinal(rows.slice(0, -1).join('\n'), 'opencode', undefined, 'independent-opencode') === undefined, 'a missing stop cannot supply an independent answer');
        assert(independentNativeFinal(rows.join('\n'), 'opencode', undefined, 'another-session') === undefined, 'an unrelated session cannot supply the answer');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'e2a4145e R6 structured large final with stderr consumes complete pure events beyond the stdout cap',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-structured-final-'));
      try {
        const answer = '完整中文🌙依据'.repeat(16000), final = JSON.stringify({ items: [{ scope_ref: 'view:runtime', question: '完整答案？', answer }] });
        const payload = path.join(root, 'answer.json'), script = path.join(root, 'structured-output.cjs'), log = path.join(root, 'agent-output.log');
        fs.writeFileSync(payload, final);
        fs.writeFileSync(script, `const fs=require('fs'),text=fs.readFileSync(process.argv[2],'utf8');process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text}})+'\\n');process.stdout.write('{"type":"turn.completed"}\\n');process.stderr.write('diagnostic { stderr: only }\\n');`);
        const result = await invokeAgentHeadless({ argv: [process.execPath, script, payload], label: 'structured large stdout with stderr', adapterName: 'terminal-replay-fixture' }, root,
          { outputLogPath: log, terminalEventParser: 'codex_turn_jsonl', toolEventCapture: 'structured_events' });
        assert(result.completion_observed === true && result.stdout.length === INVOKE_OUTPUT_MEMORY_CAP, 'the real native result must reach the existing cap');
        assert(extractProviderFinalText(result.stdout, 'codex') === null, 'the capped single-line final event is insufficient');
        assert(fs.readFileSync(log, 'utf8').includes('diagnostic { stderr: only }') && !fs.readFileSync(agentEventsLogPath(log), 'utf8').includes('stderr: only'), 'only the human projection mixes diagnostics');
        const consumed = readInvokeFinalText(result.stdout, log, 'codex');
        assert(consumed === final && (parseIndependentQuestioningOutput(consumed).items as Array<{ answer: string }>)[0].answer === answer, 'complete native stdout remains intact and parseable');
      } finally {
        assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'cleanup stays under the isolated temp root');
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'e2a4145e R6 final-output source honors the exact cap events priority and no-log executor fallback',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-final-boundary-'));
      try {
        const log = path.join(root, 'agent-output.log'), original = JSON.stringify({ source: 'complete-human-log' });
        fs.writeFileSync(log, original);
        const atLength = (length: number) => JSON.stringify({ value: 'x'.repeat(length - JSON.stringify({ value: '' }).length) });
        assert(readInvokeFinalText(atLength(INVOKE_OUTPUT_MEMORY_CAP - 1), log, 'generic') === atLength(INVOKE_OUTPUT_MEMORY_CAP - 1), 'an untruncated stdout must win over a mixed log');
        for (const length of [INVOKE_OUTPUT_MEMORY_CAP, INVOKE_OUTPUT_MEMORY_CAP + 1]) {
          assert(readInvokeFinalText(atLength(length), log, 'generic') === original, 'a result at or above the cap may require the complete log');
        }
        const pure = JSON.stringify({ source: 'pure-events' }); fs.writeFileSync(agentEventsLogPath(log), pure);
        assert(readInvokeFinalText('{"source":"short-stdout"}', log, 'generic') === pure, 'the existing pure stdout original has first priority');
        fs.unlinkSync(agentEventsLogPath(log)); fs.unlinkSync(log);
        for (const length of [30, INVOKE_OUTPUT_MEMORY_CAP, INVOKE_OUTPUT_MEMORY_CAP + 1]) {
          assert(readInvokeFinalText(atLength(length), log, 'generic') === atLength(length), 'a legacy executor without logs retains its actual stdout');
        }
      } finally {
        assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'cleanup stays under the isolated temp root');
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'e2a4145e UTF8 byte-split real stdout and stderr retain Chinese emoji and final event originals',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-utf8-process-'));
      try {
        const answer = '分块质询：中文与🌙😀必须完整。';
        const stdout = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: answer } }) + '\n'
          + JSON.stringify({ type: 'turn.completed' }) + '\n';
        const stderr = '分块诊断：中文与🌙😀也须完整。';
        const script = path.join(root, 'byte-split.cjs'), output = path.join(root, 'agent-output.log');
        fs.writeFileSync(script, `async function split(stream,text){const bytes=Buffer.from(text);for(let at=0;at<bytes.length;at++)await new Promise(resolve=>stream.write(bytes.subarray(at,at+1),()=>setTimeout(resolve,2)));}
(async()=>{await split(process.stdout,${JSON.stringify(stdout)});await split(process.stderr,${JSON.stringify(stderr)});})().catch(error=>{console.error(error);process.exitCode=1;});`);
        const result = await invokeAgentHeadless({ argv: [process.execPath, script], label: 'real UTF8 split-byte process', adapterName: 'terminal-replay-fixture' }, root,
          { outputLogPath: output, toolEventCapture: 'structured_events', terminalEventParser: 'codex_turn_jsonl' });
        assert(result.completion_observed === true && result.stdout === stdout && result.stderr === stderr, 'native byte boundaries must not alter decoded output');
        assert(fs.readFileSync(path.join(root, 'agent-events.jsonl'), 'utf8') === stdout, 'the independent stdout original must match every final-answer byte');
        assert(fs.readFileSync(path.join(root, 'agent-stderr.log'), 'utf8') === stderr, 'the independent stderr original must preserve its EOF text');
        const raw = fs.readFileSync(output, 'utf8');
        assert(!raw.includes('\uFFFD') && raw.includes(answer) && raw.includes(stderr), 'the human output log must preserve both Unicode streams without replacements');
        assert(extractProviderFinalText(raw, 'codex') === answer, 'the complete native final event remains consumable');
      } finally {
        assert(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep), 'cleanup stays under the isolated temp root');
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'P3 canonical child inherits the original deadline and enforced tool restrictions',
    run: () => {
      const { fixture } = require('./blueprint-skill-projection.unit.test') as typeof import('./blueprint-skill-projection.unit.test');
      const { prepareInitialDesignRun } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
      const { buildGoalManifestFromInput } = require('../../scripts/utils/goal-manifest') as typeof import('../../scripts/utils/goal-manifest');
      const f = fixture();
      try {
        fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.1', project_name: 'RootAuthority', project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', paths: { features_dir: 'doc/features' } }));
        clearFrameworkConfigCache();
        const root = prepareInitialDesignRun({ projectRoot: f.root, frameworkRoot: path.resolve(__dirname, '../../..'), feature: 'ledger-app-blueprint', adapter: 'claude',
          requirement: '只在当前明确权限内承接原设计与CU成果', userDeadlineAt: '2030-01-01T00:00:00.000Z',
          unattended: { write_mode: 'workspace-write', approval_mode: 'never', allowed_tools: ['Read', 'Glob', 'Grep'] } }).manifest;
        const stale = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
        const child = buildGoalManifestFromInput({ feature: f.feature, run_id: 'stale-child-settings', adapter: 'claude', requirement: root.requirement,
          delivery_origin: { feature: root.feature, run_id: root.run_id }, user_deadline_at: '2031-01-01T00:00:00.000Z', unattended: stale }, { projectRoot: f.root });
        const current = workUnitExecutionInputs(child, 'work-unit-author', f.root);
        assert(current.user_deadline_at === root.user_deadline_at, 'a child cannot extend its root deadline');
        assert(current.authority?.write_mode === 'workspace-write' && current.authority.approval_mode === 'never'
          && current.authority.allowed_tools?.join(',') === 'Read,Glob,Grep', 'the child inherits the original author restrictions');
        const effective = agentInvoke.withInvocationAuthorization(defaultHeadlessInvokePlan('claude', stale, ''), { authorization: current.authority });
        assert(effective.argv.includes('Read,Glob,Grep') && effective.argv.includes('--strict-mcp-config')
          && !effective.argv.includes('--dangerously-skip-permissions'), 'the native author uses the original restrictions');
      } finally { clearFrameworkConfigCache(); fs.rmSync(f.root, { recursive: true, force: true }); }
    },
  },
  ...(['empty-zero', 'empty-failure', 'prose-auth', 'prior-progress', 'written-failure', 'tool-started', 'authentication', 'quota'] as const).map(variant => ({
    name: `P3 N3 resume structure reconciles actual work before rebuilding: ${variant}`,
    run: async () => {
      const f = settlementProject();
      try {
        const runDir = path.join(f.root, 'doc/features', f.feature, 'goal-runs/n3-run'); fs.mkdirSync(runDir, { recursive: true });
        ensureRunControl(runDir, 'n3-run');
        const acquired = casAcquireRunOwner(runDir, 'n3-run', 0, { kind: 'process', owner_id: 'n3-owner', lease_ms: 60_000 });
        if (!acquired.ok) throw new Error('the N3 fixture must acquire its real request owner');
        const context: WorkUnitExecutionContext = { runId: 'n3-run', feature: f.feature, workflowId: 'obligation-driven', track: 'full', chain: ['work-unit-author'], phase: 'work-unit-author', attemptId: 'resume-one',
          owner: { ...acquired.token, kind: 'process' }, projectRoot: f.root, frameworkRoot: f.frameworkRoot, runDir, reportDir: path.relative(f.root, runDir), adapter: 'codex', adapterModel: controlledModelBinding('codex', f.root),
          authority: { write_mode: 'full-access', approval_mode: 'never' }, provider_session_id: 'original-native',
          childEnv: {}, runtimeFacts: { receiptRequired: false, resume: true, successor: false } };
        const boundary: PhaseWriteBoundaryResolution = { projectRoot: f.root, feature: f.feature, phaseOrder: [context.phase],
          protectedRoots: ['src'], diagnostics: [], unresolvedSourcePhases: [], executionRole: 'author',
          domains: [{ owner: context.phase, kind: 'source', match: 'prefix', path: 'src/demo', source: 'original request' }] };
        const pre = capturePhaseInvocationSnapshot(boundary);
        const issued = writePhaseExecutionRequestMaterial({ context, invokeId: context.attemptId, preSnapshot: pre, writeBoundary: boundary,
          gateTimeoutMs: 10_000, cleanupReserveMs: 100, issuedAt: new Date().toISOString() });
        if (variant === 'prior-progress') fs.writeFileSync(path.join(f.root, 'src/demo/value.ts'), 'export const value: number = 43;\n');
        fs.writeFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_invoke_start', phase: context.phase, invoke_id: context.attemptId }) + '\n');
        const cli = path.join(runDir, 'resume-cli.cjs');
        fs.writeFileSync(cli, `const fs=require('fs'),assert=require('assert');assert(process.argv.includes('original-native'));const v=${JSON.stringify(variant)};
if(v==='written-failure') {fs.writeFileSync('src/demo/value.ts','export const value: number = 43;\\n');process.stderr.write('Error: thread/resume: thread/resume failed: no rollout found for thread id original-native (code -32600)');}
if(v==='tool-started') process.stdout.write(JSON.stringify({type:'item.started',item:{type:'command_execution',command:'actual started tool'}})+'\\n');
if(v==='prose-auth') process.stdout.write('I will implement authentication for credit cards.');
if(v==='authentication') process.stderr.write('401 authentication failed');if(v==='quota') process.stderr.write('429 quota unavailable');
process.exit(v==='empty-zero'||v==='authentication'||v==='quota'?0:1);`);
        const base = defaultHeadlessInvokePlan('codex', { write_mode: 'full-access', approval_mode: 'never' }, 'continue original work');
        const executor = new DetachedGoalPhaseExecutor(() => ({ cwd: f.root, plan: { ...base, argv: [process.execPath, cli, ...base.argv.slice(1)], resolvedBinary: undefined, label: `controlled N3 ${variant}` },
          options: { outputLogPath: path.join(runDir, path.dirname(issued.reference.path), 'agent-output.log') } }));
        const result = await executor.execute(context);
        if (variant === 'empty-zero' || variant === 'empty-failure' || variant === 'prose-auth' || variant === 'prior-progress') {
          assert(result.status === 'failed' && result.nativeSessionRebuildReason === 'provider_session_resume_not_accepted', JSON.stringify(result));
          assert(!invocationCompleted(result), 'exit0 with no accepted resume envelope is not a completed attempt');
          fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_invoke_end', phase: context.phase, invoke_id: context.attemptId, ...invocationEndFacts(result) }) + '\n');
          const recovered = observeWorkUnitProviderSession({ ...context, attemptId: 'resume-two' });
          assert(!('status' in recovered) && recovered.provider_session_id === undefined && recovered.instruction!.includes('重建'), 'the original failed attempt rebuilds only the dedicated context from current facts');
          if (variant === 'prior-progress') assert(fs.readFileSync(path.join(f.root, 'src/demo/value.ts'), 'utf8').includes('43'), 'existing legal work is preserved and cannot be mistaken for this unaccepted attempt starting work');
        } else {
          assert(!result.nativeSessionRebuildReason && !invocationCompleted(result), JSON.stringify(result));
          assert(result.status === (variant === 'authentication' || variant === 'quota' ? 'waiting' : 'failed'), 'actual environment/working failures keep their own outcome');
          if (variant === 'written-failure') {
            const view = require('../../scripts/utils/phase-write-boundary') as typeof import('../../scripts/utils/phase-write-boundary');
            const changes = view.diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
            assert(changes.kind === 'changed' && !classifyPhaseInvocationChanges(boundary, context.phase, changes.changes).violations.length, 'actual authorized writes remain accounted for');
            assert(fs.readFileSync(path.join(f.root, 'src/demo/value.ts'), 'utf8').includes('43'), 'a failed working attempt never discards its legal write');
          }
        }
      } finally { clearFrameworkConfigCache(); fs.rmSync(f.root, { recursive: true, force: true }); }
    },
  })),
  {
    name: 'P3 the original construction author can add its authorized UT source within the frozen request boundary',
    run: async () => {
      const { GoalPhaseRuntime, __testing_setInvokeAgent } = require('../../scripts/goal-phase-runtime') as typeof import('../../scripts/goal-phase-runtime');
      const { prepareInitialDesignRun, initialDesignRequestOptions } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
      const { prepareDesignRequest, prepareAutomaticRequest } = require('../../scripts/utils/automatic-request') as typeof import('../../scripts/utils/automatic-request');
      const { loadAuthoritativeEvents } = require('../../scripts/utils/goal-runner-phase') as typeof import('../../scripts/utils/goal-runner-phase');
      const { capturePhaseBinding, readExecutionRequestOriginal } = require('../../scripts/utils/session-execution-handoff') as typeof import('../../scripts/utils/session-execution-handoff');
      const { workUnitMayWritePath } = require('../../scripts/utils/repair-responsibility') as typeof import('../../scripts/utils/repair-responsibility');
      const f = settlementProject();
      const priorNativeHome = process.env.CLAUDE_CONFIG_DIR;
      const source = 'src/demo/value.ts';
      const testFile = 'src/demo/src/ohosTest/ets/test/Value.test.ets';
      const readOnlyTest = 'src/demo/src/ohosTest/ets/test/Existing.test.ets';
      const requirementSource = 'doc/original-request.md';
      const requirement = '按特别简单处理：修复 src/demo/value.ts 的数值到 42，并添加针对该结果的单测。';
      const deadline = '2031-01-01T00:00:00.000Z';
      const authorSession = 'actual-original-unit-author';
      let calls = 0;
      let authorInstruction = '';
      try {
        const configPath = path.join(f.root, 'framework.config.json');
        const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
        config.project_profile.name = 'hmos-app';
        fs.writeFileSync(configPath, JSON.stringify(config)); clearFrameworkConfigCache();
        fs.writeFileSync(path.join(f.root, requirementSource), requirement);
        fs.mkdirSync(path.dirname(path.join(f.root, testFile)), { recursive: true });
        fs.writeFileSync(path.join(f.root, 'build-profile.json5'), JSON.stringify({ modules: [{ name: 'demo', srcPath: './src/demo' }] }));
        fs.writeFileSync(path.join(f.root, 'src/demo/src/ohosTest/module.json5'), '{"module":{"name":"demo_test"}}');
        fs.writeFileSync(path.join(f.root, readOnlyTest), "import { describe, it } from '@ohos/hypium';\nexport default function externalTest() { describe('externalTest', () => { it('unrelated', 0, () => {}); }); }\n");
        execFileSync('git', ['init', '-q'], { cwd: f.root });
        execFileSync('git', ['config', '--local', 'core.autocrlf', 'false'], { cwd: f.root });
        execFileSync('git', ['add', '--', source, readOnlyTest, requirementSource], { cwd: f.root });
        execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'original request baseline'], { cwd: f.root });
        const home = path.join(f.root, 'native');
        process.env.CLAUDE_CONFIG_DIR = home;
        const session = path.join(home, 'projects', 'project', 'native.jsonl');
        fs.mkdirSync(path.dirname(session), { recursive: true });
        fs.writeFileSync(session, JSON.stringify({ type: 'user', uuid: 'source-user', cwd: f.root,
          sessionId: 'native', timestamp: new Date().toISOString(), message: { role: 'user', content: requirement } }) + '\n');
        const sessionRef = session + '#source-user';
        const { manifest, manifestPath, runDir } = prepareInitialDesignRun({ ...f, projectRoot: f.root, frameworkRoot: f.frameworkRoot, runId: 'unit-facts', adapter: 'codex',
          adapterModelPin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' }, sessionRef, requirement,
          requirementSourceFiles: [requirementSource], requestedPhases: ['coding', 'ut'], userDeadlineAt: deadline });
        const prepared = prepareDesignRequest({ ...initialDesignRequestOptions(f.root, f.frameworkRoot, manifest), sessionRef, targets: [source] });
        assert(!!prepared.intake && !prepared.originGap, 'author starts from a real native request');
        prepareAutomaticRequest(f.root, f.frameworkRoot, { phase: 'ut', 'session-ref': sessionRef, 'test-target': [testFile, readOnlyTest],
          'allow-test-write': testFile, 'prepare-request': true, 'report-dir': path.relative(f.root, path.join(prepared.reportDir, 'ut')) },
        { requestFile: prepared.requestFile, sourceRefs: prepared.sourceRefs, intake: prepared.intake, requestedResult: requirement });
        const requestBytes = fs.readFileSync(prepared.requestFile), manifestBytes = fs.readFileSync(manifestPath);
        const sourceBytes = fs.readFileSync(path.join(f.root, requirementSource));
        const ledger = path.join(runDir, 'events.jsonl');
        const history = () => loadAuthoritativeEvents(ledger);
        const stop = new AbortController();
        __testing_setInvokeAgent(async (plan, _cwd, options) => {
          calls++;
          assert(calls === 1 && options?.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE === 'work-unit-author', 'one common author receives construction');
          const invokeId = options!.extraEnv!.MAISON_GOAL_ATTEMPT!;
          options!.beforeSpawn?.();
          const issued = readExecutionRequestOriginal(runDir, invokeId, history());
          const boundary = issued?.request.write_boundary;
          // The substituted native launch has no child PID callback. Commit its actual pre-write binding
          // exactly as the process adapter does, so ownership is proved by the fixture's real window.
          assert(!!issued, 'the original signed request is available at bind time');
          const binding = capturePhaseBinding(runDir, issued!);
          const owner = issued!.request.context.owner;
          assert(!!binding, 'binding captures the original pre-write bytes');
          fs.appendFileSync(ledger, JSON.stringify({ type: 'agent_process_bound', run_id: manifest.run_id, phase: 'work-unit-author',
            invoke_id: invokeId, owner_id: owner.owner_id, owner_epoch: owner.epoch, binding_snapshot: binding, ts: new Date().toISOString() }) + '\n');
          assert(!!boundary && workUnitMayWritePath(boundary, testFile) && workUnitMayWritePath(boundary, source),
            'the active author owns only the explicitly granted construction and test files: ' + JSON.stringify(boundary?.domains));
          assert(!workUnitMayWritePath(boundary!, readOnlyTest) && !workUnitMayWritePath(boundary!, requirementSource), 'an existing test target and original source stay read-only');
          assert(!workUnitMayWritePath({ ...boundary!, executionRole: 'verifier' }, testFile), 'the independent role receives no source write');
          const before = issued?.request.pre_snapshot;
          assert(!!before?.entries.some(item => item.path === requirementSource) && !before.entries.some(item => item.path === testFile),
            'original bytes and genuine new-file absence are bound before invoking the author');
          assert(issued?.request.context.user_deadline_at === deadline && issued.request.context.runId === manifest.run_id, 'the signed new work keeps its original deadline and run');
          authorInstruction = issued?.request.context.instruction ?? '';
          const ownRun = /--report-dir (\S+)\/<序号>/.exec(authorInstruction)?.[1];
          if (ownRun) {
            fs.mkdirSync(path.join(f.root, ownRun, '0'), { recursive: true });
            fs.writeFileSync(path.join(f.root, ownRun, '0', 'summary.json'), '{"author_iteration":true}');
          }
          fs.writeFileSync(path.join(f.root, source), 'export const value: number = 42;\n');
          fs.writeFileSync(path.join(f.root, testFile), ["import { describe, expect, it } from '@ohos/hypium';", "import { value } from '../../../../value';",
            "export default function valueTest() { describe('valueTest', () => { it('returns42', 0, () => { expect(value).assertEqual(42); }); }); }", ''].join('\n'));
          const stream = [JSON.stringify({ type: 'thread.started', thread_id: authorSession }), '{"type":"turn.completed"}'].join('\n') + '\n';
          fs.writeFileSync(path.join(runDir, 'phases', 'work-unit-author', invokeId, 'agent-events.jsonl'), stream);
          stop.abort();
          return { exitCode: 0, stdout: stream, stderr: '', command: plan.label, provider_session_id: authorSession, completion_observed: true };
        });
        await new GoalPhaseRuntime({ args: ['--feature', f.feature, '--resume', manifest.run_id, '--project-root', f.root,
          '--framework-root', f.frameworkRoot, '--session-ref', sessionRef, '--foreground-ok'], executionControls: { signal: stop.signal } }).run();
        const events = history(), end = events.find(event => event.type === 'agent_invoke_end');
        const start = events.find(event => event.type === 'work_unit_start');
        assert(!!start && 'required_operations' in start && Array.isArray(start.required_operations) && start.required_operations.includes('ut'), 'the original explicit UT obligation reaches the common loop');
        assert(calls === 1 && end?.provider_session_id === authorSession && end.phase === 'work-unit-author', 'the same actual native author returned the work');
        const observed = events.find(event => event.type === 'phase_write_observed' && event.invoke_id === end?.invoke_id);
        const additions = (observed as { owned?: Array<{ path: string; owner: string; pre_sha256: string | null; post_sha256: string }> } | undefined)?.owned;
        assert(!!additions?.some(write => write.path === testFile && write.owner === 'work-unit-author' && write.pre_sha256 === null && /^[0-9a-f]{64}$/.test(write.post_sha256)),
          'the common handback attributes a genuinely added UT source to the current original unit author');
        assert(fs.readFileSync(prepared.requestFile).equals(requestBytes) && fs.readFileSync(manifestPath).equals(manifestBytes)
          && fs.readFileSync(path.join(f.root, requirementSource)).equals(sourceBytes), 'execution leaves the original source and signed request bytes intact');
        // plan 0dad87e7 §6.1: the author may run UT in its own session through the request entry the tools use.
        const authorReports = /--report-dir (\S+)\/<序号>/.exec(authorInstruction)?.[1];
        assert(!!authorReports?.endsWith('/author-' + manifest.run_id) && authorInstruction.includes('--phase ut'), authorInstruction);
        assert(!additions!.some(write => write.path.startsWith(authorReports + '/')) && !events.some(event => event.type === 'phase_write_violation'),
          'the author UT reports are neither candidate writes nor violations');
        const { runExplicitRequest } = require('../../scripts/utils/request-phase') as typeof import('../../scripts/utils/request-phase');
        let entered: { phase?: string; reportDir?: string } | undefined;
        const exit = await runExplicitRequest({ projectRoot: f.root, frameworkRoot: f.frameworkRoot, args: { phase: 'ut', 'request-file': path.relative(f.root, prepared.requestFile),
          target: [source], 'test-target': [testFile], 'report-dir': authorReports + '/1', 'prepare-request': true }, onPrepared: result => { entered = result; } });
        assert(exit === 0 && entered?.phase === 'ut', 'the request entry accepts the author UT command');
        assert(path.resolve(entered!.reportDir!) === path.resolve(f.root, authorReports + '/1'), 'the author run writes where its prompt said');
      } finally {
        __testing_setInvokeAgent(null);
        if (priorNativeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = priorNativeHome;
        clearFrameworkConfigCache(); fs.rmSync(f.root, { recursive: true, force: true });
      }
    },
  },
  ...(['author', 'verifier'] as const).map(role => ({
    name: `P3 outstanding real ${role} is observed as waiting without another invocation or a fabricated native end`,
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-author-wait-'));
      const runDir = path.join(root, 'run'); fs.mkdirSync(runDir);
      const current: WorkUnitExecutionContext = { runId: 'waiting-run', feature: 'demo', workflowId: 'obligation-driven', track: 'full', chain: ['coding'], phase: role === 'author' ? 'coding' : 'review', attemptId: `${role}-one`, executionRole: role,
        owner: { run_id: 'waiting-run', owner_id: 'owner', epoch: 1, kind: 'process' }, projectRoot: root, frameworkRoot: path.resolve(__dirname, '../../..'), runDir, reportDir: 'run', adapter: 'codex', adapterModel: controlledModelBinding('codex', root),
        childEnv: {}, runtimeFacts: { receiptRequired: false, resume: false, successor: false } };
      const issued = writePhaseExecutionRequestMaterial({ context: current, invokeId: current.attemptId, preSnapshot: null, writeBoundary: null,
        gateTimeoutMs: 10_000, cleanupReserveMs: 100, issuedAt: new Date().toISOString() });
      const eventsFile = path.join(runDir, 'events.jsonl');
      fs.writeFileSync(eventsFile, JSON.stringify({ type: 'agent_invoke_start', phase: current.phase, invoke_id: current.attemptId }) + '\n');
      const streamFile = path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl');
      const child = spawn(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({type:"thread.started",thread_id:"waiting-native"})+"\\n");setInterval(()=>{},1000);'], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
      try {
        await new Promise<void>((resolve, reject) => { child.once('error', reject); child.stdout!.once('data', chunk => { fs.writeFileSync(streamFile, chunk); resolve(); }); });
        const before = fs.readFileSync(eventsFile);
        const next = { ...current, phase: role === 'author' ? 'ut' : 'review', attemptId: `${role}-two` };
        const observed = observeWorkUnitProviderSession(next);
        assert('status' in observed && observed.status === 'waiting' && observed.provider_session_id === 'waiting-native', 'a running original author must retain its exact native identity and wait');
        assert('details' in observed && observed.details!.includes(current.attemptId) && observed.details!.replace(/\\/g, '/').includes(issued.reference.path) && observed.details!.includes('真实交回'), 'waiting identifies the actual original request and release facts');
        assert(fs.readFileSync(eventsFile).equals(before), 'observation must not start another author or manufacture settlement');
        child.kill(); const ended = await closed;
        fs.appendFileSync(eventsFile, JSON.stringify({ type: 'agent_process_settled', phase: current.phase, invoke_id: current.attemptId, exit_code: ended.code, signal: ended.signal, interrupted: true }) + '\n');
        const recovered = observeWorkUnitProviderSession(next);
        assert(!('status' in recovered) && recovered.provider_session_id === (role === 'author' ? 'waiting-native' : undefined), 'actual settlement permits author continuation while the independent verifier receives a fresh native identity');
        assert(!fs.readFileSync(eventsFile, 'utf8').includes('agent_invoke_end'), 'the test never fabricates a native completion');
      } finally { if (child.exitCode === null && child.signalCode === null) child.kill(); await closed; fs.rmSync(root, { recursive: true, force: true }); }
    },
  })),
  {
    name: 'P1 native author recovery validates seeds against real design targets and keeps implementation and verifier streams separate',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-author-unit-'));
      const runDir = path.join(root, 'caller-run'); fs.mkdirSync(runDir);
      const base: WorkUnitExecutionContext = { runId: 'caller', feature: 'cu-existing', workflowId: 'obligation-driven', track: 'full', chain: ['coding'], phase: 'coding', attemptId: 'current',
        owner: { run_id: 'caller', owner_id: 'owner', epoch: 1, kind: 'process' }, projectRoot: root, frameworkRoot: path.resolve(__dirname, '../../..'), runDir, reportDir: 'caller-run', adapter: 'codex', adapterModel: controlledModelBinding('codex', root),
        childEnv: {}, runtimeFacts: { receiptRequired: false, resume: false, successor: false } };
      const append = (directory: string, event: Record<string, unknown>) => fs.appendFileSync(path.join(directory, 'events.jsonl'), JSON.stringify(event) + '\n');
      const record = async (ctx: WorkUnitExecutionContext, id: string) => {
        append(ctx.runDir, { type: 'agent_invoke_start', phase: ctx.phase, purpose: 'author', invoke_id: ctx.attemptId });
        const issued = writePhaseExecutionRequestMaterial({ context: ctx, invokeId: ctx.attemptId, purpose: 'author', preSnapshot: null, writeBoundary: null,
          gateTimeoutMs: 10_000, cleanupReserveMs: 100, issuedAt: new Date().toISOString() });
        const outputLogPath = path.join(ctx.runDir, path.dirname(issued.reference.path), 'agent-output.log');
        const stream = [{ type: 'thread.started', thread_id: id }, { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
        const result = await invokeAgentHeadless({ argv: [process.execPath, '-e', `process.stdout.write(${JSON.stringify(stream)});`], label: 'controlled native author identity', adapterName: 'codex' }, root, { outputLogPath });
        assert(invocationCompleted(result) && result.provider_session_id === id, 'the original invocation must supply the native identity');
        append(ctx.runDir, { type: 'agent_invoke_end', phase: ctx.phase, invoke_id: ctx.attemptId, ...invocationEndFacts(result) });
        return outputLogPath;
      };
      const target = (blueprintId: string) => {
        const original = { baseline: Buffer.from(YAML.stringify({ artifact: 'component-blueprint@1', blueprint_id: blueprintId, component_id: 'different-component-id', revision: 1 })).toString('base64') };
        const file = path.join(runDir, `original-${blueprintId}.json`); const bytes = JSON.stringify(original); fs.writeFileSync(file, bytes);
        append(runDir, { type: 'design_authority_repair', stage: 'attempted', blueprint_id: blueprintId, signature: blueprintId,
          handoff_context: { path: path.basename(file), sha256: require('crypto').createHash('sha256').update(bytes).digest('hex') } });
      };
      try {
        await record({ ...base, attemptId: 'implementation-one' }, 'implementation-native');
        assert(createWorkUnitExecutionContext({ ...base, phase: 'design-repair-author', provider_session_id: 'implementation-native' }).provider_session_id === undefined,
          'a design label without an original target cannot inherit the CU implementation seed');
        target('blueprint-one');
        assert(createWorkUnitExecutionContext({ ...base, phase: 'design-repair-author', provider_session_id: 'implementation-native' }).provider_session_id === undefined,
          'a real design target still starts new when only an implementation SID exists');
        const designLog = await record({ ...base, phase: 'design-repair-author', attemptId: 'design-one' }, 'design-native');
        assert(createWorkUnitExecutionContext({ ...base, phase: 'design-repair-author', provider_session_id: 'implementation-native' }).provider_session_id === 'design-native', 'same real design target recovers its own SID rather than trusting the supplied CU seed');
        assert(createWorkUnitExecutionContext({ ...base, phase: 'ut', provider_session_id: 'design-native' }).provider_session_id === 'implementation-native', 'implementation methods share their own author while rejecting the design seed');
        assert(createWorkUnitExecutionContext({ ...base, phase: 'questioning', provider_session_id: 'design-native' }).provider_session_id === undefined, 'independent Q never inherits either author');
        target('blueprint-two');
        assert(createWorkUnitExecutionContext({ ...base, phase: 'design-repair-author', provider_session_id: 'design-native' }).provider_session_id === undefined, 'another actual design object does not inherit the old object session');
        target('blueprint-one'); fs.unlinkSync(path.join(path.dirname(designLog), 'agent-events.jsonl'));
        assert(createWorkUnitExecutionContext({ ...base, phase: 'design-repair-author', provider_session_id: 'implementation-native' }).provider_session_id === undefined, 'legacy missing design native bytes cannot fall back to the CU author');
        fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'native-unit-test', project_profile: { name: 'generic' }, paths: { features_dir: 'doc/features' } }));
        const manifest = buildInitialDesignGoalManifest({ feature: 'root-blueprint', run_id: 'real-design-root', adapter: 'codex', requirement: 'existing independent design unit',
          initial_design: { completion_target: 'feature', requested_results: ['approved design'], requested_phases: ['plan'] }, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
        const rootRun = path.dirname(writeGoalManifest(manifest, root));
        const rootContext = { ...base, feature: manifest.feature, runId: manifest.run_id, runDir: rootRun, reportDir: manifest.report_dir,
          owner: { ...base.owner, run_id: manifest.run_id }, phase: 'initial-design-author', attemptId: 'root-author-one' };
        await record(rootContext, 'root-design-native');
        assert(createWorkUnitExecutionContext({ ...rootContext, attemptId: 'root-author-two', provider_session_id: 'implementation-native' }).provider_session_id === 'root-design-native', 'an actual initial-design manifest resumes only its original root author');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'P1 output-idle protection kills a real silent tree, preserves unknown work and recovers the exact native session',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-idle-native-'));
      const runDir = path.join(root, 'run');
      const directory = path.join(runDir, 'phases/coding/idle-one'); fs.mkdirSync(directory, { recursive: true });
      const timers = agentInvoke as unknown as { DEFAULT_AGENT_OUTPUT_IDLE_MS: number };
      const originalIdle = timers.DEFAULT_AGENT_OUTPUT_IDLE_MS;
      const ctx: WorkUnitExecutionContext = { runId: 'idle-run', feature: 'demo', workflowId: 'obligation-driven', track: 'full', chain: ['coding'],
        phase: 'coding', attemptId: 'idle-one', owner: { run_id: 'idle-run', owner_id: 'idle-owner', epoch: 1, kind: 'process' },
        projectRoot: root, frameworkRoot: path.resolve(__dirname, '../../..'), runDir, reportDir: 'run', adapter: 'codex', adapterModel: controlledModelBinding('codex', root),
        childEnv: {}, runtimeFacts: { receiptRequired: false, resume: false, successor: false } };
      const events = path.join(runDir, 'events.jsonl');
      const tick = path.join(root, 'grandchild-tick');
      const pidFile = path.join(root, 'grandchild-pid');
      const issued = writePhaseExecutionRequestMaterial({ context: ctx, invokeId: 'idle-one', issuedAt: new Date().toISOString(),
        preSnapshot: null, writeBoundary: null, gateTimeoutMs: 0, cleanupReserveMs: 0 });
      fs.writeFileSync(events, JSON.stringify({ type: 'agent_invoke_start', phase: 'coding', invoke_id: 'idle-one',
        ts: issued.request.issued_at, attempt_id: ctx.attemptId, owner_id: ctx.owner.owner_id, owner_epoch: ctx.owner.epoch,
        handoff_request: issued.reference }) + '\n');
      let grandchild = 0;
      try {
        timers.DEFAULT_AGENT_OUTPUT_IDLE_MS = 1_500;
        const grand = `const fs=require('fs');setInterval(()=>fs.writeFileSync(${JSON.stringify(tick)},String(Date.now())),25);`;
        const body = `const fs=require('fs');const c=require('child_process').spawn(process.execPath,['-e',${JSON.stringify(grand)}],{stdio:'ignore',windowsHide:true});fs.writeFileSync(${JSON.stringify(pidFile)},String(c.pid));fs.writeFileSync(${JSON.stringify(path.join(root, 'partial-work'))},'legitimate partial work');process.stdout.write(JSON.stringify({type:'thread.started',thread_id:'idle-native-42'})+'\\n');setInterval(()=>{},1000);`;
        const result = await invokeAgentHeadless({ argv: [process.execPath, '-e', body], label: 'controlled silent native protocol', adapterName: 'codex' }, root,
          { outputLogPath: path.join(directory, 'agent-output.log') });
        grandchild = Number(fs.readFileSync(pidFile, 'utf8'));
        assert(result.interrupted === true && result.kill_attempted === true && !invocationCompleted(result), JSON.stringify(result));
        assert(!result.timed_out && !result.terminal_failure_observed && result.provider_session_id === 'idle-native-42', 'silence is unknown, not an author deadline or product failure');
        assert(result.stderr.includes('results unknown') && fs.readFileSync(path.join(root, 'partial-work'), 'utf8') === 'legitimate partial work', 'diagnostic and legitimate bytes survive');
        const lastTick = fs.readFileSync(tick, 'utf8');
        await new Promise(resolve => setTimeout(resolve, 120));
        assert(fs.readFileSync(tick, 'utf8') === lastTick, 'the real grandchild must stop, not just release a pipe');
        fs.appendFileSync(events, JSON.stringify({ type: 'agent_invoke_end', phase: 'coding', invoke_id: 'idle-one', ...invocationEndFacts(result) }) + '\n');
        timers.DEFAULT_AGENT_OUTPUT_IDLE_MS = originalIdle;
        const next = createWorkUnitExecutionContext({ ...ctx, phase: 'ut', attemptId: 'idle-two' });
        assert(next.provider_session_id === 'idle-native-42', 'the next request resumes the original observed native identity');
        const nativePlan = defaultHeadlessInvokePlan('codex', { write_mode: 'full-access', approval_mode: 'never' }, 'continue', controlledModelBinding('codex', root));
        const expected = withProviderSession(nativePlan, next.provider_session_id);
        const fakeCli = path.join(root, 'resume-cli.cjs'), received = path.join(root, 'resume-received.json');
        fs.writeFileSync(fakeCli, `const fs=require('fs'),assert=require('assert').strict;
const argv=process.argv.slice(2);let stdin='';process.stdin.setEncoding('utf8');process.stdin.on('data',chunk=>stdin+=chunk);
process.stdin.on('end',()=>{
 assert.deepEqual(argv,${JSON.stringify(expected.argv.slice(1))});
 const at=argv.indexOf('exec');assert.equal(argv[at+1],'resume');assert.deepEqual(argv.slice(-2),['idle-native-42','-']);
 assert.equal(stdin,'continue');const work=fs.readFileSync(${JSON.stringify(path.join(root, 'partial-work'))},'utf8');assert.equal(work,'legitimate partial work');
 fs.writeFileSync(${JSON.stringify(received)},JSON.stringify({argv,stdin,work}));
 process.stdout.write(JSON.stringify({type:'thread.started',thread_id:'idle-native-42'})+'\\n'+JSON.stringify({type:'turn.completed'})+'\\n');
});
`);
        const resumedDirectory = path.join(runDir, 'phases/ut/idle-two'); fs.mkdirSync(resumedDirectory, { recursive: true });
        const resumed = await invokeAgentHeadless({ ...nativePlan, argv: [process.execPath, fakeCli, ...nativePlan.argv.slice(1)],
          resolvedBinary: undefined, label: 'controlled fake Codex CLI receives actual resume argv/stdin' }, root,
          { providerSessionId: next.provider_session_id, outputLogPath: path.join(resumedDirectory, 'agent-output.log') });
        const receipt = JSON.parse(fs.readFileSync(received, 'utf8'));
        assert(invocationCompleted(resumed) && resumed.provider_session_id === next.provider_session_id && !resumed.interrupted && !resumed.kill_attempted,
          'the second real fake-CLI process must consume the exact resume transport and naturally complete');
        console.log('NATIVE_RESUME_PROTOCOL_EXECUTED ' + JSON.stringify({ executable: process.execPath, entry: fakeCli, ...receipt,
          provider_session_id: resumed.provider_session_id, completion_observed: resumed.completion_observed, controlled_fake_cli: true }));
      } finally { timers.DEFAULT_AGENT_OUTPUT_IDLE_MS = originalIdle; if (grandchild) await killProcessTree(grandchild); fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'P1 output-idle window follows the public tool limit: configured two-hour tool survives scaled hundred-minute silence',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-idle-configured-'));
      const timers = agentInvoke as unknown as { DEFAULT_AGENT_OUTPUT_IDLE_MS: number };
      const originalIdle = timers.DEFAULT_AGENT_OUTPUT_IDLE_MS;
      const writeTimeout = (timeoutMs: number, aaTestTimeoutMs?: number) => {
        fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ project_profile: 'generic',
          toolchain: { hvigor: { timeoutMs }, ...(aaTestTimeoutMs ? { hmosDevice: { aaTestTimeoutMs } } : {}) } }));
        clearFrameworkConfigCache();
      };
      try {
        assert(resolveAgentOutputIdleMs(root) === 90 * 60_000, 'default coding45min/UT15min retain the90min floor');
        writeTimeout(2 * 60 * 60_000);
        assert(resolveAgentOutputIdleMs(root) === 165 * 60_000, 'real public2h configuration includes45min checking headroom');
        writeTimeout(6 * 60 * 60_000);
        assert(resolveAgentOutputIdleMs(root) === 405 * 60_000, 'the existing public6h limit is honored without an author total deadline');
        writeTimeout(45 * 60_000, 2 * 60 * 60_000);
        assert(resolveAgentOutputIdleMs(root) === 165 * 60_000, 'the public aa-test limit uses the same recipe');
        // Same recipe, 1 logical minute = 10ms; no real model or100-minute wait.
        timers.DEFAULT_AGENT_OUTPUT_IDLE_MS = 900;
        writeTimeout(1_200);
        const result = await invokeAgentHeadless({ argv: [process.execPath, '-e',
          `process.stdout.write('{"type":"thread.started","thread_id":"configured-native"}\\n');setTimeout(()=>process.stdout.write('{"type":"turn.completed"}\\n'),1000);`],
          label: 'configured silent tool replay, scaled time', adapterName: 'codex' }, root);
        assert(invocationCompleted(result) && result.provider_session_id === 'configured-native' && !result.interrupted && !result.kill_attempted,
          '100min scaled silence exceeds the old90min floor but remains inside the actual configured tool window');
      } finally {
        timers.DEFAULT_AGENT_OUTPUT_IDLE_MS = originalIdle;
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'P1 output-idle protection permits active authors beyond an obsolete phase timeout and preserves terminal cleanup',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-idle-active-'));
      const timers = agentInvoke as unknown as { DEFAULT_AGENT_OUTPUT_IDLE_MS: number };
      const originalIdle = timers.DEFAULT_AGENT_OUTPUT_IDLE_MS;
      let terminalPid = 0;
      try {
        const ctx: WorkUnitExecutionContext = { runId: 'active-run', feature: 'demo', workflowId: 'obligation-driven', track: 'full', chain: ['coding'], phase: 'coding', attemptId: 'active-one',
          owner: { run_id: 'active-run', owner_id: 'active-owner', epoch: 1, kind: 'process' }, projectRoot: root, frameworkRoot: root, runDir: root, reportDir: '.', adapter: 'codex', adapterModel: controlledModelBinding('codex', root),
          childEnv: {}, runtimeFacts: { receiptRequired: false, resume: false, successor: false } };
        const body = `const t=setInterval(()=>process.stderr.write('actual native progress\\n'),100);setTimeout(()=>{clearInterval(t);process.stdout.write('{"type":"turn.completed"}\\n');},2200);`;
        const executor = new DetachedGoalPhaseExecutor(() => ({ cwd: root, plan: { argv: [process.execPath, '-e', body], label: 'controlled active author', adapterName: 'terminal-replay-fixture' },
          options: { timeoutMs: 20, terminalEventParser: 'codex_turn_jsonl' } }));
        const result = await executor.execute(ctx);
        assert(result.status === 'passed' && result.completion_observed === true && !result.interrupted && !result.kill_attempted && (result.duration_ms ?? 0) > 2_000, JSON.stringify(result));
        // Both active execution and terminal cleanup use the real idle policy; silent-tree interruption is tested separately.
        const terminalStarted = Date.now();
        const observations: Array<{ after_ms: number; type: string }> = [];
        const pending = invokeAgentHeadless({ argv: [process.execPath, '-e', `process.stdout.write('{"type":"turn.completed"}\\n');setInterval(()=>{},1000);`], label: 'completed child still alive', adapterName: 'terminal-replay-fixture' }, root,
          { terminalEventParser: 'codex_turn_jsonl', completionGraceMs: 100,
            onActiveChild: child => { terminalPid = child.pid; },
            onObservation: observation => observations.push({ after_ms: Date.now() - terminalStarted, type: observation.type }) });
        const completed = await awaitPromiseWithTimeout<Awaited<typeof pending> | null>(pending, agentInvoke.resolveKillGraceMs() + 5_000, null);
        if (!completed) {
          if (terminalPid) await killProcessTree(terminalPid);
          throw new Error('terminal cleanup did not settle within the independent fixture watchdog: ' + JSON.stringify({ terminalPid, observations }));
        }
        let childAlive = false;
        try { process.kill(terminalPid, 0); childAlive = true; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
        console.log('NATIVE_TERMINAL_CLEANUP_EXECUTED ' + JSON.stringify({ observations, child_alive_after_return: childAlive, result: completed }));
        assert(completed.completion_observed === true && completed.kill_attempted === true && !completed.interrupted && !completed.timed_out,
          'terminal completion retains its existing grace/tree cleanup: ' + JSON.stringify({ observations, result: completed }));
        assert(!childAlive, 'terminal cleanup must actually stop the original still-running process, not merely settle its pipe');
      } finally {
        timers.DEFAULT_AGENT_OUTPUT_IDLE_MS = originalIdle;
        if (terminalPid) {
          try { process.kill(terminalPid, 0); await killProcessTree(terminalPid); } catch { /* Already exited. */ }
        }
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'P1 structured tool results publish persisted observations; commentary and text delta never trigger snapshots',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-native-tool-result-'));
      const records: Record<string, unknown[]> = {
        codex: [
          { type: 'item.completed', item: { type: 'agent_message', text: 'tool_result: I will inspect files.' } },
          { type: 'item.started', item: { type: 'command_execution', command: 'echo tool_result' } },
          ...['command_execution', 'mcp_tool_call', 'file_change', 'web_search'].map(type => ({ type: 'item.completed', item: { type, status: 'completed' } })),
          { type: 'turn.completed' },
        ],
        claude: [
          { type: 'assistant', message: { content: [{ type: 'text', text: 'tool_result' }, { type: 'tool_use', name: 'Read', id: 'call-1' }] } },
          { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'tool_result' } } },
          { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'real output' }] } },
          { type: 'result', subtype: 'success', is_error: false, result: 'DONE' },
        ],
        'deepseek-harness': [
          { type: 'text', text: 'tool_result' },
          { type: 'thinking', text: 'I will run a tool_result check.' },
          { type: 'tool_call', callId: 'call-1', tool: 'read', input: {} },
          { type: 'tool_result', callId: 'call-1', status: 'completed', result: 'real output' },
          { type: 'status', phase: 'turn_end', reason: { kind: 'completed' } },
        ],
      };
      try {
        for (const [adapter, events] of Object.entries(records)) {
          const directory = path.join(root, adapter); fs.mkdirSync(directory);
          const outputLogPath = path.join(directory, 'agent-output.log');
          const raw = events.map(record => JSON.stringify(record)).join('\n') + '\n';
          const completedTools = adapter === 'codex' ? events.slice(2, 6) : [events[adapter === 'claude' ? 2 : 3]];
          let observations = 0;
          const result = await invokeAgentHeadless({ argv: [process.execPath, '-e', `process.stdout.write(${JSON.stringify(raw)});`],
            label: 'structured-tool-fixture', adapterName: adapter }, root, { outputLogPath, onObservation: observation => {
              if (observation.type !== 'tool_result') return;
              observations++;
              assert(fs.readFileSync(path.join(directory, 'agent-events.jsonl'), 'utf8').includes(JSON.stringify(completedTools[observations - 1])),
                'raw provider result must be persisted before observation');
            } });
          assert(result.exitCode === 0 && observations === (adapter === 'codex' ? 4 : 1), `${adapter}: only real structured tool results notify`);
        }
        for (const terminalEventParser of ['codex_turn_jsonl', 'none'] as const) {
          const directory = path.join(root, `neutral-${terminalEventParser}`); fs.mkdirSync(directory);
          const outputLogPath = path.join(directory, 'agent-output.log');
          const raw = records.codex.map(record => JSON.stringify(record)).join('\n') + '\n';
          let observations = 0;
          const result = await invokeAgentHeadless({ argv: [process.execPath, '-e', `process.stdout.write(${JSON.stringify(raw)});`],
            label: 'neutral-protocol-fixture', adapterName: 'terminal-replay-fixture' }, root, {
            outputLogPath, terminalEventParser, ...(terminalEventParser === 'none' ? { toolEventCapture: 'structured_events' as const } : {}), onObservation: observation => {
              if (observation.type !== 'tool_result') return;
              observations++;
              assert(fs.readFileSync(path.join(directory, 'agent-events.jsonl'), 'utf8').includes(JSON.stringify(records.codex[observations + 1])), 'neutral protocol raw result must precede notification');
            },
          });
          assert(result.exitCode === 0 && observations === (terminalEventParser === 'codex_turn_jsonl' ? 4 : 0), 'only an explicit known structured protocol can notify for a neutral transport');
          assert(result.provider_session_id === undefined && !result.command.includes('--sandbox'), 'a replay parser must not turn Node into a native Codex invocation');
        }
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'P1 Codex questioning consumes final JSON after commentary without changing canary projection',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-native-final-'));
      try {
        const blueprint = path.join(root, 'blueprint.yaml');
        const initial = 'review_summary:\n  authored_by: author\n';
        fs.writeFileSync(blueprint, initial);
        const preamble = { type: 'item.completed', item: { type: 'agent_message', text: '我会先检查当前产物。' } };
        const answer = JSON.stringify({ items: [{ question_id: 'q1' }] });
        const message = { type: 'item.completed', item: { type: 'agent_message', text: answer } };
        const stream = [preamble, message, { type: 'turn.completed' }].map(record => JSON.stringify(record)).join('\n');
        const final = extractProviderFinalText(stream, 'codex');
        assert(final === answer, 'commentary must not prefix final JSON');
        archiveIndependentQuestioningOutput(blueprint, path.join(root, 'questioning.json'), final!);
        const applied = createIndependentQuestioningResult({ providerId: 'independent-q', authoredBy: 'author',
          items: parseIndependentQuestioningOutput(final!).items as Record<string, unknown>[] });
        assert(applied.provider_id === 'independent-q' && Array.isArray(applied.items), 'real questioning writer receives final JSON');
        assert(extractCodexAgentMessageText(stream) === `${preamble.item.text}\n${answer}`, 'canary keeps ordered messages');
        const onlyPreamble = [preamble, { type: 'turn.completed' }].map(record => JSON.stringify(record)).join('\n');
        fs.writeFileSync(blueprint, initial);
        let rejected = false;
        try { parseIndependentQuestioningOutput(extractProviderFinalText(onlyPreamble, 'codex')!); } catch { rejected = true; }
        assert(rejected && fs.readFileSync(blueprint, 'utf8') === initial, 'commentary alone cannot write questioning');
        assert(validateBlueprintQuestioning({ review_summary: { authored_by: 'author' } })
          .some(item => item.id === 'blueprint_questioning_provider_missing'), 'existing checker keeps missing result');
        assert(extractProviderFinalText(JSON.stringify(message), 'codex') === null, 'no terminal cannot supply final');
        assert(extractProviderFinalText(stream + '\n{"type":"turn.failed"}', 'codex') === null, 'failure cannot supply final');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'P1 ordinary review uses its authorized tools and explicit readonly requires native enforcement',
    run: async () => {
      const full = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
      const review = withInvocationAuthorization(defaultHeadlessInvokePlan('claude', full, 'review'), {
        authorization: full, executionRole: 'verifier', readonlyInvocation: false,
      });
      assert(review.argv.includes('--dangerously-skip-permissions') && !review.argv.includes('--tools'), 'ordinary review retains its authorized tools');
      for (const adapter of ['deepseek-harness', 'codeagent', 'cursor', 'opencode', 'generic']) {
        const plan = { argv: ['fixture-cli'], adapterName: adapter, label: 'fixture' };
        let rejected = false;
        try { withInvocationAuthorization(plan, { authorization: full, executionRole: 'verifier', readonlyInvocation: true }); }
        catch (error) { rejected = String(error).includes(`provider_authorization_unsupported: ${adapter} readonly invocation`); }
        assert(rejected, `${adapter}: explicit readonly requires verified native enforcement`);
      }
      const patch = path.resolve(__dirname, '../../../agents/deepseek-harness/visual-readonly-patch.yaml');
      const dsh = withInvocationAuthorization({
        argv: ['dsh', '--patch', patch], adapterName: 'deepseek-harness', label: 'fixture', readonlyInvocation: true,
      }, { authorization: full, executionRole: 'verifier', readonlyInvocation: true });
      assert(dsh.argv.at(-1) === patch, 'DeepSeek Harness uses its actual readonly patch');
      let launched = false;
      const generic = await nativeInvokeAgentHeadless({ argv: [process.execPath, '-e', "process.stdout.write('OK')"],
        adapterName: 'generic', label: 'fixture' }, process.cwd(), {
        authorization: full, executionRole: 'verifier', readonlyInvocation: true,
        onActiveChild: () => { launched = true; },
      });
      assert(generic.exitCode === 1 && !launched && generic.stdout === ''
        && generic.stderr.includes('provider_authorization_unsupported: generic readonly invocation'),
        'unsupported native readonly returns a concrete capability gap before spawning');
    },
  },
  {
    name: 'P1 completion before cancel stays completed; failure or cancel first never becomes completed',
    run: async () => {
      for (const first of ['completed', 'failed', 'cancelled']) {
        const controller = new AbortController();
        const event = first === 'cancelled' ? '{"type":"thread.started","thread_id":"cancel-first"}'
          : `{"type":"turn.${first}"}`;
        const source = `process.stdout.write(${JSON.stringify(event + '\n')}); setTimeout(() => { process.stdout.write('{"type":"turn.completed"}\\n'); process.exit(0); }, 80);`;
        const result = await invokeAgentHeadless({ argv: [process.execPath, '-e', source], label: 'fixture', adapterName: 'codex' }, process.cwd(), {
          signal: controller.signal, completionGraceMs: 150, timeoutMs: 2000,
          onObservation: observation => {
            if (observation.type === 'terminal' || first === 'cancelled' && observation.type === 'provider_session') controller.abort();
          },
        });
        assert(first === 'completed' ? result.completion_observed === true && !result.interrupted
          : result.exitCode !== 0 && !result.completion_observed, JSON.stringify({ first, result }));
      }
    },
  },
  {
    name: 'P1 missing native sessions use exact sampled errors, never auth/quota failure or model prose',
    run: () => {
      const id = 'exact-42';
      assert(providerSessionUnavailableReason('codex', id, '', `Error: thread/resume: thread/resume failed: no rollout found for thread id ${id} (code -32600)`) === 'provider_session_not_found', 'codex missing');
      assert(providerSessionUnavailableReason('claude', id, JSON.stringify({ type: 'result', is_error: true, errors: [`No conversation found with session ID: ${id}`] }), '') === 'provider_session_not_found', 'Claude missing');
      assert(providerSessionUnavailableReason('deepseek-harness', id, JSON.stringify({ type: 'error', message: `session "${id}" does not exist; omit --session-id to start a new Session` }), '') === 'provider_session_not_found', 'DSH missing');
      for (const adapter of ['codex', 'claude', 'deepseek-harness']) {
        assert(!providerSessionUnavailableReason(adapter, id, '{"type":"error","message":"429 quota unavailable"}', '401 authentication failed'), 'environment failure stays environment');
      }
      assert(!extractProviderSessionId({ type: 'result', is_error: true, subtype: 'error_during_execution', session_id: id }, 'claude'), 'failed lookup echoes no live session');
      assert(!extractProviderSessionId({ type: 'assistant', content: `session_id=${id}` }, 'codex'), 'no prose identity');
    },
  },
  {
    name: 'DSH context recovery requires an uncompleted native error final for the exact resumed session',
    run: () => {
      const id = 'session-proof';
      const native = { type: 'session', sessionId: id };
      const reason = { kind: 'error', error: { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'context overflow' } };
      const final = { type: 'final', sessionId: id, reason, text: '' };
      const unavailable = (...events: object[]) => providerSessionUnavailableReason('deepseek-harness', id,
        events.map(event => JSON.stringify(event)).join('\n'), 'dsh: CONTEXT_WINDOW_EXCEEDED: context overflow');
      assert(unavailable(native, { type: 'tool_call', tool: 'read' }, { type: 'tool_result', status: 'completed' },
        { type: 'status', phase: 'turn_end', reason }, final) === DSH_CONTEXT_WINDOW_REBUILD_REASON,
        'an attempted resumed session that reaches the structured overflow can be rebuilt');
      assert(providerSessionUnavailableReason('deepseek-harness', id, JSON.stringify(final), '', id) === DSH_CONTEXT_WINDOW_REBUILD_REASON,
        'the original SID observed on the stream remains available after bounded stdout drops its first row');
      assert(unavailable(native, { type: 'status', phase: 'turn_end', reason: { kind: 'completed' } }, final) === DSH_CONTEXT_WINDOW_REBUILD_REASON,
        'a completed earlier turn does not hide final overflow after a native helper returns');
      assert(!providerSessionUnavailableReason('deepseek-harness', id, JSON.stringify(final), '', 'other'), 'an observed SID conflict cannot be rebuilt as overflow');
      for (const events of [
        [final],
        [native, { ...final, sessionId: 'other' }],
        [native, { type: 'session', sessionId: 'other' }, final],
        [native, { ...final, text: 'already delivered answer' }],
        [native, { type: 'text', text: JSON.stringify(final) }],
        [native, { ...final, reason: { kind: 'error', error: { code: 'RATE_LIMIT', message: 'CONTEXT_WINDOW_EXCEEDED' } } }],
      ]) assert(!unavailable(...events), 'only the bound native terminal error without an answer is recoverable');
    },
  },
  {
    name: 'DSH whole-run final carries completion after intermediate turns',
    run: () => {
      const scanner = createCodexTerminalScanner({}, 'deepseek_run_jsonl');
      scanner.push('{"type":"session","sessionId":"session-42"}\n{"type":"final","text":"PASS"}\n');
      assert(!scanner.state().completionObserved, 'text is not completion');
      scanner.push('{"type":"status","phase":"turn_end","reason":{"kind":"waiting"}}\n');
      assert(!scanner.state().completionObserved, 'waiting unfinished');
      scanner.push('{"type":"status","phase":"turn_end","reason":{"kind":"completed"}}\n');
      assert(!scanner.state().completionObserved, 'native helper work can continue after a completed parent turn');
      scanner.push('{"type":"final","sessionId":"session-42","text":"all done","reason":{"kind":"completed"}}\n');
      assert(scanner.state().completionObserved, 'DSH reached whole-run completion');
      scanner.push('{"type":"error","message":"real terminal failure"}\n');
      assert(!scanner.state().completionObserved && scanner.state().terminalFailureObserved, 'failure wins');
      assert(extractProviderFinalText('{"type":"final","text":"actual answer"}\n', 'deepseek-harness') === 'actual answer', 'text projection');
    },
  },
  {
    name: 'DSH parent turn cannot end the process or mask cancel while a native helper is active',
    run: async () => {
      const first = { type: 'status', phase: 'turn_end', reason: { kind: 'completed' } };
      const final = { type: 'final', sessionId: 'session-fixture', text: 'helper result', reason: { kind: 'completed' } };
      const source = `console.log(${JSON.stringify(JSON.stringify(first))}); setTimeout(() => console.log(${JSON.stringify(JSON.stringify(final))}), 1000);`;
      const plan = { argv: [process.execPath, '-e', source], label: 'dsh-native-helper-fixture' };
      // 宽限要比子进程自然退出宽裕，又远早于最终结果：把 turn_end 误当完成时，进程会在结果之前被结束。
      const options = { terminalEventParser: 'deepseek_run_jsonl' as const, completionGraceMs: 500, timeoutMs: 5000 };
      const completed = await nativeInvokeAgentHeadless(plan, process.cwd(), options);
      assert(completed.completion_observed === true && !completed.kill_attempted
        && extractProviderFinalText(completed.stdout, 'deepseek-harness') === 'helper result', 'retain the delayed final result');
      const controller = new AbortController();
      const cancelled = await nativeInvokeAgentHeadless(plan, process.cwd(), { ...options, signal: controller.signal,
        onObservation: observation => {
          if (observation.type === 'stdout' && observation.chunk?.includes('turn_end')) controller.abort();
        },
      });
      assert(cancelled.interrupted === true && !cancelled.completion_observed, 'cancel still stops the entire active call');
    },
  },
  {
    name: 'P1 exact native resume keeps current sandbox/model and never selects --last',
    run: () => {
      const authority = { write_mode: 'full-access' as const, approval_mode: 'never' as const, max_turns: 1 };
      for (const adapter of ['codex', 'claude', 'deepseek-harness']) {
        const binding = adapter === 'deepseek-harness' ? JSON.stringify({ value: 'pinned-model', provider: 'fixture',
          config_source: path.join(os.tmpdir(), 'dsh-fixture-home/profiles/foreground/cordis.patch.yml') }) : 'pinned-model';
        const plan = defaultHeadlessInvokePlan(adapter, authority, 'continue', binding);
        const resumed = withProviderSession(plan, 'exact-id-42');
        assert(!resumed.argv.includes('--last'), adapter);
        assert(!resumed.argv.includes('--max-turns') && !resumed.argv.includes('--max-budget-usd'), 'no quota');
        assert(resumed.argv.includes('exact-id-42'), 'exact ID');
        if (adapter === 'codex') {
          assert(resumed.argv.includes('resume') && resumed.argv.includes('sandbox_mode="danger-full-access"'), 'codex resume sandbox');
          assert(resumed.argv.includes('pinned-model'), 'model preserved');
        } else assert(resumed.argv.includes(adapter === 'claude' ? '--resume' : '--session-id'), 'native flag');
      }
      let refused = false;
      try { withProviderSession({ argv: ['custom'], label: 'custom', adapterName: 'generic' }, 'exact-id'); }
      catch { refused = true; }
      assert(refused, 'unknown resume is not invented');
    },
  },
  {
    name: 'P1 current permissions are real native flags and changed authority rebuilds',
    run: () => {
      const full = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
      const narrow = { write_mode: 'workspace-write' as const, approval_mode: 'never' as const };
      const codex = withInvocationAuthorization(defaultHeadlessInvokePlan('codex', full, 'p'), { authorization: narrow });
      assert(codex.argv[codex.argv.indexOf('--sandbox') + 1] === 'workspace-write', 'current sandbox');
      const implicit = withInvocationAuthorization({ argv: ['codex', 'exec', '--json'], adapterName: 'codex', label: 'codex exec' }, { authorization: narrow });
      assert(implicit.argv[implicit.argv.indexOf('--sandbox') + 1] === 'workspace-write'
        && implicit.argv.indexOf('--ask-for-approval') < implicit.argv.indexOf('exec'), 'valid implicit defaults compile to current explicit authorization');
      let invalidCodex = false;
      try { withInvocationAuthorization({ argv: [process.execPath, 'script.js'], adapterName: 'codex', label: 'invalid' }, { authorization: full }); }
      catch { invalidCodex = true; }
      assert(invalidCodex, 'vendor authorization is not silently ignored for a non-Codex command');
      const q = withInvocationAuthorization(defaultHeadlessInvokePlan('claude', full, 'p'), { executionRole: 'verifier', readonlyInvocation: true });
      assert(!q.argv.includes('--dangerously-skip-permissions'), 'readonly cannot inherit bypass');
      assert(q.argv.includes('Read,Glob,Grep') && q.argv.includes('--strict-mcp-config'), 'readonly tools, no MCP write route');
      assert(providerSessionRebuildReason('claude', { previousAuthorization: full, authorization: narrow }) === 'provider_session_authorization_changed', 'authority rebuild');
      assert(providerSessionRebuildReason('claude', { previousAuthorization: full, authorization: full, instructionsChanged: true }) === 'provider_session_system_prompt_snapshot', 'Claude snapshot rebuild');
      assert(providerSessionRebuildReason('codex', { previousAuthorization: full, authorization: full }) === undefined, 'ordinary continuation');
      assert(providerSessionRebuildReason('claude', { previousAuthorization: full, authorization: { ...full, allowed_tools: [] } }) === 'provider_session_authorization_changed', 'empty tools narrow from unrestricted');
    },
  },
  {
    name: 'P1 identity envelope persists before observation, survives memory truncation and recovers from same stream',
    run: async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-native-id-'));
      try {
        const output = path.join(root, 'agent-output.log');
        let observed = false;
        const source = `process.stdout.write('{"type":"thread.started","thread_id":"exact-42"}\\n'); setTimeout(() => { process.stdout.write('x'.repeat(70000)+'\\n'); process.stdout.write('{"type":"turn.completed"}\\n'); }, 30);`;
        const result = await invokeAgentHeadless({ argv: [process.execPath, '-e', source], label: 'fixture', adapterName: 'codex' }, root, {
          timeoutMs: 2000,
          outputLogPath: output,
          onObservation: observation => {
            if (observation.type !== 'provider_session') return;
            observed = true;
            assert(readProviderSessionId(path.join(root, 'agent-events.jsonl'), 'codex') === 'exact-42', 'already on disk');
          },
        });
        assert(observed && result.provider_session_id === 'exact-42', 'live ID');
        assert(result.completion_observed === true && !result.stdout.includes('thread.started'), 'memory truncation does not lose persisted ID');
        fs.appendFileSync(path.join(root, 'agent-events.jsonl'), '{"type":"thread.started","thread_id":"other"}\n');
        let conflict = false;
        try { readProviderSessionId(path.join(root, 'agent-events.jsonl'), 'codex'); } catch { conflict = true; }
        assert(conflict, 'conflicting stream is not borrowed');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'P1 coordinator interruption keeps native ID, reports unfinished, and deadline is absolute',
    run: async () => {
      const controller = new AbortController();
      const result = await invokeAgentHeadless({
        argv: [process.execPath, '-e', `process.stdout.write('{"type":"thread.started","thread_id":"interrupt-42"}\\n'); setTimeout(() => process.exit(0), 1000);`],
        label: 'fixture', adapterName: 'codex',
      }, process.cwd(), {
        timeoutMs: 2000,
        signal: controller.signal,
        onObservation: observation => { if (observation.type === 'provider_session') controller.abort(); },
      });
      assert(result.interrupted === true && result.provider_session_id === 'interrupt-42', 'interrupted native facts');
      assert(result.exitCode !== 0 && !result.completion_observed, 'interruption is not completion');
      let spawned = false;
      const expired = await invokeAgentHeadless({ argv: [process.execPath], label: 'never' }, process.cwd(), {
        userDeadlineAt: '2000-01-01T00:00:00Z', onActiveChild: () => { spawned = true; },
      });
      assert(expired.timed_out === true && !spawned, 'expired request never starts');
    },
  },
  {
    name: 'normalizeChildExitCode: null code with signal → 1',
    run: () => {
      assert(normalizeChildExitCode(null, 'SIGTERM') === 1, 'signal exit');
      assert(normalizeChildExitCode(0, null) === 0, 'zero');
      assert(normalizeChildExitCode(2, null) === 2, 'nonzero');
    },
  },
  {
    name: 'createChildSettleWaiter: exit without close resolves after grace with lingering_pipe',
    run: async () => {
      const child = fakeChild();
      const { promise } = createChildSettleWaiter(child, { graceMs: 50 });
      child.emit('exit', 0, null);
      const settled = await promise;
      assert(settled.exitCode === 0, `exitCode ${settled.exitCode}`);
      assert(settled.lingering_pipe === true, 'lingering_pipe');
    },
  },
  {
    name: 'createChildSettleWaiter: close resolves immediately without lingering_pipe',
    run: async () => {
      const child = fakeChild();
      const { promise } = createChildSettleWaiter(child, { graceMs: 5000 });
      child.emit('exit', 0, null);
      child.emit('close', 0, null);
      const settled = await promise;
      assert(settled.exitCode === 0, 'exitCode');
      assert(settled.lingering_pipe === false, 'no lingering');
    },
  },
  {
    name: 'createChildSettleWaiter: error resolves with exit 1 and structured spawn_error',
    run: async () => {
      const child = fakeChild();
      const { promise } = createChildSettleWaiter(child, { graceMs: 50 });
      // plan d7f3a9c4 t4：真实 child spawn error 事件携带 ErrnoException（code/message）——
      // 链路 `child.on(\'error\') → createChildSettleWaiter → ChildSettledResult` 必须保留
      // 结构化 spawn_error（resolvedBinary 短路同构；下游硬失败分类据此判定，不靠 stderr 猜）。
      const err = Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' });
      child.emit('error', err);
      const settled = await promise;
      assert(settled.exitCode === 1, 'exitCode');
      assert(settled.spawn_error?.code === 'ENOENT', `spawn_error.code=${String(settled.spawn_error?.code)}`);
      assert(settled.spawn_error?.message === 'spawn ENOENT', `spawn_error.message=${String(settled.spawn_error?.message)}`);
    },
  },
  {
    name: 'createChildSettleWaiter: armForceSettleAfterKill resolves when no exit/close',
    run: async () => {
      const child = fakeChild();
      const { promise, armForceSettleAfterKill } = createChildSettleWaiter(child, {
        graceMs: 60_000,
        forceSettleAfterKillMs: 50,
      });
      armForceSettleAfterKill();
      const settled = await promise;
      assert(settled.lingering_pipe === true, 'forced lingering');
      assert(settled.exitCode === 1, 'default exit');
    },
  },
  {
    name: 'awaitPromiseWithTimeout: resolves fallback when promise is slow',
    run: async () => {
      const v = await awaitPromiseWithTimeout(
        new Promise<number>((r) => setTimeout(() => r(42), 500)),
        30,
        -1,
      );
      assert(v === -1, `expected fallback, got ${v}`);
    },
  },
  {
    name: 'awaitPromiseWithTimeout: returns promise result when fast',
    run: async () => {
      const v = await awaitPromiseWithTimeout(Promise.resolve(7), 500, -1);
      assert(v === 7, `expected 7, got ${v}`);
    },
  },
  {
    name: 'integration: detached inherit grandchild — exit+grace resolves without hanging',
    run: async () => {
      if (process.platform === 'win32') {
        // Same semantics on Windows; run with short grace.
      }
      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-settle-test-'));
      const heartbeatPath = path.join(workDir, 'heartbeat.txt');
      const pidPath = path.join(workDir, 'heartbeat.pid');
      const parentScript = `
        const { spawn } = require('child_process');
        const fs = require('fs');
        const hb = process.argv[1];
        const pidFile = process.argv[2];
        const grand = spawn(process.execPath, ['-e', \`
          const fs = require('fs');
          const p = process.argv[1];
          const pf = process.argv[2];
          try { fs.writeFileSync(pf, String(process.pid)); } catch {}
          setInterval(() => { try { fs.writeFileSync(p, String(Date.now())); } catch {} }, 20);
          setTimeout(() => {
            try { fs.unlinkSync(p); } catch {}
            try { fs.unlinkSync(pf); } catch {}
            process.exit(0);
          }, 5000);
        \`, hb, pidFile], { stdio: 'inherit', detached: true, windowsHide: true });
        grand.unref();
        setTimeout(() => process.exit(0), 30);
      `;
      const child = spawn(process.execPath, ['-e', parentScript, heartbeatPath, pidPath], {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
      try {
        const { promise } = createChildSettleWaiter(child, { graceMs: 200 });
        const start = Date.now();
        const settled = await promise;
        const elapsed = Date.now() - start;
        assert(elapsed < 5000, `should not hang: ${elapsed}ms`);
        assert(settled.lingering_pipe === true, 'pipe held by detached grandchild');
        assert(settled.exitCode === 0, 'parent exit 0');
        await new Promise((r) => setTimeout(r, 100));
        assert(fs.existsSync(heartbeatPath), 'grandchild alive during grace');
      } finally {
        let grandPid = 0;
        try {
          if (fs.existsSync(pidPath)) {
            grandPid = Number.parseInt(fs.readFileSync(pidPath, 'utf-8').trim(), 10);
            if (grandPid > 0) {
              await killProcessTree(grandPid);
              for (let i = 0; i < 25; i++) {
                try {
                  process.kill(grandPid, 0);
                } catch {
                  grandPid = 0;
                  break;
                }
                await new Promise((r) => setTimeout(r, 20));
              }
            }
          }
        } catch {
          /* best-effort */
        }
        if (child.pid) {
          try {
            process.kill(child.pid, 'SIGKILL');
          } catch {
            /* already dead */
          }
        }
        try {
          fs.rmSync(workDir, { recursive: true, force: true });
        } catch {
          /* best-effort */
        }
      }
    },
  },
  // ==========================================================================
  // P0-4（plan d9b4f7e2 rev5/rev6）：bounded Windows tree-kill
  // ==========================================================================
  {
    name: 'P0-4 bounded kill: taskkill 永不退出 stub → 按时返回 kill_process_tree_timeout 且 helper 被结束/释放',
    run: async () => {
      const calls = { killed: 0, destroyed: 0, unref: 0, listenersRemoved: 0 };
      // 永不调用 callback 的 fake helper——模拟卡死的 taskkill。
      const fakeHelper = Object.assign(new EventEmitter(), {
        kill: () => {
          calls.killed++;
          return true;
        },
        unref: () => {
          calls.unref++;
        },
        stdout: { destroy: () => calls.destroyed++ },
        stderr: { destroy: () => calls.destroyed++ },
        stdin: { destroy: () => calls.destroyed++ },
      });
      const origRemove = fakeHelper.removeAllListeners.bind(fakeHelper);
      (fakeHelper as unknown as { removeAllListeners: () => unknown }).removeAllListeners = () => {
        calls.listenersRemoved++;
        return origRemove();
      };
      const stubExecFile = ((..._args: unknown[]) =>
        fakeHelper) as unknown as typeof import('child_process').execFile;
      const t0 = Date.now();
      const r = await killProcessTree(123456, {
        execFileImpl: stubExecFile,
        waitMs: 120,
        forceWin32: true,
      });
      const elapsed = Date.now() - t0;
      assert(r.kill_error === 'kill_process_tree_timeout', `expect timeout marker got ${r.kill_error}`);
      assert(r.kill_attempted === true, 'kill_attempted');
      assert(elapsed < 5_000, `bounded：须在 waitMs 量级返回（实际 ${elapsed}ms）`);
      assert(calls.killed >= 1, '超时后必须主动结束 helper（存活 helper 持有 handle 阻止 Node 退出）');
      assert(calls.destroyed >= 3, '超时后必须销毁 helper stdio');
      assert(calls.listenersRemoved >= 1, '超时后必须移除监听');
    },
  },
  {
    // 第四轮复审（codex P2）：probe 超时行为测试——卡死的 --version 须走 bounded
    // tree-kill（win32 shell 壳杀不到孙进程）+ 销毁 stdio/监听，且按时返回 unknown。
    name: 'P0-4 probeAdapterVersion: 卡死的 --version → 按时 unknown + bounded tree-kill + handle 释放',
    run: async () => {
      const calls = { killTree: 0, destroyed: 0, listenersRemoved: 0, unref: 0 };
      const fakeChild = Object.assign(new EventEmitter(), {
        pid: 424242,
        kill: () => true,
        unref: () => {
          calls.unref++;
        },
        stdout: Object.assign(new EventEmitter(), { destroy: () => calls.destroyed++ }),
        stderr: Object.assign(new EventEmitter(), { destroy: () => calls.destroyed++ }),
      });
      const origRemove = fakeChild.removeAllListeners.bind(fakeChild);
      (fakeChild as unknown as { removeAllListeners: () => unknown }).removeAllListeners = () => {
        calls.listenersRemoved++;
        return origRemove();
      };
      const stubSpawn = ((..._args: unknown[]) => fakeChild) as unknown as typeof spawn;
      const t0 = Date.now();
      const v = await probeAdapterVersion('stuck-cli-unit-test', 120, {
        spawnImpl: stubSpawn,
        killTreeImpl: async (pid: number) => {
          calls.killTree++;
          assert(pid === 424242, 'killTree 须收到 probe 子进程 pid');
          return { kill_attempted: true, kill_exit_code: 0, kill_error: null };
        },
        noCache: true,
      });
      assert(v === 'unknown', `expect unknown got ${v}`);
      assert(Date.now() - t0 < 5_000, 'bounded：须在 timeout 量级返回');
      assert(calls.killTree === 1, '超时须走 bounded tree-kill（非 child.kill 壳杀）');
      assert(calls.destroyed >= 2, '超时须销毁 stdout/stderr');
      assert(calls.listenersRemoved >= 1, '超时须移除监听');
    },
  },
  {
    name: 'P0-4 probeAdapterVersion: 正常输出 → 取首行并缓存语义（noCache 隔离验证）',
    run: async () => {
      const mkChild = (): ChildProcess => {
        const c = Object.assign(new EventEmitter(), {
          pid: 1,
          kill: () => true,
          unref: () => undefined,
          stdout: new EventEmitter(),
          stderr: new EventEmitter(),
        }) as unknown as ChildProcess;
        setTimeout(() => {
          (c.stdout as unknown as EventEmitter).emit('data', 'chrys 9.9.9\nextra');
          (c as unknown as EventEmitter).emit('close', 0);
        }, 10);
        return c;
      };
      const stubSpawn = ((..._args: unknown[]) => mkChild()) as unknown as typeof spawn;
      const v = await probeAdapterVersion('ok-cli-unit-test', 3_000, {
        spawnImpl: stubSpawn,
        noCache: true,
      });
      assert(v === 'chrys 9.9.9', `expect first line got ${v}`);
    },
  },
  {
    name: 'P0-4 bounded kill: helper 正常退出 → 回传其 exit code、不触发 timeout 标记',
    run: async () => {
      const fakeHelper = Object.assign(new EventEmitter(), {
        kill: () => true,
        unref: () => undefined,
        stdout: { destroy: () => undefined },
        stderr: { destroy: () => undefined },
        stdin: { destroy: () => undefined },
      });
      const stubExecFile = ((...args: unknown[]) => {
        const cb = args[args.length - 1] as (e: Error | null, so: string, se: string) => void;
        setTimeout(() => cb(null, 'SUCCESS', ''), 10);
        return fakeHelper;
      }) as unknown as typeof import('child_process').execFile;
      const r = await killProcessTree(123456, {
        execFileImpl: stubExecFile,
        waitMs: 5_000,
        forceWin32: true,
      });
      assert(r.kill_exit_code === 0, `expect 0 got ${r.kill_exit_code}`);
      assert(r.kill_error === null, `expect no error got ${r.kill_error}`);
    },
  },
];

export function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}
