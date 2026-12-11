import { beginUnitCase } from '../utils/unit-cases';
import { resolveValidationOnlyEligibility } from '../../scripts/utils/goal-runner-phase';
import type { UnitCaseResult } from '../run-unit';

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

const cases: Array<{ name: string; run: () => void }> = [];

/** 登记用例（不执行）——runAll 统一遍历执行并捕获异常（标准模式，防假 PASS） */
function run(name: string, fn: () => void): void {
  cases.push({ name, run: fn });
}

export function runAll(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];


  // ---- t3 收口（plan t3 · adjudicated-repair-loop）：显式契约不回归断言 ----

  // ==========================================================================
  // plan b5f1d9c3 t1：resume 验证优先——deriveHaltValidationOnlyEligibility 反例矩阵
  // （7 条反例一律只断言“不进入 resumePostAgentPhases”（返回 null），不规定其后是否重新
  //  invoke agent——终态/人工 resume 契约本 change 不动）。
  // ==========================================================================
  const haltEv = (extra: Record<string, unknown>) => ({
    type: 'phase_halt', phase: 'testing', run_disposition: 'WAITING', ...extra,
  });
  const settledEv = (extra: Record<string, unknown>) => ({
    type: 'agent_process_settled', phase: 'testing', invoke_id: 'testing-i4', exit_code: 0, ...extra,
  });
  const harnessEndEv = (extra: Record<string, unknown>) => ({
    type: 'harness_end', phase: 'testing', invoke_id: 'testing-i4', exit_code: 0, ...extra,
  });
  // 正例基线：settled → harness_end → phase_halt(WAITING) →（run_end）→ resume 派生资格
  const baselineEvents = () => [
    settledEv({}),
    harnessEndEv({}),
    haltEv({}),
  ];

  run('b5f1d9c3 t1 正例：settled → harness_end → phase_halt(WAITING) → 派生 validation-only 资格', () => {
    const r = resolveValidationOnlyEligibility(baselineEvents(), { requireInterrupt: true });
    assert(!!r, '正例应派生资格');
    assert(r!.phase === 'testing' && r!.invoke_id === 'testing-i4', '应返回 halt phase + 原 invoke_id');
  });

  run('b5f1d9c3 t1 反例①：settled 之后出现 FAIL phase_verdict → 不派生', () => {
    const r = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      { type: 'phase_verdict', phase: 'testing', verdict: 'FAIL', action: 'halt' },
      haltEv({}),
    ], { requireInterrupt: true });
    assert(r === null, 'FAIL verdict 后不派生（不进入 resumePostAgentPhases）');
  });

  run('b5f1d9c3 t1 反例②：settled 之后出现更新的 agent_invoke_start → 不派生', () => {
    const r = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      haltEv({}),
      { type: 'agent_invoke_start', phase: 'testing', invoke_id: 'testing-i5' },
    ], { requireInterrupt: true });
    assert(r === null, '更新的 invoke_start 后不派生');
  });

  run('b5f1d9c3 t1 反例③：settled 带 timeout/kill → 不派生', () => {
    const r1 = resolveValidationOnlyEligibility([
      settledEv({ timed_out: true, kill_reason: 'agent_timeout' }),
      harnessEndEv({}),
      haltEv({}),
    ], { requireInterrupt: true });
    assert(r1 === null, 'timed_out settled 不派生');
    const r2 = resolveValidationOnlyEligibility([
      settledEv({ kill_reason: 'agent_timeout' }),
      harnessEndEv({}),
      haltEv({}),
    ], { requireInterrupt: true });
    assert(r2 === null, 'kill_reason=agent_timeout 不派生');
  });

  run('b5f1d9c3 t1 反例④：settled 缺 invoke_id → 不派生', () => {
    const r = resolveValidationOnlyEligibility([
      { type: 'agent_process_settled', phase: 'testing' },
      harnessEndEv({}),
      haltEv({}),
    ], { requireInterrupt: true });
    assert(r === null, '缺 invoke_id 的 settled 不派生');
  });

  run('b5f1d9c3 t1 反例⑤：halt 缺 run_disposition 投影 → 不派生', () => {
    const r = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      { type: 'phase_halt', phase: 'testing' }, // 无 run_disposition
    ], { requireInterrupt: true });
    assert(r === null, 'halt 缺投影不派生');
  });

  run('b5f1d9c3 t1 反例⑥：halt 投影为 TERMINAL / RECOVERY_PENDING → 不派生（终态语义不动）', () => {
    const r1 = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      haltEv({ run_disposition: 'TERMINAL' }),
    ], { requireInterrupt: true });
    assert(r1 === null, 'TERMINAL 投影不派生');
    const r2 = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      haltEv({ run_disposition: 'RECOVERY_PENDING' }),
    ], { requireInterrupt: true });
    assert(r2 === null, 'RECOVERY_PENDING 投影不派生');
  });

  run('b5f1d9c3 t1 反例⑦（review P1）：halt 之后出现更新的 backtrack/invalidated 窗口 → 不派生（新窗口优先）', () => {
    // request-only crash 组合：settled → harness → halt(WAITING) → resume → backtrack → 崩溃
    const r1 = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      haltEv({}),
      { type: 'phase_backtrack_requested', to_phase: 'coding' },
      { type: 'agent_invoke_start', phase: 'coding', invoke_id: 'coding-i5' },
    ], { requireInterrupt: true });
    assert(r1 === null, 'halt 后出现 backtrack 不派生（资格交给 applyInvalidationsToResume）');
    const r2 = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      haltEv({}),
      { type: 'phase_invalidated', phase: 'testing' },
    ], { requireInterrupt: true });
    assert(r2 === null, 'halt 后出现 invalidation 不派生');
    // 同一 halt 之前已有 backtrack 的历史窗口不受影响（本函数只看 halt 之后）
    const r3 = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
      { type: 'phase_backtrack_requested', to_phase: 'coding' },
      settledEv({ invoke_id: 'testing-i4' }),
      harnessEndEv({ invoke_id: 'testing-i4' }),
      haltEv({}),
    ], { requireInterrupt: true });
    assert(!!r3 && r3.invoke_id === 'testing-i4', 'halt 前的旧 backtrack 不影响（用最新 settled 身份）');
  });

  run('b5f1d9c3 t1 边界：同一 invoke 后无 harness_end → 不派生（窗口不完整）', () => {
    const r = resolveValidationOnlyEligibility([
      settledEv({}),
      haltEv({}), // 无 harness_end
    ], { requireInterrupt: true });
    assert(r === null, '缺 harness_end 不派生');
  });

  run('b5f1d9c3 t1 边界：harness_end 在不同 invoke（旧 invoke）→ 不派生', () => {
    const r = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({ invoke_id: 'testing-i3' }), // 不同 invoke
      haltEv({}),
    ], { requireInterrupt: true });
    assert(r === null, 'harness_end 必须属同一 invoke 才有效');
  });

  run('b5f1d9c3 t1 边界：最新执行事件是 invoke_start 而非 settled（request-only 崩溃）→ 不派生', () => {
    const r = resolveValidationOnlyEligibility([
      settledEv({ invoke_id: 'testing-i3' }),
      harnessEndEv({ invoke_id: 'testing-i3' }),
      { type: 'agent_invoke_start', phase: 'testing', invoke_id: 'testing-i4' },
      haltEv({}),
    ], { requireInterrupt: true });
    assert(r === null, '最新执行事件为 invoke_start 不派生（resume 重新 invoke agent，保留候选上下文）');
  });

  run('b5f1d9c3 t1 边界：无 phase_halt 事件 → 不派生', () => {
    const r = resolveValidationOnlyEligibility([
      settledEv({}),
      harnessEndEv({}),
    ], { requireInterrupt: true });
    assert(r === null, '无 halt 不派生');
  });

  run('b5f1d9c3 t1 边界：halt phase 无执行事件（0 事件后直接 halt）→ 不派生（缺 settled）', () => {
    const r = resolveValidationOnlyEligibility([
      haltEv({}), // 无任何执行事件
    ], { requireInterrupt: true });
    assert(r === null, '无 settled 不派生');
  });

  run('6fd6c8c1 S0：无 phase_halt、framework_bug 停机投影 + harness 边界 → 派生验证优先（同一判据，会话/后台共用）', () => {
    const events = [
      settledEv({}),
      harnessEndEv({}),
      { type: 'phase_verdict', phase: 'testing', invoke_id: 'testing-i4', verdict: 'FAIL', action: 'halt', run_disposition: 'WAITING', failure_kind: 'framework_bug' },
      { type: 'run_end', status: 'HALTED', run_disposition: 'WAITING' },
    ];
    const r = resolveValidationOnlyEligibility(events, { requireInterrupt: true });
    assert(!!r && r.phase === 'testing' && r.invoke_id === 'testing-i4', '非 phase_halt 形状也应派生');
    const session = require('../../scripts/utils/session-execution-handoff').sessionValidationOnlyEligibility;
    const reportEvents = [
      { type: 'phase_start', phase: 'testing', handoff_request: { sha256: 'abc' } },
      { type: 'agent_invoke_end', phase: 'testing', invoke_id: 's-i1', status: 'failed', handoff_report: { request_sha256: 'abc' } },
    ];
    assert(JSON.stringify(session(reportEvents)) === JSON.stringify({ phase: 'testing', invoke_id: 's-i1' }), '会话报告与后台共用同一资格判据');
    assert(session([...reportEvents, { type: 'phase_verdict', phase: 'testing', verdict: 'FAIL', action: 'advance' }]) === null,
      '会话路径同样不得把产品裁决当停机投影');
  });

  // 标准执行模式：逐条执行并捕获异常（不可只登记 ok:true——那是假 PASS）
  for (const c of cases) {
    const endUnitCase = beginUnitCase(c.name);
    if (!endUnitCase) continue;
    try {
      c.run();
      results.push({ name: c.name, ok: true });
    } catch (err) {
      results.push({ name: c.name, ok: false, error: (err as Error).message });
    } finally { endUnitCase(); }
  }
  return results;
}

if (require.main === module) {
  const results = runAll();
  const failed = results.filter((r) => !r.ok);
  for (const r of results) {
    console.log(r.ok ? `PASS ${r.name}` : `FAIL ${r.name}: ${r.error}`);
  }
  process.exit(failed.length > 0 ? 1 : 0);
}
