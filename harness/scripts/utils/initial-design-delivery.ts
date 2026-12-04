import * as fs from 'fs';
import { rebindTaskModel, freezeModelPin } from './adapter-model';
import * as path from 'path';
import * as YAML from 'yaml';
import { createHash, randomUUID } from 'crypto';
import { stableStringify } from './phase-evidence-manifest';
import { asRecord, asRecords, ComponentBlueprintResolutionError, blueprintAuthorContent, renderBlueprintFieldResponsibilities, type BlueprintRecord, type BlueprintIssue } from './component-blueprint-model';
import { loadFrameworkConfig, relFeaturesDir, featureFilePath, featurePhaseReportsDir } from '../../config';
import { resolveWorkflowSpec } from '../../workflow-loader';
import { featurePhasesFromWorkflow } from './phase-transition-policy';
import { prepareDesignRequest, readDesignGoalOrigin, bindDesignRequestBlueprint, requestTestingScope, type PreparedDesignRequest } from './automatic-request';
import { compactPublicationBound } from './design-publication';
import { nativeFixedScale, requestTargetFingerprint } from './request-intake';
import { readRequestExecutionInputs } from './request-execution-inputs';
import { computeGateFingerprint } from './gate-fingerprint';
import { collectUnitScopeIds } from './acceptance-layering';
import { describePhaseWriteConflicts, hasConfirmedPhaseWriteViolation, hasSignedPhaseInputDrift, readPhaseRecoveryFile, unresolvedPhaseWrites } from './phase-write-boundary';
import { blueprintReviewPath, inspectBlueprintReview, materializeBlueprintReview } from './blueprint-review-materialization';
import { realProjectPath, isInsideProjectRoot } from './project-relative-path';
import type { AcceptanceSpec, CheckResult } from './types';
import { buildInitialDesignGoalManifest, isInitialDesignManifest, isRepeatedRequirement, deriveSuccessorRequirement,
  loadGoalRunManifestFromRun, type GoalManifest, type InitialDesignGoalManifest, type GoalBudget,
  type UnattendedContract, type AdapterModelPin, type RunAdapterProvenance } from './goal-manifest';
import { assertGoalRunAttachable, createGoalRun, decideRunContinuation, buildSupersedeAuditEvent, type RunContinuationDecision } from './goal-run-creation';
import { ensureRunControl } from './goal-run-control';
import { FEATURE_LOCK_NAME, readLockRecord, isLockStale, tryAcquireLock, releaseLock } from './goal-run-lock';
import { componentBlueprintPath, loadCanonicalBlueprint, resolveComponentBlueprintRef } from './component-blueprint-path';
import { validateComponentBlueprint } from './component-blueprint-validator';
import { enumerateCanonicalChangeUnits, asChangeUnitArtifact, deriveChangeUnitFeatureId, changeUnitPath, buildChangeUnitTestingLocationHint } from './change-unit-path';
import { blueprintDeclaredAcceptanceIssues, diagnoseBlueprintSkillAuthority, diagnoseDesignAuthority } from './blueprint-skill-projection';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { deriveChangeUnitReadySet } from './change-unit-ready-set';
import { readChangeUnitDesignOwnership } from './change-unit-design-gate';
import { deriveChangeUnitProgressionDecision, inspectActiveChangeUnitRuns } from './change-unit-progress-loop';
import { profileHasDesignLens } from './blueprint-provider-boundary';
import { loadAuthoritativeEvents, loadEventsJsonlStrict, resolveEffectiveRunEnd, type GoalRunEvent } from './goal-runner-phase';
import { acceptedSessionReport, handbackInvocationCompleted, readExecutionRequestOriginal, readHandoffMaterial, sessionReportInputPath, sessionExecutionForInvoke, type SessionExecutionReport } from './session-execution-handoff';
import { deliveryDesignHalt, readChildDesignRepairResults, readOriginalDeliveryActivity, readOriginalDeliveryRuns, resolveOriginalDeliveryExecution, currentOriginalDelivery, type DeliveryRunFacts } from './delivery-origin';
import { attachedQuestioningBlockers, independentQuestioningBlockers, describeQuestioningChanges, questioningValidationIssues, questioningOriginalRef, publishedQuestioningRef, readPublishedBlueprintQuestioning, type QuestioningOriginalRef,
  renderQuestioningResultInstructions, renderQuestioningValidationFeedback, QUESTIONING_REPAIR_SOURCE_ORDER, QUESTIONING_VALIDATION_REPAIR } from './blueprint-questioning';
import { extractProviderFinalText } from './codex-terminal-events';
import { invocationCompleted } from './invocation-completion';
import { dispositionFacts } from './goal-failure-classifier';
import { assessDesignQuestioning, renderDesignAuthorityBoundary, writeBackAdmission, refreshBlueprintFingerprints, questioningRunInputs, latestUsableDesignQuestioning, publishedDesignQuestioning, publishBlueprintQuestioning } from './design-repair-unattended';
import { currentBlueprintSliceId } from './blueprint-admission';
import type { ProviderRef } from './types';
import { prepareBlueprintDesignDraft, prepareBlueprintSourceItems } from './blueprint-discovery';
import { readCurrentDispositionInput } from './verify-feature-completion';
import { resolveCurrentDisposition, isBlockingCheck, isRequiredCheckGap, type CurrentDisposition, type CurrentDispositionProblem } from './check-disposition';
import { loadCanonicalComponentClosure } from './component-closure-path';
import { validateComponentClosure } from './component-closure-validator';
import { independentVerificationContext } from './verifier-material';
import { prepareDesignExtensions, renderDesignExtensionPreparation } from './design-extension-preparation';
import { ChangeUnitCandidateRejected, inspectChangeUnitCandidateBatch } from './change-unit-provider-boundary';
import { constructionQuestioningEvidence, constructionWriteChain } from './design-questioning-construction';
import { predecessorQuestioningSources } from './design-questioning-sources';
import { blueprintIdentityIssues } from './blueprint-addressing';

export function initialDesignRevisionBound(projectRoot: string, blueprintId: string, revision: unknown,
  units = enumerateCanonicalChangeUnits(projectRoot, blueprintId)): boolean {
  return revision !== undefined && units.some(unit => asRecord(unit.changeUnit.component_blueprint_ref)?.revision === revision);
}

/** The caller places this existing writer outside the native invocation's attribution window. */
export function prepareInitialDesignDraft(input: {
  projectRoot: string; blueprintId: string; sourceRefs: readonly string[]; observedAt: string; sourceRef?: string;
  requestSourceItems?: PreparedDesignRequest['currentScopeItems'];
  replacedSourceItems?: PreparedDesignRequest['replacedSourceItems'];
  beforeBlueprint?: string;
  architecture?: import('../../config').ArchitectureDsl;
}): { blueprintPath: string; blueprint?: BlueprintRecord; written: boolean } {
  const blueprintPath = componentBlueprintPath(input.projectRoot, input.blueprintId);
  const before = fs.existsSync(blueprintPath) ? fs.readFileSync(blueprintPath, 'utf8') : '';
  let original: BlueprintRecord | undefined;
  if (before) {
    try { original = asRecord(YAML.parse(before)); } catch { return { blueprintPath, written: false }; }
    if (!original) return { blueprintPath, written: false };
  }
  let earlier = original;
  if (input.beforeBlueprint !== undefined) {
    try { earlier = asRecord(YAML.parse(input.beforeBlueprint)); } catch { earlier = undefined; }
  }
  if ([original?.revision, earlier?.revision].some(revision => revision !== undefined
    && initialDesignRevisionBound(input.projectRoot, input.blueprintId, revision))) return { blueprintPath, blueprint: original, written: false };
  const declaredScope = asRecords(asRecord(asRecord(original?.discovery)?.inputs)?.current_scope_items);
  const blueprint = prepareBlueprintDesignDraft(original, { blueprintId: input.blueprintId,
    sourceRef: input.sourceRef ?? input.sourceRefs[0], observedAt: input.observedAt,
    // Existing scope items are authored business coverage. A run's request is context, not another requirement item.
    currentScopeItems: input.requestSourceItems ?? (declaredScope.length ? [] : prepareBlueprintSourceItems(input.projectRoot, input.sourceRefs, input.observedAt)),
    preserveScopeItems: input.requestSourceItems !== undefined, replacedScopeItems: input.replacedSourceItems });
  if (input.beforeBlueprint !== undefined) {
    if (earlier?.blueprint_id === input.blueprintId) {
      for (const key of ['component_id', 'blueprint_id', 'revision']) if (earlier[key] !== undefined) blueprint[key] = earlier[key];
    }
  }
  const review = asRecord(blueprint.review_summary);
  const unchanged = earlier && stableStringify(blueprintAuthorContent(earlier)) === stableStringify(blueprintAuthorContent(blueprint));
  const issued = unchanged && asRecord(earlier?.review_summary)?.questioning;
  if (review) {
    if (issued) review.questioning = structuredClone(issued);
    else delete review.questioning;
  }
  refreshBlueprintFingerprints(blueprint);
  if (!issued) writeBackAdmission(blueprint, { projectRoot: input.projectRoot, canonicalPath: blueprintPath, architecture: input.architecture });
  if (original && stableStringify(original) === stableStringify(blueprint)) return { blueprintPath, blueprint, written: false };
  const text = YAML.stringify(blueprint);
  if (text === before) return { blueprintPath, blueprint, written: false };
  fs.mkdirSync(path.dirname(blueprintPath), { recursive: true });
  fs.writeFileSync(blueprintPath, text);
  return { blueprintPath, blueprint, written: true };
}

export interface InitialDesignRunInput {
  sourceRequestFile?: string;
  projectRoot: string; frameworkRoot: string; feature: string; adapter: string; requirement: string;
  sessionRef?: string;
  requirementSourceFiles?: string[]; runId?: string; adapterSource?: RunAdapterProvenance;
  userDeadlineAt?: string;
  supersede?: string[];
  requestedResults?: string[]; requestedPhases?: string[]; startPhase?: string; endPhase?: string;
  budget?: GoalBudget; unattended?: UnattendedContract; adapterModelPin?: AdapterModelPin; modelOverride?: boolean;
  visualProviderPin?: ProviderRef; fidelity?: GoalManifest['fidelity'];
  resolveVisualProviderPin?: (frozen?: ProviderRef, successor?: boolean) => ProviderRef | undefined;
  dependencyPolicy?: GoalManifest['dependency_policy']; minimumAssurance?: GoalManifest['minimum_assurance'];
  preAuthorizedMutations?: GoalManifest['pre_authorized_mutations'];
}

/** Definitions name available checks; work authorization comes from the original request and canonical unit. */
export function initialDesignPhasePolicy(projectRoot: string, frameworkRoot: string, manifest: InitialDesignGoalManifest): { domain: string[]; explicit: string[] } {
  const explicit = [...manifest.initial_design.requested_phases];
  const domain = featurePhasesFromWorkflow(resolveWorkflowSpec(projectRoot, { frameworkRoot }));
  const outside = explicit.filter(phase => !domain.includes(phase as typeof domain[number]));
  if (outside.length) throw new Error(`[initial-design] explicit actions outside request domain: ${outside.join(', ')}`);
  return { domain, explicit };
}

/** A comes from the same candidate that the strict birth parser consumes, never from a derived chain. */
export function initialDesignScopeActionIssues(projectRoot: string, feature: string, policy: ReturnType<typeof initialDesignPhasePolicy>): string[] {
  const input = asRecord(YAML.parse(fs.readFileSync(featureFilePath(projectRoot, feature, 'feature.yaml'), 'utf8')));
  const actions = asRecord(asRecord(input?.execution_scope)?.request)?.requested_phases;
  if (!Array.isArray(actions) || actions.some(phase => typeof phase !== 'string')) return ['scope候选缺少明确动作A，请用原prepare-scope命令整份重生成。'];
  const missing = policy.explicit.filter(phase => !actions.includes(phase));
  const outside = actions.filter(phase => !policy.domain.includes(phase));
  return [...(missing.length ? [`scope动作A漏掉原请求明确动作E：${missing.join(', ')}；不得通过新出生取消原请求。`] : []),
    ...(outside.length ? [`scope动作A越出原请求域D：${outside.join(', ')}。`] : [])];
}

export class InitialDesignBirthBusy extends Error {
  constructor() { super('[initial-design] 原请求正在创建；等待真实出生后接回同一 run。'); }
}

export function findInitialDesignRun(input: Pick<InitialDesignRunInput, 'projectRoot' | 'feature'> & { requirement?: string; runId?: string },
  birthOwnerId?: string): InitialDesignGoalManifest | null {
  const directory = path.join(input.projectRoot, relFeaturesDir(input.projectRoot), input.feature, 'goal-runs');
  const assertReadable = (): void => {
    const lock = readLockRecord(path.join(directory, FEATURE_LOCK_NAME));
    if (lock && !lock.run_id && lock.ownerId !== birthOwnerId && !isLockStale(lock)) throw new InitialDesignBirthBusy();
  };
  const lookup = (): InitialDesignGoalManifest | null => {
    const ids = input.runId ? [input.runId] : fs.existsSync(directory)
      ? fs.readdirSync(directory, { withFileTypes: true }).filter(item => item.isDirectory() && !item.name.startsWith('.')).map(item => item.name).sort().reverse() : [];
    for (const id of ids) {
      const file = path.join(directory, id, 'manifest.json');
      if (!fs.existsSync(file)) continue;
      const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!raw || typeof raw !== 'object' || !('initial_design' in raw)) continue;
      const loaded = loadGoalRunManifestFromRun(input.projectRoot, id, { feature: input.feature });
      if (!isInitialDesignManifest(loaded)) continue;
      const manifest = currentOriginalDelivery(input.projectRoot, loaded);
      if (input.requirement && !isRepeatedRequirement(manifest.requirement, input.requirement)) {
        if (input.runId) throw new Error('[initial-design] request differs from the bound original requirement');
        continue;
      }
      assertGoalRunAttachable(input.projectRoot, manifest);
      return manifest;
    }
    return null;
  };
  assertReadable();
  let manifest: InitialDesignGoalManifest | null;
  try { manifest = lookup(); }
  catch {
    // A publisher can finish between the two reads of manifest and run_created.
    assertReadable();
    manifest = lookup();
  }
  assertReadable();
  return manifest;
}

