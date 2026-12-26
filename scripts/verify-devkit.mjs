#!/usr/bin/env node
// verify-devkit.mjs — 按 DEVKIT.md 当一次下游：只用 DevKit ZIP，在干净的普通 Git 仓里开发平台、构建 Framework、装进业务工程。
// 官方专用，不随 DevKit 发出。官方仓的全量证明不了包里没少东西；这里完整测试只在下游自己的构建里跑一次。
//
// 用法（仓库根）：node scripts/verify-devkit.mjs --zip <framework-devkit.zip> --manifest <清单> --framework <同批 framework.zip>
import assert from 'assert/strict';
import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import extractZip from 'extract-zip';

import { DEVKIT_GUIDE_SOURCE, DEVKIT_MANIFEST } from './pack-devkit.mjs';
import { REPO_ROOT } from './release-build.mjs';
import { assertInZipManifest } from './verify-release-pack.mjs';

const GUIDE = path.join(REPO_ROOT, DEVKIT_GUIDE_SOURCE);
const sample = devkit => path.join(devkit, 'scripts/tests/fixtures/sample-downstream');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * 执行 DEVKIT.md 某一节的第 block 段命令，限 Windows。和照手册做的人一样，只给手册列出的变量赋值，命令一个字都不改；
 * cwd 是启动时所在的目录，不该影响结果。
 */
export function runGuide(heading, values, { block = 0, cwd = os.tmpdir(), guideFile = GUIDE, ...options } = {}) {
  const guide = fs.readFileSync(guideFile, 'utf8');
  const section = guide.split(/^## /m).find(text => text.startsWith(heading)) ?? '';
  const commands = [...section.matchAll(/```powershell\n([\s\S]*?)```/g)][block]?.[1];
  assert(commands, `DEVKIT.md 的“${heading}”没有第 ${block + 1} 段命令`);
  const assignments = Object.entries(values).map(([name, value]) => {
    assert(guide.includes(`\n| \`$${name}\` |`), `手册没有告诉读者要填 $${name}`);
    return `$${name} = '${value.replaceAll("'", "''")}'`;
  });
  return shell([...assignments, commands].join('\n'), cwd, { ...options, powershell: true, label: `DEVKIT.md“${heading}”第 ${block + 1} 段：${assignments.join('；')}` });
}

/**
 * 按 DEVKIT.md 的步骤把样例平台改成自己的：换名字，fixture 目录与其中的平台名一起换，Skill 用到的模板从通用平台复制。
 * 标志文件故意留着和样例一样：刚开始改的下游就是这样，官方的共同测试不能因此失败。
 */
function installSampleProfile(devkit, id) {
  const home = path.join(devkit, 'profiles', id);
  fs.cpSync(path.join(sample(devkit), 'profiles/acme-node'), home, { recursive: true, errorOnExist: true, force: false });
  fs.renameSync(path.join(home, 'harness/tests/fixtures/acme-node'), path.join(home, 'harness/tests/fixtures', id));
  for (const file of ['profile.yaml', `harness/tests/fixtures/${id}/entry_outside_module/INPUT/framework.config.json`]) {
    const text = fs.readFileSync(path.join(home, file), 'utf8');
    assert(text.includes('acme-node'), file);
    fs.writeFileSync(path.join(home, file), text.replaceAll('acme-node', id));
  }
  fs.cpSync(path.join(devkit, 'profiles/generic/skills'), path.join(home, 'skills'), { recursive: true });
  const assets = path.join(home, 'skills/skill-assets.yaml');
  fs.writeFileSync(assets, fs.readFileSync(assets, 'utf8').replace(/^profile: generic$/m, `profile: ${id}`));
}

// 下游从自己的终端开始：不带外层 npm 命令和 Maison 运行留下的环境；提交用中性身份。
const baseEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(npm_(lifecycle|package|command|execpath|node_execpath|config_local_prefix)|INIT_CWD$|MAISON_)/i.test(key))),
  GIT_AUTHOR_NAME: 'downstream', GIT_AUTHOR_EMAIL: 'downstream@example.invalid', GIT_COMMITTER_NAME: 'downstream', GIT_COMMITTER_EMAIL: 'downstream@example.invalid',
};
export const gitConfig = entries => Object.fromEntries([['GIT_CONFIG_COUNT', String(entries.length)],
  ...entries.flatMap(([key, value], index) => [[`GIT_CONFIG_KEY_${index}`, key], [`GIT_CONFIG_VALUE_${index}`, value]])]);

