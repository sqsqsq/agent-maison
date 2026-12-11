import { runUnitCases } from '../utils/unit-cases';
// ============================================================================
// pass-snapshot.unit.test.ts — trust 命名空间存留能力
// 【pass snapshot 机制已整体退役 · runner-owned-machine-facts】旧 36 例（classify/
// take/diff/cache/anchor/binding/integrity/环A 等）随机制删除；本套件只钉存留职责：
// 路径安全 helper。
// deleteRunTrustState/isValidRunIdBasename 的契约由 trust-lifecycle 套件承载。
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertNoLinkInChain,
} from '../../scripts/utils/pass-snapshot';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

interface Env {
  root: string;
  restore: () => void;
}

function setupEnv(): Env {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pass-snap-'));
  const previousDir = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'trust');
  return {
    root,
    restore: () => {
      if (previousDir === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
      else process.env.MAISON_GOAL_CHECKPOINT_DIR = previousDir;
    },
  };
}

const cases: Array<{ name: string; run: () => void }> = [
  {
    name: 'path: assertNoLinkInChain 对域外目标 fail-closed',
    run: () => {
      const env = setupEnv();
      try {
        const root = path.join(env.root, 'trust');
        fs.mkdirSync(root, { recursive: true });
        let threw = false;
        try {
          assertNoLinkInChain(path.join(env.root, 'outside.txt'), root);
        } catch { threw = true; }
        if (!threw) throw new Error('域外目标未抛错');
      } finally { env.restore(); }
    },
  },
];

export function runAll(): UnitCaseResult[] {
  return runUnitCases(cases);
}

if (require.main === module) {
  const result = runAll();
  for (const item of result) console.log(item.ok ? `PASS ${item.name}` : `FAIL ${item.name}: ${item.error}`);
  process.exit(result.every(item => item.ok) ? 0 : 1);
}
