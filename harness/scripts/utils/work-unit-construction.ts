import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { STEPS_FILE_CONTRACT } from './adhoc-derive-helpers';
import { stableStringify } from './phase-evidence-manifest';
import { readInvokeFinalText } from './agent-invoke';
import { nativeCompileDiagnosticRefs } from './goal-failure-classifier';
import { isBlockingCheck } from './check-disposition';
import type { CheckResult } from './types';
import { acceptedSessionReport, handbackInvocationCompleted, readExecutionRequestOriginal, verifiedReadonlyReturn } from './session-execution-handoff';
import type { GoalRunEvent } from './goal-runner-phase';
import { accountOffered, authorChanges, captureWorkUnitCandidate, HELD, parseQualityReview, qualityKey, readReplyObject, readWorkUnitCompletion, readWorkUnitExpectations,
  type QualityDefect, type WorkUnitEvidenceResult, type WorkUnitExpectation } from './work-unit-completion';
import type { DesignRepairInvokeOutcome } from './design-repair-unattended';
import { workUnitSelectionProblems, workUnitToolCurrent, workUnitToolDir, type WorkUnitToolOperation, type WorkUnitToolObservation } from './work-unit-tools';

export const CONSTRUCTION_AUTHOR = 'work-unit-author';
export const CONSTRUCTION_VERIFIER = 'work-unit-verifier';
type Label = typeof CONSTRUCTION_AUTHOR | typeof CONSTRUCTION_VERIFIER;
interface AuthorInput {
  candidate_sha256: string;
  feedback: WorkUnitEvidenceResult[];
  tool_feedback?: WorkUnitToolObservation[];
  quality_feedback?: QualityDefect[];
  authority_basis?: string;
  design_basis?: string;
  no_progress: number;
  decisions: string;
}
type Material = AuthorInput | { candidate_sha256: string; tools: WorkUnitToolObservation[];
  required_operations: Array<WorkUnitToolOperation['operation']>; expectations: WorkUnitExpectation[];
  review_files?: Array<{ path: string; how: string }>; open_defects?: QualityDefect[] };
interface Dispute { defect: QualityDefect; reason: string; evidence: string[] }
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
  /** Digest of the current design; any revision releases held local-design items for another attempt. */
  designBasis?: string;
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
  runTool(operation: WorkUnitToolOperation, candidate: string, selector: string): Promise<WorkUnitToolObservation>;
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
  if (!output?.trim()) return undefined;
  const read = readReplyObject(output);
  return read.value ? undefined : read.problem;
}

/** Device cases as the independent wrote them; the runner renders the provider's plan and checks it before running. */
function deviceCases(value: unknown): WorkUnitToolOperation['device_plan'] {
  const cases = rows(value).map(row => ({ id: text(row.id) ?? '', name: text(row.name), precondition: text(row.precondition),
    steps: Array.isArray(row.steps) ? row.steps : [], expected: text(row.expected) ?? '', acceptance: strings(row.acceptance) }));
  return cases.length ? cases : undefined;
}

