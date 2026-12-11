import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { readDesignGoalOrigin } from './automatic-request';
import { stableAddressIndex } from './blueprint-addressing';
import { resolveCurrentScopeSource } from './blueprint-requirement-traceability';
import { blueprintReviewPath } from './blueprint-review-materialization';
import { collectBlueprintReviewInputs } from './blueprint-review-inputs';
import { loadCanonicalBlueprint } from './component-blueprint-path';
import { blueprintRefAddress, type ChangeUnitArtifact } from './change-unit-model';
import { asRecord, asRecords, nonEmptyString, type BlueprintRecord } from './component-blueprint-model';
import { namedRequestPaths, resolveRequirementReferenceImages, resolveRequestSourceFile, REQUIREMENT_DOC_MAX_BYTES } from './request-intake';
import type { InitialDesignGoalManifest } from './goal-manifest';
import { loadAuthoritativeEvents } from './goal-runner-phase';
import { invocationCompleted } from './invocation-completion';
import { createCodexTerminalScanner, extractProviderFinalText, extractProviderSessionId, resolveTerminalEventParser } from './codex-terminal-events';
import { modelMismatchInEvents } from './adapter-model';
import { supportsProviderSessionResume } from './agent-invoke';
import { stableStringify } from './evidence-bytes';
import { acceptedSessionReport, readExecutionRequestOriginal, readHandoffMaterial, readIndependentProcessOutcome, verifiedReadonlyReturn } from './session-execution-handoff';

export const REQUEST_EXPECTATIONS_PHASE = 'initial-design-expectations';
export const DESIGN_COMPARISON_PHASE = 'initial-design-comparison';

export interface IndependentRequestExpectation {
  source_ref: string;
  initial_state: string;
  action: string;
  expected_result: string;
  close_condition: string;
  /** Exact user clauses or identifiable reference-image objects that must each be checked. */
  source_requirements?: string[];
  /** Exact parts of the observation conditions introduced by the independent reader. */
  model_assumptions?: string[];
}

export interface RequestSource {
  source_ref: string;
  sha256?: string;
  text?: string;
  missing?: true;
}

export function requestSourceFiles(projectRoot: string, sources: readonly RequestSource[]): string[] {
  return [...new Set(sources.flatMap(source => {
    const file = source.source_ref.split('#', 1)[0];
    if (source.missing || path.isAbsolute(file)) return [];
    try { return fs.existsSync(resolveRequestSourceFile(projectRoot, file)) ? [file] : []; } catch { return []; }
  }))];
}

export function requestImageInputs(sources: readonly RequestSource[]) {
  return sources.flatMap(source => !source.missing && source.sha256 && /\.(?:png|jpe?g|gif|webp|bmp|svg)$/iu.test(source.source_ref)
    ? [{ path: source.source_ref, sha256: source.sha256.replace(/^sha256:/u, '') }] : []);
}

export interface IndependentRequestExpectations {
  items: IndependentRequestExpectation[];
  interpretations: string[];
  sources: RequestSource[];
  invokeId: string;
  providerSessionId: string;
}

type ExpectationOwner = 'combination' | 'unassigned' | { change_unit_id: string };

export interface IndependentDesignComparison {
  ownership: Array<{ expectation: number; owner: ExpectationOwner }>;
  findings: Array<{ expectation: number; design_ref: string; difference: string; close_condition: string }>;
  invokeId: string;
  providerSessionId?: string;
  corrections?: ExpectationCorrection[];
}

export interface ExpectationCorrection extends IndependentRequestExpectation {
  expectation: number;
  source_anchor: string;
  reason: string;
  remove_model_assumptions?: string[];
  misread_condition?: string;
}

const correctionInstructions = [
  '同一独立方发现原编号判据误读时，可在 corrections 写订正。保留编号，指出具体原句、原图对象（或真实用户裁决）、原口径的错误及新的预期、关闭条件。',
  '文字锚点 source_anchor 逐字引用用户来源，原图锚点写可定位的对象和关系。reason 逐项说明旧判据与来源的差异。候选观察写在 results.actual。',
  'corrections 每项含 expectation（原承诺编号）、source_ref、source_anchor、reason、initial_state、action、expected_result、close_condition。source_requirements 保留已有用户条件并可补录同来源遗漏；remove_model_assumptions 只填最初标明为模型推断、现依原来源可撤回的原样短语。核验时逐项核对保留的用户条件。',
  '若把未标为假设的旧判据误当用户要求，在 misread_condition 原样摘录错读的旧短语。以对应用户原句或原图对象作 source_anchor，列入现行 source_requirements，指出旧句为何与该来源冲突。',
  '首次交回没有 source_requirements 的项，先沿原编号补录原来源条件，并保留原判据原文。补齐后可按来源订正。',
].join('\n');

