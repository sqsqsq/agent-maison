import { CASE_FACTS, captureCaseFacts } from '../device-case-facts';
import { matchesNativeCaseOriginal, matchesNativeRequestStep } from '../native-request-steps';
import { effectiveForceDevice } from '../../../../harness/scripts/utils/managed-goal-invocation';
import * as fs from 'fs';
import * as path from 'path';
import { ensureHylyreReady, runHylyreDeviceTest, NATIVE_RESULT_PROTOCOL } from './device-test-run';
import { parseStepsRunOut } from '../../../../harness/scripts/utils/adhoc-ui-reset-meta';
import type { StepResultV1, CaseResultV1 } from '../../../../harness/scripts/utils/hylyre-result-protocol';
import type { RequestCheckContext, CheckResult } from '../../../../harness/scripts/utils/types';
import type { NormalizedDeviceTestCase } from '../../../../harness/scripts/utils/device-test-case-kernel';
import { extractDerivedPlanCases, parsePlannedStepsFromCell, requestDevicePlanProblems } from '../../../../harness/scripts/utils/derived-hylyre-plan';
import { applyFrozenDeviceEnv, applyPhaseEntryDeviceGate, selectDeviceExecutionTarget } from '../../../../harness/scripts/utils/device-readiness-gate';
import { dispatchDeviceTestInstall } from '../../../../harness/capability-registry';
import type { DeviceTestInstallResult } from './device-test-install';
import { loadAppBundleName, resolveExecutionDeviceIdentity } from '../hdc-runner';
import { computeHapSha256Full, installedHapDigest, probeInstalledHaps, readHapModuleIdentity } from '../build-fingerprint';
import { resolveHylyreToolConfig } from '../../../../harness/config';
import { findSameInvocationFailure, decideReuse, startExecutionKeyRun, writeExecutionKeyRecord, freezeRunArtifacts, restoreFrozenRunArtifacts, sha256Text, computeExecutionKey, type ExecutionKeyInputs } from '../execution-key';
import { CheckExecutionError, executeCheck } from '../../../../harness/scripts/utils/check-execution';
import { resolveAppSnapshotCacheAbs } from '../app-snapshot-warmup';
import { loadHylyreOutputSchema } from '../../../../harness/scripts/utils/hylyre-contract-schema';
import { validateLiteSchema } from '../../../../harness/scripts/utils/lite-json-schema';
import { reduceCase } from '../../../../harness/scripts/utils/hylyre-crossrow-verifier';
import { findFilesRecursive } from '../../../../harness/scripts/utils/find-files-recursive';
import { extractAcceptanceIdRefs } from '../../../../harness/scripts/utils/check-acceptance';
import { collectRequestDeviceAcceptance } from '../../../../harness/scripts/utils/acceptance-layering';
import type { AcceptanceSpec } from '../../../../harness/scripts/utils/types';
import { DEVICE_TEST_BUILD_RESULT, snapshotDeviceTestBuildInputs } from '../device-test-build-reuse';
import { resolveDeviceTestBuildMode, resolveDeviceTestProduct } from '../testing-build-conventions';
import { isBlockingCheck, isRequiredCheckGap } from '../../../../harness/scripts/utils/check-disposition';
import { realProjectPath } from '../../../../harness/scripts/utils/project-relative-path';
import type { RequestBuildArtifact } from '../../../../harness/scripts/utils/request-execution-inputs';
import { isHvigorBuildSuccessful, listBuildProfileModules } from '../hvigor-runner';

function reject(details: string, failure_kind?: string, logFile?: string): never {
  throw new CheckExecutionError({ id: 'request_device_native', category: 'structure', severity: 'BLOCKER', status: failure_kind ? 'SKIP' : 'FAIL', description: '专项设备测试未满足执行条件', details,
    ...(logFile ? { affected_files: [logFile] } : {}),
    ...(failure_kind ? { failure_kind, blocking_class: failure_kind === 'framework_bug' ? 'framework_internal' : 'externalBlocked' } : {}) });
}

