import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { adapterModelBinding, assertModelReplay, freezeModelPin, independentVerifierSelection } from '../../scripts/utils/adapter-model';
import { defaultHeadlessInvokePlan, invokeAgentHeadless, withNativeReadonlyPlan } from '../../scripts/utils/agent-invoke';
import type { AdapterModelPin } from '../../scripts/utils/goal-manifest';
import { publicationReviewCapability } from '../../scripts/utils/publication-review-access';
import { runUnitCasesAsync } from '../utils/unit-cases';

const FRAMEWORK_ROOT = path.resolve(__dirname, '../../..');
const ROW = '@deepseek-ai/dsh-llm-pi-ai/provider';
const HOME = 'https://home.invalid/v1', PROFILE = 'https://profile.invalid/v1';
const full = { write_mode: 'full-access' as const, approval_mode: 'never' as const };
const managed = { ...full, managed_execution_only: true as const };

const route = (baseURL: string, extra: Record<string, unknown> = {}, ids = ['fixture-model']) => ({
  api: 'openai-completions', baseURL, apiKeyEnv: 'FIXTURE_KEY', models: ids.map(id => ({ id, contextWindow: 1000, input: ['text'] })), ...extra });
const dict = (providers: Record<string, unknown>) => ({ id: 'llm-pi-ai', config: { providers } });
const providerRow = (id: string, profile: Record<string, unknown>) => ({ id, name: ROW, config: { provider: 'fixture', ...profile } });

/** 受控原生进程：按 DSH 的层序和覆盖规则合成，再按 Loader 的装载规则给出实际会使用的路由。不代替原生联验。 */
const NATIVE = `
const fs = require('fs'), path = require('path'), url = require('url'), YAML = require(${JSON.stringify(require.resolve('yaml'))});
const args = process.argv.slice(2), home = process.env.DSH_HOME;
if (args.includes('--version')) { console.log('0.3.0-rc.2'); process.exit(0); }
const native = (id, plugin, config) => ({ id, name: '@deepseek-ai/dsh-' + plugin, ...(config ? { config } : {}) });
const data = [native('agent-default-model','agent-default-model',{provider:'deepseek-official',model:'deepseek-flash'}),
  native('permission','permission-presets',{}), native('sandbox-policy','sandbox-policy',{}), native('approval','user-approval',{}),
  native('fs-sandbox','fs-sandbox'), native('tool-fs','tool-fs',{}), native('tool-fs-search','tool-fs-search'),
  native('tool-registry-native','tool-registry-native'), native('tool-todo','tool-todo'),
  native('subagent-spawn-in-process','subagent-spawn-in-process',{providerName:'spawn'}),
  native('subagent-fork-in-process','subagent-fork-in-process',{providerName:'fork'}),
  native('tool-subagent','tool-subagent',{provider:'spawn'}), native('tool-subagent-fork','tool-subagent',{provider:'fork'}),
  native('llm-pi-ai','llm-pi-ai'), native('llm-deepseek','llm-deepseek-api-key'), native('llm-deepseek-account','llm-deepseek-account'),
  native('headless-runner','headless')];
const index = new Map();
const mount = (rows, on = true) => { for (const row of rows) { if (row.id) on ? index.set(row.id, row) : index.delete(row.id);
  if (row.group && Array.isArray(row.config)) mount(row.config, on); } };
mount(data);
const optional = ['profiles/headless/cordis.patch.yml', 'cordis.patch.yml'].map(file => path.join(home, file)).filter(file => fs.existsSync(file));
for (const file of [...optional, ...args.flatMap((arg, i) => arg === '--patch' ? [args[i + 1]] : [])]) {
  const patches = YAML.parse(fs.readFileSync(file, 'utf8'), { customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: value => ({ __jsExpr: value }) }] });
  if (!Array.isArray(patches)) throw new Error('patch file must be a list');
  for (const { id, insert, name, ...fields } of patches) {
    const target = id ? index.get(id) : undefined;
    if (insert) {
      if (id && !target?.group) continue;
      for (const row of insert) if (row.name?.startsWith('./')) row.name = url.pathToFileURL(path.resolve(path.dirname(file), row.name)).href;
      (target ? target.config ??= [] : data).push(...insert); mount(insert);
    } else if (target && (!name || name === target.name)) {
      if ('config' in fields && target.group) mount(target.config, false);
      Object.assign(target, fields);
      if ('config' in fields && target.group) mount(target.config);
    }
  }
}
if (args.includes('--dump-config')) { console.log(JSON.stringify(data)); process.exit(0); }
const tree = rows => [...new Map(rows.map(row => [row.id ?? Symbol(), row])).values()].flatMap(row => [row,
  ...(row.group ? tree(row.config.map(child => ({ ...child, disabled: child.disabled || row.disabled }))) : [])]);
const all = tree(data), ids = all.map(row => row.id).filter(Boolean);
// 原生条目 ID 在整棵树内唯一；禁用组里的同 ID 行也会接管真正的条目，受控进程不替这种结果猜一个答案。
if (new Set(ids).size !== ids.length) throw new Error('entry ID repeated across groups: ' + ids.filter((id, i) => ids.indexOf(id) !== i));
const active = all.filter(row => row.disabled !== true), routes = {};
for (const row of active) {
  if (row.id === 'llm-pi-ai') Object.assign(routes, row.config?.providers);
  if (row.name === ${JSON.stringify(ROW)}) routes[row.config.provider] = row.config;
}
const pin = JSON.parse(process.env.MAISON_GOAL_MODEL_PIN);
const builtin = active.find(row => row.id === (pin.provider === 'deepseek-account' ? 'llm-deepseek-account' : 'llm-deepseek'));
const used = routes[pin.provider] ?? builtin.config;
process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ args, baseURL: used?.baseURL, apiKeyEnv: used?.apiKeyEnv, headers: used?.headers,
  input: used?.models?.find(model => model.id === pin.value)?.input, permission: active.find(row => row.id === 'permission').config.defaultPreset,
  write: active.find(row => row.id === 'tool-fs').config.write, childSelection: active.find(row => row.id === 'tool-subagent').config.modelSelection,
  marks: active.filter(row => row.name === '@deepseek-ai/dsh-tool-todo').map(row => row.config?.mark ?? null) })));
`;

