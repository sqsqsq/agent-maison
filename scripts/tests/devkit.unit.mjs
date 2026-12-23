// DevKit 的选材、身份和换基线（官方专用）。公共工具新引入官方依赖、官方套件误入开发包或命令悬空时，
// 在官方仓当场暴露，不必等到隔离目录构建才发现。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import extractZip from 'extract-zip';
import { DEVKIT_MANIFEST, INCLUDE, UPSTREAM_ONLY, devkitPackageJson, listGitFiles, packDevkit, selectDevkitFiles } from '../pack-devkit.mjs';
import { gitConfig, runGuide } from '../verify-devkit.mjs';
import { assertInZipManifest } from '../verify-release-pack.mjs';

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
  const root = officialTree({ [log]: 'one\r\ntwo\n', 'harness/tests/fixtures/bin/tool.txt': 'tool\n' });
  const personal = path.join(temp(), 'ignore');
  fs.writeFileSync(personal, '*.log\nbin/\n');
  git(root, 'config', 'core.excludesFile', personal);
  fs.appendFileSync(path.join(root, '.git/info/exclude'), 'tool.txt\n');
  git(root, 'config', 'core.autocrlf', 'true');
  write(root, 'README.md', read(root, 'README.md').replace('\n', '\r\n'));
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
  const committed = git(root, 'ls-files').split('\n').filter(file => !UPSTREAM_ONLY.some(entry => entry === file || entry.endsWith('/') && file.startsWith(entry)));
  assert.deepEqual(identity.files.map(file => file.path).sort(), committed.sort());
  assert.ok(committed.includes(log) && committed.includes('harness/tests/fixtures/bin/tool.txt') && !committed.includes('skills/draft.md'));
  assert.equal(read(devkit, 'README.md'), 'README.md\n');
  assert.equal(read(devkit, log), 'one\r\ntwo\n');
});