export const expectationCorrectionInstruction = correctionInstructions;

export function expectationFromCorrection(previous: IndependentRequestExpectation, change: ExpectationCorrection): IndependentRequestExpectation | undefined {
  const { initial_state, action, expected_result, close_condition, remove_model_assumptions: removed = [] } = change;
  const priorRequirements = previous.source_requirements ?? [];
  if (!priorRequirements.length) {
    const sameCriterion = change.source_ref === previous.source_ref && initial_state === previous.initial_state
      && action === previous.action && expected_result === previous.expected_result && close_condition === previous.close_condition;
    return sameCriterion && change.source_requirements?.length && !removed.length && !change.misread_condition
      ? { ...previous, source_requirements: change.source_requirements } : undefined;
  }
  if (change.source_requirements && (priorRequirements.some(requirement => !change.source_requirements?.includes(requirement))
    || change.source_ref !== previous.source_ref)) return;
  const sourceRequirements = change.source_requirements ?? priorRequirements;
  const assumptions = previous.model_assumptions ?? [];
  if (removed.some(item => !assumptions.includes(item) || sourceRequirements.includes(item))) return;
  const retainedAssumptions = assumptions.filter(item => !removed.includes(item));
  if (change.misread_condition && (!sourceRequirements.includes(change.source_anchor)
    || ![previous.initial_state, previous.action, previous.expected_result, previous.close_condition].some(text => text.includes(change.misread_condition!))
    || [initial_state, action, expected_result, close_condition].some(text => text.includes(change.misread_condition!))
    || priorRequirements.some(requirement => requirement.includes(change.misread_condition!)))) return;
  return { source_ref: previous.source_ref, initial_state, action, expected_result, close_condition,
    ...(sourceRequirements.length ? { source_requirements: sourceRequirements } : {}),
    ...(retainedAssumptions.length ? { model_assumptions: retainedAssumptions } : {}) };
}

function sourceAnchor(source: RequestSource, quote: string): boolean {
  return typeof source.text === 'string' ? source.text.includes(quote) : /\.(?:png|jpe?g|gif|webp|bmp|svg)$/iu.test(source.source_ref);
}

function suppliedStrings(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.every(nonEmptyString) ? [...new Set(value.map(item => item.trim()))] : undefined;
}

/** A returned correction must point to the same user originals the independent party received. */
export function readExpectationCorrections(raw: unknown, sources: readonly RequestSource[], numbers: readonly number[]) {
  const changes: ExpectationCorrection[] = [];
  const invalid = new Set<number>();
  const seen = new Set<number>();
  for (const row of asRecords(raw)) {
    if (typeof row.expectation !== 'number' || !numbers.includes(row.expectation)) continue;
    const source = sources.find(item => item.source_ref === row.source_ref && !item.missing && item.sha256);
    const values = [row.source_ref, row.source_anchor, row.reason, row.initial_state, row.action, row.expected_result, row.close_condition]
      .filter(nonEmptyString).map(item => item.trim());
    const [source_ref, source_anchor, reason, initial_state, action, expected_result, close_condition] = values;
    const sourceRequirements = suppliedStrings(row.source_requirements);
    const removed = suppliedStrings(row.remove_model_assumptions);
    const misread = nonEmptyString(row.misread_condition) ? row.misread_condition.trim() : undefined;
    if (seen.has(row.expectation) || !source || values.length !== 7
      || !sourceAnchor(source, source_anchor)
      || row.misread_condition !== undefined && (!misread || source.text?.includes(misread))
      || row.source_requirements !== undefined && (!sourceRequirements || sourceRequirements.some(item => !sourceAnchor(source, item)))
      || row.remove_model_assumptions !== undefined && !removed) invalid.add(row.expectation);
    else changes.push({ expectation: row.expectation, source_ref, source_anchor, reason, initial_state, action, expected_result, close_condition,
      ...(sourceRequirements ? { source_requirements: sourceRequirements } : {}), ...(removed ? { remove_model_assumptions: removed } : {}),
      ...(misread ? { misread_condition: misread } : {}) });
    seen.add(row.expectation);
  }
  return { changes: changes.filter(item => !invalid.has(item.expectation)), invalid };
}