type Layer = unknown[] | string | undefined;
class Native {
  readonly source: string;
  constructor(readonly root: string, readonly profileName = 'desktop') {
    this.source = path.join(root, 'dsh-home/profiles', profileName, 'cordis.patch.yml');
    fs.mkdirSync(path.dirname(this.source), { recursive: true });
    const script = path.join(root, 'bin/native.cjs');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, NATIVE);
    if (process.platform === 'win32') fs.writeFileSync(path.join(root, 'bin/dsh.cmd'), '@echo off\nSET "dp0=%~dp0"\nSET "_prog=node"\n"%_prog%" "%dp0%\\native.cjs" %*\n');
    else fs.writeFileSync(path.join(root, 'bin/dsh'), `#!${process.execPath}\nrequire(${JSON.stringify(script)});\n`, { mode: 0o755 });
  }
  get homeFile() { return path.join(this.root, 'dsh-home/cordis.patch.yml'); }
  layers(profile: Layer, home: Layer, headless?: Layer) {
    for (const [file, value] of [[this.source, profile], [this.homeFile, home],
      ...(headless ? [[path.join(this.root, 'dsh-home/profiles/headless/cordis.patch.yml'), headless]] : [])] as Array<[string, Layer]>) {
      if (value === undefined) { fs.rmSync(file, { force: true }); continue; }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof value === 'string' ? value : YAML.stringify(value));
    }
    return this;
  }
  freeze(selected: Partial<AdapterModelPin> = {}) {
    return freezeModelPin({ adapter: 'deepseek-harness', provider: 'fixture', value: 'fixture-model', config_source: this.source, ...selected }, this.root)!;
  }
  async launch(pin: AdapterModelPin, role: 'ordinary' | 'author' | 'reader' = 'ordinary', providerSessionId?: string) {
    const files = [this.source, this.homeFile].filter(file => fs.existsSync(file)), before = files.map(file => fs.readFileSync(file));
    const binary = { path: path.join(this.root, 'bin', process.platform === 'win32' ? 'dsh.cmd' : 'dsh'), kind: process.platform === 'win32' ? 'cmd' as const : 'bare' as const };
    const plan = withNativeReadonlyPlan(defaultHeadlessInvokePlan('deepseek-harness', full, 'fixture', adapterModelBinding(pin), binary), FRAMEWORK_ROOT, role === 'reader');
    const result = await invokeAgentHeadless(plan, this.root, { timeoutMs: 15_000, providerSessionId,
      authorization: role === 'ordinary' ? full : managed, readonlyInvocation: role === 'reader' });
    assert.deepEqual(files.map(file => fs.readFileSync(file)), before, 'user configuration must stay byte-identical');
    return { result, used: result.exitCode === 0 ? JSON.parse(result.stdout) : undefined };
  }
}

