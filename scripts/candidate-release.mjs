#!/usr/bin/env node
// 候选构建先通过根全量，再打包并用同一 zip 校验及冒烟，然后从同一来源打 DevKit 并独立验证。
// 晋升只核查原构建证据、两份原 zip、consumer golden 和当前版本的发布 plan 门禁，两件一起晋升。
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import extractZip from 'extract-zip';
import { buildDevkit } from './release-all.mjs';
import { assertBuildDependencies, assertCleanWorktree, buildSteps, readVersion, replaceInDist, REPO_ROOT, stepRunner } from './release-build.mjs';
import { assertInZipManifest } from './verify-release-pack.mjs';

const run = stepRunner('candidate');

/** @param {string} abs */
function sha256File(abs) {
  return crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
}

function candidatesDir(root = REPO_ROOT) {
  return path.join(root, 'dist', 'candidates');
}

function candidatePaths(version, root = REPO_ROOT) {
  const at = name => ({
    zip: path.join(candidatesDir(root), `${name}-${version}-candidate.zip`),
    manifest: path.join(candidatesDir(root), `${name}-${version}-candidate.manifest.json`),
  });
  return { ...at('framework'), devkit: at('framework-devkit') };
}

const fullReportPath = root => path.join(root, 'harness', 'reports', 'test-run', 'full.json');
const isSha256 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function readInputSnapshot(root, runCommand) {
  const harness = path.join(root, 'harness');
  const loader = path.join(harness, 'node_modules', 'ts-node', 'dist', 'bin.js');
  const code = "process.stdout.write(JSON.stringify(require('./tests/utils/test-input-snapshot').snapshotTestInputs()))";
  return JSON.parse(runCommand(process.execPath, [loader, '--transpile-only', '-e', code], harness, { capture: true }));
}

function hasPassingCounts(run) {
  return run?.ok === true && Number.isSafeInteger(run.registered) && run.registered > 0
    && run.executed === run.registered && run.passed === run.registered
    && [run.failed, run.missed, run.skipped, run.timedOut, run.infrastructureFailed].every(count => count === 0);
}

function readPassingRun(file) {
  let result;
  try { result = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error(`候选构建缺少本次根全量报告（${file}）`); }
  if (!hasPassingCounts(result) || !isSha256(result.inputSnapshot?.id)
    || result.endingSnapshot?.id !== result.inputSnapshot.id
    || !result.inputSnapshot.files || !result.endingSnapshot.files) {
    throw new Error(`根全量证明无效：需要本次完整通过且开始、结束输入一致的报告（${file}）`);
  }
  return result;
}

function assertSnapshotUnchanged(root, snapshot, phase, runCommand) {
  if (readInputSnapshot(root, runCommand).id !== snapshot.id) {
    throw new Error(`候选${phase}期间测试输入改变，需重新构建`);
  }
}

function assertReleaseInputs(snapshot, root, files) {
  const missing = files.filter(file => snapshot.files[file] !== sha256File(path.join(root, file)));
  if (missing.length) throw new Error(`发布源文件未被受测 InputSnapshot 覆盖：${missing.slice(0, 5).join(', ')}`);
}

function assertZipUnchanged(file, zipSha) {
  if (sha256File(file) !== zipSha) throw new Error('候选 zip 字节身份失配，需重新构建');
}

