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

async function runPreparation(scenario: 'dispatch' | 'success' | 'failure' | 'ut-product-drift' | 'ut-publish-retry' | 'ut-unpublished') {
  const dispatchOnly = scenario === 'dispatch';
  const failDevice = scenario === 'failure';
  const reviewUt = scenario.startsWith('ut-');
  const productDrift = scenario === 'ut-product-drift';
  const neverPublish = scenario === 'ut-unpublished';
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'testing-preparation-')));
  const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'checkpoint');
  const mutableHdc = require(require.resolve('../../../profiles/hmos-app/harness/hdc-runner')) as typeof hdc;
  const deviceIdentity = mutableHdc.resolveExecutionDeviceIdentity;
  mutableHdc.resolveExecutionDeviceIdentity = () => ({ device: null, display_env: '' });
  try {
    const frameworkRoot = path.join(root, 'framework'), harnessDir = path.join(frameworkRoot, 'harness');
    // Both runner and checker use explicit roots in-process. The framework inputs stay read-only.
    const link = (relative: string) => fs.symlinkSync(path.join(SOURCE_REPO_ROOT, relative), path.join(frameworkRoot, relative),
      process.platform === 'win32' ? 'junction' : 'dir');
    fs.mkdirSync(path.join(frameworkRoot, 'profiles'), { recursive: true });
    for (const relative of ['harness', 'specs', 'skills', 'agents', 'workflows', 'templates', 'docs', 'profiles/hmos-app']) link(relative);
    synthesizeTestChainProfile(frameworkRoot);
    const fixtureProfile = path.join(frameworkRoot, 'profiles/test-chain/profile.yaml');
    fs.writeFileSync(fixtureProfile, fs.readFileSync(fixtureProfile, 'utf8').replace('provider: hylyre_visual_diff, severity: MAJOR', 'provider: none, severity: SKIP'));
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
    const { readTaggedAcceptanceStrength } = require(path.join(harnessDir, 'scripts/utils/acceptance-review-strength')) as typeof import('../../scripts/utils/acceptance-review-strength');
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
    const executeFakeDevice = fakeDevice.runHylyreDeviceTest;
    fakeDevice.runHylyreDeviceTest = (options: unknown) => {
      const started = new Date().toISOString(), result = executeFakeDevice(options);
      const file = `${base}/testing/reports/device-test-run.meta.json`;
      const meta = JSON.parse(read(file));
      write(file, JSON.stringify({ ...meta, run_started_at: started, run_duration_ms: Date.parse(meta.run_ended_at) - Date.parse(started) }));
      return result;
    };
    const facts = `${base}/context/facts.md`;
    fs.unlinkSync(path.resolve(root, facts));
    write(REAL_CHAIN_SOURCE, [read(REAL_CHAIN_SOURCE), "// Test fixture selector .id('bank_row_cmb')",
      ...(failDevice ? [] : ["// Test fixture selector .id('open_card_title')"]), ''].join('\n'));
    write(REAL_CHAIN_TEST, "import { describe, it, expect } from '@ohos/hypium';\ndescribe('banks',()=>{it('[AC-2] shows banks',0,()=>{expect(1).assertEqual(1);});});\n");
    write(`${base}/ut/reports/coverage-evidence.json`, JSON.stringify({ schema_version: '1.0', feature, primary_evidence_source: 'ut_tags',
      sources: { ut_tags: [REAL_CHAIN_TEST] }, mappings: [{ scope_id: 'AC-2', scope_kind: 'acceptance_criterion', evidence_source: 'ut_tags' }] }));
    const helper = project.modulePath + '/src/main/ets/ReviewUtHelper.ets';
    if (reviewUt) {
      const acceptanceRel = `${base}/acceptance.yaml`;
      const acceptance = YAML.parse(read(acceptanceRel));
      acceptance.criteria = acceptance.criteria.filter((item: { id: string }) => item.id === 'AC-2');
      acceptance.criteria[0].ut_layer = 'unit';
      write(acceptanceRel, YAML.stringify(acceptance));
      assert(!YAML.parse(read(`${base}/contracts.yaml`)).files.includes(helper));
      write(helper, 'export const normalizedBankCount = 1;\n');
    }
    const plan = (derived: boolean) => [
      derived ? '# 派生 Hylyre 计划' : '# 测试计划', '## 测试用例',
      `| 用例编号 | 用例名称 | 前置条件 | 测试步骤 | 预期结果 | 优先级 | 关联 AC |${derived ? '' : ' 执行通道 |'}`,
      `|---|---|---|---|---|---|---|${derived ? '' : '---|'}`,
      `| TC-001 | 银行条目进入开卡流程 | 银行列表 | ${derived ? '{"touch":{"by_id":"bank_row_cmb"}}; {"wait_for":{"by_id":"open_card_title"}}' : '点击银行条目'} | 显示开卡申请 | P0 | AC-1 |${derived ? '' : ' hylyre |'}`,
      `| TC-002 | 打开银行列表 | 开卡入口 | ${derived ? '{"back":{}}; {"wait_for":{"by_id":"bank_row_cmb"}}' : '返回列表并核对银行条目'} | 显示招商银行 | P1 | AC-2 |${derived ? '' : ' hylyre |'}`, '',
    ].join('\n');
    write(`${base}/testing/test-plan.md`, plan(false));
    const reviewRel = `${base}/review/review-report.md`;
    const strengthIssue = 'acceptance_test_strength_AC-2';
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
      requestedPhases: reviewUt ? ['review', 'ut'] : dispatchOnly ? ['review', 'ut', 'testing'] : ['coding', 'review', 'ut', 'testing'],
      ...(reviewUt ? { impact: { userVisibleBehaviorChange: false, reason: '只复验已有单元断言', basisPaths: [REAL_CHAIN_MODEL] } } : {}), overwrite: true });
    assert(scope.phase_chain.includes('review') && scope.phase_chain.includes('ut') && scope.phase_chain.includes('testing') !== reviewUt, JSON.stringify(scope));
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, adapter: 'codex', requirement,
      execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
    createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: scope.phase_chain });
    const runDir = path.resolve(root, manifest.report_dir);
    const readEvents = () => read(path.join(runDir, 'events.jsonl')).trim().split('\n').map(line => JSON.parse(line) as Record<string, unknown>);
    const calls: string[] = [];
    let derived: string | undefined;
    let preparationAttempt: string | undefined;
    let reviewCount = 1;
    let preparedAfterReview = 0;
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
    const gate = async (phase: Phase, attemptId = 'i1', formalUtAttempt = 0) => {
      const gateEnv = { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: attemptId,
        MAISON_GOAL_ATTEMPT_PHASE: 'work-unit-author', MAISON_GOAL_GATE_HARNESS: '1' };
      const saved = Object.fromEntries(Object.keys(gateEnv).map(key => [key, process.env[key]]));
      Object.assign(process.env, gateEnv);
      try {
        const ctx: CheckContext = { projectRoot: root, frameworkRoot, harnessRoot: harnessDir, frameworkRel: 'framework', feature, phase,
          featureSpec: loader.loadFeatureSpec(feature), phaseRule: loader.loadPhaseRule(phase), resolvedProfile };
        let nativeInputs: Parameters<NonNullable<CheckContext['bindNativeUtInputs']>>[0] | undefined;
        if (reviewUt && phase === 'ut') {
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
          : (await testing.default.check(ctx)).filter(check => ['device_test_run', 'device_test_evidence'].includes(check.id) || check.id.startsWith('testing_failure_routing_')))
          : [{ id: reviewUt && phase === 'ut' ? 'ut_hvigor_test' : `${phase}_fixture_observation`, category: 'structure' as const, severity: 'BLOCKER' as const,
            status: 'PASS' as const, description: 'upstream check', details: 'isolated upstream checker result' }];
        if (reviewUt && phase === 'ut') {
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
        const evidence = resolvePhaseEvidenceManifest({ projectRoot: root, frameworkRoot, feature, phase,
          requirementSha: computeRunRequirementSha(root, feature, runId),
          ...(reviewUt && phase === 'ut' ? { ...utBindings(), extraInputs: [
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
    const control = ensureRunControl(runDir, runId);
    const owner = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'session', owner_id: 'first-review-fixture', lease_ms: 60_000 });
    assert(owner.ok);
    const input = { projectRoot: root, frameworkRoot, feature, runId, chain: scope.phase_chain, executionScope: scope };
    const strength = readTaggedAcceptanceStrength(input).find(item => item.issue === strengthIssue);
    assert(strength && 'digest' in strength);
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
    const recordCurrentCheck = async (phase: Phase) => {
      const result = await gate(phase);
      const observation = readCurrentCheckObservation({ ...input, phase });
      const snapshot = phase === 'ut' ? observation.publishedInputs : observation.inputs;
      append({ type: 'harness_start', phase, invoke_id: `${phase}-i1`, related_input_snapshot: snapshot });
      append({ type: 'harness_end', phase, invoke_id: `${phase}-i1`, timed_out: false, exit_code: result.exitCode,
        ...(phase === 'ut' ? { verdict: result.exitCode === 0 ? 'PASS' : 'FAIL' } : {}), related_input_snapshot: snapshot });
    };
    append({ type: 'run_start', run_id: runId, chain: scope.phase_chain });
    completePriorCall('work-unit-author', 'i1');
    if (reviewUt) {
      const ut = { ...input, phase: 'ut' as const };
      const answer = ['# Review', '## 结论', '**审查结论**: 通过', '```issue-verification', YAML.stringify([{
        issue: strengthIssue, verdict: 'refuted', evidence: `实际用例 [AC-2] shows banks 位于 \`${REAL_CHAIN_TEST}:2\`，核对 \`${REAL_CHAIN_MODEL}:1\` 及其生产辅助依赖。`,
        production_paths: [REAL_CHAIN_MODEL, helper],
      }]).trimEnd(), '```', ''].join('\n');
      completePriorCall('review', 'i2', { ...savedReview, material: { ...savedReview.material,
        acceptanceReviewFiles: [...strength.files, REAL_CHAIN_MODEL, helper] } }, { path: reviewRel, text: answer });
      for (const phase of scope.phase_chain) await recordCurrentCheck(phase);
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
      if (failDevice) assertSignedRetestEvidence();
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
        if (request.purpose === 'review') {
          reviewCount++;
          assert.equal(reviewCount, 2, 'Testing must receive its preparation before a third Review on the same inputs');
          assert.deepEqual(context.workInput?.material.acceptanceReview?.[strengthIssue], [strength.digest],
            'signed Review must deliver the pending strength question');
          assert(context.workInput?.material.acceptanceReviewFiles?.includes(REAL_CHAIN_MODEL), 'a declared current production dependency is included in the follow-up');
          assert(initialStrength && 'rejectionReason' in initialStrength && context.instruction?.includes(`${strengthIssue}：${initialStrength.rejectionReason}`),
            'the concrete reader rejection belongs to its issue in the second signed request');
          assert(context.workInput?.evaluation?.disposition.completionBlocking.some(problem => problem.id === 'open_finding:CR-002'),
            'the same Review report must have a second, still-pending historical finding');
          write(reviewRel, reviewReport + '\n<!-- second observed delivery -->\n');
        } else if (request.purpose === 'testing-preparation') {
          assert(!derived, 'the already prepared derived plan is not requested again');
          preparedAfterReview = reviewCount;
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
        } else assert.fail(`unexpected ${context.phase} author for this Testing route`);
        return { phase: context.phase, status: 'passed', exitCode: 0, stdout: '', stderr: '', command: 'controlled author return', completion_observed: true };
      } },
    });
    const events = readEvents();
    assert(derived && preparationAttempt, JSON.stringify({ code, calls, terminal: events.slice(-4) }));
    assert.equal(preparedAfterReview, 2, 'after two same-input deliveries, testing preparation is executable while the historical Review finding is pending');
    assert.equal(reviewCount, 2);
    const pendingStrength = resolveCompletionDisposition(input).completionBlocking.find(problem => problem.id === strengthIssue);
    assert.match(pendingStrength?.detail ?? '', /evidence.*准确名称.*\[AC-2\] shows banks/,
      'after both signed deliveries the pending item still reports the actual missing evidence');
    assert(events.some(event => event.type === 'agent_invoke_end' && event.invoke_id === `work-unit-author-${preparationAttempt}`
      && event.exit_code === 0 && event.completion_observed === true));
    assert(events.some(event => event.type === 'phase_write_observed' && event.invoke_id === `work-unit-author-${preparationAttempt}`
      && (event.owned as { path: string }[])?.some(write => write.path === derived)), 'runtime attributes the actual plan to its signed author');
    await gate('testing', preparationAttempt);

    function assertSignedRetestEvidence() {
      const { readPendingTestingRetests } = require('../../scripts/utils/testing-trace-gates') as typeof import('../../scripts/utils/testing-trace-gates');
      const { requireV1ForGate } = require('../../scripts/utils/hylyre-result-protocol') as typeof import('../../scripts/utils/hylyre-result-protocol');
      const { computeExecutionKey } = require('../../../profiles/hmos-app/harness/execution-key') as typeof import('../../../profiles/hmos-app/harness/execution-key');
      const hapPath = 'isolated-retest.hap', hapBytes = 'controlled HAP bytes\n';
      const hap = createHash('sha256').update(hapBytes).digest('hex');
      write(hapPath, hapBytes);
      const { mtimeMs, size } = fs.statSync(path.resolve(root, hapPath));
      write(`${base}/testing/reports/device-test-install.meta.json`, JSON.stringify({ hapPath, hapMtimeMs: mtimeMs, hapSizeBytes: size, hapSha256: hap }));
      const publish = (stamp: string, caseId: string, nativeTrace: string, expected: string, offset: number) => {
        const fixture = path.join(frameworkRoot, 'profiles/hmos-app/vendor/hylyre/src/hylyre/contracts/golden/trace/valid', nativeTrace);
        const trace = JSON.parse(read(fixture));
        trace.feature = feature;
        trace.cases[0].id = caseId;
        for (const call of trace.tool_calls) call.case = caseId;
        assert(requireV1ForGate(trace, { frameworkRoot }).ok);
        const directory = `${base}/testing/reports/${stamp}/hylyre`;
        const planPath = `${directory}/test-plan.hylyre.md`, tracePath = `${directory}/trace.json`;
        const planBytes = plan(true).replace('TC-001', caseId).replace('显示开卡申请', expected);
        const traceBytes = JSON.stringify(trace);
        write(planPath, planBytes);
        write(tracePath, traceBytes);
        const inputs = { hap_sha256_full: hap, derived_plan_sha256: createHash('sha256').update(planBytes).digest('hex'),
          profile: 'test-chain', device: 'isolated-test', display_env: '', reset_mode: 'warm' as const,
          hylyre_version: null, manifest_version: null, tool_config_sha256: '', flags: [] };
        write(`${directory}/execution-key.json`, JSON.stringify({ schema_version: '1.0', execution_key: computeExecutionKey(inputs), inputs,
          trace_path: tracePath, trace_sha256: createHash('sha256').update(traceBytes).digest('hex'), outcome: trace.outcome,
          run_started_at: new Date(Date.parse(manifest.created_at) + offset).toISOString() }));
        return [tracePath, planPath];
      };
      const original = publish('20261201T000100Z', 'TC-081', 'capture-unavailable-evidence-incomplete.json', '显示开卡申请', 1000);
      const candidate = publish('20261201T000200Z', 'TC-091', 'all-passed.json', '显示开卡申请标题', 2000);
      const pending = (hash = hap) => readPendingTestingRetests({ ...input, currentHapSha256: hash }).find(finding => finding.route.caseId === 'TC-081');
      const question = pending()?.reviewCandidates.find(value => value.caseId === 'TC-091');
      assert(question, 'the actual native current-HAP retest reaches the accepted-scope review queue');
      const issue = 'testing_failure_routing_TC-081_s0';
      const work: WorkUnitInput = {
        material: { purpose: 'review', segments: [], acceptanceReview: { ...savedReview.material.acceptanceReview, [issue]: [question.digest] },
          acceptanceReviewFiles: [...original, ...candidate, ...(savedReview.material.acceptanceReviewFiles ?? [])] },
        evaluation: savedReview.evaluation,
      };
      const writeAnswers = (attempt: string, rows: { issue: string; verdict?: string; evidence: string }[]) => completePriorCall('review', attempt, work,
        { path: reviewRel, text: [reviewResponse.split('```issue-verification')[0], '```issue-verification', YAML.stringify(rows).trimEnd(), '```', ''].join('\n') });
      const verify = (attempt: string, citedPlan: string, citedCase: string) => writeAnswers(attempt, [{
        issue, verdict: 'refuted', evidence: `TC-081 与 ${citedCase} 的 native trace 观察同一触发和结果，计划仅更正结果文字。`
          + ` 原 trace ${original[0]}，原计划 \`${original[1]}\`，[新 trace](${candidate[0]}#L8)，新计划 ${citedPlan}。`,
      }]);
      verify('i5', `${candidate[1]}.bak`, 'TC-0910');
      const rejected = pending()?.reviewCandidates.find(value => value.digest === question.digest);
      assert(rejected && !rejected.answered && rejected.rejectionReason);
      assert(rejected.rejectionReason.includes(candidate[1]) && rejected.rejectionReason.includes('TC-091'),
        'the signed malformed citation stays queued and identifies the actual missing plan and candidate ID');
      assert(resolveCompletionDisposition(input).completionBlocking.find(problem => problem.id === `open_finding:${issue}`)?.detail.includes(rejected.rejectionReason),
        'the completion disposition explains the same missing review evidence against the actual HAP bytes');
      verify('i6', candidate[1], 'TC-091');
      assert.equal(pending(), undefined, 'a signed viable verdict with the matched four originals and both case IDs closes');
      assert(pending('b'.repeat(64)), 'a qualified Review verdict never substitutes for a current-HAP retest');
      completePriorCall('review', 'i7', work);
      assert.equal(pending(), undefined, 'a completed signed Review without an output preserves the prior usable retest decision');
      writeAnswers('i8', [{ issue: strengthIssue, verdict: 'unclear', evidence: '只有本轮断言强度问题收到答复。' }]);
      assert.equal(pending(), undefined, 'a signed answer to another issue also preserves this retest decision');
      writeAnswers('i9', [{ issue, evidence: '本题答复没有给 verdict。' }]);
      assert.match(pending()?.reviewCandidates[0]?.rejectionReason ?? '', /verdict 缺失/, 'an explicit unusable replacement leaves its diagnostic');
      completePriorCall('review', 'i10', work);
      assert.match(pending()?.reviewCandidates[0]?.rejectionReason ?? '', /verdict 缺失/, 'an omission does not hide an explicit invalid answer either');
      writeAnswers('i11', [{ issue, verdict: 'confirmed', evidence: '原触发和预期的复验仍未被证实。' }]);
      assert(pending()?.reviewCandidates[0]?.answered, 'an explicit contrary answer remains blocking');
    }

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
    { name: 'a native assertion failure routes to coding and a signed retest needs its original plan and exact case', run: () => runPreparation('failure') },
    { name: 'formal UT runs again with stable ordinary product inputs if the first execution sees drift', run: () => runPreparation('ut-product-drift') },
    { name: 'formal UT automatically retries an unpublished result on unchanged input', run: () => runPreparation('ut-publish-retry') },
    { name: 'formal UT stops after the same inputs fail to publish twice', run: () => runPreparation('ut-unpublished') },
  ]);
}