function requestSourcePackage(ctx: RequestCheckContext): RequestBuildArtifact | undefined {
  if (!ctx.executionInputs || !ctx.request.origin_request) return undefined;
  const relative = (file: string) => path.relative(ctx.projectRoot, file).replace(/\\/g, '/');
  const verifiedArtifact = (file: string, sha256: string, module: string): RequestBuildArtifact | undefined =>
    typeof module === 'string' && module.trim() && /^[a-f0-9]{64}$/.test(sha256) && computeHapSha256Full(realProjectPath(ctx.projectRoot, file, 'request build HAP')) === sha256
      ? { path: file, sha256, module } : undefined;
  try {
    const report = ctx.request.managed_tool ? ctx.request.managed_tool.compileReport
      : path.join(path.dirname(ctx.request.origin_request), 'compile', 'compile-report.json');
    if (!report) throw new Error('缺同候选编译原件');
    const compile = JSON.parse(fs.readFileSync(report, 'utf8'));
    if (compile.request_file === relative(ctx.request.origin_request) && compile.execution?.executed && compile.execution.exitCode === 0
      && Array.isArray(compile.checks) && !compile.checks.some((check: CheckResult) => isBlockingCheck(check) || isRequiredCheckGap(check))
      && compile.execution_inputs?.sha256 === ctx.executionInputs.sha256
      && compile.execution_artifact) {
      const hap = compile.execution_artifact;
      const artifact = verifiedArtifact(hap.path, hap.sha256, hap.module);
      if (artifact) return artifact;
    }
  } catch { /* The existing build provider may independently establish this same package. */ }
  try {
    const build = JSON.parse(fs.readFileSync(path.join(ctx.reportDir, DEVICE_TEST_BUILD_RESULT), 'utf8'));
    const product = resolveDeviceTestProduct(ctx.projectRoot), mode = resolveDeviceTestBuildMode();
    if ((build.reused === true || build.buildSucceeded === true && build.hvigorExecuted && build.hvigorExitCode === 0
      || build.hvigor && isHvigorBuildSuccessful(build.hvigor))
      && build.resolvedProduct === product && build.resolvedBuildMode === mode && build.artifactValidation?.status === 'valid'
      && build.hapSha256Full && build.buildInputsSha256
      && build.buildInputsSha256 === snapshotDeviceTestBuildInputs(ctx.projectRoot, product, mode)?.sha256) {
      const file = relative(path.resolve(ctx.projectRoot, build.hapPath));
      const module = listBuildProfileModules(ctx.projectRoot).find(m => file.startsWith(relative(path.resolve(ctx.projectRoot, m.srcPath, 'build')) + '/'));
      if (module) return verifiedArtifact(file, build.hapSha256Full, module.name);
    }
  } catch { /* A device run without current source/package binding remains independently visible. */ }
}

function matchesSource(installed: ReturnType<typeof probeInstalledHaps>, artifact: RequestBuildArtifact): boolean {
  return installed?.length === 1 && installed[0].name === artifact.module && installed[0].sha256 === artifact.sha256;
}

