import { beginUnitCase } from '../utils/unit-cases';
// ============================================================================
// verifier-plan.unit.test.ts — verifier 适用性解析矩阵（plan a9d4e7c2 T1 / d2f7a9c4）
// ============================================================================
import * as fs from 'fs';
import * as path from 'path';

import { canProduceVerifierRequest, resolveVerifierPlan, workflowVerifierPrompt } from '../../scripts/utils/verifier-plan';
// V1（plan 7b3e9a15）：生产接线——真实 policy → 真实 plan → 真实 Step 4 装配 → 真实 writer。
import { writeRunSummaryBase } from '../../harness-runner';
import { assembleAIPrompt } from '../../scripts/utils/report-generator';
import { makeVerifierProject, reportsDirOf, rmDir } from '../utils/verifier-project-fixture';
import { CHECK_NOT_APPLICABLE_MARKER, type CheckResult, type Phase, type ScriptReport } from '../../scripts/utils/types';
// D1 归因回退用**生产实现**（runner 唯一的"失败归因：xxx"解析器），不在测试里复刻正则。
import { extractFailureClassification as parseFailureClassificationFromDetails } from '../../harness-runner';
import { resolveEvidencePolicy, type RuntimeContext, type RuntimeMode } from '../../scripts/utils/runtime-policy';
import { loadWorkflowSpec } from '../../workflow-loader';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

const FRAMEWORK_SOURCE_ROOT = path.resolve(__dirname, '..', '..', '..');
const WORKFLOW_NAME = 'spec-driven';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function ctx(mode: RuntimeMode, phase: string): RuntimeContext {
  return {
    mode,
    adapter: 'claude',
    phase,
    workflow: 'spec-driven',
    can_prompt_user: mode === 'interactive',
    can_collect_usage: false,
  };
}

/** 与生产同源：policy 一律经 resolveEvidencePolicy 求解，测试里不手搓 policy。 */
function planFor(opts: {
  phase: string;
  track: 'full';
  mode: RuntimeMode;
  balanced?: boolean;
  workflowPrompt?: string | null;
  phaseDisabledByProfile?: boolean;
}) {
  const spec = loadWorkflowSpec(FRAMEWORK_SOURCE_ROOT, WORKFLOW_NAME);
  const policy = resolveEvidencePolicy(
    opts.track,
    ctx(opts.mode, opts.phase),
    opts.balanced ? { evidence_profile: 'balanced' } : null,
  );
  return resolveVerifierPlan({
    phase: opts.phase,
    track: opts.track,
    runtimeMode: opts.mode,
    policy,
    workflowVerifierPrompt:
      opts.workflowPrompt === undefined ? workflowVerifierPrompt(spec, opts.phase) : opts.workflowPrompt,
    phaseDisabledByProfile: opts.phaseDisabledByProfile ?? false,
  });
}

// --------------------------------------------------------------------------
// 1. lite 全链零 verifier —— 含 lite×goal（生产路由矛盾的收口点）
// --------------------------------------------------------------------------

// --------------------------------------------------------------------------
// 2. workflow 未声明 = 不适用（缺席即为零，不得 fallback 造模板）
// --------------------------------------------------------------------------
function case2_workflowSilenceMeansNotApplicable(): void {
  const spec = loadWorkflowSpec(FRAMEWORK_SOURCE_ROOT, WORKFLOW_NAME);
  // 真实数据：change / exit / 全部 global phase 都没有 verifier_prompt。
  for (const phase of ['change', 'exit', 'catalog', 'glossary', 'docs', 'init']) {
    assert(
      workflowVerifierPrompt(spec, phase) === null,
      `构造性前提：${phase} 在 workflow 里不应声明 verifier_prompt`,
    );
  }
  const plan = planFor({ phase: 'catalog', track: 'full', mode: 'interactive' });
  assert(plan.mode === 'disabled', `未声明的 phase 必须 disabled，实得 ${plan.mode}`);
  assert(plan.reason === 'workflow_capability_absent', `实得 reason=${plan.reason}`);
  assert(plan.verifier_prompt === null, '未声明时不得凭空给出一个模板路径');

  // 未知 phase / 空 spec 同样是"不适用"，不是崩栈也不是默认启用。
  assert(workflowVerifierPrompt(spec, 'no-such-phase') === null, '未知 phase 应为 null');
  assert(workflowVerifierPrompt(null, 'spec') === null, 'spec 不可用时应为 null');
}

