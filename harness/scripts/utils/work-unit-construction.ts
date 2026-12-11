import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { STEPS_FILE_CONTRACT } from './adhoc-derive-helpers';
import { stableStringify } from './evidence-bytes';
import { readInvokeFinalText } from './agent-invoke';
import { nativeCompileDiagnosticRefs } from './goal-failure-classifier';
import { isBlockingCheck } from './check-disposition';
import type { CheckResult } from './types';
import { acceptedSessionReport, handbackInvocationCompleted, readExecutionRequestOriginal, verifiedReadonlyReturn } from './session-execution-handoff';
import type { GoalRunEvent } from './goal-runner-phase';
import { accountOffered, authorChanges, captureWorkUnitCandidate, HELD, parseQualityReview, qualityKey, readReplyObject, readWorkUnitCompletion, readWorkUnitExpectations, selectedWorkUnitToolRows,
  type QualityDefect, type WorkUnitEvidenceResult, type WorkUnitExpectation } from './work-unit-completion';
import type { DesignRepairInvokeOutcome } from './design-repair-unattended';
import { workUnitSelectionProblems, workUnitToolCurrent, workUnitToolDir, type ToolSubject, type WorkUnitToolOperation, type WorkUnitToolObservation } from './work-unit-tools';
import { expectationCorrectionInstruction } from './independent-request-observations';
import type { ExpectationCorrection } from './independent-request-observations';
import type { CaseResultV1 } from './hylyre-result-protocol';

export const CONSTRUCTION_AUTHOR = 'work-unit-author';
export const CONSTRUCTION_VERIFIER = 'work-unit-verifier';
type Label = typeof CONSTRUCTION_AUTHOR | typeof CONSTRUCTION_VERIFIER;
interface AuthorInput {
  candidate_sha256: string;
  feedback: WorkUnitEvidenceResult[];
  expectations?: WorkUnitExpectation[];
  expectation_numbers?: number[];
  tool_feedback?: WorkUnitToolObservation[];
  quality_feedback?: QualityDefect[];
  authority_basis?: string;
  design_refs?: Readonly<Record<string, string>>;
  no_progress: number;
  decisions: string;
}
type Material = AuthorInput | { candidate_sha256: string; tools: WorkUnitToolObservation[];
  required_operations: Array<WorkUnitToolOperation['operation']>; expectations: WorkUnitExpectation[];
  expectation_numbers: number[]; selection?: true; author_unavailable?: AuthorUnavailable[];
  review_files?: Array<{ path: string; how: string }>; open_defects?: QualityDefect[] };
interface Dispute { defect: QualityDefect; reason: string; evidence: string[] }
interface AuthorUnavailable { expectation: number; attempted: string; reason: string }
interface ReviewScope { files: Array<{ path: string; how: string }>; open: QualityDefect[]; disputes?: Dispute[] }

interface ConstructionOptions {
  projectRoot: string;
  frameworkRoot: string;
  runDir: string;
  feature: string;
  runId: string;
  source: string;
  design: string;
  writeScope: string;
  allowAuthor: boolean;
  allowRepair: boolean;
  requestedTools: Array<WorkUnitToolOperation['operation']>;
  allowedTools?: readonly WorkUnitToolOperation['operation'][];
  /** The tests explicitly named by the user, when fixed. */
  testTargets?: string[];
  /** The user named the tests to run; the author's own tests are not added. */
  testTargetsFixed?: boolean;
  canTest?: (file: string) => boolean;
  /** A single-result delivery: the author revises derived design itself instead of returning it to the design owner. */
  ownsDerivedDesign?: boolean;
  /** Where the current profile documents executable device steps; rendered into the independent tool selection. */
  deviceStepGuide?: string;
  retryAfter?: string;
  authorityBasis?: string;
  /** A local design issue can reopen when its own addressed design point changes. */
  designRefs?: Readonly<Record<string, string>>;
  direct?: boolean;
  combination?: boolean;
  verifyOnly?: boolean;
  deadline?: string;
  signal?: AbortSignal;
  history(): GoalRunEvent[];
  yieldAtBoundary?(): boolean;
  emit(event: Record<string, unknown>): void;
  /** `session` resumes that provider session for a handback; absent starts a fresh one. */
  invoke(label: Label, prompt: string, material: Material, session?: string): Promise<DesignRepairInvokeOutcome>;
  runTool(operation: WorkUnitToolOperation, candidate: string, selector: string, candidateInputs: readonly string[]): Promise<WorkUnitToolObservation>;
}

export interface WorkUnitDesignFeedback {
  result: WorkUnitEvidenceResult;
  ref: string;
  attempted: string;
  reason: string;
}

type Outcome = { status: 'complete' | 'verified' | 'handoff' | 'transferred' | 'wait'; detail: string; noProgress?: boolean; design?: WorkUnitDesignFeedback[] };
type Row = Record<string, unknown>;
function object(value: unknown): Row | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : undefined;
}
/** A list field accepts one object or an array of them. */
function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(object).filter((item): item is Row => !!item) : object(value) ? [object(value)!] : [];
}
function text(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value.trim() : undefined; }
function strings(input: unknown): string[] { return Array.isArray(input) ? input.flatMap(value => text(value) ?? []) : []; }
function response(output?: string): Row | undefined { return readReplyObject(output).value; }
/** Where and why a non-empty return cannot be read as the requested JSON object. */
function unreadable(output?: string): string | undefined {
  const read = readReplyObject(output);
  return read.value ? undefined : read.problem;
}

function requiredToolProblems(output: string | undefined, tools: readonly WorkUnitToolObservation[]): string[] {
  const executed = new Set(tools.filter(tool => tool.executed && tool.evidence.length).map(tool => tool.invoke_id));
  return rows(response(output)?.results).flatMap(row => {
    if (row.status !== 'counterexample' && row.status !== 'satisfied') return [];
    const unknown = strings(row.required_tools).filter(id => !executed.has(id));
    return unknown.length ? [`预期 ${row.expectation} 的 required_tools 不是本次已执行的正式核验调用号：${unknown.join('、')}`] : [];
  });
}

const readbackProblem = (problem: string) => problem.replace(/"[^"\n]*"|'[^'\n]*'/gu, '‹内容›');

function repeatedReadback(calls: readonly { output?: string; at?: string }[], latest: string, mayRetry: (at?: string) => boolean): boolean {
  return calls.filter(call => {
    const problem = unreadable(call.output);
    return problem && !mayRetry(call.at) && readbackProblem(problem) === readbackProblem(latest);
  }).length >= 2;
}

/** Device cases as the independent wrote them; the runner renders the provider's plan and checks it before running. */
function deviceCases(value: unknown): WorkUnitToolOperation['device_plan'] {
  const cases = rows(value).map(row => ({ id: text(row.id) ?? '', name: text(row.name), precondition: text(row.precondition),
    steps: Array.isArray(row.steps) ? row.steps : [], expected: text(row.expected) ?? '', acceptance: strings(row.acceptance) }));
  return cases.length ? cases : undefined;
}

/** A reply carries one device plan: the testing entry's own, else the one returned beside the tool list. */
function selectedTools(reply: Row | undefined, mandatory: readonly WorkUnitToolOperation['operation'][],
  reusableSelections: ReadonlyMap<WorkUnitToolOperation['operation'], WorkUnitToolOperation>): WorkUnitToolOperation[] {
  const plan = deviceCases(reply?.device_plan);
  const tools: WorkUnitToolOperation[] = selectedWorkUnitToolRows(reply?.tools).map(input => ({ operation: input.operation,
    test_targets: strings(input.test_targets), test_plan: text(input.test_plan), cases: text(input.cases),
    device_plan: deviceCases(input.device_plan) ?? (input.operation === 'testing' ? plan : undefined),
  }));
  for (const operation of mandatory) if (!tools.some(tool => tool.operation === operation)) {
    tools.push(operation === 'testing' && plan ? { operation, device_plan: plan } : reusableSelections.get(operation) ?? { operation });
  }
  return tools.sort((a, b) => Number(b.operation === 'compile') - Number(a.operation === 'compile'));
}

