import * as fs from 'fs';
import * as path from 'path';
import { featureFilePath } from '../../config';
import { resolveWorkflowSpec, workflowForExistingRun } from '../../workflow-loader';
import { inferRepoLayout } from '../../repo-layout';
import { featurePhasesFromWorkflow } from '../../scripts/utils/phase-transition-policy';
import { loadFeatureTrackDecl } from '../../scripts/utils/feature-track';
import { resolveBirthExecutionScope } from '../../scripts/utils/feature-execution-scope';
import { resolveFeatureTrack } from '../../scripts/utils/runtime-policy';
import { isInsideProjectRoot } from '../../scripts/utils/project-relative-path';
import { type ChangeUnitArtifact } from '../../scripts/utils/change-unit-model';
import { createChangeUnitRef, deriveChangeUnitFeatureId, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { deriveChangeUnitProgressionDecision, inspectActiveChangeUnitRuns,
  type ChangeUnitProgressionDecision, type ChangeUnitRunsInspection } from '../../scripts/utils/change-unit-progress-loop';
import { validateChangeUnitProviderBoundary } from '../../scripts/utils/change-unit-provider-boundary';
import { deriveChangeUnitReadySet, type DeriveChangeUnitReadySetOptions } from '../../scripts/utils/change-unit-ready-set';
import { executionCompletionPhases } from '../../scripts/utils/execution-scope';
import { loadEffectiveExecutionScope } from '../../scripts/utils/goal-run-creation';

export function resolveChangeUnitExpectedExecution(
  projectRoot: string,
  featureId: string,
  forNewRun = false,
  /** 调用方已知的框架根（框架与工程分开放时必须传）；缺省按工程布局推断。 */
  frameworkRoot?: string,
): { expectedTrack: string; expectedChain: string[] } {
  let workflow = resolveWorkflowSpec(projectRoot, { frameworkRoot });
  let frozenTrack: 'full' | undefined;
  if (forNewRun && workflow.schema_version === '1.2') {
    // 第五轮阻断 2：新 run 的交接期望链必须与**出生入口**同源。原来直接从候选算
    //（`resolveFeatureExecutionScope`），feature 已 S0→S1 时交接给的是 S0、出生用的是 S1。
    const scope = resolveBirthExecutionScope(projectRoot, featureId, workflow, frameworkRoot).scope!;
    if (scope.completion_target !== 'feature') throw new Error('CU 施工交接需要 Feature 完成目标');
    return { expectedTrack: 'full', expectedChain: [...scope.phase_chain] };
  }
  const projectionFile = featureFilePath(projectRoot, featureId, 'feature-completion.json');
  if (fs.existsSync(projectionFile)) {
    const projection = JSON.parse(fs.readFileSync(projectionFile, 'utf8')) as { original_path?: string };
    if (projection.original_path) {
      const original = path.resolve(projectRoot, projection.original_path);
      // D1 §6.5 H4：原件落点**按目录二分**，且必须先于读 `record.run_id`——
      // `goal-runs/` 内 = run 载体（现状）；`<feature>/completion/` 内 = feature 载体（无 run）。
      // 两者都不是才是「原件不在 runner 拥有的落点」。
      const inRunDir = isInsideProjectRoot(featureFilePath(projectRoot, featureId, 'goal-runs'), original);
      const inFeatureCompletionDir = isInsideProjectRoot(featureFilePath(projectRoot, featureId, 'completion'), original);
      if (!inRunDir && !inFeatureCompletionDir) throw new Error('completion 原件不在该 Feature 的 run 目录或 completion 目录');
      const record = JSON.parse(fs.readFileSync(original, 'utf8')) as { run_id?: string | null; scope_source?: string };
      if (record.scope_source === 'feature' || (inFeatureCompletionDir && !record.run_id)) {
        // feature 载体：统一入口在无 run 时读冻结记录；CU 消费**不区分** scope_source。
        const scope = loadEffectiveExecutionScope(projectRoot, featureId);
        if (scope) return { expectedTrack: 'full', expectedChain: executionCompletionPhases(scope) };
      }
      if (record.run_id) {
        const scope = loadEffectiveExecutionScope(projectRoot, featureId, record.run_id);
        if (scope) return { expectedTrack: 'full', expectedChain: executionCompletionPhases(scope) };
        const manifestFile = featureFilePath(projectRoot, featureId, 'goal-runs/' + record.run_id + '/manifest.json');
        const legacy = fs.existsSync(manifestFile) ? JSON.parse(fs.readFileSync(manifestFile, 'utf8')) : {};
        workflow = workflowForExistingRun(workflow, legacy, frameworkRoot ?? inferRepoLayout(projectRoot).frameworkRoot, projectRoot);
        if (Array.isArray(legacy.phase_chain)) frozenTrack = resolveFeatureTrack(undefined, legacy.phase_chain);
      }
    }
  }
  const track = frozenTrack ?? resolveFeatureTrack(loadFeatureTrackDecl(projectRoot, featureId));
  return { expectedTrack: track, expectedChain: featurePhasesFromWorkflow(workflow, track) };
}

// Drives historical fixture steps. The production parent dispatches the common work-unit runtime.
export interface ChangeUnitGoalHandoff {
  featureId: string;
  canonicalPath: string;
  changeUnitRef: ReturnType<typeof createChangeUnitRef>;
  componentBlueprintRef: ChangeUnitArtifact['component_blueprint_ref'];
  expectedTrack: string;
  expectedChain: string[];
  requirement: string;
}

export interface ChangeUnitGoalCallerResult {
  status: 'completed' | 'failed' | 'paused' | 'awaiting_human';
  runId?: string;
  reason?: string;
}

export type ChangeUnitGoalCaller = (handoff: ChangeUnitGoalHandoff) => Promise<ChangeUnitGoalCallerResult>;

export interface ChangeUnitProgressLoopOptions {
  ready?: DeriveChangeUnitReadySetOptions;
  inspectActiveRuns?: (projectRoot: string, units: ChangeUnitArtifact[]) => ChangeUnitRunsInspection;
  caller: ChangeUnitGoalCaller;
  buildHandoff?: (projectRoot: string, unit: ChangeUnitArtifact) => ChangeUnitGoalHandoff;
}

function buildChangeUnitGoalHandoff(projectRoot: string, unit: ChangeUnitArtifact, existing?: { runId: string; frameworkRoot?: string }): ChangeUnitGoalHandoff {
  const request = buildChangeUnitGoalRequest(projectRoot, unit);
  const scope = existing ? loadEffectiveExecutionScope(projectRoot, request.featureId, existing.runId, existing.frameworkRoot) : undefined;
  const expected = scope ? { expectedTrack: 'full', expectedChain: executionCompletionPhases(scope) }
    : resolveChangeUnitExpectedExecution(projectRoot, request.featureId, !existing, existing?.frameworkRoot);
  return { ...request, ...expected };
}

/** The exact formal handoff input is also used before a construction scope is available. */
function buildChangeUnitGoalRequest(projectRoot: string, unit: ChangeUnitArtifact): Omit<ChangeUnitGoalHandoff, 'expectedTrack' | 'expectedChain'> {
  const loaded = loadCanonicalChangeUnit(projectRoot, unit.blueprint_id, unit.change_unit_id);
  const featureId = deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id);
  const ref = createChangeUnitRef(loaded);
  return {
    featureId,
    canonicalPath: loaded.canonicalPath,
    changeUnitRef: ref,
    componentBlueprintRef: unit.component_blueprint_ref,
    requirement: [
      `Implement exactly canonical Change Unit ${loaded.canonicalPath}.`,
      `change_unit_ref=${JSON.stringify(ref)}`,
      `component_blueprint_ref=${JSON.stringify(unit.component_blueprint_ref)}`,
      'Read intent and obligations from the formal artifacts; do not copy, redefine, or infer missing blueprint/CU content.',
    ].join('\n'),
  };
}