export function prepareInitialDesignRun(input: InitialDesignRunInput): { manifest: InitialDesignGoalManifest; manifestPath: string; runDir: string; created: boolean; continuation?: RunContinuationDecision } {
  if (input.sourceRequestFile) {
    const original = prepareDesignRequest({ ...input, blueprintId: input.feature, requestFile: input.sourceRequestFile, readonly: true });
    if ((!original.externalSource && !original.intake?.design_intent) || !original.intake || original.originGap) {
      throw new Error(original.originGap ?? '设计缺少已受理的原用户请求');
    }
    input = { ...input, requirement: input.requirement.trim() ? input.requirement : original.intake.user.text,
      userDeadlineAt: original.userDeadlineAt };
    if (original.externalSource) {
      const acceptedUserText = (original.intake.user_messages ?? [original.intake.user]).map(user => user.text);
      const results = input.requestedResults?.filter(result => acceptedUserText.some(text => text.includes(result)));
      input = { ...input, requirement: original.intake.user.text, requestedResults: results?.length ? results : undefined };
    }
  }
  if (!input.requirement.trim()) throw new Error('[initial-design] original requirement is required before managing a new design');
  if (!profileHasDesignLens(loadFrameworkConfig(input.projectRoot).project_profile.name)) throw new Error('[initial-design] design lens unavailable');
  const prior = findInitialDesignRun({ ...input, ...(input.supersede?.length ? { runId: undefined } : {}) });
  const previous = prior ?? findInitialDesignRun({ projectRoot: input.projectRoot, feature: input.feature });
  let targets = [...new Set((input.supersede ?? []).map(id => id.trim()).filter(Boolean))];
  if (targets.length) {
    if (targets.length !== 1) throw new Error('[initial-design] --supersede must identify one original request run');
    const target = loadGoalRunManifestFromRun(input.projectRoot, targets[0], { feature: input.feature });
    if (!isInitialDesignManifest(target) || currentOriginalDelivery(input.projectRoot, target).run_id !== previous?.run_id) {
      throw new Error('[initial-design] --supersede is outside the current original request');
    }
  }
  const rejoin = prior && targets[0] !== prior.run_id ? rebindTaskModel(prior, input.adapterModelPin, input.projectRoot, input.modelOverride === true,
    input.resolveVisualProviderPin?.(prior.visual_provider_pin, false) ?? input.visualProviderPin) : prior;
  if (rejoin && targets[0] !== rejoin.run_id) {
    if (rejoin.adapter !== input.adapter) throw new Error('[initial-design] adapter differs from the bound original request');
    const runDir = path.resolve(input.projectRoot, rejoin.report_dir);
    return { manifest: rejoin, manifestPath: path.join(runDir, 'manifest.json'), runDir, created: false };
  }
  if (!prior && targets.length && targets[0] !== previous?.run_id) targets = [];
  const continuation = previous ? decideRunContinuation({ projectRoot: input.projectRoot, frameworkRoot: input.frameworkRoot, feature: input.feature,
    call: { requirement: input.requirement, requirementSourceFiles: input.requirementSourceFiles, supersede: targets } }) : undefined;
  if (continuation?.kind === 'hold') throw new Error(`[initial-design] ${continuation.guidance}`);
  const source = continuation?.kind === 'successor'
    ? loadGoalRunManifestFromRun(input.projectRoot, continuation.source, { feature: input.feature }) : previous;
  if (source && !isInitialDesignManifest(source)) throw new Error('[initial-design] original request continuation source is a construction run');
  input = { ...input, adapterModelPin: freezeModelPin(input.adapterModelPin?.source === 'frontend' && source?.adapter === input.adapter && source.adapter_model_pin
    ? source.adapter_model_pin : input.adapterModelPin, input.projectRoot),
    visualProviderPin: input.resolveVisualProviderPin?.(source?.visual_provider_pin, Boolean(source)) ?? input.visualProviderPin };
  const sourceEnd = source ? resolveEffectiveRunEnd(loadEventsJsonlStrict(path.resolve(input.projectRoot, source.report_dir, 'events.jsonl')).events) : undefined;
  const newCycle = sourceEnd?.status === 'COMPLETED';
  if (source && !newCycle && source.adapter !== input.adapter) throw new Error('[initial-design] 未完成原请求更正须保留原adapter合同；先通过既有入口处理明确的adapter变更。');
  const inheritedRuns = source && !newCycle ? readOriginalDeliveryRuns(input.projectRoot, source) : undefined;
  if (source && !newCycle && inheritedRuns) {
    const live = inheritedRuns.find(run => { const lock = readLockRecord(path.resolve(input.projectRoot, run.manifest.report_dir, '.runner.lock'));
      return lock && !isLockStale(lock); });
    if (live) throw new Error(`[initial-design] 原请求仍有实际执行进程：${live.manifest.feature}/${live.manifest.run_id}；本次更正不并行出生第二作者，原进程停止或完成后重发本次输入。`);
    const execution = resolveOriginalDeliveryExecution(input.projectRoot, source, inheritedRuns);
    if (execution.request && !acceptedSessionReport(execution.runDir, execution.request)) {
      const quote = (value: string) => `'${value.replace(/'/g, "''")}'`;
      throw new Error(`[initial-design] 原请求仍有尚未报告的签发窗口；本次更正尚未出生，不继续已被替换的旧工作。请只报告旧调用实际已发生的结果或真实等待原因，再重发本次更正；原SHA/deadline/预算保持不变。\n`
        + `npx ts-node ${quote(path.join(input.frameworkRoot, 'harness/scripts/goal-mode-entry.ts'))} --project-root ${quote(input.projectRoot)} --framework-root ${quote(input.frameworkRoot)} --feature ${quote(source.feature)} --run-id ${quote(source.run_id)} --adapter ${quote(source.adapter ?? input.adapter)} --run-mode attended --request ${quote(path.resolve(execution.runDir, execution.request.reference.path))} --report-result ${quote('@' + sessionReportInputPath(execution.runDir, execution.request))}`);
    }
  }
  const effectiveInput = source ? { ...source, ...input,
    requirement: deriveSuccessorRequirement(source.requirement, input.requirement) ?? input.requirement,
    requirementSourceFiles: [...new Set([...(source.requirement_source_files ?? []), ...(input.requirementSourceFiles ?? [])])],
    userDeadlineAt: newCycle ? input.userDeadlineAt : source.user_deadline_at ?? input.userDeadlineAt,
    requestedPhases: input.requestedPhases ?? source.initial_design.requested_phases,
    startPhase: input.startPhase ?? source.start_phase, endPhase: input.endPhase ?? source.end_phase,
    requestedResults: input.requestedResults ?? (isRepeatedRequirement(source.requirement, input.requirement)
      ? source.initial_design.requested_results : [...new Set([...source.initial_design.requested_results, input.requirement])]),
    unattended: input.unattended ?? source.unattended, adapterModelPin: input.adapterModelPin ?? (source.adapter === input.adapter ? source.adapter_model_pin : undefined),
    visualProviderPin: input.visualProviderPin ?? source.visual_provider_pin, fidelity: input.fidelity ?? source.fidelity,
    dependencyPolicy: input.dependencyPolicy ?? source.dependency_policy, minimumAssurance: input.minimumAssurance ?? source.minimum_assurance,
    preAuthorizedMutations: input.preAuthorizedMutations ?? source.pre_authorized_mutations } : input;
  const workflow = featurePhasesFromWorkflow(resolveWorkflowSpec(input.projectRoot, { frameworkRoot: input.frameworkRoot }));
  input = effectiveInput;
  const manifest = buildInitialDesignGoalManifest({ feature: input.feature, run_id: input.runId, requirement: input.requirement,
    ...(input.userDeadlineAt ? { user_deadline_at: input.userDeadlineAt } : {}),
    ...(source ? { successor_of: source.run_id } : {}),
    ...(input.requirementSourceFiles?.length ? { requirement_source_files: input.requirementSourceFiles } : {}),
    adapter: input.adapter, ...(input.adapterSource ? { adapter_provenance: input.adapterSource } : {}),
    start_phase: input.startPhase ?? workflow[0], end_phase: input.endPhase ?? workflow.at(-1),
    initial_design: { completion_target: 'feature', requested_results: input.requestedResults ?? [input.requirement], requested_phases: input.requestedPhases ?? [],
      ...(input.sourceRequestFile ? { request_file: input.sourceRequestFile } : {}) },
    unattended: input.unattended ?? { write_mode: 'full-access', approval_mode: 'never' },
    ...(input.adapterModelPin ? { adapter_model_pin: input.adapterModelPin } : {}),
    ...(input.visualProviderPin ? { visual_provider_pin: input.visualProviderPin } : {}),
    ...(input.fidelity ? { fidelity: input.fidelity } : {}),
    ...(input.dependencyPolicy ? { dependency_policy: input.dependencyPolicy } : {}),
    ...(input.minimumAssurance ? { minimum_assurance: input.minimumAssurance } : {}),
    ...(input.preAuthorizedMutations ? { pre_authorized_mutations: input.preAuthorizedMutations } : {}),
  }, { projectRoot: input.projectRoot, featuresDir: relFeaturesDir(input.projectRoot) });
  initialDesignPhasePolicy(input.projectRoot, input.frameworkRoot, manifest);
  if (source) manifest.successor_of = source.run_id;
  const lockPath = featureFilePath(input.projectRoot, input.feature, path.join('goal-runs', FEATURE_LOCK_NAME));
  const birthLock = previous ? null : tryAcquireLock(lockPath, { run_mode: 'authoritative' });
  if (!previous && !birthLock) throw new InitialDesignBirthBusy();
  try {
    if (birthLock && findInitialDesignRun({ projectRoot: input.projectRoot, feature: input.feature }, birthLock.ownerId)) throw new InitialDesignBirthBusy();
    const born = createGoalRun({ projectRoot: input.projectRoot, manifest, chain: [], ...(continuation ? { continuation } : {}) });
    const runDir = path.resolve(input.projectRoot, manifest.report_dir);
    if (source) fs.appendFileSync(born.eventsPath, JSON.stringify({ ...buildSupersedeAuditEvent({ targetRunId: source.run_id, supersedingRunId: manifest.run_id,
      ...(newCycle ? { deliveryCycleBoundary: source.run_id } : {}) }), ts: new Date().toISOString(), run_id: manifest.run_id }) + '\n');
    ensureRunControl(runDir, manifest.run_id);
    if (input.sessionRef) prepareDesignRequest({ ...initialDesignRequestOptions(input.projectRoot, input.frameworkRoot, manifest), sessionRef: input.sessionRef });
    return { manifest, manifestPath: born.manifestPath, runDir, created: true, continuation };
  } finally { if (birthLock) releaseLock(lockPath, birthLock.ownerId); }
}

export interface InitialDesignObservation {
  kind: 'author' | 'questioning' | 'decompose' | 'scope' | 'construction';
  blueprintPath: string; candidatesPath: string; issues: string[];
  blueprintIssues?: readonly BlueprintIssue[];
  disposition?: CurrentDisposition;
  progression?: ReturnType<typeof deriveChangeUnitProgressionDecision>;
  scope?: { feature: string; candidatePath: string; command: string };
  candidateRejection?: { code: string; detail: string };
  questioning?: InitialDesignQuestioning;
  designRepair?: { feature: string; brief: import('./design-repair-unattended').DesignRepairBriefLike };
  request?: { frame: 'trivial' | 'small'; prepared: PreparedDesignRequest; implementation?: boolean };
}

type QuestioningHistory = ReturnType<typeof latestUsableDesignQuestioning>;

export interface InitialDesignQuestioning {
  original: QuestioningHistory['original'];
  previous: QuestioningHistory['result'];
  questioningResult: QuestioningHistory['result'];
  questioningReference?: QuestioningOriginalRef;
  questioningCurrent: boolean;
  selectedScopes?: string[];
  affectedDependencies: ReturnType<typeof assessDesignQuestioning>['affectedDependencies'];
  validationIssues: ReturnType<typeof questioningValidationIssues>;
  unavailable: boolean;
}

/** The current decision and the next signed request use the same verified original and scope comparison. */
export function readInitialDesignQuestioning(projectRoot: string, manifest: InitialDesignGoalManifest,
  blueprintPath: string, blueprint: BlueprintRecord, runs: readonly DeliveryRunFacts[] = readOriginalDeliveryRuns(projectRoot, manifest)): InitialDesignQuestioning {
  let unavailable = false;
  let usable: (QuestioningHistory & { run: DeliveryRunFacts; publishedRepair?: ReturnType<typeof publishedDesignQuestioning> }) | undefined;
  for (const run of runs.filter(run => isInitialDesignManifest(run.manifest))) {
    const runDir = path.resolve(projectRoot, run.manifest.report_dir);
    const initial = latestUsableDesignQuestioning(runDir, ['initial-design-questioning'], projectRoot, run.events);
    const repair = latestUsableDesignQuestioning(runDir, ['design-repair-questioning'], projectRoot, run.events);
    unavailable ||= initial.unavailable;
    const publishedRepair = repair.result && repair.original
      && !independentQuestioningBlockers(repair.result).length
      ? publishedDesignQuestioning(runDir, run.events, repair.original, blueprintPath, blueprint, projectRoot) : undefined;
    const position = (row: QuestioningHistory) => run.events.findIndex(event => event.type === 'agent_invoke_start' && event.invoke_id === row.original?.invokeId);
    const candidate = publishedRepair && position(repair) > position(initial) ? repair : initial;
    if (candidate.original && candidate.result) {
      usable = { run, ...candidate, publishedRepair };
      break;
    }
  }
  const original = usable?.original ?? null;
  const previous = usable?.result ?? null;
  const before = original?.beforeDocument;
  const denied = !!previous && !!before && attachedQuestioningBlockers(before, previous).length > 0;
  const validationIssues = before && previous ? questioningValidationIssues(before, previous, projectRoot) : [];
  const authorReturned = denied && usable && !initialDesignRevisionBound(projectRoot, manifest.feature, blueprint.revision) && (() => {
    const answer = usable.run.events.find(event => event.type === 'agent_invoke_end' && event.invoke_id === original?.invokeId);
    return runs.some(run => isInitialDesignManifest(run.manifest) && run.events.some(event => event.type === 'agent_invoke_end'
      && event.phase === 'initial-design-author' && String(event.ts) > String(answer?.ts)
      && event.invoke_id && !hasConfirmedPhaseWriteViolation(run.events, event.invoke_id) && !hasSignedPhaseInputDrift(run.events, event.invoke_id)
      && invocationCompleted({ ...event, exitCode: event.exit_code })));
  })();
  const questioningStart = usable?.run.events.find(event => event.type === 'agent_invoke_start' && event.invoke_id === original?.invokeId)?.ts;
  const constructionWrites = !denied && questioningStart && asRecord(asRecord(blueprint.review_summary)?.admission)?.status === 'pass'
    && runs.some(run => !isInitialDesignManifest(run.manifest)) ? constructionWriteChain(runs, questioningStart) : undefined;
  const ambiguous = blueprintIdentityIssues(blueprint).length > 0;
  const assessment = !ambiguous && original && previous ? assessDesignQuestioning({ projectRoot, blueprintPath, blueprint,
    beforeDocument: original.beforeDocument, beforeSnapshot: original.preSnapshot, previous, signedBoundary: original.signedBoundary,
    snapshotOptions: original.snapshotOptions, revisitFindings: !denied, publishedRepair: usable?.publishedRepair, constructionWrites }) : undefined;
  const selectedScopes = assessment?.selectedScopes;
  // A denial is feedback to the author. Ask again once that author has changed its basis.
  const questioningCurrent = !ambiguous && !!previous
    && (denied && !authorReturned || selectedScopes?.length === 0 && (denied || !validationIssues.length));
  const questioningReference = original && questioningCurrent ? questioningOriginalRef(projectRoot, original.source) : undefined;
  return { original, previous, questioningResult: questioningCurrent ? previous : null, questioningReference, questioningCurrent,
    selectedScopes, validationIssues, affectedDependencies: assessment?.affectedDependencies ?? [], unavailable };
}