function missedDeviceObservations(input: ConstructionOptions, candidate: string, history: readonly GoalRunEvent[],
  evidenceIndex: number, verdict: string | undefined, tools: readonly WorkUnitToolObservation[],
  selections: readonly ReturnType<typeof invocationRecords>[number][], missing: readonly WorkUnitEvidenceResult[]) {
  const before = history.slice(0, evidenceIndex);
  const testing = tools.filter(tool => tool.operation === 'testing');
  const claims = rows(response(verdict)?.results);
  const started = before.flatMap(event => {
    if (event.type !== 'harness_start' || event.candidate_sha256 !== candidate || event.work_unit_evidence_tool !== 'testing'
      || !('work_unit_subject' in event)) return [];
    const cases = (event.work_unit_subject as ToolSubject).selection?.device_plan;
    return cases?.length ? [{ id: event.invoke_id, cases }] : [];
  });
  const roundFor = (id: string | undefined) => selections.find(call => id?.startsWith(call.invokeId + '-tool-'));
  const returnedCases = testing.flatMap(tool => {
    if (started.some(item => item.id === tool.invoke_id)) return [];
    // A selected operation may return a real startup gap before producing a harness start.
    const reply = response(roundFor(tool.invoke_id)?.output);
    const cases = selectedTools(reply, [], new Map()).flatMap(operation => operation.operation === 'testing' ? operation.device_plan ?? [] : []);
    return cases.length ? [{ id: tool.invoke_id, cases }] : [];
  });
  const caseKey = (plan: NonNullable<WorkUnitToolOperation['device_plan']>[number]) =>
    stableStringify([plan.id, plan.expected, plan.acceptance]);
  return testing.flatMap(tool => {
    const ownPlan = started.find(item => item.id === tool.invoke_id)?.cases;
    const issued = before.find(event => event.type === 'harness_end' && event.invoke_id === tool.invoke_id
      && event.candidate_sha256 === candidate)?.work_unit_tool_result;
    if (!tool.executed || !ownPlan || !issued || stableStringify(issued) !== stableStringify(tool)
      || !workUnitToolCurrent(input.projectRoot, input.frameworkRoot, tool)) return [];
    const report = tool.evidence.find(file => path.basename(file.path) === 'script-report.json');
    if (!report || !claims.length) return [];
    try {
      const { checks } = JSON.parse(fs.readFileSync(path.resolve(input.projectRoot, report.path), 'utf8')) as { checks?: CheckResult[] };
      return (checks ?? []).flatMap(check => {
        if (check.id !== 'request_device_native' || check.status !== 'FAIL' || check.failure_kind) return [];
        const source = (check.structured as { request_device_case_source?: { original?: string } } | undefined)?.request_device_case_source?.original;
        if (!source || !tool.observations?.some(file => file.path === source)) return [];
        const result = JSON.parse(fs.readFileSync(path.resolve(input.projectRoot, source), 'utf8')) as CaseResultV1;
        const plan = ownPlan.find(item => item.id === result.id);
        if (!plan || result.execution !== 'aborted' || result.steps.length !== plan.steps.length) return [];
        const related = [...started, ...returnedCases].filter(item => item.cases.some(test => caseKey(test) === caseKey(plan)));
        // Multiple operations from one selection belong to the same round. Only this verifier's later selection consumes the repair.
        const rounds = new Set(related.flatMap(item => roundFor(item.id)?.invokeId ?? []));
        if (rounds.size > 1) return [];
        const failed = result.steps.find(step => step.outcome.status === 'failed' && step.device_session === true
          && result.steps.some(later => later.index > step.index && later.outcome.status === 'blocked'
            && later.outcome.cause.type === 'prior_step' && later.outcome.cause.step_index === step.index));
        if (!failed) return [];
        const relatives = tool.observations.filter(file => file.path.startsWith(path.posix.dirname(source) + '/')
          && failed.artifacts.some(artifact => artifact.sha256 === file.sha256)).map(file => file.path);
        if (!relatives.length) return [];
        const cited = claims.filter(row => strings(row.evidence).some(reference =>
          [source, ...relatives].includes(reference.split('#')[0].replace(/\\/g, '/'))));
        const observations = cited.filter(row => row.status === 'missing_evidence' && row.author_action === false
          && missing.some(item => item.expectation_number === row.expectation)
          && !cited.some(other => other.expectation === row.expectation && (other.status === 'counterexample' || other.author_action === true)));
        const triedSteps = related.flatMap(item => item.cases.filter(test => caseKey(test) === caseKey(plan)).map(test => stableStringify(test.steps)));
        return observations.length ? [{ plan, source, step: failed.index, numbers: observations.map(row => row.expectation), triedSteps }] : [];
      });
    } catch { return []; }
  });
}

function resultText(results: readonly WorkUnitEvidenceResult[], missing: readonly string[] = []): string {
  return [...missing, ...results.filter(result => result.status !== 'satisfied').map(result =>
    `${result.expectation.source_ref}；初态 ${result.expectation.initial_state}；${result.expectation.action} → ${result.expectation.expected_result}\n${result.actual}\n原件 ${result.evidence.join('、')}\n关闭条件 ${result.expectation.close_condition}`)].join('\n');
}

function feedbackOriginals(input: ConstructionOptions, entry: WorkUnitEvidenceResult): string[] {
  const originals = input.history();
  return [...new Set(entry.evidence.flatMap(reference => {
    const paths = originals.find(event => event.type === 'harness_end' && event.invoke_id === reference)?.work_unit_tool_result?.evidence;
    if (paths?.length) return paths.map(file => file.path);
    const raw = path.resolve(input.runDir, reference);
    return fs.existsSync(raw) ? [path.relative(input.projectRoot, raw).replace(/\\/g, '/')] : [reference];
  }))];
}

/** What a tool actually observed, without invocation ids or report paths: rerunning the same state compares equal. */
function toolDecisionFacts(root: string, tool: WorkUnitToolObservation) {
  const compile = tool.evidence.find(file => path.basename(file.path) === 'compile-report.json');
  const script = tool.evidence.find(file => path.basename(file.path) === 'script-report.json');
  let findings: string[] = [];
  try {
    if (compile) {
      const report = JSON.parse(fs.readFileSync(path.resolve(root, compile.path), 'utf8')) as { checks?: CheckResult[] };
      findings = (report.checks ?? []).filter(check => isBlockingCheck(check)).flatMap(check =>
        nativeCompileDiagnosticRefs(check, root) ?? [stableStringify([check.id, check.affected_files ?? []])]);
    } else if (script) {
      // Executed cases and failures; per-module requested/actual counts are the native check's first line.
      const report = JSON.parse(fs.readFileSync(path.resolve(root, script.path), 'utf8')) as { checks?: CheckResult[] };
      findings = (report.checks ?? []).flatMap(check => check.id === 'request_test_execution' ? [check.details]
        : /_native$/.test(check.id) ? [`${check.status} ${String(check.details).split('\n', 1)[0]}`]
          : isBlockingCheck(check) ? [stableStringify([check.id, check.failure_kind, check.status, check.details])] : []);
    }
  } catch { /* The original tool state remains a comparable fact. */ }
  return [tool.operation, tool.executed, tool.conclusive_failure, [...new Set(findings)].sort()];
}

function qualityText(defects: readonly QualityDefect[]): string[] {
  return defects.map((defect, index) => `通读缺陷 ${index}（${defect.consequence}）\n位置 ${defect.location}\n反例 ${defect.counterexample}\n原件 ${defect.evidence.join('、') || '无'}\n关闭条件 ${defect.close_condition}`
    + `${defect.reply ? `\n独立方回应你的不同意：${defect.reply}` : ''}${defect.held ? `\n${HELD.slice(1)}` : ''}`);
}

const disputedIndex = (review: ReviewScope, dispute: Dispute) => review.open.findIndex(open => qualityKey(open) === qualityKey(dispute.defect));

