import * as fs from 'fs';
import * as path from 'path';
import { spawn, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import type { GoalRunEvent } from './goal-runner-phase';
import { realProjectPath } from './project-relative-path';
import { featurePhaseReportsDir } from '../../config';
import { killProcessTree } from './agent-invoke';
import { readRequestExecutionInputs, type RequestBuildArtifact, type RequestExecutionInputs } from './request-execution-inputs';
import { extractDerivedPlanCases, parsePlannedStepsFromCell, renderRequestDevicePlan, requestDevicePlanProblems, type RequestDeviceCase } from './derived-hylyre-plan';
import { isBlockingCheck, isRequiredCheckGap } from './check-disposition';
import type { CheckResult } from './types';
import { extractTrailingJsonObject } from './usage-capture';

export interface WorkUnitToolOperation {
  operation: 'compile' | 'ut' | 'testing';
  test_targets?: string[];
  test_plan?: string;
  cases?: string;
  /** Cases the independent verifier wrote; the runner renders the provider's plan from them. */
  device_plan?: RequestDeviceCase[];
  visual_checks?: Array<{ case_id: string; reference: string }>;
}
export interface WorkUnitToolObservation {
  invoke_id: string;
  operation: WorkUnitToolOperation['operation'];
  executed: boolean;
  successful: boolean;
  conclusive_failure?: boolean;
  detail: string;
  evidence: Array<{path: string; sha256: string}>;
  observations?: Array<{path: string; sha256: string}>;
  binding?: { targets: string[]; execution_sha256: string; artifacts?: Array<{ path: string; sha256: string }> };
}

interface Input {
  projectRoot: string;
  frameworkRoot: string;
  runId: string;
  feature: string;
  runDir: string;
  originRequest?: string;
  targets: string[];
  allowed: readonly WorkUnitToolOperation['operation'][];
  candidate: string;
  invokeId: string;
  tool: WorkUnitToolOperation;
  deadline?: string;
  signal?: AbortSignal;
  retryAfter?: string;
  visualEnv: Record<string, string>;
  history(): GoalRunEvent[];
  emit(event: Record<string, unknown>): void;
}

/** Work-unit report phases; their output trees are results, never candidate input. */
export const WORK_UNIT_REPORT_PHASES = ['compile', 'ut', 'testing', 'review'] as const;

/** A result lives with the request or CU it verifies, whatever transport ran it. Run and invocation ids keep executions apart. */
export function workUnitToolDir(projectRoot: string, feature: string, runId: string, operation: string, invokeId: string): string {
  return path.join(featurePhaseReportsDir(projectRoot, feature, operation), `${runId}-${invokeId}`);
}

/** Each execution's own issued outputs. Its inputs (author plans, cases) stay the author's; changing them only ends the evidence's currency. */
export function issuedToolOutputs(projectRoot: string, feature: string, runId: string, events: readonly GoalRunEvent[]): string[] {
  return events.flatMap(event => {
    const tool = event.type === 'harness_end' ? event.work_unit_tool_result : undefined;
    if (!tool) return [];
    const own = path.relative(projectRoot, workUnitToolDir(projectRoot, feature, runId, tool.operation, tool.invoke_id)).split(path.sep).join('/') + '/';
    return tool.evidence.map(file => file.path).filter(file => file.startsWith(own));
  });
}

export function currentWorkUnitFiles(root: string, authorized: readonly string[]): string[] {
  const targets = new Set<string>();
  function visit(file: string): void {
    const local = fs.lstatSync(path.resolve(root, file), { throwIfNoEntry: false });
    if (!local || local.isSymbolicLink()) return;
    const candidate = realProjectPath(root, file, 'work unit target');
    if (local.isDirectory()) {
      for (const entry of fs.readdirSync(candidate)) {
        if (!entry.startsWith('.') && !['build', 'dist', 'node_modules', 'oh_modules', 'coverage'].includes(entry)) visit(path.join(file, entry));
      }
    } else if (local.isFile() && !path.basename(file).startsWith('.')) targets.add(path.relative(root, candidate).split(path.sep).join('/'));
  }
  for (const file of authorized) visit(file);
  return [...targets].sort();
}

/** UT modules of the authorized work. A planned file not yet written belongs to its module already: modules are path prefixes. */
export function unitTestModules(root: string, frameworkRoot: string, authorized: readonly string[]): string[] {
  const planned = authorized.filter(file => !fs.lstatSync(path.resolve(root, file), { throwIfNoEntry: false }));
  return readRequestExecutionInputs(root, frameworkRoot, 'ut', [...currentWorkUnitFiles(root, authorized), ...planned])?.scope ?? [];
}

/**
 * When the request asks for UT, test files in the UT modules of the authorized files are the author's to write
 * (user ruling 2026-12-08): existing tests and profile-recognized registrations exactly, new files only in a
 * directory that holds nothing but tests. Derived from the project on each launch, never from the design.
 */
export function requestedUnitTestWrites(root: string, frameworkRoot: string, modules: readonly string[],
  isTest: (file: string) => boolean, requested: readonly string[]): Array<{ path: string; match: 'exact' | 'prefix' }> {
  if (!requested.includes('ut') || !modules.length) return [];
  const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...modules],
    { cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (git.status !== 0) return [];
  const files = git.stdout.split('\0').filter(Boolean);
  let registrations: string[] = [];
  try {
    const { loadFrameworkConfig } = require('../../config') as typeof import('../../config');
    const { loadResolvedProfile } = require('../../profile-loader') as typeof import('../../profile-loader');
    const { dispatchRequestTargetProbe } = require('../../capability-registry') as typeof import('../../capability-registry');
    registrations = dispatchRequestTargetProbe(loadResolvedProfile(root, loadFrameworkConfig(root), frameworkRoot), 'ut', root, files.filter(isTest)).registrationFiles;
  } catch { /* Without a readable profile only named test files are recognized. */ }
  const tests = [...new Set([...files.filter(isTest), ...registrations])];
  const dirs = [...new Set(tests.map(file => path.posix.dirname(file)))]
    .filter(dir => files.every(file => path.posix.dirname(file) !== dir || tests.includes(file)));
  return [...dirs.sort().map(dir => ({ path: dir, match: 'prefix' as const })),
    ...tests.filter(file => !dirs.includes(path.posix.dirname(file))).sort().map(file => ({ path: file, match: 'exact' as const }))];
}

function toolPaths(root: string, files: readonly string[]): WorkUnitToolObservation['evidence'] {
  return [...new Set(files)].flatMap(file => {
    try {
      const real = realProjectPath(root, file, 'independent tool evidence');
      return [{ path: path.relative(root, real).replace(/\\/g, '/'), sha256: createHash('sha256').update(fs.readFileSync(real)).digest('hex') }];
    } catch { return []; }
  });
}

interface ToolSubject {
  origin_request?: string;
  targets: string[];
  tests: string[];
  inputs?: WorkUnitToolObservation['evidence'];
  execution_inputs?: RequestExecutionInputs | null;
}

interface ToolReport {
  subject?: string;
  phase?: string;
  request_sha256?: string;
  request_file?: string;
  summary?: { verdict: string };
  checks?: CheckResult[];
  execution?: { executed?: boolean; exitCode?: number };
  targets?: Array<string | {path: string}>;
  execution_inputs?: RequestExecutionInputs;
  execution_artifact?: RequestBuildArtifact;
  execution_artifacts?: RequestBuildArtifact[];
}

function readToolReport(projectRoot: string, dir: string, operation: WorkUnitToolOperation['operation']) {
  const absolute = path.join(dir, operation === 'compile' ? 'compile-report.json' : 'script-report.json');
  const bytes = fs.readFileSync(absolute);
  const report = JSON.parse(bytes.toString('utf8')) as ToolReport;
  const reference = path.relative(projectRoot, absolute).split(path.sep).join('/');
  return { absolute, report, reference, digest: createHash('sha256').update(bytes).digest('hex') };
}

/** The public CLI prints its actual report after it has finished writing the originals. */
function returnedToolReport(projectRoot: string, dir: string, operation: WorkUnitToolOperation['operation']) {
  try {
    const current = readToolReport(projectRoot, dir, operation);
    const stdout = fs.readFileSync(path.join(dir, 'invocation.log'), 'utf8').trimEnd();
    if (operation === 'compile') {
      // compile --json emits a pretty-printed top-level document after any profile diagnostics.
      const start = stdout.lastIndexOf('\n{') + 1;
      const end = stdout.lastIndexOf('\n}');
      const value = extractTrailingJsonObject(stdout.slice(start, end >= start ? end + 2 : undefined));
      if (!value || value.target !== 'project' || typeof value.reportDir !== 'string' || path.resolve(projectRoot, value.reportDir) !== dir
        || value.executed !== current.report.execution?.executed || value.exitCode !== current.report.execution?.exitCode
        || (value.status !== 'PASS' && value.status !== 'FAIL')) return;
      return { ...current, code: value.status === 'PASS' ? 0 : 1 };
    }
    const lines = stdout.split(/\r?\n/).reverse();
    for (const line of lines) {
      let value: Record<string, unknown>;
      try { value = JSON.parse(line); } catch { continue; }
      if (!value || typeof value !== 'object') continue;
      if (value.subject !== 'request' || typeof value.report !== 'string' || path.resolve(projectRoot, value.report) !== current.absolute
        || current.report.subject !== 'request' || current.report.phase !== operation || !current.report.request_sha256
        || value.request_sha256 !== current.report.request_sha256 || value.verdict !== current.report.summary?.verdict) continue;
      const summary = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf8')) as {
        subject?: string; phase?: string; request_sha256?: string; verdict?: string;
        evidence?: { script_report?: string; script_report_sha256?: string; native?: unknown };
      };
      const originals = (current.report.checks ?? []).flatMap(check =>
        (check.structured as { request_evidence?: WorkUnitToolObservation['evidence'] } | undefined)?.request_evidence ?? []);
      if (summary.subject === 'request' && summary.phase === operation && summary.request_sha256 === current.report.request_sha256
        && summary.verdict === value.verdict && summary.evidence?.script_report === current.reference
        && summary.evidence?.script_report_sha256 === current.digest && JSON.stringify(summary.evidence.native ?? []) === JSON.stringify(originals)) {
        return { ...current, code: value.verdict === 'PASS' ? 0 : 1 };
      }
    }
  } catch { /* A report without its terminal originals cannot settle the tool window. */ }
}

