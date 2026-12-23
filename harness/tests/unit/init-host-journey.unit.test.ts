import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// 按用户实际走的顺序跑初始化：首次接入、原样再来、换新版、成员拉取。命令都是文档里给出的那几条。
import assert from 'assert';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { provisionFrameworkUnder, writeHostFile } from '../utils/real-chain-host';
import { oneLayer } from '../utils/architecture-fixture';
import { putPlugin } from './extension-test-fixture';
import { facts } from './request-entry.unit.test';
import type { InitTaskPlan, PlanProbeOptions } from '../../scripts/utils/init-task-planner';
import type { UnitCaseResult } from '../run-unit';

/**
 * 官方平台加一个新平台：只往 profiles/acme-node/ 放文件，框架别处一个字不改。平台就是随 DevKit 发出的下游样例。
 * 在下游仓里跑时不带那边自己的平台：标志文件可能和样例相同，本来就该停下来问，不是这里要看的事。
 */
function installSamplePlatform(framework: string): void {
  const profiles = path.join(framework, 'profiles');
  for (const entry of fs.readdirSync(profiles, { withFileTypes: true })) {
    if (entry.isDirectory() && !['generic', 'hmos-app'].includes(entry.name)) fs.rmSync(path.join(profiles, entry.name), { recursive: true });
  }
  fs.cpSync(path.resolve(__dirname, '../../../scripts/tests/fixtures/sample-downstream/profiles/acme-node'), path.join(profiles, 'acme-node'), { recursive: true });
}

function harnessCli(root: string, script: string, args: string[]) {
  const run = spawnSync(process.execPath, [require.resolve('ts-node/dist/bin.js'), script, '--project-root', root, ...args], {
    cwd: path.join(root, 'framework/harness'), encoding: 'utf8', timeout: 60_000,
    env: { ...process.env, TS_NODE_PROJECT: path.join(root, 'framework/harness/tsconfig.json') },
  });
  return { status: run.status, stdout: run.stdout, output: run.stdout + run.stderr };
}
const init = (root: string, ...args: string[]) => harnessCli(root, 'scripts/init-orchestrate.ts', ['--scope', 'project', ...args]);
const plan = (root: string, ...args: string[]): InitTaskPlan => {
  const probe = init(root, ...args);
  assert.equal(probe.status, 0, probe.output);
  return JSON.parse(probe.stdout) as InitTaskPlan;
};
const json = (root: string, rel: string) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));