/** 跑一条命令；capture 时返回标准输出。expectFailure 时要求它失败，返回去掉换行的全部输出：PowerShell 按窗口宽度折行，会把文件名从中间断开。 */
function shell(command, cwd, { env = {}, capture = false, expectFailure = false, powershell = false, label = `$ ${command}` } = {}) {
  console.log(`\n[devkit:verify] ${label}`);
  const options = { cwd, maxBuffer: 64 * 1024 * 1024, stdio: capture || expectFailure ? 'pipe' : 'inherit', env: { ...baseEnv, ...env } };
  // Windows PowerShell must discover its own modules, even when the caller is PowerShell 7.
  if (powershell) for (const key of Object.keys(options.env)) if (key.toLowerCase() === 'psmodulepath') delete options.env[key];
  const run = powershell ? spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], options) : spawnSync(command, { ...options, shell: true });
  const [stdout, stderr] = [run.stdout, run.stderr].map(decode);
  if (run.error || (run.status !== 0) !== expectFailure) throw new Error(`${expectFailure ? '本该被拒绝' : '失败'}：${label}\n${run.error?.message ?? stdout + stderr}`);
  return expectFailure ? (stdout + stderr).replace(/\r?\n/g, '') : stdout;
}

/** 中文 Windows 上 PowerShell 按 GBK 写自己的文字，Git 和 Node 写 UTF-8，两种会混在同一份输出里，所以逐行认。 */
function decode(bytes) {
  return (bytes?.toString('latin1') ?? '').split('\n').map(line => {
    const raw = Buffer.from(line, 'latin1'), text = raw.toString('utf8');
    return text.includes('\uFFFD') ? new TextDecoder('gbk').decode(raw) : text;
  }).join('\n');
}

// 手册的命令按 Windows 自带的 PowerShell 写，在 Windows 上原样执行。其他系统没有它，直接做同样的几步：
// 照样证明开发包在那里能用，但不算验证过手册的命令。
const windows = process.platform === 'win32';
const steps = windows ? {
  create: (values, options) => runGuide('第一次建仓', values, options),
  clone: (values, options) => runGuide('克隆共建仓', values, options),
  develop: (values, options) => runGuide('开发自有平台', values, options),
  prepare: (values, options) => runGuide('准备无设备测试用的 Python', values, { ...options, block: 1 }),
  build: (values, options) => runGuide('构建自己的 Framework', values, options),
  install: (values, options) => runGuide('单独发布插件', values, options),
} : {
  async create({ zip, repo }, options) {
    await extractZip(zip, { dir: repo });
    const { version } = readJson(path.join(repo, `devkit/${DEVKIT_MANIFEST}.json`));
    const sha = sha256(path.join(repo, `devkit/${DEVKIT_MANIFEST}.json`));
    for (const command of ['git init -q', 'git add -f devkit', `git commit -q -m "DevKit ${version}"`, `git tag devkit-${version}-${sha.slice(0, 12)}`]) shell(command, repo, options);
  },
  clone: ({ url, repo }, options) => shell(`git clone -q "${url}" "${repo}"`, path.dirname(repo), options),
  develop: ({ repo, id }) => ['npm install', 'npm run harness:install', `npm test -- --profile ${id}`].forEach(command => shell(command, path.join(repo, 'devkit'))),
  prepare({ repo, python }) {
    const cwd = path.join(repo, 'devkit');
    const env = { ...baseEnv, PYTHONPATH: path.join(cwd, 'profiles/hmos-app/vendor/hylyre/src') };
    const check = spawnSync(python, ['-B', '-m', 'hylyre', '--help'], { cwd, env, stdio: 'inherit' });
    if (check.status !== 0) throw new Error(`Hylyre 自检失败（${python}）。按 DEVKIT.md 准备 Python 基础依赖。${check.error ? '\n' + check.error.message : ''}`);
  },
  build: ({ repo, python }) => shell('npm run release:all', path.join(repo, 'devkit'), { env: { MAISON_PYTHON: python } }),
  install: ({ app, plugin }, options) => shell(`npx ts-node scripts/extension.ts install "${plugin}" --project-root "${app}" --json`, path.join(app, 'framework/harness'), options),
};