function reportMatchesOriginal(projectRoot: string, dir: string, operation: WorkUnitToolOperation['operation'],
  subject: ToolSubject, report: ToolReport): boolean {
  if (!subject.origin_request) return true;
  if (!report.request_file) return false;
  const supplied = path.resolve(projectRoot, report.request_file);
  const origin = path.resolve(projectRoot, subject.origin_request);
  if (operation === 'compile') return supplied === origin;
  if (supplied !== path.join(dir, 'request.json')) return false;
  const original = JSON.parse(fs.readFileSync(supplied, 'utf8')) as { origin_request?: string; phase?: string };
  return original.phase === operation && !!original.origin_request && path.resolve(projectRoot, original.origin_request) === origin;
}

function readToolObservation(input: Input, invokeId: string, dir: string, subject: ToolSubject, code: number | null,
  returned = readToolReport(input.projectRoot, dir, input.tool.operation)): WorkUnitToolObservation {
  const { projectRoot, frameworkRoot } = input;
  const { operation } = input.tool;
  const { report, reference } = returned;
  const resolve = (file: string) => path.relative(projectRoot, file).split(path.sep).join('/');
  const assertion = report.checks?.find(check => check.id === 'request_test_execution');
  const originals = (assertion?.structured as { request_evidence?: WorkUnitToolObservation['evidence'] } | undefined)?.request_evidence ?? [];
  const references = operation === 'testing' ? originals.filter(file => path.basename(file.path) === 'visual-observation.json').map(file => {
    const absolute = realProjectPath(projectRoot, file.path, 'independent visual observation');
    const bytes = fs.readFileSync(absolute);
    if (createHash('sha256').update(bytes).digest('hex') !== file.sha256) throw new Error('独立视觉观测原件已变化。');
    const observation = JSON.parse(bytes.toString('utf8')) as { reference: string; ref_sha256: string };
    return { path: observation.reference, sha256: observation.ref_sha256 };
  }) : [];
  const evidence = toolPaths(projectRoot, [resolve(path.join(dir, 'invocation.log')), reference,
    ...(operation !== 'compile' ? [resolve(path.join(dir, 'summary.json'))] : []), ...originals.map(entry => entry.path),
    ...[...subject.inputs ?? [], ...references].map(entry => entry.path)]);
  const bindingTargets = report.targets?.map(target => typeof target === 'string' ? target : target.path) ?? [...subject.targets, ...subject.tests];
  const scoped = [...subject.targets, ...subject.tests].every(target => bindingTargets.includes(target));
  const checked = readRequestExecutionInputs(projectRoot, frameworkRoot, operation, bindingTargets);
  const packages = [...report.execution_artifacts ?? [], ...(report.execution_artifact ? [report.execution_artifact] : [])].map(artifact => ({
    path: path.isAbsolute(artifact.path) ? resolve(artifact.path) : artifact.path, sha256: artifact.sha256,
  }));
  const matchedPackages = toolPaths(projectRoot, packages.map(artifact => artifact.path));
  const present = (ref: WorkUnitToolObservation['evidence'][number], files = evidence) =>
    files.some(item => item.path === ref.path && item.sha256 === ref.sha256);
  const stableInputs = [...subject.inputs ?? [], ...references].every(ref => present(ref));
  const stable = scoped && stableInputs && checked && checked.sha256 === (report.execution_inputs?.sha256 ?? subject.execution_inputs?.sha256);
  const sameObjects = (operation !== 'testing' || packages.length > 0) && packages.every(ref => present(ref, matchedPackages));
  const binding = stable && sameObjects ? { targets: bindingTargets, execution_sha256: checked.sha256, ...(packages.length ? { artifacts: packages } : {}) } : undefined;
  const reachedTests = originals.length > 0 && originals.every(ref => present(ref));
  const unbound = report.checks?.some(check => isRequiredCheckGap(check) || [
    'request_execution_inputs_changed', 'request_input_changed', 'request_binding_stale',
  ].includes(check.id));
  const executed = code !== null && !!binding && (operation === 'compile' ? report.execution?.executed === true
    : reachedTests && ['PASS', 'FAIL'].includes(assertion?.status ?? ''));
  const successful = executed && code === 0 && (operation === 'compile' ? report.execution?.exitCode === 0 : assertion?.status === 'PASS');
  const blocking = [...new Set(report.checks?.filter(check => isBlockingCheck(check)).map(check => check.details).filter(Boolean))].join('；');
  const compileFailures = operation === 'compile' ? blocking : undefined;
  const conclusive_failure = executed && !unbound && (operation === 'compile'
    ? !!report.execution?.exitCode || !!compileFailures : assertion?.status === 'FAIL');
  const counts = assertion?.details.match(/total=(\d+), failed=(\d+)/);
  const untested = (report.checks ?? []).filter(check => check.id === 'request_device_acceptance' && check.status === 'WARN')
    .map(check => (check.structured as { acceptance_id?: string } | undefined)?.acceptance_id).filter(Boolean);
  const unlinked = (report.checks ?? []).flatMap(check => {
    const row = (check.structured as { request_device_case?: { tc_id?: string; unlinked_acceptance_ids?: string[] } } | undefined)?.request_device_case;
    return row?.unlinked_acceptance_ids?.length ? [`${row.tc_id} 的 ${row.unlinked_acceptance_ids.join('、')} 未关联到该承诺`] : [];
  });
  const unsourced = (report.checks?.find(check => check.id === 'request_expectation_source')?.structured as { missing_sources?: string[] } | undefined)?.missing_sources ?? [];
  const notes = [subject.tests.length ? `目标 ${subject.tests.join('、')}` : '', untested.length ? `本次未测 ${untested.join('、')}` : '',
    unsourced.length ? `缺来源断言（导航）${unsourced.join('、')}` : '', ...unlinked].filter(Boolean);
  const ran = counts ? `本次 ${Number(counts[1]) - Number(counts[2])}/${counts[1]} 通过` : assertion?.details;
  return { invoke_id: invokeId, operation, executed, successful, conclusive_failure, ...(binding ? { binding } : {}),
    detail: `${operation} ${executed ? ran ?? (compileFailures || '已执行') : `缺完整或当前可比的真实执行${blocking ? `：${blocking}` : ''}`}${notes.map(note => `；${note}`).join('')}；原件 ${reference}`,
    evidence, ...(reachedTests ? { observations: originals } : {}) };
}

