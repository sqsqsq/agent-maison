import { runUnitCasesAsync } from '../utils/unit-cases';
// goal-preflight.unit.test.ts

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { clearFrameworkConfigCache, loadFrameworkConfig } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';
import { resolveWorkflowSpec } from '../../workflow-loader';
import {
  resolveAdapterProvenance,
  runGoalPreflight,
  reconcileRunAdapter,
  decideVisionCanaryProbe,
  runVisionCanaryProbe,
} from '../../scripts/utils/goal-preflight';
import { writeLocalConfig, loadLocalConfig } from '../../scripts/utils/framework-local-config';
import { canaryAdmissibleForRun } from '../../scripts/utils/multimodal-probe';
import { buildCanaryPrompt, VISION_CANARY_PROBE_VERSION } from '../../scripts/utils/vision-canary';
import { FIXTURE_CANARY_KEY } from '../utils/canary-fixture-key';
import type { invokeAgentHeadless } from '../../scripts/utils/agent-invoke';
import type { GoalManifest } from '../../scripts/utils/goal-manifest';
import { DEFAULT_DEPENDENCY_POLICY, resolveAutoChain } from '../../scripts/utils/phase-transition-policy';
import type { UnitCaseResult } from '../run-unit';

const FRAMEWORK_ROOT = path.resolve(__dirname, '../../..');

function mkTmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'goal-preflight-'));
}

function minimalArchitecture(): Record<string, unknown> {
  return {
    outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
    module_inner_layers: ['shared'],
    inner_dependency_direction: 'upward',
    cross_module_exports_file: 'index.ets',
  };
}

function writeProjectConfig(root: string, materialized: string[]): void {
  fs.writeFileSync(
    path.join(root, 'framework.config.json'),
    JSON.stringify(
      {
        schema_version: '1.1',
        project_name: 'goal-preflight',
        materialized_adapters: materialized,
        architecture: minimalArchitecture(),
        paths: { features_dir: 'doc/features' },
      },
      null,
      2,
    ),
  );
}

/** 搭 temp 工程：materialized + 入口产物（cursor→AGENTS.md / claude→CLAUDE.md）+ 可选 local agent_adapter */
function setupAdapters(root: string, materialized: string[], localAdapter?: string): void {
  writeProjectConfig(root, materialized);
  if (materialized.includes('cursor')) fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stub\n');
  if (materialized.includes('claude')) fs.writeFileSync(path.join(root, 'CLAUDE.md'), '# stub\n');
  if (localAdapter) {
    fs.writeFileSync(
      path.join(root, 'framework.local.json'),
      JSON.stringify({ schema_version: '1.0', agent_adapter: localAdapter }, null, 2),
    );
  }
  clearFrameworkConfigCache();
}

function withTmp(fn: (root: string) => void): void {
  const root = mkTmp();
  try {
    fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    clearFrameworkConfigCache();
  }
}

