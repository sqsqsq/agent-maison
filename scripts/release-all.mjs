#!/usr/bin/env node
// release-all.mjs — 官方发布入口：公共构建链（release-build.mjs）加 DevKit 与 plan 发布门禁。官方专用，不随 DevKit 发出。
//
// 在研 plan 含未完成 todo 时开跑前即拦下；落 dist/ 前再核一次，期间新增的待办同样拦住。
// Framework 与 DevKit 两件都通过才一起落 dist/。
// 用法（仓库根）：npm run release:all
import path from 'path';
import { fileURLToPath } from 'url';
import { readVersion, REPO_ROOT, runReleaseCli, stepRunner } from './release-build.mjs';

/**
 * 从同一来源打 DevKit，再拿它当下游独立开发、构建一次；framework 是同批的官方 ZIP。候选构建共用。
 * @param {{ root: string, run: ReturnType<typeof stepRunner>, outDir: string, framework: string }} options
 * @returns {string} 产物名（不含扩展名）
 */
export function buildDevkit({ root, run, outDir, framework }) {
  const name = `framework-devkit-${readVersion(root)}`;
  const file = type => path.join(outDir, `${name}.${type}`);
  run(process.execPath, ['scripts/pack-devkit.mjs', '--out', outDir], root);
  run(process.execPath, ['scripts/verify-devkit.mjs', '--zip', file('zip'), '--manifest', file('manifest.json'), '--framework', framework], root);
  return name;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const run = stepRunner('release:all');
  const planGate = () => run(process.execPath, ['scripts/check-plan-version.mjs', '--release'], REPO_ROOT);
  runReleaseCli({
    beforeTest: planGate,
    beforePromote: outDir => {
      const devkit = buildDevkit({ root: REPO_ROOT, run, outDir, framework: path.join(outDir, `framework-${readVersion(REPO_ROOT)}.zip`) });
      planGate();
      return [devkit];
    },
  });
}
