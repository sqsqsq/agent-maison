import { beginUnitCase } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { createHash } from 'crypto';
import Module from 'module';
import ts from 'typescript';
import { execFileSync, spawnSync } from 'child_process';
import { clearFrameworkConfigCache, loadFrameworkConfig, resolveFeatureArtifact, featurePhaseReportsDir, resolveReceiptFilePath } from '../../config';
import { resolveCapabilityInputs, readRunBoundContracts } from '../../scripts/utils/capability-resolution';
import { resolveCapabilityResolutionEntryInput, loadFactsInvocationContext, loadFormalFactsObservation } from '../../scripts/utils/capability-resolution-entry-input';
import { resolveExecutionScope, executionScopeFingerprint, type ExecutionScope, type ExecutionScopeInput } from '../../scripts/utils/execution-scope';
import { designScopeRevisionChecks } from '../../scripts/utils/blueprint-skill-projection';
import { buildSummaryRepairCandidates, checkOwnedCandidate, collectPhaseRepairCandidates, itemFingerprintOf, readIndependentReviewFindings, readIndependentReviewOutputs, reviewFindingIncludesCurrentDecline, scopeRevisionInputFromRepairCandidates, testStrengthVerification, readPhaseRepairIssues, readAuthorReviewDeclines, REPAIR_DECLINE_GATE_PREFIX } from '../../scripts/utils/repair-candidates';
import { collectResolvedScopeFacts, readScopeAcceptance, prepareFeatureScopeCandidate, featureScopePhaseHealth, resolveFeatureExecutionScope, featureTrackDeclPath, recomputeDefinitionFacts, resolveScopeRevisionProposal } from '../../scripts/utils/feature-track';
import { ensureFeatureExecutionScopeFrozen } from '../../scripts/utils/feature-execution-scope';
import { buildGoalManifestFromInput, loadGoalManifestFromRun, SCOPE_REVISION_FIELDS } from '../../scripts/utils/goal-manifest';
import { ensureRunControl, readRunControl, casAcquireRunOwner, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { acceptSessionExecution, acceptedSessionReport, issueSessionExecution, writePhaseExecutionRequestMaterial,
  executionRequestForInvoke } from '../../scripts/utils/session-execution-handoff';
import { AttendedGoalPhaseExecutor, type WorkUnitExecutionContext, type WorkUnitInput } from '../../scripts/utils/goal-phase-executor';
import { createGoalRun, loadEffectiveExecutionScope } from '../../scripts/utils/goal-run-creation';
import { resolvePhaseWriteBoundary, capturePhaseInvocationSnapshot, diffPhaseInvocationSnapshots, classifyPhaseInvocationChanges } from '../../scripts/utils/phase-write-boundary';
import { tryLoadUtSourceRootResolver } from '../../profile-host-loader';
import { loadResolvedProfile } from '../../profile-loader';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { runCorrectionInit } from '../../scripts/utils/correction-commands';
import { assessFeature } from '../../scripts/utils/assess';
import { formatAssessNextStep } from '../../scripts/utils/assess-renderer';
import { checkFactsArtifact, factsPhaseFingerprint, resolveFactsAbsPath } from '../../scripts/utils/context-facts';
import { checkUpstreamVerdictGate } from '../../scripts/utils/upstream-verdict-gate';
import { collectCleanPassIssues, executionScopeEvidenceIssues, readCurrentCheckObservation, readCurrentDispositionInput,
  readReusableCheckResult, hasChangedVerifierMaterialInputs } from '../../scripts/utils/verify-feature-completion';
import { resolveCurrentDisposition, type CurrentDispositionProblem } from '../../scripts/utils/check-disposition';
import { main as runGoal, renderWorkUnitAuthorFeedback, workUnitHasUndeliveredConfirmedProductRepair,
  __testing_setInvokeCapabilityGate, __testing_setRunHarnessPhase } from '../../scripts/goal-phase-runtime';
import { evaluateCompletionProgress } from '../../scripts/utils/goal-failure-classifier';
import { loadPhaseEvidenceManifest, recomputePhaseEvidenceStaleness, resolvePhaseEvidenceManifest as resolvePhaseEvidenceManifestActual, writePhaseEvidenceManifest } from '../../scripts/utils/phase-evidence-manifest';
import { computeRunRequirementSha, computeRequirementShaFromText } from '../../scripts/utils/fidelity-shared';
import coding, { checkCodingExistingTestPreserved, checkDiffWithinScope } from '../../scripts/check-coding';
import { runUiDiffWithinDeclaredFiles } from '../../scripts/utils/ui-scope-gate';
import { generateScriptReport, assembleAIPrompt, loadVerifierPromptTemplate } from '../../scripts/utils/report-generator';
import { buildVerifierMaterialView, collectTestStrengthContext, verifierMaterialsEquivalent, writeVerifierMaterial } from '../../scripts/utils/verifier-material';
import { loadVerifierEvidence } from '../../scripts/utils/verifier-evidence';
import { canProduceVerifierRequest, resolveVerifierPlan, workflowVerifierPrompt } from '../../scripts/utils/verifier-plan';
import { finalizePhaseClosure } from '../../scripts/utils/phase-closure-finalizer';
import { parseDeliveredFixtureRequest, prepareFixtureVerifierMaterial, publishFixtureVerifierEvidence } from '../utils/verifier-evidence-fixture';
import { readSignedStageVerifier } from '../../scripts/utils/stage-verifier-execution';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { assembleVerifierPhasePrompt, resolvePhaseVerdict, writeRunSummaryBase } from '../../harness-runner';
import { resolveFeatureCorrectionRouting } from '../../scripts/utils/correction-commands';
import review from '../../scripts/check-review';
import type { CheckContext, CheckResult } from '../../scripts/utils/types';
import { loadWorkflowSpec, resolveWorkflowSpec, type WorkflowSpec } from '../../workflow-loader';
import type { UnitCaseResult } from '../run-unit';
import { codingTestPreservation, independentArtifactRepairs } from '../../scripts/utils/repair-responsibility';
import { writePhaseSummary } from '../utils/completion-chain-seed';
import { withRunDisposition } from '../../scripts/utils/adjudication';
import { headlessLedgerPath } from '../../scripts/utils/headless-assumptions';
import { provisionFrameworkUnder } from '../utils/real-chain-host';
import { testCliArgs } from '../utils/test-cli-args';

const frameworkRoot = path.resolve(__dirname, '../../..');
/** Fixture closures bind the actual invoking run's requirement, as the production finalizer does. */
function resolvePhaseEvidenceManifest(options: Parameters<typeof resolvePhaseEvidenceManifestActual>[0]) {
  const subject = options.factsContext?.subject;
  const runId = subject && 'run_id' in subject ? subject.run_id : process.env.MAISON_GOAL_RUN_ID;
  return resolvePhaseEvidenceManifestActual({ ...options,
    ...(options.requirementSha === undefined && runId ? { requirementSha: computeRunRequirementSha(options.projectRoot, options.feature, runId) } : {}) });
}
const workflow: WorkflowSpec = { schema_version: '1.2', name: 'p4', auto_chain: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'], artifacts: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'].map(id => ({ id, scope: 'feature', requires: [], obligation_provider_id: `obligations.${id}` })) };
/**
 * 造一个**只改 profile 源码后缀声明**的 framework 根：除 `profiles/` 外全部 junction 回仓，
 * `profiles/hmos-app` 里只放 `profile.yaml`（原样拷贝）与两个 shim ——
 * `coding-host-rules` 复用仓内真实 host、仅把 `sourceFileSuffixes` 换成 `['.ts']`，
 * `profile-path-conventions`（UT 源根 / 测试路径约定）整份转发。
 * 只服务于"本夹具写的是 .ts 源码"这一件事，生产 profile 一个字不动。
 */
export function frameworkDeclaringTsSources(): string {
  const fw = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'p4-fw-ts-')));
  for (const entry of fs.readdirSync(frameworkRoot, { withFileTypes: true })) {
    if (entry.name === 'profiles') continue;
    const from = path.join(frameworkRoot, entry.name);
    const to = path.join(fw, entry.name);
    if (entry.isDirectory()) fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir');
    else fs.copyFileSync(from, to);
  }
  const realHarness = path.join(frameworkRoot, 'profiles', 'hmos-app', 'harness').replace(/\\/g, '/');
  const shimDir = path.join(fw, 'profiles', 'hmos-app', 'harness');
  fs.mkdirSync(shimDir, { recursive: true });
  fs.copyFileSync(
    path.join(frameworkRoot, 'profiles', 'hmos-app', 'profile.yaml'),
    path.join(fw, 'profiles', 'hmos-app', 'profile.yaml'),
  );
  fs.writeFileSync(path.join(shimDir, 'coding-host-rules.js'),
    `const real = require(${JSON.stringify(`${realHarness}/coding-host-rules.ts`)}).profileCodingHost;\n`
    + "exports.profileCodingHost = { ...real, sourceFileSuffixes: ['.ts'] };\n");
  fs.writeFileSync(path.join(shimDir, 'profile-path-conventions.js'),
    `module.exports = require(${JSON.stringify(`${realHarness}/profile-path-conventions.ts`)});\n`);
  return fw;
}

/**
 * 清掉上面那套 shim framework：**先摘 junction 再删目录**——`fs.rmSync(recursive)` 不跟进链接，
 * 但先把链接单独摘掉最稳，也保证任何一步失败都不可能误删仓内的真目标。
 * 清理自身的失败一律吞掉：它不能盖过用例本身的结论。
 */
export function removeShimFramework(fw: string): void {
  try {
    for (const entry of fs.readdirSync(fw, { withFileTypes: true })) {
      const abs = path.join(fw, entry.name);
      if (entry.isSymbolicLink()) {
        try { fs.unlinkSync(abs); } catch { fs.rmdirSync(abs); }
        continue;
      }
      fs.rmSync(abs, { recursive: true, force: true });
    }
    fs.rmSync(fw, { recursive: true, force: true });
  } catch {
    // 清理是尽力而为，不改变用例结论。
  }
}

/** plan f3b8d261：夹具 UT 根（照 real-chain-host.ts:163-169 先例由 test-profile 声明）。 */
const UT_TEST = 'src/demo/src/ohosTest/ets/test/Value.test.ets';
export const UT_BASELINE_TEST = 'src/demo/src/ohosTest/ets/test/Base.test.ets';

export function fixture(newFile = false, baselineTest: boolean | string[] = false, extraContractFiles: string[] = [], requirement = 'make value 42', materializedAdapter?: 'generic') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'p4-coding-review-'));
  const write = (file: string, value: string) => { const abs = path.join(root, file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, value); };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  write('framework.config.json', JSON.stringify({ schema_version: '1.1', project_name: 'P4', project_profile: { name: 'generic' },
    ...(materializedAdapter ? { materialized_adapters: [materializedAdapter] } : {}), paths: { features_dir: 'doc/features' }, architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }], module_inner_layers: ['shared', 'data', 'domain', 'presentation'] } }));
  if (materializedAdapter) write('AGENTS.md', fs.readFileSync(path.join(frameworkRoot, 'templates/AGENTS.md.template'), 'utf8'));
  write('src/demo/value.ts', 'export const value: number = 1;\n');
  const baselineTests = Array.isArray(baselineTest) ? baselineTest : baselineTest ? [UT_BASELINE_TEST] : [];
  for (const file of baselineTests) write(file, "export default function baseTest() { it('retains baseline assertion', 0, () => { expect(1).assertEqual(1); }); }\n");
  const contracts = { feature: 'demo', source: 'approved design', version: '1', modules: [{ name: 'demo', layer: 'src', package_path: 'src/demo' }], files: ['src/demo/value.ts'], module_dependencies: {}, data_models: [], interfaces: [], components: [], prd_to_code_traceability: [{ prd_id: 'AC-1', key_files: ['src/demo/value.ts'] }] };
  if (newFile) contracts.files.push('src/demo/new.ts');
  contracts.files.push(...extraContractFiles);
  write('doc/features/demo/contracts.yaml', YAML.stringify(contracts));
  write('doc/features/demo/acceptance.yaml', YAML.stringify({ feature: 'demo', source: 'approved behavior', version: '1', criteria: [{ id: 'AC-1', description: 'value is 42', priority: 'P1', testable: true, verification_steps: ['read value'], expected_result: '42', ut_layer: 'unit', ut_focus: ['value is 42'] }], boundaries: [] }));
  git('init', '-q'); git('add', 'src/demo/value.ts', ...baselineTests); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'baseline');
  const options = { projectRoot: root, frameworkRoot, feature: 'demo', phase: 'coding', track: 'full' as const, requirement, testTargets: ['src/demo/value.ts'], inputContext: { schema_version: '1.1' as const, subject: { feature: 'demo' }, obligations: { implementation: 'required' as const, 'visual-evidence': 'not_applicable' as const }, required_outputs: [] } };
  const initial = resolveCapabilityInputs(options);
  assert.notEqual(initial.report.assurance, 'blocked', JSON.stringify(initial.report));
  const bound = (id: string) => { const value = initial.inputs!.values[id]; assert(value.state === 'resolved', id); return value.binding; };
  // D0.1: a Feature-target candidate needs a sourced impact judgement before device verification
  // can be pruned, and `resolved` facts so visual derives from the fidelity SSOT rather than
  // defaulting to unknown. Both come from the production reading layer.
  const scopeInput: ExecutionScopeInput = { request: { completion_target: 'feature', requested_results: ['delivery'], requested_phases: ['coding'],
    impact: { user_visible_behavior_change: false, reason: 'fixture: unit verification only', basis: [bound('codebase')] } }, facts: [
    { id: 'implementation', kind: 'implementation', applicability: 'required', reason: 'authorized change', basis: [bound('codebase')] },
    { id: 'design', kind: 'design-context', applicability: 'required', reason: 'approved contract', basis: [bound('contracts')], satisfied_by: [bound('contracts')] },
    { id: 'acceptance', kind: 'acceptance-context', applicability: 'required', reason: 'approved behavior', basis: [bound('acceptance')], satisfied_by: [bound('acceptance')] },
    { id: 'visual', kind: 'visual-evidence', applicability: 'not_applicable', reason: 'no UI change', basis: [bound('acceptance')] },
  ], contract_fingerprints: [] };
  const scope = resolveExecutionScope(scopeInput, workflow, { value: initial.inputs!.artifacts['acceptance@1'] as any, binding: bound('acceptance') },
    collectResolvedScopeFacts(scopeInput, { projectRoot: root, feature: 'demo', frameworkRoot, requirement: options.requirement }));
  const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'p4-coding', ...(materializedAdapter ? { adapter: materializedAdapter } : {}), requirement: options.requirement, execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
  createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: root, manifest, chain: scope.phase_chain });
  const profileDir = path.join(root, 'test-profile');
  write('test-profile/harness/profile-path-conventions.js', "exports.resolveUtSourceRoots=(root,modules)=>modules.map(m=>require('path').join(root,m.package_path,'src','ohosTest'));\n");
  write('test-profile/harness/coding-host-rules.js', `const cp=require('child_process'); exports.profileCodingHost={sourceFileSuffixes:['.ts'],runStructureChecks:()=>[],runTraceabilityChecks:()=>[],checkCodingCompile:ctx=>{let details='TypeScript compilation completed',status='PASS';try{cp.execFileSync(process.execPath,[${JSON.stringify(require.resolve('typescript/bin/tsc'))},'--noEmit','--skipLibCheck','--target','ES2022',...ctx.featureSpec.contracts.files],{cwd:ctx.projectRoot,stdio:'pipe'});}catch(e){status='FAIL';details=String(e.stdout||e);}return [{id:'coding_compile',category:'structure',severity:'BLOCKER',status,description:'native TypeScript compile',details}];}};`);
  const context = (phase: 'plan' | 'coding' | 'review', goalRunId = manifest.run_id): CheckContext => {
    const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: root, frameworkRoot, feature: 'demo', phase, featuresDir: 'doc/features', goalRunId,
      ...(goalRunId ? {} : { requirement: options.requirement }) });
    const resolved = resolveCapabilityInputs({ ...options, ...bridge, phase });
    assert.notEqual(resolved.report.assurance, 'blocked', JSON.stringify(resolved.report));
    const loader = new SpecLoader(root, undefined, undefined, frameworkRoot);
    const phaseRule = loader.loadPhaseRule(phase);
    // The tiny test profile researches one source; use the existing profile rule override.
    phaseRule.exploration_thresholds = { min_source_code_paths: 1, min_files_inspected: 1, min_code_facts: 1, min_searches: 1 };
    phaseRule.exploration_strategy = { ...phaseRule.exploration_strategy!, sequential_multiplier: 1, sequential_min_files_inspected_add: 0 };
    return { subject: 'feature', projectRoot: root, frameworkRoot, frameworkRel: '', harnessRoot: path.join(frameworkRoot, 'harness'), feature: 'demo', phase, phaseRule, featureSpec: loader.loadFeatureSpec('demo', resolved.inputs), resolvedInputs: resolved.inputs, factsContext: bridge.factsContext, resolvedProfile: { name: 'p4-test', profileDir, yaml: {} as any, phasesDisabled: new Set(), capabilities: {}, personalPrerequisites: {} } };
  };
  const facts = () => write('doc/features/demo/context/facts.md', '---\n' + YAML.stringify({ schema_version: '1.1', feature: 'demo', run_id: manifest.run_id, established_by: 'coding', ready_to_produce: true, has_blocker_coverage_risk: false, source_code_paths: ['src/demo/value.ts'], key_inputs_read: ['src/demo/value.ts'], files_inspected_count: 6, searches_performed_estimate: 4, decisions_unlocked: ['value is 42'], exploration_mode: 'sequential' }) + '---\n## Code Facts\n| 路径 | 事实 | 影响 |\n|---|---|---|\n| src/demo/value.ts | value has number type | preserve type |\n| src/demo/value.ts | value is exported | preserve API |\n| src/demo/value.ts | value is initialized | change to 42 |\n');
  return { root, write, git, contracts, manifest, context, facts, profileDir };
}

/**
 * plan f3b8d261 §4.1：一次受控调用的写归因——与 runtime 同一套生产函数（边界解析 / 前后快照 /
 * 分类）从真实写入产出事实，按 runtime 事件形状追加进 run 的 events.jsonl（UT 的 source 角色
 * allowed 写 → `owned`，observed → `observations`）。事件序列化本身由 goal-runner R1 经 runtime 锁。
 */
export function recordInvocation(f: ReturnType<typeof fixture>, phase: 'ut' | 'coding' | 'testing', mutate: () => void, eventsPath?: string, executionRole?: 'author'): void {
  const boundary = resolvePhaseWriteBoundary({ projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id, phaseOrder: workflow.auto_chain!, track: 'full', profileDir: f.profileDir, productLayerDirs: ['src'], executionRole, resolveUtSourceRoots: tryLoadUtSourceRootResolver(f.profileDir) ?? undefined });
  assert(!boundary.unresolvedSourcePhases.includes('ut'), boundary.diagnostics.join(' | '));
  const pre = capturePhaseInvocationSnapshot(boundary);
  mutate();
  const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
  assert.equal(diff.kind, 'changed', JSON.stringify(diff));
  if (diff.kind !== 'changed') return;
  const classified = classifyPhaseInvocationChanges(boundary, phase, diff.changes);
  const owned = phase === 'ut' || executionRole === 'author' ? classified.allowed.filter(write => write.roles.some(role => role.kind === 'source')) : [];
  appendRunEvent(f, { type: 'phase_write_observed', phase, invoke_id: `${phase}-${Date.now()}`,
    ...(owned.length ? { owned: owned.map(write => ({ path: write.path, how: write.how, pre_sha256: write.preSha256, post_sha256: write.postSha256 })) } : {}),
    observations: classified.observed.map(item => ({ path: item.path, how: item.how, disposition: item.disposition, owner: item.owner, pre_sha256: item.preSha256, post_sha256: item.postSha256 })),
    observed_count: classified.observed.length }, eventsPath);
}
function appendRunEvent(f: Pick<ReturnType<typeof fixture>, 'root' | 'manifest'>, event: Record<string, unknown>, eventsPath?: string): void {
  const target = eventsPath ?? path.join(f.root, f.manifest.report_dir, 'events.jsonl');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.appendFileSync(target, JSON.stringify({ ts: new Date().toISOString(), ...event }) + '\n');
}

/** Production admission + write boundary, persisted in the existing invocation event before mutation. */
function beginFactsInvocation(f: ReturnType<typeof fixture>, fw: string, phase: string, runId: string, attemptId: string, transport: 'process' | 'session' = 'process', unitAuthor = false) {
  const actorPhase = unitAuthor ? 'work-unit-author' : phase;
  const entry = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot: fw, feature: 'demo', phase,
    featuresDir: 'doc/features', goalRunId: runId, goalAttemptId: attemptId });
  const boundary = resolvePhaseWriteBoundary({ projectRoot: f.root, frameworkRoot: fw, feature: 'demo', runId,
    phaseOrder: workflow.auto_chain!, track: 'full', profileDir: path.join(fw, 'profiles/hmos-app'), productLayerDirs: ['src'],
    executionRole: 'author', resolveUtSourceRoots: tryLoadUtSourceRootResolver(path.join(fw, 'profiles/hmos-app')) ?? undefined });
  const manifest = loadGoalManifestFromRun(f.root, runId, { feature: 'demo' }), runDir = path.join(f.root, manifest.report_dir);
  ensureRunControl(runDir, runId);
  const control = readRunControl(runDir, runId)!;
  const acquired = control.owner?.state === 'active' ? { ok: true as const, token: { run_id: runId, owner_id: control.owner.owner_id, epoch: control.owner.epoch } }
    : casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: transport, owner_id: 'facts-fixture-owner', lease_ms: 60_000 });
  assert(acquired.ok); if (!acquired.ok) throw new Error('facts fixture owner not acquired');
  const context: WorkUnitExecutionContext = { runId, feature: 'demo', workflowId: 'obligation-driven', track: 'full', chain: manifest.phase_chain ?? [], phase: actorPhase,
    attemptId, owner: { ...acquired.token, kind: transport }, projectRoot: f.root, frameworkRoot: fw, runDir, reportDir: manifest.report_dir,
    adapter: 'generic', authority: manifest.unattended, factsContext: entry.factsContext, instruction: 'Read actual inputs, modify only this unit and self-check before returning.',
    runtimeFacts: { runBaseSha: manifest.run_base_sha, receiptRequired: false, resume: false, successor: false },
    childEnv: { MAISON_GOAL_RUN_ID: runId, MAISON_GOAL_ATTEMPT: attemptId, MAISON_GOAL_ATTEMPT_PHASE: actorPhase } };
  appendRunEvent(f, { type: 'agent_invoke_start', phase: actorPhase, invoke_id: `${actorPhase}-${attemptId}`, facts_context: entry.factsContext,
    owner_id: acquired.token.owner_id, owner_epoch: acquired.token.epoch }, path.join(runDir, 'events.jsonl'));
  const snapshotOptions = { includeFiles: entry.factsContext?.baseline?.dependencies.map(dependency => dependency.path) ?? [] };
  const input = { context, invokeId: `${actorPhase}-${attemptId}`, preSnapshot: capturePhaseInvocationSnapshot(boundary, snapshotOptions), writeBoundary: boundary, snapshotOptions,
    gateTimeoutMs: 30_000, cleanupReserveMs: 500 };
  if (transport === 'session') issueSessionExecution({ ...input,
    emit: event => appendRunEvent(f, event as unknown as Record<string, unknown>, path.join(runDir, 'events.jsonl')) });
  else writePhaseExecutionRequestMaterial({ ...input, issuedAt: new Date().toISOString() });
  return entry;
}

/** A prior Research producer, not the current producer consuming its own output as a baseline. */
function priorResearchBaseline(f: ReturnType<typeof fixture>, fw: string): void {
  const origin = f.manifest;
  const entry = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot: fw, feature: 'demo', phase: 'coding',
    featuresDir: 'doc/features', goalRunId: origin.run_id });
  for (const source of entry.factsContext?.source_paths ?? []) fs.readFileSync(path.resolve(f.root, source));
  const resolved = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot: fw, feature: 'demo', phase: 'coding', track: 'full', ...entry });
  writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot: fw, feature: 'demo', phase: 'coding',
    factsContext: entry.factsContext, resolvedInputs: resolved.inputs, requirementSha: computeRunRequirementSha(f.root, 'demo', origin.run_id) }));
}
export function reviewFindingBody(row: { id: string; files: string; fix: string; classification?: string; verdict?: string; severity?: string }): string {
  return ['# Review 报告', '> **模块标识**: demo', '> **审查日期**: 2026-10-30', '> **审查版本**: 1.0', '> **审查人**: isolated test reviewer',
    '## 审查范围', '模块 demo；src/demo/value.ts；doc/features/demo/contracts.yaml；doc/features/demo/acceptance.yaml。',
    '## 审查方法', '仅对照当前实际文件；未执行的运行行为仍未验证。',
    '| 审查维度 | 依据文档 | 检查要点 |', '|---|---|---|', '| 架构合规性 | contracts.yaml | 当前模块声明 |',
    '| 接口一致性 | contracts.yaml | 实际绑定 |', '| 编码规范 | src/demo/value.ts | 当前源码 |', '| 业务逻辑 | acceptance.yaml | 原验收 |', '| 数据层 | contracts.yaml | 当前模型 |',
    '## 问题清单', '| 编号 | 严重程度 | 分类 | 问题描述 | 涉及文件 | 修复建议 | 状态 |', '|---|---|---|---|---|---|---|',
    `| ${row.id} | ${row.severity ?? 'MAJOR'} | ${row.classification ?? '逻辑错误'} | ${row.fix} | ${row.files} | ${row.fix} | 未关闭 |`,
    '## 问题统计', '| 严重程度 | 数量 |', '|---|---|', '| BLOCKER | 0 |', `| MAJOR | ${row.severity === 'INFO' ? 0 : 1} |`, '| MINOR | 0 |', `| INFO | ${row.severity === 'INFO' ? 1 : 0} |`,
    '## 修复建议摘要', row.fix, '## 结论', `**审查结论**: ${row.verdict ?? '不通过'}`, ''].join('\n');
}
async function currentReviewFinding(f: ReturnType<typeof fixture>, row: Parameters<typeof reviewFindingBody>[0]) {
  f.write('doc/features/demo/review/review-report.md', reviewFindingBody(row));
  f.facts(); priorResearchBaseline(f, frameworkRoot);
  const ctx = f.context('review');
  const checks = await review.check(ctx);
  assert.equal(checks.find(check => check.id === 'issue_to_file')?.status, 'PASS', 'the actual checker recognizes the real acceptance artifact');
  const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'review', 'demo', f.root, checks, frameworkRoot);
  const plan = resolveVerifierPlan({ phase: 'review', track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
    workflowVerifierPrompt: workflowVerifierPrompt(loadWorkflowSpec(frameworkRoot, 'obligation-driven'), 'review') });
  const summary = writeRunSummaryBase(f.root, report, frameworkRoot, { verifierPlan: plan,
    resolvedInputs: ctx.resolvedInputs, factsContext: ctx.factsContext });
  assert(!summary.verifier_subject_id && !summary.verifier_request, 'default Review never signs a second-stage verifier');
  const reportsDir = featurePhaseReportsDir(f.root, 'demo', 'review', frameworkRoot);
  writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review',
    factsContext: ctx.factsContext, resolvedInputs: ctx.resolvedInputs, requirementSha: computeRunRequirementSha(f.root, 'demo', f.manifest.run_id),
    extraOutputs: ['script-report.json', 'summary.json'].map(name => path.join(reportsDir, name)) }));
  return { report, summary };
}

