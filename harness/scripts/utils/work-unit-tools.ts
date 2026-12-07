import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import { createHash } from 'crypto';
import type { GoalRunEvent } from './goal-runner-phase';
import { realProjectPath } from './project-relative-path';
import { killProcessTree } from './agent-invoke';
import { readRequestExecutionInputs, type RequestBuildArtifact, type RequestExecutionInputs } from './request-execution-inputs';
import { extractDerivedPlanCases, parsePlannedStepsFromCell } from './derived-hylyre-plan';
import { isBlockingCheck, isRequiredCheckGap } from './check-disposition';
import type { CheckResult } from './types';
import { extractTrailingJsonObject } from './usage-capture';

export interface WorkUnitToolOperation {
  operation: 'compile' | 'ut' | 'testing';
  test_targets?: string[];
  test_plan?: string;
  cases?: string;
  device_plan?: string;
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

export function workUnitToolRoot(projectRoot: string, runId: string): string {
  return path.join(projectRoot, 'doc', 'reports', 'request', `goal-${runId}`);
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
  const compileFailures = operation === 'compile' ? report.checks?.filter(check => isBlockingCheck(check)).map(check => check.details).join('；') : undefined;
  const conclusive_failure = executed && !unbound && (operation === 'compile'
    ? !!report.execution?.exitCode || !!compileFailures : assertion?.status === 'FAIL');
  return { invoke_id: invokeId, operation, executed, successful, conclusive_failure, ...(binding ? { binding } : {}),
    detail: `${operation} ${executed ? assertion?.details ?? (compileFailures || '已执行') : '缺完整或当前可比的真实执行'}；原件 ${reference}`,
    evidence, ...(reachedTests ? { observations: originals } : {}) };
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
  if (input.originRequest) env.MAISON_WORK_UNIT_TOOL = JSON.stringify({ feature: input.feature, runId: input.runId, invokeId });
  else delete env.MAISON_WORK_UNIT_TOOL;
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
  const dir = realProjectPath(projectRoot, relative(path.join(workUnitToolRoot(projectRoot, input.runId), invokeId)), 'independent report directory');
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
    for (const target of scopedTargets) args.push('--target', target);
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
      const testPlan = input.tool.device_plan ? path.join(dir, 'independent-test-plan.md')
        : input.tool.test_plan ? realProjectPath(projectRoot, input.tool.test_plan, 'independent device test plan') : undefined;
      if (!testPlan) throw new Error('缺独立方选定的设备操作及断言。');
      const plan = input.tool.device_plan ?? fs.readFileSync(testPlan, 'utf8');
      for (const row of extractDerivedPlanCases(plan)) {
        const steps = parsePlannedStepsFromCell(row.steps_raw);
        if (!steps.ok) throw new Error(steps.error);
        if (steps.steps.some(step => 'clear_app' in step || 'uninstall' in step || 'shell' in step
          || /^(?:clear_app|uninstall|shell)$/.test(String((step.action as { type?: unknown } | undefined)?.type ?? '')))) {
          throw new Error('设备操作涉及清除数据、卸载或 shell，需要走具备明确授权的设备操作入口。');
        }
      }
      if (input.tool.device_plan) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(testPlan, input.tool.device_plan, { encoding: 'utf8', flag: 'wx' });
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
    outcome.detail = (error as Error).message;
    outcome.evidence = toolPaths(projectRoot, [relative(path.join(dir, 'invocation.log'))]);
  }
  if (emitted) input.emit({ type: 'harness_end', ...facts, work_unit_tool_result: outcome });
  return outcome;
}
