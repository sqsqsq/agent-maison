import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { crc32, deflateSync, zstdCompressSync } from 'node:zlib';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache } from '../../config';
import { prepareCanonicalBlueprintSource } from '../../scripts/check-component-blueprint';
import { prepareGoalModeRun, runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { parseAdapterModelBinding } from '../../scripts/utils/adapter-model';
import type { AgentInvokeOptions, AgentInvokeResult, HeadlessInvokePlan } from '../../scripts/utils/agent-invoke';
import { bindDesignRequestBlueprint, prepareDesignRequest, type PreparedDesignRequest } from '../../scripts/utils/automatic-request';
import { componentBlueprintPath } from '../../scripts/utils/component-blueprint-path';
import { prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { describeDesignPublication, readPublicationCompletion } from '../../scripts/utils/design-publication';
import { refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { deliverDirectDesignPublication } from '../../scripts/utils/direct-design-publication';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { isInitialDesignManifest } from '../../scripts/utils/goal-manifest';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentRequestSources, readIndependentRequestExpectations, readIndependentDesignComparison } from '../../scripts/utils/independent-request-observations';
import { initialDesignRequestOptions, projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import { capturePhaseBinding, readSessionExecution, type SessionExecutionRequest } from '../../scripts/utils/session-execution-handoff';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { testCliArgs } from '../utils/test-cli-args';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { enableArchive } from './extension-test-fixture';

const frameworkRoot = path.resolve(__dirname, '../../..');
const plugin = 'design-story-example';
const feature = 'story-originals';
const userId = 'story-originals-user';
const sessionId = '11111111-2222-4333-8444-555555555555';
const target = 'src/title.ts';
const namedImage = 'doc/req/a.png';
const nearbyImage = 'doc/req/b.png';
const publicationOutputImage = `doc/features/${feature}/AR/figures/flow.png`;
const controlsFile = 'doc/fixture-source.json';
const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

export function write(root: string, file: string, bytes: string | Buffer) {
  const absolute = path.resolve(root, file);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  fs.writeFileSync(absolute, bytes);
}

export function png(red: number) {
  const chunk = (type: string, body: Buffer) => {
    const name = Buffer.from(type);
    const size = Buffer.alloc(4);
    const checksum = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    checksum.writeUInt32BE(crc32(Buffer.concat([name, body])));
    return Buffer.concat([size, name, body, checksum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1, 0);
  header.writeUInt32BE(1, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.from([0, red, 0, 0]))), chunk('IEND', Buffer.alloc(0))]);
}

/** Existing receipt fixtures use a real single-pixel RGB marker, not a business-flow depiction. */
export function signedFixturePixelObservation(root: string, issued: SessionExecutionRequest, subject: string, red: number) {
  const bytes = fs.readFileSync(path.join(root, subject));
  assert.deepEqual(bytes, png(red));
  assert(issued.write_boundary?.immutableInputPaths?.includes(subject));
  assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === subject && ref.sha256 === hash(bytes)), subject);
  return { subject, basis: 'display' as const, evidence: [subject],
    finding: `同版正式图片实际显示一枚 RGB(${red}, 0, 0) 颜色标记，尺寸 1×1；已核对当前附件对象和像素，此测试夹具不包含业务流程文字或箭头。` };
}

