import { beginUnitCase, discoveryResult } from '../utils/unit-cases';
// ============================================================================
// skill-contract.unit.test.ts — capability contract parsing and static graph gate
// ============================================================================

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { validateLiteSchema } from '../../scripts/utils/lite-json-schema';
import { loadWorkflowSpec } from '../../workflow-loader';
import { checkContractConsistency, validateContractConsistency } from '../../scripts/check-contract-consistency';
import {
  assuranceSatisfies,
  loadArtifactInventory,
  loadFeatureContracts,
  loadSkillContract,
} from '../../scripts/utils/skill-contract';

export interface UnitCaseResult { name: string; ok: boolean; error?: string; }
interface Case { name: string; run: () => void; }
const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');

function assert(condition: boolean, message: string): void { if (!condition) throw new Error(message); }
function expectThrow(fn: () => void, includes: string): void {
  let message = '';
  try { fn(); } catch (error) { message = (error as Error).message; }
  assert(message.includes(includes), `expected ${includes}, got ${message}`);
}
function writeContract(source: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-contract-'));
  const file = path.join(dir, 'contract.yaml');
  fs.writeFileSync(file, source, 'utf8');
  return file;
}

const prefix = [
  'schema_version: "1.0"',
  'skill: fixture',
  'skill_doc: SKILL.md',
  'phases:',
  '  fixture:',
  '    tracks: [full]',
  '    inputs:',
  '      - id: plan',
  '        sources: [{ kind: artifact, artifact: plan@1 }]',
  '    capabilities:',
  '      - id: capability_fixture',
  '        axis: functional',
  '        inputs: [plan]',
  '        tracks: [full]',
  '        on_missing: fail',
  '    produces: []',
  '    verifies: { check: check-fixture.ts }',
];

const cases: Case[] = [
  {
    name: 'artifact inventory registers narrative artifacts and schemas',
    run: () => {
      const ids = new Set(loadArtifactInventory(FRAMEWORK_ROOT).artifacts.map((artifact) => artifact.id));
      for (const required of ['use-cases@1', 'contracts@1', 'acceptance@1', 'review-report@1', 'test-plan@1']) {
        assert(ids.has(required), `missing ${required}`);
      }
    },
  },
  {
    name: 'workflow feature phases rather than a fixed skill count define coverage',
    run: () => {
      const contracts = loadFeatureContracts(FRAMEWORK_ROOT);
      const phases = contracts.flatMap((contract) => Object.keys(contract.phases));
      assert(['coding', 'review', 'ut', 'testing'].every(phase => phases.includes(phase)), 'current capability coverage missing');
      assert(['spec', 'plan', 'change', 'exit'].every(phase => !phases.includes(phase)), 'retired phases must not be registered');
      const source = fs.readFileSync(path.resolve(FRAMEWORK_ROOT, 'harness/scripts/utils/skill-contract.ts'), 'utf8');
      assert(source.includes('listWorkflowPhases'), 'coverage must derive workflow phases');
      assert(!source.includes('enumerateTierCombinations'), 'tier enumeration must be removed');
    },
  },
  {
    name: 'legacy tiers/when/depth_field are rejected by the loader',
    run: () => {
      const file = writeContract([...prefix, '    tiers: {}'].join('\n'));
      expectThrow(() => loadSkillContract(file), '含未知字段 tiers');
    },
  },
  {
    name: 'capability input references and provider ids fail closed',
    run: () => {
      const unknownInput = writeContract(prefix.join('\n').replace('inputs: [plan]', 'inputs: [unknown]'));
      expectThrow(() => loadSkillContract(unknownInput), '引用未知 input');
      const unknownProvider = writeContract(prefix.join('\n').replace('artifact: plan@1', 'provider_id: derive.not-registered').replace('{ kind: artifact, provider_id:', '{ kind: derive, provider_id:'));
      expectThrow(() => loadSkillContract(unknownProvider), 'provider_id 未注册');
    },
  },
  {
    name: 'assurance order is global and blocked never satisfies a floor',
    run: () => {
      assert(assuranceSatisfies('full', 'full'), 'full >= full');
      assert(assuranceSatisfies('full', 'degraded'), 'full >= degraded');
      assert(assuranceSatisfies('degraded', 'degraded'), 'degraded >= degraded');
      assert(!assuranceSatisfies('degraded', 'full'), 'degraded < full');
      assert(!assuranceSatisfies('blocked', 'degraded'), 'blocked cannot satisfy degraded');
    },
  },
  {
    name: 'explicit artifact inputs need a registered schema without a stage producer',
    run: () => {
      const workflow = loadWorkflowSpec(FRAMEWORK_ROOT, 'spec-driven');
      const contracts = loadFeatureContracts(FRAMEWORK_ROOT);
      const testing = contracts.find((contract) => contract.skill === 'device-testing')!;
      const source = testing.phases.testing.inputs.find((input) => input.id === 'test_plan')!.sources[0];
      if (source.kind !== 'artifact') throw new Error('fixture assumption');
      source.artifact = 'orphan@1';
      const registered = new Set(loadArtifactInventory(FRAMEWORK_ROOT).artifacts.map(artifact => artifact.id));
      const issues = validateContractConsistency(FRAMEWORK_ROOT, workflow, contracts, registered);
      assert(issues.some(issue => issue.code === 'unregistered_artifact' && issue.message.includes('orphan@1')), JSON.stringify(issues));
      registered.add('orphan@1');
      assert(!validateContractConsistency(FRAMEWORK_ROOT, workflow, contracts, registered)
        .some(issue => issue.message.includes('orphan@1')), 'a declared input may be supplied explicitly');
    },
  },
  {
    name: 'production capability contracts pass the static declaration gate',
    run: () => {
      const issues = checkContractConsistency(FRAMEWORK_ROOT);
      assert(issues.length === 0, issues.map((issue) => `${issue.code}: ${issue.message}`).join('\n'));
    },
  },
];

