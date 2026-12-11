import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import assert from 'assert';
import * as path from 'path';
import { loadWorkflowSpec, type WorkflowSpec } from '../../workflow-loader';
import { resolveExecutionScope, authorizedScopePhases } from '../../scripts/utils/execution-scope';
import { classifyCorrection, mapCategoryToPhase, mapCategoryToChainPhase } from '../../scripts/utils/correction-routing';
import { loadFeatureContracts, phaseContractIndex } from '../../scripts/utils/skill-contract';

const FRAMEWORK = path.resolve(__dirname, '../../..');
const workflow = loadWorkflowSpec(FRAMEWORK, 'obligation-driven');
const scopeFor = (phases: string[]) => resolveExecutionScope({ request: { completion_target: 'request', requested_results: ['original requested result'], requested_phases: phases }, facts: [], contract_fingerprints: [] }, workflow);
export interface UnitCaseResult { name: string; ok: boolean; error?: string }
const cases: Array<{ name: string; run(): void }> = [
  { name: '原实现义务允许request必要验证；纯review request不能借队列/终点标签取得coding权限', run() {
    assert(authorizedScopePhases(scopeFor(['coding']), workflow).includes('ut'));
    assert(authorizedScopePhases(scopeFor(['coding']), workflow).includes('testing'));
    assert(!authorizedScopePhases(scopeFor(['review']), workflow).includes('coding'));
    const borrowedDesign = scopeFor(['review']);
    for (const owner of ['spec', 'plan']) borrowedDesign.obligations.push({ id: `borrowed-${owner}`, kind: owner === 'spec' ? 'acceptance-context' : 'design-context', owner_phase: owner,
      applicability: 'required', reason: 'borrowed context', basis: [], satisfied_by: [{ input_id: 'borrowed', source: { kind: 'artifact', artifact: owner === 'spec' ? 'acceptance@1' : 'contracts@1' }, dependencies: [], source_refs: [], content_fingerprint: 'a'.repeat(64) }] });
    assert(!authorizedScopePhases(borrowedDesign, workflow).includes('spec'));
    assert(!authorizedScopePhases(borrowedDesign, workflow).includes('plan'), 'borrowed design input is not a modification duty');
    const reviewCarrier = scopeFor(['review']); reviewCarrier.completion_target = 'feature'; reviewCarrier.requested_results = ['review'];
    assert(!authorizedScopePhases(reviewCarrier, workflow).includes('coding'), '明确review结果不因载体终点标签取得写源码许可');
    const reused = scopeFor(['ut']); reused.phase_chain = []; reused.reused_phases = [{ phase: 'ut', obligation_ids: reused.obligations.map(item => item.id), evidence_refs: [{ phase: 'ut', evidence_manifest_aggregate: 'a'.repeat(64) }] }];
    assert(authorizedScopePhases(reused, workflow).includes('ut'));
  } },
  { name: 'correction按真实provider或明确对象定位；缺少或多义verification不猜UT也不回队首', run() {
    assert.strictEqual(mapCategoryToPhase('verification', workflow, 'full'), null);
    assert.strictEqual(mapCategoryToChainPhase('spec', ['coding', 'review'], 'full'), null);
    const custom: WorkflowSpec = { schema_version: '1.2', name: 'custom', artifacts: [{ id: 'build', scope: 'feature', requires: [], obligation_provider_id: 'obligations.coding' }, { id: 'unit-check', scope: 'feature', requires: ['build'], obligation_provider_id: 'obligations.ut' }] };
    assert.strictEqual(mapCategoryToPhase('coding', custom, 'full'), null, 'a provider label without its actual Skill capability cannot create an executable correction entry');
    const available = phaseContractIndex(loadFeatureContracts(FRAMEWORK));
    const skillContracts = new Map([['build', available.get('coding')!], ['unit-check', available.get('ut')!]]);
    assert.strictEqual(mapCategoryToPhase('coding', custom, 'full', { skillContracts }), 'build');
    assert.strictEqual(mapCategoryToPhase('verification', custom, 'full', { skillContracts }), 'unit-check');
    const scope = scopeFor(['coding', 'review', 'ut', 'testing']);
    const routed = classifyCorrection({ answers: { requirement_changed: false, contract_changed: false, code_change_needed: false }, spec: workflow, track: 'full', closedPhases: ['review', 'ut', 'testing'], context: { executionScope: scope, target: { owner: 'ut' } } });
    assert.strictEqual(routed.root_layer, 'ut'); assert.deepStrictEqual(routed.revalidate.map(item => item.phase), ['ut'], '没有真实输入依赖时 UT 不触发设备验证');
  } },
];
export function runAll(): UnitCaseResult[] { return cases.map(test => { const endUnitCase = beginUnitCase(test.name);
                                                                        if (!endUnitCase) return discoveryResult(test.name); try { test.run(); return { name: test.name, ok: true }; } catch (error) { return { name: test.name, ok: false, error: error instanceof Error ? error.stack : String(error) }; } finally { endUnitCase(); } }); }
