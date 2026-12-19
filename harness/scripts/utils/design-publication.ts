import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import * as YAML from 'yaml';
import { prepareDesignRequest, type PreparedDesignRequest } from './automatic-request';
import { componentBlueprintPath, loadCanonicalBlueprint, resolveComponentBlueprintRef } from './component-blueprint-path';
import { asRecord } from './component-blueprint-model';
import { isSmallBlueprintRequest, validateComponentBlueprint } from './component-blueprint-validator';
import { currentScopeItems } from './blueprint-requirement-traceability';
import { validateBlueprintReviewPublication } from './blueprint-host-seams';
import { blueprintReviewPath, materializeBlueprintReview } from './blueprint-review-materialization';
import { isInsideProjectRoot, realProjectPath } from './project-relative-path';
import { DESIGN_PUBLICATION_TIMING, STORY_PUBLICATION_REQUIREMENT_TIMING, resolveDesignExtensionBindings, runDesignExtensionAction } from './design-extension-action';
import { releaseLock, tryAcquireLock } from './goal-run-lock';
import { capturePhaseInvocationSnapshot, diffPhaseInvocationSnapshots } from './phase-write-boundary';
import type { DesignRepairInvocationGuard, DesignRepairInvokeOutcome } from './design-repair-unattended';
import { stableStringify } from './evidence-bytes';
import { selectBlueprintRequestContent } from './blueprint-skill-projection';
import type { RequestIntake } from './request-intake';
import type { ExternalDesignSource } from './design-source-acquisition';
import type { ExtensionBinding } from './types';
import { designIntentHasUnquotedToken } from './request-intake';

export const DESIGN_PUBLICATION_AUTHOR = 'design-publication-author';

type Mode = 'none' | 'local' | 'archive';
type RemoteVersion = { revision: string; sha256: string };
type Document = { path: string; sha256: string };
type Design = { kind: 'compact' | 'full'; revision: number; sha256: string; review_sha256?: string };
type PublicationBasis = { kind: 'trivial' | 'compact' | 'full'; sha256: string; design?: Omit<Design, 'kind'>; acceptance_ids?: string[] };
type RuleReference = { path: string; sha256: string };
interface PublicationDecision {
  input_sha256: string;
  rule: null | { plugin: string; binding: string; version: string; manifest_sha256: string; script_sha256: string; required: boolean; review_required: boolean; reason: string; rule_refs: RuleReference[] };
  mode: Mode;
  review_required: boolean;
  reason?: string;
  unlock_condition?: string;
}

export interface DesignPublicationRequest {
  projectRoot: string;
  frameworkRoot: string;
  blueprintId: string;
  requestFile: string;
  sessionRef?: string;
  deadline?: string;
  signal?: AbortSignal;
  beforeConstruction?: boolean;
}

type Author = (instruction: string, guard: DesignRepairInvocationGuard, deadline?: string) => Promise<DesignRepairInvokeOutcome>;
export type DesignPublicationResult = { status: 'skipped' | 'local' | 'archived' | 'released' | 'handoff' | 'waiting';
  document?: string; receipt?: string; reason?: string; unlock_condition?: string; next_command?: string; wait_kind?: 'external' | 'human' };

interface ArchivePayload {
  locator: string;
  subject_id: string;
  request_file: string;
  basis: PublicationBasis;
  document: Document;
  attachments: { path: string; remote_name: string; sha256: string }[];
  baseline: RemoteVersion;
}

interface PublicationState {
  decision?: PublicationDecision;
  output_root?: string;
  draft?: { basis: string; document: Document };
  pending?: { payload: ArchivePayload; receipt: string; plugin: string; correction?: string };
  success?: NonNullable<PublicationState['pending']>;
  applied_correction?: string;
  construction_released?: { authorization: string };
}

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const equal = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fileData = (file: string) => fs.readFileSync(file);
function remoteVersion(value: unknown): RemoteVersion | undefined {
  const version = asRecord(value);
  if (typeof version?.revision === 'string' && version.revision.trim() && isHash(version.sha256)) {
    return { revision: version.revision, sha256: version.sha256 };
  }
  return undefined;
}

function nextCommand(input: DesignPublicationRequest): string {
  return `npm run check:component-blueprint -- --project-root ${JSON.stringify(input.projectRoot)} --blueprint ${JSON.stringify(input.blueprintId)} --request-file ${JSON.stringify(input.requestFile)} --deliver-publication${input.beforeConstruction ? ' --publication-before-construction' : ''} --json`;
}

function waiting(input: DesignPublicationRequest, reason: string, unlock_condition: string, wait_kind: 'external' | 'human' = 'external'): DesignPublicationResult {
  return { status: 'waiting', reason, unlock_condition, wait_kind, next_command: nextCommand(input) };
}

function readObject(file: string): Record<string, unknown> {
  const record = asRecord(JSON.parse(fs.readFileSync(file, 'utf8')));
  if (!record) throw new Error('本地出版依据格式无效。');
  return record;
}

function publicationRecord(projectRoot: string, requestFile: string): string {
  return realProjectPath(projectRoot, relative(projectRoot, path.join(path.dirname(requestFile), 'publication.json')), '本单出版记录');
}

function readPublicationState(file: string): PublicationState {
  return fs.existsSync(file) ? readObject(file) : {};
}

function readOriginal(input: DesignPublicationRequest) {
  const requestFile = realProjectPath(input.projectRoot, input.requestFile, '原设计请求');
  if (!fs.existsSync(requestFile)) return undefined;
  const carrier = readObject(requestFile);
  if (typeof carrier.design_target === 'string' && carrier.design_target !== relative(input.projectRoot, componentBlueprintPath(input.projectRoot, input.blueprintId))
    || typeof carrier.origin_request === 'string' && readObject(realProjectPath(input.projectRoot, carrier.origin_request, '原 Goal')).feature !== input.blueprintId) {
    throw new Error('本单出版入口与原请求主体不一致。');
  }
  const prepared = prepareDesignRequest({ ...input, sessionRef: undefined, userDeadlineAt: input.deadline, readonly: true });
  if (input.sessionRef && input.sessionRef !== prepared.intake?.session_ref) {
    throw new Error('请先沿本单原请求受理真实用户更正，再续办归档。');
  }
  return { requestFile, prepared, source: prepared.externalSource, intent: prepared.intake?.design_intent };
}

