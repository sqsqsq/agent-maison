// 公共构建入口与发布件净化。官方仓与下游开发树都运行，不得依赖官方计划、OpenSpec 或晋升工具。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { replaceInDist } from '../release-build.mjs';
import { sanitizePackageJson, sanitizeHarnessPackageJson } from '../release-pack-rules.mjs';
import { runReleaseCommand, version } from './utils/release-wiring.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const roots = [];
afterEach(() => { while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true }); });
const sha256 = text => createHash('sha256').update(text).digest('hex');

const COPY = ['release-build.mjs', 'release-pack-rules.mjs', 'release-excludes.json'];
const STUBS = { verify: 'verify-release-pack.mjs', smoke: 'smoke-consumer-lifecycle.mjs' };
const release = options => {
  const gitRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'am-release-build-')); roots.push(gitRoot);
  return runReleaseCommand(gitRoot, 'node scripts/release-build.mjs', { tree: 'devkit', copy: COPY, stubs: STUBS, ...options });
};

test('公共发布入口在普通 Git 仓的开发树子目录内执行根全量，同一 zip 校验和冒烟后落 dist', () => {
  // 仓内其他目录的未提交文件不进包，不得挡住构建；开发树里也没有任何官方专用工具。
  const run = release({ untracked: ['extensions/draft/plugin.yaml'] });
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.steps, ['full', 'pack', 'verify', 'smoke']);
  assert.equal(run.calls[0].cwd, fs.realpathSync(run.root));
  assert.deepEqual(run.calls[0].args, ['test']);
  const zipOf = call => call.args[call.args.indexOf('--zip') + 1];
  assert.equal(zipOf(run.calls[2]), zipOf(run.calls[3]));
  assert.equal(fs.readFileSync(path.join(run.root, `dist/framework-${version}.zip`), 'utf8'), 'fixture-zip');
  assert.equal(JSON.parse(fs.readFileSync(path.join(run.root, `dist/framework-${version}.manifest.json`), 'utf8')).zipPath, `dist/framework-${version}.zip`);
});

test('公共发布入口在脏开发树、全量、校验或冒烟失败时非零退出且不落产物', () => {
  const dirty = release({ untracked: ['devkit/skills/new.md'] });
  assert.equal(dirty.status, 1);
  assert.match(dirty.output, /skills\/new\.md/);
  assert.deepEqual(dirty.steps, []);
  for (const [fail, steps] of [['full', ['full']], ['verify', ['full', 'pack', 'verify']], ['smoke', ['full', 'pack', 'verify', 'smoke']]]) {
    const run = release({ fail });
    assert.equal(run.status, 1, fail);
    assert.deepEqual(run.steps, steps);
    const dist = path.join(run.root, 'dist');
    assert.deepEqual(fs.existsSync(dist) ? fs.readdirSync(dist) : [], [], fail);
  }
});