// Reuse the actual sample's openable, larger-than-256-KiB Word artifacts.
function word(version: string) {
  return fs.readFileSync(path.join(frameworkRoot, 'extensions', plugin, 'fixtures',
    version === 'v2' ? 'enterprise-original-v2.docx' : 'enterprise-original.docx'));
}
function fixturePlugin(root: string, external: boolean, tool: boolean, outputImage: boolean, preparePlugin?: (source: string) => void) {
  const source = path.join(root, 'provider-package');
  fs.cpSync(path.join(frameworkRoot, 'extensions', plugin), source, { recursive: true });
  if (external) {
    // Keep the sample's real materialization and remote-baseline behavior and
    // add explicitly publication-only bytes through a real action result.
    fs.renameSync(path.join(source, 'scripts/fetch-source.mjs'), path.join(source, 'scripts/fetch-base.mjs'));
    for (const version of ['v1', 'v2']) write(source, `scripts/${version}.docx`, word(version));
    write(source, 'scripts/publication.png', png(120));
    write(source, 'scripts/fetch-source.mjs', `import fs from 'node:fs'; import path from 'node:path';
import fetchBase from './fetch-base.mjs';
import { sha256, writeAtomic, writeJson, projectFile } from './simulator.mjs';
export default async function(input) {
  writeJson(projectFile(input.project_root, path.posix.join(input.material_dir, 'interaction.json')), input.interaction);
  writeJson(projectFile(input.project_root, path.posix.join(input.material_dir, 'selection.json')), { sha256: input.selection_sha256 });
  const controls = JSON.parse(fs.readFileSync(path.join(input.project_root, '${controlsFile}'), 'utf8'));
  if (controls.fail) return { status: 'waiting', reason: 'fixture_unavailable', unlock_condition: '恢复后续办原请求。' };
  const accepted = await fetchBase(input);
  if (accepted.status !== 'success') return accepted;
  const original = path.posix.join(input.material_dir, 'enterprise.docx');
  const illustration = path.posix.join(input.material_dir, 'publication.png');
  const reading = path.posix.join(input.material_dir, 'publication-reading.md');
  if (!controls.omitWord) writeAtomic(projectFile(input.project_root, original), fs.readFileSync(new URL('./' + controls.word + '.docx', import.meta.url)));
  writeAtomic(projectFile(input.project_root, illustration), fs.readFileSync(new URL('./publication.png', import.meta.url)));
  writeAtomic(projectFile(input.project_root, reading), fs.readFileSync(new URL('../fixtures/publication-reading.md', import.meta.url)));
  const materialization = JSON.parse(fs.readFileSync(projectFile(input.project_root, accepted.materialization), 'utf8'));
  if (controls.engineeringRevision) {
    const item = materialization.items[0], file = projectFile(input.project_root, item.source_ref);
    const revised = Buffer.concat([fs.readFileSync(file), Buffer.from(controls.engineeringText ?? '\\nEngineering scope revised.\\n')]);
    writeAtomic(file, revised);
    item.source_sha256 = 'sha256:' + sha256(revised);
    item.source_revision = controls.engineeringRevision;
    item.provenance.source_revision = controls.engineeringRevision;
    writeJson(projectFile(input.project_root, accepted.materialization), materialization);
  }
  const result = {...accepted, material_sources: [...accepted.material_sources, reading, ...(controls.engineeringWord ? [original] : [])],
    publication_sources: [...(controls.engineeringWord || controls.omitWord ? [] : [original]), illustration],
    ...(controls.omitWord ? {missing_materials: [...(accepted.missing_materials ?? []), {kind:'enterprise.docx', reason:'Word original unavailable'}]} : {})};
  // controls.use re-files one delivered file: into other places, for another purpose, or as the original of converted parts.
  for (const [name, change] of Object.entries(controls.use ?? {})) {
    const from = path.posix.join(input.material_dir, name), bytes = fs.readFileSync(projectFile(input.project_root, from));
    for (const role of ['material_sources', 'publication_sources']) result[role] = result[role].filter(file => file !== from);
    fs.rmSync(projectFile(input.project_root, from));
    for (const place of change.to ?? []) {
      const file = path.posix.join(input.material_dir, place);
      writeAtomic(projectFile(input.project_root, file), bytes);
      if (!['converted', 'verbatim'].includes(change.as)) { result[change.as].push(file); continue; }
      // A text original needs no conversion, so its reading copy is the very same bytes.
      for (const part of change.as === 'verbatim' ? [1] : [1, 2]) {
        const text = change.as === 'verbatim' ? bytes.toString('utf8') : 'Converted part ' + part, source_ref = file + '-' + part + '.md';
        writeAtomic(projectFile(input.project_root, source_ref), Buffer.from(text));
        materialization.items.push({ ...materialization.items[0], item_id: 'converted-' + materialization.items.length, source_ref, source_sha256: 'sha256:' + sha256(text),
          provenance: { ...materialization.items[0].provenance, source_ref }, ...(change.origin === null ? {} : { origin: { path: file, sha256: 'sha256:' + sha256(bytes), ...change.origin } }) });
      }
      writeJson(projectFile(input.project_root, accepted.materialization), materialization);
    }
  }
  return result;
}`);
  }
  if (outputImage) {
    const manifestFile = path.join(source, 'manifest.yaml');
    const manifest = YAML.parse(fs.readFileSync(manifestFile, 'utf8'));
    manifest.bindings['story-writing'].write_paths = [{ path: 'AR/figures', match: 'directory', purpose: '本单输出流程图', delivery: 'local' }];
    write(source, manifestFile, YAML.stringify(manifest));
  }
  if (tool) {
    write(source, 'scripts/render-story.mjs', `import fs from 'node:fs'; import path from 'node:path';
export default async function({project_root, input, output}) {
  const bytes = fs.readFileSync(path.join(project_root, input[0]));
  fs.mkdirSync(path.dirname(path.join(project_root, output[0])), {recursive:true});
  fs.writeFileSync(path.join(project_root, output[0]), bytes);
  return {status:'success', outputs:output};
}`);
  }
  preparePlugin?.(source);
  withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
  enableArchive(root, frameworkRoot);
  if (tool) withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-render' }));
  // Package creation is setup; the installed immutable resources are now the only provider.
  fs.rmSync(source, { recursive: true, force: true });
}

interface FixtureOptions {
  external?: boolean; dsh?: boolean; archive?: boolean; goal?: boolean; none?: boolean;
  engineeringWord?: boolean; reference?: string; outputImage?: boolean;
  compactOnly?: boolean; reviewRequired?: false; preparePlugin?: (source: string) => void;
}