export function recordIndependentReview(f: Pick<ReturnType<typeof fixture>, 'root' | 'manifest' | 'profileDir'>, invokeId = 'review-native-original', workInput?: WorkUnitInput,
  includeFiles: string[] = [], transport: 'process' | 'session' = 'process', writesReport = true): string {
  const feature = f.manifest.feature;
  const file = path.relative(f.root, resolveFeatureArtifact(f.root, feature, 'review-report.md').actualPath);
  const bytes = fs.readFileSync(path.join(f.root, file));
  if (writesReport) fs.unlinkSync(path.join(f.root, file));
  const runId = f.manifest.run_id, runDir = path.join(f.root, f.manifest.report_dir);
  const control = ensureRunControl(runDir, runId);
  const owner = casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: transport, owner_id: 'independent-review-fixture', pid: process.pid });
  assert(owner.ok);
  const context: WorkUnitExecutionContext = { runId, feature, workflowId: 'obligation-driven', track: 'full', chain: ['review'], phase: 'review',
    attemptId: invokeId, owner: { ...owner.token, kind: transport }, projectRoot: f.root, frameworkRoot, runDir, reportDir: f.manifest.report_dir,
    adapter: 'generic', instruction: 'Independently read the current objects and write the actual review report.',
    ...(workInput ? { workInput } : {}),
    runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {} };
  const boundary = resolvePhaseWriteBoundary({ projectRoot: f.root, frameworkRoot, feature, runId,
    phaseOrder: workflow.auto_chain!, track: 'full', profileDir: f.profileDir, productLayerDirs: ['src'], executionRole: 'verifier', verifierResultPath: file });
  const snapshotOptions = { runtimeExcluded: [f.manifest.report_dir], includeFiles: [
    path.relative(f.root, resolveFactsAbsPath(f.root, feature)), ...includeFiles,
  ] };
  const pre = capturePhaseInvocationSnapshot(boundary, snapshotOptions);
  const request = { context, invokeId, purpose: 'review', gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: pre,
    writeBoundary: boundary, snapshotOptions };
  if (transport === 'session') {
    const emit = (event: Record<string, unknown>) => appendRunEvent(f, event);
    emit({ type: 'agent_invoke_start', phase: 'review', purpose: 'review', invoke_id: invokeId,
      owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
    const issued = issueSessionExecution({ ...request, emit });
    if (writesReport) fs.writeFileSync(path.join(f.root, file), bytes);
    acceptSessionExecution({ runDir, issued, report: { phase: 'review', status: 'passed', details: 'Controlled Review returned.' }, emit });
    const archive = acceptedSessionReport(runDir, issued)?.event.handoff_report;
    assert(archive, 'attended Review accepts and signs the distinct handback');
    releaseRunOwner(runDir, owner.token);
    return path.relative(f.root, path.join(runDir, archive.path)).replace(/\\/g, '/');
  }
  const issued = writePhaseExecutionRequestMaterial({ ...request, issuedAt: new Date().toISOString() });
  appendRunEvent(f, { type: 'agent_invoke_start', phase: 'review', purpose: 'review', invoke_id: invokeId, handoff_request: issued.reference,
    owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch });
  fs.writeFileSync(path.join(f.root, file), bytes);
  const post = capturePhaseInvocationSnapshot(boundary, snapshotOptions), diff = diffPhaseInvocationSnapshots(pre, post);
  assert.equal(diff.kind, 'changed'); if (diff.kind !== 'changed') throw new Error('missing actual independent write');
  const classified = classifyPhaseInvocationChanges(boundary, 'review', diff.changes);
  assert.equal(classified.violations.length, 0);
  appendRunEvent(f, { type: 'phase_write_observed', phase: 'review', invoke_id: invokeId, pre_snapshot: pre.sha256, post_snapshot: post.sha256,
    owned: classified.allowed.map(write => ({ path: write.path, pre_sha256: write.preSha256, post_sha256: write.postSha256 })) });
  appendRunEvent(f, { type: 'agent_invoke_end', phase: 'review', purpose: 'review', invoke_id: invokeId, exit_code: 0, completion_observed: true, status: 'passed' });
  const archive = path.join(runDir, path.dirname(issued.reference.path), 'independent-review-report.md');
  fs.writeFileSync(archive, bytes);
  releaseRunOwner(runDir, owner.token);
  return path.relative(f.root, archive).replace(/\\/g, '/');
}
async function scopeCheck(f: ReturnType<typeof fixture>) {
  const check = (await coding.check(f.context('coding'))).find(item => item.id === 'diff_within_scope');
  assert(check, 'diff_within_scope missing');
  return check!;
}



const cases: Array<{ name: string; newFile?: boolean; baselineTest?: boolean | string[]; extraContractFiles?: string[]; requirement?: string; materializedAdapter?: 'generic'; run(f: ReturnType<typeof fixture>): Promise<void> | void }> = [
  ...(['one absent', 'all absent', 'file only'] as const).map(scenario => ({
    name: `testing chain startup with five declared product layers: ${scenario}`,
    materializedAdapter: 'generic' as const,
    async run(f: ReturnType<typeof fixture>) {
      const layers = ['01-Product', '02-Feature', '03-CommonBusiness', '04-BusinessBase', '05-SystemBase'];
      const config = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
      f.write('framework.config.json', JSON.stringify({ ...config, architecture: { ...config.architecture,
        outer_layers: layers.map(id => ({ id, can_depend_on: [] })) } }));
      clearFrameworkConfigCache();
      if (scenario === 'one absent') {
        for (const layer of layers.filter(id => id !== '03-CommonBusiness')) fs.mkdirSync(path.join(f.root, layer));
        f.write('02-Feature/ledger.ts', 'export const balance = 1;\n');
      } else if (scenario === 'file only') f.write('03-CommonBusiness', 'not a directory');
      const feature = 'demo', requirement = 'Verify the device shows the ledger balance';
      const project = { projectRoot: f.root, frameworkRoot, feature, requirement };
      const acceptance = YAML.parse(fs.readFileSync(resolveFeatureArtifact(f.root, feature, 'acceptance.yaml').actualPath, 'utf8'));
      Object.assign(acceptance.criteria[0], { ut_layer: 'device', device_focus: 'ledger balance on screen' });
      delete acceptance.criteria[0].ut_focus;
      f.write('doc/features/demo/acceptance.yaml', YAML.stringify(acceptance));
      const { scope } = prepareFeatureScopeCandidate({ ...project, completionTarget: 'request', requestedResults: [requirement],
        requestedPhases: ['testing'], impact: { userVisibleBehaviorChange: true, reason: requirement, basisPaths: ['src/demo/value.ts'] } });
      assert(scope.phase_chain.includes('testing'));
      const runId = 'declared-layer-startup';
      const manifest = buildGoalManifestFromInput({ feature, requirement, run_id: runId, adapter: 'generic',
        execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, project);
      const { eventsPath } = createGoalRun({ ...project, manifest, chain: scope.phase_chain });
      const previousCheckpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, 'checkpoints');
      process.env.MAISON_GOAL_RUN_ID = runId;
      let calls = 0;
      __testing_setInvokeCapabilityGate(() => null);
      try {
        const code = await withRuntimeTest({ root: f.root }, () => runGoal({
          args: ['--feature', feature, '--resume', runId, '--adapter', 'generic', '--foreground-ok'],
          layout: { kind: 'standalone', projectRoot: f.root, frameworkRoot, frameworkRel: '' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          executor: { async execute(context) {
            calls++;
            return { phase: context.phase, status: 'waiting', exitCode: 0, stdout: '', stderr: '', command: 'observe first dispatch' };
          } },
        }));
        const events = fs.readFileSync(eventsPath, 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const halt = events.find(event => event.type === 'phase_halt' && event.halt_reason === 'declared_product_layer_missing');
        if (scenario === 'one absent') {
          assert(!halt, JSON.stringify(halt));
          assert.equal(calls, 1, JSON.stringify(events.at(-1)));
        } else {
          assert.equal(code, 1);
          assert.equal(calls, 0);
          assert.deepEqual(halt?.declared_layers, layers);
          assert.equal(events.at(-1)?.status, 'HALTED');
          if (scenario === 'file only') assert.match(halt?.reason ?? '', /不是目录：03-CommonBusiness/);
        }
      } finally {
        __testing_setInvokeCapabilityGate(null);
        if (previousCheckpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = previousCheckpoint;
      }
    },
  })),
  { name: 'optional path line drift remains advisory in the actual Review checker', async run(f) {
    const { report } = await currentReviewFinding(f, { id: 'CR-042', files: 'src/demo/value.ts',
      fix: '读取实际值与当前契约。`src/demo/value.ts:1` 仍可定位，附注 `src/demo/value.ts:4000` 已漂移。' });
    const lint = report.checks.find(check => check.id === 'review_reference_lint');
    const { isBlockingCheck } = require('../../scripts/utils/check-disposition') as typeof import('../../scripts/utils/check-disposition');
    assert(lint?.status === 'WARN' && lint.details?.includes('4000') && !isBlockingCheck(lint, []));
  } },
  { name: 'signed review retains separate same-ID repairs and carries the original diagnosis ahead of format feedback', async run(f) {
    const first = { id: 'CR-001', files: 'src/demo/value.ts', fix: '第一次诊断：`src/demo/value.ts:1` 编码对象缺少业务输入' };
    await currentReviewFinding(f, first);
    recordIndependentReview(f, 'original-diagnosis');
    const file = path.join(f.root, 'doc/features/demo/review/review-report.md');
    const later = fs.readFileSync(file, 'utf8').split(first.fix).join('第二次诊断：同号的另外一个附带问题');
    fs.writeFileSync(file, later.replace('| 问题描述 |', '| 描述 |'));
    recordIndependentReview(f, 'different-diagnosis');
    const input = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id };
    const openings = readIndependentReviewFindings(input).findings.filter(finding => finding.id === first.id);
    assert.equal(openings.length, 2);
    assert.equal(new Set(openings.map(finding => finding.item_fingerprint)).size, 2);
    const problems = openings.map(finding => ({ ...finding, id: `open_finding:${finding.id}`, phase: 'review',
      action: 'repair' as const, affects: 'completion' as const, severity: 'BLOCKER' as const }));
    const disposition = resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: [
      { id: 'issue_table_format', phase: 'review', action: 'repair', affects: 'completion', severity: 'BLOCKER', detail: '格式待核' }, ...problems,
    ] });
    const authorFeedback = renderWorkUnitAuthorFeedback({ ...input, disposition });
    assert(authorFeedback.includes(first.fix) && authorFeedback.includes('independent-review-report.md'));
    assert(authorFeedback.indexOf(first.fix) < authorFeedback.indexOf('格式待核'));
    assert(workUnitHasUndeliveredConfirmedProductRepair({ ...input, disposition }));
    const only = (problem: typeof problems[number]) => resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: [problem] });
    const relabeled = { ...problems[0], item_fingerprint: 'd'.repeat(64), detail: '同一证据改写措辞',
      evidence: problems[0].evidence.map(ref => ref.endsWith('/independent-review-report.md') ? 'new/archive/independent-review-report.md' : ref) };
    const inputs = { [first.files]: { exists: true, contentHash: createHash('sha256').update(fs.readFileSync(path.join(f.root, first.files))).digest('hex') } };
    const previous = { acceptanceKey: 'demo', inputs, completed: true, disposition: only(problems[0]) };
    const context = executionRequestForInvoke(path.join(f.root, f.manifest.report_dir), 'different-diagnosis')!.request.context;
    const originalAuthor = { ...context, phase: 'work-unit-author', workInput: { material: { purpose: 'work-unit-author', segments: [] }, evaluation: previous } };
    assert(!workUnitHasUndeliveredConfirmedProductRepair({ ...input, disposition: only(relabeled) }, originalAuthor));
    assert(evaluateCompletionProgress({ previous, current: { ...previous, disposition: only(relabeled) },
      feedbackDelivered: true, authorReturned: true }).halt, 'new wording and report archive cannot bypass the existing no-progress stop');
    assert(workUnitHasUndeliveredConfirmedProductRepair({ ...input, disposition: only({
      ...relabeled, evidence: [...relabeled.evidence, 'testing/new/trace.json'],
    }) }, originalAuthor), 'new behavior evidence receives priority');
    const refuted = openings.find(finding => finding.detail.includes(first.fix))!;
    const recheck = (id: string, issue: string, evidence: string): void => {
      fs.writeFileSync(file, '```issue-verification\n' + YAML.stringify([{ issue, verdict: 'refuted', evidence }]) + '```\n');
      recordIndependentReview(f, id, { material: { purpose: 'review', segments: [] },
        evaluation: { acceptanceKey: 'demo', inputs: {}, completed: false, disposition } });
    };
    recheck('ambiguous-refutation', 'open_finding:CR-001', '现行输入真实，但未指出是哪个同号发现：`src/demo/value.ts:1`');
    const ambiguous = readIndependentReviewFindings(input).findings;
    assert.equal(ambiguous.length, 2, 'one ambiguous response cannot close both issues');
    assert(ambiguous.every(finding => finding.detail.includes('item_fingerprint 区分同号发现')), 'the same findings keep actionable diagnostics without changing their identities');
    recheck('bound-refutation', 'CR-001', `item_fingerprint: ${refuted.item_fingerprint}；` + '核定取源成立：`src/demo/value.ts:1`');
    assert.deepStrictEqual(readIndependentReviewFindings(input).findings.map(finding => finding.item_fingerprint),
      openings.filter(finding => finding !== refuted).map(finding => finding.item_fingerprint));
    f.write(first.files, 'export const value = 43;\n');
    assert(readIndependentReviewFindings(input).findings.every(finding => finding.owner === 'review' && finding.verificationRequired));
  } },
  { name: 'signed review rechecks use matching historical report originals for each same-ID fingerprint', extraContractFiles: ['src/demo/path.ts', 'src/demo/result.ts'], async run(f) {
    const reportPath = 'doc/features/demo/review/review-report.md';
    const rows = ['value', 'path', 'result'].map(key => ({ id: 'CR-002', files: `src/demo/${key}.ts`, fix: `${key} 的独立观察须复核` }));
    const reports = new Map<string, string>();
    const originals = new Map<string, string>();
    for (const [index, row] of rows.entries()) {
      if (index) f.write(row.files, `export const ${index === 1 ? 'route' : 'result'} = 42;\n`);
      await currentReviewFinding(f, row);
      reports.set(row.files, fs.readFileSync(path.join(f.root, reportPath), 'utf8'));
      originals.set(row.files, recordIndependentReview(f, `review-finding-${index}`, undefined, [], index === 2 ? 'session' : 'process'));
    }

    // The same finding in an unrelated run still cannot supply this run's signed original.
    const manifest = buildGoalManifestFromInput({ ...f.manifest, run_id: 'unrelated-review', report_dir: undefined }, { projectRoot: f.root });
    createGoalRun({ frameworkRoot, projectRoot: f.root, manifest, chain: manifest.phase_chain!, forceFresh: true });
    f.write(reportPath, reports.get(rows[0].files)!);
    const unrelated = recordIndependentReview({ ...f, manifest }, 'unrelated-finding');
    // Second genuine copies keep both findings visible when their cited files are replaced.
    for (const index of [0, 2]) {
      f.write(reportPath, reports.get(rows[index].files)!);
      recordIndependentReview(f, `duplicate-finding-${index}`);
    }

    const input = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id };
    const problems = readIndependentReviewFindings(input).findings.map(finding => ({ ...finding,
      id: `open_finding:${finding.id}`, phase: 'review', action: 'verify' as const, affects: 'completion' as const, severity: 'BLOCKER' as const,
      evidence: [originals.get(finding.files[0])!],
    }));
    const fingerprints = new Map(problems.map(problem => [problem.files[0], problem.item_fingerprint]));
    assert.equal(fingerprints.size, 3);
    const outcome = () => readIndependentReviewFindings(input);
    const authorOutput = `${f.manifest.report_dir}/phases/work-unit-author/work-unit-author-i1/agent-output.log`;
    f.write(authorOutput, 'The original author observed the current edge case.\n');
    const writeRecheck = (id: string, refs: ReadonlyMap<string, string>, includeFiles: string[] = []): void => {
      const answers = problems.filter(problem => refs.has(problem.files[0])).map(problem => {
        const source = problem.files[0];
        return { issue: problem.id, verdict: 'refuted', production_paths: [source],
          evidence: `item_fingerprint: ${problem.item_fingerprint}；对照 \`${refs.get(source)}:7\`、\`${authorOutput}:1\` 和 \`${source}:1\`，当前代码推翻原发现。` };
      });
      f.write(reportPath, '```issue-verification\n' + YAML.stringify(answers) + '```\n');
      recordIndependentReview(f, id, { material: { purpose: 'review', segments: [] },
        evaluation: { acceptanceKey: 'demo', inputs: {}, completed: false,
          disposition: resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: problems }) } }, [authorOutput, ...includeFiles]);
    };
    const first = rows[0].files;
    writeRecheck('wrong-original', new Map([[first, originals.get(rows[1].files)!]]));
    assert(!outcome().closed.has(fingerprints.get(first)!));
    assert(outcome().findings.some(finding => finding.item_fingerprint === fingerprints.get(first)
      && finding.detail.includes('无法唯一对应本轮已签文件或该发现的原审查报告')));
    writeRecheck('unrelated-original', new Map([[first, unrelated]]), [unrelated]);
    assert(!outcome().closed.has(fingerprints.get(first)!));
    writeRecheck('matched-originals', originals);
    assert.deepStrictEqual(outcome().closed, new Set(fingerprints.values()));
    assert.equal(outcome().findings.length, 0);

    f.write('doc/features/demo/testing/20261129T175318Z/trace.json', '{"success":true}\n');
    assert.deepStrictEqual(outcome().closed, new Set(fingerprints.values()), 'unrelated successful testing trace leaves all three rechecks current');
    f.write(originals.get(first)!, reports.get(rows[1].files)!);
    assert.deepStrictEqual(outcome().findings.map(finding => finding.item_fingerprint), [fingerprints.get(first)],
      'replacing the cited archive invalidates only its recheck');
    f.write(originals.get(first)!, reports.get(first)!);
    const attended = originals.get(rows[2].files)!;
    assert.match(attended, /execution-report-e\d+\.json$/);
    const signedHandback = fs.readFileSync(path.join(f.root, attended), 'utf8');
    f.write(path.posix.join(path.posix.dirname(attended), 'independent-review-report.md'), reports.get(rows[2].files)!);
    f.write(attended, signedHandback + '\n');
    assert.deepStrictEqual(outcome().findings.map(finding => finding.item_fingerprint), [fingerprints.get(rows[2].files)],
      'rewriting an attended handback invalidates the original despite an equal markdown copy alongside it');
    f.write(attended, signedHandback);
    f.write(rows[1].files, 'export const route = 43;\n');
    assert.deepStrictEqual(outcome().findings.map(finding => finding.item_fingerprint), [fingerprints.get(rows[1].files)],
      'only the recheck that depends on changed production bytes is reopened');

    f.write(rows[1].files, 'export const route = 42;\n');
    const location = { ...input, phase: 'review' as const };
    assert(!readSignedStageVerifier(location), 'ordinary Review findings never request a second signature');
    // Recompute against the resolved findings and a checker that is waiting for input rather than diagnosing a failure.
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'review', 'demo', f.root, [{
      id: 'review_scope_to_design', category: 'structure', severity: 'BLOCKER', status: 'SKIP', failure_kind: 'capability_missing',
      description: 'Review scope compared with design', details: 'The current check lacks an upstream comparison input.',
    }], frameworkRoot);
    const verifierPlan = resolveVerifierPlan({ phase: 'review', track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
      workflowVerifierPrompt: workflowVerifierPrompt(loadWorkflowSpec(frameworkRoot, 'obligation-driven'), 'review') });
    const recomputed = writeRunSummaryBase(f.root, report, frameworkRoot, { verifierPlan });
    assert(!recomputed.verifier_subject_id && !readSignedStageVerifier(location));
    const disposition = resolveCurrentDisposition(readCurrentDispositionInput({ ...input, chain: ['review'],
      currentResults: [{ phase: 'review', summary: recomputed, checks: report.checks }] }));
    assert(!disposition.completionBlocking.some(problem => problem.id === 'open_finding:CR-002'
      || problem.id === 'attestation_present'));
  } },
  ...(['confirmed', 'refuted'] as const).map(verdict => ({
    name: `an author-only refusal is delivered once to ordinary Review and the ${verdict} answer is applied`,
    materializedAdapter: 'generic' as const,
    async run(f: ReturnType<typeof fixture>) {
      fs.symlinkSync(frameworkRoot, path.join(f.root, 'framework'), process.platform === 'win32' ? 'junction' : 'dir');
      const product = 'src/demo/value.ts';
      const row = { id: 'CR-701', files: product, fix: `当前值与获准行为对照在 \`${product}:1\`。` };
      await currentReviewFinding(f, row);
      const requirement = f.manifest.requirement!;
      const reviewScope = prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'request',
        requestedResults: [requirement], requestedPhases: ['review'], requirement, overwrite: true }).scope;
      const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'ordinary-refusal', adapter: 'generic', requirement,
        execution_scope: reviewScope, chain_override: reviewScope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } },
        { projectRoot: f.root });
      createGoalRun({ projectRoot: f.root, frameworkRoot, manifest, chain: reviewScope.phase_chain, forceFresh: true });
      const currentFixture = { ...f, manifest };
      const facts = 'doc/features/demo/context/facts.md';
      f.write(facts, fs.readFileSync(path.join(f.root, facts), 'utf8')
        .replace(`run_id: ${f.manifest.run_id}`, `run_id: ${manifest.run_id}`)
        .replace('established_by: coding', 'established_by: review'));
      const report = 'doc/features/demo/review/review-report.md';
      const settledFinding = '另题已核对公共返回值。';
      const settledFingerprint = itemFingerprintOf('CR-700', [product], settledFinding);
      const originalReport = fs.readFileSync(path.join(f.root, report), 'utf8')
        .replace('\n## 问题统计', `\n| CR-700 | MAJOR | 逻辑错误 | ${settledFinding} | ${product} | ${settledFinding} | 已关闭 |\n## 问题统计`)
        .replace('| MAJOR | 1 |', '| MAJOR | 2 |');
      f.write(report, originalReport);
      const input = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: manifest.run_id };
      const runDir = path.join(f.root, manifest.report_dir);
      appendRunEvent(currentFixture, { type: 'run_start', dry_run: false, chain: reviewScope.phase_chain });
      recordIndependentReview(currentFixture, 'initial-disagreement');
      const initial = readIndependentReviewFindings(input).findings.find(finding => finding.id === row.id);
      assert(initial && !initial.verificationRequired && initial.owner === 'coding');
      const problem = { ...initial, id: 'open_finding:' + row.id, phase: 'review', action: 'repair' as const, affects: 'completion' as const, severity: 'BLOCKER' as const };
      const authorWork = resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: [problem] });
      const bytes = fs.readFileSync(path.join(f.root, product));
      const different = '作者认为 **公开入口** 读取了默认值，而非测试注入值。';
      const basis = `${different}\n- 补充：配置分支把 \`42\` 映射为可见状态 | 可复查边界（第 1 行）。`;
      const observation = verdict === 'refuted'
        ? '调用公开路径后读到的是生产默认值 42，配置分支只改变展示状态，原问题的触发未出现。'
        : '从公开路径也能复现原触发，42 被测试设置覆盖，配置映射没有隔绝错误输入。';
      const author = (id: string, reason: string) => {
        const current = ensureRunControl(runDir, input.runId);
        const owner = casAcquireRunOwner(runDir, input.runId, current.current_epoch, { kind: 'process', owner_id: 'refusing-author', pid: process.pid });
        assert(owner.ok);
        const baseline = executionRequestForInvoke(runDir, 'initial-disagreement')!.request.context;
        const context: WorkUnitExecutionContext = { ...baseline, phase: 'work-unit-author', attemptId: id, owner: { ...owner.token, kind: 'process' },
          workInput: { material: { purpose: 'work-unit-author', segments: [] },
            evaluation: { acceptanceKey: 'demo', inputs: {}, disposition: authorWork, completed: true } } };
        const boundary = resolvePhaseWriteBoundary({ ...input, phaseOrder: workflow.auto_chain!, track: 'full', profileDir: f.profileDir,
          productLayerDirs: ['src'], executionRole: 'author' });
        const preSnapshot = capturePhaseInvocationSnapshot(boundary);
        const time = Date.now();
        const started = new Date(time).toISOString();
        const issued = writePhaseExecutionRequestMaterial({ context, invokeId: id, gateTimeoutMs: 0, cleanupReserveMs: 0,
          preSnapshot, writeBoundary: boundary, issuedAt: started });
        appendRunEvent(currentFixture, { ts: started, type: 'agent_invoke_start', phase: context.phase, invoke_id: id,
          attempt_id: context.attemptId, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch, handoff_request: issued.reference });
        const file = headlessLedgerPath(f.root, 'demo', 'coding');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.appendFileSync(file, JSON.stringify({ decision_id: id, run_id: input.runId, phase: 'coding',
          gate_id: REPAIR_DECLINE_GATE_PREFIX + problem.item_fingerprint, class: 'repair_candidate', decision: 'declined: ' + reason,
          must_review: true, source: 'agent', ts: new Date(time + 1).toISOString() }) + '\n');
        appendRunEvent(currentFixture, { ts: new Date(time + 2).toISOString(), type: 'agent_invoke_end', phase: context.phase, invoke_id: id,
          exit_code: 0, completion_observed: true, status: 'passed' });
        releaseRunOwner(runDir, owner.token);
      };
      author('author-refuses', basis);
      assert.equal(readAuthorReviewDeclines(f.root, 'demo', input.runId, frameworkRoot).get(problem.item_fingerprint)?.basis, basis);
      const currentFindings = () => readIndependentReviewFindings(input);
      const pending = currentFindings().findings.find(finding => finding.id === row.id)!;
      assert.equal(pending.owner, 'review');
      assert.equal(pending.verificationRequired, true);
      assert(reviewFindingIncludesCurrentDecline(pending.detail, basis));
      const disposition = resolveCurrentDisposition(readCurrentDispositionInput({ ...input, chain: ['review'] }));
      assert(independentArtifactRepairs({ ...input, currentDisposition: disposition }).some(task => task.owner === 'review'
        && task.problems.some(item => item.id === problem.id && item.action === 'verify')));

      const answered = (specificObservation: string, markClosed: boolean) => (markClosed ? originalReport.replace('| 未关闭 |', '| 已关闭 |') : originalReport)
        + '\n```issue-verification\n' + YAML.stringify([{ issue: problem.id, verdict,
          evidence: `item_fingerprint: ${problem.item_fingerprint}；${specificObservation}逐条核对 \`${product}:1\`。` }]) + '```\n';
      const reviewCalls: string[] = [];
      const otherCalls: Array<{ phase: string; work?: readonly CurrentDispositionProblem[] }> = [];
      const runReview = async (reason: string, specificObservation: string, markClosed = false) => {
        const expectedCalls = reviewCalls.length + 1;
        let reviewInstruction = '';
        const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
        const activeRun = process.env.MAISON_GOAL_RUN_ID;
        process.env.MAISON_GOAL_RUN_ID = manifest.run_id;
        process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, 'checkpoint');
        __testing_setInvokeCapabilityGate(() => null);
        __testing_setRunHarnessPhase(async () => ({ exitCode: 0, timedOut: false, waitingDetail: 'the fixture observes the actual review dispatch only' }));
        try {
          await withRuntimeTest({ root: f.root }, () => runGoal({
            args: ['--feature', 'demo', '--resume', manifest.run_id, '--adapter', 'generic', '--foreground-ok'],
            layout: { kind: 'standalone', projectRoot: f.root, frameworkRoot, frameworkRel: '' },
            authorization: { mode: 'goal_mode', autonomyAuthorized: true },
            executor: { async execute(context) {
              const work = context.workInput?.evaluation?.disposition.completionBlocking;
              if (context.phase === 'review') {
                reviewInstruction = context.instruction ?? '';
                assert.deepStrictEqual(work?.map(item => item.item_fingerprint), [problem.item_fingerprint]);
                assert(reviewFindingIncludesCurrentDecline(`${work![0].detail}；当前独立核验=confirmed；依据原文：阶段 verifier 的附加观察。`, reason),
                  'adding independent verifier observations to the same finding leaves its signed author argument identifiable');
                reviewCalls.push(context.attemptId);
                assert.equal(reviewCalls.length, expectedCalls);
                f.write(report, answered(specificObservation, markClosed));
                return { phase: context.phase, status: 'passed', exitCode: 0, completion_observed: true, stdout: '', stderr: '', command: 'controlled ordinary Review return' };
              }
              otherCalls.push({ phase: context.phase, work });
              return { phase: context.phase, status: 'waiting', exitCode: 0, stdout: '', stderr: '', command: 'other work stays outside this case' };
            } },
          }));
        } finally {
          if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
          else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
          if (activeRun === undefined) delete process.env.MAISON_GOAL_RUN_ID;
          else process.env.MAISON_GOAL_RUN_ID = activeRun;
          __testing_setRunHarnessPhase(null);
          __testing_setInvokeCapabilityGate(null);
        }
        assert.equal(reviewCalls.length, expectedCalls, JSON.stringify(otherCalls));
        const quotedReason = reason.split('\n').map(line => `> ${line}`).join('\n');
        assert.equal(reviewInstruction.split(quotedReason).length - 1, 1, 'the Review prompt supplies the full argument once');
        if (verdict === 'confirmed') {
          assert(otherCalls.some(call => call.phase === 'work-unit-author' && call.work?.some(item =>
            item.item_fingerprint === problem.item_fingerprint && item.owner === 'coding' && item.action === 'repair')), JSON.stringify(otherCalls));
          assert(!otherCalls.some(call => call.phase.startsWith('design-repair-')));
        }
      };
      const readAnswer = (specificObservation: string) => {
        const current = currentFindings();
        assert(current.closed.has(settledFingerprint), 'the prior conclusion on the other finding remains current');
        if (verdict === 'refuted') assert(current.closed.has(problem.item_fingerprint) && current.findings.length === 0);
        else assert(current.findings.some(finding => finding.item_fingerprint === problem.item_fingerprint
          && finding.owner === 'coding' && !finding.verificationRequired && finding.detail.includes(specificObservation)));
      };
      await runReview(basis, observation);
      readAnswer(observation);
      if (verdict === 'refuted') {
        const ctx = f.context('review', manifest.run_id);
        const checks = await review.check(ctx);
        assert(fs.readFileSync(path.join(f.root, report), 'utf8').includes('| 未关闭 |'));
        assert(!checks.some(check => check.id === row.id && check.status === 'FAIL'),
          'the normal checker must consume the signed refutation even while the report still shows the original open row');
        const observed = generateScriptReport(path.join(frameworkRoot, 'harness'), 'review', 'demo', f.root, checks, frameworkRoot);
        const summary = writeRunSummaryBase(f.root, observed, frameworkRoot, { resolvedInputs: ctx.resolvedInputs, factsContext: ctx.factsContext });
        const result = resolveCurrentDisposition(readCurrentDispositionInput({ ...input, chain: ['review'],
          currentResults: [{ phase: 'review', summary, checks: observed.checks }] }));
        assert(!result.completionBlocking.some(item => item.id.includes(row.id) || item.id === 'conclusion_with_verdict'));
        fs.appendFileSync(path.join(f.root, product), '\nexport const changedInput = true;\n');
        assert((await review.check(ctx)).some(check => check.id === row.id && check.status === 'FAIL'),
          'the signed refutation cannot close the row after its checked product bytes change');
        fs.writeFileSync(path.join(f.root, product), bytes);
      }
      appendRunEvent(currentFixture, { type: 'run_start', dry_run: false, chain: reviewScope.phase_chain });
      author('author-repeats', basis);
      readAnswer(observation);
      author('author-different', different);
      const reopened = currentFindings();
      assert(!reopened.closed.has(problem.item_fingerprint));
      assert(reopened.findings.some(finding => finding.item_fingerprint === problem.item_fingerprint
        && finding.owner === 'review' && finding.verificationRequired && finding.detail.includes(different)),
      'a current argument that is only part of the older one still needs its own answer');
      const newObservation = verdict === 'confirmed'
        ? '公开入口实际接收测试传入的值，绕过测试设置才会回落到 42，原触发可复现。'
        : '从公开接口直接执行时查到默认值 42，只有测试入口读取注入的值。';
      await runReview(different, newObservation, verdict === 'refuted');
      readAnswer(newObservation);
      if (verdict === 'refuted') {
        assert(fs.readFileSync(path.join(f.root, report), 'utf8').includes('| 已关闭 |'));
        appendRunEvent(currentFixture, { type: 'run_start', dry_run: false, chain: reviewScope.phase_chain });
        const third = '作者给出新的配置读取位置，请逐项核实。';
        author('author-new-location', third);
        const current = currentFindings();
        assert(!current.closed.has(problem.item_fingerprint));
        assert(current.findings.some(finding => finding.item_fingerprint === problem.item_fingerprint
          && finding.owner === 'review' && finding.verificationRequired && finding.detail.includes(third)),
        'a closed table row written with the stale answer cannot close the current dispute');
      }
      const events = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const invoked = events.filter(event => event.type === 'agent_invoke_start' && event.phase === 'review' && event.invoke_id !== 'initial-disagreement');
      assert.deepStrictEqual(invoked.map(event => event.attempt_id), reviewCalls);
      assert.deepStrictEqual(fs.readFileSync(path.join(f.root, product)), bytes);
    },
  })),
  { name: 'a Coding and Review unit without testing duties dispatches its first ordinary Review once', materializedAdapter: 'generic', async run(f) {
    fs.symlinkSync(frameworkRoot, path.join(f.root, 'framework'), process.platform === 'win32' ? 'junction' : 'dir');
    f.write('.gitignore', 'framework/\ncheckpoint/\n');
    const reportPath = 'doc/features/demo/review/review-report.md';
    const body = reviewFindingBody({ id: 'INFO-1', severity: 'INFO', files: 'src/demo/value.ts', fix: '观察当前源码', verdict: '通过' });
    f.facts();
    const requirement = f.manifest.requirement!;
    const scope = prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'request',
      requestedResults: [requirement], requestedPhases: ['coding', 'review'], requirement, overwrite: true }).scope;
    assert.deepStrictEqual(scope.phase_chain, ['coding', 'review']);
    assert(!scope.obligations.some(duty => ['unit-evidence', 'device-evidence'].includes(duty.kind) && duty.applicability === 'required'));
    const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'first-ordinary-review', adapter: 'generic', requirement,
      execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } },
      { projectRoot: f.root });
    createGoalRun({ projectRoot: f.root, frameworkRoot, manifest, chain: scope.phase_chain, forceFresh: true });
    const facts = 'doc/features/demo/context/facts.md';
    f.write(facts, fs.readFileSync(path.join(f.root, facts), 'utf8').replace(`run_id: ${f.manifest.run_id}`, `run_id: ${manifest.run_id}`));
    const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR, activeRun = process.env.MAISON_GOAL_RUN_ID;
    process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, 'checkpoint');
    process.env.MAISON_GOAL_RUN_ID = manifest.run_id;
    let reviewCalls = 0, missingReportChecks = 0;
    const contexts = new Map<'coding' | 'review', CheckContext>();
    __testing_setInvokeCapabilityGate(() => null);
    __testing_setRunHarnessPhase(async (_, __, phase) => {
      assert(phase === 'coding' || phase === 'review');
      // The fixture only writes the Review report. Its bound code, design and facts stay the same.
      const ctx = contexts.get(phase) ?? f.context(phase, manifest.run_id);
      contexts.set(phase, ctx);
      const checks: CheckResult[] = phase === 'coding' ? [
        { id: 'coding_compile', category: 'semantic', severity: 'BLOCKER', status: 'PASS', description: 'fixture build complete', details: 'controlled Coding result' },
      ] : await review.check(ctx);
      if (checks.some(check => check.failure_kind === 'missing_review_report')) missingReportChecks++;
      const report = generateScriptReport(path.join(frameworkRoot, 'harness'), phase, 'demo', f.root, checks, frameworkRoot);
      const verifierPlan = resolveVerifierPlan({ phase, track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
        workflowVerifierPrompt: workflowVerifierPrompt(loadWorkflowSpec(frameworkRoot, 'obligation-driven'), phase) });
      const options = { verifierPlan, resolvedInputs: ctx.resolvedInputs, factsContext: ctx.factsContext,
        phaseVerdict: resolvePhaseVerdict(f.root, report, frameworkRoot) };
      const summary = writeRunSummaryBase(f.root, report, frameworkRoot, phase === 'coding'
        ? prepareFixtureVerifierMaterial({ projectRoot: f.root, frameworkRoot, report, options }) : options);
      const reportsDir = featurePhaseReportsDir(f.root, 'demo', phase, frameworkRoot);
      if (phase === 'coding' && summary.verifier_subject_id) {
        publishFixtureVerifierEvidence({ projectRoot: f.root, feature: 'demo', phase, reportsDir,
          subjectId: summary.verifier_subject_id, skipSummaryPatch: true });
      }
      writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase,
        factsContext: ctx.factsContext, resolvedInputs: ctx.resolvedInputs,
        extraOutputs: ['script-report.json', 'summary.json'].map(name => path.join(reportsDir, name)) }));
      return { exitCode: report.summary.verdict === 'PASS' ? 0 : 1, timedOut: false, currentCheckObserved: true };
    });
    try {
      await withRuntimeTest({ root: f.root }, () => runGoal({
        args: ['--feature', 'demo', '--resume', manifest.run_id, '--adapter', 'generic', '--foreground-ok'],
        layout: { kind: 'standalone', projectRoot: f.root, frameworkRoot, frameworkRel: '' },
        authorization: { mode: 'goal_mode', autonomyAuthorized: true },
        executor: { async execute(context) {
          if (context.phase === 'review') {
            assert.equal(++reviewCalls, 1);
            assert(!fs.existsSync(path.join(f.root, reportPath)));
            f.write(reportPath, body);
          } else assert.equal(context.phase, 'work-unit-author');
          return { phase: context.phase, status: 'passed', exitCode: 0, completion_observed: true, stdout: '', stderr: '', command: 'controlled handback' };
        } },
      }));
      const events = fs.readFileSync(path.join(f.root, manifest.report_dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const actualCalls = events.filter(event => event.type === 'agent_invoke_start' && event.phase === 'review');
      const terminal = events.filter(event => event.type === 'run_end').at(-1);
      assert(missingReportChecks > 0, 'the actual checker must observe the missing first report');
      assert.equal(actualCalls.length, 1, JSON.stringify(terminal));
      assert.equal(reviewCalls, 1);
      assert.equal(terminal?.status, 'CHAIN_SLICE_COMPLETED', JSON.stringify(terminal));
    } finally {
      if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
      else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
      if (activeRun === undefined) delete process.env.MAISON_GOAL_RUN_ID;
      else process.env.MAISON_GOAL_RUN_ID = activeRun;
      __testing_setRunHarnessPhase(null);
      __testing_setInvokeCapabilityGate(null);
    }
  } },
  { name: 'default Review and Testing publish no verifier request or completion gap', async run(f) {
    const input = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id };
    const { report, summary } = await currentReviewFinding(f, { id: 'INFO-1', severity: 'INFO', files: 'src/demo/value.ts', fix: '审查记录', verdict: '通过' });
    recordIndependentReview(f);
    assert(!summary.verifier_report && !readSignedStageVerifier({ ...input, phase: 'review' }, summary));
    const disposition = resolveCurrentDisposition(readCurrentDispositionInput({ ...input, chain: ['review'],
      currentResults: [{ phase: 'review', summary, checks: report.checks }] }));
    assert(!disposition.completionBlocking.some(problem => problem.id === 'attestation_present'));
    for (const selectedWorkflow of ['obligation-driven', 'spec-driven']) {
      const testing = resolveVerifierPlan({ phase: 'testing', track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
        workflowVerifierPrompt: workflowVerifierPrompt(loadWorkflowSpec(frameworkRoot, selectedWorkflow), 'testing') });
      assert.equal(testing.reason, 'workflow_capability_absent');
      const script = generateScriptReport(path.join(frameworkRoot, 'harness'), 'testing', 'demo', f.root,
        [{ id: 'device_test_pass', category: 'semantic', severity: 'BLOCKER', status: 'PASS',
          description: 'native device result', details: 'the current device executed the case' }], frameworkRoot);
      const written = writeRunSummaryBase(f.root, script, frameworkRoot, { verifierPlan: testing });
      assert(!written.verifier_subject_id && !written.verifier_request && !written.verifier_report);
      assert(!readSignedStageVerifier({ ...input, phase: 'testing' }, written));
    }
  } },
  { name: 'the actual Review source gap routes the implementation back to Coding', async run(f) {
    const input = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id };
    await currentReviewFinding(f, { id: 'INFO-1', severity: 'INFO', files: 'src/demo/value.ts', fix: '观察当前源码', verdict: '通过' });
    const ctx = f.context('review');
    fs.unlinkSync(path.join(f.root, 'src/demo/value.ts'));
    const checks = await review.check(ctx);
    assert(checks.some(check => check.id === 'review_context_source_files' && check.blocking_class === 'review_context'));
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'review', 'demo', f.root, checks, frameworkRoot);
    const summary = writeRunSummaryBase(f.root, report, frameworkRoot);
    const result = resolveCurrentDisposition(readCurrentDispositionInput({ ...input, chain: ['coding', 'review'],
      currentResults: [{ phase: 'review', summary, checks: report.checks }] }));
    const finding = result.completionBlocking.find(item => item.id === 'review_context_source_files' || item.id === 'open_finding:review_context_source_files');
    assert(finding?.action === 'repair' && finding.owner === 'coding', JSON.stringify(result.completionBlocking));
  } },
  { name: 'signed local plan checks its new contract before the scope writer and UT consumes only the re-signed binding',
    materializedAdapter: 'generic' as const,
    async run(f) {
      const { frameworkRoot: installed, harnessDir } = provisionFrameworkUnder(f.root, { inProcessOnly: true });
      const feature = 'demo', base = 'doc/features/demo';
      const options = { projectRoot: f.root, frameworkRoot: installed, feature, requirement: 'make value 42' };
      const acceptance = YAML.parse(fs.readFileSync(path.join(f.root, base, 'acceptance.yaml'), 'utf8'));
      acceptance.criteria[0].ut_focus = 'value is 42';
      f.write(`${base}/acceptance.yaml`, YAML.stringify(acceptance));
      f.write('src/helper/marker.ts', 'export const marker = 0;\n');
      const { scope } = prepareFeatureScopeCandidate({ ...options, completionTarget: 'feature', requestedResults: ['delivery'],
        requestedPhases: ['plan', 'ut'], impact: { userVisibleBehaviorChange: false, reason: 'Only computation', basisPaths: ['src/demo/value.ts'] } });
      assert.deepEqual(scope.phase_chain, ['ut']);
      const fingerprint = (value: ExecutionScope) => value.obligations.find(fact => fact.kind === 'design-context')?.basis[0]?.content_fingerprint;
      const prior = fingerprint(scope);
      assert(prior);
      const manifest = buildGoalManifestFromInput({ feature, run_id: 'signed-local-plan', adapter: 'generic', requirement: options.requirement,
        execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, options);
      createGoalRun({ ...options, manifest, chain: scope.phase_chain, forceFresh: true });
      const runDir = path.resolve(f.root, manifest.report_dir);
      const events = () => fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const reportsDir = featurePhaseReportsDir(f.root, feature, 'plan', installed);
      const readReport = (phase: string) => JSON.parse(fs.readFileSync(path.join(
        featurePhaseReportsDir(f.root, feature, phase, installed), 'script-report.json'), 'utf8'));
      const currentFingerprint = () => fingerprint(loadEffectiveExecutionScope(f.root, feature, manifest.run_id)!);
      const checkEntry = (phase: string, goalAttemptId?: string) => {
        const entry = resolveCapabilityResolutionEntryInput({ ...options, phase, featuresDir: 'doc/features', goalRunId: manifest.run_id, goalAttemptId });
        return resolveCapabilityInputs({ ...options, ...entry, phase, track: 'full' }).inputs?.values.contracts;
      };
      const phases: string[] = [];
      const stop = new AbortController();
      let consumedContracts: string | undefined;
      const priorCheckpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR, priorTranspile = process.env.TS_NODE_TRANSPILE_ONLY;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, 'checkpoint');
      process.env.TS_NODE_TRANSPILE_ONLY = '1';
      __testing_setInvokeCapabilityGate(() => null);
      try {
        await withRuntimeTest({ root: f.root, evidenceFiles: [path.join(reportsDir, 'summary.json')] }, () => runGoal({
          args: ['--feature', feature, '--resume', manifest.run_id, '--adapter', 'generic', '--foreground-ok'],
          layout: { kind: 'consumer', projectRoot: f.root, frameworkRoot: installed, frameworkRel: 'framework' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          executionControls: { signal: stop.signal },
          onScopeRevision() {
            if (events().at(-1)?.trigger?.check_id !== 'design_scope_facts') return;
            __testing_setRunHarnessPhase(async (projectRoot, root, phase, checkedFeature, _dry, _manifest, round) => {
              assert.equal(phase, 'ut');
              assert.equal(checkedFeature, feature);
              assert.equal(projectRoot, f.root);
              assert.equal(root, installed);
              assert.equal(round?.runId, manifest.run_id);
              const contracts = checkEntry(phase, round?.attemptId);
              assert(contracts?.state === 'resolved', JSON.stringify(contracts));
              consumedContracts = contracts.binding.content_fingerprint;
              stop.abort();
              return { exitCode: 0, timedOut: false, currentCheckObserved: false };
            });
          },
          executor: { async execute(context) {
            phases.push(context.phase);
            if (context.phase === 'work-unit-author') {
              assert.deepEqual(phases, ['work-unit-author']);
              assert(context.instruction?.includes('plan 的普通阶段检查入口'));
              f.facts();
              const facts = fs.readFileSync(path.join(f.root, base, 'context/facts.md'), 'utf8')
                .replace(f.manifest.run_id, manifest.run_id).replace('established_by: coding', 'established_by: ut');
              f.write(`${base}/context/facts.md`, facts);
              f.write(`${base}/contracts.yaml`, YAML.stringify({ ...f.contracts, modules: [...f.contracts.modules,
                { name: 'helper', layer: 'src', package_path: 'src/helper' }] }));
              for (const phase of ['plan', 'ut']) {
                const unissued = checkEntry(phase);
                assert(unissued?.state === 'invalid' && /input binding stale.*contracts.yaml.*由 plan.*重签/.test(unissued.detail));
              }
              const result = spawnSync(process.execPath, [...testCliArgs(path.join(harnessDir, 'harness-runner.ts'), ['-r', 'ts-node/register/transpile-only']),
                '--feature', feature, '--phase', 'plan', '--summary'],
              { cwd: harnessDir, env: { ...process.env, ...context.childEnv }, encoding: 'utf8', timeout: 15_000 });
              assert(readReport('plan').checks.some((check: CheckResult) => check.id === 'design_scope_facts' && check.scope_revision_input),
                result.stdout + result.stderr);
              assert.equal(currentFingerprint(), prior, 'author check cannot revise the scope');
            } else {
              assert.equal(context.phase, 'plan-verifier-format-repair');
              assert.equal(currentFingerprint(), prior, 'verification must precede the revision');
              assert(events().some(event => event.type === 'harness_end' && event.phase === 'plan' && event.exit_code === 1),
                'formal plan check returns its pending independent request');
              const signed = readSignedStageVerifier({ ...options, phase: 'plan' });
              assert(signed);
              const request = parseDeliveredFixtureRequest(signed.requestText, context.instruction ?? '', { ...options, phase: 'plan' });
              const draft = executionRequestForInvoke(runDir, `${context.phase}-${context.attemptId}`)?.request.write_boundary?.verifierResultPath;
              assert(draft);
              publishFixtureVerifierEvidence({ ...options, phase: 'plan', reportsDir, subjectId: request.subject_id,
                draftPath: path.resolve(f.root, draft), skipSummaryPatch: true, reportText:
                  '| id | status | severity | 证据 |\n|---|---|---|---|\n| acceptance_to_interface | PASS | BLOCKER | Existing source and declared module |\n' });
            }
            return { phase: context.phase, status: 'passed', exitCode: 0, completion_observed: true, stdout: '', stderr: '', command: 'controlled handback' };
          } },
        }));
        assert.deepEqual(phases, ['work-unit-author', 'plan-verifier-format-repair']);
        const records = events();
        const revision = records.findIndex(event => event.type === 'scope_revised' && event.trigger?.check_id === 'design_scope_facts');
        assert(revision > records.findIndex(event => event.type === 'agent_invoke_end' && event.phase === 'plan-verifier-format-repair'));
        assert(records.findIndex(event => event.type === 'harness_start' && event.phase === 'ut') > revision);
        assert.notEqual(currentFingerprint(), prior);
        assert.equal(consumedContracts, currentFingerprint());
      } finally {
        if (priorCheckpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorCheckpoint;
        if (priorTranspile === undefined) delete process.env.TS_NODE_TRANSPILE_ONLY;
        else process.env.TS_NODE_TRANSPILE_ONLY = priorTranspile;
        __testing_setInvokeCapabilityGate(null);
        __testing_setRunHarnessPhase(null);
      }
    } },
  { name: 'verifier comparison ignores report and HAP refresh but observes only related authored changes', run(f) {
    const base = 'doc/features/demo';
    const source = 'src/demo/value.ts';
    const plan = `${base}/testing/test-plan.md`;
    const report = `${base}/testing/test-report.md`;
    const summary = `${base}/testing/reports/summary.json`;
    const hap = 'src/demo/delivery.hap';
    const files = [source, plan, report, summary, hap];
    const view = (phase: string) => buildVerifierMaterialView({ projectRoot: f.root, frameworkRoot,
      feature: 'demo', phase, runId: f.manifest.run_id, gateFingerprint: null, phaseRuleText: '', templateText: '', checks: [],
      contextFiles: files.map(label => ({ label, content: '' })) });
    for (const file of files.slice(1)) f.write(file, 'first\n');
    const phases = ['coding', 'ut', 'review'];
    const before = phases.map(view);
    const changed = (index: number) => {
      const previous = before[index];
      writeVerifierMaterial(featurePhaseReportsDir(f.root, 'demo', previous.phase, frameworkRoot), previous.material_sha256, previous);
      return hasChangedVerifierMaterialInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id,
        phase: previous.phase, summary: { verifier_subject_id: previous.material_sha256 } });
    };
    const equivalent = (index: number) => verifierMaterialsEquivalent(before[index], view(phases[index]), f.root);
    for (const file of [report, summary, hap]) f.write(file, 'renewed unrelated evidence\n');
    assert(phases.every((_, index) => equivalent(index) && !changed(index)));
    f.write(plan, 'new observable test behavior\n');
    assert(equivalent(0) && equivalent(1) && !changed(0) && !changed(1));
    assert(!equivalent(2) && changed(2));
    f.write(source, 'export const value = 42;\n');
    assert(phases.every((_, index) => !equivalent(index) && changed(index)));
  } },
  ...(['spec', 'plan'] as const).flatMap(phase => (['self-check-pass', 'self-check-fail', 'formal-check-pass'] as const).map(scenario => ({
    name: `managed ${phase} stage verifier uses the formal check origin for ${scenario}`,
    materializedAdapter: 'generic' as const,
    async run(f: ReturnType<typeof fixture>) {
      fs.symlinkSync(frameworkRoot, path.join(f.root, 'framework'), process.platform === 'win32' ? 'junction' : 'dir');
      const historyDir = path.join(__dirname, '../fixtures/host-recovery-history/20261201-open-card-recovery');
      const incident = JSON.parse(fs.readFileSync(path.join(historyDir, 'spec-summary.json'), 'utf8'));
      const incidentEvents = fs.readFileSync(path.join(historyDir, 'cu-events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert(!incidentEvents.some(event => event.type === 'harness_start' && event.phase === incident.phase));
      const requirement = phase === 'spec' ? 'Verify current acceptance criteria' : 'Verify current implementation contracts';
      const location = { projectRoot: f.root, frameworkRoot, feature: 'demo', phase };
      const selectedWorkflow = loadWorkflowSpec(frameworkRoot, 'obligation-driven');
      const kind = phase === 'spec' ? 'acceptance-definition' : 'design-decision';
      const scope = resolveExecutionScope({ request: { completion_target: 'request', requested_results: [requirement], requested_phases: [phase] },
        facts: [{ id: kind, kind, applicability: 'required', reason: requirement, basis: [] }], contract_fingerprints: [] }, selectedWorkflow);
      const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: `${phase}-check-origin`, adapter: 'generic',
        requirement, execution_scope: scope, chain_override: scope.phase_chain,
        unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
      createGoalRun({ ...location, manifest, chain: scope.phase_chain, forceFresh: true });
      const input = { ...location, runId: manifest.run_id };
      const runDir = path.resolve(f.root, manifest.report_dir);
      const reportsDir = featurePhaseReportsDir(f.root, 'demo', phase, frameworkRoot);
      const summaryPath = path.join(reportsDir, 'summary.json');
      const readEvents = () => fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const verifierPlan = resolveVerifierPlan({ phase, track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
        workflowVerifierPrompt: workflowVerifierPrompt(selectedWorkflow, phase) });
      const publish = (attemptId: string, check: string) => {
        const entry = resolveCapabilityResolutionEntryInput({ ...input, featuresDir: 'doc/features', goalRunId: manifest.run_id,
          goalAttemptId: attemptId, purpose: 'bound-verifier' });
        const resolved = resolveCapabilityInputs({ ...input, track: 'full', ...entry });
        const report = generateScriptReport(path.join(frameworkRoot, 'harness'), phase, 'demo', f.root, [
          { id: check, category: 'structure', severity: 'BLOCKER', status: 'PASS',
            description: 'The current definition is readable', details: 'Current definition and its references resolve' },
        ], frameworkRoot, resolved.report);
        const options = { verifierPlan, resolvedInputs: resolved.inputs, factsContext: entry.factsContext,
          phaseVerdict: resolvePhaseVerdict(f.root, report, frameworkRoot) };
        const summary = writeRunSummaryBase(f.root, report, frameworkRoot, prepareFixtureVerifierMaterial({ ...input, report, options }));
        writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ ...input, resolvedInputs: resolved.inputs, factsContext: entry.factsContext }));
        assert(summary.verifier_request && summary.verifier_subject_id);
        return summary;
      };
      const checks = scenario === 'self-check-fail' ? 2 : 1;
      const checkId = phase === 'spec' ? 'acceptance_testable' : 'acceptance_to_interface';
      let selfCheckSubject: string | undefined;
      let repairedSubject: string | undefined;
      let authorAttempt: string | undefined;
      const checkedSubjects: string[] = [];
      const verifiedSubjects: string[] = [];
      const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
      process.env.MAISON_GOAL_RUN_ID = manifest.run_id;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, 'checkpoint');
      __testing_setInvokeCapabilityGate(() => null);
      __testing_setRunHarnessPhase(async (_, __, family, _feature, _dryRun, _manifest, round) => {
        assert.equal(family, phase);
        assert(round && round.attemptId === authorAttempt, 'formal check uses the actual author attempt');
        assert(checkedSubjects.length < checks, 'a qualified formal check must not be repeated');
        const check = repairedSubject ? 'fixture_repaired_definition' : checks === 2 ? 'fixture_definition_references' : 'fixture_definition_read';
        checkedSubjects.push(publish(round.attemptId, check).verifier_subject_id!);
        return { exitCode: 0, timedOut: false, currentCheckObserved: true };
      });
      try {
        await withRuntimeTest({ root: f.root, evidenceFiles: [summaryPath] }, () => runGoal({
          args: ['--feature', 'demo', '--resume', manifest.run_id, '--adapter', 'generic', '--foreground-ok'],
          layout: { kind: 'standalone', projectRoot: f.root, frameworkRoot, frameworkRel: '' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          executor: { async execute(context) {
            if (context.phase === 'work-unit-author') {
              if (authorAttempt) {
                assert(checks === 2 && !repairedSubject, 'only an actual independent rejection routes to the author');
                assert(context.instruction?.includes(checkId));
                const evidence = loadVerifierEvidence(f.root, 'demo', phase, { frameworkRoot });
                assert(evidence.ok && evidence.evidence.verdict === 'FAIL' && evidence.evidence.subject_id === checkedSubjects[0]);
                authorAttempt = context.attemptId;
                repairedSubject = publish(authorAttempt, 'fixture_repaired_definition').verifier_subject_id;
              } else if (scenario !== 'formal-check-pass') {
                authorAttempt = context.attemptId;
                const summary = publish(authorAttempt, 'fixture_definition_read');
                assert.equal(summary.verdict, incident.verdict);
                assert.equal(summary.closure_status, incident.closure_status);
                assert.equal(summary.report_validity, incident.report_validity);
                selfCheckSubject = summary.verifier_subject_id;
                assert(!readEvents().some(event => event.type === 'harness_start' && event.phase === phase));
              } else authorAttempt = context.attemptId;
            } else {
              assert.equal(context.phase, `${phase}-verifier-format-repair`);
              const signed = readSignedStageVerifier(input);
              assert(signed && checkedSubjects.length > verifiedSubjects.length, 'the verifier must follow the formal check');
              const events = readEvents();
              assert(events.some(event => event.type === 'harness_end' && event.invoke_id === `${phase}-${authorAttempt}`), 'the verifier must use the current formal attempt');
              const request = parseDeliveredFixtureRequest(signed.requestText, context.instruction ?? '', input);
              assert.equal(request.subject_id, checkedSubjects.at(-1));
              const rejection = checks === 2 && !verifiedSubjects.length;
              verifiedSubjects.push(request.subject_id);
              const draft = executionRequestForInvoke(runDir, `${context.phase}-${context.attemptId}`)?.request.write_boundary?.verifierResultPath;
              assert(draft);
              const reportText = phase === 'spec' && rejection
                ? fs.readFileSync(path.join(historyDir, 'spec-verifier-return.md'), 'utf8')
                : `| id | status | severity | 证据 |\n|---|---|---|---|\n| ${checkId} | ${rejection ? 'FAIL' : 'PASS'} | BLOCKER | 当前契约和验收的追溯依据 |\n`;
              publishFixtureVerifierEvidence({ ...input, reportsDir, subjectId: request.subject_id, verdict: rejection ? 'FAIL' : 'PASS',
                draftPath: path.resolve(f.root, draft), skipSummaryPatch: true, reportText });
            }
            return { phase: context.phase, status: 'passed', exitCode: 0, completion_observed: true, stdout: '', stderr: '', command: 'controlled actual handback' };
          } },
        }));
        const events = readEvents();
        assert.deepEqual(verifiedSubjects, checkedSubjects, JSON.stringify(events.slice(-5)));
        assert.equal(events.filter(event => event.type === 'harness_start' && event.phase === phase).length, checks);
        assert.equal(events.filter(event => event.type === 'agent_invoke_start' && event.phase === `${phase}-verifier-format-repair`).length, checks);
        if (scenario === 'self-check-pass') assert.equal(selfCheckSubject, checkedSubjects[0], 'same subject must still be consumed after establishing origin');
        if (checks === 2) {
          assert(selfCheckSubject && selfCheckSubject !== checkedSubjects[0], 'formal check can publish different current material');
          assert(repairedSubject && repairedSubject === checkedSubjects[1], 'a new self-check needs the repair attempt even when its subject remains unchanged');
        }
        assert.equal(JSON.parse(fs.readFileSync(summaryPath, 'utf8')).closure_status, 'closed');
        const receipt = fs.readFileSync(resolveReceiptFilePath(f.root, 'demo', phase).path, 'utf8');
        assert(receipt.includes(`claimed_attempt_id: "${authorAttempt}"`));
        assert.equal(events.filter(event => event.type === 'run_end').at(-1)?.status, 'CHAIN_SLICE_COMPLETED');
      } finally {
        if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
        __testing_setInvokeCapabilityGate(null);
        __testing_setRunHarnessPhase(null);
      }
    },
  }))),
  ...(['coding', 'ut'] as const).flatMap(phase => (['PASS', 'FAIL', 'framework-gap', ...(phase === 'coding' ? ['same-ID'] as const : [])] as const).map(revisedVerdict => ({
    name: `managed ${phase} verifier rechecks the author's revised version once and consumes ${revisedVerdict}`,
    materializedAdapter: 'generic' as const,
    async run(f: ReturnType<typeof fixture>) {
      const sourceFramework = path.resolve(__dirname, '../../..');
      const utFramework = phase === 'ut' ? frameworkDeclaringTsSources() : undefined;
      if (utFramework) {
        const generic = path.join(utFramework, 'profiles/generic');
        fs.mkdirSync(path.join(generic, 'harness'), { recursive: true });
        fs.copyFileSync(path.join(sourceFramework, 'profiles/generic/profile.yaml'), path.join(generic, 'profile.yaml'));
        fs.copyFileSync(path.join(utFramework, 'profiles/hmos-app/harness/profile-path-conventions.js'),
          path.join(generic, 'harness/profile-path-conventions.js'));
        f.write('doc/features/demo/contracts.yaml', YAML.stringify({ ...f.contracts, files: [...f.contracts.files, UT_TEST] }));
      }
      const frameworkRoot = utFramework ?? sourceFramework;
      fs.symlinkSync(frameworkRoot, path.join(f.root, 'framework'), process.platform === 'win32' ? 'junction' : 'dir');
      const requirement = phase === 'ut' ? 'verify the approved unit behavior' : f.manifest.requirement!;
      const scope = prepareFeatureScopeCandidate({
        projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'request',
        requestedResults: [requirement], requestedPhases: [phase], requirement, overwrite: true,
      }).scope;
      const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: `${phase}-verifier-repair`, adapter: 'generic',
        requirement, execution_scope: scope, chain_override: scope.phase_chain,
        unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
      createGoalRun({ projectRoot: f.root, frameworkRoot, manifest, chain: scope.phase_chain, forceFresh: true });
      const runDir = path.resolve(f.root, manifest.report_dir);
      const reportsDir = featurePhaseReportsDir(f.root, 'demo', phase, frameworkRoot);
      const input = { projectRoot: f.root, frameworkRoot, feature: 'demo', phase, runId: manifest.run_id };
      const file = phase === 'coding' ? 'src/demo/value.ts' : UT_TEST;
      const item = phase === 'coding' ? 'business_logic_correctness' : 'end_to_end_driving';
      const replacesQuestion = revisedVerdict === 'same-ID';
      const issueFile = 'doc/features/demo/coding/upstream-issues.md';
      const issueTarget = 'doc/features/demo/plan/plan.md';
      const oldQuestion = '核实空输入返回空结果的依据';
      const newQuestion = '核实空输入时调用方能否识别失败';
      const writeQuestion = (question: string) => f.write(issueFile, [
        '# 当前上游问题', '## 问题清单',
        '| ID | 严重程度 | 分类 | 涉及文件 | 问题描述 | 修复建议 |', '|---|---|---|---|---|---|',
        `| UP-001 | MAJOR | 契约 | ${issueTarget} | \`${issueTarget}:1\` ${question} | 对齐调用方行为 |`,
      ].join('\n') + '\n');
      if (replacesQuestion) {
        f.write(issueTarget, '# 当前施工契约\n调用方区分空结果与可重试错误。\n');
        writeQuestion(oldQuestion);
      }
      const subjects: NonNullable<ReturnType<typeof readSignedStageVerifier>>[] = [];
      const inspected: string[] = [];
      let authors = 0;
      let checks = 0;
      const checkpoint = process.env.MAISON_GOAL_CHECKPOINT_DIR;
      const activeRun = process.env.MAISON_GOAL_RUN_ID;
      process.env.MAISON_GOAL_RUN_ID = manifest.run_id;
      process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(f.root, 'checkpoint');
      __testing_setInvokeCapabilityGate(() => null);
      __testing_setRunHarnessPhase(async (_, __, currentPhase, _feature, _dryRun, _manifest, round) => {
        if (currentPhase !== phase) return { exitCode: 0, timedOut: false, waitingDetail: 'another obligation is outside the case' };
        assert(++checks <= 3, 'must not rerun the same checker');
        const entry = resolveCapabilityResolutionEntryInput({ ...input, featuresDir: 'doc/features',
          goalRunId: manifest.run_id, goalAttemptId: round?.attemptId, purpose: 'bound-verifier' });
        const resolvedInputs = resolveCapabilityInputs({ ...input, track: 'full', ...entry }).inputs;
        const frameworkGap = checks > 1 && revisedVerdict === 'framework-gap';
        const report = generateScriptReport(path.join(frameworkRoot, 'harness'), phase, 'demo', f.root,
          [frameworkGap
            ? { id: 'fixture_tool_publication_unavailable', category: 'semantic', severity: 'BLOCKER', status: 'SKIP',
              failure_kind: 'framework_bug', blocking_class: 'framework_internal',
              description: 'current tool publication incomplete', details: 'framework cannot publish this original' }
            : { id: phase === 'coding' ? 'coding_compile' : 'ut_execute', category: 'semantic', severity: 'BLOCKER',
              status: 'PASS', description: 'current native execution succeeded', details: 'actual source bytes selected by the controlled tool' }], frameworkRoot);
        const verifierPlan = resolveVerifierPlan({ phase, track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
          workflowVerifierPrompt: workflowVerifierPrompt(loadWorkflowSpec(frameworkRoot, 'obligation-driven'), phase) });
        const phaseVerdict = resolvePhaseVerdict(f.root, report, frameworkRoot);
        const options = { verifierPlan, resolvedInputs, factsContext: entry.factsContext, phaseVerdict };
        const writerOptions = replacesQuestion ? (() => {
          const loader = new SpecLoader(f.root, undefined, undefined, frameworkRoot);
          const layout = { kind: 'standalone' as const, projectRoot: f.root, frameworkRoot, frameworkRel: '' };
          const assembled = assembleVerifierPhasePrompt(path.join(frameworkRoot, 'harness'), layout, loader, {
            phase, feature: 'demo', phaseRule: loader.loadPhaseRule(phase), featureSpec: loader.loadFeatureSpec('demo', resolvedInputs),
            resolvedInputs, factsContext: entry.factsContext,
          }, report, { phaseIssues: phaseVerdict.phaseIssues ?? null, goalBrief: null, verifierPromptRel: verifierPlan.verifier_prompt ?? undefined,
            resolvedProfile: loadResolvedProfile(f.root, loadFrameworkConfig(f.root), frameworkRoot) });
          fs.writeFileSync(path.join(reportsDir, 'ai-prompt.md'), assembled.prompt);
          return { ...options, verifierMaterial: assembled.material };
        })() : prepareFixtureVerifierMaterial({ ...input, report, options });
        const written = writeRunSummaryBase(f.root, report, frameworkRoot, writerOptions);
        if (frameworkGap) {
          const original = subjects[0];
          assert(original && !written.verifier_request);
          f.write(`doc/features/demo/${phase}/reports/summary.json`, JSON.stringify({ ...written,
            verifier_subject_id: original.request.subject_id,
            verifier_report: original.reportRel,
            verifier_request: path.relative(f.root, original.requestPath).replace(/\\/g, '/'),
          }));
          f.write('doc/features/demo/testing/test-report.md', `unrelated report refresh ${checks}\n`);
        }
        writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({
          ...input, phase, extraInputs: [file], resolvedInputs, factsContext: entry.factsContext,
        }));
        if (checks > 1 && revisedVerdict === 'PASS') {
          // A machine observation can request a further check without invalidating the freshly signed static inputs.
          appendRunEvent(f, { type: 'condition_wait_ready', phase, probe: 'controlled-machine-observation' }, path.join(runDir, 'events.jsonl'));
        }
        return { exitCode: frameworkGap ? 1 : 0, timedOut: false, currentCheckObserved: true };
      });
      try {
        const run = () => withRuntimeTest({ root: f.root, evidenceFiles: [path.join(reportsDir, 'summary.json')] }, () => runGoal({
          args: ['--feature', 'demo', '--resume', manifest.run_id, '--adapter', 'generic', '--foreground-ok'],
          layout: { kind: 'standalone', projectRoot: f.root, frameworkRoot, frameworkRel: '' },
          authorization: { mode: 'goal_mode', autonomyAuthorized: true },
          executor: { async execute(context) {
            if (context.phase === 'work-unit-author') {
              assert(++authors <= 3, 'same repair must eventually pause');
              if (replacesQuestion && authors === 2) writeQuestion(newQuestion);
              else if (authors <= 2) f.write(file, phase === 'coding' ? `export const value = ${authors === 1 ? 1 : 42};\n`
                : `import { value } from '${path.posix.relative(path.posix.dirname(UT_TEST), 'src/demo/value')}';\n`
                  + `export default function unitCases() { it('AC-1 observes the public value', 0, () => { `
                  + (authors === 1 ? 'expect(value !== undefined).assertTrue();' : 'expect(value).assertEqual(1);') + ' }); }\n');
            } else {
              assert.equal(context.phase, `${phase}-verifier-format-repair`);
              const signed = readSignedStageVerifier(input);
              assert(signed);
              subjects.push(signed);
              inspected.push(fs.readFileSync(path.join(f.root, file), 'utf8'));
              assert(subjects.length <= 2, 'only a changed authored version warrants new semantic verification');
              const draft = executionRequestForInvoke(runDir, `${context.phase}-${context.attemptId}`)?.request.write_boundary?.verifierResultPath;
              assert(draft && path.resolve(f.root, draft) !== signed.reportPath);
              assert(revisedVerdict !== 'framework-gap' || subjects.length === 1, 'legacy request fields are not current work');
              const verdict = subjects.length === 1 || revisedVerdict === 'framework-gap' || revisedVerdict === 'FAIL' ? 'FAIL' : 'PASS';
              const issueAnswer = replacesQuestion ? (() => {
                const before = subjects.length === 1;
                assert(fs.readFileSync(signed.promptPath, 'utf8').includes(before ? oldQuestion : newQuestion));
                return '\n```issue-verification\n' + YAML.stringify([{ issue: 'UP-001', verdict: 'refuted', evidence: `${issueTarget} ${before
                  ? '版本定义了可预期的空结果，调用路径读取一致。' : '错误码已经区分可重试失败与合法空结果。'}` }]) + '```\n';
              })() : '';
              publishFixtureVerifierEvidence({ ...input, reportsDir, subjectId: signed.request.subject_id, verdict,
                draftPath: path.resolve(f.root, draft), skipSummaryPatch: true, reportText:
                  `| id | status | severity | 证据 |\n|---|---|---|---|\n| ${item} | ${verdict} | BLOCKER | ${file}:1 读取实际行为断言 |\n` + issueAnswer });
            }
            return { phase: context.phase, status: 'passed', exitCode: 0, completion_observed: true, stdout: '', stderr: '', command: 'controlled actual handback' };
          } },
        }));
        await run();
        const actualSubjects = subjects.map(signed => signed.request.subject_id);
        const verificationCount = revisedVerdict === 'framework-gap' ? 1 : 2;
        assert.equal(new Set(actualSubjects).size, verificationCount, JSON.stringify({ authors, checks, actualSubjects,
          events: fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').slice(-6).map(line => JSON.parse(line)) }));
        if (verificationCount === 2) {
          if (replacesQuestion) assert.equal(inspected[0], inspected[1], 'the changed producer question alone is a different signed review input');
          else assert.notEqual(inspected[0], inspected[1]);
        }
        const events = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        if (phase === 'ut') assert(events.some(event => event.type === 'phase_write_observed'
          && event.owned?.some((write: { path: string; owner: string; how: string }) =>
            write.path === UT_TEST && write.owner === 'ut' && write.how === 'modified')));
        assert.equal(events.filter(event => event.type === 'agent_invoke_start' && event.phase === `${phase}-verifier-format-repair`).length, verificationCount);
        assert.equal(events.filter(event => event.type === 'harness_start' && event.phase === phase).length, 2);
        const terminal = events.filter(event => event.type === 'run_end').at(-1);
        assert.equal(terminal?.status, revisedVerdict === 'PASS' || replacesQuestion ? 'CHAIN_SLICE_COMPLETED' : 'HALTED');
        if (revisedVerdict === 'framework-gap') {
          assert.equal(terminal.halt_reason, 'no_progress_guard');
          assert(!events.some(event => event.type === 'scope_revised'));
          assert(!readSignedStageVerifier(input));
          f.write('doc/features/demo/testing/test-report.md', 'refreshed report alone\n');
          f.write('doc/features/demo/testing/reports/summary.json', JSON.stringify({ generated_at: new Date().toISOString() }));
          await run();
          const resumed = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').trim().split('\n')
            .map(line => JSON.parse(line)).slice(events.length);
          assert(!resumed.some(event => ['agent_invoke_start', 'harness_start', 'scope_revised'].includes(event.type)),
            'report and summary refresh alone creates no new author, Review, verifier, tool, or scope change');
          assert.equal(resumed.find(event => event.type === 'run_end')?.halt_reason, 'no_progress_guard');
          return;
        }
        const evidence = loadVerifierEvidence(f.root, 'demo', phase, { frameworkRoot });
        assert(evidence.ok && evidence.evidence.subject_id === actualSubjects[1] && evidence.evidence.verdict === (replacesQuestion ? 'PASS' : revisedVerdict), JSON.stringify(evidence));
        if (replacesQuestion) assert(evidence.evidence.report_text.includes('错误码已经区分可重试失败与合法空结果'));
        const disposition = resolveCurrentDisposition(readCurrentDispositionInput({ ...input, chain: [phase] }));
        const blocker = disposition.completionBlocking.find(problem => problem.id === 'attestation_present');
        assert.equal(!!blocker, revisedVerdict === 'FAIL');
        if (blocker) {
          assert.equal(blocker.owner, phase);
          assert(blocker.detail.includes(item) && blocker.detail.includes(file));
        }
      } finally {
        if (checkpoint === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR;
        else process.env.MAISON_GOAL_CHECKPOINT_DIR = checkpoint;
        if (activeRun === undefined) delete process.env.MAISON_GOAL_RUN_ID;
        else process.env.MAISON_GOAL_RUN_ID = activeRun;
        __testing_setRunHarnessPhase(null);
        __testing_setInvokeCapabilityGate(null);
        if (utFramework) removeShimFramework(utFramework);
      }
    },
  }))),
  { name: 'signed review tolerates code members while holding ambiguous columns and unsigned evidence references', async run(f) {
    const row = { id: 'CR-001', files: 'src/demo/value.ts',
      fix: '`src/demo/value.ts:1` 的 `flowStore.start` 未提供真实的 `product.bankCode`' };
    f.write('src/demo/old/review-note.txt', 'old observation\n');
    f.write('src/demo/new/review-note.txt', 'new observation\n');
    await currentReviewFinding(f, row);
    const file = path.join(f.root, 'doc/features/demo/review/review-report.md');
    const unverified = [
      ['CR-003', '`review-note.txt` 记录失败'],
      ['CR-004', '`missing-note.txt:1` 记录失败'],
      ['CR-005', '`src/demo/unbound-note.txt` 记录失败'],
    ].map(([id, diagnosis]) => `| ${id} | MAJOR | 逻辑错误 | ${diagnosis} | | ${row.files} | 待核 | 未关闭 |`);
    const reportText = fs.readFileSync(file, 'utf8')
      .replace('| 问题描述 |', '| 问题描述 | 描述 |')
      .replace('|---|---|---|---|---|---|---|', '|---|---|---|---|---|---|---|---|')
      .replace(`| ${row.id} | MAJOR | 逻辑错误 | ${row.fix} |`,
        [`| CR-002 | MAJOR | 逻辑错误 | 诊断甲 | 诊断乙 | ${row.files} | 待核 | 未关闭 |`,
          ...unverified,
          `| ${row.id} | MAJOR | 逻辑错误 | ${row.fix} | ${row.fix} |`].join('\n'));
    fs.writeFileSync(file, reportText);
    recordIndependentReview(f);
    f.write('src/demo/unbound-note.txt', 'not in the signed request\n');
    const responsibility = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id };
    const phaseIssues = readPhaseRepairIssues(f.root, 'demo', 'review', responsibility);
    const checks = await review.check(f.context('review'));
    assert.equal(checks.find(check => check.id === 'issue_table_format')?.status, 'FAIL');
    const candidates = collectPhaseRepairCandidates({ phase: 'review', reportValidity: 'FAIL', phaseIssues,
      reviewReportText: reportText, verifierReportText: null, responsibility, checks: [] });
    assert.deepStrictEqual(candidates.map(candidate => [candidate.id, candidate.category]), [[row.id, 'coding']]);
  } },
  { name: 'an unanswered signed acceptance review preserves the unchanged verified native review row', async run(f) {
    const row = { id: 'CR-022', files: 'src/demo/value.ts', fix: '核对生产输入：`src/demo/value.ts:1`' };
    await currentReviewFinding(f, row);
    recordIndependentReview(f, 'current-native-row');
    const runId = f.manifest.run_id, feature = 'demo';
    const readRows = () => readPhaseRepairIssues(f.root, feature, 'review', { frameworkRoot, runId })?.independentReviewRows;
    assert(readRows()?.includes(row.id));
    const issue = 'acceptance_test_strength_AC-1';
    recordIndependentReview(f, 'unanswered-acceptance', { material: { purpose: 'review', segments: [], acceptanceReview: { [issue]: ['current-digest'] } } }, [], 'session', false);
    const [unanswered] = readIndependentReviewOutputs(f.root, feature, runId);
    assert(unanswered?.material[issue] && unanswered.entries.length === 0 && unanswered.reason.includes('未交回可核对的答卷原件'));
    assert(readRows()?.includes(row.id), 'the latest signed request without a new output cannot hide the prior signed verification of the live report');
  } },
  { name: '3f8a6c21 native review keeps best-effort visual findings disclosed', requirement: '尽量完成界面，允许视觉差异披露', async run(f) {
    const { initializeFidelityRouting } = require('../../scripts/utils/goal-preflight') as typeof import('../../scripts/utils/goal-preflight');
    initializeFidelityRouting({ projectRoot: f.root, frameworkRoot, feature: 'demo', requirement: f.manifest.requirement!,
      featuresDirRel: 'doc/features', executionIdentity: 'visual-native', requirementProvenance: 'explicit_cli' });
    const row = { id: 'CR-STYLE', files: 'src/demo/value.ts', fix: '允许披露的颜色细节差异', classification: '视觉保真', verdict: '有条件通过' };
    await currentReviewFinding(f, row); recordIndependentReview(f);
    const disposition = resolveCurrentDisposition(readCurrentDispositionInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', chain: ['review'], runId: f.manifest.run_id }));
    assert(!disposition.completionBlocking.some(problem => problem.id.includes(row.id)), JSON.stringify(disposition));
  } },
  { name: 'reclaimed partial work reads bound current source and excludes generated output', run(f) {
    const fw = frameworkDeclaringTsSources();
    try {
      const cfg = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
      cfg.project_profile = { name: 'hmos-app', sub_variant: 'app' };
      f.write('framework.config.json', JSON.stringify(cfg)); clearFrameworkConfigCache();
      f.write('build-profile.json5', JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'demo', srcPath: './src/demo', targets: [{ name: 'default', applyToProducts: ['default'] }] }] }));
      f.write('src/demo/oh-package.json5', '{"version":"1.0.0"}');
      const file = 'src/demo/BuildProfile.ets';
      const image = "export const HAR_VERSION = '1.0.0';\nexport const BUILD_MODE_NAME = 'debug';\nexport const DEBUG = true;\nexport const TARGET_NAME = 'default';\nexport default class BuildProfile {\n static readonly HAR_VERSION = HAR_VERSION;\n static readonly BUILD_MODE_NAME = BUILD_MODE_NAME;\n static readonly DEBUG = DEBUG;\n static readonly TARGET_NAME = TARGET_NAME;\n}\n";
      f.write(file, image); f.facts(); priorResearchBaseline(f, fw);
      beginFactsInvocation(f, fw, 'coding', f.manifest.run_id, 'i1', 'process', true);
      f.write('src/demo/value.ts', 'export const value = 42;\n'); f.write(file, image + '// regenerated\n');
      appendRunEvent(f, { type: 'agent_process_bound', phase: 'work-unit-author', run_id: f.manifest.run_id, invoke_id: 'work-unit-author-i1', pid: 42, started_at_ms: 1 });
      appendRunEvent(f, { type: 'orphan_reclaimed', phase: 'work-unit-author', run_id: f.manifest.run_id, invoke_id: 'work-unit-author-i1', pid: 42, method: 'guardian_gone' });
      const current = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot: fw, feature: 'demo', phase: 'coding',
        featuresDir: 'doc/features', goalRunId: f.manifest.run_id, goalAttemptId: 'i2' });
      assert.deepStrictEqual(current.codeTargets, ['src/demo/value.ts']);
      const resolved = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot: fw, feature: 'demo', phase: 'coding', track: 'full', ...current });
      assert(resolved.inputs?.values.codebase.state === 'resolved');
      assert(JSON.stringify(resolved.inputs!.values.codebase).includes('value = 42'));
      assert(!current.factsContext?.source_paths.includes(file), 'the unbound generated file is outside the accepted target');
    } finally { removeShimFramework(fw); }
  } },
  { name: '3f8a6c21 report references accept ideographic commas and semantic recheck reaches the existing independent writer', async run(f) {
    f.facts(); priorResearchBaseline(f, frameworkRoot);
    const report = 'doc/features/demo/review/review-report.md';
    f.write(report, '# Code Review\n## 问题清单\n| 编号 | 严重程度 | 涉及文件 |\n|---|---|---|\n| CR-1 | BLOCKER | `src/demo/value.ts`、`doc/features/demo/contracts.yaml` |\n## 结论\n**审查结论**: 不通过\n');
    const checks = await review.check(f.context('review'));
    assert.equal(checks.find(check => check.id === 'issue_to_file')?.status, 'PASS');
    const { parseReviewIssueRows } = require('../../scripts/utils/repair-candidates') as typeof import('../../scripts/utils/repair-candidates');
    const reportText = fs.readFileSync(path.join(f.root, report), 'utf8');
    const parsed = parseReviewIssueRows(reportText);
    assert.deepStrictEqual(parsed[0]?.files, ['doc/features/demo/contracts.yaml', 'src/demo/value.ts'],
      'repair candidates must receive the same separate file references as the report checker');
    assert.deepStrictEqual(parsed, parseReviewIssueRows(reportText.replace('、', ', ')), 'separator spelling cannot change the finding identity');
    f.write(report, fs.readFileSync(path.join(f.root, report), 'utf8').replace('`src/demo/value.ts`', '`missing.ts`'));
    const invalid = (await review.check(f.context('review'))).find(check => check.id === 'issue_to_file');
    assert.equal(invalid?.status, 'FAIL'); assert.deepStrictEqual(invalid?.affected_files, [report]);
    const disposition = resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: [{
      phase: 'review', id: 'negative_verdict_closure', action: 'repair', affects: 'completion', severity: 'BLOCKER', detail: 'unresolved original finding',
    }] });
    const input = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id,
      executionScope: loadEffectiveExecutionScope(f.root, 'demo', f.manifest.run_id, frameworkRoot), currentDisposition: disposition };
    assert.equal(independentArtifactRepairs(input).length, 0, 'unchanged negative result alone is not another review');
    const tasks = independentArtifactRepairs({ ...input, recheckFamilies: ['review'] });
    assert.equal(tasks.length, 1); assert.equal(tasks[0].file, path.join(f.root, report));
    assert.equal(tasks[0].owner, 'review'); assert.equal(tasks[0].problems[0].id, 'negative_verdict_closure');
    const pendingAttestation = resolveCurrentDisposition({ endpoint: 'request', phases: [], additionalProblems: [{
      phase: 'review', id: 'attestation_present', action: 'verify', affects: 'completion', severity: 'BLOCKER', detail: 'formal verification pending',
    }] });
    assert.equal(independentArtifactRepairs({ ...input, currentDisposition: pendingAttestation, recheckFamilies: ['review'] }).length, 0,
      'a missing formal attestation uses its existing verifier, not a report-author invocation');
  } },
  { name: '3f8a6c21 unresolved construction input stays an execution gap rather than a compile or scope failure', async run(f) {
    f.facts(); const ctx = f.context('coding');
    ctx.resolvedInputs = structuredClone(ctx.resolvedInputs);
    ctx.resolvedInputs!.values.contracts = { state: 'invalid', attempts: [], detail: 'input binding stale' };
    const checks = await coding.check(ctx);
    for (const id of ['diff_within_scope', 'ui_diff_within_declared_files']) {
      const check = checks.find(check => check.id === id); assert.equal(check?.status, 'SKIP'); assert.equal(check?.failure_kind, 'capability_missing');
    }
    const utChecks = await (require('../../scripts/check-ut').default as typeof coding).check({ ...ctx, phase: 'ut' });
    assert.equal(utChecks.length, 1); assert.equal(utChecks[0].id, 'ut_hvigor_build'); assert.equal(utChecks[0].status, 'SKIP');
    assert(!utChecks.some(check => check.status === 'FAIL'), 'unknown inputs cannot manufacture a product failure');
  } },
  { name: 'P2 C reasonable assertion strengthening reaches the actual current verifier request while raw FAIL and missing judgment remain visible',
    baselineTest: [UT_BASELINE_TEST, UT_TEST], extraContractFiles: [UT_BASELINE_TEST, UT_TEST], run(f) {
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    recordInvocation(f, 'coding', () => {
      f.write('src/demo/value.ts', 'export const value: number = 42;\n');
      const modulePath = path.relative(path.dirname(UT_BASELINE_TEST), 'src/demo/value').replace(/\\/g, '/');
      f.write(UT_BASELINE_TEST, `import { value } from '${modulePath}';\n` + original.replace('expect(1).assertEqual(1);', 'expect(1).assertEqual(1); expect(value).assertEqual(42);'));
      f.write(UT_TEST, `import { value } from '${modulePath}';\n` + original.replace('expect(1).assertEqual(1);', 'expect(1).assertEqual(1); expect(value + 1).assertEqual(43);'));
    }, undefined, 'author');
    const ctx = f.context('coding');
    const check = checkCodingExistingTestPreserved(ctx)[0];
    assert.equal(check.status, 'FAIL', 'text comparison cannot silently bless a new assertion');
    assert.deepEqual(new Set(check.affected_files), new Set([UT_BASELINE_TEST, UT_TEST]), 'the actual checker reports both changed existing tests');
    assert.equal(check.repair_owner, undefined, 'same-unit test authorship is not UT-only permission');
    const plan = resolveVerifierPlan({ phase: 'coding', track: 'full', runtimeMode: 'goal', policy: { verifier: 'required' },
      workflowVerifierPrompt: workflowVerifierPrompt(loadWorkflowSpec(frameworkRoot, 'obligation-driven'), 'coding') });
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'coding', 'demo', f.root, [check], frameworkRoot);
    const gate = canProduceVerifierRequest({ planMode: plan.mode, phase: 'coding', scriptVerdict: report.summary.verdict,
      checks: report.checks, reportValidity: 'UNVERIFIED', hasBlockedCapability: false });
    assert(gate.allowed && gate.kind === 'repair_diagnosis', JSON.stringify(gate));
    const contextFiles = collectTestStrengthContext({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding',
      runId: f.manifest.run_id, resolvedInputs: ctx.resolvedInputs, factsContext: ctx.factsContext });
    const rule = YAML.stringify(ctx.phaseRule);
    assembleAIPrompt(path.join(frameworkRoot, 'harness'), f.root, 'coding', 'demo', contextFiles, JSON.stringify(report), rule,
      undefined, undefined, frameworkRoot, { verifierPromptRel: plan.verifier_prompt!,
        repairDiagnosis: { failedCheckIds: gate.diagnosticCheckIds, reason: gate.reason } });
    const materialInput = { projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding',
      runId: f.manifest.run_id, resolvedInputs: ctx.resolvedInputs, factsContext: ctx.factsContext, gateFingerprint: null,
      phaseRuleText: rule, templateText: loadVerifierPromptTemplate(path.join(frameworkRoot, 'harness'), 'coding', undefined, plan.verifier_prompt!), checks: report.checks, contextFiles };
    const material = buildVerifierMaterialView(materialInput);
    const eventsFile = path.join(f.root, f.manifest.report_dir, 'events.jsonl');
    const originalEvents = fs.readFileSync(eventsFile, 'utf8');
    const events = originalEvents.trim().split('\n').map(line => JSON.parse(line));
    const sourceWrite = events.find(event => event.type === 'phase_write_observed');
    assert(sourceWrite, 'the comparison needs an actual recorded write');
    try {
      const metadataOnly = [
        { ...sourceWrite, ts: new Date().toISOString(), invoke_id: 'same-facts-new-delivery' },
        { ...sourceWrite, phase: 'ut' },
      ];
      fs.appendFileSync(eventsFile, metadataOnly.map(event => JSON.stringify(event)).join('\n') + '\n');
      assert.equal(buildVerifierMaterialView(materialInput).material_sha256, material.material_sha256,
        'delivery timestamps, invocation IDs and attributed writers cannot change identical review material');
    } finally { fs.writeFileSync(eventsFile, originalEvents); }
    const currentTest = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    f.write(UT_BASELINE_TEST, currentTest.replace('value).assertEqual(42)', 'value).assertEqual(41)'));
    assert.throws(() => buildVerifierMaterialView(materialInput), /input binding stale/);
    const rebound = f.context('coding');
    const newContextFiles = collectTestStrengthContext({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding',
      runId: f.manifest.run_id, resolvedInputs: rebound.resolvedInputs });
    assert.notEqual(buildVerifierMaterialView({ ...materialInput, resolvedInputs: rebound.resolvedInputs, contextFiles: newContextFiles }).material_sha256,
      material.material_sha256, 'a real changed assertion with newly resolved inputs changes the verifier material');
    f.write(UT_BASELINE_TEST, currentTest);
    const summary = writeRunSummaryBase(f.root, report, frameworkRoot, { verifierPlan: plan, verifierMaterial: material,
      resolvedInputs: ctx.resolvedInputs, factsContext: ctx.factsContext });
    assert(summary.verifier_request && summary.verifier_subject_id, 'real FAIL writer must issue the current request, not strand verification forever');
    assert.equal(summary.verdict, 'FAIL');
    assert.equal(testStrengthVerification({ check, verifierReportText: null, verifierSubjectCurrent: true }), null, 'missing judgment cannot close text differences');
    const reportsDir = featurePhaseReportsDir(f.root, 'demo', 'coding', frameworkRoot);
    const oneTest = `${UT_BASELINE_TEST}：读取实际value与验收AC-1，保留旧断言并新增value=42真实业务断言；这是合理加强。`;
    const judgment = (evidence: string) => '```issue-verification\n' + YAML.stringify([{ issue: check.id, verdict: 'refuted', evidence }]) + '```';
    const bodyFor = (citation: string) => judgment(`${oneTest.replace(UT_BASELINE_TEST, citation)} ${path.basename(UT_TEST)} 继续沿生产读值，新增 value+1=43 的真实断言。`);
    const body = bodyFor(UT_BASELINE_TEST);
    const verifier = require('../../scripts/utils/verifier-evidence') as typeof import('../../scripts/utils/verifier-evidence');
    const qualification = { projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding',
      currentSubject: summary.verifier_subject_id, testStrengthCheck: check };
    publishFixtureVerifierEvidence({ projectRoot: f.root, reportsDir, feature: 'demo', phase: 'coding', subjectId: summary.verifier_subject_id,
      reportText: '普通实现核验通过。', skipSummaryPatch: true });
    const thin = loadVerifierEvidence(f.root, 'demo', 'coding', { frameworkRoot, resolvedInputs: ctx.resolvedInputs });
    assert(thin.ok && verifier.verifierReportItemGaps(qualification, thin.evidence).some(gap => gap.includes(check.id) && gap.includes('issue-verification')),
      'a transport-valid PASS without the independently signed comparison decision must remain eligible for focused stage verification');
    const repair = require('../../scripts/utils/repair-candidates') as typeof import('../../scripts/utils/repair-candidates');
    const incomplete = repair.readTestStrengthVerification({ check, verifierReportText: judgment(oneTest), verifierSubjectCurrent: true });
    assert(typeof incomplete === 'string' && incomplete.includes(UT_TEST), 'the actual two-file gate retains the untested sibling after a one-file refutation');
    const published = publishFixtureVerifierEvidence({ projectRoot: f.root, reportsDir, feature: 'demo', phase: 'coding',
      subjectId: summary.verifier_subject_id, reportText: body, skipSummaryPatch: true });
    const signedReply = fs.readFileSync(published.mdPath, 'utf8');
    const reviewGaps = (citation: string) => {
      fs.writeFileSync(published.mdPath, signedReply.replace(body, () => bodyFor(citation)));
      const verified = loadVerifierEvidence(f.root, 'demo', 'coding', { frameworkRoot, resolvedInputs: ctx.resolvedInputs });
      if (!verified.ok) throw new Error(JSON.stringify(verified));
      return verifier.verifierReportItemGaps(qualification, verified.evidence).filter(gap => gap.includes(check.id));
    };
    for (const citation of [UT_BASELINE_TEST, `依据./${UT_BASELINE_TEST}:L12补测`, `|${UT_BASELINE_TEST}|`, `**${UT_BASELINE_TEST}**`, `〔${UT_BASELINE_TEST}〕`,
      `\`${UT_BASELINE_TEST}:12\``, `[前像](./${UT_BASELINE_TEST}#L12)`, `${UT_BASELINE_TEST}.`, `${UT_BASELINE_TEST}。`]) {
      assert.equal(reviewGaps(citation).length, 0, `ordinary notation identifies the strengthened test: ${citation}`);
    }
    for (const citation of [`elsewhere/${UT_BASELINE_TEST}`, `${UT_BASELINE_TEST}.bak`, `${UT_BASELINE_TEST}-old`, `../${UT_BASELINE_TEST}`]) {
      assert(reviewGaps(citation).some(gap => gap.includes(UT_BASELINE_TEST)), `incorrect notation omits the affected test: ${citation}`);
    }
    fs.writeFileSync(published.mdPath, signedReply);
    assert.equal(report.checks[0].status, 'FAIL', 'independent result does not rewrite the raw comparison');
    const { testStrengthFactSha256 } = require('../../scripts/utils/verifier-material') as typeof import('../../scripts/utils/verifier-material');
    const reviewFile = 'doc/features/demo/review/review-report.md';
    const reviewInput = { projectRoot: f.root, feature: 'demo', runId: f.manifest.run_id, check };
    f.write(reviewFile, body);
    recordIndependentReview(f, 'review-unsigned-test-comparison', undefined, [UT_BASELINE_TEST, UT_TEST]);
    assert.equal(repair.independentReviewTestStrength(reviewInput), null, 'same files and issue ID alone are insufficient without the issued comparison');
    f.write(reviewFile, body);
    recordIndependentReview(f, 'review-signed-test-comparison', { material: { purpose: 'review', segments: [],
      testStrengthComparisonSha256: testStrengthFactSha256(reviewInput, check)! } }, [UT_BASELINE_TEST, UT_TEST]);
    assert.equal(repair.independentReviewTestStrength(reviewInput)?.verdict, 'refuted');
    assert.equal(repair.independentReviewTestStrength({ ...reviewInput, check: { ...check, details: `${check.details}\n同一测试中新出现了跳过` } }), null,
      'the old verdict does not answer a different comparison on the same test file');
    f.write(UT_BASELINE_TEST, `${currentTest}\n// changed current test bytes\n`);
    assert.equal(repair.independentReviewTestStrength(reviewInput), null, 'signed comparison never bypasses current test byte checks');
  } },
  { name: 'a18cb35b an open UT result cannot replace old assertions in a later independent review', baselineTest: true, extraContractFiles: [UT_BASELINE_TEST], run(f) {
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    const weakened = original.replace('expect(1).assertEqual(1);', '');
    const strengthened = original.replace('expect(1).assertEqual(1);', 'expect(1).assertEqual(1); expect(42).assertEqual(42);');
    const readOriginal = () => codingTestPreservation({ projectRoot: f.root, feature: 'demo', file: UT_BASELINE_TEST, runId: f.manifest.run_id });
    const check = () => checkCodingExistingTestPreserved(f.context('coding'))[0];
    f.write(UT_BASELINE_TEST, strengthened);
    const openCheck: CheckResult = { id: 'ut_hvigor_test', category: 'structure', severity: 'BLOCKER', status: 'FAIL',
      description: 'Native UT returned a failure', details: 'The changed test file was read by a failing run.' };
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'ut', 'demo', f.root, [openCheck], frameworkRoot);
    const summary = writeRunSummaryBase(f.root, report, frameworkRoot);
    assert.equal(summary.verdict, 'FAIL');
    assert.equal(summary.closure_status, 'open');
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', extraInputs: [UT_BASELINE_TEST] }));
    assert.equal(readOriginal().beforeText, original);
    assert.equal(check().status, 'FAIL', 'the added assertion still needs independent strength verification');
    f.write(UT_BASELINE_TEST, weakened);
    assert.equal(readOriginal().beforeText, original);
    assert.equal(check().status, 'FAIL', 'the later real removal still needs independent strength verification');
    f.write(UT_BASELINE_TEST, original);
    assert(readOriginal().preserved, 'an open run never made the added assertion an accepted historical baseline');
  } },
  { name: 'P2 C actual previous UT evidence requires its own original assertion text', baselineTest: true, run(f) {
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    recordInvocation(f, 'coding', () => f.write(UT_BASELINE_TEST, original.replace('expect(1).assertEqual(1);', '')), undefined, 'author');
    const first = codingTestPreservation({ projectRoot: f.root, feature: 'demo', file: UT_BASELINE_TEST, runId: f.manifest.run_id });
    assert.equal(first.beforeText, original); assert(!first.preserved);
    const utVersion = 'const realUtVersion = true;\n' + original;
    recordInvocation(f, 'ut', () => f.write(UT_BASELINE_TEST, utVersion));
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', extraInputs: [UT_BASELINE_TEST] }));
    recordInvocation(f, 'testing', () => f.write(UT_BASELINE_TEST, utVersion.replace('expect(1).assertEqual(1);', '')), undefined, 'author');
    const later = codingTestPreservation({ projectRoot: f.root, feature: 'demo', file: UT_BASELINE_TEST, runId: f.manifest.run_id });
    assert(!later.preserved && later.beforeText === undefined, 'an older Git original cannot stand in for the actual later UT preimage');
  } },
  { name: 'P1 M5 identical test bytes keep their original proof despite intervening edit history', baselineTest: true, run(f) {
    const body = 'const utVersion = true;\n' + fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    recordInvocation(f, 'ut', () => f.write(UT_BASELINE_TEST, body));
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', extraInputs: [UT_BASELINE_TEST] }));
    recordInvocation(f, 'coding', () => f.write(UT_BASELINE_TEST, 'const codingVersion = true;\n' + body), undefined, 'author');
    recordInvocation(f, 'coding', () => f.write(UT_BASELINE_TEST, body), undefined, 'author');
    const result = checkCodingExistingTestPreserved(f.context('coding'))[0];
    assert.equal(result.status, 'PASS', JSON.stringify(result));
    assert(result.details.includes('用例定义与断言原样保留'), result.details);
  } },
  ...(['coding', 'testing'] as const).map(phase => ({ name: `P1 M5 ${phase} owned test source still reaches the real assertion preservation gate`, baselineTest: true, extraContractFiles: [UT_BASELINE_TEST], run(f: ReturnType<typeof fixture>) {
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    recordInvocation(f, phase, () => f.write(UT_BASELINE_TEST, original.replace('expect(1).assertEqual(1);', '')), undefined, 'author');
    const event = fs.readFileSync(path.join(f.root, f.manifest.report_dir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line)).at(-1);
    assert(event.owned.some((row: { path: string }) => row.path === UT_BASELINE_TEST) && event.observations.length === 0,
      'the production work-unit classifier must place this legal source write in owned');
    const result = checkCodingExistingTestPreserved(f.context('coding'))[0];
    assert.equal(result.status, 'FAIL', JSON.stringify(result));
    assert.equal(result.severity, 'BLOCKER'); assert.equal(result.repair_owner, undefined);
    assert(result.affected_files?.includes(UT_BASELINE_TEST), 'deleting an existing assertion cannot disappear at the consumer');
  } })),
  { name: 'M1 repeated coding compatibility repairs preserve the first real test original through the formal gate', baselineTest: true, extraContractFiles: [UT_BASELINE_TEST], run(f) {
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    recordInvocation(f, 'coding', () => f.write(UT_BASELINE_TEST, 'const fixture = { value: 1 };\n' + original));
    recordInvocation(f, 'coding', () => f.write(UT_BASELINE_TEST, 'const fixture = { value: 1, required: [] };\n' + original));
    const result = checkCodingExistingTestPreserved(f.context('coding'));
    assert.equal(result[0].status, 'PASS', JSON.stringify(result));
    assert(result[0].details.includes(UT_BASELINE_TEST), '必须真实检查多次写过的测试，不能因跳过目标而通过');
  } },
  { name: 'M1 a later coding assertion change remains rejected by the formal preservation gate', baselineTest: true, extraContractFiles: [UT_BASELINE_TEST], run(f) {
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    recordInvocation(f, 'coding', () => f.write(UT_BASELINE_TEST, 'const fixture = { value: 1 };\n' + original));
    recordInvocation(f, 'coding', () => f.write(UT_BASELINE_TEST, 'const fixture = { value: 1, required: [] };\n' + original.replace('assertEqual(1)', 'assertEqual(2)')));
    const result = checkCodingExistingTestPreserved(f.context('coding'));
    assert.equal(result[0].status, 'FAIL', JSON.stringify(result)); assert.equal(result[0].repair_owner, undefined);
  } },
  { name: 'M1 coding after a real UT version cannot substitute an older Git original at the formal gate', baselineTest: true, run(f) {
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    const newAssertion = original.replace('assertEqual(1);', 'assertEqual(1); expect(42).assertEqual(42);');
    recordInvocation(f, 'ut', () => f.write(UT_BASELINE_TEST, newAssertion));
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', extraInputs: [UT_BASELINE_TEST] }));
    f.write(UT_BASELINE_TEST, original);
    assert.equal(f.git('diff', '--name-only', 'HEAD', '--', UT_BASELINE_TEST), '', 'Git base cannot expose this regression');
    const result = checkCodingExistingTestPreserved(f.context('coding'));
    assert.equal(result[0].status, 'FAIL', JSON.stringify(result)); assert.equal(result[0].repair_owner, undefined);
    assert(result[0].details.includes('缺少与原 UT 报告绑定匹配的测试文本'), result[0].details);
  } },
  { name: '8a6d3f21 modern original Scope rejects an actual referenced out-of-scope UI file', extraContractFiles: ['src/other/pages/Forbidden.ets'], requirement: '# Scope\n```yaml\nin_scope_modules: [demo]\nout_of_scope_modules: [other]\nrationale: explicit user boundary\n```', async run(f) {
    f.facts();
    f.write('src/other/pages/Parallel.ets', '@Component struct Parallel { build() {} }');
    assert.equal((await scopeCheck(f)).status, 'PASS', 'an independent file in the same excluded module does not block this request');
    f.write('src/other/pages/Forbidden.ets', '@Component struct Forbidden { build() {} }');
    const checks = await coding.check(f.context('coding'));
    assert.deepStrictEqual(checks.find(check => check.id === 'diff_within_scope')?.affected_files, ['src/other/pages/Forbidden.ets']);
    assert.deepStrictEqual(checks.find(check => check.id === 'ui_diff_within_declared_files')?.affected_files, ['src/other/pages/Forbidden.ets']);
    assert(!buildSummaryRepairCandidates({ phase: 'coding', checks, reportValidity: 'PASS', reviewReportText: null, verifierReportText: null }).some(candidate => candidate.category === 'plan'), 'real user boundary cannot be expanded by plan');
  } },
  { name: '8a6d3f21 modern gate rejects a confirmed framework write and accepts unrelated timing observations', async run(f) {
    f.facts(); f.write('framework/README.md', 'published bytes');
    const ctx = f.context('coding');
    const direct = () => checkDiffWithinScope(ctx)[0];
    assert.equal(direct().status, 'PASS', 'pre-existing integration is not a coding write');
    recordInvocation(f, 'coding', () => f.write('framework/README.md', 'coding changed framework'));
    assert.equal(direct().status, 'PASS', 'timing difference alone is not a confirmed operation');
    appendRunEvent(f, { type: 'phase_write_violation', phase: 'coding', invoke_id: 'coding-confirmed', violations: [{
      path: 'framework/README.md', violation: 'outside_authority', authority_confirmed: true, pre_sha256: createHash('sha256').update('published bytes').digest('hex'),
    }] });
    const check = (await coding.check(ctx)).find(item => item.id === 'diff_within_scope');
    assert(check);
    assert.equal(check.status, 'FAIL', check.details);
    assert(check.affected_files?.includes('framework/README.md'));
    f.write('framework/README.md', 'published bytes'); assert.equal(direct().status, 'PASS');
  } },
  { name: 'b1b2 current facts and actual declared targets work without a phase delta or edit history', newFile: true, run(f) {
    f.facts();
    f.write('src/demo/new.ts', 'export const added = 42;');
    const verify = () => {
      const current = f.context('coding');
      assert(current.factsContext?.source_paths.includes('src/demo/new.ts'));
      return current;
    };
    const ctx = verify();
    const checks = () => checkFactsArtifact(f.root, 'demo', 'coding', { frameworkRoot, resolvedInputs: ctx.resolvedInputs, factsContext: ctx.factsContext });
    assert(!checks().some(check => check.status === 'FAIL'), JSON.stringify(checks()));
    fs.unlinkSync(path.join(f.root, 'src/demo/new.ts'));
    assert(checks().some(check => check.status === 'FAIL' && check.id === 'context_exploration_facts_scope_coverage'
      && check.details.includes('src/demo/new.ts')), 'an actual selected source becoming unavailable remains a finding');
  } },
  { name: 't5 legacy window label does not discard facts or re-sign evidence on changed actual source', run(f) {
    f.facts(); priorResearchBaseline(f, frameworkRoot);
    beginFactsInvocation(f, frameworkRoot, 'coding', f.manifest.run_id, 'i1');
    const current = () => resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding',
      featuresDir: 'doc/features', goalRunId: f.manifest.run_id, goalAttemptId: 'i1' });
    const before = current();
    const disk = path.join(f.root, 'src/demo/value.ts');
    const baseline = before.factsContext?.baseline;
    assert(baseline);
    appendRunEvent(f, { type: 'phase_write_violation', phase: 'coding', invoke_id: 'coding-i1',
      violations: [{ path: 'unrelated.txt', violation: 'outside_authority' }] });
    assert.equal(current().factsContext?.baseline?.fingerprint, baseline.fingerprint);
    f.write('src/demo/value.ts', 'export const value: number = 42;');
    const after = current();
    assert.equal(after.factsContext?.baseline?.dependencies.find(dep => dep.path === disk)?.sha256, createHash('sha256').update(fs.readFileSync(disk)).digest('hex'));
    const freshness = recomputePhaseEvidenceStaleness(f.root, 'demo', ['coding'], { frameworkRoot, runId: f.manifest.run_id })[0];
    assert.equal(freshness.verdict, 'stale');
    assert(freshness.changed_paths.includes('src/demo/value.ts'), JSON.stringify(freshness));
  } },
  { name: 'a18 formal facts read current bound source only through the actual gate and original invocation', async run(f) {
    const design = 'doc/features/demo/spec/spec.md';
    const approvedDesign = '# Approved local design\nui_change: none\n';
    f.write(design, approvedDesign);
    f.facts();
    const factsFile = path.join(f.root, 'doc/features/demo/context/facts.md');
    const originalFacts = fs.readFileSync(factsFile);
    priorResearchBaseline(f, frameworkRoot);
    const runId = f.manifest.run_id;
    const admitted = beginFactsInvocation(f, frameworkRoot, 'coding', runId, 'i1');
    assert(admitted.factsContext?.baseline);
    const input = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', track: 'full', ...admitted }).inputs;
    assert.equal(input?.values.spec?.state, 'resolved');
    const freeze = () => resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo',
      phase: 'coding', resolvedInputs: input, factsContext: admitted.factsContext });
    f.write(design, approvedDesign.replace('none', 'reuse_only'));
    assert.throws(freeze, /input binding stale:.*spec\.md/, 'a changed design input needs a new check');
    f.write(design, approvedDesign);
    assert(freeze().inputs.some(entry => entry.path === design));
    appendRunEvent(f, { type: 'agent_invoke_end', phase: 'coding', invoke_id: 'coding-i1', status: 'passed', exit_code: 0 });
    const runDir = path.join(f.root, f.manifest.report_dir);
    const issued = executionRequestForInvoke(runDir, 'coding-i1');
    assert(issued);
    const original = path.resolve(runDir, issued.reference.path);
    const lookup = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId, phase: 'coding', attemptId: 'i1' };
    const source = 'src/demo/value.ts';
    const interrupted = beginFactsInvocation(f, frameworkRoot, 'coding', runId, 'i3');
    assert(interrupted.factsContext?.baseline, 'the interrupted invocation had admitted research');
    f.write(source, 'export const value = 42;\n');
    const unbound = 'src/demo/unbound.ts';
    f.write(unbound, 'export const unrelated = true;\n');
    appendRunEvent(f, { type: 'agent_invoke_end', phase: 'coding', invoke_id: 'coding-i3', exit_code: 130, interrupted: true });

    const configFile = path.join(f.root, 'framework.config.json');
    const originalConfig = fs.readFileSync(configFile);
    f.write('framework.config.json', JSON.stringify({ ...JSON.parse(originalConfig.toString()), project_name: 'parallel timing change' }));
    // Replay the historical timing-only label against real changed bytes.
    appendRunEvent(f, { type: 'phase_write_violation', phase: 'coding', invoke_id: 'coding-i1',
      violations: [{ path: 'framework.config.json', window: 'before_binding', violation: 'signed_input_drift',
        pre_sha256: createHash('sha256').update(originalConfig).digest('hex'),
        post_sha256: createHash('sha256').update(fs.readFileSync(configFile)).digest('hex') }] });
    const oldFlag = process.env.MAISON_GOAL_GATE_HARNESS;
    process.env.MAISON_GOAL_GATE_HARNESS = '1';
    try { assert.equal(loadFormalFactsObservation(lookup), undefined, 'an environment flag cannot substitute for the actual gate'); }
    finally {
      if (oldFlag === undefined) delete process.env.MAISON_GOAL_GATE_HARNESS;
      else process.env.MAISON_GOAL_GATE_HARNESS = oldFlag;
    }

    const tool = fs.mkdtempSync(path.join(os.tmpdir(), 'formal-facts-reader-'));
    try {
      const harness = path.join(tool, 'harness');
      fs.mkdirSync(harness);
      fs.copyFileSync(path.join(frameworkRoot, 'harness/tsconfig.json'), path.join(harness, 'tsconfig.json'));
      const resultFile = path.join(tool, 'observation.json');
      const reader = path.join(frameworkRoot, 'harness/scripts/utils/capability-resolution-entry-input.ts');
      const child = [
        'const fs = require("fs");',
        'const { loadFormalFactsObservation } = require(' + JSON.stringify(reader) + ');',
        'const lookup = { ...' + JSON.stringify(lookup) + ', attemptId: process.env.MAISON_GOAL_ATTEMPT };',
        'const original = ' + JSON.stringify(original) + ';',
        'const actual = loadFormalFactsObservation(lookup);',
        'let missing;',
        'if (actual && lookup.attemptId === "i1") {',
        '  fs.renameSync(original, original + ".missing");',
        '  try { missing = loadFormalFactsObservation(lookup); } finally { fs.renameSync(original + ".missing", original); }',
        '}',
        'fs.writeFileSync(' + JSON.stringify(resultFile) + ', JSON.stringify(actual ? { sources: [...actual.sources], rejectedMissingOriginal: missing === undefined } : null));',
      ];
      fs.writeFileSync(path.join(harness, 'harness-runner.ts'), child.join('\n'));
      const file = path.join(frameworkRoot, 'harness/scripts/goal-phase-runtime.ts');
      const runtime = new Module(file, module);
      runtime.filename = file;
      (runtime as unknown as { paths: string[] }).paths = (Module as unknown as { _nodeModulePaths(dir: string): string[] })._nodeModulePaths(path.dirname(file));
      (runtime as unknown as { _compile(code: string, file: string): void })._compile(ts.transpileModule(
        fs.readFileSync(file, 'utf8') + '\nexports.__factsGateProbe = runHarnessPhase;\n',
        { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText, file);
      const gate = async (attemptId: string) => {
        const result = await runtime.exports.__factsGateProbe(f.root, tool, 'coding', 'demo', false, f.manifest, { runId, attemptId }, 15_000);
        assert.equal(result.exitCode, 0, result.outputTail);
        return JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      };
      const observation = await gate('i1');
      assert(observation, 'a historical timing-only label does not discard otherwise valid current facts');
      const sources = new Map<string, { sha256: string }>(observation.sources);
      assert.equal(sources.get(source)?.sha256, createHash('sha256').update(fs.readFileSync(path.join(f.root, source))).digest('hex'));
      assert(!sources.has(unbound), 'an interrupted writer cannot add unbound source to the completed observation');
      assert.equal(observation.rejectedMissingOriginal, true, 'the actual gate cannot recreate a missing signed invocation');
      fs.writeFileSync(configFile, originalConfig);
      assert.equal(await gate('i3'), null, 'an interrupted author cannot anchor formal evidence');
      assert.deepEqual(fs.readFileSync(factsFile), originalFacts, 'formal observations preserve the original facts bytes');
    } finally { fs.rmSync(tool, { recursive: true, force: true }); }
  } },
  { name: 'a18 live self-check refuses a missing signed author and requirement edits retain the original evidence', async run(f) {
    const requirementFile = 'doc/requirement.md';
    const requirement = 'The requested numeric value is 42.\n';
    f.write(requirementFile, requirement);
    const manifest = buildGoalManifestFromInput({ ...f.manifest, run_id: 'live-signed-facts', report_dir: undefined,
      requirement_source_files: [requirementFile] }, { projectRoot: f.root });
    const runId = manifest.run_id;
    createGoalRun({ projectRoot: f.root, frameworkRoot, manifest, chain: manifest.phase_chain!, forceFresh: true });
    f.facts();
    const factsPath = path.join(f.root, 'doc/features/demo/context/facts.md');
    fs.writeFileSync(factsPath, fs.readFileSync(factsPath, 'utf8').replace(f.manifest.run_id, runId));
    const originalFacts = fs.readFileSync(factsPath);
    const input = f.context('coding', runId);
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo',
      phase: 'coding', factsContext: input.factsContext, resolvedInputs: input.resolvedInputs, extraInputs: [requirementFile],
      requirementSha: computeRunRequirementSha(f.root, 'demo', runId) }));
    const admitted = beginFactsInvocation(f, frameworkRoot, 'coding', runId, 'i1', 'session');
    const runDir = path.join(f.root, manifest.report_dir);
    const issued = executionRequestForInvoke(runDir, 'coding-i1');
    assert(issued);
    const original = path.resolve(runDir, issued.reference.path);
    const lookup = { projectRoot: f.root, frameworkRoot, feature: 'demo', runId, phase: 'review', attemptId: 'i1' };
    const childEnv = issued.request.context.childEnv;
    const saved = Object.fromEntries(Object.keys(childEnv).map(key => [key, process.env[key]]));
    try {
      Object.assign(process.env, childEnv);
      const executor = new AttendedGoalPhaseExecutor(async () => {
        const live = loadFactsInvocationContext(lookup);
        assert(live?.baseline);
        assert.deepEqual(live.baseline, admitted.factsContext?.baseline);
        return { status: 'passed' };
      });
      const result = await executor.execute(issued.request.context);
      assert.equal(result.status, 'passed');
      fs.renameSync(original, original + '.missing');
      try { assert.throws(() => loadFactsInvocationContext(lookup), /ENOENT/); }
      finally { fs.renameSync(original + '.missing', original); }
      assert.deepEqual(loadFactsInvocationContext(lookup)?.baseline, admitted.factsContext?.baseline);
      const evidence = path.join(featurePhaseReportsDir(f.root, 'demo', 'coding', frameworkRoot), 'phase-evidence-manifest.json');
      const originalEvidence = fs.readFileSync(evidence);
      f.write(requirementFile, 'The requested value is now 43.\n');
      const [stale] = recomputePhaseEvidenceStaleness(f.root, 'demo', ['coding'], { frameworkRoot, runId });
      assert.equal(stale.verdict, 'stale');
      assert(stale.changed_paths.some(file => file.includes('requirement')), JSON.stringify(stale));
      assert.deepEqual(fs.readFileSync(evidence), originalEvidence);
      f.write(requirementFile, requirement);
      releaseRunOwner(runDir, issued.request.context.owner);
      const nextOwner = casAcquireRunOwner(runDir, runId, issued.request.context.owner.epoch,
        { kind: 'session', owner_id: 'next-facts-observer', lease_ms: 60_000 });
      assert(nextOwner.ok, 'a different owner acquired the actual fence');
      assert.throws(() => loadFactsInvocationContext(lookup), /stale owner/, 'an unreturned author cannot borrow the new fence');
      appendRunEvent(f, { type: 'agent_invoke_end', phase: issued.request.context.phase, invoke_id: issued.request.invoke_id,
        status: result.status, exit_code: result.exitCode, completion_observed: result.completion_observed }, path.join(runDir, 'events.jsonl'));
      assert.equal(loadFactsInvocationContext(lookup), undefined, 'the returned author no longer has live admission');
      assert.deepEqual(fs.readFileSync(factsPath), originalFacts, 'live self-check and return preserve the original facts bytes');
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  } },
  { name: 't5 a separate run with the same requirement does not borrow facts identity', run(f) {
    f.facts(); priorResearchBaseline(f, frameworkRoot);
    const factsPath = path.join(f.root, 'doc/features/demo/context/facts.md');
    const original = fs.readFileSync(factsPath, 'utf8');
    const independent = buildGoalManifestFromInput({ ...f.manifest, run_id: 't5-independent', report_dir: undefined }, { projectRoot: f.root });
    createGoalRun({ frameworkRoot, projectRoot: f.root, manifest: independent, chain: independent.phase_chain!, forceFresh: true });
    const input = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding',
      featuresDir: 'doc/features', goalRunId: independent.run_id });
    assert(!input.factsContext?.baseline && input.factsRebuildReason, JSON.stringify(input));
    assert.equal(fs.readFileSync(factsPath, 'utf8'), original);
  } },
  { name: 'P3-T9 readable extra research is usable without changing bound phase evidence', run(f) {
    const source = 'src/demo/value.ts', extra = 'src/demo/research-note.ts';
    f.facts(); f.write(extra, 'export const note = 1;');
    const file = path.join(f.root, 'doc/features/demo/context/facts.md');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('source_code_paths:\n  - ' + source,
      'source_code_paths:\n  - ' + source + '\n  - ' + extra));
    priorResearchBaseline(f, frameworkRoot);
    const manifest = loadPhaseEvidenceManifest(f.root, 'demo', 'coding')!.manifest;
    assert(manifest.inputs.some(entry => entry.path === source));
    assert(!manifest.inputs.some(entry => entry.path === extra));
    const current = f.context('review');
    assert(current.factsContext?.source_paths.includes(extra));
    const checks = checkFactsArtifact(f.root, 'demo', 'review', { frameworkRoot, factsContext: current.factsContext, resolvedInputs: current.resolvedInputs });
    assert(!checks.some(check => check.status === 'FAIL'), JSON.stringify(checks));
    f.write(extra, 'export const note = 2;');
    assert.equal(recomputePhaseEvidenceStaleness(f.root, 'demo', ['coding'], { frameworkRoot })[0].verdict, 'fresh');
    f.write(source, 'export const value: number = 42;');
    const changed = recomputePhaseEvidenceStaleness(f.root, 'demo', ['coding'], { frameworkRoot })[0];
    assert.equal(changed.verdict, 'stale');
    assert(changed.changed_paths.includes(source), JSON.stringify(changed));
  } },
  { name: 'combined review shares new authorized implementation targets across inputs facts and report coverage', newFile: true, async run(f) {
    f.write('src/demo/new.ts', 'export const created = 42;');
    f.git('add', 'src/demo/new.ts'); f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'new implementation');
    const ctx = f.context('review');
    const code = ctx.resolvedInputs!.values.code; assert(code.state === 'resolved');
    assert.deepStrictEqual((code.value as Array<{path: string}>).map(file => file.path), [...ctx.factsContext!.source_paths].sort());
    assert(ctx.factsContext!.source_paths.includes('src/demo/new.ts'));
    const report = '# Review\n## 审查范围\n文件 src/demo/value.ts\n## 审查方法\n对照契约\n## 问题清单\n无问题\n## 问题统计\nBLOCKER: 0\nMAJOR: 0\nMINOR: 0\n## 修复建议\n无\n## 结论\n**审查结论**: 通过\n';
    f.write('doc/features/demo/review/review-report.md', report);
    assert.equal((await review.check(ctx)).find(check => check.id === 'review_scope_to_design')?.status, 'FAIL');
    f.write('doc/features/demo/review/review-report.md', report.replace('文件 src/demo/value.ts', '文件 src/demo/value.ts、src/demo/new.ts'));
    assert.equal((await review.check(ctx)).find(check => check.id === 'review_scope_to_design')?.status, 'PASS');
  } },
  { name: 'birth to coding uses real bound design without plan and preserves compilation and write scope', async run(f) {
    let ctx = f.context('coding');
    assert(checkFactsArtifact(f.root, 'demo', 'coding', { factsContext: ctx.factsContext, resolvedInputs: ctx.resolvedInputs, frameworkRoot }).some(check => check.status === 'FAIL'));
    f.facts(); f.write('src/demo/value.ts', 'export const value: number = 42;\n'); ctx = f.context('coding');
    const checks = await coding.check(ctx);
    assert(!checks.some(check => check.severity === 'BLOCKER' && check.status === 'FAIL'), JSON.stringify(checks.filter(check => check.status === 'FAIL')));
    for (const id of ['diff_within_scope', 'coding_compile', 'file_completeness', 'layer_compliance', 'inter_module_dependency', 'plan_to_code', 'ui_diff_within_declared_files']) assert.equal(checks.find(check => check.id === id)?.status, 'PASS', JSON.stringify(checks.filter(check => check.id === id)));
    assert(!resolveFeatureArtifact(f.root, 'demo', 'plan.md').exists);
    const boundary = resolvePhaseWriteBoundary({ projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id, phaseOrder: ['coding'], track: 'full', profileDir: f.profileDir, productLayerDirs: ['src'] });
    assert(!boundary.unresolvedSourcePhases.includes('coding'));
    f.write('src/demo/resources/base/media/unapproved.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    assert.equal(runUiDiffWithinDeclaredFiles({ projectRoot: f.root, frameworkRoot, feature: 'demo',
      runId: f.manifest.run_id, resolvedInputs: f.context('coding').resolvedInputs }).status, 'PASS');
    f.write('src/demo/unapproved.ts', 'export const extra = 1;');
    f.git('add', 'src');
    f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'changed source');
    assert.equal(checkDiffWithinScope(f.context('coding'))[0].status, 'PASS');
    f.write('src/demo/value.ts', 'export const value: number = "wrong";');
    assert.equal((await coding.check(f.context('coding'))).find(check => check.id === 'coding_compile')?.status, 'FAIL');
  } },
  { name: '8a runless coding checks changed existing assertions and existing UT proof', baselineTest: true,
    extraContractFiles: [UT_BASELINE_TEST], run(f) {
      const prior = process.env.MAISON_GOAL_RUN_ID;
      try {
        delete process.env.MAISON_GOAL_RUN_ID;
        prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature', requestedResults: ['delivery'],
          requestedPhases: ['coding', 'ut'], requirement: 'make value 42', overwrite: true });
        const frozen = ensureFeatureExecutionScopeFrozen({ projectRoot: f.root, frameworkRoot, feature: 'demo' });
        assert(!frozen.checks.some(check => check.status === 'FAIL'));
        const check = () => checkCodingExistingTestPreserved(f.context('coding', ''))[0];
        const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
        f.write(UT_BASELINE_TEST, original.replace('expect(1).assertEqual(1);', ''));
        const changed = check();
        assert.equal(changed.status, 'FAIL', changed.details);
        f.write(UT_BASELINE_TEST, original);
        f.write(UT_TEST, 'export default function otherTest() {}');
        assert.equal(check().status, 'PASS', 'new files without a prior assertion do not enter preservation');
        writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', extraOutputs: [UT_TEST] }));
        f.write(UT_TEST, 'export default function changedAfterUt() {}');
        assert.equal(check().status, 'FAIL', 'an applicable previous UT source now has different bytes');
      } finally { if (prior === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = prior; }
    },
  },
  { name: 'f3b8d261 actual prior UT source removal and rename require verification of old assertions', baselineTest: true, run(f) {
    const check = () => checkCodingExistingTestPreserved(f.context('coding'))[0];
    const original = fs.readFileSync(path.join(f.root, UT_BASELINE_TEST), 'utf8');
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', extraInputs: [UT_BASELINE_TEST] }));
    f.write('src/demo/src/ohosTest/ets/test/Parallel.test.ets', 'export const parallel = true;');
    assert.equal(check().status, 'PASS', 'an unrelated new test is not part of this comparison');
    fs.unlinkSync(path.join(f.root, UT_BASELINE_TEST));
    const removed = check();
    assert.equal(removed.status, 'FAIL');
    assert.deepStrictEqual(removed.affected_files, [UT_BASELINE_TEST]);
    f.write(UT_TEST, original);
    const renamed = check();
    assert.equal(renamed.status, 'FAIL');
    assert.deepStrictEqual(renamed.affected_files, [UT_BASELINE_TEST]);
  } },
  { name: 'bound contracts cannot expand after birth and independent scope ignores unrelated old design verdicts', run(f) {
    f.write('doc/features/demo/plan/reports/summary.json', JSON.stringify({ verdict: 'FAIL', blockers: [{ id: 'old-plan' }] }));
    assert(checkUpstreamVerdictGate({ projectRoot: f.root, feature: 'demo', phase: 'coding', runId: f.manifest.run_id,
      resolvedInputs: f.context('coding').resolvedInputs }).every(check => check.status === 'PASS'), '当前真实输入可用，不借无关旧plan裁决决定施工资格');
    assert.deepStrictEqual(readRunBoundContracts(f.root, frameworkRoot, 'demo', f.manifest.run_id).files, ['src/demo/value.ts']);
    f.write('doc/features/demo/contracts.yaml', YAML.stringify({ ...f.contracts, files: [...f.contracts.files, 'src/demo/new.ts'] }));
    assert.throws(() => readRunBoundContracts(f.root, frameworkRoot, 'demo', f.manifest.run_id), /stale/);
    assert.throws(() => f.context('coding'));
  } },
  { name: 'D0.1 review-only and ut-only requests keep their code targets while revision triggers stay out', run(f) {
    // §5.1.1a R-target collection, with its regression guard (§4.4): the historical file that
    // TRIGGERED a revision must not re-enter the phase's current targets, while the real review /
    // UT code targets must still resolve — if the filter over-reaches, `code` (input_role base,
    // on_missing fail for both skills) goes absent and the capability assurance turns `blocked`.
    f.write('src/demo/trigger.ts', 'export const triggered = 1;\n');
    const bound = (id: string, targets: string[]) => {
      const resolved = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', track: 'full', testTargets: targets,
        inputContext: { schema_version: '1.1', subject: { feature: 'demo' }, obligations: {}, required_outputs: [] } });
      const value = resolved.inputs!.values[id];
      assert(value.state === 'resolved', id + ': ' + JSON.stringify(value));
      return value.binding;
    };
    const codeTarget = bound('codebase', ['src/demo/value.ts']);
    const triggerSource = bound('codebase', ['src/demo/trigger.ts']);
    const scopeInput: ExecutionScopeInput = { request: { completion_target: 'feature', requested_results: ['delivery'], requested_phases: ['review'],
      impact: { user_visible_behavior_change: false, reason: 'fixture: unit verification only', basis: [codeTarget] } }, facts: [
      { id: 'design', kind: 'design-context', applicability: 'required', reason: 'approved contract', basis: [bound('contracts', ['src/demo/value.ts'])], satisfied_by: [bound('contracts', ['src/demo/value.ts'])] },
      { id: 'acceptance', kind: 'acceptance-context', applicability: 'required', reason: 'approved behavior', basis: [bound('acceptance', ['src/demo/value.ts'])], satisfied_by: [bound('acceptance', ['src/demo/value.ts'])] },
      { id: 'code-review:target', kind: 'code-review', applicability: 'required', reason: 'review the delivered change', basis: [codeTarget] },
      { id: 'unit-evidence:target', kind: 'unit-evidence', applicability: 'required', reason: 'unit layer acceptance', basis: [codeTarget] },
      // The revision trigger: spec/plan observed this file when it asked for the revision. It is
      // evidence for WHY the scope changed, never a current target of review or UT.
      // (No `satisfied_by`: a `derive.codebase` binding has no parsed value, and §4.1.4 keeps the
      // strict re-resolve for proofs — a code observation is a basis, never a proof of completion.)
      { id: 'design-decision:trigger', kind: 'design-decision', applicability: 'required', reason: 'new interface decision', basis: [triggerSource] },
    ], contract_fingerprints: [] };
    const scope = resolveExecutionScope(scopeInput, workflow, undefined,
      collectResolvedScopeFacts(scopeInput, { projectRoot: f.root, feature: 'demo', frameworkRoot, requirement: 'make value 42' }));
    const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'p4-review-only', requirement: 'make value 42', execution_scope: scope, chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
    createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: scope.phase_chain });
    for (const phase of ['review', 'ut'] as const) {
      const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase, featuresDir: 'doc/features', goalRunId: manifest.run_id });
      assert(bridge.codeTargets!.includes('src/demo/value.ts'), phase + ' lost its real code target');
      assert(!bridge.codeTargets!.includes('src/demo/trigger.ts'), phase + ' collected the revision trigger as a current target');
      assert(!bridge.factsContext!.source_paths.includes('src/demo/trigger.ts'), phase + ' put the revision trigger into the phase evidence');
      const resolved = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase, track: 'full', requirement: 'make value 42', ...bridge });
      const code = resolved.inputs!.values.code;
      assert(code.state === 'resolved', phase + ' code unresolved: ' + JSON.stringify(code));
      assert(code.binding.dependencies.some(dep => dep.path.replace(/\\/g, '/').endsWith('src/demo/value.ts')), phase + ' code binding lost the expected target');
      assert.notEqual(resolved.report.assurance, 'blocked', phase + ' assurance blocked: ' + JSON.stringify(resolved.report));
    }
  } },
  { name: '8a6d3f21 real modern coding does not request plan revision for a new UI resource', async run(f) {
    f.facts(); f.write('src/demo/value.ts', 'export const value: number = 42;\n');
    f.write('src/demo/resources/base/media/new.svg', '<svg/>');
    const checks = await coding.check(f.context('coding'));
    assert.equal(checks.find(check => check.id === 'ui_diff_within_declared_files')?.status, 'PASS');
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'coding', 'demo', f.root, checks, frameworkRoot);
    const summary = writeRunSummaryBase(f.root, report, frameworkRoot);
    assert(!summary.repair_candidates?.some(candidate => candidate.category === 'plan'));
    const file = path.join(featurePhaseReportsDir(f.root, 'demo', 'coding', frameworkRoot), 'script-report.json');
    const bytes = fs.readFileSync(file, 'utf8');
    assert(!(JSON.parse(bytes).checks as Array<Record<string, unknown>>).some(check => check.scope_revision_input));
    writeRunSummaryBase(f.root, report, frameworkRoot); assert.equal(fs.readFileSync(file, 'utf8'), bytes);

  } },
  { name: 'D0.3 named write-set violations stay in coding', async run(f) {
    // 需求点名的写集越界：diff_within_scope / 未授权契约引用。它们**未注册**进
    // CHECK_ID_OWNER_REGISTRY，结构上产不出 spec/plan 候选，因此也产不出修订输入。
    f.facts();
    f.write('src/demo/value.ts', 'export const value: number = 42;\n');
    f.write('src/demo/unapproved.ts', 'export const extra = 1;');
    f.git('add', 'src'); f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'changed source');
    const checks = await coding.check(f.context('coding'));
    assert.equal(checks.find(check => check.id === 'diff_within_scope')?.status, 'PASS');
    const candidates = buildSummaryRepairCandidates({ phase: 'coding', checks, reportValidity: 'PASS', reviewReportText: null, verifierReportText: null });
    assert.deepStrictEqual(candidates.filter(candidate => candidate.category === 'spec' || candidate.category === 'plan'), [],
      'a named write-set violation produced a spec/plan candidate');
    assert.equal(scopeRevisionInputFromRepairCandidates(candidates, { projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id }), null);
    // 归属层的那把锁：未注册 id → null（assess 的回退路由只读 repair_candidates，
    // 没有 plan 候选就路由不到 plan，更不会有修订事件）。
    assert.equal(checkOwnedCandidate({ checkId: 'diff_within_scope', sourcePhase: 'coding', detail: 'x', affectedFiles: ['src/demo/unapproved.ts'] }), null);
    // 断言真的跑到 **assess 的输出**（§5.4 那一行的要点）：推荐既不是回到 plan，
    // 也不是 `backtrack_target_absent`——写集越界留在 coding 自己修。
    const assessed = assessFeature({ projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id,
      authorization: { mode: 'goal_mode' }, writeProjection: false });
    assert.notEqual(assessed.recommendation.phase, 'plan', JSON.stringify(assessed.recommendation));
    assert.notEqual(assessed.recommendation.action, 'backtrack_target_absent', JSON.stringify(assessed.recommendation));
    assert(!fs.existsSync(path.join(f.root, 'doc/features/demo/goal-runs', f.manifest.run_id, 'events.jsonl'))
      || !fs.readFileSync(path.join(f.root, 'doc/features/demo/goal-runs', f.manifest.run_id, 'events.jsonl'), 'utf8').includes('scope_revised'),
      '写集越界产出了范围修订事件');
  } },
  { name: '8a6d3f21 writer does not attach a scope revision for ordinary unpredicted implementation', async run(f) {
    f.facts(); f.write('src/demo/value.ts', 'export const value: number = 42;\n');
    f.write('src/demo/resources/base/media/new.svg', '<svg/>');
    const checks = await coding.check(f.context('coding'));
    assert.equal(checks.find(check => check.id === 'ui_diff_within_declared_files')?.status, 'PASS');
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'coding', 'demo', f.root, checks, frameworkRoot);
    const summary = writeRunSummaryBase(f.root, report, frameworkRoot);
    assert(!summary.repair_candidates?.some(candidate => candidate.category === 'plan'));
    const file = path.join(featurePhaseReportsDir(f.root, 'demo', 'coding', frameworkRoot), 'script-report.json');
    const bytes = fs.readFileSync(file, 'utf8');
    assert(!(JSON.parse(bytes).checks as Array<Record<string, unknown>>).some(check => check.scope_revision_input));
    writeRunSummaryBase(f.root, report, frameworkRoot); assert.equal(fs.readFileSync(file, 'utf8'), bytes);

  } },
  { name: 'D0.3 correction to an out-of-scope phase explains instead of proposing', run(f) {
    // 调度者裁决（批次 2）：修正命令不产出修订输入（它没有新来源事实，runtime 的
    // 「修订必须由新事实驱动」判据会拒绝）。只如实说清范围外 + 两条合法入口。
    const scope = loadEffectiveExecutionScope(f.root, 'demo', f.manifest.run_id)!;
    assert(!scope.phase_chain.includes('spec') && !scope.reused_phases.some(reuse => reuse.phase === 'spec'), '前提：spec 不在有效范围内');
    const routing = resolveFeatureCorrectionRouting(f.root, 'demo',
      { requirement_changed: true, contract_changed: false, code_change_needed: false }, frameworkRoot, f.manifest.run_id);
    assert.equal(routing.root_layer, 'spec');
    assert.equal(routing.in_scope, false, '范围外的责任阶段被判成范围内');
    assert.equal((routing as { scope_revision_input?: unknown }).scope_revision_input, undefined, '修正命令产出了会被拒绝的提议');
    // 范围指纹不变、无修订事件（本命令根本不碰 events）
    assert.equal(executionScopeFingerprint(loadEffectiveExecutionScope(f.root, 'demo', f.manifest.run_id)!), executionScopeFingerprint(scope));
  } },
  { name: 'D0.3 spec-owned trigger stops blocking once fixed, and only that kind is exempt', run(f) {
    // §5.1.1a 的豁免是**按 kind** 的：修订触发依据（design-decision / acceptance-definition）
    // 的历史摘要不再阻断完成，真实设计输入一行不放宽。这里用同一条绑定换 kind 做对照。
    const bound = (id: string, targets: string[]) => {
      const resolved = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', track: 'full', testTargets: targets,
        inputContext: { schema_version: '1.1', subject: { feature: 'demo' }, obligations: {}, required_outputs: [] } });
      const value = resolved.inputs!.values[id];
      assert(value.state === 'resolved', id + ': ' + JSON.stringify(value));
      return value.binding;
    };
    const trigger = bound('codebase', ['src/demo/value.ts']);
    const contracts = bound('contracts', ['src/demo/value.ts']);
    const scopeOf = (kind: string) => ({
      schema_version: '1.0' as const, completion_target: 'feature' as const, requested_results: ['delivery'],
      phase_chain: ['spec'], reused_phases: [], unresolved: [], policy_fingerprint: '0'.repeat(64),
      obligations: [{ id: `${kind}:trigger`, kind, owner_phase: 'spec', applicability: 'required' as const, reason: '触发修订的历史观察', basis: [trigger] }],
    });
    // 触发文件在责任阶段修复后字节必然与绑定不同——豁免的那一路不得再阻断完成。
    fs.writeFileSync(path.join(f.root, 'src/demo/value.ts'), 'export const value: number = 42;\n');
    assert.deepStrictEqual(executionScopeEvidenceIssues(f.root, 'demo', scopeOf('acceptance-definition')), []);
    assert.deepStrictEqual(executionScopeEvidenceIssues(f.root, 'demo', scopeOf('design-decision')), []);
    // 反例①：同一条绑定挂在**非**触发 kind 上，字节变化照旧判 stale（豁免不是整体关闭）。
    const context = executionScopeEvidenceIssues(f.root, 'demo', scopeOf('design-context'));
    assert(context.some(issue => issue.includes('input binding stale')), JSON.stringify(context));
    // 反例②：真实设计输入（artifact 绑定）变化仍判 stale——闭环后改契约不能蒙混完成。
    const design = { ...scopeOf('acceptance-definition'),
      obligations: [{ id: 'design:cu', kind: 'design-context', owner_phase: 'plan', applicability: 'required' as const, reason: 'approved contract', basis: [contracts], satisfied_by: [contracts] }] };
    assert.deepStrictEqual(executionScopeEvidenceIssues(f.root, 'demo', design), []);
    f.write('doc/features/demo/contracts.yaml', YAML.stringify({ ...f.contracts, version: '2' }));
    assert(executionScopeEvidenceIssues(f.root, 'demo', design).some(issue => issue.includes('input binding stale')), '真实设计输入变化被放行了');
  } },
  { name: 'D0.3b 纯修订触发文件不进阶段证据读集（R-目标收集，按 kind 单变量）', run(f) {
    // 独立锁：`REVISION_TRIGGER_KINDS`（capability-resolution-entry-input.ts:31）把
    // design-decision / acceptance-definition 的 derive basis 排除在**当前读取目标**之外——
    // 它只是"当初为什么发生修订"的历史观察。`execution-scope.unit.test.ts` 的
    // `design-gap-revert` 里触发文件同时是 implementation 写集文件，这条规则在那里不可观测
    // （plan b5c1e9d7 §8.5 偏差 1），所以在这里用一个**只当触发依据**的文件单独锁住。
    // 单变量：同一条绑定、同一份范围，只换 obligation 的 kind。
    const triggerRel = 'src/demo/trigger.ts';
    f.write(triggerRel, 'export const trigger = 1;\n');
    const bound = (id: string, targets: string[]) => {
      const resolved = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', track: 'full', testTargets: targets,
        inputContext: { schema_version: '1.1', subject: { feature: 'demo' }, obligations: {}, required_outputs: [] } });
      const value = resolved.inputs!.values[id];
      assert(value.state === 'resolved', id + ': ' + JSON.stringify(value));
      return value.binding;
    };
    const trigger = bound('codebase', [triggerRel]);
    const scopeOf = (kind: string) => ({
      schema_version: '1.0' as const, completion_target: 'feature' as const, requested_results: ['delivery'],
      phase_chain: ['plan'], reused_phases: [], unresolved: [], policy_fingerprint: '0'.repeat(64),
      obligations: [{ id: `${kind}:trigger`, kind, owner_phase: 'plan', applicability: 'required' as const, reason: '触发修订的历史观察', basis: [trigger] }],
    });
    const codeTargetsFor = (kind: string, runId: string): string[] => {
      const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: runId, requirement: 'trigger kind probe',
        execution_scope: scopeOf(kind) as unknown as ExecutionScope, chain_override: ['plan'],
        unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
      createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: ['plan'] });
      return resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', featuresDir: 'doc/features', goalRunId: runId }).codeTargets ?? [];
    };
    // 对照：非触发 kind 的同一条 basis **是**当前读取目标——证明下面那条不是"恒为空"。
    assert(codeTargetsFor('design-context', 'trigger-kind-context').includes(triggerRel),
      '非触发 kind 的 derive basis 没进读取目标，对照组不成立');
    assert(!codeTargetsFor('design-decision', 'trigger-kind-decision').includes(triggerRel),
      '纯修订触发文件被当成当前读取目标（会随之进阶段证据，撤回触发编辑即让责任阶段再次 stale）');
    assert(!codeTargetsFor('acceptance-definition', 'trigger-kind-acceptance').includes(triggerRel),
      'acceptance-definition 触发文件被当成当前读取目标');
  } },
  { name: 'D0.2 generated candidate is directly usable by prepare-run and is byte-identical on regeneration', run(f) {
    // 主 Agent 只给四项输入；绑定 / 指纹 / 派生全由机器完成。
    const args = {
      projectRoot: f.root, frameworkRoot, feature: 'demo',
      completionTarget: 'feature' as const,
      requestedResults: ['value is 42'],
      requestedPhases: ['coding'],
      impact: { userVisibleBehaviorChange: false, reason: '仅内部取值变化', basisPaths: ['src/demo/value.ts'] },
    };
    const first = prepareFeatureScopeCandidate(args);
    assert.equal(first.state, 'created');
    assert(first.written);
    // 生成的绑定与生产解析器同源：候选里的 contracts 绑定必须与 resolveCapabilityInputs 逐字相同
    const live = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', track: 'full',
      inputContext: { schema_version: '1.1', subject: { feature: 'demo' }, obligations: {}, required_outputs: [] } }).inputs!.values.contracts;
    assert(live.state === 'resolved');
    const design = first.candidate.facts.find(fact => fact.kind === 'design-context')!;
    assert.deepStrictEqual(design.basis[0], live.binding, '候选绑定与生产解析器不同源');
    // 请求动作含 coding → 必须有 implementation 义务（**不由 completion_target 决定**）
    assert(first.candidate.facts.some(fact => fact.kind === 'implementation'), JSON.stringify(first.candidate.facts.map(fact => fact.kind)));
    assert(first.scope.phase_chain.includes('coding'));
    // 候选可直接被 prepare-run 冻结（同一 resolveFeatureExecutionScope 读取面）
    const prepared = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot, feature: 'demo', adapter: 'codex', runId: 'p4-from-candidate', requirement: 'value is 42' });
    assert.deepStrictEqual(prepared.manifest.execution_scope!.phase_chain, first.scope.phase_chain);
    // 同输入重跑：字节不变、不重写
    const bytes = fs.readFileSync(first.path);
    const again = prepareFeatureScopeCandidate(args);
    assert.equal(again.state, 'unchanged');
    assert.equal(again.written, false);
    assert(fs.readFileSync(first.path).equals(bytes), '重跑改写了候选字节');
    // 手改后重跑：报差异、不覆盖；显式 --overwrite 才写
    const edited = YAML.parse(fs.readFileSync(first.path, 'utf8'));
    edited.execution_scope.request.requested_results = ['hand edited'];
    fs.writeFileSync(first.path, YAML.stringify(edited));
    const conflicted = prepareFeatureScopeCandidate(args);
    assert.equal(conflicted.state, 'differs');
    assert.equal(conflicted.written, false);
    assert.deepStrictEqual(YAML.parse(fs.readFileSync(first.path, 'utf8')).execution_scope.request.requested_results, ['hand edited'], '手改被静默覆盖了');
    assert.equal(prepareFeatureScopeCandidate({ ...args, overwrite: true }).state, 'created');
  } },
  { name: 'P1-T3/T4 Research sources bind at the real entry and remain consumable downstream', run(f) {
    // 已有有效实现、只缺 review / UT 的请求：链为 [review, ut]，候选不含 implementation。
    const prepared = prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo',
      completionTarget: 'feature',
      requestedResults: ['verify the existing implementation'],
      requestedPhases: ['review', 'ut'],
      impact: { userVisibleBehaviorChange: false, reason: '只补验证', basisPaths: ['src/demo/value.ts'] },
    });
    assert(!prepared.candidate.facts.some(fact => fact.kind === 'implementation'), '只验证的请求生成了 implementation 义务');
    assert.deepStrictEqual(prepared.scope.phase_chain, ['review', 'ut']);
    assert(prepared.explanation.includes('review → ut'), prepared.explanation);
    ensureFeatureExecutionScopeFrozen({ projectRoot: f.root, frameworkRoot, feature: 'demo' });
    const runless = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features' });
    assert.deepStrictEqual(runless.codeTargets, ['src/demo/value.ts']);
    assert.deepStrictEqual(runless.testTargets, []);

    const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'p1-verification-only', requirement: 'verify existing implementation', execution_scope: prepared.scope,
      chain_override: prepared.scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
    createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: prepared.scope.phase_chain });
    const factsPath = path.join(f.root, 'doc/features/demo/context/facts.md');
    fs.mkdirSync(path.dirname(factsPath), { recursive: true });
    const writeFacts = (runId: string, sources: string[]) => fs.writeFileSync(factsPath, [
      '---', YAML.stringify({ schema_version: '1.1', feature: 'demo', run_id: runId, established_by: 'review', ready_to_produce: true,
        has_blocker_coverage_risk: false, source_code_paths: sources, key_inputs_read: sources, files_inspected_count: sources.length,
        searches_performed_estimate: 1, decisions_unlocked: ['verified existing behavior'], exploration_mode: 'sequential' }).trimEnd(), '---',
      '## Code Facts', '| 路径 | 事实 | 影响 |', '|---|---|---|', ...sources.map(source => `| ${source} | readable current input | verification |`), '',
    ].join('\n'));
    writeFacts(manifest.run_id, ['src/demo/value.ts', 'framework.config.json']);
    const reviewBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: manifest.run_id });
    assert.deepStrictEqual(reviewBridge.codeTargets, ['src/demo/value.ts']);
    assert.deepStrictEqual(reviewBridge.factsContext!.source_paths, ['src/demo/value.ts', 'framework.config.json']);
    const reviewInputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', track: 'full', ...reviewBridge }).inputs!;
    const reviewCode = reviewInputs.values.code; assert(reviewCode.state === 'resolved', JSON.stringify(reviewCode));
    if (reviewCode.state === 'resolved') assert.deepStrictEqual((reviewCode.value as Array<{ path: string }>).map(item => item.path), [...reviewBridge.codeTargets!].sort());
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', resolvedInputs: reviewInputs, factsContext: reviewBridge.factsContext }));
    const utBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', featuresDir: 'doc/features', goalRunId: manifest.run_id });
    assert(!utBridge.codeTargets!.includes('framework.config.json'), JSON.stringify(utBridge));

    writeFacts('wrong-run', ['src/demo/value.ts']);
    const reject = (message: RegExp) => {
      const entry = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: manifest.run_id });
      assert(!entry.factsContext?.baseline, '坏首阶段事实不能被当有效旧baseline');
      const inputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', track: 'full', ...entry }).inputs!;
      const checks = checkFactsArtifact(f.root, 'demo', 'review', { frameworkRoot, factsContext: entry.factsContext, resolvedInputs: inputs });
      assert(checks.some(check => check.status === 'FAIL' && message.test(check.details)), '实际facts gate仍拒收坏事实，直到责任阶段真正重建: ' + JSON.stringify(checks));
    };
    reject(/run_id/);
    writeFacts(manifest.run_id, ['../outside.ts']);
    reject(/outside\.ts/);
    writeFacts(manifest.run_id, ['missing.ts']);
    reject(/missing\.ts/);
    writeFacts(manifest.run_id, ['src/demo/value.ts', './src/demo/value.ts']);
    const duplicate = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: manifest.run_id });
    assert.deepStrictEqual(duplicate.codeTargets, ['src/demo/value.ts']);
  } },
  { name: 'P1-T1/T2 verification-only UT and runless review resolve code without implementation or impact', run(f) {
    const ut = prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'request',
      requestedResults: ['verify existing unit behavior'], requestedPhases: ['ut'], requirement: 'verify existing unit behavior', overwrite: true });
    assert(!ut.candidate.request.impact && !ut.candidate.facts.some(fact => fact.kind === 'implementation'));
    const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'p1-ut-only', requirement: 'verify existing unit behavior', execution_scope: ut.scope,
      chain_override: ut.scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
    createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: ut.scope.phase_chain });
    const utBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', featuresDir: 'doc/features', goalRunId: manifest.run_id });
    assert.deepStrictEqual(utBridge.codeTargets, ['src/demo/value.ts']);
    assert.notEqual(resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', track: 'full', ...utBridge }).report.assurance, 'blocked');

    const review = prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'request',
      requestedResults: ['review existing implementation'], requestedPhases: ['review'], requirement: 'review existing implementation', overwrite: true });
    assert(!review.candidate.facts.some(fact => fact.kind === 'implementation'));
    ensureFeatureExecutionScopeFrozen({ projectRoot: f.root, frameworkRoot, feature: 'demo' });
    const runless = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features' });
    assert.deepStrictEqual(runless.codeTargets, ['src/demo/value.ts']);
  } },
  { name: 'P1-M1 spec and plan bind only actual Research, not every contracts file', run(f) {
    f.write('src/demo/other.ts', 'export const other = true;\n');
    f.write('src/demo/value.test.ts', 'export const test = true;\n');
    f.write('doc/features/demo/contracts.yaml', YAML.stringify({ ...f.contracts, files: ['src/demo/value.ts', 'src/demo/other.ts', 'src/demo/value.test.ts'] }));
    for (const phase of ['spec', 'plan'] as const) {
      const prepared = prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'request',
        requestedResults: [`${phase} only`], requestedPhases: [phase], requirement: `${phase} only`, overwrite: true });
      const reopened = structuredClone(prepared.candidate);
      for (const fact of reopened.facts) if (fact.kind === (phase === 'spec' ? 'acceptance-context' : 'design-context')) delete fact.satisfied_by;
      const scope = resolveExecutionScope(reopened, workflow, readScopeAcceptance(f.root, reopened, { feature: 'demo', frameworkRoot }),
        collectResolvedScopeFacts(reopened, { projectRoot: f.root, feature: 'demo', frameworkRoot, requirement: `${phase} only` }));
      assert.deepStrictEqual(scope.phase_chain, [phase], JSON.stringify(scope));
      const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: `p1-${phase}-research-only`, requirement: `${phase} only`, execution_scope: scope,
        chain_override: scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
      createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: scope.phase_chain });
      const factsPath = path.join(f.root, 'doc/features/demo/context/facts.md'); fs.mkdirSync(path.dirname(factsPath), { recursive: true });
      fs.writeFileSync(factsPath, ['---', YAML.stringify({ schema_version: '1.1', feature: 'demo', run_id: manifest.run_id, established_by: phase,
        ready_to_produce: true, has_blocker_coverage_risk: false, source_code_paths: ['framework.config.json'], key_inputs_read: ['framework.config.json'],
        files_inspected_count: 1, searches_performed_estimate: 1, decisions_unlocked: [`${phase} decision`], exploration_mode: 'sequential' }).trimEnd(), '---',
        '## Code Facts', '| 路径 | 事实 | 影响 |', '|---|---|---|', `| framework.config.json | ${phase} researched config | bounded input |`, ''].join('\n'));
      const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase, featuresDir: 'doc/features', goalRunId: manifest.run_id });
      assert.deepStrictEqual(bridge.codeTargets, [], `${phase}: ${JSON.stringify(bridge)}`);
      assert(bridge.factsContext!.source_paths.includes('framework.config.json'));
      assert.deepStrictEqual(bridge.testTargets, []);
      assert(!bridge.factsContext!.source_paths.some(file => file.startsWith('src/demo/')), JSON.stringify(bridge.factsContext));
      const resolved = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase, track: 'full', ...bridge }).inputs!;
      const checks = checkFactsArtifact(f.root, 'demo', phase, { factsContext: bridge.factsContext, resolvedInputs: resolved, frameworkRoot });
      assert(!checks.some(check => check.id === 'context_exploration_facts_scope_coverage' && check.status === 'FAIL'), JSON.stringify(checks));
    }
  } },
  { name: 'P1-T12 plan-first delivery refreshes implementation sources and separates planned outputs', run(f) {
    // 本用例的工程写的是 `.ts` 源码，而它声明的 profile 是 hmos-app（`sourceFileSuffixes: ['.ets']`）
    // ——夹具与 profile 错配。源码归属按生产口径**只认 profile 声明的后缀**，所以这里给夹具自己的
    // profile 声明：除 `profiles/` 外整套 framework 目录 junction 回仓，`profiles/hmos-app` 换成
    // 一份只改 `sourceFileSuffixes` 的 shim（其余行为仍 require 仓内真实实现）。
    // **不改生产 profile、不改本用例的任何断言。**
    const frameworkRoot = frameworkDeclaringTsSources();
    // 这套 shim framework 落在独立 tmp 下、且带 junction，成功失败都必须清掉（:1264 的清理只管 f.root）。
    try {
      fs.rmSync(path.join(f.root, 'doc/features/demo/contracts.yaml'));
      const config = JSON.parse(fs.readFileSync(path.join(f.root, 'framework.config.json'), 'utf8'));
      config.project_profile = { name: 'hmos-app', sub_variant: 'app' };
      fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify(config)); clearFrameworkConfigCache();
      const prepared = prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
        requestedResults: ['deliver planned page and UT'], requestedPhases: ['plan', 'coding', 'review', 'ut'], requirement: 'deliver planned page and UT', overwrite: true });
      assert(!prepared.candidate.facts.some(fact => fact.kind === 'implementation'), 'plan 前伪造了 implementation 来源');
      const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'p1-plan-first', requirement: 'deliver planned page and UT', run_base_sha: f.git('rev-parse', 'HEAD'), execution_scope: prepared.scope,
        chain_override: prepared.scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
      const born = createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: prepared.scope.phase_chain });
      // This case creates a different run from the outer fixture; default readers use its actual identity.
      process.env.MAISON_GOAL_RUN_ID = manifest.run_id;
      const testRel = 'src/demo/src/ohosTest/ets/test/Value.test.ets';
      fs.mkdirSync(path.dirname(path.join(f.root, testRel)), { recursive: true });
      fs.writeFileSync(path.join(f.root, testRel), 'export const test = true;\n');
      fs.writeFileSync(path.join(f.root, 'build-profile.json5'), '{}\n');
      const factsPath = path.join(f.root, 'doc/features/demo/context/facts.md'); fs.mkdirSync(path.dirname(factsPath), { recursive: true });
      fs.writeFileSync(factsPath, ['---', YAML.stringify({ schema_version: '1.1', feature: 'demo', run_id: manifest.run_id, established_by: 'plan', ready_to_produce: true,
        has_blocker_coverage_risk: false, source_code_paths: ['src/demo/value.ts', testRel], key_inputs_read: ['src/demo/value.ts', testRel, 'build-profile.json5'], files_inspected_count: 2,
        searches_performed_estimate: 1, decisions_unlocked: ['planned page location'], exploration_mode: 'sequential' }).trimEnd(), '---',
        '## Code Facts', '| 路径 | 事实 | 影响 |', '|---|---|---|', '| src/demo/value.ts | existing source | extend safely |', `| ${testRel} | existing UT | preserve UT ownership |`, ''].join('\n'));
      const beforePlan = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', featuresDir: 'doc/features', goalRunId: manifest.run_id });
      assert(beforePlan.factsContext?.source_paths.includes('src/demo/value.ts'));

      const nextContracts = { ...f.contracts, files: ['src/demo/value.ts', 'src/demo/NewPage.ts', testRel] };
      fs.writeFileSync(path.join(f.root, 'doc/features/demo/contracts.yaml'), YAML.stringify(nextContracts));
      const planBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', featuresDir: 'doc/features', goalRunId: manifest.run_id });
      const planInputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', track: 'full', ...planBridge }).inputs!;
      const planCtx = { projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', featureSpec: new SpecLoader(f.root, undefined, undefined, frameworkRoot).loadFeatureSpec('demo', planInputs),
        resolvedInputs: planInputs, factsContext: planBridge.factsContext } as CheckContext;
      const check = designScopeRevisionChecks(planCtx, []).find(item => item.scope_revision_input);
      assert(check?.scope_revision_input, 'plan output did not publish a revision');
      const proposal = check!.scope_revision_input!;
      const implementation = proposal.facts.find(fact => fact.kind === 'implementation');
      assert(implementation?.basis.length, JSON.stringify(proposal.facts));
      const implementationDeps = implementation!.basis.flatMap(binding => binding.dependencies.filter(dep => dep.exists).map(dep => path.relative(f.root, dep.path).replace(/\\/g, '/')));
      assert(implementationDeps.includes('src/demo/value.ts'), JSON.stringify({ implementationDeps, planBridge }));
      assert(!planBridge.codeTargets?.includes('src/demo/NewPage.ts'));
      assert.deepStrictEqual(planBridge.testTargets, []);
      const revised = resolveScopeRevisionProposal({ projectRoot: f.root, frameworkRoot, feature: 'demo', workflow: resolveWorkflowSpec(f.root, { frameworkRoot }), proposals: [proposal],
        previous: prepared.scope, authorizedPhases: prepared.scope.phase_chain, currentRunId: manifest.run_id, requirement: manifest.requirement });
      assert(revised?.scope.phase_chain.includes('coding'), JSON.stringify(revised?.scope));
      writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', resolvedInputs: planInputs, factsContext: planBridge.factsContext }));
      assert(!loadPhaseEvidenceManifest(f.root, 'demo', 'plan')!.manifest.inputs.some(entry => entry.path === testRel));
      writePhaseSummary(f.root, 'demo', 'plan', 'PASS');
      fs.appendFileSync(born.eventsPath, JSON.stringify({ ts: new Date().toISOString(), type: 'scope_revised', revision_index: 1,
        previous_scope_fingerprint: executionScopeFingerprint(prepared.scope), execution_scope: revised!.scope, revision_input: proposal,
        trigger: { phase: 'plan', check_id: check!.id }, allowed_fields: [...SCOPE_REVISION_FIELDS] }) + '\n');
      beginFactsInvocation(f, frameworkRoot, 'coding', manifest.run_id, 'i1');
      fs.writeFileSync(path.join(f.root, 'src/demo/value.ts'), 'export const value = 2;\n');
      fs.writeFileSync(path.join(f.root, 'src/demo/NewPage.ts'), 'export const page = true;\n');
      fs.appendFileSync(factsPath, '\n## phase_delta: coding\n| 路径 | 事实 | 影响 |\n|---|---|---|\n| src/demo/value.ts | value now 2 | current implementation |\n| src/demo/NewPage.ts | planned page created | implementation output |\n\nbuild-profile inspected: not applicable to this fixture\n');
      const codingBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', featuresDir: 'doc/features', goalRunId: manifest.run_id, goalAttemptId: 'i1' });
      assert.deepStrictEqual(codingBridge.codeTargets, ['src/demo/value.ts', 'src/demo/NewPage.ts']);
      assert.deepStrictEqual(codingBridge.testTargets, []);
      assert(codingBridge.factsContext!.baseline!.dependencies.some(dep => dep.path.replace(/\\/g, '/').endsWith('src/demo/value.ts')), 'coding 必须承接 plan 的真实 Research dependency');
      const codingInputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', track: 'full', ...codingBridge }).inputs!;
      const codingFactsChecks = checkFactsArtifact(f.root, 'demo', 'coding', { factsContext: codingBridge.factsContext, resolvedInputs: codingInputs, frameworkRoot, goalAttemptId: 'i1' });
      assert(!codingFactsChecks.some(check => check.status === 'FAIL'), 'coding 改动后的 facts gate 不得要求旧源码 hash: ' + JSON.stringify(codingFactsChecks.filter(check => check.status === 'FAIL')));
      const upstreamChecks = checkUpstreamVerdictGate({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', runId: manifest.run_id, resolvedInputs: codingInputs });
      assert(!upstreamChecks.some(check => check.status === 'FAIL'), 'coding 改动后的 upstream gate 不得要求预先存在 coding manifest: ' + JSON.stringify(upstreamChecks));
      assert.doesNotThrow(() => writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', resolvedInputs: codingInputs, factsContext: codingBridge.factsContext })), '责任阶段须能按真实 gate 顺序收口自己刚写的新字节');
      const codingFreshness = recomputePhaseEvidenceStaleness(f.root, 'demo', ['plan', 'coding'], { frameworkRoot });
      assert.deepStrictEqual(codingFreshness.map(item => item.verdict), ['fresh', 'fresh'], JSON.stringify(codingFreshness));
      const reviewBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: manifest.run_id });
      const reviewInputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', track: 'full', ...reviewBridge }).inputs!;
      writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', resolvedInputs: reviewInputs, factsContext: reviewBridge.factsContext }));
      const beforeUtFreshness = recomputePhaseEvidenceStaleness(f.root, 'demo', ['plan', 'coding', 'review', 'ut'], { frameworkRoot });
      assert.deepStrictEqual(beforeUtFreshness.slice(0, 3).map(item => item.verdict), ['fresh', 'fresh', 'fresh'], JSON.stringify(beforeUtFreshness));
      beginFactsInvocation(f, frameworkRoot, 'ut', manifest.run_id, 'i2');
      fs.writeFileSync(path.join(f.root, testRel), 'export const test = false;\n');
      fs.appendFileSync(factsPath, `\n## phase_delta: ut\n| 路径 | 事实 | 影响 |\n|---|---|---|\n| ${testRel} | test now false | current UT target |\n`);
      const utBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', featuresDir: 'doc/features', goalRunId: manifest.run_id, goalAttemptId: 'i2' });
      assert(utBridge.codeTargets!.includes('src/demo/NewPage.ts') && !utBridge.codeTargets!.includes(testRel), JSON.stringify(utBridge));
      assert.deepStrictEqual(utBridge.testTargets, [testRel]);
      const utInputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', track: 'full', ...utBridge });
      assert.notEqual(utInputs.report.assurance, 'blocked', JSON.stringify(utInputs.report));
      writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'ut', resolvedInputs: utInputs.inputs, factsContext: utBridge.factsContext }));
      const reviewFreshness = recomputePhaseEvidenceStaleness(f.root, 'demo', ['coding', 'review'], { frameworkRoot });
      assert.deepStrictEqual(reviewFreshness.map(item => item.verdict), ['fresh', 'fresh'], JSON.stringify(reviewFreshness));
      assert.equal(recomputePhaseEvidenceStaleness(f.root, 'demo', ['plan'], { frameworkRoot })[0].verdict, 'fresh', '单阶段消费也必须承接 UT owner output');
      beginFactsInvocation(f, frameworkRoot, 'coding', manifest.run_id, 'i3');
      fs.writeFileSync(path.join(f.root, 'src/demo/value.ts'), 'export const value = 3;\n');
      const pendingPlan = recomputePhaseEvidenceStaleness(f.root, 'demo', ['plan'], { frameworkRoot, pendingOwnerPhase: 'coding' });
      assert.equal(pendingPlan[0].verdict, 'fresh', JSON.stringify(pendingPlan));
      const repairBridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', featuresDir: 'doc/features', goalRunId: manifest.run_id, goalAttemptId: 'i3' });
      assert(repairBridge.factsContext!.baseline, JSON.stringify(repairBridge));
      const repairInputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', track: 'full', ...repairBridge }).inputs!;
      const repairFactsChecks = checkFactsArtifact(f.root, 'demo', 'coding', { factsContext: repairBridge.factsContext, resolvedInputs: repairInputs, frameworkRoot, goalAttemptId: 'i3' });
      assert(!repairFactsChecks.some(check => check.status === 'FAIL'), JSON.stringify(repairFactsChecks.filter(check => check.status === 'FAIL')));
      assert(checkUpstreamVerdictGate({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', runId: manifest.run_id, resolvedInputs: repairInputs }).every(check => check.status === 'PASS'));
      writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', resolvedInputs: repairInputs, factsContext: repairBridge.factsContext }));
      const staleReview = recomputePhaseEvidenceStaleness(f.root, 'demo', ['review'], { frameworkRoot });
      assert.equal(staleReview[0].verdict, 'stale', 'coding 返修后已闭环 review 必须 stale: ' + JSON.stringify({ staleReview, current: fs.readFileSync(path.join(f.root, 'src/demo/value.ts'), 'utf8'), manifest: loadPhaseEvidenceManifest(f.root, 'demo', 'review')?.manifest }));
      fs.appendFileSync(path.join(f.root, 'doc/features/demo/contracts.yaml'), '\n# drift\n');
      assert.equal(recomputePhaseEvidenceStaleness(f.root, 'demo', ['plan', 'coding', 'review', 'ut'], { frameworkRoot })[0].verdict, 'stale');
      fs.writeFileSync(path.join(f.root, 'doc/features/demo/contracts.yaml'), YAML.stringify(nextContracts));
      fs.rmSync(path.join(f.root, 'src/demo/NewPage.ts'));
      const missingSource = recomputePhaseEvidenceStaleness(f.root, 'demo', ['coding'], { frameworkRoot })[0];
      assert.equal(missingSource.verdict, 'stale', 'missing product source invalidates its responsible phase');
      assert(missingSource.changed_paths.includes('src/demo/NewPage.ts'), JSON.stringify(missingSource));
    } finally {
      removeShimFramework(frameworkRoot);
    }
  } },
  { name: 'D0.2 machine refuses to guess the request action', run(f) {
    // 动作不明确一律要求显式 --requested-phases（不引入任何动作分类器）；
    // 机器只呈现既有阶段证据检查的事实，判断权留给显式请求。
    assert.throws(() => prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: [],
    }), /requested-phases/);
    const health = featureScopePhaseHealth(f.root, frameworkRoot, 'demo');
    assert(health.length > 0 && health.every(entry => typeof entry.phase === 'string' && 'evidence_ok' in entry && 'freshness' in entry), JSON.stringify(health));
  } },
  { name: 'D0.2 NEXT_STEP projects only in-scope obligations', run(f) {
    // 用户可见说明复用**既有** assess → NEXT_STEP 渲染（不重造 renderer）：assess 读有效范围，
    // 因此 gaps 与推荐阶段都不得越出该范围。
    const scope = loadEffectiveExecutionScope(f.root, 'demo', f.manifest.run_id)!;
    const inScope = new Set([...scope.phase_chain, ...scope.reused_phases.map(reuse => reuse.phase)]);
    const result = assessFeature({
      projectRoot: f.root, frameworkRoot, feature: 'demo', runId: f.manifest.run_id,
      authorization: { mode: 'goal_mode' }, writeProjection: false,
    });
    for (const gap of result.gaps) {
      assert(inScope.has(gap.phase), `NEXT_STEP 会呈现范围外义务：${gap.phase}（范围=${[...inScope].join(',')}）`);
    }
    if (result.recommendation.phase) assert(inScope.has(result.recommendation.phase), `推荐了范围外阶段：${result.recommendation.phase}`);
    const rendered = formatAssessNextStep(result, { phase: 'coding', mode: 'goal_mode', status: 'in_progress' });
    assert(rendered.startsWith('NEXT_STEP') && rendered.includes('END_NEXT_STEP'), rendered);
    assert(rendered.includes(`recommendation=${result.recommendation.phase ? `${result.recommendation.action}:${result.recommendation.phase}` : result.recommendation.action}`), rendered);
  } },
  { name: 'D0.3 correction-init prints the two legal routes and no revalidate path for an out-of-scope phase', run(f) {
    // 走**真实命令**（runCorrectionInit），捕获 stdout：只说范围外 + 两条入口，
    // 不打印指向范围外阶段的通用 --revalidate，也不产出提议 / 修订事件。
    const before = executionScopeFingerprint(loadEffectiveExecutionScope(f.root, 'demo', f.manifest.run_id)!);
    const lines: string[] = [];
    const original = console.log;
    console.log = (...args: unknown[]) => { lines.push(args.map(String).join(' ')); };
    let exitCode: number;
    try {
      exitCode = runCorrectionInit(f.root, {
        requestedFeature: 'demo', frameworkRoot,
        answers: { requirement_changed: true, contract_changed: false, code_change_needed: false },
        requestText: '验收漏了 42 的边界',
      });
    } finally { console.log = original; }
    const out = lines.join('\n');
    assert.equal(exitCode, 0, out);
    assert(out.includes('不在本 run 的有效范围内'), out);
    assert(out.includes('(a)') && out.includes('(b)'), out);
    assert(!out.includes('--revalidate'), '范围外仍打印了通用 revalidate 指引：\n' + out);
    assert(!out.includes('backtrack_target_absent'), out);
    assert.equal(executionScopeFingerprint(loadEffectiveExecutionScope(f.root, 'demo', f.manifest.run_id)!), before, '修正命令改动了有效范围');
  } },
  { name: 'D0.2 missing acceptance becomes an unknown duty, and a code change without a write set is refused', run(f) {
    // 缺验收 → acceptance-context unknown 并进 unresolved（owner=spec），不静默省略、不造蓝图。
    fs.rmSync(path.join(f.root, 'doc/features/demo/acceptance.yaml'), { force: true });
    const prepared = prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['review'],
    });
    const pending = prepared.candidate.facts.find(fact => fact.kind === 'acceptance-context');
    assert(pending && pending.applicability === 'unknown', JSON.stringify(prepared.candidate.facts.map(fact => [fact.id, fact.applicability])));
    assert(prepared.scope.unresolved.some(gap => gap.obligation_id === pending!.id && gap.owner === 'spec'), JSON.stringify(prepared.scope.unresolved));
    // 请求含实现阶段但契约没有可核验写集 → 生成阶段就 fail-closed，不把问题推到 coding。
    f.write('doc/features/demo/contracts.yaml', YAML.stringify({ ...f.contracts, files: [] }));
    const withoutForecast = prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['coding'],
    });
    assert(withoutForecast.candidate.facts.some(fact => fact.kind === 'implementation' && fact.basis.length > 0), 'valid design, not an exhaustive file prediction, grounds implementation');
  } },
  { name: '8a6d3f21 ordinary implementation does not become a repair when workflow metadata changes', async run(f) {
    f.facts(); f.write('src/demo/value.ts', 'export const value: number = 42;\n');
    f.write('src/demo/resources/base/media/new.svg', '<svg/>');
    const checks = await coding.check(f.context('coding'));
    assert.equal(checks.find(check => check.id === 'ui_diff_within_declared_files')?.status, 'PASS');
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'coding', 'demo', f.root, checks, frameworkRoot);
    const summary = writeRunSummaryBase(f.root, report, frameworkRoot);
    assert(!summary.repair_candidates?.some(candidate => candidate.category === 'plan'));
    const file = path.join(featurePhaseReportsDir(f.root, 'demo', 'coding', frameworkRoot), 'script-report.json');
    const bytes = fs.readFileSync(file, 'utf8');
    assert(!(JSON.parse(bytes).checks as Array<Record<string, unknown>>).some(check => check.scope_revision_input));
    writeRunSummaryBase(f.root, report, frameworkRoot); assert.equal(fs.readFileSync(file, 'utf8'), bytes);

  } },
  { name: 'D0.3 an unwritable carrier keeps the closure open instead of committing a half state', run(f) {
    // 回写失败 = runtime 看不到修订输入。若还提交 closed summary，就留下「候选在 summary、
    // 修订永不发生」的半截状态——必须 fail-closed。
    const reportsDir = featurePhaseReportsDir(f.root, 'demo', 'review', frameworkRoot);
    fs.mkdirSync(reportsDir, { recursive: true });
    const row = { id: 'CR-009', files: 'doc/features/demo/acceptance.yaml', fix: '验收缺边界，需 spec 补定义' };
    const checks = [
      { id: 'review_scope_to_design', category: 'traceability' as const, description: '审查范围覆盖设计', severity: 'BLOCKER' as const, status: 'PASS' as const, details: 'ok' },
      { id: 'issue_table_format', category: 'structure' as const, description: '问题清单表格式', severity: 'BLOCKER' as const, status: 'PASS' as const, details: 'ok' },
      { id: 'conclusion_with_verdict', category: 'structure' as const, description: '结论含裁决', severity: 'BLOCKER' as const, status: 'PASS' as const, details: 'ok' },
    ];
    const report = generateScriptReport(path.join(frameworkRoot, 'harness'), 'review', 'demo', f.root, checks, frameworkRoot);
    writeRunSummaryBase(f.root, report, frameworkRoot);
    // base summary 已带上一轮确认过的候选；本轮 script-report 坏了（读不出 checks）。
    const summaryPath = path.join(reportsDir, 'summary.json');
    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    summary.repair_candidates = [{ id: row.id, category: 'spec', files: [row.files], summary: row.fix, item_fingerprint: 'a'.repeat(64), source_phase: 'review' }];
    fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2));
    fs.writeFileSync(path.join(reportsDir, 'script-report.json'), '{ not json');
    const receipt = resolveReceiptFilePath(f.root, 'demo', 'review').path;
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    fs.writeFileSync(receipt, '# receipt\n\nclaimed: true\n', 'utf-8');
    assert.throws(() => finalizePhaseClosure({
      projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review',
      persistPhaseState: () => undefined,
      prepareEvidence: () => ({ extraInputs: [], extraOutputs: [], requirementSha: null }),
    }), /script-report/);
    assert.equal(JSON.parse(fs.readFileSync(summaryPath, 'utf8')).closure_status, 'open', '载体写不成却把阶段提交成 closed 了');
  } },
  { name: 'D0.2 a feature with only a requirement still gets a candidate that freezes into [spec, plan]', run(f) {
    // 无蓝图合法入口（非 CU feature）：没有 contracts.yaml / acceptance.yaml，只有需求。
    // 来源用既有 resolver 的 `derive.requirement`（不自造 provider、不伪造蓝图）；
    // 设计与验收各落一条 unknown，由既有 definition-gap 通路把 coding 挂进 needed_by。
    fs.rmSync(path.join(f.root, 'doc/features/demo/contracts.yaml'), { force: true });
    fs.rmSync(path.join(f.root, 'doc/features/demo/acceptance.yaml'), { force: true });
    const requirement = '把 value 改成 42 并交付';
    const prepared = prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['spec', 'plan', 'coding', 'review', 'ut'],
      requirement, overwrite: true,
    });
    const kinds = prepared.candidate.facts.map(fact => [fact.kind, fact.applicability]);
    assert.deepStrictEqual(kinds, [['design-context', 'unknown'], ['acceptance-context', 'unknown']], JSON.stringify(kinds));
    // 缺口的来源是**需求绑定**（经生产 resolver 解析，不是手拼）
    const gapBasis = prepared.candidate.facts[0].basis[0];
    assert(gapBasis && gapBasis.source.kind === 'derive' && gapBasis.source.provider_id === 'derive.requirement', JSON.stringify(gapBasis));
    assert(/^[0-9a-f]{64}$/.test(gapBasis.content_fingerprint));
    // 出生链只剩调查阶段；下游义务挂在缺口的 needed_by 里，等设计产出后同 run 修订补链
    assert.deepStrictEqual(prepared.scope.phase_chain, ['spec', 'plan']);
    const owners = prepared.scope.unresolved.map(gap => [gap.obligation_id, gap.owner]);
    assert(owners.some(([id, owner]) => String(id).startsWith('acceptance-context') && owner === 'spec'), JSON.stringify(owners));
    assert(owners.some(([id, owner]) => String(id).startsWith('design-context') && owner === 'plan'), JSON.stringify(owners));
    assert(prepared.scope.unresolved.some(gap => gap.needed_by.includes('coding')), JSON.stringify(prepared.scope.unresolved));
    // 候选可直接被 --prepare-run 冻结（需求文本同源，否则绑定重解析即 stale）
    const run = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot, feature: 'demo', adapter: 'codex', runId: 'p4-no-blueprint', requirement });
    assert.deepStrictEqual(run.manifest.execution_scope!.phase_chain, ['spec', 'plan']);
    // 边界反例：同一 feature 跳过设计阶段直接 coding、又没有契约写集 → 拒绝（必修 2 的适用面）
    assert.throws(() => prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['coding'], requirement, overwrite: true,
    }), /跳过设计阶段/);
  } },
  { name: 'P3 全量回归：框架与工程分开放时，有人在场入口从正式开始过的 run 起后继能正常出生', run(f) {
    // 夹具 run 有正式开始、停在预算墙（结构终局）；本次需求不同 → 起后继。后继范围重解析要读 workflow，
    // 框架根只能来自调用方（工程根下没有 framework 目录）。
    const eventsPath = path.resolve(f.root, f.manifest.report_dir, 'events.jsonl');
    const ts = new Date().toISOString();
    for (const event of [
      { ts, type: 'run_start', dry_run: false, session_started_at: ts, chain: f.manifest.chain_override, manifest_hash: 'h' },
      { ts, type: 'phase_halt', phase: 'coding', halt_reason: 'budget_wall_clock', verdict: 'FAIL' },
      { ts, type: 'run_end', status: 'HALTED', halt_reason: 'budget_wall_clock' },
    ]) fs.appendFileSync(eventsPath, `${JSON.stringify(withRunDisposition(event))}\n`, 'utf8');
    const run = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot, feature: 'demo', adapter: 'codex', runId: 'p4-successor', requirement: 'make value 42 and keep its type' });
    assert(run.continuation.kind === 'successor' && run.manifest.successor_of === f.manifest.run_id, JSON.stringify(run.continuation));
    assert(run.manifest.execution_scope && run.manifest.execution_scope.phase_chain.includes('coding'), JSON.stringify(run.manifest.execution_scope?.phase_chain));
  } },
  { name: 'P3 全量回归评审返修：框架与工程分开放时，合法的阶段证据在后继复用核验与完成检查里保持可复用', run(f) {
    // 阶段证据按调用方的框架根记下环境（gate 指纹、框架版本）；重算时若按工程根推断框架根，
    // 推断失败得到空身份 → environment_changed → 合法复用被撤销、后继多重跑阶段。
    const prepared = prepareFeatureScopeCandidate({ projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'request',
      requestedResults: ['review existing implementation'], requestedPhases: ['review'], requirement: 'review existing implementation', overwrite: true });
    const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'p3-review-evidence', requirement: 'review existing implementation',
      execution_scope: prepared.scope, chain_override: prepared.scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
    createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: prepared.scope.phase_chain });
    // This case creates a different run from the outer fixture; default readers use its actual identity.
    process.env.MAISON_GOAL_RUN_ID = manifest.run_id;
    fs.mkdirSync(path.join(f.root, 'doc/features/demo/context'), { recursive: true });
    fs.writeFileSync(path.join(f.root, 'doc/features/demo/context/facts.md'), ['---', YAML.stringify({ schema_version: '1.1', feature: 'demo', run_id: manifest.run_id,
      established_by: 'review', ready_to_produce: true, has_blocker_coverage_risk: false, source_code_paths: ['src/demo/value.ts'], key_inputs_read: ['src/demo/value.ts'],
      files_inspected_count: 1, searches_performed_estimate: 1, decisions_unlocked: ['verified existing behavior'], exploration_mode: 'sequential' }).trimEnd(), '---',
      '## Code Facts', '| 路径 | 事实 | 影响 |', '|---|---|---|', '| src/demo/value.ts | readable current input | verification |', ''].join('\n'));
    const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: manifest.run_id });
    const inputs = resolveCapabilityInputs({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', track: 'full', ...bridge }).inputs!;
    writePhaseEvidenceManifest(f.root, resolvePhaseEvidenceManifest({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', resolvedInputs: inputs, factsContext: bridge.factsContext }));
    const aggregate = loadPhaseEvidenceManifest(f.root, 'demo', 'review')!.manifest.aggregate_sha256;
    // 前提：带框架根重算是 fresh；按工程根推断则判 stale（这正是漏传框架根的后果）
    assert.equal(recomputePhaseEvidenceStaleness(f.root, 'demo', ['review'], { frameworkRoot })[0].verdict, 'fresh');
    assert.notEqual(recomputePhaseEvidenceStaleness(f.root, 'demo', ['review'])[0].verdict, 'fresh', '前提不成立：分开放布局下推断框架根也能重算出同一环境');
    const ref = { phase: 'review', evidence_manifest_aggregate: aggregate };
    // ① 后继出生的复用核验（resolveWithPriorEvidence 经 collectResolvedScopeFacts）
    const facts = collectResolvedScopeFacts({ request: { completion_target: 'feature', requested_results: ['delivery'], requested_phases: ['review'] },
      facts: [{ id: 'review:result', kind: 'review-result', applicability: 'required', reason: 'reviewed', basis: [], satisfied_by: [ref] }], contract_fingerprints: [] },
      { projectRoot: f.root, feature: 'demo', frameworkRoot });
    assert(facts.satisfied_by.length === 1 && facts.satisfied_by[0].ok, `合法阶段证据须可复用：${JSON.stringify(facts.satisfied_by)}`);
    // ② 完成检查（collectCleanPassIssues → 范围证据核验）
    const scope = { schema_version: '1.0' as const, completion_target: 'feature' as const, requested_results: ['delivery'], phase_chain: [], reused_phases: [], unresolved: [],
      policy_fingerprint: '0'.repeat(64), obligations: [{ id: 'review:result', kind: 'review-result', owner_phase: 'review', applicability: 'required' as const, reason: 'reviewed', basis: [], satisfied_by: [ref] }] };
    const scopeIssues = collectCleanPassIssues({ projectRoot: f.root, feature: 'demo', chain: ['review'], executionScope: scope as ExecutionScope, frameworkRoot })
      .filter(issue => issue.condition === 'execution_scope' && /reused evidence/.test(issue.detail));
    assert.deepStrictEqual(scopeIssues, [], '完成检查把合法复用判成失效');
  } },
  { name: 'D0.2 the candidate proves which requirement it was computed for, and a fork or a deleted binding is refused', run(f) {
    // provenance 不是「缺产物时才有」：**任何**候选都带需求绑定，冻结时与本次 --requirement
    // 重解析比对。有 contracts / acceptance 的正常 feature 同样适用。
    const requirement = '把 value 改成 42 并交付';
    const prepared = prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['coding'], requirement, overwrite: true,
      impact: { userVisibleBehaviorChange: false, reason: '仅内部取值变化', basisPaths: ['src/demo/value.ts'] },
    });
    const provenance = prepared.candidate.request.requirement_basis;
    assert(provenance && provenance.source.kind === 'derive' && provenance.source.provider_id === 'derive.requirement', JSON.stringify(provenance));
    assert(prepared.candidate.facts.some(fact => fact.kind === 'design-context' && fact.applicability === 'required'), '前提：本 feature 有设计与验收产物');
    const workflow12 = resolveWorkflowSpec(f.root, { frameworkRoot });
    // 同一句需求 → 冻结通过
    assert(resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement));
    // 换一句需求 → 需求绑定重解析失败，stale 拒绝（不静默换需求继续）
    assert.throws(() => resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, '改成 43'), /stale/, '换需求后仍然冻结通过了');
    // 删掉绑定 → fail-closed（手写候选不予放行）
    const declPath = featureTrackDeclPath(f.root, 'demo');
    const doc = YAML.parse(fs.readFileSync(declPath, 'utf8'));
    delete doc.execution_scope.request.requirement_basis;
    fs.writeFileSync(declPath, YAML.stringify(doc));
    assert.throws(() => resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement), /requirement_basis/, '删掉 provenance 绑定后仍然冻结通过了');
    // 换成一条自己捏的绑定 → 同样走既有 verifyBasisBinding 判 stale
    doc.execution_scope.request.requirement_basis = { ...provenance, content_fingerprint: '0'.repeat(64) };
    fs.writeFileSync(declPath, YAML.stringify(doc));
    assert.throws(() => resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement), /stale/, '替换 provenance 绑定后仍然冻结通过了');
    // 换成**同一 feature 的另一条合法绑定**（contracts@1）——它自己能重解析成功，所以只核
    // 「绑定还成立吗」会放行，等于 provenance 被绕过。必须按形态先判掉。
    const design = prepared.candidate.facts.find(fact => fact.kind === 'design-context')!.basis[0];
    assert(design && design.input_id === 'contracts', JSON.stringify(design));
    doc.execution_scope.request.requirement_basis = design;
    fs.writeFileSync(declPath, YAML.stringify(doc));
    assert.throws(() => resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement),
      /derive\.requirement/, '用合法的 contracts 绑定冒充需求 provenance 后仍然冻结通过了');
    // 同一条替换在**换需求**时也照样拒（不是靠内容比对偶然挡住的）
    assert.throws(() => resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, '改成 43'), /derive\.requirement/);
  } },
  { name: '8a valid design with no file predictions still supplies a sourced implementation duty', run(f) {
    const contractsPath = path.join(f.root, 'doc/features/demo/contracts.yaml');
    const contracts = YAML.parse(fs.readFileSync(contractsPath, 'utf8'));
    contracts.files = [];
    fs.writeFileSync(contractsPath, YAML.stringify(contracts));
    const prepare = (phases: string[]) => prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: phases,
      requirement: '把 value 改成 42', overwrite: true,
    });
    for (const phases of [['plan','coding'], ['coding']]) {
      const prepared = prepare(phases);
      const design = prepared.candidate.facts.find(fact => fact.kind === 'design-context')!;
      assert.equal(design.applicability, 'required', JSON.stringify(design));
      const implementation = prepared.candidate.facts.find(fact => fact.kind === 'implementation');
      assert(implementation?.basis.some(binding => binding.input_id === 'contracts'), 'empty initial targets still bind the actual design');
      assert(prepared.scope.phase_chain.includes('coding'), JSON.stringify(prepared.scope.phase_chain));
    }
    fs.rmSync(contractsPath);
    assert.throws(() => prepare(['coding']), /跳过设计阶段/, 'no valid design remains distinct from no file forecast');
  } },
  { name: 'D0.2 a hand-written definition gap is recomputed from its sources, not believed', run(f) {
    // 第六轮阻断：手写一条 `acceptance-context: unknown` 就能伪造缺口，把 §4.1.3 子情形 (a)
    // 的 fail-closed 顶掉。D0.1「不采信自报」扩到两个定义类 kind——冻结时按来源重算。
    const requirement = '把 value 改成 42 并交付';
    const contractsPath = path.join(f.root, 'doc/features/demo/contracts.yaml');
    const contracts = YAML.parse(fs.readFileSync(contractsPath, 'utf8'));
    contracts.files = [];
    fs.writeFileSync(contractsPath, YAML.stringify(contracts));
    // 先按机器口径生成一份合法候选（请求跳过设计阶段会被生成期拒，所以带上 plan）
    prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['plan', 'coding'], requirement, overwrite: true,
    });
    const declPath = featureTrackDeclPath(f.root, 'demo');
    const doc = YAML.parse(fs.readFileSync(declPath, 'utf8'));
    const workflow12 = resolveWorkflowSpec(f.root, { frameworkRoot });
    // 前提：本 feature 的 acceptance.yaml **确实存在且合法**
    assert(fs.existsSync(path.join(f.root, 'doc/features/demo/acceptance.yaml')), '前提：验收产物在场');
    const accepted = doc.execution_scope.facts.find((fact: { kind: string }) => fact.kind === 'acceptance-context');
    assert.equal(accepted.applicability, 'required', JSON.stringify(accepted));
    // 手改：把它篡改成 unknown（伪造一条 spec 的定义缺口），并补一份完整 impact + 只请求 coding
    accepted.applicability = 'unknown';
    accepted.reason = '手写的假缺口';
    delete accepted.satisfied_by;
    doc.execution_scope.facts = doc.execution_scope.facts.filter((fact: { kind: string }) => fact.kind !== 'design-context');
    doc.execution_scope.request.requested_phases = ['coding'];
    doc.execution_scope.request.impact = { user_visible_behavior_change: false, reason: '仅内部取值变化',
      basis: [accepted.basis[0]] };
    fs.writeFileSync(declPath, YAML.stringify(doc));
    // 重算把它打回 required → 没有缺口 → (a) 照常触发
    assert.throws(() => resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement),
      /范围未声明可核验的写集/, '手写的假缺口顶掉了 (a) 的 fail-closed');
    // 反向边界：验收**确实不存在**时，重算结果与「写着 unknown」一致，照常进 definition-gap
    // （重算只改 applicability，不会把真缺口也抹平）。
    fs.rmSync(path.join(f.root, 'doc/features/demo/acceptance.yaml'), { force: true });
    const regenerated = prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['plan', 'coding'], requirement, overwrite: true,
    });
    assert.equal(regenerated.candidate.facts.find(fact => fact.kind === 'acceptance-context')!.applicability, 'unknown');
    const scope = resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement)!;
    const gap = scope.obligations.find(o => o.kind === 'acceptance-context')!;
    assert.equal(gap.applicability, 'unknown', JSON.stringify(gap));
    assert(scope.unresolved.some(item => item.obligation_id === gap.id), JSON.stringify(scope.unresolved));
  } },
  { name: 'D0.2 the R3 design-fact proposal recomputes its definition duties too', run(f) {
    // 第七轮阻断 2 的另一半：R3（设计事实提案）同样在**提案副本**上按来源重算，
    // 否则冻结范围里那条 unknown 会被原样搬进提案，继续伪装成缺口。
    const workflow = resolveWorkflowSpec(f.root, { frameworkRoot });
    const options = { projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', track: 'full' as const,
      requirement: 'make value 42', testTargets: ['src/demo/value.ts'],
      inputContext: { schema_version: '1.1' as const, subject: { feature: 'demo' }, obligations: {}, required_outputs: [] } };
    const initial = resolveCapabilityInputs(options);
    const bound = (id: string) => { const value = initial.inputs!.values[id]; assert(value.state === 'resolved', id); return value.binding; };
    // 冻结一个**带 unknown 验收责任**的范围（验收产物其实在场且合法）
    const scopeInput: ExecutionScopeInput = { request: { completion_target: 'feature', requested_results: ['delivery'], requested_phases: ['coding'],
      impact: { user_visible_behavior_change: false, reason: 'fixture: unit verification only', basis: [bound('codebase')] } }, facts: [
      { id: 'implementation', kind: 'implementation', applicability: 'required', reason: 'authorized change', basis: [bound('codebase')] },
      { id: 'acceptance', kind: 'acceptance-context', applicability: 'unknown', reason: '手写的假缺口', basis: [bound('acceptance')] },
    ], contract_fingerprints: [] };
    const frozen = resolveExecutionScope(scopeInput, workflow, readScopeAcceptance(f.root, scopeInput, { feature: 'demo', frameworkRoot }),
      collectResolvedScopeFacts(scopeInput, { projectRoot: f.root, feature: 'demo', frameworkRoot, requirement: options.requirement }));
    assert(frozen.unresolved.some(gap => gap.obligation_id === 'acceptance'), JSON.stringify(frozen.unresolved));
    const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'p4-r3', requirement: options.requirement, execution_scope: frozen,
      chain_override: frozen.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: f.root });
    createGoalRun({ frameworkRoot: frameworkRoot, projectRoot: f.root, manifest, chain: frozen.phase_chain });
    // 出生范围里**没有**设计绑定（plan 本轮才产出设计内容）——这正是 R3 会发起提案的形态。
    // R3 的承载阶段是**产出设计**的阶段（plan）：coding 的 contracts 是 run-bound 快照，
    // 改动后直接判 stale，根本走不到提案这一步。
    const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'plan', featuresDir: 'doc/features', goalRunId: 'p4-r3' });
    const resolved = resolveCapabilityInputs({ ...options, ...bridge, phase: 'plan' });
    const loader = new SpecLoader(f.root, undefined, undefined, frameworkRoot);
    const ctx = { subject: 'feature', projectRoot: f.root, frameworkRoot, frameworkRel: '', harnessRoot: path.join(frameworkRoot, 'harness'),
      feature: 'demo', phase: 'plan', phaseRule: loader.loadPhaseRule('plan'), featureSpec: loader.loadFeatureSpec('demo', resolved.inputs),
      resolvedInputs: resolved.inputs, factsContext: bridge.factsContext,
      resolvedProfile: { name: 'p4-test', profileDir: f.profileDir, yaml: {} as never, phasesDisabled: new Set(), capabilities: {}, personalPrerequisites: {} } } as unknown as CheckContext;
    const results = designScopeRevisionChecks(ctx, []);
    assert.equal(results.length, 1, JSON.stringify(results));
    const proposal = results[0].scope_revision_input as ExecutionScopeInput;
    const acceptance = proposal.facts.find(fact => fact.kind === 'acceptance-context')!;
    assert.equal(acceptance.applicability, 'required', JSON.stringify(acceptance));
    // basis 被换成机器解析出来的验收绑定（结论的来源必须是机器算的那一条）
    assert.equal(acceptance.basis.length, 1);
    assert.equal(acceptance.basis[0].input_id, 'acceptance');
    assert.equal(acceptance.basis[0].source.kind, 'artifact');
  } },
  { name: 'D0.2 both definition kinds are recomputed, and a foreign binding does not survive as their source', run(f) {
    // 必修 2：第六轮用例只覆盖了 acceptance-context。design-context 的分支、以及
    // 「把 basis 换成另一条合法绑定」都必须各自有断言。
    const requirement = '把 value 改成 42 并交付';
    prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['plan', 'coding'], requirement, overwrite: true,
    });
    const declPath = featureTrackDeclPath(f.root, 'demo');
    const doc = YAML.parse(fs.readFileSync(declPath, 'utf8'));
    const design = doc.execution_scope.facts.find((fact: { kind: string }) => fact.kind === 'design-context');
    const acceptance = doc.execution_scope.facts.find((fact: { kind: string }) => fact.kind === 'acceptance-context');
    assert(design && acceptance, JSON.stringify(doc.execution_scope.facts));
    // 两条都手改成 unknown，并把 basis 换成**对方**那条合法绑定（绑定本身能重解析成功）
    const acceptanceBinding = acceptance.basis[0];
    const contractsBinding = design.basis[0];
    for (const [fact, foreign] of [[design, acceptanceBinding], [acceptance, contractsBinding]] as const) {
      fact.applicability = 'unknown';
      fact.reason = '手写的假缺口';
      fact.basis = [foreign];
      fact.satisfied_by = [foreign];
    }
    fs.writeFileSync(declPath, YAML.stringify(doc));
    const workflow12 = resolveWorkflowSpec(f.root, { frameworkRoot });
    const scope = resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement)!;
    for (const [kind, inputId] of [['design-context', 'contracts'], ['acceptance-context', 'acceptance']] as const) {
      const obligation = scope.obligations.find(o => o.kind === kind)!;
      assert.equal(obligation.applicability, 'required', kind + ': ' + JSON.stringify(obligation));
      assert.equal(obligation.basis.length, 1, kind);
      assert.equal(obligation.basis[0].input_id, inputId, kind + ' 的来源没有被换回机器绑定：' + JSON.stringify(obligation.basis[0]));
      assert(!scope.unresolved.some(gap => gap.obligation_id === obligation.id), kind + ' 仍被当成缺口');
    }
  } },
  { name: 'D0.2 an unavailable definition source always drops its satisfaction proof', run(f) {
    // 必修 1：候选**已经**写成 unknown 却还留着 satisfied_by 时，那份「证明」同样是自报，
    // 必须无条件清掉——否则下游会读成「缺口已被满足」。
    const requirement = '把 value 改成 42 并交付';
    prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['plan', 'coding'], requirement, overwrite: true,
    });
    const declPath = featureTrackDeclPath(f.root, 'demo');
    const doc = YAML.parse(fs.readFileSync(declPath, 'utf8'));
    const acceptance = doc.execution_scope.facts.find((fact: { kind: string }) => fact.kind === 'acceptance-context');
    const proof = acceptance.basis[0];
    fs.rmSync(path.join(f.root, 'doc/features/demo/acceptance.yaml'), { force: true });
    // 来源确实没了，但候选自己写着 unknown + 一份满足证明
    acceptance.applicability = 'unknown';
    acceptance.basis = [doc.execution_scope.request.requirement_basis];
    acceptance.satisfied_by = [proof];
    fs.writeFileSync(declPath, YAML.stringify(doc));
    const workflow12 = resolveWorkflowSpec(f.root, { frameworkRoot });
    const scope = resolveFeatureExecutionScope(f.root, 'demo', workflow12, frameworkRoot, requirement)!;
    const obligation = scope.obligations.find(o => o.kind === 'acceptance-context')!;
    assert.equal(obligation.applicability, 'unknown', JSON.stringify(obligation));
    assert(!obligation.satisfied_by?.length, '残留的满足证明没有被清掉：' + JSON.stringify(obligation.satisfied_by));
    assert(scope.unresolved.some(gap => gap.obligation_id === obligation.id), JSON.stringify(scope.unresolved));
  } },
  { name: 'D0.2 on a revision proposal an unavailable source drops the proof but never invents a gap', run(f) {
    // 第八轮阻断 1 的回归：修订路径（onlyTighten）上**来源不可用**时——
    // ① `satisfied_by` 必须被清掉（留着会让下游读成「责任已兑现」而跳过责任阶段）；
    // ② `applicability` 保持 `required`、**不降级**（降级是出生路径的事，见第七轮）；
    // ③ 于是责任阶段回到链上。
    const workflow = resolveWorkflowSpec(f.root, { frameworkRoot });
    const options = { projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'coding', track: 'full' as const,
      requirement: 'make value 42', testTargets: ['src/demo/value.ts'],
      inputContext: { schema_version: '1.1' as const, subject: { feature: 'demo' }, obligations: {}, required_outputs: [] } };
    const initial = resolveCapabilityInputs(options);
    const bound = (id: string) => { const value = initial.inputs!.values[id]; assert(value.state === 'resolved', id); return value.binding; };
    const proposal: ExecutionScopeInput = { request: { completion_target: 'feature', requested_results: ['delivery'], requested_phases: ['coding'],
      impact: { user_visible_behavior_change: false, reason: 'fixture: unit verification only', basis: [bound('codebase')] } }, facts: [
      { id: 'implementation', kind: 'implementation', applicability: 'required', reason: 'authorized change', basis: [bound('codebase')] },
      { id: 'design', kind: 'design-context', applicability: 'required', reason: 'approved contract', basis: [bound('contracts')], satisfied_by: [bound('contracts')] },
      { id: 'acceptance', kind: 'acceptance-context', applicability: 'required', reason: 'approved behavior', basis: [bound('acceptance')], satisfied_by: [bound('acceptance')] },
    ], contract_fingerprints: [] };
    // 让验收来源真的不可用
    fs.rmSync(path.join(f.root, 'doc/features/demo/acceptance.yaml'), { force: true });
    recomputeDefinitionFacts(proposal, { projectRoot: f.root, frameworkRoot, feature: 'demo' }, workflow, true);
    const acceptance = proposal.facts.find(fact => fact.kind === 'acceptance-context')!;
    assert.equal(acceptance.applicability, 'required', '修订路径不得按独立探针降级：' + JSON.stringify(acceptance));
    assert(!acceptance.satisfied_by?.length, '来源不可用却留着满足证明：' + JSON.stringify(acceptance.satisfied_by));
    // 设计来源仍在 → 保持 required，且它的满足证明不受影响
    const design = proposal.facts.find(fact => fact.kind === 'design-context')!;
    assert.equal(design.applicability, 'required');
    assert.equal(design.satisfied_by?.length, 1, JSON.stringify(design.satisfied_by));
    // ③ 的后果由 resolver 的既有规则承担：`required` 且无满足证明的义务必须由 owner 执行。
    // 这里不再往下跑一次 `resolveExecutionScope`——删掉产物本身会让那条 artifact 绑定按
    // 「依据存在性变化」正确判 stale（那是另一条护栏），会盖掉本用例要锁的判据。
    assert.equal(acceptance.kind, 'acceptance-context');
  } },
  { name: 'D0.2 a design-bearing request without design or acceptance still lands on the investigating phases', run(f) {
    // 建议 1 的精确边界：requested_phases 只有 [plan, coding]（连 spec 都没点名），
    // 且 contracts / acceptance 都不存在 → 仍然落在调查阶段，coding 挂 needed_by。
    fs.rmSync(path.join(f.root, 'doc/features/demo/contracts.yaml'), { force: true });
    fs.rmSync(path.join(f.root, 'doc/features/demo/acceptance.yaml'), { force: true });
    const prepared = prepareFeatureScopeCandidate({
      projectRoot: f.root, frameworkRoot, feature: 'demo', completionTarget: 'feature',
      requestedResults: ['value is 42'], requestedPhases: ['plan', 'coding'],
      requirement: '把 value 改成 42', overwrite: true,
    });
    assert.deepStrictEqual(prepared.scope.phase_chain, ['spec', 'plan']);
    assert(prepared.scope.unresolved.some(gap => gap.needed_by.includes('coding')), JSON.stringify(prepared.scope.unresolved));
  } },
  { name: 'combined review reads typed design and rejects missing required comparisons', async run(f) {
    const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: f.root, frameworkRoot, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: f.manifest.run_id });
    const ctx = f.context('review');
    // Existing first-phase facts are exercised above; this check isolates the review consumer.
    ctx.factsContext = { ...bridge.factsContext!, first_phase: 'review' };
    f.write('doc/features/demo/review/review-report.md', '# Review\n## 审查范围\n模块 demo，文件 src/demo/value.ts\n## 审查方法\n对照绑定契约与验收\n## 问题清单\n无问题\n## 问题统计\nBLOCKER: 0\nMAJOR: 0\nMINOR: 0\n## 修复建议\n无\n## 结论\n**审查结论**: 通过\n');
    const checks = await review.check(ctx);
    assert.equal(checks.find(check => check.id === 'review_scope_to_design')?.status, 'PASS');
    const incomplete = { ...ctx, resolvedInputs: { ...ctx.resolvedInputs!, values: { ...ctx.resolvedInputs!.values, contracts: { state: 'absent' as const, attempts: [], detail: 'missing required contract' } } } };
    assert((await review.check(incomplete)).some(check => check.id === 'review_required_design' && check.status === 'SKIP'
      && check.failure_kind === 'capability_missing'), 'missing design remains an explicit required execution gap');
  } },
];

export async function runAll(): Promise<UnitCaseResult[]> {
  const results: UnitCaseResult[] = [];
  const prior = process.env.MAISON_GOAL_RUN_ID;
  for (const test of cases) {
    const endUnitCase = beginUnitCase(test.name);
    if (!endUnitCase) continue;
    let f: ReturnType<typeof fixture> | undefined;
    try {
      try { f = fixture(test.newFile, test.baselineTest, test.extraContractFiles, test.requirement, test.materializedAdapter); process.env.MAISON_GOAL_RUN_ID = f.manifest.run_id; await test.run(f); results.push({ name: test.name, ok: true }); }
      catch (error) { results.push({ name: test.name, ok: false, error: (error as Error).stack ?? String(error) }); }
      finally { if (prior === undefined) delete process.env.MAISON_GOAL_RUN_ID; else process.env.MAISON_GOAL_RUN_ID = prior; clearFrameworkConfigCache(); if (f) fs.rmSync(f.root, { recursive: true, force: true }); }
    } finally { endUnitCase(); }
  }
  return results;
}
