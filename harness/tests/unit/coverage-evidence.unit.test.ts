import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import * as YAML from 'yaml';
import {
  highestEvidenceSource,
  listUnitBothScopeItems,
  mappingCoversScope,
  mappingBackedByResolvableEvidence,
  dagsAllCharacterization,
  dagLinksScopeId,
  scopeHasResolvableEvidence,
  loadCoverageEvidence,
  readCoverageEvidence,
  coverageEvidenceRel,
  resolveCoverageEvidencePath,
  type CoverageEvidenceFile,
} from '../../scripts/utils/coverage-evidence';
import {
  bindNativeUtInputs,
  checkUtCoverageEvidencePresent,
  inspectCoverageEvidence,
  readUtAcceptanceCases,
  type CoverageEvidenceObservation,
} from '../../scripts/check-ut';
import { buildAcCoverageReport, writeAcCoverageReport } from '../../scripts/utils/ac-coverage-report';
import { acceptanceReviewConflictInstruction, readTaggedAcceptanceStrength, selectSignedAcceptanceReviewVerdict } from '../../scripts/utils/acceptance-review-strength';
import { buildVerifierMaterialView } from '../../scripts/utils/verifier-material';
import { buildVerifierRequest } from '../../scripts/utils/verifier-request';
import { loadVerifierEvidenceForSubject } from '../../scripts/utils/verifier-evidence';
import { publishFixtureVerifierEvidence } from '../utils/verifier-evidence-fixture';
import { validateCoverageEvidenceContent } from '../../scripts/utils/ut-artifact-validate';
import type { UnitCaseResult } from './ut-artifact-validate.unit.test';
import type { CheckContext } from '../../scripts/utils/types';
import { prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { buildGoalManifestFromInput } from '../../scripts/utils/goal-manifest';
import { resolveCapabilityResolutionEntryInput } from '../../scripts/utils/capability-resolution-entry-input';
import { resolveCapabilityInputs } from '../../scripts/utils/capability-resolution';
import { capturePhaseInvocationSnapshot, resolvePhaseWriteBoundary, resolvePhasePathOwnership, renderPhaseWriteBoundaryGuidance } from '../../scripts/utils/phase-write-boundary';
import { workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { loadPhaseEvidenceManifest, phaseEvidenceManifestCandidatePaths, recomputePhaseEvidenceStaleness, resolvePhaseEvidenceManifest, writePhaseEvidenceManifest } from '../../scripts/utils/phase-evidence-manifest';
import { clearFrameworkConfigCache, featurePhaseReportsDir, loadFrameworkConfig } from '../../config';
import { casAcquireRunOwner, ensureRunControl } from '../../scripts/utils/goal-run-control';
import { acceptSessionExecution, issueSessionExecution } from '../../scripts/utils/session-execution-handoff';
import { readCurrentCheckObservation, readReusableCheckResult, resolveCompletionDisposition } from '../../scripts/utils/verify-feature-completion';
import { executedUtChecks } from '../../scripts/utils/ut-execution-evidence';
import { currentRequirementEvidenceSha, executedEvidenceInputs } from '../../scripts/utils/phase-closure-finalizer';
import { loadResolvedProfile } from '../../profile-loader';
import { tryLoadUtHostImpl } from '../../profile-host-loader';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { beginManagedAuthorCheck, finishManagedAuthorCheck } from '../../scripts/utils/managed-goal-invocation';
import { readRetainedManagedAuthorCheck } from '../../harness-runner';
import { retainUtExecutionInputs } from '../../scripts/utils/ut-execution-evidence';

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(msg);
}

function writeCoverageEvidence(projectRoot: string, feature: string, doc: CoverageEvidenceFile): void {
  const file = resolveCoverageEvidencePath(projectRoot, feature);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(doc), 'utf8');
}

function testPriority(): void {
  const available = new Set(['ut_tags', 'dag_ephemeral', 'dag_archived'] as const);
  assert(highestEvidenceSource(available) === 'dag_archived', 'archived wins');
}

function testUnitBothScope(): void {
  const items = listUnitBothScopeItems({
    criteria: [{ id: 'AC-1', ut_layer: 'device' }, { id: 'AC-2', ut_layer: 'unit' }],
    boundaries: [],
  });
  assert(items.length === 1 && items[0].id === 'AC-2', 'only unit/both');
}

function testSignedReviewReuse(): void {
  const issue = 'acceptance_test_strength_AC-1', digest = 'current-material';
  const refuted = { row: { issue, verdict: 'refuted' as const, evidence: 'Current source and assertion' } };
  const confirmed = { row: { issue, verdict: 'confirmed' as const, evidence: 'Actual unmet assertion' } };
  const current = { entries: [confirmed.row], signedSegments: [] };
  assert(selectSignedAcceptanceReviewVerdict([null, refuted], { ...current, entries: [] }, issue, digest).verdict === refuted,
    'a missing or unreadable current row must retain the independently valid older row');
  assert(selectSignedAcceptanceReviewVerdict([null, null], { ...current, entries: [] }, issue, digest).verdict === null,
    'a stale test or production source must not make the older row reusable');
  assert(selectSignedAcceptanceReviewVerdict([null, refuted], { ...current, entries: [confirmed.row, refuted.row] }, issue, digest).verdict === null,
    'an explicit duplicate must not fall back to the earlier answer');
  const conflict = selectSignedAcceptanceReviewVerdict([confirmed, refuted], current, issue, digest);
  assert(conflict.conflicting && !conflict.verdict, 'contradictory real answers require the original independent reviewer');
  const restated = { ...current, signedSegments: [acceptanceReviewConflictInstruction(issue, digest)] };
  assert(selectSignedAcceptanceReviewVerdict([confirmed, refuted], restated, issue, digest).verdict === confirmed,
    'only the signed current resolution can settle the contradiction');
  assert(!selectSignedAcceptanceReviewVerdict([confirmed, refuted], restated, issue, 'changed-source').verdict,
    'a resolved contradiction cannot carry over to changed material');
}

function testDagsAllCharacterizationMixed(): void {
  assert(!dagsAllCharacterization([
    { dag: { flow_type: 'characterization' } },
    { dag: { flow_type: 'usecase_driven' } },
  ]), 'mixed must not skip spec gates');
  assert(dagsAllCharacterization([
    { dag: { flow_type: 'characterization' } },
    { dag: { flow_type: 'characterization' } },
  ]), 'all char should skip');
}

function testMappingNotTrustedWithoutBacking(): void {
  const dags = [{ source: 'ephemeral' as const, dag: { linked_acceptance: ['AC-2'] } }];
  const row = {
    scope_id: 'AC-1',
    scope_kind: 'acceptance_criterion' as const,
    evidence_source: 'dag_ephemeral' as const,
  };
  const root = '/tmp/unused';
  const feat = 'f';
  assert(!mappingBackedByResolvableEvidence(row, dags, false, root, feat), 'dag mapping without dag link');
  assert(!mappingBackedByResolvableEvidence(row, dags, true, root, feat), 'dag source ignores ut tag alone');
  assert(mappingBackedByResolvableEvidence(
    { ...row, scope_id: 'AC-2' },
    dags,
    false,
    root,
    feat,
  ), 'dag link backs dag_ephemeral mapping');
  assert(mappingBackedByResolvableEvidence(
    { scope_id: 'AC-1', scope_kind: 'acceptance_criterion', evidence_source: 'ut_tags' },
    dags,
    true,
    root,
    feat,
  ), 'ut_tags source requires tag');
  assert(dagLinksScopeId(dags[0].dag, 'AC-2'), 'dag link helper');
}

function testDagMappingRequiresDeclaredSourceKind(): void {
  const archived = [{ source: 'archived' as const, dag: { linked_acceptance: ['AC-1'] } }];
  const base = {
    scope_id: 'AC-1',
    scope_kind: 'acceptance_criterion' as const,
  };
  assert(mappingBackedByResolvableEvidence(
    { ...base, evidence_source: 'dag_archived' },
    archived,
    false,
    '/tmp/unused',
    'f',
  ), 'archived declaration resolves from archived DAG');
  assert(!mappingBackedByResolvableEvidence(
    { ...base, evidence_source: 'dag_ephemeral' },
    archived,
    false,
    '/tmp/unused',
    'f',
  ), 'ephemeral declaration must not resolve from archived DAG');
}