/** 目录下全部文件的内容摘要；skip 命中的相对路径不看。 */
function digest(root, skip = () => false, rel = '') {
  return Object.assign({}, ...fs.readdirSync(path.join(root, rel), { withFileTypes: true }).map(entry => {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (skip(child)) return {};
    return entry.isDirectory() ? digest(root, skip, child) : { [child]: sha256(path.join(root, child)) };
  }));
}

/** 建仓：解出 ZIP 原样入库，再由“同事”克隆。返回克隆出来的共建仓。 */
async function createRepository(work, received, manifest) {
  // 下载目录、共建仓和业务工程的路径都带空格，读者的机器上很常见。
  const zip = path.join(work, '收到的 包', path.basename(received));
  fs.mkdirSync(path.dirname(zip));
  fs.copyFileSync(received, zip);
  fs.copyFileSync(manifest, zip.replace(/\.zip$/, '.manifest.json'));
  const seed = path.join(work, '共建 仓');
  // 个人忽略规则命中官方测试数据，也不得漏提交。
  const excludes = path.join(work, 'personal-ignore');
  fs.writeFileSync(excludes, '*.log\nbin/\n');
  await steps.create({ zip, repo: seed }, { env: gitConfig([['commit.gpgsign', 'false'], ['core.excludesFile', excludes]]) });
  assert.deepEqual(fs.readdirSync(seed).sort(), ['.git', 'devkit'], 'ZIP 顶层只应有 devkit/');
  // 克隆方是 Windows 的常见默认（检出转 CRLF）；仓内属性应保住每个字节。
  const site = path.join(work, '同事的 克隆');
  steps.clone({ url: seed, repo: site }, { env: gitConfig([['core.autocrlf', 'true']]) });
  shell('git config core.autocrlf true', site);
  assertInZipManifest(path.join(site, 'devkit'), manifest, DEVKIT_MANIFEST);
  assert.equal(sha256(path.join(site, 'devkit/DEVKIT.md')), sha256(GUIDE), '正在执行的说明不是包里那一份');
  return site;
}

/** 开发与构建：加一个平台和一个插件，按说明装依赖、按平台测试、跑一次完整构建。返回产出的两件。 */
function developAndBuild(site, id) {
  const devkit = path.join(site, 'devkit');
  const guideFile = path.join(devkit, 'DEVKIT.md');
  installSampleProfile(devkit, id);
  fs.cpSync(path.join(sample(devkit), 'extensions'), path.join(site, 'extensions'), { recursive: true });
  const env = gitConfig([['commit.gpgsign', 'false']]);
  shell('git add -A', site, { env });
  shell(`git commit -q -m "${id}"`, site, { env });
  const packages = ['package.json', 'harness/package.json'].map(file => path.join(devkit, file));
  const beforeInstall = packages.map(sha256);
  steps.develop({ repo: site, id }, { guideFile });
  assert.deepEqual(packages.map(sha256), beforeInstall, '安装不得改写 package.json');
  const devkitName = readJson(packages[0]).name;
  const parentDependency = path.join(devkit, 'harness/node_modules', devkitName);
  assert(!fs.readdirSync(path.dirname(parentDependency)).includes(path.basename(parentDependency)), 'harness 安装不得引入父工程');
  assert(!fs.existsSync(path.join(devkit, 'harness/reports/test-run/full.json')), '按平台筛选不得写出全量证明');
  const python = process.env.MAISON_PYTHON || 'python';
  steps.prepare({ repo: site, python }, { guideFile });
  steps.build({ repo: site, python }, { guideFile });
  assert.equal(shell('git status --porcelain', site, { capture: true }), '', '构建后共建仓应保持干净');
  const { version } = readJson(path.join(devkit, 'package.json'));
  return { zip: path.join(devkit, `dist/framework-${version}.zip`), manifest: path.join(devkit, `dist/framework-${version}.manifest.json`) };
}