function ruleCandidates(input: Pick<DesignPublicationRequest, 'projectRoot' | 'frameworkRoot'>, prepared: PreparedDesignRequest) {
  const intake = prepared.intake;
  if (!intake || intake.control.exempt || intake.design_intent?.source_only) return [];
  const candidates = resolveDesignExtensionBindings(input.projectRoot, STORY_PUBLICATION_REQUIREMENT_TIMING,
    prepared.externalSource?.plugin_id ?? intake.design_intent?.source?.plugin_id, input.frameworkRoot)
    .filter(binding => binding.selected);
  const named = candidates.filter(binding => (intake.user_messages ?? [intake.user])
    .some(user => designIntentHasUnquotedToken(user.text, binding.ability)));
  return named.length ? named : candidates;
}

export function hasSelectedPublicationRule(input: Pick<DesignPublicationRequest, 'projectRoot' | 'frameworkRoot'>, prepared: PreparedDesignRequest): boolean {
  return ruleCandidates(input, prepared).length > 0;
}

function originalUsers(prepared: PreparedDesignRequest): { id: string; text: string }[] {
  if (prepared.publicationUsers) return prepared.publicationUsers;
  const intake = prepared.intake;
  if (!intake) return [];
  const users = (intake.user_messages ?? [intake.user]).map(({ id, text }) => ({ id, text }));
  const evidence = intake.design_intent?.evidence;
  if (evidence && !users.some(user => user.id === evidence.user_id)) users.push({ id: evidence.user_id, text: evidence.quote });
  return users;
}

function ruleReference(root: string, binding: ExtensionBinding, value: string): RuleReference {
  const [file, ...fragment] = value.split('#');
  const withinPackage = path.resolve(binding.rootDir, file);
  const candidate = isInsideProjectRoot(binding.rootDir, withinPackage) && fs.existsSync(withinPackage)
    ? relative(root, withinPackage) : file;
  const actual = realProjectPath(root, candidate, '项目已采纳的 Story 规则原件');
  if (!fs.statSync(actual).isFile()) throw new Error('Story 规则出处必须是可读文件。');
  return { path: relative(root, actual) + (fragment.length ? '#' + fragment.join('#') : ''), sha256: sha(fileData(actual)) };
}

async function decidePublication(input: DesignPublicationRequest, original: Original, state: PublicationState, candidates: ExtensionBinding[]): Promise<PublicationDecision | undefined> {
  const { prepared, intent, source } = original;
  const intake = prepared.intake;
  if (!intake || intake.control.exempt || intent?.source_only) return undefined;
  const requested = intent?.publication ?? 'unspecified';
  const mode: Mode = requested === 'archive' || requested === 'local' ? requested : 'none';
  const selected = candidates.length === 1 ? candidates[0] : undefined;
  const root = input.projectRoot;
  const fileHashes = (files: string[]) => [...new Set(files)].map(ref => {
    const file = realProjectPath(root, ref.split('#', 1)[0], 'Story 规则输入');
    return [ref, sha(fileData(file))];
  });
  const payload = { project_root: root, request_file: relative(root, original.requestFile), subject_id: input.blueprintId,
    ...(source ? { source: { plugin_id: source.plugin_id, locator: source.locator } } : {}),
    scale: intake.policy.selected, targets: [...new Set(intake.targets)].sort(), ...(intake.control.fixed ? { fixed_scale: intake.control.fixed } : {}),
    intent: { publication: requested, ...(intent?.review_required ? { review_required: true } : {}), ...(intent?.design_only ? { design_only: true } : {}) },
    user_messages: originalUsers(prepared), source_refs: [...new Set([...prepared.sourceRefs, ...prepared.publicationSourceRefs ?? []])], material_sources: prepared.materialSources ?? [] };
  const refHashes = (rule: PublicationDecision['rule']) => rule?.rule_refs.map(ref => {
    try { return { path: ref.path, sha256: sha(fileData(realProjectPath(root, ref.path.split('#', 1)[0], 'Story 规则原件'))) }; }
    catch { return { path: ref.path, sha256: '' }; }
  }) ?? [];
  const bindingKeys = candidates.map(binding => ({ plugin: binding.ability, id: binding.id, enabled: binding.enabled,
    ref: binding.ref, script: binding.absPath && fs.existsSync(binding.absPath) ? sha(fileData(binding.absPath)) : null,
    manifest: fs.existsSync(path.join(binding.rootDir, 'manifest.yaml')) ? sha(fileData(path.join(binding.rootDir, 'manifest.yaml'))) : null }));
  const fingerprint = (refs: RuleReference[]) => sha(stableStringify({ payload, sources: fileHashes([...payload.source_refs, ...payload.material_sources]),
    bindings: bindingKeys, refs }));
  const old = state.decision;
  const inputHash = fingerprint(refHashes(old?.rule ?? null));
  if (old && old.input_sha256 === inputHash && (!old.reason || old.reason.startsWith('本单明确不要稿'))) return old;
  const result: PublicationDecision = { input_sha256: inputHash, mode, review_required: intent?.review_required === true, rule: null };
  const problem = (reason: string, unlock_condition: string): PublicationDecision => ({ ...result,
    // A previously established obligation remains visible during a temporary dependency failure.
    mode: mode === 'none' && old?.mode === 'local' ? 'local' as const : mode, rule: old?.rule ?? null, reason, unlock_condition });
  if (candidates.length > 1) return problem('本单有多个已选 Story 规则提供方。', '沿原请求确认适用的唯一提供方。');
  if (!selected) {
    if (old?.rule?.required || old?.rule?.review_required && mode !== 'none') return problem('此前已经采用的本单交付规则目前不可用。', '恢复已采用的规则或取得本单有权豁免。');
    return result;
  }
  if (!selected.enabled || !selected.absPath) return problem(selected.reason ?? '本单所需 Story 规则不可用。', '恢复宿主已采用的规则后续办原请求。');
  if (source && !intake.control.fixed && intake.policy.selected === 'unknown') return problem('本单外部原件的实际规模尚未核定。', '核对本批来源及真实规模后继续。');
  const resolution = { projectRoot: root, executionRole: 'verifier' as const, protectedRoots: fs.readdirSync(root).filter(name => name !== '.git') };
  const snapshotOptions = { wholeProject: true, ...(prepared.originRequest ? { runtimeExcluded: [path.dirname(path.resolve(root, prepared.originRequest))] } : {}) };
  const before = capturePhaseInvocationSnapshot(resolution, snapshotOptions);
  if (before.failureReason) return problem('本单只读规则的输入范围暂不可核实。', '恢复本单材料可读性后继续。');
  const response = await runDesignExtensionAction(root, selected, payload, { frameworkRoot: input.frameworkRoot,
    deadline: prepared.userDeadlineAt, signal: input.signal });
  const delta = diffPhaseInvocationSnapshots(before, capturePhaseInvocationSnapshot(resolution, snapshotOptions));
  if (delta.kind === 'changed') return problem('本单只读规则实际改变了宿主文件：' + delta.changes.map(change => change.path).join('、'),
    '由规则维护方保全实际变化并恢复本单只读判断能力。');
  if (delta.kind === 'unverifiable') return problem('本单只读规则的实际变化无法核实。', '恢复本单输入范围后续办。');
  if (response.status !== 'success') return problem(response.reason, response.unlock_condition);
  if (typeof response.required !== 'boolean' || typeof response.review_required !== 'boolean'
    || typeof response.reason !== 'string' || !response.reason.trim() || !Array.isArray(response.rule_refs)
    || !response.rule_refs.length || !response.rule_refs.every(ref => typeof ref === 'string' && ref.trim())) {
    return problem('Story 规则结果或出处不完整。', '由扩展维护方修复实际规则的输出后续办。');
  }
  try {
    const refs = response.rule_refs.map(ref => ruleReference(root, selected, ref as string));
    const manifest = fileData(path.join(selected.rootDir, 'manifest.yaml'));
    const version = asRecord(YAML.parse(manifest.toString('utf8')))?.version;
    if (typeof version !== 'string' || !version.trim()) throw new Error('本单规则提供方版本不可核实。');
    result.input_sha256 = fingerprint(refs);
    result.rule = { plugin: selected.ability, binding: selected.id, version, manifest_sha256: sha(manifest), script_sha256: sha(fileData(selected.absPath)), required: response.required,
      review_required: response.review_required, reason: response.reason, rule_refs: refs };
    result.review_required ||= response.review_required;
    if (requested === 'unspecified' && response.required) result.mode = 'local';
    if (requested === 'none' && response.required) {
      result.reason = `本单明确不要稿，与已采用的必交规则冲突：${response.reason}`;
      result.unlock_condition = '沿原请求核实规则出处并取得有权豁免或更正。';
    }
    return result;
  } catch (error) {
    return problem((error as Error).message, '恢复本单规则出处后续办原请求。');
  }
}

