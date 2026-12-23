import { fiveLayers } from '../utils/architecture-fixture';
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
import { clearFrameworkConfigCache, loadArchitectureDsl, resolveFeatureArtifact } from '../../config';
import { resolveChangeUnitConstructionInputs } from '../../scripts/utils/blueprint-skill-projection';
import { buildInitialDesignGoalManifest, isInitialDesignManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { acceptSessionExecution, capturePhaseBinding, executionRequestForInvoke, issueSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { capturePhaseInvocationSnapshot, completedInvocationWritePaths, unchangedPhaseFileSha256, unresolvedPhaseWrites, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import { DetachedGoalPhaseExecutor } from '../../scripts/utils/goal-phase-executor';
import { invokeAgentHeadless } from '../../scripts/utils/agent-invoke';
import { loadCanonicalBlueprint, resolveComponentBlueprintRef } from '../../scripts/utils/component-blueprint-path';
import { validateComponentBlueprint } from '../../scripts/utils/component-blueprint-validator';
import { asChangeUnitArtifact, deriveChangeUnitFeatureId, enumerateCanonicalChangeUnits, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { blueprintIdentityPointers, currentBlueprintIdentity } from '../../scripts/utils/change-unit-blueprint-identity';
import { acceptChangeUnitDecomposition } from '../../scripts/utils/change-unit-design-preparation';
import { ChangeUnitCandidateRejected, type ChangeUnitCandidateInput } from '../../scripts/utils/change-unit-provider-boundary';
import { designRepairTarget, designRepairSignature, designRepairPublicationKnowledgeBasis, runUnattendedDesignRepair, type DesignRepairBriefLike, type UnattendedDesignRepairInput } from '../../scripts/utils/design-repair-unattended';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentComparisonMaterial, independentExpectationsInstruction,
  independentRequestSources, readIndependentDesignComparison, readIndependentRequestExpectations, requestSourceFiles } from '../../scripts/utils/independent-request-observations';
import { extensionVerifierKnowledgeFiles } from '../../scripts/utils/extension-runtime';
import { materializeBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { putPlugin } from './extension-test-fixture';
import { blueprintDeclaredAcceptanceIssues, blueprintSourceRefFiles, deriveBlueprintSkillInput } from '../../scripts/utils/blueprint-skill-projection';
import { initialDesignCandidateRejection, initialDesignRequestOptions, prepareInitialDesignDraft, readInitialDesignCompletionDisposition, readInitialDesignDelivery, readInitialDesignQuestioning } from '../../scripts/utils/initial-design-delivery';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { ledgerQuestioningFixture } from '../utils/initial-questioning-fixture';
import { readDesignQuestioningOriginal, recordDesignRepairInvocation, reusableDesignQuestioning } from '../../scripts/utils/design-repair-unattended';
import { fixture, planContracts } from './blueprint-skill-projection.unit.test';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { currentDesignPublication, readChildDesignRepairResults } from '../../scripts/utils/delivery-origin';
import { resolveBlueprintTarget } from '../../scripts/utils/blueprint-addressing';
import { DISPOSITIONS } from '../../scripts/utils/component-blueprint-model';
import { questioningRepairTargets, renderQuestioningResultInstructions, validateBlueprintQuestioning } from '../../scripts/utils/blueprint-questioning';
import { checkCanonicalComponentBlueprint } from '../../scripts/check-component-blueprint';
import { architectureImpactIssues } from '../../scripts/utils/change-unit-feature-projection';
import { changeUnitQuestioningPlanHandoff } from '../../scripts/utils/design-questioning-construction';
import { validateChangeUnit } from '../../scripts/utils/change-unit-validator';
import { validateChangeUnitDesign } from '../../scripts/utils/change-unit-design-gate';
import { diagnoseBlueprintSkillAuthority } from '../../scripts/utils/blueprint-skill-projection';
import { designWorkSnapshot, refreshBlueprintFingerprints, writeBackAdmission } from '../../scripts/utils/design-repair-unattended';
import { inspectGeneratedBlueprintGraphs } from '../../scripts/utils/blueprint-graph-generator';
import { currentBlueprintSliceId, validateBlueprintAdmission } from '../../scripts/utils/blueprint-admission';
import type { UnitCaseResult } from '../run-unit';
type Document = Record<string, any>;
const requirement = '在已准入账目蓝图的原目标内补齐CU设计引用，再继续账目刷新与恢复的完整交付；不得降低验收或修改框架。';
const read = (file: string): Document => YAML.parse(fs.readFileSync(file, 'utf8'));
const write = (file: string, value: unknown): void => fs.writeFileSync(file, YAML.stringify(value));

function independentRepairFixture(phase: string, adapter: string) {
  const provider_session_id = 'repair-independent-native';
  const output = JSON.stringify(phase === 'initial-design-expectations' ? {
    items: [{ source_ref: 'requirements/ledger.md', initial_state: '有已保存的账目', action: '重新打开账目',
      expected_result: '可读回最新值', close_condition: '观察到实际保存的最新值' }], interpretations: [],
  } : { ownership: [], findings: [] });
  const stdout = adapter === 'codex' ? [
    { type: 'thread.started', thread_id: provider_session_id },
    { type: 'item.completed', item: { type: 'agent_message', text: output } },
    { type: 'turn.completed' },
  ] : [{ type: 'result', subtype: 'success', session_id: provider_session_id, result: output }];
  return { phase, status: 'passed' as const, exitCode: 0, command: 'controlled-turn', stdout: stdout.map(line => JSON.stringify(line)).join('\n'),
    stderr: '', readonly_enforced: true, provider_session_id };
}

function removeCanonicalUnitDirectories(root: string, feature: string) {
  const workspace = path.dirname(path.dirname(loadCanonicalBlueprint(root, feature).canonicalPath));
  for (const unit of enumerateCanonicalChangeUnits(root, feature)) {
    const directory = path.dirname(unit.canonicalPath);
    assert.equal(path.dirname(directory), workspace);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

function configureRepairHost(root: string) {
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0',
    project_name: 'InitialDesignRepair', project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven',
    features_dir: 'doc/features' }));
  clearFrameworkConfigCache();
}

function fixtureEvents(eventsPath: string, runId: string) {
  let recording: Array<{ file: string; line: string }> | undefined;
  const emit = (event: Record<string, unknown>) => {
    const line = JSON.stringify({ ts: new Date().toISOString(), run_id: runId, ...event }) + '\n';
    fs.appendFileSync(eventsPath, line);
    recording?.push({ file: eventsPath, line });
  };
  const recordEventLines = () => {
    const records: Array<{ file: string; line: string }> = [];
    recording = records;
    return () => { recording = undefined; return records; };
  };
  const events = (): Array<GoalRunEvent & Document> => fs.readFileSync(eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  return { emit, recordEventLines, events };
}

function bindOriginalFixtureSources(blueprint: Document, request: ReturnType<typeof prepareDesignRequest>) {
  blueprint.discovery.inputs.current_scope_items = request.currentScopeItems;
  blueprint.discovery.requirement_traceability = request.currentScopeItems.map(item => ({
    item_id: item.item_id, blueprint_refs: ['view:logical/node:ledger-domain'],
  }));
  refreshBlueprintFingerprints(blueprint);
}

function fixtureBrief(basis: string, artifacts: string[]): DesignRepairBriefLike {
  return { class: 'B2', items: [{ class: 'B2', check: 'construction:local-design', codes: ['view:development/node:ledger-resources'],
    artifacts, basis, needs: ['在同一设计草稿补齐验收依据。'] }] };
}

async function scopedChildDesignHandoff(publish: boolean, engineeringKnowledge = false): Promise<void> {
  const host = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  try {
    configureRepairHost(host.root);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'root-design-owner', adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: host.root });
    const root = createGoalRun({ projectRoot: host.root, manifest, chain: [] });
    const runDir = path.dirname(root.manifestPath);
    const { emit, recordEventLines } = fixtureEvents(root.eventsPath, manifest.run_id);
    emit({ type: 'run_start', session_started_at: new Date().toISOString() });
    const child = prepareGoalModeRun({ projectRoot: host.root, frameworkRoot, feature: host.feature, runId: 'original-delivery-cu',
      adapter: 'codex', requirement, deliveryOrigin: { feature, run_id: manifest.run_id } });
    assert(!isInitialDesignManifest(child.manifest));
    const eventsPath = path.join(child.runDir, 'events.jsonl');
    const childEvents = fixtureEvents(eventsPath, child.manifest.run_id);
    const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(host.root, feature, 'ledger-refresh').changeUnit);
    const ref = unit.design_refs.find(item => item.target.kind === 'node' && item.target.view_id === 'logical');
    assert(ref);
    const brief = fixtureBrief('原作者验证发现必须补齐刷新后的读回依据。', [path.relative(host.root, host.blueprintFile).split(path.sep).join('/')]);
    brief.items[0].codes = [`view:logical/node:${ref.target.id}`];
    childEvents.emit({ type: 'run_start', session_started_at: new Date().toISOString() });
    childEvents.emit({ type: 'phase_halt', phase: 'work-unit-author', halt_reason: 'execution_scope_unresolved', design_authority: brief });
    childEvents.emit({ type: 'run_end', status: 'HALTED', halt_reason: 'execution_scope_unresolved' });
    const haltedAt = childEvents.events().findIndex(event => event.type === 'phase_halt');
    const before = readInitialDesignDelivery({ projectRoot: host.root, frameworkRoot, manifest });
    assert.equal(before.designRepair?.feature, child.manifest.feature);
    assert.deepEqual(before.designRepair?.brief.childHalt, { feature: child.manifest.feature, runId: child.manifest.run_id, eventIndex: haltedAt });
    assert.deepEqual(before.designRepair?.brief.items, brief.items);

    const compare = async (first: boolean) => {
      const control = ensureRunControl(runDir, manifest.run_id);
      const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'repair-knowledge-independent', lease_ms: 60_000 });
      assert(owner.ok);
      try {
        const runtime = new GoalPhaseRuntime({ executor: { async execute(context) {
          return independentRepairFixture(context.phase, context.adapter);
        } } });
        const invoke = async (phase: string, instruction: string, material: unknown[], files: string[], session?: string) => {
          const resolution = { projectRoot: host.root, executionRole: 'verifier' as const, protectedRoots: fs.readdirSync(host.root), immutableInputPaths: files };
          const options = { wholeProject: true, strictRead: true, ownedPrefixes: [manifest.report_dir], runtimeExcluded: [manifest.report_dir], includeFiles: files };
          const pre = capturePhaseInvocationSnapshot(resolution, options);
          const result = await runtime.invokeDesignOwner(manifest, host.root, frameworkRoot, owner.token, 'questioning', instruction,
            { resolution, options, pre, material }, emit, false, undefined, phase, session);
          assert(result.ok, result.detail);
        };
        if (first) {
          const sources = independentRequestSources(host.root, manifest);
          const instruction = independentExpectationsInstruction(sources);
          await invoke(REQUEST_EXPECTATIONS_PHASE, instruction, [instruction], requestSourceFiles(host.root, sources));
        }
        const expected = readIndependentRequestExpectations(host.root, manifest)!;
        assert(expected);
        assert.notEqual(materializeBlueprintReview(host.root, feature).status, 'failed');
        const comparison = independentComparisonMaterial(host.root, manifest, expected, [], frameworkRoot)!;
        assert(comparison);
        assert(extensionVerifierKnowledgeFiles(comparison.knowledge).includes('doc/extensions/engineering/guide.md'));
        assert.equal(!!comparison.basis.design_repair_publication, !first);
        await invoke(DESIGN_COMPARISON_PHASE, comparison.instruction,
          [comparison.instruction, comparison.basis, { extension_verifier_knowledge: comparison.knowledge }],
          [comparison.blueprint.canonicalPath, comparison.review.path, ...requestSourceFiles(host.root, expected.sources),
            ...extensionVerifierKnowledgeFiles(comparison.knowledge)], expected.providerSessionId);
        const result = readIndependentDesignComparison(host.root, manifest, undefined, frameworkRoot);
        assert(result?.knowledgeCurrent, JSON.stringify(result));
        return { comparison: result.invokeId, expected: expected.invokeId };
      } finally { releaseRunOwner(runDir, owner.token); }
    };
    if (engineeringKnowledge) putPlugin(host.root, 'engineering', { declaration: { bindings: {
      rule: { at: 'component-design.before_discovery@1', kind: 'knowledge', ref: 'guide.md' },
    } }, files: { 'guide.md': '保存后重新打开仍应读回最新账目。' } });
    const originalComparison = engineeringKnowledge ? await compare(true) : undefined;

    const canonical = fs.readFileSync(host.blueprintFile);
    const originalUnit = fs.readFileSync(host.cuFile);
    const calls: string[] = [];
    const result = await runUnattendedDesignRepair({ projectRoot: host.root, frameworkRoot, feature, phase: 'initial-design',
      designTarget: designRepairTarget(host.root, child.manifest.feature), requirement, runId: manifest.run_id, reportDir: manifest.report_dir,
      brief: before.designRepair!.brief, signature: designRepairSignature(child.manifest.feature, 'initial-design', brief.items),
      runtimeWrites: [manifest.report_dir], heldFeatureLock: null, emit, recordEventLines, registerLockRelease: () => undefined,
      recheckReadiness: publication => ({ ready: !!currentDesignPublication(host.root, child.manifest.feature, publication) }),
      async invoke(role, prompt, guard) {
        calls.push(role);
        assert.equal(role, 'author');
        assert.match(prompt, /补齐刷新后的读回依据/);
        assert(guard);
        assert(fs.readFileSync(host.blueprintFile).equals(canonical));
        assert(fs.readFileSync(host.cuFile).equals(originalUnit));
        if (!publish) return { started: true, ok: false, status: 'waiting', detail: '原作者指出当前证据不足以改变保存合同。' };
        const invokeId = 'scoped-design-writer';
        fs.mkdirSync(path.join(runDir, 'phases/design-repair-author', invokeId), { recursive: true });
        emit({ type: 'agent_invoke_start', phase: 'design-repair-author', purpose: 'author', invoke_id: invokeId });
        const draftFile = path.join(runDir, 'design-repair/component-blueprint.yaml');
        const draft = read(draftFile);
        const target = resolveBlueprintTarget(draft, ref.target) as Document;
        target.acceptance.criteria[0].expected_result = '再次打开可读回已保存的最新账目。';
        write(draftFile, draft);
        emit({ type: 'agent_invoke_end', phase: 'design-repair-author', purpose: 'author', invoke_id: invokeId, status: 'passed', exit_code: 0 });
        return { started: true, ok: true, status: 'passed', detail: '已按原合同补齐实际读回结果。', invokeId,
          preSnapshot: guard.pre, postSnapshot: capturePhaseInvocationSnapshot(guard.resolution, guard.options) };
      },
    });
    assert.deepEqual(calls, ['author']);
    const returned = readChildDesignRepairResults(host.root, child.manifest);
    if (!publish) {
      assert.equal(result.outcome, 'waiting', JSON.stringify(result));
      assert(fs.readFileSync(host.blueprintFile).equals(canonical));
      assert(fs.readFileSync(host.cuFile).equals(originalUnit));
      assert.deepEqual(returned, []);
      return;
    }
    assert(result.outcome === 'published' && result.recovered, JSON.stringify(result));
    assert.equal(returned.length, 1);
    assert.equal(returned[0].brief.childHalt?.runId, child.manifest.run_id);
    assert(currentDesignPublication(host.root, child.manifest.feature, returned[0].result as Document));
    const after = readInitialDesignDelivery({ projectRoot: host.root, frameworkRoot, manifest });
    assert.equal(after.progression?.activeRun?.runId, child.manifest.run_id, JSON.stringify(after.issues));
    assert.equal(after.designRepair, undefined);
    const revised = loadCanonicalBlueprint(host.root, feature);
    const edited = resolveBlueprintTarget(revised.blueprint, ref.target) as Document;
    assert.equal(edited.acceptance.criteria[0].expected_result, '再次打开可读回已保存的最新账目。');
    if (originalComparison) {
      assert.deepEqual(designRepairPublicationKnowledgeBasis(host.root, manifest, revised), { revision: revised.blueprint.revision,
        artifact_sha256: revised.artifactSha256 });
      const stale = readIndependentDesignComparison(host.root, manifest, undefined, frameworkRoot);
      assert.equal(stale?.invokeId, originalComparison.comparison);
      assert.equal(stale?.knowledgeCurrent, false, 'same knowledge and original source, but actual repair publication requires current design comparison');
      const again = await compare(false);
      assert.equal(again.expected, originalComparison.expected, 'no blind-expectation reissue');
      assert.notEqual(again.comparison, originalComparison.comparison);
      assert.equal(readIndependentDesignComparison(host.root, manifest, undefined, frameworkRoot)?.knowledgeCurrent, true);
    }
    fs.appendFileSync(host.cuFile, '\n# stale publication identity\n');
    assert.equal(currentDesignPublication(host.root, child.manifest.feature, returned[0].result as Document), undefined);
  } finally {
    clearFrameworkConfigCache();
    assert(path.dirname(fs.realpathSync(host.root)) === fs.realpathSync(os.tmpdir()));
    fs.rmSync(host.root, { recursive: true, force: true });
  }
}