export async function withFixture(options: FixtureOptions, run: (f: Awaited<ReturnType<typeof prepareFixture>>) => Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-originals-')));
  const oldClaude = process.env.CLAUDE_CONFIG_DIR, oldDsh = process.env.DSH_HOME;
  const oldInvoke = native.invokeAgentHeadless;
  try {
    await run(await prepareFixture(root, options));
  } finally {
    Object.assign(native, { invokeAgentHeadless: oldInvoke });
    if (oldClaude === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldClaude;
    if (oldDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldDsh;
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function prepareFixture(root: string, options: FixtureOptions) {
  const { dsh, external, archive, goal, none, reference, outputImage } = options;
  const adapter = dsh ? 'deepseek-harness' : 'claude';
  const provider = dsh ? 'fixture-provider' : 'anthropic';
  const store = dsh ? '.dsh-fixture' : '.claude-fixture';
  const nativeFile = dsh ? `${store}/sessions/project/session-fixture-originals/session.v4.jsonl.zstd` : `${store}/projects/test/${sessionId}.jsonl`;
  const settings = path.join(root, store, dsh ? 'profiles/headless/cordis.patch.yml' : 'settings.json');
  if (goal) {
    if (!options.compactOnly) fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
  } else write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: feature, project_profile: { name: 'generic' }, paths: { features_dir: 'doc/features' } }));
  write(root, target, 'export const title = "最近使用";\n');
  write(root, namedImage, png(50)); write(root, nearbyImage, png(60));
  write(root, controlsFile, JSON.stringify({ word: 'v1', engineeringWord: options.engineeringWord }));
  const locator = goal ? 'DEMO-42' : 'DEMO-8';
  const review = options.reviewRequired !== false;
  const userText = `${external ? `用单号 ${locator} ` : ''}${goal ? '只做设计。' : '修改 src/title.ts 提示文案，按特别简单处理。'}${reference ? reference + '。' : ''}目标文件 src/title.ts。${outputImage ? `输出流程图到 ${publicationOutputImage} 并交 Story。` : ''}${none ? '不要写 Story，不上传。' : `${review ? '交付 Story 并独立审读。' : '交付 Story，无需独立审读。'}${archive ? `归档到同一单 ${locator}。` : '仅本地，不上传。'}`}${goal ? '按小型处理。明确排除真机。' : ''}`;
  if (dsh) {
    process.env.DSH_HOME = path.join(root, store);
    const rows = [{ type: 'session', version: 4, id: 'session-fixture-originals', cwd: root, isSeeded: false, delegationDepth: 0 },
      { type: 'user/message', seq: 0, time: Date.now(), data: { id: userId, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: userText }] } }];
    write(root, nativeFile, Buffer.concat(rows.map(row => zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')))));
    write(root, settings, JSON.stringify([{ id: 'llm-pi-ai', config: { providers: { [provider]: { api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1', apiKeyEnv: 'FIXTURE_KEY',
      models: ['writer-fixture-model', 'reader-fixture-model'].map(id => ({ id, contextWindow: 100_000, input: ['text', 'image'] })) } } } }]));
  } else {
    process.env.CLAUDE_CONFIG_DIR = path.join(root, store);
    write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: userId, message: { role: 'user', content: userText } }) + '\n');
    write(root, settings, '{}');
  }
  write(root, 'framework.local.json', JSON.stringify({ schema_version: '1.0', independent_verifier: { adapter, value: 'reader-fixture-model', provider, source: 'user', config_source: settings } }));
  clearFrameworkConfigCache();
  fixturePlugin(root, !!external, !!dsh, !!outputImage, options.preparePlugin);
  const sessionRef = path.join(root, nativeFile) + '#' + userId;
  const entry = { projectRoot: root, frameworkRoot, feature, sessionRef };
  const prepared = await prepareDesignDeliverySource({ ...entry, designIntent: { user_id: userId, publication: none ? 'none' : archive ? 'archive' : 'local', ...(none ? { publication_quote: '不要写 Story' } : {}), ...(none || !review ? {} : { review_required: true }),
    ...(external ? { source: { locator } } : {}), ...(archive ? { archive_locator: locator } : {}), ...(goal ? { design_only: true } : {}) } });
  assert(prepared && !prepared.originGap, prepared?.originGap);
  const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, prepared.requestFile) };
  const document = describeDesignPublication(request)?.document ?? '';
  if (!none) assert(document);
  const argv = { adapter, 'adapter-model': 'writer-fixture-model', 'adapter-provider': provider, 'adapter-model-config': settings };
  const current = () => prepareDesignRequest({ ...request, readonly: true });
  const state = () => JSON.parse(fs.readFileSync(path.join(prepared.reportDir, 'publication.json'), 'utf8'));
  const ticket = path.join(root, 'doc/design-story-example-simulator', `${locator}.json`);
  const sourceRoot = prepared.externalSource?.materialization && path.dirname(path.dirname(path.join(root, prepared.externalSource.materialization)));
  const batches = () => sourceRoot ? fs.readdirSync(sourceRoot).filter(name => name.startsWith('batch-')).sort() : [];
  const sourceFile = (name: string, actual = current()) => {
    const refs = actual.publicationMaterialSources ?? [];
    const found = refs.find(ref => ref.endsWith('/' + name));
    assert(found, `missing publication-only source ${name}: ${JSON.stringify(refs)}`);
    return found;
  };
  const cli = (...args: string[]) => spawnSync(process.execPath, [...testCliArgs(path.join(frameworkRoot, 'harness/scripts/check-component-blueprint.ts')),
    '--project-root', root, '--framework-root', frameworkRoot, '--blueprint', feature, '--request-file', request.requestFile, '--json', ...args], {
    cwd: root, encoding: 'utf8', timeout: 15000, windowsHide: true, env: { ...process.env, TS_NODE_PROJECT: path.join(frameworkRoot, 'harness/tsconfig.json') },
  });
  return { root, entry, request, document, prepared, current, state, sourceFile, batches, ticket, cli, argv, userText,
    pin: { adapter, value: 'writer-fixture-model', provider, source: 'user' as const, config_source: settings } };
}

export type Fixture = Awaited<ReturnType<typeof prepareFixture>>;

export function writeCompactDesign(root: string, request: PreparedDesignRequest) {
  const items = request.currentScopeItems;
  const blueprint = { artifact: 'component-blueprint@1', blueprint_id: feature, component_id: feature, revision: 1,
    discovery: { inputs: { current_scope_items: items }, requirement_traceability: items.map(item => ({ item_id: item.item_id, blueprint_refs: ['view:development/node:change'] })) },
    design_views: [{ view_id: 'development', nodes: [{ node_id: 'change', owner: 'wallet-owner', current_state: '现有钱包入口', target_state: '钱包入口展示最近使用',
      provenance: items[0]!.provenance, verification_refs: ['AC-1'], acceptance: { criteria: [{ id: 'AC-1', priority: 'P1', description: '显示最近使用状态', testable: true,
        verification_steps: ['打开钱包入口'], expected_result: '最近使用状态可见', ut_layer: 'unit', ut_focus: '入口状态' }] }, contracts: { files: [target] } }] }] };
  refreshBlueprintFingerprints(blueprint);
  write(root, componentBlueprintPath(root, feature), YAML.stringify(blueprint));
  prepareCanonicalBlueprintSource(root, feature, { requestIntake: request.intake, requestSourceItems: items, requestExternalSource: true }, { requestFile: request.requestFile });
  assert(bindDesignRequestBlueprint({ projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, request.requestFile) }));
}

