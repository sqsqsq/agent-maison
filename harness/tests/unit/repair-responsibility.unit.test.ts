import { beginUnitCase } from '../utils/unit-cases';
import assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import { codingTestPreservation, compareExistingTestPreservation, resolveRepairResponsibility, repairResponsibilityContext, independentArtifactRepairs } from '../../scripts/utils/repair-responsibility';
import { clearFrameworkConfigCache } from '../../config';
import type { ExecutionScope } from '../../scripts/utils/execution-scope';
import { loadWorkflowSpec } from '../../workflow-loader';
import type { UnitCaseResult } from '../run-unit';

export function runAll(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];
  const check = (name: string, fn: () => void): void => { const endUnitCase = beginUnitCase(name);
                                                          if (!endUnitCase) return; try { fn(); results.push({ name, ok: true }); } catch (error) { results.push({ name, ok: false, error: String(error) }); } finally { endUnitCase(); } };
  const root = path.resolve(__dirname, '../../..');
  const workflow = loadWorkflowSpec(root, 'obligation-driven');
  const tests = `describe('old', () => { it('kept', 0, () => { expect(1).assertEqual(1); }); });`;
  check('P2 C an invalid test reference cannot expose an out-of-project original', () => {
    const result = codingTestPreservation({ projectRoot: root, feature: 'f', file: '../outside/src/ohosTest/private.ets' });
    assert(!result.preserved && result.beforeText === undefined && result.reason.includes('当前工程'));
  });
  check('finite test compatibility preserves real cases and assertions byte-for-byte', () => {
    assert(compareExistingTestPreservation('const data = { a: 1 };\n' + tests, 'const data = { a: 1, b: [] };\n' + tests).preserved);
    for (const after of [tests.replace('assertEqual(1)', 'assertEqual(2)'), tests.replace('kept', 'renamed'), tests + `\nit('new', 0, () => {});`, tests.replace('it(', 'it.skip('), '']) {
      assert(!compareExistingTestPreservation(tests, after).preserved, after);
    }
    assert(!compareExistingTestPreservation(undefined, tests).preserved);
  });
  check('fixture without assertions may change data but cannot acquire cases, assertions or skips', () => {
    const before = 'class Spy { value = { a: 1 }; }';
    assert(compareExistingTestPreservation(before, 'class Spy { value = { a: 1, b: [] }; }').preserved);
    for (const suffix of [`\nit('new', 0, () => {});`, '\nexpect(true).assertTrue();', `\nit.skip('skip', () => {});`]) assert(!compareExistingTestPreservation(before, before + suffix).preserved);
  });
  check('unknown file and missing verifier roles remain unknown', () => {
    const result = resolveRepairResponsibility({ frameworkRoot: root, workflow, target: { files: ['not-a-known-source.txt'] } });
    assert.equal(result.owner, null); assert.equal(result.roles.introducedBy, null); assert.equal(result.roles.verifier, null);
    assert.equal(result.action, 'unavailable');
  });
  check('verification does not choose the first available verification node', () => {
    const result = resolveRepairResponsibility({ frameworkRoot: root, workflow, target: { category: 'verification' } });
    assert.equal(result.owner, null); assert.equal(result.action, 'unavailable');
  });
  check('source ownership survives a queue without its owner', () => {
    const contracts = { projectRoot: root, feature: 'f', phaseOrder: ['review'], domains: [{ owner: 'ut', kind: 'source' as const, match: 'prefix' as const, path: 'app/tests', source: 'profile' }], diagnostics: [], unresolvedSourcePhases: [], protectedRoots: [] };
    const result = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts, target: { files: ['app/tests/a.ts'] } });
    assert.equal(result.owner, 'ut'); assert.equal(result.category, 'verification'); assert.equal(result.roles.verifier, 'ut');
    const finite = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts, target: { files: ['app/tests/a.ts'], compatibilityPreserved: true } });
    assert.equal(finite.owner, 'coding'); assert.equal(finite.category, 'coding'); assert.equal(finite.roles.verifier, 'ut'); assert.equal(finite.roles.introducedBy, null);
    assert.equal(finite.action, 'unavailable', 'producer knowledge alone cannot grant implementation or test writes');
  });
  check('work-unit authors repair code and tests in place while preserving independent verification responsibility', () => {
    const scope: ExecutionScope = { schema_version: '1.0', completion_target: 'feature', requested_results: ['implement and verify'],
      phase_chain: ['review'], reused_phases: [], unresolved: [], policy_fingerprint: 'a'.repeat(64), obligations: [
        { id: 'implementation', kind: 'implementation', owner_phase: 'coding', applicability: 'required', reason: 'approved implementation', basis: [] },
        { id: 'unit', kind: 'unit-evidence', owner_phase: 'ut', applicability: 'required', reason: 'approved tests', basis: [] },
      ] };
    const contracts = { projectRoot: root, feature: 'f', phaseOrder: ['review'], executionRole: 'author' as const,
      domains: [{ owner: 'coding', kind: 'source' as const, match: 'prefix' as const, path: 'app/src', source: 'bound module' },
        { owner: 'ut', kind: 'source' as const, match: 'prefix' as const, path: 'app/tests', source: 'profile' }],
      diagnostics: [], unresolvedSourcePhases: [], protectedRoots: [] };
    for (const currentPhase of ['coding', 'ut', 'review']) {
      const result = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts, executionScope: scope, currentPhase,
        target: { files: ['app/tests/a.ts'] } });
      assert.equal(result.action, 'current');
      assert.equal(result.roles.verifier, 'ut');
      assert(result.reason.includes('独立核验'));
    }
    const denied = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts, executionScope: scope, currentPhase: 'ut',
      target: { files: ['framework/runtime.ts'] } });
    assert.equal(denied.action, 'unavailable');
    const shared = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts, executionScope: scope, currentPhase: 'ut',
      target: { files: ['app/src/A.ts'], designAuthority: true } });
    assert.equal(shared.action, 'design');
    const candidate = 'doc/features/f/acceptance.yaml';
    const withCandidate = { ...contracts, domains: [...contracts.domains,
      { owner: 'spec', kind: 'artifact' as const, match: 'exact' as const, path: candidate, source: 'declared local candidate' }] };
    const authority = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts: withCandidate, executionScope: scope,
      target: { files: [candidate], owner: 'external', designAuthority: true } });
    assert.equal(authority.action, 'design'); assert.equal(authority.owner, 'external');
    assert.equal(authority.roles.legalModifier, 'external', 'a candidate file cannot replace the real canonical authority cause');
    const local = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts: withCandidate, executionScope: scope,
      target: { files: [candidate] } });
    assert.equal(local.action, 'current'); assert.equal(local.owner, 'spec', 'ordinary local candidate repairs keep their existing producer');
    const verifier = resolveRepairResponsibility({ frameworkRoot: root, workflow, contracts, executionScope: scope,
      executionRole: 'verifier', currentPhase: 'review', target: { files: ['app/src/A.ts'] } });
    assert.equal(verifier.action, 'current');
    assert(verifier.reason.includes('当前工作单元作者'), 'diagnostic responsibility cannot give the observing verifier a product write grant');
    const ordinary = { ...contracts, unrestrictedDelivery: { requirementsRoot: 'doc/features', currentRequirement: 'doc/features/f' },
      immutableInputPaths: ['reference/original.json', 'shared/verified.json'] };
    for (const [file, expected] of [['shared/value.data', 'current'], ['shared/verified.json', 'unavailable'],
      ['reference/original.json', 'unavailable'], ['framework/runtime.ts', 'unavailable'], ['doc/features/other/note.md', 'unavailable']]) {
      const recovery = resolveRepairResponsibility({ frameworkRoot: root, projectRoot: root, feature: 'f', workflow,
        contracts: ordinary, executionScope: scope, currentPhase: 'review', target: { files: [file] } });
      assert.equal(recovery.action, expected, file);
    }
  });
  check('4c8 review recheck uses artifact responsibility while retaining its real independent findings', () => {
    const fixture = require('../utils/existing-goal-delivery-fixture') as typeof import('../utils/existing-goal-delivery-fixture');
    const { featureFilePath } = require('../../config') as typeof import('../../config');
    const { resolveCurrentDisposition } = require('../../scripts/utils/check-disposition') as typeof import('../../scripts/utils/check-disposition');
    const host = fixture.setupGoalRuntimeHost('codex').root;
    try {
      const report = featureFilePath(host, fixture.FEATURE, 'review/review-report.md');
      fs.mkdirSync(path.dirname(report), { recursive: true }); fs.writeFileSync(report, '# Current original independent report\n');
      const authority = repairResponsibilityContext({ projectRoot: host, frameworkRoot: root, feature: fixture.FEATURE, workflow });
      const base = { phase: 'review', source_phase: 'review', action: 'repair' as const, severity: 'BLOCKER' as const,
        affects: 'completion' as const, detail: 'actual original check feedback' };
      const recheck = (problem: typeof base & { id: string; files: string[] }) => independentArtifactRepairs({ ...authority,
        currentDisposition: resolveCurrentDisposition({ endpoint: 'feature-completion', phases: [], additionalProblems: [problem] }), recheckFamilies: ['review'] });
      assert.equal(recheck({ ...base, id: 'component_asset_projection', files: [featureFilePath(host, fixture.FEATURE, 'contracts.yaml')] }).length, 0,
        'a raw contract mapping error found by review stays with its actual mapping writer');
      assert(recheck({ ...base, id: 'review_report_format', files: [report] }).some(task => task.owner === 'review'), 'the reviewer still repairs its own report');
      assert(recheck({ ...base, id: 'open_finding:CR-real', files: [fixture.PRODUCT_FILE] }).some(task => task.owner === 'review'),
        'a real independent product finding still receives reassessment after its inputs change');
    } finally { fs.rmSync(host, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  });
  return results;
}
