import { beginUnitCase } from '../utils/unit-cases';
// ============================================================================
// visual-fidelity.unit.test.ts — 视觉保真 review 修复回归
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';

import { clearFrameworkConfigCache } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';
import { checkUiSpecFidelityGate } from '../../../profiles/hmos-app/harness/spec-ui-spec-check';
import {
  __testing_setVisualDiffOcrFn,
  checkVisualDiff,
  isTierDowngradedResidual,
  validateVisualDiffJson,
  hashScreenshotFile,
  type VisualDiffScreenEntry,
  type VisualDiffStructuredPayload,
} from '../../../profiles/hmos-app/harness/visual-diff-check';
import { appendVisualRound, evaluateVisualRound, visualRoundsLedgerPath } from '../../scripts/utils/visual-rounds-ledger';
import { buildVisualDiffMdBody, captureVisualDiff, collectDuplicateHashGroups, mergeCapturedScreenEntry, mergeVisualDiffReports, resolveShotPaths, sanitizeVisualDiffScreenSlug } from '../../../profiles/hmos-app/harness/visual-diff-capture';
import {
  classifyCompareReference,
  cropAssetFromBbox,
  computeHistogramSimilarity,
  isJimpAvailable,
  readImageDimensions,
  resolveCompareReference,
  sampleColorFromBbox,
  splitMustHaveByTopSlice,
} from '../../../profiles/hmos-app/harness/image-toolkit';
import {
  buildVisualProviderReviewPrompt,
  collectReviewTargets,
  validateVisualProviderReviewPayload,
} from '../../../profiles/hmos-app/harness/visual-provider-review';
import { buildCapabilityBlock } from '../../scripts/goal-phase-runtime';
import { deriveVisualDebt } from '../../scripts/utils/visual-debt';
import { collectUiSpecGateConfirmedScreens } from '../../../profiles/hmos-app/harness/ui-spec-gate';
import {
  loadVisualParityMappings,
  computeStructureSequenceScore,
  mappedComponentSequenceForScreen,
  mappingCoverageForScreen,
} from '../../../profiles/hmos-app/harness/visual-structure-parity';
import {
  buildAuthoritativeRefImageIndex,
  resolveRefSourceImage,
} from '../../../profiles/hmos-app/harness/authoritative-ref-images';
import { checkAssetAcquisition } from '../../../profiles/hmos-app/harness/asset-acquisition';
import { checkFidelityGovernance } from '../../../profiles/hmos-app/harness/fidelity-governance-check';
import { resolveHarnessFidelityContextFields } from '../../harness-runner';
import { checkBlindCropProhibition, maybeWriteAssetRequest } from '../../scripts/check-spec';
import { initializeFidelityRouting } from '../../scripts/utils/goal-preflight';
import { checkCaptureCompleteness, checkCaptureStyleFields } from '../../../profiles/hmos-app/harness/capture-completeness-check';
import { checkAssetManifest } from '../../../profiles/hmos-app/harness/asset-manifest-check';
import { collectSemanticColorBindingIssues, collectVariantParityIssues, hasSolidButtonBackground } from '../../../profiles/hmos-app/harness/visual-parity-backstop';
import { extractStructBody, scanStructResourceRefs, collectResourceRefsInActiveCode } from '../../../profiles/hmos-app/harness/source-ref-scan';
import { loadUiSpecFile, uiSpecAbsPath } from '../../../harness/scripts/utils/ui-spec-shared';
import {
  detectPixel1to1Intent,
  detectDesiredFidelity,
  detectAcceptanceStrictness,
  detectAssetAcquisitionIntent,
  resolveFidelityRoutingDecision,
  deriveEffectiveAdapterImageInput,
  isHardPixelContract,
  fidelityRatchetSeverity,
  clampFidelityByCapability,
  resolveEffectiveFidelityContext,
  isPixel1to1,
  fidelityRatchetFailOrWarn,
  detectUiRelevantRequirement,
  discoverReferenceImagesForOcrPrescan,
  loadProfileOcrToolkit,
  probeProfileOcrAvailable,
  resolveOcrAvailableForRun,
} from '../../scripts/utils/fidelity-shared';
import { writeLocalConfig } from '../../scripts/utils/framework-local-config';
import { VISION_CANARY_PROBE_VERSION } from '../../scripts/utils/vision-canary';
import { validateUiSpecSchema, BUTTON_VARIANT_ENUM, ALIGN_ENUM } from '../../../profiles/hmos-app/harness/ui-spec-schema-validate';
import type { OcrResult } from '../../../profiles/hmos-app/harness/ocr-toolkit';
import type { CheckContext, PhaseRuleSpec } from '../../scripts/utils/types';
import { MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV, MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV } from '../../scripts/utils/phase-state';
import { DEFAULT_LAYOUT } from '../utils/layout-test-helper';
import { bindChannelEvidence, loadVisualScreenVerdicts, visualGateAllowsEvidence } from '../../scripts/utils/execution-channel-evidence';
import { __testing_checkChannelEvidenceObligation } from '../../scripts/check-testing';
import { buildSummaryBlockers } from '../../scripts/utils/summary-blockers';
import { classifyFailureKind } from '../../scripts/utils/goal-failure-classifier';
import { buildSummaryRepairCandidates } from '../../scripts/utils/repair-candidates';
import { checkRenderVisibilityCalibrate } from '../../../profiles/hmos-app/harness/render-visibility';
// P3-T5：三条 3.0.0 假 PASS 向量各自的既有责任门（复用既有判据与反例形态，不新造门）
import { evaluateChannelDerivedCoverage } from '../../scripts/utils/derived-hylyre-plan';
import { scanBehaviorSwitches } from '../../scripts/utils/behavior-switch-scan';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function stubPhaseRule(): PhaseRuleSpec {
  return {
    phase: 'spec',
    structure_checks: {
      ui_spec_fidelity_gate: { description: 'gate' },
      visual_diff: { description: 'visual diff' },
      asset_acquisition: { description: 'asset acquisition' },
    },
  } as unknown as PhaseRuleSpec;
}

function baseCtx(root: string, o: Partial<CheckContext> = {}): CheckContext {
  clearFrameworkConfigCache();
  const fw = JSON.parse(fs.readFileSync(path.join(root, 'framework.config.json'), 'utf-8'));
  const resolvedProfile = loadResolvedProfile(root, fw);
  const ctx: CheckContext = {
    phase: 'testing',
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
  // plan f6b2d9a4 P0-1 契约更新：本套件既有用例回归的是 pixel **硬门禁**行为——
  // pixel 夹具未显式给 strictness 时默认 hard（等价旧行为）；best_effort 新行为
  // （质量缺口记债不抬升）由本套件新增的专用反例覆盖。
  if (ctx.fidelityTarget === 'pixel_1to1' && !('acceptanceStrictness' in o)) {
    ctx.acceptanceStrictness = 'hard';
  }
  return ctx;
}

function mkProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-unit-'));
  fs.mkdirSync(path.join(root, 'doc', 'features', 'bank-card', 'spec'), { recursive: true });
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
  return root;
}

function writeMinimalColorPng(outPath: string, w: number, h: number, rgba: number): void {
  if (!isJimpAvailable()) throw new Error('jimp required for png fixture');
  const harnessRoot = path.resolve(__dirname, '../..');
  const r = spawnSync(process.execPath, ['-e', `
    const Jimp=require('jimp');
    new Jimp(${w}, ${h}, ${rgba}).writeAsync(${JSON.stringify(outPath)}).then(()=>process.exit(0)).catch(e=>{console.error(e);process.exit(1);});
  `], { encoding: 'utf-8', cwd: harnessRoot });
  if (r.status !== 0) throw new Error(r.stderr || r.stdout || 'png gen failed');
}

function writeMinimalRedPng(outPath: string, w = 40, h = 40): void {
  writeMinimalColorPng(outPath, w, h, 0xff0000ff);
}

/**
 * plan b3d7e5a1 T5：只写 PNG 头（签名 + IHDR）的尺寸夹具——readImageDimensions 只读文件头，
 * 不依赖 jimp；用于参考图/视口尺寸兼容性前置门的回归。
 */
function writeHeaderOnlyPng(outPath: string, w: number, h: number): void {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(25);
  ihdr.writeUInt32BE(13, 0);
  ihdr.write('IHDR', 4, 'ascii');
  ihdr.writeUInt32BE(w, 8);
  ihdr.writeUInt32BE(h, 12);
  ihdr[16] = 8; ihdr[17] = 6; ihdr[18] = 0; ihdr[19] = 0; ihdr[20] = 0;
  ihdr.writeUInt32BE(0, 21);
  const iend = Buffer.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82]);
  fs.writeFileSync(outPath, Buffer.concat([sig, ihdr, iend]));
}

