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
import { isInsideProjectRoot, projectRootDriveSpellings, realProjectPath } from './project-relative-path';
import { resolveDesignExtensionBindings, runDesignExtensionAction } from './design-extension-action';
import { releaseLock, tryAcquireLock } from './goal-run-lock';
import { managedDshPreflightDetail } from './invocation-completion';
import { capturePhaseInvocationSnapshot, diffPhaseInvocationSnapshots, phaseWriteWindows, type PhaseInvocationSnapshot } from './phase-write-boundary';
import type { DesignRepairInvocationGuard, DesignRepairInvokeOutcome } from './design-repair-unattended';
import { stableStringify } from './evidence-bytes';
import { selectBlueprintRequestContent } from './blueprint-skill-projection';
import type { RequestIntake, PublicationReviewReadScope } from './request-intake';
import type { ExternalDesignSource } from './design-source-acquisition';
import { extensionRequirementGaps, loadInstanceExtensions } from '../../extension-loader';
import type { ExtensionBinding } from './types';
import { readExtensionVerifierKnowledge } from './extension-runtime';
import { PROJECT_ENTRY_AT, extensionVerifierKnowledgeOriginals, renderExtensionVerifierKnowledge } from './knowledge-context';
import { factProblem, type CurrentDispositionProblem } from './check-disposition';
import { designIntentHasUnquotedToken, isRequirementReferenceImage, namedRequestPaths, onlyAsksArchiveResult, permitsConstructionWhilePublishing, requestWritePaths, statesRequirement } from './request-intake';
import { publicationOriginalIdentity, type PublicationOriginalIdentity } from './publication-originals';
import { workUnitExtensionControlRoot, workUnitWriteDisposition, type PhaseWriteBoundaryResolution } from './repair-responsibility';
import { collectPublicationDraft, resolvePublicationWriteScope, publicationArchiveFiles, publicationResourceDeclaration, declaredPublicationOutputs, publicationDraftFileIdentities, publicationReadyReply, uncopiedAttachment, PublicationCollectionFinding, type PublicationDraft, type PublicationReadyReply, type PublicationWriteScope } from './publication-artifacts';
import type { ExtensionToolGrant } from './goal-phase-executor';
import type { SessionExecutionRequest } from './session-execution-handoff';
import { currentPublicationResponse, parsePublicationVerdict, publicationEvidenceCurrent, publicationInvocationEvidence, publicationResponseEvidence,
  publicationReviewProjection, publicationReviewObservationIssues,
  type PublicationFeedback, type PublicationFinding, type PublicationInvocationEvidence, type PublicationInvocationOutcome, type PublicationResponse, type PublicationReview, type PublicationVerdict } from './publication-review';
import { parsePublicationDescription, parsePublicationValidationResult, publicationDescriptionMaterial, selectPublicationValidation, publicationValidationMaterial,
  type PublicationDescription, type PublicationValidationState, type PublicationValidationAcceptance } from './publication-validation';
import { consumeCorrectionFailure, currentCorrectionProgress, finishCorrectionCheck, observeCollectorFailure, observeCollectorPass,
  observeValidation, rememberCollectorPass, undisclosedPublicationFiles, type PublicationCorrectionProgress } from './publication-correction-progress';
import type { PublicationReviewAccess } from './publication-review-access';
import { sharedRead, withSharedReads } from './shared-read';
import { archiveOperationId, archiveParts, isConfirmedVersion, readArchiveReceipt, remoteBaseline, remoteVersion, resumableArchive, sameArchive, selectArchive,
  type ArchiveOperation, type ArchivePayload, type ArchiveSelection, type ConfirmedArchiveVersion, type NamedAttachmentCopy, type RemoteBaseline, type RemoteVersion } from './publication-archive';
export type { PublicationFeedback, PublicationFinding, PublicationInvocationOutcome, PublicationResponse, PublicationReview } from './publication-review';

export const DESIGN_PUBLICATION_AUTHOR = 'design-publication-author';
export const DESIGN_PUBLICATION_VERIFIER = 'design-publication-verifier';
const PUBLICATION_REPLY_FORMAT = '最终只交一个完整 JSON 对象。若需先说明，将唯一回报作为空行隔开的完整末段 JSON 或唯一完整末尾 JSON 围栏，之后不附文字。';

type Mode = 'none' | 'local' | 'archive';
type Design = { kind: 'compact' | 'full'; revision: number; sha256: string; review_sha256?: string };
/** sources：现有成果按业务原件核收，本来就不需要正式设计。 */
type PublicationBasis = { kind: 'trivial' | 'compact' | 'full' | 'sources'; sha256: string; design?: Omit<Design, 'kind'>; acceptance_ids?: string[] };
type RuleReference = { path: string; sha256: string };
interface PublicationDecision {
  input_sha256: string;
  rule: null | { plugin: string; binding: string; version: string; manifest_sha256: string; script_sha256: string; required: boolean; review_required: boolean; display_required?: boolean; reason: string; rule_refs: RuleReference[] };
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
  constructionStarted?: true;
  publicationResponse?: PublicationResponse;
  /** Explicit direct delivery, or the actual previous waiting invocation of the resumed original Goal. */
  reviewRestart?: true | string;
  reviewCapability?: () => PublicationReviewAccess['capability'] | undefined;
}

export type PublicationExecutor = (instruction: string, guard: PublicationInvocationGuard, deadline?: string) => Promise<PublicationInvocationOutcome>;
export type DesignPublicationResult = { status: 'skipped' | 'local' | 'archived' | 'handoff' | 'waiting' | 'needs_owner';
  document?: string; receipt?: string; reason?: string; unlock_condition?: string; next_command?: string; wait_kind?: 'external' | 'human';
  request_file?: string; feedback_invoke_id?: string; findings?: PublicationFinding[] };

interface PublicationState {
  decision?: PublicationDecision;
  reference_images?: PublicationOriginalIdentity[];
  output_root?: string;
  /** 交回当前收件的那次办理实际用的成果提供方。 */
  provider?: string;
  draft?: PublicationDraft;
  /** The adopted provider's reading of the current candidate; absent when that provider declares none. */
  description?: PublicationDescription;
  /** received：只读核对后交回清单，没有写稿。 */
  author?: PublicationInvocationEvidence & { received?: true };
  feedback?: StoredPublicationFeedback;
  review?: PublicationReview;
  correction?: PublicationCorrection;
  correction_progress?: PublicationCorrectionProgress;
  validation?: PublicationValidationState;
  pending?: ArchiveOperation<PublicationBasis>;
  success?: ArchiveOperation<PublicationBasis> & { construction_order?: string };
  applied_correction?: string;
  /** 最近一次正式交付成立时签收的正文，以及当时履行的那次受理。之后实物怎么变都不改写它，重新开办才撤下。 */
  delivered?: { user_id: string; document: { path: string; sha256: string } };
}

/** A carried answer retains its original reader/author role even when feedback is forwarded to another role. */
type StoredPublicationFeedback = PublicationFeedback & { response_role?: PublicationFeedback['role']; response_draft_sha256?: string };

interface PublicationCorrection {
  source: 'collector' | 'validator';
  author: PublicationInvocationEvidence;
  scope_sha256: string;
  findings: PublicationFinding[];
  ready?: PublicationReadyReply;
  paused?: true;
}

export interface PublicationInvocationGuard extends DesignRepairInvocationGuard {
  resolution: PhaseWriteBoundaryResolution;
  publicationScope: PublicationWriteScope;
  runtimeDir?: string;
  resumeInvocationId?: string;
}

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const equal = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fileData = (file: string) => fs.readFileSync(file);
function nextCommand(input: DesignPublicationRequest, prepareSource = false): string {
  return `npm run check:component-blueprint -- --project-root ${JSON.stringify(input.projectRoot)} --blueprint ${JSON.stringify(input.blueprintId)} --request-file ${JSON.stringify(input.requestFile)} ${prepareSource ? '--prepare-source' : '--deliver-publication' + (input.beforeConstruction ? ' --publication-before-construction' : '')} --json`;
}

function waiting(input: DesignPublicationRequest, reason: string, unlock_condition: string, wait_kind: 'external' | 'human' = 'external'): DesignPublicationResult {
  return { status: 'waiting', reason, unlock_condition, wait_kind, request_file: input.requestFile, next_command: nextCommand(input) };
}

/** 同一外部目标在另一原请求里的外写还没核清时，本单不新开一次写入。 */
function unsettledElsewhere(input: DesignPublicationRequest, requestFile: string): { reason: string; unlock: string } | undefined {
  const { readExtensionQuery } = require('./extension-read') as typeof import('./extension-read');
  const reply = readExtensionQuery(input.projectRoot, input.frameworkRoot, { kind: 'requests', request_file: requestFile });
  if (reply.status !== 'ok') return { reason: `无法核实同一外部目标有无其它未决外写：${[reply.reason, ...reply.issues?.map(issue => issue.path) ?? []].join(' ')}`, unlock: '恢复所列原请求的读取后沿本单继续。' };
  const others = (reply.data as { items: { request_file: string }[] }).items.slice(1).map(item => item.request_file);
  return others.length ? { reason: `同一外部目标在另一原请求尚有未核清的外写：${others.join('、')}`, unlock: '先沿所列原请求核清实际远端结果，再续办本单归档。' } : undefined;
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

function readOriginal(input: DesignPublicationRequest, publicationReviewScope?: PublicationReviewReadScope) {
  const requestFile = realProjectPath(input.projectRoot, input.requestFile, '原设计请求');
  if (!fs.existsSync(requestFile)) return undefined;
  const carrier = readObject(requestFile);
  if (typeof carrier.design_target === 'string' && carrier.design_target !== relative(input.projectRoot, componentBlueprintPath(input.projectRoot, input.blueprintId))
    || typeof carrier.origin_request === 'string' && readObject(realProjectPath(input.projectRoot, carrier.origin_request, '原 Goal')).feature !== input.blueprintId) {
    throw new Error('本单出版入口与原请求主体不一致。');
  }
  const read = () => prepareDesignRequest({ ...input, sessionRef: undefined, userDeadlineAt: input.deadline, readonly: true, publicationReviewScope });
  const prepared = publicationReviewScope ? read() : sharedRead('publication-source', [input], read);
  if (input.sessionRef && input.sessionRef !== prepared.intake?.session_ref) {
    throw new Error('请先沿本单原请求受理真实用户更正，再续办归档。');
  }
  return { requestFile, prepared, source: prepared.externalSource, intent: prepared.intake?.design_intent,
    sourceFactsChanged: !!prepared.externalSource && !!prepared.intake && !equal(asRecord(carrier.intake_context)?.facts, prepared.intake.facts) };
}

/** 已启用插件给不出的必要判断，作为不可用规则参与同一次选择，不当作本单无需成果。 */
function unavailableRules(input: Pick<DesignPublicationRequest, 'projectRoot' | 'frameworkRoot'>): ExtensionBinding[] {
  const bundle = loadInstanceExtensions(input.projectRoot, undefined, { frameworkRoot: input.frameworkRoot });
  return extensionRequirementGaps(bundle).map(({ ability, binding, reason }) => ({
    ...bundle.bindings.find(item => item.ability === ability && item.id === binding)
      ?? { source: 'installation', ability, id: '', at: 'request.delivery@1', ref: '', rootDir: path.join(bundle.rootDir ?? input.projectRoot, ability), selected: true },
    enabled: false, reason: `插件 ${ability} 当前不能判断本单是否须交付成果：${reason}` }));
}

/** 本单原有选择或用户改选优先，其次是用户点名或同源取材的提供方，最后才是唯一适用者。同一层有多个时全部交回，由上层报冲突。 */
function ruleCandidates(input: Pick<DesignPublicationRequest, 'projectRoot' | 'frameworkRoot'>, prepared: PreparedDesignRequest) {
  const intake = prepared.intake;
  if (!intake || intake.control.exempt || intake.design_intent?.source_only) return [];
  const usable = resolveDesignExtensionBindings(input.projectRoot, 'rule', undefined, input.frameworkRoot).filter(binding => binding.selected);
  const unavailable = unavailableRules(input).filter(gap => !usable.some(binding => binding.ability === gap.ability));
  const candidates = [...usable, ...unavailable];
  const from = (plugin?: string) => plugin ? candidates.filter(binding => binding.ability === plugin) : [];
  const source = prepared.externalSource?.plugin_id ?? intake.design_intent?.source?.plugin_id;
  const adopted = readPublicationState(path.join(path.dirname(prepared.requestFile), 'publication.json')).decision?.rule;
  const chosen = intake.design_intent?.publication_provider ?? (from(source).length && adopted?.plugin !== source ? undefined : adopted?.plugin);
  // 已采用的必交或必审规则不可用时不改用别家，缺口由出版决定报告。
  if (from(chosen).length || adopted && adopted.plugin === chosen && (adopted.required || adopted.review_required)) return from(chosen);
  const named = candidates.filter(binding => (intake.user_messages ?? [intake.user])
    .some(user => !user.answer && designIntentHasUnquotedToken(user.text, binding.ability)));
  return [named, from(source), usable, unavailable.slice(0, 1)].find(tier => tier.length) ?? [];
}

export function hasSelectedPublicationRule(input: Pick<DesignPublicationRequest, 'projectRoot' | 'frameworkRoot'>, prepared: PreparedDesignRequest): boolean {
  return ruleCandidates(input, prepared).length > 0;
}

function originalUsers(prepared: PreparedDesignRequest): { id: string; text: string }[] {
  if (prepared.publicationUsers) return prepared.publicationUsers;
  const intake = prepared.intake;
  if (!intake) return [];
  const users = (intake.user_messages ?? [intake.user]).filter(user => !user.answer).map(({ id, text }) => ({ id, text }));
  const evidence = intake.design_intent?.evidence;
  if (evidence && !users.some(user => user.id === evidence.user_id)) users.push({ id: evidence.user_id, text: evidence.quote });
  return users;
}

function ruleReference(root: string, binding: ExtensionBinding, value: string): RuleReference {
  const [file, ...fragment] = value.split('#');
  const withinPackage = path.resolve(binding.rootDir, file);
  const candidate = isInsideProjectRoot(binding.rootDir, withinPackage) && fs.existsSync(withinPackage)
    ? relative(root, withinPackage) : file;
  const actual = realProjectPath(root, candidate, '项目已采纳的规则原件');
  if (!fs.statSync(actual).isFile()) throw new Error('规则出处必须是可读文件。');
  return { path: relative(root, actual) + (fragment.length ? '#' + fragment.join('#') : ''), sha256: sha(fileData(actual)) };
}

function publicationDecisionInput(input: DesignPublicationRequest, original: Original, candidates: ExtensionBinding[], state: PublicationState) {
  const { prepared, intent, source } = original;
  const intake = prepared.intake!;
  const requested = intent?.publication ?? 'unspecified';
  const root = input.projectRoot;
  const fileHashes = (files: string[]) => [...new Set(files)].map(ref => {
    const file = realProjectPath(root, ref.split('#', 1)[0], '本单规则输入');
    return [ref, sha(fileData(file))];
  });
  const originals = publicationReferenceInputs(input, original, state);
  const publicationIdentities = [...new Map([...originals.identities,
    ...(!prepared.publicationMaterialGap ? source?.publication_sources ?? [] : [])].map(item => [item.path, item.sha256]))];
  const publicationSources = publicationIdentities.map(([file]) => file);
  const payload = { project_root: root, request_file: relative(root, original.requestFile), subject_id: input.blueprintId,
    ...(source ? { source: { plugin_id: source.plugin_id, locator: source.locator } } : {}),
    scale: intake.policy.selected, targets: [...new Set(intake.targets)].sort(), ...(intake.control.fixed ? { fixed_scale: intake.control.fixed } : {}),
    intent: { publication: requested, ...(intent?.review_required ? { review_required: true } : {}), ...(intent?.design_only ? { design_only: true } : {}) },
    user_messages: originalUsers(prepared), source_refs: [...new Set([...prepared.sourceRefs, ...prepared.publicationSourceRefs ?? []])], material_sources: prepared.materialSources ?? [],
    ...(publicationSources.length ? { publication_sources: publicationSources } : {}) };
  const refHashes = (rule: PublicationDecision['rule']) => rule?.rule_refs.map(ref => {
    try { return { path: ref.path, sha256: sha(fileData(realProjectPath(root, ref.path.split('#', 1)[0], '本单规则原件'))) }; }
    catch { return { path: ref.path, sha256: '' }; }
  }) ?? [];
  const bindingKeys = candidates.map(binding => ({ plugin: binding.ability, id: binding.id, enabled: binding.enabled,
    ref: binding.ref, script: binding.absPath && fs.existsSync(binding.absPath) ? sha(fileData(binding.absPath)) : null,
    manifest: fs.existsSync(path.join(binding.rootDir, 'manifest.yaml')) ? sha(fileData(path.join(binding.rootDir, 'manifest.yaml'))) : null }));
  // Only an adopted rule reads the messages themselves. Without one, the accepted intent and business sources carry the decision.
  const dependency = candidates.length ? payload : { ...payload, user_messages: [] };
  const fingerprints = (refs: RuleReference[]) => {
    const sources = [...fileHashes([...payload.source_refs, ...payload.material_sources]), ...publicationIdentities];
    return projectRootDriveSpellings(root).map(project_root => sha(stableStringify({ payload: { ...dependency, project_root }, sources, bindings: bindingKeys, refs })));
  };
  return { requested, payload, fingerprints, refHashes, gap: originals.gap };
}

async function decidePublication(input: DesignPublicationRequest, original: Original, state: PublicationState, candidates: ExtensionBinding[]): Promise<PublicationDecision | undefined> {
  const { prepared, intent, source } = original;
  const intake = prepared.intake;
  if (!intake || intake.control.exempt || intent?.source_only) return undefined;
  const { requested, payload, fingerprints, refHashes, gap } = publicationDecisionInput(input, original, candidates, state);
  const mode: Mode = requested === 'archive' || requested === 'local' ? requested : 'none';
  const selected = candidates.length === 1 ? candidates[0] : undefined;
  const root = input.projectRoot;
  const old = state.decision;
  // A missing publication original is not a new business decision to waive the
  // already adopted obligation. Re-evaluate after the original has been recovered.
  if (old?.mode !== undefined && old.mode !== 'none' && (requested === 'unspecified' || requested === old.mode)
    && gap) return old;
  const inputHashes = fingerprints(refHashes(old?.rule ?? null));
  if (old && inputHashes.includes(old.input_sha256) && (!old.reason || old.reason.startsWith('本单明确不要稿'))) return old;
  const result: PublicationDecision = { input_sha256: inputHashes[0], mode, review_required: intent?.review_required === true, rule: null };
  const problem = (reason: string, unlock_condition: string): PublicationDecision => ({ ...result,
    // A previously established obligation remains visible during a temporary dependency failure.
    mode: mode === 'none' && old?.mode === 'local' ? 'local' as const : mode, rule: old?.rule ?? null, reason, unlock_condition });
  if (candidates.length > 1) return problem('本单有多个已选规则提供方。', '沿原请求确认适用的唯一提供方。');
  if (!selected) {
    if (old?.rule?.required || old?.rule?.review_required && mode !== 'none') return problem('此前已经采用的本单交付规则目前不可用。', '恢复已采用的规则或取得本单有权豁免。');
    return result;
  }
  if (!selected.enabled || !selected.absPath) return problem(selected.reason ?? '本单所需规则不可用。', '恢复宿主已采用的规则后续办原请求。');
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
    || response.display_required !== undefined && typeof response.display_required !== 'boolean'
    || typeof response.reason !== 'string' || !response.reason.trim() || !Array.isArray(response.rule_refs)
    || !response.rule_refs.length || !response.rule_refs.every(ref => typeof ref === 'string' && ref.trim())) {
    return problem('本单规则结果或出处不完整。', '由扩展维护方修复实际规则的输出后续办。');
  }
  try {
    const refs = response.rule_refs.map(ref => ruleReference(root, selected, ref as string));
    const manifest = fileData(path.join(selected.rootDir, 'manifest.yaml'));
    const version = asRecord(YAML.parse(manifest.toString('utf8')))?.version;
    if (typeof version !== 'string' || !version.trim()) throw new Error('本单规则提供方版本不可核实。');
    result.input_sha256 = fingerprints(refs)[0];
    result.rule = { plugin: selected.ability, binding: selected.id, version, manifest_sha256: sha(manifest), script_sha256: sha(fileData(selected.absPath)), required: response.required,
      review_required: response.review_required, ...(typeof response.display_required === 'boolean' ? { display_required: response.display_required } : {}),
      reason: response.reason, rule_refs: refs };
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
    && original.intent?.publication !== 'archive' && !original.intent?.review_required && !original.intent?.preview_only) return { original };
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
    const assessment = await preparePublicationDecision(input, original, state);
    const { decision } = assessment;
    let changed = false;
    if (decision && !equal(state.decision, decision)) { state.decision = decision; changed = true; }
    const prior = assessment.original.prepared.equivalentPublication;
    if (prior && decision?.mode === 'local' && !state.draft && !state.feedback) {
      const priorInput = { projectRoot: input.projectRoot, frameworkRoot: input.frameworkRoot, blueprintId: input.blueprintId,
        requestFile: relative(input.projectRoot, prior.requestFile) };
      const receipt = readPublicationCompletion(priorInput);
      if (receipt.complete && receipt.result?.status === 'local') {
        const previous = readPublicationState(publicationRecord(input.projectRoot, prior.requestFile));
        if (previous.decision?.review_required === decision.review_required && equal(previous.decision.rule, decision.rule)) {
          // Reuse only local evidence. The ordinary current-basis, validation and
          // independent review checks still run for this request before coding.
          const { draft, author, review, validation, description, output_root } = previous;
          Object.assign(state, { draft, author, review, validation, description, output_root });
          changed = true;
        }
      }
    }
    if (decision && decision.mode !== 'none' && retainPublicationReferences(input, assessment.original, state)) changed = true;
    if (publicationNoObligation(assessment.original, state) && state.feedback && !state.feedback.closed) { state.feedback.closed = true; changed = true; }
    const refreshed = () => {
      try { return publicationDraftBasis(input, assessment.original, decision?.mode ?? 'none', decision) !== state.draft?.basis; }
      catch { return false; /* An unreadable source is no newly accepted business input. */ }
    };
    // 沿原请求受理了新的交代或换了来源，就是重新开办。
    if (state.delivered && (!deliveryStands(assessment.original, state) || refreshed())) { delete state.delivered; changed = true; }
    if (changed) saveState(stateFile, state);
  } finally { releaseLock(lockPath, lock.ownerId); }
}

