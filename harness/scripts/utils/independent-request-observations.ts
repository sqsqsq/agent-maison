import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { readDesignGoalOrigin } from './automatic-request';
import { stableAddressIndex } from './blueprint-addressing';
import { resolveCurrentScopeSource } from './blueprint-requirement-traceability';
import { blueprintReviewPath, loadBlueprintReviewSource } from './blueprint-review-materialization';
import { blueprintRefAddress, type ChangeUnitArtifact } from './change-unit-model';
import { asRecord, asRecords, blueprintAuthorContent, nonEmptyString, type BlueprintRecord } from './component-blueprint-model';
import { requirementPathRefMatches, resolveRequirementReferenceImages } from './fidelity-shared';
import { realProjectPath } from './project-relative-path';
import type { InitialDesignGoalManifest } from './goal-manifest';
import { loadAuthoritativeEvents } from './goal-runner-phase';
import { invocationCompleted } from './invocation-completion';
import { createCodexTerminalScanner, extractProviderFinalText, extractProviderSessionId, resolveTerminalEventParser } from './codex-terminal-events';
import { modelMismatchInEvents } from './adapter-model';
import { supportsProviderSessionResume } from './agent-invoke';
import { stableStringify } from './phase-evidence-manifest';
import { acceptedSessionReport, readExecutionRequestOriginal, readHandoffMaterial, readIndependentProcessOutcome, verifiedReadonlyReturn } from './session-execution-handoff';

export const REQUEST_EXPECTATIONS_PHASE = 'initial-design-expectations';
export const DESIGN_COMPARISON_PHASE = 'initial-design-comparison';

export interface IndependentRequestExpectation {
  source_ref: string;
  initial_state: string;
  action: string;
  expected_result: string;
  close_condition: string;
}

interface RequestSource {
  source_ref: string;
  sha256?: string;
  text?: string;
  missing?: true;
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
  matchesCurrentDesign: boolean;
  invokeId: string;
}

const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const sha = (value: string | Buffer) => 'sha256:' + createHash('sha256').update(value).digest('hex');

type NamedPathRole = 'source' | 'excluded' | 'mentioned';