/** 产出的 Framework 等于官方同批加上自有平台，身份指向共建提交，测试与下游内容不进包。 */
async function compareWithOfficial(work, site, id, built, officialZip) {
  const unpack = async (zip, name) => { const dir = path.join(work, name); await extractZip(zip, { dir }); return path.join(dir, 'framework'); };
  const [ours, official] = [await unpack(built.zip, 'built'), await unpack(officialZip, 'official')];
  const commit = file => readJson(file).source_commit;
  assert.equal(commit(path.join(site, 'devkit/DEVKIT-MANIFEST.json')), commit(path.join(official, 'RELEASE-MANIFEST.json')), 'DevKit 与官方 Framework 不是同一来源');
  const files = root => Object.fromEntries(readJson(path.join(root, 'RELEASE-MANIFEST.json')).files.map(file => [file.path, file.sha256]));
  const [mine, theirs] = [files(ours), files(official)];
  const profile = `profiles/${id}/`;
  assert.deepEqual(Object.fromEntries(Object.entries(mine).filter(([file]) => !file.startsWith(profile))), theirs, '自有平台以外的内容应与官方同批逐字节一致');
  const shared = Object.keys(theirs).filter(file => file.startsWith('profiles/generic/skills/')).map(file => file.replace('profiles/generic/', profile));
  assert.deepEqual(Object.keys(mine).filter(file => file.startsWith(profile)), ['coding-host-rules.ts', 'project-structure.ts', 'providers/acme-ut.ts']
    .map(file => `${profile}harness/${file}`).concat(`${profile}profile.yaml`, shared), '平台的实现和模板进包，测试不进包');
  assert.equal(commit(path.join(ours, 'RELEASE-MANIFEST.json')), shell('git rev-parse HEAD', site, { capture: true }).trim());
  return ours;
}

