// Run from the received DevKit, before the downstream repository has installed dependencies.
import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { replaceInDist } from './release-build.mjs';

const IDENTITY = 'DEVKIT-MANIFEST';
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const read = file => fs.readFileSync(file);
const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot, 'System32/tar.exe') : 'tar';

function git(repo, ...args) {
  try {
    return execFileSync('git', args, { cwd: repo, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  } catch (error) {
    throw new Error(`git ${args.join(' ')}：${error.stdout || ''}${error.stderr || error.message}`);
  }
}

function fromZip(zip, file) {
  const linux = process.platform === 'linux';
  return execFileSync(linux ? 'unzip' : tar, linux ? ['-p', zip, file] : ['-xOf', zip, file], { maxBuffer: 64 * 1024 * 1024 });
}

function unpack(zip, repo) {
  const linux = process.platform === 'linux';
  execFileSync(linux ? 'unzip' : tar, linux ? ['-oq', zip, '-d', repo] : ['-xf', zip, '-C', repo], { stdio: 'inherit' });
}

/** Both existing manifest files are required, and the digest is of the JSON's original bytes. */
function identity(json, digest, label) {
  const sha = hash(json);
  if (digest.toString('utf8') !== `${sha}\n`) throw new Error(`${label}：包内清单 sha256 不一致`);
  const manifest = JSON.parse(json);
  if (!/^\d+\.\d+\.\d+$/.test(manifest.version) || !/^[0-9a-f]{40}$/.test(manifest.source_commit) || !Array.isArray(manifest.files)) {
    throw new Error(`${label}：包内清单的版本、来源或文件列表无效`);
  }
  return { ...manifest, sha, tag: `devkit-${manifest.version}-${sha.slice(0, 12)}` };
}

/** Same identity chain for the received DevKit and the resulting Framework. */
function received(zip, name, directory) {
  const sidecar = JSON.parse(read(zip.replace(/\.zip$/, '.manifest.json')));
  const manifestPath = `${directory}/${name}.json`;
  if (sidecar.inZipManifest?.path !== manifestPath) throw new Error(`不是 ${directory === 'devkit' ? 'DevKit' : 'Framework'} 的 ZIP：${zip}`);
  if (hash(read(zip)) !== sidecar.sha256) throw new Error(`ZIP 的 sha256 和旁边的清单不一致：${zip}`);
  const target = identity(fromZip(zip, manifestPath), fromZip(zip, `${directory}/${name}.sha256`), zip);
  if (target.sha !== sidecar.inZipManifest.sha256 || target.version !== sidecar.version) throw new Error(`ZIP 包内清单和外侧清单的版本或 sha256 不一致：${zip}`);
  return { target, sidecar };
}

function installed(repo) {
  const file = path.join(repo, 'devkit', IDENTITY);
  return identity(read(`${file}.json`), read(`${file}.sha256`), repo);
}

const describe = build => `${build.version}（来源 ${build.source_commit}，清单 ${build.sha}）`;

function create(repo, zip, target) {
  let ancestor = repo;
  while (!fs.existsSync(path.join(ancestor, '.git')) && path.dirname(ancestor) !== ancestor) ancestor = path.dirname(ancestor);
  const existing = fs.existsSync(path.join(ancestor, '.git'));
  if (existing && ancestor !== repo) throw new Error(`$repo 在别的 Git 仓里面：${path.join(ancestor, '.git')}`);
  const other = (fs.existsSync(repo) ? fs.readdirSync(repo) : []).filter(file => !existing || !/^(\.git|\.gitignore|\.gitattributes|(README|LICENSE)(([._-][\w-]+)*\.(md|txt|rst))?)$/i.test(file));
  if (other.length) throw new Error(`$repo 里还有别的内容：${repo} → ${other.join(' ')}`);
  git(existing ? repo : path.parse(repo).root, 'var', 'GIT_COMMITTER_IDENT');
  if (existing && git(repo, 'tag', '--list', target.tag)) throw new Error(`已有标签 ${target.tag}，保留历史，请先核对该仓`);
  if (!existing) git(path.parse(repo).root, 'init', '-q', repo);
  git(repo, 'config', 'core.longpaths', 'true');
  unpack(zip, repo);
  git(repo, 'add', '-f', 'devkit');
  git(repo, 'commit', '-q', '-m', `DevKit ${target.version}`, '--', 'devkit');
  git(repo, 'tag', target.tag);
  console.log(`已导入 ${repo}，本机标签 ${target.tag}，${describe(target)}`);
}

function clean(repo) {
  const found = git(repo, 'status', '--porcelain');
  if (found) throw new Error(`${found}\n还有没提交的工作：${repo}`);
}

/** The old manifest and Git history distinguish official content from profiles owned by the team. */
function officialContent(repo, current) {
  if (git(repo, 'rev-parse', '--is-shallow-repository') === 'true') throw new Error('浅克隆（shallow）查不出官方内容有没有被改过，先执行 git fetch --unshallow');
  const own = git(repo, 'ls-tree', '-d', '--name-only', 'HEAD:devkit/profiles').split('\n').filter(Boolean)
    .filter(id => !current.files.some(file => file.path.startsWith(`profiles/${id}/`)));
  const keep = own.map(id => `:(exclude)devkit/profiles/${id}`);
  const base = git(repo, 'log', '-1', '--format=%H', '--', `devkit/${IDENTITY}.json`);
  const changed = git(repo, 'diff', '--name-status', base, '--', 'devkit', ...keep);
  if (changed) throw new Error(`${changed}\n上面这些官方内容在导入（${base}）之后被改过`);
  return { own, keep };
}

function committedIdentity(repo, ref) {
  const [json, digest] = ['json', 'sha256'].map(ext => execFileSync('git', ['show', `${ref}:devkit/${IDENTITY}.${ext}`], { cwd: repo, maxBuffer: 64 * 1024 * 1024 }));
  return identity(json, digest, ref);
}

function targetCommitted(repo, target) {
  if (committedIdentity(repo, 'HEAD').sha !== target.sha) return false;
  const tracked = new Set(git(repo, 'ls-tree', '-r', '-z', '--name-only', 'HEAD:devkit').split('\0'));
  const missing = target.files.find(file => !tracked.has(file.path));
  if (missing) throw new Error(`目标文件 ${missing.path} 尚未提交，先核对 ${repo} 的导入内容`);
  return true;
}

function tagCommit(repo, target) {
  if (!git(repo, 'tag', '--list', target.tag)) return null;
  if (committedIdentity(repo, target.tag).sha !== target.sha) throw new Error(`已有同名标签 ${target.tag} 指向另一构建，不能覆盖`);
  return git(repo, 'rev-parse', `${target.tag}^{commit}`);
}

function lowerVersion(from, to) {
  const old = from.split('.').map(Number), next = to.split('.').map(Number);
  const index = next.findIndex((value, i) => value !== old[i]);
  return index !== -1 && next[index] < old[index];
}

function worktree(repo, next, branch, target) {
  if (!fs.existsSync(next)) return false;
  const worktrees = git(repo, 'worktree', 'list', '--porcelain', '-z').split('\0');
  if (!worktrees.some(line => line.startsWith('worktree ') && path.relative(line.slice('worktree '.length), next) === '')) return false;
  if (path.relative(git(next, 'rev-parse', '--show-toplevel'), next) !== '' ||
      git(next, 'rev-parse', '--path-format=absolute', '--git-common-dir') !== git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir') ||
      git(next, 'branch', '--show-current') !== branch) {
    throw new Error(`升级目录 ${next} 不属于目标分支 ${branch}，请核对所选 ZIP 和目录`);
  }
  try {
    if (installed(next).sha === target.sha) return true;
  } catch (error) {
    throw new Error(`升级目录 ${next} 的目标清单尚未完整落盘，现场已保留。请查看上一条错误并核对该工作树：${error.message}`);
  }
  throw new Error(`升级目录 ${next} 的内容与目标 ${target.tag} 不符，请核对原升级现场`);
}

function alreadyCurrent(target, next) {
  console.log(`已是目标构建 ${describe(target)}，无需再次导入`);
  if (fs.existsSync(next)) console.warn(`相邻目录 ${next} 已不在 Git 工作树列表。若是本次升级的清理残余，核对后可手工清理`);
}

function assemble(repo, zip, target, current, next, branch, rollback) {
  clean(repo);
  const { own, keep } = officialContent(repo, current);
  if (worktree(repo, next, branch, target)) {
    if (!targetCommitted(next, target)) {
      const incomplete = target.files.find(({ path: file, sha256 }) => {
        const local = path.join(next, 'devkit', file);
        return !fs.existsSync(local) || hash(read(local)) !== sha256;
      });
      if (incomplete) throw new Error(`目标文件 ${incomplete.path} 尚未完整落盘，请查看上一条错误并核对 ${next} 的工作树`);
      throw new Error(`目标内容尚未提交：${next}。解决原错误后，在该目录核对 git status 和暂存内容，执行 git commit -m "DevKit ${target.version}"，再重跑第一段`);
    }
    console.log(`升级目录已存在：${next}。请继续验证或执行第二段收尾`);
    return;
  }
  if (current.sha === target.sha) return alreadyCurrent(target, next);
  if (fs.existsSync(next)) throw new Error(`相邻目录已存在且未登记为本仓工作树：${next}，请先核对原升级现场`);
  const previous = tagCommit(repo, target);
  if ((lowerVersion(current.version, target.version) || previous) && !rollback) throw new Error(`目标是较低版本或历史构建 ${target.tag}。回退会替换官方内容，明确选择后按手册设置 $rollback 再执行`);
  const conflict = own.filter(id => target.files.some(file => file.path.startsWith(`profiles/${id}/`)));
  if (conflict.length) throw new Error(`新版自带同名平台 profiles/${conflict.join('、')}`);
  git(repo, 'var', 'GIT_COMMITTER_IDENT');
  if (git(repo, 'branch', '--list', branch)) throw new Error(`已有分支 ${branch}，请核对原升级现场`);
  git(repo, 'worktree', 'add', '-q', '-b', branch, next);
  git(next, 'rm', '-r', '-q', '--', 'devkit', ...keep);
  unpack(zip, next);
  git(next, 'add', '-f', 'devkit');
  try {
    git(next, 'commit', '-q', '-m', `DevKit ${target.version}`);
  } catch (error) {
    throw new Error(`目标内容尚未提交，现场保留在 ${next}：${error.message}\n解决提交错误后重跑第一段，按提示核对暂存内容并完成提交`);
  }
  console.log(`新版在 ${next}，自有平台：${own.join(' ')}`);
}

function finish(repo, target, current, next, branch, rollback) {
  clean(repo);
  if (!worktree(repo, next, branch, target)) {
    if (current.sha !== target.sha) throw new Error(`目标升级目录不存在：${next}，请核对两段使用的是同一目标`);
    return alreadyCurrent(target, next);
  }
  clean(next);
  if (!targetCommitted(next, target)) throw new Error(`目标内容尚未提交，请先完成第一段：${next}`);
  officialContent(next, target);
  const commit = git(next, 'rev-parse', 'HEAD');
  const head = git(repo, 'rev-parse', 'HEAD');
  const name = `framework-${target.version}`;
  const zip = path.join(next, 'devkit', 'dist', `${name}.zip`);
  if (!fs.existsSync(zip) || !fs.existsSync(zip.replace(/\.zip$/, '.manifest.json'))) throw new Error(`缺少本次构建的两件产物：${zip}，请在升级目录完成构建`);
  const built = received(zip, 'RELEASE-MANIFEST', 'framework');
  if (built.target.version !== target.version || built.target.source_commit !== commit) throw new Error(`Framework 的版本或 source_commit 与待合入提交 ${commit} 不一致，请重新构建`);
  const previous = tagCommit(repo, target);
  if (previous && previous !== commit && !rollback) throw new Error(`标签 ${target.tag} 已属于历史提交 ${previous}，请核对目标；明确回退时保留该标签`);
  if (head !== commit && spawnSync('git', ['merge-base', '--is-ancestor', head, commit], { cwd: repo }).status !== 0) {
    throw new Error('当前分支已经前进，不能快进到待验提交。请在升级目录整合、重新验证和构建');
  }
  if (head !== commit) git(repo, 'merge', '-q', '--ff-only', commit);
  if (!previous) git(repo, 'tag', target.tag, commit);
  try {
    replaceInDist(path.join(repo, 'devkit', 'dist'), [{ name, zip, manifest: built.sidecar }]);
  } catch (error) {
    throw new Error(`已合入 ${commit}，标签 ${target.tag} 保留。收尾未完成：${error.message}\n解除原因后，使用同一 ZIP 重跑第二段；已验产物仍在升级目录`);
  }
  console.log(`已经换到 ${target.tag}，构建好的两件在 ${path.join(repo, 'devkit', 'dist')}`);
  try {
    git(repo, 'worktree', 'remove', next);
    git(repo, 'branch', '-d', branch);
  } catch (error) {
    console.warn(`升级工作树或分支清理未完成：${error.message}\n两件已换好。解除占用后用 git worktree list 核对 ${next}。若仍登记，执行 git worktree remove；若已注销，核对后手工清理残余目录，再用 git branch -d ${branch} 清理仍存在的临时分支`);
  }
}

function importDevkit(action, zip, repo, rollback = false) {
  if (!path.isAbsolute(repo)) throw new Error(`$repo 要写完整路径：${repo}`);
  repo = path.resolve(repo);
  zip = path.resolve(zip);
  const { target } = received(zip, IDENTITY, 'devkit');
  if (action === 'create') return create(repo, zip, target);
  if (path.relative(git(repo, 'rev-parse', '--show-toplevel'), repo) !== '') throw new Error(`$repo 要指向共建仓根目录：${repo}`);
  const current = installed(repo);
  const branch = `upgrade/${target.tag}`, next = `${repo}-${target.tag}`;
  console.log(`当前构建 ${describe(current)}\n目标构建 ${describe(target)}`);
  if (action === 'assemble') return assemble(repo, zip, target, current, next, branch, rollback);
  if (action === 'finish') return finish(repo, target, current, next, branch, rollback);
  throw new Error(`未知操作：${action}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [action, zip, repo, flag] = process.argv.slice(2);
    importDevkit(action, zip, repo, flag === '--rollback');
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