function testAcAndBdPrefixesDoNotCrossCover(): void {
  const report = buildAcCoverageReport('demo', {
    criteria: [{ id: 'AC-01', priority: 'P0', ut_layer: 'unit' }],
    boundaries: [{ id: 'BD-01', priority: 'P0', ut_layer: 'unit' }],
  } as never, ['[AC-01] criterion only']);
  assert(report.criteria[0].ut_covered, 'AC-01 should be covered');
  assert(!report.boundaries[0].ut_covered, 'BD-01 must not be covered by AC-01');
}

function testReviewCasesRespectCurrentCoverage(): void {
  const feature = 'demo';
  const ctx = makeCtx('.', feature);
  const first = { id: 'AC-01', priority: 'P0', ut_layer: 'unit', linked_branch: 'persist' };
  const second = { id: 'AC-02', priority: 'P0', ut_layer: 'unit' };
  const third = { id: 'AC-03', priority: 'P0', ut_layer: 'unit' };
  const optional = { id: 'AC-04', priority: 'P2', ut_layer: 'unit' };
  const single = { id: 'AC-05', priority: 'P0', ut_layer: 'unit' };
  const shared = { id: 'AC-06', priority: 'P0', ut_layer: 'unit' };
  const other = { id: 'AC-07', priority: 'P0', ut_layer: 'unit' };
  ctx.featureSpec.acceptance!.criteria = [first, second, third, optional, single, shared, other] as never;
  ctx.featureSpec.useCases = { use_cases: [{ id: 'UC-1', branches: [
    { id: 'repeat', linked_acceptance: [second.id] }, { id: 'persist', linked_acceptance: [third.id] },
  ] }] } as never;
  const file = 'src/test/store.test.ts';
  const tests = ['[BRANCH-persist] actual', '[BRANCH-repeat] actual', '[AC-02][BRANCH-persist] different scope',
    '[BRANCH-persist-extra] similar branch', '[BRANCH-single] sole DAG scope', '[BRANCH-open] shared DAG candidate',
    '[BRANCH-closed] explicit other scope'];
  const content = tests.map(name => `it('${name}', () => { const name = 'persist'; });`).join('\n');
  const coverage: CoverageEvidenceObservation = { status: 'loaded', relPath: 'coverage.json', absPath: '', warnings: [], evidence: {
    schema_version: '1.0', feature, mappings: [
      { scope_id: first.id, scope_kind: 'acceptance_criterion', evidence_source: 'ac_coverage' },
      { scope_id: second.id, scope_kind: 'acceptance_criterion', evidence_source: 'dag_ephemeral', evidence_ref: 'linked.dag.yaml' },
      { scope_id: third.id, scope_kind: 'acceptance_criterion', evidence_source: 'dag_archived', evidence_ref: 'wrong.dag.yaml' },
    ],
  } };
  const resolveCases = readUtAcceptanceCases(ctx, [{ path: file, content }], [
    { path: 'linked.dag.yaml', source: 'ephemeral', raw: '', dag: { use_case: 'UC-1', linked_acceptance: [second.id, third.id], branches: ['repeat', 'persist'] } },
    { path: 'actual.dag.yaml', source: 'archived', raw: '', dag: { linked_acceptance: [third.id], branches: ['repeat'] } },
    { path: 'single.dag.yaml', source: 'ephemeral', raw: '', dag: { linked_acceptance: [single.id],
      nodes: [{ id: 'assert-single', type: 'assertion', linked_branch: 'single' }] } },
    { path: 'shared.dag.yaml', source: 'ephemeral', raw: '', dag: { linked_acceptance: [shared.id, other.id], nodes: [
      { id: 'preserve', type: 'assertion', linked_branch: 'persist' },
      { id: 'open', type: 'assertion', linked_branch: 'open' },
      { id: 'closed', type: 'assertion', linked_branch: 'closed', linked_acceptance: [other.id] },
    ] } },
  ], coverage);
  const names = (item: { id: string }) => resolveCases(item).cases.map(test => test.name).join(', ');
  assert(names(first) === tests[0], 'linked_branch only selects its own exact cases');
  assert(names(second) === [tests[1], tests[2]].join(', '), 'the selected DAG resolves only its own branch from the current UseCase');
  assert(names(third) === '' && resolveCases(third).required, 'wrong DAG reference leaves required coverage unresolved');
  assert(names(optional) === '' && !resolveCases(optional).required, 'an unlinked optional criterion creates no review obligation');
  assert(names(single) === tests[4], 'a sole DAG scope inherits its actual assertion branch');
  assert(names(shared) === tests[5] && 'candidate' in resolveCases(shared).cases[0], 'shared DAG only nominates unassigned cases');
  assert(names(other) === tests[6] && !('candidate' in resolveCases(other).cases[0]), 'another scope keeps its exact assertion');
  const report = buildAcCoverageReport(feature, ctx.featureSpec.acceptance!, [tests[0]]);
  assert(report.criteria[0].it_tags.join() === tests[0], 'formal ac-coverage ties linked_branch to a named case');
}

