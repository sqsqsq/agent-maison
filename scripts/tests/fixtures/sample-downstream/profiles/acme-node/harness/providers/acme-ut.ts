import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { RequestCheckContext } from '../../../../harness/scripts/utils/types';

export const provider = { id: 'acme-ut', capability: 'ut.run', exports: ['runRequestTests'] };

/** 只跑请求点名的测试文件，逐例计数取自测试工具的原始输出。 */
export function runRequestTests(ctx: RequestCheckContext) {
  const files = ctx.request.targets.tests.map(file => path.join(ctx.projectRoot, file));
  const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], { cwd: ctx.projectRoot, encoding: 'utf8' });
  fs.writeFileSync(path.join(ctx.reportDir, 'acme-ut.log'), run.stdout + run.stderr);
  const count = (key: string): number => Number(new RegExp(`# ${key} (\\d+)`).exec(run.stdout)?.[1] ?? 0);
  return { executed: run.status !== null, total: count('tests'), failed: count('fail'), checks: [], evidence_paths: ['acme-ut.log'] };
}
