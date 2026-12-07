import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// verify-feature-completion.unit.test.ts — t8 完成凭证生成与唯一验证入口
//
// 覆盖面（openspec goal-runner delta + codex 终审剧本）：
//   clean_pass 违例拒生成 / VALID roundtrip / 原件篡改 INVALID / 手工伪造(假 aggregate)
//   INVALID / 世界后变(artifact 改动 → 义务 uncovered·更晚 HALTED run → blocking) / supersedes 豁免。

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { clearFrameworkConfigCache, featureFilePath, receiptDirPath, resolveFeatureArtifact } from '../../config';
import {
  FEATURE_COMPLETION_FILENAME,
  classifyCleanPassIssues,
  collectCleanPassIssues,
  hasPendingHumanReview,
  resolvePhaseRunIds,
  readCurrentDispositionInput,
  readCurrentCheckObservation,
  readReusableCheckResult,
} from '../../scripts/utils/verify-feature-completion';
import { seedLegacyFeatureCompletion } from '../utils/legacy-phase-completion-fixture';
import { resolveCurrentDisposition } from '../../scripts/utils/check-disposition';
import {
  seedCleanCompletionChain,
  writeFeatureArtifact,
  writePhaseReceipt,
  writePhaseSummary,
  writeRunEvents as seedWriteRunEvents,
} from '../utils/completion-chain-seed';
import { assessFeature, assessmentReasons } from '../../scripts/utils/feature-assessment';
import { inferLegacyProjectRoot, isInsideProjectRoot, resolveDependencyPath } from '../../scripts/utils/project-relative-path';
import type { UnitCaseResult } from '../run-unit';
import type { Phase } from '../../scripts/utils/types';
import {
  resolvePhaseEvidenceManifest,
  writePhaseEvidenceManifest,
} from '../../scripts/utils/phase-evidence-manifest';
import { computeRunRequirementSha } from '../../scripts/utils/fidelity-shared';

const FEATURE = 'completion-fixture';
const CHAIN = ['spec', 'plan'];
const FIXED_NOW = () => new Date('2026-07-13T00:00:00.000Z');

function mkProject(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-completion-'));
  clearFrameworkConfigCache();
  return root;
}

// 造场景的四个 writer 与 seedCleanChain 已提到 tests/utils/completion-chain-seed.ts
// （plan 2d6b4f83 mg1：唯一实现，MG 跨层链共用）；此处只做绑定 FEATURE 的薄委托。
function writeArtifact(root: string, name: string, content: string): void {
  writeFeatureArtifact(root, FEATURE, name, content);
}

function writeSummary(root: string, phase: string, verdict: string): void {
  writePhaseSummary(root, FEATURE, phase, verdict);
}

function writeLegacySummary(root: string, phase: string, verdict: string): void {
  const p = path.join(receiptDirPath(root, FEATURE, phase), 'reports', 'summary.json');
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify({ schema_version: '1.0', verdict }), 'utf-8');
}

function writeReceipt(root: string, phase: string): void {
  writePhaseReceipt(root, FEATURE, phase);
}

function writeRunEvents(root: string, runId: string, events: Array<Record<string, unknown>>): void {
  // run 出生契约：夹具事件缺 run_start 时补首条（3.0.0 口径）；落盘走
  // tests/utils/completion-chain-seed 唯一实现（同步落 manifest，见其注释）。
  const normalized = events.some((event) => event.type === 'run_start')
    ? events
    : [{ ts: '2026-07-13T23:59:00.000Z', type: 'run_start', chain: CHAIN }, ...events];
  seedWriteRunEvents(root, FEATURE, runId, normalized);
}

/** 全链干净现场——复用 completion-chain-seed，保留主干共享夹具契约。 */
function seedCleanChain(
  root: string,
  opts?: { chain?: string[]; invocations?: boolean; beforeClosure?: (root: string) => void },
): void {
  seedCleanCompletionChain({
    projectRoot: root, feature: FEATURE, chain: opts?.chain ?? CHAIN, now: FIXED_NOW,
    invocations: opts?.invocations, beforeClosure: opts?.beforeClosure,
  });
}

// ---------------- plan a3f7c1d9 V4–V6 夹具：P0 acceptance + native v1 信封 trace + device-test-evidence ----------------
const CHAIN_T = ['spec', 'plan', 'testing'];
const P0_ACCEPTANCE = [
  'schema_version: "1.0"',
  `feature: ${FEATURE}`,
  'flows: { f: { screens: [a, b] } }',
  'criteria:',
  '  - id: AC-1',
  '    priority: P0',
  '    ut_layer: device',
  '    linked_flow: f',
].join('\n') + '\n';
/** 只需过 dispatchHylyreResult（schema_version + result_protocol + environment + cases[]），不必是完整 golden */
const V1_TRACE = {
  schema_version: '0.4-p0', result_protocol: 'hylyre.step-outcome/1',
  environment: { trace_schema_version: '0.4-p0', result_protocol: 'hylyre.step-outcome/1', selector_engine: 'fixture' },
  cases: [], tool_calls: [],
};
const LEGACY_TRACE = { schema_version: '0.3-p0', feature: FEATURE, cases: [] };

function writeNativeRuntimeEvidence(
  root: string,
  over?: { trace?: unknown; traceAbs?: string; doc?: Record<string, unknown> },
): void {
  const reportsDir = path.join(receiptDirPath(root, FEATURE, 'testing'), 'reports');
  const traceAbs = over?.traceAbs ?? path.join(reportsDir, 'hylyre', 'trace.json');
  fs.mkdirSync(path.dirname(traceAbs), { recursive: true });
  fs.writeFileSync(traceAbs, JSON.stringify(over?.trace ?? V1_TRACE, null, 2) + '\n', 'utf-8');
  const cryptoM = require('crypto') as typeof import('crypto');
  const traceSha = cryptoM.createHash('sha256').update(fs.readFileSync(traceAbs)).digest('hex');
  const doc: Record<string, unknown> = {
    schema_version: '1.1', goal_run_id: 'RUN1', attempt_id: 'i4',
    device_target: { serial: 'dev-1', target_kind: 'physical', session_id: null },
    hap_sha256_full: 'a'.repeat(64), install_executed: true, install_ok: true,
    trace_path: traceAbs, run_failure_kind: null, written_at: '2026-07-12T23:03:40.000Z', cases: [],
    artifact_binding: {
      test_plan_path: 'testing/test-plan.md', test_plan_sha256: 'b'.repeat(64),
      derived_plan_path: 'testing/derived-plan.json', derived_plan_sha256: 'c'.repeat(64),
      trace_path: traceAbs, trace_sha256: traceSha,
    },
    ...over?.doc,
  };
  fs.mkdirSync(reportsDir, { recursive: true });
  fs.writeFileSync(path.join(reportsDir, 'device-test-evidence.json'), JSON.stringify(doc, null, 2) + '\n', 'utf-8');
}

