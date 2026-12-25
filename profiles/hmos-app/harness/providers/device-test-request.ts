import { CASE_FACTS, captureCaseFacts, compareCaseScreens, comparableCaseScreen, observationScreenPreview } from '../device-case-facts';
import { lastScreenAction, matchesNativeCaseOriginal, nativeRequestStepMatch, nativeRequestUiTreeUnavailable, observationStepDecisionFacts } from '../native-request-steps';
import { effectiveForceDevice } from '../../../../harness/scripts/utils/managed-goal-invocation';
import * as fs from 'fs';
import * as path from 'path';
import { ensureHylyreReady, runHylyreDeviceTest, runAaForceStop, runAaStartPreflight, validateNativeObservationSteps, NATIVE_RESULT_PROTOCOL } from './device-test-run';
import { parseStepsRunOut } from '../../../../harness/scripts/utils/adhoc-ui-reset-meta';
import type { StepResultV1, CaseResultV1 } from '../../../../harness/scripts/utils/hylyre-result-protocol';
import type { RequestCheckContext, CheckResult } from '../../../../harness/scripts/utils/types';
import type { NormalizedDeviceTestCase } from '../../../../harness/scripts/utils/device-test-case-kernel';
import { extractDerivedPlanCases, parsePlannedStepsFromCell, requestDevicePlanProblems, requestDeviceObservationProblems, type HylyreResetIdentity } from '../../../../harness/scripts/utils/derived-hylyre-plan';
import { applyFrozenDeviceEnv, applyPhaseEntryDeviceGate, selectDeviceExecutionTarget } from '../../../../harness/scripts/utils/device-readiness-gate';
import { dispatchDeviceTestInstall } from '../../../../harness/capability-registry';
import type { DeviceTestInstallResult } from './device-test-install';
import { loadAppBundleName, resolveExecutionDeviceIdentity } from '../hdc-runner';
import { computeHapSha256Full, installedHapDigest, installedDeploymentGeneration, probeObservationInstallation, type InstalledDeploymentProof, type InstalledObservationSample, probeInstalledHaps, readHapModuleIdentity, matchInstalled, readDeviceType, declaredTestModules } from '../build-fingerprint';
import { collectDeployment, deploymentModules, selectDeployment } from '../deployment';
import { runDeviceTestAppBuild } from './device-test-build';
import { stableStringify } from '../../../../harness/scripts/utils/evidence-bytes';
import { orderedArtifacts } from '../../../../harness/scripts/utils/request-execution-inputs';
import { resolveHylyreToolConfig } from '../../../../harness/config';
import { findSameInvocationFailure, decideReuse, startExecutionKeyRun, writeExecutionKeyRecord, freezeRunArtifacts, restoreFrozenRunArtifacts, sha256Text, computeExecutionKey, type ExecutionKeyInputs } from '../execution-key';
import { CheckExecutionError, executeCheck } from '../../../../harness/scripts/utils/check-execution';
import { resolveAppSnapshotCacheAbs } from '../app-snapshot-warmup';
import { loadHylyreOutputSchema } from '../../../../harness/scripts/utils/hylyre-contract-schema';
import { validateLiteSchema } from '../../../../harness/scripts/utils/lite-json-schema';
import { reduceCase, requiredAssertions } from '../../../../harness/scripts/utils/hylyre-crossrow-verifier';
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
import { normalizePlannedStep } from '../../../../harness/scripts/utils/planned-step-normalizer';
import { resolveHylyreRuntimeWorkDir } from '../hylyre-spawn';
import { readRequestDeviceResetIdentity } from '../resolve-main-ability';
import { observeDeviceSnapshot } from '../device-recovery-bridge';

const nativeCaseFiles = ['device-test-run.log', 'device-test-run.meta.json', 'native-trace.json', 'native-report.md', 'request-steps.json'];
const beforeActionDir = 'before-action';
const requestCaseStart = {
  separateCases: true,
  guidance: '框架逐例尝试冷启动。前例停留的页面不能当作本例起点，实际打开的页面由应用决定。冷启动不清持久数据，precondition 只描述条件，不会导航。',
} as const;

export function readRequestDeviceCaseStart() { return requestCaseStart; }

// Application-level primitives only. Resets, app discovery, shell and system keys can escape the app.
const observationSteps = new Set(['touch', 'input', 'swipe', 'scroll', 'scroll_to', 'back', 'wait', 'wait_for', 'wait_gone',
  'wait_idle', 'assert_toast', 'drag', 'slide', 'fling', 'pinch_in', 'pinch_out', 'two_finger_swipe',
  'multi_finger_touch', 'gesture', 'get_component_property', 'clear_text', 'move_cursor', 'set_checked']);
export const validateRequestObservation = (value: unknown) => requestDeviceObservationProblems(value, observationSteps);

function caseSegments(steps: Array<Record<string, unknown>>, actionStep?: number) {
  if (!actionStep) return [{ dir: '', steps, offset: 0 }];
  const offset = actionStep - 1;
  // The CLI needs a non-empty steps file to launch and connect before a first-step action.
  return [{ dir: beforeActionDir, steps: offset ? steps.slice(0, offset) : [{ wait: { seconds: 0 } }], offset: offset ? 0 : -1 },
    { dir: '', steps: steps.slice(offset), offset }];
}

function reject(details: string, failure_kind?: string, logFile?: string, obstacle?: import('../../../../harness/scripts/utils/work-unit-tools').ToolObstacle): never {
  throw new CheckExecutionError({ id: 'request_device_native', category: 'structure', severity: 'BLOCKER', status: failure_kind ? 'SKIP' : 'FAIL', description: '专项设备测试未满足执行条件', details,
    ...(logFile ? { affected_files: [logFile.replace(/\\/g, '/')] } : {}),
    ...(obstacle ? { structured: { obstacle } } : {}),
    ...(failure_kind ? { failure_kind, blocking_class: failure_kind === 'framework_bug' ? 'framework_internal' : 'externalBlocked' } : {}) });
}