async function preparePublicationDecision(input: DesignPublicationRequest, original: Original, state: PublicationState): Promise<{
  original: Original; decision?: PublicationDecision;
}> {
  if (!original.prepared.intake || original.prepared.intake.control.exempt || original.intent?.source_only) return { original };
  const candidates = ruleCandidates(input, original.prepared);
  if (!state.decision && !candidates.length && original.intent?.publication !== 'local'
    && original.intent?.publication !== 'archive' && !original.intent?.review_required) return { original };
  const prepared = preparePublicationOriginal(input, original);
  return { original: prepared, decision: await decidePublication(input, prepared, state, candidates) };
}

export async function prepareDesignPublication(input: DesignPublicationRequest): Promise<void> {
  const original = readOriginal(input);
  if (!original || original.prepared.originGap || !original.prepared.intake) return;
  const stateFile = publicationRecord(input.projectRoot, original.requestFile);
  const lockPath = stateFile + '.lock';
  const lock = tryAcquireLock(lockPath, { run_id: 'publication-' + sha(input.requestFile).slice(0, 16) });
  if (!lock) return;
  try {
    const state = readPublicationState(stateFile);
    const { decision } = await preparePublicationDecision(input, original, state);
    if (decision && !equal(state.decision, decision)) saveState(stateFile, { ...state, decision });
  } finally { releaseLock(lockPath, lock.ownerId); }
}

function selectBindings(input: DesignPublicationRequest, mode: Mode, source?: ExternalDesignSource, provider?: string, prepared?: PreparedDesignRequest) {
  const candidates = resolveDesignExtensionBindings(input.projectRoot, DESIGN_PUBLICATION_TIMING, source?.plugin_id ?? provider, input.frameworkRoot);
  const enabled = candidates.filter(candidate => candidate.enabled && candidate.absPath);
  const knowledge = enabled.filter(candidate => candidate.kind === 'knowledge' && candidate.document);
  const named = !source && !provider && prepared ? knowledge.filter(binding => originalUsers(prepared).some(user => designIntentHasUnquotedToken(user.text, binding.ability))) : [];
  const choices = named.length ? named : knowledge;
  const selected = choices.length === 1 ? choices[0] : undefined;
  const actions = enabled.filter(candidate => candidate.kind === 'action' && candidate.ability === selected?.ability);
  const action = actions.length === 1 ? actions[0] : undefined;
  const ready = !!selected && (mode !== 'archive' || !!action && !!source?.plugin_id && !!source.locator);
  return { action, knowledge: selected, ready,
    problem: candidates.filter(binding => binding.selected && (!binding.enabled || binding.issue)).map(binding => `${binding.ability}:${binding.id} ${binding.reason ?? '资源不可用'}`).join('；') };
}

