#!/usr/bin/env node
// pack-devkit.mjs — 把受版本管理的开发输入打成下游开发包 framework-devkit-<版本>.zip。官方专用，不随 DevKit 发出。
//
// 清单和字节都取自 Git 索引，且要求索引与 HEAD 一致：未跟踪文件进不来，个人忽略规则、工作区行尾改变不了
// 包里有什么，source_commit 说的就是包内容。
// 用法（仓库根）：node scripts/pack-devkit.mjs [--out <目录>]
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { packArtifact } from './pack-release.mjs';
import { REPO_ROOT } from './release-build.mjs';
import { toPosixPath } from './release-pack-rules.mjs';

/** 包内身份清单名。与消费者包的 RELEASE-MANIFEST 区分，部署工具因此不会把 DevKit 当成发布件。 */
export const DEVKIT_MANIFEST = 'DEVKIT-MANIFEST';
export const DEVKIT_GUIDE_SOURCE = 'scripts/devkit-guide.md';

// 产品目录整体携带，新增的单测、fixture、Profile 自动进包；根 scripts/ 只列公共工具。
export const INCLUDE = [
  'agents/', 'docs/', 'extensions/', 'harness/', 'profiles/', 'skills/', 'specs/', 'templates/', 'workflows/',
  '.editorconfig', '.gitattributes', '.gitignore', 'MIGRATION.md', 'README.md', 'package.json',
  'scripts/check-no-numbered-skill-release.mjs',
  'scripts/check-stale-deveco-project-guidance.mjs',
  'scripts/check-stale-init-refs.mjs',
  DEVKIT_GUIDE_SOURCE,
  'scripts/devkit-import.mjs',
  'scripts/generate-extension-protocol.mjs',
  'scripts/normalize-repo-eol.mjs',
  'scripts/pack-release.mjs',
  'scripts/release-build.mjs',
  'scripts/release-excludes.json',
  'scripts/release-pack-rules.mjs',
  'scripts/reliability-metrics.mjs',
  'scripts/smoke-consumer-lifecycle.mjs',
  'scripts/verify-release-pack.mjs',
  'scripts/tests/',
];

// 上述目录中只属于官方的部分：验证计划、父目标、OpenSpec、候选晋升、一次性迁移和 DevKit 本身的根套件，
// 与外部供应方的交接文档，以及入了库的历史验收记录。官方仓照常自动发现并执行这些套件。
export const UPSTREAM_ONLY = [
  'docs/vendor/',
  'harness/reports/',
  'scripts/tests/blueprint-release-governance.unit.mjs',
  'scripts/tests/candidate-gates.unit.mjs',
  'scripts/tests/check-openspec-enforcement-paths.unit.mjs',
  'scripts/tests/check-parent-goal.unit.mjs',
  'scripts/tests/check-plan-version.unit.mjs',
  'scripts/tests/devkit.unit.mjs',
  'scripts/tests/migrate-feature-phase-paths.unit.mjs',
  'scripts/tests/patch-openspec-artifacts.unit.mjs',
];
const KEEP = ['harness/reports/.gitkeep'];

const UPSTREAM_COMMANDS = ['openspec', 'openspec:validate', 'candidate:build', 'candidate:promote',
  'release:version', 'release:check-plans', 'release:changelog'];

const matches = (file, entries) => entries.some(entry => (entry.endsWith('/') ? file.startsWith(entry) : file === entry));

const git = (root, args, options) => execFileSync('git', args, {
  cwd: root, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, ...options,
});
/** @returns {string[]} */
export const listGitFiles = (root, ...args) => git(root, ['ls-files', '-z', ...args]).toString('utf8').split('\0').filter(Boolean);

/** 从一份文件清单里选出随 DevKit 发出的部分。@param {string[]} files */
export const selectDevkitFiles = files =>
  files.filter(file => matches(file, INCLUDE) && (!matches(file, UPSTREAM_ONLY) || KEEP.includes(file))).sort();

