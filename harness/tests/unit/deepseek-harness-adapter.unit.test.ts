import { putPlugin } from './extension-test-fixture';
import { loadInstanceExtensions } from '../../extension-loader';
import { runUnitCasesAsync } from '../utils/unit-cases';
import assert from 'assert';
import { adapterModelBinding, freezeModelPin } from '../../scripts/utils/adapter-model';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import YAML from 'yaml';

import { clearFrameworkConfigCache } from '../../config';
import { __testing as checkInitTesting } from '../../scripts/check-init';
import { buildAdapterCatalogOrThrow } from '../../scripts/utils/adapter-catalog';
import {
  buildAgentSpawnEnv, defaultHeadlessInvokePlan, diagnoseAdapterForBinaryIssue,
  invokeAgentHeadless, providerSessionRebuildReason, resolveHeadlessInvokePlan, validateHeadlessBinaryForPlan, withInvocationAuthorization, withNativeReadonlyPlan,
} from '../../scripts/utils/agent-invoke';
import { loadGoalCapability, routeGoalCapability } from '../../scripts/utils/goal-adapter-capability';
import { resolveFinalModelPin } from '../../scripts/utils/goal-manifest-cli';
import { resolveTerminalEventParser } from '../../scripts/utils/codex-terminal-events';
import { executeInitTask, type InitExecutionContext } from '../../scripts/utils/init-task-executor';
import { emitInstanceSkillBridge } from '../../scripts/utils/instance-skill-bridge';
import { ensurePersonalSetup } from '../../scripts/utils/personal-setup-gate';
import { resolveInvokeHardCliFailure } from '../../scripts/utils/agent-invoke';
import { formatHeadlessBinaryIssue, type ResolvedHeadlessBinary } from '../../scripts/utils/headless-binary-resolve';
import type { UnitCaseResult } from '../run-unit';
import { validateAdapterModelPinValue } from '../../scripts/utils/goal-manifest';

const FRAMEWORK_ROOT = path.resolve(__dirname, '../../..');
const ADAPTER = 'deepseek-harness';
const unattended = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
const capability = () => loadGoalCapability(FRAMEWORK_ROOT, ADAPTER).capability!;

