// 发布命令接线夹具：在临时 Git 仓放一棵最小开发树，执行真实入口与真实干净树判定；
// 根全量、plan 门禁、打包、校验和冒烟换成记录调用的替身。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const realScripts = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const version = '9.9.9';

/**
 * @param {string} gitRoot 空的临时目录，作为 Git 仓根
 * @param {string} command 待执行的 npm script 命令
 * @param {{ tree?: string, copy: string[], stubs: Record<string, string | string[]>, fail?: string, tracked?: Record<string, string>, untracked?: string[] }} options
 *   tree：开发树相对 Git 仓根的路径；copy：从真实 scripts/ 拷入的文件；stubs：步骤名 → 替身脚本，打包类再带产物前缀；
 *   fail：令该步骤非零退出；tracked：另外入库的文件；untracked：提交后再写入的文件，都相对 Git 仓根
 */
export function runReleaseCommand(gitRoot, command, { tree = '.', copy, stubs, fail, tracked = {}, untracked = [] }) {
  const root = path.join(gitRoot, tree);
  const log = path.join(gitRoot, 'calls.jsonl');
  const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, value); };
  const stub = (step, body = '') => `import fs from 'fs';import path from 'path';
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ step: '${step}', args: process.argv.slice(2), cwd: process.cwd() }) + '\\n');
if (${step === fail}) process.exit(1);
${body}`;

  write(path.join(gitRoot, '.gitignore'), 'node_modules/\ndist/\ncalls.jsonl\n');
  write(path.join(root, 'package.json'), JSON.stringify({ version }));
  write(path.join(root, 'README.md'), 'fixture\n');
  for (const file of copy) write(path.join(root, 'scripts', file), fs.readFileSync(path.join(realScripts, file)));
  for (const file of ['ts-node/dist/bin.js', 'typescript/bin/tsc']) write(path.join(root, 'harness/node_modules', file), '');
  write(path.join(gitRoot, 'npm.mjs'), stub('full'));
  for (const [step, entry] of Object.entries({ pack: ['pack-release.mjs', 'framework'], ...stubs })) {
    const [file, artifact] = [entry].flat();
    write(path.join(root, 'scripts', file), stub(step, artifact && `const out = process.argv[process.argv.indexOf('--out') + 1];
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, '${artifact}-${version}.zip'), 'fixture-zip');
fs.writeFileSync(path.join(out, '${artifact}-${version}.manifest.json'), ${JSON.stringify(JSON.stringify({ sha256: createHash('sha256').update('fixture-zip').digest('hex') }))});`));
  }
  for (const [file, content] of Object.entries(tracked)) write(path.join(gitRoot, file), content);

  const git = (...args) => { const r = spawnSync('git', args, { cwd: gitRoot, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  git('init', '-q'); git('add', '-A');
  git('-c', 'user.name=fixture', '-c', 'user.email=fixture@test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture');
  for (const file of untracked) write(path.join(gitRoot, file), 'untracked\n');

  const result = spawnSync(command, { cwd: root, encoding: 'utf8', shell: true, env: { ...process.env, npm_execpath: path.join(gitRoot, 'npm.mjs') } });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : [];
  return { root, calls, steps: calls.map(call => call.step), status: result.status, output: result.stdout + result.stderr };
}
