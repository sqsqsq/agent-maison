import { runUnitCasesAsync } from '../utils/unit-cases';
import '../utils/transpile-only-env';
import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureArtifactPath, featureFilePath, resolveFeatureArtifact } from '../../config';
import { loadCanonicalBlueprint } from '../../scripts/utils/component-blueprint-path';
import { deriveChangeUnitFeatureId, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { blueprintIdentityPointers, currentBlueprintIdentity } from '../../scripts/utils/change-unit-blueprint-identity';
import { reconcileChangeUnitBlueprintRefs, BLUEPRINT_RECONCILE_LOCK_NAME } from '../../scripts/utils/change-unit-design-preparation';
import { diagnoseBlueprintSkillAuthority, deriveBlueprintSkillInput, materializeBlueprintSkillInputs } from '../../scripts/utils/blueprint-skill-projection';
import { assessDesignQuestioning, writeBackAdmission, reusableDesignQuestioning, questioningDependencyChanges, questioningRunInputs, publishedDesignQuestioning, refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { archiveIndependentQuestioningOutput, questioningOriginalRef, readPublishedBlueprintQuestioning, hasQuestioningCounterexampleSourceRule, mergeIndependentQuestioningResult, renderQuestioningResultInstructions, selectQuestioningScopes, validateBlueprintQuestioning } from '../../scripts/utils/blueprint-questioning';
import { capturePhaseInvocationSnapshot, classifyPhaseInvocationChanges, diffPhaseInvocationSnapshots, resolvePhasePathOwnership, resolvePhaseWriteBoundary, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { tryAcquireLock, releaseLock, FEATURE_LOCK_NAME } from '../../scripts/utils/goal-run-lock';
import { fixture as projectionFixture, planContracts } from './blueprint-skill-projection.unit.test';
import { resolveBlueprintTarget } from '../../scripts/utils/blueprint-addressing';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { assertScopeAcceptanceRevision, prepareFeatureScopeCandidate, projectPublishedAcceptance, readScopeAcceptance, refreshOwnedAcceptanceScopeInput, resolveScopeRevisionProposal } from '../../scripts/utils/feature-track';
import { resolveWorkflowSpec } from '../../workflow-loader';
import { acceptSessionExecution, capturePhaseBinding, issueSessionExecution, sessionEvents, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { ledgerQuestioningFixture } from '../utils/initial-questioning-fixture';
import { blueprintRefAddress } from '../../scripts/utils/change-unit-model';
import { blueprintReviewPath, loadBlueprintReviewSource } from '../../scripts/utils/blueprint-review-materialization';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentComparisonMaterial, independentExpectationsInstruction,
  independentRequestSources, readIndependentDesignComparison, readIndependentRequestExpectations } from '../../scripts/utils/independent-request-observations';

type Json = Record<string, any>;
const FRAMEWORK = path.resolve(__dirname, '../../..'), BLUEPRINT = 'ledger-app-blueprint';
const FEATURE = deriveChangeUnitFeatureId(BLUEPRINT, 'ledger-refresh');
const read = (file: string): Json => YAML.parse(fs.readFileSync(file, 'utf8'));
const write = (file: string, value: unknown): void => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, YAML.stringify(value)); };
const node = (doc: Json): Json => {
  const find = (value: any): Json | undefined => {
    if (!value || typeof value !== 'object') return undefined;
    if (value.node_id === 'ledger-domain') return value;
    for (const child of Object.values(value)) { const found = find(child); if (found) return found; }
    return undefined;
  };
  const found = find(doc); assert(found, 'valid fixture contains ledger-domain'); return found;
};

async function withProject(run: (root: string, fixture: ReturnType<typeof projectionFixture>) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-repair-daily-'));
  const fixture = projectionFixture(root); // Approved author input only; no goal result or completion is supplied.
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ schema_version: '1.1', project_name: 'design repair boundaries',
    project_profile: { name: 'generic' }, active_workflow: 'obligation-driven', paths: { features_dir: 'doc/features' },
    architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }], module_inner_layers: ['shared', 'data', 'domain', 'presentation'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ts' } }));
  try { clearFrameworkConfigCache(); await run(root, fixture); }
  finally { clearFrameworkConfigCache(); assert.equal(path.dirname(root), path.resolve(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true }); }
}

function independentRun(root: string, requirement: string, sourceFiles: string[], runId = 'current-independent-design') {
  const manifest = buildInitialDesignGoalManifest({ feature: BLUEPRINT, run_id: runId, adapter: 'codex',
    requirement, requirement_source_files: sourceFiles,
    initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: root });
  const { eventsPath } = createGoalRun({ projectRoot: root, frameworkRoot: FRAMEWORK, manifest, chain: [] });
  const runDir = path.dirname(eventsPath);
  const record = (phase: string, invocation: string, material: unknown[], output: unknown, readonly = true) => {
    const invokeId = phase + '-' + invocation;
    const issuedAt = new Date().toISOString();
    const issued = writePhaseExecutionRequestMaterial({ invokeId, issuedAt, purpose: 'questioning',
      preSnapshot: null, gateTimeoutMs: 0, cleanupReserveMs: 0,
      writeBoundary: { projectRoot: root, feature: BLUEPRINT, executionRole: 'verifier', phaseOrder: [], domains: [],
        diagnostics: [], unresolvedSourcePhases: [], protectedRoots: [] },
      context: { projectRoot: root, frameworkRoot: FRAMEWORK, runDir, reportDir: manifest.report_dir,
        feature: BLUEPRINT, runId: manifest.run_id, workflowId: 'obligation-driven', track: 'full',
        phase, chain: [phase], attemptId: invocation, owner: { run_id: manifest.run_id, owner_id: 'fixture-verifier', kind: 'process', epoch: 1 },
        adapter: 'codex', adapterModel: 'gpt-test', runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {},
        workInput: { material: { purpose: 'questioning', segments: material } } },
    });
    const bytes = JSON.stringify({ outcome: { ok: true, invokeId, output: JSON.stringify(output) } });
    fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'design-result.json'), bytes);
    const bound = { phase, invoke_id: invokeId, ts: issuedAt, purpose: 'questioning' };
    const events = [
      { ...bound, type: 'agent_invoke_start', handoff_request: issued.reference },
      { ...bound, type: 'agent_invoke_end', status: 'passed', exit_code: 0, completion_observed: true,
        provider_session_id: 'independent-native', readonly_enforced: readonly,
        independent_output_sha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex') },
    ];
    fs.appendFileSync(eventsPath, events.map(event => JSON.stringify(event)).join('\n') + '\n');
    return invokeId;
  };
  return { manifest, record };
}

