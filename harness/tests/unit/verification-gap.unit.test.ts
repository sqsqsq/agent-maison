import { beginUnitCase } from '../utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { executeCheck } from '../../scripts/utils/check-execution';
import { isRequiredCheckGap, withDispositionTableForTest } from '../../scripts/utils/check-disposition';
import { resolveVerdictFromChecks } from '../../scripts/utils/report-generator';
import { classifyFailureKind } from '../../scripts/utils/goal-failure-classifier';
import { profileCodingHost } from '../../../profiles/hmos-app/harness/coding-host-rules';
import { scanNamedBusinessHandler } from '../../scripts/utils/named-handler';
import { clearFrameworkConfigCache } from '../../config';
import type { CheckContext, CheckResult } from '../../scripts/utils/types';
import type { UnitCaseResult } from '../run-unit';
import catalogChecker from '../../scripts/check-catalog';
import glossaryChecker from '../../scripts/check-glossary';
import * as catalogParser from '../../scripts/utils/catalog-parser';
import * as glossaryParser from '../../scripts/utils/glossary-parser';

const ROOT = path.resolve(__dirname, '../../..');
const pass: CheckResult = { id: 'product_checked', category: 'structure', description: '真实检查已有结论', severity: 'BLOCKER', status: 'PASS', details: '已检查' };
const context = (phase: string, severity: 'BLOCKER' | 'MAJOR' | 'MINOR' = 'BLOCKER') => ({ phaseRule: {
  structure_checks: { checker_execution: { severity } }, traceability_checks: {}, semantic_checks: {},
} } as unknown as CheckContext);
const gap = (phase: string, error: Error = new Error('checker unavailable')) => executeCheck(context(phase), () => { throw error; }, 'checker_execution');