function write(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

function config(root: string, adapters: string[]): void {
  write(path.join(root, 'framework.config.json'), JSON.stringify({
    schema_version: '1.1', project_name: 'dsh-test', materialized_adapters: adapters,
    project_profile: 'generic',
    architecture: {
      outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
      module_inner_layers: ['shared'], inner_dependency_direction: 'upward',
      cross_module_exports_file: 'index.ets',
    },
    paths: { features_dir: 'doc/features' },
  }));
  clearFrameworkConfigCache();
}

function materialize(root: string, adapter: string, adapters: string[], mode: 'create' | 'update') {
  const ctx: InitExecutionContext = {
    projectRoot: root, harnessRoot: path.join(FRAMEWORK_ROOT, 'harness'),
    materializedAdapters: adapters,
    plan: { schema_version: '1.0', scope: 'project', mode, generated_at: '', tasks: [] },
  };
  return executeInitTask({
    id: `materialize-adapter:${adapter}`, title: adapter, category: 'adapter-bundle',
    scope: 'project', deps: ['ensure-config'], status: 'needed', default_action: 'run',
    skippable: false, allowed_actions: ['run'], params: { adapter },
  }, 'run', ctx);
}

async function withRoot(run: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-dsh-中文 space-'));
  try { await run(root); } finally {
    fs.rmSync(root, { recursive: true, force: true });
    clearFrameworkConfigCache();
  }
}

function invocation(root: string, prompt: string, binary: ResolvedHeadlessBinary, source = path.join(root, 'profiles', 'desktop', 'cordis.patch.yml')) {
  return resolveHeadlessInvokePlan(ADAPTER, capability(), unattended, prompt, {
    PROMPT_FILE: '', PROMPT: prompt, PROJECT_ROOT: root, FRAMEWORK_ROOT,
    SKILL_PATH: '', FEATURE: 'demo', PHASE: 'coding',
  }, adapterModelBinding(freezeModelPin({ adapter: ADAPTER, provider: 'fixture', value: 'fixture-model', config_source: source })), binary);
}

const settingsName = '@deepseek-ai/dsh-tool-subagent/model-selection-settings';
const settingsId = 'subagent-model-selection-settings';
const feedbackSettings = [
  { id: 'tool-subagent', name: '@deepseek-ai/dsh-tool-subagent', config: { provider: 'spawn', toolName: 'subagent', modelSelection: true } },
  { insert: [{ id: settingsId, name: settingsName, config: { enabled: true, allowedModels: [
    { provider: 'bailian', model: 'deepseek-v4.1-flash-1017' }, { provider: 'volcengine', model: 'deepseek-v4.1-flash' },
  ] } }] },
];

// 受控进程只回显传输事实；不是 DSH 输出协议或模型调用。
function fixtureBinary(root: string): ResolvedHeadlessBinary {
  const script = path.join(root, 'fixture.cjs');
  write(path.join(root, 'profiles', 'desktop', 'cordis.patch.yml'), YAML.stringify([{ id: 'llm-pi-ai', config: { providers: { fixture: { baseURL: 'https://fixture.invalid/v1', apiKeyEnv: 'FIXTURE_KEY', models: [{ id: 'fixture-model', contextWindow: 1000, input: ['text'] }] } } } }]));
  write(script, `
if (process.argv.includes('--dump-config')) {
  if (process.argv.some(arg => ['--json','--session-id','--permission-mode','--approval-policy'].includes(arg))) process.exit(1);
  const readonly = process.argv.some(arg => arg.endsWith('visual-readonly-patch.yaml')) && process.env.DSH_TEST_BAD_READONLY !== '1';
  const managed = process.argv.some(arg => arg.endsWith('managed-author-patch.yaml'));
  const scoped = process.argv.some(arg => arg.endsWith('managed-read-patch.yaml'));
  const bundledScope = ${JSON.stringify(pathToFileURL(path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/managed-read-scope.cjs')).href)};
  const mode = readonly ? 'read-only' : managed && process.env.DSH_TEST_BAD_MANAGED !== '1' ? 'workspace-write' : 'danger-full-access';
  const component = (id, plugin, config) => ({ id, name: '@deepseek-ai/dsh-' + plugin, config });
  const entries = [
    component('agent-default-model','agent-default-model',{provider:'fixture',model:'fixture-model'}),
    component('permission','permission-presets',{defaultPreset:mode,presets:{[mode]:{sandbox:mode,approval:'never'}}}),
    component('sandbox-policy','sandbox-policy',{mode,workspaceRoot:process.cwd()}),
    component('approval','user-approval',{policy:'never'}),
    component('fs-sandbox','fs-sandbox'),
    component('tool-fs','tool-fs',{read:true,readImage:true,write:!readonly,edit:!readonly,applyPatch:!readonly}),
    component('tool-fs-search','tool-fs-search'),
    component('tool-registry-native','tool-registry-native'),
    component('tool-todo','tool-todo'),
    component('subagent','subagent'),
    component('subagent-spawn-in-process','subagent-spawn-in-process',{providerName:process.env.DSH_TEST_CHILD_PROVIDER === '1'?'other':'spawn'}),
    component('subagent-fork-in-process','subagent-fork-in-process',{providerName:'fork'}),
    component('tool-subagent','tool-subagent',{provider:'spawn'}),
    component('tool-subagent-fork','tool-subagent',{provider:'fork'}),
    component('llm-pi-ai','llm-pi-ai',{providers:{fixture:{baseURL:'https://fixture.invalid/v1',apiKeyEnv:'FIXTURE_KEY',models:[{id:'fixture-model',contextWindow:1000,input:['text']}]}}}),
  ];
  if (scoped) {
    if (process.env.DSH_TEST_SCOPE_MISSING !== '1') entries.push({id:'maison-managed-read-scope',
      name: process.env.DSH_TEST_SCOPE_FOREIGN === '1' ? 'file:///outside-scope.cjs' : bundledScope});
    const inject = process.env.DSH_TEST_SCOPE_UNBOUND === '1'
      ? ['headlessStartup'] : ['headlessStartup','maisonManagedReadScope'];
    entries.push({...component('headless-runner','headless'), inject});
  }
  if (process.env.DSH_TEST_EXTRA_TOOL === '1') entries.push({id:'extra-configured-connector',name:'@deepseek-ai/dsh-mcp-manager'});
  if (process.env.DSH_TEST_CHILD_ROUTE === '1') entries.push({id:'extra-spawn',name:'@deepseek-ai/dsh-tool-subagent',config:{provider:'spawn',modelSelection:true}});
  if (process.env.DSH_TEST_CHILD_PRESET === '1') entries.push(component('preset-spawn','tool-subagent',{provider:'spawn',allowedAgentPresets:['external']}));
  if (process.env.DSH_TEST_EXEC_ALIAS === '1') entries.push({id:'alternate-command',name:'@deepseek-ai/dsh-tool-pwsh'});
  if (process.env.DSH_TEST_EXTERNAL === '1') entries.push({id:'unknown-provider',name:'@fixture/no-native-tool'});
  // Minimal fixture model of the reported insert/last-ID override only. Native composition is verified separately.
  const fs = require('fs'), path = require('path'), YAML = require(${JSON.stringify(require.resolve('yaml'))});
  const home = process.env.DSH_HOME;
  const layers = [path.join(home,'profiles','headless','cordis.patch.yml'), path.join(home,'cordis.patch.yml'),
    ...process.argv.flatMap((arg,i) => arg === '--patch' ? [process.argv[i+1]] : [])];
  for (const file of layers.filter(file => fs.existsSync(file))) {
    for (const patch of YAML.parse(fs.readFileSync(file,'utf8'), { customTags: [{ tag:'tag:yaml.org,2002:js', resolve:value=>value }] })) {
      if (patch.insert && !file.endsWith('managed-read-patch.yaml')) entries.push(...patch.insert);
      const target = entries.findLast(row => row.id === patch.id);
      if (!target || patch.name && patch.name !== target.name) continue;
      if (patch.id === 'tool-subagent') Object.assign(target.config, patch.config);
      if (patch.id === '${settingsId}' && patch.disabled !== undefined) target.disabled = patch.disabled;
    }
  }
  if (process.env.DSH_TEST_ENTRIES) entries.push(...JSON.parse(process.env.DSH_TEST_ENTRIES));
  if (process.env.DSH_TEST_MUTATE) {
    for (const [id, changes] of Object.entries(JSON.parse(process.env.DSH_TEST_MUTATE))) {
      const target = entries.find(row => row.id === id);
      Object.assign(target,changes);
    }
  }
  fs.appendFileSync(path.join(home,'dump.jsonl'), JSON.stringify({args:process.argv.slice(2,-1), home, cwd:process.cwd(),
    activeSettings:entries.filter(row=>row.name===${JSON.stringify(settingsName)} && row.disabled!==true).length,
    activeKnownId:entries.filter(row=>row.id==='${settingsId}' && row.disabled!==true).length,
    modelSelection:entries.find(row=>row.id==='tool-subagent').config?.modelSelection})+'\\n');
  if (process.env.DSH_TEST_SLOW_DUMP === '1') Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,300);
  if (process.env.DSH_TEST_INVALID_DUMP) { console.log(process.env.DSH_TEST_INVALID_DUMP); process.exit(0); }
  console.log(JSON.stringify(entries));
  process.exit(0);
}
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', text => { input += text; });
process.stdin.on('end', () => {
  if (process.env.DSH_TEST_WAIT === '1') { setInterval(() => {}, 1000); return; }
  if (process.env.DSH_TEST_USAGE === '1') {
    const step={type:'status',phase:'step_end',turn:1,step:1,usage:{inputTokens:2,cacheReadTokens:100,outputTokens:3}};
    for(const record of [{type:'session',sessionId:'usage-session'},step,step,{type:'status',phase:'turn_end',reason:{kind:'completed'}}])console.log(JSON.stringify(record));
    return;
  }
  process.stdout.write(JSON.stringify({
    input, cwd: process.cwd(), args: process.argv.slice(2),
    home: process.env.DSH_HOME,
    permission: process.env.DSH_PERMISSION_MODE,
    permissionKeys: Object.keys(process.env).filter(k => k.toUpperCase() === 'DSH_PERMISSION_MODE'),
    opaqueKeys: Object.keys(process.env).filter(k => k.toUpperCase() === 'MAISON_DSH_OPAQUE_INPUTS'),
    opaqueInputs: process.env.MAISON_DSH_OPAQUE_INPUTS,
    headless: process.env.MAISON_GOAL_HEADLESS
  }));
  process.stderr.write(process.env.DSH_TEST_FAIL === '1'
    ? 'dsh: model_error: fixture unavailable\\n'
    : 'dsh: reasoning:\\nInspect the workspace before answering.\\n');
  process.exitCode = process.env.DSH_TEST_FAIL === '1' ? 1 : 0;
});
`);
  if (process.platform === 'win32') {
    const shim = path.join(root, 'dsh.cmd');
    write(shim, '@echo off\nSET "dp0=%~dp0"\nSET "_prog=node"\n"%_prog%" "%dp0%\\fixture.cjs" %*\n');
    return { path: shim, kind: 'cmd' };
  }
  const executable = path.join(root, 'dsh');
  write(executable, `#!${process.execPath}\nrequire(${JSON.stringify(script)});\n`);
  fs.chmodSync(executable, 0o755);
  return { path: executable, kind: 'bare' };
}

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  {
    name: '桌面 DSH 命令缺失时提示菜单注册及新终端，不猜安装路径',
    run: () => {
      const issue = formatHeadlessBinaryIssue(ADAPTER, ['dsh'], null);
      assert(issue.includes('管理 dsh 命令… → 安装'));
      assert(issue.includes('新终端'));
      assert(!formatHeadlessBinaryIssue('opencode', ['opencode'], null).includes('DeepSeek'));
    },
  },
  {
    name: 'catalog、共享模板、固定权限与存储认证 patch 可被生产解析器消费',
    run: () => {
      assert(buildAdapterCatalogOrThrow(FRAMEWORK_ROOT).some(row => row.value === ADAPTER));
      const adapter = checkInitTesting.loadAdapter(ADAPTER);
      assert(adapter.yamlParseable);
      assert(adapter.declaredTemplatePaths.every(item => item.exists));
      assert.strictEqual(adapter.entryFile?.targetRel, 'AGENTS.md');
      assert(adapter.templateFiles.some(item => item.targetRel === '.dsh/rules/interaction-renderer.md'));
      const skills = adapter.templateFiles.filter(item => item.targetRel.startsWith('.dsh/skills/'));
      assert(skills.length > 0);
      for (const skill of skills) {
        const text = fs.readFileSync(path.join(FRAMEWORK_ROOT, skill.templateRel), 'utf8');
        const name = YAML.parse(text.split('---')[1]).name;
        assert(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name), name);
      }
      const loaded = loadGoalCapability(FRAMEWORK_ROOT, ADAPTER);
      assert(loaded.valid);
      assert.strictEqual(loaded.capability?.usage_capture, 'none');
      assert.strictEqual(loaded.capability?.tool_event_provenance, 'none');
      assert.strictEqual(routeGoalCapability(loaded, 'unattended', { unattendedPreflightOk: true }).kind, 'external_runner');
      assert.strictEqual(routeGoalCapability(loaded, 'attended').kind, 'in_session');
      assert.strictEqual(resolveTerminalEventParser(ADAPTER), 'deepseek_run_jsonl');
      const patch = path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/headless-patch.yaml');
      assert.deepStrictEqual(YAML.parse(fs.readFileSync(patch, 'utf8')).slice(0, 4), [
        { id: 'permission', config: { defaultPreset: 'danger-full-access' } },
        { id: 'credentials', disabled: false },
        { id: 'authorization', disabled: false },
        { id: 'deepseek-account', disabled: false },
      ]);
    },
  },
  {
    name: 'CREATE/UPDATE、多 adapter 共存、实例跳板清理与用户文件保护复用生产链',
    run: () => withRoot(root => {
      const adapters = ['generic', 'claude', 'opencode', ADAPTER];
      config(root, adapters);
      write(path.join(root, '.dsh/skills/user-owned/SKILL.md'), '# User skill\n');
      for (const adapter of adapters) materialize(root, adapter, adapters, 'create');
      const entry = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
      const skillPath = path.join(root, '.dsh/skills/goal-mode/SKILL.md');
      const before = fs.readFileSync(skillPath, 'utf8');
      assert(before.includes('framework/skills/project/goal-mode/SKILL.md'));
      assert(!before.includes('RESOLVED_ADAPTER'));
      assert.strictEqual(before, fs.readFileSync(path.join(root, '.opencode/skill/goal-mode/SKILL.md'), 'utf8'));
      assert(fs.existsSync(path.join(root, '.agents/skills/coding/SKILL.md')));
      assert(fs.existsSync(path.join(root, '.claude/commands/framework-init.md')));
      materialize(root, ADAPTER, adapters, 'update');
      assert.strictEqual(fs.readFileSync(skillPath, 'utf8'), before);
      assert.strictEqual(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'), entry);
      assert.strictEqual(fs.readFileSync(path.join(root, '.dsh/skills/user-owned/SKILL.md'), 'utf8'), '# User skill\n');

      const extension = putPlugin(root, 'customer', { declaration: { provides: { skills: { 'customer-context': 'skills/customer-context/SKILL.md' } } },
        files: { 'skills/customer-context/SKILL.md': '# Customer context' } });
      const source = path.join(extension, 'skills/customer-context/SKILL.md');
      const options = { repoRoot: root, frameworkDir: FRAMEWORK_ROOT, agentAdapter: ADAPTER };
      assert.strictEqual(emitInstanceSkillBridge({ ...options, skills: loadInstanceExtensions(root).manualSkills }).filesWritten.length, 1);
      const bridge = path.join(root, '.dsh/skills/customer-context/SKILL.md');
      assert(fs.readFileSync(bridge, 'utf8').includes('doc/extensions/customer/skills/customer-context/SKILL.md'));
      assert.strictEqual(emitInstanceSkillBridge({ ...options, skills: loadInstanceExtensions(root).manualSkills }).filesWritten.length, 0);
      fs.unlinkSync(source);
      assert.strictEqual(emitInstanceSkillBridge({ ...options, skills: loadInstanceExtensions(root).manualSkills }).filesRemoved.length, 1);
      assert(!fs.existsSync(bridge));
      assert(fs.existsSync(path.join(root, '.dsh/skills/user-owned/SKILL.md')));
    }),
  },
  {
    name: '个人设置：单 DSH 自动选择，多 adapter 保留选择权',
    run: () => withRoot(root => {
      config(root, [ADAPTER]);
      write(path.join(root, 'AGENTS.md'), '# project\n');
      const single = ensurePersonalSetup(root, { requiredPrerequisites: new Set(['agent_adapter']) });
      assert(single.ok, JSON.stringify(single));
      assert.strictEqual(JSON.parse(fs.readFileSync(path.join(root, 'framework.local.json'), 'utf8')).agent_adapter, ADAPTER);
      fs.unlinkSync(path.join(root, 'framework.local.json'));
      config(root, [ADAPTER, 'opencode']);
      const multiple = ensurePersonalSetup(root, { requiredPrerequisites: new Set(['agent_adapter']) });
      assert(!multiple.ok);
      assert.strictEqual(multiple.code, 'needs_adapter_choice');
      assert(multiple.candidates.includes(ADAPTER));
    }),
  },
  {
    name: '环境注入覆盖父值及大小写变体、调用方残值；其它 adapter 不受影响',
    run: () => {
      const base = { DSH_PERMISSION_MODE: 'workspace-write', Dsh_Permission_Mode: 'read-only', SAFE: 'keep' };
      const env = buildAgentSpawnEnv(base, { dsh_permission_mode: 'workspace-write' }, ADAPTER);
      assert.strictEqual(env.DSH_PERMISSION_MODE, 'danger-full-access');
      assert.deepStrictEqual(Object.keys(env).filter(k => k.toUpperCase() === 'DSH_PERMISSION_MODE'), ['DSH_PERMISSION_MODE']);
      assert.strictEqual(env.SAFE, 'keep');
      assert.strictEqual(base.DSH_PERMISSION_MODE, 'workspace-write');
      assert.strictEqual(buildAgentSpawnEnv(base, undefined, 'opencode').DSH_PERMISSION_MODE, 'workspace-write');
    },
  },
  {
    name: 'DSH 支持完整模型 pin；旧无 pin 只读可用，执行边界等待',
    run: () => {
      const result = resolveFinalModelPin({ effectiveAdapter: ADAPTER, cliValue: 'fixture-model', isResume: false, hasManifestFlag: false,
        isSuccessor: false, overrideManifest: false, overrideAdapter: false });
      assert(result.ok && result.pin?.value === 'fixture-model');
    },
  },
  {
    name: '生产 plan → invoke：stdin/cwd/父权限覆盖/文本退出码，包含 Windows guardian',
    run: () => withRoot(async root => {
      const binary = fixtureBinary(root);
      const prompt = '中文 "quoted" `literal` %PATH%\n' + 'long input\n'.repeat(1000);
      const plan = invocation(root, prompt, binary);
      const patch = path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/headless-patch.yaml');
      assert.deepStrictEqual(plan.argv, [binary.path, '--profile', 'headless', '--patch', path.join(root, 'profiles', 'desktop', 'cordis.patch.yml'), '--patch', patch, '--json']);
      assert.strictEqual(plan.stdin, prompt);
      assert.strictEqual(plan.adapterName, ADAPTER);
      assert.strictEqual(diagnoseAdapterForBinaryIssue(plan), ADAPTER);
      assert(validateHeadlessBinaryForPlan(ADAPTER, plan).ok);
      assert.deepStrictEqual(defaultHeadlessInvokePlan(
        ADAPTER, unattended, prompt, plan.modelBinding, binary,
      ).argv, plan.argv);
      const modes = process.platform === 'win32' ? [false, true] : [false];
      for (const guardian of modes) {
        const result = await invokeAgentHeadless(plan, root, {
          timeoutMs: 15000, usageCapture: 'none',
          extraEnv: { DSH_PERMISSION_MODE: 'workspace-write', Dsh_Permission_Mode: 'read-only' },
          ...(guardian ? { containment: { runId: 'dsh-unit', invokeId: 'success' } } : {}),
        });
        assert.strictEqual(result.exitCode, 0, JSON.stringify({
          guardian, stderr: result.stderr, spawn_error: result.spawn_error,
          timed_out: result.timed_out, signal: result.signal,
        }));
        const received = JSON.parse(result.stdout);
        assert.strictEqual(received.input, prompt);
        assert.strictEqual(received.cwd.toLowerCase(), root.toLowerCase());
        assert.deepStrictEqual(received.args, ['--profile', 'headless', '--patch', path.join(root, 'profiles', 'desktop', 'cordis.patch.yml'), '--patch', patch, '--json']);
        assert.strictEqual(received.permission, 'danger-full-access');
        assert.deepStrictEqual(received.permissionKeys, ['DSH_PERMISSION_MODE']);
        assert.strictEqual(received.headless, '1');
        assert.strictEqual(result.usage?.confidence, 'proxy');
        assert.strictEqual(result.usage?.input_tokens, null);
        assert.strictEqual(resolveInvokeHardCliFailure(result), null);
      }
      const failed = await invokeAgentHeadless(plan, root, {
        timeoutMs: 10000, extraEnv: { DSH_TEST_FAIL: '1' },
      });
      assert.strictEqual(failed.exitCode, 1);
      assert(failed.stderr.includes('dsh: model_error: fixture unavailable'));
      assert(!failed.completion_observed);
      assert(!failed.timed_out);
    }),
  },
  {
    name: 'DSH production invoke retains native step usage once without changing other adapter capture',
    run: () => withRoot(async root => {
      const plan = invocation(root, 'usage replay', fixtureBinary(root));
      const result = await invokeAgentHeadless(plan, root, { usageCapture: 'none', timeoutMs: 10000,
        outputLogPath: path.join(root, 'agent-output.log'), extraEnv: { DSH_TEST_USAGE: '1' } });
      assert.strictEqual(result.exitCode, 0, result.stderr);
      assert.strictEqual(result.usage?.input_tokens, 2); assert.strictEqual(result.usage?.observed_cache_read_tokens, 100);
      assert.strictEqual(result.usage?.output_tokens, 3); assert.strictEqual(result.usage?.requests, 1);
      assert.strictEqual(result.usage?.cost_estimate, null);
    }),
  },
  {
    name: '生产 invoke：spawn 失败和超时回收不被文本终稿掩盖',
    run: () => withRoot(async root => {
      fixtureBinary(root);
      const missing = invocation(root, 'test', { path: path.join(root, 'missing-dsh.exe'), kind: 'exe' });
      assert(!validateHeadlessBinaryForPlan(ADAPTER, {
        ...missing, resolvedBinary: { ...missing.resolvedBinary!, inaccessible: true },
      }).ok);
      const failed = await invokeAgentHeadless(missing, root, { timeoutMs: 1000 });
      assert.notStrictEqual(failed.exitCode, 0);
      assert(failed.spawn_error);
      const plan = invocation(root, 'test', fixtureBinary(root));
      const timed = await invokeAgentHeadless(plan, root, {
        timeoutMs: 800, extraEnv: { DSH_TEST_WAIT: '1' },
      });
      assert(timed.timed_out);
      assert.notStrictEqual(timed.exitCode, 0);
      assert(!timed.completion_observed);
      if (timed.pid) assert.throws(() => process.kill(timed.pid!, 0));
    }),
  },
];

