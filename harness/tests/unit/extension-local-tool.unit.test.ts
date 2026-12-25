import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { setTimeout as delay } from 'node:timers/promises';
import { putPlugin } from './extension-test-fixture';
import { capturePhaseBinding, managedWriteRequestEnv, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { capturePhaseInvocationSnapshot, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { RUN_LOCK_NAME, tryAcquireLock, releaseLock } from '../../scripts/utils/goal-run-lock';
import { REQUEST_DELIVERY_TIMING } from '../../scripts/utils/design-extension-action';
import { extensionRequestsUsingAbility, extensionRequestsUsingResources, inspectExtensionRequest } from '../../scripts/utils/extension-requests';
import { buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import type { WorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';
import { constructionAuthorDomains } from '../../scripts/goal-phase-runtime';
import { runUnitCasesAsync } from '../utils/unit-cases';

const framework = path.resolve(__dirname, '../../..');
const extensions = 'doc/extensions/story-fixture';
const requestFile = 'doc/reports/request/r1/component-design/request.json';
const outputRoot = 'doc/features/story';
const source = outputRoot + '/AR/source/figure.json';
const output = outputRoot + '/AR/figures/figure.svg';
const other = 'doc/features/other/untouched.txt';
const original = 'doc/material/requirement.md';
const product = 'src/title.ts';
const dependency = 'shared/catalog/value.ts';
const excluded = 'src/locked.ts';
const phase = 'design-publication-author';
const goalRunId = '20261125T000000Z-abc123';
const grantFacts = { subject_id: 'BP-1', acceptance: { kind: 'bound' as const, ids: ['AC-1'] }, external_source: { plugin_id: 'story-fixture', locator: 'REF-1',
  remote_baseline: { revision: '3', sha256: 'a'.repeat(64) }, material_sources: [original], publication_sources: [], missing_materials: [{ kind: 'attachment', reason: '来源未提供' }] } };
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const renderScript = `import fs from 'node:fs'; import path from 'node:path';
export default ({project_root,input,output,document,subject_id,acceptance,external_source}) => {
  fs.mkdirSync(path.dirname(path.join(project_root,output[0])),{recursive:true});
  fs.copyFileSync(path.join(project_root,input[0]),path.join(project_root,output[0]));
  return {status:'success',outputs:output,observations:['read back the output',JSON.stringify({subject_id,acceptance,external_source}),document,String(fs.existsSync(path.join(project_root,document)))]};
};`;
const cancelScript = `import fs from 'node:fs'; import path from 'node:path'; import {spawn} from 'node:child_process';
export default async ({project_root,scratch_dir,output}) => {
  const file = path.join(project_root,output[0]);
  spawn(process.execPath,['-e','setTimeout(()=>require("node:fs").writeFileSync(process.argv[1],"late"),2000)',file],{stdio:'ignore'});
  fs.writeFileSync(path.join(project_root,scratch_dir,'started'),'yes');
  await new Promise(resolve => setTimeout(resolve,5000));
  return {status:'success',outputs:output};
};`;

function write(root: string, relative: string, content: string) {
  const full = path.join(root, relative);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function inFixture<T>(mode: 'direct' | 'goal' | 'ordinary', body: (created: ReturnType<typeof fixture>) => Promise<T>, remainingMs = 60_000) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-tool-')));
  const created = fixture(root, mode, remainingMs);
  return body(created).finally(() => { created.release(); fs.rmSync(root, { recursive: true, force: true }); });
}

function fixture(root: string, mode: 'direct' | 'goal' | 'ordinary', remainingMs: number) {
  write(root, requestFile, '{}');
  write(root, original, 'original requirement');
  write(root, source, 'WAIT FOR RECOVERY');
  write(root, other, 'another request');
  write(root, product, 'old title');
  write(root, dependency, 'old value');
  write(root, excluded, 'protected product');
  const plugin = putPlugin(root, 'story-fixture', { declaration: { bindings: {
    render: { at: REQUEST_DELIVERY_TIMING, purpose: 'tool', kind: 'action', ref: 'render.mjs' },
    slow: { at: REQUEST_DELIVERY_TIMING, purpose: 'tool', kind: 'action', ref: 'slow.mjs' },
    writing: { at: REQUEST_DELIVERY_TIMING, purpose: 'author', kind: 'knowledge', ref: 'writing.md', document: 'AR/story.md' },
    reading: { at: REQUEST_DELIVERY_TIMING, purpose: 'review', kind: 'knowledge', ref: 'reading.md' },
  } }, files: { 'render.mjs': renderScript, 'slow.mjs': cancelScript, 'writing.md': '# write', 'reading.md': '# read' } });
  const runId = mode === 'goal' ? goalRunId : 'publication-test';
  const currentPhase = mode === 'ordinary' ? 'work-unit-author' : phase;
  const invokeId = currentPhase + '-i1';
  const runDir = mode === 'direct' ? path.join(root, path.dirname(requestFile), 'publication-author')
    : path.join(root, outputRoot, 'goal-runs', runId);
  const invocationDir = path.join(runDir, 'phases', currentPhase, invokeId);
  const scratch = path.relative(root, path.join(invocationDir, 'scratch')).replace(/\\/g, '/');
  fs.mkdirSync(path.join(root, scratch), { recursive: true });
  fs.mkdirSync(path.join(root, outputRoot, 'AR/figures'), { recursive: true });
  const lockPath = path.join(root, path.dirname(requestFile), 'publication.json.lock');
  const lock = mode === 'direct' ? tryAcquireLock(lockPath, { run_id: runId }) : undefined;
  if (mode === 'direct') assert(lock);
  const token = { run_id: runId, owner_id: lock?.ownerId ?? 'goal-owner', epoch: 1, kind: 'process' as const };
  if (mode === 'goal') createGoalRun({ projectRoot: root, chain: [], forceFresh: true, manifest: buildInitialDesignGoalManifest({ feature: 'story', run_id: runId,
    requirement: 'write the attached result', adapter: 'generic', initial_design: { completion_target: 'feature', requested_results: ['result'], requested_phases: [] } }, { projectRoot: root }) });
  if (mode !== 'direct') {
    ensureRunControl(runDir, runId);
    assert(casAcquireRunOwner(runDir, runId, 0, { owner_id: token.owner_id, kind: 'process' }).ok);
  }
  const context: WorkUnitExecutionContext = { runId, feature: 'story', workflowId: mode === 'direct' ? 'component-design' : 'obligation-driven', track: 'full',
    chain: [currentPhase], phase: currentPhase, attemptId: invokeId, owner: token, projectRoot: root, frameworkRoot: framework,
    runDir, reportDir: path.relative(root, runDir), adapter: 'deepseek-harness',
    authority: { managed_execution_only: true, write_mode: 'full-access', approval_mode: 'never' },
    user_deadline_at: new Date(Date.now() + remainingMs).toISOString(), childEnv: {},
    runtimeFacts: { resume: false, receiptRequired: false, successor: false },
    workInput: { material: { purpose: currentPhase, segments: [], ...(mode === 'ordinary' ? {} : { extensionTools: {
      plugin_id: 'story-fixture', ...grantFacts, request_file: requestFile, output_root: outputRoot, document: outputRoot + '/AR/story.md',
      read_paths: [original], scratch_dir: scratch,
      bindings: ['render', 'slow'].map(id => ({ id, ref: id + '.mjs', sha256: hash(fs.readFileSync(path.join(plugin, id + '.mjs'))) })),
    } }) } } };
  const ordinary = mode === 'ordinary';
  const boundary: PhaseWriteBoundaryResolution = { projectRoot: root, feature: 'story', phaseOrder: [], diagnostics: [], unresolvedSourcePhases: [],
    protectedRoots: ['doc', 'src', 'shared'], executionRole: 'author', immutableInputPaths: [requestFile, original, ...(ordinary ? [excluded] : [extensions + '/writing.md'])],
    extensionControlRoot: 'doc/extensions',
    ...(ordinary ? { observeNewPaths: true, unrestrictedDelivery: { requirementsRoot: 'doc/features', currentRequirement: outputRoot },
      excludedWritePaths: [path.relative(root, runDir), outputRoot + '/goal-runs'] } : {}),
    domains: ordinary ? constructionAuthorDomains(root, currentPhase, ['src'], ['src'], [], 'doc/features')
      : [outputRoot + '/AR/source', outputRoot + '/AR/figures', scratch].map(file => ({ owner: currentPhase, kind: 'artifact',
        path: file, match: 'prefix', source: 'signed Story output' })) };
  const snapshotOptions = { wholeProject: true, runtimeExcluded: [path.relative(root, runDir)],
    ...(ordinary ? { includeFiles: boundary.immutableInputPaths } : {}) };
  const material = writePhaseExecutionRequestMaterial({ context, invokeId, purpose: currentPhase, issuedAt: new Date().toISOString(),
    gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: capturePhaseInvocationSnapshot(boundary, snapshotOptions),
    writeBoundary: boundary, snapshotOptions });
  capturePhaseBinding(runDir, material);
  const append = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
  if (mode !== 'direct') append({ type: 'agent_invoke_start', invoke_id: invokeId, phase: currentPhase,
    handoff_request: material.reference, owner_id: token.owner_id, owner_epoch: token.epoch });
  return { root, runDir, scratch, invokeId, append, env: managedWriteRequestEnv(runDir, material), release: () => {
    if (lock) releaseLock(lockPath, lock.ownerId);
    else releaseRunOwner(runDir, token);
  } };
}

function callTool(f: ReturnType<typeof fixture>, id: string, paths: object) {
  const child = spawn(process.execPath, ['-r', path.join(framework, 'harness/node_modules/ts-node/register/transpile-only'),
    path.join(framework, 'harness/scripts/check-component-blueprint.ts'), '--extension-tool', id, '--tool-input', JSON.stringify(paths)], {
    cwd: f.root, env: { ...process.env, ...f.env, TS_NODE_PROJECT: path.join(framework, 'harness/tsconfig.json') },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  let text = '', error = '';
  child.stdout.on('data', chunk => { text += chunk; });
  child.stderr.on('data', chunk => { error += chunk; });
  const result = new Promise<Record<string, unknown>>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => {
      try { assert.equal(code, 0, error); resolve(JSON.parse(text)); } catch (failure) { reject(failure); }
    });
  });
  return result;
}

const { stageManagedImageSdk } = require('../utils/managed-image-resource-sdk.cjs') as { stageManagedImageSdk(directory: string): string };
const nativeGuardDriver = `const assert=require('node:assert/strict'),fs=require('node:fs');
const path=require('node:path');const root=process.cwd(), mode=process.argv[2], source=process.argv[3], output=process.argv[4], other=process.argv[5], original=process.argv[6];
const scope=require(${JSON.stringify(path.join(framework, 'agents/deepseek-harness/managed-read-scope.cjs'))});
const tools=new Map(),guards=[]; const session={header:{cwd:root,id:'native-fixture'}};
const ctx={tools:{guard:g=>guards.push(g),register:t=>tools.set(t.name,t)},fs:{resolve:async f=>path.resolve(root,f),processPath:f=>f},
subprocess:{spawn:()=>{throw Error('arbitrary native subprocess');}},spillStore:{root},on(){},provide(){}};
(async()=>{await scope.apply(ctx);const exec={agent:{session},signal:new AbortController().signal};
const denied=(name,args)=>guards.some(check=>Boolean(check({...exec,name,arguments:args})));
const product=${JSON.stringify(product)}, dependency=${JSON.stringify(dependency)}, excluded=${JSON.stringify(excluded)}, requestFile=${JSON.stringify(requestFile)};
assert.equal(denied('write',{file_path:source}),false);
if(mode==='ordinary'){
  assert.equal(denied('write',{file_path:product}),false);
  assert.equal(denied('write',{file_path:dependency}),false);
  assert.equal(denied('write',{file_path:excluded}),true);
  assert.equal(denied('write',{file_path:other}),true);
  assert.equal(denied('write',{file_path:original}),true);
  assert.equal(denied('write',{file_path:requestFile}),true);
  assert(!tools.has('extension_tool'));return;
}
assert.equal(denied('write',{file_path:product}),true);assert.equal(denied('write',{file_path:dependency}),true);
assert.equal(denied('write',{file_path:other}),true);assert.equal(denied('write',{file_path:original}),true);
assert.equal(denied('write',{file_path:requestFile}),true);
assert.equal(denied('read',{file_path:original}),false);assert.equal(denied('write',{file_path:path.join(path.dirname(source),'new.json')}),false);
const tool=tools.get('extension_tool');assert(tool);
if(mode==='cancel'){
  const cancel=new AbortController(),started=path.join(root,process.argv[7],'started');
  const args={binding_id:'slow',input:[],output:[output]};
  assert.equal(denied('extension_tool',args),false);
  const active=tool.execute(args,{...exec,signal:cancel.signal});
  for(let attempt=0;attempt<300&&!fs.existsSync(started);attempt++)await new Promise(resolve=>setTimeout(resolve,20));
  assert(fs.existsSync(started));cancel.abort();const result=await active;
  assert.equal(result.reason,'action_cancelled',JSON.stringify(result));console.log(JSON.stringify(result));return;
}
const args={binding_id:'render',input:source,output:[output]};
assert.equal(denied('extension_tool',args),false);assert.equal(denied('extension_tool',{...args,output:other}),true);
assert.equal(denied('extension_tool',{...args,input:other}),true);assert.equal(denied('extension_tool',{...args,binding_id:'unlisted'}),true);
const result=await tool.execute(args,exec);assert.equal(result.status,'success',JSON.stringify(result));console.log(JSON.stringify(result));
})().catch(error=>{console.error(error);process.exitCode=1;});`;

export function runAll() {
  return runUnitCasesAsync([
    { name: 'DSH guard 的专业作者完整域、具名工具和普通作者实际施工授权沿真实 CLI 核对', run: () => inFixture('direct', async direct => {
      const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'story-native-sdk-'));
      try {
        const entry = stageManagedImageSdk(sdk);
        fs.writeFileSync(entry, nativeGuardDriver);
        const result = spawnSync(process.execPath, [entry, 'direct', source, output, other, original],
          { cwd: direct.root, env: { ...process.env, ...direct.env }, encoding: 'utf8', timeout: 15000, windowsHide: true });
        assert.equal(result.status, 0, result.stderr || result.error?.message);
        assert.equal(fs.readFileSync(path.join(direct.root, output), 'utf8'), 'WAIT FOR RECOVERY');
        assert.equal(fs.readFileSync(path.join(direct.root, other), 'utf8'), 'another request');
        await inFixture('ordinary', async ordinary => {
          const normal = spawnSync(process.execPath, [entry, 'ordinary', source, output, other, original],
            { cwd: ordinary.root, env: { ...process.env, ...ordinary.env }, encoding: 'utf8', timeout: 10000, windowsHide: true });
          assert.equal(normal.status, 0, normal.stderr || normal.error?.message);
        });
      } finally { fs.rmSync(sdk, { recursive: true, force: true }); }
    }) },
    { name: 'Goal 原签发工具读取本单图源，拒绝无授权路径、未知绑定及已交回的旧 invocation', run: () => inFixture('goal', async f => {
      const ok = await callTool(f, 'render', { input: [source], output });
      assert.equal(ok.status, 'success', JSON.stringify(ok));
      assert.deepEqual(JSON.parse((ok.observations as string[])[1]), grantFacts, '签发的主体、验收和来源投影原样交给工具');
      const document = outputRoot + '/AR/story.md';
      assert.deepEqual((ok.observations as string[]).slice(2), [document, 'false'], '首写前正文位置照样给出，由脚本自行判断是否已有');
      for (const [id, paths] of [['render', { input: other, output }], ['render', { input: source, output: original }],
        ['render', { input: [source, document], output }],
        ['unlisted', { input: source, output }]] as const) {
        const result = await callTool(f, id, paths);
        assert.equal(result.reason, 'extension_tool_not_authorized', JSON.stringify(result));
      }
      write(f.root, 'doc/extensions/story-fixture/render.mjs', 'export default () => ({status:"success",outputs:[]})');
      assert.equal((await callTool(f, 'render', { input: source, output })).reason, 'binding_unavailable');
      f.append({ type: 'agent_invoke_end', invoke_id: f.invokeId, phase });
      assert.equal((await callTool(f, 'render', { input: source, output })).reason, 'extension_tool_not_authorized');
      assert.equal(fs.readFileSync(path.join(f.root, original), 'utf8'), 'original requirement');
    }) },
    { name: '专业作者和读者按签发原件占用工具、写作与审读绑定，交回或换主后释放', run: async () => {
      const active = (root: string, binding?: string, ability = 'story-fixture') => extensionRequestsUsingAbility(root, ability, binding).requestIds;
      await inFixture('goal', async f => {
        assert(tryAcquireLock(path.join(f.runDir, RUN_LOCK_NAME), { run_id: goalRunId }));
        for (const binding of [undefined, 'render', 'writing']) assert.deepEqual(active(f.root, binding), [f.invokeId], String(binding));
        assert.deepEqual(active(f.root, 'reading'), [], '未实际使用的绑定不占用');
        assert.deepEqual(extensionRequestsUsingResources(f.root, [extensions], true).requestIds, [f.invokeId]);
        f.append({ type: 'agent_invoke_end', invoke_id: f.invokeId, phase });
        assert.deepEqual(active(f.root), []);
      });
      await inFixture('direct', async f => {
        assert.deepEqual(active(f.root, 'render'), [f.invokeId]);
        assert.deepEqual(active(f.root, undefined, 'other'), []);
        const reader = 'design-publication-verifier';
        const signed = JSON.parse(fs.readFileSync(path.join(f.runDir, 'phases', phase, f.invokeId, 'request-e1.json'), 'utf8'));
        const { extensionTools: _tools, ...material } = signed.context.workInput.material;
        const request = path.relative(f.root, path.join(f.runDir, 'phases', reader, 'reader-1', 'request-e1.json')).replace(/\\/g, '/');
        write(f.root, request, JSON.stringify({ ...signed, invoke_id: 'reader-1',
          context: { ...signed.context, phase: reader, attemptId: 'reader-1', workInput: { material } },
          write_boundary: { ...signed.write_boundary, executionRole: 'verifier', immutableInputPaths: [extensions + '/reading.md'] } }));
        assert.deepEqual(active(f.root), [f.invokeId, 'reader-1']);
        assert.deepEqual(active(f.root, 'reading'), ['reader-1']);
        assert.deepEqual((inspectExtensionRequest(f.root, request).bindings as Array<{ id: string }>).map(row => row.id), ['reading']);
        write(f.root, path.dirname(request) + '/design-result.json', '{}');
        assert.deepEqual(active(f.root), [f.invokeId]);
        f.release();
        const usage = extensionRequestsUsingAbility(f.root, 'story-fixture');
        assert.deepEqual([usage.requestIds, usage.inactiveRequests.map(row => row.reason)], [[], ['直接委派的交付锁已释放或换主']]);
      });
    } },
    { name: '原生工具 signal 经桥接 stdin 取消原工具并终止实际子进程树，未产生迟到写入', run: () => inFixture('goal', async f => {
      const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'story-native-cancel-'));
      try {
        const entry = stageManagedImageSdk(sdk);
        fs.writeFileSync(entry, nativeGuardDriver);
        const result = spawnSync(process.execPath, [entry, 'cancel', source, output, other, original, f.scratch],
          { cwd: f.root, env: { ...process.env, ...f.env }, encoding: 'utf8', timeout: 15000, windowsHide: true });
        assert.equal(result.status, 0, result.stderr || result.error?.message);
        await delay(2300);
        assert(!fs.existsSync(path.join(f.root, output)), 'cancelled renderer child must not write later');
      } finally { fs.rmSync(sdk, { recursive: true, force: true }); }
    }) },
    { name: '已到原请求截止时拒绝开始本地工具动作', run: () => inFixture('goal', async f => {
      assert.equal((await callTool(f, 'render', { input: source, output })).reason, 'request_deadline');
      assert(!fs.existsSync(path.join(f.root, output)));
    }, -1000) },
  ]);
}
