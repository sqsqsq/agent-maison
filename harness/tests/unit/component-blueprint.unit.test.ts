import { resolveBlueprintPointer } from '../../scripts/utils/blueprint-addressing';
import { testCliArgs } from '../utils/test-cli-args';
import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync, execFileSync, type SpawnSyncReturns } from 'child_process';
import * as YAML from 'yaml';
import {
  BlueprintRecord,
  ComponentBlueprintRef,
  ComponentBlueprintResolutionError,
  asRecord,
  asRecords,
  asStrings,
  BLUEPRINT_SCHEMA,
  DISPOSITIONS,
  blueprintAuthorContent,
  renderBlueprintFieldResponsibilities,
} from '../../scripts/utils/component-blueprint-model';
import {
  componentBlueprintPath,
  loadCanonicalBlueprint,
  resolveComponentBlueprintRef,
  sha256Bytes,
} from '../../scripts/utils/component-blueprint-path';
import { validateComponentBlueprint, diagnoseBlueprintContent, type ComponentBlueprintValidationContext } from '../../scripts/utils/component-blueprint-validator';
import { BLUEPRINT_REVIEW_FORMAT, renderBlueprintReviewMarkdown } from '../../scripts/utils/blueprint-review-projection';
import { collectBlueprintReviewInputs } from '../../scripts/utils/blueprint-review-inputs';
import { generateMermaidViewGraph, generateMermaidRelationGraph, generateMermaidPhaseGraph, generateMermaidModuleDependencyGraph, parseMermaidSubset, validateGeneratedBlueprintGraphs } from '../../scripts/utils/blueprint-graph-generator';
import { fingerprintBlueprintSources, prepareBlueprintDesignDraft, prepareBlueprintSourceItems } from '../../scripts/utils/blueprint-discovery';
import { blueprintSourceRefs } from '../../scripts/utils/blueprint-provenance';
import { blueprintSourceRefFiles } from '../../scripts/utils/blueprint-skill-projection';
import { validateBlueprintContracts } from '../../scripts/utils/blueprint-contracts';
import { nodeDeclaresChange } from '../../scripts/utils/blueprint-views';
import { validateCurrentScopeItemShape } from '../../scripts/utils/blueprint-requirement-traceability';
import { designWorkSnapshot, writeBackAdmission, refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { currentBlueprintSliceId } from '../../scripts/utils/blueprint-admission';
import { reconcileP1DerivedResults } from '../../scripts/utils/blueprint-reconciliation';
import { downstreamRefNeedsRecompute } from '../../scripts/utils/derived-conclusion-freshness';
import { archiveIndependentQuestioningOutput, independentQuestioningBlockers, mergeIndependentQuestioningResult, parseIndependentQuestioningOutput,
  questioningOriginalRef, publishedQuestioningRef, requiredQuestioningScopes,
  unchangedViewQuestioningScopes, validateBlueprintQuestioning } from '../../scripts/utils/blueprint-questioning';
import { APP_LENS_QUESTIONS, isApplicableView, isChangedView, validateBlueprintViews } from '../../scripts/utils/blueprint-views';
import { validateLiteSchema } from '../../scripts/utils/lite-json-schema';
import { validateRuntimeDataFlows } from '../../scripts/utils/runtime-data-flow-check';
import { ledgerQuestioningFixture } from '../utils/initial-questioning-fixture';
import { publishInitialDesignQuestioning } from '../../scripts/utils/initial-design-delivery';
import { checkCanonicalComponentBlueprint, resolveCliRefTarget, prepareCanonicalBlueprintSource } from '../../scripts/check-component-blueprint';
import { bindDesignRequestBlueprint, prepareDesignRequest, prepareDesignVerificationRequest } from '../../scripts/utils/automatic-request';
import { clearSkillsIndexCache, listBuiltinSkillIds, resolveSkillPath } from '../../scripts/utils/resolve-skill-path';
import { clearFrameworkConfigCache, relComponentIndex } from '../../config';
import { blueprintReviewPath, materializeBlueprintReview, inspectBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { resolveDeliveryPolicy, type DeliveryFacts } from '../../scripts/utils/execution-scope';
import type { RequestIntake } from '../../scripts/utils/request-intake';
import { profileHasDesignLens } from '../../scripts/utils/blueprint-provider-boundary';
import { enumerateCanonicalChangeUnitIds } from '../../scripts/utils/change-unit-path';

interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

const FIXTURE_ROOT = path.resolve(__dirname, '..', 'fixtures', 'component-blueprint');
const VALID_PROJECT = path.join(FIXTURE_ROOT, 'valid');
const VALID_PATH = path.join(VALID_PROJECT, 'doc', 'features', 'ledger-app-blueprint', 'blueprint', 'component-blueprint.yaml');

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function readYaml(filePath: string): BlueprintRecord {
  return YAML.parse(fs.readFileSync(filePath, 'utf8')) as BlueprintRecord;
}

function validBlueprint(): BlueprintRecord {
  return readYaml(VALID_PATH);
}

function validateFixture(blueprint: BlueprintRecord, result?: BlueprintRecord) {
  return validateComponentBlueprint(blueprint, { projectRoot: VALID_PROJECT, canonicalPath: VALID_PATH,
    questioning: result ? { kind: 'draft', result } : { kind: 'published' } });
}

function findView(blueprint: BlueprintRecord, viewId: string): BlueprintRecord {
  const view = asRecords(blueprint.design_views).find(item => item.view_id === viewId);
  if (!view) throw new Error(`test fixture 缺 view=${viewId}`);
  return view;
}

function runtimeFlow(blueprint: BlueprintRecord): BlueprintRecord {
  const flow = asRecords(findView(blueprint, 'runtime').runtime_data_flows)[0];
  if (!flow) throw new Error('test fixture 缺 runtime flow');
  return flow;
}

/**
 * 让某个 applicable 视图成为**合法**的 verified_unchanged：清除视图级与节点级的本次 delta、
 * 交出不变依据，并把该 scope 的质询项对齐为核实该依据。
 *
 * 返修后 view-level 与 node-level 各判一次，正向用例必须两级都真正清干净——只抹节点的旧写法
 * 现在会（正确地）失败。
 */
function makeViewVerifiedUnchanged(blueprint: BlueprintRecord, viewId: string, evidenceRefs = ['src/ledger'], result?: BlueprintRecord): void {
  const view = findView(blueprint, viewId);
  view.evolution_impact = 'verified_unchanged';
  view.unchanged_evidence = { evidence_refs: [...evidenceRefs], current_state_ref: evidenceRefs[0]! };
  // view-level：本次无 delta
  view.target_state = view.current_state;
  view.delta = 'none';
  // node-level：本次无 delta
  for (const node of asRecords(view.nodes)) {
    node.target_state = node.current_state;
    node.delta = 'none';
  }
  alignUnchangedQuestioning(result, `view:${viewId}`, evidenceRefs);
}

/** 把某 scope 的质询项对齐为"以该视图交出的不变依据核实"。 */
function alignUnchangedQuestioning(result: BlueprintRecord | undefined, scopeRef: string, evidenceRefs: string[]): void {
  const item = asRecords(result?.items).find(entry => entry.scope_ref === scopeRef);
  if (!item) return;
  item.disposition = 'answered_with_evidence';
  item.evidence_refs = [...evidenceRefs];
}

function mutate(blueprint: BlueprintRecord, mutator: string, questioning?: BlueprintRecord): void {
  const contract = asRecords(blueprint.contracts)[0];
  const scenario = asRecords(findView(blueprint, 'scenarios').nodes)[0];
  const developmentNode = asRecords(findView(blueprint, 'development').nodes)[0];
  const flow = runtimeFlow(blueprint);
  const subscription = asRecords(flow.subscriptions)[0];
  const mutation = asRecords(flow.mutations)[0];
  const gap = asRecords(asRecord(blueprint.decisions_and_gaps)?.gaps)[0];
  const evolutionDecision = asRecords(asRecord(blueprint.decisions_and_gaps)?.decisions)
    .find(item => item.kind === 'evolution_candidate')!;
  const derivedResult = asRecords(blueprint.derived_results)[0];
  const scopeItems = asRecords(asRecord(asRecord(blueprint.discovery)?.inputs)?.current_scope_items);
  const traceMappings = asRecords(asRecord(blueprint.discovery)?.requirement_traceability);
  switch (mutator) {
    case 'yaml-component-id': blueprint.component_id = 'other-component'; break;
    case 'yaml-blueprint-id': blueprint.blueprint_id = 'other-blueprint'; break;
    case 'remove-logical-view': blueprint.design_views = asRecords(blueprint.design_views).filter(view => view.view_id !== 'logical'); break;
    case 'remove-scenario-owner': delete scenario.development_owner_ref; break;
    case 'remove-runtime-logical-contract': flow.logical_contract_refs = []; break;
    case 'remove-development-design-basis': developmentNode.design_basis_refs = []; break;
    case 'dangling-design-basis-ref': developmentNode.design_basis_refs = ['view:logical/node:not-real']; break;
    case 'dangling-view-decision-ref': findView(blueprint, 'logical').decisions_and_gaps = ['decision:not-real']; break;
    case 'remove-deployment-na-evidence': delete findView(blueprint, 'deployment').applicability_evidence; break;
    case 'remove-contract-mappings': contract.mappings = []; break;
    case 'nullable-mapping-conflict': {
      const parentMapping = asRecords(contract.mappings).find(item => item.mapping_id === 'request-parent-level')!;
      parentMapping.assumes_non_null = true;
      break;
    }
    case 'fabricate-wire-field': asRecords(contract.mappings)[0].source_fields = ['invented_wire_field']; break;
    case 'enable-same-shape-diff': contract.validation_mode = 'wire_domain_same_shape_diff'; break;
    case 'remove-typed-provenance': delete contract.provenance; break;
    case 'add-owner-conflict': blueprint.semantic_conflicts = [{ kind: 'state_owner', status: 'open' }]; break;
    case 'contract-authority-mismatch': asRecords(asRecord(contract.request_dto)?.fields)[0].semantics = 'fabricated amount meaning'; break;
    case 'contract-authority-source-missing': asRecord(contract.operation)!.source_ref = 'contracts/missing-ledger-api.yaml#/operations/createEntry'; break;
    case 'source-fingerprint-self-reported': blueprint.source_fingerprint = 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'; break;
    case 'empty-applicable-views': {
      for (const view of asRecords(blueprint.design_views).filter(item => item.applicability === 'applicable')) {
        view.current_state = 'unknown';
        view.target_state = 'unknown';
        view.delta = 'unknown';
        view.nodes = [];
        delete view.runtime_data_flows;
        delete view.decisions_and_gaps;
      }
      blueprint.relations = [];
      break;
    }
    case 'remove-initial-load-strategy': delete asRecord(flow.initial_load)!.strategy; break;
    case 'remove-mutation-publication': delete mutation.publication_ref; break;
    case 'remove-subscription-snapshot': delete subscription.replay_or_snapshot; break;
    case 'background-without-recovery': mutation.kind = 'background'; delete mutation.recovery_ref; break;
    case 'remove-subscription-cleanup': delete subscription.cleanup; break;
    case 'empty-runtime-flow-content': {
      for (const field of ['triggers', 'mutations', 'publications', 'subscriptions', 'consumers', 'evidence_refs', 'verification_refs']) flow[field] = [];
      break;
    }
    case 'dangling-runtime-local-refs': {
      mutation.publication_ref = 'publication:missing';
      mutation.recovery_ref = 'recovery:missing';
      subscription.consumer_ref = 'consumer:missing';
      const consumer = asRecords(flow.consumers)[0];
      consumer.initial_load_ref = 'initial-load:missing';
      consumer.update_ref = 'publication:missing';
      break;
    }
    case 'duplicate-runtime-local-id': flow.publications = [...asRecords(flow.publications), clone(asRecords(flow.publications)[0])]; break;
    case 'orphan-mutation-publication': {
      const publication = clone(asRecords(flow.publications)[0]);
      publication.publication_id = 'unconsumed-ledger-change';
      flow.publications = [...asRecords(flow.publications), publication];
      mutation.publication_ref = 'publication:unconsumed-ledger-change';
      break;
    }
    case 'orphan-consumer': {
      const consumer = clone(asRecords(flow.consumers)[0]);
      consumer.consumer_id = 'orphan-ledger-consumer';
      delete consumer.initial_load_ref;
      delete consumer.update_ref;
      flow.consumers = [...asRecords(flow.consumers), consumer];
      break;
    }
    case 'dangling-cross-view-refs': {
      scenario.logical_refs = ['contract:missing'];
      scenario.runtime_refs = ['view:runtime/flow:missing'];
      scenario.development_owner_ref = 'view:development/node:missing';
      asRecords(blueprint.relations)[0].to = 'view:runtime/node:missing';
      flow.logical_contract_refs = ['contract:missing'];
      flow.external_contract_refs = ['contract:missing'];
      flow.development_owner_ref = 'view:development/node:missing';
      asRecord(flow.source_of_truth)!.authority = 'view:runtime/node:missing';
      break;
    }
    case 'duplicate-flow-conflicting-owner': {
      const second = clone(flow);
      second.flow_id = 'ledger-refresh-flow-2';
      (second.state_owner as BlueprintRecord).ref = 'view:runtime/node:ledger-store';
      findView(blueprint, 'runtime').runtime_data_flows = [flow, second];
      break;
    }
    case 'remove-runtime-trigger-assessment-item': {
      delete asRecord(asRecord(blueprint.app_lens)?.runtime_flow_trigger_assessment)!.persistent_or_remote_ui;
      break;
    }
    case 'remove-flow-while-triggered': findView(blueprint, 'runtime').runtime_data_flows = []; break;
    case 'all-runtime-triggers-false-without-na': {
      const assessment = asRecord(asRecord(blueprint.app_lens)?.runtime_flow_trigger_assessment)!;
      for (const entry of Object.values(assessment)) asRecord(entry)!.applies = false;
      const runtime = findView(blueprint, 'runtime');
      runtime.runtime_data_flows = [];
      delete runtime.runtime_data_flow_disposition;
      break;
    }
    case 'questioning-writer-provider': questioning!.provider_id = asRecord(blueprint.review_summary)!.authored_by; break;
    case 'remove-questioning': delete asRecord(blueprint.review_summary)!.questioning; break;
    case 'remove-questioning-scope': questioning!.items = asRecords(questioning!.items).slice(0, -1); break;
    case 'self-report-contract-readiness': asRecord(asRecord(asRecord(blueprint.review_summary)?.admission)?.current_slice)!.contracts_ready = false; break;
    case 'remove-current-facts-provider': blueprint.providers = asRecords(blueprint.providers).filter(provider => provider.provider_id !== 'current-facts-discovery'); break;
    case 'remove-conventions-provider': blueprint.providers = asRecords(blueprint.providers).filter(provider => provider.provider_id !== 'conventions-knowledge'); break;
    case 'claim-conventions-available-without-file': {
      const provider = asRecords(blueprint.providers).find(item => item.provider_id === 'conventions-knowledge')!;
      provider.available = true;
      delete provider.missing_disposition;
      break;
    }
    case 'disable-contract-provider-without-disposition': {
      const provider = asRecords(blueprint.providers).find(item => item.provider_id === 'se-manual-contracts')!;
      provider.requirement = 'optional';
      provider.available = false;
      delete provider.missing_disposition;
      break;
    }
    case 'exceed-frontier-budget': questioning!.repeated_frontier_count = 3; questioning!.frontier_budget = 2; break;
    case 'erase-unknown-with-na': gap.status = 'not_applicable'; break;
    case 'remove-future-gap-owner': delete gap.owner; break;
    case 'provider-writes-p2-ready': asRecords(blueprint.providers)[0].writes = ['p2_ready_set']; break;
    case 'duplicate-authority-provider': blueprint.providers = [...asRecords(blueprint.providers), clone(asRecords(blueprint.providers)[0])]; break;
    case 'conditional-provider': asRecords(blueprint.providers)[1].requirement = 'conditional'; break;
    case 'tamper-provider-authority': asRecords(blueprint.providers)[0].authority_rule = 'Blueprint author is authority.'; break;
    case 'tamper-conventions-authority': asRecords(blueprint.providers).find(item => item.provider_id === 'conventions-knowledge')!.authority_rule = 'Model inference is authority.'; break;
    case 'remove-evolution-evidence': evolutionDecision.variation_evidence = []; break;
    case 'remove-evolution-impact': delete evolutionDecision.impact; break;
    case 'remove-evolution-reextract-condition': delete evolutionDecision.reextract_condition; break;
    case 'move-evolution-to-maison-namespace': evolutionDecision.namespace = 'goal_requires'; break;
    case 'evolution-human-decision-unknown': evolutionDecision.human_decision = 'defer_to_next_release'; break;
    case 'duplicate-current-scope-item':
      asRecord(asRecord(blueprint.discovery)!.inputs)!.current_scope_items = [...scopeItems, clone(scopeItems[0])];
      break;
    case 'current-scope-provenance-mismatch': asRecord(scopeItems[0].provenance)!.source_ref = 'requirements/other.md#REQ-OTHER'; break;
    case 'duplicate-traceability-mapping':
      asRecord(blueprint.discovery)!.requirement_traceability = [...traceMappings, clone(traceMappings[0])];
      break;
    case 'traceability-extra-item':
      asRecord(blueprint.discovery)!.requirement_traceability = [
        ...traceMappings,
        { item_id: 'not-a-current-scope-item', blueprint_refs: ['view:runtime/flow:ledger-refresh-flow'] },
      ];
      break;
    case 'traceability-empty-refs': traceMappings[0].blueprint_refs = []; break;
    case 'traceability-dangling-ref': traceMappings[0].blueprint_refs = ['view:logical/node:not-real']; break;
    case 'establish-seam-missing-proof': {
      evolutionDecision.human_decision = 'establish_seam';
      evolutionDecision.closure_proofs = {
        contract_compatibility: 'test/ledger/closure.test.ts#proveSeamContractCompatibility',
        provider_replacement: 'test/ledger/closure.test.ts#proveSeamProviderReplacement',
        absence_failure: 'test/ledger/closure.test.ts#proveSeamAbsenceFailure',
      };
      evolutionDecision.tests = Object.values(evolutionDecision.closure_proofs as Record<string, string>);
      break;
    }
    case 'establish-seam-aliased-proofs': {
      const aliased = 'test/ledger/closure.test.ts#proveSeamContractCompatibility';
      evolutionDecision.human_decision = 'establish_seam';
      evolutionDecision.closure_proofs = {
        contract_compatibility: aliased, provider_replacement: aliased, absence_failure: aliased, consumer_no_bypass: aliased,
      };
      evolutionDecision.tests = [aliased];
      break;
    }
    case 'establish-seam-proof-outside-tests': {
      evolutionDecision.human_decision = 'establish_seam';
      evolutionDecision.closure_proofs = {
        contract_compatibility: 'test/ledger/closure.test.ts#proveSeamContractCompatibility',
        provider_replacement: 'test/ledger/closure.test.ts#proveSeamProviderReplacement',
        absence_failure: 'test/ledger/closure.test.ts#proveSeamAbsenceFailure',
        consumer_no_bypass: 'test/ledger/closure.test.ts#proveSeamConsumerNoBypass',
      };
      evolutionDecision.tests = Object.values(evolutionDecision.closure_proofs as Record<string, string>).slice(0, 3);
      break;
    }
    case 'keep-mismatched-derived-current': derivedResult.input_revision = 1; derivedResult.status = 'current'; break;
    case 'stale-derived-without-superseding': derivedResult.status = 'stale'; delete derivedResult.superseded_by_revision; break;
    case 'remove-derived-result-id': delete derivedResult.result_id; break;
    case 'add-p2-ready-set': blueprint.p2_ready_set = { status: 'ready' }; break;
    // ---- M7：applicability × evolution_impact 正交 ----
    case 'remove-evolution-impact-field':
      delete findView(blueprint, 'logical').evolution_impact;
      break;
    case 'evolution-impact-on-not-applicable-view':
      findView(blueprint, 'deployment').evolution_impact = 'changed';
      break;
    case 'all-views-verified-unchanged': {
      for (const view of asRecords(blueprint.design_views).filter(item => item.applicability === 'applicable')) {
        makeViewVerifiedUnchanged(blueprint, String(view.view_id), ['src/ledger/LedgerRepository.ts']);
      }
      break;
    }
    case 'verified-unchanged-without-evidence': {
      const view = findView(blueprint, 'development');
      makeViewVerifiedUnchanged(blueprint, 'development', undefined, questioning);
      delete view.unchanged_evidence;
      break;
    }
    case 'verified-unchanged-masks-change': {
      const view = findView(blueprint, 'development');
      view.evolution_impact = 'verified_unchanged';
      view.unchanged_evidence = {
        evidence_refs: ['src/ledger'],
        current_state_ref: 'src/ledger',
      };
      // 视图与节点都仍声明 current≠target 的本次 delta：不变声明掩盖真实变化
      break;
    }
    case 'verified-unchanged-masks-view-level-change': {
      // P0-1 返修反例：把**节点**全部抹平，但**视图自身**仍宣告 current≠target 与实质 delta。
      // 只有节点级检查时这条会假绿（且 runtime 还会因此跳过六类 flow 触发条件）。
      const view = findView(blueprint, 'development');
      view.evolution_impact = 'verified_unchanged';
      view.unchanged_evidence = { evidence_refs: ['src/ledger'], current_state_ref: 'src/ledger' };
      for (const node of asRecords(view.nodes)) {
        node.target_state = node.current_state;
        node.delta = 'none';
      }
      alignUnchangedQuestioning(questioning, 'view:development', ['src/ledger']);
      break;
    }
    case 'verified-unchanged-questioning-not-verified': {
      makeViewVerifiedUnchanged(blueprint, 'development', undefined, questioning);
      const item = asRecords(questioning!.items).find(entry => entry.scope_ref === 'view:development')!;
      item.disposition = 'not_applicable';
      break;
    }
    case 'verified-unchanged-questioning-unrelated-evidence': {
      // P0-1 返修反例：以 answered_with_evidence 作答，但引用的证据与该视图交出的不变依据无交集。
      makeViewVerifiedUnchanged(blueprint, 'development', undefined, questioning);
      const item = asRecords(questioning!.items).find(entry => entry.scope_ref === 'view:development')!;
      item.evidence_refs = ['test/ledger/totally-unrelated.test.ts'];
      break;
    }
    default: throw new Error(`未知 mutator：${mutator}`);
  }
}

interface FixtureCase {
  id: string;
  mutator: string;
  expected_issue: string;
}

function readCases(file: string): FixtureCase[] {
  return (YAML.parse(fs.readFileSync(path.join(FIXTURE_ROOT, file), 'utf8')) as { cases: FixtureCase[] }).cases;
}

function makeRef(artifactSha256: string, target: ComponentBlueprintRef['target']): ComponentBlueprintRef {
  return {
    artifact: 'component-blueprint@1',
    component_id: 'ledger',
    blueprint_id: 'ledger-app-blueprint',
    revision: 2,
    source_fingerprint: String(validBlueprint().source_fingerprint),
    artifact_sha256: artifactSha256,
    target,
  };
}

function withTempProject(run: (projectRoot: string, filePath: string) => void): void {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-blueprint-'));
  const projectRoot = path.join(tempRoot, 'project');
  fs.cpSync(VALID_PROJECT, projectRoot, { recursive: true });
  const filePath = componentBlueprintPath(projectRoot, 'ledger-app-blueprint');
  try { run(projectRoot, filePath); } finally { fs.rmSync(tempRoot, { recursive: true, force: true }); }
}

function smallBlueprint(projectRoot: string, fixed = true): { blueprint: BlueprintRecord; context: ComponentBlueprintValidationContext } {
  const source = 'requirements/compact.md', text = `${fixed ? '按小型处理：' : ''}已有标题为空时返回“未命名”，其余标题保持原样。`;
  fs.mkdirSync(path.join(projectRoot, 'requirements'), { recursive: true }); fs.writeFileSync(path.join(projectRoot, source), text);
  const items = prepareBlueprintSourceItems(projectRoot, [source], '2026-11-11T00:00:00Z');
  const provenance = { source_ref: source, evidence_strength: 'authoritative' };
  const blueprint: BlueprintRecord = { artifact: 'component-blueprint@1', component_id: 'ledger', blueprint_id: 'ledger-app-blueprint', revision: 1,
    discovery: { inputs: { current_scope_items: items }, requirement_traceability: [{ item_id: items[0]!.item_id, blueprint_refs: ['view:development/node:change'] }] },
    design_views: [{ view_id: 'development', nodes: [{ node_id: 'change', owner: 'title-owner', current_state: '空标题返回空串', target_state: '空标题返回未命名，其余保持', provenance,
      verification_refs: ['AC-1'], acceptance: { criteria: [{ id: 'AC-1', priority: 'P1', description: '空标题兼容默认值', testable: true,
        verification_steps: ['以空串调用标题展示函数'], expected_result: '未命名', ut_layer: 'unit', ut_focus: '空串与非空标题对照' }] }, contracts: { files: ['src/title.ts'] } }] }] };
  refreshBlueprintFingerprints(blueprint);
  const facts = Object.fromEntries(Object.entries({ design_tradeoff: false, unclosed_impact: false, irreversible_data: false, dependent_results: false, cross_component: false, expectations_clear: true, unique_approach: fixed })
    .map(([key, value]) => [key, { value, reason: 'unit fixture: already parsed A context', sources: [source] }])) as unknown as DeliveryFacts;
  const intake: RequestIntake = { session_ref: 'unit-native#user', session_id: 'unit-native', user: { id: 'user', text, line: 1 },
    boundary: { origin_user_id: 'user', explanation: '本请求', source_line: 1 }, front_door_loaded: true,
    control: { exempt: false, scope: 'request', ...(fixed ? { fixed: 'small' as const } : {}), excluded: [], sources: ['unit-native#user'] }, facts, policy: resolveDeliveryPolicy(facts, fixed ? 'small' : undefined),
    baseline: { base: 'a'.repeat(40), head: 'WORKTREE', source: 'captured', detail: 'unit fixture', initial_dirty: [] }, targets: ['src/title.ts'], attribution_unknown: [], source_reads: [source], content_fingerprint: 'b'.repeat(64), gaps: [] };
  return { blueprint, context: { projectRoot, requestIntake: intake, requestSourceItems: items } };
}

function withPublicSmallBlueprint(run: (fixture: {
  root: string; canonical: string; id: string; source: string; nativeFile: string;
  cli: (args: string[], blueprintId?: string) => SpawnSyncReturns<string>;
  requestCli: (args: string[]) => SpawnSyncReturns<string>;
  startRequest: (id: string) => void;
  addFact: (content: string) => void;
  prepareBoundRequest: (reportDir: string) => { requestFile: string; sourceRefs: string[] };
}) => void, { automaticStorage = false, requestSuffix = '' }: { automaticStorage?: boolean; requestSuffix?: string } = {}): void {
  withTempProject(root => {
    const { blueprint } = smallBlueprint(root, !automaticStorage), id = 'compact-cli';
    const source = automaticStorage ? 'src/filter.ts' : 'src/title.ts';
    const requirement = automaticStorage
      ? '已有列表应用已定筛选规则，返回列表且应用冷启动后恢复最近筛选。'
      : '按小型处理：空标题返回未命名，其余不变。';
    blueprint.blueprint_id = id;
    fs.mkdirSync(path.join(root, 'src'), { recursive: true });
    fs.writeFileSync(path.join(root, source), automaticStorage ? 'export const recentFilter = "";\n' : 'export const title = "";\n');
    if (automaticStorage) {
      const requirementFile = 'requirements/compact.md';
      fs.writeFileSync(path.join(root, requirementFile), requirement);
      const items = prepareBlueprintSourceItems(root, [requirementFile], '2026-11-11T00:00:00Z');
      const provenance = { source_ref: requirementFile, evidence_strength: 'authoritative' };
      blueprint.discovery = { inputs: { current_scope_items: items }, requirement_traceability: [
        { item_id: items[0]!.item_id, blueprint_refs: ['view:development/node:change'] },
      ] };
      const node = asRecords(asRecords(blueprint.design_views)[0]!.nodes)[0]!;
      Object.assign(node, { provenance, current_state: '已有列表使用默认筛选', target_state: requirement,
        acceptance: { criteria: [{ id: 'AC-1', priority: 'P1', description: '返回和冷启动恢复筛选', testable: true,
          verification_steps: ['筛选列表', '返回列表', '退出进程后冷启动并打开列表'],
          expected_result: '列表返回及冷启动后均显示相同筛选结果', ut_layer: 'both',
          ut_focus: '筛选结果及持久化往返', device_focus: '实际返回和关闭进程后的冷启动读回' }] },
        contracts: { files: [source] },
      });
      blueprint.decisions_and_gaps = { decisions: [{ decision_id: 'filter-storage-choice', kind: 'design_choice', owner: 'title-owner',
        status: 'decided_with_authority', verification_refs: ['AC-1'], resolution: '沿用已有本地存储适配器',
        impact: '局限于列表模块内部', alternatives: [{ option: '使用本地配置', rejected_reason: '重复已有存储适配器' }] }], gaps: [] };
      refreshBlueprintFingerprints(blueprint);
    }
    const framework = path.resolve(__dirname, '../../..');
    fs.mkdirSync(path.join(root, 'framework'), { recursive: true });
    fs.symlinkSync(path.join(framework, 'workflows'), path.join(root, 'framework/workflows'), process.platform === 'win32' ? 'junction' : 'dir');
    fs.writeFileSync(path.join(root, '.gitignore'), '.claude-fixture/\ndoc/reports/\nframework/\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
    git('init'); git('config', '--local', 'core.autocrlf', 'false'); git('add', '-A');
    git('-c', 'user.name=BlueprintTest', '-c', 'user.email=blueprint@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'source baseline');
    const head = git('rev-parse', 'HEAD'), home = path.join(root, '.claude-fixture'), session = '11111111-2222-4333-8444-555555555555';
    const nativeFile = path.join(home, 'projects/fixture', session + '.jsonl'), rows: unknown[] = [];
    const add = (row: object) => rows.push({ sessionId: session, cwd: root, timestamp: '2026-11-11T12:00:00Z', ...row });
    let count = 0;
    const tool = (name: string, input: object, output: string) => {
      const call = `tool-${++count}`;
      add({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: call, name, input }] } });
      add({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: call, content: output }] } });
    };
    const startRequest = (userId: string) => {
      const draft = path.relative(root, componentBlueprintPath(root, id)).replace(/\\/g, '/');
      const address = userId === 'user-small' ? `请更新现有草稿 ${draft}。` : '';
      add({ type: 'user', uuid: userId, message: { role: 'user', content: requirement + '原需求在 requirements/compact.md。' + address + requestSuffix } });
      tool('Bash', { command: 'git rev-parse HEAD' }, head); tool('Bash', { command: 'git status --porcelain' }, git('status', '--porcelain'));
      for (const file of [source, 'requirements/compact.md']) tool('Read', { file_path: path.join(root, file) }, fs.readFileSync(path.join(root, file), 'utf8'));
      add({ type: 'assistant', message: { role: 'assistant', content: `本请求的用户行为已有明确要求；Q1=否；Q2=否；Q3=否；依赖结果=否；跨部件=否；预期明确=是；做法唯一=${automaticStorage ? '否' : '是'}。依据 ${source}、requirements/compact.md。` } });
      fs.mkdirSync(path.dirname(nativeFile), { recursive: true }); fs.writeFileSync(nativeFile, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
    };
    startRequest('user-small');
    // The design is authored after the native request's actual initial HEAD/status observation.
    const canonical = componentBlueprintPath(root, id); fs.mkdirSync(path.dirname(canonical), { recursive: true }); fs.writeFileSync(canonical, YAML.stringify(blueprint));
    const runCli = (script: string, args: string[]) => spawnSync(process.execPath, [...testCliArgs(path.join(framework, 'harness', script)),
      '--project-root', root, '--framework-root', framework, ...args], { cwd: path.join(framework, 'harness'), encoding: 'utf8', timeout: 60000,
      env: { ...process.env, CLAUDE_CONFIG_DIR: home, TS_NODE_PROJECT: path.join(framework, 'harness/tsconfig.json') } });
    const cli = (args: string[], blueprintId = id) => runCli('scripts/check-component-blueprint.ts', ['--blueprint', blueprintId, '--json', ...args]);
    const requestCli = (args: string[]) => runCli('harness-runner.ts', args);
    const prepareBoundRequest = (reportDir: string) => {
      const options = { projectRoot: root, frameworkRoot: framework, blueprintId: id };
      const prepared = prepareDesignRequest({ ...options, reportDir, targets: [source],
        requirementSources: ['requirements/compact.md'], sessionRef: nativeFile + '#user-small' });
      assert(!prepared.originGap, prepared.originGap ?? '意外缺少设计请求来源');
      const requestFile = path.relative(root, prepared.requestFile).split(path.sep).join('/');
      prepareCanonicalBlueprintSource(root, id, { requestIntake: prepared.intake, requestSourceItems: prepared.currentScopeItems }, { requestFile: prepared.requestFile });
      assert(bindDesignRequestBlueprint({ ...options, requestFile }), '旧请求须绑定有效蓝图');
      return { requestFile, sourceRefs: prepared.sourceRefs };
    };
    const originalHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = home;
    const addFact = (content: string) => {
      const entry = rows.length;
      add({ type: 'assistant', message: { role: 'assistant', content } });
      fs.appendFileSync(nativeFile, JSON.stringify(rows[entry]) + '\n');
    };
    try { run({ root, canonical, id, source, nativeFile, cli, requestCli, startRequest, addFact, prepareBoundRequest }); }
    finally {
      if (originalHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = originalHome;
    }
  });
}

