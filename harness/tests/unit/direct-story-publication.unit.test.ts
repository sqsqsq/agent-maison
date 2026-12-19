import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clearFrameworkConfigCache } from '../../config';
import { prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { prepareDesignRequest, prepareDesignRequestWithSource, type PreparedDesignRequest } from '../../scripts/utils/automatic-request';
import { initialDesignRequestOptions } from '../../scripts/utils/initial-design-delivery';
import { isInitialDesignManifest } from '../../scripts/utils/goal-manifest';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { deliverDirectDesignPublication } from '../../scripts/utils/direct-design-publication';
import { describeDesignPublication, type DesignPublicationRequest } from '../../scripts/utils/design-publication';
import { parseAdapterModelBinding } from '../../scripts/utils/adapter-model';
import type { AgentInvokeOptions, AgentInvokeResult, HeadlessInvokePlan } from '../../scripts/utils/agent-invoke';
import type { SessionExecutionRequest } from '../../scripts/utils/session-execution-handoff';
import { runUnitCasesAsync } from '../utils/unit-cases';

const framework = path.resolve(__dirname, '../../..');
const feature = 'direct-story-review';
const sessionId = '11111111-2222-4333-8444-555555555555';
const target = 'src/title.ts';
const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');

function write(root: string, file: string, body: string) {
  const full = path.resolve(root, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, body);
}

function nativeResult(plan: HeadlessInvokePlan, options: AgentInvokeOptions, sid: string, value: unknown): AgentInvokeResult {
  const model = parseAdapterModelBinding('claude', plan.modelBinding)?.value;
  const stdout = [JSON.stringify({ type: 'system', subtype: 'init', session_id: sid, model }),
    JSON.stringify({ type: 'result', subtype: 'success', session_id: sid, result: JSON.stringify(value) })].join('\n') + '\n';
  if (options.outputLogPath) fs.writeFileSync(native.agentEventsLogPath(options.outputLogPath), stdout);
  return { exitCode: 0, stdout, stderr: '', command: plan.label, completion_observed: true, provider_session_id: sid,
    readonly_enforced: options.readonlyInvocation === true };
}

function signed(options: AgentInvokeOptions): SessionExecutionRequest {
  const ref = JSON.parse(options.extraEnv?.MAISON_MANAGED_WRITE_REQUEST ?? '{}');
  return JSON.parse(fs.readFileSync(ref.path, 'utf8')) as SessionExecutionRequest;
}

interface Fixture {
  root: string;
  document: string;
  state: () => Record<string, any>;
  request: DesignPublicationRequest;
  prepared: PreparedDesignRequest;
  sessionRef: string;
  userText: string;
  argv: Record<string, string>;
  cli: (args: string[], script?: string) => SpawnSyncReturns<string>;
}

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-direct-story-review-')));
  const oldHome = process.env.CLAUDE_CONFIG_DIR;
  const oldInvoke = native.invokeAgentHeadless;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
  try {
    write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'direct-story-review',
      project_profile: { name: 'generic' }, paths: { features_dir: 'doc/features' } }));
    write(root, target, 'export const title = "新提示";\n');
    const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
    const userId = 'direct-review-user';
    const text = '修改 src/title.ts 的提示文案。按特别简单处理。要求交付本地 Story 并独立审读。';
    write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: userId,
      message: { role: 'user', content: text } }) + '\n');
    const settings = path.join(process.env.CLAUDE_CONFIG_DIR, 'settings.json');
    fs.writeFileSync(settings, '{}');
    write(root, 'framework.local.json', JSON.stringify({ schema_version: '1.0', independent_verifier: {
      adapter: 'claude', value: 'reader-fixture-model', provider: 'anthropic', source: 'user', config_source: settings,
    } }));
    clearFrameworkConfigCache();
    withExtensionWrite(root, framework, () => changeExtension('install', { projectRoot: root, frameworkRoot: framework,
      source: path.join(framework, 'extensions/design-story-example') }));
    const sessionRef = path.join(root, nativeFile) + '#' + userId;
    const prepared = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot: framework, feature,
      sessionRef,
      designIntent: { user_id: userId, publication: 'local', review_required: true } });
    assert(prepared && !prepared.originGap, prepared?.originGap);
    const request = { projectRoot: root, frameworkRoot: framework, blueprintId: feature, requestFile: relative(root, prepared.requestFile) };
    const document = describeDesignPublication(request)?.document;
    assert(document);
    const argv = { adapter: 'claude', 'adapter-model': 'writer-fixture-model', 'adapter-provider': 'anthropic', 'adapter-model-config': settings };
    const state = () => JSON.parse(fs.readFileSync(path.join(prepared.reportDir, 'publication.json'), 'utf8'));
    const cli = (args: string[], script = `throw Error('fixture encountered unexpected provider invocation');`) => {
      const preload = path.join(root, 'fixture-transport.cjs');
      // Only the provider's process result is substituted. The real CLI, request
      // intake, publication, model selection and signed write windows all run.
      fs.writeFileSync(preload, `const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const native=require(${JSON.stringify(path.join(framework, 'harness/scripts/utils/agent-invoke.ts'))});
native.invokeAgentHeadless=async(plan,cwd,options)=>{${script}};`);
      return spawnSync(process.execPath, ['-r', path.join(framework, 'harness/node_modules/ts-node/register/transpile-only'), '-r', preload,
        path.join(framework, 'harness/scripts/check-component-blueprint.ts'), '--project-root', root, '--framework-root', framework,
        '--blueprint', feature, '--request-file', request.requestFile, '--deliver-publication', '--json', ...args], {
        cwd: root, encoding: 'utf8', windowsHide: true, timeout: 15000, env: { ...process.env, TS_NODE_PROJECT: path.join(framework, 'harness/tsconfig.json') },
      });
    };
    await run({ root, request, prepared, sessionRef, userText: text, document, state, argv, cli });
  } finally {
    Object.assign(native, { invokeAgentHeadless: oldInvoke });
    if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export function runAll() {
  return runUnitCasesAsync([
    { name: '直接独立反例回原作者，原请求半稿交回后通过实际 CLI 事实响应续原两个不同 SID', run: () => withFixture(async f => {
      const { root, request, document } = f;
      const counterexample = { kind: 'counterexample', problem: '业务稿误称再次扣款', evidence: [target, document], close_condition: '写明真实新提示与原有交易行为。' };
      const needsOwner = { kind: 'counterexample', problem: '当前正式接口事实有疑问，需核原交易号查询行为。', evidence: [target], close_condition: '提供实际查询接口原件再据实成文。' };
      let writer = 0, reader = 0;
      Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, _cwd: string, options: AgentInvokeOptions) => {
        const issued = signed(options);
        options.beforeSpawn?.();
        const verifier = options.executionRole === 'verifier';
        const prompt = plan.stdin ?? plan.argv.join(' ');
        assert.equal(issued.write_boundary?.executionRole, options.executionRole);
        if (verifier) {
          reader++;
          assert.equal(reader, 1);
          assert.equal(options.readonlyInvocation, true);
          assert.equal(options.providerSessionId, undefined);
          assert.equal(parseAdapterModelBinding('claude', plan.modelBinding)?.value, 'reader-fixture-model');
          assert.deepEqual(issued.write_boundary?.domains, []);
          assert(issued.snapshot_options?.wholeProject && issued.snapshot_options.strictRead);
          assert(native.withInvocationAuthorization(plan, options).argv.includes('Read,Glob,Grep'));
          assert.match(fs.readFileSync(path.join(root, document), 'utf8'), /再次扣款/);
          return nativeResult(plan, options, 'reader-story-session', { status: 'needs_owner', findings: [counterexample] });
        }
        writer++;
        assert.equal(parseAdapterModelBinding('claude', plan.modelBinding)?.value, 'writer-fixture-model');
        if (writer === 1) {
          assert.equal(options.providerSessionId, undefined);
          write(root, document, '# 错误业务稿\n再次扣款\n');
          return nativeResult(plan, options, 'writer-story-session', { status: 'ready' });
        }
        assert.equal(writer, 2);
        assert.match(prompt, /业务稿误称再次扣款/);
        assert.equal(options.providerSessionId, 'writer-story-session');
        return nativeResult(plan, options, 'writer-story-session', { status: 'needs_owner', findings: [needsOwner] });
      } });
      const result = await deliverDirectDesignPublication(request, f.argv);
      assert.equal(result.status, 'needs_owner', JSON.stringify(result));
      assert.deepEqual(result.findings, [needsOwner]);
      assert.equal(result.request_file, request.requestFile);
      assert.equal(writer, 2);
      assert.equal(reader, 1);
      const earlier = f.state();
      assert.equal(earlier.feedback.feedback_invoke_id, result.feedback_invoke_id);
      assert.equal(earlier.feedback.provider_session_id, 'writer-story-session');
      assert(!earlier.success);

      const query = f.cli([]);
      assert.equal(query.status, 1, query.stdout + query.stderr);
      const queryResult = JSON.parse(query.stdout);
      assert.equal(queryResult.status, 'needs_owner');
      assert.deepEqual(queryResult.findings, result.findings);
      assert.equal(queryResult.feedback_invoke_id, result.feedback_invoke_id);
      assert.equal(queryResult.request_file, request.requestFile);

      const evidence = 'doc/verified-interface.md';
      write(root, evidence, '原接口仅用原交易号查询，无再次扣款。');
      const response = { feedback_invoke_id: result.feedback_invoke_id!, explanation: '从接口原件确认重试只是查询原交易号。', evidence_refs: [evidence] };
      const wrong = f.cli(['--publication-response', JSON.stringify({ ...response, feedback_invoke_id: 'unrelated-invoke' })]);
      assert.equal(wrong.status, 1);
      assert.notEqual(JSON.parse(wrong.stdout).status, 'local');
      assert.equal(f.state().feedback.feedback_invoke_id, result.feedback_invoke_id);

      const continued = f.cli(['--publication-response', JSON.stringify(response)], `
const ref=JSON.parse(options.extraEnv.MAISON_MANAGED_WRITE_REQUEST);const request=JSON.parse(fs.readFileSync(ref.path,'utf8'));
const verifier=options.executionRole==='verifier',id=verifier?'reader-story-session':'writer-story-session';
assert.equal(options.providerSessionId,id);options.beforeSpawn();
if(verifier){assert(options.readonlyInvocation);assert.equal(request.write_boundary.executionRole,'verifier');}
else {assert.match(plan.stdin??plan.argv.join(' '),/从接口原件确认重试只是查询原交易号/);fs.writeFileSync(${JSON.stringify(path.join(root, document))},'# 正确稿\\n查询原交易号，禁止再次扣款。\\n');}
const reply=verifier?{status:'ready',findings:[]}:{status:'ready'};const model=JSON.parse(plan.modelBinding).value;
const stdout=[JSON.stringify({type:'system',subtype:'init',session_id:id,model}),JSON.stringify({type:'result',subtype:'success',session_id:id,result:JSON.stringify(reply)})].join('\\n')+'\\n';
fs.writeFileSync(native.agentEventsLogPath(options.outputLogPath),stdout);
return {exitCode:0,stdout,stderr:'',command:plan.label,completion_observed:true,provider_session_id:id,readonly_enforced:verifier};`);
      assert.equal(continued.status, 0, continued.stdout + continued.stderr);
      assert.equal(JSON.parse(continued.stdout).status, 'local');
      const state = f.state();
      assert.equal(state.review.verdict.status, 'ready');
      assert.equal(state.review.provider_session_id, 'reader-story-session');
      assert(fs.existsSync(path.join(root, state.review.report_ref)));
      assert.match(fs.readFileSync(path.join(root, document), 'utf8'), /禁止再次扣款/);
      assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));
      const repeated = f.cli([]);
      assert.equal(repeated.status, 0, repeated.stdout + repeated.stderr);
      assert.equal(JSON.parse(repeated.stdout).status, 'local');
    }) },
    { name: '直接审读拒绝作者会话冒充、实际只读越界及纯缺证，保持已有稿件不重复作者', run: () => withFixture(async f => {
      const missing = { kind: 'missing_evidence', problem: '本单实际查看材料不可读。', evidence: [f.document], close_condition: '取得必要原件再读。' };
      let writer = 0, reader = 0;
      Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, _cwd: string, options: AgentInvokeOptions) => {
        options.beforeSpawn?.();
        if (options.executionRole === 'author') {
          writer++;
          write(f.root, f.document, '# 本地稿\n新提示内容。\n');
          return nativeResult(plan, options, 'same-author-session', { status: 'ready' });
        }
        reader++;
        assert.equal(options.readonlyInvocation, true);
        if (reader === 1) return nativeResult(plan, options, 'same-author-session', { status: 'ready', findings: [] });
        if (reader === 2) {
          assert.equal(options.providerSessionId, undefined, 'never resume the author as reader');
          write(f.root, 'outside-reader-write.txt', 'unauthorized');
          return nativeResult(plan, options, 'separate-reader-session', { status: 'ready', findings: [] });
        }
        return nativeResult(plan, options, 'separate-reader-session', { status: 'waiting', findings: [missing] });
      } });
      for (let attempt = 0; attempt < 2; attempt++) {
        const refused = await deliverDirectDesignPublication(f.request, f.argv);
        assert.equal(refused.status, 'waiting', JSON.stringify(refused));
        assert.notEqual(f.state().review?.verdict.status, 'ready');
      }
      assert(fs.existsSync(path.join(f.root, 'outside-reader-write.txt')));
      fs.unlinkSync(path.join(f.root, 'outside-reader-write.txt'));
      const waiting = await deliverDirectDesignPublication(f.request, f.argv);
      assert.equal(waiting.status, 'waiting', JSON.stringify(waiting));
      assert.deepEqual(waiting.findings, [missing]);
      assert.equal(writer, 1);
      assert.notEqual(f.state().review?.verdict.status, 'ready');
    }) },
    { name: '直接半稿原 SID 无法恢复时，以同一授权和实际响应重建同角色上下文并自动续办', run: () => withFixture(async f => {
      const finding = { kind: 'counterexample', problem: '当前真实接口语义需原负责人确认。', evidence: [target], close_condition: '获可查说明。' };
      let writer = 0, reader = 0;
      Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, _cwd: string, options: AgentInvokeOptions) => {
        options.beforeSpawn?.();
        if (options.executionRole === 'verifier') {
          reader++;
          assert.equal(options.providerSessionId, undefined);
          return nativeResult(plan, options, 'fresh-independent-reader', { status: 'ready', findings: [] });
        }
        writer++;
        const prompt = plan.stdin ?? plan.argv.join(' ');
        if (writer === 1) {
          write(f.root, f.document, '# 未完成稿\n');
          return nativeResult(plan, options, 'original-writer-session', { status: 'needs_owner', findings: [finding] });
        }
        assert.match(prompt, /已查明接口语义/);
        assert.equal(parseAdapterModelBinding('claude', plan.modelBinding)?.value, 'writer-fixture-model');
        if (writer === 2) {
          assert.equal(options.providerSessionId, 'original-writer-session');
          return { exitCode: 1, stdout: '', stderr: 'original session unavailable', command: plan.label,
            nativeSessionRebuildReason: 'provider_session_not_found' };
        }
        assert.equal(writer, 3);
        assert.equal(options.providerSessionId, undefined);
        assert.match(fs.readFileSync(path.join(f.root, f.document), 'utf8'), /未完成稿/);
        write(f.root, f.document, '# 据实完成稿\n');
        return nativeResult(plan, options, 'rebuilt-original-writer', { status: 'ready' });
      } });
      const pending = await deliverDirectDesignPublication(f.request, f.argv);
      assert.equal(pending.status, 'needs_owner', JSON.stringify(pending));
      write(f.root, 'doc/verified-facts.md', '已查明接口语义。');
      const completed = await deliverDirectDesignPublication({ ...f.request, publicationResponse: {
        feedback_invoke_id: pending.feedback_invoke_id!, explanation: '已查明接口语义。', evidence_refs: ['doc/verified-facts.md'],
      } }, { ...f.argv, 'adapter-model': 'ignored-later-model-choice' });
      assert.equal(completed.status, 'local', JSON.stringify(completed));
      assert.equal(writer, 3);
      assert.equal(reader, 1);
    }) },
    { name: '已有原 Goal 时直接 CLI 提交当前反馈响应并准确找回原 Goal，不再派直接执行者', run: () => withFixture(async f => {
      const finding = { kind: 'counterexample', problem: '现有接口行为暂需查证。', evidence: [target], close_condition: '据真实接口材料解释。' };
      Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, _cwd: string, options: AgentInvokeOptions) => {
        options.beforeSpawn?.();
        assert.equal(options.executionRole, 'author');
        write(f.root, f.document, '# 未完成稿\n');
        return nativeResult(plan, options, 'direct-before-goal', { status: 'needs_owner', findings: [finding] });
      } });
      const before = await deliverDirectDesignPublication(f.request, f.argv);
      assert.equal(before.status, 'needs_owner', JSON.stringify(before));
      const nativeFile = f.sessionRef.split('#', 1)[0];
      const originalMessage = JSON.parse(fs.readFileSync(nativeFile, 'utf8'));
      const changeUser = 'continued-goal-owner';
      const changeText = '继续本单 direct-story-review 的原请求 direct-review-user，仍要求交付本地 Story 并独立审读。本请求改为无人值守，后台继续到结果。';
      fs.appendFileSync(nativeFile, JSON.stringify({ ...originalMessage, uuid: changeUser, timestamp: '2026-11-11T12:01:00Z',
        message: { role: 'user', content: changeText } }) + '\n');
      const externalRequest = await prepareDesignRequestWithSource({ ...f.request, sessionRef: f.sessionRef,
        designIntent: { user_id: changeUser, publication: 'local', review_required: true } });
      assert.equal(relative(f.root, externalRequest.requestFile), f.request.requestFile);
      assert(externalRequest?.intake?.control.transport, JSON.stringify(externalRequest?.intake?.control));
      const { manifest } = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot: framework, feature,
        adapter: 'claude', requirement: f.userText, runId: 'original-story-goal', sessionRef: f.sessionRef,
        externalRequest, requestedResults: [`实际目标 ${target}。`],
        adapterModelPin: { adapter: 'claude', value: 'writer-fixture-model', provider: 'anthropic', source: 'user',
          config_source: f.argv['adapter-model-config'] } });
      assert(isInitialDesignManifest(manifest));
      const goalRequest = prepareDesignRequest(initialDesignRequestOptions(f.root, framework, manifest));
      assert.equal(relative(f.root, goalRequest.requestFile), f.request.requestFile);
      const projected = f.cli([]);
      assert.equal(projected.status, 1, projected.stdout + projected.stderr);
      const handoff = JSON.parse(projected.stdout);
      assert.equal(handoff.status, 'needs_owner');
      assert.deepEqual(handoff.findings, [finding]);
      assert.match(handoff.next_command, /original-story-goal/);
      write(f.root, 'doc/goal-confirmation.md', '真实接口查证完成');
      const supplied = { feedback_invoke_id: before.feedback_invoke_id!, explanation: '真实接口查证完成。', evidence_refs: ['doc/goal-confirmation.md'] };
      const response = f.cli(['--publication-response', JSON.stringify(supplied)]);
      assert.equal(response.status, 1, response.stdout + response.stderr);
      const resumed = JSON.parse(response.stdout);
      assert.equal(resumed.status, 'needs_owner');
      assert.match(resumed.next_command, /original-story-goal/);
      assert.equal(resumed.feedback_invoke_id, before.feedback_invoke_id);
      assert.deepEqual(resumed.findings, [finding]);
      assert.deepEqual(f.state().feedback.response, supplied);
      assert.equal(f.state().feedback.response_pending_owner, true);
      assert.notEqual(f.state().review?.verdict.status, 'ready');
    }) },
  ]);
}