/** Read roles from the actual user clause. A path can name a source, an output, or neither. */
function namedRequestPaths(projectRoot: string, text: string) {
  const paths = new Map<string, { file: string; role: NamedPathRole }>();
  const token = /(?<![\p{L}\p{N}\p{M}_.:\\/-])(?:(?:[\p{L}\p{N}\p{M}_.-]+[\\/])+[\p{L}\p{N}\p{M}_.-]*|[\p{L}\p{N}\p{M}_.-]*\.[a-z][a-z0-9]*)(?![\p{L}\p{N}\p{M}_.\\/-])/giu;
  for (const clause of text.split(/[。！？；，!?;,\r\n]/u)) {
    let role: NamedPathRole = 'mentioned';
    let lastPathEnd = 0;
    // Prose glued to an anchored features path ("请按doc/features/…") introduces the path; it is not a segment.
    const anchored = requirementPathRefMatches(clause, projectRoot);
    for (const match of clause.matchAll(token)) {
      const end = match.index + match[0].length;
      const anchor = anchored.find(row => row.index >= match.index && row.index < end);
      const start = anchor?.index ?? match.index;
      const named = clause.slice(start, end);
      const introduction = clause.slice(lastPathEnd, start).replace(/[\s`"“]+$/u, '');
      lastPathEnd = end;
      if (/(?:请勿|不要|不得)(?:把|将|使用|参考|依据)?$|(?:输出|写入|保存|归档)(?:到|至|为)?$|\b(?:do not use|write to|save to|output to)$/iu.test(introduction)) role = 'excluded';
      else if (/(?:按(?:照)?|根据|参考|依据|参照)$|\b(?:according to|based on|refer to)$/iu.test(introduction)
        || introduction.endsWith('以') && clause.indexOf('为准', lastPathEnd) >= 0) role = 'source';
      try {
        const exact = realProjectPath(projectRoot, named, '原请求指定来源');
        // Like the shared extraction, glued trailing prose backs off to the real path; a named file keeps its own path.
        const file = anchor && !fs.existsSync(exact) && !/\.[a-z][a-z0-9]*$/i.test(named) ? anchor.file : exact;
        const ref = relative(projectRoot, file);
        if (!paths.has(ref) || role !== 'mentioned') paths.set(ref, { file, role });
      } catch { /* This is not a safe project path. */ }
    }
  }
  return paths;
}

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
  const images = resolveRequirementReferenceImages(projectRoot, manifest.feature, userText, {
    explicitOnly: true, explicitSourcePaths: [...named].map(file => path.resolve(projectRoot, file)), requirementSourceFiles: siblingSources,
  });
  const imageRefs = new Set(images.map(file => relative(projectRoot, file)));
  for (const source_ref of [...refs, ...imageRefs]) {
    if (sources.has(source_ref) || excluded.has(source_ref.split('#', 1)[0])) continue;
    const { bytes, source_sha256 } = resolveCurrentScopeSource(projectRoot, source_ref);
    sources.set(source_ref, { source_ref, sha256: source_sha256,
      ...(!imageRefs.has(source_ref) && !bytes.includes(0) ? { text: bytes.toString('utf8') } : {}) });
  }
  return [...sources.values()];
}

export function independentExpectationsInstruction(sources: RequestSource[]): string {
  return [
    '根据下方原始来源独立推导每项用户承诺的可观察结果。只读指定附件及有明确出处的既有权威。不要查看作者设计、候选、作者自评或旧评审。',
    '逐处对照原文、参考图和裁决中的名称、对象与界面显示。不同读法分别说明动作后的可观察结果、采信读法及依据。引用可见标题原文。没有标题时，以有出处的可见特征定位。',
    '每项写可复现的初态、动作、预期及关闭条件。推断需交代出处。仅请求约束为必需项，改良建议另放。不交测试数据、定位脚本或错误对照。',
    '仅返回 JSON，含 items 数组（每项有 source_ref、initial_state、action、expected_result、close_condition）和 interpretations 字符串数组。source_ref 仅选给定的可读来源。附件标为 missing 时，说明本次缺失并保留已有依据的预期。',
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
      let output;
      try {
        if (!verifiedReadonlyReturn(runDir, issued, end, events)) continue;
        let raw: unknown;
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
        output = asRecord(JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/, '$1')));
      }
      catch { continue; }
      if (output) yield { output, providerSessionId, invokeId: end.invoke_id, segments, context: request.context };
    }
  } catch { /* A partial or unverifiable return supplies no independent result. */ }
}

function latestIndependentExpectations(projectRoot: string, manifest: InitialDesignGoalManifest) {
  let sources: RequestSource[];
  try { sources = independentRequestSources(projectRoot, manifest); } catch { return; }
  const instruction = independentExpectationsInstruction(sources);
  const returned = independentReturns(projectRoot, manifest, REQUEST_EXPECTATIONS_PHASE, segments => segments[0] === instruction).next().value;
  if (!returned) return;
  const { output } = returned;
  const problems: string[] = [];
  const rows: unknown[] = Array.isArray(output.items) ? output.items : [];
  if (!rows.length) problems.push('items 须为非空数组');
  if (!Array.isArray(output.interpretations) || !output.interpretations.every(nonEmptyString)) problems.push('interpretations 须为非空字符串数组');
  rows.forEach((row, index) => {
    const item = asRecord(row);
    const blank = ['initial_state', 'action', 'expected_result', 'close_condition'].filter(field => !nonEmptyString(item?.[field]));
    if (blank.length) problems.push(`items[${index}] 缺 ${blank.join('、')}`);
    if (!sources.some(source => source.source_ref === item?.source_ref && !source.missing)) {
      problems.push(`items[${index}] 的 source_ref ${JSON.stringify(item?.source_ref ?? null)} 不在给定的可读来源内`);
    }
  });
  return { returned, sources, instruction, problems };
}

/** Why the latest independent expectation return cannot be read back, named item by item. */
export function independentExpectationProblems(projectRoot: string, manifest: InitialDesignGoalManifest) {
  const latest = latestIndependentExpectations(projectRoot, manifest);
  return latest?.problems.length ? { instruction: latest.instruction, problems: latest.problems,
    invokeId: latest.returned.invokeId, providerSessionId: latest.returned.providerSessionId } : undefined;
}

export function readIndependentRequestExpectations(projectRoot: string, manifest: InitialDesignGoalManifest): IndependentRequestExpectations | undefined {
  const latest = latestIndependentExpectations(projectRoot, manifest);
  if (!latest || latest.problems.length) return;
  const { returned: { output, invokeId, providerSessionId }, sources } = latest;
  const items = asRecords(output.items).map(({ source_ref, initial_state, action, expected_result, close_condition }) =>
    ({ source_ref, initial_state, action, expected_result, close_condition }) as IndependentRequestExpectation);
  return { items, interpretations: output.interpretations as string[], sources, invokeId, providerSessionId };
}

/** Share the exact blueprint addresses and formal unit relationships with the comparison. */
export function independentComparisonMaterial(projectRoot: string, manifest: InitialDesignGoalManifest, expectations: IndependentRequestExpectations,
  previous?: IndependentDesignComparison) {
  const { loaded: blueprint, inputs, markdown } = loadBlueprintReviewSource(projectRoot, manifest.feature);
  const review = { path: blueprintReviewPath(projectRoot, manifest.feature) };
  if (inputs.hasSourceErrors || !fs.existsSync(review.path) || fs.readFileSync(review.path, 'utf8') !== markdown) return;
  const units = inputs.units.flatMap(unit => unit.binding === 'bound' && !unit.retiredBy && unit.unit && unit.loaded
    ? [{ artifact_sha256: unit.loaded.artifactSha256, ...unit.unit }] : []);
  // The design the author owns is compared; machine-written admission and fingerprints do not make it a different design.
  const basis = { design: sha(stableStringify(blueprintAuthorContent(blueprint.blueprint))), units: units.map(unit => unit.artifact_sha256), expectations: expectations.invokeId };
  const instruction = [
    '对照已经从原始来源固定的预期和同版设计一次。仅交回影响兑现的矛盾或遗漏，写明设计位置、差距和可观察关闭条件。已有明确归属的工作可继续。',
    '多 CU 时依据真实设计地址、提供项、依赖和可单独验收的边界标明归属。共享契约由提供者证明，组合结果标成 combination。无法定位标成 unassigned 并指出遗漏。',
    '仅返回 JSON。findings 每项含 expectation（原数组从零起算位置）、design_ref、difference、close_condition。ownership 每项含 expectation、owner（combination、unassigned 或 {change_unit_id}）、design_ref；共享契约另给 provide_id；单需求可返回空 ownership。',
    ...(previous ? ['本次只复核已有发现及当前改动直接影响的预期与归属。持有原出处的有效归属和发现沿用。'] : []),
    JSON.stringify({ basis, expectations: expectations.items, interpretations: expectations.interpretations,
      blueprint: relative(projectRoot, blueprint.canonicalPath), review: relative(projectRoot, review.path), units,
      ...(previous ? { previous_findings: previous.findings } : {}) }),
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
      asRecord(segments[1])?.expectations === expectations.invokeId, expectations.providerSessionId)];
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
    if (current.units.length) for (const { expectation, owner } of ownership) {
      if (owner !== 'unassigned' || findings.some(row => row.expectation === expectation)) continue;
      findings.push({ expectation, design_ref: 'blueprint:' + manifest.feature, difference: '原承诺未能归属到一个正式 CU 或父层组合。',
        close_condition: expectations.items[expectation].close_condition });
    }
    return { ownership, findings, invokeId: result.invokeId, matchesCurrentDesign: stableStringify(result.segments[1]) === stableStringify(current.basis) };
  } catch { /* Current sources, review and formal CU relationships are all needed for comparison. */ }
}
