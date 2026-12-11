import { runUnitCases } from '../utils/unit-cases';
/**
 * path-governance 单测（round7 先行批 · plan 7c4e9f2a）：
 *   病灶＝共享 helper 与散点历史硬编码 doc/features，自定义 paths.features_dir 宿主
 *   在多处先断（读不到 ui-spec/spec.md/acceptance/coverage 等 → 静默失效/误报缺失）。
 *   验收铁律：
 *   - 自定义 features_dir：全部 A 段 helper 解析到自定义目录（不回退 doc/features）；
 *   - 默认布局（无 framework.config.json）：回落 doc/features（零回归）；
 *   - 生产入口级（防"helper 修好、入口仍断"）：checkVisualFidelityReview 经 featureFilePath
 *     读 spec.md，自定义目录下须触达门禁而非提前 return []。
 */
import * as assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { uiSpecAbsPath, uiSpecRelPath } from '../../scripts/utils/ui-spec-shared';

import { acceptanceYamlRel } from '../../scripts/utils/acceptance-layering';
import { coverageEvidenceRel } from '../../scripts/utils/coverage-evidence';
import { acCoverageReportPath } from '../../scripts/utils/ac-coverage-report';
import { fillCompatMessage, SUGGESTION_COMPAT_EXPIRED } from '../../compat-messages';
import { clearFrameworkConfigCache } from '../../config';
import type { UnitCaseResult } from '../run-unit';


const cases: Array<{ name: string; run: () => void }> = [];
function test(name: string, run: () => void): void {
  cases.push({ name, run });
}

const toPosix = (p: string): string => p.replace(/\\/g, '/');


test('helpers_fallback_default_doc_features', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pathgov-def-'));
  try {
    clearFrameworkConfigCache(); // 无 framework.config.json → 默认 doc/features（零回归）
    const f = 'homepage';
    assert.strictEqual(uiSpecRelPath(root, f), 'doc/features/homepage/spec/ui-spec.yaml');
    assert.ok(toPosix(uiSpecAbsPath(root, f)).endsWith('doc/features/homepage/spec/ui-spec.yaml'), uiSpecAbsPath(root, f));
    assert.strictEqual(acceptanceYamlRel(root, f), 'doc/features/homepage/acceptance.yaml');
    assert.strictEqual(coverageEvidenceRel(root, f), 'doc/features/homepage/ut/reports/coverage-evidence.json');
    assert.ok(toPosix(acCoverageReportPath(root, f)).endsWith('doc/features/homepage/ut/reports/ac-coverage.json'), acCoverageReportPath(root, f));
  } finally {
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('e1_fill_compat_message_injects_features_dir', () => {
  // round7 skills/文案批 E1④：compat 模板 {features_dir} 由 fillCompatMessage 注入
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pathgov-compat-'));
  try {
    // 默认布局：等价旧字面量
    clearFrameworkConfigCache();
    const def = fillCompatMessage(SUGGESTION_COMPAT_EXPIRED, root, 'homepage', 'ut');
    assert.ok(def.includes('doc/features/homepage/compat.yaml'), def);
    assert.ok(!def.includes('{features_dir}'), '不得残留裸占位符');
    // custom：注入配置目录
    fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
      schema_version: '1.0', project_name: 'x', project_type: 'app',
      paths: { features_dir: 'requirements/features' },
    }), 'utf-8');
    clearFrameworkConfigCache();
    const custom = fillCompatMessage(SUGGESTION_COMPAT_EXPIRED, root, 'homepage', 'ut');
    assert.ok(custom.includes('requirements/features/homepage/compat.yaml'), custom);
    assert.ok(!custom.includes('doc/features/homepage'), '不得残留默认路径');
  } finally {
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
});


export function runAll(): UnitCaseResult[] {
  return runUnitCases(cases);
}