function testAcCoverageWriteIsSemanticIdempotent(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cov-idempotent-'));
  const feature = 'feat-stable';
  try {
    const acceptance = { criteria: [{ id: 'AC-01', priority: 'P0', ut_layer: 'unit' }], boundaries: [] } as never;
    const first = buildAcCoverageReport(feature, acceptance, ['[AC-01] covered'], () => new Date('2026-01-01T00:00:00Z'));
    const out = writeAcCoverageReport(dir, feature, first);
    const bytes = fs.readFileSync(out, 'utf8');
    const second = buildAcCoverageReport(feature, acceptance, ['[AC-01] covered'], () => new Date('2026-01-02T00:00:00Z'));
    writeAcCoverageReport(dir, feature, second);
    assert(fs.readFileSync(out, 'utf8') === bytes, 'same coverage must preserve bytes');
    assert(second.generated_at === first.generated_at, 'in-memory report must match preserved disk timestamp');
    const changed = buildAcCoverageReport(feature, acceptance, [], () => new Date('2026-01-03T00:00:00Z'));
    writeAcCoverageReport(dir, feature, changed);
    assert(fs.readFileSync(out, 'utf8') !== bytes, 'real coverage change must rewrite report');
    assert(changed.generated_at === '2026-01-03T00:00:00.000Z', 'changed coverage keeps current run time');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testStableCoveragePreservesVerifierSubject(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cov-subject-'));
  const feature = 'feat-subject';
  try {
    const acceptance = { criteria: [{ id: 'AC-01', priority: 'P0', ut_layer: 'unit' }], boundaries: [] } as never;
    const code = path.join(dir, 'src', 'value.ts');
    fs.mkdirSync(path.dirname(code), { recursive: true });
    fs.writeFileSync(code, 'export const value = 1;\n');
    const report = buildAcCoverageReport(feature, acceptance, ['[AC-01] covered'], () => new Date('2026-01-01T00:00:00Z'));
    const coveragePath = writeAcCoverageReport(dir, feature, report);
    const material = () => buildVerifierMaterialView({
      projectRoot: dir, feature, phase: 'ut', gateFingerprint: null, phaseRuleText: 'ut: true', templateText: 'review ut', checks: [],
      contextFiles: [coveragePath, code].map(abs => ({ label: path.relative(dir, abs).replace(/\\/g, '/'), content: '', kind: 'path' as const })),
    });
    const subject = () => buildVerifierRequest({ feature, phase: 'ut', prompt_path: 'prompt.md', prompt_sha256: 'a'.repeat(64), material_sha256: material().material_sha256, gate_fingerprint: null, source_commit_sha: null, worktree_digest: null }).subject_id;
    const firstSubject = subject();
    const reportsDir = path.dirname(coveragePath);
    publishFixtureVerifierEvidence({ projectRoot: dir, reportsDir, feature, phase: 'ut', subjectId: firstSubject, skipSummaryPatch: true });
    writeAcCoverageReport(dir, feature, buildAcCoverageReport(feature, acceptance, ['[AC-01] covered'], () => new Date('2026-01-02T00:00:00Z')));
    assert(subject() === firstSubject, 'identical rerun must preserve verifier subject');
    assert(loadVerifierEvidenceForSubject(dir, feature, 'ut', firstSubject).ok, 'matching verifier report must remain reusable');
    writeAcCoverageReport(dir, feature, buildAcCoverageReport(feature, acceptance, [], () => new Date('2026-01-03T00:00:00Z')));
    assert(subject() !== firstSubject, 'real coverage change must advance verifier subject');
    const coverageSubject = subject();
    fs.writeFileSync(code, 'export const value = 2;\n');
    assert(subject() !== coverageSubject, 'reviewed source change must advance verifier subject');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function setupAcceptanceStrengthProject(mappingPath = 'ut/reports/coverage-evidence.json') {
  const repo = path.resolve(__dirname, '../../..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ut-harness-subject-'));
  const frameworkRoot = path.join(root, 'framework');
  const feature = 'demo';
  const write = (rel: string, body: string): void => { const abs = path.join(root, rel); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, body); };
  const cleanup = (): void => { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); };
  try {
    fs.mkdirSync(frameworkRoot, { recursive: true });
    for (const dir of ['harness', 'skills', 'workflows', 'agents', 'templates', 'docs']) fs.symlinkSync(path.join(repo, dir), path.join(frameworkRoot, dir), process.platform === 'win32' ? 'junction' : 'dir');
    const specs = path.join(frameworkRoot, 'specs');
    if (mappingPath === 'ut/reports/coverage-evidence.json') {
      fs.symlinkSync(path.join(repo, 'specs'), specs, process.platform === 'win32' ? 'junction' : 'dir');
    } else {
      fs.cpSync(path.join(repo, 'specs'), specs, { recursive: true });
      const inventory = path.join(specs, 'artifact-schemas/inventory.yaml');
      const content = fs.readFileSync(inventory, 'utf8');
      fs.writeFileSync(inventory, content.replace('ut/reports/coverage-evidence.json', mappingPath));
    }
    fs.mkdirSync(path.join(frameworkRoot, 'profiles', 'test-ut', 'harness'), { recursive: true });
    fs.symlinkSync(path.join(repo, 'profiles/hmos-app/skills'), path.join(frameworkRoot, 'profiles/test-ut/skills'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(path.join(frameworkRoot, 'profiles/test-ut/profile.yaml'), YAML.stringify({
      name: 'test-ut', display_name: 'UT integration seam', catalog_allowed_module_formats: ['application'], detect: { signature_files: [] }, phases_disabled: [],
      capabilities: { 'coding.compile': { provider: 'none', severity: 'SKIP' }, 'coding.deps_install': { provider: 'none', severity: 'SKIP' }, 'coding.lint': { provider: 'none', severity: 'SKIP' }, 'ut.compile': { provider: 'hvigor_ohostest', severity: 'BLOCKER' }, 'ut.run': { provider: 'hvigor_hypium', severity: 'BLOCKER' }, 'device_test.run': { provider: 'none', severity: 'SKIP' }, 'device_test.build': { provider: 'none', severity: 'SKIP' }, 'device_test.install': { provider: 'none', severity: 'SKIP' }, 'spec.visual_handoff': { provider: 'none', severity: 'SKIP' }, 'spec.ui_spec': { provider: 'none', severity: 'SKIP' }, 'spec.asset_acquisition': { provider: 'none', severity: 'SKIP' }, 'plan.visual_parity': { provider: 'none', severity: 'SKIP' }, 'coding.visual_parity': { provider: 'none', severity: 'SKIP' }, 'device_test.visual_diff': { provider: 'none', severity: 'SKIP' } }, personal_prerequisites: {},
    }));
    fs.writeFileSync(path.join(frameworkRoot, 'profiles/test-ut/harness/profile-path-conventions.js'),
      `module.exports = require(${JSON.stringify(path.join(repo, 'profiles/hmos-app/harness/profile-path-conventions.ts'))});\n`);
    fs.writeFileSync(path.join(frameworkRoot, 'profiles/test-ut/harness/ut-host-impl.js'), [
      "const fs=require('fs'),path=require('path');",
      "const unexpected = () => { throw new Error('this reader fixture does not execute native tests'); };",
      "const walk=d=>fs.existsSync(d)?fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):/\\.test\\.ets$/.test(e.name)?[path.join(d,e.name)]:[]):[];",
      "exports.utHostImpl={loadUtFiles:c=>c.featureSpec.contracts.modules.flatMap(m=>walk(path.join(c.projectRoot,m.package_path,'src','ohosTest','ets','test')).map(p=>({path:path.relative(c.projectRoot,p).replace(/\\\\/g,'/'),content:fs.readFileSync(p,'utf8')}))),partitionUtFiles:(c,a)=>({all:a,scoped:a,scopeSources:['production-test-profile']}),checkUtFileNaming:unexpected,checkUtFrameworkImport:unexpected,checkUtTscCompiles:unexpected,checkUtHvigorBuild:unexpected,checkUtHvigorTest:unexpected,checkTestRegistration:unexpected,isSuiteEntryShim:()=>false};",
    ].join('\n'));
    write('framework.config.json', JSON.stringify({ schema_version: '1.1', project_name: 'UT subject', materialized_adapters: ['codex'], project_profile: { name: 'test-ut' }, active_workflow: 'obligation-driven', evidence_profile: 'strict', paths: { features_dir: 'doc/features' }, architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }], module_inner_layers: ['main'] } }));
    write('framework.local.json', JSON.stringify({ schema_version: '1.0', agent_adapter: 'codex' }));
    write('AGENTS.md', '# fixture\n');
    const sourceRel = 'src/demo/value.ts'; const testRel = 'src/demo/src/ohosTest/ets/test/value.test.ets';
    write(sourceRel, 'export const value = 1;\n'); write('src/demo/helper.ts', 'export const helper = 1;\n'); write('src/demo/model.ts', 'export type Model = number;\n');
    write(`doc/features/${feature}/contracts.yaml`, YAML.stringify({ feature, source: 'approved', version: '1', modules: [{ name: 'demo', layer: 'src', package_path: 'src/demo' }], files: [sourceRel, testRel], module_dependencies: {}, data_models: [], interfaces: [], components: [], prd_to_code_traceability: [{ prd_id: 'AC-1', key_files: [sourceRel] }] }));
    write(`doc/features/${feature}/acceptance.yaml`, YAML.stringify({ feature, source: 'approved', version: '1', criteria: [{ id: 'AC-1', description: 'value', priority: 'P1', testable: true, verification_steps: ['read'], expected_result: '1', ut_layer: 'unit', ut_focus: 'value' }], boundaries: [] }));
    write(`doc/features/${feature}/spec/spec.md`, '# spec\n'); write(`doc/features/${feature}/plan/plan.md`, '# plan\n');
    write('src/demo/test/dag/value.dag.yaml', YAML.stringify({ flow_id: 'value', flow_name: 'value', module: 'demo', entry_point: { module: 'demo', file: sourceRel, function: 'value' }, linked_acceptance: ['AC-1'], nodes: [{ id: 'assert', type: 'assertion', description: 'value', source: { file: sourceRel, function: 'value' }, linked_acceptance: ['AC-1'], assertions: [{ type: 'state_check', target: 'value', expected: '1' }], next: [] }] }));
    write(`doc/features/${feature}/ut/testability-audit.md`, '```yaml\nrecords:\n  - acceptance_id: AC-1\n    entry_point: {file: src/demo/value.ts, symbol: value}\n    testability_level: L1\n    dependencies:\n      - {name: Math, kind: pure}\n    verdict: testable\n```\n');
    write(`doc/features/${feature}/${mappingPath}`, JSON.stringify({ schema_version: '1.0', feature, primary_evidence_source: 'ut_tags', sources: { ut_tags: [testRel] }, mappings: [{ scope_id: 'AC-1', scope_kind: 'acceptance_criterion', evidence_source: 'ut_tags' }] }));
    // `framework/` is a junction onto the whole repo: letting `git add -A` walk it floods stderr with
    // CRLF warnings on autocrlf hosts, spawnSync dies on ENOBUFS, the index.lock stays and the baseline
    // commit silently never happens (every src file then reads as "untracked mutation").
    write('.gitignore', 'framework/\n');
    spawnSync('git', ['init', '-q'], { cwd: root }); spawnSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root }); spawnSync('git', ['config', 'user.name', 'Test'], { cwd: root }); spawnSync('git', ['add', '-A'], { cwd: root }); spawnSync('git', ['commit', '-qm', 'baseline'], { cwd: root });
    clearFrameworkConfigCache();
    write(testRel, "import { describe, it, expect } from '@ohos/hypium';\ndescribe('Value',()=>{it('[AC-1] reads value',0,()=>{expect(1).assertEqual(1);});});\n");
    return { root, frameworkRoot, feature, write, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  }
}