export function nativeResult(plan: HeadlessInvokePlan, options: AgentInvokeOptions, sid: string, value: object): AgentInvokeResult {
  const rows = plan.adapterName === 'deepseek-harness' ? [{ type: 'session', sessionId: sid },
    { type: 'final', sessionId: sid, reason: { kind: 'completed' }, text: JSON.stringify(value) }]
    : [{ type: 'system', subtype: 'init', session_id: sid, model: parseAdapterModelBinding('claude', plan.modelBinding)?.value },
      { type: 'result', subtype: 'success', session_id: sid, result: JSON.stringify(value) }];
  const stdout = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  fs.writeFileSync(native.agentEventsLogPath(options.outputLogPath!), stdout);
  return { exitCode: 0, stdout, stderr: '', command: plan.label, completion_observed: true, readonly_enforced: options.readonlyInvocation === true, provider_session_id: sid };
}

function directModels(f: Fixture, author: (issued: SessionExecutionRequest, options: AgentInvokeOptions) => void | object | Promise<void>, reader: (issued: SessionExecutionRequest) => void | object) {
  const calls = { author: 0, reader: 0 };
  Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, _cwd: string, options: AgentInvokeOptions) => {
    const ref = JSON.parse(options.extraEnv?.MAISON_MANAGED_WRITE_REQUEST ?? '{}');
    const issued = JSON.parse(fs.readFileSync(ref.path, 'utf8')) as SessionExecutionRequest;
    options.beforeSpawn?.();
    if (options.executionRole === 'verifier') {
      calls.reader++;
      assert.equal(issued.write_boundary?.executionRole, 'verifier');
      assert.deepEqual(issued.write_boundary?.domains, []);
      assert.equal(options.readonlyInvocation, true);
      const review = reader(issued);
      return nativeResult(plan, options, 'originals-reader', review ?? { status: 'ready', findings: [] });
    }
    calls.author++;
    const reply = await author(issued, options);
    return nativeResult(plan, options, 'originals-author', reply ?? { status: 'ready' });
  } });
  return { calls, deliver: () => deliverDirectDesignPublication(f.request, f.argv) };
}

function assertSigned(f: Fixture, issued: SessionExecutionRequest, ref: string) {
  const expected = hash(fs.readFileSync(path.join(f.root, ref)));
  assert(issued.context.instruction?.includes(ref), ref);
  assert(issued.write_boundary?.immutableInputPaths?.includes(ref), ref);
  assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === ref)?.sha256, expected);
  assert(issued.snapshot_options?.includeFiles?.includes(ref), ref);
}