async function boundBlueprintWriteRecovery(mode: 'process' | 'session' | 'net-change' | 'uncovered' | 'binding-drift' | 'post-handback-drift'): Promise<void> {
  const host = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const sample = path.join(__dirname, '../fixtures/host-recovery-history/20261201-open-card-recovery');
  try {
    configureRepairHost(host.root);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: `bound-blueprint-${mode}`, adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: host.root });
    const born = createGoalRun({ projectRoot: host.root, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair/component-blueprint.yaml');
    const canonical = fs.readFileSync(host.blueprintFile);
    const cu = fs.readFileSync(host.cuFile);
    const relative = path.relative(host.root, host.blueprintFile).split(path.sep).join('/');
    const sha = createHash('sha256').update(canonical).digest('hex');
    const snapshots = JSON.parse(fs.readFileSync(path.join(sample, 'i18-snapshots.json'), 'utf8'));
    const evidence = { pre: snapshots.preSnapshot, binding: snapshots.bindingSnapshot, post: snapshots.postSnapshot };
    assert.equal(unchangedPhaseFileSha256(snapshots.preSnapshot.entries[0].path, evidence), snapshots.preSnapshot.entries[0].sha256);
    assert.equal(unchangedPhaseFileSha256('unobserved.yaml', evidence), undefined);
    const edits = JSON.parse(fs.readFileSync(path.join(sample, 'i18-canonical-edits.json'), 'utf8')) as Document[];
    const audit = edits.map(row => JSON.stringify(row.input ? { ...row, input: { file_path: relative } } : row)).join('\n');
    assert.deepEqual([...completedInvocationWritePaths(host.root, 'deepseek-harness', audit)], [relative]);

    const { emit, recordEventLines, events } = fixtureEvents(born.eventsPath, manifest.run_id);
    emit({ type: 'run_start', session_started_at: new Date().toISOString() });
    const control = ensureRunControl(runDir, manifest.run_id);
    const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'bound-repair-writer', lease_ms: 60_000 });
    assert(owner.ok);
    const authorPhase = 'design-repair-author';
    const editAndReturn = (issued: ReturnType<typeof issueSessionExecution>) => {
      assert(issued.request.context.instruction?.includes('补齐刷新后的读回依据'));
      assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
      assert.deepEqual(fs.readFileSync(host.cuFile), cu);
      assert.equal(prepareInitialDesignDraft({ projectRoot: host.root, blueprintId: feature, sourceRefs: ['requirements/ledger.md'], observedAt: new Date().toISOString() }).written, false);
      if (mode === 'binding-drift') fs.appendFileSync(host.blueprintFile, '\n# external pre-binding change\n');
      if (mode !== 'uncovered') {
        const { phase, owner: actor } = issued.request.context;
        emit({ type: 'agent_process_bound', phase, invoke_id: issued.request.invoke_id, owner_id: actor.owner_id, owner_epoch: actor.epoch,
          binding_snapshot: capturePhaseBinding(runDir, issued) });
      }
      fs.appendFileSync(host.blueprintFile, '\n# unauthorized edit\n');
      if (mode !== 'net-change') fs.writeFileSync(host.blueprintFile, canonical);
      fs.appendFileSync(draft, '\n# rejected author output\n');
      fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), JSON.stringify({
        type: 'item.completed', item: { type: 'file_change', status: 'completed', changes: [{ path: relative }] },
      }) + '\n');
    };
    let issued: ReturnType<typeof issueSessionExecution> | undefined;
    const runtime = mode === 'process' ? new GoalPhaseRuntime({ executor: { async execute(context) {
      assert.equal(context.phase, authorPhase);
      const original = executionRequestForInvoke(runDir, context.attemptId);
      assert(original);
      editAndReturn(original);
      return { phase: context.phase, status: 'passed', exitCode: 0, stdout: '', stderr: '', command: 'controlled-author-repair' };
    } } }) : new GoalPhaseRuntime({ sessionHandoff: { onRequest: request => { issued = request; } } });
    const brief = fixtureBrief('补齐刷新后的读回依据', [relative]);
    const input: UnattendedDesignRepairInput = { projectRoot: host.root, frameworkRoot, feature, phase: 'initial-design',
      runId: manifest.run_id, reportDir: manifest.report_dir, requirement, brief,
      signature: designRepairSignature(feature, 'initial-design', brief.items), runtimeWrites: [manifest.report_dir],
      heldFeatureLock: null, emit, recordEventLines, registerLockRelease: () => undefined,
      invoke: (purpose, prompt, guard) => runtime.invokeDesignOwner(manifest, host.root, frameworkRoot, owner.token, purpose, prompt, guard, emit),
    };
    const first = await runUnattendedDesignRepair(input);
    if (mode === 'process') {
      assert.equal(first.outcome, 'violation', JSON.stringify(first));
      assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
    } else {
      assert.equal(first.outcome, 'handoff', JSON.stringify(first));
      assert(issued);
      editAndReturn(issued);
      acceptSessionExecution({ runDir, issued, report: { status: 'passed', phase: authorPhase }, emit });
      const end = events().find(row => row.type === 'agent_invoke_end' && row.invoke_id === issued!.request.invoke_id);
      assert.equal(end?.status, 'failed');
      assert(end?.write_evidence_rejected);
      if (mode === 'post-handback-drift') fs.appendFileSync(host.blueprintFile, '\n# external post-return change\n');
      const current = unresolvedPhaseWrites(host.root, events()).get(relative);
      assert.equal(!!current, mode !== 'session');
      if (mode !== 'session' && mode !== 'net-change' && mode !== 'post-handback-drift') {
        assert.deepEqual(fs.readFileSync(host.blueprintFile), canonical);
      }
    }
    const violation = events().find(row => row.type === 'phase_write_violation' && row.phase === authorPhase);
    const confirmed = violation?.violations.find((row: Document) => row.path === relative && row.authority_confirmed);
    assert(confirmed, JSON.stringify(events().slice(-4)));
    if (mode === 'process' || mode === 'session' || mode === 'post-handback-drift') {
      assert.equal(confirmed.pre_sha256, sha);
      assert.equal(confirmed.post_sha256, sha);
    } else if (mode === 'net-change') assert.notEqual(confirmed.pre_sha256, confirmed.post_sha256);
    assert.deepEqual(fs.readFileSync(host.cuFile), cu);
    assert.equal(read(host.blueprintFile).revision, 2);
    releaseRunOwner(runDir, owner.token);
  } finally {
    clearFrameworkConfigCache();
    assert(path.dirname(fs.realpathSync(host.root)) === fs.realpathSync(os.tmpdir()));
    fs.rmSync(host.root, { recursive: true, force: true });
  }
}

