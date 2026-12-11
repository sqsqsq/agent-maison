import { runUnitCasesAsync } from '../utils/unit-cases';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { execFileSync } from 'child_process';
import { readBoundInput, resolveCapabilityInputs, resolveRequestInputs, type InputBinding, type PhaseInputContext } from '../../scripts/utils/capability-resolution';
import { REAL_CHAIN_PNG_EXISTING_BYTES } from '../utils/real-chain-host';
import { loadFeatureContracts, loadArtifactInventory } from '../../scripts/utils/skill-contract';
import { validateContractConsistency } from '../../scripts/check-contract-consistency';
import { loadWorkflowSpec } from '../../workflow-loader';
import { stableStringify } from '../../scripts/utils/evidence-bytes';
import {
  assertCapabilityConsumption,
  capabilityResolutionChecks,
  resolveCapabilityReport,
  type CapabilityResolutionReport,
} from '../../scripts/utils/capability-resolution';

import type { CheckResult } from '../../scripts/utils/types';
import { prepareExplicitRequest, resolveCapabilityResolutionEntryInput } from '../../scripts/utils/capability-resolution-entry-input';
import { applyCapabilityResolutionProjection, deriveSummaryVerdictLattice } from '../../scripts/utils/quality-axes';
import { normalizeDeviceTestCases } from '../../scripts/utils/device-test-case-kernel';

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
function assert(condition: unknown, message: string): void { if (!condition) throw new Error(message); }
function expectThrow(fn: () => void, text: string): void { let actual = ''; try { fn(); } catch (error) { actual = (error as Error).message; } assert(actual.includes(text), `expected ${text}, got ${actual}`); }
function write(root: string, rel: string, text = 'fixture\n'): void { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); }
async function project(run: (root: string) => void | Promise<void>): Promise<void> { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-degradation-')); write(root, 'framework.config.json', JSON.stringify({ active_workflow: 'spec-driven' })); try { fs.mkdirSync(path.join(root, 'doc', 'features'), { recursive: true }); await run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); } }
interface TestCase { name: string; run: () => void | Promise<void> }

const fallbackAndInvalidCases: TestCase[] = [
  {
    name: 'ordered derive fallback retains absent artifact attempt and normalizes adhoc cases with the shared kernel',
    run: () => project(async (root) => {
      const adhocCases = 'open home -> tap login';
      const report = resolveCapabilityReport({ frameworkRoot: FRAMEWORK_ROOT, projectRoot: root, feature: 'demo', phase: 'testing', track: 'full', adhocCases });
      const cases = report.capabilities.find((capability) => capability.id === 'capability_testing_cases')!;
      const input = cases.inputs.find((candidate) => candidate.id === 'cases')!;
      const normalized = normalizeDeviceTestCases({ mode: 'adhoc', natural_language: adhocCases });
      const fingerprint = crypto.createHash('sha256').update(JSON.stringify(normalized.cases), 'utf8').digest('hex').slice(0, 16);
      assert(cases.state === 'resolved', cases.state);
      assert(input.selected_source === 'derive.adhoc-cases', input.selected_source ?? 'null');
      assert(input.attempts.length === 2 && input.attempts[0].state === 'absent' && input.attempts[1].state === 'resolved', JSON.stringify(input.attempts));
      assert(input.attempts[1].detail === `adhoc_cases:${fingerprint}`, JSON.stringify(input.attempts[1]));
    }),
  },
  {
    name: 'degenerate explicit adhoc input remains absent and cannot lift a core capability',
    run: () => project(async (root) => {
      for (const adhocCases of ['give the card page a bank filter', '->;→']) {
        const report = resolveCapabilityReport({
          frameworkRoot: FRAMEWORK_ROOT,
          projectRoot: root,
          feature: 'demo',
          phase: 'testing',
          track: 'full',
          adhocCases,
        });
        const casesCapability = report.capabilities.find((capability) => capability.id === 'capability_testing_cases')!;
        const casesInput = casesCapability.inputs.find((input) => input.id === 'cases')!;
        assert(casesInput.state === 'absent', JSON.stringify(casesInput));
        assert(casesInput.attempts[1]?.state === 'absent', JSON.stringify(casesInput.attempts));
        assert(casesCapability.state === 'blocked' && report.assurance === 'blocked', JSON.stringify(report));
      }
    }),
  },
  {
    name: 'invalid authoritative artifact terminates resolution and blocks capability without fallback',
    run: () => project(async (root) => {
      fs.mkdirSync(path.join(root, 'doc', 'features', 'demo', 'acceptance.yaml'), { recursive: true });
      const report = resolveCapabilityReport({ frameworkRoot: FRAMEWORK_ROOT, projectRoot: root, feature: 'demo', phase: 'ut', track: 'full' });
      const core = report.capabilities.find((capability) => capability.id === 'capability_ut_core_context')!;
      const acceptance = core.inputs.find((input) => input.id === 'acceptance')!;
      assert(core.state === 'blocked', core.state);
      assert(acceptance.state === 'invalid' && acceptance.attempts.length === 1, JSON.stringify(acceptance));
    }),
  },
];
const cases: TestCase[] = [...fallbackAndInvalidCases,
  {
    name: 'missing core artifact blocks, records absent high-priority attempt, and cannot satisfy a floor',
    run: () => project(async (root) => {
      const report = resolveCapabilityReport({ frameworkRoot: FRAMEWORK_ROOT, projectRoot: root, feature: 'demo', phase: 'ut', track: 'full' });
      assert(report.assurance === 'blocked', `assurance=${report.assurance}`);
      const core = report.capabilities.find((capability) => capability.id === 'capability_ut_core_context')!;
      assert(core.state === 'blocked', core.state);
      const acceptance = core.inputs.find((input) => input.id === 'acceptance')!;
      assert(acceptance.state === 'absent', acceptance.state);
      assert(acceptance.attempts[0].dependencies.some((entry) => !entry.exists), 'missing artifact path must be fingerprinted');
      assert(acceptance.attempts[0].upstream_producer === undefined, JSON.stringify(acceptance.attempts[0]));
    }),
  },
  {
    name: 'all resolved capability inputs mechanically project full and obey strict consumption bijection',
    run: () => project(async (root) => {
      write(root, 'doc/features/demo/acceptance.yaml');
      write(root, 'doc/features/demo/plan/plan.md');
      write(root, 'doc/features/demo/contracts.yaml');
      write(root, 'doc/features/demo/use-cases.yaml');
      write(root, 'doc/module-catalog.yaml');
      const report = resolveCapabilityReport({ frameworkRoot: FRAMEWORK_ROOT, projectRoot: root, feature: 'demo', phase: 'ut', track: 'full' });
      assert(report.assurance === 'full', `assurance=${report.assurance}`);
      const checks = capabilityResolutionChecks(report);
      assertCapabilityConsumption(report, checks);
      expectThrow(() => assertCapabilityConsumption(report, checks.slice(1)), 'expected CheckResult=1');
      expectThrow(() => assertCapabilityConsumption(report, [...checks, checks[0]]), 'actual=2');      const nonResolved: CapabilityResolutionReport = {
        ...report,
        capabilities: [{ ...report.capabilities[0], state: 'pruned', on_missing: 'prune' }],
        assurance: 'degraded',
      };
      assert(capabilityResolutionChecks(nonResolved).length === 0, 'pruned capability must not emit CheckResult');
      expectThrow(() => assertCapabilityConsumption(nonResolved, [{ ...checks[0], id: nonResolved.capabilities[0].id }]), 'expected CheckResult=0');
    }),
  },
  {
    name: 'pruned leaves quality axes and completion projections unchanged while blocked remains non-closable',
    run: () => project(async (root) => {
      const base = resolveCapabilityReport({ frameworkRoot: FRAMEWORK_ROOT, projectRoot: root, feature: 'demo', phase: 'ut', track: 'full' });
      const checks: CheckResult[] = [{ id: 'ut_dag_exists', category: 'structure', description: 'd', severity: 'BLOCKER', status: 'PASS', details: '' }];
      const opts = { phase: 'ut', visualApplicable: false, assetApplicable: false } as const;
      const direct = deriveSummaryVerdictLattice(checks, opts);
      for (const axis of ['functional', 'evidence', 'visual', 'asset'] as const) {
        const pruned: CapabilityResolutionReport = {
          ...base,
          capabilities: [{ ...base.capabilities[0], id: `capability_pruned_${axis}`, axis, active: true, state: 'pruned', on_missing: 'prune', inputs: [] }],
          assurance: 'degraded',
        };
        const lattice = deriveSummaryVerdictLattice(checks, opts, pruned);
        assert(lattice.projected_verdict === direct.projected_verdict, `${axis}: projected=${lattice.projected_verdict}`);
        assert(lattice.release_readiness === direct.release_readiness, `${axis}: release=${lattice.release_readiness}`);
        assert(lattice.completion_status === direct.completion_status, `${axis}: completion=${lattice.completion_status}`);
        assert(JSON.stringify(lattice.quality_axes) === JSON.stringify(direct.quality_axes), `${axis}: axes changed`);
      }
      const blocked: CapabilityResolutionReport = {
        ...base,
        capabilities: [{ ...base.capabilities[0], id: 'capability_blocked_visual', axis: 'visual', active: true, state: 'blocked', on_missing: 'fail', inputs: [] }],
        assurance: 'blocked',
      };
      const lattice = deriveSummaryVerdictLattice(checks, opts, blocked);
      assert(lattice.projected_verdict === 'INCOMPLETE', lattice.projected_verdict);
      assert(lattice.release_readiness === 'BLOCKED', lattice.release_readiness);
      const directAxes = deriveSummaryVerdictLattice(checks, opts);
      applyCapabilityResolutionProjection(directAxes.quality_axes, blocked, 'ut');
      assert(directAxes.quality_axes.visual.resolution?.owner === 'agent', 'blocked must route agent');
    }),
  },
];

function modernFixture(root: string, artifact = 'contracts@1', policy = 'fail'): { framework: string; context: PhaseInputContext; resolve: (context?: PhaseInputContext) => ReturnType<typeof resolveCapabilityInputs> } {
  const framework = path.join(root, 'maison');
  for (const relative of ['skills/feature', 'workflows', 'specs/artifact-schemas']) {
    fs.cpSync(path.join(FRAMEWORK_ROOT, relative), path.join(framework, relative), { recursive: true });
  }
  write(root, 'framework.config.json', JSON.stringify({ active_workflow: 'spec-driven', paths: { features_dir: 'doc/features' }, project_profile: { name: 'generic' } }));
  write(framework, 'skills/feature/code-review/contract.yaml', YAML.stringify({
    schema_version: '1.1', skill: 'code-review', skill_doc: 'SKILL.md', phases: { review: {
      inputs: [{ id: 'payload', sources: [{ kind: 'artifact', artifact }] }],
      capabilities: [{ id: 'capability_review_payload', axis: 'functional', inputs: ['payload'], obligation_kinds: ['review-context'], on_missing: policy }],
      produces: [{ artifact: 'review-report@1' }], verifies: { check: 'check-review.ts' },
    } },
  }));
  const context: PhaseInputContext = { schema_version: '1.1', subject: { feature: 'demo' }, obligations: { 'review-context': 'required' }, required_outputs: [] };
  return { framework, context, resolve: (inputContext = context) => resolveCapabilityInputs({ frameworkRoot: framework, projectRoot: root, feature: 'demo', phase: 'review', track: 'full', inputContext }) };
}

cases.push(
  {
    name: 'derive.codebase points to bound source and binary originals, rejecting a changed bound path',
    run: () => project(root => {
      const fixture = modernFixture(root);
      const contractFile = path.join(fixture.framework, 'skills/feature/code-review/contract.yaml');
      const contract = YAML.parse(fs.readFileSync(contractFile, 'utf8'));
      contract.phases.review.inputs = [{ id: 'payload', sources: [{ kind: 'derive', provider_id: 'derive.codebase' }] }];
      fs.writeFileSync(contractFile, YAML.stringify(contract));
      // plan 14771034 §3/§8.1：合成 PNG（tEXt 塞宿主统计的 `$\``/`$'`/`$&`/`$$`）与宿主 `$$` 源码行同进一次解析。
      const png = REAL_CHAIN_PNG_EXISTING_BYTES;
      const source = '.bindSheet($$this.sheetVisible, this.openCardSheet(), {\n';
      fs.mkdirSync(path.join(root, 'src'), { recursive: true });
      fs.writeFileSync(path.join(root, 'src/logo.png'), png);
      write(root, 'src/Page.ets', source);
      const resolution = resolveCapabilityInputs({ frameworkRoot: fixture.framework, projectRoot: root, feature: 'demo', phase: 'review', track: 'full', testTargets: ['src/logo.png', 'src/Page.ets'], inputContext: fixture.context });
      const payload = resolution.inputs!.values.payload;
      assert(payload.state === 'resolved', JSON.stringify(payload));
      const sha = crypto.createHash('sha256').update(png).digest('hex');
      assert(JSON.stringify(payload.state === 'resolved' && payload.value) === JSON.stringify([
        { path: 'src/Page.ets', content: source },
        { path: 'src/logo.png', sha256: sha, binary: true },
      ]), JSON.stringify(payload));
      write(root, 'src/Page.ets', 'different current bytes');
      if (payload.state !== 'resolved') throw new Error('expected bound source');
      expectThrow(() => readBoundInput({ projectRoot: root, frameworkRoot: fixture.framework, feature: 'demo', phase: 'review', track: 'full',
        inputContext: fixture.context }, payload.binding), 'stale');
    }),
  },
  {
    name: 'composable inputs: invalid content stops fallback and required obligation cannot prune',
    run: () => project(root => {
      const fixture = modernFixture(root, 'acceptance@1', 'prune');
      assert(fixture.resolve().report.assurance === 'blocked', 'required missing input was pruned');
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: not-an-array');
      const result = fixture.resolve();
      assert(result.inputs!.values.payload.state === 'invalid', JSON.stringify(result));
      assert(result.report.assurance === 'blocked', 'invalid was pruned');
      const inactive = fixture.resolve({ ...fixture.context, obligations: { 'review-context': 'not_applicable' } });
      assert(inactive.report.capabilities[0].inputs.length === 0, 'N/A read sources');
      const unknown = fixture.resolve({ ...fixture.context, obligations: {} });
      assert(unknown.report.assurance === 'blocked', 'unknown became N/A');
    }),
  },
  {
    name: 'composable inputs: explicit invalidation and stale scope binding reject older valid content',
    run: () => project(root => {
      const fixture = modernFixture(root, 'acceptance@1');
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []');
      const first = fixture.resolve();
      const binding = first.report.capabilities[0].inputs[0].binding!;
      const stale = fixture.resolve({ ...fixture.context, expected_bindings: [{ ...binding, content_fingerprint: '0'.repeat(64) }] });
      assert(stale.report.assurance === 'blocked', 'stale binding accepted');
      const invalidated = fixture.resolve({ ...fixture.context, invalidated_sources: { 'acceptance@1': 'new authorized behavior supersedes old acceptance' } });
      assert(invalidated.report.assurance === 'blocked', 'new decision ignored');
      assert(Object.isFrozen(first.report.capabilities[0].inputs), 'report not immutable');
      assert(!JSON.stringify(first.report).includes('"value"'), 'report duplicated content');
    }),
  },
  {
    name: 'composable inputs: static producer registration is separate from ancestry and every fallback is typed',
    run: () => project(root => {
      const fixture = modernFixture(root);
      const contracts = loadFeatureContracts(fixture.framework);
      const workflow = loadWorkflowSpec(fixture.framework, 'spec-driven');
      workflow.artifacts.find(a => a.id === 'review')!.requires = [];
      const ids = new Set(loadArtifactInventory(fixture.framework).artifacts.map(a => a.id));
      let issues = validateContractConsistency(fixture.framework, workflow, contracts, ids);
      assert(!issues.some(i => i.message.startsWith('review')), JSON.stringify(issues));
      contracts.find(c => c.skill === 'code-review')!.phases.review.inputs[0].sources.push({ kind: 'derive', provider_id: 'derive.requirement' });
      issues = validateContractConsistency(fixture.framework, workflow, contracts, ids);
      assert(issues.some(i => i.message.includes('source content types differ')), 'incompatible fallback passed');
    }),
  },
);

cases.push({
  name: 'source file sets use canonical bindings and prove legacy order without accepting real drift',
  run: () => project(root => {
    const fixture = modernFixture(root);
    const contractFile = path.join(fixture.framework, 'skills/feature/code-review/contract.yaml');
    const contract = YAML.parse(fs.readFileSync(contractFile, 'utf8'));
    write(root, 'src/a.ts', 'export const a = 1;\n');
    write(root, 'src/z.ts', 'export const z = 2;\n');
    write(root, 'src/extra.ts', 'export const extra = 3;\n');
    for (const provider_id of ['derive.codebase', 'derive.test-targets'] as const) {
      contract.phases.review.inputs = [{ id: 'payload', sources: [{ kind: 'derive', provider_id }] }];
      fs.writeFileSync(contractFile, YAML.stringify(contract));
      const options = { projectRoot: root, frameworkRoot: fixture.framework, feature: 'demo', phase: 'review', track: 'full' as const,
        codeTargets: ['src/z.ts', 'src/a.ts'], testTargets: ['src/z.ts', 'src/a.ts'], inputContext: fixture.context };
      const first = resolveCapabilityInputs(options).inputs!.values.payload;
      assert(first.state === 'resolved', JSON.stringify(first));
      if (first.state !== 'resolved') continue;
      const files = first.value as Array<{ path: string; content: string }>;
      const legacy: InputBinding = { ...first.binding, source_refs: [...first.binding.source_refs].reverse(),
        content_fingerprint: crypto.createHash('sha256').update(stableStringify([...files].reverse())).digest('hex') };
      assert(legacy.content_fingerprint !== first.binding.content_fingerprint, 'fixture must reproduce the old order difference');
      const frozen = JSON.stringify(legacy);
      const consume = (binding: InputBinding, targets = ['src/a.ts', 'src/z.ts']) => resolveCapabilityInputs({ ...options, codeTargets: targets, testTargets: targets,
        inputContext: { ...fixture.context, expected_bindings: [binding] } }).inputs!.values.payload;
      const reordered = consume(first.binding, ['src\\a.ts', './src/z.ts', 'src/a.ts']);
      assert(reordered.state === 'resolved', JSON.stringify(reordered));
      if (reordered.state === 'resolved') assert(stableStringify(reordered.binding) === stableStringify(first.binding), 'canonical file binding changed with enumeration or spelling');
      assert(consume(legacy).state === 'resolved', 'legacy order was rejected');
      assert(stableStringify(readBoundInput(options, legacy)) === stableStringify(files), 'bound reader did not use canonical values');
      assert(JSON.stringify(legacy) === frozen, 'legacy frozen record was rewritten');
      for (const changed of [
        { ...legacy, source: { kind: 'derive' as const, provider_id: provider_id === 'derive.codebase' ? 'derive.test-targets' as const : 'derive.codebase' as const } },
        { ...legacy, dependencies: legacy.dependencies.map((dep, i) => i ? dep : { ...dep, role: 'artifact' as const }) },
        { ...legacy, dependencies: legacy.dependencies.map((dep, i) => i ? dep : { ...dep, exists: false }) },
        { ...legacy, dependencies: legacy.dependencies.map((dep, i) => i ? dep : { ...dep, sha256: '0'.repeat(64) }) },
        { ...legacy, dependencies: legacy.dependencies.slice(1) },
        { ...legacy, source_refs: ['src/a.ts', 'src/a.ts'] },
        { ...legacy, content_fingerprint: '0'.repeat(64) },
      ]) {
        assert(consume(changed).state === 'invalid', 'binding identity/bytes drift was accepted: ' + JSON.stringify(changed));
      }
      for (const targets of [['src/a.ts'], ['src/a.ts', 'src/z.ts', 'src/extra.ts']]) {
        assert(consume(legacy, targets).state === 'invalid', 'a changed target set was accepted');
        expectThrow(() => readBoundInput({ ...options, codeTargets: targets, testTargets: targets }, legacy), 'input binding stale');
      }
      write(root, 'src/a.ts', 'export const a = 9;\n');
      assert(consume(legacy).state === 'invalid', 'changed bytes were accepted');
      expectThrow(() => readBoundInput(options, legacy), 'input binding stale');
      write(root, 'src/a.ts', 'export const a = 1;\n');
      // UTF-8 BOM is invisible to the decoded value but still changes the source bytes.
      fs.writeFileSync(path.join(root, 'src/a.ts'), '\ufeffexport const a = 1;\n');
      assert(consume(first.binding).state === 'invalid', 'same decoded value hid byte drift');
      expectThrow(() => readBoundInput(options, first.binding), 'input binding stale');
      fs.unlinkSync(path.join(root, 'src/a.ts'));
      assert(consume(legacy).state === 'invalid', 'missing source was accepted');
      expectThrow(() => readBoundInput(options, legacy), 'input binding stale');
      write(root, 'src/a.ts', 'export const a = 1;\n');
    }
  }),
});

cases.push();

cases.push({
  name: 'explicit request file and test target sets use the shared canonical source resolver',
  run: () => project(root => {
    for (const file of ['src/a.ts', 'src/z.ts', 'tests/a.ts', 'tests/z.ts']) write(root, file, 'export const value = 1;\n');
    const raw = { schema_version: '1.0', phase: 'ut', requested_result: 'verify selected source', targets: { files: ['src/z.ts', 'src/a.ts'], tests: ['tests/z.ts', 'tests/a.ts'] }, baseline: { head: 'WORKTREE' }, inputs: {}, allowed_test_writes: [] };
    write(root, 'doc/request.json', JSON.stringify(raw));
    const request = prepareExplicitRequest({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, phase: 'ut', requestFile: 'doc/request.json', reportDir: 'doc/report' });
    const first = resolveRequestInputs(root, FRAMEWORK_ROOT, request);
    const second = resolveRequestInputs(root, FRAMEWORK_ROOT, { ...request, sourceContents: [...request.sourceContents].reverse() });
    for (const id of ['code', 'test_targets']) {
      const a = first.values[id]; const b = second.values[id];
      assert(a?.state === 'resolved' && b?.state === 'resolved', id + ' request source set missing');
      if (a.state === 'resolved' && b.state === 'resolved') assert(stableStringify(a) === stableStringify(b), id + ' request order changed its binding');
    }
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q'); git('add', 'src'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'selected source snapshot');
    write(root, 'doc/request.json', JSON.stringify({ ...raw, phase: 'review', targets: { files: raw.targets.files, tests: [] }, baseline: { head: 'HEAD' } }));
    fs.unlinkSync(path.join(root, 'src/a.ts'));
    const snapshot = prepareExplicitRequest({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, phase: 'review', requestFile: 'doc/request.json', reportDir: 'doc/snapshot-report' });
    const code = resolveRequestInputs(root, FRAMEWORK_ROOT, snapshot).values.code;
    assert(code.state === 'resolved', 'selected commit source did not resolve');
    if (code.state === 'resolved') {
      assert(code.binding.dependencies.length === 0 && code.binding.source_refs.length === 0, 'commit snapshot acquired worktree dependencies');
      assert(stableStringify(readBoundInput({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, phase: 'review', track: 'full', request: snapshot }, code.binding)) === stableStringify(code.value),
        'bound selected commit snapshot required worktree source_refs');
    }
  }),
});

cases.push({
  name: 'composable inputs: request target derivation is bounded and never touches a Feature path',
  run: () => project(root => {
    const fixture = modernFixture(root);
    const file = path.join(fixture.framework, 'skills/feature/code-review/contract.yaml');
    const contract = YAML.parse(fs.readFileSync(file, 'utf8'));
    contract.phases.review.inputs[0].sources = [{ kind: 'derive', provider_id: 'derive.test-targets' }];
    fs.writeFileSync(file, YAML.stringify(contract));
    write(root, 'src/target.ts', 'export const expected = 1;');
    const context: PhaseInputContext = { ...fixture.context, subject: { request_sha256: 'a'.repeat(64) } };
    expectThrow(() => resolveCapabilityResolutionEntryInput({ projectRoot: root, feature: '', phase: 'review', featuresDir: 'doc/features', invocation: { inputContext: context, factsContext: { subject: { request_sha256: 'a'.repeat(64), report_dir: 'reports/request' }, first_phase: 'review', source_paths: [], required_input_snippets: [] }, testTargets: ['src/target.ts'] } }), 'facts do not cover explicit request targets');
    const options = { frameworkRoot: fixture.framework, projectRoot: root, feature: '', phase: 'review', track: 'full' as const, inputContext: context, testTargets: ['src/target.ts'] };
    const resolution = resolveCapabilityInputs(options);
    assert(resolution.report.assurance === 'full', JSON.stringify(resolution.report));
    const value = resolution.inputs!.values.payload;
    assert(value.state === 'resolved' && JSON.stringify(value.value).includes('expected = 1'), 'target content absent');
    assert(resolveCapabilityInputs({ ...options, testTargets: ['../outside'] }).report.assurance === 'blocked', 'target escaped project');
    assert(resolveCapabilityInputs({ ...options, testTargets: ['missing.ts'] }).report.assurance === 'blocked', 'missing target broadened to repository');
    assert(resolveCapabilityInputs({ ...options, testTargets: ['missing.ts', '../outside'] }).inputs!.values.payload.state === 'invalid', 'absent target masked invalid later target');
  }),
});

export async function runAll(): Promise<Array<{ name: string; ok: boolean; error?: string }>> {
  return runUnitCasesAsync(cases);
}
