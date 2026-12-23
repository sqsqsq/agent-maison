import { beginUnitCase } from '../utils/unit-cases';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as YAML from 'yaml';
import { createHash } from 'crypto';

import { clearFrameworkConfigCache, featureDeviceTestPaths, featurePhaseReportsDir, hylyreDerivedPlanPath } from '../../config';
import {
  capturePhaseInvocationSnapshot,
  classifyPhaseInvocationChanges,
  diffPhaseInvocationSnapshots,
  invocationWriteConflicts,
  completedInvocationWritePaths,
  readInvocationWritePaths,
  resolvePhasePathOwnership,
  resolvePhaseWriteBoundary,
  renderPhaseWriteBoundaryGuidance,
  replayUtOwnedWrites,
  isProducedPhaseChange,
  phaseWriteWindows,
  unresolvedPhaseWrites,
  type PhaseWriteBoundaryResolution,
} from '../../scripts/utils/phase-write-boundary';
import type { UnitCaseResult } from '../run-unit';
import { freezeFeatureExecutionScope } from '../../scripts/utils/feature-execution-scope';
import type { ExecutionScope } from '../../scripts/utils/execution-scope';
import { fixture as blueprintFixture } from './blueprint-skill-projection.unit.test';
import { emitHarnessPreflightGap, harnessPreflightPath } from '../../scripts/utils/capability-preflight';
import { registerExtensionActionUse } from '../../scripts/utils/extension-requests';
import { releaseLock, tryAcquireLock } from '../../scripts/utils/goal-run-lock';
import { readRepairResponsibilityContracts, resolveRepairResponsibility, workUnitMayWritePath } from '../../scripts/utils/repair-responsibility';
import { blueprintReviewPath, inspectBlueprintReview, materializeBlueprintReview } from '../../scripts/utils/blueprint-review-materialization';
import { resolveInitialDesignWriteRecovery } from '../../scripts/utils/initial-design-delivery';
import type { InitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { deriveChangeUnitFeatureId } from '../../scripts/utils/change-unit-path';
import type { CheckContext } from '../../scripts/utils/types';


const FRAMEWORK_ROOT = path.resolve(__dirname, '..', '..', '..');
const FEATURE = 'owner-fixture';
const CHAIN = ['spec', 'plan', 'coding', 'review', 'ut', 'testing'];

function assert(condition: boolean, message: string): void {
  if (!condition) throw new Error(message);
}

function run(results: UnitCaseResult[], name: string, fn: () => void): void {
  const endUnitCase = beginUnitCase(name);
  if (!endUnitCase) return;
  try {
    fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, error: (error as Error).stack ?? String(error) });
  } finally { endUnitCase(); }
}

function write(root: string, rel: string, content: string): void {
  const target = path.join(root, rel);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

function makeHost(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'phase-write-boundary-'));
  write(root, 'framework.config.json', JSON.stringify({
    schema_version: '1.1',
    project_name: 'phase-owner-fixture',
    project_profile: { name: 'hmos-app' },
    architecture: {
      outer_layers: [{ id: '02-Feature', can_depend_on: [], intra_layer_deps: 'dag' }],
      module_inner_layers: ['shared'],
      inner_dependency_direction: 'upward',
      cross_module_exports_file: 'index.ets',
    },
    paths: { features_dir: 'doc/features', docs_committed: false },
  }, null, 2));
  write(root, '02-Feature/Card/src/main/ets/Card.ets', 'export class Card {}\n');
  write(root, '02-Feature/Card/src/ohosTest/ets/test/Card.test.ets', 'export default function test() {}\n');
  write(root, `doc/features/${FEATURE}/plan/plan.md`, [
    '# Plan',
    '## Scope 声明与继承',
    '```yaml',
    'in_scope_modules:',
    '  - Card',
    'out_of_scope_modules: []',
    'rationale: fixture',
    '```',
  ].join('\n'));
  write(root, `doc/features/${FEATURE}/contracts.yaml`, [
    'modules:',
    '  - name: Card',
    '    package_path: 02-Feature/Card',
  ].join('\n'));
  write(root, `doc/features/${FEATURE}/acceptance.yaml`, 'feature: owner-fixture\ncriteria: []\n');
  clearFrameworkConfigCache();
  return root;
}

function constructionScope(): ExecutionScope {
  return { schema_version: '1.0', completion_target: 'feature', requested_results: ['implement and verify'],
    phase_chain: ['coding', 'ut'], reused_phases: [], unresolved: [], policy_fingerprint: 'a'.repeat(64), obligations: [
      { id: 'implementation', kind: 'implementation', owner_phase: 'coding', applicability: 'required', reason: 'approved implementation', basis: [] },
      { id: 'unit', kind: 'unit-evidence', owner_phase: 'ut', applicability: 'required', reason: 'approved test construction', basis: [] },
    ] };
}

function resolve(root: string, phaseOrder: readonly string[] = CHAIN, executionRole?: 'author' | 'verifier', executionScope?: ExecutionScope): PhaseWriteBoundaryResolution {
  return resolvePhaseWriteBoundary({
    projectRoot: root,
    frameworkRoot: FRAMEWORK_ROOT,
    feature: FEATURE,
    phaseOrder,
    track: 'full',
    profileDir: path.join(FRAMEWORK_ROOT, 'profiles', 'hmos-app'),
    executionRole,
    executionScope,
    resolveUtSourceRoots: (projectRoot, modules) =>
      modules.map((module) => path.join(projectRoot, module.package_path, 'src', 'ohosTest')),
  });
}

