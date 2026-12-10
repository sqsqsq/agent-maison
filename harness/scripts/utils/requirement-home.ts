/**
 * Requirement home page (plan 4688c97d §6): one generated README per requirement, rebuilt from the
 * originals on disk whenever a result lands. It is a projection only — never a completion source.
 */
import * as fs from 'fs';
import * as path from 'path';
import { featureDir, featureFilePath, featurePhaseReportsDir } from '../../config';
import { tryParseCuFeatureId } from './feature-identity';
import { deriveChangeUnitFeatureId } from './change-unit-path';
import type { GoalRunEvent } from './goal-runner-phase';
import type { CheckResult } from './types';

const STEPS = ['compile', 'ut', 'testing', 'review'] as const;
type Row = Record<string, unknown>;

/** The page belongs to the requirement; a CU result is listed on its parent's page. */
export function requirementHomePath(projectRoot: string, feature: string): string {
  return featureFilePath(projectRoot, tryParseCuFeatureId(feature)?.blueprintId ?? feature, 'README.md');
}

function readJson(file: string): Row | undefined {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) as Row; } catch { return undefined; }
}
function cell(value: unknown): string { return String(value ?? '').replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' '); }
function dirs(dir: string): string[] {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort(); } catch { return []; }
}

interface RunFacts { id: string; dir: string; manifest: Row; events: GoalRunEvent[] }

function goalRuns(projectRoot: string, feature: string): RunFacts[] {
  const { loadAuthoritativeEvents } = require('./goal-runner-phase') as typeof import('./goal-runner-phase');
  const root = featureFilePath(projectRoot, feature, 'goal-runs');
  return dirs(root).flatMap(id => {
    const dir = path.join(root, id);
    const manifest = readJson(path.join(dir, 'manifest.json'));
    if (!manifest) return [];
    let events: GoalRunEvent[] = [];
    try { events = loadAuthoritativeEvents(path.join(dir, 'events.jsonl')); } catch { /* An unreadable log shows as no events. */ }
    return [{ id, dir, manifest, events }];
  });
}

/** Units of one requirement: the root plus every CU directory that holds a change-unit.yaml. */
function units(projectRoot: string, root: string): Array<{ feature: string; label: string }> {
  const base = featureDir(projectRoot, root);
  return [{ feature: root, label: '整体需求' }, ...dirs(base)
    .filter(name => fs.existsSync(path.join(base, name, 'change-unit.yaml')))
    .map(name => ({ feature: deriveChangeUnitFeatureId(root, name), label: `CU ${name}` }))];
}

function caseLines(step: string, checks: CheckResult[]): string[] {
  return checks.flatMap(check => {
    const structured = check.structured as Row | undefined;
    if (step === 'testing' && check.id === 'request_device_native') {
      const tc = (structured?.request_device_case as Row | undefined)?.tc_id;
      return [`用例 ${cell(tc ?? check.id)}：${check.status}${check.details ? ` — ${cell(check.details).slice(0, 160)}` : ''}`];
    }
    if (step === 'testing' && check.id === 'request_device_acceptance') {
      return [`验收 ${cell(String(structured?.acceptance_id ?? check.id))}：${check.status === 'WARN' ? '本次未测' : check.status}`];
    }
    if (step === 'ut' && check.id === 'request_ut_native') {
      const sources = Array.isArray(structured?.request_ut_sources) ? structured!.request_ut_sources as Array<{ file?: string; cases?: string[] }> : [];
      if (!sources.length) return [`UT：${check.status}，${cell(check.details)}（类级统计，逐名未核实）`];
      return sources.flatMap(source => Array.isArray(source.cases) && source.cases.length
        ? source.cases.map(name => `UT ${cell(source.file)} › ${cell(name)}：${check.status}`)
        : [`UT ${cell(source.file)}：${check.status}（类级统计，逐名未核实）`]);
    }
    return [];
  });
}

interface Execution { step: string; name: string; link: string; mode: string; executed: string; result: string; identity: string; cases: string[] }

