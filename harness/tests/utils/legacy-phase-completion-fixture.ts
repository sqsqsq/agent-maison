import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { featureFilePath, resolveFeatureArtifact } from '../../config';
import { resolveProbeFrameworkRoot } from '../../repo-layout';
import { resolveWorkflowSpec, workflowForExistingRun } from '../../workflow-loader';
import { buildSourceInventory, loadReviewClosureAttestation } from '../../scripts/utils/closure-attestation';
import { executionCompletionPhases, executionScopeFingerprint, type ExecutionScope } from '../../scripts/utils/execution-scope';
import { readFeatureFrozenScope } from '../../scripts/utils/feature-execution-scope';
import { resolveCurrentScopeView } from '../../scripts/utils/feature-track';
import { computeRunRequirementSha } from '../../scripts/utils/fidelity-shared';
import { loadFrozenExecutionScope, loadScopeRevisions, loadAuthoritativeRunEvents, resolveEffectiveScopeSource } from '../../scripts/utils/goal-run-creation';
import { loadGoalManifestFromRun } from '../../scripts/utils/goal-manifest';
import { loadPhaseEvidenceManifest, sha256File } from '../../scripts/utils/phase-evidence-manifest';
import {
  collectCleanPassIssues, computeRequirementSsotAggregate, FEATURE_COMPLETION_FILENAME, FEATURE_COMPLETION_SCHEMA_VERSION,
  readPhaseClosureFingerprint, type CleanPassIssue, type CleanPassOptions, type CompletionPhaseRecord,
  type CompletionProjection, type FeatureCompletion,
} from '../../scripts/utils/verify-feature-completion';

// Only builds old record shapes for read-only history and independent-tool fixtures.
interface LegacyCompletionFixtureOptions extends Omit<CleanPassOptions, 'runId'> {
  workflowTrack: string;
  /** D1：feature 载体（无 run）传 null。 */
  runId: string | null;
  /** 原件目录绝对路径：run 载体 = `goal-runs/<run_id>`；feature 载体 = `<feature>/completion/`。 */
  runDirAbs: string;
  phaseRunIds: Record<string, string>;
  /** per-phase attempt 身份（events 回放序数）；缺省 null */
  phaseAttempts?: Record<string, string>;
  parentRunId?: string | null;
  supersedes?: string[];
  now?: () => Date;
}

function fixtureEligibility(
  scope: ExecutionScope | undefined,
  opts: CleanPassOptions,
): { eligible: boolean; issues: CleanPassIssue[] } {
  if (scope && (scope.completion_target !== 'feature' || scope.unresolved.length > 0)) return { eligible: false, issues: [] };
  const issues = collectCleanPassIssues({ ...opts, executionScope: scope });
  if (scope && !issues.length) {
    const frameworkRoot = opts.frameworkRoot ?? resolveProbeFrameworkRoot(opts.projectRoot, path.resolve(__dirname, '../..'));
    let workflow = opts.workflow ?? resolveWorkflowSpec(opts.projectRoot, { frameworkRoot });
    if (!opts.workflow && opts.runId) workflow = workflowForExistingRun(workflow, loadGoalManifestFromRun(opts.projectRoot, opts.runId, { feature: opts.feature }), frameworkRoot, opts.projectRoot);
    const view = resolveCurrentScopeView({ ...opts, frameworkRoot, workflow, previous: scope, currentRunId: opts.runId });
    for (const phase of view.phase_chain) issues.push({ phase, condition: 'execution_scope', kind: 'needs_fix', detail: '当前义务尚无本次修复之后的有效证明' });
  }
  return { eligible: issues.length === 0, issues };
}