/** Existing report carrier for this original Goal, independent of later native message ids. */
export function initialDesignRequestOptions(projectRoot: string, frameworkRoot: string, manifest: InitialDesignGoalManifest) {
  const reference = path.relative(projectRoot, path.resolve(projectRoot, manifest.report_dir, 'manifest.json')).replace(/\\/g, '/');
  const reportDir = manifest.initial_design.request_file ? path.posix.dirname(manifest.initial_design.request_file)
    : `doc/reports/request/goal-${createHash('sha256').update(reference).digest('hex').slice(0, 16)}/component-design`;
  return { projectRoot, frameworkRoot, blueprintId: manifest.feature, originRequest: reference, reportDir,
    requestFile: `${reportDir}/request.json` };
}

export function readInitialDesignSource(projectRoot: string, frameworkRoot: string, manifest: InitialDesignGoalManifest): PreparedDesignRequest | undefined {
  if (!manifest.initial_design.request_file) return undefined;
  const original = prepareDesignRequest({ ...initialDesignRequestOptions(projectRoot, frameworkRoot, manifest), readonly: true });
  return original;
}

/** An explicit accepted user choice affects only this run's remaining outer work. */
export function readInitialDesignRequest(projectRoot: string, frameworkRoot: string, manifest: InitialDesignGoalManifest): InitialDesignObservation['request'] {
  if (enumerateCanonicalChangeUnits(projectRoot, manifest.feature).length) return undefined;
  const options = initialDesignRequestOptions(projectRoot, frameworkRoot, manifest);
  const origin = readDesignGoalOrigin(projectRoot, options.originRequest);
  const external = readInitialDesignSource(projectRoot, frameworkRoot, manifest);
  const selected = nativeFixedScale([...origin.controls].reverse().find(source => source.fixed)?.fixed) ?? external?.intake?.policy.selected;
  if (selected !== 'small' && selected !== 'trivial') return undefined;
  try {
    const existing = loadCanonicalBlueprint(projectRoot, manifest.feature).blueprint;
    if (asRecord(asRecord(existing.review_summary)?.admission)?.status === 'pass') return undefined;
  } catch { /* Unfinished or absent design is exactly the adjustable outer work. */ }
  return { frame: selected, prepared: external ?? prepareDesignRequest({ ...options, readonly: true }) };
}

export function initialRequestWriteTargets(projectRoot: string, frameworkRoot: string, observed: InitialDesignObservation): string[] {
  if (!observed.request?.implementation) return [];
  const { requestProtectedPaths } = require('./capability-resolution-entry-input') as typeof import('./capability-resolution-entry-input');
  const protectedPaths = requestProtectedPaths(projectRoot, frameworkRoot);
  const files = [...observed.request.prepared.intake?.targets ?? []];
  // The original request's existing preparation path can add a necessary auxiliary target.
  // Re-read those same parser-validated targets at the next owner window; known blueprint files
  // are not a permanent construction lock and no parallel authorization artifact is introduced.
  const { prepareExplicitRequest } = require('./capability-resolution-entry-input') as typeof import('./capability-resolution-entry-input');
  for (const phase of ['review', 'ut', 'testing']) try {
    const dir = path.join(observed.request.prepared.reportDir, phase), file = path.join(dir, 'request.json');
    if (!fs.existsSync(file)) continue;
    const prepared = prepareExplicitRequest({ projectRoot, frameworkRoot, phase, requestFile: path.relative(projectRoot, file), reportDir: path.relative(projectRoot, dir), allowPlannedTargets: true });
    if (path.resolve(prepared.origin_request ?? '') === path.resolve(observed.request.prepared.requestFile)) files.push(...prepared.allowed_test_writes);
  } catch { /* An invalid/stale preparation never expands an author's write boundary. */ }
  try {
    const { selectBlueprintRequestContent } = require('./blueprint-skill-projection') as typeof import('./blueprint-skill-projection');
    const binding = JSON.parse(fs.readFileSync(observed.request.prepared.requestFile, 'utf8')).blueprint;
    const loaded = resolveComponentBlueprintRef(projectRoot, binding.ref, undefined, {
      requestIntake: observed.request.prepared.intake, requestSourceItems: observed.request.prepared.currentScopeItems,
    });
    files.push(...(selectBlueprintRequestContent(loaded.blueprint).contracts?.files as string[] ?? []));
  } catch { /* Trivial work has no mandatory blueprint; original intake targets still apply. */ }
  return [...new Set(files)].map(file => realProjectPath(projectRoot, file, 'original request target')).filter(file => !protectedPaths.some(directory => {
    const relative = path.relative(directory, file); return relative === '' || !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
  })).map(file => path.relative(projectRoot, file).replace(/\\/g, '/'));
}

export function initialRequestDisposition(projectRoot: string, frameworkRoot: string, request: NonNullable<InitialDesignObservation['request']>,
  retainedProblems: readonly CurrentDispositionProblem[] = []): CurrentDisposition {
  const { prepared } = request;
  const problems: CurrentDispositionProblem[] = [...retainedProblems];
  const gap = (phase: string, detail: string): void => { problems.push({ phase, id: 'required_check_conclusion', action: 'repair', affects: 'completion', severity: 'BLOCKER', owner: '当前工作单元', detail }); };
  if (!prepared.intake || prepared.originGap) gap('component-design', prepared.originGap ?? '原用户请求尚未核实');
  const excluded = new Set(prepared.intake?.control.excluded ?? []);
  if (!excluded.has('compile')) try {
    const report = JSON.parse(fs.readFileSync(path.join(prepared.reportDir, 'compile/compile-report.json'), 'utf8'));
    const { prepareRequestInput } = require('./capability-resolution-entry-input') as typeof import('./capability-resolution-entry-input');
    const requestFile = path.relative(projectRoot, prepared.requestFile).replace(/\\/g, '/');
    const input = prepareRequestInput({ projectRoot, frameworkRoot, phase: 'component-design', requestFile,
      reportDir: path.relative(projectRoot, prepared.reportDir) });
    const original = report.request_file === requestFile || report.request_file === undefined && prepared.intake
      && report.intake_context?.session_id === prepared.intake.session_id && report.intake_context?.user.id === prepared.intake.user.id;
    const targets = report.targets ?? report.intake_context?.targets;
    if (!report.execution?.executed || report.execution.exitCode !== 0 || report.checks.some((check: never) => isBlockingCheck(check) || isRequiredCheckGap(check))
      || !original || !Array.isArray(targets) || input.targets.files.some(file => !targets.includes(file))
      || (report.content_fingerprint ?? report.intake_context?.content_fingerprint) !== requestTargetFingerprint(projectRoot, targets)) {
      gap('coding', '当前原请求的实际编译/架构结果尚未通过或已过期');
    } else {
      const current = readRequestExecutionInputs(projectRoot, frameworkRoot, 'compile', targets);
      if (!current || !report.execution_inputs || report.gate_fingerprint !== computeGateFingerprint(frameworkRoot, 'coding')) {
        gap('coding', '原编译结果缺少当前门禁、模块或构建输入绑定，须重验');
      } else if (stableStringify(report.execution_inputs) !== stableStringify(current)) {
        gap('coding', `实际编译所用模块或构建输入已变化：${current.scope.join('、')}，须重验`);
      }
    }
  } catch { gap('coding', '尚无当前原请求实际编译结果'); }
  let acceptance: AcceptanceSpec | undefined;
  const rawRequest = fs.existsSync(prepared.requestFile) ? JSON.parse(fs.readFileSync(prepared.requestFile, 'utf8')) : undefined;
  const explicit = rawRequest?.origin_request ? readDesignGoalOrigin(projectRoot, rawRequest.origin_request).manifest.initial_design.requested_phases : [];
  if (request.frame === 'small') try {
    const loaded = resolveComponentBlueprintRef(projectRoot, rawRequest.blueprint.ref, undefined, {
      requestIntake: prepared.intake, requestSourceItems: prepared.currentScopeItems,
    });
    const { selectBlueprintRequestContent } = require('./blueprint-skill-projection') as typeof import('./blueprint-skill-projection');
    acceptance = selectBlueprintRequestContent(loaded.blueprint).acceptance as unknown as AcceptanceSpec;
  } catch { gap('component-design', '原请求的短蓝图当前绑定尚未通过'); }
  const device = acceptance && requestTestingScope(projectRoot, prepared.intake, acceptance, rawRequest.blueprint.acceptance_ids);
  const families = ['review', ...(!acceptance || collectUnitScopeIds(acceptance).length || explicit.includes('ut') ? ['ut'] : []),
    ...((device ? device.required : explicit.includes('testing')) ? ['testing'] : [])];
  for (const phase of families.filter(phase => !excluded.has(phase))) try {
    const { prepareExplicitRequest, readRequestScriptConclusion } = require('./capability-resolution-entry-input') as typeof import('./capability-resolution-entry-input');
    const dir = path.join(prepared.reportDir, phase), file = path.join(dir, 'request.json');
    const input = prepareExplicitRequest({ projectRoot, frameworkRoot, phase, requestFile: path.relative(projectRoot, file), reportDir: path.relative(projectRoot, dir) });
    if (input.origin_request !== prepared.requestFile || input.origin_gap) throw new Error(input.origin_gap ?? '专项结果未绑定原设计请求');
    const result = readRequestScriptConclusion(projectRoot, frameworkRoot, input);
    if (result.summary.verdict !== 'PASS') {
      const failed = result.checks.filter(check => isBlockingCheck(check) || isRequiredCheckGap(check));
      gap(phase, failed.map(check => check.details).join('；') || '当前原请求的专项结果未通过');
    }
    if (phase === 'testing' && device?.items.length) {
      const missing = device.items.filter(item => !result.checks.some(check => check.id === 'request_device_acceptance' && check.status === 'PASS'
        && (check.structured as { acceptance_id?: string } | undefined)?.acceptance_id === item.id));
      if (missing.length) gap(phase, `短蓝图设备验收尚欠 ${missing.map(item => item.id).join('、')}；核 ${path.relative(projectRoot, result.reportFile)}`);
    }
  } catch (error) {
    const ids = phase === 'testing' ? device?.items.map(item => item.id) : undefined;
    gap(phase, `当前原请求专项结果尚未准备${ids?.length ? `（设备验收 ${ids.join('、')}）` : ''}：${String(error)}`);
  }
  return resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: problems });
}

/** A path name or old closure cannot establish coverage of a different frozen request. */
function requestDesignRepair(projectRoot: string, manifest: InitialDesignGoalManifest): InitialDesignObservation['designRepair'] | undefined {
  if (!manifest.successor_of) return;
  const source = loadGoalRunManifestFromRun(projectRoot, manifest.successor_of, { feature: manifest.feature });
  if (isRepeatedRequirement(source.requirement, manifest.requirement ?? '')) return;
  if (!enumerateCanonicalChangeUnits(projectRoot, manifest.feature).length) {
    let existing: BlueprintRecord | undefined;
    try { existing = loadCanonicalBlueprint(projectRoot, manifest.feature).blueprint; }
    catch (error) { if (!(error instanceof ComponentBlueprintResolutionError)) throw error; }
    if (asRecord(asRecord(existing?.review_summary)?.admission)?.status !== 'pass') return;
  }
  const code = `requirement_increment:${createHash('sha256').update(manifest.requirement ?? '').digest('hex')}`;
  const events = loadEventsJsonlStrict(path.resolve(projectRoot, manifest.report_dir, 'events.jsonl')).events;
  const published = events.some(event => event.type === 'design_authority_repair' && 'stage' in event && event.stage === 'published'
    && 'checks' in event && asRecords(event.checks).some(check => check.check === 'initial-design:requirement'
      && Array.isArray(check.codes) && check.codes.includes(code)));
  if (published) return;
  return { feature: manifest.feature, brief: { class: 'B2', items: [{ class: 'B2', check: 'initial-design:requirement', codes: [code],
    artifacts: [path.relative(projectRoot, componentBlueprintPath(projectRoot, manifest.feature))],
    basis: `原请求=${source.requirement}\n本次合并后的完整请求=${manifest.requirement}\n需求来源=${(manifest.requirement_source_files ?? []).join('、')}`,
    needs: ['逐项将新增或更正的实质内容纳入当前交付切片、稳定义务与设计，再由独立质询核实真实覆盖；仅附加来源路径或沿用旧P3结论不足以完成本次请求。已有成功CU原件保持封卷，新增工作经原consumer提出真实新CU。'] }] } };
}