async function assertMatchingReleaseSource(root, cand, manifest, runCommand) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-candidate-source-'));
  try {
    const extracted = path.join(tmp, 'candidate');
    await extractZip(cand.zip, { dir: extracted });
    const framework = path.join(extracted, 'framework');
    assertInZipManifest(framework, cand.manifest);
    const packaged = JSON.parse(fs.readFileSync(path.join(framework, 'RELEASE-MANIFEST.json'), 'utf8'));
    // stage-only 复用 pack 的发布集合、sanitize 和 LF 规则；不重新生成 candidate zip。
    const staged = path.join(tmp, 'source');
    runCommand(process.execPath, ['scripts/pack-release.mjs', '--stage-only', '--out', staged], root);
    const source = JSON.parse(fs.readFileSync(path.join(staged, 'release-staging', 'framework', 'RELEASE-MANIFEST.json'), 'utf8'));
    const files = value => JSON.stringify(value.files.map(entry => [entry.path, entry.sha256]).sort((a, b) => a[0].localeCompare(b[0])));
    if (packaged.version !== manifest.version || source.version !== packaged.version || files(source) !== files(packaged)) {
      throw new Error('受测来源的实际发布集合与 candidate 不一致（含 sanitize/LF）；同 HEAD 不能替代内容一致，需回到候选构建');
    }
    if (manifest.candidate.full_test.source_commit !== packaged.source_commit) {
      throw new Error('候选构建的全量证明与包内源码身份不匹配，需重新构建');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// build
// ---------------------------------------------------------------------------

export function buildCandidate({ root = REPO_ROOT, runCommand = run } = {}) {
  assertBuildDependencies(root);
  // 两件要同源：Framework 取工作区字节，DevKit 取已提交内容，只有干净树才是同一份。
  assertCleanWorktree(root);
  const steps = buildSteps(root, runCommand);
  const version = readVersion(root);
  const stagingDir = path.join(candidatesDir(root), '.staging');
  const zipName = `framework-${version}.zip`;
  const stagedZip = path.join(stagingDir, zipName);
  const stagedManifest = path.join(stagingDir, `framework-${version}.manifest.json`);
  const finalPaths = candidatePaths(version, root);

  console.log(`[candidate] build version=${version}（根全量、打包和同 zip 校验及冒烟、DevKit 独立验证）`);

  const reportPath = fullReportPath(root);
  fs.rmSync(reportPath, { force: true });
  steps.test();
  const result = readPassingRun(reportPath);
  const testedSnapshot = result.inputSnapshot;
  assertSnapshotUnchanged(root, testedSnapshot, '全量结束至打包', runCommand);
  if (readVersion(root) !== version) throw new Error('测试期间候选版本改变，需重新构建');

  // 2–4. pack → verify → 持久化 candidate（staging 生命周期 try/finally 兜住）；发布 plan 门禁留给 promote
  fs.rmSync(stagingDir, { recursive: true, force: true });
  try {
    steps.pack(stagingDir);
    const manifest = JSON.parse(fs.readFileSync(stagedManifest, 'utf8'));
    assertReleaseInputs(testedSnapshot, root, manifest.includedFiles);
    const zipSha = manifest.sha256;
    assertZipUnchanged(stagedZip, zipSha);

    steps.verify(stagedZip, stagedManifest);
    assertZipUnchanged(stagedZip, zipSha);
    assertSnapshotUnchanged(root, testedSnapshot, '打包与校验', runCommand);
    // 持久化：同一字节 zip 改名落 candidates/（rename 不改字节；sha 落 manifest 供 promote 验身份）
    fs.mkdirSync(candidatesDir(root), { recursive: true });
    for (const p of [finalPaths, finalPaths.devkit].flatMap(({ zip, manifest: file }) => [zip, file])) fs.rmSync(p, { force: true });
    fs.renameSync(stagedZip, finalPaths.zip);
    manifest.zipPath = `dist/candidates/framework-${version}-candidate.zip`;
    manifest.candidate = {
      status: 'built',
      complete: false,
      built_at: new Date().toISOString(),
      zip_sha256: zipSha,
      full_test: {
        ok: result.ok,
        registered: result.registered,
        executed: result.executed,
        passed: result.passed,
        failed: result.failed,
        missed: result.missed,
        skipped: result.skipped,
        timedOut: result.timedOut,
        infrastructureFailed: result.infrastructureFailed,
        snapshot_id: testedSnapshot.id,
        ending_snapshot_id: result.endingSnapshot.id,
        source_root: root,
        source_commit: testedSnapshot.head,
        zip_sha256: zipSha,
        in_zip_manifest_sha256: manifest.inZipManifest.sha256,
      },
      skipped_gates: ['check-plan-version --release'],
      note: '请保留候选来源及版本窗口直至发布；晋升核查构建全量、包身份、consumer golden 与发布 plan 门禁。',
    };
    fs.writeFileSync(finalPaths.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // T4 收口：candidate 必须先用**刚刚产出的同一字节 zip**跑完整 consumer
    // lifecycle；repack 快速模式不能替代这条证据。smoke 失败时保留 complete=false
    // 的 candidate，promote 永远不能把它当作可发布产物。
    console.log('\n[candidate] consumer lifecycle smoke（同一字节 zip）...');
    steps.smoke(finalPaths.zip);
    assertZipUnchanged(finalPaths.zip, zipSha);
    assertSnapshotUnchanged(root, testedSnapshot, '冒烟', runCommand);
    manifest.candidate.smoke_checked_at = new Date().toISOString();

    console.log('\n[candidate] DevKit 打包与独立验证（同一来源）...');
    const devkitName = buildDevkit({ root, run: runCommand, outDir: stagingDir, framework: finalPaths.zip });
    const devkit = JSON.parse(fs.readFileSync(path.join(stagingDir, `${devkitName}.manifest.json`), 'utf8'));
    assertZipUnchanged(path.join(stagingDir, `${devkitName}.zip`), devkit.sha256);
    assertZipUnchanged(finalPaths.zip, zipSha);
    assertSnapshotUnchanged(root, testedSnapshot, 'DevKit 验证', runCommand);
    fs.renameSync(path.join(stagingDir, `${devkitName}.zip`), finalPaths.devkit.zip);
    devkit.zipPath = `dist/candidates/${devkitName}-candidate.zip`;
    fs.writeFileSync(finalPaths.devkit.manifest, `${JSON.stringify(devkit, null, 2)}\n`, 'utf8');
    // 由 Framework 的候选清单绑定同批 DevKit，晋升时缺了或换了都会被认出来。
    manifest.candidate.devkit = { zip_sha256: devkit.sha256, in_zip_manifest_sha256: devkit.inZipManifest.sha256, checked_at: new Date().toISOString() };
    manifest.candidate.complete = true;
    fs.writeFileSync(finalPaths.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    console.log(`\n[candidate] BUILT → ${path.relative(root, finalPaths.zip)}`);
    console.log(`[candidate] zip sha256          = ${zipSha}`);
    console.log(`[candidate] in-zip manifest sha = ${manifest.inZipManifest.sha256}`);
    console.log(`[candidate] devkit zip sha256   = ${devkit.sha256}  （${path.relative(root, finalPaths.devkit.zip)}）`);
    console.log('[candidate] 安装同一 zip，用原请求在隔离宿主完成回归。');
    console.log('[candidate] 独立方交回后，从宿主 framework 目录运行包内 evaluator；场外契约只交给 evaluator。');
    console.log('  npx ts-node harness/scripts/consumer-golden/evaluate.ts');
    console.log(`    --project-root <hostRoot> --run-id <goalRunId> --feature <feature> --contract <场外契约> --expected-manifest-sha ${manifest.inZipManifest.sha256} --out <评估报告>`);
  } finally {
    fs.rmSync(stagingDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// promote
// ---------------------------------------------------------------------------

/** @param {string[]} argv */
export async function promoteCandidate(argv, { root = REPO_ROOT, runCommand = run } = {}) {
  const values = new Map();
  for (let i = 0; i < argv.length; i += 2) {
    const option = argv[i];
    const value = argv[i + 1];
    if (!['--evaluator-report', '--golden-contract', '--source-root'].includes(option)) throw new Error(`不支持的晋升参数：${option}`);
    if (!value || value.startsWith('--') || values.has(option)) throw new Error(`${option} 需要且只接受一个路径`);
    values.set(option, path.resolve(value));
  }
  const rootForVersion = values.get('--source-root') ?? root;
  let version;
  try { version = readVersion(rootForVersion); }
  catch { throw new Error('无法读取候选来源的 package.json，请指定候选对应的来源目录'); }
  const cand = candidatePaths(version, root);
  const evalReportPath = values.get('--evaluator-report');
  const contractPath = values.get('--golden-contract');

  if (!fs.existsSync(cand.zip) || !fs.existsSync(cand.manifest)) {
    throw new Error(`无 candidate 产物：${cand.zip}（先跑 candidate build）`);
  }
  const manifest = JSON.parse(fs.readFileSync(cand.manifest, 'utf8'));

  // ① 字节身份：现有 zip 必须与 build 时记录的 sha 一致（禁止重新 pack / 中途被换）
  const zipSha = sha256File(cand.zip);
  if (zipSha !== manifest.candidate?.zip_sha256 || zipSha !== manifest.sha256) {
    throw new Error(
      `candidate zip 字节身份失配：盘上 ${zipSha.slice(0, 12)}… vs 记录 ${String(manifest.candidate?.zip_sha256).slice(0, 12)}…——不得 promote（如需重建请重跑 candidate build）`,
    );
  }

  const full = manifest.candidate.full_test;
  if (!hasPassingCounts(full) || !isSha256(full.snapshot_id) || full.ending_snapshot_id !== full.snapshot_id
    || full.zip_sha256 !== zipSha || !isSha256(full.in_zip_manifest_sha256)
    || full.in_zip_manifest_sha256 !== manifest.inZipManifest?.sha256) {
    throw new Error('候选缺少与此 zip 绑定的构建全量通过证明，需重新构建候选');
  }

  // ② consumer golden evaluator PASS（G3：evaluator PASS → promote 同一 candidate）
  if (manifest.candidate?.complete !== true) {
    throw new Error(
      'candidate complete !== true：必须先用同一字节 zip 通过 consumer lifecycle smoke 和 DevKit 独立验证，禁止 promote',
    );
  }
  const { zip_sha256: devkitSha, in_zip_manifest_sha256: devkitIdentity } = manifest.candidate.devkit ?? {};
  const devkit = [cand.devkit.zip, cand.devkit.manifest].every(file => fs.existsSync(file)) && JSON.parse(fs.readFileSync(cand.devkit.manifest, 'utf8'));
  if (![devkitSha, devkitIdentity].every(isSha256) || !devkit || devkit.version !== version || devkit.sha256 !== devkitSha
    || devkit.inZipManifest?.sha256 !== devkitIdentity || sha256File(cand.devkit.zip) !== devkitSha) {
    throw new Error('候选缺少与这份 Framework 同次构建并验证过的 DevKit，需重新构建候选');
  }

  if (!evalReportPath) {
    throw new Error('promote 需要 --evaluator-report <consumer-golden-report.json>（宿主统一回归后由包内 evaluator 产出）');
  }
  if (!contractPath) throw new Error('promote 需要 --golden-contract <选定的场外评估契约>');
  const evalReport = JSON.parse(fs.readFileSync(path.resolve(evalReportPath), 'utf8'));
  if (evalReport.verdict !== 'PASS') {
    throw new Error(`consumer golden evaluator verdict=${evalReport.verdict}——FAIL 不 promote`);
  }
  if (evalReport.installed_manifest_sha256 !== manifest.inZipManifest.sha256
    || evalReport.expected_manifest_sha256 !== manifest.inZipManifest.sha256) {
    throw new Error(
      `evaluator 报告的安装 manifest sha（${String(evalReport.installed_manifest_sha256).slice(0, 12)}…）` +
      `与本 candidate（${manifest.inZipManifest.sha256.slice(0, 12)}…）不匹配——结果不是本 candidate 产出，不能复用`,
    );
  }

  const contractBytes = fs.readFileSync(contractPath);
  const contractSha = crypto.createHash('sha256').update(contractBytes).digest('hex');
  if (evalReport.contract_sha256 !== contractSha) throw new Error('consumer golden 报告与选定的场外契约摘要不匹配');
  const observations = JSON.parse(contractBytes.toString('utf8'))?.observations;
  const evaluated = new Set(['candidate_binding', 'run_binding']);
  if (!Array.isArray(observations) || !observations.length || observations.some(observation => {
    const id = observation?.id;
    if (typeof id !== 'string' || !id.trim() || evaluated.has(id)) return true;
    evaluated.add(id);
    return false;
  })) throw new Error('场外契约缺少唯一的观察编号');
  if (evalReport.schema_version !== '2.0' || !evalReport.run_id || !evalReport.feature
    || !isSha256(evalReport.candidate_sha256) || !Array.isArray(evalReport.items) || evalReport.items.length !== evaluated.size
    || evalReport.items.some(item => item?.verdict !== 'PASS' || !evaluated.delete(item.id))) {
    throw new Error('consumer golden 报告缺少本版评估器、同一产品候选或独立回归的通过依据');
  }

  let sourceRoot;
  try { sourceRoot = fs.realpathSync(values.get('--source-root') ?? full.source_root); }
  catch { throw new Error('候选来源不存在，请用 --source-root 指定对应版本及发布内容的来源目录'); }
  await assertMatchingReleaseSource(sourceRoot, cand, manifest, runCommand);
  assertZipUnchanged(cand.zip, zipSha);

  console.log('\n[candidate] promote：执行 check-plan-version --release ...');
  try {
    runCommand(process.execPath, ['scripts/check-plan-version.mjs', '--release'], sourceRoot);
  } catch (error) {
    assertZipUnchanged(cand.zip, zipSha);
    manifest.candidate.status = 'eligible';
    manifest.candidate.eligible_at = new Date().toISOString();
    manifest.candidate.eligible_note =
      `正式全量、consumer golden 与 zip 身份已过，但全局发布 plan 门禁未过：${error.message}；只标 eligible，待 plan 完结后重跑 promote。`;
    fs.writeFileSync(cand.manifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    console.error('\n[candidate] 发布 plan 门禁未过：candidate 保留 eligible。');
    throw new Error('发布 plan 门禁未过，candidate 保留 eligible');
  }

  // 晋升只搬原 zip，保持宿主验收过的字节。全部就位后才删候选，中途失败可以拿同一份候选重试。
  assertZipUnchanged(cand.zip, zipSha);
  assertZipUnchanged(cand.devkit.zip, devkitSha);
  manifest.candidate.status = 'promoted';
  manifest.candidate.skipped_gates = [];
  manifest.candidate.promoted_at = new Date().toISOString();
  manifest.candidate.evaluator_report = path.resolve(evalReportPath).replace(/\\/g, '/');
  replaceInDist(path.join(root, 'dist'), [
    { name: `framework-${version}`, zip: cand.zip, manifest },
    { name: `framework-devkit-${version}`, zip: cand.devkit.zip, manifest: devkit },
  ]);
  for (const file of [cand.zip, cand.manifest, cand.devkit.zip, cand.devkit.manifest]) {
    try { fs.rmSync(file, { force: true }); } catch (error) { console.warn(`[candidate] 两件已经晋升，这份候选没删掉，可以手工删除：${file}（${error.message}）`); }
  }

  console.log(`\n[candidate] PROMOTED（两份原 zip，sha=${zipSha.slice(0, 12)}…、${devkitSha.slice(0, 12)}…）→ dist/framework-${version}.zip、dist/framework-devkit-${version}.zip`);
}

// ---------------------------------------------------------------------------

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const sub = process.argv[2];
    if (sub === 'build') {
      if (process.argv.length !== 3) throw new Error('candidate build 不接受参数');
      buildCandidate();
    }
    else if (sub === 'promote') await promoteCandidate(process.argv.slice(3));
    else {
      console.error('用法：node scripts/candidate-release.mjs <build|promote> [promote: --evaluator-report <path> --golden-contract <场外契约> --source-root <受测源目录>]');
      process.exitCode = 2;
    }
  } catch (err) {
    console.error(`\n[candidate] ${err.message}`);
    process.exitCode = 1;
  }
}