async function candidateWriteContract(): Promise<void> {
  for (const mode of ['cu', 'blueprint', 'legacy', 'canonical', 'other-cu', 'product', 'draft-input'] as const) {
    const host = fixture();
    let release: (() => void) | null = null;
    try {
      // Only a project that declares architecture rules gets a candidate for them.
      const layered = mode === 'cu';
      fs.writeFileSync(path.join(host.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'CandidateContract',
        project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', ...(layered ? { architecture: fiveLayers() } : {}) }));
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
      const brief = fixtureBrief('核对当前部件设计的写入范围', [path.relative(host.root, blueprint.canonicalPath)]);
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
            ...(layered ? [path.join(draftDir, 'architecture.json')] : [])];
          const list = prompt.split('本次唯一可写候选集合')[1].split('canonical 蓝图')[0];
          assert.deepEqual(list.split('\n').filter(line => line.startsWith('- ')).map(line => line.slice(2)), expected);
          for (const file of expected) assert(fs.existsSync(file), 'every advertised candidate must be prepared by the transaction');
          assert.equal(fs.existsSync(path.join(draftDir, 'architecture.json')), layered);
          assert(prompt.includes('canonical Change Unit') && prompt.includes('机器运行记录均只读'));
          assert(prompt.includes(`本事务真实基线：blueprint_id=ledger-app-blueprint；revision=${String(blueprint.blueprint.revision)}`));
          assert(prompt.includes(blueprint.artifactSha256) && prompt.includes('不豁免错蓝图、错目标') && prompt.includes('实际内容缺陷'));
          assert.equal(prompt.includes('同版蓝图发布后'), hasCu);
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
          assert.notEqual(result.outcome, 'violation', JSON.stringify({ mode, result }));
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
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  try {
    const bound = fs.readFileSync(f.blueprintFile);
    const input = { projectRoot: f.root, blueprintId: feature, sourceRefs: [], observedAt: '2026-10-29T00:00:00Z' };
    assert.equal(prepareInitialDesignDraft(input).written, false, '机器准备不能改动真实 CU 绑定的蓝图');
    assert(fs.readFileSync(f.blueprintFile).equals(bound));
    removeCanonicalUnitDirectories(f.root, feature);
    const original = read(f.blueprintFile);
    prepareInitialDesignDraft(input);
    assert.equal(prepareInitialDesignDraft(input).written, false, '同一来源重复准备须保持字节');
    assert.equal(read(f.blueprintFile).review_summary.questioning, undefined);
    const preparedBytes = fs.readFileSync(f.blueprintFile, 'utf8');
    prepareInitialDesignDraft({ ...input, sourceRefs: ['framework.config.json'] });
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), preparedBytes, '机器不能把技术材料插成未追溯的用户要求');
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'machine-preparation', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const ready = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(ready.kind, 'construction', ready.issues.join('\n'));
    assert(ready.request?.implementation);
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), preparedBytes);
    // plan 4688: construction reads a design without CUs through the request selection, so a merge it cannot settle returns to the author first.
    const split = read(f.blueprintFile);
    const view = (id: string): Document => split.design_views.find((item: Document) => item.view_id === id);
    const [owner] = view('development').nodes as Document[];
    owner.provenance = structuredClone(view('logical').nodes[0].provenance);
    owner.contracts = { navigation: { mode: 'stack' }, module_dependencies: { first: ['a'] } };
    view('development').nodes.push({ ...structuredClone(owner), node_id: 'second-module', contracts: { navigation: { mode: 'tabs' }, module_dependencies: { first: ['b'] } } });
    write(f.blueprintFile, split);
    const unsettled = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(unsettled.kind, 'author');
    // Both disagreements come back in one handback, each naming the nodes that declare it.
    const merge = unsettled.blueprintIssues?.filter(issue => issue.path === '$.design_views' && issue.message.startsWith('typed内容不能确定消费')) ?? [];
    assert.deepEqual(merge.map(issue => /contracts\.(\w+) 存在冲突/.exec(issue.message)?.[1]).sort(), ['module_dependencies', 'navigation'], unsettled.issues.join('\n'));
    assert(merge.every(issue => issue.message.includes(`development/${owner.node_id}#`) && issue.message.includes('development/second-module#')), unsettled.issues.join('\n'));
    fs.writeFileSync(f.blueprintFile, preparedBytes);

    const changed = read(f.blueprintFile);
    changed.design_views[0].purpose = '';
    changed.component_id = 'author-chosen-id';
    changed.blueprint_id = 'author-chosen-workspace';
    changed.revision = 999;
    write(f.blueprintFile, changed);
    prepareInitialDesignDraft({ ...input, beforeBlueprint: preparedBytes });
    const prepared = read(f.blueprintFile);
    assert.equal(prepared.component_id, original.component_id);
    assert.equal(prepared.blueprint_id, original.blueprint_id);
    assert.equal(prepared.revision, original.revision);
    assert.equal(prepared.review_summary.admission.status, 'blocker');
    const blocked = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(blocked.kind, 'author');
    assert(blocked.blueprintIssues?.some(issue => issue.path.endsWith('.purpose')));
    fs.writeFileSync(f.blueprintFile, 'invalid: [yaml');
    assert.equal(prepareInitialDesignDraft(input).written, false);
    assert.equal(fs.readFileSync(f.blueprintFile, 'utf8'), 'invalid: [yaml');
  } finally {
    assert(path.dirname(fs.realpathSync(f.root)) === fs.realpathSync(os.tmpdir()));
    fs.rmSync(f.root, { recursive: true, force: true });
    clearFrameworkConfigCache();
  }
}

