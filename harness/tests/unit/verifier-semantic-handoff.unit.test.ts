import { runUnitCases } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featurePhaseReportsDir, loadFrameworkConfig, relFeaturesDir } from '../../config';
import { assembleVerifierPhasePrompt, writeRunSummaryBase } from '../../harness-runner';
import { loadResolvedProfile } from '../../profile-loader';
import { resolveWorkflowSpec } from '../../workflow-loader';
import { readVerifierSemanticIssues, phaseIssuesForVerifierSubject, verifiedPhaseRepairIssues, verifiedPhaseDesignFindings, readVerifiedPhaseDesignFindings, projectDesignFindingsIntoSummary, findUnreadableDiagnosisChecks } from '../../scripts/utils/repair-candidates';
import { buildVerifierMaterialView, collectTestStrengthContext, verifierMaterialFileMatchesCurrent } from '../../scripts/utils/verifier-material';
import { resolveCapabilityInputs } from '../../scripts/utils/capability-resolution';
import { resolveFeaturePhaseCapabilityInput } from '../../scripts/utils/capability-resolution-entry-input';
import { evidenceEntryMatchesCurrentFile, IDENTITY_NEUTRAL_EVIDENCE } from '../../scripts/utils/phase-evidence-manifest';
import type { HarnessRunSummary } from '../../scripts/utils/types';
import { issueFixtureVerifierMaterial, publishFixtureVerifierEvidence } from '../utils/verifier-evidence-fixture';
import { loadVerifierEvidenceForSubject, verifierReportItemGaps, verdictReportTextWithOriginals } from '../../scripts/utils/verifier-evidence';
import { evaluateAcceptanceFlowStructure } from '../../scripts/utils/p0-semantic-gates';
import { canProduceVerifierRequest } from '../../scripts/utils/verifier-plan';
import { materializeBlueprintSkillInputs } from '../../scripts/utils/blueprint-skill-projection';
import { resolveBlueprintTarget } from '../../scripts/utils/blueprint-addressing';
import { deriveChangeUnitFeatureId, asChangeUnitArtifact } from '../../scripts/utils/change-unit-path';
import type { ChangeUnitArtifact } from '../../scripts/utils/change-unit-model';
import { prepareChangeUnitScopeInput, prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { ensureFeatureExecutionScopeFrozen } from '../../scripts/utils/feature-execution-scope';
import { buildGoalManifestFromInput } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { generateScriptReport } from '../../scripts/utils/report-generator';
import { finalizePhaseClosure } from '../../scripts/utils/phase-closure-finalizer';
import { hasChangedVerifierMaterialInputs, readCurrentDispositionInput } from '../../scripts/utils/verify-feature-completion';
import { fixture as ledgerFixture } from './blueprint-skill-projection.unit.test';

const frameworkRoot = path.resolve(__dirname, '../../..');
const source = path.join(__dirname, '../fixtures/host-recovery-history/20261023/20261023T044016Z-fe4512/project');
const historicalFeature = deriveChangeUnitFeatureId('bc-openCard-2', 'bank-card-opening-flow');
const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
const featureDir = 'doc/features/ledger-app-blueprint/ledger-refresh';
const blueprint = 'doc/features/ledger-app-blueprint/blueprint/component-blueprint.yaml';
const acceptance = featureDir + '/acceptance.yaml';
const contracts = featureDir + '/contracts.yaml';
const planFile = featureDir + '/plan/plan.md';
const requirementFile = 'requirements/ledger.md';

function prepareLedgerScope(root: string, fixture: ReturnType<typeof ledgerFixture>, phase: 'spec' | 'plan') {
  const requirement = fs.readFileSync(path.join(root, requirementFile), 'utf8');
  const changeUnit = asChangeUnitArtifact(YAML.parse(fs.readFileSync(fixture.cuFile, 'utf8')));
  return { requirement, ...prepareFeatureScopeCandidate(prepareChangeUnitScopeInput({ projectRoot: root, frameworkRoot, changeUnit,
    requirement, requirementSourceFiles: [requirementFile], requestedResults: ['refreshed ledger'], requestedPhases: [phase] })) };
}

function phaseInputs(projectRoot: string, phase: 'spec' | 'plan', goalRunId?: string) {
  const input = { projectRoot, frameworkRoot, feature, phase, goalRunId };
  const entry = resolveFeaturePhaseCapabilityInput({ ...input, featuresDir: relFeaturesDir(projectRoot) }, resolveWorkflowSpec(projectRoot, { frameworkRoot }));
  const resolvedInputs = resolveCapabilityInputs({ ...input, track: 'full', ...entry }).inputs;
  assert(resolvedInputs);
  return { resolvedInputs, factsContext: entry.factsContext };
}

function historicalFinding(): string {
  const directory = featurePhaseReportsDir(source, historicalFeature, 'plan', frameworkRoot);
  return fs.readFileSync(path.join(directory, fs.readdirSync(directory).find(file => file.startsWith('verifier.report.') && file.endsWith('.md'))!), 'utf8');
}

function currentFinding(root: string, mutate?: (finding: Record<string, unknown>) => void) {
  const reports = featurePhaseReportsDir(root, feature, 'plan', frameworkRoot);
  const acceptanceLine = fs.readFileSync(path.join(root, acceptance), 'utf8').split('\n').findIndex(line => /id:\s*AC-1\b/.test(line)) + 1;
  const gateLine = fs.readFileSync(path.join(root, contracts), 'utf8').split('\n').findIndex(line => /predicate_id:\s*refresh-behavior\b/.test(line)) + 1;
  assert(acceptanceLine > 0 && gateLine > 0, '当前验收与施工契约应有实际定位');
  const finding = {
    id: 'reference_crosscheck', status: 'FAIL', severity: 'MAJOR',
    acceptance_ids: ['AC-1'], affected_files: [blueprint, featureDir + '/change-unit.yaml'],
    details: `\`${acceptance}:${acceptanceLine}\`；\`${contracts}:${gateLine}\`；\`${planFile}:3\`：施工只观察刷新通知，缺少从持久层读回新余额的断言。`,
    suggestion: '原设计补齐余额读回的可观察通道，CU 明确原生产调用和验证责任。',
  };
  mutate?.(finding);
  const report = { verification_result: { phase: 'plan', feature, checks: [finding],
    summary: { total: 1, pass: 0, fail: 1, warn: 0, blockers: 0, verdict: 'PASS' } } };
  return { reports, report: '```yaml\n' + YAML.stringify(report) + '```\n' };
}

function confirm(root: string, report: string, verdict = 'confirmed') {
  const body = report + '\n```issue-verification\n' + YAML.stringify([{ issue: 'reference_crosscheck', verdict,
    repair_owner: 'external', evidence: 'component-blueprint.yaml 对本项少了持久余额读回的核实口径。' }]) + '```\n';
  const proposal = readVerifierSemanticIssues(root, feature, 'plan', body, '(current verifier)', frameworkRoot);
  assert(proposal?.rows.length);
  return { proposal: { ...proposal, signedIssueIds: proposal.rows.map(row => row.id) }, text: body };
}

const cases: Array<{ name: string; run(root: string, fixture: ReturnType<typeof ledgerFixture>): void }> = [
  { name: '7d9c2e41 reports without substantive findings do not read artifact context', run(root) {
    for (const checks of [[], [{ id: 'style', status: 'PASS', severity: 'MAJOR' }], [{ id: 'style', status: 'FAIL', severity: 'MAJOR', acceptance_ids: [] }]]) {
      const report = '```yaml\n' + YAML.stringify({ verification_result: { phase: 'plan', feature, checks } }) + '```\n';
      assert.equal(readVerifierSemanticIssues(path.join(root, 'absent-project'), feature, 'plan', report, '(current)', frameworkRoot), null,
        '无实质发现时不应进入不存在工程的配置/派生验收解析');
    }
  } },
  { name: '7d9c2e41 fe4512 PASS semantic finding reaches the current subject and original design owner', run(root, fixture) {
    const data = currentFinding(root);
    const original = historicalFinding();
    const parsed = YAML.parse(/```yaml\s*\n([\s\S]*?)```/.exec(original)![1]).verification_result;
    assert.equal(parsed.summary.verdict, 'PASS', '原件是总 PASS 内的真实 MAJOR FAIL');
    const originalFinding = parsed.checks.find((row: { id: string }) => row.id === 'reference_crosscheck');
    assert.equal(originalFinding?.status, 'FAIL');
    assert.equal(originalFinding?.severity, 'MAJOR');
    const legacy = readVerifierSemanticIssues(source, historicalFeature, 'plan', original, '(historical)', frameworkRoot);
    assert.equal(legacy?.rows.length, 0, '历史原件不被无核实升级为派活事实');
    assert(legacy?.diagnostics?.length && findUnreadableDiagnosisChecks('plan', original).length,
      '历史真实发现不能静默丢弃，须回原独立verifier补核');
    const { proposal, text } = confirm(root, data.report);
    prepareLedgerScope(root, fixture, 'plan');
    const frozen = ensureFeatureExecutionScopeFrozen({ projectRoot: root, frameworkRoot, feature });
    assert.equal(frozen.status, 'frozen', JSON.stringify(frozen.checks));
    const { resolvedInputs } = phaseInputs(root, 'plan');
    const material = buildVerifierMaterialView({ projectRoot: root, frameworkRoot, feature, phase: 'plan', gateFingerprint: null,
      phaseRuleText: '', templateText: '', checks: [], contextFiles: proposal.evidenceFiles, resolvedInputs });
    assert(!material.files.some(file => file.path.includes('verifier.report.')), '报告不能成为自身材料');
    const subject = issueFixtureVerifierMaterial(root, data.reports, material);
    const { mdPath } = publishFixtureVerifierEvidence({ projectRoot: root, reportsDir: data.reports, feature, phase: 'plan', subjectId: subject, reportText: text });
    const issues = phaseIssuesForVerifierSubject(root, feature, 'plan', subject, frameworkRoot);
    assert.equal(issues?.rows.length, 1, JSON.stringify({ issues, mismatches: proposal.evidenceFiles
      .filter(file => !verifierMaterialFileMatchesCurrent({ projectRoot: root, feature, material, file: file.label })).map(file => file.label) }));
    const findings = verifiedPhaseDesignFindings({ phaseIssues: issues, verifierReportText: fs.readFileSync(mdPath, 'utf8') });
    assert.equal(findings.length, 1);
    assert.deepEqual(findings[0].artifacts.sort(), [blueprint, featureDir + '/change-unit.yaml'].sort());
    const summary = { blockers: [], blocker_count: 0, verdict: 'PASS' } as unknown as HarnessRunSummary;
    projectDesignFindingsIntoSummary(summary, findings);
    assert.equal(summary.verdict, 'FAIL'); assert.equal(summary.completion_status, 'INCOMPLETE');
    assert.equal(summary.blockers[0].repair_owner, 'external');
    const materialEvidence = require('../../scripts/utils/verifier-material') as typeof import('../../scripts/utils/verifier-material');
    const originalConsumer = materialEvidence.verifierMaterialFileMatchesCurrent;
    try {
      materialEvidence.verifierMaterialFileMatchesCurrent = () => false;
      assert.equal(phaseIssuesForVerifierSubject(root, feature, 'plan', subject, frameworkRoot), null,
        '生产变异：关掉同版本材料摘要消费后，相同真实material必须抓住回归');
    } finally { materialEvidence.verifierMaterialFileMatchesCurrent = originalConsumer; }
    fs.appendFileSync(path.join(root, featureDir, 'acceptance.yaml'), '\n# formatting only\n');
    assert.equal(phaseIssuesForVerifierSubject(root, feature, 'plan', subject, frameworkRoot)?.rows.length, 1,
      '按既有摘要语义读取，纯注释不变成真实验收变化');
    const changed = YAML.parse(fs.readFileSync(path.join(root, featureDir, 'acceptance.yaml'), 'utf8'));
    changed.criteria[0].expected_result = 'changed actual acceptance result';
    fs.writeFileSync(path.join(root, featureDir, 'acceptance.yaml'), YAML.stringify(changed));
    assert.equal(phaseIssuesForVerifierSubject(root, feature, 'plan', subject, frameworkRoot), null,
      '材料变了，旧确认不能继续派修');
  } },
  { name: '7d9c2e41 optional MAJOR and unknown acceptance do not become mandatory repairs', run(root) {
    for (const acceptance of [[], ['AC-NOT-PRESENT']]) {
      const data = currentFinding(root, finding => { finding.acceptance_ids = acceptance; });
      const issues = readVerifierSemanticIssues(root, feature, 'plan', data.report, '(current)', frameworkRoot);
      assert.equal(issues?.rows.length ?? 0, 0);
      assert.equal(issues?.diagnostics?.length ?? 0, acceptance.length ? 1 : 0);
    }
  } },
  { name: 'a carried design finding keeps its own answer and cannot borrow one from another return', run(root) {
    const data = currentFinding(root);
    const { proposal, text } = confirm(root, data.report);
    const phase = 'plan';
    const input = { projectRoot: root, frameworkRoot, feature, phase };
    const material = buildVerifierMaterialView({ ...input, gateFingerprint: null, phaseRuleText: '', templateText: '', checks: [], contextFiles: proposal.evidenceFiles });
    const old = issueFixtureVerifierMaterial(root, data.reports, material);
    const currentSubject = issueFixtureVerifierMaterial(root, data.reports, material, 'ai-prompt-current.md');
    const table = '| id | status | severity | 证据 |\n|---|---|---|---|\n';
    const previous = publishFixtureVerifierEvidence({ ...input, reportsDir: data.reports, subjectId: old,
      reportText: table + '| reference_crosscheck | FAIL | MAJOR | 账目刷新缺可观测持久结果 |\n' + text });
    const original = path.relative(root, previous.mdPath).replace(/\\/g, '/');
    const marked = table + `| reference_crosscheck | FAIL | MAJOR | [原核验](<${original}#L3>) |\n`;
    const inspect = (reportText: string) => {
      publishFixtureVerifierEvidence({ ...input, reportsDir: data.reports, subjectId: currentSubject, reportText });
      const loaded = loadVerifierEvidenceForSubject(root, feature, phase, currentSubject, input);
      assert(loaded.ok);
      const body = verdictReportTextWithOriginals({ ...input, currentSubject }, loaded.evidence);
      const issues = phaseIssuesForVerifierSubject(root, feature, phase, currentSubject, frameworkRoot);
      return { candidates: verifiedPhaseRepairIssues({ phaseIssues: issues, verifierReportText: body }),
        gaps: verifierReportItemGaps({ ...input, currentSubject, templateText: '- reference_crosscheck' }, loaded.evidence) };
    };
    assert.equal(inspect(marked).candidates.length, 1, 'the unchanged original contributes its paired issue and answer');
    const alteredDetails = currentFinding(root, finding => { finding.suggestion = '核对另一项账目恢复后的清理边界。'; }).report;
    const newProblemOldAnswer = inspect(marked + alteredDetails);
    assert.equal(newProblemOldAnswer.candidates.length, 0, 'a locally defined question cannot attach a prior same-ID answer');
    const oldProblemNewAnswer = inspect(marked + text.slice(text.indexOf('```issue-verification')));
    assert.equal(oldProblemNewAnswer.candidates.length, 0, 'a new answer cannot attach to an imported same-ID question');
    assert(oldProblemNewAnswer.gaps.some(gap => /不同交回/.test(gap)));
  } },
  { name: '3bc1f4ed spec reports an unobservable acceptance result through the existing verified design-authority route', run(root, fixture) {
    const file = path.join(root, acceptance);
    fs.unlinkSync(file);
    const design = YAML.parse(fs.readFileSync(fixture.blueprintFile, 'utf8'));
    const unit: ChangeUnitArtifact = YAML.parse(fs.readFileSync(fixture.cuFile, 'utf8'));
    const target = resolveBlueprintTarget(design, unit.design_refs[0].target);
    const criterion = (target.acceptance as { criteria: Array<Record<string, unknown>> }).criteria[0];
    const requirement = 'requirements/ledger.md';
    const snippet = fs.readFileSync(path.join(root, requirement), 'utf8').trim().split('\n').at(-1)!;
    Object.assign(criterion, { ut_layer: 'both', device_focus: '新增后显示记账结果', linked_flow: 'ledger-refresh',
      requirement_ref: { source_path: requirement, snippet },
      checkpoint: { pre_screen: 'entry', action: { type: 'tap', target_element_id: 'save_entry' },
        post_screen: 'ledger', required_element_ids: ['ledger_total'] } });
    fs.writeFileSync(fixture.blueprintFile, YAML.stringify(design));
    fixture.bind();
    materializeBlueprintSkillInputs(root, feature, frameworkRoot, undefined, 'spec');
    const authored = YAML.parse(fs.readFileSync(file, 'utf8'));
    assert.match(authored.source, /^derive\.blueprint-acceptance:sha256:[a-f0-9]{64}:sha256:[a-f0-9]{64}$/);
    assert.equal(evaluateAcceptanceFlowStructure(root, feature)[0].status, 'PASS');
    prepareLedgerScope(root, fixture, 'spec');
    const frozen = ensureFeatureExecutionScopeFrozen({ projectRoot: root, frameworkRoot, feature });
    assert.equal(frozen.status, 'frozen', JSON.stringify(frozen.checks));
    delete authored.criteria.find((row: { id: string }) => row.id === 'AC-1').checkpoint;
    fs.writeFileSync(file, YAML.stringify(authored));
    const [structure] = evaluateAcceptanceFlowStructure(root, feature);
    assert.equal(structure.status, 'FAIL');
    assert.match(structure.details ?? '', /AC-1/);
    const eligibility = canProduceVerifierRequest({ planMode: 'enabled', phase: 'spec', scriptVerdict: 'FAIL', checks: [structure],
      reportValidity: 'PASS', hasBlockedCapability: false });
    assert.equal(eligibility.kind, 'repair_diagnosis');
    const original = fs.readFileSync(path.join(root, blueprint), 'utf8');
    const line = original.split('\n').findIndex(row => /id:\s*AC-1\b/.test(row)) + 1;
    assert(line > 0);
    const report = '```yaml\n' + YAML.stringify({ verification_result: { phase: 'spec', feature, checks: [{
      id: 'acceptance_testable', status: 'FAIL', severity: 'BLOCKER', acceptance_ids: ['AC-1'],
      affected_files: [blueprint, acceptance],
      details: '`' + blueprint + ':' + line + '`：结果页显示账目不证明仓库能读回实际新余额。',
      suggestion: '设计 owner 保留原结果，交能查询实际记录的应用内测试；界面结果保留设备断言。',
    }] } }) + '```\n';
    const proposal = readVerifierSemanticIssues(root, feature, 'spec', report, '(spec verifier)', frameworkRoot);
    assert.equal(proposal?.rows.length, 1);
    const body = (owner: string) => report + '\n```issue-verification\n' + YAML.stringify([{
      issue: 'acceptance_testable', verdict: 'confirmed', repair_owner: owner,
      evidence: 'component-blueprint.yaml acceptance.yaml 核对后发现读取的界面状态不足以观测存下来的记录。',
    }]) + '```\n';
    const reports = featurePhaseReportsDir(root, feature, 'spec', frameworkRoot);
    fs.mkdirSync(reports, { recursive: true });
    fs.writeFileSync(path.join(reports, 'summary.json'), JSON.stringify({ report_validity: 'PASS' }));
    const material = buildVerifierMaterialView({ projectRoot: root, frameworkRoot, feature, phase: 'spec', gateFingerprint: null,
      phaseRuleText: '', templateText: '', checks: [], contextFiles: proposal!.evidenceFiles, ...phaseInputs(root, 'spec') });
    const subject = issueFixtureVerifierMaterial(root, reports, material);
    const publish = (owner: string) => publishFixtureVerifierEvidence({ projectRoot: root, reportsDir: reports, feature,
      phase: 'spec', subjectId: subject, verdict: 'FAIL', reportText: body(owner) });
    publish('spec');
    assert.deepEqual(readVerifiedPhaseDesignFindings(root, frameworkRoot, feature, 'spec'), []);
    publish('external');
    const findings = readVerifiedPhaseDesignFindings(root, frameworkRoot, feature, 'spec');
    assert.equal(findings.length, 1);
    assert.equal(findings[0].check, 'spec:acceptance_testable');
    assert.deepEqual(findings[0].artifacts, [blueprint]);
    const summary = { blockers: [], blocker_count: 0, verdict: 'PASS' } as unknown as HarnessRunSummary;
    projectDesignFindingsIntoSummary(summary, findings);
    assert.equal(summary.blockers[0].repair_owner, 'external');
  } },
  { name: '8c19f4a2 a signed CU Spec finding reaches the design owner after construction', run(root, fixture) {
    const phase = 'spec', runId = 'cu-spec-handoff';
    const input = { projectRoot: root, frameworkRoot, feature, phase, runId } as const;
    const prepared = prepareLedgerScope(root, fixture, phase);
    const manifest = buildGoalManifestFromInput({ feature, run_id: runId, requirement: prepared.requirement,
      requirement_source_files: [requirementFile], execution_scope: prepared.scope, chain_override: prepared.scope.phase_chain }, { projectRoot: root });
    createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: prepared.scope.phase_chain, resolveHead: () => 'f'.repeat(40) });

    const implementation = 'src/ledger/LedgerFeature.ets', test = 'test/ledger/LedgerFeature.test.ets';
    for (const file of [implementation, test]) fs.writeFileSync(path.join(root, file), 'export const observed = false;\n');
    assert(fs.existsSync(path.join(root, contracts)));
    assert(collectTestStrengthContext(input).some(file => file.label === implementation), 'untyped artifact selection reads the constructed contract files');
    const priorRunId = process.env.MAISON_GOAL_RUN_ID;
    process.env.MAISON_GOAL_RUN_ID = runId;
    try {
      const context = phaseInputs(root, phase, runId);
      const loader = new SpecLoader(root, undefined, undefined, frameworkRoot);
      const featureSpec = loader.loadFeatureSpec(feature, context.resolvedInputs);
      assert(featureSpec.acceptance?.criteria.some(row => row.id === 'AC-1'));
      assert.equal(featureSpec.contracts, undefined);
      const harnessRoot = path.join(frameworkRoot, 'harness');
      const reportsDir = featurePhaseReportsDir(root, feature, phase, frameworkRoot);
      const report = generateScriptReport(harnessRoot, phase, feature, root, evaluateAcceptanceFlowStructure(root, feature), frameworkRoot);
      assert.equal(report.summary.verdict, 'PASS');
      const assembled = assembleVerifierPhasePrompt(harnessRoot, { kind: 'standalone', projectRoot: root, frameworkRoot, frameworkRel: '' }, loader,
        { phase, feature, phaseRule: loader.loadPhaseRule(phase), featureSpec, ...context }, report, { phaseIssues: null,
          resolvedProfile: loadResolvedProfile(root, loadFrameworkConfig(root), frameworkRoot), goalBrief: null });
      assert(!assembled.material.files.some(file => file.path === implementation), 'Spec did not sign the unrelated construction file');
      const sign = () => {
        fs.writeFileSync(path.join(reportsDir, 'ai-prompt.md'), assembled.prompt);
        return writeRunSummaryBase(root, report, frameworkRoot, { ...context, verifierMaterial: assembled.material,
          verifierPlan: { mode: 'enabled', reason: 'policy_required', verifier_prompt: 'prompts/verify-spec.md', message: 'fixture' } });
      };
      const issued = sign();
      assert(issued.verifier_subject_id && issued.verifier_request);
      const line = fs.readFileSync(path.join(root, acceptance), 'utf8').split('\n').findIndex(row => /id:\s*AC-1\b/.test(row)) + 1;
      assert(line > 0);
      const finding = { id: 'acceptance_testable', status: 'FAIL', severity: 'BLOCKER', acceptance_ids: ['AC-1'],
        affected_files: [blueprint, acceptance], details: `\`${acceptance}:${line}\` 的刷新结果无法证明持久余额已更新。`,
        suggestion: '设计负责人补充真实账目持久化的可观测结果。' };
      const response = { issue: finding.id, verdict: 'confirmed', repair_owner: 'external', evidence: finding.details };
      const rows = assembled.itemReview.scope.reviewIds.map(id => id === finding.id
        ? `| ${id} | FAIL | BLOCKER | ${finding.details} |`
        : `| ${id} | PASS | ${id === 'fidelity_capture_governance' ? 'BLOCKER' : 'MAJOR'} | ${acceptance}:${line} |`);
      const table = ['| id | status | severity | 证据 |', '|---|---|---|---|', ...rows].join('\n');
      publishFixtureVerifierEvidence({ ...input, reportsDir, subjectId: issued.verifier_subject_id, verdict: 'FAIL',
        reportText: table + '\n\n```yaml\n' + YAML.stringify({ verification_result: { phase, feature, checks: [finding],
          summary: { total: rows.length, pass: rows.length - 1, fail: 1, warn: 0, blockers: 1, verdict: 'FAIL' } } }) + '```\n\n'
          + '```issue-verification\n' + YAML.stringify([response]) + '```\n' });
      const read = () => readVerifiedPhaseDesignFindings(root, frameworkRoot, feature, phase, runId);
      const designFinding = 'spec:acceptance_testable';
      assert.deepEqual(read().map(row => row.check), [designFinding]);
      assert(!hasChangedVerifierMaterialInputs({ ...input, ...context, summary: issued }), 'the active Spec material remains reusable');
      const closure = { ...input, goalRunId: runId, persistPhaseState: () => {} };
      assert.throws(() => finalizePhaseClosure(closure), /spec:acceptance_testable/);
      const projected = (summary: HarnessRunSummary) => summary.blockers.find(row => row.id === designFinding);
      const closed = JSON.parse(fs.readFileSync(path.join(reportsDir, 'summary.json'), 'utf8')) as HarnessRunSummary;
      assert.equal(projected(closed)?.repair_owner, 'external');
      const summarized = sign();
      assert.equal(projected(summarized)?.repair_owner, 'external');
      assert.equal(projected(summarized)?.status, 'FAIL');
      assert(!summarized.readiness_signals.some(signal => signal.id === 'verifier_repair_diagnosis'));

      const plan = phaseInputs(root, 'plan', runId).resolvedInputs;
      assert(loader.loadFeatureSpec(feature, plan).contracts?.files.includes(implementation));
      const completion = () => readCurrentDispositionInput({ ...input, chain: ['spec', 'plan'], resolvedInputs: plan }).phases
        .flatMap(fact => fact.openFindings ?? []).find(row => row.id === designFinding);
      assert.equal(completion()?.owner, 'external', 'completion uses the source phase, even with Plan inputs in hand');

      const file = path.join(root, acceptance);
      const actual = fs.readFileSync(file, 'utf8');
      const edited = YAML.parse(actual) as { criteria: Array<{ id: string; expected_result: string }> };
      edited.criteria.find(row => row.id === 'AC-1')!.expected_result = '读回持久余额且包含新写入条目';
      const changed = YAML.stringify(edited);
      fs.writeFileSync(file, changed);
      assert.match(changed.split('\n')[line - 1], /AC-1/, 'the old citation still points to the same acceptance row');
      assert.equal(evaluateAcceptanceFlowStructure(root, feature)[0].status, 'PASS');
      assert.deepEqual(read(), []);
      assert.notEqual(completion()?.owner, 'external');
    } finally {
      if (priorRunId === undefined) delete process.env.MAISON_GOAL_RUN_ID;
      else process.env.MAISON_GOAL_RUN_ID = priorRunId;
    }
  } },
  { name: '7d9c2e41 existing material digest accepts original and identity-only CU but rejects real design change', run(root) {
    const resolvedInputs = resolveCapabilityInputs({ projectRoot: root, frameworkRoot, feature, phase: 'plan', track: 'full',
      inputContext: { schema_version: '1.1', subject: { feature }, obligations: {}, required_outputs: [] } }).inputs;
    const material = buildVerifierMaterialView({ projectRoot: root, frameworkRoot, feature, phase: 'plan', gateFingerprint: null,
      phaseRuleText: '', templateText: '', checks: [], contextFiles: [], resolvedInputs });
    const file = featureDir + '/change-unit.yaml', absolute = path.join(root, file), original = fs.readFileSync(absolute);
    const recorded = material.files.find(entry => entry.path === file)!;
    const rawOriginal = createHash('sha256').update(original).digest('hex');
    assert.notEqual(recorded.sha256, rawOriginal, '新版 CU 使用中立权威摘要签发');
    const legacyRaw = { ...material, schema: 'maison-verifier-material@1', files: material.files.map(entry => entry.path === file ? { ...entry, sha256: rawOriginal } : entry) };
    assert(verifierMaterialFileMatchesCurrent({ projectRoot: root, feature, material: legacyRaw, file }), 'the @1 raw diagnosis recipe retains exact historical bytes');
    assert(!verifierMaterialFileMatchesCurrent({ projectRoot: root, feature, material: { ...legacyRaw, schema: material.schema }, file }), '@2 cannot reinterpret a CU raw digest as its declared neutral projection');
    const rows: Array<{ change: string; raw: boolean; materialSemantic: boolean }> = [];
    const observe = (change: string): void => {
      const entry = { ...recorded, role: 'input' as const, exists: true };
      rows.push({ change, raw: evidenceEntryMatchesCurrentFile(root, { ...entry, sha256: rawOriginal }, feature),
        materialSemantic: evidenceEntryMatchesCurrentFile(root, { ...entry, identity_neutral: IDENTITY_NEUTRAL_EVIDENCE }, feature) });
    };
    try {
      observe('original');
      const identityOnly = YAML.parse(original.toString('utf8')); identityOnly.revision++;
      fs.writeFileSync(absolute, YAML.stringify(identityOnly)); observe('identity_only');
      identityOnly.target_predicates[0].description = '刷新无须读回最新的持久化余额。';
      fs.writeFileSync(absolute, YAML.stringify(identityOnly)); observe('real_design');
      assert.deepEqual(rows.map(row => [row.raw, row.materialSemantic]), [[true, true], [false, true], [false, false]]);
      console.log('[material-digest-comparison]', JSON.stringify(rows));
    } finally { fs.writeFileSync(absolute, original); }
  } },
  { name: '7d9c2e41 confirmed/refuted/unclear remain one independent issue-verification contract', run(root) {
    const data = currentFinding(root);
    for (const verdict of ['confirmed', 'refuted', 'unclear']) {
      const { proposal, text } = confirm(root, data.report, verdict);
      assert.equal(verifiedPhaseRepairIssues({ phaseIssues: proposal, verifierReportText: text }).length, verdict === 'confirmed' ? 1 : 0);
      const wrongOwner = text.replace('repair_owner: external', 'repair_owner: coding');
      assert.equal(verifiedPhaseDesignFindings({ phaseIssues: { ...proposal, reportText: wrongOwner }, verifierReportText: wrongOwner }).length, 0,
        '修复对象是蓝图/CU，不能交当前实现者自批');
    }
  } },
  { name: '7d9c2e41 a mandatory finding with an unreadable target returns to verification instead of disappearing', run(root) {
    const data = currentFinding(root, finding => { finding.affected_files = ['doc/missing-design.yaml']; });
    const issues = readVerifierSemanticIssues(root, feature, 'plan', data.report, '(current)', frameworkRoot);
    assert.equal(issues?.rows.length, 0);
    assert(issues?.diagnostics?.some(message => message.includes('目标不可读取')));
    assert(findUnreadableDiagnosisChecks('plan', data.report, { reportText: data.report, rows: issues!.rows, diagnostics: issues!.diagnostics }).length,
      '已声明必需义务但目标不明，须补核而非让总PASS吞掉该发现');
  } },
  { name: '7d9c2e41 a carried subject cannot override a recorded refusal without current review', run(root) {
    const data = currentFinding(root);
    const { proposal, text } = confirm(root, data.report);
    const issue = { ...proposal.rows[0], source_phase: 'plan' };
    assert.equal(verifiedPhaseRepairIssues({ phaseIssues: proposal, verifierReportText: text,
      declinedIssues: [issue], verifierSubjectCurrent: false }).length, 0, '旧subject未核实当前拒修依据');
    assert.equal(verifiedPhaseRepairIssues({ phaseIssues: proposal, verifierReportText: text,
      declinedIssues: [issue], verifierSubjectCurrent: true }).length, 1);
  } },
];

export function runAll() {
  return runUnitCases(cases.map(test => ({
    name: test.name,
    run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-semantic-'));
      try {
        const fixture = ledgerFixture(root);
        materializeBlueprintSkillInputs(root, feature, frameworkRoot);
        fs.mkdirSync(path.join(root, featureDir, 'plan'), { recursive: true });
        fs.mkdirSync(path.join(root, featureDir, 'spec'), { recursive: true });
        fs.writeFileSync(path.join(root, planFile), '# 账目刷新施工计划\n\n显示刷新通知并复读当前余额。\n');
        fs.writeFileSync(path.join(root, featureDir, 'spec/spec.md'), '# 账目刷新\n\n```yaml\nui_change: new_or_changed\n```\n');
        test.run(root, fixture);
      } finally {
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  })));
}