const cases: Array<{ name: string; run: () => Promise<void> }> = [
  {
    name: 'session author handback preserves the local acceptance candidate for spec to re-sign',
    run: () => withProject((root, fixture) => {
      const { feature } = fixture;
      const project = { projectRoot: root, frameworkRoot: FRAMEWORK, feature, requirement: 'Refresh ledger under the approved design' };
      materializeBlueprintSkillInputs(root, feature, FRAMEWORK, undefined, 'spec');
      const file = resolveFeatureArtifact(root, feature, 'acceptance.yaml').actualPath;
      const relative = path.relative(root, file).replace(/\\/g, '/');
      const prior = fs.readFileSync(file);
      const { scope } = prepareFeatureScopeCandidate({ ...project, completionTarget: 'feature',
        requestedResults: ['Refresh ledger'], requestedPhases: ['spec', 'review'] });
      const manifest = buildGoalManifestFromInput({ feature, run_id: 'session-local-acceptance', adapter: 'generic',
        requirement: project.requirement, execution_scope: scope, chain_override: scope.phase_chain }, project);
      const { eventsPath } = createGoalRun({ ...project, manifest, chain: scope.phase_chain, resolveHead: () => 'f'.repeat(40) });
      const runDir = path.dirname(eventsPath), runId = manifest.run_id;
      const owner = casAcquireRunOwner(runDir, runId, ensureRunControl(runDir, runId).current_epoch,
        { kind: 'session', owner_id: 'local-acceptance-author', lease_ms: 60_000 });
      assert(owner.ok);
      try {
        const chain = ['spec', 'plan', 'review'] as const;
        const boundary = resolvePhaseWriteBoundary({ ...project, runId, phaseOrder: chain, executionRole: 'author',
          track: 'full', profileDir: path.join(FRAMEWORK, 'profiles/generic'), productLayerDirs: ['src'] });
        assert(workUnitMayWritePath(boundary, relative));
        assert.equal(resolvePhasePathOwnership(boundary, relative).owner, 'spec');
        const phase = 'work-unit-author', invokeId = phase + '-i1';
        const emit = (event: Record<string, unknown>) => fs.appendFileSync(eventsPath, JSON.stringify({
          ts: new Date().toISOString(), owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch, ...event,
        }) + '\n');
        emit({ type: 'agent_invoke_start', phase, invoke_id: invokeId });
        const issued = issueSessionExecution({ context: { runId, feature, workflowId: 'obligation-driven', track: 'full',
          chain: [...chain], phase, attemptId: 'i1', owner: { ...owner.token, kind: 'session' }, projectRoot: root, frameworkRoot: FRAMEWORK,
          runDir, reportDir: manifest.report_dir, adapter: 'generic', runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {} },
          invokeId, gateTimeoutMs: 30_000, cleanupReserveMs: 0, writeBoundary: boundary,
          preSnapshot: capturePhaseInvocationSnapshot(boundary), emit });
        assert.equal(issued.request.acceptance_preimage, prior.toString('base64'));
        emit({ type: 'agent_process_bound', phase, invoke_id: invokeId, binding_snapshot: capturePhaseBinding(runDir, issued) });
        const acceptance = read(file);
        const source = 'requirements/ledger.md';
        const sourceText = fs.readFileSync(path.join(root, source), 'utf8').trim().split(/\r?\n/)[0];
        acceptance.criteria[0].requirement_ref = { source_path: source, snippet: sourceText };
        write(file, acceptance);
        const context = { ...project, runId, runDir };
        const candidate = refreshOwnedAcceptanceScopeInput(context, scope, sessionEvents(runDir));
        assert(candidate && !candidate.published);
        assert(!sessionEvents(runDir).some(event => event.type === 'scope_revised'));
        acceptSessionExecution({ runDir, issued, report: { phase, status: 'passed' }, emit });
        const events = sessionEvents(runDir);
        const returned = refreshOwnedAcceptanceScopeInput(context, scope, events);
        assert.deepEqual(returned, candidate);
        assert(returned);
        const scoped = resolveScopeRevisionProposal({ ...project, currentRunId: runId, currentPhase: 'spec',
          workflow: resolveWorkflowSpec(root, { frameworkRoot: FRAMEWORK }), previous: scope,
          proposals: [returned.input], authorizedPhases: chain });
        assert(scoped);
        assertScopeAcceptanceRevision(project, scope, scoped.scope, returned.input);
        const criterion = readScopeAcceptance(root, scoped.input, project)?.value.criteria[0];
        assert(criterion && 'requirement_ref' in criterion);
        assert.deepEqual(criterion.requirement_ref, acceptance.criteria[0].requirement_ref);
      } finally { releaseRunOwner(runDir, owner.token); }
    }),
  },
  {
    name: 'current independent expectations survive compatible design edits and expire with changed original wording',
    run: () => withProject((root, fixture) => {
      const source = 'requirements/current.md';
      const original = '提交后显示新余额，重启后保留相同金额。';
      const absolute = path.join(root, source);
      fs.writeFileSync(absolute, original);
      const { manifest, record } = independentRun(root, original, [source]);
      const material = () => [independentExpectationsInstruction(independentRequestSources(root, manifest))];
      const expected = { source_ref: source, initial_state: '已有余额', action: '提交并重启',
        expected_result: '读取新余额', close_condition: '重启后仍显示本次提交的余额' };
      record(REQUEST_EXPECTATIONS_PHASE, 'unverified', material(), { items: [expected], interpretations: [] }, false);
      assert.equal(readIndependentRequestExpectations(root, manifest), undefined, 'self-reported green without read-only execution is insufficient');
      record(REQUEST_EXPECTATIONS_PHASE, 'returned', material(), { items: [expected], interpretations: [] });
      const trusted = readIndependentRequestExpectations(root, manifest);
      assert.deepEqual(trusted?.items, [expected]);
      const blueprint = read(fixture.blueprintFile);
      node(blueprint).acceptance.criteria[0].expected_result = '提交后只显示首页。';
      write(fixture.blueprintFile, blueprint);
      const contract = path.join(root, 'contracts/ledger-api.yaml');
      fs.appendFileSync(contract, '\n# Same contract, refreshed presentation\n');
      assert.deepEqual(readIndependentRequestExpectations(root, manifest), trusted,
        'an unverified technical edit or false design promise cannot replace the original user expectation');
      fs.writeFileSync(absolute, '提交后保持旧余额，重启后显示新余额。');
      assert.equal(readIndependentRequestExpectations(root, manifest), undefined, 'changed original bytes invalidate independent expectations');
    }),
  },

  {
    name: 'published parent acceptance can re-sign only the child scope with matching old and new canonical bytes',
    run: () => withProject((root, fixture) => {
      const { feature, blueprintFile, cuFile } = fixture;
      const project = { projectRoot: root, frameworkRoot: FRAMEWORK, feature, requirement: 'Refresh ledger under the approved design' };
      materializeBlueprintSkillInputs(root, feature, FRAMEWORK, undefined, 'spec');
      const acceptanceFile = resolveFeatureArtifact(root, feature, 'acceptance.yaml').actualPath;
      const prior = fs.readFileSync(acceptanceFile);
      const priorUnit = fs.readFileSync(cuFile), priorBlueprint = fs.readFileSync(blueprintFile);
      const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
      const { scope } = prepareFeatureScopeCandidate({ ...project, completionTarget: 'request',
        requestedResults: ['Review ledger'], requestedPhases: ['review'] });
      const rootManifest = buildInitialDesignGoalManifest({ feature: BLUEPRINT, run_id: 'parent-acceptance', adapter: 'generic',
        requirement: project.requirement, initial_design: { completion_target: 'feature', requested_results: [project.requirement],
          requested_phases: ['review'] } }, project);
      const parent = createGoalRun({ ...project, manifest: rootManifest, chain: [] });
      const childManifest = buildGoalManifestFromInput({ feature, run_id: 'bound-child', adapter: 'generic', requirement: project.requirement,
        execution_scope: scope, chain_override: scope.phase_chain, delivery_origin: { feature: BLUEPRINT, run_id: rootManifest.run_id } }, project);
      const child = createGoalRun({ ...project, manifest: childManifest, chain: scope.phase_chain, resolveHead: () => 'f'.repeat(40) });
      const blueprint = read(blueprintFile), unit = read(cuFile);
      const criterion = (resolveBlueprintTarget(blueprint, unit.design_refs[0].target).acceptance as Json).criteria[0];
      criterion.expected_result += ' with the recorded balance';
      blueprint.revision++;
      refreshBlueprintFingerprints(blueprint);
      write(blueprintFile, blueprint);
      for (const ref of blueprintIdentityPointers(unit)) Object.assign(ref!, currentBlueprintIdentity(loadCanonicalBlueprint(root, BLUEPRINT)));
      unit.revision++;
      write(cuFile, unit);
      const next = projectPublishedAcceptance(project, prior, read(acceptanceFile).source);
      assert(next && YAML.parse(next).criteria[0].expected_result === criterion.expected_result);
      fs.writeFileSync(acceptanceFile, next);
      const original = JSON.stringify({ baseline: priorBlueprint.toString('base64') });
      const originalFile = 'issued-publish.json';
      fs.writeFileSync(path.join(path.dirname(parent.eventsPath), originalFile), original);
      const attempted = { type: 'design_authority_repair', stage: 'attempted', signature: 'same', blueprint_id: BLUEPRINT,
        handoff_context: { path: originalFile, sha256: sha(original) } };
      const publication = { type: 'design_authority_repair', stage: 'published', signature: 'same', blueprint_id: BLUEPRINT,
        new_revision: blueprint.revision, published_blueprint_sha256: sha(fs.readFileSync(blueprintFile)), admission_after_questioning: 'pass',
        outcome: 'recovered', rebound_change_units: [{ change_unit_id: unit.change_unit_id, before_sha256: sha(priorUnit),
          after_sha256: sha(fs.readFileSync(cuFile)), acceptance_preimage: prior.toString('base64'), acceptance_sha256: sha(next) }] };
      const originalEvents = fs.readFileSync(parent.eventsPath, 'utf8');
      const check = (result: object) => {
        fs.writeFileSync(parent.eventsPath, originalEvents + [attempted, result].map(event => JSON.stringify({ ...event, ts: new Date().toISOString() })).join('\n') + '\n');
        return refreshOwnedAcceptanceScopeInput({ ...project, runId: childManifest.run_id, runDir: path.dirname(child.eventsPath) }, scope, []);
      };
      assert.equal(check({ ...publication, outcome: 'unrecovered', failed_step: 'reconcile' }), undefined);
      assert.equal(check({ ...publication, rebound_change_units: [{ ...publication.rebound_change_units[0], before_sha256: '0'.repeat(64) }] }), undefined);
      assert.equal(check({ ...publication, rebound_change_units: [{ ...publication.rebound_change_units[0], acceptance_sha256: '0'.repeat(64) }] }), undefined);
      const revised = check(publication);
      assert(revised?.published);
      const originalFingerprint = scope.obligations.find(fact => fact.kind === 'acceptance-context')!.basis[0].content_fingerprint;
      const current = revised.input.facts.find(fact => fact.kind === 'acceptance-context')!;
      assert.notEqual(current.basis[0].content_fingerprint, originalFingerprint);
      assert.deepEqual(current.satisfied_by, [current.basis[0]]);
      const applied = resolveScopeRevisionProposal({ ...project, workflow: resolveWorkflowSpec(root, { frameworkRoot: FRAMEWORK }),
        previous: scope, currentRunId: childManifest.run_id, proposals: [revised.input], authorizedPhases: ['review'] });
      assert(applied, 'the original scope writer admits the published acceptance');
      fs.appendFileSync(acceptanceFile, '# unrelated later rewrite\n');
      assert.equal(check(publication), undefined);
    }),
  },
  {
    name: 'the independent source reader receives a predecessor design when the user names it',
    run: () => withProject((root, fixture) => {
      const spec = featureArtifactPath(root, 'earlier-release', 'spec.md');
      const requirement = '失败时回到已有分组入口。';
      const blueprint = read(fixture.blueprintFile);
      blueprint.review_summary.background = '上一轮（earlier-release）交付了已有入口。';
      blueprint.review_summary.problem = '仅在作者设计中可见的建议不要给独立来源读者。';
      write(fixture.blueprintFile, blueprint);
      fs.mkdirSync(path.dirname(spec), { recursive: true });
      fs.writeFileSync(spec, '# 前序设计\n## 术语映射\n| 分组入口 | 导航链中的已有入口 |\n');
      const sourceRef = path.relative(root, spec).replace(/\\/g, '/');
      const original = independentRun(root, requirement, []);
      assert(!independentRequestSources(root, original.manifest).some(source => source.source_ref === sourceRef),
        'the author mentioning a predecessor does not make it an original user source');
      const named = independentRun(root, requirement + ' 名称和入口以 ' + sourceRef + ' 为准。', [], 'named-predecessor');
      const sources = independentRequestSources(root, named.manifest);
      assert.match(sources.find(source => source.source_ref === sourceRef)?.text ?? '', /分组入口 \| 导航链中的已有入口/);
      const instruction = independentExpectationsInstruction(sources);
      assert.match(instruction, /不同读法分别说明动作后的可观察结果、采信读法及依据/);
      assert.match(instruction, /引用可见标题原文/);
      assert(!instruction.includes('仅在作者设计中可见的建议') && !instruction.includes('component-blueprint.yaml'));
      const expectation = { source_ref: sourceRef, initial_state: '失败结果页', action: '点击完成',
        expected_result: '回到前序具名的分组入口', close_condition: '观察与术语表指向同一个导航入口' };
      named.record(REQUEST_EXPECTATIONS_PHASE, 'predecessor', [instruction], { items: [expectation], interpretations: [] });
      assert.deepEqual(readIndependentRequestExpectations(root, named.manifest)?.items, [expectation]);
    }),
  },

  {
    name: '9f54a0c7 a real CU rename keeps both sides in the signed author domain and rejects a protected write',
    run: () => withProject((root, fixture) => {
      const feature = fixture.feature;
      const requirement = 'Keep the ledger behavior while moving its helper. Do not change src/ledger/sensitive.ts.';
      const original = buildInitialDesignGoalManifest({ feature: BLUEPRINT, run_id: 'new-design', adapter: 'generic', requirement,
        initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: root });
      const manifest = buildGoalManifestFromInput({ feature, run_id: 'new-construction', requirement, start_phase: 'coding', end_phase: 'ut',
        delivery_origin: { feature: BLUEPRINT, run_id: original.run_id } }, { projectRoot: root });
      const runDir = path.join(root, manifest.report_dir);
      fs.mkdirSync(runDir, { recursive: true });
      const old = 'src/ledger/MoveBefore.ts', moved = 'src/ledger/MoveAfter.ts', excluded = 'src/ledger/sensitive.ts';
      fs.writeFileSync(path.join(root, old), 'export const stableHelper = true;\n');
      const boundary: PhaseWriteBoundaryResolution = { projectRoot: root, feature, executionRole: 'author', phaseOrder: ['coding', 'ut'],
        protectedRoots: ['src'], diagnostics: [], unresolvedSourcePhases: [], domains: [
          { owner: 'coding', kind: 'source', path: 'src/ledger', match: 'prefix', source: 'original requirement', excludedPrefixes: [excluded, 'src/ledger/tests'] },
          { owner: 'ut', kind: 'source', path: 'src/ledger/tests', match: 'prefix', source: 'test source root' },
        ] };
      const pre = capturePhaseInvocationSnapshot(boundary);
      const issuedAt = '2026-11-28T05:00:00.000Z';
      const invoke = 'work-unit-author-i1';
      const signed = writePhaseExecutionRequestMaterial({ context: {
        runId: manifest.run_id, feature, workflowId: 'obligation-driven', track: 'full', chain: ['coding', 'ut'], phase: 'work-unit-author',
        attemptId: 'i1', owner: { run_id: manifest.run_id, owner_id: 'fresh-construction', epoch: 1, kind: 'process' },
        projectRoot: root, frameworkRoot: FRAMEWORK, runDir, reportDir: manifest.report_dir, adapter: 'generic',
        runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {},
      }, invokeId: invoke, issuedAt, gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: pre, writeBoundary: boundary });
      fs.renameSync(path.join(root, old), path.join(root, moved));
      const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
      assert(diff.kind === 'changed');
      assert.deepEqual(diff.changes.map(change => change.how).sort(), ['added', 'removed']);
      assert(diff.changes.every(change => resolvePhasePathOwnership(boundary, change.path).owner === 'coding' && workUnitMayWritePath(boundary, change.path)));
      assert(!workUnitMayWritePath(boundary, excluded));
      const signedBoundary = signed.request.write_boundary!;
      assert.deepEqual(signedBoundary, boundary);
      const classified = classifyPhaseInvocationChanges(signedBoundary, 'work-unit-author', diff.changes);
      assert.deepEqual(classified.allowed.map(change => [change.path, change.how]).sort(),
        [[moved, 'added'], [old, 'removed']].sort());
      assert.deepEqual(classified.violations, []);
      assert.equal(fs.readFileSync(path.join(root, moved), 'utf8'), 'export const stableHelper = true;\n');
      fs.writeFileSync(path.join(root, excluded), 'export const outsideOriginalAuthority = true;\n');
      const mixed = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(signedBoundary));
      assert(mixed.kind === 'changed');
      const rejected = classifyPhaseInvocationChanges(signedBoundary, 'work-unit-author', mixed.changes);
      assert.deepEqual(rejected.violations.map(change => [change.path, change.violation]), [[excluded, 'outside_authority']]);
    }),
  },
  {
    name: 'the current independent comparison routes its open finding to the CU that owns its design address',
    run: () => withProject((root, fixture) => {
      const { manifest, record } = independentRun(root, '选中账目再保存。保存按钮在未选中时禁用。', []);
      const sources = independentRequestSources(root, manifest);
      const expected = { source_ref: sources[0].source_ref, initial_state: '未选中账目', action: '选择账目后点击保存',
        expected_result: '保存按钮可用并保存已选择账目', close_condition: '未选中时按钮禁用，选中后保存成功' };
      record(REQUEST_EXPECTATIONS_PHASE, 'source', [independentExpectationsInstruction(sources)], { items: [expected], interpretations: [] });
      const expectations = readIndependentRequestExpectations(root, manifest);
      assert(expectations);
      const review = loadBlueprintReviewSource(root, BLUEPRINT);
      fs.writeFileSync(blueprintReviewPath(root, BLUEPRINT), review.markdown);
      const material = independentComparisonMaterial(root, manifest, expectations);
      assert(material, JSON.stringify(review.inputs));
      const unit = material.units.find(row => row.change_unit_id === 'ledger-refresh');
      assert(unit);
      const designRef = blueprintRefAddress(unit.design_refs.find(ref => ref.target.kind === 'node' && ref.target.id === 'ledger-domain')!);
      const finding = { expectation: 0, design_ref: designRef, difference: '设计漏写选中前的禁用状态。', close_condition: expected.close_condition };
      const publish = (invocation: string, change_unit_id: string) => record(DESIGN_COMPARISON_PHASE, invocation,
        [material.instruction, material.basis], { findings: [finding], ownership: [{ expectation: 0, design_ref: designRef, owner: { change_unit_id } }] });
      publish('wrong-unit', 'unrelated');
      const wrong = readIndependentDesignComparison(root, manifest);
      assert(wrong);
      assert.deepEqual(wrong.ownership, [{ expectation: 0, owner: 'unassigned' }]);
      assert.deepEqual(wrong.findings, [finding]);
      publish('responsible-unit', 'ledger-refresh');
      const accepted = readIndependentDesignComparison(root, manifest);
      assert(accepted);
      assert.deepEqual(accepted.ownership, [{ expectation: 0, owner: { change_unit_id: 'ledger-refresh' } }]);
      assert.deepEqual(accepted.findings, [finding]);
      assert(accepted.matchesCurrentDesign);
      assert.equal(deriveBlueprintSkillInput(root, fixture.feature, FRAMEWORK, 'acceptance').state, 'resolved',
        'an open independent finding cannot cut off a valid design projection');
      // A machine-written admission after the comparison is not a different design; an author edit is.
      const blueprintFile = loadCanonicalBlueprint(root, BLUEPRINT).canonicalPath;
      const designed = YAML.parse(fs.readFileSync(blueprintFile, 'utf8'));
      const designAfter = (blueprint: object) => {
        fs.writeFileSync(blueprintFile, YAML.stringify(blueprint));
        fs.writeFileSync(blueprintReviewPath(root, BLUEPRINT), loadBlueprintReviewSource(root, BLUEPRINT).markdown);
        return independentComparisonMaterial(root, manifest, expectations)!.basis.design;
      };
      assert.equal(designAfter({ ...designed, review_summary: { ...designed.review_summary,
        admission: { status: 'pass', root_questions_complete: true, blocker_refs: [] } } }), material.basis.design);
      assert.notEqual(designAfter({ ...designed, title: `${String(designed.title ?? '')} 改` }), material.basis.design);
    }),
  },

  {
    name: 'daily design Q: shared P0 writes need evidence of both operations and unrelated calls cannot stand in',
    run: async () => {
      const writeCheck = { id: 'AC-1', priority: 'P0', linked_flow: 'edit' };
      const clearCheck = { id: 'AC-2', priority: 'P0', linked_flow: 'edit' };
      const joint = { id: 'ordering', linked_acceptance: ['BD-1'], expected_port_calls: ['Port.load', 'Other.read'] };
      const flow = { flow_id: 'store', source_of_truth: { persistence: 'store' }, development_owner_ref: 'view:development/node:editor',
        external_contract_refs: ['contract:store'], mutations: [
          { mutation_id: 'one', persistence_ref: 'store', verification_refs: ['AC-1', 'BD-1'] },
          { mutation_id: 'two', persistence_ref: 'store', verification_refs: ['AC-2', 'BD-1'] },
        ] };
      const doc = { design_views: [{ view_id: 'runtime', applicability: 'applicable', evolution_impact: 'changed', runtime_data_flows: [flow] },
        { view_id: 'development', nodes: [{ node_id: 'editor',
          acceptance: { criteria: [writeCheck, clearCheck], boundaries: [{ id: 'BD-1', linked_flow: 'edit', linked_branch: 'ordering' }] },
          use_cases: { use_cases: [{ id: 'edit', branches: [
            { id: 'one', linked_acceptance: ['AC-1'], expected_port_calls: ['Port.edit'] },
            { id: 'two', linked_acceptance: ['AC-2'], expected_port_calls: ['Port.delete'] }, joint,
          ] }] },
        }] }], contracts: [{ contract_id: 'store', idempotency: { source_ref: 'contract.yaml#/idempotency', verification_refs: ['AC-1', 'AC-2'] } }] };
      const row = { scope_kind: 'flow', scope_ref: 'flow:store', disposition: 'answered_with_evidence',
        question: 'Do the writes permit the declared results?', owner: 'editor', answer: 'Independent response', evidence_refs: ['AC-1'], verification_refs: ['BD-1'] };
      const check = () => validateBlueprintQuestioning(doc, mergeIndependentQuestioningResult(doc, { items: [row] }, 'independent')).filter(issue => issue.id === 'blueprint_questioning_evidence_missing');
      assert.equal(check().length, 1);
      joint.expected_port_calls = ['Port.edit', 'Port.load'];
      assert.equal(check().length, 1);
      row.evidence_refs = ['AC-1', 'contract.yaml#/idempotency'];
      assert.equal(check().length, 1, 'a general idempotency locator does not sign the other P0 result');
      row.evidence_refs.push('AC-2');
      assert.equal(check().length, 0, 'the independent answer can use a contract premise plus both P0 results');
      row.evidence_refs[2] = '#/design_views/1/nodes/0/use_cases/use_cases/0/branches/1';
      assert.equal(check().length, 0, 'a uniquely located acceptance branch supplies its P0 result');
      row.evidence_refs = ['AC-1'];
      joint.expected_port_calls = ['Port.edit', 'Port.delete'];
      assert.equal(check().length, 0);
      row.verification_refs = ['AC-1'];
      assert.equal(check().length, 1, 'an independent answer covering one operation cannot be promoted');
    },
  },
  {
    name: 'daily design Q: same-file evidence must resolve in its declared range and optional lens rows can be absent',
    run: () => withProject(root => {
      const source = path.join(root, 'source.ets');
      fs.writeFileSync(source, 'one\ntwo\nthree\nfour\n');
      const row = { scope_kind: 'view', scope_ref: 'view:deployment', question: 'Any change?', owner: 'design', answer: 'Source unchanged',
        disposition: 'answered_with_evidence', evidence_refs: ['source.ets#L2-L3'], verification_refs: ['source.ets'] };
      const doc = { app_lens: { feature_flags: { disposition: 'answered_with_evidence' } },
        design_views: [{ view_id: 'deployment', applicability: 'applicable', evolution_impact: 'verified_unchanged',
        unchanged_evidence: { evidence_refs: ['source.ets'] } }] };
      const check = () => validateBlueprintQuestioning(doc, mergeIndependentQuestioningResult(doc, { items: [row] }, 'independent'), root).filter(issue => ['blueprint_questioning_unchanged_evidence_unrelated', 'blueprint_questioning_coverage_missing'].includes(issue.id));
      assert.deepEqual(check(), []);
      row.evidence_refs = ['source.ets#L2-L200'];
      assert.equal(check().length, 1);
      row.evidence_refs = ['elsewhere/source.ets#L2'];
      assert.equal(check().length, 1);
      doc.design_views[0].unchanged_evidence.evidence_refs = ['source.ets#L1-L2'];
      row.evidence_refs = ['source.ets#L3-L4'];
      assert.equal(check().length, 1);
      row.evidence_refs = ['source.ets#L2-L3'];
      assert.deepEqual(check(), []);
      doc.app_lens.feature_flags.disposition = 'blocker';
      assert(check().some(issue => issue.id === 'blueprint_questioning_coverage_missing' && issue.message.includes('app_lens:feature_flags')));
    }),
  },
  {
    name: 'daily design Q: receipt outside a requested scope cannot erase a negative and a second counterexample retains both',
    run: () => withProject(root => {
      const doc = { design_views: [{ view_id: 'runtime', applicability: 'applicable', evolution_impact: 'changed',
        runtime_data_flows: [{ flow_id: 'flow' }] }] };
      fs.writeFileSync(path.join(root, 'source.ets'), 'begin\nflush\nend\n');
      fs.writeFileSync(path.join(root, 'unrelated.ets'), 'unrelated\n');
      const evidence = { projectRoot: root, readSignedFile: (file: string) => path.relative(root, file) === 'source.ets' ? 'begin\nflush\nend\n' : undefined };
      const row = { scope_kind: 'flow', scope_ref: 'flow:flow', question: 'Lost result', answer: 'Late first completion', disposition: 'blocker',
        verification_refs: ['source.ets#L3'], review_original: { path: 'old-q.json', sha256: '7'.repeat(64) } };
      const old = { items: [row] };
      const apply = (result: typeof row, selected: string[] = []) => mergeIndependentQuestioningResult(doc, { items: [result] },
        'independent', old, selected, undefined, undefined, evidence).items as Json[];
      const [unchanged] = apply({ ...row, disposition: 'answered_with_evidence', question: 'New wording', answer: 'Everything passes' });
      assert.equal(unchanged.answer, row.answer);
      const invalid = { ...row, question: 'Suggested change', answer: 'Prefer a different persistence approach',
        verification_refs: ['flow:flow', '#/design_views/0/runtime_data_flows/0', 'source.ets'],
        evidence_refs: ['source.ets#L100', 'unrelated.ets#L1'] };
      assert.equal(apply(invalid)[0].answer, row.answer);
      assert.equal(apply(invalid, ['flow:flow'])[0].answer, invalid.answer, 'assigned scopes retain their existing independent decision path');
      const supported = { ...row, question: 'Wrong persistent value', answer: 'Delete overtaken at flush',
        verification_refs: ['flow:flow'], evidence_refs: ['source.ets#L2'] };
      assert.equal(apply({ ...supported, verification_refs: [] })[0].answer, row.answer);
      const [both] = apply(supported);
      assert(both.answer.includes(row.answer) && both.answer.includes('Delete overtaken at flush') && both.answer.includes('old-q.json'));
      assert.equal(both.disposition, 'blocker');
    }),
  },
  {
    name: 'daily design Q: a signed late denial stays open after its source changes or disappears',
    run: () => withProject(root => {
      const { canonicalPath, blueprint } = loadCanonicalBlueprint(root, BLUEPRINT);
      const file = path.join(root, 'late-source.ets');
      fs.writeFileSync(file, 'prepare\ncomplete\n');
      const signedBoundary = { projectRoot: root, protectedRoots: fs.readdirSync(root), executionRole: 'verifier' as const,
        immutableInputPaths: [], feature: BLUEPRINT, phaseOrder: [], domains: [], diagnostics: [], unresolvedSourcePhases: [] };
      const preSnapshot = capturePhaseInvocationSnapshot(signedBoundary);
      const previous = ledgerQuestioningFixture();
      const selected = previous.items.find((item: Json) => item.scope_ref === 'view:development')!;
      const prior = previous.items.find((item: Json) => item.scope_ref === 'view:logical')!;
      const late = { ...prior, disposition: 'blocker', answer: 'Late completion overwrites the committed result.',
        verification_refs: [prior.scope_ref], evidence_refs: ['late-source.ets#L2'] };
      const input = { projectRoot: root, blueprintPath: canonicalPath, blueprint, previous, signedBoundary, preSnapshot, postSnapshot: preSnapshot,
        beforeBlueprint: fs.readFileSync(canonicalPath, 'utf8'), providerId: 'initial-design-questioning', completed: true,
        signedScopes: new Map([[selected.scope_ref, { kind: selected.scope_kind, questionId: selected.question_id }]]),
        output: JSON.stringify({ items: [selected, late] }) };
      const replay = (override: Partial<typeof input> & { requireCounterexampleSources?: boolean } = {}) => reusableDesignQuestioning({ ...input, ...override })?.items as Json[];
      const outputWith = (item: Json) => JSON.stringify({ items: [selected, item] });
      const denial = (result: Json[]) => result.find(item => item.scope_ref === prior.scope_ref);
      const issued = renderQuestioningResultInstructions(blueprint, input.providerId, [selected.scope_ref]);
      assert(hasQuestioningCounterexampleSourceRule(issued));
      const rule = issued.find(line => line.startsWith('已签范围以外的 blocker'))!;
      assert(!hasQuestioningCounterexampleSourceRule([rule, 'quote only', ...issued.filter(line => line !== rule)]));
      const original = denial(replay());
      assert.equal(original?.disposition, 'blocker');
      const absolute = { ...late, evidence_refs: [`${file}#L2`] };
      assert.equal(denial(replay({ output: outputWith(absolute) }))?.disposition, 'blocker');
      const pastEnd = { ...late, evidence_refs: ['late-source.ets#L999999'] };
      assert.equal(denial(replay({ output: outputWith(pastEnd) }))?.disposition, 'answered_with_evidence');
      fs.writeFileSync(path.join(root, 'not-signed.ets'), 'complete\n');
      const unsupported = { ...late, question: 'A different claim', answer: 'Suggested rewrite', evidence_refs: ['not-signed.ets#L1'] };
      assert.equal(denial(replay({ output: outputWith(unsupported) }))?.disposition, 'answered_with_evidence');
      assert.deepEqual(denial(replay({ output: outputWith(unsupported), previous: { items: replay() } })), original);
      for (const update of [() => fs.writeFileSync(file, 'fixed\n'), () => fs.unlinkSync(file)]) {
        update();
        const result = replay();
        assert.deepEqual(denial(result), original);
        assert.deepEqual(assessDesignQuestioning({ projectRoot: root, blueprintPath: canonicalPath, blueprint, beforeDocument: blueprint,
          beforeSnapshot: preSnapshot, previous: { items: result }, signedBoundary, revisitFindings: false }).selectedScopes, [prior.scope_ref]);
      }
      const legacy = { ...late, verification_refs: ['late-source.ets'], evidence_refs: [] };
      assert.equal(denial(replay({ output: outputWith(legacy) }))?.disposition, 'answered_with_evidence');
      assert.equal(denial(replay({ output: outputWith(legacy), requireCounterexampleSources: false }))?.disposition, 'blocker');
      const phase = 'design-repair-questioning', invoke = 'q-managed';
      const run = path.join(root, 'goal-runs', 'managed');
      const invocation = path.join('phases', phase, invoke);
      const request = path.join(invocation, 'request-e1.json');
      fs.mkdirSync(path.join(run, invocation), { recursive: true });
      const requestText = JSON.stringify({ invoke_id: invoke, purpose: 'questioning', write_boundary: signedBoundary,
        context: { phase, workInput: { material: { segments: issued } } } });
      fs.writeFileSync(path.join(run, request), requestText);
      fs.writeFileSync(path.join(run, 'events.jsonl'), JSON.stringify({ type: 'agent_invoke_start', phase, invoke_id: invoke,
        handoff_request: { path: request, sha256: createHash('sha256').update(requestText).digest('hex') } }) + '\n');
      const stored = path.join(run, invocation, 'questioning-output.json');
      archiveIndependentQuestioningOutput(canonicalPath, stored, outputWith(unsupported));
      const published = { ...blueprint, review_summary: { ...(blueprint as Json).review_summary, questioning: questioningOriginalRef(root, stored) } };
      const parsed = readPublishedBlueprintQuestioning(root, published, canonicalPath);
      assert(parsed.issues.some(issue => issue.id === 'blueprint_questioning_provider_missing'), 'a managed receipt cannot fall back to an unverified answer');
    }),
  },
  {
    name: 'daily design Q: directory comparison uses snapshot members, with exact scope for addition and deletion',
    run: () => withProject(root => {
      const loaded = loadCanonicalBlueprint(root, BLUEPRINT), doc = loaded.blueprint as Json;
      const directory = path.join(root, 'dir');
      fs.mkdirSync(directory);
      fs.writeFileSync(path.join(directory, 'stable.txt'), 'same bytes');
      const previous = ledgerQuestioningFixture();
      const answer = previous.items[0];
      answer.evidence_refs.push('dir');
      answer.verification_refs.push('dir');
      const args = { projectRoot: root, blueprintPath: loaded.canonicalPath, blueprint: doc, beforeDocument: doc,
        previous, revisitFindings: false };
      const snap = () => capturePhaseInvocationSnapshot({ projectRoot: root, protectedRoots: fs.readdirSync(root), executionRole: 'verifier' });
      const initial = snap(), added = path.join(directory, 'added.txt');
      assert.deepEqual(assessDesignQuestioning({ ...args, beforeSnapshot: initial }).selectedScopes, []);
      fs.writeFileSync(added, 'new source');
      const next = snap();
      assert.deepEqual(assessDesignQuestioning({ ...args, beforeSnapshot: initial }).selectedScopes, [answer.scope_ref]);
      fs.unlinkSync(added);
      assert.deepEqual(assessDesignQuestioning({ ...args, beforeSnapshot: next }).selectedScopes, [answer.scope_ref]);
      const native = require('fs') as typeof fs, readdir = native.readdirSync;
      let enumerations = 0;
      try {
        native.readdirSync = ((file: fs.PathLike, ...options: unknown[]) => {
          if (path.resolve(String(file)) === directory) {
            enumerations++;
            throw Object.assign(new Error('simulated directory read failure'), { code: 'EACCES' });
          }
          return (readdir as (...input: unknown[]) => unknown)(file, ...options);
        }) as typeof fs.readdirSync;
        const failed = assessDesignQuestioning({ ...args, beforeSnapshot: initial });
        assert.deepEqual(failed.selectedScopes, [answer.scope_ref]);
        assert(failed.affectedDependencies.some(dep => dep.path === directory && dep.state === 'unknown'));
        assert.equal(enumerations, 1);
        assert.deepEqual(assessDesignQuestioning({ ...args, beforeSnapshot: initial, observedSnapshot: initial }).selectedScopes, []);
        assert.equal(enumerations, 1, 'use supplied snapshot without enumerating again');
      } finally { native.readdirSync = readdir; }
    }),
  },
  {
    name: 'daily design Q: a canonical CU plan cannot account for unobserved source changes',
    run: () => withProject((root, fixture) => {
      const source = 'src/ledger/Feature.ts', other = 'src/ledger/Other.ts', authority = 'src/ledger/Schema.yaml';
      const external = 'src/ledger/External.ts', dualUse = 'src/ledger/StateOwner.ts';
      for (const file of [source, other, authority, external, dualUse]) fs.writeFileSync(path.join(root, file), 'before');
      const blueprint = read(fixture.blueprintFile);
      blueprint.discovery.inputs.knowledge_assets = [...blueprint.discovery.inputs.knowledge_assets ?? [], authority];
      blueprint.app_lens.module_boundaries.evidence_refs = ['src/ledger/ClosureFixture.ts'];
      const stateOwners = blueprint.app_lens.state_owners;
      blueprint.app_lens.state_owners = { ...stateOwners, evidence_refs: [...stateOwners.evidence_refs, dualUse + '#L1'] };
      node(blueprint).evidence_refs = [...node(blueprint).evidence_refs ?? [], source, authority];
      const oldFingerprint = blueprint.source_fingerprint;
      const accepted = read(fixture.cuFile);
      const constructionTarget = resolveBlueprintTarget(blueprint, accepted.design_refs[0].target) as Json;
      constructionTarget.contracts.files.push(source, authority, dualUse);
      refreshBlueprintFingerprints(blueprint);
      write(fixture.blueprintFile, blueprint);
      const unit = YAML.parse(fs.readFileSync(fixture.cuFile, 'utf8').split(oldFingerprint).join(blueprint.source_fingerprint));
      unit.touches[0].write_refs = [source + '#Feature', 'planned:' + authority, 'planned:' + dualUse, 'workflow:' + external];
      write(fixture.cuFile, unit);
      fixture.bind();
      write(featureFilePath(root, fixture.feature, 'contracts.yaml'), planContracts(fixture));
      const active = read(fixture.cuFile);
      write(path.join(path.dirname(path.dirname(fixture.cuFile)), 'other-cu/change-unit.yaml'),
        { ...active, change_unit_id: 'other-cu', touches: [{ ...active.touches[0], write_refs: ['planned:' + other] }] });
      const previous = ledgerQuestioningFixture();
      const development = previous.items.find((item: Json) => item.scope_ref === 'view:development')!;
      development.evidence_refs.push(source + '#L1', other + '#L1', dualUse + '#L1');
      const signedBoundary = { projectRoot: root, protectedRoots: fs.readdirSync(root), executionRole: 'verifier' as const,
        feature: BLUEPRINT, phaseOrder: [], domains: [], diagnostics: [], immutableInputPaths: [], unresolvedSourcePhases: [] };
      const beforeSnapshot = capturePhaseInvocationSnapshot(signedBoundary);
      const input = { projectRoot: root, blueprintPath: fixture.blueprintFile, blueprint, beforeDocument: blueprint,
        previous, beforeSnapshot, signedBoundary, revisitFindings: false };
      fs.writeFileSync(path.join(root, source), 'built');
      assert(assessDesignQuestioning(input).selectedScopes.includes('view:development'));
      assert(assessDesignQuestioning({ ...input, observedSnapshot: capturePhaseInvocationSnapshot(signedBoundary) })
        .selectedScopes.includes('view:development'));
      fs.writeFileSync(path.join(root, dualUse), 'changed shared source');
      assert(assessDesignQuestioning(input).selectedScopes.includes('app_lens:state_owners'));
      fs.writeFileSync(path.join(root, dualUse), 'before');
      fs.writeFileSync(path.join(root, other), 'another canonical CU touch without a matching accepted contract');
      fs.writeFileSync(path.join(root, external), 'external change');
      fs.writeFileSync(path.join(root, authority), 'changed authority');
      const changed = assessDesignQuestioning(input);
      const affected = changed.affectedDependencies.map(item => item.path);
      assert(affected.includes(path.join(root, other)));
      assert(affected.includes(path.join(root, external)));
      assert(affected.includes(path.join(root, authority)));
      assert(affected.includes(path.join(root, source)));
    }),
  },
  {
    name: 'daily design Q: publish changes the draft receipt, while signed CU content stays observable',
    run: () => withProject(root => {
      const { canonicalPath, blueprint } = loadCanonicalBlueprint(root, BLUEPRINT);
      const unit = loadCanonicalChangeUnit(root, BLUEPRINT, 'ledger-refresh');
      const run = path.join(path.dirname(path.dirname(canonicalPath)), 'goal-runs', 'r1');
      const draft = path.join(run, 'design-repair', 'component-blueprint.yaml'), cu = path.join(path.dirname(draft), 'change-unit.yaml');
      const architecture = path.join(path.dirname(draft), 'architecture.json');
      const relative = (file: string) => path.relative(root, file).replace(/\\/g, '/');
      const hash = (text: string) => createHash('sha256').update(text).digest('hex');
      const before = structuredClone(blueprint) as Json, current = structuredClone(blueprint) as Json;
      current.review_summary.admission = { status: 'pass' };
      const previous = ledgerQuestioningFixture();
      previous.items.find((item: Json) => item.scope_ref === 'view:logical')!.evidence_refs.push(relative(draft));
      previous.items.find((item: Json) => item.scope_ref === 'view:development')!.evidence_refs.push(relative(cu));
      previous.items.find((item: Json) => item.scope_ref === 'app_lens:module_boundaries')!.evidence_refs.push(relative(architecture));
      write(draft, before);
      fs.writeFileSync(cu, unit.bytes);
      const beforeArchitecture = JSON.stringify({ controls: ['current'] });
      fs.writeFileSync(architecture, beforeArchitecture);
      const context = JSON.stringify({ baseline: fs.readFileSync(canonicalPath).toString('base64') });
      fs.writeFileSync(path.join(run, 'design-repair/original-context.json'), context);
      const signedBoundary = { projectRoot: root, protectedRoots: fs.readdirSync(root), executionRole: 'verifier' as const,
        immutableInputPaths: [relative(path.dirname(draft))], feature: BLUEPRINT, phaseOrder: [], domains: [], diagnostics: [], unresolvedSourcePhases: [] };
      const pre = capturePhaseInvocationSnapshot(signedBoundary);
      const identity = { type: 'design_authority_repair', phase: 'initial-design', signature: 'repair', blueprint_id: BLUEPRINT };
      const original = { invokeId: 'q1', completed: true, output: '', source: '', beforeSource: '', providerId: 'design-repair-questioning', beforeDocument: before, requireCounterexampleSources: false,
        beforeBlueprint: fs.readFileSync(draft, 'utf8'), preSnapshot: pre, signedBoundary,
        additionalInputs: { [cu]: unit.bytes.toString('utf8'), [architecture]: beforeArchitecture } };
      const attempted = { ...identity, stage: 'attempted', preauthorization: `${relative(run)}/manifest.json#requirement`,
        handoff_context: { path: 'design-repair/original-context.json', sha256: hash(context) } };
      const invoked = { type: 'agent_invoke_start', phase: 'design-repair-questioning', invoke_id: 'q1', handoff_request: { path: 'request.json', sha256: hash('signed') } };
      const completed = { type: 'agent_invoke_end', phase: invoked.phase, invoke_id: invoked.invoke_id };
      const published = { ...identity, stage: 'published', new_revision: current.revision, admission_after_questioning: 'pass', files: [relative(canonicalPath)] };
      const events = [attempted, invoked, completed, published];
      const proof = publishedDesignQuestioning(run, events, original, canonicalPath, current, root);
      assert(proof?.changeUnit, 'signed publisher connects the candidate CU and its canonical authority');
      assert.equal(publishedDesignQuestioning(run, events.slice(0, -1), original, canonicalPath, current, root), undefined);
      const unrelatedPublication = { ...published, signature: 'different' };
      assert.equal(publishedDesignQuestioning(run, [attempted, invoked, completed, unrelatedPublication], original, canonicalPath, current, root), undefined);
      write(draft, current);
      write(canonicalPath, current);
      write(unit.canonicalPath, { ...unit.changeUnit, revision: Number(unit.changeUnit.revision) + 1 });
      const input = { projectRoot: root, blueprintPath: canonicalPath, blueprint: current, beforeDocument: before, beforeSnapshot: pre,
        previous, signedBoundary, revisitFindings: false };
      assert.deepEqual(assessDesignQuestioning(input).selectedScopes, ['view:logical']);
      assert.deepEqual(assessDesignQuestioning({ ...input, publishedRepair: proof }).selectedScopes, []);
      const initialBoundary = { ...signedBoundary, immutableInputPaths: [] };
      const snapshotOptions = { runtimeExcluded: [relative(run)] };
      const observedInitial = capturePhaseInvocationSnapshot(initialBoundary, snapshotOptions);
      const observedLater = capturePhaseInvocationSnapshot(signedBoundary);
      assert.deepEqual(assessDesignQuestioning({ ...input, publishedRepair: proof, observedSnapshot: observedInitial,
        observedSnapshotBoundary: initialBoundary, observedSnapshotOptions: snapshotOptions }).selectedScopes, []);
      fs.writeFileSync(architecture, JSON.stringify({ controls: ['changed'] }));
      assert.deepEqual(assessDesignQuestioning({ ...input, publishedRepair: proof, observedSnapshot: observedInitial,
        observedSnapshotBoundary: initialBoundary, observedSnapshotOptions: snapshotOptions }).selectedScopes, ['app_lens:module_boundaries']);
      fs.writeFileSync(architecture, beforeArchitecture);
      const initial = { ...input, signedBoundary: initialBoundary, snapshotOptions, beforeSnapshot: observedInitial, observedSnapshot: observedLater,
        previous: { items: previous.items.filter((item: Json) => item.scope_ref === 'view:development') } };
      assert.deepEqual(assessDesignQuestioning(initial).selectedScopes, ['view:development']);
      assert.deepEqual(assessDesignQuestioning({ ...initial, publishedRepair: proof }).selectedScopes, []);
      write(unit.canonicalPath, { ...unit.changeUnit, safe_intermediate_state: 'changed official CU commitment' });
      assert.deepEqual(assessDesignQuestioning({ ...input, publishedRepair: proof }).selectedScopes, ['view:development']);
      write(unit.canonicalPath, unit.changeUnit);
      fs.appendFileSync(cu, '\n# actual changes must remain observable\n');
      assert.deepEqual(assessDesignQuestioning({ ...input, publishedRepair: proof }).selectedScopes, ['view:development']);
      write(draft, { ...current, component_id: 'not-the-published-blueprint' });
      assert.deepEqual(assessDesignQuestioning({ ...input, publishedRepair: proof }).selectedScopes, ['view:logical', 'view:development']);
    }),
  },
  {
    name: 'daily design content: actual malformed authority is diagnosed and the owner repair restores projection',
    run: () => withProject(root => {
      const loaded = loadCanonicalBlueprint(root, BLUEPRINT), original = fs.readFileSync(loaded.canonicalPath);
      const before = deriveBlueprintSkillInput(root, FEATURE, FRAMEWORK, 'acceptance');
      assert.equal(before.state, 'resolved', JSON.stringify(before));
      const doc = read(loaded.canonicalPath); node(doc).acceptance = '当前验收误写成一段文字';
      write(loaded.canonicalPath, doc); reconcileChangeUnitBlueprintRefs(root, BLUEPRINT);
      const broken = diagnoseBlueprintSkillAuthority(root, FRAMEWORK, FEATURE);
      assert(broken.findings.some(finding => finding.codes.includes('authority_content_not_machine_structure')), JSON.stringify(broken));
      fs.writeFileSync(loaded.canonicalPath, original); reconcileChangeUnitBlueprintRefs(root, BLUEPRINT);
      assert.equal(deriveBlueprintSkillInput(root, FEATURE, FRAMEWORK, 'acceptance').state, 'resolved');
    }),
  },
  {
    name: 'machine admission accepts a design without a questionnaire and rejects a self-certified missing contract',
    run: () => withProject(root => {
      const loaded = loadCanonicalBlueprint(root, BLUEPRINT), doc = structuredClone(loaded.blueprint) as Json;
      delete doc.review_summary.questioning;
      doc.review_summary.admission = { status: 'pass', root_questions_complete: true, current_slice: { contracts_ready: true, design_refs_ready: true }, blocker_refs: [] };
      const options = { projectRoot: root, canonicalPath: loaded.canonicalPath };
      assert.equal(writeBackAdmission(doc, options).status, 'pass');
      doc.contracts[0].operation.source_ref = 'contracts/nonexistent.yaml#/operations/createEntry';
      const rejected = writeBackAdmission(doc, options);
      assert.equal(rejected.status, 'blocker');
      assert.equal(doc.review_summary.admission.status, 'blocker');
      assert(rejected.blocker_ids.some(id => id.startsWith('blueprint_contract_')), JSON.stringify(rejected.blocker_ids));
    }),
  },
  {
    name: 'daily design content: independent Q reuse requires a completed read-only original and retains a real blocker',
    run: () => withProject(root => {
      const loaded = loadCanonicalBlueprint(root, BLUEPRINT), doc = loaded.blueprint as Json;
      const pre = capturePhaseInvocationSnapshot({ projectRoot: root, protectedRoots: ['doc', 'src', 'requirements', 'contracts'] });
      const input = { projectRoot: root, blueprintPath: loaded.canonicalPath, blueprint: doc, beforeBlueprint: fs.readFileSync(loaded.canonicalPath, 'utf8'),
        output: JSON.stringify(ledgerQuestioningFixture()), providerId: 'independent-design-questioning', completed: true, preSnapshot: pre, postSnapshot: pre };
      assert(reusableDesignQuestioning(input), 'current independent fixture Q has a usable read-only original');
      assert.equal(reusableDesignQuestioning({ ...input, completed: false }), null);
      assert.equal(reusableDesignQuestioning({ ...input, preSnapshot: undefined }), null);
      const changed = structuredClone(doc); changed.title = 'actual design change';
      assert.equal(reusableDesignQuestioning({ ...input, blueprint: changed }), null);
      const denial = ledgerQuestioningFixture(); denial.items[0].disposition = 'blocker';
      denial.items[0].answer = '当前必需设计仍缺原批准职责的依据，不允许降级验收。';
      const retained = reusableDesignQuestioning({ ...input, output: JSON.stringify(denial) }) as Json;
      assert(retained?.items.some((item: Json) => item.disposition === 'blocker' && item.answer === denial.items[0].answer));
    }),
  },
  {
    name: 'daily design content: changing only a knowledge asset invalidates positive Q while retaining real denial',
    run: () => withProject(root => {
      const loaded = loadCanonicalBlueprint(root, BLUEPRINT), doc = loaded.blueprint as Json;
      const relative = 'doc/glossary.yaml', file = path.join(root, relative);
      fs.writeFileSync(file, 'terms: []\n');
      doc.discovery.inputs.knowledge_assets.push(relative); write(loaded.canonicalPath, doc);
      const generated = path.join(root, 'doc/component-index.yaml'); fs.writeFileSync(generated, 'generated: before\n');
      doc.discovery.inputs.knowledge_assets.push('doc/component-index.yaml'); write(loaded.canonicalPath, doc);
      const pre = capturePhaseInvocationSnapshot({ projectRoot: root, protectedRoots: ['doc', 'src', 'requirements', 'contracts'] });
      const input = { projectRoot: root, blueprintPath: loaded.canonicalPath, blueprint: doc,
        beforeBlueprint: fs.readFileSync(loaded.canonicalPath, 'utf8'), output: JSON.stringify(ledgerQuestioningFixture()),
        providerId: 'independent-design-questioning', completed: true, preSnapshot: pre, postSnapshot: pre };
      assert(reusableDesignQuestioning(input));
      fs.writeFileSync(generated, 'generated: after construction\n');
      assert(reusableDesignQuestioning(input), 'machine index refresh is not a business knowledge writer change');
      fs.appendFileSync(file, '# actual writer change without any blueprint change\n');
      assert.equal(reusableDesignQuestioning(input), null);
      assert(questioningDependencyChanges(root, doc, pre, loaded.canonicalPath).some(entry => path.resolve(entry.path) === file));
      const denial = ledgerQuestioningFixture(); denial.items[0].disposition = 'blocker';
      assert(reusableDesignQuestioning({ ...input, output: JSON.stringify(denial) }), 'effective denial still goes directly to the author');
    }),
  },
  {
    name: 'daily design runtime: snapshot distinguishes authorized draft and own heartbeat from protected input writes',
    run: () => withProject(root => {
      const draft = 'doc/features/repair/goal-runs/current/design-repair/draft.yaml', own = 'doc/features/repair/goal-runs/current/liveness.json';
      for (const file of [draft, own]) { fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true }); fs.writeFileSync(path.join(root, file), 'before'); }
      const resolution = { projectRoot: root, protectedRoots: ['doc', 'src', 'requirements', 'framework.config.json'], executionRole: 'author' as const };
      const options = { ownedPrefixes: [path.dirname(draft)], runtimeExcluded: [own] };
      const before = capturePhaseInvocationSnapshot(resolution, options);
      fs.writeFileSync(path.join(root, draft), 'actual draft'); fs.writeFileSync(path.join(root, own), 'actual heartbeat');
      assert.equal(diffPhaseInvocationSnapshots(before, capturePhaseInvocationSnapshot(resolution, options)).kind, 'clean');
      const requirement = path.join(root, 'requirements/ledger.md'); fs.appendFileSync(requirement, '\nunauthorized requirement change\n');
      const change = diffPhaseInvocationSnapshots(before, capturePhaseInvocationSnapshot(resolution, options));
      assert(change.kind === 'changed' && change.changes.some(row => row.path === 'requirements/ledger.md'));
    }),
  },
  {
    name: 'daily design runtime: unreadable protected input is unverifiable rather than clean',
    run: () => withProject(root => {
      const target = path.join(root, 'requirements/ledger.md');
      const resolution = { projectRoot: root, protectedRoots: ['requirements'] };
      const before = capturePhaseInvocationSnapshot(resolution), nativeFs = require('fs') as typeof fs, readFile = fs.readFileSync;
      try {
        nativeFs.readFileSync = ((file: fs.PathOrFileDescriptor, ...args: any[]) => {
          if (typeof file !== 'number' && path.resolve(String(file)) === target) throw Object.assign(new Error('controlled EACCES'), { code: 'EACCES' });
          return (readFile as any)(file, ...args);
        }) as typeof fs.readFileSync;
        const after = capturePhaseInvocationSnapshot(resolution);
        assert(after.failureReason); assert.equal(diffPhaseInvocationSnapshots(before, after).kind, 'unverifiable');
      } finally { nativeFs.readFileSync = readFile; }
    }),
  },
  {
    name: 'daily design runtime: a newly referenced normally excluded input remains an unknown original',
    run: () => withProject(root => {
      const loaded = loadCanonicalBlueprint(root, BLUEPRINT), before = capturePhaseInvocationSnapshot({ projectRoot: root, protectedRoots: ['doc', 'src', 'requirements', 'contracts'] });
      const file = path.join(root, 'context/new-contract.yaml'); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'newly referenced original\n');
      const doc = structuredClone(loaded.blueprint) as Json; node(doc).contracts.source_ref = 'context/new-contract.yaml';
      const changed = questioningDependencyChanges(root, doc, before, loaded.canonicalPath);
      assert(changed.some(entry => path.resolve(entry.path) === file && entry.exists), JSON.stringify(changed));
    }),
  },
  {
    name: 'daily design runtime: process artifacts do not shadow a referenced independent report or a missing original',
    run: () => withProject(root => {
      const { canonicalPath, blueprint } = loadCanonicalBlueprint(root, BLUEPRINT);
      const result = ledgerQuestioningFixture();
      const item = result.items[0];
      const carrier = 'doc/features/ledger-app-blueprint/goal-runs/r1/phases/';
      const preimage = carrier + 'initial-design-questioning/q1/blueprint-before.yaml';
      const counterproof = carrier + 'review/r2/review-report.md';
      const original = carrier + 'initial-design-questioning/q1/questioning-output.json';
      write(path.join(root, preimage), blueprint);
      item.verification_refs.push(preimage, counterproof);
      const resolution = { projectRoot: root, protectedRoots: fs.readdirSync(root), executionRole: 'verifier' as const };
      const inputs = questioningRunInputs(root, blueprint, result);
      assert.deepEqual(inputs, [path.resolve(root, counterproof)]);
      const otherInputs = questioningDependencyChanges(root, blueprint, undefined, canonicalPath, undefined, result)
        .filter(dep => dep.exists).map(dep => dep.path);
      const snapshot = () => capturePhaseInvocationSnapshot(resolution, { includeFiles: [...inputs, ...otherInputs] });
      const before = snapshot();
      const selected = (snapshot = before) => selectQuestioningScopes(blueprint, blueprint, result,
        questioningDependencyChanges(root, blueprint, snapshot, canonicalPath, undefined, result)
          .filter(dep => dep.exists || dep.recorded).map(dep => dep.path), root);
      assert.deepEqual(selected(), []);
      write(path.join(root, counterproof), 'Independent review observed the handoff break.');
      assert.deepEqual(selected(), [item.scope_ref]);
      const reviewed = snapshot();
      assert.deepEqual(selected(reviewed), []);
      item.review_original = { path: original, sha256: 'a'.repeat(64) };
      assert.deepEqual(selected(reviewed), [item.scope_ref]);
    }),
  },
  {
    name: 'daily design runtime: failed second lock releases owned locks and retains the borrowed feature lock',
    run: () => withProject(root => {
      const doc = loadCanonicalBlueprint(root, BLUEPRINT); const changed = structuredClone(doc.blueprint) as Json; changed.revision++;
      for (const result of changed.derived_results ?? []) result.input_revision = changed.revision;
      write(doc.canonicalPath, changed);
      const lockPath = (id: string) => featureFilePath(root, deriveChangeUnitFeatureId(BLUEPRINT, id), path.join('goal-runs', FEATURE_LOCK_NAME));
      const borrowedPath = lockPath('ledger-refresh'), contenderPath = lockPath('ledger-recovery');
      const blueprintLock = path.join(featureFilePath(root, BLUEPRINT, ''), BLUEPRINT_RECONCILE_LOCK_NAME);
      const lent = tryAcquireLock(borrowedPath, { run_id: 'actual-caller' }); assert(lent);
      const borrowedBytes = fs.readFileSync(borrowedPath);
      const nativeFs = require('fs') as typeof fs, link = fs.linkSync;
      const competitor: { lock: ReturnType<typeof tryAcquireLock>; bytes?: Buffer } = { lock: null };
      const options = { heldFeatureLocks: [{ path: borrowedPath, ownerId: lent.ownerId }] };
      try {
        nativeFs.linkSync = (source, destination) => {
          if (competitor.lock || path.resolve(String(destination)) !== path.resolve(contenderPath)) return link(source, destination);
          assert(fs.existsSync(blueprintLock) && fs.existsSync(lockPath('ledger-consumer')), 'the reconciler must already own both preceding locks');
          nativeFs.linkSync = link;
          competitor.lock = tryAcquireLock(contenderPath, { run_id: 'competing-caller' }); assert(competitor.lock);
          competitor.bytes = fs.readFileSync(contenderPath);
          throw Object.assign(new Error('controlled lock EACCES'), { code: 'EACCES' });
        };
        assert.throws(() => reconcileChangeUnitBlueprintRefs(root, BLUEPRINT, options), /EACCES/);
        assert(competitor.lock && competitor.bytes);
        assert.deepEqual(fs.readFileSync(borrowedPath), borrowedBytes, 'the borrowed lock stays owned by its caller');
        assert.deepEqual(fs.readFileSync(contenderPath), competitor.bytes, 'the failed publication cannot remove a competing lock');
        assert(!fs.existsSync(blueprintLock));
        for (const id of ['ledger-consumer', 'ledger-summary']) assert(!fs.existsSync(lockPath(id)));
        releaseLock(contenderPath, competitor.lock.ownerId);
        const retry = reconcileChangeUnitBlueprintRefs(root, BLUEPRINT, options);
        assert(!retry.busy && retry.bumped.length === 4, JSON.stringify(retry));
      } finally {
        nativeFs.linkSync = link;
        if (competitor.lock) releaseLock(contenderPath, competitor.lock.ownerId);
        releaseLock(borrowedPath, lent.ownerId);
      }
    }),
  },
];

export const runAll = () => runUnitCasesAsync(cases);
if (require.main === module) void runAll().then(result => { console.log(JSON.stringify(result, null, 2)); process.exitCode = result.some(row => !row.ok) ? 1 : 0; });
