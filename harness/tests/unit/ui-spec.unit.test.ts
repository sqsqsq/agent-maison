import { beginUnitCase } from '../utils/unit-cases';
// ============================================================================
// ui-spec.unit.test.ts — ui-spec 结构守门 + CIEDE2000 回归
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { clearFrameworkConfigCache } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';



import { loadUiSpecFileWithShapeIssues } from '../../scripts/utils/ui-spec-shared';
import { asArray, takeArray } from '../../scripts/utils/shape-guards';
import type { CheckContext, PhaseRuleSpec } from '../../scripts/utils/types';
import { DEFAULT_LAYOUT } from '../utils/layout-test-helper';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function stubPhaseRule(): PhaseRuleSpec {
  return {
    phase: 'spec',
    structure_checks: {
      ui_spec_structure: { description: 'ui-spec structure' },
      ui_spec_fidelity_gate: { description: 'ui-spec fidelity gate' },
    },
  } as unknown as PhaseRuleSpec;
}

function baseCtx(root: string, o: Partial<CheckContext> = {}): CheckContext {
  clearFrameworkConfigCache();
  const fw = JSON.parse(fs.readFileSync(path.join(root, 'framework.config.json'), 'utf-8'));
  const resolvedProfile = loadResolvedProfile(root, fw);
  return {
    phase: 'spec',
    feature: 'bank-card',
    projectRoot: root,
    frameworkRoot: DEFAULT_LAYOUT.frameworkRoot,
    frameworkRel: DEFAULT_LAYOUT.frameworkRel,
    harnessRoot: path.join(DEFAULT_LAYOUT.frameworkRoot, 'harness'),
    layoutKind: DEFAULT_LAYOUT.kind,
    phaseRule: stubPhaseRule(),
    featureSpec: { feature: 'bank-card' },
    resolvedProfile,
    ...o,
  };
}

function prdNewOrChanged(): string {
  return [
    '```yaml',
    'ui_change: new_or_changed',
    'visual_handoff:',
    '  kind: screenshot_pack',
    '  authoritative_refs:',
    '    - id: home',
    '      path: doc/features/bank-card/spec/assets/ref.png',
    '```',
  ].join('\n');
}

function validUiSpec(): string {
  return [
    'schema_version: "1.0"',
    'verified: verified',
    'verified_method: vl_multimodal',
    'screens:',
    '  - id: home',
    '    priority: P0',
    '    root:',
    '      type: navigation_frame',
    '      order: 0',
    '      children:',
    '        - id: hint_text',
    '          type: content_display',
    '          order: 0',
    '          text: "支持 100 家银行"',
    '          bbox: [0.1, 0.1, 0.8, 0.05]',
    'tokens:',
    '  brand.cmb:',
    '    kind: color',
    '    value: "#C7000B"',
    'assets:',
    '  - key: bank_logo',
    '    acquisition: crop',
    '    resolved_path: doc/features/bank-card/spec/assets/logo.png',
    '    placeholder: false',
  ].join('\n');
}

function mkProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-spec-unit-'));
  fs.mkdirSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'assets'), { recursive: true });
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
    schema_version: '1.0',
    project_name: 'demo',
    project_type: 'app',
    project_profile: { name: 'hmos-app' },
    agent_adapter: 'cursor',
    architecture: {
      outer_layers: [{ id: '01-Product', can_depend_on: [], intra_layer_deps: 'forbid' }],
      module_inner_layers: ['shared', 'data', 'domain', 'presentation'],
      inner_dependency_direction: 'upward',
      cross_module_exports_file: 'index.ets',
    },
    paths: { features_dir: 'doc/features' },
  }), 'utf-8');
  fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'assets', 'logo.png'), 'x');
  return root;
}