/** Same write discipline as existing design repair: an author never supplies its own independent verdict. */
export function validateInitialDesignInvocation(purpose: 'author' | 'questioning', before: string, after: string): string | null {
  if (!after) return null;
  try {
    if (purpose === 'questioning') return before === after ? null : '独立质询改写了只读蓝图。';
    const previous = before ? asRecord(YAML.parse(before)) : {};
    const current = asRecord(YAML.parse(after));
    if (!current) return null;
    const beforeRef = asRecord(previous?.review_summary)?.questioning;
    const afterRef = asRecord(current.review_summary)?.questioning;
    return stableStringify(beforeRef ?? null) === stableStringify(afterRef ?? null)
      ? null : '设计作者不得编造或改写独立质询的发布结论。';
  } catch { return purpose === 'questioning' ? '独立质询输入不可解析。' : null; }
}

function writeInitialDesignProjection(projectRoot: string, file: string, before: Buffer, blueprint: BlueprintRecord): { before: string; after: string } | null {
  const after = Buffer.from(YAML.stringify(blueprint));
  const staged = `${file}.tmp-${randomUUID()}`;
  try {
    fs.writeFileSync(staged, after, { flag: 'wx' });
    if (!readPhaseRecoveryFile(projectRoot, file).bytes?.equals(before)) return null;
    fs.renameSync(staged, file);
  } finally { if (fs.existsSync(staged)) fs.unlinkSync(staged); }
  return { before: createHash('sha256').update(before).digest('hex'), after: createHash('sha256').update(after).digest('hex') };
}

/** Direct author preparation reopens an unbound design for the next independent answer. */
export function reopenDirectDesignQuestioning(projectRoot: string, blueprintId: string): void {
  const loaded = loadCanonicalBlueprint(projectRoot, blueprintId);
  if (!publishedQuestioningRef(loaded.blueprint) || initialDesignRevisionBound(projectRoot, blueprintId, loaded.blueprint.revision)) return;
  delete asRecord(loaded.blueprint.review_summary)?.questioning;
  writeBackAdmission(loaded.blueprint, { projectRoot, canonicalPath: loaded.canonicalPath });
  if (!writeInitialDesignProjection(projectRoot, loaded.canonicalPath, loaded.bytes, loaded.blueprint)) {
    throw new Error('准备修订期间蓝图已改动，须重新读取当前设计。');
  }
}

/** A bound published revision retains its bytes. Unbound design consumes the verified answer once. */
export function publishInitialDesignQuestioning(projectRoot: string, blueprintId: string, result: BlueprintRecord,
  original: QuestioningOriginalRef, expectedBlueprintSha?: string): boolean | 'stale' {
  const loaded = loadCanonicalBlueprint(projectRoot, blueprintId);
  if (expectedBlueprintSha && loaded.artifactSha256 !== expectedBlueprintSha) return 'stale';
  if (blueprintIdentityIssues(loaded.blueprint).length || initialDesignRevisionBound(projectRoot, blueprintId, loaded.blueprint.revision)) return false;
  const before = stableStringify(loaded.blueprint);
  publishBlueprintQuestioning(loaded.blueprint, result, original, { projectRoot, canonicalPath: loaded.canonicalPath });
  if (stableStringify(loaded.blueprint) === before) return false;
  return writeInitialDesignProjection(projectRoot, loaded.canonicalPath, loaded.bytes, loaded.blueprint) ? true : 'stale';
}

/** Recover an author's independently proven section edit without overwriting the rest of its return. */
export function recoverInitialDesignAuthorQuestioning(input: {
  projectRoot: string; blueprintPath: string; runDir: string; events: readonly GoalRunEvent[]; end: GoalRunEvent;
  before: string; output: string;
}): { path: string; pre_sha256: string; post_sha256: string } | null {
  const { projectRoot, blueprintPath, runDir, events, end } = input;
  const invokeId = end.invoke_id;
  if (!invokeId || end.phase !== 'initial-design-author' || hasConfirmedPhaseWriteViolation(events, invokeId)
    || hasSignedPhaseInputDrift(events, invokeId)) return null;
  const relative = path.relative(projectRoot, blueprintPath).replace(/\\/g, '/');
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');
  const beforeSha = digest(input.before), outputSha = digest(input.output);
  const issued = readExecutionRequestOriginal(runDir, invokeId, events);
  if (!issued?.event.handoff_request || issued.event.handoff_request.sha256 !== issued.reference.sha256
    || issued.request.purpose !== 'author' || issued.request.pre_snapshot?.failureReason
    || !handbackInvocationCompleted(runDir, issued, end, events)
    || !issued.request.pre_snapshot?.entries.some(row => row.kind === 'file' && row.path === relative && row.sha256 === beforeSha)) return null;
  const signedPost = end.handoff_report && readHandoffMaterial<{
    post_snapshot?: { failureReason?: string; entries?: Array<{ kind: string; path: string; sha256: string }> };
    draft_outputs?: Record<string, string>;
  }>(runDir, end.handoff_report);
  const archived = signedPost?.draft_outputs?.['initial-design-blueprint.yaml'];
  const provenPost = signedPost ? !signedPost.post_snapshot?.failureReason && archived && digest(Buffer.from(archived, 'base64').toString('utf8')) === outputSha
    && signedPost.post_snapshot?.entries?.some(row => row.kind === 'file' && row.path === relative && row.sha256 === outputSha)
    : events.some(event => event.type === 'phase_write_observed' && event.invoke_id === invokeId && 'owned' in event
      && asRecords(event.owned).some(row => row.path === relative && row.pre_sha256 === beforeSha && row.post_sha256 === outputSha));
  if (!provenPost) return null;
  const start = events.findIndex(event => event.type === 'agent_invoke_start' && event.invoke_id === invokeId);
  const prior = latestUsableDesignQuestioning(runDir, ['initial-design-questioning'], projectRoot, events.slice(0, start));
  const preimage = asRecord(YAML.parse(input.before));
  const postimage = asRecord(YAML.parse(input.output));
  const priorBlueprint = prior.original?.beforeDocument;
  if (!preimage || !postimage || !priorBlueprint || !prior.result
    || stableStringify(blueprintAuthorContent(priorBlueprint)) !== stableStringify(blueprintAuthorContent(preimage))) return null;
  for (const key of ['blueprint_id', 'component_id', 'revision']) if (preimage[key] !== postimage[key]) return null;
  if (typeof postimage.blueprint_id !== 'string' || initialDesignRevisionBound(projectRoot, postimage.blueprint_id, postimage.revision)) return null;
  const current = readPhaseRecoveryFile(projectRoot, blueprintPath).bytes;
  if (!current) return null;
  const doc = asRecord(YAML.parse(current.toString('utf8')));
  if (!doc || ['blueprint_id', 'component_id', 'revision'].some(key => doc[key] !== postimage[key])
    || stableStringify(blueprintAuthorContent(doc)) !== stableStringify(blueprintAuthorContent(postimage))) return null;
  const unchanged = stableStringify(blueprintAuthorContent(preimage)) === stableStringify(blueprintAuthorContent(postimage));
  const review = asRecord(doc.review_summary);
  const priorReference = asRecord(preimage.review_summary)?.questioning;
  const currentAnswer = stableStringify(review?.questioning ?? null);
  const currentSha = digest(current.toString('utf8'));
  const restored = unchanged ? priorReference : undefined;
  if (currentSha !== outputSha && currentAnswer !== stableStringify(restored ?? null)) return null;
  if (review) {
    if (restored) {
      review.questioning = structuredClone(restored);
      review.admission = structuredClone(asRecord(preimage.review_summary)?.admission);
    } else delete review.questioning;
  }
  refreshBlueprintFingerprints(doc);
  if (!restored) writeBackAdmission(doc, { projectRoot, canonicalPath: blueprintPath });
  if (current.equals(Buffer.from(YAML.stringify(doc)))) return { path: relative, pre_sha256: outputSha, post_sha256: currentSha };
  const written = writeInitialDesignProjection(projectRoot, blueprintPath, current, doc);
  return written && { path: relative, pre_sha256: written.before, post_sha256: written.after };
}

/** Read the first matching author handback from the original delivery, never from the mutable current draft. */
export function readInitialDesignCandidateAuthorBasis(input: {
  projectRoot: string; manifest: InitialDesignGoalManifest; blueprintPath: string; candidatesPath: string;
  blueprintSha256: string; candidatesSha256: string; questionedAt: string;
}): Buffer | undefined {
  const { projectRoot, manifest } = input;
  const blueprint = path.relative(projectRoot, input.blueprintPath).replace(/\\/g, '/');
  const candidates = path.relative(projectRoot, input.candidatesPath).replace(/\\/g, '/');
  const digest = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
  const fileSha = (snapshot: import('./phase-write-boundary').PhaseInvocationSnapshot | null | undefined, file: string) =>
    snapshot && !snapshot.failureReason ? snapshot.entries.find(entry => entry.kind === 'file' && entry.path === file)?.sha256 : undefined;
  for (const run of readOriginalDeliveryRuns(projectRoot, manifest).filter(run => isInitialDesignManifest(run.manifest))) {
    const runDir = path.resolve(projectRoot, run.manifest.report_dir);
    for (const end of [...run.events].reverse()) {
      if (end.type !== 'agent_invoke_end' || end.phase !== 'initial-design-author' || !end.invoke_id || !end.ts || end.ts > input.questionedAt) continue;
      try {
        const issued = readExecutionRequestOriginal(runDir, end.invoke_id, run.events);
        if (!issued?.event.handoff_request || issued.event.handoff_request.sha256 !== issued.reference.sha256
          || issued.request.purpose !== 'author' || issued.request.context.feature !== manifest.feature
          || issued.request.context.runId !== run.manifest.run_id || issued.request.write_boundary?.executionRole !== 'author'
          || !handbackInvocationCompleted(runDir, issued, end, run.events)) continue;
        const dir = path.join(runDir, path.dirname(issued.reference.path));
        const before = readPhaseRecoveryFile(projectRoot, path.join(dir, 'blueprint-before.yaml')).bytes;
        const pre = issued.request.pre_snapshot;
        if (!before || digest(before) !== fileSha(pre, blueprint)) continue;

        let output: Buffer | null;
        if (end.handoff_report) {
          const accepted = acceptedSessionReport(runDir, issued, run.events);
          if (accepted?.event !== end || fileSha(accepted.postSnapshot, blueprint) !== input.blueprintSha256
            || fileSha(accepted.postSnapshot, candidates) !== input.candidatesSha256) continue;
          const saved = readHandoffMaterial<{ draft_outputs?: Record<string, string> }>(runDir, end.handoff_report);
          const archived = saved.draft_outputs?.['initial-design-blueprint.yaml'];
          output = archived ? Buffer.from(archived, 'base64') : null;
        } else {
          const evidence = asRecord(run.events.find(event => event.type === 'phase_write_observed' && event.phase === end.phase
            && event.invoke_id === end.invoke_id && !('producer' in event)));
          const writes = asRecords(evidence?.owned), observations = asRecords(evidence?.observations);
          const postSha = (file: string) => {
            const beforeSha = fileSha(pre, file);
            const write = writes.find(row => row.path === file);
            if (write) return (write.pre_sha256 ?? undefined) === beforeSha ? write.post_sha256 : undefined;
            return observations.some(row => row.path === file) ? undefined : beforeSha;
          };
          if (postSha(blueprint) !== input.blueprintSha256 || postSha(candidates) !== input.candidatesSha256) continue;
          output = readPhaseRecoveryFile(projectRoot, path.join(dir, 'draft-output.yaml')).bytes;
        }
        if (output && digest(output) === input.blueprintSha256) return output;
      } catch { /* An unavailable original gives the decomposition writer the current identity mismatch. */ }
    }
  }
}

/** Observation only; admission, candidate acceptance and P3 writes remain runtime-owned. */
export function initialDesignCandidateRejection(observed: InitialDesignObservation, error: unknown, rootFeature: string): InitialDesignObservation {
  const findings = error instanceof ChangeUnitCandidateRejected ? error.designAuthority : undefined;
  const { designRepair: _priorRepair, candidateRejection: _priorRejection, ...current } = observed;
  const candidateRejection = error instanceof ChangeUnitCandidateRejected && !findings?.length
    && error.code !== 'change_unit_decomposition_write_failed' ? { code: error.code, detail: error.message } : undefined;
  return { ...current, kind: findings?.length ? 'author' : 'decompose',
    issues: [...current.issues, (error as Error).message],
    ...(candidateRejection ? { candidateRejection } : {}),
    ...(findings?.length ? { designRepair: { feature: rootFeature,
      brief: { class: findings.some(item => item.class === 'B2') ? 'B2' as const : 'B1' as const, items: findings,
        candidateFeedback: (error as Error).message } } } : {}) };
}