const cases: Array<{ name: string; run: () => void | Promise<void> }> = [{
  name: '1804 catalog and glossary exceptions retain original severity while loader failures retain their original error',
  async run() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'global-execution-gap-'));
    const originalCatalog = catalogParser.loadCatalog, originalGlossary = glossaryParser.loadGlossary;
    const replace = (object: object, key: string, value: unknown) => { (object as Record<string, unknown>)[key] = value; };
    const ctx = { ...context('catalog'), projectRoot: root, frameworkRoot: ROOT, harnessRoot: path.join(ROOT, 'harness'),
      resolvedProfile: { name: 'generic', profileDir: path.join(ROOT, 'profiles/generic') } } as unknown as CheckContext;
    try {
      const loading = await catalogChecker.check(ctx);
      assert(loading.some(check => check.id === 'catalog_file_exists' && check.status === 'FAIL' && !check.failure_kind));
      const module = { layer: 'feature', format: 'HAR', one_liner: 'plain responsibility', responsibilities: [], typical_business_terms: [],
        easily_confused_with: [], key_exports: [], entry_file: 'missing.ts', get name(): string { throw new TypeError('catalog name helper crashed'); },
        get NOT_responsible_for(): string[] { throw new Error('catalog nonblocking helper crashed'); } };
      replace(catalogParser, 'loadCatalog', () => ({ ok: true, catalog: { schema_version: '1.0', modules: [module] } }));
      const catalogChecks = await catalogChecker.check(ctx);
      const required = catalogChecks.find(check => check.id === 'name_unique')!;
      assert.equal(required.severity, 'BLOCKER'); assert.equal(required.status, 'SKIP'); assert.equal(required.failure_kind, 'framework_bug');
      assert.equal(resolveVerdictFromChecks([required]), 'INCOMPLETE');
      const major = catalogChecks.find(check => check.id === 'not_responsible_for_min_count')!;
      assert.equal(major.severity, 'MAJOR'); assert.equal(major.failure_kind, 'framework_bug');
      assert.equal(resolveVerdictFromChecks([major]), 'PASS', 'an optional MAJOR exception must not become a required blocker');
      replace(catalogParser, 'loadCatalog', () => ({ ok: true, catalog: { schema_version: '1.0', modules: [] } }));
      replace(glossaryParser, 'loadGlossary', () => ({ ok: true, glossary: { schema_version: '1.0', terms: [{ get term(): string { throw new TypeError('glossary term helper crashed'); }, aliases: [], easily_confused_with: [] }] } }));
      const glossaryChecks = await glossaryChecker.check({ ...ctx, phase: 'glossary' });
      const term = glossaryChecks.find(check => check.id === 'term_required_fields')!;
      assert.equal(term.severity, 'BLOCKER'); assert.equal(term.status, 'SKIP'); assert.equal(term.failure_kind, 'framework_bug');
      assert.equal(resolveVerdictFromChecks([term]), 'INCOMPLETE');
    } finally { replace(catalogParser, 'loadCatalog', originalCatalog); replace(glossaryParser, 'loadGlossary', originalGlossary); fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: '7d9 optional and confirmed not-applicable checks do not become required, mixed real FAIL survives',
  run: () => {
    const optional = executeCheck(context('testing', 'MINOR'), () => { throw new TypeError('optional advisory'); }, 'checker_execution');
    assert.equal(resolveVerdictFromChecks([pass, ...optional]), 'PASS');
    assert.equal(resolveVerdictFromChecks([pass, { ...gap('testing')[0], structured: { applicability: 'not_applicable' } }]), 'PASS');
    withDispositionTableForTest([{ match: { id: 'checker_execution' }, protects: 'ledger_shape', basis: 'test', consequence: 'disclosure' }], () => {
      assert.equal(resolveVerdictFromChecks([pass, ...gap('coding')]), 'PASS');
      assert(!isRequiredCheckGap(gap('coding')[0]));
    });
    const realFailure: CheckResult = { ...pass, id: 'real_product_failure', status: 'FAIL' };
    const checks = executeCheck(context('coding'), () => [realFailure], realFailure.id).concat(gap('coding'));
    assert.equal(checks[0].status, 'FAIL'); assert.equal(resolveVerdictFromChecks(checks), 'FAIL');
  },
}, {
  name: '7d9 only classified execution gaps become incomplete; unclassified SKIP preserves PASS and real FAIL',
  run: () => {
    const ordinary: CheckResult = { ...pass, status: 'SKIP', id: 'missing_artifact' };
    assert.equal(resolveVerdictFromChecks([ordinary]), 'PASS');
    assert.equal(resolveVerdictFromChecks([ordinary, ...gap('ut')]), 'INCOMPLETE');
    assert.equal(resolveVerdictFromChecks([{ ...ordinary, blocking_class: 'externalBlocked', failure_kind: 'device_blocked' }]), 'INCOMPLETE');
    assert.equal(resolveVerdictFromChecks([{ ...ordinary, blocking_class: 'externalBlocked', failure_kind: 'capability_missing' }]), 'INCOMPLETE');
    assert.equal(classifyFailureKind({ verdict: 'INCOMPLETE', blockers: [], blocking_skips: [{ id: ordinary.id }, { id: 'checker_execution', blocking_class: 'framework_internal' }] }), 'framework_bug');
    assert.equal(resolveVerdictFromChecks([ordinary, { ...pass, status: 'FAIL' }, ...gap('ut')]), 'FAIL');
  },
}, {
  name: '7d9 profile rule not declared is inapplicable, while an active HAR export obligation still fails on missing implementation',
  run: () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'check-applicability-'));
    try {
      const ctx = { projectRoot: root, frameworkRoot: ROOT, feature: 'lib', phase: 'coding',
        featureSpec: { feature: 'lib', contracts: { modules: [{ name: 'library', format: 'HAR', layer: 'src', package_path: 'src/library' }], files: [] } },
        phaseRule: { structure_checks: {}, traceability_checks: {}, semantic_checks: {} },
        resolvedProfile: { name: 'hmos-app', profileDir: path.join(ROOT, 'profiles/hmos-app') },
      } as unknown as CheckContext;
      const omitted = profileCodingHost.runStructureChecks(ctx, []).find(check => check.id === 'har_index_export')!;
      assert.equal(omitted.status, 'SKIP'); assert.equal(isRequiredCheckGap(omitted), false);
      ctx.phaseRule.structure_checks.har_index_export = { description: 'HAR has a real export entry', severity: 'BLOCKER' };
      const required = profileCodingHost.runStructureChecks(ctx, []).find(check => check.id === 'har_index_export')!;
      assert.equal(required.status, 'FAIL'); assert.equal((required.structured as { applicability?: string } | undefined)?.applicability, undefined);
    } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  },
}, {
  name: '7d9 omitted optional profile scanner is inapplicable, but a provided broken scanner remains a required execution gap',
  run: () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scanner-applicability-'));
    try {
      const ctx = { ...context('coding'), featureSpec: { feature: 'demo', useCases: { schema_version: '1', feature: 'demo', use_cases: [] } },
        resolvedProfile: { profileDir: root } } as unknown as CheckContext;
      assert.equal(scanNamedBusinessHandler(ctx).structured?.applicability, 'not_applicable');
      fs.mkdirSync(path.join(root, 'harness'));
      fs.writeFileSync(path.join(root, 'harness/named-handler.js'), 'throw new Error("provided scanner is broken");\n');
      const checks = executeCheck(ctx, () => { scanNamedBusinessHandler(ctx); return [pass]; }, 'named_business_handler');
      assert.equal(checks[0].status, 'SKIP'); assert.equal(checks[0].failure_kind, 'framework_bug');
      assert.equal(isRequiredCheckGap(checks[0]), true); assert(checks[0].details.includes('provided scanner is broken'));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  },
}];

export function getCases() { return cases; }
export async function runAll() {
  const results: UnitCaseResult[] = [];
  for (const item of cases) {
    const endUnitCase = beginUnitCase(item.name);
    if (!endUnitCase) continue;
    try { await item.run(); results.push({ name: item.name, ok: true }); }
    catch (error) { results.push({ name: item.name, ok: false, error: (error as Error).stack ?? String(error) }); }
    finally {  endUnitCase(); }
  }
  return results;
}