function reviewPrompt(review: ReviewScope): string {
  return [`代码通读：在本次交回 results 的同一调用里，读本候选相对原请求基线的改动${review.files.length ? `：\n${JSON.stringify(review.files)}` : '（本轮没有新的作者改动）'}`
    + `${review.open.length ? `\n并按原关闭条件逐条复核仍开放的通读缺陷（序号对应）：\n${JSON.stringify(review.open)}` : ''}`
    + `${review.disputes?.length ? `\n作者对以下开放缺陷有据不同意（不改、原因及可复核事实）。按原关闭条件和作者给的事实复核：不成立的序号写进 review.closed；仍成立但没有回应作者的新事实的，只把序号写进 review.open，它留在报告里、不再交回作者；有新事实的在 review.open 写 {"defect":序号,"facts":"回应作者的新事实"}，连同事实交回作者：\n${JSON.stringify(review.disputes.map(item => ({ defect: disputedIndex(review, item), reason: item.reason, evidence: item.evidence })))}` : ''}`,
  '只读候选改动及其直接依赖，并核用户原文和原图；读不到或基线不明的如实列入 unread。已有编号的差距只写 results。通读发现漏编的原始承诺且当前产品存在可核差距时写 review.defects，列具体操作与事实、原句或原图对象及来源引用、实际观察原件和可执行关闭条件。缺观察时写缺证据，轻微样式差异写 review.suggestions。',
  '其它没有编号、会造成确定性错误(correctness)、真实越权(authorization)、硬预算失守(budget)或已承诺的完成与自动恢复确定性失败(recovery)的问题也写 review.defects。分层、重复、硬编码等改进意见写 review.suggestions。',
  '开放缺陷逐条按序号交代：按原关闭条件复验已关闭的写进 review.closed，仍未关闭的写进 review.open，不要重抄进 review.defects；没交代的照旧开放。review.defects 只列本轮新发现的不同错误。',
  'results 同级附 "review":{"coverage":{"read":["项目相对路径"],"unread":[{"path":"项目相对路径","reason":"原因"}]},"defects":[{"location":"文件:行或具体行为","consequence":"correctness|authorization|budget|recovery","counterexample":"具体输入或状态→错误结果","evidence":["原件路径#位置"],"close_condition":"可执行的关闭条件"}],"suggestions":["建议"],"closed":[开放缺陷序号],"open":[开放缺陷序号]}。'].join('\n');
}

/** The runner renders the verifier's own review into the unit's review step; the page is display, not a gate. */
function writeReviewReport(input: ConstructionOptions, invokeId: string, candidate: string, output: string | undefined, scope: ReviewScope, original: string): void {
  const review = parseQualityReview(output);
  const dir = workUnitToolDir(input.projectRoot, input.feature, input.runId, 'review', invokeId);
  fs.mkdirSync(dir, { recursive: true });
  const lines = [`# 独立通读 ${input.feature}`, '', `- 候选 ${candidate}；独立调用 ${invokeId}；原件 [construction-output.txt](${path.relative(dir, original).split(path.sep).join('/')})`,
    `- 本轮应读改动 ${scope.files.length} 个；复核开放缺陷 ${scope.open.length} 条`];
  if (!review) lines.push('- 本次交回没有 review 块：通读覆盖与结论均缺，按未通读处理。');
  else lines.push(`- 已读 ${review.coverage.read.length}，未读 ${review.coverage.unread.length}${review.coverage.unread.length ? `：${review.coverage.unread.map(item => `${item.path}（${item.reason}）`).join('；')}` : ''}`,
    `- 新必修（有实际后果）${review.defects.length} 条，其中有具体反例 ${review.defects.filter(item => item.counterexample).length} 条；缺反例或关闭条件而降为建议 ${review.demoted} 条；建议 ${review.suggestions.length} 条；本轮关闭 ${review.closed.length} 条，仍开放 ${review.open.length} 条`,
    '', '## 必修', '', ...(review.defects.length ? qualityText(review.defects).map(item => `- ${item.replace(/\n/g, '；')}`) : ['- 无']),
    '', '## 建议（不触发返修）', '', ...(review.suggestions.length ? review.suggestions.map(item => `- ${item}`) : ['- 无']));
  fs.writeFileSync(path.join(dir, 'review.md'), lines.join('\n') + '\n', 'utf8');
}

function verifierPrompt(input: ConstructionOptions, candidate: string, expectations: readonly WorkUnitExpectation[], numbers: readonly number[],
  tools?: readonly WorkUnitToolObservation[], missing?: readonly WorkUnitEvidenceResult[], reusable?: readonly WorkUnitToolObservation[],
  review?: ReviewScope, skipped: readonly string[] = [], corrections: readonly ExpectationCorrection[] = [], blocked: readonly AuthorUnavailable[] = []): string {
  return [`独立只读核验 ${input.feature} 的当前候选 ${candidate}。从原始来源核对预期、初态、动作、真实结果及关闭条件。`,
    input.source, input.design, `现行独立预期（expectation 为原承诺编号）：\n${JSON.stringify(expectations.map((item, index) => ({ expectation: numbers[index], ...item })))}`,
    expectationCorrectionInstruction,
    ...(corrections.length ? [`已按来源订正的承诺：\n${JSON.stringify(corrections)}`] : []),
    '订正后按现行口径逐项核对 source_requirements。已有原件足够可就地重判，包括推翻原满足。反例若只违反最初独立方列出的 model_assumptions，可在该条结果的 failed_assumptions 列出受到反例的全部假设原样短语；若任一用户条件不符，则照实写事实与反例。只缺一个状态就针对该状态补证。选错用例由你修正，产品差距交作者。',
    '反例涉及已有用户条件时，在该结果的 source_requirements 列出原件显示未满足的条件原样短语。依原文改正旧错读且用同一原件判满足时，在该结果同一字段列出原件证明满足的全部用户条件，actual 说明原件如何区分新旧口径。普通满足无需填此字段。',
    '核对同名异物、不同标题和有来源的不同读法。用例操作用户实际会点的控件并观察效果；不能用点击父容器证明子控件有效。删掉必需的中间动作仍能通过的用例不能证明这个动作。',
    '用 UT 证明某项用户承诺时，断言须在用户来源所述的错误行为下失败。仅按作者读法写的断言遇到该错误仍绿时，改用其余原件判定，仍无法判定就报本项缺证。你能自行补证时只补本项。源码已经证实反例时交原作者。只有作者补强断言才能取证时，在 review.defects 的关闭条件写清哪种错误行为应使断言失败。',
    '用原生图像输入或读图工具打开用户原参考图与当前候选同一状态的真机图。对用户点名参考图的每一屏，按预期与关闭条件核对重要控件的宽窄和相对位置、贴底还是紧跟内容、哪些元素同处一个容器、每行有哪些元素，以及该有图的位置是否有图。布局不符或图位空缺记反例。',
    '独立查候选代码的资源引用和工程资源目录。工程已有同用途图片应复用，另加重复文件记反例。确认无同用途图片时允许使用不同图片。无法核实取用情况时记对应项缺证。没到目标状态、没看到对应图片或环境、设备、包不对时，也对受影响的项记缺证。',
    '仅来自图中的颜色（含主色）、文字和状态、形状细节（含圆角）、字重及不影响布局的轻微间距差异写 review.suggestions。用户原话明确要求的行为或文字按承诺判定。用户明确要求像素级时核对像素级差距。',
    ...(blocked.length ? [`作者实际尝试后报告以下部分不能继续：\n${JSON.stringify(blocked)}。按原承诺编号分别交代仍需作者处理的事实和可由外部补齐的缺口。不能按同一个编号把两者一起停派。有需作者处理的产品差距或授权内可补证事项写 author_action=true；只余外部缺口时写 author_action=false，并写清谁能补及续点。优先复用现有原件。`] : []),
    ...(missing?.length ? [`本次只补仍缺必需实证的承诺及相关原件。原序号保持一致：\n${JSON.stringify(missing.map(item => ({
      expectation: item.expectation_number, missing: item.actual,
    })))}`] : []),
    ...(reusable?.length ? [`以下真实操作仍适用于当前候选，可以直接检查原件。只为缺失观测选择新的实际操作：\n${JSON.stringify(reusable)}`] : []),
    tools ? `本候选的真实工具原件：\n${JSON.stringify(tools)}\n读取工具实际原件，可执行的业务失败与缺设备、能力或框架错误分别说明。${tools.some(tool => tool.operation === 'testing')
      ? 'testing 工具原件包括用例跑完时的真机控件树、文字清单、截图和已登记的原生步骤附件。同一状态的条件与结果从同一用例同一步或连续可追溯的观察核对。相关步骤未执行、目标被遮挡或未定位时，记该项观察缺失并定向补证。引用截图可用项目相对路径，或用 路径#TC-1 指明所属用例；引用文本时可写原样文字或行号，如 路径#L3-L5。用例自身通过不足以证明该承诺。' : ''}`
      : [`选独立取证操作。要求的通道 ${input.requestedTools.join('、')}。输出 {"tools":[{"operation":"compile"},{"operation":"ut","test_targets":["项目相对路径"]},{"operation":"testing","device_plan":[{"id":"TC-1","name":"用例名","precondition":"前置条件","steps":[{"一步":"一个对象"}],"expected":"可判定的预期","acceptance":["对应承诺或验收编号，仅作导航"]}]}]}。设备用例写在 testing 的 device_plan 里，每步一个对象，按当前 profile 的步骤写法。用例应停在待核状态取证；中间结果写成该步骤的原生断言。也可用 test_plan 指定现有用例文件路径；无蓝图时用 cases 指定原用例。可独立确定的事实可以直接交 results。`,
        ...(input.requestedTools.includes('ut') ? ['UT 的 test_targets 选择原授权范围内包含可执行用例的具体文件。注册入口只供定位，单列不能执行。用户已限定目标时保留该范围。'] : []),
        ...(input.deviceStepGuide && input.requestedTools.includes('testing') ? [input.deviceStepGuide] : [])].join('\n\n'),
    ...(skipped.length ? [`以下所选操作不能执行，本次未运行：\n${skipped.join('\n')}\n依赖它们的承诺如实写 missing_evidence。`] : []),
    '最终返回 JSON {"results":[{"expectation":0,"status":"satisfied|counterexample|missing_evidence","actual":"复现动作、实际/预期或具体缺口","evidence":["项目相对路径#/JSON/观察位置","确定性源码原件路径#L12-L16"],"required_tools":[],"author_action":false}]}。当前源码直接证明违反用户承诺时写 counterexample，并说明哪条有来源的条件无法成立。用户只要求结果时，核对结果是否成立。evidence 引用当前源码的行号或原文，required_tools 留空。依赖实跑时，required_tools 只填上方已执行正式核验的 invoke_id，evidence 指向其可定位的真实观察。原文和原图是判据来源，原生读取命令标签不是正式核验调用号。缺少实际观察时写 missing_evidence。观察覆盖预期和关闭条件的每一部分才写 satisfied。缺证确需作者补齐时写 author_action=true。',
    ...(review ? [reviewPrompt(review)] : []),
  ].join('\n\n');
}

