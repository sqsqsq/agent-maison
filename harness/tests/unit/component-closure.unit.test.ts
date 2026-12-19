import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { featureFilePath, featuresDirPath } from '../../config';
import * as closureEvidenceChecks from '../fixtures/component-blueprint/valid/test/ledger/closure.test';
import { BlueprintRecord, asRecord, asRecords, asStrings } from '../../scripts/utils/component-blueprint-model';
import {
  asChangeUnitArtifact,
  createChangeUnitRef,
  deriveChangeUnitFeatureId,
  enumerateCanonicalChangeUnits,
} from '../../scripts/utils/change-unit-path';
import { validateComponentBlueprint } from '../../scripts/utils/component-blueprint-validator';
import { componentBlueprintPath, loadCanonicalBlueprint, sha256Bytes } from '../../scripts/utils/component-blueprint-path';
import { deriveChangeUnitReadySet } from '../../scripts/utils/change-unit-ready-set';
import { componentClosurePath, loadCanonicalComponentClosure } from '../../scripts/utils/component-closure-path';
import {
  ComponentClosureEvaluationOptions,
  evaluateComponentClosure,
  validateComponentClosure,
} from '../../scripts/utils/component-closure-validator';
import { ClosureEvidenceProvider } from '../../scripts/utils/component-closure-provider-boundary';
import { parseClosureEvidenceIdentity } from '../../scripts/utils/component-closure-evidence';
import { renderComponentClosureMarkdown } from '../../scripts/utils/component-closure-review-projection';
import { ComponentClosureArtifact, ClosureProviderObservation, closureIssue } from '../../scripts/utils/component-closure-model';
import { deriveComponentClosureVerdict } from '../../scripts/utils/component-closure-verdict';
import { clearSkillsIndexCache, resolveSkillPath } from '../../scripts/utils/resolve-skill-path';
import { checkCanonicalComponentClosure, writeCanonicalComponentClosure } from '../../scripts/check-component-closure';
import { resolveComponentClosureInputs } from '../../scripts/utils/component-closure-inputs';
import { deriveComponentClosureObligations } from '../../scripts/utils/component-closure-obligations';
import { reconcileChangeUnitBlueprintRefs, acceptChangeUnitDecomposition, deriveDesignPreparationReadiness } from '../../scripts/utils/change-unit-design-preparation';
import { readChangeUnitDesignOwnership, validateChangeUnitDesign } from '../../scripts/utils/change-unit-design-gate';
import { deriveBlueprintDesignObligations } from '../../scripts/utils/component-blueprint-obligations';
import { APP_LENS_QUESTIONS } from '../../scripts/utils/blueprint-views';
import { assembleKnowledge, renderKnowledge } from '../../scripts/utils/knowledge-context';
import { blueprintRefAddress, type ChangeUnitArtifact } from '../../scripts/utils/change-unit-model';
import { resolveBlueprintTarget } from '../../scripts/utils/blueprint-addressing';
import { retainChangeUnitConstructionMapping } from '../../scripts/utils/blueprint-skill-projection';
import { recordFixtureTool, runWorkUnitFixture } from '../utils/work-unit-tool-fixture';
import { readWorkUnitConstructionEvidence, type WorkUnitEvidenceResult } from '../../scripts/utils/work-unit-completion';
import { resolveCurrentDisposition } from '../../scripts/utils/check-disposition';
import type { CaseResultV1 } from '../../scripts/utils/hylyre-result-protocol';

interface UnitCaseResult { name: string; ok: boolean; error?: string }

const BASE_PROJECT = path.resolve(__dirname, '..', 'fixtures', 'component-blueprint', 'valid');
const FIXED_TIME = '2026-08-20T12:00:00+08:00';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function test(name: string, run: () => void): UnitCaseResult {
  const displayName = name;
  const endUnitCase = beginUnitCase(name);
  if (!endUnitCase) return discoveryResult(name);
  try { run(); return { name, ok: true }; }
  catch (error) { return { name, ok: false, error: (error as Error).stack ?? (error as Error).message }; }
  finally {  endUnitCase(); }
}

function withProject(run: (projectRoot: string) => void, mutateBlueprint?: (blueprint: BlueprintRecord) => void): void {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-component-closure-'));
  const projectRoot = path.join(tempRoot, 'project');
  fs.cpSync(BASE_PROJECT, projectRoot, { recursive: true });
  try {
    prepareCompleteProject(projectRoot, mutateBlueprint);
    run(projectRoot);
  } finally {
    assemblyObservations.delete(projectRoot);
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

/** MG 跨层链（mechanical-loop-closure）复用同一现场——唯一实现，不另造第二套夹具装配。 */
export function prepareCompleteProject(projectRoot: string, mutateBlueprint?: (blueprint: BlueprintRecord) => void): void {
  const buildProfile = path.join(projectRoot, 'build-profile.json5');
  if (!fs.existsSync(buildProfile)) fs.writeFileSync(buildProfile, JSON.stringify({ app: { products: [{ name: 'phone' }] },
    modules: [{ name: 'ledger', srcPath: './src/ledger' }, { name: 'checks', srcPath: './test/ledger' }] }));
  const blueprintFile = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
  const blueprint = YAML.parse(fs.readFileSync(blueprintFile, 'utf8')) as BlueprintRecord;
  mutateBlueprint?.(blueprint);
  for (const view of asRecords(blueprint.design_views)) for (const flow of asRecords(view.runtime_data_flows)) {
    if (!flow.contracts) {
      const { design_ref: _derived, ...state } = runtimeConstruction(blueprint, { target: { id: flow.flow_id } });
      flow.provenance = { source_ref: 'requirements/ledger.md#REQ-LEDGER-REFRESH', evidence_strength: 'authoritative' };
      flow.contracts = { state_management: [state] };
      flow.acceptance = { criteria: [{ id: 'AC-1', description: 'The reader observes the persisted ledger snapshot', priority: 'P1',
        testable: true, expected_result: 'the committed snapshot is visible', ut_layer: 'unit', ut_focus: 'persisted snapshot',
        linked_flow: 'ledger-refresh', linked_branch: 'success', verification_steps: ['test/ledger/closure.test.ts#verifyLedgerFlow'] }], boundaries: [] };
      flow.use_cases = { schema_version: '2', use_cases: [{ id: 'ledger-refresh', coordinator: 'LedgerFeature.run',
        ui_bindings: [], state_model: { phases: ['start', 'done'] },
        branches: [{ id: 'success', scenario: 'persisted ledger snapshot is available', expected_phase_seq: ['start', 'done'], linked_acceptance: ['AC-1'] }] }] };
    }
  }
  const current = YAML.parse(YAML.stringify(blueprint).replace(/test\/ledger\/closure\.test\.ts#(\w+)/g, (reference, symbol) => {
    const caseId = assemblyCases.get(symbol);
    return caseId ? `${ASSEMBLY_PLAN}#${caseId}` : reference;
  })) as BlueprintRecord;
  Object.assign(blueprint, current);
  const sourceFingerprint = fingerprintBlueprintSources(blueprint);
  for (const result of asRecords(blueprint.derived_results)) if (result.source_fingerprint === blueprint.source_fingerprint) result.source_fingerprint = sourceFingerprint;
  blueprint.source_fingerprint = sourceFingerprint;
  fs.writeFileSync(blueprintFile, YAML.stringify(blueprint), 'utf8');
  const blueprintHash = sha256Bytes(fs.readFileSync(blueprintFile));
  // M5A t4：unitsDir 从 features_dir 派生（prepareCompleteProject 在 custom features_dir
  // 工程上工作所需的唯一硬编码点；默认 doc/features 时行为不变）
  const unitsDir = path.join(featuresDirPath(projectRoot), 'ledger-app-blueprint');
  for (const dirName of fs.readdirSync(unitsDir, { withFileTypes: true })) {
    if (!dirName.isDirectory() || dirName.name === 'blueprint') continue;
    const file = path.join(unitsDir, dirName.name, 'change-unit.yaml');
    if (!fs.existsSync(file)) continue;
    const unit = YAML.parse(fs.readFileSync(file, 'utf8')) as BlueprintRecord;
    if (unit.change_unit_id === 'ledger-summary') unit.blockers = [];
    for (const invariant of asRecords(unit.preserved_invariants)) {
      invariant.evidence_refs = ['test/ledger/closure.test.ts#verifyPreservedInvariant'];
    }
    for (const predicate of asRecords(unit.target_predicates)) {
      predicate.verification_refs = ['test/ledger/closure.test.ts#verifyChangeUnit', 'acceptance:AC-1'];
    }
    unit.verification_refs = ['test/ledger/closure.test.ts#verifyChangeUnit'];
    const safeState = asRecord(unit.safe_intermediate_state);
    if (safeState) {
      safeState.build_validation_refs = ['test/ledger/closure.test.ts#verifySafeBuild'];
      safeState.compatibility_refs = ['test/ledger/closure.test.ts#verifySafeCompatibility'];
      safeState.recovery_refs = ['test/ledger/closure.test.ts#verifySafeRecovery'];
    }
    const rootRef = asRecord(unit.component_blueprint_ref)!;
    rootRef.artifact_sha256 = blueprintHash;
    rootRef.revision = blueprint.revision;
    rootRef.source_fingerprint = blueprint.source_fingerprint;
    for (const ref of [...asRecords(unit.design_refs), ...asRecords(unit.touches).flatMap(touch => {
      const ref = asRecord(touch.design_ref); return ref ? [ref] : [];
    })]) {
      ref.artifact_sha256 = blueprintHash;
      ref.revision = blueprint.revision;
      ref.source_fingerprint = blueprint.source_fingerprint;
    }
    fs.writeFileSync(file, YAML.stringify(unit), 'utf8');
  }
  const loadedUnits = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint');
  for (const loaded of loadedUnits) {
    const unit = asChangeUnitArtifact(loaded.changeUnit);
    const feature = deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id);
    retainChangeUnitConstructionMapping(unit, blueprint, fixtureConstructionMapping(unit));
    fs.writeFileSync(loaded.canonicalPath, YAML.stringify(unit), 'utf8');
    for (const name of ['contracts.yaml', 'use-cases.yaml']) fs.rmSync(featureFilePath(projectRoot, feature, name), { force: true });
  }
  if (!assemblyObservations.has(projectRoot)) recordAssemblyObservations(projectRoot);
}

