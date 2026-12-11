import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// blocked-capability-projection.unit.test.ts — plan c8e5b3f1 t2
//
// blocked capability 可诊断投影 + mismatch 因果归因 + next_action + assess + merged-report。
// 核心不变式：blocked 仍是 pre-check fact、不产 CheckResult；本批只把已有事实投影到
// readiness_signals / next_action / assess / merged-report 出口，不重构领域模型。

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertCapabilityConsumption,
  capabilityResolutionChecks,
  collectBlockedCapabilityFacts,
  resolveCapabilityReport,
  type CapabilityResolution,
} from '../../scripts/utils/capability-resolution';
import {
  deriveSummaryVerdictLattice,
  resolveEffectiveVerdict,
} from '../../scripts/utils/quality-axes';
import { resolveVerdictFromChecks } from '../../scripts/utils/report-generator';
import type { CheckResult, ScriptReport } from '../../scripts/utils/types';
import type { UnitCaseResult } from '../run-unit';

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');

function assert(cond: unknown, msg: string): void { if (!cond) throw new Error(msg); }


function chk(id: string, status: 'PASS' | 'FAIL' | 'WARN' | 'SKIP', severity = 'BLOCKER'): CheckResult {
  return { id, category: 'structure', description: id, severity: severity as CheckResult['severity'], status, details: '' };
}

/** 构造一个 blocked capability（含 derive.requirement absent attempt，detail 带 requirement 专属话术）。 */
function mkBlockedCap(
  id: string,
  axis: CapabilityResolution['axis'],
  opts: { detail?: string; requirementSrc?: boolean } = {},
): CapabilityResolution {
  const detail = opts.requirementSrc === false
    ? 'derive.codebase 不可解'
    : (opts.detail ?? 'requirement 来源缺失：fidelity-intent-init --feature <f> --requirement "<文本>"（或 --requirement-file <path>）');
  return {
    id,
    axis,
    active: true,
    state: 'blocked',
    on_missing: 'fail',
    applicability_provider_id: null,
    applicability_dependencies: [],
    inputs: [{
      id: 'requirement',
      state: 'absent',
      selected_source: null,
      selected_source_fingerprint: null,
      attempts: [{
        kind: 'derive',
        source: 'derive.requirement',
        state: 'absent',
        dependencies: [],
        ...(detail ? { detail } : {}),
      }],
    }],
  };
}

function mkScriptReport(over: Partial<ScriptReport> = {}): ScriptReport {
  return {
    phase: 'spec',
    feature: 'demo',
    timestamp: 't',
    project_root: '/tmp',
    assurance: 'blocked',
    capability_resolutions: [],
    capability_resolution_contract_fingerprint: null,
    checks: [],
    summary: { total: 0, pass: 0, fail: 0, warn: 0, skip: 0, blockers: 0, verdict: 'PASS' },
    ...over,
  };
}

/** 归因统一走共享生产实现 deriveSummaryVerdictLattice（不抄算法——review F1：测试须测生产接线）。 */
function attribution(checks: CheckResult[], capReport?: { capabilities: CapabilityResolution[] }, phase = 'spec') {
  const lattice = deriveSummaryVerdictLattice(checks, { phase, visualApplicable: false, assetApplicable: false }, capReport);
  const legacy = resolveVerdictFromChecks(checks);
  return {
    pre: lattice.pre_projection_verdict,
    post: lattice.projected_verdict,
    legacy,
    hasBlocked: lattice.has_blocked,
    isMismatch: lattice.projected_verdict !== legacy && lattice.pre_projection_verdict !== legacy,
  };
}


