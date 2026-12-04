import { runUnitCasesAsync } from '../utils/unit-cases';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { execFileSync } from 'child_process';
import { readBoundInput, resolveCapabilityInputs, resolveRequestInputs, type InputBinding, type PhaseInputContext } from '../../scripts/utils/capability-resolution';
import { collectContextFiles } from '../../harness-runner';
import { assembleAIPrompt } from '../../scripts/utils/report-generator';
import { REAL_CHAIN_PNG_EXISTING_BYTES } from '../utils/real-chain-host';
import { buildVerifierMaterialView } from '../../scripts/utils/verifier-material';
import { SpecLoader } from '../../scripts/utils/spec-loader';
import { checkConventionsCoverage } from '../../scripts/check-review';
import { loadFeatureContracts, loadArtifactInventory } from '../../scripts/utils/skill-contract';
import { validateContractConsistency } from '../../scripts/check-contract-consistency';
import { loadWorkflowSpec } from '../../workflow-loader';
import { resolvePhaseEvidenceManifest, phaseEvidenceManifestCandidatePaths, stableStringify } from '../../scripts/utils/phase-evidence-manifest';
import {
  assertCapabilityConsumption,
  capabilityResolutionChecks,
  resolveCapabilityReport,
  type CapabilityResolutionReport,
} from '../../scripts/utils/capability-resolution';
import { clearFrameworkConfigCache, loadFrameworkConfig } from '../../config';
import { loadResolvedProfile } from '../../profile-loader';
import { __testing_checkDeviceTestRunGateBeforeInstall } from '../../scripts/check-testing';
import type { CheckContext, CheckResult } from '../../scripts/utils/types';
import { buildGoalManifestFromInput, writeGoalManifest } from '../../scripts/utils/goal-manifest';
import { prepareExplicitRequest, resolveCapabilityResolutionEntryInput } from '../../scripts/utils/capability-resolution-entry-input';
import { createGoalRun, loadFrozenExecutionScope } from '../../scripts/utils/goal-run-creation';
import { ensureFeatureExecutionScopeFrozen } from '../../scripts/utils/feature-execution-scope';
import { resolveExecutionScope, type ObligationApplicability } from '../../scripts/utils/execution-scope';
import { applyCapabilityResolutionProjection, deriveSummaryVerdictLattice } from '../../scripts/utils/quality-axes';
import { normalizeDeviceTestCases } from '../../scripts/utils/device-test-case-kernel';
import { buildFeatureScopeCandidate, loadFeatureTrackDecl, prepareFeatureScopeCandidate } from '../../scripts/utils/feature-track';
import { resolveFeatureTrack } from '../../scripts/utils/runtime-policy';

const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
function assert(condition: unknown, message: string): void { if (!condition) throw new Error(message); }
function expectThrow(fn: () => void, text: string): void { let actual = ''; try { fn(); } catch (error) { actual = (error as Error).message; } assert(actual.includes(text), `expected ${text}, got ${actual}`); }
function write(root: string, rel: string, text = 'fixture\n'): void { const file = path.join(root, rel); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, 'utf8'); }
async function project(run: (root: string) => void | Promise<void>): Promise<void> { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'capability-degradation-')); write(root, 'framework.config.json', JSON.stringify({ active_workflow: 'spec-driven' })); try { fs.mkdirSync(path.join(root, 'doc', 'features'), { recursive: true }); await run(root); } finally { fs.rmSync(root, { recursive: true, force: true }); } }
interface TestCase { name: string; run: () => void | Promise<void> }