export function applyExpectationCorrections(items: IndependentRequestExpectation[], numbers: readonly number[], changes: readonly ExpectationCorrection[],
  applied: Set<string>): number[] {
  return changes.flatMap(change => {
    const index = numbers.indexOf(change.expectation);
    const replacement = index >= 0 ? expectationFromCorrection(items[index], change) : undefined;
    const basis = JSON.stringify([change.expectation, change.source_ref, change.source_anchor.replace(/\s+/gu, ''),
      Boolean(items[index]?.source_requirements?.length)]);
    if (!replacement || stableStringify(items[index]) === stableStringify(replacement) || applied.has(basis)) return [];
    applied.add(basis);
    items[index] = replacement;
    return [change.expectation];
  });
}

const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const sha = (value: string | Buffer) => 'sha256:' + createHash('sha256').update(value).digest('hex');
const expectationFields = ['initial_state', 'action', 'expected_result', 'close_condition'] as const;

/** Material for the blind instruction is rooted in the request and its actual authorized sources. */
export function independentRequestSources(projectRoot: string, manifest: InitialDesignGoalManifest): RequestSource[] {
  const { initialDesignRequestOptions, readInitialDesignSource } = require('./initial-design-delivery') as typeof import('./initial-design-delivery');
  const { resolveProbeFrameworkRoot } = require('../../repo-layout') as typeof import('../../repo-layout');
  const frameworkRoot = resolveProbeFrameworkRoot(projectRoot);
  const origin = readDesignGoalOrigin(projectRoot, initialDesignRequestOptions(projectRoot, frameworkRoot, manifest).originRequest);
  const prepared = readInitialDesignSource(projectRoot, frameworkRoot, manifest);
  if (prepared?.originGap) throw new Error(prepared.originGap);
  const requirement = manifest.requirement ?? '';
  const original = origin.reference + '#requirement';
  const sources = new Map<string, RequestSource>();
  const addText = (source_ref: string, text: string) => sources.set(source_ref, { source_ref, sha256: sha(text), text });
  const intake = prepared?.intake;
  if (!intake) addText(original, requirement);
  if (intake) for (const user of intake.user_messages ?? [intake.user]) addText('native:' + intake.session_id + '#' + user.id, user.text);
  for (const control of origin.controls) if (control.user) addText('accepted-user:' + control.user.sha256, control.user.text);
  const userText = [...sources.values()].map(source => source.text).filter(Boolean).join('\n');
  const named = new Set<string>();
  const namedText: string[] = [];
  const excluded = new Set<string>();
  const textExtension = /\.(?:md|txt|rst|adoc|ya?ml|json)$/i;
  const siblingSources: string[] = [];
  for (const [source_ref, { file, role }] of namedRequestPaths(projectRoot, userText)) {
    if (role === 'excluded') {
      excluded.add(source_ref);
      continue;
    }
    named.add(source_ref);
    const textInput = role === 'source' && textExtension.test(file);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat?.isFile() && textInput) namedText.push(source_ref);
    else if (!stat && (textInput || /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(file))) {
      sources.set(source_ref, { source_ref, missing: true });
    }
    // A document the user named as a source brings its one-level sibling images, whatever the wording and however the run was started.
    if (textInput && stat?.isFile()) siblingSources.push(file);
  }
  const externalDir = prepared?.externalSource?.materialization && path.posix.dirname(prepared.externalSource.materialization);
  // A front-door source survives a second natural-language parse when the user's own words still name it.
  const primary = (ref: string) => named.has(ref.split('#', 1)[0]) || userText.includes(ref.split('#', 1)[0])
    || Boolean(externalDir && ref.startsWith(externalDir + '/'));
  const registered = (manifest.requirement_source_files ?? []).filter(ref => !intake || primary(ref));
  const refs = [...registered,
    ...(prepared?.sourceRefs ?? []).filter(ref => !intake || ref !== original && primary(ref)),
    ...(prepared?.materialSources ?? []), ...namedText];
  // A registered source brings its sibling images here as it does for the design author, so both read the same pictures.
  for (const ref of registered) if (!excluded.has(ref.split('#', 1)[0])) siblingSources.push(ref.split('#', 1)[0]);
  const images = resolveRequirementReferenceImages(projectRoot, userText, {
    explicitSourcePaths: [...named].map(file => path.resolve(projectRoot, file)), requirementSourceFiles: siblingSources,
  });
  const imageRefs = new Set(images.map(file => relative(projectRoot, file)));
  for (const source_ref of [...refs, ...imageRefs]) {
    if (sources.has(source_ref) || excluded.has(source_ref.split('#', 1)[0])) continue;
    try {
      const file = resolveRequestSourceFile(projectRoot, source_ref);
      const isImage = imageRefs.has(source_ref) || /\.(?:png|jpe?g|gif|webp|bmp|svg)$/iu.test(file);
      const stat = fs.statSync(file);
      if (!stat.isFile() || !isImage && stat.size > REQUIREMENT_DOC_MAX_BYTES) throw new Error('来源不可作为文档读取');
      const fragmentAt = source_ref.indexOf('#');
      const locator = relative(projectRoot, file) + (fragmentAt >= 0 ? source_ref.slice(fragmentAt) : '');
      const { bytes, source_sha256 } = resolveCurrentScopeSource(projectRoot, locator);
      sources.set(source_ref, { source_ref, sha256: source_sha256,
        ...(!isImage && !bytes.includes(0) ? { text: bytes.toString('utf8') } : {}) });
    } catch {
      sources.set(source_ref, { source_ref, missing: true });
    }
  }
  return [...sources.values()];
}