export function designPublicationSummary(prepared?: PreparedDesignRequest, decision?: PublicationDecision) {
  const intake = prepared?.intake;
  if (!intake) return undefined;
  decision ??= prepared && readPublicationState(path.join(path.dirname(prepared.requestFile), 'publication.json')).decision;
  const intent = intake.design_intent;
  if (intake.control.exempt || intent?.source_only) decision = undefined;
  const mode: Mode = intake.control.exempt || intent?.source_only ? 'none'
    : decision?.mode ?? (intent?.publication === 'local' || intent?.publication === 'archive' ? intent.publication : 'none');
  const source = intent?.source;
  const evidence = intent?.evidence ?? { session_ref: intake.session_ref, user_id: intake.user.id, quote: intake.user.text };
  const subject = source ? `本单 ${source.locator}（${source.plugin_id}）` : '本次无选定外部单';
  const description = mode === 'archive' ? '按请求归档' : mode === 'local' ? '只交付本地 Story' : '当前不归档';
  const endpoint = intent?.source_only ? '取材后结束' : intent?.design_only ? '交付止于设计' : '沿原交付终点';
  const independentOrder = /(?:施工|开工|实现|开发|编码).{0,12}(?:不用|无需|不必|不需要)等(?:待)?.{0,10}(?:归档|回执|读回)|(?:归档|回执).{0,10}(?:并行|不阻塞|不影响).{0,10}(?:施工|开工|开发)/u;
  const dependentOrder = /(?:先|必须|须|等(?:待)?).{0,18}(?:归档|回执|读回).{0,12}(?:再|后|才能|才可).{0,8}(?:施工|开工|实现|开发|编码)|(?:归档|读回).{0,8}(?:后|通过后).{0,8}(?:施工|开工|实现|开发|编码)/u;
  const orderText = [...originalUsers(prepared)].reverse().find(user => independentOrder.test(user.text) || dependentOrder.test(user.text));
  const independent = !!orderText && independentOrder.test(orderText.text);
  return { mode, review_required: decision?.review_required ?? intent?.review_required === true, design_only: intent?.design_only === true, ...(source ? { source } : {}), evidence,
    ...(decision?.rule ? { rule: decision.rule } : {}), ...(decision?.reason ? { reason: decision.reason, unlock_condition: decision.unlock_condition } : {}),
    summary: `${subject}，${description}，${endpoint}，依据原用户消息「${evidence.quote}」。`,
    ...(intent?.construction_waits_for_approval ? { construction_waits_for_approval: true as const } : {}),
    ...(mode === 'archive' && independent ? { construction_independent_of_publication: true as const } : {}) };
}

export function describeDesignPublication(input: DesignPublicationRequest):
  (NonNullable<ReturnType<typeof designPublicationSummary>> & { bindings_ready: boolean; reason?: string; command?: string; construction_command?: string; output_root?: string; document?: string }) | undefined {
  const original = readOriginal(input);
  const state = original && readPublicationState(publicationRecord(input.projectRoot, original.requestFile));
  const selected = designPublicationSummary(original?.prepared, state?.decision);
  if (!original || original.prepared.originGap || !selected) return undefined;
  const construction = selected.mode === 'archive' && !selected.construction_independent_of_publication && !selected.design_only
    ? { construction_command: nextCommand({ ...input, beforeConstruction: true }) } : {};
  if (!state?.decision && hasSelectedPublicationRule(input, original.prepared)) return { ...selected, bindings_ready: false,
    reason: '本单已选择项目 Story 规则，尚需取得有效规则结果。', unlock_condition: '沿原请求准备或续办本单出版决定。', command: nextCommand(input), ...construction };
  if (selected.reason) return { ...selected, bindings_ready: false, command: nextCommand(input), ...construction };
  if (selected.mode === 'none') return { ...selected, bindings_ready: true };
  const selection = selectBindings(input, selected.mode, original.source, state?.decision?.rule?.plugin, original.prepared);
  const output = publicationOutputRoot(input, original, state ?? {});
  return { ...selected, bindings_ready: selection.ready, command: nextCommand(input), ...construction,
    output_root: relative(input.projectRoot, output),
    ...(selection.knowledge?.document ? { document: relative(input.projectRoot, path.resolve(output, selection.knowledge.document)) } : {}),
    ...(!selection.ready ? { reason: selection.problem || (selected.mode === 'local' ? '本单所需的业务写作知识及正文声明不可用。' : '本单所需的同包归档动作和业务写作知识不可用。') } : {}) };
}

export function publicationConstructionReleased(input: DesignPublicationRequest): boolean {
  const original = readOriginal(input);
  if (!original || original.intent?.publication !== 'archive') return false;
  const saved = readPublicationState(publicationRecord(input.projectRoot, original.requestFile)).construction_released;
  return saved?.authorization === archiveAuthority(original.intent);
}

function archiveAuthority(intent: Original['intent']): string | undefined {
  return intent?.publication === 'archive' ? (intent.archive_evidence ?? intent.evidence).session_ref : undefined;
}

export function compactPublicationBound(input: DesignPublicationRequest): boolean {
  try {
    const original = readOriginal(input);
    return !!original && designBasis(input, original, false).design.kind === 'compact';
  } catch { return false; }
}

export function publicationArchivePending(input: DesignPublicationRequest): boolean {
  const file = realProjectPath(input.projectRoot, input.requestFile, '原设计请求');
  return !!readPublicationState(publicationRecord(input.projectRoot, file)).pending;
}

type Original = NonNullable<ReturnType<typeof readOriginal>>;

function preparePublicationOriginal(input: DesignPublicationRequest, original: Original): Original {
  if (original.prepared.publicationSourceRefs?.some(file => !fs.existsSync(realProjectPath(input.projectRoot, file, '本单业务原件')))) {
    prepareDesignRequest({ ...input, sessionRef: undefined, requestFile: relative(input.projectRoot, original.requestFile),
      userDeadlineAt: input.deadline, readonly: false, publicationSources: true });
    const reread = readOriginal(input);
    if (!reread || reread.prepared.originGap) throw new Error('本单真实补充内容尚未准备。');
    return reread;
  }
  return original;
}

function publicationOutputRoot(input: DesignPublicationRequest, original: Original, state: PublicationState): string {
  const featureDir = path.dirname(path.dirname(componentBlueprintPath(input.projectRoot, input.blueprintId)));
  const requestDir = original.prepared.reportDir;
  const proposed = original.prepared.intake?.policy.selected === 'trivial' && !original.prepared.originRequest ? requestDir : featureDir;
  if (!state.output_root) return proposed;
  const retained = realProjectPath(input.projectRoot, state.output_root, '本单 Story 输出根');
  if (retained !== requestDir && retained !== featureDir) throw new Error('本单 Story 输出根与原请求不一致。');
  return retained;
}