export function runAll(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];
  const run = (name: string, fn: () => void) => {
    const endUnitCase = beginUnitCase(name);
    if (!endUnitCase) return;
    try {
      fn();
      results.push({ name, ok: true });
    } catch (e) {
      results.push({ name, ok: false, error: (e as Error).message });
    } finally { endUnitCase(); }
  };

  // ==========================================================================
  // P0-2（plan d9b4f7e2）形状防崩溃 fixture 矩阵：{} / "" / 嵌套 dict / parse-null
  // 断言三件事：零 throw、结构化 FAIL（shape: 前缀）、非法形状不得静默 PASS。
  // ==========================================================================

  run('P0-2 shape: loadUiSpecFileWithShapeIssues 归一化后 doc 全字段可安全迭代', () => {
    const root = mkProject();
    try {
      const abs = path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml');
      fs.writeFileSync(abs, ['screens: ""', 'tokens: []', 'assets: { a: 1 }', 'global_elements: "x"'].join('\n'));
      const loaded = loadUiSpecFileWithShapeIssues(abs);
      if (!loaded) throw new Error('expect doc');
      if (!Array.isArray(loaded.doc.assets) || !Array.isArray(loaded.doc.screens)) throw new Error('normalize failed');
      if (!Array.isArray(loaded.doc.global_elements)) throw new Error('global_elements normalize failed');
      if (loaded.shapeIssues.length < 4) throw new Error(`expect ≥4 shape issues got ${loaded.shapeIssues.length}: ${loaded.shapeIssues.join(' | ')}`);
      // 崩溃回归：归一化后 collectAllComponentNodes 等迭代面零 throw
      for (const a of loaded.doc.assets) void a;
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('P0-2 shape: 根节点解析为 null/标量 → loadUiSpecFile 返回 null（既有契约不变）', () => {
    const root = mkProject();
    try {
      const abs = path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml');
      fs.writeFileSync(abs, '"just a string"');
      if (loadUiSpecFileWithShapeIssues(abs) !== null) throw new Error('scalar root must load as null');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('P0-2 asArray/takeArray 契约：非数组真值归空 + 留痕；缺失不留痕', () => {
    if (asArray(undefined).length !== 0 || asArray('').length !== 0 || asArray({ a: 1 }).length !== 0) {
      throw new Error('asArray must coerce non-arrays to []');
    }
    if (asArray([1, 2]).length !== 2) throw new Error('asArray must pass arrays through');
    const missIssues: string[] = [];
    takeArray(undefined, 'f', missIssues);
    takeArray(null, 'f', missIssues);
    if (missIssues.length > 0) throw new Error('missing fields must not record shape issues');
    const shapeIssues: string[] = [];
    takeArray({}, 'contracts.modules', shapeIssues);
    if (shapeIssues.length !== 1 || !/contracts\.modules/.test(shapeIssues[0])) throw new Error(`takeArray must record: ${shapeIssues.join('|')}`);
  });


  // ==========================================================================
  // plan e6b3f8d2 t3⑤：产品组件所有权硬地板五态回归
  // --------------------------------------------------------------------------
  // 撤销强制 Maison UI kit 后，盲档结构地板改由既有产品组件链承接：
  //   ui-spec P0 节点 → visual-parity.contract_component → contracts.components
  //   → contracts.files。这三项**不受 visual_parity_enforcement 降级**；
  //   assets/tokens 等视觉质量项照旧遵守档位。
  // ==========================================================================
  const ownershipUiSpec = (): string => [
    'schema_version: "1.0"',
    'verified: human_confirmed',
    'verified_method: human_gate',
    'screens:',
    '  - id: home',
    '    priority: P0',
    '    root:',
    '      type: navigation_frame',
    '      order: 0',
    '      children:',
    '        - id: hint_text',
    '          type: content_display',
    '          order: 0',
    '          text: "支持 100 家银行"',
    '          bbox: [0.1, 0.1, 0.8, 0.05]',
    '  - id: help',
    '    priority: P1',
    '    root:',
    '      type: content_display',
    '      order: 0',
    '      children:',
    '        - id: help_text',
    '          type: content_display',
    '          order: 0',
    '          text: "帮助"',
    'tokens: {}',
    'assets: []',
  ].join('\n');

  /** 完整所有权链（P0 节点 → contract_component → contracts.components/files） */
  const ownershipCtx = (
    root: string,
    opts: {
      enforcement?: 'off' | 'warn' | 'reachable' | 'strict';
      vpYaml?: string | null;
      components?: Array<{ name: string; file: string }>;
      files?: string[];
    },
  ): CheckContext => {
    const featureDir = path.join(root, 'doc', 'features', 'bank-card');
    fs.mkdirSync(path.join(featureDir, 'plan'), { recursive: true });
    fs.writeFileSync(path.join(featureDir, 'spec', 'spec.md'), prdNewOrChanged());
    fs.writeFileSync(path.join(featureDir, 'spec', 'ui-spec.yaml'), ownershipUiSpec());
    if (opts.vpYaml !== null) {
      fs.writeFileSync(
        path.join(featureDir, 'plan', 'visual-parity.yaml'),
        // 注意：collectP0ComponentNodeIds 的既有语义把**屏 id 本身**也算 P0 节点，
        // 故完整映射须同时覆盖 home 与 hint_text（本轮只改严重度，不改覆盖集）。
        opts.vpYaml ?? [
          'mappings:',
          '  assets: []',
          '  tokens: []',
          '  components:',
          '    - ui_spec_node_id: home',
          '      contract_component: HomePage',
          '    - ui_spec_node_id: hint_text',
          '      contract_component: HintText',
        ].join('\n'),
      );
    }
    return baseCtx(root, {
      phase: 'plan',
      phaseRule: {
        phase: 'plan',
        structure_checks: { visual_parity_coverage: { description: 'vp coverage' } },
      } as unknown as PhaseRuleSpec,
      ...(opts.enforcement ? { visualParityEnforcement: opts.enforcement } : {}),
      featureSpec: {
        feature: 'bank-card',
        contracts: {
          components: opts.components ?? [
            { name: 'HomePage', file: 'app/feature/HomePage.ets' },
            { name: 'HintText', file: 'app/feature/HintText.ets' },
          ],
          files: opts.files ?? ['app/feature/HomePage.ets', 'app/feature/HintText.ets'],
        },
      } as unknown as CheckContext['featureSpec'],
    });
  };

  return results;
}
