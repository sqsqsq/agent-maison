import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  highestEvidenceSource,
  listUnitBothScopeItems,
  mappingCoversScope,
  mappingBackedByResolvableEvidence,
  dagsAllCharacterization,
  dagLinksScopeId,
  scopeHasResolvableEvidence,
  loadCoverageEvidence,
  resolveCoverageEvidencePath,
  type CoverageEvidenceFile,
} from '../../scripts/utils/coverage-evidence';
import { buildAcCoverageReport, writeAcCoverageReport } from '../../scripts/utils/ac-coverage-report';
import { validateCoverageEvidenceContent } from '../../scripts/utils/ut-artifact-validate';
import type { UnitCaseResult } from './ut-artifact-validate.unit.test';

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


export function runAll(): UnitCaseResult[] {
  const cases = [
    { name: 'evidence priority', fn: testPriority },
    { name: 'unit/both scope', fn: testUnitBothScope },
    { name: 'all-characterization only when every dag', fn: testDagsAllCharacterizationMixed },
    { name: 'mapping requires backing', fn: testMappingNotTrustedWithoutBacking },
    { name: 'DAG mapping requires declared source kind', fn: testDagMappingRequiresDeclaredSourceKind },
    { name: 'AC and BD prefixes do not cross-cover', fn: testAcAndBdPrefixesDoNotCrossCover },
    { name: 'ac coverage writer is semantic-idempotent', fn: testAcCoverageWriteIsSemanticIdempotent },
    { name: 'dag node linked_acceptance', fn: testDagNodeLevelLinkedAcceptance },
    { name: 'ac_coverage resolvable', fn: testAcCoverageResolvable },
    { name: 'mappings array may be empty file', fn: testMappingsCompleteRequiresRows },
    { name: 'validate roundtrip', fn: testValidateAndRoundtrip },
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