cases.push({
  name: '4e92 DSH production precheck and spawn use the same readonly intent without changing development permissions',
  run: () => withRoot(async root => {
    const binary = fixtureBinary(root), developer = invocation(root, 'development', binary);
    const script = path.join(root, 'fixture.cjs'), count = path.join(root, 'requests.jsonl');
    fs.appendFileSync(script, '\nif(!process.argv.includes("--dump-config"))require("fs").appendFileSync(' + JSON.stringify(count) + ',"started\\n");\n');
    const source = developer.argv[developer.argv.indexOf('--patch') + 1];
    const visual = { ...developer, readonlyInvocation: true as const, argv: [binary.path, '--profile', 'headless', '--patch', source, '--patch', path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/visual-readonly-patch.yaml'), '--json'] };
    const extraEnv = { DSH_PERMISSION_MODE: 'danger-full-access', dsh_permission_mode: 'workspace-write', Dsh_Permission_Mode: 'danger-full-access' };
    const dev = await invokeAgentHeadless(developer, root, { extraEnv });
    assert.strictEqual(JSON.parse(dev.stdout).permission, 'danger-full-access');
    const readonly = await invokeAgentHeadless(visual, root, { readonlyInvocation: true, extraEnv });
    assert.strictEqual(readonly.exitCode, 0, readonly.stderr);
    assert.strictEqual(readonly.readonly_enforced, true);
    assert.strictEqual(JSON.parse(readonly.stdout).permission, 'read-only');
    assert.deepStrictEqual(JSON.parse(readonly.stdout).permissionKeys, ['DSH_PERMISSION_MODE']);
    const resumed = await invokeAgentHeadless(visual, root, { readonlyInvocation: true, extraEnv, providerSessionId: 'session-fixture' });
    assert.strictEqual(resumed.exitCode, 0, resumed.stderr);
    assert.deepStrictEqual(JSON.parse(resumed.stdout).args.slice(-6),
      ['--session-id', 'session-fixture', '--permission-mode', 'read-only', '--approval-policy', 'never']);
    const started = fs.readFileSync(count, 'utf8');
    const bad = await invokeAgentHeadless(visual, root, { readonlyInvocation: true, extraEnv: { ...extraEnv, DSH_TEST_BAD_READONLY: '1' } });
    assert(bad.skipped && bad.stderr.includes('只读权限补丁未生效'));
    const missing = await invokeAgentHeadless({ ...visual, argv: visual.argv.filter(arg => !arg.endsWith('visual-readonly-patch.yaml')) }, root, { readonlyInvocation: true });
    assert(missing.stderr.includes('readonly patch must be last'));
    const overrides = await invokeAgentHeadless({ ...visual, argv: [...visual.argv, '--permission-mode=workspace-write'] }, root, { readonlyInvocation: true });
    assert(overrides.stderr.includes('readonly invocation owns session and permission options'));
    const mcp = await invokeAgentHeadless(visual, root, { readonlyInvocation: true, extraEnv: { ...extraEnv, DSH_TEST_EXTRA_TOOL: '1' } });
    assert(mcp.skipped && mcp.stderr.includes('extra-configured-connector'));
    const child = await invokeAgentHeadless(visual, root, { readonlyInvocation: true, extraEnv: { ...extraEnv, DSH_TEST_CHILD_ROUTE: '1' } });
    assert(child.skipped && child.stderr.includes('extra-spawn'));
    assert.strictEqual(fs.readFileSync(count, 'utf8'), started, 'bad readonly configuration must not reach a model request');
    assert.strictEqual(buildAgentSpawnEnv(extraEnv, extraEnv, ADAPTER).DSH_PERMISSION_MODE, 'danger-full-access');
    assert.strictEqual(buildAgentSpawnEnv(extraEnv, extraEnv, ADAPTER, true).DSH_PERMISSION_MODE, 'read-only');
  }),
});

cases.push({
  name: 'original DSH managed execution narrows fresh and resumed authors and read-only calls before spawning',
  run: () => withRoot(async root => {
    const binary = fixtureBinary(root), author = invocation(root, 'neutral author', binary);
    const count = path.join(root, 'requests.jsonl');
    fs.appendFileSync(path.join(root, 'fixture.cjs'),
      '\nif(!process.argv.includes("--dump-config"))require("fs").appendFileSync(' + JSON.stringify(count) + ',"started\\n");\n');
    const authorization = { ...unattended, managed_execution_only: true as const };
    for (const providerSessionId of [undefined, 'session-fixture']) {
      const result = await invokeAgentHeadless(author, root, { authorization, providerSessionId,
        extraEnv: { Dsh_Permission_Mode: 'danger-full-access',
          MAISON_DSH_OPAQUE_INPUTS: 'caller placeholder', maison_dsh_opaque_inputs: 'caller alias' } });
      assert.strictEqual(result.exitCode, 0, result.stderr);
      const spawn = JSON.parse(result.stdout);
      assert.strictEqual(spawn.permission, 'workspace-write');
      assert.deepStrictEqual(spawn.permissionKeys, ['DSH_PERMISSION_MODE']);
      assert.deepStrictEqual(spawn.opaqueKeys, ['MAISON_DSH_OPAQUE_INPUTS']);
      assert(Array.isArray(JSON.parse(spawn.opaqueInputs).files));
      assert.deepStrictEqual(spawn.args.slice(spawn.args.indexOf('--json') - 6), ['--patch',
        path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/managed-author-patch.yaml'), '--patch',
        path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/managed-subagent-model-patch.yaml'), '--patch',
        path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/managed-read-patch.yaml'), '--json',
        '--permission-mode', 'workspace-write', '--approval-policy', 'never',
        ...(providerSessionId ? ['--session-id', providerSessionId] : [])]);
    }
    const at = author.argv.indexOf('--json');
    const independent = { ...author, readonlyInvocation: true as const, argv: [...author.argv.slice(0, at),
      '--patch', path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/visual-readonly-patch.yaml'), ...author.argv.slice(at)] };
    const verified = await invokeAgentHeadless(independent, root, { authorization, readonlyInvocation: true, providerSessionId: 'session-fixture' });
    assert.strictEqual(verified.exitCode, 0, verified.stderr);
    assert.strictEqual(verified.readonly_enforced, true);
    const readonlySpawn = JSON.parse(verified.stdout);
    assert.strictEqual(readonlySpawn.permission, 'read-only');
    assert.deepStrictEqual(readonlySpawn.args.slice(readonlySpawn.args.indexOf('--json') - 6, readonlySpawn.args.indexOf('--json')),
      ['--patch', path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/visual-readonly-patch.yaml'),
        '--patch', path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/managed-subagent-model-patch.yaml'),
        '--patch', path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/managed-read-patch.yaml')]);
    const started = fs.readFileSync(count, 'utf8');
    for (const flag of ['BAD_MANAGED', 'EXTRA_TOOL', 'EXEC_ALIAS', 'EXTERNAL', 'CHILD_PRESET', 'CHILD_PROVIDER',
      'SCOPE_MISSING', 'SCOPE_FOREIGN', 'SCOPE_UNBOUND']) {
      const rejected = await invokeAgentHeadless(author, root, { authorization, extraEnv: { ['DSH_TEST_' + flag]: '1' } });
      assert(rejected.skipped && rejected.stderr.includes('provider_authorization_unsupported'), flag + ' ' + rejected.stderr);
    }
    assert.strictEqual(fs.readFileSync(count, 'utf8'), started);
    assert.throws(() => withInvocationAuthorization({ ...author, adapterName: 'codex' }, { authorization }), /provider_authorization_unsupported/);
    assert.strictEqual(providerSessionRebuildReason(ADAPTER, { authorization, previousAuthorization: unattended }), 'provider_session_authorization_changed');
    assert.strictEqual(providerSessionRebuildReason(ADAPTER, { authorization, previousAuthorization: authorization }), undefined);
  }),
});

const managedAuthorization = { ...unattended, managed_execution_only: true as const };
const dshPatch = (file: string) => path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness', file);
const subagentPatch = dshPatch('managed-subagent-model-patch.yaml');
function latestDump(root: string) {
  return JSON.parse(fs.readFileSync(path.join(root, 'dump.jsonl'), 'utf8').trimEnd().split('\n').at(-1)!);
}

cases.push({
  name: 'DSH managed same-source headless is loaded once, including physical profile aliases',
  run: () => withRoot(async root => {
    const binary = fixtureBinary(root);
    const desktop = path.join(root, 'profiles', 'desktop', 'cordis.patch.yml');
    const headless = path.join(root, 'profiles', 'headless', 'cordis.patch.yml');
    write(headless, YAML.stringify([...YAML.parse(fs.readFileSync(desktop, 'utf8')), ...feedbackSettings]));
    const before = fs.readFileSync(headless);
    assert.deepStrictEqual(YAML.parse(fs.readFileSync(subagentPatch, 'utf8')), [{ id: settingsId, name: settingsName, disabled: true }]);
    for (const readonly of [false, true]) {
      const plan = withNativeReadonlyPlan(invocation(root, 'fixture', binary, headless), FRAMEWORK_ROOT, readonly);
      const options = { authorization: managedAuthorization, readonlyInvocation: readonly };
      const launcher = ['--profile', 'headless', '--patch', dshPatch('headless-patch.yaml'),
        '--patch', dshPatch(readonly ? 'visual-readonly-patch.yaml' : 'managed-author-patch.yaml'),
        '--patch', subagentPatch, '--patch', dshPatch('managed-read-patch.yaml')];
      for (const providerSessionId of [undefined, 'session-original-role']) {
        const result = await invokeAgentHeadless(plan, root, { ...options, providerSessionId });
        assert.equal(result.exitCode, 0, result.stderr);
        const actual = JSON.parse(result.stdout);
        assert.deepStrictEqual(actual.args, [...launcher, '--json', '--permission-mode', readonly ? 'read-only' : 'workspace-write',
          '--approval-policy', 'never', ...(providerSessionId ? ['--session-id', providerSessionId] : [])]);
        const dump = latestDump(root);
        assert.deepStrictEqual(dump.args, launcher);
        assert.equal(dump.home, actual.home);
        assert.equal(dump.cwd, actual.cwd);
        assert.equal(dump.activeSettings, 0);
        assert.equal(dump.modelSelection, false);
      }
      assert.deepStrictEqual(withInvocationAuthorization(plan, { authorization: unattended, readonlyInvocation: readonly }).argv, plan.argv);
    }
    const aliasDir = path.join(root, 'profiles', 'headless-alias');
    fs.symlinkSync(path.dirname(headless), aliasDir, process.platform === 'win32' ? 'junction' : 'dir');
    const linked = path.join(root, 'profiles', 'linked', 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(linked));
    fs.linkSync(headless, linked);
    for (const alias of [path.join(aliasDir, 'cordis.patch.yml'), linked, ...(process.platform === 'win32' ? [headless.toUpperCase()] : [])]) {
      const plan = invocation(root, 'alias', binary, alias);
      const authorized = withInvocationAuthorization(plan, { authorization: managedAuthorization });
      assert(!authorized.argv.includes(alias));
      assert.equal(authorized.argv.filter(arg => arg === subagentPatch).length, 1);
      assert.equal(authorized.modelBinding, plan.modelBinding, 'keep the exact frozen source');
    }
    assert.deepStrictEqual(fs.readFileSync(headless), before);
    const ordinary = await invokeAgentHeadless(invocation(root, 'ordinary', binary, headless), root, { authorization: unattended });
    assert.equal(ordinary.exitCode, 0, ordinary.stderr);
    assert.equal(latestDump(root).modelSelection, true);
    assert(!JSON.parse(ordinary.stdout).args.includes(subagentPatch));
  }),
});

cases.push({
  name: 'DSH managed distinct frontend overlays use precise settings coverage on both sides',
  run: () => withRoot(async root => {
    const binary = fixtureBinary(root);
    const desktop = path.join(root, 'profiles', 'desktop', 'cordis.patch.yml');
    const headless = path.join(root, 'profiles', 'headless', 'cordis.patch.yml');
    const model = YAML.parse(fs.readFileSync(desktop, 'utf8'));
    write(headless, YAML.stringify([...model, ...feedbackSettings]));
    write(desktop, YAML.stringify([...model, ...feedbackSettings]));
    const original = [fs.readFileSync(headless), fs.readFileSync(desktop)];
    for (const readonly of [false, true]) {
      const plan = withNativeReadonlyPlan(invocation(root, 'two layers', binary), FRAMEWORK_ROOT, readonly);
      const result = await invokeAgentHeadless(plan, root, { authorization: managedAuthorization, readonlyInvocation: readonly });
      assert.equal(result.exitCode, 0, result.stderr);
      const expected = ['--profile', 'headless', '--patch', subagentPatch, '--patch', desktop, '--patch', dshPatch('headless-patch.yaml'),
        '--patch', dshPatch(readonly ? 'visual-readonly-patch.yaml' : 'managed-author-patch.yaml'),
        '--patch', subagentPatch, '--patch', dshPatch('managed-read-patch.yaml')];
      const actual = JSON.parse(result.stdout);
      assert.deepStrictEqual(actual.args.slice(0, actual.args.indexOf('--json')), expected);
      assert.deepStrictEqual(latestDump(root).args, expected);
      assert.equal(latestDump(root).activeSettings, 0);
      assert.equal(latestDump(root).modelSelection, false);
      assert.equal(JSON.parse(plan.modelBinding!).config_source, desktop);
      assert.equal(latestDump(root).home, root);
    }
    assert.deepStrictEqual([fs.readFileSync(headless), fs.readFileSync(desktop)], original);
    write(headless, YAML.stringify(model));
    const single = await invokeAgentHeadless(invocation(root, 'single', binary), root, { authorization: managedAuthorization });
    assert.equal(single.exitCode, 0, single.stderr);
    assert.equal(latestDump(root).activeSettings, 0);
    // The two native layers are already combined by DSH before the first CLI patch.
    write(headless, YAML.stringify([...model, ...feedbackSettings]));
    write(path.join(root, 'cordis.patch.yml'), YAML.stringify(feedbackSettings));
    const duplicate = await invokeAgentHeadless(invocation(root, 'overlap', binary), root, { authorization: managedAuthorization });
    assert(duplicate.skipped && duplicate.exitCode !== 0);
    assert.equal(latestDump(root).activeSettings, 1);
    assert.match(duplicate.stderr, /subagent-model-selection-settings.*同一 ID 有多份/);
    assert(!duplicate.stderr.includes('disabled: true'));
  }),
});

cases.push({
  name: 'DSH managed diagnostics distinguish actual component identity, active groups, and precise optional coverage',
  run: () => withRoot(async root => {
    const binary = fixtureBinary(root);
    const source = path.join(root, 'profiles', 'desktop', 'cordis.patch.yml');
    const model = YAML.parse(fs.readFileSync(source, 'utf8'));
    write(source, YAML.stringify([...model, { insert: [{ id: settingsId, name: '@deepseek-ai/dsh-tool-todo' }] }]));
    const author = invocation(root, 'valid same ID', binary);
    const okay = await invokeAgentHeadless(author, root, { authorization: managedAuthorization });
    assert.equal(okay.exitCode, 0, okay.stderr);
    assert.equal(latestDump(root).activeKnownId, 1, 'exact name mismatch must leave an allowed component active');
    write(source, YAML.stringify([...model, { insert: [{ id: settingsId, name: '@fixture/unrecognized-tool' }] }]));
    const rejected = await invokeAgentHeadless(author, root, { authorization: managedAuthorization });
    assert(rejected.skipped && rejected.exitCode !== 0);
    assert.match(rejected.stderr, /subagent-model-selection-settings.*@fixture\/unrecognized-tool/);
    assert(!rejected.stderr.includes('disabled: true'));
    write(source, YAML.stringify(model));
    const verifier = withNativeReadonlyPlan(author, FRAMEWORK_ROOT, true);
    const entries = [
      { id: 'extra-subagent-model-settings', name: settingsName },
      { id: 'alternate-shell', name: '@deepseek-ai/dsh-tool-pwsh' },
      { id: 'extra-mcp', name: '@deepseek-ai/dsh-mcp-manager' },
      { id: 'configured-provider', name: '@fixture/new-provider' },
      { id: 'inactive-tool', name: '@fixture/unused', disabled: true },
      { id: 'enabled-group', group: true, config: [
        { id: 'grouped-provider', name: '@fixture/group-provider' },
        { id: 'inactive-group', group: true, disabled: true, config: [{ id: 'unreachable-item', name: '@fixture/ignored' }] },
      ] },
      { id: 'duplicate-shell', name: '@deepseek-ai/dsh-tool-pwsh' },
      { id: 'duplicate-shell', name: '@deepseek-ai/dsh-tool-pwsh', disabled: true },
    ];
    const result = await invokeAgentHeadless(verifier, root, { authorization: managedAuthorization, readonlyInvocation: true,
      extraEnv: { DSH_TEST_ENTRIES: JSON.stringify(entries), DSH_TEST_CHILD_ROUTE: '1', DSH_TEST_CHILD_PRESET: '1' } });
    assert(result.skipped && result.exitCode !== 0 && result.stdout === '');
    assert.match(result.stderr, /^provider_authorization_unsupported: DSH 受管执行（只读独审\/read-only）/);
    for (const id of ['extra-subagent-model-settings', 'alternate-shell', 'extra-mcp', 'configured-provider', 'grouped-provider',
      'duplicate-shell', 'extra-spawn', 'preset-spawn']) assert(result.stderr.includes(id), id);
    for (const id of ['inactive-tool', 'unreachable-item', 'enabled-group']) assert(!result.stderr.includes(id), id);
    assert.match(result.stderr, /id: extra-subagent-model-settings\r?\n\s+name: .*model-selection-settings/);
    assert.match(result.stderr, /id: alternate-shell\r?\n\s+name: .*tool-pwsh/);
    assert(!result.stderr.includes('id: configured-provider'));
    assert(!result.stderr.includes('id: duplicate-shell'));
    assert.match(result.stderr, /恢复为标准 ID subagent-model-selection-settings/);
    assert.match(result.stderr, /modelSelection.*false/);
    assert.match(result.stderr, /allowedAgentPresets.*未设置/);
    assert.match(result.stderr, /未启动模型请求/);
  }),
});

cases.push({
  name: 'DSH managed diagnostics name the violated role fields and redact config, paths, endpoints and parse exceptions',
  run: () => withRoot(async root => {
    const binary = fixtureBinary(root);
    const author = invocation(root, 'diagnostics', binary);
    const count = path.join(root, 'requests.jsonl');
    fs.appendFileSync(path.join(root, 'fixture.cjs'),
      '\nif(!process.argv.includes("--dump-config"))require("fs").appendFileSync(' + JSON.stringify(count) + ',"started\\n");\n');
    const badScope = 'C:/sensitive/hidden-location';
    const secret = 'sk-fixture-private-12345';
    const endpoint = 'https://sensitive-endpoint.invalid/provider';
    const entries = [
      { id: badScope, name: endpoint, config: { key: secret, marker: 'large-opaque-config-marker' } },
      { id: secret, name: '@fixture/token-encoded-12345' },
      { id: 'control\u0001identity', name: '@fixture/valid-provider' },
      { id: 'approval', name: '@fixture/foreign-approval' },
      { id: 'skill-filesystem', name: '@deepseek-ai/dsh-skill-filesystem', config: { customSkillDirs: [badScope] } },
    ];
    const mutations = {
      permission: { config: { defaultPreset: 'danger-full-access', presets: {} } },
      'fs-sandbox': { disabled: true },
      'sandbox-policy': { config: { mode: 'danger-full-access', workspaceRoot: badScope, additionalWritableRoots: [badScope] } },
      'tool-fs': { config: { read: false, readImage: false, write: false, edit: false, applyPatch: false } },
      'tool-subagent': { config: { provider: 'external', agentPreset: secret, agentOptions: { endpoint }, modelDiscovery: true } },
    };
    const result = await invokeAgentHeadless(author, root, { authorization: managedAuthorization, extraEnv: {
      DSH_TEST_ENTRIES: JSON.stringify(entries), DSH_TEST_MUTATE: JSON.stringify(mutations), DSH_TEST_SCOPE_UNBOUND: '1',
    } });
    assert(result.skipped && result.exitCode !== 0);
    assert.match(result.stderr, /^provider_authorization_unsupported: DSH 受管执行（作者\/workspace-write）/);
    for (const field of ['permission.defaultPreset', 'permission.presets', 'approval', 'fs-sandbox',
      'sandbox-policy.mode', 'sandbox-policy.workspaceRoot', 'sandbox-policy.additionalWritableRoots', 'tool-fs.read',
      'tool-fs.readImage', 'tool-fs.write', 'headless-runner.inject', 'skill-filesystem', 'modelDiscovery', 'agentPreset', 'agentOptions']) {
      assert(result.stderr.includes(field), field);
    }
    assert(!result.stderr.includes('disabled: true'));
    const wrongRoute = await invokeAgentHeadless(author, root, { authorization: managedAuthorization, extraEnv: { DSH_TEST_MUTATE: JSON.stringify({
      'llm-pi-ai': { config: { providers: { fixture: { baseURL: endpoint, apiKeyEnv: secret, models: [{ id: 'fixture-model', contextWindow: 1, input: ['text'] }] } } } },
    }) } });
    assert(wrongRoute.skipped);
    assert.match(wrongRoute.stderr, /baseURL.*apiKeyEnv.*contextWindow/);
    assert.match(wrongRoute.stderr, /headless\/home/);
    const wrongModel = await invokeAgentHeadless(author, root, { authorization: managedAuthorization, extraEnv: {
      DSH_TEST_MUTATE: JSON.stringify({ 'agent-default-model': { config: { provider: endpoint, model: secret, reasoningEffort: 'high' } } }),
    } });
    assert(wrongModel.skipped);
    assert.match(wrongModel.stderr, /provider、model、reasoningEffort/);
    const invalid = await invokeAgentHeadless(author, root, { authorization: managedAuthorization,
      extraEnv: { DSH_TEST_INVALID_DUMP: 'invalid: [' + secret } });
    assert(invalid.skipped);
    assert.match(invalid.stderr, /最终配置无法与前台模型来源精确核对/);
    const missing = await invokeAgentHeadless({ ...author, modelBinding: undefined }, root, { authorization: managedAuthorization });
    assert(missing.skipped);
    assert.match(missing.stderr, /原生模型来源配置无法核实/);
    for (const failure of [result, wrongRoute, wrongModel, invalid, missing]) {
      for (const marker of [badScope, secret, endpoint, 'large-opaque-config-marker', 'token-encoded-12345', 'control\u0001identity', root]) {
        assert(!failure.stderr.includes(marker), 'private fixture data leaked');
      }
    }
    assert(!fs.existsSync(count), 'all failures must stop before the model request');
  }),
});

cases.push({
  name: 'DSH managed precheck and actual launch honor existing cancellation and deadline',
  run: () => withRoot(async root => {
    const binary = fixtureBinary(root), author = invocation(root, 'cancel', binary);
    const controls = { authorization: managedAuthorization, extraEnv: { DSH_TEST_SLOW_DUMP: '1' } };
    let launches = 0;
    const beforeSpawn = () => { launches++; };
    const aborted = new AbortController();
    aborted.abort();
    const before = await invokeAgentHeadless(author, root, { ...controls, beforeSpawn, signal: aborted.signal });
    assert(before.interrupted && before.exitCode !== 0);
    const during = new AbortController();
    const timer = setTimeout(() => during.abort(), 100);
    const canceled = await invokeAgentHeadless(author, root, { ...controls, beforeSpawn, signal: during.signal });
    clearTimeout(timer);
    assert(canceled.interrupted && canceled.exitCode !== 0);
    const expired = await invokeAgentHeadless(author, root, { ...controls, beforeSpawn, deadlineMs: Date.now() + 100 });
    assert(expired.timed_out && expired.exitCode !== 0);
    assert.equal(launches, 0);
    const running = new AbortController();
    const after = await invokeAgentHeadless(author, root, { ...controls, beforeSpawn, extraEnv: { DSH_TEST_WAIT: '1' },
      signal: running.signal, onActiveChild: () => { setTimeout(() => running.abort(), 50); } });
    assert(after.interrupted && after.exitCode !== 0);
    assert.equal(launches, 1);
  }),
});

cases.push({
  name: '受管 DSH 区分工程、真实联接、可见报告和控制原件',
  run: () => withRoot(root => {
    const project = path.join(root, 'project'), outside = path.join(root, 'other');
    const run = path.join(project, 'doc/features/demo/goal-runs/current');
    const unpublished = path.join(root, 'spills');
    write(path.join(project, 'deps/shared/source.ts'), 'export const sample = true;');
    write(path.join(project, 'framework.local.json'), 'private marker');
    write(path.join(run, 'phases/coding/one/request-e1.json'), 'control marker');
    write(path.join(run, 'phases/coding/one/construction-output.txt'), 'visible original');
    write(path.join(project, 'doc/features/demo/goal-runs/other/source.txt'), 'other run marker');
    write(path.join(outside, 'data.txt'), 'outside marker');
    fs.mkdirSync(unpublished, { recursive: true });
    write(path.join(unpublished, 'result.txt'), 'unpublished marker');
    const linkType = process.platform === 'win32' ? 'junction' : 'dir';
    fs.symlinkSync(path.join(project, 'deps'), path.join(project, 'linked'), linkType);
    fs.symlinkSync(outside, path.join(project, 'unapproved'), linkType);

    const { createScope } = require(path.join(FRAMEWORK_ROOT, 'agents/deepseek-harness/managed-read-scope.cjs'));
    const image = path.join(project, '.cursor/plans/reference.jpg');
    write(image, 'synthetic image payload');
    const imageHash = createHash('sha256').update(fs.readFileSync(image)).digest('hex');
    const scope = createScope(fs.realpathSync.native(project), fs.realpathSync.native(run), fs.realpathSync.native(unpublished),
      {}, [{ path: '.cursor/plans/reference.jpg', sha256: imageHash }]);
    assert(scope.image('.cursor/plans/reference.jpg'));
    assert.equal(scope.resolve('.cursor/plans/reference.jpg'), undefined);
    write(image, 'replacement image payload');
    assert.equal(scope.image('.cursor/plans/reference.jpg'), undefined);
    for (const file of ['linked/shared/source.ts', 'new-folder/source.ts', path.join(run, 'phases/coding/one/construction-output.txt')]) {
      assert(scope.resolve(file), file);
    }
    for (const file of ['framework.local.json', 'unapproved/data.txt', '../other/data.txt',
      'doc/features/demo/goal-runs/other/source.txt', path.join(run, 'phases/coding/one/request-e1.json')]) {
      assert.equal(scope.resolve(file), undefined, file);
    }
    assert.equal(scope.resolve(path.join(unpublished, 'result.txt'), true), undefined);
    const sid = 'session-owned';
    const directory = 'session-' + createHash('sha256').update(sid).digest('hex').slice(0, 12);
    const prior = path.join(root, 'dsh-spill-Fix001', directory, '010203040506-grep-results.txt');
    write(prior, 'published earlier in the same session');
    const priorFile = fs.realpathSync.native(prior);
    const messages = [{ role: 'tool', content: [{ type: 'text', text: 'Full grep result stored at: ' + priorFile + '.' }] }];
    scope.restoreSpill({ header: { id: 'session-other' }, deriveMessages: () => messages }, priorFile);
    assert.equal(scope.resolve(priorFile, true), undefined);
    scope.restoreSpill({ header: { id: sid }, deriveMessages: () => messages }, priorFile);
    assert.equal(scope.resolve(priorFile, true), priorFile);
    assert(scope.searchExclusions(project).includes('--iglob=!**/goal-runs/**'));
    assert(scope.searchExclusions(run).includes('--iglob=!**/request-e*.json'));
  }),
});

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}