async function recoverConstructionProjection(mode: 'repair' | 'unchanged' | 'unrelated-error'): Promise<void> {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
  const feature = 'ledger-app-blueprint';
  const userRequest = '按已有账目蓝图交付账目重新打开功能，读回保存值。';
  const phases: string[] = [];
  const native = 'fixture-original-construction-owner';
  let recoveryTurns = 0;
  try {
    clearFrameworkConfigCache();
    removeCanonicalUnitDirectories(f.root, feature);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'construction-projection', adapter: 'codex',
      requirement: userRequest, requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [userRequest], requested_phases: [] },
    }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const blueprint = read(f.blueprintFile);
    bindOriginalFixtureSources(blueprint, prepareDesignRequest(initialDesignRequestOptions(f.root, frameworkRoot, manifest)));
    write(f.blueprintFile, blueprint);
    const ready = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(ready.kind, 'construction', ready.issues.join('\n'));
    assert(ready.request && ready.request.frame !== 'small' && ready.request.frame !== 'trivial');
    const declared = (blueprint.design_views as Document[]).flatMap(view => (view.nodes ?? []).map((node: Document) => ({ view, node })))
      .find(({ node }) => node.acceptance?.criteria?.length && Array.isArray(node.acceptance.boundaries));
    assert(declared);
    const addedId = 'additional-boundary-node';
    const newNode = { ...structuredClone(declared.node), node_id: addedId,
      acceptance: { ...structuredClone(declared.node.acceptance), boundaries: null } };
    const runtime = new GoalPhaseRuntime({
      args: ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
      executor: { async execute(context) {
        phases.push(context.phase);
        if (context.phase === 'initial-design-expectations' || context.phase === 'initial-design-comparison') {
          return independentRepairFixture(context.phase, context.adapter);
        }
        const base = { phase: context.phase, exitCode: 0, stderr: '', command: 'controlled-construction-projection' };
        if (context.phase === 'work-unit-verifier') {
          assert.equal(mode, 'repair', 'invalid design must never reach construction verification');
          assert.equal(recoveryTurns, 1);
          return { ...base, status: 'waiting', stdout: '', details: '测试在修正后重新进入核验时结束。' };
        }
        const original = executionRequestForInvoke(context.runDir, context.attemptId);
        assert(original);
        capturePhaseBinding(context.runDir, original);
        const stdout = [{ type: 'thread.started', thread_id: native },
          { type: 'item.completed', item: { type: 'agent_message', text: '{}' } },
          { type: 'turn.completed' }].map(line => JSON.stringify(line)).join('\n') + '\n';
        fs.writeFileSync(path.join(context.runDir, path.dirname(original.reference.path), 'agent-events.jsonl'), stdout);
        if (context.phase === 'work-unit-author') {
          if (mode === 'unrelated-error') throw new Error('unrelated construction fixture failure');
          const current = read(f.blueprintFile);
          current.design_views.find((view: Document) => view.view_id === declared.view.view_id).nodes.push(newNode);
          write(f.blueprintFile, current);
        } else {
          assert.equal(context.phase, 'initial-design-author');
          assert.equal(context.provider_session_id, native, 'recovery must reach the original construction owner');
          assert(++recoveryTurns <= 2, 'the unchanged conflict must reach the existing no-progress guard');
          const view = declared.view.view_id;
          assert(context.instruction?.includes('acceptance.boundaries 存在冲突')
            && context.instruction.includes(`${view}/${declared.node.node_id}#acceptance.boundaries`)
            && context.instruction.includes(`${view}/${addedId}#acceptance.boundaries`), context.instruction);
          if (mode === 'repair') {
            const current = read(f.blueprintFile);
            const target = current.design_views.find((item: Document) => item.view_id === view);
            target.nodes = target.nodes.filter((node: Document) => node.node_id !== addedId);
            write(f.blueprintFile, current);
          }
        }
        return { ...base, status: 'passed', stdout, provider_session_id: native, completion_observed: true };
      } },
    });
    const run = () => withRuntimeTest({ root: f.root, ...(mode === 'unrelated-error' ? { expectedInterruption: 'unrelated construction fixture failure' } : {}) },
      () => runtime.run());
    if (mode === 'unrelated-error') {
      await assert.rejects(run(), /unrelated construction fixture failure/);
      assert(!phases.includes('initial-design-author'));
      return;
    }
    assert.equal(await run(), 1);
    const events = fixtureEvents(born.eventsPath, manifest.run_id).events();
    assert(!events.some(event => event.type === 'run_end' && event.status === 'INTERRUPTED'));
    assert.equal(phases.filter(phase => phase === 'work-unit-author').length, 1);
    assert.equal(phases.at(-1), mode === 'repair' ? 'work-unit-verifier' : 'initial-design-author');
    if (mode === 'unchanged') assert.equal(events.filter(event => event.type === 'run_end').at(-1)?.halt_reason, 'no_progress_guard');
  } finally {
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert.equal(path.dirname(fs.realpathSync(f.root)), fs.realpathSync(os.tmpdir()));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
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

async function initialCandidateClaimAfterRepair(introduceCollision = false, managedExecutionOnly = false): Promise<void> {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const activeLock: { release?: () => void } = {};
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  try {
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
    fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'FirstClaim',
      project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features', architecture: fiveLayers() }));
    clearFrameworkConfigCache();
    const doc = read(f.blueprintFile);
    const development = doc.design_views.find((view: Document) => view.view_id === 'development');
    const purpose = development.purpose;
    development.purpose = '';
    write(f.blueprintFile, doc);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'first-claim', adapter: managedExecutionOnly ? 'deepseek-harness' : 'claude', requirement,
      ...(managedExecutionOnly ? { unattended: { write_mode: 'full-access', approval_mode: 'never', managed_execution_only: true } } : {}),
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const request = prepareDesignRequest(initialDesignRequestOptions(f.root, frameworkRoot, manifest));
    bindOriginalFixtureSources(doc, request);
    write(f.blueprintFile, doc);
    const current = currentBlueprintIdentity(loadCanonicalBlueprint(f.root, feature));
    const units = enumerateCanonicalChangeUnits(f.root, feature);
    const pending = units.map(({ changeUnit }) => {
      for (const ref of blueprintIdentityPointers(changeUnit)) Object.assign(ref!, current);
      return { providerId: (changeUnit as Document).provenance.extraction_method, artifact: changeUnit };
    }) as unknown as ChangeUnitCandidateInput[];
    removeCanonicalUnitDirectories(f.root, feature);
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
      runId: manifest.run_id, reportDir: manifest.report_dir, requirement, requestSource: request, brief: { class: 'B2', items: [] },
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
        assert.equal(role, 'author');
        const phase = `design-repair-${role}`, invokeId = `${phase}-i${calls.length}`;
        fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
        emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
        const blueprint = read(draft);
        const submitted = JSON.parse(fs.readFileSync(batch, 'utf8')) as ChangeUnitCandidateInput[];
        const unit = submitted.find(item => item.artifact.change_unit_id === ownerId)!.artifact;
        assert.equal(prompt.includes('--pending-decomposition'), !managedExecutionOnly);
        assert.match(prompt, /待接受候选由原 decompose 持有/u);
        const view = blueprint.design_views.find((row: Document) => row.view_id === 'development');
        view.purpose = purpose;
        if (calls.length === 1) view.nodes.push({ ...view.nodes[0], node_id: target.id, delta: 'Add accepted ledger resources.' });
        if (introduceCollision && calls.length === 1) blueprint.contracts.push(structuredClone(blueprint.contracts[0]));
        if (introduceCollision && calls.length === 2) {
          assert.match(prompt, /blueprint_address_duplicate.*\.contracts\[0\]\.contract_id.*\.contracts\[\d+\]\.contract_id/);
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
    assert(result.outcome === 'published' && result.recovered, JSON.stringify(result));
    const expectedRepair = introduceCollision ? ['author', 'author'] : ['author'];
    assert.deepEqual(calls, expectedRepair);
    const staged = JSON.parse(fs.readFileSync(pendingFile, 'utf8')) as ChangeUnitCandidateInput[];
    const claimant = staged.find(item => item.artifact.change_unit_id === ownerId)!.artifact;
    assert.equal(claimant.design_refs.length, count);
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
    const state = readInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
    assert.equal(state.kind, 'decompose');
    if (managedExecutionOnly) return;
    let failure: unknown;
    try { acceptChangeUnitDecomposition(f.root, feature, staged); } catch (error) { failure = error; }
    assert(failure instanceof ChangeUnitCandidateRejected && failure.message.includes(target.id), String(failure));
    assert.equal(initialDesignCandidateRejection(state, failure, feature).kind, 'decompose');

    activeLock.release?.();
    activeLock.release = undefined;
    const phases: string[] = [];
    await withRuntimeTest({ root: f.root }, () => new GoalPhaseRuntime({
      args: ['--project-root', f.root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
      executor: { async execute(context) {
        phases.push(context.phase);
        if (context.phase === 'initial-design-expectations' || context.phase === 'initial-design-comparison') {
          assert.equal(context.executionRole, 'verifier');
          return independentRepairFixture(context.phase, context.adapter);
        }
        if (context.phase === 'initial-design-decomposition') {
          assert.equal(context.executionRole, 'author');
          const prompt = context.instruction ?? '';
          assert(prompt.includes(requirement) && prompt.includes('requirements/ledger.md'), prompt);
          assert(prompt.includes(target.id) && prompt.includes('多个可独立交付'), prompt);
          assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
          claimant.design_refs.push({ ...claimant.component_blueprint_ref, target });
          fs.writeFileSync(pendingFile, JSON.stringify(staged));
          return { status: 'passed', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-decomposition-return' };
        }
        return { status: 'waiting', phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-scope-boundary' };
      } },
    }).run());
    assert(phases.includes('initial-design-decomposition') && !phases.includes('initial-design-author'), phases.join(','));
    assert(!phases.includes('initial-design-questioning'), phases.join(','));
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, staged.length);
    assert(!fs.existsSync(pendingFile), 'runtime must consume the successfully accepted correction');
    const canonical = loadCanonicalChangeUnit(f.root, feature, ownerId);
    assert.equal(asChangeUnitArtifact(canonical.changeUnit).design_refs.length, count + 1);
    assert.deepEqual(calls, expectedRepair);
  } finally {
    activeLock.release?.();
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert(fs.realpathSync(f.root).startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

/** Real repair transactions on one run; only the author's hand is played by the test. */
async function architectureRules(): Promise<void> {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  const configFile = path.join(f.root, 'framework.config.json');
  const active: { release?: () => void } = {};
  const priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
  try {
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, '.trust');
    configureRepairHost(f.root);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'architecture-rules', adapter: 'claude', requirement, requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const request = prepareDesignRequest(initialDesignRequestOptions(f.root, frameworkRoot, manifest));
    const doc = read(f.blueprintFile);
    const development = (blueprint: Document) => blueprint.design_views.find((view: Document) => view.view_id === 'development');
    const purpose = development(doc).purpose;
    bindOriginalFixtureSources(doc, request); write(f.blueprintFile, doc);
    removeCanonicalUnitDirectories(f.root, feature);
    const runDir = path.dirname(born.manifestPath);
    const draft = path.join(runDir, 'design-repair', 'component-blueprint.yaml');
    const rulesDraft = path.join(runDir, 'design-repair', 'architecture.json');
    const recorder = fixtureEvents(born.eventsPath, manifest.run_id);
    let turns = 0;
    /** `propose` returns what the author leaves in the rules draft; undefined leaves the draft alone. */
    const repair = async (propose: (draftBefore: unknown) => unknown, suspended = false) => {
      // A real gap only the author can close; without one the transaction has nobody to call.
      const gap = read(f.blueprintFile);
      development(gap).purpose = ''; write(f.blueprintFile, gap);
      const before = { config: fs.readFileSync(configFile), blueprint: fs.readFileSync(f.blueprintFile) };
      const started = turns;
      const result = await runUnattendedDesignRepair({ projectRoot: f.root, frameworkRoot, feature, phase: 'initial-design', runId: manifest.run_id,
        reportDir: manifest.report_dir, requirement, requestSource: request, brief: { class: 'B2', items: [] },
        signature: designRepairSignature(feature, 'initial-design', []), runtimeWrites: [manifest.report_dir], heldFeatureLock: null,
        emit: recorder.emit, recordEventLines: recorder.recordEventLines, registerLockRelease: release => { active.release = release ?? undefined; },
        recheckReadiness: () => ({ ready: true }),
        async invoke(role, prompt) {
          assert.equal(role, 'author');
          const offered = fs.existsSync(rulesDraft);
          assert.equal(prompt.split('本次唯一可写候选集合')[1].split('canonical 蓝图')[0].includes('- ' + rulesDraft), offered, '列出的候选就是实际准备的候选');
          const phase = 'design-repair-author', invokeId = `${phase}-i${++turns}`;
          const proposal = propose(offered ? JSON.parse(fs.readFileSync(rulesDraft, 'utf8')) : 'not offered');
          if (proposal !== undefined) fs.writeFileSync(rulesDraft, JSON.stringify(proposal));
          if (suspended) return { started: false, ok: false, status: 'waiting', detail: 'the host stopped here' };
          fs.mkdirSync(path.join(runDir, 'phases', phase, invokeId), { recursive: true });
          recorder.emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
          const authored = read(draft);
          development(authored).purpose = purpose;
          write(draft, authored);
          recorder.emit({ type: 'agent_invoke_end', phase, invoke_id: invokeId, status: 'passed', exit_code: 0 });
          return { started: true, ok: true, invokeId, detail: 'controlled execution' };
        } });
      active.release?.(); active.release = undefined; clearFrameworkConfigCache();
      assert.equal(turns, started + 1, JSON.stringify(result));
      return { result, step: 'step' in result ? result.step : undefined, reason: 'reason' in result ? result.reason : '',
        configKept: fs.readFileSync(configFile).equals(before.config), blueprintKept: fs.readFileSync(f.blueprintFile).equals(before.blueprint) };
    };
    const reported = (outcome: Awaited<ReturnType<typeof repair>>) => JSON.stringify(outcome);
    const published = (outcome: Awaited<ReturnType<typeof repair>>) => outcome.result.outcome === 'published' && outcome.result.recovered && !outcome.blueprintKept;

    // Without rules, and without a decision that needs them, a design revision never meets the question.
    const plain = await repair(offered => { assert.equal(offered, 'not offered'); });
    assert(published(plain) && plain.configKept, reported(plain));

    // Rules in force: the author may see them; changing them takes a decision with authority.
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    fs.writeFileSync(configFile, JSON.stringify({ ...config, architecture: fiveLayers() })); clearFrameworkConfigCache();
    const loosened = fiveLayers(); loosened.outer_layers.push({ id: '06-Extra', can_depend_on: [], intra_layer_deps: 'forbid' });
    const unauthorized = await repair(offered => { assert.deepEqual(offered, fiveLayers()); return loosened; });
    assert(unauthorized.result.outcome === 'failed' && unauthorized.step === 'architecture' && unauthorized.configKept && unauthorized.blueprintKept, reported(unauthorized));

    // No rules yet, and the approved design decides to adopt them.
    fs.writeFileSync(configFile, JSON.stringify(config)); clearFrameworkConfigCache();
    const decided = read(f.blueprintFile);
    decided.decisions_and_gaps.decisions.push({ decision_id: 'adopt-layers', kind: 'architecture_impact', change: 'dependency_edge', from: '02-Feature', to: '04-BusinessBase', direction: 'add',
      rationale: '原请求要求账目功能只能向下依赖', status: 'decided_with_authority', owner: 'design-owner', verification_refs: ['view:development'], provenance: structuredClone(decided.provenance) });
    refreshBlueprintFingerprints(decided); write(f.blueprintFile, decided);
    const pending = () => architectureImpactIssues(f.root, loadCanonicalBlueprint(f.root, feature).blueprint, ['02-Feature']).issues.map(issue => issue.message);
    assert.match(pending().join(), /adopt-layers.*无从生效/, 'a decision is not yet a rule');

    const partial = await repair(offered => { assert.equal(offered, null, '初值就是没有约束'); return { outer_layers: fiveLayers().outer_layers }; });
    assert(partial.result.outcome === 'failed' && partial.step === 'architecture' && /缺少 module_inner_layers/.test(partial.reason) && partial.configKept && partial.blueprintKept, reported(partial));

    // A failed attempt starts over from the original absence; an interrupted one goes on with its own draft.
    const interrupted = await repair(offered => { assert.equal(offered, null); return fiveLayers(); }, true);
    assert(interrupted.result.outcome === 'waiting' && interrupted.configKept, reported(interrupted));
    const inTheWay = `${f.blueprintFile}.tmp-${process.pid}`;
    fs.mkdirSync(inTheWay);
    assert(!fs.existsSync(path.join(f.root, '.framework-backup')));
    const unpublished = await repair(offered => { assert.deepEqual(offered, fiveLayers()); });
    fs.rmdirSync(inTheWay);
    assert(unpublished.result.outcome === 'failed' && unpublished.configKept && unpublished.blueprintKept, reported(unpublished));
    assert(fs.existsSync(path.join(f.root, '.framework-backup')), 'the rules had been written before the blueprint could not be');
    assert.equal(loadArchitectureDsl(f.root), undefined, 'the project is back to having no rules');

    const adopted = await repair(offered => { assert.equal(offered, null); return fiveLayers(); });
    assert(published(adopted), reported(adopted));
    const { architecture, ...rest } = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    assert.deepEqual(architecture, fiveLayers());
    assert.equal(rest.project_name, config.project_name);
    assert.deepEqual(pending(), [], 'the same decision now holds against the published rules');
  } finally {
    active.release?.();
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    fs.rmSync(f.root, { recursive: true, force: true });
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
    const logical = blueprint.design_views.findIndex((view: Document) => view.view_id === 'logical');
    const { change_unit_ref: _identity, ...mapping } = planContracts(f).change_unit;
    const candidates: ChangeUnitCandidateInput[] = enumerateCanonicalChangeUnits(f.root, feature).map(unit => {
      const artifact = asChangeUnitArtifact(unit.changeUnit);
      const providerId = 'author-candidate-fixture';
      artifact.provenance.extraction_method = providerId;
      return { providerId, artifact, ...(unit.canonicalPath === f.cuFile ? { construction_mapping: mapping } : {}) };
    });
    removeCanonicalUnitDirectories(f.root, feature);
    blueprint.design_views[logical].purpose = '';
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
        phases.push(context.phase);
        const result = { phase: context.phase, exitCode: 0, stdout: '', stderr: '', command: 'controlled-candidate-author-basis' };
        if (context.phase === 'initial-design-expectations' || context.phase === 'initial-design-comparison') {
          assert.equal(context.executionRole, 'verifier');
          return independentRepairFixture(context.phase, context.adapter);
        }
        if (context.phase === 'initial-design-author' && !basisSha) {
          assert.equal(context.executionRole, 'author');
          const updated = read(f.blueprintFile);
          updated.design_views[logical].purpose = '保留实际账目事实并刷新读回依据';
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
          assert.match(context.instruction ?? '', /统一绑定|设计内容不一致/);
          assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
        }
        return { ...result, status: 'waiting', details: 'fixture dispatch boundary' };
      } },
    }).run());
    assert(phases.includes('initial-design-author'));
    assert(!phases.includes('initial-design-questioning'));
    if (mode === 'unproven') {
      assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, 0);
      assert(fs.existsSync(candidateFile));
      return;
    }
    assert.equal(enumerateCanonicalChangeUnits(f.root, feature).length, candidates.length);
    assert(!fs.existsSync(candidateFile));
    const current = loadCanonicalBlueprint(f.root, feature);
    const unit = loadCanonicalChangeUnit(f.root, feature, 'ledger-refresh');
    const projected = resolveChangeUnitConstructionInputs(f.root, f.feature, frameworkRoot);
    assert.notEqual(current.artifactSha256, basisSha);
    assert.equal(asChangeUnitArtifact(unit.changeUnit).component_blueprint_ref.artifact_sha256, current.artifactSha256);
    assert.equal(projected.gap, undefined);
    assert.equal(projected.contracts?.change_unit?.change_unit_ref.artifact_sha256, unit.artifactSha256);
    assert(!resolveFeatureArtifact(f.root, f.feature, 'contracts.yaml').exists);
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
    blueprint.contracts.push(structuredClone(contract));
    // A device-preparation declaration the author never touches: without CUs it must not hold the repair open (plan 0dad87e7 §3.2a).
    const unitRow = (blueprint.design_views as Document[]).flatMap(view => (view.nodes ?? []) as Document[])
      .flatMap(node => (node.acceptance?.criteria ?? []) as Document[]).find(row => row.ut_layer === 'unit');
    assert(unitRow);
    unitRow.device_focus = '设备上再看一遍';
    const repaired = structuredClone(blueprint);
    repaired.contracts.splice(duplicateIndex, 1);
    assert(blueprintDeclaredAcceptanceIssues(f.root, feature, repaired).length, 'the repaired design still carries the declaration');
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
    removeCanonicalUnitDirectories(f.root, feature);
    const born = createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const request = prepareDesignRequest(initialDesignRequestOptions(f.root, frameworkRoot, manifest));
    bindOriginalFixtureSources(blueprint, request);
    write(f.blueprintFile, blueprint);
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
        if (context.phase === 'initial-design-expectations' || context.phase === 'initial-design-comparison') {
          assert.equal(context.executionRole, 'verifier');
          if (context.phase === 'initial-design-comparison') assert.equal(current.contracts.length, duplicateIndex);
          return independentRepairFixture(context.phase, context.adapter);
        }
        return { ...result, status: 'waiting', details: 'fixture dispatch boundary' };
      } },
    }).run());
    assert(phases.includes('initial-design-author') && phases.includes('initial-design-comparison'), fs.readFileSync(born.eventsPath, 'utf8').trimEnd().split('\n').at(-1));
    assert(!phases.includes('initial-design-questioning') && !phases.includes('initial-design-decomposition'));
    assert.equal(read(f.blueprintFile).review_summary.admission.status, 'pass');
  } finally {
    if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
    clearFrameworkConfigCache();
    assert(f.root.startsWith(fs.realpathSync(os.tmpdir()) + path.sep));
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

function publishedQuestioningOfflineConsumption(): void {
  const f = fixture();
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const feature = 'ledger-app-blueprint';
  try {
    const doc = read(f.blueprintFile);
    delete doc.review_summary.questioning;
    write(f.blueprintFile, doc);
    f.bind();
    const loaded = loadCanonicalBlueprint(f.root, feature);
    const checks = checkCanonicalComponentBlueprint(f.root, feature).issues.filter(issue => issue.severity === 'BLOCKER');
    assert.deepEqual(checks, []);
    const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(f.root, feature, 'ledger-refresh').changeUnit);
    assert.equal(resolveComponentBlueprintRef(f.root, unit.component_blueprint_ref).ref.artifact_sha256, loaded.artifactSha256);
    assert.equal(deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'acceptance').state, 'resolved');
    assert.equal(deriveBlueprintSkillInput(f.root, f.feature, frameworkRoot, 'contracts').state, 'resolved');
    assert.deepEqual(changeUnitQuestioningPlanHandoff(f.root, f.feature), []);
    const manifest = buildInitialDesignGoalManifest({ feature, run_id: 'office-ledger', adapter: 'codex', requirement,
      requirement_source_files: ['requirements/ledger.md'],
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: f.root });
    createGoalRun({ projectRoot: f.root, manifest, chain: [] });
    const completion = readInitialDesignCompletionDisposition({ projectRoot: f.root, frameworkRoot, manifest });
    assert(!completion.completionBlocking.some(problem => problem.id.includes('questioning') || problem.id.includes('blueprint_admission')));
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true });
    clearFrameworkConfigCache();
  }
}