/** A reply carries one device plan: the testing entry's own, else the one returned beside the tool list. */
function selectedTools(reply: Row | undefined, mandatory: readonly WorkUnitToolOperation['operation'][]): WorkUnitToolOperation[] {
  const plan = deviceCases(reply?.device_plan);
  const tools: WorkUnitToolOperation[] = rows(reply?.tools).flatMap(input => {
    const operation = input.operation;
    return operation === 'compile' || operation === 'ut' || operation === 'testing' ? [{ operation,
      test_targets: strings(input.test_targets), test_plan: text(input.test_plan), cases: text(input.cases),
      device_plan: deviceCases(input.device_plan) ?? (operation === 'testing' ? plan : undefined),
      visual_checks: rows(input.visual_checks).flatMap(item => {
        const caseId = text(item.case_id), reference = text(item.reference);
        return caseId && reference ? [{ case_id: caseId, reference }] : [];
      }) }] : [];
  });
  for (const operation of mandatory) if (!tools.some(tool => tool.operation === operation)) {
    tools.push(operation === 'testing' && plan ? { operation, device_plan: plan } : { operation });
  }
  return tools.sort((a, b) => Number(b.operation === 'compile') - Number(a.operation === 'compile'));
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

function decisionObservation(root: string, locator: string): unknown {
  const separator = locator.indexOf('#');
  if (separator < 1) return;
  const relative = locator.slice(0, separator);
  const address = locator.slice(separator + 1);
  try {
    if (!address) return;
    const absolute = fs.realpathSync(path.resolve(root, relative));
    const scoped = path.relative(fs.realpathSync(root), absolute);
    if (path.isAbsolute(scoped) || scoped === '..' || scoped.startsWith('..' + path.sep)) return;
    const bytes = fs.readFileSync(absolute, 'utf8');
    if (!address.startsWith('/')) return bytes.includes(address) ? address : undefined;
    let value: unknown = JSON.parse(bytes);
    for (const token of address.slice(1).split('/')) {
      const objectKey = token.replace(/~1/g, '/').replace(/~0/g, '~');
      if (!value || typeof value !== 'object' || !Object.prototype.hasOwnProperty.call(value, objectKey)) return;
      value = (value as Record<string, unknown>)[objectKey];
    }
    return value;
  } catch { return undefined; }
}

function decisionFacts(root: string, result: WorkUnitEvidenceResult) {
  return { expectation: result.expectation, status: result.status, author_action: result.author_action === true,
    observations: [...new Set(result.evidence.flatMap(ref => {
      const fact = decisionObservation(root, ref);
      return fact === undefined ? [] : [stableStringify(fact)];
    }))].sort() };
}

/** What a tool actually observed, without invocation ids or report paths: rerunning the same state compares equal. */
function toolDecisionFacts(root: string, tool: WorkUnitToolObservation) {
  const compile = tool.evidence.find(file => path.basename(file.path) === 'compile-report.json');
  const script = tool.evidence.find(file => path.basename(file.path) === 'script-report.json');
  let findings: string[] = [];
  try {
    if (compile && tool.conclusive_failure) {
      const report = JSON.parse(fs.readFileSync(path.resolve(root, compile.path), 'utf8')) as { checks?: CheckResult[] };
      findings = (report.checks ?? []).filter(check => isBlockingCheck(check)).flatMap(check =>
        nativeCompileDiagnosticRefs(check, root) ?? [stableStringify([check.id, check.affected_files ?? []])]);
    } else if (script && tool.executed) {
      // Executed cases and failures; per-module requested/actual counts are the native check's first line.
      const report = JSON.parse(fs.readFileSync(path.resolve(root, script.path), 'utf8')) as { checks?: CheckResult[] };
      findings = (report.checks ?? []).flatMap(check => check.id === 'request_test_execution' ? [check.details]
        : /_native$/.test(check.id) ? [`${check.status} ${String(check.details).split('\n', 1)[0]}`] : []);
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
  '只读这些文件及其直接依赖；读不到或基线不明的如实列入 unread，不宣称全读。撞上用户承诺的问题照常写进 results。没有对应承诺编号、但会造成确定性错误(correctness)、真实越权(authorization)、硬预算失守(budget)或已承诺的完成与自动恢复确定性失败(recovery)的问题写进 review.defects，给出具体反例、原件和可执行关闭条件。分层、重复、硬编码等其余意见只写 review.suggestions，不触发返修。',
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

function verifierPrompt(input: ConstructionOptions, candidate: string, expectations: readonly WorkUnitExpectation[],
  tools?: readonly WorkUnitToolObservation[], missing?: readonly WorkUnitEvidenceResult[], reusable?: readonly WorkUnitToolObservation[],
  review?: ReviewScope, skipped: readonly string[] = []): string {
  return [`独立只读核验 ${input.feature} 的当前候选 ${candidate}。从原始来源核对预期、初态、动作、真实结果及关闭条件。`,
    input.source, input.design, `原始独立预期（数组序号对应承诺）：\n${JSON.stringify(expectations)}`,
    '核对同名异物、不同标题和有来源的不同读法。关键断言需要本候选真实绿及具体业务错时能红的对照。环境、包、设备或动作不对应时报告缺证。',
    ...(missing?.length ? [`本次只补仍缺必需实证的承诺及相关原件。原序号保持一致：\n${JSON.stringify(missing.map(item => ({
      expectation: expectations.findIndex(expected => stableStringify(expected) === stableStringify(item.expectation)), missing: item.actual,
    })))}`] : []),
    ...(reusable?.length ? [`以下真实操作仍适用于当前候选，可以直接检查原件。只为缺失观测选择新的实际操作：\n${JSON.stringify(reusable)}`] : []),
    tools ? `本候选的真实工具原件：\n${JSON.stringify(tools)}\n读取原件；应验视觉行为时核实际 trace 与视觉断言。作者报告和空断言无证明力。${tools.some(tool => tool.operation === 'testing')
      ? 'testing 工具不核对用例写的预期：通过只表示步骤与原生断言跑完、留下了用例结束时的真机事实（控件树、文字清单、截图）。每条预期由你读这些事实判定；引用时 # 后写文件里的原样文字，或写行号，如 文字清单路径#L3、文字清单路径#L3-L5。' : ''}`
      : [`选独立取证操作。要求的通道 ${input.requestedTools.join('、')}。输出 {"tools":[{"operation":"compile"},{"operation":"ut","test_targets":["项目相对路径"]},{"operation":"testing","device_plan":[{"id":"TC-1","name":"用例名","precondition":"前置条件","steps":[{"一步":"一个对象"}],"expected":"可判定的预期","acceptance":["对应承诺或验收编号，仅作导航"]}],"visual_checks":[{"case_id":"TC-1","reference":"原始参考图的项目相对路径"}]}]}。设备用例写在 testing 这一项的 device_plan 里，每步一个对象，按当前 profile 真机测试参考的步骤写法；框架据此生成设备计划并先做步骤检查，不合法会退回你改。工具不核对预期，留下的真机事实是用例最后一步之后的屏幕快照；一闪而过或用例中途的结果要写成用例里的原生断言步骤，否则只能报缺证据，不能报反例。也可用 test_plan 指定现有用例文件路径；无蓝图时用 cases 指定原用例。涉及像素级还原时将每张适用原图绑定到到达待核界面并完成断言的用例，回看真实视觉报告。可独立确定的事实可以直接交 results。`,
        ...(input.deviceStepGuide && input.requestedTools.includes('testing') ? [input.deviceStepGuide] : [])].join('\n\n'),
    ...(skipped.length ? [`以下所选操作退回补选后仍不能执行，未运行：\n${skipped.join('\n')}\n依赖它们的承诺如实写 missing_evidence。`] : []),
    '最终返回 JSON {"results":[{"expectation":0,"status":"satisfied|counterexample|missing_evidence","actual":"复现动作、实际/预期或具体缺口","evidence":["真实原件的项目相对路径#/JSON/观察位置","确定性源码原件路径#有判别力的原文"],"required_tools":["本项实际读取的调用ID"],"author_action":false}]}。原件定位须指向体现本项观察的 JSON 值或原文。单有工具ID和绿灯无法证明具体业务结果。观察覆盖预期和关闭条件的每一部分才写 satisfied，evidence 指向证明各部分的原件。缺证确需作者补齐时写 author_action=true。',
    ...(review ? [reviewPrompt(review)] : []),
  ].join('\n\n');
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
  const capture = () => captureWorkUnitCandidate(input.projectRoot, input.feature, input.runId);
  const mayRetry = (at?: string) => !!input.retryAfter && (!at || Date.parse(at) < Date.parse(input.retryAfter));
  if (stopped()) return pause('原请求已取消或明示时限已到；保留当前候选及未完成事项。');
  if (!input.history().some(event => event.type === 'work_unit_start')) input.emit({ type: 'work_unit_start', phase: CONSTRUCTION_AUTHOR,
    ...(input.direct ? { completion_target: 'direct', required_operations: input.requestedTools } : {}) });
  for (;;) {
    if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
    if (stopped()) return pause('原请求已取消或明示时限已到；保留当前候选及未完成事项。');
    const candidate = capture();
    const { expectations, missing } = readWorkUnitExpectations(input.projectRoot, input.feature, input.runId);
    const authors = invocationRecords(input, CONSTRUCTION_AUTHOR).filter(call => call.material && 'feedback' in call.material);
    const lastAuthor = authors.at(-1);
    const prior = lastAuthor?.material as AuthorInput | undefined;
    const history = input.history();
    // An author return that cannot be read goes back once to the same session with where and why; two such returns wait.
    const verifierStart = history.map(event => event.type === 'agent_invoke_start' && event.phase === CONSTRUCTION_VERIFIER).lastIndexOf(true);
    const authorProblem = lastAuthor && lastAuthor.index > verifierStart ? unreadable(lastAuthor.output) : undefined;
    if (authorProblem && lastAuthor && input.allowAuthor) {
      if (authors.filter(call => call.index > verifierStart && unreadable(call.output) && !mayRetry(call.at)).length >= 2) {
        return pause(`作者交回退回一次后仍不能读回：${authorProblem}`);
      }
      const result = await input.invoke(CONSTRUCTION_AUTHOR, `上次交回不能读回（JSON 正文）：${authorProblem}。施工成果已保留，不用重做；请在本会话按最初的说明重交完整的最终 JSON。`,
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
    const matchedVerifier = (call: ReturnType<typeof invocationRecords>[number]) => call.material?.candidate_sha256 === candidate
      && 'expectations' in call.material && stableStringify(call.material.expectations) === stableStringify(expectations);
    const missingResults = feedback.filter(result => result.status === 'missing_evidence' && !result.author_action);
    const calls = () => invocationRecords(input, CONSTRUCTION_VERIFIER).filter(matchedVerifier);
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
    // Direct edits, single tool reruns and parent combinations are not read through by default.
    const review: ReviewScope | undefined = input.direct || input.verifyOnly || input.combination ? undefined
      : { files: authorChanges(input.projectRoot, history, history.map(event => event.type === 'work_unit_evidence').lastIndexOf(true) + 1), open: defects,
        ...(pendingDisputes ? { disputes } : {}) };
    const matched = calls();
    const published = history.filter(event => event.type === 'work_unit_evidence' && event.candidate_sha256 === candidate
      && matched.some(call => call.invokeId === event.invoke_id)).at(-1);
    const lastJudgment = matched.find(call => call.invokeId === published?.invoke_id);
    const evidenceIndex = published ? history.indexOf(published) : -1;
    const reselect = missingResults.length > 0 && !!lastJudgment && (mayRetry(lastJudgment.at)
      || matched.some(call => call.index > evidenceIndex && call.material && 'tools' in call.material && !call.material.tools.length));
    const recheck = reselect || pendingDisputes && !!lastJudgment;
    const evidenceCalls = new Set(matched.filter(call =>
      call.material && 'tools' in call.material
      && call.material.tools.every(tool => tool.executed
        ? !tool.binding || workUnitToolCurrent(input.projectRoot, input.frameworkRoot, tool) : !mayRetry(call.at)))
      .map(call => call.invokeId));
    const saved = !recheck && !pendingDisputes && !!published?.invoke_id && evidenceCalls.has(published.invoke_id);
    // Default UT targets are the tests this unit's author actually wrote; the user's named targets alone when fixed.
    const testTargets = [...new Set([...input.testTargets ?? [], ...input.testTargetsFixed ? [] : [
      ...authorChanges(input.projectRoot, history).map(write => write.path),
      ...strings(response(lastAuthor?.output)?.test_targets),
    ].filter(file => input.canTest?.(file) && fs.existsSync(path.resolve(input.projectRoot, file)))])];
    let toolFeedback: WorkUnitToolObservation[] = [];
    if (input.direct && (prior || !input.allowAuthor)) {
      for (const operation of input.requestedTools) {
        if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        if (stopped()) return pause('原请求已取消或明示时限已到；保留实际检查结果。');
        toolFeedback.push(await input.runTool({ operation, ...(operation === 'ut' ? { test_targets: testTargets } : {}) },
          candidate, `${lastAuthor?.invokeId ?? 'direct'}-${operation}`));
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
      const material = { candidate_sha256: candidate, required_operations: input.requestedTools, expectations,
        ...(review ? { review_files: review.files, open_defects: review.open,
          ...(review.disputes?.length ? { disputed: review.disputes.map(item => disputedIndex(review, item)).filter(index => index >= 0) } : {}) } : {}) };
      const picks = () => calls().filter(call => call.material && 'tools' in call.material && !call.material.tools.length
        && (!recheck || call.index > evidenceIndex));
      type VerifierCall = ReturnType<typeof calls>[number];
      // A return that cannot be read back goes once to the same independent session with where and why; two such returns wait.
      const verifierReturn = async (prompt: string, sent: Material, returned: () => VerifierCall[], saved: string, name: string): Promise<VerifierCall | Outcome> => {
        for (;;) {
          const known = returned();
          const last = known.at(-1);
          const problem = last && unreadable(last.output);
          if (last && !problem) return last;
          if (problem && known.filter(call => unreadable(call.output) && !mayRetry(call.at)).length >= 2) {
            return pause(`${name}交回退回一次后仍不能读回：${problem}`);
          }
          const result = await input.invoke(CONSTRUCTION_VERIFIER, problem
            ? `${prompt}\n\n上次交回不能读回（JSON 正文）：${problem}。请在本会话按同一说明重交完整 JSON。` : prompt, sent, problem ? last.session : undefined);
          if (result.handoff) return { status: 'handoff', detail: saved };
          if (!result.ok) return pause(result.detail);
          if (returned().length <= known.length) return pause(`${name}没有可信的交回原件。`);
        }
      };
      const oldTools = recheck && lastJudgment?.material && 'tools' in lastJudgment.material ? lastJudgment.material.tools : [];
      const reusable = oldTools.filter(tool => tool.successful && workUnitToolCurrent(input.projectRoot, input.frameworkRoot, tool));
      const reusableOperations = new Set(reusable.map(tool => tool.operation));
      // Tests the user named stay the UT targets whatever the verifier picks; otherwise its own pick, else the defaults.
      const withTargets = (operation: WorkUnitToolOperation) => operation.operation === 'ut'
        && (input.testTargetsFixed || !operation.test_targets?.length) ? { ...operation, test_targets: testTargets } : operation;
      const pickPrompt = verifierPrompt(input, candidate, expectations, undefined, reselect ? missingResults : undefined, reusable, review);
      const selected = await verifierReturn(pickPrompt, { ...material, tools: [] }, picks, '已保存当前候选的独立核验请求。', '独立取证操作');
      if ('status' in selected) return selected;
      const operations = selectedTools(response(selected.output), input.requestedTools.filter(operation => !reusableOperations.has(operation)))
        .map(withTargets);
      // An empty or refused selection goes back once to the verifier that chose it, never to the product author.
      const problems = operations.map(operation => workUnitSelectionProblems(input.projectRoot, operation));
      const skipped = operations.flatMap((operation, index) => problems[index].length ? [`${operation.operation}：${problems[index].join('；')}`] : []);
      if (skipped.length && picks().filter(call => !unreadable(call.output)).length < 2) {
        const result = await input.invoke(CONSTRUCTION_VERIFIER, `${pickPrompt}\n\n上次所选操作不能执行：\n${skipped.join('\n')}\n请在本会话按同一说明重交完整 JSON，补齐或改正这些操作，其余操作照旧列出。`,
          { ...material, tools: [] }, selected.session);
        if (result.handoff) return { status: 'handoff', detail: '已保存当前候选的独立核验请求。' };
        if (!result.ok) return pause(result.detail);
        continue;
      }
      const tools: WorkUnitToolObservation[] = [...reusable];
      for (const [index, selectedOperation] of operations.entries()) {
        if (problems[index].length) continue;
        if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        if (stopped()) return pause('原请求已取消或明示时限已到；保留已经取得的正式原件。');
        if (reusable.some(tool => {
          if (tool.operation !== selectedOperation.operation) return false;
          if (tool.operation === 'compile') return true;
          const recorded = history.find(event => event.type === 'harness_start' && event.invoke_id === tool.invoke_id);
          const subject = recorded && 'work_unit_subject' in recorded && object(recorded.work_unit_subject);
          return subject && stableStringify(subject.selection) === stableStringify(selectedOperation);
        })) continue;
        const observation = await input.runTool(selectedOperation, candidate, `${selected.invokeId}-tool-${index + 1}`);
        tools.push(observation);
      }
      if (capture() !== candidate) continue;
      let handback = selected;
      if (tools.length) {
        const finished = () => calls().filter(call => call.index > selected.index && call.material && 'tools' in call.material
          && stableStringify(call.material.tools) === stableStringify(tools));
        if (!finished().length && input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        const finalPrompt = verifierPrompt(input, candidate, expectations, tools, reselect ? missingResults : undefined, undefined, review, skipped);
        const final = await verifierReturn(finalPrompt, { ...material, tools }, finished, '已保存真实工具原件及独立终验请求。', '独立终验');
        if ('status' in final) return final;
        // Every offered open defect is closed or still open by index; an incomplete account goes back once, and stays open.
        const judged = review?.open.length ? parseQualityReview(final.output) : undefined;
        const unaccounted = judged ? accountOffered(review!.open, judged).unaccounted : [];
        if (judged?.coverage.read.length && unaccounted.length && finished().filter(call => !unreadable(call.output)).length < 2) {
          const result = await input.invoke(CONSTRUCTION_VERIFIER, `${finalPrompt}\n\n上次交回的通读没有交代完开放缺陷序号 ${JSON.stringify(unaccounted)}。请在本会话重交完整 JSON，把每条写进 review.closed 或 review.open。`,
            { ...material, tools }, final.session);
          if (result.handoff) return { status: 'handoff', detail: '已保存真实工具原件及独立终验请求。' };
          if (!result.ok) return pause(result.detail);
          continue;
        }
        handback = final;
      }
      if (capture() !== candidate) continue;
      if (input.history().some(event => event.type === 'work_unit_evidence' && event.invoke_id === handback.invokeId)) {
        return pause(resultText(feedback, missing) || current?.reasons.join('；') || '独立原件已保存，仍缺可复核结果。');
      }
      const output = path.join(handback.dir, 'construction-output.txt');
      fs.writeFileSync(output, handback.output ?? '', 'utf8');
      input.emit({ type: 'work_unit_evidence', phase: CONSTRUCTION_VERIFIER, candidate_sha256: candidate,
        invoke_id: handback.invokeId,
        original: { path: path.relative(input.runDir, output).replace(/\\/g, '/'), sha256: createHash('sha256').update(handback.output ?? '').digest('hex') } });
      if (review) {
        try { writeReviewReport(input, handback.invokeId, candidate, handback.output, review, output); } catch { /* The page is display only. */ }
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
    const cannot: Array<{ expectation?: WorkUnitExpectation; result?: WorkUnitEvidenceResult; attempted: string; reason: string; ref?: string }> = authors.flatMap(call => {
      const previous = call.material as AuthorInput;
      return rows(response(call.output)?.cannot_continue).flatMap(item => {
        const expectation = typeof item.expectation === 'number' ? expectations[item.expectation] : undefined;
        const attempted = text(item.attempted), reason = text(item.reason);
        const authorization = item.responsibility === 'authorization';
        // A single-result author revises derived design itself; such an item stays with its repairs.
        const localDesign = item.responsibility === 'local_design' && !input.ownsDerivedDesign;
        if (item.defect !== undefined || !attempted || !reason || previous.authority_basis !== input.authorityBasis) return [];
        if (item.responsibility === 'local_design' && input.ownsDerivedDesign) return [];
        const now = expectation && feedback.find(result => same(result.expectation, expectation));
        if (localDesign) {
          // The reference only locates the problem for the design author; whether the design moved is judged on the whole design.
          return now && previous.design_basis === input.designBasis && input.designBasis
            ? [{ expectation, result: now, attempted, reason, ref: text(item.design_ref) ?? '未注明设计位置' }] : [];
        }
        if (authorization) return [{ expectation, result: now || undefined, attempted, reason }];
        const then = expectation && previous.feedback.find(result => same(result.expectation, expectation));
        return now && then && stableStringify(decisionFacts(input.projectRoot, then)) === stableStringify(decisionFacts(input.projectRoot, now))
          ? [{ expectation, result: now, attempted, reason }] : [];
      });
    });
    const repairs = feedback.filter(result => (result.status === 'counterexample' || result.author_action === true)
      && !cannot.some(item => item.expectation && same(item.expectation, result.expectation)));
    const design: WorkUnitDesignFeedback[] = input.allowRepair ? [...new Map(cannot.flatMap(item => item.ref && item.result
      ? [[stableStringify([item.result.expectation, item.ref]), { result: item.result, ref: item.ref, attempted: item.attempted, reason: item.reason }] as const]
      : [])).values()] : [];
    const cannotText = cannot.map(item => `${item.expectation?.action ?? '授权缺口'}：${item.attempted}；${item.reason}`);
    if (saved && (!input.allowRepair || !repairs.length && !sendable.length)) {
      const detail = [resultText(feedback, missing), ...qualityText(defects), ...cannotText].filter(Boolean).join('\n');
      return { ...pause(detail || current?.reasons.join('；') || '当前缺独立证据或已无获准的可执行动作。'), ...(design.length ? { design } : {}) };
    }
    if (!input.allowAuthor) return pause(resultText(feedback, missing) || '当前请求尚无施工授权。');
    // Progress is judged on promise states, substantive tool observations and authority; wording, line drift and
    // invocation ids are not progress, and more open defects is not an improvement.
    const decisions = stableStringify({ results: feedback.map(item => [stableStringify(item.expectation), item.status, item.author_action === true]),
      missing, tools: toolFeedback.map(tool => toolDecisionFacts(input.projectRoot, tool)), authority: input.authorityBasis });
    const noProgress = (prior?.feedback.length || prior?.tool_feedback?.length || prior?.quality_feedback?.length)
      && prior?.decisions === decisions && sendable.length >= (prior?.quality_feedback?.length ?? 0) ? prior.no_progress + 1 : 0;
    if (noProgress >= 2) return { ...pause(`连续两次获准行动后实际交回，当前结果无决策变化。\n${[resultText(feedback, missing), ...qualityText(defects)].filter(Boolean).join('\n')}`, true),
      ...(design.length ? { design } : {}) };
    const material = { candidate_sha256: candidate, feedback: repairs, tool_feedback: toolFeedback, quality_feedback: sendable,
      authority_basis: input.authorityBasis, design_basis: input.designBasis, no_progress: noProgress, decisions };
    // A return refused for its writes is not read back; the next author call is told why, in the refusal's own words.
    const refused = history.slice((lastAuthor?.index ?? -1) + 1).filter(event => event.type === 'agent_invoke_end' && event.phase === CONSTRUCTION_AUTHOR)
      .map(event => (event as unknown as Record<string, unknown>).write_evidence_rejected).filter((value): value is string => typeof value === 'string').at(-1);
    const prompt = [`继续原工作单元 ${input.feature} 的专用会话。当前候选 ${candidate}。`, input.source, input.design, input.writeScope,
      `即席自查的步骤文件和临时文件都放 ${path.posix.dirname(STEPS_FILE_CONTRACT.recommended_write_path)}/，主步骤文件按即席工具给的路径写：${STEPS_FILE_CONTRACT.recommended_write_path}；其他自查临时文件放项目外的系统临时目录。`,
      ...(refused ? [`上次交回未被采信：${refused}`] : []),
      `独立预期和关闭条件（数组序号对应承诺）：\n${JSON.stringify(expectations)}`,
      // One numbering for the author: feedback is headed by the expectation index cannot_continue refers to.
      ...repairs.map(result => `反馈：独立预期 ${expectations.findIndex(expected => stableStringify(expected) === stableStringify(result.expectation))}\n${resultText([{ ...result, evidence: feedbackOriginals(input, result) }])}`),
      ...qualityText(sendable).map(item => `${item}\n这是独立通读发现的确定缺陷，按关闭条件修复；由独立方在后续候选上复验关闭。`),
      ...toolFeedback.map(tool => `实际检查须处理 ${tool.operation}：${tool.detail}。原件 ${tool.evidence.map(item => item.path).join('、')}。以当前候选上相同检查通过作为关闭条件。`),
      ...(cannot.length ? [`保留已报告无法继续的事项，处理其它获准工作：\n${cannotText.join('\n')}`] : []),
      input.ownsDerivedDesign
        ? '持续实现、测试及取证。单元内的派生细节（如某条验收的测试层级、内部拆分、非用户承诺的实现选择）由你在授权内按调整后的做法实现，不改蓝图和八章稿文件，只在最终 JSON 的 local_design 列出 [{"design_ref":"设计位置","change":"改了什么","reason":"原因"}]。要改用户承诺或扩大授权（受保护路径、用户排除的范围、敏感操作）时不改，写进 cannot_continue 并附 responsibility="authorization"，其它工作照常做完。按真实动作交回当前候选。'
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