/**
 * Why a selected tool would run empty or be refused before it starts. The runner returns these to the verifier
 * that chose the tool (plan 0dad87e7 §4.2, §5), never to the product author.
 */
export function workUnitSelectionProblems(projectRoot: string, tool: WorkUnitToolOperation): string[] {
  if (tool.operation === 'ut') return tool.test_targets?.length ? [] : ['ut 没有 test_targets：请选择本工作单元实际可执行的单测文件。'];
  if (tool.operation !== 'testing') return [];
  if (!tool.device_plan?.length && !tool.test_plan) return ['testing 没有用例：在 testing 项下给 device_plan 用例，或用 test_plan 指定现有用例文件。'];
  let plan: string;
  try {
    plan = tool.device_plan?.length ? renderRequestDevicePlan(tool.device_plan)
      : fs.readFileSync(realProjectPath(projectRoot, tool.test_plan!, 'independent device test plan'), 'utf8');
  } catch (error) { return [(error as Error).message]; }
  const rows = extractDerivedPlanCases(plan);
  if (tool.device_plan?.length && rows.length !== tool.device_plan.length) return ['用例 id 须形如 TC-1，且每条用例都要有 id。'];
  const sensitive = rows.filter(row => {
    const steps = parsePlannedStepsFromCell(row.steps_raw);
    return steps.ok && steps.steps.some(step => 'clear_app' in step || 'uninstall' in step || 'shell' in step
      || /^(?:clear_app|uninstall|shell)$/.test(String((step.action as { type?: unknown } | undefined)?.type ?? '')));
  }).map(row => `${row.tc_id}：设备操作涉及清除数据、卸载或 shell，需要走具备明确授权的设备操作入口。`);
  const unmatched = (tool.visual_checks ?? []).filter(item => !rows.some(row => row.tc_id === item.case_id))
    .map(item => `visual_checks 的 ${item.case_id} 不在本次用例里：参考图 ${item.reference} 要绑定到本计划中到达该界面的用例。`);
  return [...requestDevicePlanProblems(plan), ...sensitive, ...unmatched];
}

