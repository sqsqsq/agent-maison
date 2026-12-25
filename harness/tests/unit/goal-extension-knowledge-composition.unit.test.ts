import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { writeCanonicalComponentClosure } from '../../scripts/check-component-closure';
import { prepareGoalModeRun } from '../../scripts/goal-mode-entry';
import { GoalPhaseRuntime, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import { adapterModelBinding } from '../../scripts/utils/adapter-model';
import { blueprintRefAddress } from '../../scripts/utils/change-unit-model';
import { deriveChangeUnitFeatureId } from '../../scripts/utils/change-unit-path';
import { componentBlueprintPath } from '../../scripts/utils/component-blueprint-path';
import { loadCanonicalComponentClosure } from '../../scripts/utils/component-closure-path';
import { questioningOriginalRef } from '../../scripts/utils/blueprint-questioning';
import { materializeBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { readExtensionVerifierKnowledge, readSignedExtensionVerifierKnowledge, type ExtensionVerifierKnowledge } from '../../scripts/utils/extension-runtime';
import { isInitialDesignManifest, type GoalRunManifest } from '../../scripts/utils/goal-manifest';
import type { WorkUnitExecutionContext } from '../../scripts/utils/goal-phase-executor';
import { projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import { continuationSourceBindings, DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentComparisonMaterial,
  independentExpectationsInstruction, independentRequestSources, readIndependentDesignComparison, readIndependentRequestExpectations } from '../../scripts/utils/independent-request-observations';
import { readExecutionRequestOriginal, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { captureWorkUnitCandidate, readWorkUnitCompletion, workUnitKnowledgeBasePhases, workUnitKnowledgePhases, type WorkUnitCompletion, type WorkUnitExpectation } from '../../scripts/utils/work-unit-completion';
import type { CaseResultV1 } from '../../scripts/utils/hylyre-result-protocol';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { ledgerQuestioningFixture } from '../utils/initial-questioning-fixture';
import { recordFixtureTool, type runWorkUnitFixture } from '../utils/work-unit-tool-fixture';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { assemblyPlan, caseIds, typedAssembly, verified } from './work-unit-completion.unit.test';
import { putPlugin } from './extension-test-fixture';
import { componentClosureCombination } from '../fixtures/component-blueprint/valid/test/ledger/closure.test';
import { withManagedCompact } from './design-publication.unit.test';

const frameworkRoot = path.resolve(__dirname, '../../..');
const fixtureRoot = path.join(__dirname, '../fixtures/component-blueprint/valid');
const feature = 'ledger-app-blueprint';
const rootRun = 'knowledge-composition';
const source = 'requirements/ledger.md';
const consumerId = 'ledger-consumer';
const refreshId = 'ledger-refresh';
const plugin = 'ledger-engineering-guide';
const guide = 'testing-guide';
const guidePath = `doc/extensions/${plugin}/recovery.md`;
const guideV1 = '# 恢复核验\n\n只有实际涉及记账来源缺失时，确认显式返回 ledger_source_absent，不能静默产生空结果。\n'
  + '支付退款编号仅用于支付工程，普通记账消费者不适用。\n';
const guideV2 = guideV1 + '进程重建后核实仍从权威来源读取，不复用旧投影。\n';
const consumerSource = 'src/ledger/LedgerIntakeConsumer.ts';
const seamSource = 'src/ledger/LedgerSourceSeam.ts';
const assemblyTest = 'test/ledger/closure.test.ts';
const consumerPlan = 'test/ledger/ledger-consumer/recovery-plan.md';
const fixtureSession = '99999999-2222-4333-8444-555555555555';
const authorPhase = 'work-unit-author';
const verifierPhase = 'work-unit-verifier';
const priorPhases = ['coding', 'review', 'ut'];
const ownership = [
  { expectation: 0, owner: { change_unit_id: refreshId }, design_ref: 'view:runtime/node:ledger-repository', provide_id: 'ledger-refresh-vertical-slice' },
  { expectation: 1, owner: { change_unit_id: consumerId }, design_ref: 'view:runtime/node:ledger-store' },
  { expectation: 2, owner: 'combination' },
];
const comparisonAnswer = { ownership, findings: [], knowledge_findings: [] };
const expectedOwners = ownership.map(({ expectation, owner }) => ({ expectation, owner }));

function write(root: string, relative: string, bytes: string) {
  const file = path.resolve(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes, 'utf8');
}

function read(root: string, relative: string): string {
  return fs.readFileSync(path.resolve(root, relative), 'utf8');
}

function digest(bytes: string | Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

type FixtureUnit = ReturnType<typeof runWorkUnitFixture>;
function unitFor(root: string, manifest: GoalRunManifest, working = true): FixtureUnit {
  const dir = path.resolve(root, manifest.report_dir);
  const emit = (event: Record<string, unknown>) => fs.appendFileSync(path.join(dir, 'events.jsonl'), JSON.stringify({
    ts: new Date().toISOString(), run_id: manifest.run_id, ...event,
  }) + '\n');
  emit({ type: 'run_start' });
  if (working) emit({ type: 'work_unit_start', phase: authorPhase });
  return { root, dir, feature: manifest.feature, runId: manifest.run_id, emit, tools: new Map() };
}

/** Produce an original, accepted simulated native response before the tested knowledge change. */
function priorReturn(root: string, manifest: GoalRunManifest, unit: FixtureUnit, phase: string, id: string,
  purpose: string, segments: unknown[], output: object, role: 'author' | 'verifier') {
  const context: WorkUnitExecutionContext = {
    runId: manifest.run_id, feature: manifest.feature, runDir: unit.dir, reportDir: manifest.report_dir,
    projectRoot: root, frameworkRoot, adapter: manifest.adapter!, adapterModel: adapterModelBinding(manifest.adapter_model_pin),
    workflowId: 'obligation-driven', track: 'full', chain: [phase], phase, attemptId: id,
    owner: { run_id: unit.runId, owner_id: 'fixture-owner', epoch: 1, kind: 'process' }, executionRole: role,
    authority: { write_mode: 'full-access', approval_mode: 'never' },
    workInput: { material: { purpose, segments } }, runtimeFacts: { receiptRequired: false, resume: true, successor: false }, childEnv: {},
  };
  const { reference } = writePhaseExecutionRequestMaterial({ context, invokeId: id, purpose, issuedAt: new Date().toISOString(),
    gateTimeoutMs: 0, cleanupReserveMs: 0, preSnapshot: null,
    writeBoundary: { projectRoot: root, feature: unit.feature, executionRole: role, phaseOrder: [], domains: [], diagnostics: [], unresolvedSourcePhases: [], protectedRoots: ['src', 'doc'] } });
  unit.emit({ type: 'agent_invoke_start', phase, purpose, invoke_id: id, handoff_request: reference });
  const report = JSON.stringify({ outcome: { invokeId: id, ok: true, output: JSON.stringify(output) } });
  write(root, path.join(unit.dir, path.dirname(reference.path), 'design-result.json'), report);
  unit.emit({ type: 'agent_invoke_end', phase, purpose, invoke_id: id, provider_session_id: role === 'verifier' ? 'prior-independent' : `prior-author-${unit.runId}`,
    status: 'passed', exit_code: 0, completion_observed: true, readonly_enforced: role === 'verifier',
    ...(role === 'verifier' ? { independent_output_sha256: `sha256:${digest(report)}` } : {}) });
}

function deviceEvidence(unit: FixtureUnit, id: string, plan: string, cases: CaseResultV1[], hap: string): string[] {
  const trace = recordFixtureTool(unit, id, 'testing', { cases }, true, [assemblyTest, plan], hap, { plan,
    checks: original => cases.map(item => ({ id: 'request_device_native', status: 'PASS', affected_files: [original],
      structured: { request_device_case: { tc_id: item.id }, request_device_case_source: { test_plan: plan, original } } })) });
  return cases.map((_, index) => `${trace}#/cases/${index}/steps/1/outcome/observation/facts/observed_present`);
}

function proveActualLedgerRule(root: string, knowledge: ExtensionVerifierKnowledge, expectedGuide: string | undefined) {
  const binding = knowledge.bindings.find(item => item.ability === plugin && item.id === guide);
  assert(knowledge.phases.includes('testing'), 'only an actual testing obligation brings this knowledge into scope');
  assert(!knowledge.bindings.some(item => item.id === 'unrelated-story'), 'Story-only knowledge escaped the engineering scope');
  if (!expectedGuide) {
    assert(!binding?.selected && !binding?.enabled && !binding?.resource_sha256, 'a disabled binding was delivered as a readable source');
    return;
  }
  assert(binding?.selected && binding.enabled);
  assert.equal(binding.path, guidePath);
  assert.equal(binding.version, '1.0.0');
  assert.equal(binding.at, 'feature.before_phase_work@1');
  assert.equal(binding.phase, 'testing');
  assert.equal(binding.plugin_manifest, `doc/extensions/${plugin}/manifest.yaml`);
  assert.equal(knowledge.host_manifest, 'doc/extensions/manifest.yaml');
  const bytes = read(root, binding.path!);
  assert.equal(bytes, expectedGuide);
  assert.equal(binding.resource_sha256, digest(bytes));
  // The controlled verifier actually opens the current knowledge and the engineering originals. The payment condition is unrelated.
  assert.match(bytes, /ledger_source_absent/u);
  assert.match(bytes, /普通记账消费者不适用/u);
  assert.match(read(root, consumerSource), /resolveLedgerSource\(source\)[\s\S]*resolved\.read\(\)/);
  assert.match(read(root, seamSource), /throw new Error\('ledger_source_absent'\)/);
  assert.doesNotMatch(read(root, consumerSource), /payment|refund/i);
}

function setBinding(root: string, binding: string, enabled: boolean) {
  withExtensionWrite(root, frameworkRoot, () => changeExtension(enabled ? 'enable' : 'disable', { projectRoot: root, frameworkRoot, ability: plugin, binding }));
}

async function exerciseMultipleUnits(consumerTesting: boolean) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'm4-completed-cus-')));
  const config = path.join(root, '.codeagent-fixture');
  const oldHome = process.env.CODEAGENT3_CONFIG_DIR;
  process.env.CODEAGENT3_CONFIG_DIR = config;
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const originalInvoke = native.invokeAgentHeadless;
  try {
    write(root, source, read(fixtureRoot, source));
    const requirement = `按复杂处理。根据 ${source}#REQ-LEDGER-REFRESH 完成设计和开发。跳过编译。不写 Story，不上传。`;
    const transcript = path.join(config, 'projects', 'test', `${fixtureSession}.jsonl`);
    write(root, transcript, JSON.stringify({ sessionId: fixtureSession, cwd: root, timestamp: '2026-12-21T12:00:00Z', type: 'user', uuid: 'm4-composition-user',
      message: { role: 'user', content: requirement } }) + '\n');
    const settings = path.join(config, 'settings.json');
    write(root, settings, '{}');
    putPlugin(root, plugin, { declaration: { bindings: {
      [guide]: { at: 'feature.before_phase_work@1', phase: 'testing', kind: 'knowledge', ref: 'recovery.md', enabled_by_default: !consumerTesting },
      'unrelated-story': { at: 'request.delivery@1', purpose: 'review', kind: 'knowledge', ref: 'story.md', enabled_by_default: false },
    } }, files: { 'recovery.md': guideV1, 'story.md': '# 仅稿件的审读指引\n' } });
    const options = { projectRoot: root, frameworkRoot, feature, adapter: 'codeagent', runId: rootRun,
      sessionRef: `${transcript}#m4-composition-user`, requirementSourceFiles: [`${source}#REQ-LEDGER-REFRESH`] };
    const request = await prepareDesignDeliverySource({ ...options, designIntent: { user_id: 'm4-composition-user', publication: 'none', publication_quote: '不写 Story' } });
    assert(request && !request.originGap, request?.originGap);
    const prepared = prepareGoalModeRun({ ...options, requirement, externalRequest: request,
      adapterModelPin: { adapter: 'codeagent', value: 'fixture-model', source: 'user', provider: 'anthropic', config_source: settings } });
    assert(isInitialDesignManifest(prepared.manifest));
    const manifest = prepared.manifest;
    const nativeContext = { adapter: manifest.adapter!, adapterModel: adapterModelBinding(manifest.adapter_model_pin) };
    typedAssembly(root, design => {
      design.discovery.inputs.current_scope_items = request.currentScopeItems;
      design.discovery.requirement_traceability[0].item_id = request.currentScopeItems[0]!.item_id;
      const questioning = path.join(path.dirname(request.requestFile), 'questioning-output.json');
      write(root, questioning, JSON.stringify(ledgerQuestioningFixture()) + '\n');
      design.review_summary.questioning = questioningOriginalRef(root, questioning);
    }, unit => {
      // The source provider keeps the repository/flow contract; the consumer alone owns the store projection.
      if (unit.change_unit_id === refreshId) unit.design_refs = unit.design_refs.filter(ref => blueprintRefAddress(ref) !== 'view:runtime/node:ledger-store');
    });
    const review = materializeBlueprintReview(root, feature, {}, { requireTrustedSources: true });
    assert.notEqual(review.status, 'failed', review.reason);
    assert(!read(root, componentBlueprintPath(root, feature)).includes(guidePath), 'the old design intentionally has no registration of this extension knowledge');
    const sources = independentRequestSources(root, manifest);
    const userSource = sources.find(item => item.source_ref.includes(source)) ?? sources[0];
    assert(userSource && !userSource.missing);
    const expectations: WorkUnitExpectation[] = [
      { source_ref: userSource.source_ref, initial_state: 'Mutation committed', action: 'Read the authoritative repository', expected_result: 'Committed snapshot', close_condition: 'Read the persisted snapshot' },
      { source_ref: userSource.source_ref, initial_state: 'Consumer recreated', action: 'Restore its view', expected_result: 'Updated committed value', close_condition: 'The restored consumer observes the committed value' },
      { source_ref: userSource.source_ref, initial_state: 'Committed mutation and recreated consumer', action: 'Run both together', expected_result: 'Updated committed value', close_condition: 'Recreated consumer reads the authoritative committed snapshot' },
    ];
    const parent = unitFor(root, manifest, false);
    const bindings = continuationSourceBindings(sources);
    priorReturn(root, manifest, parent, REQUEST_EXPECTATIONS_PHASE, 'prior-source-expectations', 'questioning',
      [independentExpectationsInstruction(sources), ...(bindings.length ? [{ user_sources: bindings }] : [])], { items: expectations, interpretations: [] }, 'verifier');
    const blind = readIndependentRequestExpectations(root, manifest);
    assert(blind && blind.items.length === 3, 'the prior source judgment must be accepted by the actual reader');
    const comparison = independentComparisonMaterial(root, manifest, blind, [], frameworkRoot);
    assert(comparison);
    priorReturn(root, manifest, parent, DESIGN_COMPARISON_PHASE, 'prior-design-comparison', 'questioning',
      [comparison.instruction, comparison.basis, { extension_verifier_knowledge: comparison.knowledge }], comparisonAnswer, 'verifier');
    const oldComparison = readIndependentDesignComparison(root, manifest);
    assert.deepEqual(oldComparison?.ownership, expectedOwners, 'the two CU responsibilities must come from the actual signed design reader');
    assert.equal(oldComparison?.knowledgeCurrent, true);
    parent.emit({ type: 'work_unit_start', phase: authorPhase });
    const golden = JSON.parse(read(root, path.join(__dirname, '../fixtures/hylyre-contracts-0.4-p0/contracts/golden/case/valid/all-passed.json'))) as CaseResultV1;
    const hap = 'build/assembled.hap';
    write(root, hap, 'current assembly package fixture');
    if (consumerTesting) write(root, consumerPlan, '## 测试用例\n\n| 用例编号 | 用例名称 | 测试步骤 | 预期结果 |\n| --- | --- | --- | --- |\n| TC-001 | Consumer recovery | {"wait_for":{"by_id":"tab_wallet","timeout":3}} | 当前投影可观察 |\n');
    const childEvidence = new Map<string, string[]>();
    const children = [refreshId, consumerId].map((id, number) => {
      const childManifest = prepareGoalModeRun({ projectRoot: root, frameworkRoot, feature: deriveChangeUnitFeatureId(feature, id),
        adapter: manifest.adapter!, runId: `original-${id}`, requirement: manifest.requirement!, deliveryOrigin: { feature, run_id: manifest.run_id } }).manifest;
      const child = unitFor(root, childManifest);
      const testing = id === consumerId && consumerTesting;
      const evidence = testing ? deviceEvidence(child, 'prior-child-device', consumerPlan, [{ ...structuredClone(golden), id: 'TC-001' }], hap) : [];
      const measured = recordFixtureTool(child, 'prior-child-ut', 'ut', expectations[number].expected_result, true, [assemblyTest]);
      evidence.push(`${measured}#/observation`);
      priorReturn(root, childManifest, child, authorPhase, 'prior-child-owner', authorPhase,
        [{ candidate_sha256: captureWorkUnitCandidate(root, child.feature, child.runId), feedback: [], no_progress: 0, decisions: '' }],
        { deliver: true }, 'author');
      verified(child, 'prior-child-verdict', [{ expectation: expectations[number], status: 'satisfied', actual: expectations[number].expected_result, evidence }], ['ut'], {
        nativeContext, expectationNumbers: [number], extension_verifier_knowledge: readExtensionVerifierKnowledge(root, frameworkRoot, [...priorPhases, ...(testing ? ['testing'] : [])]),
      });
      child.emit({ type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' });
      childEvidence.set(child.runId, evidence);
      return child;
    });
    const [refresh, consumer] = children;
    const designSources = [componentBlueprintPath(root, feature), ...[refreshId, consumerId].map(id => `doc/features/${feature}/${id}/change-unit.yaml`)].map(file => read(root, file));
    const cases = [...caseIds.values()].filter(id => designSources.some(text => text.includes(`${assemblyPlan}#${id}`))).map(id => ({ ...structuredClone(golden), id }));
    assert(cases.length > 0);
    assert.equal(componentClosureCombination(), true);
    const combinationUt = recordFixtureTool(parent, 'prior-combination-ut', 'ut', { testResult: { passed_tests: [{ suite: 'Ledger closure', test: 'componentClosureCombination' }] } },
      true, [assemblyTest], undefined, { tests: [assemblyTest], checks: original => [{ id: 'request_ut_native', status: 'PASS', affected_files: [original],
        structured: { request_ut_sources: [{ file: assemblyTest, cases: ['componentClosureCombination'] }] } }] });
    const combinedEvidence = [`${combinationUt}#/testResult/passed_tests/0`, ...deviceEvidence(parent, 'prior-combination-probe', assemblyPlan, cases, hap)];
    verified(parent, 'prior-combination-verdict', [{ expectation: expectations[2], status: 'satisfied', actual: expectations[2].expected_result, evidence: combinedEvidence }], ['ut'], {
      nativeContext, expectationNumbers: [2], extension_verifier_knowledge: readExtensionVerifierKnowledge(root, frameworkRoot, ['ut', 'testing']),
    });
    const initialClosure = writeCanonicalComponentClosure(root, feature);
    assert(['PASS', 'PASS_WITH_DEGRADATION'].includes(initialClosure.closure.verdict), JSON.stringify(initialClosure.issues));
    assert.equal(initialClosure.currentDisposition?.completionEligible, true);
    assert.deepEqual(initialClosure.closure.inputs.change_units.filter(unit => unit.current).map(unit => [unit.ref.change_unit_id, unit.completion]).sort(),
      [[consumerId, 'VALID'], [refreshId, 'VALID']]);
    const history = (unit: FixtureUnit) => read(root, path.join(unit.dir, 'events.jsonl'));
    const all = [parent, ...children];
    const priorHistories = new Map(all.map(unit => [unit.runId, history(unit)]));
    const candidates = new Map(all.map(unit => {
      const issued = readExecutionRequestOriginal(unit.dir, unit === parent ? 'prior-combination-verdict' : 'prior-child-verdict');
      assert(issued);
      const material = issued.request.context.workInput?.material.segments.at(-1) as { candidate_sha256: string };
      assert.match(material.candidate_sha256, /^[a-f0-9]{64}$/);
      return [unit.runId, material.candidate_sha256];
    }));
    const originals = new Map(all.flatMap(unit => [...unit.tools.values()].flatMap(tool => tool.evidence.map(ref => [ref.path, ref.sha256] as const))));
    const checkRoot = (eligible: boolean) => {
      const result = readWorkUnitCompletion(root, feature, rootRun);
      assert.equal(result?.completionEligible, eligible, result?.reasons.join('\n'));
      assert.equal(result?.candidateSha256, candidates.get(rootRun));
      assert.deepEqual(result?.workUnitResults.map(result => result.expectation_number), [0, 1, 2]);
      return result!;
    };
    if (consumerTesting) {
      setBinding(root, guide, true);
    } else {
      setBinding(root, 'unrelated-story', true);
      checkRoot(true);
      write(root, guidePath, guideV2);
      checkRoot(false);
      write(root, guidePath, guideV1);
      checkRoot(true);
      setBinding(root, guide, false);
      assert.equal(read(root, guidePath), guideV1, 'disabling a binding must not require changing its bytes');
    }
    const view = projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest });
    const stale = view.current_disposition as WorkUnitCompletion;
    assert.equal(view.complete, false, 'the ordinary root status must not reuse the old assembly success');
    assert.equal(stale.completionEligible, false, stale.reasons.join('\n'));
    assert.equal(stale.candidateSha256, candidates.get(rootRun));
    assert.deepEqual(stale.workUnitResults.map(result => result.expectation_number), [0, 1, 2]);
    assert.notEqual(stale.workUnitResults.find(result => result.expectation_number === 2)?.status, 'satisfied', 'the old combination judgment cannot cover the new knowledge state');
    for (const child of children) {
      const current = readWorkUnitCompletion(root, child.feature, child.runId);
      assert.equal(current?.completionEligible, child === refresh || !consumerTesting);
      assert.equal(current?.candidateSha256, candidates.get(child.runId));
    }
    assert.equal(loadCanonicalComponentClosure(root, feature).artifactSha256, initialClosure.artifactSha256, 'a current read must not rewrite the previous formal closure');
    for (const unit of all) assert.equal(history(unit), priorHistories.get(unit.runId), 'a read-only progress query dispatched or changed history');
    const calls: Array<{ runId: string; phase: string; id: string }> = [];
    const invoke: typeof originalInvoke = async (plan, _cwd, nativeOptions) => {
      const caller = all.find(unit => unit.runId === nativeOptions?.extraEnv?.MAISON_GOAL_RUN_ID);
      assert(caller, 'a different original run was started');
      const signed = readExecutionRequestOriginal(caller.dir, nativeOptions?.extraEnv?.MAISON_GOAL_ATTEMPT);
      assert(signed);
      const { invoke_id: id, context } = signed.request;
      const { phase, workInput } = context;
      const segments = workInput?.material.segments ?? [];
      const knowledge = readSignedExtensionVerifierKnowledge(segments);
      assert(knowledge, 'the actual independent material lacks a knowledge source projection');
      assert.equal(signed.request.write_boundary?.executionRole, 'verifier');
      assert.deepEqual(signed.request.write_boundary?.domains, []);
      if (consumerTesting) assert(signed.request.write_boundary?.immutableInputPaths?.includes(guidePath), 'the actually shared knowledge resource must be protected in the verifier write window');
      calls.push({ runId: caller.runId, phase, id });
      assert(calls.length <= 6, `unexpected redispatch: ${JSON.stringify(calls)}`);
      nativeOptions?.beforeSpawn?.();
      let output: object;
      if (phase === DESIGN_COMPARISON_PHASE) {
        assert.equal(caller.runId, rootRun);
        assert(comparison.knowledge.phases.includes('testing'), 'an unrelated design scope was rechecked');
        proveActualLedgerRule(root, knowledge, consumerTesting ? guideV1 : undefined);
        output = comparisonAnswer;
      } else {
        assert.equal(phase, verifierPhase, 'knowledge-only reconsideration must not restart unrelated production work');
        assert.equal(caller.runId, caller === parent ? rootRun : consumer.runId, 'an unaffected CU was summoned');
        assert(consumerTesting || caller === parent);
        const number = caller === parent ? 2 : 1;
        const material = segments.at(-1) as { expectation_numbers?: number[]; candidate_sha256?: string };
        assert.deepEqual(material.expectation_numbers, [number]);
        assert.equal(material.candidate_sha256, candidates.get(caller.runId));
        proveActualLedgerRule(root, knowledge, consumerTesting ? guideV1 : undefined);
        const evidence = caller === parent ? combinedEvidence : childEvidence.get(caller.runId)!;
        output = { results: [{ expectation: number, status: 'satisfied', actual: '原承诺的当前观察仍成立；已核权威源及本次适用知识，未引入新承诺。', evidence }] };
      }
      const sid = `native-${caller.runId}-${phase}`;
      const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(output), session_id: sid }) + '\n';
      write(root, path.join(caller.dir, path.dirname(signed.reference.path), 'agent-events.jsonl'), raw);
      return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true, readonly_enforced: true };
    };
    __testing_setInvokeAgent(invoke);
    const continueOriginal = () => withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
      '--feature', feature, '--resume', rootRun, '--foreground-ok'] }).run());
    const code = await continueOriginal();
    if (code !== 0) assert.fail(JSON.stringify({ calls, parent: history(parent).trim().split('\n').slice(-3), consumer: history(consumer).trim().split('\n').slice(-3) }));
    const resumed = consumerTesting ? [consumer, parent] : [parent];
    const actualJudgments = calls.filter(call => call.phase === verifierPhase);
    assert(resumed.every(unit => actualJudgments.some(call => call.runId === unit.runId)), 'the original affected judgments were not reissued');
    assert.equal(history(refresh), priorHistories.get(refresh.runId));
    if (!consumerTesting) assert.equal(history(consumer), priorHistories.get(consumer.runId));
    for (const unit of resumed) {
      const events = history(unit).trim().split('\n').map(line => JSON.parse(line));
      const proof = events.find(event => event.type === 'work_unit_evidence' && actualJudgments.some(call => call.runId === unit.runId && call.id === event.invoke_id));
      assert(proof && proof.candidate_sha256 === candidates.get(unit.runId), 'a current actual verdict is required for each affected run');
      assert.match(read(root, path.join(unit.dir, proof.original.path)), /原承诺的当前观察仍成立/u);
    }
    for (const unit of all) {
      const tools = (ledger: string) => ledger.trim().split('\n').map(line => JSON.parse(line)).filter(event => event.type === 'harness_start');
      assert.deepEqual(tools(history(unit)), tools(priorHistories.get(unit.runId)!), 'unchanged valid engineering originals were unnecessarily executed again');
      assert.equal(captureWorkUnitCandidate(root, unit.feature, unit.runId), candidates.get(unit.runId));
    }
    for (const [file, sha] of originals) assert.equal(digest(fs.readFileSync(path.resolve(root, file))), sha);
    assert.equal(readIndependentRequestExpectations(root, manifest)?.invokeId, blind.invokeId);
    assert.deepEqual(readIndependentDesignComparison(root, manifest)?.ownership, expectedOwners);
    const terminal = history(parent).trim().split('\n').map(line => JSON.parse(line)).filter(event => event.type === 'run_end').at(-1);
    assert.equal(terminal?.status, 'COMPLETED');
    const currentClosure = loadCanonicalComponentClosure(root, feature);
    assert(['PASS', 'PASS_WITH_DEGRADATION'].includes(currentClosure.closure.verdict));
    // The normal runtime has already produced the final current-state projection in this call. Check that original
    // instead of evaluating the unchanged CU/assembly evidence a second time in the test.
    const report = read(root, path.join(parent.dir, 'goal-report.json'));
    const delivered = JSON.parse(report) as { run_id: string; status: string; complete: boolean; current_disposition: WorkUnitCompletion };
    assert.equal(delivered.run_id, rootRun);
    assert.equal(delivered.status, 'COMPLETED');
    assert.equal(delivered.complete, true);
    assert.equal(delivered.current_disposition.completionEligible, true, delivered.current_disposition.reasons.join('\n'));
    assert.equal(delivered.current_disposition.candidateSha256, candidates.get(rootRun));
    assert.deepEqual(delivered.current_disposition.workUnitResults.map(result => [result.expectation_number, result.status]),
      [[0, 'satisfied'], [1, 'satisfied'], [2, 'satisfied']]);
    if (!consumerTesting) {
      const sealedHistories = new Map(all.map(unit => [unit.runId, history(unit)]));
      const closed = currentClosure.artifactSha256;
      const count = calls.length;
      setBinding(root, guide, true);
      const now = projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest });
      assert.equal(now.next_action, 'new_request', 'a knowledge change in a sealed request needs the existing new request boundary');
      await continueOriginal();
      assert.equal(calls.length, count, 'sealed history was reopened by a subsequent knowledge change');
      for (const unit of all) assert.equal(history(unit), sealedHistories.get(unit.runId));
      assert.equal(read(root, path.join(parent.dir, 'goal-report.json')), report);
      assert.equal(loadCanonicalComponentClosure(root, feature).artifactSha256, closed);
    }
  } finally {
    __testing_setInvokeAgent(null);
    Object.assign(native, { invokeAgentHeadless: originalInvoke });
    clearFrameworkConfigCache();
    if (oldHome === undefined) delete process.env.CODEAGENT3_CONFIG_DIR; else process.env.CODEAGENT3_CONFIG_DIR = oldHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function knowledgeChangesAtPublicationCloseout() {
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const publication = require('../../scripts/utils/design-publication') as typeof import('../../scripts/utils/design-publication');
  const tools = require('../../scripts/utils/work-unit-tools') as typeof import('../../scripts/utils/work-unit-tools');
  const originalPublication = publication.deliverDesignPublication;
  const originalRunTool = tools.runWorkUnitTool;
  const originalInvoke = native.invokeAgentHeadless;
  const utPlugin = 'optional-ut-guide';
  const utBinding = 'ut-guide';
  const utKnowledge = `doc/extensions/${utPlugin}/ut.md`;
  const utRule = '# 标题单测原件\n\n实际选择单测时应确认读到原入口标题最近使用，不将另一页面的标题作为通过。\n';
  const testFile = 'src/title.test.ts';
  const productFile = 'src/title.ts';
  const requirement = '开发 DEMO-42，将钱包入口标题修改为最近使用。目标文件 src/title.ts。交付本地 Story，要求独立审读。不上传。Story 审读期间可以先编码。跳过编译。明确排除真机。';
  await withManagedCompact(requirement, async ({ root, manifest, events, ticket }) => {
    const runDir = path.resolve(root, manifest.report_dir);
    putPlugin(root, utPlugin, { declaration: { bindings: {
      [utBinding]: { at: 'feature.before_phase_work@1', phase: 'ut', kind: 'knowledge', ref: 'ut.md', enabled_by_default: false },
    } }, files: { 'ut.md': utRule } });
    write(root, productFile, 'export const title = "最近使用";\n');
    write(root, testFile, 'import { title } from "./title";\nexport function verifiesCurrentTitle() { return title === "最近使用"; }\n');
    assert.equal((require(path.resolve(root, testFile)) as { verifiesCurrentTitle(): boolean }).verifiesCurrentTitle(), true);
    const beforeReview = materializeBlueprintReview(root, manifest.feature, {}, { requireTrustedSources: true });
    assert.notEqual(beforeReview.status, 'failed', beforeReview.reason);
    const sources = independentRequestSources(root, manifest);
    const expected: WorkUnitExpectation = { source_ref: sources[0]!.source_ref, initial_state: '打开钱包入口前', action: '打开钱包入口',
      expected_result: '入口标题显示最近使用', close_condition: '入口标题是最近使用' };
    const unit = unitFor(root, manifest, false);
    const bindings = continuationSourceBindings(sources);
    priorReturn(root, manifest, unit, REQUEST_EXPECTATIONS_PHASE, 'prior-story-prelude', 'questioning',
      [independentExpectationsInstruction(sources), ...(bindings.length ? [{ user_sources: bindings }] : [])], { items: [expected], interpretations: [] }, 'verifier');
    const blind = readIndependentRequestExpectations(root, manifest);
    assert(blind && blind.items.length === 1);
    const comparison = independentComparisonMaterial(root, manifest, blind, [], frameworkRoot);
    assert(comparison && !comparison.knowledge.phases.includes('ut'), 'the formal design must not require UT knowledge');
    assert.deepEqual(manifest.initial_design.requested_phases, []);
    priorReturn(root, manifest, unit, DESIGN_COMPARISON_PHASE, 'prior-story-design', 'questioning',
      [comparison.instruction, comparison.basis, { extension_verifier_knowledge: comparison.knowledge }], { ownership: [], findings: [] }, 'verifier');
    assert.equal(readIndependentDesignComparison(root, manifest)?.knowledgeCurrent, true);
    unit.emit({ type: 'work_unit_start', phase: authorPhase });
    priorReturn(root, manifest, unit, authorPhase, 'prior-story-author', authorPhase,
      [{ candidate_sha256: captureWorkUnitCandidate(root, unit.feature, unit.runId), feedback: [], no_progress: 0, decisions: '' }], { deliver: true }, 'author');
    const selectionId = 'prior-optional-ut-selection';
    const toolId = `${selectionId}-tool-1`;
    const basePhases = workUnitKnowledgeBasePhases([], false, false);
    const selectedUt = { required_operations: [], available_operations: ['ut' as const], tools: [] };
    priorReturn(root, manifest, unit, verifierPhase, selectionId, verifierPhase, [{ ...selectedUt,
      candidate_sha256: captureWorkUnitCandidate(root, unit.feature, unit.runId), expectations: [expected], expectation_numbers: [0], selection: true,
      extension_verifier_knowledge: readExtensionVerifierKnowledge(root, frameworkRoot, workUnitKnowledgePhases(basePhases, selectedUt)),
    }], { tools: [{ operation: 'ut', test_targets: [testFile] }] }, 'verifier');
    const measured = recordFixtureTool(unit, toolId, 'ut', { testResult: { passed_tests: [{ suite: 'Title', test: 'verifiesCurrentTitle' }] } }, true,
      [testFile], undefined, { tests: [testFile], checks: original => [{ id: 'request_ut_native', status: 'PASS', affected_files: [original],
        structured: { request_ut_sources: [{ file: testFile, cases: ['verifiesCurrentTitle'] }] } }] });
    const proof = unit.tools.get(toolId)!;
    const evidence = [`${measured}#/testResult/passed_tests/0`, `${productFile}#L1`];
    const oldKnowledge = readExtensionVerifierKnowledge(root, frameworkRoot, workUnitKnowledgePhases(basePhases, { ...selectedUt, tools: [proof] }));
    assert(oldKnowledge.phases.includes('ut'));
    assert(!oldKnowledge.bindings.some(binding => binding.selected));
    verified(unit, 'prior-optional-ut-verdict', [{ expectation: expected, status: 'satisfied', actual: '入口标题使用最近使用，已选单测的实际断言通过', evidence }], [],
      { available: ['ut'], expectationNumbers: [0], nativeContext: { adapter: manifest.adapter!, adapterModel: adapterModelBinding(manifest.adapter_model_pin) }, extension_verifier_knowledge: oldKnowledge });
    const before = readWorkUnitCompletion(root, manifest.feature, manifest.run_id);
    assert.equal(before?.completionEligible, true, before?.reasons.join('\n'));
    const candidate = before!.candidateSha256;
    assert(candidate);
    const oldLedger = events();
    assert(oldLedger.some(event => event.type === 'harness_end' && event.invoke_id === toolId && event.work_unit_tool_result?.successful));
    const oldToolStarts = oldLedger.filter(event => event.type === 'harness_start');
    const originalFiles = new Map(proof.evidence.map(ref => [ref.path, ref.sha256]));

    let changed = false;
    let publicationDocument: string | undefined;
    let firstResultDocument: string | undefined;
    let localResults = 0;
    const calls: Array<{ phase: string; id: string }> = [];
    const invoke: typeof originalInvoke = async (plan, _cwd, opts) => {
      const signed = readExecutionRequestOriginal(runDir, opts?.extraEnv?.MAISON_GOAL_ATTEMPT);
      assert(signed);
      const { context, invoke_id: id } = signed.request;
      const { phase } = context;
      calls.push({ phase, id });
      assert(calls.length < 7, JSON.stringify(calls));
      opts?.beforeSpawn?.();
      let output: object;
      if (phase === 'design-publication-author') {
        assert.equal(changed, false, 'the accepted Story was unnecessarily rewritten after an engineering-only change');
        publicationDocument = signed.request.write_boundary?.domains.find(domain => domain.path.endsWith('/AR/story.md'))?.path;
        assert(publicationDocument);
        write(root, publicationDocument, '# 钱包入口\n\n入口标题为最近使用（AC-1）。\n');
        output = { status: 'ready' };
      } else if (phase === 'design-publication-verifier') {
        assert.equal(changed, false, 'the accepted Story was unnecessarily re-reviewed after an engineering-only change');
        assert(publicationDocument && read(root, publicationDocument).includes('最近使用'));
        output = { status: 'ready', findings: [] };
      } else {
        assert.equal(phase, verifierPhase, 'only the original engineering verifier may recheck changed knowledge');
        assert(changed, 'the previous complete engineering result must be reused before Story closeout');
        assert(!events().some(event => event.type === 'run_end' && event.status === 'COMPLETED'));
        const segments = context.workInput?.material.segments ?? [];
        const knowledge = readSignedExtensionVerifierKnowledge(segments);
        const binding = knowledge?.bindings.find(row => row.id === utBinding && row.enabled && row.selected);
        assert(knowledge?.phases.includes('ut') && binding);
        assert.equal(binding.path, utKnowledge);
        assert.equal(binding.resource_sha256, digest(read(root, binding.path!)));
        assert.equal(read(root, binding.path!), utRule);
        assert(signed.request.write_boundary?.immutableInputPaths?.includes(utKnowledge));
        const material = segments.at(-1) as { expectation_numbers?: number[]; candidate_sha256?: string; required_operations?: string[]; tools?: Array<{ invoke_id: string }> };
        assert.deepEqual(material.expectation_numbers, [0]);
        assert.deepEqual(material.required_operations, [], 'the original optional UT has not become a required operation');
        assert.equal(material.candidate_sha256, candidate);
        assert(material.tools?.some(tool => tool.invoke_id === toolId), 'the previous actual UT result did not reach the new verification');
        output = { results: [{ expectation: 0, status: 'satisfied', actual: '已核现行单测知识与原实际入口标题，原已执行单测仍有效', evidence }] };
      }
      const sid = `native-m4-story-${phase}`;
      const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(output), session_id: sid }) + '\n';
      write(root, path.join(runDir, path.dirname(signed.reference.path), 'agent-events.jsonl'), raw);
      return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true,
        readonly_enforced: signed.request.write_boundary?.executionRole === 'verifier' };
    };
    const closeout: typeof originalPublication = async (...args) => {
      const result = await originalPublication(...args);
      if (result.status === 'local') {
        assert.equal(args[1], 'closeout');
        localResults++;
        if (!changed) {
          assert.equal(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.completionEligible, true);
          assert(!events().some(event => event.type === 'run_end' && event.status === 'COMPLETED'));
          firstResultDocument = result.document;
          // The actual publication has returned and released its lock; a host change at this async boundary is outside every actor's write window.
          withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: utPlugin, binding: utBinding }));
          changed = true;
          assert.equal(readIndependentDesignComparison(root, manifest)?.knowledgeCurrent, true, 'only the optional engineering UT had a changed knowledge basis');
          const stale = readWorkUnitCompletion(root, manifest.feature, manifest.run_id);
          assert.equal(stale?.knowledgeRecheckNeeded, true);
          assert.equal(stale?.completionEligible, false);
          assert.equal(stale?.candidateSha256, candidate);
        } else assert.equal(result.document, firstResultDocument);
      }
      return result;
    };
    try {
      Object.assign(publication, { deliverDesignPublication: closeout });
      Object.assign(tools, { runWorkUnitTool: async () => assert.fail('a previously valid optional UT must not be executed again') });
      __testing_setInvokeAgent(invoke);
      const code = await withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
        '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok'] }).run());
      assert(changed, 'the actual Story publication did not reach the target closeout window');
      const rechecked = calls.filter(call => call.phase === verifierPhase);
      assert(rechecked.length > 0, `the root returned ${code} and sealed before the actual engineering recheck: ${JSON.stringify(events().filter(event => event.type === 'run_end').at(-1))}`);
      assert.equal(code, 0, JSON.stringify(events().slice(-3)));
      const actual = events();
      const currentVerdict = actual.findIndex(event => event.type === 'work_unit_evidence' && rechecked.some(call => call.id === event.invoke_id));
      const seal = actual.findIndex(event => event.type === 'run_end' && event.status === 'COMPLETED');
      assert(currentVerdict >= 0 && seal > currentVerdict, 'the original request sealed before the newly received judgment');
      assert.equal(actual[seal].publication?.status, 'local');
      assert.equal(actual[seal].publication?.document, firstResultDocument);
      assert(localResults >= 2, 'current publication must be consumed again after engineering proof changes');
      assert.equal(calls.filter(call => call.phase === 'design-publication-author').length, 1);
      assert.equal(calls.filter(call => call.phase === 'design-publication-verifier').length, 1);
      assert.deepEqual(actual.filter(event => event.type === 'harness_start'), oldToolStarts);
      for (const [file, sha] of originalFiles) assert.equal(digest(fs.readFileSync(path.resolve(root, file))), sha);
      assert.equal(readWorkUnitCompletion(root, manifest.feature, manifest.run_id)?.completionEligible, true);
      assert.equal(captureWorkUnitCandidate(root, manifest.feature, manifest.run_id), candidate);
      assert(!fs.existsSync(ticket));
    } finally {
      __testing_setInvokeAgent(null);
      Object.assign(publication, { deliverDesignPublication: originalPublication });
      Object.assign(tools, { runWorkUnitTool: originalRunTool });
      Object.assign(native, { invokeAgentHeadless: originalInvoke });
    }
  }, { execute: true, explicitLocal: true, reviewRequired: true, scopedSource: true, compactAcceptanceLayer: 'device' });
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'M4 optional UT knowledge changed during actual Story closeout is rechecked before the original single-result Goal seals',
      run: knowledgeChangesAtPublicationCloseout },
    { name: 'M4 completed consumer and parent recheck newly enabled relevant knowledge on their original candidates without reopening its sibling',
      run: () => exerciseMultipleUnits(true) },
    { name: 'M4 parent-only knowledge changes invalidate current combination, retain both valid CUs, and never reopen a sealed request',
      run: () => exerciseMultipleUnits(false) },
  ]);
}