function requestSourcePackage(ctx: RequestCheckContext, buildMissing = false): RequestBuildArtifact[] | undefined {
  if (!ctx.executionInputs || !ctx.request.origin_request) return;
  const relative = (file: string) => path.relative(ctx.projectRoot, file).replace(/\\/g, '/');
  const product = resolveDeviceTestProduct(ctx.projectRoot), mode = resolveDeviceTestBuildMode();
  const modules = deploymentModules(ctx.projectRoot, product);
  const verify = (members: RequestBuildArtifact[]) => {
    if (!members.length || members.some(item => !item.module || !/^[a-f0-9]{64}$/.test(item.sha256)
      || computeHapSha256Full(realProjectPath(ctx.projectRoot, item.path, 'request build package')) !== item.sha256)) return;
    if (modules.length && stableStringify(orderedArtifacts(members)) !== stableStringify(collectDeployment(ctx.projectRoot, product, modules))) return;
    return orderedArtifacts(members);
  };
  let invalid = false;
  try {
    const report = ctx.request.managed_tool ? ctx.request.managed_tool.compileReport
      : path.join(path.dirname(ctx.request.origin_request), 'compile', 'compile-report.json');
    if (report) {
      const compile = JSON.parse(fs.readFileSync(report, 'utf8'));
      if (compile.request_file === relative(ctx.request.origin_request) && compile.execution?.executed && compile.execution.exitCode === 0
        && !compile.execution.signSkipped && !compile.execution.signingConfigMissing
        && Array.isArray(compile.checks) && !compile.checks.some((check: CheckResult) => isBlockingCheck(check) || isRequiredCheckGap(check))
        && compile.execution_inputs?.sha256 === ctx.executionInputs.sha256) {
        const members = compile.execution_artifacts ?? (compile.execution_artifact ? [compile.execution_artifact] : []);
        invalid = members.length > 0;
        const checked = ctx.executionInputs.artifactEligible === false && (!modules.length || !compile.execution_artifacts?.length)
          ? undefined : verify(members);
        if (checked) return checked;
      }
    }
  } catch { /* A missing compile report may be replaced by a verified device build. */ }
  try {
    const build = JSON.parse(fs.readFileSync(path.join(ctx.reportDir, DEVICE_TEST_BUILD_RESULT), 'utf8'));
    if (ctx.executionInputs.artifactEligible !== false && (build.reused === true || build.buildSucceeded === true && build.hvigorExecuted && build.hvigorExitCode === 0
      || build.hvigor && isHvigorBuildSuccessful(build.hvigor))
      && build.resolvedProduct === product && build.resolvedBuildMode === mode && build.buildInputsSha256
      && build.buildInputsSha256 === snapshotDeviceTestBuildInputs(ctx.projectRoot, product, mode)?.sha256) {
      if (build.artifacts) {
        const verified = verify(build.artifacts);
        if (verified) return verified;
      }
      if (build.artifactValidation?.status === 'valid' && build.hapSha256Full) {
        const file = relative(path.resolve(ctx.projectRoot, build.hapPath));
        const module = listBuildProfileModules(ctx.projectRoot).find(m => file.startsWith(relative(path.resolve(ctx.projectRoot, m.srcPath, 'build')) + '/'));
        if (module) return verify([{ path: file, sha256: build.hapSha256Full, module: module.name }]);
      }
    }
  } catch { /* The build provider can independently establish the current package. */ }
  if (buildMissing && modules.length && !invalid && ctx.resolvedProfile.capabilities['device_test.build']?.provider === 'hvigor_app') {
    const { deliveryToolExclusions } = require('../../../../harness/scripts/utils/request-intake') as typeof import('../../../../harness/scripts/utils/request-intake');
    if (deliveryToolExclusions(ctx.request.requested_result, ctx.request.intake_context, true).includes('compile')) {
      reject('原请求排除编译，缺少已核实的完整安装集合，未补构建。', 'verification_evidence_gap');
    }
    const built = runDeviceTestAppBuild({ projectRoot: ctx.projectRoot, harnessRoot: ctx.harnessRoot,
      frameworkRoot: ctx.frameworkRoot, reportDir: ctx.reportDir, phase: 'testing', product, buildMode: mode });
    if (built.artifacts) return verify(built.artifacts);
    reject([...(built.hvigor.errors ?? []).map(item => item.message), ...built.hvigor.diagnostics ?? [], built.hvigor.logPath]
      .filter(Boolean).join('；') || built.hvigor.logExcerpt, 'verification_evidence_gap');
  }
}

type ReceiptRef = { path: string; sha256: string };
const primary = (members: RequestBuildArtifact[]) => members.find(item => item.entry) ?? members[0];
const packageIdentity = (members: RequestBuildArtifact[]) => members.length === 1 ? members[0].sha256 : sha256Text(stableStringify(members));
function installDeployment(ctx: RequestCheckContext, members: RequestBuildArtifact[], bundle: string, device: string, metaPath: string, logPath: string): InstalledDeploymentProof | undefined {
  try {
    const meta = JSON.parse(fs.readFileSync(path.resolve(ctx.projectRoot, metaPath), 'utf8'));
    const log = fs.readFileSync(path.resolve(ctx.projectRoot, logPath), 'utf8');
    const proof = meta.deployment as InstalledDeploymentProof | undefined;
    const source = primary(members);
    if (members.length > 1 && (!meta.receipt || !Array.isArray(meta.artifacts)
      || stableStringify(orderedArtifacts(meta.artifacts)) !== stableStringify(members)
      || !log.includes('[install members] ' + JSON.stringify(meta.artifacts)))) return;
    if (meta.ok !== true || meta.exitCode !== 0 || meta.reused !== false || meta.uninstallAttempted !== false
      || meta.bundleName !== bundle || path.resolve(ctx.projectRoot, meta.hapPath) !== path.resolve(ctx.projectRoot, source.path)
      || proof?.device !== device || proof.bundle !== bundle || proof.module !== source.module || proof.hap_sha256 !== source.sha256
      || !/^[0-9a-f]{64}$/.test(proof.after) || !(/^[0-9a-f]{64}$/.test(proof.before) || proof.before === 'absent') || proof.after === proof.before
      || !log.includes(`[install target] ${device}`) || members.length === 1 && !log.includes(`[hap_sha256_full_pre_install] ${source.sha256}`)) return;
    const before = log.split('[bm_dump_raw]\n\n')[1]?.split(/\n\n\[(?:install target|hap_sha256_full_pre_install)\]/)[0];
    const after = log.split('[bm_dump_after_install]\n\n')[1];
    if (!before || !after || (proof.before === 'absent' ? !/bundle\s*(?:name\s*)?does\s*not\s*exist|bundle\s*not\s*installed/i.test(before)
      : installedDeploymentGeneration(before, bundle) !== proof.before) || installedDeploymentGeneration(after, bundle, source.module) !== proof.after) return;
    return proof;
  } catch { return; }
}

function priorInstallDeployment(ctx: RequestCheckContext, members: RequestBuildArtifact[], bundle: string, device: string): { proof: InstalledDeploymentProof; dependencies: ReceiptRef[] } | undefined {
  for (const tool of [...ctx.request.managed_tool?.priorTesting ?? []].reverse()) {
    if (!tool.binding?.artifacts || tool.binding.artifacts.length !== members.length
      || !members.every(member => tool.binding!.artifacts!.some(artifact => artifact.path === member.path && artifact.sha256 === member.sha256))) continue;
    const meta = tool.evidence.find(ref => path.basename(ref.path) === 'device-test-install.meta.json');
    if (!meta) continue;
    const dir = path.posix.dirname(meta.path);
    const log = tool.evidence.find(ref => ref.path === `${dir}/hdc-app-install.log`);
    const key = tool.evidence.find(ref => ref.path === `${dir}/execution-key.json`);
    if (!log || !key) continue;
    try {
      const dependencies = [meta, log, key];
      if (!dependencies.every(ref => computeHapSha256Full(realProjectPath(ctx.projectRoot, ref.path, '受管装机原件')) === ref.sha256)) continue;
      const record = JSON.parse(fs.readFileSync(path.resolve(ctx.projectRoot, key.path), 'utf8'));
      if (record.inputs?.device !== device || (members.length === 1 ? record.inputs?.hap_sha256_full !== members[0].sha256 : stableStringify(record.inputs?.artifacts) !== stableStringify(members)) || record.inputs?.flags?.includes('bundle=' + bundle) !== true) continue;
      const proof = installDeployment(ctx, members, bundle, device, meta.path, log.path);
      if (proof) return { proof, dependencies };
    } catch { /* A stale receipt supplies no installation identity. */ }
  }
}

