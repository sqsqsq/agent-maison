import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { stableStringify } from './phase-evidence-manifest';
import { readInvokeFinalText } from './agent-invoke';
import { nativeCompileDiagnosticRefs } from './goal-failure-classifier';
import { isBlockingCheck } from './check-disposition';
import type { CheckResult } from './types';
import { acceptedSessionReport, handbackInvocationCompleted, readExecutionRequestOriginal, verifiedReadonlyReturn } from './session-execution-handoff';
import type { GoalRunEvent } from './goal-runner-phase';
import { captureWorkUnitCandidate, readWorkUnitCompletion, readWorkUnitExpectations,
  type WorkUnitEvidenceResult, type WorkUnitExpectation } from './work-unit-completion';
import type { DesignRepairInvokeOutcome } from './design-repair-unattended';
import { workUnitToolCurrent, type WorkUnitToolOperation, type WorkUnitToolObservation } from './work-unit-tools';

export const CONSTRUCTION_AUTHOR = 'work-unit-author';
export const CONSTRUCTION_VERIFIER = 'work-unit-verifier';
type Label = typeof CONSTRUCTION_AUTHOR | typeof CONSTRUCTION_VERIFIER;
interface AuthorInput {
  candidate_sha256: string;
  feedback: WorkUnitEvidenceResult[];
  tool_feedback?: WorkUnitToolObservation[];
  authority_basis?: string;
  design_bases?: Record<string, string>;
  no_progress: number;
  decisions: string;
}
type Material = AuthorInput | { candidate_sha256: string; tools: WorkUnitToolObservation[];
  required_operations: Array<WorkUnitToolOperation['operation']>; expectations: WorkUnitExpectation[] };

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
  canTest?: (file: string) => boolean;
  retryAfter?: string;
  authorityBasis?: string;
  designBases?: Record<string, string>;
  direct?: boolean;
  combination?: boolean;
  verifyOnly?: boolean;
  deadline?: string;
  signal?: AbortSignal;
  history(): GoalRunEvent[];
  yieldAtBoundary?(): boolean;
  emit(event: Record<string, unknown>): void;
  invoke(label: Label, prompt: string, material: Material): Promise<DesignRepairInvokeOutcome>;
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
function rows(value: unknown): Row[] { return Array.isArray(value) ? value.map(object).filter((item): item is Row => !!item) : []; }
function text(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value.trim() : undefined; }
function strings(input: unknown): string[] { return Array.isArray(input) ? input.flatMap(value => text(value) ?? []) : []; }
function response(output?: string): Row | undefined {
  if (!output) return undefined;
  const fenced = output.match(/^\s*\x60{3}(?:json)?\s*([\s\S]*?)\x60{3}\s*$/)?.[1];
  try { return object(JSON.parse(fenced ?? output)); } catch { return undefined; }
}