export function independentExpectationsInstruction(sources: RequestSource[]): string {
  return [
    '根据下方原始来源独立推导每项用户承诺的可观察结果。只读指定附件及有明确出处的既有权威。不要查看作者设计、候选、作者自评或旧评审。',
    '逐处对照原文、参考图和裁决中的名称、对象与界面显示。用原生读图工具打开给定参考图。不同读法分别说明动作后的可观察结果、采信读法及依据。引用可见标题原文。没有标题时，以有出处的可见特征定位。',
    '每项写可复现的初态、动作、预期及关闭条件。能单独核对或补证的承诺分开。能直接定位的用户条件在 source_requirements 摘录原话短语，图源写可定位对象和关系。仅用于取证的额外推断可用 model_assumptions 摘录自身判据中的原样短语。',
    '对用户点名参考图的每一屏，把适用的布局和图片取用同时写进预期与关闭条件。写清重要控件的宽窄和相对位置、贴底还是紧跟内容、哪些元素同处一个容器、每行有哪些元素。该有图的位置应有图，工程已有同用途图片时应复用，无可复用资源时允许使用不同图片。图位空缺或已有可用资源却另加重复文件时，该项不满足。',
    '仅从图中读到的颜色（含主色）、文字和状态、形状细节（含圆角）、字重及不影响布局的轻微间距作为建议。用户原话明确要求的行为或文字仍是承诺。只有原话明确要求像素级还原时才设像素级关闭条件。',
    '仅返回 JSON，含 items 数组（每项有 source_ref、initial_state、action、expected_result、close_condition）和 interpretations 字符串数组。source_ref 仅选给定的可读来源。有 missing 附件时说明缺项，保留已有依据的预期。',
    JSON.stringify(sources),
  ].join('\n\n');
}

export function independentNativeFinal(raw: string, adapter: string, model: string | undefined, session: string) {
  const sessions = new Set<string>();
  const scanner = createCodexTerminalScanner({ onRecord(record) {
    const id = extractProviderSessionId(record, adapter);
    if (id) sessions.add(id);
  } }, resolveTerminalEventParser(adapter));
  scanner.push(raw);
  scanner.flush();
  // OpenCode's native text decoder also validates its final stop envelope.
  return sessions.size === 1 && sessions.has(session) && (adapter === 'opencode' || scanner.state().completionObserved) && !modelMismatchInEvents(adapter, model, raw)
    ? extractProviderFinalText(raw, adapter) ?? undefined : undefined;
}

