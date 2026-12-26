// 受控短接线：真实入口函数、文件/zip身份和来源比较；耗时测试/工具命令在边界替身。
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import archiver from 'archiver';
import { buildCandidate, promoteCandidate } from '../candidate-release.mjs';
import {
  collectReleaseFiles, loadReleaseExcludes, sanitizePackageJson, sanitizeHarnessPackageJson, stageReleaseFile,
} from '../release-pack-rules.mjs';
import { runReleaseCommand, version } from './utils/release-wiring.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const roots = [];
afterEach(() => { while (roots.length) fs.rmSync(roots.pop(), { recursive: true, force: true }); });
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
function write(file, value) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); }
const json = (file, value) => write(file, `${JSON.stringify(value, null, 2)}\n`);
const reports = root => path.join(root, 'harness/reports/test-run');
const candidate = (root, name) => ({ zip: path.join(root, `dist/candidates/${name}-${version}-candidate.zip`), manifest: path.join(root, `dist/candidates/${name}-${version}-candidate.manifest.json`) });
const paths = root => ({ ...candidate(root, 'framework'), devkit: candidate(root, 'framework-devkit') });
/** 候选构建只认干净的 Git 来源。 */
function commit(root) {
  write(path.join(root, '.gitignore'), 'node_modules/\ndist/\nharness/reports/\n');
  for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=fixture', '-c', 'user.email=fixture@test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture']]) {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  }
}

