import { runUnitCasesAsync } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';
import assert from 'assert';
import { execFileSync, spawn, spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { once } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { mock } from 'node:test';
import * as YAML from 'yaml';

import { clearFrameworkConfigCache } from '../../config';
import { loadInstanceExtensions } from '../../extension-loader';
import { detectRepoLayout } from '../../repo-layout';
import { ensureConsumerFrameworkTree } from '../utils/layout-test-helper';
import { prepareDesignExtensions } from '../../scripts/utils/design-extension-preparation';
import { DESIGN_SOURCE_TIMING, resolveDesignExtensionBindings, runDesignExtensionAction, REQUEST_DELIVERY_TIMING } from '../../scripts/utils/design-extension-action';
import { changeExtension, cleanupDeletedExtensionPlugins, prepareExtensionPlugins, withExtensionWrite, type ExtensionMutation } from '../../scripts/utils/extension-lifecycle';
import { formatExtensionInspection, inspectInstanceExtensions, type ExtensionInspection } from '../../scripts/utils/extension-inspect';
import { inspectExtensionRequest, recordExtensionManagementWrites } from '../../scripts/utils/extension-requests';
import { acceptSessionExecution, capturePhaseBinding, issueSessionExecution, readSessionWriteWindows, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { preparePhaseExtensionInputs, readExtensionVerifierKnowledge, sameExtensionVerifierKnowledge, onlyExtensionVerifierKnowledgeDrift, type ExtensionVerifierKnowledge } from '../../scripts/utils/extension-runtime';
import { publishExtensionVerifierRequest } from '../../scripts/utils/extension-author-issuance';
import { loadAuthoritativeEvents } from '../../scripts/utils/goal-runner-phase';
import { casAcquireRunOwner, ensureRunControl } from '../../scripts/utils/goal-run-control';
import { isLockStale, readLockRecord, releaseLock, RUN_LOCK_NAME } from '../../scripts/utils/goal-run-lock';
import { writeExtensionFileAtomic, type ExtensionFileChange } from '../../scripts/utils/extension-files';
import { readExtensionQuery } from '../../scripts/utils/extension-read';
import { capturePhaseInvocationSnapshot, invocationWriteConflicts, type PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { buildGoalManifestFromInput, buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { deriveChangeUnitFeatureId } from '../../scripts/utils/change-unit-path';

const frameworkRoot = detectRepoLayout(__dirname).frameworkRoot;
const at = 'component-design.before_discovery@1';

function write(file: string, bytes: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

async function inProject(body: (projectRoot: string, source: string, extensionDir: string) => void | Promise<void>): Promise<void> {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-extension-lifecycle-'));
  const project = path.join(temporary, 'host');
  const source = path.join(temporary, 'source');
  const extensionDir = path.join(project, 'doc/extensions');
  write(path.join(project, 'framework.config.json'), JSON.stringify({
    schema_version: '1.1',
    project_name: 'lifecycle',
    project_profile: { name: 'generic', sub_variant: 'app' },
    materialized_adapters: ['generic', 'claude'],
    architecture: {
      outer_layers: [{ id: 'L1', can_depend_on: [], intra_layer_deps: 'forbid' }],
      module_inner_layers: ['shared'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets',
    },
    paths: { features_dir: 'doc/features', architecture_md: 'doc/architecture.md', glossary: 'doc/glossary.yaml',
      module_catalog: 'doc/module-catalog.yaml', extension_dir: 'doc/extensions' },
  }));
  write(path.join(source, 'manifest.yaml'), YAML.stringify({
    schema_version: '2.0', kind: 'plugin', name: 'ux', version: '1.0.0',
    provides: { skills: { ux: 'skills/ux/SKILL.md' } },
    bindings: {
      read: { at, kind: 'knowledge', ref: 'knowledge/intake.md', enabled_by_default: true },
      fill: { at, kind: 'action', ref: 'ux', enabled_by_default: true },
    },
  }));
  write(path.join(source, 'knowledge/intake.md'), '# intake\n');
  write(path.join(source, 'skills/ux/SKILL.md'), '---\nname: ux\n---\n# UX skill\n');
  write(path.join(source, 'skills/ux/reference/stable.md'), '# initial\n');
  try {
    clearFrameworkConfigCache();
    await body(project, source, extensionDir);
  } finally {
    clearFrameworkConfigCache();
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function state(projectRoot: string, action: ExtensionMutation, opts: {
  ability?: string; source?: string; binding?: string; noEnable?: boolean; at?: string; phase?: string;
} = {}) {
  return withExtensionWrite(projectRoot, frameworkRoot, () => changeExtension(action, {
    projectRoot, frameworkRoot, ability: 'ux', ...opts,
  }));
}

function spawnExtensionCli(projectRoot: string, words: string[], preload: string[] = []) {
  const harness = path.join(frameworkRoot, 'harness');
  return spawnSync(process.execPath, [
    ...preload,
    ...testCliArgs(path.join(harness, 'scripts/extension.ts')),
    ...words, '--project-root', projectRoot, '--json',
  ], { cwd: harness, encoding: 'utf8', timeout: 15_000 });
}

function runCli(projectRoot: string, ...words: string[]) {
  return spawnExtensionCli(projectRoot, words);
}

function cli(projectRoot: string, ...words: string[]) {
  const child = runCli(projectRoot, ...words);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

/** Every file and directory with its bytes and change time, so a file created and removed again also shows. */
function projectFiles(projectRoot: string): Record<string, string> {
  const found: Record<string, string> = {};
  const visit = (file: string): void => {
    const stat = fs.lstatSync(file);
    found[path.relative(projectRoot, file)] = `${stat.mtimeMs} ${stat.isFile() ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : ''}`;
    if (stat.isDirectory()) for (const name of fs.readdirSync(file)) visit(path.join(file, name));
  };
  visit(projectRoot);
  return found;
}

function inspectReadonly(projectRoot: string, ...words: string[]): ExtensionInspection {
  const before = projectFiles(projectRoot);
  const { cleaned, inspection } = cli(projectRoot, 'inspect', ...words, '--readonly');
  assert.deepEqual(projectFiles(projectRoot), before, 'a read-only query leaves the project as it was');
  assert.deepEqual(cleaned, []);
  return inspection;
}

function publishedBindings(projectRoot: string) {
  return loadInstanceExtensions(projectRoot, 'doc/extensions', { frameworkRoot }).bindings;
}

function captureInstall(projectRoot: string, extensionDir: string) {
  const snapshot: Record<string, Buffer | null> = {};
  function visit(file: string): void {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return;
    snapshot[path.relative(projectRoot, file)] = stat.isDirectory() ? null : fs.readFileSync(file);
    if (stat.isDirectory()) for (const name of fs.readdirSync(file)) {
      if (file !== extensionDir || !name.startsWith('.manifest.lock')) visit(path.join(file, name));
    }
  }
  visit(extensionDir);
  for (const entry of ['AGENTS.md', 'CLAUDE.md', '.agents/skills', '.claude/commands']) visit(path.join(projectRoot, entry));
  return snapshot;
}

function extensionCliWithHook(projectRoot: string, words: string[], hookBody: string) {
  const hook = path.join(path.dirname(projectRoot), 'extension-cli-hook.cjs');
  write(hook, `const fs = require('node:fs');\n${hookBody}`);
  return spawnExtensionCli(projectRoot, words, ['-r', hook]);
}

function interruptInstall(projectRoot: string, source: string, hookBody: string): void {
  const interrupted = extensionCliWithHook(projectRoot, ['install', source, 'ux'], hookBody);
  assert.equal(interrupted.status, 87, interrupted.stderr + interrupted.stdout);
}

function dynamicSource(source: string, version: string, fail = false, outputDir = 'knowledge'): void {
  const output = `${outputDir}/guide.md`;
  const index = `${outputDir}/index.json`;
  write(path.join(source, 'manifest.yaml'), YAML.stringify({
    schema_version: '2.0', kind: 'plugin', name: 'ux', version, provides: { skills: { ux: 'skills/ux/SKILL.md' } },
    bindings: {
      read: { at: 'feature.before_phase_work@1', phase: 'coding', kind: 'knowledge', ref: output, enabled_by_default: true },
      fill: { at, kind: 'action', ref: 'ux', enabled_by_default: true },
    },
    activation: { steps: [{ id: 'make', scope: 'local', cwd: '.', run: ['node', 'scripts/make.cjs'],
      outputs: outputDir === 'knowledge' ? [output, index] : [outputDir], ready: { version_file: index } }] },
  }));
  write(path.join(source, 'scripts/make.cjs'), `
    const fs = require('node:fs');
    fs.mkdirSync('${outputDir}', { recursive: true });
    fs.writeFileSync('${output}', '${version}');
    fs.writeFileSync('${index}', JSON.stringify({ plugin_version: process.env.MAISON_EXTENSION_VERSION }));
    ${fail ? 'process.exit(23);' : ''}
  `);
}

function git(cwd: string, ...args: string[]) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function commitExtensions(project: string): void {
  git(project, 'add', '--', 'framework.config.json', 'doc/extensions');
  git(project, '-c', 'user.name=Extension Test', '-c', 'user.email=extension-test@example.invalid', '-c', 'commit.gpgsign=false',
    'commit', '-qm', 'extension change');
}

function coworkerCheckout(project: string): string {
  git(project, 'config', 'core.autocrlf', 'false');
  commitExtensions(project);
  const coworker = path.join(path.dirname(project), 'coworker');
  git(project, 'worktree', 'add', '--quiet', '--detach', coworker, 'HEAD');
  return coworker;
}

function packageUpgrade(source: string, version: string): string {
  const offer = path.join(path.dirname(source), `offer-${version}`);
  fs.cpSync(source, offer, { recursive: true });
  const manifest = path.join(offer, 'manifest.yaml');
  write(manifest, fs.readFileSync(manifest, 'utf8').replace(/^version: .*$/m, `version: ${version}`));
  write(path.join(offer, 'skills/ux/reference/stable.md'), `${version}\n`);
  return offer;
}

function committedCleanupFault(root: string, fault: string): string {
  const backup = path.join(root, '.manifest-upgrades/.previous-ux');
  return `
    const remove = fs.rmSync;
    fs.rmSync = (target, options) => {
      if (target === ${JSON.stringify(backup)} && fs.existsSync(target)) {
        fs.writeSync(2, 'injected backup cleanup interruption\\n');
        ${fault}
      }
      return remove(target, options);
    };
  `;
}

function assertCommittedUpgrade(root: string, offer: string, hasBackup = true): void {
  const stage = path.join(root, '.manifest-upgrades/ux');
  assert.equal(fs.existsSync(path.join(root, '.manifest-upgrades/.previous-ux')), hasBackup);
  const selection = YAML.parse(fs.readFileSync(path.join(root, 'manifest.yaml'), 'utf8')).plugins.ux;
  assert.equal(selection.source, fs.realpathSync(offer));
  for (const [file, expected] of Object.entries(selection.files)) {
    const bytes = fs.readFileSync(path.join(stage, file));
    assert.deepEqual(fs.readFileSync(path.join(root, 'ux', file)), bytes, file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, file);
  }
  assert.equal(fs.readFileSync(path.join(root, 'ux/skills/ux/reference/stable.md'), 'utf8'), '1.0.1\n');
}

function assertNoUpgradeResidue(root: string): void {
  assert(!fs.existsSync(path.join(root, '.manifest-upgrades/ux')));
  assert(!fs.existsSync(path.join(root, '.manifest-upgrades/.previous-ux')));
}

const testRunId = '20261125T000000Z-abc123';

function issueDesign(projectRoot: string, requestId: string, source: string | undefined, cu = false,
  boundary: PhaseWriteBoundaryResolution | null = null, ownerKind: 'session' | 'process' = 'session', beforeBinding?: () => void,
  verifierKnowledge?: ExtensionVerifierKnowledge) {
  const blueprint = 'opening';
  const feature = cu ? deriveChangeUnitFeatureId(blueprint, 'unit-1') : blueprint;
  const runId = testRunId;
  const workspace = cu ? `${blueprint}/unit-1` : feature;
  if (cu) write(path.join(projectRoot, 'doc/features', workspace, 'change-unit.yaml'), 'id: unit-1\n');
  const requirement = 'Prepare the requested extension guidance';
  const original = buildInitialDesignGoalManifest({ feature: blueprint, run_id: runId, requirement, adapter: 'generic',
    initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: [] } }, { projectRoot });
  const manifest = cu ? buildGoalManifestFromInput({ feature, run_id: runId, requirement, adapter: 'generic',
    start_phase: 'work-unit-author', end_phase: 'work-unit-author', delivery_origin: { feature: blueprint, run_id: runId } }, { projectRoot })
    : original;
  if (!fs.existsSync(path.join(projectRoot, original.report_dir, 'manifest.json'))) {
    createGoalRun({ projectRoot, manifest: original, chain: [], forceFresh: true });
  }
  if (cu && !fs.existsSync(path.join(projectRoot, manifest.report_dir, 'manifest.json'))) {
    createGoalRun({ projectRoot, manifest, chain: ['work-unit-author'], forceFresh: true });
  }
  const reportDir = manifest.report_dir;
  const runDir = path.join(projectRoot, reportDir);
  const phase = verifierKnowledge ? 'initial-design-comparison' : cu ? 'work-unit-author' : 'initial-design-author';
  const issuedAt = new Date().toISOString();
  const owner = { run_id: runId, owner_id: 'writer', epoch: 1, kind: ownerKind };
  const binding = { source, ability: source === 'different-source' ? 'other' : 'ux', id: 'fill', at, kind: 'action', ref: 'ux', delivery: 'action',
    path: source === 'different-source' ? 'doc/extensions/other/skills/other/SKILL.md' : 'doc/extensions/ux/skills/ux/SKILL.md',
    plugin_manifest: source === 'different-source' ? 'doc/extensions/other/manifest.yaml' : 'doc/extensions/ux/manifest.yaml' };
  const control = ensureRunControl(runDir, runId);
  if (!control.current_epoch) {
    assert(casAcquireRunOwner(runDir, runId, 0, { kind: owner.kind, owner_id: owner.owner_id }).ok);
  }
  const design = source === undefined && !verifierKnowledge ? prepareDesignExtensions({ projectRoot, frameworkRoot, blueprintId: feature }) : undefined;
  const segments = verifierKnowledge ? [{ extension_verifier_knowledge: verifierKnowledge }] : design ? [design] : cu ? [{ extension_feature_bindings: [binding] }]
    : [{ extension_preparation: { at, role: 'author', blueprint_id: feature, bindings: [binding] } }];
  const verifierOptions = verifierKnowledge && boundary ? { wholeProject: true, strictRead: true,
    runtimeExcluded: [reportDir], includeFiles: boundary.immutableInputPaths } : undefined;
  const signing: Parameters<typeof writePhaseExecutionRequestMaterial>[0] = {
    invokeId: requestId, issuedAt, gateTimeoutMs: 60_000, cleanupReserveMs: 2000,
    preSnapshot: boundary ? capturePhaseInvocationSnapshot(boundary, verifierOptions) : null, writeBoundary: boundary,
    ...(boundary && !cu ? { purpose: verifierKnowledge ? 'questioning' : 'author', snapshotOptions: verifierOptions ?? { ownedPrefixes: boundary.protectedRoots } } : {}),
    context: {
      projectRoot, frameworkRoot, feature, runId, runDir, reportDir, phase, workflowId: 'default',
      track: 'full', chain: [phase], attemptId: requestId, adapter: 'generic', owner, childEnv: {},
      runtimeFacts: { receiptRequired: false, resume: false, successor: false },
      workInput: { material: { purpose: phase, segments } },
    },
  };
  const eventsFile = path.join(runDir, 'events.jsonl');
  const append = (event: object): void => fs.appendFileSync(eventsFile, JSON.stringify({ ts: issuedAt, ...event }) + '\n');
  append({ type: 'run_start' });
  if (design) {
    append({ type: 'agent_invoke_start', invoke_id: requestId, phase });
    const issued = issueSessionExecution({ ...signing, emit: append });
    return { append, phase, path: `${reportDir}/${issued.reference.path}`, runDir, issued };
  }
  const material = writePhaseExecutionRequestMaterial(signing);
  append({ type: 'agent_invoke_start', invoke_id: requestId, phase,
    ...(ownerKind === 'process' ? { handoff_request: material.reference, owner_id: owner.owner_id, owner_epoch: owner.epoch } : {}) });
  const event = { type: 'phase_start', invoke_id: requestId, phase, handoff_request: material.reference, driver: 'session',
    owner_id: owner.owner_id, owner_epoch: owner.epoch, attempt_id: requestId };
  if (ownerKind === 'session') append(event);
  const issued = { ...material, event };
  beforeBinding?.();
  if (boundary) append({ type: 'agent_process_bound', invoke_id: requestId, phase, owner_id: owner.owner_id,
    owner_epoch: owner.epoch, binding_snapshot: capturePhaseBinding(runDir, issued) });
  return { append, phase, path: `${reportDir}/${material.reference.path}`, runDir, issued };
}

function issueInstalledDesign(projectRoot: string, requestId: string, source: string) {
  const signed = issueDesign(projectRoot, requestId, undefined);
  const previous = inspectExtensionRequest(projectRoot, signed.path, 'ux');
  assert.equal(previous.requestId, requestId);
  assert.equal(previous.settled, false);
  assert(Array.isArray(previous.bindings));
  assert.deepEqual(previous.bindings.map(binding => [binding.ability, binding.id, binding.source]), [['ux', 'fill', source]]);
  return () => {
    assert.deepEqual(acceptSessionExecution({
      runDir: signed.runDir, issued: signed.issued, emit: signed.append,
      report: { phase: signed.phase, status: 'passed' },
    }), { duplicate: false, timedOut: false });
    assert.equal(inspectExtensionRequest(projectRoot, signed.path, 'ux').settled, true);
  };
}

export const cases = [
  {
    name: 'M4 independent knowledge signed empty is rechecked at issue and active selection protects real original through disable',
    run: () => inProject(async (project, source, extensionDir) => {
      const empty = readExtensionVerifierKnowledge(project, frameworkRoot, ['coding']);
      assert.equal(empty.host_status, 'absent');
      state(project, 'install', { source });
      const controls = { assertOwner: () => undefined, selectionChanges: 0 };
      const changed = await publishExtensionVerifierRequest(project, frameworkRoot, empty, () => assert.fail('stale empty request must not issue'), controls);
      assert.equal(changed.kind, 'changed');
      const knowledge = readExtensionVerifierKnowledge(project, frameworkRoot, ['coding']);
      const original = path.join(extensionDir, 'ux/knowledge/intake.md');
      const manifestPath = path.join(extensionDir, 'manifest.yaml');
      const before = fs.readFileSync(original);
      const boundary: PhaseWriteBoundaryResolution = { projectRoot: project, feature: 'opening', executionRole: 'verifier',
        phaseOrder: [], domains: [], diagnostics: [], unresolvedSourcePhases: [], protectedRoots: ['doc/extensions'],
        immutableInputPaths: [manifestPath, original] };
      const current = await publishExtensionVerifierRequest(project, frameworkRoot, knowledge,
        () => assert(fs.existsSync(path.join(extensionDir, '.manifest.lock')), 'selection is checked under the actual management mutex'), controls);
      assert(current.kind === 'issued');
      const signed = issueDesign(project, 'active-verifier', 'local-ux', false, boundary, 'session', undefined, knowledge);
      const unrelated = withExtensionWrite(project, frameworkRoot, () => recordExtensionManagementWrites(project, observeWrite =>
        changeExtension('disable', { projectRoot: project, frameworkRoot, ability: 'ux', binding: 'fill', observeWrite })));
      assert.equal(unrelated.requestIds, undefined, 'unrelated author action is not occupied by the verifier');
      assert(sameExtensionVerifierKnowledge(knowledge, readExtensionVerifierKnowledge(project, frameworkRoot, ['coding'])));
      const disabled = withExtensionWrite(project, frameworkRoot, () => recordExtensionManagementWrites(project, observeWrite =>
        changeExtension('disable', { projectRoot: project, frameworkRoot, ability: 'ux', binding: 'read', observeWrite })));
      assert.deepEqual(disabled.requestIds, ['active-verifier']);
      assert.equal(publishedBindings(project).find(binding => binding.id === 'read')?.enabled, false);
      assert.deepEqual(fs.readFileSync(original), before, 'selection change must not remove the in-flight original');
      assert(!sameExtensionVerifierKnowledge(knowledge, readExtensionVerifierKnowledge(project, frameworkRoot, ['coding'])));
      const events = loadAuthoritativeEvents(path.join(signed.runDir, 'events.jsonl'));
      const windows = readSessionWriteWindows(signed.runDir, signed.issued, capturePhaseInvocationSnapshot(boundary, signed.issued.request.snapshot_options), events);
      assert(windows?.kind === 'checked');
      assert.deepEqual(windows.returned, [], 'the known management-only hash chain is not a verifier write');
      signed.append({ type: 'agent_invoke_end', phase: signed.phase, invoke_id: signed.issued.request.invoke_id, status: 'passed' });
      assert.equal(state(project, 'uninstall').requestIds, undefined, 'released verifier no longer occupies package resources');
    }),
  },
  {
    name: 'M4 knowledge drift recheck requires the actual signed source change and excludes every other delta',
    run: () => inProject((project, source, extensionDir) => {
      state(project, 'install', { source });
      const knowledge = readExtensionVerifierKnowledge(project, frameworkRoot, ['coding']);
      const original = path.join(extensionDir, 'ux/knowledge/intake.md');
      const before = fs.readFileSync(original, 'utf8');
      const boundary: PhaseWriteBoundaryResolution = { projectRoot: project, feature: 'opening', executionRole: 'verifier',
        phaseOrder: [], domains: [], diagnostics: [], unresolvedSourcePhases: [], protectedRoots: ['doc/extensions'], immutableInputPaths: [original] };
      const signed = issueDesign(project, 'verifier-input-change', 'local-ux', false, boundary, 'session', undefined, knowledge);
      const { issued, runDir } = signed;
      const events = loadAuthoritativeEvents(path.join(runDir, 'events.jsonl'));
      const classify = (post = capturePhaseInvocationSnapshot(boundary, issued.request.snapshot_options)) => {
        const windows = readSessionWriteWindows(runDir, issued, post, events);
        assert(windows?.kind === 'checked');
        const violations = invocationWriteConflicts(boundary, windows, issued.request.snapshot_options);
        return { post, windows, violations, recheck: onlyExtensionVerifierKnowledgeDrift(issued.request, windows, post, violations) };
      };
      write(original, before + 'E2\n');
      const actual = classify();
      assert(actual.recheck);
      assert(actual.violations.every(row => !row.authority_confirmed && row.violation === 'signed_input_drift'));
      write(path.join(project, 'second-change.txt'), 'unrelated external change');
      assert.equal(classify().recheck, false, 'a second non-knowledge delta cannot authorize automatic recovery');
      fs.unlinkSync(path.join(project, 'second-change.txt'));
      write(original, before);
      assert.equal(classify(actual.post).recheck, false, 'an already reverted source does not prove current knowledge changed');
    }),
  },
  {
    name: '已选成果本地动作通过真实子进程运输且不继承平台凭据或授权控制',
    run: () => inProject(async (project, source) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      raw.bindings.policy = { at: REQUEST_DELIVERY_TIMING, purpose: 'rule', kind: 'action', ref: 'probe.mjs', enabled_by_default: false };
      raw.bindings.tool = { at: REQUEST_DELIVERY_TIMING, purpose: 'tool', kind: 'action', ref: 'probe.mjs', enabled_by_default: true };
      raw.bindings.fetch = { at: DESIGN_SOURCE_TIMING, kind: 'action', ref: 'probe.mjs', enabled_by_default: true };
      raw.bindings.validator = { at: REQUEST_DELIVERY_TIMING, purpose: 'check', kind: 'action', ref: 'probe.mjs' };
      write(manifest, YAML.stringify(raw));
      write(path.join(source, 'probe.mjs'), `export default input => ({status:'success', input,
        seesToken: Boolean(process.env.MAISON_TEST_STORY_TOKEN),
        seesAuthority: Boolean(process.env.MAISON_TEST_STORY_ARCHIVE_AUTHORITY),
        seesPath: Object.keys(process.env).some(key => key.toUpperCase() === 'PATH'),
        extensionRoot: process.env.MAISON_EXTENSION_ROOT});`);
      state(project, 'install', { source });
      const current = (timing: Parameters<typeof resolveDesignExtensionBindings>[1]) =>
        resolveDesignExtensionBindings(project, timing, 'ux', frameworkRoot)[0];
      assert.equal(current('rule').enabled, false);
      assert.equal((await runDesignExtensionAction(project, current('rule'), {})).status, 'waiting');
      assert.equal(current('check').enabled, false);
      assert.equal((await runDesignExtensionAction(project, current('check'), {})).status, 'waiting');
      state(project, 'enable', { binding: 'policy' });
      state(project, 'enable', { binding: 'validator' });
      const keys = ['MAISON_TEST_STORY_TOKEN', 'MAISON_TEST_STORY_ARCHIVE_AUTHORITY'];
      const original = keys.map(key => process.env[key]);
      try {
        for (const key of keys) process.env[key] = 'test-only-sentinel';
        for (const timing of ['rule', 'tool', 'check', DESIGN_SOURCE_TIMING] as const) {
          const binding = current(timing);
          const result = await runDesignExtensionAction(project, binding, { value: timing });
          assert(result.status === 'success');
          assert.deepEqual(result.input, { value: timing });
          assert.equal(result.seesPath, true);
          assert.equal(result.extensionRoot, binding.rootDir);
          assert.equal(result.seesToken, timing === DESIGN_SOURCE_TIMING);
          assert.equal(result.seesAuthority, timing === DESIGN_SOURCE_TIMING);
        }
      } finally {
        keys.forEach((key, index) => {
          if (original[index] === undefined) delete process.env[key];
          else process.env[key] = original[index];
        });
      }
    }),
  },
  {
    name: '随包必需规则首装和首次引入自动采用，宿主关闭的保持关闭并报依据与恢复入口',
    run: () => inProject((project, source) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      const rule = { at: REQUEST_DELIVERY_TIMING, purpose: 'rule', kind: 'action', ref: 'rule.mjs', required: true, enabled_by_default: true };
      const publish = (version: string, bindings: Record<string, unknown>) => {
        write(manifest, YAML.stringify({ ...raw, version, bindings }));
        return state(project, 'install', { source }).outcomes[0];
      };
      const selected = () => Object.fromEntries(publishedBindings(project).map(row => [row.id, row.selected]));
      write(path.join(source, 'rule.mjs'), 'export default () => ({status:"success"});');
      publish('1.0.0', raw.bindings);
      const optional = { ...raw.bindings.read, at: 'project.entry@1' };
      assert.equal(publish('1.1.0', { ...raw.bindings, rule, optional }).incompatibleBindings, undefined);
      assert.deepEqual(selected(), { read: true, fill: true, rule: true, optional: false });

      state(project, 'disable', { binding: 'rule' });
      const kept = publish('1.2.0', { ...raw.bindings, rule, optional });
      assert.equal(selected().rule, false);
      assert.equal(kept.incompatibleBindings?.[0].id, 'rule');
      assert.match(kept.incompatibleBindings![0].issue, /已由宿主关闭.*\/extension enable ux rule/);
      const inspected = cli(project, 'inspect').inspection;
      assert.match(JSON.stringify(inspected.findings), /extension_requirement_gap.*\/extension enable ux rule/);
      assert.deepEqual(inspected.manifestErrors, [], '不作为每次请求都会带上的诊断');
      assert.equal(inspected.rows.find((row: { bindingId?: string }) => row.bindingId === 'rule').purpose, 'rule');

      publish('1.3.0', { ...raw.bindings, renamed: rule, optional });
      assert.equal(selected().renamed, false, '改名不绕过宿主关闭');
      state(project, 'enable', { binding: 'renamed' });
      assert.doesNotMatch(JSON.stringify(cli(project, 'inspect').inspection.findings), /extension_requirement_gap/);
      state(project, 'uninstall');
      publish('1.3.0', { ...raw.bindings, renamed: rule });
      assert.equal(selected().renamed, true, '首装即采用');
    }),
  },
  {
    name: '改用途不沿用旧许可，外写首装和升级都须宿主显式启用',
    run: () => inProject((project, source) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      const action = { at: REQUEST_DELIVERY_TIMING, kind: 'action', ref: 'act.mjs' };
      const publish = (version: string, purposes: Record<string, object>) => {
        write(manifest, YAML.stringify({ ...raw, version, bindings: { ...raw.bindings, ...purposes } }));
        return state(project, 'install', { source }).outcomes[0];
      };
      const selected = (id: string) => publishedBindings(project).find(row => row.id === id)!.selected;
      write(path.join(source, 'act.mjs'), 'export default () => ({status:"success"});');
      const sample = YAML.parse(fs.readFileSync(path.join(frameworkRoot, 'extensions/design-story-example/manifest.yaml'), 'utf8'));
      assert(Object.values(sample.bindings as Record<string, { purpose?: string; enabled_by_default?: boolean }>)
        .every(row => row.purpose !== 'external_write' || row.enabled_by_default === false));

      const declared = publish('1.0.0', { send: { ...action, purpose: 'external_write', enabled_by_default: true }, draw: { ...action, purpose: 'tool' } });
      assert.equal(selected('send'), false);
      assert.match(JSON.stringify(declared.incompatibleBindings), /须由宿主显式启用/);
      publish('1.1.0', { send: { ...action, purpose: 'external_write' }, draw: { ...action, purpose: 'tool' } });
      for (const binding of ['send', 'draw']) state(project, 'enable', { binding });
      const later = { ...action, purpose: 'external_write' };
      publish('1.2.0', { send: { ...action, purpose: 'external_write' }, draw: { ...action, purpose: 'tool' }, later });
      assert(selected('send'), '用途未变时保留原选择');
      assert.equal(selected('later'), false, '升级新增的外写也不自动启用');
      const swapped = publish('1.3.0', { send: { ...action, purpose: 'external_write' }, draw: { ...action, purpose: 'external_write' }, later });
      assert.equal(selected('draw'), false);
      assert(selected('send'));
      assert.match(JSON.stringify(swapped.incompatibleBindings), /draw.*用途已改为 external_write/);
    }),
  },
  {
    name: '新包缺少已采用的交付用途时替换前报具体冲突，明确停用后才可升级',
    run: () => inProject((project, source, extensionDir) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      const review = { at: REQUEST_DELIVERY_TIMING, purpose: 'review', kind: 'knowledge', ref: 'knowledge/intake.md', enabled_by_default: true };
      write(manifest, YAML.stringify({ ...raw, bindings: { ...raw.bindings, review } }));
      state(project, 'install', { source });
      const before = captureInstall(project, extensionDir);
      write(manifest, YAML.stringify({ ...raw, version: '2.0.0' }));
      assert.throws(() => state(project, 'install', { source }), /不再提供已采用的 review（review）.*\/extension disable ux review/);
      assert.deepEqual(captureInstall(project, extensionDir), before);
      assert(!fs.existsSync(path.join(extensionDir, '.manifest-upgrades/ux')));
      write(manifest, YAML.stringify({ ...raw, version: '2.0.0', bindings: { ...raw.bindings, reading: review } }));
      assert.throws(() => state(project, 'install', { source }), /不再提供已采用的 review（review）/, '同用途换 ID 会默认关闭，不算接续');
      assert.deepEqual(captureInstall(project, extensionDir), before);
      write(manifest, YAML.stringify({ ...raw, version: '2.0.0' }));
      state(project, 'disable', { binding: 'review' });
      assert.equal(state(project, 'install', { source }).outcomes[0].state, 'enabled');
      write(manifest, YAML.stringify({ ...raw, version: '2.1.0', bindings: { fill: raw.bindings.fill } }));
      assert.match(JSON.stringify(state(project, 'install', { source }).outcomes[0].incompatibleBindings), /"read".*新包不再提供这个绑定/);
    }),
  },
  {
    name: '完整包的随包必需规则关闭后，基础包升级不丢规则与选择，再装完整包仍保持关闭',
    run: () => inProject((project, source, extensionDir) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      const rule = { at: REQUEST_DELIVERY_TIMING, purpose: 'rule', kind: 'action', ref: 'rule.mjs', required: true, enabled_by_default: true };
      const pack = (version: string, bindings: object) => write(manifest, YAML.stringify({ ...raw, version, bindings: { ...raw.bindings, ...bindings } }));
      const selected = () => publishedBindings(project).find(row => row.id === 'policy')?.selected;
      write(path.join(source, 'rule.mjs'), 'export default () => ({status:"success"});');
      pack('1.0.0', { policy: rule });
      cli(project, 'install', source, 'ux');
      cli(project, 'disable', 'ux', 'policy');
      const before = captureInstall(project, extensionDir);
      // 基础包没有规则，或只剩同用途的可选规则，都不是等价提供。
      for (const bindings of [{}, { policy: { ...rule, required: false, enabled_by_default: false } }]) {
        pack('1.1.0', bindings);
        const attempted = runCli(project, 'install', source, 'ux');
        assert.equal(attempted.status, 1, attempted.stdout);
        assert.match(attempted.stderr, /不再提供随包必需规则 policy，保留当前版本和原选择.*\/extension uninstall ux/);
        assert.deepEqual(captureInstall(project, extensionDir), before);
        assert(!fs.existsSync(path.join(extensionDir, '.manifest-upgrades/ux')));
      }
      for (const version of ['1.0.0', '1.2.0']) {
        pack(version, { policy: rule });
        cli(project, 'install', source, 'ux');
        assert.equal(selected(), false, version);
      }
    }),
  },
  {
    name: '卸载保留项目知识后原位再装：索引与原件原样接回且不归插件，企业索引按声明核实，自定义目录同样适用',
    run: () => inProject((project, source) => {
      const configFile = path.join(project, 'framework.config.json');
      const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
      config.paths.extension_dir = 'tools/extensions';
      write(configFile, JSON.stringify(config));
      clearFrameworkConfigCache();
      const root = path.join(project, 'tools/extensions');
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      raw.bindings.guide = { at: 'project.entry@1', kind: 'knowledge', ref: 'knowledge/intake.md', enabled_by_default: true,
        indexes: [{ path: 'company/manifest.yaml' }, { path: 'project/manifest.yaml', optional: true }] };
      write(manifest, YAML.stringify(raw));
      write(path.join(source, 'company/manifest.yaml'), 'entries: [{path: rule.md, enabled: true}]\n');
      write(path.join(source, 'company/rule.md'), '# company\n');
      const indexes = () => loadInstanceExtensions(project, undefined, { frameworkRoot }).bindings.find(row => row.id === 'guide')!.indexes!
        .map(item => [item.path, item.status, item.entries.map(entry => entry.path)]);
      const recorded = () => Object.keys(YAML.parse(fs.readFileSync(path.join(root, 'manifest.yaml'), 'utf8')).plugins.ux.files);
      state(project, 'install', { source });
      assert.deepEqual(indexes(), [['company/manifest.yaml', 'ready', ['company/rule.md']], ['project/manifest.yaml', 'absent', []]]);
      const own = { 'project/manifest.yaml': 'entries: [{path: rule.md, enabled: true}]\n', 'project/rule.md': '# project\n' };
      for (const [file, content] of Object.entries(own)) write(path.join(root, 'ux', file), content);
      const kept = () => Object.keys(own).map(file => fs.readFileSync(path.join(root, 'ux', file), 'utf8'));
      state(project, 'uninstall');
      assert.deepEqual(kept(), Object.values(own));
      assert(!fs.existsSync(path.join(root, 'ux/company/rule.md')));

      write(path.join(source, 'project/rule.md'), '# shipped\n');
      assert.throws(() => state(project, 'install', { source }), /无本次安装归属，保留：project\/rule\.md/);
      assert.deepEqual(kept(), Object.values(own));
      fs.rmSync(path.join(source, 'project'), { recursive: true });
      state(project, 'install', { source });
      assert.deepEqual(kept(), Object.values(own));
      assert.deepEqual(indexes(), [['company/manifest.yaml', 'ready', ['company/rule.md']], ['project/manifest.yaml', 'ready', ['project/rule.md']]]);
      assert(recorded().includes('company/manifest.yaml') && !recorded().some(file => file.startsWith('project/')));
      assert(!fs.existsSync(path.join(project, 'doc/extensions')));
      fs.rmSync(path.join(root, 'ux/company/manifest.yaml'));
      assert.deepEqual(indexes().map(item => item[1]), ['broken', 'ready']);
    }),
  },
  {
    name: 'extension 查询按安装记录报缺失与改写、按声明报依赖缺失，并定位受影响绑定；同版重装只补缺失',
    run: () => inProject((project, source, extensionDir) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      const at = REQUEST_DELIVERY_TIMING;
      raw.bindings.writing = { at, purpose: 'author', kind: 'knowledge', ref: 'writing.md', document: 'out/main.txt', enabled_by_default: true,
        describe: 'lib/describe.mjs', description_inputs: ['lib/shared.mjs'] };
      raw.bindings.audit = { at, purpose: 'check', kind: 'action', ref: 'lib/audit.mjs', validation_inputs: ['lib/shared.mjs'] };
      write(manifest, YAML.stringify(raw));
      for (const file of ['writing.md', 'lib/describe.mjs', 'lib/shared.mjs', 'lib/audit.mjs', 'lib/undeclared.mjs']) write(path.join(source, file), `// ${file}\n`);
      state(project, 'install', { source });
      type Finding = { code: string; path: string; bindings: Array<{ id: string; purpose?: string; selected: boolean; fields: string[] }> };
      const read = () => {
        const reply = readExtensionQuery(project, frameworkRoot, { kind: 'extension', plugin_id: 'ux' }) as unknown as
          { status: string; data: { installations: Array<{ state: string; content: string }>; findings: Finding[] } };
        assert.equal(reply.status, 'ok', JSON.stringify(reply));
        const findings = reply.data.findings.filter(item => /^extension_(?:file|dependency)_/.test(item.code)).map(item =>
          [item.code, item.path.replace('doc/extensions/ux/', ''), item.bindings.map(row => [row.id, row.purpose, row.selected, row.fields.join()].join(':'))]);
        return { content: reply.data.installations[0]?.content, findings };
      };
      assert.deepEqual(read(), { content: 'verified', findings: [] });

      const installed = (file: string) => path.join(extensionDir, 'ux', file);
      const shared = ['writing:author:true:description_inputs', 'audit:check:false:validation_inputs'];
      fs.rmSync(installed('lib/shared.mjs'));
      fs.rmSync(installed('lib/undeclared.mjs'));
      fs.appendFileSync(installed('writing.md'), '宿主补充\n');
      fs.appendFileSync(installed('skills/ux/reference/stable.md'), '宿主补充\n');
      const sorted = (value: ReturnType<typeof read>) => ({ ...value, findings: value.findings.map(row => JSON.stringify(row)).sort() });
      assert.deepEqual(sorted(read()), { content: 'changed', findings: [
        ['extension_file_missing', 'lib/shared.mjs', shared], ['extension_file_missing', 'lib/undeclared.mjs', []],
        ['extension_file_modified', 'writing.md', ['writing:author:true:ref']], ['extension_file_modified', 'skills/ux/reference/stable.md', ['fill::true:ref']],
        ['extension_dependency_missing', 'lib/shared.mjs', shared]].map(row => JSON.stringify(row)).sort() });

      state(project, 'install', { source });
      const retained = ['skills/ux/reference/stable.md', 'writing.md'];
      assert.deepEqual(read().findings.map(row => [row[0], row[1]]).sort(), retained.map(file => ['extension_file_modified', file]), '同版重装补回缺失，不覆盖宿主改写');
      write(manifest, YAML.stringify({ ...raw, version: '1.1.0' }));
      state(project, 'install', { source });
      assert.deepEqual(read().findings.map(row => row[1]).sort(), retained, '升级保留的宿主改写仍如实列出');

      state(project, 'disable');
      fs.rmSync(installed('manifest.yaml'));
      assert(read().findings.some(row => row[0] === 'extension_file_missing' && row[1] === 'manifest.yaml'), '停用且清单丢失时仍可定位');
    }),
  },
  {
    name: '正式检查经 CLI 新增升级与整包启用保持关闭，显式采用及其他原选择随升级保留',
    run: () => inProject((project, source) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      cli(project, 'install', source, 'ux');
      state(project, 'disable', { binding: 'read' });
      raw.version = '1.1.0';
      raw.bindings.validator = { at: REQUEST_DELIVERY_TIMING, purpose: 'check', kind: 'action', ref: 'validate.mjs', validation_inputs: ['rules/checks.md'], enabled_by_default: false };
      write(manifest, YAML.stringify(raw));
      write(path.join(source, 'validate.mjs'), 'export default () => ({status:"success"});');
      write(path.join(source, 'rules/checks.md'), '# checks');
      const upgraded = cli(project, 'install', source, 'ux');
      const validatorRow = (result: { inspection: { rows: Array<{ bindingId: string; state: string; validationInputs?: string[] }> } }) =>
        result.inspection.rows.find(row => row.bindingId === 'validator');
      assert.deepEqual(validatorRow(upgraded)?.validationInputs, ['rules/checks.md']);
      assert.equal(validatorRow(upgraded)?.state, 'available');
      assert.deepEqual(upgraded.inspection.manifestErrors, []);
      state(project, 'disable');
      assert.equal(validatorRow(cli(project, 'enable', 'ux'))?.state, 'available');
      assert.equal(validatorRow(cli(project, 'enable', 'ux', 'validator'))?.state, 'scheduled');
      raw.version = '1.2.0';
      write(manifest, YAML.stringify(raw));
      write(path.join(source, 'rules/checks.md'), '# current checks');
      assert.equal(validatorRow(cli(project, 'install', source, 'ux'))?.state, 'scheduled');
      assert.deepEqual(publishedBindings(project).map(row => [row.id, row.selected]), [['read', false], ['fill', true], ['validator', true]]);
      assert.equal(validatorRow(cli(project, 'disable', 'ux', 'validator'))?.state, 'available');
    }),
  },
  {
    name: '旧 1.0 清单含 2.0 不识别的宿主顶层字段时，安装拒绝迁移且保持清单和资源字节',
    run: () => inProject((project, source, extensionDir) => {
      const manifest = path.join(extensionDir, 'manifest.yaml');
      const story = path.join(extensionDir, 'skills/story/SKILL.md');
      write(manifest, '# 旧宿主扩展注释\nschema_version: "1.0"\nname: wallet\nx-wallet-maintainer-note: 自有备注\n');
      write(story, '# Existing story\n');
      const manifestBefore = fs.readFileSync(manifest);
      const publicationBefore = fs.readFileSync(story);
      assert.match(JSON.stringify(cli(project, 'inspect').inspection.manifestErrors), /旧版扩展未加载/);

      const attempted = runCli(project, 'install', source, 'ux');
      assert.equal(attempted.status, 1, attempted.stderr + attempted.stdout);
      assert.match(attempted.stderr, /旧版扩展未加载/);
      assert.deepStrictEqual(fs.readFileSync(manifest), manifestBefore);
      assert.deepStrictEqual(fs.readFileSync(story), publicationBefore);
      assert(!fs.existsSync(path.join(extensionDir, 'skills/ux')));
      assert(!fs.existsSync(path.join(extensionDir, 'knowledge')));
      assert(!fs.existsSync(path.join(project, 'AGENTS.md')));
      assert.match(JSON.stringify(cli(project, 'inspect').inspection.manifestErrors), /旧版扩展未加载/);
    }),
  },
  {
    name: '外置新版管理 CLI 先核宿主实际发布件 reader，旧版清单与文件原样保留',
    run: () => inProject((project, source, extensionDir) => {
      const manifest = path.join(extensionDir, 'manifest.yaml');
      const original = '# 宿主原清单\nschema_version: "1.0"\nname: host\n';
      write(manifest, original);
      ensureConsumerFrameworkTree(project);
      write(path.join(project, 'framework/specs/instance-extension-manifest.schema.yaml'), YAML.stringify({
        schema_version: '1.1',
        root_object: { properties: { schema_version: { enum: ['1.0', '1.1'] } } },
      }));
      const attempted = runCli(project, 'install', source, 'ux');
      assert.equal(attempted.status, 1, attempted.stderr + attempted.stdout);
      assert.match(attempted.stderr, /目标 Maison 发布件不支持按插件的扩展清单 2\.0/);
      assert.equal(fs.readFileSync(manifest, 'utf8'), original);
      assert(!fs.existsSync(path.join(extensionDir, 'ux/skills/ux/SKILL.md')));
    }),
  },
  {
    name: '卸载保护已签发且未启动的会话，run_end 后只提示原定位，停用只影响新请求',
    run: () => inProject((project, source, extensionDir) => {
      state(project, 'install', { source });
      const unrelated = issueDesign(project, 'other-package-author', 'different-source');
      const signed = issueDesign(project, 'active-author', 'local-ux');
      // The workspace can have one persisted run with more than one invocation.
      signed.append({ type: 'agent_invoke_start', invoke_id: 'other-package-author', phase: unrelated.phase });
      const before = inspectExtensionRequest(project, signed.path, 'ux');
      assert.equal(before.requestId, 'active-author');
      assert.equal(before.settled, false);
      state(project, 'disable');
      assert(publishedBindings(project).every(b => !b.enabled));
      assert.deepEqual(state(project, 'uninstall').requestIds, ['active-author']);
      assert(!fs.existsSync(path.join(signed.runDir, RUN_LOCK_NAME)));
      assert(fs.existsSync(path.join(extensionDir, 'ux/skills/ux/SKILL.md')));
      signed.append({ type: 'run_end', status: 'INTERRUPTED' });
      const { mutation, request } = cli(project, 'uninstall', 'ux');
      assert.equal(request, undefined);
      assert.equal(mutation.requestIds, undefined);
      assert.deepEqual(mutation.inactiveRequests.filter((item: { requestId: string }) => item.requestId === 'active-author'), [{
        requestId: 'active-author', runId: testRunId, requestFile: signed.path, reason: '运行已结束（run_end）',
      }]);
      assert(mutation.filesRemoved.includes('doc/extensions/ux/skills/ux/SKILL.md'));
      assert(!fs.existsSync(path.join(extensionDir, 'ux/skills/ux/SKILL.md')));
      const history = inspectExtensionRequest(project, signed.path, 'ux');
      assert.equal(history.settled, false);
      assert.deepEqual(history.results, []);
    }),
  },
  {
    name: '作者真锁失效后沿原卸载命令完成清理，原签发历史保持可查',
    run: () => inProject(async (project, source, extensionDir) => {
      const asset = 'doc/extensions/ux/skills/ux/reference/stable.md';
      state(project, 'install', { source });
      write(path.join(source, 'skills/ux/reference/stable.md'), '# upgrade after orphan\n');
      const reportDir = `doc/features/opening/goal-runs/${testRunId}`;
      const runDir = path.join(project, reportDir);
      const lockPath = path.join(runDir, RUN_LOCK_NAME);
      const child = spawn(process.execPath, [
        '-r', require.resolve('ts-node/register/transpile-only'), '-e', `
          const path = require('path');
          const [runDir, runId, reportDir] = process.argv.slice(1);
          const { tryAcquireLock, RUN_LOCK_NAME } = require('./scripts/utils/goal-run-lock');
          const { casAcquireRunOwner, ensureRunControl } = require('./scripts/utils/goal-run-control');
          const lock = tryAcquireLock(path.join(runDir, RUN_LOCK_NAME), {
            run_id: runId, report_dir: reportDir, run_mode: 'authoritative', ownerId: 'writer',
          });
          if (!lock) throw new Error('fixture runner lock busy');
          const control = ensureRunControl(runDir, runId);
          if (!casAcquireRunOwner(runDir, runId, control.current_epoch, { kind: 'process', owner_id: lock.ownerId }).ok) {
            throw new Error('fixture owner busy');
          }
          process.send('locked');
          setInterval(() => {}, 1000);
        `, runDir, testRunId, reportDir,
      ], { cwd: path.join(frameworkRoot, 'harness'), stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
      const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
      try {
        const [ready] = await once(child, 'message', { signal: AbortSignal.timeout(8000) });
        assert.equal(ready, 'locked');
        const lock = readLockRecord(lockPath)!;
        assert.equal(lock.pid, child.pid);
        assert.equal(isLockStale(lock), false);
        const signed = issueDesign(project, 'killed-author', 'local-ux', false, null, 'process');
        signed.append({ type: 'agent_process_bound', invoke_id: 'killed-author', phase: signed.phase, pid: child.pid });
        assert.deepEqual(state(project, 'uninstall').requestIds, ['killed-author']);
        assert.equal(fs.readFileSync(path.join(project, asset), 'utf8'), '# initial\n');
        const original = fs.readFileSync(path.join(project, signed.path));
        const eventsPath = path.join(runDir, 'events.jsonl');
        const events = fs.readFileSync(eventsPath);
        assert(child.kill('SIGKILL'));
        await closed;
        assert.equal(isLockStale(readLockRecord(lockPath)!), true);

        const expected = [{ requestId: 'killed-author', runId: testRunId, requestFile: signed.path, reason: '运行锁已失效或已释放' }];
        releaseLock(lockPath, lock.ownerId);
        assert(!fs.existsSync(lockPath));
        const removed = state(project, 'uninstall');
        assert.deepEqual(removed.inactiveRequests, expected);
        assert(removed.filesRemoved.includes(asset));
        assert(!fs.existsSync(path.join(extensionDir, 'ux/skills/ux/SKILL.md')));
        const installed = cli(project, 'install', source, 'ux').mutation;
        assert(installed.filesWritten.includes(asset));
        assert.equal(fs.readFileSync(path.join(project, asset), 'utf8'), '# upgrade after orphan\n');
        assert.deepEqual(fs.readFileSync(path.join(project, signed.path)), original);
        assert.deepEqual(fs.readFileSync(eventsPath), events);
        const history = inspectExtensionRequest(project, signed.path, 'ux');
        assert.equal(history.requestId, 'killed-author');
        assert.equal(history.settled, false);
        assert.deepEqual(history.results, []);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        await closed;
      }
    }),
  },
  {
    name: '独占新增资源保护已有文件，清理部分写入且只观察成功后实际落盘的内容',
    run: () => inProject((project) => {
      const target = path.join(project, 'resource.md');
      const observed: ExtensionFileChange[] = [];
      const observe = (change: ExtensionFileChange) => observed.push(change);
      write(target, 'host-owned');
      assert.throws(() => writeExtensionFileAtomic(target, 'candidate', true, observe), { code: 'EEXIST' });
      assert.equal(fs.readFileSync(target, 'utf8'), 'host-owned');
      assert.deepEqual(observed, []);
      fs.unlinkSync(target);

      const originalWrite = fs.writeFileSync;
      const fault = mock.method(require('fs') as typeof fs, 'writeFileSync', (file: Parameters<typeof fs.writeFileSync>[0]) => {
        originalWrite(file, 'partial');
        throw new Error('injected file write failure');
      });
      try {
        assert.throws(() => writeExtensionFileAtomic(target, 'candidate', true, observe), /injected file write failure/);
      } finally {
        fault.mock.restore();
      }
      assert(!fs.existsSync(target));
      assert.deepEqual(observed, []);
      writeExtensionFileAtomic(target, 'candidate', true, observe);
      assert.equal(fs.readFileSync(target, 'utf8'), 'candidate');
      assert.deepEqual(observed, [{ path: target, pre_sha256: null, post_sha256: createHash('sha256').update('candidate').digest('hex') }]);
    }),
  },
  {
    name: '管理操作后段失败仍只记已经落盘的精确文件变化',
    run: () => inProject((project, source) => {
      fs.mkdirSync(path.join(project, 'CLAUDE.md'));
      const signed = issueDesign(project, 'partial-install-author', 'local-ux', false, {
        projectRoot: project, feature: 'opening', executionRole: 'author', phaseOrder: [], domains: [],
        protectedRoots: ['doc/extensions', '.agents', '.claude', 'AGENTS.md'],
        diagnostics: [], unresolvedSourcePhases: [],
      });
      const result = runCli(project, 'install', source, 'ux');
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /路径不是普通文件：CLAUDE\.md/);
      const observations = fs.readFileSync(path.join(signed.runDir, 'events.jsonl'), 'utf8').trim().split('\n')
        .map(line => JSON.parse(line))
        .filter(event => event.type === 'phase_write_observed' && event.producer === 'extension-management');
      assert.equal(observations.length, 1);
      const receipt = observations[0];
      assert.equal(receipt.invoke_id, 'partial-install-author');
      assert.deepEqual(receipt.produced.map((row: { path: string }) => row.path).sort(), [
        '.agents/skills/ux/SKILL.md', '.claude/commands/ux.md', 'AGENTS.md', 'doc/extensions/.gitignore', 'doc/extensions/manifest.yaml',
        'doc/extensions/ux/knowledge/intake.md', 'doc/extensions/ux/manifest.yaml', 'doc/extensions/ux/skills/ux/SKILL.md', 'doc/extensions/ux/skills/ux/reference/stable.md',
      ]);
      for (const row of receipt.produced) {
        assert.equal(row.pre_sha256, null);
        assert.equal(row.post_sha256, createHash('sha256').update(fs.readFileSync(path.join(project, row.path))).digest('hex'));
      }
    }),
  },
  {
    name: '历史检视只读取已接受交回明确链接且字节仍匹配本次执行窗的作者报告',
    run: () => inProject(project => {
      const blueprint = 'doc/features/opening/blueprint';
      const linked = `${blueprint}/author handoff.md`;
      const old = `${blueprint}/old.md`;
      const unlinked = `${blueprint}/unlinked.md`;
      const unrelated = 'doc/other-request.md';
      const report = (artifact: string) => `extension-result: ${JSON.stringify({
        ability: 'ux', binding: 'fill', status: 'generated', artifacts: [artifact],
      })}\n`;
      write(path.join(project, old), report('from-old-request.ux.yaml'));
      const signed = issueDesign(project, 'linked-author', 'local-ux', false, {
        projectRoot: project, feature: 'opening', executionRole: 'author', phaseOrder: [],
        domains: [{ owner: 'initial-design-author', match: 'prefix', kind: 'artifact', path: blueprint, source: 'request' }],
        protectedRoots: [blueprint, unrelated], diagnostics: [], unresolvedSourcePhases: [],
      }, 'session', () => write(path.join(project, unrelated), report('unrelated-before-binding.ux.yaml')));
      write(path.join(project, unrelated), report('unrelated-after-binding.ux.yaml'));
      write(path.join(project, linked), report('from-linked-report.ux.yaml'));
      write(path.join(project, unlinked), report('from-unlinked-report.ux.yaml'));
      const encodedPath = path.join(project, linked).replace(/\\/g, '/').replace(/ /g, '%20');
      acceptSessionExecution({
        runDir: signed.runDir, issued: signed.issued, emit: signed.append,
        report: { phase: signed.phase, status: 'passed', details: `[旧说明](${old}) · [其他任务](${unrelated}) · [本次作者交回](${encodedPath})` },
      });

      const before = projectFiles(project);
      assert.deepEqual(inspectExtensionRequest(project, signed.path, 'ux').results, [{
        ability: 'ux', binding: 'fill', status: 'generated', evidence: 'author-report',
        reportedArtifacts: ['from-linked-report.ux.yaml'], reportPath: linked,
      }]);
      assert.deepEqual(projectFiles(project), before, 'inspect --readonly --request reads the signed originals only');
      write(path.join(project, linked), report('modified-after-acceptance.ux.yaml'));
      const changed = inspectExtensionRequest(project, signed.path, 'ux');
      assert.deepEqual(changed.results, []);
      assert.match(String(changed.message), /未提供可核对/);
    }),
  },
  {
    name: 'CU 作者的已有签发原件占用同一已安装资源，交回后才能清理',
    run: () => inProject((project, source, extensionDir) => {
      state(project, 'install', { source });
      const signed = issueDesign(project, 'cu-author', 'local-ux', true);
      assert.deepEqual(state(project, 'uninstall').requestIds, ['cu-author']);
      assert.equal(inspectExtensionRequest(project, signed.path, 'ux').requestId, 'cu-author');
      signed.append({ type: 'agent_invoke_end', invoke_id: 'cu-author', phase: signed.phase, exit_code: 0 });
      state(project, 'uninstall');
      assert(!fs.existsSync(path.join(extensionDir, 'ux/skills/ux/SKILL.md')));
    }),
  },
  {
    name: '具名 CLI 物化并撤下已接入适配器的入口，逐字节保留宿主手写正文',
    run: () => inProject((project, source) => {
      const handWritten = '# 我的宿主说明\n\n生产设置请参考原文。\n';
      const rootEntry = path.join(project, 'AGENTS.md');
      write(rootEntry, handWritten);
      const first = cli(project, 'install', source, 'ux');
      assert(first.inspection.rows.some((item: { bindingId: string; state: string }) => item.bindingId === 'fill' && item.state === 'scheduled'));
      assert(fs.readFileSync(rootEntry, 'utf8').startsWith(handWritten));
      const generated = path.join(project, '.claude/commands/ux.md');
      assert(fs.existsSync(generated));
      assert(fs.existsSync(path.join(project, '.agents/skills/ux/SKILL.md')));
      const disabled = cli(project, 'disable', 'ux');
      assert(disabled.mutation.closedMaterializations[0].bridges.some((bridge: { filesRemoved: string[] }) => bridge.filesRemoved.includes('.claude/commands/ux.md')));
      assert(!fs.existsSync(generated));
      assert(fs.readFileSync(rootEntry, 'utf8').startsWith(handWritten));
      assert(!fs.readFileSync(rootEntry, 'utf8').includes('skills/ux/SKILL.md'));
    }),
  },
  {
    name: 'CLI 先拒绝缺少入口的包，同版本修复后按自定义路径准备 Skill 并独立诊断未知时点',
    run: () => inProject((project, source, root) => {
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      const custom = 'base/recipes/SKILL.md';
      raw.provides.skills.ux = custom;
      raw.bindings.unsupported = { ...raw.bindings.fill, at: 'component-design.unavailable@1' };
      write(manifest, YAML.stringify(raw));
      const bad = runCli(project, 'install', source, 'ux');
      assert.equal(bad.status, 1, bad.stderr);
      for (const location of [manifest, 'provides.skills.ux', custom]) assert(bad.stderr.includes(location), bad.stderr);
      assert(!fs.existsSync(root));
      assert(!fs.existsSync(path.join(project, 'AGENTS.md')));
      write(path.join(source, custom), '# supported action');
      const good = cli(project, 'install', source, 'ux');
      assert(good.mutation.outcomes[0].incompatibleBindings.some((item: { id: string }) => item.id === 'unsupported'));
      assert.equal(cli(project, 'prepare-skill', '--plugin', 'ux', '--skill', 'ux').path, `doc/extensions/ux/${custom}`);
      const bindings = publishedBindings(project);
      assert.equal(bindings.find(item => item.id === 'fill')?.absPath, path.join(root, 'ux', custom));
      assert(bindings.find(item => item.id === 'fill')?.enabled);
      assert(!bindings.find(item => item.id === 'unsupported')?.enabled);
    }),
  },
  {
    name: '坏新版不清理孤儿或撤旧桥，旧数组普通包可由同源映射新版替换',
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      dynamicSource(source, '1.0.0');
      cli(project, 'install', source, 'ux');
      const local = 'node_modules/pending/SKILL.md';
      const srcManifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(srcManifest, 'utf8'));
      raw.version = '2.0.0';
      raw.provides.skills.ux = local;
      write(srcManifest, YAML.stringify(raw));
      write(path.join(source, local), '# local-only');
      const orphan = path.join(root, 'orphan/node_modules/residual');
      write(orphan, '# orphan');
      const ignore = path.join(root, '.gitignore');
      const currentIgnore = fs.readFileSync(ignore, 'utf8');
      write(ignore, currentIgnore.replace('# END AgentMaison extension management', '# plugin: orphan\n/orphan/node_modules/\n# END AgentMaison extension management'));
      const installedManifest = path.join(root, 'ux/manifest.yaml');
      const teamManifest = path.join(root, 'manifest.yaml');
      const originals = [installedManifest, teamManifest, ignore, orphan, path.join(root, 'ux/skills/ux/SKILL.md'),
        path.join(root, 'ux/knowledge/guide.md'), path.join(project, 'AGENTS.md'), path.join(project, '.claude/commands/ux.md'),
        path.join(project, '.agents/skills/ux/SKILL.md')].map(file => [file, fs.readFileSync(file)] as const);
      const bad = runCli(project, 'install', source, 'ux');
      assert.equal(bad.status, 1, bad.stderr);
      assert(bad.stderr.includes(local), bad.stderr);
      assert.match(bad.stderr, /不会随包导入/);
      for (const [file, bytes] of originals) assert.deepEqual(fs.readFileSync(file), bytes, file);
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades')));

      const old = YAML.parse(fs.readFileSync(installedManifest, 'utf8'));
      old.provides.skills = ['ux'];
      const legacyBytes = YAML.stringify(old);
      write(installedManifest, legacyBytes);
      const registered = YAML.parse(fs.readFileSync(teamManifest, 'utf8'));
      registered.plugins.ux.files['manifest.yaml'] = createHash('sha256').update(legacyBytes).digest('hex');
      write(teamManifest, YAML.stringify(registered));
      raw.provides.skills.ux = 'skills/ux/SKILL.md';
      write(srcManifest, YAML.stringify(raw));
      const upgraded = cli(project, 'install', source, 'ux');
      assert.equal(upgraded.mutation.outcomes[0].state, 'enabled');
      assert(upgraded.cleaned.some((entry: { plugin: string; state: string }) => entry.plugin === 'orphan' && entry.state === 'removed'));
      assert.equal(YAML.parse(fs.readFileSync(installedManifest, 'utf8')).version, '2.0.0');
    }),
  },
  {
    name: '就地登记拒绝存在于排除目录及本地输出中的 Skill',
    run: () => inProject((project, source, root) => {
      cli(project, 'init');
      const installed = path.join(root, 'ux');
      fs.cpSync(source, installed, { recursive: true });
      const plugin = path.join(installed, 'manifest.yaml');
      const host = path.join(root, 'manifest.yaml');
      const before = fs.readFileSync(host);
      const raw = YAML.parse(fs.readFileSync(plugin, 'utf8'));
      raw.activation = { steps: [{ id: 'local', scope: 'local', cwd: '.', run: ['node', 'build.cjs'],
        outputs: ['package-local'], ready: { version_file: 'package-local/index.json' } }] };
      for (const candidate of ['node_modules/cache/SKILL.md', 'base/.npm-cache/SKILL.md', 'package-local/SKILL.md']) {
        raw.provides.skills.ux = candidate;
        write(plugin, YAML.stringify(raw));
        write(path.join(installed, candidate), '# exists on disk');
        assert.throws(() => state(project, 'install', { source: installed }), error =>
          (error as Error).message.includes(candidate) && (error as Error).message.includes('不会随包导入'));
        assert.deepEqual(fs.readFileSync(host), before);
        assert.equal(fs.readFileSync(path.join(installed, candidate), 'utf8'), '# exists on disk');
      }
    }),
  },
  {
    name: '换目录的同版异包及宿主双改被拒绝，兼容升级保留停用选择和宿主文件',
    run: () => inProject((project, source, root) => {
      state(project, 'install', { source, noEnable: true });
      const another = path.join(path.dirname(source), 'another');
      fs.cpSync(source, another, { recursive: true });
      const manifest = path.join(another, 'manifest.yaml');
      const offered = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      write(path.join(another, 'knowledge/intake.md'), 'changed in source');
      assert.throws(() => state(project, 'install', { source: another }), /更换版本号/);
      write(path.join(root, 'ux/knowledge/intake.md'), 'edited by host');
      offered.version = '2.0.0';
      write(manifest, YAML.stringify(offered));
      const before = captureInstall(project, root);
      const conflicting = runCli(project, 'install', another, 'ux');
      assert.equal(conflicting.status, 1, conflicting.stderr + conflicting.stdout);
      assert.match(conflicting.stderr, /宿主改写与来源升级冲突/);
      assert.deepEqual(captureInstall(project, root), before);
      write(path.join(another, 'knowledge/intake.md'), '# intake\n');
      offered.bindings.new = { ...offered.bindings.read };
      write(manifest, YAML.stringify(offered));
      assert.equal(state(project, 'install', { source: another }).outcomes[0].state, 'installed');
      const installed = YAML.parse(fs.readFileSync(path.join(root, 'manifest.yaml'), 'utf8')).plugins.ux;
      assert.equal(installed.enabled, false);
      assert.equal(installed.source, fs.realpathSync(another));
      assert.equal(installed.bindings.new, false);
      assert.equal(installed.version, undefined);
      assert(state(project, 'uninstall').retained.some(item => item.path.endsWith('knowledge/intake.md')));
      assert.equal(fs.readFileSync(path.join(root, 'ux/knowledge/intake.md'), 'utf8'), 'edited by host');
    }),
  },
  {
    name: '换目录同版本重装校验宿主已经改过且将保留的插件 Skill 清单',
    run: () => inProject((project, source, root) => {
      const alternative = 'alternative/SKILL.md';
      write(path.join(source, alternative), '# Alternate packaged Skill');
      state(project, 'install', { source });
      const another = path.join(path.dirname(source), 'another');
      fs.cpSync(source, another, { recursive: true });
      const manifest = path.join(root, 'ux/manifest.yaml');
      const host = path.join(root, 'manifest.yaml');
      const persisted = fs.readFileSync(host);
      const installed = fs.readFileSync(manifest);
      assert.equal(state(project, 'install', { source: another }).changed, false);
      assert.deepEqual(fs.readFileSync(host), persisted);
      fs.unlinkSync(manifest);
      assert.equal(state(project, 'install', { source: another }).changed, true);
      assert.deepEqual(fs.readFileSync(manifest), installed);
      assert.deepEqual(fs.readFileSync(host), persisted);
      const retained = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      retained.provides.skills.ux = alternative;
      const valid = YAML.stringify(retained);
      write(manifest, valid);
      assert.equal(state(project, 'install', { source: another }).outcomes[0].state, 'enabled');
      assert.equal(fs.readFileSync(manifest, 'utf8'), valid);
      assert.equal(publishedBindings(project).find(item => item.id === 'fill')?.absPath, path.join(root, 'ux', alternative));

      retained.provides.skills.ux = 'missing/SKILL.md';
      const invalid = YAML.stringify(retained);
      write(manifest, invalid);
      const attempted = runCli(project, 'install', another, 'ux');
      assert.equal(attempted.status, 1, attempted.stderr + attempted.stdout);
      for (const part of [manifest, 'provides.skills.ux', 'missing/SKILL.md']) assert(attempted.stderr.includes(part), attempted.stderr);
      assert.equal(fs.readFileSync(manifest, 'utf8'), invalid);
      assert.deepEqual(fs.readFileSync(host), persisted);
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades')));
    }),
  },
  {
    name: 'install resolves an explicit CLI source from the working directory and records a project-relative source',
    run: () => inProject(project => {
      const cwd = path.join(project, 'framework', 'harness');
      fs.mkdirSync(cwd, { recursive: true });
      const sample = 'framework/docs/operations/samples/design-notes';
      fs.cpSync(path.join(frameworkRoot, 'docs/operations/samples/design-notes'), path.join(project, sample), { recursive: true });
      const installed = spawnSync(process.execPath, [
        ...testCliArgs(path.join(frameworkRoot, 'harness/scripts/extension.ts')),
        'install', '../docs/operations/samples/design-notes', '--no-enable', '--project-root', project, '--json',
      ], { cwd, encoding: 'utf8', timeout: 15_000 });
      assert.equal(installed.status, 0, installed.stderr + installed.stdout);
      const registered = loadInstanceExtensions(project, undefined, { frameworkRoot }).plugins['design-notes'];
      assert.equal(registered.source, sample);
      assert.equal(registered.enabled, false);
    }),
  },
  ...(['导入包', '就地登记', '裸 Skill'] as const).map(original => ({
    name: `${original}不能直接切换为另外两种安装方式，孤儿、入口、登记及安装文件均保留`,
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      const installed = path.join(root, 'ux');
      const bare = path.join(path.dirname(source), 'bare');
      write(path.join(bare, 'SKILL.md'), '---\nname: ux\n---\n# Bare UX guide\n');
      const offers = { '导入包': source, '就地登记': installed, '裸 Skill': bare };
      if (original === '就地登记') {
        cli(project, 'init');
        fs.cpSync(source, installed, { recursive: true });
      }
      cli(project, 'install', offers[original], 'ux');
      const ignore = path.join(root, '.gitignore');
      write(ignore, fs.readFileSync(ignore, 'utf8').replace('# END AgentMaison extension management',
        '# plugin: orphan\n/orphan/node_modules/\n# END AgentMaison extension management'));
      write(path.join(root, 'orphan/node_modules/residual'), '# eligible for cleanup\n');
      const before = captureInstall(project, root);
      for (const [kind, candidate] of Object.entries(offers)) {
        if (kind === original) continue;
        const result = runCli(project, 'install', candidate, 'ux');
        assert.equal(result.status, 1, `${original} → ${kind}: ${result.stderr}${result.stdout}`);
        assert.match(result.stderr, /先卸载/);
        assert.deepEqual(captureInstall(project, root), before);
      }
    }),
  })),
  {
    name: '裸 Skill 换目录更新内容并保留宿主手改声明和手工入口',
    run: () => inProject((project, source, root) => {
      const bare = path.join(source, 'bare');
      write(path.join(bare, 'SKILL.md'), '---\nname: bare-guide\n---\nCall deliberately.\n');
      write(path.join(bare, 'install.cjs'), 'process.exit(69)');
      cli(project, 'install', bare);
      assert.equal(publishedBindings(project).length, 0);
      assert.equal(cli(project, 'prepare-skill', '--plugin', 'bare-guide', '--skill', 'bare-guide').path,
        'doc/extensions/bare-guide/skills/bare-guide/SKILL.md');
      const manifest = path.join(root, 'bare-guide/manifest.yaml');
      const plugin = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      assert.deepEqual(plugin.provides.skills, { 'bare-guide': 'skills/bare-guide/SKILL.md' });
      assert.equal(plugin.activation, undefined);
      const handWritten = 'handwritten/SKILL.md';
      plugin.provides.skills['bare-guide'] = handWritten;
      write(path.join(root, 'bare-guide', handWritten), '# Hosted manual entry');
      plugin.bindings = { fill: { at, kind: 'action', ref: 'bare-guide' } };
      const edited = YAML.stringify(plugin);
      write(manifest, edited);
      const another = path.join(path.dirname(source), 'another-bare');
      const offered = '---\nname: bare-guide\n---\nUpdated from another directory.\n';
      write(path.join(another, 'SKILL.md'), offered);
      cli(project, 'install', another);
      assert.equal(fs.readFileSync(manifest, 'utf8'), edited);
      assert.equal(fs.readFileSync(path.join(root, 'bare-guide/skills/bare-guide/SKILL.md'), 'utf8'), offered);
      assert.equal(YAML.parse(fs.readFileSync(path.join(root, 'manifest.yaml'), 'utf8')).plugins['bare-guide'].source, 'bare-skill:bare-guide');
      assert.equal(cli(project, 'prepare-skill', '--plugin', 'bare-guide', '--skill', 'bare-guide').path,
        `doc/extensions/bare-guide/${handWritten}`);
      assert.equal(fs.readFileSync(path.join(root, 'bare-guide', handWritten), 'utf8'), '# Hosted manual entry');
      assert(!publishedBindings(project)[0].enabled);
    }),
  },
  {
    name: '保留的旧数组裸 Skill 拒绝重装，卸载后新装可准备入口',
    run: () => inProject((project, source, root) => {
      const bare = path.join(source, 'bare');
      const entry = 'skills/bare-guide/SKILL.md';
      write(path.join(bare, 'SKILL.md'), '---\nname: bare-guide\n---\nCall deliberately.\n');
      cli(project, 'install', bare);
      const manifest = path.join(root, 'bare-guide/manifest.yaml');
      const plugin = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      plugin.provides.skills = ['bare-guide'];
      const old = YAML.stringify(plugin);
      write(manifest, old);
      const host = path.join(root, 'manifest.yaml');
      const registered = YAML.parse(fs.readFileSync(host, 'utf8'));
      registered.plugins['bare-guide'].files['manifest.yaml'] = createHash('sha256').update(old).digest('hex');
      write(host, YAML.stringify(registered));
      const originals = [manifest, host, path.join(root, 'bare-guide', entry), path.join(project, '.agents/skills/bare-guide/SKILL.md')]
        .map(file => [file, fs.readFileSync(file)] as const);
      const bad = runCli(project, 'install', bare);
      assert.equal(bad.status, 1, bad.stderr);
      assert.match(bad.stderr, /provides\.skills.*先卸载再安装/);
      for (const [file, bytes] of originals) assert.deepEqual(fs.readFileSync(file), bytes, file);
      assert.equal(cli(project, 'uninstall', 'bare-guide').mutation.outcomes[0].state, 'uninstalled');
      assert(!fs.existsSync(manifest));
      cli(project, 'install', bare);
      assert.equal(cli(project, 'prepare-skill', '--plugin', 'bare-guide', '--skill', 'bare-guide').path,
        `doc/extensions/bare-guide/${entry}`);
    }),
  },
  {
    name: 'upgrade stops new dispatch while in flight, preserves team switch and rolls back failed activation',
    run: () => inProject((project, source, root) => {
      dynamicSource(source, '1.0.0');
      state(project, 'install', { source });
      const active = issueDesign(project, 'upgrade-author', source);
      const old = fs.readFileSync(path.join(root, 'manifest.yaml'));
      const guide = path.join(root, 'ux/knowledge/guide.md');
      dynamicSource(source, '2.0.0', true);
      assert.deepEqual(state(project, 'install', { source }).requestIds, ['upgrade-author']);
      assert.deepEqual(fs.readFileSync(path.join(root, 'manifest.yaml')), old);
      assert.equal(fs.readFileSync(guide, 'utf8'), '1.0.0');
      assert(!prepareExtensionPlugins(project, frameworkRoot, () => ['ux']).bundle.manualSkills.length);
      active.append({ type: 'agent_invoke_end', invoke_id: 'upgrade-author', phase: active.phase });
      const failed = state(project, 'install', { source });
      assert.match(failed.outcomes[0].reason ?? '', /旧版已恢复/);
      assert.equal(fs.readFileSync(guide, 'utf8'), '1.0.0');
      assert(prepareExtensionPlugins(project, frameworkRoot, () => ['ux']).bundle.manualSkills.length);
      dynamicSource(source, '2.0.0');
      assert.equal(state(project, 'install', { source }).outcomes[0].state, 'enabled');
      assert.equal(fs.readFileSync(guide, 'utf8'), '2.0.0');
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades/ux')));
    }),
  },
  {
    name: '登记来源被同事的升级更新后，原签发阻塞对应绑定及整包清理，其他绑定可停用',
    run: () => inProject((project, source, root) => {
      dynamicSource(source, '1.0.0');
      cli(project, 'install', source, 'ux');
      const settle = issueInstalledDesign(project, 'old-source-author', fs.realpathSync(source));
      const team = path.join(root, 'manifest.yaml');
      const manifest = YAML.parse(fs.readFileSync(team, 'utf8'));
      manifest.plugins.ux.source = path.join(path.dirname(source), 'coworker-source');
      write(team, YAML.stringify(manifest));

      assert.deepEqual(state(project, 'disable', { binding: 'fill' }).requestIds, ['old-source-author']);
      assert.equal(state(project, 'disable', { binding: 'read' }).outcomes[0].state, 'disabled');
      assert.deepEqual(state(project, 'disable').requestIds, ['old-source-author']);
      const [installation] = cli(project, 'inspect', 'ux').inspection.installations;
      assert.equal(installation.state, 'pending_cleanup');
      assert.deepEqual(installation.pendingCleanup.requestIds, ['old-source-author']);
      const guide = path.join(root, 'ux/knowledge/guide.md');
      assert.equal(fs.readFileSync(guide, 'utf8'), '1.0.0');
      settle();
      assert.equal(state(project, 'disable').outcomes[0].state, 'disabled');
      assert(!fs.existsSync(guide));
    }),
  },
  {
    name: '同暂存版本可以换目录改选异包，替换暂存时中断后原命令可继续',
    run: () => inProject((project, source, root) => {
      dynamicSource(source, '1.0.0');
      cli(project, 'install', source, 'ux');
      state(project, 'enable', { binding: 'fill', at });
      const settle = issueInstalledDesign(project, 'new-stage-author', fs.realpathSync(source));
      const originalOffer = path.join(path.dirname(source), 'first-offer');
      fs.cpSync(source, originalOffer, { recursive: true });
      dynamicSource(originalOffer, '1.0.1');
      const revisedOffer = path.join(path.dirname(source), 'revised offer');
      fs.cpSync(originalOffer, revisedOffer, { recursive: true });
      const resource = 'skills/ux/reference/stable.md';
      write(path.join(revisedOffer, resource), '# revised offer\n');
      const team = path.join(root, 'manifest.yaml');
      const stage = path.join(root, '.manifest-upgrades/ux');
      const old = fs.readFileSync(team);
      const firstWait = runCli(project, 'install', originalOffer, 'ux');
      assert.equal(firstWait.status, 1, firstWait.stderr + firstWait.stdout);
      assert.deepEqual(JSON.parse(firstWait.stdout).mutation.requestIds, ['new-stage-author']);
      assert.equal(fs.readFileSync(path.join(stage, resource), 'utf8'), '# initial\n');
      interruptInstall(project, revisedOffer, `
        const path = require('node:path');
        const remove = fs.rmSync;
        fs.rmSync = (target, options) => {
          remove(target, options);
          if (path.dirname(target) === ${JSON.stringify(stage)} && path.basename(target) !== 'manifest.yaml') process.exit(87);
        };
      `);
      const pending = cli(project, 'inspect', 'ux').inspection.installations[0].pendingUpgrade;
      const disable = runCli(project, 'disable', 'ux');
      assert.equal(disable.status, 1, disable.stderr + disable.stdout);
      assert.equal(disable.stderr.includes(pending), true, disable.stderr);
      assert.match(disable.stderr, /另一版本/);
      assert.match(disable.stderr, /当前版本/);

      const waiting = runCli(project, 'install', revisedOffer, 'ux');
      assert.equal(waiting.status, 1, waiting.stderr + waiting.stdout);
      const { mutation } = JSON.parse(waiting.stdout);
      assert.deepEqual(mutation.requestIds, ['new-stage-author']);
      assert.deepEqual(mutation.outcomes[0].pending.command, ['install', revisedOffer, 'ux']);
      assert(mutation.retryCommand.includes(revisedOffer), mutation.retryCommand);
      assert.equal(fs.readFileSync(path.join(stage, resource), 'utf8'), '# revised offer\n');
      assert.deepEqual(fs.readFileSync(team), old);
      assert.equal(fs.readFileSync(path.join(root, 'ux', resource), 'utf8'), '# initial\n');
      settle();
      const upgraded = cli(project, ...mutation.outcomes[0].pending.command);
      assert.equal(upgraded.mutation.outcomes[0].state, 'enabled');
      const selection = YAML.parse(fs.readFileSync(team, 'utf8')).plugins.ux;
      assert.equal(selection.source, fs.realpathSync(revisedOffer));
      assert.equal(selection.bindings.fill, true);
      assert.deepEqual(selection.binding_overrides, { fill: { at } });
      assert.equal(fs.readFileSync(path.join(root, 'ux', resource), 'utf8'), '# revised offer\n');
      assert(!fs.existsSync(stage));
    }),
  },
  {
    name: '只有暂存时，同已装版本异包及预检失败均保留暂存、登记、文件和停派入口状态',
    run: () => inProject((project, source, root) => {
      dynamicSource(source, '1.0.0');
      cli(project, 'install', source, 'ux');
      const settle = issueInstalledDesign(project, 'bad-offer-author', fs.realpathSync(source));
      const offer = path.join(path.dirname(source), 'good-offer');
      fs.cpSync(source, offer, { recursive: true });
      dynamicSource(offer, '1.0.1');
      const staged = runCli(project, 'install', offer, 'ux');
      assert.equal(staged.status, 1, staged.stderr + staged.stdout);
      assert.deepEqual(JSON.parse(staged.stdout).mutation.requestIds, ['bad-offer-author']);

      const before = captureInstall(project, root);
      assert(fs.existsSync(path.join(root, '.manifest-upgrades/ux/manifest.yaml')));
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades/.previous-ux')));
      const bad = path.join(path.dirname(source), 'bad-offer');
      fs.cpSync(source, bad, { recursive: true });
      write(path.join(bad, 'skills/ux/reference/stable.md'), '# wrong contents\n');
      const sameVersion = runCli(project, 'install', bad, 'ux');
      assert.equal(sameVersion.status, 1, sameVersion.stderr + sameVersion.stdout);
      assert.match(sameVersion.stderr, /更换版本号/);
      assert.deepEqual(captureInstall(project, root), before);

      dynamicSource(bad, '1.0.2');
      fs.unlinkSync(path.join(bad, 'skills/ux/SKILL.md'));
      const malformed = runCli(project, 'install', bad, 'ux');
      assert.equal(malformed.status, 1, malformed.stderr + malformed.stdout);
      assert.match(malformed.stderr, /provides\.skills\.ux/);
      assert.deepEqual(captureInstall(project, root), before);
      settle();
    }),
  },
  {
    name: '同版取消恢复替换前中断时已撤出的旧准备效果及入口',
    run: () => inProject((project, source, root) => {
      dynamicSource(source, '1.0.0');
      cli(project, 'install', source, 'ux');
      const team = path.join(root, 'manifest.yaml');
      const guide = path.join(root, 'ux/knowledge/guide.md');
      const ready = path.join(root, 'ux/knowledge/index.json');
      const bridge = path.join(project, '.claude/commands/ux.md');
      const previous = fs.readFileSync(team);
      const previousBridge = fs.readFileSync(bridge);
      const newOffer = path.join(path.dirname(source), 'upgrade');
      fs.cpSync(source, newOffer, { recursive: true });
      dynamicSource(newOffer, '1.0.1');
      interruptInstall(project, newOffer, `
        const remove = fs.rmSync;
        fs.rmSync = (target, options) => {
          remove(target, options);
          if (target === ${JSON.stringify(ready)}) process.exit(87);
        };
      `);
      const stage = path.join(root, '.manifest-upgrades/ux');
      assert(fs.existsSync(path.join(stage, 'manifest.yaml')));
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades/.previous-ux')));
      assert(!fs.existsSync(guide));
      assert(!fs.existsSync(ready));
      assert(!fs.existsSync(bridge));
      assert.deepEqual(fs.readFileSync(team), previous);

      const oldOffer = path.join(path.dirname(source), 'original-again');
      fs.cpSync(source, oldOffer, { recursive: true });
      const cancelled = cli(project, 'install', oldOffer, 'ux');
      assert.equal(cancelled.mutation.outcomes[0].state, 'enabled');
      assert.deepEqual(fs.readFileSync(team), previous);
      assert.deepEqual(fs.readFileSync(bridge), previousBridge);
      assert.equal(fs.readFileSync(guide, 'utf8'), '1.0.0');
      assert.equal(JSON.parse(fs.readFileSync(ready, 'utf8')).plugin_version, '1.0.0');
      assert(!fs.existsSync(stage));
    }),
  },
  {
    name: '带在途请求取消已停用整包的升级时，开关及本机效果保持原样直到交回',
    run: () => inProject((project, source, root) => {
      dynamicSource(source, '1.0.0');
      cli(project, 'install', source, 'ux');
      const settle = issueInstalledDesign(project, 'disabled-cancel-author', fs.realpathSync(source));
      assert.deepEqual(state(project, 'disable').requestIds, ['disabled-cancel-author']);
      const team = path.join(root, 'manifest.yaml');
      const old = fs.readFileSync(team);
      const offer = path.join(path.dirname(source), 'upgrade');
      fs.cpSync(source, offer, { recursive: true });
      dynamicSource(offer, '1.0.1');
      const staged = runCli(project, 'install', offer, 'ux');
      assert.equal(staged.status, 1, staged.stderr + staged.stdout);
      assert.deepEqual(JSON.parse(staged.stdout).mutation.requestIds, ['disabled-cancel-author']);
      const cancelled = cli(project, 'install', source, 'ux');
      assert.equal(cancelled.mutation.outcomes[0].state, 'installed');
      assert.deepEqual(fs.readFileSync(team), old);
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades/ux')));
      assert(!fs.existsSync(path.join(project, '.claude/commands/ux.md')));
      const guide = path.join(root, 'ux/knowledge/guide.md');
      assert.equal(fs.readFileSync(guide, 'utf8'), '1.0.0');
      settle();
      assert.equal(state(project, 'disable').outcomes[0].state, 'disabled');
      assert(!fs.existsSync(guide));
    }),
  },
  {
    name: 'Git keeps handwritten ignores and cleans only managed residuals in deleted and disabled plugins',
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      dynamicSource(source, '1.0.0');
      write(path.join(root, '.gitignore'), '# handwritten\n/notes/\n');
      state(project, 'install', { source });
      const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
      assert(ignore.startsWith('# handwritten\n/notes/\n'));
      const team = path.join(root, 'manifest.yaml');
      const host = YAML.parse(fs.readFileSync(team, 'utf8'));
      host.plugins.ux.enabled = false;
      write(team, YAML.stringify(host));
      assert.equal(prepareExtensionPlugins(project, frameworkRoot, () => []).cleaned[0].state, 'removed');
      assert(!fs.existsSync(path.join(root, 'ux/knowledge/guide.md')));
      state(project, 'uninstall');
      write(path.join(root, 'ux/knowledge/guide.md'), 'local residual');
      write(path.join(root, 'ux/private.md'), 'host-owned');
      assert.equal(cleanupDeletedExtensionPlugins(project, frameworkRoot)[0].state, 'retained');
      assert(fs.existsSync(path.join(root, 'ux/private.md')));
      fs.unlinkSync(path.join(root, 'ux/private.md'));
      assert.equal(cli(project, 'inspect').cleaned[0].state, 'removed');
      assert(!fs.existsSync(path.join(root, 'ux')));
      assert.equal(fs.readFileSync(path.join(root, '.gitignore'), 'utf8'), ignore);
    }),
  },
  {
    name: '拉取他人卸载提交后首次 install 清理旧 .adapt 并在回执报告',
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      dynamicSource(source, '1.0.0', false, '.adapt');
      cli(project, 'install', source, 'ux');
      const retired = 'doc/extensions/ux/.adapt/from-previous-install';
      write(path.join(project, retired), 'ignored local-only effect\n');
      const coworker = coworkerCheckout(project);
      assert.equal(git(project, 'check-ignore', '--', retired), retired);
      assert(git(project, 'ls-files', '--', 'doc/extensions/ux').includes('doc/extensions/ux/manifest.yaml'));
      assert.equal(cli(coworker, 'uninstall', 'ux').mutation.outcomes[0].state, 'uninstalled');
      commitExtensions(coworker);
      git(project, 'pull', '--ff-only', coworker, 'HEAD');
      assert.deepEqual(fs.readdirSync(path.join(root, 'ux')), ['.adapt']);
      assert.equal(fs.readFileSync(path.join(project, retired), 'utf8'), 'ignored local-only effect\n');
      assert.equal(git(project, 'ls-files', '--', 'doc/extensions/ux'), '');

      const result = cli(project, 'install', source, 'ux');
      assert(result.cleaned.some((entry: { plugin: string; state: string }) => entry.plugin === 'ux' && entry.state === 'removed'));
      assert.equal(result.mutation.outcomes[0].state, 'enabled');
      assert(!fs.existsSync(path.join(project, retired)));
      assert.equal(fs.readFileSync(path.join(root, 'ux/.adapt/guide.md'), 'utf8'), '1.0.0');
    }),
  },
  ...[false, true].map(handwritten => ({
    name: handwritten ? '卸载后留下不冲突的手写资料时原位再装，登记只含新包文件，真实冲突仍拒绝'
      : '未跟踪插件含 node_modules，卸载后首次 install 即成功',
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      cli(project, 'install', source, 'ux');
      const cache = path.join(root, 'ux/node_modules/residual/data');
      const manual = path.join(root, 'ux/maintainer-notes.md');
      write(cache, 'local dependency\n');
      if (handwritten) write(manual, 'preserve handwritten data\n');
      assert.equal(git(project, 'ls-files', '--', 'doc/extensions/ux'), '');
      const removed = cli(project, 'uninstall', 'ux');
      assert.equal(removed.mutation.outcomes[0].state, 'uninstalled');
      if (handwritten) {
        const refuse = (reason: RegExp) => {
          const kept = captureInstall(project, root);
          const attempted = runCli(project, 'install', source, 'ux');
          assert.equal(attempted.status, 1, attempted.stderr + attempted.stdout);
          assert.match(attempted.stderr, reason);
          assert.deepEqual(captureInstall(project, root), kept);
        };
        for (const relative of ['manifest.yaml', 'knowledge/intake.md']) {
          write(path.join(root, 'ux', relative), 'host copy\n');
          refuse(new RegExp(`无本次安装归属，保留：${relative}`));
          fs.rmSync(path.join(root, 'ux', relative));
        }
        write(path.join(root, '.manifest-upgrades/ux/manifest.yaml'), 'stage\n');
        refuse(/未决的升级暂存/);
        fs.rmSync(path.join(root, '.manifest-upgrades/ux'), { recursive: true });
        const elsewhere = path.join(project, 'elsewhere');
        write(path.join(elsewhere, 'note.md'), 'linked\n');
        fs.symlinkSync(elsewhere, path.join(root, 'ux/linked'), process.platform === 'win32' ? 'junction' : 'dir');
        const linked = runCli(project, 'install', source, 'ux');
        assert.equal(linked.status, 1);
        assert.match(linked.stderr, /跨目录链接/);
        fs.unlinkSync(path.join(root, 'ux/linked'));

        const original = fs.readFileSync(path.join(source, 'manifest.yaml'), 'utf8');
        dynamicSource(source, '1.0.0');
        const generated = YAML.parse(fs.readFileSync(path.join(source, 'manifest.yaml'), 'utf8')).activation.steps[0].outputs[0];
        write(path.join(root, 'ux', generated), 'host product\n');
        refuse(new RegExp(`无本次安装归属，保留：${generated}`));
        fs.rmSync(path.join(root, 'ux', generated));
        write(path.join(source, 'manifest.yaml'), original);

        assert.equal(cli(project, 'install', source, 'ux').mutation.outcomes[0].state, 'enabled');
        assert.equal(fs.readFileSync(manual, 'utf8'), 'preserve handwritten data\n');
        const { files } = YAML.parse(fs.readFileSync(path.join(root, 'manifest.yaml'), 'utf8')).plugins.ux;
        assert(files['manifest.yaml'] && !('maintainer-notes.md' in files));
        cli(project, 'uninstall', 'ux');
        assert(fs.existsSync(manual));
      } else {
        assert.equal(cli(project, 'install', source, 'ux').mutation.outcomes[0].state, 'enabled');
        assert(!fs.existsSync(cache));
        assert(fs.existsSync(path.join(root, 'ux/skills/ux/SKILL.md')));
      }
    }),
  })),
  {
    name: 'an upgraded local output can become a tracked provider resource',
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      dynamicSource(source, '1.0.0');
      state(project, 'install', { source });
      const manifest = path.join(source, 'manifest.yaml');
      const raw = YAML.parse(fs.readFileSync(manifest, 'utf8'));
      raw.version = '2.0.0';
      delete raw.activation;
      write(manifest, YAML.stringify(raw));
      write(path.join(source, 'knowledge/guide.md'), 'shared by the provider');
      assert.equal(state(project, 'install', { source }).outcomes[0].state, 'enabled');
      const file = 'doc/extensions/ux/knowledge/guide.md';
      git(project, 'add', '--', file);
      assert.equal(git(project, 'ls-files', '--', file), file);
      assert(fs.readFileSync(path.join(root, '.gitignore'), 'utf8').includes('/ux/knowledge/index.json'));
    }),
  },
  {
    name: '已替换文件的中断只能用同一完整暂存包从新目录恢复',
    run: () => inProject((project, source, root) => {
      dynamicSource(source, '1.0.0');
      state(project, 'install', { source });
      const oldSelection = fs.readFileSync(path.join(root, 'manifest.yaml'));
      const removed = 'skills/ux/reference/stable.md';
      const created = 'skills/ux/reference/created.md';
      const installedRemoved = path.join(root, 'ux', removed);
      dynamicSource(source, '2.0.0');
      fs.unlinkSync(path.join(source, removed));
      write(path.join(source, created), 'new resource');
      interruptInstall(project, source, `
        const unlink = fs.unlinkSync;
        fs.unlinkSync = (target) => {
          unlink(target);
          if (target === ${JSON.stringify(installedRemoved)}) process.exit(87);
        };
      `);
      assert.deepEqual(fs.readFileSync(path.join(root, 'manifest.yaml')), oldSelection);
      assert(!fs.existsSync(installedRemoved));
      assert(fs.existsSync(path.join(root, 'ux', created)));
      assert(!prepareExtensionPlugins(project, frameworkRoot, () => ['ux']).bundle.manualSkills.length);
      assert(fs.existsSync(path.join(root, '.manifest-upgrades/.previous-ux', removed)));
      const another = path.join(path.dirname(source), 'recovery');
      fs.cpSync(source, another, { recursive: true });
      fs.rmSync(source, { recursive: true });
      const before = captureInstall(project, root);
      const uninstall = runCli(project, 'uninstall', 'ux');
      assert.equal(uninstall.status, 1, uninstall.stderr + uninstall.stdout);
      assert.match(uninstall.stderr, /完全相同的待升级包/);
      assert.throws(() => state(project, 'install', { source: path.join(root, 'ux') }), /先卸载/);
      assert.deepEqual(captureInstall(project, root), before);

      const changed = path.join(another, created);
      write(changed, 'wrong resource');
      const mismatched = runCli(project, 'install', another, 'ux');
      assert.equal(mismatched.status, 1, mismatched.stderr + mismatched.stdout);
      assert.match(mismatched.stderr, /完全相同的待升级包/);
      assert.deepEqual(captureInstall(project, root), before);
      write(changed, 'new resource');
      const optional = path.join(another, 'knowledge/intake.md');
      const optionalBytes = fs.readFileSync(optional);
      fs.unlinkSync(optional);
      const incomplete = runCli(project, 'install', another, 'ux');
      assert.equal(incomplete.status, 1, incomplete.stderr + incomplete.stdout);
      assert.match(incomplete.stderr, /完全相同的待升级包/);
      assert.deepEqual(captureInstall(project, root), before);
      fs.writeFileSync(optional, optionalBytes);

      const upgraded = cli(project, 'install', another, 'ux').mutation;
      assert.equal(upgraded.outcomes[0].state, 'enabled');
      assert(upgraded.filesWritten.includes(`doc/extensions/ux/${created}`));
      assert(upgraded.filesRemoved.includes(`doc/extensions/ux/${removed}`));
      assert(!fs.existsSync(installedRemoved));
      assert.equal(fs.readFileSync(path.join(root, 'ux/knowledge/guide.md'), 'utf8'), '2.0.0');
      assert.equal(YAML.parse(fs.readFileSync(path.join(root, 'manifest.yaml'), 'utf8')).plugins.ux.source, fs.realpathSync(another));
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades/ux')));
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades/.previous-ux')));
    }),
  },
  {
    name: '升级登记提交后中断时另一目录下一版一次续升且保留宿主选择',
    run: () => inProject((project, source, root) => {
      cli(project, 'install', source, 'ux');
      state(project, 'enable', { binding: 'fill', at });
      state(project, 'disable', { binding: 'read' });
      const offer = packageUpgrade(source, '1.0.1');
      interruptInstall(project, offer, committedCleanupFault(root, 'process.exit(87);'));
      assertCommittedUpgrade(root, offer);
      const prepared = cli(project, 'prepare-skill', '--plugin', 'ux', '--skill', 'ux');
      assert.equal(prepared.path, 'doc/extensions/ux/skills/ux/SKILL.md');
      const first = cli(project, 'inspect', 'ux').inspection.installations[0];
      assert.equal(first.state, 'enabled');
      assert.equal(first.pendingUpgrade, undefined);
      assertCommittedUpgrade(root, offer);

      const next = packageUpgrade(source, '1.0.2');
      const result = cli(project, 'install', next, 'ux');
      assert.equal(result.mutation.outcomes[0].state, 'enabled');
      assert.deepEqual(result.mutation.upgrade, { previousVersion: '1.0.1', previousSource: fs.realpathSync(offer),
        newVersion: '1.0.2', newSource: fs.realpathSync(next) });
      const selection = YAML.parse(fs.readFileSync(path.join(root, 'manifest.yaml'), 'utf8')).plugins.ux;
      assert.equal(selection.source, fs.realpathSync(next));
      assert.equal(selection.enabled, true);
      assert.deepEqual(selection.bindings, { read: false, fill: true });
      assert.deepEqual(selection.binding_overrides, { fill: { at } });
      assert.equal(fs.readFileSync(path.join(root, 'ux/skills/ux/reference/stable.md'), 'utf8'), '1.0.2\n');
      assertNoUpgradeResidue(root);
    }),
  },
  ...(['disable', 'uninstall'] as const).map(action => ({
    name: `升级登记提交后中断时 ${action} 清理已提交升级的残留并完成`,
    run: () => inProject((project, source, root) => {
      cli(project, 'install', source, 'ux');
      const offer = packageUpgrade(source, '1.0.1');
      interruptInstall(project, offer, committedCleanupFault(root, 'process.exit(87);'));
      assertCommittedUpgrade(root, offer);
      const result = cli(project, action, 'ux');
      assert.equal(result.mutation.outcomes[0].state, action === 'disable' ? 'disabled' : 'uninstalled');
      assert.equal(fs.existsSync(path.join(root, 'ux/manifest.yaml')), action === 'disable');
      assertNoUpgradeResidue(root);
    }),
  })),
  {
    name: '提交后清理备份遇到 EBUSY 时 Skill 仍可准备，解除后 enable 清理残留',
    run: () => inProject((project, source, root) => {
      cli(project, 'install', source, 'ux');
      const offer = packageUpgrade(source, '1.0.1');
      const newSkill = '---\nname: ux\n---\n# UX Skill 1.0.1\n';
      write(path.join(offer, 'skills/ux/SKILL.md'), newSkill);
      const fault = committedCleanupFault(root, "throw Object.assign(new Error('EBUSY: backup locked'), { code: 'EBUSY' });");
      const interrupted = extensionCliWithHook(project, ['install', offer, 'ux'], fault);
      assert.equal(interrupted.status, 1, interrupted.stderr + interrupted.stdout);
      assert.match(interrupted.stderr, /injected backup cleanup interruption/);
      assert.match(interrupted.stderr, /EBUSY: backup locked/);
      assertCommittedUpgrade(root, offer);
      const bridge = path.join(project, '.claude/commands/ux.md');
      const entry = fs.readFileSync(bridge, 'utf8');
      const link = /\[doc\/extensions\/ux\/skills\/ux\/SKILL\.md\]\(<([^>]+)>\)/.exec(entry);
      assert(link, entry);
      const target = path.resolve(path.dirname(bridge), decodeURIComponent(link[1]));
      assert.equal(fs.readFileSync(target, 'utf8'), newSkill);
      const command = /^npm --prefix "[^"]+" run extension -- (prepare-skill --plugin ux --skill ux)$/m.exec(entry);
      assert(command, entry);
      const prepared = extensionCliWithHook(project, command[1].split(' '), fault);
      assert.equal(prepared.status, 0, prepared.stderr + prepared.stdout);
      const preparedPath = JSON.parse(prepared.stdout).path;
      assert.equal(preparedPath, 'doc/extensions/ux/skills/ux/SKILL.md');
      assert.equal(path.resolve(project, preparedPath), target);
      assertCommittedUpgrade(root, offer);

      assert.equal(cli(project, 'enable', 'ux').mutation.outcomes[0].state, 'enabled');
      assertNoUpgradeResidue(root);
    }),
  },
  ...(['disable', 'uninstall'] as const).map(action => ({
    name: `暂存同一版本期间拉取升级提交后可准备 Skill 并 ${action}`,
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      dynamicSource(source, '1.0.0');
      cli(project, 'install', source, 'ux');
      const coworker = coworkerCheckout(project);
      const settle = issueInstalledDesign(project, 'same-stage-author', fs.realpathSync(source));
      const offer = packageUpgrade(source, '1.0.1');
      dynamicSource(offer, '1.0.1');
      const waiting = runCli(project, 'install', offer, 'ux');
      assert.equal(waiting.status, 1, waiting.stderr + waiting.stdout);
      assert.deepEqual(JSON.parse(waiting.stdout).mutation.requestIds, ['same-stage-author']);
      settle();
      const stage = path.join(root, '.manifest-upgrades/ux');
      assert(fs.existsSync(stage));
      assert(!fs.existsSync(path.join(root, '.manifest-upgrades/.previous-ux')));

      assert.equal(cli(coworker, 'install', offer, 'ux').mutation.outcomes[0].state, 'enabled');
      commitExtensions(coworker);
      git(project, 'pull', '--ff-only', coworker, 'HEAD');
      assertCommittedUpgrade(root, offer, false);
      assert.equal(cli(project, 'prepare-skill', '--plugin', 'ux', '--skill', 'ux').path, 'doc/extensions/ux/skills/ux/SKILL.md');
      const preparation = cli(project, 'inspect', 'ux').inspection.installations[0];
      assert.equal(preparation.pendingUpgrade, undefined);
      assert.equal(preparation.state, 'enabled');
      assert.equal(fs.readFileSync(path.join(root, 'ux/knowledge/guide.md'), 'utf8'), '1.0.1');

      const result = cli(project, action, 'ux');
      assert.equal(result.mutation.outcomes[0].state, action === 'disable' ? 'disabled' : 'uninstalled');
      assert.equal(fs.existsSync(path.join(root, 'ux/manifest.yaml')), action === 'disable');
      assertNoUpgradeResidue(root);
    }),
  })),
  {
    name: '就地插件可以修改清单后重新登记，卸载保留声明和宿主资源',
    run: () => inProject((project, source, root) => {
      cli(project, 'init');
      const installed = path.join(root, 'ux');
      fs.cpSync(source, installed, { recursive: true });
      const installedManifest = path.join(installed, 'manifest.yaml');
      assert.equal(state(project, 'install', { source: installed }).outcomes[0].state, 'enabled');
      fs.rmSync(path.join(installed, 'knowledge/intake.md'));
      const { installations, findings } = inspectInstanceExtensions(project, frameworkRoot, { ability: 'ux' });
      assert.equal(installations[0].content, 'unrecorded', '没有逐文件记录时不能报成完整');
      assert.deepEqual(findings.filter(item => /^extension_(?:file|dependency)_/.test(item.code)).map(item => [item.code, item.bindings?.map(row => row.id)]),
        [['extension_dependency_missing', ['read']]]);
      const modified = YAML.parse(fs.readFileSync(installedManifest, 'utf8'));
      modified.version = '1.0.1';
      delete modified.bindings.read;
      write(installedManifest, YAML.stringify(modified));
      const manifest = fs.readFileSync(installedManifest);
      assert.equal(cli(project, 'install', installed, 'ux').inspection.installations[0].version, '1.0.1');
      assert.deepEqual(publishedBindings(project).map(binding => binding.id), ['fill']);
      assert.equal(state(project, 'uninstall').outcomes[0].state, 'uninstalled');
      assert.deepEqual(fs.readFileSync(installedManifest), manifest);
      assert(fs.existsSync(path.join(installed, 'skills/ux/SKILL.md')));
      assert(!publishedBindings(project).length);
    }),
  },
  {
    name: 'two concurrent manual preparations generate a missing local output once',
    run: () => inProject(async (project, source, root) => {
      dynamicSource(source, '1.0.0');
      const script = path.join(source, 'scripts/make.cjs');
      fs.appendFileSync(script, "if (process.env.EXTENSION_TEST_LOG) fs.appendFileSync(process.env.EXTENSION_TEST_LOG, 'ran\\n');");
      state(project, 'install', { source });
      const guide = path.join(root, 'ux/knowledge/guide.md');
      fs.unlinkSync(guide);
      const harness = path.join(frameworkRoot, 'harness');
      const log = path.join(path.dirname(project), 'output.log');
      const invoke = () => {
        const child = spawn(process.execPath, [...testCliArgs(path.join(harness, 'scripts/extension.ts')),
          'prepare-skill', '--plugin', 'ux', '--skill', 'ux', '--project-root', project],
        { cwd: harness, env: { ...process.env, EXTENSION_TEST_LOG: log }, windowsHide: true });
        let output = '';
        child.stdout.on('data', text => { output += text; });
        child.stderr.on('data', text => { output += text; });
        return once(child, 'close').then(([status]) => assert.equal(status, 0, output));
      };
      await Promise.all([invoke(), invoke()]);
      assert.equal(fs.readFileSync(log, 'utf8'), 'ran\n');
      assert.equal(fs.readFileSync(guide, 'utf8'), '1.0.0');
    }),
  },
  {
    name: 'Git CRLF checkout supports preparation, same-version reinstall, upgrade and owned removal without masking edits',
    run: () => inProject((project, source) => {
      git(project, 'init', '-q');
      git(project, 'config', 'core.autocrlf', 'false');
      const offer = path.join(project, 'offer');
      fs.cpSync(source, offer, { recursive: true });
      dynamicSource(offer, '1.0.0');
      write(path.join(project, '.gitattributes'), '*.dat -text\n');
      write(path.join(offer, 'data.dat'), 'binary-looking-to-git?\npayload\n');
      const extension = 'doc/extensions';
      write(path.join(project, extension, '.gitignore'), '# handwritten rule before\n/host-cache/\n');
      state(project, 'install', { source: offer });
      const manifestA = path.join(project, extension, 'manifest.yaml');
      write(manifestA, fs.readFileSync(manifestA, 'utf8')
        .replace('enabled: true', 'enabled: true # team owns this switch')
        .replace('fill: true', 'fill: true # keep this choice'));
      fs.appendFileSync(path.join(project, extension, '.gitignore'), '# handwritten rule after\n/host-cache-next/\n');
      git(project, 'add', '--all');
      git(project, '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
        'commit', '-qm', 'installed with LF');

      const clone = path.join(path.dirname(project), 'crlf-host');
      git(project, 'clone', '-q', '-c', 'core.autocrlf=true', project, clone);
      const plugin = 'doc/extensions/ux';
      const scriptRel = `${plugin}/scripts/make.cjs`;
      const guide = path.join(clone, plugin, 'knowledge/guide.md');
      const script = path.join(clone, scriptRel);
      const data = path.join(clone, plugin, 'data.dat');
      assert(fs.readFileSync(script).includes(Buffer.from('\r\n')));
      assert(!fs.readFileSync(data).includes(Buffer.from('\r\n')));
      assert(!fs.existsSync(guide));
      const prepare = () => prepareExtensionPlugins(clone, frameworkRoot, () => ['ux']).bundle;
      assert.deepEqual(prepare().manualSkills.map(skill => skill.skillId), ['ux']);
      assert.equal(fs.readFileSync(guide, 'utf8'), '1.0.0');
      const teamManifest = path.join(clone, extension, 'manifest.yaml');
      const ignores = path.join(clone, extension, '.gitignore');
      const teamBefore = fs.readFileSync(teamManifest);
      const ignoresBefore = fs.readFileSync(ignores);
      const cloneOffer = path.join(clone, 'offer');
      assert(teamBefore.includes(Buffer.from('\r\n')) && ignoresBefore.includes(Buffer.from('\r\n')));
      assert.equal(git(clone, 'status', '--porcelain=v1'), '');
      const repeat = state(clone, 'install', { source: cloneOffer });
      assert.equal(repeat.changed, false);
      assert.deepEqual(repeat.filesWritten, []);
      assert.deepEqual(fs.readFileSync(teamManifest), teamBefore);
      assert.deepEqual(fs.readFileSync(ignores), ignoresBefore);
      assert.equal(git(clone, 'status', '--porcelain=v1'), '');

      const assertCrlf = (file: string): void => {
        const text = fs.readFileSync(file, 'utf8');
        assert(text.includes('\r\n') && !text.replace(/\r\n/g, '').includes('\n'), file);
      };
      const disabled = state(clone, 'disable');
      assert.equal(disabled.outcomes[0].state, 'disabled');
      assert(disabled.changed);
      assertCrlf(teamManifest);
      assert(!fs.existsSync(guide));
      assert.equal(state(clone, 'enable').outcomes[0].state, 'enabled');
      assert.deepEqual(fs.readFileSync(teamManifest), teamBefore);
      assert.equal(git(clone, 'status', '--porcelain=v1'), '');

      fs.unlinkSync(guide);
      fs.appendFileSync(script, '\r\n// host edit\r\n');
      const modified = prepare();
      assert(modified.errors.some(error => error.message.includes('已安装源文件被改写')));
      assert(!modified.manualSkills.length && !fs.existsSync(guide));
      git(clone, 'restore', '--', scriptRel);
      const bytes = fs.readFileSync(data, 'utf8').replace(/\n/g, '\r\n');
      fs.writeFileSync(data, bytes);
      assert(prepare().errors.some(error => error.message.includes('data.dat')));
      assert.equal(fs.readFileSync(data, 'utf8'), bytes);
      git(clone, 'restore', '--', `${plugin}/data.dat`);

      dynamicSource(cloneOffer, '2.0.0');
      const sourceManifest = path.join(cloneOffer, 'manifest.yaml');
      const v2 = YAML.parse(fs.readFileSync(sourceManifest, 'utf8'));
      v2.activation.steps[0].outputs.push('knowledge/extra.txt');
      write(sourceManifest, YAML.stringify(v2));
      fs.appendFileSync(path.join(cloneOffer, 'scripts/make.cjs'), "fs.writeFileSync('knowledge/extra.txt', 'extra');");
      assert.equal(state(clone, 'install', { source: cloneOffer }).outcomes[0].state, 'enabled');
      assert.equal(fs.readFileSync(guide, 'utf8'), '2.0.0');
      assertCrlf(teamManifest);
      const teamText = fs.readFileSync(teamManifest, 'utf8');
      assert(teamText.includes('enabled: true # team owns this switch'));
      assert(teamText.includes('fill: true # keep this choice'));
      assertCrlf(ignores);
      const ignoreText = fs.readFileSync(ignores, 'utf8');
      assert(ignoreText.startsWith('# handwritten rule before\r\n/host-cache/\r\n'));
      assert(ignoreText.includes('/ux/knowledge/extra.txt\r\n'));
      assert(ignoreText.endsWith('# handwritten rule after\r\n/host-cache-next/\r\n'));
      const hostEdited = path.join(clone, plugin, 'skills/ux/reference/stable.md');
      write(hostEdited, 'host text edit\r\n');
      fs.writeFileSync(data, bytes);
      const removed = state(clone, 'uninstall');
      assert(removed.filesRemoved.includes(`${plugin}/skills/ux/SKILL.md`));
      assert(removed.retained.some(item => item.path === `${plugin}/skills/ux/reference/stable.md`));
      assert(removed.retained.some(item => item.path === `${plugin}/data.dat`));
      assert.equal(fs.readFileSync(hostEdited, 'utf8'), 'host text edit\r\n');
      assert.equal(fs.readFileSync(data, 'utf8'), bytes);
    }),
  },
  {
    name: '只读检视保留已取消登记插件的本地残留并拒绝用于其他操作，普通检视仍按原规则清理',
    run: () => inProject((project, _source, root) => {
      git(project, 'init', '-q');
      write(path.join(root, 'manifest.yaml'), 'schema_version: "2.0"\nkind: host\nplugins: {}\n');
      write(path.join(root, '.gitignore'), ['# BEGIN AgentMaison extension management', '/.manifest.lock*', '/.manifest-upgrades/',
        '# plugin: retired', '/retired/cache', '# END AgentMaison extension management', ''].join('\n'));
      const residual = path.join(root, 'retired/cache/sample.txt');
      write(residual, 'local only\n');
      const { extensionRoot, manifest, installations, findings, manifestErrors } = inspectReadonly(project);
      assert.deepEqual({ extensionRoot, manifest, installations, findings, manifestErrors },
        { extensionRoot: 'doc/extensions', manifest: 'doc/extensions/manifest.yaml', installations: [], findings: [], manifestErrors: [] });
      const before = projectFiles(project);
      for (const action of ['verify', 'materialize']) {
        const refused = runCli(project, action, '--readonly');
        assert.equal(refused.status, 1, action);
        assert.match(refused.stderr, /参数与用法不匹配/);
      }
      assert.deepEqual(projectFiles(project), before);
      assert.deepEqual(cli(project, 'inspect').cleaned, [{ plugin: 'retired', path: 'doc/extensions/retired', state: 'removed' }]);
      assert(!fs.existsSync(path.join(root, 'retired')));
    }),
  },
  {
    name: '只读检视区分启用、单条停用、整包停用及桥缺失和改写，结果与普通检视逐字段相同',
    run: () => inProject((project, source) => {
      git(project, 'init', '-q');
      state(project, 'install', { source });
      const other = path.join(path.dirname(project), 'other');
      write(path.join(other, 'SKILL.md'), '---\nname: other\n---\n# Other\n');
      cli(project, 'install', other);
      cli(project, 'disable', 'ux', 'fill');
      const facts = (...words: string[]) => {
        const inspection = inspectReadonly(project, ...words);
        const plain = inspectInstanceExtensions(project, frameworkRoot, { ability: words[0] });
        assert.deepEqual(inspection, JSON.parse(JSON.stringify(plain)));
        return {
          installations: Object.fromEntries(inspection.installations.map(item => [item.ability, item.state])),
          bindings: Object.fromEntries(inspection.rows.filter(row => row.bindingId).map(row => [row.bindingId, row.state])),
          bridges: Object.fromEntries(inspection.rows.filter(row => row.type === 'bridge').map(row => [row.source, row.status])),
          findings: inspection.findings.map(item => item.code).sort(),
        };
      };
      const [skill, command] = ['.agents/skills/ux/SKILL.md', '.claude/commands/ux.md'];
      const otherBridges = { '.agents/skills/other/SKILL.md': 'present', '.claude/commands/other.md': 'present' };
      assert.deepEqual(facts(), { installations: { ux: 'enabled', other: 'enabled' }, bindings: { read: 'scheduled', fill: 'available' },
        bridges: { [skill]: 'present', [command]: 'present', ...otherBridges }, findings: [] });
      fs.unlinkSync(path.join(project, skill));
      fs.appendFileSync(path.join(project, command), 'host edit\n');
      assert.deepEqual(facts('ux'), { installations: { ux: 'enabled' }, bindings: { read: 'scheduled', fill: 'available' },
        bridges: { [skill]: 'missing', [command]: 'drifted' }, findings: ['extension_bridge_drifted', 'extension_bridge_missing'] });
      fs.unlinkSync(path.join(project, command));
      cli(project, 'disable', 'ux');
      assert.deepEqual(facts(), { installations: { ux: 'installed', other: 'enabled' }, bindings: { read: 'available', fill: 'available' },
        bridges: otherBridges, findings: [] });
    }),
  },
  {
    name: '只读检视不启动自定义就绪程序，未核实状态不报就绪、失败或已调度',
    run: () => inProject((project, source, root) => {
      git(project, 'init', '-q');
      cli(project, 'install', source);
      // A readiness program may write where no project snapshot can see it.
      const log = path.join(path.dirname(project), 'probe.log');
      const probe = path.join(path.dirname(project), 'probe');
      write(path.join(probe, 'manifest.yaml'), YAML.stringify({
        schema_version: '2.0', kind: 'plugin', name: 'probe', version: '1.0.0',
        provides: {
          mcp_actions: { fetch: { tool: 'host.fetch', required: false, produces: ['doc/fetched.json'], usage: 'fetch' } },
          capabilities: { 'coding.compile': { provider: 'provider.mjs', severity: 'MAJOR' } },
          phase_rules_overlays: { review: 'overlay.yaml' },
          skill_assets: { 'business-ut': { sample_flow_dir: 'templates' } },
        },
        bindings: {
          guide: { at, kind: 'knowledge', ref: 'guide.md', enabled_by_default: true },
          fetch: { at: 'feature.before_phase_work@1', phase: 'coding', kind: 'action', ref: 'fetch', enabled_by_default: true },
          later: { at, kind: 'knowledge', ref: 'guide.md', enabled_by_default: false },
        },
        activation: { steps: [{ id: 'make', scope: 'local', cwd: '.', run: ['node', 'make.cjs'], outputs: ['generated'], ready: { check: ['node', 'check.cjs'] } }] },
      }));
      for (const [file, text] of Object.entries({ 'guide.md': '# guide\n', 'provider.mjs': '', 'overlay.yaml': 'checks: []\n', 'templates/flow.md': 'flow\n',
        'make.cjs': "require('fs').mkdirSync('generated', { recursive: true });\n",
        'check.cjs': `require('fs').appendFileSync(${JSON.stringify(log)}, 'run\\n');\n` })) write(path.join(probe, file), text);
      assert.equal(state(project, 'install', { ability: 'probe', source: probe }).outcomes[0].state, 'enabled');
      const runs = () => fs.readFileSync(log, 'utf8').trim().split('\n').length;
      const contributions = ['capability', 'mcp_action', 'phase_rules_overlay', 'skill_asset'];
      const facts = (inspection: ExtensionInspection) => {
        const { state: installed, activation } = inspection.installations.find(item => item.ability === 'probe')!;
        return { installed, activation: activation!.status, steps: activation!.steps.map(step => step.status), failure: activation!.failure,
          bindings: Object.fromEntries(inspection.rows.filter(row => row.bindingId && row.ability === 'probe').map(row => [row.bindingId, row.state])),
          contributions: contributions.map(type => inspection.rows.find(row => row.type === type)?.state) };
      };
      const started = runs();
      const unverified = inspectReadonly(project);
      const query = readExtensionQuery(project, frameworkRoot, { kind: 'extension', plugin_id: 'probe' });
      assert.equal(query.status, 'ok');
      assert.deepEqual(facts((query as { data: ExtensionInspection }).data), facts(unverified));
      const interaction = readExtensionQuery(project, frameworkRoot, { kind: 'interaction', plugin_id: 'probe', subject_ref: 'REQ-1', basis: 'operation' });
      assert.equal(interaction.status, 'unavailable');
      assert.match((interaction as { reason: string }).reason, /就绪状态未核实/);
      assert.equal(runs(), started, 'the readiness program did not start');
      assert.deepEqual(facts(unverified), { installed: 'unverified', activation: 'unverified', steps: ['unverified'], failure: undefined,
        bindings: { guide: 'unverified', fetch: 'unverified', later: 'available' }, contributions: contributions.map(() => 'unverified') });
      assert.deepEqual(unverified.findings, []);
      assert.equal(unverified.rows.find(row => row.type === 'mcp_action')!.timing, 'phase binding 槽位');
      assert.match(unverified.rows.find(row => row.bindingId === 'guide')!.status, /^未核实：/);
      assert.match(formatExtensionInspection(unverified), /probe 1\.0\.0：已启用，就绪未核实/);
      // What can be read without running anything stays definite.
      assert.equal(unverified.installations.find(item => item.ability === 'ux')!.state, 'enabled');
      assert.deepEqual(unverified.rows.filter(row => row.bindingId && row.ability === 'ux').map(row => row.state), ['scheduled', 'scheduled']);
      const only = inspectReadonly(project, 'probe');
      assert.deepEqual(only.installations, unverified.installations.filter(item => item.ability === 'probe'));
      assert.deepEqual(only.rows, unverified.rows.filter(row => row.ability === 'probe'));

      const plain = cli(project, 'inspect').inspection;
      assert.equal(runs(), started + 1, 'ordinary inspection still runs the declared check once');
      assert.deepEqual(facts(plain), { installed: 'enabled', activation: 'enabled', steps: ['ready'], failure: undefined,
        bindings: { guide: 'scheduled', fetch: 'scheduled', later: 'available' }, contributions: contributions.map(() => 'scheduled') });
      assert(!JSON.stringify(plain).includes('unverified'));

      fs.rmdirSync(path.join(root, 'probe/generated'));
      const missing = facts(inspectReadonly(project));
      assert.equal(runs(), started + 1);
      assert.deepEqual([missing.installed, missing.activation, missing.steps], ['failed', 'failed', ['pending']]);
      assert.match(missing.failure!, /缺少有效产物/);
      assert.deepEqual(missing.bindings, { guide: 'available', fetch: 'available', later: 'available' });
      assert.deepEqual(missing.contributions, contributions.map(() => 'available'));
    }),
  },
  {
    name: '不同插件的同名动作各按自己的绑定报告，全量与指定插件检视一致',
    run: () => inProject(project => {
      git(project, 'init', '-q');
      const plugin = (name: string, activation: object) => {
        const dir = path.join(path.dirname(project), name);
        write(path.join(dir, 'manifest.yaml'), YAML.stringify({
          schema_version: '2.0', kind: 'plugin', name, version: '1.0.0',
          provides: { mcp_actions: { fetch: { tool: `${name}.fetch`, required: false, produces: [`doc/${name}.json`], usage: 'fetch' } } },
          bindings: { fetch: { at: 'feature.before_phase_work@1', phase: 'coding', kind: 'action', ref: 'fetch', enabled_by_default: true } },
          ...activation,
        }));
        write(path.join(dir, 'make.cjs'), "require('fs').mkdirSync('generated', { recursive: true });\n");
        write(path.join(dir, 'check.cjs'), '');
        assert.equal(state(project, 'install', { ability: name, source: dir }).outcomes[0].state, 'enabled');
      };
      plugin('alpha', { activation: { steps: [{ id: 'make', scope: 'local', cwd: '.', run: ['node', 'make.cjs'], outputs: ['generated'], ready: { check: ['node', 'check.cjs'] } }] } });
      plugin('beta', {});
      state(project, 'disable', { ability: 'beta', binding: 'fetch' });
      const actions = (readonly: boolean) => {
        const all = inspectInstanceExtensions(project, frameworkRoot, { readonly });
        for (const ability of ['alpha', 'beta']) {
          assert.deepEqual(inspectInstanceExtensions(project, frameworkRoot, { readonly, ability }).rows,
            all.rows.filter(row => row.ability === ability), `${ability} readonly=${readonly}`);
        }
        return Object.fromEntries(all.rows.filter(row => row.type === 'mcp_action').map(row => [row.ability, [row.state, row.timing]]));
      };
      const idle = ['available', 'extension skill 自身流程'];
      assert.deepEqual(actions(true), { alpha: ['unverified', 'phase binding 槽位'], beta: idle });
      assert.deepEqual(actions(false), { alpha: ['scheduled', 'phase binding 槽位'], beta: idle });
      fs.rmdirSync(path.join(project, 'doc/extensions/alpha/generated'));
      for (const readonly of [true, false]) assert.deepEqual(actions(readonly), { alpha: idle, beta: idle });
    }),
  },
  {
    name: '准备步骤确定失败的插件不报已调度资源，与真实阶段投递一致',
    run: () => inProject((project, _source, root) => {
      git(project, 'init', '-q');
      const pack = path.join(path.dirname(project), 'pack');
      write(path.join(pack, 'manifest.yaml'), YAML.stringify({
        schema_version: '2.0', kind: 'plugin', name: 'pack', version: '1.0.0',
        provides: {
          capabilities: { 'review.scan': { provider: 'provider.mjs', severity: 'MAJOR' } },
          phase_rules_overlays: { review: 'overlay.yaml' },
          skill_assets: { 'business-ut': { sample_flow_dir: 'templates' } },
        },
        bindings: { guide: { at, kind: 'knowledge', ref: 'guide.md', enabled_by_default: true } },
        activation: { steps: [{ id: 'share', scope: 'repo', cwd: '.', run: ['node', 'share.cjs'], undo: ['node', 'undo.cjs'],
          outputs: ['shared.json'], ready: { version_file: 'shared.json' } }] },
      }));
      for (const [file, text] of Object.entries({ 'guide.md': '# guide\n', 'provider.mjs': '', 'overlay.yaml': 'checks: []\n', 'templates/flow.md': 'flow\n',
        'share.cjs': "require('fs').writeFileSync('shared.json', JSON.stringify({ plugin_version: process.env.MAISON_EXTENSION_VERSION }));\n",
        'undo.cjs': "require('fs').rmSync('shared.json', { force: true });\n" })) write(path.join(pack, file), text);
      assert.equal(state(project, 'install', { ability: 'pack', source: pack }).outcomes[0].state, 'enabled');
      const delivered = () => {
        const bundle = preparePhaseExtensionInputs(project, frameworkRoot, ['review', 'ut'], 'check');
        return { capability: Object.keys(bundle.extensionCapabilities), phase_rules_overlay: Object.keys(bundle.phaseRuleOverlayPaths),
          skill_asset: Object.keys(bundle.skillAssetAbsPaths), unavailable: bundle.errors.filter(error => error.code === 'plugin_unavailable').length };
      };
      const reported = (inspection: ExtensionInspection) => ({ installed: inspection.installations[0].state,
        rows: Object.fromEntries(inspection.rows.map(row => [row.type, row.state])) });
      const every = (value: string) => ({ knowledge: value, capability: value, phase_rules_overlay: value, skill_asset: value });
      assert.deepEqual(reported(inspectReadonly(project)), { installed: 'enabled', rows: every('scheduled') });
      assert.deepEqual(delivered(), { capability: ['review.scan'], phase_rules_overlay: ['review'], skill_asset: ['business-ut'], unavailable: 0 });

      write(path.join(root, 'pack/shared.json'), '{"plugin_version":"0.9.0"}');
      const failed = inspectReadonly(project);
      assert.deepEqual(reported(failed), { installed: 'failed', rows: every('available') });
      assert.deepEqual(failed.findings.map(item => item.code), ['extension_activation_readiness']);
      assert.deepEqual(reported(inspectInstanceExtensions(project, frameworkRoot)), reported(failed));
      assert.deepEqual(delivered(), { capability: [], phase_rules_overlay: [], skill_asset: [], unavailable: 1 });
    }),
  },
  {
    name: '只读检视保留停用插件的失效动作锁且不误报占用，普通检视照旧删除',
    run: () => inProject((project, source, root) => {
      state(project, 'install', { source });
      state(project, 'disable');
      const lock = (pid: number, id: string) => {
        const file = path.join(root, `.manifest.lock.action.ux.fill.${id}`), now = new Date().toISOString();
        write(file, JSON.stringify({ ownerId: id, pid, hostname: os.hostname(), started_at: now, updated_at: now }));
        return file;
      };
      const ended = lock(spawnSync(process.execPath, ['-e', '']).pid, '00000000-0000-4000-8000-000000000001');
      const query = readExtensionQuery(project, frameworkRoot, { kind: 'extension', plugin_id: 'ux' });
      assert.equal(query.status, 'ok');
      assert(fs.existsSync(ended), 'the read API preserves the stale lock');
      const [idle] = inspectReadonly(project).installations;
      assert.deepEqual([idle.state, idle.pendingCleanup], ['installed', undefined]);
      const held = lock(process.pid, '00000000-0000-4000-8000-000000000002');
      const [busy] = inspectReadonly(project).installations;
      assert.deepEqual([busy.state, busy.pendingCleanup?.requestIds],
        ['pending_cleanup', ['action:ux.fill.00000000-0000-4000-8000-000000000002']]);
      assert.equal(inspectInstanceExtensions(project, frameworkRoot).installations[0].state, 'pending_cleanup');
      assert.deepEqual([fs.existsSync(ended), fs.existsSync(held)], [false, true]);
    }),
  },
];

export async function runAll() {
  return runUnitCasesAsync(cases);
}