function* independentReturns(projectRoot: string, manifest: InitialDesignGoalManifest, phase: string,
  materialMatches: (segments: readonly unknown[]) => boolean, sourceSession?: string) {
  const runDir = path.resolve(projectRoot, manifest.report_dir);
  try {
    const events = loadAuthoritativeEvents(path.join(runDir, 'events.jsonl'));
    for (const end of [...events].reverse()) {
      if (end.type !== 'agent_invoke_end' || end.phase !== phase || !end.invoke_id) continue;
      const providerSessionId = typeof end.provider_session_id === 'string' && end.provider_session_id;
      if (!providerSessionId || !invocationCompleted({ ...end, exitCode: end.exit_code })
        || events.some(event => event.invoke_id === end.invoke_id && event.type === 'phase_write_violation')) continue;
      const issued = readExecutionRequestOriginal(runDir, end.invoke_id, events);
      const request = issued?.request;
      if (!issued || !request || request.purpose !== 'questioning' || request.context.runId !== manifest.run_id
        || request.context.feature !== manifest.feature || request.context.phase !== phase
        || request.write_boundary?.executionRole !== 'verifier'
        || events.some(event => event.type === 'agent_invoke_end' && event.provider_session_id === providerSessionId && 'purpose' in event && event.purpose === 'author')) continue;
      const segments = request.context.workInput?.material.segments ?? [];
      if (!materialMatches(segments)) continue;
      if (sourceSession && providerSessionId !== sourceSession && supportsProviderSessionResume(request.context.adapter)) {
        const rebuilt = events.some(previous => previous.type === 'agent_invoke_end' && previous.phase === phase
          && previous.invoke_id && 'nativeSessionRebuildReason' in previous && previous.nativeSessionRebuildReason
          && events.indexOf(previous) < events.indexOf(end) && (() => {
            const old = readExecutionRequestOriginal(runDir, previous.invoke_id, events)?.request.context;
            return old?.provider_session_id === sourceSession && materialMatches(old.workInput?.material.segments ?? []);
          })());
        if (!rebuilt) continue;
      }
      const received = acceptedSessionReport(runDir, issued, events);
      let raw: unknown;
      try {
        if (!verifiedReadonlyReturn(runDir, issued, end, events)) continue;
        if (end.handoff_report && received) {
          const archived = readHandoffMaterial<{ draft_outputs?: Record<string, string> }>(runDir, end.handoff_report);
          const stream = archived.draft_outputs?.['agent-events.jsonl'];
          raw = stream && independentNativeFinal(Buffer.from(stream, 'base64').toString('utf8'),
            request.context.adapter, request.context.adapterModel, providerSessionId);
        } else if (!end.handoff_report) {
          const outcome = readIndependentProcessOutcome(runDir, issued, end);
          if (outcome?.ok) raw = outcome.output;
        }
        if (typeof raw !== 'string') continue;
      }
      catch { continue; }
      const record = { providerSessionId, invokeId: end.invoke_id, segments, context: request.context };
      try {
        const output = asRecord(JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/, '$1')));
        yield { ...record, output, ...(output ? {} : { problem: '顶层不是 JSON 对象' }) };
      } catch (error) { yield { ...record, output: undefined, problem: (error as Error).message }; }
    }
  } catch { /* A partial or unverifiable return supplies no independent result. */ }
}