async function withTmpAsync(fn: (root: string) => Promise<void>): Promise<void> {
  const root = mkTmp();
  try {
    await fn(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    clearFrameworkConfigCache();
  }
}

/**
 * plan c7d2e9a4 t6：runVisionCanaryProbe 写盘边界的最小 frameworkRoot 夹具——
 * agents/claude/adapter.yaml 只含 loadGoalCapability 声明级校验所需字段
 * （不查模板文件存在）；金丝雀为随机 PNG 写入 report_dir 并在 finally 回收。
 */
function setupCanaryFrameworkFixture(root: string): string {
  const fw = path.join(root, 'fw');
  const adapterDir = path.join(fw, 'agents', 'claude');
  fs.mkdirSync(adapterDir, { recursive: true });
  fs.writeFileSync(
    path.join(adapterDir, 'adapter.yaml'),
    [
      'adapter_name: claude',
      'goal_capability:',
      '  mode: native_goal',
      '  native_goal:',
      '    goal_condition_template: templates/goal-condition.md',
      '    supports_resume: false',
      '  external_runner:',
      '    headless_invoke: \'claude -p "{{PROMPT}}"\'',
      '    unattended:',
      '      write_mode: accept-edits',
      '      approval_mode: never',
    ].join('\n'),
    'utf-8',
  );
  return fw;
}

function preflightCtx(root: string, manifest: GoalManifest) {
  const cfg = loadFrameworkConfig(root);
  const resolvedProfile = loadResolvedProfile(root, cfg);
  const workflow = resolveWorkflowSpec(root, { config: cfg, frameworkRoot: FRAMEWORK_ROOT });
  const chain = resolveAutoChain(workflow, manifest.start_phase, manifest.end_phase);
  return { cfg, resolvedProfile, chain };
}

function baseManifest(adapter: string, endPhase: GoalManifest['end_phase'] = 'spec'): GoalManifest {
  return {
    schema_version: '1.0',
    run_id: 'test-run',
    feature: 'demo',
    requirement: 'test',
    adapter,
    start_phase: 'spec',
    end_phase: endPhase,
    report_dir: 'doc/features/demo/goal-runs/test-run',
    created_at: '2026-06-09T00:00:00Z',
    unattended: {
      write_mode: 'workspace-write',
      approval_mode: 'never',
      max_turns: 20,
      timeout_seconds: 3600,
    },
    budget: {
      max_total_turns: 10,
      max_retries_per_phase: 1,
      wall_clock_minutes: 60,
      max_transient_api_retries: 3,
    },
    dependency_policy: {
      deferrable_blocking_classes: DEFAULT_DEPENDENCY_POLICY.deferrable_blocking_classes ?? [],
      deferrable_failure_kinds: DEFAULT_DEPENDENCY_POLICY.deferrable_failure_kinds ?? [],
      propagate_to_downstream: DEFAULT_DEPENDENCY_POLICY.propagate_to_downstream ?? true,
    },
  };
}

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [
  {
    name: 'resolveAdapterProvenance: --adapter → argv_adapter',
    run: () => {
      const p = resolveAdapterProvenance(
        { adapter: 'cursor' },
        { agent_adapter: 'generic', source: 'fallback', local_exists: false, project_has_legacy_agent_adapter: false },
      );
      assert.strictEqual(p, 'argv_adapter');
    },
  },
  {
    name: 'resolveAdapterProvenance: --resume → manifest_adapter',
    run: () => {
      const p = resolveAdapterProvenance(
        { resume: 'run-1' },
        { agent_adapter: 'generic', source: 'fallback', local_exists: false, project_has_legacy_agent_adapter: false },
      );
      assert.strictEqual(p, 'manifest_adapter');
    },
  },
  {
    name: 'runGoalPreflight: fallback provenance BLOCKER',
    run: () => {
      const root = mkTmp();
      writeProjectConfig(root, ['cursor']);
      fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stub\n');
      clearFrameworkConfigCache();
      const manifest = baseManifest('cursor');
      const { resolvedProfile, chain } = preflightCtx(root, manifest);
      let threw = false;
      try {
        runGoalPreflight({
          projectRoot: root,
          frameworkRoot: FRAMEWORK_ROOT,
          manifest,
          provenance: 'fallback',
          dryRun: false,
          chain,
          resolvedProfile,
        });
      } catch (e) {
        threw = true;
        assert.match((e as Error).message, /framework\.local\.json/);
      }
      assert.ok(threw, 'expected BLOCKER');
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'runGoalPreflight: argv_adapter 显式 cursor 已物化不因 fallback 误杀',
    run: () => {
      const root = mkTmp();
      writeProjectConfig(root, ['cursor']);
      fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stub\n');
      clearFrameworkConfigCache();
      const manifest = baseManifest('cursor');
      const { resolvedProfile, chain } = preflightCtx(root, manifest);
      runGoalPreflight({
        projectRoot: root,
        frameworkRoot: FRAMEWORK_ROOT,
        manifest,
        provenance: 'argv_adapter',
        dryRun: true,
        chain,
        resolvedProfile,
      });
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'runGoalPreflight: manifest_adapter 无 local 不因 fallback 误杀',
    run: () => {
      const root = mkTmp();
      writeProjectConfig(root, ['cursor']);
      fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stub\n');
      clearFrameworkConfigCache();
      const manifest = baseManifest('cursor');
      const { resolvedProfile, chain } = preflightCtx(root, manifest);
      runGoalPreflight({
        projectRoot: root,
        frameworkRoot: FRAMEWORK_ROOT,
        manifest,
        provenance: 'manifest_adapter',
        dryRun: true,
        chain,
        resolvedProfile,
      });
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    // 复检意见 2（plan a8e5c3f9 t5）：行为级验证——不再只做源码 include 断言。
    name: 'runGoalPreflight: 未核实 bypass 的 adapter（chrys）非 dry-run 硬失败；codeagent 已放行（用户裁决，T1b）',
    run: () => {
      for (const adapter of ['chrys']) {
        const root = mkTmp();
        writeProjectConfig(root, [adapter]);
        fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stub\n');
        clearFrameworkConfigCache();
        const manifest = baseManifest(adapter);
        const { resolvedProfile, chain } = preflightCtx(root, manifest);
        assert.throws(
          () =>
            runGoalPreflight({
              projectRoot: root,
              frameworkRoot: FRAMEWORK_ROOT,
              manifest,
              provenance: 'argv_adapter',
              dryRun: false,
              chain,
              resolvedProfile,
            }),
          /adapter_headless_permission_unsupported/,
          `${adapter}: 非 dry-run 必须以 adapter_headless_permission_unsupported 硬失败`,
        );
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: 'runGoalPreflight: 未核实 bypass 的 adapter dry-run 只 WARN 不阻断（chrys）；codeagent 放行后走 binary gate',
    run: () => {
      for (const adapter of ['chrys']) {
        const root = mkTmp();
        writeProjectConfig(root, [adapter]);
        fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stub\n');
        clearFrameworkConfigCache();
        const manifest = baseManifest(adapter);
        const { resolvedProfile, chain } = preflightCtx(root, manifest);
        const warns: string[] = [];
        const origWarn = console.warn;
        console.warn = (...a: unknown[]) => { warns.push(a.map(String).join(' ')); };
        try {
          runGoalPreflight({
            projectRoot: root,
            frameworkRoot: FRAMEWORK_ROOT,
            manifest,
            provenance: 'argv_adapter',
            dryRun: true,
            chain,
            resolvedProfile,
          });
        } finally {
          console.warn = origWarn;
        }
        assert.ok(
          warns.some(w => w.includes('adapter_headless_permission_unsupported')),
          `${adapter}: dry-run 必须落 WARN（实得：${warns.join(' | ') || '（无警告）'}）`,
        );
        fs.rmSync(root, { recursive: true, force: true });
        clearFrameworkConfigCache();
      }
    },
  },
  {
    name: 'runGoalPreflight: adapter 不在 materialized BLOCKER',
    run: () => {
      const root = mkTmp();
      writeProjectConfig(root, ['claude']);
      fs.writeFileSync(path.join(root, 'AGENTS.md'), '# stub\n');
      clearFrameworkConfigCache();
      const manifest = baseManifest('cursor');
      const { resolvedProfile, chain } = preflightCtx(root, manifest);
      let threw = false;
      try {
        runGoalPreflight({
          projectRoot: root,
          frameworkRoot: FRAMEWORK_ROOT,
          manifest,
          provenance: 'argv_adapter',
          dryRun: false,
          chain,
          resolvedProfile,
        });
      } catch (e) {
        threw = true;
        assert.match((e as Error).message, /materialized_adapters/);
      }
      assert.ok(threw, 'expected BLOCKER');
      fs.rmSync(root, { recursive: true, force: true });
      clearFrameworkConfigCache();
    },
  },
  {
    name: 'reconcileRunAdapter: local=cursor + requested=claude（无 override）→ 冲突 STOP',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude'], 'cursor');
        assert.throws(
          () => reconcileRunAdapter({ projectRoot: root, requestedAdapter: 'claude', override: false }),
          /记录运行身份 "cursor"/,
        );
      }),
  },
  {
    name: 'reconcileRunAdapter: local=cursor + requested=claude + override → effective=claude/override/writeLocal',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude'], 'cursor');
        const d = reconcileRunAdapter({ projectRoot: root, requestedAdapter: 'claude', override: true });
        assert.strictEqual(d.effectiveAdapter, 'claude');
        assert.strictEqual(d.provenance, 'override');
        assert.strictEqual(d.writeLocal, true);
      }),
  },
  {
    name: 'reconcileRunAdapter: local=cursor + requested=cursor → local_config（不冲突）',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude'], 'cursor');
        const d = reconcileRunAdapter({ projectRoot: root, requestedAdapter: 'cursor', override: false });
        assert.strictEqual(d.effectiveAdapter, 'cursor');
        assert.strictEqual(d.provenance, 'local_config');
        assert.strictEqual(d.writeLocal, false);
      }),
  },
  {
    name: 'reconcileRunAdapter: local=cursor + 无 requested → effective=local（权威）',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude'], 'cursor');
        const d = reconcileRunAdapter({ projectRoot: root, override: false });
        assert.strictEqual(d.effectiveAdapter, 'cursor');
        assert.strictEqual(d.provenance, 'local_config');
      }),
  },
  {
    name: 'reconcileRunAdapter: 首启无 local + requested=claude → entry_declared（默认中性）',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude']);
        const d = reconcileRunAdapter({ projectRoot: root, requestedAdapter: 'claude', override: false });
        assert.strictEqual(d.effectiveAdapter, 'claude');
        assert.strictEqual(d.provenance, 'entry_declared');
      }),
  },
  {
    name: 'reconcileRunAdapter: 首启无 local + requested=claude + adapterSource=user_explicit → user_explicit',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude']);
        const d = reconcileRunAdapter({
          projectRoot: root,
          requestedAdapter: 'claude',
          override: false,
          adapterSource: 'user_explicit',
        });
        assert.strictEqual(d.provenance, 'user_explicit');
      }),
  },
  {
    name: 'reconcileRunAdapter: 双缺（无 requested + 无 local）→ STOP，永不默认',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude']);
        assert.throws(
          () => reconcileRunAdapter({ projectRoot: root, override: false }),
          /未解析到运行身份/,
        );
      }),
  },
  {
    name: 'reconcileRunAdapter: --override 但无 requested → STOP（无回写目标）',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor', 'claude'], 'cursor');
        assert.throws(
          () => reconcileRunAdapter({ projectRoot: root, override: true }),
          /--override-adapter 须配合/,
        );
      }),
  },
  {
    name: 'reconcileRunAdapter: requested 不在 materialized → STOP',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor'], 'cursor');
        assert.throws(
          () => reconcileRunAdapter({ projectRoot: root, requestedAdapter: 'claude', override: false }),
          /不在已物化候选/,
        );
      }),
  },
  {
    name: 'reconcileRunAdapter: local 损坏（记录非物化 adapter）+ 无 override → STOP，不静默忽略 SSOT',
    run: () =>
      withTmp((root) => {
        // materialized 只有 cursor，但 local 记录 claude（非法）
        setupAdapters(root, ['cursor'], 'claude');
        assert.throws(
          () => reconcileRunAdapter({ projectRoot: root, requestedAdapter: 'cursor', override: false }),
          /非法\/未物化/,
        );
      }),
  },
  {
    name: 'reconcileRunAdapter: local 损坏 + --override-adapter → 放行（override 逃生）',
    run: () =>
      withTmp((root) => {
        setupAdapters(root, ['cursor'], 'claude');
        const d = reconcileRunAdapter({ projectRoot: root, requestedAdapter: 'cursor', override: true });
        assert.strictEqual(d.effectiveAdapter, 'cursor');
        assert.strictEqual(d.provenance, 'override');
        assert.strictEqual(d.writeLocal, true);
      }),
  },
  // ==========================================================================
  // E1（多模态降级阶梯 plan d4a8f3c6）：decideVisionCanaryProbe 纯决策分支
  // ==========================================================================
  {
    name: 'E1 decideVisionCanaryProbe: dry-run → skip',
    run: () =>
      withTmp((root) => {
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: baseManifest('chrys'),
          chain: ['spec', 'plan', 'coding'],
          dryRun: true,
        });
        assert.deepStrictEqual(d, { action: 'skip', reason: 'dry_run' });
      }),
  },
  {
    name: 'E1 decideVisionCanaryProbe: chain 不含 spec/coding → skip',
    run: () =>
      withTmp((root) => {
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('chrys'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' },
          chain: ['review', 'ut'],
          dryRun: false,
        });
        assert.deepStrictEqual(d, { action: 'skip', reason: 'chain_has_no_ui_phase' });
      }),
  },
  {
    name: 'E1 decideVisionCanaryProbe: 非 UI 需求 → skip',
    run: () =>
      withTmp((root) => {
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('chrys'), requirement: '实现批量导出 CSV 的后台任务，失败重试 3 次。' },
          chain: ['spec', 'plan', 'coding'],
          dryRun: false,
        });
        assert.deepStrictEqual(d, { action: 'skip', reason: 'not_ui_relevant' });
      }),
  },
  {
    name: 'codex review：decideVisionCanaryProbe: requirement 文本非 UI 相关但 spec.md 已声明 ' +
      'ui_change=new_or_changed（resume/继续 coding 场景常见）→ 仍应 probe，不误判 not_ui_relevant',
    run: () =>
      withTmp((root) => {
        const specDir = path.join(root, 'doc', 'features', 'demo', 'spec');
        fs.mkdirSync(specDir, { recursive: true });
        fs.writeFileSync(path.join(specDir, 'spec.md'), '# spec\n\n```yaml\nui_change: new_or_changed\n```\n', 'utf-8');
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('chrys'), requirement: '继续完成该需求' },
          chain: ['spec', 'plan', 'coding'],
          dryRun: false,
        });
        assert.deepStrictEqual(d, { action: 'probe' });
      }),
  },
  {
    name: 'E1 decideVisionCanaryProbe: UI 需求 + 无 local.json → probe',
    run: () =>
      withTmp((root) => {
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('chrys'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' },
          chain: ['spec', 'plan', 'coding'],
          dryRun: false,
        });
        assert.deepStrictEqual(d, { action: 'probe' });
      }),
  },
  {
    name: 'E1 decideVisionCanaryProbe: 已有 image_input_override → skip（用户显式声明免探）',
    run: () =>
      withTmp((root) => {
        writeLocalConfig(root, { schema_version: '1.0', vision: { image_input_override: 'none' } });
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('chrys'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' },
          chain: ['spec', 'plan', 'coding'],
          dryRun: false,
        });
        assert.deepStrictEqual(d, { action: 'skip', reason: 'local_override_present' });
      }),
  },
  {
    // plan d8c5f3a7 T1：skip 的前提是**消费端将会采信**。原用例的 canary 无 run_id
    // （goal 来源缺省），在三轴 resolver 处落 adapter_declared → 若此处 skip 即造成
    // 「新到不必探、旧到不可信」的凭空致盲（2026-07-24 事故）。故同 run 匹配才 skip。
    name: 'E1/T1 decideVisionCanaryProbe: 新鲜且本 run 可采信 → skip；adapter 变更 → probe',
    run: () =>
      withTmp((root) => {
        const manifestChrys = { ...baseManifest('chrys'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' };
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'chrys', verdict: 'none', probed_at: new Date(Date.now() - 60_000).toISOString(), probe_version: VISION_CANARY_PROBE_VERSION, run_id: manifestChrys.run_id } },
        });
        const d1 = decideVisionCanaryProbe({ projectRoot: root, manifest: manifestChrys, chain: ['spec'], dryRun: false });
        assert.deepStrictEqual(d1, { action: 'skip', reason: 'fresh_cache_present' });

        const manifestClaude = { ...baseManifest('claude'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' };
        const d2 = decideVisionCanaryProbe({ projectRoot: root, manifest: manifestClaude, chain: ['spec'], dryRun: false });
        assert.deepStrictEqual(d2, { action: 'probe' }, 'adapter 变更应视为缓存过期');
      }),
  },
  // ==========================================================================
  // plan d8c5f3a7 T1：能力真值跨 run 收口（2026-07-24 bc-openCard 致盲事故根治）
  // 事故链：07-18 实测 tool_read(4/4) 的 goal canary，在 07-24 的新 run 上——
  //   preflight 判「7d TTL 内 fresh → skip probe」，三轴 resolver 判「跨 run → 不可采信」
  //   → hasVision=false → pixel_1to1 钳成 semantic_layout → 盲档协议接管 → UI 大幅倒退。
  // 且因正结论 TTL=7d，这是**永久陷阱**：每 7 天只有第一个 run 有视觉。
  // ==========================================================================
  {
    name: 'T1 事故现场复现：goal canary 无 run_id + TTL 内 + 新 runId → 必须 probe（不得 skip）',
    run: () =>
      withTmp((root) => {
        writeLocalConfig(root, {
          schema_version: '1.0',
          // 宿主 07-18 那份 canary 的真实形态：tool_read / probed_via=goal / **无 run_id**
          vision: { canary: { adapter: 'cursor', verdict: 'tool_read', probed_at: new Date(Date.now() - 6 * 24 * 3600 * 1000).toISOString(), probed_via: 'goal', probe_version: VISION_CANARY_PROBE_VERSION } },
        });
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('cursor'), run_id: '20260724T030240Z-5f8dc9', requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' },
          chain: ['spec', 'coding'],
          dryRun: false,
        });
        assert.deepStrictEqual(
          d,
          { action: 'probe', reason: 'fresh_but_not_admissible_for_run' },
          '新鲜但本 run 不可采信 → 必须当场重探，否则凭空致盲',
        );
      }),
  },
  {
    name: 'T1 永久陷阱：canary 已写 run_id 但属上一个 run（TTL 内）→ 第二个 run 仍须 probe',
    run: () =>
      withTmp((root) => {
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'cursor', verdict: 'tool_read', probed_at: new Date(Date.now() - 3600_000).toISOString(), probed_via: 'goal', probe_version: VISION_CANARY_PROBE_VERSION, run_id: 'run-1' } },
        });
        const req = '银行卡开卡需求，含7个页面，参考图还原布局。';
        // run-1 自身：可采信 → skip
        assert.deepStrictEqual(
          decideVisionCanaryProbe({ projectRoot: root, manifest: { ...baseManifest('cursor'), run_id: 'run-1', requirement: req }, chain: ['spec'], dryRun: false }),
          { action: 'skip', reason: 'fresh_cache_present' },
          '同 run 应复用，不重复付探测成本',
        );
        // run-2（TTL 内的下一个 run）：不可采信 → 必须重探，否则「每 7 天只有第一个 run 有视觉」
        assert.deepStrictEqual(
          decideVisionCanaryProbe({ projectRoot: root, manifest: { ...baseManifest('cursor'), run_id: 'run-2', requirement: req }, chain: ['spec'], dryRun: false }),
          { action: 'probe', reason: 'fresh_but_not_admissible_for_run' },
          '跨 run 不可采信即须重探——这是永久陷阱的唯一暴露口径',
        );
      }),
  },
  {
    name: 'T1 interactive 来源不绑 run：fresh 即 skip（IDE 会话内实测语义不变）',
    run: () =>
      withTmp((root) => {
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'cursor', verdict: 'tool_read', probed_at: new Date(Date.now() - 3600_000).toISOString(), probed_via: 'interactive', probe_version: VISION_CANARY_PROBE_VERSION } },
        });
        assert.deepStrictEqual(
          decideVisionCanaryProbe({ projectRoot: root, manifest: { ...baseManifest('cursor'), run_id: 'whatever', requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' }, chain: ['spec'], dryRun: false }),
          { action: 'skip', reason: 'fresh_cache_present' },
          'interactive 不绑 run，采信语义不受 T1 影响',
        );
      }),
  },
  {
    name: 'T1 契约：preflight 与三轴 resolver 共用同一采信谓词（禁两把尺子）',
    run: () =>
      withTmp((root) => {
        const req = '银行卡开卡需求，含7个页面，参考图还原布局。';
        const mk = (over: Record<string, unknown>): Record<string, unknown> => ({
          adapter: 'cursor', verdict: 'tool_read',
          probed_at: new Date(Date.now() - 3600_000).toISOString(),
          probed_via: 'goal', probe_version: VISION_CANARY_PROBE_VERSION, ...over,
        });
        // 逐形态交叉断言：resolver 判「可采信」⟺ preflight 判「可 skip」
        const forms: Array<{ canary: Record<string, unknown>; runId: string; admissible: boolean }> = [
          { canary: mk({ run_id: 'r1' }), runId: 'r1', admissible: true },
          { canary: mk({ run_id: 'r1' }), runId: 'r2', admissible: false },
          { canary: mk({}), runId: 'r1', admissible: false },
          { canary: mk({ probed_via: 'interactive' }), runId: 'r1', admissible: true },
        ];
        for (const f of forms) {
          writeLocalConfig(root, { schema_version: '1.0', vision: { canary: f.canary as never } });
          const pre = decideVisionCanaryProbe({
            projectRoot: root,
            manifest: { ...baseManifest('cursor'), run_id: f.runId, requirement: req },
            chain: ['spec'], dryRun: false,
          });
          const preSkips = pre.action === 'skip';
          const resolverAdmits = canaryAdmissibleForRun(f.canary as never, { runId: f.runId });
          assert.strictEqual(
            preSkips, resolverAdmits,
            `两侧判定必须一致（canary=${JSON.stringify(f.canary)} runId=${f.runId}）：preflight skip=${preSkips} resolver admit=${resolverAdmits}`,
          );
          assert.strictEqual(resolverAdmits, f.admissible, '谓词语义与预期不符');
        }
      }),
  },
  {
    name: 'E1 decideVisionCanaryProbe: forceRefresh 忽略新鲜缓存 → probe',
    run: () =>
      withTmp((root) => {
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'chrys', verdict: 'none', probed_at: new Date(Date.now() - 60_000).toISOString(), probe_version: VISION_CANARY_PROBE_VERSION } },
        });
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('chrys'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' },
          chain: ['spec'],
          dryRun: false,
          forceRefresh: true,
        });
        assert.deepStrictEqual(d, { action: 'probe' });
      }),
  },
  {
    // plan c7d2e9a4 t4：goal 来源 TTL 分层取代"永不 TTL"——tool_read 25h（7d 内）仍 skip，
    // 超 7d/负结论超 24h → probe；interactive 超 24h 语义不变。
    name: 'I2/c7d2e9a4 decideVisionCanaryProbe: 超龄 interactive → probe；goal tool_read 25h → skip、超 7d → probe；goal none 25h → probe',
    run: () =>
      withTmp((root) => {
        const PV = VISION_CANARY_PROBE_VERSION;
        const staleAt = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
        const manifest = { ...baseManifest('chrys'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' };
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'chrys', verdict: 'tool_read', probed_at: staleAt, probed_via: 'interactive', probe_version: PV } },
        });
        assert.deepStrictEqual(
          decideVisionCanaryProbe({ projectRoot: root, manifest, chain: ['spec'], dryRun: false }),
          { action: 'probe' },
          '超龄 interactive 应重探',
        );
        writeLocalConfig(root, {
          schema_version: '1.0',
          // T1：TTL 分层语义不变，但 skip 还须本 run 可采信 → 补 run_id 同 run
          vision: { canary: { adapter: 'chrys', verdict: 'tool_read', probed_at: staleAt, probed_via: 'goal', probe_version: PV, run_id: manifest.run_id } },
        });
        assert.deepStrictEqual(
          decideVisionCanaryProbe({ projectRoot: root, manifest, chain: ['spec'], dryRun: false }),
          { action: 'skip', reason: 'fresh_cache_present' },
          'goal tool_read 25h（7d 内）+ 同 run → 仍 skip',
        );
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'chrys', verdict: 'tool_read', probed_at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), probed_via: 'goal', probe_version: PV } },
        });
        assert.deepStrictEqual(
          decideVisionCanaryProbe({ projectRoot: root, manifest, chain: ['spec'], dryRun: false }),
          { action: 'probe' },
          'goal tool_read 超 7d 应重探',
        );
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'chrys', verdict: 'none', probed_at: staleAt, probed_via: 'goal', probe_version: PV } },
        });
        assert.deepStrictEqual(
          decideVisionCanaryProbe({ projectRoot: root, manifest, chain: ['spec'], dryRun: false }),
          { action: 'probe' },
          'goal none 超 24h 应重探',
        );
      }),
  },
  {
    // plan c7d2e9a4 t1：毒缓存自愈 e2e——2026-07-12 事故形态（goal none、无 probe_version）
    // 在场时必须 probe（旧代码在此 skip，把假盲档永久钳死）。
    name: 'c7d2e9a4 decideVisionCanaryProbe: 无 probe_version 毒 none 缓存在场 → probe（自愈通道）',
    run: () =>
      withTmp((root) => {
        writeLocalConfig(root, {
          schema_version: '1.0',
          vision: { canary: { adapter: 'cursor', verdict: 'none', probed_at: new Date(Date.now() - 60_000).toISOString(), probed_via: 'goal' } },
        });
        const d = decideVisionCanaryProbe({
          projectRoot: root,
          manifest: { ...baseManifest('cursor'), requirement: '银行卡开卡需求，含7个页面，参考图还原布局。' },
          chain: ['spec'],
          dryRun: false,
        });
        assert.deepStrictEqual(d, { action: 'probe' }, '事故毒缓存必须自动失效重探');
      }),
  },
  // ==========================================================================
  // plan c7d2e9a4 t6：runVisionCanaryProbe 写盘边界（事故真正发生地——invoke→写盘之间）
  // fake invokeFn 注入免真 spawn；frameworkRoot 用临时夹具（最小 claude goal_capability）。
  // ==========================================================================
  {
    name: '7b681a38 native canary grades complete DSH, OpenCode and ordered Codex messages only',
    run: async () => {
      const lines = [...FIXTURE_CANARY_KEY.geometry_questions.map(q => q.id + '=' + q.expected_color),
        'TEXT_TOKEN=' + FIXTURE_CANARY_KEY.text_token];
      const answer = lines.join('\n');
      const dshFinish = { type: 'status', phase: 'turn_end', reason: { kind: 'completed' } };
      const openCodeText = (messageID: string, text: string) => ({ type: 'text', part: { messageID, text } });
      const openCodeFinish = (messageID: string) => ({ type: 'step_finish', part: { messageID, reason: 'stop' } });
      const codexMessage = (text: string) => ({ type: 'item.completed', item: { type: 'agent_message', text } });
      const cases = [
        { adapter: 'deepseek-harness',
          valid: [{ type: 'final', text: 'CANNOT_SEE_IMAGE' }, { type: 'final', text: answer }, dshFinish],
          invalid: [[{ type: 'tool_result', text: answer }, dshFinish],
            [{ type: 'final', text: lines.slice(0, -1).join('\n') }, dshFinish]] },
        { adapter: 'opencode',
          valid: [openCodeText('preamble', 'CANNOT_SEE_IMAGE'), openCodeText('final', lines.slice(0, 2).join('\n')),
            openCodeText('final', lines.slice(2).join('\n')), openCodeFinish('final')],
          invalid: [[openCodeText('final', answer)], [openCodeText('final', answer), openCodeFinish('other')],
            [openCodeText('final', answer), openCodeFinish('final'), { type: 'error', error: { message: 'disconnected' } }],
            [openCodeText('final', lines.slice(0, -1).join('\n')), openCodeFinish('final')]] },
        { adapter: 'codex',
          valid: [codexMessage(lines.slice(0, 2).join('\n')), codexMessage(lines.slice(2).join('\n')), { type: 'turn.completed' }],
          invalid: [[codexMessage(answer)],
            [codexMessage(answer), { type: 'turn.completed' }, { type: 'turn.failed' }]] },
      ];
      for (const { adapter, valid, invalid } of cases) {
        await withTmpAsync(async projectRoot => {
          const probe = (events: object[]) => runVisionCanaryProbe({
            projectRoot, frameworkRoot: FRAMEWORK_ROOT, manifest: baseManifest(adapter),
            answerKeyFn: () => FIXTURE_CANARY_KEY,
            invokeFn: async () => ({ exitCode: 0, stdout: events.map(event => JSON.stringify(event)).join('\n'),
              stderr: '', command: 'controlled native output' }),
          });
          for (const incomplete of invalid) {
            const rejected = await probe(incomplete);
            assert.strictEqual(rejected.outcome, 'invalid_not_cached', JSON.stringify({ adapter, rejected }));
            assert.strictEqual(loadLocalConfig(projectRoot)?.vision?.canary, undefined, adapter);
          }
          const accepted = await probe(valid);
          assert.deepStrictEqual(accepted, { ran: true, outcome: 'valid_cached', verdict: 'tool_read' }, adapter);
          assert.strictEqual(loadLocalConfig(projectRoot)?.vision?.canary?.verdict, 'tool_read', adapter);
        });
      }
    },
  },
  {
    name: '7b681a38 session canary grades delivered answer text on a native DSH adapter',
    run: () => withTmpAsync(async projectRoot => {
      const answer = [...FIXTURE_CANARY_KEY.geometry_questions.map(q => q.id + '=' + q.expected_color),
        'TEXT_TOKEN=' + FIXTURE_CANARY_KEY.text_token].join('\n');
      const accepted = await runVisionCanaryProbe({
        projectRoot, frameworkRoot: FRAMEWORK_ROOT, manifest: baseManifest('deepseek-harness'),
        answerKeyFn: () => FIXTURE_CANARY_KEY,
        executePrompt: async () => ({ exitCode: 0, stdout: answer, stderr: '', command: 'phase_execute_request' }),
      });
      assert.deepStrictEqual(accepted, { ran: true, outcome: 'valid_cached', verdict: 'tool_read' });
      assert.strictEqual(loadLocalConfig(projectRoot)?.vision?.canary?.verdict, 'tool_read');
    }),
  },
  {
    name: 'c7d2e9a4 runVisionCanaryProbe: 空输出/额度错误文本 → invalid_not_cached，不写盘且 local 全字段无损',
    run: () =>
      withTmpAsync(async (root) => {
        const fw = setupCanaryFrameworkFixture(root);
        writeLocalConfig(root, {
          schema_version: '1.0',
          agent_adapter: 'claude',
          toolchain: { devEcoStudio: { installPath: 'D:/DevEco' } },
          vision: { image_input_override: 'none' },
        });
        for (const stdout of ['', 'ActionRequiredError: You have hit your usage limit. Get Pro for more.']) {
          const r = await runVisionCanaryProbe({
            projectRoot: root,
            frameworkRoot: fw,
            manifest: baseManifest('claude'),
            invokeFn: (async () => ({ exitCode: 0, stdout, stderr: '', command: 'fake' })) as typeof invokeAgentHeadless,
          });
          assert.strictEqual(r.ran, true);
          assert.strictEqual(r.outcome, 'invalid_not_cached', JSON.stringify(r));
          const local = loadLocalConfig(root)!;
          assert.strictEqual(local.vision?.canary, undefined, '无效探测不得写 canary');
          assert.strictEqual(local.agent_adapter, 'claude', 'agent_adapter 无损');
          assert.strictEqual(local.toolchain?.devEcoStudio?.installPath, 'D:/DevEco', 'toolchain 无损');
          assert.strictEqual(local.vision?.image_input_override, 'none', 'override 无损');
        }
      }),
  },
  {
    name: 'a7 runVisionCanaryProbe: 未完成/等待/明确失败 → invoke_failed_not_cached，不写盘',
    run: () =>
      withTmpAsync(async (root) => {
        const fw = setupCanaryFrameworkFixture(root);
        const fullAnswer = 'TOP_LEFT_COLOR=red\nTOP_RIGHT_COLOR=blue\nBOTTOM_LEFT_COLOR=green\nBOTTOM_RIGHT_COLOR=yellow\nTEXT_TOKEN=MAISON7X3Q';
        const facts = [
          { exitCode: 1, stdout: fullAnswer, stderr: '', command: 'fake' },
          { exitCode: 0, stdout: fullAnswer, stderr: '', command: 'fake', timed_out: true },
          { exitCode: 0, stdout: fullAnswer, stderr: '', command: 'fake', silent_killed: true },
          { exitCode: 0, stdout: fullAnswer, stderr: '', command: 'fake', skipped: true },
          { exitCode: 0, stdout: fullAnswer, stderr: '', command: 'fake', status: 'waiting', completion_observed: true },
          { exitCode: 0, stdout: fullAnswer, stderr: '', command: 'fake', status: 'failed', completion_observed: true },
          { exitCode: 0, stdout: fullAnswer, stderr: '', command: 'fake', terminal_failure_observed: true, completion_observed: true },
        ];
        for (const f of facts) {
          const r = await runVisionCanaryProbe({
            projectRoot: root,
            frameworkRoot: fw,
            manifest: baseManifest('claude'),
            invokeFn: (async () => f) as typeof invokeAgentHeadless,
          });
          assert.strictEqual(r.outcome, 'invoke_failed_not_cached', JSON.stringify({ f, r }));
          assert.strictEqual(loadLocalConfig(root)?.vision?.canary, undefined, '调用失败不得写 canary（即便 stdout 是完美答卷）');
        }
      }),
  },
  {
    // plan c3f8a2d7 §3.4：exit=1、无终态信封时原因不得全丢——清洗尾行只作为排障补充。
    name: 'c3f8a2d7 runVisionCanaryProbe: invoke 失败无 terminal_error_excerpt → error 保留清洗后的 stderr 尾行诊断',
    run: () =>
      withTmpAsync(async (root) => {
        const fw = setupCanaryFrameworkFixture(root);
        const detail = 'invoke 未完成（exitCode=1）';
        const diagnostic = '；stderr 尾行（仅供排障、未必是原因）：';
        const samples = [
          { stderr: 'Reading prompt from stdin...\n\x1b[31mERROR: stream disconnected before completion\x07\x1b[0m\n\n\x1b[0m\x07\n', tail: 'ERROR: stream disconnected before completion' },
          { stderr: '', tail: '' },
          { stderr: '\n \r\n\x1b[31m\x07\x1b[0m\n', tail: '' },
          { stderr: 'x'.repeat(501), tail: 'x'.repeat(500) },
        ];
        for (const { stderr, tail } of samples) {
          const r = await runVisionCanaryProbe({
            projectRoot: root, frameworkRoot: fw, manifest: baseManifest('claude'),
            invokeFn: (async () => ({ exitCode: 1, stdout: '', command: 'fake', stderr })) as typeof invokeAgentHeadless,
          });
          assert.strictEqual(r.outcome, 'invoke_failed_not_cached', JSON.stringify(r));
          assert.strictEqual(r.error, tail ? `${detail}${diagnostic}${tail}` : detail, JSON.stringify(r));
          assert(!/[\x00-\x1f\x7f]/.test(r.error ?? ''), `摘要须去控制字符：${JSON.stringify(r.error)}`);
          assert(!(r.error ?? '').includes('Reading prompt'), '只取尾部单行');
        }
      }),
  },
  {
    name: 'a7 runVisionCanaryProbe: 主说明保留退出事实，终态优先于排障尾行，不把 MCP/Unknown model WARN 当根因',
    run: () =>
      withTmpAsync(async (root) => {
        const fw = setupCanaryFrameworkFixture(root);
        for (const terminal_error_excerpt of [undefined, 'turn.failed: stream disconnected before completion']) {
          const r = await runVisionCanaryProbe({
            projectRoot: root, frameworkRoot: fw, manifest: baseManifest('claude'),
            invokeFn: (async () => ({ exitCode: 1, stdout: '', command: 'fake', terminal_error_excerpt,
              stderr: 'WARN MCP startup unavailable\nWARN Unknown model gpt-6.1-sol\n' })) as typeof invokeAgentHeadless,
          });
          assert.strictEqual(r.outcome, 'invoke_failed_not_cached', JSON.stringify(r));
          assert.strictEqual(r.error, terminal_error_excerpt
            ? `invoke 未完成（exitCode=1）：${terminal_error_excerpt}`
            : 'invoke 未完成（exitCode=1）；stderr 尾行（仅供排障、未必是原因）：WARN Unknown model gpt-6.1-sol',
            '主说明须来自结构化失败事实；无终态时 WARN 仅列作排障，有终态时不再附无关 WARN');
        }
      }),
  },
  {
    name: 'a7 runVisionCanaryProbe: 完成后清理 exit1 透传至原判卷及缓存，无关参数 WARN 不拦截有效答卷',
    run: () => withTmpAsync(async root => {
      const fw = setupCanaryFrameworkFixture(root);
      const stdout = JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
        result: 'TOP_LEFT_COLOR=red\nTOP_RIGHT_COLOR=blue\nBOTTOM_LEFT_COLOR=green\nBOTTOM_RIGHT_COLOR=yellow\nTEXT_TOKEN=MAISON7X3Q' }) + '\n';
      const r = await runVisionCanaryProbe({
        projectRoot: root, frameworkRoot: fw, manifest: baseManifest('claude'), answerKeyFn: () => FIXTURE_CANARY_KEY,
        invokeFn: (async () => ({ exitCode: 1, stdout, stderr: "error: unknown argument '--unrelated-warning'", command: 'fake',
          completion_observed: true, kill_attempted: true, lingering_pipe: true })) as typeof invokeAgentHeadless,
      });
      assert.strictEqual(r.outcome, 'valid_cached', JSON.stringify(r));
      assert.strictEqual(loadLocalConfig(root)?.vision?.canary?.verdict, 'tool_read');
    }),
  },
  {
    name: 'c7d2e9a4 runVisionCanaryProbe: 有效全对答卷 → valid_cached，写入 probe_version 且保留其余字段',
    run: () =>
      withTmpAsync(async (root) => {
        const fw = setupCanaryFrameworkFixture(root);
        writeLocalConfig(root, { schema_version: '1.0', agent_adapter: 'claude' });
        const r = await runVisionCanaryProbe({
          projectRoot: root,
          frameworkRoot: fw,
          manifest: baseManifest('claude'),
          invokeFn: (async () => ({
            exitCode: 0,
            stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'TOP_LEFT_COLOR=red\nTOP_RIGHT_COLOR=blue\nBOTTOM_LEFT_COLOR=green\nBOTTOM_RIGHT_COLOR=yellow\nTEXT_TOKEN=MAISON7X3Q' }) + '\n',
            stderr: '',
            command: 'fake',
          })) as typeof invokeAgentHeadless,
          // b7e4d2a9 Todo4：canned stdout 是固定卷答案——注入固定卷 key（生产默认随机卷）
          answerKeyFn: () => FIXTURE_CANARY_KEY,
        });
        assert.strictEqual(r.outcome, 'valid_cached', JSON.stringify(r));
        assert.strictEqual(r.verdict, 'tool_read');
        const canary = loadLocalConfig(root)?.vision?.canary;
        assert.strictEqual(canary?.verdict, 'tool_read');
        assert.strictEqual(canary?.probe_version, VISION_CANARY_PROBE_VERSION, '必须写入当前协议版本');
        assert.strictEqual(canary?.probed_via, 'goal');
        // plan d8c5f3a7 T1 回归：写盘必须带**本 run** 的 run_id（f6b2d9a4 已实现，此处钉死）。
        // 缺它 → 三轴 resolver 判不可采信 → 下一步就是 blind_safe（2026-07-24 事故起点）；
        // 且带上它之后，本 run 内后续消费（含 gate harness）才能复用这次实测。
        assert.strictEqual(canary?.run_id, baseManifest('claude').run_id, 'canary 须绑定本 run 身份');
        assert.strictEqual(
          canaryAdmissibleForRun(canary, { runId: baseManifest('claude').run_id }), true,
          '刚写盘的 canary 必须对本 run 可采信（写入与采信同口径）',
        );
        assert.strictEqual(
          canaryAdmissibleForRun(canary, { runId: 'another-run' }), false,
          'run_probed 不跨 run',
        );
        assert.strictEqual(loadLocalConfig(root)?.agent_adapter, 'claude', '既有字段保留');
      }),
  },
  {
    // rev5(codex P2)：invokeFn 抛异常（spawn/asset/config 层）→ 也归 invoke_failed_not_cached，
    // 不绕过 runner 的 stale-if-error LKG 二分；盘上既有 fresh 缓存原样无损（自然沿用）。
    name: 'c7d2e9a4/rev5 runVisionCanaryProbe: invokeFn 抛异常 → invoke_failed_not_cached，fresh LKG 缓存无损',
    run: () =>
      withTmpAsync(async (root) => {
        const fw = setupCanaryFrameworkFixture(root);
        const lkg = {
          adapter: 'claude',
          verdict: 'tool_read' as const,
          probed_at: new Date(Date.now() - 60_000).toISOString(),
          probed_via: 'goal' as const,
          probe_version: VISION_CANARY_PROBE_VERSION,
        };
        writeLocalConfig(root, { schema_version: '1.0', vision: { canary: lkg } });
        const r = await runVisionCanaryProbe({
          projectRoot: root,
          frameworkRoot: fw,
          manifest: baseManifest('claude'),
          invokeFn: (async () => {
            throw new Error('spawn EPERM (模拟强刷时环境异常)');
          }) as typeof invokeAgentHeadless,
        });
        assert.strictEqual(r.ran, true, '异常也算试跑过——须进 runner 的 LKG 二分而非通用跳过');
        assert.strictEqual(r.outcome, 'invoke_failed_not_cached', JSON.stringify(r));
        assert.match(r.error ?? '', /探测异常/);
        assert.deepStrictEqual(loadLocalConfig(root)?.vision?.canary, lkg, 'fresh last-known-good 必须原样无损');
      }),
  },
  {
    // prompt echo 穿透断言（codex 三轮 P2）：echo+尾部真答卷的最终 verdict 必须是 tool_read
    //（若 canonical 重组缺位，旧 classifier 会被 echo 里的 CANNOT_SEE_IMAGE 子串污染判 none）。
    name: 'c7d2e9a4 runVisionCanaryProbe: prompt echo + 尾部真答卷 → valid_cached 且 verdict=tool_read（穿透 classify）',
    run: () =>
      withTmpAsync(async (root) => {
        const fw = setupCanaryFrameworkFixture(root);
        const echo = buildCanaryPrompt('C:/tmp/vision-canary-x.png');
        const stdout = `${echo}\n\nTOP_LEFT_COLOR=red\nTOP_RIGHT_COLOR=blue\nBOTTOM_LEFT_COLOR=green\nBOTTOM_RIGHT_COLOR=yellow\nTEXT_TOKEN=MAISON7X3Q\n`;
        const r = await runVisionCanaryProbe({
          projectRoot: root,
          frameworkRoot: fw,
          manifest: baseManifest('claude'),
          invokeFn: (async () => ({ exitCode: 0, stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: stdout }) + '\n', stderr: '', command: 'fake' })) as typeof invokeAgentHeadless,
          answerKeyFn: () => FIXTURE_CANARY_KEY,
        });
        assert.strictEqual(r.outcome, 'valid_cached', JSON.stringify(r));
        assert.strictEqual(r.verdict, 'tool_read', 'echo 混排不得污染最终 verdict');
        assert.strictEqual(loadLocalConfig(root)?.vision?.canary?.verdict, 'tool_read');
      }),
  },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync(cases);
}

if (require.main === module) {
  void runAll().then((results) => {
    const failed = results.filter((r) => !r.ok);
    for (const r of results) {
      console.log(r.ok ? `PASS ${r.name}` : `FAIL ${r.name}: ${r.error}`);
    }
    process.exit(failed.length > 0 ? 1 : 0);
  });
}