function runDirAbs(root: string, runId: string): string {
  return featureFilePath(root, FEATURE, path.join('goal-runs', runId));
}

function generate(root: string, over?: Partial<Parameters<typeof seedLegacyFeatureCompletion>[0]>) {
  return seedLegacyFeatureCompletion({
    projectRoot: root, feature: FEATURE, chain: CHAIN,
    workflowTrack: 'full', runId: 'RUN1', runDirAbs: runDirAbs(root, 'RUN1'),
    phaseRunIds: {}, now: FIXED_NOW, ...over,
  });
}

/** plan b2d7f4e9：唯一评估入口 assessFeature；VALID = complete，其余一律 INVALID（记录 / 义务 / blocking 由 assessment 细分）。 */
function verify(root: string, over?: { expectedChain?: string[]; expectedTrack?: string; feature?: string }) {
  const assessment = assessFeature(root, over?.feature ?? FEATURE, {
    expectedChain: over?.expectedChain ?? CHAIN, expectedTrack: over?.expectedTrack ?? 'full',
  });
  return { verdict: assessment.complete ? 'VALID' : 'INVALID', reasons: assessmentReasons(assessment), assessment };
}

interface Case { name: string; run: () => void }

const cases: Case[] = [
  { name: 'b2d7f4e9 t4: recorded dependency paths relocate by the recorded legacy root only (read side)', run() {
    const root = mkProject();
    const old = 'C:\\gen\\real-chain-X';
    const scope = { obligations: [{ basis: [{ dependencies: [
      { path: 'D:\\elsewhere\\src\\a.ets' },
      { path: `${old}\\doc\\features\\demo\\acceptance.yaml` },
    ] }] }] };
    const legacy = inferLegacyProjectRoot(root, scope);
    assert.equal(legacy, old, '旧根应取自含 features 段的记录路径');
    assert.equal(inferLegacyProjectRoot(root, scope), legacy, '同一记录重复推断结果一致');
    assert.equal(resolveDependencyPath(root, `${old}\\doc\\features\\demo\\acceptance.yaml`, legacy), path.resolve(root, 'doc/features/demo/acceptance.yaml'));
    assert.equal(resolveDependencyPath(root, 'c:/GEN/real-chain-x/src/a.ets', legacy), path.resolve(root, 'src/a.ets'), '盘符路径大小写不敏感、两种分隔符都认');
    assert.equal(resolveDependencyPath(root, 'D:\\elsewhere\\src\\a.ets', legacy), 'D:\\elsewhere\\src\\a.ets', '不在旧根下的路径原样返回（调用方照旧判越界 stale）');
    assert.equal(resolveDependencyPath(root, `${old}\\..\\escape.ets`, legacy), path.resolve(root, '..', 'escape.ets'), '重定位不放行越界');
    assert(!isInsideProjectRoot(root, resolveDependencyPath(root, `${old}\\..\\escape.ets`, legacy)));
    const inside = path.join(root, 'doc', 'x.yaml');
    assert.equal(resolveDependencyPath(root, inside, legacy), inside, '已在当前根内的路径原样');
    assert.equal(resolveDependencyPath(root, 'doc/x.yaml'), path.resolve(root, 'doc/x.yaml'), '相对路径按当前根拼');
    assert.equal(inferLegacyProjectRoot(root, { obligations: [{ basis: [{ dependencies: [{ path: 'D:\\elsewhere\\src\\a.ets' }] }] }] }), undefined, '没有 features 段就不猜');
    fs.rmSync(root, { recursive: true, force: true });
  } },
  { name: 'b2d7f4e9 t4 (codex r1 P2-4): a legacy root that itself contains the features_dir segment is located by existence, not first match', run() {
    const root = mkProject();
    const old = 'D:\\archives\\doc\\features\\host';
    fs.mkdirSync(path.join(root, 'doc', 'features', 'demo'), { recursive: true });
    fs.writeFileSync(path.join(root, 'doc', 'features', 'demo', 'acceptance.yaml'), 'x: 1\n');
    fs.writeFileSync(path.join(root, 'doc', 'features', 'demo', 'contracts.yaml'), 'x: 1\n');
    const scope = { obligations: [{ basis: [{ dependencies: [
      { path: `${old}\\doc\\features\\demo\\acceptance.yaml` },
      { path: `${old}\\doc\\features\\demo\\contracts.yaml` },
    ] }] }] };
    const legacy = inferLegacyProjectRoot(root, scope);
    assert.equal(legacy, old, '重复 features 段：应取重定位后依赖在当前工程内存在最多的候选旧根');
    assert.equal(resolveDependencyPath(root, `${old}\\doc\\features\\demo\\acceptance.yaml`, legacy), path.resolve(root, 'doc/features/demo/acceptance.yaml'));
    // 候选都重定位不到存在文件 = 并列不可判 → 不猜（如实 stale）
    const unknown = { obligations: [{ basis: [{ dependencies: [{ path: `${old}\\doc\\features\\gone\\acceptance.yaml` }] }] }] };
    assert.equal(inferLegacyProjectRoot(root, unknown), undefined, '多个候选且不可判时不得取第一个');
    fs.rmSync(root, { recursive: true, force: true });
  } },
  { name: 'candidate execution scope cannot mint a legacy completion without frozen birth', run() {
    const root = mkProject(); seedCleanChain(root);
    assert.throws(() => generate(root, { executionScope: {} as import('../../scripts/utils/execution-scope').ExecutionScope }), /候选不能替代真实出生范围/);
  } },
  {
    name: 'clean_pass：verdict/档位钳制拒生成；legacy waiver 与账本待复核均只留审计',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      writeSummary(root, 'plan', 'FAIL');
      assert.throws(() => generate(root), /verdict_pass/);
      writeSummary(root, 'plan', 'PASS');

      const waiver = featureFilePath(root, FEATURE, 'testing/skip-waivers.yaml');
      fs.mkdirSync(path.dirname(waiver), { recursive: true });
      fs.writeFileSync(waiver, 'waivers:\n  - tc_id: TC-1\n', 'utf-8');
      assert.doesNotThrow(() => generate(root));
      fs.rmSync(waiver);

      // 档位钳制仍阻断，但投影为 needs_fix/capability 路径而非 needs_human。
      assert.strictEqual(
        collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN, fidelityCapped: true })
          .some((i) => i.condition === 'no_fidelity_cap'),
        true,
      );

      // codex 收口刀定向回归②：历史 must_review 行只出现在报告中，不得控制终态/生成——
      // 跨 run 累积账本曾把 45 条旧待复核永久压在 clean-pass 上（旧行不可消解）。
      const mdPath = featureFilePath(root, FEATURE, 'spec/headless-assumptions.md');
      fs.writeFileSync(mdPath, '| # | Gate | 决议 |\n|---|---|---|\n| 1 | x | y |\n', 'utf-8');
      assert.strictEqual(
        collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN })
          .some((i) => i.condition === 'no_pending_must_review'),
        false,
        '账本 must_review 不得再产生 clean-pass issue',
      );
      assert.doesNotThrow(() => generate(root), '账本待复核不得阻断 completion 生成');
    },
  },
  {
    name: 'flow_contract 缺 receipt 不进 clean_pass；P0 runtime fidelity 改为机器证据硬门',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      // 带 P0 device flow 的 acceptance：flow_contract 人签已退役，runtime 机器证据仍为硬义务。
      writeArtifact(root, 'acceptance.yaml', [
        'flows:',
        '  main:',
        '    screens: [a, b]',
        'criteria:',
        '  - id: AC-1',
        '    priority: P0',
        '    ut_layer: device',
        '    linked_flow: main',
      ].join('\n'));
      const issues = collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T });
      assert.strictEqual(
        issues.some((i) => i.condition === 'flow_contract_receipt'),
        false,
        'flow_contract 缺 receipt 不得再产生 clean_pass issue——保留 WARN 提醒、删除签不出来的强制手续',
      );
      assert.strictEqual(
        issues.some((i) => i.condition === 'runtime_step_evidence'),
        true,
        'P0 runtime fidelity 机器证据缺失必须阻断',
      );
    },
  },
  {
    name: 'codex 收口刀定向回归①：run 终态分类按实际执行切片——下游未跑不得判 needs_fix（宿主 PARTIAL 误报形态）',
    run: () => {
      const root = mkProject();
      seedCleanChain(root); // 只闭环 spec+plan
      // 实际切片（本 run 跑过的部分）：干净——needsFix/needsHuman 双 false
      const sliced = classifyCleanPassIssues(
        collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN }),
      );
      assert.strictEqual(sliced.needsFix, false, `实际切片不得 needs_fix：${JSON.stringify(sliced)}`);
      // 全链视角（含从未执行的 coding）：lineage missing → needs_fix——这正是宿主
      // run 20260815T093217Z-42d1bc 被误投 PARTIAL 的形态；终态分类必须用实际切片。
      const fullChain = classifyCleanPassIssues(
        collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: [...CHAIN, 'coding'] }),
      );
      assert.strictEqual(fullChain.needsFix, true, '未执行下游按全链算必产 needs_fix（对照组）');
    },
  },
  {
    name: 'roundtrip：干净现场生成 → verify=VALID；原件在 runner-owned run 目录',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      const { originalAbs } = generate(root);
      assert.ok(originalAbs.includes('goal-runs'));
      const v = verify(root);
      assert.strictEqual(v.verdict, 'VALID', v.reasons.join('；'));
    },
  },
  {
    name: 'unit producer lineage: real family tools share the unit attempt; absent execution and unsuccessful run remain invalid',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      const events = [
        { ts: '2026-07-12T23:00:00.000Z', type: 'run_start', chain: CHAIN },
        { ts: '2026-07-12T23:00:10.000Z', type: 'agent_invoke_start', phase: 'work-unit-author', invoke_id: 'work-unit-author-i7' },
        { ts: '2026-07-12T23:00:20.000Z', type: 'agent_invoke_end', phase: 'work-unit-author', invoke_id: 'work-unit-author-i7', exit_code: 0 },
        ...CHAIN.flatMap((phase, index) => [
          { ts: `2026-07-12T23:0${index + 1}:00.000Z`, type: 'harness_start', phase, invoke_id: `${phase}-i7` },
          { ts: `2026-07-12T23:0${index + 1}:30.000Z`, type: 'harness_end', phase, invoke_id: `${phase}-i7`, exit_code: 0, timed_out: false },
        ]),
        { ts: '2026-07-12T23:30:00.000Z', type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' },
      ];
      writeRunEvents(root, 'RUN1', events);
      const actual = resolvePhaseRunIds(root, FEATURE, CHAIN);
      assert.deepStrictEqual(actual.attempts, { spec: 'i7', plan: 'i7' }, 'actual tools retain the original unit invocation ordinal');
      generate(root, { phaseRunIds: actual.runIds, phaseAttempts: actual.attempts });
      const valid = verify(root);
      assert.strictEqual(valid.verdict, 'VALID', valid.reasons.join('；'));
      writeRunEvents(root, 'RUN1', events.filter(event => !event.type.startsWith('harness_')));
      const noFamily = verify(root);
      assert.strictEqual(noFamily.verdict, 'INVALID', 'a unit author alone does not prove execution of any particular check family');
      assert(noFamily.reasons.some(reason => reason.includes('从未执行')), 'the execution guard itself must reject the absent family');
      writeRunEvents(root, 'RUN1', events.map(event => event.type === 'run_end' ? { ...event, status: 'HALTED' } : event));
      const failedRun = verify(root);
      assert.strictEqual(failedRun.verdict, 'INVALID', 'actual tools cannot turn an unsuccessful run into clean completion lineage');
      assert(failedRun.reasons.some(reason => reason.includes('HALTED')), 'the unsuccessful terminal must remain the actual rejection');
      writeRunEvents(root, 'RUN1', events.filter(event => event.type !== 'run_end'));
      assert.strictEqual(verify(root).verdict, 'INVALID', 'a run without a terminal original remains incomplete');
    },
  },
  {
    name: 'run 血缘核验（codex 六轮 P0-4 复现）：引用 run 无 phase_start → INVALID；run_end 非成功态 → INVALID',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      // 攻击 A：RUN1 只有 run_start（无 phase_start）——旧实现判 VALID
      writeRunEvents(root, 'RUN1', [{ ts: '2026-07-12T23:00:00.000Z', type: 'run_start', chain: CHAIN }]);
      generate(root);
      let v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID', '无 phase_start 血缘=伪造');
      assert.ok(v.reasons.some((r) => r.includes('phase_start') || r.includes('从未执行')));
      // 攻击 B：有 phase_start 但 run_end=HALTED（非成功态不得作 clean 血缘）
      writeRunEvents(root, 'RUN1', [
        { ts: '2026-07-12T23:00:00.000Z', type: 'run_start', chain: CHAIN },
        ...CHAIN.map((phase, i) => ({ ts: `2026-07-12T23:0${i + 1}:00.000Z`, type: 'phase_start', phase })),
        { ts: '2026-07-12T23:30:00.000Z', type: 'run_end', status: 'HALTED' },
      ]);
      generate(root);
      v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID');
      assert.ok(v.reasons.some((r) => r.includes('HALTED') || r.includes('非成功态')));
      // 攻击 C（codex 七轮 P0-1）：有 phase_start 但 run_end **缺失**（崩溃/中断/截断）
      writeRunEvents(root, 'RUN1', [
        { ts: '2026-07-12T23:00:00.000Z', type: 'run_start', chain: CHAIN },
        ...CHAIN.map((phase, i) => ({ ts: `2026-07-12T23:0${i + 1}:00.000Z`, type: 'phase_start', phase })),
      ]);
      generate(root);
      v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID', 'run_end 缺失=未终局不得完成');
      assert.ok(v.reasons.some((r) => r.includes('无 run_end')));
    },
  },
  {
    name: 'P0 device flow 无机器运行时证据：clean_pass needs_fix；legacy runtime receipt 无放行权',
    run: () => {
      const root = mkProject();
      writeArtifact(root, 'acceptance.yaml', [
        'schema_version: "1.0"',
        `feature: ${FEATURE}`,
        'flows: { f: { screens: [a, b] } }',
        'criteria:',
        '  - id: AC-1',
        '    priority: P0',
        '    ut_layer: device',
        '    linked_flow: f',
      ].join('\n'));
      const issues = collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T });
      const rt = issues.find((i) => i.condition === 'runtime_step_evidence');
      assert.ok(rt, '有 P0 device flow 必产 runtime_step_evidence 违例');
      assert.strictEqual(rt!.kind, 'needs_fix');
      assert.strictEqual(classifyCleanPassIssues(issues).needsFix, true);
      assert.strictEqual(classifyCleanPassIssues(issues).needsHuman, false);
      // 任意空文件不得解除。
      const evPath = featureFilePath(root, FEATURE, path.join('testing', 'reports', '20260713', 'runtime-step-evidence.json'));
      fs.mkdirSync(path.dirname(evPath), { recursive: true });
      fs.writeFileSync(evPath, '{}', 'utf-8');
      assert.ok(
        collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T }).some((i) => i.condition === 'runtime_step_evidence'),
        '空文件不得解除质量义务',
      );
      // 即便放入历史 runtime_fidelity_attestation receipt，它也只是 legacy 文件，不再改写机器结论。
      const legacyRuntimeReceipt = featureFilePath(root, FEATURE, path.join('testing', 'runtime-fidelity.receipt.json'));
      fs.mkdirSync(path.dirname(legacyRuntimeReceipt), { recursive: true });
      fs.writeFileSync(legacyRuntimeReceipt, '{"legacy":true}\n', 'utf-8');
      assert.ok(
        collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T }).some((i) => i.condition === 'runtime_step_evidence'),
        'legacy receipt 不得解除机器证据缺失',
      );
    },
  },
  // ---------------- plan a3f7c1d9 D2：完成侧按 trace 协议三态分派（V4–V7）----------------
  {
    name: 'V4 正例：P0 device flow + native v1 trace + artifact_binding + testing manifest 冻结 → 无 runtime_step_evidence；generate 成功、verify VALID（首个 P0 需求干净完成正例）',
    run: () => {
      const root = mkProject();
      seedCleanChain(root, {
        chain: CHAIN_T, invocations: true,
        beforeClosure: (r) => { writeArtifact(r, 'acceptance.yaml', P0_ACCEPTANCE); writeNativeRuntimeEvidence(r); },
      });
      const issues = collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T });
      assert.strictEqual(
        issues.length, 0,
        `native v1 证据在场且被 manifest 冻结时不得有任何 clean-pass issue：${issues.map((i) => `[${i.phase}] ${i.condition}: ${i.detail}`).join('；')}`,
      );
      const { runIds, attempts } = resolvePhaseRunIds(root, FEATURE, CHAIN_T);
      assert.strictEqual(attempts.testing, 'i4', 'testing attempt 推导');
      generate(root, { chain: CHAIN_T, phaseRunIds: runIds, phaseAttempts: attempts });
      const v = verify(root, { expectedChain: CHAIN_T });
      assert.strictEqual(v.verdict, 'VALID', v.reasons.join('；'));
    },
  },
  {
    name: 'current gate facts do not demand the previous completion manifest to bind new runtime evidence, while completion still requires it',
    run: () => {
      const root = mkProject();
      seedCleanChain(root, { chain: CHAIN_T, invocations: true,
        beforeClosure: r => { writeArtifact(r, 'acceptance.yaml', P0_ACCEPTANCE); writeNativeRuntimeEvidence(r); } });
      const reports = path.join(receiptDirPath(root, FEATURE, 'testing'), 'reports');
      const evidenceFile = path.join(reports, 'device-test-evidence.json');
      const evidence = JSON.parse(fs.readFileSync(evidenceFile, 'utf8'));
      const nextTrace = path.join(reports, 'new-runtime-trace.json');
      fs.copyFileSync(evidence.trace_path, nextTrace); evidence.trace_path = nextTrace;
      fs.writeFileSync(evidenceFile, JSON.stringify(evidence));
      const summary = JSON.parse(fs.readFileSync(path.join(reports, 'summary.json'), 'utf8'));
      assert(summary.closure_commit, '前提：旧closed summary/commit仍在场');
      const checks = [{ id: 'current_native_run', status: 'PASS', severity: 'BLOCKER' }];
      const current = resolveCurrentDisposition(readCurrentDispositionInput({ projectRoot: root, feature: FEATURE, chain: CHAIN_T,
        currentResults: [{ phase: 'testing', summary, checks }] }));
      assert(!current.completionBlocking.some(problem => problem.id === 'runtime_step_evidence'));
      const gap = resolveCurrentDisposition(readCurrentDispositionInput({ projectRoot: root, feature: FEATURE, chain: CHAIN_T,
        currentResults: [{ phase: 'testing', summary, checks: [...checks,
          { id: 'required_native_execution', status: 'SKIP', severity: 'BLOCKER', failure_kind: 'framework_bug' }] }] }));
      assert(gap.completionBlocking.some(problem => problem.id === 'required_check_conclusion'));
      const bindingGap = collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T }).find(issue => issue.condition === 'runtime_step_evidence');
      assert(bindingGap, '完成时仍须发布本轮运行产物绑定');
      assert.equal(bindingGap.action, 'verify', '真实运行输入已有，只须重建框架索引');
      fs.rmSync(evidenceFile);
      assert(fs.existsSync(nextTrace), '前提：native trace仍在，仅当前运行证据索引缺失');
      const missingFacts = resolveCurrentDisposition(readCurrentDispositionInput({ projectRoot: root, feature: FEATURE, chain: CHAIN_T,
        currentResults: [{ phase: 'testing', summary, checks }] }));
      const missingInput = missingFacts.completionBlocking.find(problem => problem.id === 'runtime_step_evidence');
      assert(missingInput, '当前gate缺运行证据索引不能伪装成仅待发布manifest');
      assert.equal(missingInput.action, 'verify', '缺当前机器运行证据索引须由原producer补取，不交作者编造产品修复或观测');
      assert.equal(missingInput.owner, 'testing');
      assert.match(missingInput.detail, /device-test-evidence\.json 缺失或不可解析/);
      assert.equal(missingFacts.completionEligible, false, '缺索引仍阻断完成，不能借PASS头或旧closed summary解除');
    },
  },
  {
    name: 'CR-011 check selection notices a missing, restored or replaced device receipt without rechecking other phases',
    run: () => {
      const root = mkProject();
      try {
        seedCleanChain(root, { chain: CHAIN_T, invocations: true,
          beforeClosure: r => {
            writeArtifact(r, 'acceptance.yaml', P0_ACCEPTANCE);
            writeNativeRuntimeEvidence(r);
            fs.writeFileSync(featureFilePath(r, FEATURE, 'testing/reports/script-report.json'), JSON.stringify({
              checks: [{ id: 'device_test_evidence', status: 'PASS', severity: 'BLOCKER' }],
            }));
          } });
        const testing = { projectRoot: root, feature: FEATURE, runId: 'RUN1', phase: 'testing' };
        const observation = () => readCurrentCheckObservation(testing);
        const evidenceFile = featureFilePath(root, FEATURE, 'testing/reports/device-test-evidence.json');
        const evidenceKey = path.relative(root, evidenceFile).split(path.sep).join('/');
        const original = fs.readFileSync(evidenceFile, 'utf8');
        const runEvents = fs.readFileSync(path.join(runDirAbs(root, 'RUN1'), 'events.jsonl'), 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
        const recordReturn = (inputs: ReturnType<typeof observation>['inputs']) => {
          writeRunEvents(root, 'RUN1', [
            ...runEvents.slice(0, -1),
            { type: 'harness_start', phase: 'testing', invoke_id: 'testing-i4' },
            { type: 'harness_end', phase: 'testing', invoke_id: 'testing-i4', exit_code: 0, timed_out: false, related_input_snapshot: inputs },
            runEvents.at(-1),
          ]);
        };
        const passInputs = observation().inputs;
        recordReturn(passInputs);
        assert.equal(observation().changed, false);
        assert(!collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T }).length);
        assert(readReusableCheckResult(testing), 'the original result is actually reusable before the receipt changes');
        fs.rmSync(evidenceFile);
        const missing = observation();
        assert.equal(missing.returned, true);
        assert.equal(missing.changed, true);
        assert.equal(missing.inputs[evidenceKey].exists, false);
        assert.equal(readReusableCheckResult(testing), null);
        recordReturn(missing.inputs);
        fs.writeFileSync(evidenceFile, 'null');
        const appeared = observation();
        assert.equal(appeared.changed, true);
        assert.equal(appeared.inputs[evidenceKey].exists, true);
        assert(collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T }).some(issue =>
          issue.condition === 'runtime_step_evidence' && issue.owner === 'testing' && issue.detail.includes('缺少有效 trace_path')));
        recordReturn(passInputs);
        fs.writeFileSync(evidenceFile, JSON.stringify({ ...JSON.parse(original), attempt_id: 'other-attempt' }));
        assert.equal(observation().changed, true);
        assert.equal(readReusableCheckResult(testing), null);
        assert(!readCurrentCheckObservation({ ...testing, phase: 'spec' }).inputs[evidenceKey]);
        fs.writeFileSync(evidenceFile, original);
        assert.equal(observation().changed, false, 'the same qualified result can still be reused after publication');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  },
  {
    name: 'V5 反例：attempt_id 改 → 不匹配；manifest 不含 trace → 未绑定；缺 artifact_binding → 文案；legacy_unsupported 且无 runtime_fidelity → 文案',
    run: () => {
      const runtimeIssue = (seed: (r: string) => void): string => {
        const root = mkProject();
        seedCleanChain(root, { chain: CHAIN_T, invocations: true, beforeClosure: (r) => { writeArtifact(r, 'acceptance.yaml', P0_ACCEPTANCE); seed(r); } });
        const hit = collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T }).find((i) => i.condition === 'runtime_step_evidence');
        assert.ok(hit, '须产生 runtime_step_evidence 违例');
        assert.strictEqual(hit!.kind, 'needs_fix');
        return hit!.detail;
      };
      assert.match(runtimeIssue((r) => writeNativeRuntimeEvidence(r, { doc: { attempt_id: 'i9' } })), /attempt_id 不匹配/);
      assert.match(
        runtimeIssue((r) => writeNativeRuntimeEvidence(r, { traceAbs: path.join(r, 'elsewhere', 'trace.json') })),
        /未绑定 runtime 产物/,
        'trace 不在 reports 目录 → manifest 不冻结 → 未绑定',
      );
      assert.match(runtimeIssue((r) => writeNativeRuntimeEvidence(r, { doc: { artifact_binding: undefined } })), /缺 artifact_binding/);
      assert.match(runtimeIssue((r) => writeNativeRuntimeEvidence(r, { trace: LEGACY_TRACE })), /既无 native v1 trace 也无 legacy runtime_fidelity/);
    },
  },
  {
    name: 'V6 三态：v1 trace + doc 含 runtime_fidelity → 只走 native（无 issue）；unsupported trace + runtime_fidelity → 仍 needs_fix 不回落；legacy_unsupported + runtime_fidelity → legacy 分支',
    run: () => {
      // 结构完整的 legacy runtime_fidelity（provider 四字段、bindings 十字段、一条完整 checkpoint）——
      // 证明 unsupported 分支的 needs_fix 不是因为字段缺失，而是 trace 协议不可判别/混装本身。
      const legacyFidelity = {
        schema_version: '1.0',
        provider: { id: 'hylyre', version: '0.4.0', collector: 'hylyre-runtime-telemetry', collector_version: '0.4.0' },
        bindings: {
          feature: FEATURE, goal_run_id: 'RUN1', attempt_id: 'i4', device_session_id: 'sess-1',
          acceptance_sha256: 'd'.repeat(64), test_plan_sha256: 'b'.repeat(64), derived_plan_sha256: 'c'.repeat(64),
          hap_sha256_full: 'a'.repeat(64), testing_source_aggregate: 'e'.repeat(64), trace_sha256: 'f'.repeat(64),
        },
        checkpoints: [{
          acceptance_id: 'AC-1', flow_id: 'f', case_id: 'TC-1', step_index: 0, action_kind: 'tap',
          declared_target_element_id: 'btn_open',
          actual_hit: { stable_node_id: 'node#btn_open', bounds: [0, 0, 100, 40] },
          pre_screen: { declared_screen_id: 'a', signature_sha256: '1'.repeat(64), observed_element_ids: ['btn_open'] },
          post_screen: { declared_screen_id: 'b', signature_sha256: '2'.repeat(64), observed_element_ids: ['title_b'] },
          required_observations: [{ element_id: 'title_b', present: true }],
          forbidden_observations: [{ element_id: 'err_toast', present: false }],
          outcome: 'passed',
        }],
      };
      const issuesFor = (seed: (r: string) => void) => {
        const root = mkProject();
        seedCleanChain(root, { chain: CHAIN_T, invocations: true, beforeClosure: (r) => { writeArtifact(r, 'acceptance.yaml', P0_ACCEPTANCE); seed(r); } });
        return collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN_T }).filter((i) => i.condition === 'runtime_step_evidence');
      };
      // v1 + runtime_fidelity（legacy 重算必不过：sha 均为占位）→ native 分支不看它 → 无 issue
      assert.deepStrictEqual(issuesFor((r) => writeNativeRuntimeEvidence(r, { doc: { runtime_fidelity: legacyFidelity } })), [], 'v1 只走 native');
      // unsupported：缺 schema_version / 混装（legacy 版本却声明 result_protocol）→ 即使带 runtime_fidelity 也不回落
      for (const trace of [{ cases: [] }, { schema_version: '0.3-p0', result_protocol: 'hylyre.step-outcome/1', cases: [] }]) {
        const hits = issuesFor((r) => writeNativeRuntimeEvidence(r, { trace, doc: { runtime_fidelity: legacyFidelity } }));
        assert.strictEqual(hits.length, 1, `unsupported trace 须 needs_fix：${JSON.stringify(trace)}`);
        assert.strictEqual(hits[0].kind, 'needs_fix', 'unsupported 是 needs_fix，不是 needs_human');
        assert.match(hits[0].detail, /trace 协议不可判别\/混装/, '结构完整的 runtime_fidelity 也不回落 legacy');
      }
      // legacy_unsupported + runtime_fidelity → 原 legacy 校验（过渡）：不是 native/unsupported 文案，而是 legacy 重算的失败原因
      const legacyHits = issuesFor((r) => writeNativeRuntimeEvidence(r, { trace: LEGACY_TRACE, doc: { runtime_fidelity: legacyFidelity } }));
      assert.strictEqual(legacyHits.length, 1);
      assert.doesNotMatch(legacyHits[0].detail, /既无 native|不可判别|缺 artifact_binding/);
      assert.match(legacyHits[0].detail, /runtime fidelity|trace/, `legacy 分支文案：${legacyHits[0].detail}`);
    },
  },
  {
    name: 'needs_fix vs needs_human 分类（codex 七轮 P1-2）：verdict FAIL/血缘 stale=needs_fix，不投影 AWAITING',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      writeSummary(root, 'plan', 'FAIL');
      const issues = collectCleanPassIssues({ projectRoot: root, feature: FEATURE, chain: CHAIN });
      const cls = classifyCleanPassIssues(issues);
      assert.strictEqual(cls.needsFix, true);
      assert.strictEqual(cls.needsHuman, false, 'verdict FAIL 是 needs_fix，不封顶 AWAITING');
      assert.strictEqual(hasPendingHumanReview({ projectRoot: root, feature: FEATURE, chain: CHAIN }), false);
    },
  },
  {
    name: 'attempt 事件对账（codex 九轮 P1 复现）：改写 attempt+同步投影哈希 → INVALID；schema 守卫缺字段 INVALID 不抛异常',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      const { originalAbs } = generate(root);
      // 攻击：改 attempt 为 forged-i999 并同步投影哈希
      const doc = JSON.parse(fs.readFileSync(originalAbs, 'utf-8'));
      doc.phases[0].attempt = 'forged-i999';
      const text = JSON.stringify(doc, null, 2) + '\n';
      fs.writeFileSync(originalAbs, text, 'utf-8');
      const cryptoM = require('crypto') as typeof import('crypto');
      fs.writeFileSync(featureFilePath(root, FEATURE, FEATURE_COMPLETION_FILENAME), JSON.stringify({
        schema_version: '1.1',
        original_path: path.relative(root, originalAbs).split(path.sep).join('/'),
        original_sha256: cryptoM.createHash('sha256').update(text, 'utf-8').digest('hex'),
      }), 'utf-8');
      let v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID', 'attempt 改写须 INVALID');
      assert.ok(v.reasons.some((r) => r.includes('attempt')));
      // schema 守卫：删 artifact_hashes / supersedes → INVALID（不抛异常）
      for (const missing of ['artifact_hashes', 'supersedes'] as const) {
        const bad = JSON.parse(text);
        delete bad[missing];
        const badText = JSON.stringify(bad, null, 2) + '\n';
        fs.writeFileSync(originalAbs, badText, 'utf-8');
        fs.writeFileSync(featureFilePath(root, FEATURE, FEATURE_COMPLETION_FILENAME), JSON.stringify({
          schema_version: '1.1',
          original_path: path.relative(root, originalAbs).split(path.sep).join('/'),
          original_sha256: cryptoM.createHash('sha256').update(badText, 'utf-8').digest('hex'),
        }), 'utf-8');
        v = verify(root);
        assert.strictEqual(v.verdict, 'INVALID', `缺 ${missing} 须 INVALID 而非抛异常`);
      }
      // track 对账：expectedTrack 失配 → INVALID
      generate(root);
      v = verify(root, { expectedTrack: 'lite' });
      assert.strictEqual(v.verdict, 'INVALID');
      assert.ok(v.reasons.some((r) => r.includes('workflow_track')));
    },
  },
  {
    name: 'attempt 三态（codex 十轮 P1 复现）：合法 i<N> 正向 roundtrip VALID；malformed invoke_id 不退化 null → 验证 INVALID/生成拒产；expectedTrack 缺失 INVALID',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      // 正向：事件含合法 invocation 序数 → 生产两侧（resolvePhaseRunIds→generate→verify）闭环
      writeRunEvents(root, 'RUN1', [
        { ts: '2026-07-12T23:00:00.000Z', type: 'run_start', chain: CHAIN },
        ...CHAIN.flatMap((phase, i) => [
          { ts: `2026-07-12T23:0${i + 1}:00.000Z`, type: 'phase_start', phase },
          { ts: `2026-07-12T23:0${i + 1}:30.000Z`, type: 'agent_invoke_start', phase, invoke_id: `RUN1-${phase}-i${i + 2}` },
        ]),
        { ts: '2026-07-12T23:30:00.000Z', type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' },
      ]);
      const { runIds, attempts } = resolvePhaseRunIds(root, FEATURE, CHAIN);
      assert.deepStrictEqual(attempts, { spec: 'i2', plan: 'i3' }, '合法 i<N> 推导为 invocation 序数');
      generate(root, { phaseRunIds: runIds, phaseAttempts: attempts });
      let v = verify(root);
      assert.strictEqual(v.verdict, 'VALID', v.reasons.join('；'));

      // 负向（codex 十轮最小复现）：invoke_id=malformed + 凭证 attempt:null——
      // 旧实现推导退化 null，null===null 放行；现在须 INVALID。
      writeRunEvents(root, 'RUN1', [
        { ts: '2026-07-12T23:00:00.000Z', type: 'run_start', chain: CHAIN },
        ...CHAIN.map((phase, i) => ({ ts: `2026-07-12T23:0${i + 1}:00.000Z`, type: 'phase_start', phase })),
        { ts: '2026-07-12T23:05:00.000Z', type: 'agent_invoke_start', phase: 'spec', invoke_id: 'malformed' },
        { ts: '2026-07-12T23:30:00.000Z', type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' },
      ]);
      generate(root); // phaseAttempts 缺省 → attempt 全 null（复现凭证形态）
      v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID', 'malformed invocation 不得与"无 invocation"合流放行');
      assert.ok(v.reasons.some((r) => r.includes('invoke_id') || r.includes('invocation 事件非法')));
      // 生成侧同样 fail-closed：resolvePhaseRunIds 拒绝推导
      assert.throws(() => resolvePhaseRunIds(root, FEATURE, CHAIN), /非法/);

      // codex 十轮 P2：expectedTrack 缺失/空 → INVALID（fail-open API 已封）
      const v3 = verify(root, { expectedTrack: '' });
      assert.strictEqual(v3.verdict, 'INVALID');
      assert.ok(v3.reasons.some((r) => r.includes('expectedTrack')));
    },
  },
  {
    name: '缩链绕过（codex 五轮 P0 复现）：凭证 chain ⊂ workflow 链 → INVALID；跨 feature 同判',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      generate(root);
      // 消费方按 workflow 解析出的真实链更长 → 自报 chain 失配即 INVALID
      const v = verify(root, { expectedChain: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'] });
      assert.strictEqual(v.verdict, 'INVALID');
      assert.ok(v.reasons.some((r) => r.includes('缩链') || r.includes('chain')));
      // expectedChain 缺失=消费方违约 → 同样 INVALID（禁止退回信自报）
      const v2 = verify(root, { expectedChain: [] });
      assert.strictEqual(v2.verdict, 'INVALID');
      // 凭证 feature 与待验 feature 失配
      const v3 = verify(root, { feature: 'other-feature' });
      assert.strictEqual(v3.verdict, 'INVALID');
    },
  },
  {
    name: '原件篡改 → 投影哈希失配 INVALID；投影缺指针字段 INVALID',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      const { originalAbs } = generate(root);
      fs.appendFileSync(originalAbs, '\n', 'utf-8');
      assert.strictEqual(verify(root).verdict, 'INVALID');

      const projAbs = featureFilePath(root, FEATURE, FEATURE_COMPLETION_FILENAME);
      fs.writeFileSync(projAbs, JSON.stringify({ schema_version: '1.0' }), 'utf-8');
      const v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID');
      assert.ok(v.reasons.some((r) => r.includes('禁止以文件存在性')));
    },
  },
  {
    name: '手工伪造（codex 终审剧本）：schema 合法+投影自洽但 aggregate 对不上重算 → INVALID',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      const dir = runDirAbs(root, 'FAKE');
      fs.mkdirSync(dir, { recursive: true });
      const fake = {
        schema_version: '1.1', feature: FEATURE, generated_at: '2026-07-13T00:00:00.000Z',
        run_id: 'FAKE', workflow_track: 'full', chain: CHAIN,
        artifact_hashes: { spec_md: 'f'.repeat(64), acceptance_yaml: 'f'.repeat(64), contracts_yaml: null },
        requirement_sha256: null, review_attestation_aggregate: null, testing_source_aggregate: 'f'.repeat(64),
        phases: CHAIN.map((phase) => ({
          phase, run_id: 'FAKE', attempt: null, gate_fingerprint: null,
          receipt_sha256: 'a'.repeat(64), evidence_manifest_aggregate: 'b'.repeat(64),
        })),
        parent_run_id: null, supersedes: [],
      };
      const text = JSON.stringify(fake, null, 2) + '\n';
      const originalAbs = path.join(dir, FEATURE_COMPLETION_FILENAME);
      fs.writeFileSync(originalAbs, text, 'utf-8');
      const crypto = require('crypto') as typeof import('crypto');
      fs.writeFileSync(featureFilePath(root, FEATURE, FEATURE_COMPLETION_FILENAME), JSON.stringify({
        schema_version: '1.0',
        original_path: path.relative(root, originalAbs).split(path.sep).join('/'),
        original_sha256: crypto.createHash('sha256').update(text, 'utf-8').digest('hex'),
      }), 'utf-8');
      const v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID');
      assert.ok(v.reasons.some((r) => r.includes('失配')));
    },
  },
  {
    name: '世界后变 ≠ 记录不可信（plan b2d7f4e9）：acceptance 改动 → record ok + spec 义务 uncovered/binding；更晚 HALTED run → blocking',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      generate(root);
      const acc = resolveFeatureArtifact(root, FEATURE, 'acceptance.yaml').actualPath;
      const original = fs.readFileSync(acc, 'utf-8');
      fs.appendFileSync(acc, 'changed: true\n', 'utf-8');
      let v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID', v.reasons.join('；'));
      assert.strictEqual(v.assessment.record.state, 'ok', '世界变化不得判成记录不可信：' + v.reasons.join('；'));
      assert.ok(v.assessment.obligations.some((o) => o.owner_phase === 'spec' && o.status === 'uncovered'
        && (o.reason ?? '').includes('acceptance.yaml')), JSON.stringify(v.assessment.obligations));
      fs.writeFileSync(acc, original, 'utf-8');
      assert.strictEqual(verify(root).verdict, 'VALID');

      writeRunEvents(root, 'RUN2', [
        { ts: '2026-07-14T00:00:00.000Z', type: 'run_end', status: 'HALTED' },
      ]);
      v = verify(root);
      // 后建 run 的 manifest 进 legacy requirement SSOT aggregate（七轮 P1-3）→ spec 义务 uncovered；
      // 「更晚未终局 run」是世界事实 → blocking，不路由阶段。
      assert.strictEqual(v.verdict, 'INVALID', v.verdict);
      assert.strictEqual(v.assessment.record.state, 'ok', v.reasons.join('；'));
      assert.ok(v.assessment.blocking.some((r) => r.includes('RUN2')), v.reasons.join('；'));
    },
  },
  {
    name: 'supersedes 审计核验（codex 五轮 P1）：自报无事件 → INVALID；有 --supersede 审计事件 → VALID',
    run: () => {
      const root = mkProject();
      seedCleanChain(root);
      writeRunEvents(root, 'RUN2', [
        { ts: '2026-07-14T00:00:00.000Z', type: 'run_end', status: 'HALTED' },
      ]);
      // 自报 supersedes 但 RUN1 events 无审计事件 → 自报失配 INVALID（绕过不再是测试契约）
      generate(root, { supersedes: ['RUN2'] });
      let v = verify(root);
      assert.strictEqual(v.verdict, 'INVALID');
      assert.ok(v.reasons.some((r) => r.includes('无对应审计事件')));

      // 补上真实审计事件后重新生成 → VALID（保留 phase_start 血缘 + 成功 run_end）
      writeRunEvents(root, 'RUN1', [
        { ts: '2026-07-12T23:00:00.000Z', type: 'run_start', chain: CHAIN },
        ...CHAIN.map((phase, i) => ({ ts: `2026-07-12T23:0${i + 1}:00.000Z`, type: 'phase_start', phase })),
        { ts: '2026-07-12T23:30:00.000Z', type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' },
        { ts: '2026-07-14T01:00:00.000Z', type: 'supersede', target_run_id: 'RUN2' },
      ]);
      generate(root, { supersedes: ['RUN2'] });
      v = verify(root);
      assert.strictEqual(v.verdict, 'VALID', v.reasons.join('；'));
    },
  },
];

export function runAll(): UnitCaseResult[] {
  return cases.map((c) => {
    const endUnitCase = beginUnitCase(`verify-feature-completion: ${c.name}`);
    if (!endUnitCase) return discoveryResult(`verify-feature-completion: ${c.name}`);
    try {
      c.run();
      return { name: `verify-feature-completion: ${c.name}`, ok: true };
    } catch (err) {
      return {
        name: `verify-feature-completion: ${c.name}`,
        ok: false,
        error: (err as Error).stack ?? (err as Error).message,
      };
    } finally { endUnitCase(); }
  });
}