function readExecution(projectRoot: string, home: string, step: string, dir: string, runs: RunFacts[]): Execution {
  const name = path.basename(dir);
  const link = path.relative(path.dirname(home), dir).replace(/\\/g, '/') + '/';
  const run = runs.find(item => name.startsWith(`${item.id}-`));
  const mode = name.startsWith('adhoc-') ? '即席' : run ? `Goal ${run.id}` : '具名';
  const started = run?.events.find(event => event.type === 'harness_start' && event.invoke_id === name.slice(run.id.length + 1)) as Row | undefined;
  const compile = readJson(path.join(dir, 'compile-report.json'));
  const script = readJson(path.join(dir, 'script-report.json'));
  const checks = ((compile ?? script)?.checks as CheckResult[] | undefined) ?? [];
  const artifact = (compile?.execution_artifact as Row | undefined)?.sha256;
  const identity = [started?.candidate_sha256 ? `候选 ${String(started.candidate_sha256).slice(0, 12)}` : '',
    artifact ? `包 ${String(artifact).slice(0, 12)}` : ''].filter(Boolean).join('；') || '未定位';
  let executed = '未知', result = '见原件';
  if (compile) {
    const execution = compile.execution as Row | undefined;
    executed = execution?.executed === true ? '是' : '否';
    result = execution?.executed === true ? (execution.exitCode === 0 && !checks.some(check => check.status === 'FAIL') ? '构建成功' : '构建失败') : '未执行';
  } else if (script) {
    const run = checks.find(check => check.id === 'request_test_execution');
    executed = run ? '是' : checks.some(check => check.id === 'request_test_not_executed') ? '否' : '未知';
    result = run ? `${run.status}（${cell(run.details)}）` : String((script.summary as Row | undefined)?.verdict ?? '见原件');
  } else if (fs.existsSync(path.join(dir, 'review.md'))) {
    executed = '是'; result = '见检视报告';
  } else if (fs.existsSync(path.join(dir, 'hylyre', 'test-report.md'))) {
    executed = '是'; result = '见即席报告（仅诊断，未独立核验）';
  }
  return { step, name, link, mode, executed, result, identity, cases: caseLines(step, checks) };
}

function conclusionLines(projectRoot: string, home: string, feature: string): string[] {
  let completion: import('./work-unit-completion').WorkUnitCompletion | undefined;
  const { readWorkUnitCompletion, HELD } = require('./work-unit-completion') as typeof import('./work-unit-completion');
  try {
    completion = readWorkUnitCompletion(projectRoot, feature);
  } catch (error) { return [`- 独立结论暂不可读：${cell((error as Error).message)}`]; }
  if (!completion) return ['- 尚无独立核验结论（未经独立核验）。'];
  const results = completion.workUnitResults;
  const count = (status: string) => results.filter(item => item.status === status).length;
  const runDir = featureFilePath(projectRoot, feature, `goal-runs/${completion.runId}`);
  const relative = (ref: string) => {
    const file = ref.split('#')[0];
    const target = fs.existsSync(path.resolve(runDir, file)) ? path.resolve(runDir, file) : path.resolve(projectRoot, file);
    return fs.existsSync(target) ? `[${cell(path.basename(file))}](${path.relative(path.dirname(home), target).replace(/\\/g, '/')})` : cell(ref);
  };
  const quality = completion.qualityDefects ?? [];
  return [
    `- run ${completion.runId}${completion.candidateSha256 ? `；候选 ${completion.candidateSha256.slice(0, 12)}` : ''}：满足 ${count('satisfied')}、反例 ${count('counterexample')}、缺证 ${count('missing_evidence')}；核验完整：${completion.verificationComplete ? '是' : '否'}；可完成：${completion.completionEligible ? '是' : '否'}`,
    ...(results.length ? ['', '| 承诺 | 结论 | 实际 | 原件 |', '|---|---|---|---|', ...results.map(item =>
      `| ${cell(item.expectation.source_ref)}：${cell(item.expectation.action)} → ${cell(item.expectation.expected_result)} | ${item.status} | ${cell(item.actual).slice(0, 200)} | ${item.evidence.map(relative).join('<br>')} |`), ''] : []),
    `- 通读质量缺陷（未关闭）：${quality.length}，其中有具体反例 ${quality.filter(item => item.counterexample).length}；建议：${(completion.qualitySuggestions ?? []).length}`,
    ...quality.map(item => `  - ${cell(item.location)}：${cell(item.counterexample)}；关闭条件 ${cell(item.close_condition)}${item.held ? cell(HELD) : ''}`),
    ...(completion.reasons.length ? [`- 未完成原因：${completion.reasons.map(cell).join('；')}`] : []),
  ];
}

function arrangement(projectRoot: string, runs: RunFacts[]): string | undefined {
  const { latestInitialDesignAuthorReply } = require('./initial-design-delivery') as typeof import('./initial-design-delivery');
  const reply = latestInitialDesignAuthorReply(projectRoot, runs.map(run => ({ manifest: run.manifest as never, events: run.events })));
  if (!reply) return;
  const at = reply.details.indexOf('预计安排');
  const text = at < 0 ? '' : reply.details.slice(at).split(/\n\s*\n/)[0].trim();
  return `- 作者预计安排（${reply.event.invoke_id}，仅作解释）：${text ? `\n\n${text.split('\n').map(line => `> ${line}`).join('\n')}\n` : '本次交回未给出。'}`;
}

/** Every author-reported derived-design adjustment across this requirement's runs, each with its source return. */
function designAdjustments(runs: RunFacts[]): string[] {
  const { constructionDesignAdjustments } = require('./work-unit-construction') as typeof import('./work-unit-construction');
  const items = runs.flatMap(run => {
    try { return constructionDesignAdjustments(run.dir, run.events).map(item => ({ ...item, run: run.id })); } catch { return []; }
  });
  return items.length ? ['- 施工中的派生调整（作者交回所列；蓝图与人读稿仍是签发时的设计）：',
    ...items.map(item => `  - ${cell(item.design_ref)}：${cell(item.change)}${item.reason ? `（${cell(item.reason)}）` : ''} — run ${item.run} ${item.invoke_id}`)] : [];
}