export function runAll(): UnitCaseResult[] {
  const results: UnitCaseResult[] = [];

  run(results, 'OpenCode completed edit consumes the native filePath; unpaired or failed operations prove no write', () => {
    const root = makeHost();
    try {
      const filePath = 'src/one edited.ts';
      const event = (callID: string, status: string, target: string, tool = 'edit') => JSON.stringify({
        type: 'tool_use', sessionID: 'ses_fixture', part: { type: 'tool', tool, callID, state: { status, input: { filePath: target } } },
      });
      const stream = [
        event('call-1', 'running', filePath),
        event('call-1', 'completed', filePath),
        event('call-2', 'error', 'src/failed.ts'),
        event('call-3', 'running', 'src/incomplete.ts'),
        event('call-4', 'completed', 'src/read.ts', 'read'),
      ].join('\n');
      const actual = [...completedInvocationWritePaths(root, 'opencode', stream)];
      assert(actual.length === 1 && actual[0] === filePath, JSON.stringify(actual));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  run(results, '77105c47 framework review recovery records only the projection after real sources recover', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blueprint-review-recovery-'));
    fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
    const f = { root, blueprintFile: path.join(root, 'doc/features/ledger-app-blueprint/blueprint/component-blueprint.yaml'),
      cuFile: path.join(root, 'doc/features/ledger-app-blueprint/ledger-refresh/change-unit.yaml') };
    try {
      const feature = path.basename(path.dirname(path.dirname(f.blueprintFile)));
      const manifest = { feature } as InitialDesignGoalManifest;
      const projection = blueprintReviewPath(f.root, feature);
      const relative = (file: string) => path.relative(f.root, file).replace(/\\/g, '/');
      const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
      const blueprint = fs.readFileSync(f.blueprintFile);
      const cu = fs.readFileSync(f.cuFile);
      const before = 'a'.repeat(64);
      const conflict = (file: string, pre_sha256: string, ts = '2026-11-24T12:00:00Z') => ({
        type: 'phase_write_violation' as const, phase: 'initial-design-decomposition', invoke_id: 'i17', ts,
        violations: [{ path: relative(file), pre_sha256, violation: 'outside_authority', authority_confirmed: true }],
      });
      const violation = conflict(projection, before);
      const events = [violation, conflict(f.blueprintFile, hash(blueprint))];
      const dirty = 'dirty projection';
      fs.writeFileSync(projection, dirty);
      fs.appendFileSync(f.blueprintFile, '\n# unauthorized change\n');
      const observed: Record<string, unknown>[] = [];
      const recover = () => resolveInitialDesignWriteRecovery(f.root, manifest, events, { emit: event => observed.push(event) });
      assert(recover().conflicts.has(relative(f.blueprintFile)), 'the author must restore the authoritative blueprint first');
      assert(fs.readFileSync(projection, 'utf8') === dirty && !observed.length, 'dirty sources cannot certify a recovery');
      const revision = YAML.parse(blueprint.toString('utf8'));
      revision.revision++;
      fs.writeFileSync(f.blueprintFile, YAML.stringify(revision));
      const reviewPrerequisite = (forQuestioning: boolean) => resolveInitialDesignWriteRecovery(f.root, manifest, [violation],
        { emit: event => observed.push(event), forQuestioning });
      assert(!reviewPrerequisite(false).review?.readableForQuestioning && fs.readFileSync(projection, 'utf8') === dirty,
        'an unrelated responsibility does not need to regenerate a review with pending bindings');
      const pending = reviewPrerequisite(true);
      const current = inspectBlueprintReview(f.root, feature);
      assert(!!pending.review?.readableForQuestioning && current.status === 'current' && !!current.sourceGaps?.length,
        'the questioner can read a current projection of trusted sources that records pending owner pointers');
      assert(!observed.length && fs.readFileSync(f.cuFile).equals(cu),
        'the pending pointers and original write violation do not count as recovered');
      assert(!!resolveInitialDesignWriteRecovery(f.root, manifest, [violation]).review?.readableForQuestioning,
        'the foreground can verify the same projection without writing');
      fs.writeFileSync(f.cuFile, 'unusable CU bytes');
      materializeBlueprintReview(f.root, feature);
      assert(inspectBlueprintReview(f.root, feature).status === 'current' && !reviewPrerequisite(true).review?.readableForQuestioning,
        'a projection generated from broken authority cannot be used even when its rendering is current');
      fs.writeFileSync(f.cuFile, cu);
      fs.writeFileSync(f.blueprintFile, blueprint);
      assert(!recover().review && inspectBlueprintReview(f.root, feature).status === 'current', 'rebuild must reach current without the old bytes');
      assert(fs.readFileSync(f.blueprintFile).equals(blueprint) && fs.readFileSync(f.cuFile).equals(cu), 'canonical facts retain their exact identity');
      assert(observed.length === 1 && observed[0].type === 'phase_write_observed', 'record the framework recovery separately from the violation');
      const other = path.join(f.root, 'doc/features/other/blueprint/component-blueprint.review.md');
      write(f.root, relative(other), dirty);
      fs.appendFileSync(f.blueprintFile, '\n# subsequent authorized change\n');
      const history = [...events.filter(event => event === violation), conflict(other, before), ...observed] as Parameters<typeof unresolvedPhaseWrites>[1];
      const unresolved = unresolvedPhaseWrites(f.root, history);
      assert(!unresolved.has(relative(projection)) && unresolved.has(relative(other)), 'old recovery persists and cannot clear an unrelated same-named file');
      fs.writeFileSync(projection, dirty);
      assert(unresolvedPhaseWrites(f.root, [...history, conflict(projection, before, '2026-11-24T12:01:00Z')]).has(relative(projection)),
        'a later violation creates a fresh recovery obligation');
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  });

  run(results, 'time-window-only drift does not block recovery; a proven unauthorized edit still requires current owner proof', () => {
    const root = makeHost();
    try {
      const file = '02-Feature/Card/src/main/ets/Card.ets';
      const hash = (value: string) => createHash('sha256').update(value).digest('hex');
      const events = [{ type: 'phase_write_violation', phase: 'work-unit-author', invoke_id: 'older-call', ts: '2026-11-19T12:00:00Z',
        violations: [{ path: file, pre_sha256: hash('previous signed bytes'), post_sha256: hash('untrusted'), owner: 'work-unit-author',
          violation: 'signed_input_drift', window: 'before_binding', authority_confirmed: false }] }];
      const current = { feature: FEATURE, frameworkRoot: FRAMEWORK_ROOT };
      write(root, file, 'new authority bytes');
      assert(!unresolvedPhaseWrites(root, events, current).size, 'historical time windows cannot establish writer identity');
      events[0].violations = [{ ...events[0].violations[0], violation: 'outside_authority', authority_confirmed: true }];
      const blocked = () => unresolvedPhaseWrites(root, events, current).has(file);
      assert(blocked(), 'changing the hash does not resolve the conflict');
      const recovered = (preimage: string) => unresolvedPhaseWrites(root, [...events,
        { type: 'agent_invoke_start', phase: 'work-unit-author', invoke_id: 'recovered-author' },
        { type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: 'recovered-author',
          owned: [{ path: file, pre_sha256: hash(preimage), post_sha256: hash('new authority bytes') }] } as never], current).has(file);
      assert(recovered('untrusted'), 'a writer starting from untrusted bytes does not settle a conflict');
      assert(!recovered('previous signed bytes'), 'the owning invocation starting from the signed preimage settles the conflict');
    } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
  });

  run(results, '4c8d73b1 generated ownership requires this invocation writer chain and preserves its exact preimage', () => {
    const root = makeHost();
    try {
      const file = 'doc/component-index.yaml', invokeId = 'work-unit-author-i1';
      const hash = (text: string) => createHash('sha256').update(text).digest('hex');
      const start = { type: 'agent_invoke_start', phase: 'work-unit-author', invoke_id: invokeId };
      const produced = (before: string, after: string) => ({ type: 'phase_write_observed', phase: 'work-unit-author', invoke_id: invokeId,
        producer: 'component-index', produced: [{ path: file, pre_sha256: hash(before), post_sha256: hash(after), preimage_base64: Buffer.from(before).toString('base64') }] });
      const first = produced('dirty user preimage', 'current source inventory');
      const second = produced('current source inventory', 'new source inventory');
      const change = { path: file, how: 'modified' as const, preSha256: hash('dirty user preimage'), postSha256: hash('new source inventory') };
      const proves = (events: Array<Record<string, any>>, delta = change) => isProducedPhaseChange(root, 'work-unit-author', delta, { events, invokeId });
      assert(proves([start, first, second]), 'two real generated updates preserve their actual dirty predecessor');
      assert(!proves([start]), 'a current-looking path without a producer is not owned');
      assert(!proves([start, first, second], { ...change, postSha256: hash('author mixed a row') }), 'later author bytes remain a violation');
      assert(!proves([start, produced('author changed it first', 'new source inventory')]), 'a producer must not hide prior author mutation');
      assert(!proves([start, first, produced('unobserved concurrent bytes', 'new source inventory')]), 'unknown concurrent changes cannot bridge the chain');
      assert(!proves([start, { ...first, invoke_id: 'work-unit-author-i0' }, second]), 'old invocation proof cannot carry a restore instruction into this invocation');
      assert(!proves([start, { ...first, produced: first.produced.map(row => ({ ...row, preimage_base64: Buffer.from('guessed HEAD bytes').toString('base64') })) }, second]), 'guessed restoration bytes cannot be proof');
      const boundary = resolve(root, CHAIN, 'author', constructionScope());
      assert(classifyPhaseInvocationChanges(boundary, 'work-unit-author', [change], { events: [start, first, second], invokeId }).violations.length === 0,
        'the production attribution caller consumes writer facts');
      assert(classifyPhaseInvocationChanges(boundary, 'work-unit-author', [change]).violations.length === 1,
        'legacy records without writer facts retain the original write protection');
    } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  });

  run(results, 'RC11 current unit owns unpredicted implementation resources while review remains read-only', () => {
    const root = makeHost();
    try {
      const resources = ['element/color.json', 'element/string.json', 'profile/route_map.json']
        .map(file => `02-Feature/Card/src/main/resources/base/${file}`);
      const boundary = resolve(root, CHAIN, 'author', constructionScope());
      const before = capturePhaseInvocationSnapshot(boundary);
      for (const resource of resources) {
        assert(resolvePhasePathOwnership(boundary, resource).owner === 'coding' && workUnitMayWritePath(boundary, resource), resource);
        write(root, resource, JSON.stringify({ current: 'implementation resource' }));
      }
      const diff = diffPhaseInvocationSnapshots(before, capturePhaseInvocationSnapshot(boundary));
      assert(diff.kind === 'changed', 'actual resource creation must be observed');
      if (diff.kind !== 'changed') return;
      assert(resources.every(file => diff.changes.some(change => change.path === file)), 'all three real resource kinds must remain in the write observation');
      assert(classifyPhaseInvocationChanges(boundary, 'coding', diff.changes).violations.length === 0, 'unpredicted resources within the authorized module are legitimate implementation');
      const reviewer = resolve(root, CHAIN, 'verifier', constructionScope());
      assert(classifyPhaseInvocationChanges(reviewer, 'review', diff.changes).violations.length === resources.length, 'independent review cannot acquire resource write authority');
      assert(!workUnitMayWritePath(boundary, '02-Feature/Other/src/main/resources/base/element/string.json'), 'an unrelated module remains outside the unit');
    } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  });

  run(results, 'absent watch root is observable; permission failure matters for signed inputs only', () => {
    const root = makeHost();
    const boundary = { ...resolve(root, CHAIN, 'verifier'), protectedRoots: ['not-created'] };
    const nativeFs = require('fs') as typeof import('fs');
    const descriptor = Object.getOwnPropertyDescriptor(nativeFs, 'lstatSync')!;
    try {
      const before = capturePhaseInvocationSnapshot(boundary);
      assert(!before.failureReason && before.entries.length === 0, 'a source directory not yet created is not an unreadable input');
      write(root, 'not-created/source.txt', 'actual unauthorized write');
      const after = capturePhaseInvocationSnapshot(boundary);
      const diff = diffPhaseInvocationSnapshots(before, after);
      assert(diff.kind === 'changed' && diff.changes.some(change => change.path === 'not-created/source.txt'), 'later creation must be observed');
      if (diff.kind === 'changed') assert(classifyPhaseInvocationChanges(boundary, 'coding', diff.changes).violations.length === 1,
        'absence never grants a verifier write authority');
      Object.defineProperty(nativeFs, 'lstatSync', { ...descriptor, value: (file: fs.PathLike, ...args: unknown[]) => {
        if (path.resolve(String(file)) === path.join(root, 'not-created')) throw Object.assign(new Error('actual read denied'), { code: 'EACCES' });
        return Reflect.apply(descriptor.value, nativeFs, [file, ...args]);
      } });
      const denied = capturePhaseInvocationSnapshot(boundary);
      assert(!denied.failureReason, 'an unrelated unreadable tree cannot reject a handback');
      const signed = capturePhaseInvocationSnapshot({ ...boundary, immutableInputPaths: ['not-created'] });
      assert(!!signed.failureReason && diffPhaseInvocationSnapshots(before, signed).kind === 'unverifiable',
        'an unreadable signed input cannot be treated as a clean snapshot');
    } finally { Object.defineProperty(nativeFs, 'lstatSync', descriptor); fs.rmSync(root, { recursive: true, force: true }); }
  });

  run(results, 'contract/artifact/scope/profile resolvers yield the canonical owners', () => {
    const root = makeHost();
    const boundary = resolve(root);
    assert(resolvePhasePathOwnership(boundary, '02-Feature/Card/src/main/ets/NewCard.ets').owner === 'coding',
      'new source under the in-scope module must be coding-owned');
    assert(resolvePhasePathOwnership(boundary, '02-Feature/Card/src/ohosTest/ets/test/New.test.ets').owner === 'ut',
      'profile UT roots must override the broader coding module prefix');
    assert(resolvePhasePathOwnership(boundary, `doc/features/${FEATURE}/testing/screens/home.png`).owner === 'testing',
      'testing workspace must be testing-owned');
  });

  run(results, 'a shared packages directory: an original Scope of Pay opens only that package, and its product and test writers stay apart', () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'phase-packages-')));
    const packages = { Pay: 'packages/checkout', Core: 'packages/checkout/core', Card: 'packages/card' };
    const source = (name: keyof typeof packages) => `${packages[name]}/src/main/ets/Added.ets`;
    const test = (name: keyof typeof packages) => `${packages[name]}/src/ohosTest/ets/test/Added.test.ets`;
    try {
      write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.1', project_name: 'packages', project_profile: { name: 'hmos-app' } }));
      write(root, 'build-profile.json5', JSON.stringify({ modules: Object.entries(packages).map(([name, srcPath]) => ({ name, srcPath: './' + srcPath })) }));
      for (const name of Object.keys(packages) as Array<keyof typeof packages>) { write(root, source(name), ''); write(root, test(name), ''); }
      write(root, 'packages/deploy/run.ets', '');
      // The contract names a sibling and moves Pay onto it; neither may widen what the original request left open.
      write(root, `doc/features/${FEATURE}/contracts.yaml`, 'modules:\n  - { name: Card, package_path: packages/card }\n  - { name: Pay, package_path: packages/card }\n');
      clearFrameworkConfigCache();
      const options = (scope: string) => ({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: FEATURE, phaseOrder: CHAIN,
        track: 'full' as const, profileDir: path.join(FRAMEWORK_ROOT, 'profiles', 'hmos-app'), executionRole: 'author' as const, executionScope: constructionScope(),
        originalRequirement: scope && `# Scope\n\`\`\`yaml\n${scope.includes(':') ? scope : `in_scope_modules: [${scope}]\nout_of_scope_modules: []\nrationale: 只改结算`}\n\`\`\`\n` });
      const boundary = (scope: string) => resolvePhaseWriteBoundary(options(scope));
      const owners = (resolution: PhaseWriteBoundaryResolution, files: string[]) => JSON.stringify(files.map(file => resolvePhasePathOwnership(resolution, file).owner));
      const pay = boundary('Pay');
      assert(owners(pay, [source('Pay'), test('Pay')]) === '["coding","ut"]', `Pay: ${owners(pay, [source('Pay'), test('Pay')])}`);
      const outside = [source('Core'), test('Core'), source('Card'), test('Card'), 'packages/deploy/run.ets', 'build-profile.json5'];
      assert(outside.every(file => resolvePhasePathOwnership(pay, file).owner === null && !workUnitMayWritePath(pay, file)), `outside: ${owners(pay, outside)}`);
      const open = boundary('');
      const all = Object.keys(packages) as Array<keyof typeof packages>;
      assert(owners(open, all.map(source)) === '["coding","coding","coding"]' && owners(open, all.map(test)) === '["ut","ut","ut"]', 'without a Scope every real package keeps its own two writers');
      assert(resolvePhasePathOwnership(open, 'packages/deploy/run.ets').owner === null, 'an undeclared directory beside them has no product writer');
      const writable = (scope: string) => all.map(name => [source(name), test(name)].map(file => workUnitMayWritePath(boundary(scope), file) ? 1 : 0).join('')).join(' ');
      const lost = boundary('Ghost');
      assert(['coding', 'ut'].every(phase => lost.unresolvedSourcePhases.includes(phase)) && lost.diagnostics.some(row => row.includes('Ghost'))
        && writable('Ghost') === '00 00 00', 'a name with no place opens neither writer and says so: ' + writable('Ghost'));
      for (const [scope, expected] of [['out_of_scope_modules: [Card]', '11 11 00'], ['in_scope_modules: []\nout_of_scope_modules: [Card]\nrationale: request', '00 00 00'],
        ['in_scope_modules: [Pay]\nout_of_scope_modules: [Card]\nrationale: request', '11 00 00'], ['note: unrelated', '11 11 11']]) {
        assert(writable(scope) === expected, `${scope}: product and test writers of Pay, Core, Card are ${writable(scope)}`);
      }
      // Reading who produces a file is not limited by the request; repairing it is.
      const graph = readRepairResponsibilityContracts(options('Pay'));
      assert(owners(graph, all.map(test)) === '["ut","ut","ut"]' && !graph.unresolvedSourcePhases.includes('ut'), `graph: ${owners(graph, all.map(test))}`);
      const repair = (file: string) => resolveRepairResponsibility({ projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: FEATURE, contracts: graph,
        executionScope: constructionScope(), target: { files: [file] } });
      const [open_, closed] = [repair(test('Pay')), repair(test('Card'))];
      assert(open_.owner === 'ut' && open_.action === 'current' && closed.owner === 'ut' && closed.action === 'unavailable', JSON.stringify([open_, closed]));
      // A profile whose tests sit anywhere in a package: the package nested in Pay still answers for itself.
      const wide = resolvePhaseWriteBoundary({ ...options('Pay'), resolveUtSourceRoots: (projectRoot, modules) => modules.map(module => path.join(projectRoot, module.package_path)) });
      assert(workUnitMayWritePath(wide, test('Pay')) && !workUnitMayWritePath(wide, test('Core')) && !workUnitMayWritePath(wide, test('Card')), 'a wide test root stops at the nested package');
    } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  });

  run(results, 'ownership never grants source writes without approved duties and completed duties retain their original domains', () => {
    const root = makeHost();
    const source = '02-Feature/Card/src/main/ets/Card.ets', test = '02-Feature/Card/src/ohosTest/ets/test/Card.test.ets';
    const options = { projectRoot: root, frameworkRoot: FRAMEWORK_ROOT, feature: FEATURE, phaseOrder: ['review'], track: 'full' as const,
      profileDir: path.join(FRAMEWORK_ROOT, 'profiles', 'hmos-app'), executionRole: 'author' as const,
      resolveUtSourceRoots: (projectRoot: string) => [path.join(projectRoot, '02-Feature/Card/src/ohosTest')] };
    try {
      const graph = readRepairResponsibilityContracts(options);
      assert(resolvePhasePathOwnership(graph, source).owner === 'coding' && resolvePhasePathOwnership(graph, test).owner === 'ut',
        'read-only work must retain complete producer knowledge without acquiring their write grants');
      const review: ExecutionScope = { ...constructionScope(), phase_chain: ['review'], obligations: [
        { id: 'review', kind: 'code-review', owner_phase: 'review', applicability: 'required', reason: 'review existing source', basis: [] },
      ] };
      const readonly = resolvePhaseWriteBoundary({ ...options, executionScope: review });
      const pre = capturePhaseInvocationSnapshot(readonly);
      write(root, source, 'export class Card { unauthorized = true; }\n');
      write(root, test, 'export const unauthorizedTest = true;\n');
      write(root, `doc/features/${FEATURE}/review/review-report.md`, '# Actual review\n');
      const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(readonly));
      assert(diff.kind === 'changed' && diff.changes.length === 3, 'ungranted sources stay watched even without product-layer roots');
      if (diff.kind !== 'changed') return;
      const changes = classifyPhaseInvocationChanges(readonly, 'work-unit-author', diff.changes);
      assert(changes.allowed.length === 1 && changes.violations.length === 2
        && [source, test].every(file => changes.violations.some(row => row.path === file && row.violation === 'outside_authority')),
      'review evidence remains writable but neither implementation nor tests may be changed');
      const unitOnly = constructionScope(); unitOnly.obligations = unitOnly.obligations.filter(item => item.kind === 'unit-evidence');
      const testsOnly = resolvePhaseWriteBoundary({ ...options, executionScope: unitOnly });
      assert(workUnitMayWritePath(testsOnly, test) && !workUnitMayWritePath(testsOnly, source), 'unit evidence grants its original test domain, not product source');
      const completed = constructionScope(); completed.phase_chain = [];
      completed.reused_phases = completed.obligations.map(item => {
        const proof = { phase: item.owner_phase, run_id: 'prior', evidence_manifest_aggregate: 'b'.repeat(64) };
        item.satisfied_by = [proof]; return { phase: item.owner_phase, obligation_ids: [item.id], evidence_refs: [proof] };
      });
      const reusable = resolvePhaseWriteBoundary({ ...options, executionScope: completed });
      assert(workUnitMayWritePath(reusable, source) && workUnitMayWritePath(reusable, test), 'done/reused code and test duties retain their original source grants');
      const unknown = constructionScope(); unknown.obligations.forEach(item => { item.applicability = 'unknown'; });
      assert(!workUnitMayWritePath(resolvePhaseWriteBoundary({ ...options, executionScope: unknown }), source)
        && !workUnitMayWritePath(resolvePhaseWriteBoundary(options), test), 'unknown or missing scope cannot gain source writes from a method or ownership graph');
    } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  });

  run(results, 'unknown custom phase and unregistered new paths resolve to no owner without an owner manifest', () => {
    const root = makeHost();
    const boundary = resolve(root, [...CHAIN, 'custom-export']);
    assert(boundary.diagnostics.some((item) => item.includes('custom-export') && item.includes('read-only')),
      `custom phase diagnostic missing: ${boundary.diagnostics.join(' | ')}`);
    const ownership = resolvePhasePathOwnership(boundary, `doc/features/${FEATURE}/custom-export/new.bin`);
    assert(ownership.status === 'none' && ownership.owner === null, 'unregistered custom output must have no owner');
  });

  run(results, 'multiple owners are reported explicitly with both candidates retained', () => {
    const root = makeHost();
    const boundary = resolve(root);
    const source = resolvePhasePathOwnership(boundary, '02-Feature/Card/src/main/ets/NewCard.ets');
    const ambiguous: PhaseWriteBoundaryResolution = {
      ...boundary,
      domains: [...boundary.domains, {
        owner: 'review',
        kind: 'artifact',
        match: 'exact',
        path: source.path,
        source: 'test duplicate producer',
      }],
    };
    const ownership = resolvePhasePathOwnership(ambiguous, source.path);
    assert(ownership.status === 'multiple', `expected multiple, got ${JSON.stringify(ownership)}`);
    assert(ownership.ownerCandidates.includes('coding') && ownership.ownerCandidates.includes('review'),
      'both candidate owners must be retained');
  });

  run(results, 'pre-existing dirty bytes are not attributed and runner projections/reports are excluded', () => {
    const root = makeHost();
    const boundary = resolve(root);
    // acceptance is already dirty before the invocation; no byte change follows.
    const pre = capturePhaseInvocationSnapshot(boundary);
    write(root, `doc/features/${FEATURE}/plan/reports/summary.json`, '{"verdict":"PASS"}\n');
    write(root, `doc/features/${FEATURE}/next.json`, '{"action":"run_phase"}\n');
    const post = capturePhaseInvocationSnapshot(boundary);
    const diff = diffPhaseInvocationSnapshots(pre, post);
    assert(diff.kind === 'clean', `unchanged dirty input and runner projections must be clean: ${JSON.stringify(diff)}`);
  });

  run(results, 'a legacy unregistered projection is observed with its preimage and postimage', () => {
    const root = makeHost();
    const boundary = resolve(root);
    const pre = capturePhaseInvocationSnapshot(boundary);
    write(root, `doc/features/${FEATURE}/acceptance.yaml`, 'feature: owner-fixture\ncriteria:\n  - changed-by-plan\n');
    const post = capturePhaseInvocationSnapshot(boundary);
    const diff = diffPhaseInvocationSnapshots(pre, post);
    assert(diff.kind === 'changed', `expected changed snapshot: ${JSON.stringify(diff)}`);
    if (diff.kind !== 'changed') return;
    const classified = classifyPhaseInvocationChanges(boundary, 'coding', diff.changes);
    const observed = classified.observed.find((item) => item.path.endsWith('/acceptance.yaml'));
    assert(observed?.owner === null && !classified.violations.length, JSON.stringify(classified));
    assert(/^[0-9a-f]{64}$/.test(observed?.preSha256 ?? '') && /^[0-9a-f]{64}$/.test(observed?.postSha256 ?? ''),
      'diagnostic must retain safe pre/post hashes');
  });

  run(results, 'coding source is allowed and a cross-phase source write defers to its checker', () => {
    const root = makeHost();
    const boundary = resolve(root);
    const pre = capturePhaseInvocationSnapshot(boundary);
    write(root, '02-Feature/Card/src/main/ets/NewCard.ets', 'export class NewCard {}\n');
    write(root, '02-Feature/Card/src/ohosTest/ets/test/New.test.ets', 'export default function testNew() {}\n');
    const post = capturePhaseInvocationSnapshot(boundary);
    const diff = diffPhaseInvocationSnapshots(pre, post);
    assert(diff.kind === 'changed', 'two source additions must be visible');
    if (diff.kind !== 'changed') return;
    const classified = classifyPhaseInvocationChanges(boundary, 'coding', diff.changes);
    assert(classified.allowed.some((item) => item.path.endsWith('/NewCard.ets')), 'coding source addition should be allowed');
    // plan 1741b6f2 T1: a source-role cross-phase write still resolves its owner and stays
    // fully auditable, but it no longer pre-empts the graded checker disposition.
    const utWrite = classified.observed.find((item) => item.path.endsWith('/New.test.ets'));
    assert(utWrite?.owner === 'ut' && utWrite.disposition === 'deferred_to_checker',
      `UT source addition during coding must be observed and deferred: ${JSON.stringify(classified.observed)}`);
    assert(!classified.violations.some((item) => item.path.endsWith('/New.test.ets')),
      'a source-role cross-phase write must not raise a write violation');
  });

  // plan f3b8d261 W1：UT 承接事实只可能来自 UT 调用——UT 写自己的测试根被分类为 allowed 且带
  // source 角色（runtime 据此落 `owned`）；同一路径由 coding 写，仍是 observed/deferred（上一条不改）。
  run(results, 'W1 a UT invocation writing its test root is allowed with a source role; coding writing it stays observed', () => {
    const root = makeHost();
    const boundary = resolve(root);
    const rel = '02-Feature/Card/src/ohosTest/ets/test/New.test.ets';
    const pre = capturePhaseInvocationSnapshot(boundary);
    write(root, rel, 'export default function testNew() {}\n');
    const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
    assert(diff.kind === 'changed', 'UT addition must be visible');
    if (diff.kind !== 'changed') return;
    const asUt = classifyPhaseInvocationChanges(boundary, 'ut', diff.changes);
    const owned = asUt.allowed.find((item) => item.path === rel);
    assert(owned?.owner === 'ut' && owned.roles.some((role) => role.kind === 'source'),
      `UT write must be allowed with a source role: ${JSON.stringify(asUt)}`);
    assert(/^[0-9a-f]{64}$/.test(owned?.postSha256 ?? ''), 'allowed UT write must keep its post hash');
    const asCoding = classifyPhaseInvocationChanges(boundary, 'coding', diff.changes);
    assert(!asCoding.allowed.some((item) => item.path === rel), 'coding must never be allowed the UT root');
    assert(asCoding.observed.find((item) => item.path === rel)?.disposition === 'deferred_to_checker',
      `coding writing the UT root must stay observed/deferred: ${JSON.stringify(asCoding)}`);
  });

  run(results, 'UT write replay consumes all owned rows and only a later real UT write can re-establish its fact', () => {
    const target = 'app/tests/target.test.ts';
    const original = { type: 'phase_write_observed', phase: 'ut', owned: [{ path: target, post_sha256: 'a'.repeat(64) }] };
    const overwrite = { type: 'phase_write_observed', phase: 'coding', observations: [], owned: [
      ...Array.from({ length: 55 }, (_, i) => ({ path: `app/tests/other-${i}.test.ts`, post_sha256: 'b'.repeat(64) })),
      { path: target, post_sha256: 'a'.repeat(64) },
    ] };
    const facts = replayUtOwnedWrites([original, overwrite]);
    assert(facts.get(target)?.voidedBy === 'coding', 'an owned coding rewrite past row 50 must void the earlier producer fact even at the same bytes');
    assert(!facts.has('app/tests/other-0.test.ts'), 'a non-UT owned write cannot create a UT fact');
    const restored = replayUtOwnedWrites([original, overwrite, { ...original, owned: [{ path: target, post_sha256: 'c'.repeat(64) }] }]);
    assert(restored.get(target)?.sha256 === 'c'.repeat(64) && !restored.get(target)?.voidedBy, 'a new valid UT producer may establish the current fact');
    const legacy = replayUtOwnedWrites([original, { type: 'phase_write_observed', phase: 'testing', observations: [{ path: target }] }]);
    assert(legacy.get(target)?.voidedBy === 'testing', 'legacy observation replay keeps its existing semantics');
  });

  run(results, 'a managed shell edit observes projection and new outside drafts, and preserves real path grants and exclusions', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-write-outcomes-'));
    try {
      write(root, 'src/main.ts', 'export const n = 1;');
      write(root, 'other/existing.ts', 'export const m = 1;');
      write(root, 'design.md', 'design');
      write(root, 'user.md', 'original');
      const boundary: PhaseWriteBoundaryResolution = { projectRoot: root, feature: 'fixture', phaseOrder: [], executionRole: 'author',
        domains: [{ owner: 'work-unit-author', kind: 'source', path: 'src', match: 'prefix', source: 'request' }],
        protectedRoots: [], diagnostics: [], unresolvedSourcePhases: [], observeNewPaths: true, observedWritePaths: ['design.md'],
        immutableInputPaths: ['user.md'], excludedWritePaths: ['other/excluded'] };
      const options = { wholeProject: true };
      const pre = capturePhaseInvocationSnapshot(boundary, options);
      write(root, 'src/main.ts', 'export const n = 2;');
      write(root, 'other/existing.ts', 'export const m = 2;');
      write(root, 'design.md', 'updated projection');
      write(root, 'other/draft.md', 'new draft');
      write(root, 'other/excluded/new.md', 'excluded');
      write(root, 'user.md', 'modified original');
      const windows = phaseWriteWindows(pre, pre, capturePhaseInvocationSnapshot(boundary, options));
      assert(windows.kind === 'checked', 'the shell delta is readable');
      if (windows.kind !== 'checked') return;
      const classified = classifyPhaseInvocationChanges(boundary, 'work-unit-author', windows.returned);
      assert(JSON.stringify(classified.allowed.map(row => row.path)) === JSON.stringify(['src/main.ts']), 'only the product file is owned');
      assert(JSON.stringify(classified.observed.map(row => row.path).sort()) === JSON.stringify(['design.md', 'other/draft.md']), 'projection and draft are observed');
      const conflicts = invocationWriteConflicts(boundary, windows).map(row => row.path).sort();
      assert(JSON.stringify(conflicts) === JSON.stringify(['other/excluded/new.md', 'other/existing.ts', 'user.md']), JSON.stringify(conflicts));
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  run(results, 'an unrestricted delivery observes existing incidental changes while protected inputs remain enforceable', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'managed-write-refresh-'));
    try {
      const incidental = ['.hylyre/venv/first', '.hylyre/venv/second', 'notes/scratch.txt', 'src/requests/current/notes.md'];
      const independentOriginal = 'src/requests/current/goal-runs/initial/independent.json';
      const protectedFiles = ['src/requests/earlier/notes.md', 'framework/source.ts', '.dsh/rules/safety.md', 'doc/request.md',
        'assets/reference.png', 'doc/decisions.md', independentOriginal, 'excluded/existing.txt', 'AGENTS.override.md', 'src/tools/AGENTS.md'];
      for (const file of [...incidental, ...protectedFiles, 'src/main.ts']) write(root, file, 'before');
      write(root, 'framework.local.json', '{"schema_version":"1.0","toolchain":{"probe":{"last_attempt":{"summary":"before"}}}}');
      const boundary: PhaseWriteBoundaryResolution = { projectRoot: root, feature: 'current', phaseOrder: [], executionRole: 'author',
        domains: [{ owner: 'work-unit-author', kind: 'source', path: 'src', match: 'prefix', source: 'request', excludedPrefixes: ['src/requests'] }],
        protectedRoots: fs.readdirSync(root), diagnostics: [], unresolvedSourcePhases: [],
        observeNewPaths: true, unrestrictedDelivery: { requirementsRoot: 'src/requests', currentRequirement: 'src/requests/current' },
        immutableInputPaths: ['framework', '.dsh', 'doc/request.md', 'assets/reference.png', 'doc/decisions.md', independentOriginal],
        excludedWritePaths: ['excluded'] };
      const options = { wholeProject: true, strictRead: true, includeFiles: boundary.immutableInputPaths };
      const restricted = { ...boundary, observeNewPaths: false, unrestrictedDelivery: undefined,
        domains: [{ ...boundary.domains[0], path: 'src/main.ts', match: 'exact' as const }] };
      const verifier = { ...boundary, executionRole: 'verifier' as const, observeNewPaths: undefined, domains: [] };
      const pre = capturePhaseInvocationSnapshot(boundary, options);
      const verifierPre = capturePhaseInvocationSnapshot(verifier, options);
      for (const file of [...incidental, ...protectedFiles, 'src/main.ts']) write(root, file, 'after');
      write(root, 'framework.local.json', '{"schema_version":"1.0","toolchain":{"probe":{"last_attempt":{"summary":"after"}}}}');
      const windows = phaseWriteWindows(pre, pre, capturePhaseInvocationSnapshot(boundary, options));
      assert(windows.kind === 'checked', 'the author return must be readable');
      if (windows.kind !== 'checked') return;
      const author = classifyPhaseInvocationChanges(boundary, 'work-unit-author', windows.returned);
      assert(author.allowed.length === 1 && author.allowed[0].path === 'src/main.ts', 'product bytes must stay owned');
      const expectedObserved = [...incidental, 'framework.local.json'].sort();
      assert(JSON.stringify(author.observed.map(row => row.path).sort()) === JSON.stringify(expectedObserved), JSON.stringify(author.observed));
      assert(author.observed.every(row => row.owner === null && row.roles.length === 0), 'incidental changes must stay unattributed');
      assert(JSON.stringify(invocationWriteConflicts(boundary, windows, options).map(row => row.path).sort())
        === JSON.stringify(protectedFiles.sort()), 'the existing requirements, user inputs, release, permissions, evidence and exclusions must still block');
      const restrictedConflicts = invocationWriteConflicts(restricted, windows, options).map(row => row.path);
      assert(expectedObserved.every(file => restrictedConflicts.includes(file)), 'a file-limited author cannot use the unbounded observation');
      const verifierDiff = diffPhaseInvocationSnapshots(verifierPre, capturePhaseInvocationSnapshot(verifier, options));
      assert(verifierDiff.kind === 'changed' && classifyPhaseInvocationChanges(verifier, 'work-unit-verifier', verifierDiff.changes)
        .violations.some(row => row.path === 'framework.local.json'), 'an independent verifier cannot modify host configuration');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  run(results, 'harness-written feature-root records are observed as unattributed, never violations', () => {
    const root = makeHost();
    const boundary = resolve(root);
    const pre = capturePhaseInvocationSnapshot(boundary);
    write(root, `doc/features/${FEATURE}/details.json`, '{"records":[]}\n');
    write(root, `doc/features/${FEATURE}/notes.md`, '# notes\n');
    write(root, `doc/features/${FEATURE}/testing/screens/home.png`, 'fixture');
    const post = capturePhaseInvocationSnapshot(boundary);
    const diff = diffPhaseInvocationSnapshots(pre, post);
    assert(diff.kind === 'changed', 'unregistered feature-root writes must stay visible');
    if (diff.kind !== 'changed') return;
    const classified = classifyPhaseInvocationChanges(boundary, 'testing', diff.changes);
    assert(classified.violations.length === 0,
      `unregistered paths must not be violations: ${JSON.stringify(classified.violations)}`);
    assert(classified.allowed.some(entry => entry.path === `doc/features/${FEATURE}/testing/screens/home.png`), 'testing retains its own workspace');
    for (const rel of ['details.json', 'notes.md']) {
      const item = classified.observed.find((entry) => entry.path.endsWith(rel));
      assert(item?.disposition === 'unattributed', `${rel} must be observed as unattributed`);
      assert(/^[0-9a-f]{64}$/.test(item?.postSha256 ?? ''), `${rel} must keep an auditable post hash`);
    }
  });

  run(results, 'a multi-owner path is observed rather than fail-closed', () => {
    const root = makeHost();
    const boundary = resolve(root);
    // Two owners for one path is a registry ambiguity, not agent misbehaviour.
    const contested = boundary.domains[0]?.path ?? '';
    assert(contested.length > 0, 'fixture must resolve at least one domain');
    const forged: PhaseWriteBoundaryResolution = {
      ...boundary,
      domains: [
        { owner: 'spec', kind: 'artifact', match: 'exact', path: contested, source: 'test:a' },
        { owner: 'plan', kind: 'artifact', match: 'exact', path: contested, source: 'test:b' },
      ],
    };
    const classified = classifyPhaseInvocationChanges(forged, 'coding', [
      { path: contested, how: 'modified', preSha256: 'a'.repeat(64), postSha256: 'b'.repeat(64) },
    ]);
    assert(classified.violations.length === 0, 'multi-owner must not be a violation');
    assert(classified.observed[0]?.disposition === 'unattributed',
      `multi-owner must be observed as unattributed: ${JSON.stringify(classified.observed)}`);
  });

  run(results, 'unit author writes implementation and test sources across methods without signing test results', () => {
    const root = makeHost();
    const boundary = resolve(root, CHAIN, 'author', constructionScope());
    const pre = capturePhaseInvocationSnapshot(boundary);
    write(root, '02-Feature/Card/src/main/ets/NewCard.ets', 'export const card = 1;\n');
    write(root, '02-Feature/Card/src/ohosTest/ets/test/New.test.ets', 'expect(card).assertEqual(1);\n');
    const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
    assert(diff.kind === 'changed', 'cross-method source changes must be captured');
    if (diff.kind !== 'changed') return;
    for (const method of ['coding', 'ut', 'testing']) {
      const result = classifyPhaseInvocationChanges(boundary, method, diff.changes);
      assert(result.allowed.length === 2 && result.violations.length === 0,
        `source writes cannot be restricted by method ${method}: ${JSON.stringify(result)}`);
      assert(result.allowed.some(row => row.owner === 'ut' && /^[0-9a-f]{64}$/.test(row.postSha256 ?? '')),
        'source producer and byte attribution must survive cross-method execution');
    }
    const guidance = renderPhaseWriteBoundaryGuidance(boundary, 'coding').join('\n');
    assert(guidance.includes('independent assessment') && !guidance.includes('New or changed test logic belongs to UT'),
      'author guidance must preserve independent assertion checks without phase-exclusive test authorship');
  });

  run(results, 'author Skill outputs remain writable while runner products are excluded and completion stays protected', () => {
    const root = makeHost();
    const boundary = { ...resolve(root, CHAIN, 'author', constructionScope()),
      immutableInputPaths: [`doc/features/${FEATURE}/context/original.md`] };
    const pre = capturePhaseInvocationSnapshot(boundary);
    const inputs = ['coding/notes.md', 'testing/scripts/smoke.ts', 'testing/inputs/cases.json', 'testing/test-plan.md'];
    const runnerProducts = ['testing/reports/run-1/hylyre/trace.json', 'ut/reports/coverage-evidence.json', 'testing/phase-state.json'];
    const protectedWrites = ['context/original.md'];
    for (const rel of [...inputs, ...runnerProducts, ...protectedWrites]) write(root, `doc/features/${FEATURE}/${rel}`, 'PASS\n');
    const post = capturePhaseInvocationSnapshot(boundary);
    const diff = diffPhaseInvocationSnapshots(pre, post);
    assert(diff.kind === 'changed', 'testing changes must be captured');
    if (diff.kind !== 'changed') return;
    const result = classifyPhaseInvocationChanges(boundary, 'testing', diff.changes);
    for (const rel of inputs) assert(result.allowed.some(row => row.path === `doc/features/${FEATURE}/${rel}`), `${rel} is an input`);
    for (const rel of runnerProducts) assert(!diff.changes.some(row => row.path === `doc/features/${FEATURE}/${rel}`), `${rel} is handled by its existing writer/checker`);
    for (const rel of protectedWrites) assert(result.violations.some(row => row.path === `doc/features/${FEATURE}/${rel}`
      && row.violation === 'outside_authority'), `${rel} stays protected`);
    const unauthorized = [`doc/features/${FEATURE}/ut/reports/coverage-evidence.json`,
      `doc/features/${FEATURE}/testing/reports/run-1/hylyre/trace.json`];
    const conflicts = invocationWriteConflicts(boundary, phaseWriteWindows(pre, pre, post), undefined, new Set(unauthorized));
    for (const file of unauthorized) assert(conflicts.some(row => row.path === file && row.violation === 'outside_authority'), `${file} remains protected`);

  });

  run(results, 'the author can leave a local design draft while original inputs, shared design and framework stay protected', () => {
    const root = makeHost();
    write(root, 'doc/architecture.md', '# Shared architecture\n');
    write(root, 'framework/runtime.ts', 'export const runtime = 1;\n');
    const draft = `doc/features/${FEATURE}/blueprint/component-blueprint.review.md`;
    const boundary = { ...resolve(root, CHAIN, 'author'), observedWritePaths: [draft],
      immutableInputPaths: [`doc/features/${FEATURE}/context/original.md`, 'doc/architecture.md'] };
    const paths = [draft, `doc/features/${FEATURE}/context/original.md`, 'doc/architecture.md', 'framework/runtime.ts', '02-Feature/Other/src/X.ets'];
    const result = classifyPhaseInvocationChanges(boundary, 'work-unit-author', paths.map(file => ({ path: file,
      how: 'modified' as const, preSha256: 'a'.repeat(64), postSha256: 'b'.repeat(64) })));
    assert(result.observed.length === 1 && result.observed[0].path === draft, 'the local draft is an observation');
    for (const file of paths.slice(1)) assert(result.violations.some(row => row.path === file), `${file} must remain protected`);
  });

  run(results, 'author runner exclusions do not relax independent verifier snapshots', () => {
    const root = makeHost();
    const boundary = resolve(root, CHAIN, 'author');
    const verifier = { ...boundary, executionRole: 'verifier' as const };
    const pre = capturePhaseInvocationSnapshot(boundary);
    const verifierPre = capturePhaseInvocationSnapshot(verifier);
    for (const rel of ['plan/reports/summary.json', 'plan/phase-state.json', 'next.json', '.current-phase.json']) {
      write(root, `doc/features/${FEATURE}/${rel}`, '{"actualTool":"PASS"}\n');
    }
    assert(diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary)).kind === 'clean',
      'actual self-check runner products must not become author writes');
    const verifierDiff = diffPhaseInvocationSnapshots(verifierPre, capturePhaseInvocationSnapshot(verifier));
    assert(verifierDiff.kind === 'changed' && classifyPhaseInvocationChanges(verifier, 'questioning', verifierDiff.changes).violations.length === 4,
      'independent read-only Q still cannot alter these files');
  });

  run(results, '只有本工程扩展目录根层的框架协作锁不进快照；别处、插件内和显式输入里的同名文件照常核对', () => {
    const native = require('fs') as { linkSync: typeof fs.linkSync; readdirSync: typeof fs.readdirSync };
    const { linkSync, readdirSync } = native;
    for (const [extensionDir, other] of [['doc/extensions', 'custom/plugins'], ['custom/plugins', 'doc/extensions']]) {
      const root = makeHost();
      const configFile = path.join(root, 'framework.config.json');
      if (extensionDir !== 'doc/extensions') {
        const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        config.paths.extension_dir = extensionDir;
        fs.writeFileSync(configFile, JSON.stringify(config));
        clearFrameworkConfigCache();
      }
      const lockRel = `${extensionDir}/.manifest.lock`;
      const input = 'src/.manifest.lock.json';
      const kept = [input, `${other}/.manifest.lock`, `${extensionDir}/ux/.manifest.lock`, `${extensionDir}/.manifest.lock.json`];
      for (const file of kept) write(root, file, 'original\n');
      const boundary = resolve(root, CHAIN, 'author');
      for (const role of [undefined, 'author', 'verifier'] as const) {
        const where = `${extensionDir} ${role}`;
        const snap = (includeFiles: string[] = []) => capturePhaseInvocationSnapshot(
          { ...boundary, executionRole: role, immutableInputPaths: [input, extensionDir] }, { wholeProject: true, strictRead: true, includeFiles });
        const before = snap();
        const clean = (after: ReturnType<typeof snap>, moment: string) => {
          assert(after.failureReason === null, `${where} ${moment}: ${after.failureReason}`);
          assert(diffPhaseInvocationSnapshots(before, after).kind === 'clean', `${where} ${moment}: 协作锁不是工程变化`);
        };
        // 名字都由真实的锁函数生成：占锁途中临时锁和主锁同时在盘上。
        let temporary = '';
        native.linkSync = ((from: string, to: string) => {
          linkSync(from, to);
          temporary = path.basename(from);
          clean(snap(), '占锁途中');
        }) as typeof fs.linkSync;
        let lock: ReturnType<typeof tryAcquireLock> = null;
        let releaseAction = () => {};
        try {
          lock = tryAcquireLock(path.join(root, lockRel), {});
          releaseAction = registerExtensionActionUse(path.join(root, extensionDir, 'ux'), 'ux', 'guide', process.pid);
        } finally { native.linkSync = linkSync; }
        assert(!!lock && temporary.startsWith('.manifest.lock.action.'), `${where}: 夹具应真的占到两把锁，实际 ${temporary}`);
        // 列目录时还在，去读时已被等锁的进程删掉；同样的事发生在插件里仍是读取失败。
        const vanishIn = (directory: string) => {
          native.readdirSync = ((dir: string, ...rest: []) => path.relative(path.join(root, directory), dir) === ''
            ? [...readdirSync(dir, ...rest), temporary] : readdirSync(dir, ...rest)) as typeof fs.readdirSync;
          try { return snap(); } finally { native.readdirSync = readdirSync; }
        };
        clean(vanishIn(extensionDir), '临时锁列出后消失');
        assert(!!vanishIn(`${extensionDir}/ux`).failureReason?.includes(`${extensionDir}/ux/${temporary}`), `${where}: 插件里的同名文件读不到仍要报失败`);
        assert(snap([lockRel]).entries.some(entry => entry.path === lockRel), `${where}: 点名要核的文件一律照核`);
        for (const file of kept) fs.appendFileSync(path.join(root, file), `${role}\n`);
        const changed = diffPhaseInvocationSnapshots(before, snap());
        assert(changed.kind === 'changed' && changed.changes.map(change => change.path).sort().join() === [...kept].sort().join(),
          `${where}: 四处同名文件的修改都要看得见，实际 ${JSON.stringify(changed)}`);
        releaseAction();
        releaseLock(path.join(root, lockRel), lock!.ownerId);
      }
      fs.writeFileSync(configFile, '{');
      const broken = capturePhaseInvocationSnapshot({ ...boundary, executionRole: 'verifier' }, { wholeProject: true, strictRead: true });
      assert(broken.failureReason === null, `配置被改坏时快照照常完成，这样才看得见是谁改坏的：${broken.failureReason}`);
      clearFrameworkConfigCache();
    }
  });

  run(results, 'author preflight excludes only the existing machine writer location and explicit protected inputs still win', () => {
    const root = makeHost();
    const file = harnessPreflightPath(root);
    const adjacent = path.join(path.dirname(file), 'framework-source.ts');
    write(root, path.relative(root, adjacent), 'export const value = 1;\n');
    const boundary = resolve(root, CHAIN, 'author');
    const verifier = { ...boundary, executionRole: 'verifier' as const };
    const protectedInput = { ...boundary, immutableInputPaths: [...(boundary.immutableInputPaths ?? []), file] };
    const pre = capturePhaseInvocationSnapshot(boundary);
    const verifierPre = capturePhaseInvocationSnapshot(verifier);
    const inputPre = capturePhaseInvocationSnapshot(protectedInput);
    emitHarnessPreflightGap(root, 'coding', { ok: false, code: 'deveco_toolchain_capability_failed', prerequisites: ['deveco_toolchain'],
      message: 'actual preflight gap', guidance_install: 'repair the fixture toolchain', guidance_stop: 'wait for the real prerequisite', evidence: [] });
    assert(diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary)).kind === 'clean', 'a genuine capability preflight writer is not an author mutation');
    assert(diffPhaseInvocationSnapshots(verifierPre, capturePhaseInvocationSnapshot(verifier)).kind === 'changed', 'read-only Q receives no preflight write grant');
    const originalDiff = diffPhaseInvocationSnapshots(inputPre, capturePhaseInvocationSnapshot(protectedInput));
    assert(originalDiff.kind === 'changed' && classifyPhaseInvocationChanges(protectedInput, 'coding', originalDiff.changes).violations.length === 1,
      'a bound original at the machine path must remain explicitly protected');
    fs.appendFileSync(adjacent, '// unauthorized framework write\n');
    const adjacentDiff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
    assert(adjacentDiff.kind === 'changed' && adjacentDiff.changes.length === 1
      && classifyPhaseInvocationChanges(boundary, 'coding', adjacentDiff.changes).violations.length === 1,
      'machine preflight output cannot exempt adjacent framework sources');
  });

  run(results, 'independent verifier may return only its exact result original', () => {
    const root = makeHost();
    const own = `doc/features/${FEATURE}/review/reports/invoke-1/result.json`;
    const boundary = { ...resolve(root), executionRole: 'verifier' as const, verifierResultPath: own };
    const paths = [own, `doc/features/${FEATURE}/review/reports/invoke-2/result.json`,
      '02-Feature/Card/src/main/ets/Card.ets', `doc/features/${FEATURE}/contracts.yaml`,
      `doc/features/${FEATURE}/feature-completion.json`];
    const result = classifyPhaseInvocationChanges(boundary, 'review', paths.map(file => ({ path: file,
      how: 'added' as const, preSha256: null, postSha256: 'b'.repeat(64) })));
    assert(result.allowed.length === 1 && result.allowed[0].path === own && result.violations.length === 4,
      'Q result transport must grant no product/design/evidence signing rights');
  });

  run(results, 'selected original requirements stay immutable without freezing unsuccessful candidates or read-only research dependencies', () => {
    const root = makeHost();
    const original = `doc/features/${FEATURE}/context/original.md`;
    const candidate = `doc/features/${FEATURE}/draft-notes.md`;
    const researched = '02-Feature/Card/src/main/ets/Card.ets';
    write(root, original, '# Original user request\n');
    const scope: ExecutionScope = { schema_version: '1.0', completion_target: 'feature', requested_results: ['delivery'],
      phase_chain: ['coding'], reused_phases: [], unresolved: [], policy_fingerprint: 'a'.repeat(64), obligations: [{
        id: 'implementation', kind: 'implementation', owner_phase: 'coding', applicability: 'required', reason: 'bound unit',
        basis: [original, researched].map((file, i) => ({ input_id: i === 0 ? 'requirement' : 'contracts',
          source: { kind: 'derive', provider_id: i === 0 ? 'derive.requirement' : 'derive.blueprint-contracts' },
          source_refs: [file], dependencies: [file, candidate].map(dependency => ({ path: path.join(root, dependency), exists: true, sha256: 'a'.repeat(64), role: 'derive' })),
          content_fingerprint: 'a'.repeat(64) })),
      }] };
    freezeFeatureExecutionScope({ projectRoot: root, feature: FEATURE, scope, candidateFingerprint: 'a'.repeat(64) });
    const boundary = { ...resolve(root, CHAIN, 'author'), observeNewPaths: true };
    assert(boundary.immutableInputPaths?.includes(original) === true && !boundary.immutableInputPaths?.includes(candidate)
      && !boundary.immutableInputPaths?.includes(researched), 'dependency attempts and research are not write authorization');
    const pre = capturePhaseInvocationSnapshot(boundary);
    write(root, original, '# Weakened request\n');
    write(root, candidate, '# local design candidate\n');
    write(root, researched, 'export class Card { improved = true; }\n');
    const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
    assert(diff.kind === 'changed' && diff.changes.length === 3,
      'bound input protection must not vanish because its directory is named context');
    if (diff.kind !== 'changed') return;
    const writes = classifyPhaseInvocationChanges(boundary, 'coding', diff.changes);
    assert(writes.violations.length === 1 && writes.violations[0].path === original
      && writes.allowed.some(item => item.path === researched) && writes.observed.some(item => item.path === candidate),
      'the original stays protected, existing source is owned and the newly added draft is observed');
  });

  run(results, 'a construction window observes its own canonical design text and still protects the shared source', () => {
    const f = blueprintFixture();
    try {
      const source = 'src/ledger/UnitSource.ts';
      write(f.root, source, 'export const value = 1;\n');
      const shared = 'doc/shared-contract.yaml';
      write(f.root, shared, 'contract: original\n');
      const blueprint = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
      blueprint.design_views.find((view: { view_id: string }) => view.view_id === 'development').nodes[0].source_ref = shared;
      blueprint.design_views.find((view: { view_id: string }) => view.view_id === 'logical').nodes[0].current_state_ref = source;
      fs.writeFileSync(f.blueprintFile, YAML.stringify(blueprint)); f.bind();
      const resolution = resolvePhaseWriteBoundary({ projectRoot: f.root, frameworkRoot: FRAMEWORK_ROOT, feature: f.feature,
        phaseOrder: CHAIN, track: 'full', profileDir: path.join(FRAMEWORK_ROOT, 'profiles/generic'),
        executionRole: 'author', executionScope: constructionScope(), constructionModules: [{ name: 'ledger', package_path: 'src/ledger' }] });
      const files = [f.blueprintFile, f.cuFile].map(file => path.relative(f.root, file).replace(/\\/g, '/'));
      const boundary = { ...resolution, observedWritePaths: files, immutableInputPaths: resolution.immutableInputPaths?.filter(file => !files.includes(file)) };
      assert(boundary.immutableInputPaths?.includes(shared) === true && !boundary.immutableInputPaths?.includes(source),
        'shared declared source fragments stay protected while ordinary implementation research remains editable');
      const pre = capturePhaseInvocationSnapshot(boundary);
      write(f.root, source, 'export const value = 2;\n');
      fs.appendFileSync(f.blueprintFile, '\n# unauthorized shared write\n');
      fs.appendFileSync(f.cuFile, '\n# unauthorized canonical write\n');
      write(f.root, shared, 'contract: unauthorized\n');
      const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary));
      assert(diff.kind === 'changed', JSON.stringify(diff));
      if (diff.kind !== 'changed') return;
      const classified = classifyPhaseInvocationChanges(boundary, 'work-unit-author', diff.changes);
      assert(classified.allowed.length === 1 && classified.observed.length === 2 && classified.violations.length === 1, JSON.stringify(classified));
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
  });

  run(results, 'an explicitly cited independent original stays protected inside runtime output directories', () => {
    const root = makeHost();
    const runDir = `doc/features/${FEATURE}/goal-runs/current`;
    const completion = `${runDir}/phases/work-unit-verifier/i1/construction-output.txt`;
    const boundary = { ...resolve(root, CHAIN, 'author'),
      immutableInputPaths: [completion] };
    const options = { runtimeExcluded: [runDir] };
    const pre = capturePhaseInvocationSnapshot(boundary, options);
    write(root, `${runDir}/events.jsonl`, '{"type":"real_runtime_event"}\n');
    write(root, completion, '{"verdict":"PASS"}\n');
    const diff = diffPhaseInvocationSnapshots(pre, capturePhaseInvocationSnapshot(boundary, options));
    assert(diff.kind === 'changed' && diff.changes.length === 1 && diff.changes[0].path === completion,
      `explicit independent original cannot be hidden by its parent runtime exclusion: ${JSON.stringify(diff)}`);
    if (diff.kind !== 'changed') return;
    const result = classifyPhaseInvocationChanges(boundary, 'coding', diff.changes);
    assert(result.violations.length === 1 && result.violations[0].violation === 'outside_authority',
      'writing the actual completion original must be rejected');
  });

  return results;
}