function testAcceptanceStrengthApplicability(): void {
  const { root, frameworkRoot, feature, write, cleanup } = setupAcceptanceStrengthProject();
  try {
    const { scope: executionScope } = prepareFeatureScopeCandidate({ projectRoot: root, frameworkRoot, feature,
      completionTarget: 'feature', requestedResults: ['unit evidence'], requestedPhases: ['coding', 'review', 'ut'],
      requirement: 'verify value', overwrite: true, impact: { userVisibleBehaviorChange: false, reason: 'unit only', basisPaths: ['src/demo/value.ts'] } });
    const input = { projectRoot: root, frameworkRoot, feature, executionScope, runId: 'strength-applicability' };
    const profileDir = path.join(frameworkRoot, 'profiles/generic');
    fs.renameSync(path.join(frameworkRoot, 'profiles/test-ut'), profileDir);
    const profileFile = path.join(profileDir, 'profile.yaml');
    const profile = { ...YAML.parse(fs.readFileSync(profileFile, 'utf8')), name: 'generic' };
    const cfg = JSON.parse(fs.readFileSync(path.join(root, 'framework.config.json'), 'utf8'));
    write('framework.config.json', JSON.stringify({ ...cfg, project_profile: { name: 'generic' } }));
    clearFrameworkConfigCache();
    fs.writeFileSync(profileFile, YAML.stringify({ ...profile, phases_disabled: ['ut'] }));
    assert(readTaggedAcceptanceStrength(input).length === 0, 'disabled UT has no named assertion strength obligation');
    fs.writeFileSync(profileFile, YAML.stringify({ ...profile, capabilities: { ...profile.capabilities, 'ut.run': { provider: 'none', severity: 'SKIP' } } }));
    assert(readTaggedAcceptanceStrength(input).length === 0, 'native execution SKIP preserves the ordinary completion path');
    fs.writeFileSync(profileFile, YAML.stringify(profile));
    const host = path.join(profileDir, 'harness/ut-host-impl.js');
    fs.renameSync(host, host + '.off');
    const missingHost = readTaggedAcceptanceStrength(input)[0];
    assert(missingHost?.issue === 'ut_profile_host_missing' && 'gap' in missingHost && missingHost.gap.owner === 'framework',
      'a profile with required native UT must retain a real missing host gap');
    fs.renameSync(host + '.off', host);
    const current = readTaggedAcceptanceStrength(input)[0];
    assert(current?.issue === 'acceptance_test_strength_AC-1' && !('gap' in current) && !current.passed,
      'an active generic-named profile must require independent review of current named UT');
    const withoutBinding = { ...executionScope, obligations: executionScope.obligations.map(item => ({ ...item, basis: [] })) };
    assert(readTaggedAcceptanceStrength({ ...input, executionScope: withoutBinding }).length === 0,
      'an observation scope without a selected acceptance input has no assertion subject');
    fs.unlinkSync(path.join(root, 'doc/features', feature, 'acceptance.yaml'));
    const missingAcceptance = readTaggedAcceptanceStrength(input)[0];
    assert(missingAcceptance && 'gap' in missingAcceptance && missingAcceptance.gap.owner === 'spec' && missingAcceptance.gap.action === 'verify',
      'a selected acceptance input which has become unreadable must retain a recoverable spec gap');
  } finally {
    cleanup();
  }
}

const STRENGTH_TEST = 'src/demo/src/ohosTest/ets/test/value.test.ets';
const STRENGTH_MAIN = 'src/demo/value.ts';
const STRENGTH_HELPER = 'src/demo/helper.ts';
const STRENGTH_MODEL = 'src/demo/model.ts';