for (const [name, change, message] of [
  ['有暂存未提交的改动', root => { write(root, 'README.md', 'next\n'); git(root, 'add', 'README.md'); }, /索引里有未提交的改动/],
  ['必要输入没有入库', root => { git(root, 'rm', '-q', 'DEVKIT.md'); commit(root); }, /没有受版本管理：DEVKIT\.md/],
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
const guide = read(repo, 'DEVKIT.md');
const STEPS = [['第一次建仓', 0], ['克隆共建仓', 0], ['开发自有平台', 0], ['构建自己的 Framework', 0], ['单独发布插件', 0], ['换到新的官方版本', 0], ['换到新的官方版本', 1]];
// 命令按 Windows 自带的 PowerShell 写，只有 Windows 能原样执行。其他系统照常跑其余用例。
const onWindows = process.platform === 'win32' ? test : () => {};

test('手册的命令没有默认盘符、示例值和占位符，写入前先说明，不替人推送，链接都通', () => {
  const blocks = [...guide.matchAll(/```powershell\n([\s\S]*?)```/g)];
  assert.equal(blocks.length, STEPS.length, '新增的命令段也要登记试跑');
  const [opening] = blocks[0][1].match(/^(?:.*\n){3}/);
  let end = 0;
  for (const { 0: fence, 1: command, index } of blocks) {
    assert.ok(command.startsWith(opening), `每段开头的遇错即停和 run 要一样：${command}`);
    assert.doesNotMatch(command, /[a-z]:[\\/]|[<>]|\d+\.\d+|acme|maison|push/i);
    assert.doesNotMatch(command, /\n\s*\n/, '命令里有空行，旧控制台会从那里截断');
    assert.match(guide.slice(end, index), /\*\*会写什么\*\*/, `没有先说明会写什么：${command}`);
    end = index + fence.length;
  }
  for (const [, name] of guide.matchAll(/^\| `\$(\w+)` \|/gm)) assert.ok(blocks.some(([, command]) => command.includes(`$${name}`)), `没有命令用到 $${name}`);
  for (const [, file, anchor] of guide.matchAll(/\]\(([^)#]*)#?([^)]*)\)/g)) {
    assert.ok(!file || files.includes(file), `开发包里没有 ${file}`);
    const headings = [...(file ? read(repo, file) : guide).matchAll(/^#+ (.+)$/gm)].map(([, text]) => text.toLowerCase().replaceAll(' ', '-'));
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
  runGuide('构建自己的 Framework', { repo: `${site}\\` }, options);
  runGuide('单独发布插件', { app: `${app}\\`, plugin: `${plugin}\\` }, options);
  assert.deepEqual(read(root, 'calls.txt').trim().split(/\r?\n/), [
    ...['npm install', 'npm run harness:install', 'npm test -- --profile shop-web', 'npm run release:all'].map(call => `${site}\\devkit|${call}`),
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
  return [[fake('damaged.zip', 'x'), /sha256.*damaged\.zip/], [fake('framework-3.1.0.zip', fs.readFileSync(zip), { inZipManifest: { path: 'framework/RELEASE-MANIFEST.json' } }), /DevKit.*framework-3\.1\.0\.zip/]];
}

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
  assert.deepEqual([fs.readdirSync(empty).sort(), git(empty, 'status', '--short'), git(empty, 'rev-parse', 'devkit-3.1.0')], [['.git', 'devkit'], '', git(empty, 'rev-parse', 'HEAD')]);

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
async function downstream() {
  const release = upstream(), { cwd, untouched } = bystander();
  const root = temp(), seed = path.join(root, '共建 仓'), site = path.join(root, '同事的 克隆');
  const run = (heading, block, values, options) => runGuide(heading, values, { block, cwd, env: neutral, capture: true, ...options });
  run('第一次建仓', 0, { zip: await release('3.1.0'), repo: seed });
  const own = { 'devkit/profiles/shop-web/profile.yaml': 'web\n', 'devkit/profiles/shop-admin/profile.yaml': 'admin\n', 'extensions/notes/manifest.yaml': 'plugin\n', 'shop-web/notes.md': 'root\n' };
  for (const [file, text] of Object.entries(own)) write(seed, file, text);
  commit(seed, 'own');
  git(seed, 'tag', '-d', 'devkit-3.1.0');
  run('克隆共建仓', 0, { url: seed, repo: site });
  write(site, 'devkit/dist/framework-3.1.0.zip', 'built 3.1.0\n');
  const state = () => [git(site, 'rev-parse', 'HEAD'), git(site, 'status', '--short'), git(site, 'tag', '--list'), git(site, 'branch', '--list'), fs.readdirSync(root)];
  const step = block => (zip, options, target = `${site}\\`) => run('换到新的官方版本', block, { zip, repo: target }, options);
  const refused = (zip, reason, env = neutral) => { const before = state(); assert.match(step(0)(zip, { env, expectFailure: true }), reason); assert.deepEqual(state(), before, '检查不改任何东西'); };
  return { release, untouched, site, own, state, refused, next: version => `${site}-${version}`, assemble: step(0), finish: step(1) };
}
/** 在新目录里验证过：装过依赖，出过包。 */
const verified = (next, version) => { write(next, 'devkit/harness/node_modules/pkg/index.js', '1\n'); for (const type of ['zip', 'manifest.json']) write(next, `devkit/dist/framework-${version}.${type}`, `built ${version}\n`); };

onWindows('新成员照手册连续换两次版本：官方增删改到位，所有自有平台、插件和构建产物都在，合并前原目录不动', async () => {
  const { release, untouched, site, own, state, next, assemble, finish } = await downstream();
  for (const [from, to, change, present, absent] of [
    ['3.1.0', '3.1.1', { 'skills/old.md': null, 'skills/new.md': 'new\n', 'skills/changed.md': '3.1.1\n' }, 'new', 'old'],
    ['3.1.1', '3.1.2', { 'skills/new.md': null, 'skills/old.md': 'back\n', 'skills/changed.md': '3.1.2\n' }, 'old', 'new'],
  ]) {
    const zip = await release(to, change), [head] = state();
    assert.match(assemble(zip), /shop-admin shop-web/, '把认出的自有平台告诉读者');
    assert.deepEqual([state().slice(0, 2), read(site, 'devkit/skills/changed.md')], [[head, ''], `${from}\n`], '合并前原目录还是旧版');
    verified(next(to), to);
    finish(zip);
    assert.ok(!fs.existsSync(next(to)));
    assert.equal(JSON.parse(read(site, `devkit/${DEVKIT_MANIFEST}.json`)).version, to);
    assert.deepEqual(git(site, 'ls-files').split('\n').sort(), [...official(site), ...Object.keys(own)].sort());
    assert.ok(fs.existsSync(path.join(site, `devkit/skills/${present}.md`)) && !fs.existsSync(path.join(site, `devkit/skills/${absent}.md`)));
    assert.deepEqual(['devkit/skills/changed.md', 'devkit/dist/framework-3.1.0.zip', `devkit/dist/framework-${to}.zip`, `devkit/dist/framework-${to}.manifest.json`, ...Object.keys(own)].map(file => read(site, file)),
      [`${to}\n`, 'built 3.1.0\n', `built ${to}\n`, `built ${to}\n`, 'web\n', 'admin\n', 'plugin\r\n', 'root\r\n']);
    assert.deepEqual([git(site, 'rev-parse', `devkit-${to}`), git(site, 'status', '--short')], [git(site, 'rev-parse', 'HEAD'), '']);
  }
  untouched();
});

onWindows('只有验过的提交能进主线：主线前进、适配没提交或没构建过都拒绝并保留现场，处理后重跑同一段就做完', async () => {
  const { release, site, state, next: at, assemble, finish } = await downstream();
  const zip = await release('3.1.1', { 'skills/changed.md': '3.1.1\n' }), next = at('3.1.1'), main = git(site, 'branch', '--show-current');
  assemble(zip);
  // 验证期间同事往主线提交了插件改动。
  write(site, 'extensions/notes/manifest.yaml', 'plugin 2\n');
  commit(site, 'plugin');
  const before = state(), refused = reason => { assert.match(finish(zip, { expectFailure: true }), reason); assert.deepEqual(state(), before, '主线、标签和新目录都不动'); };
  refused(/PathNotFound/);
  verified(next, '3.1.1');
  refused(/Not possible to fast-forward/);
  // 按手册先在新目录整合。联验时又做了适配，还没提交。
  git(next, 'merge', '-q', main);
  write(next, 'devkit/profiles/shop-web/adapter.md', 'adapter\n');
  refused(/\?\? devkit\/profiles\/shop-web\/adapter\.md/);
  assert.equal(read(next, 'devkit/profiles/shop-web/adapter.md'), 'adapter\n');

  commit(next, 'adapter');
  const final = git(next, 'rev-parse', 'HEAD');
  finish(zip);
  assert.deepEqual([git(site, 'rev-parse', 'HEAD'), git(site, 'rev-parse', 'devkit-3.1.1'), git(site, 'status', '--short'), fs.existsSync(next)], [final, final, '', false]);
  assert.deepEqual(['devkit/skills/changed.md', 'devkit/profiles/shop-web/adapter.md', 'extensions/notes/manifest.yaml', 'devkit/dist/framework-3.1.1.zip'].map(file => read(site, file)), ['3.1.1\n', 'adapter\n', 'plugin 2\n', 'built 3.1.1\n']);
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

onWindows('换版本先查 ZIP、版本、平台名和提交身份：不对的包、同一版、换过的版本、自带同名平台的新版和没配身份都停下，两份平台都留着', async () => {
  const { release, site, refused } = await downstream();
  const rebuilt = await release('3.1.0', { 'skills/changed.md': 'rebuilt\n' });
  for (const [zip, reason] of [...wrongZips(rebuilt), [rebuilt, /devkit-3\.1\.0/]]) refused(zip, reason);
  git(site, 'tag', 'devkit-3.1.1');
  refused(await release('3.1.1'), /devkit-3\.1\.1/);
  refused(await release('3.1.2', { 'profiles/shop-web/profile.yaml': 'official\n' }), /profiles\/shop-web/);
  assert.equal(read(site, 'devkit/profiles/shop-web/profile.yaml'), 'web\n');
  refused(await release('3.1.3', { 'profiles/shop-web/profile.yaml': null }), /GIT_COMMITTER_IDENT/, { GIT_COMMITTER_NAME: '' });
});
