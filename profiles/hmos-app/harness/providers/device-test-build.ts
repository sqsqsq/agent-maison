/**
 * device_test.build → provider `hvigor_app`
 */
import * as fs from 'fs';
import * as path from 'path';
import { featurePhaseReportsDir } from '../../../../harness/config';
import type { CapabilityProvider } from './types';
import {
  runHvigorAssembleApp,
  loadResolvedCodingConfig,
  discoverAppHapArtifacts,
  detectStaleSignedSuspect,
  isHvigorBuildSuccessful,
  type HvigorRunResult,
  type HapDiscoveryCandidate,
} from '../hvigor-runner';
import {
  resolveProductSelection,
  buildProductSelectionUnresolvedGuidance,
  summarizeUnresolvedCause,
  type ProductSelection,
} from '../product-selection';
import { computeHapSha256Full } from '../build-fingerprint';
import { captureCustomSigning, collectDeployment, deploymentTasks, uncoveredModules } from '../deployment';
import { stableStringify } from '../../../../harness/scripts/utils/evidence-bytes';
import type { RequestBuildArtifact } from '../../../../harness/scripts/utils/request-execution-inputs';
import { DEVICE_TEST_BUILD_RESULT, evaluateDeviceTestBuildReuse, inspectBuildInputs } from '../device-test-build-reuse';
// plan d8c5f3a7 T4 接线：构建**当刻**把源码快照绑定到 HAP——抓 self-revert 的关键一环

export const provider: CapabilityProvider = {
  id: 'hvigor_app',
  capability: 'device_test.build',
  exports: ['runDeviceTestAppBuild'],
};

export interface DeviceTestBuildOptions {
  projectRoot: string;
  harnessRoot: string;
  frameworkRoot?: string;
  feature?: string;
  reportDir?: string;
  phase: string;
  product?: string;
  buildMode?: 'debug' | 'release';
  skipEnvVar?: string;
}

export interface DeviceTestBuildResult {
  hvigor: HvigorRunResult;
  hapPath: string | null;
  resolvedProduct: string;
  resolvedBuildMode: 'debug' | 'release';
  reused?: boolean;
  hapMtimeMs?: number | null;
  hapBuiltAt?: string | null;
  inputsMaxMtimeMs?: number;
  reuseReason?: string;
  /** 实际扫描过的 outputs 目录（plan d7e4b2a9 t1；命中/未命中都记录，供 FAIL 文案列出） */
  scannedDirs?: string[];
  /** 所选 product 的诊断候选，按稳定优先级排序；未通过验证时 hapPath 仍为 null。 */
  candidates?: HapDiscoveryCandidate[];
  /** 配对 unsigned 比 signed 新时，不采用 signed。 */
  staleSuspect?: boolean;
  staleSuspectUnsignedPath?: string | null;
  staleSuspectNote?: string;
  /** t5（plan a7c3f9e2）：本次构建前单次解析的 ProductSelection（分类/报告用），unresolved 时另有 product=null */
  productSelection?: ProductSelection;
  artifactValidation?: ReturnType<typeof detectStaleSignedSuspect>;
  hapSha256Full?: string | null;
  buildInputsSha256?: string;
  artifacts?: RequestBuildArtifact[];
  tasks?: HvigorRunResult[];
}