/** 工程自己的每个文件：内容和写入时间。framework、备份与运行报告不算。 */
function projectFiles(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${entry.name}` : entry.name;
      if (['framework', '.framework-backup', '.git', 'doc/reports', 'doc/requests'].includes(rel)) continue;
      if (entry.isDirectory()) walk(rel);
      else found[rel] = `${fs.statSync(path.join(root, rel)).mtimeMs}:${fs.readFileSync(path.join(root, rel), 'utf8')}`;
    }
  };
  walk('');
  return found;
}
const changed = (before: Record<string, string>, after: Record<string, string>): string[] =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(file => before[file] !== after[file]).sort();

const roots: string[] = [];
function sampleHost(): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-journey-')));
  roots.push(root);
  const { frameworkRoot } = provisionFrameworkUnder(root, { linkDependencies: true });
  installSamplePlatform(frameworkRoot);
  writeHostFile(root, 'acme.project.json', JSON.stringify({ name: 'acme-shop', modules: [{ name: 'Orders', path: 'server' }] }));
  writeHostFile(root, 'server/index.cjs', 'exports.total = items => items.reduce((sum, item) => sum + item, 0);\n');
  writeHostFile(root, 'server/index.test.cjs', "const test = require('node:test'), assert = require('node:assert/strict');\ntest('total', () => assert.equal(require('./index.cjs').total([1, 2]), 3));\n");
  writeHostFile(root, 'AGENTS.md', '# 团队约定\n\n- 提交前先跑 lint\n');
  return root;
}

let firstAccess: { root: string; before: InitTaskPlan; output: string } | undefined;
/** 首次接入只做一次，后面几例接着它往下走。单独挑一例跑时也能自己补上。 */
function accessed(): NonNullable<typeof firstAccess> {
  if (firstAccess) return firstAccess;
  const root = sampleHost();
  const before = plan(root, '--materialized-adapters', 'codex');
  const run = init(root, '--execute', '--smart-auto', '--materialized-adapters', 'codex');
  assert.equal(run.status, 0, run.output);
  return firstAccess = { root, before, output: run.output };
}

const read = (root: string, rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

/** 工程自己那份 framework 里的模块，和真实安装一样从 framework/harness 加载。 */
function installed(root: string) {
  const load = (rel: string) => require(path.join(root, 'framework/harness', rel));
  return {
    ...load('config.ts') as Pick<typeof import('../../config'), 'clearFrameworkConfigCache'>,
    ...load('scripts/extension.ts') as Pick<typeof import('../../scripts/extension'), 'materializeExtensions'>,
    ...load('scripts/init-orchestrate.ts') as Pick<typeof import('../../scripts/init-orchestrate'), 'buildInitStagingTemplate' | 'buildRunSummary' | 'executeInitPlan'>,
    ...load('scripts/utils/init-task-planner.ts') as Pick<typeof import('../../scripts/utils/init-task-planner'), 'probeInitTaskPlan'>,
  };
}

/** 同一套计划和执行，在本进程里跑。全局检查由上面的真实命令覆盖，这里只看写了什么。 */
function smart(root: string, choices: Partial<PlanProbeOptions> = {}) {
  const { clearFrameworkConfigCache, probeInitTaskPlan, buildInitStagingTemplate, executeInitPlan, buildRunSummary } = installed(root);
  clearFrameworkConfigCache();
  const probed = probeInitTaskPlan({ projectRoot: root, scope: 'project', ...choices });
  const plan = { ...probed, tasks: probed.tasks.filter(task => task.id !== 'run-global-phases') };
  const { decision, context } = buildInitStagingTemplate(plan, undefined, 'smart', root);
  const log = executeInitPlan({ projectRoot: root, harnessRoot: path.join(root, 'framework/harness'), plan, decision,
    executionContext: { ...context, ...(choices.overwritePaths ? { overwritePaths: choices.overwritePaths } : {}),
      ...(choices.materializedAdapters ? { configWritePayload: { ...context.configWritePayload, materialized_adapters: choices.materializedAdapters } } : {}) } });
  assert.deepEqual(log.entries.filter(entry => entry.status === 'failed'), []);
  return { plan, summary: buildRunSummary(log) };
}

/** 用了一段时间的工程：两个客户端、旧的分层约束、自定义路径和字段、插件、自有资料、各处手工内容。 */
function livedInHost(): string {
  const root = sampleHost();
  smart(root, { materializedAdapters: ['claude', 'codex'] });
  const config = json(root, 'framework.config.json');
  writeHostFile(root, 'framework.config.json', `${JSON.stringify({ ...config, architecture: oneLayer('server'), x_team: { owner: 'pay' },
    paths: { ...config.paths, architecture_md: 'design/architecture.md' } }, null, 2)}\n`);
  writeHostFile(root, 'framework.local.json', JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex' }));
  writeHostFile(root, 'design/architecture.md', '# 我们的架构\n');
  writeHostFile(root, 'doc/glossary.yaml', "schema_version: '1.0'\nterms: [] # 团队维护\n");
  writeHostFile(root, 'CLAUDE.md', `${read(root, 'CLAUDE.md')}\n## 团队补充\n\n- 先看 design/\n`);
  const settings = json(root, '.claude/settings.json');
  writeHostFile(root, '.claude/settings.json', `${JSON.stringify({ ...settings, permissions: { allow: ['Bash(npm test)'] },
    hooks: { ...settings.hooks, SessionStart: [{ hooks: [{ type: 'command', command: 'node tools/hello.mjs' }] }] } }, null, 2)}\n`);
  putPlugin(root, 'team-story', { declaration: { provides: { skills: { story: 'story/SKILL.md' } } }, files: { 'story/SKILL.md': '# Story\n' } });
  installed(root).clearFrameworkConfigCache();
  installed(root).materializeExtensions(root, path.join(root, 'framework'));
  smart(root); // 入口里的架构摘要随配置变了，先收齐
  return root;
}