export function readInitialDesignDelivery(input: { projectRoot: string; frameworkRoot?: string; manifest: InitialDesignGoalManifest;
  providerState?: 'available' | 'unavailable' | 'unknown'; questioningCurrent?: boolean; questioningResult?: BlueprintRecord | null;
  questioning?: InitialDesignQuestioning }): InitialDesignObservation {
  const blueprintPath = componentBlueprintPath(input.projectRoot, input.manifest.feature);
  const candidatesPath = path.join(path.dirname(blueprintPath), 'change-unit-candidates.json');
  const base = { blueprintPath, candidatesPath };
  const frameworkRoot = input.frameworkRoot ?? resolveProbeFrameworkRoot(input.projectRoot);
  const runAvailable = fs.existsSync(path.resolve(input.projectRoot, input.manifest.report_dir, 'manifest.json'));
  const external = runAvailable ? readInitialDesignSource(input.projectRoot, frameworkRoot, input.manifest) : undefined;
  const designOnly = external?.intake?.design_intent?.design_only === true;
  if (external?.originGap) return { ...base, kind: 'author', issues: [external.originGap] };
  const request = runAvailable ? readInitialDesignRequest(input.projectRoot, frameworkRoot, input.manifest) : undefined;
  if (request) {
    if (request.prepared.originGap || !request.prepared.intake) return { ...base, kind: 'author', request,
      issues: [request.prepared.originGap ?? '原用户请求尚未核实；局部能力仍可接续。'] };
    let blueprintIssues: BlueprintIssue[] = [];
    if (request.frame === 'small') try {
      const loaded = loadCanonicalBlueprint(input.projectRoot, input.manifest.feature);
      blueprintIssues = validateComponentBlueprint(loaded.blueprint, { projectRoot: input.projectRoot, canonicalPath: blueprintPath,
        requestIntake: request.prepared.intake, requestSourceItems: request.prepared.currentScopeItems, requestExternalSource: Boolean(external?.externalSource) });
    } catch (error) { return { ...base, kind: 'author', request, issues: [String(error)] }; }
    if (blueprintIssues.some(issue => issue.severity === 'BLOCKER')) return { ...base, kind: 'author', request, blueprintIssues, issues: blueprintIssues.map(issue => issue.message) };
    if (designOnly && request.frame === 'small') return { ...base, kind: 'construction', request, issues: [] };
    const disposition = initialRequestDisposition(input.projectRoot, frameworkRoot, request);
    return { ...base, kind: 'construction', request: { ...request, implementation: true }, disposition, issues: disposition.reasons };
  }
  if (!fs.existsSync(blueprintPath)) return { ...base, kind: 'author', issues: ['尚无蓝图，按原始需求与真实工程事实完成当前交付切片。'] };
  try {
    const designRepair = runAvailable ? requestDesignRepair(input.projectRoot, input.manifest) : undefined;
    if (designRepair) return { ...base, kind: 'author', designRepair, issues: designRepair.brief.items.map(item => item.basis) };
    const loaded = loadCanonicalBlueprint(input.projectRoot, input.manifest.feature);
    const fresh = input.questioning ? input.questioning.questioningResult : input.questioningResult;
    const usePublished = !fresh && !!publishedQuestioningRef(loaded.blueprint)
      && !input.questioning?.previous && input.questioningCurrent !== false;
    const context = { projectRoot: input.projectRoot, canonicalPath: blueprintPath };
    const blueprint = loaded.blueprint;
    if (!usePublished) writeBackAdmission(blueprint, context, fresh ?? undefined);
    const units = enumerateCanonicalChangeUnits(input.projectRoot, input.manifest.feature);
    const blueprintIssues = [...validateComponentBlueprint(blueprint, { ...context,
      requestSourceItems: external?.currentScopeItems, requestExternalSource: Boolean(external?.externalSource),
      questioning: usePublished
      ? { kind: 'published' } : { kind: 'draft', result: fresh ?? undefined } }),
      ...((designOnly || !units.length && !fs.existsSync(candidatesPath))
        ? blueprintDeclaredAcceptanceIssues(input.projectRoot, input.manifest.feature, blueprint) : [])];
    const result = fresh ?? (usePublished && blueprintIssues.some(issue => issue.id === 'blueprint_admission_false_pass' && issue.path.startsWith('$.items['))
      ? readPublishedBlueprintQuestioning(input.projectRoot, blueprint, blueprintPath).result : undefined);
    const denied = result?.status === 'complete' ? attachedQuestioningBlockers(blueprint, result) : [];
    const identityIssues = blueprintIssues.filter(issue => issue.id === 'blueprint_address_duplicate' && issue.evidence?.length);
    const disposition = resolveCurrentDisposition(readCurrentDispositionInput({ endpoint: 'design', projectRoot: input.projectRoot,
      blueprintPath, blueprint: loaded.blueprint, blueprintIssues: identityIssues.length ? identityIssues : blueprintIssues,
      questioningResult: result, questioningFindings: identityIssues.length ? [] : denied,
      phase: 'component-design', providerState: input.providerState ?? 'unknown' }));
    const state = { ...base, blueprintIssues, disposition, ...(input.questioning ? { questioning: input.questioning } : {}) };
    const feedback = [...blueprintIssues.filter(issue => issue.severity === 'BLOCKER').map(issue => `${issue.id} ${issue.path}: ${issue.message}`),
      ...denied.map(item => `独立质询否定 ${String(item.scope_ref)}：${String(item.question)}；${String(item.answer ?? "")}；verification_refs=${JSON.stringify(item.verification_refs ?? [])}；由设计作者修复，原独立质询再核。`)];
    if (designOnly && disposition.completionEligible) return { ...state, kind: 'decompose', issues: [] };
    const inspection = inspectActiveChangeUnitRuns(input.projectRoot, units.map(item => asChangeUnitArtifact(item.changeUnit)));
    if (!designOnly && inspection.active.length) {
      const readySet = deriveChangeUnitReadySet(input.projectRoot, input.manifest.feature);
      const progression = deriveChangeUnitProgressionDecision(readySet, inspection);
      return { ...state, kind: 'construction', progression, issues: [...feedback, ...progression.reasons] };
    }
    if (initialDesignRevisionBound(input.projectRoot, input.manifest.feature, loaded.blueprint.revision, units)) {
      const items = disposition.completionBlocking.filter(problem => problem.action === 'repair').map(problem => {
        const finding = denied.find(item => problem.id === `open_finding:questioning:${item.scope_ref}`);
        return { class: 'B2' as const, check: finding ? 'initial-design:questioning' : 'initial-design:blueprint', codes: [problem.id],
          artifacts: [...problem.files ?? []],
          basis: finding ? `${problem.detail}；verification_refs=${JSON.stringify(finding.verification_refs ?? [])}；evidence_refs=${JSON.stringify(finding.evidence_refs ?? [])}`
            : problem.detail,
          needs: [...problem.evidence ?? []] };
      });
      if (items.length) return { ...state, kind: 'author', issues: feedback,
        designRepair: { feature: input.manifest.feature, brief: { class: 'B2', items } } };
    }
    if (identityIssues.length) return { ...state, kind: 'author', issues: feedback };
    if (designOnly) return { ...state, kind: disposition.completionBlocking.some(problem => problem.action === 'repair') ? 'author' : 'questioning', issues: feedback };
    if (!units.length && !disposition.completionBlocking.length) return { ...state, kind: 'decompose', issues: ['已准入蓝图尚无canonical CU，提出ChangeUnitCandidate[]供原consumer原子接受。'] };
    const readySet = deriveChangeUnitReadySet(input.projectRoot, input.manifest.feature);
    const progression = deriveChangeUnitProgressionDecision(readySet, inspection);
    const ownershipIssues = readChangeUnitDesignOwnership(input.projectRoot, input.manifest.feature);
    const ownershipFindings = ownershipIssues.map(issue => ({
        check: 'plan:cu:design-basis', class: 'B2' as const, codes: [issue.id],
        artifacts: [path.relative(input.projectRoot, blueprintPath).replace(/\\/g, '/')], basis: issue.message,
        needs: ['原设计作者通过既有CU候选批次为缺失义务选择责任单元；关系/决定/契约和变更目标须明确认领，保留原请求及未变依赖边界。不得让机器补写依赖，也不得降低验收或代写完成原件。'],
      }));
    const deliveryRuns = runAvailable ? readOriginalDeliveryRuns(input.projectRoot, input.manifest) : [];
    const latestChild = (feature: string) => deliveryRuns.filter(run => run.manifest.feature === feature)
      .sort((a, b) => String(a.events.at(-1)?.ts).localeCompare(String(b.events.at(-1)?.ts))).at(-1);
    const designCandidates = readySet.units.filter(item => item.completion.state !== 'VALID').map(candidate => {
      const selected = candidate.changeUnit;
      const feature = deriveChangeUnitFeatureId(selected.blueprint_id, selected.change_unit_id);
      const child = latestChild(feature);
      return { candidate, feature, child, handoff: child && deliveryDesignHalt(child.events) };
    }).sort((a, b) => Number(!!b.handoff) - Number(!!a.handoff));
    for (const { candidate, feature, child, handoff } of designCandidates) {
      const selected = candidate.changeUnit;
      const frameworkRoot = input.frameworkRoot ?? resolveProbeFrameworkRoot(input.projectRoot, __dirname);
      const phases = new Set(candidate.completion.currentDisposition?.completionBlocking
        .filter(problem => problem.owner === 'external' && problem.action === 'repair').map(problem => problem.source_phase ?? problem.phase));
      // An unfinished CU has no completion record yet; its real handoff still identifies the source to re-diagnose.
      const handedOff = new Set<string>();
      const answered = new Set<string>();
      const published = new Set<string>();
      if (child && !isInitialDesignManifest(child.manifest) && handoff) {
        for (const item of handoff.brief.items) {
          const phase = item.refusal?.phase ?? item.check.split(':')[0];
          if (featurePhasesFromWorkflow(resolveWorkflowSpec(input.projectRoot, { frameworkRoot })).some(family => family === phase)) phases.add(phase);
          if (item.refusal) handedOff.add(item.refusal.fingerprint);
        }
        if (handedOff.size) for (const { result, halt, brief } of readChildDesignRepairResults(input.projectRoot, child.manifest, deliveryRuns)) {
          if (halt !== handoff.halt) continue;
          const returned = asRecord(result)!;
          if (returned.stage === 'published' && (returned.outcome === 'recovered' || returned.failed_step === 'probe')) {
            for (const item of brief.items) if (item.refusal) {
              if (returned.outcome === 'recovered') answered.add(item.refusal.fingerprint);
              else published.add(item.refusal.fingerprint);
            }
          }
          if (returned.stage === 'failed' && Array.isArray(returned.declined_candidates)) {
            for (const id of returned.declined_candidates) answered.add(String(id).replace(/^repair_candidate:/, ''));
          }
        }
      }
      const findings: import('./blueprint-skill-projection').DesignAuthorityFinding[] = [
        ...diagnoseBlueprintSkillAuthority(input.projectRoot, frameworkRoot, feature).findings, ...ownershipFindings,
      ];
      for (const phase of phases) {
        let runId: string | undefined;
        try { runId = JSON.parse(fs.readFileSync(path.join(featurePhaseReportsDir(input.projectRoot, feature, phase, frameworkRoot), 'summary.json'), 'utf8')).run_id; }
        catch { /* The shared diagnosis retains unavailable source facts as unresolved. */ }
        findings.push(...diagnoseDesignAuthority(input.projectRoot, frameworkRoot, feature, phase, child?.manifest.run_id ?? runId).findings
          .filter(item => !item.refusal || handedOff.has(item.refusal.fingerprint) && !answered.has(item.refusal.fingerprint)));
      }
      for (const item of findings) if (item.refusal) published.delete(item.refusal.fingerprint);
      for (const fp of published) answered.add(fp);
      if (child && handedOff.size && [...handedOff].every(fp => answered.has(fp))
        && !findings.some(item => item.refusal)) {
        return { ...state, kind: 'construction', progression: { action: 'resume_active', readySet,
          activeRun: { featureId: feature, runId: child.manifest.run_id }, reasons: ['原根已交回当前子停机所列设计裁定。'] },
          issues: feedback };
      }
      const diagnosis = { findings: [...new Map(findings.map(finding => [stableStringify(finding), finding])).values()] };
      if (diagnosis.findings.length) {
        const cuPath = path.relative(input.projectRoot, changeUnitPath(input.projectRoot, selected.blueprint_id, selected.change_unit_id)).replace(/\\/g, '/');
        const designRepair = { feature: diagnosis.findings.some(item => item.artifacts.includes(cuPath)) ? feature : input.manifest.feature,
          brief: { class: diagnosis.findings.some(item => item.class === 'B2') ? 'B2' as const : 'B1' as const, items: diagnosis.findings,
            ...(child && handoff && diagnosis.findings.some(item => item.refusal)
              ? { childHalt: { feature, runId: child.manifest.run_id, eventIndex: handoff.eventIndex } } : {}) } };
        return { ...state, kind: 'author', designRepair, progression, issues: diagnosis.findings.map(item => item.basis) };
      }
    }
    if (disposition.completionBlocking.some(problem => problem.action === 'repair')) return { ...state, kind: 'author', issues: feedback };
    if (disposition.completionBlocking.length) {
      if (input.questioning?.selectedScopes?.length || input.questioning?.validationIssues.length) return { ...state, kind: 'questioning', issues: feedback };
      if (!units.length && fs.existsSync(candidatesPath)) {
        const precheck = inspectChangeUnitCandidateBatch({ projectRoot: input.projectRoot, blueprintId: input.manifest.feature, candidatesPath });
        if (precheck.issues.length) {
          const issues = precheck.issues.map(issue => {
            const where = issue.locations?.map(({ target, field }) => `${target.view_id ? `view:${target.view_id}/` : ''}${target.kind}:${target.id}.${field}`);
            return `${issue.code}${issue.change_unit_id ? ` [${issue.change_unit_id}]` : ''}：${issue.message}${where?.length ? `（${where.join('、')}）` : ''}`;
          });
          if (precheck.designAuthority?.length) return initialDesignCandidateRejection({ ...state, kind: 'author', issues: [] },
            new ChangeUnitCandidateRejected(precheck.issues[0].code, issues.join('\n'), precheck.designAuthority), input.manifest.feature);
          return { ...state, kind: precheck.issues.some(issue => issue.owner === 'blueprint') ? 'author' : 'decompose',
            issues, candidateRejection: { code: precheck.issues[0].code, detail: issues.join('\n') } };
        }
      }
      return { ...state, kind: 'questioning', issues: feedback };
    }
    if (ownershipFindings.length) return { ...state, kind: 'author', issues: ownershipIssues.map(issue => issue.message),
      designRepair: { feature: input.manifest.feature, brief: { class: 'B2', items: ownershipFindings } } };
    return { ...state, kind: 'construction', progression, issues: progression.reasons };
  } catch (error) {
    if (!(error instanceof ComponentBlueprintResolutionError)) throw error;
    return { ...base, kind: 'author', issues: [(error as Error).message] };
  }
}

export function initialDesignInvocationLabel(observation: InitialDesignObservation): string {
  return observation.scope ? `initial-design-scope-${path.basename(path.dirname(observation.scope.candidatePath))}`
    : observation.kind === 'decompose' ? 'initial-design-decomposition'
    : `initial-design-${observation.kind === 'questioning' ? 'questioning' : 'author'}`;
}

