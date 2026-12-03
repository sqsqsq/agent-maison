import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import * as YAML from 'yaml';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { scaffoldRealChainHost, synthesizeTestChainProfile, writeHostFile, SOURCE_REPO_ROOT,
  REAL_CHAIN_FEATURE, REAL_CHAIN_MODEL, REAL_CHAIN_REQUIREMENT, REAL_CHAIN_SOURCE, REAL_CHAIN_TEST } from '../utils/real-chain-host';
import { writePlanMaterials, writeSpecMaterials } from './real-chain.unit.test';
import type { ArtifactSnapshot } from '../../scripts/utils/goal-failure-classifier';
import type { WorkUnitExecutionContext, WorkUnitInput } from '../../scripts/utils/goal-phase-executor';
import type { CheckContext, Phase } from '../../scripts/utils/types';
import type { UnitCaseResult } from '../run-unit';
import * as runtime from '../../scripts/goal-phase-runtime';
import * as hdc from '../../../profiles/hmos-app/harness/hdc-runner';
import { snapshotDeviceTestBuildInputs } from '../../../profiles/hmos-app/harness/device-test-build-reuse';

async function runPreparation(scenario: 'dispatch' | 'success' | 'failure' | 'device-assertions' | 'device-preparation' | 'device-only-questions' | 'report-refresh' | 'summary-refresh'
  | 'device-back-observation' | 'device-performance' | 'ut-layer-conflict' | 'ut-product-drift' | 'ut-publish-retry' | 'ut-unpublished') {
  const dispatchOnly = scenario === 'dispatch';
  const failDevice = scenario === 'failure';
  const reportRefresh = scenario === 'report-refresh' || scenario === 'summary-refresh';
  const prepareDeviceAssertions = scenario === 'device-preparation';
  const devicePerformance = scenario === 'device-performance';
  const deviceAssertions = scenario === 'device-assertions' || prepareDeviceAssertions || reportRefresh || devicePerformance;
  const deviceBack = scenario === 'device-back-observation';
  const deviceAcceptance = deviceBack ? 'AC-11' : devicePerformance ? 'AC-9' : 'AC-1';
  const activationTarget = devicePerformance ? 'scs_next' : 'open_card_title';
  const deviceOnly = scenario === 'device-only-questions' || deviceBack;
  const reviewUt = scenario.startsWith('ut-');
  const layerConflict = scenario === 'ut-layer-conflict';
  const productDrift = scenario === 'ut-product-drift';
  const neverPublish = scenario === 'ut-unpublished';
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testing-preparation-')));
  const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'checkpoint');
  const mutableHdc = require(require.resolve('../../../profiles/hmos-app/harness/hdc-runner')) as typeof hdc;
  const deviceIdentity = mutableHdc.resolveExecutionDeviceIdentity;
  mutableHdc.resolveExecutionDeviceIdentity = () => ({ device: null, display_env: '' });
  try {
    runtime.__testing_setDeviceReadinessGate(context => {
      assert.fail(`Unexpected device readiness in ${scenario} for ${context.sessionId}`);
    });
    const frameworkRoot = path.join(root, 'framework'), harnessDir = path.join(frameworkRoot, 'harness');
    // Both runner and checker use explicit roots in-process. The framework inputs stay read-only.
    const link = (relative: string) => fs.symlinkSync(path.join(SOURCE_REPO_ROOT, relative), path.join(frameworkRoot, relative),
      process.platform === 'win32' ? 'junction' : 'dir');
    fs.mkdirSync(path.join(frameworkRoot, 'profiles'), { recursive: true });
    for (const relative of ['harness', 'specs', 'skills', 'agents', 'workflows', 'templates', 'docs', 'profiles/hmos-app']) link(relative);
    synthesizeTestChainProfile(frameworkRoot);
    const fixtureProfile = path.join(frameworkRoot, 'profiles/test-chain/profile.yaml');
    fs.writeFileSync(fixtureProfile, fs.readFileSync(fixtureProfile, 'utf8').replace('provider: hylyre_visual_diff, severity: MAJOR', 'provider: none, severity: SKIP'));
    if (deviceOnly) fs.writeFileSync(fixtureProfile, fs.readFileSync(fixtureProfile, 'utf8').replace('phases_disabled: []', 'phases_disabled: [ut]'));
    const feature = REAL_CHAIN_FEATURE, runId = 'testing-preparation';
    const project = { root, frameworkRoot, harnessDir, feature, runId, module: 'FinancialCard', modulePath: '02-Feature/FinancialCard' };
    scaffoldRealChainHost(project);
    writeSpecMaterials(project);
    writePlanMaterials(project);
    const { prepareFeatureScopeCandidate } = require(path.join(harnessDir, 'scripts/utils/feature-track')) as typeof import('../../scripts/utils/feature-track');
    const { buildGoalManifestFromInput } = require(path.join(harnessDir, 'scripts/utils/goal-manifest')) as typeof import('../../scripts/utils/goal-manifest');
    const { createGoalRun } = require(path.join(harnessDir, 'scripts/utils/goal-run-creation')) as typeof import('../../scripts/utils/goal-run-creation');
    const { executionRequestForInvoke, writePhaseExecutionRequestMaterial } = require(path.join(harnessDir, 'scripts/utils/session-execution-handoff')) as typeof import('../../scripts/utils/session-execution-handoff');
    const { ensureRunControl, casAcquireRunOwner, releaseRunOwner } = require(path.join(harnessDir, 'scripts/utils/goal-run-control')) as typeof import('../../scripts/utils/goal-run-control');
    const { capturePhaseInvocationSnapshot, resolvePhaseWriteBoundary } = require(path.join(harnessDir, 'scripts/utils/phase-write-boundary')) as typeof import('../../scripts/utils/phase-write-boundary');
    const { readDeviceAcceptanceStrength, readTaggedAcceptanceStrength } = require(path.join(harnessDir, 'scripts/utils/acceptance-review-strength')) as typeof import('../../scripts/utils/acceptance-review-strength');
    const { resolveCompletionDisposition, readCurrentCheckObservation, currentCompletionEvaluation, readReusableCheckResult } =
      require(path.join(harnessDir, 'scripts/utils/verify-feature-completion')) as typeof import('../../scripts/utils/verify-feature-completion');
    const { workUnitMayWritePath } = require(path.join(harnessDir, 'scripts/utils/repair-responsibility')) as typeof import('../../scripts/utils/repair-responsibility');
    const { generateScriptReport } = require(path.join(harnessDir, 'scripts/utils/report-generator')) as typeof import('../../scripts/utils/report-generator');
    const { writeRunSummaryBase } = require(path.join(harnessDir, 'harness-runner')) as typeof import('../../harness-runner');
    const { loadPhaseEvidenceManifest, resolvePhaseEvidenceManifest, writePhaseEvidenceManifest } =
      require(path.join(harnessDir, 'scripts/utils/phase-evidence-manifest')) as typeof import('../../scripts/utils/phase-evidence-manifest');
    const { computeRunRequirementSha } = require(path.join(harnessDir, 'scripts/utils/fidelity-shared')) as typeof import('../../scripts/utils/fidelity-shared');
    const { loadFrameworkConfig } = require(path.join(harnessDir, 'config')) as typeof import('../../config');
    const { loadResolvedProfile } = require(path.join(harnessDir, 'profile-loader')) as typeof import('../../profile-loader');
    const { SpecLoader } = require(path.join(harnessDir, 'scripts/utils/spec-loader')) as typeof import('../../scripts/utils/spec-loader');
    const testing = require(path.join(harnessDir, 'scripts/check-testing')) as typeof import('../../scripts/check-testing');
    const base = `doc/features/${feature}`;
    const write = (file: string, body: string) => writeHostFile(root, file, body);
    const read = (file: string) => fs.readFileSync(path.resolve(root, file), 'utf8');
    const fakeDevice = require(path.join(frameworkRoot, 'profiles/test-chain/harness/providers/device-test-run.js'));
    const fakeBuild = require(path.join(frameworkRoot, 'profiles/test-chain/harness/providers/device-test-build.js'));
    const executeFakeBuild = fakeBuild.runDeviceTestAppBuild;
    const executeFakeDevice = fakeDevice.runHylyreDeviceTest;
    let nativeRuns = 0;
    let compilations = 0;
    let built: ReturnType<typeof executeFakeBuild> | undefined;
    let buildInputs: string | undefined;
    if (deviceAssertions) fakeBuild.runDeviceTestAppBuild = (options: unknown) => {
      const current = snapshotDeviceTestBuildInputs(root, 'default', 'debug');
      assert(current, 'the fixture must use real project build input fingerprinting');
      if (built && buildInputs === current.sha256) return { ...built, reused: true, hvigor: { ...built.hvigor, executed: false } };
      compilations++;
      buildInputs = current.sha256;
      built = executeFakeBuild(options);
      if ((reportRefresh || devicePerformance) && built?.hapPath) {
        const hapMtimeMs = fs.statSync(built.hapPath).mtimeMs;
        write(`${base}/testing/reports/device-test-build.result.json`, JSON.stringify({ hapPath: built.hapPath,
          reused: false, hvigorExitCode: built.hvigor.exitCode, hvigorDurationMs: 0,
          hapMtimeMs, hapBuiltAt: new Date(hapMtimeMs).toISOString(), timestamp: new Date().toISOString() }));
      }
      return built;
    };
    fakeDevice.runHylyreDeviceTest = (options: import('../../../profiles/hmos-app/harness/providers/device-test-run').HylyreRunOptions) => {
      nativeRuns++;
      if (deviceAssertions) assert(nativeRuns <= 3, 'repeated execution after the device assertion repair');
      const started = new Date().toISOString(), result = executeFakeDevice(options);
      if (devicePerformance) {
        const { toolCallsProjection } = require('../../scripts/utils/hylyre-crossrow-verifier') as typeof import('../../scripts/utils/hylyre-crossrow-verifier');
        const behavior = result.trace.cases.find((item: { id: string }) => item.id === 'TC-001');
        for (const [index, enabled] of [[3, false], [5, true]] as const) {
          const native = behavior.steps[index];
          native.selector.request.constraints = { enabled };
          native.outcome.observation.facts.property_observations = [{ id: activationTarget, properties: { enabled } }];
        }
        const latency = result.trace.cases.find((item: { id: string }) => item.id === 'TC-003');
        if (latency) latency.steps[1].duration_ms = 5_000;
        result.trace.tool_calls = toolCallsProjection(result.trace.cases);
        fs.writeFileSync(result.tracePath, JSON.stringify(result.trace), 'utf8');
      }
      const file = `${base}/testing/reports/device-test-run.meta.json`;
      const meta = JSON.parse(read(file));
      if (reportRefresh || devicePerformance) {
        const { validateNativeTraceArtifactBinding } = require('../../scripts/utils/native-trace-binding') as typeof import('../../scripts/utils/native-trace-binding');
        const validated = validateNativeTraceArtifactBinding({ trace: result.trace, expectedFeature: feature, tracePath: result.tracePath,
          derivedPlanPath: options.derivedPlanPath, testPlanPath: options.topPlanPath! });
        assert(validated.ok, validated.reasons.join('\n'));
        meta.artifact_binding = validated.binding;
      }
      write(file, JSON.stringify({ ...meta, run_started_at: started, run_duration_ms: Date.parse(meta.run_ended_at) - Date.parse(started) }));
      return result;
    };
    const facts = `${base}/context/facts.md`;
    fs.unlinkSync(path.resolve(root, facts));
    write(REAL_CHAIN_SOURCE, [read(REAL_CHAIN_SOURCE), "// Test fixture selector .id('bank_row_cmb')",
      ...(failDevice ? [] : ["// Test fixture selector .id('open_card_title')"]),
      ...(devicePerformance ? ["// Test fixture selector .id('scs_next')"] : []), ''].join('\n'));
    write(REAL_CHAIN_TEST, "import { describe, it, expect } from '@ohos/hypium';\ndescribe('banks',()=>{it('[AC-2] shows banks',0,()=>{expect(1).assertEqual(1);});});\n");
    write(`${base}/ut/reports/coverage-evidence.json`, JSON.stringify({ schema_version: '1.0', feature, primary_evidence_source: 'ut_tags',
      sources: { ut_tags: [REAL_CHAIN_TEST] }, mappings: [{ scope_id: 'AC-2', scope_kind: 'acceptance_criterion', evidence_source: 'ut_tags' }] }));
    const helper = project.modulePath + '/src/main/ets/ReviewUtHelper.ets';
    if (reviewUt) {
      const acceptanceRel = `${base}/acceptance.yaml`;
      const acceptance = YAML.parse(read(acceptanceRel));
      acceptance.criteria = acceptance.criteria.filter((item: { id: string }) => item.id === 'AC-2');
      acceptance.criteria[0].ut_layer = 'unit';
      if (layerConflict) Object.assign(acceptance.criteria[0], {
        description: '无候选卡时实际选卡页显示空态并禁用下一步',
        verification_steps: ['进入空候选的选卡页', '观察页面空态和按钮状态'],
        expected_result: '出现空态并且下一步不可用',
        ut_focus: '仓库没有候选时返回空集合',
      });
      write(acceptanceRel, YAML.stringify(acceptance));
      assert(!YAML.parse(read(`${base}/contracts.yaml`)).files.includes(helper));
      write(helper, 'export const normalizedBankCount = 1;\n');
    }
    if (deviceAssertions) {
      const acceptanceRel = `${base}/acceptance.yaml`;
      const acceptance = YAML.parse(read(acceptanceRel));
      Object.assign(acceptance.criteria[0], {
        id: deviceAcceptance,
        description: '开卡页填写五位验证码时下一步不可用，填满六位后可用。',
        expected_result: '五位时禁用，六位时启用',
        verification_steps: ['进入开卡页', '填五位观察禁用', '填六位观察启用'],
        device_focus: '观察下一步的真实启用状态',
      });
      if (devicePerformance) acceptance.performance = [{ id: 'NFR-READY', metric: '本地交互响应', threshold: '<= 300', unit: 'ms',
        description: '点选银行后 300ms 内显示开卡申请页', ut_layer: 'device', device_focus: '从点选事件到申请页首帧的产品时延' }];
      write(acceptanceRel, YAML.stringify(acceptance));
    }
    if (deviceOnly) {
      const acceptanceRel = `${base}/acceptance.yaml`;
      const acceptance = YAML.parse(read(acceptanceRel));
      acceptance.criteria = acceptance.criteria.slice(0, 1);
      Object.assign(acceptance.criteria[0], {
        description: '开卡入口显示下一步时控件须可用',
        expected_result: '进入申请页后下一步处于启用状态',
        verification_steps: ['进入申请页', '观察下一步是否可用'],
        device_focus: '观察真机控件启用状态',
      });
      acceptance.boundaries = [{ id: 'BD-1', priority: 'P1', description: '边界页有提示', scenario: '无卡',
        handling: '打开列表', expected_behavior: '显示空态', ut_layer: 'device', device_focus: '观察页面提示' }];
      acceptance.performance = [{ id: 'NFR-READY', metric: '页面出现耗时', threshold: '<= 500', unit: 'ms',
        description: '页面进入耗时', ut_layer: 'device', device_focus: '真机测量到页面出现的耗时' }];
      if (deviceBack) {
        const original = path.join(__dirname, '../fixtures/host-recovery-history/20261202-523706-design-routing/ac-11.yaml');
        acceptance.criteria = [YAML.parse(fs.readFileSync(original, 'utf8'))];
        delete acceptance.boundaries;
        delete acceptance.performance;
      }
      write(acceptanceRel, YAML.stringify(acceptance));
    }
    const plan = (derived: boolean, corrected = false, performanceGap = false) => [
      derived ? '# 派生 Hylyre 计划' : '# 测试计划', '## 测试用例',
      `| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |${derived ? '' : ' 执行通道 |'}`,
      `|---|---|---|---|---|---|---|${derived ? '' : '---|'}`,
      `| TC-001 | 银行条目进入开卡流程 | 银行列表 | ${derived ? '{"touch":{"by_id":"bank_row_cmb"}}; {"wait_for":{"by_id":"open_card_title"}}'
        + (deviceAssertions ? `; {"input":{"by_id":"otp","text":"12345"}}; {"wait_for":{"by_id":"${activationTarget}"` + (corrected ? ',"enabled":false' : '') + '}}'
          + `; {"input":{"by_id":"otp","text":"123456"}}; {"wait_for":{"by_id":"${activationTarget}"` + (corrected ? ',"enabled":true' : '') + '}}' : '')
        : deviceAssertions ? '进入开卡页，填写五位和六位验证码' : '点击银行条目'} | ${deviceAssertions ? '五位禁用，六位启用' : '显示开卡申请'} | P0 | ${deviceAcceptance} |${derived ? '' : ' hylyre |'}`,
      `| TC-002 | 打开银行列表 | 开卡入口 | ${derived ? '{"back":{}}; {"wait_for":{"by_id":"bank_row_cmb"}}' : '返回列表并核对银行条目'} | 显示招商银行 | P1 | AC-2 |${derived ? '' : ' hylyre |'}`,
      ...(devicePerformance && (!derived || !performanceGap) ? [
        `| TC-003 | 交互响应 | 银行列表 | ${derived ? '{"touch":{"by_id":"bank_row_cmb"}}; {"wait_for":{"by_id":"open_card_title"}}' : '试测点选到显示申请页'} | 300ms 内显示申请页 | P1 | NFR-READY |${derived ? '' : performanceGap ? ' manual:perf_sampling |' : ' hylyre |'}`,
      ] : []), '',
    ].join('\n');
    write(`${base}/testing/test-plan.md`, plan(false));
    const reviewRel = `${base}/review/review-report.md`;
    const strengthIssue = 'acceptance_test_strength_AC-2';
    const deviceIssue = 'acceptance_test_strength_device_' + deviceAcceptance;
    const reviewReport = [
      '# Review', '## 问题清单', '| 编号 | 严重程度 | 分类 | 问题描述 | 涉及文件 | 修复建议 | 状态 |', '|---|---|---|---|---|---|---|',
      `| CR-002 | MAJOR | 逻辑错误 | 核对旧数据模型断言 \`logs/old-observation.txt:1\` | \`${REAL_CHAIN_MODEL}\` | 复验旧观察 | 未关闭 |`,
      '## 结论', '**审查结论**: 不通过', '',
      ...(dispatchOnly ? ['```issue-verification', YAML.stringify([{ issue: strengthIssue, verdict: 'refuted',
        evidence: `定位 \`${REAL_CHAIN_TEST}:2\` 的测试与模型，没有准确用例名或生产行。`, production_paths: [REAL_CHAIN_MODEL],
      }]).trimEnd(), '```', ''] : []),
    ].join('\n');
    const requirement = reviewUt ? '检查银行卡列表的单元断言' : REAL_CHAIN_REQUIREMENT;
    const { scope } = prepareFeatureScopeCandidate({ projectRoot: root, frameworkRoot, feature, requirement,
      completionTarget: 'request', requestedResults: reviewUt ? ['现有银行列表单元验证'] : ['开卡入口及测试'],
      requestedPhases: reviewUt ? ['review', 'ut'] : deviceOnly ? ['review', 'testing']
        : dispatchOnly ? ['review', 'ut', 'testing'] : ['coding', 'review', 'ut', 'testing'],
      ...(reviewUt ? { impact: { userVisibleBehaviorChange: false, reason: '只复验已有单元断言', basisPaths: [REAL_CHAIN_MODEL] } } : {}), overwrite: true });
    assert(scope.phase_chain.includes('review') && scope.phase_chain.includes('ut') !== deviceOnly
      && scope.phase_chain.includes('testing') !== reviewUt, JSON.stringify(scope));
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, adapter: 'codex', requirement,
      execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
    createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: scope.phase_chain });
    const runDir = path.resolve(root, manifest.report_dir);
    const readEvents = () => read(path.join(runDir, 'events.jsonl')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
    const calls: string[] = [];
    let derived: string | undefined;
    let preparationAttempt: string | undefined;
    const stop = new AbortController();
    runtime.__testing_setInvokeCapabilityGate(() => null);
    const loader = new SpecLoader(root, undefined, undefined, frameworkRoot);
    const resolvedProfile = loadResolvedProfile(root, loadFrameworkConfig(root), frameworkRoot);
    const utBindings = () => {
      const { resolveCapabilityResolutionEntryInput } = require('../../scripts/utils/capability-resolution-entry-input') as typeof import('../../scripts/utils/capability-resolution-entry-input');
      const { resolveCapabilityInputs } = require('../../scripts/utils/capability-resolution') as typeof import('../../scripts/utils/capability-resolution');
      const vars = { projectRoot: root, frameworkRoot, feature, phase: 'ut' as const };
      const bridge = resolveCapabilityResolutionEntryInput({ ...vars, featuresDir: 'doc/features', goalRunId: runId });
      const resolvedInputs = resolveCapabilityInputs({ ...vars, track: 'full', ...bridge }).inputs;
      assert(resolvedInputs);
      return { resolvedInputs, factsContext: bridge.factsContext };
    };
    let rejectedNativeInputs = 0;
    const gate = async (phase: Phase, attemptId = 'i1', formalUtAttempt = 0, reportReconcileOnly = false) => {
      const gateEnv = { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: attemptId,
        MAISON_GOAL_ATTEMPT_PHASE: 'work-unit-author', MAISON_GOAL_GATE_HARNESS: '1' };
      const saved = Object.fromEntries(Object.keys(gateEnv).map(key => [key, process.env[key]]));
      Object.assign(process.env, gateEnv);
      try {
        const ctx: CheckContext = { projectRoot: root, frameworkRoot, harnessRoot: harnessDir, frameworkRel: 'framework', feature, phase,
          featureSpec: loader.loadFeatureSpec(feature), phaseRule: loader.loadPhaseRule(phase), resolvedProfile, reportReconcileOnly };
        let nativeInputs: Parameters<NonNullable<CheckContext['bindNativeUtInputs']>>[0] | undefined;
        if ((reviewUt || deviceAssertions) && phase === 'ut') {
          const { bindNativeUtInputs } = require('../../scripts/check-ut') as typeof import('../../scripts/check-ut');
          const { tryLoadUtHostImpl } = require('../../profile-host-loader') as typeof import('../../profile-host-loader');
          const host = tryLoadUtHostImpl(resolvedProfile.profileDir);
          assert(host);
          Object.assign(ctx, utBindings());
          ctx.bindNativeUtInputs = inputs => { nativeInputs = inputs; };
          bindNativeUtInputs(ctx, host, host.loadUtFiles(ctx));
          assert(nativeInputs?.paths.includes(REAL_CHAIN_SOURCE), 'the ordinary UT input resolver already names the product file');
          if (productDrift && formalUtAttempt === 1) write(REAL_CHAIN_SOURCE, read(REAL_CHAIN_SOURCE) + '\n// changed during UT\n');
        }
        const checks = phase === 'testing' ? (!derived || dispatchOnly
          ? await testing.__testing_checkDeviceTestRunGateBeforeInstall(ctx)
          : (await testing.default.check(ctx)).filter(check => ['device_test_run', 'device_test_evidence', 'report_reconcile_only'].includes(check.id)
            || reportReconcileOnly && check.id === 'p0_runtime_step_evidence'
            || deviceAssertions && check.id === 'testing_execution_channel' || check.id.startsWith('testing_failure_routing_')))
          : reportRefresh && phase === 'coding' ? [{ id: 'fixture_tool_publication_unavailable', category: 'structure' as const,
            severity: 'BLOCKER' as const, status: 'SKIP' as const, failure_kind: 'framework_bug' as const, blocking_class: 'framework_internal' as const,
            description: 'current coding publication unavailable', details: 'framework cannot publish the current compile original' }]
          : [{ id: (reviewUt || deviceAssertions) && phase === 'ut' ? 'ut_hvigor_test' : `${phase}_fixture_observation`, category: 'structure' as const, severity: 'BLOCKER' as const,
            status: 'PASS' as const, description: 'upstream check', details: 'isolated upstream checker result' }];
        if ((reviewUt || deviceAssertions) && phase === 'ut') {
          const { executedUtChecks } = require('../../scripts/utils/ut-execution-evidence') as typeof import('../../scripts/utils/ut-execution-evidence');
          const evidence = base + '/ut/reports/native-ut.log';
          write(evidence, 'Controlled runtime result for [AC-2] shows banks.\n');
          checks.push(...executedUtChecks(root, [{ path: REAL_CHAIN_TEST, test: '[AC-2] shows banks' }],
            [{ suite: 'banks', test: '[AC-2] shows banks' }], [evidence]));
        }
        if (phase === 'testing') {
          const hint = (checks[0].structured as { derive_hint?: { coverage_reason?: string; selected_derived_path?: string } })?.derive_hint;
          if (!derived) assert.equal(hint?.coverage_reason, 'no_derived');
          else if (dispatchOnly) {
            assert.equal(hint?.coverage_reason, 'runtime_inputs_unavailable', JSON.stringify(checks));
            assert.equal(hint.selected_derived_path, derived);
          } else assert(!hint, JSON.stringify(checks));
        }
        const result = generateScriptReport(harnessDir, phase, feature, root, checks, frameworkRoot);
        const summary = writeRunSummaryBase(root, result, frameworkRoot);
        const { executedEvidenceInputs } = require('../../scripts/utils/phase-closure-finalizer') as typeof import('../../scripts/utils/phase-closure-finalizer');
        const evidence = resolvePhaseEvidenceManifest({ projectRoot: root, frameworkRoot, feature, phase, deviceTestEvidence: ctx.deviceTestEvidence,
          requirementSha: computeRunRequirementSha(root, feature, runId),
          ...((reviewUt || deviceAssertions) && phase === 'ut' ? { ...utBindings(), extraInputs: [
            ...executedEvidenceInputs(root, feature, phase, frameworkRoot), ...(nativeInputs?.paths ?? []),
          ] } : {}),
          extraOutputs: ['script-report.json', 'summary.json'].map(file => base + '/' + phase + '/reports/' + file) });
        try { nativeInputs?.assertCurrent(evidence.inputs); }
        catch (error) {
          assert.match(String(error), /实际 UT 源码或选集在检查期间变化/);
          rejectedNativeInputs++;
          return { exitCode: 0, timedOut: false, currentCheckObserved: true };
        }
        if (!formalUtAttempt || !neverPublish && (productDrift || formalUtAttempt > 1)) writePhaseEvidenceManifest(root, evidence);
        return { exitCode: summary.verdict === 'PASS' ? 0 : 1, timedOut: false, currentCheckObserved: true };
      }
      finally {
        for (const [key, value] of Object.entries(saved)) {
          if (value === undefined) delete process.env[key];
          else process.env[key] = value;
        }
      }
    };
    runtime.__testing_setRunHarnessPhase((_root, _framework, phase, _feature, _dry, _manifest, round) => gate(phase, round?.attemptId));

    const append = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({
      ts: new Date().toISOString(), ...event,
    }) + '\n');
    const input = { projectRoot: root, frameworkRoot, feature, runId, chain: scope.phase_chain, executionScope: scope };
    let deviceOnlyQuestions: ReturnType<typeof readDeviceAcceptanceStrength> | undefined;
    if (deviceOnly) {
      const multi = (content: string) => content.replace('P0 | AC-1', 'P0 | AC-1, BD-1, NFR-READY').split('\n')
        .filter(line => !line.startsWith('| TC-002')).join('\n');
      const focused = (derived: boolean) => deviceBack ? plan(derived).split('\n').filter(line => !line.startsWith('| TC-002'))
        .map(line => !line.startsWith('| TC-001') ? line : derived
          ? '| TC-001 | 结果页左滑 | 结果页 | {"back":{"mode":"swipe","side":"LEFT"}}; {"wait_for":{"by_id":"bc_result_title"}}; {"wait_for":{"by_id":"bc_result_finish_btn"}} | 留在结果页 | P0 | AC-11 |'
          : '| TC-001 | 结果页左滑 | 结果页 | 左滑后检查结果标题和完成键 | 留在结果页 | P0 | AC-11 | hylyre |').join('\n') : multi(plan(derived));
      write(`${base}/testing/test-plan.md`, focused(false));
      assert(readDeviceAcceptanceStrength(input).every(item => 'gap' in item && item.gap.owner === 'testing'));
      write(`${base}/testing/reports/20261130T000000Z/hylyre/test-plan.hylyre.md`, focused(true));
      assert.deepEqual(readTaggedAcceptanceStrength(input), []);
      deviceOnlyQuestions = readDeviceAcceptanceStrength(input);
      assert.deepEqual(deviceOnlyQuestions.map(item => item.issue), deviceBack ? [deviceIssue]
        : [deviceIssue, 'acceptance_test_strength_device_BD-1', 'acceptance_test_strength_device_NFR-READY']);
      assert(deviceOnlyQuestions.every(item => !('gap' in item) && item.tests[0]?.id === 'TC-001' && !item.passed));
    }
    const control = ensureRunControl(runDir, runId);
    const owner = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'session', owner_id: 'first-review-fixture', lease_ms: 60_000 });
    assert(owner.ok);
    const strength = deviceOnlyQuestions?.[0] ?? readTaggedAcceptanceStrength(input).find(item => item.issue === strengthIssue);
    assert(strength && !('gap' in strength));
    const savedReview: WorkUnitInput = { material: { purpose: 'review', segments: [], acceptanceReview: { [strength.issue]: [strength.digest] },
      acceptanceReviewFiles: strength.files }, evaluation: { ...currentCompletionEvaluation(input, resolveCompletionDisposition(input)),
        inputs: Object.fromEntries(strength.files.map(file => [file, { exists: true, contentHash: createHash('sha256').update(read(file)).digest('hex') }])) } };
    const completePriorCall = (phase: string, attemptId: string, workInput?: WorkUnitInput,
      output?: { path: string; text: string }) => {
      const invokeId = `${phase}-${attemptId}`, isReview = phase === 'review';
      const purpose = isReview ? 'review' : output ? 'testing-preparation' : undefined;
      const context: WorkUnitExecutionContext = { runId, feature, workflowId: 'obligation-driven', track: 'full', chain: scope.phase_chain,
        phase, attemptId, owner: { ...owner.token, kind: 'session' }, projectRoot: root, frameworkRoot, runDir, reportDir: manifest.report_dir,
        adapter: 'codex', workInput, instruction: 'Read the current inputs and report observations.', childEnv: {},
        runtimeFacts: { receiptRequired: false, resume: false, successor: false } };
      const boundary = resolvePhaseWriteBoundary({ ...input, phaseOrder: scope.phase_chain, profileDir: resolvedProfile.profileDir,
        executionRole: isReview ? 'verifier' : 'author', ...(isReview ? { verifierResultPath: reviewRel } : {}), track: 'full', productLayerDirs: ['02-Feature'] });
      if (!isReview && output) {
        assert(workUnitMayWritePath(boundary, output.path));
        boundary.domains = [{ owner: 'testing', kind: 'phase_workspace', match: 'exact', path: output.path, source: 'existing testing preparation input' }];
      }
      const snapshotOptions = { runtimeExcluded: [manifest.report_dir], includeFiles: [...strength.files,
        ...(workInput?.material.acceptanceReviewFiles ?? []), ...(output ? [output.path] : [])] };
      const pre = capturePhaseInvocationSnapshot(boundary, snapshotOptions);
      const issuedAt = new Date().toISOString();
      const original = writePhaseExecutionRequestMaterial({ context, invokeId, issuedAt, purpose,
        preSnapshot: pre, writeBoundary: boundary, snapshotOptions, gateTimeoutMs: 0, cleanupReserveMs: 0 });
      append({ type: 'agent_invoke_start', ts: issuedAt, phase, purpose, invoke_id: invokeId, attempt_id: attemptId, handoff_request: original.reference,
        owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
      if (output) {
        write(output.path, output.text);
        const post = capturePhaseInvocationSnapshot(boundary, snapshotOptions);
        const report = post.entries.find(entry => path.resolve(root, entry.path) === path.resolve(root, output.path));
        assert(report?.sha256);
        append({ type: 'phase_write_observed', phase, invoke_id: invokeId, pre_snapshot: pre.sha256, post_snapshot: post.sha256,
          owned: [{ path: output.path, post_sha256: report.sha256 }] });
        if (isReview) fs.writeFileSync(path.join(runDir, path.dirname(original.reference.path), 'independent-review-report.md'), output.text);
      }
      append({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0, completion_observed: true });
    };
    const recordCurrentCheck = async (phase: Phase, attemptId = 'i1') => {
      const started = Date.now();
      const result = await gate(phase, attemptId);
      const ended = Date.now();
      const observation = readCurrentCheckObservation({ ...input, phase });
      const snapshot = phase === 'ut' ? observation.publishedInputs : observation.inputs;
      append({ type: 'harness_start', phase, invoke_id: `${phase}-${attemptId}`,
        related_input_snapshot: deviceAssertions ? observation.inputs : snapshot,
        ...(deviceAssertions ? { ts: new Date(started).toISOString() } : {}) });
      append({ type: 'harness_end', phase, invoke_id: `${phase}-${attemptId}`, timed_out: false, exit_code: result.exitCode,
        ...(phase === 'ut' ? { verdict: result.exitCode === 0 ? 'PASS' : 'FAIL' } : {}), related_input_snapshot: snapshot });
      if (deviceAssertions && phase === 'testing') {
        const reportsDir = path.resolve(root, base, 'testing/reports');
        assert.equal(runtime.commitGateDeviceEvidenceProposal(root, feature, runId, { projectRoot: root, reportsDir,
          attemptId, expectedTarget: { serial: null, target_kind: null, session_id: null },
          harnessWindow: { startMs: started, endMs: ended } }), null);
      }
    };
    append({ type: 'run_start', run_id: runId, chain: scope.phase_chain });
    completePriorCall('work-unit-author', 'i1');
    if (deviceOnlyQuestions) {
      const topics = deviceOnlyQuestions.map(question => question.issue);
      releaseRunOwner(runDir, owner.token);
      append({ type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting', run_disposition: 'WAITING', run_wait_kind: 'external' });
      await runtime.main({ args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
        layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
        authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        executionControls: { signal: stop.signal },
        executor: { async execute(context) {
          const { request } = executionRequestForInvoke(runDir, `${context.phase}-${context.attemptId}`)!;
          calls.push(request.purpose ?? context.phase);
          assert.equal(request.purpose, 'review');
          assert.deepEqual(Object.keys(request.context.workInput?.material.acceptanceReview ?? {}), topics);
          assert(context.instruction?.includes('仅确认存在不能证明按钮启用'));
          assert(context.instruction?.includes('TC-001'));
          if (deviceBack) for (const text of ['系统返回键和边缘滑动', '控件额外出现', 'bc_result_title', 'bc_result_finish_btn', '"mode":"swipe"']) {
            assert(context.instruction?.includes(text), text);
          }
          write(reviewRel, [reviewReport, '```issue-verification', YAML.stringify(topics.map(issue => ({
            issue, verdict: deviceBack ? 'unclear' : 'confirmed', evidence: deviceBack
              ? '当前只看到 TC-001 的左滑及两个正向控件。缺少系统返回窗口及错误时真实出现的系统箭头可用观察。'
              : 'TC-001 只观察目标出现。补当前题要求的状态、边界提示或实际原生计时。',
          }))).trimEnd(), '```', ''].join('\n'));
          stop.abort();
          return { phase: context.phase, status: 'passed', exitCode: 0, stdout: '', stderr: '', command: 'controlled first Review return', completion_observed: true };
        } },
      });
      assert.deepEqual(calls, ['review']);
      assert.equal(nativeRuns, 0);
      const problems = resolveCompletionDisposition(input).completionBlocking;
      assert(problems.some(problem => problem.id === deviceIssue && (deviceBack
        ? problem.owner === 'review' && problem.action === 'verify' && problem.detail.includes('系统箭头可用观察')
        : problem.owner === 'testing' && problem.action === 'repair')));
      if (deviceBack) assert(!problems.some(problem => problem.owner === 'external'));
      return;
    }
    if (deviceAssertions) {
      await gate('testing');
      derived = `${base}/testing/reports/20261130T000000Z/hylyre/test-plan.hylyre.md`;
      completePriorCall('work-unit-author', 'i2', undefined, { path: derived, text: plan(true, reportRefresh || devicePerformance) });
      const questions = (testingChecks = readReusableCheckResult({ ...input, phase: 'testing' })?.checks) =>
        readDeviceAcceptanceStrength({ ...input, testingChecks });
      const question = (issue: string, current = questions()) => {
        const result = current.find(item => item.issue === issue);
        assert(result && !('gap' in result), JSON.stringify(result));
        return result;
      };
      const planned = questions();
      const initial = question(deviceIssue, planned);
      assert(!initial.attempted && !initial.passed && !initial.nativeOriginals.length, 'a plan alone makes the Review question readable');
      const neighbor = question('acceptance_test_strength_device_AC-2', planned);
      const closeReport = (rows: unknown[]) => [
        '# Review', '## 问题清单', '| 编号 | 严重程度 | 分类 | 问题描述 | 涉及文件 | 修复建议 | 状态 |', '|---|---|---|---|---|---|---|',
        '## 结论', '**审查结论**: 通过', '','```issue-verification', YAML.stringify(rows).trimEnd(), '```', '',
      ].join('\n');
      completePriorCall('review', 'i4', { ...savedReview, material: { ...savedReview.material,
        acceptanceReview: { ...savedReview.material.acceptanceReview, [neighbor.issue]: [neighbor.digest], [initial.issue]: [initial.digest] },
        acceptanceReviewFiles: [...strength.files, ...neighbor.files, REAL_CHAIN_MODEL] } }, { path: reviewRel, text: closeReport([
        { issue: strengthIssue, verdict: 'refuted', evidence: `[AC-2] shows banks 按生产模型 \`${REAL_CHAIN_MODEL}:1\` 核对列表。`,
          production_paths: [REAL_CHAIN_MODEL] },
        { issue: neighbor.issue, verdict: 'refuted', evidence: '返回列表后 TC-002#1 观察银行条目是否实际出现。' },
        { issue: deviceIssue, verdict: reportRefresh || devicePerformance ? 'refuted' : 'confirmed',
          evidence: devicePerformance ? 'TC-001#3-5 观察五位时为禁用、输入六位后为启用。相反状态使执行失败。'
            : reportRefresh ? 'TC-001#3 观察五位时为禁用，TC-001#5 观察六位时为启用。相反状态使执行失败。'
            : 'TC-001#3 和 TC-001#5 只观察元素是否存在。需观察五位时禁用、六位时启用。' },
      ]) });
      for (const phase of scope.phase_chain) await recordCurrentCheck(phase, reportRefresh || devicePerformance ? 'i2' : 'i1');
      if (scenario === 'report-refresh') completePriorCall('work-unit-author', 'i5');
      assert.equal(nativeRuns, 1);
      const firstTesting = readReusableCheckResult({ ...input, phase: 'testing' })?.checks;
      const firstNative = firstTesting?.find(check => check.id === 'device_test_run');
      assert.equal(firstNative?.status, 'PASS', JSON.stringify(firstNative));
      const observedQuestions = questions(firstTesting);
      assert(question(deviceIssue, observedQuestions).nativeOriginals.length, 'the first weak green native run is available for independent Review');
      assert(question(neighbor.issue, observedQuestions).passed, 'the already reviewed device neighbor should pass');
      if (devicePerformance) {
        const perf = question('acceptance_test_strength_device_NFR-READY', observedQuestions);
        const stronger = question(deviceIssue, observedQuestions);
        assert(stronger.passed, 'AC-9 verifies actual five-digit disabled and six-digit enabled observations');
        assert(!resolveCompletionDisposition(input).completionBlocking.some(problem => problem.id === deviceIssue));
        const weakTrace = JSON.parse(read(perf.nativeOriginals[0]));
        const wait = weakTrace.cases.find((row: { id: string }) => row.id === 'TC-003').steps[1];
        assert.equal(wait.duration_ms, 5_000);
        assert.deepEqual(wait.outcome.observation.facts, { expected_present: true, observed_present: true, candidate_count: 1 });
        const activation = weakTrace.cases.find((row: { id: string }) => row.id === 'TC-001').steps;
        assert.deepEqual([3, 5].map(index => activation[index].outcome.observation.facts.property_observations[0].properties.enabled),
          [false, true]);
        const pending = resolveCompletionDisposition(input).completionBlocking.find(problem => problem.id === perf.issue);
        assert.equal(pending?.owner, 'review', 'driver overhead alone leaves the product metric undecided');
        assert(!perf.attempted && !perf.passed);
        completePriorCall('review', 'i5', { ...savedReview, material: { ...savedReview.material,
          acceptanceReview: { [perf.issue]: [perf.digest] }, acceptanceReviewFiles: perf.files } }, {
          path: reviewRel, text: closeReport([{ issue: perf.issue, verdict: 'confirmed',
            evidence: 'TC-003#0-1 只证明页面出现。当前 Hylyre 无产品时延采集能力，由 Testing 在顶层计划登记 manual:perf_sampling。' }]),
        });
        const missing = resolveCompletionDisposition(input).completionBlocking.find(problem => problem.id === perf.issue);
        assert.equal(missing?.owner, 'testing');
        assert.equal(missing?.action, 'repair');
        assert.deepEqual(missing?.files, perf.files);
        assert.match(missing?.detail ?? '', /无产品时延采集能力/);
        assert(!question(perf.issue).passed);
        write(`${base}/testing/test-plan.md`, plan(false, true, true));
        derived = `${base}/testing/reports/20261130T235800Z/hylyre/test-plan.hylyre.md`;
        completePriorCall('work-unit-author', 'i6', undefined, { path: derived, text: plan(true, true, true) });
        await recordCurrentCheck('testing', 'i6');
        const disclosed = questions().find(item => item.issue === perf.issue);
        assert(disclosed && 'disclosed' in disclosed && disclosed.disclosed && !disclosed.passed);
        const disposition = resolveCompletionDisposition(input);
        assert(!disposition.completionBlocking.some(problem => problem.id === perf.issue));
        assert(disposition.disclosed.some(problem => problem.id === perf.issue && problem.action === 'disclose' && problem.owner === 'testing'));
        const report = read(`${base}/testing/test-report.md`);
        assert.match(report, /TC-003[^\n]+unsupported_gap:perf_sampling/);
        assert.match(report, /\| P1 \| 2 \| 1 \|/);
        releaseRunOwner(runDir, owner.token);
        return;
      }
      const checkCurrentAnswers = (sufficient: ReturnType<typeof question>) => {
        const corrected = plan(true, true);
        const edited = `${base}/testing/reports/20261130T235900Z/hylyre/test-plan.hylyre.md`;
        write(edited, read(sufficient.files[1]));
        fs.utimesSync(path.resolve(root, edited), new Date(Date.now() + 1000), new Date(Date.now() + 1000));
        const moved = question(deviceIssue);
        assert.equal(moved.digest, sufficient.digest);
        assert(moved.passed, 'a new directory for identical device steps preserves the applicable answer and original execution');
        for (const [index, variant] of [
          corrected.split('\n').filter(line => !line.startsWith('| TC-001')).join('\n').replace('P1 | AC-2', 'P1 | AC-1, AC-2'),
          corrected.replace(',"enabled":false', ''),
          corrected.replace('"open_card_title","enabled":true', '"bank_row_cmb","enabled":true'),
        ].entries()) {
          write(edited, variant);
          fs.utimesSync(path.resolve(root, edited), new Date(Date.now() + 1000), new Date(Date.now() + 1000));
          const changed = question(deviceIssue);
          assert.notEqual(changed.digest, sufficient.digest, JSON.stringify(changed));
          assert(!changed.attempted && !changed.passed, 'a signed sufficient answer cannot carry over to changed behavior');
          if (index === 0) assert(resolveCompletionDisposition(input).completionBlocking.some(problem => problem.id === deviceIssue && problem.owner === 'review'));
        }
        fs.unlinkSync(path.resolve(root, `${base}/testing/reports/20261130T235900Z/hylyre/test-plan.hylyre.md`));
      };
      const countBefore = readEvents().length;
      const checkedChanges: Array<{ phase: string; files: string[] }> = [];
      runtime.__testing_setRunHarnessPhase((_root, _framework, phase, _feature, _dry, _manifest, round, _timeout, _deviceEnv, reportReconcileOnly) => {
        const current = readCurrentCheckObservation({ ...input, phase });
        const prior = current.previous ?? {};
        const files = [...new Set([...Object.keys(prior), ...Object.keys(current.inputs)])]
          .filter(file => prior[file]?.contentHash !== current.inputs[file]?.contentHash);
        checkedChanges.push({ phase, files });
        if (reportRefresh) assert(phase === 'testing' && reportReconcileOnly, JSON.stringify(checkedChanges));
        return gate(phase, round?.attemptId, 0, reportReconcileOnly);
      });
      if (!reportRefresh) {
        const weak = resolveCompletionDisposition(input).completionBlocking.find(problem => problem.id === deviceIssue);
        assert.equal(weak?.owner, 'testing');
        assert.equal(weak?.action, 'repair');
      }
      if (scenario === 'device-assertions') {
        derived = `${base}/testing/reports/20261130T235800Z/hylyre/test-plan.hylyre.md`;
        completePriorCall('work-unit-author', 'i5', undefined, { path: derived, text: plan(true, true) });
      }
      releaseRunOwner(runDir, owner.token);
      append({ type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting', run_disposition: 'WAITING', run_wait_kind: 'external' });
      if (reportRefresh) {
        assert.deepEqual(scope.phase_chain, ['coding', 'review', 'ut', 'testing']);
        assert(question(deviceIssue).passed);
        if (scenario === 'summary-refresh') checkCurrentAnswers(question(deviceIssue));
        assert(resolveCompletionDisposition(input).completionBlocking.some(problem => problem.owner === 'framework'));
        const receiptFile = `${base}/testing/reports/device-test-evidence.json`;
        const nativeReceipt = read(receiptFile);
        assert.equal(JSON.parse(nativeReceipt).attempt_id, 'i2');
        const file = `${base}/testing/${scenario === 'report-refresh' ? 'test-report.md' : 'reports/summary.json'}`;
        const prior = readEvents().length;
        write(file, read(file) + '\n');
        const observed = readCurrentCheckObservation({ ...input, phase: 'testing' });
        await runtime.main({ args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
          layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          executionControls: { signal: stop.signal },
          executor: { async execute(context) { throw new Error(`Unexpected dispatch on report refresh: ${context.phase}`); } } });
        const refreshed = readEvents().slice(prior);
        assert(!refreshed.some(event => ['scope_revised', 'agent_invoke_start'].includes(String(event.type))
          || event.type === 'harness_start' && event.phase !== 'testing'), JSON.stringify(refreshed));
        assert.equal(refreshed.filter(event => event.type === 'harness_start' && event.phase === 'testing').length, scenario === 'report-refresh' ? 1 : 0);
        const terminal = refreshed.filter(event => event.type === 'run_end').at(-1);
        assert.equal(terminal?.halt_reason, 'no_progress_guard', JSON.stringify({ checkedChanges, terminal }));
        assert.equal(nativeRuns, 1);
        assert.equal(compilations, 1);
        if (scenario === 'report-refresh') {
          const { resolvePhaseRunIds } = require('../../scripts/utils/verify-feature-completion') as typeof import('../../scripts/utils/verify-feature-completion');
          assert.equal(resolvePhaseRunIds(root, feature, ['testing']).attempts.testing, 'i2');
          const evidence = readReusableCheckResult({ ...input, phase: 'testing' })?.checks.find(check => check.id === 'p0_runtime_step_evidence');
          assert.equal(evidence?.status, 'PASS', evidence?.details);
          assert(question(deviceIssue).passed);
          assert.equal(read(receiptFile), nativeReceipt, 'the display refresh preserves the original device receipt');
          const { canReconcileTestingReport } = require('../../scripts/utils/testing-report-reconcile') as typeof import('../../scripts/utils/testing-report-reconcile');
          const reconcile = { ...input, previous: observed.previous, current: observed.inputs };
          assert(canReconcileTestingReport(reconcile));
          fs.unlinkSync(path.resolve(root, receiptFile));
          assert(!canReconcileTestingReport(reconcile));
          write(receiptFile, nativeReceipt);
          assert(built?.hapPath);
          fs.appendFileSync(built.hapPath, '\nnew installed package bytes\n');
          assert(!canReconcileTestingReport(reconcile));
          write(REAL_CHAIN_SOURCE, read(REAL_CHAIN_SOURCE) + '\n// Changed product implementation\n');
          assert(readCurrentCheckObservation({ ...input, phase: 'ut' }).changed);
          assert(!readReusableCheckResult({ ...input, phase: 'ut' }));
        }
        return;
      }
      const reviewTargets: string[][] = [];
      await runtime.main({ args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
        layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
        authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        executionControls: { signal: stop.signal },
        executor: { async execute(context) {
          const { request } = executionRequestForInvoke(runDir, `${context.phase}-${context.attemptId}`)!;
          calls.push(request.purpose ?? context.phase);
          if (request.purpose === 'review') {
            assert(!prepareDeviceAssertions, 'the preparation case only hands back the written plan');
            const ids = Object.keys(context.workInput?.material.acceptanceReview ?? {});
            reviewTargets.push(ids);
            assert.deepEqual(ids, [deviceIssue]);
            assert(context.instruction?.includes('仅确认存在不能证明按钮启用'));
            assert.equal(reviewTargets.length, 1);
            assert(context.instruction?.includes('"enabled":false') && context.instruction.includes('"enabled":true'));
            write(reviewRel, closeReport([{ issue: deviceIssue, verdict: 'refuted',
              evidence: 'TC-001#3 观察五位时为禁用，TC-001#5 观察六位时为启用。相反状态使执行失败。' }]));
          } else if (request.purpose === 'testing-preparation') {
            assert(prepareDeviceAssertions, 'the recheck case starts with a signed preparation already handed back');
            assert.equal(reviewTargets.length, 0);
            assert(context.instruction?.includes('五位时禁用、六位时启用'));
            const boundary = request.write_boundary!;
            const target = boundary.domains.find(domain => domain.path.endsWith('/test-plan.hylyre.md'))?.path;
            assert(target && target !== derived && workUnitMayWritePath(boundary, target));
            assert(!workUnitMayWritePath(boundary, REAL_CHAIN_SOURCE));
            assert(!workUnitMayWritePath(boundary, `${path.posix.dirname(target)}/trace.json`));
            derived = target;
            write(derived, plan(true, true));
            stop.abort();
          } else assert.fail('unexpected dispatch: ' + context.phase + ' / ' + request.purpose);
          return { phase: context.phase, status: 'passed', exitCode: 0, stdout: '', stderr: '', command: 'controlled author return', completion_observed: true };
        } },
      });
      const after = readEvents().slice(countBefore);
      assert(!after.some(event => ['harness_start', 'agent_invoke_start'].includes(String(event.type)) && ['ut', 'coding'].includes(String(event.phase))), JSON.stringify(checkedChanges));
      assert.equal(compilations, 1);
      if (prepareDeviceAssertions) {
        assert.deepEqual(calls, ['testing-preparation']);
        assert.equal(nativeRuns, 1);
        assert(after.some(event => event.type === 'phase_write_observed'
          && (event.owned as { path: string }[] | undefined)?.some(write => write.path === derived)));
        assert(resolveCompletionDisposition(input).completionBlocking.some(problem => problem.id === deviceIssue && problem.owner === 'review'));
        return;
      }
      assert.deepEqual(calls, ['review']);
      assert.equal(nativeRuns, 2, JSON.stringify(checkedChanges));
      const settled = questions();
      const sufficient = question(deviceIssue, settled);
      const completion = resolveCompletionDisposition(input);
      assert(sufficient.passed, JSON.stringify(completion));
      assert(!completion.completionBlocking.some(problem => problem.id === deviceIssue));
      assert(question(neighbor.issue, settled).passed, 'unrelated signed device question survives this edit');

      return;
    }
    if (reviewUt) {
      const ut = { ...input, phase: 'ut' as const };
      const answer = ['# Review', '## 结论', '**审查结论**: 通过', '```issue-verification', YAML.stringify([{
        issue: strengthIssue, verdict: layerConflict ? 'confirmed' : 'refuted',
        evidence: layerConflict ? '验收要求观察实际选卡页的空态和按钮，当前 it() 只检查数据，原层级应由验收方校正。'
          : `实际用例 [AC-2] shows banks 位于 \`${REAL_CHAIN_TEST}:2\`，核对 \`${REAL_CHAIN_MODEL}:1\` 及其生产辅助依赖。`,
        ...(layerConflict ? { repair_owner: 'spec' } : {}),
        production_paths: [REAL_CHAIN_MODEL, helper],
      }]).trimEnd(), '```', ''].join('\n');
      completePriorCall('review', 'i2', { ...savedReview, material: { ...savedReview.material,
        acceptanceReviewFiles: [...strength.files, REAL_CHAIN_MODEL, helper] } }, { path: reviewRel, text: answer });
      for (const phase of scope.phase_chain) await recordCurrentCheck(phase);
      if (layerConflict) {
        const problem = resolveCompletionDisposition(input).completionBlocking.find(problem => problem.id === strengthIssue);
        assert.equal(problem?.owner, 'spec');
        assert(problem.files?.some(file => file.endsWith('acceptance.yaml')));
        assert(!readDeviceAcceptanceStrength(input).length && nativeRuns === 0);
        releaseRunOwner(runDir, owner.token);
        return;
      }
      const baseline = loadPhaseEvidenceManifest(root, feature, 'ut');
      assert(baseline?.integrityOk && !baseline.manifest.inputs.some(entry => entry.path === helper));
      assert(readReusableCheckResult(ut), 'a Review reference does not expand the ordinary UT input list');
      write(REAL_CHAIN_SOURCE, read(REAL_CHAIN_SOURCE) + '\n// new ordinary UT input\n');
      assert.equal(readReusableCheckResult(ut), null);
      let attempts = 0;
      runtime.__testing_setRunHarnessPhase(async (_root, _framework, phase, _feature, _dry, _manifest, round) => {
        assert(round);
        if (phase === 'ut') assert(++attempts <= 2, 'same circumstances do not cause extra runs');
        return gate(phase, round.attemptId, phase === 'ut' ? attempts : 0);
      });
      append({ type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting', run_disposition: 'WAITING', run_wait_kind: 'external' });
      releaseRunOwner(runDir, owner.token);
      await runtime.main({ args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
        layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
        authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        executor: { async execute(context) {
          assert.fail('the pending UT check needs no new author invocation: ' + context.phase);
        } },
      });
      const journal = readEvents();
      const utEnds = journal.filter(event => event.type === 'harness_end' && event.phase === 'ut');
      const verdicts = journal.filter(event => event.type === 'phase_verdict' && event.phase === 'ut').map(event => event.verdict);
      assert.equal(attempts, 2);
      assert.deepEqual(verdicts, ['PASS', 'PASS'], 'the raw checker conclusions are retained');
      assert.equal(rejectedNativeInputs, productDrift ? 1 : 0, 'only actual product drift fails the check input comparison');
      assert.equal(utEnds.length, 3);
      assert.equal(utEnds[1].related_input_snapshot, undefined, 'an unpublished invocation cannot adopt the bytes observed on return');
      assert.equal(utEnds[1].verdict, undefined, 'an unpublished invocation has no effective UT result');
      if (neverPublish) {
        assert.equal(utEnds[2].verdict, undefined);
        assert.equal(readReusableCheckResult(ut), null);
        assert(journal.some(event => event.type === 'phase_halt' && event.halt_reason === 'no_progress_guard'));
        return;
      }
      const hash = createHash('sha256').update(read(REAL_CHAIN_SOURCE)).digest('hex');
      assert.equal(utEnds[2].verdict, 'PASS');
      assert.equal((utEnds[2].related_input_snapshot as ArtifactSnapshot)[REAL_CHAIN_SOURCE].contentHash, hash);
      assert(readReusableCheckResult(ut));
      return;
    }
    completePriorCall('review', 'i2', savedReview, { path: reviewRel, text: reviewReport });
    for (const phase of dispatchOnly ? scope.phase_chain : ['testing'] as const) await recordCurrentCheck(phase);
    const initialDisposition = resolveCompletionDisposition(input);
    const historical = initialDisposition.completionBlocking.find(problem => problem.id === 'open_finding:CR-002' && problem.action === 'verify');
    assert(historical?.item_fingerprint && historical.evidence?.length);
    const initialStrength = readTaggedAcceptanceStrength(input).find(item => item.issue === strengthIssue);
    if (dispatchOnly) {
      assert(initialStrength && 'rejectionReason' in initialStrength && initialStrength.rejectionReason);
      assert.match(initialStrength.rejectionReason, /准确名称|未纳入/);
      assert(initialDisposition.completionBlocking.find(problem => problem.id === strengthIssue)?.detail.includes(initialStrength.rejectionReason));
      const { staticReviewInputPath } = require('../../scripts/utils/verifier-material') as typeof import('../../scripts/utils/verifier-material');
      const { resolveCurrentDisposition } = require('../../scripts/utils/check-disposition') as typeof import('../../scripts/utils/check-disposition');
      const review = { ...input, phase: 'review' };
      const selectReviewInput = staticReviewInputPath(review);
      const observation = readCurrentCheckObservation(review);
      const reviewed = resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: [historical] });
      completePriorCall('review', 'i3', { material: { ...savedReview.material,
        acceptanceReviewFiles: [...strength.files, REAL_CHAIN_MODEL] },
        evaluation: { ...currentCompletionEvaluation({ ...input, chain: ['review'] }, reviewed),
          inputs: Object.fromEntries(Object.entries(observation.inputs).filter(([file]) => selectReviewInput(file))) },
      }, { path: reviewRel, text: reviewReport + '\n<!-- second signed delivery -->\n' });
    }
    const reviewResponse = ['# Review', '## 结论', '**审查结论**: 通过', '```issue-verification', YAML.stringify([{
      issue: 'CR-002', verdict: 'refuted', evidence: `item_fingerprint: ${historical.item_fingerprint}; 对照原件 \`${historical.evidence[0]}:7\`，当前源码 \`${REAL_CHAIN_MODEL}:1\` 的模型定义无此缺陷。`,
      production_paths: [REAL_CHAIN_MODEL],
    }]).trimEnd(), '```', ''].join('\n');

    if (!dispatchOnly) {
      completePriorCall('review', 'i3', { material: { purpose: 'review', segments: [] },
        evaluation: { ...savedReview.evaluation!, disposition: initialDisposition } }, { path: reviewRel, text: reviewResponse });
      assert(!resolveCompletionDisposition(input).completionBlocking.some(problem => problem.id === 'open_finding:CR-002'));
      preparationAttempt = 'i4';
      derived = `${base}/testing/reports/20261130T000000Z/hylyre/test-plan.hylyre.md`;
      completePriorCall('work-unit-author', preparationAttempt, undefined, { path: derived, text: plan(true) });
      const preparation = executionRequestForInvoke(runDir, `work-unit-author-${preparationAttempt}`)?.request;
      assert.equal(preparation?.purpose, 'testing-preparation');
      assert.equal(preparation.write_boundary?.domains[0]?.path, derived);
      const reportsDir = path.resolve(root, base, 'testing/reports');
      const startMs = Date.now();
      append({ type: 'harness_start', phase: 'testing', invoke_id: `testing-${preparationAttempt}` });
      const result = await gate('testing', preparationAttempt);
      const endMs = Date.now();
      append({ type: 'harness_end', phase: 'testing', invoke_id: `testing-${preparationAttempt}`, timed_out: result.timedOut, exit_code: result.exitCode });
      assert.equal(runtime.commitGateDeviceEvidenceProposal(root, feature, runId, { projectRoot: root, reportsDir,
        attemptId: preparationAttempt, expectedTarget: { serial: null, target_kind: null, session_id: null }, harnessWindow: { startMs, endMs } }), null);
      assertNativeResult();
      releaseRunOwner(runDir, owner.token);
      return;
    }
    append({ type: 'run_end', status: 'HALTED', halt_reason: 'executor_waiting', run_disposition: 'WAITING', run_wait_kind: 'external' });
    releaseRunOwner(runDir, owner.token);
    const code = await runtime.main({ args: ['--feature', feature, '--resume', runId, '--foreground-ok'],
      layout: { kind: 'consumer', projectRoot: root, frameworkRoot, frameworkRel: 'framework' },
      authorization: { mode: 'goal_mode', autonomyAuthorized: true },
      executionControls: { signal: stop.signal },
      executor: { async execute(context) {
        const original = executionRequestForInvoke(runDir, `${context.phase}-${context.attemptId}`);
        assert(original?.request.write_boundary, 'runtime must persist the signed request before it calls the executor');
        const { request } = original;
        calls.push(request.purpose ?? context.phase);
        if (request.purpose === 'testing-preparation') {
          assert(!derived, 'the already prepared derived plan is not requested again');
          preparationAttempt = context.attemptId;
          const boundary = request.write_boundary!;
          assert.equal(boundary.domains.length, 1);
          derived = boundary.domains[0].path;
          assert.match(derived, /\/testing\/reports\/[^/]+\/hylyre\/test-plan\.hylyre\.md$/);
          assert(workUnitMayWritePath(boundary, derived));
          for (const file of [`${path.posix.dirname(derived)}/trace.json`, `${base}/testing/notes.md`, `${base}/testing/reports/derive-hint-from-plan.json`]) {
            assert(!workUnitMayWritePath(boundary, file), `narrow author cannot write ${file}`);
          }
          write(derived, plan(true));
          // The runner still settles the signed return. The checker consumes it below under the same attempt ID.
          stop.abort();
        } else assert.fail(`unexpected ${context.phase} author for this Testing route: ${JSON.stringify({
          topics: context.workInput?.material.acceptanceReview, problems: context.workInput?.evaluation?.disposition.completionBlocking,
        })}`);
        return { phase: context.phase, status: 'passed', exitCode: 0, stdout: '', stderr: '', command: 'controlled author return', completion_observed: true };
      } },
    });
    const events = readEvents();
    assert(derived && preparationAttempt, JSON.stringify({ code, calls, terminal: events.slice(-4) }));
    assert.deepEqual(calls, ['testing-preparation'], 'two same-input Review deliveries must let the actual runtime dispatch Testing without a third Review');
    const pendingStrength = resolveCompletionDisposition(input).completionBlocking.find(problem => problem.id === strengthIssue);
    assert.match(pendingStrength?.detail ?? '', /evidence.*准确名称.*\[AC-2\] shows banks/,
      'after both signed deliveries the pending item still reports the actual missing evidence');
    assert(events.some(event => event.type === 'agent_invoke_end' && event.invoke_id === `work-unit-author-${preparationAttempt}`
      && event.exit_code === 0 && event.completion_observed === true));
    assert(events.some(event => event.type === 'phase_write_observed' && event.invoke_id === `work-unit-author-${preparationAttempt}`
      && (event.owned as { path: string }[])?.some(write => write.path === derived)), 'runtime attributes the actual plan to its signed author');
    await gate('testing', preparationAttempt);

    function assertNativeResult() {
      const receipt = JSON.parse(read(`${base}/testing/reports/device-test-run.meta.json`));
      const trace = JSON.parse(read(receipt.trace_path));
      assert.equal(trace.outcome, failDevice ? 'partial' : 'success');
      const behavior = trace.cases.find((item: { id: string }) => item.id === 'TC-001');
      assert.equal(behavior.ac_ref, 'AC-1');
      assert.equal(behavior.steps[1].selector.request.value, 'open_card_title');
      assert.equal(behavior.steps[1].outcome.status, failDevice ? 'failed' : 'passed');
      const disposition = resolveCompletionDisposition(input);
      assert(!disposition.completionBlocking.some(problem => problem.id === 'open_finding:CR-002'), JSON.stringify(disposition.completionBlocking));
      const deviceFailure = disposition.completionBlocking.find(problem => problem.id === 'open_finding:testing_failure_routing_TC-001_s1');
      if (failDevice) {
        assert.equal(behavior.steps[1].outcome.failure.code, 'assertion.mismatch');
        assert.equal(deviceFailure?.owner, 'coding', JSON.stringify(disposition.completionBlocking));
        assert(!disposition.completionEligible);
      } else assert.equal(deviceFailure, undefined);
      const result = JSON.parse(read(`${base}/testing/reports/script-report.json`)).checks
        .find((check: { id: string }) => check.id === 'device_test_run');
      assert.equal(result?.status, failDevice ? 'FAIL' : 'PASS');
      const evidence = JSON.parse(read(`${base}/testing/reports/device-test-evidence.json`));
      assert.equal(evidence.goal_run_id, runId);
      assert.equal(evidence.attempt_id, preparationAttempt);
      assert.equal(evidence.artifact_binding.trace_path, receipt.trace_path);
    }
  } finally {
    mutableHdc.resolveExecutionDeviceIdentity = deviceIdentity;
    runtime.__testing_resetGoalRunnerSeams();
    if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
    else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export async function runAll(): Promise<UnitCaseResult[]> {
  return runUnitCasesAsync([
    { name: 'exhausted Review questions with a historical finding let managed Testing consume its signed preparation', run: () => runPreparation('dispatch') },
    { name: 'successful native evidence is bound to its signed preparation and preserves the closed Review finding', run: () => runPreparation('success') },
    { name: 'a native assertion failure still routes to coding', run: () => runPreparation('failure') },
    { name: 'an initially green weak device assertion dispatches a signed Testing preparation without unrelated work', run: () => runPreparation('device-preparation') },
    { name: 'a signed device assertion repair reopens only its Review question and executes Testing without upstream execution', run: () => runPreparation('device-assertions') },
    { name: 'refreshing only the testing report does not redispatch a work unit with bound device evidence', run: () => runPreparation('report-refresh') },
    { name: 'refreshing only the testing summary does not redispatch a work unit with bound device evidence', run: () => runPreparation('summary-refresh') },
    { name: 'normal first Review issues distinct device AC, BD and NFR questions with UT disabled and no native result', run: () => runPreparation('device-only-questions') },
    { name: '523706 AC-11 asks Review for separate return actions and a distinguishing arrow observation', run: () => runPreparation('device-back-observation') },
    { name: 'device Review accepts AC-9 observations and discloses unmeasured product latency without blaming Coding for driver overhead',
      run: () => runPreparation('device-performance') },
    { name: 'an independently diagnosed unit layer mismatch returns the approved page behavior to its original definition owner',
      run: () => runPreparation('ut-layer-conflict') },
    { name: 'formal UT runs again with stable ordinary product inputs if the first execution sees drift', run: () => runPreparation('ut-product-drift') },
    { name: 'formal UT automatically retries an unpublished result on unchanged input', run: () => runPreparation('ut-publish-retry') },
    { name: 'formal UT stops after the same inputs fail to publish twice', run: () => runPreparation('ut-unpublished') },
  ]);
}