/** Authorization gaps authors returned without naming a promise, each with its source return. */
function authorityNotes(runs: RunFacts[]): string[] {
  const { constructionAuthorityNotes } = require('./work-unit-construction') as typeof import('./work-unit-construction');
  const items = runs.flatMap(run => {
    try { return constructionAuthorityNotes(run.dir, run.events).map(item => ({ ...item, run: run.id })); } catch { return []; }
  });
  return items.length ? ['- 作者交回的授权说明（交原授权方处理）：',
    ...items.map(item => `  - ${cell(item.attempted)}；${cell(item.reason)} — run ${item.run} ${item.invoke_id}`)] : [];
}

export function renderRequirementHome(projectRoot: string, feature: string): string {
  const root = tryParseCuFeatureId(feature)?.blueprintId ?? feature;
  const home = requirementHomePath(projectRoot, root);
  const link = (file: string) => path.relative(path.dirname(home), file).replace(/\\/g, '/');
  const runs = goalRuns(projectRoot, root);
  const blueprint = path.join(featureDir(projectRoot, root), 'blueprint', 'component-blueprint.yaml');
  const review = path.join(path.dirname(blueprint), 'component-blueprint.review.md');
  const design = fs.existsSync(blueprint) ? [
    `- 蓝图：[component-blueprint.yaml](${link(blueprint)})`,
    ...(fs.existsSync(review) ? [`- 人读稿：[component-blueprint.review.md](${link(review)})`] : []),
    ...designAdjustments(runs),
    ...[arrangement(projectRoot, runs) ?? '- 作者预计安排：尚无交回。'],
  ] : ['- 本需求没有走设计。'];
  const runLines = runs.map(run => {
    const report = readJson(path.join(run.dir, 'goal-report.json'));
    const md = path.join(run.dir, 'goal-report.md');
    const failure = report?.independent_failure as Row | undefined;
    const original = typeof failure?.original === 'string' ? `（[原件](${link(path.join(run.dir, failure.original))}/)）` : '';
    return `| ${run.id} | ${cell(report?.status ?? '运行中或未出报告')} | ${cell(report?.halt_reason ?? report?.interruption ?? '')}${failure?.summary ? `；${cell(failure.summary)}${original}` : ''} | ${fs.existsSync(md) ? `[goal-report.md](${link(md)})` : fs.existsSync(path.join(run.dir, 'goal-report.json')) ? `[goal-report.json](${link(path.join(run.dir, 'goal-report.json'))})` : '—'} |`;
  });
  const sections = units(projectRoot, root).map(unit => {
    const unitRuns = unit.feature === root ? runs : goalRuns(projectRoot, unit.feature);
    const executions = STEPS.flatMap(step => {
      const base = featurePhaseReportsDir(projectRoot, unit.feature, step);
      return dirs(base).map(name => readExecution(projectRoot, home, step, path.join(base, name), unitRuns));
    });
    return [`### ${unit.label}`, '',
      ...(executions.length ? ['| 步骤 | 执行 | 方式 | 是否实跑 | 结果 | 受测身份 |', '|---|---|---|---|---|---|',
        ...executions.map(item => `| ${item.step} | [${cell(item.name)}](${item.link}) | ${item.mode} | ${item.executed} | ${cell(item.result)} | ${item.identity} |`), '',
        ...executions.filter(item => item.cases.length).flatMap(item => [`- ${item.step} ${item.name}`, ...item.cases.map(line => `  - ${line}`)])]
        : ['- 尚无实际执行原件。']),
      '', '#### 独立结论', '', ...conclusionLines(projectRoot, home, unit.feature), ...authorityNotes(unitRuns), ''].join('\n');
  });
  return [`# ${root}`, '',
    '> 本页由 Maison 在结果落盘后按现有原件重建，只作导航；是否完成以链接的原件和独立结论为准。手改会被下次重建覆盖。', '',
    '## 设计', '', ...design, '',
    '## 运行', '', ...(runLines.length ? ['| run | 状态 | 停止原因 | 报告 |', '|---|---|---|---|', ...runLines] : ['- 尚无 Goal 运行。']), '',
    '## 实际执行与独立结论', '', ...sections].join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}

/** Rebuild after a result lands. A failed projection never stops the caller. */
export function refreshRequirementHome(projectRoot: string, feature: string | undefined): string | undefined {
  if (!feature || feature === '_adhoc' || feature.startsWith('_')) return;
  try {
    const root = tryParseCuFeatureId(feature)?.blueprintId ?? feature;
    if (!fs.existsSync(featureDir(projectRoot, root))) return;
    const home = requirementHomePath(projectRoot, root);
    // A projection, not candidate input or a signed original; a stray edit is simply rebuilt over.
    const temporary = `${home}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, renderRequirementHome(projectRoot, root), 'utf8');
    fs.renameSync(temporary, home);
    return home;
  } catch { return undefined; }
}