function previousDesignWork(input: { projectRoot: string; frameworkRoot: string; manifest: InitialDesignGoalManifest; observation: InitialDesignObservation; deliveryRuns?: readonly DeliveryRunFacts[]; questioningInputs?: string[] }): { lines: string[]; questioned: boolean; formatRepair?: boolean; selectedScopes?: string[]; validationFeedback?: string } {
  const directory = path.dirname(input.observation.blueprintPath);
  const files = fs.existsSync(directory) ? fs.readdirSync(directory, { withFileTypes: true })
    .filter(item => item.isFile() && /\.(md|yaml|json)$/.test(item.name)).map(item => path.join(directory, item.name)) : [];
  const parts = files.length ? [`已有设计材料${input.observation.kind === 'questioning' ? '位置（正文阅读后按核源步骤读取）' : '（先读并继续，不从零重复探索）'}：\n${files.join('\n')}`] : [];
  if (input.observation.kind === 'author') {
    const denied = independentQuestioningBlockers(input.observation.questioning?.previous);
    if (denied.length) parts.push('已有独立质询否定（历史上下文，须核本轮原件）：\n'
      + denied.map(item => `${String(item.scope_ref)}：${String(item.question)}\n${String(item.answer ?? '')}`).join('\n\n'));
  }
  const label = initialDesignInvocationLabel(input.observation);
  const runs = input.deliveryRuns ?? readOriginalDeliveryRuns(input.projectRoot, input.manifest);
  if (input.observation.kind === 'questioning') {
    let questioning = input.observation.questioning;
    let actualDiff: import('./types').ContextFileEntry[] | null = null;
    try {
      const current = loadCanonicalBlueprint(input.projectRoot, input.manifest.feature).blueprint;
      questioning ??= readInitialDesignQuestioning(input.projectRoot, input.manifest, input.observation.blueprintPath, current, runs);
      const previous = questioning.original;
      input.questioningInputs?.push(...questioningRunInputs(input.projectRoot, current, questioning.previous ?? undefined));
      if (previous?.beforeDocument) actualDiff = [{ label: '(actual blueprint changes)',
        content: describeQuestioningChanges(previous.beforeDocument, current, previous.beforeSource, input.observation.blueprintPath) }];
    } catch { /* Missing originals retain full first-reading context. */ }
    const previous = questioning?.original;
    const selectedScopes = questioning?.selectedScopes;
    parts.push(...independentVerificationContext({ designQuestioning: true, previousOriginal: previous
      ? { label: previous.source, kind: 'path', content: '上轮独立原件；只定向读取本轮范围的原结论及来源，未变项由机器保留。' } : null,
      actualDiff, affectedDependencies: questioning?.affectedDependencies ?? [],
      currentEvidence: [{ label: input.observation.blueprintPath, kind: 'path', content: '当前设计与全部机器缺口；旧run基线不是上次Q前像。' }] })
      .map(entry => `${entry.label}\n${entry.content}`));
    if (questioning?.previous) {
      const relevant = asRecords(questioning.previous.items).filter(item => selectedScopes?.includes(String(item.scope_ref)));
      parts.push(`本轮相关旧结论与未决项位置：${previous?.source}。scope=${relevant.map(item => item.scope_ref).join('、')}；依原件定向核实，不复制全部旧回答。`);
    }
    if (questioning?.unavailable) parts.push('上次质询未交回可用对象，请按既有格式返回。');
    return { lines: parts, questioned: !!previous, selectedScopes, formatRepair: questioning?.unavailable,
      validationFeedback: questioning && renderQuestioningValidationFeedback(questioning.validationIssues) };
  }
  const previous = runs.filter(run => run.manifest.feature === input.manifest.feature).flatMap(run => run.events
    .filter(event => event.type === 'agent_invoke_end' && event.phase === label && event.invoke_id).map(event => ({ run, event })))
    .sort((a, b) => String(a.event.ts).localeCompare(String(b.event.ts))).at(-1);
  if (!previous) return { lines: parts, questioned: false };
  const { run, event } = previous;
  const runDir = path.resolve(input.projectRoot, run.manifest.report_dir);
  let body: string | null = null;
  let source: string;
  // Read the previous call's transport, including process -> session successors.
  if (event.handoff_report) {
    source = path.resolve(runDir, event.handoff_report.path);
    const saved = readHandoffMaterial<{ report: SessionExecutionReport; draft_outputs?: Record<string, string> }>(runDir, event.handoff_report);
    body = saved.report.details ?? null;
  } else {
    const directory = path.join(runDir, 'phases', label, event.invoke_id!);
    const events = path.join(directory, 'agent-events.jsonl');
    source = fs.existsSync(events) ? events : path.join(directory, 'agent-output.log');
    if (fs.existsSync(source)) {
      const raw = fs.readFileSync(source, 'utf8');
      body = extractProviderFinalText(raw, run.manifest.adapter);
    }
  }
  const completed = invocationCompleted({ ...event, exitCode: event.exit_code });
  parts.push(`前次本职责实际执行结果：status=${event.status ?? 'unknown'}，exit=${event.exit_code ?? 'unknown'}，正常完成=${completed}，timed_out=${event.timed_out === true}。调用结束不等于本职产物完成。\n原调用与日志按 ${path.resolve(input.projectRoot, input.manifest.report_dir, 'events.jsonl')} 及manifest既有lineage中的本职责最近记录定位；调用编号和日志路径只作审计，不构成新业务工作。\n前次最终正文（只作线索，不是质量结论或本次授权）：\n${body || '无可提取的最终正文；按磁盘材料和当前机器缺口继续，不猜上轮结果。'}`);
  return { lines: parts, questioned: false };
}

function questioningReadingInstruction(blueprintPath: string, recheck: boolean, material: unknown[]): string {
  const review = path.join(path.dirname(blueprintPath), 'component-blueprint.review.md');
  const reading = recheck
    ? `${QUESTIONING_REPAIR_SOURCE_ORDER}\n这是修订后的独立复核。完成定向核源后，读变更涉及的当前正文、图和关联消费者，核本轮指定 scope 所涉旧意见、直接影响、精确验收和跨视图一致性。`
    : ['这是首次独立阅读。先读首屏复述现状、变化、结果与范围，再只用八章正文逐题作答并定位读不懂之处。答完后才打开明细链接、YAML、需求原文或项目源码。',
      '1. 能否向首次接触需求的人讲清方案和用户结果？',
      '2. 关键取舍、理由和已有被否方案是什么？',
      '3. 调用从哪里开始、怎样返回、每个环节由谁负责？',
      '4. 存储、安全和账号隔离如何实现？',
      '5. 成功、失败、中断分别到哪里，用户如何继续？',
      '6. 当前正式 CU 如何分工，依赖和安全中间态是什么？',
      '7. 代码落在哪些模块、文件组和类，各自有什么用途？',
      '8. 如何验收，每个结果归属哪个目标和编号？',
      '核对图题看点和同名分支的终态。按图源核对关键责任与返回，预览不可用时记录未核验的视觉项。'].join('\n');
  const verification = '按本轮顺序使用原需求、工程证据和当前蓝图，实质核验本轮指派的 scope。未变且未指派的 scope 沿用原题原答。涉及 gap 时核实 needed_by 对应当前切片或受控远期；仍不明确或原 blocker 未解除就否定并交作者澄清。';
  material.push(review, reading, verification);
  return `评审文档：${review}\n${reading}\n${verification}`;
}

