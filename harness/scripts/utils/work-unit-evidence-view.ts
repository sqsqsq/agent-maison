import * as fs from 'node:fs';
import { posix as path } from 'node:path';
import { sha256File } from './evidence-bytes';
import { realProjectPath } from './project-relative-path';
import type { CaseResultV1, StepResultV1 } from './hylyre-result-protocol';
import type { CheckResult } from './types';
import type { WorkUnitToolObservation } from './work-unit-tools';
import { renderUtCaseLocations } from './work-unit-ut-view';

interface PathLine {
  path: string;
  children?: PathLine[];
}

function pathOutline(paths: readonly string[]): PathLine[] {
  const folders = new Map<string, string[]>();
  const lines: PathLine[] = [];
  for (const file of paths) {
    const slash = file.indexOf('/');
    if (slash < 0) {
      lines.push({ path: file });
      continue;
    }
    const folder = file.slice(0, slash + 1);
    const children = folders.get(folder) ?? [];
    children.push(file.slice(slash + 1));
    folders.set(folder, children);
  }
  for (const [folder, files] of folders) {
    const children = pathOutline(files);
    lines.push(children.length === 1 ? { ...children[0], path: folder + children[0].path } : { path: folder, children });
  }
  return lines;
}

function pathLines(paths: readonly string[]): string[] {
  function render(lines: readonly PathLine[], indent: string): string[] {
    return lines.flatMap(line => [indent + line.path, ...render(line.children ?? [], indent + '  ')]);
  }
  return render(pathOutline([...new Set(paths)]), '  ');
}

function originalsView(paths: readonly string[], observations: ReadonlySet<string> = new Set()): string[] {
  const directory = (file: string) => file.slice(0, file.lastIndexOf('/') + 1);
  const reportDirectories = new Set(paths.filter(file => /(?:^|\/)(?:script-report|compile-report)\.json$/u.test(file)).map(directory));
  const direct: string[] = [], nested: string[] = [];
  for (const file of new Set(paths)) {
    const observed = observations.has(file);
    const location = observed ? `${file} *` : file;
    if (reportDirectories.has(directory(file)) || observed && observations.size === 1) direct.push(`  ${location}`);
    else nested.push(location);
  }
  return [...direct, ...pathLines(nested)];
}

const pathGuide = '路径以项目根为起点，缩进按上级目录拼接。';

function executionState(tool: WorkUnitToolObservation): string {
  if (tool.pending) return '待工具交回';
  if (!tool.executed) return '无可采信的执行';
  if (tool.successful) return tool.operation === 'testing' ? '执行原件已交回' : '执行通过';
  return tool.conclusive_failure ? '实跑失败' : '已执行，结论不完整';
}

interface DeviceCaseDetails {
  request_device_case?: { tc_id: string };
  request_device_case_source?: { original?: string };
  request_device_screen_facts?: {
    last_action?: { step: number; operation: string };
    before?: string[];
    after?: string[];
    comparison?: { changes: string[]; screenshot_identical?: boolean | null };
  };
}

function observationLabel(step: StepResultV1): string | undefined {
  if (step.device_session !== true || step.outcome.status !== 'passed') return;
  const observation = step.outcome.observation;
  if (step.role === 'assertion') {
    switch (observation.assertion_type) {
      case 'presence': return 'wait_for 所写存在条件成立';
      case 'absence': return 'wait_gone 所写消失条件成立';
      case 'toast': return 'assert_toast 所写通知条件成立';
      default: return `${step.kind} 所写条件成立`;
    }
  }
  if (step.kind === 'wait') return 'wait 计时结束';
  if (step.kind === 'get_component_property') {
    const { property, value } = observation.facts ?? {};
    const valueNote = typeof value === 'boolean' ? `=${value}` : value === '[REDACTED]' ? '（值已遮蔽）'
      : value === undefined ? '（未记录值）' : '（值见原生步骤）';
    return `读取控件属性${typeof property === 'string' ? ` ${property}` : ''}${valueNote}`;
  }
  if (step.kind === 'current_app') return '读取当前应用（结果见原生步骤）';
  if (step.kind === 'has_app') return '读取应用安装状态（结果见原生步骤）';
  if (step.kind === 'set_checked') {
    const { before, after } = observation.facts ?? {};
    if (typeof before === 'boolean' && typeof after === 'boolean') return `set_checked 读到 checked ${before} → ${after}`;
  }
  if (observation.performed === true) return `${step.kind} 已执行`;
}