/** The native steps-file entry has no Feature identity; assertions remain native v1 observations. */
export async function runRequestTests(ctx: RequestCheckContext) {
  const input = ctx.resolvedInputs.values.test_plan;
  const casesInput = ctx.resolvedInputs.values.cases;
  if (input?.state !== 'resolved' || typeof input.value !== 'string' || casesInput?.state !== 'resolved') reject('request testing requires cases and an explicit executable test_plan');
  const problem = requestDevicePlanProblems(input.value)[0];
  if (problem) reject(problem);
  const rows = extractDerivedPlanCases(input.value);
  const blueprint = ctx.request.blueprint;
  const acceptance = new Map(blueprint ? collectRequestDeviceAcceptance(casesInput.value as AcceptanceSpec, blueprint.acceptance_ids).map(item => [item.id.toUpperCase(), item]) : []);
  if (!blueprint) {
    const requested = casesInput.value as NormalizedDeviceTestCase[];
    if (rows.length !== requested.length || rows.some(row => !requested.some(item => item.id === row.tc_id))) reject('request plan must cover every requested case with an explicit expected result');
  }
  // An acceptance outside this request's device scope is only navigation: the case still runs, but cannot prove it.
  const plans = rows.map(row => {
    const refs = blueprint ? extractAcceptanceIdRefs(row.ac_ref) : [];
    const unlinked = refs.filter(id => !acceptance.has(id));
    const parsed = parsePlannedStepsFromCell(row.steps_raw);
    if (!parsed.ok) return reject(`invalid executable steps: ${row.tc_id}`);
    return { row, steps: parsed.steps, acceptance: refs.filter(id => acceptance.has(id)).map(id => acceptance.get(id)!), unlinked };
  });
  const schema = loadHylyreOutputSchema(ctx.frameworkRoot);
  if (!schema.ok) reject(schema.detail, 'framework_bug');
  const observeInstalled = ctx.request.managed_tool?.verifyExisting === true;
  const authorized = ctx.request.managed_tool?.installedTarget;
  const sourceScope = ctx.request.managed_tool?.sourceInstallTarget;
  const scoped = observeInstalled ? authorized : sourceScope;
  if (observeInstalled && !authorized) reject('原请求缺少可核实的已安装包授权，本次未触发设备操作。', 'verification_evidence_gap');
  const bundleName = observeInstalled ? authorized!.bundle : loadAppBundleName(ctx.projectRoot, details => reject(details));
  if (sourceScope && sourceScope.bundle !== bundleName) reject('当前工程应用包不在原用户授权范围内，未安装。', 'verification_evidence_gap');
  const sourceBound = !observeInstalled && Boolean((blueprint || ctx.request.managed_tool) && ctx.request.origin_request);
  let source = sourceBound ? requestSourcePackage(ctx) : undefined;
  const validateSourceScope = (artifact: RequestBuildArtifact | undefined) => {
    if (!sourceScope) return;
    const identity = artifact && readHapModuleIdentity(realProjectPath(ctx.projectRoot, artifact.path, 'authorized build HAP'));
    if (!artifact || !identity || identity.bundle !== sourceScope.bundle || identity.module !== artifact.module) {
      reject('当前编译原件、签名 HAP 或包标识无法绑定到原覆盖安装授权，未安装。', 'verification_evidence_gap');
    }
  };
  validateSourceScope(source);
  if (scoped) {
    const wrongTarget = (value: unknown): boolean => value !== null && typeof value === 'object'
      && Object.entries(value).some(([key, item]) => /^(?:bundle|bundle_?name|package_?name)$/i.test(key) ? item !== bundleName : wrongTarget(item));
    if (plans.some(plan => plan.steps.some(wrongTarget))) reject('所选步骤指定了其它应用包，本次未触发设备操作。', 'verification_evidence_gap');
    const device = selectDeviceExecutionTarget({ projectRoot: ctx.projectRoot, sessionId: 'request-' + ctx.request.request_sha256,
      ...(scoped.device ? { env: { ...process.env, HARNESS_HDC_TARGET: scoped.device } } : {}) });
    if (!device || scoped.device && device.target.serial !== scoped.device || scoped.excludedDevices?.includes(device.target.serial)) {
      reject('原请求允许的设备不可定位，本次未触发设备操作。', 'verification_evidence_gap');
    }
    applyFrozenDeviceEnv(process.env, device.env);
  }
  const inputs: ExecutionKeyInputs = { hap_sha256_full: null, derived_plan_sha256: sha256Text(JSON.stringify(plans.map(plan => ({ id: plan.row.tc_id, steps: plan.steps, expected: plan.row.expected, ...(blueprint ? { acceptance: plan.acceptance } : {}) })))),
    device: process.env.HARNESS_HDC_TARGET?.trim() || null, display_env: '', reset_mode: 'cold_restart', hylyre_version: null,
    manifest_version: null, profile: ctx.resolvedProfile.name, tool_config_sha256: sha256Text(JSON.stringify(resolveHylyreToolConfig(ctx.projectRoot))),
    flags: ['request_steps_file', 'cold_restart', 'skip_page_save', 'device_facts', 'bundle=' + bundleName,
      ...(ctx.executionInputs ? ['request_source=' + ctx.executionInputs.sha256] : [])] };
  const started = startExecutionKeyRun(ctx.reportDir, 'hylyre', inputs);
  const runDir = started.runDir; let record = started.record;
  const ready = ensureHylyreReady({ projectRoot: ctx.projectRoot, frameworkRoot: ctx.frameworkRoot, harnessRoot: ctx.harnessRoot, phase: 'testing', reportDir: runDir });
  if (!ready.ok) reject(ready.errors.map(error => error.message).join('; '), 'capability_missing');
  const identity = resolveExecutionDeviceIdentity();
  const before = probeInstalledHaps(bundleName, identity.device);
  let installedHap = sourceBound ? null : installedHapDigest(before);
  if (observeInstalled && (!identity.device || identity.device !== process.env.HARNESS_HDC_TARGET || !installedHap)) {
    reject('无法核实获准设备上已安装对象的包身份，本次未触发设备操作。', 'verification_evidence_gap');
  }
  if (source && identity.device && matchesSource(before, source)) {
    // A cache hit needs no wake or install. Use the gate's read-only target selection for this lookup.
    const reuseDevice = process.env.HARNESS_HDC_TARGET?.trim() || selectDeviceExecutionTarget({
      projectRoot: ctx.projectRoot, sessionId: 'request-' + ctx.request.request_sha256,
    })?.target.serial;
    if (reuseDevice === identity.device) installedHap = source.sha256;
  }
  let directlyInstalled = false;
  let bindingGap = '当前构建输入与本地 HAP 的对应关系未核实';
  Object.assign(inputs, { hap_sha256_full: installedHap, device: identity.device, display_env: identity.display_env, hylyre_version: ready.hylyreVersion, manifest_version: ready.manifestVersion,
    tool_config_sha256: sha256Text(JSON.stringify({ config: resolveHylyreToolConfig(ctx.projectRoot), python: ready.pythonPath, timeout: process.env.HARNESS_HYLYRE_RUN_TIMEOUT_MS ?? null })) });
  record = { ...record, inputs, execution_key: computeExecutionKey(inputs), ...(ctx.goalInvocation ? { goal_invocation: ctx.goalInvocation } : {}) }; writeExecutionKeyRecord(runDir, record);
  const caseArtifacts = plans.map((_, index) => ['device-test-run.log', 'device-test-run.meta.json', 'native-trace.json', 'native-report.md', 'request-steps.json', ...CASE_FACTS]
    .map(name => ({ top: 'case-' + (index + 1) + '/' + name, frozen: 'frozen.case-' + (index + 1) + '.' + name, group: 'execution' as const })));
  const installArtifacts = sourceBound ? ['hdc-app-install.log', 'device-test-install.meta.json'].map(top =>
    ({ top, frozen: 'frozen.' + top, group: 'execution' as const })) : [];
  const artifacts = [...caseArtifacts.flat(), ...installArtifacts];
  const hasOriginalCase = (previousRun: string, index: number) => {
    const caseName = 'case-' + (index + 1);
    const read = (file: string) => fs.readFileSync(path.join(previousRun, `frozen.${caseName}.${file}`), 'utf8');
    try {
      return matchesNativeCaseOriginal(ctx.reportDir, caseName, plans[index].steps,
        JSON.parse(read('request-steps.json')), JSON.parse(read('device-test-run.meta.json')), read('device-test-run.log'));
    } catch { return false; }
  };
  const priorFailure = () => ctx.goalInvocation && record.inputs.device && installedHap
    ? findSameInvocationFailure(ctx.reportDir, record.execution_key, ctx.goalInvocation, { excludeRunDir: runDir,
      artifacts: artifacts.filter(file => !CASE_FACTS.some(name => file.top.endsWith('/' + name))),
      usable: view => {
        for (const [index] of plans.entries()) {
          if (!hasOriginalCase(view.runDir, index)) return false;
          const file = path.join(view.runDir, 'frozen.case-' + (index + 1) + '.device-test-run.meta.json');
          const meta = JSON.parse(fs.readFileSync(file, 'utf8'));
          if (meta.device_setup || meta.run_failure_kind === 'device_locked') {
            const snapshot = require('../device-recovery-bridge').observeDeviceSnapshot(record.inputs.device);
            if (meta.device_setup && !snapshot?.systemSetup || meta.run_failure_kind === 'device_locked' && snapshot?.locked !== true) return false;
          }
        }
        return true;
      } }) : null;
  let failedInvocation = priorFailure();
  const previousCases = (allowSuccess: boolean) => caseArtifacts.map((files, index) => {
    if (failedInvocation) return failedInvocation;
    if (!allowSuccess || !installedHap || !record.inputs.device || effectiveForceDevice(ctx.forceDevice, ctx)) return null;
    const reuse = decideReuse(ctx.reportDir, record.execution_key, { artifacts: [...files, ...installArtifacts], excludeRunDir: runDir, invocation: ctx.goalInvocation }).reusable;
    return reuse && hasOriginalCase(reuse.runDir, index) ? reuse : null;
  });
  let reuseByCase = previousCases(true);
  if (!observeInstalled && reuseByCase.some(reuse => !reuse)) {
    const gate = await applyPhaseEntryDeviceGate({ projectRoot: ctx.projectRoot, phase: 'testing', startedBy: 'request-' + ctx.request.request_sha256,
      exactTarget: sourceScope?.device, log: message => console.error(message) });
    if (!gate.ok) reject(gate.reason ?? 'device not ready', 'device_blocked');
    const target = process.env.HARNESS_HDC_TARGET?.trim();
    const selected = resolveExecutionDeviceIdentity();
    if (sourceScope && (target !== sourceScope.device || selected.device !== sourceScope.device)) {
      reject('设备门结果超出已签发的唯一设备，未安装。', 'verification_evidence_gap');
    }
    if (sourceBound) source = requestSourcePackage(ctx);
    validateSourceScope(source);
    const observed = probeInstalledHaps(bundleName, selected.device);
    installedHap = sourceBound ? null : installedHapDigest(observed);
    if (source && target && selected.device === target) {
      const provider = ctx.resolvedProfile.capabilities['device_test.install']?.provider;
      if (!provider || provider === 'none') reject('专项 testing 未配置装机能力', 'capability_missing');
      const install = dispatchDeviceTestInstall(ctx, { projectRoot: ctx.projectRoot, frameworkRoot: ctx.frameworkRoot, harnessRoot: ctx.harnessRoot,
        phase: 'testing', reportDir: runDir, hapPath: realProjectPath(ctx.projectRoot, source.path, 'request install HAP'),
        expectedHapSha256Full: source.sha256, ...(sourceScope ? { forbidUninstall: true } : {}) }) as DeviceTestInstallResult;
      if (!install.ok || !install.executed || install.reused || !install.install?.ok || install.install.exitCode !== 0) {
        let failure: string | undefined;
        if (install.ok || install.hapSha256Full && install.hapSha256Full !== source.sha256) failure = 'verification_evidence_gap';
        else if (install.skippedByEnv || !install.probe.hdcPresent) failure = 'capability_missing';
        else if (!install.probe.available || install.install?.diagnosis?.kind === 'device_locked' || install.install?.diagnosis?.systemSetup) failure = 'device_blocked';
        reject(install.errors.map(error => error.message).join('; ') || install.install?.output || '当前设备未成功实装本轮 HAP', failure,
          install.logPath && path.relative(ctx.projectRoot, path.resolve(install.logPath)));
      }
      const afterInstall = probeInstalledHaps(bundleName, target);
      directlyInstalled = install.hapSha256Full === source.sha256 && Boolean(install.logPath)
        && installArtifacts.every(file => fs.existsSync(path.join(runDir, file.top)));
      installedHap = directlyInstalled && (!afterInstall || matchesSource(afterInstall, source)) ? source.sha256 : null;
      if (!directlyInstalled) bindingGap = '本轮安装回执缺失或完整摘要与构建包不符';
      else if (!installedHap) bindingGap = '装机后的设备回读与本轮 HAP 不符';
    } else if (sourceBound) {
      if (!target) bindingGap = '设备门未给出本轮 testing 的目标设备';
      else if (selected.device !== target) bindingGap = '本轮执行设备与设备门授权的目标不一致';
    }
    Object.assign(inputs, { hap_sha256_full: installedHap, device: selected.device, display_env: selected.display_env });
    const executionKey = computeExecutionKey(inputs);
    const sameKey = executionKey === record.execution_key;
    record = { ...record, inputs, execution_key: executionKey };
    writeExecutionKeyRecord(runDir, record);
    failedInvocation = priorFailure();
    reuseByCase = previousCases(sameKey || directlyInstalled && !before && !observed && identity.device === selected.device);
  }
  if (installArtifacts.length && !directlyInstalled && reuseByCase[0]) {
    restoreFrozenRunArtifacts(reuseByCase[0].runDir, runDir, installArtifacts);
  }
  if (sourceBound && ctx.request.managed_tool && !installedHap) {
    reject(bindingGap, 'verification_evidence_gap');
  }
  for (const [index] of plans.entries()) fs.mkdirSync(path.join(runDir, 'case-' + (index + 1)), { recursive: true });
  const checks: CheckResult[] = []; const evidence_paths: string[] = [];
  const executedCases = new Set<number>();
  const readStep = (value: unknown): StepResultV1 => {
    const issues = validateLiteSchema(value, { $ref: '#/$defs/stepResultV1', $defs: (schema.schema as { $defs?: unknown }).$defs });
    if (issues.length) reject('invalid native request StepResult: ' + JSON.stringify(issues), 'framework_bug');
    return value as StepResultV1;
  };
  for (const [caseIndex, plan] of plans.entries()) {
    const reuse = reuseByCase[caseIndex];
    const reportDir = path.join(runDir, 'case-' + (caseIndex + 1));
    const caseDescription = { tc_id: plan.row.tc_id, acceptance_ids: plan.acceptance.map(item => item.id), expected: plan.row.expected,
      ...(plan.unlinked.length ? { unlinked_acceptance_ids: plan.unlinked } : {}) };
    const caseChecks = executeCheck(ctx, () => {
      if (reuse) {
        restoreFrozenRunArtifacts(reuse.runDir, runDir, caseArtifacts[caseIndex]);
        for (const receipt of installArtifacts) evidence_paths.push(path.join(reuse.runDir, receipt.frozen));
      }
      const stepsFilePath = path.join(reportDir, 'request-steps.json');
      if (!reuse) fs.writeFileSync(stepsFilePath, JSON.stringify(plan.steps));
      const run = reuse ? { executed: true, exitCode: JSON.parse(fs.readFileSync(path.join(reportDir, 'device-test-run.meta.json'), 'utf8')).exit_code as number, logPath: path.join(reportDir, 'device-test-run.log') } : runHylyreDeviceTest({ projectRoot: ctx.projectRoot, frameworkRoot: ctx.frameworkRoot, harnessRoot: ctx.harnessRoot, phase: 'testing', reportDir, pythonPath: ready.pythonPath,
        derivedPlanPath: ctx.request.inputs.test_plan, stepsFilePath, reportOutPath: path.join(reportDir, 'native-report.md'), traceOutPath: path.join(reportDir, 'native-trace.json'),
        bundleName, deviceSn: record.inputs.device ?? undefined, coldRestart: true, skipPageSave: true, appSnapshotCacheAbs: resolveAppSnapshotCacheAbs(ctx.projectRoot) });
      const logFile = path.relative(ctx.projectRoot, run.logPath).replace(/\\/g, '/');
      const deviceUnavailable = 'trace' in run && (run.trace?.run_failure_kind === 'device_locked' || !!run.trace?.device_setup);
      const executionGap = deviceUnavailable ? 'device_blocked' : 'capability_missing';
      if (!run.executed) reject(`${plan.row.tc_id}: native request did not execute; inspect ${logFile}`, executionGap, logFile);
      const output = 'stdout' in run ? run.stdout : fs.readFileSync(run.logPath, 'utf8');
      const parsed = parseStepsRunOut(output, { native: true });
      if (parsed && 'rejection' in parsed) {
        reject(`${plan.row.tc_id}: native request rejected before execution (${parsed.rejection.code}): ${parsed.rejection.summary}; inspect ${logFile}`, undefined, logFile);
      }
      const batch = parsed?.batch;
      if (!batch || batch.result_protocol !== NATIVE_RESULT_PROTOCOL || typeof batch.executed !== 'number'
        || !Number.isInteger(batch.executed) || batch.executed < 1 || batch.executed > plan.steps.length
        || batch.total !== plan.steps.length || batch.results.length !== plan.steps.length) {
        if (run.exitCode === 0) reject(`${plan.row.tc_id}: native request exited successfully without a readable, complete v1 batch; inspect ${logFile}`, 'framework_bug', logFile);
        reject(`${plan.row.tc_id}: native request batch incomplete or failed (exit=${run.exitCode}); inspect ${logFile}`, executionGap, logFile);
      }
      const actual = batch.results.map((row, index) => {
        const step = readStep(row.step_result);
        if (step.index !== index || row.index !== index) reject('invalid native request step index', 'framework_bug');
        if (!matchesNativeRequestStep(plan.steps[index], row.step, step)) {
          reject(`${plan.row.tc_id}: native step ${index + 1} does not match the signed case step`, 'framework_bug', logFile);
        }
        return step;
      });
      const caseEvidence = [run.logPath, ...['request-steps.json', 'device-test-run.meta.json', 'native-trace.json', 'native-report.md']
        .map(name => path.join(reportDir, name)).filter(file => fs.existsSync(file))];
      // The tool does not check the written expectation; the caller judges it from these facts (plan 0dad87e7).
      const factsGap = captureCaseFacts(ctx, reportDir, ready.pythonPath, record.inputs.device ?? undefined, !!reuse);
      caseEvidence.push(...CASE_FACTS.map(name => path.join(reportDir, name)).filter(file => fs.existsSync(file)));
      const observedCase = { id: plan.row.tc_id, name: plan.row.name, priority: plan.row.priority,
        ac_ref: plan.row.ac_ref, notes: '', steps: actual, expected_check_mode: 'disabled_by_flag' } as const;
      const reduced = reduceCase(observedCase as CaseResultV1);
      const caseOriginal = path.join(reportDir, 'case-result.json');
      fs.writeFileSync(caseOriginal, JSON.stringify({ ...observedCase, ...reduced }) + '\n');
      caseEvidence.push(caseOriginal);
      // Passing means the steps ran and their native assertions held; the expectation itself stays the caller's to judge.
      const stepsOk = batch.executed === plan.steps.length && run.exitCode === 0 && actual.every(step => step.device_session === true && step.outcome.status === 'passed')
        && reduced.execution === 'completed' && reduced.evidence === 'complete';
      const ok = stepsOk && !factsGap;
      const domains = actual.flatMap(step => step.outcome.status === 'failed' ? [step.outcome.failure.domain] : step.outcome.status === 'blocked' ? [step.outcome.cause.type] : []);
      const failure_kind = domains.includes('internal') ? 'framework_bug' : domains.includes('capability') ? 'capability_missing' : domains.includes('infrastructure') ? 'device_blocked'
        : stepsOk && factsGap ? 'verification_evidence_gap' : undefined;
      // Only a validated case admits its observations. Raw output for a rejected case remains diagnostic.
      executedCases.add(caseIndex);
      evidence_paths.push(...caseEvidence, ...findFilesRecursive(reportDir, /^(?!frozen\.)/));
      const reuseNote = reuse ? ' (reused_by_execution_key)' : !installedHap && !sourceBound ? ' (installed HAP unreadable; no reuse)' : '';
      const judge = ctx.request.managed_tool ? '独立方' : '发起方';
      const appearance = ctx.request.managed_tool ? '版式由独立方核实' : '工具已执行，版式由发起方核实';
      const screenshot = fs.existsSync(path.join(reportDir, 'screenshot.png')) ? '本用例截图见 screenshot.png' : '本用例未取得可读截图';
      const factsNote = (factsGap ? `未留下真机事实：${factsGap}` : `预期未由工具核对，由${judge}读本用例真机事实判定（ui-texts.txt、ui-dump.json）`)
        + `；${appearance}；${screenshot}`;
      return [{ id: 'request_device_native', category: 'structure', severity: 'BLOCKER', status: ok ? 'PASS' : failure_kind ? 'SKIP' : 'FAIL', ...(failure_kind ? { failure_kind, blocking_class: failure_kind === 'framework_bug' ? 'framework_internal' : 'externalBlocked' } : {}), description: '专项设备用例原生步骤、断言与真机事实', details: plan.row.tc_id + reuseNote + ': ' + factsNote + '；' + JSON.stringify(reduced) + (plan.unlinked.length ? '\n未关联到该承诺：' + plan.unlinked.join(', ') + '（不在本次请求的设备范围内，本用例不能证明它）' : ''),
        structured: { request_device_case: caseDescription,
          request_device_case_source: {
            ...(ctx.request.inputs.test_plan ? { test_plan: path.relative(ctx.projectRoot, path.resolve(ctx.projectRoot, ctx.request.inputs.test_plan)).replace(/\\/g, '/') } : {}),
            original: path.relative(ctx.projectRoot, caseOriginal).replace(/\\/g, '/'),
          } },
        affected_files: caseEvidence.map(file => path.relative(ctx.projectRoot, file).replace(/\\/g, '/')),
        ...(ok ? {} : { suggestion: factsGap && stepsOk ? '本用例没留下真机事实，预期无从判定；重跑本用例。' : '核对原生步骤与断言的失败原件；manual、skipped 均不能通过。' }) }];
    }, 'request_device_native');
    checks.push(...caseChecks.map(check => check.structured ? check : { ...check,
      details: check.details.startsWith(plan.row.tc_id + ':') ? check.details : `${plan.row.tc_id}: ${check.details}`,
      structured: { request_device_case: caseDescription } }));
    if (source && installedHap && (!reuse || caseIndex === plans.length - 1)) {
      const current = probeInstalledHaps(bundleName, record.inputs.device);
      if (current ? !matchesSource(current, source) : !directlyInstalled) {
        bindingGap = current ? '测试期间设备上的包与本轮 HAP 不符' : '设备回读不可用且本轮没有实际安装凭据';
        installedHap = null;
        if (!failedInvocation) reuseByCase.fill(null, caseIndex + 1);
      }
    }
    if (observeInstalled && installedHapDigest(probeInstalledHaps(bundleName, record.inputs.device)) !== installedHap) {
      reject('实际设备上的安装对象在核验期间变更或不可读取，当前结果缺证。', 'verification_evidence_gap');
    }
  }
  const current = source && installedHap ? requestSourcePackage(ctx) : undefined;
  const evidence = current && current.sha256 === installedHap && current.path === source?.path && current.module === source.module
    && installArtifacts.every(file => fs.existsSync(path.join(runDir, file.top))) ? current : undefined;
  if (sourceBound && !evidence) {
    installedHap = null;
    inputs.hap_sha256_full = null;
    record = { ...record, inputs, execution_key: computeExecutionKey(inputs) };
  }
  if (failedInvocation) fs.unlinkSync(path.join(runDir, 'execution-key.json'));
  const frozen = freezeRunArtifacts(runDir, runDir, [...installArtifacts, ...caseArtifacts.flatMap((files, index) => executedCases.has(index) ? files : [])]);
  if (!failedInvocation) writeExecutionKeyRecord(runDir, { ...record, outcome: checks.every(check => check.status === 'PASS') ? 'success' : 'failed', timing_complete: frozen.length === artifacts.length, frozen_files: frozen });
  for (const entry of fs.readdirSync(runDir, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('frozen.')) evidence_paths.push(path.join(runDir, entry.name));
  }
  const total = checks.length, failed = checks.filter(check => check.status !== 'PASS').length;
  if (sourceBound) {
    if (evidence) ctx.executionArtifacts = [evidence];
    else {
      const { requestFailure } = require('../../../../harness/scripts/utils/request-phase') as typeof import('../../../../harness/scripts/utils/request-phase');
      checks.push({ ...requestFailure('request_input_unresolved', '已保留实际装机包的设备执行结果，当前源码对应的构建包尚未核实：' + bindingGap),
        status: 'SKIP', failure_kind: 'verification_evidence_gap', blocking_class: 'externalBlocked' });
    }
  }
  return { executed: executedCases.size > 0, total, failed, checks, evidence_paths: [...new Set(evidence_paths)] };
}