function test(name: string, run: () => void): UnitCaseResult {
  const endUnitCase = beginUnitCase(name);
  if (!endUnitCase) return discoveryResult(name);
  try {
    run();
    return { name, ok: true };
  } catch (error) {
    return { name, ok: false, error: (error as Error).stack ?? (error as Error).message };
  } finally { endUnitCase(); }
}

export function runContentWarnCases(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];
  results.push(test('content WARN: original ad508cb9 reports whole-blueprint missing use-case version once at its canonical fragment', () => {
    const bp = readYaml(path.resolve(FIXTURE_ROOT, '..', 'blueprint-content', 'ad508cb9.yaml'));
    const before = JSON.stringify(bp);
    const issues = diagnoseBlueprintContent(bp);
    assert(issues.length === 1 && issues[0]!.id === 'blueprint_content_incomplete' && issues[0]!.severity === 'WARN', JSON.stringify(issues));
    assert(issues[0]!.path === '$.design_views[1].runtime_data_flows[0].use_cases.schema_version'
      && issues[0]!.message.includes('整份蓝图') && issues[0]!.message.includes('schema_version'), JSON.stringify(issues));
    assert(JSON.stringify(bp) === before, '版本提醒改写了原用例片段');
  }));

  results.push(test('content WARN: missing version requires entries and follows the existing consumer truthiness without validating version values', () => {
    const source = readYaml(path.resolve(FIXTURE_ROOT, '..', 'blueprint-content', 'ad508cb9.yaml'));
    const fragment = asRecord(asRecords(asRecords(source.design_views)[1]!.runtime_data_flows)[0]!.use_cases)!;
    const versionIssues = (bp: BlueprintRecord) => diagnoseBlueprintContent(bp).filter(item => item.path.endsWith('.schema_version'));
    for (const value of [undefined, {}, [], '仅说明', { use_cases: [] }, { use_cases: {} }]) {
      const bp = { blueprint_id: 'empty', design_views: [{ view_id: 'runtime', use_cases: value }] };
      assert(versionIssues(bp).length === 0, `无条目却要求版本：${JSON.stringify(value)}`);
    }
    for (const version of [undefined, null, false, 0, '', '2.0', 'unknown-version', 1, {}, []]) {
      const bp = { blueprint_id: 'version', design_views: [{ view_id: 'runtime', use_cases: { ...fragment, schema_version: version } }] };
      assert(versionIssues(bp).length === (version ? 0 : 1), `与原版本真值判据不一致：${JSON.stringify(version)}`);
    }
  }));

  results.push(test('content WARN: root targets and distributed metadata count; gaps and non-target records do not; physical references report once', () => {
    const source = readYaml(path.resolve(FIXTURE_ROOT, '..', 'blueprint-content', 'ad508cb9.yaml'));
    const fragment = asRecord(asRecords(asRecords(source.design_views)[1]!.runtime_data_flows)[0]!.use_cases)!;
    const shared = { node_id: 'shared', use_cases: fragment };
    const bp: BlueprintRecord = { blueprint_id: 'distributed', schema_version: '2.0', design_views: [
      { view_id: 'runtime', nodes: [shared] }, { view_id: 'development', nodes: [shared, { node_id: 'other', use_cases: clone(fragment) }] },
    ], decisions_and_gaps: { gaps: [{ gap_id: 'not-consumable', use_cases: { schema_version: '2.0' } }] },
    metadata: { use_cases: { schema_version: '2.0' } } };
    const issues = diagnoseBlueprintContent(bp);
    assert(issues.length === 1 && issues[0]!.path === '$.design_views[0].nodes[0].use_cases.schema_version', JSON.stringify(issues));
    bp.use_cases = { schema_version: '2.0' };
    assert(diagnoseBlueprintContent(bp).length === 0, '可直接引用的根蓝图版本未被计入');
    bp.use_cases = fragment;
    assert(diagnoseBlueprintContent(bp)[0]?.path === '$.use_cases.schema_version', '根蓝图条目未成为首个可消费片段');
    bp.design_views = [...asRecords(bp.design_views), { view_id: 'metadata', use_cases: { schema_version: '2.0' } }];
    assert(diagnoseBlueprintContent(bp).length === 0, '另一个仅版本片段未消除整图缺版本提醒');
    const rootOnly = { blueprint_id: 'root-only', use_cases: fragment };
    assert(diagnoseBlueprintContent(rootOnly)[0]?.path === '$.use_cases.schema_version', '只有根蓝图用例时漏报');
    assert(diagnoseBlueprintContent({ blueprint_id: 'gap-only', decisions_and_gaps: { gaps: [{ gap_id: 'unavailable', use_cases: fragment }] },
      metadata: { use_cases: fragment } }).length === 0, '非可消费位置的条目被要求补版本');
  }));

  results.push(test('content WARN: original 397b092f target content locates all 16 AC/BD and other own defects; accepted sample stays quiet', () => {
    const fixtureDir = path.resolve(FIXTURE_ROOT, '..', 'blueprint-content');
    for (const name of ['397b092f', 'accepted-oct14']) {
      const bp = readYaml(path.join(fixtureDir, `${name}.yaml`));
      const before = JSON.stringify(bp);
      const issues = diagnoseBlueprintContent(bp);
      assert(JSON.stringify(bp) === before, '只读条目诊断改写了输入');
      assert(issues.every(item => item.severity === 'WARN'), '内容诊断升级为阻断');
      if (name === 'accepted-oct14') { assert(issues.length === 0, JSON.stringify(issues)); continue; }
      const acceptance = issues.filter(item => /acceptance\.(criteria|boundaries)\[/.test(item.path));
      assert(new Set(acceptance.map(item => item.path)).size === 16, '16条原始AC/BD未逐条定位');
      assert(acceptance.some(item => item.message.includes('description') && item.path.endsWith('criteria[0]')), '缺description没有明确缺键');
      assert(acceptance.some(item => item.message.includes('testable, verification_steps, expected_result')), 'AC缺键被含糊摘要替代');
      assert(acceptance.some(item => item.message.includes('scenario, handling, expected_behavior')), 'BD缺键被含糊摘要替代');
      for (const field of ['performance', 'interfaces', 'data_models', 'use_cases']) assert(issues.some(item => item.path.includes(`.${field}`)), `遗漏${field}自身问题`);
      assert(!issues.some(item => item.path.includes('state_management')), '为397b样本新增了state必填');
      assert(new Set(issues.map(item => `${item.path}:${item.message}`)).size === issues.length, '重复目标引用造成重复诊断');
    }
  }));

  results.push(test('content WARN: legal distributed fragments and derived metadata do not require a whole Feature', () => {
    const bp = validBlueprint();
    const view = findView(bp, 'development');
    const useCases = readYaml(path.resolve(FIXTURE_ROOT, '..', 'blueprint-design-inputs', 'use-cases.yaml'));
    delete useCases.schema_version; delete useCases.feature;
    const bd = { id: 'BD-1', priority: 'P1', description: '边界', ut_layer: 'device', scenario: '失败', handling: '重试', expected_behavior: '保留输入' };
    const nfr = { id: 'NFR-1', metric: 'latency', threshold: '1', unit: 's', description: '耗时' };
    const model = { name: 'Model', file: 'src/Model.ts', kind: 'interface', fields: [{ name: 'ok', type: 'boolean', required: false }] };
    const existing = asRecords(view.nodes)[0]!;
    view.nodes = [
      { ...existing, node_id: 'boundaries-only', acceptance: { boundaries: [bd] } },
      { ...existing, node_id: 'performance-only', acceptance: { performance: [nfr] } },
      { ...existing, node_id: 'no-files', contracts: { data_models: [model], state_management: [{}] } },
      { ...existing, node_id: 'case-content', use_cases: useCases },
      { ...existing, node_id: 'case-metadata', use_cases: { schema_version: '2' } },
      { ...existing, node_id: 'duplicate-local-id', acceptance: { boundaries: [bd] } },
      { ...existing, node_id: 'empty-optional', acceptance: { criteria: [], boundaries: null }, contracts: { interfaces: null }, use_cases: { use_cases: [] } },
    ];
    const issues = diagnoseBlueprintContent(bp);
    assert(issues.length === 0, JSON.stringify(issues));
    // 根业务契约的 operation/DTO 不属于 typed contracts。
    bp.contracts = [{ contract_id: 'business-operation', operations: [{ name: 'open' }], dtos: [{ name: 'Request', fields: [{ name: 'value' }] }] }];
    assert(diagnoseBlueprintContent(bp).length === 0, '根operation/DTO被误当施工类型');
  }));

  results.push(test('content WARN: written state collections share loader shape rules without new required state fields', () => {
    const bp = validBlueprint(); const flow = runtimeFlow(bp);
    flow.contracts = { state_management: [{}] };
    assert(diagnoseBlueprintContent(bp).length === 0, '空state被新增必填');
    flow.contracts = { state_management: [{ ordered_steps: [1, 'valid'], lifecycle_triggers: {}, mutations: {}, consumers: [null, { consumer_id: 'ok' }] }] };
    const issues = diagnoseBlueprintContent(bp);
    for (const field of ['ordered_steps[0]', 'lifecycle_triggers', 'mutations', 'consumers[0]']) assert(issues.some(item => item.path.endsWith(field)), `遗漏state坏形状${field}`);
    assert(issues.every(item => !item.message.includes('data/holder')), '添加了新state规则');
  }));

  results.push(test('content WARN: real checker CLI text/JSON preserve canonical diagnostic paths separately from eight-chapter display', () => {
    withTempProject((projectRoot, filePath) => {
      const bp = readYaml(filePath); const views = asRecords(bp.design_views);
      const contentAuthority = { source_ref: 'src/ledger/LedgerRepository.ts', evidence_strength: 'authoritative' };
      views[0]!.provenance = contentAuthority;
      views[0]!.acceptance = { boundaries: [{ id: 'BD-99', priority: 'P1', ut_layer: 'device' }] };
      const original = readYaml(path.resolve(FIXTURE_ROOT, '..', 'blueprint-content', 'ad508cb9.yaml'));
      const runtimeIndex = views.findIndex(view => view.view_id === 'runtime');
      const flow = asRecords(views[runtimeIndex]!.runtime_data_flows)[0]!;
      flow.provenance = contentAuthority;
      flow.use_cases = asRecords(asRecords(original.design_views)[1]!.runtime_data_flows)[0]!.use_cases;
      bp.source_fingerprint = fingerprintBlueprintSources(bp);
      for (const result of asRecords(bp.derived_results)) result.source_fingerprint = bp.source_fingerprint;
      fs.writeFileSync(filePath, YAML.stringify(bp), 'utf8');
      const originalBytes = fs.readFileSync(filePath);
      const expectedPath = '$.design_views[0].acceptance.boundaries[0]';
      const versionPath = `$.design_views[${runtimeIndex}].runtime_data_flows[0].use_cases.schema_version`;
      const harnessRoot = path.resolve(__dirname, '..', '..');
      const invoke = (args: string[]) => spawnSync(process.execPath, [...testCliArgs(path.join(harnessRoot, 'scripts/check-component-blueprint.ts'), [require.resolve('ts-node/dist/bin'), '--transpile-only']), '--project-root', projectRoot,
        '--blueprint', 'ledger-app-blueprint', ...args], { cwd: harnessRoot, encoding: 'utf8' });
      const jsonCli = invoke(['--write-review', '--json']); const report = JSON.parse(jsonCli.stdout);
      assert(jsonCli.status === 0 && report.status === 'PASS', jsonCli.stdout + jsonCli.stderr);
      assert(report.issues.some((item: BlueprintRecord) => item.id === 'blueprint_content_incomplete' && item.path === expectedPath && String(item.message).includes('expected_behavior')), 'JSON漏了自身内容WARN');
      assert(report.issues.filter((item: BlueprintRecord) => item.path === versionPath && item.severity === 'WARN').length === 1, 'JSON遗漏或重复整图缺版本WARN');
      const textCli = invoke([]);
      assert(textCli.status === 0 && textCli.stdout.includes(`[WARN] ${expectedPath}:`) && textCli.stdout.includes('expected_behavior'), textCli.stdout + textCli.stderr);
      assert(textCli.stdout.includes(`[WARN] ${versionPath}:`) && textCli.stdout.includes('schema_version'), textCli.stdout + textCli.stderr);
      const markdown = fs.readFileSync(report.review_document.path, 'utf8').replace(/\\([\\`*_[\]])/g, '$1');
      assert(markdown.includes('## 8 怎么算做完') && !markdown.includes(expectedPath) && !markdown.includes(versionPath), '评审正文重复展示了机器诊断');
      assert(fs.readFileSync(filePath).equals(originalBytes), '诊断或渲染修正了canonical');
    });
  }));

  return results;
}

export function runAll(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];

  results.push(test('B1 public checker prepares genuine design subject once and readonly ref reuses the same request with the same review file and no CU', () => withPublicSmallBlueprint(({ root, canonical, id, source, nativeFile, cli }) => {
    const first = cli(['--session-ref', nativeFile + '#user-small', '--target', source, '--requirement-source', 'requirements/compact.md', '--report-dir', 'doc/reports/short-design', '--prepare-source', '--write-review']);
    assert(first.status === 0, first.stderr + first.stdout);
    const output = JSON.parse(first.stdout), requestPath = path.join(root, output.request_file), request = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
    assert(request.phase === 'component-design' && request.baseline.base === undefined && output.design_scope === 'small-request-design', first.stdout);
    assert(request.blueprint?.ref.blueprint_id === id && request.blueprint.acceptance_ids.includes('AC-1') && output.blueprint_binding.ref.artifact_sha256 === request.blueprint.ref.artifact_sha256, '未绑定实际canonical身份/AC');
    const reviewPath = blueprintReviewPath(root, id);
    const review = fs.readFileSync(reviewPath, 'utf8');
    assert(output.review_document.status === 'refreshed' && output.review_document.path === reviewPath, '短设计应生成同版八章');
    assert(review.split('## 8 ')[1]?.includes('以空串调用标题展示函数') && review.includes('空串与非空标题对照')
      && review.includes('未命名'), '短稿验收应保留操作、对照及可观察结果');
    assert(fs.readdirSync(path.dirname(path.dirname(canonical))).length === 1, '小型创建了CU/其它设计物');
    const loaded = loadCanonicalBlueprint(root, id), ref: ComponentBlueprintRef = { artifact: 'component-blueprint@1', component_id: String(loaded.blueprint.component_id), blueprint_id: id, revision: Number(loaded.blueprint.revision), source_fingerprint: String(loaded.blueprint.source_fingerprint), artifact_sha256: loaded.artifactSha256, target: { kind: 'node', view_id: 'development', id: 'change' } };
    const before = [canonical, requestPath, ...output.source_refs.map((file: string) => path.join(root, file))].map(file => fs.readFileSync(file, 'utf8'));
    const requestOptions = { projectRoot: root, frameworkRoot: path.resolve(__dirname, '../../..'), blueprintId: id, requestFile: output.request_file };
    const readonly = prepareDesignRequest({ ...requestOptions, readonly: true });
    assert(!readonly.originGap, readonly.originGap ?? '只读原请求须保留来源');
    const { initialDesignAuthorInstruction, initialDesignInvocationLabel } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
    const { buildInitialDesignGoalManifest } = require('../../scripts/utils/goal-manifest') as typeof import('../../scripts/utils/goal-manifest');
    const requirement = '按小型处理。最近搜索冷启动后保留，重复搜索去重且最新在前。';
    const manifest = buildInitialDesignGoalManifest({ feature: id, run_id: 'short-design-instructions', adapter: 'claude', requirement,
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot: root });
    const observation = { kind: 'author' as const, blueprintPath: canonical, candidatesPath: path.join(path.dirname(canonical), 'change-unit-candidates.json'),
      issues: [], request: { frame: 'small' as const, prepared: readonly } };
    const prompt = initialDesignAuthorInstruction({ projectRoot: root, frameworkRoot: requestOptions.frameworkRoot, manifest, observation, autonomyAuthorized: true });
    assert(prompt.includes('触发、先后步骤及可观察结果') && prompt.includes('触发真实读回'), '小型作者收到操作和真实观察提示');
    assert(initialDesignInvocationLabel(observation) === 'initial-design-author', '小型作者沿原有派发');
    assert(!prompt.includes('必答范围') && !fs.existsSync(observation.candidatesPath), '小型不新增质询或 CU');
    const context = { requestIntake: readonly.intake, requestSourceItems: readonly.currentScopeItems };
    assert(resolveCliRefTarget(root, id, request.blueprint.ref, context), '原请求的只读蓝图绑定应保持有效');
    assert(resolveCliRefTarget(root, id, ref, context), '指定的蓝图节点应保持可读');
    const after = [canonical, requestPath, ...readonly.sourceRefs.map(file => path.join(root, file))].map(file => fs.readFileSync(file, 'utf8'));
    assert(JSON.stringify(after) === JSON.stringify(before), 'readonly重验改写了来源或canonical');
    fs.unlinkSync(reviewPath);
    const inspected = cli(['--request-file', output.request_file]);
    assert(inspected.status === 0 && JSON.parse(inspected.stdout).review_document.status === 'missing'
      && !fs.existsSync(reviewPath), '只读检查应报告八章缺失且保留现场');
    assert(cli(['--request-file', output.request_file, '--write-review']).status === 0
      && fs.readFileSync(reviewPath, 'utf8') === review, '显式重建应产生相同八章字节');
    const repaired = loaded.blueprint; repaired.revision = Number(repaired.revision) + 1; refreshBlueprintFingerprints(repaired); fs.writeFileSync(canonical, YAML.stringify(repaired));
    let stale: unknown;
    try { resolveCliRefTarget(root, id, ref, context); } catch (error) { stale = error; }
    assert(stale instanceof ComponentBlueprintResolutionError && stale.message.includes('revision'), String(stale));
    const staleRequest = cli(['--request-file', output.request_file]);
    assert(staleRequest.status === 1 && /revision/.test(staleRequest.stdout), staleRequest.stdout + staleRequest.stderr);
    const bound = bindDesignRequestBlueprint(requestOptions);
    assert(bound?.ref.revision === ref.revision + 1, '同一有效蓝图修订后立即重绑');
    assert(JSON.parse(fs.readFileSync(requestPath, 'utf8')).blueprint.ref.revision === ref.revision + 1, '原请求绑定已更新');
  })));
  for (const mode of ['other-request', 'admitted', 'cu', 'completed']) {
    results.push(test(`R2 public source preparation preserves ${mode} byte-for-byte`, () => withPublicSmallBlueprint(f => {
      const baseArgs = ['--session-ref', f.nativeFile + '#user-small', '--target', f.source, '--requirement-source', 'requirements/compact.md', '--prepare-source'];
      let target = f.canonical, requestPath: string | undefined, args = [...baseArgs, '--report-dir', 'doc/reports/foreign-source'];
      if (mode === 'other-request' || mode === 'completed') {
        const first = f.cli([...baseArgs, '--report-dir', 'doc/reports/owned-source']);
        assert(first.status === 0, first.stderr + first.stdout);
        requestPath = path.join(f.root, JSON.parse(first.stdout).request_file);
        if (mode === 'other-request') {
          f.startRequest('user-other'); args[1] = f.nativeFile + '#user-other';
        } else {
          const history = path.join(path.dirname(path.dirname(target)), 'goal-runs', 'completed', 'events.jsonl');
          fs.mkdirSync(path.dirname(history), { recursive: true }); fs.writeFileSync(history, JSON.stringify({ type: 'run_end', status: 'COMPLETED' }) + '\n');
          args = ['--request-file', path.relative(f.root, requestPath), '--prepare-source'];
        }
      } else {
        target = componentBlueprintPath(f.root, 'ledger-app-blueprint');
        const units = enumerateCanonicalChangeUnitIds(f.root, 'ledger-app-blueprint');
        assert(units.length > 0, '保护反例缺少原fixture真实CU');
        if (mode === 'admitted') {
          const fixtureRoot = fs.realpathSync(f.root), workspace = path.dirname(path.dirname(target));
          const directories = units.map(unit => fs.realpathSync(path.resolve(workspace, unit)));
          assert(directories.every(directory => {
            const relative = path.relative(fixtureRoot, directory);
            return relative && !relative.startsWith('..') && !path.isAbsolute(relative) && directory !== workspace
              && !['blueprint', 'goal-runs'].includes(path.basename(directory));
          }), 'admitted临时夹具CU清理路径越界或指向保留根');
          for (const directory of directories) fs.rmSync(directory, { recursive: true, force: true });
        }
        assert(mode !== 'admitted' || !enumerateCanonicalChangeUnitIds(f.root, 'ledger-app-blueprint').length, 'admitted专例仍被CU前置条件遮挡');
      }
      const before = fs.readFileSync(target), requestBefore = requestPath && fs.readFileSync(requestPath);
      const rejected = f.cli(args, mode === 'admitted' || mode === 'cu' ? 'ledger-app-blueprint' : f.id);
      assert(rejected.status !== 0 && JSON.parse(rejected.stdout).status === 'FAIL', `${mode}: ${rejected.stderr}${rejected.stdout}`);
      const reason = mode === 'cu' ? 'canonical CU' : mode === 'admitted' ? 'admitted' : mode === 'completed' ? '历史完成' : '本请求';
      assert(rejected.stdout.includes(reason), `${mode}: 未经所有权/历史边界拒绝：${rejected.stdout}`);
      assert(fs.readFileSync(target).equals(before), `${mode}: 失败污染原canonical字节`);
      if (requestPath && requestBefore) assert(fs.readFileSync(requestPath).equals(requestBefore), `${mode}: 原request/binding被覆盖`);
      assert(!fs.existsSync(path.join(f.root, 'doc/reports/foreign-source/request.json')), `${mode}: 失败留下新request`);
    })));
  }
  results.push(test('R2 public ref exception rolls back canonical and original request bindings', () => withPublicSmallBlueprint(f => {
    const prepared = f.prepareBoundRequest('doc/reports/rollback');
    const draft = readYaml(f.canonical); delete draft.source_fingerprint; delete draft.decision_fingerprint;
    fs.writeFileSync(f.canonical, YAML.stringify(draft));
    const files = [f.canonical, path.join(f.root, prepared.requestFile), ...prepared.sourceRefs.map(file => path.join(f.root, file))];
    const before = files.map(file => fs.readFileSync(file));
    const rejected = f.cli(['--request-file', prepared.requestFile, '--prepare-source', '--ref', '{}']);
    assert(rejected.status !== 0 && JSON.parse(rejected.stdout).status === 'FAIL', rejected.stderr + rejected.stdout);
    assert(files.every((file, index) => fs.readFileSync(file).equals(before[index]!)), 'ref异常留下半写或丢原binding');
  })));
  results.push(test('R2 public first failed preparation removes its derived request and stable source without changing the draft', () => withPublicSmallBlueprint(f => {
    const draft = readYaml(f.canonical); delete draft.provenance; delete draft.source_fingerprint; delete draft.decision_fingerprint;
    asRecord(asRecord(draft.discovery)!.inputs)!.current_scope_items = [];
    delete asRecords(asRecord(asRecords(asRecords(draft.design_views)[0]!.nodes)[0]!.acceptance)!.criteria)[0]!.expected_result;
    fs.writeFileSync(f.canonical, YAML.stringify(draft)); const before = fs.readFileSync(f.canonical);
    const report = path.join(f.root, 'doc/reports/first-failure');
    const rejected = f.cli(['--session-ref', f.nativeFile + '#user-small', '--target', f.source, '--report-dir', 'doc/reports/first-failure', '--prepare-source']);
    assert(rejected.status !== 0 && JSON.parse(rejected.stdout).status === 'FAIL', rejected.stderr + rejected.stdout);
    assert(fs.readFileSync(f.canonical).equals(before), '首次失败修改了原设计');
    assert(!fs.existsSync(path.join(report, 'request.json')) && (!fs.existsSync(report) || !fs.readdirSync(report).some(name => name.startsWith('user-'))), '首次失败留下request/source半写');
  })));
  results.push(test('R2 short preparation preserves business content and updates its current request binding', () => withPublicSmallBlueprint(f => {
    const { requestFile } = f.prepareBoundRequest('doc/reports/full-shape');
    const draft = readYaml(f.canonical), full = validBlueprint();
    const request = path.join(f.root, requestFile), signed = JSON.parse(fs.readFileSync(request, 'utf8')).blueprint;
    for (const field of ['review_summary', 'decisions_and_gaps', 'relations', 'contracts', 'providers', 'app_lens', 'derived_results']) draft[field] ??= clone(full[field]);
    delete asRecord(draft.review_summary)!.admission;
    fs.writeFileSync(f.canonical, YAML.stringify(draft)); const business = JSON.stringify(draft.design_views);
    const prepared = f.cli(['--request-file', requestFile, '--prepare-source']);
    assert(prepared.status === 0 && JSON.parse(prepared.stdout).status === 'PASS', prepared.stderr + prepared.stdout);
    assert(JSON.parse(fs.readFileSync(request, 'utf8')).blueprint.ref.artifact_sha256 !== signed.ref.artifact_sha256, '原请求绑定当前蓝图');
    assert(JSON.stringify(readYaml(f.canonical).design_views) === business, '自有未完成full降档改掉业务内容');
  })));
  results.push(test('direct full design publishes its checked eight chapters and rejects a user-supplied questioning file', () => withPublicSmallBlueprint(f => {
    const id = 'fresh-direct-design';
    const canonical = componentBlueprintPath(f.root, id);
    const first = f.cli(['--prepare-design', '--session-ref', f.nativeFile + '#user-small',
      '--requirement-source', 'requirements/compact.md'], id);
    assert(first.status === 0, first.stderr + first.stdout);
    const { request_file: requestFile } = JSON.parse(first.stdout);
    const request = readYaml(path.join(f.root, requestFile));
    const target = path.relative(f.root, canonical).replace(/\\/g, '/');
    assert(request.design_target === target && !fs.existsSync(canonical), '准备请求须在写稿前固定真实目标');
    assert(asRecord(asRecord(request.intake_context)?.policy)?.blueprint === 'full', first.stdout);
    const blueprint = validBlueprint();
    blueprint.blueprint_id = id;
    delete asRecord(blueprint.review_summary)!.questioning;
    delete asRecord(blueprint.review_summary)!.admission;
    const sources = prepareBlueprintSourceItems(f.root, asStrings(request.requirement_sources), '2026-11-11T00:00:00Z');
    const discovery = asRecord(blueprint.discovery)!;
    asRecord(discovery.inputs)!.current_scope_items = sources;
    discovery.requirement_traceability = sources.map(source => ({ item_id: source.item_id, blueprint_refs: ['view:logical/node:ledger-domain'] }));
    refreshBlueprintFingerprints(blueprint);
    fs.mkdirSync(path.dirname(canonical), { recursive: true });
    fs.writeFileSync(canonical, YAML.stringify(blueprint));
    const output = path.posix.join(path.posix.dirname(requestFile), 'provider-output.json');
    const raw = JSON.stringify(ledgerQuestioningFixture()) + '\n';
    fs.writeFileSync(path.join(f.root, output), raw);
    const rejected = f.cli(['--request-file', requestFile, '--questioning-output', output], id);
    assert(rejected.status !== 0 && !publishedQuestioningRef(readYaml(canonical)), rejected.stdout + rejected.stderr);
    writeBackAdmission(blueprint, { projectRoot: f.root, canonicalPath: canonical });
    fs.writeFileSync(canonical, YAML.stringify(blueprint));
    const published = f.cli(['--request-file', requestFile, '--write-review'], id);
    assert(published.status === 0, published.stdout + published.stderr);
    assert(fs.existsSync(blueprintReviewPath(f.root, id)) && !fs.existsSync(path.join(path.dirname(path.dirname(canonical)), 'goal-runs')),
      '完整直接设计以同版八章交付');
    const issuedBytes = fs.readFileSync(canonical);
    f.startRequest('unrelated-user');
    const unrelated = f.cli(['--prepare-design', '--session-ref', f.nativeFile + '#unrelated-user',
      '--requirement-source', 'requirements/compact.md'], id);
    assert(unrelated.status === 0 && fs.readFileSync(canonical).equals(issuedBytes), unrelated.stderr + unrelated.stdout);
    const unrelatedRequest = JSON.parse(unrelated.stdout).request_file;
    const refused = f.cli(['--request-file', unrelatedRequest, '--questioning-output', output], id);
    assert(refused.status === 1 && fs.readFileSync(canonical).equals(issuedBytes), '无关请求不能作废或重新签发已发布正本');
  }, { automaticStorage: true, requestSuffix: '这一原请求按复杂处理。' })));

  results.push(test('B3 automatic compact startup keeps cold-start and return AC through an in-place full design', () => withPublicSmallBlueprint(({ root, canonical: file, id, nativeFile, source, cli, addFact }) => {
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const first = cli(['--session-ref', nativeFile + '#user-small', '--target', source, '--requirement-source', 'requirements/compact.md', '--prepare-source']);
    assert(first.status === 0, first.stderr + first.stdout);
    const compactReport = JSON.parse(first.stdout), requestFile = compactReport.request_file;
    const requestPath = path.join(root, requestFile), originalRequest = fs.readFileSync(requestPath);
    const originalSource = fs.readFileSync(path.join(root, compactReport.source_refs[0]));
    assert(JSON.parse(originalRequest.toString()).intake_context.policy.source === 'rule', '必须验证自动短设计');
    assert(compactReport.design_scope === 'small-request-design' && compactReport.review_document.status === 'refreshed', first.stdout);
    const compactReview = fs.readFileSync(compactReport.review_document.path, 'utf8');
    assert(compactReview.split('## 8 ')[1]?.includes('退出进程后冷启动并打开列表')
      && compactReview.includes('局限于列表模块内部'), '短稿应呈现实际验收步骤和局部取舍影响');
    assert(compactReport.next.length === 1 && compactReport.next[0].phase === 'testing'
      && compactReport.next[0].acceptance_ids.join() === 'AC-1'
      && compactReport.next[0].command.includes(requestFile), '同一原 request 应保留返回和冷启动的设备验证');
    assert(fs.readdirSync(path.dirname(path.dirname(file))).join() === 'blueprint' && fs.existsSync(blueprintReviewPath(root, id)), '短设计生成同版八章，保留请求身份');
    const compact = readYaml(file), local = asRecords(asRecord(compact.decisions_and_gaps)!.decisions)[0]!;
    const implementation = 'export const recentFilter = "已保存筛选";\n';
    fs.writeFileSync(path.join(root, source), implementation);
    const discoveredContract = 'requirements/confirmed-contract.md';
    fs.writeFileSync(path.join(root, discoveredContract), '既有恢复协议的两个落点影响下游刷新承诺，须由原设计核对。');
    addFact(`本请求纠正原判断：Q1=是，两种恢复语义会影响下游刷新承诺，依据 ${discoveredContract}。`);
    const prepared = prepareDesignRequest({ projectRoot: root, frameworkRoot, blueprintId: id, requestFile, readonly: true });
    assert(prepared.intake?.policy.recommended === 'medium' && prepared.intake.policy.blueprint === 'full', JSON.stringify(prepared.intake?.policy));
    assert(cli(['--request-file', requestFile]).status === 1, '短设计按新依据应重新走完整准入');
    const medium = { requestIntake: prepared.intake, requestSourceItems: prepared.currentScopeItems };

    const expanded = validBlueprint();
    expanded.blueprint_id = id;
    assert(expanded.component_id === compact.component_id, '升级改变部件身份');
    expanded.revision = Number(compact.revision) + 1;
    refreshBlueprintFingerprints(expanded); fs.writeFileSync(file, YAML.stringify(expanded));
    const wrongSource = cli(['--request-file', requestFile]);
    assert(wrongSource.status === 1 && /revision|fingerprint|sha256/i.test(wrongSource.stdout), wrongSource.stdout + wrongSource.stderr);
    assert(fs.readFileSync(requestPath).equals(originalRequest), '错源不能覆盖原短设计签名');

    const node = structuredClone(asRecords(asRecords(compact.design_views)[0]!.nodes)[0]!);
    node.module = 'ledger'; node.design_basis_refs = ['view:logical/node:ledger-domain'];
    const development = findView(expanded, 'development'); development.nodes = [...asRecords(development.nodes), node];
    const discovery = asRecord(expanded.discovery)!, inputs = asRecord(discovery.inputs)!, shortDiscovery = asRecord(compact.discovery)!;
    inputs.current_scope_items = [...asRecords(inputs.current_scope_items), ...asRecords(asRecord(shortDiscovery.inputs)!.current_scope_items)];
    discovery.requirement_traceability = [...asRecords(discovery.requirement_traceability), ...asRecords(shortDiscovery.requirement_traceability)];
    asRecord(expanded.decisions_and_gaps)!.decisions = [...asRecords(asRecord(expanded.decisions_and_gaps)!.decisions), local];
    const review = asRecord(expanded.review_summary)!; delete review.questioning; delete review.admission;
    refreshBlueprintFingerprints(expanded); writeBackAdmission(expanded, { projectRoot: root, canonicalPath: file }); fs.writeFileSync(file, YAML.stringify(expanded));
    const verified = cli(['--request-file', requestFile, '--write-review']);
    assert(verified.status === 0, verified.stderr + verified.stdout);
    const fullReport = JSON.parse(verified.stdout);
    assert(fullReport.design_scope === 'full-design' && fullReport.blueprint_binding === undefined && fullReport.request_file === requestFile, verified.stdout);
    const ready = checkCanonicalComponentBlueprint(root, id, medium);
    assert(!ready.issues.some(issue => issue.severity === 'BLOCKER'), JSON.stringify(ready.issues));
    const kept = asRecords(findView(ready.blueprint, 'development').nodes).find(item => item.node_id === 'change')!;
    assert(JSON.stringify(kept.acceptance) === JSON.stringify(node.acceptance) && JSON.stringify(kept.contracts) === JSON.stringify(node.contracts), '升级丢失验收/文件');
    assert(asRecords(asRecord(ready.blueprint.decisions_and_gaps)!.decisions).some(item => item.decision_id === local.decision_id), '升级丢失局部选择');
    assert(fs.readFileSync(path.join(root, source), 'utf8') === implementation && ready.canonicalPath === file, '升级推倒源码或换文件');
    assert(fs.readFileSync(requestPath).equals(originalRequest), '完整检查篡改了历史短设计签名');
    assert(fs.readFileSync(path.join(root, compactReport.source_refs[0])).equals(originalSource), '完整检查改写了原用户来源');
  }, { automaticStorage: true })));
  results.push(test('B1 public review continuation preserves trailing native newlines and rejects rewritten requirements', () => withPublicSmallBlueprint(({ root, source, nativeFile, cli, requestCli }) => {
    const design = cli(['--session-ref', nativeFile + '#user-small', '--target', source, '--requirement-source', 'requirements/compact.md', '--prepare-source']);
    assert(design.status === 0, design.stderr + design.stdout);
    const originalFile = JSON.parse(design.stdout).request_file as string;
    const originalPath = path.join(root, originalFile), originalBytes = fs.readFileSync(originalPath);
    const original = JSON.parse(originalBytes.toString('utf8'));
    const nativeText = original.intake_context.user.text as string;
    assert(nativeText.endsWith('\n\n') && original.requested_result === nativeText, '原原生文本及尾随换行须保留');

    const prepared = requestCli(['--phase', 'review', '--request-file', originalFile, '--prepare-request']);
    assert(prepared.status === 0, prepared.stderr + prepared.stdout);
    const review = JSON.parse(prepared.stdout), derived = JSON.parse(fs.readFileSync(review.requestFile, 'utf8'));
    assert(review.requested_result === nativeText.trim()
      && review.request_review.acceptance.criteria.some((item: { id: string }) => item.id === 'AC-1'), prepared.stdout);
    assert(derived.requested_result === nativeText && derived.intake_context.user.text === nativeText,
      '派生请求需保留真实原话及尾随换行');
    assert(derived.origin_request === originalFile && !derived.allowed_test_writes.length,
      '派生请求须沿原范围及只读权限');

    const command = ['--phase', 'review', '--request-file', path.relative(root, review.requestFile),
      '--report-dir', path.relative(root, review.reportDir), '--prepare-request'];
    const reopened = requestCli(command);
    assert(reopened.status === 0 && JSON.parse(reopened.stdout).request_sha256 === review.request_sha256, reopened.stderr + reopened.stdout);
    derived.requested_result = nativeText.replace('已有列表', '新增列表');
    assert(derived.requested_result !== nativeText, '反例须实际替换请求内容');
    fs.writeFileSync(review.requestFile, JSON.stringify(derived));
    const rejected = requestCli(command);
    assert(rejected.status === 2 && /verification request must retain the original requested result/.test(rejected.stderr), rejected.stderr + rejected.stdout);
    assert(fs.readFileSync(originalPath).equals(originalBytes), '正式准备与反例均不得改写原请求');
  }, { automaticStorage: true, requestSuffix: '\n\n' })));
  results.push(test('plan 4688 acceptance on a scenario node with contracts on the development node reaches the UT request of a design without CUs', () => withPublicSmallBlueprint(({ root, canonical, prepareBoundRequest }) => {
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const { prepareExplicitRequest } = require('../../scripts/utils/capability-resolution-entry-input') as typeof import('../../scripts/utils/capability-resolution-entry-input');
    const { resolveRequestInputs } = require('../../scripts/utils/capability-resolution') as typeof import('../../scripts/utils/capability-resolution');
    const blueprint = readYaml(canonical);
    const owner = asRecords(asRecords(blueprint.design_views)[0]!.nodes)[0]!;
    (blueprint.design_views as BlueprintRecord[]).unshift({ view_id: 'scenarios', nodes: [{ node_id: 'journey', owner: owner.owner, provenance: clone(owner.provenance), verification_refs: clone(owner.verification_refs), acceptance: owner.acceptance }] });
    delete owner.acceptance;
    refreshBlueprintFingerprints(blueprint);
    fs.writeFileSync(canonical, YAML.stringify(blueprint));
    const design = prepareBoundRequest('doc/reports/scenario-acceptance');
    const carrier = prepareDesignVerificationRequest(root, frameworkRoot, { phase: 'ut', 'request-file': design.requestFile, 'prepare-request': true });
    const resolved = resolveRequestInputs(root, frameworkRoot, prepareExplicitRequest({ projectRoot: root, frameworkRoot, phase: 'ut', ...carrier }));
    const acceptance = resolved.values.acceptance;
    assert(acceptance?.state === 'resolved', JSON.stringify(acceptance));
    assert(asRecords((acceptance.value as BlueprintRecord).criteria).map(item => item.id).join() === 'AC-1', JSON.stringify(acceptance.value));
  }, { automaticStorage: true })));
  results.push(test('B1 public review matches the original user quote across whitespace', () => withPublicSmallBlueprint(({ root, prepareBoundRequest, requestCli }) => {
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const { prepareExplicitRequest } = require('../../scripts/utils/capability-resolution-entry-input') as typeof import('../../scripts/utils/capability-resolution-entry-input');
    const { resolveRequestInputs } = require('../../scripts/utils/capability-resolution') as typeof import('../../scripts/utils/capability-resolution');
    const { checkRequestAcceptanceReview } = require('../../scripts/check-review') as typeof import('../../scripts/check-review');
    const design = prepareBoundRequest('doc/reports/quote-review');
    const phase = 'review';
    const carrier = prepareDesignVerificationRequest(root, frameworkRoot, { phase, 'request-file': design.requestFile, 'prepare-request': true });
    const review = prepareExplicitRequest({ projectRoot: root, frameworkRoot, phase, ...carrier });
    const writeQuote = (quote: string) => fs.writeFileSync(review.inputs.review_report, [
      '# Review', '## 审查范围', 'src/filter.ts', '## 审查方法', '逐项对照用户原话', '## 问题清单', '无问题',
      '## 问题统计', '| 严重程度 | 数量 |', '|---|---|', '| BLOCKER | 0 |', '| MAJOR | 0 |', '| MINOR | 0 |', '| INFO | 0 |',
      '## 修复建议', '无', '## 原请求验收对照', '| 验收项 | 原用户依据 | 当前承诺 | 结论 | 差异 |', '|---|---|---|---|---|',
      `| AC-1 | ${quote} | 返回和冷启动后恢复最近筛选 | 保持 | 无 |`, '## 结论', '**审查结论**: 通过', '',
    ].join('\n'));
    writeQuote('「已有列表 应用已定筛选规则」');
    const run = requestCli(['--phase', phase, '--request-file', carrier.requestFile, '--report-dir', carrier.reportDir]);
    assert(run.status === 0, run.stderr + run.stdout);
    const report = JSON.parse(fs.readFileSync(path.join(review.reportDir, 'script-report.json'), 'utf8'));
    const trace = report.checks.find((check: BlueprintRecord) => check.description === '专项审查逐项对照原用户请求');
    assert(trace?.status === 'PASS', JSON.stringify(trace) ?? run.stderr + run.stdout);

    for (const quote of ['「已有列表 使用新筛选规则」', '「 」']) {
      writeQuote(quote);
      const resolvedInputs = resolveRequestInputs(root, frameworkRoot, review);
      const [result] = checkRequestAcceptanceReview({ projectRoot: root, frameworkRoot, request: review, resolvedInputs },
        fs.readFileSync(review.inputs.review_report, 'utf8'));
      assert(result?.status === 'FAIL' && result.id === 'review_scope_to_design'
        && result.details?.includes('AC-1 引用与原用户请求或已绑定需求不符'), JSON.stringify(result));
    }
  }, { automaticStorage: true })));
  results.push(test('B1 shipped short example is consumable by the same checker with its exact source context', () => withTempProject((root) => {
    const sample = readYaml(path.resolve(__dirname, '../../schemas/examples/compact-blueprint.yaml'));
    const source = 'framework/harness/schemas/examples/compact-blueprint.source.txt';
    fs.mkdirSync(path.dirname(path.join(root, source)), { recursive: true });
    fs.copyFileSync(path.resolve(__dirname, '../../schemas/examples/compact-blueprint.source.txt'), path.join(root, source));
    const { context } = smallBlueprint(root);
    context.requestSourceItems = prepareBlueprintSourceItems(root, [source], '2026-11-11T00:00:00Z');
    assert(!validateComponentBlueprint(sample, context).some(item => item.severity === 'BLOCKER'), '随包样例不能真实消费');
    assert(validateComponentBlueprint(sample, { projectRoot: root }).some(item => item.severity === 'BLOCKER'), '样例自行授short权限');
  })));
  results.push(test('B1 short blueprint uses the same schema only with sourced A small context; full default remains strict', () => withTempProject((root) => {
    const { blueprint, context } = smallBlueprint(root);
    const issues = validateComponentBlueprint(blueprint, context);
    assert(!issues.some(item => item.severity === 'BLOCKER'), JSON.stringify(issues));
    assert(validateComponentBlueprint(blueprint, { projectRoot: root }).some(item => item.severity === 'BLOCKER'), '仅删除完整字段就被自动判小型');
    assert(!blueprint.review_summary && !blueprint.providers && !blueprint.app_lens, '小型补了完整空章节');
    const previousLens = { ...blueprint, app_lens: { module_boundaries: '已有说明', runtime_flow_trigger_assessment: {} } };
    assert(!validateComponentBlueprint(previousLens, context).some(item => item.severity === 'BLOCKER'), '短蓝图的可选历史 lens 不应被完整 App 契约阻断');
    const unknown = { ...context, requestIntake: { ...context.requestIntake!, policy: { ...context.requestIntake!.policy, selected: 'unknown' as const, blueprint: 'full' as const } } };
    assert(validateComponentBlueprint(blueprint, unknown).some(item => item.severity === 'BLOCKER'), 'unknown自动填为小型');
  })));
  results.push(test('B1 short acceptance, source and real local choices stay required without granting admission', () => withTempProject((root) => {
    const original = smallBlueprint(root);
    const broken = clone(original.blueprint);
    delete asRecords(asRecord(asRecords(asRecords(broken.design_views)[0]!.nodes)[0]!.acceptance)!.criteria)[0]!.expected_result;
    assert(validateComponentBlueprint(broken, original.context).some(item => item.message.includes('预期')), '坏验收被吞');
    const wrongSource = { ...original.context, requestSourceItems: [] };
    assert(validateComponentBlueprint(original.blueprint, wrongSource).some(item => item.severity === 'BLOCKER'), '来源未绑定仍通过');
    const admitted = { ...original.blueprint, review_summary: { admission: { status: 'pass' } } };
    assert(validateComponentBlueprint(admitted, original.context).some(item => item.path === '$.review_summary.admission'), 'short自报完整admission');
    const choice = clone(original.blueprint);
    choice.decisions_and_gaps = { decisions: [{ decision_id: 'local', kind: 'design_choice', owner: 'title-owner', status: 'decided_with_authority', verification_refs: ['AC-1'], resolution: '使用已有标题函数' }], gaps: [] };
    assert(validateComponentBlueprint(choice, original.context).some(item => item.message.includes('局部选择')), '声明了选择却可删取舍');
    const decision = asRecords(asRecord(choice.decisions_and_gaps)!.decisions)[0]!;
    decision.impact = '仅标题模块默认值'; decision.alternatives = [{ option: '调用点各自默认', rejected_reason: '会重复分支' }];
    assert(!validateComponentBlueprint(choice, original.context).some(item => item.severity === 'BLOCKER'), '合法局部选择被要求完整质询');
  })));
  results.push(test('B1 request resolver keeps the same verified context while CU default and medium upgrade require full admission', () => withTempProject((root, file) => {
    const { blueprint, context } = smallBlueprint(root); fs.writeFileSync(file, YAML.stringify(blueprint));
    const loaded = loadCanonicalBlueprint(root, 'ledger-app-blueprint');
    const ref: ComponentBlueprintRef = { artifact: 'component-blueprint@1', component_id: String(blueprint.component_id), blueprint_id: String(blueprint.blueprint_id), revision: 1,
      source_fingerprint: String(blueprint.source_fingerprint), artifact_sha256: loaded.artifactSha256, target: { kind: 'node', view_id: 'development', id: 'change' } };
    assert(resolveComponentBlueprintRef(root, ref, undefined, context).target !== undefined, 'request下游又丢上下文重验full');
    let refused = false; try { resolveComponentBlueprintRef(root, ref); } catch { refused = true; }
    assert(refused, '完整CU入口默认接受short');
    const medium = { ...context, requestIntake: { ...context.requestIntake!, policy: { ...context.requestIntake!.policy, selected: 'medium' as const, blueprint: 'full' as const } } };
    assert(validateComponentBlueprint(blueprint, medium).some(item => item.severity === 'BLOCKER'), '升中型没有补完整准入就通过');
    const rendered = materializeBlueprintReview(root, 'ledger-app-blueprint', context);
    assert(rendered.status === 'refreshed', rendered.reason ?? '没有生成八章稿');
    const review = fs.readFileSync(rendered.path, 'utf8');
    const header = asRecord(YAML.parse(review.split('---')[1]))!;
    assert(asRecord(header.derived_from)?.artifact_sha256 === loaded.artifactSha256, '投影摘要需匹配');
    assert(asRecord(header.derived_from)?.revision === loaded.blueprint.revision, '投影 revision 需匹配');
    assert(Array.from(review.matchAll(/^## ([1-8]) /gm), match => match[1]).join('') === '12345678', '须有同样八章');
    assert(review.includes('AC-1') && review.includes('title.ts'), '验收及文件须可读');
    assert(inspectBlueprintReview(root, 'ledger-app-blueprint').status === 'current', '只读检查应找到同版投影');
    fs.appendFileSync(file, '\n');
    assert(inspectBlueprintReview(root, 'ledger-app-blueprint').status === 'stale', '蓝图摘要变化使投影过期');
    assert(fs.readFileSync(rendered.path, 'utf8') === review, '只读检查保留原稿字节');
  })));
  results.push(test('B1 explicit source preparation preserves short business content and only supplies machine header/source', () => withTempProject(root => {
    const { blueprint, context } = smallBlueprint(root), business = JSON.stringify(blueprint.design_views);
    const blueprintId = 'source-preparation-owned'; blueprint.blueprint_id = blueprintId;
    const file = componentBlueprintPath(root, blueprintId); fs.mkdirSync(path.dirname(file), { recursive: true });
    const requestFile = path.join(root, 'doc/reports/source-preparation/request.json');
    const ref: ComponentBlueprintRef = { artifact: 'component-blueprint@1', component_id: String(blueprint.component_id), blueprint_id: String(blueprint.blueprint_id),
      revision: Number(blueprint.revision), source_fingerprint: String(blueprint.source_fingerprint), artifact_sha256: sha256Bytes(Buffer.from(YAML.stringify(blueprint))),
      target: { kind: 'blueprint', id: String(blueprint.blueprint_id) } };
    fs.mkdirSync(path.dirname(requestFile), { recursive: true });
    fs.writeFileSync(requestFile, JSON.stringify({ schema_version: '1.0', phase: 'component-design', requested_result: context.requestIntake!.user.text,
      targets: { files: ['src/title.ts'], tests: [] }, baseline: { base: context.requestIntake!.baseline.base, head: 'WORKTREE' }, inputs: {}, allowed_test_writes: [],
      intake_context: context.requestIntake, requirement_sources: ['requirements/compact.md'], blueprint: { ref, acceptance_ids: ['AC-1'] } }));
    for (const field of ['artifact', 'component_id', 'revision', 'source_fingerprint', 'decision_fingerprint', 'provenance']) delete blueprint[field];
    delete asRecord(blueprint.discovery)!.source_fingerprint;
    asRecord(asRecord(blueprint.discovery)!.inputs)!.current_scope_items = [];
    fs.writeFileSync(file, YAML.stringify(blueprint));
    assert(prepareCanonicalBlueprintSource(root, blueprintId, context, { requestFile }).length === 1, '未准备机器来源');
    const prepared = loadCanonicalBlueprint(root, blueprintId).blueprint;
    assert(JSON.stringify(prepared.design_views) === business && !prepared.review_summary && asRecords(prepared.design_views).length === 1, 'source准备改了业务/生成完整骨架');
    assert(!validateComponentBlueprint(prepared, context).some(item => item.severity === 'BLOCKER'), '准备后短内容仍不可消费');
    assert(prepareCanonicalBlueprintSource(root, blueprintId, context, { requestFile }).length === 0, '同输入source准备重复写');
  })));

  results.push(...runContentWarnCases());

  results.push(test('P2 requirement source directory binds actual bytes and preserves independent missing source gaps', () => {
    withTempProject((projectRoot) => {
      const sourceRefs = ['requirements/ledger.md', 'requirements/missing.md'];
      const items = prepareBlueprintSourceItems(projectRoot, sourceRefs, '2026-10-29T00:00:00Z');
      assert(items.length === 2 && String(items[0]!.source_sha256).startsWith('sha256:') && !items[1]!.source_sha256, '缺来源被吞掉或hash被伪造');
      assert(validateCurrentScopeItemShape(items[0]!, '$', 'blueprint_current_scope', projectRoot).length === 0, '合法来源未走原解析契约');
      assert(validateCurrentScopeItemShape(items[1]!, '$', 'blueprint_current_scope', projectRoot).some(issue => issue.id === 'blueprint_current_scope_source_unresolvable'), '缺来源未交回原validator');
      assert(prepareBlueprintSourceItems(projectRoot, [sourceRefs[0]!], '2030-01-01T00:00:00Z')[0]!.item_id === items[0]!.item_id, '机器观测时间改变了技术ID');
      const draft = prepareBlueprintDesignDraft(undefined, { blueprintId: 'sources', currentScopeItems: items });
      assert(asRecords(asRecord(asRecord(draft.discovery)?.inputs)?.current_scope_items).length === 2, '实际来源目录未投影');
      assert(asRecords(asRecord(draft.discovery)?.requirement_traceability).length === 0, '机器代答了业务traceability');
      const current = asRecords(asRecord(asRecord(draft.discovery)?.inputs)?.current_scope_items)[0]!;
      current.item_id = 'existing-business-requirement'; current.source_sha256 = 'sha256:original-claim';
      const prepared = prepareBlueprintDesignDraft(draft, { blueprintId: 'sources', currentScopeItems: items });
      const preserved = asRecords(asRecord(asRecord(prepared.discovery)?.inputs)?.current_scope_items)[0]!;
      assert(preserved.item_id === current.item_id && preserved.source_sha256 === current.source_sha256, '已声明来源冲突被机器后写覆盖');
    });
  }));

  results.push(test('P2 machine preparation assigns stable technical structure without deciding applicability or acceptance', () => {
    const context = { blueprintId: 'new-design', sourceRef: 'requirements/design.md', observedAt: '2026-10-29T00:00:00Z' };
    const draft = prepareBlueprintDesignDraft(undefined, context);
    assert(draft.component_id === context.blueprintId && draft.blueprint_id === context.blueprintId && draft.revision === 1, '技术ID未在作者动笔前分配');
    assert(asRecords(draft.design_views).length === 5, '缺4+1视图容器');
    assert(asRecords(draft.design_views).every(view => view.applicability === undefined && view.evolution_impact === undefined), '机器替作者裁决了未知适用性');
    refreshBlueprintFingerprints(draft);
    const admission = writeBackAdmission(draft, { projectRoot: VALID_PROJECT, canonicalPath: VALID_PATH });
    assert(admission.status === 'blocker', '空容器被填为PASS');
    assert(currentBlueprintSliceId(draft) === 'new-design:current', '未复用原切片技术ID');
    assert(JSON.stringify(prepareBlueprintDesignDraft(draft, context)) === JSON.stringify(draft), '重复准备不幂等');
  }));

  results.push(test('P2 preparation preserves adopted sources and existing authority conflicts', () => {
    const source = validBlueprint();
    const discovery = asRecord(source.discovery)!;
    discovery.conflicts = [{ conflict_id: 'owner', owner: 'ledger-team', resolution: 'open_decision',
      sources: [{ source_ref: 'src/repository.ts#Owner' }, { source_ref: 'doc/architecture.yaml#owner' }] }];
    const before = JSON.stringify(source);
    const draft = prepareBlueprintDesignDraft(source, { blueprintId: 'not-an-override', sourceRef: 'not-an-override' });
    assert(JSON.stringify(source) === before, '准备改写了输入原件');
    assert(draft.component_id === source.component_id && draft.blueprint_id === source.blueprint_id, '已有技术ID被改写');
    assert(draft.provenance === undefined && asRecord(draft.discovery)?.facts === undefined, '准备重建了已退出的根出处/事实表');
    assert(JSON.stringify(asRecord(draft.discovery)?.conflicts) === JSON.stringify(discovery.conflicts), '已知来源冲突没有保留双方原件');
    const moved = clone(draft);
    moved.revision = 99; moved.source_fingerprint = 'machine-only'; moved.derived_results = [];
    const movedSource = asRecord(asRecords(asRecord(asRecord(moved.discovery)?.inputs)?.current_scope_items)[0]?.provenance)!;
    movedSource.observed_at = '2030-01-01T00:00:00Z';
    assert(JSON.stringify(blueprintAuthorContent(draft, true)) === JSON.stringify(blueprintAuthorContent(moved, true)), '机器元数据被算成业务进展');
    movedSource.source_ref = 'requirements/other-business.md';
    assert(JSON.stringify(blueprintAuthorContent(draft)) !== JSON.stringify(blueprintAuthorContent(moved)), '业务provenance变化被吞掉');
    assert(renderBlueprintFieldResponsibilities().includes('实际依据'), '字段职责指引丢失业务来源责任');
  }));

  results.push(test('P2 historical questioning frontier counters no longer deny a real complete result', () => {
    const blueprint = validBlueprint();
    const report = { ...ledgerQuestioningFixture(), frontier_budget: 1, repeated_frontier_count: 100 };
    assert(!validateBlueprintQuestioning(blueprint, report).some(item => item.id === 'blueprint_questioning_frontier_budget_exceeded'), '历史自报计数仍是执行资格');
    report.items[0].disposition = 'blocker';
    report.items[0].answer = 'invalid_otp has contradictory expected behavior';
    assert(independentQuestioningBlockers(report).length > 0, '取消配额时吞掉了真实Q否定');
  }));

  // M5A §7.4：同一 component_id 的两个 blueprint_id 工作区共存，互不覆盖、无可见副作用（proof 1）
  results.push(test('two workspaces of the same component coexist without overwriting (proof 1)', () => {
    withTempProject((projectRoot, filePath) => {
      const blueprint = readYaml(filePath);
      // 第二工作区 = 同 component_id、新 blueprint_id、同布局副本
      const secondBpId = 'ledger-app-blueprint-v2';
      const secondDir = path.join(projectRoot, 'doc', 'features', secondBpId, 'blueprint');
      fs.mkdirSync(secondDir, { recursive: true });
      const beforeFirst = fs.readFileSync(filePath);
      const second = clone(blueprint);
      second.blueprint_id = secondBpId;
      second.revision = 3;
      const secondPath = path.join(secondDir, 'component-blueprint.yaml');
      fs.writeFileSync(secondPath, YAML.stringify(second), 'utf8');
      // 双工作区各自解析、字节互不覆盖
      const first = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const loadedSecond = loadCanonicalBlueprint(projectRoot, secondBpId);
      assert(String(first.blueprint.blueprint_id) === 'ledger-app-blueprint', '第一工作区被第二工作区覆盖');
      assert(String(loadedSecond.blueprint.blueprint_id) === secondBpId, '第二工作区解析失败');
      assert(String(loadedSecond.blueprint.component_id) === String(blueprint.component_id), '同一 component_id 未保留');
      assert(fs.readFileSync(filePath).equals(beforeFirst), '解析第二工作区不得改写第一工作区字节');
      assert(componentBlueprintPath(projectRoot, secondBpId).replace(/\\/g, '/')
        .endsWith(`/doc/features/${secondBpId}/blueprint/component-blueprint.yaml`), '第二工作区路径错误');
    });
  }));

  // M5A review：CLI 组合入口反例——`--blueprint` 与 `--ref` 跨工作区混用必须失败
  results.push(test('CLI --blueprint and --ref must bind the same blueprint_id (cross-workspace mix FAIL)', () => {
    withTempProject((projectRoot, filePath) => {
      // 第二工作区（同 component_id、新 blueprint_id）
      const secondBpId = 'ledger-app-blueprint-v2';
      const secondDir = path.join(projectRoot, 'doc', 'features', secondBpId, 'blueprint');
      fs.mkdirSync(secondDir, { recursive: true });
      const second = clone(readYaml(filePath));
      second.blueprint_id = secondBpId;
      second.revision = 3;
      fs.writeFileSync(path.join(secondDir, 'component-blueprint.yaml'), YAML.stringify(second), 'utf8');
      // 合法 A 工作区 ref（artifact_sha256 按 A 字节）
      const loadedA = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const refA = {
        artifact: 'component-blueprint@1', component_id: 'ledger', blueprint_id: 'ledger-app-blueprint',
        revision: Number(loadedA.blueprint.revision), source_fingerprint: String(loadedA.blueprint.source_fingerprint),
        artifact_sha256: loadedA.artifactSha256, target: { kind: 'blueprint', id: 'ledger-app-blueprint' },
      };
      // 同工作区绑定：resolveCliRefTarget 正常返回 target
      assert(resolveCliRefTarget(projectRoot, 'ledger-app-blueprint', refA) !== undefined, '同工作区 ref 绑定被误拒');
      // 跨工作区混用：--blueprint A + ref 指向 B → 必须失败并携带两值
      const refB = { ...refA, blueprint_id: secondBpId, target: { kind: 'blueprint', id: secondBpId } };
      let code = '';
      let message = '';
      try {
        resolveCliRefTarget(projectRoot, 'ledger-app-blueprint', refB);
      } catch (error) {
        code = (error as ComponentBlueprintResolutionError).code;
        message = (error as Error).message;
      }
      assert(code === 'component_blueprint_ref_mismatch', `跨工作区 ref 未 fail：code=${code}`);
      assert(message.includes('ledger-app-blueprint') && message.includes(secondBpId), `诊断应报告 A/B 两值：${message}`);
    });
  }));

  results.push(test('canonical fixture passes all P1 completeness checks', () => {
    const issues = validateFixture(validBlueprint());
    assert(issues.length === 0, issues.map(item => `[${item.id}] ${item.path}: ${item.message}`).join('\n'));
  }));

  results.push(test('isolated questioning JSON is preserved without overwriting product design', () => {
    withTempProject((projectRoot, filePath) => {
      const before = fs.readFileSync(filePath);
      const blueprint = readYaml(filePath);
      const report = ledgerQuestioningFixture();
      report.items[0].disposition = 'blocker';
      report.items[0].answer = '真实独立否定必须保留';
      const output = JSON.stringify({ ...report, provider_id: 'self-reported-provider', isolated_context: false });
      const outputPath = path.join(path.dirname(filePath), 'questioning-output.json');
      archiveIndependentQuestioningOutput(filePath, outputPath, output);
      const original = questioningOriginalRef(projectRoot, outputPath);
      const actual = mergeIndependentQuestioningResult(blueprint, parseIndependentQuestioningOutput(output), 'actual-isolated-invoke',
        undefined, undefined, original);
      assert(fs.readFileSync(outputPath, 'utf8') === output, 'the real result original must remain byte-for-byte');
      assert(actual.provider_id === 'actual-isolated-invoke' && actual.isolated_context === true && actual.writes_ssot === false,
        'invocation identity fields are machine-owned');
      const denied = independentQuestioningBlockers(actual);
      assert(denied.length === 1 && denied[0].answer === '真实独立否定必须保留', 'a completed Q call cannot erase its blocker');
      assert(!validateBlueprintQuestioning(blueprint, actual).some(issue => issue.id === 'blueprint_questioning_not_independent'),
        'verified envelope retains the questioning contract');
      assert(fs.readFileSync(filePath).equals(before), 'the Q reader may not alter product design or admission');
    });
  }));

  results.push(test('questioning prose or malformed JSON cannot create a result and its raw original remains available', () => {
    withTempProject((_projectRoot, filePath) => {
      const before = fs.readFileSync(filePath);
      for (const [index, output] of ['PASS: all done', '{}', '{"items":"PASS"}'].entries()) {
        const outputPath = path.join(path.dirname(filePath), `invalid-questioning-${index}.json`);
        archiveIndependentQuestioningOutput(filePath, outputPath, output);
        let rejected = false;
        try { parseIndependentQuestioningOutput(output); } catch { rejected = true; }
        assert(rejected && fs.readFileSync(filePath).equals(before), 'unstructured summaries cannot change the blueprint');
        assert(fs.readFileSync(outputPath, 'utf8') === output, 'unusable real output is still available for recovery');
      }
    });
  }));

  results.push(test('3f8a6c21 published CU-bound questioning retains canonical bytes and returns the current denial', () => {
    withTempProject((projectRoot, filePath) => {
      const loaded = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      const before = fs.readFileSync(filePath);
      const answer = ledgerQuestioningFixture();
      answer.items[0].disposition = 'blocker'; answer.items[0].answer = '本次真实质询仍否定';
      const output = JSON.stringify(answer);
      const ref = { artifact: 'component-blueprint@1', component_id: loaded.blueprint.component_id,
        blueprint_id: loaded.blueprint.blueprint_id, revision: loaded.blueprint.revision,
        source_fingerprint: loaded.blueprint.source_fingerprint, artifact_sha256: loaded.artifactSha256,
        target: { kind: 'blueprint', id: loaded.blueprint.blueprint_id } };
      for (const invocation of ['first-return', 'recovery-read']) {
        const file = path.join(path.dirname(filePath), `${invocation}.json`);
        archiveIndependentQuestioningOutput(filePath, file, output);
        const original = questioningOriginalRef(projectRoot, file);
        const result = mergeIndependentQuestioningResult(loaded.blueprint, parseIndependentQuestioningOutput(output), 'independent-q',
          undefined, undefined, original);
        assert(publishInitialDesignQuestioning(projectRoot, 'ledger-app-blueprint', result, original) === false, 'a bound revision cannot be rewritten');
        assert(fs.readFileSync(filePath).equals(before), 'published bytes must not drift under unchanged revision');
        assert(independentQuestioningBlockers(result).length === 1, 'the denial remains current evidence');
        assert(resolveComponentBlueprintRef(projectRoot, ref).blueprint.revision === loaded.blueprint.revision, 'the same CU reference still resolves');
      }
    });
  }));

  results.push(test('restart write-review renders an unquestioned unadmitted draft without clearing failures and rejects unparseable YAML', () => {
    withTempProject((projectRoot, filePath) => {
      const blueprint = readYaml(filePath);
      const review = asRecord(blueprint.review_summary)!;
      delete review.questioning;
      delete review.admission;
      fs.writeFileSync(filePath, YAML.stringify(blueprint), 'utf8');
      const original = fs.readFileSync(filePath);
      const expectedIssues = checkCanonicalComponentBlueprint(projectRoot, 'ledger-app-blueprint').issues;
      const target = path.join(path.dirname(filePath), 'component-blueprint.review.md');
      fs.rmSync(target, { force: true });
      const harnessRoot = path.resolve(__dirname, '..', '..');
      const invoke = () => spawnSync(process.execPath, [...testCliArgs(path.join(harnessRoot, 'scripts/check-component-blueprint.ts'), [require.resolve('ts-node/dist/bin'), '--transpile-only']), '--project-root', projectRoot,
        '--blueprint', 'ledger-app-blueprint', '--write-review', '--json'], { cwd: harnessRoot, encoding: 'utf8' });
      for (const status of ['refreshed', 'current']) {
        const cli = invoke();
        const report = JSON.parse(cli.stdout);
        assert(cli.status === 1 && report.status === 'FAIL', cli.stdout + cli.stderr);
        assert(report.review_document.status === status && report.review_document.path === target, cli.stdout);
        assert(JSON.stringify(report.issues) === JSON.stringify(expectedIssues), '生成文档改变了原检查问题');
        for (const id of ['blueprint_admission_missing']) {
          assert(report.issues.some((item: BlueprintRecord) => item.id === id && item.severity === 'BLOCKER'), `草稿失败诊断被清除：${id}`);
        }
        assert(fs.existsSync(target) && !fs.readFileSync(target, 'utf8').includes('准入 通过'), '未准入草稿没有生成文档或冒称准入通过');
        assert(fs.readFileSync(filePath).equals(original), '生成文档改写了草稿或补造质询/准入');
      }
      fs.rmSync(target);
      fs.writeFileSync(filePath, '[broken YAML', 'utf8');
      const invalid = invoke();
      const report = JSON.parse(invalid.stdout);
      assert(invalid.status === 1 && report.status === 'FAIL' && report.issues.some((item: BlueprintRecord) => item.id === 'component_blueprint_yaml_invalid'), invalid.stdout + invalid.stderr);
      assert(report.review_document === undefined && !fs.existsSync(target), '不可解析输入产出了假当前文档');
    });
  }));

  results.push(test('table_schema placement: actual object keys report exact paths; valid root shapes and textual mentions stay quiet', () => {
    const bp = validBlueprint();
    const misplaced = () => validateFixture(bp).filter(item => item.id === 'blueprint_table_schema_misplaced');
    assert(misplaced().length === 0, '未声明 table_schema 不得告缺失');
    const contract = asRecords(bp.contracts)[0]!;
    for (const schema of [
      { table: 'entries', columns: [{ name: 'id', type: 'TEXT' }] },
      { database: 'ledger', version: 1, security_level: 'S2', encrypt: true, tables: [{ name: 'entries', primary_key: ['id'], columns: [{ name: 'id', type: 'TEXT' }] }] },
    ]) {
      contract.table_schema = schema;
      assert(misplaced().length === 0, '合法根级单表/库级结构误报错位');
    }
    asRecord(bp.review_summary)!.background = 'table_schema 说明；引用 contracts[0].table_schema；代码 `table_schema: {table: entries}`';
    const development = findView(bp, 'development');
    const node = asRecords(development.nodes)[0]!;
    node.description = '```yaml\ntable_schema:\n  table: entries\n```';
    assert(misplaced().length === 0, '说明/引用/代码字符串被当作声明');
    node.table_schema = { table: 'unrendered-node-table', columns: [] };
    bp.table_schema = { table: 'unrendered-root-table', columns: [] };
    const paths = misplaced().map(item => item.path).sort();
    const expected = [`$.design_views[${asRecords(bp.design_views).indexOf(development)}].nodes[0].table_schema`, '$.table_schema'].sort();
    assert(JSON.stringify(paths) === JSON.stringify(expected), `没有指出实际位置：${JSON.stringify(paths)}`);
    assert(misplaced().every(item => item.severity === 'WARN' && item.message.includes('根 contracts[].table_schema')), '错位提示缺已发布承载或被升级');
  }));

  results.push(test('table_schema placement: real checker CLI text/JSON warn without mutating or projecting misplaced data', () => {
    withTempProject((projectRoot, filePath) => {
      const bp = readYaml(filePath);
      const development = findView(bp, 'development');
      asRecords(development.nodes)[0]!.table_schema = { table: 'unrendered-node-table', columns: [{ name: 'id', type: 'TEXT' }] };
      fs.writeFileSync(filePath, YAML.stringify(bp), 'utf8');
      const original = fs.readFileSync(filePath);
      const expectedPath = `$.design_views[${asRecords(bp.design_views).indexOf(development)}].nodes[0].table_schema`;
      const expected = checkCanonicalComponentBlueprint(projectRoot, 'ledger-app-blueprint').issues;
      const harnessRoot = path.resolve(__dirname, '..', '..');
      const invoke = (args: string[]) => spawnSync(process.execPath, [...testCliArgs(path.join(harnessRoot, 'scripts/check-component-blueprint.ts'), [require.resolve('ts-node/dist/bin'), '--transpile-only']), '--project-root', projectRoot,
        '--blueprint', 'ledger-app-blueprint', ...args], { cwd: harnessRoot, encoding: 'utf8' });
      const jsonCli = invoke(['--write-review', '--json']);
      const report = JSON.parse(jsonCli.stdout);
      assert(jsonCli.status === 0 && report.status === 'PASS', jsonCli.stdout + jsonCli.stderr);
      assert(JSON.stringify(report.issues) === JSON.stringify(expected), 'CLI 丢失或重算诊断');
      assert(report.issues.some((item: BlueprintRecord) => item.id === 'blueprint_table_schema_misplaced' && item.path === expectedPath), 'JSON checker 未展示具体错位来源');
      const textCli = invoke([]);
      assert(textCli.status === 0 && textCli.stdout.includes(`[WARN] ${expectedPath}:`) && textCli.stdout.includes('根 contracts[].table_schema'), textCli.stdout + textCli.stderr);
      assert((textCli.stdout.match(/\[WARN\]/g) ?? []).length === expected.filter(item => item.severity === 'WARN').length, '默认 checker 重复或漏报 WARN');
      const markdown = fs.readFileSync(report.review_document.path, 'utf8');
      assert(!markdown.includes('unrendered-node-table'), '错误位置被兼容为物理表结构');
      assert(fs.readFileSync(filePath).equals(original), '检查或渲染搬动/改写了 canonical 数据');
    });
  }));

  results.push(test('graph display: real checker CLI materializes each author diagram without derived records or changing canonical bytes', () => {
    withTempProject((projectRoot, filePath) => {
      const bp = readYaml(filePath);
      const journey = { graph_id: 'graph:journey', label: '用户旅程总览', format: 'mermaid',
        content: 'flowchart TD\n  journey["用户进入记账"]', node_refs: ['view:scenarios/node:add-entry-scenario'], relation_refs: [] };
      const sequence = { graph_id: 'graph:save-sequence', label: '保存调用', format: 'mermaid', source_view_id: 'runtime',
        content: 'sequenceDiagram\nparticipant Page\nparticipant Repo\nPage->>Repo: 保存\nRepo-->>Page: 结果',
        node_refs: ['view:runtime/flow:ledger-refresh-flow'], relation_refs: [] };
      bp.generated_graphs = [...asRecords(bp.generated_graphs), journey, sequence];
      fs.writeFileSync(filePath, YAML.stringify(bp), 'utf8');
      const original = fs.readFileSync(filePath);
      const expected = checkCanonicalComponentBlueprint(projectRoot, 'ledger-app-blueprint').issues;
      assert(!expected.some(item => item.id.startsWith('blueprint_generated_graph')), JSON.stringify(expected));
      const harnessRoot = path.resolve(__dirname, '..', '..');
      const invoke = (args: string[]) => spawnSync(process.execPath, [...testCliArgs(path.join(harnessRoot, 'scripts/check-component-blueprint.ts'), [require.resolve('ts-node/dist/bin'), '--transpile-only']), '--project-root', projectRoot,
        '--blueprint', 'ledger-app-blueprint', ...args], { cwd: harnessRoot, encoding: 'utf8' });
      const jsonCli = invoke(['--write-review', '--json']);
      assert(jsonCli.status === 0, jsonCli.stdout + jsonCli.stderr);
      const report = JSON.parse(jsonCli.stdout);
      assert(report.status === 'PASS' && JSON.stringify(report.issues) === JSON.stringify(expected), 'JSON checker 未保留同源诊断');
      const markdown = fs.readFileSync(report.review_document.path, 'utf8');
      const overview = markdown.split('## 2 ')[0];
      assert(overview.includes('用户旅程总览') && overview.includes(journey.content) && overview.includes('没有可对应的视图'), '无法归属的作者图必须仍可读');
      const runtime = markdown.split('## 4 ')[1]!.split('## 5 ')[0];
      assert(runtime.includes('保存调用') && runtime.includes('```mermaid\n' + sequence.content), '作者时序图没有按已声明视图进入运行正文');
      assert(fs.readFileSync(filePath).equals(original), '检查或渲染改写了canonical或自动补了graph_ids');
    });
  }));

  results.push(test('canonical path is workspace-owned and rejects arbitrary path identities', () => {
    assert(componentBlueprintPath('C:/project', 'ledger-app-blueprint').replace(/\\/g, '/')
      .endsWith('/doc/features/ledger-app-blueprint/blueprint/component-blueprint.yaml'), 'canonical path 错误');
    for (const id of ['', '..', 'a/b', 'a\\b']) {
      let failed = false;
      try { componentBlueprintPath('C:/project', id); } catch { failed = true; }
      assert(failed, `非法 blueprint_id 应失败：${JSON.stringify(id)}`);
    }
  }));

  results.push(test('resolver separates source fingerprint from artifact hash and resolves all target kinds', () => {
    const loaded = loadCanonicalBlueprint(VALID_PROJECT, 'ledger-app-blueprint');
    assert(loaded.artifactSha256 !== loaded.blueprint.source_fingerprint, 'source_fingerprint 不得复用 artifact_sha256');
    const targets: ComponentBlueprintRef['target'][] = [
      { kind: 'blueprint', id: 'ledger-app-blueprint' },
      { kind: 'view', id: 'logical' },
      { kind: 'node', id: 'ledger-domain', view_id: 'logical' },
      { kind: 'relation', id: 'domain-owned-by-module' },
      { kind: 'flow', id: 'ledger-refresh-flow', view_id: 'runtime' },
      { kind: 'decision', id: 'seam-shape' },
      { kind: 'contract', id: 'create-entry-v1' },
    ];
    for (const target of targets) {
      assert(resolveComponentBlueprintRef(VALID_PROJECT, makeRef(loaded.artifactSha256, target)).target, `target 未解析：${target.kind}`);
    }
  }));

  results.push(test('node and flow require view_id while decision and contract keep it optional', () => {
    const loaded = loadCanonicalBlueprint(VALID_PROJECT, 'ledger-app-blueprint');
    let nodeFailed = false;
    try {
      resolveComponentBlueprintRef(VALID_PROJECT, makeRef(loaded.artifactSha256, { kind: 'node', id: 'ledger-domain' }));
    } catch { nodeFailed = true; }
    assert(nodeFailed, 'node 缺 view_id 应失败');
    assert(resolveComponentBlueprintRef(VALID_PROJECT, makeRef(loaded.artifactSha256, { kind: 'decision', id: 'seam-shape' })).target, 'decision 顶层寻址失败');
    assert(resolveComponentBlueprintRef(VALID_PROJECT, makeRef(loaded.artifactSha256, { kind: 'contract', id: 'create-entry-v1' })).target, 'contract 顶层寻址失败');
  }));

  results.push(test('path YAML and ref blueprint/component identity mismatch fails closed with identities', () => {
    withTempProject((projectRoot, filePath) => {
      const blueprint = readYaml(filePath);
      blueprint.component_id = 'other-component';
      fs.writeFileSync(filePath, YAML.stringify(blueprint), 'utf8');
      const loaded = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      let message = '';
      try { resolveComponentBlueprintRef(projectRoot, makeRef(loaded.artifactSha256, { kind: 'blueprint', id: 'ledger-app-blueprint' })); } catch (error) { message = (error as Error).message; }
      // M5A §4.1：blueprint_id 三方（path/yaml/ref）+ component_id 两方（yaml/ref）
      assert(message.includes('yaml=other-component') && message.includes('ref=ledger'), `身份诊断不完整：${message}`);
    });
  }));

  results.push(test('resolver rejects a hash-matching blueprint that fails canonical completeness', () => {
    withTempProject((projectRoot, filePath) => {
      const blueprint = readYaml(filePath);
      delete blueprint.design_views;
      fs.writeFileSync(filePath, YAML.stringify(blueprint), 'utf8');
      const loaded = loadCanonicalBlueprint(projectRoot, 'ledger-app-blueprint');
      let message = '';
      try { resolveComponentBlueprintRef(projectRoot, makeRef(loaded.artifactSha256, { kind: 'blueprint', id: 'ledger-app-blueprint' })); } catch (error) { message = (error as Error).message; }
      assert(message.includes('component_blueprint_invalid') || message.includes('canonical blueprint 未通过'), `非法 canonical blueprint 不应被解析：${message}`);
    });
  }));

  results.push(test('component-design is the sole design entry in the existing skill index SSOT', () => {
    const frameworkDir = path.resolve(__dirname, '..', '..', '..');
    clearSkillsIndexCache();
    const resolved = resolveSkillPath(frameworkDir, 'component-design');
    assert(resolved.skillMdFrameworkRel === 'skills/project/component-design/SKILL.md', `skill 路径错误：${resolved.skillMdFrameworkRel}`);
    assert(fs.existsSync(path.join(frameworkDir, resolved.skillMdFrameworkRel)), '索引指向的 SKILL.md 不存在');
    assert(!listBuiltinSkillIds(frameworkDir).includes('app-component-blueprint'), '内部 P1 不得登记为公开 Skill');
  }));

  results.push(test('conventions provider distinguishes disabled, explicit-unreadable, and readable paths', () => {
    withTempProject((projectRoot, filePath) => {
      const blueprint = readYaml(filePath);
      const provider = asRecords(blueprint.providers).find(item => item.provider_id === 'conventions-knowledge')!;
      fs.writeFileSync(
        path.join(projectRoot, 'framework.config.json'),
        JSON.stringify({ paths: { conventions: 'doc/custom-conventions.md' } }),
        'utf8',
      );
      clearFrameworkConfigCache();
      let issues = validateComponentBlueprint(blueprint, { projectRoot, canonicalPath: filePath });
      assert(issues.some(item => item.id === 'blueprint_conventions_provider_unreadable'), '显式不可读路径不得按 not_applicable 洗白');

      fs.mkdirSync(path.join(projectRoot, 'doc'), { recursive: true });
      fs.writeFileSync(path.join(projectRoot, 'doc', 'custom-conventions.md'), '# 工程惯例\n', 'utf8');
      clearFrameworkConfigCache();
      issues = validateComponentBlueprint(blueprint, { projectRoot, canonicalPath: filePath });
      assert(issues.some(item => item.id === 'blueprint_conventions_provider_availability_mismatch'), '可读文件不得仍标 unavailable');

      provider.available = true;
      delete provider.missing_disposition;
      issues = validateComponentBlueprint(blueprint, { projectRoot, canonicalPath: filePath });
      assert(!issues.some(item => item.id.startsWith('blueprint_conventions_provider_')), '可读文件 + available=true 应通过 provider 语义');
      clearFrameworkConfigCache();
    });
  }));

  results.push(test('blueprint JSON Pointer resolves escaped keys and real empty values without traversing prototypes', () => {
    const value = { 'a/b': { '~flag': [false, 0, null] } };
    for (const [index, observed] of [false, 0, null].entries()) {
      assert(resolveBlueprintPointer(value, `/a~1b/~0flag/${index}`)?.value === observed, '空值和标量是可定位的真实值');
    }
    assert(resolveBlueprintPointer(value, '')?.value === value, '空指针指向正本整体');
    for (const invalid of ['a/b', '/a~2b', '/a~1b/~0flag/01', '/a~1b/~0flag/length', '/__proto__']) {
      assert(resolveBlueprintPointer(value, invalid) === undefined, `坏指针被接受：${invalid}`);
    }
  }));

  results.push(test('review Markdown is a one-way eight-chapter projection with exact byte binding', () => {
    const loaded = loadCanonicalBlueprint(VALID_PROJECT, 'ledger-app-blueprint');
    const markdown = renderBlueprintReviewMarkdown(loaded.blueprint, loaded.artifactSha256, collectBlueprintReviewInputs(VALID_PROJECT, loaded));
    for (const expected of [
      'derived_from:', 'component_id: ledger', 'blueprint_id: ledger-app-blueprint',
      `artifact_sha256: ${loaded.artifactSha256}`, `projection: ${BLUEPRINT_REVIEW_FORMAT}`,
      '## 2 用户怎么走（场景）', '## 3 谁负责什么（逻辑）', '## 4 跑起来是什么顺序（运行）',
      '## 5 代码落在哪（开发）', '## 6 装在哪、跑在哪（部署）', '## 7 怎么拆着做', '## 8 怎么算做完',
      '### 结果与恢复', '契约明细 · create-entry-v1](./component-blueprint.yaml#L',
    ]) assert(markdown.includes(expected), `projection 缺 ${expected}`);
    assert(!markdown.includes('技术与追溯参考') && !markdown.includes('#design-'), '不再输出旧附录和锚点');
    const fixtureProjection = fs.readFileSync(path.join(path.dirname(VALID_PATH), 'component-blueprint.review.md'), 'utf8');
    assert(fixtureProjection === markdown, '现行夹具须与同源重渲逐字节一致');
  }));

  results.push(test('generated graph parser is conditional and cannot replace structured completeness', () => {
    const noGraph = validBlueprint();
    delete noGraph.generated_graphs;
    assert(!validateFixture(noGraph).some(item => item.id.startsWith('blueprint_generated_graph')), '未生成图不应失败');
    const graph = generateMermaidViewGraph(validBlueprint(), 'runtime');
    assert(graph.content.includes('flowchart TD') && graph.node_refs.length === 2, '图生成器未保留节点引用');
    const incomplete = validBlueprint();
    asRecords(runtimeFlow(incomplete).subscriptions)[0].cleanup = '';
    assert(validateFixture(incomplete).some(item => item.id === 'runtime_flow_subscription_lifecycle_missing'), '图可解析不得掩盖结构缺口');
  }));

  results.push(test('phase graph draws each transition once and preserves every branch source without guessing phase order', () => {
    const branches = [
      { id: 'baseline', expected_phase_seq: ['A', 'B', 'Done'] },
      ...['failed-1', 'failed-2', 'failed-3', 'failed-4', 'failed-4'].map(id => ({ id, expected_phase_seq: ['A', 'B', 'Failed', 'A'] })),
      { id: 'cancel', expected_phase_seq: ['B', 'Cancelled'] },
    ];
    const graph = generateMermaidPhaseGraph({ state_model: { phases: ['A', 'Cancelled', 'B', 'Done', 'Failed', 'Unused'] }, branches });
    assert(graph.baselineBranch === 'baseline', '首分支展示基准身份丢失');
    assert(graph.edges.length === 18 && (graph.content.match(/-->/g) ?? []).length === 5, '重复转移未合并或边来源被丢弃');
    assert(graph.content.includes('p1 --> p3') && graph.content.includes('p3 --> p4'), '首分支转移不应有标签');
    assert(graph.content.includes('|failed-1、failed-2 等 4 条分支|') && graph.content.includes('|cancel|'), '非基准边标签未去重、缩略或丢失不同终点');
    assert(!graph.content.includes('p1 --> p2') && !graph.content.includes(' --> p6'), '不得按 phases 顺序猜转移');
    assert(!parseMermaidSubset(graph.content), '阶段图不在支持的 flowchart 子集中');
    let rejected = false;
    try { generateMermaidPhaseGraph({ state_model: { phases: ['A'] }, branches: [{ id: 'bad', expected_phase_seq: ['A', 'Missing'] }] }); }
    catch { rejected = true; }
    assert(rejected, '未声明阶段未被拒绝');
  }));

  results.push(test('module graph uses only typed dependencies and traces original entries without stable-address aliases', () => {
    const contracts = { modules: [{ name: 'Page', layer: '02-Feature', change_type: 'add' }, { name: 'Unused', layer: 'ignored' }], module_dependencies: { Page: ['Repository', 'Repository'], Repository: ['Database'] } };
    const graph = generateMermaidModuleDependencyGraph(contracts, 'view:development/node:page');
    assert(graph.edges.length === 3 && (graph.content.match(/-->/g) ?? []).length === 2, '模块边来源或绘制去重不正确');
    assert(graph.content.includes('Page（02-Feature；新增）') && graph.content.includes('["Database"]') && !graph.content.includes('Unused'), '已声明模块标签或未知模块名称不正确');
    assert(graph.edges[1]?.source === 'view:development/node:page.contracts.module_dependencies.Page[1]', '重复声明的具体项来源被丢弃');
    assert(graph.edges[2]?.from === 'Repository' && graph.edges[2]?.to === 'Database', '声明方向被改变');
    assert(!parseMermaidSubset(graph.content), '模块图不在支持的 flowchart 子集中');
    const separate = generateMermaidModuleDependencyGraph({ module_dependencies: { Page: ['Other'] } }, 'decision:other');
    assert(!separate.content.includes('Repository') && separate.edges[0]?.source.startsWith('decision:other.'), '不同承载的冲突声明被合成并集');
  }));

  results.push(test('sequence subset accepts explicit participants, returns, notes and nested alternatives', () => {
    const content = ['sequenceDiagram', 'actor Page as 开卡页面', 'participant Repo as Repository', 'participant DB as 数据库', '', '%% 已声明步骤的派生图', 'Page->>Repo: save(request)', 'alt 保存成功', 'Repo->>DB: insert(row)', 'Note over Repo,DB: 等待提交确认', 'alt 已提交', 'DB-->>Repo: confirmed', 'else 查询失败', 'DB-->>Repo: error', 'end', 'Repo-->>Page: result', 'else 写入失败', 'Note over Page: 保留输入', 'Repo-->>Page: error', 'end'].join('\n');
    assert(!parseMermaidSubset(content), '合法显式调用时序被拒');
    const blueprint = validBlueprint();
    blueprint.generated_graphs = [{ graph_id: 'graph:sequence', format: 'mermaid', source_view_id: 'runtime', content, node_refs: ['view:runtime/flow:ledger-refresh-flow', 'view:runtime/node:ledger-repository'], relation_refs: [] }];
    assert(!validateGeneratedBlueprintGraphs(blueprint).length, '空 relation_refs 不应拒绝合法时序');
  }));

  results.push(test('author graph issues are location-specific warnings and a broken canonical relation still blocks', () => {
    const graphPath = '$.generated_graphs[0]';
    const blueprint = validBlueprint();
    const relation = asRecords(blueprint.relations)[0]!;
    const relationRef = `relation:${relation.relation_id}`;
    const content = 'flowchart LR\nBegin -->';
    for (const relationRefs of [undefined, [], [relationRef], ['relation:missing']]) {
      blueprint.generated_graphs = [{ graph_id: 'author-runtime', label: '运行图示', format: 'mermaid', source_view_id: 'runtime', content,
        node_refs: ['view:runtime/node:missing'], ...(relationRefs ? { relation_refs: relationRefs } : {}) }];
      const issues = validateFixture(blueprint);
      const graphIssues = issues.filter(item => item.id.startsWith('blueprint_generated_graph'));
      assert(graphIssues.some(item => item.id === 'blueprint_generated_graph_parse_failed' && item.path === `${graphPath}.content`),
        '缺目标的箭头须定位到原图内容');
      assert(graphIssues.some(item => item.id === 'blueprint_generated_graph_ref_missing' && item.path === graphPath
        && item.message.includes('view:runtime/node:missing')), '图节点引用须定位到原图');
      if (relationRefs?.includes('relation:missing')) {
        assert(graphIssues.some(item => item.id === 'blueprint_generated_graph_ref_missing' && item.path === graphPath
          && item.message.includes('relation:missing')), '图关系引用须定位到原图');
      }
      assert(graphIssues.every(item => item.severity === 'WARN') && issues.every(item => item.severity !== 'BLOCKER'), JSON.stringify(issues));
      const runtime = renderBlueprintReviewMarkdown(blueprint, 'sha256:author-graph').split('## 4 ')[1]!.split('## 5 ')[0]!;
      assert(runtime.includes('运行图示') && runtime.includes('缺少目标节点') && runtime.includes('```text\n' + content), '运行章须解释坏图并保留源文本');
    }
    asRecords(blueprint.generated_graphs)[0]!.content = '';
    assert(validateFixture(blueprint).some(item => item.id === 'blueprint_generated_graph_shape_invalid' && item.path === graphPath
      && item.severity === 'WARN'), '缺图源须在原图报告 WARN');
    relation.to = 'view:runtime/node:missing-canonical-target';
    assert(validateFixture(blueprint).some(item => item.id === 'blueprint_relation_endpoint_missing' && item.path === '$.relations[0].to'
      && item.severity === 'BLOCKER'), '真实跨视图关系错误必须仍阻断');
  }));

  for (const [label, content, diagnostic] of [
    ['implicit participants', 'sequenceDiagram\nPage->>Repo: 查询账目\nRepo-->>Page: 返回账目', undefined],
    ['notes and actor aliases', 'sequenceDiagram\nactor Page as 页面\nparticipant Repo as 仓库\nPage->>Repo: 保存\nNote over Page,Repo: 等待写入结果', undefined],
    ['parallel branches', 'sequenceDiagram\npar 查询账目\nPage->>Repo: 查询\nand 加载统计\nPage->>Stats: 统计\nend', undefined],
    ['unclosed alternative', 'sequenceDiagram\nparticipant Page\nalt 成功\nPage->>Page: call', '图中分组或分支没有闭合，缺少 end。'],
    ['unclosed optional block', 'sequenceDiagram\nopt 有账目\nPage->>Repo: 查询', '图中分组或分支没有闭合，缺少 end。'],
    ['unmatched end', 'sequenceDiagram\nparticipant Page\nend', '图中 end 没有对应的分组或分支。'],
    ['loop with an implicit participant', 'sequenceDiagram\nloop 重试\nPage->>Repo: 保存\nend', undefined],
  ] as const) results.push(test(`author sequence ${label} preserves its source and does not block admission`, () => {
    const blueprint = validBlueprint();
    blueprint.generated_graphs = [{ graph_id: 'graph:sequence', label: '账目时序', format: 'mermaid', source_view_id: 'runtime',
      content, node_refs: ['view:runtime/flow:ledger-refresh-flow'], relation_refs: [] }];
    const issues = validateFixture(blueprint);
    const graphIssues = issues.filter(item => item.id.startsWith('blueprint_generated_graph'));
    if (diagnostic) {
      assert(graphIssues.length === 1 && graphIssues[0]!.id === 'blueprint_generated_graph_parse_failed'
        && graphIssues[0]!.severity === 'WARN' && graphIssues[0]!.path === '$.generated_graphs[0].content'
        && graphIssues[0]!.message === diagnostic, JSON.stringify(graphIssues));
    } else assert(graphIssues.length === 0, JSON.stringify(graphIssues));
    assert(!issues.some(item => item.severity === 'BLOCKER'), JSON.stringify(issues));
    const runtime = renderBlueprintReviewMarkdown(blueprint, 'sha256:author-sequence').split('## 4 ')[1]!.split('## 5 ')[0]!;
    const fence = diagnostic ? '```text\n' : '```mermaid\n';
    assert(runtime.includes('账目时序') && runtime.includes(fence + content) && (!diagnostic || runtime.includes(diagnostic)),
      '时序在运行章的呈现须与图诊断一致');
  }));

  results.push(test('the published App lens contract exposes existing keys and preserves scoped rejection', () => {
    const roots = [
      'module_boundaries', 'capability_seams', 'feature_flags', 'data_producers_consumers', 'lifecycle_triggers',
      'state_owners', 'initialization', 'publication_subscription', 'ui_refresh', 'process_recovery',
    ];
    const triggers = [
      'persistent_or_remote_ui', 'multiple_consumers', 'background_system_external_scheduled_write',
      'cold_start_resume_mount_account_switch', 'user_mutation_refreshes_other_consumers', 'cache_sync_freshness_consistency_process_recreation',
    ];
    const defs = BLUEPRINT_SCHEMA.$defs;
    assert(JSON.stringify(APP_LENS_QUESTIONS) === JSON.stringify(roots), 'App root keys and order changed');
    assert(JSON.stringify(Object.keys(defs.appLensQuestions.properties)) === JSON.stringify(roots), 'root key definitions are incomplete');
    assert(JSON.stringify(defs.runtimeFlowTriggerAssessment.required) === JSON.stringify(triggers)
      && JSON.stringify(Object.keys(defs.runtimeFlowTriggerAssessment.properties)) === JSON.stringify(triggers), 'trigger keys or order changed');
    assert(DISPOSITIONS.join(',') === 'answered_with_evidence,decided_with_authority,open_decision,blocker,not_applicable', 'disposition set changed');
    assert(BLUEPRINT_SCHEMA.properties.app_lens.description.includes('#/$defs/appLensQuestions')
      && BLUEPRINT_SCHEMA.properties.app_lens.description.includes('#/$defs/runtimeFlowTriggerAssessment'), 'the prescribed schema does not lead the author to the contract');

    const blueprint = validBlueprint(), lens = asRecord(blueprint.app_lens)!;
    const assessment = asRecord(lens.runtime_flow_trigger_assessment)!;
    assert(!validateLiteSchema(lens, { $ref: '#/$defs/appLensQuestions' }, BLUEPRINT_SCHEMA).length, 'the published root-answer shape rejects the valid sample');
    assert(!validateLiteSchema(assessment, { $ref: '#/$defs/runtimeFlowTriggerAssessment' }, BLUEPRINT_SCHEMA).length, 'the published trigger shape rejects the valid sample');
    const mixedEvidence = [null, ' ', 'evidence:fixture', false];
    const mixedRoot = { disposition: 'answered_with_evidence', evidence_refs: mixedEvidence };
    const mixedTrigger = { applies: true, evidence_refs: mixedEvidence };
    const optionalEvidence = { disposition: 'not_applicable', evidence_refs: '已有说明' };
    const documentedRoot = { $ref: '#/$defs/appLensAnswer' }, documentedTrigger = { $ref: '#/$defs/runtimeFlowTriggerAnswer' };
    assert(!validateLiteSchema(mixedRoot, documentedRoot, BLUEPRINT_SCHEMA).length
      && !validateLiteSchema(mixedTrigger, documentedTrigger, BLUEPRINT_SCHEMA).length
      && !validateLiteSchema(optionalEvidence, documentedRoot, BLUEPRINT_SCHEMA).length, 'the published shape must not narrow the original evidence predicate');
    assert(validateLiteSchema({ ...mixedTrigger, evidence_refs: [null, ' '] }, documentedTrigger, BLUEPRINT_SCHEMA).length > 0
      && validateLiteSchema({ ...mixedRoot, evidence_refs: [null, ' '] }, documentedRoot, BLUEPRINT_SCHEMA).length > 0, 'at least one nonempty source reference is required');
    const mixedBlueprint = clone(blueprint), mixedLens = asRecord(mixedBlueprint.app_lens)!;
    mixedLens[roots[0]] = mixedRoot;
    mixedLens[roots[1]] = optionalEvidence;
    asRecord(mixedLens.runtime_flow_trigger_assessment)![triggers[0]] = mixedTrigger;
    assert(!validateBlueprintViews(mixedBlueprint).some(item => item.id.startsWith('app_lens_'))
      && !validateRuntimeDataFlows(mixedBlueprint).some(item => item.id === 'runtime_flow_trigger_assessment_missing'), 'original consumers must retain mixed and optional evidence');
    const scopes = [...requiredQuestioningScopes(blueprint).keys()].filter(ref => ref.startsWith('app_lens:'));
    assert(JSON.stringify(scopes) === JSON.stringify(roots.map(key => `app_lens:${key}`)), 'trigger assessment must not become an extra root question');

    const commonSchemaAccepts = (value: BlueprintRecord) => !validateLiteSchema(value, BLUEPRINT_SCHEMA).length
      && !validateLiteSchema(value, { $ref: '#/$defs/fullContent' }, BLUEPRINT_SCHEMA).length;
    delete lens[roots[0]];
    assert(commonSchemaAccepts(blueprint), 'the shared root/full schema unexpectedly requires App-only data');
    const missingRoot = validateBlueprintViews(blueprint).filter(item => item.id.startsWith('app_lens_'));
    assert(missingRoot.length === 1 && missingRoot[0].id === 'app_lens_question_unanswered' && missingRoot[0].path === `$.app_lens.${roots[0]}`, JSON.stringify(missingRoot));
    assert(!validateBlueprintViews(blueprint, false).some(item => item.id.startsWith('app_lens_')), 'generic inherits an App root obligation');
    const triggerIssues = () => validateRuntimeDataFlows(blueprint).filter(item => item.id === 'runtime_flow_trigger_assessment_missing');
    delete assessment[triggers[0]];
    assert(commonSchemaAccepts(blueprint), 'missing trigger is rejected before the existing scoped check');
    assert(triggerIssues().map(item => item.path).join() === `$.app_lens.runtime_flow_trigger_assessment.${triggers[0]}`, JSON.stringify(triggerIssues()));
    delete lens.runtime_flow_trigger_assessment;
    assert(commonSchemaAccepts(blueprint), 'missing assessment is rejected before the existing scoped check');
    assert(triggerIssues().map(item => item.path).join() === triggers.map(key => `$.app_lens.runtime_flow_trigger_assessment.${key}`).join(), JSON.stringify(triggerIssues()));
    assert(!validateRuntimeDataFlows(blueprint, false).some(item => item.id === 'runtime_flow_trigger_assessment_missing'), 'generic inherits the App trigger obligations');

    lens.runtime_flow_trigger_assessment = Object.fromEntries(triggers.map(key => [key, { applies: false, evidence_refs: ['evidence:fixture'] }]));
    const runtime = findView(blueprint, 'runtime');
    runtime.runtime_data_flows = [];
    delete runtime.runtime_data_flow_disposition;
    assert(validateRuntimeDataFlows(blueprint).some(item => item.id === 'runtime_flow_na_evidence_missing'), 'all false without evidence-backed disposition passes');
    runtime.runtime_data_flow_disposition = { status: 'not_applicable', evidence_refs: ['evidence:fixture'], retrigger_condition: '新增消费者时重核' };
    assert(!validateLiteSchema(runtime.runtime_data_flow_disposition, { $ref: '#/$defs/runtimeFlowNotApplicable' }, BLUEPRINT_SCHEMA).length, 'the disclosed not-applicable shape differs from the accepted one');
    assert(validateRuntimeDataFlows(blueprint).length === 0, 'evidence-backed not applicable is blocked');
    const entries = asRecord(lens.runtime_flow_trigger_assessment)!;
    entries[triggers[0]] = { applies: false };
    assert(triggerIssues().map(item => item.path).join() === `$.app_lens.runtime_flow_trigger_assessment.${triggers[0]}`, 'false without evidence must still be rejected');
    entries[triggers[0]] = { applies: true, evidence_refs: ['evidence:fixture'] };
    assert(validateRuntimeDataFlows(blueprint).some(item => item.id === 'runtime_flow_required'), 'a positive assessment without flow passes');
  }));

  results.push(test('runtime lifecycle checks follow exact flow commitments without requiring generic rows', () => {
    const blueprint = validBlueprint();
    const flow = runtimeFlow(blueprint);
    const lifecycle = asRecord(flow.lifecycle_coverage)!;
    const lens = asRecord(blueprint.app_lens)!;
    const assessment = asRecord(lens.runtime_flow_trigger_assessment)!;
    const flowRef = 'view:runtime/flow:ledger-refresh-flow';
    lens.process_recovery = {
      disposition: 'answered_with_evidence', answer: 'Read the persisted ledger after restart.', evidence_refs: [flowRef],
    };
    for (const condition of ['cold_start_resume_mount_account_switch', 'cache_sync_freshness_consistency_process_recreation']) {
      assessment[condition] = { applies: true, evidence_refs: [flowRef] };
    }

    delete lifecycle.account_switch;
    delete lifecycle.background_write;
    delete lifecycle.process_recreation;
    const gaps = () => validateRuntimeDataFlows(blueprint).filter(item => item.id === 'runtime_flow_lifecycle_gap').map(item => item.path);
    assert(gaps().length === 1 && gaps()[0].endsWith('.process_recreation'), '只有当前 flow 承诺的进程重建须覆盖');

    asRecord(lens.process_recovery)!.evidence_refs = ['view:runtime', 'view:runtime/flow:other'];
    assert(gaps().length === 1 && gaps()[0].endsWith('.process_recreation'), '本 flow 的恢复设计也是进程重建的正证');
    asRecord(flow.failure_recovery)!.process_recreation = 'unknown';
    assert(gaps().length === 0, '泛指视图、其它 flow 或合并触发组不能绑定本 flow 的某个事件');
    assert(!('account_switch' in lifecycle) && !('background_write' in lifecycle), '检查器不能替首审裁决不适用');

    delete lifecycle.cold_start;
    assert(gaps().length === 1 && gaps()[0].endsWith('.cold_start'), '当前 flow 的明确冷启动触发仍须覆盖');
  }));

  results.push(test('a real background writer requires coverage only for the affected flow', () => {
    const blueprint = validBlueprint();
    const runtime = findView(blueprint, 'runtime');
    const flow = runtimeFlow(blueprint);
    const other = clone(flow);
    other.flow_id = 'other';
    delete asRecord(other.lifecycle_coverage)!.background_write;
    runtime.runtime_data_flows = [flow, other];
    const assessment = asRecord(asRecord(blueprint.app_lens)!.runtime_flow_trigger_assessment)!;
    const background = asRecord(assessment.background_system_external_scheduled_write)!;
    background.applies = true;
    background.evidence_refs = ['view:runtime'];
    const gaps = () => validateRuntimeDataFlows(blueprint).filter(item => item.id === 'runtime_flow_lifecycle_gap').map(item => item.path);
    assert(gaps().length === 0, '泛指 runtime 不将后台写义务分配给所有 flow');

    background.evidence_refs = ['view:runtime/flow:ledger-refresh-flow'];
    const ownPath = '$.design_views[runtime].runtime_data_flows[0].lifecycle_coverage.background_write';
    assert(gaps().length === 1 && gaps()[0] === ownPath, '正向后台 assessment 准确绑定 flow 时不能标为不适用');
    background.applies = false;
    asRecords(flow.mutations)[0].kind = 'background';
    assert(gaps().length === 1 && gaps()[0] === ownPath, '真实后台 mutation 不能被旧不适用或全局否盖掉');
    asRecord(asRecord(flow.lifecycle_coverage)!.background_write)!.status = 'covered';
    assert(gaps().length === 0, '已有背景写覆盖及证据可继续使用');
  }));


  results.push(test('read-only initial-load flow does not fabricate mutation publication or subscription', () => {
    const readOnly = validBlueprint();
    const flow = runtimeFlow(readOnly);
    flow.triggers = [{ kind: 'cold_start', timing: 'before-first-render', idempotency: 'replace by repository revision' }];
    flow.mutations = [];
    flow.publications = [];
    flow.subscriptions = [];
    delete asRecords(flow.consumers)[0].update_ref;
    const runtimeIssues = validateFixture(readOnly).filter(item => item.id.startsWith('runtime_flow_'));
    assert(runtimeIssues.length === 0, `只读首次加载流不应伪造写入链：${runtimeIssues.map(item => item.id).join(', ')}`);
  }));

  results.push(test('questioning scopes include applicable views and exclude evidence-backed not-applicable views', () => {
    const scopes = requiredQuestioningScopes(validBlueprint());
    assert(scopes.has('view:logical') && scopes.has('view:runtime') && scopes.has('view:development') && scopes.has('view:scenarios'), '适用视图必须进入质询范围');
    assert(!scopes.has('view:deployment'), 'not_applicable deployment 不应成为强制质询 scope');
  }));

  // M7 正向：一个带事实依据的 verified_unchanged 视图合法通过，且**仍进入质询 scope**
  // （旧行为按字面 applicability 判断也会通过；这里用 unchangedViewQuestioningScopes 与
  // 质询义务收紧证明消费面确实被接线，不是只改了 schema）。
  results.push(test('M7: an evidence-backed verified_unchanged view passes and is still questioned', () => {
    const blueprint = validBlueprint();
    const result = ledgerQuestioningFixture();
    const source = 'src/ledger/LedgerSourceSeam.ts';
    // 合法 verified_unchanged：**视图级与节点级都**真正无本次 delta，并交出不变依据，
    // 质询项以该依据核实（返修后两级各判一次，只抹节点不再算合法）。
    makeViewVerifiedUnchanged(blueprint, 'development', [source], result);
    refreshBlueprintFingerprints(blueprint);
    writeBackAdmission(blueprint, { projectRoot: VALID_PROJECT, canonicalPath: VALID_PATH }, result);
    const development = findView(blueprint, 'development');
    const issues = validateFixture(blueprint, result);
    const blockers = issues.filter(item => item.severity === 'BLOCKER').map(item => item.id);
    assert(blockers.length === 0, `合法 verified_unchanged 视图被误拒：${blockers.join(', ')}`);

    // 消费面①质询：verified_unchanged 视图仍在必答 scope 内，且被单列为"核实不变声明"义务
    const scopes = requiredQuestioningScopes(blueprint);
    assert(scopes.get('view:development') === 'view', 'verified_unchanged 视图被质询 scope 静默跳过');
    const unchangedScopes = unchangedViewQuestioningScopes(blueprint);
    assert(unchangedScopes.has('view:development'), 'verified_unchanged 视图未进入不变声明核实义务集');
    assert(
      (unchangedScopes.get('view:development') ?? []).includes(source),
      '核实义务未携带该视图声明的不变依据，无法校验"核实的是这份依据"',
    );

    // 消费面②runtime：runtime 仍是 changed，六类触发条件继续评估
    assert(isChangedView(findView(blueprint, 'runtime')), 'runtime 视图应仍为 changed');
    assert(!isChangedView(development), 'development 视图应为 verified_unchanged');
    assert(isApplicableView(development), 'verified_unchanged 仍然是 applicable —— 两维度正交');
  }));

  // M7 正向：runtime=verified_unchanged 时，六类 flow 触发条件本次不评估
  results.push(test('M7: runtime verified_unchanged skips the six trigger-condition obligations', () => {
    const blueprint = validBlueprint();
    makeViewVerifiedUnchanged(blueprint, 'runtime', ['src/ledger/LedgerStore.ts']);
    const runtime = findView(blueprint, 'runtime');
    // 故意删掉一条触发条件裁决：runtime=changed 时这必然 BLOCKER
    delete asRecord(asRecord(blueprint.app_lens)?.runtime_flow_trigger_assessment)!.persistent_or_remote_ui;
    const ids = validateRuntimeDataFlows(blueprint).map(item => item.id);
    assert(!ids.includes('runtime_flow_trigger_assessment_missing'), `runtime=verified_unchanged 不应再要求逐条触发裁决：${ids.join(', ')}`);

    // 对照：同一删除在 runtime=changed 下必须 BLOCKER（证明这条断言不是恒真）
    const changed = validBlueprint();
    delete asRecord(asRecord(changed.app_lens)?.runtime_flow_trigger_assessment)!.persistent_or_remote_ui;
    assert(
      validateRuntimeDataFlows(changed).some(item => item.id === 'runtime_flow_trigger_assessment_missing'),
      'runtime=changed 下删除触发裁决必须仍然 BLOCKER',
    );
  }));

  results.push(test('current-scope source validation without projectRoot context fails closed', () => {
    const issues = validateComponentBlueprint(validBlueprint(), { canonicalPath: VALID_PATH });
    assert(
      issues.some(item => item.id === 'blueprint_current_scope_source_context_missing'),
      `缺 projectRoot 上下文未 fail-closed：${issues.map(item => item.id).join(', ')}`,
    );
  }));

  for (const fixtureFile of [
    'failure-cases.yaml',
    'runtime-break-cases.yaml',
    'provider-admission-cases.yaml',
    'evolution-cases.yaml',
    'reconciliation-validator-cases.yaml',
  ]) {
    for (const fixtureCase of readCases(fixtureFile)) {
      results.push(test(`${fixtureFile}: ${fixtureCase.id}`, () => {
        if (fixtureCase.mutator === 'yaml-component-id' || fixtureCase.mutator === 'yaml-blueprint-id') {
          withTempProject((projectRoot, filePath) => {
            const blueprint = readYaml(filePath);
            mutate(blueprint, fixtureCase.mutator);
            fs.writeFileSync(filePath, YAML.stringify(blueprint), 'utf8');
            // M5A review：身份失败原样抛 ComponentBlueprintResolutionError（CLI catch 出口），
            // 不构造伪造的成功形状——fixture 断言错误码/诊断。
            let errorCode = '';
            let message = '';
            try {
              checkCanonicalComponentBlueprint(projectRoot, 'ledger-app-blueprint');
            } catch (error) {
              errorCode = (error as ComponentBlueprintResolutionError).code;
              message = (error as Error).message;
            }
            assert(errorCode === fixtureCase.expected_issue, `缺期望诊断 ${fixtureCase.expected_issue}；实际 errorCode=${errorCode}`);
            assert(message.includes('blueprint identity 不一致'), `诊断应含三方身份信息：${message}`);
          });
          return;
        }
        const blueprint = validBlueprint();
        const independent = /^(?:questioning-writer-provider|remove-questioning-scope|verified-unchanged-questioning-)/.test(fixtureCase.mutator)
          ? ledgerQuestioningFixture() : undefined;
        mutate(blueprint, fixtureCase.mutator, independent);
        const issues = validateFixture(blueprint, independent);
        if (fixtureCase.expected_issue.startsWith('blueprint_questioning_')) {
          assert(!issues.some(item => item.id.startsWith('blueprint_questioning_')), '历史质询内容不参与现行蓝图校验');
          if (fixtureCase.mutator.startsWith('verified-unchanged-questioning-')) {
            assert(issues.some(item => item.id === 'blueprint_source_fingerprint_mismatch'), '真实蓝图来源身份仍应核实');
          } else assert(issues.every(item => item.severity !== 'BLOCKER'), JSON.stringify(issues));
          return;
        }
        assert(issues.some(item => item.id === fixtureCase.expected_issue), `缺期望诊断 ${fixtureCase.expected_issue}；实际 ${issues.map(item => item.id).join(', ')}`);
      }));
    }
  }

  results.push(test('source fingerprint follows adopted locators and frozen inputs, independent of presentation and mapping', () => {
    const blueprint = validBlueprint();
    const node = asRecords(findView(blueprint, 'logical').nodes)[0];
    node.verification_refs = ['src/ledger/ClosureFixture.ts#first', 'doc/architecture.yaml#section'];
    const fingerprint = fingerprintBlueprintSources(blueprint);
    (node.verification_refs as string[]).reverse();
    node.target_state = 'New wording for existing design';
    asRecord(blueprint.review_summary)!.questioning = { path: 'somewhere.json', sha256: 'fixture' };
    asRecord(blueprint.discovery)!.requirement_traceability = [];
    assert(fingerprintBlueprintSources(blueprint) === fingerprint, 'sources must survive ordering, description and mapping changes');
    node.verification_refs = ['src/ledger/ClosureFixture.ts#next', 'doc/architecture.yaml#section'];
    assert(fingerprintBlueprintSources(blueprint) !== fingerprint, 'adopted locator change must be reflected');
  }));

  results.push(test('typed work still claims P3 change when prose cites the same decision', () => {
    const same = { current_state: 'decision:shared', target_state: 'decision:shared' };
    assert(!nodeDeclaresChange(same), 'a reused citation alone is not a change');
    assert(nodeDeclaresChange({ ...same, contracts: { files: ['src/ledger/ClosureFixture.ts'] } }),
      'write set remains a change even with matching citations');
  }));

  results.push(test('explicit extensionless source keeps its missing and present states in the design snapshot', () => withTempProject(root => {
    const blueprint = { source_ref: 'Dockerfile', verification_refs: ['AC-1'] };
    const file = path.join(root, 'Dockerfile');
    const snapshot = () => designWorkSnapshot(blueprintSourceRefFiles(root, blueprint, true));
    const absent = snapshot();
    assert(absent[file]?.exists === false && Object.keys(absent).length === 1, 'explicit missing source must remain separate from the acceptance ID');
    assert(fingerprintBlueprintSources(blueprint) !== fingerprintBlueprintSources({ ...blueprint, source_ref: 'Containerfile' }), 'extensionless source locator must enter the fingerprint');
    fs.writeFileSync(file, 'FROM scratch\n');
    assert(snapshot()[file]?.exists === true, 'created source was missed by the same snapshot path');
    fs.unlinkSync(file);
    assert(snapshot()[file]?.exists === false, 'removed source disappeared from the snapshot');
  })));

  results.push(test('component selection scopes a bare index reference and retains explicit other fragments', () => withTempProject(root => {
    const index = relComponentIndex(root);
    const selected = 'SharedUi/src/SettingRow.ets#SettingRow', other = 'SharedUi/src/Toggle.ets#Toggle';
    const refs = blueprintSourceRefs({
      kind: 'component_asset_selection', decision_id: 'asset-selection', component_ref: selected,
      verification_refs: [index, `${index}#${other}`],
    }, root);
    assert(refs.includes(`${index}#${selected}`) && refs.includes(`${index}#${other}`) && refs.length === 2,
      `expected selected and separately named asset evidence: ${JSON.stringify(refs)}`);
  })));

  results.push(test('a component-owned contract listed as external points to the runtime reference to repair', () => {
    const blueprint = validBlueprint();
    const context = { projectRoot: VALID_PROJECT };
    assert(validateBlueprintContracts(blueprint, context).length === 0, 'real external and logical references can name the same external contract');
    const contract = asRecords(blueprint.contracts)[0];
    const flow = runtimeFlow(blueprint);
    const address = `contract:${String(contract.contract_id)}`;
    contract.owner = asRecords(findView(blueprint, 'development').nodes)[0].owner;
    contract.provenance = { source_ref: flow.development_owner_ref, evidence_strength: 'authoritative' };
    const ownBlueprint = path.relative(VALID_PROJECT, VALID_PATH).replace(/\\/g, '/');
    const pointAtOwnBlueprint = (value: unknown): void => {
      if (Array.isArray(value)) { value.forEach(pointAtOwnBlueprint); return; }
      const row = asRecord(value);
      if (!row) return;
      if (row.source_ref !== undefined) row.source_ref = ownBlueprint + '#/contracts/0';
      for (const [key, child] of Object.entries(row)) if (key !== 'provenance') pointAtOwnBlueprint(child);
    };
    pointAtOwnBlueprint(contract);
    const doubleListed = validateBlueprintContracts(blueprint, context);
    assert(doubleListed.length === 1 && doubleListed[0].severity === 'BLOCKER'
      && doubleListed[0].path.endsWith('.external_contract_refs')
      && doubleListed[0].message.includes(address) && doubleListed[0].message.includes(String(flow.flow_id))
      && doubleListed[0].message.includes('仅在 logical_contract_refs')
      && doubleListed[0].message.includes('从本流 external_contract_refs 移除这一项'), JSON.stringify(doubleListed));

    flow.external_contract_refs = [];
    assert(validateBlueprintContracts(blueprint, context).length === 0, 'local ownership and a logical reference suffice after removing the misplaced external reference');

    flow.external_contract_refs = [address];
    asRecord(contract.operation)!.source_ref = 'requirements/ledger.md#/operations/createEntry';
    const invalidSource = validateBlueprintContracts(blueprint, context);
    assert(invalidSource.some(item => item.path === '$.contracts[0].operation' && item.id === 'blueprint_contract_authority_source_invalid')
      && !invalidSource.some(item => item.message.includes('从本流 external_contract_refs 移除这一项')),
    'other authority ref errors must be diagnosed at their source');
  }));

  results.push(test('component-owned contract validates once, and an external runtime endpoint still requires real authority', () => {
    const blueprint = validBlueprint();
    const contract = asRecords(blueprint.contracts)[0];
    const flow = asRecords(findView(blueprint, 'runtime').runtime_data_flows)[0];
    const ownerRef = String(flow.development_owner_ref);
    contract.owner = asRecords(findView(blueprint, 'development').nodes)[0].owner;
    contract.provenance = { source_ref: ownerRef, evidence_strength: 'authoritative' };
    flow.external_contract_refs = [];
    const removeSegmentSources = (value: unknown): void => {
      if (Array.isArray(value)) { value.forEach(removeSegmentSources); return; }
      const record = asRecord(value);
      if (!record) return;
      if (record !== contract) delete record.source_ref;
      for (const [key, child] of Object.entries(record)) if (key !== 'provenance') removeSegmentSources(child);
    };
    removeSegmentSources(contract);
    assert(!validateBlueprintContracts(blueprint, { projectRoot: VALID_PROJECT }).length, 'internal contract without a duplicated authority file must pass');
    flow.external_contract_refs = [`contract:${String(contract.contract_id)}`];
    asRecord(contract.operation)!.direction = 'component-local';
    assert(validateBlueprintContracts(blueprint, { projectRoot: VALID_PROJECT }).some(item => item.id === 'blueprint_contract_operation_incomplete'),
      'renaming direction and removing sources cannot bypass an external endpoint');
  }));

  results.push(test('decision flip stales every affected P1 conclusion without owning downstream state', () => {
    const fixture = YAML.parse(fs.readFileSync(path.join(FIXTURE_ROOT, 'reconciliation-cases.yaml'), 'utf8')) as {
      cases: Array<{ result_kind: string; expected_after: string }>;
      downstream_mismatch_fields: string[];
    };
    const oldResults = fixture.cases.map((item, index) => ({
      result_id: `old-${index}`,
      kind: item.result_kind,
      status: 'current',
      input_revision: 1,
      source_fingerprint: 'sha256:dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd',
      decision_fingerprint: 'sha256:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee',
    }));
    const reconciled = reconcileP1DerivedResults(
      oldResults,
      2,
      'sha256:e7139f2fef7d7b3dbfcdb04931e729e50eac8f8df2b9dc6efa16f40eb5d21a25',
      'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    );
    assert(reconciled.every(result => result.status === 'stale' && result.superseded_by_revision === 2), '旧 P1 结论残留为 current');
    const downstream = { revision: 1, source_fingerprint: oldResults[0].source_fingerprint, artifact_sha256: 'sha256:old' };
    assert(downstreamRefNeedsRecompute(downstream, { revision: 2, source_fingerprint: 'sha256:new', artifact_sha256: 'sha256:new-artifact' }), '下游 mismatch 应自行重派生');
    assert(!reconciled.some(result => ['p2_ready_set', 'p3_closure'].includes(String(result.kind))), 'P1 不得生成下游状态');
  }));

  results.push(test('P1 checker accepts the common blueprint views without inventing a design lens', () => {
    assert(profileHasDesignLens('hmos-app') && !profileHasDesignLens('generic'), 'design lens 谓词');
    withTempProject((projectRoot, filePath) => {
      fs.writeFileSync(path.join(projectRoot, 'framework.config.json'), JSON.stringify({ project_profile: { name: 'generic' } }), 'utf8');
      const blueprint = validBlueprint();
      delete blueprint.app_lens;
      blueprint.providers = asRecords(blueprint.providers).filter(provider => provider.provider_id !== 'app-design-lens');
      fs.writeFileSync(filePath, YAML.stringify(blueprint), 'utf8');
      const result = checkCanonicalComponentBlueprint(projectRoot, 'ledger-app-blueprint');
      assert(!result.issues.some(issue => issue.path.includes('app_lens') || issue.message.includes('app-design-lens')), JSON.stringify(result.issues));
      assert(result.blueprint.app_lens === undefined, '通用蓝图保留真实适用的视角');
      const previousLens = { ...result.blueprint, app_lens: { module_boundaries: '已有说明', runtime_flow_trigger_assessment: {} } };
      const previousIssues = validateComponentBlueprint(previousLens, { projectRoot, canonicalPath: filePath });
      assert(!previousIssues.some(issue => issue.path.includes('app_lens') || issue.message.includes('app-design-lens')), JSON.stringify(previousIssues));
    });
  }));

  results.push(test('P1 release semantics fixture keeps whole-repo release gates delegated', () => {
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURE_ROOT, 'release-semantics.json'), 'utf8')) as {
      plan_name_contains: string;
      expected_version: string;
      require_unfinished_todos: boolean;
      required_delegation_phrases: string[];
      forbidden_p1_commands: string[];
    };
    const repoRoot = path.resolve(__dirname, '..', '..', '..');
    const plansDir = path.join(repoRoot, '.cursor', 'plans');
    const planName = fs.readdirSync(plansDir).find(name => name.includes(expected.plan_name_contains));
    assert(planName, 'P1 plan 未找到');
    const plan = fs.readFileSync(path.join(plansDir, planName), 'utf8');
    const tasks = fs.readFileSync(path.join(repoRoot, 'openspec', 'changes', 'archive', '2026-09-04-app-component-blueprint-and-reconciliation', 'tasks.md'), 'utf8');
    const releaseContract = `${plan}\n${tasks}`;
    assert(plan.includes(`version: ${expected.expected_version}`), 'P1 plan 窗口版本不符');
    assert(/status:\s*(pending|in_progress)|- \[ \] 6\.6/.test(releaseContract) === expected.require_unfinished_todos, 'P1 release 待办状态应与 m5/MG 批次收口事实一致');
    for (const phrase of expected.required_delegation_phrases) assert(releaseContract.includes(phrase), `缺 release 委托声明：${phrase}`);
    for (const command of expected.forbidden_p1_commands) {
      assert(releaseContract.includes(command), `委托命令未显式披露：${command}`);
    }
    assert(/6\.6[^\n]*整仓[\s\S]*?P1 不执行、不勾选、不宣称/.test(tasks), 'tasks 未冻结 release 边界');
  }));

  return results;
}