interface Case { name: string; run: () => void }
const cases: Case[] = [
  // ---- 契约零变化 ----
  {
    name: 't2 契约零变化：blocked 能力产 0 条 CheckResult，assertCapabilityConsumption 行为不变',
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 't2-contract-'));
      fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ active_workflow: 'spec-driven' }));
      try {
        fs.mkdirSync(path.join(root, 'doc', 'features'), { recursive: true });
        // 当前 UT 合同缺处理对象时，保留能力缺口。
        const report = resolveCapabilityReport({ frameworkRoot: FRAMEWORK_ROOT, projectRoot: root, feature: 'demo', phase: 'ut', track: 'full' });
        const blocked = report.capabilities.filter((c) => c.active && c.state === 'blocked');
        assert(blocked.length > 0, '须有 blocked 能力');
        const checks = capabilityResolutionChecks(report);
        assert(checks.length === report.capabilities.filter(capability => capability.state === 'resolved').length, '只有可用能力产出检查');
        assert(checks.every((c) => c.id !== blocked[0]!.id), 'blocked 能力不得产 CheckResult');
        assertCapabilityConsumption(report, checks); // 不抛错
        // checks 数量 / blocker / fail / legacy verdict 由既有 legacy 派生（resolveVerdictFromChecks）
        // 承载，本批未触碰；此处确认 projection 不产生额外 check 面。
        assert(collectBlockedCapabilityFacts(report).length === blocked.length, 'blocked 事实逐个可提取');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  // ---- 因果归因四例 ----
  {
    name: 't2 因果(a)：functional blocked，pre===legacy → 不报 mismatch',
    run: () => {
      const a = attribution([chk('some_functional_pass', 'PASS')], { capabilities: [mkBlockedCap('capability_spec_requirement', 'functional')] });
      assert(a.pre === 'PASS' && a.legacy === 'PASS', `pre=${a.pre} legacy=${a.legacy}`);
      assert(a.post === 'INCOMPLETE', `post=${a.post}`);
      assert(a.isMismatch === false, 'pre===legacy → 不报 mismatch');
    },
  },
  {
    name: 't2 因果(b)：visual/asset blocked，post 靠钳制到 INCOMPLETE → 不报 mismatch（锁 post 含钳制，走生产投影）',
    run: () => {
      for (const axis of ['visual', 'asset'] as const) {
        const a = attribution([chk('some_functional_pass', 'PASS')], { capabilities: [mkBlockedCap(`cap_${axis}`, axis)] });
        assert(a.pre === 'PASS', `axis=${axis} pre=${a.pre}（投影前 visual/asset 不阻断）`);
        assert(a.post === 'INCOMPLETE', `axis=${axis} post=${a.post}（须靠 hasBlocked 顶层钳制——若非钳制 post 会是 PASS）`);
        assert(a.legacy === 'PASS', `axis=${axis} legacy=${a.legacy}`);
        assert(a.isMismatch === false, `axis=${axis} 不报 mismatch`);
      }
    },
  },
  {
    name: 't2 因果(F1 review)：硬 FAIL + functional blocked 同在 → axis 与 projected 均保持 FAIL（capability 投影不得覆盖既有 FAIL）',
    run: () => {
      // BLOCKER FAIL（ut 缺 acceptance 类）让 functional 轴 FAIL；functional blocked capability 投影
      // 不得把 axis FAIL 覆盖成 UNVERIFIED（否则顶层 FAIL / axis UNVERIFIED 分裂）。
      const lattice = deriveSummaryVerdictLattice(
        [chk('some_hard_fail', 'FAIL', 'BLOCKER')],
        { phase: 'spec', visualApplicable: false, assetApplicable: false },
        { capabilities: [mkBlockedCap('capability_spec_requirement', 'functional')] },
      );
      assert(lattice.pre_projection_verdict === 'FAIL', `pre=${lattice.pre_projection_verdict}`);
      assert(lattice.projected_verdict === 'FAIL', `projected=${lattice.projected_verdict}（axis FAIL 保留，不得降 INCOMPLETE）`);
      assert(lattice.quality_axes.functional.verdict === 'FAIL', `functional axis=${lattice.quality_axes.functional.verdict}（必须保持 FAIL）`);
      assert(lattice.has_blocked === true, 'has_blocked 仍 true（blocked 存在）');
      const legacy = resolveVerdictFromChecks([chk('some_hard_fail', 'FAIL', 'BLOCKER')]);
      assert(lattice.projected_verdict === legacy, 'projected===legacy（无分裂）');
    },
  },
  {
    name: 't2 因果(F1 review)：resolveEffectiveVerdict 纯函数五组合——更严侧/post 更宽/pre!==legacy/无差异/post===legacy 但 pre!==legacy',
    run: () => {
      // (1) pre===legacy && post 更严（PASS→INCOMPLETE，capability 合法收紧）→ verdict=INCOMPLETE，不报 mismatch
      let r = resolveEffectiveVerdict({ pre: 'PASS', post: 'INCOMPLETE', legacy: 'PASS' });
      assert(r.verdict === 'INCOMPLETE' && r.mismatch === false, `1: ${JSON.stringify(r)}`);
      // (2) post 更宽（FAIL+blocked：post=INCOMPLETE < legacy=FAIL）→ 更严侧取 FAIL，不报 mismatch
      r = resolveEffectiveVerdict({ pre: 'FAIL', post: 'INCOMPLETE', legacy: 'FAIL' });
      assert(r.verdict === 'FAIL' && r.mismatch === false, `2: ${JSON.stringify(r)}`);
      // (3) pre!==legacy（独立派生缺陷）→ 报 mismatch，verdict 取更严侧
      r = resolveEffectiveVerdict({ pre: 'INCOMPLETE', post: 'INCOMPLETE', legacy: 'PASS' });
      assert(r.verdict === 'INCOMPLETE' && r.mismatch === true, `3: ${JSON.stringify(r)}`);
      // (4) 无差异 → verdict=legacy，不报 mismatch
      r = resolveEffectiveVerdict({ pre: 'PASS', post: 'PASS', legacy: 'PASS' });
      assert(r.verdict === 'PASS' && r.mismatch === false, `4: ${JSON.stringify(r)}`);
      // (5) review：post===legacy 但 pre!==legacy（pre=PASS/post=INCOMPLETE/legacy=INCOMPLETE）→ 仍报 mismatch
      r = resolveEffectiveVerdict({ pre: 'PASS', post: 'INCOMPLETE', legacy: 'INCOMPLETE' });
      assert(r.verdict === 'INCOMPLETE' && r.mismatch === true, `5: ${JSON.stringify(r)}`);
    },
  },
  {
    name: 't2 因果(c)：blocked + 独立投影缺陷，pre!==legacy → 仍报 mismatch',
    run: () => {
      // functional 轴 0 executed（仅 evidence check）→ pre=INCOMPLETE（functional UNVERIFIED 阻断）；
      // legacy 无 BLOCKER FAIL → PASS。pre!==legacy = 独立派生缺陷，blocked 在场也照报。
      const a = attribution(
        [chk('device_test_pass_ok', 'PASS')],
        { capabilities: [mkBlockedCap('capability_spec_requirement', 'functional')] },
      );
      assert(a.pre === 'INCOMPLETE' && a.legacy === 'PASS', `pre=${a.pre} legacy=${a.legacy}`);
      assert(a.isMismatch === true, 'pre!==legacy 的真派生缺陷仍报 mismatch');
    },
  },
  {
    name: 't2 因果(d)：无 blocked 的人造 mismatch，pre!==legacy → 照报',
    run: () => {
      const a = attribution([chk('device_test_pass_ok', 'PASS')], undefined);
      assert(a.pre === 'INCOMPLETE' && a.legacy === 'PASS', `pre=${a.pre} legacy=${a.legacy}`);
      assert(a.isMismatch === true, '无 blocked 的独立 mismatch 照报');
    },
  },
];

export function runAll(): UnitCaseResult[] {
  return cases.map((c) => {
    const endUnitCase = beginUnitCase(`blocked-capability-projection: ${c.name}`);
    if (!endUnitCase) return discoveryResult(`blocked-capability-projection: ${c.name}`);
    try { c.run(); return { name: `blocked-capability-projection: ${c.name}`, ok: true }; }
    catch (err) { return { name: `blocked-capability-projection: ${c.name}`, ok: false, error: (err as Error).stack ?? (err as Error).message }; } finally { endUnitCase(); }
  });
}