function publishEvidence(input: ConstructionOptions, candidate: string, call: { invokeId: string; dir: string; output?: string }): string {
  const output = path.join(call.dir, 'construction-output.txt');
  fs.writeFileSync(output, call.output ?? '', 'utf8');
  input.emit({ type: 'work_unit_evidence', phase: CONSTRUCTION_VERIFIER, candidate_sha256: candidate, invoke_id: call.invokeId,
    original: { path: path.relative(input.runDir, output).replace(/\\/g, '/'), sha256: createHash('sha256').update(call.output ?? '').digest('hex') } });
  return output;
}

function invocationRecords(input: ConstructionOptions, label: Label) {
  const events = input.history();
  return events.flatMap((event, index) => {
    if (event.type !== 'agent_invoke_start' || event.phase !== label || !event.invoke_id) return [];
    const original = readExecutionRequestOriginal(input.runDir, event.invoke_id, events);
    const end = events.slice(index + 1).find(row => row.type === 'agent_invoke_end' && row.invoke_id === event.invoke_id);
    if (!original || !end || !handbackInvocationCompleted(input.runDir, original, end, events)) return [];
    if (label === CONSTRUCTION_VERIFIER && !verifiedReadonlyReturn(input.runDir, original, end, events)) return [];
    const dir = path.join(input.runDir, path.dirname(original.reference.path));
    const archived = path.join(dir, 'design-result.json');
    const output = acceptedSessionReport(input.runDir, original, events)?.report.details ?? (fs.existsSync(archived)
      ? (JSON.parse(fs.readFileSync(archived, 'utf8')) as { outcome?: DesignRepairInvokeOutcome }).outcome?.output : undefined)
      ?? readInvokeFinalText('', path.join(dir, 'agent-output.log'), original.request.context.adapter) ?? undefined;
    return [{ invokeId: event.invoke_id, dir, at: end.ts, index, session: end.provider_session_id,
      material: original.request.context.workInput?.material.segments.at(-1) as Material | undefined, output }];
  });
}

/**
 * Derived-design adjustments a single-result author reported in its returns, in round order with the return each came
 * from. The signed design and its review draft stay as issued; readers list these beside them (plan 0dad87e7 §4.1).
 */
export function constructionDesignAdjustments(runDir: string, events: GoalRunEvent[]): Array<{ invoke_id: string; design_ref: string; change: string; reason: string }> {
  return invocationRecords({ runDir, history: () => events } as ConstructionOptions, CONSTRUCTION_AUTHOR).flatMap(call =>
    rows(response(call.output)?.local_design).flatMap(item => {
      const ref = text(item.design_ref), change = text(item.change);
      return ref && change ? [{ invoke_id: call.invokeId, design_ref: ref, change, reason: text(item.reason) ?? '' }] : [];
    }));
}

/** Authorization gaps an author returned without naming a promise; they never block completion and stay visible. */
export function constructionAuthorityNotes(runDir: string, events: GoalRunEvent[]): Array<{ invoke_id: string; attempted: string; reason: string }> {
  return invocationRecords({ runDir, history: () => events } as ConstructionOptions, CONSTRUCTION_AUTHOR).flatMap(call =>
    rows(response(call.output)?.cannot_continue).flatMap(item => {
      const attempted = text(item.attempted), reason = text(item.reason);
      return typeof item.expectation !== 'number' && item.defect === undefined && attempted && reason ? [{ invoke_id: call.invokeId, attempted, reason }] : [];
    }));
}