function selectBindings(input: DesignPublicationRequest, mode: Mode, source?: ExternalDesignSource, provider?: string, prepared?: PreparedDesignRequest) {
  const candidates = (['author', 'external_write'] as const).flatMap(purpose => resolveDesignExtensionBindings(input.projectRoot, purpose,
    prepared?.intake?.design_intent?.publication_provider ?? source?.plugin_id ?? provider, input.frameworkRoot));
  const enabled = candidates.filter(candidate => candidate.enabled && candidate.absPath);
  const knowledge = enabled.filter(candidate => candidate.purpose === 'author' && candidate.document);
  const named = !source && !provider && prepared ? knowledge.filter(binding => originalUsers(prepared).some(user => designIntentHasUnquotedToken(user.text, binding.ability))) : [];
  const choices = named.length ? named : knowledge;
  const selected = choices.length === 1 ? choices[0] : undefined;
  const actions = enabled.filter(candidate => candidate.purpose === 'external_write' && candidate.ability === selected?.ability);
  const action = actions.length === 1 ? actions[0] : undefined;
  const ready = !!selected && (mode !== 'archive' || !!action && !!source?.plugin_id && !!source.locator);
  return { action, knowledge: selected, ready,
    publicationBeforeConstruction: selected ? selected.publicationBeforeConstruction === true
      : candidates.some(candidate => candidate.selected && candidate.purpose === 'author' && candidate.publicationBeforeConstruction),
    problem: candidates.filter(binding => binding.selected && (!binding.enabled || binding.issue)).map(binding => `${binding.ability}:${binding.id} ${binding.reason ?? '资源不可用'}`).join('；') };
}

export function designPublicationSummary(prepared?: PreparedDesignRequest, decision?: PublicationDecision) {
  const intake = prepared?.intake;
  if (!intake) return undefined;
  decision ??= prepared && readPublicationState(path.join(path.dirname(prepared.requestFile), 'publication.json')).decision;
  const intent = intake.design_intent;
  if (intake.control.exempt || intent?.source_only) decision = undefined;
  const adopted: Mode = intake.control.exempt || intent?.source_only ? 'none'
    : decision?.mode ?? (intent?.publication === 'local' || intent?.publication === 'archive' ? intent.publication : 'none');
  // 只看初稿也要写稿，但不产生正式成文义务，也不外写。
  const mode: Mode = intent?.preview_only && !intake.control.exempt ? 'local' : adopted;
  const source = intent?.source;
  const evidence = intent?.evidence ?? { session_ref: intake.session_ref, user_id: intake.user.id, quote: intake.user.text };
  const subject = source ? `本单 ${source.locator}（${source.plugin_id}）` : '本次无选定外部单';
  const description = intent?.receive_only ? mode === 'archive' ? '只读核收现有成果后归档' : '只读核收现有成果' : intent?.preview_only ? '只看初稿' : mode === 'archive' ? '按请求归档' : mode === 'local' ? '只交付本地附带成果' : '当前不归档';
  const endpoint = intent?.source_only ? '取材后结束' : intent?.publication_only ? '不含设计和施工' : intent?.preview_only ? '交出初稿后停下，不施工也不外写' : intent?.design_only ? '交付止于设计' : '沿原交付终点';
  return { mode, review_required: decision?.review_required ?? intent?.review_required === true, design_only: intent?.design_only === true, ...(source ? { source } : {}), evidence,
    ...(decision?.rule ? { rule: decision.rule } : {}), ...(decision?.reason ? { reason: decision.reason, unlock_condition: decision.unlock_condition } : {}),
    summary: `${subject}，${description}，${endpoint}，依据原用户消息「${evidence.quote}」。`,
    ...(intent?.receive_only ? { receive_only: true as const } : {}), ...(intent?.publication_only ? { publication_only: true as const } : {}),
    ...(intent?.preview_only ? { preview_only: true as const } : {}), ...(intent?.review_declined ? { review_declined: true as const } : {}),
    ...(intent?.construction_waits_for_approval ? { construction_waits_for_approval: true as const } : {}),
    ...(intent?.publication_waits_for_approval ? { publication_waits_for_approval: true as const } : {}),
    ...(intent?.publication_before_construction ? { publication_before_construction: true as const } : {}),
    ...(intent?.archive_before_construction ? { archive_before_construction: true as const } : {}) };
}

export function describeDesignPublication(input: DesignPublicationRequest):
  (NonNullable<ReturnType<typeof designPublicationSummary>> & { bindings_ready: boolean; plugin_id?: string; reason?: string; command?: string; construction_command?: string; default_before_construction?: true; construction_independent_of_publication?: true; output_root?: string; document?: string; source_notices?: string[] }) | undefined {
  const original = readOriginal(input);
  const state = original && readPublicationState(publicationRecord(input.projectRoot, original.requestFile));
  const summary = designPublicationSummary(original?.prepared, state?.decision);
  if (!original || original.prepared.originGap || !summary) return undefined;
  const undecided = !state?.decision && hasSelectedPublicationRule(input, original.prepared);
  const selection = selectBindings(input, summary.mode, original.source, summary.rule?.plugin, original.prepared);
  const subjects = [input.blueprintId, ...original.source?.locator ? [original.source.locator] : []];
  const independent = permitsConstructionWhilePublishing(originalUsers(original.prepared), subjects, selection.knowledge?.summary, summary.publication_waits_for_approval);
  const selected = { ...summary, ...(independent ? { construction_independent_of_publication: true as const } : {}) };
  const defaultBefore = selection.publicationBeforeConstruction && !independent
    && (selected.mode !== 'none' || !!selected.reason || undecided);
  const construction = !selected.design_only && !selected.preview_only && !selected.publication_only
    && (defaultBefore || (selected.publication_before_construction || selected.archive_before_construction) && selected.mode !== 'none')
    ? { construction_command: nextCommand({ ...input, beforeConstruction: true }), ...(defaultBefore ? { default_before_construction: true as const } : {}) } : {};
  if (undecided) return { ...selected, bindings_ready: false,
    reason: '本单已选择项目规则，尚需取得有效规则结果。', unlock_condition: '沿原请求准备或续办本单出版决定。', command: nextCommand(input), ...construction };
  if (selected.reason) return { ...selected, bindings_ready: false, command: nextCommand(input), ...construction };
  if (selected.mode === 'none') return { ...selected, bindings_ready: true };
  const references = publicationReferenceInputs(input, original, state ?? {});
  if (references.gap) {
    const result = publicationSourceWaiting(input, original, references.gap);
    return { ...selected, bindings_ready: false, command: result.next_command, ...construction,
      reason: result.reason, unlock_condition: result.unlock_condition };
  }
  const output = publicationOutputRoot(input, original, state ?? {});
  return { ...selected, bindings_ready: selection.ready, command: nextCommand(input), ...construction, ...(selection.knowledge ? { plugin_id: selection.knowledge.ability } : {}),
    ...(references.notices.length ? { source_notices: references.notices } : {}),
    output_root: relative(input.projectRoot, output),
    ...(selection.knowledge?.document ? { document: relative(input.projectRoot, path.resolve(output, selection.knowledge.document)) } : {}),
    ...(!selection.ready ? { reason: selection.problem || (selected.mode === 'local' ? '本单所需的业务写作知识及正文声明不可用。' : '本单所需的同包归档动作和业务写作知识不可用。') } : {}) };
}

/** 当前归档授权所在的那句用户原话。 */
const archiveGrant = (intent: Original['intent']) => intent && (intent.archive_evidence ?? intent.evidence);

function archiveAuthority(intent: Original['intent']): string | undefined {
  return intent?.publication === 'archive' ? archiveGrant(intent)!.session_ref : undefined;
}

export function compactPublicationBound(input: DesignPublicationRequest): boolean {
  try {
    const original = readOriginal(input);
    return !!original && designBasis(input, original, false).design.kind === 'compact';
  } catch { return false; }
}

/** 只核用于首次施工放行的同单同授权实际读回。新的先后裁决或新的归档授权须另行核实。 */
function archiveOrderReleased(input: DesignPublicationRequest, original: Original, state: PublicationState): boolean {
  const { success } = state;
  const order = original.intent?.condition_evidence?.archive_before_construction?.session_ref;
  return !!success && !!order && !!original.intent?.archive_before_construction && success.construction_order === order
    && success.authorization === archiveAuthority(original.intent) && matchesArchiveTarget(success, input, original.source)
    && !!readArchiveReceipt(input.projectRoot, success);
}

/** 当前本地签收和开工前置的首次归档读回是各自的事实。 */
export function publicationPrecedesConstruction(input: DesignPublicationRequest, plan: { mode: string; archive_before_construction?: true; default_before_construction?: true; reason?: string }, started: boolean): boolean {
  if (plan.mode === 'none') return !!plan.default_before_construction && !!plan.reason;
  const completion = readPublicationCompletion(input);
  if (!plan.archive_before_construction) return !completion.local_current;
  if (completion.result?.status === 'archived') return false;
  const original = started && readOriginal(input);
  return !original || !archiveOrderReleased(input, original, readPublicationState(publicationRecord(input.projectRoot, original.requestFile)))
    || !completion.local_current;
}

/** 直办原请求已经正式交付，之后没有重新开办。只问归档结果的话不算新的义务。 */
function deliveryStands(original: Original, state: PublicationState): boolean {
  const { delivered, draft } = state;
  const evidence = original.intent?.evidence;
  return !!delivered && !!draft && equal(delivered.document, draft.document) && !state.pending && !state.correction && (!state.feedback || state.feedback.closed === true)
    && !original.intent?.preview_only && !original.intent?.construction_waits_for_approval
    && ((evidence?.user_id ?? original.prepared.intake?.user.id) === delivered.user_id || !!evidence && onlyAsksArchiveResult(evidence.quote));
}

function publicationNoObligation(original: Original, state: PublicationState): boolean {
  const selected = designPublicationSummary(original.prepared, state.decision);
  return selected?.mode === 'none' && !selected.reason;
}

/** An accepted supplemental view belongs to the actual formal files present when it was submitted. */
function publicationResponseDraftIdentity(root: string, draft?: PublicationDraft): string | undefined {
  if (!draft) return undefined;
  try {
    const files = publicationDraftFileIdentities(root, { ...draft, view_paths: [] })
      .map(file => publicationOriginalIdentity(root, file.path));
    return sha(stableStringify({ files, resources: draft.resources.map(({ path, remote_name }) => ({ path, remote_name })),
      editor_sources: draft.editor_sources.map(({ resource, source }) => ({ resource, source })) }));
  } catch { return undefined; }
}

function storePublicationResponse(input: DesignPublicationRequest, state: PublicationState, response: PublicationResponse, stateFile: string,
  options: { pendingOwner?: true } = {}): void {
  const feedback = state.feedback;
  if (!feedback || feedback.feedback_invoke_id !== response.feedback_invoke_id) throw new Error('答复与本单当前未关闭的问题不一致。');
  if (!publicationEvidenceCurrent(input.projectRoot, feedback)) throw new Error('本单实际问题交回原件尚不可核实。');
  let evidence = publicationResponseEvidence(input.projectRoot, response);
  const previous = feedback.response;
  const readerSupplement = feedback.target === 'verifier' && feedback.role === 'verifier';
  const draftIdentity = readerSupplement ? publicationResponseDraftIdentity(input.projectRoot, state.draft) : undefined;
  if (readerSupplement && (feedback.response_role ?? feedback.role) === 'verifier' && previous
    && draftIdentity && feedback.response_draft_sha256 === draftIdentity) {
    // Keep previous still-valid originals only for the same formal draft.
    const retained = (feedback.response_evidence ?? []).filter(item => previous.evidence_refs.includes(item.ref) &&
      !!currentPublicationResponse(input.projectRoot, { ...feedback,
        response: { ...previous, evidence_refs: [item.ref] }, response_evidence: [item] }));
    evidence = [...new Map([...retained, ...evidence].map(item => [item.ref, item])).values()];
    response = { ...response, evidence_refs: evidence.map(item => item.ref) };
  }
  const pendingOwner = options.pendingOwner && feedback.target === 'owner';
  const same = equal(feedback.response, response) && equal(feedback.response_evidence, evidence);
  if (same && (!feedback.response_pending_owner || pendingOwner)) return;
  if (feedback.closed) throw new Error('本单该问题已经关闭，需要沿原请求受理新的实际问题。');
  if (feedback.target === 'owner' && feedback.response && feedback.response.feedback_invoke_id !== feedback.feedback_invoke_id
    && feedback.response.explanation === response.explanation && equal(feedback.response_evidence, evidence)) {
    throw new Error('原作者已收到相同问题的这份说明和原件，尚无新增事实可以继续。');
  }
  feedback.response = { feedback_invoke_id: response.feedback_invoke_id, explanation: response.explanation, evidence_refs: response.evidence_refs };
  feedback.response_evidence = evidence;
  feedback.response_role = feedback.role;
  feedback.response_draft_sha256 = draftIdentity;
  if (pendingOwner) feedback.response_pending_owner = true;
  else delete feedback.response_pending_owner;
  saveState(stateFile, state);
}

/** Read the current original owner's work, never reassign an already answered feedback to that owner. */
export function readPublicationFeedback(input: DesignPublicationRequest, options: { includeAnswered?: boolean } = {}): PublicationFeedback | undefined {
  const original = readOriginal(input);
  if (!original || original.prepared.originGap) return undefined;
  const state = readPublicationState(publicationRecord(input.projectRoot, original.requestFile));
  if (publicationNoObligation(original, state)) return undefined;
  const { feedback } = state;
  if (!feedback || feedback.closed || feedback.target !== 'owner') return undefined;
  if (!publicationEvidenceCurrent(input.projectRoot, feedback)) throw new Error('本单实际问题交回原件尚不可核实。');
  const response = currentPublicationResponse(input.projectRoot, feedback, { includePendingOwner: true });
  if (response && response.feedback_invoke_id !== feedback.feedback_invoke_id) return undefined;
  if (response && !feedback.response_pending_owner && !options.includeAnswered) return undefined;
  return { ...feedback, response, ...(response ? {} : { response_evidence: undefined }) };
}

export async function submitPublicationResponse(input: DesignPublicationRequest, response: PublicationResponse, options: { pendingOwner?: true } = {}): Promise<void> {
  const original = readOriginal(input);
  if (!original || original.prepared.originGap) throw new Error('本单原请求暂不可核实。');
  const stateFile = publicationRecord(input.projectRoot, original.requestFile);
  const lockPath = stateFile + '.lock';
  const lock = tryAcquireLock(lockPath, { run_id: 'publication-' + sha(input.requestFile).slice(0, 16) });
  if (!lock) throw new Error('本单已有出版持有者，沿原请求续办实际交回。');
  try {
    const state = readPublicationState(stateFile);
    if (publicationNoObligation(original, state)) {
      if (state.feedback && !state.feedback.closed) { state.feedback.closed = true; saveState(stateFile, state); }
      return;
    }
    storePublicationResponse(input, state, response, stateFile, options);
  }
  finally { releaseLock(lockPath, lock.ownerId); }
}

type Original = NonNullable<ReturnType<typeof readOriginal>>;

function publicationSourceWaiting(input: DesignPublicationRequest, original: Original, gap: string): DesignPublicationResult {
  const external = !!original.prepared.publicationMaterialGap;
  const prepareSource = external && !original.prepared.originRequest;
  const unlock = prepareSource ? '沿原请求重新取材，恢复已受理出版原件后继续附带成果。'
    : external ? '沿原 Goal 续办，由原请求协调器重新取材后继续附带成果。'
      : '在原请求恢复确切出版原件后续办本单。';
  return { ...waiting(input, gap, unlock), next_command: nextCommand(input, prepareSource) };
}

function publicationOutputDeclarations(input: DesignPublicationRequest, original: Original, state: PublicationState) {
  const candidates = ruleCandidates(input, original.prepared);
  const provider = state.decision?.rule?.plugin ?? (candidates.length === 1 ? candidates[0].ability : undefined);
  const knowledge = selectBindings(input, 'local', original.source, provider, original.prepared).knowledge;
  if (!knowledge?.document) return undefined;
  try { return declaredPublicationOutputs(input.projectRoot, publicationOutputRoot(input, original, state), knowledge); }
  catch { return undefined; /* The actual write-scope resolution remains responsible for invalid declarations. */ }
}

function isDeclaredPublicationOutput(root: string, outputs: ReturnType<typeof publicationOutputDeclarations>, file: string): boolean {
  return !!outputs && [{ path: outputs.document, match: 'exact' }, ...outputs.declarations].some(declaration =>
    declaration.match === 'directory' ? isInsideProjectRoot(path.resolve(root, declaration.path), path.resolve(root, file))
      : path.relative(path.resolve(root, declaration.path), path.resolve(root, file)) === '');
}

/** An actual publication output cannot acquire an independent engineering source role
 * merely because its filename is mentioned or a neighboring image is created.
 * Explicit engineering source files and the user's reference instructions win. */
export function engineeringPublicationOutputExclusion(input: Pick<DesignPublicationRequest, 'projectRoot' | 'frameworkRoot' | 'blueprintId'>, prepared: PreparedDesignRequest | undefined,
  userText: string, engineeringRefs: readonly string[]): (file: string) => boolean {
  if (!prepared?.intake || prepared.originGap) return () => false;
  let outputs: ReturnType<typeof publicationOutputDeclarations>;
  let recorded: string[];
  try {
    const state = readPublicationState(publicationRecord(input.projectRoot, prepared.requestFile));
    const selected = designPublicationSummary(prepared, state.decision);
    if (selected?.mode !== 'local' && selected?.mode !== 'archive') return () => false;
    const original: Original = { requestFile: prepared.requestFile, prepared, source: prepared.externalSource, intent: prepared.intake.design_intent, sourceFactsChanged: false };
    outputs = publicationOutputDeclarations({ ...input, requestFile: prepared.requestFile }, original, state);
    recorded = state.draft ? [state.draft.document.path, ...state.draft.resources.map(resource => resource.path)] : [];
  } catch {
    // An unavailable publication record is not authority to remove engineering sources.
    return () => false;
  }
  if (!outputs && !recorded.length) return () => false;
  const root = input.projectRoot;
  const explicit = [...engineeringRefs.map(ref => ref.split('#', 1)[0]),
    ...[...namedRequestPaths(root, userText, { preserveInputPath: true })]
      .filter(([, value]) => value.role !== 'excluded' && value.explicitReference).map(([ref]) => ref)]
    .map(ref => {
      const requested = path.resolve(root, ref);
      try { return realProjectPath(root, relative(root, requested), '工程用户原件'); }
      catch { return requested; }
    });
  return file => {
    const actual = path.resolve(root, file);
    if (explicit.some(ref => path.relative(ref, actual) === '')) return false;
    return isDeclaredPublicationOutput(root, outputs, file)
      || recorded.some(ref => path.relative(path.resolve(root, ref), actual) === '');
  };
}

function publicationReferenceInputs(input: DesignPublicationRequest, original: Original, state: PublicationState) {
  const root = input.projectRoot;
  const prepared = original.prepared;
  const retained = state.reference_images ?? [];
  const candidates = prepared.publicationReferenceCandidates ?? [];
  const outputs = candidates.some(candidate => !candidate.explicitReference) ? publicationOutputDeclarations(input, original, state) : undefined;
  const paths = new Map(candidates.filter(candidate =>
    candidate.explicitReference || retained.some(source => source.path === candidate.path) || !isDeclaredPublicationOutput(root, outputs, candidate.path))
    .map(candidate => [candidate.path, candidate.required]));
  const actualNamed = namedRequestPaths(root, originalUsers(prepared).map(user => user.text).join('\n'), { preserveInputPath: true });
  for (const source of retained) {
    const named = actualNamed.get(source.path);
    if (named?.role === 'excluded') continue; // A real user has withdrawn that source.
    paths.set(source.path, true);
  }
  const identities: PublicationOriginalIdentity[] = [];
  const remembered: PublicationOriginalIdentity[] = [];
  const gaps: string[] = [];
  const notices: string[] = [];
  if (prepared.publicationMaterialGap) gaps.push(prepared.publicationMaterialGap);
  for (const [file, required] of paths) {
    try {
      // A former source cannot be silently treated as a read input after a
      // current explicit writing restriction or target has changed its role.
      const candidate = candidates.find(candidate => candidate.path === file);
      if (!candidate) {
        throw new Error(`已受理参考图目前不能作为本单出版依据：${file}`);
      }
      const identity = publicationOriginalIdentity(root, file);
      identities.push(identity);
      remembered.push(identity);
      if (!isRequirementReferenceImage(file)) {
        notices.push(`已绑定参考原件 ${file}。如需核其实际图面，须使用获准的可靠查看方式；无法观察时报告实际缺证。`);
      }
    } catch (error) {
      const previous = retained.find(source => source.path === file);
      if (previous) remembered.push(previous);
      (required ? gaps : notices).push((error as Error).message);
    }
  }
  return { identities, remembered, gap: gaps.join('；') || undefined, notices };
}