// --------------------------------------------------------------------------
// 3. full 启用；balanced 档按保留集分流
// --------------------------------------------------------------------------
function case3_fullEnabledAndBalancedSplit(): void {
  for (const phase of ['spec', 'plan', 'coding', 'ut']) {
    const plan = planFor({ phase, track: 'full', mode: 'interactive' });
    assert(plan.mode === 'enabled', `full×${phase} 应 enabled，实得 ${plan.mode}/${plan.reason}`);
    assert(plan.reason === 'policy_required', `实得 reason=${plan.reason}`);
    assert(Boolean(plan.verifier_prompt), 'enabled 必须带出 workflow 声明的模板路径');
  }
  for (const name of ['spec-driven', 'obligation-driven']) {
    const standard = loadWorkflowSpec(FRAMEWORK_SOURCE_ROOT, name);
    for (const phase of ['review', 'testing']) {
      assert(workflowVerifierPrompt(standard, phase) === null, `${name} only uses the normal ${phase} responsibility`);
      const custom = { ...standard, artifacts: standard.artifacts?.map(artifact => artifact.id === phase
        ? { ...artifact, verifier_prompt: `prompts/verify-${phase}.md` } : artifact) };
      const explicit = planFor({ phase, track: 'full', mode: 'interactive', workflowPrompt: workflowVerifierPrompt(custom, phase) });
      assert(explicit.mode === 'enabled' && explicit.reason === 'policy_required', `explicit workflow activates ${phase} independently`);
    }
  }
  // balanced：保留集内仍 required，集外 off（零产物，但不是"缺失"）。
  assert(planFor({ phase: 'spec', track: 'full', mode: 'interactive', balanced: true }).mode === 'enabled', 'balanced 保留 spec');
  assert(planFor({ phase: 'coding', track: 'full', mode: 'interactive', balanced: true }).mode === 'enabled', 'balanced 保留 coding');
  const off = planFor({ phase: 'ut', track: 'full', mode: 'interactive', balanced: true });
  assert(off.mode === 'disabled' && off.reason === 'policy_off', `balanced×ut 应 policy_off，实得 ${off.mode}/${off.reason}`);
}

// --------------------------------------------------------------------------
// 4. 三种运行模式下的适用性一致
// --------------------------------------------------------------------------
function case4_modeAgnostic(): void {
  for (const mode of ['interactive', 'goal', 'headless'] as RuntimeMode[]) {
    const plan = planFor({ phase: 'spec', track: 'full', mode });
    assert(plan.mode === 'enabled' && plan.reason === 'policy_required',
      `${mode} 应启用相同核验义务，实得 ${plan.mode}/${plan.reason}`);
  }
}

// --------------------------------------------------------------------------
// 5. profile 禁用 phase 优先于一切
// --------------------------------------------------------------------------
function case5_profileDisabledWins(): void {
  const plan = planFor({
    phase: 'coding',
    track: 'full',
    mode: 'interactive',
    phaseDisabledByProfile: true,
  });
  assert(plan.mode === 'disabled', `profile 禁用时必须 disabled，实得 ${plan.mode}`);
  assert(plan.reason === 'phase_disabled_by_profile', `实得 reason=${plan.reason}`);
}

// ---------------------------------------------------------------------------
// ⑦ D1（plan 3a7f9c12）：request 生产资格——脚本非 PASS 时的窄放行
// ---------------------------------------------------------------------------

type EligibilityCheck = { id: string; status: string; severity?: string; failure_kind?: string; details?: string; affected_files?: string[]; structured?: unknown };

