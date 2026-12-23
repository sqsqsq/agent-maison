#!/usr/bin/env node
// release-build.mjs — 公共构建链：干净树 → 根全量 → 打一次 zip → 同一 zip 校验与消费者冒烟 → 落 dist/。
//
// 官方仓与下游开发树共用。官方专用检查由 release-all.mjs、candidate-release.mjs 在自己的入口显式调用，
// 本文件及其导入闭包不得依赖它们。路径按本脚本所在开发树解析，开发树可以是 Git 仓的子目录。
//
// 目标：一条命令跑完发布，且
//   - 根 npm test 内完成一次 typecheck（verify 传 --skip-typecheck）；
//   - zip 只打一次（pack→verify --zip，verify 不再自 pack→extract）；
//   - 失败不留残留：先 pack 到 staging，verify、smoke 通过后才落 dist/；任一步失败均清理 staging。
// 前台顺序执行、任一步失败即中止并以非零码退出；请勿丢后台再粗粒度轮询。
import { spawnSync } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { collectReleaseFiles, loadReleaseExcludes, toPosixPath } from './release-pack-rules.mjs';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 跑一步；失败抛错。shell:false —— 显式命令 + 参数数组，避免 shell 拼接与路径含空格/特殊字符的注入。
 * @param {string} label 日志前缀
 */
export const stepRunner = label => (cmd, args, cwd, { capture = false } = {}) => {
  const rel = path.relative(REPO_ROOT, cwd) || '.';
  console.log(`\n[${label}] $ ${path.basename(cmd)} ${args.join(' ')}  (cwd=${rel})`);
  const r = spawnSync(cmd, args, {
    cwd, stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, shell: false,
  });
  if (r.error) throw new Error(`spawn 失败：${cmd} — ${r.error.message}`);
  if (r.status !== 0) throw new Error(`FAIL at: ${path.basename(cmd)} ${args.join(' ')} (exit=${r.status})`);
  return r.stdout;
};

/** @param {string} root */
export function readVersion(root) {
  return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
}

/** @param {string} root */
export function assertBuildDependencies(root) {
  for (const [name, rel] of [['ts-node', 'ts-node/dist/bin.js'], ['typescript', 'typescript/bin/tsc']]) {
    const file = path.join(root, 'harness/node_modules', rel);
    if (!fs.existsSync(file)) throw new Error(`缺少 ${name}：${file}（先在 harness 下 npm install）`);
  }
}

/**
 * 正式构建与候选构建共用的四步。校验和冒烟收到的是同一份已打好的 zip，中途不重打。
 * 直接用 node 跑工具的 JS 入口，避开 npm/.cmd 与 shell（DEP0190 + Windows 对 .cmd 需 shell 的坑）。
 * @param {string} root @param {ReturnType<typeof stepRunner>} run
 */
export const buildSteps = (root, run) => ({
  // 根全量包含 typecheck、unit、profile、fixture 和根工具测试。
  test: () => run(process.execPath, [process.env.npm_execpath ?? path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), 'test'], root),
  pack: outDir => run(process.execPath, ['scripts/pack-release.mjs', '--out', outDir], root),
  verify: (zip, manifest) => run(process.execPath, ['scripts/verify-release-pack.mjs', '--skip-typecheck', '--zip', zip, '--manifest', manifest], root),
  smoke: zip => run(process.execPath, ['scripts/smoke-consumer-lifecycle.mjs', '--zip', zip], root),
});

/**
 * 打包前的干净树硬闸。
 *
 * 为什么必须有（2026-09-03 实证）：`pack-release.mjs` 把 `source_commit` 写成
 * `git rev-parse HEAD`，打包的却是**工作区当前字节**，两者之间没有任何一致性校验。
 * 于是脏树能铸出一个「自称来自某 commit、内容却不是该 commit」的发布件——拿着它回到
 * 那个 commit 复现不出来。本轮真出过：带 5 个未提交文件（3 个进 zip）跑完整条链，
 * verify 与 smoke 全绿，产物身份却是假的，最后是靠人读 `git status` 才发现。
 *
 * 闸放在链首而不是 pack 内：脏树时应当**一步都不跑**，而不是把几分钟测试跑完再拒。
 * **不提供 `--allow-dirty`**——本地脏树想验打包规则用 `npm run release:verify`；
 * 留逃生口等于把这道闸交还给"赶时间的人"，而它防的正是那一类事故。
 *
 * 只核对开发树自身（`-- .`）：开发树位于 Git 子目录时，同仓的插件、说明等不进包，
 * 它们的未提交改动不影响包内容能否由该提交复现。
 *
 * @param {string} repoRoot
 */