function retainPublicationReferences(input: DesignPublicationRequest, original: Original, state: PublicationState): boolean {
  const { remembered } = publicationReferenceInputs(input, original, state);
  if (equal(state.reference_images ?? [], remembered)) return false;
  state.reference_images = remembered;
  return true;
}

function preparePublicationOriginal(input: DesignPublicationRequest, original: Original): Original {
  // 直接交付也要先保存本批调研判断，供独审和只读查询按已受理的逐项依据复核。
  if (original.sourceFactsChanged || original.prepared.publicationSourceRefs?.some(file => !fs.existsSync(realProjectPath(input.projectRoot, file, '本单业务原件')))) {
    prepareDesignRequest({ ...input, sessionRef: undefined, requestFile: relative(input.projectRoot, original.requestFile),
      userDeadlineAt: input.deadline, readonly: false, publicationSources: true });
    const reread = readOriginal(input);
    if (!reread || reread.prepared.originGap) throw new Error('本单真实补充内容尚未准备。');
    return reread;
  }
  return original;
}

function publicationOutputRoot(input: DesignPublicationRequest, original: Original, state: PublicationState): string {
  const { projectRoot: root } = input;
  const featureDir = path.dirname(path.dirname(componentBlueprintPath(root, input.blueprintId)));
  const requestDir = original.prepared.reportDir;
  const { publication_only: receipt, original_request: earlier } = original.intent ?? {};
  // 另立核收不搬动成果：沿原请求当时的成果位置，用户点名了主体目录下的现稿就用那里。
  const recorded = receipt && earlier ? readPublicationState(publicationRecord(root, realProjectPath(root, earlier, '现有成果的原请求'))).output_root : undefined;
  const kept = recorded ? realProjectPath(root, recorded, '现有成果的位置') : featureDir;
  const elsewhere = () => [...namedRequestPaths(root, originalUsers(original.prepared).map(user => user.text).join('\n'), { preserveInputPath: true }).keys()]
    .map(file => path.resolve(root, file)).some(file => isInsideProjectRoot(featureDir, file) && !isInsideProjectRoot(kept, file));
  const proposed = receipt ? kept !== featureDir && elsewhere() ? featureDir : kept
    : original.prepared.intake?.policy.selected === 'trivial' && !original.prepared.originRequest ? requestDir : featureDir;
  if (!state.output_root) return proposed;
  const retained = realProjectPath(root, state.output_root, '本单附带成果输出根');
  if (retained !== requestDir && retained !== featureDir && !(receipt && retained === kept)) throw new Error('本单附带成果输出根与原请求不一致。');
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

/** 另立的核收所依据的那份原请求，只读它当时受理的原件和设计绑定。 */
function receivedOriginal(input: DesignPublicationRequest, original: Original): Original | undefined {
  const requestFile = original.intent?.publication_only ? original.intent.original_request : undefined;
  if (!requestFile) return undefined;
  const earlier = readOriginal({ ...input, requestFile, sessionRef: undefined, deadline: undefined });
  if (!earlier || earlier.prepared.originGap) throw new Error(`现有成果的原请求尚不可核实：${requestFile} ${earlier?.prepared.originGap ?? ''}`.trim());
  return earlier;
}

/** 现有成果应有的正式设计。原来确实不需要设计时为空，改按业务原件核收；该有而没有的如实报缺。 */
function receivedDesign(input: DesignPublicationRequest, original: Original, earlier: Original | undefined, writeReview: boolean) {
  const scale = [earlier, original].map(item => item?.prepared.intake?.policy).find(policy => policy && policy.selected !== 'unknown');
  if (!(earlier && scale?.blueprint === 'none') && fs.existsSync(componentBlueprintPath(input.projectRoot, input.blueprintId))) return designBasis(input, earlier ?? original, writeReview);
  if (!scale) throw new Error('现有成果本来是否需要正式设计尚未核定。请按业务原件补齐规模判断后续办。');
  if (scale.blueprint !== 'none') throw new Error('现有成果本应有正式设计，当前没有找到，不能只凭业务原件核收。');
  return undefined;
}

function publicationBasis(input: DesignPublicationRequest, original: Original, writeReview = true,
  references = publicationReferenceInputs(input, original, readPublicationState(publicationRecord(input.projectRoot, original.requestFile)))) {
  const root = input.projectRoot;
  const prepared = original.prepared;
  const signed = prepared.equivalentPublication ?? prepared;
  const requestFile = relative(root, signed.requestFile);
  if (references.gap) throw new Error(references.gap);
  const receipt = prepared.intake?.design_intent?.publication_only === true;
  const earlier = receivedOriginal(input, original);
  const engineering = prepared.equivalentSource?.externalSource ?? original.source;
  const originals = (from: PreparedDesignRequest, source: Original['source']) => [...from.sourceRefs.map(ref => ref.split('#', 1)[0]),
    ...from.publicationSourceRefs ?? [], ...from.materialSources ?? [], ...from.publicationMaterialSources ?? [],
    ...(source?.materialization ? [source.materialization] : [])];
  const originalPaths = [...new Set([...originals(signed, engineering), ...references.identities.map(item => item.path),
    ...(earlier ? originals(earlier.prepared, earlier.source) : [])])];
  const targets = prepared.intake?.targets ?? [];
  const selected = prepared.intake?.policy.selected;
  if (selected === 'trivial' && prepared.intake?.design_intent?.design_only) throw new Error('原请求固定为特别简单，同时明确需要正式设计；须沿原请求澄清。');
  let formal: ReturnType<typeof designBasis> | undefined;
  let undesigned = false;
  if (receipt) formal = receivedDesign(input, original, earlier, writeReview);
  else if (selected !== 'trivial') try { formal = designBasis(input, original, writeReview); } catch (error) {
    // 初稿不等正式设计，也不替用户发起设计；正式成稿仍须有当前设计。
    if (!prepared.intake?.design_intent?.preview_only) throw error;
    undesigned = true;
  }
  const kind = formal?.design.kind ?? (receipt ? 'sources' : 'trivial');
  const sources = [...new Set([relative(root, original.requestFile), requestFile, ...originalPaths, ...(formal ? [relative(root, formal.blueprintPath), relative(root, formal.review)] : [])])];
  const hashInput = (file: string): [string, string | null] => {
    const actual = realProjectPath(root, file, '本单成文输入');
    return [file, fs.existsSync(actual) && fs.statSync(actual).isFile() ? sha(fileData(actual)) : null];
  };
  const content = originalPaths.map(file => {
    const item = hashInput(file);
    if (!item[1]) throw new Error(`本单业务原件不可读：${file}`);
    return item;
  });
  // 授权、催办和“我改好了”只说明要办什么，不说明成果该写什么。
  const commission = prepared.intake?.user.text ?? '';
  const names = [input.blueprintId, original.source?.locator, prepared.intake?.design_intent?.publication_provider].filter((name): name is string => !!name);
  const instruction = (file: string) => {
    if (path.dirname(path.resolve(root, file)) !== prepared.reportDir || !path.basename(file).startsWith('user-')) return false;
    const words = fileData(path.resolve(root, file)).toString('utf8');
    return !prepared.publicationSourceRefs?.includes(file) || !statesRequirement(words, commission, names);
  };
  if (kind === 'sources' && originalPaths.every(instruction)) throw new Error('没有可以用来核对现有成果的业务原件。请由用户指明需求文件、参考图或外部单，或明说成果应当是什么样，例如哪一处必须写成什么。只要求再核一次、同意修改或说明已经改好，都不能代替业务原件。');
  const facts = kind === 'trivial' ? { targets } : kind === 'sources' ? { subject_id: input.blueprintId, original_request: original.intent?.original_request } : undefined;
  const design = formal && { revision: formal.design.revision, sha256: formal.design.sha256.replace(/^sha256:/, ''), review_sha256: formal.design.review_sha256 };
  const basis: PublicationBasis = { kind, sha256: sha(stableStringify({ content, design, acceptance: formal?.acceptanceIds, facts })),
    ...(design ? { design } : {}), ...(formal?.acceptanceIds ? { acceptance_ids: formal.acceptanceIds } : {}) };
  const actualSources = [...new Set([...sources, ...(kind === 'trivial' ? targets : [])])];
  const knownHashes = new Map(content);
  const currentScopeItems = [...new Map([...prepared.currentScopeItems, ...earlier?.prepared.currentScopeItems ?? []].map(item => [item.item_id, item])).values()];
  // The request carrier also records authority and progress. It stays readable and write-protected, while its accepted
  // user words, originals, design and acceptance scope are the content that a finished check or review depends on.
  const sourceIdentities = sources.filter(file => file !== requestFile && file !== relative(root, original.requestFile)).flatMap(file => {
    const hash = knownHashes.has(file) ? knownHashes.get(file) : hashInput(file)[1];
    return hash ? [{ path: file, sha256: hash }] : [];
  });
  // An approval or continuation without business content is not a publication source and must not reopen finished work.
  const accepted = new Set((signed.publicationSourceRefs ?? []).map(file => knownHashes.get(file)));
  const userMessages = originalUsers(signed).filter(user => !signed.publicationSourceRefs || accepted.has(sha(user.text)));
  return { basis, sourceRequestFile: requestFile, sources: actualSources, sourceIdentities, userMessages, targets, acceptanceIds: formal?.acceptanceIds, undesigned, currentScopeItems,
    sourceNotices: [...references.notices, ...(kind === 'sources' ? ['本单只核收现有成果，没有正式设计，也没有验收编号。依据是用户委托和所列业务原件，不足以核对时如实报缺，不推断、不补造。'] : []), ...(undesigned ? ['本单尚无可用的正式设计。按原请求和已核材料写初稿，未确认的范围在稿中写明。'] : [])] };
}
type PublicationCurrent = ReturnType<typeof publicationBasis> & { description?: CurrentPublicationDescription };

function saveState(file: string, state: PublicationState) {
  const temporary = file + '.' + process.pid + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function archiveBindingIdentity(action: ExtensionBinding): string {
  const version = asRecord(YAML.parse(fs.readFileSync(path.join(action.rootDir, 'manifest.yaml'), 'utf8')))?.version;
  return sha(stableStringify({ plugin: action.ability, binding: action.id, ref: action.ref, version, script_sha256: sha(fileData(action.absPath!)) }));
}

function matchesArchiveTarget(record: NonNullable<PublicationState['pending']>, input: DesignPublicationRequest, source?: ExternalDesignSource): boolean {
  return !!source && record.plugin === source.plugin_id && record.payload.locator === source.locator
    && record.payload.subject_id === input.blueprintId
    && record.payload.request_file === relative(input.projectRoot, path.resolve(input.projectRoot, input.requestFile));
}

/** 用户点名件只认归档声明内与真实原件同字节的实际副本，同名的那份优先。仍有多份时不猜，与缺副本一样交原作者补明。原件只读。 */
function namedArchiveCopies(root: string, scope: PublicationWriteScope, intent: Original['intent']) {
  const copies: NamedAttachmentCopy[] = [];
  const missing: { source_ref: string; purpose: string; candidates?: string[] }[] = [];
  const available = intent?.named_attachments?.length ? publicationArchiveFiles(scope) : [];
  for (const { source_ref, purpose, evidence } of intent?.named_attachments ?? []) {
    const file = realProjectPath(root, source_ref, '用户点名的随传原件');
    const original = { path: relative(root, file), sha256: sha(fileData(file)) };
    const same = available.filter(item => item.sha256 === original.sha256 && !copies.some(copy => copy.path === item.path));
    const named = same.filter(item => path.posix.basename(item.path) === path.posix.basename(original.path));
    const matches = named.length ? named : same;
    if (matches.length === 1) copies.push({ ...matches[0], purpose, original, basis_refs: ['user_message:' + evidence.user_id] });
    else missing.push({ source_ref: original.path, purpose, ...(matches.length ? { candidates: matches.map(item => item.path) } : {}) });
  }
  return { copies, missing };
}

const declaredPurpose = (scope: Pick<PublicationWriteScope, 'declarations'>) => (file: string) => publicationResourceDeclaration(scope, file)?.purpose ?? '随稿正式资源';

/** 本次应传集合与其中的真实引用子集。归档、完成判断和公开查询都用这一次选择。 */
function archiveSelection(root: string, original: Original, state: PublicationState, scope: PublicationWriteScope, draft: PublicationDraft, knowledge: ExtensionBinding): ArchiveSelection {
  const basis_refs = state.decision?.rule?.rule_refs.map(ref => ref.path) ?? [relative(root, knowledge.absPath!)];
  return selectArchive(draft, { named: namedArchiveCopies(root, scope, original.intent).copies,
    references: state.description?.references, requires: state.description?.requires_reference_evidence,
    declared: file => ({ purpose: declaredPurpose(scope)(file), basis_refs }) });
}

/** 用户确认覆盖的这一刻，本地可以核实的那一版。还没有收过正式稿时没有；有过却核不了的记空版本，写前须再确认。 */
export function localArchiveVersion(input: DesignPublicationRequest, named: readonly { source_ref: string; purpose: string }[]): ConfirmedArchiveVersion | undefined {
  const root = input.projectRoot;
  const state = readPublicationState(publicationRecord(root, path.resolve(root, input.requestFile)));
  if (!state.draft && !state.pending && !state.success) return undefined;
  const read = (file: string) => { const actual = realProjectPath(root, file, '确认覆盖时的本地原件'); return { path: relative(root, actual), sha256: sha(fileData(actual)) }; };
  try {
    const original = readOriginal(input)!;
    const { knowledge } = selectBindings(input, 'none', original.source, state.decision?.rule?.plugin, original.prepared);
    const { document, declarations } = declaredPublicationOutputs(root, publicationOutputRoot(input, original, state), knowledge!);
    const files = publicationArchiveFiles({ projectRoot: root, declarations }).map(({ path, sha256 }) => ({ path, sha256 }));
    const body = read(document).sha256;
    // 收件清单仍对应这版正文时，应传范围就是已知的；正文已经换过的，清单未知，只限定实物。
    const listed = state.draft?.document.sha256 === body ? state.draft.resources.filter(item => item.remote_name).map(item => item.path) : undefined;
    const copies = (state.pending ?? state.success)?.attachment_uses.flatMap(use => use.original ? [use.path] : []);
    return { document: body, originals: named.map(item => ({ ...read(item.source_ref), purpose: item.purpose })), attachments: !listed ? files
      : files.filter(file => listed.includes(file.path)).map(file => copies?.includes(file.path) ? file : { ...file, required: true as const }) };
  } catch { return { document: '', attachments: [], originals: [] }; }
}

function overwriteConfirmation(locator: string, version: RemoteVersion): string {
  return `${locator} 确认归档覆盖远端版本 ${JSON.stringify(version.revision)} SHA-256 ${version.sha256}。`;
}

/** 本次外写按哪个远端版本写。用户对准确版本的覆盖确认自带基线，用过一次即失效；没有它就只认已核的远端事实，两者都没有即未知。 */
function revisedBaseline(intent: Original['intent'], known: RemoteBaseline | undefined, consumed?: string):
  { version: RemoteBaseline; correction?: undefined } | { version: RemoteVersion; correction: string } | undefined {
  const grant = archiveGrant(intent);
  if (intent?.archive_override && grant && grant.user_id !== consumed) return { version: intent.archive_override, correction: grant.user_id };
  return known && { version: known };
}

function publicationToolBindings(input: DesignPublicationRequest, plugin: string): ExtensionToolGrant['bindings'] {
  return resolveDesignExtensionBindings(input.projectRoot, 'tool', plugin, input.frameworkRoot)
    .filter(binding => binding.enabled && binding.kind === 'action' && binding.resource === 'hook_script' && binding.absPath)
    .map(binding => ({ id: binding.id, ref: binding.ref, sha256: sha(fileData(binding.absPath!)) }));
}

function publicationAcceptance(current: ReturnType<typeof publicationBasis>): PublicationValidationAcceptance {
  return current.basis.kind === 'trivial' ? { kind: 'none', ids: [] }
    : current.acceptanceIds ? { kind: 'bound', ids: current.acceptanceIds } : { kind: 'from_sources', ids: [] };
}

function publicationToolGrant(input: DesignPublicationRequest, knowledge: ExtensionBinding, scope: PublicationWriteScope,
  current: ReturnType<typeof publicationBasis>, source: Original['source'], shared: string[] = []): ExtensionToolGrant | undefined {
  const bindings = publicationToolBindings(input, knowledge.ability);
  if (!bindings.length) return undefined;
  const baseline = remoteBaseline(source?.remote_baseline);
  return { plugin_id: knowledge.ability, subject_id: input.blueprintId,
    request_file: relative(input.projectRoot, path.resolve(input.projectRoot, input.requestFile)), acceptance: publicationAcceptance(current),
    external_source: source ? { plugin_id: source.plugin_id, locator: source.locator, ...(source.materialization ? { materialization: source.materialization } : {}),
      ...(baseline ? { remote_baseline: baseline } : {}), material_sources: source.material_sources ?? [],
      publication_sources: (source.publication_sources ?? []).map(({ path: file, sha256 }) => ({ path: file, sha256 })),
      missing_materials: (source.missing_materials ?? []).map(({ kind, reason }) => ({ kind, reason })) } : null,
    output_root: scope.outputRoot, document: scope.document, read_paths: [...new Set([...scope.sources, ...shared])], bindings };
}

function publicationPathRestrictions(root: string, outputRoot: string, original: Original) {
  // 只读核收什么都不写，“不要改这份稿”与核收它并不冲突。
  if (original.intent?.receive_only) return { excluded: [], only: [] };
  const paths = requestWritePaths(root, originalUsers(original.prepared));
  return { excluded: [...paths].filter(([, role]) => role === 'excluded').map(([file]) => file),
    only: [...paths].filter(([file, role]) => role === 'only' && isInsideProjectRoot(outputRoot, path.resolve(root, file))).map(([file]) => file) };
}

function publicationResponsePaths(root: string, outputRoot: string, knowledge: ExtensionBinding, feedback: StoredPublicationFeedback | undefined,
  response: PublicationResponse | undefined): string[] {
  const paths = response?.evidence_refs.map(ref => ref.split('#', 1)[0]) ?? [];
  if ((feedback?.response_role ?? feedback?.role) !== 'verifier' || !paths.length) return paths;
  // A reader's evidence may point to a current output (for example the restored view or a fragment of the entry file).
  // It remains the author's already-declared product, not a new external source overlapping the write scope.
  const outputs = declaredPublicationOutputs(root, outputRoot, knowledge);
  return paths.filter(file => !isDeclaredPublicationOutput(root, outputs, file));
}

function currentPublicationDraft(scope: PublicationWriteScope, basis: string, draft?: PublicationDraft): boolean {
  if (!draft || draft.basis !== basis || draft.document.path !== scope.document) return false;
  try {
    const actual = collectPublicationDraft(scope, basis, { document: draft.document.path, resources: draft.resources.map(resource => resource.path),
      editor_sources: draft.editor_sources }, draft.author_invocation);
    // Viewing-only production files may be missing even when the actual formal稿 is unchanged. The reader must obtain the evidence or report the gap.
    return equal({ ...actual, view_paths: draft.view_paths }, draft);
  } catch { return false; }
}

function feedbackResult(input: DesignPublicationRequest, feedback: PublicationFeedback, status: 'needs_owner' | 'waiting', reason?: string): DesignPublicationResult {
  return { status, reason: reason ?? (status === 'needs_owner' ? '本单实际问题需原请求责任方处理。' : '本单尚缺当前整稿必要证据。'),
    unlock_condition: status === 'needs_owner' ? '原责任方核实问题并在原请求交回实际说明和可核原件；直接入口可用 --publication-response 提交 feedback_invoke_id、explanation、evidence_refs。'
      : '补足实际所需证据或核实处理结果后继续当前整稿审读。直接入口可用 --publication-response 补交有据说明。',
    next_command: nextCommand(input), request_file: relative(input.projectRoot, path.resolve(input.projectRoot, input.requestFile)),
    feedback_invoke_id: feedback.feedback_invoke_id, findings: feedback.findings, ...(status === 'waiting' ? { wait_kind: 'external' as const } : {}) };
}

function feedbackMaterial(root: string, feedback?: PublicationFeedback, staleViews?: Set<string>): string[] {
  if (!feedback) return [];
  const response = currentPublicationResponse(root, feedback);
  const evidence = response && { ...response, evidence_refs: response.evidence_refs.filter(ref => !staleViews?.has(ref.split('#', 1)[0])) };
  return [...(!feedback.closed ? [`当前实际交回问题（invocation ${feedback.feedback_invoke_id}，来源 ${feedback.role}）：\n${JSON.stringify(feedback.findings)}`] : []),
    ...(evidence ? [`原请求责任方已核查的说明和实际事实原件：\n${JSON.stringify(evidence)}`] : [])];
}

function outstandingReviewMaterial(state: PublicationState): string[] {
  const previous = state.review;
  if (!previous || previous.verdict.status === 'ready' || state.feedback?.feedback_invoke_id === previous.invoke_id) return [];
  return [`此前独立审读未关闭的实际问题（invocation ${previous.invoke_id}）：\n${JSON.stringify(previous.verdict.findings)}`];
}

function correctionMaterial(state: PublicationState): string[] {
  return state.correction ? [`本单当前实际机器差距（来源 ${state.correction.source}，作者调用 ${state.correction.author.invoke_id}）：\n${JSON.stringify(state.correction.findings)}`] : [];
}

function correctionWaiting(input: DesignPublicationRequest, correction: PublicationCorrection): DesignPublicationResult {
  return { ...waiting(input, correction.paused ? 'no_progress_guard: 原作者已处理实际差距但仍无改善。' : correction.findings.map(finding => finding.problem).join('；'),
    '在本单获准写域内修正稿件或提供新增的可核事实后沿原请求继续。'), findings: correction.findings,
    feedback_invoke_id: correction.author.invoke_id, request_file: relative(input.projectRoot, path.resolve(input.projectRoot, input.requestFile)) };
}

/** 只读核收不动实物。现稿没变差距就还在，交回用户决定；现稿变了再重新核收。 */
function receiptGap(input: DesignPublicationRequest, document: string, findings: PublicationFinding[], feedbackId?: string): DesignPublicationResult {
  return { ...waiting(input, '现有成果还有差距。本次只获准核收，没有改动它：' + findings.map(finding => finding.problem).join('；'),
    '由用户自行改好现稿，或在原请求中同意按差距修改（receive_only:false，publication_quote 给出同意的原话），再沿原请求续办。', 'human'), document, findings, ...(feedbackId ? { feedback_invoke_id: feedbackId } : {}) };
}

function validationEvidenceWaiting(input: DesignPublicationRequest, findings: PublicationFinding[], name = '校验'): DesignPublicationResult {
  return { ...waiting(input, `本单专业${name}尚缺必要证据。`, `补足实际${name}原件后继续。`), findings };
}

function receiptCorrectionScope(basis: string, scope: PublicationWriteScope, ready: PublicationReadyReply, snapshot: PhaseInvocationSnapshot, response: unknown): string {
  const declaredFiles = (file: string) => file === scope.document || scope.declarations.some(item => item.delivery !== 'production'
    && (item.match === 'directory' ? file.startsWith(item.path + '/') : file === item.path));
  const disclosed = new Set([...(ready.resources ?? []), ...(ready.view_paths ?? []), ...ready.editor_sources?.map(item => item.source.split('#', 1)[0]) ?? []]);
  return sha(stableStringify({ basis, ready, artifacts: snapshot.entries.filter(entry => declaredFiles(entry.path) || disclosed.has(entry.path)), response }));
}

function receiptCorrectionReply(scope: PublicationWriteScope, ready: PublicationReadyReply, scratch?: string): PublicationReadyReply {
  const normalized = (file: string) => path.posix.normalize(file.replace(/\\/g, '/'));
  const paths = (files: string[] | undefined) => [...new Set((files ?? []).map(normalized))].sort();
  const editor_sources = (ready.editor_sources ?? []).map(item => {
    const [file, ...fragment] = item.source.split('#');
    return { resource: normalized(item.resource), source: [normalized(file), ...fragment].join('#') };
  });
  editor_sources.sort((a, b) => a.resource.localeCompare(b.resource) || a.source.localeCompare(b.source));
  return { document: normalized(ready.document ?? scope.document), resources: paths(ready.resources), editor_sources,
    view_paths: paths(ready.view_paths).filter(file => !scratch || !file.startsWith(scratch + '/')) };
}

function sameCorrection(previous: PublicationCorrection | undefined, next: PublicationCorrection, sameIssues = false): boolean {
  const findings = (items: PublicationFinding[]) => items.map(stableStringify).sort();
  return previous?.source === next.source && previous.scope_sha256 === next.scope_sha256 && (sameIssues || equal(findings(previous.findings), findings(next.findings)));
}

function publicationFeedback(role: PublicationFeedback['role'], target: PublicationFeedback['target'], scope_sha256: string,
  findings: PublicationFinding[], evidence: NonNullable<ReturnType<typeof publicationInvocationEvidence>>): StoredPublicationFeedback {
  const { invoke_id, ...reference } = evidence;
  return { feedback_invoke_id: invoke_id, role, target, scope_sha256, findings, ...reference };
}

function retainPublicationResponse(root: string, feedback: StoredPublicationFeedback, previous?: StoredPublicationFeedback): void {
  if (!previous?.response || !currentPublicationResponse(root, previous)) return;
  feedback.response = previous.response;
  feedback.response_evidence = previous.response_evidence;
  feedback.response_role = previous.response_role ?? previous.role;
  feedback.response_draft_sha256 = previous.response_draft_sha256;
}

function distinctPublicationFindings(findings: PublicationFinding[]): PublicationFinding[] {
  return [...new Map(findings.map(finding => [stableStringify(finding), finding])).values()];
}

function partialPublicationScope(basis: string, guard: PublicationInvocationGuard, outcome: PublicationInvocationOutcome): string {
  return sha(stableStringify({ basis, artifacts: outcome.postSnapshot?.entries.filter(entry =>
    workUnitWriteDisposition(guard.resolution, entry.path, guard.options) === 'allowed') }));
}

function reviewKnowledge(input: DesignPublicationRequest, plugin: string): ExtensionBinding | undefined {
  const selected = resolveDesignExtensionBindings(input.projectRoot, 'review', plugin, input.frameworkRoot)
    .filter(binding => binding.enabled && binding.kind === 'knowledge' && binding.absPath);
  return selected.length === 1 ? selected[0] : undefined;
}

/** 宿主共用的工程知识（企业随包与项目自有各处条目）。原件可读可引；集合变化只让独立读者重判是否适用，不算成文依据变化。 */
function publicationKnowledge(input: DesignPublicationRequest) {
  return sharedRead('publication-knowledge', [input.projectRoot, input.frameworkRoot], () => currentPublicationKnowledge(input));
}

function currentPublicationKnowledge(input: DesignPublicationRequest) {
  const adopted = (row: { at: string; selected: boolean }) => row.at === PROJECT_ENTRY_AT && row.selected;
  if (!loadInstanceExtensions(input.projectRoot, undefined, { frameworkRoot: input.frameworkRoot }).bindings.some(adopted)) return undefined;
  const view = readExtensionVerifierKnowledge(input.projectRoot, input.frameworkRoot, []);
  const knowledge = { ...view, bindings: view.bindings.filter(adopted) };
  const { rules, indexes } = extensionVerifierKnowledgeOriginals(knowledge);
  return { rules: [...rules.keys()], files: [...rules.keys(), ...indexes.keys()], text: renderExtensionVerifierKnowledge(knowledge),
    identity: knowledge.bindings.map(({ ability, id, path: file, resource_sha256, indexes: sources }) => ({ ability, id, file, resource_sha256, sources })) };
}

/** The current viewing files and factual originals; another draft's supplemental views leave together with that draft. */
function publicationReadingInputs(root: string, draft: PublicationDraft, state: PublicationState, current: ReturnType<typeof publicationBasis>) {
  const draftViews = [...new Set(draft.view_paths)].map(file => {
    try { return publicationOriginalIdentity(root, file); }
    catch { return { path: file, sha256: null }; }
  });
  const response = currentPublicationResponse(root, state.feedback);
  const sources = new Map(current.sourceIdentities.map(file => [file.path, file]));
  const originals = new Set(sources.keys());
  const formalOutputs = new Set([draft.document.path, ...draft.resources.map(file => file.path), ...draft.editor_sources.map(relation => relation.source.split('#', 1)[0])]);
  const views = new Map(draftViews.map(file => [file.path, file]));
  const readerResponse = (state.feedback?.response_role ?? state.feedback?.role) === 'verifier';
  const responseDraft = state.feedback?.response_draft_sha256;
  const currentResponseDraft = readerResponse && !!responseDraft && responseDraft === publicationResponseDraftIdentity(root, draft);
  const staleViews = new Set<string>();
  const supplementalViews: string[] = [];
  for (const item of response ? state.feedback?.response_evidence ?? [] : []) {
    const file = item.ref.split('#', 1)[0];
    if (!readerResponse || originals.has(file) || formalOutputs.has(file) || !isRequirementReferenceImage(file)) {
      sources.set(file, { path: file, sha256: item.sha256 });
      continue;
    }
    if (!currentResponseDraft) { staleViews.add(file); continue; }
    supplementalViews.push(file);
    try {
      const view = publicationOriginalIdentity(root, file);
      if (view.sha256 === item.sha256) views.set(file, view);
    } catch { /* A response path alone cannot establish a current usable display. */ }
  }
  const viewIdentities = [...views.values()].sort((a, b) => a.path.localeCompare(b.path));
  return { response, sources: [...sources.values()], supplementalViews, staleViews, views: viewIdentities,
    actualViews: viewIdentities.filter((view): view is { path: string; sha256: string } => view.sha256 !== null) };
}

function publicationRuleRefs(root: string, state: PublicationState): RuleReference[] {
  return (state.decision?.rule?.rule_refs ?? []).map(ref => ({ path: ref.path,
    sha256: sha(fileData(realProjectPath(root, ref.path.split('#', 1)[0], '本单已采用规则'))) }));
}

function currentPublicationDescription(input: DesignPublicationRequest, original: Original, state: PublicationState, knowledge: ExtensionBinding,
  current: ReturnType<typeof publicationBasis>, draft: PublicationDraft) {
  const root = input.projectRoot;
  const reading = publicationReadingInputs(root, draft, state, current);
  const material = publicationDescriptionMaterial(root, knowledge, { project_root: root, plugin_id: knowledge.ability, subject_id: input.blueprintId,
    request_file: current.sourceRequestFile, output_root: relative(root, publicationOutputRoot(input, original, state)), user_messages: current.userMessages,
    document: draft.document, resources: draft.resources, editor_sources: draft.editor_sources, view_paths: reading.actualViews, sources: reading.sources,
    rule_refs: publicationRuleRefs(root, state), display_required: state.decision?.rule?.display_required === true });
  return material && { ...material, saved: state.description && material.matchesScope(state.description.scope_sha256) ? state.description : undefined };
}
type CurrentPublicationDescription = NonNullable<ReturnType<typeof currentPublicationDescription>>;

function publicationReviewMaterial(input: DesignPublicationRequest, draft: PublicationDraft, knowledge: ExtensionBinding, original: Original, state: PublicationState,
  current: PublicationCurrent) {
  const root = input.projectRoot;
  const engineering = publicationKnowledge(input);
  const { response, sources, supplementalViews, staleViews, views, actualViews } = publicationReadingInputs(root, draft, state, current);
  const knowledgePath = relative(root, knowledge.absPath!);
  const sourcePaths = [...new Set([current.sourceRequestFile, ...sources.map(file => file.path), ...supplementalViews])];
  const projection = publicationReviewProjection(root, draft, { subjects: current.description?.saved?.subjects, displayRequired: state.decision?.rule?.display_required,
    ruleRefs: state.decision?.rule?.rule_refs, sources: [...sourcePaths, ...engineering?.rules ?? []].map(file => ({ path: file })), views: actualViews, knowledgePath });
  const scope_sha256 = sha(stableStringify({ basis: draft.basis, document: draft.document, resources: draft.resources, editor_sources: draft.editor_sources,
    views, projection, knowledge: { plugin: knowledge.ability, binding: knowledge.id, sha256: sha(fileData(knowledge.absPath!)) },
    ...(engineering ? { engineering: engineering.identity } : {}),
    ...(current.description ? { described: !!current.description.saved } : {}),
    ...(response ? { explanation: response.explanation, facts: state.feedback?.response_evidence } : {}) }));
  return { scope_sha256, knowledgePath, views, actualViews, projection, sourcePaths, staleViews, engineering };
}

function currentReviewReady(root: string, review: PublicationReview | undefined, material: ReturnType<typeof publicationReviewMaterial>): boolean {
  return !!review && review.verdict.status === 'ready' && !review.incomplete && review.scope_sha256 === material.scope_sha256
    && publicationEvidenceCurrent(root, review) && !publicationReviewObservationIssues(material.projection, review.verdict, review.access).length;
}

function incompleteReviewWaiting(input: DesignPublicationRequest, review: PublicationReview, feedback?: StoredPublicationFeedback): DesignPublicationResult {
  return { ...waiting(input, '本单独立审读回件缺少当前对象需要的观察说明。', '保留原回件，沿本单原入口补充实际查看证据（可用 --publication-response 及当前 feedback_invoke_id）或明确续办一次，由原独立读者补齐实际对象、依据和所见。'),
    feedback_invoke_id: review.invoke_id, request_file: relative(input.projectRoot, path.resolve(input.projectRoot, input.requestFile)),
    findings: feedback?.feedback_invoke_id === review.invoke_id && !feedback.closed ? feedback.findings : review.incomplete?.findings };
}

/** Run a provider's read-only script on exactly its signed material, and report any host change it made instead of accepting its result. */
async function runPublicationReadAction(input: DesignPublicationRequest, original: Original, state: PublicationState, stateFile: string, runtimeDir: string | undefined,
  name: string, binding: ExtensionBinding, action: { input: unknown; inputFiles: string[]; script: { sha256: string }; dependencies: readonly RuleReference[] }):
  Promise<{ waiting: DesignPublicationResult } | { result: Record<string, unknown> }> {
  const root = input.projectRoot;
  const reportDir = relative(root, original.prepared.reportDir);
  const files = [...new Set([...action.inputFiles, ...publicationProtectedInputs(root, stateFile, state)])];
  const resolution = { projectRoot: root, executionRole: 'verifier' as const, protectedRoots: fs.readdirSync(root).filter(name => name !== '.git'), immutableInputPaths: files };
  const options = { wholeProject: true, ownedPrefixes: [reportDir],
    runtimeExcluded: [...(runtimeDir ? [runtimeDir] : []), `${reportDir}/publication.json.lock`], includeFiles: files };
  const before = capturePhaseInvocationSnapshot(resolution, options);
  if (before.failureReason) return { waiting: waiting(input, `本单只读${name}的输入范围暂不可核实。`, '恢复实际同版原件后继续。') };
  const result = await runDesignExtensionAction(root, binding, action.input, { frameworkRoot: input.frameworkRoot, deadline: input.deadline, signal: input.signal,
    expectedSha256: action.script.sha256, expectedInputs: action.dependencies });
  const delta = diffPhaseInvocationSnapshots(before, capturePhaseInvocationSnapshot(resolution, options));
  if (delta.kind === 'changed') return { waiting: waiting(input, `本单只读${name}实际改变了宿主文件：` + delta.changes.map(change => change.path).join('、'),
    `由提供方保全实际变化并恢复本单只读${name}能力。`, 'human') };
  if (delta.kind === 'unverifiable') return { waiting: waiting(input, `本单${name}的实际变化无法核实。`, '恢复本单输入范围后续办。') };
  if (input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now()) return { waiting: waiting(input, '已到本请求截止或已取消。', '由原入口按本请求授权接续。', 'human') };
  return result.status === 'success' ? { result } : { waiting: waiting(input, result.reason, result.unlock_condition) };
}

function currentPublicationValidation(input: DesignPublicationRequest, original: Original, state: PublicationState, plugin: string,
  readBasis: () => ReturnType<typeof publicationBasis>, draft: PublicationDraft) {
  const selected = selectPublicationValidation(input.projectRoot, input.frameworkRoot, plugin, state.validation);
  if (!selected) return undefined;
  const current = readBasis();
  const root = input.projectRoot;
  const decision = state.decision;
  const rule = decision?.rule;
  const response = currentPublicationResponse(root, state.feedback);
  const sources = new Map(current.sourceIdentities.map(file => [file.path, file]));
  for (const ref of response?.evidence_refs ?? []) {
    const file = ref.split('#', 1)[0];
    sources.set(file, { path: file, sha256: sha(fileData(realProjectPath(root, file, '原责任方实际原件'))) });
  }
  const rule_refs = publicationRuleRefs(root, state);
  const acceptance = publicationAcceptance(current);
  const material = publicationValidationMaterial(root, selected.binding, { project_root: root, plugin_id: plugin,
    subject_id: input.blueprintId, request_file: current.sourceRequestFile, basis: current.basis, rule_refs, sources: [...sources.values()], acceptance,
    ...(acceptance.kind === 'from_sources' ? { current_scope_items: current.currentScopeItems } : {}) }, draft,
  { rule: rule && { plugin: rule.plugin, binding: rule.binding, version: rule.version, script_sha256: rule.script_sha256, rule_refs },
    response: response && { explanation: response.explanation, evidence: state.feedback?.response_evidence } });
  return { ...selected, ...material };
}

/** Status only compares the retained description with the current material; it never runs the provider again. */
function publicationDescribed(current: PublicationCurrent): boolean {
  return !current.description || current.description.saved?.findings.length === 0;
}

function currentValidationResult(state: PublicationState, validation: NonNullable<ReturnType<typeof currentPublicationValidation>>) {
  return state.validation && equal(state.validation.adopted, validation.adopted)
    && !!state.author && state.author.invoke_id === state.draft?.author_invocation && publicationEvidenceCurrent(validation.input.project_root, state.author)
    && state.validation.result && validation.matchesScope(state.validation.result.scope_sha256) && equal(state.validation.result.implementation, validation.implementation)
    ? state.validation.result : undefined;
}

function validationCurrent(state: PublicationState, validation: ReturnType<typeof currentPublicationValidation>): boolean {
  return !validation || currentValidationResult(state, validation)?.validation.status === 'pass';
}

function publicationProtectedInputs(root: string, stateFile: string, state: PublicationState): string[] {
  return [...new Set([relative(root, stateFile), state.pending?.receipt, state.success?.receipt, state.author?.report_ref,
    state.correction?.author.report_ref, state.feedback?.report_ref, state.review?.report_ref].filter((file): file is string => !!file))];
}

function publicationDraftBasis(input: DesignPublicationRequest, original: Original, mode: Mode, decision: PublicationDecision | undefined): string {
  const root = input.projectRoot;
  const basis = publicationBasis(input, original, false).basis;
  const selected = selectBindings(input, mode, original.source, decision?.rule?.plugin, original.prepared).knowledge;
  if (!selected?.absPath || !selected.document) throw new Error('本单当前写作知识不可核实。');
  const rulePaths = decision?.rule?.rule_refs.map(ref => ref.path.split('#', 1)[0]) ?? [];
  return sha(stableStringify({ basis, knowledge: { plugin: selected.ability, binding: selected.id, document: selected.document,
    write_paths: selected.writePaths ?? [], sha256: sha(fileData(selected.absPath)), tools: publicationToolBindings(input, selected.ability) },
    rule_sources: rulePaths.map(file => [file, sha(fileData(realProjectPath(root, file, '本单已采用规则')))]) }));
}

function publicationDecisionCurrent(input: DesignPublicationRequest, original: Original, state: PublicationState,
  candidates = ruleCandidates(input, original.prepared)): boolean {
  if (!state.decision) return !candidates.length;
  const { fingerprints, refHashes } = publicationDecisionInput(input, original, candidates, state);
  return fingerprints(refHashes(state.decision.rule)).includes(state.decision.input_sha256);
}

function publicationReadCandidate(input: DesignPublicationRequest, original: Original, state: PublicationState, stateFile: string,
  mode: Mode, knowledge: ExtensionBinding) {
  const root = input.projectRoot;
  const current = publicationBasis(input, original, false);
  const outputRoot = publicationOutputRoot(input, original, state);
  const rulePaths = state.decision?.rule?.rule_refs.map(ref => ref.path.split('#', 1)[0]) ?? [];
  const response = currentPublicationResponse(root, state.feedback);
  const sources = [...new Set([...current.sources, relative(root, knowledge.absPath!), ...rulePaths,
    ...publicationResponsePaths(root, outputRoot, knowledge, state.feedback, response)])];
  const protectedInputs = publicationProtectedInputs(root, stateFile, state);
  const restrictions = publicationPathRestrictions(root, outputRoot, original);
  const scope = resolvePublicationWriteScope(root, outputRoot, knowledge, DESIGN_PUBLICATION_AUTHOR, sources, restrictions.excluded, restrictions.only, protectedInputs);
  const basis = publicationDraftBasis(input, original, mode, state.decision);
  const description = state.draft && currentPublicationDescription(input, original, state, knowledge, current, state.draft);
  return { current: { ...current, ...(description ? { description } : {}) }, scope, basis };
}

/** 同一原件只读一次的当前稿件事实，成文完成与独审适用都从这里判断。 */
function currentPublicationFacts(input: DesignPublicationRequest, original: Original, state: PublicationState, stateFile: string, mode: Mode) {
  const choice = selectBindings(input, mode, original.source, state.decision?.rule?.plugin, original.prepared);
  if (!choice.knowledge?.absPath || !choice.knowledge.document) return { choice };
  const { current, scope, basis } = publicationReadCandidate(input, original, state, stateFile, mode, choice.knowledge);
  const draft = state.draft && currentPublicationDraft(scope, basis, state.draft) ? state.draft : undefined;
  const reader = reviewKnowledge(input, choice.knowledge.ability);
  return { choice, current, scope, draft, reader,
    material: draft && reader ? publicationReviewMaterial(input, draft, reader, original, state, current) : undefined };
}

/** 成果未了事项进入原请求处置时的唯一转换；责任、动作和原件沿成果记录，不从说明文字推断。 */
export function publicationDispositionProblems(completion: PublicationCompletion): CurrentDispositionProblem[] {
  if (!completion.required || completion.complete) return [];
  const { result } = completion;
  const fact = result?.status === 'needs_owner' ? 'counterexample' : result?.status === 'waiting' ? 'waiting' : 'missing_evidence';
  return [factProblem(fact, DESIGN_PUBLICATION_AUTHOR, [completion.reason, result?.reason, result?.unlock_condition].filter(Boolean).join(' '),
    { phase: 'design-publication', ...(result?.document ? { files: [result.document] } : {}) })];
}

type PublicationRead = { original: Original; state: PublicationState; facts?: ReturnType<typeof currentPublicationFacts> };

export interface PublicationCompletion {
  required: boolean;
  complete: boolean;
  /** 正式稿、当前依据、适用检查与独审都已成立，外写另算。 */
  local_current?: true;
  reason?: string;
  result?: DesignPublicationResult;
}

export function readPublicationCompletion(input: DesignPublicationRequest, read?: PublicationRead): PublicationCompletion {
  return withSharedReads(() => currentPublicationCompletion(input, read));
}

function currentPublicationCompletion(input: DesignPublicationRequest, read?: PublicationRead): PublicationCompletion {
  const optional: PublicationCompletion = { required: false, complete: true };
  let rolePending: DesignPublicationResult | undefined;
  const pending = (result?: DesignPublicationResult, reason = '本单当前交付条件尚未核实。'): PublicationCompletion =>
    ({ required: true, complete: false, reason, result: result ?? rolePending });
  let state: PublicationState = read?.state ?? {};
  try {
    const root = input.projectRoot;
    const file = realProjectPath(root, input.requestFile, '原设计请求');
    if (!fs.existsSync(file)) return optional;
    const stateFile = publicationRecord(root, file);
    state = read?.state ?? readPublicationState(stateFile);
    const original = read?.original ?? readOriginal(input);
    if (!original || original.prepared.originGap) return state.decision?.mode && state.decision.mode !== 'none' ? pending(undefined, '本单原请求或业务依据尚不可核实。') : optional;
    if (!original.prepared.intake || original.prepared.intake.control.exempt || original.intent?.source_only) return optional;
    const selected = designPublicationSummary(original.prepared, state.decision);
    if (!selected) return optional;
    const mode = selected.mode;
    if (selected.reason) return pending(waiting(input, selected.reason, selected.unlock_condition ?? '核本单出版决定。'), '本单出版决定尚待核实。');
    if (mode !== 'none') {
      const gap = publicationReferenceInputs(input, original, state).gap;
      if (gap) return pending(publicationSourceWaiting(input, original, gap), '本单已受理业务或参考原件尚不可核实。');
    }
    if (mode !== 'none' && state.feedback && !state.feedback.closed) {
      const response = currentPublicationResponse(root, state.feedback);
      const repeatedOwnerProblem = state.feedback.target === 'owner' && response && response.feedback_invoke_id !== state.feedback.feedback_invoke_id;
      const result = feedbackResult(input, state.feedback, state.feedback.target === 'owner' && !response ? 'needs_owner' : 'waiting',
        repeatedOwnerProblem ? 'no_progress_guard: 当前仍是已查证但未解决的同一问题，需要新增实际事实。' : undefined);
      if (state.correction) {
        const correction = correctionWaiting(input, state.correction);
        const current = result.status === 'needs_owner' ? result : correction;
        return pending({ ...current, findings: [...state.feedback.findings, ...state.correction.findings] }, '本单尚有未关闭的反馈及修正事项。');
      }
      const lastValidation = state.validation?.result?.validation;
      if (result.status === 'needs_owner' || !state.review?.incomplete && (lastValidation?.status !== 'findings'
        || lastValidation.findings.some(finding => finding.kind === 'counterexample'))) return pending(result, '本单尚有未关闭的反馈事项。');
      // A role's earlier actual findings remain open. If this same candidate also has a
      // current professional evidence gap, show both rather than reassigning either one.
      rolePending = result;
    }
    if (mode !== 'none' && state.correction) return pending(correctionWaiting(input, state.correction), '本单当前稿件尚有待修正差距。');
    if (mode !== 'none' && !state.draft) return pending(undefined, '本单尚无正式收件的成果。');
    if (!publicationDecisionCurrent(input, original, state)) return pending(undefined, '本单出版决定与当前依据不一致或尚未核定。');
    if (mode === 'none') return optional;
    if (state.feedback?.response && !currentPublicationResponse(root, state.feedback)) return pending(undefined, '本单有效答复原件尚不可核实。');
    const facts = read?.facts ?? currentPublicationFacts(input, original, state, stateFile, mode);
    const { choice } = facts;
    if (!facts.scope) return pending(undefined, '本单已采用的成文绑定不可核实。');
    const { current, scope, draft } = facts;
    if (!draft) return pending(undefined, '当前成果入口或正式资源与原收件版本不一致。');
    if (original.intent?.preview_only) return pending(previewDelivered(input, draft, current), '本单只看初稿，初稿不算正式稿。');
    if (!publicationDescribed(current)) return pending(undefined, '当前稿件的专业解析结果缺失、已不适用或仍有缺证。');
    try {
      const validation = currentPublicationValidation(input, original, state, choice.knowledge!.ability, () => current, draft);
      if (!validationCurrent(state, validation)) {
        const checked = validation && currentValidationResult(state, validation)?.validation;
        if (checked?.status === 'findings' && checked.findings.every(finding => finding.kind === 'missing_evidence')) {
          const gap = validationEvidenceWaiting(input, checked.findings);
          return pending(rolePending ? { ...gap, feedback_invoke_id: rolePending.feedback_invoke_id,
            findings: [...rolePending.findings ?? [], ...checked.findings] } : gap, '本单正式专业校验尚缺必要证据。');
        }
        return pending(undefined, '当前稿件缺少适用的正式专业校验通过结果。');
      }
    } catch (error) {
      return pending(rolePending ?? waiting(input, (error as Error).message, '恢复本单已采用的正式校验及实际输入后继续。'), '本单已采用的正式专业校验或输入不可核实。');
    }
    if (selected.review_required) {
      const { material } = facts;
      if (!material) return pending(undefined, '本单已采用的独审知识不可核实。');
      if (state.review?.incomplete && state.review.scope_sha256 === material.scope_sha256 && publicationEvidenceCurrent(root, state.review)) {
        const incomplete = incompleteReviewWaiting(input, state.review, state.feedback);
        return pending(rolePending && rolePending.feedback_invoke_id !== incomplete.feedback_invoke_id
          ? { ...incomplete, findings: distinctPublicationFindings([...rolePending.findings ?? [], ...incomplete.findings ?? []]) } : incomplete, '当前独审回件尚未补齐。');
      }
      if (!currentReviewReady(root, state.review, material)) return pending(original.intent?.review_declined ? reviewRefused(input, state.decision, scope.document) : undefined,
        '当前稿件缺少适用的独审通过结论。');
    }
    if (rolePending) return pending(undefined, '本单尚有未关闭的反馈事项。');
    if (mode === 'local') return { required: true, complete: true, local_current: true, result: { status: 'local', document: scope.document } };
    if (!choice.ready || !choice.action || !state.success || state.pending || original.intent?.publication !== 'archive'
      || !matchesArchiveTarget(state.success, input, original.source) || state.success.archive_binding !== archiveBindingIdentity(choice.action)
      || namedArchiveCopies(root, scope, original.intent).missing.length
      || !sameArchive(state.success, draft.document, archiveSelection(root, original, state, scope, draft, choice.knowledge!))
      || !readArchiveReceipt(root, state.success)
      || original.intent.archive_override && archiveGrant(original.intent)!.user_id !== state.applied_correction) return { ...pending(undefined,
        state.pending ? '本单已有归档动作尚待核对本地回执。' : choice.ready ? '本单当前已授权归档缺少适用的本地回执或确认。' : '本单已采用的归档绑定不可核实。'), local_current: true };
    return { required: true, complete: true, local_current: true, result: { status: 'archived', document: scope.document, receipt: state.success.receipt } };
  } catch { return state.decision && state.decision.mode !== 'none' ? pending(undefined, '本单当前原件或已采用的交付依据不可核实。') : optional; }
}

/** The accepted originals behind one request's publication, read without writing the review projection. */
export function readPublicationRecord(input: DesignPublicationRequest) {
  const original = readOriginal(input);
  if (!original) return undefined;
  const stateFile = publicationRecord(input.projectRoot, original.requestFile);
  const state = statusPublicationState(stateFile);
  let basis: PublicationBasis | undefined;
  try {
    const current = publicationBasis(input, original, false);
    if (!current.undesigned) basis = current.basis;
  } catch { /* Not currently provable; completion reports the reason. */ }
  const operation = state.pending ?? state.success;
  // An undecided external write keeps the selection it was sent with; otherwise the current draft decides.
  let selection: ArchiveSelection | undefined = state.pending && { ...state.pending, attachments: state.pending.payload.attachments };
  if (!selection && state.draft) try {
    const { choice, current, scope, draft } = currentPublicationFacts(input, original, state, stateFile, state.decision?.mode ?? 'none');
    if (scope && draft && publicationDescribed(current)) selection = archiveSelection(input.projectRoot, original, state, scope, draft, choice.knowledge!);
  } catch { /* The draft no longer matches its sources; completion reports the reason. */ }
  return { prepared: original.prepared, state, basis, selection, operation, delivered: deliveryStands(original, state),
    readback: operation && readArchiveReceipt(input.projectRoot, operation) };
}

export interface PublicationStatus {
  required: boolean;
  complete: boolean;
  local_current: boolean;
  reason?: string;
  review: { required: boolean; verdict: PublicationVerdict['status'] | null; current: boolean; reason?: string };
}

function statusPublicationState(file: string): PublicationState {
  const state = readPublicationState(file);
  const decision = state.decision;
  const review = state.review;
  if (decision !== undefined && (!asRecord(decision) || !['none', 'local', 'archive'].includes(decision.mode)
    || !isHash(decision.input_sha256) || typeof decision.review_required !== 'boolean'
    || decision.rule !== null && (!asRecord(decision.rule) || typeof decision.rule.required !== 'boolean'
      || typeof decision.rule.review_required !== 'boolean' || !Array.isArray(decision.rule.rule_refs)))) {
    throw new Error('本单出版决定记录格式无效。');
  }
  if (review !== undefined && (!asRecord(review) || !isHash(review.scope_sha256) || typeof review.invoke_id !== 'string'
    || !asRecord(review.verdict) || !['ready', 'needs_owner', 'waiting'].includes(review.verdict.status) || !Array.isArray(review.verdict.findings))) {
    throw new Error('本单独审记录格式无效。');
  }
  return state;
}

/** 初稿已经交出，本次到此为止。正式检查、独审、外写和施工都没有发生。 */
function previewDelivered(input: DesignPublicationRequest, draft: PublicationDraft, current: ReturnType<typeof publicationBasis>): DesignPublicationResult {
  const design = current.basis.design;
  return { ...waiting(input, `可读初稿已交出：${draft.document.path}，版本 sha256:${draft.document.sha256}，依据${design ? `正式设计第 ${design.revision} 版` : current.undesigned ? '原请求及已核材料，尚无正式设计' : '原请求及已核材料'}。未做正式检查和独立审读，不算正式稿。`,
    '需要正式稿、归档或继续施工时，由用户在原请求中明确说明。', 'human'), document: draft.document.path };
}

/** 用户不要独审而已采用规则要求独审：稿件保留，由有权人裁定，不自行派审也不当作已豁免。 */
function reviewRefused(input: DesignPublicationRequest, decision: PublicationDecision | undefined, document: string): DesignPublicationResult {
  return { ...waiting(input, `用户明确不要独立审读，与已采用的必审规则冲突：${decision?.rule?.reason ?? '本单规则要求独立审读'}。`,
    '沿原请求核实规则出处，取得有权豁免，或由用户同意独立审读。', 'human'), document };
}

/** Determine the already accepted obligations without running a new rule or interpreting a new user message. */
function acceptedPublicationObligation(input: DesignPublicationRequest, original: Original, state: PublicationState) {
  const intake = original.prepared.intake;
  const retained = state.decision;
  if (!intake) {
    if (retained && retained.mode !== 'none') return { mode: retained.mode, reviewRequired: retained.review_required, decided: false };
    throw new Error('本单已受理的原生用户依据不可核实，无法确定成文及独审义务。');
  }
  if (intake.control.exempt || original.intent?.source_only) return { mode: 'none' as const, reviewRequired: false, decided: true };
  const intent = original.intent;
  const explicitMode: Mode = intent?.publication === 'local' || intent?.publication === 'archive' ? intent.publication : 'none';
  const explicitReview = explicitMode !== 'none' && intent?.review_required === true;
  let candidates: ExtensionBinding[] | undefined;
  let decided = false;
  try {
    candidates = ruleCandidates(input, original.prepared);
    decided = publicationDecisionCurrent(input, original, state, candidates) && !retained?.reason && !original.prepared.originGap;
  } catch { /* An unavailable rule or source is not a new decision. */ }
  if (decided) {
    const selected = designPublicationSummary(original.prepared, retained)!;
    const mode = intent?.preview_only ? retained?.mode ?? explicitMode : selected.mode;
    return { mode, reviewRequired: mode !== 'none' && selected.review_required, decided };
  }
  // Without an applicable project rule the actual accepted intent itself establishes the obligations.
  if (candidates?.length === 0 && !retained?.rule?.required && !(retained?.rule?.review_required && explicitMode !== 'none')) {
    return { mode: explicitMode, reviewRequired: explicitReview, decided: false };
  }
  // A previously adopted, definite obligation remains visible while its dependencies are pending.
  if (retained?.rule && retained.mode !== 'none') {
    return { mode: retained.mode, reviewRequired: retained.review_required || explicitReview, decided: false };
  }
  if (explicitMode !== 'none' && explicitReview) return { mode: explicitMode, reviewRequired: true, decided: false };
  throw new Error('本单出版规则尚未取得有效决定，无法确定成文及独审义务。');
}

function publicationResponseGapReason(root: string, feedback?: StoredPublicationFeedback): string {
  const generic = '本单有效答复原件缺失或已变化。';
  const response = feedback?.response;
  if (!response || typeof response.feedback_invoke_id !== 'string' || !response.feedback_invoke_id.trim()
    || typeof response.explanation !== 'string' || !response.explanation.trim() || !Array.isArray(response.evidence_refs)
    || !Array.isArray(feedback?.response_evidence)) return generic;
  const changed = new Set<string>();
  for (const item of feedback.response_evidence) {
    if (typeof item?.ref !== 'string' || !isHash(item.sha256) || !response.evidence_refs.includes(item.ref)) continue;
    const file = item.ref.split('#', 1)[0];
    if (/[\x00-\x1f\x7f]/.test(file)) continue;
    try { realProjectPath(root, file, '本单答复原件'); } catch { continue; }
    const safePath = relative(root, path.resolve(root, file));
    try {
      const [actual] = publicationResponseEvidence(root, { ...response, evidence_refs: [item.ref] });
      if (actual.sha256 === item.sha256) continue;
    } catch { /* A signed local evidence reference is no longer readable. */ }
    changed.add(safePath);
  }
  return changed.size ? `本单有效答复原件缺失或已变化：${[...changed].join('、')}。` : generic;
}

/** Read the current independent conclusion separately from the ordinary delivery result. */
export function readPublicationStatus(input: DesignPublicationRequest): PublicationStatus {
  let root: string;
  let file: string;
  let stateFile: string;
  let state: PublicationState;
  try {
    root = fs.realpathSync(input.projectRoot);
    file = realProjectPath(root, input.requestFile, '原设计请求');
    const carrier = readObject(file);
    const intake = asRecord(carrier.intake_context);
    if (carrier.phase !== 'component-design' || carrier.schema_version !== '1.0'
      || !carrier.origin_request && (typeof intake?.session_ref !== 'string' || !intake.session_ref.trim())) {
      throw new Error('invalid request');
    }
    stateFile = publicationRecord(root, file);
    state = statusPublicationState(stateFile);
  } catch {
    throw new Error('本单原设计请求或已有出版记录无法识别或读取。');
  }
  const acceptedScope: PublicationReviewReadScope = { omittedRelated: false, sourceGaps: [] };
  let original: Original;
  try {
    const prepared = readOriginal(input, acceptedScope);
    if (!prepared) throw new Error('invalid request');
    original = prepared;
  } catch {
    throw new Error('本单原设计请求主体或已受理的原生用户依据不可核实。');
  }
  const obligation = acceptedPublicationObligation(input, original, state);
  const required = obligation.mode !== 'none';
  const verdict = state.review?.verdict.status ?? null;
  const review: PublicationStatus['review'] = { required: obligation.reviewRequired, verdict, current: false };
  let facts: PublicationRead['facts'];
  if (!review.required) review.reason = required ? '本单已受理范围无需独审。' : '本单已受理范围无成文义务。';
  else if (original.prepared.originGap || original.prepared.publicationMaterialGap || acceptedScope.sourceGaps.length) {
    review.reason = acceptedScope.sourceGaps[0] ?? '本单已受理的原请求或业务原件尚不可核实。';
  } else if (!obligation.decided) review.reason = '本单已采用的出版决定与当前依据不一致或尚未核实。';
  else if (verdict === null) review.reason = '本单尚无已保存的独审结论。';
  else if (state.review?.incomplete) review.reason = '本单最近的独审通过回件尚未完整补齐。';
  else if (verdict !== 'ready') review.reason = verdict === 'waiting' ? '本单独审尚缺必要证据。' : '本单独审仍有未关闭反例。';
  else if (!publicationEvidenceCurrent(root, state.review!)) review.reason = '上次独审实际交回报告缺失或已变化。';
  else if (state.feedback?.response && !currentPublicationResponse(root, state.feedback)) review.reason = publicationResponseGapReason(root, state.feedback);
  else if (!state.draft) review.reason = '本单当前无正式收件的成果。';
  else try {
    facts = currentPublicationFacts(input, original, state, stateFile, obligation.mode);
    if (!facts.scope) review.reason = '本单当前成文知识或成果入口声明不可核实。';
    else if (!facts.draft) review.reason = '当前成果入口或实际正式资源与原收件版本不一致。';
    else if (!facts.material) review.reason = '本单已采用的独审知识不可核实。';
    else {
      review.current = currentReviewReady(root, state.review, facts.material);
      if (!review.current) review.reason = state.review?.scope_sha256 === facts.material.scope_sha256
        ? '上次独审回件缺少支持当前通过结论的实际观察依据。' : '当前稿件或审读依据与上次通过的范围不一致。';
    }
  } catch { review.reason = '本单当前业务原件、设计或正式稿件依据不可核实。'; }
  if (acceptedScope.omittedRelated) review.reason = [review.reason, '仅核本单已受理范围，后续相关消息未计入。'].filter(Boolean).join(' ');

  // The filtered review scope cannot become execution authority: with later unaccepted messages, completion reads the whole original again.
  const completion = readPublicationCompletion(input, acceptedScope.omittedRelated || acceptedScope.sourceGaps.length ? undefined : { original, state, facts });
  const complete = completion.complete && (!required || completion.required);
  const reason = complete ? undefined : acceptedScope.omittedRelated && review.current
    ? '尚有后续相关消息未受理，按当前正式原请求尚不能确认整体交付完成。'
    : [completion.reason ?? (obligation.decided ? '本单当前交付条件尚未满足。' : '本单出版决定或依据尚待核实。'),
      ...(acceptedScope.omittedRelated ? ['尚有后续相关消息未受理。'] : [])].join(' ');
  return { required, complete, local_current: required && completion.local_current === true, ...(reason ? { reason } : {}), review };
}

function reviewGuard(input: DesignPublicationRequest, scope: PublicationWriteScope, draft: PublicationDraft,
  material: ReturnType<typeof publicationReviewMaterial>, protectedInputs: string[], runtimeDir?: string, resumeInvocationId?: string): PublicationInvocationGuard {
  const root = input.projectRoot;
  const requestDir = relative(root, path.dirname(path.resolve(root, input.requestFile)));
  const readerScope = { ...scope, sources: scope.sources.filter(file => !material.staleViews.has(file)) };
  const imageInputs = [...new Map([...sourceImageInputs(readerScope), ...draft.resources, ...material.actualViews]
    .filter(file => /\.(?:png|jpe?g|webp|gif)$/i.test(file.path)).map(file => [file.path, file])).values()];
  const inputs = [...new Set([...readerScope.sources, ...material.sourcePaths, ...protectedInputs, material.knowledgePath, draft.document.path,
    ...draft.resources.map(file => file.path), ...draft.editor_sources.map(relation => relation.source.split('#', 1)[0]), ...material.actualViews.map(file => file.path),
    ...material.engineering?.files ?? []])];
  const resolution: PhaseWriteBoundaryResolution = { projectRoot: root, feature: input.blueprintId, phaseOrder: [DESIGN_PUBLICATION_VERIFIER],
    executionRole: 'verifier', protectedRoots: fs.readdirSync(root).filter(name => name !== '.git'), immutableInputPaths: inputs,
    extensionControlRoot: workUnitExtensionControlRoot(root), domains: [], diagnostics: [], unresolvedSourcePhases: [] };
  const options = { wholeProject: true, strictRead: true, ownedPrefixes: [requestDir],
    runtimeExcluded: [...(runtimeDir ? [runtimeDir] : []), `${requestDir}/publication.json.lock`], includeFiles: inputs };
  return { resolution, options, pre: capturePhaseInvocationSnapshot(resolution, options), publicationScope: readerScope, runtimeDir,
    resumeInvocationId, ...(imageInputs.length ? { imageInputs } : {}) };
}

export function publicationWriteGuard(input: DesignPublicationRequest, scope: PublicationWriteScope, protectedInputs: string[], excluded: string[],
  runtimeDir?: string, extensionTools?: ExtensionToolGrant, publicationOwner?: string, receiveOnly = false): PublicationInvocationGuard {
  const root = input.projectRoot;
  const requestDir = relative(root, path.dirname(path.resolve(root, input.requestFile)));
  const resolution: PhaseWriteBoundaryResolution = { projectRoot: root, feature: input.blueprintId, phaseOrder: [DESIGN_PUBLICATION_AUTHOR],
    executionRole: 'author', protectedRoots: fs.readdirSync(root).filter(name => name !== '.git'),
    immutableInputPaths: [...scope.sources, ...protectedInputs, ...(receiveOnly ? scope.domains.map(domain => domain.path) : [])], excludedWritePaths: excluded,
    extensionControlRoot: workUnitExtensionControlRoot(root), domains: receiveOnly ? [] : scope.domains, diagnostics: [], unresolvedSourcePhases: [] };
  const writes = scope.domains.map(domain => domain.path);
  // Observe the original request's carrier and other files in its report directory. Domains, not these observation prefixes, grant write authority.
  const options = { wholeProject: true, ...(receiveOnly ? { strictRead: true } : {}), ownedPrefixes: [...writes, requestDir],
    runtimeExcluded: [...(runtimeDir ? [runtimeDir] : []), `${requestDir}/publication.json.lock`],
    includeFiles: [...writes, requestDir, ...scope.sources, ...protectedInputs] };
  const pre = capturePhaseInvocationSnapshot(resolution, options);
  const imageInputs = sourceImageInputs(scope);
  return { resolution, options, pre, publicationScope: scope, runtimeDir, ...(imageInputs.length ? { imageInputs } : {}),
    ...(extensionTools ? { extensionTools, publicationOwner } : {}) };
}

function sourceImageInputs(scope: PublicationWriteScope): PublicationOriginalIdentity[] {
  return scope.sources.filter(isRequirementReferenceImage).flatMap(file => {
    try { return [publicationOriginalIdentity(scope.projectRoot, file)]; } catch { return []; }
  });
}

export function publicationInvocationGuard<T extends DesignRepairInvocationGuard>(guard: T, invocationDir: string): T {
  if (!guard.extensionTools?.bindings.length) return guard;
  const scratch_dir = relative(guard.resolution.projectRoot, path.join(invocationDir, 'scratch'));
  const existing = guard.resolution.domains ?? [];
  return { ...guard, extensionTools: { ...guard.extensionTools, scratch_dir }, resolution: { ...guard.resolution,
    domains: [...existing, { owner: DESIGN_PUBLICATION_AUTHOR, kind: 'phase_workspace', match: 'prefix', path: scratch_dir, source: '本次专业工具临时位置' }] },
    options: { ...guard.options, runtimeExcluded: [...guard.options?.runtimeExcluded ?? [], scratch_dir] } };
}

export function publicationInvocationMatches(request: SessionExecutionRequest, guard: DesignRepairInvocationGuard): boolean {
  if (!request.write_boundary) return false;
  if (guard.resolution.executionRole === 'verifier') {
    const review = asRecord(guard.material?.[1])?.publication_review;
    const signed = request.context.workInput?.material;
    if (!review || !equal(review, asRecord(signed?.segments[1])?.publication_review)
      || !equal(guard.imageInputs ?? [], signed?.imageInputs ?? [])) return false;
  }
  const previous = request.context.workInput?.material.extensionTools;
  const { scratch_dir, ...previousGrant } = previous ?? {};
  const domains = request.write_boundary.domains.filter(domain => !scratch_dir || domain.path !== scratch_dir);
  return equal(domains, guard.resolution.domains ?? [])
    && equal(previous ? previousGrant : undefined, guard.extensionTools)
    && equal(request.write_boundary.immutableInputPaths ?? [], guard.resolution.immutableInputPaths ?? [])
    && equal(request.snapshot_options?.includeFiles ?? [], guard.options?.includeFiles ?? [])
    && equal(request.snapshot_options?.ownedPrefixes ?? [], guard.options?.ownedPrefixes ?? []);
}

function checkHandback(outcome: DesignRepairInvokeOutcome, guard: PublicationInvocationGuard): string | undefined {
  if (!outcome.preSnapshot || !outcome.postSnapshot) return '缺少写作调用或实际交回的文件依据。';
  const windows = phaseWriteWindows(outcome.preSnapshot, outcome.bindingSnapshot ?? null, outcome.postSnapshot);
  if (windows.kind === 'unverifiable') return managedDshPreflightDetail(outcome) || (!outcome.ok && guard.resolution.executionRole === 'verifier')
    ? undefined : '本次写作范围不可核实。';
  const outside = [...windows.beforeBinding, ...windows.returned].filter(change =>
    workUnitWriteDisposition(guard.resolution, change.path, guard.options, change.how === 'added') !== 'allowed');
  if (outside.length && !guard.resolution.domains.length && guard.resolution.executionRole === 'author') return '本次只获准核收，核收期间有文件变化，不能采信：'
    + [...new Set(outside.map(change => change.path))].join('、');
  if (outside.length) return (guard.publicationScope.declarations.length ? '写作窗口发现本单获准写域之外的变化：' : '写作窗口发现本单正文以外的变化：')
    + [...new Set(outside.map(change => change.path))].join('、');
  return undefined;
}

function publicationInvocationWaiting(input: DesignPublicationRequest, outcome: DesignRepairInvokeOutcome, independent = false): DesignPublicationResult {
  const preflight = managedDshPreflightDetail(outcome);
  return waiting(input, outcome.detail || (independent ? '本单独立审读尚未实际交回。' : '本单专用写作尚未交回。'),
    preflight ? '按所报条件核正本次受管角色配置或原模型绑定，沿本单原请求及已有合法成果继续。'
      : independent ? '接回准确独立读者并取得实际整稿结论。' : '恢复同一写作运输后继续本单交付。');
}

/** Files that this author call created or changed, compared from its own two snapshots. */
function publicationWrites(outcome: DesignRepairInvokeOutcome): string[] {
  const delta = outcome.preSnapshot && outcome.postSnapshot && diffPhaseInvocationSnapshots(outcome.preSnapshot, outcome.postSnapshot);
  return delta?.kind === 'changed' ? delta.changes.filter(change => change.how !== 'removed').map(change => change.path) : [];
}

function publicationScratch(guard: PublicationInvocationGuard, outcome: DesignRepairInvokeOutcome): string | undefined {
  return guard.runtimeDir && outcome.invokeId && guard.extensionTools
    ? relative(guard.resolution.projectRoot, path.join(guard.runtimeDir, 'phases', DESIGN_PUBLICATION_AUTHOR, outcome.invokeId, 'scratch')) : undefined;
}

export function reusablePublicationHandback(outcome: PublicationInvocationOutcome, guard: PublicationInvocationGuard): boolean {
  if (!outcome.ok || !outcome.postSnapshot || checkHandback(outcome, guard)) return false;
  try {
    const root = guard.resolution.projectRoot;
    if (!sameRelevantPublicationFiles(guard, guard.pre, outcome.postSnapshot)) return false;
    // Replay the actual reader handback for the coordinator to assess. This is not reuse of its claimed verdict.
    if (guard.resolution.executionRole === 'verifier') return !!parsePublicationVerdict(outcome.output, 'verifier')
      && !!publicationInvocationEvidence(root, DESIGN_PUBLICATION_VERIFIER, outcome, guard.runtimeDir, true);
    if (parsePublicationVerdict(outcome.output, 'author')) return !!publicationInvocationEvidence(root, DESIGN_PUBLICATION_AUTHOR, outcome, guard.runtimeDir);
    const ready = publicationReadyReply(outcome.output);
    if (!ready || !publicationInvocationEvidence(root, DESIGN_PUBLICATION_AUTHOR, outcome, guard.runtimeDir)) return false;
    try {
      const draft = collectPublicationDraft(guard.publicationScope, '', ready, outcome.invokeId, publicationScratch(guard, outcome));
      return publicationDraftFileIdentities(root, draft)
        .every(file => outcome.postSnapshot!.entries.some(entry => entry.path === file.path && entry.kind === 'file' && entry.sha256 === file.sha256));
    } catch (error) {
      return error instanceof PublicationCollectionFinding;
    }
  } catch { return false; }
}

function sameRelevantPublicationFiles(guard: PublicationInvocationGuard, a: PhaseInvocationSnapshot, b: PhaseInvocationSnapshot): boolean {
  if (a.failureReason || b.failureReason) return false;
  const root = guard.resolution.projectRoot;
  const relevant = (snapshot: PhaseInvocationSnapshot) => snapshot.entries.filter(entry => workUnitWriteDisposition(guard.resolution, entry.path, guard.options) === 'allowed'
    || guard.resolution.immutableInputPaths?.some(file => isInsideProjectRoot(path.resolve(root, file), path.resolve(root, entry.path))));
  return equal(relevant(a), relevant(b));
}

export async function deliverDesignPublication(input: DesignPublicationRequest, authorize: 'construction' | 'closeout' | 'direct', author: PublicationExecutor,
  runtimeDir?: string, verifier?: PublicationExecutor): Promise<DesignPublicationResult> {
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
      let resumed = false;
      let checkedArchive: Pick<DesignPublicationResult, 'reason' | 'unlock_condition' | 'receipt'> | undefined;
      let recoveredReceipt: string | undefined;
      let submittedResponse = input.publicationResponse;
      let reviewRestart = input.publicationResponse ? undefined : input.reviewRestart;
      const reviewedScopes = new Set<string>();
      const adoptValidation = (plugin: string) => {
        const selected = selectPublicationValidation(root, input.frameworkRoot, plugin, state.validation);
        if (selected && !equal(state.validation?.adopted, selected.adopted)) {
          state.validation = { adopted: selected.adopted };
          saveState(stateFile, state);
        }
        return selected;
      };
      // A readback proves its own operation. Re-enter the current decision and actual draft after I/O before reporting delivery or releasing construction.
      for (;;) {
        let original = readOriginal(input);
        if (!original?.prepared.intake || original.prepared.originGap) {
          return waiting(input, '本单原请求或真实用户暂不可核实。', '用本单原请求路径及准确原生用户消息继续。', 'human');
        }
        input.deadline = original.prepared.userDeadlineAt;
        const assessment = await preparePublicationDecision(input, original, state);
        original = assessment.original;
        const { intent } = original;
        const { decision } = assessment;
        let stateChanged = false;
        if (decision && !equal(state.decision, decision)) { state.decision = decision; stateChanged = true; }
        if (decision && decision.mode !== 'none' && retainPublicationReferences(input, original, state)) stateChanged = true;
        if (stateChanged) saveState(stateFile, state);
        // An original operation may have produced its receipt before a withdrawal or interruption. Reading it does not create a new external write.
        if (state.pending && matchesArchiveTarget(state.pending, input, original.source) && readArchiveReceipt(root, state.pending)) {
          state.success = state.pending;
          if (state.pending.correction) state.applied_correction = state.pending.correction;
          delete state.pending;
          saveState(stateFile, state);
        }
        const preview = intent?.preview_only === true;
        if (decision?.reason && !preview) return waiting(input, decision.reason, decision.unlock_condition ?? '沿原请求核实本单出版决定。',
          decision.reason.startsWith('本单明确不要稿') || decision.reason.startsWith('本单有多个') ? 'human' : 'external');
        const mode = preview ? 'local' : decision?.mode ?? 'none';
        if (mode === 'none') {
          if (state.feedback && !state.feedback.closed) { state.feedback.closed = true; saveState(stateFile, state); }
          return { status: 'skipped', reason: '本单没有实际成文义务。' };
        }
        if (submittedResponse) {
          storePublicationResponse(input, state, submittedResponse, stateFile);
          submittedResponse = undefined;
        }
        const authorization = archiveAuthority(intent);
        const archiveCanWait = authorize === 'construction' && mode === 'archive'
          && (!intent?.archive_before_construction && !intent?.construction_waits_for_approval
            || input.constructionStarted && archiveOrderReleased(input, original, state));
        // 用户这次只问归档结果：核完原操作就交回，不派作者、不补审、不改稿。
        const resultOnly = !!intent && !preview && mode === 'local' && onlyAsksArchiveResult(intent.evidence.quote);
        if (input.signal?.aborted || input.deadline && !(Date.parse(input.deadline) > Date.now())) {
          return waiting(input, '已到本请求截止或已取消。', '由原入口按本请求授权接续。', 'human');
        }
        if (state.feedback && state.feedback.response && !currentPublicationResponse(root, state.feedback, { includePendingOwner: true })) {
          delete state.feedback.closed;
          if (state.feedback.role === 'verifier' && state.feedback.target === 'verifier'
            && (state.feedback.response_role ?? state.feedback.role) === 'verifier') {
            // A changed supplemental observation is no longer current reader evidence. Retain the actual finding,
            // and require the new independent result to stand on the now-current material.
            delete state.feedback.response;
            delete state.feedback.response_evidence;
            delete state.feedback.response_pending_owner;
            delete state.feedback.response_role;
            delete state.feedback.response_draft_sha256;
          } else state.feedback.target = 'owner';
          saveState(stateFile, state);
        }
        const activeFeedback = state.feedback?.closed ? undefined : state.feedback;
        const response = currentPublicationResponse(root, state.feedback);
        if (!resultOnly && activeFeedback?.target === 'owner' && !response) return feedbackResult(input, activeFeedback, 'needs_owner');
        if (!resultOnly && activeFeedback?.target === 'owner' && response && response.feedback_invoke_id !== activeFeedback.feedback_invoke_id) {
          return feedbackResult(input, activeFeedback, 'waiting', 'no_progress_guard: 当前仍是已查证但未解决的同一问题，需要新增实际事实。');
        }
        const selection = selectBindings(input, mode, original.source, decision?.rule?.plugin, original.prepared);
        const { action, knowledge } = selection;
        if (!knowledge?.absPath || !knowledge.document) {
          return waiting(input, selection.problem || '本单成果的写作知识或成果入口声明不可用。', '在宿主启用本单提供方的写作知识与成果入口声明。');
        }
        const outputRoot = publicationOutputRoot(input, original, state);
        const requestFile = relative(root, original.requestFile);
        const { source } = original;
        if (!archiveCanWait && mode === 'archive' && (state.pending && !matchesArchiveTarget(state.pending, input, source)
          || state.success && !matchesArchiveTarget(state.success, input, source))) {
          return waiting(input, '本单归档目标与已记录的归档不同。', '沿新目标的真实取材与授权发起独立归档。', 'human');
        }
        let lastReadback = !archiveCanWait && mode === 'archive' && state.success ? readArchiveReceipt(root, state.success) : undefined;

        let reported: RemoteVersion | undefined;
        /** 本次回件是否已把原操作的实际后果逐件说清。 */
        let accounted = false;
        const runPending = async (pending: NonNullable<PublicationState['pending']>, recoverOnly: boolean, resume?: ReturnType<typeof resumableArchive>) => {
          let verified = readArchiveReceipt(root, pending);
          if (!verified) {
            if (!action) return waiting(input, '本单归档动作不可用。', '恢复本单已采用的归档动作。');
            const revised = readOriginal(input);
            if (!revised?.intent || revised.prepared.originGap || !recoverOnly && revised.intent.publication !== 'archive' || revised.source?.plugin_id !== action.ability
              || !matchesArchiveTarget(pending, input, revised.source) || revised.requestFile !== original.requestFile) {
              return waiting(input, '本单当前原话或目标不再授权回传。', '由真实用户确认本单目标及归档意图。', 'human');
            }
            if (input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now()) {
              return waiting(input, '已到本请求截止或已取消。', '由原入口按本请求授权接续。', 'human');
            }
            const currentBinding = selectBindings(input, mode, revised.source, decision?.rule?.plugin);
            if (!currentBinding.ready || currentBinding.action?.absPath !== action.absPath || currentBinding.knowledge?.document !== knowledge.document) {
              return waiting(input, '本单回传绑定已变化。', '核实当前已启用的发布动作后继续。');
            }
            const permitted = revisedBaseline(revised.intent, lastReadback ?? remoteBaseline(revised.source.remote_baseline), state.applied_correction);
            // 续写可以凭较新的有效归档授权，首写只认签发时的那一条。
            if (!recoverOnly && (!resume && pending.authorization !== archiveAuthority(revised.intent) || pending.archive_binding !== archiveBindingIdentity(currentBinding.action!)
              || !state.draft || !deliveryCurrent() || !equal(pending.payload.document, state.draft.document)
              || !sameArchive(pending, state.draft.document, archiveSelected()) || currentBasis() !== basis
              || !equal(permitted?.version, pending.payload.baseline))) {
              return resume ? waiting(input, '原归档已部分写入，当前稿件、附件、用途或基线与原操作不同，不能补进原操作。',
                `请核对当前远端版本。确需以当前稿覆盖时，请将下面一行作为真实用户消息回复，再沿本单原入口受理更正。\n${overwriteConfirmation(pending.payload.locator, resume.resume_baseline)}`, 'human')
                : waiting(input, '成文或设计输入已改变。', '重读当前正式设计后继续本单归档。');
            }
            // 只有这次新写确实凭用户对该版本的覆盖确认，才把确认交给渠道。查询旧结果和续写原操作都不算新的确认。
            const confirmed = !recoverOnly && !resume && permitted?.correction && permitted.correction === pending.correction ? permitted : undefined;
            const response = await runDesignExtensionAction(root, action, { ...pending.payload, project_root: root,
              output_root: relative(root, outputRoot), operation_id: archiveOperationId(pending.payload), receipt_path: pending.receipt, recover_only: recoverOnly,
              attachment_uses: pending.attachment_uses, expected_references: pending.expected_references, requires_reference_evidence: pending.requires_reference_evidence,
              overwrite_confirmation: confirmed ? { ...confirmed.version, user_ref: 'user_message:' + confirmed.correction } : null, ...resume },
            { deadline: input.deadline, signal: input.signal, frameworkRoot: input.frameworkRoot });
            if (response.status !== 'success') {
              // 给出的逐件结果对不上本次操作的文件时，等于一件都没核清。
              const parts = response.parts === undefined ? undefined : archiveParts(response.parts, pending.payload) ?? archiveParts([], pending.payload)!;
              accounted = parts ? parts.every(part => part.state !== 'unknown') : response.reason === 'version_conflict' && !pending.parts;
              const partial = parts?.some(part => part.state !== 'not_written');
              reported = remoteVersion(response.remote_version);
              // 部分成功保留在原操作上，不能当成全部未发重放。没有给出逐件结果的回件核不清旧账，也不能凭它续写。远端被别人改过时同样不续写。
              if (partial) pending.parts = parts;
              else if (parts) delete pending.parts;
              if (partial && reported && response.reason !== 'version_conflict') pending.partial_version = reported;
              else delete pending.partial_version;
              const unsent = response.reason === 'not_written' && recoverOnly && (parts ? !partial : response.parts === undefined && !pending.parts);
              if (unsent && state.pending === pending) delete state.pending;
              saveState(stateFile, state);
              if (unsent) return undefined;
              const remote = response.reason === 'version_conflict' ? reported : undefined;
              const unlock = remote
                ? `请核对当前远端版本。确需覆盖时，请将下面一行作为真实用户消息回复，再沿本单原入口受理更正。\n${overwriteConfirmation(pending.payload.locator, remote)}`
                : response.unlock_condition;
              return waiting(input, response.reason, unlock, response.reason === 'version_conflict' ? 'human' : 'external');
            }
            verified = response.receipt === pending.receipt ? readArchiveReceipt(root, pending) : undefined;
            if (!verified) return waiting(input, '宿主回执未证明本次目标、版本和正文均已读回。', '由宿主适配方按本单实际写入结果恢复脱敏读回回执。');
            // 读回由当前归档动作核实，动作换版不必为同一内容重传。
            pending.archive_binding = archiveBindingIdentity(currentBinding.action!);
          }
          delete pending.parts;
          delete pending.partial_version;
          state.success = pending;
          lastReadback = verified;
          if (pending.correction) state.applied_correction = pending.correction;
          if (state.pending === pending) delete state.pending;
          saveState(stateFile, state);
          return { status: 'archived' as const, document: pending.payload.document.path, receipt: pending.receipt };
        };

        const earlier = archiveCanWait ? undefined : state.pending ?? (resultOnly ? state.success : undefined);
        if (!archiveCanWait && mode === 'archive' && state.pending) {
          const pending = state.pending;
          const carried = await runPending(pending, true);
          if (carried?.status !== 'waiting') continue;
          const authority = revisedBaseline(intent, undefined, state.applied_correction);
          if (reported && authority?.correction && authority.correction !== pending.correction && equal(authority.version, reported)) {
            const unknown = pending.parts?.filter(part => part.state === 'unknown').map(part => part.path);
            if (!accounted) return waiting(input, `原归档还有未核清的件：${unknown?.length ? unknown.join('、') : '渠道本次没有说清正文和附件各自的结果'}。新的覆盖确认不能代替核实。`, '由渠道核清这些件的实际结果后，沿原请求继续。');
            // 没有证实别人改过，只缺整组证明：覆盖确认和换稿都补不了，原操作和待办保留，只等补核。
            if (carried.reason !== 'version_conflict' && pending.parts?.every(part => part.state === 'confirmed')) {
              // 确认说的正是原操作这一版，随它一并用掉。说的是新稿的留着，核清后再据它另写。
              if (intent!.archive_version && isConfirmedVersion(intent!.archive_version, pending.payload.document, { ...pending, attachments: pending.payload.attachments },
                declaredPurpose(declaredPublicationOutputs(root, outputRoot, knowledge)))) {
                Object.assign(pending, { authorization: archiveAuthority(intent), correction: authority.correction });
                saveState(stateFile, state);
              }
              return carried;
            }
            // 旧后果已核清，有权人又就刚核到的远端版本给出新的覆盖基线，原操作到此为止，剩余件不并入新操作。
            delete state.pending;
            saveState(stateFile, state);
            continue;
          }
          // 旧后果全部核清后，才沿下面的当前稿件与授权核实另行补传剩余件。
          if (state.pending !== pending || !resumableArchive(pending)) return carried;
        } else if (earlier && !preview && !checkedArchive && matchesArchiveTarget(earlier, input, source)) {
          if (intent?.platform_declined) {
            checkedArchive = { reason: `${state.pending ? '原归档操作的结果还没有核清' : '本地记录中上次归档已经读回确认'}。按用户要求没有访问外部平台，原操作记录已保留。`,
              ...(state.pending ? { unlock_condition: '用户允许访问平台或要求核实结果后，沿原请求核实原操作。' } : {}) };
            continue;
          }
          // 当前没有归档授权，只核原操作的结果。整次办理不补发也不首写，核不清时不挡本地交付。
          const checked = await runPending(earlier, true);
          const parts = state.pending?.parts?.map(part => `${part.path} ${part.state}`).join('、');
          checkedArchive = checked?.status === 'archived' ? { receipt: checked.receipt, reason: '原归档操作已核清，远端读回成立。本次没有新写。' }
            : checked ? { reason: `原归档操作尚未全部完成：${checked.reason}${parts ? `（${parts}）` : ''}。本次没有新写。`, unlock_condition: checked.unlock_condition }
              : { reason: '原归档操作经渠道核实整次未写。本次没有新写。' };
          continue;
        }
        if (resultOnly) {
          checkedArchive ??= { reason: '本单没有登记过归档操作。' };
          const document = state.draft?.document.path;
          if (!readPublicationCompletion(input).local_current) return { ...waiting(input, `${checkedArchive.reason}当前本地稿没有适用的正式收件，本次只核结果，没有改动它。`,
            ['需要更新正式稿或继续归档时，请在原请求中说明。', checkedArchive.unlock_condition].filter(Boolean).join(' '), 'human'),
            ...(document ? { document } : {}), ...(checkedArchive.receipt ? { receipt: checkedArchive.receipt } : {}) };
        }
        if (!archiveCanWait && mode === 'archive' && state.success && !lastReadback) {
          if (recoveredReceipt === state.success.receipt) return waiting(input, '上次恢复的归档读回原件在本次核对中再次缺失。', '恢复原回执并保留实际远端结果后继续。');
          recoveredReceipt = state.success.receipt;
          const recovered = await runPending(state.success, true);
          if (!recovered || recovered.status === 'waiting') return recovered ?? waiting(input, '上次已确认归档的远端读回尚无法恢复。', '核对原操作的实际远端结果。');
          continue;
        }

        // Recover any previous unknown remote operation before examining new
        // publication originals or requiring the new candidate to be complete.
        const references = publicationReferenceInputs(input, original, state);
        if (references.gap) return publicationSourceWaiting(input, original, references.gap);
        const current = publicationBasis(input, original, true, references);
        const validator = adoptValidation(knowledge.ability);
        if (validator && !validator.binding.enabled) return waiting(input, `本单已采用的专业检查不可用：${validator.binding.id} ${validator.binding.reason ?? ''}`,
          '恢复本单已采用的只读专业校验后继续。');
        const knowledgePath = relative(root, knowledge.absPath);
        const rulePaths = decision?.rule?.rule_refs.map(ref => ref.path.split('#', 1)[0]) ?? [];
        const responsePaths = publicationResponsePaths(root, outputRoot, knowledge, state.feedback, response);
        const sources = [...new Set([...current.sources, knowledgePath, ...rulePaths, ...responsePaths])];
        const protectedInputs = publicationProtectedInputs(root, stateFile, state);
        const restrictions = publicationPathRestrictions(root, outputRoot, original);
        const engineering = publicationKnowledge(input);
        const scope = resolvePublicationWriteScope(root, outputRoot, knowledge, DESIGN_PUBLICATION_AUTHOR, sources, restrictions.excluded, restrictions.only, protectedInputs);
        const documentPath = scope.document;
        const target = path.resolve(root, documentPath);
        const receiveOnly = intent?.receive_only === true;
        if (receiveOnly && !fs.statSync(target, { throwIfNoEntry: false })?.isFile()) return waiting(input, `没有可核收的现稿：${documentPath}`,
          '把现有成果放在本单提供方声明的成果位置，或由用户同意另行写稿后续办。', 'human');
        const extensionTools = receiveOnly ? undefined : publicationToolGrant(input, knowledge, scope, current, original.source, engineering?.files);
        if (!state.output_root) { state.output_root = relative(root, outputRoot); saveState(stateFile, state); }
        const currentBasis = () => {
          const effective = readOriginal(input);
          if (!effective || effective.prepared.originGap) throw new Error('本单当前原始依据不可核实。');
          return publicationDraftBasis(input, effective, mode, decision);
        };
        const basis = currentBasis();
        const validationFor = (draft: PublicationDraft) => {
          const effective = readOriginal(input);
          if (!effective || effective.prepared.originGap) throw new Error('本单当前原始依据不可核实。');
          return currentPublicationValidation(input, effective, state, knowledge.ability, () => publicationBasis(input, effective, false), draft);
        };
        const reviewFor = (draft: PublicationDraft, selected: ExtensionBinding) => {
          const effective = readOriginal(input);
          if (!effective || effective.prepared.originGap) throw new Error('本单当前原始依据不可核实。');
          const latest = publicationBasis(input, effective, false);
          return publicationReviewMaterial(input, draft, selected, effective, state, { ...latest, description: currentPublicationDescription(input, effective, state, knowledge, latest, draft) });
        };
        const descriptionFor = (draft: PublicationDraft) => {
          const effective = readOriginal(input);
          if (!effective || effective.prepared.originGap) throw new Error('本单当前原始依据不可核实。');
          return currentPublicationDescription(input, effective, state, knowledge, publicationBasis(input, effective, false), draft);
        };
        /** Interpret exactly the signed candidate once. A provider without its own interpretation yields nothing to record. */
        const describe = async (draft: PublicationDraft): Promise<{ waiting: DesignPublicationResult } | { description?: PublicationDescription }> => {
          const material = descriptionFor(draft);
          if (!material || material.saved) return { description: material?.saved };
          const { implementation } = material;
          const outcome = await runPublicationReadAction(input, original!, state, stateFile, runtimeDir, '专业解析', knowledge,
            { ...material, script: implementation.script, dependencies: implementation.description_inputs });
          if ('waiting' in outcome) return outcome;
          if (currentBasis() !== basis || descriptionFor(draft)?.scope_sha256 !== material.scope_sha256) {
            return { waiting: waiting(input, '专业解析期间本单实际稿件或有效依据已变化。', '重新核对当前同版实物并继续。') };
          }
          const description = parsePublicationDescription(outcome.result, material);
          return description ? { description }
            : { waiting: waiting(input, '本单专业解析的适用范围、对象或引用不可核实。', '由扩展维护方核正实际解析结果后续办。') };
        };
        const decisionCurrent = () => {
          const effective = readOriginal(input);
          if (!effective || effective.prepared.originGap) return false;
          const candidates = ruleCandidates(input, effective.prepared);
          if (!state.decision) return !candidates.length;
          return publicationDecisionCurrent(input, effective, state, candidates);
        };
        const deliveryCurrent = () => {
          try {
            if (input.signal?.aborted || input.deadline && Date.parse(input.deadline) <= Date.now()
              || state.correction || state.feedback && (!state.feedback.closed || state.feedback.response && !currentPublicationResponse(root, state.feedback))
              || !state.draft || !decisionCurrent() || currentBasis() !== basis
              || !currentPublicationDraft(scope, basis, state.draft) || !publicationDescribed({ ...current, description: descriptionFor(state.draft) })
              || !validationCurrent(state, validationFor(state.draft))) return false;
            if (!decision?.review_required) return true;
            const review = reviewKnowledge(input, knowledge.ability);
            return !!review && currentReviewReady(root, state.review, reviewFor(state.draft, review));
          } catch { return false; }
        };
        const correctionResponse = response && { explanation: response.explanation, evidence: state.feedback?.response_evidence };
        const correctionProgressBasis = sha(stableStringify({ basis, response: correctionResponse }));
        const correctionProgress = () => state.correction_progress = currentCorrectionProgress(state.correction_progress, correctionProgressBasis);
        const existingDraft = currentPublicationDraft(scope, basis, state.draft);
        // 从这里起是重新办理，不再是已经了结的那次交付。
        if (state.delivered && !(deliveryStands(original, state) && deliveryCurrent())) { delete state.delivered; saveState(stateFile, state); }
        /** 直办的开工前交稿还欠着后面的施工，不算办完。 */
        const settled = (result: DesignPublicationResult): DesignPublicationResult => {
          const delivered = { user_id: intent?.evidence.user_id ?? original!.prepared.intake!.user.id, document: state.draft!.document };
          if (authorize === 'direct' && !equal(state.delivered, delivered)) { state.delivered = delivered; saveState(stateFile, state); }
          return result;
        };
        const attachments = mode === 'archive' ? namedArchiveCopies(root, scope, intent) : undefined;
        if (attachments?.missing.length && !scope.declarations.some(item => item.delivery === 'archive')) return waiting(input,
          '用户点名的随传件没有可用的归档声明位置：' + attachments.missing.map(item => item.source_ref).join('、'), '由提供方声明可随稿归档的位置，或由用户更正随传件后继续。');
        const archiveSelected = () => archiveSelection(root, original!, state, scope, state.draft!, knowledge);
        const correction = state.correction;
        if (correction && !publicationEvidenceCurrent(root, correction.author)) return waiting(input, '本单机器差距关联的实际作者交回原件不可核实。', '恢复本次作者的实际交回原件后继续。');
        const priorValidation = existingDraft && correction?.source === 'validator' ? validationFor(state.draft!) : undefined;
        const validationCorrection = correction?.source === 'validator' && (!existingDraft || priorValidation?.matchesScope(correction.scope_sha256));
        const authorFeedback = !!activeFeedback && (activeFeedback.target === 'author' || activeFeedback.target === 'owner' && !!response);
        /** 只读核收凭依据和现稿实物认出差距还在不在。 */
        const receivedScope = (snapshot: PhaseInvocationSnapshot) => sha(stableStringify({ basis, artifacts: snapshot.entries.filter(entry =>
          scope.domains.some(domain => entry.path === domain.path || entry.path.startsWith(domain.path + '/'))) }));
        const authorGuard = () => publicationWriteGuard(input, scope, protectedInputs, restrictions.excluded, runtimeDir, extensionTools, lock.ownerId, receiveOnly);
        /** Hand one receipt's complete set of correctable differences back to its author, counting that handback once. */
        const returnToAuthor = (finding: PublicationCollectionFinding, evidence: PublicationInvocationEvidence, received: PublicationReadyReply, observed: PhaseInvocationSnapshot) => {
          const next: PublicationCorrection = { source: 'collector', author: evidence,
            scope_sha256: receiptCorrectionScope(basis, scope, received, observed, correctionResponse), findings: finding.findings, ready: received };
          const progress = correctionProgress();
          const change = observeCollectorFailure(progress, finding, scope, received, observed);
          const consumed = consumeCorrectionFailure(progress, evidence.invoke_id, !!correction, change.improved, change.regression, sameCorrection(correction, next, change.sameIssues));
          if (consumed.paused || consumed.replay && correction?.paused) next.paused = true;
          state.correction = next;
          saveState(stateFile, state);
          return next.paused || consumed.replay ? correctionWaiting(input, next) : undefined;
        };
        const receiptGaps = receiveOnly && existingDraft ? [...(activeFeedback?.target === 'author' && response?.feedback_invoke_id !== activeFeedback.feedback_invoke_id ? activeFeedback.findings : []),
          ...(validationCorrection ? correction!.findings : [])] : [];
        if (receiptGaps.length) return receiptGap(input, documentPath, receiptGaps, activeFeedback?.feedback_invoke_id);
        if (receiveOnly && attachments?.missing.length) return receiptGap(input, documentPath, attachments.missing.map(item => ({ kind: 'counterexample', problem: `点名的随传件没有可用副本：${uncopiedAttachment(item)}`,
          evidence: [item.source_ref], close_condition: '在已声明的归档位置备好唯一的同字节副本。' })));
        if (authorFeedback || !existingDraft || attachments?.missing.length || correction?.source === 'collector' || validationCorrection) {
          if (intent?.publication_waits_for_approval) return waiting(input, '原请求要求批准后成文，当前尚无成文批准，未派写作。',
            '待有权人明确批准本单成文后，沿原请求受理该用户消息，显式设置 publication_waits_for_approval:false，再续办。', 'human');
          const guard = authorGuard();
          guard.resumeInvocationId = correction?.author.invoke_id ?? (activeFeedback?.role === 'author' ? activeFeedback.feedback_invoke_id : state.draft?.author_invocation);
          if (guard.pre.failureReason) return waiting(input, '写作前的授权文件范围不可核实。', '恢复本单材料的可读性后重试。');
          if (receiveOnly && activeFeedback?.role === 'author' && response?.feedback_invoke_id !== activeFeedback.feedback_invoke_id
            && activeFeedback.scope_sha256 === receivedScope(guard.pre)) return receiptGap(input, documentPath, activeFeedback.findings, activeFeedback.feedback_invoke_id);
          if (correction?.paused && (correction.source === 'collector' && correction.ready
            && receiptCorrectionScope(basis, scope, correction.ready, guard.pre, correctionResponse) === correction.scope_sha256
            || correction.source === 'validator' && priorValidation?.matchesScope(correction.scope_sha256))) return receiveOnly ? receiptGap(input, documentPath, correction.findings) : correctionWaiting(input, correction);
          const writable = scope.declarations.length ? `本单获准写入：${documentPath}\n${scope.declarations.map(item => `- ${item.path}${item.match === 'directory' ? '/' : ''}（${item.purpose}，${item.delivery}${item.required || item.delivery === 'archive' && item.match === 'exact' ? '，必需' : ''}${item.editor_source_required ? '，须交唯一实际编辑源关系' : ''}）`).join('\n')}` : `唯一可写文件：${documentPath}`;
          const instruction = [receiveOnly ? `你是本单现有成果的核收者，只有只读权限，不得新建、修改或删除任何文件。成果入口：${documentPath}。${scope.declarations.length
            ? '已声明的成果位置：\n' + scope.declarations.map(item => `- ${item.path}${item.match === 'directory' ? '/' : ''}（${item.purpose}，${item.delivery}${item.required ? '，必需' : ''}${item.editor_source_required ? '，须有唯一实际编辑源' : ''}）`).join('\n') : ''}\n正式输入摘要：${basis}。`
              : `你是本单附带成果的专用作者。${writable}。正式输入摘要：${basis}。`,
            `先完整读取提供方的写作知识：${knowledgePath}。内容、格式和判法以它为准。`,
            `本单已受理的用户原话：\n${JSON.stringify(current.userMessages)}`,
            `原请求、设计及已核实材料：\n${sources.filter(file => file !== knowledgePath).map(file => '- ' + file).join('\n')}`,
            ...current.sourceNotices,
            ...(engineering?.files.length ? ['宿主共用的工程知识（只读，按本单实际内容选用，依据引用条目原件，清单只供查找）：\n' + engineering.files.map(file => '- ' + file).join('\n')] : []),
            ...feedbackMaterial(root, state.feedback),
            ...outstandingReviewMaterial(state),
            ...correctionMaterial(state),
            ...(authorFeedback && !receiveOnly ? ['本单原作者已收到上述实际差距或查证事实。可在现有写域内修正成果或据原件澄清。正式依据/工程范围的问题须给原责任方处理，不伪造全部完成；缺证只能说明真实缺口。'] : []),
            ...(extensionTools ? [`本单已获准的本地工具绑定：${extensionTools.bindings.map(tool => `${tool.id}（${tool.ref}）`).join('、')}。DSH 使用 extension_tool(binding_id,input,output)，路径为宿主相对路径（单项或数组）；其他已获准命令的客户端按写作知识调用同一具体离线工具。核实际输出及显示，可在同次写作内自主修正。临时查看仅使用本调用核准的 scratch，不写入正式成果。`] : []),
            ...(intent?.named_attachments?.length && mode === 'archive' ? ['用户点名随稿归档的原件如下。在已声明的归档位置各放一份同名的同字节副本，不改原件。正文没有实际引用时不造链接，也不列入正式资源：\n'
              + intent.named_attachments.map(item => `- ${item.source_ref}（${item.purpose}）`).join('\n')
              + (attachments!.missing.length ? '\n尚缺副本：' + attachments!.missing.map(uncopiedAttachment).join('、') : '')
              + (existingDraft && !authorFeedback && !correction ? '\n当前正文和正式资源仍适用，只补齐或理清副本，原样交回清单。' : '')] : []),
            ...(current.acceptanceIds ? ['本单正式绑定的验收编号：' + current.acceptanceIds.join('、')] : []),
            ...(preview ? ['本次只交可读初稿，不做正式检查、独立审读、归档或施工。材料不全时先写已核实的部分，并在稿中标明依据的版本、尚未确认和待补的内容，不因此停下。'] : []),
            ...(current.basis.kind === 'trivial' && !current.undesigned ? [`本单为特别简单的真实修改，无正式蓝图或 CU。核实原话、当前目标${current.targets.length ? '：' + current.targets.join('、') : '及已知文件'}，区分已实现/已验证事实与预期。${authorize === 'construction' ? '施工前只能描述预期。' : '按当前实际目标核实结果；原有正确稿可直接保留。'}`] : []),
            receiveOnly ? '逐项对照写作知识、正式依据和业务原件，核对现稿、正式资源、编辑源和必要查看件。都成立时按实际文件交回清单。任何一处需要改动实物，包括缺资源、缺编辑源或缺查看件，都按 needs_owner 逐条报告差距和关闭条件，不代为修改。'
              : '只依据本单实际材料成文，未核完整的信息照实说明。成果入口已有内容时先核对它和所用资源，正确的原样保留并交回，不为重新登记而改写。',
            ...(scope.declarations.length ? ['正文和必要资源已实际就绪后，最终回报 JSON {"status":"ready","document":"<项目相对成果入口>","resources":["<实际正式资源>"],"editor_sources":[{"resource":"<实际成果>","source":"<唯一编辑源>"}],"view_paths":["<已有实际查看入口>"]}。resources 须列全本次正式资源，目录里没有列出的旧文件保留不动、不算本次成果；本次新写却不属于成果的文件请删除。标记需要编辑源的每份实际正式资源都须提供其唯一真实编辑源关系（可指成果入口内的片段）。应传成员和名字由宿主声明决定。'] : ['正文及必需事实确实准备好后，最终回报 JSON {"status":"ready"}。']),
            '若发现需要原请求责任方处理的问题，可保留已有半稿，最终回报 JSON {"status":"needs_owner","findings":[{"kind":"counterexample","problem":"具体问题与实际影响","evidence":["原话/正式依据/可核原件路径"],"close_condition":"继续写作前需解决的问题或补充事实"}]}。缺实际证据时可用 kind:missing_evidence。',
            PUBLICATION_REPLY_FORMAT,
            '不完整不得这样回报。不可调用外部平台、归档脚本、目标施工或其它委派，不读取凭据，不改设计、来源、配置和回执。'].join('\n\n');
          if (!receiveOnly) fs.mkdirSync(path.dirname(target), { recursive: true });
          const outcome = await author(instruction, guard, input.deadline);
          if (outcome.handoff) return { status: 'handoff' };
          if (!outcome.ok && (!outcome.preSnapshot || !outcome.postSnapshot)) return publicationInvocationWaiting(input, outcome);
          const violation = checkHandback(outcome, guard);
          if (violation) return waiting(input, violation, '保全现场，由实际写入方恢复本单获准写域以外的越界写入。', 'human');
          if (!outcome.ok) return publicationInvocationWaiting(input, outcome);
          const needsOwner = parsePublicationVerdict(outcome.output, 'author');
          if (needsOwner) {
            const evidence = publicationInvocationEvidence(root, DESIGN_PUBLICATION_AUTHOR, outcome, runtimeDir);
            if (!evidence) return waiting(input, '本单实际作者交回身份不可核实。', '恢复本次准确原调用结果后继续。');
            if (currentBasis() !== basis) return waiting(input, '作者交回期间本单正式输入已变化。', '按当前真实依据核对本次问题后继续。');
            if (receiveOnly) {
              // 差距都在现稿上，等用户改好或同意修改，不等别人答复。
              state.feedback = publicationFeedback('author', 'author', receivedScope(outcome.postSnapshot!), needsOwner.findings, evidence);
              delete state.draft;
              saveState(stateFile, state);
              return receiptGap(input, documentPath, needsOwner.findings, evidence.invoke_id);
            }
            const next = publicationFeedback('author', 'owner', partialPublicationScope(basis, guard, outcome), needsOwner.findings, evidence);
            const repeated = activeFeedback?.role === 'author' && !!response && activeFeedback.scope_sha256 === next.scope_sha256 && equal(activeFeedback.findings, next.findings);
            if (repeated) {
              retainPublicationResponse(root, next, activeFeedback);
            }
            state.feedback = next;
            if (state.correction) state.correction.author = evidence;
            delete state.draft;
            saveState(stateFile, state);
            if (repeated) return feedbackResult(input, next, 'waiting', 'no_progress_guard: 已交回实际处理说明，原作者仍遇到同一未解决问题。');
            return feedbackResult(input, next, 'needs_owner');
          }
          const ready = publicationReadyReply(outcome.output);
          if (!ready) return waiting(input, '本单作者尚未交回明确的成稿结果。', `保留已完成实物，沿原请求补交 ready 或 needs_owner 回报。${PUBLICATION_REPLY_FORMAT}`);
          const evidence = publicationInvocationEvidence(root, DESIGN_PUBLICATION_AUTHOR, outcome, runtimeDir);
          if (!evidence) return waiting(input, '本单实际作者交回身份不可核实。', '恢复本次准确原调用结果后继续。');
          if (currentBasis() !== basis) return waiting(input, '作者交回期间本单正式输入已变化。', '按当前真实依据核对本次作者成果后继续。');
          let draft: PublicationDraft;
          const written = [...publicationWrites(outcome), ...undisclosedPublicationFiles(currentCorrectionProgress(state.correction_progress, correctionProgressBasis))];
          try {
            const named = mode === 'archive' ? namedArchiveCopies(root, scope, intent) : undefined;
            draft = collectPublicationDraft(scope, basis, ready, outcome.invokeId, publicationScratch(guard, outcome),
              { written, attached: named?.copies.map(copy => copy.sha256), uncopied: named?.missing });
          }
          catch (error) {
            if (!(error instanceof PublicationCollectionFinding)) return waiting(input, (error as Error).message, '按当前原请求核实实际交回和权限后继续。');
            // Interpret what is already readable, so that physical and content differences return together.
            const described = error.partial && await describe(error.partial);
            if (described && !('waiting' in described)) error.describe(described.description?.findings ?? []);
            const observed = capturePhaseInvocationSnapshot(guard.resolution, guard.options);
            if (!outcome.postSnapshot || !sameRelevantPublicationFiles(guard, observed, outcome.postSnapshot) || currentBasis() !== basis) {
              return waiting(input, '本单实际成果或成文期间正式输入变化。', '按当前正式依据确认本单当前稿件和实际资源。');
            }
            const paused = returnToAuthor(error, evidence, receiptCorrectionReply(scope, ready, publicationScratch(guard, outcome)), observed);
            if (paused) return receiveOnly ? receiptGap(input, documentPath, paused.findings!) : paused;
            continue;
          }
          if (!publicationDraftFileIdentities(root, draft).every(file => outcome.postSnapshot?.entries.some(entry => entry.path === file.path && entry.kind === 'file' && entry.sha256 === file.sha256))
            || currentBasis() !== basis) return waiting(input, '本单实际成果或成文期间正式输入变化。', '按当前正式依据确认本单当前稿件和实际资源。');
          state.draft = draft;
          state.provider = knowledge.ability;
          state.author = receiveOnly ? { ...evidence, received: true } : evidence;
          // The handback is retained before it is interpreted, so an unavailable provider script never asks the author again.
          if (state.correction_progress || correction) rememberCollectorPass(correctionProgress(), evidence.invoke_id, !!correction, false);
          if (state.correction?.source === 'collector') delete state.correction;
          else if (state.correction) state.correction.author = evidence;
          if (state.feedback && !state.feedback.closed && authorFeedback) {
            if (decision?.review_required) state.feedback.target = 'verifier';
            else state.feedback.closed = true;
          }
          saveState(stateFile, state);
        }
        const draft = state.draft!;
        const { document } = draft;
        if (preview) return previewDelivered(input, draft, current);
        const described = await describe(draft);
        if ('waiting' in described) return described.waiting;
        if (described.description?.findings.some(finding => finding.kind === 'counterexample')) {
          if (receiveOnly) {
            state.description = described.description;
            saveState(stateFile, state);
            return receiptGap(input, documentPath, described.description.findings);
          }
          if (!state.author || state.author.invoke_id !== draft.author_invocation || !publicationEvidenceCurrent(root, state.author)) {
            return waiting(input, '本单当前整稿的实际作者交回身份不可核实。', '恢复本次准确原调用结果后继续本单交付。');
          }
          const finding = new PublicationCollectionFinding();
          finding.describe(described.description.findings);
          delete state.draft; // Its content is already known to be wrong, so it is no accepted draft.
          const paused = returnToAuthor(finding, state.author, receiptCorrectionReply(scope, { ...draft, document: document.path,
            resources: draft.resources.map(resource => resource.path) }), authorGuard().pre);
          if (paused) return paused;
          continue;
        }
        if (!equal(state.description, described.description)) {
          state.description = described.description;
          saveState(stateFile, state);
        }
        if (described.description?.findings.length) return validationEvidenceWaiting(input, described.description.findings, '解析');
        if (state.correction_progress) {
          const progress = correctionProgress();
          const improved = observeCollectorPass(progress);
          if (improved && progress.pending?.author === draft.author_invocation) progress.pending!.improved = true;
        }
        adoptValidation(knowledge.ability);
        const validation = validationFor(draft);
        if (!validationCurrent(state, validation)) {
          if (!validation) throw new Error('本单已采用的专业校验当前不可核实。');
          if (!state.author || state.author.invoke_id !== draft.author_invocation || !publicationEvidenceCurrent(root, state.author)) {
            return waiting(input, '本单当前整稿的实际作者交回身份不可核实。', '恢复本次准确原调用结果后继续专业校验。');
          }
          const outcome = await runPublicationReadAction(input, original, state, stateFile, runtimeDir, '专业校验', validation.binding,
            { ...validation, script: validation.implementation.script, dependencies: validation.implementation.validation_inputs });
          if ('waiting' in outcome) return outcome.waiting;
          const { result } = outcome;
          if (!decisionCurrent() || currentBasis() !== basis || !currentPublicationDraft(scope, basis, draft)
            || validationFor(draft)?.scope_sha256 !== validation.scope_sha256) {
            return waiting(input, '专业校验期间本单实际稿件、选择或有效依据已变化。', '重新核对当前同版实物并继续。');
          }
          const checked = parsePublicationValidationResult(result, validation);
          if (!checked) return waiting(input, '本单专业校验的实际适用范围、原件或判定不可核实。', '由扩展维护方核正实际检查结果后续办。');
          state.validation = { adopted: validation.adopted, result: { scope_sha256: validation.scope_sha256, implementation: validation.implementation, validation: checked } };
          const validationProgressScope = sha(stableStringify({ implementation: validation.implementation, acceptance: validation.input.acceptance, rule_refs: validation.input.rule_refs }));
          if (checked.status === 'findings') {
            const concrete = checked.findings.filter(finding => finding.kind === 'counterexample');
            if (!concrete.length) {
              if (state.correction?.source === 'validator') delete state.correction;
              saveState(stateFile, state);
              return validationEvidenceWaiting(input, checked.findings);
            }
            const next: PublicationCorrection = { source: 'validator', author: state.author,
              scope_sha256: validation.scope_sha256, findings: concrete };
            const progress = correctionProgress();
            // Formal validation can only assess an already valid native receipt; record that achieved baseline even on the first check.
            observeCollectorPass(progress);
            const change = observeValidation(progress, validationProgressScope, checked);
            const consumed = consumeCorrectionFailure(progress, state.author.invoke_id, false, change.improved, change.regression, sameCorrection(correction, next, change.sameIssues));
            if (consumed.paused || consumed.replay && correction?.paused) next.paused = true;
            state.correction = next;
            saveState(stateFile, state);
            if (receiveOnly) return receiptGap(input, documentPath, concrete);
            if (next.paused || consumed.replay) return correctionWaiting(input, next);
            continue;
          }
          if (state.correction_progress) {
            const progress = correctionProgress();
            observeCollectorPass(progress);
            finishCorrectionCheck(progress, observeValidation(progress, validationProgressScope, checked).improved);
          }
          if (state.correction?.source === 'validator') delete state.correction;
          saveState(stateFile, state);
        }
        if (state.correction_progress?.pending) {
          finishCorrectionCheck(state.correction_progress, false);
          saveState(stateFile, state);
        }
        if (decision?.review_required) {
          const knowledgeForReview = reviewKnowledge(input, knowledge.ability);
          if (!knowledgeForReview) return waiting(input, '本单需要独立审读，已采用提供方的审读知识不可用或不唯一。', '恢复同包实际独立审读知识后续办。');
          const material = reviewFor(draft, knowledgeForReview);
          const previous = state.review;
          const reusable = currentReviewReady(root, previous, material);
          if (!reusable) {
            if (intent?.review_declined) return reviewRefused(input, decision, documentPath);
            const sameReview = previous?.scope_sha256 === material.scope_sha256 ? previous : undefined;
            const incomplete = sameReview?.incomplete;
            if (incomplete && sameReview) {
              if (!publicationEvidenceCurrent(root, sameReview)) return waiting(input, '原独立审读回件原件暂不可核实。', '恢复准确独立调用的实际回件后续办。');
              if (incomplete.retried) {
                if (reviewRestart !== true && reviewRestart !== sameReview.invoke_id) return incompleteReviewWaiting(input, sameReview, state.feedback);
                // Persist the newly authorized question before signing it so that an attended handback can be consumed on the next step.
                reviewRestart = undefined;
                incomplete.retried = false;
                saveState(stateFile, state);
              }
            }
            if (sameReview?.verdict.status === 'waiting' && !incomplete) {
              if (!publicationEvidenceCurrent(root, sameReview)) return waiting(input, '原独立审读缺证回件暂不可核实。', '恢复准确独立调用的实际回件后续办。');
              const capabilityRestored = !!sameReview.access && sameReview.access.capability !== 'image' && input.reviewCapability?.() === 'image';
              if (!capabilityRestored) {
                if (state.feedback?.feedback_invoke_id === sameReview.invoke_id) return feedbackResult(input, state.feedback, 'waiting');
                return { ...waiting(input, '本单尚缺当前整稿必要证据。', '补足当前实际查看件或沿本单原入口提供新增可核事实后续办。'),
                  feedback_invoke_id: sameReview.invoke_id, findings: sameReview.verdict.findings };
              }
            }
            if (previous?.scope_sha256 === material.scope_sha256 && previous.verdict.status === 'needs_owner'
              && state.feedback?.target === 'verifier' && !state.feedback.closed && !reviewedScopes.has(material.scope_sha256)) {
              // 已交给原作者处理但案物和事实完全未变，继续原有反例需新的实际事实。
              return feedbackResult(input, state.feedback, 'waiting', 'no_progress_guard: 原作者处理后仍是已有反例的同版整稿，当前尚无新事实。');
            }
            if (!verifier) return waiting(input, '本单当前成果尚缺适用独立审读结论。', '接回本单当前正文的独立审读并取得适用结论。');
            if (!incomplete && reviewedScopes.has(material.scope_sha256) && state.feedback) return feedbackResult(input, state.feedback, 'waiting', 'no_progress_guard: 当前同版整稿尚有未解决反例。');
            reviewedScopes.add(material.scope_sha256);
            const guard = reviewGuard(input, scope, draft, material, publicationProtectedInputs(root, stateFile, state), runtimeDir, previous?.invoke_id);
            if (guard.pre.failureReason) return waiting(input, '本单独立审读输入暂不可核实。', '恢复实际同版正文、资源或可读依据后续办。');
            const readerSources = [...new Set([...guard.publicationScope.sources, ...material.sourcePaths])];
            const instruction = ['你是本单附带成果的独立审读者。当前仅有只读权限，直接核原始请求和当前实际成果，不由作者或其委派签收。',
              `当前审读对象与依据摘要：${material.scope_sha256}。先读提供方的审读知识 ${material.knowledgePath}，专业判法以它为准。`,
              `本单已受理的用户原话：\n${JSON.stringify(current.userMessages)}`,
              `原始业务、设计与已核事实原件：\n${readerSources.map(file => '- ' + file).join('\n')}`,
              ...current.sourceNotices,
              ...(material.engineering ? [material.engineering.text] : []),
              `当前成果入口 ${draft.document.path}，正式资源、编辑源及当前查看件：\n${JSON.stringify({ document: draft.document, resources: draft.resources, editor_sources: draft.editor_sources, views: material.views })}`,
              `提供方从当前成果解析出的对象及核验条件：\n${JSON.stringify(material.projection)}`,
              ...feedbackMaterial(root, state.feedback, material.staleViews),
              ...outstandingReviewMaterial(state),
              ...(incomplete && sameReview ? [`原实际独立回件 ${sameReview.invoke_id} 的补交条件：${state.feedback?.feedback_invoke_id === sameReview.invoke_id ? '见上述反馈' : JSON.stringify(incomplete.findings)}。只补齐本次审读的对象、真实依据和所见；有反例或确实缺证时照实交回，不虚构已取得的画面。`] : []),
              '先凭当前成果判断能否独立使用，再按用户原话、正式依据和例外反查漏项。解析出的对象只帮助定位：原话明确要求查看或点名的内容即使不在其中，也须据原话核实并如实交回。逐个对象核当前实际内容；display_required 为 true 或 source_allowed 为 false 的对象须实看当前同版画面，编辑源正确不能代替正式成果，仅文件路径、作者说明和工具成功也不能代替实际观察。无法取得必需证据时照实报告。',
              '有对象时，通过结论返回 JSON {"status":"ready","findings":[],"observations":[{"subject":"当前签入对象","basis":"source","evidence":["当前实际原件定位"],"finding":"具体所核内容及未实看的范围与理由"}]}。实际看过画面时填 basis:"display"，写明具体所见及实际依据，必要时一个对象分别给 source 和 display；没有对象且确无差距时返回 {"status":"ready","findings":[]}。有具体反例返回 {"status":"needs_owner","findings":[{"kind":"counterexample","problem":"实际差距及后果","evidence":["实际原件或当前成果位置"],"close_condition":"怎样才算修好"}]}。只有缺必需证明时返回 {"status":"waiting","findings":[{"kind":"missing_evidence","problem":"缺哪份证据与当前所见","evidence":["原件位置"],"close_condition":"如何取得必要证明"}]}。已核到的反例与必要缺证同时交齐。不得修改成果、设计、证据、状态或回执。',
              PUBLICATION_REPLY_FORMAT].join('\n\n');
            guard.material = [instruction, { publication_review: { scope_sha256: material.scope_sha256, draft, sources: readerSources,
              ...(previous ? { previous_review_invoke_id: previous.invoke_id } : {}),
              review_knowledge: material.knowledgePath, views: material.views, projection: material.projection } }];
            const outcome = await verifier(instruction, guard, input.deadline);
            if (outcome.handoff) return { status: 'handoff' };
            if (!outcome.ok && (!outcome.preSnapshot || !outcome.postSnapshot)) return publicationInvocationWaiting(input, outcome, true);
            const violation = checkHandback(outcome, guard);
            if (violation) return waiting(input, violation, '恢复被改动的当前受验原件并接回独立读者。', 'human');
            if (!outcome.ok) return publicationInvocationWaiting(input, outcome, true);
            const verdict = parsePublicationVerdict(outcome.output, 'verifier');
            const evidence = publicationInvocationEvidence(root, DESIGN_PUBLICATION_VERIFIER, outcome, runtimeDir, true);
            if (!verdict || !evidence) return waiting(input, '本单独立审读的实际身份、报告或业务结论不可核实。', `保留现稿，恢复准确独立调用并交回 status/findings。${PUBLICATION_REPLY_FORMAT}`);
            const selectedReview = reviewKnowledge(input, knowledge.ability);
            if (!decisionCurrent() || currentBasis() !== basis || !currentPublicationDraft(scope, basis, draft) || !selectedReview
              || reviewFor(draft, selectedReview).scope_sha256 !== material.scope_sha256) {
              return waiting(input, '独立审读期间本单实际稿件或有效依据已变化。', '重新核对当前同版实物并继续独立审读。');
            }
            const observationIssues = publicationReviewObservationIssues(material.projection, verdict, outcome.publicationReviewAccess);
            const reviewed: PublicationReview = { ...evidence, scope_sha256: material.scope_sha256, verdict,
              ...(outcome.publicationReviewAccess ? { access: outcome.publicationReviewAccess } : {}) };
            if (verdict.status === 'ready' && observationIssues.length) {
              const replay = sameReview?.invoke_id === evidence.invoke_id;
              reviewed.incomplete = { findings: observationIssues, retried: !!incomplete && (!replay || incomplete.retried) };
              const oldFeedback = state.feedback;
              const generated = oldFeedback?.feedback_invoke_id === previous?.invoke_id ? previous?.incomplete?.findings ?? [] : [];
              const retained = oldFeedback && !oldFeedback.closed ? oldFeedback.findings.filter(finding => !generated.some(issue => equal(issue, finding))) : [];
              const feedback = publicationFeedback('verifier', 'verifier', material.scope_sha256,
                distinctPublicationFindings([...retained, ...observationIssues]), evidence);
              retainPublicationResponse(root, feedback, oldFeedback);
              state.review = reviewed;
              state.feedback = feedback;
              saveState(stateFile, state);
              if (reviewed.incomplete.retried || replay) return incompleteReviewWaiting(input, reviewed, feedback);
              continue;
            }
            state.review = reviewed;
            if (verdict.status === 'ready') {
              if (state.feedback && !state.feedback.closed) state.feedback.closed = true;
              saveState(stateFile, state);
            } else {
              const previousFeedback = state.feedback;
              state.feedback = publicationFeedback('verifier', verdict.status === 'waiting' ? 'verifier' : 'author', material.scope_sha256, verdict.findings, evidence);
              // The actual response remains applicable to this same unclosed evidence gap or counterexample.
              retainPublicationResponse(root, state.feedback, previousFeedback);
              saveState(stateFile, state);
              if (verdict.status === 'waiting') return feedbackResult(input, state.feedback, 'waiting');
              continue;
            }
          } else if (state.feedback && !state.feedback.closed) {
            state.feedback.closed = true;
            saveState(stateFile, state);
          }
        }
        if (!deliveryCurrent()) return waiting(input, '本单实际成果、正式校验或独立审读的适用依据已变化。', '核对当前同版成果后沿原请求继续。');
        if (state.correction_progress) { delete state.correction_progress; saveState(stateFile, state); }
        if (mode === 'local') {
          const archived = state.success && !state.pending && sameArchive(state.success, document, archiveSelected()) && readArchiveReceipt(root, state.success);
          // 约定归档读回后才开工的，撤回该约定以前，本地稿不能代替读回。
          if (authorize === 'construction' && intent?.archive_before_construction && !archived) return { ...waiting(input,
            `${checkedArchive?.reason ?? ''}原请求要求归档读回后再开工，当前没有适用读回，也没有继续归档的授权。`,
            '由用户在原请求中要求继续归档，或明确施工不等归档。', 'human'), document: documentPath };
          return settled({ status: 'local', document: documentPath, ...checkedArchive });
        }
        if (archiveCanWait) return settled({ status: 'local', document: documentPath });
        // 正式本地稿已成立，缺外写条件时照样交出稿件位置并保留归档义务。
        if (!selection.ready || !action || !authorization) return { ...waiting(input, selection.problem || '本单归档动作或当前明确授权不可用。',
          '正式本地稿已可使用。在宿主安装并启用本单提供方的归档绑定、取得有效授权后续办归档。'), document: documentPath };
        const archive_binding = archiveBindingIdentity(action);
        const selected = archiveSelected();
        const grant = intent?.archive_override && archiveGrant(intent);
        const unspent = !!grant && grant.user_id !== state.applied_correction;
        // 还有未决外写时，早先那次成功的回执不能替它签收。获准覆盖的正是已写成的这个版本时，没有要覆盖的东西。
        if (!state.pending && state.success && lastReadback && sameArchive(state.success, document, selected)
          && (unspent ? equal(intent!.archive_override, lastReadback) : state.success.archive_binding === archive_binding)) {
          // 新的归档要求已由这一版满足，不留到以后的新稿上再用。
          // 用掉的确认也记在原操作上，回执日后重新补核时不会又算没用过。
          if (unspent) state.applied_correction = state.success.correction = grant!.user_id;
          const order = authorize === 'construction' && intent?.archive_before_construction
            ? intent.condition_evidence?.archive_before_construction?.session_ref : undefined;
          if (unspent || state.success.authorization !== authorization || order && state.success.construction_order !== order) {
            Object.assign(state.success, { authorization, archive_binding });
            if (order) state.success.construction_order = order;
            saveState(stateFile, state);
          }
          return settled({ status: 'archived', document: documentPath, receipt: state.success.receipt });
        }
        const partial = state.pending;
        const resume = partial && resumableArchive(partial);
        if (partial && resume) {
          partial.authorization = authorization;
          const completed = await runPending(partial, false, resume);
          if (completed?.status !== 'archived') return { ...completed ?? waiting(input, '原归档的剩余件尚未补齐。', '核对原操作的实际远端结果后继续。'), document: documentPath };
          continue;
        }
        if (state.success?.authorization === authorization) return { ...waiting(input, '上次归档已经完成，之后正文、附件、附件用途或归档动作有变化。原授权不包含新版本，本次没有上传。',
          `正式本地稿已可使用。需要上传新版或改用新用途时，请在原请求中写明并要求归档，例如“归档 ${source?.locator} 的更新稿”。`, 'human'), document: documentPath };
        // 覆盖确认只管受理时本地的那一版，不替后来换过的正文、附件、点名原件、用途或应传范围放行。
        if (unspent && intent!.archive_version && !isConfirmedVersion(intent!.archive_version, document, selected, declaredPurpose(scope))) {
          return { ...waiting(input, '当前正文、附件、用途或应传范围，不是用户确认覆盖时本地可以核实的那一版。原授权不包含新版本，本次没有上传。',
            `正式本地稿已可使用。确需以当前稿覆盖时，请将下面一行作为真实用户消息回复，再沿本单原入口受理更正。\n${overwriteConfirmation(source!.locator, intent!.archive_override!)}`, 'human'), document: documentPath };
        }
        const authority = revisedBaseline(intent, lastReadback ?? remoteBaseline(source?.remote_baseline), state.applied_correction);
        if (!authority || !source?.locator) return waiting(input, '本单取材时的远端版本及字节摘要尚未核实。', '由本单取材或有权人提供获准覆盖的准确远端版本。', 'human');
        const elsewhere = unsettledElsewhere(input, requestFile);
        if (elsewhere) return { ...waiting(input, elsewhere.reason, elsewhere.unlock), document: documentPath };
        const payload: ArchivePayload<PublicationBasis> = { locator: source.locator, subject_id: input.blueprintId,
          request_file: requestFile, basis: current.basis, document, attachments: selected.attachments, baseline: authority.version };
        // 只改用途时，操作号可能与从前某次相同。那次的回执原样留着，本次另给位置，不让它替本次签收。
        const receiptAt = (again: string) => path.join(original!.prepared.reportDir, `publication-${archiveOperationId(payload).slice(0, 24)}${again}.receipt.json`);
        let receiptFile = receiptAt('');
        for (let again = 2; fs.existsSync(receiptFile); again++) receiptFile = receiptAt('-' + again);
        const receipt = relative(root, receiptFile);
        state.pending = { payload, receipt, plugin: action.ability, authorization, archive_binding, attachment_uses: selected.attachment_uses,
          expected_references: selected.expected_references, requires_reference_evidence: selected.requires_reference_evidence,
          ...(authority.correction ? { correction: authority.correction } : {}) };
        saveState(stateFile, state);
        const result = await runPending(state.pending, false);
        if (!result) return waiting(input, '回传未完成。', '恢复宿主平台，然后继续本单归档。');
        if (result.status !== 'archived') {
          if (state.pending && resumableArchive(state.pending) && !resumed) { resumed = true; continue; }
          return { ...result, document: documentPath };
        }
      }
    } finally { releaseLock(lockPath, lock.ownerId); }
  } catch (error) {
    return waiting(input, (error as Error).message, '核实本单原请求、设计终点和宿主绑定后继续。');
  }
}