export function initialDesignAuthorInstruction(input: { projectRoot: string; frameworkRoot: string; manifest: InitialDesignGoalManifest; observation: InitialDesignObservation; autonomyAuthorized: boolean; designOnly?: boolean; deliveryRuns?: readonly DeliveryRunFacts[]; material?: unknown[]; checkerResultPath?: string; questioningInputs?: string[] }): string {
  const { manifest, observation, frameworkRoot, projectRoot } = input;
  const request = observation.request;
  const external = readInitialDesignSource(projectRoot, frameworkRoot, manifest);
  const sourceRefs = external?.sourceRefs ?? manifest.requirement_source_files;
  const prepareDesign = observation.kind === 'author' && (!request || request.frame === 'small' && !request.implementation);
  const designPreparation = prepareDesign ? prepareDesignExtensions({ projectRoot, frameworkRoot, blueprintId: manifest.feature,
    requirement: manifest.requirement, requirementSources: request?.prepared.sourceRefs ?? sourceRefs, materialSources: external?.materialSources,
    ...((request || external) ? { requestFile: path.relative(projectRoot, (request?.prepared ?? external!).requestFile).replace(/\\/g, '/') } : {}) }) : undefined;
  const bound = designPreparation?.extension_preparation;
  const participation = bound && (bound.bindings.length || bound.skipped.length) ? bound : undefined;
  const designMaterial = designPreparation && (external || participation || designPreparation.knowledge.entries.length || designPreparation.knowledge.notices.length)
    ? renderDesignExtensionPreparation({ ...designPreparation, extension_preparation: external ? bound : participation }) : undefined;
  if (participation && designPreparation) {
    input.material?.push({ extension_preparation: participation, knowledge: designPreparation.knowledge });
  }
  if (input.observation.request) {
    const { request } = input.observation, relative = (file: string) => path.relative(input.projectRoot, file).replace(/\\/g, '/');
    const requestFile = relative(request.prepared.requestFile), reportDir = relative(request.prepared.reportDir);
    input.material?.push({ original_request: requestFile, requirement: input.manifest.requirement, frame: request.frame,
      source_refs: request.prepared.sourceRefs, baseline: request.prepared.intake?.baseline,
      targets: initialRequestWriteTargets(input.projectRoot, input.frameworkRoot, input.observation),
      excluded: request.prepared.intake?.control.excluded ?? [],
      ...(input.observation.disposition ? { feedback: dispositionFacts(input.observation.disposition) } : { issues: input.observation.issues }) });
    if (!participation && designMaterial) input.material?.push(designMaterial);
    return [`原始正式需求：${input.manifest.requirement}`, `继续同一原run ${input.manifest.run_id}；当前采用${request.frame === 'small' ? '小型' : '特别简单'}档。原业务目标、来源、基线、历史与真实FAIL全部保留。`,
      `原request：${requestFile}；原始业务来源：${request.prepared.sourceRefs.join('、')}。不得手改request的来源/基线/控制字段。`,
      ...(external?.componentId ? [`本次已绑定 component_id=${external.componentId}。蓝图必须沿用该身份。`] : []),
      request.implementation ? `在同一作者窗口实现并验证本请求；当前真实目标：${initialRequestWriteTargets(input.projectRoot, input.frameworkRoot, input.observation).join('、')}。沿原写界，不改framework、原run/其它请求或清理历史。`
        : `只在本请求自己的 ${input.observation.blueprintPath} 完成目标/来源、可执行验收ID、已知文件、必要局部选择四项。保留已有业务内容；不填admission，不要求完整视图、独立Q/CU或评审文档。`,
      ...(request.frame === 'small' ? ['在适用验收写清触发、先后步骤及可观察结果。涉及持久化或顺序时，写明如何触发真实读回以及逐步检查结果。'] : []),
      ...(designMaterial ? [designMaterial] : []),
      request.frame === 'small' ? `小型校验/重绑：npm run check:component-blueprint -- --project-root ${JSON.stringify(input.projectRoot)} --blueprint ${JSON.stringify(input.manifest.feature)} --request-file ${JSON.stringify(requestFile)} --prepare-source --json` : '特别简单不强制蓝图；保留旧材料，直接实现并调用本请求适用能力。',
      ...(input.designOnly ? [] : [
      `实际编译：npm run compile -- --project-root ${JSON.stringify(input.projectRoot)} --session-ref ${JSON.stringify(request.prepared.intake?.session_ref ?? '')} --report-dir ${JSON.stringify(reportDir + '/compile')} --json`,
      `review/UT沿原request：npm run check -- --project-root ${JSON.stringify(input.projectRoot)} --phase <review|ut|testing> --request-file ${JSON.stringify(requestFile)}。UT用真实--test-target/--allow-test-write与canonical路径#AC-ID；必要testing仍须实际执行。固定小型/特别简单不等于排除验证，既有FAIL不能标PASS。`,
      '已知contracts.files不是永久施工锁。必要新增辅助源码/测试先经上述原request --prepare-request配--target/--test-target/--allow-test-write准备真实目标；保留当前成果并报告新目标，原runtime会在同run重读并签下一原owner写窗口，再写新增路径。不得先越界写入或手改机器授权字段。']),
      ...(input.designOnly ? ['原用户明确只交付设计。交回短蓝图和验收绑定后结束本职，不写产品或测试代码。'] : []),
      `当前未完：${input.observation.issues.join('；')}。缺原件/基线时明确origin_gap，可保留局部工具结果，不伪造完整请求通过。`,
    ].join('\n\n');
  }
  const questioning = observation.kind === 'questioning';
  const designRole = questioning || observation.kind === 'author';
  const deliveryRuns = input.deliveryRuns ?? (questioning ? readOriginalDeliveryRuns(projectRoot, manifest) : undefined);
  const prior = previousDesignWork({ ...input, deliveryRuns });
  const constructionEvidence = questioning ? constructionQuestioningEvidence(projectRoot, frameworkRoot, manifest.feature, deliveryRuns) : undefined;
  if (constructionEvidence) input.questioningInputs?.push(...constructionEvidence.files);
  const readingMaterial: unknown[] = [];
  const questioningBoundary = '必须在实际独立只读上下文/独立provider执行，不写蓝图/工程文件，不继承作者私有上下文。最终只返回既有questioning形状的JSON对象；框架保留本次原件，完成调用与只读核对后，仅在正式发布写原件定位及已采纳的施工提醒。';
  const questioningInstruction = questioning
    ? `${questioningBoundary}\n${questioningReadingInstruction(observation.blueprintPath, prior.questioned, readingMaterial)}` : undefined;
  if (questioning) readingMaterial.unshift(questioningBoundary);
  let sliceId = `${manifest.feature}:current`;
  let blueprint: BlueprintRecord | undefined;
  try {
    blueprint = loadCanonicalBlueprint(projectRoot, manifest.feature).blueprint;
    sliceId = currentBlueprintSliceId(blueprint) ?? sliceId;
  }
  catch { /* A missing or malformed author draft still receives the machine-allocated ID. */ }
  const predecessors = questioning && blueprint
    ? predecessorQuestioningSources(projectRoot, manifest.feature, blueprint, manifest.requirement, sourceRefs,
      prior.questioned ? 'excerpts' : 'locations') : undefined;
  if (predecessors) input.questioningInputs?.push(...predecessors.files);
  const sources = (sourceRefs ?? []).join('、') || `${manifest.report_dir}/manifest.json#requirement`;
  if (questioning && external) input.questioningInputs?.push(...[...external.sourceRefs, ...external.materialSources ?? []].map(ref =>
    path.resolve(projectRoot, ref.split('#', 1)[0])));
  const decompositionRequest: string[] = [];
  if (observation.kind === 'decompose') {
    const options = initialDesignRequestOptions(projectRoot, frameworkRoot, manifest);
    if (fs.existsSync(path.resolve(projectRoot, options.requestFile))) {
      try {
        const { intake } = prepareDesignRequest({ ...options, readonly: true });
        const nativeUsers = intake?.user_messages ?? (intake ? [intake.user] : []);
        const acceptedControls = readDesignGoalOrigin(projectRoot, options.originRequest).controls.flatMap(control => control.user ? [control.user] : []);
        const extraUserText = [...new Set([...nativeUsers, ...acceptedControls].map(user => user.text.trim()))]
          .filter(text => text && !manifest.requirement?.includes(text));
        if (extraUserText.length) decompositionRequest.push(`原请求已核用户原话（含关联补充）：\n${extraUserText.join('\n\n')}`);
      } catch (error) {
        decompositionRequest.push(`原请求的原生补充当前无法核实：${(error as Error).message}。沿已确认需求与你可核实的来源处理边界。`);
      }
    }
  }
  const schemas = ['app-component-blueprint.schema.json', 'runtime-data-flow.schema.json', ...(!input.designOnly ? ['change-unit.schema.json'] : [])];
  const designPrecheck = `npm run check:change-unit -- --project-root ${JSON.stringify(input.projectRoot)} --blueprint ${JSON.stringify(manifest.feature)} --precheck --json`;
  const parts = [
    ...(questioning ? [prior.questioned ? '本职终点：先独立核源，再对照当前蓝图和旧意见完成复核。' : '本职终点：完成当前蓝图的真实独立质询；先读评审正文，再核来源与当前设计。'] : [
      `原始正式需求：\n${manifest.requirement}`, input.designOnly ? '原用户明确只交付设计。完成当前蓝图和独立质询后交回，勿分解 CU 或施工。' : `请求终点：${manifest.initial_design.completion_target}；${manifest.initial_design.requested_results.filter(result => result.trim() !== (manifest.requirement ?? '').trim()).join('；') || '完成上述原始需求的全部适用CU正式交付。'}`,
    ]),
    `需求原件${questioning ? `位置（${prior.questioned ? '复核先读原句' : '正文阅读后核源'}）` : ''}：${sources}`,
    ...(external?.materialSources?.length ? [`补充事实材料：${external.materialSources.join('、')}。按原件核实其用途和权威。`] : []),
    `固定blueprint_id=${manifest.feature}；产品工程根=${input.projectRoot}；框架根=${frameworkRoot}。`,
    ...(external?.componentId ? [`本次已绑定 component_id=${external.componentId}。蓝图必须沿用该身份。`] : []),
    ...(questioning ? [] : [renderBlueprintFieldResponsibilities()]),
    ...(observation.kind === 'author' ? [`机器分配的当前切片技术标识=${sliceId}。作者只在业务gap.needed_by引用；admission整块（含current_slice和编号）由runtime维护，作者不得写入。`] : []),
    `读取 ${path.join(frameworkRoot, 'skills/project/component-design/SKILL.md')} 及其P1工作流；${questioning ? '工程AGENTS、catalog/glossary/architecture和必要源码依本轮阅读顺序使用。' : '执行前读取工程AGENTS、catalog/glossary/architecture和相关真实源码。'}`,
    `当前准确schema：${schemas.map(name => path.join(frameworkRoot, 'harness/schemas', name)).join('；')}。${questioning ? '按本轮阅读顺序' : ''}读取schema原文与相关跨视图检查规则，不猜字段、不复制示例答案。`,
    ...(input.autonomyAuthorized ? [
      '本次控制入口已核实可信原请求的原范围自主完整交付授权；这不是由运输能力、默认never/goal_mode、历史日志或Agent留痕授予的新权。',
      ...(designRole ? renderDesignAuthorityBoundary(questioning ? 'questioning' : 'author') : []),
      `原目标内常规确认依 ${path.join(frameworkRoot, 'skills/reference/user-confirmation-ux.md')} §9 自动决议，不重复索取已授事项；真实目标/验收改变、秘密、不可逆动作与用户硬预算仍守实际授权，不以此降低质量门或伪造人签。留痕只记入当前写集内既有设计材料，不另写phase账本。`,
      ...(designRole ? [questioning
        ? '核对设计方基于原文条件或时间范围的解释是否忠于全部当前适用要求与证据；只有解释会改变原需求/验收，或确实无法同时满足当前适用要求时，才判定需要需求方裁决。授权不代替独立质询、检查或准入。'
        : '原文有不同表述时，在原需求内依据原文自身的条件或时间范围解释，保留全部本次适用要求，将有来源依据的设计决定及两方出处记入现有设计材料，再交独立质询；不改需求，不删验收，不伪称用户逐项确认。'] : []),
    ] : []),
    '按原P1范围处理当前交付切片：稳定义务、可观察通道和真实内部/外部契约从原需求及工程事实取得。',
    questioning ? '本次独立质询只读；只通过结果运输返回本次JSON原件，不写蓝图或其它工程文件。'
      : `本次唯一作者写集：${observation.scope?.candidatePath ?? (observation.kind === 'decompose' ? observation.candidatesPath : path.dirname(observation.blueprintPath))}。范围候选仅经现有prepare-scope命令生成。不得写产品源码、测试、framework或其它Feature/CU；不自行签机器准入、receipt、events或完成。`,
    ...(designMaterial ? [designMaterial] : []),
    ...(questioning ? [] : prior.lines),
    ...(observation.kind === 'author' ? [
      `本次必须实际编写或补齐 ${observation.blueprintPath}，不是只调查、写author-findings.md或报告尚未完成。已有发现是中间材料；完成必要定向核实后立即把本次真实设计写进schema蓝图，并按当前机器缺口继续修到本职可交接。`,
      '先完成原需求的当前切片、4+1视图、稳定义务、内部/外部契约与数据/导航/失败恢复闭环；不等另一位作者接手，不以尚待独立质询为停止写蓝图的理由。没有真实授权或必需事实时明确具体缺口，不编答案。',
      '决定只写在负责它的设计目标，相关视图按稳定地址引用。直线旅程按步骤写，真实分支或回头路用流程图，三方以上或需要分清失败责任时用时序图。作者图按 source_view_id 归位，label 写一句看点，分支走到终态或接回主线；结果与恢复依据用例、flow、旅程和验收的原字段。',
      '在所属节点的 typed contracts.interfaces 声明接口方法签名。流程 ordered_steps 可用 interface:view:development/node:<node_id>/<class>#<method>，业务分支写成功、重复和失败的去向。用例数据边界 methods 使用所属类下唯一的方法名或同一完整引用；验收保留可观察结果，独立 DTO 显式描述转换。',
      '从原需求提取当前切片的预期结果，每个需独立证据的行为给独立验收 ID、真实产品触发和可观察通道。结果页出现证明页面已到达；逐项说明 UI checkpoint 的元素或断言能观察哪个承诺，多个 UI 义务可以共用动作。应用内测试即使在真机执行也归 unit，可分别验证输入映射与默认值、生产持久化写入及实际读回、实际调用次数。跨层行为说明同一次对象的生产、交接、消费与清理；交回前核对同一 CU 的 ID，保留完整一致的共享定义。',
      'focus 写应观察的结果与通道。使用已核产品事实写适用 P0 检查点和逐字需求引用；具体测试 API、定位或注入方式、数据前置、可运行用例与断言强度在既有 CU 计划和原验证职责确定。缺测试时保留原义务并将执行留给该职责；先完成本轮产品设计与来源。',
    ] : []),
    ...(observation.scope ? [
      `本次只准备已准入真实CU ${observation.scope.feature} 的施工范围输入，不写产品/测试/蓝图/canonical CU或其它CU。`,
      `必须使用既有机器命令生成 ${observation.scope.candidatePath}，不能手写绑定或假impact。\n${observation.scope.command}`,
      `D（原阶段域）=[${initialDesignPhasePolicy(input.projectRoot, frameworkRoot, manifest).domain.join(',')}]；E（明确动作）=[${initialDesignPhasePolicy(input.projectRoot, frameworkRoot, manifest).explicit.join(',')}]。本CU动作A由你按原请求/已准入CU选择，必须保留E且只能取D内阶段。E空不等于没有交付责任；不可删显式testing，也不把域D全抄成用户明确要求。完整feature的验收、设备与视觉义务仍由原resolver全量派生，不列testing不会裁掉真实设备/视觉要求；不得因缺工具缩减原目标。`,
      'impact-behavior-change判断的是最终用户在运行产品上可见或可操作的行为变化，不等同任何内部函数、公开API或部件状态变化。true会使testing入链并要求真实设备工具链；false仍保留验收设备层、性能待定和视觉定档的真实义务。工具缺失不是选择false的理由。依据该CU真实设计、源码与验收给完整判断、理由和实际来源；未知不能默认为false，也不复制root结论。必须整份生成候选，不手改hash。完成本职输入准备后由runtime严格验证、正式出生并施工。',
    ] : []),
    ...(observation.kind === 'decompose' ? ['同一次设计作者交回新 CU 候选。以 artifact.component_blueprint_ref 绑定当前蓝图；在 artifact.design_refs 逐条写 {target: {kind, view_id?, id}, implementation_refs, verification_refs}，工具从每条稳定目标展开原 design_ref_mappings 和精确蓝图身份。touches[].design_ref 可用 {target}。construction_mapping 填 predicate_mappings 与 provide_mappings，引用真实 implementation_refs 和 test_refs。保留旧完整映射时须与显式声明一致。未落盘文件可用 planned:；施工和测试落点按实际证据填写，有歧义交原作者核对。接受方填真实 change_unit_ref，再由原 writer 校验并物化 Feature 契约。保留全部已有 canonical CU、蓝图及有效交付原件；现有 CU 修订交原正式事务。'] : []),
    ...(observation.kind === 'decompose' ? [
      ...decompositionRequest,
      '用已准入蓝图、原始正式需求和已确认范围决定交付边界，先尝试用一个 CU 完成当前交付。保留用户明示的单 CU、分批交付和施工禁区，以及全部适用验收。首判档位只决定起步深度，候选数量按真实交付边界确定。',
      '每多拆出一个 CU，交回前逐个核对并在现有字段写清：通过 purpose、design_refs 和 target_predicates 指出单独交给谁、验收哪个原请求或设计承诺；用 provides、requires 和 verification_refs 说明可观察结果或稳定契约及其实际消费者或可执行验证；用 safe_intermediate_state 说明能否安全单独合入，以及和相邻候选合并会失去哪条交付、消费或分批验收边界。独立结果之间可以没有依赖边。',
      '若合并仍保留这些边界，先合并再提交。多个页面、实现层、单测或各自的验收 ID 本身不足以证明独立交付。可安全独立合入的技术契约须有实际消费者或可执行验证，且后续交付不会反向推翻其核心设计。只修候选问题时保留蓝图；真实未决设计问题交原设计责任方。',
      '映射到框架 testing 计划时，用候选自己的 blueprint_id 与 change_unit_id 解析长期引用。CU 计划落在自身目录，施工映射只引用长期计划位置。',
      buildChangeUnitTestingLocationHint(input.projectRoot, manifest.feature),
    ] : []),
    ...(!input.designOnly && (observation.kind === 'author' || observation.kind === 'decompose') ? [
      `本会话内运行只读预检（cwd=${path.join(frameworkRoot, 'harness')}）：${designPrecheck}。已准备候选时加 --candidates ${JSON.stringify(observation.candidatesPath)}，一并修复归本责任方的 issues 并复验。ready_for_questioning 表示作者可修项已就绪；pending_questioning 由 runtime 签发真实独立质询，不要求作者证明其已通过。正式接收仍重读当前绑定并原子写出。`,
    ] : []),
    observation.kind === 'questioning'
      ? questioningInstruction!
      : observation.kind === 'author'
        ? '按原始需求与真实工程事实设计当前切片，保留本次必要契约、数据闭环及风险。内部存储契约可direction: internal，不要求制造远程API。不得自写独立questioning；机器admission由runtime派生。'
        : '只在本次签发写集内完成前述候选或范围输入；蓝图设计缺口交原设计责任方，不自行补改蓝图，不扩大当前写集或删除真实义务。',
    ...(predecessors ? [predecessors.instruction] : []),
    ...(questioning ? prior.lines : []),
    ...(questioning && prior.validationFeedback ? [prior.validationFeedback, QUESTIONING_VALIDATION_REPAIR] : []),
    ...(constructionEvidence ? [constructionEvidence.instruction] : []),
    ...(observation.kind === 'questioning' ? renderQuestioningResultInstructions(loadCanonicalBlueprint(input.projectRoot, manifest.feature).blueprint, 'initial-design-questioning', prior.selectedScopes, observation.questioning?.previous ?? undefined) : []),
    input.designOnly ? `蓝图位置：${observation.blueprintPath}` : `蓝图位置：${observation.blueprintPath}；候选位置：${observation.candidatesPath}。候选形状为[{providerId,artifact,construction_mapping}]；construction_mapping不含change_unit_ref，由接受方填真实身份。已有CU不重复创建。`,
    questioning ? `机器checker由原owner已执行；UTF-8结构化结果：${input.checkerResultPath ?? '本提示当前机器缺口'}。读取该结果及必要证据，不自行重复发现命令、重定向、转码或写临时JSON；输入已变化使结果过期时才定向重算。`
      : `实际检查命令（cwd=${path.join(frameworkRoot, 'harness')}）：npm run check:component-blueprint -- --project-root "${input.projectRoot}" --blueprint "${manifest.feature}" ${observation.kind === 'author' ? '--write-review ' : ''}--json。检查仍待质询不等于任务停止，报告真实产物/问题后由runtime继续。`,
    input.designOnly ? '完成本职工作后真实报告，由 runtime 核验设计、独立质询及本单要求的出版。'
      : '完成本职工作后真实报告；作者调用结束不是原始交付完成。runtime负责真实检查、独立质询、CU接受/readiness与后续施工，不要自选阶段或伪造CU身份。',
    `当前职责=${observation.kind}。${questioning && input.checkerResultPath ? `当前机器缺口见 ${input.checkerResultPath}。` : `问题：\n${observation.issues.join('\n')}`}`,
  ];
  // Historical prose is reading context; candidates and actual dependencies are observed separately.
  input.material?.push(...parts.filter(part => (!participation || part !== designMaterial) && !prior.lines.includes(part)).map(part =>
    part === parts.at(-1) && observation.disposition ? dispositionFacts(observation.disposition)
      : part === questioningInstruction ? readingMaterial : part), { formatRepair: prior.formatRepair === true });
  return parts.join('\n\n');
}