export function getCases() { return [
  { name: 'canonical blueprint and bound CU are readable without an old questioning original', run: publishedQuestioningOfflineConsumption },
  { name: 'scoped child design handoff publishes and resumes the original CU binding', run: () => scopedChildDesignHandoff(true) },
  { name: 'M4 an actual scoped repair publication reopens its existing engineering design comparison', run: () => scopedChildDesignHandoff(true, true) },
  { name: 'scoped child design handoff awaiting authority preserves both canonical originals', run: () => scopedChildDesignHandoff(false) },
  { name: '523706 duplicate canonical contract blocks admission and the signed author repairs it before independent comparison', run: duplicateContractReturnsToAuthor },
  ...questioningRecoveryCases(),
  ...questioningRealReplayCases(),
  { name: 'questioning targets resolve named DTO fields and use the parent for ambiguous or unnamed array members', run: ambiguousQuestioningTargets },
  ...(['process', 'session', 'net-change', 'uncovered', 'binding-drift', 'post-handback-drift'] as const)
    .map(mode => ({ name: `opening card bound revision and author write recovery: ${mode}`, run: () => boundBlueprintWriteRecovery(mode) })),
  { name: 'initial design preparation protects bound bytes and preserves machine identity and real blockers', run: initialMachinePreparation },
  ...(['repair', 'unchanged', 'unrelated-error'] as const)
    .map(mode => ({ name: `a dynamic single-result construction projection handback: ${mode}`, run: () => recoverConstructionProjection(mode) })),
  { name: 'root accepts a same-revision candidate from the signed author handback', run: () => acceptSameRevisionAuthorCandidate('proven') },
  { name: 'root sends a same-revision candidate with no proven author basis back to decomposition', run: () => acceptSameRevisionAuthorCandidate('unproven') },
  { name: 'e2a4145e Q admission requires completed clean originals and unchanged author candidates', run: questioningReuseProof },
  { name: 'b42e13ad signed future questioning decision reuses unchanged evidence and reopens only on new facts', run: parkedQuestioningDecisionReuse },
  { name: '9f6c2e41 repair candidate sets use actual transaction authority and reject canonical foreign CU and product writes', run: candidateWriteContract },
  { name: '9f54a0c7 first pending CU claim follows blueprint repair publication through original decomposition', run: initialCandidateClaimAfterRepair },
  { name: 'managed-only design repair leaves pending candidates to decomposition without a terminal precheck', run: () => initialCandidateClaimAfterRepair(false, true) },
  { name: 'f2e6b1e7 a design revision offers architecture rules only where they exist or are decided, and publishes or restores them whole', run: architectureRules },
  { name: '523706 design repair sends an introduced authority collision back to the writer before decomposition', run: () => initialCandidateClaimAfterRepair(true) },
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