const cases: Array<{ name: string; run: () => void }> = [
  { name: '首次接入：新增平台只放自己的目录就能选到，按标志文件自动确定，不问、不带别的平台的东西', run() {
    const { root, before, output } = accessed();
    assert(before.profile_catalog!.profiles.some(entry => entry.name === 'acme-node' && entry.display_name === 'Acme 服务端样例'));
    assert.deepEqual([before.mode, before.project_profile!.name, before.project_profile!.source, before.project_name!.value, before.questions],
      ['create', 'acme-node', 'detected', 'acme-shop', []]);
    assert.equal(before.product_selection, undefined);
    const config = json(root, 'framework.config.json');
    assert.deepEqual(config.project_profile, { name: 'acme-node' });
    assert.deepEqual(config.materialized_adapters, ['codex']);
    for (const key of ['architecture', 'toolchain', 'tools']) assert(!(key in config), `${key} 不该出现`);
    assert(!/deveco|hvigor|preferredProduct|02-Feature/i.test(JSON.stringify(before) + output), '没有别的平台的内容');
    const entry = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
    assert(entry.startsWith('# 团队约定\n\n- 提交前先跑 lint\n') && entry.includes('acme-shop'));
    assert(!fs.existsSync(path.join(root, 'doc/architecture.md')), '没有内容的资料不建');
  } },
  { name: '原样再来一次：不提问，项目文件一个不动', run() {
    const { root } = accessed();
    const before = projectFiles(root);
    const again = init(root, '--execute', '--smart-auto');
    assert.equal(again.status, 0, again.output);
    assert.match(again.output, /已经和当前 framework 一致/);
    assert.deepEqual(changed(before, projectFiles(root)), []);
  } },
  { name: '首次接入后：真实调用新平台自己的编译和单测', run() {
    const { root } = accessed();
    const compiled = harnessCli(root, 'scripts/compile.ts', ['--report-dir', 'doc/reports/compile-sample', '--json']);
    assert.equal(compiled.status, 0, compiled.output);
    const report = json(root, 'doc/reports/compile-sample/compile-report.json');
    assert.deepEqual([report.execution.command, report.execution.exitCode], ['acme-compile', 0]);
    writeHostFile(root, 'doc/requests/ut.json', JSON.stringify({ schema_version: '1.0', phase: 'ut', requested_result: '合计按条目相加',
      targets: { files: ['server/index.cjs'], tests: ['server/index.test.cjs'] }, baseline: { head: 'WORKTREE' }, inputs: {}, allowed_test_writes: [] }));
    const ut = ['--phase', 'ut', '--request-file', 'doc/requests/ut.json', '--report-dir', 'doc/reports/ut-sample'];
    const prepared = harnessCli(root, 'harness-runner.ts', [...ut, '--prepare-request']);
    assert.equal(prepared.status, 0, prepared.output);
    facts(JSON.parse(prepared.stdout.slice(prepared.stdout.indexOf('{'))), root);
    const tested = harnessCli(root, 'harness-runner.ts', ut);
    const log = path.join(root, 'doc/reports/ut-sample/acme-ut.log');
    assert(fs.existsSync(log), tested.output + fs.readFileSync(path.join(root, 'doc/reports/ut-sample/script-report.json'), 'utf8'));
    assert.match(fs.readFileSync(log, 'utf8'), /# pass 1/);
    assert(!/deveco|hvigor/i.test(compiled.output + tested.output));
  } },
  { name: '换新版：沿用配置和各处手工内容；没人改过的文件直接更新，改过的保留并列出，同意后才换且先备份', run() {
    const root = livedInHost();
    const settled = projectFiles(root);
    const idle = smart(root);
    assert.deepEqual([idle.plan.questions, idle.plan.changes], [[], []]);
    assert.deepEqual(changed(settled, projectFiles(root)), []);
    assert.match(idle.summary, /已经和当前 framework 一致/);

    const framework = path.join(root, 'framework');
    // 部署时旧目录整个进备份；harness 不参与渲染，略去省时间
    fs.cpSync(framework, path.join(root, '.framework-backup/20261222T000000Z/framework'), { recursive: true, filter: file => file !== path.join(framework, 'harness') });
    for (const rel of ['agents/claude/templates/commands/coding.md', 'agents/claude/templates/commands/code-review.md', 'templates/AGENTS.md.template']) {
      fs.appendFileSync(path.join(framework, rel), '\n新版补充。\n');
    }
    const edited = '.claude/commands/coding.md';
    fs.appendFileSync(path.join(root, edited), '\n团队自己加的一步。\n');
    const mine = read(root, edited);
    // 早先版本留下的两样：整份生成、没有标记的入口；新版不再使用的角色模板
    const entry = read(root, 'AGENTS.md');
    writeHostFile(root, 'AGENTS.md', entry.slice(entry.indexOf('<!-- agent-maison:entry')).replace(/<!-- \/?agent-maison:[^\n]*-->\n?/g, ''));
    const retired = '.claude/agents/verifier.md';
    writeHostFile(root, retired, '旧角色\n');
    const before = projectFiles(root);
    const update = smart(root);
    assert.deepEqual(update.plan.questions!.map(question => [question.id, question.paths]), [['init.task_decision', [edited]]]);
    const written = ['.claude/commands/code-review.md', 'AGENTS.md', 'CLAUDE.md'];
    assert.deepEqual(Object.fromEntries(update.plan.changes!.map(change => [change.path, change.action])),
      { ...Object.fromEntries(written.map(file => [file, 'update'])), [edited]: 'conflict', [retired]: 'remove' });
    assert.deepEqual(changed(before, projectFiles(root)), [retired, ...written].sort());
    assert(read(root, 'AGENTS.md').startsWith('<!-- agent-maison:entry') && read(root, 'AGENTS.md').includes('新版补充。'));
    assert(fs.readdirSync(path.join(root, '.framework-backup')).some(stamp => fs.existsSync(path.join(root, '.framework-backup', stamp, retired))));
    assert(read(root, 'CLAUDE.md').includes('新版补充。') && read(root, 'CLAUDE.md').endsWith('## 团队补充\n\n- 先看 design/\n'));
    assert(read(root, 'CLAUDE.md').includes('team-story'), '插件入口还在');
    assert.match(update.summary, /1 个文件保持原样，等你决定/);
    assert(update.summary.includes(edited) && update.summary.includes('--overwrite'));

    smart(root, { overwritePaths: [edited] });
    assert(read(root, edited).endsWith('新版补充。\n') && !read(root, edited).includes('团队自己加的一步'));
    const copies = fs.readdirSync(path.join(root, '.framework-backup')).map(stamp => path.join(root, '.framework-backup', stamp, edited)).filter(file => fs.existsSync(file));
    assert.deepEqual(copies.map(file => fs.readFileSync(file, 'utf8')), [mine]);
    assert.deepEqual(smart(root).plan.changes, []);
  } },
  { name: '分不清用哪个平台才问，问完能接着做；配置读不成、平台失效、路径写错时说清原因，什么都不写', run() {
    const root = sampleHost();
    const twin = path.join(root, 'framework/profiles/acme-twin');
    fs.cpSync(path.join(root, 'framework/profiles/acme-node'), twin, { recursive: true });
    writeHostFile(twin, 'profile.yaml', read(twin, 'profile.yaml').replace('name: acme-node', 'name: acme-twin'));
    const unsure = installed(root).probeInitTaskPlan({ projectRoot: root, scope: 'project', materializedAdapters: ['codex'] });
    assert.deepEqual(unsure.questions!.map(question => question.id), ['init.project_profile']);
    assert.match(unsure.questions![0].ask, /acme-node.*acme-twin/);
    assert.deepEqual(unsure.changes, []);
    assert.equal(smart(root, { profile: 'acme-twin', materializedAdapters: ['codex'] }).plan.project_profile!.name, 'acme-twin');

    const good = json(root, 'framework.config.json');
    const stops: Array<[string, Partial<PlanProbeOptions>, RegExp]> = [
      ['{ "project_name": ', {}, /framework\.config\.json 存在但读不成 JSON 对象/],
      [JSON.stringify({ ...good, project_profile: { name: 'acme-gone' } }), {}, /平台 "acme-gone" 不可用.*acme-node/],
      [JSON.stringify(good), { materializedAdapters: ['codex', 'no-such-client'] }, /no-such-client/],
      [JSON.stringify(good), { overwritePaths: ['server/index.cjs'] }, /不归初始化管理：server\/index\.cjs/],
    ];
    for (const [config, choices, reason] of stops) {
      writeHostFile(root, 'framework.config.json', config);
      const before = projectFiles(root);
      assert.throws(() => smart(root, choices), reason);
      assert.deepEqual(changed(before, projectFiles(root)), []);
    }
  } },
  { name: '旧配置里的个人设置移到本机文件，不随改写丢掉；成员拉取后只写自己的本机文件', run() {
    const old = sampleHost();
    writeHostFile(old, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'old', project_profile: { name: 'hmos-app' }, agent_adapter: 'claude',
      paths: { features_dir: 'doc/features' }, toolchain: { devEcoStudio: { installPath: 'D:/DevEco' } } }));
    smart(old, { materializedAdapters: ['claude', 'codex'] });
    const [config, local] = [json(old, 'framework.config.json'), json(old, 'framework.local.json')];
    assert.deepEqual([config.materialized_adapters, config.agent_adapter, config.toolchain?.devEcoStudio?.installPath, 'architecture' in config], [['claude', 'codex'], undefined, undefined, false]);
    assert.deepEqual([local.agent_adapter, local.toolchain.devEcoStudio.installPath], ['claude', 'D:/DevEco']);

    const { root } = accessed();
    const before = projectFiles(root);
    const setup = harnessCli(root, 'scripts/check-personal-setup.ts', ['--json', '--ensure']);
    assert.equal(setup.status, 0, setup.output);
    assert.equal(json(root, 'framework.local.json').agent_adapter, 'codex');
    assert.deepEqual(changed(before, projectFiles(root)).filter(file => file !== 'framework.local.json'), []);
  } },
];

export function runAll(): UnitCaseResult[] {
  try {
    return cases.map(test => {
      const endUnitCase = beginUnitCase(test.name);
      if (!endUnitCase) return discoveryResult(test.name);
      try { test.run(); return { name: test.name, ok: true }; }
      catch (error) { return { name: test.name, ok: false, error: (error as Error).stack }; }
      finally { endUnitCase(); }
    });
  } finally {
    for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
  }
}