/** 正式输入：只认已提交的文件。缺了必要输入，或下游提交时会漏掉哪个，就停下说明，不静默缩小包。 */
export function devkitSources(root = REPO_ROOT) {
  if (git(root, ['diff', '--cached', '--name-only', 'HEAD']).length) {
    throw new Error('索引里有未提交的改动，包内容会和 source_commit 对不上，先提交');
  }
  const files = selectDevkitFiles(listGitFiles(root, '--cached'));
  const absent = INCLUDE.filter(entry => !files.some(file => matches(file, [entry])));
  if (absent.length) throw new Error(`DevKit 的必要输入没有受版本管理：${absent.join('、')}`);
  // 只看仓里的 .gitignore：它随包发出，下游 git add 会照它漏掉文件。个人忽略规则与包内容无关。
  const ignored = new Set(listGitFiles(root, '--cached', '--ignored', '--exclude-per-directory=.gitignore'));
  const lost = files.filter(file => ignored.has(file));
  if (lost.length) throw new Error(`这些文件已入库却被仓内 .gitignore 忽略，下游提交时会漏掉，先改忽略规则：${lost.slice(0, 5).join('、')}`);
  return files;
}

/** 下游根 package.json：发布与校验命令指向公共入口，去掉官方专用命令及其依赖。 */
export function devkitPackageJson(pkg) {
  const out = structuredClone(pkg);
  for (const name of UPSTREAM_COMMANDS) delete out.scripts[name];
  out.scripts['release:all'] = 'node scripts/release-build.mjs';
  out.scripts['release:verify'] = 'node scripts/verify-release-pack.mjs';
  delete out.devDependencies['@fission-ai/openspec'];
  return out;
}

/** @param {{ outDir: string, root?: string }} options */
export async function packDevkit({ outDir, root = REPO_ROOT }) {
  const sources = devkitSources(root);
  const included = sources.map(file => file === DEVKIT_GUIDE_SOURCE ? 'DEVKIT.md' : file).sort();
  fs.mkdirSync(outDir, { recursive: true });
  const stagingParent = fs.mkdtempSync(path.join(outDir, '.devkit-'));
  const stagingRoot = path.join(stagingParent, 'devkit');
  try {
    // 由 Git 按 .gitattributes 写出：文本是 LF，二进制和冻结的混合换行日志保持原字节。最长路径超过 Windows 传统上限。
    git(root, ['-c', 'core.longpaths=true', 'checkout-index', '-z', '--stdin', `--prefix=${toPosixPath(path.resolve(stagingRoot))}/`],
      { input: `${sources.join('\0')}\0` });
    fs.renameSync(path.join(stagingRoot, DEVKIT_GUIDE_SOURCE), path.join(stagingRoot, 'DEVKIT.md'));
    // 版本号取自刚导出的这一份：工作区里没暂存的改动不在包里，也不能进包名和清单。
    const packageFile = path.join(stagingRoot, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
    const { version } = pkg;
    fs.writeFileSync(packageFile, `${JSON.stringify(devkitPackageJson(pkg), null, 2)}\n`, 'utf8');
    const packed = await packArtifact({ stagingRoot, outDir, baseName: `framework-devkit-${version}`, version, included, name: DEVKIT_MANIFEST, root });
    console.log(`[devkit:pack] ${included.length} 个文件 → ${packed.zipPath}（${packed.bytes} bytes）`);
    return { ...packed, version, included };
  } finally {
    fs.rmSync(stagingParent, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [flag, outDir, ...rest] = process.argv.slice(2);
  if (rest.length || (flag !== undefined && (flag !== '--out' || !outDir))) {
    console.error('用法：node scripts/pack-devkit.mjs [--out <目录>]');
    process.exit(2);
  }
  packDevkit({ outDir: path.resolve(outDir ?? path.join(REPO_ROOT, 'dist')) }).catch(error => {
    console.error(`[devkit:pack] ${error.message}`);
    process.exitCode = 1;
  });
}