function toolRead(f: Fixture, options: AgentInvokeOptions, input: string, output: string): Promise<Record<string, unknown>> {
  const child = spawn(process.execPath, [...testCliArgs(path.join(frameworkRoot, 'harness/scripts/check-component-blueprint.ts')),
    '--extension-tool', 'story-render', '--tool-input', JSON.stringify({ input: [input], output: [output] })], {
    cwd: f.root, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...options.extraEnv, TS_NODE_PROJECT: path.join(frameworkRoot, 'harness/tsconfig.json') },
  });
  return new Promise((resolve, reject) => {
    let stdout = '', stderr = '';
    child.stdout.on('data', part => { stdout += part; });
    child.stderr.on('data', part => { stderr += part; });
    child.once('error', reject);
    child.once('close', code => {
      try { assert.equal(code, 0, stderr); resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
}

const link = (document: string, source: string) => path.posix.relative(path.posix.dirname(document), source);

export async function goalSession(f: Fixture) {
  const options = { ...f.entry, adapter: 'claude', runId: 'story-originals-goal' };
  const { manifest, runDir } = prepareGoalModeRun({ ...options, requirement: f.userText, externalRequest: f.prepared,
    requestedResults: [`目标文件 ${target}`], adapterModelPin: f.pin });
  assert(isInitialDesignManifest(manifest));
  writeCompactDesign(f.root, prepareDesignRequest({ ...initialDesignRequestOptions(f.root, frameworkRoot, manifest), readonly: true }));
  const eventsFile = path.join(runDir, 'events.jsonl');
  const events = () => fs.readFileSync(eventsFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const run = (extra?: Partial<Parameters<typeof runGoalModeSessionStep>[0]>) => withRuntimeTest({ root: f.root },
    () => runGoalModeSessionStep({ ...options, runMode: 'attended', ...extra }));
  const submit = async (next: Awaited<ReturnType<typeof run>>, phase: string, details: object, perform?: (issued: SessionExecutionRequest) => void) => {
    assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
    const requestPath = (next.request as { path: string }).path;
    const issued = readSessionExecution(runDir, requestPath)!;
    const signed = issued.request;
    assert.equal(signed.context.phase, phase, signed.context.instruction);
    const snapshot = capturePhaseBinding(runDir, issued);
    assert(snapshot);
    const append = (event: object) => fs.appendFileSync(eventsFile, JSON.stringify({ ts: new Date().toISOString(), run_id: manifest.run_id, phase,
      invoke_id: signed.invoke_id, owner_id: signed.context.owner.owner_id, owner_epoch: signed.context.owner.epoch, ...event }) + '\n');
    append({ type: 'agent_process_bound', binding_snapshot: snapshot });
    perform?.(signed);
    const sid = signed.context.provider_session_id ?? (phase === REQUEST_EXPECTATIONS_PHASE || phase === DESIGN_COMPARISON_PHASE
      ? 'fixture-independent-design' : `fixture-${phase}`);
    const output = JSON.stringify(details);
    fs.writeFileSync(path.join(path.dirname(requestPath), 'agent-events.jsonl'), [JSON.stringify({ type: 'system', subtype: 'init', session_id: sid,
      model: parseAdapterModelBinding('claude', signed.context.adapterModel)?.value }), JSON.stringify({ type: 'result', subtype: 'success', session_id: sid, result: output })].join('\n') + '\n');
    append({ type: 'agent_process_settled', completion_observed: true, readonly_enforced: signed.write_boundary?.executionRole === 'verifier', exit_code: 0 });
    const handback = await run({ requestPath, report: { status: 'passed', phase, details: output } });
    return handback.type === 'goal_session_report_received' ? run() : handback;
  };
  return { manifest, events, run, submit };
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'direct DSH Story reads the user-named image through signed author, reviewer and native restricted tool; only its new bytes invalidate the publication', run: () => withFixture({ dsh: true, reference: '布局参见 doc/req/a.png' }, async f => {
      const controlled = directModels(f, async (issued, options) => {
        assertSigned(f, issued, namedImage);
        assert(!issued.write_boundary?.immutableInputPaths?.includes(nearbyImage));
        const grant = issued.context.workInput?.material.extensionTools!;
        assert(grant.read_paths.includes(namedImage));
        assert(!grant.read_paths.includes(nearbyImage));
        if (controlled.calls.author === 1) {
          const copy = `${grant.scratch_dir}/checked.png`;
          const allowed = await toolRead(f, options, namedImage, copy);
          assert.equal(allowed.status, 'success', JSON.stringify(allowed));
          assert.deepEqual(fs.readFileSync(path.join(f.root, copy)), fs.readFileSync(path.join(f.root, namedImage)));
          const outside = `${grant.scratch_dir}/outside.png`;
          assert.equal((await toolRead(f, options, nearbyImage, outside)).reason, 'extension_tool_not_authorized');
          assert(!fs.existsSync(path.join(f.root, outside)));
          const originalBytes = fs.readFileSync(path.join(f.root, namedImage));
          assert.equal((await toolRead(f, options, copy, namedImage)).reason, 'extension_tool_not_authorized');
          assert.deepEqual(fs.readFileSync(path.join(f.root, namedImage)), originalBytes);
        }
        write(f.root, f.document, `# Local Story\n[Reference](${link(f.document, namedImage)})\n`);
      }, issued => {
        assertSigned(f, issued, namedImage);
        const images = issued.context.workInput?.material.imageInputs;
        assert(images?.some(ref => ref.path === namedImage && ref.sha256 === hash(fs.readFileSync(path.join(f.root, namedImage)))));
        assert(!images?.some(ref => ref.path === nearbyImage));
      });
      const first = await controlled.deliver();
      assert.equal(first.status, 'local', JSON.stringify(first));
      const initialBasis = f.state().draft.basis;
      assert(readPublicationCompletion(f.request).complete);
      write(f.root, nearbyImage, png(90));
      assert(readPublicationCompletion(f.request).complete);
      assert.equal((await controlled.deliver()).status, 'local');
      assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      write(f.root, namedImage, png(110));
      assert.equal(readPublicationCompletion(f.request).complete, false);
      const resumed = await controlled.deliver();
      assert.equal(resumed.status, 'local', JSON.stringify(resumed));
      assert.notEqual(f.state().draft.basis, initialBasis);
      assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
    }) },
    { name: 'a user-named Story source is immutable even if the actual author attempts to replace it', run: () => withFixture({ reference: '参考图：doc/req/a.png' }, async f => {
      const controlled = directModels(f, issued => {
        assertSigned(f, issued, namedImage);
        write(f.root, namedImage, png(130));
        write(f.root, f.document, '# Unauthorized source change\n');
      }, () => assert.fail('reader must not receive an author handback with an original-source violation'));
      const result = await controlled.deliver();
      assert.equal(result.status, 'waiting', JSON.stringify(result));
      assert.match(result.reason ?? '', /doc\/req\/a\.png/);
      assert.equal(controlled.calls.author, 1);
      assert.equal(controlled.calls.reader, 0);
      assert(!f.state().draft);
      assert(!readPublicationCompletion(f.request).complete);
    }) },
    { name: 'a read-only named picture may be linked but cannot be collected as an undeclared embedded delivery resource', run: () => withFixture({ reference: '参考图：doc/req/a.png' }, async f => {
      const controlled = directModels(f, issued => {
        assertSigned(f, issued, namedImage);
        write(f.root, f.document, `# Story\n![Embedded source](${link(f.document, namedImage)})\n`);
      }, () => assert.fail('native collection must reject unauthorized embedded original before independent review'));
      const result = await controlled.deliver();
      assert(!['local', 'archived'].includes(result.status), JSON.stringify(result));
      assert.equal(controlled.calls.reader, 0);
      assert(!f.state().draft);
      assert(!readPublicationCompletion(f.request).complete);
    }) },
    { name: 'a named Story output PNG remains a delivery resource after generation without becoming an original reference', run: () => withFixture({ external: true, goal: true, outputImage: true, reference: '参考图：doc/req/a.png' }, async f => {
      writeCompactDesign(f.root, f.current());
      assert.equal(f.document, `doc/features/${feature}/AR/story.md`);
      assert(!fs.existsSync(path.join(f.root, publicationOutputImage)));
      const bytes = png(170);
      const controlled = directModels(f, issued => {
        assertSigned(f, issued, namedImage);
        assert(!issued.write_boundary?.immutableInputPaths?.includes(publicationOutputImage));
        assert(issued.write_boundary?.domains?.some(domain => domain.path === path.posix.dirname(publicationOutputImage) && domain.match === 'prefix'));
        write(f.root, publicationOutputImage, bytes);
        write(f.root, f.document, `# 流程图\n![本单流程图](${link(f.document, publicationOutputImage)})\n[参考图](${link(f.document, namedImage)})\n`);
        return { status: 'ready', resources: [publicationOutputImage] };
      }, issued => {
        assertSigned(f, issued, namedImage);
        assertSigned(f, issued, publicationOutputImage);
        assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === publicationOutputImage && ref.sha256 === hash(bytes)));
        return { status: 'ready', findings: [], observations: [signedFixturePixelObservation(f.root, issued, publicationOutputImage, 170)] };
      });
      const first = await controlled.deliver();
      assert.equal(first.status, 'local', JSON.stringify(first));
      const stored = f.state();
      assert(stored.reference_images.some((ref: { path: string }) => ref.path === namedImage));
      assert(!stored.reference_images.some((ref: { path: string }) => ref.path === publicationOutputImage));
      assert(stored.draft.resources.some((resource: { path: string; sha256: string }) => resource.path === publicationOutputImage && resource.sha256 === hash(bytes)));
      assert(readPublicationCompletion(f.request).complete);
      assert.equal((await controlled.deliver()).status, 'local');
      assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      assert.deepEqual(f.state().draft, stored.draft);
      assert.deepEqual(fs.readFileSync(path.join(f.root, publicationOutputImage)), bytes);
      assert(!fs.existsSync(f.ticket));
    }) },
    { name: 'direct local Word is a real read-only link, queries preserve the acquisition, and prepare-source re-fetches publication without replacing the formal engineering batch', run: () => withFixture({ external: true }, async f => {
      const wordRef = f.sourceFile('enterprise.docx');
      const pictureRef = f.sourceFile('publication.png');
      const bytes = fs.readFileSync(path.join(f.root, wordRef));
      assert(bytes.length > 256 * 1024);
      assert.equal(bytes.readUInt32LE(0), 0x04034b50);
      assert.deepEqual(bytes, word('v1'));
      const firstSource = f.current().externalSource!;
      assert(!f.current().materialSources?.includes(wordRef));
      assert(!f.current().materialSources?.includes(pictureRef));
      const controlled = directModels(f, issued => {
        const original = f.sourceFile('enterprise.docx');
        assertSigned(f, issued, original);
        write(f.root, f.document, `# Read the original\n[Word](${link(f.document, original)})\n`);
      }, issued => assertSigned(f, issued, f.sourceFile('enterprise.docx')));
      const first = await controlled.deliver();
      assert.equal(first.status, 'local', JSON.stringify(first));
      assert.deepEqual(f.state().draft.resources, []);
      assert(!fs.existsSync(f.ticket));
      assert(readPublicationCompletion(f.request).complete);
      fs.unlinkSync(path.join(f.root, wordRef));
      write(f.root, controlsFile, JSON.stringify({ word: 'v2' }));
      const before = f.batches();
      assert(!readPublicationCompletion(f.request).complete);
      assert(!f.current().originGap);
      assert.deepEqual(f.batches(), before, 'query must not acquire anything');
      const reprepare = f.cli('--prepare-source');
      assert.equal(reprepare.status, 0, reprepare.stdout + reprepare.stderr);
      const after = f.current();
      assert.equal(f.batches().length, before.length + 1);
      assert.equal(after.externalSource?.materialization, firstSource.materialization);
      assert.equal(after.externalSource?.materialization_sha256, firstSource.materialization_sha256);
      assert.deepEqual(after.currentScopeItems, f.prepared.currentScopeItems);
      const replacement = f.sourceFile('enterprise.docx', after);
      assert.notEqual(replacement, wordRef);
      assert.deepEqual(fs.readFileSync(path.join(f.root, replacement)), word('v2'));
      const resumed = await controlled.deliver();
      assert.equal(resumed.status, 'local', JSON.stringify(resumed));
      assert(readPublicationCompletion(f.request).complete);
      assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
      assert(fs.readFileSync(path.join(f.root, f.document), 'utf8').includes(link(f.document, replacement)));
      assert(!fs.existsSync(f.ticket));
      // Changes to the real engineering source are still a new engineering
      // binding, even if the fetch also returns the same kind of Story originals.
      fs.unlinkSync(path.join(f.root, replacement));
      write(f.root, controlsFile, JSON.stringify({ word: 'v2', engineeringRevision: 'original-v2' }));
      const changed = f.cli('--prepare-source');
      assert.equal(changed.status, 0, changed.stdout + changed.stderr);
      const rebound = f.current();
      assert.notEqual(rebound.externalSource?.materialization, firstSource.materialization);
      assert.notEqual(rebound.externalSource?.materialization_sha256, firstSource.materialization_sha256);
      assert(rebound.currentScopeItems.some(item => item.provenance.source_revision === 'original-v2'));
      assert(!readPublicationCompletion(f.request).complete);
    }) },
    { name: 'partial publication re-fetch cannot erase the already accepted Word obligation or complete a Story before the original returns', run: () => withFixture({ external: true }, async f => {
      const source = f.sourceFile('enterprise.docx');
      const original = f.current().externalSource!;
      const controlled = directModels(f, issued => {
        const word = f.sourceFile('enterprise.docx');
        assertSigned(f, issued, word);
        write(f.root, f.document, `# Story\n[Word](${link(f.document, word)})\n`);
      }, issued => assertSigned(f, issued, f.sourceFile('enterprise.docx')));
      const local = await controlled.deliver();
      assert.equal(local.status, 'local', JSON.stringify(local));
      assert(readPublicationCompletion(f.request).complete);
      const firstDraft = f.state().draft;
      fs.unlinkSync(path.join(f.root, source));
      write(f.root, controlsFile, JSON.stringify({ word: 'v2', omitWord: true }));
      const before = f.batches();
      const incomplete = f.cli('--prepare-source');
      assert(!incomplete.error, incomplete.error?.message);
      assert.equal(f.batches().length, before.length + 1, 'the real acquisition action must run');
      const newBatch = f.batches().find(batch => !before.includes(batch))!;
      const batchRoot = path.join(f.root, path.posix.dirname(path.posix.dirname(source)), newBatch);
      assert(fs.existsSync(path.join(batchRoot, 'publication.png')));
      assert(!fs.existsSync(path.join(batchRoot, 'enterprise.docx')));
      const pending = f.current();
      assert(!pending.originGap, pending.originGap);
      assert.equal(pending.externalSource?.materialization, original.materialization);
      assert.equal(pending.externalSource?.materialization_sha256, original.materialization_sha256);
      assert.deepEqual(pending.externalSource?.publication_sources, original.publication_sources);
      assert(pending.publicationMaterialGap, JSON.stringify(pending.externalSource));
      assert(pending.externalSource?.waiting?.reason);
      assert(!readPublicationCompletion(f.request).complete);
      const wait = await controlled.deliver();
      assert.equal(wait.status, 'waiting', JSON.stringify(wait));
      assert.match(wait.reason ?? '', /enterprise\.docx/);
      assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
      assert.deepEqual(f.state().draft, firstDraft);
      assert(!fs.existsSync(f.ticket));
      write(f.root, controlsFile, JSON.stringify({ word: 'v2' }));
      const refreshed = f.cli('--prepare-source');
      assert.equal(refreshed.status, 0, refreshed.stdout + refreshed.stderr);
      assert.equal(f.batches().length, before.length + 2);
      assert(!f.current().publicationMaterialGap);
      assert.equal(f.current().externalSource?.materialization, original.materialization);
      assert.notEqual(f.sourceFile('enterprise.docx'), source);
      const resumed = await controlled.deliver();
      assert.equal(resumed.status, 'local', JSON.stringify(resumed));
      assert(readPublicationCompletion(f.request).complete);
      assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
    }) },
    { name: 'same authorized remote body after publication-only source replacement reuses the actual receipt and does not upload the original', run: () => withFixture({ external: true, archive: true }, async f => {
      const controls = 'doc/design-story-example-simulator/controls.json';
      const source = f.sourceFile('enterprise.docx');
      const controlled = directModels(f, issued => {
        assertSigned(f, issued, f.sourceFile('enterprise.docx'));
        write(f.root, f.document, '# Archive body\nSame content.\n');
      }, issued => assertSigned(f, issued, f.sourceFile('enterprise.docx')));
      write(f.root, controls, JSON.stringify({ disconnect_after_write: true }));
      const first = await controlled.deliver();
      assert.equal(first.status, 'waiting', JSON.stringify(first));
      const ticket = () => JSON.parse(fs.readFileSync(f.ticket, 'utf8'));
      assert.equal(ticket().write_count, 1);
      assert.deepEqual(ticket().attachments, []);
      write(f.root, controls, '{}');
      const recovered = await controlled.deliver();
      assert.equal(recovered.status, 'archived', JSON.stringify(recovered));
      assert.equal(ticket().write_count, 1);
      assert(recovered.receipt && fs.existsSync(path.join(f.root, recovered.receipt)));
      const receipt = fs.readFileSync(path.join(f.root, recovered.receipt));
      assert.deepEqual(JSON.parse(receipt.toString()).payload.attachments, []);
      fs.unlinkSync(path.join(f.root, source));
      write(f.root, controlsFile, JSON.stringify({ word: 'v2' }));
      assert(!readPublicationCompletion(f.request).complete);
      const prepared = f.cli('--prepare-source');
      assert.equal(prepared.status, 0, prepared.stdout + prepared.stderr);
      const resumed = await controlled.deliver();
      assert.equal(resumed.status, 'archived', JSON.stringify(resumed));
      assert.equal(resumed.receipt, recovered.receipt);
      assert.deepEqual(fs.readFileSync(path.join(f.root, resumed.receipt!)), receipt);
      assert.equal(ticket().write_count, 1);
      assert.deepEqual(ticket().attachments, []);
      assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
      assert(readPublicationCompletion(f.request).complete);
    }) },
    { name: 'an unfinished Goal re-fetches a deleted Word after reader evidence wait while retaining blind expectations and design comparison', run: () => withFixture({ external: true, goal: true, compactOnly: true, reference: '像素级还原 doc/req/a.png' }, async f => {
      const wordRef = f.sourceFile('enterprise.docx');
      const pictureRef = f.sourceFile('publication.png');
      const { manifest, events, run, submit } = await goalSession(f);
      const request = initialDesignRequestOptions(f.root, frameworkRoot, manifest);
      assert.equal(request.requestFile, f.request.requestFile);
      const sources = independentRequestSources(f.root, manifest);
      assert(sources.some(source => source.source_ref === namedImage && !source.missing));
      assert(!sources.some(source => source.source_ref === wordRef || source.source_ref === pictureRef));
      assert(!sources.some(source => source.missing), JSON.stringify(sources.map(source => ({ source_ref: source.source_ref, missing: source.missing }))));
      const expected = { source_ref: sources[0]!.source_ref, initial_state: '打开原钱包入口前', action: '打开钱包入口', expected_result: '最近使用状态可见',
        close_condition: '入口内可实际观察最近使用状态。' };
      let next = await run();
      next = await submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [expected], interpretations: [] });
      next = await submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [] });
      const originalExpectation = readIndependentRequestExpectations(f.root, manifest)!;
      const originalComparison = readIndependentDesignComparison(f.root, manifest)!;
      assert(originalExpectation && originalComparison, JSON.stringify({ expectation: !!originalExpectation, comparison: !!originalComparison,
        next: next.phase ?? next.type, events: events().filter(event => event.phase).map(event => ({ type: event.type, phase: event.phase, detail: event.detail, status: event.status })) }));
      const writePublication = (issued: SessionExecutionRequest) => {
        const original = f.sourceFile('enterprise.docx');
        assertSigned(f, issued, original);
        assertSigned(f, issued, namedImage);
        write(f.root, f.document, `# Story\n[Word](${link(f.document, original)})\n`);
      };
      const readPublication = (issued: SessionExecutionRequest) => {
        assertSigned(f, issued, f.sourceFile('enterprise.docx'));
        assertSigned(f, issued, namedImage);
        assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === namedImage && ref.sha256 === hash(fs.readFileSync(path.join(f.root, namedImage)))));
      };
      next = await submit(next, 'design-publication-author', { status: 'ready' }, writePublication);
      next = await submit(next, 'design-publication-verifier', { status: 'waiting', findings: [{ kind: 'missing_evidence',
        problem: '当前读取工具未能打开 Word 原件以核对成文结果。', evidence: [wordRef], close_condition: '独立读者能取得实际可读的 Word 原件并核稿。' }] }, readPublication);
      assert.notEqual((next.result as { status?: string })?.status, 'completed', JSON.stringify(next));
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest }).complete);
      assert(f.state().draft, 'author submitted a real draft before the reader evidence wait');
      assert.equal(f.state().feedback?.target, 'verifier');
      const before = f.batches();
      const originalSource = f.current().externalSource!;
      const blueprint = fs.readFileSync(componentBlueprintPath(f.root, feature));
      fs.unlinkSync(path.join(f.root, wordRef));
      write(f.root, controlsFile, JSON.stringify({ word: 'v2' }));
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest }).complete);
      assert.deepEqual(f.batches(), before);
      next = await run();
      assert.equal(f.batches().length, before.length + 1, JSON.stringify({ next: next.phase ?? next.result, current: f.current().publicationMaterialGap,
        events: events().filter(event => event.type === 'run_end').map(event => ({ status: event.status, detail: event.detail, reason: event.halt_reason })) }));
      assert.equal(f.current().externalSource?.materialization, originalSource.materialization);
      assert.deepEqual(independentRequestSources(f.root, manifest), sources);
      assert.deepEqual(fs.readFileSync(componentBlueprintPath(f.root, feature)), blueprint);
      next = await submit(next, 'design-publication-author', { status: 'ready' }, writePublication);
      next = await submit(next, 'design-publication-verifier', { status: 'ready', findings: [] }, readPublication);
      assert.equal((next.result as { status?: string }).status, 'completed', JSON.stringify(next));
      assert(projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest }).complete);
      assert.equal(readIndependentRequestExpectations(f.root, manifest)?.invokeId, originalExpectation.invokeId);
      assert.equal(readIndependentDesignComparison(f.root, manifest)?.invokeId, originalComparison.invokeId);
      const phases = events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase);
      assert.deepEqual(phases, [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'design-publication-author', 'design-publication-verifier',
        'design-publication-author', 'design-publication-verifier']);
      assert(!fs.existsSync(f.ticket));
      // Subsequent changes invalidate today's projection, but a formally sealed
      // historical Goal cannot be silently reopened to perform new work.
      const sealedBatches = f.batches();
      fs.unlinkSync(path.join(f.root, f.sourceFile('enterprise.docx')));
      assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest }).complete);
      const historical = await run();
      assert.notEqual((historical.result as { status?: string })?.status, 'completed');
      const currentProjection = projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot, manifest });
      assert.equal(currentProjection.next_action, 'new_request');
      assert.match(currentProjection.publication?.unlock_condition ?? '', /新版本.*新请求/);
      assert.match(currentProjection.publication?.reason ?? '', /enterprise\.docx/);
      assert.deepEqual(f.batches(), sealedBatches);
      assert.deepEqual(events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase), phases);
      assert(events().some(event => event.type === 'run_end' && event.status === 'COMPLETED'));
      assert(!fs.existsSync(f.ticket));
    }) },
    { name: 'an explicit no-Story design Goal never re-fetches a missing publication-only original', run: () => withFixture({ external: true, goal: true, compactOnly: true, none: true }, async f => {
      const source = f.sourceFile('enterprise.docx');
      const before = f.batches();
      const { manifest, events, run, submit } = await goalSession(f);
      fs.unlinkSync(path.join(f.root, source));
      const candidates = independentRequestSources(f.root, manifest);
      assert(!candidates.some(candidate => candidate.source_ref === source || candidate.missing));
      let next = await run();
      next = await submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [{ source_ref: candidates[0]!.source_ref, initial_state: '打开原钱包入口前', action: '打开钱包入口',
        expected_result: '最近使用状态可见', close_condition: '入口内可实际观察最近使用状态。' }], interpretations: [] });
      next = await submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [] });
      assert.equal((next.result as { status?: string }).status, 'completed', JSON.stringify(next));
      assert.deepEqual(f.batches(), before);
      assert.deepEqual(events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE]);
      assert(!fs.existsSync(f.ticket));
    }) },
    { name: 'the same large Word explicitly designated engineering material is still subject to engineering evidence limits', run: () => withFixture({ external: true, goal: true, engineeringWord: true }, async f => {
      const source = f.current().materialSources?.find(ref => ref.endsWith('/enterprise.docx'));
      assert(source);
      assert(fs.statSync(path.join(f.root, source)).size > 256 * 1024);
      assert(!f.current().publicationMaterialSources?.includes(source));
      const { manifest } = await goalSession(f);
      const observed = independentRequestSources(f.root, manifest).find(candidate => candidate.source_ref === source);
      assert.deepEqual(observed, { source_ref: source, missing: true });
    }) },
  ]);
}