const BLOCKER_FAIL = (id: string, extra: Partial<EligibilityCheck> = {}): EligibilityCheck =>
  ({ id, status: 'FAIL', severity: 'BLOCKER', ...extra });
const BLOCKER_PASS = (id: string): EligibilityCheck => ({ id, status: 'PASS', severity: 'BLOCKER' });

function eligibility(over: Partial<Parameters<typeof canProduceVerifierRequest>[0]>) {
  return canProduceVerifierRequest({
    planMode: 'enabled',
    phase: 'review',
    scriptVerdict: 'FAIL',
    checks: [],
    reportValidity: 'PASS',
    hasBlockedCapability: false,
    // 归因回退用**生产实现**（runner 的 extractFailureClassification），不复刻正则。
    parseClassificationFromDetails: parseFailureClassificationFromDetails,
    ...over,
  });
}

function case7_d1RequestEligibility(): void {
  assert(!eligibility({ planMode: 'disabled', scriptVerdict: 'PASS' }).allowed, 'disabled cannot create another verification capability');
  assert(eligibility({ scriptVerdict: 'PASS', checks: [BLOCKER_PASS('demo')] }).kind === 'normal', 'actual PASS retains the enabled verification path');
  const product = BLOCKER_FAIL('actual_product_assertion', { details: 'src/app.ts:7 当前完成页缺少已开卡断言', affected_files: ['src/app.ts'], failure_kind: 'code_regression' });
  const framework = BLOCKER_FAIL('compile_provider', { details: '工具连接不可用', affected_files: ['src/app.ts'], failure_kind: 'framework_bug' });
  for (const phase of ['spec', 'plan', 'coding', 'review', 'ut', 'testing']) {
    const plain = eligibility({ phase, checks: [product] });
    assert(plain.allowed && plain.kind === 'repair_diagnosis' && plain.diagnosticCheckIds.includes(product.id), `${phase}: actual readable work cannot be hidden by a phase name`);
    const mixed = eligibility({ phase, checks: [product, framework], hasBlockedCapability: true, reportValidity: 'FAIL' });
    assert(mixed.allowed, `${phase}: an unrelated provider/report gap cannot hide the available product object`);
    assert(product.status === 'FAIL' && framework.status === 'FAIL', 'diagnosis never signs any raw FAIL or missing tool as passed');
  }
  assert(!eligibility({ checks: [{ ...product, affected_files: [] }] }).allowed, 'missing actual source/test objects cannot create a diagnostic request');
  assert(!eligibility({ checks: [BLOCKER_FAIL('actual_product_assertion')] }).allowed, 'a bare check ID is not readable evidence');
  assert(!eligibility({ checks: [framework], hasBlockedCapability: true }).allowed, 'a pure unavailable provider needs its own recovery, not objectless independent work');
  assert(!eligibility({ checks: [{ id: 'device_unavailable', status: 'SKIP', severity: 'BLOCKER' }] }).allowed, 'an unexecuted mandatory check cannot invent a current product fact');
  assert(!eligibility({ checks: [], scriptVerdict: 'INCOMPLETE', reportValidity: 'UNVERIFIED' }).allowed, 'unknown remains unknown');
  const unexecuted = { id: 'device_pending', status: 'SKIP', severity: 'BLOCKER' };
  assert(eligibility({ checks: [product, unexecuted] }).allowed, 'available work can be reviewed while an independent mandatory check remains unexecuted');
  assert(unexecuted.status === 'SKIP', 'issuing diagnosis cannot turn the unexecuted check into evidence');
  const marked = { ...unexecuted, structured: { applicability: CHECK_NOT_APPLICABLE_MARKER } };
  assert(eligibility({ checks: [product, marked] }).allowed, 'true nonapplicability still does not hide the actual defect');
}