function writeBuildResultSummary(
  reportDir: string,
  payload: Record<string, unknown>,
): void {
  fs.mkdirSync(reportDir, { recursive: true });
  const summaryPath = path.join(reportDir, DEVICE_TEST_BUILD_RESULT);
  fs.writeFileSync(summaryPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
}

function reusedHvigorStub(reason: string, prior: Record<string, unknown> = {}): HvigorRunResult {
  return {
    executed: false,
    exitCode: 0,
    durationMs: 0,
    logExcerpt: reason,
    errors: [],
    successMarkerFound: true,
    command: typeof prior.hvigorCommand === 'string' ? prior.hvigorCommand : undefined,
    logPath: typeof prior.hvigorLogPath === 'string' ? prior.hvigorLogPath : undefined,
    metaPath: typeof prior.hvigorMetaPath === 'string' ? prior.hvigorMetaPath : undefined,
    environment: prior.environment as HvigorRunResult['environment'],
  };
}

/** unresolved 阻断桩：exitCode=1 + 引导文案 → 上游（check-testing 门禁）按 FAIL 报告，不崩溃。 */
function unresolvedHvigorStub(selection: ProductSelection): HvigorRunResult {
  const guidance = buildProductSelectionUnresolvedGuidance(selection);
  return {
    executed: false,
    exitCode: 1,
    durationMs: 0,
    logExcerpt: `[product-selection unresolved]\n${guidance}`,
    errors: [{ message: summarizeUnresolvedCause(selection) }],
  };
}

/**
 * device-testing 出口的构建成功判据（导出供 t1(f) 生产路径回归：**真实出口函数**，
 * 与 coding/ut/check-testing 共用 isHvigorBuildSuccessful）。
 */
export function isDeviceTestBuildOk(res: HvigorRunResult): boolean {
  return isHvigorBuildSuccessful(res);
}

export function customBuildCovers(result: HvigorRunResult, modules: readonly { name: string; target: string }[]): boolean {
  try {
    const log = result.logAbsPath ? fs.readFileSync(result.logAbsPath, 'utf8') : result.logExcerpt;
    return modules.every(module => log.includes(`:${module.name}:${module.target}@`));
  } catch { return false; }
}

export function runDeviceTestAppBuild(opts: DeviceTestBuildOptions): DeviceTestBuildResult {
  // review P1（第二轮）：env 显式跳过必须在**任何解析/复用/HAP 扫描/daemon 操作之前**
  // 短路为 skippedByEnv 失败——否则 unresolved 会让位给 skip，selection.product=null
  // 空 product 扫到任意旧 HAP 即可 reuse:true，被 check-testing 判 PASS，
  // 重新引入"未确认编译形态却通过"的核心事故。
  const skipEnvVar = opts.skipEnvVar ?? 'HARNESS_SKIP_DEVICE_TEST_BUILD';
  if (process.env[skipEnvVar]) {
    const hvigor: HvigorRunResult = {
      executed: false,
      skippedByEnv: true,
      durationMs: 0,
      logExcerpt: `[skipped] env ${skipEnvVar}=${process.env[skipEnvVar]}`,
      errors: [],
    };
    return {
      hvigor,
      hapPath: null,
      resolvedProduct: '(skipped-by-env)',
      resolvedBuildMode: opts.buildMode ?? 'debug',
    };
  }

  // t5（plan a7c3f9e2 ⑤）：本作用域内只解析一次（purpose=device_test，读
  // HARNESS_DEVICE_TEST_PRODUCT env = confirmed_env，含 goal 冻结注入）；同一对象贯穿
  // 构建参数、复用判定、result 审计与 metaExtras 落盘（metaExtras 仅审计，不做运行时 carrier）。
  const selection = resolveProductSelection({
    projectRoot: opts.projectRoot,
    purpose: 'device_test',
    explicitProduct: opts.product,
  });
  if (selection.source === 'unresolved') {
    const hvigor = unresolvedHvigorStub(selection);
    try {
      writeBuildResultSummary(
        opts.reportDir ?? featurePhaseReportsDir(opts.projectRoot, opts.feature!, opts.phase, opts.frameworkRoot),
        {
          reused: false,
          resolvedProduct: '(unresolved)',
          resolvedBuildMode: opts.buildMode ?? 'debug',
          hapPath: null,
          hvigorExecuted: false,
          hvigorExitCode: 1,
          hvigorDurationMs: 0,
          productSelection: {
            product: null,
            source: 'unresolved',
            candidates: selection.candidates,
            purpose: selection.purpose,
          },
          rejected: 'product_selection_unresolved',
          timestamp: new Date().toISOString(),
        },
      );
    } catch {
      /* best-effort */
    }
    return {
      hvigor,
      hapPath: null,
      resolvedProduct: '(unresolved)',
      resolvedBuildMode: opts.buildMode ?? 'debug',
      productSelection: selection,
    };
  }
  const reportDir = opts.reportDir ?? featurePhaseReportsDir(opts.projectRoot, opts.feature!, opts.phase, opts.frameworkRoot);
  const reuseDecision = evaluateDeviceTestBuildReuse({
    projectRoot: opts.projectRoot,
    product: selection.product!,
    buildMode: opts.buildMode,
    reportDir,
  });
  const resolvedProduct = selection.product!;
  const resolvedBuildMode = reuseDecision.resolvedBuildMode;
  const tasks: HvigorRunResult[] = [];
  const config = loadResolvedCodingConfig(opts.projectRoot);
  const standard = config.mode === 'module' && config.task === 'assembleHap' && config.driver !== 'assemble_app_project'
    && !config.extraArgs.some(arg => arg.startsWith('module='));
  const selected = reuseDecision.modules ?? [];
  let freshlySigned: ReturnType<typeof captureCustomSigning> | undefined;
  const build = (forceFullBuild = reuseDecision.forceFullBuild): HvigorRunResult => {
    if (reuseDecision.issue || !reuseDecision.buildInputsSha256) return {
      executed: false, durationMs: 0, errors: [{ message: reuseDecision.reason }], logExcerpt: reuseDecision.reason,
    };
    if (!reuseDecision.artifactEligible) {
      try { freshlySigned = captureCustomSigning(opts.projectRoot, resolvedProduct, selected); }
      catch { /* The compile can still run. Without a pre-build observation no package can be adopted. */ }
    }
    const commands: Array<{ task: string; modules?: string[] }> = standard && selected.length ? deploymentTasks(selected) : [{ task: config.task }];
    const missing = standard ? [] : uncoveredModules(opts.projectRoot, selected);
    if (missing.length && ['assembleHap', 'assembleHsp', 'assembleApp'].includes(config.task)) commands.push(...deploymentTasks(missing));
    for (const command of commands) {
      const result = runHvigorAssembleApp({
        projectRoot: opts.projectRoot, harnessRoot: opts.harnessRoot, frameworkRoot: opts.frameworkRoot,
        feature: opts.feature, reportDir, phase: opts.phase, skipEnvVar,
        task: command.task, deviceModules: command.modules,
        ...(command.modules ? { extraArgs: config.extraArgs.filter((arg, index) => !arg.startsWith('module=')
          && !(arg === '-p' && config.extraArgs[index + 1]?.startsWith('module='))) } : {}),
        product: resolvedProduct, buildMode: resolvedBuildMode,
        daemon: false, forceNoDaemon: forceFullBuild, freezeDimensions: true,
        logBasename: command.task === 'assembleHsp' ? 'hvigor-hsp-build.log' : 'hvigor-app-build.log',
        metaExtras: { productSelection: selection, modules: command.modules },
      });
      tasks.push(result);
      if (!isDeviceTestBuildOk(result) || result.signSkipped || result.signingConfigMissing) break;
    }
    return tasks.at(-1)!;
  };
  let reused = reuseDecision.reuse;
  let reuseReason = reuseDecision.reason;
  let hvigor = reused
    ? reusedHvigorStub(`复用 HAP（跳过 hvigor）：${reuseDecision.reason}`, reuseDecision.priorResult)
    : build();
  // 构建后重新发现；不能回退到构建前路径。增量 UP-TO-DATE 无需晚于启动时间。
  const inspect = () => {
    const discovery = discoverAppHapArtifacts(opts.projectRoot, resolvedProduct);
    const artifactValidation = discovery.signedPath ? detectStaleSignedSuspect(discovery.signedPath) : undefined;
    return { discovery, artifactValidation, sha256: artifactValidation?.status === 'valid' ? computeHapSha256Full(discovery.signedPath) : null };
  };
  let { discovery, artifactValidation, sha256: hapSha256Full } = inspect();
  if (reused && !selected.length && (discovery.signedPath !== reuseDecision.hapPath || hapSha256Full !== reuseDecision.hapSha256Full)) {
    reused = false;
    reuseReason = '已核对的包在构建结果读回前发生变化，重新执行构建';
    hvigor = build(true);
    ({ discovery, artifactValidation, sha256: hapSha256Full } = inspect());
  }
  const processOk = reused || isDeviceTestBuildOk(hvigor) && !hvigor.signSkipped && !hvigor.signingConfigMissing;
  let hapPath = processOk && artifactValidation?.status === 'valid' ? discovery.signedPath : null;
  if (!hapSha256Full || !reuseDecision.artifactEligible) hapPath = null;
  let artifacts: RequestBuildArtifact[] | undefined;
  if (selected.length) {
    hapPath = null;
    if (processOk) try {
      if (!reused && !standard && !['assembleHap', 'assembleHsp', 'assembleApp'].includes(config.task)
        && !customBuildCovers(hvigor, selected)) {
        throw new Error('自定义任务日志未证明当前模块及目标已构建');
      }
      artifacts = collectDeployment(opts.projectRoot, resolvedProduct, selected);
      if (!reuseDecision.artifactEligible && !freshlySigned?.(artifacts)) throw new Error(`${reuseDecision.reason}，未核实本轮新签名的完整制品`);
      if (reused && stableStringify(artifacts) !== stableStringify(reuseDecision.artifacts)) throw new Error('复用时安装成员发生变化');
      const entry = artifacts.find(item => item.entry);
      if (!entry) throw new Error('缺少入口模块制品');
      hapPath = path.resolve(opts.projectRoot, entry.path);
      hapSha256Full = artifacts.length === 1 ? entry.sha256 : null;
      artifactValidation = detectStaleSignedSuspect(hapPath);
    } catch (error) {
      artifacts = undefined;
      hvigor.diagnostics = [...(hvigor.diagnostics ?? []), (error as Error).message];
    }
  }
  const hapMtimeMs = artifactValidation?.signedMtimeMs ?? null;
  const hapBuiltAt = hapMtimeMs === null ? null : new Date(hapMtimeMs).toISOString();
  const postBuildInputs = hapPath && !reused
    ? inspectBuildInputs(opts.projectRoot, resolvedProduct, resolvedBuildMode).sha256
    : reuseDecision.buildInputsSha256;
  const buildInputsSha256 = hapPath && postBuildInputs === reuseDecision.buildInputsSha256 ? postBuildInputs : undefined;
  if (hapPath && !buildInputsSha256) {
    hvigor.diagnostics = [...(hvigor.diagnostics ?? []), postBuildInputs ? '实际构建输入发生变化' : '构建后无法核实输入'];
    hapPath = null;
    artifacts = undefined;
  }
  if (!hapPath) {
    const note = !processOk ? 'Hvigor 进程未通过，磁盘候选不能覆盖退出/超时/成功标记失败' : artifactValidation?.note ?? (discovery.signedPath
      ? 'signed HAP 内容摘要读取失败'
      : `所选 product=${resolvedProduct} 未发现 signed 主 HAP`);
    hvigor.diagnostics = [...(hvigor.diagnostics ?? []), note];
  }
  const result: DeviceTestBuildResult = {
    hvigor, hapPath, resolvedProduct, resolvedBuildMode, reused, artifacts, tasks,
    hapMtimeMs, hapBuiltAt, hapSha256Full: hapPath ? hapSha256Full : null, buildInputsSha256,
    inputsMaxMtimeMs: reuseDecision.inputsMaxMtimeMs, reuseReason,
    scannedDirs: discovery.scannedDirs, candidates: discovery.candidates, productSelection: selection,
    artifactValidation,
    staleSuspect: artifactValidation?.staleSuspect,
    staleSuspectUnsignedPath: artifactValidation?.unsignedPath,
    staleSuspectNote: artifactValidation?.note,
  };
  try {
    writeBuildResultSummary(reportDir, {
      ...result, hvigor: undefined,
      buildSucceeded: Boolean(hapPath),
      hvigorExecuted: hvigor.executed, hvigorExitCode: hvigor.exitCode ?? null,
      hvigorDurationMs: hvigor.durationMs, hvigorLogPath: hvigor.logPath ?? null,
      hvigorMetaPath: hvigor.metaPath ?? null, environment: hvigor.environment,
      hvigorCommand: hvigor.command ?? null,
      candidateCount: discovery.candidates.length,
      timestamp: new Date().toISOString(),
    });
  } catch { /* best-effort：报告不可写只会使后续调用重新构建 */ }
  return result;
}
