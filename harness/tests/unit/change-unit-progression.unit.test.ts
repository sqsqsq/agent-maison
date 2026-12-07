import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { execFileSync, spawnSync } from 'child_process';
import { ArchitectureDsl, LEGACY_DEFAULT_DSL, clearFrameworkConfigCache, featureDir } from '../../config';
import { checkChangeUnitFeatureProjection, deriveModifiableModules } from '../../scripts/utils/change-unit-feature-projection';
import checkSpecPhase, { checkChangeUnitBoundSpecScope } from '../../scripts/check-spec';
import checkPlanPhase, { checkChangeUnitBoundPlanScope } from '../../scripts/check-plan';
import { loadFrameworkConfig, resolveFeatureArtifact } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';
import { fingerprintBlueprintSources } from '../../scripts/utils/blueprint-discovery';
import { loadCanonicalBlueprint, resolveBlueprintCandidateRefFromLoaded } from '../../scripts/utils/component-blueprint-path';
import { validateComponentClosureKnowledge } from '../../scripts/utils/component-closure-knowledge';
import type { CheckContext, CheckResult } from '../../scripts/utils/types';
import { BlueprintRecord, ComponentBlueprintRef, asRecord, asRecords } from '../../scripts/utils/component-blueprint-model';
import { resolveComponentBlueprintRef } from '../../scripts/utils/component-blueprint-path';
import { checkCanonicalChangeUnit } from '../../scripts/check-change-unit';
import {
  ChangeUnitResolutionError,
  asChangeUnitArtifact,
  createChangeUnitRef,
  deriveChangeUnitFeatureId,
  enumerateCanonicalChangeUnits,
  loadCanonicalChangeUnit,
  parseChangeUnitFeatureId,
  resolveChangeUnitRef,
} from '../../scripts/utils/change-unit-path';
import { ChangeUnitRecord } from '../../scripts/utils/change-unit-model';
import { validateChangeUnit } from '../../scripts/utils/change-unit-validator';
import { validateChangeUnitDesign } from '../../scripts/utils/change-unit-design-gate';
import {
  DagProjectionLike,
  validateChangeUnitFeatureProjection,
} from '../../scripts/utils/change-unit-feature-projection';
import { ContractsSpec, AcceptanceSpec } from '../../scripts/utils/types';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { observeChangeUnitCompletion, ChangeUnitCompletionState } from '../../scripts/utils/change-unit-completion';
import { assessFeature, type FeatureAssessment } from '../../scripts/utils/feature-assessment';
import { prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { deriveChangeUnitBlockers } from '../../scripts/utils/change-unit-blockers';
import { detectChangeUnitDependencyCycles, evaluateChangeUnitDependencies } from '../../scripts/utils/change-unit-dependencies';
import { evaluateChangeUnitCarryForward } from '../../scripts/utils/change-unit-reconciliation';
import { deriveChangeUnitReadySet, isSilentProgressStall } from '../../scripts/utils/change-unit-ready-set';
import { selectNextChangeUnit } from '../../scripts/utils/change-unit-selection';
import {
  deriveChangeUnitProgressionDecision,
  inspectActiveChangeUnitRuns,
} from '../../scripts/utils/change-unit-progress-loop';
import { runLegacyProgressionFixture, type ChangeUnitGoalHandoff } from '../utils/legacy-change-unit-progression-fixture';
import {
  ChangeUnitCandidateRejected,
  acceptChangeUnitCandidate,
  dropUnacceptedChangeUnitCandidates,
  validateChangeUnitProviderBoundary,
} from '../../scripts/utils/change-unit-provider-boundary';
import {
  ChangeUnitDecompositionRejected,
  acceptChangeUnitDecomposition,
  deriveDesignPreparationReadiness,
  evaluateConstructionEntry,
  evaluateDesignPreparationEntry,
} from '../../scripts/utils/change-unit-design-preparation';
import { validateChangeUnitEvolutionSeam } from '../../scripts/utils/change-unit-evolution-seam';
import { clearSkillsIndexCache, resolveSkillPath } from '../../scripts/utils/resolve-skill-path';

interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

const VALID_PROJECT = path.resolve(__dirname, '..', 'fixtures', 'component-blueprint', 'valid');
const VALID_CU_PATH = path.join(VALID_PROJECT, 'doc', 'features', 'ledger-app-blueprint', 'ledger-refresh', 'change-unit.yaml');
const CHANGE_UNIT_FIXTURES = path.resolve(__dirname, '..', 'fixtures', 'change-unit');
function test(name: string, body: () => void): UnitCaseResult {
  const endUnitCase = beginUnitCase(name);
  if (!endUnitCase) return discoveryResult(name);
  try {
    body();
    return { name, ok: true };
  } catch (error) {
    return { name, ok: false, error: (error as Error).stack ?? (error as Error).message };
  } finally { endUnitCase(); }
}

async function asyncTest(name: string, body: () => Promise<void>): Promise<UnitCaseResult> {
  const endUnitCase = beginUnitCase(name);
  if (!endUnitCase) return discoveryResult(name);
  try {
    await body();
    return { name, ok: true };
  } catch (error) {
    return { name, ok: false, error: (error as Error).stack ?? (error as Error).message };
  } finally { endUnitCase(); }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function validChangeUnit(): ChangeUnitRecord {
  return YAML.parse(fs.readFileSync(VALID_CU_PATH, 'utf8')) as ChangeUnitRecord;
}

function issueIds(cu: ChangeUnitRecord, canonicalPath = VALID_CU_PATH): string[] {
  return validateChangeUnit(cu, { projectRoot: VALID_PROJECT, canonicalPath }).map(item => item.id);
}

function withTempProject(body: (projectRoot: string, cuPath: string) => void): void {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-p2-cu-'));
  try {
    fs.cpSync(VALID_PROJECT, temp, { recursive: true });
    body(temp, path.join(temp, 'doc', 'features', 'ledger-app-blueprint', 'ledger-refresh', 'change-unit.yaml'));
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function sha256(filePath: string): string {
  return `sha256:${crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')}`;
}

function rebindBlueprintHash(cu: ChangeUnitRecord, artifactSha256: string): void {
  (cu.component_blueprint_ref as ChangeUnitRecord).artifact_sha256 = artifactSha256;
  for (const ref of cu.design_refs as ChangeUnitRecord[]) ref.artifact_sha256 = artifactSha256;
  for (const touch of cu.touches as ChangeUnitRecord[]) {
    (touch.design_ref as ChangeUnitRecord).artifact_sha256 = artifactSha256;
  }
}

function expectIssue(ids: string[], expected: string): void {
  assert(ids.includes(expected), `缺期望诊断 ${expected}；实际 ${ids.join(', ')}`);
}

function projectionContracts(projectRoot: string, changeUnitId = 'ledger-refresh'): {
  feature: string;
  contracts: ContractsSpec;
  acceptance: AcceptanceSpec;
  dags: DagProjectionLike[];
} {
  const loaded = loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', changeUnitId);
  const cu = loaded.changeUnit;
  const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', changeUnitId);
  const implementationRef = 'src/ledger/LedgerFeature.ets';
  const testRef = 'test/ledger/LedgerFeature.test.ets';
  fs.mkdirSync(path.join(projectRoot, 'src', 'ledger'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'test', 'ledger'), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, implementationRef), 'export const ledgerFeature = true;\n', 'utf8');
  fs.writeFileSync(path.join(projectRoot, testRef), 'export const ledgerFeatureTest = true;\n', 'utf8');
  const flowRef = (cu.design_refs as ComponentBlueprintRef[]).find(ref => ref.target.kind === 'flow');
  const contracts = {
    feature,
    source: 'P2 fixture',
    version: '1',
    modules: [], module_dependencies: {}, data_models: [], interfaces: [], components: [], files: [implementationRef],
    change_unit: {
      change_unit_ref: createChangeUnitRef(loaded),
      predicate_mappings: (cu.target_predicates as ChangeUnitRecord[]).map(item => ({
        predicate_id: String(item.predicate_id), implementation_refs: [implementationRef], test_refs: [testRef],
      })),
      provide_mappings: (cu.provides as ChangeUnitRecord[]).map(item => ({
        provide_id: String(item.provide_id), implementation_refs: [implementationRef], test_refs: [testRef],
      })),
      design_ref_mappings: (cu.design_refs as ComponentBlueprintRef[]).map(ref => ({
        design_ref: clone(ref), implementation_refs: [implementationRef], verification_refs: [testRef],
      })),
    },
    state_management: flowRef ? [{
      data: 'ledger', scope: 'component', decorator: 'none', holder: 'LedgerStore', module: 'ledger',
      design_ref: clone(flowRef), owner_ref: 'view:runtime/node:ledger-repository', contract_refs: ['contract:create-entry-v1'],
      ordered_steps: ['persist mutation', 'publish snapshot', 'refresh consumer'],
      lifecycle_triggers: ['process_recreation'],
      failure_recovery: { strategy: 'reload repository snapshot' },
      mutations: [{ mutation_id: 'add-entry', kind: 'user', publication_ref: 'publication:ledger-changed', recovery_ref: 'recovery:reload-ledger' }],
      publications: [{ publication_id: 'ledger-changed' }],
      subscriptions: [{ subscription_id: 'ledger-page-subscription', consumer_ref: 'consumer:ledger-page', publication_ref: 'publication:ledger-changed', replay_or_snapshot: 'latest', cleanup: 'detach observer' }],
      consumers: [{ consumer_id: 'ledger-page', initial_load_ref: 'initial-load:repository-snapshot', update_ref: 'publication:ledger-changed' }],
    }] : [],
  } as unknown as ContractsSpec;
  const acceptance = {
    feature, source: 'P2 fixture', version: '1', boundaries: [],
    criteria: [{
      id: 'AC-P2', prd_function: null, priority: 'P0', description: 'refresh and recover', testable: true,
      verification_steps: ['persist', 'publish'], expected_result: 'consumer refreshed', ut_layer: 'unit', ut_focus: 'flow',
    }],
  } as AcceptanceSpec;
  return { feature, contracts, acceptance, dags: [{ dag: { use_case: 'ledger-refresh', branches: ['success'] } }] };
}

function bindFeatureContracts(projectRoot: string, feature: string, contracts: ContractsSpec, withUseCases = true): void {
  const dir = featureDir(projectRoot, feature);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'contracts.yaml'), YAML.stringify(contracts), 'utf8');
  if (withUseCases) {
    fs.writeFileSync(path.join(dir, 'use-cases.yaml'), YAML.stringify({
      schema_version: '2', feature, use_cases: [{ id: 'ledger-refresh', coordinator: 'LedgerFeature.run', ui_bindings: [], state_model: { phases: ['start', 'done'] }, branches: [{ id: 'success', when: 'persisted', expected_phase_seq: ['start', 'done'], linked_acceptance: ['AC-P2'] }] }],
    }), 'utf8');
  }
}

function progressionUnits(): ReturnType<typeof asChangeUnitArtifact>[] {
  const base = asChangeUnitArtifact(validChangeUnit());
  const make = (id: string, priority: number, provideId: string, requires: ChangeUnitRecord[] = []) => {
    const unit = clone(base);
    unit.change_unit_id = id;
    unit.priority = priority;
    unit.provides = [{ provide_id: provideId, description: `${id} output` }];
    unit.requires = requires as unknown as typeof unit.requires;
    for (const predicate of unit.target_predicates) predicate.provide_ids = [provideId];
    unit.blockers = [];
    return unit;
  };
  const a = make('a-foundation', 10, 'foundation-ready');
  const b = make('b-consumer', 20, 'consumer-ready', [{ require_id: 'need-foundation', from_change_unit_id: 'a-foundation', provide_id: 'foundation-ready' }]);
  const c = make('c-recovery', 30, 'recovery-ready', [{ require_id: 'need-consumer', from_change_unit_id: 'b-consumer', provide_id: 'consumer-ready' }]);
  const d = make('d-summary', 20, 'summary-ready', [{ require_id: 'need-foundation-summary', from_change_unit_id: 'a-foundation', provide_id: 'foundation-ready' }]);
  return [a, b, c, d];
}

function completionAdapter(state: Map<string, ChangeUnitCompletionState>) {
  return {
    projectionExists: (_root: string, feature: string) => (state.get(feature) ?? 'ABSENT') !== 'ABSENT',
    successfulTerminalRunExists: () => false,
    resolveExpected: () => ({ expectedTrack: 'full', expectedChain: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'] }),
    // 单元级注入（§6 #14：只限局部单测；lifecycle 类测试必须过真实 assessFeature）。
    assess: (input: { feature: string }): FeatureAssessment => {
      const verdict = state.get(input.feature) ?? 'INVALID';
      const reasons = [`fixture=${verdict}`];
      return {
        record: verdict === 'VALID' || verdict === 'INCOMPLETE' ? { state: 'ok', run_id: null, generated_at: null, reasons: [] } : { state: 'broken', run_id: null, generated_at: null, reasons },
        obligations: verdict === 'INCOMPLETE' ? [{ id: 'fixture-obligation', kind: 'fixture', owner_phase: 'plan', applicability: 'required', status: 'uncovered', class: 'binding', reason: reasons[0] }] : [],
        blocking: [],
        complete: verdict === 'VALID',
      };
    },
  };
}

export async function runAll(): Promise<UnitCaseResult[]> {
  const results: UnitCaseResult[] = [];

  results.push(test('canonical CU passes artifact and constructability production entrypoint', () => {
    const result = checkCanonicalChangeUnit(VALID_PROJECT, 'ledger-app-blueprint', 'ledger-refresh');
    assert(result.issues.length === 0, `valid CU 意外失败：${result.issues.map(item => item.id).join(', ')}`);
    assert(result.design?.verdict === 'constructable', 'valid CU 未得到 constructable');
  }));

  results.push(test('canonical fixture set contains dependent vertical CUs, distinct Features, tie candidates and a structured blocker', () => {
    const loaded = enumerateCanonicalChangeUnits(VALID_PROJECT, 'ledger-app-blueprint');
    const units = loaded.map(item => asChangeUnitArtifact(item.changeUnit));
    assert(units.length === 4, `预期 4 个 canonical CU，实际 ${units.length}`);
    const featureIds = new Set(units.map(unit => deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id)));
    assert(featureIds.size === units.length, 'canonical fixtures 的派生 Feature identity 不唯一');
    const consumer = units.find(unit => unit.change_unit_id === 'ledger-consumer')!;
    const recovery = units.find(unit => unit.change_unit_id === 'ledger-recovery')!;
    const summary = units.find(unit => unit.change_unit_id === 'ledger-summary')!;
    assert(consumer.requires[0].from_change_unit_id === 'ledger-refresh' && recovery.requires[0].from_change_unit_id === 'ledger-consumer', 'A→B→C fixture dependency 不完整');
    assert(consumer.priority === summary.priority, '独立 same-priority fixture 缺失');
    assert(summary.blockers.length === 1 && summary.blockers[0].observation === 'human', '当前结构化 blocker fixture 缺失');
    for (const unit of units) {
      const result = checkCanonicalChangeUnit(VALID_PROJECT, 'ledger-app-blueprint', unit.change_unit_id);
      assert(result.issues.length === 0, `${unit.change_unit_id} fixture 未通过生产入口：${result.issues.map(item => item.id).join(',')}`);
    }
  }));

  results.push(test('CU Feature identity is injective, reversible, and cannot be authored', () => {
    const a = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
    const b = deriveChangeUnitFeatureId('ledger-other', 'ledger-refresh');
    assert(a !== b, '跨工作区 Feature id 冲突');
    assert(JSON.stringify(parseChangeUnitFeatureId(a)) === JSON.stringify({ blueprintId: 'ledger-app-blueprint', changeUnitId: 'ledger-refresh' }), 'Feature id 不可逆');
    const cu = validChangeUnit();
    cu.feature_id = a;
    expectIssue(issueIds(cu), 'change_unit_forbidden_authority_field');
  }));

  results.push(test('canonical enumeration is stable, sorted, and ignores non-CU subdirectories', () => {
    withTempProject(projectRoot => {
      const dir = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint');
      // 非 CU 辅助子目录（无 change-unit.yaml）必须忽略
      fs.mkdirSync(path.join(dir, 'notes-dir'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'notes-dir', 'notes.md'), 'not a CU\n', 'utf8');
      // 新 CU 子目录
      const second = validChangeUnit();
      second.change_unit_id = 'aaa-first';
      second.blueprint_id = 'ledger-app-blueprint';
      fs.mkdirSync(path.join(dir, 'aaa-first'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'aaa-first', 'change-unit.yaml'), YAML.stringify(second), 'utf8');
      const ids = enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').map(item => item.changeUnit.change_unit_id);
      assert(ids.join(',') === 'aaa-first,ledger-consumer,ledger-recovery,ledger-refresh,ledger-summary', `枚举不稳定：${ids.join(',')}`);
    });
  }));

  results.push(test('path identity and provenance authority mismatches fail closed', () => {
    // M5A：blueprint_id 是路径身份——根 blueprint_id 与目录路径段不一致 → path identity mismatch
    const cu = validChangeUnit();
    cu.blueprint_id = 'other-blueprint';
    expectIssue(issueIds(cu), 'change_unit_path_identity_mismatch');
    // component_id 只做所有权核验：root/owner 不一致 → owner mismatch（fail-closed）
    const ownerCu = validChangeUnit();
    ownerCu.component_id = 'other';
    expectIssue(issueIds(ownerCu), 'change_unit_blueprint_owner_mismatch');
    const providerCu = validChangeUnit();
    (providerCu.provenance as ChangeUnitRecord).source_ref = 'provider:auto-decomposer';
    expectIssue(issueIds(providerCu), 'change_unit_provenance_authority_invalid');
    const selfClaimed = validChangeUnit();
    (selfClaimed.provenance as ChangeUnitRecord).source_ref = 'does-not-exist';
    (selfClaimed.provenance as ChangeUnitRecord).evidence_strength = 'authoritative';
    expectIssue(issueIds(selfClaimed), 'change_unit_provenance_source_unrecognized');
    const acceptedExternal = validChangeUnit();
    (acceptedExternal.provenance as ChangeUnitRecord).source_kind = 'interface';
    (acceptedExternal.provenance as ChangeUnitRecord).source_ref = 'contracts/ledger-api.yaml#/operations/createEntry';
    assert(!issueIds(acceptedExternal).some(id => id.startsWith('change_unit_provenance_')), 'P1 已承认的权威契约来源被误拒');
    const observedAsAuthority = validChangeUnit();
    (observedAsAuthority.provenance as ChangeUnitRecord).source_kind = 'code';
    (observedAsAuthority.provenance as ChangeUnitRecord).source_ref = 'src/ledger/LedgerRepository.ts';
    expectIssue(issueIds(observedAsAuthority), 'change_unit_provenance_authority_invalid');
  }));

  results.push(test('second blueprint ownership and mixed revision refs fail closed', () => {
    const cu = validChangeUnit();
    const ref = (cu.design_refs as ChangeUnitRecord[])[0];
    ref.revision = 1;
    expectIssue(issueIds(cu), 'change_unit_blueprint_identity_mismatch');
    (cu as ChangeUnitRecord).component_blueprint_refs = [cu.component_blueprint_ref];
    expectIssue(issueIds(cu), 'change_unit_schema_invalid');
  }));

  results.push(test('unsafe intermediate state and empty horizontal shell fail closed', () => {
    const unsafe = validChangeUnit();
    (unsafe.safe_intermediate_state as ChangeUnitRecord).recovery_refs = [];
    expectIssue(issueIds(unsafe), 'change_unit_safe_intermediate_state_invalid');
    const shell = validChangeUnit();
    shell.provides = [];
    shell.design_refs = [];
    shell.touches = [];
    shell.target_predicates = [];
    expectIssue(issueIds(shell), 'change_unit_provides_missing');
    expectIssue(issueIds(shell), 'change_unit_design_refs_missing');
  }));

  results.push(test('raw-byte CU ref rejects tampering', () => {
    withTempProject((projectRoot, cuPath) => {
      const loaded = loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh');
      const ref = createChangeUnitRef(loaded);
      fs.appendFileSync(cuPath, '\n# tampered\n', 'utf8');
      let code = '';
      try { resolveChangeUnitRef(projectRoot, ref); } catch (error) { code = (error as ChangeUnitResolutionError).code; }
      assert(code === 'change_unit_identity_mismatch', `tamper 未被 raw-byte hash 捕获：${code}`);
    });
  }));

  results.push(test('derived Feature directory cannot be rebound or silently adopted', () => {
    withTempProject(projectRoot => {
      const featureId = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
      const boundFeatureDir = featureDir(projectRoot, featureId);
      fs.mkdirSync(boundFeatureDir, { recursive: true });
      fs.writeFileSync(path.join(boundFeatureDir, 'contracts.yaml'), YAML.stringify({
        change_unit: {
          change_unit_ref: {
            artifact: 'change-unit@1', component_id: 'ledger', change_unit_id: 'other-unit', revision: 1,
            artifact_sha256: `sha256:${'a'.repeat(64)}`,
          },
        },
      }), 'utf8');
      const ref = createChangeUnitRef(loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh'));
      let code = '';
      try { resolveChangeUnitRef(projectRoot, ref); } catch (error) { code = (error as ChangeUnitResolutionError).code; }
      assert(code === 'change_unit_feature_binding_conflict', `重复 Feature binding 未阻断：${code}`);
    });
  }));

  results.push(test('dangling design ref is rejected by the P1 resolver', () => {
    for (const wrongTarget of [{ id: 'not-real' }, { view_id: 'development' }]) {
      const cu = validChangeUnit();
      const ref = (cu.design_refs as ComponentBlueprintRef[])[0];
      Object.assign(ref.target, wrongTarget);
      const result = validateChangeUnitDesign(VALID_PROJECT, cu);
      assert(result.issues.some(issue => issue.id === 'change_unit_design_ref_unresolvable' && issue.path === '$.design_refs[0]'
        && issue.route === 'reconcile_blueprint'), JSON.stringify(result));
    }
  }));

  results.push(test('design gate respects unpublished resolver targets and rechecks authority on every call', () => {
    withTempProject(projectRoot => {
      const snapshot = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const draft = structuredClone(snapshot.blueprint);
      const development = asRecords(draft.design_views).find(view => view.view_id === 'development')!;
      development.nodes = [...asRecords(development.nodes), { ...asRecords(development.nodes)[0], node_id: 'unpublished-owner' }];
      const cu = validChangeUnit();
      const refs = cu.design_refs as ComponentBlueprintRef[];
      const ref: ComponentBlueprintRef = { ...refs[0], target: { kind: 'node', view_id: 'development', id: 'unpublished-owner' } };
      refs.push(ref);
      const calls: unknown[] = [];
      const candidate = validateChangeUnitDesign(projectRoot, cu, { resolveBlueprintRef(root, value) {
        assert(root === projectRoot, 'custom resolver receives its original project root');
        calls.push(value);
        return resolveBlueprintCandidateRefFromLoaded(snapshot, draft, value);
      } });
      assert(candidate.verdict === 'constructable' && calls.length === refs.length + 1 && calls.at(-1) === ref, JSON.stringify(candidate));
      expectIssue(validateChangeUnitDesign(projectRoot, cu).issues.map(issue => issue.id), 'change_unit_design_ref_unresolvable');
      refs.pop();
      assert(validateChangeUnitDesign(projectRoot, cu).verdict === 'constructable', 'unchanged canonical inputs should resolve');
      const source = path.join(projectRoot, 'contracts/ledger-api.yaml');
      fs.writeFileSync(source, fs.readFileSync(source, 'utf8').replace('type: decimal-string', 'type: string'));
      assert(loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint').artifactSha256 === snapshot.artifactSha256, 'only the external authority changed');
      const changed = validateChangeUnitDesign(projectRoot, cu);
      assert(changed.issues.some(issue => issue.id === 'change_unit_blueprint_unresolvable' && issue.message.includes('blueprint_contract_authority_mismatch')), JSON.stringify(changed));
    });
  }));

  results.push(test('unselected scenario remains checked context without becoming a delivery selection', () => {
    const cu = validChangeUnit();
    cu.design_refs = (cu.design_refs as ComponentBlueprintRef[])
      .filter(ref => !(ref.target.kind === 'node' && ref.target.view_id === 'scenarios'));
    const result = validateChangeUnitDesign(VALID_PROJECT, cu);
    assert(result.verdict === 'constructable', JSON.stringify(result.issues));
    assert(result.requiredAddresses.some(address => address.startsWith('view:scenarios/')), 'dependency must remain in the derived closure');
    assert(!(cu.design_refs as ComponentBlueprintRef[]).some(ref => ref.target.view_id === 'scenarios'), 'validation must not rewrite the selection');
  }));

  results.push(test('current open decision blocks but unrelated future gap does not', () => {
    const valid = validateChangeUnitDesign(VALID_PROJECT, validChangeUnit());
    assert(valid.verdict === 'constructable', '闭包外 cloud-sync future gap 不应阻塞当前 CU');
    withTempProject((projectRoot, cuPath) => {
      const blueprintPath = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'blueprint', 'component-blueprint.yaml');
      const blueprint = YAML.parse(fs.readFileSync(blueprintPath, 'utf8')) as ChangeUnitRecord;
      const decisions = ((blueprint.decisions_and_gaps as ChangeUnitRecord).decisions as ChangeUnitRecord[]);
      decisions[0].status = 'open_decision';
      fs.writeFileSync(blueprintPath, YAML.stringify(blueprint), 'utf8');
      const cu = YAML.parse(fs.readFileSync(cuPath, 'utf8')) as ChangeUnitRecord;
      rebindBlueprintHash(cu, sha256(blueprintPath));
      fs.writeFileSync(cuPath, YAML.stringify(cu), 'utf8');
      const result = validateChangeUnitDesign(projectRoot, cu);
      assert(result.verdict === 'reconcile_blueprint', `当前 open decision 未回 P1：${result.verdict}`);
    });
  }));

  results.push(test('blueprint hash/schema drift and invalidating construction facts route reconciliation', () => {
    withTempProject(projectRoot => {
      const blueprintPath = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'blueprint', 'component-blueprint.yaml');
      assert(validateChangeUnitDesign(projectRoot, validChangeUnit()).verdict === 'constructable', 'first call validates the unchanged blueprint');
      fs.appendFileSync(blueprintPath, '\n# drift\n', 'utf8');
      const result = validateChangeUnitDesign(projectRoot, validChangeUnit());
      expectIssue(result.issues.map(item => item.id), 'change_unit_blueprint_unresolvable');
    });
    const result = validateChangeUnitDesign(VALID_PROJECT, validChangeUnit(), { blueprintInvalidatingFacts: ['host owner changed'] });
    expectIssue(result.issues.map(item => item.id), 'change_unit_blueprint_reconciliation_required');
  }));

  results.push(test('Feature loader and projection accept complete ID-only mappings', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      fixture.contracts.state_management!.push({
        data: 'unrelated-local-state', scope: 'page', decorator: 'none', holder: 'LocalPage', module: 'ledger',
      });
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const loaded = new SpecLoader(
        projectRoot,
        undefined,
        path.join(projectRoot, 'doc', 'features'),
        path.resolve(__dirname, '..', '..', '..'),
      ).loadFeatureSpec(fixture.feature);
      assert(loaded.contracts?.change_unit?.predicate_mappings.length === 6, 'loader 未保留/归一 CU mappings');
      const result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, loaded.contracts, fixture.acceptance, true, 'ut', fixture.dags);
      assert(result.issues.length === 0, `完整施工投影失败：${result.issues.map(item => item.id).join(', ')}`);
      assert(result.useCasesRequired && result.dagRequired, '复杂运行时义务未机械派生');
    });
  }));

  results.push(test('c6a3d918 UT planned refs consume real files and symbols without rewriting contracts', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      for (const mapping of fixture.contracts.change_unit!.predicate_mappings) {
        mapping.implementation_refs = mapping.implementation_refs.map(ref => `planned:${ref}`);
        mapping.test_refs = mapping.test_refs.map(ref => `planned:${ref}`);
      }
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const before = JSON.stringify(fixture.contracts);
      const check = () => validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'ut', fixture.dags);
      assert(check().issues.length === 0, 'planned 已落地引用应通过 UT');
      assert(JSON.stringify(fixture.contracts) === before, '不得改冻结契约');
      fixture.contracts.change_unit!.predicate_mappings[0].implementation_refs = ['planned:src/ledger/LedgerFeature.ets#NotRealSymbol'];
      assert(!check().issues.some(item => item.id === 'change_unit_mapping_symbol_missing'), 'private symbol forecasts are not implementation verdicts');
      const location = checkChangeUnitFeatureProjection({ projectRoot, feature: fixture.feature, phase: 'ut', featureSpec: { feature: fixture.feature, contracts: fixture.contracts, acceptance: fixture.acceptance, useCases: {} } } as unknown as CheckContext, 'ut', fixture.dags);
      assert(location.some(item => item.status === 'WARN' && item.details?.includes('NotRealSymbol')), JSON.stringify(location));
      fixture.contracts.change_unit!.predicate_mappings[0].test_refs = ['planned:test/ledger/NotReal.test.ets'];
      expectIssue(check().issues.map(item => item.id), 'change_unit_mapping_file_missing');
      fixture.contracts.change_unit!.predicate_mappings[0].implementation_refs = ['planned:../outside.ets'];
      expectIssue(check().issues.map(item => item.id), 'change_unit_mapping_path_invalid');
    });
  }));

  results.push(test('standalone Feature without change_unit_ref keeps existing behavior', () => {
    const standalone = { feature: 'standalone', source: 'fixture', version: '1', modules: [], module_dependencies: {}, data_models: [], interfaces: [], components: [], files: [] } as unknown as ContractsSpec;
    const result = validateChangeUnitFeatureProjection(VALID_PROJECT, 'standalone', standalone, undefined, false, 'plan');
    assert(!result.applicable && result.issues.length === 0, 'standalone Feature 被 P2 强制补 CU/蓝图');
  }));

  results.push(test('stale ref, copied definitions, missing and unknown mappings fail closed', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      (fixture.contracts.change_unit!.change_unit_ref as unknown as ChangeUnitRecord).artifact_sha256 = `sha256:${'f'.repeat(64)}`;
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      let result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      expectIssue(result.issues.map(item => item.id), 'change_unit_identity_mismatch');

      const valid = projectionContracts(projectRoot);
      (valid.contracts.change_unit as unknown as ChangeUnitRecord).purpose = 'copied';
      valid.contracts.change_unit!.predicate_mappings.pop();
      valid.contracts.change_unit!.provide_mappings.push({ provide_id: 'not-real', implementation_refs: ['x'], test_refs: ['y'] });
      bindFeatureContracts(projectRoot, valid.feature, valid.contracts);
      result = validateChangeUnitFeatureProjection(projectRoot, valid.feature, valid.contracts, valid.acceptance, true, 'plan');
      const ids = result.issues.map(item => item.id);
      expectIssue(ids, 'change_unit_definition_copied');
      expectIssue(ids, 'change_unit_predicate_mapping_missing');
      expectIssue(ids, 'change_unit_provide_mapping_unknown');
    });
  }));

  results.push(test('parallel runtime authority and runtime chain gaps fail closed', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      (fixture.contracts as unknown as ChangeUnitRecord).runtime_flow_slices = [];
      const state = fixture.contracts.state_management![0];
      state.publications!.push({ publication_id: 'orphan' });
      state.consumers!.push({ consumer_id: 'orphan' });
      delete state.subscriptions![0].cleanup;
      state.mutations![0].kind = 'background';
      delete state.mutations![0].recovery_ref;
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      const ids = result.issues.map(item => item.id);
      expectIssue(ids, 'change_unit_parallel_runtime_authority');
      expectIssue(ids, 'change_unit_runtime_orphan_publication');
      expectIssue(ids, 'change_unit_runtime_orphan_consumer');
      expectIssue(ids, 'change_unit_runtime_subscription_lifecycle_missing');
      expectIssue(ids, 'change_unit_runtime_background_recovery_missing');
    });
  }));

  results.push(test('construction refs must resolve through safe project paths and real symbols/tests/verifications', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      fixture.contracts.change_unit!.predicate_mappings[0].implementation_refs = ['../outside.ets'];
      fixture.contracts.change_unit!.predicate_mappings[0].test_refs = ['test:not-real'];
      fixture.contracts.change_unit!.provide_mappings[0].implementation_refs = ['src/ledger/LedgerFeature.ets#NotRealSymbol'];
      fixture.contracts.change_unit!.design_ref_mappings[0].verification_refs = ['verify:not-real'];
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const result = validateChangeUnitFeatureProjection(
        projectRoot,
        fixture.feature,
        fixture.contracts,
        fixture.acceptance,
        true,
        'coding',
        fixture.dags,
      );
      const ids = result.issues.map(item => item.id);
      expectIssue(ids, 'change_unit_mapping_path_invalid');
      expectIssue(ids, 'change_unit_mapping_ref_unconsumable');
      assert(!ids.includes('change_unit_mapping_symbol_missing'), 'private location uncertainty must not eclipse real invalid paths and verification refs');
    });
  }));

  results.push(test('runtime construction must preserve P1 stable ids instead of inventing a closed fake chain', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      const state = fixture.contracts.state_management![0];
      state.mutations = [{ mutation_id: 'invented-mutation', kind: 'user', publication_ref: 'publication:invented', recovery_ref: 'recovery:invented' }];
      state.publications = [{ publication_id: 'invented' }];
      state.subscriptions = [{
        subscription_id: 'invented-subscription',
        consumer_ref: 'consumer:invented',
        publication_ref: 'publication:invented',
        replay_or_snapshot: 'latest',
        cleanup: 'detach',
      }];
      state.consumers = [{ consumer_id: 'invented', initial_load_ref: 'initial-load:invented', update_ref: 'publication:invented' }];
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan', fixture.dags);
      expectIssue(result.issues.map(item => item.id), 'change_unit_runtime_stable_id_mismatch');
    });
  }));

  results.push(test('Feature phase projection reuses the current P1 design gate', () => {
    withTempProject((projectRoot, cuPath) => {
      const cu = YAML.parse(fs.readFileSync(cuPath, 'utf8')) as ChangeUnitRecord;
      (cu.design_refs as ComponentBlueprintRef[])[0].target.id = 'not-real-in-current-blueprint';
      fs.writeFileSync(cuPath, YAML.stringify(cu), 'utf8');
      const fixture = projectionContracts(projectRoot);
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan', fixture.dags);
      expectIssue(result.issues.map(item => item.id), 'change_unit_design_ref_unresolvable');
    });
  }));

  results.push(test('mechanically required use-case and DAG cannot be authored away', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts, false);
      let result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, false, 'plan');
      expectIssue(result.issues.map(item => item.id), 'change_unit_use_cases_required');
      result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'ut', []);
      expectIssue(result.issues.map(item => item.id), 'change_unit_dag_required');
    });
  }));

  results.push(test('unit acceptance with multiple verification steps independently requires a DAG', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      const state = fixture.contracts.state_management![0];
      delete state.ordered_steps;
      delete state.failure_recovery;
      delete state.lifecycle_triggers;
      fixture.acceptance.criteria[0].verification_steps = ['invoke boundary', 'assert observable result'];
      fixture.acceptance.criteria[0].ut_layer = 'unit';
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const result = validateChangeUnitFeatureProjection(
        projectRoot,
        fixture.feature,
        fixture.contracts,
        fixture.acceptance,
        true,
        'ut',
        [],
      );
      assert(result.useCasesRequired, 'acceptance 多步事实未派生 use-case');
      assert(result.dagRequired, 'unit acceptance 多步事实未独立派生 DAG');
      expectIssue(result.issues.map(item => item.id), 'change_unit_dag_required');
    });
  }));

  results.push(test('simple read-only CU does not require fake mutation, subscription, use-case or DAG', () => {
    withTempProject((projectRoot, cuPath) => {
      const source = validChangeUnit();
      source.change_unit_id = 'read-only';
      const blueprintPath = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'blueprint', 'component-blueprint.yaml');
      const blueprint = YAML.parse(fs.readFileSync(blueprintPath, 'utf8')) as ChangeUnitRecord;
      const developmentView = (blueprint.design_views as ChangeUnitRecord[])
        .find(view => view.view_id === 'development')!;
      const isolatedNode = clone((developmentView.nodes as ChangeUnitRecord[])[0]);
      isolatedNode.node_id = 'ledger-read-model';
      isolatedNode.design_basis_refs = ['decision:seam-shape'];
      (developmentView.nodes as ChangeUnitRecord[]).push(isolatedNode);
      blueprint.source_fingerprint = fingerprintBlueprintSources(blueprint);
      for (const result of asRecords(blueprint.derived_results)) result.source_fingerprint = blueprint.source_fingerprint;
      fs.writeFileSync(blueprintPath, YAML.stringify(blueprint), 'utf8');
      const developmentRef = (source.design_refs as ComponentBlueprintRef[])
        .find(ref => ref.target.kind === 'node' && ref.target.view_id === 'development')!;
      const decisionRef = (source.design_refs as ComponentBlueprintRef[])
        .find(ref => ref.target.kind === 'decision')!;
      developmentRef.target.id = 'ledger-read-model';
      developmentRef.artifact_sha256 = sha256(blueprintPath);
      decisionRef.artifact_sha256 = developmentRef.artifact_sha256;
      (source.component_blueprint_ref as ComponentBlueprintRef).artifact_sha256 = developmentRef.artifact_sha256;
      source.design_refs = [developmentRef, decisionRef];
      for (const ref of [source.component_blueprint_ref as ComponentBlueprintRef, developmentRef, decisionRef]) ref.source_fingerprint = String(blueprint.source_fingerprint);
      source.touches = [{ owner: 'ledger-team', design_ref: developmentRef, write_refs: ['planned:src/ledger/read.ts'] }];
      const readOnlyDir = path.join(path.dirname(path.dirname(cuPath)), 'read-only');
      fs.mkdirSync(readOnlyDir, { recursive: true });
      fs.writeFileSync(path.join(readOnlyDir, 'change-unit.yaml'), YAML.stringify(source), 'utf8');
      const fixture = projectionContracts(projectRoot, 'read-only');
      fixture.contracts.state_management = [{ data: 'ledger-read', scope: 'page', decorator: 'none', holder: 'LedgerPage', module: 'ledger' }];
      fixture.acceptance.criteria[0].verification_steps = ['read snapshot'];
      fixture.acceptance.criteria[0].description = 'read current snapshot';
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts, false);
      const result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, false, 'ut', []);
      assert(result.issues.length === 0, `read-only 被迫制造流：${result.issues.map(item => `${item.id}:${item.message}`).join(', ')}`);
      assert(!result.useCasesRequired && !result.dagRequired, 'read-only 不应派生复杂流产物');
    });
  }));

  results.push(test('first host evolution seam rejects an empty provider abstraction', () => {
    withTempProject((projectRoot, cuPath) => {
      const blueprintPath = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'blueprint', 'component-blueprint.yaml');
      const blueprint = YAML.parse(fs.readFileSync(blueprintPath, 'utf8')) as BlueprintRecord;
      const decision = (asRecord(blueprint.decisions_and_gaps)!.decisions as BlueprintRecord[])
        .find(item => item.decision_id === 'seam-shape')!;
      decision.human_decision = 'establish_seam';
      decision.closure_proofs = {
        contract_compatibility: 'test/ledger/closure.test.ts#proveSeamContractCompatibility',
        provider_replacement: 'test/ledger/closure.test.ts#proveSeamProviderReplacement',
        absence_failure: 'test/ledger/closure.test.ts#proveSeamAbsenceFailure',
        consumer_no_bypass: 'test/ledger/closure.test.ts#proveSeamConsumerNoBypass',
      };
      decision.tests = Object.values(asRecord(decision.closure_proofs)!);
      fs.writeFileSync(blueprintPath, YAML.stringify(blueprint), 'utf8');
      const cu = YAML.parse(fs.readFileSync(cuPath, 'utf8')) as ChangeUnitRecord;
      const artifactSha256 = sha256(blueprintPath);
      (cu.component_blueprint_ref as ComponentBlueprintRef).artifact_sha256 = artifactSha256;
      for (const ref of cu.design_refs as ComponentBlueprintRef[]) ref.artifact_sha256 = artifactSha256;
      const provider = (cu.target_predicates as ChangeUnitRecord[]).find(item => item.role === 'provider')!;
      provider.description = 'Store';
      fs.writeFileSync(cuPath, YAML.stringify(cu), 'utf8');
      const fixture = projectionContracts(projectRoot);
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan', fixture.dags);
      expectIssue(result.issues.map(item => item.id), 'change_unit_evolution_empty_abstraction');
    });
  }));

  results.push(test('completion adapter distinguishes ABSENT, VALID, INCOMPLETE and INVALID', () => {
    const unit = asChangeUnitArtifact(validChangeUnit());
    const feature = deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id);
    for (const expected of ['ABSENT', 'VALID', 'INCOMPLETE', 'INVALID'] as ChangeUnitCompletionState[]) {
      const observation = observeChangeUnitCompletion(VALID_PROJECT, unit, completionAdapter(new Map([[feature, expected]])));
      assert(observation.state === expected, `completion ${expected} 被折叠为 ${observation.state}`);
    }
  }));

  results.push(test('successful terminal Goal run without completion evidence is INVALID, never ABSENT', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const runDir = path.join(featureDir(projectRoot, fixture.feature), 'goal-runs', '20260820T000000Z-a1b2c3');
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(path.join(runDir, 'manifest.json'), '{}\n', 'utf8');
      fs.writeFileSync(path.join(runDir, 'events.jsonl'), [
        JSON.stringify({ ts: '2026-08-20T00:00:00Z', type: 'run_start' }),
        JSON.stringify({ ts: '2026-08-20T00:01:00Z', type: 'run_end', status: 'CHAIN_SLICE_COMPLETED' }),
        '',
      ].join('\n'), 'utf8');
      const observation = observeChangeUnitCompletion(projectRoot, asChangeUnitArtifact(loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh').changeUnit));
      assert(observation.state === 'INVALID', `成功终局缺 completion 被降为 ${observation.state}`);
    });
  }));

  results.push(test('corrupt goal run (started but manifest destroyed) is INVALID with forensic reason, never ABSENT', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const runDir = path.join(featureDir(projectRoot, fixture.feature), 'goal-runs', '20260820T000000Z-c0ffee');
      fs.mkdirSync(runDir, { recursive: true });
      fs.writeFileSync(path.join(runDir, 'events.jsonl'), `${JSON.stringify({ ts: '2026-08-20T00:00:00Z', type: 'run_start' })}\n`, 'utf8');
      const observation = observeChangeUnitCompletion(projectRoot, asChangeUnitArtifact(loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh').changeUnit));
      assert(observation.state === 'INVALID', `corrupt run 被折叠为 ${observation.state}`);
      assert(observation.reasons.some(reason => reason.includes('20260820T000000Z-c0ffee') && reason.includes('损坏')), `corrupt 法证文案缺失：${observation.reasons.join(';')}`);
    });
  }));

  results.push(test('progress loop inspection routes corrupt run to blocked and ignores bootstrap-only residue', () => {
    withTempProject(projectRoot => {
      const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh').changeUnit);
      const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
      const runsDir = path.join(featureDir(projectRoot, feature), 'goal-runs');
      const bootstrapDir = path.join(runsDir, '20260820T000001Z-b00t');
      fs.mkdirSync(bootstrapDir, { recursive: true });
      fs.writeFileSync(path.join(bootstrapDir, 'detach.log'), 'bootstrap only\n', 'utf8');
      let inspection = inspectActiveChangeUnitRuns(projectRoot, [unit]);
      assert(inspection.active.length === 0 && inspection.corrupt.length === 0, 'bootstrap-only 残留被误判 active/corrupt');
      const corruptDir = path.join(runsDir, '20260820T000002Z-dead');
      fs.mkdirSync(corruptDir, { recursive: true });
      fs.writeFileSync(path.join(corruptDir, 'events.jsonl'), `${JSON.stringify({ ts: '2026-08-20T00:00:00Z', type: 'run_start' })}\n`, 'utf8');
      inspection = inspectActiveChangeUnitRuns(projectRoot, [unit]);
      assert(inspection.corrupt.length === 1 && inspection.corrupt[0].runId === '20260820T000002Z-dead', `corrupt run 未被巡检点名：${JSON.stringify(inspection)}`);
      const state = new Map([[feature, 'ABSENT' as ChangeUnitCompletionState]]);
      const ready = deriveChangeUnitReadySet(projectRoot, 'ledger-app-blueprint', { units: [unit], completion: completionAdapter(state) });
      const decision = deriveChangeUnitProgressionDecision(ready, inspection);
      assert(decision.action === 'blocked', `corrupt run 未阻断推进：${decision.action}`);
      assert(decision.reasons.some(reason => reason.includes('20260820T000002Z-dead') && reason.includes('人工核查该目录')), `blocked 未透传法证文案：${decision.reasons.join(';')}`);
    });
    // 隔离断言：readySet 干净（本会 select_one），blocked 只能来自决策级 corrupt 分支——
    // 防止 completion 侧 corrupt→INVALID 的纵深防御掩护本分支被删。
    const cleanUnits = progressionUnits().slice(0, 1);
    const cleanState = new Map(cleanUnits.map(item => [deriveChangeUnitFeatureId(item.blueprint_id, item.change_unit_id), 'ABSENT' as ChangeUnitCompletionState]));
    const cleanReady = deriveChangeUnitReadySet(VALID_PROJECT, 'ledger-app-blueprint', { units: cleanUnits, completion: completionAdapter(cleanState) });
    assert(cleanReady.ready.length === 1, '隔离前提不成立：干净 readySet 本应恰有一个 ready 候选');
    const isolated = deriveChangeUnitProgressionDecision(cleanReady, {
      active: [],
      corrupt: [{ featureId: 'isolated-feature', runId: 'run-isolated', reason: '目录已有 events/progress/phases 证据但 manifest.json 缺失——曾启动的 run 被破坏' }],
    });
    assert(isolated.action === 'blocked' && isolated.reasons.some(reason => reason.includes('run-isolated') && reason.includes('人工核查该目录')), `决策级 corrupt 分支未独立生效：${isolated.action}:${isolated.reasons.join(';')}`);
  }));

  results.push(test('INCOMPLETE completion never re-enters ready; its uncovered obligations are legal blockers', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh').changeUnit);
      const state = new Map([[fixture.feature, 'INCOMPLETE' as ChangeUnitCompletionState]]);
      const ready = deriveChangeUnitReadySet(projectRoot, 'ledger-app-blueprint', { units: [unit], completion: completionAdapter(state) });
      const blockers = ready.units[0].blockers.filter(item => item.id === 'change_unit_completion_incomplete');
      assert(ready.ready.length === 0, 'INCOMPLETE CU 被当作可重开的新施工进入 ready');
      assert(blockers.length > 0 && blockers.every(item => item.legal) && blockers.some(item => item.message.includes('fixture-obligation')),
        `uncovered 义务未作 legal blocker：${ready.units[0].blockers.map(item => `${item.id}:${item.message}`).join(',')}`);
      assert(!ready.silentProgressStall, 'INCOMPLETE 被报成静默停滞');
    });
  }));

  results.push(test('invalid canonical CU never enters ready or completed handoff', () => {
    const unit = clone(progressionUnits()[0]);
    (unit as unknown as ChangeUnitRecord).ready = true;
    const state = new Map([[deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), 'ABSENT' as ChangeUnitCompletionState]]);
    const ready = deriveChangeUnitReadySet(VALID_PROJECT, 'ledger-app-blueprint', { units: [unit], completion: completionAdapter(state) });
    assert(ready.ready.length === 0 && !ready.allCompleted, '非法 CU 进入 ready/completed handoff');
    assert(ready.units[0].blockers.some(item => item.id === 'change_unit_forbidden_authority_field'), 'ready 未复用 CU validator');
  }));

  results.push(test('exact dependencies and stable selector preserve independent same-priority candidates', () => {
    const units = progressionUnits();
    const state = new Map(units.map(unit => [deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), unit.change_unit_id === 'a-foundation' ? 'VALID' as const : 'ABSENT' as const]));
    const ready = deriveChangeUnitReadySet(VALID_PROJECT, 'ledger-app-blueprint', { units, completion: completionAdapter(state) });
    assert(ready.ready.map(item => item.change_unit_id).join(',') === 'b-consumer,d-summary', `same-priority ready set 错误：${ready.ready.map(item => item.change_unit_id).join(',')}`);
    assert(selectNextChangeUnit(ready.ready)?.change_unit_id === 'b-consumer', 'selector 未按 priority + stable id');
    const bad = clone(units[1]);
    bad.requires[0].provide_id = 'goal_requires:foundation-ready';
    const dependency = evaluateChangeUnitDependencies(bad, units, ready.completionById, ready.carryForwardById);
    expectIssue(dependency.issues.map(item => item.id), 'change_unit_dependency_provide_mismatch');
  }));

  results.push(test('cycle, legal blocker and silent stall are explicit', () => {
    const units = progressionUnits().slice(0, 3);
    units[0].requires = [{ require_id: 'cycle', from_change_unit_id: 'c-recovery', provide_id: 'recovery-ready' }];
    assert(detectChangeUnitDependencyCycles(units).length === 1, 'dependency cycle 未检出');
    const blocked = clone(units[0]);
    blocked.blockers = [{
      blocker_id: 'approval', gate: 'execution', owner: 'release-owner', reason: 'approval pending',
      unlock_condition: 'approval revision advances', observation: 'human', source_refs: ['approval:ledger'],
      source_revision: 'r1', authority_ref: 'authority:release-owner',
    }];
    assert(deriveChangeUnitBlockers(blocked, { projectRoot: VALID_PROJECT })[0].active, 'human blocker 被自报解除');
    const escaped = clone(progressionUnits()[0]);
    escaped.blockers = [{
      blocker_id: 'escaped-file', gate: 'execution', owner: 'build-owner', reason: 'wait for file',
      unlock_condition: 'project file exists', observation: 'machine', source_refs: ['probe:escaped-file'],
      probe: { kind: 'file_exists', ref: '../../../../../package.json', expected: 'present' },
    }];
    const escapedProbe = deriveChangeUnitBlockers(escaped, { projectRoot: VALID_PROJECT })[0];
    assert(escapedProbe.active && !escapedProbe.legal && escapedProbe.reason.includes('不得包含'), '工程外 file_exists probe 解除了 blocker');
    const escapedState = new Map([[deriveChangeUnitFeatureId(escaped.blueprint_id, escaped.change_unit_id), 'ABSENT' as ChangeUnitCompletionState]]);
    const escapedReady = deriveChangeUnitReadySet(VALID_PROJECT, 'ledger-app-blueprint', {
      units: [escaped], completion: completionAdapter(escapedState),
    });
    assert(escapedReady.ready.length === 0, '工程外 file_exists probe 使 CU 进入 ready');
    assert(isSilentProgressStall({ unfinishedPredicateCount: 1, readyCount: 0, legalBlockerCount: 0 }), 'silent_progress_stall 未识别');
  }));

  results.push(test('completed provides carry forward only while every historical target remains admitted', () => {
    const current = evaluateChangeUnitCarryForward(VALID_PROJECT, asChangeUnitArtifact(validChangeUnit()));
    assert(current.allowed, `当前 targets 不应失效：${current.reasons.join(';')}`);
    const replaced = asChangeUnitArtifact(validChangeUnit());
    replaced.design_refs[0].target.id = 'replaced-stable-id';
    const stale = evaluateChangeUnitCarryForward(VALID_PROJECT, replaced);
    assert(!stale.allowed && stale.reasons.some(reason => reason.includes('不可解析')), '替换/缺失 target 未路由 P1');
  }));

  results.push(test('carry-forward preserves historical blueprint identity across current blueprint replacement', () => {
    withTempProject(projectRoot => {
      const historical = asChangeUnitArtifact(validChangeUnit());
      const blueprintPath = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'blueprint', 'component-blueprint.yaml');
      const blueprint = YAML.parse(fs.readFileSync(blueprintPath, 'utf8')) as ChangeUnitRecord;
      blueprint.blueprint_id = 'replacement-blueprint';
      fs.writeFileSync(blueprintPath, YAML.stringify(blueprint), 'utf8');
      const verdict = evaluateChangeUnitCarryForward(projectRoot, historical);
      // M5A：in-place 改根 blueprint_id 触发 loader 的 path↔yaml blueprint 身份校验（fail-closed）
      assert(!verdict.allowed && verdict.reasons.some(reason => reason.includes('blueprint identity 不一致')),
        'carry-forward 擅自把历史 ref 改绑到 replacement blueprint');
    });
  }));

  results.push(test('CU revision drift stales future mapping without rewriting completed history', () => {
    withTempProject((projectRoot, cuPath) => {
      const before = fs.readFileSync(cuPath, 'utf8');
      const loaded = loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh');
      const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
      const contracts = projectionContracts(projectRoot).contracts;
      bindFeatureContracts(projectRoot, feature, contracts);
      const next = clone(loaded.changeUnit);
      next.revision = 2;
      fs.writeFileSync(cuPath, YAML.stringify(next), 'utf8');
      // plan b2d7f4e9：CU 绑定失配由 assessFeature 的 Feature↔CU 核对判出（contracts.yaml 字节未变）。
      const assessment = assessFeature(projectRoot, feature, { expectedTrack: 'full', expectedChain: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'] });
      const binding = assessment.obligations.find(item => item.status === 'uncovered' && item.class === 'binding' && (item.reason ?? '').includes('CU 绑定失配'));
      assert(binding?.owner_phase === 'plan' && !assessment.complete, `CU revision drift 未使 plan 绑定 uncovered：${JSON.stringify(assessment.obligations)}`);
      assert(before.includes('revision: 1'), 'fixture 历史基线意外被改写');
    });
  }));

  results.push(test('Provider evolution consumes decision ref and exact require, never priority or Consumer prose', () => {
    const base = asChangeUnitArtifact(validChangeUnit());
    const decisionRef = base.design_refs.find(ref => ref.target.kind === 'decision')!;
    const decision = clone(resolveComponentBlueprintRef(VALID_PROJECT, decisionRef).target as BlueprintRecord);
    decision.human_decision = 'establish_seam';
    base.provides.push({ provide_id: 'ledger-data-source-contract', description: 'Stable LedgerDataSource contract.' });
    const baseContract = base.target_predicates.find(item => item.role === 'contract')!;
    baseContract.provide_ids = ['ledger-data-source-contract'];
    const later = clone(base);
    later.change_unit_id = 'cloud-ledger-provider';
    later.priority = -100;
    later.requires = [{ require_id: 'stable-contract', from_change_unit_id: 'ledger-refresh', provide_id: 'ledger-data-source-contract' }];
    later.target_predicates = [clone(later.target_predicates.find(item => item.role === 'provider')!)];
    later.target_predicates[0].description = 'Description changes do not establish sequence';
    const issues = validateChangeUnitEvolutionSeam(later, decisionRef, decision, [base]);
    assert(issues.length === 0, `精确 require 的 later Provider 被 priority/描述启发式误判：${issues.map(item => item.id).join(',')}`);
    const validDependency = evaluateChangeUnitDependencies(
      later,
      [base, later],
      new Map([[base.change_unit_id, { state: 'VALID', featureId: 'base', reasons: [] }]]),
      new Map([[base.change_unit_id, { allowed: true, reasons: [] }]]),
    );
    assert(validDependency.issues.length === 0, `合法 contract provide 依赖被误拒：${validDependency.issues.map(item => item.id).join(',')}`);

    const unrelated = asChangeUnitArtifact(loadCanonicalChangeUnit(VALID_PROJECT, 'ledger-app-blueprint', 'ledger-summary').changeUnit);
    later.requires = [{ require_id: 'unrelated-output', from_change_unit_id: 'ledger-summary', provide_id: 'ledger-summary-ready' }];
    expectIssue(
      validateChangeUnitEvolutionSeam(later, decisionRef, decision, [unrelated]).map(item => item.id),
      'change_unit_evolution_contract_requirement_invalid',
    );
    const invalidDependency = evaluateChangeUnitDependencies(
      later,
      [unrelated, later],
      new Map([[unrelated.change_unit_id, { state: 'VALID', featureId: 'summary', reasons: [] }]]),
      new Map([[unrelated.change_unit_id, { allowed: true, reasons: [] }]]),
    );
    assert(invalidDependency.issues.length === 0, '通用 dependency checker 不应重复推断 evolution 语义');

    const ordinaryDecisionRef = clone(decisionRef);
    ordinaryDecisionRef.target.id = 'deployment-na';
    const ordinaryDecision = resolveComponentBlueprintRef(VALID_PROJECT, ordinaryDecisionRef).target as BlueprintRecord;
    const ordinary = clone(later);
    ordinary.change_unit_id = 'ordinary-ledger-provider';
    ordinary.target_predicates.push(...base.target_predicates.filter(item => ['behavior', 'owner', 'consumer', 'recovery'].includes(item.role)).map(clone));
    ordinary.requires = [{ require_id: 'ordinary-contract', from_change_unit_id: 'ledger-refresh', provide_id: 'ledger-data-source-contract' }];
    ordinary.design_refs = ordinary.design_refs.map(ref => ref.target.kind === 'decision' ? clone(ordinaryDecisionRef) : ref);
    const ordinaryPath = path.join(VALID_PROJECT, 'doc', 'features', 'ledger-app-blueprint', 'ordinary-ledger-provider', 'change-unit.yaml');
    assert(validateChangeUnit(ordinary, { projectRoot: VALID_PROJECT, canonicalPath: ordinaryPath }).length === 0, '非 evolution Provider CU artifact 非法');
    assert(validateChangeUnitDesign(VALID_PROJECT, ordinary as unknown as ChangeUnitRecord).issues.length === 0, '非 evolution Provider CU design 非法');
    assert(validateChangeUnitEvolutionSeam(ordinary, ordinaryDecisionRef, ordinaryDecision, [base]).length === 0, '非 evolution decision 被 seam 误判');
    const ordinaryDependency = evaluateChangeUnitDependencies(
      ordinary,
      [base, ordinary],
      new Map([[base.change_unit_id, { state: 'VALID', featureId: 'base', reasons: [] }]]),
      new Map([[base.change_unit_id, { allowed: true, reasons: [] }]]),
    );
    assert(ordinaryDependency.issues.length === 0, `非 evolution 精确依赖被误挡：${ordinaryDependency.issues.map(item => item.id).join(',')}`);
  }));

  results.push(test('keep_direct evolution candidate follows ordinary CU rules without seam roles', () => {
    const base = asChangeUnitArtifact(validChangeUnit());
    const decisionRef = base.design_refs.find(ref => ref.target.kind === 'decision')!;
    const decision = resolveComponentBlueprintRef(VALID_PROJECT, decisionRef).target as BlueprintRecord;
    assert(decision.human_decision === 'keep_direct', 'fixture 必须锁定 keep_direct');
    base.target_predicates = base.target_predicates.filter(item => item.role === 'behavior');
    const issues = validateChangeUnitEvolutionSeam(base, decisionRef, decision, []);
    assert(issues.length === 0, `keep_direct 被错误要求接缝纵切：${issues.map(item => item.id).join(',')}`);
  }));

  results.push(test('selector uses Unicode code-point order rather than locale collation', () => {
    const [first, second] = progressionUnits();
    first.priority = second.priority = 10;
    first.change_unit_id = 'Z-unit';
    second.change_unit_id = 'a-unit';
    assert(selectNextChangeUnit([second, first])?.change_unit_id === 'Z-unit', 'tie-break 未按 code-point 升序');
  }));

  results.push(await asyncTest('original-request coordinator steps A to B to C from current completion without a nested CU runner', async () => {
    const units = progressionUnits().slice(0, 3);
    const state = new Map(units.map(unit => [deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), 'ABSENT' as ChangeUnitCompletionState]));
    const calls: string[] = [];
    const step = () => runLegacyProgressionFixture(VALID_PROJECT, 'ledger-app-blueprint', {
      ready: { units, completion: completionAdapter(state) },
      inspectActiveRuns: () => ({ active: [], corrupt: [] }),
      buildHandoff: (_root, unit): ChangeUnitGoalHandoff => ({
        featureId: deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id),
        canonicalPath: `fixture:${unit.change_unit_id}`,
        changeUnitRef: { artifact: 'change-unit@1', component_id: unit.component_id, blueprint_id: unit.blueprint_id, change_unit_id: unit.change_unit_id, revision: unit.revision, artifact_sha256: `sha256:${'a'.repeat(64)}` },
        componentBlueprintRef: unit.component_blueprint_ref,
        expectedTrack: 'full', expectedChain: ['spec', 'plan', 'coding', 'review', 'ut', 'testing'], requirement: unit.purpose,
      }),
      caller: async handoff => {
        calls.push(handoff.featureId);
        state.set(handoff.featureId, 'VALID');
        return { status: 'completed' };
      },
    });
    const first = await step();
    assert(Number(calls.length) === 1 && first.action === 'select_one', 'one step may not take over the original-request continuation loop');
    const second = await step();
    assert(calls.length === 2 && second.action === 'select_one', 'the same coordinator rereads current completion before selecting B');
    const result = await step();
    assert(calls.map(feature => parseChangeUnitFeatureId(feature).changeUnitId).join(',') === 'a-foundation,b-consumer,c-recovery', `推进顺序错误：${calls.join(',')}`);
    assert(result.action === 'ready_for_component_closure', `末态不应宣称 closure，仅应 handoff：${result.action}`);
  }));

  results.push(await asyncTest('caller completed without VALID completion stops as no-progress', async () => {
    const units = progressionUnits().slice(0, 1);
    const state = new Map(units.map(unit => [deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), 'ABSENT' as ChangeUnitCompletionState]));
    let calls = 0;
    const result = await runLegacyProgressionFixture(VALID_PROJECT, 'ledger-app-blueprint', {
      ready: { units, completion: completionAdapter(state) },
      inspectActiveRuns: () => ({ active: [], corrupt: [] }),
      buildHandoff: (_root, unit) => ({
        featureId: deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), canonicalPath: 'fixture',
        changeUnitRef: { artifact: 'change-unit@1', component_id: unit.component_id, blueprint_id: unit.blueprint_id, change_unit_id: unit.change_unit_id, revision: 1, artifact_sha256: `sha256:${'a'.repeat(64)}` },
        componentBlueprintRef: unit.component_blueprint_ref, expectedTrack: 'full', expectedChain: ['spec'], requirement: unit.purpose,
      }),
      caller: async () => { calls++; return { status: 'completed' }; },
    });
    assert(calls === 1, `无完成事实时同一 CU 被重复调用 ${calls} 次`);
    assert(result.action === 'blocked' && result.reasons.some(reason => reason.includes('change_unit_no_progress_after_completed')), '无进展 completed 未 fail-closed 停止');
  }));

  results.push(await asyncTest('pause or active run suppresses every second CU', async () => {
    const units = progressionUnits().slice(0, 3);
    const state = new Map(units.map(unit => [deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), 'ABSENT' as ChangeUnitCompletionState]));
    let calls = 0;
    const result = await runLegacyProgressionFixture(VALID_PROJECT, 'ledger-app-blueprint', {
      ready: { units, completion: completionAdapter(state) }, inspectActiveRuns: () => ({ active: [], corrupt: [] }),
      buildHandoff: (_root, unit) => ({
        featureId: deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), canonicalPath: 'fixture',
        changeUnitRef: { artifact: 'change-unit@1', component_id: unit.component_id, blueprint_id: unit.blueprint_id, change_unit_id: unit.change_unit_id, revision: 1, artifact_sha256: `sha256:${'a'.repeat(64)}` },
        componentBlueprintRef: unit.component_blueprint_ref, expectedTrack: 'full', expectedChain: ['spec'], requirement: unit.purpose,
      }),
      caller: async () => { calls++; return { status: 'paused', runId: 'run-a', reason: 'device waiting' }; },
    });
    assert(calls === 1 && result.action === 'resume_active', 'pause 后启动了第二 CU');
    const ready = deriveChangeUnitReadySet(VALID_PROJECT, 'ledger-app-blueprint', { units, completion: completionAdapter(state) });
    assert(deriveChangeUnitProgressionDecision(ready, { active: [{ featureId: 'active', runId: 'run-active' }], corrupt: [] }).action === 'resume_active', 'active run 未优先恢复');
  }));

  results.push(await asyncTest('failure and awaiting-human both stop before a second CU', async () => {
    for (const status of ['failed', 'awaiting_human'] as const) {
      const units = progressionUnits().slice(0, 3);
      const state = new Map(units.map(unit => [deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), 'ABSENT' as ChangeUnitCompletionState]));
      let calls = 0;
      const result = await runLegacyProgressionFixture(VALID_PROJECT, 'ledger-app-blueprint', {
        ready: { units, completion: completionAdapter(state) }, inspectActiveRuns: () => ({ active: [], corrupt: [] }),
        buildHandoff: (_root, unit) => ({
          featureId: deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), canonicalPath: 'fixture',
          changeUnitRef: { artifact: 'change-unit@1', component_id: unit.component_id, blueprint_id: unit.blueprint_id, change_unit_id: unit.change_unit_id, revision: 1, artifact_sha256: `sha256:${'a'.repeat(64)}` },
          componentBlueprintRef: unit.component_blueprint_ref, expectedTrack: 'full', expectedChain: ['spec'], requirement: unit.purpose,
        }),
        caller: async () => { calls++; return { status, runId: `run-${status}`, reason: status }; },
      });
      assert(calls === 1, `${status} 后启动了第二 CU`);
      assert(result.action === (status === 'failed' ? 'blocked' : 'resume_active'), `${status} 的恢复动作错误：${result.action}`);
    }
  }));

  results.push(test('static provider boundary fails closed on missing/duplicate authority and exit drops candidates only', () => {
    const valid = validateChangeUnitProviderBoundary();
    assert(valid.ok, `内置静态 providers 不合法：${valid.blockers.join(',')}`);
    const conflict = validateChangeUnitProviderBoundary([
      { seam: 'relation_ready_analysis', providerId: 'a', authoritative: true, available: true },
      { seam: 'relation_ready_analysis', providerId: 'b', authoritative: true, available: true },
      { seam: 'candidate_selection', providerId: 'selector', authoritative: true, available: false },
    ]);
    assert(conflict.blockers.some(item => item.includes('authority_conflict')) && conflict.blockers.some(item => item.includes('provider_missing')), 'required provider 冲突/缺失未 fail-closed');
    const candidates = [{ providerId: 'temporary', artifact: asChangeUnitArtifact(validChangeUnit()) }];
    assert(dropUnacceptedChangeUnitCandidates(candidates).length === 0 && candidates.length === 1, 'provider exit 修改了正式/输入 artifact');
  }));

  results.push(test('change-unit-progression Skill resolves through the existing skills index', () => {
    clearSkillsIndexCache();
    const resolved = resolveSkillPath(path.resolve(__dirname, '..', '..', '..'), 'change-unit-progression');
    assert(resolved.skillMdFrameworkRel === 'skills/project/change-unit-progression/SKILL.md', `Skill 未接入索引：${resolved.skillMdFrameworkRel}`);
  }));

  results.push(test('consumer validation, not decomposition provider, accepts a canonical candidate', () => {
    withTempProject(projectRoot => {
      const candidate = asChangeUnitArtifact(validChangeUnit());
      candidate.change_unit_id = 'accepted-candidate';
      candidate.provenance.extraction_method = 'builtin-vertical-slice-decomposition + consumer-validation';
      const accepted = acceptChangeUnitCandidate(projectRoot, { providerId: 'builtin-vertical-slice-decomposition', artifact: candidate });
      assert(accepted.changeUnit.change_unit_id === 'accepted-candidate' && fs.existsSync(accepted.canonicalPath), 'consumer 未写 canonical CU');
      assert(candidate.provenance.source_ref.includes('component-blueprint.yaml'), 'provider 冒充了权威来源');
    });
  }));

  // ---------------------------------------------------------------------------
  // M7：P2 设计准备子流程（admitted blueprint + 0 CU 合法入口 → 原子写 1..N canonical CU）
  // ---------------------------------------------------------------------------

  /** 清空工作区内全部 canonical CU 与其 Feature 施工产物，制造"admitted blueprint + 0 CU"。 */
  function emptyWorkspace(projectRoot: string): void {
    const dir = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint');
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== 'blueprint') {
        fs.rmSync(path.join(dir, entry.name), { recursive: true, force: true });
      }
    }
  }

  function candidateOf(id: string): { providerId: string; artifact: ReturnType<typeof asChangeUnitArtifact> } {
    const artifact = asChangeUnitArtifact(validChangeUnit());
    artifact.change_unit_id = id;
    artifact.provenance.extraction_method = 'builtin-vertical-slice-decomposition + consumer-validation';
    return { providerId: 'builtin-vertical-slice-decomposition', artifact };
  }

  /** Isolated native-format input; no real model/client or business-host provenance is claimed. */
  function withManagedIntake(projectRoot: string, selection: 'medium' | 'complex' | 'unknown' | 'fixed' | 'legacy', body: (context: {
    policy(): import('../../scripts/utils/request-intake').RequestIntake;
    requestFile: string;
  }) => void): void {
    const priorHome = process.env.CLAUDE_CONFIG_DIR, priorTrust = process.env.MAISON_GOAL_CHECKPOINT_DIR;
    const frameworkRoot = path.resolve(__dirname, '../../..');
    try {
      const home = path.join(projectRoot, '.native-scale');
      process.env.CLAUDE_CONFIG_DIR = home; process.env.MAISON_GOAL_CHECKPOINT_DIR = path.join(projectRoot, '.scale-trust');
      fs.writeFileSync(path.join(projectRoot, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'Scale', project_profile: { name: 'hmos-app' }, active_workflow: 'obligation-driven', features_dir: 'doc/features' }));
      fs.writeFileSync(path.join(projectRoot, '.gitignore'), '.native-scale/\n.scale-trust/\n');
      const source = 'src/ledger/LedgerSourceSeam.ts';
      const git = (args: string[]) => execFileSync('git', args, { cwd: projectRoot, encoding: 'utf8', stdio: 'pipe' }).trim();
      git(['init', '-q']); git(['add', '-A']); git(['-c', 'user.name=ScaleTest', '-c', 'user.email=scale@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'scale baseline']);
      const requirement = (selection === 'fixed' ? '按中型处理。' : '') + '本请求完成账目设计，原需求见 requirements/ledger.md。';
      const session = 'scale-native', file = path.join(home, 'projects/scale', session + '.jsonl');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const records: object[] = []; let sequence = 0;
      const add = (row: object) => records.push({ sessionId: session, cwd: projectRoot, timestamp: new Date().toISOString(), ...row });
      const flush = () => fs.writeFileSync(file, records.map(row => JSON.stringify(row)).join('\n') + '\n');
      const tool = (name: string, input: object, output: string) => {
        const id = 'scale-tool-' + (++sequence);
        add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
        add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: output }] } });
      };
      add({ type: 'user', uuid: 'scale-user', message: { role: 'user', content: requirement } });
      tool('Bash', { command: 'git rev-parse HEAD' }, git(['rev-parse', 'HEAD'])); tool('Bash', { command: 'git status --porcelain' }, git(['status', '--porcelain']));
      for (const relative of [source, 'requirements/ledger.md']) tool('Read', { file_path: path.join(projectRoot, relative) }, fs.readFileSync(path.join(projectRoot, relative), 'utf8'));
      const crossComponent = selection === 'complex' ? '是' : selection === 'unknown' ? '未知' : '否';
      add({ type: 'assistant', message: { role: 'assistant', content: `本请求 scale-user：Q1=是；Q2=否；Q3=否；依赖结果=否；跨部件=${crossComponent}；预期明确=是；做法唯一=否。依据 ${source}。` } }); flush();
      clearFrameworkConfigCache();
      const { prepareInitialDesignRun, initialDesignRequestOptions } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
      const { prepareDesignRequest } = require('../../scripts/utils/automatic-request') as typeof import('../../scripts/utils/automatic-request');
      const run = prepareInitialDesignRun({ projectRoot, frameworkRoot, feature: 'ledger-app-blueprint', adapter: 'claude', requirement,
        requirementSourceFiles: ['requirements/ledger.md'], ...(selection === 'legacy' ? {} : { sessionRef: file + '#scale-user' }), runId: 'scale-original' });
      const options = initialDesignRequestOptions(projectRoot, frameworkRoot, run.manifest);
      body({ requestFile: path.resolve(projectRoot, options.requestFile), policy: () => {
        const prepared = prepareDesignRequest({ ...options, readonly: true });
        assert(prepared.intake, prepared.originGap ?? 'original intake missing'); return prepared.intake;
      } });
    } finally {
      if (priorHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = priorHome;
      if (priorTrust === undefined) delete process.env.MAISON_GOAL_CHECKPOINT_DIR; else process.env.MAISON_GOAL_CHECKPOINT_DIR = priorTrust;
      clearFrameworkConfigCache();
    }
  }

  function candidateCli(projectRoot: string, ...args: string[]) {
    const script = path.resolve(__dirname, '../../scripts/check-change-unit.ts');
    const call = spawnSync(process.execPath, [...testCliArgs(script), '--project-root', projectRoot,
      '--blueprint', 'ledger-app-blueprint', '--json', ...args], { encoding: 'utf8', cwd: path.resolve(__dirname, '../..'), timeout: 20_000 });
    assert(call.stdout.trim(), String(call.error ?? call.stderr));
    return { status: call.status, result: JSON.parse(call.stdout) };
  }

  function existingCandidate(projectRoot: string, id: string) {
    const loaded = loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', id);
    const artifact = asChangeUnitArtifact(loaded.changeUnit);
    return { providerId: artifact.provenance.extraction_method, artifact };
  }

  results.push(test('M7: admitted blueprint with zero CUs is a legal design-preparation entry', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      const entry = evaluateDesignPreparationEntry(projectRoot, 'ledger-app-blueprint');
      assert(entry.blueprintAdmitted, `蓝图未被判为 admitted：${entry.reasons.join(', ')}`);
      assert(entry.canEnter, '0 CU 必须是设计准备段的合法入口');
      assert(entry.existingChangeUnitIds.length === 0, '前提：工作区应为 0 CU');
      // 施工段前提**不**随之放宽
      const construction = evaluateConstructionEntry(projectRoot, 'ledger-app-blueprint');
      assert(!construction.canEnter, '0 CU 时施工段入口必须仍然拒绝');
      assert(
        construction.reasons.includes('construction_requires_at_least_one_canonical_change_unit'),
        `施工段拒绝理由不精确：${construction.reasons.join(', ')}`,
      );
      // 推进决策把 0-CU 与"有 CU 但无 ready"区分开
      const readySet = deriveChangeUnitReadySet(projectRoot, 'ledger-app-blueprint');
      const decision = deriveChangeUnitProgressionDecision(readySet, { active: [], corrupt: [] });
      assert(decision.action === 'design_preparation_required', `0-CU 决策应为 design_preparation_required，实际 ${decision.action}`);
      assert(decision.selected === undefined, '设计准备段不得选择 CU');
    });
  }));

  results.push(test('M7: a rejected candidate makes the whole batch write nothing', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      const good = candidateOf('prep-good');
      const bad = candidateOf('prep-bad');
      // 设计闭包破坏：design_ref 指向不存在的地址
      (bad.artifact.design_refs as unknown as ComponentBlueprintRef[])[0].target.id = 'not-real';
      let code = '';
      try {
        acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [good, bad]);
      } catch (error) {
        code = (error as ChangeUnitDecompositionRejected).code;
      }
      assert(code === 'change_unit_candidate_design_rejected', `非法候选未被设计门拒绝：${code}`);
      // 原子性：合法候选也一个字节都不落盘
      assert(enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').length === 0, '整批拒绝后不得有任何 canonical CU 落盘');
    });
  }));

  results.push(test('M7/B: a valid batch admits 1..N canonical CUs; references alone retain required plan and no completion credit', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      // 单 CU 正向：1 个候选是合法交付
      const single = acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('prep-single')]);
      assert(single.changeUnitIds.join(',') === 'prep-single', `单 CU 写出失败：${single.changeUnitIds.join(',')}`);
      let readiness = deriveDesignPreparationReadiness(projectRoot, 'ledger-app-blueprint');
      assert(readiness.ready, `单 CU 基础设计应可准入：${JSON.stringify(readiness.perUnit)}`);
      assert(readiness.entersConstruction === false, '设计准备段不得进入施工');
      assert(readiness.nextEntry === 'change-unit-progression', `下一步应交原施工入口，实际 ${readiness.nextEntry}`);
      const unit = asChangeUnitArtifact(single.accepted[0].changeUnit);
      const feature = deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id);
      const construction = validateChangeUnitFeatureProjection(projectRoot, feature, undefined, undefined, false, 'plan');
      assert(construction.issues.some(issue => issue.id === 'change_unit_contracts_sidecar_missing'), JSON.stringify(construction));
      const { scope } = prepareFeatureScopeCandidate({ projectRoot, frameworkRoot: path.resolve(__dirname, '../../..'), feature, completionTarget: 'feature',
        requestedResults: ['deliver approved ledger'], requestedPhases: ['plan', 'coding'], requirement: 'deliver approved ledger design' });
      assert(scope.phase_chain.includes('plan'), JSON.stringify(scope));
      assert(scope.obligations.some(obligation => obligation.owner_phase === 'plan' && obligation.applicability === 'required' && !obligation.satisfied_by?.length), JSON.stringify(scope));
      assert(!scope.reused_phases.some(reused => ['plan', 'coding'].includes(reused.phase)), '只有引用不能复用施工信用');
      assert(!scope.phase_chain.includes('coding') || scope.phase_chain.indexOf('plan') < scope.phase_chain.indexOf('coding'), 'coding 不得绕过未完成的 plan');
      assert(observeChangeUnitCompletion(projectRoot, unit).state === 'ABSENT', '接纳 CU 不得生成完成信用');
      // CU 可交施工入口；映射仍由上面的原 plan 义务补齐。
      assert(evaluateConstructionEntry(projectRoot, 'ledger-app-blueprint').canEnter, '≥1 CU 后施工段应可进入');

      // 多 CU 正向：追加两个是正常调和追加，不是升级
      const more = acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('prep-a'), candidateOf('prep-b')]);
      assert(more.changeUnitIds.join(',') === 'prep-a,prep-b', `多 CU 写出失败：${more.changeUnitIds.join(',')}`);
      readiness = deriveDesignPreparationReadiness(projectRoot, 'ledger-app-blueprint');
      assert(readiness.changeUnitIds.join(',') === 'prep-a,prep-b,prep-single', `枚举不完整：${readiness.changeUnitIds.join(',')}`);
    });
  }));

  results.push(test('10ce62a9 formal CLI accepts the same design and retains the same obligations for medium, complex and unknown', () => {
    const outcomes: Array<{ references: string[]; chain: string[]; required: string[] }> = [];
    for (const selection of ['medium', 'complex', 'unknown'] as const) withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      withManagedIntake(projectRoot, selection, context => {
        const { policy } = context.policy();
        assert(policy.selected === selection && policy.source === 'rule', JSON.stringify(policy));
        const blueprint = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
        const request = fs.readFileSync(context.requestFile);
        const candidate = candidateOf('ledger-delivery');
        const candidateFile = path.join(path.dirname(blueprint.canonicalPath), 'change-unit-candidates.json');
        fs.writeFileSync(candidateFile, JSON.stringify([candidate]));
        const consumed = candidateCli(projectRoot, '--accept-candidates', candidateFile);
        assert(consumed.status === 0 && consumed.result.accepted[0]?.change_unit_id === 'ledger-delivery', JSON.stringify(consumed));
        assert(consumed.result.ready_ids.join(',') === 'ledger-delivery' && !fs.existsSync(candidateFile), JSON.stringify(consumed));
        assert(fs.readFileSync(context.requestFile).equals(request), 'accepting a CU must not rewrite the prediction');
        assert(fs.readFileSync(blueprint.canonicalPath).equals(blueprint.bytes), 'acceptance changed the admitted design');
        const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-delivery').changeUnit);
        const { scope } = prepareFeatureScopeCandidate({ projectRoot, frameworkRoot: path.resolve(__dirname, '../../..'),
          feature: deriveChangeUnitFeatureId(unit.blueprint_id, unit.change_unit_id), completionTarget: 'feature',
          requestedResults: ['deliver approved ledger'], requestedPhases: ['plan', 'coding', 'ut'], requirement: 'deliver approved ledger design' });
        assert(observeChangeUnitCompletion(projectRoot, unit).state === 'ABSENT', 'formal admission earns no completion credit');
        outcomes.push({ references: unit.verification_refs, chain: scope.phase_chain,
          required: scope.obligations.filter(obligation => obligation.applicability === 'required').map(obligation => obligation.owner_phase) });
      });
    });
    assert(outcomes.length === 3 && outcomes[0].references.length && outcomes[0].required.includes('ut'), JSON.stringify(outcomes));
    assert(new Set(outcomes.map(result => JSON.stringify(result))).size === 1, JSON.stringify(outcomes));
  }));

  for (const fault of [
    { name: 'missing design target', field: '$.design_refs[0]', detail: 'nonexistent-ledger-target',
      break(artifact: ReturnType<typeof asChangeUnitArtifact>) { artifact.design_refs[0].target.id = this.detail; } },
    { name: 'unknown predicate provide', field: '$.target_predicates[0].provide_ids', detail: 'change_unit_predicate_provide_invalid',
      break(artifact: ReturnType<typeof asChangeUnitArtifact>) { artifact.target_predicates[0].provide_ids = ['nonexistent-provide']; } },
    { name: 'missing predicate verification', field: '$.target_predicates[0].verification_refs', detail: 'change_unit_predicate_verification_missing',
      break(artifact: ReturnType<typeof asChangeUnitArtifact>) { artifact.target_predicates[0].verification_refs = []; } },
  ]) results.push(test(`10ce62a9 formal precheck and atomic acceptance return ${fault.name} to decomposition`, () => {
    withTempProject(projectRoot => {
      const first = existingCandidate(projectRoot, 'ledger-refresh');
      const extra = existingCandidate(projectRoot, 'ledger-summary');
      emptyWorkspace(projectRoot);
      const blueprint = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const file = path.join(path.dirname(blueprint.canonicalPath), 'change-unit-candidates.json');
      const bad = clone(extra);
      fault.break(bad.artifact);
      const submitted = JSON.stringify([first, bad]);
      fs.writeFileSync(file, submitted);
      const precheck = candidateCli(projectRoot, '--precheck', '--candidates', file);
      const diagnostic = (issue: { message: string }) => issue.message.includes(fault.field) && issue.message.includes(fault.detail);
      assert(precheck.status === 1 && precheck.result.issues.some((issue: { owner: string; change_unit_id: string; message: string }) =>
        issue.owner === 'candidate' && issue.change_unit_id === 'ledger-summary' && diagnostic(issue)), JSON.stringify(precheck));
      const rejected = candidateCli(projectRoot, '--accept-candidates', file);
      assert(rejected.status === 1 && rejected.result.issues.some(diagnostic), JSON.stringify(rejected));
      assert(enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').length === 0, 'structural rejection must leave the entire batch unpublished');
      assert(fs.readFileSync(blueprint.canonicalPath).equals(blueprint.bytes) && fs.readFileSync(file, 'utf8') === submitted, 'rejection changed original inputs');
      fs.writeFileSync(file, JSON.stringify([first, extra]));
      const repaired = candidateCli(projectRoot, '--accept-candidates', file);
      assert(repaired.status === 0 && repaired.result.inventory.length === 2 && !fs.existsSync(file), JSON.stringify(repaired));
    });
  }));

  for (const dependent of [false, true]) results.push(test(`10ce62a9 automatic medium accepts ${dependent ? 'a stable technical contract and its consumer' : 'two independent delivery results'}`, () => {
    withTempProject(projectRoot => {
      const first = existingCandidate(projectRoot, 'ledger-refresh');
      const second = existingCandidate(projectRoot, 'ledger-summary');
      second.artifact.blockers = [];
      if (dependent) first.artifact.purpose = 'Land the stable ledger refresh seam first. The summary consumes its published refresh contract.';
      else second.artifact.requires = [];
      emptyWorkspace(projectRoot);
      withManagedIntake(projectRoot, 'medium', context => {
        assert(context.policy().policy.selected === 'medium', 'fixture must retain the automatic medium prediction');
        const request = fs.readFileSync(context.requestFile);
        const file = path.join(path.dirname(loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint').canonicalPath), 'change-unit-candidates.json');
        fs.writeFileSync(file, JSON.stringify([first, second]));
        const accepted = candidateCli(projectRoot, '--accept-candidates', file);
        assert(accepted.status === 0 && accepted.result.inventory.length === 2, JSON.stringify(accepted));
        assert(accepted.result.ready_ids.sort().join(',') === (dependent ? 'ledger-refresh' : 'ledger-refresh,ledger-summary'), JSON.stringify(accepted));
        assert(fs.readFileSync(context.requestFile).equals(request), 'accepting a batch must not relabel the request');
      });
    });
  }));

  results.push(test('user-fixed medium preserves original multi-CU acceptance behavior', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      withManagedIntake(projectRoot, 'fixed', context => {
        assert(context.policy().policy.source === 'user', 'fixture did not bind a real fixed-frame user message');
        const accepted = acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('fixed-a'), candidateOf('fixed-b')]);
        assert(accepted.accepted.length === 2, 'automatic recommendation overrode the fixed user frame');
      });
    });
  }));

  results.push(test('legacy initial run without a recorded intake retains multi-CU acceptance without creating a request', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      withManagedIntake(projectRoot, 'legacy', context => {
        assert(!fs.existsSync(context.requestFile), 'legacy fixture unexpectedly has an original intake');
        const accepted = acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('legacy-a'), candidateOf('legacy-b')]);
        assert(accepted.accepted.length === 2, 'legacy run acquired a new frame restriction');
        assert(!fs.existsSync(context.requestFile), 'acceptance manufactured intake for a legacy run');
      });
    });
  }));

  results.push(test('M7: accepting the same candidate twice fails closed without overwriting', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      const accepted = acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('prep-once')]);
      const canonicalPath = accepted.accepted[0]!.canonicalPath;
      const bytesBefore = fs.readFileSync(canonicalPath);
      let code = '';
      try {
        acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('prep-once')]);
      } catch (error) {
        code = (error as ChangeUnitDecompositionRejected).code;
      }
      assert(code === 'change_unit_candidate_already_exists', `重复接受未 fail-closed：${code}`);
      assert(fs.readFileSync(canonicalPath).equals(bytesBefore), '重复接受改写了已接受 canonical CU 的字节');
    });
  }));

  results.push(test('M7: batch-internal duplicates and cross-workspace candidates fail closed', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      let code = '';
      try {
        acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('prep-dup'), candidateOf('prep-dup')]);
      } catch (error) {
        code = (error as ChangeUnitDecompositionRejected).code;
      }
      assert(code === 'change_unit_candidate_duplicate_in_batch', `批内重复未拒绝：${code}`);
      assert(enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').length === 0, '批内重复后不得有落盘');

      const foreign = candidateOf('prep-foreign');
      foreign.artifact.blueprint_id = 'other-blueprint';
      code = '';
      try {
        acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [foreign]);
      } catch (error) {
        code = (error as ChangeUnitDecompositionRejected).code;
      }
      assert(code === 'change_unit_candidate_blueprint_mismatch', `跨工作区候选未拒绝：${code}`);
    });
  }));

  results.push(test('M7: a provider that does not record itself in provenance cannot have its candidate accepted', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      const candidate = candidateOf('prep-no-provenance');
      candidate.artifact.provenance.extraction_method = 'hand-written';
      let code = '';
      try {
        acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidate]);
      } catch (error) {
        code = (error as ChangeUnitDecompositionRejected).code;
      }
      assert(code === 'change_unit_candidate_provider_provenance_missing', `provider provenance 缺失未拒绝：${code}`);
      assert(enumerateCanonicalChangeUnits(projectRoot, 'ledger-app-blueprint').length === 0, '被拒候选不得落盘');
    });
  }));

  results.push(test('M7: a single-CU workspace progresses forward and hands off to P3', () => {
    withTempProject(projectRoot => {
      emptyWorkspace(projectRoot);
      acceptChangeUnitDecomposition(projectRoot, 'ledger-app-blueprint', [candidateOf('solo-cu')]);
      const readySet = deriveChangeUnitReadySet(projectRoot, 'ledger-app-blueprint');
      assert(readySet.units.length === 1, `单 CU 枚举失败：${readySet.units.length}`);
      const decision = deriveChangeUnitProgressionDecision(readySet, { active: [], corrupt: [] });
      // 单 CU 未完成时正常走 select_one / blocked（取决于 blocker），但绝不是 design_preparation_required
      assert(decision.action !== 'design_preparation_required', '有 CU 时不得再落回设计准备入口');
      assert(!readySet.allCompleted, '新写出的 CU 尚无 completion，不应判为全部完成');
    });
  }));

  // M7：CU-bound Feature 复用同一 contracts.yaml.change_unit sidecar，并在 `plan` 阶段就被校验
  results.push(test('M7: CU-bound Feature reuses the canonical contracts sidecar at the plan phase', () => {
    withTempProject(projectRoot => {
      const fixture = projectionContracts(projectRoot);
      bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts);
      // plan 属于"冻结施工契约"阶段：同一 sidecar、同一校验通过
      const atChange = validateChangeUnitFeatureProjection(
        projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan', fixture.dags,
      );
      assert(atChange.applicable, 'CU sidecar 存在时 plan 阶段必须适用');
      assert(atChange.issues.length === 0, `sidecar 在 plan 阶段被误拒：${atChange.issues.map(i => i.id).join(', ')}`);

      // 无 sidecar 的普通 Feature 不适用、零结果、行为不变
      const plain = validateChangeUnitFeatureProjection(
        projectRoot, 'plain-feature', { feature: 'plain-feature' } as unknown as ContractsSpec, undefined, false, 'plan',
      );
      assert(!plain.applicable && plain.issues.length === 0, '普通 Feature 不应被 CU 投影影响');

      // 返修 P0-3：**CU-bound** Feature 缺 sidecar 必须 BLOCKER，不得静默判"不适用"
      const missing = validateChangeUnitFeatureProjection(
        projectRoot, fixture.feature, { feature: fixture.feature } as unknown as ContractsSpec, undefined, false, 'plan',
      );
      assert(missing.applicable, 'CU-bound Feature 缺 sidecar 被误判为不适用（假绿）');
      assert(
        missing.issues.some(item => item.id === 'change_unit_contracts_sidecar_missing'),
        `CU-bound Feature 缺 sidecar 未 BLOCKER：${missing.issues.map(i => i.id).join(', ') || '(none)'}`,
      );

      // 反例：sidecar 绑错 CU 身份在 plan 阶段就被抓住（不推迟到 coding）
      const wrong = projectionContracts(projectRoot);
      (wrong.contracts.change_unit!.change_unit_ref as unknown as ChangeUnitRecord).change_unit_id = 'ledger-consumer';
      const mismatched = validateChangeUnitFeatureProjection(
        projectRoot, wrong.feature, wrong.contracts, wrong.acceptance, true, 'plan', wrong.dags,
      );
      assert(mismatched.issues.length > 0, 'plan 阶段未抓住错绑的 CU sidecar');
    });
  }));

  // 返修 P0-3 补充：Feature identity 分流的另外两条出口
  results.push(test('M7 fix: cu-bound Feature whose canonical CU is missing, and invalid cu- payload, both fail closed', () => {
    withTempProject(projectRoot => {
      // 合法 cu- identity，但 canonical CU 不存在 → BLOCKER 并路由回调和
      const orphan = deriveChangeUnitFeatureId('ledger-app-blueprint', 'never-created-cu');
      const orphanResult = validateChangeUnitFeatureProjection(
        projectRoot, orphan, { feature: orphan } as unknown as ContractsSpec, undefined, false, 'plan',
      );
      assert(orphanResult.applicable, 'canonical CU 缺失的 cu- Feature 被误判为不适用');
      assert(orphanResult.issues.length > 0, 'canonical CU 缺失未 BLOCKER');

      // 非法 cu- payload → fail-closed，不回退成平铺 Feature
      const bogus = validateChangeUnitFeatureProjection(
        projectRoot, 'cu-not-base64url!!', { feature: 'cu-x' } as unknown as ContractsSpec, undefined, false, 'plan',
      );
      assert(bogus.applicable, '非法 cu- identity 被误判为不适用');
      assert(
        bogus.issues.some(item => item.id === 'change_unit_feature_identity_invalid'),
        `非法 cu- payload 未 fail-closed：${bogus.issues.map(i => i.id).join(', ') || '(none)'}`,
      );
    });
  }));

  // 返修 P1-1：单候选与批量接受共用同一 consumer writer
  results.push(test('M7 fix: single and batch acceptance share one consumer writer', () => {
    withTempProject(projectRoot => {
      const single = asChangeUnitArtifact(validChangeUnit());
      single.change_unit_id = 'single-writer-cu';
      single.provenance.extraction_method = 'builtin-vertical-slice-decomposition + consumer-validation';
      const accepted = acceptChangeUnitCandidate(projectRoot, {
        providerId: 'builtin-vertical-slice-decomposition', artifact: single,
      });
      assert(accepted.changeUnit.change_unit_id === 'single-writer-cu', '单候选接受失败');

      // 单候选入口现在抛与批量同一种错误类型/错误码（证明走的是同一实现）
      const dup = asChangeUnitArtifact(validChangeUnit());
      dup.change_unit_id = 'single-writer-cu';
      dup.provenance.extraction_method = 'builtin-vertical-slice-decomposition + consumer-validation';
      let code = '';
      let isSharedError = false;
      try {
        acceptChangeUnitCandidate(projectRoot, { providerId: 'builtin-vertical-slice-decomposition', artifact: dup });
      } catch (error) {
        code = (error as ChangeUnitCandidateRejected).code;
        isSharedError = error instanceof ChangeUnitCandidateRejected;
      }
      assert(code === 'change_unit_candidate_already_exists', `单候选重复接受未 fail-closed：${code}`);
      assert(isSharedError, '单候选入口未复用同一 consumer 错误类型（说明还有第二份实现）');

      // 设计准备段的错误类型是同一个类（别名），不是第二种
      assert(
        (ChangeUnitDecompositionRejected as unknown) === (ChangeUnitCandidateRejected as unknown),
        '设计准备段仍持有独立的错误类型 —— 说明存在第二份 consumer 实现',
      );
    });
  }));

  const negativeBundle = YAML.parse(fs.readFileSync(path.join(CHANGE_UNIT_FIXTURES, 'negative-cases.yaml'), 'utf8')) as {
    cases: Array<{ id: string; surface: 'artifact' | 'design' | 'projection'; mutator: string; expected_issue: string }>;
  };
  for (const fixtureCase of negativeBundle.cases) {
    results.push(test(`negative fixture: ${fixtureCase.id}`, () => {
      if (fixtureCase.surface === 'artifact') {
        const cu = validChangeUnit();
        if (fixtureCase.mutator === 'authored-ready') cu.ready = true;
        if (fixtureCase.mutator === 'self-claimed-provenance') (cu.provenance as ChangeUnitRecord).source_ref = 'does-not-exist';
        if (fixtureCase.mutator === 'unsafe-intermediate') (cu.safe_intermediate_state as ChangeUnitRecord).recovery_refs = [];
        if (fixtureCase.mutator === 'mixed-revision') (cu.design_refs as ChangeUnitRecord[])[0].revision = 1;
        expectIssue(issueIds(cu), fixtureCase.expected_issue);
        return;
      }
      if (fixtureCase.surface === 'design') {
        const cu = validChangeUnit();
        if (fixtureCase.mutator === 'dangling-design') (cu.design_refs as ComponentBlueprintRef[])[0].target.id = 'not-real';
        const result = validateChangeUnitDesign(VALID_PROJECT, cu);
        if (['missing-construction-symbol', 'planned-impl-ref-at-ut'].includes(fixtureCase.id)) assert(result.issues.length === 0, 'private locator is advisory: ' + JSON.stringify(result.issues));
        else expectIssue(result.issues.map(item => item.id), fixtureCase.expected_issue);
        return;
      }
      withTempProject((projectRoot, cuPath) => {
        if (fixtureCase.mutator === 'vertical-role-missing') {
          const cu = YAML.parse(fs.readFileSync(cuPath, 'utf8')) as ChangeUnitRecord;
          cu.target_predicates = (cu.target_predicates as ChangeUnitRecord[]).filter(item => item.role !== 'recovery');
          fs.writeFileSync(cuPath, YAML.stringify(cu), 'utf8');
        }
        const fixture = projectionContracts(projectRoot);
        let featureName = fixture.feature;
        let useCasesPresent = true;
        let phase: 'plan' | 'ut' = 'plan';
        let dags = fixture.dags;
        if (fixtureCase.mutator === 'copied-definition') (fixture.contracts.change_unit as unknown as ChangeUnitRecord).purpose = 'copied';
        if (fixtureCase.mutator === 'parallel-runtime') (fixture.contracts as unknown as ChangeUnitRecord).runtime_flow_slices = [];
        if (fixtureCase.mutator === 'missing-use-case') useCasesPresent = false;
        if (fixtureCase.mutator === 'acceptance-multistep-missing-dag') {
          const state = fixture.contracts.state_management![0];
          delete state.ordered_steps;
          delete state.failure_recovery;
          delete state.lifecycle_triggers;
          fixture.acceptance.criteria[0].verification_steps = ['invoke boundary', 'assert observable result'];
          fixture.acceptance.criteria[0].ut_layer = 'unit';
          phase = 'ut';
          dags = [];
        }
        if (fixtureCase.mutator === 'unsafe-construction-path') {
          fixture.contracts.change_unit!.predicate_mappings[0].implementation_refs = ['../outside.ets'];
        }
        if (fixtureCase.mutator === 'missing-construction-symbol') {
          fixture.contracts.change_unit!.provide_mappings[0].implementation_refs = ['src/ledger/LedgerFeature.ets#NotRealSymbol'];
        }
        if (fixtureCase.mutator === 'missing-construction-test') {
          fixture.contracts.change_unit!.predicate_mappings[0].test_refs = ['test/ledger/NotReal.test.ets'];
        }
        if (fixtureCase.mutator === 'missing-construction-verification') {
          fixture.contracts.change_unit!.design_ref_mappings[0].verification_refs = ['test/ledger/NotReal.verify.ets'];
        }
        if (fixtureCase.mutator === 'invented-runtime-chain') {
          const state = fixture.contracts.state_management![0];
          state.mutations = [{ mutation_id: 'invented-mutation', kind: 'user', publication_ref: 'publication:invented', recovery_ref: 'recovery:invented' }];
          state.publications = [{ publication_id: 'invented' }];
          state.subscriptions = [{
            subscription_id: 'invented-subscription', consumer_ref: 'consumer:invented',
            publication_ref: 'publication:invented', replay_or_snapshot: 'latest', cleanup: 'detach',
          }];
          state.consumers = [{ consumer_id: 'invented', initial_load_ref: 'initial-load:invented', update_ref: 'publication:invented' }];
        }
        if (fixtureCase.mutator === 'planned-impl-ref-at-ut') {
          fixture.contracts.change_unit!.predicate_mappings[0].implementation_refs = ['planned:src/ledger/Planned.ets'];
          phase = 'ut';
        }
        if (fixtureCase.mutator === 'duplicate-predicate-mapping') {
          fixture.contracts.change_unit!.predicate_mappings.push(clone(fixture.contracts.change_unit!.predicate_mappings[0]));
        }
        if (fixtureCase.mutator === 'unknown-predicate-mapping') {
          fixture.contracts.change_unit!.predicate_mappings.push({
            predicate_id: 'not-real', implementation_refs: ['src/ledger/LedgerFeature.ets'], test_refs: ['test/ledger/LedgerFeature.test.ets'],
          });
        }
        if (fixtureCase.mutator === 'incomplete-predicate-mapping') fixture.contracts.change_unit!.predicate_mappings[0].test_refs = [];
        if (fixtureCase.mutator === 'duplicate-provide-mapping') {
          fixture.contracts.change_unit!.provide_mappings.push(clone(fixture.contracts.change_unit!.provide_mappings[0]));
        }
        if (fixtureCase.mutator === 'missing-provide-mapping') fixture.contracts.change_unit!.provide_mappings = [];
        if (fixtureCase.mutator === 'incomplete-provide-mapping') fixture.contracts.change_unit!.provide_mappings[0].implementation_refs = [];
        if (fixtureCase.mutator === 'missing-design-mapping') {
          fixture.contracts.change_unit!.design_ref_mappings = fixture.contracts.change_unit!.design_ref_mappings.slice(1);
        }
        if (fixtureCase.mutator === 'duplicate-design-mapping') {
          fixture.contracts.change_unit!.design_ref_mappings.push(clone(fixture.contracts.change_unit!.design_ref_mappings[0]));
        }
        if (fixtureCase.mutator === 'unknown-design-mapping') {
          const foreign = clone(fixture.contracts.change_unit!.design_ref_mappings[0]);
          (foreign.design_ref as unknown as ChangeUnitRecord & { target: { id: string } }).target.id = 'not-real-address';
          fixture.contracts.change_unit!.design_ref_mappings.push(foreign);
        }
        if (fixtureCase.mutator === 'incomplete-design-mapping') fixture.contracts.change_unit!.design_ref_mappings[0].verification_refs = [];
        if (fixtureCase.mutator === 'unresolvable-mutation-publication') {
          fixture.contracts.state_management![0].mutations![0].publication_ref = 'publication:not-declared';
        }
        if (fixtureCase.mutator === 'publication-chain-open') {
          const state = fixture.contracts.state_management![0];
          delete state.consumers![0].update_ref;
          delete state.subscriptions![0].publication_ref;
        }
        if (fixtureCase.mutator === 'flow-state-mapping-missing') fixture.contracts.state_management = [];
        if (fixtureCase.mutator === 'owner-contract-missing') delete fixture.contracts.state_management![0].owner_ref;
        if (fixtureCase.mutator === 'runtime-fact-mapping-missing') fixture.contracts.state_management![0].mutations = [];
        if (fixtureCase.mutator === 'propagation-edge-mismatch') {
          fixture.contracts.state_management![0].subscriptions![0].publication_ref = 'publication:stale-alias';
        }
        if (fixtureCase.mutator === 'unknown-projection-field') {
          (fixture.contracts.change_unit as unknown as ChangeUnitRecord).surplus_field = true;
        }
        if (fixtureCase.mutator === 'feature-identity-mismatch') featureName = 'cu-not-the-derived-identity';
        if (fixtureCase.mutator === 'dag-use-case-link-missing') dags = [{ dag: { branches: [] } }];
        bindFeatureContracts(projectRoot, fixture.feature, fixture.contracts, useCasesPresent);
        const result = validateChangeUnitFeatureProjection(projectRoot, featureName, fixture.contracts, fixture.acceptance, useCasesPresent, phase, dags);
        if (['missing-construction-symbol', 'planned-impl-ref-at-ut'].includes(fixtureCase.id)) assert(result.issues.length === 0, 'private location is advisory: ' + JSON.stringify(result.issues));
        else expectIssue(result.issues.map(item => item.id), fixtureCase.expected_issue);
      });
    }));
  }

  // ---- plan a3c7e9d1 t2/t3：可修改模块集合与架构影响落在共享投影校验链；叙述路径核对投影 ----
  const planCtx = (projectRoot: string, feature: string, phase: 'spec' | 'plan') => ({
    projectRoot, feature, phase, phaseRule: { phase, structure_checks: {}, traceability_checks: {}, semantic_checks: {} },
  }) as unknown as CheckContext;
  const moduleSpec = (name: string, layer: string) => ({ name, layer, format: 'HAR', change_type: 'modify', package_path: `${layer}/${name}` });
  const findResult = (checks: CheckResult[], id: string) => checks.find(item => item.id === id);

  results.push(test('8a touches 只作模块预测；额外模块需披露必要性和公共契约影响', () => {
    withTempProject(projectRoot => {
      fs.writeFileSync(path.join(projectRoot, 'doc', 'module-catalog.yaml'), 'modules:\n  - { name: ledger, layer: 02-Feature }\n  - { name: SharedState, layer: 04-BusinessBase }\n', 'utf8');
      rewriteBlueprint(projectRoot, bp => {
        const development = bp.design_views.find((view: BlueprintRecord) => view.view_id === 'development');
        development.nodes.push({ node_id: 'shared-state', label: 'Shared state', owner: 'app-state-team', module: 'SharedState', current_state: 'Shared state holder', target_state: 'Shared state holder', design_basis_refs: ['view:logical/node:ledger-domain'], provenance: bp.provenance, verification_refs: ['verify:shared-state'] });
      }, cu => { if (cu.change_unit_id === 'ledger-refresh') cu.design_refs.push({ ...cu.component_blueprint_ref, target: { kind: 'node', view_id: 'development', id: 'shared-state' } }); });
      const fixture = projectionContracts(projectRoot);
      fixture.contracts.modules = [moduleSpec('SharedState', '04-BusinessBase')] as ContractsSpec['modules'];
      let result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      assert(!result.issues.some(item => item.id === 'cu_scope_matches_blueprint'), JSON.stringify(result.issues));
      assert(result.warnings?.some(message => message.includes('SharedState') && message.includes('公共契约')), JSON.stringify(result));
      const checks = checkChangeUnitFeatureProjection({ projectRoot, feature: fixture.feature, phase: 'plan', featureSpec: { feature: fixture.feature, contracts: fixture.contracts, acceptance: fixture.acceptance, useCases: {} } } as unknown as CheckContext, 'plan');
      assert(checks.some(item => item.status === 'WARN' && item.details?.includes('SharedState')), 'extra forecast module must be disclosed');
      fixture.contracts.modules = [moduleSpec('ledger', '02-Feature')] as ContractsSpec['modules'];
      result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      assert(!result.issues.some(item => item.id === 'cu_scope_matches_blueprint'), JSON.stringify(result.issues));
      fs.appendFileSync(path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint', 'blueprint', 'component-blueprint.yaml'), '\n# revision changed\n');
      result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      // 同一 resolver 同一 stale 语义：CU 绑定的蓝图字节变化即 fail-closed，不沿用旧派生集合的 PASS。
      assert(result.issues.length > 0, `蓝图 revision 变化后旧派生集合必须 stale：${JSON.stringify(result.issues)}`);
      assert(deriveModifiableModulesThrows(projectRoot), 'touches 派生必须经同一 stale resolver');
    });
  }));

  results.push(test('a3c7e9d1 dependency_edge 按操作核对当前 DSL；open_decision 挡施工；dsl_other 只 WARN；正式 DSL 修订后通过', () => {
    withTempProject(projectRoot => {
      const edge = (id: string, direction: string, to: string, status = 'decided_with_authority') => (bp: BlueprintRecord) => ({
        decision_id: id, kind: 'architecture_impact', change: 'dependency_edge', from: 'ledger', to, direction, rationale: 'fixture', status, owner: 'architecture-owner', provenance: bp.provenance, verification_refs: [`verify:${id}`],
      });
      const issuesWith = (make: (bp: BlueprintRecord) => BlueprintRecord, arch?: (dsl: ArchitectureDsl) => void) => {
        writeArchitecture(projectRoot, arch);
        rewriteBlueprint(projectRoot, bp => { bp.decisions_and_gaps.decisions = [...bp.decisions_and_gaps.decisions.filter((d: BlueprintRecord) => d.kind !== 'architecture_impact'), make(bp)]; });
        const fixture = projectionContracts(projectRoot);
        return validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      };
      fs.writeFileSync(path.join(projectRoot, 'doc', 'module-catalog.yaml'), 'modules:\n  - { name: ledger, layer: 02-Feature }\n  - { name: OtherFeature, layer: 02-Feature }\n', 'utf8');
      let result = issuesWith(edge('edge-add', 'add', 'OtherFeature'));
      let issue = result.issues.find(item => item.id === 'cu_architecture_impact_not_effective');
      assert(issue?.message.includes('设计 owner 的正式 DSL 修订通道'), JSON.stringify(result.issues));
      result = issuesWith(edge('edge-add', 'add', 'OtherFeature'), dsl => { dsl.outer_layers.find(layer => layer.id === '02-Feature')!.intra_layer_deps = 'dag'; });
      assert(!result.issues.some(item => item.id === 'cu_architecture_impact_not_effective'), `正式 DSL 修订后应通过：${JSON.stringify(result.issues)}`);
      result = issuesWith(edge('edge-remove', 'remove', '04-BusinessBase'));
      issue = result.issues.find(item => item.id === 'cu_architecture_impact_not_effective');
      assert(issue?.message.includes('删除未生效'), JSON.stringify(result.issues));
      result = issuesWith(edge('edge-remove', 'remove', '04-BusinessBase'), dsl => {
        const feature = dsl.outer_layers.find(layer => layer.id === '02-Feature')!;
        feature.can_depend_on = feature.can_depend_on.filter(layer => layer !== '04-BusinessBase');
      });
      assert(!result.issues.some(item => item.id === 'cu_architecture_impact_not_effective'), JSON.stringify(result.issues));
      result = issuesWith(edge('edge-open', 'add', '04-BusinessBase', 'open_decision'));
      assert(result.issues.some(item => item.id === 'cu_architecture_impact_not_effective' && item.message.includes('open_decision')), JSON.stringify(result.issues));
      result = issuesWith(bp => ({ decision_id: 'inner-order', kind: 'architecture_impact', change: 'dsl_other', affected_items: ['module_inner_layers'], rationale: 'fixture', status: 'decided_with_authority', owner: 'architecture-owner', provenance: bp.provenance, verification_refs: ['verify:inner'] }));
      assert(result.issues.length === 0, JSON.stringify(result.issues));
      const fixture = projectionContracts(projectRoot);
      const checks = checkChangeUnitFeatureProjection({ projectRoot, feature: fixture.feature, phase: 'plan', featureSpec: { feature: fixture.feature, contracts: fixture.contracts, acceptance: fixture.acceptance, useCases: {} } } as unknown as CheckContext, 'plan');
      assert(checks.some(item => item.id === 'cu_architecture_dsl_other' && item.status === 'WARN') && !checks.some(item => item.status === 'FAIL'), JSON.stringify(checks));
    });
  }));

  results.push(test('a3c7e9d1 复合变化：add_module + dependency_edge + responsibility_rewrite 各自核对与归位', () => {
    withTempProject(projectRoot => {
      writeArchitecture(projectRoot);
      const base = (bp: BlueprintRecord, id: string, fields: BlueprintRecord) => ({ decision_id: id, kind: 'architecture_impact', rationale: 'fixture', status: 'decided_with_authority', owner: 'architecture-owner', provenance: bp.provenance, verification_refs: [`verify:${id}`], ...fields });
      rewriteBlueprint(projectRoot, bp => {
        bp.decisions_and_gaps.decisions.push(
          base(bp, 'add-ledger-ui', { change: 'add_module', module: 'LedgerUi', layer: '04-BusinessBase' }),
          base(bp, 'edge-ledger-ui', { change: 'dependency_edge', from: 'ledger', to: 'LedgerUi', direction: 'add' }),
          base(bp, 'rewrite-ledger', { change: 'responsibility_rewrite', module: 'ledger' }),
        );
      });
      const fixture = projectionContracts(projectRoot);
      let result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      assert(!result.issues.some(item => item.id.startsWith('cu_')), JSON.stringify(result.issues));
      const blueprint = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const closure = validateComponentClosureKnowledge(projectRoot, { blueprint } as never);
      for (const id of ['add-ledger-ui', 'edge-ledger-ui', 'rewrite-ledger']) {
        assert(closure.issues.some(item => item.path === `decision:${id}`), `${id} 缺归位义务：${JSON.stringify(closure.issues)}`);
      }
      writeArchitecture(projectRoot, dsl => { dsl.outer_layers.find(layer => layer.id === '02-Feature')!.can_depend_on = ['05-SystemBase']; });
      result = validateChangeUnitFeatureProjection(projectRoot, fixture.feature, fixture.contracts, fixture.acceptance, true, 'plan');
      assert(result.issues.some(item => item.id === 'cu_architecture_impact_not_effective' && item.message.includes('edge-ledger-ui')), JSON.stringify(result.issues));
    });
  }));

  results.push(test('a3c7e9d1 CU-bound 叙述 spec/plan 核对蓝图投影；非 CU-bound 返回 null 走原门禁；plan-workflow-detail 不再写 DSL', () => {
    withTempProject(projectRoot => {
      rewriteBlueprint(projectRoot, bp => {
        bp.decisions_and_gaps.decisions.push({ kind: 'terminology_mapping', decision_id: 'term-ledger', status: 'decided_with_authority', owner: 'product-owner',
          term: '账本', canonical_module: 'ledger', confidence: 'medium', easily_confused_with: [], extraction_method: 'user_confirmed',
          source_ref: 'doc/module-catalog.yaml', verification_refs: ['verify:terminology'] });
      });
      const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
      const scopeBlock = (inScope: string, extra = '') => `## Scope 声明\n\n\`\`\`yaml\nin_scope_modules: [${inScope}]\nout_of_scope_modules: []\nrationale: 蓝图派生\n${extra}\`\`\`\n`;
      const table = (module: string, tick = '[x]') => `## 0. 术语映射表\n\n| 原始术语 | 权威模块 | 所属层 | 置信度 | 易混项 | 用户确认 |\n|---|---|---|---|---|---|\n| 账本 | ${module} | 02-Feature | medium | — | ${tick} |\n\n`;
      let spec = checkChangeUnitBoundSpecScope(planCtx(projectRoot, feature, 'spec'), table('ledger') + scopeBlock('ledger'))!;
      for (const id of ['terminology_mapping_table', 'scope_declaration', 'scope_matches_catalog', 'terminology_modules_within_scope']) {
        assert(findResult(spec, id)?.status === 'PASS' && findResult(spec, id)!.details!.includes('来源=蓝图'), `${id}: ${JSON.stringify(spec)}`);
      }
      spec = checkChangeUnitBoundSpecScope(planCtx(projectRoot, feature, 'spec'), table('OtherModule', '[ ]') + scopeBlock('ledger'))!;
      const term = findResult(spec, 'terminology_mapping_table')!;
      assert(term.status === 'FAIL' && term.severity === 'BLOCKER' && term.details!.includes('来源=蓝图') && term.details!.includes('OtherModule'), JSON.stringify(term));
      assert(findResult(checkChangeUnitBoundSpecScope(planCtx(projectRoot, feature, 'spec'), scopeBlock('ledger'))!, 'terminology_mapping_table')?.status === 'FAIL', '缺术语映射表必须 FAIL');
      const planDoc = (inScope: string, extra = '', impact = 'impact: none\ndecisions: []\n') => `${scopeBlock(inScope, extra)}\n### 架构影响声明 (architecture_impact)\n\n\`\`\`yaml\n${impact}\`\`\`\n`;
      let plan = checkChangeUnitBoundPlanScope(planCtx(projectRoot, feature, 'plan'), planDoc('ledger'))!;
      assert(plan.every(item => item.status === 'PASS'), JSON.stringify(plan));
      plan = checkChangeUnitBoundPlanScope(planCtx(projectRoot, feature, 'plan'), planDoc('ledger, SharedState'))!;
      assert(findResult(plan, 'scope_declaration')?.status === 'PASS', JSON.stringify(plan));
      plan = checkChangeUnitBoundPlanScope(planCtx(projectRoot, feature, 'plan'), planDoc('ledger', 'expansions_with_user_approval:\n  - modules: [SharedState]\n    reason: x\n    approved_by: user\n'))!;
      assert(findResult(plan, 'scope_declaration')?.status === 'PASS', 'legacy approval ledger does not grant or limit implementation: ' + JSON.stringify(plan));
      rewriteBlueprint(projectRoot, bp => {
        bp.decisions_and_gaps.decisions.push({ decision_id: 'rewrite-ledger', kind: 'architecture_impact', change: 'responsibility_rewrite', module: 'ledger', rationale: 'fixture', status: 'decided_with_authority', owner: 'architecture-owner', provenance: bp.provenance, verification_refs: ['verify:rewrite'] });
      });
      plan = checkChangeUnitBoundPlanScope(planCtx(projectRoot, feature, 'plan'), planDoc('ledger'))!;
      assert(findResult(plan, 'architecture_impact_declared')?.status === 'FAIL', JSON.stringify(plan));
      plan = checkChangeUnitBoundPlanScope(planCtx(projectRoot, feature, 'plan'), planDoc('ledger', '', 'impact: responsibility_rewrite\ndecisions: [rewrite-ledger]\n'))!;
      assert(plan.every(item => item.status === 'PASS'), JSON.stringify(plan));
      assert(checkChangeUnitBoundSpecScope(planCtx(projectRoot, 'flat-feature', 'spec'), '') === null, '非 CU-bound spec 必须走原门禁');
      assert(checkChangeUnitBoundPlanScope(planCtx(projectRoot, 'flat-feature', 'plan'), '') === null, '非 CU-bound plan 必须走原门禁');
    });
    const detail = fs.readFileSync(path.resolve(__dirname, '..', '..', '..', 'skills', 'reference', 'plan-workflow-detail.md'), 'utf8');
    assert(!detail.includes('同步改 framework.config.json') && detail.includes('framework-init'), 'plan 不再是 DSL writer');
  }));

  results.push(test('a3c7e9d1 返修4 CU-bound 术语映射表：重复冲突行、置信度 / 易混项被改写均 FAIL', () => {
    withTempProject(projectRoot => {
      rewriteBlueprint(projectRoot, bp => {
        bp.decisions_and_gaps.decisions.push({ kind: 'terminology_mapping', decision_id: 'term-ledger', status: 'decided_with_authority', owner: 'product-owner',
          term: '账本', canonical_module: 'ledger', confidence: 'medium', easily_confused_with: ['SharedState'], extraction_method: 'user_confirmed',
          source_ref: 'doc/module-catalog.yaml', verification_refs: ['verify:terminology'] });
      });
      const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
      const header = '## 0. 术语映射表\n\n| 原始术语 | 权威模块 | 所属层 | 置信度 | 易混项 | 用户确认 |\n|---|---|---|---|---|---|\n';
      const row = (module: string, confidence: string, confused: string) => `| 账本 | ${module} | 02-Feature | ${confidence} | ${confused} | [x] |\n`;
      const scope = '\n## Scope 声明\n\n```yaml\nin_scope_modules: [ledger]\nout_of_scope_modules: [SharedState]\nrationale: 蓝图派生\n```\n';
      const term = (rows: string) => findResult(checkChangeUnitBoundSpecScope(planCtx(projectRoot, feature, 'spec'), header + rows + scope)!, 'terminology_mapping_table')!;
      const ok = term(row('ledger', 'medium', 'SharedState — 共享状态'));
      assert(ok.status === 'PASS', JSON.stringify(ok));
      let hit = term(row('SharedState', 'medium', 'SharedState') + row('ledger', 'medium', 'SharedState'));
      assert(hit.status === 'FAIL' && hit.details!.includes('重复'), `重复冲突行不得被最后一行吞掉：${JSON.stringify(hit)}`);
      hit = term(row('ledger', 'high', 'SharedState'));
      assert(hit.status === 'FAIL' && hit.details!.includes('置信度'), JSON.stringify(hit));
      hit = term(row('ledger', 'medium', '—'));
      assert(hit.status === 'FAIL' && hit.details!.includes('易混项缺 SharedState'), JSON.stringify(hit));
      rewriteBlueprint(projectRoot, bp => {
        bp.decisions_and_gaps.decisions.find((item: BlueprintRecord) => item.decision_id === 'term-ledger').extraction_method = 'headless_assumed';
      });
      assert(term(row('ledger', 'medium', 'SharedState')).status === 'FAIL', 'headless 假定不得显示用户已确认');
      assert(term(row('ledger', 'medium', 'SharedState').replace('[x]', '[ ]')).status === 'PASS', '保留假定状态即可消费术语');
    });
  }));

  results.push(await asyncTest('a3c7e9d1 生产 checker 接线：cu- Feature 的叙述 spec/plan 走蓝图投影分支', async () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-a3c7-'));
    try {
      fs.cpSync(VALID_PROJECT, temp, { recursive: true });
      const feature = deriveChangeUnitFeatureId('ledger-app-blueprint', 'ledger-refresh');
      const frameworkRoot = path.resolve(__dirname, '..', '..', '..');
      const scope = '## Scope 声明\n\n```yaml\nin_scope_modules: [ledger]\nout_of_scope_modules: []\nrationale: 蓝图派生\n```\n';
      const table = '## 0. 术语映射表\n\n| 原始术语 | 权威模块 | 所属层 | 置信度 | 易混项 | 用户确认 |\n|---|---|---|---|---|---|\n\n';
      for (const [name, text] of [['spec.md', table + scope], ['plan.md', scope + '\n### 架构影响声明\n\n```yaml\nimpact: none\ndecisions: []\n```\n']]) {
        const file = resolveFeatureArtifact(temp, feature, name).canonicalPath;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text, 'utf8');
      }
      const ctx = (phase: 'spec' | 'plan') => ({
        projectRoot: temp, frameworkRoot, feature, phase, featureSpec: { feature },
        phaseRule: new SpecLoader(temp, undefined, undefined, frameworkRoot).loadPhaseRule(phase),
        resolvedProfile: loadResolvedProfile(temp, loadFrameworkConfig(temp)),
      }) as unknown as CheckContext;
      const spec = await checkSpecPhase.check(ctx('spec'));
      const plan = await checkPlanPhase.check(ctx('plan'));
      for (const [checks, id] of [[spec, 'terminology_mapping_table'], [spec, 'scope_declaration'], [plan, 'scope_declaration'], [plan, 'architecture_impact_declared'], [plan, 'plan_to_architecture']] as const) {
        const hit = checks.filter(item => item.id === id);
        assert(hit.length === 1 && hit[0].status === 'PASS' && hit[0].details?.includes('来源=蓝图'), `${id}: ${JSON.stringify(hit)}`);
      }
    } finally {
      clearFrameworkConfigCache();
      fs.rmSync(temp, { recursive: true, force: true });
    }
  }));

  return results;
}