function selectedTools(raw: unknown, mandatory: readonly WorkUnitToolOperation['operation'][]): WorkUnitToolOperation[] {
  const tools: WorkUnitToolOperation[] = rows(raw).flatMap(input => {
    const operation = input.operation;
    return operation === 'compile' || operation === 'ut' || operation === 'testing' ? [{ operation,
      test_targets: strings(input.test_targets), test_plan: text(input.test_plan), cases: text(input.cases), device_plan: text(input.device_plan),
      visual_checks: rows(input.visual_checks).flatMap(item => {
        const caseId = text(item.case_id), reference = text(item.reference);
        return caseId && reference ? [{ case_id: caseId, reference }] : [];
      }) }] : [];
  });
  for (const operation of mandatory) if (!tools.some(tool => tool.operation === operation)) tools.push({ operation });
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

function toolDecisionFacts(root: string, tool: WorkUnitToolObservation) {
  const compile = tool.evidence.find(file => path.basename(file.path) === 'compile-report.json');
  let findings: string[] = [];
  if (compile && tool.conclusive_failure) {
    try {
      const report = JSON.parse(fs.readFileSync(path.resolve(root, compile.path), 'utf8')) as { checks?: CheckResult[] };
      findings = (report.checks ?? []).filter(check => isBlockingCheck(check)).flatMap(check =>
        nativeCompileDiagnosticRefs(check, root) ?? [stableStringify([check.id, check.affected_files ?? []])]);
    } catch { /* The original tool state remains a comparable fact. */ }
  }
  return [tool.operation, tool.executed, tool.conclusive_failure, [...new Set(findings)].sort()];
}

function verifierPrompt(input: ConstructionOptions, candidate: string, expectations: readonly WorkUnitExpectation[],
  tools?: readonly WorkUnitToolObservation[], missing?: readonly WorkUnitEvidenceResult[], reusable?: readonly WorkUnitToolObservation[]): string {
  return [`独立只读核验 ${input.feature} 的当前候选 ${candidate}。从原始来源核对预期、初态、动作、真实结果及关闭条件。`,
    input.source, input.design, `原始独立预期（数组序号对应承诺）：\n${JSON.stringify(expectations)}`,
    '核对同名异物、不同标题和有来源的不同读法。关键断言需要本候选真实绿及具体业务错时能红的对照。环境、包、设备或动作不对应时报告缺证。',
    ...(missing?.length ? [`本次只补仍缺必需实证的承诺及相关原件。原序号保持一致：\n${JSON.stringify(missing.map(item => ({
      expectation: expectations.findIndex(expected => stableStringify(expected) === stableStringify(item.expectation)), missing: item.actual,
    })))}`] : []),
    ...(reusable?.length ? [`以下真实操作仍适用于当前候选，可以直接检查原件。只为缺失观测选择新的实际操作：\n${JSON.stringify(reusable)}`] : []),
    tools ? `本候选的真实工具原件：\n${JSON.stringify(tools)}\n读取原件；应验视觉行为时核实际 trace 与视觉断言。作者报告和空断言无证明力。`
      : `选独立取证操作。要求的通道 ${input.requestedTools.join('、')}。输出 {"tools":[{"operation":"compile"},{"operation":"ut","test_targets":["项目相对路径"]},{"operation":"testing","test_plan":"现有用例文件路径","visual_checks":[{"case_id":"真实设备用例 ID","reference":"原始参考图的项目相对路径"}]}]}。测试计划也可用 device_plan Markdown 随最终响应提供；无蓝图时用 cases 指定原用例。涉及像素级还原时将每张适用原图绑定到到达待核界面并完成断言的用例，回看真实视觉报告。可独立确定的事实可以直接交 results。`,
    '最终返回 JSON {"results":[{"expectation":0,"status":"satisfied|counterexample|missing_evidence","actual":"复现动作、实际/预期或具体缺口","evidence":["真实原件的项目相对路径#/JSON/观察位置","确定性源码原件路径#有判别力的原文"],"required_tools":["本项实际读取的调用ID"],"author_action":false}]}。原件定位须指向体现本项观察的 JSON 值或原文。单有工具ID和绿灯无法证明具体业务结果。缺证确需作者补齐时写 author_action=true。',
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
    return [{ invokeId: event.invoke_id, dir, at: end.ts, index,
      material: original.request.context.workInput?.material.segments.at(-1) as Material | undefined, output }];
  });
}