export function fixtureConstructionMapping(unit: ChangeUnitArtifact) {
  const implementation = 'src/ledger/ClosureFixture.ts#componentClosureCombination';
  const verification = 'test/ledger/closure.test.ts#componentClosureCombination';
  return {
    predicate_mappings: unit.target_predicates.map(predicate => ({
      predicate_id: predicate.predicate_id, implementation_refs: [implementation], test_refs: [verification],
    })),
    provide_mappings: unit.provides.map(provide => ({
      provide_id: provide.provide_id, implementation_refs: [implementation], test_refs: [verification],
    })),
    design_ref_mappings: unit.design_refs.map(design_ref => ({
      design_ref, implementation_refs: [implementation], verification_refs: [verification],
    })),
  };
}

export function runtimeConstruction(blueprint: BlueprintRecord, flowRef: unknown): BlueprintRecord {
  const ref = flowRef as { target: { id: string } };
  const runtime = asRecords(blueprint.design_views).find(view => view.view_id === 'runtime')!;
  const flow = asRecords(runtime.runtime_data_flows).find(item => item.flow_id === ref.target.id);
  if (!flow) {
    return {
      data: 'ledger', scope: 'component', decorator: 'none', holder: 'LedgerStore', module: 'ledger',
      design_ref: flowRef, owner_ref: 'view:runtime/node:ledger-repository', contract_refs: ['contract:create-entry-v1'],
      mutations: [], publications: [], subscriptions: [], consumers: [],
    };
  }
  const consumers = asRecords(flow.consumers).map(item => ({ ...item }));
  const consumerById = new Map(consumers.map(item => [String(item.consumer_id), item]));
  return {
    data: 'ledger',
    scope: 'component',
    decorator: 'none',
    holder: 'LedgerStore',
    module: 'ledger',
    design_ref: flowRef,
    owner_ref: 'view:runtime/node:ledger-repository',
    contract_refs: ['contract:create-entry-v1'],
    lifecycle_triggers: Object.entries(asRecord(flow.lifecycle_coverage) ?? {})
      .filter(([, value]) => asRecord(value)?.status === 'covered')
      .map(([key]) => key),
    failure_recovery: clone(asRecord(flow.failure_recovery) ?? {}),
    mutations: asRecords(flow.mutations).map(item => ({ ...item })),
    publications: asRecords(flow.publications).map(item => ({ ...item })),
    subscriptions: asRecords(flow.subscriptions).map(item => {
      const consumer = consumerById.get(String(item.consumer_ref ?? '').replace(/^consumer:/, ''));
      return { ...item, ...(consumer?.update_ref ? { publication_ref: consumer.update_ref } : {}) };
    }),
    consumers,
  };
}

const EVIDENCE_SOURCE_REF = 'test/ledger/closure.test.ts';
const ASSEMBLY_PLAN = 'test/ledger/assembly.md';
const EXECUTABLE_EVIDENCE_CHECKS = Object.entries(closureEvidenceChecks)
  .filter((entry): entry is [string, () => boolean] => typeof entry[1] === 'function')
  .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
const assemblyCases = new Map(EXECUTABLE_EVIDENCE_CHECKS.map(([name], index) => [name, `TC-${String(index + 1).padStart(3, '0')}`]));

const assemblyObservations = new Map<string, NonNullable<ComponentClosureEvaluationOptions['constructionEvidence']>>();

function recordAssemblyObservations(projectRoot: string, failedSymbol?: string): void {
  const unit = runWorkUnitFixture(projectRoot, 'ledger-app-blueprint', failedSymbol ? 'assembly-failed' : 'assembly-current');
  const passedCases = EXECUTABLE_EVIDENCE_CHECKS.flatMap(([symbol, execute]) => {
    try { return symbol !== failedSymbol && execute() === true ? [symbol] : []; }
    catch { return []; }
  });
  const golden = JSON.parse(fs.readFileSync(path.resolve(__dirname,
    '../fixtures/hylyre-contracts-0.4-p0/contracts/golden/case/valid/all-passed.json'), 'utf8')) as CaseResultV1;
  const cases = passedCases.map(symbol => ({ ...structuredClone(golden), id: assemblyCases.get(symbol)! }));
  const plan = '## 测试用例\n\n| 用例编号 | 用例名称 | 测试步骤 | 预期结果 |\n| --- | --- | --- | --- |\n'
    + [...assemblyCases].map(([symbol, id]) => `| ${id} | ${symbol} | {"wait_for":{"by_id":"tab_wallet","timeout":3}} | 当前组合可观察 |`).join('\n');
  fs.writeFileSync(path.join(projectRoot, ASSEMBLY_PLAN), plan, 'utf8');
  const archive = 'build/assembled.hap';
  fs.mkdirSync(path.dirname(path.join(projectRoot, archive)), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, archive), 'component assembly fixture');
  const output = recordFixtureTool(unit, 'assembly-unit-tests', 'ut', { passedCases }, true, [EVIDENCE_SOURCE_REF], undefined, {
    tests: [EVIDENCE_SOURCE_REF],
    checks: original => [{ id: 'request_ut_native', status: 'PASS', affected_files: [original],
      structured: { request_ut_sources: [{ file: EVIDENCE_SOURCE_REF, cases: passedCases }] } }],
  });
  const device = recordFixtureTool(unit, 'assembly-device-cases', 'testing', { cases }, true, [EVIDENCE_SOURCE_REF, ASSEMBLY_PLAN], archive, {
    plan: ASSEMBLY_PLAN, checks: original => cases.map(item => ({ id: 'request_device_native', status: 'PASS', affected_files: [original],
      structured: { request_device_case: { tc_id: item.id }, request_device_case_source: { test_plan: ASSEMBLY_PLAN, original } } })),
  });
  const evidence = readWorkUnitConstructionEvidence(projectRoot, unit.feature, unit.runId)!;
  const result: WorkUnitEvidenceResult = {
    expectation: { source_ref: 'requirements/ledger.md', initial_state: 'ledger is ready', action: 'execute ledger integration tests',
      expected_result: 'passed case observations', close_condition: 'read named passing results' },
    status: 'satisfied', actual: 'ledger tests executed', evidence: [output + '#/passedCases',
      ...cases.map((_, index) => device + `#/cases/${index}/steps/1/outcome/observation/facts/observed_present`)],
  };
  // This fixture isolates closure projection. The independent run and handback are exercised end to end in work-unit-completion.
  assemblyObservations.set(projectRoot, { ...evidence, ...resolveCurrentDisposition({ endpoint: 'request', phases: [] }), combinationResults: [result] });
}

function provider(
  id: ClosureProviderObservation['provider_id'],
  available: boolean,
): ClosureEvidenceProvider {
  return (_projectRoot, _inputs, requested) => ({
    provider_id: id,
    available,
    claimed_evidence_identities: available ? requested : [],
  });
}

export function evaluationOptions(state: 'VALID' | 'INCOMPLETE' | 'INVALID' | 'ABSENT' = 'VALID', projectRoot?: string): ComponentClosureEvaluationOptions {
  return {
    evaluatedAt: FIXED_TIME,
    ...(projectRoot && assemblyObservations.has(projectRoot) ? { constructionEvidence: assemblyObservations.get(projectRoot) } : {}),
    observeCompletion: (_root, unit) => ({
      state,
      featureId: deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id),
      reasons: state === 'VALID' ? [] : [`fixture-${state.toLowerCase()}`],
    }),
  };
}

function expectIssue(issues: Array<{ id: string }>, id: string): void {
  assert(issues.some(issue => issue.id === id || issue.id.startsWith(`${id}:`)), `缺期望 issue=${id}；实际=${issues.map(issue => issue.id).join(', ')}`);
}

/** 蓝图升一个 admitted revision（同 component-design-handoff 的做法）。 */
function bumpClosureBlueprint(projectRoot: string, mutate?: (blueprint: BlueprintRecord) => void): void {
  const file = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
  const blueprint = YAML.parse(fs.readFileSync(file, 'utf8')) as BlueprintRecord;
  blueprint.revision = Number(blueprint.revision) + 1;
  for (const result of asRecords(blueprint.derived_results)) result.input_revision = blueprint.revision;
  mutate?.(blueprint);
  fs.writeFileSync(file, YAML.stringify(blueprint), 'utf8');
}

function writeClosure(projectRoot: string, closure: ComponentClosureArtifact): void {
  const yamlPath = componentClosurePath(projectRoot, closure.blueprint_id);
  fs.writeFileSync(yamlPath, YAML.stringify(closure), 'utf8');
  const hash = sha256Bytes(fs.readFileSync(yamlPath));
  fs.writeFileSync(path.join(path.dirname(yamlPath), 'component-closure.md'), renderComponentClosureMarkdown(closure, hash), 'utf8');
}

function mutateCanonicalUnit(projectRoot: string, changeUnitId: string, mutate: (unit: BlueprintRecord) => void): void {
  const loaded = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').find(unit => unit.changeUnit.change_unit_id === changeUnitId)!;
  const unit = YAML.parse(fs.readFileSync(loaded.canonicalPath, 'utf8')) as BlueprintRecord;
  mutate(unit);
  fs.writeFileSync(loaded.canonicalPath, YAML.stringify(unit), 'utf8');
}