function designBasis(input: DesignPublicationRequest, original: Original, writeReview = true) {
  const { projectRoot, blueprintId } = input;
  const loaded = loadCanonicalBlueprint(projectRoot, blueprintId);
  const context = { projectRoot, canonicalPath: loaded.canonicalPath, requestIntake: original.prepared.intake,
    requestSourceItems: original.prepared.currentScopeItems, requestExternalSource: Boolean(original.source) };
  if (!original.prepared.intake || original.prepared.originGap) throw new Error('本单真实用户或原始需求尚未核实。');
  const compact = isSmallBlueprintRequest(context);
  const errors = validateComponentBlueprint(loaded.blueprint, context)
    .filter(issue => issue.severity === 'BLOCKER');
  if (errors.length) throw new Error(`当前设计尚未通过：${errors.map(issue => issue.id).join('、')}`);
  const revision = Number(loaded.blueprint.revision);
  const design: Design = { kind: compact ? 'compact' : 'full', revision, sha256: loaded.artifactSha256 };
  let acceptanceIds: string[] | undefined;
  if (compact) {
    const binding = asRecord(readObject(original.requestFile).blueprint);
    const resolved = resolveComponentBlueprintRef(projectRoot, binding?.ref, loaded, context);
    const criteria = asRecord(selectBlueprintRequestContent(loaded.blueprint).acceptance)?.criteria;
    const chosen = binding?.acceptance_ids;
    if (resolved.ref.target.kind !== 'blueprint' || resolved.ref.target.id !== blueprintId || !Array.isArray(chosen) || !chosen.length
      || new Set(chosen).size !== chosen.length || !chosen.every(id => typeof id === 'string' && Array.isArray(criteria)
        && criteria.some(item => asRecord(item)?.id === id))) throw new Error('原请求尚未正式绑定当前短蓝图及适用验收条目。');
    acceptanceIds = chosen;
  } else {
    const summary = asRecord(loaded.blueprint.review_summary);
    if (asRecord(summary?.admission)?.status !== 'pass') {
      throw new Error('当前设计尚未准入。');
    }
    if (!context.requestSourceItems.length || context.requestSourceItems.some(item => !currentScopeItems(loaded.blueprint).some(entry =>
      entry.item_id === item.item_id && entry.source_ref === item.source_ref && entry.source_sha256 === item.source_sha256))) {
      throw new Error('当前完整设计未绑定本单原件。');
    }
  }
  const review = blueprintReviewPath(projectRoot, blueprintId);
  if (writeReview) {
    const rebuilt = materializeBlueprintReview(projectRoot, blueprintId, {}, { requireTrustedSources: true });
    if (rebuilt.status === 'failed') throw new Error('同版评审正文尚不可核实。');
  }
  const reviewBytes = fileData(review);
  if (validateBlueprintReviewPublication(reviewBytes.toString('utf8'), projectRoot, blueprintId).length) {
    throw new Error('评审正文与当前蓝图或有效 CU 不一致。');
  }
  design.review_sha256 = sha(reviewBytes);
  return { design, review, acceptanceIds, componentId: String(loaded.blueprint.component_id), blueprintPath: loaded.canonicalPath };
}

function publicationBasis(input: DesignPublicationRequest, original: Original, writeReview = true) {
  const root = input.projectRoot;
  const prepared = original.prepared;
  const requestFile = relative(root, original.requestFile);
  const originalPaths = [...new Set([...prepared.sourceRefs.map(ref => ref.split('#', 1)[0]),
    ...prepared.publicationSourceRefs ?? [], ...original.source?.material_sources ?? [],
    ...(original.source?.materialization ? [original.source.materialization] : [])])];
  const targets = prepared.intake?.targets ?? [];
  const selected = prepared.intake?.policy.selected;
  if (selected === 'trivial' && prepared.intake?.design_intent?.design_only) throw new Error('原请求固定为特别简单，同时明确需要正式设计；须沿原请求澄清。');
  const formal = selected === 'trivial' ? undefined : designBasis(input, original, writeReview);
  const kind = formal?.design.kind ?? 'trivial';
  const sources = [...new Set([requestFile, ...originalPaths, ...(formal ? [relative(root, formal.blueprintPath), relative(root, formal.review)] : [])])];
  const hashInput = (file: string) => {
    const actual = realProjectPath(root, file, 'Story 输入');
    return [file, fs.existsSync(actual) && fs.statSync(actual).isFile() ? sha(fileData(actual)) : null];
  };
  const content = originalPaths.map(file => {
    const item = hashInput(file);
    if (!item[1]) throw new Error(`本单业务原件不可读：${file}`);
    return item;
  });
  const facts = kind === 'trivial' ? { targets: targets.map(hashInput) } : undefined;
  const design = formal && { revision: formal.design.revision, sha256: formal.design.sha256.replace(/^sha256:/, ''), review_sha256: formal.design.review_sha256 };
  const basis: PublicationBasis = { kind, sha256: sha(stableStringify({ content, design, acceptance: formal?.acceptanceIds, facts })),
    ...(design ? { design } : {}), ...(formal?.acceptanceIds ? { acceptance_ids: formal.acceptanceIds } : {}) };
  return { basis, sources: [...new Set([...sources, ...(kind === 'trivial' ? targets : [])])], targets, acceptanceIds: formal?.acceptanceIds };
}

function protectedDocument(input: DesignPublicationRequest, document: string, featureDir: string, otherInputs: string[]): string {
  const root = input.projectRoot;
  const requested = path.resolve(featureDir, document);
  const forbidden = ['blueprint', 'goal-runs', 'context', 'reports', 'sources', 'change-units', 'external-source', 'publication-author'];
  const actual = realProjectPath(root, relative(root, requested), '本单 Story 正文');
  const featureRelative = relative(featureDir, requested);
  if (!isInsideProjectRoot(featureDir, actual) || requested !== actual || !featureRelative.toLowerCase().endsWith('.md')
    || forbidden.includes(featureRelative.split('/')[0].toLowerCase())
    || otherInputs.some(file => path.relative(actual, realProjectPath(root, file, 'Story 输入')) === '')) {
    throw new Error('回传绑定的 document 必须是本需求目录内的独立 Story Markdown 正文。');
  }
  return actual;
}