/** One mechanical step; the original-request kernel keeps monitoring and selects the next unit. */
export async function runLegacyProgressionFixture(
  projectRoot: string,
  blueprintId: string,
  options: ChangeUnitProgressLoopOptions,
): Promise<ChangeUnitProgressionDecision> {
  const providerBoundary = validateChangeUnitProviderBoundary();
  if (!providerBoundary.ok) {
    const readySet = deriveChangeUnitReadySet(projectRoot, blueprintId, options.ready);
    return { action: 'blocked', reasons: providerBoundary.blockers, readySet };
  }
  const readySet = deriveChangeUnitReadySet(projectRoot, blueprintId, options.ready);
  const units = readySet.units.map(item => item.changeUnit);
  const inspection = (options.inspectActiveRuns ?? inspectActiveChangeUnitRuns)(projectRoot, units);
  const decision = deriveChangeUnitProgressionDecision(readySet, inspection);
  if (decision.action !== 'select_one' || !decision.selected) return decision;
  const result = await options.caller((options.buildHandoff ?? buildChangeUnitGoalHandoff)(projectRoot, decision.selected));
  if (result.status !== 'completed') {
    return {
      action: result.status === 'paused' || result.status === 'awaiting_human' ? 'resume_active' : 'blocked',
      activeRun: result.runId ? { featureId: deriveChangeUnitFeatureId(decision.selected.blueprint_id, decision.selected.change_unit_id), runId: result.runId } : undefined,
      reasons: [result.reason ?? `Goal Mode returned ${result.status}; no second CU was started.`],
      readySet: deriveChangeUnitReadySet(projectRoot, blueprintId, options.ready),
    };
  }
  const refreshed = deriveChangeUnitReadySet(projectRoot, blueprintId, options.ready);
  const selectedAfterCall = refreshed.units.find(item => (
    item.changeUnit.change_unit_id === decision.selected!.change_unit_id
  ));
  if (selectedAfterCall?.completion.state !== 'VALID') {
    return {
      action: 'blocked',
      reasons: [
        `change_unit_no_progress_after_completed:${decision.selected.change_unit_id}:completion=${selectedAfterCall?.completion.state ?? 'MISSING'}`,
      ],
      readySet: refreshed,
    };
  }
  return deriveChangeUnitProgressionDecision(refreshed,
    (options.inspectActiveRuns ?? inspectActiveChangeUnitRuns)(projectRoot, refreshed.units.map(item => item.changeUnit)));
}
