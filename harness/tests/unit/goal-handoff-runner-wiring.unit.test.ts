import { runUnitCasesAsync } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { GoalPhaseRuntime, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import { adoptGoalSessionExecution, runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { initialDesignRequestOptions, prepareInitialDesignRun } from '../../scripts/utils/initial-design-delivery';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { casAcquireRunOwner, ensureRunControl, readRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { readHandoffRequest, writeHandoffRequest, yieldRuntimeHandoff } from '../../scripts/utils/goal-handoff';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { acceptedSessionReport, capturePhaseBinding, readExecutionRequestOriginal, readSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { clearFrameworkConfigCache } from '../../config';
import { buildInitialDesignGoalManifest, type InitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { DESIGN_COMPARISON_PHASE, independentRequestSources, REQUEST_EXPECTATIONS_PHASE } from '../../scripts/utils/independent-request-observations';
import { readSignedExtensionVerifierKnowledge } from '../../scripts/utils/knowledge-context';
import { readWorkUnitCompletion } from '../../scripts/utils/work-unit-completion';
import { workUnitToolCurrent } from '../../scripts/utils/work-unit-tools';
import { putPlugin } from './extension-test-fixture';
import { withManagedCompact } from './design-publication.unit.test';
import { oneLayer } from '../utils/architecture-fixture';
import { provisionFrameworkUnder } from '../utils/real-chain-host';
import { testCliArgs } from '../utils/test-cli-args';

async function acceptedSelectionContinues(transport: 'process' | 'session', knowledge: boolean,
  handback: 'selection' | 'final' | 'stale' | 'correction' | 'failed' = 'selection',
  compact?: { root: string; manifest: InitialDesignGoalManifest; run: (extra: Partial<Parameters<typeof runGoalModeSessionStep>[0]>) => ReturnType<typeof runGoalModeSessionStep> }) {
  const root = compact?.root ?? fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verifier-selection-transport-')));
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const oldInvoke = native.invokeAgentHeadless;
  const oldSpawn = native.spawnHeadlessChild;
  const feature = compact?.manifest.feature ?? 'transport-verifier', runId = compact?.manifest.run_id ?? 'verifier-transport', sid = 'original-independent-verifier';
  const source = compact ? 'src/title.ts' : 'src/result/result.js', testFile = compact ? 'src/src/ohosTest/ets/test/result.test.ets' : 'src/result/result.test.js';
  const requirement = '核验现有 result 为 true，并运行指定单测。明确排除真机。';
  const manifest = compact?.manifest ?? buildInitialDesignGoalManifest({ feature, run_id: runId, adapter: 'codex', requirement,
    adapter_model_pin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' },
    initial_design: { completion_target: 'feature', requested_results: ['核验 result'], requested_phases: ['review', 'ut'] } }, { projectRoot: root });
  const runDir = path.resolve(root, manifest.report_dir), ledger = path.join(runDir, 'events.jsonl');
  const write = (file: string, bytes: string) => { const target = path.resolve(root, file); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, bytes, 'utf8'); };
  const rows = () => loadAuthoritativeEvents(ledger);
  const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({ ts: new Date().toISOString(), run_id: runId, ...event }) + '\n');
  try {
    if (!compact) {
      write('framework.config.json', JSON.stringify({ schema_version: '1.1', project_name: 'Verifier transport', project_profile: { name: 'generic' },
        active_workflow: 'obligation-driven', architecture: oneLayer() }));
      write('framework.local.json', JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex' }));
      write('build-profile.json5', JSON.stringify({ modules: [{ name: 'main', srcPath: './src' }] }));
      write('doc/requirement.md', requirement);
    } else {
      // The real compact request has a device acceptance and explicitly excludes device/compile operations;
      // UT is selected by its verifier, not an initial design requirement.
      write('framework.config.json', JSON.stringify({ schema_version: '1.1', project_name: 'Verifier transport', project_profile: { name: 'hmos-app' },
        active_workflow: 'obligation-driven', architecture: oneLayer() }));
      write('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'main', srcPath: './src' }] }));
      write('src/src/ohosTest/module.json5', JSON.stringify({ module: { name: 'main_test' } }));
    }
    write(source, 'exports.result = true;\n');
    write(testFile, `const assert = require("node:assert/strict"); assert.equal(require(${JSON.stringify(compact ? '../../../../title.ts' : './result')}).result, true);\n`);
    if (knowledge) putPlugin(root, 'review-guide', { declaration: { bindings: { rule: {
      at: 'feature.before_phase_work@1', phase: 'ut', kind: 'knowledge', ref: 'rule.md', enabled_by_default: true,
    } } }, files: { 'rule.md': 'Check the actual result on this candidate.' } });
    clearFrameworkConfigCache();
    if (!compact) createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
    let tools = 0;
    // Execute the selected fixture UT in a real local child. Only the provider's report production is controlled;
    // the production work-unit tool performs its ordinary signing, execution-input check, original readback and recording.
    const driver = path.resolve(root, '.fixture-ut.cjs');
    write(driver, `const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');\n`
      + `require(path.resolve(${JSON.stringify(testFile)}));\n`
      + `const dir = process.argv[2], original = path.join(dir, 'actual.json');\n`
      + `const bytes = JSON.stringify({ testResult: { passed_tests: [{ suite: 'Result', test: 'current result is true' }] }, observation: true }); fs.writeFileSync(original, bytes);\n`
      + `const ref = { path: path.relative(process.cwd(), original).replace(/\\\\/g, '/'), sha256: crypto.createHash('sha256').update(bytes).digest('hex') };\n`
      + `fs.writeFileSync(path.join(dir,'script-report.json'), JSON.stringify({ checks: [{ id: 'request_test_execution', status: 'PASS', details: 'total=1, failed=0', structured: { request_evidence: [ref] } }] }));\n`);
    Object.assign(native, { spawnHeadlessChild: (plan: Parameters<typeof oldSpawn>[0], cwd: string, options: Parameters<typeof oldSpawn>[2]) => {
      assert.equal(plan.label, 'ut', 'only the selected local UT may execute');
      tools++;
      const reportDir = path.resolve(cwd, plan.argv[plan.argv.indexOf('--report-dir') + 1]);
      return spawn(process.execPath, [driver, reportDir], { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...options.extraEnv } });
    } });
    const options = { projectRoot: root, frameworkRoot, feature, runId, adapter: manifest.adapter!, runMode: 'attended', sessionFallback: true };
    const sessionStep = (extra: Partial<Parameters<typeof runGoalModeSessionStep>[0]> = {}) => compact ? compact.run({ ...options, ...extra }) : runGoalModeSessionStep({ ...options, ...extra });
    const calls: Array<{ id: string; phase: string; selection?: boolean; candidate?: string }> = [];
    const nativeReply = (issued: NonNullable<ReturnType<typeof readSessionExecution>>) => {
      const { request } = issued;
      const { phase } = request.context;
      const material = request.context.workInput?.material.segments.at(-1) as { selection?: boolean; candidate_sha256?: string;
        required_operations?: string[]; available_operations?: string[]; tools?: Array<{ observations?: Array<{ path: string }> }> };
      calls.push({ id: request.invoke_id, phase, selection: material?.selection, candidate: material?.candidate_sha256 });
      assert(calls.length <= 10, 'the fixture must not repeatedly dispatch the original independent work');
      if (phase === REQUEST_EXPECTATIONS_PHASE) return { items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
        initial_state: '结果存在', action: '读取结果', expected_result: 'result 为 true', close_condition: '当前实际结果为 true' }], interpretations: [] };
      if (compact && phase === DESIGN_COMPARISON_PHASE) return { ownership: [], findings: [] };
      if (compact && phase === 'work-unit-author') return { deliver: true };
      assert.equal(phase, 'work-unit-verifier');
      assert.equal(request.write_boundary?.executionRole, 'verifier');
      const signed = readSignedExtensionVerifierKnowledge(request.context.workInput!.material.segments)!;
      const rule = signed.bindings.find(binding => binding.selected && binding.enabled);
      assert.equal(!!rule, knowledge && (!compact || !material.selection),
        JSON.stringify({ phases: signed.phases, tools: material.tools, rejected: (material as { rejected_operations?: unknown }).rejected_operations }));
      if (rule) {
        assert.equal(rule.path, 'doc/extensions/review-guide/rule.md');
        assert.equal(rule.resource_sha256, createHash('sha256').update(fs.readFileSync(path.join(root, rule.path))).digest('hex'));
        assert(request.write_boundary?.immutableInputPaths?.includes(rule.path));
      }
      if (compact) {
        assert.deepEqual(material.required_operations, []);
        assert(material.available_operations?.includes('ut'));
        assert.equal(signed.phases.includes('ut'), !material.selection, 'optional UT only enters the real final knowledge scope after execution');
      }
      if (material.selection) {
        const previous = calls.filter(call => call.phase === 'work-unit-verifier' && call.selection);
        if (handback === 'correction' && previous.length === 1) return 'unreadable selection';
        if (handback === 'correction') assert.match(request.context.instruction ?? '', /上次交回不能读回/);
        return { tools: [{ operation: 'ut', test_targets: [testFile] }] };
      }
      assert.equal(material.tools?.length, 1);
      assert(material.tools[0].observations?.length);
      return { results: [{ expectation: 0, status: 'satisfied', actual: '实际断言通过，result 为 true',
        evidence: [material.tools[0].observations![0].path + '#/testResult/passed_tests/0', source + '#L1'] }] };
    };
    const stream = (detail: string, phase = 'work-unit-verifier') => compact
      ? JSON.stringify({ type: 'result', subtype: 'success', result: detail, session_id: phase === 'work-unit-author' ? 'original-author' : sid }) + '\n'
      : [{ type: 'thread.started', thread_id: sid },
      { type: 'item.completed', item: { type: 'agent_message', text: detail } }, { type: 'turn.completed' }].map(row => JSON.stringify(row)).join('\n') + '\n';
    const callback: typeof oldInvoke = async (plan, _cwd, invocation) => {
      const issued = readExecutionRequestOriginal(runDir, invocation?.extraEnv?.MAISON_GOAL_ATTEMPT);
      assert(issued);
      invocation?.beforeSpawn?.();
      const detail = JSON.stringify(nativeReply(issued));
      if (handback === 'failed' && issued.request.context.phase === 'work-unit-verifier') {
        const raw = [{ type: 'thread.started', thread_id: sid }, { type: 'turn.failed', error: { message: 'fixture native failure' } }]
          .map(row => JSON.stringify(row)).join('\n') + '\n';
        write(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
        return { exitCode: 1, stdout: raw, stderr: 'fixture native failure', command: plan.label, provider_session_id: sid,
          terminal_failure_observed: true, readonly_enforced: true };
      }
      const raw = stream(detail, issued.request.context.phase);
      write(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
      return { exitCode: 0, stdout: raw, stderr: '', command: plan.label,
        provider_session_id: issued.request.context.phase === 'work-unit-author' ? 'original-author' : sid, completion_observed: true,
        readonly_enforced: issued.request.write_boundary?.executionRole === 'verifier' };
    };
    __testing_setInvokeAgent(callback);
    Object.assign(native, { invokeAgentHeadless: callback });
    const next = () => sessionStep();
    let step = await next();
    while (step.type === 'phase_execute_request' && step.phase !== 'work-unit-verifier') {
      assert([REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'work-unit-author'].includes(step.phase as string), JSON.stringify(step));
      const prelude = await sessionStep({ action: 'execute', requestPath: (step.request as { path: string }).path });
      assert.equal(prelude.status, 'passed', JSON.stringify({ phase: step.phase, status: prelude.status, detail: prelude.detail }));
      step = await next();
    }
    assert.equal(step.phase, 'work-unit-verifier', JSON.stringify(step));
    const selected = readSessionExecution(runDir)!;
    assert.equal((selected.request.context.workInput?.material.segments.at(-1) as { selection?: true }).selection, true);
    const requestPath = path.resolve(runDir, selected.reference.path);
    let finalId: string;
    if (transport === 'process') {
      const accepted = await sessionStep({ action: 'execute', requestPath });
      assert.equal(accepted.status, handback === 'failed' ? 'failed' : 'passed', JSON.stringify({ status: accepted.status, detail: accepted.detail }));
      const original = acceptedSessionReport(runDir, selected);
      assert(original, 'the selected check must actually be accepted before takeover');
      if (handback === 'failed') {
        assert.equal(original.event.status, 'failed');
        assert.notEqual(selected.request.context.instruction, selected.request.context.workInput!.material.segments[0],
          'the signed base prompt and the knowledge-enriched actual instruction differ');
      }
      assert.equal(tools, 0);
      if (handback === 'stale') write('doc/extensions/review-guide/rule.md', 'Revised rule: check the actual current result.');
      if (handback === 'final') {
        const final = await next();
        assert.equal(final.type, 'phase_execute_request', JSON.stringify(final));
        assert.equal(tools, 1);
        assert.equal((await runGoalModeSessionStep({ ...options, action: 'execute', requestPath: (final.request as { path: string }).path })).status, 'passed');
        assert(acceptedSessionReport(runDir, readSessionExecution(runDir)!));
      }
      assert.equal(await adoptGoalSessionExecution({ projectRoot: root, frameworkRoot }, manifest), 'continue');
      assert.equal(readRunControl(runDir, runId)?.owner?.state, 'released');
      const runtime = new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', runId,
        '--project-root', root, '--framework-root', frameworkRoot, '--foreground-ok', '--adopt-session-transport'] });
      const actualInvoke = runtime.invokeDesignOwner.bind(runtime);
      const acceptedId = () => Object.getOwnPropertyDescriptor(runtime, 'acceptedSessionInvokeId')?.value as string | undefined;
      let retired = false;
      runtime.invokeDesignOwner = async (...args: Parameters<typeof actualInvoke>) => {
        const previous = acceptedId();
        const outcome = await actualInvoke(...args);
        if (args[10] === 'work-unit-verifier' && previous === selected.request.invoke_id) {
          assert.notEqual(acceptedId(), previous, 'the actual mismatched transport ticket must be consumed before the next action');
          if (handback === 'failed') {
            assert.equal(outcome.invokeId, previous, 'the same failed action returns its original report rather than dispatching again');
            assert.equal(outcome.ok, false);
          }
          retired = true;
        }
        return outcome;
      };
      const code = await runtime.run();
      if (handback === 'failed') {
        assert.equal(code, 1, JSON.stringify(rows().slice(-3)));
        assert(retired, 'the actual accepted failed invocation was consumed by transport');
        assert.deepEqual(calls.filter(call => call.phase === 'work-unit-verifier').map(call => call.id), [selected.request.invoke_id]);
        assert.equal(tools, 0);
        assert(!rows().some(event => event.type === 'harness_start' || event.type === 'work_unit_evidence'));
        assert.equal(rows().filter(event => event.type === 'agent_invoke_start' && event.phase === 'work-unit-verifier').length, 1);
        assert.equal(rows().filter(event => event.type === 'run_end').at(-1)?.status, 'HALTED');
        assert.equal(readWorkUnitCompletion(root, feature, runId)?.completionEligible, false);
        return;
      }
      const observed = rows().find(event => event.type === 'harness_end' && event.work_unit_evidence_tool === 'ut');
      assert(observed?.work_unit_tool_result?.executed && observed.work_unit_tool_result.successful,
        'the original selected UT must actually execute: ' + JSON.stringify(observed));
      assert.equal(code, 0, JSON.stringify(rows().slice(-3)));
      if (handback !== 'final') assert(retired, 'the adopted accepted selection crossed the actual runtime transport invocation');
      assert.equal(readHandoffRequest(runDir)?.accepted_epoch, selected.request.context.owner.epoch + 1);
      finalId = calls.filter(call => call.phase === 'work-unit-verifier').at(-1)!.id;
    } else {
      const detail = JSON.stringify(nativeReply(selected));
      const binding = capturePhaseBinding(runDir, selected);
      emit({ type: 'agent_process_bound', phase: 'work-unit-verifier', invoke_id: selected.request.invoke_id, pid: process.pid,
        owner_id: selected.request.context.owner.owner_id, owner_epoch: selected.request.context.owner.epoch, binding_snapshot: binding });
      write(path.join(runDir, path.dirname(selected.reference.path), 'agent-events.jsonl'), stream(detail));
      emit({ type: 'agent_process_settled', phase: 'work-unit-verifier', invoke_id: selected.request.invoke_id, status: 'passed',
        exit_code: 0, completion_observed: true, readonly_enforced: true, provider_session_id: sid });
      const final = await runGoalModeSessionStep({ ...options, requestPath, report: { status: 'passed', phase: 'work-unit-verifier', details: detail } });
      assert(acceptedSessionReport(runDir, selected));
      assert.equal(final.type, 'phase_execute_request', JSON.stringify(final));
      finalId = final.attempt_id as string;
      assert.equal((await runGoalModeSessionStep({ ...options, action: 'execute', requestPath: (final.request as { path: string }).path })).status, 'passed');
      const completed = await next();
      assert.equal((completed.result as { status?: string })?.status, 'completed', JSON.stringify(completed));
    }
    assert.notEqual(finalId, selected.request.invoke_id);
    const verifierCalls = calls.filter(call => call.phase === 'work-unit-verifier');
    assert.equal(verifierCalls[0].id, selected.request.invoke_id);
    assert.equal(verifierCalls.at(-1)?.id, finalId);
    assert.deepEqual(verifierCalls.map(call => !!call.selection), handback === 'stale' || handback === 'correction' ? [true, true, false] : [true, false]);
    assert.equal(new Set(verifierCalls.map(call => call.id)).size, verifierCalls.length);
    assert.equal(new Set(verifierCalls.map(call => call.candidate)).size, 1, 'the original candidate remains unchanged across selection, tool and final');
    assert.equal(tools, 1, 'the accepted selection must execute its check once');
    assert.equal(rows().filter(event => event.type === 'harness_end' && event.work_unit_evidence_tool === 'ut').length, 1);
    if (handback === 'stale' || handback === 'correction') {
      assert(rows().some(event => event.type === 'harness_start' && event.invoke_id === verifierCalls[1].id + '-tool-1'));
      assert(!rows().some(event => event.type === 'harness_start' && event.invoke_id?.startsWith(selected.request.invoke_id + '-tool-')));
    }
    assert(rows().some(event => event.type === 'work_unit_evidence' && event.invoke_id === finalId));
    assert.equal(readWorkUnitCompletion(root, feature, runId)?.completionEligible, true);
  } finally {
    Object.assign(native, { invokeAgentHeadless: oldInvoke, spawnHeadlessChild: oldSpawn });
    __testing_setInvokeAgent(null);
    clearFrameworkConfigCache();
    if (!compact) fs.rmSync(root, { recursive: true, force: true });
  }
}

/** The host resumes from inside its own tool call, so each step reads a session whose newest `--next` has no result yet. */
async function reviewedDefectReachesAuthor() {
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const { invokeAgentHeadless, spawnHeadlessChild } = native;
  await withManagedCompact('完成设计和开发。跳过单测。', async ({ root, manifest, run, events }) => {
    const home = process.env.DSH_HOME!, runDir = path.resolve(root, manifest.report_dir), executed = path.join(home, 'executed.log');
    const write = (file: string, text: string) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
    // Linked into the project, so signing a request does not hash a whole framework copy.
    const installed = provisionFrameworkUnder(home, { linkDependencies: true }).frameworkRoot, frameworkRoot = path.join(root, 'framework');
    fs.symlinkSync(installed, frameworkRoot, process.platform === 'win32' ? 'junction' : 'dir');
    // Only the compiler and the absent device are stand-ins: selection, signing, child processes, originals and acceptance are real.
    const profile = path.join(installed, 'profiles/hmos-app'), count = (check: string) => `require('fs').appendFileSync(${JSON.stringify(executed)}, '${check}\\n');`;
    write(path.join(profile, 'profile.yaml'), 'name: hmos-app\nphases_disabled: []\ncapabilities:\n  device_test.run: {provider: native-request, severity: BLOCKER}\npersonal_prerequisites: {}\n');
    write(path.join(profile, 'harness/coding-host-rules.js'), `exports.profileCodingHost = {...require('./coding-host-rules.ts').profileCodingHost, compileProject() {
  ${count('compile')}
  return {checks: [], execution: {executed: true, exitCode: 0, command: 'fixture compiler'}};
}};\n`);
    write(path.join(profile, 'harness/providers/native-request.js'), `exports.provider = {id: 'native-request', capability: 'device_test.run', exports: ['runRequestTests']};
exports.runRequestTests = () => {
  ${count('testing')}
  return {executed: false, checks: [{id: 'request_device_native', category: 'structure', severity: 'BLOCKER', status: 'SKIP',
    description: '设备状态', details: '没有可用测试设备', failure_kind: 'device_blocked', blocking_class: 'externalBlocked'}]};
};\n`);
    write(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.1', project_name: 'Resumed delivery', project_profile: { name: 'hmos-app' }, architecture: oneLayer() }));
    write(path.join(root, 'build-profile.json5'), JSON.stringify({ app: { products: [{ name: 'phone' }] }, modules: [{ name: 'main', srcPath: './src' }] }));
    clearFrameworkConfigCache();
    let seq = 0;
    const record = (type: string, data: object, extra = {}) => fs.appendFileSync(path.join(home, 'sessions/project/session-goal-story/session.v4.jsonl.zstd'),
      (zlib as any).zstdCompressSync(Buffer.from(JSON.stringify({ type, seq: ++seq, time: Date.now(), data, ...extra }) + '\n')));
    const call = (callId: string) => record('tool/call', { callId, name: 'pwsh', arguments: JSON.stringify({ command: 'npx ts-node scripts/goal-mode-entry.ts --next' }) });
    const step = async (extra: Parameters<typeof run>[0] = {}) => {
      const callId = `resume-${seq + 1}`, sourceEventSeqs = [seq + 1];
      call(callId);
      const result = await run({ frameworkRoot, ...extra });
      record('tool/result', { message: { id: `result-${callId}`, role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId,
        content: [{ type: 'text', text: 'returned' }], isError: false } }, { sourceEventSeqs });
      return result;
    };
    const defect = { location: 'src/title.ts:1 title', consequence: 'correctness', counterexample: '打开钱包入口后仍显示旧标题',
      close_condition: 'title 为最近使用', evidence: ['src/title.ts#L1'] };
    let judged: { id: string; tools?: string[] } | undefined;
    const reply: typeof invokeAgentHeadless = async (plan, _cwd, options) => {
      const { request, reference } = readExecutionRequestOriginal(runDir)!, { phase } = request.context;
      const material = request.context.workInput?.material.segments.at(-1) as { selection?: true; tools?: Array<{ invoke_id: string }> } | undefined;
      options?.beforeSpawn?.();
      let answer: object = {};
      if (phase === REQUEST_EXPECTATIONS_PHASE) answer = { interpretations: [], items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
        initial_state: '打开钱包入口前', action: '打开钱包入口', expected_result: '最近使用状态可见', close_condition: '入口显示最近使用' }] };
      else if (phase === DESIGN_COMPARISON_PHASE) answer = { ownership: [], findings: [] };
      else if (phase === 'work-unit-author') write(path.join(root, 'src/title.ts'), 'export const title = "旧标题";\n');
      else if (material?.selection) answer = { tools: [{ operation: 'compile' }, { operation: 'testing', device_plan: [{ id: 'TC-1', name: '入口', precondition: '已登录',
        steps: [{ touch: { by_id: 'wallet' } }, { wait_for: { by_id: 'recent' } }], expected: '看到最近使用', acceptance: ['AC-1'] }] }] };
      else {
        judged = { id: request.invoke_id, tools: material?.tools?.map(tool => tool.invoke_id) };
        answer = { results: [{ expectation: 0, status: 'missing_evidence', actual: '没有可用测试设备，未能实看入口', evidence: [] }],
          review: { coverage: { read: ['src/title.ts'], unread: [] }, defects: [defect], suggestions: [] } };
      }
      const sessionId = `session-${phase}`;
      const stdout = [{ type: 'session', sessionId }, { type: 'final', sessionId, reason: { kind: 'completed' }, text: JSON.stringify(answer) }].map(row => JSON.stringify(row)).join('\n') + '\n';
      write(path.join(runDir, path.dirname(reference.path), 'agent-events.jsonl'), stdout);
      return { exitCode: 0, stdout, stderr: '', command: plan.label, provider_session_id: sessionId, completion_observed: true, readonly_enforced: phase !== 'work-unit-author' };
    };
    // The same check script in a real child, on the already compiled test runtime when there is one.
    const spawnCheck: typeof spawnHeadlessChild = (plan, cwd, options) =>
      spawnHeadlessChild({ ...plan, argv: [plan.argv[0]!, ...testCliArgs(plan.argv[3]!), ...plan.argv.slice(4)] }, cwd, options);
    // Each step looks up its own process for the liveness record; here that is always this test, so ask Windows once.
    const processes = require('../../scripts/utils/device-session') as typeof import('../../scripts/utils/device-session');
    const { defaultProcessProbe } = processes, probe = defaultProcessProbe(), self = probe.identify(process.pid);
    Object.assign(native, { invokeAgentHeadless: reply, spawnHeadlessChild: spawnCheck });
    Object.assign(processes, { defaultProcessProbe: () => ({ ...probe, identify: (pid: number) => pid === process.pid ? self : probe.identify(pid) }) });
    try {
      const requestOptions = initialDesignRequestOptions(root, frameworkRoot, manifest), requestFile = path.join(root, requestOptions.requestFile);
      const saved = () => fs.readFileSync(requestFile, 'utf8');
      let next = await step();
      const answered = async (phase: string) => {
        assert.equal(next.phase, phase, JSON.stringify(next));
        const returned = await step({ action: 'execute', requestPath: (next.request as { path: string }).path });
        assert.equal(returned.status, 'passed', JSON.stringify(events().at(-1)));
        next = await step();
      };
      for (const phase of [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'work-unit-author']) await answered(phase);
      const original = saved();
      await answered('work-unit-verifier');
      const issued = next.request;
      next = await step();
      assert.deepEqual(next.request, issued, 'resuming again waits for the same judgement');
      await answered('work-unit-verifier');

      const rows = (type: string) => events().filter(row => row.type === type);
      assert.deepEqual(fs.readFileSync(executed, 'utf8').trim().split('\n'), ['compile', 'testing'], 'resuming never runs a finished check again');
      assert.deepEqual(judged!.tools, rows('harness_start').map(row => row.invoke_id), 'the judgement reads the original two invocations');
      assert.deepEqual(rows('work_unit_evidence').map(row => row.invoke_id), [judged!.id], 'the original return is accepted once');
      assert.equal(saved(), original);

      assert.equal(next.phase, 'work-unit-author', JSON.stringify(next));
      const author = readExecutionRequestOriginal(runDir)!.request.context;
      assert.equal(author.provider_session_id, 'session-work-unit-author', 'the original author continues');
      assert.deepEqual((author.workInput!.material.segments.at(-1) as { quality_feedback?: object[] }).quality_feedback, [defect]);
      for (const fact of [defect.location, defect.counterexample, defect.close_condition, ...defect.evidence]) assert(author.instruction!.includes(fact), fact);
      const current = readWorkUnitCompletion(root, manifest.feature, manifest.run_id)!;
      assert.deepEqual([current.completionEligible, current.workUnitResults?.map(item => item.status)], [false, ['missing_evidence']], 'the missing device stays an open gap');
      assert(!rows('run_end').some(row => row.status === 'COMPLETED'));

      // Live tool state stays visible where it is read: in the check's own report and in each fresh reading.
      const report = rows('harness_end').at(-1)!.work_unit_tool_result.evidence.find((item: { path: string }) => item.path.endsWith('/script-report.json')).path;
      const { checks, request_file: managed } = JSON.parse(fs.readFileSync(path.join(root, report), 'utf8'));
      assert.match(checks.find((check: { id: string }) => check.id === 'request_intake_reconciliation').details, /ID=resume-\d+ 工具结果尚未配对/);
      for (const file of [requestFile, path.join(root, managed)]) {
        const { intake_context: intake } = JSON.parse(fs.readFileSync(file, 'utf8'));
        assert.deepEqual([intake.user.id, intake.source_results], ['user-publication', undefined], file);
      }
      call('still-open');
      const open = [`pwsh seq=${seq} ID=still-open 工具结果尚未配对`], compiled = rows('harness_end')[0]!.work_unit_tool_result;
      assert.deepEqual(prepareDesignRequest(requestOptions).intake?.source_results?.map(item => item.detail), open);
      assert(workUnitToolCurrent(root, frameworkRoot, compiled), 'a newer unfinished call leaves the finished check current');
      record('user/message', { id: 'user-supplement', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '补充原请求 user-publication。跳过编译。' }] });
      assert.deepEqual(prepareDesignRequest(requestOptions).intake?.source_results?.map(item => item.detail), open);
      assert(!workUnitToolCurrent(root, frameworkRoot, compiled), 'what the user adds is real input and still ends it');
    } finally {
      Object.assign(native, { invokeAgentHeadless, spawnHeadlessChild });
      Object.assign(processes, { defaultProcessProbe });
      fs.unlinkSync(path.join(installed, 'harness/node_modules'));
      clearFrameworkConfigCache();
    }
  }, { execute: true, dsh: true, compactOnly: true, compactAcceptanceLayer: 'device' });
}