function documentHash(file: string): string | undefined {
  const info = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!info?.isFile() || info.nlink !== 1) return undefined;
  const bytes = fileData(file);
  return bytes.toString('utf8').trim() ? sha(bytes) : undefined;
}

function saveState(file: string, state: PublicationState) {
  const temporary = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function readReceipt(root: string, pending: NonNullable<PublicationState['pending']>) {
  try {
    const file = realProjectPath(root, pending.receipt, '本单回传回执');
    if (relative(root, file) !== pending.receipt) return undefined;
    const { readback, payload, operation_id, expected_document_sha256 } = readObject(file);
    const version = remoteVersion(readback);
    const actual = asRecord(readback);
    const docSha = asRecord(actual?.document)?.sha256;
    const attachments = actual?.attachments;
    if (!version || !isHash(docSha) || expected_document_sha256 !== docSha
      || !pending.payload.attachments.length && docSha !== pending.payload.document.sha256
      || operation_id !== sha(stableStringify(pending.payload)) || !equal(payload, pending.payload)
      || !Array.isArray(attachments)) return undefined;
    const entries = attachments.map(entry => asRecord(entry));
    if (entries.some(entry => !entry || typeof entry.remote_name !== 'string' || !entry.remote_name || !isHash(entry.sha256))
      || new Set(entries.map(entry => entry!.remote_name)).size !== entries.length) return undefined;
    const normalized = entries.map(entry => ({ remote_name: entry!.remote_name as string, sha256: entry!.sha256 as string }))
      .sort((a, b) => a.remote_name < b.remote_name ? -1 : a.remote_name > b.remote_name ? 1 : 0);
    if (version.sha256 !== sha(stableStringify([docSha, normalized])) || pending.payload.attachments.some(attachment =>
      !normalized.some(item => item.remote_name === attachment.remote_name && item.sha256 === attachment.sha256))) return undefined;
    if (pending.payload.attachments.length && typeof actual?.reference_evidence !== 'string') return undefined;
    return version;
  } catch { return undefined; }
}

function overwriteConfirmation(locator: string, version: RemoteVersion): string {
  return `${locator} 确认归档覆盖远端版本 ${JSON.stringify(version.revision)} SHA-256 ${version.sha256}。`;
}

function revisedBaseline(intent: Original['intent'], baseline: RemoteVersion, consumed?: string): { version: RemoteVersion; correction?: string } {
  const grant = intent?.archive_evidence ?? intent?.evidence;
  if (intent?.archive_override && grant?.user_id !== consumed) {
    return { version: intent.archive_override, correction: grant?.user_id };
  }
  return { version: baseline };
}

export function publicationWriteGuard(input: DesignPublicationRequest, document: string, sources: string[], runtimeDir?: string): DesignRepairInvocationGuard {
  const root = input.projectRoot;
  const write = relative(root, document);
  const resolution = { projectRoot: root, executionRole: 'author' as const,
    protectedRoots: fs.readdirSync(root).filter(name => name !== '.git'), immutableInputPaths: sources,
    domains: [{ owner: DESIGN_PUBLICATION_AUTHOR, kind: 'artifact' as const, match: 'exact' as const, path: write, source: '本单 Story 正文' }] };
  const options = { wholeProject: true, ownedPrefixes: [write], runtimeExcluded: runtimeDir ? [runtimeDir] : [], includeFiles: [write] };
  const pre = capturePhaseInvocationSnapshot(resolution, options);
  return { resolution, options, pre };
}

function checkHandback(outcome: DesignRepairInvokeOutcome, path: string): string | undefined {
  const before = outcome.bindingSnapshot ?? outcome.preSnapshot;
  if (!before || !outcome.postSnapshot) return '缺少写作调用或实际交回的文件依据。';
  const delta = diffPhaseInvocationSnapshots(before, outcome.postSnapshot);
  if (delta.kind === 'unverifiable') return '本次写作范围不可核实。';
  const outside = delta.kind === 'changed' ? delta.changes.filter(change => change.path !== path) : [];
  if (outside.length) return '写作窗口发现本单正文以外的变化：' + outside.map(change => change.path).join('、');
  return undefined;
}

function publicationHandbackReady(outcome: DesignRepairInvokeOutcome): boolean {
  try {
    return asRecord(JSON.parse((outcome.output ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')))?.status === 'ready';
  } catch { return false; }
}

export function reusablePublicationHandback(outcome: DesignRepairInvokeOutcome, guard: DesignRepairInvocationGuard): boolean {
  if (!outcome.ok || !publicationHandbackReady(outcome)) return false;
  const document = guard.options?.ownedPrefixes?.[0];
  if (!document) return false;
  const digest = documentHash(realProjectPath(guard.resolution.projectRoot, document, '本单 Story 正文'));
  return !!digest && guard.pre.entries.find(entry => entry.path === document)?.sha256 === digest
    && outcome.postSnapshot?.entries.find(entry => entry.path === document)?.sha256 === digest;
}

export async function deliverDesignPublication(input: DesignPublicationRequest, authorize: 'construction' | 'closeout' | 'direct', author: Author,
  runtimeDir?: string): Promise<DesignPublicationResult> {
  try {
    const root = fs.realpathSync(input.projectRoot);
    input = { ...input, projectRoot: root };
    const file = realProjectPath(root, input.requestFile, '原设计请求');
    if (!fs.existsSync(file)) return waiting(input, '本单原请求暂不可核实。', '用本单原请求路径继续。', 'human');
    const stateFile = publicationRecord(root, file);
    const lockPath = stateFile + '.lock';
    const lock = tryAcquireLock(lockPath, { run_id: 'publication-' + sha(input.requestFile).slice(0, 16) });
    if (!lock) return waiting(input, '本单已在出版交付中。', '等待本单当前持有者交回后继续。');
    try {
      const state = readPublicationState(stateFile);
      let original = readOriginal(input);
      if (!original?.prepared.intake || original.prepared.originGap) {
        return waiting(input, '本单原请求或真实用户暂不可核实。', '用本单原请求路径及准确原生用户消息继续。', 'human');
      }
      if (authorize === 'construction' && original.intent?.construction_waits_for_approval) {
        return { status: 'waiting', reason: '原用户明确要求先满足批准条件再施工。',
          unlock_condition: '待有权人明确批准本单施工后，沿原请求受理该用户消息，显式设置 construction_waits_for_approval:false，再接回原 Goal。', wait_kind: 'human' };
      }
      input.deadline = original.prepared.userDeadlineAt;
      const assessment = await preparePublicationDecision(input, original, state);
      original = assessment.original;
      const { intent } = original;
      const { decision } = assessment;
      if (decision && !equal(state.decision, decision)) { state.decision = decision; saveState(stateFile, state); }
      if (decision?.reason) return waiting(input, decision.reason, decision.unlock_condition ?? '沿原请求核实本单出版决定。',
        decision.reason.startsWith('本单明确不要稿') || decision.reason.startsWith('本单有多个') ? 'human' : 'external');
      const mode = decision?.mode ?? 'none';
      if (mode === 'none') return { status: 'skipped', reason: '本单没有实际成文义务。' };
      const authorization = archiveAuthority(intent);
      const finish = (result: DesignPublicationResult) => {
        if (authorize === 'construction' && result.status === 'archived' && authorization) {
          state.construction_released = { authorization };
          saveState(stateFile, state);
        }
        return result;
      };
      if (authorize === 'construction' && authorization && state.construction_released?.authorization === authorization) return { status: 'released' };
      if (input.signal?.aborted || input.deadline && !(Date.parse(input.deadline) > Date.now())) {
        return waiting(input, '已到本请求截止或已取消。', '由原入口按本请求授权接续。', 'human');
      }
      const selection = selectBindings(input, mode, original.source, decision?.rule?.plugin, original.prepared);
      const { action, knowledge } = selection;
      if (!selection.ready || !knowledge?.absPath || !knowledge.document) {
        return waiting(input, selection.problem || (mode === 'local' ? '本单业务写作知识或正文声明不可用。' : '本单出版所需的同包动作或写作知识不可用。'),
          mode === 'local' ? '在宿主启用本单提供方的业务写作知识与正文声明。' : '在宿主安装并启用本单提供方的写作知识与回传绑定。');
      }
      const current = publicationBasis(input, original);
      const outputRoot = publicationOutputRoot(input, original, state);
      const requestFile = relative(root, original.requestFile);
      const { source } = original;
      const knowledgePath = relative(root, knowledge.absPath);
      const sources = [...new Set([...current.sources, knowledgePath])];
      const target = protectedDocument(input, knowledge.document, outputRoot, [...sources, relative(root, stateFile)]);
      const documentPath = relative(root, target);
      if (!state.output_root) { state.output_root = relative(root, outputRoot); saveState(stateFile, state); }
      const currentBasis = () => {
        const effective = readOriginal(input);
        if (!effective || effective.prepared.originGap) throw new Error('本单当前原始依据不可核实。');
        const basis = publicationBasis(input, effective, false).basis;
        return sha(stableStringify({ basis, knowledge: sha(fileData(realProjectPath(root, knowledgePath, 'Story 写作知识'))) }));
      };
      const basis = currentBasis();
      if (mode === 'archive' && (state.pending && (state.pending.plugin !== action?.ability || state.pending.payload.locator !== source?.locator)
        || state.success && (state.success.plugin !== action?.ability || state.success.payload.locator !== source?.locator))) {
        return waiting(input, '本单归档目标与已记录的归档不同。', '沿新目标的真实取材与授权发起独立归档。', 'human');
      }
      let lastReadback = mode === 'archive' && state.success ? readReceipt(root, state.success) : undefined;

      const runPending = async (pending: NonNullable<PublicationState['pending']>, recoverOnly: boolean) => {
        let verified = readReceipt(root, pending);
        if (!verified) {
          if (!action) return waiting(input, '本单归档动作不可用。', '恢复本单已采用的归档动作。');
          const revised = readOriginal(input);
          if (!revised || revised.prepared.originGap || revised.intent?.publication !== 'archive' || revised.source?.plugin_id !== action.ability
            || revised.source.locator !== pending.payload.locator || revised.requestFile !== original.requestFile) {
            return waiting(input, '本单当前原话或目标不再授权回传。', '由真实用户确认本单目标及归档意图。', 'human');
          }
          if (input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now()) {
            return waiting(input, '已到本请求截止或已取消。', '由原入口按本请求授权接续。', 'human');
          }
          const currentBinding = selectBindings(input, revised.intent.publication, revised.source, decision?.rule?.plugin);
          if (!currentBinding.ready || currentBinding.action?.absPath !== action.absPath || currentBinding.knowledge?.document !== knowledge.document) {
            return waiting(input, '本单回传绑定已变化。', '核实当前已启用的发布动作后继续。');
          }
          const knownRemote = lastReadback ?? remoteVersion(revised.source.remote_baseline);
          if (!recoverOnly && (documentHash(target) !== pending.payload.document.sha256 || currentBasis() !== basis || !knownRemote
            || !equal(revisedBaseline(revised.intent, knownRemote, state.applied_correction).version, pending.payload.baseline))) {
            return waiting(input, '成文或设计输入已改变。', '重读当前正式设计后继续本单归档。');
          }
          const response = await runDesignExtensionAction(root, action, { ...pending.payload, project_root: root,
            output_root: relative(root, outputRoot), operation_id: sha(stableStringify(pending.payload)), receipt_path: pending.receipt, recover_only: recoverOnly },
          { deadline: input.deadline, signal: input.signal, frameworkRoot: input.frameworkRoot });
          if (response.status !== 'success') {
            if (response.reason === 'not_written' && recoverOnly) {
              if (state.pending === pending) { delete state.pending; saveState(stateFile, state); }
              return undefined;
            }
            const remote = response.reason === 'version_conflict' ? remoteVersion(response.remote_version) : undefined;
            const unlock = remote
              ? `请核对当前远端版本。确需覆盖时，请将下面一行作为真实用户消息回复，再沿本单原入口受理更正。\n${overwriteConfirmation(pending.payload.locator, remote)}`
              : response.unlock_condition;
            return waiting(input, response.reason, unlock, response.reason === 'version_conflict' ? 'human' : 'external');
          }
          verified = response.receipt === pending.receipt ? readReceipt(root, pending) : undefined;
          if (!verified) return waiting(input, '宿主回执未证明本次目标、版本和正文均已读回。', '由宿主适配方按本单实际写入结果恢复脱敏读回回执。');
        }
        state.success = pending;
        lastReadback = verified;
        if (pending.correction) state.applied_correction = pending.correction;
        if (state.pending === pending) delete state.pending;
        saveState(stateFile, state);
        return { status: 'archived' as const, document: pending.payload.document.path, receipt: pending.receipt };
      };

      if (mode === 'archive' && state.success && !lastReadback) {
        const recovered = await runPending(state.success, true);
        if (!recovered || recovered.status === 'waiting') return recovered ?? waiting(input, '上次已确认归档的远端读回尚无法恢复。', '核对原操作的实际远端结果。');
      }
      if (mode === 'archive' && state.pending) {
        const pending = state.pending;
        const carried = await runPending(pending, true);
        if (carried?.status === 'waiting') return carried;
      }

      if (state.draft?.basis !== basis || state.draft.document.path !== documentPath || documentHash(target) !== state.draft.document.sha256) {
        const guard = publicationWriteGuard(input, target, [...sources, relative(root, stateFile)], runtimeDir);
        if (guard.pre.failureReason) return waiting(input, '写作前的授权文件范围不可核实。', '恢复本单材料的可读性后重试。');
        const instruction = [`你是本单专用业务 Story 写作者。唯一可写文件：${documentPath}。正式输入摘要：${basis}。`,
          `先完整读取包的业务写作指引：${knowledgePath}。使用其模板和文体。`,
          `原请求、设计及已核实材料：\n${sources.filter(file => file !== knowledgePath).map(file => '- ' + file).join('\n')}`,
          ...(current.acceptanceIds ? ['本单正式绑定的验收编号：' + current.acceptanceIds.join('、')] : []),
          ...(current.basis.kind === 'trivial' ? [`本单为特别简单的真实修改，无正式蓝图或 CU。核实原话、当前目标${current.targets.length ? '：' + current.targets.join('、') : '及已知文件'}，区分已实现/已验证事实与预期。${authorize === 'construction' ? '施工前只能描述预期。' : '按当前实际目标核实结果；原有正确稿可直接保留。'}`] : []),
          '以本单实际依据与原请求写清业务目标、场景条件、用户可见结果、异常、恢复、验收和必要上线约束。未核完整的信息照实说明。',
          '正文及必需事实确实准备好后，最终回报 JSON {"status":"ready"}。不完整不得这样回报。不可调用外部平台、归档脚本、目标施工或其它委派，不读取凭据，不改设计、来源、配置和回执。'].join('\n\n');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const outcome = await author(instruction, guard, input.deadline);
        if (outcome.handoff) return { status: 'handoff' };
        if (!outcome.ok) return waiting(input, '本单专用写作尚未交回。', '恢复同一写作运输后继续本单交付。');
        const violation = checkHandback(outcome, documentPath);
        if (violation) return waiting(input, violation, '保全现场，由实际写入方恢复本单正文以外的越界写入。', 'human');
        const sha256 = documentHash(target);
        if (!publicationHandbackReady(outcome)) return waiting(input, '本单作者尚未交回明确的成稿结果。', '按当前原请求继续完成正文并交回 ready。');
        if (!sha256 || outcome.postSnapshot?.entries.find(entry => entry.path === documentPath)?.sha256 !== sha256 || currentBasis() !== basis) {
          return waiting(input, '正文缺失或成文期间正式输入变化。', '按当前正式设计重新完成本单写作。');
        }
        state.draft = { basis, document: { path: documentPath, sha256 } };
        saveState(stateFile, state);
      }
      const { document } = state.draft;
      if (decision?.review_required) return waiting(input, '本单当前业务稿尚缺适用独立审读结论。', '接回本单当前正文的独立审读并取得适用结论。');
      if (mode === 'local') return finish({ status: 'local', document: documentPath });
      if (state.success && equal(state.success.payload.document, document) && lastReadback
        && (!intent?.archive_override || (intent.archive_evidence ?? intent.evidence).user_id === state.applied_correction)) {
        return finish({ status: 'archived', document: documentPath, receipt: state.success.receipt });
      }
      const previous = lastReadback ?? remoteVersion(source?.remote_baseline);
      if (!previous || !source?.locator) return waiting(input, '本单取材时的远端版本及字节摘要尚未核实。', '由本单取材或有权人提供获准覆盖的准确远端版本。', 'human');
      const authority = revisedBaseline(intent, previous, state.applied_correction);
      if (!action) return waiting(input, '本单归档动作不可用。', '恢复本单归档动作后续办。');
      const payload: ArchivePayload = { locator: source.locator, subject_id: input.blueprintId,
        request_file: requestFile, basis: current.basis, document, attachments: [], baseline: authority.version };
      const receipt = relative(root, path.join(original.prepared.reportDir, 'publication-' + sha(stableStringify(payload)).slice(0, 24) + '.receipt.json'));
      state.pending = { payload, receipt, plugin: action.ability, ...(authority.correction ? { correction: authority.correction } : {}) };
      saveState(stateFile, state);
      const result = await runPending(state.pending, false);
      return result ? finish(result) : waiting(input, '回传未完成。', '恢复宿主平台，然后继续本单归档。');
    } finally { releaseLock(lockPath, lock.ownerId); }
  } catch (error) {
    return waiting(input, (error as Error).message, '核实本单原请求、设计终点和宿主绑定后继续。');
  }
}