export function seedLegacyFeatureCompletion(opts: LegacyCompletionFixtureOptions): {
  originalAbs: string;
  projectionAbs: string;
  completion: FeatureCompletion;
} {
  const runId = opts.runId ?? undefined;
  const carrier = resolveEffectiveScopeSource(opts.projectRoot, opts.feature, runId);
  const scope = carrier?.scope;
  if (!scope && opts.executionScope) throw new Error('[feature-completion] 调用期候选不能替代真实出生范围');
  // 完成链从**同一有效范围**派生：调用方传的是本轮 replay 链（可能因某次修订把阶段移入
  // reused_phases 而少一段），而消费侧 inspectCompletionRecord 按 executionCompletionPhases
  // 对账。两处必须同一事实，否则会生成一份自己就判 INVALID 的完成原件。
  if (scope) opts = { ...opts, executionScope: scope, chain: executionCompletionPhases(scope) };
  const completionGate = fixtureEligibility(scope, {
    ...opts,
    runId,
    currentRequirementSha: opts.currentRequirementSha ?? computeRunRequirementSha(opts.projectRoot, opts.feature, runId),
  });
  const issues = completionGate.issues;
  if (!completionGate.eligible) {
    const brief = issues.slice(0, 6).map((i) => `[${i.phase}] ${i.condition}: ${i.detail}`).join('；');
    throw new Error(`[feature-completion] 非 clean_pass，禁止生成完成凭证：${brief || '范围目标或未决义务尚未闭合'}${issues.length > 6 ? '…' : ''}`);
  }
  const { projectRoot, feature } = opts;

  const phases: CompletionPhaseRecord[] = opts.chain.map((phase) => {
    const manifest = loadPhaseEvidenceManifest(projectRoot, feature, phase);
    return {
      phase,
      run_id: opts.phaseRunIds[phase] ?? opts.runId ?? null,
      attempt: opts.phaseAttempts?.[phase] ?? null,
      gate_fingerprint: manifest?.manifest.environment.gate_fingerprint ?? null,
      receipt_sha256: null,
      evidence_manifest_aggregate: manifest?.manifest.aggregate_sha256 ?? null,
      // D1 H2：feature 载体把阶段闭环指纹写进凭证，verify 侧与 summary 重算对账。
      ...(carrier?.source === 'feature' ? { closure_fingerprint: readPhaseClosureFingerprint(projectRoot, feature, phase, opts.frameworkRoot) } : {}),
    };
  });

  const art = (name: string): string | null => {
    const r = resolveFeatureArtifact(projectRoot, feature, name);
    return r.exists ? sha256File(r.actualPath) : null;
  };
  const attestation = loadReviewClosureAttestation(projectRoot, feature);

  const completion: FeatureCompletion = {
    schema_version: scope ? FEATURE_COMPLETION_SCHEMA_VERSION : '1.1',
    feature,
    generated_at: (opts.now ? opts.now() : new Date()).toISOString(),
    run_id: opts.runId,
    ...(carrier ? { scope_source: carrier.source } : {}),
    workflow_track: opts.workflowTrack,
    ...(scope ? { execution_scope_fingerprint: executionScopeFingerprint(scope),
      // D2.6: how many revisions produced this effective scope — reconciled on verify.
      // D1：feature 载体的修订记在冻结记录的 `revisions[]` 里，数的是同一件事。
      scope_revision_count: runId
        ? loadScopeRevisions(loadAuthoritativeRunEvents(opts.projectRoot, opts.feature, runId), loadFrozenExecutionScope(opts.projectRoot, opts.feature, runId)!, { projectRoot: opts.projectRoot, feature: opts.feature, runId }).length
        : (readFeatureFrozenScope(opts.projectRoot, opts.feature)?.revisions.length ?? 0) } : {}),
    chain: [...opts.chain],
    artifact_hashes: {
      spec_md: art('spec.md'),
      acceptance_yaml: art('acceptance.yaml'),
      contracts_yaml: art('contracts.yaml'),
    },
    requirement_sha256: computeRequirementSsotAggregate(projectRoot, feature, runId, opts.frameworkRoot),
    review_attestation_aggregate: attestation?.inventory.aggregate_sha256 ?? null,
    testing_source_aggregate: buildSourceInventory(projectRoot, { expectProductSources: false }).aggregate_sha256,
    phases,
    parent_run_id: opts.parentRunId ?? null,
    supersedes: opts.supersedes ?? [],
  };

  const originalAbs = path.join(opts.runDirAbs, FEATURE_COMPLETION_FILENAME);
  fs.mkdirSync(path.dirname(originalAbs), { recursive: true });
  const text = JSON.stringify(completion, null, 2) + '\n';
  const tmp = `${originalAbs}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, 'utf-8');
  fs.renameSync(tmp, originalAbs);

  const projection: CompletionProjection = {
    schema_version: completion.schema_version,
    original_path: path.relative(projectRoot, originalAbs).split(path.sep).join('/'),
    original_sha256: crypto.createHash('sha256').update(text, 'utf-8').digest('hex'),
  };
  const projectionAbs = featureFilePath(projectRoot, feature, FEATURE_COMPLETION_FILENAME);
  fs.mkdirSync(path.dirname(projectionAbs), { recursive: true });
  fs.writeFileSync(projectionAbs, JSON.stringify(projection, null, 2) + '\n', 'utf-8');

  return { originalAbs, projectionAbs, completion };
}