function executeCases(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];
  // plan 07a41ec6 T10③：无 delegated 视觉 provider 时 region_attest / critic 回执类证明按 SKIP 处理。
  // 本套件校验的是这些证明在 **provider 在场** 时的判据，故整套声明一个测试 provider（名字刻意不与任何回执 adapter 相同）。
  const prevProviderAdapter = process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
  const prevProviderModel = process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
  process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV] = 'test-delegated-provider';
  process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV] = 'test-model';
  const restoreProviderEnv = (): void => {
    if (prevProviderAdapter === undefined) delete process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
    else process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV] = prevProviderAdapter;
    if (prevProviderModel === undefined) delete process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
    else process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV] = prevProviderModel;
  };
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

  run('gate_collect_x_markers', () => {
    const s = collectUiSpecGateConfirmedScreens('- [x] home\n| bank-list | ok | [x] |');
    if (!s.has('home') || !s.has('bank-list')) throw new Error(String([...s]));
  });

  run('gate_legacy_human_confirmed_is_unverified_even_with_x', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const specMd = ['```yaml', 'ui_change: new_or_changed', '```', '', '- [x] home'].join('\n');
      const r = checkUiSpecFidelityGate(baseCtx(root), specMd);
      const hit = r.find((x: { id: string; status: string }) => x.id === 'ui_spec_fidelity_gate' && x.status === 'FAIL');
      if (!hit || !/legacy 人签无 gate 权重/.test(hit.details ?? '')) throw new Error(JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Legacy human-confirmation bytes are inert in every execution mode.
  run('ui_spec_human_confirmed_never_closes_hard_gate', () => {
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'verified_method: human_gate',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      // Even a legacy [x] marker cannot replace current machine evidence.
      const specMd = ['```yaml', 'ui_change: new_or_changed', 'fidelity_target: pixel_1to1', '```', '', '- [x] home'].join('\n');
      const r = checkUiSpecFidelityGate(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find((x: { id: string; severity?: string; status: string }) =>
        x.id === 'ui_spec_fidelity_gate' && x.status === 'FAIL' && x.severity === 'BLOCKER');
      if (!hit || !/legacy 人签无 gate 权重/.test(hit.details ?? '')) {
        throw new Error('legacy human_confirmed 不得闭合 hard gate：' + JSON.stringify(r));
      }
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // plan 8d2b4f60 D1/D2/D7：能力=本 run probe 金丝雀，证据=材料寻址的 1.1 refs 回执；
  // capability receipt / invoke_id 等值 / 事件锚已删除，旧 attestation/policy 文件不参与。
  run('ui_spec_vl_sign_run_probe_plus_material_refs_and_legacy_ledgers_ignored', () => {
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    process.env.MAISON_GOAL_RUN_ID = 'runx';
    process.env.MAISON_GOAL_ATTEMPT = 'i2';
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const crp = require('../../scripts/utils/critic-receipt-producer') as typeof import('../../scripts/utils/critic-receipt-producer');
      const featureAbs = path.join(root, 'doc', 'features', 'bank-card');
      const uiSpecAbs = path.join(featureAbs, 'spec', 'ui-spec.yaml');
      fs.writeFileSync(uiSpecAbs, [
        'schema_version: "1.0"',
        'verified: verified',
        'verified_method: vl_multimodal',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      // authoritative ref 图 + spec.md（chain 从磁盘 loadSpecMarkdown 重算 refs）
      const refAbs = path.join(featureAbs, 'spec', 'reference', 'home.png');
      fs.mkdirSync(path.dirname(refAbs), { recursive: true });
      writeMinimalRedPng(refAbs, 8, 8);
      const refRel = 'doc/features/bank-card/spec/reference/home.png';
      const specMd = ['```yaml', 'ui_change: new_or_changed', '```', '', `path: ${refRel}`].join('\n');
      fs.writeFileSync(path.join(featureAbs, 'spec', 'spec.md'), specMd, 'utf-8');
      const refHash = crp.sha256FileFull(refAbs)!;
      // manifest（run adapter 身份 + 评审 P1-3d 修复后新增的共享发现分母输入：
      // verifyVlSigningChain 不再回退 spec.md，期望分母=manifest requirement +
      // requirement_source_files 重算——fixture 须提供可解析出 home.png 的需求文本）
      const runDir = path.join(featureAbs, 'goal-runs', 'runx');
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(path.join(runDir, 'manifest.json'), JSON.stringify({
        adapter: 'claude',
        run_id: 'runx',
        requirement: `参考图在 ${refRel}。`,
      }), 'utf-8');
      const refsPath = path.join(featureAbs, 'vision', 'spec-refs-receipt.json');
      // 能力轴：本 run probe 产生的金丝雀（scope=run_probed 且 evidence.canary_probed_at 在场）
      const writeProbeCanary = (over: Record<string, unknown> = {}): void => {
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: {
            canary: {
              adapter: 'claude', verdict: 'tool_read', probed_at: new Date().toISOString(),
              probe_version: VISION_CANARY_PROBE_VERSION, probed_via: 'goal', run_id: 'runx',
              ...over,
            },
          },
        } as never);
      };
      const writeRefsReceipt = (opts: {
        schema?: string;
        runId?: string;
        emptyRefs?: boolean;
        readAtInvoke?: string;
        hash?: string;
      } = {}): void => {
        fs.mkdirSync(path.dirname(refsPath), { recursive: true });
        fs.writeFileSync(refsPath, JSON.stringify({
          schema_version: opts.schema ?? '1.1',
          adapter: 'claude',
          goal_run_id: opts.runId ?? 'runx',
          produced_at: '2026-09-06T00:00:00.000Z',
          refs: opts.emptyRefs ? [] : [{
            path: refAbs, hash: opts.hash ?? refHash, read: true,
            ...(opts.readAtInvoke ? { read_at_invoke: opts.readAtInvoke } : {}),
          }],
          unread: [],
          attestation: { goal_run_id: 'runx', evidence_log_path: 'x', evidence_log_hash: 'y', source: 'runner_transcript_audit' },
        }), 'utf-8');
      };
      const gate = (): { status: string; details?: string; suggestion?: string } => {
        clearFrameworkConfigCache();
        const r = checkUiSpecFidelityGate(baseCtx(root), specMd);
        return r.find((x: { id: string }) => x.id === 'ui_spec_fidelity_gate') as { status: string; details?: string; suggestion?: string };
      };

      // ① run 级 probe 金丝雀 + 1.1 refs 回执（材料核对通过）→ PASS，无 invoke 绑定要求
      writeProbeCanary();
      writeRefsReceipt();
      const h1 = gate();
      if (h1.status !== 'PASS') throw new Error(`run 级实测 + 材料证据应通过：${(h1.details ?? '').slice(0, 500)}`);
      if (!/run 级实测金丝雀/.test(h1.details ?? '')) throw new Error(`PASS details 应披露 run 级能力来源：${h1.details}`);
      // ①b 读取记录来自本 run 先前 invocation（内容未变）→ 仍 PASS 且诚实标注
      writeRefsReceipt({ readAtInvoke: 'spec-i1' });
      const h1b = gate();
      if (h1b.status !== 'PASS' || !/读取记录来自本 run 先前 invocation/.test(h1b.details ?? '')) {
        throw new Error(`跨 invocation 沿用应通过并披露：${h1b.status} ${(h1b.details ?? '').slice(0, 400)}`);
      }
      // ①c 与 ①b 同一份回执，只是 read_at_invoke 等于本轮 → 不出现沿用标注
      writeRefsReceipt({ readAtInvoke: 'spec-i2' });
      const h1c = gate();
      if (h1c.status !== 'PASS' || /读取记录来自本 run 先前 invocation/.test(h1c.details ?? '')) {
        throw new Error(`本轮重读不得标注为沿用：${h1c.status} ${(h1c.details ?? '').slice(0, 400)}`);
      }
      // ② 无 probe 金丝雀（本 run 未实测）→ "未验证（未实测）"，文案不得出现"实测"结论
      writeLocalConfig(root, { schema_version: '1.0' } as never);
      writeRefsReceipt();
      const h2 = gate();
      if (h2.status !== 'FAIL' || !/未验证（不可终签）/.test(h2.details ?? '')) {
        throw new Error(`无实测金丝雀应拒：${(h2.details ?? '').slice(0, 400)}`);
      }
      // ②b image_input_override 在场（scope=run_probed 但来源非 probe）→ 同样归"未实测"
      writeLocalConfig(root, {
        schema_version: '1.0', vision: { image_input_override: 'tool_read' },
      } as never);
      const h2b = gate();
      if (h2b.status !== 'FAIL' || !/未验证（不可终签）/.test(h2b.details ?? '')) {
        throw new Error(`override 不构成实测证据，应拒：${(h2b.details ?? '').slice(0, 400)}`);
      }
      if (/实测/.test(h2b.suggestion ?? '') === false && /image_input_override/.test(h2b.suggestion ?? '') === false) {
        throw new Error(`override 的出路须点名删除 override：${h2b.suggestion}`);
      }
      // ③ schema 1.0 残留（同 run resume：goal_run_id 恰好命中）→ "尚未生成"，不按 1.0 继承
      writeProbeCanary();
      writeRefsReceipt({ schema: '1.0' });
      const h3 = gate();
      if (h3.status !== 'FAIL' || !/尚未生成/.test(h3.details ?? '')) {
        throw new Error(`1.0 残留应判尚未生成：${(h3.details ?? '').slice(0, 400)}`);
      }
      // ④ refs 回执属旧 run → "验证不通过"
      writeRefsReceipt({ runId: 'old-run' });
      const h4 = gate();
      if (h4.status !== 'FAIL' || !/验证不通过/.test(h4.details ?? '') || !/属旧 run/.test(h4.details ?? '')) {
        throw new Error(`旧 run 回执应拒：${(h4.details ?? '').slice(0, 400)}`);
      }
      // ⑤ 空 refs 回执（不覆盖当前 authoritative refs）→ 拒
      writeRefsReceipt({ emptyRefs: true });
      const h5 = gate();
      if (h5.status !== 'FAIL' || !/未覆盖当前参考图/.test(h5.details ?? '')) {
        throw new Error(`空 refs 回执应拒：${(h5.details ?? '').slice(0, 400)}`);
      }
      // ⑥ 遗留账本（含旧 capability-receipt.json）即使损坏/声明 blind_safe，也不改变终签结果。
      writeRefsReceipt();
      fs.writeFileSync(path.join(featureAbs, 'vision', 'artifact-attestations.jsonl'), '{legacy-broken\n', 'utf-8');
      fs.writeFileSync(path.join(featureAbs, 'vision', 'policy-downgrades.jsonl'), '{"mode":"blind_safe"}\n', 'utf-8');
      fs.writeFileSync(path.join(featureAbs, 'vision', 'capability-receipt.json'), JSON.stringify({
        schema_version: '1.0', adapter: 'claude', run_id: 'runx', invoke_id: 'spec-i9',
        binding_path: 'inline_canary', verdict: 'none',
      }), 'utf-8');
      const h6 = gate();
      if (h6.status !== 'PASS') throw new Error(`遗留账本不得致盲：${(h6.details ?? '').slice(0, 500)}`);
    } finally {
      if (prevRunId !== undefined) process.env.MAISON_GOAL_RUN_ID = prevRunId; else delete process.env.MAISON_GOAL_RUN_ID;
      if (prevAttempt !== undefined) process.env.MAISON_GOAL_ATTEMPT = prevAttempt; else delete process.env.MAISON_GOAL_ATTEMPT;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('evaluation_invalidated 档位无关 FAIL：best_effort 下同样阻断（OpenSpec：While present, the gate SHALL FAIL）', () => {
    // review 第 14 轮：旧实现只在 pixel_1to1 下 FAIL，best_effort 只 WARN——与规格明文冲突，
    // 也与 runner 侧 unverified 通路打架（runner 对该标记 retry/halt，gate 却放行）。
    const root = mkProject();
    try {
      const dir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(dir, 'shot-home.png'), 'png');
      fs.writeFileSync(path.join(dir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.2',
        screens: [{
          screen_id: 'home',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          verdict: 'pass',
          must_fix: [],
          evaluation_invalidated: true,
        }],
      }, null, 2));
      // baseCtx 缺省非 pixel_1to1（best_effort 语境）——正是旧实现放行的档位
      const r = checkVisualDiff(baseCtx(root));
      const hit = r.find((x: { id: string; status: string; severity: string; details?: string }) =>
        x.id === 'visual_diff' && x.status === 'FAIL' && /evaluation_invalidated/.test(x.details ?? ''));
      if (!hit) throw new Error(`best_effort 下 evaluation_invalidated 须 FAIL：${JSON.stringify(r.map((x: { id: string; status: string }) => `${x.id}:${x.status}`))}`);
      if ((hit as { severity: string }).severity !== 'BLOCKER') throw new Error(`须 BLOCKER，实得 ${(hit as { severity: string }).severity}`);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_invalid_json_fail', () => {
    const root = mkProject();
    try {
      const dir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(dir, 'visual-diff.json'), '{not json');
      const r = checkVisualDiff(baseCtx(root));
      const hit = r.find((x: { id: string; status: string }) => x.id === 'visual_diff' && x.status === 'FAIL');
      if (!hit) throw new Error(JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_schema_rejects_empty_screens', () => {
    const v = validateVisualDiffJson({ schema_version: '1', screens: [] }, '/tmp');
    if (v.ok) throw new Error('expected fail');
  });

  // G0 回归：复刻 homepage —— 一处 schema 错（overlay 缺图 + 非法 ref_id）不得早退出掩盖
  // 「P0 屏全 pending → BLOCKER」。修复前 testing 假 PASS，修复后须判 BLOCKER。
  run('visual_diff_schema_error_not_mask_p0_pending_blocker', () => {
    const root = mkProject();
    try {
      const dtDir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing');
      const shotDir = path.join(dtDir, 'device-screenshots');
      fs.mkdirSync(shotDir, { recursive: true });
      fs.writeFileSync(path.join(shotDir, 'shot-home.png'), 'x');
      fs.writeFileSync(path.join(shotDir, 'shot-page2.png'), 'x');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        '  - id: page2',
        '    priority: P0',
        '    ref_id: page2',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.writeFileSync(
        path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n',
      );
      fs.writeFileSync(path.join(dtDir, 'visual-diff.md'), '# diff');
      const shotRel = 'doc/features/bank-card/device-testing/device-screenshots';
      fs.writeFileSync(path.join(shotDir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [
          { screen_id: 'home', verdict: 'pending', ref_id: 'home', screenshot_path: `${shotRel}/shot-home.png`, screenshot_hash: 'aaaaaaaaaaaaaaaa' },
          { screen_id: 'page2', verdict: 'pending', ref_id: 'page2', screenshot_path: `${shotRel}/shot-page2.png`, screenshot_hash: 'aaaaaaaaaaaaaaaa' },
          { screen_id: 'overlay', verdict: 'pending', ref_id: 'ghost-ref', screenshot_path: `${shotRel}/shot-missing.png` },
        ],
      }));
      const r = checkVisualDiff(baseCtx(root));
      const blocker = r.find((x: { severity?: string; status: string }) => x.severity === 'BLOCKER' && x.status === 'FAIL');
      if (!blocker) throw new Error('schema 错误掩盖了 P0-pending BLOCKER：' + JSON.stringify(r));
      if (!/结构问题|ghost-ref|不存在/.test(blocker.details ?? '')) {
        throw new Error('schema 问题未在 details 体现（应追加而非掩盖）：' + (blocker.details ?? ''));
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_fake_pass_rejected', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const shot = path.join(root, 'fake-shot.png');
      writeMinimalRedPng(shot, 10, 10);
      const absShot = shot.replace(/\\/g, '/');
      // t4（plan c6d8f2b4）契约更新：分数字段=reported_* 参考自评、零 gate 权重，
      // pass/warn 不再强制必填数字——假 PASS 由 region_attest/defects 枚举/确定性信号拦，
      // 不再靠"必须填一个分数"（bc-openCard 实证该要求只会催生填表）。
      const v = validateVisualDiffJson({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pass',
          screenshot_path: absShot,
          ref_id: 'ghost-ref',
        }],
      }, root, { authoritativeRefIds: new Set(['ghost-ref']) });
      if (!v.ok) throw new Error(`缺分数不再是 schema 错误（零 gate 权重）：${v.errors.join('；')}`);
      const v2 = validateVisualDiffJson({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pass',
          screenshot_path: absShot,
          ref_id: 'ghost-ref',
          fidelity_score: 0.99,
          geometric_iou: 0.95,
        }],
      }, root, { authoritativeRefIds: new Set(['real-ref']) });
      if (v2.ok) throw new Error('unknown ref_id should fail');
      const v3 = validateVisualDiffJson({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pass',
          screenshot_path: absShot,
          ref_id: 'home',
          fidelity_score: 999,
          geometric_iou: -3,
        }],
      }, root, { authoritativeRefIds: new Set(['home']) });
      if (v3.ok) throw new Error('out of range scores should fail');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_parity_mappings_nested_components', () => {
    // 验证嵌套 mappings.components 能被正确加载并参与结构分计算（而非顶层 components 误读）
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-nest-'));
    try {
      const vpDir = path.join(root, 'doc', 'features', 'demo', 'plan');
      fs.mkdirSync(vpDir, { recursive: true });
      fs.writeFileSync(path.join(vpDir, 'visual-parity.yaml'), [
        'mappings:',
        '  components:',
        '    - ui_spec_node_id: home',
        '      contract_component: BankCardPage',
        '    - ui_spec_node_id: btn_add',
        '      contract_component: AddCardButton',
      ].join('\n'));
      const mappings = loadVisualParityMappings(root, 'demo');
      if (!mappings?.components?.length) throw new Error('nested mappings not loaded');
      // 全量映射（screen + 子节点）→ LCS=100% 覆盖=100% → ratio=1
      const score = computeStructureSequenceScore(
        {
          schema_version: '1.0',
          screens: [{
            id: 'home',
            priority: 'P0',
            root: {
              type: 'navigation_frame',
              order: 0,
              children: [{ id: 'btn_add', type: 'action_button', order: 0 }],
            },
          }],
          tokens: {},
          assets: [],
        },
        mappings,
        new Set(['BankCardPage', 'AddCardButton']),
      );
      if (!score || score.ratio < 1) throw new Error(JSON.stringify(score));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('struct_score_unmapped_child_not_full', () => {
    // 仅映射 screen 根节点、漏掉子节点（含无 id 子节点）→ 覆盖率不足，不得记满分
    const mappings = { components: [{ ui_spec_node_id: 'home', contract_component: 'BankCardPage' }] };
    const score = computeStructureSequenceScore(
      {
        schema_version: '1.0',
        screens: [{
          id: 'home',
          priority: 'P0',
          root: {
            type: 'navigation_frame',
            order: 0,
            children: [
              { id: 'btn_add', type: 'action_button', order: 0 },
              { type: 'content_display', order: 1 }, // 无 id：无法映射，仍计入分母
            ],
          },
        }],
        tokens: {},
        assets: [],
      },
      mappings,
      new Set(['BankCardPage', 'AddCardButton']),
    );
    if (!score) throw new Error('expected score object');
    if (score.ratio >= 1) throw new Error(`漏映射子节点不应满分，got ratio=${score.ratio}`);
  });

  run('visual_diff_low_score_pass_downgraded', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pass',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
          fidelity_score: 0,
          geometric_iou: 0,
        }],
      }));
      const r = checkVisualDiff(baseCtx(root));
      const hit = r.find((x: { id: string; status: string }) => x.id === 'visual_diff');
      if (!hit || hit.status === 'PASS') throw new Error(`low-score pass should not PASS: ${JSON.stringify(hit)}`);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_pending_validates_without_scores', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const v = validateVisualDiffJson({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pending',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
        }],
      }, root, { authoritativeRefIds: new Set(['home']) });
      if (!v.ok) throw new Error(JSON.stringify(v));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_all_pending_not_pass', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pending',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
        }],
      }));
      const r = checkVisualDiff(baseCtx(root));
      const hit = r.find((x: { id: string; status: string; details?: string }) => x.id === 'visual_diff');
      if (!hit || hit.status === 'PASS') throw new Error(`all pending should WARN: ${JSON.stringify(hit)}`);
      if (!/pending/.test(hit.details ?? '')) throw new Error(`expected pending hint: ${hit.details}`);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // P1-C（f2d8c4a6）行为变更：score_floor 降级 reference_only——不再产生 WARN 判定，
  // 仅 details 附参考注记（像素直方图度量历史多次实测证伪：UI 全错仍近满分/忠实屏反被压分）。
  run('visual_diff_score_floor_reference_only_note', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const evalHash = hashScreenshotFile(shot);
      if (!evalHash) throw new Error('hash required');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pass',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
          fidelity_score: 0.85,
          geometric_iou: 0.7,
          score_floor: 0.3,
          screenshot_hash: evalHash,
          evaluated_screenshot_hash: evalHash,
        }],
      }));
      const r = checkVisualDiff(baseCtx(root));
      const hit = r.find((x: { id: string; status: string; details?: string }) => x.id === 'visual_diff');
      if (!hit) throw new Error('should produce visual_diff result');
      if (!/reference_only/.test(hit.details ?? '')) {
        throw new Error(`score_floor 分差应降为 reference_only 注记：${JSON.stringify(hit)}`);
      }
      if (hit.status === 'WARN' && /score_floor 与 VL 分差/.test(hit.details ?? '')) {
        throw new Error('score_floor 不得再产生 WARN 判定（已降级 reference_only）');
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // C：warn 屏灾难地板（fidelity<0.45 或 iou<0.40）pixel_1to1 → FAIL；正常残差 warn(~0.7) 不误伤。
  const writeFloorCase = (
    root: string,
    fidelity: number,
    iou: number,
    scoreFloor: number,
    defects: Array<Record<string, unknown>> = [],
  ): void => {
    const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
    fs.mkdirSync(ddir, { recursive: true });
    const shot = path.join(ddir, 'shot-home.png');
    writeMinimalRedPng(shot, 10, 10);
    const evalHash = hashScreenshotFile(shot);
    if (!evalHash) throw new Error('hash required');
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
      '```yaml\nui_change: new_or_changed\n```\n');
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
      'schema_version: "1.0"',
      'verified: human_confirmed',
      'screens:',
      '  - id: home',
      '    priority: P0',
      '    ref_id: home',
      '    root: { type: navigation_frame, order: 0 }',
      'tokens: {}',
      'assets: []',
    ].join('\n'));
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
    fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
      schema_version: '1.0',
      screens: [{
        screen_id: 'home',
        verdict: 'warn',
        screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
        ref_id: 'home',
        fidelity_score: fidelity,
        geometric_iou: iou,
        score_floor: scoreFloor,
        screenshot_hash: evalHash,
        evaluated_screenshot_hash: evalHash,
        reverse_missing: [],
        defects,
      }],
    }));
  };

  run('visual_diff_warn_low_fidelity_floor_pixel1to1_fail', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      // t4（plan c6d8f2b4）契约更新：灾难地板不再消费自报值（bc-openCard 实证自报退化成填表，
      // 吃自报的地板=假保障）——低自报分不再触发"灾难地板"路径，details 须带 [skipped] 注记；
      // 该屏仍因 P0 warn 无 must_fix 经 T4 零指令门禁 FAIL（拦截语义不丢，换到诚实通道）。
      writeFloorCase(root, 0.1, 0.12, 0);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r.find((x: { id: string }) => x.id === 'visual_diff') as { status: string; details?: string } | undefined;
      if (!hit || hit.status !== 'FAIL') {
        throw new Error(`warn 0.1 仍应 FAIL（经 T4 零指令门禁）：${JSON.stringify(r.map((x: { id: string; status: string }) => ({ id: x.id, status: x.status })))}`);
      }
      if (/灾难地板|低于地板/.test(hit.details ?? '')) {
        throw new Error('灾难地板已降权（零 gate 权重），不应再以自报值触发');
      }
      if (!/分数地板未启用/.test(hit.details ?? '')) {
        throw new Error('应带 [skipped] 分数地板未启用注记（诚实标注而非静默）');
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_warn_0p7_no_disaster_floor_but_blocks_via_mustfix', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      // T4 收紧（review#1）：pixel_1to1 P0 warn 须带 must_fix（可执行指令），defects/reverse_missing 不替代。
      // 0.7 在灾难地板(0.45)之上 → 不应触发"灾难地板"；但 must_fix 空 → 应经 T4 零指令门禁 BLOCKER。
      // 验证两机制相互独立：地板未误报、回修指令缺失被正确钉死。
      writeFloorCase(root, 0.7, 0.62, 0.5);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r.find((x: { id: string }) => x.id === 'visual_diff') as { status: string; details?: string } | undefined;
      if (!hit || hit.status !== 'FAIL') {
        throw new Error(`0.7 P0 warn 无 must_fix 应经 T4 零指令门禁 FAIL：${JSON.stringify(r.map((x: { id: string; status: string }) => ({ id: x.id, status: x.status })))}`);
      }
      if (/灾难地板|低于地板/.test(hit.details ?? '')) throw new Error('0.7>0.45 不应触发灾难地板');
      if (!/无可执行回修指令/.test(hit.details ?? '')) throw new Error('应经 T4 零指令门禁，而非其它路径');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Legacy confirmed_by is readable provenance only and never changes the visual gate.
  run('visual_diff_legacy_confirmed_by_is_inert', () => {
    if (!isJimpAvailable()) return;
    const writePassCase = (root: string, confirmedBy?: string): void => {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const evalHash = hashScreenshotFile(shot);
      if (!evalHash) throw new Error('hash required');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'verified: human_confirmed',
        'screens:', '  - id: home', '    priority: P0', '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }', // 无 children → 不触发 T1 锚点缺失
        'tokens: {}', 'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home', verdict: 'pass',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home', fidelity_score: 0.92, geometric_iou: 0.85,
          screenshot_hash: evalHash, evaluated_screenshot_hash: evalHash,
          reverse_missing: [], defects: [],
          ...(confirmedBy ? { confirmed_by: confirmedBy } : {}),
        }],
      }));
    };
    const t2Hit = (root: string) => {
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      return r.find((x: { id: string }) => x.id === 'visual_diff' || x.id === 'visual_diff_human_confirm_required') as { status: string; details?: string } | undefined;
    };
    // (a) 缺 confirmed_by：只看机器门禁，不产生人签 blocker。
    let root = mkProject();
    try {
      writePassCase(root);
      const hit = t2Hit(root);
      if (!hit || /真人确认|confirmed_by/.test(hit.details ?? '')) {
        throw new Error(`缺 confirmed_by 不得产生人签门禁：${JSON.stringify(hit)}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    // (b) automation sentinel likewise has no gate effect.
    root = mkProject();
    try {
      writePassCase(root, 'goal-mode-auto');
      const hit = t2Hit(root);
      if (!hit || /真人确认|confirmed_by/.test(hit.details ?? '')) {
        throw new Error(`goal-mode-auto 不得触发人签分支：${JSON.stringify(hit)}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    // (b2) user_requirement sentinel is equally inert.
    root = mkProject();
    try {
      writePassCase(root, 'user_requirement');
      const hit = t2Hit(root);
      if (!hit || /真人确认|confirmed_by/.test(hit.details ?? '')) {
        throw new Error(`user_requirement 不得触发人签分支：${JSON.stringify(hit)}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    // (c) human-looking value also grants no exemption.
    root = mkProject();
    try {
      writePassCase(root, 'alice');
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r.some((x: { id: string; failure_kind?: string; details?: string }) =>
        x.id === 'visual_diff_human_confirm_required' ||
        x.failure_kind === 'await_human_confirm' ||
        /await_human_visual_confirm/.test(x.details ?? ''))) {
        throw new Error(`legacy confirmed_by 不得改变机器门禁：${JSON.stringify(r.map(x => x.id))}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    // (d) P0-7③ 接线：testing 目录出现改判脚本 → visual_diff_tamper_artifact BLOCKER（即使判定本身干净）
    root = mkProject();
    try {
      writePassCase(root, 'alice');
      const tdir = path.join(root, 'doc', 'features', 'bank-card', 'testing');
      fs.mkdirSync(tdir, { recursive: true });
      fs.writeFileSync(path.join(tdir, 'auto-fill.cjs'), [
        "const fs = require('node:fs');",
        "const p = 'doc/features/bank-card/device-testing/device-screenshots/visual-diff.json';",
        "const r = JSON.parse(fs.readFileSync(p, 'utf-8'));",
        "for (const s of r.screens) { s.verdict = 'pass'; s.confirmed_by = 'user_requirement'; s.must_fix = []; }",
        'fs.writeFileSync(p, JSON.stringify(r));',
      ].join('\n'), 'utf-8');
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r.find((x: { id: string }) => x.id === 'visual_diff' || x.id === 'visual_diff_tamper_artifact') as { status: string; details?: string } | undefined;
      if (!hit || hit.status !== 'FAIL' || !/改判脚本|证据篡改/.test(hit.details ?? '')) {
        throw new Error(`改判脚本物证应 BLOCKER FAIL：${JSON.stringify(hit)}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  run('p0_visual_gate_never_projects_await_human_confirm', () => {
    if (!isJimpAvailable()) return;
    const { featurePhaseReportsDir } = require('../../config');
    const { computeHapBuildFingerprint } = require('../../../profiles/hmos-app/harness/build-fingerprint');
    // codex P2：await 须当前指纹可算且全屏指纹一致——写 hap + install meta，返回指纹供屏条目盖戳
    const writeBuildFingerprintChain = (root: string): string => {
      const hap = path.join(root, 'app.hap');
      fs.writeFileSync(hap, Buffer.from('hap-v1'));
      fs.mkdirSync(path.join(root, 'skills'), { recursive: true }); // framework 树标记（供 frameworkRoot 解析）
      const reportsDir = featurePhaseReportsDir(root, 'bank-card', 'testing');
      fs.mkdirSync(reportsDir, { recursive: true });
      fs.writeFileSync(path.join(reportsDir, 'device-test-install.meta.json'), JSON.stringify({ hapPath: hap }));
      return computeHapBuildFingerprint(hap) as string;
    };
    const writeScreens = (root: string, screens: Array<Record<string, unknown>>): void => {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'verified: human_confirmed',
        'screens:', '  - id: home', '    priority: P0', '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}', 'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      const rows = screens.map(s => {
        const shot = path.join(ddir, `shot-${s.screen_id as string}.png`);
        writeMinimalRedPng(shot, 10, 10);
        const evalHash = hashScreenshotFile(shot);
        return {
          screenshot_path: `doc/features/bank-card/device-testing/device-screenshots/shot-${s.screen_id as string}.png`,
          ref_id: 'home', fidelity_score: 0.92, geometric_iou: 0.85,
          screenshot_hash: evalHash, evaluated_screenshot_hash: evalHash,
          reverse_missing: [], defects: [],
          // t5（plan c6d8f2b4）：pixel_1to1 P0 pass 屏 defects=[] 须附 region_attest——
          // 干净的 await 候选按新契约自带逐区域举证
          region_attest: [{ region: 'home_root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
          ...s,
        };
      });
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({ schema_version: '1.0', screens: rows }));
      // rev7：任何 region_attest 均需结构合法 critic 回执（vl_screening 也是 critic 调用）；
      // rev8：adapter 必填 + image_inputs 非空（空数组=无视觉输入的"视觉评审"，被拒）
      const rdir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'reports');
      fs.mkdirSync(rdir, { recursive: true });
      fs.writeFileSync(path.join(rdir, 'critic-receipt.json'), JSON.stringify({
        schema_version: '1.0', critic_run_id: 'test-run', adapter: 'test', prompt_hash: 'deadbeef',
        input_provenance: 'unverified',
        image_inputs: rows.map(r => ({ path: r.screenshot_path as string })),
      }));
    };
    // (a) 纯 machine pass 候选不需要 signer。
    let root = mkProject();
    try {
      const fp = writeBuildFingerprintChain(root);
      writeScreens(root, [{ screen_id: 'home', verdict: 'pass', must_fix: [], evaluated_build_fingerprint: fp }]);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; failure_kind?: string; details?: string };
      if (hit.failure_kind === 'await_human_confirm' || /await_human_visual_confirm/.test(hit.details ?? '')) {
        throw new Error(`机器视觉结果不得投影 await_human_confirm：${JSON.stringify(hit)}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    // (b) warn+must_fix（本轮宿主实态）→ 仍 visual_gap 口径，不得标 await_human（防教用户签过未裁决内容）
    root = mkProject();
    try {
      const fp = writeBuildFingerprintChain(root);
      writeScreens(root, [{ screen_id: 'home', verdict: 'warn', must_fix: ['tab 缺胶囊图标'], evaluated_build_fingerprint: fp }]);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; failure_kind?: string };
      if (hit.failure_kind === 'await_human_confirm') {
        throw new Error('warn+must_fix 混杂不得归 await_human_confirm（codex 收窄）');
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    // (c) codex P2：当前指纹不可算（无 install meta）→ 不得 await_human（此刻签名会被下轮重采清掉）
    root = mkProject();
    try {
      writeScreens(root, [{ screen_id: 'home', verdict: 'pass', must_fix: [] }]);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; failure_kind?: string };
      if (hit.failure_kind === 'await_human_confirm') {
        throw new Error('指纹不可算时不得归 await_human_confirm（真人签无法持久）');
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    // (d) rev8：未处置的阻断性 WARN（M1 压线）在手 → 取消 candidate 资格，不得发起 T2
    //（codex P1：candidate-pass 只排除额外 FAIL 会把 T8/M1 WARN 混进批量终审）
    root = mkProject();
    try {
      const fp = writeBuildFingerprintChain(root);
      writeScreens(root, [{
        screen_id: 'home', verdict: 'pass', must_fix: [], evaluated_build_fingerprint: fp,
        // 压线：非逐位相等但 |Δ|<ε 且 defects=[] → M1 WARN（阻断性）
        fidelity_score: 0.9904, geometric_iou: 0.9, score_floor: 0.99,
      }]);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; failure_kind?: string; details?: string };
      if (!/压线提示/.test(hit.details ?? '')) throw new Error(`应报 M1 压线 WARN：${(hit.details ?? '').slice(0, 200)}`);
      if (hit.failure_kind === 'await_human_confirm') {
        throw new Error('M1 压线（阻断性 WARN）未处置时不得归 await_human_confirm（rev8）');
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });


  // T1（窄）端到端：pixel_1to1 P0 pass 屏声明 3+ 文本锚点、但截图 OCR 找不到（整块缺失）→ visual_diff_text_missing。
  // 罩住 collectAllComponentNodes → screenAnchors → collectGrossMissingAnchorText → pushVisualDiffHit 全接线。
  run('visual_diff_t1_text_missing_required', () => {
    const { isOcrAvailable } = require('../../../profiles/hmos-app/harness/ocr-toolkit');
    if (!isJimpAvailable() || !isOcrAvailable()) return; // 用真 OCR，无则跳过
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 12, 12); // 纯色小图：OCR 找不到任何声明文本 → 整块缺失
      const evalHash = hashScreenshotFile(shot);
      if (!evalHash) throw new Error('hash required');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'verified: human_confirmed',
        'screens:', '  - id: home', '    priority: P0', '    ref_id: home',
        '    root:', '      type: navigation_frame', '      order: 0', '      children:',
        '        - { type: content_display, order: 0, text: "卡包集中管理" }',
        '        - { type: list_selection, order: 1, text: "添加管理卡片" }',
        '        - { type: content_display, order: 2, text: "更多服务广告" }',
        'tokens: {}', 'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home', verdict: 'pass',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home', fidelity_score: 0.92, geometric_iou: 0.85,
          screenshot_hash: evalHash, evaluated_screenshot_hash: evalHash,
          reverse_missing: [], defects: [],
          confirmed_by: 'alice', // 隔离掉 T2，只留 T1
        }],
      }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r.find((x: { id: string }) => x.id === 'visual_diff' || x.id === 'visual_diff_text_missing') as { status: string; details?: string } | undefined;
      if (!hit || hit.status !== 'FAIL' || !/锚点文本整块缺失|missing-render/.test(hit.details ?? '')) {
        throw new Error(`声明 3 锚点全缺应经 T1 visual_diff_text_missing FAIL：${JSON.stringify(r.map((x: { id: string; status: string; details?: string }) => ({ id: x.id, status: x.status })))}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_producer_uncertainty_required_fails_optional_advises', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const featureRoot = path.join(root, 'doc', 'features', 'bank-card');
      const shotDir = path.join(featureRoot, 'device-testing', 'device-screenshots');
      const refDir = path.join(featureRoot, 'ux-reference');
      fs.mkdirSync(shotDir, { recursive: true });
      fs.mkdirSync(refDir, { recursive: true });
      const shotAbs = path.join(shotDir, 'shot-home.png');
      const refAbs = path.join(refDir, 'home.png');
      writeMinimalRedPng(shotAbs, 12, 12);
      writeMinimalRedPng(refAbs, 12, 12);
      const shotHash = hashScreenshotFile(shotAbs);
      if (!shotHash) throw new Error('screenshot hash required');

      fs.writeFileSync(path.join(featureRoot, 'spec', 'spec.md'), [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'visual_handoff:',
        '  kind: screenshot_pack',
        '  authoritative_refs:',
        '    - id: home',
        '      path: doc/features/bank-card/ux-reference/home.png',
        '```',
      ].join('\n'));
      fs.writeFileSync(path.join(featureRoot, 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - { type: content_display, order: 0, text: "中信银行" }',
        '        - { type: action_button, order: 1, text: "添加卡片" }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.mkdirSync(path.join(featureRoot, 'device-testing'), { recursive: true });
      fs.writeFileSync(path.join(featureRoot, 'device-testing', 'visual-diff.md'), '# diff\n');
      fs.writeFileSync(path.join(shotDir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'warn',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
          screenshot_hash: shotHash,
          evaluated_screenshot_hash: shotHash,
          reverse_missing: [],
          defects: [{ severity: 'minor', description: 'OCR evidence needs another machine pass' }],
          must_fix: ['重采文本区域'],
        }],
      }));

      const ocr = (imagePath: string): OcrResult => ({
        ok: true,
        width: 1320,
        height: 2120,
        words: imagePath.includes(`${path.sep}ux-reference${path.sep}`)
          ? [
              { text: '中信银行', conf: 90, bbox: [0.1, 0.1, 0.4, 0.04] },
              { text: '添加卡片', conf: 90, bbox: [0.1, 0.4, 0.4, 0.04] },
            ]
          : [
              { text: '中国银行', conf: 90, bbox: [0.1, 0.1, 0.4, 0.04] },
              { text: '添加卡片', conf: 90, bbox: [0.1, 0.4, 0.4, 0.04] },
            ],
      });
      __testing_setVisualDiffOcrFn(ocr);

      const required = checkVisualDiff(baseCtx(root, {
        fidelityTarget: 'pixel_1to1',
        acceptanceStrictness: 'hard',
      }));
      const requiredDetails = required.map((x) => x.details ?? '').join('\n');
      if (!required.some((x) => x.status === 'FAIL' && x.severity === 'BLOCKER') ||
          !requiredDetails.includes('visual_diff_uncertain_evidence') &&
          !requiredDetails.includes('producer uncertainty')) {
        throw new Error(`required producer uncertainty must fail closed: ${JSON.stringify(required)}`);
      }

      const optional = checkVisualDiff(baseCtx(root, {
        fidelityTarget: 'pixel_1to1',
        acceptanceStrictness: 'best_effort',
      }));
      const optionalDetails = optional.map((x) => x.details ?? '').join('\n');
      if (!optionalDetails.includes('[evidence_insufficient]')) {
        throw new Error(`optional producer uncertainty must remain visible as advisory: ${JSON.stringify(optional)}`);
      }
      if (optionalDetails.includes('visual_diff_uncertain_evidence') ||
          optional.some((x) => x.status === 'FAIL' && /producer uncertainty/.test(x.details ?? ''))) {
        throw new Error(`optional producer uncertainty must not create a human gate or required failure: ${JSON.stringify(optional)}`);
      }
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // ── 出口·可证伪回归（homepage 真实坏态 → BLOCKER；忠实+人确认 → PASS）──
  const OCR_FIX = path.resolve(__dirname, '../../../profiles/hmos-app/harness/tests/fixtures/ocr');

  // Exit-1（A1）：card_pack 真实坏态（pass+0.98+defects:[]+无 confirmed_by，真图底部泄漏 首页/我的）→ BLOCKER。
  // 复现 2026-06-29 那次"全 PASS"假象：加固后须判 BLOCKER（T2 无人确认 + T5 越界）。
  run('exit_homepage_bad_state_card_pack_blocker', () => {
    if (!isJimpAvailable()) return;
    const shotAbs = path.join(OCR_FIX, 'card_pack.png').replace(/\\/g, '/');
    const evalHash = hashScreenshotFile(shotAbs);
    if (!evalHash) throw new Error('fixture hash required');
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'verified: human_confirmed',
        'screens:', '  - id: card_pack', '    priority: P0', '    ref_id: card_pack',
        '    root: { type: navigation_frame, order: 0 }',
        'global_elements:',
        '  - id: bottom_tab', "    texts: ['首页', '我的']", "    owner_screen_ids: ['home_no_card', 'mine']",
        'tokens: {}', 'assets: []',
      ].join('\n'));
      fs.mkdirSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots'), { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', 'visual-diff.json'),
        JSON.stringify({
          schema_version: '1.0',
          screens: [{
            screen_id: 'card_pack', verdict: 'pass', screenshot_path: shotAbs, ref_id: 'card_pack',
            fidelity_score: 0.98, geometric_iou: 0.94, score_floor: 0.999,
            screenshot_hash: evalHash, evaluated_screenshot_hash: evalHash,
            reverse_missing: [], defects: [], // 即"VL 假高分零缺陷"——加固后不再放行
          }],
        }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const blocked = r.some((x: { severity: string; status: string }) => x.severity === 'BLOCKER' && x.status === 'FAIL');
      if (!blocked) {
        throw new Error(`homepage 坏态(card_pack 假 pass)加固后须 BLOCKER（现状全 PASS 可证伪）：${JSON.stringify(r.map((x: { id: string; status: string }) => ({ id: x.id, status: x.status })))}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Exit-2（FP 校准·承重）：忠实 mine（属主屏底部 tab 合法）+ 真人 confirmed_by + 干净分数 → 不 BLOCKER。
  // "宁可漏报不可恒误报"：加固门禁绝不能把忠实渲染也判挂，否则等于噪声门禁。
  run('exit_faithful_mine_confirmed_passes', () => {
    if (!isJimpAvailable()) return;
    const shotAbs = path.join(OCR_FIX, 'mine.png').replace(/\\/g, '/');
    const evalHash = hashScreenshotFile(shotAbs);
    if (!evalHash) throw new Error('fixture hash required');
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'verified: human_confirmed',
        'screens:', '  - id: mine', '    priority: P0', '    ref_id: mine',
        '    root: { type: navigation_frame, order: 0 }', // 无 children → 无 T1 锚点
        'global_elements:',
        '  - id: bottom_tab', "    texts: ['首页', '我的']", "    owner_screen_ids: ['mine']", // mine 是属主 → 不越界
        'tokens: {}', 'assets: []',
      ].join('\n'));
      fs.mkdirSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots'), { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', 'visual-diff.json'),
        JSON.stringify({
          schema_version: '1.0',
          screens: [{
            screen_id: 'mine', verdict: 'pass', screenshot_path: shotAbs, ref_id: 'mine',
            fidelity_score: 0.97, geometric_iou: 0.93, score_floor: 0.99,
            screenshot_hash: evalHash, evaluated_screenshot_hash: evalHash,
            reverse_missing: [], defects: [], confirmed_by: 'reviewer-alice',
            // t5（plan c6d8f2b4）：pixel_1to1 P0 pass 屏 defects=[] 须附 region_attest——
            // 忠实屏的干净收口按新契约自带逐区域举证（举证≠误判，FP 校准语义不变）
            region_attest: [{ region: 'mine_root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
          }],
        }));
      // rev7：attest 存在即需结构合法回执；rev8：adapter 必填 + image_inputs 非空
      const mineRdir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'reports');
      fs.mkdirSync(mineRdir, { recursive: true });
      fs.writeFileSync(path.join(mineRdir, 'critic-receipt.json'), JSON.stringify({
        schema_version: '1.0', critic_run_id: 'test-run', adapter: 'test', prompt_hash: 'deadbeef',
        input_provenance: 'unverified', image_inputs: [{ path: shotAbs }],
      }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const blocked = r.filter((x: { severity: string; status: string }) => x.severity === 'BLOCKER' && x.status === 'FAIL');
      if (blocked.length > 0) {
        throw new Error(`忠实 mine+人确认 不应被任何门禁误判（FP 校准承重）：${JSON.stringify(blocked.map((x: { id: string; details?: string }) => ({ id: x.id, d: x.details })))}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  // rev7（plan c6d8f2b4）端到端三案：M1 自报退化 / attest 无回执 / attest 覆盖缺失——
  // 走完整 checkVisualDiff 路径（纯函数单测在 layout-oracle.unit.test.ts，此处补 e2e 缺口）。
  const writeRev7Project = (
    root: string,
    opts: {
      screens: Array<Record<string, unknown>>;
      uiScreens: string[];
      mustHave?: Record<string, string[]>;
      writeReceipt: boolean;
    },
  ): void => {
    const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
    fs.mkdirSync(ddir, { recursive: true });
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
      '```yaml\nui_change: new_or_changed\n```\n');
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
      'schema_version: "1.0"', 'verified: human_confirmed',
      'screens:',
      ...opts.uiScreens.flatMap((id, i) => [
        `  - id: ${id}`, '    priority: P0', `    ref_id: ${id}`,
        '    root: { type: navigation_frame, order: 0 }',
        ...(opts.mustHave?.[id] ? [`    must_have_elements: [${opts.mustHave[id].join(', ')}]`] : []),
      ]),
      'tokens: {}', 'assets: []',
    ].join('\n'));
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
    const rows = opts.screens.map((s, i) => {
      const shot = path.join(ddir, `shot-${s.screen_id as string}.png`);
      writeMinimalRedPng(shot, 10 + i, 10); // 尺寸各异 → hash 互异（避免 dedup 噪声）
      const evalHash = hashScreenshotFile(shot);
      return {
        screenshot_path: `doc/features/bank-card/device-testing/device-screenshots/shot-${s.screen_id as string}.png`,
        screenshot_hash: evalHash, evaluated_screenshot_hash: evalHash,
        reverse_missing: [], defects: [], confirmed_by: 'reviewer-alice',
        ...s,
      };
    });
    fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({ schema_version: '1.1', screens: rows }));
    if (opts.writeReceipt) {
      const rdir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'reports');
      fs.mkdirSync(rdir, { recursive: true });
      fs.writeFileSync(path.join(rdir, 'critic-receipt.json'), JSON.stringify({
        schema_version: '1.0', critic_run_id: 'run-1', adapter: 'test', prompt_hash: 'cafebabe',
        input_provenance: 'unverified',
        image_inputs: rows.map(r => ({ path: r.screenshot_path as string })),
      }));
    }
  };

  run('rev7_m1_constant_selfreport_blocks_e2e', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ids = ['s0', 's1', 's2', 's3'];
      writeRev7Project(root, {
        uiScreens: ids,
        writeReceipt: true,
        screens: ids.map((id, i) => ({
          screen_id: id, verdict: 'pass', ref_id: id,
          geometric_iou: 0.95, fidelity_score: 0.9 + i * 0.01, // iou 跨屏常数=bc-openCard 形态
          region_attest: [{ region: `${id}_root`, verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
        })),
      });
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; details?: string };
      if (hit.status !== 'FAIL' || !/自报退化/.test(hit.details ?? '')) {
        throw new Error(`4 屏 iou 恒等应经 M1 FAIL：${JSON.stringify({ status: hit.status, d: (hit.details ?? '').slice(0, 300) })}`);
      }
      if (!/evaluation_invalidated/.test(hit.details ?? '')) {
        throw new Error('M1 处置指引须指向 evaluation_invalidated 重评通道');
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  run('rev7_attest_without_receipt_blocks_e2e', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      writeRev7Project(root, {
        uiScreens: ['home'],
        writeReceipt: false, // vl_screening-only 也须回执（codex P1 绕过路径回归靶）
        screens: [{
          screen_id: 'home', verdict: 'pass', ref_id: 'home',
          region_attest: [{ region: 'home_root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
        }],
      });
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; details?: string; failure_kind?: string };
      if (hit.status !== 'FAIL' || !/回执无效/.test(hit.details ?? '')) {
        throw new Error(`attest 无回执应 FAIL（不得进 candidate-pass）：${(hit.details ?? '').slice(0, 300)}`);
      }
      if (hit.failure_kind === 'await_human_confirm') {
        throw new Error('缺回执时不得归类 await_human_confirm（candidate-pass 前禁 T2）');
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  run('legacy_human_region_attest_is_readable_but_inert', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      writeRev7Project(root, {
        uiScreens: ['home'],
        mustHave: { home: ['home_root'] },
        writeReceipt: true,
        screens: [{
          screen_id: 'home', verdict: 'pass', ref_id: 'home',
          region_attest: [{ region: 'home_root', verdict: 'no_diff', method: 'human', by: 'legacy-user' }],
        }],
      });
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; details?: string };
      if (hit.status !== 'FAIL' || !/无 region_attest/.test(hit.details ?? '')) {
        throw new Error(`legacy human attest 不得满足机器覆盖：${(hit.details ?? '').slice(0, 300)}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  run('rev7_attest_coverage_missing_blocks_e2e', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      writeRev7Project(root, {
        uiScreens: ['home'],
        mustHave: { home: ['el_a', 'el_b'] },
        writeReceipt: true,
        screens: [{
          screen_id: 'home', verdict: 'pass', ref_id: 'home',
          // 一条泛化 region 不能替代逐区域举证（codex/cursor 同点回归靶）
          region_attest: [{ region: 'root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
        }],
      });
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; details?: string };
      if (hit.status !== 'FAIL' || !/未覆盖屏级 must_have_elements/.test(hit.details ?? '')) {
        throw new Error(`泛化 region 应因未覆盖 must_have FAIL：${(hit.details ?? '').slice(0, 300)}`);
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  // rev8：verified 空 image_inputs 伪造回执被拒（codex 反例逐字复现——{"critic_run_id":"x",...,"image_inputs":[]}）
  run('rev8_verified_empty_inputs_receipt_rejected', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      writeRev7Project(root, {
        uiScreens: ['home'],
        writeReceipt: false,
        screens: [{
          screen_id: 'home', verdict: 'pass', ref_id: 'home',
          region_attest: [{ region: 'home_root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
        }],
      });
      const rdir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'reports');
      fs.mkdirSync(rdir, { recursive: true });
      fs.writeFileSync(path.join(rdir, 'critic-receipt.json'), JSON.stringify({
        critic_run_id: 'x', prompt_hash: 'x', input_provenance: 'verified', image_inputs: [],
      }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; details?: string; failure_kind?: string };
      if (hit.status !== 'FAIL' || !/缺必填字段|非空/.test(hit.details ?? '')) {
        throw new Error(`空 inputs 的 verified 回执应被拒（缺 adapter/空数组双重违规）：${(hit.details ?? '').slice(0, 300)}`);
      }
      if (hit.failure_kind === 'await_human_confirm') throw new Error('伪造回执不得进 candidate-pass');
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  // rev9：unverified 回执引用不存在的文件 → 拒（codex 反例逐字复现——
  // unverified 只表示"无法证明注入模型"，不表示"无法证明文件存在/与本轮相关"）
  run('rev9_unverified_nonexistent_input_receipt_rejected', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      writeRev7Project(root, {
        uiScreens: ['home'],
        writeReceipt: false,
        screens: [{
          screen_id: 'home', verdict: 'pass', ref_id: 'home',
          region_attest: [{ region: 'home_root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
        }],
      });
      const rdir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'reports');
      fs.mkdirSync(rdir, { recursive: true });
      fs.writeFileSync(path.join(rdir, 'critic-receipt.json'), JSON.stringify({
        critic_run_id: 'x', adapter: 'cursor', prompt_hash: 'x',
        input_provenance: 'unverified', image_inputs: [{ path: 'does-not-exist.png' }],
      }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { status: string; details?: string; failure_kind?: string };
      if (hit.status !== 'FAIL' || !/引用不存在的文件/.test(hit.details ?? '')) {
        throw new Error(`不存在的 image_inputs 应被拒：${(hit.details ?? '').slice(0, 300)}`);
      }
      if (!/未覆盖被评截图/.test(hit.details ?? '')) {
        throw new Error('同时应报未覆盖被评截图（两档通用覆盖检查）');
      }
      if (hit.failure_kind === 'await_human_confirm') throw new Error('凭空回执不得进 candidate-pass');
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  // rev10：结构完全合法的手写 verified 回执（真实路径+真实 hash+非空 output_hash）——
  // 签发链未落地前不得生产 candidate-pass(verified)，一律降级 unverified 并 WARN（codex 反例复现）
  run('rev10_handwritten_verified_receipt_downgraded', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      writeRev7Project(root, {
        uiScreens: ['home'],
        writeReceipt: false,
        screens: [{
          screen_id: 'home', verdict: 'pass', ref_id: 'home',
          region_attest: [{ region: 'home_root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
        }],
      });
      const shotRel = 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png';
      const realHash = hashScreenshotFile(path.join(root, shotRel));
      const rdir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'reports');
      fs.mkdirSync(rdir, { recursive: true });
      fs.writeFileSync(path.join(rdir, 'critic-receipt.json'), JSON.stringify({
        critic_run_id: 'x', adapter: 'cursor', prompt_hash: 'x',
        input_provenance: 'verified', output_hash: '任意非空字符串',
        image_inputs: [{ path: shotRel, hash: realHash }],
      }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { details?: string };
      // t3b（f7a3d9c2）：降级语义不变，判据升级为 runner attestation 校验——手写 verified
      // 缺 attestation 段 → 不采信 + WARN（措辞随 t3b 更新，本测同步）。
      if (!/verified 主张不采信/.test(hit.details ?? '')) {
        throw new Error(`手写 verified 应被降级并 WARN：${(hit.details ?? '').slice(0, 300)}`);
      }
      if (!/缺 runner_attestation 段/.test(hit.details ?? '')) {
        throw new Error('降级原因应指向缺 runner_attestation（手写 verified 属冒充）');
      }
      if (!/生效档位=unverified/.test(hit.details ?? '')) {
        throw new Error('provenance 注记应显示生效档位=unverified（声明 verified 已降级）');
      }
      if (/candidate-pass\(verified\)/.test(hit.details ?? '')) {
        throw new Error('不得出现 candidate-pass(verified) 字样（attestation 未通过）');
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  // review-fix 轮4（codex P2）：evidence 路径绑定从子串 includes 收紧为期望全路径精确等值
  // ——父目录/路径片段含 run_id 的旁路（goal-runs/<run>-stale/…）必须拒；同一回执改指
  // canonical 路径（goal-runs/<run>/phases/testing/agent-events.jsonl）则全链走通=verified。
  run('round4_verified_evidence_path_exact_binding', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    process.env.MAISON_GOAL_RUN_ID = 'runx';
    process.env.MAISON_GOAL_ATTEMPT = 'i3';
    try {
      writeRev7Project(root, {
        uiScreens: ['home'],
        writeReceipt: false,
        screens: [{
          screen_id: 'home', verdict: 'pass', ref_id: 'home',
          region_attest: [{ region: 'home_root', verdict: 'no_diff', method: 'vl_screening', by: 'vl' }],
        }],
      });
      const shotRel = 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png';
      const realHash = hashScreenshotFile(path.join(root, shotRel));
      // claude structured_events 形态的验读事件（覆盖被评截图）
      const eventsContent = `${JSON.stringify({
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: shotRel } }] },
      })}\n`;
      const decoyRel = 'doc/features/bank-card/goal-runs/runx-stale/phases/testing/agent-events.jsonl';
      const canonicalRel = 'doc/features/bank-card/goal-runs/runx/phases/testing/agent-events.jsonl';
      for (const rel of [decoyRel, canonicalRel]) {
        fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        fs.writeFileSync(path.join(root, rel), eventsContent, 'utf-8');
      }
      const rdir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'reports');
      fs.mkdirSync(rdir, { recursive: true });
      const writeReceipt = (evidenceRel: string): void => {
        fs.writeFileSync(path.join(rdir, 'critic-receipt.json'), JSON.stringify({
          schema_version: '1.1', critic_run_id: 'runx-i3', adapter: 'claude', prompt_hash: 'cafebabe',
          input_provenance: 'verified', output_hash: '任意非空字符串',
          image_inputs: [{ path: shotRel, hash: realHash }],
          runner_attestation: {
            goal_run_id: 'runx',
            evidence_log_path: evidenceRel,
            evidence_log_hash: hashScreenshotFile(path.join(root, evidenceRel)),
            source: 'runner_transcript_audit',
          },
        }));
      };
      // ① 子串旁路：路径含 "runx" 片段但不在 canonical 位置 → 降级拒
      writeReceipt(decoyRel);
      const r1 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit1 = r1[0] as { details?: string };
      if (!/verified 主张不采信/.test(hit1.details ?? '') || !/未绑定当前 run 的 testing 阶段目录/.test(hit1.details ?? '')) {
        throw new Error(`子串含 run_id 的旁路路径应被拒（includes 不等于目录绑定）：${(hit1.details ?? '').slice(0, 400)}`);
      }
      // ② canonical 路径：runner 签发形态全链走通（路径等值+hash 重算+验读事件复核）→ verified 生效
      writeReceipt(canonicalRel);
      const r2 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit2 = r2[0] as { details?: string };
      if (/verified 主张不采信/.test(hit2.details ?? '')) {
        throw new Error(`canonical 路径的 runner 签发回执不应被降级：${(hit2.details ?? '').slice(0, 400)}`);
      }
      if (!/生效档位=verified/.test(hit2.details ?? '')) {
        throw new Error(`全链走通应呈现生效档位=verified：${(hit2.details ?? '').slice(0, 400)}`);
      }
    } finally {
      if (prevRunId !== undefined) process.env.MAISON_GOAL_RUN_ID = prevRunId; else delete process.env.MAISON_GOAL_RUN_ID;
      if (prevAttempt !== undefined) process.env.MAISON_GOAL_ATTEMPT = prevAttempt; else delete process.env.MAISON_GOAL_ATTEMPT;
      clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_finalized_verdict_without_evaluated_hash_warns', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const shotHash = hashScreenshotFile(shot);
      if (!shotHash) throw new Error('hash required');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'pass',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
          fidelity_score: 0.85,
          geometric_iou: 0.7,
          screenshot_hash: shotHash,
        }],
      }));
      const r = checkVisualDiff(baseCtx(root));
      const hit = r.find((x: { id: string; status: string; details?: string }) => x.id === 'visual_diff');
      if (!hit || hit.status !== 'WARN' || !/evaluated_screenshot_hash/.test(hit.details ?? '')) {
        throw new Error(`missing eval hash should WARN: ${JSON.stringify(hit)}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // F1：缺 defects 枚举在 pixel_1to1 下是 BLOCKER/FAIL（反绕过，与 reverse_missing 对称），补 [] 解除
  run('visual_diff_missing_defects_enum_pixel1to1_blocks', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const shotHash = hashScreenshotFile(shot);
      if (!shotHash) throw new Error('hash required');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'verified: human_confirmed', 'screens:',
        '  - id: home', '    priority: P0', '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }', 'tokens: {}', 'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      const baseScreen = {
        screen_id: 'home',
        verdict: 'pass',
        screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
        ref_id: 'home',
        fidelity_score: 0.9,
        geometric_iou: 0.9,
        screenshot_hash: shotHash,
        evaluated_screenshot_hash: shotHash,
        reverse_missing: [] as string[],
      };
      // defects 缺失 → BLOCKER/FAIL
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({ schema_version: '1.0', screens: [baseScreen] }));
      const r1 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r1.find((x: { id: string; status: string; severity: string; details?: string }) =>
        x.id === 'visual_diff_defects_enum' || /逐屏填写 defects/.test(x.details ?? ''));
      if (!hit || hit.status !== 'FAIL' || hit.severity !== 'BLOCKER') {
        throw new Error(`missing defects should BLOCKER/FAIL; got ids=${JSON.stringify(r1.map(x => ({ id: x.id, s: x.status, sev: x.severity })))}`);
      }
      // 补 defects:[] → 解除
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({ schema_version: '1.0', screens: [{ ...baseScreen, defects: [] }] }));
      const r2 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r2.some((x: { id: string; details?: string }) => x.id === 'visual_diff_defects_enum' || /逐屏填写 defects/.test(x.details ?? ''))) {
        throw new Error('defects:[] should clear the enum requirement');
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_capture_merge_preserves_verdict', () => {
    const hash = 'abc123def4567890';
    const existing = {
      screen_id: 'home',
      verdict: 'pass' as const,
      screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
      ref_id: 'home',
      fidelity_score: 0.82,
      geometric_iou: 0.71,
      screenshot_hash: hash,
      evaluated_screenshot_hash: hash,
    };
    const captured = {
      screen_id: 'home',
      verdict: 'pending' as const,
      screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home-new.png',
      ref_id: 'home',
      score_floor: 0.4,
    };
    const merged = mergeCapturedScreenEntry(existing, captured, hash);
    if (merged.verdict !== 'pass') throw new Error('verdict must be preserved when hash unchanged');
    if (merged.fidelity_score !== 0.82 || merged.geometric_iou !== 0.71) {
      throw new Error('scores must be preserved');
    }
    if (merged.screenshot_path !== captured.screenshot_path) throw new Error('shot path should refresh');
    if (merged.score_floor !== 0.4) throw new Error('score_floor should refresh');
    const { preserved } = mergeVisualDiffReports(
      { schema_version: '1.0', screens: [existing] },
      [{ entry: captured, hash }],
    );
    if (preserved !== 1) throw new Error(`expected preserved=1 got ${preserved}`);
  });

  run('visual_diff_capture_merge_invalidates_on_hash_change', () => {
    const oldHash = 'abc123def4567890';
    const newHash = 'fedcba9876543210';
    const existing = {
      screen_id: 'home',
      verdict: 'pass' as const,
      screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
      ref_id: 'home',
      fidelity_score: 0.82,
      geometric_iou: 0.71,
      screenshot_hash: oldHash,
      evaluated_screenshot_hash: oldHash,
    };
    const captured = {
      screen_id: 'home',
      verdict: 'pending' as const,
      screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
      ref_id: 'home',
      score_floor: 0.4,
    };
    const merged = mergeCapturedScreenEntry(existing, captured, newHash);
    if (merged.verdict !== 'pending') throw new Error('verdict must reset to pending on hash change');
    if (merged.fidelity_score !== undefined || merged.geometric_iou !== undefined) {
      throw new Error('scores must be cleared on invalidation');
    }
    const { preserved, invalidated } = mergeVisualDiffReports(
      { schema_version: '1.0', screens: [existing] },
      [{ entry: captured, hash: newHash }],
    );
    if (preserved !== 0 || invalidated !== 1) {
      throw new Error(`expected preserved=0 invalidated=1 got ${preserved}/${invalidated}`);
    }
  });

  run('round5_P1C_md_projection_reports_duplicate_hashes', () => {
    const dupHash = 'a2feda2fa5caca02';
    const report = {
      schema_version: '1.0',
      screens: [
        { screen_id: 'home_no_card', verdict: 'pending' as const, ref_id: 'home_no_card', screenshot_hash: dupHash, score_floor: 0.86 },
        { screen_id: 'mine', verdict: 'pending' as const, ref_id: 'mine', screenshot_hash: dupHash, score_floor: 0.98 },
        { screen_id: 'manage_non_local__overlay__0', verdict: 'warn' as const, ref_id: 'manage_non_local', screenshot_hash: 'f9c7e5f37c0a03f6', must_fix: ['半模态空态插画居中'] },
      ],
    };
    const groups = collectDuplicateHashGroups(report);
    if (groups.length !== 1 || !groups[0].includes('home_no_card') || !groups[0].includes('mine')) {
      throw new Error(`dup groups wrong: ${JSON.stringify(groups)}`);
    }
    const md = buildVisualDiffMdBody(report, { p0CaptureFailures: ['card_pack'] });
    if (!md.includes('screenshot_hash 非唯一')) throw new Error('md must flag non-unique hash');
    if (md.includes('各屏 screenshot_hash 唯一')) throw new Error('md must NOT claim unique when duplicates exist');
    if (!md.includes('半模态空态插画居中')) throw new Error('md must project must_fix from JSON');
    if (!md.includes('P0 采集失败：card_pack')) throw new Error('md must list p0CaptureFailures');
    if (!md.includes('自动生成，请勿手改')) throw new Error('md must carry do-not-edit banner');
  });

  run('round5_P1C_md_projection_unique_hashes_ok', () => {
    const report = {
      schema_version: '1.0',
      screens: [
        { screen_id: 'home_no_card', verdict: 'pass' as const, ref_id: 'home_no_card', screenshot_hash: 'aaaa000000000001', score_floor: 0.9 },
        { screen_id: 'mine', verdict: 'pass' as const, ref_id: 'mine', screenshot_hash: 'bbbb000000000002', score_floor: 0.95 },
      ],
    };
    if (collectDuplicateHashGroups(report).length !== 0) throw new Error('no dups expected');
    const md = buildVisualDiffMdBody(report);
    if (!md.includes('各屏 screenshot_hash 唯一')) throw new Error('md must affirm uniqueness');
    if (md.includes('screenshot_hash 非唯一')) throw new Error('md must not flag when unique');
    if (!md.includes('P0 采集失败：无')) throw new Error('md must say none when no p0 failures');
  });

  run('visual_diff_screen_slug_safe_paths', () => {
    const root = mkProject();
    try {
      if (sanitizeVisualDiffScreenSlug('') !== null) throw new Error('empty should fail');
      if (sanitizeVisualDiffScreenSlug('home') !== 'home') throw new Error('home slug');
      const paths = resolveShotPaths(root, 'bank-card', 'home');
      if (!paths || !paths.abs.endsWith(`${path.sep}shot-home.png`)) {
        throw new Error(JSON.stringify(paths));
      }
      const shotsDir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      const outside = resolveShotPaths(root, 'bank-card', 'x'.repeat(300));
      if (!outside) throw new Error('long slug should still resolve in dir');
      if (!path.resolve(outside.abs).startsWith(path.resolve(shotsDir) + path.sep)) {
        throw new Error('path escape');
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_capture_mock_skeleton', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        screenshotFn: ({ destAbs }) => {
          writeMinimalRedPng(destAbs, 12, 12);
          return { ok: true };
        },
      });
      if (!cap.ok || cap.screensWritten !== 1) throw new Error(JSON.stringify(cap));
      const raw = JSON.parse(fs.readFileSync(cap.jsonPath, 'utf-8'));
      const v = validateVisualDiffJson(raw, root, { authoritativeRefIds: new Set(['home']) });
      if (!v.ok) throw new Error(JSON.stringify(v));
      if (v.report.screens[0]?.verdict !== 'pending') throw new Error('expected pending skeleton');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  const twoScreenUiSpec = (root: string) => fs.writeFileSync(
    path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'),
    [
      'schema_version: "1.0"', 'verified: human_confirmed', 'screens:',
      '  - id: home', '    priority: P0', '    ref_id: home', '    root: { type: navigation_frame, order: 0 }',
      '  - id: card_pack', '    priority: P0', '    ref_id: card_pack', '    root: { type: page, order: 0 }',
      'tokens: {}', 'assets: []',
    ].join('\n'),
  );

  run('round5_P1A_navigated_capture_reaches_non_toplevel', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      twoScreenUiSpec(root);
      const events: string[] = [];
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        navConfig: { home: [], card_pack: [{ touch: { by_id: 'btn' } }, { wait_for: { by_text: '添加卡片' } }] },
        navExecutorFn: ({ screenId }) => { events.push(`nav:${screenId}`); return { ok: true }; },
        screenshotFn: ({ screenId, destAbs }) => { events.push(`shot:${screenId}`); writeMinimalRedPng(destAbs, 12, 12); return { ok: true }; },
      });
      if (!cap.ok) throw new Error(JSON.stringify(cap));
      const raw = JSON.parse(fs.readFileSync(cap.jsonPath, 'utf-8')) as { screens: Array<{ screen_id: string }> };
      const ids = raw.screens.map(s => s.screen_id);
      if (!ids.includes('home') || !ids.includes('card_pack')) throw new Error(`两屏都应采集（含非顶层 card_pack）：${ids}`);
      // 每屏 nav 在其 shot 之前
      if (events.indexOf('nav:card_pack') < 0 || events.indexOf('nav:card_pack') > events.indexOf('shot:card_pack')) {
        throw new Error(`nav 应在 shot 前：${events.join(',')}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('round5_P1A_nav_failure_records_capture_failure_no_shot', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      twoScreenUiSpec(root);
      const shotIds: string[] = [];
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        navConfig: { home: [], card_pack: [{ touch: { by_id: 'btn' } }] },
        navExecutorFn: ({ screenId }) => (screenId === 'card_pack' ? { ok: false, error: 'element not found' } : { ok: true }),
        screenshotFn: ({ screenId, destAbs }) => { shotIds.push(screenId); writeMinimalRedPng(destAbs, 12, 12); return { ok: true }; },
      });
      if (shotIds.includes('card_pack')) throw new Error('导航失败的屏不应截图（避免截错屏）');
      if (!(cap.p0CaptureFailures ?? []).includes('card_pack')) throw new Error('导航失败应记 p0CaptureFailures');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('round5_P1A_navEnabled_missing_screen_no_bare_capture', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      twoScreenUiSpec(root);
      const shotIds: string[] = [];
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        navConfig: { home: [] }, // card_pack 缺条目
        navExecutorFn: () => ({ ok: true }),
        screenshotFn: ({ screenId, destAbs }) => { shotIds.push(screenId); writeMinimalRedPng(destAbs, 12, 12); return { ok: true }; },
      });
      if (shotIds.includes('card_pack')) throw new Error('缺 nav 条目的屏不应裸采（防多屏截同一帧）');
      if (!(cap.p0CaptureFailures ?? []).includes('card_pack')) throw new Error('缺 nav 条目应记 p0CaptureFailures');
      if (!shotIds.includes('home')) throw new Error('有条目（空步骤直达）的 home 应正常采集');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('round5_P1A_overlay_navigated_capture_X1', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      fs.writeFileSync(
        path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'),
        [
          'schema_version: "1.0"', 'verified: human_confirmed', 'screens:',
          '  - id: home', '    priority: P0', '    ref_id: home', '    root: { type: navigation_frame, order: 0 }',
          '  - id: manage_non_local', '    priority: P0', '    ref_id: manage_non_local',
          '    root: { type: overlay_panel, order: 0 }',
          'tokens: {}', 'assets: []',
        ].join('\n'),
      );
      const events: string[] = [];
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        // X1：nav key 后缀(__manage_non_local_root)与采集 overlay id(__overlay__0)不同、同基 → 须归一化命中
        navConfig: { home: [], manage_non_local__overlay__manage_non_local_root: [{ touch: { by_text: '管理非本机卡片' } }] },
        navExecutorFn: ({ screenId }) => { events.push(`nav:${screenId}`); return { ok: true }; },
        screenshotFn: ({ screenId, destAbs }) => { events.push(`shot:${screenId}`); writeMinimalRedPng(destAbs, 12, 12); return { ok: true }; },
      });
      const raw = JSON.parse(fs.readFileSync(cap.jsonPath, 'utf-8')) as { screens: Array<{ screen_id: string; ref_id?: string }> };
      const overlayEntry = raw.screens.find(s => s.screen_id.startsWith('manage_non_local__overlay__'));
      if (!overlayEntry) throw new Error(`overlay 应被导航采集（X1 归一化）：${raw.screens.map(s => s.screen_id)}`);
      if (overlayEntry.ref_id !== 'manage_non_local') throw new Error(`overlay ref_id 应为基屏：${overlayEntry.ref_id}`);
      if (!events.some(e => e.startsWith('nav:manage_non_local__overlay__'))) throw new Error(`overlay 应被导航：${events.join(',')}`);
      if (!events.some(e => e.startsWith('shot:manage_non_local__overlay__'))) throw new Error(`overlay 应被截图：${events.join(',')}`);
      // review4 FP 根治：root=overlay 的 base 屏由 overlay 循环采集，主循环不得把它记为 p0 失败
      if ((cap.p0CaptureFailures ?? []).includes('manage_non_local')) throw new Error('base overlay 屏不应记 p0CaptureFailures');
      if (events.some(e => e === 'nav:manage_non_local' || e === 'shot:manage_non_local')) throw new Error('base overlay 屏不应在主循环重复导航/截图');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('round5_P1A_no_nav_skips_non_toplevel_backcompat', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      twoScreenUiSpec(root);
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        screenshotFn: ({ destAbs }) => { writeMinimalRedPng(destAbs, 12, 12); return { ok: true }; },
      });
      const raw = JSON.parse(fs.readFileSync(cap.jsonPath, 'utf-8')) as { screens: Array<{ screen_id: string }> };
      const ids = raw.screens.map(s => s.screen_id);
      if (!ids.includes('home')) throw new Error('顶层 home 应采集');
      if (ids.includes('card_pack')) throw new Error('无 nav 时非顶层屏应跳过（向后兼容）');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_all_skipped_not_pass', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [{
          screen_id: 'home',
          verdict: 'skipped',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
        }],
      }));
      const r = checkVisualDiff(baseCtx(root));
      const hit = r.find((x: { id: string; status: string; severity?: string }) => x.id === 'visual_diff');
      if (!hit || hit.status !== 'FAIL' || hit.severity !== 'BLOCKER') {
        throw new Error(`P0 all skipped on new_or_changed must BLOCKER FAIL: ${JSON.stringify(hit)}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('authoritative_ref_source_ref_routing', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const uxDir = path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ux');
      fs.mkdirSync(uxDir, { recursive: true });
      const homePng = path.join(uxDir, 'home.png');
      const page2Png = path.join(uxDir, 'page2.png');
      writeMinimalRedPng(homePng, 20, 20);
      writeMinimalColorPng(page2Png, 20, 20, 0x0000ffff);
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'visual_handoff:',
        '  kind: repo_assets',
        '  authoritative_refs:',
        '    - id: home',
        `      path: doc/features/bank-card/spec/ux/home.png`,
        '    - id: page2',
        `      path: doc/features/bank-card/spec/ux/page2.png`,
        '```',
      ].join('\n');
      const ctx = baseCtx(root);
      const index = buildAuthoritativeRefImageIndex(ctx, specMd);
      const pickHome = resolveRefSourceImage(index, 'home');
      const pickPage2 = resolveRefSourceImage(index, 'page2');
      if (path.resolve(pickHome.path!) !== path.resolve(homePng)) {
        throw new Error(`home pick ${pickHome.path} != ${homePng}`);
      }
      if (path.resolve(pickPage2.path!) !== path.resolve(page2Png)) {
        throw new Error(`page2 pick ${pickPage2.path} != ${page2Png}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('asset_acquisition_path_escape_skipped', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const uxDir = path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ux');
      fs.mkdirSync(uxDir, { recursive: true });
      const homePng = path.join(uxDir, 'home.png');
      writeMinimalRedPng(homePng, 30, 30);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), [
        '```yaml',
        'ui_change: new_or_changed',
        'visual_handoff:',
        '  kind: repo_assets',
        '  authoritative_refs:',
        '    - id: home',
        '      path: doc/features/bank-card/spec/ux/home.png',
        '```',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        'tokens: {}',
        'assets:',
        '  - key: evil',
        '    acquisition: crop',
        '    source_ref: home',
        '    source_bbox: [0.1, 0.1, 0.2, 0.2]',
        '    human_crop_confirmed: true',
        '    resolved_path: ../../../../../../etc/evil.png',  // 逃逸
      ].join('\n'));
      const r = checkAssetAcquisition(baseCtx(root, { feature: 'bank-card' }));
      const hit = r.find((x: { id: string; details?: string; status?: string }) => x.id === 'asset_acquisition');
      if (!hit || hit.status !== 'WARN' || !/逃逸/.test(hit.details ?? '')) {
        throw new Error(`expected path-escape WARN: ${JSON.stringify(r)}`);
      }
      // 确认没有写到 project-root 外
      if (fs.existsSync(path.resolve(root, '../../../../../../etc/evil.png'))) {
        throw new Error('escaped file was written!');
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('struct_score_duplicate_id_not_full', () => {
    // 两子节点共用 id → mapped 序不得重复计数同一映射
    const mappings = {
      components: [
        { ui_spec_node_id: 'home', contract_component: 'BankCardPage' },
        { ui_spec_node_id: 'dup', contract_component: 'AddCardButton' },
      ],
    };
    const mapped = mappedComponentSequenceForScreen(
      {
        id: 'home',
        priority: 'P0',
        root: {
          type: 'navigation_frame',
          order: 0,
          children: [
            { id: 'dup', type: 'action_button', order: 0 },
            { id: 'dup', type: 'action_button', order: 1 },
          ],
        },
      },
      mappings,
    );
    if (mapped.length !== 2 || mapped.filter(x => x === 'AddCardButton').length !== 1) {
      throw new Error(`duplicate id must not double-count mapping: ${JSON.stringify(mapped)}`);
    }
    const cov = mappingCoverageForScreen(
      {
        id: 'home',
        priority: 'P0',
        root: {
          type: 'navigation_frame',
          order: 0,
          children: [
            { id: 'dup', type: 'action_button', order: 0 },
            { id: 'dup', type: 'action_button', order: 1 },
          ],
        },
      },
      mappings,
    );
    if (cov.mapped !== 2 || cov.mappable !== 2) {
      throw new Error(`duplicate id coverage inflated: ${JSON.stringify(cov)}`);
    }
  });

  run('fidelity_deferrals_unsigned_blocker', () => {
    const root = mkProject();
    try {
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'fidelity_deferrals:',
        '  - element_id: search_bar',
        '    reason: defer test',
        '```',
      ].join('\n');
      const r = checkFidelityGovernance(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'fidelity_deferrals_strict_contract' && x.status === 'FAIL');
      if (!hit || hit.severity !== 'BLOCKER') throw new Error(JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G1：goal-mode-auto 自签伪造人类章 → 不算人签 → pixel_1to1 下 BLOCKER（复刻 homepage）
  run('fidelity_deferrals_goal_mode_auto_self_sign_blocker', () => {
    const root = mkProject();
    try {
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'fidelity_deferrals:',
        '  - element_id: search_bar',
        '    reason: defer test',
        '    human_signed: true',
        '    signed_by: goal-mode-auto',
        '```',
      ].join('\n');
      const r = checkFidelityGovernance(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'fidelity_deferrals_strict_contract' && x.status === 'FAIL');
      if (!hit || hit.severity !== 'BLOCKER') throw new Error('goal-mode-auto 自签被当成了人签：' + JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // legacy 人名不能改变 strict contract。
  run('fidelity_deferrals_real_human_sign_is_inert', () => {
    const root = mkProject();
    try {
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'fidelity_deferrals:',
        '  - element_id: search_bar',
        '    reason: defer test',
        '    human_signed: true',
        '    signed_by: alice',
        '```',
      ].join('\n');
      const r = checkFidelityGovernance(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'fidelity_deferrals_strict_contract' && x.status === 'FAIL');
      if (!hit) throw new Error('legacy 真人签字不得放行 strict defer：' + JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G2：1:1 意图识别 helper（正负样本）
  run('detect_pixel_1to1_intent', () => {
    const pos = ['页面布局完全参考 1.首页.jpg', '像素级还原', '严格按设计图', '1比1还原', 'pixel-perfect', '完全按照原图'];
    for (const t of pos) {
      if (!detectPixel1to1Intent(t)) throw new Error('应识别为 1:1 意图：' + t);
    }
    const neg = ['普通需求，结构对齐即可', '参考一下整体风格', ''];
    for (const t of neg) {
      if (detectPixel1to1Intent(t)) throw new Error('误判为 1:1 意图：' + t);
    }
  });

  // G2 弱兜底 nudge：semantic_layout 但 spec 文本含 1:1 措辞 → WARN
  run('fidelity_target_intent_nudge_warn', () => {
    const root = mkProject();
    try {
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: semantic_layout',
        '```',
        '',
        '本需求页面布局完全参考 1.首页-无卡.jpg。',
      ].join('\n');
      const r = checkFidelityGovernance(baseCtx(root), specMd);
      const hit = r.find(x => x.id === 'fidelity_target_intent_nudge' && x.status === 'WARN');
      if (!hit) throw new Error('未对 semantic_layout + 1:1 措辞发 nudge：' + JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // P2 真实 homepage 组合回归：headless + 原始需求含"完全参考" + spec 降 semantic_layout → BLOCKER
  run('homepage_combo_headless_1to1_requirement_semantic_layout_blocker', () => {
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      const reqDir = path.join(root, 'doc', 'features', '原始需求');
      fs.mkdirSync(reqDir, { recursive: true });
      fs.writeFileSync(path.join(reqDir, '原始需求.md'), '本需求页面布局完全参考 1.首页-无卡.jpg，数据全部 mock。');
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: semantic_layout',
        'visual_handoff:',
        '  kind: screenshot_pack',
        '  authoritative_refs:',
        '    - id: home',
        '      path: doc/features/原始需求/1.png',
        'fidelity_deferrals:',
        '  - element_id: search_bar',
        '    human_signed: true',
        '    signed_by: goal-mode-auto',
        '```',
      ].join('\n');
      const r = checkFidelityGovernance(baseCtx(root), specMd);
      const blocker = r.find(x => x.id === 'fidelity_target_intent_nudge' && x.severity === 'BLOCKER' && x.status === 'FAIL');
      if (!blocker) throw new Error('homepage 组合（原始需求 1:1 + spec 降档 + headless）未判 BLOCKER：' + JSON.stringify(r));
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // E2（多模态降级阶梯 plan d4a8f3c6）：能力钳制 clampFidelityByCapability / effective context
  // ==========================================================================

  run('E2 clampFidelityByCapability: hasVision → 从不钳制（三档皆保留）', () => {
    for (const desired of ['pixel_1to1', 'semantic_layout', 'reference_only'] as const) {
      const r = clampFidelityByCapability(desired, { hasVision: true, ocrAvailable: false });
      if (r.effective !== desired || r.clamped) throw new Error(`hasVision 不应钳制 ${desired}：${JSON.stringify(r)}`);
    }
  });

  run('E2 clampFidelityByCapability: 无视觉+OCR可用 → pixel_1to1 钳至 semantic_layout，其余不钳', () => {
    const pixel = clampFidelityByCapability('pixel_1to1', { hasVision: false, ocrAvailable: true });
    if (pixel.effective !== 'semantic_layout' || !pixel.clamped || pixel.reason !== 'no_vision_ocr_available') {
      throw new Error('pixel_1to1 应钳至 semantic_layout：' + JSON.stringify(pixel));
    }
    const semantic = clampFidelityByCapability('semantic_layout', { hasVision: false, ocrAvailable: true });
    if (semantic.effective !== 'semantic_layout' || semantic.clamped) throw new Error('semantic_layout 不应被钳：' + JSON.stringify(semantic));
    const ref = clampFidelityByCapability('reference_only', { hasVision: false, ocrAvailable: true });
    if (ref.effective !== 'reference_only' || ref.clamped) throw new Error('reference_only 不应被钳：' + JSON.stringify(ref));
  });

  run('E2 clampFidelityByCapability: 无视觉+无OCR → 一律钳至 reference_only 地板', () => {
    const pixel = clampFidelityByCapability('pixel_1to1', { hasVision: false, ocrAvailable: false });
    const semantic = clampFidelityByCapability('semantic_layout', { hasVision: false, ocrAvailable: false });
    if (pixel.effective !== 'reference_only' || pixel.reason !== 'no_vision_no_ocr') throw new Error('pixel 应钳地板：' + JSON.stringify(pixel));
    if (semantic.effective !== 'reference_only' || semantic.reason !== 'no_vision_no_ocr') throw new Error('semantic 应钳地板：' + JSON.stringify(semantic));
    const ref = clampFidelityByCapability('reference_only', { hasVision: false, ocrAvailable: false });
    if (ref.clamped) throw new Error('已在地板不应再报 clamped：' + JSON.stringify(ref));
  });

  run('E2 resolveEffectiveFidelityContext: 合成 effective + 保留 declared（不改写意图）', () => {
    const raw = {
      fidelityTarget: 'pixel_1to1' as const,
      assetAcquisitionMode: 'user_dir' as const,
      effectiveAssetAcquisitionMode: 'user_dir' as const,
      fidelityDeferrals: [],
    };
    const out = resolveEffectiveFidelityContext(raw, { hasVision: false, ocrAvailable: true });
    if (out.fidelityTarget !== 'semantic_layout') throw new Error('effective 应钳：' + JSON.stringify(out));
    if (out.declaredFidelityTarget !== 'pixel_1to1') throw new Error('declared 须保留原始意图：' + JSON.stringify(out));
    if (!out.fidelityClamped || out.fidelityClampReason !== 'no_vision_ocr_available') throw new Error(JSON.stringify(out));
    // 素材模式字段透传不变
    if (out.assetAcquisitionMode !== 'user_dir' || out.effectiveAssetAcquisitionMode !== 'user_dir') throw new Error(JSON.stringify(out));
  });

  run('E2 reference_only 新枚举：isPixel1to1=false，fidelityRatchetFailOrWarn 走非 pixel 路径（同 semantic_layout）', () => {
    const ctx = baseCtx(mkProject(), { fidelityTarget: 'reference_only' });
    try {
      if (isPixel1to1(ctx)) throw new Error('reference_only 不应被判 pixel_1to1');
      const soft = fidelityRatchetFailOrWarn(ctx, true);
      if (soft.severity !== 'MAJOR' || soft.status !== 'WARN') throw new Error('reference_only 应走软路径：' + JSON.stringify(soft));
    } finally {
      fs.rmSync(ctx.projectRoot, { recursive: true, force: true });
    }
  });

  // 与 homepage_combo_headless_1to1_requirement_semantic_layout_blocker 同场景，唯一变量=能力钳制生效——
  // cursor 硬冲突修正：这不再是"agent 擅自降级"BLOCKER，是合法的能力降级，不得阻断 headless 继续跑。
  run('E2 fidelityGovernance: 能力钳制生效时 1:1 措辞 + 降档 → 不 BLOCKER，改报 capability_clamped PASS', () => {
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      const reqDir = path.join(root, 'doc', 'features', '原始需求');
      fs.mkdirSync(reqDir, { recursive: true });
      fs.writeFileSync(path.join(reqDir, '原始需求.md'), '本需求页面布局完全参考 1.首页-无卡.jpg，数据全部 mock。');
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'visual_handoff:',
        '  kind: screenshot_pack',
        '  authoritative_refs:',
        '    - id: home',
        '      path: doc/features/原始需求/1.png',
        '```',
      ].join('\n');
      const ctx = baseCtx(root, {
        fidelityTarget: 'semantic_layout',
        declaredFidelityTarget: 'pixel_1to1',
        fidelityClamped: true,
        fidelityClampReason: 'no_vision_ocr_available',
      });
      const r = checkFidelityGovernance(ctx, specMd);
      const blocker = r.find(x => x.id === 'fidelity_target_intent_nudge' && x.severity === 'BLOCKER');
      if (blocker) throw new Error('能力钳制不应再走 intent_nudge BLOCKER：' + JSON.stringify(r));
      const clampedNote = r.find(x => x.id === 'fidelity_target_capability_clamped' && x.status === 'PASS');
      if (!clampedNote) throw new Error('应产出 capability_clamped PASS 说明：' + JSON.stringify(r));
      const declared = r.find(x => x.id === 'fidelity_target_declared');
      if (!declared || !String(declared.details).includes('能力钳制')) throw new Error('首屏声明须提示钳制事实：' + JSON.stringify(declared));
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // P1 修正回归（codex review）：declared=semantic_layout（agent 自己没如实声明 1:1，与能力
  // 钳制无关的独立违规）——即便之后又被钳到 reference_only 地板，也不能被误判为"desired 已保留
  // pixel_1to1"的合法降级；这种情况仍须走 intent_nudge 追责。
  run('E2 P1 修正: declared≠pixel_1to1 时即便 capabilityClamped 也不得豁免 intent_nudge（不能谎称 desired 已保留）', () => {
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      const reqDir = path.join(root, 'doc', 'features', '原始需求');
      fs.mkdirSync(reqDir, { recursive: true });
      fs.writeFileSync(path.join(reqDir, '原始需求.md'), '本需求页面布局完全参考 1.首页-无卡.jpg，数据全部 mock。');
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: semantic_layout',
        'visual_handoff:',
        '  kind: screenshot_pack',
        '  authoritative_refs:',
        '    - id: home',
        '      path: doc/features/原始需求/1.png',
        '```',
      ].join('\n');
      // declared=semantic_layout（agent 自己没声明 1:1），能力又把它进一步钳到 reference_only 地板。
      const ctx = baseCtx(root, {
        fidelityTarget: 'reference_only',
        declaredFidelityTarget: 'semantic_layout',
        fidelityClamped: true,
        fidelityClampReason: 'no_vision_no_ocr',
      });
      const r = checkFidelityGovernance(ctx, specMd);
      const falseClampPass = r.find(x => x.id === 'fidelity_target_capability_clamped');
      if (falseClampPass) throw new Error('declared≠pixel_1to1 不得豁免为合法钳制：' + JSON.stringify(r));
      const blocker = r.find(x => x.id === 'fidelity_target_intent_nudge' && x.severity === 'BLOCKER' && x.status === 'FAIL');
      if (!blocker) throw new Error('declared 本身未如实声明 1:1，仍须 intent_nudge BLOCKER：' + JSON.stringify(r));
      if (!String(blocker.details).includes('reference_only')) throw new Error('details 应如实附注即便声明也会被钳到的档位：' + JSON.stringify(blocker));
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // E0（多模态降级阶梯 plan d4a8f3c6）：能力感知 phase prompt 支撑函数
  // ==========================================================================

  run('E0 detectUiRelevantRequirement: 真实需求文本命中；纯后端逻辑需求不命中', () => {
    const uiText = '银行卡开卡需求，含7个页面：1)添加银行卡页面...参考图在doc/features/原始需求/1-银行卡/目录下，严格按参考图还原结构、颜色、布局。';
    if (!detectUiRelevantRequirement(uiText)) throw new Error('真实银行卡需求文本应命中 UI 相关');
    const backendText = '实现一个定时批量导出 CSV 到对象存储的后台任务，失败重试 3 次并记录审计日志。';
    if (detectUiRelevantRequirement(backendText)) throw new Error('纯后端需求不应误判 UI 相关：' + backendText);
    if (detectUiRelevantRequirement(undefined) || detectUiRelevantRequirement('')) throw new Error('空/undefined 应为 false');
  });

  run('E0 discoverReferenceImagesForOcrPrescan: 三级顺序——①需求文本目录引用优先', () => {
    const root = mkProject();
    try {
      const reqDir = path.join(root, 'doc', 'features', '原始需求', '1-银行卡');
      fs.mkdirSync(reqDir, { recursive: true });
      fs.writeFileSync(path.join(reqDir, '1.首页.png'), 'fake-png-bytes');
      fs.writeFileSync(path.join(reqDir, 'not-an-image.txt'), 'ignore me');
      // 同时准备一个 ux-reference/ 干扰项——应优先命中①而非③
      const uxRefDir = path.join(root, 'doc', 'features', 'bank-card', 'ux-reference');
      fs.mkdirSync(uxRefDir, { recursive: true });
      fs.writeFileSync(path.join(uxRefDir, 'decoy.png'), 'decoy');
      const requirement = '参考图在doc/features/原始需求/1-银行卡/目录下，严格按参考图还原。';
      const found = discoverReferenceImagesForOcrPrescan(root, 'bank-card', requirement);
      if (found.length !== 1) throw new Error('应只找到 1 张图（.txt 不算）：' + JSON.stringify(found));
      if (!found[0].includes('1.首页.png')) throw new Error('应命中需求文本引用的目录：' + JSON.stringify(found));
      if (found.some(f => f.includes('decoy'))) throw new Error('不应误采 ux-reference 干扰项（①优先于③）：' + JSON.stringify(found));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('E0 discoverReferenceImagesForOcrPrescan: 需求文本无路径引用 → 回退②ux-reference/', () => {
    const root = mkProject();
    try {
      const uxRefDir = path.join(root, 'doc', 'features', 'bank-card', 'ux-reference');
      fs.mkdirSync(uxRefDir, { recursive: true });
      fs.writeFileSync(path.join(uxRefDir, 'home.jpg'), 'fake');
      const found = discoverReferenceImagesForOcrPrescan(root, 'bank-card', '银行卡开卡需求，含7个页面，请参考截图设计。');
      if (found.length !== 1 || !found[0].includes('home.jpg')) throw new Error('应回退到 ux-reference/：' + JSON.stringify(found));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('E0 discoverReferenceImagesForOcrPrescan: ③扫不到图源 → 空数组（不造假分母）', () => {
    const root = mkProject();
    try {
      const found = discoverReferenceImagesForOcrPrescan(root, 'bank-card', '银行卡开卡需求，无参考图，纯文字描述。');
      if (found.length !== 0) throw new Error('无图源应返回空数组：' + JSON.stringify(found));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('E0 loadProfileOcrToolkit/probeProfileOcrAvailable: hmos-app 有工具链；generic 无（优雅降级非报错）', () => {
    const hmosDir = path.join(DEFAULT_LAYOUT.frameworkRoot, 'profiles', 'hmos-app');
    const genericDir = path.join(DEFAULT_LAYOUT.frameworkRoot, 'profiles', 'generic');
    const hmosToolkit = loadProfileOcrToolkit(hmosDir);
    if (!hmosToolkit) throw new Error('hmos-app 应有 ocr-toolkit');
    if (typeof hmosToolkit.isOcrAvailable !== 'function' || typeof hmosToolkit.ocrImageWords !== 'function') {
      throw new Error('hmos-app toolkit 缺方法：' + JSON.stringify(Object.keys(hmosToolkit)));
    }
    const genericToolkit = loadProfileOcrToolkit(genericDir);
    if (genericToolkit !== null) throw new Error('generic 无 OCR 资产，应返回 null（优雅降级）');
    if (probeProfileOcrAvailable(genericDir) !== false) throw new Error('generic 的 probeProfileOcrAvailable 应为 false');
  });

  // cursor review（E6 后复核）：resolveOcrAvailableForRun 此前只被 harness-runner.ts/goal-runner.ts
  // 间接覆盖，未有直连单测——补上，锁定"profile 环境 OR 金丝雀 ocr_capable 信号"的口径。
  run('cursor review: resolveOcrAvailableForRun 直连单测——profile 环境 OR 金丝雀 ocr_capable 信号', () => {
    const genericDir = path.join(DEFAULT_LAYOUT.frameworkRoot, 'profiles', 'generic');
    const root = mkProject();
    try {
      if (resolveOcrAvailableForRun(root, genericDir, 'chrys') !== false) {
        throw new Error('generic 无 OCR 工具链 + 无金丝雀缓存 → 应为 false');
      }
      writeLocalConfig(root, {
        schema_version: '1.0',
        // plan c7d2e9a4：ocr_capable 负结论 24h TTL + 须当前 probe_version
        vision: { canary: { adapter: 'chrys', verdict: 'ocr_capable', probed_at: new Date(Date.now() - 60_000).toISOString(), probe_version: VISION_CANARY_PROBE_VERSION } },
      });
      if (resolveOcrAvailableForRun(root, genericDir, 'chrys') !== true) {
        throw new Error('generic 无 OCR 工具链，但金丝雀 verdict=ocr_capable 且 adapter 匹配 → 应 OR 为 true');
      }
      if (resolveOcrAvailableForRun(root, genericDir, 'claude') !== false) {
        throw new Error('金丝雀缓存 adapter=chrys ≠ 查询 adapter=claude → 应视为不匹配，仍 false');
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // P1-G1：headless 下 human_signed:true 但缺 signed_by → 视为自签 → BLOCKER（不可绕过）
  run('fidelity_deferrals_headless_missing_signer_blocker', () => {
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'fidelity_deferrals:',
        '  - element_id: search_bar',
        '    human_signed: true',
        '```',
      ].join('\n');
      const r = checkFidelityGovernance(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'fidelity_deferrals_strict_contract' && x.status === 'FAIL' && x.severity === 'BLOCKER');
      if (!hit) throw new Error('headless 缺 signed_by 被当人签：' + JSON.stringify(r));
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G3 地基：ui-spec 捕获保真字段（variant/align/width_ratio/layout_group/bg_color）schema 校验
  run('ui_spec_schema_g3_capture_fields', () => {
    const okErrors = validateUiSpecSchema({
      schema_version: '1.0',
      verified: 'human_confirmed',
      screens: [{
        id: 'home', priority: 'P0', ref_id: 'home',
        root: {
          type: 'navigation_frame', order: 0, bg_color: 'wallet.page_bg', children: [
            { id: 'cta', type: 'action_button', order: 0, variant: 'ghost', align: 'end', width_ratio: 0.4, layout_group: 'card_pack_row' },
          ],
        },
      }],
      tokens: {}, assets: [],
    } as unknown as Parameters<typeof validateUiSpecSchema>[0]);
    if (okErrors.length) throw new Error('合法 G3 字段被误拒：' + JSON.stringify(okErrors));

    const badErrors = validateUiSpecSchema({
      schema_version: '1.0',
      screens: [{
        id: 'home', priority: 'P0',
        root: { type: 'action_button', order: 0, variant: 'solid', width_ratio: 2 },
      }],
      tokens: {}, assets: [],
    } as unknown as Parameters<typeof validateUiSpecSchema>[0]);
    if (!badErrors.some(e => /variant/.test(e)) || !badErrors.some(e => /width_ratio/.test(e))) {
      throw new Error('非法 variant/width_ratio 未被拒：' + JSON.stringify(badErrors));
    }
  });

  // T5：global_elements schema 校验（合法放行 + 坏配置拒，避免门禁误判/失效）
  run('ui_spec_schema_global_elements', () => {
    const base = (ge: unknown) => ({
      schema_version: '1.0',
      screens: [{ id: 'home', priority: 'P0', root: { type: 'navigation_frame', order: 0 } }],
      tokens: {}, assets: [], global_elements: ge,
    } as unknown as Parameters<typeof validateUiSpecSchema>[0]);

    const ok = validateUiSpecSchema(base([
      { id: 'bottom_tab', texts: ['首页', '我的'], owner_screen_ids: ['home', 'mine'], band: { start: 0.85 } },
    ]));
    if (ok.some(e => /global_elements/.test(e))) throw new Error('合法 global_elements 被误拒：' + JSON.stringify(ok));

    // owner_screen_ids 空数组 → 拒（否则全屏误判越界）
    const emptyOwner = validateUiSpecSchema(base([{ id: 'g', texts: ['x'], owner_screen_ids: [] }]));
    if (!emptyOwner.some(e => /owner_screen_ids/.test(e))) throw new Error('owner_screen_ids:[] 未被拒');

    // owner_screen_ids 含空串 → 拒
    const blankOwner = validateUiSpecSchema(base([{ id: 'g', texts: ['x'], owner_screen_ids: [''] }]));
    if (!blankOwner.some(e => /owner_screen_ids/.test(e))) throw new Error("owner_screen_ids:[''] 未被拒");

    // texts 空 → 拒
    const emptyTexts = validateUiSpecSchema(base([{ id: 'g', texts: [], owner_screen_ids: ['home'] }]));
    if (!emptyTexts.some(e => /texts/.test(e))) throw new Error('texts:[] 未被拒');

    // band.end < start → 拒（band 永不命中）
    const badBand = validateUiSpecSchema(base([{ id: 'g', texts: ['x'], owner_screen_ids: ['home'], band: { start: 0.85, end: 0.5 } }]));
    if (!badBand.some(e => /band\.end/.test(e))) throw new Error('band.end<start 未被拒：' + JSON.stringify(badBand));
  });

  // G3 drift 守卫：ui-spec.schema.json（SSOT）的 G3 字段须与 runtime validator 的 enum/约束一致
  run('ui_spec_schema_json_g3_fields_synced', () => {
    const schemaPath = path.resolve(__dirname, '../../schemas/ui-spec.schema.json');
    const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'));
    const props = schema?.definitions?.componentNode?.properties ?? {};
    const variantEnum = props.variant?.enum;
    if (!Array.isArray(variantEnum) || variantEnum.join(',') !== [...BUTTON_VARIANT_ENUM].join(',')) {
      throw new Error('schema variant enum 与 validator 漂移：' + JSON.stringify(variantEnum));
    }
    const alignEnum = props.align?.enum;
    if (!Array.isArray(alignEnum) || alignEnum.join(',') !== [...ALIGN_ENUM].join(',')) {
      throw new Error('schema align enum 与 validator 漂移：' + JSON.stringify(alignEnum));
    }
    if (props.width_ratio?.type !== 'number' || props.width_ratio?.minimum !== 0 || props.width_ratio?.maximum !== 1) {
      throw new Error('schema width_ratio 约束缺失/漂移：' + JSON.stringify(props.width_ratio));
    }
    for (const k of ['layout_group', 'bg_color']) {
      if (props[k]?.type !== 'string') throw new Error(`schema 缺 ${k}: string`);
    }
  });

  // G3 Slice 2：pixel_1to1 下 P0 action_button 缺 variant → BLOCKER（捕获强制）
  run('capture_style_fields_pixel1to1_missing_variant_blocker', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - id: cta',
        '          type: action_button',
        '          order: 0',
        '          text: 添加管理卡片',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const specMd = '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n';
      const r = checkCaptureStyleFields(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'capture_style_fields' && x.status === 'FAIL' && x.severity === 'BLOCKER');
      if (!hit) throw new Error('缺 variant 未判 BLOCKER：' + JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G3 Slice 2 防误拒：声明 variant → PASS
  run('capture_style_fields_variant_declared_pass', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - id: cta',
        '          type: action_button',
        '          order: 0',
        '          variant: ghost',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const specMd = '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n';
      const r = checkCaptureStyleFields(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      if (r.find(x => x.id === 'capture_style_fields' && x.status === 'FAIL')) {
        throw new Error('声明了 variant 仍 FAIL：' + JSON.stringify(r));
      }
      if (!r.find(x => x.id === 'capture_style_fields' && x.status === 'PASS')) {
        throw new Error('声明 variant 未 PASS：' + JSON.stringify(r));
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G3 Slice 2：semantic_layout 零噪声（不强制 variant）
  run('capture_style_fields_semantic_layout_skipped', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root: { type: action_button, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const specMd = '```yaml\nui_change: new_or_changed\nfidelity_target: semantic_layout\n```\n';
      const r = checkCaptureStyleFields(baseCtx(root), specMd);
      if (r.length !== 0) throw new Error('semantic_layout 不应产出（零噪声）：' + JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G3 Slice 3：按钮填充分类纯函数（实心/透明/无）
  run('has_solid_button_background', () => {
    if (!hasSolidButtonBackground("Button('x').backgroundColor($r('app.color.brand_primary'))")) {
      throw new Error('实心 backgroundColor 应判 true');
    }
    if (hasSolidButtonBackground("Button('x').backgroundColor(Color.Transparent)")) {
      throw new Error('Color.Transparent 不应判 true');
    }
    if (hasSolidButtonBackground("Button('x').fontSize(16)")) {
      throw new Error('无 backgroundColor 不应判 true');
    }
  });

  // G3 Slice 3：声明 variant=ghost 但单 Button struct 被实心填充 → WARN（静态早警）
  run('variant_parity_ghost_but_solid_fill_warn', () => {
    const root = mkProject();
    try {
      fs.mkdirSync(path.join(root, 'doc', 'features', 'bank-card', 'plan'), { recursive: true });
      fs.writeFileSync(
        path.join(root, 'doc', 'features', 'bank-card', 'plan', 'visual-parity.yaml'),
        ['components:', '  - ui_spec_node_id: cta', '    contract_component: CtaButton'].join('\n'),
      );
      const etsDir = path.join(root, 'features', 'wallet', 'src', 'main', 'ets');
      fs.mkdirSync(etsDir, { recursive: true });
      fs.writeFileSync(path.join(etsDir, 'Cta.ets'), [
        '@Component',
        'struct CtaButton {',
        '  build() {',
        "    Button('添加管理卡片').backgroundColor($r('app.color.brand_primary'))",
        '  }',
        '}',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - id: cta',
        '          type: action_button',
        '          order: 0',
        '          variant: ghost',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const doc = loadUiSpecFile(uiSpecAbsPath(root, 'bank-card'))!;
      const ctx = baseCtx(root, {
        featureSpec: { feature: 'bank-card', contracts: { modules: [{ package_path: 'features/wallet' }] } },
      } as unknown as Partial<CheckContext>);
      const issues = collectVariantParityIssues(ctx, doc, false);
      if (!issues.some(i => i.kind === 'variant' && i.id === 'cta')) {
        throw new Error('ghost 按钮实心填充未告警：' + JSON.stringify(issues));
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G4：brand_logo 既无真实素材也未显式占位（会被通用图标冒充）→ pixel_1to1 BLOCKER
  run('brand_asset_honesty_impersonation_blocker', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - id: huawei_card',
        '          type: content_display',
        '          order: 0',
        '          icon: { kind: brand_logo, ref: huawei_card_logo }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const r = checkAssetManifest(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r.find(x => x.id === 'brand_asset_honesty' && x.status === 'FAIL' && x.severity === 'BLOCKER');
      if (!hit) throw new Error('brand_logo 无素材无占位未判 BLOCKER：' + JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('c6a3d918 blind approximate repo_ref stays real; absent asset stays unverified placeholder', () => {
    const root = mkProject();
    try {
      const advisory = { hasVision: false, assetAcquisitionMode: 'approximate', ocrJsonPaths: [], referenceImagePaths: [], toolEventProvenance: 'none', effectiveFidelity: 'reference_only', ocrAvailable: false, fidelityClamped: false } as unknown as Parameters<typeof buildCapabilityBlock>[0];
      const prompt = buildCapabilityBlock(advisory).join('\n');
      if (!prompt.includes('acquisition: repo_ref') || !prompt.includes('verified: unverified')) throw new Error('素材复用提示缺失');
      const specDir = path.join(root, 'doc', 'features', 'bank-card', 'spec');
      fs.writeFileSync(path.join(specDir, 'spec.md'), '```yaml\nui_change: new_or_changed\n```');
      const asset = path.join(root, 'logo.svg');
      fs.writeFileSync(asset, '<svg xmlns="http://www.w3.org/2000/svg"><text>Bank</text></svg>');
      fs.writeFileSync(path.join(root, 'BrandHeader.ets'), "Image($rawfile('logo.svg')) // existing bank header logo reference\n");
      const uiPath = path.join(specDir, 'ui-spec.yaml');
      for (const available of [true, false]) {
        const body = [ 'schema_version: "1.0"', 'verified: unverified',
          'screens: [{id: home, priority: P0, root: {type: navigation_frame, order: 0, children: [{id: bank_logo, type: content_display, order: 0, asset_ref: logo}]}}]', 'tokens: {}', 'assets:',
          '  - key: logo', `    acquisition: ${available ? 'repo_ref' : 'placeholder'}`,
          ...(available ? ['    resolved_path: logo.svg'] : ['    placeholder: true', '    rationale: 无可用素材']) ].join('\n');
        fs.writeFileSync(uiPath, body);
        const results = checkAssetAcquisition(baseCtx(root, { fidelityTarget: 'reference_only', effectiveAssetAcquisitionMode: 'approximate' }));
        const loaded = loadUiSpecFile(uiPath)!;
        if (loaded.verified !== 'unverified' || loaded.assets![0].acquisition !== (available ? 'repo_ref' : 'placeholder')) throw new Error('消费者改写素材/验真语义');
        if (available && (loaded.assets![0].placeholder || loaded.assets![0].resolved_path !== 'logo.svg')) throw new Error('可用 repo_ref 被占位');
        if (!available && !loaded.assets![0].placeholder) throw new Error('缺素材未披露占位');
        if (results.some(r => r.status === 'FAIL')) throw new Error(JSON.stringify(results));
      }
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  // G4 防误判：brand_logo 显式标 placeholder → 走占位诚实路径，不判 impersonation
  run('brand_asset_honesty_placeholder_not_impersonation', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - id: huawei_card',
        '          type: content_display',
        '          order: 0',
        '          icon: { kind: brand_logo, ref: huawei_card_logo }',
        'tokens: {}',
        'assets:',
        '  - key: huawei_card_logo',
        '    acquisition: repo_ref',
        '    placeholder: true',
        '    rationale: 无真实素材',
      ].join('\n'));
      const r = checkAssetManifest(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r.find(x => x.id === 'brand_asset_honesty')) {
        throw new Error('显式占位被误判为 impersonation：' + JSON.stringify(r));
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // x-capture-bug：两屏撞 screenshot_hash（Tab 未切换/截同一屏）→ pixel_1to1 BLOCKER
  run('visual_diff_hash_collision_pixel1to1_blocker', () => {
    const root = mkProject();
    try {
      const dtDir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing');
      const shotDir = path.join(dtDir, 'device-screenshots');
      fs.mkdirSync(shotDir, { recursive: true });
      // 两屏写入相同字节 → 相同真实 hash（复刻 home/mine 撞 d3bea384…）
      fs.writeFileSync(path.join(shotDir, 'shot-home.png'), 'identical-bytes');
      fs.writeFileSync(path.join(shotDir, 'shot-page2.png'), 'identical-bytes');
      const h = hashScreenshotFile(path.join(shotDir, 'shot-home.png'));
      if (!h) throw new Error('hash 计算失败');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        '  - id: page2',
        '    priority: P0',
        '    ref_id: page2',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n');
      fs.writeFileSync(path.join(dtDir, 'visual-diff.md'), '# diff');
      const shotRel = 'doc/features/bank-card/device-testing/device-screenshots';
      const mk = (id: string) => ({
        screen_id: id, verdict: 'pass', ref_id: id,
        screenshot_path: `${shotRel}/shot-${id}.png`,
        fidelity_score: 0.9, geometric_iou: 0.9,
        screenshot_hash: h, evaluated_screenshot_hash: h, reverse_missing: [],
      });
      fs.writeFileSync(path.join(shotDir, 'visual-diff.json'),
        JSON.stringify({ schema_version: '1.0', screens: [mk('home'), mk('page2')] }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const blocker = r.find((x: { severity?: string; status: string; details?: string }) =>
        x.severity === 'BLOCKER' && x.status === 'FAIL' && /screenshot_hash|未切换/.test(x.details ?? ''));
      if (!blocker) throw new Error('撞 hash 在 pixel_1to1 未升 BLOCKER：' + JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G4b：未确认的 crop 资产在 pixel_1to1 → asset_crop_confirm_required BLOCKER（goal 模式 halt-confirm 门禁）
  run('asset_crop_confirm_required_pixel1to1_blocker', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const refPng = path.join(root, 'doc', 'features', 'bank-card', 'ux-reference', 'home.png');
      fs.mkdirSync(path.dirname(refPng), { recursive: true });
      writeMinimalRedPng(refPng, 40, 40);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'visual_handoff:',
        '  kind: screenshot_pack',
        '  authoritative_refs:',
        '    - id: home',
        '      path: doc/features/bank-card/ux-reference/home.png',
        '```',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets:',
        '  - key: bank_logo',
        '    acquisition: crop',
        '    source_ref: home',
        '    source_bbox: [0, 0, 0.5, 0.5]',
      ].join('\n'));
      const r = checkAssetAcquisition(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r.find(x => x.id === 'asset_crop_confirm_required')) {
        throw new Error('crop 输入不应再等待人工授权：' + JSON.stringify(r));
      }
      if (!r.find(x => x.id === 'asset_acquisition' && x.status === 'PASS')) {
        throw new Error('source_ref/source_bbox 完整时应进入确定性裁剪：' + JSON.stringify(r));
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G4b 残留闭合：headless 下 human_crop_confirmed=true 但无 crop_confirmed_by = 自报 → 仍挡 BLOCKER
  run('crop_confirm_headless_auto_forge_blocked', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      const refPng = path.join(root, 'doc', 'features', 'bank-card', 'ux-reference', 'home.png');
      fs.mkdirSync(path.dirname(refPng), { recursive: true });
      writeMinimalRedPng(refPng, 40, 40);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        ['```yaml', 'ui_change: new_or_changed', 'fidelity_target: pixel_1to1', 'visual_handoff:', '  kind: screenshot_pack', '  authoritative_refs:', '    - id: home', '      path: doc/features/bank-card/ux-reference/home.png', '```'].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets:',
        '  - key: bank_logo',
        '    acquisition: crop',
        '    source_ref: home',
        '    source_bbox: [0, 0, 0.5, 0.5]',
        '    human_crop_confirmed: true',
      ].join('\n'));
      const r = checkAssetAcquisition(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r.find(x => x.id === 'asset_crop_confirm_required')) {
        throw new Error('legacy human_crop_confirmed 不应制造人工门禁：' + JSON.stringify(r));
      }
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // G4b 防误挡：headless 下用户自然语言授权 crop_confirmed_by=user_requirement → 放行裁剪，不进确认门禁
  run('crop_confirm_headless_explicit_confirmer_ok', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      const refPng = path.join(root, 'doc', 'features', 'bank-card', 'ux-reference', 'home.png');
      fs.mkdirSync(path.dirname(refPng), { recursive: true });
      writeMinimalRedPng(refPng, 40, 40);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        ['```yaml', 'ui_change: new_or_changed', 'fidelity_target: pixel_1to1', 'visual_handoff:', '  kind: screenshot_pack', '  authoritative_refs:', '    - id: home', '      path: doc/features/bank-card/ux-reference/home.png', '```'].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets:',
        '  - key: bank_logo',
        '    acquisition: crop',
        '    source_ref: home',
        '    source_bbox: [0, 0, 0.5, 0.5]',
        '    human_crop_confirmed: true',
        '    crop_confirmed_by: user_requirement',
      ].join('\n'));
      const r = checkAssetAcquisition(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r.find(x => x.id === 'asset_crop_confirm_required')) {
        throw new Error('用户需求授权 crop_confirmed_by=user_requirement 被误挡：' + JSON.stringify(r));
      }
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // 外部 framework 审批 signer helper 不得被 feature 授权哨兵/自动身份冒充。
  run('p0_6_external_signer_helper_rejects_feature_sentinels', () => {
    const { isHumanVerified } = require('../../scripts/utils/fidelity-shared');
    for (const forged of ['user_requirement', ' User_Requirement ', 'goal-mode-auto', '', undefined]) {
      if (isHumanVerified(forged)) throw new Error(`isHumanVerified 应拒 ${JSON.stringify(forged)}`);
    }
    for (const human of ['alice', '张三', 'sheng qsq']) {
      if (!isHumanVerified(human)) throw new Error(`isHumanVerified 应收真人名 ${human}`);
    }
  });

  // G4b 端到端：headless + crop_confirmed_by=user_requirement（用户 NL 授权）→ 闸门放行、进裁剪路径
  run('crop_user_requirement_headless_enters_crop', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
    try {
      process.env.MAISON_GOAL_HEADLESS = '1';
      const refPng = path.join(root, 'doc', 'features', 'bank-card', 'ux-reference', 'home.png');
      fs.mkdirSync(path.dirname(refPng), { recursive: true });
      writeMinimalRedPng(refPng, 60, 60);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        ['```yaml', 'ui_change: new_or_changed', 'fidelity_target: pixel_1to1', 'visual_handoff:', '  kind: screenshot_pack', '  authoritative_refs:', '    - id: home', '      path: doc/features/bank-card/ux-reference/home.png', '```'].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets:',
        '  - key: bank_logo',
        '    acquisition: crop',
        '    source_ref: home',
        '    source_bbox: [0, 0, 0.5, 0.5]',
        '    human_crop_confirmed: true',
        '    crop_confirmed_by: user_requirement',
      ].join('\n'));
      const r = checkAssetAcquisition(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r.find(x => x.id === 'asset_crop_confirm_required')) {
        throw new Error('user_requirement 前置授权被误挡进确认门禁：' + JSON.stringify(r));
      }
      const acq = r.find(x => x.id === 'asset_acquisition');
      if (!acq || !/裁图/.test(acq.details ?? '')) {
        throw new Error('user_requirement 授权下未进入裁剪路径：' + JSON.stringify(r));
      }
    } finally {
      if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
      else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('capture_completeness_missing_ref_elements_blocker', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const specMd = '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n';
      const r = checkCaptureCompleteness(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'capture_completeness' && x.status === 'FAIL');
      if (!hit) throw new Error(JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('capture_completeness_covers_ref_elements', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ref-elements.yaml'), [
        'schema_version: "1.0"',
        'elements:',
        '  - element_id: search_bar',
        '    disposition: implement',
        '  - element_id: promo_badge',
        '    disposition: implement',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    must_have_elements: [search_bar, promo_badge]',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - id: search_bar',
        '          type: search_field',
        '          order: 0',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const specMd = '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n';
      const r = checkCaptureCompleteness(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'capture_completeness' && x.status === 'PASS');
      if (!hit) throw new Error(JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('asset_manifest_pixel1to1_placeholder_warn', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets:',
        '  - key: bank_logo',
        '    placeholder: true',
        '    rationale: pending',
      ].join('\n'));
      const r = checkAssetManifest(baseCtx(root, {
        fidelityTarget: 'pixel_1to1',
        effectiveAssetAcquisitionMode: 'user_dir',
      }));
      const hit = r.find(x => x.id === 'asset_placeholder_manifest');
      if (!hit || hit.status !== 'FAIL' || hit.severity !== 'BLOCKER') {
        throw new Error(JSON.stringify(r));
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('ref_elements_defer_unsigned_blocker', () => {
    const root = mkProject();
    try {
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ref-elements.yaml'), [
        'schema_version: "1.0"',
        'elements:',
        '  - element_id: search_bar',
        '    disposition: defer',
      ].join('\n'));
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        '```',
      ].join('\n');
      const r = checkFidelityGovernance(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd);
      const hit = r.find(x => x.id === 'ref_elements_strict_defer' && x.status === 'FAIL');
      if (!hit || hit.severity !== 'BLOCKER') throw new Error(JSON.stringify(r));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual_diff_dedup_does_not_mask_fail', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const ddir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(ddir, { recursive: true });
      const shot = path.join(ddir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const hash = hashScreenshotFile(shot);
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\nfidelity_target: pixel_1to1\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    ref_id: home',
        '    root: { type: navigation_frame, order: 0 }',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(ddir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.0',
        screens: [
          {
            screen_id: 'home',
            verdict: 'fail',
            screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
            ref_id: 'home',
            must_fix: ['missing search bar'],
            screenshot_hash: hash,
            evaluated_screenshot_hash: hash,
            reverse_missing: ['search_bar'],
          },
          {
            screen_id: 'dup',
            verdict: 'pass',
            screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
            ref_id: 'home',
            fidelity_score: 0.9,
            geometric_iou: 0.8,
            screenshot_hash: hash,
            evaluated_screenshot_hash: hash,
            reverse_missing: [],
          },
        ],
      }));
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r.find(x => x.id === 'visual_diff');
      if (!hit || hit.status !== 'FAIL' || hit.severity !== 'BLOCKER') {
        throw new Error(`fail must win over dedup WARN: ${JSON.stringify(hit)}`);
      }
      if (!/must-fix|reverse diff|screenshot_hash/.test(hit.details ?? '')) {
        throw new Error(`expected aggregated details: ${hit.details}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('scan_struct_resource_refs_scoped_to_struct_body', () => {
    const root = mkProject();
    try {
      const modDir = path.join(root, 'entry', 'src', 'main', 'ets', 'pages');
      fs.mkdirSync(modDir, { recursive: true });
      fs.writeFileSync(path.join(modDir, 'BankPage.ets'), [
        '@Component',
        'struct OtherRow {',
        '  build() {',
        "    Text().fontColor($r('app.color.brand_cmb'))",
        '  }',
        '}',
        '',
        '@Component',
        'struct BankLogoRow {',
        '  build() {',
        "    Text('logo')",
        '  }',
        '}',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'contracts.yaml'), [
        'modules:',
        '  - module_id: entry',
        '    package_path: entry',
      ].join('\n'));
      const body = extractStructBody(fs.readFileSync(path.join(modDir, 'BankPage.ets'), 'utf-8'), 'BankLogoRow');
      if (!body || /brand_cmb/.test(body)) throw new Error(`BankLogoRow body leaked: ${body}`);
      const otherBody = extractStructBody(fs.readFileSync(path.join(modDir, 'BankPage.ets'), 'utf-8'), 'OtherRow');
      if (!otherBody || !/brand_cmb/.test(otherBody)) throw new Error('OtherRow should contain brand_cmb');

      const contracts = {
        modules: [{ name: 'entry', layer: 'presentation', format: 'HAP', change_type: 'modify', package_path: 'entry' }],
      } as NonNullable<CheckContext['featureSpec']['contracts']>;
      const logoRefs = scanStructResourceRefs(root, contracts, 'BankLogoRow');
      const otherRefs = scanStructResourceRefs(root, contracts, 'OtherRow');
      if (logoRefs.has('app.color.brand_cmb')) throw new Error(`BankLogoRow should not inherit OtherRow ref: ${[...logoRefs]}`);
      if (!otherRefs.has('app.color.brand_cmb')) throw new Error(`OtherRow missing ref: ${[...otherRefs]}`);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('extract_struct_body_ignores_braces_in_strings', () => {
    const src = [
      '@Component',
      'struct BankLogoRow {',
      "  private hint: string = 'brace in copy: { not a block }';",
      '  build() {',
      "    Text('logo').fontColor($r('app.color.brand_cmb'))",
      '  }',
      '}',
    ].join('\n');
    const body = extractStructBody(src, 'BankLogoRow');
    if (!body) throw new Error('body not extracted');
    if (!body.includes('app.color.brand_cmb')) throw new Error(`missing color ref in body: ${body}`);
    if (!body.includes('brace in copy')) throw new Error('string content lost');
    const other = extractStructBody(src + '\n@Component struct Tail { build() { Text("x") } }', 'Tail');
    if (!other || body.includes('struct Tail')) throw new Error('body swallowed tail struct');
  });

  run('collect_resource_refs_ignores_comment_and_string', () => {
    const src = [
      'struct BankLogoRow {',
      '  build() {',
      "    // TODO: Text().fontColor($r('app.color.brand_cmb'))",
      "    const note = \"fake $r('app.color.brand_dce')\";",
      "    Text('logo').fontColor($r('app.color.brand_cmb'))",
      '  }',
      '}',
    ].join('\n');
    const body = extractStructBody(src, 'BankLogoRow');
    if (!body) throw new Error('no body');
    const refs = collectResourceRefsInActiveCode(body);
    if (!refs.has('app.color.brand_cmb')) throw new Error(`missing real ref: ${[...refs]}`);
    if (refs.has('app.color.brand_dce')) throw new Error(`comment/string ref leaked: ${[...refs]}`);
    if (refs.size !== 1) throw new Error(`expected 1 ref got ${refs.size}: ${[...refs]}`);
  });

  run('extract_struct_body_ignores_commented_struct_declaration', () => {
    const src = [
      '/* legacy struct BankLogoRow {',
      "  build() { Text().fontColor($r('app.color.brand_cmb')) }",
      '} */',
      '@Component',
      'struct BankLogoRow {',
      '  build() {',
      "    Text('logo')",
      '  }',
      '}',
    ].join('\n');
    const body = extractStructBody(src, 'BankLogoRow');
    if (!body || /brand_cmb/.test(body)) {
      throw new Error(`commented struct leaked into body: ${body}`);
    }
    const contracts = {
      modules: [{ name: 'entry', layer: 'presentation', format: 'HAP', change_type: 'modify', package_path: 'entry' }],
    } as NonNullable<CheckContext['featureSpec']['contracts']>;
    const root = mkProject();
    try {
      const modDir = path.join(root, 'entry', 'src', 'main', 'ets');
      fs.mkdirSync(modDir, { recursive: true });
      fs.writeFileSync(path.join(modDir, 'Page.ets'), src);
      const refs = scanStructResourceRefs(root, contracts, 'BankLogoRow');
      if (refs.size > 0) throw new Error(`comment-only struct must not bind: ${[...refs]}`);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('extract_struct_body_only_commented_struct_returns_null', () => {
    const src = [
      '// struct BankLogoRow {',
      "//   build() { Text().fontColor($r('app.color.brand_cmb')) }",
      '// }',
    ].join('\n');
    if (extractStructBody(src, 'BankLogoRow') !== null) {
      throw new Error('commented-only struct should not extract');
    }
  });

  run('semantic_color_binding_fails_without_struct_level_ref', () => {
    const root = mkProject();
    try {
      const modDir = path.join(root, 'entry', 'src', 'main', 'ets', 'pages');
      const resDir = path.join(root, 'entry', 'src', 'main', 'resources', 'base', 'element');
      fs.mkdirSync(modDir, { recursive: true });
      fs.mkdirSync(resDir, { recursive: true });
      fs.writeFileSync(path.join(resDir, 'color.json'), JSON.stringify({ color: { brand_cmb: '#C7000B' } }));
      fs.writeFileSync(path.join(modDir, 'BankPage.ets'), [
        '@Component struct OtherRow { build() { Text().fontColor($r(\'app.color.brand_cmb\')) } }',
        '@Component struct BankLogoRow { build() { Text(\'logo\') } }',
      ].join('\n'));
      const vpDir = path.join(root, 'doc', 'features', 'bank-card', 'plan');
      fs.mkdirSync(vpDir, { recursive: true });
      fs.writeFileSync(path.join(vpDir, 'visual-parity.yaml'), [
        'mappings:',
        '  components:',
        '    - ui_spec_node_id: bank_logo',
        '      contract_component: BankLogoRow',
      ].join('\n'));
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ui-spec.yaml'), [
        'schema_version: "1.0"',
        'verified: human_confirmed',
        'screens:',
        '  - id: home',
        '    priority: P0',
        '    root:',
        '      type: navigation_frame',
        '      order: 0',
        '      children:',
        '        - id: bank_logo',
        '          type: content_display',
        '          order: 0',
        '          color_ref: brand.cmb',
        '          semantic_role: brand_primary',
        'tokens: {}',
        'assets: []',
      ].join('\n'));
      const ctx = baseCtx(root, {
        fidelityTarget: 'pixel_1to1',
        featureSpec: {
          feature: 'bank-card',
          contracts: {
            modules: [{ name: 'entry', layer: 'presentation', format: 'HAP', change_type: 'modify', package_path: 'entry' }],
          } as NonNullable<CheckContext['featureSpec']['contracts']>,
        },
      });
      const doc = loadUiSpecFile(uiSpecAbsPath(root, 'bank-card'));
      if (!doc) throw new Error('ui-spec load failed');
      const issues = collectSemanticColorBindingIssues(ctx, doc, false);
      const hit = issues.find(i => i.id === 'bank_logo' || i.detail.includes('BankLogoRow'));
      if (!hit) throw new Error(`expected struct-level binding fail: ${JSON.stringify(issues)}`);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('jimp_crop_and_sample_xywh', () => {
    if (!isJimpAvailable()) return;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jimp-'));
    try {
      const src = path.join(root, 'src.png');
      const out = path.join(root, 'crop.png');
      writeMinimalRedPng(src, 100, 100);
      const crop = cropAssetFromBbox(src, [0.2, 0.2, 0.4, 0.4], out);
      if (!crop.ok || !fs.existsSync(out)) throw new Error(`crop failed: ${crop.error}`);
      const sample = sampleColorFromBbox(src, [0.35, 0.35, 0.1, 0.1]);
      if (!sample.sampled || sample.hex !== '#FF0000') {
        throw new Error(`sample got ${JSON.stringify(sample)}`);
      }
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // t4b（plan f7a3d9c2）：静稳采样进正式链 + unstable 独立 id 降档
  // ==========================================================================

  /** t4b 夹具：单 P0 顶层屏 uiDoc + 可编程 shot/dump mock */
  function quiesceUiDoc(): { screens: Array<Record<string, unknown>>; tokens: Record<string, unknown>; assets: unknown[] } {
    return {
      screens: [{ id: 'home', priority: 'P0', root: { type: 'navigation_frame', order: 0, children: [] } }],
      tokens: {},
      assets: [],
    };
  }

  function quiesceDumpJson(extraNode = false): string {
    return JSON.stringify({
      schema_version: 'hylyre-hypium-ui-dump-v1',
      tree: {
        attributes: { bounds: '[0,0][100,200]', type: 'Screen', text: '', id: '', key: '', clickable: 'false' },
        children: [{
          attributes: { bounds: '[0,10][100,200]', type: 'root', text: '', id: '', key: '', clickable: 'false' },
          children: extraNode
            ? [{ attributes: { bounds: '[0,20][50,40]', type: 'Button', text: 'x', id: 'x', key: '', clickable: 'true' }, children: [] }]
            : [],
        }],
      },
    });
  }

  run('f7a3_t4b_capture_quiescence_stable_and_unstable_and_conservation', () => {
    if (!isJimpAvailable()) return;
    // ①稳定：双拍一致 → captured + probe 侧车 + records
    {
      const root = mkProject();
      try {
        let shots = 0;
        const cap = captureVisualDiff({
          projectRoot: root,
          feature: 'bank-card',
          uiDoc: quiesceUiDoc() as unknown as Parameters<typeof captureVisualDiff>[0]['uiDoc'],
          quiescenceSampling: true,
          screenshotFn: ({ destAbs }) => {
            shots++;
            writeMinimalRedPng(destAbs, 10, 10);
            return { ok: true };
          },
          layoutDumpFn: ({ destAbs }) => {
            fs.writeFileSync(destAbs, quiesceDumpJson(), 'utf-8');
            return { ok: true };
          },
        });
        if (!cap.ok) throw new Error(`采集应成功：${JSON.stringify(cap.errors)}`);
        if (shots !== 2) throw new Error(`静稳路径每屏应 2 shot（shot₁+shot₂），实际 ${shots}`);
        const rep = JSON.parse(fs.readFileSync(cap.jsonPath, 'utf-8')) as { screens: Array<{ layout_dump_status?: string }> };
        if (rep.screens[0].layout_dump_status !== 'captured') {
          throw new Error(`稳定屏应 captured：${JSON.stringify(rep.screens[0])}`);
        }
        const qDir = path.join(cap.reportDir, '_quiescence');
        if (!fs.existsSync(path.join(qDir, 'home.records.json'))) throw new Error('records 侧车缺失');
      } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    }
    // ②持续不稳（每拍不同色）→ unstable + reason，不算采集失败
    {
      const root = mkProject();
      try {
        let n = 0;
        const cap = captureVisualDiff({
          projectRoot: root,
          feature: 'bank-card',
          uiDoc: quiesceUiDoc() as unknown as Parameters<typeof captureVisualDiff>[0]['uiDoc'],
          quiescenceSampling: true,
          screenshotFn: ({ destAbs }) => {
            n++;
            writeMinimalColorPng(destAbs, 10, 10, n % 2 === 0 ? 0x00ff00ff : 0xff0000ff);
            return { ok: true };
          },
          layoutDumpFn: ({ destAbs }) => {
            fs.writeFileSync(destAbs, quiesceDumpJson(), 'utf-8');
            return { ok: true };
          },
        });
        if (!cap.ok) throw new Error(`unstable 不是采集失败：${JSON.stringify(cap.errors)}`);
        const rep = JSON.parse(fs.readFileSync(cap.jsonPath, 'utf-8')) as {
          screens: Array<{ layout_dump_status?: string; layout_dump_unstable_reason?: string }>;
        };
        if (rep.screens[0].layout_dump_status !== 'unstable' || rep.screens[0].layout_dump_unstable_reason !== 'image_drift') {
          throw new Error(`应标 unstable/image_drift：${JSON.stringify(rep.screens[0])}`);
        }
        if ((cap.p0CaptureFailures ?? []).length !== 0) throw new Error('unstable 不入 p0CaptureFailures');
      } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    }
    // ③守恒：不开 quiescenceSampling → 每屏 1 shot、无 _quiescence 目录（旧行为不变）
    {
      const root = mkProject();
      try {
        let shots = 0;
        const cap = captureVisualDiff({
          projectRoot: root,
          feature: 'bank-card',
          uiDoc: quiesceUiDoc() as unknown as Parameters<typeof captureVisualDiff>[0]['uiDoc'],
          screenshotFn: ({ destAbs }) => {
            shots++;
            writeMinimalRedPng(destAbs, 10, 10);
            return { ok: true };
          },
          layoutDumpFn: ({ destAbs }) => {
            fs.writeFileSync(destAbs, quiesceDumpJson(), 'utf-8');
            return { ok: true };
          },
        });
        if (!cap.ok) throw new Error(JSON.stringify(cap.errors));
        if (shots !== 1) throw new Error(`t6b 守恒：flag 关闭每屏应 1 shot，实际 ${shots}`);
        if (fs.existsSync(path.join(cap.reportDir, '_quiescence'))) throw new Error('t6b 守恒：不得产生 _quiescence 侧车');
      } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
    }
  });

  run('f7a3_t4b_unstable_screen_t8_downgrades_to_separate_id', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      // pixel_1to1 + P0 屏 forbidden_overlap 真违反 + layout_dump_status=unstable →
      // 不出 visual_diff_layout_invariants FAIL；出独立 id WARN；免 t2 转录。
      const dir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      const shot = path.join(dir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const h = hashScreenshotFile(shot);
      fs.writeFileSync(
        uiSpecAbsPath(root, 'bank-card'),
        JSON.stringify({
          schema_version: '1.0',
          screens: [{
            id: 'home', priority: 'P0',
            forbidden_overlap: [['close', 'bank_surface']],
            root: { type: 'navigation_frame', order: 0, children: [
              { id: 'close', type: 'button', text: '关闭' },
              { id: 'bank_surface', type: 'image' },
            ] },
          }],
          tokens: {}, assets: [],
        }),
        'utf-8',
      );
      // 运行时 dump：close 与 bank_surface 真相交（A1 hard 靶）
      fs.writeFileSync(path.join(dir, 'layout-home.json'), JSON.stringify({
        schema_version: 'hylyre-hypium-ui-dump-v1',
        tree: {
          attributes: { bounds: '[0,0][1000,2000]', type: 'Screen', text: '', id: '', key: '', clickable: 'false' },
          children: [{
            attributes: { bounds: '[0,100][1000,2000]', type: 'root', text: '', id: '', key: '', clickable: 'false' },
            children: [
              { attributes: { bounds: '[100,200][400,400]', type: 'Button', text: '关闭', id: 'close', key: '', clickable: 'true' }, children: [] },
              { attributes: { bounds: '[300,300][700,600]', type: 'Image', text: '', id: 'bank_surface', key: '', clickable: 'true' }, children: [] },
            ],
          }],
        },
      }), 'utf-8');
      fs.writeFileSync(path.join(dir, 'visual-diff.json'), JSON.stringify({
        schema_version: '1.1',
        screens: [{
          screen_id: 'home', verdict: 'fail',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home', evaluated_screenshot_hash: h, screenshot_hash: h,
          layout_dump_status: 'unstable', layout_dump_unstable_reason: 'image_drift',
          must_fix: ['修复重叠'], reverse_missing: [],
          defects: [{ class: 'overlap', element: 'close', bbox: [0.1, 0.1, 0.2, 0.2], severity: 'major', note: 'x', must_fix_refs: [0] }],
        }],
      }), 'utf-8');
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { details?: string };
      const d = hit.details ?? '';
      if (!/unstable 屏降档/.test(d)) throw new Error(`应出独立 id 的 unstable WARN：${d.slice(0, 400)}`);
      if (/【T8 布局不变量违反/.test(d)) throw new Error('unstable 屏不得走 hard FAIL 通道（A 类不豁免的方向是降档，不是照判）');
      if (/【t2 发现未落账】/.test(d)) throw new Error('unstable 屏 findings 免 t2 转录');
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // B07 D2（plan 6e4a2c8b）V3：T8 hard 命中（A1_forbidden_overlap）被一条 severity=minor、
  // finding_id 对上的 defect"消账" → visual_diff_finding_transcription 出"hard 命中被降级"；
  // 当前绑定的 hard 不受 best_effort 软化；改 major 仅消除转录缺口，真实几何缺陷仍拦。
  run('b07_v3_t8_hard_finding_transcribed_as_minor_is_intercepted', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      const dir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      const shot = path.join(dir, 'shot-home.png');
      writeMinimalRedPng(shot, 10, 10);
      const h = hashScreenshotFile(shot);
      const hap = path.join(root, 'app.hap');
      fs.writeFileSync(hap, 'current-t8-build');
      fs.mkdirSync(path.join(root, 'skills'), { recursive: true });
      const reports = path.join(root, 'doc/features/bank-card/testing/reports');
      fs.mkdirSync(reports, { recursive: true });
      fs.writeFileSync(path.join(reports, 'device-test-install.meta.json'), JSON.stringify({ hapPath: hap }));
      const fp = require('../../../profiles/hmos-app/harness/build-fingerprint').computeHapBuildFingerprint(hap);
      fs.writeFileSync(
        uiSpecAbsPath(root, 'bank-card'),
        JSON.stringify({
          schema_version: '1.0',
          screens: [{
            id: 'home', priority: 'P0',
            forbidden_overlap: [['close', 'bank_surface']],
            root: { type: 'navigation_frame', order: 0, children: [
              { id: 'close', type: 'button', text: '关闭' },
              { id: 'bank_surface', type: 'image' },
            ] },
          }],
          tokens: {}, assets: [],
        }),
        'utf-8',
      );
      // 运行时 dump 已采集（captured）：close 与 bank_surface 真相交 → A1_forbidden_overlap hard
      fs.writeFileSync(path.join(dir, 'layout-home.json'), JSON.stringify({
        schema_version: 'hylyre-hypium-ui-dump-v1',
        tree: {
          attributes: { bounds: '[0,0][1000,2000]', type: 'Screen', text: '', id: '', key: '', clickable: 'false' },
          children: [{
            attributes: { bounds: '[0,100][1000,2000]', type: 'root', text: '', id: '', key: '', clickable: 'false' },
            children: [
              { attributes: { bounds: '[100,200][400,400]', type: 'Button', text: '关闭', id: 'close', key: '', clickable: 'true' }, children: [] },
              { attributes: { bounds: '[300,300][700,600]', type: 'Image', text: '', id: 'bank_surface', key: '', clickable: 'true' }, children: [] },
            ],
          }],
        },
      }), 'utf-8');
      const writeDiff = (severity: 'minor' | 'major', findingId: string | null): void => {
        fs.writeFileSync(path.join(dir, 'visual-diff.json'), JSON.stringify({
          schema_version: '1.1',
          screens: [{
            screen_id: 'home', verdict: 'fail',
            screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
            ref_id: 'home', evaluated_screenshot_hash: h, screenshot_hash: h, evaluated_build_fingerprint: fp,
            layout_dump_status: 'captured',
            must_fix: ['修复重叠'], reverse_missing: [],
            defects: [{
              class: 'overlap', element: 'close', bbox: [0.1, 0.1, 0.2, 0.2], severity, note: 'x', must_fix_refs: [0],
              ...(findingId ? { source: { producer: 'T8', finding_id: findingId, signal: 'A1_forbidden_overlap' } } : {}),
            }],
          }],
        }), 'utf-8');
      };
      const hardCtx = () => baseCtx(root, { fidelityTarget: 'pixel_1to1' });
      const softCtx = () => baseCtx(root, { fidelityTarget: 'pixel_1to1', acceptanceStrictness: 'best_effort' });
      const details = (r: unknown[]): string => ((r[0] as { details?: string }).details ?? '');
      const fingerprintable = (r: unknown[]): unknown =>
        ((r[0] as { structured?: { fingerprintable?: boolean } }).structured ?? {}).fingerprintable;
      // ① 先取真实 finding_id（不预填 source：命中"发现未落账"，从行文里读 id）
      writeDiff('major', null);
      const probe = details(checkVisualDiff(hardCtx()));
      const m = /home\[A1_forbidden_overlap#([0-9a-f]{16})\]/.exec(probe);
      if (!m) throw new Error(`夹具须产出 A1_forbidden_overlap hard 发现：${probe.slice(0, 600)}`);
      const findingId = m[1];
      // ② hard 合同：minor 消账 → FAIL + 独立文案 + fingerprintable=false
      writeDiff('minor', findingId);
      const hard = checkVisualDiff(hardCtx());
      const hd = details(hard);
      if (!/【t2 hard 命中被降级】/.test(hd)) throw new Error(`hard 合同须出"hard 命中被降级"：${hd.slice(0, 600)}`);
      if (!hd.includes(`home[A1_forbidden_overlap#${findingId}]`)) throw new Error(`须点名该发现：${hd.slice(0, 600)}`);
      if (!/severity 至少 major/.test(hd)) throw new Error('文案须给出下限 major');
      if (/【t2 发现未落账】/.test(hd)) throw new Error('finding_id 已对上，不得再报"发现未落账"');
      if ((hard[0] as { status?: string }).status !== 'FAIL') throw new Error(`hard 合同须 FAIL：${(hard[0] as { status?: string }).status}`);
      if (fingerprintable(hard) !== false) throw new Error(`降级消账的轮次不得可指纹：${String(fingerprintable(hard))}`);
      // ③ best_effort：转录提醒可降档，当前真实hard本身仍FAIL。
      const soft = checkVisualDiff(softCtx());
      const sd = details(soft);
      if (!/【t2 hard 命中被降级】/.test(sd)) throw new Error(`best_effort 仍须提示降级：${sd.slice(0, 600)}`);
      if ((soft[0] as { status?: string }).status !== 'FAIL' || !/【T8 布局不变量违反/.test(sd)) throw new Error(`best_effort 不得软化真实hard：${sd.slice(0, 600)}`);
      // ④ 同发现改 major → 该 hit 消失，且轮次恢复可指纹（对照，证明 ② 的 false 来自本条）
      writeDiff('major', findingId);
      const fixed = checkVisualDiff(hardCtx());
      const fd = details(fixed);
      if (/【t2 hard 命中被降级】/.test(fd)) throw new Error(`major 转录不得命中降级档：${fd.slice(0, 600)}`);
      if (/【t2 发现未落账】/.test(fd)) throw new Error('major + finding_id 对上 = 合法转录');
      if (fingerprintable(fixed) !== true) throw new Error(`合法转录轮次应可指纹：${String(fingerprintable(fixed))}`);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // t1/t2/t6b（plan f7a3d9c2）：指纹熔断 e2e + must_fix 锚定 + 低档守恒
  // ==========================================================================

  run('batchA producer: pixel 四屏覆盖成立时保持 stable id 并可绑定；能力降级（dump 缺失）仍可消费，真实 fail/must_fix 与零覆盖证据一律拒绝', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevProvider = process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
    const prevModel = process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
    try {
      delete process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
      delete process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
      const featureRoot = path.join(root, 'doc', 'features', 'bank-card');
      const specDir = path.join(featureRoot, 'spec');
      const shotsDir = path.join(featureRoot, 'device-testing', 'device-screenshots');
      fs.mkdirSync(shotsDir, { recursive: true });
      fs.mkdirSync(path.join(featureRoot, 'device-testing'), { recursive: true });
      fs.writeFileSync(path.join(specDir, 'spec.md'), '```yaml\nui_change: new_or_changed\n```\n');
      fs.writeFileSync(path.join(featureRoot, 'device-testing', 'visual-diff.md'), '# diff\n');
      const ids = ['card_type_sheet', 'bank_card_selection', 'sms_verification_sheet', 'add_card_result'];
      fs.writeFileSync(uiSpecAbsPath(root, 'bank-card'), JSON.stringify({
        schema_version: '1.0', verified: 'unverified', assets: [], tokens: {},
        screens: ids.map((id, index) => ({
          id, priority: 'P0',
          ...(index === 0 ? { forbidden_overlap: [['missing_a', 'missing_b']] } : {}),
          root: { id: `${id}_root`, type: 'navigation_frame', order: 0, children: [{ id: `${id}_title`, type: 'content_display', order: 0 }] },
        })),
      }));
      const colors = [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0xffff00ff];
      const screens = ids.map((id, index) => {
        const shot = path.join(shotsDir, `shot-${id}.png`);
        writeMinimalColorPng(shot, 20, 20, colors[index]);
        const hash = hashScreenshotFile(shot)!;
        fs.writeFileSync(path.join(shotsDir, `layout-${id}.json`), JSON.stringify({
          schema_version: 'hylyre-hypium-ui-dump-v1',
          tree: { attributes: { bounds: '[0,0][100,200]', type: 'Screen', id: '' }, children: [{
            attributes: { bounds: '[0,0][100,200]', type: 'root', id: `${id}_root` }, children: [{
              attributes: { bounds: '[10,10][90,40]', type: 'Text', id: `${id}_title`, text: '' }, children: [],
            }],
          }] },
        }));
        return {
          screen_id: id, verdict: 'pass',
          screenshot_path: path.relative(root, shot).replace(/\\/g, '/'),
          ref_path: path.relative(root, shot).replace(/\\/g, '/'),
          evaluated_screenshot_hash: hash, screenshot_hash: hash,
          must_fix: [], defects: [], reverse_missing: [],
          // plan e7a2c4f1 §3.1：证据资格改为逐 P0 屏"屏真值 + 采集完成 + 目标被覆盖"——
          // 本夹具无文本锚（placement 核对不跑），覆盖由逐屏 vl_screening region_attest 承担。
          region_attest: [{ region: `${id}_root`, verdict: 'no_diff', method: 'vl_screening' }],
        };
      });
      const jsonPath = path.join(shotsDir, 'visual-diff.json');
      fs.writeFileSync(jsonPath, JSON.stringify({ schema_version: '1.1', feature: 'bank-card', screens }));

      const result = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }))[0] as {
        id: string; status: string; details?: string; structured?: VisualDiffStructuredPayload;
      };
      if (result.id !== 'visual_diff' || result.status !== 'WARN' || result.structured?.channel_evidence_usable !== true) {
        throw new Error(`only-advisory 应 stable WARN+usable：${JSON.stringify({ id: result.id, status: result.status, payload: result.structured, details: result.details })}`);
      }
      const visual = loadVisualScreenVerdicts({ projectRoot: root, feature: 'bank-card', currentBuildFingerprint: null, visualGate: result as never });
      const [binding] = bindChannelEvidence({
        planMd: '## 测试用例\n\n| 用例编号 | 关联 AC |\n|---|---|\n| TC-007 | AC-8 |',
        acceptance: { flows: {}, criteria: [{ id: 'AC-8', priority: 'P0', checkpoint: { pre_screen: 'card_type_sheet', post_screen: 'bank_card_selection' } }] },
        visual, visualTcIds: ['TC-007'], providerTcIds: [], manualTcIds: [],
      });
      if (binding.verdict.kind !== 'covered') throw new Error(`真实 producer WARN 应可绑定：${binding.verdict.detail}`);

      const doc = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as { screens: Array<Record<string, unknown>> };
      doc.screens[0].verdict = 'fail';
      doc.screens[0].must_fix = ['真实失败'];
      fs.writeFileSync(jsonPath, JSON.stringify(doc));
      const failed = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }))[0] as { structured?: VisualDiffStructuredPayload };
      if (failed.structured?.channel_evidence_usable !== false) throw new Error('screen fail/must_fix 不得获得 channel 资格');

      doc.screens[0].verdict = 'pass';
      doc.screens[0].must_fix = [];
      fs.rmSync(path.join(shotsDir, 'layout-bank_card_selection.json'));
      fs.writeFileSync(jsonPath, JSON.stringify(doc));
      // plan e7a2c4f1 §3.1：辅助信号缺席（T8 几何未跑）如实披露，但不再整轮否定——该屏的目标
      // 仍被 region_attest 覆盖。取消资格的是"缺覆盖/缺 hash/真失败"，不是 hit 列表的形状。
      const degraded = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }))[0] as { structured?: VisualDiffStructuredPayload; details?: string };
      if (!/layout.*missing|布局树 dump/i.test(degraded.details ?? '')) {
        throw new Error(`能力降级须如实披露：${degraded.details}`);
      }
      if (degraded.structured?.channel_evidence_usable !== true) {
        throw new Error(`覆盖仍成立时能力降级不得取消证据资格：${degraded.details}`);
      }
      // 反例对照：同一轮去掉该屏的覆盖证据（无 placement 核对、无 region_attest）→ 立即不可用
      delete doc.screens[1].region_attest;
      fs.writeFileSync(jsonPath, JSON.stringify(doc));
      const uncovered = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }))[0] as { structured?: VisualDiffStructuredPayload; details?: string };
      if (uncovered.structured?.channel_evidence_usable !== false) {
        throw new Error(`零覆盖证据的 P0 屏不得获得 channel 资格：${uncovered.details}`);
      }
    } finally {
      if (prevProvider === undefined) delete process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
      else process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV] = prevProvider;
      if (prevModel === undefined) delete process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
      else process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV] = prevModel;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // ==========================================================================
  // plan e7a2c4f1 第一笔（§3.1 / §3.2）：证据资格判据 = 逐 P0 屏真值 + 覆盖条件；
  // overlay 屏遮挡误报。P3-T1 / T2 / T3 / T4 / T5。
  // ==========================================================================

  /** 宿主 bc-openCard-2 现场形态：ui-spec ref_id 与 spec.md authoritative_refs.id 四个全不一致 */
  const JDG_SCREENS = [
    { id: 'card_type_sheet', refId: 'card_type_sheet_ref', specId: 'card_type_sheet' },
    { id: 'bank_card_selection', refId: 'bank_card_selection_ref', specId: 'card_selection' },
    { id: 'sms_verification_sheet', refId: 'sms_sheet_ref', specId: 'sms_sheet' },
    { id: 'add_card_result', refId: 'result_ref', specId: 'add_result' },
  ];
  const JDG_ANCHORS = ['添加卡片', '中信银行', '短信验证码'];
  const JDG_DECLARED_ANCHORS: Record<string, string[]> = {
    card_type_sheet: ['cts_close', 'cts_protocol', 'cts_title', 'cts_confirm', 'cts_logo'],
    sms_verification_sheet: ['sms_close'],
  };

  /**
   * plan e7a2c4f1 §5 夹具硬要求：ui-spec 节点带真实文本锚；spec.md 写
   * `visual_handoff.authoritative_refs`；权威参考图落成真实 PNG；ref_id 与 authoritative_refs.id
   * 默认**故意不一致**（复刻宿主两种形态）；一律走 checkVisualDiff → loadVisualScreenVerdicts →
   * bindChannelEvidence 的生产路径，不手填绑定 / 哈希 / channel_evidence_usable。
   */
  const seedTieringProject = (opts: {
    alignRefIds?: boolean;
    regionAttest?: boolean;
    anchorCount?: number;
    patch?: (id: string, index: number) => Record<string, unknown>;
  } = {}): { root: string } => {
    const anchorCount = opts.anchorCount ?? 2;
    const root = mkProject();
    const featureRoot = path.join(root, 'doc', 'features', 'bank-card');
    const specDir = path.join(featureRoot, 'spec');
    const assetsDir = path.join(specDir, 'assets');
    const shotsDir = path.join(featureRoot, 'device-testing', 'device-screenshots');
    fs.mkdirSync(assetsDir, { recursive: true });
    fs.mkdirSync(shotsDir, { recursive: true });
    fs.writeFileSync(path.join(specDir, 'spec.md'), [
      '```yaml', 'ui_change: new_or_changed', 'visual_handoff:',
      '  kind: authoritative_refs', '  authoritative_refs:',
      ...JDG_SCREENS.flatMap(s => [
        `    - id: ${s.specId}`,
        `      path: doc/features/bank-card/spec/assets/ref-${s.specId}.png`,
      ]),
      '```', '',
    ].join('\n'));
    fs.writeFileSync(path.join(featureRoot, 'device-testing', 'visual-diff.md'), '# diff\n');
    fs.writeFileSync(uiSpecAbsPath(root, 'bank-card'), JSON.stringify({
      schema_version: '1.0', verified: 'unverified', assets: [], tokens: {},
      screens: JDG_SCREENS.map(s => ({
        id: s.id, priority: 'P0', ref_id: opts.alignRefIds ? s.specId : s.refId,
        // plan c4e7a9b2 三轮返修：返修授权要求缺陷锚点已在 ui-spec 声明（宿主实况 13/13 锚点均声明）；
        // 本夹具各用例缺陷所挂的锚点按宿主形态声明为屏级必备元素。
        ...(JDG_DECLARED_ANCHORS[s.id] ? { must_have_elements: JDG_DECLARED_ANCHORS[s.id] } : {}),
        root: {
          id: `${s.id}_root`, type: 'navigation_frame', order: 0,
          children: JDG_ANCHORS.slice(0, anchorCount).map((text, i) => ({
            id: `${s.id}_t${i}`, type: 'content_display', order: i, text,
          })),
        },
      })),
    }));
    const colors = [0xff0000ff, 0x00ff00ff, 0x0000ffff, 0xffff00ff];
    const screens = JDG_SCREENS.map((s, index) => {
      const shot = path.join(shotsDir, `shot-${s.id}.png`);
      writeMinimalColorPng(shot, 40, 40, colors[index]);
      writeMinimalColorPng(path.join(assetsDir, `ref-${s.specId}.png`), 40, 40, colors[index]);
      const hash = hashScreenshotFile(shot)!;
      fs.writeFileSync(path.join(shotsDir, `layout-${s.id}.json`), JSON.stringify({
        schema_version: 'hylyre-hypium-ui-dump-v1',
        tree: { attributes: { bounds: '[0,0][100,200]', type: 'Screen', id: '' }, children: [{
          attributes: { bounds: '[0,0][100,200]', type: 'root', id: `${s.id}_root` }, children: [{
            attributes: { bounds: '[10,10][90,40]', type: 'Text', id: `${s.id}_t0`, text: JDG_ANCHORS[0] }, children: [],
          }],
        }] },
      }));
      return {
        // visual-diff.json 的 ref_id 在 refIdFor 里永远输给 ui-spec 的 screens[].ref_id
        // （宿主实测：改这一列不起作用）——这里只为满足既有 schema 要求。
        screen_id: s.id, verdict: 'pass', ref_id: s.specId,
        screenshot_path: path.relative(root, shot).replace(/\\/g, '/'),
        evaluated_screenshot_hash: hash, screenshot_hash: hash,
        must_fix: [], defects: [], reverse_missing: [],
        ...(opts.regionAttest
          ? { region_attest: [{ region: `${s.id}_root`, verdict: 'no_diff', method: 'vl_screening' }] }
          : {}),
        ...(opts.patch ? opts.patch(s.id, index) : {}),
      };
    });
    fs.writeFileSync(path.join(shotsDir, 'visual-diff.json'), JSON.stringify({ schema_version: '1.1', feature: 'bank-card', screens }));
    return { root };
  };

  /** 两侧同文本、纵向同序的 OCR 桩（core 判定用注入缝，不依赖本机 tesseract） */
  const jdgOcrOk = (imgPath: string): OcrResult => ({
    ok: true, width: 40, height: 40,
    words: JDG_ANCHORS.map((text, i) => ({ text, conf: 90, bbox: [0.1, 0.1 + i * 0.3, 0.4, 0.08] })),
    path: imgPath,
  } as unknown as OcrResult);
  /** 截图侧纵向顺序整体颠倒 → 确定性 fail_signals（纵向乱序 ≥2 对） */
  const jdgOcrInvertedShot = (imgPath: string): OcrResult => {
    const isRef = /[\\/]ref-/.test(String(imgPath));
    const order = isRef ? JDG_ANCHORS : [...JDG_ANCHORS].reverse();
    return {
      ok: true, width: 40, height: 40,
      words: order.map((text, i) => ({ text, conf: 90, bbox: [0.1, 0.1 + i * 0.3, 0.4, 0.08] })),
      path: imgPath,
    } as unknown as OcrResult;
  };
  /** OCR 执行能力缺失（worker 无输出）——两侧都拿不到词 */
  const jdgOcrDown = (): OcrResult => ({ ok: false, error: 'ocr worker produced no output' } as unknown as OcrResult);

  /** 无 delegated provider 场景（region_attest / critic 回执类证明按既有 T10 SKIP） */
  const withoutVisualProvider = (fn: () => void): void => {
    const prevAdapter = process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
    const prevModel = process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
    delete process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
    delete process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
    try {
      fn();
    } finally {
      if (prevAdapter === undefined) delete process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV];
      else process.env[MAISON_GOAL_VISUAL_PROVIDER_ADAPTER_ENV] = prevAdapter;
      if (prevModel === undefined) delete process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV];
      else process.env[MAISON_GOAL_VISUAL_PROVIDER_MODEL_ENV] = prevModel;
    }
  };

  type JdgGate = { id: string; status: string; severity: string; details?: string; structured?: VisualDiffStructuredPayload };
  const runTieringCheck = (
    root: string,
    ocr: typeof jdgOcrOk | typeof jdgOcrDown = jdgOcrOk,
    /** 缺省 pixel_1to1（hard）；给 false 走低档位（既有 ratchet 把产品事实降成 WARN 的那条路）；给对象=显式档位 */
    hardPixel: boolean | Partial<CheckContext> = true,
  ): JdgGate => {
    __testing_setVisualDiffOcrFn(ocr as never);
    try {
      const tier = typeof hardPixel === 'object' ? hardPixel : hardPixel ? { fidelityTarget: 'pixel_1to1' as const } : {};
      return checkVisualDiff(baseCtx(root, tier))
        .find((r: { id: string }) => r.id === 'visual_diff') as JdgGate;
    } finally {
      __testing_setVisualDiffOcrFn(null);
    }
  };

  run('P3-T1 placement degradation with per-screen region attest keeps channel evidence usable', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      // 复刻第三轮现场：四屏 ref_id 与 authoritative_refs.id 全不一致 → 四屏 refUnavailable，
      // 但四屏 pass / fail=0 / must_fix=0、采集完成、逐屏有 vl_screening region_attest。
      const { root } = seedTieringProject({ regionAttest: true });
      try {
        const gate = runTieringCheck(root);
        // §3.3 起降级详情按原因成文（不再是"参考原图缺失/不可读"一句）——仍须命中降级本身
        if (!/文本块观测降级/.test(gate.details ?? '') || !/\[ref_undeclared\]/.test(gate.details ?? '')) {
          throw new Error(`夹具须仍命中 placement degraded（否则测的不是本条）：${gate.details}`);
        }
        if (gate.status !== 'WARN') throw new Error(`辅助信号缺席应止于 WARN：${gate.status} / ${gate.details}`);
        if (gate.structured?.channel_evidence_usable !== true) {
          throw new Error(`逐屏覆盖成立时整轮证据须可用：${JSON.stringify(gate.structured)}`);
        }
        if ((gate.structured?.placement_verified_screens ?? []).length !== 0) {
          throw new Error('参考图不可解析时不得冒充 placement 已核');
        }
        const visual = loadVisualScreenVerdicts({
          projectRoot: root, feature: 'bank-card', currentBuildFingerprint: null, visualGate: gate as never,
        });
        const [binding] = bindChannelEvidence({
          planMd: '## 测试用例\n\n| 用例编号 | 关联 AC |\n|---|---|\n| TC-007 | AC-8 |',
          acceptance: { flows: {}, criteria: [{ id: 'AC-8', priority: 'P0', checkpoint: { pre_screen: 'card_type_sheet', post_screen: 'bank_card_selection' } }] },
          visual, visualTcIds: ['TC-007'], providerTcIds: [], manualTcIds: [],
        });
        if (binding.verdict.kind !== 'covered') throw new Error(`TC-007 应可绑定：${binding.verdict.detail}`);
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  run('P3-T2 real screen fail, must_fix, or missing evaluated_screenshot_hash still refuses channel evidence', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      // 判据改后 PASS 不再蕴含"逐屏覆盖成立"，故每条反例在聚合 PASS 与 WARN 两态下各跑一遍：
      // execution-channel-evidence 的 PASS 直通分支已并入同一布尔，两路径结论必须一致。
      const bothStates = (gate: JdgGate, expected: boolean, label: string): void => {
        for (const status of ['PASS', 'WARN'] as const) {
          const allowed = visualGateAllowsEvidence({ ...gate, status } as never);
          if (allowed !== expected) throw new Error(`${label}（聚合 ${status}）应 ${expected}，实得 ${allowed}`);
        }
      };
      const cases: Array<{ label: string; patch: (id: string, i: number) => Record<string, unknown> }> = [
        { label: '真实 fail 屏', patch: (_id, i) => (i === 0 ? { verdict: 'fail', must_fix: ['半模态几何缺陷'] } : {}) },
        { label: 'pass 但有 must_fix', patch: (_id, i) => (i === 0 ? { must_fix: ['标题与关闭按钮顺序颠倒'] } : {}) },
        { label: '缺 evaluated_screenshot_hash', patch: (_id, i) => (i === 0 ? { evaluated_screenshot_hash: undefined } : {}) },
      ];
      for (const c of cases) {
        const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true, patch: c.patch });
        try {
          const gate = runTieringCheck(root);
          if (gate.structured?.channel_evidence_usable !== false) {
            throw new Error(`${c.label} 不得获得 channel 资格：${JSON.stringify(gate.structured)}`);
          }
          bothStates(gate, false, c.label);
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // 正例对照：同一夹具无篡改时 PASS 与 WARN 两态都允许（PASS 未被并入后一刀切拒绝）
      const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true });
      try {
        bothStates(runTieringCheck(root), true, '干净四屏');
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  run('P3-T2b registered blocker defects and deterministic placement divergence refuse channel evidence even where the ratchet only warns; soft self-reported major is carried by debt (6644ea45 T6)', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      // codex review 反例：低档位（非 hard pixel）下既有 ratchet 把这两类**产品事实**降成 WARN，
      // 屏仍 verdict=pass / must_fix=[] / hash 新鲜 / 有 vl_screening——只看 verdict 的判据会放行。
      // ① pass 屏登记渲染缺陷。改判（plan 6644ea45 §3 / §8 D1）：原断言"major 一律拒绝证据"；soft 档下
      // **自报** major（无 blocker、无 T8 源）是质量残差——证据可用、同时逐屏入账阻断发布（证据可用 ≠ 视觉已验证）；
      // blocker 仍拒；同夹具 hard 档仍拒。
      const passDefect = (severity: 'major' | 'blocker') => seedTieringProject({
        alignRefIds: true, regionAttest: true, anchorCount: 3,
        patch: (_id, i) => (i === 0
          ? { defects: [{ class: 'overlap', element: 'cts_title', bbox: [0.1, 0.1, 0.3, 0.2], severity, note: '标题与关闭按钮重叠' }] }
          : {}),
      });
      {
        const { root } = passDefect('major');
        try {
          const gate = runTieringCheck(root, jdgOcrOk, false);
          if (gate.status === 'FAIL') throw new Error(`夹具须复刻"低档位只 WARN"的形态，否则测的不是本条：${gate.details}`);
          if (gate.structured?.channel_evidence_usable !== true) {
            throw new Error(`soft 档自报 major 应由债务承载、证据可用：${gate.details}`);
          }
          if (JSON.stringify(gate.structured?.downgraded_screens) !== JSON.stringify(['card_type_sheet'])) {
            throw new Error(`降级屏须物化：${JSON.stringify(gate.structured?.downgraded_screens)}`);
          }
          const debt = deriveVisualDebt('bank-card', [gate as never], null);
          const entry = debt.entries.find(e => e.id === 'debt:visual_diff:card_type_sheet');
          if (!entry || entry.status !== 'open') throw new Error(`降级屏须逐屏开账：${JSON.stringify(debt.entries)}`);
          // hard 档同夹具：仍拒绝、不降级
          const hard = runTieringCheck(root, jdgOcrOk);
          if (hard.structured?.channel_evidence_usable !== false || (hard.structured?.downgraded_screens ?? []).length !== 0) {
            throw new Error(`hard 档已登记 major 仍须拒绝证据：${JSON.stringify(hard.structured)}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      {
        const { root } = passDefect('blocker');
        try {
          const gate = runTieringCheck(root, jdgOcrOk, false);
          if (gate.status === 'FAIL') throw new Error(`夹具须复刻"低档位只 WARN"的形态，否则测的不是本条：${gate.details}`);
          if (gate.structured?.channel_evidence_usable !== false || (gate.structured?.downgraded_screens ?? []).length !== 0) {
            throw new Error(`已登记的 blocker 渲染缺陷不得被绑定消费、不得降级：${gate.details}`);
          }
          if (visualGateAllowsEvidence({ ...gate, status: 'PASS' } as never)) throw new Error('聚合 PASS 态同样不得放行');
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // ② P0 屏确定性 placement 背离（纵向乱序 ≥2 对，VL pass 不可推翻）
      {
        const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true, anchorCount: 3 });
        try {
          const gate = runTieringCheck(root, jdgOcrInvertedShot, false);
          if (!/文本块结构背离/.test(gate.details ?? '')) {
            throw new Error(`夹具须真的命中确定性 fail_signals：${gate.details}`);
          }
          if (gate.structured?.channel_evidence_usable !== false) {
            throw new Error(`确定性结构背离不得被绑定消费：${gate.details}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // ③ 干净对照：同档位、同夹具、无缺陷无背离 → 仍可消费（证明否决来自上面两条，不是低档位本身）
      {
        const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true, anchorCount: 3 });
        try {
          const gate = runTieringCheck(root, jdgOcrOk, false);
          if (gate.structured?.channel_evidence_usable !== true) {
            throw new Error(`干净低档位轮次须可消费：${gate.details}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    });
  });

  // ==========================================================================
  // plan 6644ea45：best_effort 下自报样式残差按档位降级（宿主 run f829b8 testing i11 形态）。
  // 全部走 checkVisualDiff → loadVisualScreenVerdicts / deriveVisualDebt 生产路径。
  // ==========================================================================
  const I11_SOFT = { fidelityTarget: 'pixel_1to1' as const, acceptanceStrictness: 'best_effort' as const };
  const I11_HARD = { fidelityTarget: 'pixel_1to1' as const, acceptanceStrictness: 'hard' as const };
  /** i11 两屏（card_type_sheet=cts、sms_verification_sheet=sms）：warn + 锚定 must_fix + 自报 major；cts 另 4 条 minor */
  const i11Patch = (override: (i: number) => Record<string, unknown> = () => ({})) =>
    (_id: string, i: number): Record<string, unknown> => {
      if (i !== 0 && i !== 2) return {};
      const close = i === 0 ? 'cts_close' : 'sms_close';
      const minor = (element: string, note: string, n: number) => ({
        class: 'other', element, bbox: [0.1, 0.1 * n, 0.3, 0.05], severity: 'minor', note, must_fix_refs: [] as number[],
      });
      return {
        verdict: 'warn',
        must_fix: [`${close} 改为 tonal 圆形按钮：约 40vp 正圆浅灰底；当前真机为无底的裸 ×`],
        defects: [
          { class: 'shape_mismatch', element: close, bbox: [0.85, 0.02, 0.1, 0.05], severity: 'major', note: '关闭按钮应为 tonal 圆底', must_fix_refs: [0] },
          ...(i === 0 ? [
            minor('cts_protocol', '协议色偏', 3), minor('cts_title', '文案差', 4),
            minor('cts_confirm', '按钮宽差', 5), minor('cts_logo', 'logo 差', 6),
          ] : []),
        ],
        region_attest: [{ region: close, verdict: 'diff_logged', method: 'vl_screening' }],
        ...override(i),
      };
    };
  const withI11 = (override: Parameters<typeof i11Patch>[0], fn: (root: string) => void): void => {
    const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true, anchorCount: 3, patch: i11Patch(override) });
    try { fn(root); } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  const I11_IDS = ['card_type_sheet', 'sms_verification_sheet'];

  run('6644ea45 T2 soft (pixel_1to1 + best_effort) i11 shape: downgraded, evidence usable, per-screen debt, warn screens usable', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => withI11(undefined, (root) => {
      const gate = runTieringCheck(root, jdgOcrOk, I11_SOFT);
      if (gate.status !== 'WARN') throw new Error(`soft 档须止于 WARN：${gate.status} / ${gate.details}`);
      if (JSON.stringify(gate.structured?.downgraded_screens) !== JSON.stringify(I11_IDS)) {
        throw new Error(`两屏须降级：${JSON.stringify(gate.structured?.downgraded_screens)}`);
      }
      if (gate.structured?.channel_evidence_usable !== true || gate.structured?.evidence_block_owner !== null) {
        throw new Error(`降级残差不得否决整轮证据：${JSON.stringify(gate.structured)} / ${gate.details}`);
      }
      if (!/按档位降级/.test(gate.details ?? '') || !/shape_mismatch@cts_close/.test(gate.details ?? '')) {
        throw new Error(`details 须披露按档位降级：${gate.details}`);
      }
      if (/must-fix：/.test(gate.details ?? '')) throw new Error(`降级屏 must_fix 不得再进 must-fix 命中：${gate.details}`);
      const debt = deriveVisualDebt('bank-card', [gate as never], null);
      const open = debt.entries.filter(e => e.status === 'open').map(e => e.id).sort();
      if (JSON.stringify(open) !== JSON.stringify(I11_IDS.map(s => `debt:visual_diff:${s}`))) {
        throw new Error(`须逐屏开 2 条债务（minor 随屏、不单独开账）：${JSON.stringify(debt.entries)}`);
      }
      const visual = loadVisualScreenVerdicts({
        projectRoot: root, feature: 'bank-card', currentBuildFingerprint: null, visualGate: gate as never,
      });
      for (const id of I11_IDS) {
        const v = visual.byScreen.get(id);
        if (!v || v.verdict !== 'warn' || v.usable !== true) throw new Error(`降级 warn 屏须可用：${id} ${JSON.stringify(v)}`);
      }
      // §4.2 只读物化字段：同一 gate 去掉 downgraded_screens → warn 屏回到不可用（现状）
      const stripped = { ...gate, structured: { ...gate.structured, downgraded_screens: undefined } };
      const legacy = loadVisualScreenVerdicts({
        projectRoot: root, feature: 'bank-card', currentBuildFingerprint: null, visualGate: stripped as never,
      });
      if (legacy.byScreen.get(I11_IDS[0])?.usable !== false) throw new Error('缺字段须等于现状（warn 不可用）');
    }));
  });

  run('6644ea45 T1 hard (pixel_1to1 + hard) i11 shape is untouched: nothing downgraded, evidence refused', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => withI11(undefined, (root) => {
      const gate = runTieringCheck(root, jdgOcrOk, I11_HARD);
      if ((gate.structured?.downgraded_screens ?? []).length !== 0) throw new Error(`hard 档不得降级：${JSON.stringify(gate.structured)}`);
      if (gate.structured?.channel_evidence_usable !== false) throw new Error('hard 档 must_fix 仍须否决证据');
      if (/按档位降级/.test(gate.details ?? '')) throw new Error(`hard 档不得出现降级披露：${gate.details}`);
      if (gate.status !== 'FAIL') throw new Error(`hard 档 must_fix 仍 FAIL：${gate.status}`);
    }));
  });

  run('6644ea45 T3/T4/T5 soft: missing anchor, blocker, T8-sourced major, verdict=fail all stay tier one', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      const cases: Array<{ label: string; override: (i: number) => Record<string, unknown>; checkGate?: true }> = [
        // T3a：未锚定纯文本 must_fix（缺 by_id 锚点）与锚定 major 并存——纯文本条目读不出 severity，保守不降
        { label: 'T3a 未锚定 must_fix', override: (i) => (i === 0 ? {
          must_fix: ['cts_close 改为 tonal 圆形按钮', '缺 by_id 锚点 cts_close'],
        } : {}) },
        // T3b：缺锚点写成 blocker defect 并锚定
        { label: 'T3b blocker 锚定', override: (i) => (i === 0 ? {
          must_fix: ['缺 by_id 锚点 cts_close'],
          defects: [{ class: 'missing_render', element: 'cts_close', severity: 'blocker', note: '缺 by_id 锚点', must_fix_refs: [0] }],
        } : {}) },
        // T3c：自报 major 与 blocker 并存（只有 blocker 条件能挡住这一屏）
        { label: 'T3c blocker+自报 major', override: (i) => (i === 0 ? {
          defects: [
            { class: 'shape_mismatch', element: 'cts_close', bbox: [0.85, 0.02, 0.1, 0.05], severity: 'major', note: 'tonal 圆底缺失', must_fix_refs: [0] },
            { class: 'missing_render', element: 'cts_confirm', severity: 'blocker', note: '确认按钮缺测试锚点', must_fix_refs: [0] },
          ],
        } : {}) },
        // T4：合法 T8 来源对象的 major（finding_id / signal 非空）
        { label: 'T4 T8 源 major', checkGate: true, override: (i) => (i === 0 ? {
          defects: [{
            class: 'shape_mismatch', element: 'cts_close', bbox: [0.85, 0.02, 0.1, 0.05], severity: 'major', note: 'T8 转录',
            must_fix_refs: [0], source: { producer: 'T8', finding_id: 'fb1cts', signal: 'B1_layout_group_divergent' },
          }],
        } : {}) },
        // T5：verdict=fail 且只有自报 major
        { label: 'T5 verdict=fail', override: (i) => (i === 0 ? { verdict: 'fail' } : {}) },
      ];
      withI11(undefined, (root) => {
        const diffPath = path.join(root, 'doc/features/bank-card/device-testing/device-screenshots/visual-diff.json');
        const report = JSON.parse(fs.readFileSync(diffPath, 'utf8')) as { screens: VisualDiffScreenEntry[] };
        const original = report.screens.find(screen => screen.screen_id === 'card_type_sheet');
        if (!original || !isTierDowngradedResidual(original, false)) throw new Error('对照：已锚定的自报 major 应降级');
        for (const c of cases) {
          const screen = { ...original, ...c.override(0) };
          if (isTierDowngradedResidual(screen, false)) throw new Error(`${c.label}：生产档位判定不得降级`);
          if (!c.checkGate) continue;
          fs.writeFileSync(diffPath, JSON.stringify({ ...report, screens: report.screens.map(entry => entry === original ? screen : entry) }));
          const gate = runTieringCheck(root, jdgOcrOk, I11_SOFT);
          const downgraded = gate.structured?.downgraded_screens ?? [];
          if (downgraded.includes('card_type_sheet')) throw new Error(`${c.label}：不得降级：${JSON.stringify(downgraded)}`);
          if (!downgraded.includes('sms_verification_sheet')) throw new Error(`${c.label}：对照屏仍须降级（证明否决来自本条）`);
          if (gate.structured?.channel_evidence_usable !== false || gate.structured?.evidence_block_owner !== 'coding') {
            throw new Error(`${c.label}：证据须拒绝、责任 coding：${JSON.stringify(gate.structured)}`);
          }
          const debt = deriveVisualDebt('bank-card', [gate as never], null);
          if (debt.entries.some(e => e.id === 'debt:visual_diff:card_type_sheet')) {
            throw new Error(`${c.label}：一档屏不走降级入账：${JSON.stringify(debt.entries)}`);
          }
        }
      });
    });
  });

  // ==========================================================================
  // plan c4e7a9b2 t2（A2）：视觉缺陷有锚点 ≠ 修复有授权。宿主 ae92d8 形态：add_card_result
  // 屏 missing_render 挂在合法锚点 result_done 上、要的是参考图里的 NFC 卡（需求原句明确排除）。
  // 全部走 checkVisualDiff → loadVisualScreenVerdicts / deriveVisualDebt 生产路径。
  // ==========================================================================
  const NFC_QUOTE = '再往下的激活nfc部分本次先不需要';
  const nfcDefect = (extra: Record<string, unknown> = {}) => ({
    class: 'missing_render', element: 'result_done', ref_element: 'result_nfc_card', severity: 'major',
    note: 'reference shows a grey NFC activation card above result_done', must_fix_refs: [0],
    source: { producer: 'visual_provider', invoke_id: 'review-i1' }, ...extra,
  });
  /** add_card_result（第 4 屏）= 宿主形态：verdict=fail，唯一 must_fix 只由 NFC 缺陷支撑 */
  const nfcPatch = (defect: Record<string, unknown>, more: Record<string, unknown> = {}) =>
    (_id: string, i: number): Record<string, unknown> => (i === 3 ? {
      verdict: 'fail',
      must_fix: ['Add the NFC activation card above result_done'],
      defects: [defect],
      ...more,
    } : {});
  const writeRefElements = (root: string, elements: Array<Record<string, unknown>>): void => {
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'ref-elements.yaml'),
      JSON.stringify({ schema_version: '1.0', elements }));
  };
  const NFC_EXCLUDED = { element_id: 'result_nfc_card', disposition: 'excluded', requirement_quote: NFC_QUOTE };
  const RESULT_DONE_IMPL = { element_id: 'add_card_result_t0', disposition: 'implement' };
  const withA2 = (
    patch: ((id: string, i: number) => Record<string, unknown>) | undefined,
    refElements: Array<Record<string, unknown>> | null,
    fn: (root: string) => void,
  ): void => {
    const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true, anchorCount: 3, patch });
    // plan f7045213 第二批返修 R1：授权判定对排除登记核引文——带排除登记时给一个冻结需求含该引文的权威 run（宿主 ae92d8 同形）。
    const needsQuote = (refElements ?? []).some(e => e.disposition === 'excluded');
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    try {
      if (refElements) writeRefElements(root, refElements);
      if (needsQuote) {
        const { buildGoalManifestFromInput } = require('../../scripts/utils/goal-manifest') as typeof import('../../scripts/utils/goal-manifest');
        const { createGoalRun } = require('../../scripts/utils/goal-run-creation') as typeof import('../../scripts/utils/goal-run-creation');
        createGoalRun({ projectRoot: root, manifest: buildGoalManifestFromInput({ feature: 'bank-card', run_id: 'p4-a2', requirement: `首页展示余额。${NFC_QUOTE}。`,
          unattended: { write_mode: 'workspace-write', approval_mode: 'on-request' } }, { projectRoot: root }), chain: ['spec'] });
        process.env.MAISON_GOAL_RUN_ID = 'p4-a2';
      }
      fn(root);
    } finally {
      if (prevRunId !== undefined) process.env.MAISON_GOAL_RUN_ID = prevRunId; else delete process.env.MAISON_GOAL_RUN_ID;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
  const openDebtIds = (gate: JdgGate): string[] =>
    deriveVisualDebt('bank-card', [gate as never], null).entries.filter(e => e.status === 'open').map(e => e.id).sort();

  run('c4e7a9b2 A2-1 excluded NFC defect: gate does not FAIL on it, no must-fix hit, no visual debt, one-line disclosure', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      let control: JdgGate | null = null;
      withA2(undefined, [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        control = runTieringCheck(root);
        // `=== 'implement'` 分母：excluded 不是必须实现的元素（visual-diff 双向残差 + capture-completeness 同口径）
        if (/ref-elements implement 未进 ui-spec/.test(control.details ?? '')) {
          throw new Error(`excluded 元素不得被当成 implement 残差：${control.details}`);
        }
        const specMd = fs.readFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), 'utf-8');
        const cc = checkCaptureCompleteness(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd)
          .find(r => r.id === 'capture_completeness');
        if (cc && (cc.status === 'FAIL' || (cc.details ?? '').includes('result_nfc_card'))) {
          throw new Error(`capture-completeness 不得把 excluded 当缺失：${cc.status} / ${cc.details}`);
        }
      });
      withA2(nfcPatch(nfcDefect()), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (gate.status !== control!.status) {
          throw new Error(`excluded 缺陷不得改变门禁结论：对照 ${control!.status} / 实得 ${gate.status}：${gate.details}`);
        }
        if (/must-fix：/.test(gate.details ?? '')) throw new Error(`excluded 缺陷不得进 must-fix 命中：${gate.details}`);
        if (!gate.details?.includes('需求排除项') || !gate.details.includes(NFC_QUOTE)) {
          throw new Error(`details 须一行披露需求排除项与引文：${gate.details}`);
        }
        if (JSON.stringify(openDebtIds(gate)) !== JSON.stringify(openDebtIds(control!))) {
          throw new Error(`excluded 不得进视觉债务：${JSON.stringify(openDebtIds(gate))}`);
        }
        if ((gate.structured?.downgraded_screens ?? []).includes('add_card_result')) {
          throw new Error('excluded 缺陷不得被当成降级残差入账');
        }
      });
    });
  });

  run('c4e7a9b2 A2-2 unregistered ref_element: gate does not FAIL on it, disclosure names the element and the three registrations', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      withA2(nfcPatch(nfcDefect()), [RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (gate.status === 'FAIL') throw new Error(`范围不明不得 FAIL：${gate.details}`);
        if (/must-fix：/.test(gate.details ?? '')) throw new Error(`范围不明不得进 must-fix 命中：${gate.details}`);
        for (const must of ['result_nfc_card', 'implement', 'defer', 'excluded', 'spec']) {
          if (!gate.details?.includes(must)) throw new Error(`披露须含「${must}」：${gate.details}`);
        }
        if (gate.structured?.channel_evidence_usable !== true) {
          throw new Error(`范围不明不否决证据：${JSON.stringify(gate.structured)}`);
        }
      });
    });
  });

  run('c4e7a9b2 A2-5 declared element shape_mismatch still fails the strict gate and refuses evidence (no regression)', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      const real = { class: 'shape_mismatch', element: 'add_card_result_t0', bbox: [0.3, 0.1, 0.4, 0.2], severity: 'major',
        note: 'result_status icon too small', must_fix_refs: [0] };
      withA2(nfcPatch(real, { must_fix: ['Enlarge result_status to 72vp'] }), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (gate.status !== 'FAIL' || !/must-fix：/.test(gate.details ?? '')) {
          throw new Error(`已声明元素的真实缺陷照旧一档：${gate.status} / ${gate.details}`);
        }
        if (gate.structured?.channel_evidence_usable !== false || gate.structured?.evidence_block_owner !== 'coding') {
          throw new Error(`真实缺陷仍须否决证据、责任 coding：${JSON.stringify(gate.structured)}`);
        }
      });
    });
  });

  run('c4e7a9b2 A2-6 effective view: fail screen whose only defect is excluded leaves failScreens/must_fix/product truth/evidence; a real defect on the same screen still fails', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      withA2(nfcPatch(nfcDefect()), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (!/fail=0/.test(gate.details ?? '')) throw new Error(`有效视图 fail 屏须为 0：${gate.details}`);
        if (gate.structured?.channel_evidence_usable !== true || gate.structured?.evidence_block_owner !== null) {
          throw new Error(`productTruthIntact 不得被 excluded 否决：${JSON.stringify(gate.structured)}`);
        }
        const visual = loadVisualScreenVerdicts({
          projectRoot: root, feature: 'bank-card', currentBuildFingerprint: null, visualGate: gate as never,
        });
        const v = visual.byScreen.get('add_card_result');
        if (!visual.available || v?.usable !== true) throw new Error(`该屏视觉证据须可消费：${JSON.stringify(v)} / ${visual.detail}`);
        const raw = JSON.parse(fs.readFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing',
          'device-screenshots', 'visual-diff.json'), 'utf-8')) as { screens: Array<{ screen_id: string; verdict: string; defects?: unknown[] }> };
        const rawScreen = raw.screens.find(s => s.screen_id === 'add_card_result');
        if (rawScreen?.verdict !== 'fail' || rawScreen.defects?.length !== 1) throw new Error('原始观察须原样保留在报告里');
      });
      const real = { class: 'shape_mismatch', element: 'add_card_result_t0', bbox: [0.3, 0.1, 0.4, 0.2], severity: 'major',
        note: 'result_status icon too small', must_fix_refs: [1] };
      withA2(nfcPatch(nfcDefect(), {
        must_fix: ['Add the NFC activation card above result_done', 'Enlarge result_status to 72vp'],
        defects: [nfcDefect(), real],
      }), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (gate.status !== 'FAIL' || !/Enlarge result_status/.test(gate.details ?? '')) {
          throw new Error(`同屏真实缺陷照常 FAIL：${gate.status} / ${gate.details}`);
        }
        if (/Add the NFC activation card/.test(gate.details ?? '')) throw new Error(`excluded 支撑的 must_fix 不得出现在命中里：${gate.details}`);
        if (gate.structured?.channel_evidence_usable !== false) throw new Error('同屏真实缺陷仍否决证据');
      });
    });
  });

  run('c4e7a9b2 返修#2 reverse_missing 读有效视图：仅 excluded 元素 → 不 FAIL、无债务；混有真实缺失 → 照常 FAIL 且只列真实元素', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      let control: JdgGate | null = null;
      withA2(nfcPatch(nfcDefect()), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => { control = runTieringCheck(root); });
      withA2(nfcPatch(nfcDefect(), { reverse_missing: ['result_nfc_card'] }), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (gate.status !== control!.status || /反向 diff 残差/.test(gate.details ?? '')) {
          throw new Error(`excluded 元素进 reverse_missing 不得成为残差：对照 ${control!.status} / 实得 ${gate.status}：${gate.details}`);
        }
        if (JSON.stringify(openDebtIds(gate)) !== JSON.stringify(openDebtIds(control!))) {
          throw new Error(`excluded reverse_missing 不得进视觉债务：${JSON.stringify(openDebtIds(gate))}`);
        }
      });
      // 三轮返修#2 对照：混入的是 ref-elements 登记 implement 的真实缺失元素 → 仍阻断
      withA2(nfcPatch(nfcDefect(), { reverse_missing: ['result_nfc_card', 'result_qr_hint'] }),
        [NFC_EXCLUDED, RESULT_DONE_IMPL, { element_id: 'result_qr_hint', disposition: 'implement' }], (root) => {
        const gate = runTieringCheck(root);
        const line = (gate.details ?? '').split('\n').find(l => l.includes('反向 diff 残差')) ?? '';
        if (gate.status !== 'FAIL' || !line.includes('result_qr_hint') || line.includes('result_nfc_card')) {
          throw new Error(`真实缺失照常 FAIL 且只列真实元素：${gate.status} / ${gate.details}`);
        }
      });
    });
  });

  run('c4e7a9b2 三轮返修#1 排除范围优先于缺陷分类：excluded NFC 写成 shape_mismatch / other 仍不返修；锚点未登记的非 missing_render → scope_unclear WARN', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      let control: JdgGate | null = null;
      withA2(undefined, [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => { control = runTieringCheck(root); });
      for (const cls of ['shape_mismatch', 'other']) {
        withA2(nfcPatch(nfcDefect({ class: cls })), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
          const gate = runTieringCheck(root);
          if (gate.status !== control!.status || /must-fix：/.test(gate.details ?? '')) {
            throw new Error(`${cls}：excluded 元素换分类不得重获返修：对照 ${control!.status} / 实得 ${gate.status}：${gate.details}`);
          }
          if (!gate.details?.includes('需求排除项')) throw new Error(`${cls}：须按需求排除项披露：${gate.details}`);
        });
      }
      const undeclared = { class: 'shape_mismatch', element: 'result_mystery_banner', bbox: [0.3, 0.1, 0.4, 0.2], severity: 'major',
        note: 'banner looks different', must_fix_refs: [0] };
      withA2(nfcPatch(undeclared, { must_fix: ['Restyle result_mystery_banner'] }), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (gate.status === 'FAIL' || /must-fix：/.test(gate.details ?? '') || !gate.details?.includes('result_mystery_banner')) {
          throw new Error(`锚点未登记不直接授权：WARN 披露、不返修：${gate.status} / ${gate.details}`);
        }
      });
    });
  });

  run('c4e7a9b2 四轮：excluded NFC 以 provider shape_mismatch 无 element 重述 → 与 missing_render 缺 ref_element 同路（证据不可消费待重评，不静默放行、不冒充排除项）', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      const restated = { class: 'shape_mismatch', bbox: [0.05, 0.55, 0.9, 0.2], severity: 'major',
        note: 'Add NFC activation card', must_fix_refs: [0], source: { producer: 'visual_provider', invoke_id: 'review-i1' } };
      const { ref_element: _r, ...noRef } = nfcDefect();
      const shape = (gate: JdgGate) => [gate.status, gate.structured?.channel_evidence_usable,
        /需求排除项/.test(gate.details ?? ''), /未在 ui-spec \/ ref-elements 登记/.test(gate.details ?? '')];
      let control: unknown[] = [];
      withA2(nfcPatch(noRef), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => { control = shape(runTieringCheck(root)); });
      withA2(nfcPatch(restated), [NFC_EXCLUDED, RESULT_DONE_IMPL], (root) => {
        const got = shape(runTieringCheck(root));
        if (JSON.stringify(got) !== JSON.stringify(control)) {
          throw new Error(`须与 missing_render 缺 ref_element 同路：对照 ${JSON.stringify(control)} / 实得 ${JSON.stringify(got)}`);
        }
        if (got[1] !== false) throw new Error(`证据不全不得被当可消费（静默放行）：${JSON.stringify(got)}`);
      });
    });
  });

  run('c4e7a9b2 三轮返修#2 未登记元素进 reverse_missing：与缺陷通道一致按范围不明披露、不 FAIL', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      withA2(nfcPatch(nfcDefect(), { reverse_missing: ['result_nfc_card'] }), [RESULT_DONE_IMPL], (root) => {
        const gate = runTieringCheck(root);
        if (gate.status === 'FAIL' || /反向 diff 残差/.test(gate.details ?? '')) {
          throw new Error(`未登记元素不得经 reverse_missing 再次 FAIL：${gate.status} / ${gate.details}`);
        }
        if (!/result_nfc_card[^\n]*未在 ui-spec \/ ref-elements 登记/.test(gate.details ?? '')) {
          throw new Error(`须按范围不明披露：${gate.details}`);
        }
      });
    });
  });

  run('c4e7a9b2 返修#3 缺 disposition 的旧 ref-elements 条目读兼容为 implement：capture-completeness 1/2 FAIL、双向残差照报', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      withA2(undefined, [RESULT_DONE_IMPL, { element_id: 'legacy_uncovered_badge' }], (root) => {
        const specMd = fs.readFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), 'utf-8');
        const cc = checkCaptureCompleteness(baseCtx(root, { fidelityTarget: 'pixel_1to1' }), specMd)
          .find(r => r.id === 'capture_completeness');
        if (cc?.status !== 'FAIL' || !(cc.details ?? '').includes('legacy_uncovered_badge')) {
          throw new Error(`旧条目须计入分母（1/2 FAIL）：${cc?.status} / ${cc?.details}`);
        }
        const gate = runTieringCheck(root);
        if (!/ref-elements implement 未进 ui-spec[^\n]*legacy_uncovered_badge/.test(gate.details ?? '')) {
          throw new Error(`旧条目仍须进双向残差：${gate.details}`);
        }
      });
    });
  });

  run('P3-T6 undeclared ref, declared-but-missing file, decode failure, ocr-capability failure and real diff are reported as five distinct causes', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      const details = (root: string, ocr: typeof jdgOcrOk): string => runTieringCheck(root, ocr).details ?? '';
      // ① 引用未声明（宿主现场：ui-spec ref_id 与 spec.md id 两套命名）——须点名两个文件与具体 id 对
      {
        const { root } = seedTieringProject({ regionAttest: true });
        try {
          const d = details(root, jdgOcrOk);
          for (const must of ['[ref_undeclared]', 'card_type_sheet_ref', 'spec/ui-spec.yaml', 'spec/spec.md', 'card_selection']) {
            if (!d.includes(must)) throw new Error(`未声明诊断须含「${must}」：${d}`);
          }
          if (/\[ref_missing_file\]/.test(d)) throw new Error('未声明不得被说成"已声明但缺文件"');
          const gate = runTieringCheck(root, jdgOcrOk);
          const affected = (gate as unknown as { affected_files?: string[] }).affected_files ?? [];
          if (!affected.includes('spec/ui-spec.yaml') || !affected.includes('spec/spec.md')) {
            throw new Error(`责任文件须进 affected_files：${JSON.stringify(affected)}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // ② 已声明但文件丢失：id 对得上、图片被删 → 不得落进"未声明"分支
      {
        const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true });
        try {
          fs.rmSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'assets', 'ref-card_type_sheet.png'));
          const d = details(root, jdgOcrOk);
          if (!/\[ref_missing_file\]/.test(d) || !/card_type_sheet/.test(d)) {
            throw new Error(`"已声明但缺文件"须单独成类并点名 id：${d}`);
          }
          if (/\[ref_undeclared\] ref_id=card_type_sheet\b/.test(d)) throw new Error('缺文件不得被说成未声明');
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // ③④ OCR 侧两类：解码失败（worker 真实解码错误串）回 spec；执行类失败（超时/无输出/坏 json/未安装）归能力档
      {
        const { root } = seedTieringProject({ alignRefIds: true, regionAttest: true });
        try {
          const decodeFail = (): OcrResult => ({ ok: false, error: 'jimp read failed: Unsupported MIME type' } as unknown as OcrResult);
          const d3 = details(root, decodeFail as never);
          if (!/图片解码失败/.test(d3)) throw new Error(`worker 解码错误串须归"图片解码失败"：${d3}`);
          if (/OCR 执行能力缺失/.test(d3)) throw new Error('解码失败不得被归成能力缺口');
          for (const err of ['ocr worker produced no output', 'ocr worker returned ok:false', 'invalid worker json: <html>', 'ocr unavailable (tesseract.js 未安装或 chi_sim 未物化)']) {
            const capFail = (): OcrResult => ({ ok: false, error: err } as unknown as OcrResult);
            const d4 = details(root, capFail as never);
            if (!/OCR 执行能力缺失/.test(d4)) throw new Error(`「${err}」须归能力缺口：${d4}`);
            if (/图片解码失败/.test(d4)) throw new Error(`「${err}」不得被指控成图片损坏：${d4}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // ⑤ 真实视觉差异：由屏自身 fail/must_fix 承载，不混进降级分类
      {
        const { root } = seedTieringProject({
          alignRefIds: true, regionAttest: true,
          patch: (_id, i) => (i === 0 ? { verdict: 'fail', must_fix: ['半模态几何缺陷'] } : {}),
        });
        try {
          const d = details(root, jdgOcrOk);
          if (/文本块观测降级/.test(d)) throw new Error(`参考图可解析、OCR 正常时不得产降级分类：${d}`);
          if (!/fail=1|must_fix=1/.test(d)) throw new Error(`真实视觉差异须按屏真值呈现：${d}`);
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    });
  });

  /**
   * plan e7a2c4f1 §3.4（G28）：责任路由必须走到**实际消费点**，不能只查报告文本里出现过路径。
   * 链路全部是生产函数：`checkVisualDiff`（gate + `evidence_block_owner`）→
   * `loadVisualScreenVerdicts` → `bindChannelEvidence` → `testing_channel_evidence_obligation`
   * → `buildSummaryBlockers` → `classifyFailureKind` / `buildSummaryRepairCandidates`。
   */
  const JDG_ROUTE_PLAN = [
    '# 测试计划', '', '## 三、测试用例清单', '',
    '| 用例编号 | 用例名称 | 优先级 | 关联 AC | 执行通道 |',
    '| --- | --- | --- | --- | --- |',
    '| TC-007 | 选卡半模态视觉 | P0 | AC-8 | visual |',
    '',
  ].join('\n');
  const JDG_ROUTE_ACCEPTANCE = {
    flows: {},
    criteria: [{ id: 'AC-8', priority: 'P0', checkpoint: { pre_screen: 'card_type_sheet', post_screen: 'bank_card_selection' } }],
  };
  /**
   * `acceptance` 缺省用 JDG_ROUTE_ACCEPTANCE（TC-007 有完整 checkpoint）；传 `null` 复刻
   * "TC 关联的 AC 没有 checkpoint"的计划侧绑定断裂。
   * **blockers / repair 候选按生产口径喂全部 checks**（harness-runner 传的是 `report.checks`，
   * 不是只传 obligation 一条）——只传一条会把同轮 gate 排除在归因之外，与生产分叉。
   */
  const routeOf = (root: string, gate: JdgGate, acceptance: unknown = JDG_ROUTE_ACCEPTANCE): {
    owner?: string; files: string[]; kind: string; categories: string[]; obligationStatus?: string;
    bindingOwner?: string; detail: string;
  } => {
    const visual = loadVisualScreenVerdicts({ projectRoot: root, feature: 'bank-card', currentBuildFingerprint: null, visualGate: gate as never });
    const bindings = bindChannelEvidence({
      planMd: JDG_ROUTE_PLAN, acceptance: acceptance as never, visual,
      visualTcIds: ['TC-007'], providerTcIds: [], manualTcIds: [],
    });
    const obligation = __testing_checkChannelEvidenceObligation(
      { projectRoot: root, feature: 'bank-card', phase: 'testing' } as unknown as CheckContext,
      JDG_ROUTE_PLAN, [gate as never], null, bindings,
    ).find(r => r.id === 'testing_channel_evidence_obligation');
    const checks = [gate as never, ...(obligation ? [obligation] : [])];
    const blockers = buildSummaryBlockers(checks, (t, n) => t.slice(0, n), () => undefined);
    const candidates = buildSummaryRepairCandidates({
      phase: 'testing', reportValidity: 'PASS', reviewReportText: null, verifierReportText: null, checks,
    });
    return {
      owner: obligation?.repair_owner,
      files: obligation?.affected_files ?? [],
      kind: classifyFailureKind({ blockers } as never),
      categories: candidates.map(c => c.category),
      obligationStatus: obligation?.status,
      bindingOwner: bindings[0]?.repair_owner,
      detail: `${obligation?.status}/${JSON.stringify(blockers)}`,
    };
  };

  run('P3-T7 ref naming and missing-file causes route to the spec owner; an ocr-environment gap does not', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      // 责任路由走既有 affected_files：前两类点到 spec 这一对文件；OCR 能力缺口不指控任何文件
      const { root } = seedTieringProject({ regionAttest: true });
      try {
        const specOwned = runTieringCheck(root, jdgOcrOk) as unknown as { affected_files?: string[]; details?: string };
        if (!(specOwned.affected_files ?? []).includes('spec/spec.md')) {
          throw new Error(`ref 命名问题须回 spec owner：${JSON.stringify(specOwned.affected_files)}`);
        }
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
      const { root: ocrRoot } = seedTieringProject({ alignRefIds: true, regionAttest: true });
      try {
        const gap = runTieringCheck(ocrRoot, jdgOcrDown) as unknown as { affected_files?: string[]; details?: string };
        if ((gap.affected_files ?? []).some(f => f.startsWith('spec/'))) {
          throw new Error(`OCR 环境缺口不得把 spec 拉进责任方：${JSON.stringify(gap.affected_files)}`);
        }
        if (!/OCR 执行能力缺失/.test(gap.details ?? '')) throw new Error(`能力缺口须如实成文：${gap.details}`);
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(ocrRoot, { recursive: true, force: true });
      }

      // ① ref 命名不一致 + 无覆盖证据 → 证据不可消费，责任方 spec：obligation 带 repair_owner/
      //    affected_files，归因不再落 code_regression（spec_capture_gap）。
      //    plan e7a2c4f1 §3.5 起**不产任何回退候选**——账本/形状档只披露不交接。
      {
        const { root: specRoot } = seedTieringProject({});
        try {
          const gate = runTieringCheck(specRoot, jdgOcrOk);
          if (gate.structured?.channel_evidence_usable !== false) throw new Error('本段前提：本轮证据须不可消费');
          const route = routeOf(specRoot, gate);
          if (route.obligationStatus !== 'FAIL') throw new Error(`证据不可消费须产 BLOCKER：${route.detail}`);
          if (route.owner !== 'spec') throw new Error(`ref 命名问题须归 spec owner：${route.owner}（${route.detail}）`);
          if (!route.files.includes('spec/spec.md') || !route.files.includes('spec/ui-spec.yaml')) {
            throw new Error(`责任文件须点到两个文件：${JSON.stringify(route.files)}`);
          }
          if (route.kind === 'code_regression') throw new Error('证据通道断裂不得被归成 code_regression');
          if (route.kind !== 'spec_capture_gap') throw new Error(`期望 spec_capture_gap，实得 ${route.kind}`);
          // plan e7a2c4f1 §3.5（G26，本条较第二笔收紧）：账本/形状档**只披露不交接**——
          // 责任方与责任文件仍在 obligation 上（上面四条断言），但不再产出回退候选，
          // 因为没有上游产物需要作废。零候选同时排除了"冤枉 coding"。
          if (route.categories.length !== 0) {
            throw new Error(`账本/形状档不得产出任何回退候选：${JSON.stringify(route.categories)}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(specRoot, { recursive: true, force: true });
        }
      }
      // ② OCR 环境缺口 + 无覆盖证据 → 责任方 capability，且**不产生任何 repair 候选**（三档不回 coding，也不冤枉 spec）。
      //    plan c3f8a2d7 §3.2③：阻断绑定全部归 capability 的证据义务门复用外部能力缺席投影
      //    （externalBlocked/capability_missing），归因随之为 external_block（原为 toolchain；两者都不盲重试）。
      {
        const { root: capRoot } = seedTieringProject({ alignRefIds: true });
        try {
          const gate = runTieringCheck(capRoot, jdgOcrDown);
          if (gate.structured?.channel_evidence_usable !== false) throw new Error('本段前提：本轮证据须不可消费');
          const route = routeOf(capRoot, gate);
          if (route.owner !== 'capability') throw new Error(`OCR 能力缺口须归 capability：${route.owner}（${route.detail}）`);
          if (route.files.some(f => f.startsWith('spec/'))) throw new Error(`能力缺口不得拉 spec 下水：${JSON.stringify(route.files)}`);
          if (route.kind !== 'external_block') throw new Error(`期望 external_block，实得 ${route.kind}`);
          if (route.categories.length > 0) throw new Error(`能力缺口不得产回退候选：${JSON.stringify(route.categories)}`);
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(capRoot, { recursive: true, force: true });
        }
      }
      // ③ 反例：真实产品缺陷（屏 fail + must_fix）仍归 coding——本条路由不得把产品真值洗成
      //    spec/capability，即使同轮还带着 ref 命名降级。
      {
        const { root: codingRoot } = seedTieringProject({
          patch: (_id, i) => (i === 0 ? { verdict: 'fail', must_fix: ['半模态高度与参考图不符'] } : {}),
        });
        try {
          const gate = runTieringCheck(codingRoot, jdgOcrOk);
          const route = routeOf(codingRoot, gate);
          if (route.owner !== 'coding') throw new Error(`真实产品缺陷须归 coding：${route.owner}（${route.detail}）`);
          // 完整 summary（gate + obligation）下，屏 fail 让 hard-pixel gate 自己 FAIL，
          // 归因先命中既有 `visual_gap` 优先级（classifier 的 visual_diff* 前缀）——这是**既有**
          // 分类，本笔不为过测试去改它；要锁的是"产品真值不得被洗成 spec/capability"。
          if (route.kind !== 'visual_gap') throw new Error(`产品真值须走既有视觉分类：${route.kind}`);
          // coding 候选仍受既有 T3 约束（只由已执行 StepResult 的冻结 pair 产生，须 coding_candidate）——
          // 本条不放宽它；这里锁的是"产品真值不得被洗成 spec/capability 候选"。
          if (route.categories.some(c => c === 'spec' || c === 'plan')) {
            throw new Error(`产品缺陷不得被洗成 spec/plan 候选：${JSON.stringify(route.categories)}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(codingRoot, { recursive: true, force: true });
        }
      }
      // ④ 反例（codex 二轮阻断）：**计划侧绑定断裂**（TC 关联的 AC 没有 checkpoint）即使同轮
      //    视觉证据也不可消费，也不得冒领 visual gate 的责任方——那是计划问题，不是 spec 引用
      //    或 OCR 能力问题。错附之后会被提成 obligation owner，进而错判 toolchain / 错开 spec 候选。
      {
        const { root: unboundRoot } = seedTieringProject({ alignRefIds: true });
        try {
          const gate = runTieringCheck(unboundRoot, jdgOcrDown);
          if (gate.structured?.evidence_block_owner !== 'capability') throw new Error('本段前提：gate 须判 capability');
          const route = routeOf(unboundRoot, gate, { flows: {}, criteria: [{ id: 'AC-8', priority: 'P0' }] });
          if (route.bindingOwner !== undefined) throw new Error(`绑定断裂不得附着视觉责任方：${route.bindingOwner}`);
          if (route.owner !== undefined) throw new Error(`绑定断裂不得被提成 obligation owner：${route.owner}（${route.detail}）`);
          if (route.categories.length > 0) throw new Error(`绑定断裂不得产回退候选：${JSON.stringify(route.categories)}`);
          if (route.obligationStatus !== 'FAIL') throw new Error('绑定断裂仍须是 BLOCKER');
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(unboundRoot, { recursive: true, force: true });
        }
      }
    });
  });

  run('P3-T3 coverage judgement must not err in either direction (ocr down / skipped screen / clean check)', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      // ① 截图在、屏 pass、无 must_fix，但 OCR 不可用且无 region_attest → 仍不可用
      {
        const { root } = seedTieringProject({ alignRefIds: true });
        try {
          const gate = runTieringCheck(root, jdgOcrDown);
          if ((gate.structured?.placement_verified_screens ?? []).length !== 0) throw new Error('OCR 不可用不得算已核');
          if (gate.structured?.channel_evidence_usable !== false) {
            throw new Error(`OCR 不可用且无 region_attest 时不得可用：${JSON.stringify(gate.structured)}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // ② 有效文本锚不足 2 个的屏被 collectTextPlacementSignals 直接跳过 → 绝不算 placement-verified
      {
        const { root } = seedTieringProject({ alignRefIds: true, anchorCount: 1 });
        try {
          const gate = runTieringCheck(root);
          if ((gate.structured?.placement_verified_screens ?? []).length !== 0) {
            throw new Error(`锚点不足被跳过的屏不得算已核：${JSON.stringify(gate.structured?.placement_verified_screens)}`);
          }
          if (gate.structured?.channel_evidence_usable !== false) throw new Error('"根本没核过"不得当成"核过没问题"');
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
      // ③ 核对成功、零异常、无 region_attest → 仍算 verified 且可用（干净屏不进 perScreen，判据不得因此判它不可用）
      {
        const { root } = seedTieringProject({ alignRefIds: true });
        try {
          const gate = runTieringCheck(root);
          const verified = gate.structured?.placement_verified_screens ?? [];
          for (const s of JDG_SCREENS) {
            if (!verified.includes(s.id)) throw new Error(`核对跑完的屏须登记：缺 ${s.id}（${JSON.stringify(verified)}）`);
          }
          if (gate.structured?.channel_evidence_usable !== true) {
            throw new Error(`干净核对须可用：${gate.details}`);
          }
        } finally {
          clearFrameworkConfigCache();
          fs.rmSync(root, { recursive: true, force: true });
        }
      }
    });
  });

  run('P3-T4 overlay screens judge only inside the overlay root subtree; non-overlay screens unchanged; skipped nodes reported as unknowns in BOTH pass and fail branches', () => {
    if (!isJimpAvailable()) return;
    /** 全白截图=每个 Image 区域都"无结构、与背景不可区分"；差别只来自判定范围 */
    const seedVisibilityProject = (
      overlayHasImage: boolean,
      withNonOverlay: boolean,
      skipCause?: 'overlay_root_missing' | 'slug_conflict',
    ): string => {
      const root = mkProject();
      const dir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      const overlayLogicalId = 'card_type_sheet__overlay__cts_root';
      // 文件名走既有 slug 归一（双下划线压成单下划线）——宿主实际就是这个形态
      const overlaySlug = sanitizeVisualDiffScreenSlug(overlayLogicalId)!;
      if (overlaySlug !== 'card_type_sheet_overlay_cts_root') throw new Error(`slug 口径变了：${overlaySlug}`);
      const node = (id: string, type: string, bounds: string, children: unknown[] = []): unknown =>
        ({ attributes: { bounds, type, id, key: '', text: '', clickable: 'false' }, children });
      const writeLayout = (slug: string, children: unknown[]): void => {
        fs.writeFileSync(path.join(dir, `layout-${slug}.json`), JSON.stringify({
          schema_version: 'hylyre-hypium-ui-dump-v1',
          tree: node('', 'Screen', '[0,0][100,200]', [node('', 'root', '[0,0][100,200]', children)]),
        }));
        writeMinimalColorPng(path.join(dir, `shot-${slug}.png`), 100, 200, 0xffffffff);
      };
      writeLayout(overlaySlug, [
        // 底页图标：overlay 根子树之外，被半模态盖住——不得参与判定
        node('bg_icon', 'Image', '[5,5][25,25]'),
        node(skipCause === 'overlay_root_missing' ? 'some_other_root' : 'cts_root', 'overlay_panel', '[0,100][100,200]',
          overlayHasImage ? [node('cts_icon', 'Image', '[10,110][30,130]')] : [node('cts_title', 'Text', '[10,110][30,130]')]),
      ]);
      const screens: Array<Record<string, unknown>> = [{ screen_id: overlayLogicalId }];
      // 归一冲突：两个逻辑 id 压成同一 slug（采集侧已 fail-closed，读侧只能如实披露不判定）
      if (skipCause === 'slug_conflict') screens.push({ screen_id: 'card_type_sheet_overlay_cts_root' });
      if (withNonOverlay) {
        writeLayout('bank_card_selection', [
          node('bcs_icon_a', 'Image', '[5,5][25,25]'),
          node('bcs_icon_b', 'Image', '[40,40][60,60]'),
        ]);
        screens.push({ screen_id: 'bank_card_selection' });
      }
      fs.writeFileSync(path.join(dir, 'visual-diff.json'), JSON.stringify({ schema_version: '1.1', screens }));
      return root;
    };
    // (a) FAIL 分支：overlay 子树内的空白 Image 照常命中；子树外的底页节点不参与，计入 unknowns
    const failRoot = seedVisibilityProject(true, true);
    try {
      const [r] = checkRenderVisibilityCalibrate(baseCtx(failRoot)) as Array<{ status: string; details?: string; structured?: { findings?: Array<{ screen: string; nodeIndex: number }> } }>;
      if (!r || r.status !== 'FAIL') throw new Error(`overlay 子树内真命中须照常 FAIL：${JSON.stringify(r)}`);
      const findings = r.structured?.findings ?? [];
      const overlayHits = findings.filter(f => f.screen === 'card_type_sheet_overlay_cts_root');
      if (overlayHits.length !== 1) throw new Error(`overlay 屏只应判子树内 1 个节点，实得 ${overlayHits.length}：${r.details}`);
      if (findings.filter(f => f.screen === 'bank_card_selection').length !== 2) {
        throw new Error(`非 overlay 屏行为不得改变（应全树判定 2 个）：${r.details}`);
      }
      if (!/未核 1 个 overlay 根子树外节点/.test(r.details ?? '')) {
        throw new Error(`FAIL 分支也须报 unknowns：${r.details}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(failRoot, { recursive: true, force: true });
    }
    // (b) PASS 分支：overlay 子树内无 Image → 零命中，跳过数同样如实披露
    const passRoot = seedVisibilityProject(false, false);
    try {
      const [r] = checkRenderVisibilityCalibrate(baseCtx(passRoot)) as Array<{ status: string; details?: string }>;
      if (!r || r.status !== 'PASS') throw new Error(`子树内无命中应 PASS：${JSON.stringify(r)}`);
      if (!/未核 1 个 overlay 根子树外节点/.test(r.details ?? '')) {
        throw new Error(`PASS 分支须报 unknowns：${r.details}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(passRoot, { recursive: true, force: true });
    }
    // (c)(d) 整屏被跳过时"未核"必须出声：唯一屏的 overlay 根不在树里 / 全部屏 slug 归一冲突
    for (const [cause, pattern] of [
      ['overlay_root_missing', /overlay 根 cts_root 未定位到布局树节点/],
      ['slug_conflict', /对应多个逻辑 screen_id/],
    ] as Array<['overlay_root_missing' | 'slug_conflict', RegExp]>) {
      const skipRoot = seedVisibilityProject(true, false, cause);
      try {
        const out = checkRenderVisibilityCalibrate(baseCtx(skipRoot)) as Array<{ status: string; details?: string }>;
        if (out.length !== 1) throw new Error(`${cause}：整屏未核不得静默返回空结果（实得 ${out.length} 条）`);
        if (out[0]!.status !== 'PASS' || !/已核 0 屏/.test(out[0]!.details ?? '')) {
          throw new Error(`${cause}：须以"已核 0 屏 + unknowns"披露：${JSON.stringify(out[0])}`);
        }
        if (!pattern.test(out[0]!.details ?? '')) throw new Error(`${cause}：unknown 文案须点明原因：${out[0]!.details}`);
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(skipRoot, { recursive: true, force: true });
      }
    }
  });

  run('P3-T5 the new degradation exit is not a new entrance for the three 3.0.0 fake-pass vectors', () => {
    if (!isJimpAvailable()) return;
    withoutVisualProvider(() => {
      // 先证明"新出口确实开着"：四屏 refUnavailable（advisory 降级）+ 逐屏 region_attest → 可消费。
      const { root } = seedTieringProject({ regionAttest: true });
      try {
        const relaxed = runTieringCheck(root);
        if (relaxed.structured?.channel_evidence_usable !== true) {
          throw new Error(`前提不成立：降级出口应已放行本轮视觉证据：${relaxed.details}`);
        }
        // 出口开着的同时，三条历史假 PASS 向量的**责任门**必须各自照旧拒绝（复用既有反例夹具）。
        // ① explicit_skip 无界（派生器自行 skip 掉 channel=hylyre 的 P0）——既有派生覆盖判据
        const skipCoverage = evaluateChannelDerivedCoverage({
          hylyreTcIds: ['TC-001', 'TC-002'],
          derivedTcIds: ['TC-001'],
          legacyExplicitSkipTcIds: ['TC-002'],
        });
        if (skipCoverage.ok || !skipCoverage.laundered_skips.includes('TC-002')) {
          throw new Error(`explicit_skip 不得洗白未派生的 P0：${JSON.stringify(skipCoverage)}`);
        }
        // ② semantic_layout 自声明绕视觉硬门禁（homepage 组合：原始需求"完全参考" + spec 降档 + headless）
        const prevHeadless = process.env.MAISON_GOAL_HEADLESS;
        process.env.MAISON_GOAL_HEADLESS = '1';
        try {
          const reqDir = path.join(root, 'doc', 'features', '原始需求');
          fs.mkdirSync(reqDir, { recursive: true });
          fs.writeFileSync(path.join(reqDir, '原始需求.md'), '本需求页面布局完全参考 1.首页-无卡.jpg，数据全部 mock。');
          const downgraded = [
            '```yaml', 'ui_change: new_or_changed', 'fidelity_target: semantic_layout',
            'visual_handoff:', '  kind: screenshot_pack', '  authoritative_refs:',
            '    - id: home', '      path: doc/features/原始需求/1.png', '```',
          ].join('\n');
          const gov = checkFidelityGovernance(baseCtx(root), downgraded);
          const blocker = gov.find(x => x.id === 'fidelity_target_intent_nudge' && x.severity === 'BLOCKER' && x.status === 'FAIL');
          if (!blocker) throw new Error(`semantic_layout 自声明仍须 BLOCKER：${JSON.stringify(gov)}`);
        } finally {
          if (prevHeadless === undefined) delete process.env.MAISON_GOAL_HEADLESS;
          else process.env.MAISON_GOAL_HEADLESS = prevHeadless;
        }
        // ③ testing 期产品 fast path（BankAddConstants 事故形态）——既有行为开关扫描
        const switchFile = path.join(root, 'mod', 'src', 'main', 'ets', 'constant', 'BankAddConstants.ets');
        fs.mkdirSync(path.dirname(switchFile), { recursive: true });
        fs.writeFileSync(switchFile, [
          'export class BankAddConstants {',
          '  static readonly DEVICE_TEST_FAST_PATH: boolean = true;',
          '}',
        ].join('\n'), 'utf-8');
        const hits = scanBehaviorSwitches({ projectRoot: root, feature: 'bank-card', phase: 'testing' });
        if (!hits.some(h => h.symbol === 'DEVICE_TEST_FAST_PATH')) {
          throw new Error(`testing 期 fast path 仍须命中：${JSON.stringify(hits)}`);
        }
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
      // legacy 人签 + explicit skip 屏叠加降级出口，同样不构成可消费证据（视觉侧自守）
      const { root: signedRoot } = seedTieringProject({
        alignRefIds: true,
        patch: (_id, i) => (i === 0
          ? { verdict: 'skipped', confirmed_by: 'user_requirement' }
          : { confirmed_by: 'user_requirement' }),
      });
      try {
        const gate = runTieringCheck(signedRoot, jdgOcrDown);
        if (gate.structured?.channel_evidence_usable !== false) {
          throw new Error(`人签与 explicit skip 不构成覆盖证据：${JSON.stringify(gate.structured)}`);
        }
        for (const status of ['PASS', 'WARN'] as const) {
          if (visualGateAllowsEvidence({ ...gate, status } as never)) throw new Error(`聚合 ${status} 也不得放行`);
        }
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(signedRoot, { recursive: true, force: true });
      }
    });
  });

  /** f7a3d9c2 e2e 夹具：单 fail 屏（must_fix 1 条 + 锚定 defect）——可指纹、有 actionable 残差 */
  function writeFuseFixture(root: string, opts: { anchored?: boolean } = {}): void {
    const dir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
      '```yaml\nui_change: new_or_changed\n```\n',
    );
    fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
    const shot = path.join(dir, 'shot-home.png');
    writeMinimalRedPng(shot, 10, 10);
    const h = hashScreenshotFile(shot);
    fs.writeFileSync(
      path.join(dir, 'visual-diff.json'),
      JSON.stringify({
        schema_version: '1.1',
        screens: [{
          screen_id: 'home',
          verdict: 'fail',
          screenshot_path: 'doc/features/bank-card/device-testing/device-screenshots/shot-home.png',
          ref_id: 'home',
          evaluated_screenshot_hash: h,
          screenshot_hash: h,
          must_fix: ['修复 close 与卡面的重叠'],
          reverse_missing: [],
          defects: [{
            class: 'overlap',
            element: 'close',
            bbox: [0.1, 0.1, 0.2, 0.2],
            severity: 'major',
            note: 'close 与卡面重叠',
            ...(opts.anchored === false ? {} : { must_fix_refs: [0] }),
          }],
        }],
      }),
      'utf-8',
    );
  }

  run('f7a3_fuse_two_rounds_same_fingerprints_blocks_and_classifies', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    delete process.env.MAISON_GOAL_RUN_ID;
    delete process.env.MAISON_GOAL_ATTEMPT;
    try {
      writeFuseFixture(root);
      // 轮 1：干净账本 → appended、不熔；模拟 runner 追加
      const r1 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const p1 = (r1[0] as { structured?: VisualDiffStructuredPayload }).structured;
      if (!p1?.round || p1.round.disposition !== 'appended' || p1.round.decision.fused) {
        throw new Error(`轮 1 应 appended 且不熔：${JSON.stringify(p1?.round)}`);
      }
      if (!p1.fingerprintable || p1.defect_fingerprints.length === 0) {
        throw new Error('夹具应可指纹且指纹非空');
      }
      const ledgerPath = visualRoundsLedgerPath(root, 'bank-card');
      // 用不同 screens_hash 伪造"上一轮"（同指纹、经历了重采）——本轮与之比较应熔断
      const prior = evaluateVisualRound(ledgerPath, {
        loopId: p1.loop_id,
        attemptId: null,
        goalRunId: null,
        buildFingerprint: p1.build_fingerprint ?? '',
        screensHash: 'prev-round-screens',
        defectFingerprints: p1.defect_fingerprints,
        sourceFailHitIds: p1.source_fail_hit_ids,
        fingerprintable: true,
        awaitHumanOnly: false,
        actionableResidual: true,
      });
      appendVisualRound(ledgerPath, prior.row);
      // 轮 2：同指纹 + 状态不同（screens_hash 变）→ fuse BLOCKER + failure_kind
      const r2 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit2 = r2[0] as { status: string; details?: string; failure_kind?: string; structured?: VisualDiffStructuredPayload };
      if (!/无进展熔断/.test(hit2.details ?? '')) {
        throw new Error(`应出现 no_progress_fuse 命中：${(hit2.details ?? '').slice(0, 400)}`);
      }
      if (hit2.failure_kind !== 'no_progress_fuse') {
        throw new Error(`failure_kind 应为 no_progress_fuse（goal-runner 首触即 halt 的 classification 通道）：${hit2.failure_kind}`);
      }
      if (hit2.structured?.round?.decision.attribution !== 'no_fix_attempt') {
        throw new Error(`build 未变应归因 no_fix_attempt：${JSON.stringify(hit2.structured?.round?.decision)}`);
      }
      // 轮 3（duplicate 重放，rev5 codex 指定）：把轮 2 的 fused 行追加后原样重跑——
      // 撞同 round_key → duplicate，但外层必须仍看到 fuse。
      appendVisualRound(ledgerPath, hit2.structured!.round!.row);
      const r3 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit3 = r3[0] as { details?: string; failure_kind?: string; structured?: VisualDiffStructuredPayload };
      if (hit3.structured?.round?.disposition !== 'duplicate') {
        throw new Error(`轮 3 应为 duplicate：${JSON.stringify(hit3.structured?.round?.disposition)}`);
      }
      if (hit3.failure_kind !== 'no_progress_fuse' || !/duplicate 重放/.test(hit3.details ?? '')) {
        throw new Error('duplicate 必须重放 fused=true——外层 gate 不得看到 no-op');
      }
    } finally {
      if (prevRunId !== undefined) process.env.MAISON_GOAL_RUN_ID = prevRunId;
      if (prevAttempt !== undefined) process.env.MAISON_GOAL_ATTEMPT = prevAttempt;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('f7a3_mustfix_unanchored_blocks_pixel1to1_only', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    try {
      // 需要 P0 屏语境：锚定门禁只对 pixel_1to1 P0 屏——构造 ui-spec 声明 home 为 P0
      writeFuseFixture(root, { anchored: false });
      fs.writeFileSync(
        uiSpecAbsPath(root, 'bank-card'),
        JSON.stringify({
          schema_version: '1.0',
          screens: [{ id: 'home', priority: 'P0', root: { type: 'navigation_frame', order: 0, children: [] } }],
          tokens: {},
          assets: [],
        }),
        'utf-8',
      );
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit = r[0] as { details?: string };
      if (!/回修指令未结构化锚定/.test(hit.details ?? '')) {
        throw new Error(`must_fix 无 must_fix_refs 引用应 BLOCKER（filler defects 不作数）：${(hit.details ?? '').slice(0, 400)}`);
      }
      // 补锚定后该命中消失
      writeFuseFixture(root, { anchored: true });
      const r2 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit2 = r2[0] as { details?: string };
      if (/回修指令未结构化锚定/.test(hit2.details ?? '')) {
        throw new Error('逐条锚定后不应再命中');
      }
      // 守恒：同一夹具在非 pixel_1to1 档不产生锚定 BLOCKER
      writeFuseFixture(root, { anchored: false });
      const r3 = checkVisualDiff(baseCtx(root));
      const hit3 = r3[0] as { details?: string };
      if (/回修指令未结构化锚定/.test(hit3.details ?? '')) {
        throw new Error('t6b 守恒：semantic_layout 不得新增锚定 BLOCKER');
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('f7a3_conservation_semantic_layout_no_fuse_no_receipt_requirement', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    delete process.env.MAISON_GOAL_RUN_ID;
    try {
      writeFuseFixture(root);
      // 伪造"上一轮"同指纹行——若 fuse 未按档位隔离，semantic 档会误熔
      const probe = checkVisualDiff(baseCtx(root));
      const payload = (probe[0] as { structured?: VisualDiffStructuredPayload }).structured;
      if (!payload) throw new Error('semantic 档也应产出结构化 payload（账本观测两档通用）');
      if (payload.actionable_residual !== false) {
        throw new Error('t6b 守恒：actionable residual 仅 pixel_1to1 生效（decision 恒 fused=false）');
      }
      const ledgerPath = visualRoundsLedgerPath(root, 'bank-card');
      const prior = evaluateVisualRound(ledgerPath, {
        loopId: payload.loop_id,
        attemptId: null,
        goalRunId: null,
        buildFingerprint: payload.build_fingerprint ?? '',
        screensHash: 'prev-round-screens',
        defectFingerprints: payload.defect_fingerprints,
        sourceFailHitIds: payload.source_fail_hit_ids,
        fingerprintable: true,
        awaitHumanOnly: false,
        actionableResidual: true,
      });
      appendVisualRound(ledgerPath, prior.row);
      const r = checkVisualDiff(baseCtx(root));
      const hit = r[0] as { details?: string; failure_kind?: string; structured?: VisualDiffStructuredPayload };
      if (/无进展熔断/.test(hit.details ?? '') || hit.failure_kind === 'no_progress_fuse') {
        throw new Error('t6b 守恒：semantic_layout 不得出现 fuse BLOCKER');
      }
      if (hit.structured?.round?.decision.fused) {
        throw new Error('t6b 守恒：semantic 档 decision 恒 fused=false');
      }
      if (/critic 回执/.test(hit.details ?? '') && /candidate-pass 均须/.test(hit.details ?? '')) {
        throw new Error('t6b 守恒：无 attest 的 semantic 档不得强制回执');
      }
      // ui_change: none → 整个 visual_diff 检查零接触（零新增一切）
      fs.writeFileSync(
        path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: none\n```\n',
      );
      const none = checkVisualDiff(baseCtx(root));
      if (none.length !== 0) {
        throw new Error(`t6b 守恒：ui_change=none 应零结果：${JSON.stringify(none.map(x => x.id))}`);
      }
    } finally {
      if (prevRunId !== undefined) process.env.MAISON_GOAL_RUN_ID = prevRunId;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // ========== plan f6b2d9a4：三轴检测 / 三段式路由 / 两谓词 验收矩阵 ==========
  const eq = (a: unknown, b: unknown, m: string): void => {
    if (a !== b) throw new Error(`${m}: 期望 ${JSON.stringify(b)}，实际 ${JSON.stringify(a)}`);
  };

  run('f6b2d9a4 T1: 显式枚举 > 推断；否定优先——「不要求 pixel_1to1，semantic_layout 即可」→ semantic', () => {
    eq(detectDesiredFidelity('页面与截图一致；不要求 pixel_1to1，semantic_layout 即可。').desired,
      'semantic_layout', '否定的 pixel 枚举不作数，非否定 semantic 枚举生效');
    eq(detectDesiredFidelity('对照参考截图保真实现（pixel_1to1 意图）。').desired, 'pixel_1to1', '枚举字面量识别（下划线词边界）');
    eq(detectDesiredFidelity('按截图还原页面。').desired, 'pixel_1to1', '参考措辞=瞄准截图（ambiguous 态删除）');
    eq(detectDesiredFidelity('实现一个设置页。').desired, 'semantic_layout', '无视觉措辞缺省');
  });

  run('f6b2d9a4 T1: hard 词视觉邻域限定——异章节「严格验收」不翻档；视觉语境「必须像素级」=hard', () => {
    eq(detectAcceptanceStrictness('交付流程需评审，文档齐全后严格验收归档。'), 'best_effort', '非视觉语境不翻 hard');
    eq(detectAcceptanceStrictness('界面必须像素级还原，不接受降级。'), 'hard', '视觉语境 hard');
    eq(detectAcceptanceStrictness('结构/颜色/布局尽量一致。'), 'best_effort', '「尽量」=best_effort（缺省同）');
  });

  run('f6b2d9a4 T1: 素材轴——「从截图裁剪获取」→auto_crop；指定素材目录→user_dir；无措辞→null', () => {
    eq(detectAssetAcquisitionIntent('无高保真素材时，logo/图标/插画可从原始截图裁剪获取。'), 'auto_crop', 'auto_crop');
    eq(detectAssetAcquisitionIntent('已提供切图资源目录 assets/。'), 'user_dir', 'user_dir');
    eq(detectAssetAcquisitionIntent('实现一个设置页。'), null, '无措辞');
  });

  run('f6b2d9a4 P0 路由①: inferred=semantic + CLI 升 pixel → selected/effective=pixel（升档真实生效）', () => {
    const d = resolveFidelityRoutingDecision({
      requirementText: '实现一个设置页。', manifestFidelity: 'pixel_1to1',
      manifestFidelitySource: 'explicit_cli',
      capability: { hasVision: true, ocrAvailable: true },
      executionIdentity: 'x', requirementSha: 'a'.repeat(64),
    });
    eq(d.inferred, 'semantic_layout', 'inferred');
    eq(d.selected, 'pixel_1to1', 'selected（CLI 升档进路由）');
    eq(d.effective, 'pixel_1to1', 'effective');
    eq(d.decision.source, 'explicit_cli', 'source');
  });

  // ==========================================================================
  // plan d8c5f3a7 T1：两 run 决策身份断言（能力真值跨 run 收口）
  // 事故背景：canary 跨 run 不可采信 + TTL 内不重探 = 「每 7 天只有第一个 run 有视觉」。
  // 修复后第二个 run 会重探并写本 run 的 run_id；此处断言**决策身份随 run 更新**，
  // 防止「能力相同 → 复用上一个 run 的 decision_id」把跨 run 的决策混为一谈。
  // ==========================================================================
  run('T1 两 run 决策身份: 能力完全相同时 run2.decision_id 仍须 ≠ run1（execution_identity 进公式）', () => {
    const common = {
      requirementText: '完全参考截图做像素级还原（pixel_1to1），结构/颜色/布局尽量一致。',
      capability: { hasVision: true, ocrAvailable: true },
      requirementSha: 'b'.repeat(64),
    };
    const d1 = resolveFidelityRoutingDecision({ ...common, executionIdentity: 'run-1' });
    const d2 = resolveFidelityRoutingDecision({ ...common, executionIdentity: 'run-2' });
    eq(d1.effective, 'pixel_1to1', 'run1 有视觉 → 不钳');
    eq(d2.effective, 'pixel_1to1', 'run2 有视觉 → 同样不钳（永久陷阱已解）');
    if (d1.decision.decision_id === d2.decision.decision_id) {
      throw new Error('跨 run 必须产生不同 decision_id（execution_identity 是公式输入项）');
    }
  });

  run('T1 两 run 决策身份: 同 run 同输入重复计算 → decision_id 幂等', () => {
    const args = {
      requirementText: '完全参考截图做像素级还原（pixel_1to1），结构/颜色/布局尽量一致。',
      capability: { hasVision: true, ocrAvailable: true },
      requirementSha: 'c'.repeat(64),
      executionIdentity: 'run-1',
    };
    const a = resolveFidelityRoutingDecision(args);
    const b = resolveFidelityRoutingDecision(args);
    eq(a.decision.decision_id, b.decision.decision_id, '同 run 同输入须幂等');
  });

  run('T1 能力真值直达档位: 同一 run 下 hasVision=false→钳、true→不钳（canary 采信与否的下游后果）', () => {
    const common = {
      requirementText: '完全参考截图做像素级还原（pixel_1to1），结构/颜色/布局尽量一致。',
      requirementSha: 'd'.repeat(64),
      executionIdentity: 'run-1',
    };
    // 事故形态：canary 不可采信 → adapter_declared → blind_safe → hasVision=false
    const blind = resolveFidelityRoutingDecision({ ...common, capability: { hasVision: false, ocrAvailable: true } });
    eq(blind.effective, 'semantic_layout', '无视觉 → 钳到 semantic_layout（2026-07-24 事故档位）');
    eq(blind.clamped, true, '须如实标记 clamped');
    // 修复形态：重探成功 → run_probed 采信 → hasVision=true
    const seeing = resolveFidelityRoutingDecision({ ...common, capability: { hasVision: true, ocrAvailable: true } });
    eq(seeing.effective, 'pixel_1to1', '有视觉 → 保持 pixel_1to1');
    eq(seeing.clamped, false, '不得标记 clamped');
    // 严格度轴不受影响：银行卡原话是「尽量一致」→ best_effort（f6 冻结口径，勿改判 hard）
    eq(blind.strictness, 'best_effort', 'strictness 轴与能力轴正交');
    eq(seeing.strictness, 'best_effort', 'strictness 轴与能力轴正交');
  });

  run('f6b2d9a4 P0 路由②: legacy receipt 无降档权；pixel+hard 能力不足 → capability defer', () => {
    const d = resolveFidelityRoutingDecision({
      requirementText: '界面必须像素级还原，不接受降级，完全参考截图。',
      manifestFidelity: 'semantic_layout', downgradeReceiptValid: true,
      capability: { hasVision: false, ocrAvailable: true },
      executionIdentity: 'x', requirementSha: 'a'.repeat(64),
    });
    eq(d.inferred, 'pixel_1to1', 'inferred 保留（ratchet 锚不被洗）');
    eq(d.selected, 'pixel_1to1', 'legacy receipt 不能降低冻结需求');
    eq(d.defer, true, '能力不足应诚实 capability defer');
    eq(d.decision.source, 'requirement_self_declared', 'source');
    const ctx = { fidelityTarget: d.effective, acceptanceStrictness: d.strictness } as CheckContext;
    eq(isHardPixelContract(ctx), false, 'effective clamp 只描述当前能力；runner 由 defer 阻止进入质量闭合');
  });

  run('f6b2d9a4 T2: clamp 三档消费——无视觉+OCR→semantic；无视觉无OCR→reference_only；hard+降档=唯一 DEFER', () => {
    const base = { requirementText: '完全参考截图还原。', executionIdentity: 'x', requirementSha: 'b'.repeat(64) };
    eq(resolveFidelityRoutingDecision({ ...base, capability: { hasVision: false, ocrAvailable: true } }).effective,
      'semantic_layout', 'OCR 档');
    eq(resolveFidelityRoutingDecision({ ...base, capability: { hasVision: false, ocrAvailable: false } }).effective,
      'reference_only', '地板档');
    const hard = resolveFidelityRoutingDecision({
      ...base, requirementText: '必须像素级还原，不接受降级。完全参考截图。',
      capability: { hasVision: false, ocrAvailable: true },
    });
    eq(hard.defer, true, 'pixel∧hard∧clamped=唯一真冲突');
    eq(resolveFidelityRoutingDecision({ ...base, capability: { hasVision: false, ocrAvailable: true } }).defer,
      false, 'best_effort 不 DEFER');
  });

  run('f6b2d9a4 P0-1 谓词对照: ratchet 只在 hard contract 抬升；best_effort 记 WARN/缺省严重度', () => {
    const hardCtx = { fidelityTarget: 'pixel_1to1', acceptanceStrictness: 'hard' } as CheckContext;
    const softCtx = { fidelityTarget: 'pixel_1to1', acceptanceStrictness: 'best_effort' } as CheckContext;
    eq(fidelityRatchetFailOrWarn(hardCtx, true).status, 'FAIL', 'hard→FAIL');
    eq(fidelityRatchetFailOrWarn(softCtx, true).status, 'WARN', 'best_effort→WARN（记债不阻塞）');
    eq(fidelityRatchetSeverity(hardCtx, 'MAJOR'), 'BLOCKER', 'hard 抬升');
    eq(fidelityRatchetSeverity(softCtx, 'MAJOR'), 'MAJOR', 'best_effort 不抬升');
    eq(isPixel1to1(softCtx), true, '执行类谓词仍看 pixel target（提取/度量全力跑）');
  });

  run('f6b2d9a4 T2: decision_id 覆盖 routing 输入——capability/manifest 变化不复用同 ID', () => {
    const base = { requirementText: '完全参考截图。', executionIdentity: 'x', requirementSha: 'c'.repeat(64) };
    const a = resolveFidelityRoutingDecision({ ...base, capability: { hasVision: true, ocrAvailable: true } });
    const b = resolveFidelityRoutingDecision({ ...base, capability: { hasVision: false, ocrAvailable: true } });
    const c = resolveFidelityRoutingDecision({ ...base, capability: { hasVision: true, ocrAvailable: true }, manifestFidelity: 'pixel_1to1' });
    if (a.decision.decision_id === b.decision.decision_id) throw new Error('capability 变化须换 decision_id');
    if (a.decision.decision_id === c.decision.decision_id) throw new Error('manifest 输入变化须换 decision_id');
    const a2 = resolveFidelityRoutingDecision({ ...base, capability: { hasVision: true, ocrAvailable: true } });
    eq(a2.decision.decision_id, a.decision.decision_id, '同输入幂等');
  });


  run('post-impl3 P0-2: pixel+best_effort 未签 defer 不进人签区（不 HALT——债务链承载）', () => {
    const root = mkProject();
    try {
      const specMd = [
        '```yaml',
        'ui_change: new_or_changed',
        'fidelity_target: pixel_1to1',
        'fidelity_deferrals:',
        '  - element_id: search_bar',
        '    reason: defer test',
        '```',
      ].join('\n');
      const r = checkFidelityGovernance(
        baseCtx(root, { fidelityTarget: 'pixel_1to1', acceptanceStrictness: 'best_effort' }), specMd,
      );
      const hardFail = r.find(x => x.id === 'fidelity_deferrals_human_sign' && x.status === 'FAIL');
      if (hardFail) throw new Error('best_effort 不得因未签 defer HALT: ' + JSON.stringify(hardFail));
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('post-impl3 P0-3: 快照判盲 → adapterImageInput 派生为 none（blind 门禁与 fidelity 同步）', () => {
    if (deriveEffectiveAdapterImageInput(false, 'tool_read') !== 'none') throw new Error('快照盲须转 none');
    if (deriveEffectiveAdapterImageInput(true, 'tool_read') !== 'tool_read') throw new Error('快照 visual 保留探测值');
    if (deriveEffectiveAdapterImageInput(null, 'native_attach') !== 'native_attach') throw new Error('无快照回落探测');
  });

  // ==========================================================================
  // t4（plan f3a8c6d2）：**端到端**熔断链路——checkVisualDiff → 账本 → 第二轮裁决。
  // review 指出：此前只验到 captureVisualDiff 的裁决对象，没贯通到消费者，
  // 于是"资格 true 却永远走不到账本"这类断点测不出来。以下两条走真实消费链。
  // ==========================================================================
  // 复用既有 fuse 链路手法（f7a3_fuse_two_rounds_*）：checkVisualDiff **只读**账本，
  // 追加由 runner 完成，故单测须手动 appendVisualRound 模拟 runner 那一步。
  // 两条用例除 `visualFuseEligibility` 外逐字相同——唯一变量就是资格闸。
  const runFuseRound = (root: string, eligibility: { eligible: boolean; actionableMissingIds: string[]; reason: string }) => {
    const ctxOpts = { fidelityTarget: 'pixel_1to1' as const, visualFuseEligibility: eligibility };
    const r1 = checkVisualDiff(baseCtx(root, ctxOpts));
    const p1 = (r1[0] as { structured?: VisualDiffStructuredPayload }).structured;
    const ledgerPath = visualRoundsLedgerPath(root, 'bank-card');
    // 伪造"上一轮"：同缺陷指纹、不同 screens_hash（＝状态变了但问题没变）。
    // 该行必须**有资格**才能当基线，否则第二轮无从比较——这正是资格闸的作用面。
    const prior = evaluateVisualRound(ledgerPath, {
      loopId: p1?.loop_id ?? 'x',
      attemptId: null,
      goalRunId: null,
      buildFingerprint: p1?.build_fingerprint ?? '',
      screensHash: 'prev-round-screens',
      defectFingerprints: p1?.defect_fingerprints ?? [],
      sourceFailHitIds: p1?.source_fail_hit_ids ?? [],
      fingerprintable: true,
      awaitHumanOnly: false,
      actionableResidual: true,
    });
    appendVisualRound(ledgerPath, prior.row);
    const r2 = checkVisualDiff(baseCtx(root, ctxOpts));
    return { p1, hit2: r2[0] as { details?: string; failure_kind?: string; structured?: VisualDiffStructuredPayload } };
  };

  run('7b681a38：spec 与 HMOS 报告沿用快照声明回退，实时用户指定不改本次能力结论', () => {
    const root = mkProject();
    try {
      const specMd = [
        '```yaml', 'ui_change: new_or_changed', 'fidelity_target: pixel_1to1', '```',
      ].join('\n');
      const execution = { runId: 'run-current' };
      const input = {
        projectRoot: root, frameworkRoot: DEFAULT_LAYOUT.frameworkRoot, feature: 'bank-card',
        adapter: 'chrys', phaseIsGlobal: false, profileDir: '', execution,
      };
      initializeFidelityRouting({
        ...input, requirement: '照截图还原页面。', featuresDirRel: 'doc/features',
        executionIdentity: execution.runId, manifestFidelity: 'pixel_1to1',
        runIdForReceipt: execution.runId, requirementProvenance: 'goal_manifest',
      });
      writeLocalConfig(root, { schema_version: '1.0', vision: { image_input_override: 'native_attach' } });
      const ctx = baseCtx(root, resolveHarnessFidelityContextFields(input));
      eq(ctx.adapterImageInput, 'none', '应消费冻结的 none');
      eq(ctx.fidelityClamped, true, '快照路由仍钳制');
      const details = String(checkFidelityGovernance(ctx, specMd)
        .find(x => x.id === 'fidelity_target_declared')?.details ?? '');
      if (!/能力钳制.*本轮未证实，按适配器默认值执行/.test(details)) throw new Error(details);
      const specDir = path.join(root, 'doc', 'features', 'bank-card', 'spec');
      fs.writeFileSync(path.join(specDir, 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'assets:', '  - key: brand_logo', '    acquisition: crop', '',
      ].join('\n'));
      const [crop] = checkBlindCropProhibition(ctx);
      eq(crop.status, 'FAIL', '声明回退至 none 仍执行裁剪禁令');
      if (!/本轮未证实，按适配器默认值执行/.test(crop.details)) throw new Error(crop.details);
      maybeWriteAssetRequest(ctx);
      const request = fs.readFileSync(path.join(specDir, 'asset-request.md'), 'utf-8');
      if (!/本轮未证实，按适配器默认值执行/.test(request)) throw new Error(request);
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('visual report：机器缺陷只给机器证据/修复内容，不出现人签时点', () => {
    const root = mkProject();
    try {
      // 事故形态：有 must_fix 的 FAIL 屏（机器还有活儿要干）。
      writeFuseFixture(root);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const details = r.map((x: { details?: string }) => x.details ?? '').join('\n');
      if (!/修复 close 与卡面的重叠/.test(details)) {
        throw new Error(`报告须保留真实 must_fix 内容：${details.slice(0, 500)}`);
      }
      if (/await_human_visual_confirm|confirmed_by|真人签字/.test(details)) {
        throw new Error('机器质量报告不得输出人签引导');
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('t4 e2e: 合格轮经真实消费链熔断（对照组——证明链路本身通）', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    delete process.env.MAISON_GOAL_RUN_ID;
    delete process.env.MAISON_GOAL_ATTEMPT;
    try {
      writeFuseFixture(root);
      const { hit2 } = runFuseRound(root, {
        eligible: true,
        actionableMissingIds: [],
        reason: '无 P0 缺屏；资格由既有 defects 通道决定',
      });
      if (hit2.failure_kind !== 'no_progress_fuse') {
        throw new Error(`合格轮同指纹两轮必须熔断，实得 failure_kind=${hit2.failure_kind}`);
      }
    } finally {
      if (prevRunId === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = prevRunId;
      if (prevAttempt === undefined) delete process.env.MAISON_GOAL_ATTEMPT; else process.env.MAISON_GOAL_ATTEMPT = prevAttempt;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('t4 e2e: 不合格轮（capture_not_run）在同一链路上绝不熔断——资格闸贯通到账本', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    delete process.env.MAISON_GOAL_RUN_ID;
    delete process.env.MAISON_GOAL_ATTEMPT;
    try {
      writeFuseFixture(root);
      const { p1, hit2 } = runFuseRound(root, {
        eligible: false,
        actionableMissingIds: [],
        reason: 'capture_not_run：本轮未执行视觉采集',
      });
      if (hit2.failure_kind === 'no_progress_fuse') {
        throw new Error('不合格轮绝不能熔断——锁屏/未采集不得被改口成"修了没用"');
      }
      if (p1?.fingerprintable !== false) {
        throw new Error(`不合格轮的 fingerprintable 必须为 false，实得 ${p1?.fingerprintable}`);
      }
      if (p1?.actionable_residual !== false) {
        throw new Error(`不合格轮不得记"可行动残差"，实得 ${p1?.actionable_residual}`);
      }
      if (!/ineligible（本轮整体不参与熔断比较）/.test(hit2.details ?? '')) {
        throw new Error(`须如实给出不参与比较的理由：${(hit2.details ?? '').slice(0, 300)}`);
      }
    } finally {
      if (prevRunId === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = prevRunId;
      if (prevAttempt === undefined) delete process.env.MAISON_GOAL_ATTEMPT; else process.env.MAISON_GOAL_ATTEMPT = prevAttempt;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('t4 e2e: all-mismatched missing-only 轮——capture 端到账本 fuse 整链打通（review P1）', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    delete process.env.MAISON_GOAL_RUN_ID;
    delete process.env.MAISON_GOAL_ATTEMPT;
    try {
      fs.writeFileSync(
        path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n',
      );
      const uiSpec = JSON.stringify({
        schema_version: '1.0',
        screens: [{ id: 'home', priority: 'P0', ref_id: 'home', root: { type: 'navigation_frame', order: 0, children: [] } }],
        tokens: {},
        assets: [],
      });
      fs.writeFileSync(uiSpecAbsPath(root, 'bank-card'), uiSpec, 'utf-8');
      // plan e6b3f8d2 t3：所有权证据 = **已声明屏**的正向 identity id 精确命中
      //（生产上 screenIdentity 覆盖 P0 ∪ golden 全部目标屏）——故设备实际所在的
      // all_banks 屏也须在声明集合内，否则按契约只能判 probe_failed。
      const identity = new Map([
        ['home', { all_of: [{ id: 'maison:demo:home:home_frame' }] }],
        ['all_banks', { all_of: [{ id: 'maison:demo:all_banks:all_banks_frame' }] }],
      ]);
      // 采集端：dump 全是他页（他屏正向 id 在场、目标锚缺失）→ 全部确定性 mismatched
      const wrongDump = {
        schema_version: 'hylyre-hypium-ui-dump-v1',
        tree: {
          attributes: { bounds: '[0,0][1260,2720]' },
          children: [
            { attributes: { id: 'maison:demo:all_banks:all_banks_frame', bounds: '[0,0][1260,2720]' } },
          ],
        },
      };
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        uiDoc: JSON.parse(uiSpec),
        currentBuildFingerprint: null,
        screenshotFn: args => {
          fs.mkdirSync(path.dirname(args.destAbs), { recursive: true });
          fs.writeFileSync(args.destAbs, Buffer.from('png'));
          return { ok: true };
        },
        layoutDumpFn: args => {
          fs.mkdirSync(path.dirname(args.destAbs), { recursive: true });
          fs.writeFileSync(args.destAbs, JSON.stringify(wrongDump), 'utf-8');
          return { ok: true };
        },
        screenIdentity: identity,
      });
      if (cap.fuseEligibility?.eligible !== true) {
        throw new Error(`全 mismatched 缺屏轮采集端须给资格，实得 ${JSON.stringify(cap.fuseEligibility)}`);
      }
      if (!(cap.fuseEligibility?.actionableMissingIds ?? []).includes('home')) {
        throw new Error(`缺屏 id 须进 actionableMissingIds：${JSON.stringify(cap.fuseEligibility)}`);
      }
      // 零成功采集 → 正式报告不存在（旧条目亦无）——消费端不得在此提前返回
      const shotsJson = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', 'visual-diff.json');
      if (fs.existsSync(shotsJson)) throw new Error('全 mismatch 轮不应产出正式报告');
      // check-testing 注入同一裁决对象（:2884 生产方式一致）
      const ctxOpts = {
        fidelityTarget: 'pixel_1to1' as const,
        visualFuseEligibility: cap.fuseEligibility,
      };
      const r1 = checkVisualDiff(baseCtx(root, ctxOpts));
      const hit1 = r1[0] as { status: string; details?: string; failure_kind?: string; structured?: VisualDiffStructuredPayload };
      const p1 = hit1.structured;
      if (!p1) throw new Error('missing-only 轮须产出结构化 payload（不再被空报告 WARN 拦截）');
      if (p1.fingerprintable !== true) {
        throw new Error(`合格缺屏轮 fingerprintable 必须为 true，实得 ${p1.fingerprintable}`);
      }
      if (!p1.defect_fingerprints.includes('missing_screen|home')) {
        throw new Error(`须含 missing_screen|home 指纹：${JSON.stringify(p1.defect_fingerprints)}`);
      }
      if (p1.actionable_residual !== true) {
        throw new Error('确定性缺屏轮 actionable_residual 必须为 true（修采集也是有事可修）');
      }
      if (p1.round?.disposition !== 'appended') {
        throw new Error(`缺屏轮应正常进账本：${JSON.stringify(p1.round)}`);
      }
      // 第二轮同签名（伪造上一轮同指纹、不同 screens_hash）→ fused（与合格轮对照同判据）
      const ledgerPath = visualRoundsLedgerPath(root, 'bank-card');
      const prior = evaluateVisualRound(ledgerPath, {
        loopId: p1.loop_id,
        attemptId: null,
        goalRunId: null,
        buildFingerprint: p1.build_fingerprint ?? '',
        screensHash: 'prev-round-screens',
        defectFingerprints: p1.defect_fingerprints,
        sourceFailHitIds: p1.source_fail_hit_ids,
        fingerprintable: true,
        awaitHumanOnly: false,
        actionableResidual: true,
      });
      appendVisualRound(ledgerPath, prior.row);
      const r2 = checkVisualDiff(baseCtx(root, ctxOpts));
      const hit2 = r2[0] as { details?: string; failure_kind?: string };
      if (hit2.failure_kind !== 'no_progress_fuse') {
        throw new Error(`确定性缺屏轮同指纹两轮必须熔断，实得 failure_kind=${hit2.failure_kind}；details=${(hit2.details ?? '').slice(0, 400)}`);
      }
      // 无该资格的空报告不得被放行（既有失败语义保持）：清掉资格 → WARN 提前返回
      const r3 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const hit3 = r3[0] as { status?: string; details?: string };
      if (hit3.status === 'FAIL' && /无法解析为可校验报告/.test(hit3.details ?? '')) {
        throw new Error('无资格时空报告仍应按既有语义处理');
      }
      if (hit3.status === 'WARN' && /报告尚未产出/.test(hit3.details ?? '')) {
        // 旧报告被剪除后 json 缺失——无资格时保持"报告缺失"警告语义（不误放行）
      } else if (!(hit3.status === 'WARN' || hit3.status === 'FAIL' || hit3.status === 'SKIP')) {
        throw new Error(`无资格时空报告不得被静默放行，实得 status=${hit3.status}`);
      }
    } finally {
      if (prevRunId === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = prevRunId;
      if (prevAttempt === undefined) delete process.env.MAISON_GOAL_ATTEMPT; else process.env.MAISON_GOAL_ATTEMPT = prevAttempt;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  run('t4 e2e: 混合轮（一屏成功一屏 mismatched）——成功屏照常消费，只缺 mismatched 屏（review P1）', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    delete process.env.MAISON_GOAL_RUN_ID;
    delete process.env.MAISON_GOAL_ATTEMPT;
    try {
      fs.writeFileSync(
        path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n',
      );
      const uiSpec = JSON.stringify({
        schema_version: '1.0',
        screens: [
          // plan c4e7a9b2 三轮返修：下方人工裁决缺陷挂在 close 上——锚点须已声明才有返修授权
          { id: 'home', priority: 'P0', ref_id: 'home', must_have_elements: ['close'], root: { type: 'navigation_frame', order: 0, children: [] } },
          { id: 'all_banks', priority: 'P0', ref_id: 'all_banks', root: { type: 'navigation_frame', order: 0, children: [] } },
        ],
        tokens: {},
        assets: [],
      });
      fs.writeFileSync(uiSpecAbsPath(root, 'bank-card'), uiSpec, 'utf-8');
      const identity = new Map([
        ['home', { all_of: [{ id: 'maison:demo:home:home_frame' }] }],
        ['all_banks', { all_of: [{ id: 'maison:demo:all_banks:all_banks_frame' }] }],
      ]);
      const wrongDump = (id: string) => ({
        schema_version: 'hylyre-hypium-ui-dump-v1',
        tree: {
          attributes: { bounds: '[0,0][1260,2720]' },
          children: [{ attributes: { id, bounds: '[0,0][1260,2720]' } }],
        },
      });
      const cap = captureVisualDiff({
        projectRoot: root,
        feature: 'bank-card',
        uiDoc: JSON.parse(uiSpec),
        currentBuildFingerprint: null,
        screenshotFn: args => {
          fs.mkdirSync(path.dirname(args.destAbs), { recursive: true });
          fs.writeFileSync(args.destAbs, Buffer.from('png'));
          return { ok: true };
        },
        layoutDumpFn: args => {
          fs.mkdirSync(path.dirname(args.destAbs), { recursive: true });
          const dump = args.screenId === 'home'
            ? wrongDump('maison:demo:home:home_frame')   // 目标锚命中 → matched
            : wrongDump('maison:demo:home:home_frame');  // 目标锚缺失 → mismatched（错页）
          fs.writeFileSync(args.destAbs, JSON.stringify(dump), 'utf-8');
          return { ok: true };
        },
        screenIdentity: identity,
      });
      if (cap.fuseEligibility?.eligible !== true) {
        throw new Error(`混合轮资格应 eligible（唯一缺屏 all_banks 确证 mismatched）：${JSON.stringify(cap.fuseEligibility)}`);
      }
      if (!(cap.fuseEligibility?.actionableMissingIds ?? []).includes('all_banks')) {
        throw new Error(`混合轮只把 mismatched 屏列入 actionable：${JSON.stringify(cap.fuseEligibility)}`);
      }
      // 成功屏（home）进入正式报告，且视作已有人工裁决（fail + must_fix）——必须被消费
      const shotsJson = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', 'visual-diff.json');
      if (!fs.existsSync(shotsJson)) throw new Error('混合轮应产出正式报告（含成功屏）');
      const report = JSON.parse(fs.readFileSync(shotsJson, 'utf-8')) as { screens: Array<Record<string, unknown>> };
      const home = report.screens.find(s => s.screen_id === 'home');
      if (!home) throw new Error(`成功屏 home 应写入报告：${JSON.stringify(report.screens)}`);
      home.verdict = 'fail';
      home.must_fix = ['修复 close 与卡面的重叠'];
      home.reverse_missing = [];
      home.defects = [{
        class: 'overlap', element: 'close', bbox: [0.1, 0.1, 0.2, 0.2],
        severity: 'major', note: 'x', must_fix_refs: [0],
      }];
      fs.writeFileSync(shotsJson, JSON.stringify(report), 'utf-8');

      const ctxOpts = {
        fidelityTarget: 'pixel_1to1' as const,
        visualFuseEligibility: cap.fuseEligibility,
      };
      const r1 = checkVisualDiff(baseCtx(root, ctxOpts));
      const hit1 = r1[0] as { status: string; details?: string; structured?: VisualDiffStructuredPayload };
      const d1 = hit1.details ?? '';
      // 成功屏被消费：screens=1（home 在场）、fail=1（verdict=fail 生效）——不是空骨架全 P0 未覆盖
      if (!/screens=1/.test(d1) || !/fail=1/.test(d1)) {
        throw new Error(`成功屏 verdict/defects 必须被消费（screens=1/fail=1）：${d1.slice(0, 400)}`);
      }
      const p1 = hit1.structured;
      if (!p1) throw new Error('混合轮应产出结构化 payload');
      if (!p1.defect_fingerprints.includes('missing_screen|all_banks')) {
        throw new Error(`缺屏指纹须含 mismatched 屏：${JSON.stringify(p1.defect_fingerprints)}`);
      }
      if (p1.defect_fingerprints.some(f => f === 'missing_screen|home')) {
        throw new Error(`成功屏 home 不得列入 missing_screen：${JSON.stringify(p1.defect_fingerprints)}`);
      }
      if (p1.actionable_residual !== true) {
        throw new Error('混合轮（有 mismatched 缺屏）actionable_residual 必须为 true');
      }
      // P0 未覆盖只报 all_banks，不报 home（成功屏已覆盖）
      if (!/P0 屏\/overlay 未覆盖或被 skipped\/pending：all_banks/.test(d1)) {
        throw new Error(`P0 未覆盖应只点名 mismatched 屏：${d1.slice(0, 400)}`);
      }
      if (/未覆盖或被 skipped\/pending：home/.test(d1)) {
        throw new Error(`成功屏 home 不得被判为未覆盖：${d1.slice(0, 400)}`);
      }
      // 混合轮同指纹两轮（缺屏指纹相同）→ 也应熔断（内容态缺屏可行动）
      const ledgerPath = visualRoundsLedgerPath(root, 'bank-card');
      const prior = evaluateVisualRound(ledgerPath, {
        loopId: p1.loop_id,
        attemptId: null,
        goalRunId: null,
        buildFingerprint: p1.build_fingerprint ?? '',
        screensHash: 'prev-round-screens',
        defectFingerprints: p1.defect_fingerprints,
        sourceFailHitIds: p1.source_fail_hit_ids,
        fingerprintable: true,
        awaitHumanOnly: false,
        actionableResidual: true,
      });
      appendVisualRound(ledgerPath, prior.row);
      const r2 = checkVisualDiff(baseCtx(root, ctxOpts));
      const hit2 = r2[0] as { failure_kind?: string };
      if (hit2.failure_kind !== 'no_progress_fuse') {
        throw new Error(`混合轮同指纹两轮应熔断（内容态缺屏）：${hit2.failure_kind}`);
      }
    } finally {
      if (prevRunId === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = prevRunId;
      if (prevAttempt === undefined) delete process.env.MAISON_GOAL_ATTEMPT; else process.env.MAISON_GOAL_ATTEMPT = prevAttempt;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('t4 e2e: 损坏 JSON 即使有资格也不放行（review P1）', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const prevRunId = process.env.MAISON_GOAL_RUN_ID;
    const prevAttempt = process.env.MAISON_GOAL_ATTEMPT;
    delete process.env.MAISON_GOAL_RUN_ID;
    delete process.env.MAISON_GOAL_ATTEMPT;
    try {
      fs.writeFileSync(
        path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'),
        '```yaml\nui_change: new_or_changed\n```\n',
      );
      const dir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'visual-diff.md'), '# diff');
      fs.writeFileSync(path.join(dir, 'visual-diff.json'), '{not json', 'utf-8');
      const r = checkVisualDiff(baseCtx(root, {
        fidelityTarget: 'pixel_1to1' as const,
        visualFuseEligibility: {
          eligible: true,
          actionableMissingIds: ['home'],
          reason: '确定性缺屏轮（资格在场）',
        },
      }));
      const hit = r[0] as { status?: string; details?: string };
      if (hit.status !== 'FAIL' || !/解析失败/.test(hit.details ?? '')) {
        throw new Error(`损坏 JSON 不得因资格在场被放行，实得 status=${hit.status} details=${(hit.details ?? '').slice(0, 300)}`);
      }
    } finally {
      if (prevRunId === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = prevRunId;
      if (prevAttempt === undefined) delete process.env.MAISON_GOAL_ATTEMPT; else process.env.MAISON_GOAL_ATTEMPT = prevAttempt;
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
  // -------------------------------------------------------------------------
  // plan b3d7e5a1 T5：参考图 / 设备视口尺寸兼容性前置门（visual-reference-viewport-precheck）
  // -------------------------------------------------------------------------
  // 宿主实证：expanded（高 4350）/ all_banks（高 8312）整页参考图对 2120 高视口——旧链只在 OCR
  // 乱序时降级 uncertain，像素口径静默变结构口径。现在：内容比对之前判尺寸；pixel_1to1 下
  // 独立 FAIL 且该屏不进入任何 pixel/OCR 内容比对；兼容时零结果（check 集合逐字不变）。
  /**
   * B08 D3（plan 9b2d5e7c）：`refW` 缺省 1320（与视口同宽 → 可顶部一屏推导）；不兼容用例须显式给
   * 不同宽度（1080）。`real` = 用 jimp 写真 PNG（派生裁切需要可解码的像素），否则只写 PNG 头。
   * `mustHave` = 声明三类 must_have（t1 顶部 bbox / t2 下方 bbox / t3 无 bbox）供范围划分用例。
   */
  const seedViewportProject = (
    refH: number,
    opts: { shotH?: number; refW?: number; real?: boolean; mustHave?: boolean; anchors?: boolean } = {},
  ) => {
    const root = mkProject();
    const feature = 'bank-card';
    const specDir = path.join(root, 'doc', 'features', feature, 'spec');
    const refDir = path.join(specDir, 'assets');
    const dtDir = path.join(root, 'doc', 'features', feature, 'device-testing');
    const shotDir = path.join(dtDir, 'device-screenshots');
    fs.mkdirSync(refDir, { recursive: true });
    fs.mkdirSync(shotDir, { recursive: true });
    const refRel = `doc/features/${feature}/spec/assets/ref-home.png`;
    const refW = opts.refW ?? 1320;
    if (opts.real) writeMinimalColorPng(path.join(root, refRel), refW, refH, 0xffffffff);
    else writeHeaderOnlyPng(path.join(root, refRel), refW, refH);
    fs.writeFileSync(path.join(specDir, 'spec.md'), [
      '```yaml', 'ui_change: new_or_changed', 'visual_handoff:',
      '  kind: authoritative_refs', '  authoritative_refs:',
      '    - id: home', `      path: ${refRel}`, '```', '',
    ].join('\n'));
    fs.writeFileSync(path.join(specDir, 'ui-spec.yaml'), [
      'schema_version: "1.0"', 'verified: unverified', 'screens:',
      '  - id: home', '    priority: P0', '    ref_id: home',
      ...(opts.mustHave ? ['    must_have_elements: [t1, t2, t3]'] : []),
      '    root:', '      type: navigation_frame', '      order: 0', '      children:',
      '        - id: t1', '          type: content_display', '          order: 0', '          text: 添加卡片',
      ...(opts.mustHave ? ['          bbox: [0.1, 0.05, 0.4, 0.04]'] : []),
      '        - id: t2', '          type: content_display', '          order: 1', '          text: 中信银行',
      ...(opts.mustHave ? ['          bbox: [0.1, 0.7, 0.4, 0.04]'] : []),
      ...(opts.mustHave ? ['        - id: t3', '          type: content_display', '          order: 2', '          text: 更多'] : []),
      // B08 R1 返修（codex #1）夹具：三个顶部文本（含 t1）+ 三个范围外/未确定文本，锚点缺失门须只按顶部集合判
      ...(opts.anchors ? [
        '        - id: t4', '          type: content_display', '          order: 3', '          text: 卡片余额', '          bbox: [0.1, 0.12, 0.4, 0.04]',
        '        - id: t5', '          type: content_display', '          order: 4', '          text: 最近交易', '          bbox: [0.1, 0.2, 0.4, 0.04]',
        '        - id: t6', '          type: content_display', '          order: 5', '          text: 查看全部', '          bbox: [0.1, 0.85, 0.4, 0.04]',
      ] : []),
      'tokens: {}', 'assets: []',
    ].join('\n'));
    fs.writeFileSync(path.join(dtDir, 'visual-diff.md'), '# diff');
    const shotRel = `doc/features/${feature}/device-testing/device-screenshots/shot-home.png`;
    writeHeaderOnlyPng(path.join(root, shotRel), 1320, opts.shotH ?? 2120);
    const shotHash = hashScreenshotFile(path.join(root, shotRel));
    fs.writeFileSync(path.join(shotDir, 'visual-diff.json'), JSON.stringify({
      schema_version: '1.2',
      screens: [{
        screen_id: 'home', ref_id: 'home', verdict: 'warn',
        screenshot_path: shotRel, screenshot_hash: shotHash, evaluated_screenshot_hash: shotHash,
        must_fix: ['对照修正'], reverse_missing: [], defects: [],
      }],
    }, null, 2));
    return { root, shotRel };
  };
  const ocrSpy = () => {
    const seen: string[] = [];
    const fn = (imgPath: string): OcrResult => {
      seen.push(String(imgPath).replace(/\\/g, '/'));
      // 两侧都给出可匹配的两行文本（文本块门至少需要两个锚点才会进入比对）
      return { ok: true, width: 1320, height: 2120, words: [
        { text: '添加卡片', conf: 90, bbox: [0.1, 0.1, 0.4, 0.04] },
        { text: '中信银行', conf: 90, bbox: [0.1, 0.3, 0.4, 0.04] },
      ] } as unknown as OcrResult;
    };
    return { seen, fn };
  };

  // B08 D3（plan 9b2d5e7c）V6：宽度不同（1080 vs 1320）才是"不兼容"——同宽更高的参考图改走顶部一屏推导（见下方 V5）。
  run('b3d7e5a1 T5 / B08-V6：宽度不同的整页参考图（1080×4350 / 1080×8312）对 1320×2120 视口在 pixel_1to1 下独立 FAIL，且该屏不进入内容比对', () => {
    for (const refH of [4350, 8312]) {
      const { root, shotRel } = seedViewportProject(refH, { refW: 1080 });
      const spy = ocrSpy();
      __testing_setVisualDiffOcrFn(spy.fn);
      try {
        const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
        const gate = r.find((x: { id: string }) => x.id === 'visual_reference_viewport') as
          { status: string; severity: string; details?: string; suggestion?: string } | undefined;
        if (!gate) throw new Error(`refH=${refH}：缺 visual_reference_viewport 结果：${JSON.stringify(r.map((x: { id: string; status: string }) => `${x.id}:${x.status}`))}`);
        if (gate.status !== 'FAIL' || gate.severity !== 'BLOCKER') throw new Error(`refH=${refH}：须 BLOCKER FAIL，实得 ${gate.severity}/${gate.status}`);
        if (!new RegExp(`home[^\\n]*1080×${refH}[^\\n]*1320×2120`).test(gate.details ?? '')) throw new Error(`须点名屏与两侧尺寸：${gate.details}`);
        if (!/ref_id/.test(gate.suggestion ?? '') || /reference_region|crop resolver/.test(gate.suggestion ?? '')) throw new Error(`修复指引须指向换图更新 ref_id，且不得引入 crop 体系：${gate.suggestion}`);
        const vd = r.find((x: { id: string }) => x.id === 'visual_diff') as { details?: string } | undefined;
        if (!/\[reference_viewport\][^\n]*home/.test(vd?.details ?? '')) throw new Error(`visual_diff details 须点名被剔除屏：${vd?.details}`);
        if (spy.seen.some(pth => pth.endsWith(shotRel) || pth.endsWith('ref-home.png'))) {
          throw new Error(`不兼容屏不得进入 OCR 内容比对，实际 OCR 调用：${spy.seen.join(', ')}`);
        }
      } finally {
        __testing_setVisualDiffOcrFn(null);
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  run('b3d7e5a1 T5：参考图与视口同为 1320×2120 → 零 visual_reference_viewport 结果、无剔除注记、内容比对照常', () => {
    const { root, shotRel } = seedViewportProject(2120);
    const spy = ocrSpy();
    __testing_setVisualDiffOcrFn(spy.fn);
    try {
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      if (r.some((x: { id: string }) => x.id === 'visual_reference_viewport')) throw new Error('兼容时不得产生任何 visual_reference_viewport 结果（含 PASS）');
      const vd = r.find((x: { id: string }) => x.id === 'visual_diff') as { details?: string } | undefined;
      if (/reference_viewport/.test(vd?.details ?? '')) throw new Error(`兼容时 visual_diff details 不得出现剔除注记：${vd?.details}`);
      // 兼容屏进入内容比对的证据：OCR 被请求过该屏的参考图或截图（ref OCR 失败时 ocr-gates 不再读截图，故二者取一）
      if (!spy.seen.some(pth => pth.endsWith(shotRel) || pth.endsWith('ref-home.png'))) throw new Error(`兼容屏须照常进入 OCR 内容比对，实际：${spy.seen.join(', ')}`);
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('b3d7e5a1 T5（codex P1）/ B08-V5/V6：capture 像素度量与 delegated provider target 不吃宽度不同的整页参考图；兼容图照常；同宽更高图按顶部一屏派生图产度量并进 provider', () => {
    if (!isJimpAvailable()) return; // score_floor/edge 需要 jimp；无 jimp 环境跳过
    for (const [refW, refH, expectMetrics] of [[108, 4350, false], [132, 2120, true], [132, 4350, true]] as Array<[number, number, boolean]>) {
      const root = mkProject();
      try {
        const specDir = path.join(root, 'doc', 'features', 'bank-card', 'spec');
        const refDir = path.join(specDir, 'assets');
        fs.mkdirSync(refDir, { recursive: true });
        const refRel = 'doc/features/bank-card/spec/assets/ref-home.png';
        writeMinimalColorPng(path.join(root, refRel), refW, Math.round(refH / 10), 0xffffffff);
        fs.writeFileSync(path.join(specDir, 'spec.md'), [
          '```yaml', 'ui_change: new_or_changed', 'visual_handoff:',
          '  kind: authoritative_refs', '  authoritative_refs:', '    - id: home', `      path: ${refRel}`, '```', '',
        ].join('\n'));
        fs.writeFileSync(path.join(specDir, 'ui-spec.yaml'), [
          'schema_version: "1.0"', 'verified: human_confirmed', 'screens:',
          '  - id: home', '    priority: P0', '    ref_id: home', '    root: { type: navigation_frame, order: 0 }',
          'tokens: {}', 'assets: []',
        ].join('\n'));
        const specMd = fs.readFileSync(path.join(specDir, 'spec.md'), 'utf-8');
        const cap = captureVisualDiff({
          projectRoot: root,
          feature: 'bank-card',
          specMd,
          ctx: baseCtx(root),
          computeScoreFloor: true,
          screenshotFn: ({ destAbs }) => {
            writeMinimalColorPng(destAbs, 132, 212, 0xffffffff);
            return { ok: true };
          },
        });
        if (!cap.ok || cap.screensWritten !== 1) throw new Error(JSON.stringify(cap));
        const raw = JSON.parse(fs.readFileSync(cap.jsonPath, 'utf-8')) as { screens: Array<Record<string, unknown>> };
        const row = raw.screens[0]!;
        const hasMetrics = typeof row.score_floor === 'number' || typeof row.edge_tile_divergence === 'number';
        if (hasMetrics !== expectMetrics) {
          throw new Error(`ref=${refW}×${refH}：像素度量 ${expectMetrics ? '应' : '不应'}产出，实得 ${JSON.stringify({ score_floor: row.score_floor, edge: row.edge_tile_divergence })}`);
        }
        const targets = collectReviewTargets(
          { projectRoot: root, feature: 'bank-card', specVisualSources: { external_roots: [], allow_absolute_paths: false, allow_network_paths: false } } as unknown as CheckContext,
          raw.screens as unknown as Parameters<typeof collectReviewTargets>[1],
        );
        const target = targets.find(t => t.screen_id === 'home');
        if (Boolean(target) !== expectMetrics) throw new Error(`ref=${refW}×${refH}：provider target ${expectMetrics ? '应' : '不应'}包含 home，实得 ${JSON.stringify(targets)}`);
        // B08 D3：同宽更高 → provider 拿到的是顶部一屏派生图（refAbs 指向 _derived-ref/home.top<shotH>.png）
        const topSlice = refW === 132 && refH === 4350;
        if (target && topSlice !== /_derived-ref[\\/]home\.top212\.png$/.test(target.refAbs)) {
          throw new Error(`ref=${refW}×${refH}：provider refAbs ${topSlice ? '应' : '不应'}为派生图，实得 ${target.refAbs}`);
        }
        if (target && topSlice && !target.topSlice) throw new Error('top_slice 屏的 provider target 须带 topSlice 说明');
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  run('b3d7e5a1 T5（codex P1）/ B08-V6：同 build 同 hash 的宽度不同长图旧 PASS 不得跳采/保留——本轮重建为 pending 且旧 score/edge/attest 不可消费；兼容图仍按既有跳采', () => {
    for (const [refH, expectStaleDrop] of [[4350, true], [2120, false]] as Array<[number, boolean]>) {
      const { root, shotRel } = seedViewportProject(refH, { refW: expectStaleDrop ? 1080 : 1320 });
      try {
        const shotAbs = path.join(root, shotRel);
        const shotBytes = fs.readFileSync(shotAbs);
        const shotHash = hashScreenshotFile(shotAbs)!;
        const jsonPath = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', 'visual-diff.json');
        fs.writeFileSync(jsonPath, JSON.stringify({
          schema_version: '1.1',
          screens: [{
            screen_id: 'home', ref_id: 'home', verdict: 'pass',
            screenshot_path: shotRel, screenshot_hash: shotHash, evaluated_screenshot_hash: shotHash,
            evaluated_build_fingerprint: 'fp-same', score_floor: 0.99, edge_tile_divergence: 0.01,
            must_fix: [], reverse_missing: [], defects: [],
            region_attest: [{ region: 'header', method: 'vl_screening', by: 'visual_provider:claude', note: 'old' }],
          }],
        }, null, 2));
        const specMd = fs.readFileSync(path.join(root, 'doc', 'features', 'bank-card', 'spec', 'spec.md'), 'utf-8');
        const cap = captureVisualDiff({
          projectRoot: root,
          feature: 'bank-card',
          specMd,
          ctx: baseCtx(root, { fidelityTarget: 'pixel_1to1' }),
          currentBuildFingerprint: 'fp-same',
          screenshotFn: ({ destAbs }) => {
            fs.writeFileSync(destAbs, shotBytes);
            return { ok: true };
          },
        });
        const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as { screens: Array<Record<string, unknown>> };
        const row = raw.screens.find(x => x.screen_id === 'home')!;
        if (expectStaleDrop) {
          if (!cap.ok || (cap.screensPreservedBuildValid ?? 0) !== 0) throw new Error(`长图屏不得跳采：${JSON.stringify(cap)}`);
          if (row.verdict !== 'pending') throw new Error(`长图屏须重建为 pending，实得 ${String(row.verdict)}`);
          for (const k of ['score_floor', 'edge_tile_divergence', 'region_attest'] as const) {
            if (row[k] !== undefined) throw new Error(`旧 ${k} 不得跨轮存活：${JSON.stringify(row[k])}`);
          }
          const gate = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' })).find((x: { id: string }) => x.id === 'visual_reference_viewport') as { status: string } | undefined;
          if (!gate || gate.status !== 'FAIL') throw new Error('仍须给出清晰的 viewport 不兼容 FAIL');
        } else {
          if (!cap.ok || (cap.screensPreservedBuildValid ?? 0) !== 1) throw new Error(`兼容图同 build 同 hash 应照旧跳采：${JSON.stringify(cap)}`);
          if (row.verdict !== 'pass' || row.score_floor !== 0.99) throw new Error(`兼容图既有判定须原样保留：${JSON.stringify(row)}`);
        }
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  });

  run('b3d7e5a1 T5 / B08-V6：低档位（非 pixel_1to1）宽度不同的整页参考图按既有 ratchet → WARN，不静默升级为像素 PASS', () => {
    const { root } = seedViewportProject(4350, { refW: 1080 });
    const spy = ocrSpy();
    __testing_setVisualDiffOcrFn(spy.fn);
    try {
      const r = checkVisualDiff(baseCtx(root));
      const gate = r.find((x: { id: string }) => x.id === 'visual_reference_viewport') as { status: string; severity: string } | undefined;
      if (!gate) throw new Error('低档位也须产出 visual_reference_viewport（WARN），不得静默');
      if (gate.status !== 'WARN' || gate.severity !== 'MAJOR') throw new Error(`低档位须 MAJOR WARN，实得 ${gate.severity}/${gate.status}`);
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // -------------------------------------------------------------------------
  // B08 D3（plan 9b2d5e7c）：长图参考的顶部一屏推导——V5 / V7 / V8 / V9（V6 见上方改造过的 b3d7e5a1 用例）
  // -------------------------------------------------------------------------
  const CTX_FOR_PROVIDER = (root: string): CheckContext =>
    ({ projectRoot: root, feature: 'bank-card', specVisualSources: { external_roots: [], allow_absolute_paths: false, allow_network_paths: false } } as unknown as CheckContext);

  run('B08-V5 顶部一屏推导：ref 1320×4350 / shot 1320×2120 → mode=top_slice、派生文件高 2120；检查：该屏进比对域（OCR 吃派生图）、前置门无 FAIL 行、notes 含"按顶部一屏比对；其余部分未验证"', () => {
    if (!isJimpAvailable()) return;
    const { root, shotRel } = seedViewportProject(4350, { real: true });
    const spy = ocrSpy();
    __testing_setVisualDiffOcrFn(spy.fn);
    try {
      const refAbs = path.join(root, 'doc', 'features', 'bank-card', 'spec', 'assets', 'ref-home.png');
      const cmp = resolveCompareReference({ refAbs, shotDims: readImageDimensions(path.join(root, shotRel)), projectRoot: root, feature: 'bank-card', refId: 'home' });
      if (cmp.mode !== 'top_slice' || !cmp.path) throw new Error(`须 top_slice：${JSON.stringify(cmp)}`);
      if (!/_derived-ref[\\/]home\.top2120\.png$/.test(cmp.path)) throw new Error(`派生路径须为 _derived-ref/home.top2120.png：${cmp.path}`);
      const dd = readImageDimensions(cmp.path);
      if (dd?.w !== 1320 || dd?.h !== 2120) throw new Error(`派生文件须 1320×2120，实得 ${JSON.stringify(dd)}`);
      if (Math.abs((cmp.ratio ?? 0) - 2120 / 4350) > 1e-9) throw new Error(`ratio 须 = shot.h/ref.h：${cmp.ratio}`);
      if (classifyCompareReference({ w: 1320, h: 4350 }, { w: 1320, h: 2120 }) !== 'top_slice') throw new Error('classify 同宽更高须 top_slice');
      if (classifyCompareReference({ w: 1320, h: 2120 }, { w: 1320, h: 2120 }) !== 'direct') throw new Error('classify 同尺寸须 direct');

      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const gate = r.find((x: { id: string }) => x.id === 'visual_reference_viewport') as { status: string; severity: string; details?: string } | undefined;
      if (!gate) throw new Error('top_slice 屏须出 visual_reference_viewport WARN 行（显式未验证）');
      if (gate.status !== 'WARN' || gate.severity !== 'MINOR') throw new Error(`top_slice 屏须 MINOR WARN 而非 FAIL，实得 ${gate.severity}/${gate.status}`);
      if (!/home[^\n]*1320×4350[^\n]*1320×2120[^\n]*顶部一屏/.test(gate.details ?? '')) throw new Error(`WARN 行须点名屏、尺寸与顶部一屏：${gate.details}`);
      const vd = r.find((x: { id: string }) => x.id === 'visual_diff') as { details?: string } | undefined;
      if (!/\[reference_top_slice\][^\n]*按顶部一屏比对；其余部分未验证/.test(vd?.details ?? '')) throw new Error(`visual_diff details 须注明顶部一屏比对与未验证：${vd?.details}`);
      if (/\[reference_viewport\]/.test(vd?.details ?? '')) throw new Error(`top_slice 屏不得被记为剔除：${vd?.details}`);
      if (!spy.seen.some(pth => /_derived-ref\/home\.top2120\.png$/.test(pth))) throw new Error(`内容比对须吃派生图，实际 OCR 调用：${spy.seen.join(', ')}`);
      if (spy.seen.some(pth => pth.endsWith('ref-home.png'))) throw new Error(`内容比对不得再读原图：${spy.seen.join(', ')}`);
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('B08-V7 连续两轮不回 pending：同 build 同截图 hash 的 top_slice 屏第二轮保留条目（不剔除、不重采）、verdict 不清回 pending、score/edge 有值；补齐既有验收前提（attest / critic 回执 / reverse_missing）后两轮最终 visual_diff 均非 FAIL', () => {
    if (!isJimpAvailable()) return;
    const root = mkProject();
    const spy = ocrSpy();
    __testing_setVisualDiffOcrFn(spy.fn);
    try {
      const specDir = path.join(root, 'doc', 'features', 'bank-card', 'spec');
      const refDir = path.join(specDir, 'assets');
      fs.mkdirSync(refDir, { recursive: true });
      const refRel = 'doc/features/bank-card/spec/assets/ref-home.png';
      writeMinimalColorPng(path.join(root, refRel), 132, 435, 0xffffffff);
      fs.writeFileSync(path.join(specDir, 'spec.md'), [
        '```yaml', 'ui_change: new_or_changed', 'visual_handoff:',
        '  kind: authoritative_refs', '  authoritative_refs:', '    - id: home', `      path: ${refRel}`, '```', '',
      ].join('\n'));
      // 声明一个无文本元素 home_root：既作 region_attest 的举证区域，也是 T8 / runtime_mount_conformance 的 locator-required 元素（dump 里同 id 挂载）
      fs.writeFileSync(path.join(specDir, 'ui-spec.yaml'), [
        'schema_version: "1.0"', 'verified: human_confirmed', 'screens:',
        '  - id: home', '    priority: P0', '    ref_id: home',
        '    root: { type: navigation_frame, order: 0, children: [{ id: home_root, type: content_display, order: 0 }] }',
        'tokens: {}', 'assets: []',
      ].join('\n'));
      const dtDir = path.join(root, 'doc', 'features', 'bank-card', 'device-testing');
      fs.mkdirSync(path.join(dtDir, 'reports'), { recursive: true });
      fs.writeFileSync(path.join(dtDir, 'visual-diff.md'), '# diff');
      const dumpJson = JSON.stringify({
        schema_version: 'hylyre-hypium-ui-dump-v1',
        tree: {
          attributes: { bounds: '[0,0][132,212]', type: 'Screen', text: '', id: '', key: '', clickable: 'false' },
          children: [{
            attributes: { bounds: '[0,0][132,212]', type: 'root', text: '', id: '', key: '', clickable: 'false' },
            children: [{ attributes: { bounds: '[10,20][120,60]', type: 'Text', text: '', id: 'home_root', key: '', clickable: 'false' }, children: [] }],
          }],
        },
      });
      const specMd = fs.readFileSync(path.join(specDir, 'spec.md'), 'utf-8');
      const shotBytesOf = (): Buffer => {
        const tmp = path.join(root, 'shot-src.png');
        writeMinimalColorPng(tmp, 132, 212, 0xffffffff);
        return fs.readFileSync(tmp);
      };
      const shotBytes = shotBytesOf();
      const capture = () => captureVisualDiff({
        projectRoot: root, feature: 'bank-card', specMd, ctx: baseCtx(root, { fidelityTarget: 'pixel_1to1' }),
        computeScoreFloor: true, currentBuildFingerprint: 'fp-same',
        screenshotFn: ({ destAbs }) => { fs.writeFileSync(destAbs, shotBytes); return { ok: true }; },
        // pixel_1to1 P0 屏的既有前提：布局树 dump 随截图同采（缺 dump 走 visual_diff_layout_dump_missing WARN，与 top_slice 无关）
        layoutDumpFn: ({ destAbs }) => { fs.writeFileSync(destAbs, dumpJson, 'utf-8'); return { ok: true }; },
      });
      // 最终结果只认 id 恰为 visual_diff 的那一条（finalizeVisualDiffHits：零命中 → PASS；低阶命中会把 id 改成命中 id，此处一律视为缺结果并列出全部 id）
      const finalVisualDiff = (label: string): { status: string; details?: string } => {
        const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
        const gate = r.find((x: { id: string }) => x.id === 'visual_reference_viewport') as { status: string } | undefined;
        if (gate && gate.status === 'FAIL') throw new Error(`${label}：top_slice 屏在检查侧不得 FAIL 前置门`);
        const vd = r.find((x: { id: string }) => x.id === 'visual_diff') as { status: string; details?: string } | undefined;
        if (!vd) throw new Error(`${label}：缺 visual_diff 结果：${JSON.stringify(r.map((x: { id: string; status: string; details?: string }) => `${x.id}:${x.status}:${(x.details ?? '').slice(0, 200)}`))}`);
        if (/\[reference_viewport\]|pending=[1-9]/.test(vd.details ?? '')) throw new Error(`${label}：top_slice 屏不得被剔除或回 pending：${vd.details}`);
        return vd;
      };
      const first = capture();
      if (!first.ok || first.screensWritten !== 1) throw new Error(`第一轮采集须成功：${JSON.stringify(first)}`);
      const jsonPath = first.jsonPath;
      const doc1 = JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as { screens: Array<Record<string, unknown>> };
      const row1 = doc1.screens.find(s => s.screen_id === 'home')!;
      if (typeof row1.score_floor !== 'number') throw new Error(`第一轮 top_slice 屏须产 score_floor：${JSON.stringify(row1)}`);
      // 模拟评估落定（按既有 pixel_1to1 验收前提）：pass + 被评 hash + reverse_missing 枚举 + 机器 region_attest + critic 回执覆盖被评截图
      row1.verdict = 'pass';
      row1.evaluated_screenshot_hash = row1.screenshot_hash;
      row1.must_fix = []; row1.defects = []; row1.reverse_missing = [];
      row1.region_attest = [{ region: 'home_root', verdict: 'no_diff', method: 'vl_screening', by: 'visual_provider:test' }];
      fs.writeFileSync(jsonPath, JSON.stringify(doc1, null, 2));
      fs.writeFileSync(path.join(dtDir, 'reports', 'critic-receipt.json'), JSON.stringify({
        schema_version: '1.0', critic_run_id: 'test-run', adapter: 'test', prompt_hash: 'deadbeef',
        input_provenance: 'unverified', image_inputs: [{ path: row1.screenshot_path as string }],
      }));
      const vd1 = finalVisualDiff('第一轮');
      if (vd1.status !== 'PASS') throw new Error(`第一轮补齐前提后 visual_diff 须 PASS，实得 ${vd1.status}：${vd1.details}`);
      const second = capture();
      if (!second.ok || (second.screensPreservedBuildValid ?? 0) !== 1) throw new Error(`第二轮 top_slice 屏须按同 build 同 hash 跳采：${JSON.stringify(second)}`);
      const row2 = (JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as { screens: Array<Record<string, unknown>> }).screens.find(s => s.screen_id === 'home')!;
      if (row2.verdict !== 'pass') throw new Error(`第二轮 verdict 不得清回 pending，实得 ${String(row2.verdict)}`);
      if (typeof row2.score_floor !== 'number' || typeof row2.edge_tile_divergence !== 'number') throw new Error(`第二轮 score/edge 须仍有值：${JSON.stringify(row2)}`);
      if (!Array.isArray(row2.region_attest) || row2.region_attest.length !== 1) throw new Error(`第二轮 region_attest 须跨轮存活：${JSON.stringify(row2)}`);
      const vd2 = finalVisualDiff('第二轮');
      if (vd2.status !== 'PASS') throw new Error(`第二轮 visual_diff 须仍 PASS（跳采不得清掉前提），实得 ${vd2.status}：${vd2.details}`);
      if (!fs.existsSync(path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', '_derived-ref', 'home.top212.png'))) {
        throw new Error('派生图须落在 _derived-ref/home.top212.png');
      }
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('B08-V8 范围划分、两处覆盖门与债务（正反两向）：inScope=[t1]/outOfScope=[t2]/undetermined=[t3]；provider 覆盖与 visual_diff_region_attest 只要求 t1；WARN 含"范围外 1 / 未确定 1"；visual-debt 不入账（WARN 只披露，plan a3f7c1d9 D3(b)）、历史条目 closed；capture_completeness_external 分母不动；反向：t1 缺失照常报缺', () => {
    if (!isJimpAvailable()) return;
    const { root, shotRel } = seedViewportProject(4350, { real: true, mustHave: true });
    const spy = ocrSpy();
    __testing_setVisualDiffOcrFn(spy.fn);
    try {
      const uiDoc = loadUiSpecFile(uiSpecAbsPath(root, 'bank-card'))!;
      const ratio = 2120 / 4350;
      const split = splitMustHaveByTopSlice(uiDoc.screens![0], ratio);
      if (JSON.stringify(split) !== JSON.stringify({ inScope: ['t1'], outOfScope: ['t2'], undetermined: ['t3'] })) {
        throw new Error(`范围划分只信声明 bbox：${JSON.stringify(split)}`);
      }
      const shotAbs = path.join(root, shotRel);
      const shotHash = hashScreenshotFile(shotAbs)!;
      const jsonPath = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', 'visual-diff.json');
      const writeScreen = (attest: string[]): void => {
        fs.writeFileSync(jsonPath, JSON.stringify({
          schema_version: '1.1',
          screens: [{
            screen_id: 'home', ref_id: 'home', verdict: 'pass',
            screenshot_path: shotRel, screenshot_hash: shotHash, evaluated_screenshot_hash: shotHash,
            must_fix: [], reverse_missing: [], defects: [],
            region_attest: attest.map(region => ({ region, verdict: 'no_diff', method: 'vl_screening', by: 'visual_provider:test' })),
          }],
        }, null, 2));
      };
      // 正向：只举证 t1
      writeScreen(['t1']);
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const vd = r.find((x: { id: string }) => x.id === 'visual_diff') as { details?: string } | undefined;
      if (/region_attest 未覆盖屏级 must_have_elements/.test(vd?.details ?? '')) throw new Error(`范围外/未确定元素不得算 missing：${vd?.details}`);
      const gate = r.find((x: { id: string }) => x.id === 'visual_reference_viewport') as { status: string; severity: string; details?: string } | undefined;
      if (!gate || gate.status !== 'WARN' || gate.severity !== 'MINOR') throw new Error(`须 MINOR WARN：${JSON.stringify(gate)}`);
      if (!/范围外 1 个（t2） \/ 未确定 1 个（t3）/.test(gate.details ?? '')) throw new Error(`WARN 行须列出范围外 / 未确定：${gate.details}`);
      // plan a3f7c1d9 D3(b)：viewport WARN 只披露不入账（B08 原"开账 + 特殊清偿"撤销）；宿主已有的 open 条目按通用规则 closed
      const checkLikes = r.map(x => ({ id: x.id, status: x.status, severity: x.severity, details: x.details ?? '', structured: x.structured }));
      const debt = deriveVisualDebt('bank-card', checkLikes, null);
      if (debt.entries.some(e => e.source_check_id === 'visual_reference_viewport')) throw new Error(`viewport WARN 不得入账：${JSON.stringify(debt.entries)}`);
      const settled = deriveVisualDebt('bank-card', checkLikes, {
        schema_version: '1.0', feature: 'bank-card',
        entries: [{ id: 'debt:visual_reference_viewport', source_check_id: 'visual_reference_viewport', severity: 'MINOR', summary: '参考图顶部一屏外未验证', status: 'open', resolution_class: 'needs_fix' }],
      });
      if (settled.entries.find(e => e.id === 'debt:visual_reference_viewport')?.status !== 'closed') throw new Error(`历史 viewport 条目须按 WARN 关账：${JSON.stringify(settled.entries)}`);
      // provider 覆盖门：target 只要求 t1；prompt 明示勿判 t2/t3 缺失；只举证 t1 的载荷合法
      const screens = (JSON.parse(fs.readFileSync(jsonPath, 'utf-8')) as { screens: unknown[] }).screens as Parameters<typeof collectReviewTargets>[1];
      const targets = collectReviewTargets(CTX_FOR_PROVIDER(root), screens);
      const target = targets.find(t => t.screen_id === 'home');
      if (!target || JSON.stringify(target.mustHaveElements) !== JSON.stringify(['t1'])) throw new Error(`provider 覆盖只要求范围内子集：${JSON.stringify(target)}`);
      if (JSON.stringify(target.topSlice?.unverifiedElements) !== JSON.stringify(['t2', 't3'])) throw new Error(`provider 须拿到未验证清单：${JSON.stringify(target.topSlice)}`);
      const prompt = buildVisualProviderReviewPrompt(targets, { requireRegionAttest: true });
      if (!/reference_image is the TOP viewport-height slice/.test(prompt) || !/do_not_judge_missing: t2, t3/.test(prompt)) throw new Error(`prompt 须明示顶部一屏与勿判缺失：${prompt}`);
      const payload = (attest: string[]): string => JSON.stringify({
        schema_version: '1.0', image_hashes: [target.refHash, target.shotHash],
        screens: [{ screen_id: 'home', reference_image_hash: target.refHash, evaluated_screenshot_hash: target.shotHash, must_fix: [], defects: [],
          region_attest: attest.map(region => ({ region, verdict: 'no_diff', method: 'vl_screening' })) }],
      });
      const okOnlyT1 = validateVisualProviderReviewPayload(payload(['t1']), { targets, requireRegionAttest: true });
      if (!okOnlyT1.ok) throw new Error(`只举证范围内 t1 须合法：${(okOnlyT1 as { reason: string }).reason}`);
      // 反向：t1（顶部元素）缺失——不得被划到范围外；两处覆盖门都照常报缺 t1
      const badNoT1 = validateVisualProviderReviewPayload(payload(['t2']), { targets, requireRegionAttest: true });
      if (badNoT1.ok || !/缺 t1/.test((badNoT1 as { reason: string }).reason)) throw new Error(`provider 覆盖须报缺 t1：${JSON.stringify(badNoT1)}`);
      writeScreen(['t2']);
      const r2 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const vd2 = r2.find((x: { id: string }) => x.id === 'visual_diff') as { details?: string } | undefined;
      if (!/region_attest 未覆盖屏级 must_have_elements[^\n]*home（缺 t1）/.test(vd2?.details ?? '')) throw new Error(`gate 须照常报缺 t1：${vd2?.details}`);
      // capture_completeness_external 的分母不动：该检查源码不消费任何顶部一屏范围划分
      const cce = fs.readFileSync(path.resolve(__dirname, '../../../profiles/hmos-app/harness/capture-completeness-check.ts'), 'utf-8');
      if (/top_slice|resolveCompareReference|splitMustHaveByTopSlice|classifyCompareReference/.test(cce)) throw new Error('capture_completeness_external 分母不得接入顶部一屏范围划分');
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('B08-V8（R1 返修，codex #1）OCR 锚点缺失门遵守顶部范围：六个声明文本仅三个在顶部；截图 OCR 有全部顶部文本 → 不报缺失（整页口径会误报 3/6）；截图缺顶部文本 → 照常报缺失（缺 3/3）', () => {
    if (!isJimpAvailable()) return;
    const { root, shotRel } = seedViewportProject(4350, { real: true, mustHave: true, anchors: true });
    const topWords = ['添加卡片', '卡片余额', '最近交易'];
    const shotAbs = path.join(root, shotRel);
    const shotHash = hashScreenshotFile(shotAbs)!;
    const jsonPath = path.join(root, 'doc', 'features', 'bank-card', 'device-testing', 'device-screenshots', 'visual-diff.json');
    fs.writeFileSync(jsonPath, JSON.stringify({
      schema_version: '1.1',
      screens: [{
        screen_id: 'home', ref_id: 'home', verdict: 'pass',
        screenshot_path: shotRel, screenshot_hash: shotHash, evaluated_screenshot_hash: shotHash,
        must_fix: [], reverse_missing: [], defects: [],
        region_attest: [{ region: 't1', verdict: 'no_diff', method: 'vl_screening', by: 'visual_provider:test' }],
      }],
    }, null, 2));
    const ocrWith = (shotWords: string[]) => (imgPath: string): OcrResult => {
      const isShot = String(imgPath).replace(/\\/g, '/').endsWith(shotRel);
      const words = (isShot ? shotWords : topWords).map((text, i) => ({ text, conf: 90, bbox: [0.1, 0.05 + i * 0.08, 0.4, 0.04] }));
      return { ok: true, width: 1320, height: 2120, words } as unknown as OcrResult;
    };
    try {
      // 正向：截图有全部顶部文本 → 期望集合只含顶部三项，零缺失（整页口径下会算成缺 3/6 ≥ 50% 而 FAIL）
      __testing_setVisualDiffOcrFn(ocrWith(topWords));
      const r1 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const d1 = r1.map((x: { details?: string }) => x.details ?? '').join('\n');
      if (/锚点文本整块缺失/.test(d1)) throw new Error(`范围外 / 未确定文本不得算缺失：${d1}`);
      // 反向：截图没有任何顶部文本 → 按顶部集合正常报缺失（缺 3/3，不得被划到范围外）
      __testing_setVisualDiffOcrFn(ocrWith(['中信银行']));
      const r2 = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const d2 = r2.map((x: { details?: string }) => x.details ?? '').join('\n');
      if (!/锚点文本整块缺失[^\n]*home\(缺 3\/3: 添加卡片,卡片余额,最近交易\)/.test(d2)) throw new Error(`顶部文本缺失须照常报缺（缺 3/3）：${d2}`);
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  run('B08-V9 同尺寸原图换内容 → 派生图随原图更新（sha 变化）；派生顶部与截图对不上 → 既有 OCR ratchet FAIL，不出 PASS', () => {
    if (!isJimpAvailable()) return;
    const { root, shotRel } = seedViewportProject(4350, { real: true });
    try {
      const refAbs = path.join(root, 'doc', 'features', 'bank-card', 'spec', 'assets', 'ref-home.png');
      const shotDims = readImageDimensions(path.join(root, shotRel));
      const c1 = resolveCompareReference({ refAbs, shotDims, projectRoot: root, feature: 'bank-card', refId: 'home' });
      const sha1 = hashScreenshotFile(c1.path!);
      writeMinimalColorPng(refAbs, 1320, 4350, 0xff0000ff); // 同尺寸换内容
      const c2 = resolveCompareReference({ refAbs, shotDims, projectRoot: root, feature: 'bank-card', refId: 'home' });
      const sha2 = hashScreenshotFile(c2.path!);
      if (c1.path !== c2.path || !sha1 || !sha2 || sha1 === sha2) throw new Error(`派生图须每次重裁（同路径、内容随原图更新）：${sha1} vs ${sha2}`);
      // 对不上不洗绿：派生图（参考侧）两文本同行，截图侧分居两行 → 文本块结构背离 FAIL（pixel hard）
      __testing_setVisualDiffOcrFn((imgPath: string): OcrResult => {
        const derived = /_derived-ref/.test(String(imgPath));
        return { ok: true, width: 1320, height: 2120, words: derived
          ? [{ text: '添加卡片', conf: 90, bbox: [0.1, 0.1, 0.3, 0.04] }, { text: '中信银行', conf: 90, bbox: [0.5, 0.1, 0.3, 0.04] }]
          : [{ text: '添加卡片', conf: 90, bbox: [0.1, 0.1, 0.3, 0.04] }, { text: '中信银行', conf: 90, bbox: [0.1, 0.5, 0.3, 0.04] }],
        } as unknown as OcrResult;
      });
      const r = checkVisualDiff(baseCtx(root, { fidelityTarget: 'pixel_1to1' }));
      const vd = r.find((x: { id: string }) => x.id === 'visual_diff') as { status: string; details?: string } | undefined;
      if (!vd || vd.status !== 'FAIL' || !/文本块结构背离/.test(vd.details ?? '')) throw new Error(`派生顶部与截图对不上须走 ratchet FAIL：${JSON.stringify(vd)}`);
    } finally {
      __testing_setVisualDiffOcrFn(null);
      clearFrameworkConfigCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  restoreProviderEnv();
  return results;
}

export const runAll = () => executeCases();