export function runAll() {
  return runUnitCasesAsync([{ name: 'accepted verifier selection crosses to the process and obtains a fresh final judgement (empty knowledge)', run: () => acceptedSelectionContinues('process', false) },
    { name: 'accepted verifier selection crosses to the process and obtains a fresh final judgement (enabled knowledge)', run: () => acceptedSelectionContinues('process', true) },
    { name: 'same-step attended verifier selection obtains a new final request', run: () => acceptedSelectionContinues('session', true) },
    { name: 'takeover consumes the same already accepted final judgement without a further native call or tool', run: () => acceptedSelectionContinues('process', true, 'final') },
    { name: 'takeover of an accepted stale knowledge selection retains old facts and executes only a newly selected check', run: () => acceptedSelectionContinues('process', true, 'stale') },
    { name: 'takeover of an unreadable accepted selection signs the corrected action instead of consuming the old return again', run: () => acceptedSelectionContinues('process', true, 'correction') },
    { name: 'takeover of the same failed verifier action consumes the original failure without redispatch', run: () => acceptedSelectionContinues('process', true, 'failed') },
    { name: 'an accepted optional UT selection enters the actual new knowledge scope only in its final judgement', run: () => withManagedCompact(
      '把现有钱包入口的 result 改为 true。按小型处理。跳过编译。明确排除真机。不成文，不上传。',
      fixture => acceptedSelectionContinues('process', true, 'selection', fixture), { execute: true, claude: true, withoutIntent: true, compactAcceptanceLayer: 'device', scopedSource: true }) },
    { name: '5a1317dd resuming from an unfinished native tool call keeps one managed check and one signed return, and the author receives the defect', run: reviewedDefectReachesAuthor },
    { name: 'a work-unit handback yields the old owner and public next accepts the target before native continuation', async run() {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'construction-transport-')));
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const originals = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
    const readExpectations = originals.readIndependentRequestExpectations;
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const oldInvoke = native.invokeAgentHeadless;
    try {
      const feature = 'transport-proof', runId = 'transport-1', sid = 'transport-native-author';
      const source = 'src/Result.ets';
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, source), 'export const answer = 41;\n');
      fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Handoff fixture',
        project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven',
        architecture: { outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'forbid' }],
          module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' } }));
      fs.writeFileSync(path.join(root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex' }));
      const { manifest, runDir } = prepareInitialDesignRun({ projectRoot: root, frameworkRoot, feature, runId,
        requirement: 'Update the already declared answer in the same original request.', adapter: 'codex',
        adapterModelPin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' } });
      const ledger = path.join(runDir, 'events.jsonl');
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({
        ts: new Date().toISOString(), run_id: runId, ...event,
      }) + '\n');
      const rows = () => loadAuthoritativeEvents(ledger);
      const control = ensureRunControl(runDir, runId);
      const first = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'source-owner', pid: process.pid });
      assert(first.ok);
      emit({ type: 'run_start' });
      const options = { projectRoot: root, frameworkRoot, feature, runId, adapter: 'codex', runMode: 'attended' };
      const observation = await runGoalModeSessionStep(options);
      assert.equal(observation.status, 'execution_running');
      assert.equal(readHandoffRequest(runDir), null, 'an ordinary next from a different transport grants no handoff');
      assert.equal(readRunControl(runDir, runId)?.owner?.owner_id, first.token.owner_id);
      writeHandoffRequest(runDir, { run_id: runId, from_epoch: first.token.epoch, target_owner_kind: 'session' });
      assert.equal(yieldRuntimeHandoff(runDir, first.token, frameworkRoot, 'codeagent', emit), false);
      assert.equal(readHandoffRequest(runDir)?.status, 'rejected');
      assert.equal(readRunControl(runDir, runId)?.owner?.state, 'active');
      Object.assign(originals, { readIndependentRequestExpectations: () => ({
        items: [{ source_ref: 'requirement', initial_state: 'answer 41', action: 'read answer', expected_result: '42', close_condition: 'answer is 42' }],
        sources: [], interpretations: [], invokeId: 'original', providerSessionId: 'witness',
      }) });
      let sourceCalls = 0, targetCalls = 0;
      let switchedBack = false;
      const execute: typeof oldInvoke = async (plan, _cwd, options) => {
        assert(options);
        const id = options.extraEnv?.MAISON_GOAL_ATTEMPT;
        const phase = options.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE;
        assert(id && phase);
        options.beforeSpawn?.();
        if (phase === 'work-unit-author') {
          sourceCalls++;
          fs.writeFileSync(path.join(root, source), 'export const answer = 42;\n');
          writeHandoffRequest(runDir, { run_id: runId, from_epoch: first.token.epoch, target_owner_kind: 'session' });
        } else {
          targetCalls++;
          assert.equal(options.providerSessionId, sid, 'target continues the same native author (' + phase + ')');
          const current = readRunControl(runDir, runId)?.owner;
          assert.equal(current?.kind, switchedBack ? 'process' : 'session');
          assert.equal(current.epoch, first.token.epoch + (switchedBack ? 2 : 1));
          assert(rows().some(event => event.type === 'handoff_accepted'), 'target starts only after acknowledging its epoch');
        }
        const stream = [{ type: 'thread.started', thread_id: sid }, ...switchedBack ? [] : [{ type: 'turn.completed' }]]
          .map(item => JSON.stringify(item)).join('\n') + '\n';
        fs.writeFileSync(path.join(runDir, 'phases', phase, id, 'agent-events.jsonl'), stream);
        return { exitCode: switchedBack ? 1 : 0, stdout: stream, stderr: '', command: plan.label,
          completion_observed: !switchedBack, interrupted: switchedBack, provider_session_id: sid };
      };
      __testing_setInvokeAgent(execute);
      Object.assign(native, { invokeAgentHeadless: execute });
      const outcome = await new GoalPhaseRuntime().constructWorkUnit(manifest, root, frameworkRoot, first.token, emit);
      assert.equal(outcome.status, 'transferred');
      assert.equal(sourceCalls, 1);
      assert.equal(targetCalls, 0);
      assert.equal(readHandoffRequest(runDir)?.status, 'consumed');
      assert.equal(readRunControl(runDir, runId)?.owner?.state, 'quiescing');
      assert(rows().some(event => event.type === 'agent_invoke_end'));
      assert(!rows().some(event => event.type === 'run_end'));
      releaseRunOwner(runDir, first.token, { allowQuiescing: true });
      const detached = () => new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', runId,
        '--project-root', root, '--framework-root', frameworkRoot, '--foreground-ok', '--force-resume'] });
      assert.equal(await detached().run(), 3, 'the old transport cannot take the consumed session epoch');
      assert.equal(readRunControl(runDir, runId)?.current_epoch, first.token.epoch);
      const next = await runGoalModeSessionStep(options);
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const requestPath = (next.request as { path: string }).path;
      const issued = readExecutionRequestOriginal(runDir, undefined, rows());
      assert.equal(issued?.request.context.provider_session_id, sid);
      assert.equal(readHandoffRequest(runDir)?.accepted_epoch, first.token.epoch + 1);
      const executed = await runGoalModeSessionStep({ ...options, action: 'execute', requestPath });
      assert.equal(executed.status, 'passed', JSON.stringify(executed));
      assert.equal(targetCalls, 1);
      assert.equal(await adoptGoalSessionExecution({ projectRoot: root, frameworkRoot }, manifest), 'continue');
      assert.equal(readHandoffRequest(runDir)?.status, 'consumed');
      assert.equal(readHandoffRequest(runDir)?.target_owner_kind, 'process');
      assert.equal(readRunControl(runDir, runId)?.owner?.state, 'released');
      switchedBack = true;
      await detached().run();
      assert.equal(readHandoffRequest(runDir)?.accepted_epoch, first.token.epoch + 2);
      assert.equal(targetCalls, 2);
      assert.equal(fs.readFileSync(path.join(root, source), 'utf8'), 'export const answer = 42;\n');
    } finally {
      Object.assign(originals, { readIndependentRequestExpectations: readExpectations });
      Object.assign(native, { invokeAgentHeadless: oldInvoke });
      __testing_setInvokeAgent(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  } }, {
    name: 'the public root releases a transferred construction owner while its source process is still alive',
    async run() {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'root-transport-')));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const oldInvoke = native.invokeAgentHeadless;
      const oldHome = process.env.CLAUDE_CONFIG_DIR;
      try {
        const feature = 'root-transfer', runId = 'root-transfer-1', sid = 'original-construction';
        const source = 'entry/src/main/ets/Answer.ets';
        const put = (file: string, contents: string) => {
          const absolute = path.join(root, file);
          fs.mkdirSync(path.dirname(absolute), { recursive: true });
          fs.writeFileSync(absolute, contents);
          return absolute;
        };
        put(source, 'export const answer = 41;\n');
        put('framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'Root handoff fixture',
          project_profile: { name: 'hmos-app' }, toolchain: { preferredProduct: 'default' },
          architecture: { outer_layers: [{ id: 'entry', can_depend_on: [], intra_layer_deps: 'forbid' }],
            module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' } }));
        put('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'entry', srcPath: './entry' }] }));
        const driver = put('ide/tools/hvigor/bin/hvigorw.js', [
          'const fs = require("fs");',
          `if (fs.readFileSync(${JSON.stringify(source)}, "utf8").includes("brokenAnswer")) {`,
          `  console.log(${JSON.stringify(source + "(1,24): error TS2304: Cannot find name 'brokenAnswer'.")}); process.exit(1);`,
          '}',
          'console.log("BUILD SUCCESSFUL in 1 s");',
        ].join('\n'));
        const ide = path.join(root, 'ide');
        fs.mkdirSync(path.join(ide, 'sdk'), { recursive: true });
        const node = path.join(ide, 'tools/node', path.basename(process.execPath));
        fs.mkdirSync(path.dirname(node), { recursive: true });
        try { fs.linkSync(process.execPath, node); } catch { fs.copyFileSync(process.execPath, node); }
        put('framework.local.json', JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex',
          toolchain: { devEcoStudio: { installPath: ide, hvigorBin: driver } } }));
        process.env.CLAUDE_CONFIG_DIR = path.join(root, 'native');
        const requirement = `按特别简单处理：修复 ${source} 的数值。`;
        const session = put('native/projects/fixture/root-transfer.jsonl', JSON.stringify({
          type: 'user', uuid: 'original', cwd: root, sessionId: 'root-transfer', timestamp: new Date().toISOString(),
          message: { role: 'user', content: requirement },
        }) + '\n');
        const sessionRef = session + '#original';
        const { manifest, runDir } = prepareInitialDesignRun({ projectRoot: root, frameworkRoot, feature, runId,
          requirement, sessionRef, adapter: 'codex', adapterModelPin: { adapter: 'codex', value: 'gpt-5.4', source: 'user' } });
        prepareDesignRequest({ ...initialDesignRequestOptions(root, frameworkRoot, manifest), sessionRef, targets: [source] });
        const ledger = path.join(runDir, 'events.jsonl');
        const rows = () => loadAuthoritativeEvents(ledger);
        let calls = 0;
        const invoke: typeof oldInvoke = async (plan, _cwd, controls) => {
          assert(controls);
          const id = controls.extraEnv?.MAISON_GOAL_ATTEMPT;
          assert(id && controls.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE === 'work-unit-author');
          controls.beforeSpawn?.();
          const owner = readRunControl(runDir, runId)?.owner;
          assert(owner?.state === 'active');
          if (++calls === 1) {
            assert.equal(owner.kind, 'process');
            assert.equal(owner.pid, process.pid);
            fs.writeFileSync(path.join(root, source), 'export const answer = brokenAnswer;\n');
            writeHandoffRequest(runDir, { run_id: runId, from_epoch: owner.epoch, target_owner_kind: 'session' });
          } else {
            assert.equal(owner.kind, 'session');
            assert.equal(controls.providerSessionId, sid);
            assert.match(plan.stdin ?? '', /Cannot find name 'brokenAnswer'/);
            fs.writeFileSync(path.join(root, source), 'export const answer = 42;\n');
          }
          const stream = [JSON.stringify({ type: 'thread.started', thread_id: sid }),
            JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '{}' } }),
            '{"type":"turn.completed"}'].join('\n') + '\n';
          fs.writeFileSync(path.join(runDir, 'phases', 'work-unit-author', id, 'agent-events.jsonl'), stream);
          return { exitCode: 0, stdout: stream, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true };
        };
        __testing_setInvokeAgent(invoke);
        Object.assign(native, { invokeAgentHeadless: invoke });
        const sourceRun = new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', runId, '--project-root', root,
          '--framework-root', frameworkRoot, '--session-ref', sessionRef, '--foreground-ok'] });
        assert.equal(await sourceRun.run(), 3, JSON.stringify(rows().slice(-5)));
        assert.equal(calls, 1);
        const before = readRunControl(runDir, runId)?.owner;
        assert.equal(before?.state, 'released');
        assert.equal(before.pid, process.pid);
        assert.equal(readHandoffRequest(runDir)?.status, 'consumed');
        assert(!rows().some(event => event.type === 'run_end'));
        const options = { projectRoot: root, frameworkRoot, feature, runId, adapter: 'codex', runMode: 'attended' };
        const next = await runGoalModeSessionStep(options);
        assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
        assert.equal(next.phase, 'work-unit-author');
        assert.equal(readHandoffRequest(runDir)?.accepted_epoch, before.epoch + 1);
        assert.equal(readRunControl(runDir, runId)?.owner?.state, 'active', 'the new owner must retain its genuinely issued window');
        const result = await runGoalModeSessionStep({ ...options, action: 'execute', requestPath: (next.request as { path: string }).path });
        assert.equal(result.status, 'passed', JSON.stringify(result));
        assert.equal(calls, 2);
        assert.equal(fs.readFileSync(path.join(root, source), 'utf8'), 'export const answer = 42;\n');
      } finally {
        if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
        Object.assign(native, { invokeAgentHeadless: oldInvoke });
        __testing_setInvokeAgent(null);
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  }]);
}