export function rewriteBlueprint(projectRoot: string, mutate: (bp: BlueprintRecord & Record<string, any>) => void, mutateCu?: (cu: Record<string, any>) => void): void {
  const workspace = path.join(projectRoot, 'doc', 'features', 'ledger-app-blueprint');
  const file = path.join(workspace, 'blueprint', 'component-blueprint.yaml');
  const bp = YAML.parse(fs.readFileSync(file, 'utf8'));
  mutate(bp);
  const fingerprint = fingerprintBlueprintSources(bp);
  bp.source_fingerprint = fingerprint;
  for (const result of bp.derived_results ?? []) result.source_fingerprint = fingerprint;
  fs.writeFileSync(file, YAML.stringify(bp), 'utf8');
  const artifact = sha256(file);
  for (const id of ['ledger-refresh', 'ledger-consumer', 'ledger-recovery', 'ledger-summary']) {
    const cuFile = path.join(workspace, id, 'change-unit.yaml');
    const cu = YAML.parse(fs.readFileSync(cuFile, 'utf8'));
    mutateCu?.(cu);
    const walk = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      const record = value as Record<string, unknown>;
      if (record.artifact === 'component-blueprint@1') { record.artifact_sha256 = artifact; record.source_fingerprint = fingerprint; }
      Object.values(record).forEach(walk);
    };
    walk(cu);
    fs.writeFileSync(cuFile, YAML.stringify(cu), 'utf8');
  }
}

function deriveModifiableModulesThrows(projectRoot: string): boolean {
  try {
    deriveModifiableModules(projectRoot, asChangeUnitArtifact(loadCanonicalChangeUnit(projectRoot, 'ledger-app-blueprint', 'ledger-refresh').changeUnit));
    return false;
  } catch {
    return true;
  }
}

function writeArchitecture(projectRoot: string, mutate?: (dsl: ArchitectureDsl) => void): void {
  const architecture = clone(LEGACY_DEFAULT_DSL);
  mutate?.(architecture);
  fs.writeFileSync(path.join(projectRoot, 'framework.config.json'), JSON.stringify({ project_profile: { name: 'hmos-app' }, architecture }), 'utf8');
  clearFrameworkConfigCache();
}