// --------------------------------------------------------------------------
// 8. V1（plan 7b3e9a15 S0/D1）：goal×balanced 的 policy 一路走到落盘产物
// --------------------------------------------------------------------------
// 生产接线要求（§6）：真实 `resolveEvidencePolicy` → 真实 `resolveVerifierPlan` → **真实
// Step 4 门控**（`canProduceVerifierRequest`，与生产 harness-runner.ts 的
// `resolveVerifierRequestEligibility` 同一实现）→ 放行时以**真实 `assembleAIPrompt`** 落盘
// ai-prompt.md → 真实已导出的 `writeRunSummaryBase`。
//
// 为什么必须带上 Step 4：`issueVerifierRequest` 在读不到 ai-prompt.md 时直接 `return null`
// （writer 自身不生成 prompt）。空目录直调 writer 时 spec 侧也会零产物，review 侧的"全部
// 缺席"就只证明了目录是空的——与 policy 无关。故断言顺序固定为「先证 Step 4 被 policy
// 关闭，再证产物缺席」。
const HARNESS_ROOT = path.resolve(__dirname, '..', '..');

function v1ScriptReport(feature: string, phase: string, projectRoot: string): ScriptReport {
  const checks: CheckResult[] = [
    { id: 'demo_ok', category: 'structure', description: 'demo', severity: 'BLOCKER', status: 'PASS', details: 'ok' },
  ];
  return {
    phase: phase as Phase,
    feature,
    timestamp: new Date().toISOString(),
    project_root: projectRoot,
    assurance: 'full',
    capability_resolutions: [],
    capability_resolution_contract_fingerprint: null,
    checks,
    summary: { total: 1, pass: 1, fail: 0, warn: 0, skip: 0, blockers: 0, verdict: 'PASS' },
  };
}

function case8_goalBalancedProductionWiring(): void {
  const spec = loadWorkflowSpec(FRAMEWORK_SOURCE_ROOT, WORKFLOW_NAME);
  const balancedCfg = { evidence_profile: 'balanced' };

  for (const [phase, expectIssued] of [['review', false], ['testing', false], ['ut', false], ['spec', true]] as const) {
    const { root } = makeVerifierProject({ evidenceProfile: 'balanced' });
    try {
      const policy = resolveEvidencePolicy('full', ctx('goal', phase), balancedCfg);
      const plan = resolveVerifierPlan({
        phase,
        track: 'full',
        runtimeMode: 'goal',
        policy,
        workflowVerifierPrompt: workflowVerifierPrompt(spec, phase),
        phaseDisabledByProfile: false,
      });
      const report = v1ScriptReport('demo', phase, root);
      // 生产 Step 4 的同一门控（harness-runner.ts:1168 / :1878 都只是它的包装调用点）。
      const gate = canProduceVerifierRequest({
        planMode: plan.mode,
        phase,
        scriptVerdict: report.summary.verdict,
        checks: report.checks,
        reportValidity: 'PASS',
        hasBlockedCapability: false,
        parseClassificationFromDetails: parseFailureClassificationFromDetails,
      });

      if (expectIssued) {
        assert(policy.verifier === 'required', `spec 在保留集内应 required，实得 ${policy.verifier}`);
        assert(plan.mode === 'enabled', `spec×goal×balanced 应 enabled，实得 ${plan.mode}/${plan.reason}`);
        assert(plan.reason === 'policy_required', `实得 reason=${plan.reason}`);
        assert(gate.allowed, `Step 4 门控须放行，实得 ${JSON.stringify(gate)}`);
      } else {
        assert(policy.verifier === 'off', `goal×balanced×${phase} 的 verifier 应 off，实得 ${policy.verifier}`);
        assert(plan.mode === 'disabled', `实得 ${plan.mode}/${plan.reason}`);
        assert(plan.reason === (phase === 'ut' ? 'policy_off' : 'workflow_capability_absent'), `实得 reason=${plan.reason}`);
        assert(!gate.allowed, `Step 4 门控必须因 plan disabled 拒绝装配，实得 ${JSON.stringify(gate)}`);
      }

      const dir = reportsDirOf(root, 'demo', phase);
      fs.mkdirSync(dir, { recursive: true });
      // Step 4：门控放行才装配（与生产 harness-runner.ts:1169–1210 同形）。
      if (gate.allowed) {
        assembleAIPrompt(
          HARNESS_ROOT,
          root,
          phase as Phase,
          'demo',
          [],
          '{"checks":[]}',
          'rule: {}',
          undefined,
          undefined,
          FRAMEWORK_SOURCE_ROOT,
          { verifierPromptRel: plan.verifier_prompt ?? undefined },
        );
      }
      const promptOnDisk = fs.existsSync(path.join(dir, 'ai-prompt.md'));
      assert(promptOnDisk === expectIssued, `ai-prompt.md 在盘上=${promptOnDisk}，期望 ${expectIssued}`);

      const summary = writeRunSummaryBase(root, report, FRAMEWORK_SOURCE_ROOT, { verifierPlan: plan });
      for (const field of ['verifier_subject_id', 'verifier_request', 'verifier_report', 'ai_prompt'] as const) {
        const present = Boolean((summary as unknown as Record<string, unknown>)[field]);
        assert(
          present === expectIssued,
          `${phase}: summary.${field} 在场=${present}，期望 ${expectIssued}（next_action=${summary.next_action}）`,
        );
      }
    } finally {
      rmDir(root);
    }
  }
}