function mutateRuntimeFlow(projectRoot: string, mutate: (flow: BlueprintRecord) => void): void {
  const file = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
  const blueprint = YAML.parse(fs.readFileSync(file, 'utf8')) as BlueprintRecord;
  const runtime = asRecords(blueprint.design_views).find(view => view.view_id === 'runtime')!;
  mutate(asRecords(runtime.runtime_data_flows)[0]);
  fs.writeFileSync(file, YAML.stringify(blueprint), 'utf8');
}

/** 复用生产 closure 现场；可独立运行知识归位返修，不重跑无关 closure 用例。 */
export function knowledgePlacementRoundtrip(): void {
    withProject(projectRoot => {
      const asset = path.join(projectRoot, 'doc', 'architecture.yaml');
      const original = fs.readFileSync(asset, 'utf8');
      fs.rmSync(asset);
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      expectIssue(evaluated.issues, 'component_closure_knowledge_unresolved');
      assert(evaluated.closure.verdict === 'FAIL', '缺失知识真源意外放行');
      // writer 恢复真实结论，再由 P1 owner 补精确引用；不让 closure 写上游。
      fs.writeFileSync(asset, original + '\nplaced_conclusion: decision:knowledge-placed\n', 'utf8');
      bumpClosureBlueprint(projectRoot, blueprint => {
        const decision = asRecords(asRecord(blueprint.decisions_and_gaps)?.decisions).find(item => item.status === 'decided_with_authority')!;
        decision.knowledge_refs = [...asStrings(decision.knowledge_refs), 'doc/architecture.yaml#decision:knowledge-placed'];
      });
      const units = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint');
      const mappings = units.map(unit => clone(unit.changeUnit.construction_mapping));
      const preparation = reconcileChangeUnitBlueprintRefs(projectRoot, 'ledger-app-blueprint');
      assert(preparation.bumped.length === units.length && preparation.skipped.length === 0, JSON.stringify(preparation));
      units.forEach(unit => assert(!fs.readFileSync(unit.canonicalPath).equals(unit.bytes), '合法 CU 指针未升版'));
      enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').forEach((unit, index) => {
        assert(JSON.stringify(unit.changeUnit.construction_mapping) === JSON.stringify(mappings[index]), '知识修订改写了施工映射');
      });
      const placed = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', { evaluatedAt: FIXED_TIME });
      assert(!placed.issues.some(item => item.id.startsWith('component_closure_knowledge_')), placed.issues.map(item => item.id).join(','));
      const configFile = path.join(projectRoot, 'framework.config.json');
      const config = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, 'utf8')) : {};
      config.paths = { ...config.paths, architecture_md: 'doc/architecture.yaml' }; fs.writeFileSync(configFile, JSON.stringify(config));
      const { clearFrameworkConfigCache } = require('../../config') as typeof import('../../config'); clearFrameworkConfigCache();
      assert(renderKnowledge(assembleKnowledge({ projectRoot, frameworkRoot: path.resolve(__dirname, '../../..'), skill: 'component-design' })).includes('decision:knowledge-placed'), '新任务未读取归位后的原文');
    });
}