export function workUnitToolCurrent(projectRoot: string, frameworkRoot: string, tool: WorkUnitToolObservation): boolean {
  const bound = tool.binding;
  return !!bound
    && readRequestExecutionInputs(projectRoot, frameworkRoot, tool.operation, bound.targets)?.sha256 === bound.execution_sha256
    && [...tool.evidence, ...bound.artifacts ?? []].every(entry => toolPaths(projectRoot, [entry.path])[0]?.sha256 === entry.sha256);
}

async function executeTool(input: Input, invokeId: string, args: string[], log: string): Promise<number | null> {
  if (input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now()) return null;
  const env = { ...process.env, ...input.visualEnv };
  for (const key of Object.keys(env)) if (/^MAISON_(GOAL_|FEATURE|CURRENT_PHASE|PHASE_|RUN_ID|ORCHESTRATION)/i.test(key)
    && !Object.prototype.hasOwnProperty.call(input.visualEnv, key)) delete env[key];
  env.TS_NODE_PROJECT = path.join(input.frameworkRoot, 'harness', 'tsconfig.json');
  // Names the exact execution directory the runner chose; only an origin request makes the process a managed request tool.
  env.MAISON_WORK_UNIT_TOOL = JSON.stringify({ feature: input.feature, runId: input.runId, invokeId });
  const child = spawn(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), ...args], {
    cwd: input.projectRoot, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const abort = () => { if (child.pid) void killProcessTree(child.pid); };
  const timeout = input.deadline ? setTimeout(abort, Math.min(2 ** 31 - 1, Math.max(1, Date.parse(input.deadline) - Date.now()))) : undefined;
  input.signal?.addEventListener('abort', abort, { once: true });
  try {
    return await new Promise(resolve => {
      const sink = fs.createWriteStream(log, { flags: 'wx' });
      sink.on('error', abort);
      child.stdout.pipe(sink, { end: false });
      child.stderr.pipe(sink, { end: false });
      let failed = false;
      child.on('error', error => { failed = true; sink.write(String(error)); });
      child.once('close', code => sink.end(() => resolve(failed ? null : code)));
    });
  } finally {
    if (timeout) clearTimeout(timeout);
    input.signal?.removeEventListener('abort', abort);
  }
}