test('两件产物换进 dist 时任何一步失败，原来的一套和新来源都原样保留，解除占用后可直接重试', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'am-replace-dist-')); roots.push(root);
  const contents = dir => Object.fromEntries(fs.readdirSync(dir).sort().map(file => [file, fs.readFileSync(path.join(dir, file), 'utf8')]));
  const names = ['framework-3.1.0', 'framework-devkit-3.1.0'];
  const files = names.flatMap(name => [`${name}.zip`, `${name}.manifest.json`]);
  const [source, dist, first] = ['source', 'dist', 'first'].map(name => { fs.mkdirSync(path.join(root, name)); return path.join(root, name); });
  for (const file of files) fs.writeFileSync(path.join(dist, file), `old ${file}`);
  const artifacts = names.map(name => { fs.writeFileSync(path.join(source, `${name}.zip`), `new ${name}`); return { name, zip: path.join(source, `${name}.zip`), manifest: { sha256: sha256(`new ${name}`) } }; });
  const [oldSet, sources] = [contents(dist), contents(source)];

  // Windows 上文件被占用时改名报 EBUSY。按“改名到哪、改的是哪个”逐点注入。
  const rename = fs.renameSync;
  let busy = () => false;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (busy(from, to)) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return rename(from, to);
  });
  for (const file of files) {
    const [incoming, outgoing] = [(from, to) => from !== path.join(dist, file) && to === path.join(dist, file) && !path.basename(from).startsWith('previous-'), from => from === path.join(dist, file)];
    for (busy of [incoming, outgoing]) {
      assert.throws(() => replaceInDist(dist, artifacts), /EBUSY/, file);
      assert.deepEqual([contents(dist), contents(source)], [oldSet, sources], file);
    }
    // 第一次发布没有原件可放回，失败后不留半套。
    busy = (from, to) => to === path.join(first, file);
    assert.throws(() => replaceInDist(first, artifacts), /EBUSY/, file);
    assert.deepEqual(contents(first), {}, file);
  }

  busy = () => false;
  assert.throws(() => replaceInDist(dist, [artifacts[0], { ...artifacts[1], manifest: { sha256: sha256('other') } }]), /framework-devkit-3\.1\.0\.zip 与它的清单不一致/);
  assert.deepEqual(contents(dist), oldSet);
  replaceInDist(dist, artifacts);
  assert.deepEqual(Object.keys(contents(dist)), [...files].sort());
  for (const { name, manifest } of artifacts) {
    assert.equal(fs.readFileSync(path.join(dist, `${name}.zip`), 'utf8'), `new ${name}`);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dist, `${name}.manifest.json`), 'utf8')), { ...manifest, zipPath: `dist/${name}.zip` });
  }
  assert.deepEqual(contents(source), sources);

  // 连放回都被占用：说清原件在哪，不清理。
  busy = (from, to) => /framework-devkit-3\.1\.0\.zip$/.test(to) || path.basename(from) === 'previous-framework-3.1.0.zip';
  let message;
  assert.throws(() => replaceInDist(dist, artifacts), error => { message = error.message; return true; });
  const kept = fs.readdirSync(dist).find(file => file.startsWith('.replacing-'));
  assert.ok(message.includes('framework-3.1.0.zip 没能放回') && message.includes(path.join(dist, kept)), message);
  assert.equal(fs.readFileSync(path.join(dist, kept, 'previous-framework-3.1.0.zip'), 'utf8'), 'new framework-3.1.0');
});

test('下游漏提交官方文件时，首次构建就指出来；改过或删掉官方文件只提示', () => {
  const manifest = paths => ({ 'devkit/DEVKIT-MANIFEST.json': JSON.stringify({ files: ['README.md', ...paths].map(file => ({ path: file, sha256: sha256('fixture\n') })) }) });
  // 测试数据不进包，前面的检查管不到；calls.jsonl 又被忽略规则挡住，git status 不报告。
  const forgotten = release({ tracked: manifest(['harness/tests/calls.jsonl']), untracked: ['devkit/harness/tests/calls.jsonl'] });
  assert.equal(forgotten.status, 1);
  assert.match(forgotten.output, /没有提交[\s\S]*git add -f[\s\S]*tests\/calls\.jsonl/);
  assert.deepEqual(forgotten.steps, []);
  const changed = release({ tracked: { ...manifest(['docs/removed.md', 'docs/edited.md']), 'devkit/docs/edited.md': 'edited\n' } });
  assert.equal(changed.status, 0, changed.output);
  assert.match(changed.output, /有 2 个官方文件被改过或删掉了.*docs\/removed\.md、docs\/edited\.md/);
  const pristine = release({ tracked: manifest([]) });
  assert.equal(pristine.status, 0, pristine.output);
  assert.doesNotMatch(pristine.output, /官方文件/);
});

test('sanitize移除所有开发测试与候选脚本，消费者harness npm test仍check:global', () => {
  const scripts = { test: 'full', 'test:development': 'unit', 'candidate:build': 'candidate', 'release:all': 'release', 'check:global': 'global' };
  const root = sanitizePackageJson({ scripts }); const harness = sanitizeHarnessPackageJson({ scripts });
  assert.ok(!Object.keys(root.scripts).some(key => /^(?:test:|candidate:|release:)/.test(key)));
  assert.ok(!Object.keys(harness.scripts).some(key => key.startsWith('test:'))); assert.equal(harness.scripts.test, 'npm run check:global');
});

test('发布件保留实际编译、具名检查和 Goal，不发布退役阶段命令', () => {
  const { scripts } = sanitizeHarnessPackageJson(JSON.parse(fs.readFileSync(path.join(repo, 'harness/package.json'), 'utf8')));
  for (const name of ['compile', 'check:review', 'check:ut', 'check:testing', 'goal']) assert.ok(scripts[name], name);
  for (const name of ['check:prd', 'check:design', 'check:spec', 'check:plan', 'check:coding']) assert.ok(!Object.hasOwn(scripts, name), name);
});