async function withNative(run: (native: Native) => void | Promise<void>, profileName?: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-dsh-layer-'))), prior = process.env.PATH;
  try {
    const native = new Native(root, profileName);
    process.env.PATH = path.join(root, 'bin') + path.delimiter + prior;
    await run(native);
  } finally { process.env.PATH = prior; fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}
const caught = (run: () => unknown): string => { try { run(); } catch (error) { return (error as Error).message; } return assert.fail('expected a refusal'); };

const layouts: Array<{ name: string; profile: Layer; home: Layer; baseURL: string; apiKeyEnv?: string; value?: string }> = [
  { name: '仅 profile 声明', profile: [dict({ fixture: route(PROFILE) })], home: undefined, baseURL: PROFILE },
  { name: '仅 home 声明，profile 为空列表', profile: [], home: [dict({ fixture: route(HOME) })], baseURL: HOME },
  { name: '仅 home 声明，profile 文件不存在', profile: undefined, home: [dict({ fixture: route(HOME) })], baseURL: HOME },
  { name: '两层相同', profile: [dict({ fixture: route(HOME) })], home: [dict({ fixture: route(HOME) })], baseURL: HOME },
  { name: 'endpoint 不同以 home 为准', profile: [dict({ fixture: route(PROFILE) })], home: [dict({ fixture: route(HOME) })], baseURL: HOME },
  { name: 'apiKeyEnv 不同以 home 为准', profile: [dict({ fixture: route(HOME, { apiKeyEnv: 'OLD_KEY' }) })],
    home: [dict({ fixture: route(HOME, { apiKeyEnv: 'NEW_KEY' }) })], baseURL: HOME, apiKeyEnv: 'NEW_KEY' },
  { name: '含斜杠的模型 ID', profile: [dict({ fixture: route(PROFILE, {}, ['vendor/model-a']) })],
    home: [dict({ fixture: route(HOME, {}, ['vendor/model-a']) })], baseURL: HOME, value: 'vendor/model-a' },
  { name: 'home 用独立 provider 行', profile: [], home: [{ insert: [providerRow('mine', route(HOME))] }], baseURL: HOME },
  { name: '独立 provider 行高于另一层的字典', profile: [dict({ fixture: route(PROFILE) })], home: [{ insert: [providerRow('mine', route(HOME))] }], baseURL: HOME },
  { name: '分组内的 provider 行，禁用组不生效', profile: [{ insert: [
    { id: 'off', name: 'cordis:group', group: true, disabled: true, config: [providerRow('unused', route(PROFILE))] },
    { id: 'on', name: 'cordis:group', group: true, config: [] }] }, { id: 'on', insert: [providerRow('mine', route(HOME))] }], home: undefined, baseURL: HOME },
  { name: '同名组件不符的覆盖被原生跳过', profile: [dict({ fixture: route(PROFILE) })],
    home: [{ ...dict({ fixture: route(HOME) }), name: '@fixture/other' }], baseURL: PROFILE },
];

const cases: Array<{ name: string; run(): void | Promise<void> }> = layouts.map(({ name, profile, home, baseURL, apiKeyEnv = 'FIXTURE_KEY', value = 'fixture-model' }) => ({
  name: `DSH 后台使用前台最终生效的模型来源：${name}`,
  run: () => withNative(async native => {
    const pin = native.layers(profile, home).freeze({ value });
    assert.equal(pin.config_source, native.source, 'config_source 仍为前台真实 profile 文件');
    const { result, used } = await native.launch(pin);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([used.baseURL, used.apiKeyEnv, used.permission], [baseURL, apiKeyEnv, 'danger-full-access']);
  }),
}));

cases.push({
  name: 'DSH 两层冲突时保留 home 路由、前台其他配置及角色权限，不重复装载 home，准确会话续接一致',
  run: () => withNative(async native => {
    const settings = { id: 'subagent-model-selection-settings', name: '@deepseek-ai/dsh-tool-subagent/model-selection-settings', config: { enabled: true } };
    const pin = native.layers([dict({ fixture: route(PROFILE) }), { id: 'tool-todo', config: { mark: 'profile' } }, { id: 'tool-subagent', config: { provider: 'spawn', modelSelection: true } }, { insert: [settings] }],
      [dict({ fixture: route(HOME, { headers: { authorization: 'sk-fixture-private' } }) }), { insert: [{ name: '@deepseek-ai/dsh-tool-todo', config: { mark: 'home' } }] }]).freeze();
    for (const role of ['ordinary', 'author', 'reader'] as const) for (const sid of [undefined, 'session-original']) {
      const { result, used } = await native.launch(pin, role, sid);
      assert.equal(result.exitCode, 0, `${role}: ${result.stderr}`);
      assert.equal(used.baseURL, HOME, role);
      assert.deepEqual(used.marks, ['profile', 'home'], '前台其他配置保留，home 匿名行只装一份');
      assert.equal(used.permission, { ordinary: 'danger-full-access', author: 'workspace-write', reader: 'read-only' }[role]);
      assert.equal(used.write, { ordinary: undefined, author: true, reader: false }[role]);
      assert.equal(used.childSelection, role === 'ordinary');
      assert.equal(used.args.includes(native.homeFile), false);
      assert.deepEqual(used.args.filter((arg: string) => arg === '--session-id' || arg === sid), sid ? ['--session-id', sid] : []);
    }
  }),
}, {
  name: 'DSH 前台为 headless 时不重复加载同一来源，home 覆盖保持有效',
  run: () => withNative(async native => {
    const pin = native.layers([dict({ fixture: route(PROFILE) })], [dict({ fixture: route(HOME) })]).freeze();
    for (const role of ['ordinary', 'author', 'reader'] as const) {
      const { result, used } = await native.launch(pin, role);
      assert.equal(result.exitCode, 0, `${role}: ${result.stderr}`);
      assert.equal(used.baseURL, HOME, role);
      assert(!used.args.includes(native.source), role);
    }
  }, 'headless'),
}, {
  name: 'DSH 内置 official/account 路由按两层最终 endpoint 冻结并回放',
  run: () => withNative(async native => {
    for (const [provider, id] of [['deepseek-official', 'llm-deepseek'], ['deepseek-account', 'llm-deepseek-account']]) {
      const at = (baseURL?: string) => [{ id, config: baseURL ? { baseURL } : {} }];
      const selected = { provider, value: 'deepseek-flash' };
      const homeOnly = native.layers([], at(HOME)).freeze(selected);
      const conflicting = native.layers(at(PROFILE), at(HOME)).freeze(selected);
      assert.equal(conflicting.route_identity, homeOnly.route_identity, provider);
      for (const role of ['ordinary', 'author'] as const) {
        const { result, used } = await native.launch(conflicting, role);
        assert.equal(result.exitCode, 0, `${provider}: ${result.stderr}`);
        assert.equal(used.baseURL, HOME, provider);
      }
      const reset = native.layers(at(PROFILE), at()).freeze(selected);
      assert.equal(reset.route_identity, native.layers([], undefined).freeze(selected).route_identity, 'home 整体替换后 profile endpoint 不再生效');
    }
  }),
}, {
  name: 'DSH 冻结身份只跟随有效路由变化，失效旧声明与无关模型不阻断',
  run: () => withNative(async native => {
    const home = (baseURL: string, other = 'a') => [dict({ fixture: route(baseURL), other: route(`https://${other}.invalid/v1`) })];
    const pin = native.layers([dict({ fixture: route(PROFILE) })], home(HOME)).freeze();
    native.layers([dict({ fixture: route('https://edited-old.invalid/v1') })], home(HOME, 'b'));
    assertModelReplay(pin, native.root);
    assert.equal((await native.launch(pin)).used.baseURL, HOME);
    native.layers([dict({ fixture: route(PROFILE) })], home('https://moved.invalid/v1'));
    assert.match(caught(() => assertModelReplay(pin, native.root)), /路由.*变化/);
    const { result } = await native.launch(pin, 'author');
    assert(result.skipped && result.exitCode !== 0);
    native.layers([dict({ fixture: route(HOME) })], undefined);
    assertModelReplay(pin, native.root);
  }),
}, {
  name: 'DSH 来源诊断区分缺 provider、缺模型、被 home 覆盖、禁用、动态表达式与无法解析，且不泄露内容',
  run: () => withNative(async native => {
    const secret = 'sk-fixture-private-12345';
    const old = [dict({ fixture: route(PROFILE) })];
    const refusals: Array<[Layer, Layer, RegExp]> = [
      [[], undefined, /profile 级.*home 级（无此文件）.*未声明该 provider/],
      [old, [dict({ other: route(HOME) })], /profile 级声明已被 home 级覆盖/],
      [[], [dict({ fixture: route(HOME, {}, ['another']) })], /已声明该 provider，但其中没有该模型/],
      [old, [dict({ fixture: route(HOME, {}, ['another']) })], /profile 级声明已被 home 级覆盖/],
      [old, [{ id: 'llm-pi-ai', disabled: true }], /已被禁用/],
      [old, `- id: llm-pi-ai\n  config:\n    providers: !!js process.env.${secret.replace(/-/g, '_')}\n`, /动态表达式/],
      [[], [{ insert: [{ ...providerRow('mine', route(HOME)), disabled: { __jsExpr: 'false' } }] }], /动态表达式/],
      [old, [{ insert: [{ id: 'nested', name: 'cordis:group', group: true, disabled: true, config: [{ id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' }] }] }], /不同分组中重复/],
      [old, `- id: [${secret}`, /home 级.*无法解析/],
      [`key: ${secret}`, undefined, /profile 级.*无法解析/],
    ];
    const pin = native.layers(old, undefined).freeze();
    for (const [profile, home, expected] of refusals) {
      native.layers(profile, home);
      const message = caught(() => native.freeze());
      assert.match(message, expected); assert.match(message, /未启动模型请求/);
      const { result } = await native.launch(pin, 'author');
      assert(result.skipped && result.exitCode !== 0);
      assert.match(result.stderr, expected, '受管诊断说明同一原因');
      for (const marker of [secret, PROFILE, HOME, native.root, 'another']) assert(!result.stderr.includes(marker), marker);
      for (const marker of [secret, PROFILE, HOME, native.root]) assert(!message.includes(marker), marker);
    }
    const gone = path.join(native.root, 'dsh-home/profiles/not-installed/cordis.patch.yml');
    assert.match(caught(() => native.freeze({ config_source: gone })), /profile 级.*无法读取/);
  }),
}, {
  name: 'DSH 无法在后台还原的同路由重复行在启动前拒绝并说明前后台不一致',
  run: () => withNative(async native => {
    const pin = native.layers([{ insert: [providerRow('old', route(PROFILE))] }], [{ insert: [providerRow('new', route(HOME))] }]).freeze();
    for (const role of ['ordinary', 'author'] as const) {
      const { result } = await native.launch(pin, role);
      assert(result.skipped && result.exitCode !== 0, role);
      assert.match(result.stderr, /后台.*baseURL.*前台/, role);
      assert.match(result.stderr, /保留一处/, role);
      assert(!result.stderr.includes('.invalid'));
    }
    native.layers([], [dict({ fixture: route(HOME) })], [{ insert: [providerRow('headless-own', route(PROFILE))] }]);
    const { result } = await native.launch(native.freeze());
    assert(result.skipped && /baseURL/.test(result.stderr), 'headless 自身声明不能静默改写路由');
  }),
}, {
  name: 'DSH 同路由声明只有认证或请求头不同时不放行旧凭据，也不把秘密写入绑定或诊断',
  run: () => withNative(async native => {
    const headers = (who: string) => ({ Authorization: `Bearer sk-fixture-${who}`, 'X-Tenant': `tenant-${who}` });
    const as = (who: string, extra = {}) => route(HOME, { headers: headers(who), ...extra });
    const row = (id: string, profile: Record<string, unknown>) => [{ insert: [providerRow(id, profile)] }];
    const refused = async (pin: AdapterModelPin, expected: RegExp) => {
      for (const role of ['ordinary', 'author', 'reader'] as const) {
        const { result } = await native.launch(pin, role);
        assert(result.skipped && result.exitCode !== 0, role);
        assert.match(result.stderr, expected, role);
        assert(!/sk-fixture|tenant-|\.invalid/.test(result.stderr + JSON.stringify(pin)), role);
      }
    };
    await refused(native.layers(row('old', as('profile')), row('new', as('home'))).freeze(), /后台.*headers.*前台[\s\S]*保留一处/);
    await refused(native.layers(row('old', as('home', { compat: { supportsStore: true } })), row('new', as('home'))).freeze(), /其他声明/);
    await refused(native.layers([], [dict({ fixture: as('home') })], row('headless-own', as('profile'))).freeze(), /headers/);
    await refused(native.layers([], undefined, [{ id: 'llm-deepseek', config: { apiKeyEnv: 'HEADLESS_KEY' } }])
      .freeze({ provider: 'deepseek-official', value: 'deepseek-flash' }), /apiKeyEnv/);
    native.layers([], undefined, []);
    for (const [profile, home] of [
      [row('old', as('home')), row('new', as('home'))],
      [row('old', as('home', { models: route(HOME, {}, ['fixture-model', 'retired']).models })), row('new', as('home'))],
      [[dict({ fixture: as('profile') })], [dict({ fixture: as('home') })]],
    ] as Array<[Layer, Layer]>) {
      const { result, used } = await native.launch(native.layers(profile, home).freeze(), 'author');
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(used.headers, headers('home'));
    }
    const pin = native.layers([], [dict({ fixture: as('home') })]).freeze();
    native.layers([], [dict({ fixture: as('rotated') })]);
    assert.deepEqual((await native.launch(pin)).used.headers, headers('rotated'), '凭据内容仍由 DSH 读取，前后台一致');
    native.layers([], [dict({ fixture: route(HOME, { headers: { Authorization: 'Bearer sk-fixture-home' } }) })]);
    assert.match(caught(() => assertModelReplay(pin, native.root)), /路由.*变化/, '请求头增减属于路由声明变化');
    const official = (apiKeyEnv: string) => native.layers([], [{ id: 'llm-deepseek', config: { baseURL: HOME, apiKeyEnv } }]);
    const builtin = official('ACCOUNT_A').freeze({ provider: 'deepseek-official', value: 'deepseek-flash' });
    official('ACCOUNT_B');
    assert.match(caught(() => assertModelReplay(builtin, native.root)), /路由.*变化/, '内置路由改用另一凭据名');
  }),
}, {
  name: 'DSH home 级覆盖前台 profile 新增的 provider 行时后台取同一结果，不能还原时说明原因',
  run: () => withNative(async native => {
    const added = [{ insert: [providerRow('mine', route(PROFILE))] }, { id: 'tool-todo', config: { mark: 'profile' } }];
    const override = { id: 'mine', config: { provider: 'fixture', ...route(HOME) } };
    const both = [...added, dict({ fixture: route('https://dict.invalid/v1') })];
    for (const [profile, home, baseURL] of [
      [added, [override], HOME],
      [both, [override], HOME],
      [both, [{ id: 'mine', disabled: true }], 'https://dict.invalid/v1'],
    ] as Array<[Layer, Layer, string]>) {
      const pin = native.layers(profile, home).freeze();
      for (const role of ['ordinary', 'author', 'reader'] as const) {
        const { result, used } = await native.launch(pin, role);
        assert.equal(result.exitCode, 0, `${role}: ${result.stderr}`);
        assert.equal(used.baseURL, baseURL, role);
        assert.deepEqual(used.marks, ['profile'], role);
        assert(used.args.indexOf(native.homeFile) > used.args.indexOf(native.source), role);
      }
    }
    const extra = { insert: [{ name: '@deepseek-ai/dsh-tool-todo', config: { mark: 'home' } }] };
    for (const [profile, home] of [
      [added, [override, extra]],
      [[override], [{ insert: [providerRow('mine', route(PROFILE))] }]],
    ] as Array<[Layer, Layer]>) {
      const pin = native.layers(profile, home).freeze();
      for (const role of ['ordinary', 'author'] as const) {
        const { result } = await native.launch(pin, role);
        assert(result.skipped && result.exitCode !== 0, role);
        assert.match(result.stderr, /baseURL[\s\S]*新增与覆盖分写在 profile 级和 home 级/, role);
        assert(!result.stderr.includes('保留一处') && !result.stderr.includes('.invalid'), role);
      }
    }
  }),
}, {
  name: 'DSH 认证字段含动态表达式时在请求前拒绝，两边表达式相同也不放行',
  run: () => withNative(async native => {
    const expression = '!!js process.env.DSH_PERMISSION_MODE', official = { provider: 'deepseek-official', value: 'deepseek-flash' };
    const text = (layer: unknown[]) => YAML.stringify(layer).replace(/EXPRESSION/g, expression);
    const tenant = route(HOME, { headers: { 'X-Tenant': 'EXPRESSION' } });
    for (const [layer, selected] of [
      [text([dict({ fixture: tenant })])],
      [text([dict({ fixture: route(HOME, { headers: 'EXPRESSION' }) })])],
      [text([{ insert: [providerRow('mine', tenant)] }])],
      [text([{ id: 'llm-deepseek', config: { baseURL: HOME, apiKeyEnv: 'EXPRESSION' } }]), official],
    ] as Array<[string, Partial<AdapterModelPin>?]>) {
      const pin = native.layers([], selected ? [{ id: 'llm-deepseek', config: { baseURL: HOME } }] : [dict({ fixture: route(HOME) })]).freeze(selected);
      for (const [profile, home] of [[[], layer], [layer, undefined]] as Array<[Layer, Layer]>) {
        native.layers(profile, home);
        const message = caught(() => native.freeze(selected));
        assert.match(message, /动态表达式/); assert.doesNotMatch(message, /覆盖/, '空 profile 没有可被覆盖的声明');
        for (const role of ['ordinary', 'author', 'reader'] as const) {
          const refusal = await native.launch(pin, role).then(({ result }) => result.exitCode === 0 ? '' : result.stderr, error => (error as Error).message);
          assert.match(refusal, /动态表达式/, role);
          assert(!refusal.includes('DSH_PERMISSION_MODE') && !refusal.includes('.invalid'), role);
        }
      }
    }
  }),
}, {
  name: 'DSH 独立核验模型与 Story 图像能力取同一有效来源',
  run: () => withNative(native => {
    const withInput = (baseURL: string, input: string[]) => route(baseURL, { models: [{ id: 'fixture-model', contextWindow: 1000, input }] });
    fs.writeFileSync(path.join(native.root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', independent_verifier: {
      adapter: 'deepseek-harness', provider: 'fixture', value: 'fixture-model', config_source: native.source, source: 'user' } }));
    for (const [profile, home, expected] of [
      [[], [dict({ fixture: withInput(HOME, ['text', 'image']) })], 'image'],
      [[dict({ fixture: withInput(PROFILE, ['text', 'image']) })], [dict({ fixture: withInput(HOME, ['text']) })], 'text-only'],
    ] as Array<[Layer, Layer, string]>) {
      native.layers(profile, home);
      const selected = independentVerifierSelection(native.root, { adapter: 'claude' });
      assert.equal(selected.pin!.route_identity, native.freeze().route_identity);
      assert.equal(publicationReviewCapability('deepseek-harness', adapterModelBinding(selected.pin)), expected);
    }
  }),
});

export function runAll() { return runUnitCasesAsync(cases); }
