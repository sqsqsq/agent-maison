import { spawnSync } from 'child_process';
import * as path from 'path';
import type { ProfileCodingHost } from '../../../harness/profile-host-loader';
import { readModules } from './project-structure';

const entryOf = (projectRoot: string, module: { path: string }): string => path.join(projectRoot, module.path, 'index.cjs');

export const profileCodingHost: ProfileCodingHost = {
  sourceFileSuffixes: ['.cjs'],
  // 早期阶段流程的接口，本版不调用，但必须存在。
  runStructureChecks: () => [],
  runTraceabilityChecks: () => [],
  checkCodingCompile: () => [],
  /** 本平台的“编译”是语法检查。真实平台在这里调用自己的工具链，如实返回命令和退出码。 */
  compileProject(ctx) {
    const runs = readModules(ctx.projectRoot).map(module => spawnSync(process.execPath, ['--check', entryOf(ctx.projectRoot, module)], { encoding: 'utf8' }));
    const exitCode = runs.some(run => run.status !== 0) ? 1 : 0;
    return {
      checks: [{ id: 'coding_compile', category: 'structure', severity: 'BLOCKER', status: exitCode ? 'FAIL' : 'PASS',
        description: 'acme 编译', details: runs.map(run => run.stderr).join(''), suggestion: '按报错位置改源码后重新编译' }],
      execution: { executed: true, exitCode, command: 'acme-compile' },
    };
  },
};