function deviceComparison(comparison: NonNullable<DeviceCaseDetails['request_device_screen_facts']>['comparison'],
  before: string[], after: string[]): string {
  if (!comparison) return '';
  const pair = (extension: string) => [before, after].every(files => files.some(file => file.endsWith(extension)));
  const changes = (pair('ui-dump.json') ? comparison.changes : ['缺可比较的控件树原件']).map(item => {
    // Reports that predate the distinction do not establish which heuristic produced this text.
    if (item === '页面已切换') return '原报告未区分页面路径不同与结构变化，无法可靠逐项对比';
    if (item === '无变化') return '已比较的控件树属性无变化';
    if (item === '无对比') return '缺可比较的控件树原件';
    return item;
  });
  const pixels = comparison.screenshot_identical == null || !pair('.png') ? '' : `截图文件字节${comparison.screenshot_identical ? '相同' : '不同'}`;
  return [...changes.slice(0, 2), ...(changes.length > 2 ? ['其余对比见设备报告'] : []), pixels].filter(Boolean).join('。');
}

function renderDeviceCaseLocations(projectRoot: string, tool: WorkUnitToolObservation, remaining: Set<string>): string[] {
  const signed = new Map(tool.evidence.map(ref => [ref.path, ref.sha256]));
  const registered = new Map(tool.observations?.filter(ref => signed.get(ref.path) === ref.sha256).map(ref => [ref.path, ref.sha256]));
  const boundFile = (file: string, entries: ReadonlyMap<string, string>) => {
    const digest = entries.get(file);
    if (!digest) return;
    try {
      const absolute = realProjectPath(projectRoot, file, '设备原件');
      if (sha256File(absolute) === digest) return absolute;
    } catch { /* Keep unreadable originals out of the case index. */ }
  };
  const read = <T>(file: string | undefined): T | undefined => {
    if (!file) return;
    try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; }
    catch { /* Preserve the existing tool reason when a case index is unavailable. */ }
  };
  const reportPath = tool.evidence.find(ref => path.basename(ref.path) === 'script-report.json')?.path;
  if (!reportPath) return [];
  const report = read<{ checks: CheckResult[] }>(boundFile(reportPath, signed));
  const cases = (report?.checks ?? []).flatMap((check, checkIndex) => {
    if (check.id !== 'request_device_native') return [];
    const details = check.structured as DeviceCaseDetails | undefined;
    const id = details?.request_device_case?.tc_id;
    if (!id) return [];
    const original = details.request_device_case_source?.original;
    const affected = new Set(check.affected_files ?? []);
    const native = original && affected.has(original) ? read<CaseResultV1>(boundFile(original, registered)) : undefined;
    if (!original || native?.id !== id || !Array.isArray(native.steps)) {
      const reason = original ? '' : check.details.split(/\r?\n/u, 1)[0].slice(0, 280);
      return [`${id} 缺可读的登记步骤原件及可核实的画面时点。${reason ? ` ${reason}` : ''} 见 #/checks/${checkIndex}`];
    }

    const directory = path.dirname(original);
    const steps = native.steps;
    const last = steps.filter(step => step.device_session === true && ['passed', 'failed'].includes(step.outcome.status)).at(-1);
    const relative = (file: string) => {
      if (last && check.status === 'PASS') remaining.delete(file);
      return `${path.relative(directory, file)} *`;
    };
    const reached = last ? `已到达第 ${last.index + 1} 步 ${last.kind}${last.outcome.status === 'failed' ? '，该步失败' : ''}` : '未见实际到达的设备步骤';
    const screen = details.request_device_screen_facts;
    const action = screen?.last_action;
    const actionStep = action && steps.find(step => step.index + 1 === action.step);
    const actionState = actionStep?.outcome.status === 'failed' ? '失败' : actionStep?.device_session === true
      && actionStep.outcome.status === 'passed' ? '已执行' : '未见执行成功';
    const actionLine = action ? `末次计划操作第 ${action.step} 步 ${action.operation}（${actionState}）` : '';

    const notes = new Map<string, number[]>();
    for (const step of steps) {
      const outcome = step.outcome;
      const label = outcome.status === 'failed' ? `${step.kind} 失败（${outcome.failure.code}）`
        : outcome.status === 'blocked' ? '阻塞未执行' : outcome.status === 'skipped' ? '跳过未执行' : observationLabel(step);
      if (label) notes.set(label, [...notes.get(label) ?? [], step.index + 1]);
    }
    const observations = [...notes].map(([label, numbers]) => `${label} ${numbers.map(number => `#${number}`).join('、')}`);
    if (!steps.some(step => step.role === 'assertion')) {
      observations.unshift(native.verification === 'inconclusive' ? '无原生断言，原生核验无结论' : '无原生断言');
    }

    const screenFiles = (paths?: string[]) => (paths ?? []).filter(file => file.startsWith(directory + '/')
      && affected.has(file) && boundFile(file, registered));
    const before = screenFiles(screen?.before);
    const after = screenFiles(screen?.after);
    const picture = (label: string, files: string[]) =>
      `${label} ${files.map(relative).join('、')}${files.some(file => file.endsWith('.png')) ? '' : '（无可读截图）'}`;
    const nativeInputs = ['before-action/request-steps.json', 'request-steps.json']
      .filter(file => affected.has(path.join(directory, file)) && boundFile(path.join(directory, file), registered));
    const failureFiles = steps.flatMap(step => step.outcome.status !== 'failed' ? [] : (step.artifacts ?? []).flatMap(artifact => {
      const suffix = '/' + artifact.path.replace(/\\/g, '/');
      const matches = [...registered].filter(([file, sha]) => file.startsWith(directory + '/') && file.endsWith(suffix)
        && sha === artifact.sha256 && boundFile(file, registered));
      return matches.map(([file]) => `#${step.index + 1} ${relative(file)}`);
    }));
    const comparison = deviceComparison(screen?.comparison, before, after);
    return [
      `${id} ${reached}。${actionLine ? `${actionLine}。` : ''}原件目录 ${directory}/`,
      `步骤原件 ${[original, ...nativeInputs.map(file => path.join(directory, file))].map(relative).join('、')}${observations.length ? `。${observations.join('。')}` : ''}`,
      ...(action ? [picture(`前屏（第 ${action.step} 步前）`, before)] : []),
      picture(last ? `末屏（第 ${last.index + 1} 步${last.outcome.status === 'failed' ? '失败' : ''}后的用例结束时点）` : '末屏（未核实到达时点）', after),
      ...(failureFiles.length ? [`失败步骤原件 ${failureFiles.join('、')}`] : []),
      ...(comparison ? [`两屏对照 ${comparison}。详见 #/checks/${checkIndex}/structured/request_device_screen_facts/comparison`] : []),
    ];
  });
  return cases.length ? [`设备用例索引 ${reportPath}。原件名相对于各例目录，#/checks 指设备报告。#n 指 case-result.json 的 /steps/(n-1)。用前屏判满足时，同时引用同用例画面和对应实跑步骤（case-result.json#/steps/N，N 从 0 开始）。前屏可直接引用来报告当时可见的反例。若同时引用该次失败步骤，请说明实际失败。末屏是用例结束时点，可与同例更早实跑步骤一起引用。画面只显示该时点的状态。要判定某次操作造成的变化，需有能区分变化的原件。后续或未执行的操作、未采集的时点仍需另证。`, ...cases] : [];
}