const CASES: Array<{ name: string; fn: () => void }> = [{ name: '② workflow 未声明 verifier_prompt = 不适用，不得 fallback 造模板', fn: case2_workflowSilenceMeansNotApplicable },
  { name: 'P2 C actual test-strength facts can reach independent verification without washing other FAIL or inventing a test object', fn: () => {
    const check = { id: 'coding_existing_test_preserved', severity: 'BLOCKER', status: 'FAIL', details: 'tests/value.test.ts：actual assertion change', affected_files: ['tests/value.test.ts'] };
    const base = { phase: 'coding', checks: [check, BLOCKER_FAIL('coding_compile')], hasBlockedCapability: true };
    const result = eligibility(base);
    assert(result.allowed && result.kind === 'repair_diagnosis' && result.diagnosticCheckIds.length === 1, 'independent readable test facts cannot be hidden by unrelated compile/environment gaps');
    assert(check.status === 'FAIL' && base.checks[1].status === 'FAIL', 'eligibility cannot rewrite original failure truth');
    assert(!eligibility({ ...base, checks: [{ ...check, affected_files: [] }] }).allowed, 'missing actual test objects cannot create a diagnostic request');
    assert(!eligibility({ ...base, checks: [BLOCKER_FAIL('coding_compile')] }).allowed, 'unrelated product failures are not a test-strength qualification');
    assert(!eligibility({ ...base, planMode: 'disabled' }).allowed, 'a disabled verifier cannot be silently invented');
    assert(eligibility({ ...base, scriptVerdict: 'INCOMPLETE' }).allowed, 'unexecuted independent tools stay incomplete while readable strength facts may be checked');
  } },
  { name: '③ 两份标准流程只为适用阶段启用核验，自定义声明仍按 policy', fn: case3_fullEnabledAndBalancedSplit },
  { name: '④ 三模式同判', fn: case4_modeAgnostic },
  { name: '⑤ profile 禁用 phase 优先于 policy', fn: case5_profileDisabledWins },
  { name: 'P3 当前真实对象与共同repair决定独核资格；纯环境/无对象/未执行仍不造证据', fn: case7_d1RequestEligibility },
  { name: '⑧ V1（B05）：goal×balanced 经真实 policy→plan→Step 4 装配→writer，review 零产物/spec 全在场', fn: case8_goalBalancedProductionWiring },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  const results: UnitCaseResult[] = [];
  for (const c of CASES) {
    const endUnitCase = beginUnitCase(c.name);
    if (!endUnitCase) continue;
    try {
      c.fn();
      results.push({ name: c.name, ok: true });
    } catch (err) {
      results.push({ name: c.name, ok: false, error: (err as Error).message });
    } finally { endUnitCase(); }
  }
  return results;
}
