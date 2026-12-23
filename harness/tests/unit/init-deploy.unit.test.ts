// 部署入口：从工程外的解压目录把发布件放进工程。小型发布件由用例现造，走真实命令行。
import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import assert from 'assert';
import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { UnitCaseResult } from '../run-unit';

const repo = path.resolve(__dirname, '../../..');
const DEPLOY = 'harness/scripts/init-deploy.mjs';
const SHARED = [DEPLOY, 'specs/runtime-artifact-policy.json', ...['guard-framework-write-core.mjs', 'work-unit-write-authority.cjs', 'native-request.cjs'].map(name => `agents/shared/${name}`)];
const sha = (bytes: string | Buffer): string => createHash('sha256').update(bytes).digest('hex');

interface Release { framework: string; manifest: string; zip: string }

function put(root: string, rel: string, text: string | Buffer): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

/** 同一个版本号、不同内容的小型发布件，连同同批清单。 */
function release(root: string, label: string, extra: Record<string, string> = {}): Release {
  const framework = path.join(root, label, 'framework');
  const files: Record<string, string | Buffer> = {
    ...Object.fromEntries(SHARED.map(rel => [rel, fs.readFileSync(path.join(repo, rel))])),
    'README.md': `发布件 ${label}\n第二行\n`, 'harness/harness-runner.ts': '// runner\n', 'harness/reports/.gitkeep': '',
    'harness/package.json': '{"dependencies":{"yaml":"2"}}\n', 'profiles/generic/profile.yaml': 'name: generic\n', 'agents/claude/adapter.yaml': 'name: claude\n',
    ...extra,
  };
  for (const [rel, text] of Object.entries(files)) put(framework, rel, text);
  const inner = `${JSON.stringify({ schema_version: '1.0', version: '3.1.0', source_commit: 'c0ffee', built_at: `${label} 时`, files: Object.entries(files).map(([rel, text]) => ({ path: rel, sha256: sha(text) })) })}\n`;
  put(framework, 'RELEASE-MANIFEST.json', inner);
  put(framework, 'RELEASE-MANIFEST.sha256', `${sha(inner)}\n`);
  const zip = path.join(root, `${label}.zip`);
  fs.writeFileSync(zip, `zip ${label}`);
  const manifest = path.join(root, `${label}.manifest.json`);
  fs.writeFileSync(manifest, JSON.stringify({ version: '3.1.0', sha256: sha(`zip ${label}`), inZipManifest: { path: 'framework/RELEASE-MANIFEST.json', sha256: sha(inner) } }));
  return { framework, manifest, zip };
}

/** 工程里的每个文件：内容和修改时间。 */
function snapshot(root: string, rel = ''): Record<string, string> {
  return Object.assign({}, ...fs.readdirSync(path.join(root, rel), { withFileTypes: true }).map(entry => {
    const child = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return snapshot(root, child);
    const file = path.join(root, child);
    return { [child]: entry.isFile() ? `${sha(fs.readFileSync(file))}@${fs.statSync(file).mtimeMs}` : 'link' };
  }));
}