export interface InitialDesignDeliveryProjection {
  kind: 'initial_design_delivery'; feature: string; run_id: string;
  status: 'RUNNING' | 'HALTED' | 'COMPLETED';
  stage: 'author' | 'questioning' | 'decompose' | 'construction';
  complete: boolean;
  halt_reason?: string;
  recovery?: Record<string, unknown>;
  publication?: import('./design-publication').DesignPublicationResult;
  current?: { feature: string; run_id?: string; phase?: string; deadline?: string };
  issues: string[];
  activity: { calls: number; active_ms: number };
  last_invocation?: { invoke_id: string; phase?: string; call_status: string; result_usable: boolean | null;
    questioning?: { blockers: number; open_decisions: number; source: string } };
  current_disposition: CurrentDisposition;
  next_action: string;
  /** Read-only cursor across this request's original and origin-bound run events. */
  event_count: number;
}

export function readInitialDesignWriteEvents(projectRoot: string, manifest: InitialDesignGoalManifest, current?: readonly GoalRunEvent[]): GoalRunEvent[] {
  const prior = manifest.successor_of && fs.existsSync(path.resolve(projectRoot, manifest.report_dir, 'manifest.json')) ? readOriginalDeliveryRuns(projectRoot, manifest)
    .filter(run => isInitialDesignManifest(run.manifest) && run.manifest.run_id !== manifest.run_id)
    .flatMap(run => run.events).sort((a, b) => String(a.ts).localeCompare(String(b.ts))) : [];
  return [...prior, ...current ?? loadAuthoritativeEvents(path.resolve(projectRoot, manifest.report_dir, 'events.jsonl'))];
}

export function resolveInitialDesignWriteRecovery(projectRoot: string, manifest: InitialDesignGoalManifest, events: readonly GoalRunEvent[],
  options: { emit?: (event: Record<string, unknown>) => void; forQuestioning?: boolean; authority?: Parameters<typeof unresolvedPhaseWrites>[2] } = {}) {
  const conflicts = unresolvedPhaseWrites(projectRoot, events, options.authority);
  const target = blueprintReviewPath(projectRoot, manifest.feature);
  const review = path.relative(projectRoot, target).replace(/\\/g, '/');
  const violation = conflicts.get(review);
  if (!violation) return { conflicts };
  conflicts.delete(review);
  if (conflicts.size) return { conflicts, review: { file: review, violation } };
  let produced: Record<string, unknown> | undefined;
  try {
    const before = readPhaseRecoveryFile(projectRoot, target).bytes;
    let inspected = inspectBlueprintReview(projectRoot, manifest.feature);
    if (options.emit && ['missing', 'stale'].includes(inspected.status) && !inspected.hasSourceErrors
      && (options.forQuestioning || !inspected.sourceGaps?.length)) {
      const materialized = materializeBlueprintReview(projectRoot, manifest.feature, {}, { requireTrustedSources: true });
      if (materialized.status === 'failed') return { conflicts, review: { file: review, violation, reason: materialized.reason } };
      inspected = inspectBlueprintReview(projectRoot, manifest.feature);
    }
    if (inspected.status !== 'current' || inspected.sourceGaps?.length) return { conflicts, review: { file: review, violation,
      readableForQuestioning: inspected.status === 'current' && !inspected.hasSourceErrors,
      reason: inspected.reason ?? (inspected.sourceGaps?.join('；') || inspected.status) } };
    if (options.emit) {
      const after = readPhaseRecoveryFile(projectRoot, target).bytes;
      if (!after) return { conflicts, review: { file: review, violation, reason: '展示文件在重建后缺失' } };
      const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
      produced = { path: review, pre_sha256: before ? hash(before) : null, post_sha256: hash(after),
        recovered_pre_sha256: violation.before, recovered_observed_at: violation.observedAt };
    }
  } catch (error) {
    return { conflicts, review: { file: review, violation, reason: (error as Error).message } };
  }
  if (produced) options.emit?.({ type: 'phase_write_observed', phase: 'initial-design', producer: 'blueprint-review',
    feature: manifest.feature, produced: [produced] });
  return { conflicts };
}

function initialDesignWriteProblems(projectRoot: string, manifest: InitialDesignGoalManifest): CurrentDispositionProblem[] {
  const { conflicts, review } = resolveInitialDesignWriteRecovery(projectRoot, manifest, readInitialDesignWriteEvents(projectRoot, manifest));
  if (review) conflicts.set(review.file, { ...review.violation, restorable: false });
  return describePhaseWriteConflicts(conflicts).map(problem => review && problem.files?.includes(review.file)
    ? { ...problem, detail: `框架将在可信来源恢复后重建评审展示：${review.file}${review.reason ? `；${review.reason}` : ''}。` } : problem);
}

/** Root completion consumes the same design, CU and formal assembly facts as their own endpoints. */
export function readInitialDesignCompletionDisposition(input: { projectRoot: string; frameworkRoot: string; manifest: InitialDesignGoalManifest;
  observation?: InitialDesignObservation }): CurrentDisposition {
  const observed = input.observation ?? readInitialDesignDelivery(input);
  const writes = initialDesignWriteProblems(input.projectRoot, input.manifest);
  if (observed.request) return observed.kind === 'construction' ? initialRequestDisposition(input.projectRoot, input.frameworkRoot, observed.request, writes)
    : resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: [...writes, { phase: 'component-design', id: 'execution_scope', action: 'repair', affects: 'completion', severity: 'BLOCKER', owner: 'component-design', detail: observed.issues.join('；') }] });
  const problems: CurrentDispositionProblem[] = [...writes, ...(observed.disposition?.problems ?? [])];
  if (!observed.disposition) problems.push(...resolveCurrentDisposition(readCurrentDispositionInput({ endpoint: 'design', projectRoot: input.projectRoot,
    blueprintPath: observed.blueprintPath, blueprint: undefined, blueprintIssues: observed.blueprintIssues ?? [], phase: 'component-design' })).problems);
  const rejection = observed.candidateRejection;
  if (['author', 'decompose', 'scope'].includes(observed.kind) && (rejection || !observed.disposition?.completionBlocking.length)) problems.push({
    phase: 'component-design', id: 'execution_scope', action: 'repair', affects: 'completion', severity: 'BLOCKER', owner: 'component-design',
    detail: observed.issues.join('；') || '原请求的设计/CU工作尚未交回。',
    files: [path.relative(input.projectRoot, rejection ? observed.candidatesPath : observed.blueprintPath).replace(/\\/g, '/')],
    ...(rejection ? { evidence: [rejection.code, 'sha256:' + createHash('sha256').update(rejection.detail).digest('hex')] } : {}) });
  const ready = observed.progression?.readySet;
  for (const unit of ready?.units ?? []) {
    const feature = deriveChangeUnitFeatureId(unit.changeUnit.blueprint_id, unit.changeUnit.change_unit_id);
    const current = unit.completion.currentDisposition;
    if (current) problems.push(...current.problems.map(problem => ({ ...problem, detail: `${feature}：${problem.detail}` })));
    if (unit.completion.state !== 'VALID' && !current?.completionBlocking.length) problems.push({ phase: 'construction', id: 'required_check_conclusion',
      action: 'verify', affects: 'completion', severity: 'BLOCKER', owner: feature, detail: `${feature} completion=${unit.completion.state}：${unit.completion.reasons.join('；')}` });
  }
  if (ready?.allCompleted) {
    try {
      const original = loadCanonicalComponentClosure(input.projectRoot, input.manifest.feature);
      const closure = validateComponentClosure(original.closure, input.projectRoot, input.manifest.feature);
      if (!closure.currentDisposition) throw new Error(closure.issues.map(issue => issue.message).join('；') || '缺当前组装核验结论');
      problems.push(...closure.currentDisposition.problems);
    } catch (error) {
      problems.push({ phase: 'component-closure', id: 'required_check_conclusion', action: 'verify', affects: 'completion', severity: 'BLOCKER', owner: 'component-closure',
        detail: `原请求的正式组装原件尚不可核验：${String(error)}` });
    }
  }
  return resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: problems });
}

/** One original-request projection for status/monitor/assess; none of those consumers schedule work. */
export function projectInitialDesignDelivery(input: { projectRoot: string; frameworkRoot: string; manifest: InitialDesignGoalManifest }): InitialDesignDeliveryProjection {
  const { projectRoot } = input;
  const manifest = currentOriginalDelivery(projectRoot, input.manifest);
  const runDir = path.resolve(projectRoot, manifest.report_dir);
  const events = loadEventsJsonlStrict(path.join(runDir, 'events.jsonl'));
  if (events.corruptLines.length) throw new Error('[initial-design] corrupt original request events');
  const observed = readInitialDesignDelivery({ projectRoot, frameworkRoot: input.frameworkRoot, manifest });
  const end = resolveEffectiveRunEnd(events.events);
  const designEnd = asRecord(end)?.completion_target === 'design';
  const source = designEnd ? readInitialDesignSource(projectRoot, input.frameworkRoot, manifest) : undefined;
  const designOnly = source?.intake?.design_intent?.design_only === true && !source.originGap;
  const designReady = designOnly && (observed.kind === 'decompose' && observed.disposition?.completionEligible
    || observed.kind === 'construction' && observed.request?.frame === 'small'
      && compactPublicationBound(initialDesignRequestOptions(projectRoot, input.frameworkRoot, manifest)));
  const currentDisposition = designReady
    ? resolveCurrentDisposition({ endpoint: 'request', phases: [],
      additionalProblems: [...initialDesignWriteProblems(projectRoot, manifest), ...(!observed.request ? observed.disposition?.problems ?? [] : [])] })
    : observed.request && observed.kind === 'construction' && observed.disposition
      ? resolveCurrentDisposition({ endpoint: 'request', phases: [],
        additionalProblems: [...initialDesignWriteProblems(projectRoot, manifest), ...observed.disposition.problems] })
      : readInitialDesignCompletionDisposition({ ...input, manifest, observation: observed });
  const disposition = end && 'run_disposition' in end && typeof end.run_disposition === 'string' ? end.run_disposition : undefined;
  const waitKind = end && 'run_wait_kind' in end && typeof end.run_wait_kind === 'string' ? end.run_wait_kind : undefined;
  const activity = readOriginalDeliveryActivity(projectRoot, manifest)!;
  const execution = resolveOriginalDeliveryExecution(projectRoot, manifest, activity.runs);
  const pending = execution.request && !acceptedSessionReport(execution.runDir, execution.request) ? execution.request : undefined;
  const active = observed.progression?.activeRun;
  const currentInvoke = [...execution.events].reverse().find(event => event.type === 'agent_invoke_start'
    && !execution.events.some(end => end.type === 'agent_invoke_end' && end.invoke_id === event.invoke_id));
  const currentPhase = pending?.request.context.phase ?? currentInvoke?.phase;
  const lastEnd = [...execution.events].reverse().find(event => event.type === 'agent_invoke_end' && event.invoke_id);
  let lastInvocation: InitialDesignDeliveryProjection['last_invocation'];
  if (lastEnd?.invoke_id) {
    lastInvocation = { invoke_id: lastEnd.invoke_id, ...(lastEnd.phase ? { phase: String(lastEnd.phase) } : {}),
      call_status: String(lastEnd.status ?? 'unknown'), result_usable: null };
    if (String(lastEnd.phase).includes('questioning')) {
      const usable = latestUsableDesignQuestioning(execution.runDir, [String(lastEnd.phase)], projectRoot, execution.events);
      const matches = usable.original?.invokeId === lastEnd.invoke_id;
      lastInvocation.result_usable = matches && !!usable.result;
      if (matches && usable.result && usable.original) {
        const items = asRecords(usable.result.items);
        lastInvocation.questioning = { blockers: items.filter(item => item.disposition === 'blocker').length,
          open_decisions: items.filter(item => item.disposition === 'open_decision').length,
          source: path.relative(projectRoot, usable.original.source).replace(/\\/g, '/') };
      }
    }
  }
  const executing = !!pending || !!currentInvoke || execution.control?.owner?.state === 'active';
  const complete = end?.status === 'COMPLETED' && currentDisposition.completionEligible && (!designEnd || designReady);
  const publication = (end as { publication?: InitialDesignDeliveryProjection['publication'] } | undefined)?.publication;
  const stage = observed.kind === 'scope' || complete ? 'construction' : observed.kind;
  return { kind: 'initial_design_delivery', feature: manifest.feature, run_id: manifest.run_id,
    status: complete ? 'COMPLETED' : end?.status === 'HALTED' || end?.status === 'INTERRUPTED' ? 'HALTED' : 'RUNNING', stage, complete,
    ...(typeof end?.halt_reason === 'string' ? { halt_reason: end.halt_reason } : {}),
    ...(end && 'recovery' in end && end.recovery && typeof end.recovery === 'object' ? { recovery: end.recovery as Record<string, unknown> }
      : end && disposition ? { recovery: { run_disposition: disposition,
        ...(waitKind ? { run_wait_kind: waitKind } : {}),
        ...('halt_guidance' in end ? { halt_guidance: end.halt_guidance } : 'error' in end ? { halt_guidance: end.error } : {}) } } : {}),
    ...(executing ? { current: { feature: execution.manifest.feature, run_id: execution.manifest.run_id,
      ...(currentPhase ? { phase: String(currentPhase) } : {}), ...(pending?.request.context.user_deadline_at ? { deadline: pending.request.context.user_deadline_at } : {}) } } : {}),
    issues: currentDisposition.reasons,
    current_disposition: currentDisposition,
    activity: { calls: activity.calls, active_ms: activity.active_ms },
    ...(lastInvocation ? { last_invocation: lastInvocation } : {}),
    ...(publication ? { publication } : {}),
    next_action: complete ? 'delivery_completed' : pending ? 'execute_signed_request' : publication?.status === 'waiting' ? 'resume_publication' : active ? 'resume_active' : stage,
    event_count: activity.events.length,
  };
}