cases.push({
  name: 'contract 1.1 schema and parser agree on obligation/base/enhancement and version boundaries',
  run: () => {
    const modern = prefix.join('\n').replace('schema_version: "1.0"', 'schema_version: "1.1"').replace(/^.*tracks:.*\n/gm, '').replace('        on_missing: fail', '        obligation_kinds: [design-context]\n        on_missing: fail');
    const file = writeContract(modern);
    const schema = YAML.parse(fs.readFileSync(path.join(FRAMEWORK_ROOT, 'specs/skill-contract-schema.yaml'), 'utf8'));
    assert(validateLiteSchema(YAML.parse(modern), schema).length === 0, '1.1 schema rejected');
    assert(loadSkillContract(file).schema_version === '1.1', '1.1 parser rejected');
    for (const text of [
      modern.replace('        obligation_kinds: [design-context]\n', ''),
      modern.replace('obligation_kinds: [design-context]', 'input_role: base').replace('on_missing: fail', 'on_missing: prune'),
      modern.replace('schema_version: "1.1"', 'schema_version: "1.0"'),
      modern.replace('    inputs:', '    tracks: [full]\n    inputs:'),
    ]) {
      fs.writeFileSync(file, text);
      let rejected = false; try { loadSkillContract(file); } catch { rejected = true; }
      assert(rejected && validateLiteSchema(YAML.parse(text), schema).length > 0, 'schema/parser failed to reject invalid combination');
    }
  },
});

export function runAll(): UnitCaseResult[] {
  return cases.map((testCase) => {
    const endUnitCase = beginUnitCase(testCase.name);
    if (!endUnitCase) return discoveryResult(testCase.name);
    try { testCase.run(); return { name: testCase.name, ok: true }; }
    catch (error) { return { name: testCase.name, ok: false, error: (error as Error).message }; } finally { endUnitCase(); }
  });
}