export function runAll(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];
  results.push(test('design ownership: root-only multi-CU proposals return all missing claims before acceptance and close after author selection', () => {
    withProject(projectRoot => {
      const loaded = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint');
      const candidates = loaded.map(unit => {
        const artifact = clone(asChangeUnitArtifact(unit.changeUnit));
        delete artifact.construction_mapping;
        return { providerId: 'consumer-validated-decomposition', artifact };
      });
      const originalRefs = new Map(candidates.map(candidate => [candidate.artifact.change_unit_id, clone(candidate.artifact.design_refs)]));
      for (const candidate of candidates) candidate.artifact.design_refs = candidate.artifact.design_refs.filter(ref => !['relation', 'decision', 'contract'].includes(ref.target.kind));
      for (const unit of loaded) fs.unlinkSync(unit.canonicalPath);
      assert(candidates.every(candidate => validateChangeUnitDesign(projectRoot, candidate.artifact as unknown as BlueprintRecord).verdict === 'constructable'),
        'the counterexample must pass single-CU closure checking');
      const proposal = JSON.stringify(candidates);
      let rejection = '';
      try { acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', candidates); } catch (error) { rejection = String(error); }
      assert(rejection.includes('change_unit_design_closure_incomplete') && rejection.includes('relation:repository-publishes-store')
        && rejection.includes('relation:domain-owned-by-module') && rejection.includes('contract:create-entry-v1') && rejection.includes('decision:seam-shape'), rejection);
      assert(JSON.stringify(candidates) === proposal && loaded.every(unit => !fs.existsSync(unit.canonicalPath)), 'rejection must not mutate or partially publish');
      // The decomposition author chooses one owner; the other CUs do not inherit the anchors through dependency traversal.
      const owner = candidates.find(candidate => candidate.artifact.change_unit_id === 'ledger-refresh')!;
      owner.artifact.design_refs = originalRefs.get('ledger-refresh')!;
      const authored = candidates.map(candidate => JSON.stringify(candidate.artifact.design_refs));
      const accepted = acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', candidates);
      assert(accepted.accepted.every((unit, index) => JSON.stringify(unit.changeUnit.design_refs) === authored[index]), 'consumer changed author ownership');
      const ready = deriveDesignPreparationReadiness(projectRoot, 'ledger-app-blueprint');
      assert(ready.ready && !ready.ownershipIssues.length, JSON.stringify(ready));
      prepareCompleteProject(projectRoot);
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(!evaluated.issues.some(issue => issue.id === 'component_closure_design_unconsumed'), JSON.stringify(evaluated.issues));
      const anchorRows = evaluated.closure.coverage_rows.filter(row => row.evidence_level !== 'fact' && ['cross_view_relation', 'design_decision', 'authority_contract'].includes(row.kind));
      assert(anchorRows.length === 4 && anchorRows.every(row => row.observation === 'covered'
        && JSON.stringify(row.owner_change_unit_ids) === '["ledger-refresh"]' && row.feature_mapping_refs.length > 0),
        JSON.stringify(anchorRows.map(row => ({ id: row.obligation_id, owners: row.owner_change_unit_ids, observation: row.observation }))));
      const ownerNow = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').find(unit => unit.changeUnit.change_unit_id === 'ledger-refresh')!;
      const successor = clone(asChangeUnitArtifact(ownerNow.changeUnit));
      successor.change_unit_id = 'owner-successor'; successor.supersedes = createChangeUnitRef(ownerNow);
      successor.design_refs = successor.design_refs.filter(ref => ref.target.kind !== 'relation');
      assert(readChangeUnitDesignOwnership(projectRoot, 'ledger-app-blueprint', [successor]).some(issue => issue.message.includes('relation:domain-owned-by-module')),
        'a prospective exact superseder cannot borrow ownership from the unit it retires');
      mutateCanonicalUnit(projectRoot, 'ledger-refresh', unit => {
        const mapping = asRecord(unit.construction_mapping)!;
        mapping.design_ref_mappings = asRecords(mapping.design_ref_mappings).filter(row => asRecord(row.design_ref)?.kind !== 'relation');
      });
      const missingMap = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(missingMap.closure.coverage_rows.filter(row => row.kind === 'cross_view_relation').every(row => row.observation !== 'covered'),
        'an owner without its required Feature design mappings cannot borrow another owner or pass coverage');
    });
  }));
  results.push(test('design ownership: unreachable contracts changed dependencies and requirement carriers share P3 ownership diagnostics', () => {
    withProject(projectRoot => {
      const loaded = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const blueprint = clone(loaded.blueprint);
      const units = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').map(unit => asChangeUnitArtifact(unit.changeUnit));
      const logical = asRecords(blueprint.design_views).find(view => view.view_id === 'logical')!;
      const original = asRecords(logical.nodes)[0];
      const dependency = { ...clone(original), node_id: 'new-dependency', current_state: 'before', target_state: 'after', design_basis_refs: [] };
      logical.nodes = [...asRecords(logical.nodes), dependency];
      original.design_basis_refs = [...asStrings(original.design_basis_refs), 'view:logical/node:new-dependency'];
      const contract = { ...clone(asRecords(blueprint.contracts)[0]), contract_id: 'unreachable-contract' };
      blueprint.contracts = [...asRecords(blueprint.contracts), contract];
      const discovery = asRecord(blueprint.discovery)!;
      const inputs = asRecord(discovery.inputs)!;
      inputs.current_scope_items = [...asRecords(inputs.current_scope_items), { item_id: 'new-source', kind: 'requirement', source_ref: 'requirements/ledger.md' }];
      discovery.requirement_traceability = [...asRecords(discovery.requirement_traceability), { item_id: 'new-source', blueprint_refs: ['view:logical/node:new-dependency'] }];
      const issues = readChangeUnitDesignOwnership(projectRoot, 'ledger-app-blueprint', [], blueprint);
      const details = issues.map(issue => issue.message).join('\n');
      assert(details.includes('contract:unreachable-contract') && details.includes('view:logical/node:new-dependency') && details.includes('source:requirement:new-source'), details);
      const rows = deriveBlueprintDesignObligations({ blueprint: { ...loaded, blueprint }, currentUnits: units.map(changeUnit => ({ changeUnit })) });
      const lens = asRecord(blueprint.app_lens)!;
      const questions = rows.filter(row => row.kind === 'app_lens_current_fact');
      assert(questions.map(row => row.obligation_id).join() === APP_LENS_QUESTIONS.map(key => `obligation:app-lens:${key}`).join(), 'App lens fact identities or order changed');
      assert(questions.every(row => row.mapping_kind === 'fact' && row.evidence_level === 'fact' && row.mapping_id
        && row.source_refs.join() === asStrings(asRecord(lens[row.mapping_id])?.evidence_refs).join()), 'App lens facts lost their original source references');
      assert(rows.some(row => row.kind === 'blueprint_target_node' && row.blueprint_refs.includes('view:logical/node:new-dependency') && !row.owner_hint_change_unit_ids.length),
        'a changed dependency needs an explicit owner even when no CU selects it yet');
      dependency.target_state = dependency.current_state;
      const unchanged = deriveBlueprintDesignObligations({ blueprint: { ...loaded, blueprint }, currentUnits: units.map(changeUnit => ({ changeUnit })) });
      assert(unchanged.some(row => row.kind === 'blueprint_current_fact' && row.blueprint_refs.includes('view:logical/node:new-dependency') && !row.owner_hint_change_unit_ids.length),
        'unselected unchanged dependency nodes must stay facts');
    });
  }));
  results.push(test('P4 production obligation IDs encode original non-ASCII trigger labels without renaming blueprint data', () => {
    withProject(projectRoot => {
      const inputs = resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      const rows = deriveComponentClosureObligations(inputs);
      assert(rows.every(row => /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/.test(row.obligation_id)), JSON.stringify(rows.map(row => row.obligation_id)));
      const original = rows.filter(row => row.kind === 'runtime_trigger' && row.blueprint_refs.some(ref => ref.includes('用户')));
      assert(original.length === 2 && new Set(original.map(row => row.obligation_id)).size === 2, JSON.stringify(original));
      assert(original.every(row => row.obligation_id.startsWith('obligation:encoded:')), 'unsafe generated IDs must be encoded in production');
    }, blueprint => {
      const runtime = asRecords(blueprint.design_views).find(view => view.view_id === 'runtime')!;
      const flow = asRecords(runtime.runtime_data_flows)[0];
      flow.triggers = [{ kind: '用户点击银行' }, { kind: '用户提交验证码' }];
    });
  }));
  results.push(test('P4 closure knowledge issues retain their real declared owner instead of unassigned', () => {
    const blueprint = { decisions_and_gaps: { decisions: [{ decision_id: 'placed', owner: 'ledger-team',
      knowledge_refs: ['doc/glossary.yaml#placed'] }] } };
    const result = deriveComponentClosureVerdict([], [], [
      closureIssue('component_closure_knowledge_conclusion_unplaced', 'decision:placed', 'unplaced', 'BLOCKER', 'resolve_authority_or_risk'),
      closureIssue('component_closure_knowledge_unresolved', 'doc/glossary.yaml#placed', 'unresolved', 'BLOCKER', 'resolve_authority_or_risk'),
    ], blueprint);
    assert(result.gaps.length === 2 && result.gaps.every(gap => gap.owner === 'ledger-team' && gap.route === 'resolve_authority_or_risk'), JSON.stringify(result.gaps));
  }));
  results.push(test('natural-language acceptance keeps its wording and a missing explicit case cannot borrow another result', () => {
    const words = '填写金额并保存，重新打开列表核实持久化结果';
    const criterion = { id: 'AC-2', description: '填写金额并保存', priority: 'P1', testable: true,
      expected_result: '列表呈现保存值', ut_layer: 'unit', ut_focus: '列表呈现保存值', verification_steps: [words] };
    withProject(projectRoot => {
      const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
      const first = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      const row = first.closure.coverage_rows.find(item => item.obligation_id === `obligation:feature-acceptance:${feature}:AC-2`);
      assert(row?.observation === 'covered' && row.evidence_identities.length > 0, JSON.stringify(row));
      const file = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
      const blueprint = YAML.parse(fs.readFileSync(file, 'utf8')) as BlueprintRecord;
      const owner = asChangeUnitArtifact(enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').find(item => item.changeUnit.change_unit_id === 'ledger-refresh')!.changeUnit);
      const target = asRecord(resolveBlueprintTarget(blueprint, owner.design_refs[0].target))!;
      const rowInput = asRecords(asRecord(target.acceptance)?.criteria).find(item => item.id === 'AC-2')!;
      assert(asStrings(rowInput.verification_steps)[0] === words, '当前读取改写了用户原文');
      rowInput.verification_steps = ['test/ledger/closure.test.ts#missingSpecificExecution'];
      fs.writeFileSync(file, YAML.stringify(blueprint), 'utf8');
      const second = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      const missing = second.closure.coverage_rows.find(item => item.obligation_id === row.obligation_id);
      assert(missing?.observation !== 'covered', '无实证的指定用例借用了其它检查');
    }, blueprint => {
      const logical = asRecords(blueprint.design_views).find(view => view.view_id === 'logical')!;
      const target = asRecords(logical.nodes).find(node => node.node_id === 'ledger-domain')!;
      target.provenance = { source_ref: 'requirements/ledger.md#REQ-LEDGER-REFRESH', evidence_strength: 'authoritative' };
      target.acceptance = { feature: deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh'), source: '真实场景', version: '1', criteria: [criterion], boundaries: [] };
    });
  }));

  results.push(test('complete multi-CU fixture reconstructs deterministic Component closure', () => {
    withProject(projectRoot => {
      const first = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      const second = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(first.issues.length === 0, first.issues.map(issue => `${issue.id}:${issue.message}`).join('\n'));
      assert(first.closure.verdict === 'PASS_WITH_DEGRADATION', `unexpected verdict=${first.closure.verdict}`);
      assert(JSON.stringify(first.closure) === JSON.stringify(second.closure), '相同规范化输入未得到确定性 closure');
      assert(first.closure.inputs.change_units.length === 4, '未枚举完整 canonical CU 集');
      assert(first.closure.coverage_rows.some(row => row.kind === 'runtime_flow' && row.observation === 'covered'), 'runtime flow 未闭合');
      assert(first.closure.provider_observations.some(providerObservation => providerObservation.observations.some(observation => observation.status === 'current')), '真实执行报告未形成 current Provider observation');
      writeClosure(projectRoot, first.closure);
      const loaded = loadCanonicalComponentClosure(projectRoot, 'ledger-app-blueprint');
      const validated = validateComponentClosure(loaded.closure, projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(validated.issues.length === 0, validated.issues.map(issue => `${issue.id}@${issue.path}:${issue.message}`).join('\n'));
    });
  }));

  // ---------------------------------------------------------------------------
  // M7：单 CU 退化 closure —— 同一算法、同一 mapping schema，跨单元组装边为空集合法
  // ---------------------------------------------------------------------------
  results.push(test('M7: a single-CU workspace closes with an empty cross-CU assembly edge set', () => {
    withProject(projectRoot => {
      const multi = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(multi.closure.inputs.change_units.length === 4, '前提：基线是多 CU');

      // 只保留 current slice 的那个 CU：模拟"一项正式需求只分解出一个 Change Unit"
      const unitsDir = path.join(featuresDirPath(projectRoot), 'ledger-app-blueprint');
      for (const entry of fs.readdirSync(unitsDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'blueprint' && entry.name !== 'ledger-refresh') {
          fs.rmSync(path.join(unitsDir, entry.name), { recursive: true, force: true });
        }
      }

      const single = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(single.closure.inputs.change_units.length === 1, `单 CU 枚举失败：${single.closure.inputs.change_units.length}`);
      // 跨单元组装边为空集是合法结论，不得因此失败
      assert(
        !single.issues.some(issue => issue.id === 'component_closure_dependency_assembly_unverified'),
        '空跨单元组装边被误判为缺组合证据',
      );
      assert(
        !single.issues.some(issue => issue.id === 'component_closure_dependency_cycle'),
        '单 CU 不应产生依赖环',
      );
      // 退化后仍走同一 mapping/coverage 推导：追溯链（需求 → 蓝图地址 → design_refs → 证据）照常成行
      assert(
        single.closure.coverage_rows.some(row => row.kind.startsWith('source_')),
        `单 CU closure 丢失了需求→蓝图地址的追溯行：kinds=${[...new Set(single.closure.coverage_rows.map(row => row.kind))].join(',')}`,
      );
      assert(
        single.closure.coverage_rows.every(row => row.owner_change_unit_ids.every(id => id === 'ledger-refresh')),
        '单 CU closure 出现了不属于本工作区唯一 CU 的 owner',
      );
      // 同一投影、同一 schema：写出后仍由同一 validator 复验
      writeClosure(projectRoot, single.closure);
      const loaded = loadCanonicalComponentClosure(projectRoot, 'ledger-app-blueprint');
      const validated = validateComponentClosure(loaded.closure, projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(
        !validated.issues.some(issue => issue.id === 'component_closure_schema_invalid'),
        '单 CU closure 未通过同一 canonical schema',
      );
    });
  }));

  // M7：verified_unchanged 视图的节点一律按当前事实处理，不派生施工义务
  results.push(test('M7: verified_unchanged view nodes create no construction obligations', () => {
    const seen: { changedOwners: number; unchangedOwners: number } = { changedOwners: -1, unchangedOwners: -1 };
    withProject(projectRoot => {
      const changed = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      seen.changedOwners = changed.closure.coverage_rows
        .filter(row => row.kind === 'blueprint_target_node' && row.blueprint_refs.some(ref => ref.startsWith('view:development/')))
        .length;
    });
    withProject(projectRoot => {
      const unchanged = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      seen.unchangedOwners = unchanged.closure.coverage_rows
        .filter(row => row.kind === 'blueprint_target_node' && row.blueprint_refs.some(ref => ref.startsWith('view:development/')))
        .length;
      assert(
        unchanged.closure.coverage_rows.some(row => row.kind === 'blueprint_current_fact'
          && row.blueprint_refs.some(ref => ref.startsWith('view:development/'))),
        'verified_unchanged 视图的节点未按当前事实成行',
      );
      assert(seen.unchangedOwners === 0, `verified_unchanged 视图仍派生了 ${seen.unchangedOwners} 条施工义务`);
      // 视图本身仍产生事实义务——不得被静默跳过
      assert(
        unchanged.closure.coverage_rows.some(row => row.kind === 'blueprint_view'
          && row.blueprint_refs.includes('view:development')),
        'verified_unchanged 视图被 closure 静默跳过',
      );
    }, blueprint => {
      const development = asRecords(blueprint.design_views).find(view => view.view_id === 'development')!;
      development.evolution_impact = 'verified_unchanged';
      development.unchanged_evidence = { evidence_refs: ['src/ledger'], current_state_ref: 'src/ledger' };
      for (const node of asRecords(development.nodes)) {
        node.target_state = node.current_state;
        node.delta = 'none';
      }
    });
    // 对照：changed 时该视图确实有施工义务（防恒真断言）
    assert(seen.changedOwners > 0, `对照失败：changed 时 development 视图应有施工义务行，实际 ${seen.changedOwners}`);
  }));

  results.push(test('production --write entry atomically materializes YAML, hashes it, derives full review Markdown, then revalidates', () => {
    withProject(projectRoot => {
      const result = writeCanonicalComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(result.issues.length === 0, result.issues.map(issue => `${issue.id}:${issue.message}`).join('\n'));
      assert(fs.existsSync(componentClosurePath(projectRoot, 'ledger-app-blueprint')), 'canonical closure YAML 未生成');
      const markdownPath = path.join(path.dirname(componentClosurePath(projectRoot, 'ledger-app-blueprint')), 'component-closure.md');
      const markdown = fs.readFileSync(markdownPath, 'utf8');
      for (const expected of [
        '| CU | Revision |',
        'contracts SHA-256',
        'Exact evidence identities',
        'Authority ref',
        'Needed by',
        'closure_artifact_sha256',
      ]) assert(markdown.includes(expected), `评审投影缺 ${expected}`);
      const checked = checkCanonicalComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(checked.issues.length === 0, checked.issues.map(issue => issue.id).join(', '));
    });
  }));

  results.push(test('closure loader binds path, YAML and blueprint ref component identity', () => {
    withProject(projectRoot => {
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      const tampered = clone(evaluated.closure);
      tampered.component_blueprint_ref.component_id = 'foreign';
      writeClosure(projectRoot, tampered);
      let message = '';
      try { loadCanonicalComponentClosure(projectRoot, 'ledger-app-blueprint'); } catch (error) { message = (error as Error).message; }
      // M5A：blueprint_id 三方（path/yaml/ref）+ component_id 两方（yaml/ref）
      assert(message.includes('yaml=ledger') && message.includes('blueprint_ref=foreign'), `identity 未 fail-closed：${message}`);
    });
  }));

  results.push(test('current-scope requirement source and bidirectional mapping fail closed in P1', () => {
    withProject(projectRoot => {
      const blueprintFile = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
      const blueprint = YAML.parse(fs.readFileSync(blueprintFile, 'utf8')) as BlueprintRecord;
      delete asRecords(asRecord(asRecord(blueprint.discovery)?.inputs)?.current_scope_items)[0].source_sha256;
      expectIssue(validateComponentBlueprint(blueprint, { projectRoot, canonicalPath: blueprintFile }), 'blueprint_current_scope_source_hash_missing');
      fs.rmSync(path.join(projectRoot, 'requirements', 'ledger.md'));
      expectIssue(validateComponentBlueprint(blueprint, { projectRoot, canonicalPath: blueprintFile }), 'blueprint_current_scope_source_unresolvable');
      asRecord(blueprint.discovery)!.requirement_traceability = [];
      expectIssue(validateComponentBlueprint(blueprint, { projectRoot, canonicalPath: blueprintFile }), 'blueprint_requirement_traceability_missing');
    });
  }));

  results.push(test('local requirement byte change is caught by P1 and changes existing P3 input fingerprint without a new fingerprint kind', () => {
    withProject(projectRoot => {
      const before = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure.input_fingerprint;
      const requirementFile = path.join(projectRoot, 'requirements', 'ledger.md');
      fs.appendFileSync(requirementFile, '\nAdditional current-scope constraint.\n', 'utf8');
      const blueprintFile = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
      const blueprint = YAML.parse(fs.readFileSync(blueprintFile, 'utf8')) as BlueprintRecord;
      expectIssue(validateComponentBlueprint(blueprint, { projectRoot, canonicalPath: blueprintFile }), 'blueprint_current_scope_source_hash_mismatch');
      const after = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure;
      assert(after.input_fingerprint !== before, '来源原始字节变化未进入既有 P3 input_fingerprint');
      assert(Object.keys(after).every(key => key !== 'traceability_fingerprint'), '错误新增 traceability fingerprint');
    });
  }));

  results.push(test('mapping-only change preserves source_fingerprint but stales closure input fingerprint', () => {
    withProject(projectRoot => {
      const before = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure;
      const blueprintFile = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
      const blueprint = YAML.parse(fs.readFileSync(blueprintFile, 'utf8')) as BlueprintRecord;
      const sourceFingerprint = blueprint.source_fingerprint;
      const trace = asRecords(asRecord(blueprint.discovery)?.requirement_traceability)[0];
      trace.blueprint_refs = ['view:runtime/flow:ledger-refresh-flow'];
      blueprint.revision = Number(blueprint.revision) + 1;
      prepareCompleteProject(projectRoot, current => Object.assign(current, blueprint));
      const after = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure;
      assert(after.component_blueprint_ref.source_fingerprint === sourceFingerprint, 'mapping 错误混入 source_fingerprint');
      assert(after.input_fingerprint !== before.input_fingerprint, 'mapping 变化未使 P3 input_fingerprint 变化');
    });
  }));

  results.push(test('coverage full-row recomputation rejects swapped owner and unrelated evidence', () => {
    withProject(projectRoot => {
      const expected = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure;
      const swapped = clone(expected);
      const row = swapped.coverage_rows.find(item => item.owner_change_unit_ids.length > 1)!;
      row.owner_change_unit_ids = [row.owner_change_unit_ids[0]];
      expectIssue(validateComponentClosure(swapped, projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).issues, 'component_closure_coverage_mismatch');
      const unrelated = clone(expected);
      unrelated.coverage_rows[0].evidence_identities = ['feature:valid-but-unrelated/evidence'];
      expectIssue(validateComponentClosure(unrelated, projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).issues, 'component_closure_coverage_mismatch');
    });
  }));

  results.push(test('every authored closure field diverging from recomputation is caught, and stale input fingerprint cannot pass', () => {
    withProject(projectRoot => {
      const expected = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure;
      const fieldBreaks: Array<{ field: keyof ComponentClosureArtifact; issue: string; tamper: (closure: ComponentClosureArtifact) => void }> = [
        {
          field: 'component_blueprint_ref', issue: 'component_closure_blueprint_binding_mismatch',
          tamper: closure => { closure.component_blueprint_ref = { ...closure.component_blueprint_ref, revision: Number(closure.component_blueprint_ref.revision) + 1 }; },
        },
        { field: 'inputs', issue: 'component_closure_input_manifest_mismatch', tamper: closure => { closure.inputs = { ...closure.inputs, change_units: [] }; } },
        { field: 'provider_observations', issue: 'component_closure_provider_observation_mismatch', tamper: closure => { closure.provider_observations = []; } },
        { field: 'coverage_rows', issue: 'component_closure_coverage_mismatch', tamper: closure => { closure.coverage_rows = closure.coverage_rows.slice(1); } },
        { field: 'knowledge_writeback_refs', issue: 'component_closure_knowledge_mismatch', tamper: closure => { closure.knowledge_writeback_refs = []; } },
        { field: 'degradations', issue: 'component_closure_degradation_mismatch', tamper: closure => { closure.degradations = []; } },
        {
          field: 'gaps', issue: 'component_closure_gap_mismatch',
          tamper: closure => {
            closure.gaps = [...closure.gaps, {
              gap_id: 'authored-fake-gap',
              classification: 'incomplete',
              obligation_refs: ['obligation:authored'],
              source_refs: [],
              owner: 'nobody',
              needed_by: 'component-closure',
              reason: 'authored by hand',
              unlock_condition: 'never',
            } as unknown as ComponentClosureArtifact['gaps'][number]];
          },
        },
        { field: 'verdict', issue: 'component_closure_verdict_mismatch', tamper: closure => { closure.verdict = 'PASS'; } },
      ];
      const tampered = clone(expected);
      for (const { tamper } of fieldBreaks) tamper(tampered);
      tampered.input_fingerprint = 'sha256:' + '0'.repeat(64);
      const { issues } = validateComponentClosure(tampered, projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      for (const { issue, field } of fieldBreaks) {
        assert(issues.some(row => row.id === issue && row.path === '$.' + field), issue + ' missing for ' + field);
      }
      assert(issues.some(row => row.id === 'component_closure_input_fingerprint_stale' && row.path === '$.input_fingerprint'),
        '旧输入指纹必须给出独立的精确路径');
    });
  }));

  results.push(test('current blueprint design decision without any CU or combination owner fails cross-view closure', () => {
    withProject(projectRoot => {
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      expectIssue(evaluated.issues, 'component_closure_design_unconsumed');
      assert(evaluated.closure.verdict === 'FAIL', '无 owner 的蓝图设计决策未使 closure 失败');
    }, blueprint => {
      const decisionsAndGaps = asRecord(blueprint.decisions_and_gaps)!;
      const decisions = asRecords(decisionsAndGaps.decisions);
      const authority = decisions.find(item => item.decision_id === 'seam-shape')!;
      decisionsAndGaps.decisions = [...decisions, {
        ...clone(authority),
        decision_id: 'unconsumed-structural-decision',
        kind: 'structural',
        status: 'decided_with_authority',
      }];
    });
  }));

  results.push(test('CU design address outside current closure obligations fails as design bypass', () => {
    withProject(projectRoot => {
      const cuFile = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'ledger-refresh', 'change-unit.yaml');
      const cu = YAML.parse(fs.readFileSync(cuFile, 'utf8')) as BlueprintRecord;
      const blueprint = YAML.parse(fs.readFileSync(componentBlueprintPath(projectRoot, 'ledger-app-blueprint'), 'utf8')) as BlueprintRecord;
      const bypassRef = clone(asRecords(cu.design_refs)[0]);
      bypassRef.target = { kind: 'blueprint', id: String(blueprint.blueprint_id) };
      cu.design_refs = [...asRecords(cu.design_refs), bypassRef];
      fs.writeFileSync(cuFile, YAML.stringify(cu), 'utf8');
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      expectIssue(evaluated.issues, 'component_closure_design_bypass');
      assert(evaluated.closure.verdict === 'FAIL', '绕过 obligation 粒度的设计地址未使 closure 失败');
    });
  }));

  results.push(test('Provider cannot cover rows with an unrequested same-feature or completion-like observation', () => {
    withProject(projectRoot => {
      const options = evaluationOptions('VALID', projectRoot);
      options.evidenceProviders = [
        (_root, _inputs, _requested) => ({
          provider_id: 'automated-construction-evidence',
          available: true,
          claimed_evidence_identities: ['feature:cu-bGVkZ2VyAGxlZGdlci1yZWZyZXNo/completion:sha256:unrelated'],
        }),
        provider('ui-device-visual-evidence', true),
        provider('human-acceptance-risk', false),
      ];
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', options);
      expectIssue(evaluated.issues, 'component_closure_provider_authority_conflict');
      assert(evaluated.closure.verdict === 'FAIL', 'Provider 任意 observation 覆盖了精确 row identity');
      assert(evaluated.closure.coverage_rows.some(row => row.evidence_level === 'unit_contract' && row.observation === 'uncovered'), '缺精确 observation 的 row 未保持 uncovered');
    });
  }));

  results.push(test('valid file symbol and hash without a matching successful report cannot cover closure', () => {
    withProject(projectRoot => {
      const missingSymbol = 'verifyConsumerRefresh';
      const authorityRef = `${ASSEMBLY_PLAN}#${assemblyCases.get(missingSymbol)}`;
      const current = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(current.closure.provider_observations.some(provider => provider.observations.some(item => item.authority_ref === authorityRef && item.status === 'current')),
        '对照未成功读取指定用例');
      recordAssemblyObservations(projectRoot, missingSymbol);
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(evaluated.closure.verdict === 'FAIL', '只有当前文件/symbol/hash、但匹配执行报告失败时仍被覆盖');
      assert(!evaluated.closure.provider_observations.some(provider => provider.observations.some(item => item.authority_ref === authorityRef && item.status === 'current')),
        '失败用例被错误签为已验证');
      expectIssue(evaluated.issues, 'component_closure_runtime_edge_evidence_missing');
    });
  }));

  for (const state of ['INCOMPLETE', 'INVALID', 'ABSENT'] as const) {
    results.push(test(`${state} completion remains distinct and cannot close Component`, () => {
      withProject(projectRoot => {
        const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions(state, projectRoot));
        assert(evaluated.closure.verdict === 'FAIL', `${state} completion 意外放行`);
        expectIssue(evaluated.issues, `component_closure_completion_${state.toLowerCase()}`);
      });
    }));
  }

  // b2d7f4e9 §3.4：closure inputs 单路。夹具经真实 writer：蓝图升 revision、reconcileChangeUnitBlueprintRefs 升指针；
  // completion 走真实 assess（不注入 verdict）。
  results.push(test('b2d7 single path: a CU re-pointed in place resolves exactly and carries forward', () => {
    withProject(projectRoot => {
      bumpClosureBlueprint(projectRoot);
      const reconciled = reconcileChangeUnitBlueprintRefs(projectRoot, 'ledger-app-blueprint');
      assert(reconciled.skipped.length === 0 && reconciled.bumped.length === 4, `升版前提不成立：${JSON.stringify(reconciled)}`);
      const inputs = resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint');
      assert(!inputs.issues.some(issue => issue.id === 'component_closure_change_unit_invalid'), inputs.issues.map(issue => `${issue.id}:${issue.message}`).join('\n'));
      assert(inputs.units.length === 4, `单路枚举丢 CU：${inputs.units.length}`);
      for (const unit of inputs.manifest.change_units) {
        assert(unit.carry_forward && unit.carry_forward_reasons.length === 0, `${unit.ref.change_unit_id} 已升版仍不贡献：${unit.carry_forward_reasons.join('；')}`);
      }
    });
  }));

  results.push(test('b2d7 single path: a carry-forwardable CU not re-pointed yet is carry_forward=false with the repoint guidance, not invalid', () => {
    withProject(projectRoot => {
      bumpClosureBlueprint(projectRoot);
      const inputs = resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint');
      assert(!inputs.issues.some(issue => issue.id === 'component_closure_change_unit_invalid'), inputs.issues.map(issue => `${issue.id}:${issue.message}`).join('\n'));
      assert(inputs.units.length === 4, `未升版 CU 被逐出输入集：${inputs.units.length}`);
      for (const unit of inputs.manifest.change_units) {
        assert(!unit.carry_forward, `${unit.ref.change_unit_id} 未升版却贡献`);
        assert(unit.carry_forward_reasons.length === 1 && unit.carry_forward_reasons[0].includes('未原位升版')
          && unit.carry_forward_reasons[0].includes('reconcileChangeUnitBlueprintRefs'), `${unit.ref.change_unit_id} 原因不对：${unit.carry_forward_reasons.join('；')}`);
      }
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', { evaluatedAt: FIXED_TIME });
      const rejected = evaluated.issues.filter(issue => issue.id === 'component_closure_carry_forward_rejected');
      assert(rejected.length === 4 && rejected.every(issue => issue.route === 'reconcile_blueprint'), `未经 reconcile_blueprint 路由：${JSON.stringify(rejected)}`);
      assert(!evaluated.issues.some(issue => issue.id.startsWith('component_closure_feature_projection_invalid:')), '未升版 CU 仍拿旧蓝图 ref 过施工投影');
      assert(evaluated.closure.verdict === 'FAIL', '未升版 CU 让 closure 放行');
    });
  }));

  results.push(test('b2d7 ★5 single path: a CU whose design_ref target was removed stays carry_forward=false with the unresolvable reason', () => {
    withProject(projectRoot => {
      bumpClosureBlueprint(projectRoot, bp => {
        const drop = (value: unknown): unknown => Array.isArray(value)
          ? value.filter(item => asRecord(item)?.relation_id !== 'domain-owned-by-module'
            && asRecord(item)?.question_id !== 'q-relation-domain-module').map(drop)
          : asRecord(value) ? Object.fromEntries(Object.entries(value as object).map(([key, item]) => [key, drop(item)])) : value;
        Object.assign(bp, drop(bp));
      });
      assert(reconcileChangeUnitBlueprintRefs(projectRoot, 'ledger-app-blueprint').bumped.length === 0, '前提：carry-forward 失败时不升版');
      const inputs = resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint');
      assert(!inputs.issues.some(issue => issue.id === 'component_closure_change_unit_invalid'), inputs.issues.map(issue => `${issue.id}:${issue.message}`).join('\n'));
      const refresh = inputs.manifest.change_units.find(unit => unit.ref.change_unit_id === 'ledger-refresh')!;
      assert(!refresh.carry_forward, 'target 删除后仍贡献');
      assert(refresh.carry_forward_reasons.some(reason => reason.includes('未原位升版')), refresh.carry_forward_reasons.join('；'));
      assert(refresh.carry_forward_reasons.some(reason => reason.includes('relation:domain-owned-by-module') && reason.includes('不可解析')),
        `缺 carry-forward 不通过原因：${refresh.carry_forward_reasons.join('；')}`);
    });
  }));

  // codex r1 P1-2：原位升版改变被引用 CU 的 revision / artifact_sha256，supersedes 的精确引用须同批维护。
  const setSupersedes = (projectRoot: string, id: string, targetId: string, edit?: (unit: BlueprintRecord) => void): void => {
    const target = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').find(item => item.changeUnit.change_unit_id === targetId)!;
    const file = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', id, 'change-unit.yaml');
    const unit = YAML.parse(fs.readFileSync(file, 'utf8')) as BlueprintRecord;
    unit.supersedes = createChangeUnitRef(target);
    edit?.(unit);
    fs.writeFileSync(file, YAML.stringify(unit), 'utf8');
  };
  const unitsById = (projectRoot: string) => new Map(enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').map(item => [String(item.changeUnit.change_unit_id), item]));

  results.push(test('b2d7 re-point keeps a supersedes chain (consumer → recovery → summary) exact across the bump', () => {
    withProject(projectRoot => {
      setSupersedes(projectRoot, 'ledger-recovery', 'ledger-summary');
      setSupersedes(projectRoot, 'ledger-consumer', 'ledger-recovery');
      assert(!resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint').issues.some(issue => issue.id === 'component_closure_supersedes_invalid'), '前提：升版前 supersedes 精确');
      bumpClosureBlueprint(projectRoot);
      const reconciled = reconcileChangeUnitBlueprintRefs(projectRoot, 'ledger-app-blueprint');
      assert(reconciled.skipped.length === 0 && reconciled.bumped.length === 4, `升版前提不成立：${JSON.stringify(reconciled)}`);
      const inputs = resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint');
      assert(!inputs.issues.some(issue => issue.id.startsWith('component_closure_supersedes')), inputs.issues.map(issue => `${issue.id}:${issue.message}`).join('\n'));
      const byId = unitsById(projectRoot);
      for (const [id, target] of [['ledger-recovery', 'ledger-summary'], ['ledger-consumer', 'ledger-recovery']]) {
        assert(JSON.stringify(byId.get(id)!.changeUnit.supersedes) === JSON.stringify(createChangeUnitRef(byId.get(target)!)), `${id}.supersedes 未指向 ${target} 升版后身份`);
      }
      const retired = new Map(inputs.manifest.change_units.map(unit => [unit.ref.change_unit_id, unit.retired_by]));
      assert(retired.get('ledger-summary') === 'ledger-recovery' && retired.get('ledger-recovery') === 'ledger-consumer', `退役关系丢失：${JSON.stringify([...retired])}`);
    });
  }));

  results.push(test('b2d7 active set: B on the current blueprint exactly supersedes A on the old one → A stays retired in closure and out of the ready set', () => {
    withProject(projectRoot => {
      bumpClosureBlueprint(projectRoot);
      const current = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const identity = { revision: Number(current.blueprint.revision), source_fingerprint: String(current.blueprint.source_fingerprint), artifact_sha256: current.artifactSha256 };
      setSupersedes(projectRoot, 'ledger-consumer', 'ledger-summary', unit => {
        const refs = [unit.component_blueprint_ref, ...asRecords(unit.design_refs), ...asRecords(unit.touches).map(touch => touch.design_ref)];
        for (const ref of refs) Object.assign(asRecord(ref)!, identity);
        unit.revision = Number(unit.revision) + 1;
      });
      const reconciled = reconcileChangeUnitBlueprintRefs(projectRoot, 'ledger-app-blueprint');
      assert(reconciled.skipped.some(item => item.change_unit_id === 'ledger-summary' && item.reasons[0].startsWith('superseded_by_unbumped')), JSON.stringify(reconciled));
      const inputs = resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint');
      const summary = inputs.manifest.change_units.find(unit => unit.ref.change_unit_id === 'ledger-summary');
      assert(summary && !summary.current && summary.retired_by === 'ledger-consumer', `closure 未把 A 记为 retired：${JSON.stringify(summary)}`);
      assert(!inputs.issues.some(issue => issue.id.startsWith('component_closure_supersedes')), inputs.issues.map(issue => issue.id).join(', '));
      assert(!deriveChangeUnitReadySet(projectRoot, 'ledger-app-blueprint').units.some(unit => unit.changeUnit.change_unit_id === 'ledger-summary'), '退役 A 仍进推进');
    });
  }));

  results.push(test('b2d7 re-point: a CU retired by a referrer that is not bumped in this batch is not bumped either', () => {
    withProject(projectRoot => {
      // consumer 三处指针身份不一致（契约变化，本批跳过）且 supersedes summary → summary 若升版，consumer 的精确引用即失效。
      setSupersedes(projectRoot, 'ledger-consumer', 'ledger-summary', unit => {
        asRecords(unit.design_refs)[0]!.artifact_sha256 = 'sha256:' + '1'.repeat(64);
      });
      bumpClosureBlueprint(projectRoot);
      const summaryBytes = unitsById(projectRoot).get('ledger-summary')!.bytes;
      const reconciled = reconcileChangeUnitBlueprintRefs(projectRoot, 'ledger-app-blueprint');
      assert(reconciled.skipped.some(item => item.change_unit_id === 'ledger-consumer'), `前提：consumer 应跳过：${JSON.stringify(reconciled)}`);
      const pinned = reconciled.skipped.find(item => item.change_unit_id === 'ledger-summary');
      assert(pinned?.reasons.some(reason => reason.includes('ledger-consumer')), `被未升版 CU 精确引用的 summary 仍升版：${JSON.stringify(reconciled)}`);
      assert(unitsById(projectRoot).get('ledger-summary')!.bytes.equals(summaryBytes), 'summary 字节被改写');
      const inputs = resolveComponentClosureInputs(projectRoot, 'ledger-app-blueprint');
      assert(!inputs.issues.some(issue => issue.id === 'component_closure_supersedes_invalid'), inputs.issues.map(issue => `${issue.id}:${issue.message}`).join('\n'));
    });
  }));

  results.push(test('missing cross-CU combination evidence fails despite VALID individual completion', () => {
    withProject(projectRoot => {
      mutateCanonicalUnit(projectRoot, 'ledger-consumer', unit => {
        const section = asRecord(unit.construction_mapping)!;
        for (const mapping of [
        ...asRecords(section.predicate_mappings),
        ...asRecords(section.provide_mappings),
        ...asRecords(section.design_ref_mappings),
      ]) {
        mapping.implementation_refs = ['src/ledger/ClosureFixture.ts#alternateComponentClosure'];
        if (Object.prototype.hasOwnProperty.call(mapping, 'test_refs')) {
          mapping.test_refs = ['test/ledger/closure.test.ts#alternateComponentClosure'];
        }
        if (Object.prototype.hasOwnProperty.call(mapping, 'verification_refs')) {
          mapping.verification_refs = ['test/ledger/closure.test.ts#alternateComponentClosure'];
        }
      }
      });
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(evaluated.closure.verdict === 'FAIL', '独立 completion 误替代组合证据');
      expectIssue(evaluated.issues, 'component_closure_dependency_assembly_unverified');
    });
  }));

  results.push(test('runtime flow must be constructed in every owning Feature state_management', () => {
    withProject(projectRoot => {
      mutateRuntimeFlow(projectRoot, flow => { asRecord(flow.contracts)!.state_management = []; });
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      expectIssue(evaluated.issues, 'component_closure_runtime_flow_unconstructed');
      assert(evaluated.closure.verdict === 'FAIL', 'runtime 施工断链意外放行');
    });
  }));

  results.push(test('runtime local objects derive distinct mapping and evidence identities instead of one flow placeholder', () => {
    withProject(projectRoot => {
      const closure = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure;
      const rows = closure.coverage_rows.filter(row => ['runtime_mutation', 'runtime_publication', 'runtime_subscription', 'runtime_consumer'].includes(row.kind));
      assert(rows.length === 4, `runtime local rows=${rows.length}`);
      assert(new Set(rows.flatMap(row => row.feature_mapping_refs)).size >= 4, 'runtime local objects 仍复用同一 flow mapping');
      assert(rows.every(row => row.evidence_identities.length > 0), 'runtime local object 缺精确 evidence identity');
      assert(new Set(rows.flatMap(row => row.evidence_identities)).size === rows.reduce((sum, row) => sum + row.evidence_identities.length, 0), 'runtime local evidence identity 被跨义务复用');
    });
  }));

  results.push(test('read-only initial-load flow derives no fake mutation/publication/subscription obligations', () => {
    withProject(projectRoot => {
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(evaluated.issues.length === 0, evaluated.issues.map(issue => issue.id).join(', '));
      assert(!evaluated.closure.coverage_rows.some(row => ['runtime_mutation', 'runtime_publication', 'runtime_subscription'].includes(row.kind)), 'read-only flow 被强造写入/发布/订阅义务');
    }, blueprint => {
      const runtime = asRecords(blueprint.design_views).find(view => view.view_id === 'runtime')!;
      const flow = asRecords(runtime.runtime_data_flows)[0];
      flow.triggers = asRecords(flow.triggers).filter(trigger => trigger.kind === 'cold_start');
      flow.mutations = [];
      flow.publications = [];
      flow.subscriptions = [];
      for (const consumer of asRecords(flow.consumers)) delete consumer.update_ref;
      const assessment = asRecord(asRecord(blueprint.app_lens)?.runtime_flow_trigger_assessment)!;
      asRecord(assessment.user_mutation_refreshes_other_consumers)!.applies = false;
    });
  }));

  for (const runtimeBreak of [
    { id: 'missing-initial-load', mutate: (state: BlueprintRecord) => { asRecords(state.consumers)[0].initial_load_ref = 'initial-load:absent'; } },
    { id: 'propagation', mutate: (state: BlueprintRecord) => { asRecords(state.mutations)[0].publication_ref = 'publication:not-real'; } },
    { id: 'late-snapshot', mutate: (state: BlueprintRecord) => { asRecords(state.subscriptions)[0].replay_or_snapshot = 'missing snapshot'; } },
    { id: 'persistence-recovery', mutate: (state: BlueprintRecord) => { asRecords(state.mutations)[0].recovery_ref = 'recovery:absent'; } },
    { id: 'subscription-cleanup', mutate: (state: BlueprintRecord) => { asRecords(state.subscriptions)[0].cleanup = 'keeps the listener forever'; } },
    { id: 'state-owner', mutate: (state: BlueprintRecord) => { state.owner_ref = 'view:runtime/node:ledger-store'; } },
    { id: 'consumer-refresh', mutate: (state: BlueprintRecord) => { asRecords(state.consumers)[0].update_ref = 'publication:not-real'; } },
  ]) {
    results.push(test(`runtime production entry rejects ${runtimeBreak.id} break`, () => {
      withProject(projectRoot => {
        mutateRuntimeFlow(projectRoot, flow => runtimeBreak.mutate(asRecords(asRecord(flow.contracts)?.state_management)[0]));
        const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
        assert(evaluated.closure.verdict === 'FAIL', `${runtimeBreak.id} runtime break 意外放行`);
        assert(evaluated.issues.some(issue => issue.id.startsWith('component_closure_feature_projection_invalid:')
          || issue.id === 'component_closure_runtime_local_edge_unconstructed'), `${runtimeBreak.id} 未报告实际运行边缺口`);
      });
    }));
  }

  results.push(test('dangling exact dependency and temporary asset without exit fail assembly closure', () => {
    withProject(projectRoot => {
      const consumerFile = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'ledger-consumer', 'change-unit.yaml');
      const consumer = YAML.parse(fs.readFileSync(consumerFile, 'utf8')) as BlueprintRecord;
      asRecords(consumer.requires)[0].from_change_unit_id = 'missing-provider';
      fs.writeFileSync(consumerFile, YAML.stringify(consumer), 'utf8');
      const blueprintFile = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
      const blueprint = YAML.parse(fs.readFileSync(blueprintFile, 'utf8')) as BlueprintRecord;
      const decisionsAndGaps = asRecord(blueprint.decisions_and_gaps)!;
      const decisions = asRecords(decisionsAndGaps.decisions);
      decisionsAndGaps.decisions = [...decisions, {
        decision_id: 'temporary-ledger-adapter',
        kind: 'temporary_asset',
        status: 'decided_with_authority',
        owner: 'ledger-team',
        needed_by: 'component-closure',
        verification_refs: ['test/ledger/closure.test.ts#verifyTemporaryAsset'],
        knowledge_refs: ['doc/architecture.yaml#decision:seam-shape'],
      }];
      fs.writeFileSync(blueprintFile, YAML.stringify(blueprint), 'utf8');
      prepareCompleteProject(projectRoot);
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      expectIssue(evaluated.issues, 'change_unit_dependency_provider_missing');
      expectIssue(evaluated.issues, 'component_closure_temporary_asset_exit_missing');
    });
  }));

  results.push(test('unresolved stable knowledge placement remains a blocker and recovers through writers', knowledgePlacementRoundtrip));

  results.push(test('existing knowledge file without the exact stable conclusion identity cannot pass writeback', () => {
    withProject(projectRoot => {
      const architecture = path.join(projectRoot, 'doc', 'architecture.yaml');
      fs.writeFileSync(architecture, 'component: ledger\nauthority: LedgerRepository\n# decision:seam-shape is only a comment\n', 'utf8');
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      expectIssue(evaluated.issues, 'component_closure_knowledge_unresolved');
      assert(evaluated.closure.verdict === 'FAIL', '仅文件存在被误当作稳定结论已归位');
    });
  }));

  results.push(test('authoritative establish_seam closes only with four distinct resolvable decision-test proofs', () => {
    withProject(projectRoot => {
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(!evaluated.issues.some(issue => issue.id.startsWith('component_closure_seam_')), evaluated.issues.map(issue => issue.id).join(', '));
      const proofRows = evaluated.closure.coverage_rows.filter(row => row.kind.startsWith('evolution_seam_') && row.kind !== 'evolution_seam_decision');
      assert(proofRows.length === 4, `seam proof rows=${proofRows.length}`);
      assert(proofRows.every(row => row.evidence_identities.length > 0 && row.observation === 'covered'), '四项 proof 未各自闭合');
    }, blueprint => {
      const decision = asRecords(asRecord(blueprint.decisions_and_gaps)?.decisions).find(item => item.decision_id === 'seam-shape')!;
      decision.human_decision = 'establish_seam';
      decision.failure_semantics = 'block';
      decision.closure_proofs = {
        contract_compatibility: 'test/ledger/closure.test.ts#proveSeamContractCompatibility',
        provider_replacement: 'test/ledger/closure.test.ts#proveSeamProviderReplacement',
        absence_failure: 'test/ledger/closure.test.ts#proveSeamAbsenceFailure',
        consumer_no_bypass: 'test/ledger/closure.test.ts#proveSeamConsumerNoBypass',
      };
      decision.tests = Object.values(asRecord(decision.closure_proofs)!);
    });
  }));

  results.push(test('establish_seam requires four exact test proofs and ignores source-string lookalikes', () => {
    withProject(projectRoot => {
      fs.appendFileSync(path.join(projectRoot, 'src', 'ledger', 'ClosureFixture.ts'), '\n// ConcreteLedgerProvider and LedgerDataSource are unrelated text, not a no-bypass proof.\n', 'utf8');
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      expectIssue(evaluated.issues, 'component_closure_seam_proof_unresolvable');
    }, blueprint => {
      const decision = asRecords(asRecord(blueprint.decisions_and_gaps)?.decisions).find(item => item.decision_id === 'seam-shape')!;
      decision.human_decision = 'establish_seam';
      decision.failure_semantics = 'block';
      decision.provider = 'ConcreteLedgerProvider';
      decision.stable_contract = 'LedgerDataSource';
      decision.closure_proofs = {
        contract_compatibility: 'test/ledger/closure.test.ts#proveSeamContractCompatibility',
        provider_replacement: 'test/ledger/closure.test.ts#proveSeamProviderReplacement',
        absence_failure: 'test/ledger/closure.test.ts#proveSeamAbsenceFailure',
        consumer_no_bypass: 'test/ledger/closure.test.ts#missingNoBypassProof',
      };
      decision.tests = Object.values(asRecord(decision.closure_proofs)!);
    });
  }));

  results.push(test('exact supersedes conflicts and structural cycles fail closed without a migration table', () => {
    withProject(projectRoot => {
      const loaded = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint');
      const summaryRef = createChangeUnitRef(loaded.find(item => item.changeUnit.change_unit_id === 'ledger-summary')!);
      for (const id of ['ledger-consumer', 'ledger-recovery']) {
        const file = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', id, 'change-unit.yaml');
        const unit = YAML.parse(fs.readFileSync(file, 'utf8')) as BlueprintRecord;
        unit.supersedes = summaryRef;
        fs.writeFileSync(file, YAML.stringify(unit), 'utf8');
      }
      prepareCompleteProject(projectRoot);
      expectIssue(evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).issues, 'component_closure_supersedes_conflict');

      const after = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint');
      const consumerRef = createChangeUnitRef(after.find(item => item.changeUnit.change_unit_id === 'ledger-consumer')!);
      const recoveryRef = createChangeUnitRef(after.find(item => item.changeUnit.change_unit_id === 'ledger-recovery')!);
      const consumerFile = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'ledger-consumer', 'change-unit.yaml');
      const recoveryFile = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'ledger-recovery', 'change-unit.yaml');
      const consumer = YAML.parse(fs.readFileSync(consumerFile, 'utf8')) as BlueprintRecord;
      const recovery = YAML.parse(fs.readFileSync(recoveryFile, 'utf8')) as BlueprintRecord;
      consumer.supersedes = recoveryRef;
      recovery.supersedes = consumerRef;
      fs.writeFileSync(consumerFile, YAML.stringify(consumer), 'utf8');
      fs.writeFileSync(recoveryFile, YAML.stringify(recovery), 'utf8');
      prepareCompleteProject(projectRoot);
      expectIssue(evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).issues, 'component_closure_supersedes_cycle');
    });
  }));

  results.push(test('keep_direct is not treated as an approved host seam', () => {
    withProject(projectRoot => {
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      assert(!evaluated.closure.coverage_rows.some(row => row.kind.startsWith('evolution_seam_')), 'keep_direct 生成了四项接缝证明');
      assert(!evaluated.issues.some(issue => issue.id.startsWith('component_closure_seam_')), 'keep_direct 被 seam checker 误挡');
    });
  }));

  results.push(test('required UI provider absence fails while optional human provider absence degrades', () => {
    withProject(projectRoot => {
      const requiredMissing = evaluationOptions('VALID', projectRoot);
      requiredMissing.evidenceProviders = [
        provider('automated-construction-evidence', true),
        provider('ui-device-visual-evidence', false),
        provider('human-acceptance-risk', false),
      ];
      const failed = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', requiredMissing).closure;
      assert(failed.verdict === 'FAIL', 'required UI/device provider 缺失被降级放行');
      const complete = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot)).closure;
      assert(failed.input_fingerprint !== complete.input_fingerprint, 'Provider exit/absence 未使 closure input fingerprint stale');
      assert(complete.verdict === 'PASS_WITH_DEGRADATION', 'optional human provider 缺失未形成诚实 degradation');
      assert(complete.degradations.some(item => item.degradation_id.includes('human-acceptance-risk')), '缺 optional provider degradation');
    });
  }));

  results.push(test('duplicate contradictory evidence provider fails closed without selecting inputs or verdict', () => {
    withProject(projectRoot => {
      const options = evaluationOptions('VALID', projectRoot);
      options.evidenceProviders = [
        provider('automated-construction-evidence', true),
        provider('automated-construction-evidence', false),
        provider('ui-device-visual-evidence', true),
        provider('human-acceptance-risk', false),
      ];
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', options);
      expectIssue(evaluated.issues, 'component_closure_provider_authority_conflict');
      assert(evaluated.closure.verdict === 'FAIL', '重复权威 provider 被注册顺序洗白');
    });
  }));

  results.push(test('P3 evaluation is read-only over P1/P2/Feature and cannot claim Capability E2E', () => {
    withProject(projectRoot => {
      const protectedFiles = [
        componentBlueprintPath(projectRoot, 'ledger-app-blueprint'),
        ...enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').map(item => item.canonicalPath),
      ];
      const before = protectedFiles.map(file => fs.readFileSync(file));
      const evaluated = evaluateComponentClosure(projectRoot, 'ledger-app-blueprint', evaluationOptions('VALID', projectRoot));
      protectedFiles.forEach((file, index) => assert(fs.readFileSync(file).equals(before[index]), `P3 反写上游：${file}`));
      assert(!Object.prototype.hasOwnProperty.call(evaluated.closure, 'capability_e2e'), 'Component closure 越权声明 Capability E2E');
      assert(!Object.prototype.hasOwnProperty.call(evaluated.closure, 'p2_ready_set'), 'Component closure 写入 P2 ready state');
    });
  }));

  results.push(test('component-closure Skill resolves through the existing skills index SSOT', () => {
    const frameworkRoot = path.resolve(__dirname, '..', '..', '..');
    clearSkillsIndexCache();
    const resolved = resolveSkillPath(frameworkRoot, 'component-closure');
    assert(resolved.skillMdFrameworkRel === 'skills/project/component-closure/SKILL.md', `Skill 未接入索引：${resolved.skillMdFrameworkRel}`);
  }));

  return results;
}
import { fingerprintBlueprintSources } from '../../scripts/utils/blueprint-discovery';