function prepareSignedStrengthReview(f: ReturnType<typeof setupAcceptanceStrengthProject>, ids: string[], names = ids.map(id => `[${id}] reads current value`)) {
  const { root, frameworkRoot, feature, write } = f;
  const base = `doc/features/${feature}`;
  const report = `${base}/review/review-report.md`;
  const relative = (file: string) => path.relative(root, file).replace(/\\/g, '/');
  const items = ids.map(id => ({ id, priority: 'P1', description: id, ut_layer: 'unit', ut_focus: 'read value' }));
  write(`${base}/acceptance.yaml`, YAML.stringify({ feature, source: 'approved', version: '1',
    criteria: items.filter(item => item.id.startsWith('AC-')).map(item => ({ ...item, testable: true, verification_steps: ['read'], expected_result: '1' })),
    boundaries: items.filter(item => item.id.startsWith('BD-')).map(item => ({ ...item, prd_exception: item.id,
      scenario: 'read value', handling: 'return value', expected_behavior: '1' })) }));
  write(`${base}/ut/reports/coverage-evidence.json`, JSON.stringify({ schema_version: '1.0', feature, primary_evidence_source: 'ut_tags',
    sources: { ut_tags: [STRENGTH_TEST] }, mappings: ids.map(id => ({ scope_id: id, scope_kind: id.startsWith('AC-') ? 'acceptance_criterion' : 'boundary', evidence_source: 'ut_tags' })) }));
  write(STRENGTH_TEST, "import { describe, it, expect } from '@ohos/hypium';\n" + names.map(name =>
    `it(${JSON.stringify(name)}, 0, () => { expect(1).assertEqual(1); });\n`).join(''));
  const { scope: executionScope } = prepareFeatureScopeCandidate({ projectRoot: root, frameworkRoot, feature,
    completionTarget: 'feature', requestedResults: ['unit evidence'], requestedPhases: ['coding', 'review', 'ut'],
    requirement: 'verify value', overwrite: true, impact: { userVisibleBehaviorChange: false, reason: 'unit only', basisPaths: [STRENGTH_MAIN] } });
  const runId = 'acceptance-strength-answer';
  const input = { projectRoot: root, frameworkRoot, feature, runId, executionScope, chain: executionScope.phase_chain };
  const manifest = buildGoalManifestFromInput({ feature, run_id: runId, execution_scope: executionScope, chain_override: executionScope.phase_chain,
    unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
  createGoalRun({ projectRoot: root, manifest, chain: executionScope.phase_chain });
  const runDir = path.resolve(root, manifest.report_dir);
  const runControl = ensureRunControl(runDir, runId);
  const owner = casAcquireRunOwner(runDir, runId, runControl.current_epoch, { kind: 'session', owner_id: 'signed-strength-fixture', lease_ms: 60_000 });
  if (!owner.ok) throw new Error('unable to establish Review session owner');
  const read = () => readTaggedAcceptanceStrength(input).flatMap(row => 'gap' in row ? [] : [row]);
  const questions = read();
  assert(questions.length === ids.length, JSON.stringify(readTaggedAcceptanceStrength(input)));
  const material = Object.fromEntries(questions.map(question => [question.issue, [question.digest]]));
  const append = (event: Record<string, unknown>) => fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
  let round = 0;
  const handBack = (answer: string | undefined, files: string[] = [], excluded: string[] = []) => {
    const invokeId = `review-i${++round}`;
    const boundary = resolvePhaseWriteBoundary({ ...input, phaseOrder: executionScope.phase_chain, track: 'full',
      profileDir: path.join(frameworkRoot, 'profiles/test-ut'), productLayerDirs: ['src'], executionRole: 'verifier', verifierResultPath: report });
    const snapshotOptions = { runtimeExcluded: [manifest.report_dir, ...excluded], includeFiles: [STRENGTH_TEST, ...files] };
    const preSnapshot = capturePhaseInvocationSnapshot(boundary, snapshotOptions);
    assert(!preSnapshot.failureReason, preSnapshot.failureReason ?? '');
    append({ type: 'agent_invoke_start', phase: 'review', purpose: 'review', invoke_id: invokeId, attempt_id: invokeId,
      owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
    const issued = issueSessionExecution({ context: { runId, feature, workflowId: 'obligation-driven', track: 'full', chain: executionScope.phase_chain,
      phase: 'review', attemptId: invokeId, owner: { ...owner.token, kind: 'session' }, projectRoot: root, frameworkRoot, runDir, reportDir: manifest.report_dir,
      adapter: 'codex', workInput: { material: { purpose: 'review', segments: [], acceptanceReview: material,
        acceptanceReviewFiles: snapshotOptions.includeFiles } }, instruction: 'Read the signed test and source and answer each issued question.', childEnv: {},
      runtimeFacts: { receiptRequired: false, resume: false, successor: false } }, invokeId, purpose: 'review', emit: append,
      gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot, writeBoundary: boundary, snapshotOptions });
    if (answer !== undefined) write(report, answer);
    acceptSessionExecution({ runDir, issued, report: { phase: 'review', status: 'passed', details: 'Fixture Review finished.' }, emit: append });
  };
  const ut = { ...input, phase: 'ut' as const };
  const utBindings = () => {
    const bridge = resolveCapabilityResolutionEntryInput({ ...ut, featuresDir: 'doc/features', goalRunId: runId });
    const resolvedInputs = resolveCapabilityInputs({ ...ut, track: 'full', ...bridge }).inputs;
    if (!resolvedInputs) throw new Error('UT evidence must bind the formal capability inputs');
    return { resolvedInputs, factsContext: bridge.factsContext, requirementSha: currentRequirementEvidenceSha({ ...ut, resolvedInputs }) };
  };
  const publishUt = (afterExecution?: () => void, passedNames = names) => {
    const bindings = utBindings();
    const profile = loadResolvedProfile(root, loadFrameworkConfig(root), frameworkRoot);
    const host = tryLoadUtHostImpl(profile.profileDir);
    if (!host) throw new Error('UT profile fixture unavailable');
    let native: Parameters<NonNullable<CheckContext['bindNativeUtInputs']>>[0] | undefined;
    const ctx = { ...makeCtx(root, feature), ...ut, resolvedInputs: bindings.resolvedInputs, resolvedProfile: profile,
      featureSpec: new SpecLoader(root, undefined, undefined, frameworkRoot).loadFeatureSpec(feature),
      bindNativeUtInputs: (input: NonNullable<typeof native>) => { native = input; } };
    bindNativeUtInputs(ctx, host, host.loadUtFiles(ctx));
    if (!native) throw new Error('UT snapshot not captured');
    const originals = [`${base}/ut/reports/native-original.log`];
    const reports = featurePhaseReportsDir(root, feature, 'ut', frameworkRoot);
    write(originals[0], 'Fixture native result for the named cases.\n');
    const checks = executedUtChecks(root, names.map(test => ({ path: STRENGTH_TEST, test })), passedNames.map(test => ({ suite: 'Value', test })), originals);
    write(relative(path.join(reports, 'script-report.json')), JSON.stringify({ feature, phase: 'ut', timestamp: new Date().toISOString(), checks: [{ id: 'ut_hvigor_test', status: 'PASS' }, ...checks] }));
    write(relative(path.join(reports, 'summary.json')), JSON.stringify({ feature, phase: 'ut', run_id: runId, verdict: 'PASS' }));
    afterExecution?.();
    const evidence = resolvePhaseEvidenceManifest({ ...ut, ...bindings,
      extraInputs: [...executedEvidenceInputs(root, feature, 'ut', frameworkRoot), ...native.paths] });
    native.assertCurrent(evidence.inputs);
    writePhaseEvidenceManifest(root, evidence);
    return evidence;
  };
  const publishManagedUt = () => {
    const attemptId = 'managed-ut', phase = 'work-unit-author', invokeId = `${phase}-${attemptId}`;
    append({ type: 'agent_invoke_start', phase, invoke_id: invokeId, attempt_id: attemptId,
      owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
    issueSessionExecution({ context: { runId, feature, workflowId: 'obligation-driven', track: 'full', chain: executionScope.phase_chain,
      phase, attemptId, owner: { ...owner.token, kind: 'session' }, projectRoot: root, frameworkRoot, runDir, reportDir: manifest.report_dir,
      adapter: 'codex', childEnv: {}, runtimeFacts: { receiptRequired: false, resume: false, successor: false } },
      invokeId, purpose: phase, emit: append, gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null, writeBoundary: null });
    const env = { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT_PHASE: phase, MAISON_GOAL_ATTEMPT: attemptId };
    const prior = Object.fromEntries(Object.keys(env).map(name => [name, process.env[name]]));
    Object.assign(process.env, env);
    try {
      const managed = beginManagedAuthorCheck(ut);
      const original = publishUt();
      const manifestSha256 = loadPhaseEvidenceManifest(root, feature, 'ut')!.fileSha256;
      const inputs = readCurrentCheckObservation(ut).publishedInputs;
      if (!inputs) throw new Error('managed UT manifest must publish original checked inputs');
      finishManagedAuthorCheck(managed, { manifestSha256, exitCode: 0, verdict: 'PASS', inputs,
        stablePaths: original.inputs.map(entry => entry.path) });
      append({ type: 'agent_invoke_end', phase, invoke_id: invokeId, exit_code: 0, status: 'passed', completion_observed: true });
      return original;
    } finally {
      for (const [name, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    }
  };
  const retainedUt = () => readRetainedManagedAuthorCheck({ ...ut, ...utBindings() })?.utInputs;
  const republishUt = (source: NonNullable<ReturnType<typeof retainedUt>>) => {
    const result = resolvePhaseEvidenceManifest({ ...ut, ...utBindings(), extraInputs: source.map(entry => entry.path) });
    retainUtExecutionInputs(result, source);
    writePhaseEvidenceManifest(root, result);
    return result;
  };
  return { read, handBack, publishUt, publishManagedUt, retainedUt, republishUt, names, reuseUt: () => readReusableCheckResult(ut),
    results: () => resolveCompletionDisposition(input).completionBlocking.filter(problem => problem.id.startsWith('acceptance_test_strength_')) };
}

function testRetainedManagedUtPreservesAllOriginalInputs(): void {
  const fixture = setupAcceptanceStrengthProject();
  try {
    const support = 'src/demo/src/ohosTest/ets/test/TestSupport.ets';
    fixture.write(support, 'export const expectedValue = 1;\n');
    const { handBack, publishManagedUt, retainedUt, republishUt, names, reuseUt } = prepareSignedStrengthReview(fixture, ['AC-1']);
    handBack(strengthAnswerReport([{ issue: 'acceptance_test_strength_AC-1', verdict: 'refuted', production_paths: [STRENGTH_MAIN],
      evidence: `\`${STRENGTH_TEST}:2\` it(${JSON.stringify(names[0])}) 核对 \`${STRENGTH_MAIN}:1\`。` }]), [STRENGTH_MAIN]);
    const original = publishManagedUt();
    const bound = original.inputs.find(entry => entry.path === support);
    const retained = retainedUt();
    if (!bound || !retained) throw new Error('managed checker must qualify its old report and native test helper');
    assert(retained.some(entry => entry.path === support), 'retaining the managed result preserves its native helper outside contracts');
    fixture.write(support, 'export const expectedValue = 2;\n');
    try {
      republishUt(retained);
      throw new Error('new input bytes did not invalidate the retained report');
    } catch (error) {
      assert(String(error).includes(support), String(error));
    }
    fixture.write(support, 'export const expectedValue = 1;\n');
    const published = republishUt(retained);
    assert(JSON.stringify(published.inputs) === JSON.stringify(original.inputs) && !!reuseUt(),
      'the new publication carries the complete original input list and digests');
    fixture.write(support, 'export const expectedValue = 2;\n');
    assert(!reuseUt(), 'changing an original native assertion helper invalidates the republished result');
  } finally { fixture.cleanup(); }
}

function strengthAnswerReport(rows: Array<Record<string, unknown>>) {
  return '# Independent review\n\n```issue-verification\n' + YAML.stringify(rows, { lineWidth: 0 }) + '```\n';
}

function testSignedStrengthAnswerDependencies(): void {
  const fixture = setupAcceptanceStrengthProject();
  try {
    const ids = ['AC-3', 'AC-4', 'AC-9', 'AC-10', 'BD-1', 'BD-2', 'BD-3', 'BD-4', 'BD-5'];
    const storageCase = '[AC-9] reads the stored value';
    const names = [...ids.map(id => `[${id}] reads current value`), storageCase];
    const { read, handBack, publishUt, reuseUt, results } = prepareSignedStrengthReview(fixture, ids, names);
    const confirmed = ['AC-4', 'AC-10'];
    handBack(strengthAnswerReport(ids.map((id, index) => ({
      issue: `acceptance_test_strength_${id}`,
      verdict: confirmed.includes(id) ? 'confirmed' : 'refuted',
      evidence: `用例 it(${JSON.stringify(names[index])}) ${id === 'AC-9' ? `与 it(${JSON.stringify(storageCase)}) ` : ''}对照 \`${STRENGTH_MAIN}:1\` 的断言。`,
      production_paths: index === 0 ? [STRENGTH_MAIN, STRENGTH_HELPER, STRENGTH_TEST] : [STRENGTH_MAIN],
    }))), [STRENGTH_MAIN, STRENGTH_HELPER]);
    const admitted = read();
    assert(admitted.length === 9 && admitted.every(row => row.attempted && row.verdict && !row.passed && !row.rejectionReason), JSON.stringify(admitted));
    const needed = results();
    assert(needed.length === 9 && needed.every(problem => problem.owner === 'ut'
      && problem.action === (confirmed.some(id => problem.id.endsWith(`_${id}`)) ? 'repair' : 'verify')), JSON.stringify(needed));

    const ordinary = publishUt(undefined, names.filter(name => name !== storageCase));
    assert(!ordinary.inputs.some(input => input.path === STRENGTH_HELPER) && !!reuseUt(),
      'review-only dependencies do not affect ordinary UT inputs or result reuse');
    assert(read().filter(row => row.passed).length === 6 && results().some(problem => problem.id.endsWith('_AC-9') && problem.action === 'verify'),
      'a multi-case answer still needs the missing named result');

    publishUt();
    assert(read().filter(row => row.passed).length === 7 && results().length === 2, 'effective named runs close only the seven refuted answers');
    fixture.write(STRENGTH_HELPER, 'export const helper = 2;\n');
    const current = read();
    assert(!!reuseUt() && current.filter(row => row.passed).length === 6, 'a review-only dependency change leaves the unrelated answers and execution reusable');
    assert(current.filter(row => !row.attempted).length === 1 && current.find(row => row.issue.endsWith('_AC-3'))?.rejectionReason?.includes(STRENGTH_HELPER) === true,
      'the answer that uses the changed file is reissued with its specific reason');
    fs.unlinkSync(path.join(fixture.root, STRENGTH_HELPER));
    assert(read().find(row => row.issue.endsWith('_AC-3'))?.rejectionReason?.includes(STRENGTH_HELPER) === true,
      'a deleted signed dependency remains visible to the original question');
  } finally { fixture.cleanup(); }
}

function testSignedStrengthAnswerReasons(): void {
  const fixture = setupAcceptanceStrengthProject();
  try {
    const ids = Array.from({ length: 9 }, (_, index) => `AC-${index + 1}`);
    const { read, handBack, names } = prepareSignedStrengthReview(fixture, ids);
    const row = (index: number, changes: Record<string, unknown> = {}) => ({
      issue: `acceptance_test_strength_${ids[index]}`, verdict: 'refuted',
      evidence: `it('${names[index]}') cites \`${STRENGTH_MAIN}:1\`.`, production_paths: [STRENGTH_MAIN], ...changes,
    });
    handBack(undefined);
    assert(read().every(answer => !answer.attempted && answer.rejectionReason?.includes('未交回可核对的答卷原件')),
      'a completed signed Review with no changed output gives a reason for each issued question');
    handBack('# Review\n\n```issue-verification\n- issue: [\n```\n');
    assert(read().every(answer => !answer.attempted && answer.rejectionReason?.includes('YAML不可解析')),
      'an unreadable signed answer block gives a reason for each issued question');
    handBack(strengthAnswerReport([
      row(0, { evidence: `it('${names[0]}') cites an undeclared file \`${STRENGTH_MODEL}:1\`; \`${STRENGTH_MAIN}\`.` }),
      row(1, { evidence: `it('${names[1]} wrong') and \`${STRENGTH_MAIN}:1\`.` }),
      row(2, { production_paths: [STRENGTH_MAIN, STRENGTH_TEST, 'notes.md', '../outside.ts', 42] }),
      row(3, { production_paths: [STRENGTH_TEST], evidence: `it('${names[3]}') cites only \`${STRENGTH_TEST}:5\`.` }),
      row(4, { verdict: 'confirmed', production_paths: [] }),
      row(5), row(5),
      row(7, { verdict: 'unclear', evidence: 'The original assertion has an undisclosed fixture.' }),
      row(8, { evidence: `it('${names[8]}') cites \`${STRENGTH_MAIN}:999\`.` }),
    ]), [STRENGTH_MAIN, STRENGTH_MODEL]);
    const answers = read();
    const expected = [[0, '有效源码行'], [1, '准确名称'], [3, '有效源码行'], [5, '多条答复'], [6, '缺少该题'], [8, '证据行号不存在']] as const;
    for (const [index, fragment] of expected) {
      const answer = answers.find(item => item.issue === `acceptance_test_strength_${ids[index]}`);
      assert(!!answer && !answer.attempted && answer.rejectionReason?.includes(fragment) === true, JSON.stringify(answer));
    }
    assert(answers.filter(item => item.attempted).map(item => item.verdict?.verdict).join(',') === 'refuted,confirmed,unclear',
      'the valid mixed-list refutation, the confirmed gap and the explicit uncertainty remain usable');
    assert(answers.every(item => item.priorProduction.every(file => file === STRENGTH_MAIN)), 'ignored declarations do not become tracked inputs');
  } finally { fixture.cleanup(); }
}

function testSignedStrengthAnswersWithQuotedNames(): void {
  const fixture = setupAcceptanceStrengthProject();
  try {
    const ids = ['AC-1', 'AC-2', 'AC-3'];
    const names = [`[AC-1] loads "card" and calls it('setup')`, "[AC-2] rejects someone else's card", '[AC-3] stores "José\'s card"'];
    const longer = `${names[0]} with a different fixture`;
    const embedded = `prints the text it(${JSON.stringify(names[0])}) when debugging`;
    const historical = 'src/demo/src/ohosTest/ets/test/historical.test.ets';
    fixture.write(historical, [longer, embedded].map(name => `it(${JSON.stringify(name)}, 0, () => { expect(true).assertTrue(); });\n`).join(''));
    const git = (args: string[]) => spawnSync('git', args, { cwd: fixture.root });
    assert(git(['add', historical]).status === 0 && git(['commit', '-qm', 'historical unselected case']).status === 0, 'baseline the distinct longer case');
    const { read, handBack } = prepareSignedStrengthReview(fixture, ids, names);
    const answer = (id: string, index: number, citation: string) => ({ issue: `acceptance_test_strength_${id}`, verdict: 'refuted', production_paths: [STRENGTH_MAIN],
      evidence: `\`${STRENGTH_TEST}:${index + 2}\` ${citation} 核对 \`${STRENGTH_MAIN}:1\`。` });
    handBack(strengthAnswerReport(ids.map((id, index) => answer(id, index,
      index === 0 ? `在用例 ${names[index]} 中` : `it(${JSON.stringify(names[index])})`))), [STRENGTH_MAIN]);
    const rows = read();
    assert(rows.length === 3 && rows.every(row => row.verdict?.verdict === 'refuted' && !row.rejectionReason), JSON.stringify(rows));
    const first = () => read().find(row => row.issue === 'acceptance_test_strength_AC-1');
    for (const historicalName of [longer, embedded]) {
      handBack(strengthAnswerReport([answer(ids[0], 0, `在用例 ${historicalName} 中`)]), [STRENGTH_MAIN]);
      const longerOnly = first();
      assert(!!longerOnly && !longerOnly.attempted && longerOnly.rejectionReason?.includes('准确名称') === true,
        'the historical longer case name does not cite the currently selected shorter case');
    }
    handBack(strengthAnswerReport([answer(ids[0], 0, `在用例 ${embedded} 中看到区别。当前依据 it(${JSON.stringify(names[0])})`)]), [STRENGTH_MAIN]);
    assert(first()?.verdict?.verdict === 'refuted', 'a separate genuine citation outside the historical case name is sufficient');
  } finally { fixture.cleanup(); }
}

function testSignedStrengthOmissionKeepsLatestExplicitAnswer(): void {
  const fixture = setupAcceptanceStrengthProject();
  try {
    const { read, handBack, publishUt, names } = prepareSignedStrengthReview(fixture, ['AC-1', 'AC-2']);
    const valid = names.map((name, index) => ({ issue: `acceptance_test_strength_AC-${index + 1}`, verdict: 'refuted', production_paths: [STRENGTH_MAIN],
      evidence: `\`${STRENGTH_TEST}:${index + 2}\` it(${JSON.stringify(name)}) 对照 \`${STRENGTH_MAIN}:1\`。` }));
    const get = () => read().find(outcome => outcome.issue === valid[0].issue)!;
    handBack(strengthAnswerReport(valid), [STRENGTH_MAIN]);
    publishUt();
    assert(get().passed, 'signed refuted judgment and actual case evidence close the acceptance');
    handBack(undefined, [STRENGTH_MAIN]);
    assert(get().passed, 'a missing newer handback retains the last explicit valid answer');
    const { verdict: _missing, ...invalid } = valid[0];
    handBack(strengthAnswerReport([invalid]), [STRENGTH_MAIN]);
    assert(!get().passed && get().rejectionReason?.includes('verdict 缺失') === true, 'an explicit invalid answer blocks the previous pass');
    handBack(undefined, [STRENGTH_MAIN]);
    assert(!get().passed && get().rejectionReason?.includes('verdict 缺失') === true, 'a later missing handback cannot reopen the previous pass');
    handBack(strengthAnswerReport([valid[1]]), [STRENGTH_MAIN]);
    assert(!get().passed && get().rejectionReason?.includes('verdict 缺失') === true && read().find(row => row.issue === valid[1].issue)?.passed === true,
      'a signed answer to a sibling cannot erase the rejection or withdraw the genuinely valid sibling');
  } finally { fixture.cleanup(); }
}

function testSignedStrengthRemembersLaterDependencyBinding(): void {
  const fixture = setupAcceptanceStrengthProject();
  try {
    const { read, handBack, names } = prepareSignedStrengthReview(fixture, ['AC-1']);
    handBack(strengthAnswerReport([{ issue: 'acceptance_test_strength_AC-1', verdict: 'refuted',
      evidence: `\`${STRENGTH_TEST}:2\` it('${names[0]}') cites \`${STRENGTH_MAIN}:1\`.`, production_paths: [STRENGTH_MAIN, STRENGTH_HELPER] }]),
    [STRENGTH_MAIN], [STRENGTH_HELPER]);
    const [first] = read();
    assert(first.rejectionReason?.includes(`未纳入该轮签发快照：${STRENGTH_HELPER}`) === true && first.priorProduction.includes(STRENGTH_HELPER),
      'a real dependency named in the first answer can be explicitly signed on the second delivery');
    handBack(undefined, [STRENGTH_MAIN, STRENGTH_HELPER]);
    fs.unlinkSync(path.join(fixture.root, STRENGTH_HELPER));
    const [afterDeletion] = read();
    assert(!afterDeletion.attempted && afterDeletion.priorProduction.includes(STRENGTH_HELPER),
      'a real deletion is still an input change when the second signed Review did not repeat the dependency declaration');
  } finally { fixture.cleanup(); }
}

function testInventoryPathAcrossUtConsumers(): void {
  const mappingPath = 'ut/reports/custom/coverage-evidence.json';
  const { root, frameworkRoot, feature, write, cleanup } = setupAcceptanceStrengthProject(mappingPath);
  try {
    const base = `doc/features/${feature}`;
    const rel = `${base}/${mappingPath}`;
    const file = path.join(root, rel);
    const bytes = fs.readFileSync(file, 'utf8');
    const { scope } = prepareFeatureScopeCandidate({ projectRoot: root, frameworkRoot, feature,
      completionTarget: 'feature', requestedResults: ['unit evidence'], requestedPhases: ['coding', 'review', 'ut'],
      requirement: 'verify value', overwrite: true, impact: { userVisibleBehaviorChange: false, reason: 'unit only', basisPaths: ['src/demo/value.ts'] } });
    const runId = 'fresh-ut-inventory';
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, execution_scope: scope, chain_override: scope.phase_chain,
      unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
    createGoalRun({ projectRoot: root, manifest, chain: scope.phase_chain });
    const checkCtx = { ...makeCtx(root, feature), frameworkRoot };
    const start = { projectRoot: root, frameworkRoot, feature, phase: 'ut' as const };
    const boundary = resolvePhaseWriteBoundary({ ...start, runId, executionRole: 'author', executionScope: scope, phaseOrder: scope.phase_chain,
      track: 'full', profileDir: path.join(frameworkRoot, 'profiles/test-ut'), productLayerDirs: ['src'] });
    assert(workUnitMayWritePath(boundary, rel) && resolvePhasePathOwnership(boundary, rel).owner === 'ut'
      && renderPhaseWriteBoundaryGuidance(boundary, 'ut').join('\n').includes(rel), 'signed writer and brief must use the inventory path');
    for (const former of [`${base}/ut/reports/coverage-evidence.json`, `${base}/coverage-evidence.json`]) {
      assert(!workUnitMayWritePath(boundary, former), `the inventory move must revoke ${former}`);
      write(former, bytes);
    }
    assert(coverageEvidenceRel(root, feature, frameworkRoot) === rel && inspectCoverageEvidence(checkCtx).status === 'loaded', 'reader must use the inventory path');
    const bridge = () => resolveCapabilityResolutionEntryInput({ ...start, featuresDir: 'doc/features', goalRunId: runId });
    const resolved = () => resolveCapabilityInputs({ ...start, track: 'full', ...bridge() }).inputs!;
    const current = resolved();
    assert(current.context.required_outputs.includes(mappingPath), JSON.stringify(current.context));
    const machine = writeAcCoverageReport(root, feature, buildAcCoverageReport(feature, checkCtx.featureSpec.acceptance!, ['[AC-01] covered']));
    const machineRel = path.relative(root, machine).replace(/\\/g, '/');
    assert(machineRel === `${base}/ut/reports/ac-coverage.json` && !workUnitMayWritePath(boundary, machineRel), machineRel);
    for (const resolvedInputs of [undefined, current]) {
      fs.writeFileSync(file, bytes);
      const opts = { ...start, resolvedInputs };
      const frozen = resolvePhaseEvidenceManifest(opts);
      for (const output of [rel, machineRel]) assert(frozen.outputs.some(entry => entry.path === output && entry.exists), output);
      writePhaseEvidenceManifest(root, frozen);
      const freshness = () => recomputePhaseEvidenceStaleness(root, feature, ['ut'], { frameworkRoot })[0];
      assert(freshness().verdict === 'fresh', JSON.stringify(freshness()));
      fs.writeFileSync(file, bytes + '\n');
      assert(freshness().changed_paths.join() === rel, JSON.stringify(freshness()));
      fs.unlinkSync(file);
      assert(freshness().changed_paths.join() === rel, JSON.stringify(freshness()));
      assert(phaseEvidenceManifestCandidatePaths({ ...start, resolvedInputs: resolvedInputs ? resolved() : undefined }).has(rel),
        'even after deletion, the old verified material must be recognized as stale');
    }
    const missing = checkUtCoverageEvidencePresent(checkCtx, inspectCoverageEvidence(checkCtx))[0];
    assert(missing.status === 'FAIL' && missing.details.includes(rel), missing.details);
    const noUnit = { ...checkCtx, featureSpec: { ...checkCtx.featureSpec, acceptance: { ...checkCtx.featureSpec.acceptance!, criteria: [], boundaries: [] } } };
    assert(checkUtCoverageEvidencePresent(noUnit, inspectCoverageEvidence(noUnit))[0].status === 'SKIP', 'missing evidence without scope stays non-blocking');
    write(rel, '{invalid');
    const strength = readTaggedAcceptanceStrength({ projectRoot: root, frameworkRoot, feature, runId, executionScope: scope })[0];
    assert(strength && 'gap' in strength && strength.issue === 'ut_coverage_evidence_present' && strength.files.join() === rel, JSON.stringify(strength));
  } finally {
    cleanup();
  }
}

function testDagNodeLevelLinkedAcceptance(): void {
  const dag = {
    nodes: [{ type: 'assertion', linked_acceptance: ['AC-9'] }],
  };
  assert(dagLinksScopeId(dag, 'AC-9'), 'node-level linked_acceptance counts');
  assert(!dagLinksScopeId(dag, 'AC-1'), 'unlinked ac');
}

function testAcCoverageResolvable(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cov-'));
  const feature = 'feat-ac';
  writeAcCoverageReport(dir, feature, {
    schema_version: '1.0',
    feature,
    generated_at: new Date().toISOString(),
    harness_phase: 'ut',
    criteria: [{
      id: 'AC-1',
      kind: 'criterion',
      ut_covered: true,
      it_tags: ['[AC-1] ok'],
    }],
    boundaries: [],
    summary: { unit_scope_total: 1, unit_covered: 1, device_delegated: 0 },
  });
  const report = {
    schema_version: '1.0' as const,
    feature,
    generated_at: new Date().toISOString(),
    harness_phase: 'ut' as const,
    criteria: [{
      id: 'AC-1',
      kind: 'criterion' as const,
      ut_covered: true,
      it_tags: ['[AC-1] ok'],
    }],
    boundaries: [],
    summary: { unit_scope_total: 1, unit_covered: 1, device_delegated: 0 },
  };
  assert(scopeHasResolvableEvidence({
    projectRoot: dir,
    feature,
    scopeId: 'AC-1',
    dags: [],
    hasUtTag: false,
    mapping: {
      scope_id: 'AC-1',
      scope_kind: 'acceptance_criterion',
      evidence_source: 'ac_coverage',
    },
    acReport: report,
  }), 'ac_coverage mapping uses in-memory report');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testValidateAndRoundtrip(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-ev-'));
  const projectRoot = dir;
  const feature = 'feat-a';
  const doc = {
    schema_version: '1.0',
    feature,
    primary_evidence_source: 'dag_ephemeral' as const,
    sources: { dag_ephemeral: ['doc/features/feat-a/ut/reports/flow-dag/x.dag.yaml'] },
    mappings: [{
      scope_id: 'AC-1',
      scope_kind: 'acceptance_criterion' as const,
      evidence_source: 'ut_tags' as const,
    }],
  };
  writeCoverageEvidence(projectRoot, feature, doc);
  const loaded = loadCoverageEvidence(projectRoot, feature);
  assert(!!loaded && loaded.feature === feature, 'roundtrip');
  const v = validateCoverageEvidenceContent(JSON.stringify(doc));
  assert(v.ok, JSON.stringify(v.errors));
  assert(mappingCoversScope(doc.mappings, 'AC-1'), 'mapping covers');
  fs.rmSync(dir, { recursive: true, force: true });
}

function testMappingsCompleteRequiresRows(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-map-'));
  const feature = 'feat-map';
  writeCoverageEvidence(dir, feature, {
    schema_version: '1.0',
    feature,
    primary_evidence_source: 'ut_tags',
    mappings: [],
  });
  const ev = loadCoverageEvidence(dir, feature);
  assert(ev !== null && (ev.mappings?.length ?? 0) === 0, 'empty mappings');
  fs.rmSync(dir, { recursive: true, force: true });
}

function makeCtx(projectRoot: string, feature: string): CheckContext {
  return {
    projectRoot,
    frameworkRoot: path.resolve(__dirname, '../../..'),
    feature,
    phaseRule: {
      traceability_checks: {
        ut_coverage_evidence_present: { description: 'coverage evidence present' },
      },
    } as unknown as CheckContext['phaseRule'],
    featureSpec: {
      acceptance: {
        criteria: [{ id: 'AC-01', priority: 'P0', ut_layer: 'unit' }],
        boundaries: [],
      },
    } as unknown as CheckContext['featureSpec'],
    resolvedProfile: { name: 'hmos-app', profileDir: '', personalPrerequisites: {} },
  } as CheckContext;
}

function testReadObservationDistinguishesStates(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-observe-'));
  const feature = 'feat-observe';
  try {
    const missing = readCoverageEvidence(dir, feature);
    assert(missing.status === 'missing', missing.status);
    const abs = missing.absPath;
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, '{ broken', 'utf-8');
    const invalidJson = readCoverageEvidence(dir, feature);
    assert(invalidJson.status === 'invalid', invalidJson.status);
    fs.writeFileSync(abs, '[]\n', 'utf-8');
    const invalidRoot = readCoverageEvidence(dir, feature);
    assert(invalidRoot.status === 'invalid', invalidRoot.status);
    assert(invalidRoot.status === 'invalid' && invalidRoot.error.includes('JSON object'), JSON.stringify(invalidRoot));
    fs.writeFileSync(abs, JSON.stringify({ schema_version: '1.0', feature, mappings: [] }), 'utf-8');
    const loaded = readCoverageEvidence(dir, feature);
    assert(loaded.status === 'loaded', loaded.status);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testPresentGateReportsInvalidCanonicalPath(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-invalid-gate-'));
  const feature = 'feat-invalid';
  try {
    const first = readCoverageEvidence(dir, feature);
    fs.mkdirSync(path.dirname(first.absPath), { recursive: true });
    fs.writeFileSync(first.absPath, '{ broken', 'utf-8');
    const ctx = makeCtx(dir, feature);
    const observed = inspectCoverageEvidence(ctx);
    assert(observed.status === 'invalid', observed.status);
    const result = checkUtCoverageEvidencePresent(ctx, observed)[0];
    assert(result.status === 'FAIL', result.status);
    assert(result.details.includes(first.absPath), result.details);
    assert(result.details.includes('已存在但无效'), result.details);
    assert(!result.details.includes('缺少 canonical'), result.details);
    assert(result.suggestion?.includes('不需要 git add') === true, result.suggestion ?? '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testInspectRejectsWrongFeatureAndMissingFields(): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cov-shape-gate-'));
  const feature = 'feat-shape';
  try {
    const first = readCoverageEvidence(dir, feature);
    fs.mkdirSync(path.dirname(first.absPath), { recursive: true });
    fs.writeFileSync(first.absPath, JSON.stringify({ feature: 'other', mappings: [] }), 'utf-8');
    const observed = inspectCoverageEvidence(makeCtx(dir, feature));
    assert(observed.status === 'invalid', observed.status);
    assert(
      observed.status === 'invalid' && observed.errors.some(e => e.includes('schema_version')),
      JSON.stringify(observed),
    );
    assert(
      observed.status === 'invalid' && observed.errors.some(e => e.includes('当前 feature')),
      JSON.stringify(observed),
    );
    fs.writeFileSync(first.absPath, JSON.stringify({ schema_version: '1.0', feature: 42 }), 'utf8');
    const wrongType = inspectCoverageEvidence(makeCtx(dir, feature));
    assert(wrongType.status === 'invalid' && wrongType.errors.some(e => e.includes('feature')), JSON.stringify(wrongType));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function runAll(): UnitCaseResult[] {
  const cases = [
    { name: 'evidence priority', fn: testPriority },
    { name: 'unit/both scope', fn: testUnitBothScope },
    { name: 'all-characterization only when every dag', fn: testDagsAllCharacterizationMixed },
    { name: 'mapping requires backing', fn: testMappingNotTrustedWithoutBacking },
    { name: 'DAG mapping requires declared source kind', fn: testDagMappingRequiresDeclaredSourceKind },
    { name: 'AC and BD prefixes do not cross-cover', fn: testAcAndBdPrefixesDoNotCrossCover },
    { name: 'acceptance strength resolves its own scoped branch and DAG cases', fn: testReviewCasesRespectCurrentCoverage },
    { name: '3ec91fa7 signed acceptance rows survive formatting but actual conflicts return to the original review', fn: testSignedReviewReuse },
    { name: 'ac coverage writer is semantic-idempotent', fn: testAcCoverageWriteIsSemanticIdempotent },
    { name: 'stable coverage preserves verifier subject', fn: testStableCoveragePreservesVerifierSubject },
    { name: 'strength review distinguishes skipped native UT and pending acceptance from unavailable bound inputs', fn: testAcceptanceStrengthApplicability },
    { name: 'signed i16-shaped answers need named execution and only invalidate review on their own source changes', fn: testSignedStrengthAnswerDependencies },
    { name: 'retained managed UT republishes the original native assertion helpers and their hashes', fn: testRetainedManagedUtPreservesAllOriginalInputs },
    { name: 'signed strength answer rejects malformed, missing, stale and non-production evidence per question', fn: testSignedStrengthAnswerReasons },
    { name: 'signed strength review preserves natural and explicit citations of quoted test names', fn: testSignedStrengthAnswersWithQuotedNames },
    { name: 'signed omissions preserve the most recent explicit answer and its qualification per question', fn: testSignedStrengthOmissionKeepsLatestExplicitAnswer },
    { name: 'signed strength remembers production dependencies bound by a later unanswered delivery', fn: testSignedStrengthRemembersLaterDependencyBinding },
    { name: 'UT writer, diagnostic, assertion review and closure follow the inventory mapping', fn: testInventoryPathAcrossUtConsumers },
    { name: 'dag node linked_acceptance', fn: testDagNodeLevelLinkedAcceptance },
    { name: 'ac_coverage resolvable', fn: testAcCoverageResolvable },
    { name: 'mappings array may be empty file', fn: testMappingsCompleteRequiresRows },
    { name: 'validate roundtrip', fn: testValidateAndRoundtrip },
    { name: 'read observation distinguishes missing invalid loaded', fn: testReadObservationDistinguishesStates },
    { name: 'present gate reports invalid canonical path', fn: testPresentGateReportsInvalidCanonicalPath },
    { name: 'inspect rejects wrong feature and missing fields', fn: testInspectRejectsWrongFeatureAndMissingFields },
  ];
  return cases.map(({ name, fn }) => {
    const endUnitCase = beginUnitCase(name);
    if (!endUnitCase) return discoveryResult(name);
    try {
      fn();
      return { name, ok: true };
    } catch (e) {
      return { name, ok: false, error: e instanceof Error ? e.stack ?? e.message : String(e) };
    } finally { endUnitCase(); }
  });
}