function latestIndependentExpectations(projectRoot: string, manifest: InitialDesignGoalManifest) {
  let sources: RequestSource[];
  try { sources = independentRequestSources(projectRoot, manifest); } catch { return; }
  const instruction = independentExpectationsInstruction(sources);
  const returns = independentReturns(projectRoot, manifest, REQUEST_EXPECTATIONS_PHASE, segments => segments[0] === instruction);
  const returned = returns.next().value;
  if (!returned) return;
  const problems = expectationReadbackProblems(returned.output, sources, returned.problem);
  return { returned, sources, instruction, problems, repeats: () => {
    const issueKey = (issues: readonly string[]) => stableStringify(issues.map(issue => issue.replace(/"[^"\n]*"|'[^'\n]*'/gu, '‹内容›')));
    const key = issueKey(problems);
    return [...returns].some(previous => issueKey(expectationReadbackProblems(previous.output, sources, previous.problem)) === key);
  } };
}

function expectationReadbackProblems(output: Record<string, unknown> | undefined, sources: readonly RequestSource[], problem?: string): string[] {
  if (!output) return [problem ?? '原件未返回 JSON 对象'];
  const problems: string[] = [];
  const rows: unknown[] = Array.isArray(output.items) ? output.items : [];
  if (!rows.length) problems.push('items 须为非空数组');
  if (!Array.isArray(output.interpretations) || !output.interpretations.every(nonEmptyString)) problems.push('interpretations 须为非空字符串数组');
  rows.forEach((row, index) => {
    const item = asRecord(row);
    const blank = expectationFields.filter(field => !nonEmptyString(item?.[field]));
    if (blank.length) problems.push(`items[${index}] 缺 ${blank.join('、')}`);
    const source = sources.find(candidate => candidate.source_ref === item?.source_ref && !candidate.missing);
    if (!source) {
      problems.push(`items[${index}] 的 source_ref ${JSON.stringify(item?.source_ref ?? null)} 不在给定的可读来源内`);
    }
  });
  return problems;
}

/** Why the latest independent expectation return cannot be read back, named item by item. */
export function independentExpectationProblems(projectRoot: string, manifest: InitialDesignGoalManifest) {
  const latest = latestIndependentExpectations(projectRoot, manifest);
  return latest?.problems.length ? { instruction: latest.instruction, problems: latest.problems,
    invokeId: latest.returned.invokeId, providerSessionId: latest.returned.providerSessionId, repeated: latest.repeats() } : undefined;
}

export function readIndependentRequestExpectations(projectRoot: string, manifest: InitialDesignGoalManifest): IndependentRequestExpectations | undefined {
  const latest = latestIndependentExpectations(projectRoot, manifest);
  if (!latest || latest.problems.length) return;
  const { returned: { output, invokeId, providerSessionId }, sources } = latest;
  if (!output) return;
  const items = asRecords(output.items).map(item => {
    const { source_ref, initial_state, action, expected_result, close_condition, source_requirements, model_assumptions } = item;
    const criterion = { source_ref, initial_state, action, expected_result, close_condition } as IndependentRequestExpectation;
    const source = sources.find(candidate => candidate.source_ref === source_ref);
    const claimedRequirements = suppliedStrings(source_requirements);
    // A partly unproven registration stays unanchored. The existing correction path must register sources before changing this criterion.
    const anchored = source && claimedRequirements?.length && claimedRequirements.every(requirement => sourceAnchor(source, requirement))
      ? claimedRequirements : undefined;
    const claimedAssumptions = suppliedStrings(model_assumptions);
    const assumptions = (source_requirements === undefined || anchored) && claimedAssumptions?.every(assumption =>
      !anchored?.includes(assumption) && !source?.text?.includes(assumption)
      && expectationFields.some(field => criterion[field].includes(assumption))) ? claimedAssumptions : undefined;
    return { ...criterion, ...(anchored ? { source_requirements: anchored } : {}), ...(assumptions ? { model_assumptions: assumptions } : {}) };
  });
  return { items, interpretations: output.interpretations as string[], sources, invokeId, providerSessionId };
}

/** Share the exact blueprint addresses and formal unit relationships with the comparison. */
export function independentComparisonMaterial(projectRoot: string, manifest: InitialDesignGoalManifest, expectations: IndependentRequestExpectations) {
  const blueprint = loadCanonicalBlueprint(projectRoot, manifest.feature);
  const inputs = collectBlueprintReviewInputs(projectRoot, blueprint);
  const review = { path: blueprintReviewPath(projectRoot, manifest.feature) };
  if (inputs.hasSourceErrors) return;
  const units = inputs.units.flatMap(unit => unit.binding === 'bound' && !unit.retiredBy && unit.unit && unit.loaded
    ? [unit.unit] : []);
  const basis = { expectations: expectations.invokeId };
  const instruction = [
    '从用户原始来源对照已有预期和同版设计。仅交回影响兑现的矛盾或遗漏，写明设计位置、差距和可观察关闭条件。已有明确归属的工作可继续。',
    '多 CU 时依据真实设计地址、提供项、依赖和可单独验收的边界标明归属。共享契约由提供者证明，组合结果标成 combination。无法定位标成 unassigned 并指出遗漏。',
    '仅返回 JSON。findings 每项含 expectation（原数组从零起算位置）、design_ref、difference、close_condition。ownership 每项含 expectation、owner（combination、unassigned 或 {change_unit_id}）、design_ref；共享契约另给 provide_id；单需求可返回空 ownership。',
    expectationCorrectionInstruction,
    JSON.stringify({ basis, expectations: expectations.items, sources: expectations.sources, interpretations: expectations.interpretations,
      blueprint: relative(projectRoot, blueprint.canonicalPath), review: relative(projectRoot, review.path), units }),
  ].join('\n\n');
  return { instruction, blueprint, review, units, basis };
}

/** Prior rows only fill commitments omitted by a focused comparison. Current CU relations still decide ownership. */
export function resolveIndependentDesignOwnership(count: number, blueprint: BlueprintRecord, units: readonly ChangeUnitArtifact[],
  comparisons: readonly unknown[]): IndependentDesignComparison['ownership'] {
  const addresses = stableAddressIndex(blueprint);
  const records = comparisons.map(asRecords);
  return Array.from({ length: count }, (_, expectation) => {
    const selected = records.map(rows => rows.filter(row => row.expectation === expectation)).find(rows => rows.length) ?? [];
    const claim = selected.length === 1 ? selected[0] : undefined;
    let owner: ExpectationOwner = 'unassigned';
    if (claim?.owner === 'combination' && units.length > 1) owner = 'combination';
    else if (typeof claim?.design_ref === 'string' && addresses.has(claim.design_ref)) {
      const { design_ref } = claim;
      const id = asRecord(claim.owner)?.change_unit_id;
      const matches = units.filter(unit => unit.design_refs.some(ref => blueprintRefAddress(ref) === design_ref));
      const provider = typeof claim.provide_id === 'string' ? matches.find(unit => unit.provides.some(provide => provide.provide_id === claim.provide_id)
        && matches.filter(other => other !== unit).every(other => other.requires.some(requirement =>
          requirement.from_change_unit_id === unit.change_unit_id && requirement.provide_id === claim.provide_id))) : undefined;
      const responsible = provider || (matches.length === 1 && matches[0]);
      if (responsible && responsible.change_unit_id === id) owner = { change_unit_id: responsible.change_unit_id };
    }
    return { expectation, owner };
  });
}

export function readIndependentDesignComparison(projectRoot: string, manifest: InitialDesignGoalManifest): IndependentDesignComparison | undefined {
  const expectations = readIndependentRequestExpectations(projectRoot, manifest);
  if (!expectations) return;
  try {
    const current = independentComparisonMaterial(projectRoot, manifest, expectations);
    if (!current) return;
    const originals = [...independentReturns(projectRoot, manifest, DESIGN_COMPARISON_PHASE, segments =>
      asRecord(segments[1])?.expectations === expectations.invokeId, expectations.providerSessionId)].flatMap(item => item.output ? [{ ...item, output: item.output }] : []);
    const result = originals[0];
    if (!result || !Array.isArray(result.output.findings) || !Array.isArray(result.output.ownership)) return;
    const inRange = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < expectations.items.length;
    const parseFindings = (raw: unknown) => asRecords(raw).flatMap(row => {
      if (!inRange(row.expectation) || !nonEmptyString(row.design_ref) || !nonEmptyString(row.difference) || !nonEmptyString(row.close_condition)) return [];
      return [{ expectation: row.expectation, design_ref: row.design_ref, difference: row.difference, close_condition: row.close_condition }];
    });
    const findings = parseFindings(result.output.findings);
    if (findings.length !== result.output.findings.length) return;
    const scanned = new Set([...findings, ...asRecords(result.output.ownership)].map(row => row.expectation));
    for (const previous of originals.slice(1)) {
      const preserved = parseFindings(previous.output.findings);
      findings.push(...preserved.filter(row => !scanned.has(row.expectation)));
      for (const row of [...preserved, ...asRecords(previous.output.ownership)]) scanned.add(row.expectation);
    }
    const ownership = resolveIndependentDesignOwnership(expectations.items.length, current.blueprint.blueprint, current.units,
      originals.map(original => original.output.ownership));
    const numbers = expectations.items.map((_, index) => index);
    const items = [...expectations.items];
    const applied = new Set<string>();
    const corrections: ExpectationCorrection[] = [];
    for (const original of [...originals].reverse()) {
      const { changes } = readExpectationCorrections(original.output.corrections, expectations.sources, numbers);
      const changed = applyExpectationCorrections(items, numbers, changes, applied);
      corrections.push(...changes.filter(item => changed.includes(item.expectation)));
    }
    if (current.units.length) for (const { expectation, owner } of ownership) {
      if (owner !== 'unassigned' || findings.some(row => row.expectation === expectation)) continue;
      findings.push({ expectation, design_ref: 'blueprint:' + manifest.feature, difference: '原承诺未能归属到一个正式 CU 或父层组合。',
        close_condition: items[expectation].close_condition });
    }
    return { ownership, findings, corrections, invokeId: result.invokeId, providerSessionId: result.providerSessionId };
  } catch { /* Current sources, review and formal CU relationships are all needed for comparison. */ }
}
