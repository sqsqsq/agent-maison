import { runUnitCasesAsync } from '../utils/unit-cases';
import '../utils/transpile-only-env';
import assert from 'assert';
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureArtifactPath, featureFilePath, featurePhaseReportsDir, loadFrameworkConfig, resolveFeatureArtifact } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';
import checkSpec from '../../scripts/check-spec';
import { resolveCapabilityInputs } from '../../scripts/utils/capability-resolution';
import { resolveCapabilityResolutionEntryInput } from '../../scripts/utils/capability-resolution-entry-input';
import { resolveExecutionScope } from '../../scripts/utils/execution-scope';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { loadCanonicalBlueprint } from '../../scripts/utils/component-blueprint-path';
import { deriveChangeUnitFeatureId, loadCanonicalChangeUnit } from '../../scripts/utils/change-unit-path';
import { blueprintIdentityPointers, currentBlueprintIdentity } from '../../scripts/utils/change-unit-blueprint-identity';
import { reconcileChangeUnitBlueprintRefs, BLUEPRINT_RECONCILE_LOCK_NAME } from '../../scripts/utils/change-unit-design-preparation';
import { diagnoseBlueprintSkillAuthority, deriveBlueprintSkillInput, materializeBlueprintSkillInputs } from '../../scripts/utils/blueprint-skill-projection';
import { assessDesignQuestioning, writeBackAdmission, publishBlueprintQuestioning, reusableDesignQuestioning, questioningDependencyChanges, questioningRunInputs, publishedDesignQuestioning, refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { archiveIndependentQuestioningOutput, questioningOriginalRef, readPublishedBlueprintQuestioning, hasQuestioningCounterexampleSourceRule, mergeIndependentQuestioningResult, renderQuestioningResultInstructions, selectQuestioningScopes, validateBlueprintQuestioning } from '../../scripts/utils/blueprint-questioning';
import { capturePhaseInvocationSnapshot, diffPhaseInvocationSnapshots, resolvePhasePathOwnership, resolvePhaseWriteBoundary, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { tryAcquireLock, releaseLock, FEATURE_LOCK_NAME } from '../../scripts/utils/goal-run-lock';
import { fixture as projectionFixture, planContracts } from './blueprint-skill-projection.unit.test';
import { resolveBlueprintTarget } from '../../scripts/utils/blueprint-addressing';
import { buildPhasePrompt, main as runGoal, __testing_setInvokeCapabilityGate, __testing_setRunHarnessPhase } from '../../scripts/goal-phase-runtime';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { assertScopeAcceptanceRevision, collectResolvedScopeFacts, prepareFeatureScopeCandidate, projectPublishedAcceptance, readScopeAcceptance,
  refreshOwnedAcceptanceScopeInput, refreshScopeBindingInput, resolveScopeRevisionProposal } from '../../scripts/utils/feature-track';
import { resolveWorkflowSpec } from '../../workflow-loader';
import { initialDesignAuthorInstruction, type InitialDesignQuestioning } from '../../scripts/utils/initial-design-delivery';
import { predecessorQuestioningSources } from '../../scripts/utils/design-questioning-sources';
import { resolvePhaseEvidenceManifest, writePhaseEvidenceManifest } from '../../scripts/utils/phase-evidence-manifest';
import { acceptSessionExecution, capturePhaseBinding, executionRequestForInvoke, issueSessionExecution, sessionEvents, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { recordIndependentReview, reviewFindingBody } from './standalone-coding-review.unit.test';
import { readIndependentReviewFindings } from '../../scripts/utils/repair-candidates';
import { computeRunRequirementSha } from '../../scripts/utils/fidelity-shared';
import { generateScriptReport } from '../../scripts/utils/report-generator';
import { readSignedStageVerifier } from '../../scripts/utils/stage-verifier-execution';
import { resolveVerifierPlan, workflowVerifierPrompt } from '../../scripts/utils/verifier-plan';
import { prepareFixtureVerifierMaterial, publishFixtureVerifierEvidence } from '../utils/verifier-evidence-fixture';
import { resolvePhaseVerdict, writeRunSummaryBase } from '../../harness-runner';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { ledgerQuestioningFixture } from '../utils/initial-questioning-fixture';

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
  ...(['interrupted', 'compatible'] as const).map(scenario => ({
    name: scenario === 'interrupted'
      ? 'spec re-signs an interrupted acceptance write after a no-write retry and UT reads the new binding'
      : 'a compatible contract refresh waits for the checked acceptance while a second review finding stays with spec',
    run: () => withProject(async (root, fixture) => {
      const { feature } = fixture;
      const project = { projectRoot: root, frameworkRoot: FRAMEWORK, feature, requirement: 'Refresh ledger' };
      const runId = scenario + '-spec', workflow = resolveWorkflowSpec(root, { frameworkRoot: FRAMEWORK });
      fs.symlinkSync(FRAMEWORK, path.join(root, 'framework'), process.platform === 'win32' ? 'junction' : 'dir');
      const configPath = path.join(root, 'framework.config.json');
      fs.writeFileSync(configPath, JSON.stringify({ ...read(configPath), materialized_adapters: ['generic'] }));
      fs.copyFileSync(path.join(FRAMEWORK, 'templates/AGENTS.md.template'), path.join(root, 'AGENTS.md'));
      clearFrameworkConfigCache();
      materializeBlueprintSkillInputs(root, feature, FRAMEWORK, undefined, 'spec');
      const file = resolveFeatureArtifact(root, feature, 'acceptance.yaml').actualPath;
      const contract = resolveFeatureArtifact(root, feature, 'contracts.yaml').canonicalPath;
      write(contract, planContracts(fixture));
      fs.writeFileSync(path.join(root, 'src/ledger/LedgerFeature.ets'), 'export const refresh = () => true;\n');
      const { candidate } = prepareFeatureScopeCandidate({ ...project, completionTarget: 'request',
        requestedResults: [project.requirement], requestedPhases: ['spec', 'review'] });
      const definition = candidate.facts.find(fact => fact.kind === 'acceptance-context')!;
      delete definition.satisfied_by; // The frozen acceptance still binds UT while spec is open for repair.
      const scope = resolveExecutionScope(candidate, workflow, readScopeAcceptance(root, candidate, project), collectResolvedScopeFacts(candidate, project));
      const manifest = buildGoalManifestFromInput({ feature, run_id: runId, adapter: 'generic', requirement: project.requirement,
        execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, project);
      const { eventsPath } = createGoalRun({ ...project, manifest, chain: scope.phase_chain, resolveHead: () => 'f'.repeat(40) });
      const runDir = path.dirname(eventsPath);
      const emit = (event: object) => fs.appendFileSync(eventsPath, JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
      const load = (phase: string) => {
        const entry = resolveCapabilityResolutionEntryInput({ ...project, phase, featuresDir: 'doc/features', goalRunId: runId });
        return { inputs: resolveCapabilityInputs({ ...project, phase, track: 'full', ...entry }).inputs!, factsContext: entry.factsContext };
      };
      const acceptance = read(file);
      const relative = (file: string) => path.relative(root, file).replace(/\\/g, '/');
      const other = resolveFeatureArtifact(root, feature, 'spec.md').canonicalPath;
      fs.mkdirSync(path.dirname(other), { recursive: true });
      fs.writeFileSync(other, '# Ledger spec\nDescribe the refresh failure.\n');
      const rows = [file, other].map((target, i) => ({ id: 'CR-00' + (i + 1), files: relative(target),
        fix: `核对 \`${relative(target)}:1\` 补充需求依据` }));
      const secondRow = reviewFindingBody(rows[1]).split('\n').find(line => line.startsWith('| CR-002 '));
      assert(secondRow);
      const reviewText = reviewFindingBody(rows[0]).replace('## 问题统计', secondRow + '\n## 问题统计').replace('| MAJOR | 1 |', '| MAJOR | 2 |')
        .split('src/demo/value.ts').join('src/ledger/LedgerFeature.ets');
      const review = resolveFeatureArtifact(root, feature, 'review-report.md').canonicalPath;
      fs.mkdirSync(path.dirname(review), { recursive: true });
      fs.writeFileSync(review, reviewText);
      emit({ type: 'run_start', run_id: runId });
      recordIndependentReview({ root, manifest, profileDir: path.join(FRAMEWORK, 'profiles/generic') }, 'review-two-spec',
        undefined, rows.map(row => row.files));
      const issues = () => readIndependentReviewFindings({ ...project, runId }).findings;
      const before = issues();
      assert.deepEqual(before.map(row => [row.id, row.owner]), [['CR-001', 'spec'], ['CR-002', 'spec']]);
      const source = 'requirements/ledger.md';
      const anchor = { source_path: source, snippet: fs.readFileSync(path.join(root, source), 'utf8').split(/\r?\n/)[0] };
      const phase = 'work-unit-author', first = phase + '-i1', retry = phase + '-i2';
      if (scenario === 'compatible') fs.appendFileSync(contract, '# Equivalent contract bytes\n');
      emit({ type: 'agent_invoke_start', phase, invoke_id: first });
      acceptance.criteria[0].requirement_ref = anchor;
      write(file, acceptance);
      emit({ type: 'phase_write_observed', phase, invoke_id: first, owned: [{ owner: 'spec', path: path.relative(root, file).replace(/\\/g, '/'),
        post_sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex') }] });
      emit({ type: 'agent_invoke_end', phase, invoke_id: first, ...(scenario === 'interrupted'
        ? { exit_code: 1, timed_out: true } : { exit_code: 0, completion_observed: true }) });
      const retryOwner = casAcquireRunOwner(runDir, runId, ensureRunControl(runDir, runId).current_epoch,
        { kind: 'process', owner_id: 'retrying-author', pid: process.pid });
      assert(retryOwner.ok);
      const boundary = resolvePhaseWriteBoundary({ ...project, runId, phaseOrder: scope.phase_chain, executionRole: 'author',
        track: 'full', profileDir: path.join(FRAMEWORK, 'profiles/generic'), productLayerDirs: ['src'] });
      const retryRequest = writePhaseExecutionRequestMaterial({ invokeId: retry, issuedAt: new Date().toISOString(),
        writeBoundary: boundary, preSnapshot: capturePhaseInvocationSnapshot(boundary),
        gateTimeoutMs: 60_000, cleanupReserveMs: 0, context: { ...project, runId, runDir, reportDir: manifest.report_dir,
          phase, attemptId: 'i2', owner: { ...retryOwner.token, kind: 'process' }, workflowId: workflow.name, track: 'full', chain: scope.phase_chain,
          adapter: 'generic', childEnv: {}, runtimeFacts: { receiptRequired: false, resume: false, successor: false } } });
      emit({ type: 'agent_invoke_start', phase, invoke_id: retry, owner_id: retryOwner.token.owner_id, owner_epoch: retryOwner.token.epoch, handoff_request: retryRequest.reference });
      emit({ type: 'agent_invoke_end', phase, invoke_id: retry, exit_code: 0, completion_observed: true });
      releaseRunOwner(runDir, retryOwner.token);
      assert.equal(load('ut').inputs.values.acceptance.state, 'invalid');

      const facts = featureFilePath(root, feature, 'context/facts.md');
      fs.mkdirSync(path.dirname(facts), { recursive: true });
      const sources = ['src/ledger/LedgerFeature.ets', 'src/ledger/LedgerSourceSeam.ts', 'src/ledger/LedgerIntakeConsumer.ts'];
      fs.writeFileSync(facts, '---\n' + YAML.stringify({ schema_version: '1.1', feature, run_id: runId, established_by: 'spec',
        ready_to_produce: true, has_blocker_coverage_risk: false, source_code_paths: sources, key_inputs_read: sources,
        files_inspected_count: 4, searches_performed_estimate: 3, decisions_unlocked: ['Keep the ledger refresh behavior'], exploration_mode: 'sequential' })
        + '---\n## Code Facts\n| 路径 | 事实 | 影响 |\n|---|---|---|\n'
        + sources.map(source => `| ${source} | ledger input | verify refresh |\n`).join(''));
      const context = { ...project, runId, runDir };
      const local = refreshOwnedAcceptanceScopeInput(context, scope, sessionEvents(runDir));
      assert(local && !local.published);
      assert.deepEqual(refreshOwnedAcceptanceScopeInput(context, scope, []), local);
      if (scenario === 'compatible') assert(refreshScopeBindingInput(project, scope), 'the compatible refresh has an actual proposal');
      const reportsDir = featurePhaseReportsDir(root, feature, 'spec', FRAMEWORK);
      const stop = new AbortController();
      const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR, active = process.env.MAISON_GOAL_RUN_ID;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(root, 'checkpoint');
      process.env.MAISON_GOAL_RUN_ID = runId;
      let checked = false, verified = false;
      __testing_setInvokeCapabilityGate(() => null);
      __testing_setRunHarnessPhase(async (_, __, phase) => {
        assert.equal(phase, 'spec');
        assert(!checked, 'the machine check must not loop on the other finding');
        const { inputs, factsContext } = load('spec');
        const loader = new SpecLoader(root, undefined, undefined, FRAMEWORK);
        const checks = await checkSpec.check({ ...project, subject: 'feature', phase, harnessRoot: path.join(FRAMEWORK, 'harness'), frameworkRel: '',
          factsContext, resolvedInputs: inputs, featureSpec: loader.loadFeatureSpec(feature, inputs), phaseRule: loader.loadPhaseRule(phase),
          resolvedProfile: loadResolvedProfile(root, loadFrameworkConfig(root)) });
        assert.deepEqual(checks.filter(check => check.status === 'FAIL').map(check => check.id), []);
        assert(checks.some(check => check.id === 'design_scope_facts' && check.status === 'PASS' && check.scope_revision_input));
        const script = generateScriptReport(path.join(FRAMEWORK, 'harness'), phase, feature, root, checks, FRAMEWORK);
        const verifierPlan = resolveVerifierPlan({ phase, track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
          workflowVerifierPrompt: workflowVerifierPrompt(workflow, phase) });
        const options = { verifierPlan, resolvedInputs: inputs, factsContext, phaseVerdict: resolvePhaseVerdict(root, script, FRAMEWORK) };
        const summary = writeRunSummaryBase(root, script, FRAMEWORK, prepareFixtureVerifierMaterial({ ...project, report: script, options }));
        assert(summary.verifier_subject_id && summary.verifier_request);
        writePhaseEvidenceManifest(root, resolvePhaseEvidenceManifest({ ...project, phase, factsContext, resolvedInputs: inputs,
          requirementSha: computeRunRequirementSha(root, feature, runId), extraOutputs: ['script-report.json', 'summary.json'].map(name => path.join(reportsDir, name)) }));
        checked = true;
        return { exitCode: 1, timedOut: false, currentCheckObserved: true };
      });
      try {
        await withRuntimeTest({ root }, () => runGoal({
          args: ['--feature', feature, '--resume', runId, '--adapter', 'generic', '--foreground-ok'],
          layout: { kind: 'standalone', projectRoot: root, frameworkRoot: FRAMEWORK, frameworkRel: '' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          executionControls: { signal: stop.signal },
          onScopeRevision() {
            assert(verified, 'neither the compatible refresh nor a pending independent verifier can re-sign');
            stop.abort();
          },
          executor: { async execute(ctx) {
            assert.equal(ctx.phase, 'spec-verifier-format-repair');
            assert(checked && !verified);
            assert(!sessionEvents(runDir).some(event => event.type === 'scope_revised'));
            const signed = readSignedStageVerifier({ ...project, phase: 'spec' });
            const draft = executionRequestForInvoke(runDir, ctx.phase + '-' + ctx.attemptId)?.request.write_boundary?.verifierResultPath;
            assert(signed && draft);
            publishFixtureVerifierEvidence({ ...project, phase: 'spec', reportsDir, subjectId: signed.request.subject_id,
              draftPath: path.resolve(root, draft), skipSummaryPatch: true,
              reportText: '| id | status | severity | 证据 |\n|---|---|---|---|\n| acceptance_testable | PASS | BLOCKER | ledger requirement anchor matches AC-1 |\n' });
            verified = true;
            return { phase: ctx.phase, status: 'passed', exitCode: 0, completion_observed: true, stdout: '', stderr: '', command: 'controlled verifier' };
          } },
        }));
      } finally {
        __testing_setInvokeCapabilityGate(null);
        __testing_setRunHarnessPhase(null);
        if (active === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = active;
        if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
      }
      const revisions = sessionEvents(runDir).filter(event => event.type === 'scope_revised');
      assert.deepEqual(revisions.map(event => (event as Json).trigger), [{ phase: 'spec', check_id: 'owned_acceptance_binding' }]);
      const after = issues();
      assert.deepEqual(after.map(row => [row.id, row.owner]), [['CR-001', 'review'], ['CR-002', 'spec']]);
      assert.equal(after[1].item_fingerprint, before[1].item_fingerprint);
      assert(!after[1].verificationRequired);
      if (scenario === 'compatible') {
        const contracts = load('plan').inputs.values.contracts;
        assert(contracts.state === 'resolved' && contracts.binding.dependencies.some(dep =>
          path.resolve(root, dep.path) === contract && dep.sha256 === createHash('sha256').update(fs.readFileSync(contract)).digest('hex')));
      }
      const downstream = load('ut').inputs.values.acceptance;
      assert(downstream.state === 'resolved');
      assert.deepEqual((downstream.value as Json).criteria[0].requirement_ref, anchor);
      acceptance.criteria[0].expected_result = 'unchecked result';
      write(file, acceptance);
      assert.equal(refreshOwnedAcceptanceScopeInput(context, scope, []), undefined, 'a manual edit cannot replace an approved result');
    }),
  })),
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
    name: '9f54a0c7 named predecessor spec locates the terminology that the current original actually uses',
    run: () => withProject((root, fixture) => {
      const spec = featureArtifactPath(root, 'earlier-release', 'spec.md');
      const requirement = path.join(root, 'requirements/current.md');
      fs.writeFileSync(requirement, '失败时回到已有分组入口。\n');
      const blueprint = read(fixture.blueprintFile);
      blueprint.review_summary.background = '上一轮（earlier-release）交付了已有入口。';
      write(fixture.blueprintFile, blueprint);
      fs.writeFileSync(path.join(path.dirname(fixture.blueprintFile), 'component-blueprint.review.md'), '# 评审正文\n正文\n## 技术与追溯参考\n参考\n');
      const manifest = buildInitialDesignGoalManifest({ feature: BLUEPRINT, run_id: 'predecessor-read', adapter: 'generic',
        requirement: '核对原需求。', requirement_source_files: ['requirements/current.md'],
        initial_design: { completion_target: 'feature', requested_results: ['核对原需求。'], requested_phases: [] } }, { projectRoot: root });
      const dispatch = (questioning?: InitialDesignQuestioning) => {
        const material: unknown[] = [], questioningInputs: string[] = [];
        const prompt = initialDesignAuthorInstruction({ projectRoot: root, frameworkRoot: FRAMEWORK, manifest, autonomyAuthorized: true,
          observation: { kind: 'questioning', blueprintPath: fixture.blueprintFile, candidatesPath: path.join(path.dirname(fixture.blueprintFile), 'change-unit-candidates.json'),
            issues: [], questioning }, deliveryRuns: [], material, questioningInputs });
        return { prompt, material: JSON.stringify(material), questioningInputs };
      };
      const resolve = (design = blueprint, refs = [requirement]) => predecessorQuestioningSources(root, BLUEPRINT, design, undefined, refs);
      assert.equal(resolve(), undefined);
      assert(!dispatch().prompt.includes('## 已具名的前序来源'));
      fs.mkdirSync(path.dirname(spec), { recursive: true });
      fs.writeFileSync(spec, [
        '# 前序设计', '## 0. 术语映射表', '', '| 原始术语 | 解释 |', '| --- | --- |',
        '| 分组入口 | 导航链中的已有入口 |', '| 其它选项 | 前序设计另有处理 |', '',
      ].join('\n'));
      const named = resolve();
      assert(named && named.instruction.includes('spec.md#L6 · | 分组入口 | 导航链中的已有入口 |'));
      assert(!named.instruction.includes('其它选项'));
      assert.deepEqual(named.files, [spec]);
      const first = dispatch();
      assert(first.prompt.includes('只用八章正文逐题作答') && first.prompt.indexOf('只用八章正文逐题作答') < first.prompt.indexOf('## 已具名的前序来源'));
      assert(first.material.includes('只用八章正文逐题作答') && first.material.indexOf('只用八章正文逐题作答') < first.material.indexOf('## 已具名的前序来源'));
      for (const visible of [first.prompt, first.material]) {
        assert(visible.includes('doc/features/earlier-release/spec/spec.md#L6') && !visible.includes('导航链中的已有入口'));
      }
      assert(first.questioningInputs.includes(spec));
      const answer = ledgerQuestioningFixture();
      const recheck = dispatch({ original: { invokeId: 'initial-design-questioning-i1', beforeBlueprint: YAML.stringify(blueprint),
        beforeSource: fixture.blueprintFile, output: JSON.stringify(answer), source: path.join(root, 'prior-questioning.json'),
        completed: true, providerId: 'initial-design-questioning', additionalInputs: {}, requireCounterexampleSources: true },
        previous: answer, questioningCurrent: false, questioningResult: null, affectedDependencies: [], validationIssues: [], unavailable: false });
      for (const visible of [recheck.prompt, recheck.material]) assert(visible.includes('spec.md#L6 · | 分组入口 | 导航链中的已有入口 |'));
      assert(recheck.questioningInputs.includes(spec));
      assert(!resolve(blueprint, [])?.instruction.includes('#L6'), 'an unmatched term stays in the source');
      delete blueprint.review_summary.background;
      assert.equal(resolve(), undefined, 'an available spec without a current mention is not discovered');
      write(fixture.blueprintFile, blueprint);
      assert(!dispatch().questioningInputs.includes(spec));
      node(blueprint).current_state_ref = path.relative(root, spec).replace(/\\/g, '/');
      assert.deepEqual(resolve(), named, 'an explicit source reference reaches the same spec');
    }),
  },
  {
    name: '9f54a0c7 fresh CU questioning receives the signed write domain and matching machine results for a real move',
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
      const report = (phase: 'coding' | 'ut', ids: string[]) => {
        const dir = featurePhaseReportsDir(root, feature, phase, FRAMEWORK);
        fs.mkdirSync(dir, { recursive: true });
        const file = path.join(dir, 'script-report.json');
        fs.writeFileSync(file, JSON.stringify({ feature, phase, timestamp: '2026-11-28T05:01:00.000Z',
          checks: ids.map(id => ({ id, status: 'PASS', details: `fixture ${id}` })) }));
        fs.writeFileSync(path.join(dir, 'summary.json'), JSON.stringify({ run_id: manifest.run_id }));
        writePhaseEvidenceManifest(root, resolvePhaseEvidenceManifest({ projectRoot: root, frameworkRoot: FRAMEWORK, feature, phase,
          extraInputs: [moved], extraOutputs: [file, path.join(dir, 'summary.json')] }));
        return file;
      };
      const codingReport = report('coding', ['diff_within_scope', 'coding_compile']);
      report('ut', ['ut_tsc_compiles']);
      const inputs: string[] = [];
      const prompt = () => initialDesignAuthorInstruction({ projectRoot: root, frameworkRoot: FRAMEWORK, manifest: original,
        autonomyAuthorized: true, observation: { kind: 'questioning', issues: [], blueprintPath: fixture.blueprintFile,
          candidatesPath: path.join(path.dirname(fixture.blueprintFile), 'change-unit-candidates.json') },
        deliveryRuns: [{ manifest, events: [{ type: 'agent_invoke_start', phase: 'work-unit-author', invoke_id: invoke, ts: issuedAt, handoff_request: signed.reference }] }],
        questioningInputs: inputs });
      const presented = prompt();
      for (const bit of ['view:development', 'signed_author_request', excluded, 'fixture diff_within_scope', 'fixture coding_compile', 'fixture ut_tsc_compiles']) assert(presented.includes(bit), bit);
      assert(inputs.includes(codingReport) && inputs.some(file => file.endsWith('request-e1.json')));
      fs.appendFileSync(codingReport, '\n');
      assert(!prompt().includes('fixture diff_within_scope'), 'a report outside the signed result bytes is no current check');
    }),
  },
  {
    name: '9f54a0c7 admitted construction reminders enter only the responsible CU plan',
    run: () => withProject((root, fixture) => {
      const blueprint = read(fixture.blueprintFile);
      const report = ledgerQuestioningFixture();
      const [answer, optional, rejected] = report.items;
      const publish = (doc: Json, result = report) => {
        const bytes = Buffer.from(JSON.stringify(result));
        const file = path.join(root, 'doc/reports/request/test/component-design', `questioning-output.${createHash('sha256').update(bytes).digest('hex')}.json`);
        archiveIndependentQuestioningOutput(fixture.blueprintFile, file, bytes);
        refreshBlueprintFingerprints(doc);
        const admission = publishBlueprintQuestioning(doc, result, questioningOriginalRef(root, file),
          { projectRoot: root, canonicalPath: fixture.blueprintFile });
        write(fixture.blueprintFile, doc); fixture.bind();
        return admission;
      };
      answer.answer += '\n施工交接 acceptance:AC-1：先选中项目使按钮可用，再点击保存。';
      answer.verification_refs.push('acceptance:AC-1');
      optional.answer += '\n可把按钮的显示文案缩短。\n施工交接 acceptance:AC-2：另一个验收。';
      optional.verification_refs.push('acceptance:AC-2');
      rejected.answer += '\n施工交接 acceptance:AC-1：不应取用未通过的裁决。';
      rejected.verification_refs.push('acceptance:AC-1');
      rejected.disposition = 'open_decision';
      assert.equal(publish(blueprint).status, 'pass');
      const prompt = (feature: string, phase: 'plan' | 'spec') => buildPhasePrompt(buildGoalManifestFromInput({
        feature, run_id: 'handoff-check', requirement: 'Save the selected ledger entry', start_phase: phase, end_phase: phase,
      }, { projectRoot: root }), root, phase, FRAMEWORK, []);
      const plan = prompt(fixture.feature, 'plan');
      assert(plan.includes('AC-1：先选中项目使按钮可用，再点击保存。'));
      assert(!plan.includes('另一个验收') && !plan.includes('不应取用未通过的裁决') && !plan.includes('缩短'));
      assert(!prompt(fixture.feature, 'spec').includes('先选中项目') && !prompt(BLUEPRINT, 'plan').includes('先选中项目'));

      const original = structuredClone(blueprint);
      const deniedReport = structuredClone(report);
      const denied = deniedReport.items[0];
      denied.disposition = 'blocker'; denied.answer = '原请求明示协议文字，当前 AC-1 缺该观察。';
      assert.equal(publish(original, deniedReport).status, 'blocker');
      assert(!prompt(fixture.feature, 'plan').includes('先选中项目'), 'an actual product denial stays with design');
      const ref = read(fixture.cuFile).design_refs[0];
      const acceptance = (resolveBlueprintTarget(blueprint, ref.target) as Json).acceptance.criteria[0];
      acceptance.expected_result += '，保存前显示原请求的协议文字';
      const returned = report.items[2];
      returned.disposition = 'answered_with_evidence';
      returned.answer = 'Development ownership is supported.';
      assert.equal(publish(blueprint).status, 'pass');
      const projected = deriveBlueprintSkillInput(root, fixture.feature, FRAMEWORK, 'acceptance');
      assert.equal(projected.state, 'resolved', projected.detail);
      assert((projected.value as Json).criteria.find((item: Json) => item.id === 'AC-1').expected_result.includes('协议文字'));
      assert(prompt(fixture.feature, 'plan').includes('先选中项目'));

      const otherId = 'ledger-consumer', otherFeature = deriveChangeUnitFeatureId(BLUEPRINT, otherId);
      const otherFile = featureFilePath(root, otherFeature, 'change-unit.yaml');
      const other = read(otherFile), main = read(fixture.cuFile);
      const otherRef = other.design_refs.find((row: Json) => row.target.id === 'add-entry-scenario');
      const otherTarget = resolveBlueprintTarget(blueprint, otherRef.target) as Json;
      otherTarget.provenance ??= { source_ref: 'requirements/ledger.md', evidence_strength: 'authoritative' };
      otherTarget.acceptance = { criteria: [{ ...acceptance, expected_result: 'Observe the other CU' }] };
      main.design_refs = main.design_refs.filter((row: Json) => row.target.id !== otherRef.target.id);
      write(fixture.cuFile, main);
      other.design_refs = [otherRef];
      other.target_predicates[0].verification_refs = ['acceptance:AC-1'];
      const oldDigest = other.component_blueprint_ref.artifact_sha256, oldSource = other.component_blueprint_ref.source_fingerprint;
      const refresh = () => {
        assert.equal(publish(blueprint).status, 'pass');
        const digest = loadCanonicalBlueprint(root, BLUEPRINT).artifactSha256;
        fs.writeFileSync(otherFile, YAML.stringify(other).split(oldDigest).join(digest).split(oldSource).join(blueprint.source_fingerprint));
      };
      refresh();
      assert(!prompt(fixture.feature, 'plan').includes('先选中项目') && !prompt(otherFeature, 'plan').includes('先选中项目'));
      for (const predicate of main.target_predicates) {
        predicate.verification_refs = predicate.verification_refs.filter((entry: string) => entry !== 'acceptance:AC-1');
      }
      write(fixture.cuFile, main); refresh();
      assert(!prompt(fixture.feature, 'plan').includes('先选中项目') && !prompt(otherFeature, 'plan').includes('先选中项目'),
        'a predicate reference cannot claim another CU’s distinct acceptance criterion with the same ID');
      const criterionField = '/design_views/0/nodes/0/acceptance/criteria/0/expected_result';
      for (const address of ['#' + criterionField, criterionField, 'blueprint:' + criterionField,
        path.relative(root, fixture.blueprintFile).replace(/\\/g, '/') + '#' + criterionField]) {
        answer.verification_refs = ['acceptance:AC-1', address];
        refresh();
        assert(prompt(fixture.feature, 'plan').includes('先选中项目') && !prompt(otherFeature, 'plan').includes('先选中项目'), address);
      }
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
    name: 'daily design content: author self-reported admission cannot hide missing required design evidence',
    run: () => withProject(root => {
      const loaded = loadCanonicalBlueprint(root, BLUEPRINT), doc = structuredClone(loaded.blueprint) as Json;
      delete doc.review_summary.questioning;
      doc.review_summary.admission = { status: 'pass', root_questions_complete: true, current_slice: { contracts_ready: true, design_refs_ready: true }, blocker_refs: [] };
      const derived = writeBackAdmission(doc, { projectRoot: root, canonicalPath: loaded.canonicalPath });
      assert.equal(derived.status, 'blocker'); assert.equal(doc.review_summary.admission.status, 'blocker');
      assert(doc.review_summary.admission.blocker_refs.length > 0);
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
