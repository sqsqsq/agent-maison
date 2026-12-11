import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache, featureDeviceTestPaths, hylyreDerivedPlanPath } from '../../config';
import { deriveChangeUnitFeatureId } from '../../scripts/utils/change-unit-path';
import { changeUnitMappingIssues } from '../../scripts/utils/change-unit-feature-projection';
import type { ChangeUnitArtifact } from '../../scripts/utils/change-unit-model';
import { runUnitCases } from '../utils/unit-cases';

function writeFile(root: string, rel: string, content: string): void {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, content, 'utf-8');
}

function mkProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-eff-t2-'));
  clearFrameworkConfigCache();
  return root;
}

export function runAll() {
  return runUnitCases([{
    name: '媒体库候选使用实际 CU 的测试位置，拒绝根工作区与相邻 CU 的同名计划，并兼容旧单 Feature 读路径',
    run: () => {
      const root = mkProject();
      try {
        const unit = { blueprint_id: 'media-library', change_unit_id: 'watch-history', target_predicates: [{ predicate_id: 'history-retained' }], provides: [], design_refs: [] } as unknown as ChangeUnitArtifact;
        const feature = deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id);
        const own = featureDeviceTestPaths(root, feature);
        const foreign = featureDeviceTestPaths(root, deriveChangeUnitFeatureId(unit.blueprint_id, 'library-downloads'));
        const blueprint = featureDeviceTestPaths(root, unit.blueprint_id);
        const check = (file: string, phase: 'plan' | 'ut' = 'plan') => changeUnitMappingIssues(root, { predicate_mappings: [{
          predicate_id: 'history-retained', implementation_refs: ['planned:src/media.ts'], test_refs: ['planned:' + path.relative(root, file).replace(/\\/g, '/')],
        }] }, unit, phase);
        assert.deepStrictEqual(check(own.stableDerivedPlan, 'ut'), []);
        assert.deepStrictEqual(check(own.topPlan.canonicalPath), []);
        for (const misplaced of [blueprint.stableDerivedPlan, foreign.stableDerivedPlan, hylyreDerivedPlanPath(own.reportsDir, 'hypium-run')]) {
          assert.match(check(misplaced)[0].message, /watch-history.*test-plan\.hylyre\.md/);
        }
        const previous = path.join(root, 'doc/features/legacy-media/test-plan.md');
        writeFile(root, path.relative(root, previous), '# legacy');
        assert.strictEqual(featureDeviceTestPaths(root, 'legacy-media').topPlan.actualPath, previous);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  }]);
}
