import { beginUnitCase } from '../utils/unit-cases';
import '../utils/transpile-only-env';
import { questioningRecoveryCases } from '../utils/questioning-recovery-cases';
import { questioningRealReplayCases } from '../utils/questioning-real-replay-cases';
import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureArtifactPath, loadFrameworkConfig, resolveFeatureArtifact } from '../../config';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest, isInitialDesignManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun, loadEffectiveExecutionScope } from '../../scripts/utils/goal-run-creation';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { acceptSessionExecution, capturePhaseBinding, executionRequestForInvoke, issueSessionExecution, readSessionExecution, writePhaseExecutionRequestMaterial, type SessionExecutionReport } from '../../scripts/utils/session-execution-handoff';
import { capturePhaseInvocationSnapshot, completedInvocationWritePaths, hasSignedPhaseInputDrift, resolvePhaseWriteBoundary, unchangedPhaseFileSha256, unresolvedPhaseWrites, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { GoalPhaseRuntime, __testing_setInvokeCapabilityGate, __testing_setRunHarnessPhase } from '../../scripts/goal-phase-runtime';
import { DetachedGoalPhaseExecutor, type WorkUnitInput } from '../../scripts/utils/goal-phase-executor';
import { invokeAgentHeadless } from '../../scripts/utils/agent-invoke';
import { loadCanonicalBlueprint, resolveComponentBlueprintRef } from '../../scripts/utils/component-blueprint-path';
import { validateComponentBlueprint } from '../../scripts/utils/component-blueprint-validator';
import { asChangeUnitArtifact, deriveChangeUnitFeatureId, enumerateCanonicalChangeUnits, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { blueprintIdentityPointers, currentBlueprintIdentity } from '../../scripts/utils/change-unit-blueprint-identity';
import { acceptChangeUnitDecomposition } from '../../scripts/utils/change-unit-design-preparation';
import { ChangeUnitCandidateRejected, type ChangeUnitCandidateInput } from '../../scripts/utils/change-unit-provider-boundary';
import { designRepairTarget, designRepairSignature, outOfScopePaths, runUnattendedDesignRepair, type DesignRepairBriefLike, type UnattendedDesignRepairInput } from '../../scripts/utils/design-repair-unattended';
import { blueprintSourceRefFiles, deriveBlueprintSkillInput, materializeBlueprintSkillInputs } from '../../scripts/utils/blueprint-skill-projection';
import { initialDesignCandidateRejection, initialDesignRequestOptions, prepareInitialDesignDraft, publishInitialDesignQuestioning, readInitialDesignCompletionDisposition, readInitialDesignDelivery, readInitialDesignQuestioning } from '../../scripts/utils/initial-design-delivery';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { ledgerQuestioningFixture, seedLedgerQuestioningInput } from '../utils/initial-questioning-fixture';
import { readDesignQuestioningOriginal, recordDesignRepairInvocation, reusableDesignQuestioning } from '../../scripts/utils/design-repair-unattended';
import { fixture, planContracts } from './blueprint-skill-projection.unit.test';
import { recordIndependentReview, reviewFindingBody } from './standalone-coding-review.unit.test';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { readChildDesignRepairResults, readOriginalDeliveryActivity } from '../../scripts/utils/delivery-origin';
import { headlessLedgerPath } from '../../scripts/utils/headless-assumptions';
import { readIndependentReviewFindings, REPAIR_DECLINE_GATE_PREFIX } from '../../scripts/utils/repair-candidates';
import { resolveBlueprintTarget } from '../../scripts/utils/blueprint-addressing';
import { readBoundInput } from '../../scripts/utils/capability-resolution';
import { DISPOSITIONS } from '../../scripts/utils/component-blueprint-model';
import { mandatoryQuestioningScopes, questioningRepairTargets, readSignedQuestioningScopes, renderQuestioningResultInstructions, validateBlueprintQuestioning, questioningOriginalRef, readPublishedBlueprintQuestioning } from '../../scripts/utils/blueprint-questioning';
import { currentScopeItems } from '../../scripts/utils/blueprint-requirement-traceability';
import { blueprintAcceptanceAddress } from '../../scripts/utils/blueprint-addressing';
import { checkCanonicalComponentBlueprint, publishDirectDesignQuestioning } from '../../scripts/check-component-blueprint';
import { changeUnitQuestioningPlanHandoff } from '../../scripts/utils/design-questioning-construction';
import { validateChangeUnit } from '../../scripts/utils/change-unit-validator';
import { validateChangeUnitDesign } from '../../scripts/utils/change-unit-design-gate';
import { diagnoseBlueprintSkillAuthority, diagnoseDesignAuthority } from '../../scripts/utils/blueprint-skill-projection';
import { resolveCurrentDisposition } from '../../scripts/utils/check-disposition';
import { readCurrentDispositionInput } from '../../scripts/utils/verify-feature-completion';
import { designWorkSnapshot, writeBackAdmission } from '../../scripts/utils/design-repair-unattended';
import { inspectGeneratedBlueprintGraphs } from '../../scripts/utils/blueprint-graph-generator';
import { currentBlueprintSliceId, validateBlueprintAdmission } from '../../scripts/utils/blueprint-admission';
import type { UnitCaseResult } from '../run-unit';
type Document = Record<string, any>;
const requirement = '在已准入账目蓝图的原目标内补齐CU设计引用，再继续账目刷新与恢复的完整交付；不得降低验收或修改框架。';
const read = (file: string): Document => YAML.parse(fs.readFileSync(file, 'utf8'));
const write = (file: string, value: unknown): void => fs.writeFileSync(file, YAML.stringify(value));

function signedMachineAuthorityReview(): void {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const profileDir = path.join(frameworkRoot, 'profiles/hmos-app');
  try {
    const feature = f.feature, runId = 'machine-authority-review';
    const input = { projectRoot: f.root, frameworkRoot, feature, runId };
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, requirement }, { projectRoot: f.root });
    const runDir = path.resolve(f.root, manifest.report_dir);
    createGoalRun({ projectRoot: f.root, frameworkRoot, manifest, chain: ['review'], resolveHead: () => 'f'.repeat(40) });
    const append = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({
      ts: new Date().toISOString(), ...event,
    }) + '\n');
    append({ type: 'run_start', dry_run: false, chain: ['review'] });
    materializeBlueprintSkillInputs(f.root, feature, frameworkRoot, undefined, 'spec');
    const review = resolveFeatureArtifact(f.root, feature, 'review-report.md').actualPath;
    const source = path.relative(f.root, resolveFeatureArtifact(f.root, feature, 'acceptance.yaml').actualPath).replace(/\\/g, '/');
    const authority = path.relative(f.root, f.blueprintFile).replace(/\\/g, '/');
    const body = reviewFindingBody({ id: 'CR-001', files: source, fix: `核查本地定义能否承接当前验收，依据 \`${source}:1\`。` });
    fs.mkdirSync(path.dirname(review), { recursive: true });
    fs.writeFileSync(review, body);
    recordIndependentReview({ ...f, manifest, profileDir }, 'local-finding');
    const find = () => readIndependentReviewFindings(input).findings[0];
    const initial = find();
    assert.equal(initial.owner, 'spec');
    const problem = { ...initial, id: 'open_finding:CR-001', phase: 'review', action: 'repair' as const, affects: 'completion' as const, severity: 'BLOCKER' as const };
    const conclusion = (action: 'repair' | 'verify', detail = initial.detail) => resolveCurrentDisposition({
      endpoint: 'request', phases: [], additionalProblems: [{ ...problem, action, detail }],
    });
    const control = ensureRunControl(runDir, runId);
    const owner = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: 'machine-review-author', pid: process.pid });
    assert(owner.ok);
    const base = executionRequestForInvoke(runDir, 'local-finding')!.request.context;
    const context = { ...base, phase: 'work-unit-author', attemptId: 'author-refusal', owner: { ...owner.token, kind: 'process' as const },
      workInput: { material: { purpose: 'work-unit-author', segments: [] },
        evaluation: { acceptanceKey: 'ledger', inputs: {}, disposition: conclusion('repair'), completed: true } } };
    const boundary = resolvePhaseWriteBoundary({ ...input, phaseOrder: ['spec', 'review'], track: 'full', profileDir,
      productLayerDirs: ['src'], executionRole: 'author' });
    const now = Date.now();
    const start = new Date(now).toISOString();
    const issued = writePhaseExecutionRequestMaterial({ context, invokeId: context.attemptId, gateTimeoutMs: 0, cleanupReserveMs: 0,
      preSnapshot: capturePhaseInvocationSnapshot(boundary), writeBoundary: boundary, issuedAt: start });
    append({ type: 'agent_invoke_start', ts: start, phase: context.phase, invoke_id: context.attemptId, handoff_request: issued.reference,
      owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
    const ledger = headlessLedgerPath(f.root, feature, 'spec');
    fs.mkdirSync(path.dirname(ledger), { recursive: true });
    fs.writeFileSync(ledger, JSON.stringify({ decision_id: 'refusal', run_id: runId, phase: 'spec', gate_id: REPAIR_DECLINE_GATE_PREFIX + initial.item_fingerprint,
      class: 'repair_candidate', decision: `declined: 核对 \`${source}:1\` 后发现本地定义不能替代权威输入，建议核对原设计字段。`,
      must_review: true, source: 'agent', ts: new Date(now + 1).toISOString() }) + '\n');
    append({ type: 'agent_invoke_end', ts: new Date(now + 2).toISOString(), phase: context.phase, invoke_id: context.attemptId,
      exit_code: 0, status: 'passed', completion_observed: true });
    releaseRunOwner(runDir, owner.token);
    const pending = find();
    assert.equal(pending.owner, 'review');
    assert(pending.verificationRequired);

    const design = read(f.blueprintFile);
    const targetRef = read(f.cuFile).design_refs[0].target;
    const target = resolveBlueprintTarget(design, targetRef);
    const { acceptance, contracts } = target;
    target.acceptance = '验收误写成文字';
    target.contracts = '施工契约误写成文字';
    write(f.blueprintFile, design);
    f.bind();
    const line = fs.readFileSync(f.blueprintFile, 'utf8').split('\n').findIndex(text => text.includes('验收误写成文字')) + 1;
    assert(line > 1);
    const recheck = (invoke: string, citedLine: number | number[], repairOwner?: string) => {
      const citations = [citedLine].flat().map(at => `\`${authority}:${at}\``).join('、');
      fs.writeFileSync(review, body + '\n```issue-verification\n' + YAML.stringify([{
        issue: problem.id, verdict: 'confirmed', ...(repairOwner ? { repair_owner: repairOwner } : {}),
        evidence: `item_fingerprint: ${initial.item_fingerprint}；核对 ${citations} 与 \`${source}:1\`，原差额仍存在。`,
      }]) + '```\n');
      recordIndependentReview({ ...f, manifest, profileDir }, invoke, { material: { purpose: 'review', segments: [] },
        evaluation: { acceptanceKey: 'ledger', inputs: {}, disposition: conclusion('verify', pending.detail), completed: true } }, [authority]);
    };
    recheck('unusable-design-citation', line + 10_000, 'external');
    assert.equal(find().owner, 'review', 'an owner label cannot replace a readable signed citation');
    recheck('unrelated-line', 1);
    assert.equal(find().owner, 'spec', 'same authority file alone does not select the authority field');
    recheck('same-machine-field', line);
    const found = find();
    assert.equal(found.owner, 'external');
    assert.equal(found.design?.class, 'B1');
    assert.equal(found.design?.refusal?.fingerprint, initial.item_fingerprint);
    assert(found.design?.codes.includes('authority_content_not_machine_structure'), JSON.stringify(found));
    assert.deepEqual(found.design?.locations?.map(location => location.field), ['acceptance']);
    const diagnostics = diagnoseDesignAuthority(f.root, frameworkRoot, feature, 'review', runId).findings;
    const signed = diagnostics.find(item => item.refusal?.fingerprint === initial.item_fingerprint);
    const other = diagnostics.find(item => !item.refusal && item.codes.includes('authority_content_not_machine_structure')
      && item.locations?.length === 1 && item.locations[0].field === 'contracts');
    assert(signed && other, JSON.stringify(diagnostics));
    assert.deepEqual(signed.locations?.map(location => location.field), ['acceptance']);
    const fixed = structuredClone(design);
    Object.assign(resolveBlueprintTarget(fixed, targetRef), { acceptance, contracts });
    assert.deepEqual(outOfScopePaths(design, fixed, design.blueprint_id, [signed]).map(field => field.split('.').at(-1)), ['contracts']);
    assert.deepEqual(outOfScopePaths(design, fixed, design.blueprint_id, [other]).map(field => field.split('.').at(-1)), ['acceptance']);
    assert(resolveCurrentDisposition(readCurrentDispositionInput({ ...input, chain: ['review'] })).completionBlocking
      .some(item => item.item_fingerprint === initial.item_fingerprint && item.owner === 'external' && item.action === 'repair'));
    recheck('contradicts-machine-field', line, 'spec');
    assert.equal(find().owner, 'review');
    assert(find().verificationRequired && find().detail.includes('核对该字段'));

    const refs = read(f.cuFile).design_refs;
    const flowRef = refs.find((ref: Document) => ref.target.kind === 'flow').target;
    const repositoryRef = refs.find((ref: Document) => ref.target.id === 'ledger-repository').target;
    const nodeResult = '节点定义的验收结果';
    const flowResult = '流程定义的不同验收结果';
    const nodeAcceptance = resolveBlueprintTarget(fixed, targetRef).acceptance as Document;
    const flowAcceptance = structuredClone(nodeAcceptance);
    nodeAcceptance.criteria[0].expected_result = nodeResult;
    flowAcceptance.criteria[0].expected_result = flowResult;
    resolveBlueprintTarget(fixed, flowRef).acceptance = flowAcceptance;
    const repository = resolveBlueprintTarget(fixed, repositoryRef);
    repository.provenance = { ...repository.provenance as Document, evidence_strength: 'authoritative' };
    repository.acceptance = { criteria: [{ ...nodeAcceptance.criteria[0], id: 'AC-92', expected_result: '独立仓储结果' }] };
    write(f.blueprintFile, fixed);
    f.bind();
    const conflicts = fs.readFileSync(f.blueprintFile, 'utf8').split('\n');
    const citationLines = [nodeResult, flowResult].map(expected => conflicts.findIndex(text => text.includes(expected)) + 1);
    assert(citationLines.every(at => at > 1));
    recheck('one-side-of-content-conflict', citationLines[0]);
    assert.equal(find().owner, 'spec');
    recheck('both-sides-of-content-conflict', citationLines);
    assert.deepEqual(find().design?.codes, ['authority_content_conflict']);
    assert.deepEqual(find().design?.locations?.map(location => location.target.id), [targetRef.id, flowRef.id]);
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function signedChildDesignHandoff(mode: 'published' | 'declined' | 'configuration evidence'): Promise<void> {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const rootFeature = 'ledger-app-blueprint';
  const source = path.relative(f.root, resolveFeatureArtifact(f.root, f.feature, 'acceptance.yaml').actualPath).replace(/\\/g, '/');
  const target = path.relative(f.root, f.blueprintFile).replace(/\\/g, '/');
  const canonicalCu = path.relative(f.root, f.cuFile).replace(/\\/g, '/');
  const configEvidence = mode === 'configuration evidence';
  const revisedResult = configEvidence ? 'consumer refreshed' : 'consumer refreshed and the persisted amount is shown after reopening';
  const configFile = path.join(f.root, 'framework.config.json');
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  try {
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
    const architecture = loadFrameworkConfig(f.root).architecture;
    fs.writeFileSync(configFile, JSON.stringify({ schema_version: '1.1', project_name: 'SignedDesignHandoff',
      project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', paths: { features_dir: 'doc/features' },
      materialized_adapters: ['generic'], architecture }));
    fs.writeFileSync(path.join(f.root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', agent_adapter: 'generic' }));
    fs.copyFileSync(path.join(frameworkRoot, 'templates/AGENTS.md.template'), path.join(f.root, 'AGENTS.md'));
    clearFrameworkConfigCache();
    fs.symlinkSync(frameworkRoot, path.join(f.root, 'framework'), process.platform === 'win32' ? 'junction' : 'dir');
    for (const unit of enumerateCanonicalChangeUnits(f.root, rootFeature)) {
      if (unit.canonicalPath !== f.cuFile) fs.unlinkSync(unit.canonicalPath);
    }
    materializeBlueprintSkillInputs(f.root, f.feature, frameworkRoot, undefined, 'spec');
    if (configEvidence) {
      const file = path.resolve(f.root, source);
      const acceptance = read(file);
      acceptance.source = 'Locally authored acceptance aligned with ledger design';
      write(file, acceptance);
    }
    const before = fs.readFileSync(f.blueprintFile);
    const originalConfig = fs.readFileSync(configFile);
    const originalAcceptance = fs.readFileSync(path.resolve(f.root, source));
    const manifest = buildInitialDesignGoalManifest({ feature: rootFeature, run_id: 'design-origin', adapter: 'generic', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: ['review'] },
      budget: { max_total_turns: 12, wall_clock_minutes: 10 }, unattended: { write_mode: 'full-access', approval_mode: 'never' },
    }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: f.feature, completionTarget: 'request',
      requestedResults: [requirement], requestedPhases: ['review'], requirement });
    const child = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot, feature: f.feature, runId: 'origin-cu',
      adapter: 'generic', requirement, deliveryOrigin: { feature: rootFeature, run_id: manifest.run_id } }).manifest;
    assert(!isInitialDesignManifest(child));
    fs.appendFileSync(path.resolve(f.root, child.report_dir, 'events.jsonl'), JSON.stringify({
      type: 'run_start', ts: new Date().toISOString(), dry_run: false, chain: child.phase_chain,
    }) + '\n');
    const reviewFile = resolveFeatureArtifact(f.root, f.feature, 'review-report.md').actualPath;
    const row = (fix: string) => reviewFindingBody({ id: 'CR-001', files: source, fix });
    const sameNumber = row(`与跨根提案无关的另一当前观察：\`${source}:1\`。`);
    const original = row(`原发现：该运行分支需要补可观测账目确认，参见 \`${source}:1\`。`);
    fs.mkdirSync(path.dirname(reviewFile), { recursive: true });
    const profileDir = path.join(frameworkRoot, 'profiles/hmos-app');
    fs.writeFileSync(reviewFile, sameNumber);
    recordIndependentReview({ root: f.root, manifest: child, profileDir }, 'local-same-number');
    fs.writeFileSync(reviewFile, original);
    recordIndependentReview({ root: f.root, manifest: child, profileDir }, 'original-proposal');
    let consumerRunId = child.run_id;
    const inspect = () => readIndependentReviewFindings({ projectRoot: f.root, frameworkRoot, feature: f.feature, runId: consumerRunId });
    const initial = inspect().findings;
    assert.equal(initial.length, 2, JSON.stringify(initial));
    const proposed = initial.find(item => item.detail.includes('可观测账目确认'))!;
    const another = initial.find(item => item !== proposed)!;
    const gate = REPAIR_DECLINE_GATE_PREFIX + proposed.item_fingerprint;
    const basis = `实际发起路径 \`${source}:1\` 已保留；${configEvidence
      ? '建议由设计方将已批准的内层约束落实到开发视图中的账目持久化职责。' : '建议由设计方补齐账目确认口径。'}`;
    const designReason = 'declined: 使用 `requirements/ledger.md:1` 已批准的账目入口，子单元据此核对现有触发。';
    const draft = path.resolve(f.root, manifest.report_dir, 'design-repair/component-blueprint.yaml');
    const seen: string[] = [];
    let parentReturned = false;
    let consumerReviewedPublication = false;
    let returnedReview: WorkUnitInput | undefined;
    const dispatch = (feature: string, runId: string) => withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({
      args: ['--feature', feature, '--resume', runId, '--project-root', f.root, '--framework-root', frameworkRoot, '--foreground-ok'],
      authorization: { mode: 'goal_mode', autonomyAuthorized: true },
      executor: { async execute(context) {
        const ok = { status: 'passed' as const, phase: context.phase, exitCode: 0, completion_observed: true, stdout: '', stderr: '', command: 'controlled signed handoff' };
        const work = context.workInput?.evaluation?.disposition.completionBlocking ?? [];
        seen.push(`${context.feature}/${context.phase}`);
        if (context.phase === 'work-unit-author') {
          if (!parentReturned) {
            const issue = work.find(item => item.item_fingerprint === proposed.item_fingerprint);
            assert(issue?.owner && issue.owner !== 'external', JSON.stringify(work));
            const ledger = headlessLedgerPath(f.root, child.feature, issue.owner);
            fs.mkdirSync(path.dirname(ledger), { recursive: true });
            fs.appendFileSync(ledger, JSON.stringify({ decision_id: 'cu-declines', run_id: child.run_id, phase: issue.owner, gate_id: gate,
              class: 'repair_candidate', decision: 'declined: ' + basis, must_review: true, source: 'agent', ts: new Date().toISOString() }) + '\n');
            await new Promise(resolve => setTimeout(resolve, 3));
            return ok;
          }
          if (mode === 'declined') {
            assert.equal(context.runId, child.run_id);
            assert.deepEqual(context.workInput?.material.designDeclines, [gate]);
            assert(context.instruction?.includes(designReason));
            assert(!context.instruction?.includes(REPAIR_DECLINE_GATE_PREFIX + another.item_fingerprint)
              || work.some(item => item.item_fingerprint === another.item_fingerprint && item.owner === another.owner));
          }
          if (configEvidence && context.runId !== child.run_id) return ok;
          return { ...ok, status: 'waiting', completion_observed: false, details: 'fixture observed original consumer continuation' };
        }
        if (context.phase === 'review') {
          if (!parentReturned) {
            assert(context.instruction?.includes('repair_owner: external') && context.instruction.includes(basis), context.instruction);
            assert.deepEqual(work.filter(item => item.item_fingerprint).map(item => item.item_fingerprint), [proposed.item_fingerprint]);
          } else if (mode === 'declined') return { ...ok, status: 'waiting', completion_observed: false, details: 'original work keeps the decision' };
          else {
            consumerRunId = context.runId;
            const scope = loadEffectiveExecutionScope(f.root, child.feature, context.runId, frameworkRoot);
            const acceptance = scope?.obligations.find(row => row.kind === 'acceptance-context')?.basis.find(binding => binding.input_id === 'acceptance');
            assert(acceptance);
            const consumed = readBoundInput({ projectRoot: f.root, frameworkRoot, feature: child.feature, phase: 'review', track: 'full' }, acceptance);
            assert.equal((consumed as Document).criteria?.find((item: Document) => item.id === 'AC-1')?.expected_result, revisedResult);
          }
          if (configEvidence && parentReturned) {
            assert(context.instruction?.includes('原独立裁决') && context.instruction.includes('view:development.target_state'));
            assert.equal(work.find(item => item.item_fingerprint === proposed.item_fingerprint)?.action, 'verify');
            returnedReview = context.workInput;
          }
          const authorityRefs = configEvidence && !parentReturned ? '\`framework.config.json:1\`' :
            `\`${target}:1\`、\`${canonicalCu}:1\``;
          const answer = { issue: 'open_finding:CR-001', verdict: parentReturned && !configEvidence ? 'refuted' : 'confirmed',
            ...(!parentReturned ? { repair_owner: 'external' } : configEvidence ? { repair_owner: 'spec' } : {}),
            evidence: `item_fingerprint: ${proposed.item_fingerprint}；${parentReturned
              ? configEvidence ? '新蓝图已明确持久化职责，原规范仍需补相应本地核对入口，由 spec 完成'
                : '按已发布的新口径复核当前行为'
              : configEvidence ? '配置固定内层职责，原设计方需裁定 view:development.target_state 的账目持久化归属'
                : '本地作者无权修改账目确认的 AC-1 设计承诺和对应 CU 的刷新范围，请原设计方裁定'}，查 ${authorityRefs} 与 \`${source}:1\`。` };
          fs.writeFileSync(reviewFile, original + '\n```issue-verification\n' + YAML.stringify([answer]) + '```\n');
          consumerReviewedPublication = parentReturned;
          return ok;
        }
        assert.equal(context.feature, manifest.feature, context.instruction);
        assert.equal(context.runId, manifest.run_id);
        assert(context.instruction?.includes(gate) && context.instruction.includes(basis), context.instruction);
        assert(!context.instruction?.includes(REPAIR_DECLINE_GATE_PREFIX + another.item_fingerprint));
        const blueprint = read(draft);
        if (context.phase === 'design-repair-author') {
          if (mode === 'declined') blueprint.decisions_and_gaps.decisions.push({ decision_id: gate, rationale: designReason });
          else if (configEvidence) {
            const development = blueprint.design_views.find((view: Document) => view.view_id === 'development');
            development.target_state = 'The host ledger seam owns entry persistence inside the data layer and exposes the stable projection to its caller.';
          }
          else {
            const draftCu = path.join(path.dirname(draft), 'change-unit.yaml');
            const unit = read(draftCu);
            const node = resolveBlueprintTarget(blueprint, unit.design_refs[0].target) as Document;
            node.acceptance.criteria.find((criterion: Document) => criterion.id === 'AC-1').expected_result = revisedResult;
            unit.purpose += ' Confirm ledger refresh and its persisted amount through the original observable operation.';
            write(draftCu, unit);
          }
          write(draft, blueprint);
          return ok;
        }
        assert.equal(context.phase, 'design-repair-questioning');
        const items = ledgerQuestioningFixture().items;
        if (mode === 'declined') {
          const index = items.findIndex((item: Document) => item.scope_ref === 'view:logical');
          const { question_id: _derivedId, ...logical } = items[index];
          items[index] = { ...logical, question: 'Is the existing ledger entry already authorized?', verification_refs: [gate],
            disposition: 'answered_with_evidence', answer: 'The original ledger boundary stays applicable.', evidence_refs: ['requirements/ledger.md#L1'] };
        }
        parentReturned = true;
        return { ...ok, readonly_enforced: true, details: JSON.stringify({ items }) };
      } },
    }).run());
    __testing_setInvokeCapabilityGate(() => null);
    __testing_setRunHarnessPhase(async (_root, _framework, phase) => {
      assert(consumerReviewedPublication && phase === 'review');
      return { exitCode: 0, timedOut: false, waitingDetail: 'fixture stops after the signed consumer has read the current binding and closed the exact finding' };
    });
    await dispatch(rootFeature, manifest.run_id);
    const results = readChildDesignRepairResults(f.root, child).map(item => item.result as Document);
    assert.equal(results.length, 1, JSON.stringify({ seen, results, parent: fs.readFileSync(born.eventsPath, 'utf8').split('\n').slice(-8).map(line => line.slice(0, 650)) }));
    assert.equal(results[0].stage, mode === 'declined' ? 'failed' : 'published');
    assert.equal(seen.filter(item => item.endsWith('/design-repair-author')).length, 1, JSON.stringify(seen));
    assert.equal(seen.filter(item => item.endsWith('/design-repair-questioning')).length, 1, JSON.stringify(seen));
    const events = (which: typeof child | typeof manifest) => fs.readFileSync(path.resolve(f.root, which.report_dir, 'events.jsonl'), 'utf8')
      .trim().split('\n').map(line => JSON.parse(line) as Document);
    const activity = readOriginalDeliveryActivity(f.root, child)!;
    const childRuns = activity.runs.filter(run => run.manifest.feature === child.feature);
    const childCalls = childRuns.flatMap(run => run.events.filter(item => item.type === 'agent_invoke_start'));
    const parentCalls = events(manifest).filter(item => item.type === 'agent_invoke_start');
    assert.equal(activity.calls, childCalls.length + parentCalls.length);
    assert(childCalls.every(item => !item.phase?.startsWith('design-repair-')));
    if (mode === 'declined') {
      assert.deepEqual(fs.readFileSync(f.blueprintFile), before);
      assert.deepEqual(results[0].declined_candidates, [gate]);
      assert.equal(childCalls.filter(item => item.phase === 'work-unit-author').length, 2, JSON.stringify(seen));
    } else {
      assert(!fs.readFileSync(f.blueprintFile).equals(before));
      assert(childCalls.some(item => item.phase === 'review' && item.invoke_id !== 'local-same-number' && item.invoke_id !== 'original-proposal')
        && (configEvidence || events(child).some(item => item.type === 'scope_revised')));
      const state = inspect();
      if (configEvidence) {
        assert.deepEqual(fs.readFileSync(configFile), originalConfig);
        assert.deepEqual(fs.readFileSync(path.resolve(f.root, source)), originalAcceptance);
        assert.equal(results[0].outcome, 'recovered');
        assert(!state.closed.has(proposed.item_fingerprint));
        assert(state.findings.some(item => item.item_fingerprint === proposed.item_fingerprint && item.owner === 'spec' && !item.verificationRequired),
          JSON.stringify({ seen, runId: consumerRunId, findings: state.findings, parent: events(manifest).at(-1)?.error }));

        // A later signed finding can still return to design when it verifies a new fact against this publication.
        assert(returnedReview);
        const consumer = childRuns.find(run => run.manifest.run_id === consumerRunId)?.manifest;
        assert(consumer && !isInitialDesignManifest(consumer));
        const observation = 'review-device-observation.md';
        fs.writeFileSync(path.join(f.root, observation), 'A second caller cannot locate the updated ledger persistence boundary.\n');
        fs.writeFileSync(reviewFile, original + '\n```issue-verification\n' + YAML.stringify([{
          issue: proposed.id, verdict: 'confirmed', repair_owner: 'external',
          evidence: `item_fingerprint: ${proposed.item_fingerprint}；新增证据 \`${observation}:1\` 表明第二调用方的归属仍需原设计方裁定；对比 \`${target}:1\`、\`framework.config.json:1\` 和 \`${source}:1\`。`,
        }]) + '```\n');
        recordIndependentReview({ root: f.root, manifest: consumer, profileDir }, 'signed-after-new-observation',
          returnedReview, [target, canonicalCu, observation, 'framework.config.json']);
        assert(inspect().findings.some(item => item.item_fingerprint === proposed.item_fingerprint && item.owner === 'external'
          && item.design?.basis.includes('第二调用方')));
      } else assert(state.closed.has(proposed.item_fingerprint), JSON.stringify({ seen, findings: state.findings,
        parent: events(manifest).at(-1)?.error, child: events(child).at(-1)?.error,
      }));
      assert(!state.closed.has(another.item_fingerprint));
    }
  } finally {
    __testing_setInvokeCapabilityGate(null);
    __testing_setRunHarnessPhase(null);
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
    else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function boundBlueprintWriteRecovery(mode: 'process' | 'session' | 'net-change' | 'uncovered' | 'binding-drift' | 'post-handback-drift'): Promise<void> {
  const host = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const sample = path.join(__dirname, '../fixtures/host-recovery-history/20261201-open-card-recovery');
  const originalTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  try {
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(host.root, '.trust');
    const architecture = loadFrameworkConfig(host.root).architecture;
    fs.writeFileSync(path.join(host.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0',
      project_name: 'BoundBlueprintRecovery', project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven',
      features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    for (const unit of enumerateCanonicalChangeUnits(host.root, feature)) {
      if (unit.canonicalPath !== host.cuFile) fs.unlinkSync(unit.canonicalPath);
    }
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: `bound-blueprint-${mode}`, adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
      budget: { max_total_turns: 12, wall_clock_minutes: 5 }, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: host.root });
    const born = createGoalRun({ projectRoot: host.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair/component-blueprint.yaml');
    const canonical = fs.readFileSync(host.blueprintFile);
    const issued = read(host.blueprintFile).review_summary.questioning;
    const alteredOriginal = path.join(host.root, issued.path);
    fs.mkdirSync(path.dirname(alteredOriginal), { recursive: true });
    fs.writeFileSync(alteredOriginal, '{}\n');
    const cu = fs.readFileSync(host.cuFile);
    const relative = path.relative(host.root, host.blueprintFile).replace(/\\/g, '/');
    const sha = createHash('sha256').update(canonical).digest('hex');
    const snapshots = JSON.parse(fs.readFileSync(path.join(sample, 'i18-snapshots.json'), 'utf8'));
    assert([snapshots.preSnapshot, snapshots.bindingSnapshot, snapshots.postSnapshot]
      .every(snapshot => snapshot.entries[0].sha256 === '2f7521326e8feb3714646efedbff0786cd9d067d2808bfc23fb336abf0624833'));
    const evidence = { pre: snapshots.preSnapshot, binding: snapshots.bindingSnapshot, post: snapshots.postSnapshot };
    assert.equal(unchangedPhaseFileSha256(snapshots.preSnapshot.entries[0].path, evidence), snapshots.preSnapshot.entries[0].sha256);
    assert.equal(unchangedPhaseFileSha256('unobserved.yaml', evidence), undefined);
    const edits = JSON.parse(fs.readFileSync(path.join(sample, 'i18-canonical-edits.json'), 'utf8')) as Document[];
    const audit = edits.map(row => JSON.stringify(row.input ? { ...row, input: { file_path: relative } } : row)).join('\n');
    assert.deepEqual([...completedInvocationWritePaths(host.root, 'deepseek-harness', audit)], [relative]);
    const denials = JSON.parse(fs.readFileSync(path.join(sample, 'i14-denials.json'), 'utf8')).items as Document[];
    const passing = ledgerQuestioningFixture().items;
    const denied = passing.map(item => {
      const original = denials.find(row => row.scope_ref === item.scope_ref);
      return original ? { ...item, ...original, verification_refs: ['acceptance:AC-1'], evidence_refs: ['requirements/ledger.md#L1'] } : item;
    });
    const args = ['--project-root', host.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok', '--authorize-autonomy'];
    const events = (): (Document & GoalRunEvent)[] => fs.readFileSync(born.eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const editAndReturn = (issued: ReturnType<typeof issueSessionExecution>): void => {
      assert(issued.request.context.instruction?.includes(denials[0].question));
      assert(issued.request.context.instruction?.includes(denials[1].question));
      assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
      assert.deepEqual(fs.readFileSync(host.cuFile), cu);
      assert.equal(prepareInitialDesignDraft({ projectRoot: host.root, blueprintId: feature, sourceRefs: ['requirements/ledger.md'], observedAt: new Date().toISOString() }).written, false);
      if (mode === 'binding-drift') fs.appendFileSync(host.blueprintFile, '\n# external pre-binding change\n');
      if (mode !== 'uncovered') {
        const { phase, owner } = issued.request.context;
        fs.appendFileSync(born.eventsPath, JSON.stringify({ type: 'agent_process_bound', ts: new Date().toISOString(), phase,
          invoke_id: issued.request.invoke_id, owner_id: owner.owner_id, owner_epoch: owner.epoch, binding_snapshot: capturePhaseBinding(runDir, issued) }) + '\n');
      }
      fs.appendFileSync(host.blueprintFile, '\n# unauthorized edit\n');
      if (mode !== 'net-change') fs.writeFileSync(host.blueprintFile, canonical);
      fs.appendFileSync(draft, '\n# rejected author output\n');
      fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), JSON.stringify({ type: 'item.completed',
        item: { type: 'file_change', status: 'completed', changes: [{ path: relative }] } }) + '\n');
    };
    const editCandidate = (): void => {
      assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
      assert.deepEqual(fs.readFileSync(host.cuFile), cu);
      assert(!fs.readFileSync(draft, 'utf8').includes('rejected author output'));
      const candidate = read(draft);
      candidate.review_summary.background = 'Updated design rationale for the requested ledger delivery.';
      write(draft, candidate);
    };
    const authorPhase = 'design-repair-author', questionPhase = 'design-repair-questioning';
    const calls: string[] = [];
    if (mode === 'process') {
      await withRuntimeTest({ root: host.root }, () => new GoalPhaseRuntime({ args, executor: { async execute(context) {
        const phase = context.phase;
        calls.push(phase);
        let details: string | undefined;
        if (phase === questionPhase && calls.filter(call => call === phase).length === 1) details = JSON.stringify({ items: denied });
        else if (phase === authorPhase && calls.filter(call => call === phase).length === 1) {
          const issued = executionRequestForInvoke(runDir, context.attemptId);
          assert(issued);
          editAndReturn(issued);
        } else if (phase === authorPhase && calls.filter(call => call === phase).length === 2) editCandidate();
        else if (phase === questionPhase && calls.filter(call => call === phase).length === 2) details = JSON.stringify({ items: passing });
        else return { status: 'waiting', phase, exitCode: 1, stdout: '', stderr: '', command: 'controlled-design-recovery', details: 'End the fixture at the next responsibility boundary.' };
        return { status: 'passed', phase, exitCode: 0, stdout: '', stderr: '', readonly_enforced: !!details, command: 'controlled-design-recovery', details };
      } } }).run());
      assert.deepEqual(calls.slice(0, 4), [questionPhase, authorPhase, authorPhase, questionPhase], JSON.stringify(events().slice(-2)));
      assert.equal(loadCanonicalBlueprint(host.root, feature).blueprint.revision, 3);
      const loaded = loadCanonicalChangeUnit(host.root, feature, 'ledger-refresh');
      const ref = asChangeUnitArtifact(loaded.changeUnit).component_blueprint_ref;
      assert.deepEqual(ref, { ...ref,
        ...currentBlueprintIdentity(loadCanonicalBlueprint(host.root, feature)) });
    } else {
      const step = async (prior?: ReturnType<typeof issueSessionExecution>, report?: SessionExecutionReport) => {
        let next: ReturnType<typeof issueSessionExecution> | undefined;
        await withRuntimeTest({ root: host.root }, () => new GoalPhaseRuntime({ args, sessionHandoff: {
          ...(prior ? { requestPath: path.resolve(runDir, prior.reference.path), report } : {}), onRequest: issued => { next = issued; },
        } }).run());
        return next;
      };
      const question = await step();
      assert.equal(question?.request.context.phase, questionPhase, JSON.stringify(events().slice(-2)));
      const author = await step(question, { status: 'passed', phase: questionPhase, details: JSON.stringify({ items: denied }) });
      assert(author && author.request.context.phase === authorPhase, JSON.stringify(events().slice(-3)));
      editAndReturn(author);
      const report = { status: 'passed', phase: authorPhase } as const;
      if (mode === 'post-handback-drift') {
        acceptSessionExecution({ runDir, issued: author, report, emit: event => fs.appendFileSync(born.eventsPath,
          JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n') });
        fs.appendFileSync(host.blueprintFile, '\n# external post-return change\n');
      }
      const next = await (mode === 'post-handback-drift' ? step() : step(author, report));
      const end = events().find(row => row.type === 'agent_invoke_end' && row.invoke_id === author.request.invoke_id);
      assert.equal(end?.status, 'failed');
      assert(end?.write_evidence_rejected);
      if (mode === 'session') {
        assert(next && next.request.context.phase === authorPhase && next.request.invoke_id !== author.request.invoke_id, JSON.stringify(events().slice(-3)));
        editCandidate();
        const questionNext = await step(next, { status: 'passed', phase: authorPhase });
        assert.equal(questionNext?.request.context.phase, questionPhase, JSON.stringify(events().slice(-3)));
        await step(questionNext, { status: 'waiting', phase: questionPhase, details: 'Independent candidate review has not accepted the draft.' });
      } else {
        assert.equal(next?.request.context.phase === authorPhase, false);
        assert(unresolvedPhaseWrites(host.root, events()).has(relative));
      }
      assert.deepEqual(fs.readFileSync(host.cuFile), cu);
      if (mode !== 'net-change' && mode !== 'post-handback-drift') assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
    }
    const rows = events();
    const violation = rows.find(row => row.type === 'phase_write_violation' && row.phase === authorPhase);
    assert(violation);
    const confirmed = violation.violations.find((row: Document) => row.path === relative && row.authority_confirmed);
    assert(confirmed);
    if (mode === 'process' || mode === 'session' || mode === 'post-handback-drift') {
      assert.equal(confirmed.pre_sha256, sha);
      assert.equal(confirmed.post_sha256, sha);
      assert.equal(rows.some(row => row.type === 'agent_invoke_start' && row.phase === authorPhase && row.invoke_id !== violation.invoke_id), mode !== 'post-handback-drift');
    } else assert(mode === 'net-change' ? confirmed.pre_sha256 !== confirmed.post_sha256 : confirmed.pre_sha256 !== sha);
    assert.equal(rows.some(row => row.type === 'agent_invoke_start' && row.phase === 'initial-design-author'), mode === 'net-change');
  } finally {
    if (originalTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
    else process.env.MAISON_GOAL_CHECKPOINT_DIR = originalTrust;
    clearFrameworkConfigCache();
    fs.rmSync(host.root, { recursive: true, force: true });
  }
}

async function candidateWriteContract(): Promise<void> {
  for (const mode of ['cu', 'blueprint', 'legacy', 'canonical', 'other-cu', 'product', 'draft-input'] as const) {
    const host = fixture();
    let release: (() => void) | null = null;
    try {
      const architecture = loadFrameworkConfig(host.root).architecture;
      fs.writeFileSync(path.join(host.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'CandidateContract',
        project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', architecture }));
      clearFrameworkConfigCache();
      if (mode === 'blueprint' || mode === 'legacy') {
        const missingBusiness = read(host.blueprintFile); missingBusiness.design_views[0].purpose = '';
        write(host.blueprintFile, missingBusiness); host.bind();
      }
      if (mode === 'draft-input') {
        const relative = 'doc/features/ledger-app-blueprint/goal-runs/candidate-draft-input/design-repair/component-blueprint.yaml';
        const draft = path.join(host.root, relative);
        fs.mkdirSync(path.dirname(draft), { recursive: true }); fs.copyFileSync(host.blueprintFile, draft);
        const doc = read(host.blueprintFile); doc.design_views[0].verification_refs.push(relative);
        write(host.blueprintFile, doc); host.bind();
      }
      const blueprint = loadCanonicalBlueprint(host.root, 'ledger-app-blueprint');
      const current = loadCanonicalChangeUnit(host.root, 'ledger-app-blueprint', 'ledger-refresh');
      const hasCu = !['blueprint', 'legacy'].includes(mode);
      if (hasCu) {
        const changed: Document = YAML.parse(fs.readFileSync(current.canonicalPath, 'utf8'));
        changed.blockers = [{ blocker_id: 'missing-module-owner-nodes', gate: 'design', owner: 'component-design', observation: 'machine',
          reason: '设计候选缺少当前模块归属', unlock_condition: '由原设计owner补齐并重签', source_refs: ['doc/requirement.md'],
          probe: { kind: 'contract', ref: 'doc/requirement.md', expected: '当前设计归属已闭合' } }];
        changed.blockers.push({ ...changed.blockers[0], blocker_id: 'execution-only-item', gate: 'execution' },
          { ...changed.blockers[0], blocker_id: 'different-owner-item', owner: 'external-design' });
        fs.writeFileSync(current.canonicalPath, YAML.stringify(changed));
      }
      const product = path.join(host.root, 'guarded-product.ts');
      fs.writeFileSync(product, 'export const preserved = true;\n');
      const targetFeature = hasCu ? deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh') : 'ledger-app-blueprint';
      const manifest = buildInitialDesignGoalManifest({ feature: 'ledger-app-blueprint', run_id: `candidate-${mode}`, adapter: 'claude', requirement,
        initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
        budget: { max_total_turns: 30, wall_clock_minutes: 120 }, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: host.root });
      const born = createGoalRun({ projectRoot: host.root, manifest, chain: [] });
      const runDir = path.dirname(born.manifestPath);
      const draftDir = path.join(runDir, 'design-repair');
      const edits: Partial<Record<typeof mode, { file: string; text: string }>> = {
        canonical: { file: current.canonicalPath, text: '\n# unauthorized canonical CU write\n' },
        'other-cu': { file: path.join(path.dirname(path.dirname(current.canonicalPath)), 'foreign-cu/change-unit.yaml'), text: 'unauthorized: true\n' },
        product: { file: product, text: '// unauthorized product write\n' },
        'draft-input': { file: path.join(draftDir, 'component-blueprint.yaml'), text: '\n# authorized draft output also referenced by source_ref\n' },
      };
      const edit = edits[mode];
      let invoked: string | undefined;
      const blueprintBytes = fs.readFileSync(blueprint.canonicalPath);
      const cuBytes = fs.readFileSync(current.canonicalPath);
      if (mode === 'cu') {
        const wrongBlueprint: Document = YAML.parse(cuBytes.toString('utf8'));
        wrongBlueprint.blueprint_id = 'wrong-blueprint';
        assert(validateChangeUnit(wrongBlueprint, { projectRoot: host.root, canonicalPath: current.canonicalPath }).some(issue => issue.severity === 'BLOCKER'));
        const wrongTarget: Document = YAML.parse(cuBytes.toString('utf8'));
        wrongTarget.design_refs[0].target.id = 'missing-real-target';
        assert(validateChangeUnitDesign(host.root, wrongTarget).issues.some(issue => issue.severity === 'BLOCKER'));
        const badContent: Document = YAML.parse(cuBytes.toString('utf8'));
        badContent.target_predicates[0].verification_refs = ['acceptance:AC-999999'];
        fs.writeFileSync(current.canonicalPath, YAML.stringify(badContent));
        assert(diagnoseBlueprintSkillAuthority(host.root, path.resolve(__dirname, '../../..'), targetFeature).findings.some(item => item.codes.includes('authority_acceptance_content_invalid')));
        fs.writeFileSync(current.canonicalPath, cuBytes);
        const badGraph: Document = structuredClone(blueprint.blueprint);
        badGraph.generated_graphs = [{ graph_id: 'bad-relation-graph', format: 'mermaid', source_view_id: 'logical', content: 'flowchart LR\n missing --> absent',
          node_refs: ['view:logical/node:missing'], relation_refs: ['relation:missing'] }];
        assert(!inspectGeneratedBlueprintGraphs(badGraph).issues.some(issue => issue.severity === 'BLOCKER'), '图自身问题只标注');
        badGraph.relations[0].source_ref = 'view:logical/node:missing';
        badGraph.relations[0].from = 'view:logical/node:missing';
        assert(validateComponentBlueprint(badGraph, { projectRoot: host.root, canonicalPath: blueprint.canonicalPath, questioning: { kind: 'published' } })
          .some(issue => issue.severity === 'BLOCKER' && issue.path.startsWith('$.relations')), '业务关系坏端点仍阻断');
      }
      const brief: DesignRepairBriefLike = { class: 'B2', items: [] };
      let recording: Array<{ file: string; line: string }> | undefined;
      const emit = (event: Record<string, unknown>) => {
        const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
        fs.appendFileSync(born.eventsPath, line); recording?.push({ file: born.eventsPath, line });
      };
      const result = await runUnattendedDesignRepair({ projectRoot: host.root, frameworkRoot: path.resolve(__dirname, '../../..'),
        feature: manifest.feature, designTarget: designRepairTarget(host.root, targetFeature), phase: 'initial-design', runId: manifest.run_id,
        reportDir: manifest.report_dir, ...(mode === 'legacy' ? {} : { requirement }), brief,
        signature: designRepairSignature(targetFeature, 'initial-design', brief.items), heldFeatureLock: null, runtimeWrites: [manifest.report_dir], emit,
        registerLockRelease: value => { release = value; }, recordEventLines: () => { const lines: Array<{ file: string; line: string }> = []; recording = lines; return () => { recording = undefined; return lines; }; },
        invoke: async (purpose, prompt, guard) => {
          if (purpose === 'questioning') {
            return { started: false, ok: false, status: 'waiting', detail: 'Independent questioning falls outside this author-write check.' };
          }
          assert(guard);
          const expected = [path.join(draftDir, 'component-blueprint.yaml'), ...(hasCu ? [path.join(draftDir, 'change-unit.yaml')] : []),
            ...(mode === 'legacy' ? [] : [path.join(draftDir, 'change-unit-candidates.json')]),
            ...(mode === 'legacy' ? [] : [path.join(draftDir, 'architecture.json')])];
          const list = prompt.split('本次唯一可写候选集合')[1].split('canonical 蓝图')[0];
          assert.deepEqual(list.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2)), expected);
          for (const file of expected) assert(fs.existsSync(file), 'every advertised candidate must be prepared by the transaction');
          assert(prompt.includes('canonical Change Unit') && prompt.includes('机器运行记录均只读'));
          assert(prompt.includes(`本事务真实基线：blueprint_id=ledger-app-blueprint；revision=${String(blueprint.blueprint.revision)}`));
          assert(prompt.includes(blueprint.artifactSha256) && prompt.includes('不豁免错蓝图、错目标') && prompt.includes('实际内容缺陷'));
          assert.equal(prompt.includes('待质询通过并发布最终蓝图字节后'), hasCu);
          assert(!prompt.includes('除草稿文件外') && !prompt.includes('同时可修改同目录'));
          if (hasCu) {
            assert(prompt.includes('当前CU候选身份：ledger-app-blueprint/ledger-refresh') && prompt.includes('missing-module-owner-nodes'));
            assert(prompt.includes('probe 未执行或不支持；fail-closed 保持 active') && prompt.includes('"active": true'));
            assert(!prompt.includes('execution-only-item') && !prompt.includes('different-owner-item'));
            assert(prompt.includes('可在当前候选中有据修正或移除过时设计阻断') && prompt.includes('不能伪造探针成功、添加active/resolved字段冒充机器结果'));
          }
          assert.deepEqual(fs.readFileSync(blueprint.canonicalPath), blueprintBytes);
          assert.deepEqual(fs.readFileSync(current.canonicalPath), cuBytes);
          if (!edit) return { started: true, ok: false, status: 'waiting', detail: 'Bounded candidate-prompt observation.' };
          const control = ensureRunControl(runDir, manifest.run_id);
          const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch,
            { kind: 'session', owner_id: 'repair-author-test', lease_ms: 60_000 });
          assert(owner.ok);
          const program = [
            'const fs = require("node:fs"), path = require("node:path");',
            'const [file, text] = process.argv.slice(1);',
            'fs.mkdirSync(path.dirname(file), { recursive: true });',
            'fs.appendFileSync(file, text);',
            'const id = "edit-candidate";',
            'for (const row of [',
            '  { type: "assistant", message: { content: [{ type: "tool_use", id, name: "Edit", input: { file_path: file } }] } },',
            '  { type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: "Applied file edit." }] } },',
            ']) process.stdout.write(JSON.stringify(row) + "\\n");',
          ].join('\n');
          // Use the local model binary with the production invoker and stdout recorder.
          const executor = new DetachedGoalPhaseExecutor(context => {
            const issued = executionRequestForInvoke(runDir, context.attemptId);
            assert(issued, 'the runtime must sign this author before starting the model');
            return {
              plan: { argv: [process.execPath, '-e', program, edit.file, edit.text], label: 'local native author response' },
              cwd: host.root,
              options: { outputLogPath: path.join(runDir, path.dirname(issued.reference.path), 'agent-output.log'), toolEventCapture: 'structured_events' },
            };
          }, (plan, cwd, options) => invokeAgentHeadless({ argv: plan.argv, label: plan.label }, cwd, options));
          try {
            const outcome = await new GoalPhaseRuntime({ executor }).invokeDesignOwner(
              manifest, host.root, path.resolve(__dirname, '../../..'), owner.token, purpose, prompt, guard, emit);
            assert(outcome.ok && outcome.invokeId, JSON.stringify(outcome));
            invoked = outcome.invokeId;
            return outcome;
          } finally { releaseRunOwner(runDir, owner.token); }
        },
      });
      if (edit) {
        assert(invoked, JSON.stringify({ mode, result }));
        const issued = executionRequestForInvoke(runDir, invoked);
        assert(issued && issued.request.purpose === 'author');
        const rawOriginal = path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl');
        assert.match(fs.readFileSync(rawOriginal, 'utf8'), /"type":"tool_result","tool_use_id":"edit-candidate"/);
        const events: Document[] = fs.readFileSync(born.eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        assert(events.some(row => row.type === 'agent_invoke_end' && row.invoke_id === invoked && row.status === 'passed'));
        const pathChanged = path.relative(host.root, edit.file).replace(/\\/g, '/');
        const confirmed = events.find(row => row.type === 'phase_write_violation' && row.invoke_id === invoked)?.violations
          .filter((change: Document) => change.authority_confirmed && change.violation === 'outside_authority')
          .map((change: Document) => change.path);
        if (mode === 'draft-input') {
          assert(result.outcome === 'waiting', JSON.stringify({ mode, result }));
          assert.equal(result.step, 'questioning', JSON.stringify(result));
          assert.equal(confirmed, undefined);
        } else {
          assert(result.outcome === 'violation', JSON.stringify({ mode, result }));
          assert.equal(result.step, 'author');
          assert.deepEqual([...new Set(result.changes.map(change => change.path))], [pathChanged]);
          assert.deepEqual(confirmed, [pathChanged]);
          assert(fs.readFileSync(edit.file, 'utf8').endsWith(edit.text), 'transaction must retain the observed write as evidence');
        }
      } else {
        assert.equal(result.outcome, 'waiting', JSON.stringify({ mode, result }));
      }
      const instructions = renderQuestioningResultInstructions(blueprint.blueprint, 'independent');
      assert(instructions.some(line => line.includes(DISPOSITIONS.join(' / '))));
      const questionDoc: Document = structuredClone(blueprint.blueprint);
      const report = ledgerQuestioningFixture();
      const items = report.items;
      for (const disposition of [...DISPOSITIONS, 'open']) {
        items[0].disposition = disposition;
        const errors = validateBlueprintQuestioning(questionDoc, report).filter(issue => issue.id === 'blueprint_questioning_disposition_invalid' && issue.path === '$.items[0].disposition');
        assert.equal(errors.length > 0, disposition === 'open');
      }
    } finally {
      if (release) (release as () => void)();
      clearFrameworkConfigCache();
      const directory = fs.realpathSync(host.root);
      assert(directory.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
}

function actualWorkComparison(): void {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'design-work-')));
  try {
    const files = ['blueprint.yaml', 'cu.yaml', 'architecture.json', 'absent.yaml'].map(name => path.join(directory, name));
    const blueprint: Document = { artifact: 'component-blueprint@1', revision: 1, provenance: { observed_at: 'old' },
      review_summary: { admission: { status: 'blocker' }, questioning: { status: 'complete' } },
      design_views: [{ view_id: 'runtime', nodes: [{ id: 'business', revision: 1, provenance: { observed_at: 'business' } }] }] };
    const cu: Document = { artifact: 'change-unit@1', revision: 1, provenance: { observed_at: 'old' }, component_blueprint_ref: { blueprint_id: 'bp', revision: 1 }, design_refs: [], touches: [], goal: 'first' };
    write(files[0], blueprint); write(files[1], cu); write(files[2], { modules: ['one'] });
    const before = designWorkSnapshot(files);
    blueprint.revision++; blueprint.provenance.observed_at = 'new'; blueprint.review_summary.admission.status = 'pass'; blueprint.review_summary.questioning.status = 'incomplete';
    cu.revision++; cu.provenance.observed_at = 'new'; cu.component_blueprint_ref.revision++;
    write(files[0], blueprint); write(files[1], cu);
    assert.deepEqual(designWorkSnapshot(files), before, 'machine metadata alone cannot become business input progress');
    assert.equal(before[files[3]].exists, false, 'a missing file is a known absence');
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

function machineAdmissionCompatibility(): void {
  const { currentBlueprintSliceId, deriveBlueprintAdmission } = require('../../scripts/utils/blueprint-admission') as typeof import('../../scripts/utils/blueprint-admission');
  const { writeBackAdmission } = require('../../scripts/utils/design-repair-unattended') as typeof import('../../scripts/utils/design-repair-unattended');
  const base: Document = { artifact: 'component-blueprint@1', blueprint_id: 'legacy', contracts: [{}], decisions_and_gaps: { gaps: [] }, review_summary: { questioning: { status: 'complete' } } };
  assert.equal(currentBlueprintSliceId(base), 'legacy:current');
  const withGap = structuredClone(base);
  withGap.decisions_and_gaps.gaps = [{ gap_id: 'real-gap', status: 'blocker', needed_by: 'old-current', owner: 'design', unlock_condition: 'resolve the real dependency' }];
  const declaredGap = structuredClone(withGap.decisions_and_gaps.gaps[0]);
  writeBackAdmission(withGap, { projectRoot: os.tmpdir(), canonicalPath: path.join(os.tmpdir(), 'not-canonical.yaml') });
  assert.equal(withGap.review_summary.admission.current_slice.slice_id, 'legacy:current');
  assert.equal(withGap.decisions_and_gaps.gaps[0].needed_by, 'old-current');
  assert.deepEqual(withGap.review_summary.questioning, base.review_summary.questioning, 'machine slice preparation must retain old public Q answers');
  assert.equal(withGap.review_summary.admission.root_questions_complete, false, 'the old result cannot authorize the new association');
  assert.deepEqual(withGap.decisions_and_gaps.gaps[0], declaredGap, 'migration does not wash the declared blocker');
  withGap.review_summary.admission.current_slice.slice_id = 'original-number';
  assert.equal(currentBlueprintSliceId(withGap), 'original-number', 'existing associations keep their original ID');
  assert.equal(deriveBlueprintAdmission(withGap).status, 'pass', 'an explicitly future non-asset gap on an existing ID retains the old admission semantics');
}

function initialMachinePreparation(): void {
  const f = fixture();
  try {
    const boundBytes = fs.readFileSync(f.blueprintFile);
    const boundRef = read(f.blueprintFile).review_summary.questioning;
    const answer = ledgerQuestioningFixture();
    const output = path.join(f.root, boundRef.path);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(answer));
    const reference = questioningOriginalRef(f.root, output);
    assert.equal(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', { ...answer, status: 'incomplete' }, reference), false);
    assert(fs.readFileSync(f.blueprintFile).equals(boundBytes), 'a bound CU preserves its precise blueprint identity');
    for (const unit of enumerateCanonicalChangeUnits(f.root, 'ledger-app-blueprint')) {
      fs.rmSync(unit.canonicalPath, { force: true });
    }
    const before = fs.readFileSync(f.blueprintFile, 'utf8');
    const original = read(f.blueprintFile);
    const input = { projectRoot: f.root, blueprintId: 'ledger-app-blueprint', sourceRefs: [], observedAt: '2026-10-29T00:00:00Z' };
    prepareInitialDesignDraft(input);
    assert.equal(prepareInitialDesignDraft(input).written, false, 'same machine preparation rewrites unchanged bytes');
    assert.deepEqual(read(f.blueprintFile).review_summary.questioning, original.review_summary.questioning);
    const preparedBytes = fs.readFileSync(f.blueprintFile, 'utf8');
    prepareInitialDesignDraft({ ...input, sourceRefs: ['framework.config.json'] });
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), preparedBytes, 'a later run request was inserted as an untraced business requirement');
    const manifest = buildInitialDesignGoalManifest({ feature: 'ledger-app-blueprint', run_id: 'machine-preparation', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const pending = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: path.resolve(__dirname, '../../..'), manifest,
      providerState: 'available', questioningCurrent: false });
    assert.equal(pending.kind, 'questioning', pending.issues.join('\n'));
    assert(pending.blueprintIssues?.some(issue => issue.id === 'blueprint_questioning_provider_missing'));
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), preparedBytes, 'a transient qualification erased original public Q answers');
    const assessedSha = loadCanonicalBlueprint(f.root, 'ledger-app-blueprint').artifactSha256;
    const unanswered = read(f.blueprintFile);
    delete unanswered.review_summary.questioning;
    write(f.blueprintFile, unanswered);
    const concurrentlyEdited = fs.readFileSync(f.blueprintFile);
    assert.equal(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', answer, reference, assessedSha), 'stale');
    assert(fs.readFileSync(f.blueprintFile).equals(concurrentlyEdited), 'publication must retain the newer bytes and request re-observation');
    assert(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', answer, reference));
    const published = fs.readFileSync(f.blueprintFile);
    assert.equal(publishInitialDesignQuestioning(f.root, 'ledger-app-blueprint', answer, reference), false);
    assert(fs.readFileSync(f.blueprintFile).equals(published), 'rejoining after the machine answer write must reuse the same blueprint SHA');
    const changed = read(f.blueprintFile); changed.design_views[0].purpose += ' current business design';
    changed.component_id = 'author-chosen-id'; changed.blueprint_id = 'author-chosen-workspace'; changed.revision = 999;
    write(f.blueprintFile, changed);
    prepareInitialDesignDraft({ ...input, beforeBlueprint: before });
    const prepared = read(f.blueprintFile);
    assert.equal(prepared.component_id, original.component_id); assert.equal(prepared.blueprint_id, original.blueprint_id); assert.equal(prepared.revision, original.revision);
    assert.equal(prepared.review_summary.questioning, undefined, 'business changes invalidate the issued questioning reference');
    assert.equal(prepared.review_summary.admission.status, 'blocker');
    assert.equal(fs.existsSync(output), true, 'the original remains available for scoped requalification');
    const observation = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: path.resolve(__dirname, '../../..'), manifest, providerState: 'available' });
    assert.equal(observation.kind, 'questioning', observation.issues.join('\n'));
    assert(observation.blueprintIssues?.length && !observation.disposition?.completionEligible, 'full original diagnostics disappeared behind machine preparation');
    fs.writeFileSync(f.blueprintFile, 'invalid: [yaml');
    assert.equal(prepareInitialDesignDraft(input).written, false);
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), 'invalid: [yaml', 'bad author original was replaced with an invented blank blueprint');
  } finally { assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
}

function questioningReuseProof(): void {
  const f = fixture();
  try {
    const codeFile = path.join(f.root, 'src/ledger/LedgerRepository.ts');
    fs.mkdirSync(path.dirname(codeFile), { recursive: true });
    fs.writeFileSync(codeFile, 'export class LedgerRepository {}\n');
    const beforeBlueprint = fs.readFileSync(f.blueprintFile, 'utf8'), blueprint = read(f.blueprintFile);
    const previous = ledgerQuestioningFixture();
    const resolution = { projectRoot: f.root, protectedRoots: fs.readdirSync(f.root), executionRole: 'verifier' as const };
    const preSnapshot = capturePhaseInvocationSnapshot(resolution, { includeFiles: blueprintSourceRefFiles(f.root, blueprint) });
    const postSnapshot = capturePhaseInvocationSnapshot(resolution, { includeFiles: blueprintSourceRefFiles(f.root, blueprint) });
    assert.equal(preSnapshot.failureReason, null);
    const input = { projectRoot: f.root, blueprintPath: f.blueprintFile, blueprint, beforeBlueprint,
      output: JSON.stringify(previous), providerId: 'design-repair-questioning', completed: true, preSnapshot, postSnapshot, previous };
    const runDir = path.join(f.root, 'questioning-original');
    const invoke = { phase: 'design-repair-questioning', invoke_id: 'design-repair-questioning-i1' };
    const phaseDir = path.join(runDir, 'phases', invoke.phase, invoke.invoke_id);
    fs.mkdirSync(phaseDir, { recursive: true });
    fs.writeFileSync(path.join(phaseDir, 'blueprint-before.yaml'), beforeBlueprint);
    recordDesignRepairInvocation(runDir, 'questioning', invoke.invoke_id, {
      started: true, ok: true, detail: 'controlled independent answer', output: input.output, preSnapshot, postSnapshot,
    });
    const start = { ...invoke, type: 'agent_invoke_start' };
    const ended = { ...invoke, type: 'agent_invoke_end', exit_code: 0, status: 'passed' };
    const returned = readDesignQuestioningOriginal(runDir, start, [start, ended], f.root);
    assert(returned?.completed && returned.output === input.output);
    const drift = { ...invoke, type: 'phase_write_violation',
      violations: [{ path: path.relative(f.root, f.blueprintFile), violation: 'signed_input_drift', authority_confirmed: false }] };
    const diagnostic = readDesignQuestioningOriginal(runDir, start, [start, ended, drift], f.root);
    assert(diagnostic && !diagnostic.completed && diagnostic.output === input.output, 'unconfirmed drift keeps the raw answer for diagnosis only');
    assert.equal(reusableDesignQuestioning({ ...diagnostic, projectRoot: f.root, blueprintPath: f.blueprintFile, blueprint }), null);
    const forbidden = { ...drift, violations: [{ ...drift.violations[0], violation: 'outside_authority', authority_confirmed: true }] };
    assert.equal(readDesignQuestioningOriginal(runDir, start, [start, ended, forbidden], f.root), null,
      'a confirmed out-of-scope write cannot grant any questioning result');

    const reused = reusableDesignQuestioning(input);
    assert(reused, 'real clean snapshots and the same business input should retain the old result');
    assert.deepEqual(reused.items, previous.items, 'trusted old machine IDs or substantive answers changed');
    const metadata = structuredClone(blueprint); metadata.revision++; metadata.review_summary.questioning.sha256 = '0'.repeat(64);
    assert(reusableDesignQuestioning({ ...input, blueprint: metadata }), 'machine identity/time changes should not repurchase Q');
    assert.equal(reusableDesignQuestioning({ ...input, completed: false }), null, 'an unfinished invocation became a reusable Q');
    assert.equal(reusableDesignQuestioning({ ...input, preSnapshot: undefined }), null, 'missing input binding invented a reuse proof');
    const changed = structuredClone(blueprint); changed.design_views[0].purpose += ' actual changed scope';
    assert.equal(reusableDesignQuestioning({ ...input, blueprint: changed }), null, 'changed business content reused a prior verdict');
    const narrative = structuredClone(blueprint); narrative.review_summary.summary += ' changed human review narrative';
    assert.equal(reusableDesignQuestioning({ ...input, blueprint: narrative }), null, 'changed Q reading material reused a prior verdict');
    const denied = structuredClone(previous); denied.items[0].disposition = 'blocker';
    denied.items[0].question = '真实否定是否送达？'; denied.items[0].answer = '保留原问题与依据。';
    const fenced = 'I completed the independent review.\n```json\n' + JSON.stringify(denied) + '\n```';
    const realDenial = reusableDesignQuestioning({ ...input, output: fenced, blueprint: changed });
    assert(realDenial && (realDenial.items as Document[])[0].answer === denied.items[0].answer, 'a real denial must reach an author even after author content changes');
    assert.equal(reusableDesignQuestioning({ ...input, output: '我已完成检查' }), null, 'prose without an object is not a result');
    const candidate = path.join(f.root, 'candidate.json'); fs.writeFileSync(candidate, '{"business":"current"}');
    assert.equal(reusableDesignQuestioning({ ...input, additionalInputs: { [candidate]: '{"business":"reviewed"}' } }), null,
      'an unreviewed author candidate cannot publish using the old pass');
    assert(reusableDesignQuestioning({ ...input, output: fenced, additionalInputs: { [candidate]: '{"business":"reviewed"}' } }),
      'candidate freshness must not prevent a denial from reaching the author');
    const dependency = blueprintSourceRefFiles(f.root, blueprint).find(file => file !== f.blueprintFile)!;
    const dependencyBytes = fs.readFileSync(dependency);
    fs.appendFileSync(dependency, '\n');
    assert(reusableDesignQuestioning(input), 'external evidence changes do not change the reviewed author content');
    fs.writeFileSync(dependency, dependencyBytes);
    assert(reusableDesignQuestioning(input));
    fs.unlinkSync(codeFile);
    assert(reusableDesignQuestioning(input), 'a removed external reference does not invalidate unchanged reviewed author content');
  } finally { assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep)); fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
}

function parkedQuestioningDecisionReuse(): void {
  const f = fixture();
  try {
    const feature = 'ledger-app-blueprint', phase = 'initial-design-questioning';
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'parked-questioning', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const control = ensureRunControl(runDir, manifest.run_id);
    const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'parked-decision', lease_ms: 60_000 });
    assert(owner.ok);
    const relativeSource = 'future-policy.md', source = path.join(f.root, relativeSource);
    const emit = (event: Record<string, unknown>) => fs.appendFileSync(born.eventsPath, JSON.stringify({ ...event, ts: new Date().toISOString() }) + '\n');
    const doc = read(f.blueprintFile);
    const answer = ledgerQuestioningFixture();
    const row = answer.items.find((item: Document) => item.scope_ref === 'view:logical')!;
    const gapId = 'future-alerting-policy', scope = row.scope_ref;
    const gap = { gap_id: gapId, status: 'open_decision', owner: row.owner, needed_by: feature + ':future',
      unlock_condition: 'Original owner confirms alert recipients for the later slice.', verification_refs: [relativeSource], provenance: row.provenance };
    doc.decisions_and_gaps.gaps.push(gap);
    row.verification_refs = ['gap:' + gapId, relativeSource];
    fs.writeFileSync(source, 'Alert recipients are decided in the later slice.\n');
    write(f.blueprintFile, doc);
    const boundary = { projectRoot: f.root, protectedRoots: fs.readdirSync(f.root), executionRole: 'verifier', domains: [],
      diagnostics: [], unresolvedSourcePhases: [], phaseOrder: [], immutableInputPaths: [], feature } satisfies PhaseWriteBoundaryResolution;
    const snapshotOptions = { runtimeExcluded: [manifest.report_dir] };
    const observe = () => readInitialDesignQuestioning(f.root, manifest, f.blueprintFile, read(f.blueprintFile));
    const sign = (attemptId: string, disposition: string) => {
      row.disposition = disposition;
      const invokeId = phase + '-' + attemptId;
      emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
      const issued = issueSessionExecution({ context: {
        runId: manifest.run_id, feature, workflowId: 'obligation-driven', track: 'full', chain: [], phase, attemptId,
        owner: { ...owner.token, kind: 'session' }, projectRoot: f.root, frameworkRoot, runDir, reportDir: manifest.report_dir,
        adapter: 'claude', runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {},
      }, invokeId, purpose: 'questioning', gateTimeoutMs: 30_000, cleanupReserveMs: 0, writeBoundary: boundary, snapshotOptions,
      preSnapshot: capturePhaseInvocationSnapshot(boundary, snapshotOptions), emit });
      acceptSessionExecution({ runDir, issued, report: { phase, status: 'passed', details: JSON.stringify(answer) }, emit });
      return invokeId;
    };
    const first = sign('i1', 'open_decision');
    const unchanged = observe();
    assert.equal(unchanged.original?.invokeId, first);
    assert.deepEqual(unchanged.selectedScopes, [], 'signed future decision on the same facts must not create another Q');
    assert(unchanged.questioningCurrent && unchanged.questioningResult);
    assert.deepEqual(observe().selectedScopes, []);
    fs.appendFileSync(source, 'A new recipient constraint applies.\n');
    const changed = observe();
    assert.deepEqual(changed.selectedScopes, [scope]);
    assert(!changed.questioningCurrent);
    const second = sign('i2', 'blocker');
    const rejected = observe();
    assert.equal(rejected.original?.invokeId, second);
    assert(rejected.questioningCurrent && (rejected.questioningResult?.items as Document[]).some(item =>
      item.scope_ref === scope && item.disposition === 'blocker'), 'current true denial must remain available to the author');

    gap.needed_by = currentBlueprintSliceId(doc)!;
    write(f.blueprintFile, doc);
    sign('i3', 'open_decision');
    const current = observe();
    assert(current.questioningCurrent && current.selectedScopes?.length === 0, 'an unchanged signed answer remains current');
    assert(validateBlueprintAdmission(doc).some(issue => issue.id === 'blueprint_current_unknown_not_blocking'),
      'only current design authority can resolve a decision needed for the present slice');
  } finally {
    clearFrameworkConfigCache();
    assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function rebindQuestioningAfterSignedDrift(): Promise<void> {
  const f = fixture();
  let release: (() => void) | null = null;
  try {
    const blueprintId = 'ledger-app-blueprint';
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const architecture = loadFrameworkConfig(f.root).architecture;
    fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0',
      project_name: 'QuestioningRebind', project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven',
      features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    const relativeSource = 'src/ledger/LedgerRepository.ts';
    const source = path.join(f.root, relativeSource);
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, 'export class LedgerRepository {}\n');
    const manifest = buildInitialDesignGoalManifest({ feature: blueprintId, run_id: 'questioning-rebind', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const control = ensureRunControl(runDir, manifest.run_id);
    const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'questioning-owner', lease_ms: 60_000 });
    assert(owner.ok);
    const brief: DesignRepairBriefLike = { class: 'B2', items: [] };
    const issued: Array<ReturnType<typeof issueSessionExecution>> = [];
    let recorded: Array<{ file: string; line: string }> | undefined;
    const emit = (event: Record<string, unknown>) => {
      const line = JSON.stringify({ ...event, ts: new Date().toISOString() }) + '\n';
      fs.appendFileSync(born.eventsPath, line);
      recorded?.push({ file: born.eventsPath, line });
    };
    const sha = () => createHash('sha256').update(fs.readFileSync(source)).digest('hex');
    const input: UnattendedDesignRepairInput = {
      projectRoot: f.root, frameworkRoot, feature: blueprintId, designTarget: designRepairTarget(f.root, blueprintId),
      phase: 'initial-design', runId: manifest.run_id, reportDir: manifest.report_dir, requirement, brief,
      signature: designRepairSignature(blueprintId, 'initial-design', brief.items),
      heldFeatureLock: null, runtimeWrites: [manifest.report_dir], emit,
      registerLockRelease: value => { release = value; },
      recordEventLines: () => {
        const lines: Array<{ file: string; line: string }> = [];
        recorded = lines;
        return () => { recorded = undefined; return lines; };
      },
      async invoke(purpose, prompt, guard) {
        if (purpose === 'author') {
          assert.equal(issued.length, 0, 'the signed questioning retry cannot dispatch an author');
          const phase = 'design-repair-author', invokeId = phase + '-i1';
          fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
          emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
          emit({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0 });
          return { started: true, ok: true, detail: 'Controlled author returned the current candidate unchanged.', invokeId };
        }
        assert(guard);
        const phase = 'design-repair-questioning', attemptId = 'i' + (issued.length + 1), invokeId = phase + '-' + attemptId;
        emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
        issued.push(issueSessionExecution({ context: {
          runId: manifest.run_id, feature: blueprintId, workflowId: 'obligation-driven', track: 'full',
          chain: [], phase, attemptId, owner: { ...owner.token, kind: 'session' }, projectRoot: f.root, frameworkRoot,
          runDir, reportDir: manifest.report_dir, adapter: 'claude', authority: manifest.unattended, instruction: prompt,
          runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {},
        }, invokeId, purpose: 'questioning', gateTimeoutMs: 30_000, cleanupReserveMs: 0,
        preSnapshot: guard.pre, writeBoundary: guard.resolution as PhaseWriteBoundaryResolution, snapshotOptions: guard.options, emit }));
        assert.equal(guard.pre.entries.find(row => row.path === relativeSource)?.sha256, sha(), 'the signed questioning input is the current actual source');
        return { started: true, ok: true, detail: 'production session request issued', handoff: true, invokeId };
      },
    };
    const first = await runUnattendedDesignRepair(input);
    assert.equal(first.outcome, 'handoff', JSON.stringify(first));
    const initial = issued[0], original = fs.readFileSync(path.join(runDir, initial.reference.path));
    fs.appendFileSync(source, '// the signed source changed\n');
    acceptSessionExecution({ runDir, issued: initial,
      report: { phase: 'design-repair-questioning', status: 'passed', details: 'Old signed inputs do not prove the current design.' }, emit });
    const events = () => fs.readFileSync(born.eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert(hasSignedPhaseInputDrift(events(), initial.request.invoke_id), 'the original return recorded signed-input drift');
    const retried = await runUnattendedDesignRepair(input);
    assert.equal(retried.outcome, 'handoff', JSON.stringify(retried));
    assert.equal(issued.length, 2);
    const rebound = readSessionExecution(runDir)!;
    assert.equal(rebound.reference.sha256, issued[1].reference.sha256);
    assert.notEqual(rebound.reference.sha256, initial.reference.sha256);
    assert.deepEqual(rebound.request.context.owner, initial.request.context.owner);
    assert.equal(rebound.request.pre_snapshot?.entries.find(row => row.path === relativeSource)?.sha256, sha());
    assert.deepEqual(fs.readFileSync(path.join(runDir, initial.reference.path)), original);
    const rows = events(), firstQuestioning = rows.findIndex(row => row.type === 'agent_invoke_start' && row.invoke_id === initial.request.invoke_id);
    assert(firstQuestioning >= 0);
    assert(!rows.slice(firstQuestioning + 1).some(row => row.type === 'agent_invoke_start' && row.phase === 'design-repair-author'));
  } finally {
    const unlock = release as (() => void) | null;
    unlock?.();
    clearFrameworkConfigCache();
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function designDeclineQuestioning(mode: 'own-words' | 'wrong-id' | 'two-in-one' | 'same-scope' | 'no-evidence'
  | 'blank-evidence' | 'unsigned' | 'changed-reason' | 'session-return' | 'foreign-blocker' | 'bad-quote' | 'format-repaired' | 'format-repeat'): Promise<void> {
  const f = fixture(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'design-decline-'))));
  const canonical = fs.readFileSync(f.blueprintFile);
  let release: (() => void) | null = null;
  try {
    const feature = 'ledger-app-blueprint';
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const architecture = loadFrameworkConfig(f.root).architecture;
    fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'DesignDecline',
      project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    const first = `repair_candidate:${'a'.repeat(64)}`;
    const second = `repair_candidate:${'b'.repeat(64)}`;
    const format = mode === 'format-repaired' || mode === 'format-repeat';
    const ids = mode === 'two-in-one' || mode === 'same-scope' || format ? [first, second] : [first];
    const reference = 'requirements/ledger.md';
    const initialReason = mode === 'bad-quote' ? 'declined: 「目标里从来没有这句话」'
      : `declined: The existing ledger contract wins. See \`${reference}:1\`.\n**Keep the approved scope.**`;
    const changedReason = `declined: A newly identified entry owns the boundary (\`${reference}:1\`).`;
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'design-decline', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair/component-blueprint.yaml');
    const control = ensureRunControl(runDir, manifest.run_id);
    const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch,
      { kind: 'session', owner_id: 'decline-owner', lease_ms: 60_000 });
    assert(owner.ok);
    const brief: DesignRepairBriefLike = { class: 'B2', items: ids.map(id => ({ class: 'B2', check: 'design-review',
      codes: ['ledger-design'], artifacts: [], basis: `核对 ${id}`, needs: ['核对账目边界'] })) };
    let recording: Array<{ file: string; line: string }> | undefined;
    const emitted: Document[] = [];
    const emit = (event: Record<string, unknown>) => {
      emitted.push(event);
      const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
      fs.appendFileSync(born.eventsPath, line);
      recording?.push({ file: born.eventsPath, line });
    };
    let questioningCalls = 0;
    const answers = () => {
      questioningCalls++;
      const originalItems = ledgerQuestioningFixture().items;
      const items = format ? originalItems.filter(item => !item.verification_refs.some((ref: string) => ids.includes(ref))) : originalItems;
      const at = items.findIndex((item: Document) => item.scope_ref === 'view:logical');
      const base = items[at];
      assert(base);
      const { question_id: _derivedId, ...sameScope } = base;
      const answer = { ...sameScope, question: 'Does the original scope justify declining this repair?',
        answer: ['wrong-id', 'two-in-one', 'blank-evidence', 'unsigned', 'bad-quote'].includes(mode) ? initialReason
          : 'The approved scope already fixes the boundary at the ledger handoff.', disposition: 'answered_with_evidence',
        verification_refs: mode === 'wrong-id' ? [second] : mode === 'two-in-one' ? ids : [first],
        evidence_refs: mode === 'no-evidence' ? [] : mode === 'blank-evidence' ? [' '] : [`${reference}#L1`] };
      if (mode === 'same-scope' || format) items.push(
        format && (questioningCalls === 1 || mode === 'format-repeat') ? { ...answer, provenance: 'i18-string' } : answer,
        { ...answer, question: 'Does the second finding require changing the contract?', verification_refs: [second] });
      else if (mode !== 'changed-reason' || questioningCalls === 1) items[at] = answer;
      if (mode === 'foreign-blocker') items.push({ ...answer, disposition: 'blocker', verification_refs: [second] });
      return JSON.stringify({ items });
    };
    const runtime = new GoalPhaseRuntime({ executor: { async execute(context) {
      let details = '';
      if (context.phase === 'design-repair-author') {
        const doc = read(draft);
        for (const decision_id of ids) if (!doc.decisions_and_gaps.decisions.some((row: Document) => row.decision_id === decision_id)) {
          doc.decisions_and_gaps.decisions.push({ decision_id, rationale: initialReason });
        }
        write(draft, doc);
      } else {
        const issued = executionRequestForInvoke(runDir, context.attemptId);
        assert(issued && issued.request.purpose === 'questioning');
        for (const id of ids) assert(context.instruction?.includes(id));
        if (format && questioningCalls > 0) {
          assert.equal(questioningCalls, 1, 'an unchanged signed rejection check must not dispatch a third call');
          assert.match(context.instruction ?? '', /blueprint_provenance_missing[\s\S]*\.provenance[\s\S]*provenance 必须是对象/);
          const checker = JSON.parse(fs.readFileSync(path.join(path.dirname(draft), 'checker-result.json'), 'utf8'));
          assert(fs.existsSync(checker.questioning_original));
        }
        if (mode === 'changed-reason' && questioningCalls === 1) assert(context.instruction?.includes(changedReason));
        details = answers();
      }
      return { status: 'passed', phase: context.phase, details, readonly_enforced: context.phase === 'design-repair-questioning',
        exitCode: 0, stdout: '', stderr: '', command: 'controlled-design-decline' };
    } } });
    let questionRequest: ReturnType<typeof issueSessionExecution> | undefined;
    let acceptedInvokeId: string | undefined;
    const session = new GoalPhaseRuntime({ sessionHandoff: { onRequest(request) { questionRequest = request; } } });
    const input: UnattendedDesignRepairInput = { projectRoot: f.root, frameworkRoot, feature, phase: 'initial-design',
      runId: manifest.run_id, reportDir: manifest.report_dir, requirement, brief,
      signature: designRepairSignature(feature, 'initial-design', brief.items), runtimeWrites: [manifest.report_dir], heldFeatureLock: null, emit,
      registerLockRelease: value => { release = value; },
      recordEventLines() {
        const lines: Array<{ file: string; line: string }> = [];
        recording = lines;
        return () => { recording = undefined; return lines; };
      },
      async invoke(role, prompt, guard) {
        if (mode === 'session-return' && role === 'questioning') {
          return session.invokeDesignOwner(manifest, f.root, frameworkRoot, owner.token, role, prompt, guard, emit, false, acceptedInvokeId);
        }
        if (mode === 'unsigned' && role === 'questioning') {
          const phase = 'design-repair-questioning', invokeId = `${phase}-unsigned`;
          fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
          emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
          emit({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0 });
          return { started: true, ok: true, invokeId, detail: 'Missing signed request', output: answers() };
        }
        const result = await runtime.invokeDesignOwner(manifest, f.root, frameworkRoot, owner.token, role, prompt, guard, emit);
        return mode === 'changed-reason' && role === 'questioning' && questioningCalls === 1 ? { ...result, handoff: true } : result;
      },
    };
    let result = await runUnattendedDesignRepair(input);
    if (mode === 'session-return') {
      assert.equal(result.outcome, 'handoff', JSON.stringify(result));
      assert(questionRequest);
      acceptedInvokeId = questionRequest.request.invoke_id;
      acceptSessionExecution({ runDir, issued: questionRequest, report: { phase: 'design-repair-questioning', status: 'passed', details: answers() }, emit });
      result = await runUnattendedDesignRepair(input);
    }
    if (mode === 'changed-reason') {
      assert.equal(result.outcome, 'handoff', JSON.stringify(result));
      const current = read(draft);
      current.decisions_and_gaps.decisions.find((row: Document) => row.decision_id === first).rationale = changedReason;
      write(draft, current);
      result = await runUnattendedDesignRepair(input);
      assert.equal(questioningCalls, 2, JSON.stringify(result));
    }
    const accepted = mode === 'own-words' || mode === 'same-scope' || mode === 'session-return' || mode === 'format-repaired';
    if (format) assert.equal(questioningCalls, 2, JSON.stringify(result));
    assert.equal(result.outcome, mode === 'format-repeat' ? 'waiting' : 'failed', JSON.stringify(result));
    assert.equal('step' in result && result.step, accepted ? 'declined' : 'questioning', JSON.stringify(result));
    assert.deepEqual(emitted.find(row => row.failed_step === 'declined')?.declined_candidates, accepted ? ids : undefined);
    if (accepted) assert(result.reason.includes(initialReason));
    if (mode === 'format-repeat') assert.match(result.reason, /^no_progress_guard:[\s\S]*blueprint_provenance_missing/);
    if (mode === 'bad-quote') assert(result.reason.includes('拒修依据缺可核对的目标原文'));
    assert.deepEqual(fs.readFileSync(f.blueprintFile), canonical);
    releaseRunOwner(runDir, owner.token);
  } finally {
    if (release) (release as () => void)();
    clearFrameworkConfigCache();
    assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function initialCandidateClaimAfterRepair(introduceCollision = false, repeatQuestioning = false): Promise<void> {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const activeLock: { release?: () => void } = {};
  const priorHome = process.env.CLAUDE_CONFIG_DIR;
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  try {
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
    const architecture = loadFrameworkConfig(f.root).architecture;
    fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'FirstClaim',
      project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', architecture }));
    clearFrameworkConfigCache();
    if (repeatQuestioning) seedLedgerQuestioningInput(f.root);
    const doc = read(f.blueprintFile);
    const priorSpec = featureArtifactPath(f.root, 'earlier-ledger', 'spec.md');
    const priorSpecRel = path.relative(f.root, priorSpec).replace(/\\/g, '/');
    fs.mkdirSync(path.dirname(priorSpec), { recursive: true });
    fs.writeFileSync(priorSpec, '## 术语映射表\n\n| 原始术语 | 解释 |\n| --- | --- |\n| 账目 | 记录入口的前序定义 |\n');
    doc.review_summary.background = '上一轮（earlier-ledger）交付了已有入口。';
    const development = doc.design_views.find((view: Document) => view.view_id === 'development');
    const purpose = development.purpose;
    development.purpose = '';
    write(f.blueprintFile, doc);
    const current = currentBlueprintIdentity(loadCanonicalBlueprint(f.root, feature));
    const units = enumerateCanonicalChangeUnits(f.root, feature);
    const pending = units.map(({ changeUnit, canonicalPath }) => {
      for (const ref of blueprintIdentityPointers(changeUnit)) Object.assign(ref!, current);
      fs.rmSync(path.dirname(canonicalPath), { recursive: true, force: true });
      return { providerId: (changeUnit as Document).provenance.extraction_method, artifact: changeUnit };
    }) as unknown as ChangeUnitCandidateInput[];
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'first-claim', adapter: 'claude', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair', 'component-blueprint.yaml');
    const batch = path.join(path.dirname(draft), 'change-unit-candidates.json');
    const pendingFile = path.join(path.dirname(f.blueprintFile), 'change-unit-candidates.json');
    const ownerId = 'ledger-refresh';
    const count = pending.find(item => item.artifact.change_unit_id === ownerId)!.artifact.design_refs.length;
    const target = { kind: 'node' as const, view_id: 'development', id: 'ledger-resources' };
    fs.writeFileSync(pendingFile, JSON.stringify(pending));
    const calls: string[] = [];
    let recorded: Array<{ file: string; line: string }> | undefined;
    const emit = (event: Record<string, unknown>) => {
      const line = JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n';
      fs.appendFileSync(born.eventsPath, line);
      recorded?.push({ file: born.eventsPath, line });
    };
    const input: UnattendedDesignRepairInput = { projectRoot: f.root, frameworkRoot, feature, phase: 'initial-design',
      runId: manifest.run_id, reportDir: manifest.report_dir, requirement, brief: { class: 'B2', items: [] },
      signature: designRepairSignature(feature, 'initial-design', []), runtimeWrites: [manifest.report_dir], heldFeatureLock: null, emit,
      registerLockRelease: release => { activeLock.release = release ?? undefined; },
      recheckReadiness: () => ({ ready: readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest }).kind === 'decompose' }),
      recordEventLines() {
        const lines: Array<{ file: string; line: string }> = [];
        recorded = lines;
        return () => { recorded = undefined; return lines; };
      },
      async invoke(role, prompt, guard) {
        calls.push(role);
        if (role === 'questioning') {
          assert(guard);
          if (repeatQuestioning && calls.length === 3) {
            assert.match(prompt, /blueprint_provenance_missing[\s\S]*items\[\d+\]\.provenance[\s\S]*view:logical/);
            const report = JSON.parse(fs.readFileSync(path.join(path.dirname(draft), 'checker-result.json'), 'utf8'));
            assert(fs.existsSync(report.questioning_original));
          }
          if (!repeatQuestioning) {
            const submitted = JSON.parse(fs.readFileSync(batch, 'utf8')) as ChangeUnitCandidateInput[];
            assert.equal(submitted.find(item => item.artifact.change_unit_id === ownerId)!.artifact.design_refs.length, count);
            assert(prompt.includes('原 decompose') && prompt.includes(target.id));
            assert(prompt.includes('尚无可用的独立质询原件') && prompt.includes(`${priorSpecRel}#L5`) && !prompt.includes('记录入口的前序定义'));
            assert(JSON.stringify(guard.material).includes(`${priorSpecRel}#L5`) && !JSON.stringify(guard.material).includes('记录入口的前序定义'));
            assert(guard.pre.entries.some(entry => entry.path === priorSpecRel));
          }
          const control = ensureRunControl(runDir, manifest.run_id);
          const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch,
            { kind: 'session', owner_id: 'repair-questioning-test', lease_ms: 60_000 });
          assert(owner.ok);
          try {
            const runtime = new GoalPhaseRuntime({ executor: { async execute(context) {
              assert.equal(context.executionRole, 'verifier');
              const items = ledgerQuestioningFixture().items.map(item => repeatQuestioning && item.scope_ref === 'view:logical'
                ? { ...item, provenance: 'independent_readonly_questioning:previous-i18' } : item);
              return { phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-repair-questioning',
                status: 'passed', readonly_enforced: true, details: JSON.stringify({ items }) };
            } } });
            return await runtime.invokeDesignOwner(manifest, f.root, frameworkRoot, owner.token, role, prompt, guard, emit);
          } finally { releaseRunOwner(runDir, owner.token); }
        }
        const phase = `design-repair-${role}`, invokeId = `${phase}-i${calls.length}`;
        fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
        emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
        const blueprint = read(draft);
        const submitted = JSON.parse(fs.readFileSync(batch, 'utf8')) as ChangeUnitCandidateInput[];
        const unit = submitted.find(item => item.artifact.change_unit_id === ownerId)!.artifact;
        assert(prompt.includes('--pending-decomposition'));
        const view = blueprint.design_views.find((row: Document) => row.view_id === 'development');
        view.purpose = purpose;
        if (calls.length === 1) view.nodes.push({ ...view.nodes[0], node_id: target.id, delta: 'Add accepted ledger resources.' });
        if (introduceCollision && calls.length === 1) blueprint.contracts.push(structuredClone(blueprint.contracts[0]));
        if (introduceCollision && calls.length === 2) {
          assert.match(prompt, /blueprint_address_duplicate.*\.contracts\[0\]\.contract_id.*\.contracts\[\d+\]\.contract_id/);
          assert(prompt.includes('再交独立质询重新核签'));
          assert.equal(guard?.evaluation?.completed, true);
          blueprint.contracts.pop();
        }
        write(draft, blueprint);
        if (calls.length === 1) unit.design_refs.push({ ...unit.component_blueprint_ref, target });
        fs.writeFileSync(batch, JSON.stringify(submitted));
        emit({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0 });
        return { started: true, ok: true, invokeId, detail: 'controlled execution' };
      },
    };
    const result = await runUnattendedDesignRepair(input);
    if (repeatQuestioning) {
      assert.deepEqual(calls, ['author', 'questioning', 'questioning']);
      assert.equal(result.outcome, 'waiting');
      assert.match(result.reason, /^no_progress_guard:[\s\S]*blueprint_provenance_missing/);
      assert.equal(loadCanonicalBlueprint(f.root, feature).artifactSha256, current.artifact_sha256);
      return;
    }
    assert(result.outcome === 'published' && result.recovered, JSON.stringify(result));
    const expectedRepair = introduceCollision ? ['author', 'author', 'questioning'] : ['author', 'questioning'];
    assert.deepEqual(calls, expectedRepair);
    const staged = JSON.parse(fs.readFileSync(pendingFile, 'utf8')) as ChangeUnitCandidateInput[];
    const claimant = staged.find(item => item.artifact.change_unit_id === ownerId)!.artifact;
    assert.equal(claimant.design_refs.length, count);
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
    const state = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(state.kind, 'decompose');
    let failure: unknown;
    try { acceptChangeUnitDecomposition(f.root, feature, staged); } catch (error) { failure = error; }
    assert(failure instanceof ChangeUnitCandidateRejected && failure.message.includes(target.id), String(failure));
    assert.equal(initialDesignCandidateRejection(state, failure, feature).kind, 'decompose');

    const userText = '原需求见 requirements/ledger.md。第一批只交付刷新契约，通过后再交付消费方。不得修改旧导出入口。';
    const nativeHome = path.join(f.root, '.native');
    process.env.CLAUDE_CONFIG_DIR = nativeHome;
    const session = 'first-claim-native', sessionFile = path.join(nativeHome, 'projects/repair', session + '.jsonl');
    fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
    fs.writeFileSync(sessionFile, JSON.stringify({ type: 'user', uuid: session, cwd: f.root, sessionId: session,
      timestamp: new Date().toISOString(), message: { role: 'user', content: userText } }) + '\n');
    const options = initialDesignRequestOptions(f.root, frameworkRoot, manifest);
    const request = prepareDesignRequest({ ...options, sessionRef: sessionFile + '#' + session });
    assert.equal(request.intake?.user.text, userText);
    activeLock.release?.();
    activeLock.release = undefined;
    const phases: string[] = [];
    const reviewed = fs.readFileSync(f.blueprintFile);
    await withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({
      args: ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
      executor: { async execute(context) {
        phases.push(context.phase);
        if (context.phase === 'initial-design-questioning') {
          assert.equal(phases.filter(phase => phase === 'initial-design-questioning').length, 1,
            'decomposition correction must not repeat a current independent questioning');
          assert.equal(context.executionRole, 'verifier');
          const { items } = ledgerQuestioningFixture();
          return { status: 'passed', phase: context.phase, details: JSON.stringify({ items }),
            readonly_enforced: true, exitCode: 0, stdout: '', stderr: '', command: 'controlled-independent-questioning' };
        }
        if (context.phase === 'initial-design-decomposition') {
          assert.equal(context.executionRole, 'author');
          const prompt = context.instruction ?? '';
          assert(prompt.includes(requirement) && prompt.includes(userText), prompt);
          assert(prompt.includes(target.id) && prompt.includes('先尝试用一个 CU'), prompt);
          assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
          claimant.design_refs.push({ ...claimant.component_blueprint_ref, target });
          fs.writeFileSync(pendingFile, JSON.stringify(staged));
          return { status: 'passed', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-decomposition-return' };
        }
        assert.match(context.phase, /^initial-design-scope-/);
        return { status: 'waiting', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-scope-boundary' };
      } },
    }).run());
    assert(phases.includes('initial-design-decomposition') && !phases.includes('initial-design-author'), phases.join(','));
    assert(phases.filter(phase => phase === 'initial-design-questioning').length <= 1, phases.join(','));
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, staged.length);
    assert(!fs.existsSync(pendingFile), 'runtime must consume the successfully accepted correction');
    const canonical = loadCanonicalChangeUnit(f.root, feature, ownerId);
    assert.equal(asChangeUnitArtifact(canonical.changeUnit).design_refs.length, count + 1);
    assert.deepEqual(calls, expectedRepair);
  } finally {
    activeLock.release?.();
    if (priorHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorHome;
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

async function sameScopeQuestioningFeedback(): Promise<void> {
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  for (const finding of ['design-field', 'acceptance-field', 'different-method', 'reordered-method', 'same'] as const) {
    const methodsCase = finding === 'different-method' || finding === 'reordered-method';
    const newFinding = finding !== 'same' && finding !== 'reordered-method';
    const f = fixture(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'same-scope-questioning-'))));
    const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
    try {
      clearFrameworkConfigCache();
      for (const unit of enumerateCanonicalChangeUnits(f.root, feature)) fs.unlinkSync(unit.canonicalPath);
      const blueprint = read(f.blueprintFile);
      delete blueprint.review_summary.questioning;
      write(f.blueprintFile, blueprint);
      const items = ledgerQuestioningFixture().items;
      const scope = 'view:development';
      const development = blueprint.design_views.findIndex((view: Document) => view.view_id === 'development');
      const logical = blueprint.design_views.findIndex((view: Document) => view.view_id === 'logical');
      const relative = path.relative(f.root, f.blueprintFile).replace(/\\/g, '/');
      const acceptance = `#/design_views/${logical}/nodes/0/acceptance/criteria/0`;
      const targetState = `#/design_views/${development}/nodes/0/target_state`;
      const method = `#/design_views/${logical}/nodes/0/contracts/interfaces/0/methods`;
      const qualifiedAcceptance = blueprintAcceptanceAddress('view:logical/node:ledger-domain', 'criteria', 'AC-1');
      if (methodsCase) {
        blueprint.design_views[logical].nodes[0].contracts.interfaces = [{ class: 'LedgerFeature', file: 'src/ledger/LedgerFeature.ets', methods: [
          { name: 'readBalance', params: [], return: 'unknown' }, { name: 'countEntries', params: [], return: 'unknown' },
        ] }];
        write(f.blueprintFile, blueprint);
      }
      const originalTarget = methodsCase ? `${method}/0/return` : finding === 'acceptance-field' ? `${acceptance}/expected_result` : 'acceptance:AC-1';
      const reviewedTarget = methodsCase ? `${relative}${method}/1/return`
        : finding === 'acceptance-field' ? `${relative}${acceptance}/verification_steps` : relative + acceptance;
      const newProblem = methodsCase ? 'readBalance 已修，countEntries 仍缺少明确的返回类型。'
        : finding === 'acceptance-field' ? '已补状态读回断言；验收步骤遗漏第二次刷新。' : '已补状态读回断言；启动时的默认投影仍然缺失。';
      const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'same-scope-original', adapter: 'codex', requirement,
        requirement_source_files: ['requirements/ledger.md'], initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
      }, { projectRoot: f.root });
      const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
      const calls: string[] = [];
      let authorCalls = 0, questioningCalls = 0;
      const args = ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'];
      const result = await withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({ args, executor: { async execute(context) {
        calls.push(context.phase);
        assert.equal(context.runId, manifest.run_id);
        const result = { phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-questioning-feedback' };
        if (context.phase === 'initial-design-questioning') {
          assert.equal(context.executionRole, 'verifier');
          assert(++questioningCalls <= 2, calls.join(','));
          const second = questioningCalls === 2;
          const round = items.map(item => item.scope_ref === scope ? { ...item, disposition: 'blocker',
            question: second ? '是否覆盖修法涉及的实际结果？' : '刷新后的结果能否观察？',
            answer: second && newFinding ? newProblem
              : second ? '改写意见：验证动作需要实际读回最新状态。' : '只检查刷新动作，必须证明它读回最新状态。',
            verification_refs: [second ? reviewedTarget : originalTarget, ...(methodsCase ? ['acceptance:AC-1'] : [])],
            evidence_refs: [second ? 'requirements/ledger.md#L2' : 'requirements/ledger.md#L1',
              ...(second && finding === 'design-field' ? [relative + targetState] : []),
              ...(second && finding === 'same' ? [qualifiedAcceptance, relative + acceptance] : [])],
          } : item.scope_ref === 'view:logical' && second ? { ...item, answer: '建议后续再补充文字。', verification_refs: [targetState] } : item);
          return { ...result, status: 'passed', readonly_enforced: true, details: JSON.stringify({ items: round }) };
        }
        assert.equal(context.phase, 'initial-design-author', calls.join(','));
        assert.equal(context.executionRole, 'author');
        assert(++authorCalls <= (newFinding ? 2 : 1), calls.join(','));
        if (authorCalls === 2) {
          assert(context.instruction?.includes(newProblem));
          return { ...result, status: 'waiting', details: 'fixture boundary after second author dispatch' };
        }
        const updated = read(f.blueprintFile);
        const authorNode = updated.design_views[logical].nodes[0];
        if (finding === 'reordered-method') authorNode.contracts.interfaces[0].methods.reverse();
        else if (finding === 'different-method') authorNode.contracts.interfaces[0].methods[0].return = 'number';
        else authorNode.acceptance.criteria[0].expected_result = 'Read back the refreshed ledger projection after the refresh action.';
        write(f.blueprintFile, updated);
        return { ...result, status: 'passed' };
      } } }).run());
      const events = fs.readFileSync(path.join(path.dirname(born.manifestPath), 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.deepEqual(calls, ['initial-design-questioning', 'initial-design-author', 'initial-design-questioning',
        ...(newFinding ? ['initial-design-author'] : [])], JSON.stringify({ finding, result, calls, end: events.at(-1) }));
      if (!newFinding) {
        assert.equal(events.at(-1).halt_reason, 'no_progress_guard', JSON.stringify({ finding, calls, end: events.at(-1) }));
      }
    } finally {
      if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
      clearFrameworkConfigCache();
      assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  }
}

async function acceptSameRevisionAuthorCandidate(mode: 'proven' | 'unproven'): Promise<void> {
  const f = fixture(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'candidate-author-basis-'))));
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const candidateFile = path.join(path.dirname(f.blueprintFile), 'change-unit-candidates.json');
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
  try {
    clearFrameworkConfigCache();
    const blueprint = read(f.blueprintFile);
    const items = ledgerQuestioningFixture().items;
    const logical = blueprint.design_views.findIndex((view: Document) => view.view_id === 'logical');
    const relative = path.relative(f.root, f.blueprintFile).replace(/\\/g, '/');
    const criterion = `${relative}#/design_views/${logical}/nodes/0/acceptance/criteria/0`;
    const { change_unit_ref: _identity, ...mapping } = planContracts(f).change_unit;
    const candidates: ChangeUnitCandidateInput[] = enumerateCanonicalChangeUnits(f.root, feature).map(unit => {
      const artifact = asChangeUnitArtifact(unit.changeUnit);
      fs.unlinkSync(unit.canonicalPath);
      const providerId = 'author-candidate-fixture';
      artifact.provenance.extraction_method = providerId;
      return { providerId, artifact, ...(unit.canonicalPath === f.cuFile ? { construction_mapping: mapping } : {}) };
    });
    delete blueprint.review_summary.questioning;
    write(f.blueprintFile, blueprint);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'candidate-author-basis', adapter: 'codex', requirement, budget: { max_total_turns: 5, wall_clock_minutes: 1 },
      requirement_source_files: ['requirements/ledger.md'], initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
    }, { projectRoot: f.root });
    createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const phases: string[] = [];
    let basisSha: string | undefined;
    await withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({
      args: ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
      executor: { async execute(context) {
        const prior = phases.length;
        phases.push(context.phase);
        const result = { phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-candidate-author-basis' };
        if (context.phase === 'initial-design-questioning') {
          assert.equal(context.executionRole, 'verifier');
          const round = prior === 0 ? items.map(item => item.scope_ref === 'view:logical' ? { ...item, disposition: 'blocker',
            question: '刷新后的值可以观测吗？', answer: '验收未说明如何读回刷新后的值。', verification_refs: [criterion],
            evidence_refs: ['requirements/ledger.md#L1'] } : item) : items;
          return { ...result, status: 'passed', readonly_enforced: true, details: JSON.stringify({ items: round }) };
        }
        if (context.phase === 'initial-design-author' && prior === 1) {
          assert.equal(context.executionRole, 'author');
          const updated = read(f.blueprintFile);
          updated.design_views[logical].nodes[0].acceptance.criteria[0].expected_result = '读回刷新后的最新账目数据。';
          fs.writeFileSync(f.blueprintFile, '# Design author handback\n' + YAML.stringify(updated));
          const source = loadCanonicalBlueprint(f.root, feature);
          basisSha = source.artifactSha256;
          const identity = currentBlueprintIdentity(source);
          if (mode === 'unproven') identity.artifact_sha256 = `sha256:${'e'.repeat(64)}`;
          for (const candidate of candidates) {
            for (const pointer of blueprintIdentityPointers(candidate.artifact as unknown as Document)) Object.assign(pointer!, identity);
            for (const row of candidate.construction_mapping?.design_ref_mappings ?? []) Object.assign(row.design_ref, identity);
          }
          fs.writeFileSync(candidateFile, JSON.stringify(candidates));
          return { ...result, status: 'passed' };
        }
        if (mode === 'unproven' && context.phase === 'initial-design-decomposition') {
          assert.equal(context.executionRole, 'author');
          assert.match(context.instruction ?? '', /欠缺与本批候选一致的真实作者交回/);
          assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
        }
        return { ...result, status: 'waiting', details: 'fixture dispatch boundary' };
      } },
    }).run());
    assert.deepEqual(phases, ['initial-design-questioning', 'initial-design-author', 'initial-design-questioning',
      ...(mode === 'unproven' ? ['initial-design-decomposition'] : [])]);
    if (mode === 'unproven') {
      assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
      assert(fs.existsSync(candidateFile));
      return;
    }
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, candidates.length);
    assert(!fs.existsSync(candidateFile));
    const current = loadCanonicalBlueprint(f.root, feature);
    const unit = loadCanonicalChangeUnit(f.root, feature, 'ledger-refresh');
    const contracts = read(resolveFeatureArtifact(f.root, f.feature, 'contracts.yaml').actualPath);
    assert.notEqual(current.artifactSha256, basisSha);
    assert.equal(asChangeUnitArtifact(unit.changeUnit).component_blueprint_ref.artifact_sha256, current.artifactSha256);
    assert.equal(contracts.change_unit.change_unit_ref.artifact_sha256, unit.artifactSha256);
  } finally {
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

function ambiguousQuestioningTargets(): void {
  const blueprint = { blueprint_id: 'typed-targets', design_views: [{ view_id: 'development', nodes: [{ node_id: 'ledger',
    contracts: { interfaces: [{ class: 'Ledger', methods: [{ name: 'load' }, { name: 'load' }] }],
      data_models: [{ name: 'LedgerEntry', fields: [{ name: 'entryId' }, { name: 'balance' }] }] },
    acceptance: { criteria: [{ id: 'AC-1', verification_steps: ['load', 'read'] }] },
  }] }] };
  const root = os.tmpdir(), file = path.join(root, 'component-blueprint.yaml');
  const node = '#/design_views/0/nodes/0';
  const refs = (pointer: string) => {
    const blocker = { scope_ref: 'view:development', disposition: 'blocker', verification_refs: [node + pointer] };
    return questioningRepairTargets(blueprint, root, file, [blocker]).get(blocker);
  };
  const methods = '/contracts/interfaces/0/methods';
  assert.deepEqual(refs(`${methods}/0`), refs(methods));
  assert.deepEqual(refs(`${methods}/1`), refs(methods));
  assert.deepEqual(refs(`${methods}/731`), []);
  const steps = '/acceptance/criteria/0/verification_steps';
  assert.deepEqual(refs(`${steps}/0`), refs(steps));
  assert.deepEqual(refs(`${steps}/1`), refs(steps));
  const fields = '/contracts/data_models/0/fields';
  assert.notDeepEqual(refs(`${fields}/0`), refs(`${fields}/1`));
}

async function duplicateContractReturnsToAuthor(): Promise<void> {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
  try {
    const blueprint = read(f.blueprintFile);
    const contract = blueprint.contracts[0];
    const duplicateIndex = blueprint.contracts.length;
    const originalQuestioning = ledgerQuestioningFixture();
    blueprint.contracts.push(structuredClone(contract));
    write(f.blueprintFile, blueprint);
    const validation = { projectRoot: f.root, canonicalPath: f.blueprintFile };
    const collision = validateComponentBlueprint(blueprint, validation).find(issue => issue.evidence?.includes(`${feature}/contract:${contract.contract_id}`));
    assert(collision && collision.message.includes('$.contracts[0].contract_id') && collision.message.includes(`$.contracts[${duplicateIndex}].contract_id`));
    const admission = writeBackAdmission(blueprint, validation);
    assert.equal(admission.status, 'blocker');
    assert.equal(admission.contracts_ready, false);
    assert.equal(admission.design_refs_ready, false);
    const loaded = loadCanonicalBlueprint(f.root, feature);
    assert.throws(() => resolveComponentBlueprintRef(f.root, { artifact: 'component-blueprint@1', blueprint_id: feature,
      component_id: blueprint.component_id, ...currentBlueprintIdentity(loaded),
      target: { kind: 'contract', id: contract.contract_id } }, loaded), /blueprint_address_duplicate/);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'duplicate-contract-author', adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'], initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
    }, { projectRoot: f.root });
    const bound = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(bound.kind, 'author');
    assert(bound.designRepair?.brief.items.some(item => item.basis.includes(collision.message)));
    for (const unit of enumerateCanonicalChangeUnits(f.root, feature)) fs.unlinkSync(unit.canonicalPath);
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const phases: string[] = [];
    await withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({
      args: ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
      executor: { async execute(context) {
        phases.push(context.phase);
        const result = { phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-duplicate-contract' };
        const current = read(f.blueprintFile);
        if (context.phase === 'initial-design-author') {
          assert.equal(context.executionRole, 'author');
          assert(context.instruction?.includes(collision.message));
          assert.deepEqual(current.contracts[duplicateIndex], current.contracts[0]);
          current.contracts.splice(duplicateIndex, 1);
          write(f.blueprintFile, current);
          return { ...result, status: 'passed' };
        }
        if (context.phase === 'initial-design-questioning') {
          assert.equal(context.executionRole, 'verifier');
          assert.equal(current.contracts.length, duplicateIndex);
          return { ...result, status: 'passed', readonly_enforced: true, details: JSON.stringify({ items: originalQuestioning.items }) };
        }
        return { ...result, status: 'waiting', details: 'fixture dispatch boundary' };
      } },
    }).run());
    assert.deepEqual(phases, ['initial-design-author', 'initial-design-questioning', 'initial-design-decomposition'], fs.readFileSync(born.eventsPath, 'utf8').trimEnd().split('\n').at(-1));
    assert.equal(read(f.blueprintFile).review_summary.admission.status, 'pass');
  } finally {
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

const questioningRecoveryModes = ['fixed', 'unchanged', 'partial', 'partial-full', 'orphan', 'orphan-reword', 'revision-fixed', 'revision-repeat', 'denial', 'denial-empty-question'] as const;

function publishedQuestioningOfflineConsumption(): void {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  try {
    const cu = fs.readFileSync(f.cuFile);
    for (const unit of enumerateCanonicalChangeUnits(f.root, feature)) fs.unlinkSync(unit.canonicalPath);
    const doc = read(f.blueprintFile);
    delete doc.review_summary.questioning;
    write(f.blueprintFile, doc);
    const reportDir = path.join(f.root, 'doc/reports/request/direct-ledger/component-design');
    const requestFile = path.join(reportDir, 'request.json');
    const original = path.join(reportDir, 'provider-original.json');
    const design_target = path.relative(f.root, f.blueprintFile).replace(/\\/g, '/');
    const request = { phase: 'component-design', design_target };
    fs.mkdirSync(reportDir, { recursive: true });
    fs.writeFileSync(requestFile, JSON.stringify(request));
    const envelope = ledgerQuestioningFixture();
    const row = envelope.items.find(item => item.scope_ref === 'view:logical')!;
    row.answer += '\n施工交接 acceptance:AC-1：本地有账目，刷新后读取实际新值。\n施工交接 acceptance:AC-1：重复刷新时核对通知只发一次。'
      + '\n施工交接 acceptance:AC-9：不应接纳的悬空提醒。';
    row.verification_refs.push('acceptance:AC-1');
    const bytes = Buffer.from(JSON.stringify(envelope) + '\n');
    const prepared = { reportDir, requestFile, sourceRefs: [], currentScopeItems: currentScopeItems(doc) };
    assert(checkCanonicalComponentBlueprint(f.root, feature).issues.some(issue => issue.id === 'blueprint_questioning_provider_missing'));
    const draftBytes = fs.readFileSync(f.blueprintFile);
    fs.writeFileSync(original, JSON.stringify({ ...envelope, isolated_context: false }));
    assert(publishDirectDesignQuestioning(f.root, feature, path.relative(f.root, original), prepared, request)
      .some(issue => issue.id === 'blueprint_questioning_not_independent'));
    assert(fs.readFileSync(f.blueprintFile).equals(draftBytes));
    fs.writeFileSync(original, bytes);
    assert.deepEqual(publishDirectDesignQuestioning(f.root, feature, path.relative(f.root, original), prepared, request), []);
    assert(fs.readFileSync(original).equals(bytes));
    const checked = checkCanonicalComponentBlueprint(f.root, feature);
    assert(!checked.issues.some(issue => issue.severity === 'BLOCKER'), JSON.stringify(checked.issues));
    const summary = read(f.blueprintFile).review_summary.questioning;
    assert.equal(summary.items, undefined);
    assert.equal(summary.path, path.relative(f.root, original).replace(/\\/g, '/'));
    assert.equal(summary.handoff.length, 2);
    const canonicalBytes = fs.readFileSync(f.blueprintFile);
    fs.writeFileSync(f.cuFile, cu);
    f.bind();
    const cuBytes = fs.readFileSync(f.cuFile);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'office-ledger', adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const observe = () => {
      const checks = checkCanonicalComponentBlueprint(f.root, feature).issues.filter(issue => issue.severity === 'BLOCKER');
      assert.deepEqual(checks, []);
      const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(f.root, feature, 'ledger-refresh').changeUnit);
      assert.equal(resolveComponentBlueprintRef(f.root, unit.component_blueprint_ref).ref.artifact_sha256,
        loadCanonicalBlueprint(f.root, feature).artifactSha256);
      const acceptance = deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'acceptance');
      const contracts = deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'contracts');
      const reminders = changeUnitQuestioningPlanHandoff(f.root, f.feature);
      assert.equal(acceptance.state, 'resolved', acceptance.detail);
      assert.equal(contracts.state, 'resolved', contracts.detail);
      assert(acceptance.artifacts?.['acceptance@1'] && contracts.artifacts?.['contracts@1'] && contracts.artifacts?.['use-cases@1']);
      assert(reminders.some(line => line.includes('读取实际新值')) && reminders.some(line => line.includes('通知只发一次')));
      const completion = readInitialDesignCompletionDisposition({ projectRoot: f.root, frameworkRoot, manifest });
      assert(!completion.completionBlocking.some(problem => problem.id.includes('questioning') || problem.id.includes('blueprint_admission')));
      return { acceptance: acceptance.artifacts, contracts: contracts.artifacts, reminders, completion };
    };
    createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const available = observe();
    fs.appendFileSync(original, '\n');
    assert(checkCanonicalComponentBlueprint(f.root, feature).issues.some(issue => issue.message.includes('原件字节与发布摘要不同')));
    assert.deepEqual(changeUnitQuestioningPlanHandoff(f.root, f.feature), []);
    fs.unlinkSync(original);
    fs.unlinkSync(requestFile);
    fs.rmSync(path.join(path.dirname(path.dirname(f.blueprintFile)), 'goal-runs'), { recursive: true, force: true });
    assert.deepEqual(observe(), available);
    assert(fs.readFileSync(f.blueprintFile).equals(canonicalBytes));
    assert(fs.readFileSync(f.cuFile).equals(cuBytes));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
    clearFrameworkConfigCache();
  }
}