export function renderToolEvidence(tools: readonly WorkUnitToolObservation[], projectRoot?: string): string {
  const guide = tools.some(tool => tool.observations?.length) ? `${pathGuide} 文件名后的 * 表示登记的观察位置。引用使用路径本身。` : pathGuide;
  return [guide, ...tools.flatMap(tool => {
    const observations = new Set(tool.observations?.map(ref => ref.path));
    const paths = new Set([...tool.evidence.map(ref => ref.path), ...observations]);
    const cases = projectRoot && tool.operation === 'testing' ? renderDeviceCaseLocations(projectRoot, tool, paths) : [];
    const ut = projectRoot && tool.operation === 'ut' ? renderUtCaseLocations(projectRoot, tool) : '';
    return [`${tool.operation} ${tool.invoke_id}（${executionState(tool)}）`, tool.detail,
      ...cases,
      ...(ut ? [ut] : []),
      ...originalsView([...paths], observations),
      ...(tool.binding?.targets.length ? ['受测目标', ...pathLines(tool.binding.targets)] : []),
      ...(tool.binding?.artifacts?.length ? ['受测产物', ...pathLines(tool.binding.artifacts.map(ref => ref.path))] : [])];
  })].join('\n');
}

interface PriorEvidence {
  candidate: string;
  selection?: string;
  tools: readonly { operation: string; expired: boolean; originals: readonly string[] }[];
  missing?: readonly { expectation?: number; missing: string }[];
}

export function renderPriorEvidence(prior: PriorEvidence): string {
  return [`历史候选 ${prior.candidate}`, ...(prior.selection ? [`选证原件 ${prior.selection}`] : []), pathGuide,
    ...prior.tools.flatMap(tool => [`${tool.operation}（${tool.expired ? '原件对当前候选已过期' : '仍可用于当前候选'}）`, ...originalsView(tool.originals)]),
    ...(prior.missing ?? []).map(gap => `历史缺证${gap.expectation === undefined ? '' : ` ${gap.expectation}`} ${gap.missing}`),
  ].join('\n');
}