export function assertCleanWorktree(repoRoot) {
  const r = spawnSync('git', ['status', '--porcelain', '--untracked-files=all', '--', '.'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  if (r.error || r.status !== 0) {
    throw new Error(
      `无法确认工作区状态（发布件身份取自 git HEAD，必须可判定）：${(r.stderr ?? r.error?.message ?? '').trim() || '非 git 检出'}`,
    );
  }
  const dirty = (r.stdout ?? '').split('\n').map(l => l.trimEnd()).filter(Boolean);
  if (dirty.length > 0) {
    const shown = dirty.slice(0, 20).join('\n  ');
    throw new Error(
      `工作区不干净，拒绝打包：产物会写入 source_commit=HEAD，但内容是工作区字节，` +
      `二者不一致的包无法由该提交复现。\n  ${shown}` +
      (dirty.length > 20 ? `\n  …另有 ${dirty.length - 20} 项` : '') +
      `\n先提交或还原上述改动再发布；只想验打包规则用 npm run release:verify。`,
    );
  }

  // 第二道：`git status` 独木桥堵不住 **ignored** 文件（codex review P1，已实证）。
  // Git 默认不报告被 `.gitignore` 忽略的路径，而 `collectReleaseFiles` 是**按磁盘遍历**
  // 的（release-pack-rules.mjs:213 `fs.readdirSync`），从不咨询 git。于是
  // `skills/hidden.tmp` 这类「被忽略但落在进包路径下」的文件，status 全绿却照样进 zip
  // ——包里出现 HEAD 中根本不存在的文件，`source_commit` 同样说谎。
  //
  // 因此直接钉住真正要保证的性质：**进包的每个文件都必须受 Git 跟踪**。拿实际发布集合
  // 与 `git ls-files` 求差集，比"再加 --ignored 扫一遍"精确——它只问责会进包的路径，
  // 不会被仓库里合法的 ignored 产物（dist/、node_modules/…）误伤。
  const ls = spawnSync('git', ['ls-files', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
  });
  if (ls.error || ls.status !== 0) {
    throw new Error(`无法列出 Git 跟踪文件：${(ls.stderr ?? ls.error?.message ?? '').trim()}`);
  }
  const tracked = new Set((ls.stdout ?? '').split('\0').filter(Boolean).map(toPosixPath));
  const { included } = collectReleaseFiles(repoRoot, loadReleaseExcludes());
  const untrackedShipping = included.map(toPosixPath).filter(f => !tracked.has(f));
  if (untrackedShipping.length > 0) {
    const shown = untrackedShipping.slice(0, 20).join('\n  ');
    throw new Error(
      `发布集合含 ${untrackedShipping.length} 个不受 Git 跟踪的文件，拒绝打包：` +
      `它们会进 zip，却不存在于 source_commit=HEAD（.gitignore 忽略的文件 git status 不报告）。\n  ${shown}` +
      (untrackedShipping.length > 20 ? `\n  …另有 ${untrackedShipping.length - 20} 项` : '') +
      `\n提交它们，或让发布排除规则/.gitignore 把它们挡在包外。`,
    );
  }

  // 下游开发树带着上游清单。个人忽略规则会让其中的文件漏提交，status 同样不报告，等同事克隆后才少文件。
  const identity = path.join(repoRoot, 'DEVKIT-MANIFEST.json');
  if (!fs.existsSync(identity)) return;
  const official = JSON.parse(fs.readFileSync(identity, 'utf8')).files;
  const present = ({ path: file }) => fs.existsSync(path.join(repoRoot, file));
  const uncommitted = official.filter(file => !tracked.has(file.path) && present(file)).map(file => file.path);
  if (uncommitted.length) {
    throw new Error(`有 ${uncommitted.length} 个官方文件没有提交，多半被个人忽略规则挡住了，用 git add -f 补上：\n  ${uncommitted.slice(0, 20).join('\n  ')}`);
  }
  const changed = official.filter(file => !present(file) || sha256File(path.join(repoRoot, file.path)) !== file.sha256).map(file => file.path);
  if (changed.length) {
    console.warn(`[release] 有 ${changed.length} 个官方文件被改过或删掉了，产物按现状构建：${changed.slice(0, 5).join('、')}\n官方源码不在下游修改，请把改动归回自有平台，或向上游提诉求。`);
  }
}

const sha256File = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * 把同一次构建的各件一起换进 dist/。先在旁边备齐新的一套，再逐件替换；任何一步失败都放回原来的一套。
 * 来源文件不动，由调用方在成功后清理，失败时可以原样重试。
 * @param {string} distDir @param {Array<{ name: string, zip: string, manifest: { sha256: string } }>} artifacts
 */
export function replaceInDist(distDir, artifacts) {
  fs.mkdirSync(distDir, { recursive: true });
  const work = fs.mkdtempSync(path.join(distDir, '.replacing-'));
  const next = file => path.join(work, file);
  const previous = file => path.join(work, `previous-${file}`);
  const target = file => path.join(distDir, file);
  const touched = [];
  // 到这一步产物已经就位或已经放回，临时目录删不掉不影响结果。
  const discard = () => {
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch (error) { console.warn(`[release] 临时目录没删掉，可以手工删除：${work}（${error.message}）`); }
  };
  try {
    for (const { name, zip, manifest } of artifacts) {
      fs.copyFileSync(zip, next(`${name}.zip`));
      if (sha256File(next(`${name}.zip`)) !== manifest.sha256) throw new Error(`${name}.zip 与它的清单不一致`);
      fs.writeFileSync(next(`${name}.manifest.json`), `${JSON.stringify({ ...manifest, zipPath: `dist/${name}.zip` }, null, 2)}\n`, 'utf8');
    }
    for (const file of artifacts.flatMap(({ name }) => [`${name}.zip`, `${name}.manifest.json`])) {
      if (fs.existsSync(target(file))) fs.renameSync(target(file), previous(file));
      touched.push(file);
      fs.renameSync(next(file), target(file));
    }
  } catch (error) {
    const stuck = touched.filter(file => {
      try {
        if (fs.existsSync(previous(file))) fs.renameSync(previous(file), target(file));
        else fs.rmSync(target(file), { force: true });
        return false;
      } catch { return true; }
    });
    // 放不回去就不能清理：原来的产物还在这个目录里。
    if (stuck.length) throw new Error(`${error.message}\n原来的 ${stuck.join('、')} 没能放回 dist/，还在 ${work}（文件名前加了 previous-），解除占用后移回去`, { cause: error });
    discard();
    throw error;
  }
  discard();
}

/**
 * release:all 的命令入口。
 * @param {{ beforeTest?: () => void, beforePromote?: (stagingDir: string) => string[] }} [upstream]
 *   上游入口的专用步骤：beforeTest 在任何耗时步骤之前；beforePromote 在校验与冒烟之后、落 dist/ 之前，
 *   返回它在 stagingDir 里另外备好、要一起落 dist/ 的产物名（不含扩展名）。
 */
export function runReleaseCli({ beforeTest, beforePromote } = {}) {
  try {
    assertBuildDependencies(REPO_ROOT);
    assertCleanWorktree(REPO_ROOT);

    const version = readVersion(REPO_ROOT);
    const distDir = path.join(REPO_ROOT, 'dist');
    const stagingDir = path.join(distDir, '.release-all-staging');
    const names = [`framework-${version}`];
    const staged = (name, type) => path.join(stagingDir, `${name}.${type}`);
    const stagedZip = staged(names[0], 'zip');
    const steps = buildSteps(REPO_ROOT, stepRunner('release:all'));

    console.log(`[release:all] version=${version}`);
    beforeTest?.();
    steps.test();

    fs.rmSync(stagingDir, { recursive: true, force: true });
    try {
      steps.pack(stagingDir);
      steps.verify(stagedZip, staged(names[0], 'manifest.json'));
      // verify 只证明发布包结构/清单正确；还必须对**同一份 staged zip**跑 consumer lifecycle。
      steps.smoke(stagedZip);
      names.push(...(beforePromote?.(stagingDir) ?? []));
      replaceInDist(distDir, names.map(name => ({ name, zip: staged(name, 'zip'), manifest: JSON.parse(fs.readFileSync(staged(name, 'manifest.json'), 'utf8')) })));
    } finally {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
    console.log(`\n[release:all] DONE → ${names.map(name => `dist/${name}.zip`).join('、')}（各带同名 manifest.json）`);
  } catch (err) {
    console.error(`\n[release:all] ${err.message}`);
    process.exitCode = 1;
  }
}

// 被 import（官方入口、单测）时不得有副作用。
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runReleaseCli();