const fallbackAndInvalidCases: TestCase[] = [
  {
    name: 'upgraded legacy full birth reaches real coding resolver while new calls still require context',
    run: () => project(root => {
      write(root, 'doc/features/demo/change.md', '# Change\n- [ ] implement');
      write(root, 'doc/features/demo/plan.md', '# Plan');
      write(root, 'doc/features/demo/contracts.yaml', 'files: []');
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []');
      execFileSync('git', ['init', '-q'], { cwd: root });
      execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'baseline'], { cwd: root });
      for (const track of ['full'] as const) {
        const chain = ['coding', 'review'];
        const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: `legacy-${track}`, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
        createGoalRun({ projectRoot: root, manifest, chain });
        write(root, 'framework.config.json', JSON.stringify({ active_workflow: 'obligation-driven' }));
        write(root, 'doc/features/demo/feature.yaml', 'track: full');
        clearFrameworkConfigCache();
        const entry = resolveCapabilityResolutionEntryInput({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: 'demo', phase: 'coding', featuresDir: 'doc/features', goalRunId: manifest.run_id });
        const options = { projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: 'demo', phase: 'coding', track: resolveFeatureTrack(loadFeatureTrackDecl(root, 'demo', manifest.run_id)) };
        const { report } = resolveCapabilityInputs({ ...options, ...entry });
        const core = report.capabilities.find(capability => capability.id === `capability_coding_${track}_context`);
        assert(core?.state === 'resolved' && core.inputs.every(input => input.state === 'resolved'), JSON.stringify(report));
        expectThrow(() => resolveCapabilityInputs(options), 'contract/invocation schema mismatch');
      }
    }),
  },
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
      assert(acceptance.attempts[0].upstream_producer === 'spec', JSON.stringify(acceptance.attempts[0]));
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
    name: 'goal requirement derives without binding the change.md fallback candidate',
    run: () => project(async (root) => {
      const report = resolveCapabilityReport({
        frameworkRoot: FRAMEWORK_ROOT,
        projectRoot: root,
        feature: 'demo',
        phase: 'spec',
        track: 'full',
        requirement: 'design an account page',
      });
      const requirement = report.capabilities
        .find((capability) => capability.id === 'capability_spec_requirement')
        ?.inputs.find((input) => input.id === 'requirement');
      assert(requirement?.selected_source === 'derive.requirement', JSON.stringify(requirement));
      assert(requirement?.attempts[0]?.dependencies.length === 0, JSON.stringify(requirement));
    }),
  },  {
    name: 'goal manifest requirement reaches derive requirement without becoming testing adhoc input',
    run: () => project(async (root) => {
      const manifest = buildGoalManifestFromInput({
        feature: 'demo',
        requirement: 'open home -> tap login',
        unattended: { write_mode: 'workspace-write', approval_mode: 'never' },
      }, { projectRoot: root, runId: 'run-capability-input' });
      writeGoalManifest(manifest, root);
      const input = resolveCapabilityResolutionEntryInput({
        projectRoot: root,
        feature: 'demo',
        phase: 'testing',
        featuresDir: 'doc/features',
        goalRunId: manifest.run_id,
      });
      assert(input.requirement === manifest.requirement, JSON.stringify(input));
      assert(input.adhocCases === undefined, JSON.stringify(input));
      const report = resolveCapabilityReport({
        frameworkRoot: FRAMEWORK_ROOT,
        projectRoot: root,
        feature: 'demo',
        phase: 'testing',
        track: 'full',
        requirement: input.requirement,
      });
      const testingCases = report.capabilities.find((capability) => capability.id === 'capability_testing_cases')!;
      assert(testingCases.state === 'blocked' && report.assurance === 'blocked', JSON.stringify(report));
    }),
  },  {
    name: 'testing static derived-plan failure is not hidden by install SKIP',
    run: () => project(async (root) => {
      write(root, 'framework.config.json', JSON.stringify({
        schema_version: '1.1',
        project_name: 'capability-test', active_workflow: 'spec-driven',
        project_profile: { name: 'hmos-app', sub_variant: 'app' },
        agent_adapter: 'generic',
        architecture: {
          outer_layers: [{ id: 'app', can_depend_on: [], intra_layer_deps: 'forbid' }],
          module_inner_layers: ['content'],
          inner_dependency_direction: 'upward',
          cross_module_exports_file: 'index.ts',
        },
        paths: {
          features_dir: 'doc/features',
          reports_dir_pattern: 'doc/features/<feature>/<phase>/reports',
        },
      }),
      );
      clearFrameworkConfigCache();
      const config = loadFrameworkConfig(root);
      const ctx = {
        phase: 'testing',
        feature: 'demo',
        projectRoot: root,
        frameworkRoot: FRAMEWORK_ROOT,
        frameworkRel: '',
        harnessRoot: path.join(FRAMEWORK_ROOT, 'harness'),
        layoutKind: 'standalone',
        phaseRule: { phase: 'testing', structure_checks: {}, semantic_checks: {}, traceability_checks: {} },
        featureSpec: {},
        resolvedProfile: loadResolvedProfile(root, config),
      } as CheckContext;
      const checks = await __testing_checkDeviceTestRunGateBeforeInstall(ctx);
      assert(
        checks[0]?.status === 'FAIL' && checks[0]?.details?.includes('Hylyre'),
        JSON.stringify(checks),
      );
    }),
  },  {
    name: 'explicit non-UI applicability skips all visual inputs before source resolution',
    run: () => project(async (root) => {
      write(root, 'doc/features/demo/spec/spec.md', 'ui_change: false\n');
      const report = resolveCapabilityReport({ frameworkRoot: FRAMEWORK_ROOT, projectRoot: root, feature: 'demo', phase: 'plan', track: 'full' });
      const visual = report.capabilities.find((capability) => capability.id === 'capability_plan_visual_context')!;
      assert(visual.state === 'not_applicable' && visual.inputs.length === 0, JSON.stringify(visual));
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
    name: 'real birth to P2 bridge to P1 rebinds edited code but preserves contracts and acceptance',
    run: () => project(root => {
      const fixture = modernFixture(root);
      const contractFile = path.join(fixture.framework, 'skills/feature/code-review/contract.yaml');
      const contract = YAML.parse(fs.readFileSync(contractFile, 'utf8'));
      contract.phases.review.inputs = [
        { id: 'payload', sources: [{ kind: 'derive', provider_id: 'derive.codebase' }] },
        { id: 'contracts', sources: [{ kind: 'artifact', artifact: 'contracts@1' }] },
        { id: 'acceptance', sources: [{ kind: 'artifact', artifact: 'acceptance@1' }] },
      ];
      contract.phases.review.capabilities[0].inputs = ['payload', 'contracts', 'acceptance'];
      contract.phases.review.capabilities[0].obligation_kinds = ['code-review'];
      fs.writeFileSync(contractFile, YAML.stringify(contract));
      write(root, 'src/target.ts', 'export const value = 1;');
      write(root, 'doc/features/demo/contracts.yaml', 'files: []');
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []');
      const options = { frameworkRoot: fixture.framework, projectRoot: root, feature: 'demo', phase: 'review', track: 'full' as const, testTargets: ['src/target.ts'], inputContext: { ...fixture.context, obligations: { 'code-review': 'required' as const } } };
      const initial = resolveCapabilityInputs(options);
      assert(initial.report.assurance === 'full', JSON.stringify(initial.report));
      const bindings = initial.report.capabilities[0].inputs.map(input => input.binding!);
      const scope = resolveExecutionScope({ request: { completion_target: 'request', requested_results: ['review'], requested_phases: ['review'] }, contract_fingerprints: [], facts: [
        { id: 'code:review', kind: 'code-review', applicability: 'required', reason: 'review authorized implementation', basis: [bindings[0]] },
        { id: 'design:existing', kind: 'design-context', applicability: 'required', reason: 'fixed design', basis: [bindings[1]], satisfied_by: [bindings[1]] },
        { id: 'acceptance:existing', kind: 'acceptance-context', applicability: 'required', reason: 'fixed acceptance', basis: [bindings[2]], satisfied_by: [bindings[2]] },
      ] }, { schema_version: '1.2', name: 'fixture', auto_chain: ['spec', 'plan', 'review'], artifacts: ['spec', 'plan', 'review'].map(id => ({ id, scope: 'feature', requires: [], obligation_provider_id: `obligations.${id}` })) });
      const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'source-rebinding', unattended: { write_mode: 'full-access', approval_mode: 'never' }, execution_scope: scope, chain_override: scope.phase_chain }, { projectRoot: root });
      createGoalRun({ projectRoot: root, manifest, chain: scope.phase_chain });
      write(root, 'src/target.ts', 'export const value = 2;');
      const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: root, frameworkRoot: fixture.framework, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: manifest.run_id });
      const resolve = () => resolveCapabilityInputs({ ...options, ...bridge });
      const current = resolve();
      assert(current.report.assurance === 'full', JSON.stringify(current.report));
      assert(current.report.capabilities[0].inputs[0].binding!.content_fingerprint !== bindings[0].content_fingerprint, 'current source was not rebound');
      assert(JSON.stringify(loadFrozenExecutionScope(root, 'demo', manifest.run_id)) === JSON.stringify(scope), 'birth basis was rewritten');
      assert(resolveCapabilityInputs({ ...options, inputContext: { ...bridge.inputContext!, expected_bindings: bindings } }).report.assurance === 'blocked', 'counterexample must reject the old source binding');
      for (const [file, original, changed] of [['contracts.yaml', 'files: []', 'files: [changed.ts]'], ['acceptance.yaml', 'criteria: []', 'criteria: []\nversion: changed']]) {
        write(root, 'doc/features/demo/' + file, changed);
        assert(resolve().report.assurance === 'blocked', `changed ${file} accepted`);
        write(root, 'doc/features/demo/' + file, original);
      }
      assert(resolve().report.assurance === 'full', 'restored immutable inputs did not resolve');
    }),
  },
  {
    name: 'derive.codebase points to bound source and binary originals, preserving an older value when the path no longer restores it',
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
      const loader = new SpecLoader(root, undefined, undefined, fixture.framework);
      const collect = () => collectContextFiles(loader, { kind: 'standalone', projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, frameworkRel: '' }, 'review', 'demo', {} as never, { resolvedInputs: resolution.inputs });
      const harnessRoot = path.join(FRAMEWORK_ROOT, 'harness');
      const assemble = () => assembleAIPrompt(harnessRoot, root, 'review', 'demo', collect(), '{}', 'spec', undefined, undefined, FRAMEWORK_ROOT);
      const bound = assemble();
      assert(bound.includes('src/Page.ets') && !bound.includes(source.trim()), 'unchanged bound source must be Read by path');
      assert(bound.includes('src/logo.png') && bound.includes(sha), 'binary source must retain path and raw-byte hash');
      write(root, 'src/Page.ets', 'different current bytes');
      const prompt = assemble();
      const heading = fs.readFileSync(path.join(harnessRoot, 'prompts', 'verify-review.md'), 'utf8').split('\n').find(line => line.startsWith('## '))!;
      assert(prompt.split(heading).length - 1 === 1, `模板主结构被复制：${heading}`);
      assert(!prompt.includes('IHDR') && !prompt.includes('�') && !Buffer.from(prompt, 'utf8').includes(png.subarray(0, 4)), '二进制被内联进整份 prompt');
      assert(prompt.includes('src/logo.png') && prompt.includes(sha), '整份 prompt 缺 PNG 的相对路径 + sha 条目');
      assert(prompt.includes('$$this.sheetVisible') && !prompt.includes('different current bytes')
        && !/(^|[^$])\$this\.sheetVisible/.test(prompt), '不可还原的解析原值须原样内联');
    }),
  },
  {
    name: 'frozen obligations aggregate required and unknown without order-dependent capability pruning',
    run: () => project(root => {
      const fixture = modernFixture(root, 'acceptance@1');
      const contractFile = path.join(fixture.framework, 'skills/feature/code-review/contract.yaml');
      fs.writeFileSync(contractFile, fs.readFileSync(contractFile, 'utf8').replace('review-context', 'device-evidence'));
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []');
      const combinations: ObligationApplicability[][] = [['required', 'not_applicable'], ['not_applicable', 'required'], ['not_applicable', 'not_applicable'], ['unknown', 'not_applicable'], ['not_applicable', 'unknown'], ['required', 'unknown']];
      for (const [index, states] of combinations.entries()) {
        const scope = resolveExecutionScope({ request: { completion_target: 'request', requested_results: ['review'], requested_phases: ['spec'] }, contract_fingerprints: [], facts: states.map((applicability, i) => ({ id: `device:${i}`, kind: 'device-evidence', applicability, reason: 'sourced applicability', basis: [] })) }, { schema_version: '1.2', name: 'fixture', auto_chain: ['spec', 'review'], artifacts: [{ id: 'spec', scope: 'feature', requires: [], obligation_provider_id: 'obligations.spec' }, { id: 'review', scope: 'feature', requires: [], obligation_provider_id: 'obligations.testing' }] });
        const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: `aggregate-${index}`, adapter: 'codex', requirement: 'review scoped evidence', unattended: { write_mode: 'full-access', approval_mode: 'never' }, execution_scope: scope, chain_override: scope.phase_chain }, { projectRoot: root });
        createGoalRun({ projectRoot: root, manifest, chain: scope.phase_chain });
        const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: root, frameworkRoot: fixture.framework, feature: 'demo', phase: 'review', featuresDir: 'doc/features', goalRunId: manifest.run_id });
        const expected = states.includes('required') ? 'required' : states.includes('unknown') ? 'unknown' : 'not_applicable';
        assert(bridge.inputContext?.obligations['device-evidence'] === expected, JSON.stringify(bridge));
        const report = fixture.resolve(bridge.inputContext).report;
        assert(report.capabilities[0].state === (expected === 'required' ? 'resolved' : expected === 'unknown' ? 'blocked' : 'not_applicable'), JSON.stringify(report));
        if (expected === 'required') assert(report.capabilities[0].inputs.length > 0, 'required inputs skipped');
        if (states.includes('unknown')) assert(loadFrozenExecutionScope(root, 'demo', manifest.run_id)!.unresolved.length > 0, 'unknown gap discarded');
      }
    }),
  },
  {
    name: 'composable inputs: registered alternate artifact content reaches existing checker without a second read',
    run: () => project(root => {
      const fixture = modernFixture(root);
      const inventoryFile = path.join(fixture.framework, 'specs/artifact-schemas/inventory.yaml');
      const inventory = YAML.parse(fs.readFileSync(inventoryFile, 'utf8'));
      inventory.artifacts.find((a: { id: string }) => a.id === 'contracts@1').paths = ['missing-contracts.yaml', 'supplied-contracts.yaml', 'unused-contracts.yaml'];
      fs.writeFileSync(inventoryFile, YAML.stringify(inventory));
      write(root, 'doc/features/demo/supplied-contracts.yaml', YAML.stringify({ files: ['src/a.ets'], conventions_applied: [{ id: 'must-review', planned_locations: ['src/a.ets'] }] }));
      const resolution = fixture.resolve();
      assert(resolution.report.assurance === 'full', JSON.stringify(resolution.report));
      const value = resolution.inputs!.values.payload;
      assert(value.state === 'resolved', 'payload unresolved');
      if (value.state !== 'resolved') return;
      assert(value.binding.dependencies.some(dep => dep.path.endsWith('missing-contracts.yaml') && !dep.exists), 'missing preferred source not bound');
      assert(!value.binding.dependencies.some(dep => dep.path.endsWith('unused-contracts.yaml')), 'unused source was read');
      assert(value.binding.content_fingerprint === crypto.createHash('sha256').update(stableStringify(value.value)).digest('hex'), 'content binding mismatch');
      const loader = new SpecLoader(root, undefined, undefined, FRAMEWORK_ROOT);
      const featureSpec = loader.loadFeatureSpec('demo', resolution.inputs);
      const ctx = { projectRoot: root, feature: 'demo', phaseRule: {}, featureSpec } as CheckContext;
      const checks = checkConventionsCoverage(ctx, '');
      assert(checks.some(c => c.status === 'FAIL' && c.details?.includes('conventions_applied 非空')), JSON.stringify(checks));
      write(root, 'doc/features/demo/missing-contracts.yaml', 'files: []');
      assert(fixture.resolve({ ...fixture.context, expected_bindings: [value.binding] }).report.assurance === 'blocked', 'new preferred source did not invalidate binding');
      fs.unlinkSync(path.join(root, 'doc/features/demo/supplied-contracts.yaml'));
      assert(loader.loadFeatureSpec('demo', resolution.inputs).contracts?.conventions_applied?.length === 1, 'checker input reopened physical file');
      const prompt = collectContextFiles(loader, { kind: 'standalone', projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, frameworkRel: '' }, 'review', 'demo', featureSpec, { resolvedInputs: resolution.inputs });
      assert(prompt.some(entry => entry.content.includes('must-review')), 'verifier did not consume resolved content');
      assert(loader.inspectFeatureArtifacts('demo', 'coding', resolution.inputs).missingRequiredFiles.length === 0, 'legacy fixed files still required');
      assert(!fs.existsSync(path.join(root, 'doc/features/demo/spec')), 'invented spec stage');
    }),
  },
  {
    // plan e7a2c4f1 §3.4（G02/G04）：「确定性对齐」的边界 = 身份明确 + 内容指纹相等。
    // 账本形状差异（依赖清单/source_refs 漂移）自动对齐；同名但内容变了必须回 correction，
    // 「同名即换绑」是 §7 明列的不做项。
    name: 'P3-T9 a ledger-only binding drift auto-aligns; a same-named input whose content fingerprint changed returns to correction instead of rebinding',
    run: () => project(root => {
      const fixture = modernFixture(root, 'acceptance@1');
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []');
      const first = fixture.resolve();
      assert(first.report.assurance === 'full', JSON.stringify(first.report));
      const binding = first.report.capabilities[0].inputs[0].binding!;
      assert(binding.dependencies.length > 0 && binding.source_refs.length > 0, 'fixture 必须真有依赖登记，否则第 ① 段是空跑');
      const options = { frameworkRoot: fixture.framework, projectRoot: root, feature: 'demo', phase: 'review', track: 'full' as const };
      assert(readBoundInput(options, binding) !== undefined, '未漂移时就该读得出来');
      // ① 账本形状漂移：文件字节变了（加了一行注释）而解析值逐字节相同 → 依赖 sha256 与
      //    冻结记录对不上，但内容没变。自动对齐，不判 stale（宿主 runless spec 的
      //    "冻结自冲突"就是这一类）。
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []\n# 只改注释，解析值不变\n');
      assert(fixture.resolve({ ...fixture.context, expected_bindings: [binding] }).report.assurance === 'full',
        '账本形状漂移（依赖字节/引用清单）被当成内容变化阻断了');
      assert(readBoundInput(options, binding) !== undefined, 'readBoundInput 仍因依赖字节漂移抛错');
      const oldRoot = root + '-before-move';
      const moved = { ...binding, dependencies: binding.dependencies.map(dep => ({
        ...dep, path: path.join(oldRoot, path.relative(root, dep.path)),
      })) };
      assert(fixture.resolve({ ...fixture.context, expected_bindings: [moved] }).report.assurance === 'full',
        're-resolution did not relocate the frozen source');
      assert(readBoundInput(options, moved, oldRoot) !== undefined, 'direct read did not relocate the frozen source');
      // ①b 反例：**只改 role** 必须拒绝。role 有下游语义（出生时按 derive 认源码观察、
      //     完成侧据此跳过复核、entry-input 按 role 过滤 expected_bindings），同路径同存在性
      //     同指纹下把 artifact 改成 derive 就是换了这条依赖的性质，不是账本漂移。
      const roleFlipped = {
        ...binding,
        dependencies: binding.dependencies.map(d => ({ ...d, role: (d.role === 'artifact' ? 'derive' : 'artifact') as typeof d.role })),
      };
      expectThrow(() => readBoundInput(options, roleFlipped), 'input binding stale');
      assert(fixture.resolve({ ...fixture.context, expected_bindings: [roleFlipped] }).report.assurance === 'blocked',
        'expected_bindings 侧只改 role 也不得被当成账本漂移自动对齐');
      // ② 内容真变了（改了条件的 acceptance.yaml 仍然叫 acceptance.yaml）→ 回 correction。
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: [{ id: AC-1, priority: P0, ut_layer: unit }]');
      assert(fixture.resolve({ ...fixture.context, expected_bindings: [binding] }).report.assurance === 'blocked',
        '同名即换绑：内容指纹已变仍被自动对齐');
      expectThrow(() => readBoundInput(options, binding), 'input binding stale');
      // ③ 身份不同（同名但换了 source）也不得自动对齐。
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []');
      const otherSource = { ...binding, source: { kind: 'artifact' as const, artifact: 'contracts@1' } };
      assert(fixture.resolve({ ...fixture.context, expected_bindings: [otherSource] }).report.assurance === 'blocked',
        '换了 source 仍被当成同一条绑定');
    }),
  },
  {
    name: '8c19f4a2 frozen requirement tolerates attachment roster changes only while the original dependencies and text still agree',
    run: () => project(root => {
      const source = 'requirements/request.md';
      const attachment = 'requirements/ux.png';
      const requirement = 'Keep the existing account display while adding card opening.';
      write(root, source, requirement);
      fs.writeFileSync(path.join(root, attachment), REAL_CHAIN_PNG_EXISTING_BYTES);
      const context: PhaseInputContext = { schema_version: '1.1', subject: { feature: 'demo' }, obligations: {}, required_outputs: [] };
      const options = { projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, phase: 'spec', feature: 'demo', track: 'full' as const,
        requirement, inputContext: context };
      const resolve = (files: string[], expected?: InputBinding, text = requirement) => resolveCapabilityInputs({
        ...options, requirement: text, requirementSourceFiles: files, inputContext: { ...context, expected_bindings: expected && [expected] },
      }).inputs!.values.requirement;
      const original = resolve([source]);
      assert(original.state === 'resolved', JSON.stringify(original));
      if (original.state !== 'resolved') return;
      const frozen = JSON.stringify(original.binding);
      const expanded = resolve([source, attachment], original.binding);
      assert(expanded.state === 'resolved', JSON.stringify(expanded));
      if (expanded.state !== 'resolved') return;
      assert(expanded.binding.dependencies.length === 2, 'attachment was not recorded in the current resolution');
      assert(readBoundInput({ ...options, requirementSourceFiles: [source, attachment] }, original.binding) === requirement,
        'the same requirement with a new attachment became stale on direct read');
      assert(resolve([source], expanded.binding).state === 'resolved', 'omitting a still-present attachment was rejected');
      assert(readBoundInput({ ...options, requirementSourceFiles: [source] }, expanded.binding) === requirement,
        'omitting a still-present attachment was rejected on direct read');
      assert(JSON.stringify(original.binding) === frozen, 'the original binding was rewritten');

      const changed = 'Change the existing account display.';
      assert(resolve([source, attachment], original.binding, changed).state === 'invalid', 'different requirement text was accepted');
      expectThrow(() => readBoundInput({ ...options, requirement: changed, requirementSourceFiles: [source, attachment] }, original.binding), 'input binding stale');
      const changedRole: InputBinding = { ...original.binding, dependencies: original.binding.dependencies.map(dep => ({ ...dep, role: 'artifact' })) };
      assert(resolve([source], changedRole).state === 'invalid', 'different requirement source role was accepted');
      expectThrow(() => readBoundInput({ ...options, requirementSourceFiles: [source] }, changedRole), 'input binding stale');
      fs.unlinkSync(path.join(root, attachment));
      assert(resolve([source], expanded.binding).state === 'invalid', 'a missing frozen attachment was accepted');
      expectThrow(() => readBoundInput({ ...options, requirementSourceFiles: [source] }, expanded.binding), 'input binding stale');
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
  {
    name: 'composable inputs: evidence and candidate surface use actual attempted inputs and detect drift',
    run: () => project(root => {
      const fixture = modernFixture(root, 'acceptance@1');
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: []');
      const { inputs } = fixture.resolve();
      const opts = { projectRoot: root, frameworkRoot: fixture.framework, feature: 'demo', phase: 'review' as const, resolvedInputs: inputs };
      const manifest = resolvePhaseEvidenceManifest(opts);
      const material = buildVerifierMaterialView({ ...opts, gateFingerprint: null, phaseRuleText: '', templateText: '', checks: [], contextFiles: [] });
      assert(!!material.input_bindings_sha256, 'verifier material omitted content bindings');
      assert(manifest.inputs.some(e => e.path.endsWith('acceptance.yaml')), 'input not bound');
      assert(!manifest.inputs.some(e => e.path.endsWith('plan.md')), 'legacy input invented');
      assert(!phaseEvidenceManifestCandidatePaths(opts).has('doc/features/demo/plan/plan.md'), 'legacy candidate invented');
      write(root, 'doc/features/demo/acceptance.yaml', 'criteria: [{id: AC-1}]');
      expectThrow(() => resolvePhaseEvidenceManifest(opts), 'input binding stale');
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

cases.push({
  name: 'source set candidate, phase and resumed run share the resolver while ordered acceptance stays ordered',
  run: () => project(root => {
    write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.1', active_workflow: 'obligation-driven', project_profile: { name: 'generic' }, paths: { features_dir: 'doc/features' } }));
    write(root, 'src/a.ts', 'export const a = 1;\n'); write(root, 'src/z.ts', 'export const z = 2;\n');
    const git = (...args: string[]) => execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    git('init', '-q'); git('add', 'src'); git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'source baseline');
    const contracts = { feature: 'demo', source: 'approved', version: '1', files: ['src/z.ts', 'src/a.ts'], modules: [], data_models: [], interfaces: [] };
    write(root, 'doc/features/demo/contracts.yaml', YAML.stringify(contracts));
    const acceptance = { feature: 'demo', source: 'approved', version: '1', criteria: [{ id: 'AC-1', description: 'ordered behavior', priority: 'P1', testable: true,
      verification_steps: ['first action', 'second action'], expected_result: 'correct', ut_layer: 'unit', ut_focus: 'ordered behavior' }], boundaries: [] };
    write(root, 'doc/features/demo/acceptance.yaml', YAML.stringify(acceptance));
    const input = { projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: 'demo', completionTarget: 'request' as const, requestedResults: ['ordered behavior'], requestedPhases: ['coding'], requirement: 'implement ordered behavior' };
    const candidate = buildFeatureScopeCandidate(input);
    const code = candidate.facts.find(fact => fact.kind === 'implementation')!.basis[0];
    assert(code.source.kind === 'derive' && code.source.provider_id === 'derive.codebase', 'candidate did not bind its source set');
    contracts.files.reverse(); write(root, 'doc/features/demo/contracts.yaml', YAML.stringify(contracts));
    const reordered = buildFeatureScopeCandidate(input).facts.find(fact => fact.kind === 'implementation')!.basis[0];
    assert(stableStringify(code) === stableStringify(reordered), 'candidate file order changed its binding');
    const prepared = prepareFeatureScopeCandidate(input);
    const featureFrozen = ensureFeatureExecutionScopeFrozen(input);
    assert(featureFrozen.status === 'frozen', JSON.stringify(featureFrozen));
    const manifest = buildGoalManifestFromInput({ feature: 'demo', run_id: 'source-set-resume', requirement: input.requirement, execution_scope: prepared.scope,
      chain_override: prepared.scope.phase_chain, unattended: { write_mode: 'full-access', approval_mode: 'never' } }, { projectRoot: root });
    createGoalRun({ projectRoot: root, manifest, chain: prepared.scope.phase_chain });
    const frozen = JSON.stringify(loadFrozenExecutionScope(root, 'demo', manifest.run_id));
    for (const goalRunId of [undefined, manifest.run_id, manifest.run_id]) {
      const bridge = resolveCapabilityResolutionEntryInput({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: 'demo', phase: 'coding', featuresDir: 'doc/features', goalRunId, requirement: input.requirement });
      const phase = resolveCapabilityInputs({ ...input, ...bridge, phase: 'coding', track: 'full' }).inputs!.values.codebase;
      assert(phase.state === 'resolved', JSON.stringify(phase));
      if (phase.state === 'resolved') assert(phase.binding.content_fingerprint === code.content_fingerprint, 'phase/resume fingerprint differs from candidate');
    }
    assert(JSON.stringify(loadFrozenExecutionScope(root, 'demo', manifest.run_id)) === frozen, 'resumption rewrote historical scope');
    const options = { ...input, phase: 'ut', track: 'full' as const, inputContext: { schema_version: '1.1' as const, subject: { feature: 'demo' }, obligations: { 'unit-evidence': 'required' as const }, required_outputs: [] } };
    const original = resolveCapabilityInputs(options).inputs!.values.acceptance;
    assert(original.state === 'resolved', JSON.stringify(original));
    if (original.state !== 'resolved') return;
    acceptance.criteria[0].verification_steps.reverse(); write(root, 'doc/features/demo/acceptance.yaml', YAML.stringify(acceptance));
    const changed = resolveCapabilityInputs({ ...options, inputContext: { ...options.inputContext, expected_bindings: [original.binding] } }).inputs!.values.acceptance;
    assert(changed.state === 'invalid', 'ordered acceptance steps were treated as a set');
  }),
});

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
    expectThrow(() => resolvePhaseEvidenceManifest({ projectRoot: root, frameworkRoot: fixture.framework, feature: '', phase: 'review', resolvedInputs: resolution.inputs }), 'Feature evidence requires');
  }),
});

export async function runAll(): Promise<Array<{ name: string; ok: boolean; error?: string }>> {
  return runUnitCasesAsync(cases);
}