function run(from: Release | string, project: string, ...args: string[]): { status: number | null; out: string } {
  const [framework, manifest] = typeof from === 'string' ? [from, undefined] : [from.framework, from.manifest];
  const result = spawnSync(process.execPath, [path.join(framework, DEPLOY), '--project-root', project, ...(manifest && !args.includes('--manifest') ? ['--manifest', manifest] : []), ...args], { encoding: 'utf8' });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

/** 被拒绝：说清原因，退出码非零，工程一个字节都没动。 */
function refused(from: Release | string, project: string, reason: RegExp, ...args: string[]): void {
  const before = snapshot(project);
  const result = run(from, project, '--execute', ...args);
  assert.match(result.out, reason);
  assert.equal(result.status, 1, result.out);
  assert.deepEqual(snapshot(project), before, '被拒绝时动了工程');
}

const contentOf = (root: string): Record<string, string> => Object.fromEntries(Object.entries(snapshot(root)).map(([rel, value]) => [rel, value.split('@')[0]]));
const backups = (project: string): string[] => { const dir = path.join(project, '.framework-backup'); return fs.existsSync(dir) ? fs.readdirSync(dir) : []; };

function project(root: string, name = 'app'): string {
  const dir = path.join(root, name);
  put(dir, 'src/a.ts', 'export const a = 1;\n');
  put(dir, 'framework.config.json', '{"project_profile":{"name":"generic"},"materialized_adapters":["claude"]}\n');
  return dir;
}

const cases: Array<{ name: string; run: (root: string) => void | Promise<void> }> = [
  { name: '新装：先看不写，执行后与清单逐字节一致；原样再来不动任何文件', run(root) {
    const r1 = release(root, 'r1');
    const app = project(root);
    const before = snapshot(app);
    const preview = run(r1, app, '--zip', r1.zip);
    assert.equal(preview.status, 0, preview.out);
    assert.match(preview.out, /只是预览，没有改动任何文件/);
    assert.deepEqual(snapshot(app), before);

    const done = run(r1, app, '--execute');
    assert.equal(done.status, 0, done.out);
    assert.match(done.out, /已放好[\s\S]*npm install[\s\S]*framework-init\/SKILL\.md/);
    assert.deepEqual(contentOf(path.join(app, 'framework')), contentOf(r1.framework));
    const after = snapshot(app);
    assert.deepEqual(Object.keys(after).filter(rel => !rel.startsWith('framework/')), Object.keys(before), '新装不该留下备份或暂存');
    for (const rel of Object.keys(before)) assert.equal(after[rel], before[rel], rel);

    const again = run(r1, app, '--execute');
    assert.equal(again.status, 0, again.out);
    assert.match(again.out, /已经是这个构建，内容完整，不用替换/);
    assert.deepEqual(snapshot(app), after);
  } },
  { name: '同一个版本号、内容不同：整个换掉，旧文件不残留，自己的改动留在备份里，换行差异不算改动', run(root) {
    const app = project(root);
    assert.equal(run(release(root, 'r1', { 'skills/old.md': '旧\n' }), app, '--execute').status, 0);
    const dir = path.join(app, 'framework');
    put(dir, 'README.md', fs.readFileSync(path.join(dir, 'README.md'), 'utf8').replace(/\n/g, '\r\n'));
    put(dir, 'profiles/generic/profile.yaml', 'name: generic\n# 我们改过\n');
    put(dir, 'notes.txt', '团队笔记\n');
    put(dir, 'harness/reports/run.json', '{}');
    put(dir, 'harness/node_modules/yaml/index.js', '');
    const before = contentOf(dir);

    const r2 = release(root, 'r2', { 'skills/new.md': '新\n' });
    const preview = run(r2, app);
    assert.match(preview.out, /有 2 个文件改过、删过或多出来：profiles\/generic\/profile\.yaml、notes\.txt\n/);
    assert.match(preview.out, /另有 1 个文件只是换行不同/);
    const done = run(r2, app, '--execute');
    assert.equal(done.status, 0, done.out);
    const { 'harness/node_modules/yaml/index.js': dependency, ...shipped } = contentOf(dir);
    assert.deepEqual(shipped, contentOf(r2.framework));
    assert(dependency && /已沿用装好的依赖/.test(done.out), '依赖声明没变，不该要求重装');
    const [stamp] = backups(app);
    const { 'harness/node_modules/yaml/index.js': moved, ...old } = before;
    assert(moved);
    assert.deepEqual(contentOf(path.join(app, '.framework-backup', stamp!)), Object.fromEntries(Object.entries(old).map(([rel, value]) => [`framework/${rel}`, value])));

    const r3 = run(release(root, 'r3', { 'harness/package.json': '{"dependencies":{"yaml":"3"}}\n' }), app, '--execute');
    assert.match(r3.out, /npm install/);
    assert(!fs.existsSync(path.join(dir, 'harness/node_modules')), '依赖声明变了，不能沿用旧依赖');
  } },
  { name: '已经手工换成同一份：只做工程刷新；新旧混在一起的才重新换干净', run(root) {
    const r1 = release(root, 'r1');
    const app = project(root);
    fs.cpSync(r1.framework, path.join(app, 'framework'), { recursive: true });
    assert.match(run(r1, app, '--execute').out, /不用替换/);
    put(app, 'framework/skills/left-over.md', '旧版本留下的\n');
    const done = run(r1, app, '--execute');
    assert.equal(done.status, 0, done.out);
    assert(!fs.existsSync(path.join(app, 'framework/skills/left-over.md')));
  } },
  { name: '包、清单、ZIP 对不上，或给的是源码仓：不部署，工程原样', run(root) {
    const app = project(root);
    const r1 = release(root, 'r1');
    const r2 = release(root, 'r2');
    refused(r1, app, /不是一对/, '--manifest', r2.manifest);
    refused(r1, app, /ZIP 和同批清单对不上/, '--zip', r2.zip);
    refused(r1.framework, app, /缺少 --manifest/);
    refused(repo, app, /不是发布件。源码仓或 DevKit 要先构建/);
    put(r1.framework, 'agents/shared/extra.mjs', '');
    refused(r1, app, /有清单之外的文件：agents\/shared\/extra\.mjs/);
    fs.rmSync(path.join(r1.framework, 'agents/shared/extra.mjs'));
    put(r1.framework, 'README.md', '被改过\n');
    refused(r1, app, /内容和清单对不上，不能部署：README\.md/);
    refused(release(root, 'r3', { 'skills/../../escape.md': 'x' }), app, /不合法的条目/);
  } },
  { name: '从工程自己的 framework 运行：不替换自己；缺文件时让人从外面重新部署', run(root) {
    const app = project(root);
    assert.equal(run(release(root, 'r1'), app, '--execute').status, 0);
    const own = path.join(app, 'framework');
    const before = snapshot(app);
    const refresh = run(own, app, '--execute');
    assert.equal(refresh.status, 0, refresh.out);
    assert.match(refresh.out, /不替换自己/);
    assert.deepEqual(snapshot(app), before);
    fs.rmSync(path.join(own, 'README.md'));
    refused(own, app, /缺少清单里的 README\.md，不完整/);
  } },
  { name: '换了就用不下去的情况先说清楚：平台或客户端不在包里、任务在跑、目录不是 Maison 的、配置坏了', run(root) {
    const r1 = release(root, 'r1');
    const app = project(root);
    const config = path.join(app, 'framework.config.json');
    const good = fs.readFileSync(config, 'utf8');
    for (const [text, reason] of [
      ['{"project_profile":{"name":"acme"}}', /平台 acme 不在这份发布件里/],
      ['{"project_name":"早先没写平台"}', /平台 hmos-app 不在这份发布件里/],
      ['{"project_profile":{"name":"generic"},"materialized_adapters":["claude","ours"]}', /客户端 ours 不在这份发布件里/],
      ['{ 坏的', /framework\.config\.json.*读不成.*先修好它/],
    ] as const) { fs.writeFileSync(config, text); refused(r1, app, reason); }
    fs.writeFileSync(config, good);

    const lock = 'doc/features/pay/goal-runs/.feature.lock';
    put(app, lock, JSON.stringify({ hostname: os.hostname(), pid: process.pid }));
    refused(r1, app, /还有任务在跑（doc\/features\/pay\/goal-runs\/\.feature\.lock）/);
    put(app, lock, JSON.stringify({ hostname: os.hostname(), pid: 2 ** 30 }));
    assert.equal(run(r1, app).status, 0, '进程已经不在的锁不该拦');

    put(app, 'framework/ours.ts', '// 工程自己的 framework 目录\n');
    refused(r1, app, /不像 Maison 发布件/);
    const linked = project(root, 'linked');
    fs.symlinkSync(path.join(app, 'framework'), path.join(linked, 'framework'), 'junction');
    refused(r1, linked, /framework 是链接或文件/);
  } },
  { name: '备份区是共用的：别人的 next、framework 目录不删、不挪、不当成没换完', run(root) {
    const app = project(root);
    const r1 = release(root, 'r1');
    const r2 = release(root, 'r2');
    const shared = path.join(app, '.framework-backup');
    // 自定义客户端入口的历史备份恰好在 next 下；还有人手工留过整份旧包，甚至连新包也放在旁边
    put(shared, 'manual/next/our-entry.md', '我们的入口\n');
    put(shared, 'manual/framework/harness/harness-runner.ts', '// 手工留的旧包\n');
    put(shared, '2026-01-01-00-00-00Z/next/AGENTS.md', '早先的入口\n');
    for (const name of ['copied', 'mismatched']) {
      fs.cpSync(r1.framework, path.join(shared, name, 'framework'), { recursive: true });
      fs.cpSync(r2.framework, path.join(shared, name, 'next'), { recursive: true });
    }
    put(shared, 'mismatched/init-deploy.unfinished', `${sha('别的包')}\n`);
    const history = snapshot(shared);
    const intact = (when: string): void => {
      const now = snapshot(shared);
      for (const [rel, value] of Object.entries(history)) assert.equal(now[rel], value, `${when}动了 ${rel}`);
    };

    const preview = run(r1, app);
    assert.match(preview.out, /还没有 framework\/[\s\S]*要做的：放入/);
    assert.doesNotMatch(preview.out, /换到一半/);
    for (const [from, when] of [[r1, '新装'], [r2, '替换']] as const) {
      const done = run(from, app, '--execute');
      assert.equal(done.status, 0, done.out);
      assert.deepEqual(contentOf(path.join(app, 'framework')), contentOf(from.framework));
      intact(when);
    }
    assert.equal(backups(app).length, 5, '只该多出替换时留下的那一份');
  } },
  { name: '占用或中途失败：旧目录回到原位；回不去也说明在哪；再执行一次先恢复再换', async run(root) {
    const app = project(root);
    const r1 = release(root, 'r1');
    const r2 = release(root, 'r2');
    assert.equal(run(r1, app, '--execute').status, 0);
    put(app, 'framework/notes.txt', '团队笔记\n');
    put(app, '.framework-backup/manual/next/our-entry.md', '我们的入口\n');
    const before = snapshot(app);
    const deployModule = await new Function('url', 'return import(url)')(require('url').pathToFileURL(path.join(r2.framework, DEPLOY)).href);
    const realFs = require('fs');
    const { renameSync } = realFs;
    const { wait } = Atomics;
    /** 指定的那几次改名一直失败，就像目录被别的程序占着。 */
    const attempt = async (busy: (from: string, to: string) => boolean): Promise<string> => {
      const plan = await deployModule.inspectDeploy({ projectRoot: app, manifestFile: r2.manifest });
      assert.deepEqual([plan.action, plan.blocked], ['replace', []]);
      Atomics.wait = (() => 'timed-out') as typeof Atomics.wait;
      realFs.renameSync = (from: string, to: string) => { if (busy(from, to)) throw Object.assign(new Error('busy'), { code: 'EPERM' }); renameSync(from, to); };
      try { deployModule.deploy(plan); return ''; } catch (error) { return (error as Error).message; }
      finally { realFs.renameSync = renameSync; Atomics.wait = wait; }
    };
    const into = path.join(fs.realpathSync.native(app), 'framework');

    assert.match(await attempt(from => from === into), /正被占用，换不了（EPERM）/);
    assert.deepEqual(snapshot(app), before);
    assert.match(await attempt((from, to) => to === into && path.basename(from) === 'next'), /新目录没放好（EPERM）/);
    assert.deepEqual(snapshot(app), before);

    const unfinished = (): string[] => backups(app).filter(name => name !== 'manual' && fs.existsSync(path.join(app, '.framework-backup', name, 'next')));
    /** 恢复：先说明，再执行一次就换好；旧目录完整留一份，别人的备份不动。 */
    const recovers = (): void => {
      assert(!fs.existsSync(into) && unfinished().length === 1);
      assert.match(run(r2, app).out, /上次换到一半停了/);
      assert(!fs.existsSync(into), '预览不能动手');
      const done = run(r2, app, '--execute');
      assert.equal(done.status, 0, done.out);
      assert.deepEqual(contentOf(into), contentOf(r2.framework));
      const now = snapshot(app);
      assert.equal(now['.framework-backup/manual/next/our-entry.md'], before['.framework-backup/manual/next/our-entry.md']);
      const kept = backups(app).filter(name => now[`.framework-backup/${name}/framework/notes.txt`]);
      assert.equal(kept.length, 1, '旧目录应完整留在一份备份里');
      for (const rel of Object.keys(before).filter(file => file.startsWith('framework/'))) assert.equal(now[`.framework-backup/${kept[0]}/${rel}`], before[rel], rel);
      assert.deepEqual(unfinished(), [], '自己的暂存没有收走');
      assert.match(run(r2, app, '--execute').out, /不用替换/);
    };

    // 旧目录已移走、新目录没放好、旧目录也没能移回
    const stuck = await attempt((_from, to) => to === into);
    assert.match(stuck, /旧目录也没能移回/);
    assert(stuck.includes(path.join('.framework-backup', unfinished()[0]!, 'framework')));
    recovers();

    // 进程在两次改名之间直接没了，没有任何善后
    fs.rmSync(into, { recursive: true });
    const [previous] = backups(app).filter(name => name !== 'manual');
    renameSync(path.join(app, '.framework-backup', previous!, 'framework'), into);
    fs.rmSync(path.join(app, '.framework-backup', previous!), { recursive: true });
    assert.deepEqual(snapshot(app), before);
    put(root, 'crash.cjs', "const fs = require('fs'); const { renameSync } = fs; fs.renameSync = (from, to) => { if (require('path').basename(from) === 'next') process.exit(9); renameSync(from, to); };\n");
    const crashed = spawnSync(process.execPath, ['-r', path.join(root, 'crash.cjs'), path.join(r2.framework, DEPLOY), '--project-root', app, '--manifest', r2.manifest, '--execute'], { encoding: 'utf8' });
    assert.equal(crashed.status, 9, crashed.stderr);
    recovers();
  } },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  const results: UnitCaseResult[] = [];
  for (const test of cases) {
    const endUnitCase = beginUnitCase(test.name);
    if (!endUnitCase) { results.push(discoveryResult(test.name)); continue; }
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'init-deploy-'));
    try { await test.run(root); results.push({ name: test.name, ok: true }); }
    catch (error) { results.push({ name: test.name, ok: false, error: (error as Error).stack }); }
    finally { fs.rmSync(root, { recursive: true, force: true }); endUnitCase(); }
  }
  return results;
}