export async function runWorkUnitTool(input: Input): Promise<WorkUnitToolObservation> {
  const { operation } = input.tool;
  if (input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now()) return {
    invoke_id: input.invokeId, operation, executed: false, successful: false, evidence: [], detail: '原请求已取消或到达用户时限。',
  };
  const previous = input.history().filter(event => event.type === 'harness_end' && event.work_unit_evidence_tool === operation
    && (event.invoke_id === input.invokeId || event.invoke_id?.startsWith(input.invokeId + '-')));
  const last = previous.at(-1);
  const prior = last?.work_unit_tool_result;
  const retry = !!input.retryAfter && !!last?.ts && Date.parse(last.ts) < Date.parse(input.retryAfter);
  if (prior && last.candidate_sha256 === input.candidate
    && (prior.executed && workUnitToolCurrent(input.projectRoot, input.frameworkRoot, prior) || !prior.executed && !retry)) return prior;
  const invokeId = !previous.length ? input.invokeId : `${input.invokeId}-${previous.length + 1}`;
  const facts = { phase: operation, invoke_id: invokeId, candidate_sha256: input.candidate, work_unit_evidence_tool: operation };
  const outcome: WorkUnitToolObservation = { invoke_id: invokeId, operation, executed: false, successful: false, evidence: [], detail: '' };
  if (!input.allowed.includes(operation)) return { ...outcome, detail: `当前原请求未授权 ${operation} 操作。` };
  const { projectRoot, frameworkRoot } = input;
  const relative = (file: string) => path.relative(projectRoot, file).replace(/\\/g, '/');
  const dir = realProjectPath(projectRoot, relative(workUnitToolDir(projectRoot, input.feature, input.runId, operation, invokeId)), 'independent report directory');
  const args = ['--project-root', projectRoot, '--report-dir', relative(dir)];
  const bound = input.originRequest && fs.existsSync(path.resolve(projectRoot, input.originRequest));
  if (input.originRequest && !bound) return { ...outcome, detail: '原工作单元请求原件尚不可读。' };
  if (bound) args.push('--request-file', input.originRequest!);
  if (operation !== 'compile') args.push('--phase', operation);
  let emitted = false;
  const declaredInputs: string[] = [];
  try {
    const scopedTargets = currentWorkUnitFiles(projectRoot, input.targets);
    if (!scopedTargets.length) throw new Error('当前获准作用域缺少可供工具核对的文件。');
    // A managed tool reads its targets from the signed start below; listing a whole released layer here could overflow the command line.
    if (!bound) for (const target of scopedTargets) args.push('--target', target);
    if (operation === 'ut') {
      for (const test of input.tool.test_targets ?? []) args.push('--test-target', relative(realProjectPath(projectRoot, test, 'independent unit test')));
      if (input.tool.test_targets?.length === 0 || !input.tool.test_targets) throw new Error('请选择本工作单元实际可执行的单测文件。');
    }
    const pending = input.history().find(event => event.type === 'harness_start' && event.invoke_id === invokeId);
    if (pending) {
      const recorded = 'work_unit_subject' in pending ? pending.work_unit_subject as ToolSubject : undefined;
      if (pending.phase === operation && pending.work_unit_evidence_tool === operation && pending.candidate_sha256 && recorded) {
        const returned = returnedToolReport(projectRoot, dir, operation);
        if (returned && reportMatchesOriginal(projectRoot, dir, operation, recorded, returned.report)) {
          const sameInput = pending.candidate_sha256 === input.candidate && recorded.origin_request === input.originRequest
            && JSON.stringify(recorded.targets) === JSON.stringify(scopedTargets)
            && JSON.stringify(recorded.tests) === JSON.stringify(input.tool.test_targets ?? []);
          const recovered = sameInput ? readToolObservation(input, invokeId, dir, recorded, returned.code, returned)
            : { ...outcome, detail: '已有工具交回对应原候选；在当前获准输入上重新取证。' };
          input.emit({ type: 'harness_end', ...facts, candidate_sha256: pending.candidate_sha256, work_unit_tool_result: recovered });
          return sameInput ? recovered : runWorkUnitTool(input);
        }
      }
      return { ...outcome, detail: '原工具已发起但缺结束原件；保留真实现场，直到工具对账完成。' };
    }
    if (operation === 'testing') {
      if (!bound) throw new Error('设备实际执行需要当前原请求和候选包绑定。');
      const problems = workUnitSelectionProblems(projectRoot, input.tool);
      if (problems.length) throw new Error(problems.join('；'));
      const testPlan = input.tool.device_plan?.length ? path.join(dir, 'independent-test-plan.md')
        : realProjectPath(projectRoot, input.tool.test_plan!, 'independent device test plan');
      if (input.tool.device_plan?.length) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(testPlan, renderRequestDevicePlan(input.tool.device_plan), { encoding: 'utf8', flag: 'wx' });
      }
      args.push('--test-plan', relative(testPlan));
      declaredInputs.push(relative(testPlan));
      if (input.tool.cases) {
        const cases = relative(realProjectPath(projectRoot, input.tool.cases, 'independent device cases'));
        args.push('--cases', cases);
        declaredInputs.push(cases);
      }
    }
    fs.mkdirSync(dir, { recursive: true });
    const inputs = toolPaths(projectRoot, declaredInputs);
    if (inputs.length !== declaredInputs.length) throw new Error('独立工具输入原件不可读。');
    const tests = input.tool.test_targets ?? [];
    const subject = { origin_request: input.originRequest, targets: scopedTargets, tests, inputs,
      execution_inputs: readRequestExecutionInputs(projectRoot, frameworkRoot, operation, [...scopedTargets, ...tests]),
      selection: input.tool, visual_checks: input.tool.visual_checks ?? [] };
    input.emit({ type: 'harness_start', ...facts, work_unit_subject: subject });
    emitted = true;
    const script = operation === 'compile' ? path.join(frameworkRoot, 'harness', 'scripts', 'compile.ts')
      : path.join(frameworkRoot, 'harness', 'harness-runner.ts');
    const code = await executeTool(input, invokeId, [script, ...args, ...(operation === 'compile' ? ['--json'] : [])], path.join(dir, 'invocation.log'));
    const settledWithinGrant = !input.signal?.aborted && (!input.deadline || Date.parse(input.deadline) > Date.now());
    Object.assign(outcome, readToolObservation(input, invokeId, dir, subject, settledWithinGrant ? code : null));
  } catch (error) {
    // A tool that wrote no report still said why; its last output line reaches the author and verifier, not only the log.
    const log = path.join(dir, 'invocation.log');
    const said = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1) : undefined;
    outcome.detail = [(error as Error).message, said && `工具输出最后一行：${said.slice(0, 300)}`].filter(Boolean).join('；');
    outcome.evidence = toolPaths(projectRoot, [relative(path.join(dir, 'invocation.log'))]);
  }
  if (emitted) input.emit({ type: 'harness_end', ...facts, work_unit_tool_result: outcome });
  (require('./requirement-home') as typeof import('./requirement-home')).refreshRequirementHome(projectRoot, input.feature);
  return outcome;
}
