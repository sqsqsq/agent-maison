import { resolveChangeUnitExpectedExecution } from '../../scripts/utils/change-unit-completion';
import { type ChangeUnitArtifact } from '../../scripts/utils/change-unit-model';
import { createChangeUnitRef, deriveChangeUnitFeatureId, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { deriveChangeUnitProgressionDecision, inspectActiveChangeUnitRuns,
  type ChangeUnitProgressionDecision, type ChangeUnitRunsInspection } from '../../scripts/utils/change-unit-progress-loop';
import { validateChangeUnitProviderBoundary } from '../../scripts/utils/change-unit-provider-boundary';
import { deriveChangeUnitReadySet, type DeriveChangeUnitReadySetOptions } from '../../scripts/utils/change-unit-ready-set';
import { executionCompletionPhases } from '../../scripts/utils/execution-scope';
import { loadEffectiveExecutionScope } from '../../scripts/utils/goal-run-creation';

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