// 小型独立输入集，真实读取临时源文件；不调用耗时业务runner。
function snapshot(root) {
  const files = {};
  for (const file of fs.readdirSync(root, { recursive: true }).map(String).map(file => file.replace(/\\/g, '/')).sort()) {
    if (/^(?:dist|node_modules|\.git)\/|^harness\/(?:node_modules|reports)\//.test(file)) continue;
    if (fs.statSync(path.join(root, file)).isFile()) files[file] = hash(fs.readFileSync(path.join(root, file)));
  }
  const head = '0'.repeat(40);
  return { head, files, id: hash(JSON.stringify({ head, files })) };
}

function writeRun(root, changes = {}) {
  const inputSnapshot = snapshot(root);
  const result = {
    ok: true, inputSnapshot, endingSnapshot: inputSnapshot,
    registered: 2, executed: 2, passed: 2, failed: 0, missed: 0, skipped: 0, timedOut: 0, infrastructureFailed: 0,
    ...changes,
  };
  json(path.join(reports(root), 'full.json'), result);
  return result;
}

function stage(root, output) {
  const included = collectReleaseFiles(root, loadReleaseExcludes()).included;
  for (const file of included) stageReleaseFile(path.join(root, file), path.join(output, file), file);
  json(path.join(output, 'package.json'), sanitizePackageJson(readJson(path.join(root, 'package.json'))));
  json(path.join(output, 'harness/package.json'), sanitizeHarnessPackageJson(readJson(path.join(root, 'harness/package.json'))));
  const manifest = { schema_version: '1.0', version: readJson(path.join(root, 'package.json')).version,
    source_commit: '0'.repeat(40), built_at: new Date().toISOString(),
    files: included.map(file => ({ path: file, sha256: hash(fs.readFileSync(path.join(output, file))) })) };
  json(path.join(output, 'RELEASE-MANIFEST.json'), manifest);
  const sha = hash(fs.readFileSync(path.join(output, 'RELEASE-MANIFEST.json')));
  write(path.join(output, 'RELEASE-MANIFEST.sha256'), `${sha}\n`);
  return { version: manifest.version, includedFiles: included, inZipManifest: { path: 'framework/RELEASE-MANIFEST.json', sha256: sha } };
}

async function fixture(options = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-candidate-gates-')); roots.push(temp);
  const root = path.join(temp, 'source');
  json(path.join(root, 'package.json'), { name: 'fixture', version, scripts: { test: 'npm --prefix harness test' } });
  json(path.join(root, 'harness/package.json'), { scripts: { test: 'full', 'check:global': 'global', typecheck: 'tsc' } });
  write(path.join(root, 'README.md'), 'release text\r\n');
  write(path.join(root, 'src/value.ts'), 'export const value = 1;\n');
  write(path.join(root, 'harness/node_modules/ts-node/dist/bin.js'), '');
  write(path.join(root, 'harness/node_modules/typescript/bin/tsc'), '');
  commit(root);
  const prepared = path.join(temp, 'prepared');
  const sidecar = stage(root, path.join(prepared, 'framework'));
  const zip = path.join(temp, 'prepared.zip');
  await new Promise((resolve, reject) => {
    const out = fs.createWriteStream(zip), archive = archiver('zip');
    out.on('close', resolve); archive.on('error', reject); archive.pipe(out); archive.directory(path.join(prepared, 'framework'), 'framework'); void archive.finalize();
  });
  sidecar.sha256 = hash(fs.readFileSync(zip));
  const calls = [];
  const runCommand = (cmd, args, cwd) => {
    calls.push({ cmd, args, cwd });
    const source = path.basename(cwd) === 'harness' ? path.dirname(cwd) : cwd;
    if (args.includes('-e')) return JSON.stringify(snapshot(source));
    if (args[1] === 'test') {
      if (options.onFull) options.onFull(source);
      else writeRun(source, options.fullResult);
      return;
    }
    if (args[0] === 'scripts/pack-release.mjs') {
      const out = args[args.indexOf('--out') + 1];
      if (args.includes('--stage-only')) { stage(source, path.join(out, 'release-staging/framework')); return; }
      fs.mkdirSync(out, { recursive: true }); fs.copyFileSync(zip, path.join(out, `framework-${version}.zip`));
      json(path.join(out, `framework-${version}.manifest.json`), { ...sidecar, ...options.packManifest });
      options.afterPack?.(source); return;
    }
    if (args[0] === 'scripts/verify-release-pack.mjs') {
      assert.equal(hash(fs.readFileSync(args[args.indexOf('--zip') + 1])), sidecar.sha256);
      if (options.verifyFail) throw new Error('controlled verify failure'); return;
    }
    if (args[0] === 'scripts/smoke-consumer-lifecycle.mjs') {
      assert.equal(hash(fs.readFileSync(args[args.indexOf('--zip') + 1])), sidecar.sha256);
      if (options.smokeFail) throw new Error('controlled smoke failure');
      options.afterSmoke?.(args[args.indexOf('--zip') + 1]); return;
    }
    if (args[0] === 'scripts/pack-devkit.mjs') {
      const out = args[args.indexOf('--out') + 1];
      write(path.join(out, `framework-devkit-${version}.zip`), 'devkit-zip');
      json(path.join(out, `framework-devkit-${version}.manifest.json`), { version, sha256: hash('devkit-zip'), inZipManifest: { sha256: hash('devkit-manifest') } });
      return;
    }
    if (args[0] === 'scripts/verify-devkit.mjs') {
      const value = option => fs.readFileSync(args[args.indexOf(option) + 1]);
      assert.equal(hash(value('--zip')), JSON.parse(value('--manifest')).sha256);
      assert.equal(hash(value('--framework')), sidecar.sha256);
      if (options.devkitFail) throw new Error('controlled devkit failure');
      options.afterDevkit?.(args[args.indexOf('--zip') + 1]); return;
    }
    if (args[0] === 'scripts/check-plan-version.mjs') {
      options.onPlan?.(source); if (options.planFail) throw new Error('controlled pending plan'); return;
    }
    throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`);
  };
  const golden = path.join(temp, 'golden.json');
  const contract = path.join(temp, 'consumer-contract.json');
  json(contract, { observations: [{ id: 'sample-observation', source_ref: 'doc/request.md',
    facts: [{ kind: 'visible_text', text: 'Example page', present: true }] }] });
  json(golden, { schema_version: '2.0', verdict: 'PASS', feature: 'sample', run_id: 'sample-run',
    candidate_sha256: hash('product'), contract_sha256: hash(fs.readFileSync(contract)),
    installed_manifest_sha256: sidecar.inZipManifest.sha256, expected_manifest_sha256: sidecar.inZipManifest.sha256,
    items: [{ id: 'candidate_binding', verdict: 'PASS' }, { id: 'run_binding', verdict: 'PASS' }, { id: 'sample-observation', verdict: 'PASS' }] });
  return { root, temp, calls, runCommand, golden, contract, sidecar, options,
    build: () => buildCandidate({ root, runCommand }),
    promote: (extra = []) => promoteCandidate(['--evaluator-report', golden, '--golden-contract', contract, ...extra], { root, runCommand }) };
}
/** 执行官方 package.json 中的真实发布命令。 */
const officialCommand = (name, options) => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-release-full-wiring-')); roots.push(temp);
  return runReleaseCommand(temp, readJson(path.join(repo, 'package.json')).scripts[name], {
    copy: ['release-all.mjs', 'release-build.mjs', 'release-pack-rules.mjs', 'release-excludes.json'],
    stubs: { plan: 'check-plan-version.mjs', verify: 'verify-release-pack.mjs', smoke: 'smoke-consumer-lifecycle.mjs',
      'devkit-pack': ['pack-devkit.mjs', 'framework-devkit'], 'devkit-verify': 'verify-devkit.mjs' }, ...options });
};
const fullCalls = f => f.calls.filter(call => call.args[1] === 'test');
const planCalls = f => f.calls.filter(call => call.args[0] === 'scripts/check-plan-version.mjs');

test('晋升要求正式外置契约，并拒绝以较弱契约替代必需观察', async () => {
  const f = await fixture();
  await f.build();
  const weaker = path.join(f.temp, 'weaker-contract.json');
  json(weaker, { observations: [{ id: 'sample-observation', facts: [{ kind: 'visible_text', text: 'Other page', present: true }] }] });
  const acceptedReport = readJson(f.golden);
  json(f.golden, { ...acceptedReport, contract_sha256: hash(fs.readFileSync(weaker)) });
  await assert.rejects(f.promote, /场外契约摘要不匹配/);
  await assert.rejects(() => promoteCandidate(['--evaluator-report', f.golden], { root: f.root, runCommand: f.runCommand }), /需要 --golden-contract/);
  json(f.golden, { ...acceptedReport, items: acceptedReport.items.slice(0, 2) });
  await assert.rejects(f.promote, /缺少本版评估器/);
  assert.equal(planCalls(f).length, 0);
});

test('来源快照子进程 stderr 可见且 stdout 仍为可读 JSON', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'am-candidate-capture-')); roots.push(temp);
  const root = path.join(temp, 'source'), npm = path.join(temp, 'npm.cjs');
  json(path.join(root, 'package.json'), { version });
  const full = writeRun(root);
  write(npm, `require('fs').writeFileSync(${JSON.stringify(path.join(reports(root), 'full.json'))}, ${JSON.stringify(JSON.stringify(full))});`);
  commit(root);
  write(path.join(root, 'harness/node_modules/typescript/bin/tsc'), '');
  write(path.join(root, 'harness/node_modules/ts-node/dist/bin.js'),
    'process.stderr.write("SOURCE_CAPTURE_STDERR\\\\n");process.stdout.write(JSON.stringify({id:"private-capture-id",head:"0",files:{}}));');
  const driver = path.join(temp, 'driver.mjs');
  const entry = new URL('../candidate-release.mjs', import.meta.url).href;
  write(driver, `import { buildCandidate } from ${JSON.stringify(entry)};try { buildCandidate({root:${JSON.stringify(root)}}); } catch(error) { console.error('EXPECTED_CAPTURE_STOP:'+error.message);process.exitCode=1; }`);
  const result = spawnSync(process.execPath, [driver], { encoding: 'utf8', env: { ...process.env, npm_execpath: npm } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SOURCE_CAPTURE_STDERR/);
  assert.match(result.stderr, /EXPECTED_CAPTURE_STOP:.*输入改变/);
  assert.ok(!result.stdout.includes('private-capture-id'));
});

test('候选构建执行一次根全量并记录同一 zip，晋升只消费既有证明', async () => {
  const f = await fixture();
  f.build();
  assert.equal(fullCalls(f).length, 1);
  assert.deepEqual(fullCalls(f)[0].args.slice(1), ['test']);
  assert.equal(fullCalls(f)[0].cwd, f.root);
  const { candidate: built } = readJson(paths(f.root).manifest);
  assert.equal(built.complete, true);
  assert.equal(built.full_test.snapshot_id, snapshot(f.root).id);
  assert.equal(built.full_test.ending_snapshot_id, built.full_test.snapshot_id);
  assert.equal(built.full_test.zip_sha256, f.sidecar.sha256);
  assert.deepEqual(built.skipped_gates, ['check-plan-version --release']);
  assert.equal(built.devkit.zip_sha256, hash(fs.readFileSync(paths(f.root).devkit.zip)));
  assert.equal(f.calls.filter(call => call.args[0] === 'scripts/verify-release-pack.mjs').length, 1);
  assert.equal(f.calls.filter(call => call.args[0] === 'scripts/smoke-consumer-lifecycle.mjs').length, 1);

  fs.rmSync(path.join(reports(f.root), 'full.json'));
  await f.promote();
  assert.equal(fullCalls(f).length, 1);
  assert.equal(planCalls(f).length, 1);
  assert.equal(hash(fs.readFileSync(path.join(f.root, `dist/framework-${version}.zip`))), f.sidecar.sha256);
  assert.equal(fs.readFileSync(path.join(f.root, `dist/framework-devkit-${version}.zip`), 'utf8'), 'devkit-zip');
  assert.equal(readJson(path.join(f.root, `dist/framework-devkit-${version}.manifest.json`)).zipPath, `dist/framework-devkit-${version}.zip`);
  assert.deepEqual(fs.readdirSync(path.join(f.root, 'dist/candidates')), []);
  assert.equal(f.calls.filter(call => call.args[0] === 'scripts/pack-devkit.mjs').length, 1);
  assert.equal(f.calls.filter(call => call.args[0] === 'scripts/pack-release.mjs' && !call.args.includes('--stage-only')).length, 1);
});

test('晋升中途 DevKit 的 ZIP 被占用：上一套正式件和两份候选都在，解除占用后用原候选直接重试', async t => {
  const f = await fixture();
  f.build();
  const dist = path.join(f.root, 'dist');
  const contents = dir => Object.fromEntries(fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => [entry.name, hash(fs.readFileSync(path.join(dir, entry.name)))]));
  for (const name of ['framework', 'framework-devkit']) for (const type of ['zip', 'manifest.json']) write(path.join(dist, `${name}-${version}.${type}`), `previous ${name}.${type}`);
  const [released, candidates] = [contents(dist), contents(path.join(dist, 'candidates'))];
  assert.deepEqual([Object.keys(released).length, Object.keys(candidates).length], [4, 4]);

  const rename = fs.renameSync;
  const locked = path.join(dist, `framework-devkit-${version}.zip`);
  const mocked = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === locked && !path.basename(from).startsWith('previous-')) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    return rename(from, to);
  });
  await assert.rejects(f.promote, /EBUSY/);
  assert.deepEqual([contents(dist), contents(path.join(dist, 'candidates'))], [released, candidates]);
  assert.deepEqual(fs.readdirSync(dist).filter(name => name.startsWith('.')), []);

  mocked.mock.restore();
  await f.promote();
  assert.equal(hash(fs.readFileSync(path.join(dist, `framework-${version}.zip`))), f.sidecar.sha256);
  assert.equal(fs.readFileSync(locked, 'utf8'), 'devkit-zip');
  assert.deepEqual(fs.readdirSync(path.join(dist, 'candidates')), []);
  assert.equal(fullCalls(f).length, 1, '重试不重跑全量');
});

for (const [name, options, message] of [
  ['全量失败', { fullResult: { ok: false } }, /根全量证明无效/],
  ['有漏跑', { fullResult: { missed: 1 } }, /根全量证明无效/],
  ['用例均已通过但套件收尾失败', { fullResult: { infrastructureFailed: 1 } }, /根全量证明无效/],
  ['输入起止不一致', { fullResult: { endingSnapshot: { id: 'different' } } }, /根全量证明无效/],
  ['全量退出后的输入漂移', { onFull: root => { writeRun(root); write(path.join(root, 'src/value.ts'), 'changed'); } }, /输入改变/],
  ['打包期间新增文件', { packManifest: { includedFiles: ['src/extra.ts'] }, afterPack: root => write(path.join(root, 'src/extra.ts'), 'added') }, /未被受测 InputSnapshot 覆盖/],
  ['打包期间其他测试输入漂移', { afterPack: root => write(path.join(root, 'scripts/new.unit.mjs'), 'changed') }, /输入改变/],
  ['校验失败', { verifyFail: true }, /controlled verify failure/],
  ['冒烟失败', { smokeFail: true }, /controlled smoke failure/],
  ['DevKit 独立验证失败', { devkitFail: true }, /controlled devkit failure/],
  ['DevKit 验证期间 zip 漂移', { afterDevkit: zip => fs.appendFileSync(zip, 'changed') }, /zip 字节身份失配/],
  ['冒烟期间 zip 漂移', { afterSmoke: zip => fs.appendFileSync(zip, 'changed') }, /zip 字节身份失配/],
]) {
  test(`候选构建拒绝${name}`, async () => {
    const f = await fixture(options);
    assert.throws(f.build, message);
    assert.ok(!fs.existsSync(paths(f.root).manifest) || readJson(paths(f.root).manifest).candidate.complete === false);
    assert.equal(fullCalls(f).length, 1);
  });
}

test('候选构建拒绝未提交的来源，一步都不跑', async () => {
  const f = await fixture();
  write(path.join(f.root, 'src/value.ts'), 'export const value = 2;\n');
  assert.throws(f.build, /工作区不干净[\s\S]*src\/value\.ts/);
  assert.deepEqual(f.calls, []);
});

test('候选构建要求本次根全量报告，旧报告或筛选结果不能补证', async () => {
  const f = await fixture({ onFull: root => json(path.join(reports(root), 'filtered.json'), { ok: true }) });
  writeRun(f.root);
  assert.throws(f.build, /缺少本次根全量报告/);
  assert.equal(fullCalls(f).length, 1);
  assert.equal(f.calls.some(call => call.args[0] === 'scripts/pack-release.mjs'), false);
});

for (const [name, edit] of [
  ['旧候选', candidate => { candidate.daily_test = candidate.full_test; delete candidate.full_test; }],
  ['另一快照', candidate => { candidate.full_test.ending_snapshot_id = '0'.repeat(64); }],
  ['另一 zip', candidate => { candidate.full_test.zip_sha256 = '0'.repeat(64); }],
  ['另一包内 manifest', candidate => { candidate.full_test.in_zip_manifest_sha256 = '0'.repeat(64); }],
  ['不同源码身份', candidate => { candidate.full_test.source_commit = '1'.repeat(40); }],
]) {
  test(`晋升拒绝${name}并保留原候选`, async () => {
    const f = await fixture();
    f.build();
    const file = paths(f.root).manifest, manifest = readJson(file);
    edit(manifest.candidate);
    json(file, manifest);
    await assert.rejects(f.promote, /需重新构建/);
    assert.equal(fullCalls(f).length, 1);
    assert.equal(planCalls(f).length, 0);
    assert.equal(readJson(file).candidate.status, 'built');
  });
}

test('仅发布 plan 未过时 eligible，更新 plan 后复用原构建的全量证明', async () => {
  const f = await fixture({ planFail: true });
  f.build();
  const file = paths(f.root).manifest, tested = readJson(file).candidate.full_test.snapshot_id;
  await assert.rejects(f.promote, /eligible/);
  assert.equal(readJson(file).candidate.status, 'eligible');
  write(path.join(f.root, '.cursor/plan.md'), 'completed\n');
  f.options.planFail = false;
  await f.promote();
  const promoted = readJson(path.join(f.root, `dist/framework-${version}.manifest.json`));
  assert.equal(promoted.candidate.full_test.snapshot_id, tested);
  assert.notEqual(promoted.candidate.full_test.snapshot_id, snapshot(f.root).id);
  assert.equal(fullCalls(f).length, 1);
});

for (const [name, change] of [
  ['内容变化', root => write(path.join(root, 'src/value.ts'), 'export const value = 2;\n')],
  ['增加文件', root => write(path.join(root, 'src/extra.ts'), 'extra\n')],
  ['减少文件', root => fs.rmSync(path.join(root, 'src/value.ts'))],
  ['版本失配', root => { const file = paths(root).manifest, manifest = readJson(file); manifest.version = '9.9.10'; json(file, manifest); }],
]) {
  test(`晋升前拒绝来源发布集合${name}`, async () => {
    const f = await fixture();
    f.build();
    change(f.root);
    await assert.rejects(f.promote, /发布集合与 candidate 不一致/);
    assert.equal(fullCalls(f).length, 1);
    assert.equal(planCalls(f).length, 0);
    assert.ok(fs.existsSync(paths(f.root).zip));
  });
}

test('检查 plan 期间 zip 失配不会标记 eligible', async () => {
  const f = await fixture({ planFail: true, onPlan: root => fs.appendFileSync(paths(root).zip, 'changed') });
  f.build();
  await assert.rejects(f.promote, /zip 字节身份失配/);
  assert.equal(readJson(paths(f.root).manifest).candidate.status, 'built');
});

test('主干已进入新版本时，保留旧来源可继续核查原候选', async () => {
  const f = await fixture();
  f.build();
  const retained = path.join(f.temp, 'retained');
  fs.cpSync(f.root, retained, { recursive: true });
  const pkg = readJson(path.join(f.root, 'package.json'));
  pkg.version = '9.9.10';
  json(path.join(f.root, 'package.json'), pkg);
  await f.promote(['--source-root', retained]);
  assert.equal(fullCalls(f).length, 1);
  assert.equal(planCalls(f)[0].cwd, fs.realpathSync(retained));
  assert.equal(readJson(path.join(f.root, 'package.json')).version, '9.9.10');
});

for (const [name, change, message] of [
  ['golden', f => json(f.golden, { verdict: 'PASS', installed_manifest_sha256: 'other' }), /不匹配/],
  ['smoke', f => { const file = paths(f.root).manifest, manifest = readJson(file); manifest.candidate.complete = false; json(file, manifest); }, /complete !== true/],
  ['zip', f => fs.appendFileSync(paths(f.root).zip, 'changed'), /字节身份失配/],
  ['DevKit 缺失', f => fs.rmSync(paths(f.root).devkit.zip), /缺少与这份 Framework 同次构建并验证过的 DevKit/],
  ...[['ZIP 摘要', { sha256: hash('other') }], ['包内身份', { inZipManifest: { sha256: hash('other') } }], ['版本', { version: '0.0.0' }]].map(([field, change]) =>
    [`DevKit 清单的${field}与候选绑定的不符`, f => { const file = paths(f.root).devkit.manifest; json(file, { ...readJson(file), ...change }); }, /缺少与这份 Framework 同次构建并验证过的 DevKit/]),
  ['DevKit 换成另一份', f => {
    fs.appendFileSync(paths(f.root).devkit.zip, 'changed');
    const file = paths(f.root).devkit.manifest;
    json(file, { ...readJson(file), sha256: hash(fs.readFileSync(paths(f.root).devkit.zip)) });
  }, /缺少与这份 Framework 同次构建并验证过的 DevKit/],
]) {
  test(`晋升拒绝 ${name} 失败`, async () => {
    const f = await fixture();
    f.build();
    change(f);
    await assert.rejects(f.promote, message);
    assert.equal(fullCalls(f).length, 1);
    assert.equal(planCalls(f).length, 0);
    assert.deepEqual(fs.readdirSync(path.join(f.root, 'dist')), ['candidates'], '拒绝时两件都不得移动');
  });
}

test('候选命令拒绝本地测试筛选参数', () => {
  for (const operation of ['build', 'promote']) {
    const result = spawnSync(process.execPath, [path.join(repo, 'scripts/candidate-release.mjs'), operation, '--filter', 'subset'], { encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /不接受参数|不支持的晋升参数/);
  }
});

test('官方发布入口在开跑前和落盘前各核一次 plan 门禁，中间是根全量、同一 zip 校验冒烟和 DevKit 独立验证', () => {
  const run = officialCommand('release:all');
  assert.equal(run.status, 0, run.output);
  assert.deepEqual(run.steps, ['plan', 'full', 'pack', 'verify', 'smoke', 'devkit-pack', 'devkit-verify', 'plan']);
  assert.deepEqual(run.calls[0].args, ['--release']);
  assert.equal(run.calls[1].cwd, fs.realpathSync(run.root));
  assert.deepEqual(run.calls[1].args, ['test']);
  assert.deepEqual(fs.readdirSync(path.join(run.root, 'dist')).sort(), ['framework', 'framework-devkit'].flatMap(name => [`${name}-${version}.manifest.json`, `${name}-${version}.zip`]).sort());
  // 任一件没通过，两件都不落 dist/。
  const failed = officialCommand('release:all', { fail: 'devkit-verify' });
  assert.notEqual(failed.status, 0);
  assert.deepEqual(fs.readdirSync(path.join(failed.root, 'dist')), []);
});

test('plan 门禁未过时官方 release:all 与 release:verify 都不进入后续步骤', () => {
  for (const name of ['release:all', 'release:verify']) {
    const run = officialCommand(name, { fail: 'plan' });
    assert.notEqual(run.status, 0, name);
    assert.deepEqual(run.steps, ['plan'], name);
    assert.ok(!fs.existsSync(path.join(run.root, 'dist')), name);
  }
  assert.deepEqual(officialCommand('release:verify').steps, ['plan', 'verify']);
});