function priorObservationDevice(ctx: RequestCheckContext, bundle: string): string | undefined {
  for (const tool of [...ctx.request.managed_tool?.priorTesting ?? []].reverse()) {
    for (const ref of tool.evidence.filter(file => path.basename(file.path) === 'execution-key.json')) {
      try {
        const file = realProjectPath(ctx.projectRoot, ref.path, '原真机执行键');
        if (computeHapSha256Full(file) !== ref.sha256) continue;
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (typeof record.inputs?.device === 'string' && record.inputs.device && record.inputs?.flags?.includes('bundle=' + bundle)) return record.inputs.device;
      } catch { /* No prior device identity from this record. */ }
    }
  }
}

/** The native steps-file entry has no Feature identity; assertions remain native v1 observations. */
export async function runRequestTests(ctx: RequestCheckContext) {
  const input = ctx.resolvedInputs.values.test_plan;
  const casesInput = ctx.resolvedInputs.values.cases;
  const observation = ctx.request.managed_tool?.observation;
  const currentStart = observation?.from === 'current';
  const testPlan = input?.state === 'resolved' && typeof input.value === 'string' ? input.value : undefined;
  const requestedCases = casesInput?.state === 'resolved' ? casesInput.value : undefined;
  if (!observation && (input?.state !== 'resolved' || typeof input.value !== 'string' || casesInput?.state !== 'resolved')) reject('request testing requires cases and an explicit executable test_plan');
  if (observation && (ctx.request.managed_tool?.verificationOnly || validateRequestObservation(observation).length)) reject('无效或未授权的现场观察');
  const observeInstalled = ctx.request.managed_tool?.verifyExisting === true;
  const authorized = ctx.request.managed_tool?.installedTarget;
  if (observeInstalled && !authorized) reject('原请求缺少可核实的已安装包授权，本次未触发设备操作。', 'verification_evidence_gap');
  let resetIdentity: HylyreResetIdentity | null | undefined;
  const problem = observation ? undefined : requestDevicePlanProblems(
    testPlan!,
    () => resetIdentity = readRequestDeviceResetIdentity(ctx.projectRoot, observeInstalled ? authorized!.bundle : undefined),
    requestCaseStart,
  )[0];
  if (problem) reject(problem);
  const rows = observation ? [] : extractDerivedPlanCases(testPlan!);
  const blueprint = ctx.request.blueprint;
  const acceptance = new Map(!observation && blueprint ? collectRequestDeviceAcceptance(requestedCases as AcceptanceSpec, blueprint.acceptance_ids).map(item => [item.id.toUpperCase(), item]) : []);
  if (!observation && !blueprint) {
    const requested = requestedCases as NormalizedDeviceTestCase[];
    if (rows.length !== requested.length || rows.some(row => !requested.some(item => item.id === row.tc_id))) reject('request plan must cover every requested case with an explicit expected result');
  }
  // An acceptance outside this request's device scope is only navigation: the case still runs, but cannot prove it.
  const plans = rows.map(row => {
    const refs = blueprint ? extractAcceptanceIdRefs(row.ac_ref) : [];
    const unlinked = refs.filter(id => !acceptance.has(id));
    const parsed = parsePlannedStepsFromCell(row.steps_raw);
    if (!parsed.ok) return reject(`invalid executable steps: ${row.tc_id}`);
    const action = lastScreenAction(parsed.steps);
    return { row, segments: caseSegments(parsed.steps, action?.step), action, steps: parsed.steps,
      acceptance: refs.filter(id => acceptance.has(id)).map(id => acceptance.get(id)!), unlinked };
  });
  if (observation) {
    // A local segment label identifies the originals; there is no materialized test plan or assertion case.
    const steps = observation.steps;
    plans.push({ row: { tc_id: 'observation', name: '现场观察', priority: '', precondition: '', steps_raw: '', expected: '', ac_ref: '' },
      segments: steps.map((step, index) => ({ dir: `step-${index + 1}`, steps: [step], offset: index })),
      steps, action: lastScreenAction(steps), acceptance: [], unlinked: [] });
  }
  const schema = loadHylyreOutputSchema(ctx.frameworkRoot);
  if (!schema.ok) reject(schema.detail, 'framework_bug');
  const coreFailureCodes = (schema.schema.$defs as { failureCode?: { anyOf?: Array<{ enum?: unknown[] }> } } | undefined)
    ?.failureCode?.anyOf?.find(branch => Array.isArray(branch.enum))?.enum ?? [];
  const sourceScope = ctx.request.managed_tool?.sourceInstallTarget;
  const scoped = observeInstalled ? authorized : sourceScope;
  const bundleName = resetIdentity?.bundle ?? (observeInstalled ? authorized!.bundle : loadAppBundleName(ctx.projectRoot, details => reject(details)));
  if (observation && !currentStart) {
    resetIdentity = readRequestDeviceResetIdentity(ctx.projectRoot);
    if (resetIdentity?.bundle !== bundleName || !resetIdentity.page_name) reject('无法核实基线启动身份', 'verification_evidence_gap');
  }
  if (sourceScope && sourceScope.bundle !== bundleName) reject('当前工程应用包不在原用户授权范围内，未安装。', 'verification_evidence_gap');
  const sourceBound = !observeInstalled && Boolean((blueprint || ctx.request.managed_tool) && ctx.request.origin_request);
  const available = sourceBound ? requestSourcePackage(ctx, !currentStart) : undefined;
  const forDevice = (device: string | null) => available && selectDeployment(available,
    device && available.some(item => item.deviceTypes?.length) ? readDeviceType(device) : undefined);
  const validateSourceScope = (members: RequestBuildArtifact[] | undefined) => {
    if (!sourceScope && !observation) return;
    if (!members?.length || members.some(artifact => {
      const identity = readHapModuleIdentity(realProjectPath(ctx.projectRoot, artifact.path, 'authorized build package'));
      return identity?.bundle !== (sourceScope?.bundle ?? bundleName) || identity.module !== artifact.module;
    })) reject('当前编译原件、签名 HAP 或包标识无法绑定到原覆盖安装授权，未安装。', 'verification_evidence_gap');
  };
  validateSourceScope(available);
  if (scoped || observation) {
    const wrongTarget = (value: unknown): boolean => value !== null && typeof value === 'object'
      && Object.entries(value).some(([key, item]) => /^(?:bundle|bundle_?name|package_?name)$/i.test(key) ? item !== bundleName : wrongTarget(item));
    if (plans.some(plan => plan.steps.some(wrongTarget))) reject('所选步骤指定了其它应用包，本次未触发设备操作。', 'verification_evidence_gap');
    const device = selectDeviceExecutionTarget({ projectRoot: ctx.projectRoot, sessionId: 'request-' + ctx.request.request_sha256,
      ...(scoped?.device ? { env: { ...process.env, HARNESS_HDC_TARGET: scoped.device } } : {}) });
    if (!device || scoped?.device && device.target.serial !== scoped.device || scoped?.excludedDevices?.includes(device.target.serial)) {
      reject('原请求允许的设备不可定位，本次未触发设备操作。', 'verification_evidence_gap');
    }
    const previousDevice = currentStart ? priorObservationDevice(ctx, bundleName) : undefined;
    if (previousDevice && previousDevice !== device.target.serial) reject('原现场设备已变化，当前观察不会自动转到另一设备。', 'verification_evidence_gap');
    applyFrozenDeviceEnv(process.env, device.env);
  }
  const inputs: ExecutionKeyInputs = { hap_sha256_full: null, derived_plan_sha256: sha256Text(JSON.stringify(plans.map(plan => ({ id: plan.row.tc_id, steps: plan.steps, expected: plan.row.expected, ...(blueprint ? { acceptance: plan.acceptance } : {}) })))),
    device: process.env.HARNESS_HDC_TARGET?.trim() || null, display_env: '', reset_mode: currentStart ? 'continue_session' : 'cold_restart', hylyre_version: null,
    manifest_version: null, profile: ctx.resolvedProfile.name, tool_config_sha256: sha256Text(JSON.stringify(resolveHylyreToolConfig(ctx.projectRoot))),
    flags: ['request_steps_file', currentStart ? 'current_foreground' : 'cold_restart', 'skip_page_save', 'device_facts_before_after', 'bundle=' + bundleName,
      ...(ctx.executionInputs ? ['request_source=' + ctx.executionInputs.sha256] : [])] };
  const started = startExecutionKeyRun(ctx.reportDir, 'hylyre', inputs);
  const runDir = started.runDir; let record = started.record;
  const ready = ensureHylyreReady({ projectRoot: ctx.projectRoot, frameworkRoot: ctx.frameworkRoot, harnessRoot: ctx.harnessRoot, phase: 'testing', reportDir: runDir });
  if (!ready.ok) reject(ready.errors.map(error => error.message).join('; '), 'capability_missing');
  // Hypium pulls UI trees into cwd/tmp_hypium. Keep the batch cwd when logs and original files go into deeper case directories.
  const { hypiumWorkDir } = resolveHylyreRuntimeWorkDir(ctx.projectRoot, undefined, 'testing', ctx.frameworkRoot, runDir);
  if (observation) {
    const problem = validateNativeObservationSteps(ready.pythonPath, hypiumWorkDir, observation.steps);
    if (problem) reject(problem);
  }
  const identity = resolveExecutionDeviceIdentity();
  let source = forDevice(identity.device);
  const testModules = sourceBound ? declaredTestModules(ctx.projectRoot) : undefined;
  const setIdentity = (members?: RequestBuildArtifact[]) => {
    inputs.artifacts = members;
    inputs.hap_sha256_full = members?.length === 1 ? members[0].sha256 : null;
  };
  let deniedRead: string[] | undefined;
  const sampleObservation = (device: string | null): InstalledObservationSample => {
    if (!source) return { haps: null };
    const sample = probeObservationInstallation(bundleName, device, source.length === 1 && !source[0].kind ? source[0].module : undefined, deniedRead);
    deniedRead = sample.denied;
    return sample;
  };
  const beforeObservation = observation ? sampleObservation(identity.device) : undefined;
  const before = beforeObservation ? beforeObservation.haps : probeInstalledHaps(bundleName, identity.device, sourceBound);
  const priorDeployment = observation && source && identity.device && priorInstallDeployment(ctx, source, bundleName, identity.device);
  let deployment = priorDeployment ? priorDeployment.proof : undefined;
  let dependencies = priorDeployment ? priorDeployment.dependencies : [];
  let usedGeneration = false;
  const matchesObservation = (sample: InstalledObservationSample, device: string | null) => {
    if (!source) return false;
    const match = matchInstalled(sample.haps, source, testModules);
    if (match !== 'unreadable') return match === 'match';
    const matched = !!device && deployment?.device === device && deployment?.module === primary(source).module
      && deployment.hap_sha256 === primary(source).sha256 && deployment.after !== undefined && sample.generation === deployment.after;
    usedGeneration ||= matched;
    return matched;
  };
  const beforeMatches = beforeObservation && matchesObservation(beforeObservation, identity.device);
  if (observation && (!identity.device || identity.device !== process.env.HARNESS_HDC_TARGET || !source
    || currentStart && !beforeMatches)) reject('无法核实获准当前设备上的安装物与候选一致；未执行观察。原授权允许准备候选时，可另选 from:"baseline"。', 'verification_evidence_gap');
  let installedHap = sourceBound ? null : installedHapDigest(before);
  if (observeInstalled && (!identity.device || identity.device !== process.env.HARNESS_HDC_TARGET || !installedHap)) {
    reject('无法核实获准设备上已安装对象的包身份，本次未触发设备操作。', 'verification_evidence_gap');
  }
  if (source && identity.device && (observation ? beforeMatches : matchInstalled(before, source, testModules) === 'match')) {
    // A cache hit needs no wake or install. Use the gate's read-only target selection for this lookup.
    const reuseDevice = process.env.HARNESS_HDC_TARGET?.trim() || selectDeviceExecutionTarget({
      projectRoot: ctx.projectRoot, sessionId: 'request-' + ctx.request.request_sha256,
    })?.target.serial;
    if (reuseDevice === identity.device) {
      installedHap = observation ? packageIdentity(source) : sha256Text(stableStringify(source));
      setIdentity(source);
    }
  }
  let directlyInstalled = false;
  let bindingGap = '当前构建输入与本地 HAP 的对应关系未核实';
  Object.assign(inputs, { ...(!sourceBound ? { hap_sha256_full: installedHap } : {}), device: identity.device, display_env: identity.display_env, hylyre_version: ready.hylyreVersion, manifest_version: ready.manifestVersion,
    tool_config_sha256: sha256Text(JSON.stringify({ config: resolveHylyreToolConfig(ctx.projectRoot), python: ready.pythonPath, timeout: process.env.HARNESS_HYLYRE_RUN_TIMEOUT_MS ?? null })) });
  record = { ...record, inputs, execution_key: computeExecutionKey(inputs), ...(ctx.goalInvocation ? { goal_invocation: ctx.goalInvocation } : {}) }; writeExecutionKeyRecord(runDir, record);
  const caseArtifacts = plans.map(({ action, segments }, index) => [
    ...segments.flatMap(segment => nativeCaseFiles.map(name => segment.dir ? `${segment.dir}/${name}` : name)),
    ...CASE_FACTS, ...(action ? CASE_FACTS.map(name => 'before-' + name) : []),
  ].map(name => ({ top: `case-${index + 1}/${name}`, frozen: `frozen.case-${index + 1}.${name.replace('/', '.')}`, group: 'execution' as const })));
  let installArtifacts = sourceBound && !currentStart ? ['hdc-app-install.log', 'device-test-install.meta.json'].map(top =>
    ({ top, frozen: 'frozen.' + top, group: 'execution' as const })) : [];
  const hasOriginalCase = (previousRun: string, index: number, failedFiles?: ReadonlySet<string>) => {
    const caseName = 'case-' + (index + 1);
    const read = (file: string) => {
      const frozen = `frozen.${caseName}.${file}`;
      if (failedFiles && !failedFiles.has(frozen)) throw new Error('未登记的执行原件');
      return fs.readFileSync(path.join(previousRun, frozen), 'utf8');
    };
    try {
      for (const segment of plans[index].segments) {
        const prefix = segment.dir ? `${segment.dir}.` : '';
        const log = read(prefix + 'device-test-run.log');
        const meta = JSON.parse(read(prefix + 'device-test-run.meta.json'));
        if (!matchesNativeCaseOriginal(ctx.reportDir, segment.dir ? `${caseName}/${segment.dir}` : caseName, segment.steps,
          JSON.parse(read(prefix + 'request-steps.json')), meta, log)) return false;
        if (meta.device_setup || meta.run_failure_kind === 'device_locked') {
          const snapshot = require('../device-recovery-bridge').observeDeviceSnapshot(record.inputs.device);
          if (meta.device_setup && !snapshot?.systemSetup || meta.run_failure_kind === 'device_locked' && snapshot?.locked !== true) return false;
        }
        if (failedFiles && segment.dir) {
          const parsed = parseStepsRunOut(log, { native: true });
          if (parsed && 'batch' in parsed && parsed.batch.results.some(row => ['failed', 'blocked']
            .includes((row.step_result as StepResultV1 | undefined)?.outcome?.status ?? ''))) return true;
        }
      }
      return true;
    } catch { return false; }
  };
  const priorFailure = () => !observation && ctx.goalInvocation && record.inputs.device && installedHap
    ? findSameInvocationFailure(ctx.reportDir, record.execution_key, ctx.goalInvocation, { excludeRunDir: runDir,
      artifacts: installArtifacts,
      usable: view => {
        const files = new Set(view.record.frozen_files);
        return plans.every((_, index) => hasOriginalCase(view.runDir, index, files));
      } }) : null;
  let failedInvocation = priorFailure();
  const previousCases = (allowSuccess: boolean) => caseArtifacts.map((files, index) => {
    if (observation) return null;
    if (failedInvocation) return failedInvocation;
    if (!allowSuccess || !installedHap || !record.inputs.device || effectiveForceDevice(ctx.forceDevice, ctx)) return null;
    const reuse = decideReuse(ctx.reportDir, record.execution_key, { artifacts: [...files, ...installArtifacts], excludeRunDir: runDir, invocation: ctx.goalInvocation }).reusable;
    return reuse && hasOriginalCase(reuse.runDir, index) ? reuse : null;
  });
  let reuseByCase = previousCases(true);
  if (!currentStart && !observeInstalled && reuseByCase.some(reuse => !reuse)) {
    const gate = await applyPhaseEntryDeviceGate({ projectRoot: ctx.projectRoot, phase: 'testing', startedBy: 'request-' + ctx.request.request_sha256,
      exactTarget: observation ? identity.device ?? undefined : sourceScope?.device, log: message => console.error(message) });
    if (!gate.ok) {
      const reason = gate.reason ?? 'device not ready';
      const selected = gate.code === 'blocked' && ctx.request.managed_tool
        ? selectDeviceExecutionTarget({ projectRoot: ctx.projectRoot, sessionId: 'request-' + ctx.request.request_sha256,
          ...(sourceScope?.device ? { env: { ...process.env, HARNESS_HDC_TARGET: sourceScope.device } } : {}) }) : undefined;
      const device = selected?.target.serial;
      if (device && (!identity.device || identity.device === device) && (!sourceScope || sourceScope.device === device)) {
        const snapshot = observeDeviceSnapshot(device);
        const cause = snapshot?.systemSetup ? 'device_setup' : snapshot?.locked === true ? 'device_locked' : undefined;
        if (cause) {
          const obstacle = { device, bundle: bundleName, cause, condition: cause === 'device_locked' ? '目标设备仍锁屏' : '目标设备仍在系统设置',
            remedy: '请设备持有人完成设置或解锁后沿原授权继续。' };
          const file = path.join(runDir, 'device-gate-result.json');
          fs.writeFileSync(file, JSON.stringify({ ...obstacle, gate: gate.code }) + '\n');
          reject(reason, 'device_blocked', path.relative(ctx.projectRoot, file), obstacle);
        }
      }
      reject(reason, 'device_blocked');
    }
    const target = process.env.HARNESS_HDC_TARGET?.trim();
    const selected = resolveExecutionDeviceIdentity();
    if (observation && (target !== identity.device || selected.device !== identity.device) || sourceScope && (target !== sourceScope.device || selected.device !== sourceScope.device)) {
      reject('设备门结果超出已签发的唯一设备，未安装。', 'verification_evidence_gap');
    }
    source = forDevice(selected.device);
    validateSourceScope(source);
    const gateObservation = observation ? sampleObservation(selected.device) : undefined;
    const observed = gateObservation ? gateObservation.haps : probeInstalledHaps(bundleName, selected.device, sourceBound);
    installedHap = sourceBound ? null : installedHapDigest(observed);
    if (gateObservation && source && target === selected.device && matchesObservation(gateObservation, selected.device)) {
      // An explicitly requested cold start does not require overwriting an already identified package.
      installedHap = packageIdentity(source);
      setIdentity(source);
      installArtifacts = [];
    } else if (source && target && selected.device === target) {
      const provider = ctx.resolvedProfile.capabilities['device_test.install']?.provider;
      if (!provider || provider === 'none') reject('专项 testing 未配置装机能力', 'capability_missing');
      const install = dispatchDeviceTestInstall(ctx, { projectRoot: ctx.projectRoot, frameworkRoot: ctx.frameworkRoot, harnessRoot: ctx.harnessRoot,
        phase: 'testing', reportDir: runDir, hapPath: realProjectPath(ctx.projectRoot, (source.find(item => item.entry) ?? source[0]).path, 'request install HAP'),
        expectedHapSha256Full: source.length === 1 ? source[0].sha256 : '',
        ...(source.some(item => item.kind) ? { artifacts: source } : {}), forbidUninstall: true,
        ...(ctx.request.managed_tool && !ctx.request.managed_tool.verificationOnly && !ctx.request.managed_tool.changeUnitFeature ? { captureDeployment: true } : {}) }) as DeviceTestInstallResult;
      if (!install.ok || !install.executed || install.reused || !install.install?.ok || install.install.exitCode !== 0) {
        let failure: string | undefined;
        if (install.ok || install.hapSha256Full && install.hapSha256Full !== source[0].sha256) failure = 'verification_evidence_gap';
        else if (install.skippedByEnv || !install.probe.hdcPresent) failure = 'capability_missing';
        const diagnosis = install.install?.diagnosis;
        const cause = install.downgradeBlocked ? 'install_downgrade' : diagnosis?.systemSetup ? 'device_setup' : diagnosis?.kind;
        if (!failure && (!install.probe.available || cause === 'device_locked' || cause === 'device_setup' || cause === 'install_downgrade')) failure = 'device_blocked';
        reject(install.errors.map(error => error.message).join('; ') || install.install?.output || '当前设备未成功实装本轮 HAP', failure,
          install.logPath && path.relative(ctx.projectRoot, path.resolve(install.logPath)), failure === 'device_blocked' && cause
            ? { cause, device: target, bundle: bundleName, condition: diagnosis?.summary ?? install.errors[0]?.message,
              remedy: diagnosis?.suggestion ?? '请设备持有人核实已装版本及可覆盖条件，按原授权继续。' } : undefined);
      }
      const installedObservation = observation ? install.installedObservation ?? sampleObservation(target) : undefined;
      if (installedObservation) deniedRead = installedObservation.denied;
      const installedSample = install.installedObservation ?? installedObservation;
      const afterInstall = installedSample ? installedSample.haps : probeInstalledHaps(bundleName, target, true);
      const match = matchInstalled(afterInstall, source, testModules);
      const installed = install.artifacts ? stableStringify(orderedArtifacts(install.artifacts)) === stableStringify(source)
        : source.length === 1 && install.hapSha256Full === source[0].sha256;
      directlyInstalled = installed && Boolean(install.logPath) && (installedObservation || match === 'match' || match === 'unreadable' && install.receipt === true)
        && installArtifacts.every(file => fs.existsSync(path.join(runDir, file.top)));
      if (observation && directlyInstalled) {
        deployment = installDeployment(ctx, source, bundleName, target, path.join(runDir, 'device-test-install.meta.json'), path.join(runDir, 'hdc-app-install.log'));
        dependencies = [];
      }
      installedHap = directlyInstalled && (!installedObservation || matchesObservation(installedObservation, target))
        ? installedObservation ? packageIdentity(source) : installedHapDigest(afterInstall) ?? sha256Text(stableStringify(source)) : null;
      if (installedHap) setIdentity(source);
      if (!directlyInstalled) bindingGap = '本轮安装回执缺失或完整摘要与构建包不符';
      else if (!installedHap) bindingGap = '装机后的设备回读与本轮 HAP 不符';
    } else if (sourceBound) {
      if (!target) bindingGap = '设备门未给出本轮 testing 的目标设备';
      else if (selected.device !== target) bindingGap = '本轮执行设备与设备门授权的目标不一致';
    }
    Object.assign(inputs, { ...(!sourceBound ? { hap_sha256_full: installedHap } : {}), device: selected.device, display_env: selected.display_env });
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
  const observationTarget = () => {
    const device = record.inputs.device;
    const bound = !!device && device === process.env.HARNESS_HDC_TARGET && !!source && matchesObservation(sampleObservation(device), device);
    if (!bound) return { bound, gap: '设备或实际安装物已变化或未核实' };
    const snapshot = observeDeviceSnapshot(device);
    if (!snapshot || snapshot.locked !== false || snapshot.systemSetup || snapshot.focusedBundle !== bundleName) return { bound, gap: '授权应用不在可确认的未锁屏前台' };
    return { bound };
  };
  if (observation && !currentStart) {
    // Baseline startup is explicit. Reuse the existing native start/stop operations, with no synthetic wait step.
    const device = record.inputs.device ?? undefined;
    if (!resetIdentity?.page_name || resetIdentity.bundle !== bundleName || !source || !matchesObservation(sampleObservation(record.inputs.device), record.inputs.device)) reject('无法核实基线启动身份或装机物', 'verification_evidence_gap');
    const startupLog = path.join(runDir, 'observation-start.log');
    const stopped = runAaForceStop(bundleName, device, startupLog);
    if (!stopped.ok || !runAaStartPreflight(bundleName, resetIdentity.page_name, device, startupLog).ok) reject('基线冷启动未完成；未执行所选步骤', 'device_blocked', path.relative(ctx.projectRoot, startupLog).replace(/\\/g, '/'));
  }
  for (const [index, { segments }] of plans.entries()) {
    fs.mkdirSync(path.join(runDir, 'case-' + (index + 1)), { recursive: true });
    for (const segment of segments) fs.mkdirSync(path.join(runDir, 'case-' + (index + 1), segment.dir), { recursive: true });
  }
  const checks: CheckResult[] = []; const evidence_paths: string[] = [];
  let observationComplete = false;
  let observationDetail = '';
  let observationEndBinding: boolean | undefined;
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
      const actual: StepResultV1[] = [];
      let nativePassed = true;
      let beforeCaptureMs: number | undefined;
      let continuationMs: number | undefined;
      let beforeGap: string | undefined;
      const device = record.inputs.device ?? undefined;
      let observationGap: string | undefined;
      let unknownStep: number | undefined;
      const captureObservation = (prefix = '') => {
        const initial = observationTarget();
        if (initial.gap) {
          if (!prefix) observationEndBinding = initial.bound;
          return initial.gap;
        }
        const gap = captureCaseFacts(hypiumWorkDir, reportDir, ready.pythonPath, device, false, prefix);
        const final = observationTarget();
        if (!prefix) observationEndBinding = final.bound;
        if (final.gap) {
          for (const name of CASE_FACTS) fs.rmSync(path.join(reportDir, prefix + name), { force: true });
          return final.gap;
        }
        return gap;
      };
      if (observation && plan.steps.length) {
        beforeGap = captureObservation('before-');
        if (beforeGap && !fs.existsSync(path.join(reportDir, 'before-screenshot.png'))) observationGap = beforeGap;
      }
      for (const [segmentIndex, segment] of plan.segments.entries()) {
        if (observation) {
          observationGap ??= observationTarget().gap;
          if (observationGap) break;
        }
        let actionDispatched = false;
        try {
          const segmentDir = path.join(reportDir, segment.dir);
          const stepsFilePath = path.join(segmentDir, 'request-steps.json');
          if (!reuse) fs.writeFileSync(stepsFilePath, JSON.stringify(segment.steps));
          const logPath = path.join(segmentDir, 'device-test-run.log');
          const segmentStarted = Date.now();
          actionDispatched = true;
          const run = reuse ? { executed: true, exitCode: JSON.parse(fs.readFileSync(path.join(segmentDir, 'device-test-run.meta.json'), 'utf8')).exit_code as number, logPath }
            : runHylyreDeviceTest({ projectRoot: ctx.projectRoot, frameworkRoot: ctx.frameworkRoot, harnessRoot: ctx.harnessRoot, phase: 'testing', reportDir: segmentDir, hypiumWorkDir, pythonPath: ready.pythonPath,
              derivedPlanPath: ctx.request.inputs.test_plan, stepsFilePath, reportOutPath: path.join(segmentDir, 'native-report.md'), traceOutPath: path.join(segmentDir, 'native-trace.json'),
              bundleName, hypiumPageName: resetIdentity?.page_name, deviceSn: device, coldRestart: !observation && requestCaseStart.separateCases && segmentIndex === 0, skipPageSave: true,
              preserveForeground: !!observation,
              appSnapshotCacheAbs: resolveAppSnapshotCacheAbs(ctx.projectRoot) });
          const logFile = path.relative(ctx.projectRoot, run.logPath).replace(/\\/g, '/');
          const deviceUnavailable = 'trace' in run && (run.trace?.run_failure_kind === 'device_locked' || !!run.trace?.device_setup);
          const executionGap = deviceUnavailable ? 'device_blocked' : 'capability_missing';
          if (!run.executed) {
            actionDispatched = false;
            reject(`${plan.row.tc_id}: native request did not execute; inspect ${logFile}`, executionGap, logFile);
          }
          const output = 'stdout' in run ? run.stdout : fs.readFileSync(run.logPath, 'utf8');
          const parsed = parseStepsRunOut(output, { native: true });
          if (parsed && 'rejection' in parsed) {
            actionDispatched = false;
            reject(`${plan.row.tc_id}: native request rejected before execution (${parsed.rejection.code}): ${parsed.rejection.summary}; inspect ${logFile}`, undefined, logFile);
          }
          const batch = parsed?.batch;
          if (!batch || batch.result_protocol !== NATIVE_RESULT_PROTOCOL || typeof batch.executed !== 'number'
            || !Number.isInteger(batch.executed) || batch.executed < 1 || batch.executed > segment.steps.length
            || batch.total !== segment.steps.length || batch.results.length !== segment.steps.length) {
            if (run.exitCode === 0) reject(`${plan.row.tc_id}: native request exited successfully without a readable, complete v1 batch; inspect ${logFile}`, 'framework_bug', logFile);
            reject(`${plan.row.tc_id}: native request batch incomplete or failed (exit=${run.exitCode}); inspect ${logFile}`, executionGap, logFile);
          }
          const attempted = batch.executed;
          const observed = batch.results.map((row, index) => {
            const step = readStep(row.step_result);
            if (step.index !== index || row.index !== index) reject('invalid native request step index', 'framework_bug');
            const match = nativeRequestStepMatch(segment.steps[index], row.step, step);
            if (match !== true) {
              let diagnostic = '';
              if (match === 'unbound-failed-target' && index < attempted && step.outcome.status === 'failed') {
                const code = step.outcome.failure.code;
                const failure = coreFailureCodes.includes(code) ? `（${code}）` : '';
                diagnostic = `；原生批次报告本段尝试 ${attempted}/${segment.steps.length} 步，${step.kind} 在设备会话内失败${failure}，实际目标及动作效果尚未核实`;
              }
              reject(`${plan.row.tc_id}: native step ${segment.offset + index + 1} does not match the signed case step${diagnostic}`, 'framework_bug', logFile);
            }
            const outcome = step.outcome.status === 'blocked' && step.outcome.cause.type === 'prior_step' && step.outcome.cause.step_index !== undefined
              ? { ...step.outcome, cause: { ...step.outcome.cause, step_index: step.outcome.cause.step_index + segment.offset } } : step.outcome;
            return { ...step, index: index + segment.offset, outcome };
          });
          if (segmentIndex > 0 && !reuse) continuationMs = Math.max(0, Date.now() - segmentStarted
            - observed.reduce((time, step) => time + step.duration_ms, 0));
          actual.push(...observed.filter(step => step.index >= 0));
          nativePassed &&= batch.executed === segment.steps.length && run.exitCode === 0
            && observed.every(step => step.device_session === true && step.outcome.status === 'passed');
          if (observation) {
            if (!nativePassed) {
              observationGap = '所选步骤中止或未能确认实际效果';
              break;
            }
            continue;
          }
          if (!segment.dir) continue;
          const stop = observed.find(step => step.outcome.status === 'failed' || step.outcome.status === 'blocked');
          if (stop) {
            if (stop.index < 0) reject(`${plan.row.tc_id}: 启动后无法到达首个操作；见 ${logFile}`, executionGap, logFile);
            for (const [offset, planned] of plan.steps.slice(actual.length).entries()) {
              const { kind, role } = normalizePlannedStep(planned);
              actual.push({ index: plan.action!.step - 1 + offset, kind, role, duration_ms: 0, device_session: false,
                outcome: { status: 'blocked', cause: { type: 'prior_step', step_index: stop.index } }, selector: null, artifacts: [], diagnostic: null, extensions: {} });
            }
            break;
          }
          const captureStarted = Date.now();
          beforeGap = captureCaseFacts(hypiumWorkDir, reportDir, ready.pythonPath, device, !!reuse, 'before-');
          if (!reuse) beforeCaptureMs = Date.now() - captureStarted;
        } catch (error) {
          if (!observation) throw error;
          unknownStep = actionDispatched ? segmentIndex + 1 : undefined;
          observationGap = error instanceof CheckExecutionError ? error.message : String(error);
          break;
        }
      }
      // The tool does not check the written expectation; the caller judges it from these facts (plan 0dad87e7).
      const factsGap = observation ? captureObservation() : captureCaseFacts(hypiumWorkDir, reportDir, ready.pythonPath, device, !!reuse);
      const caseEvidence = caseArtifacts[caseIndex].map(({ top }) => path.join(runDir, top)).filter(file => fs.existsSync(file));
      const originals = (prefix: string, gap?: string) => (gap ? ['screenshot.png'] : CASE_FACTS.slice(0, 3))
        .map(name => path.join(reportDir, prefix + name)).filter(file => fs.existsSync(file));
      const after = originals('', factsGap);
      const before = originals('before-', beforeGap);
      const relative = (file: string) => path.relative(ctx.projectRoot, file).replace(/\\/g, '/');
      const action = plan.action && actual[plan.action.step - 1];
      const screenFacts = { ...(plan.action ? { last_action: { ...plan.action, succeeded: action?.device_session === true && action.outcome.status === 'passed' },
        before: before.map(relative), comparison: compareCaseScreens(reportDir, bundleName),
        ...(beforeGap ? { before_gap: beforeGap } : {}),
        ...(beforeCaptureMs === undefined ? {} : { before_capture_ms: beforeCaptureMs,
          ...(continuationMs === undefined ? {} : { extra_observation_ms: beforeCaptureMs + continuationMs }) }) } : {}), after: after.map(relative) };
      if (observation) {
        const prefix = actual.filter(step => step.device_session === true && ['passed', 'failed'].includes(step.outcome.status));
        const complete = !observationGap && after.length > 0 && (!plan.steps.length || before.length > 0)
          && prefix.length === plan.steps.length && nativePassed;
        const beforeDigest = plan.steps.length ? comparableCaseScreen(reportDir, bundleName, 'before-') : comparableCaseScreen(reportDir, bundleName);
        const afterDigest = comparableCaseScreen(reportDir, bundleName);
        const original = path.join(reportDir, 'observation-result.json');
        const steps = actual.map(step => ({ ...step, artifacts: [] })); // Captures outside the authorized foreground are not admitted.
        const unexecuted = plan.steps.slice(actual.length + (unknownStep ? 1 : 0)).map((_, index) => actual.length + (unknownStep ? 2 : 1) + index);
        fs.writeFileSync(original, JSON.stringify({ id: 'observation', from: observation.from, steps, ...(unknownStep ? { unknown_step: unknownStep } : {}), unexecuted,
          installation: { device, bundle: bundleName, module: source && primary(source).module, hap_sha256: source?.length === 1 ? installedHap : null, ...(source && source.length > 1 ? { artifacts: source } : {}), ...(usedGeneration && deployment ? { generation: deployment.after } : {}), ...(usedGeneration && dependencies.length ? { receipt: dependencies } : {}) },
          ...(observationGap || factsGap ? { stopped: observationGap ?? factsGap } : {}) }) + '\n');
        observationComplete = complete;
        observationDetail = `${observation.from}；已有设备记录 ${prefix.length}/${plan.steps.length} 步；${unknownStep ? `第 ${unknownStep} 步后果未知；` : ''}${unexecuted.length ? `未执行 ${unexecuted.join('、')}；` : ''}${observationGap ?? factsGap ?? beforeGap ?? '已取得本段观察'}；观察不计测试成绩。`;
        const admitted = [...before, ...after, original];
        const files = [...caseEvidence, ...admitted];
        executedCases.add(caseIndex);
        evidence_paths.push(...files);
        return [{ id: 'request_device_observation_segment', category: 'structure', severity: 'MINOR', status: 'WARN', description: '本段实际观察', details: observationDetail,
          structured: { request_device_observation_segment: { id: 'observation', from: observation.from, original: relative(original),
            comparable: !!beforeDigest && !!afterDigest, before: beforeDigest, after: afterDigest,
            ...(observationGap || factsGap || beforeGap ? { obstacle: unknownStep ? '所选原生步骤没有可核回执' : observationGap ?? factsGap ?? beforeGap } : {}),
            steps: steps.map(observationStepDecisionFacts),
            unknown_step: unknownStep, unexecuted, selected_steps: observation.steps },
            request_device_screen_facts: { ...screenFacts, before: before.map(relative), after: after.map(relative), before_step: 1,
              before_preview: observationScreenPreview(reportDir, bundleName, 'before-'), after_preview: observationScreenPreview(reportDir, bundleName) } },
          affected_files: files.map(relative) }];
      }
      const observedCase = { id: plan.row.tc_id, name: plan.row.name, priority: plan.row.priority,
        ac_ref: plan.row.ac_ref, notes: '', steps: actual, expected_check_mode: 'disabled_by_flag' } as const;
      const reduced = reduceCase(observedCase as CaseResultV1);
      const caseOriginal = path.join(reportDir, 'case-result.json');
      fs.writeFileSync(caseOriginal, JSON.stringify({ ...observedCase, ...reduced }) + '\n');
      caseEvidence.push(caseOriginal);
      // Passing means the steps ran and their native assertions held; the expectation itself stays the caller's to judge.
      const stepsOk = nativePassed && reduced.execution === 'completed' && reduced.evidence === 'complete';
      const ok = stepsOk && !factsGap;
      const domains = actual.flatMap(step => step.outcome.status === 'failed' ? [step.outcome.failure.domain] : step.outcome.status === 'blocked' ? [step.outcome.cause.type] : []);
      const treeFailure = actual.find(nativeRequestUiTreeUnavailable);
      const failure_kind = treeFailure ? 'device_blocked' : domains.includes('internal') ? 'framework_bug' : domains.includes('capability') ? 'capability_missing' : domains.includes('infrastructure') ? 'device_blocked'
        : stepsOk && factsGap ? 'verification_evidence_gap' : undefined;
      // Only a validated case admits its observations. Raw output for a rejected case remains diagnostic.
      executedCases.add(caseIndex);
      evidence_paths.push(...caseEvidence, ...findFilesRecursive(reportDir, /^(?!frozen\.)/));
      const reuseNote = reuse ? ' (reused_by_execution_key)' : !installedHap && !sourceBound ? ' (installed HAP unreadable; no reuse)' : '';
      const judge = ctx.request.managed_tool ? '独立方' : '发起方';
      const appearance = ctx.request.managed_tool ? '版式由独立方核实' : '工具已执行，版式由发起方核实';
      const screenshot = fs.existsSync(path.join(reportDir, 'screenshot.png')) ? '本用例截图见 screenshot.png' : '本用例未取得可读截图';
      const assertions = requiredAssertions(actual, observedCase.expected_check_mode);
      const assertionNote = assertions.length ? `所写原生断言 ${assertions.filter(step => step.outcome.status === 'passed').length}/${assertions.length} 条通过`
        : '无原生断言，已记录的步骤与画面供观察';
      const factsNote = (factsGap ? `未留下真机事实：${factsGap}` : `预期未由工具核对，由${judge}读本用例真机事实判定（ui-texts.txt、ui-dump.json）`)
        + `；${appearance}；${screenshot}` + (treeFailure ? `；第 ${treeFailure.index + 1} 步真机控件树回传失败：${treeFailure.diagnostic?.trim()}` : '')
        + `。${assertionNote}`;
      return [{ id: 'request_device_native', category: 'structure', severity: 'BLOCKER', status: ok ? 'PASS' : failure_kind ? 'SKIP' : 'FAIL', ...(failure_kind ? { failure_kind, blocking_class: failure_kind === 'framework_bug' ? 'framework_internal' : 'externalBlocked' } : {}), description: '专项设备用例原生步骤、断言与真机事实', details: plan.row.tc_id + reuseNote + ': ' + factsNote + '；' + JSON.stringify(reduced) + (plan.unlinked.length ? '\n未关联到该承诺：' + plan.unlinked.join(', ') + '（不在本次请求的设备范围内，本用例不能证明它）' : ''),
        structured: { request_device_case: caseDescription,
          request_device_screen_facts: screenFacts,
          request_device_case_source: {
            ...(ctx.request.inputs.test_plan ? { test_plan: path.relative(ctx.projectRoot, path.resolve(ctx.projectRoot, ctx.request.inputs.test_plan)).replace(/\\/g, '/') } : {}),
            original: path.relative(ctx.projectRoot, caseOriginal).replace(/\\/g, '/'),
          } },
        affected_files: caseEvidence.map(relative),
        ...(ok ? {} : { suggestion: factsGap && stepsOk ? '本用例没留下真机事实，预期无从判定；重跑本用例。' : '核对原生步骤与断言的失败原件；manual、skipped 均不能通过。' }) }];
    }, 'request_device_native');
    checks.push(...caseChecks.map(check => check.structured ? check : { ...check,
      details: check.details.startsWith(plan.row.tc_id + ':') ? check.details : `${plan.row.tc_id}: ${check.details}`,
      structured: { request_device_case: caseDescription } }));
    if (source && installedHap && (!reuse || caseIndex === plans.length - 1)) {
      const current = observation ? null : probeInstalledHaps(bundleName, record.inputs.device, true);
      const match = observation ? undefined : matchInstalled(current, source, testModules);
      const bound = observation ? observationEndBinding ?? matchesObservation(sampleObservation(record.inputs.device), record.inputs.device)
        : match === 'match' || match === 'unreadable' && directlyInstalled;
      if (!bound) {
        bindingGap = observation || current ? '测试期间设备上的包与本轮 HAP 不符' : '设备回读不可用且本轮没有实际安装凭据';
        installedHap = null;
        if (!failedInvocation) reuseByCase.fill(null, caseIndex + 1);
      }
    }
    if (observeInstalled && installedHapDigest(probeInstalledHaps(bundleName, record.inputs.device)) !== installedHap) {
      reject('实际设备上的安装对象在核验期间变更或不可读取，当前结果缺证。', 'verification_evidence_gap');
    }
  }
  const current = source && installedHap ? requestSourcePackage(ctx) : undefined;
  const evidence = current && source && stableStringify(selectDeployment(current,
    record.inputs.device && current.some(item => item.deviceTypes?.length) ? readDeviceType(record.inputs.device) : undefined)) === stableStringify(source)
    && installArtifacts.every(file => fs.existsSync(path.join(runDir, file.top))) ? source : undefined;
  if (sourceBound && !evidence) {
    installedHap = null;
    setIdentity();
    record = { ...record, inputs, execution_key: computeExecutionKey(inputs) };
  }
  if (failedInvocation) fs.unlinkSync(path.join(runDir, 'execution-key.json'));
  const frozen = freezeRunArtifacts(runDir, runDir, [...installArtifacts, ...caseArtifacts.flatMap((files, index) => executedCases.has(index) ? files : [])]);
  if (!failedInvocation) writeExecutionKeyRecord(runDir, { ...record, outcome: (observation ? observationComplete : checks.every(check => check.status === 'PASS')) ? 'success' : 'failed', timing_complete: frozen.length === installArtifacts.length + caseArtifacts.flat().length, frozen_files: frozen });
  for (const entry of fs.readdirSync(runDir, { withFileTypes: true })) {
    if (entry.isFile() && !entry.name.startsWith('frozen.')) evidence_paths.push(path.join(runDir, entry.name));
  }
  const total = checks.length, failed = checks.filter(check => check.status !== 'PASS').length;
  if (sourceBound) {
    if (evidence) ctx.executionArtifacts = evidence;
    else {
      const { requestFailure } = require('../../../../harness/scripts/utils/request-phase') as typeof import('../../../../harness/scripts/utils/request-phase');
      checks.push({ ...requestFailure('request_input_unresolved', '已保留实际装机包的设备执行结果，当前源码对应的构建包尚未核实：' + bindingGap),
        status: 'SKIP', failure_kind: 'verification_evidence_gap', blocking_class: 'externalBlocked' });
    }
  }
  return { executed: executedCases.size > 0, ...(observation ? { observation: { complete: observationComplete, detail: observationDetail, dependencies: usedGeneration ? dependencies : [] } } : { total, failed }), checks, evidence_paths: [...new Set(evidence_paths)] };
}
