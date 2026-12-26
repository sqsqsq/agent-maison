// DevKit 的选材、身份和换基线（官方专用）。公共工具新引入官方依赖、官方套件误入开发包或命令悬空时，
// 在官方仓当场暴露，不必等到隔离目录构建才发现。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import extractZip from 'extract-zip';
import { DEVKIT_GUIDE_SOURCE, DEVKIT_MANIFEST, INCLUDE, UPSTREAM_ONLY, devkitPackageJson, listGitFiles, packDevkit, selectDevkitFiles } from '../pack-devkit.mjs';
import { gitConfig, runGuide } from '../verify-devkit.mjs';
import { assertInZipManifest } from '../verify-release-pack.mjs';
import { packArtifact } from '../pack-release.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const roots = [];
afterEach(() => { while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true }); });
const temp = () => { const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'am-devkit-'))); roots.push(root); return root; };
const read = (root, file) => fs.readFileSync(path.join(root, file), 'utf8');
const write = (root, file, text) => { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), text); };
const git = (root, ...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@test', '-c', 'commit.gpgsign=false', ...args],
  { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (root, message = 'fixture') => { git(root, 'add', '-A'); git(root, 'commit', '-qm', message); };
// 读者的 Git 设置。检出转 CRLF 是 Windows 的常见默认：devkit/ 里的文件应逐字节不变，外面的随团队自己。
const neutral = gitConfig([['commit.gpgsign', 'false'], ['core.autocrlf', 'true']]);

// 官方仓的开发内容：受跟踪的，加上仓内规则没有忽略的新增。正式出包只认已提交的，这里让新文件提交前就受检。
const files = selectDevkitFiles(listGitFiles(repo, '--cached', '--others', '--exclude-per-directory=.gitignore'))
  .filter(file => fs.existsSync(path.join(repo, file)));

/** 根脚本的相对导入及 npm 命令所指脚本中，不在开发包内的条目。 */
function danglingReferences(selected, scripts) {
  const inside = new Set(selected);
  const imports = selected.filter(file => /^scripts\/.*\.mjs$/.test(file)).flatMap(file =>
    [...read(repo, file).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+\.(?:mjs|cjs|js|json))['"]/g)]
      .map(match => [file, path.posix.join(path.posix.dirname(file), match[1])]));
  const commands = Object.entries(scripts).flatMap(([name, command]) =>
    [...command.matchAll(/scripts\/[\w./-]+/g)].map(match => [`npm run ${name}`, match[0]]));
  return [...imports, ...commands].filter(([, target]) => !inside.has(target)).map(entry => entry.join(' → '));
}

test('开发包内根脚本的导入和 npm 命令自成闭包', () => {
  const { scripts, devDependencies } = devkitPackageJson(JSON.parse(read(repo, 'package.json')));
  assert.deepEqual(danglingReferences(files, scripts), []);
  assert.deepEqual(Object.keys(scripts).sort(), ['harness:install', 'release:all', 'release:pack', 'release:smoke-consumer', 'release:verify', 'test']);
  assert.deepEqual(Object.keys(devDependencies).sort(), ['archiver', 'extract-zip']);

  // 反例：漏带公共构建模块、误带依赖官方工具的套件，都要报出来源与目标。
  assert.ok(danglingReferences(files.filter(file => file !== 'scripts/release-build.mjs'), scripts)
    .includes('npm run release:all → scripts/release-build.mjs'));
  assert.ok(danglingReferences([...files, 'scripts/tests/check-plan-version.unit.mjs'], scripts)
    .includes('scripts/tests/check-plan-version.unit.mjs → scripts/check-plan-version.mjs'));
});

test('选材登记项均有效，被忽略却入库的历史验收记录不随包', () => {
  for (const entry of [...INCLUDE, ...UPSTREAM_ONLY]) assert.ok(fs.existsSync(path.join(repo, entry)), `登记项已失效：${entry}`);
  assert.deepEqual(files.filter(file => file.startsWith('harness/reports/')), ['harness/reports/.gitkeep']);
});

/** 一棵已提交的小官方树：每项必要输入各一个文件，行尾属性和忽略规则用真实的。 */
function officialTree(extra = {}) {
  const root = temp();
  for (const entry of INCLUDE) write(root, entry.endsWith('/') ? `${entry}base.md` : entry, `${entry}\n`);
  for (const file of ['.gitattributes', '.gitignore']) fs.copyFileSync(path.join(repo, file), path.join(root, file));
  write(root, 'package.json', JSON.stringify({ name: 'maison', version: '3.1.0', scripts: {}, devDependencies: {} }));
  for (const [file, text] of Object.entries(extra)) write(root, file, text);
  git(root, 'init', '-q');
  commit(root);
  return root;
}

test('正式包只含已提交的内容：个人忽略规则、未跟踪文件、未暂存的版本号和工作区行尾都改变不了它', async () => {
  const log = 'harness/tests/fixtures/host-recovery-history/20261024-fe4512-s1/run.log';
  const root = officialTree({ [log]: 'one\r\ntwo\n', 'harness/tests/fixtures/bin/tool.txt': 'tool\n', [DEVKIT_GUIDE_SOURCE]: 'committed guide\n' });
  const personal = path.join(temp(), 'ignore');
  fs.writeFileSync(personal, '*.log\nbin/\n');
  git(root, 'config', 'core.excludesFile', personal);
  fs.appendFileSync(path.join(root, '.git/info/exclude'), 'tool.txt\n');
  git(root, 'config', 'core.autocrlf', 'true');
  write(root, 'README.md', read(root, 'README.md').replace('\n', '\r\n'));
  write(root, DEVKIT_GUIDE_SOURCE, 'guide edited after commit\n');
  write(root, 'skills/draft.md', 'draft\n');
  write(root, 'package.json', read(root, 'package.json').replace('3.1.0', '9.9.9'));

  const out = temp();
  // --out 里已有的东西不归打包工具管，同名目录也不例外。
  write(out, 'devkit-staging/keep.txt', 'keep\n');
  const packed = await packDevkit({ outDir: out, root });
  assert.deepEqual(fs.readdirSync(out).sort(), ['devkit-staging', 'framework-devkit-3.1.0.manifest.json', 'framework-devkit-3.1.0.zip']);
  assert.equal(read(out, 'devkit-staging/keep.txt'), 'keep\n');
  const sidecar = JSON.parse(fs.readFileSync(packed.manifestPath, 'utf8'));
  assert.equal(sidecar.sha256, crypto.createHash('sha256').update(fs.readFileSync(packed.zipPath)).digest('hex'));
  await extractZip(packed.zipPath, { dir: path.join(out, 'unpacked') });
  assert.deepEqual(fs.readdirSync(path.join(out, 'unpacked')), ['devkit']);
  const devkit = path.join(out, 'unpacked/devkit');
  assertInZipManifest(devkit, packed.manifestPath, DEVKIT_MANIFEST);
  const identity = JSON.parse(read(devkit, `${DEVKIT_MANIFEST}.json`));
  assert.equal(identity.source_commit, git(root, 'rev-parse', 'HEAD'));
  assert.deepEqual([packed.version, sidecar.version, identity.version, JSON.parse(read(devkit, 'package.json')).version], Array(4).fill('3.1.0'), '包名、清单和包内版本取自同一份内容');
  const committed = git(root, 'ls-files').split('\n')
    .filter(file => !UPSTREAM_ONLY.some(entry => entry === file || entry.endsWith('/') && file.startsWith(entry)))
    .map(file => file === DEVKIT_GUIDE_SOURCE ? 'DEVKIT.md' : file).sort();
  assert.deepEqual(identity.files.map(file => file.path), committed);
  assert.deepEqual(sidecar.includedFiles, committed);
  assert.equal(read(devkit, 'DEVKIT.md'), 'committed guide\n');
  assert.ok(!fs.existsSync(path.join(devkit, DEVKIT_GUIDE_SOURCE)));
  assert.ok(committed.includes(log) && committed.includes('harness/tests/fixtures/bin/tool.txt') && !committed.includes('skills/draft.md'));
  assert.equal(read(devkit, 'README.md'), 'README.md\n');
  assert.equal(read(devkit, log), 'one\r\ntwo\n');
});

for (const [name, change, message] of [
  ['有暂存未提交的改动', root => { write(root, 'README.md', 'next\n'); git(root, 'add', 'README.md'); }, /索引里有未提交的改动/],
  ['手册素材没有入库', root => { git(root, 'rm', '-q', DEVKIT_GUIDE_SOURCE); commit(root); }, /没有受版本管理：scripts\/devkit-guide\.md/],
  ['仓内忽略规则会让下游漏提交', root => { fs.appendFileSync(path.join(root, '.gitignore'), 'base.md\n'); commit(root); }, /被仓内 \.gitignore 忽略.*base\.md/],
]) {
  test(`${name}时拒绝出包`, async () => {
    const root = officialTree();
    change(root);
    const out = temp();
    await assert.rejects(packDevkit({ outDir: out, root }), message);
    assert.deepEqual(fs.readdirSync(out), []);
  });
}

// ── DEVKIT.md：命令原样执行，只给变量赋值。路径都带空格，终端停在另一个仓里。 ──
const guide = read(repo, DEVKIT_GUIDE_SOURCE);
const STEPS = [['第一次建仓', 0], ['克隆共建仓', 0], ['开发自有平台', 0], ['准备无设备测试用的 Python', 0], ['准备无设备测试用的 Python', 1], ['构建自己的 Framework', 0], ['单独发布插件', 0], ['换到新的官方版本', 0], ['换到新的官方版本', 1]];
// 命令按 Windows 自带的 PowerShell 写，只有 Windows 能原样执行。其他系统照常跑其余用例。
const onWindows = process.platform === 'win32' ? test : () => {};

test('手册的命令没有默认盘符、示例值和占位符，写入前先说明，不替人推送，链接都通', () => {
  const blocks = [...guide.matchAll(/```powershell\n([\s\S]*?)```/g)];
  assert.equal(blocks.length, STEPS.length, '新增的命令段也要登记试跑');
  const [opening] = blocks[0][1].match(/^(?:.*\n){3}/);
  let end = 0;
  for (const { 0: fence, 1: command, index } of blocks) {
    assert.ok(command.startsWith(opening), `每段开头的遇错即停和 run 要一样：${command}`);
    assert.doesNotMatch(command.replace(/\$env:MAISON_PYTHON\b/g, ''), /[a-z]:[\\/]|[<>]|\d+\.\d+|acme|maison|push/i);
    assert.doesNotMatch(command, /\n\s*\n/, '命令里有空行，旧控制台会从那里截断');
    assert.match(guide.slice(end, index), /\*\*会写什么\*\*/, `没有先说明会写什么：${command}`);
    end = index + fence.length;
  }
  for (const [, name] of guide.matchAll(/^\| `\$(\w+)` \|/gm)) assert.ok(blocks.some(([, command]) => command.includes(`$${name}`)), `没有命令用到 $${name}`);
  for (const [, file, anchor] of guide.matchAll(/\]\(([^)#]*)#?([^)]*)\)/g)) {
    const source = file === 'DEVKIT.md' ? DEVKIT_GUIDE_SOURCE : file;
    assert.ok(!file || file !== DEVKIT_GUIDE_SOURCE && files.includes(source), `开发包里没有 ${file}`);
    const headings = [...(source ? read(repo, source) : guide).matchAll(/^#+ (.+)$/gm)].map(([, text]) => text.toLowerCase().replaceAll(' ', '-'));
    assert.ok(!anchor || headings.includes(anchor), `没有这一节：${file}#${anchor}`);
  }
});

/** 读者的终端恰好停在另一个仓里，手头还有暂存没提交的内容，那里也能装依赖和构建。手册的命令不该碰到它。 */
function bystander() {
  const root = temp();
  write(root, 'package.json', JSON.stringify({ name: 'other', scripts: { install: 'echo ran> ran.txt', 'release:all': 'echo ran> ran.txt' } }));
  write(root, 'draft.md', 'one\n');
  git(root, 'init', '-q');
  commit(root);
  write(root, 'draft.md', 'two\n');
  git(root, 'add', '-A');
  const state = () => [git(root, 'rev-parse', 'HEAD'), git(root, 'status', '--porcelain'), git(root, 'tag', '--list')];
  const before = state();
  return { cwd: root, untouched: () => assert.deepEqual(state(), before, '手册的命令动了终端当时所在的仓') };
}

/** 官方仓。release 改一处、提交、出包，返回收到的 ZIP，同批清单在它旁边。 */
function upstream() {
  const source = officialTree({ 'profiles/generic/profile.yaml': 'name: generic\n', 'skills/old.md': 'old\n', 'skills/changed.md': '3.1.0\n' });
  for (const file of ['scripts/devkit-import.mjs', 'scripts/release-build.mjs', 'scripts/release-pack-rules.mjs', DEVKIT_GUIDE_SOURCE]) write(source, file, read(repo, file));
  return async (version, change = {}) => {
    for (const [file, text] of Object.entries(change)) text === null ? fs.rmSync(path.join(source, file)) : write(source, file, text);
    write(source, 'package.json', JSON.stringify({ name: 'maison', version, scripts: {}, devDependencies: {} }));
    git(source, 'add', '-A');
    git(source, 'commit', '-qm', version, '--allow-empty');
    return (await packDevkit({ outDir: path.join(temp(), '收到的 包'), root: source })).zipPath;
  };
}

onWindows('变量没赋值时，每段命令都停在动手之前', () => {
  const { cwd, untouched } = bystander();
  for (const [heading, block] of STEPS) assert.match(runGuide(heading, {}, { block, cwd, expectFailure: true }), /VariableIsUndefined/);
  untouched();
});

onWindows('开发、构建和插件三段在手册说的目录里执行，参数原样交给 npm 和 npx', () => {
  const root = temp(), { cwd, untouched } = bystander();
  const site = path.join(root, 'team repo'), app = path.join(root, 'shop app'), plugin = path.join(site, 'extensions', 'shop notes');
  for (const tool of ['npm', 'npx']) write(root, `bin/${tool}.cmd`, `@>>"%CALLS%" echo %CD%^|${tool} %*\r\n`);
  for (const dir of [`${site}/devkit`, `${app}/framework/harness`]) fs.mkdirSync(dir, { recursive: true });
  const options = { cwd, capture: true, env: { CALLS: path.join(root, 'calls.txt'), PATH: `${path.join(root, 'bin')};${process.env.PATH}` } };
  runGuide('开发自有平台', { repo: site, id: 'shop-web' }, options);
  const python = path.join(root, 'tests venv', 'Scripts', 'python.exe');
  write(root, 'bin/npm.cmd', '@>>"%CALLS%" echo %CD%^|npm %*^|%MAISON_PYTHON%\r\n');
  runGuide('构建自己的 Framework', { repo: `${site}\\`, python }, options);
  runGuide('单独发布插件', { app: `${app}\\`, plugin: `${plugin}\\` }, options);
  assert.deepEqual(read(root, 'calls.txt').trim().split(/\r?\n/), [
    ...['npm install', 'npm run harness:install', 'npm test -- --profile shop-web'].map(call => `${site}\\devkit|${call}`),
    `${site}\\devkit|npm run release:all|${python}`,
    `${app}\\framework\\harness|npx ts-node scripts/extension.ts install "${plugin}" --project-root "${app}" --json`]);
  // 工具失败时，它自己的说明和停在哪一步都要读得出来。
  write(root, 'bin/refuse.cjs', "console.error('内容已变化'); process.exit(1);\n");
  write(root, 'bin/npx.cmd', '@node "%~dp0refuse.cjs"\r\n');
  assert.match(runGuide('单独发布插件', { app, plugin }, { ...options, expectFailure: true }), /内容已变化.*npx\.cmd ts-node/);
  untouched();
});

/** 收到的 ZIP 有问题：内容坏了，或者其实是 Framework。 */
function wrongZips(zip) {
  const manifest = JSON.parse(fs.readFileSync(zip.replace(/zip$/, 'manifest.json'), 'utf8'));
  const fake = (name, bytes, change) => { const file = path.join(temp(), name); fs.writeFileSync(file, bytes); fs.writeFileSync(file.replace(/zip$/, 'manifest.json'), JSON.stringify({ ...manifest, ...change })); return file; };
  return [[fake('damaged.zip', 'x'), /sha256.*damaged\.zip/], [fake('framework-3.1.0.zip', fs.readFileSync(zip), { inZipManifest: { path: 'framework/RELEASE-MANIFEST.json' } }), /DevKit.*framework-3\.1\.0\.zip/],
    [fake('wrong-id.zip', fs.readFileSync(zip), { inZipManifest: { ...manifest.inZipManifest, sha256: '0'.repeat(64) } }), /包内清单和外侧清单/],
    [fake('wrong-version.zip', fs.readFileSync(zip), { version: '9.9.9' }), /包内清单和外侧清单/]];
}

const manifestOf = zip => JSON.parse(fs.readFileSync(zip.replace(/\.zip$/, '.manifest.json'), 'utf8'));
const tagOf = zip => { const side = manifestOf(zip); return `devkit-${side.version}-${side.inZipManifest.sha256.slice(0, 12)}`; };

onWindows('建仓先查：ZIP 不对、路径不完整、不是空仓、在别的仓里或没配提交身份都停下，什么都不写', async () => {
  const zip = await upstream()('3.1.0'), root = temp(), fresh = path.join(root, 'fresh'), { cwd, untouched } = bystander();
  write(root, 'occupied/notes.md', 'mine\n');
  // 业务仓也有 README 和忽略规则。有的带目录，有的全是顶层文件，有的只多一个隐藏目录，都不能当成空仓。
  const business = { layered: ['src/app.js'], flat: ['framework.config.json', 'license.py', 'main.py', 'package.json'], hidden: ['.github/workflows/build.yml'] };
  for (const [name, content] of Object.entries(business)) {
    for (const file of ['README.md', '.gitignore', ...content]) write(root, `${name}/${file}`, 'business\n');
    git(path.join(root, name), 'init', '-q');
    commit(path.join(root, name));
  }
  const state = () => [fs.readdirSync(root), fs.readdirSync(path.join(root, 'occupied')), ...Object.keys(business).map(name => path.join(root, name)).map(dir => [fs.readdirSync(dir), git(dir, 'rev-parse', 'HEAD'), git(dir, 'status', '--short'), git(dir, 'tag', '--list')])];
  const before = state();
  for (const [values, reason, env] of [
    ...wrongZips(zip).map(([wrong, reason]) => [{ zip: wrong, repo: fresh }, reason]),
    [{ zip, repo: 'team' }, /\$repo \D*team/],
    [{ zip, repo: '<team>' }, /\$repo \D*<team>/],
    [{ zip, repo: path.join(root, 'occupied') }, /occupied\W+notes\.md/],
    [{ zip, repo: path.join(root, 'layered') }, /layered\W+src/],
    [{ zip, repo: path.join(root, 'flat') }, /flat\W+framework\.config\.json license\.py main\.py package\.json/],
    [{ zip, repo: path.join(root, 'hidden') }, /hidden\W+github/],
    [{ zip, repo: path.join(root, 'layered', 'fresh') }, /layered\\\.git/],
    [{ zip, repo: fresh }, /GIT_COMMITTER_IDENT/, { GIT_COMMITTER_NAME: '' }],
  ]) assert.match(runGuide('第一次建仓', values, { cwd, env, expectFailure: true }), reason);
  assert.match(runGuide('克隆共建仓', { url: path.join(root, 'flat'), repo: 'team' }, { cwd, expectFailure: true }), /\$repo \D*team/);
  assert.deepEqual(state(), before);
  untouched();
});

/** 共建仓里现在这版官方内容应有的全部文件。 */
const official = site => [...JSON.parse(read(site, `devkit/${DEVKIT_MANIFEST}.json`)).files.map(file => file.path), `${DEVKIT_MANIFEST}.json`, `${DEVKIT_MANIFEST}.sha256`].map(file => `devkit/${file}`);

onWindows('空目录和已有的空 Git 仓都能导入：不重新初始化，只提交 devkit，别的改动原样留着', async () => {
  const zip = await upstream()('3.1.0'), root = temp(), { cwd, untouched } = bystander();
  const run = (heading, values, env = neutral) => runGuide(heading, values, { cwd, env, capture: true });
  // 已经建好的空目录。末尾多写一个斜杠也不会建到别处。
  const empty = path.join(root, '空 目录');
  fs.mkdirSync(empty);
  run('第一次建仓', { zip, repo: `${empty}\\` });
  assert.deepEqual([fs.readdirSync(empty).sort(), git(empty, 'status', '--short'), git(empty, 'rev-parse', tagOf(zip))], [['.git', 'devkit'], '', git(empty, 'rev-parse', 'HEAD')]);

  // 刚从空远端克隆下来，一次提交都没有。
  const remote = path.join(root, 'remote.git'), cloned = path.join(root, '刚 克隆');
  git(root, 'init', '-q', '--bare', remote);
  run('克隆共建仓', { url: remote, repo: `${cloned}\\` });
  run('第一次建仓', { zip, repo: cloned });
  assert.deepEqual([git(cloned, 'config', 'remote.origin.url'), git(cloned, 'rev-list', '--count', 'HEAD'), git(remote, 'for-each-ref')], [remote, '1', ''], '远端还在，没有推送');

  // 只有初始说明的空仓，提交身份只配在这个仓里，手头还有别的改动。仓里的忽略规则命中官方文件，也不能漏提交。
  const existing = path.join(root, '已有 空仓');
  for (const file of ['README.md', 'README.en.md', 'README_CN.md']) write(existing, file, 'team\n');
  git(existing, 'init', '-q', '-b', 'trunk');
  commit(existing);
  for (const key of ['name', 'email']) git(existing, 'config', `user.${key}`, 'team@example.invalid');
  const first = git(existing, 'rev-parse', 'HEAD');
  write(existing, 'README.md', 'edited\n');
  write(existing, 'LICENSE', 'staged\n');
  git(existing, 'add', 'LICENSE');
  write(existing, '.gitignore', '*.md\n');
  fs.rmSync(path.join(existing, '.git/description'));
  const nobody = Object.fromEntries(['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL'].map(key => [key, undefined]));
  run('第一次建仓', { zip, repo: existing }, { ...neutral, ...nobody, GIT_CONFIG_GLOBAL: 'NUL', GIT_CONFIG_NOSYSTEM: '1' });
  assert.ok(!fs.existsSync(path.join(existing, '.git/description')), '重新初始化会把它补回来');
  assert.deepEqual([git(existing, 'rev-parse', 'HEAD^'), git(existing, 'branch', '--show-current'), git(existing, 'status', '--short')], [first, 'trunk', 'A  LICENSE\n M README.md\n?? .gitignore']);
  assert.deepEqual(git(existing, 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), official(existing).sort());

  // 已经放了插件的共建仓。使用者确认后照手册把内容挪开，导入完挪回：都还在，也没进这次提交。
  const used = path.join(root, '在用 仓'), aside = path.join(root, 'aside');
  write(used, 'extensions/notes/manifest.yaml', 'plugin\n');
  git(used, 'init', '-q');
  commit(used);
  const plugin = git(used, 'rev-parse', 'HEAD');
  fs.renameSync(path.join(used, 'extensions'), aside);
  run('第一次建仓', { zip, repo: used });
  fs.renameSync(aside, path.join(used, 'extensions'));
  assert.deepEqual([git(used, 'rev-parse', 'HEAD^'), git(used, 'status', '--short'), git(used, 'ls-files').split('\n').sort()], [plugin, '', [...official(used), 'extensions/notes/manifest.yaml'].sort()]);
  untouched();
});

/** 照手册建仓，放进两个自有平台和一个插件，仓根还有个和平台同名的目录。换版本的是新成员：照手册克隆，手里没有基线标签。 */
async function downstream(legacyTag = false) {
  const release = upstream(), { cwd, untouched } = bystander();
  const root = temp(), seed = path.join(root, '共建 仓'), site = path.join(root, '同事的 克隆');
  const run = (heading, block, values, options) => runGuide(heading, values, { block, cwd, env: neutral, capture: true, ...options });
  const initial = await release('3.1.0');
  run('第一次建仓', 0, { zip: initial, repo: seed });
  const legacy = git(seed, 'rev-parse', 'HEAD');
  if (legacyTag) git(seed, 'tag', 'devkit-3.1.0', legacy);
  git(seed, 'tag', '-d', tagOf(initial));
  const own = { 'devkit/profiles/shop-web/profile.yaml': 'web\n', 'devkit/profiles/shop-admin/profile.yaml': 'admin\n', 'extensions/notes/manifest.yaml': 'plugin\n', 'shop-web/notes.md': 'root\n', 'bootstrap/install.md': 'bootstrap\n', 'distribution/release.json': '{}\n' };
  for (const [file, text] of Object.entries(own)) write(seed, file, text);
  commit(seed, 'own');
  run('克隆共建仓', 0, { url: seed, repo: site });
  await verified(site, '3.1.0');
  write(site, 'devkit/dist/keep.txt', 'keep\n');
  const state = () => [git(site, 'rev-parse', 'HEAD'), git(site, 'status', '--short'), git(site, 'tag', '--list'), git(site, 'branch', '--list'), fs.readdirSync(root)];
  const step = block => (zip, options = {}, target = `${site}\\`) => { const { rollback, ...execution } = options; return run('换到新的官方版本', block, { zip, repo: target, ...(rollback ? { rollback: 'yes' } : {}) }, execution); };
  const refused = (zip, reason, env = neutral) => { const before = state(); assert.match(step(0)(zip, { env, expectFailure: true }), reason); assert.deepEqual(state(), before, '检查不改任何东西'); };
  return { release, untouched, site, own, state, refused, initial, legacy, next: zip => `${site}-${tagOf(zip)}`, assemble: step(0), finish: step(1) };
}
/** 小型真 ZIP 代替耗时的下游完整构建，使用相同的包内、外身份链和共建仓提交。 */
async function verified(next, version) {
  write(next, 'devkit/harness/node_modules/pkg/index.js', '1\n');
  const framework = path.join(temp(), 'framework');
  write(framework, 'payload.md', `built ${version} at ${git(next, 'rev-parse', 'HEAD')}\n`);
  return packArtifact({ stagingRoot: framework, outDir: path.join(next, 'devkit/dist'), baseName: `framework-${version}`, version, included: ['payload.md'], root: next });
}
const distPair = (site, version) => ['zip', 'manifest.json'].map(type => fs.readFileSync(path.join(site, `devkit/dist/framework-${version}.${type}`)));
const distHash = (site, version) => crypto.createHash('sha256').update(distPair(site, version)[0]).digest('hex');

onWindows('旧标签仓连续两次同号换入，再跨版本：自有内容、历史标签和其它产物完整，原目录只在收尾变化', async () => {
  const { release, untouched, site, own, state, next, assemble, finish, initial, legacy } = await downstream(true);
  let before = state(), oldPair = distPair(site, '3.1.0');
  assert.match(assemble(initial), /已是目标构建/);
  assert.match(finish(initial), /已是目标构建/);
  assert.deepEqual([state(), distPair(site, '3.1.0')], [before, oldPair]);
  for (const [from, to, change, present, absent] of [
    ['3.1.0', '3.1.0', { 'skills/old.md': null, 'skills/new.md': 'new\n', 'skills/changed.md': 'rebuild 1\n' }, 'new', 'old'],
    ['rebuild 1', '3.1.0', { 'skills/new.md': null, 'skills/old.md': 'back\n', 'skills/changed.md': 'rebuild 2\n' }, 'old', 'new'],
    ['rebuild 2', '3.1.1', { 'skills/old.md': null, 'skills/new.md': 'newer\n', 'skills/changed.md': '3.1.1\n' }, 'new', 'old'],
  ]) {
    const zip = await release(to, change), [head] = state();
    assert.match(assemble(zip), /shop-admin shop-web/, '把认出的自有平台告诉读者');
    assert.deepEqual([state().slice(0, 2), read(site, 'devkit/skills/changed.md')], [[head, ''], `${from}\n`], '合并前原目录还是旧版');
    const built = await verified(next(zip), to), builtHash = manifestOf(built.zipPath).sha256;
    finish(zip);
    assert.ok(!fs.existsSync(next(zip)));
    assert.equal(JSON.parse(read(site, `devkit/${DEVKIT_MANIFEST}.json`)).version, to);
    assert.deepEqual(git(site, 'ls-files').split('\n').sort(), [...official(site), ...Object.keys(own)].sort());
    assert.ok(fs.existsSync(path.join(site, `devkit/skills/${present}.md`)) && !fs.existsSync(path.join(site, `devkit/skills/${absent}.md`)));
    assert.equal(read(site, 'devkit/skills/changed.md'), change['skills/changed.md']);
    assert.equal(distHash(site, to), builtHash);
    assert.equal(JSON.parse(distPair(site, to)[1]).sha256, builtHash);
    if (to === '3.1.1') assert.deepEqual(distPair(site, '3.1.0'), oldPair);
    else oldPair = distPair(site, '3.1.0');
    assert.deepEqual([...Object.keys(own).map(file => read(site, file).replaceAll('\r\n', '\n')), read(site, 'devkit/dist/keep.txt')], [...Object.values(own), 'keep\n']);
    assert.deepEqual([git(site, 'rev-parse', tagOf(zip)), git(site, 'rev-parse', 'devkit-3.1.0'), git(site, 'status', '--short')], [git(site, 'rev-parse', 'HEAD'), legacy, '']);
    if (from === 'rebuild 1') {
      const renamed = path.join(temp(), `framework-devkit-${to}-same-build.zip`);
      fs.copyFileSync(zip, renamed); fs.copyFileSync(zip.replace(/\.zip$/, '.manifest.json'), renamed.replace(/\.zip$/, '.manifest.json'));
      before = state(); const pair = distPair(site, to);
      const modified = fs.statSync(path.join(site, `devkit/dist/framework-${to}.zip`)).mtimeMs;
      assert.match(assemble(renamed), /已是目标构建/);
      assert.match(finish(renamed), /已是目标构建/);
      assert.deepEqual([state(), distPair(site, to), fs.statSync(path.join(site, `devkit/dist/framework-${to}.zip`)).mtimeMs], [before, pair, modified]);
    }
  }
  untouched();
});

onWindows('只有验过的提交能进主线：主线前进、适配没提交或没构建过都拒绝并保留现场，处理后重跑同一段就做完', async () => {
  const { release, site, state, next: at, assemble, finish } = await downstream();
  const zip = await release('3.1.1', { 'skills/changed.md': '3.1.1\n' }), next = at(zip), main = git(site, 'branch', '--show-current');
  const another = await release('3.1.1', { 'skills/changed.md': 'other\n' });
  assemble(zip);
  const beforeOther = state();
  assert.match(finish(another, { expectFailure: true }), /同一目标/);
  assert.deepEqual(state(), beforeOther);
  // 验证期间同事往主线提交了插件改动。
  write(site, 'extensions/notes/manifest.yaml', 'plugin 2\n');
  commit(site, 'plugin');
  const before = state(), refused = reason => { assert.match(finish(zip, { expectFailure: true }), reason); assert.deepEqual(state(), before, '主线、标签和新目录都不动'); };
  refused(/缺少本次构建的两件/);
  const built = await verified(next, '3.1.1');
  const sidecar = read(next, 'devkit/dist/framework-3.1.1.manifest.json');
  write(next, 'devkit/dist/framework-3.1.1.manifest.json', JSON.stringify({ ...JSON.parse(sidecar), sha256: '0'.repeat(64) }));
  refused(/sha256/);
  fs.writeFileSync(built.manifestPath, sidecar);
  refused(/不能快进/);
  // 按手册先在新目录整合。联验时又做了适配，还没提交。
  git(next, 'merge', '-q', main);
  write(next, 'devkit/profiles/shop-web/adapter.md', 'adapter\n');
  refused(/\?\? devkit\/profiles\/shop-web\/adapter\.md/);
  assert.equal(read(next, 'devkit/profiles/shop-web/adapter.md'), 'adapter\n');

  commit(next, 'adapter');
  const final = git(next, 'rev-parse', 'HEAD');
  refused(/source_commit.*不一致/);
  await verified(next, '3.1.1');
  finish(zip);
  assert.deepEqual([git(site, 'rev-parse', 'HEAD'), git(site, 'rev-parse', tagOf(zip)), git(site, 'status', '--short'), fs.existsSync(next)], [final, final, '', false]);
  assert.deepEqual(['devkit/skills/changed.md', 'devkit/profiles/shop-web/adapter.md', 'extensions/notes/manifest.yaml'].map(file => read(site, file)), ['3.1.1\n', 'adapter\n', 'plugin 2\n']);
});

onWindows('换版本先查官方内容：没提交的工作、改过或多出来的文件和浅克隆都停下，不留分支和目录', async () => {
  const { release, untouched, site, refused, assemble } = await downstream();
  const zip = await release('3.1.1', { 'skills/changed.md': '3.1.1\n' });
  write(site, 'devkit/profiles/shop-web/draft.md', 'draft\n');
  refused(zip, /\?\? devkit\/profiles\/shop-web\/draft\.md/);
  commit(site, 'draft');
  write(site, 'devkit/skills/changed.md', 'patched\n');
  write(site, 'devkit/profiles/generic/extra.md', 'extra\n');
  commit(site, 'patch');
  refused(zip, /A\tdevkit\/profiles\/generic\/extra\.mdM\tdevkit\/skills\/changed\.md/);
  const shallow = path.join(temp(), 'shallow copy');
  git(path.dirname(shallow), 'clone', '-q', '--depth', '1', `file:///${site.replaceAll('\\', '/')}`, shallow);
  assert.match(assemble(zip, { expectFailure: true }, shallow), /git fetch --unshallow/);
  assert.deepEqual(fs.readdirSync(path.dirname(shallow)), ['shallow copy']);
  untouched();
});

onWindows('换版本先查 ZIP、身份、版本、平台名和提交身份：错配、同名引用冲突、未选择的回退、同名平台和没配身份都停下', async () => {
  const { release, site, refused } = await downstream();
  const rebuilt = await release('3.1.0', { 'skills/changed.md': 'rebuilt\n' });
  for (const [zip, reason] of wrongZips(rebuilt)) refused(zip, reason);
  const collision = await release('3.1.1');
  git(site, 'tag', tagOf(collision));
  refused(collision, /指向另一构建/);
  refused(await release('3.0.9'), /较低版本/);
  refused(await release('3.1.2', { 'profiles/shop-web/profile.yaml': 'official\n' }), /profiles\/shop-web/);
  assert.equal(read(site, 'devkit/profiles/shop-web/profile.yaml'), 'web\n');
  refused(await release('3.1.3', { 'profiles/shop-web/profile.yaml': null }), /GIT_COMMITTER_IDENT/, { GIT_COMMITTER_NAME: '' });
});

async function withLockedFile(file, task) {
  const escaped = file.replaceAll("'", "''");
  const script = `$f = [IO.File]::Open('${escaped}', 'Open', 'Read', 'Read'); [Console]::WriteLine('ready'); $null = [Console]::ReadLine(); $f.Dispose()`;
  const holder = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(holder, 'exit');
  try {
    const [data] = await Promise.race([once(holder.stdout, 'data'), exited]);
    assert.equal(data?.toString().trim(), 'ready', `未能占用 ${file}`);
    return task();
  } finally {
    holder.stdin.end('\n');
    await exited;
  }
}

onWindows('同名清单被占用时保住原配对，已快进和已打标签仍可直接重跑收尾', async () => {
  const { release, site, next, assemble, finish, state } = await downstream();
  const zip = await release('3.1.0', { 'skills/changed.md': 'rebuilt\n' });
  assemble(zip);
  await verified(next(zip), '3.1.0');
  const old = distPair(site, '3.1.0'), targetHash = distHash(next(zip), '3.1.0');
  await withLockedFile(path.join(site, 'devkit/dist/framework-3.1.0.manifest.json'), () => {
    assert.match(finish(zip, { expectFailure: true }), /已合入.*收尾未完成/);
    assert.deepEqual(distPair(site, '3.1.0'), old);
    assert.equal(git(site, 'rev-parse', 'HEAD'), git(next(zip), 'rev-parse', 'HEAD'));
    assert.equal(git(site, 'rev-parse', tagOf(zip)), git(next(zip), 'rev-parse', 'HEAD'));
    assert.match(assemble(zip), /请继续验证或执行第二段收尾/);
  });
  finish(zip);
  assert.equal(distHash(site, '3.1.0'), targetHash);
  assert.equal(JSON.parse(distPair(site, '3.1.0')[1]).sha256, targetHash);
  assert.ok(!fs.existsSync(next(zip)));
  const done = state();
  assert.match(finish(zip), /已是目标构建/);
  assert.deepEqual(state(), done);
});

onWindows('产物已就位但升级工作树因占用只清理了一部分，重复两段仍报告已是目标构建', async () => {
  const { release, site, next, assemble, finish, state } = await downstream();
  const zip = await release('3.1.0', { 'README.md': 'locked official file\n' });
  assemble(zip);
  const upgrade = next(zip);
  await verified(upgrade, '3.1.0');
  const commit = git(upgrade, 'rev-parse', 'HEAD'), expected = distHash(upgrade, '3.1.0');
  const leftover = path.join(upgrade, 'devkit', 'README.md');
  await withLockedFile(leftover, () => {
    assert.match(finish(zip), /已经换到/);
    assert.equal(git(site, 'rev-parse', tagOf(zip)), commit);
    assert.equal(git(site, 'rev-parse', 'HEAD'), commit);
    assert.equal(distHash(site, '3.1.0'), expected);
    assert.doesNotMatch(git(site, 'worktree', 'list', '--porcelain'), /branch refs\/heads\/upgrade\//);
    assert.ok(fs.existsSync(leftover));
    assert.ok(!fs.existsSync(path.join(upgrade, '.git')));
  });
  const before = [state(), distPair(site, '3.1.0')];
  assert.match(assemble(zip), /已是目标构建/);
  assert.match(finish(zip), /已是目标构建/);
  assert.deepEqual([state(), distPair(site, '3.1.0')], before);
  assert.ok(fs.existsSync(leftover), '不会自动删除已注销目录');
});

onWindows('第一段提交被钩子拒绝后保留暂存现场，完成提交才能继续验证', async () => {
  const { release, site, next, assemble, finish, state } = await downstream();
  const zip = await release('3.1.0', { 'README.md': 'updated official file\n' });
  const hooks = path.join(temp(), 'hooks');
  write(hooks, 'pre-commit', '#!/bin/sh\nexit 1\n');
  git(site, 'config', 'core.hooksPath', hooks);
  const old = state();
  assert.match(assemble(zip, { expectFailure: true }), /目标内容尚未提交.*git commit/);
  const upgrade = next(zip);
  assert.equal(git(upgrade, 'rev-parse', 'HEAD'), old[0]);
  const staged = git(upgrade, 'diff', '--cached', '--name-status');
  assert.match(staged, /devkit\/README\.md/);
  git(site, 'config', '--unset', 'core.hooksPath');
  assert.match(assemble(zip, { expectFailure: true }), /核对 git status 和暂存内容.*git commit/);
  assert.equal(git(upgrade, 'rev-parse', 'HEAD'), old[0]);
  assert.equal(git(upgrade, 'diff', '--cached', '--name-status'), staged);
  assert.equal(git(site, 'rev-parse', 'HEAD'), old[0]);
  git(upgrade, 'commit', '-qm', 'DevKit 3.1.0');
  assert.match(assemble(zip), /请继续验证/);
  const landed = git(upgrade, 'rev-parse', 'HEAD');
  await verified(upgrade, '3.1.0');
  assert.match(finish(zip), /已经换到/);
  assert.equal(git(site, 'rev-parse', 'HEAD'), landed);
});