/** Both transports recover from the same returned native request originals. */
export async function runWorkUnitConstruction(input: ConstructionOptions): Promise<Outcome> {
  const pause = (detail: string, noProgress?: boolean): Outcome => ({ status: 'wait', detail, noProgress });
  const stopped = () => input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now();
  const capture = () => captureWorkUnitCandidate(input.projectRoot, input.feature, input.runId);
  if (stopped()) return pause('原请求已取消或明示时限已到；保留当前候选及未完成事项。');
  if (!input.history().some(event => event.type === 'work_unit_start')) input.emit({ type: 'work_unit_start', phase: CONSTRUCTION_AUTHOR,
    ...(input.direct ? { completion_target: 'direct', required_operations: input.requestedTools } : {}) });
  for (;;) {
    if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
    if (stopped()) return pause('原请求已取消或明示时限已到；保留当前候选及未完成事项。');
    const candidate = capture();
    const { expectations, missing } = readWorkUnitExpectations(input.projectRoot, input.feature, input.runId);
    const authors = invocationRecords(input, CONSTRUCTION_AUTHOR).filter(call => call.material && 'feedback' in call.material);
    const prior = authors.at(-1)?.material as AuthorInput | undefined;
    const current = readWorkUnitCompletion(input.projectRoot, input.feature, input.runId);
    const feedback = current?.workUnitResults ?? [];
    if (input.verifyOnly && current?.verificationComplete) return { status: 'verified', detail: resultText(feedback, missing) || '原请求指定的核验已取得当前实证。' };
    if (!input.verifyOnly && (current?.completionEligible || input.combination && expectations.length && expectations.every(expectation => feedback.some(result =>
      result.status === 'satisfied' && stableStringify(result.expectation) === stableStringify(expectation))))) {
      return { status: 'complete', detail: '当前候选已按独立预期核验。' };
    }
    const matchedVerifier = (call: ReturnType<typeof invocationRecords>[number]) => call.material?.candidate_sha256 === candidate
      && 'expectations' in call.material && stableStringify(call.material.expectations) === stableStringify(expectations);
    const mayRetry = (at?: string) => !!input.retryAfter && (!at || Date.parse(at) < Date.parse(input.retryAfter));
    const missingResults = feedback.filter(result => result.status === 'missing_evidence' && !result.author_action);
    const calls = () => invocationRecords(input, CONSTRUCTION_VERIFIER).filter(matchedVerifier);
    const history = input.history();
    const matched = calls();
    const published = history.filter(event => event.type === 'work_unit_evidence' && event.candidate_sha256 === candidate
      && matched.some(call => call.invokeId === event.invoke_id)).at(-1);
    const lastJudgment = matched.find(call => call.invokeId === published?.invoke_id);
    const evidenceIndex = published ? history.indexOf(published) : -1;
    const reselect = missingResults.length > 0 && !!lastJudgment && (mayRetry(lastJudgment.at)
      || matched.some(call => call.index > evidenceIndex && call.material && 'tools' in call.material && !call.material.tools.length));
    const evidenceCalls = new Set(matched.filter(call =>
      call.material && 'tools' in call.material
      && call.material.tools.every(tool => tool.executed
        ? !tool.binding || workUnitToolCurrent(input.projectRoot, input.frameworkRoot, tool) : !mayRetry(call.at)))
      .map(call => call.invokeId));
    const saved = !reselect && !!published?.invoke_id && evidenceCalls.has(published.invoke_id);
    const testTargets = [...new Set([...input.testTargets ?? [],
      ...strings(response(authors.at(-1)?.output)?.test_targets).filter(file => input.canTest?.(file))])];
    let toolFeedback: WorkUnitToolObservation[] = [];
    if (input.direct && (prior || !input.allowAuthor)) {
      for (const operation of input.requestedTools) {
        if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        if (stopped()) return pause('原请求已取消或明示时限已到；保留实际检查结果。');
        toolFeedback.push(await input.runTool({ operation, ...(operation === 'ut' ? { test_targets: testTargets } : {}) },
          candidate, `${authors.at(-1)?.invokeId ?? 'direct'}-${operation}`));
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
      const material = { candidate_sha256: candidate, required_operations: input.requestedTools, expectations };
      const pick = () => calls().filter(call => call.material && 'tools' in call.material && !call.material.tools.length
        && (!reselect || call.index > evidenceIndex)).at(-1);
      const oldTools = reselect && lastJudgment.material && 'tools' in lastJudgment.material ? lastJudgment.material.tools : [];
      const reusable = oldTools.filter(tool => tool.successful && workUnitToolCurrent(input.projectRoot, input.frameworkRoot, tool));
      const reusableOperations = new Set(reusable.map(tool => tool.operation));
      const withTargets = (operation: WorkUnitToolOperation) => operation.operation === 'ut' && !operation.test_targets?.length
        ? { ...operation, test_targets: testTargets } : operation;
      let selected = pick();
      if (!selected) {
        const result = await input.invoke(CONSTRUCTION_VERIFIER,
          verifierPrompt(input, candidate, expectations, undefined, reselect ? missingResults : undefined, reusable), { ...material, tools: [] });
        if (result.handoff) return { status: 'handoff', detail: '已保存当前候选的独立核验请求。' };
        if (!result.ok) return pause(result.detail);
        selected = pick();
        if (!selected) return pause('独立取证操作没有可信的交回原件。');
      }
      const operations = selectedTools(response(selected.output)?.tools, input.requestedTools.filter(operation => !reusableOperations.has(operation)));
      const tools: WorkUnitToolObservation[] = [...reusable];
      for (const [index, operation] of operations.entries()) {
        if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
        if (stopped()) return pause('原请求已取消或明示时限已到；保留已经取得的正式原件。');
        const selectedOperation = withTargets(operation);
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
        const finished = () => calls().find(call => call.index > selected.index && call.material && 'tools' in call.material
          && stableStringify(call.material.tools) === stableStringify(tools));
        let final = finished();
        if (!final) {
          if (input.yieldAtBoundary?.()) return { status: 'transferred', detail: '原工作单元已在安全边界移交。' };
          const result = await input.invoke(CONSTRUCTION_VERIFIER, verifierPrompt(input, candidate, expectations, tools,
            reselect ? missingResults : undefined), { ...material, tools });
          if (result.handoff) return { status: 'handoff', detail: '已保存真实工具原件及独立终验请求。' };
          if (!result.ok) return pause(result.detail);
          final = finished();
          if (!final) return pause('独立终验没有可信的交回原件。');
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
      continue;
    }
    const cannot = authors.flatMap(call => {
      const previous = call.material as AuthorInput;
      return rows(response(call.output)?.cannot_continue).flatMap(item => {
        const entry = typeof item.expectation === 'number' ? previous.feedback[item.expectation] : undefined;
        const attempted = text(item.attempted), reason = text(item.reason);
        const ref = text(item.design_ref);
        const localDesign = item.responsibility === 'local_design';
        const previousDesign = ref ? previous.design_bases?.[ref] : undefined;
        const currentDesign = ref ? input.designBases?.[ref] : undefined;
        const designChanged = !!previousDesign && previousDesign !== currentDesign;
        const design = !!localDesign && !!currentDesign && !designChanged && !!previousDesign;
        const now = entry && feedback.find(result => stableStringify(result.expectation) === stableStringify(entry.expectation));
        const sameAuthority = previous.authority_basis === input.authorityBasis;
        const sameObservation = entry && now && stableStringify(decisionFacts(input.projectRoot, entry)) === stableStringify(decisionFacts(input.projectRoot, now));
        return entry && now && attempted && reason && sameAuthority && (localDesign ? !designChanged : item.responsibility === 'authorization' || sameObservation)
          ? [{ result: now, attempted, reason, ref: design ? ref : undefined }] : [];
      });
    });
    const repairs = feedback.filter(result => (result.status === 'counterexample' || result.author_action === true)
      && !cannot.some(item => stableStringify(item.result.expectation) === stableStringify(result.expectation)));
    const design = input.allowRepair ? [...new Map(cannot.flatMap(item => item.ref
      ? [[stableStringify([item.result.expectation, item.ref]), { ...item, ref: item.ref }] as const] : [])).values()] : [];
    if (saved && (!input.allowRepair || !repairs.length)) {
      const detail = [resultText(feedback, missing), ...cannot.map(item => `${item.result.expectation.action}：${item.attempted}；${item.reason}`)].filter(Boolean).join('\n');
      return { ...pause(detail || current?.reasons.join('；') || '当前缺独立证据或已无获准的可执行动作。'), ...(design.length ? { design } : {}) };
    }
    if (!input.allowAuthor) return pause(resultText(feedback, missing) || '当前请求尚无施工授权。');
    const decisions = stableStringify({ results: feedback.map(item => decisionFacts(input.projectRoot, item)), missing,
      tools: toolFeedback.map(tool => toolDecisionFacts(input.projectRoot, tool)), authority: input.authorityBasis });
    const noProgress = (prior?.feedback.length || prior?.tool_feedback?.length) && prior?.decisions === decisions ? prior.no_progress + 1 : 0;
    if (noProgress >= 2) return { ...pause(`连续两次获准行动后实际交回，当前结果无决策变化。\n${resultText(feedback, missing)}`, true),
      ...(design.length ? { design } : {}) };
    const material = { candidate_sha256: candidate, feedback: repairs, tool_feedback: toolFeedback,
      authority_basis: input.authorityBasis, design_bases: input.designBases, no_progress: noProgress, decisions };
    const prompt = [`继续原工作单元 ${input.feature} 的专用会话。当前候选 ${candidate}。`, input.source, input.design, input.writeScope,
      `独立预期和关闭条件：\n${JSON.stringify(expectations)}`,
      ...repairs.map((result, index) => `反馈 ${index}\n${resultText([{ ...result, evidence: feedbackOriginals(input, result) }])}`),
      ...toolFeedback.map(tool => `实际检查须处理 ${tool.operation}：${tool.detail}。原件 ${tool.evidence.map(item => item.path).join('、')}。以当前候选上相同检查通过作为关闭条件。`),
      ...(cannot.length ? [`保留已报告无法继续的事项，处理其它获准工作：\n${JSON.stringify(cannot)}`] : []),
      '持续实现、测试及取证。遇到共享设计、扩大范围或敏感动作先报告实际依赖及有权入口。按真实动作交回当前候选。',
      '最终 JSON 可用 test_targets 列当前授权范围内需实际运行的单测文件。cannot_continue 记录具体反馈序号、尝试及原因，形状为 {"expectation":反馈序号,"attempted":"实际尝试","reason":"不能继续的原因"}。本项确须原设计作者局部修订时附 responsibility="local_design" 和正式设计 design_ref；扩大授权附 responsibility="authorization"，由原授权方处理。',
    ].join('\n\n');
    const result = await input.invoke(CONSTRUCTION_AUTHOR, prompt, material);
    if (result.handoff) return { status: 'handoff', detail: '已保存本工作单元的原生作者请求和独立反馈。' };
    if (!result.ok) return pause(result.detail);
  }
}