async function recoverQuestioningValidation(mode: typeof questioningRecoveryModes[number]): Promise<void> {
  const host = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  try {
    clearFrameworkConfigCache();
    seedLedgerQuestioningInput(host.root);
    const original = read(host.blueprintFile);
    const items = ledgerQuestioningFixture().items;
    delete original.review_summary.questioning;
    write(host.blueprintFile, original);
    for (const unit of enumerateCanonicalChangeUnits(host.root, feature)) fs.unlinkSync(unit.canonicalPath);
    // The exact invalid value in the December 3 i18 view:logical row.
    const provenance = 'independent_readonly_questioning:doc/features/bc-openCard-2/blueprint/component-blueprint.yaml@revision-1';
    const required = mandatoryQuestioningScopes(original);
    const bad = items.filter(item => required.includes(item.scope_ref)).map(item => ({ ...item, provenance }));
    const logical = items.find(item => item.scope_ref === 'view:logical')!;
    const revision = mode === 'revision-fixed' || mode === 'revision-repeat';
    const revisionIssue = /component_blueprint_schema_invalid[\s\S]*items\[\d+\]\.provenance\.source_ref[\s\S]*类型不符：期望 string，实际 integer/;
    const retained = items.find(item => item.scope_ref === 'view:runtime')!;
    const retainedAnswer = '上一轮核对通过的运行时结论。';
    const orphan = { ...logical, question_id: undefined, scope_ref: 'view:unknown', question: '没有绑定的质询行' };
    const rewordedOrphan = { ...orphan, question: '质询行没有绑定范围' };
    const wrongKind = { ...logical, question_id: undefined, scope_kind: 'flow' };
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'questioning-validation', adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'], budget: { max_total_turns: 8, wall_clock_minutes: 1 },
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] },
    }, { projectRoot: host.root });
    createGoalRun({ projectRoot: host.root, manifest, chain: [] });
    const runDir = path.join(host.root, manifest.report_dir);
    const phases: string[] = [];
    let questionings = 0;
    await withRuntimeTest({ root: host.root }, () => new GoalPhaseRuntime({
      args: ['--project-root', host.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
      executor: { async execute(context) {
        phases.push(context.phase);
        const result = { phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-questioning-validation' };
        if (context.phase !== 'initial-design-questioning') {
          return { ...result, status: 'waiting', details: 'fixture dispatch boundary' };
        }
        assert.equal(context.executionRole, 'verifier');
        const round = ++questionings;
        assert(round <= 3, phases.join(','));
        const instruction = context.instruction ?? '';
        const scopes = readSignedQuestioningScopes(context.workInput?.material.segments);
        assert(scopes);
        assert.match(instruction, /provenance 必须是 JSON 对象，必填 source_ref \/ evidence_strength；/);
        if (round > 1) {
          const checker = JSON.parse(fs.readFileSync(path.join(runDir, 'phases', context.phase, context.attemptId, 'checker-result.json'), 'utf8'));
          assert(fs.existsSync(checker.questioning_original));
          if (mode === 'orphan' || mode === 'orphan-reword') {
            assert.equal(scopes.size, 0);
            assert.match(instruction, /blueprint_questioning_scope_invalid[\s\S]*items\[\d+\]\.scope_ref[\s\S]*view:unknown/);
            if (round === 2) assert(instruction.includes(orphan.question));
          } else if (revision && round === 3) {
            assert.deepEqual([...scopes.keys()], [logical.scope_ref]);
            const errors = checker.issues.filter((issue: Document) => issue.path.startsWith('$.items'));
            assert.equal(errors.length, 1);
            assert.equal(errors[0].scope_ref, logical.scope_ref);
            assert.match(instruction, revisionIssue);
          } else {
            const errors = checker.issues.filter((issue: Document) => issue.id === 'blueprint_provenance_missing');
            assert.equal(errors.length, round === 2 ? bad.length : 1);
            assert(errors.every((issue: Document) => issue.path.endsWith('.provenance') && issue.message === 'provenance 必须是对象。'
              && scopes.has(issue.scope_ref)));
            assert.match(instruction, /blueprint_provenance_missing[\s\S]*items\[\d+\]\.provenance[\s\S]*provenance 必须是对象。/);
            if (round === 3) assert.deepEqual([...scopes.keys()], [logical.scope_ref]);
          }
        }
        let returned: Document[] = items;
        if (mode === 'orphan-reword') returned = round === 1 ? [...items, orphan] : [rewordedOrphan];
        else if (round === 1) returned = mode === 'orphan' ? [...items, orphan, wrongKind] : bad;
        else if (mode === 'unchanged') returned = bad;
        else if (mode === 'orphan') returned = [];
        else if (revision) {
          const updated = { ...logical, provenance: { ...logical.provenance,
            source_ref: round === 3 && mode === 'revision-fixed' ? logical.provenance.source_ref : 1 } };
          returned = round === 2 ? items.map(item => item === logical ? updated : item) : [updated];
        }
        else if (mode === 'partial') returned = round === 2 ? items.map(item => item === logical ? { ...item, provenance } : item) : [logical];
        else if (mode === 'partial-full') returned = items.map(item => {
          if (round === 2 && item === logical) return { ...item, provenance };
          if (item === retained) return { ...item, answer: round === 2 ? retainedAnswer : '本轮未签发的额外回答。' };
          return item;
        });
        else if (mode === 'denial' || mode === 'denial-empty-question') returned = [...items.map(item => item === logical ? { ...item, disposition: 'blocker',
          question: mode === 'denial' ? '验收未证明读回刷新后的值。' : '',
          answer: mode === 'denial' ? undefined : '验收未证明读回刷新后的值。', verification_refs: ['acceptance:AC-1'],
          evidence_refs: ['requirements/ledger.md#L1'] } : item), wrongKind];
        return { ...result, status: 'passed', readonly_enforced: true, details: JSON.stringify({ items: returned }) };
      } },
    }).run());
    const events = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
    const last = events.at(-1);
    assert.equal(last.type, 'run_end');
    if (mode === 'unchanged' || mode === 'orphan-reword' || mode === 'revision-repeat') {
      assert.deepEqual(phases, Array(mode === 'revision-repeat' ? 3 : 2).fill('initial-design-questioning'));
      assert.equal(last.halt_reason, 'no_progress_guard');
      assert.match(last.halt_guidance, /同一蓝图及相关输入仍出现同组错误/);
      if (mode === 'orphan-reword') assert.match(last.halt_guidance, /blueprint_questioning_scope_invalid[\s\S]*质询行没有绑定范围/);
      else if (mode === 'revision-repeat') assert.match(last.halt_guidance, revisionIssue);
      else assert.match(last.halt_guidance, /blueprint_provenance_missing/);
    } else if (mode === 'denial' || mode === 'denial-empty-question') {
      assert.deepEqual(phases, ['initial-design-questioning', 'initial-design-questioning', 'initial-design-author']);
    } else {
      assert.deepEqual(phases, [...Array(mode === 'partial' || mode === 'partial-full' || revision ? 3 : 2)
        .fill('initial-design-questioning'), 'initial-design-decomposition']);
      const checked = read(host.blueprintFile);
      assert.equal(checked.review_summary.admission.status, 'pass');
      assert.equal(checked.review_summary.questioning.items, undefined, '发布 YAML 不带答卷条目');
      assert.match(checked.review_summary.questioning.path, /initial-design-questioning-i\d+\/questioning-output\.json$/);
      assert.match(checked.review_summary.questioning.sha256, /^[a-f0-9]{64}$/);
      const merged = readPublishedBlueprintQuestioning(host.root, checked, host.blueprintFile);
      assert.deepEqual(merged.issues, []);
      const mergedItems = merged.result?.items as Document[];
      assert.equal(mergedItems.length, mode === 'orphan' ? items.length : required.length, '局部重签只采本轮签发的范围');
      if (revision) assert.equal(mergedItems.find(item => item.scope_ref === logical.scope_ref)!.provenance.source_ref, logical.provenance.source_ref);
      if (mode === 'partial-full') {
        const answer = mergedItems.find(item => item.scope_ref === retained.scope_ref)!;
        assert.equal(answer.answer, retainedAnswer);
        assert.match(answer.review_original.path, /initial-design-questioning-i2\/questioning-output\.json$/);
        const middle = path.dirname(path.join(host.root, answer.review_original.path));
        const latest = path.join(host.root, checked.review_summary.questioning.path);
        assert(fs.existsSync(path.join(path.dirname(middle), 'initial-design-questioning-i1', 'questioning-output.json')) && fs.existsSync(latest));
        const published = fs.readFileSync(host.blueprintFile);
        const preimage = path.join(path.dirname(latest), 'blueprint-before.yaml');
        const preimageBytes = fs.readFileSync(preimage);
        fs.appendFileSync(preimage, '\n# 第三轮前像的原字节已经变化\n');
        assert(checkCanonicalComponentBlueprint(host.root, feature).issues.some(issue => issue.message.includes('原件缺同版设计前像')));
        fs.writeFileSync(preimage, preimageBytes);
        fs.rmSync(middle, { recursive: true });
        assert.deepEqual(checkCanonicalComponentBlueprint(host.root, feature).issues.filter(issue => issue.severity === 'BLOCKER'), []);
        const draft = validateComponentBlueprint(checked, { projectRoot: host.root, canonicalPath: host.blueprintFile });
        assert(draft.some(issue => issue.id === 'blueprint_questioning_provider_missing'), '同一已发布字段不能替草稿签发');
        fs.appendFileSync(latest, '\n');
        assert(checkCanonicalComponentBlueprint(host.root, feature).issues.some(issue => issue.message.includes('原件字节与发布摘要不同')));
        assert(fs.readFileSync(host.blueprintFile).equals(published));
      }
    }
  } finally {
    fs.rmSync(host.root, { recursive: true, force: true });
    clearFrameworkConfigCache();
  }
}