/** 业务工程：装入产出的 Framework，用自有平台初始化和编译；装插件后只升级其中一个。 */
function useInProject(work, site, id, built, unpacked) {
  const app = path.join(work, '业务 工程');
  const write = (file, text) => { fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true }); fs.writeFileSync(path.join(app, file), text); };
  write('acme.project.json', JSON.stringify({ name: 'acme-shop', modules: [{ name: 'Orders', path: 'server' }] }));
  write('server/index.cjs', 'exports.total = items => items.reduce((sum, item) => sum + item, 0);\n');
  write('docs/team.md', '团队自己的资料\n');
  shell('git init -q', app);
  shell(`node "${path.join(unpacked, 'harness/scripts/init-deploy.mjs')}" --project-root "${app}" --manifest "${built.manifest}" --zip "${built.zip}" --execute`, app);
  const framework = path.join(app, 'framework');
  const delivered = () => digest(framework, file => /(^|\/)node_modules$/.test(file) || file === 'harness/package-lock.json' || /^harness\/(reports|state)\/(?!\.gitkeep)/.test(file));
  assert.deepEqual(delivered(), digest(unpacked), '装进工程的字节就是受测的字节');

  const harness = path.join(framework, 'harness');
  shell('npm install --no-audit --no-fund', harness);
  const ts = (script, args, options) => shell(`npx ts-node scripts/${script}.ts ${args} --project-root "${app}"`, harness, options);
  ts('init-orchestrate', '--scope project --execute --smart-auto --materialized-adapters codex');
  assert.equal(readJson(path.join(app, 'framework.config.json')).project_profile.name, id);
  ts('compile', '--report-dir doc/reports/compile');
  assert.equal(readJson(path.join(app, 'doc/reports/compile/compile-report.json')).execution.command, 'acme-compile');
  assert.doesNotMatch(shell('npm run check:global', harness, { capture: true }), /✗ FAIL/, '照说明建的平台，全局检查不应有 FAIL');

  const install = (plugin, options) => steps.install({ app, plugin }, { capture: true, ...options });
  const plugin = path.join(work, '插件 新版/acme-notes');
  const release = (version, note) => {
    fs.rmSync(plugin, { recursive: true, force: true });
    fs.cpSync(path.join(site, 'extensions/acme-notes'), plugin, { recursive: true });
    fs.writeFileSync(path.join(plugin, 'manifest.yaml'), fs.readFileSync(path.join(plugin, 'manifest.yaml'), 'utf8').replace('version: "1.0.0"', `version: "${version}"`));
    fs.appendFileSync(path.join(plugin, 'skills/acme-notes/SKILL.md'), note);
  };
  release('1.0.0', '');
  install(plugin);
  install(path.join(site, 'devkit/extensions/ux-behavior-spec'));
  ts('extension', 'disable ux-behavior-spec fill-missing --json', { capture: true });
  // 插件升级只该碰到自己：工程资料、另一个插件及其开关都不动。
  const own = file => file === 'framework' || file === '.git' || file.startsWith('doc/extensions/acme-notes') || file === 'doc/extensions/manifest.yaml' || /acme-notes/.test(file);
  const switches = () => { const text = fs.readFileSync(path.join(app, 'doc/extensions/manifest.yaml'), 'utf8'); return text.slice(text.indexOf('ux-behavior-spec')).split(/\n(?=\S)/)[0]; };
  const before = [digest(app, own), switches(), delivered()];
  release('1.0.0', '\n同版本偷换内容。\n');
  assert.match(install(plugin, { expectFailure: true }), /同版本 1\.0\.0 的来源内容已变化/);
  release('1.0.1', '\n时间一律用 UTC。\n');
  install(plugin);
  assert(fs.readFileSync(path.join(app, 'doc/extensions/acme-notes/skills/acme-notes/SKILL.md'), 'utf8').endsWith('时间一律用 UTC。\n'));
  assert.deepEqual([digest(app, own), switches(), delivered()], before, '单独升级插件不得改动工程资料、其他插件、开关或 Framework');
}

export async function verifyDevkit({ zip, manifest, framework }) {
  const started = Date.now();
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-dk-')));
  const id = 'shop-web';
  try {
    const site = await createRepository(work, zip, manifest);
    const built = developAndBuild(site, id);
    const unpacked = await compareWithOfficial(work, site, id, built, framework);
    useInProject(work, site, id, built, unpacked);
    console.log(`\n[devkit:verify] PASS（${Math.round((Date.now() - started) / 1000)}s）：建仓、克隆、按平台测试、完整构建、安装、编译与单独升级插件${windows ? '，手册的命令原样执行' : '。本系统不能原样执行手册的 PowerShell 命令，未验证'}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const options = Object.fromEntries(args.flatMap((arg, index) => (index % 2 ? [] : [[arg.replace(/^--/, ''), path.resolve(args[index + 1] ?? '')]])));
  if (args.length !== 6 || !options.zip || !options.manifest || !options.framework) {
    console.error('用法：node scripts/verify-devkit.mjs --zip <framework-devkit.zip> --manifest <清单> --framework <同批 framework.zip>');
    process.exit(2);
  }
  verifyDevkit(options).catch(error => {
    console.error(`\n[devkit:verify] FAIL: ${error.stack}`);
    process.exitCode = 1;
  });
}