/** Both transports recover from the same returned native request originals. */
export async function runWorkUnitConstruction(input: ConstructionOptions): Promise<Outcome> {
  const pause = (detail: string, noProgress?: boolean): Outcome => ({ status: 'wait', detail, noProgress });
  const stopped = () => input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now();
  const capture = (plannedInputs?: readonly string[]) => captureWorkUnitCandidate(input.projectRoot, input.feature, input.runId, plannedInputs);
  const mayRetry = (at?: string) => !!input.retryAfter && (!at || Date.parse(at) < Date.parse(input.retryAfter));
  if (stopped()) return pause('原请求已取消或明示时限已到；保留当前候选及未完成事项。');
  if (!input.history().some(event => event.type === 'work_unit_start')) input.emit({ type: 'work_unit_start', phase: CONSTRUCTION_AUTHOR,
    ...(input.direct ? { completion_target: 'direct', required_operations: input.requestedTools } : {}) });
  for (;;) {
    if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
    if (stopped()) return pause('原请求已取消或明示时限已到；保留当前候选及未完成事项。');
    let candidate = capture();
    const criteria = readWorkUnitExpectations(input.projectRoot, input.feature, input.runId);
    const { expectations, numbers, missing } = criteria;
    const authors = invocationRecords(input, CONSTRUCTION_AUTHOR).filter(call => call.material && 'feedback' in call.material);
    const lastAuthor = authors.at(-1);
    const prior = lastAuthor?.material as AuthorInput | undefined;
    const history = input.history();
    // An author return that cannot be read goes back once to the same session with where and why; two such returns wait.
    const verifierStart = history.map(event => event.type === 'agent_invoke_start' && event.phase === CONSTRUCTION_VERIFIER).lastIndexOf(true);
    const authorProblem = lastAuthor && lastAuthor.index > verifierStart ? unreadable(lastAuthor.output) : undefined;
    if (authorProblem && lastAuthor && input.allowAuthor) {
      if (repeatedReadback(authors.filter(call => call.index > verifierStart), authorProblem, mayRetry)) {
        return pause(`作者交回退回一次后仍不能读回：${authorProblem}`);
      }
      const result = await input.invoke(CONSTRUCTION_AUTHOR, `上次交回不能读回（JSON 正文）：${authorProblem}。原提交 ${path.join(lastAuthor.dir, 'agent-output.log')}。施工成果已保留，请在本会话按最初的说明重交完整的最终 JSON。`,
        lastAuthor.material!, lastAuthor.session);
      if (result.handoff) return { status: 'handoff', detail: '已保存本工作单元的原生作者请求和独立反馈。' };
      if (!result.ok) return pause(result.detail);
      continue;
    }
    const current = readWorkUnitCompletion(input.projectRoot, input.feature, input.runId);
    const feedback = current?.workUnitResults ?? [];
    if (input.verifyOnly && current?.verificationComplete) return { status: 'verified', detail: resultText(feedback, missing) || '原请求指定的核验已取得当前实证。' };
    if (!input.verifyOnly && (current?.completionEligible || input.combination && expectations.length && expectations.every(expectation => feedback.some(result =>
      result.status === 'satisfied' && stableStringify(result.expectation) === stableStringify(expectation))))) {
      return { status: 'complete', detail: '当前候选已按独立预期核验。' };
    }
    const judgments = new Map(criteria.judgments.map(judgment => [judgment.id, judgment]));
    const allCalls = () => invocationRecords(input, CONSTRUCTION_VERIFIER).filter(call => call.material && 'tools' in call.material
      && (call.material.candidate_sha256 === candidate || call.material.selection && history.some(event => event.type === 'harness_start'
        && event.candidate_sha256 === candidate && event.invoke_id?.startsWith(`${call.invokeId}-tool-`))));
    const matchedVerifier = (call: ReturnType<typeof invocationRecords>[number]) => {
      if (!call.material || !('tools' in call.material)) return false;
      const issued = judgments.get(call.invokeId)?.expectations ?? call.material.expectations;
      const issuedNumbers = call.material.expectation_numbers ?? numbers;
      return issued.length === issuedNumbers.length && issuedNumbers.every((number, index) => {
        const at = numbers.indexOf(number);
        return at >= 0 && stableStringify(issued[index]) === stableStringify(expectations[at]);
      });
    };
    const missingResults = feedback.filter(result => result.status === 'missing_evidence' && !result.author_action);
    const calls = () => allCalls().filter(matchedVerifier);
    const defects = current?.qualityDefects ?? [];
    // A held dispute stays open and reported but is not sent back; only the verifier's new facts send it again.
    const sendable = defects.filter(defect => !defect.held);
    // The author's reasoned disagreement with an open defect goes to the next independent check, not back to the author.
    const disputes: Dispute[] = lastAuthor ? rows(response(lastAuthor.output)?.cannot_continue).flatMap(item => {
      const defect = typeof item.defect === 'number' ? (lastAuthor.material as AuthorInput).quality_feedback?.[item.defect] : undefined;
      const reason = text(item.reason);
      return defect && reason ? [{ defect, reason, evidence: strings(item.evidence) }] : [];
    }) : [];
    const pendingDisputes = disputes.length > 0 && !history.slice(lastAuthor!.index).some(event => event.type === 'work_unit_evidence');
    const blocked: AuthorUnavailable[] = lastAuthor && prior?.authority_basis === input.authorityBasis ? rows(response(lastAuthor.output)?.cannot_continue).flatMap(item => {
      const attempted = text(item.attempted), reason = text(item.reason);
      if (item.responsibility === 'local_design' || typeof item.expectation !== 'number' || !attempted || !reason) return [];
      const then = prior?.feedback.find(result => result.expectation_number === item.expectation);
      const now = feedback.find(result => result.expectation_number === item.expectation && result.status !== 'satisfied');
      return then && now && stableStringify(then.expectation) === stableStringify(now.expectation)
        ? [{ expectation: item.expectation, attempted, reason }] : [];
    }) : [];
    const unresolvedAuthorNotes = blocked.filter(note => !criteria.judgments.some(judgment => judgment.material.candidate_sha256 === candidate
      && judgment.material.author_unavailable?.some(item => stableStringify(item) === stableStringify(note))));
    // Direct edits, single tool reruns and parent combinations are not read through by default.
    const review: ReviewScope | undefined = input.direct || input.verifyOnly || input.combination ? undefined
      : { files: authorChanges(input.projectRoot, history, history.map(event => event.type === 'work_unit_evidence').lastIndexOf(true) + 1), open: defects,
        ...(pendingDisputes ? { disputes } : {}) };
    const matched = calls();
    const currentCandidateCalls = allCalls();
    const published = history.filter(event => event.type === 'work_unit_evidence' && event.candidate_sha256 === candidate && currentCandidateCalls.some(call =>
      call.invokeId === event.invoke_id && call.material && 'tools' in call.material
      && !judgments.get(call.invokeId)?.awaitingFinal)).at(-1);
    const lastJudgment = currentCandidateCalls.find(call => call.invokeId === published?.invoke_id);
    const evidenceIndex = published ? history.indexOf(published) : -1;
    const oldTools = lastJudgment?.material && 'tools' in lastJudgment.material ? lastJudgment.material.tools : [];
    const correctedMissing = missingResults.filter(item => {
      const corrected = criteria.correctedAt.get(item.expectation_number!);
      return corrected !== undefined && criteria.judgments.some(judgment => judgment.index === corrected && judgment.material.candidate_sha256 === candidate)
        && criteria.judgments.filter(judgment => judgment.index >= corrected && !judgment.awaitingFinal
          && judgment.material.candidate_sha256 === candidate).length < 2;
    });
    const canReturnToAuthor = input.allowAuthor && input.allowRepair && (sendable.length > 0
      || feedback.some(item => item.author_action === true || item.status === 'counterexample' && item.author_action !== false));
    const deviceGaps = lastJudgment?.session && input.allowedTools?.includes('testing') !== false && !mayRetry(lastJudgment.at)
      && !correctedMissing.length && !canReturnToAuthor
      ? missedDeviceObservations(input, candidate, history, evidenceIndex, lastJudgment.output, oldTools,
        currentCandidateCalls.filter(call => call.index < evidenceIndex && call.session === lastJudgment.session
          && call.material && 'tools' in call.material && call.material.selection), missingResults) : [];
    const reselect = missingResults.length > 0 && !!lastJudgment && (deviceGaps.length > 0 || mayRetry(lastJudgment.at) || correctedMissing.length > 0
      || matched.some(call => call.index > evidenceIndex && call.material && 'tools' in call.material && !call.material.tools.length));
    const recheck = reselect || (pendingDisputes || unresolvedAuthorNotes.length > 0) && !!lastJudgment;
    const evidenceCalls = new Set(matched.filter(call =>
      call.material && 'tools' in call.material
      && call.material.tools.every(tool => tool.executed
        ? !tool.binding || workUnitToolCurrent(input.projectRoot, input.frameworkRoot, tool) : !mayRetry(call.at)))
      .map(call => call.invokeId));
    const saved = !recheck && !pendingDisputes && !unresolvedAuthorNotes.length && !!published?.invoke_id && evidenceCalls.has(published.invoke_id);
    // Default UT targets are the tests this unit's author actually wrote; the user's named targets alone when fixed.
    const testTargets = [...new Set(input.testTargetsFixed ? input.testTargets ?? [] : [
      ...authorChanges(input.projectRoot, history).map(write => write.path),
      ...strings(response(lastAuthor?.output)?.test_targets),
    ].filter(file => input.canTest?.(file) && fs.existsSync(path.resolve(input.projectRoot, file))))];
    let toolFeedback: WorkUnitToolObservation[] = [];
    if (input.direct && (prior || !input.allowAuthor)) {
      const selectedInputs = input.requestedTools.includes('ut') ? testTargets : [];
      candidate = capture(selectedInputs);
      for (const operation of input.requestedTools) {
        if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        if (stopped()) return pause('原请求已取消或明示时限已到；保留实际检查结果。');
        const observation = await input.runTool({ operation, ...(operation === 'ut' ? { test_targets: testTargets } : {}) },
          candidate, `${lastAuthor?.invokeId ?? 'direct'}-${operation}`, selectedInputs);
        if (observation.pending) return pause(observation.detail);
        toolFeedback.push(observation);
      }
      if (capture() !== candidate) continue;
      const completion = readWorkUnitCompletion(input.projectRoot, input.feature, input.runId);
      const detail = toolFeedback.filter(item => !item.successful).map(item => item.detail).join('；') || completion?.reasons.join('；') || '直接修改仍缺实际检查';
      if (input.verifyOnly && completion?.verificationComplete) return { status: 'verified',
        detail: completion.completionEligible ? '指定的直接核验已通过。' : detail };
      if (!input.verifyOnly && completion?.completionEligible) return { status: 'complete', detail: '当前直接修改已通过适用实际检查。' };
      toolFeedback = toolFeedback.filter(tool => tool.conclusive_failure || tool.operation === 'ut' && !testTargets.length);
      if (!input.allowRepair || !toolFeedback.length) return pause(detail);
    }
    if (!input.direct && !saved && (prior || !input.allowAuthor)) {
      if (!expectations.length) return pause(missing.join('；') || '原请求尚无独立可观察预期。');
      // A fresh observation can settle this missing promise without reopening other verdicts that cited the same case.
      const focusNumbers = deviceGaps.length ? numbers.filter(number => deviceGaps.some(gap => gap.numbers.includes(number))) : numbers;
      const focusExpectations = focusNumbers.map(number => expectations[numbers.indexOf(number)]);
      const issuedReview = deviceGaps.length ? undefined : review;
      const material = { candidate_sha256: candidate, required_operations: input.requestedTools,
        expectations: focusExpectations, expectation_numbers: focusNumbers,
        ...(unresolvedAuthorNotes.length ? { author_unavailable: unresolvedAuthorNotes } : {}),
        ...(issuedReview ? { review_files: issuedReview.files, open_defects: issuedReview.open,
          ...(issuedReview.disputes?.length ? { disputed: issuedReview.disputes.map(item => disputedIndex(issuedReview, item)).filter(index => index >= 0) } : {}) } : {}) };
      const picks = () => calls().filter(call => call.material && 'tools' in call.material && (call.material.selection || !call.material.tools.length)
        && (!recheck || call.index > evidenceIndex));
      type VerifierCall = ReturnType<typeof calls>[number];
      // A return that cannot be read back goes once to the same independent session with where and why; two such returns wait.
      const verifierReturn = async (prompt: string, sent: Material, returned: () => VerifierCall[], saved: string, name: string,
        session = criteria.verifierSession, checkRequiredTools = false): Promise<VerifierCall | Outcome> => {
        for (;;) {
          const known = returned();
          const last = known.at(-1);
          const problem = last && unreadable(last.output);
          const wrongTools = checkRequiredTools && 'tools' in sent ? known
            .filter(call => call.material?.candidate_sha256 === sent.candidate_sha256)
            .map(call => ({ call, problems: requiredToolProblems(call.output, sent.tools) }))
            .find(item => item.problems.length) : undefined;
          const repairTools = wrongTools && wrongTools.call === last;
          if (last && !problem && !repairTools) {
            // The corrected return may cover only the affected claims. Keep the other claims from its original.
            if (wrongTools && capture() === sent.candidate_sha256 && !input.history().some(event =>
              event.type === 'work_unit_evidence' && event.invoke_id === wrongTools.call.invokeId)) {
              publishEvidence(input, sent.candidate_sha256, wrongTools.call);
            }
            return last;
          }
          if (problem && repeatedReadback(known, problem, mayRetry)) {
            return wrongTools?.call ?? pause(`${name}交回退回一次后仍不能读回：${problem}`);
          }
          const feedback = problem ? `上次交回不能读回（JSON 正文）：${problem}。请在本会话按同一说明重交完整 JSON。`
            : repairTools ? `上次交回的核验调用号不能读回：${wrongTools.problems.join('；')}。请在本会话按实际证据重交。源码可直接证明的条目保留准确定位，required_tools 留空；确实依赖未执行操作的条目写 missing_evidence。保留其他结果。`
              : '';
          const result = await input.invoke(CONSTRUCTION_VERIFIER, feedback && last
            ? `${prompt}\n\n${feedback}原提交 ${path.join(last.dir, 'agent-output.log')}。` : prompt,
          sent, feedback && last ? last.session : session);
          if (result.handoff) return { status: 'handoff', detail: saved };
          if (!result.ok) return wrongTools?.call ?? pause(result.detail);
          if (returned().length <= known.length) return wrongTools?.call ?? pause(`${name}没有可信的交回原件。`);
        }
      };
      const reusable = oldTools.filter(tool => (tool.successful || tool.conclusive_failure)
        && workUnitToolCurrent(input.projectRoot, input.frameworkRoot, tool));
      const reusableSelections = new Map<WorkUnitToolOperation['operation'], WorkUnitToolOperation>();
      for (const tool of reusable) {
        const recorded = history.find(event => event.type === 'harness_start' && event.invoke_id === tool.invoke_id);
        const selection = recorded && 'work_unit_subject' in recorded ? object(object(recorded.work_unit_subject)?.selection) : undefined;
        if (selection?.operation === tool.operation) reusableSelections.set(tool.operation, selection as unknown as WorkUnitToolOperation);
      }
      const correctionFocus = deviceGaps.length ? missingResults.filter(item =>
        deviceGaps.some(gap => gap.numbers.includes(item.expectation_number))) : correctedMissing.length ? correctedMissing : missingResults;
      const pickPrompt = verifierPrompt(input, candidate, focusExpectations, focusNumbers, undefined, reselect ? correctionFocus : undefined,
        reusable, issuedReview, [], criteria.corrections, unresolvedAuthorNotes) + (deviceGaps.length
          ? `\n\n以下是你先前实际执行后未到观察点的用例。只补自己能在原授权内修正的操作，仍核对同一用例的业务关闭条件。复用其它观察，不改产品。遇到外部阻碍、授权不足或没有新的可执行操作时，返回空 tools 保留缺证。\n` +
            JSON.stringify(deviceGaps.map(({ plan, source, step, numbers }) => ({ source, step, numbers, case: plan.id, previous: plan.steps })))
          : '');
      const selected = await verifierReturn(pickPrompt, { ...material, tools: [], selection: true }, picks,
        '已保存当前候选的独立核验请求。', '独立取证操作', deviceGaps.length ? lastJudgment?.session : criteria.verifierSession);
      if ('status' in selected) return selected;
      if (rows(response(selected.output)?.corrections).length && capture() === candidate && !judgments.has(selected.invokeId)) {
        publishEvidence(input, candidate, selected);
      }
      const afterSelection = readWorkUnitExpectations(input.projectRoot, input.feature, input.runId);
      const selectionRevised = afterSelection.judgments.some(judgment => judgment.id === selected.invokeId && judgment.revised.length);
      const finalMaterial = { ...material, expectations: deviceGaps.length ? focusExpectations : afterSelection.expectations,
        expectation_numbers: deviceGaps.length ? focusNumbers : afterSelection.numbers };
      const reply = response(selected.output);
      const reportedUt = rows(reply?.tools).some(operation => operation.operation === 'ut');
      const previousUt = picks().filter(call => call.index < selected.index).flatMap(call => rows(response(call.output)?.tools)
        .filter(operation => operation.operation === 'ut').map(operation => strings(operation.test_targets)))
        .filter(targets => targets.length > 0).at(-1);
      const picked = selectedTools(reply, deviceGaps.length ? [] : input.requestedTools, reusableSelections);
      const selectedCases = new Set<string>();
      const operations = (deviceGaps.length ? picked.flatMap<WorkUnitToolOperation>(operation => {
        if (operation.operation !== 'testing') return [];
        const cases = operation.device_plan?.flatMap(item => {
          const matching = deviceGaps.filter(entry => entry.plan.id === item.id);
          const gap = matching.length === 1 ? matching[0] : matching.find(entry => entry.plan.expected === item.expected);
          if (!gap || selectedCases.has(gap.source) || gap.triedSteps.includes(stableStringify(item.steps))) return [];
          selectedCases.add(gap.source);
          return [{ ...gap.plan, steps: item.steps }];
        }) ?? [];
        return cases.length ? [{ operation: 'testing' as const, device_plan: cases }] : [];
      }) : picked).map(operation => {
        if (operation.operation !== 'ut') return operation;
        if (input.testTargetsFixed) return { ...operation, test_targets: testTargets };
        // Omitting a correction keeps the previous selection in the same check, including any unresolved gap.
        if (previousUt && (!reportedUt || !operation.test_targets?.length)) return { ...operation, test_targets: previousUt };
        return operation.test_targets?.length ? operation : { ...operation, test_targets: testTargets };
      });
      // An empty or refused selection goes back once to the verifier that chose it, never to the product author.
      const problems = operations.map(operation => workUnitSelectionProblems(input.projectRoot, operation, input.frameworkRoot, input.canTest));
      const rejected = operations.flatMap((operation, index) => problems[index].length ? [{ detail: `${operation.operation}：${problems[index].join('；')}`,
        fixed: operation.operation === 'ut' && input.testTargetsFixed }] : []);
      const skipped = rejected.map(item => item.fixed ? `${item.detail} 原用户已限定 UT 目标，本次保留缺证。` : item.detail);
      const correctable = rejected.filter(item => !item.fixed).map(item => item.detail);
      if (deviceGaps.length && (!operations.length || correctable.length)) {
        return pause(resultText(feedback, missing) || '缺当前候选实证，独立方没有交回新的可执行操作。');
      }
      if (correctable.length && picks().filter(call => !unreadable(call.output)).length < 2) {
        const result = await input.invoke(CONSTRUCTION_VERIFIER, `${pickPrompt}\n\n上次所选操作不能执行：\n${correctable.join('\n')}\n请在本会话按同一说明重交完整 JSON，在原授权范围内补齐或改正这些操作，其余照旧。`,
          { ...finalMaterial, tools: [], selection: true }, selected.session);
        if (result.handoff) return { status: 'handoff', detail: '已保存当前候选的独立核验请求。' };
        if (!result.ok) return pause(result.detail);
        continue;
      }
      const beforeTools = candidate;
      const selectedInputs = operations.flatMap((operation, index) => {
        if (problems[index].length || input.allowedTools && !input.allowedTools.includes(operation.operation)) return [];
        return operation.operation === 'ut' ? (operation.test_targets ?? []).filter(file => !input.canTest || input.canTest(file))
          : operation.operation === 'testing' ? [...operation.device_plan?.length || !operation.test_plan ? [] : [operation.test_plan],
            ...(operation.cases ? [operation.cases] : [])] : [];
      });
      candidate = capture(selectedInputs);
      finalMaterial.candidate_sha256 = candidate;
      // Previously successful reports can only cover the candidate they were collected for.
      const currentTools = candidate === beforeTools ? reusable : [];
      const tools: WorkUnitToolObservation[] = [...currentTools];
      for (const [index, selectedOperation] of operations.entries()) {
        if (problems[index].length) continue;
        if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        if (stopped()) return pause('原请求已取消或明示时限已到；保留已经取得的正式原件。');
        if (currentTools.some(tool => tool.operation === selectedOperation.operation && (tool.operation === 'compile'
          || stableStringify(reusableSelections.get(tool.operation)) === stableStringify(selectedOperation)))) continue;
        const observation = await input.runTool(selectedOperation, candidate, `${selected.invokeId}-tool-${index + 1}`, selectedInputs);
        if (observation.pending) return pause(observation.detail);
        tools.push(observation);
      }
      const afterTools = capture();
      if (afterTools !== candidate) {
        if (afterTools !== beforeTools || tools.some(tool => tool.executed)) continue;
        candidate = afterTools;
        finalMaterial.candidate_sha256 = candidate;
      }
      let handback = selected;
      if (tools.length || selectionRevised || skipped.length) {
        const finished = () => allCalls().filter(call => call.index > selected.index && call.material && 'tools' in call.material && !call.material.selection
          && stableStringify(call.material.expectations) === stableStringify(finalMaterial.expectations)
          && stableStringify(call.material.expectation_numbers) === stableStringify(finalMaterial.expectation_numbers)
          && stableStringify(call.material.tools) === stableStringify(tools));
        if (!finished().length && input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        const finalPrompt = verifierPrompt(input, candidate, finalMaterial.expectations, finalMaterial.expectation_numbers, tools,
          reselect ? correctionFocus : undefined, undefined, issuedReview, skipped, afterSelection.corrections, unresolvedAuthorNotes);
        const final = await verifierReturn(finalPrompt, { ...finalMaterial, tools }, finished, '已保存真实工具原件及独立终验请求。', '独立终验',
          afterSelection.verifierSession ?? selected.session, true);
        if ('status' in final) return final;
        // Every offered open defect is closed or still open by index; an incomplete account goes back once, and stays open.
        const judged = issuedReview?.open.length ? parseQualityReview(final.output) : undefined;
        const unaccounted = judged ? accountOffered(issuedReview!.open, judged).unaccounted : [];
        if (judged?.coverage.read.length && unaccounted.length && finished().filter(call => !unreadable(call.output)).length < 2) {
          const result = await input.invoke(CONSTRUCTION_VERIFIER, `${finalPrompt}\n\n上次交回的通读没有交代完开放缺陷序号 ${JSON.stringify(unaccounted)}。请在本会话重交完整 JSON，把每条写进 review.closed 或 review.open。`,
            { ...finalMaterial, tools }, final.session);
          if (result.handoff) return { status: 'handoff', detail: '已保存真实工具原件及独立终验请求。' };
          if (!result.ok) return pause(result.detail);
          continue;
        }
        handback = final;
      } else {
        const final = await verifierReturn(pickPrompt, { ...material, tools: [], selection: true }, picks,
          '已保存当前候选的独立核验请求。', '独立核验', selected.session, true);
        if ('status' in final) return final;
        handback = final;
      }
      if (capture() !== candidate) continue;
      if (input.history().some(event => event.type === 'work_unit_evidence' && event.invoke_id === handback.invokeId)) {
        return pause(resultText(feedback, missing) || current?.reasons.join('；') || '独立原件已保存，仍缺可复核结果。');
      }
      const output = publishEvidence(input, candidate, handback);
      if (issuedReview) {
        try { writeReviewReport(input, handback.invokeId, candidate, handback.output, issuedReview, output); } catch { /* The page is display only. */ }
      }
      if (review) {
        (require('./requirement-home') as typeof import('./requirement-home')).refreshRequirementHome(input.projectRoot, input.feature);
      }
      continue;
    }
    // Tools the judgment rested on that did not succeed reach the author first-hand, as on the direct path.
    if (!input.direct && lastJudgment?.material && 'tools' in lastJudgment.material) {
      toolFeedback = lastJudgment.material.tools.filter(tool => !tool.successful);
    }
    const same = (a: WorkUnitExpectation, b: WorkUnitExpectation) => stableStringify(a) === stableStringify(b);
    // `expectation` indexes the independent expectations the author was given; an authorization gap may stand alone.
    type CannotContinue = { expectation?: WorkUnitExpectation; result?: WorkUnitEvidenceResult; attempted: string; reason: string;
      ref?: string; hold: boolean; authorization?: boolean };
    const cannot = authors.flatMap(call => {
      const previous = call.material as AuthorInput;
      return rows(response(call.output)?.cannot_continue).flatMap<CannotContinue>(item => {
        const position = typeof item.expectation === 'number' ? previous.expectation_numbers?.indexOf(item.expectation) ?? item.expectation : -1;
        const expectation = previous.expectations?.[position] ?? expectations[position];
        const attempted = text(item.attempted), reason = text(item.reason);
        const authorization = item.responsibility === 'authorization';
        // A single-result author revises derived design itself; such an item stays with its repairs.
        const localDesign = item.responsibility === 'local_design' && !input.ownsDerivedDesign;
        if (item.defect !== undefined || !attempted || !reason || previous.authority_basis !== input.authorityBasis) return [];
        if (item.responsibility === 'local_design' && input.ownsDerivedDesign) return [];
        const now = expectation && feedback.find(result => same(result.expectation, expectation));
        if (localDesign) {
          const ref = text(item.design_ref) ?? '未注明设计位置';
          return now && previous.design_refs && input.designRefs && previous.design_refs[ref] === input.designRefs[ref] && !mayRetry(call.at)
            ? [{ expectation, result: now, attempted, reason, ref, hold: true }] : [];
        }
        const then = expectation && previous.feedback.find(result => same(result.expectation, expectation));
        if (authorization) return now?.status === 'satisfied' ? []
          : [{ expectation, result: now || undefined, attempted, reason, hold: !then, authorization }];
        return now && then ? [{ expectation, result: now, attempted, reason, hold: false }] : [];
      });
    });
    const repairs = feedback.filter(result => (result.status === 'counterexample' && result.author_action !== false || result.author_action === true)
      && !cannot.some(item => item.hold && item.expectation && same(item.expectation, result.expectation)));
    const design: WorkUnitDesignFeedback[] = input.allowRepair ? [...new Map(cannot.flatMap(item => item.ref && item.result
      ? [[stableStringify([item.result.expectation, item.ref]), { result: item.result, ref: item.ref, attempted: item.attempted, reason: item.reason }] as const]
      : [])).values()] : [];
    const cannotText = [...new Set(cannot.map(item => {
      const detail = `${item.expectation?.action ?? '授权缺口'}：${item.attempted}；${item.reason}`;
      if (!item.authorization) return detail;
      const resume = item.result?.expectation_number;
      return `${detail}。原授权方可补。续点 ${resume === undefined ? '本工作单元的授权缺口' : `独立预期 ${resume}`}`;
    }))];
    const details = () => [resultText(feedback, missing), ...qualityText(defects), ...cannotText, ...toolFeedback.map(tool => tool.detail)].filter(Boolean).join('\n');
    if (saved && (!input.allowRepair || !repairs.length && !sendable.length)) {
      return { ...pause(details() || current?.reasons.join('；') || '当前缺独立证据或已无获准的可执行动作。'), ...(design.length ? { design } : {}) };
    }
    if (!input.allowAuthor) return pause(resultText(feedback, missing) || '当前请求尚无施工授权。');
    // Progress is judged on promise states, substantive tool observations and authority; wording, line drift and
    // invocation ids are not progress, and more open defects is not an improvement.
    const decisions = stableStringify({ results: feedback.map(item => [stableStringify(item.expectation), item.status, item.author_action === true]),
      missing, tools: toolFeedback.map(tool => toolDecisionFacts(input.projectRoot, tool)), authority: input.authorityBasis });
    const noProgress = (prior?.feedback.length || prior?.tool_feedback?.length || prior?.quality_feedback?.length)
      && prior?.decisions === decisions && sendable.length >= (prior?.quality_feedback?.length ?? 0) ? prior.no_progress + 1 : 0;
    if (noProgress >= 2) return { ...pause(`连续两次获准行动后实际交回，当前结果无决策变化。\n${details()}`, true),
      ...(design.length ? { design } : {}) };
    const material = { candidate_sha256: candidate, feedback: repairs, expectations, expectation_numbers: numbers,
      tool_feedback: toolFeedback, quality_feedback: sendable,
      authority_basis: input.authorityBasis, design_refs: input.designRefs, no_progress: noProgress, decisions };
    // A return refused for its writes is not read back; the next author call is told why, in the refusal's own words.
    const refused = history.slice((lastAuthor?.index ?? -1) + 1).filter(event => event.type === 'agent_invoke_end' && event.phase === CONSTRUCTION_AUTHOR)
      .map(event => (event as unknown as Record<string, unknown>).write_evidence_rejected).filter((value): value is string => typeof value === 'string').at(-1);
    const prompt = [`继续原工作单元 ${input.feature} 的专用会话。当前候选 ${candidate}。`, input.source, input.design, input.writeScope,
      `即席自查的步骤文件和临时文件都放 ${path.posix.dirname(STEPS_FILE_CONTRACT.recommended_write_path)}/，主步骤文件按即席工具给的路径写：${STEPS_FILE_CONTRACT.recommended_write_path}；其他自查临时文件放项目外的系统临时目录。`,
      ...(refused ? [`上次交回未被采信：${refused}`] : []),
      `现行独立预期和关闭条件（expectation 为原承诺编号）：\n${JSON.stringify(expectations.map((item, index) => ({ expectation: numbers[index], ...item })))}`,
      ...(criteria.corrections.length ? [`按用户来源订正的判据：\n${JSON.stringify(criteria.corrections)}`] : []),
      // One numbering for the author: feedback is headed by the expectation index cannot_continue refers to.
      ...repairs.map(result => `反馈：独立预期 ${result.expectation_number}\n${resultText([{ ...result, evidence: feedbackOriginals(input, result) }])}`),
      ...qualityText(sendable).map(item => `${item}\n这是独立通读发现的确定缺陷，按关闭条件修复；由独立方在后续候选上复验关闭。`),
      ...toolFeedback.map(tool => `实际检查${tool.conclusive_failure ? '须处理' : '缺证'} ${tool.operation}：${tool.detail}。原件 ${tool.evidence.map(item => item.path).join('、')}。${tool.conclusive_failure
        ? '以当前候选上相同检查通过作为关闭条件。' : '报告实际阻碍、谁能补和续点，继续可执行事项。'}`),
      ...(cannot.length ? [`保留已报告无法继续的事项，处理其它获准工作：\n${cannotText.join('\n')}`] : []),
      input.ownsDerivedDesign
        ? '持续实现、测试及取证。可在授权内修订本单派生设计（如验收的测试层级、内部拆分、非用户承诺的实现选择）并在实现里落实。八章稿沿现有投影从蓝图再生。需要记录调整及原因时，可在最终 JSON 的 local_design 列出 [{"design_ref":"设计位置","change":"改了什么","reason":"原因"}]。要改用户承诺或扩大授权（受保护路径、用户排除的范围、敏感操作）时不改，写进 cannot_continue 并附 responsibility="authorization"，其它工作照常做完。按真实动作交回当前候选。'
        : '持续实现、测试及取证。遇到共享设计、扩大范围或敏感动作先报告实际依赖及有权入口。按真实动作交回当前候选。',
      `最终 JSON 可用 test_targets 列当前授权范围内需实际运行的单测文件。cannot_continue 记录不能继续的事项，形状为 {"expectation":独立预期序号,"attempted":"实际尝试","reason":"不能继续的原因"}，与某条承诺无关的授权缺口可不带 expectation。${input.ownsDerivedDesign
        ? '扩大授权或改用户承诺附 responsibility="authorization"，由原授权方处理。'
        : '本项确须原设计作者局部修订时附 responsibility="local_design" 和正式设计 design_ref；扩大授权附 responsibility="authorization"，由原授权方处理。'}对某条通读缺陷有据不同意时不改，在 cannot_continue 写 {"defect":通读缺陷序号,"reason":"不改的原因","evidence":["可复核事实的原件位置"]}，由独立方按原关闭条件和你的事实复核。`,
    ].join('\n\n');
    const result = await input.invoke(CONSTRUCTION_AUTHOR, prompt, material);
    if (result.handoff) return { status: 'handoff', detail: '已保存本工作单元的原生作者请求和独立反馈。' };
    if (!result.ok) return pause(result.detail);
  }
}