export function getCases() { return [
  { name: 'published questioning: direct provider, four offline consumers, exact bytes and bound CU', run: publishedQuestioningOfflineConsumption },
  ...questioningRecoveryModes.map(mode => ({
    name: `bc-openCard-2 i18 structured questioning recovery: ${mode}`, run: () => recoverQuestioningValidation(mode),
  })),
  { name: '523706 duplicate canonical contract blocks admission and the signed author repairs it before questioning', run: duplicateContractReturnsToAuthor },
  { name: 'signed refusal follows the current machine authority field without an owner word and rechecks conflicts', run: signedMachineAuthorityReview },
  ...(['published', 'declined', 'configuration evidence'] as const).map(mode => ({ name: `signed child design handoff returns ${mode} through the original request and fingerprint`,
    run: () => signedChildDesignHandoff(mode) })),
  ...questioningRecoveryCases(),
  ...questioningRealReplayCases(),
  { name: 'same scope independent blocker reaches the original author only when its verified target changes', run: sameScopeQuestioningFeedback },
  { name: 'questioning targets resolve named DTO fields and use the parent for ambiguous or unnamed array members', run: ambiguousQuestioningTargets },
  { name: 'a18 questioning rebinds changed signed source in the same repair session without dispatching an author', run: rebindQuestioningAfterSignedDrift },
  ...(['process', 'session', 'net-change', 'uncovered', 'binding-drift', 'post-handback-drift'] as const)
    .map(mode => ({ name: `opening card bound revision and author write recovery: ${mode}`, run: () => boundBlueprintWriteRecovery(mode) })),
  ...(['own-words', 'wrong-id', 'two-in-one', 'same-scope', 'no-evidence', 'blank-evidence', 'unsigned', 'changed-reason', 'session-return', 'foreign-blocker', 'bad-quote', 'format-repaired', 'format-repeat'] as const)
    .map(mode => ({ name: `design decline questioning binds the current candidate: ${mode}`, run: () => designDeclineQuestioning(mode) })),
  { name: 'P2 initial design machine preparation preserves original Q and reports current full disposition', run: initialMachinePreparation },
  { name: 'root accepts a same-revision candidate from the signed author handback after independent questioning', run: () => acceptSameRevisionAuthorCandidate('proven') },
  { name: 'root sends a same-revision candidate with no proven author basis back to decomposition', run: () => acceptSameRevisionAuthorCandidate('unproven') },
  { name: 'e2a4145e Q admission requires completed clean originals and unchanged author candidates', run: questioningReuseProof },
  { name: 'b42e13ad signed future questioning decision reuses unchanged evidence and reopens only on new facts', run: parkedQuestioningDecisionReuse },
  { name: '9f6c2e41 repair candidate sets use actual transaction authority and reject canonical foreign CU and product writes', run: candidateWriteContract },
  { name: '9f54a0c7 first pending CU claim follows blueprint repair publication through original decomposition', run: initialCandidateClaimAfterRepair },
  { name: 'design repair questioning pauses after the same signed validation feedback returns unchanged', run: () => initialCandidateClaimAfterRepair(false, true) },
  { name: '523706 design repair sends an introduced authority collision back to the writer before questioning and decomposition', run: () => initialCandidateClaimAfterRepair(true) },
  { name: 'd18f6c42 machine admission preserves old IDs real gaps and public Q without false admission', run: machineAdmissionCompatibility },
  { name: 'd18f6c42 actual candidate comparison ignores machine metadata and preserves known missing files', run: actualWorkComparison },
]; }
export async function runAll() {
  const results: UnitCaseResult[] = [];
  for (const test of getCases()) {
    const endUnitCase = beginUnitCase(test.name);
    if (!endUnitCase) continue;
    try { await test.run(); results.push({ name: test.name, ok: true }); }
    catch (error) { results.push({ name: test.name, ok: false, error: (error as Error).stack ?? String(error) }); }
    finally {  endUnitCase(); }
  }
  return results;
}
