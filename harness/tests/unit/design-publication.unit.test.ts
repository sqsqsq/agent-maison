import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stableStringify } from '../../scripts/utils/evidence-bytes';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import * as YAML from 'yaml';
import { CompactBlueprintOwnershipConflict, prepareCanonicalBlueprintSource } from '../../scripts/check-component-blueprint';
import { bindDesignRequestBlueprint, prepareDesignRequest, prepareDesignRequestWithSource, type PreparedDesignRequest } from '../../scripts/utils/automatic-request';
import { componentBlueprintPath } from '../../scripts/utils/component-blueprint-path';
import { questioningOriginalRef } from '../../scripts/utils/blueprint-questioning';
import { blueprintReviewPath } from '../../scripts/utils/blueprint-review-materialization';
import { designRepairTarget, refreshBlueprintFingerprints, runUnattendedDesignRepair } from '../../scripts/utils/design-repair-unattended';
import { blueprintDeclaredAcceptanceIssues } from '../../scripts/utils/blueprint-skill-projection';
import { DESIGN_PUBLICATION_AUTHOR, DESIGN_PUBLICATION_VERIFIER, deliverDesignPublication, describeDesignPublication, prepareDesignPublication,
  readPublicationFeedback, readPublicationCompletion, readPublicationStatus, reusablePublicationHandback, submitPublicationResponse, type PublicationExecutor, type PublicationInvocationGuard } from '../../scripts/utils/design-publication';
import { publicationReadyReply } from '../../scripts/utils/publication-artifacts';
import { parsePublicationVerdict } from '../../scripts/utils/publication-review';
import { deliverDirectDesignPublication } from '../../scripts/utils/direct-design-publication';
import { capturePhaseInvocationSnapshot } from '../../scripts/utils/phase-write-boundary';
import { capturePhaseBinding, readExecutionRequestOriginal, readSessionExecution, sessionReportInputPath, writePhaseExecutionRequestMaterial } from '../../scripts/utils/session-execution-handoff';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { workUnitExecutionInputs } from '../../scripts/utils/goal-phase-executor';
import { workUnitMayWritePath, workUnitWriteDisposition } from '../../scripts/utils/repair-responsibility';
import { authorChanges, captureWorkUnitCandidate, readWorkUnitCompletion, type WorkUnitEvidenceResult } from '../../scripts/utils/work-unit-completion';
import { adapterModelBinding, launchModelPin } from '../../scripts/utils/adapter-model';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { initialDesignRequestOptions, prepareInitialDesignRun, projectInitialDesignDelivery, readInitialDesignDelivery, readInitialDesignSource } from '../../scripts/utils/initial-design-delivery';
import { readRequestIntake, type DesignIntentProposal } from '../../scripts/utils/request-intake';
import { isInitialDesignManifest, type InitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { designDeliveryNextStep, prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { prepareGoalModeRun, runGoalModeSessionStep } from '../../scripts/goal-mode-entry';
import { GoalPhaseRuntime, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import type { GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { ledgerQuestioningFixture } from '../utils/initial-questioning-fixture';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { enableArchive } from './extension-test-fixture';
import { testCliArgs } from '../utils/test-cli-args';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentRequestSources, readIndependentDesignComparison, readIndependentRequestExpectations } from '../../scripts/utils/independent-request-observations';

const frameworkRoot = path.resolve(__dirname, '../../..');
const blueprintId = 'publication-demo';
const pluginId = 'design-story-example';
const locator = 'DEMO-42';
const sessionId = '11111111-2222-4333-8444-555555555555';
const relative = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');
const user = (text: string) => ({ id: 'user-publication', line: 1, text });

function write(root: string, file: string, bytes: string) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

export const figureNames = ['payment', 'exception', 'state'] as const;
type FigureName = typeof figureNames[number];
export const correctSteps: Record<FigureName, string[]> = {
  payment: ['PAID', 'WAIT FOR RECOVERY', 'DONE'], exception: ['PAID', 'QUERY ORIGINAL', 'DONE'], state: ['WAITING', 'DONE'],
};

export function figurePaths(document: string, name: FigureName) {
  const ar = path.posix.dirname(document);
  return { source: `${ar}/story-src/figures/${name}.json`, resource: `${ar}/figures/${name}.svg`, view: `${ar}/story-src/views/${name}.png` };
}

function enableFigurePublication(root: string) {
  const options = { projectRoot: root, frameworkRoot, ability: pluginId };
  for (const [operation, binding] of [['disable', 'story-writing'], ['enable', 'story-writing-figures'], ['enable', 'story-render']] as const) {
    withExtensionWrite(root, frameworkRoot, () => changeExtension(operation, { ...options, binding }));
  }
}

export function renderFigure(root: string, figure: ReturnType<typeof figurePaths>, steps?: string[]) {
  if (steps) write(root, figure.source, JSON.stringify({ steps }));
  const script = path.join(root, 'doc/extensions', pluginId, 'scripts/render-story.mjs');
  const run = spawnSync(process.execPath, [script, '--input', figure.source, '--output', figure.resource, '--output', figure.view], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.outputs, [figure.resource, figure.view]);
  const svg = fs.readFileSync(path.join(root, figure.resource), 'utf8');
  const png = fs.readFileSync(path.join(root, figure.view));
  assert(png.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  return { svg, png: createHash('sha256').update(png).digest('hex') };
}

export function figureReady(document: string) {
  const figures = figureNames.map(name => figurePaths(document, name));
  return { status: 'ready', document, resources: [figures[0].resource], // The host declaration still requires and identifies all three actual resources.
    editor_sources: figures.map(({ resource, source }) => ({ resource, source })), view_paths: figures.map(figure => figure.view) };
}

/** The controlled reader uses the exact rendered sample originals, including their signed display bytes. */
export function renderedFixtureReview(root: string, document: string, imageInputs: readonly { path: string; sha256: string }[] | undefined) {
  const observations = figureNames.flatMap(name => {
    const figure = figurePaths(document, name);
    const steps = correctSteps[name];
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, figure.source), 'utf8')).steps, steps);
    const svg = fs.readFileSync(path.join(root, figure.resource), 'utf8');
    assert(svg.includes(`<title>${steps.join(' → ')}</title>`), figure.resource);
    const size = /<svg[^>]* width="(\d+)" height="(\d+)"/.exec(svg);
    assert(size);
    const [width, height] = size.slice(1).map(Number);
    const png = fs.readFileSync(path.join(root, figure.view));
    assert(imageInputs?.some(ref => ref.path === figure.view && ref.sha256 === createHash('sha256').update(png).digest('hex')), figure.view);
    assert.equal(png.readUInt32BE(16), width);
    assert.equal(png.readUInt32BE(20), height);
    assert.equal(png.toString('ascii', 37, 41), 'IDAT');
    const pixels = zlib.inflateSync(png.subarray(41, 41 + png.readUInt32BE(33)));
    const stride = 1 + width * 3;
    const actualSvgPixels = Buffer.alloc(stride * height);
    // This sample renderer emits only filled integer rectangles in its SVG and unfiltered RGB in its PNG.
    // Comparing their actual display content catches a stale preview even if its dimensions remain the same.
    const rectangles = [...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="#([a-f0-9]{6})"\/>/g)];
    assert(rectangles.length > steps.length);
    for (const [, xRaw, yRaw, wRaw, hRaw, color] of rectangles) {
      const [x, y, w, h] = [xRaw, yRaw, wRaw, hRaw].map(Number);
      const rgb = Buffer.from(color, 'hex');
      assert(x + w <= width && y + h <= height);
      for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) rgb.copy(actualSvgPixels, row * stride + 1 + column * 3);
    }
    assert(pixels.equals(actualSvgPixels), `${figure.view} must show the current formal figure`);
    return [{ subject: figure.resource, basis: 'source' as const, evidence: [figure.resource, figure.source],
      finding: `最终 SVG 步骤 ${steps.join(' → ')} 与独立 JSON 图源相符。` },
    { subject: figure.resource, basis: 'display' as const, evidence: [figure.resource, figure.source, figure.view],
      finding: `同版查看图中 ${steps.length} 个完整节点自上而下排列，向下连接的实际步骤是 ${steps.join(' → ')}；节点与白边完整。` }];
  });
  return { status: 'ready', findings: [], observations };
}

export const figureBody = '# 已扣款待恢复\n\n原交易号查询后补写订单，禁止再次付款。\n\n![付款处理](figures/payment.svg)\n\n![异常恢复](figures/exception.svg)\n\n本地另有状态图。\n';

export async function withReviewPublication(figures: boolean, archive: boolean, run: (fixture: {
  root: string; request: Parameters<typeof deliverDesignPublication>[0]; runtimeDir: string; document: string; source: string;
  state: () => any; ticket: string; finish: (author: PublicationExecutor, verifier: PublicationExecutor, response?: Parameters<typeof submitPublicationResponse>[1]) => ReturnType<typeof deliverDesignPublication>;
}) => Promise<void>, extra: { words?: string; intent?: Partial<DesignIntentProposal>; setup?: (root: string) => void } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-review-')));
  const oldHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
  try {
    fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
    const feature = figures ? 'review-figure-story' : 'review-text-story';
    const ticketLocator = figures ? 'DEMO-43' : 'DEMO-42';
    const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
    const record = { sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: user('').id,
      message: { role: 'user', content: `开发 ${ticketLocator}，交付业务 Story 并独立审读。${archive ? '本单归档。' : '只交本地，不上传。'}${extra.words ?? ''}按小型处理。` } };
    write(root, nativeFile, JSON.stringify(record) + '\n');
    write(root, 'src/title.ts', 'export const title = "当前结果";\n');
    extra.setup?.(root);
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', pluginId) }));
    if (archive) enableArchive(root, frameworkRoot);
    if (figures) enableFigurePublication(root);
    const original = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature, sessionRef: path.join(root, nativeFile) + '#' + user('').id,
      designIntent: { user_id: user('').id, publication: archive ? 'archive' : 'local', review_required: true, source: { locator: ticketLocator }, ...(archive ? { archive_locator: ticketLocator } : {}), ...extra.intent } });
    assert(original?.externalSource?.materialization && !original.originGap, original?.originGap);
    const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, original.requestFile) };
    writeCompactDesign(root, original, feature);
    prepareCanonicalBlueprintSource(root, feature, { requestIntake: original.intake, requestSourceItems: original.currentScopeItems, requestExternalSource: true }, { requestFile: original.requestFile });
    assert(bindDesignRequestBlueprint(request));
    const document = describeDesignPublication(request)!.document!;
    const runtimeDir = path.join(original.reportDir, 'publication-author');
    const state = () => JSON.parse(fs.readFileSync(path.join(original.reportDir, 'publication.json'), 'utf8'));
    const ticket = path.join(root, 'doc/design-story-example-simulator', `${ticketLocator}.json`);
    await run({ root, request, runtimeDir, document, source: original.externalSource.materialization, state, ticket,
      finish: (author, verifier, response) => deliverDesignPublication({ ...request, publicationResponse: response }, 'direct', author, runtimeDir, verifier) });
  } finally {
    if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export function reviewOutcome(root: string, runtimeDir: string, role: string, number: number, guard: PublicationInvocationGuard, reply: object | string) {
  const invokeId = `${role}-fixture-${number}`;
  const output = typeof reply === 'string' ? reply : JSON.stringify(reply);
  const reportRef = relative(root, path.join(runtimeDir, 'phases', role, invokeId, 'design-result.json'));
  const outcome = { started: true, ok: true, detail: '实际受控交回', invokeId, output, reportRef, providerSessionId: `${role}-native-${number}`,
    ...(role === DESIGN_PUBLICATION_VERIFIER && guard.imageInputs?.length
      ? { publicationReviewAccess: { capability: 'unknown' as const, signedImages: [...guard.imageInputs], images: [] } } : {}),
    preSnapshot: guard.pre, postSnapshot: capturePhaseInvocationSnapshot(guard.resolution, guard.options) };
  write(root, reportRef, JSON.stringify({ outcome }));
  return outcome;
}

function callSignedExtensionTool(root: string, reference: string, input: string[], output: string[]): Promise<Record<string, unknown>> {
  const child = spawn(process.execPath, [...testCliArgs(path.join(frameworkRoot, 'harness/scripts/check-component-blueprint.ts')),
    '--extension-tool', 'story-render', '--tool-input', JSON.stringify({ input, output })], {
    cwd: root, env: { ...process.env, MAISON_MANAGED_WRITE_REQUEST: reference, TS_NODE_PROJECT: path.join(frameworkRoot, 'harness/tsconfig.json') },
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  return new Promise((resolve, reject) => {
    let stdout = '', stderr = '';
    child.stdout.on('data', value => { stdout += value; });
    child.stderr.on('data', value => { stderr += value; });
    child.once('error', reject);
    child.once('close', code => {
      try { assert.equal(code, 0, stderr); resolve(JSON.parse(stdout)); } catch (error) { reject(error); }
    });
  });
}

function writeCompactDesign(root: string, request: PreparedDesignRequest, feature = blueprintId, targets?: string[], acceptanceLayer: 'unit' | 'device' = 'unit') {
  const items = request.currentScopeItems;
  const provenance = items[0]!.provenance;
  const expected = targets ? '各目标标题均为 OriginValue' : '最近使用状态可见';
  const blueprint = { artifact: 'component-blueprint@1', blueprint_id: feature, component_id: feature, revision: 1,
    discovery: { inputs: { current_scope_items: items }, requirement_traceability: items.map(item => ({ item_id: item.item_id, blueprint_refs: ['view:development/node:change'] })) },
    design_views: [{ view_id: 'development', nodes: [{ node_id: 'change', owner: 'wallet-owner',
      current_state: targets ? '现有或待建指定文件' : '现有钱包入口',
      target_state: targets ? expected : '钱包入口展示最近使用', provenance, verification_refs: ['AC-1'],
      acceptance: { criteria: [{ id: 'AC-1', priority: 'P1', description: targets ? expected : '显示最近使用状态', testable: true,
        verification_steps: [targets ? '读取指定文件' : '打开钱包入口'], expected_result: expected,
        ut_layer: acceptanceLayer, ...(acceptanceLayer === 'unit' ? { ut_focus: targets ? '文件标题' : '入口状态' } : { device_focus: '入口状态实际可见' }) }] },
      contracts: { files: targets ?? ['src/title.ts'] } }] }] };
  const canonical = relative(root, componentBlueprintPath(root, feature));
  const update = () => { refreshBlueprintFingerprints(blueprint); write(root, canonical, YAML.stringify(blueprint)); };
  update();
  return { blueprint, canonical, update };
}

export type SessionStep = (extra?: Partial<Parameters<typeof runGoalModeSessionStep>[0]>) => ReturnType<typeof runGoalModeSessionStep>;
async function observeDesign(root: string, manifest: InitialDesignGoalManifest, run: SessionStep, withFinding?: true) {
  let next = await run();
  while (next.type === 'phase_execute_request') {
    const requestPath = (next.request as { path: string }).path;
    const runDir = path.resolve(root, manifest.report_dir);
    const issued = readSessionExecution(runDir, requestPath)!;
    const { phase } = issued.request.context;
    if (phase !== REQUEST_EXPECTATIONS_PHASE && phase !== DESIGN_COMPARISON_PHASE) return next;
    assert.equal(issued.request.write_boundary?.executionRole, 'verifier');
    const details = phase === REQUEST_EXPECTATIONS_PHASE ? JSON.stringify({
      items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref, initial_state: '打开原钱包入口前',
        action: '打开钱包入口', expected_result: '最近使用状态可见', close_condition: '入口内可实际观察最近使用状态。' }],
      interpretations: [],
    }) : JSON.stringify({ ownership: [], findings: withFinding ? [{ expectation: 0, design_ref: 'view:development/node:change',
      difference: '展示入口未写出最近使用的初态。', close_condition: '重新打开入口可看见已保存的最近使用状态。' }] : [] });
    const audit = path.join(path.dirname(requestPath), 'agent-events.jsonl');
    fs.writeFileSync(audit, [JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fixture-independent-claude' }),
      JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture-independent-claude', result: details })].join('\n') + '\n');
    fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_settled', phase,
      invoke_id: issued.request.invoke_id, completion_observed: true, readonly_enforced: true, exit_code: 0 }) + '\n');
    await run({ requestPath, report: { status: 'passed', phase, details } });
    next = await run();
  }
  return next;
}

const developmentRequests = [
  '帮我做设计和开发', '做设计，然后把代码写完', '完成设计，随后开发并测试', '给卡包页加空态，做设计和开发',
  '用单号 DEMO-42 做设计，然后写代码', '用单号 DEMO-42 做设计和开发',
];

export async function withManagedCompact(requirement: string, behavior: (fixture: {
  root: string; manifest: InitialDesignGoalManifest; ticket: string; events: () => Array<Record<string, any>>;
  run: (extra?: Partial<Parameters<typeof runGoalModeSessionStep>[0]>) => ReturnType<typeof runGoalModeSessionStep>;
}) => Promise<void>, delivery: { archive?: true; designOnly?: true; withoutIntent?: true; withFinding?: true; execute?: true; scopedSource?: true | ((root: string) => void);
  candidateTargets?: string[]; setupCandidate?: (root: string) => void; ordinary?: true; trivial?: true; figures?: true; reviewRequired?: true; explicitLocal?: true; dsh?: true; claude?: true; compactAcceptanceLayer?: 'device'; compactOnly?: true;
  intent?: Partial<DesignIntentProposal>; sourceLocator?: string } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-publication-endpoint-')));
  const adapter = delivery.dsh ? 'deepseek-harness' : delivery.execute && !delivery.claude ? 'codeagent' : 'claude';
  const configEnv = delivery.dsh ? 'DSH_HOME' : adapter === 'codeagent' ? 'CODEAGENT3_CONFIG_DIR' : 'CLAUDE_CONFIG_DIR';
  const oldHome = process.env[configEnv];
  // As on a real machine, the DSH home is outside the project: its growing session is not a project file.
  const store = delivery.dsh ? `../${path.basename(root)}-dsh` : `.${adapter}-fixture`;
  process.env[configEnv] = path.join(root, store);
  try {
    if (!delivery.trivial && !delivery.compactOnly) fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
    write(root, 'src/title.ts', 'export const title = "";\n');
    delivery.setupCandidate?.(root);
    if (delivery.trivial) {
      const ide = path.join(root, 'ide');
      const node = path.join(ide, 'tools/node', path.basename(process.execPath));
      fs.mkdirSync(path.dirname(node), { recursive: true });
      fs.mkdirSync(path.join(ide, 'sdk'), { recursive: true });
      try { fs.linkSync(process.execPath, node); } catch { fs.copyFileSync(process.execPath, node); }
      const driver = 'ide/tools/hvigor/bin/hvigorw.js';
      write(root, driver, 'console.log("BUILD SUCCESSFUL in 1 s");\n');
      write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'micro-publication', project_profile: { name: 'hmos-app' },
        toolchain: { preferredProduct: 'default' }, paths: { features_dir: 'doc/features' }, architecture: {
          outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'forbid' }], module_inner_layers: ['shared'],
          inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' } }));
      write(root, 'framework.local.json', JSON.stringify({ schema_version: '1.0', toolchain: { devEcoStudio: { installPath: ide, hvigorBin: path.join(root, driver) } } }));
      write(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'src', srcPath: './src' }] }));
    }
    if (typeof delivery.scopedSource === 'function') delivery.scopedSource(root);
    if (delivery.scopedSource) {
      write(root, 'src/value.js', 'exports.value = 0;\n');
      write(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'fixture' }] }, modules: [{ name: 'fixture', srcPath: './src' }] }));
    }
    const nativeFile = delivery.dsh ? `${store}/sessions/project/session-goal-story/session.v4.jsonl.zstd` : `${store}/projects/test/${sessionId}.jsonl`;
    const record = { sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: user('').id,
      message: { role: 'user', content: requirement + (delivery.trivial ? '。按特别简单处理。有人在场。' : delivery.withoutIntent ? '。' : '。按小型处理。')
        + (delivery.scopedSource || delivery.ordinary ? '' : delivery.candidateTargets ? '只修改 ' + delivery.candidateTargets.join(' 和 ') + '。' : '目标文件 src/title.ts。') } };
    if (delivery.dsh) {
      const rows = [{ type: 'session', version: 4, id: 'session-goal-story', cwd: root, isSeeded: false, delegationDepth: 0 },
        { type: 'user/message', seq: 0, time: Date.now(), data: { id: record.uuid, role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: record.message.content }] } }];
      fs.mkdirSync(path.dirname(path.join(root, nativeFile)), { recursive: true });
      fs.writeFileSync(path.join(root, nativeFile), Buffer.concat(rows.map(row => (zlib as any).zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')))));
    } else write(root, nativeFile, JSON.stringify(record) + '\n');
    const sessionRef = path.join(root, nativeFile) + '#' + record.uuid;
    const ticketLocator = delivery.sourceLocator ?? (delivery.figures ? 'DEMO-43' : delivery.trivial ? 'DEMO-8' : locator);
    const external = requirement.includes(ticketLocator);
    if (external) withExtensionWrite(root, frameworkRoot, () => changeExtension('install', {
      projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', pluginId) }));
    if (delivery.archive) enableArchive(root, frameworkRoot);
    if (delivery.figures) enableFigurePublication(root);
    if (delivery.trivial) withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', {
      projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-policy' }));
    const options = { projectRoot: root, frameworkRoot, feature: blueprintId, adapter,
      runId: 'managed-publication-endpoint', sessionRef };
    const nativeSettings = path.join(root, store, delivery.dsh ? 'profiles/headless/cordis.patch.yml' : 'settings.json');
    const adapterModelPin = delivery.execute ? { adapter, value: 'fixture-model', source: 'user' as const,
      provider: delivery.dsh ? 'local-fixture' : 'anthropic', config_source: nativeSettings } : undefined;
    if (delivery.dsh) write(root, relative(root, nativeSettings), JSON.stringify([{ id: 'llm-pi-ai', config: { providers: { 'local-fixture': { api: 'openai-completions', baseURL: 'http://127.0.0.1:1/v1', apiKeyEnv: 'FIXTURE_KEY',
      models: [{ id: 'fixture-model', contextWindow: 100_000, input: ['text', 'image'] }] } } } }]));
    else if (adapterModelPin) fs.writeFileSync(nativeSettings, '{}');
    const externalRequest = await prepareDesignDeliverySource({ ...options, ...(delivery.withoutIntent ? {} : { designIntent: {
      user_id: record.uuid, publication: delivery.archive ? 'archive' : delivery.figures || delivery.explicitLocal ? 'local' : 'unspecified',
      ...(delivery.reviewRequired ? { review_required: true } : {}),
      ...(external ? { source: { locator: ticketLocator } } : {}), ...(delivery.archive ? { archive_locator: ticketLocator } : {}),
      ...(delivery.designOnly ? { design_only: true } : {}), ...delivery.intent,
    } }) });
    if (delivery.withoutIntent) assert.equal(externalRequest, undefined);
    else assert(externalRequest && !externalRequest.originGap, externalRequest?.originGap);
    const formalRequirement = requirement + '。按既有交付范围完成。';
    const normalizedOutcome = '目标文件才是实现范围，保留其它入口。';
    const explicitOutcome = '目标文件 ' + (delivery.candidateTargets?.join(' 和 ') ?? 'src/title.ts');
    const prepared = prepareGoalModeRun({ ...options, adapterModelPin, requirement: formalRequirement, externalRequest,
      requestedResults: [explicitOutcome, normalizedOutcome] });
    const { manifest } = prepared;
    assert(isInitialDesignManifest(manifest));
    assert.equal(manifest.initial_design.request_file, externalRequest && relative(root, externalRequest.requestFile));
    assert.equal(manifest.requirement, external ? record.message.content : formalRequirement);
    assert.deepEqual(manifest.initial_design.requested_results, external ? [explicitOutcome] : [explicitOutcome, normalizedOutcome]);
    assert.deepEqual(manifest.initial_design.requested_phases, []);
    const requestOptions = initialDesignRequestOptions(root, frameworkRoot, manifest);
    const requestFile = requestOptions.requestFile;
    let scopeRef = sessionRef;
    if (delivery.withoutIntent) {
      const correction = { ...record, timestamp: '2026-11-11T12:01:00Z', uuid: 'small-scope',
        message: { role: 'user', content: '继续原请求 ' + record.uuid + '。按小型处理。' } };
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify(correction) + '\n');
      scopeRef = path.join(root, nativeFile) + '#' + correction.uuid;
    }
    const original = prepareDesignRequest({ ...requestOptions, readonly: true });
    if (delivery.withoutIntent) {
      assert.equal(original.intake?.design_intent, undefined);
      assert(original.publicationSourceRefs?.every(file => !fs.existsSync(path.join(root, file))), '无插件 Goal 不另落业务原话副本');
    }
    if (!delivery.trivial) {
      writeCompactDesign(root, original, blueprintId, delivery.candidateTargets, delivery.compactAcceptanceLayer);
      prepareCanonicalBlueprintSource(root, blueprintId, { requestIntake: original.intake,
        requestSourceItems: original.currentScopeItems, requestExternalSource: external }, { requestFile: original.requestFile });
      assert(bindDesignRequestBlueprint({ projectRoot: root, frameworkRoot, blueprintId, requestFile }));
    }
    const ticket = path.join(root, 'doc/design-story-example-simulator', ticketLocator + '.json');
    const events = () => fs.readFileSync(path.join(prepared.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
    const rawRun: SessionStep = (extra) =>
      withRuntimeTest({ root }, () => runGoalModeSessionStep({ ...options, sessionRef: scopeRef, runMode: 'attended', ...extra }));
    const run: SessionStep = extra => extra ? rawRun(extra) : observeDesign(root, manifest, rawRun, delivery.withFinding);
    await behavior({ root, manifest, ticket, events, run });
  } finally {
    if (oldHome === undefined) delete process.env[configEnv];
    else process.env[configEnv] = oldHome;
    for (const dir of [root, path.join(root, store)]) fs.rmSync(dir, { recursive: true, force: true });
  }
}

async function assertDeliveredRequestBoundary(root: string, manifest: InitialDesignGoalManifest, native: string, run: SessionStep) {
  const runDir = path.resolve(root, manifest.report_dir);
  const ledger = path.join(runDir, 'events.jsonl');
  const originalEvents = fs.readFileSync(ledger);
  const requestFile = initialDesignRequestOptions(root, frameworkRoot, manifest).requestFile;
  const originalRequest = fs.readFileSync(path.resolve(root, requestFile));
  const blueprint = componentBlueprintPath(root, manifest.feature);
  const originalBlueprint = fs.readFileSync(blueprint);
  const originalSources = independentRequestSources(root, manifest);
  const status = () => projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest });
  const finished = status();
  assert.equal(finished.status, 'COMPLETED');
  const origin = JSON.parse(fs.readFileSync(native, 'utf8').split('\n')[0]);
  const append = (uuid: string, content: string) => fs.appendFileSync(native,
    JSON.stringify({ ...origin, uuid, message: { role: 'user', content } }) + '\n');
  append('delivered-continue', `继续原请求 ${origin.uuid}。`);
  const continued = await run({ sessionRef: `${native}#delivered-continue` });
  assert.equal(continued.type, 'goal_session_result');
  assert.equal((continued.result as { status?: string }).status, 'completed');
  assert.equal((continued.result as { detail?: string }).detail, undefined);

  append('delivered-continue-with-particle', `继续原请求 ${origin.uuid} 吧。`);
  assert.equal(status().status, 'COMPLETED');
  for (const ref of [undefined, `${native}#delivered-continue-with-particle`]) {
    const unchanged = await run({ sessionRef: ref });
    assert.equal(unchanged.type, 'goal_session_result');
    assert.equal((unchanged.result as { status: string }).status, 'completed');
  }
  assert(fs.readFileSync(ledger).equals(originalEvents), 'plain continuation must not issue or register anything');

  const change = `更正原请求 ${origin.uuid}。按小型处理。只改 src/title.ts，把入口标题改为使用记录。`;
  append('delivered-correction', change);
  const afterCorrection = status();
  assert.equal(afterCorrection.status, 'COMPLETED', 'appending to the native transcript cannot invalidate a delivered request');
  assert.deepEqual(afterCorrection.current_disposition, finished.current_disposition);
  assert.deepEqual(independentRequestSources(root, manifest), originalSources);
  const sessionRef = `${native}#delivered-correction`;
  for (const ref of [undefined, sessionRef]) {
    const resumed = await run({ sessionRef: ref });
    assert.equal(resumed.type, 'goal_session_result');
    const result = resumed.result as { status: string; detail?: string };
    assert.equal(result.status, 'completed');
    assert.match(result.detail ?? '', /原请求已完成，本次消息未并入[\s\S]*新请求[\s\S]*只验改动处/u);
  }
  const notices: string[] = [];
  const previousLog = console.log;
  __testing_setInvokeAgent(async () => assert.fail('a sealed delivery must never dispatch an agent'));
  try {
    console.log = (...args: unknown[]) => { notices.push(args.join(' ')); };
    const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot, '--feature', manifest.feature,
      '--resume', manifest.run_id, '--session-ref', sessionRef, '--foreground-ok'] });
    assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 0);
  } finally { console.log = previousLog; __testing_setInvokeAgent(null); }
  assert.match(notices.join('\n'), /本次消息未并入/u);
  assert(fs.readFileSync(ledger).equals(originalEvents));
  assert(fs.readFileSync(path.resolve(root, requestFile)).equals(originalRequest));
  assert(fs.readFileSync(blueprint).equals(originalBlueprint));
  assert.equal(fs.readdirSync(path.dirname(runDir)).length, 1);
  return { change, sessionRef, originalEvents, runDir };
}

async function codeAgentCompactDelivery(transport: 'session' | 'process', writes = false, correctDesign = false, deliveredBoundary: boolean | 'full' = false) {
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const original = native.invokeAgentHeadless;
  const originalPromise = '点确认后显示完成面板。';
  await withManagedCompact(`完成设计和开发。跳过编译。跳过单测。明确排除真机。${correctDesign ? originalPromise : ''}`, async ({ root, manifest, run, events }) => {
    const phases: string[] = [];
    const runDir = path.resolve(root, manifest.report_dir);
    const implemented = `export const title = "${correctDesign ? '完成面板' : '最近使用'}";`;
    const nativeFile = path.join(root, '.codeagent-fixture', 'projects', 'test', `${sessionId}.jsonl`);
    const ruling = '点确认后标题采用完成面板。';
    if (deliveredBoundary) {
      const origin = JSON.parse(fs.readFileSync(nativeFile, 'utf8'));
      fs.appendFileSync(nativeFile, JSON.stringify({ ...origin, uuid: 'accepted-position',
        message: { role: 'user', content: `更正原请求 ${origin.uuid}。${ruling}` } }) + '\n');
      const options = initialDesignRequestOptions(root, frameworkRoot, manifest);
      const design = prepareDesignRequest({ ...options, readonly: true });
      writeCompactDesign(root, design);
      prepareCanonicalBlueprintSource(root, manifest.feature, { requestIntake: design.intake,
        requestSourceItems: design.currentScopeItems, requestExternalSource: false }, { requestFile: design.requestFile });
      assert(bindDesignRequestBlueprint({ ...options, requestFile: relative(root, design.requestFile) }));
    }
    const corrected = () => ({ expectation: 0, source_ref: deliveredBoundary ? `native:${sessionId}#accepted-position` : independentRequestSources(root, manifest)[0]!.source_ref,
      source_anchor: deliveredBoundary ? ruling : originalPromise, reason: '首轮写成打开即显示，当前依据约定点确认后显示。',
      initial_state: '待确认', action: '点确认', expected_result: '显示完成面板', close_condition: '点确认后实际显示完成面板' });
    const invoke: typeof original = async (plan, _cwd, options) => {
      const issued = readExecutionRequestOriginal(runDir);
      assert(issued);
      const { phase, adapter } = issued.request.context;
      phases.push(phase);
      assert(phases.length <= 4, phases.join(', '));
      assert.equal(adapter, 'codeagent');
      assert.equal(plan.adapterName, 'codeagent');
      assert.equal(options?.readonlyInvocation, false);
      assert.doesNotThrow(() => native.withInvocationAuthorization(plan, options!));
      options?.beforeSpawn?.();
      const id = `native-${phase}`;
      let reply: object;
      if (phase === REQUEST_EXPECTATIONS_PHASE) {
        assert.equal(issued.request.context.workInput?.material.segments.length, deliveredBoundary ? 2 : 1);
        reply = { interpretations: [], items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
          initial_state: '打开钱包入口前', action: '打开钱包入口', expected_result: '最近使用状态可见', close_condition: '入口显示最近使用',
          ...(correctDesign ? { source_requirements: [originalPromise] } : {}) }] };
      } else if (phase === DESIGN_COMPARISON_PHASE) {
        assert.equal(issued.request.context.provider_session_id, undefined, 'CodeAgent uses a new context with the issued material');
        reply = { ownership: [], findings: [], ...(correctDesign ? { corrections: [corrected()] } : {}) };
      } else if (phase === 'work-unit-author') {
        if (correctDesign) assert.match(issued.request.context.instruction ?? '', /点确认后实际显示完成面板/);
        write(root, 'src/title.ts', implemented + '\n');
        reply = {};
      } else {
        assert.equal(phase, 'work-unit-verifier');
        if (writes) write(root, 'unauthorized-new-file.txt', 'provider wrote during verification\n');
        if (correctDesign) assert.match(issued.request.context.instruction ?? '', /点确认后实际显示完成面板/);
        reply = { results: [{ status: 'satisfied', expectation: 0, actual: correctDesign ? '点确认后显示完成面板' : '打开钱包后显示最近使用', evidence: [`src/title.ts#${implemented}`] }] };
      }
      const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(reply), session_id: id }) + '\n';
      fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
      return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: id, completion_observed: true };
    };
    try {
      if (transport === 'process') {
        __testing_setInvokeAgent(invoke);
        const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
          '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok'] });
        assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 0, JSON.stringify(events().slice(-5)));
      } else {
        Object.assign(native, { invokeAgentHeadless: invoke });
        let next = await run({});
        while (next.type === 'phase_execute_request') {
          const requestPath = (next.request as { path: string }).path;
          const { context } = readSessionExecution(runDir, requestPath)!.request;
          const returned = await run({ action: 'execute', requestPath, adapter: context.adapter });
          const rejected = writes && context.phase === 'work-unit-verifier';
          assert.equal(returned.status, rejected ? 'failed' : 'passed', JSON.stringify({ phase: context.phase,
            boundary: readSessionExecution(runDir, requestPath)?.request.write_boundary?.domains,
            events: events().filter(event => event.type === 'phase_write_violation' || event.error).slice(-3) }));
          if (rejected) break;
          next = await run({});
        }
      }
      assert.deepEqual(phases, [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'work-unit-author', 'work-unit-verifier']);
      assert.equal(readIndependentRequestExpectations(root, manifest)?.items[0]?.close_condition, '入口显示最近使用');
      assert(readIndependentDesignComparison(root, manifest));
      if (correctDesign && !deliveredBoundary) assert.deepEqual(readIndependentDesignComparison(root, manifest)?.corrections, [corrected()]);
      assert.equal(events().filter(event => event.type === 'work_unit_evidence').length, writes ? 0 : 1);
      assert.equal(events().some(event => event.type === 'run_end' && event.status === 'COMPLETED'), !writes);
      if (deliveredBoundary) {
        assert(!events().some(event => event.user_control?.user?.id === 'accepted-position'), 'the ruling is bound by issuance, without a separate resume directive');
        assert.equal(readIndependentDesignComparison(root, manifest)?.corrections?.[0].source_anchor, ruling);
        const { change, sessionRef, originalEvents } = await assertDeliveredRequestBoundary(root, manifest, nativeFile, run);
        assert.equal(readIndependentDesignComparison(root, manifest)?.corrections?.[0].source_anchor, ruling);

        write(root, 'src/title.ts', 'export const title = "不同候选";\n');
        const stale = projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest });
        assert.equal(stale.complete, false, 'a real candidate change still invalidates the original verdict');
        const invalidated = await run({ sessionRef });
        assert.equal(invalidated.type, 'goal_session_result');
        assert.equal((invalidated.result as { status?: string }).status, 'fused');
        assert(fs.readFileSync(path.join(runDir, 'events.jsonl')).equals(originalEvents));

        const oldRequest = path.resolve(root, initialDesignRequestOptions(root, frameworkRoot, manifest).requestFile);
        const oldBlueprint = componentBlueprintPath(root, manifest.feature);
        const snapshots = [oldRequest, oldBlueprint].map(file => ({ file, bytes: fs.readFileSync(file) }));
        const nativeUser = JSON.parse(fs.readFileSync(nativeFile, 'utf8').split(/\r?\n/u)[0]);
        const alternateSession = 'aaaaaaaa-2222-4333-8444-bbbbbbbbbbbb';
        const alternateNative = path.join(path.dirname(nativeFile), `${alternateSession}.jsonl`);
        const append = (uuid: string, content: string) => {
          fs.appendFileSync(alternateNative, JSON.stringify({ ...nativeUser, uuid, sessionId: alternateSession, message: { role: 'user', content } }) + '\n');
          return `${alternateNative}#${uuid}`;
        };
        const noScale = `更正原请求 ${nativeUser.uuid}，把入口标题改为使用记录。`;
        const compatible = { projectRoot: root, frameworkRoot, feature: manifest.feature, adapter: 'codeagent',
          runId: 'different-request-without-scale', requirement: noScale, sessionRef: append('without-scale', noScale), adapterModelPin: manifest.adapter_model_pin };
        if (deliveredBoundary === 'full') {
          const born = prepareGoalModeRun(compatible);
          assert(isInitialDesignManifest(born.manifest));
          assert.equal(readInitialDesignSource(root, frameworkRoot, born.manifest)?.intake?.policy.blueprint, 'full');
          const next = await observeDesign(root, born.manifest, extra => withRuntimeTest({ root }, () =>
            runGoalModeSessionStep({ ...compatible, runMode: 'attended', ...extra })));
          assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
          const issued = readSessionExecution(born.runDir, (next.request as { path: string }).path)!;
          assert.equal(issued.request.context.phase, 'initial-design-author');
          assert.doesNotMatch(issued.request.context.instruction ?? '', /原请求来源准备尚未完成|小型须使用本请求自己的 blueprint_id/u);
          assert(fs.readFileSync(path.join(runDir, 'events.jsonl')).equals(originalEvents));
          return;
        }

        const sameName = { ...compatible, runId: 'explicit-correction-request', requirement: change, sessionRef };
        const reason = /所选名称 publication-demo 对应的蓝图已有历史完成记录，归属原已交付请求[\s\S]*独立的 blueprint_id[\s\S]*新 feature/u;
        assert.throws(() => prepareGoalModeRun(sameName), (error: unknown) => error instanceof CompactBlueprintOwnershipConflict && reason.test(error.message));
        const cli = spawnSync(process.execPath, [...testCliArgs(path.join(frameworkRoot, 'harness/scripts/goal-mode-entry.ts')),
          '--project-root', root, '--framework-root', frameworkRoot, '--feature', manifest.feature, '--adapter', 'codeagent',
          '--prepare-run', '--run-mode', 'attended', '--run-id', sameName.runId, '--requirement', change, '--session-ref', sessionRef],
        { cwd: root, encoding: 'utf8', timeout: 30000, env: { ...process.env, TS_NODE_PROJECT: path.join(frameworkRoot, 'harness/tsconfig.json') } });
        const parseRefusal = (result: typeof cli) => {
          const detail = `CLI exit=${result.status}, signal=${result.signal ?? ''}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}\n${result.error?.message ?? ''}`;
          assert.equal(result.status, 1, detail);
          try { return JSON.parse(result.stdout); }
          catch (error) { assert.fail(`${String(error)}\n${detail}`); }
        };
        const refusal = parseRefusal(cli);
        assert.equal(refusal.type, 'design_source_waiting');
        assert.match(refusal.reason, reason);
        assert.equal(refusal.next_command, undefined);
        assert(!fs.existsSync(path.join(path.dirname(runDir), sameName.runId)), 'prepare must not create an impossible run');

        // A previously created successor can learn its compact scale before the next author window.
        const earlierBirth = prepareGoalModeRun(compatible);
        assert(isInitialDesignManifest(earlierBirth.manifest));
        const lateScale = append('late-compact', '继续原请求 without-scale。按小型处理。');
        const beforeNext = fs.readFileSync(path.join(earlierBirth.runDir, 'events.jsonl'));
        const stopped = await withRuntimeTest({ root }, () => runGoalModeSessionStep({ ...compatible, sessionRef: lateScale, runMode: 'attended' }));
        assert.equal(stopped.type, 'design_source_waiting', JSON.stringify(stopped));
        assert.match(String(stopped.reason), reason);
        assert.equal(stopped.next_command, undefined);
        __testing_setInvokeAgent(async () => assert.fail('the runtime must report the compact conflict before invoking a provider'));
        try {
          await assert.rejects(withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--project-root', root,
            '--framework-root', frameworkRoot, '--feature', manifest.feature, '--resume', compatible.runId, '--session-ref', lateScale,
            '--foreground-ok'] }).run()), (error: unknown) => error instanceof CompactBlueprintOwnershipConflict
            && reason.test(error.message) && error.message === stopped.reason);
        } finally { __testing_setInvokeAgent(null); }
        const noProvider = path.join(root, 'no-provider.cjs');
        fs.writeFileSync(noProvider, `require(${JSON.stringify(path.join(frameworkRoot, 'harness/scripts/goal-phase-runtime.ts'))})`
          + '.__testing_setInvokeAgent(async () => { throw new Error("compact conflict must never invoke a provider"); });\n');
        const runnerEntry = path.join(frameworkRoot, 'harness/scripts/goal-runner.ts');
        const runnerArgs = testCliArgs(runnerEntry, ['-r', require.resolve('ts-node/register/transpile-only'), '-r', noProvider]);
        const loader = require.extensions['.ts'] as { precompiledTestRuntime?: boolean } | undefined;
        if (loader?.precompiledTestRuntime) runnerArgs.unshift('-r', path.resolve(__dirname, '../compiled-register.cjs'), '-r', noProvider);
        const runnerCli = spawnSync(process.execPath, [...runnerArgs, '--project-root', root, '--framework-root', frameworkRoot,
          '--feature', manifest.feature, '--resume', compatible.runId, '--session-ref', lateScale, '--foreground-ok'],
        { cwd: root, encoding: 'utf8', timeout: 30000, env: { ...process.env, TS_NODE_PROJECT: path.join(frameworkRoot, 'harness/tsconfig.json') } });
        assert.deepEqual(parseRefusal(runnerCli), refusal);
        assert(fs.readFileSync(path.join(earlierBirth.runDir, 'events.jsonl')).equals(beforeNext));

        // A fresh design has its own identity. Exercise source preparation and the actual first signed check.
        const correctionFeature = 'entry-title-correction';
        const correctionOptions = { projectRoot: root, frameworkRoot, feature: correctionFeature, adapter: 'codeagent',
          runId: 'fresh-entry-title', sessionRef, adapterModelPin: manifest.adapter_model_pin };
        const externalRequest = await prepareDesignDeliverySource({ ...correctionOptions,
          designIntent: { user_id: 'delivered-correction', publication: 'none' } });
        assert(externalRequest && !externalRequest.originGap, externalRequest?.originGap);
        const born = prepareGoalModeRun({ ...correctionOptions, requirement: change, externalRequest });
        assert(isInitialDesignManifest(born.manifest));
        assert.deepEqual(independentRequestSources(root, born.manifest).map(source => source.text), [change]);
        const next = await observeDesign(root, born.manifest, extra => withRuntimeTest({ root }, () =>
          runGoalModeSessionStep({ ...correctionOptions, runMode: 'attended', ...extra })));
        assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
        const issued = readSessionExecution(born.runDir, (next.request as { path: string }).path)!;
        assert.equal(issued.request.context.phase, 'initial-design-author');
        assert.match(issued.request.context.instruction ?? '', /把入口标题改为使用记录/u);
        assert.doesNotMatch(issued.request.context.instruction ?? '', /原请求来源准备尚未完成|点确认后显示完成面板/u);
        assert(fs.readFileSync(path.join(runDir, 'events.jsonl')).equals(originalEvents));
        for (const snapshot of snapshots) assert(fs.readFileSync(snapshot.file).equals(snapshot.bytes), snapshot.file);
      }
    } finally {
      __testing_setInvokeAgent(null);
      Object.assign(native, { invokeAgentHeadless: original });
    }
  }, { execute: true });
}

async function signedProductDelivery(mode: 'restore' | 'new' | 'positive' | 'negative' | 'query', git = false,
  target = 'main.py', pair = mode === 'restore' || mode === 'new' || mode === 'query',
  ignored?: { initialWrite?: boolean }, ordinary?: { hint?: boolean; declared?: boolean; directRepair?: boolean; initialGood?: boolean; note?: boolean; authorExecute?: boolean; evidence?: 'target' | 'both' }, executeAuthor = false) {
  const targets = pair ? [target, 'src/title.ts'] : [target];
  const good = ordinary ? '{"result":2}\n' : 'title = "OriginValue"\n', bad = ordinary ? '{"result":1}\n' : 'title = "BadValue"\n', repaired = good + '# confirmed\n';
  const badValue = ordinary ? /result=1/ : /BadValue/;
  const displayGood = ordinary ? 'export const display = 2;\n' : good;
  const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
  const original = native.invokeAgentHeadless;
  await withManagedCompact('完成设计和开发，' + (ordinary ? '沿入口读取到的 result 必须为 2。' + (ordinary.hint ? '线索见 src/title.ts。' : '') : '指定文件标题均为 OriginValue。') + '跳过编译。跳过单测。明确排除真机。', async ({ root, manifest, run, events }) => {
    const runDir = path.resolve(root, manifest.report_dir);
    const capture = () => captureWorkUnitCandidate(root, manifest.feature, manifest.run_id);
    const completion = () => readWorkUnitCompletion(root, manifest.feature, manifest.run_id);
    const requireTarget = (file: string) => fs.readFileSync(path.join(root, file), 'utf8');
    const check = (next: Awaited<ReturnType<SessionStep>>, phase: string) => {
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const issued = readSessionExecution(runDir, (next.request as { path: string }).path)!;
      assert.equal(issued.request.context.phase, phase, issued.request.context.instruction);
      return issued;
    };
    const requestPath = (next: Awaited<ReturnType<SessionStep>>) => (next.request as { path: string }).path;
    const assertCounterexampleDelivered = (next: Awaited<ReturnType<SessionStep>>) => {
      assert.equal(completion()?.workUnitResults[0]?.status, 'counterexample');
      const author = check(next, 'work-unit-author').request;
      const material = author.context.workInput?.material.segments.at(-1) as { feedback: WorkUnitEvidenceResult[] };
      const feedback = material.feedback[0];
      assert.equal(feedback.status, 'counterexample');
      assert.match(feedback.actual, badValue);
      assert(feedback.evidence.includes(target + '#L1'), JSON.stringify(feedback));
      assert.match(author.context.instruction ?? '', badValue);
      assert((author.context.instruction ?? '').includes(target + '#L1'));
    };
    const checks: string[] = [];
    let authors = 0;
    const answer = (issued: NonNullable<ReturnType<typeof readExecutionRequestOriginal>>) => {
      const { phase } = issued.request.context;
      let reply: object;
      if (phase === 'work-unit-author') {
        if (!ordinary) assert(targets.every(file => issued.request.write_boundary?.domains.some(domain => domain.path === file && domain.match === 'exact')));
        authors++;
        if (authors === 1) {
          if (ignored) assert(issued.request.write_boundary?.domains.some(domain => domain.path === target && domain.userOnly === true));
          if (ignored?.initialWrite) write(root, target, good);
          if (ordinary && (!ordinary.directRepair || ordinary.initialGood)) write(root, 'src/title.ts', displayGood);
          if (ordinary?.directRepair && !ordinary.initialGood) write(root, target, good);
          if (!ordinary && mode === 'negative') write(root, target, bad);
          if (!fs.existsSync(path.join(root, target))) write(root, target, good);
        } else write(root, target, mode === 'new' ? repaired : good);
        reply = {};
      } else {
        assert.equal(phase, 'work-unit-verifier');
        const actual = ordinary ? requireTarget(JSON.parse(requireTarget('src/entry.json')).use) : requireTarget(target);
        const valid = ordinary ? JSON.parse(actual).result === 2 : actual.includes('OriginValue');
        if (pair) assert.equal(requireTarget('src/title.ts'), displayGood);
        const signed = issued.request.context.workInput?.material.segments.at(-1) as { candidate_sha256: string; review_files?: Array<{ path: string; how: string }> };
        if (ignored && checks.length === 0) {
          assert.deepEqual(signed.review_files, ignored.initialWrite ? [{ path: target, how: 'modified' }] : []);
        }
        checks.push(signed.candidate_sha256);
        if (ordinary && valid && ordinary.directRepair && !ordinary.initialGood && checks.length === 1) assert(signed.review_files?.some(file => file.path === target), JSON.stringify(signed.review_files));
        const evidence = pair && checks.length === 1 && (!ordinary || !ordinary.evidence) ? [ordinary ? 'src/entry.json#/use' : 'src/title.ts#L1'] : [target + '#L1', ...(pair && ordinary?.evidence !== 'target' ? [ordinary ? 'src/entry.json#/use' : 'src/title.ts#L1'] : [])];
        reply = { results: [{ expectation: 0, status: valid ? 'satisfied' : 'counterexample',
          actual: ordinary ? `沿入口实际读取 result=${JSON.parse(actual).result}，要求 result=2` : valid ? '各指定文件标题为 OriginValue' : '指定文件实为 BadValue，所需 OriginValue', evidence,
          ...(!valid ? { author_action: true } : {}) }] };
      }
      const id = 'fixture-' + issued.request.invoke_id;
      const details = JSON.stringify(reply);
      const raw = JSON.stringify({ type: 'result', subtype: 'success', result: details, session_id: id }) + '\n';
      fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
      return { id, raw, details };
    };
    native.invokeAgentHeadless = async (plan, _cwd, options) => {
      const issued = readExecutionRequestOriginal(runDir)!;
      options?.beforeSpawn?.();
      const { raw, id } = answer(issued);
      return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: id, completion_observed: true };
    };
    try {
      let next = await run({});
      const execute = async (phase: string) => {
        check(next, phase);
        const handback = await run({ action: 'execute', requestPath: requestPath(next), adapter: 'codeagent' });
        assert.equal(handback.status, 'passed', JSON.stringify(handback));
      };
      const reportAuthor = async () => {
        if (ordinary?.authorExecute || executeAuthor) { await execute('work-unit-author'); next = await run({}); return; }
        const issued = check(next, 'work-unit-author');
        const { details } = answer(issued);
        fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_settled', phase: 'work-unit-author',
          invoke_id: issued.request.invoke_id, completion_observed: true, exit_code: 0 }) + '\n');
        const handback = await run({ requestPath: requestPath(next), report: { status: 'passed', phase: 'work-unit-author', details } });
        next = handback.type === 'phase_execute_request' || handback.type === 'goal_session_result' ? handback : await run({});
      };
      for (const phase of [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE]) {
        const issued = check(next, phase);
        const details = JSON.stringify(phase === REQUEST_EXPECTATIONS_PHASE ? { interpretations: [],
          items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref, initial_state: '读取文件前',
            action: ordinary ? '沿入口 use 字段读取值文件' : '读取指定文件', expected_result: ordinary ? '实际 result=2' : '标题均为 OriginValue', close_condition: ordinary ? '沿入口读取结果等于 2' : '各目标标题均为 OriginValue' }] }
          : { ownership: [], findings: [] });
        const id = 'fixture-independent-design';
        write(runDir, path.posix.join(path.posix.dirname(issued.reference.path), 'agent-events.jsonl'),
          JSON.stringify({ type: 'result', subtype: 'success', session_id: id, result: details }) + '\n');
        fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_settled', phase,
          invoke_id: issued.request.invoke_id, completion_observed: true, readonly_enforced: true, exit_code: 0 }) + '\n');
        const handback = await run({ requestPath: requestPath(next), report: { status: 'passed', phase, details } });
        next = handback.type === 'phase_execute_request' ? handback : await run({});
      }
      await reportAuthor();
      await execute('work-unit-verifier');
      if (ordinary && !ordinary.directRepair) {
        next = await run({});
        assertCounterexampleDelivered(next);
        await reportAuthor();
        await execute('work-unit-verifier');
      }
      const first = capture();
      if (ordinary?.note) {
        write(root, `doc/features/${manifest.feature}/notes.md`, 'work note only\n');
        assert.equal(capture(), first);
      }
      if (mode === 'restore' || mode === 'new') {
        write(root, target, bad);
        const changed = capture();
        next = await run({});
        assert(!events().some(event => event.type === 'run_end'), 'late change must be before run_end');
        assert.notEqual(changed, first, JSON.stringify({ first, changed, next, contents: requireTarget(target) }));
        if (!ordinary || ordinary.directRepair) {
          await execute('work-unit-verifier');
          next = await run({});
        }
        assertCounterexampleDelivered(next);
        await reportAuthor();
        if (mode === 'new') {
          assert.notEqual(capture(), first);
          await execute('work-unit-verifier');
          next = await run({});
          assert.deepEqual(checks, [first, changed, capture()]);
        } else {
          assert.equal(capture(), first);
          assert.deepEqual(checks, ordinary && !ordinary.directRepair ? [changed, first] : [first, changed], 'restored bytes reuse the original valid judgment and the prior same-version counterexample');
        }
      } else if (mode === 'negative') {
        next = await run({});
        assertCounterexampleDelivered(next);
        return;
      } else next = await run({});
      assert.equal(next.type, 'goal_session_result', JSON.stringify(next));
      assert.equal((next.result as { status: string }).status, 'completed');
      const final = completion();
      assert.equal(final?.completionEligible, true);
      const delivered = capture();
      assert.equal(final?.candidateSha256, delivered);
      assert.equal(requireTarget(target), mode === 'new' ? repaired : good);
      if (!ordinary && mode === 'positive' && target !== 'collect_docs.py') assert.deepEqual(authorChanges(root, events() as GoalRunEvent[]), []);
      assert(!events().some(event => event.type === 'harness_start'), 'static source evidence is not a tool execution');
      assert(events().some(event => event.type === 'work_unit_evidence' && event.candidate_sha256 === delivered
        && final?.workUnitResults[0].evidence.includes(event.original.path)), 'current completion cites a published verdict on the delivered bytes');
      if (mode === 'restore' || mode === 'new') return;
      const originalLedger = fs.readFileSync(path.join(runDir, 'events.jsonl'));
      const materials = [path.resolve(root, initialDesignRequestOptions(root, frameworkRoot, manifest).requestFile),
        componentBlueprintPath(root, manifest.feature)].map(file => ({ file, bytes: fs.readFileSync(file) }));
      write(root, target, bad);
      const stale = projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest });
      const queried = await run({});
      assert.equal(stale.complete, false, JSON.stringify({ stale, delivered, now: capture(), queried }));
      assert.equal(completion()?.completionEligible, false);
      assert.equal((queried.result as { status: string }).status, 'fused');
      assert(fs.readFileSync(path.join(runDir, 'events.jsonl')).equals(originalLedger));
      for (const { file, bytes } of materials) assert(fs.readFileSync(file).equals(bytes), file);
      fs.unlinkSync(path.join(root, target));
      assert.notEqual(capture(), delivered);
      write(root, target, good);
      assert.equal(capture(), delivered);
      assert.equal(completion()?.completionEligible, true);
    } finally { native.invokeAgentHeadless = original; }
  }, { execute: true, candidateTargets: ordinary ? undefined : targets, ordinary: ordinary ? true : undefined, setupCandidate: root => {
    write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'CandidateFixture',
      project_profile: { name: 'generic' }, features_dir: 'doc/features', architecture: {
        outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'forbid' }, ...(ordinary?.declared ? [{ id: 'shared', can_depend_on: [], intra_layer_deps: 'forbid' }] : [])],
        module_inner_layers: ['shared', 'data', 'domain', 'presentation'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets',
      } }));
    if (!pair) fs.rmSync(path.join(root, 'src'), { recursive: true });
    else write(root, 'src/title.ts', ordinary && (!ordinary.directRepair || ordinary.initialGood) ? 'export const display = 1;\n' : displayGood);
    if (ordinary) write(root, 'src/entry.json', JSON.stringify({ use: target }));
    if (target !== 'collect_docs.py') write(root, target, ignored?.initialWrite || ordinary && !ordinary.initialGood ? bad : good);
    if (git) {
      const initialized = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
      assert.equal(initialized.status, 0, initialized.stderr);
      if (ignored) {
        write(root, '.gitignore', '/' + target + '\n/unrelated.py\n');
        write(root, 'unrelated.py', 'scratch\n');
        assert.equal(spawnSync('git', ['check-ignore', '--', target], { cwd: root }).status, 0);
      }
    }
  } });
}

const cases = [
  { name: '普通请求只给线索，依据真实值反例跨层修复且核验后退回必须接回', run: () => signedProductDelivery('restore', false, 'shared/catalog/value.data', true, undefined, { hint: true, evidence: 'target' }) },
  { name: '普通请求未登记改动进入当前候选和交付后查询', run: () => signedProductDelivery('query', true, 'shared/catalog/value.data', true, undefined, { directRepair: true }) },
  { name: '普通请求未改过的层外值退回时在完成前重新独立核验', run: () => signedProductDelivery('restore', false, 'shared/catalog/value.data', true, undefined, { directRepair: true, initialGood: true, note: true, authorExecute: true }) },
  { name: '普通请求登记共享层的对照', run: () => signedProductDelivery('restore', false, 'shared/catalog/value.data', true, undefined, { declared: true, directRepair: true, evidence: 'both' }) },
  { name: '明确授权的根文件实际修改经 execute 交回与 report 相同', run: () => signedProductDelivery('restore', false, 'main.py', true, undefined, undefined, true) },
  { name: '明确交付的忽略根文件实际改写进入通读，交回后换版须重新独立判断', run: () => signedProductDelivery('new', true, 'main.py', true, { initialWrite: true }) },
  { name: '明确交付的忽略根文件本来正确且未改写，静态引用有效且无需伪报修改', run: () => signedProductDelivery('positive', true, 'main.py', false, {}) },
  { name: '已签发根文件在交回后变化，新反例回原作者，恢复原字节复用有效旧判', run: () => signedProductDelivery('restore') },
  { name: '已签发根文件在交回后变化，返修产生不同字节必须复验', run: () => signedProductDelivery('new', true) },
  { name: '已签发根文件首版静态满足与交付后查询、删除及恢复', run: () => signedProductDelivery('positive') },
  { name: '已签发根文件首版反例须正式送达原作者', run: () => signedProductDelivery('negative') },
  { name: '交付判词只引用产品目录文件，查询时根文件换版仍须报告失效', run: () => signedProductDelivery('query') },
  { name: '已签发新建根文件在普通 Git 工程可引用', run: () => signedProductDelivery('positive', true, 'collect_docs.py') },
  { name: '明确交付的根测试文件按产品判定，跳过实际测试', run: () => signedProductDelivery('positive', false, 'contract.test.ts') },
  { name: 'Story 作者和读者承认整对象与唯一完整尾部业务 JSON 围栏', run: () => {
    const authorReady = { status: 'ready', document: 'doc/features/story/AR/story.md', resources: ['doc/features/story/AR/figure.svg'] };
    const readerReady = { status: 'ready', findings: [] };
    const observed = { subject: authorReady.resources[0], basis: 'source', evidence: [authorReady.resources[0]],
      finding: '最终 SVG 的已扣款状态仅连接查询原交易节点，未实看显示。' };
    const finding = { kind: 'counterexample', problem: '业务图示与实际依据矛盾。', evidence: ['doc/story.md'], close_condition: '核对并纠正实际图示。' };
    const needsOwner = { status: 'needs_owner', findings: [finding] };
    const fence = (value: unknown, language = 'json') => `\`\`\`${language}\n${JSON.stringify(value, null, 2)}\n\`\`\``;
    const explained = (value: unknown) => `已核对实际结果：\n\n- 本次核实了 \`figure.svg\`。\n- 保留其它原件。\n\n${fence(value)}`;
    const readers = [
      { parse: publicationReadyReply, value: authorReady },
      { parse: (text: string) => parsePublicationVerdict(text, 'verifier'), value: readerReady },
      { parse: (text: string) => parsePublicationVerdict(text, 'verifier'), value: { ...readerReady, observations: [observed] } },
      { parse: (text: string) => parsePublicationVerdict(text, 'author'), value: needsOwner },
    ];
    for (const { parse, value } of readers) {
      assert.deepEqual(parse(JSON.stringify(value)), value);
      assert.deepEqual(parse(fence(value)), value);
      assert.deepEqual(parse(fence(value, '')), value);
      assert.deepEqual(parse(`\`\`\`json ${JSON.stringify(value)}\`\`\``), value);
      assert.deepEqual(parse(explained(value)), value);
      assert.deepEqual(parse(explained(value).replace(/\n/g, '\r\n') + '\r\n'), value);
      const rejected = [
        `先给一段示例：\n${fence({ status: 'ready' })}\n实际交回：\n${fence(value)}`,
        `${fence({ status: 'waiting' })}\n${fence(value)}`,
        `旧回报为 {"status":"waiting"}。\n${fence(value)}`,
        `status: needs_owner\n${fence(value)}`,
        `${explained(value)}\n正文后还有解释。`,
        `说明\n\`\`\`json\n${JSON.stringify(value)}`, // No closing fence.
        `说明\n\`\`\`json\n{"status": "ready",\n\`\`\``,
        `说明\n${JSON.stringify(value)}`, // A bare object inside prose is not a business envelope.
        `${fence(value)}\n\`\`\`json\n{`,
      ];
      for (const text of rejected) assert.equal(parse(text), undefined, text);
    }
    assert.equal(publicationReadyReply(explained({ ...authorReady, resources: [42] })), undefined);
    assert.equal(publicationReadyReply(explained({ ...authorReady, findings: [finding] })), undefined);
    assert.equal(parsePublicationVerdict(explained({ status: 'ready' }), 'verifier'), undefined);
    assert.equal(parsePublicationVerdict(explained({ status: 'ready', findings: [finding] }), 'verifier'), undefined);
    assert.equal(parsePublicationVerdict(explained({ status: ['needs_owner'], findings: [finding] }), 'verifier'), undefined);
    assert.equal(parsePublicationVerdict(explained({ status: 'needs_owner', findings: [] }), 'author'), undefined);
    const incomplete = parsePublicationVerdict(explained({ ...readerReady, observations: [observed, { ...observed, finding: '' }] }), 'verifier');
    assert.equal(incomplete?.invalid_observations, true);
    assert.deepEqual(incomplete?.observations, [observed], '保留已有效的单项交回；缺失项须由同独立方补齐');
  } },
  { name: 'Story 作者和读者承认说明后唯一独立末段 JSON，不猜取紧贴散文的对象', run: () => {
    const finding = { kind: 'counterexample', problem: '实际结果与依据矛盾。', evidence: ['doc/story.md'], close_condition: '核实实际成果。' };
    const cases = [
      { parse: publicationReadyReply, value: { status: 'ready', document: 'doc/story.md' } },
      { parse: (text: string) => parsePublicationVerdict(text, 'verifier'), value: { status: 'ready', findings: [] } },
      { parse: (text: string) => parsePublicationVerdict(text, 'author'), value: { status: 'needs_owner', findings: [finding] } },
    ];
    const explanation = '已经核对实际成果。\n\n- 核实了当前正文。\n- 查看了当前资源。';
    for (const { parse, value } of cases) {
      const json = JSON.stringify(value);
      assert.deepEqual(parse(`${explanation}\n\n${json}`), value);
      assert.deepEqual(parse(`${explanation}\n \t\n${JSON.stringify(value, null, 2)}`), value);
      assert.deepEqual(parse(`${explanation}\r\n\r\n${json}\r\n`), value);
      const rejected = [
        `${explanation}\n${json}`, // A nearby explanation is not a separate final paragraph.
        `说明 ${json}`,
        `${explanation}\n\n${json}\n尾部说明。`,
        `${explanation}\n\n${json}\n\n尾部说明。`,
        `${explanation}\n\n${json.slice(0, -1)}`,
        `${explanation}\n\n${json}\n\n${json}`,
        `旧回报为 {"status":"waiting"}。\n\n${json}`,
        `说明\n\n{"partial":true}\n\n${json}`,
        `说明\n\n\`\`\`json\n${JSON.stringify({ status: 'ready' })}\n\`\`\`\n\n${json}`,
      ];
      for (const text of rejected) assert.equal(parse(text), undefined, text);
    }
    assert.equal(parsePublicationVerdict(`${explanation}\n\n{"status":"ready"}`, 'verifier'), undefined);
  } },
  { name: '原稿待责任方处理后真实撤销可选成文，历史反馈保留不再派写或归档', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, source, state, ticket, finish }) => {
    const finding = { kind: 'counterexample', problem: '待查明原始业务依据。', evidence: [source], close_condition: '原责任方查明实际情况。' };
    const first = await finish(async (_instruction, guard) => {
      write(root, document, '# 半稿\n');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, 1, guard, { status: 'needs_owner', findings: [finding] });
    }, async () => assert.fail('半稿不审读'));
    assert.equal(first.status, 'needs_owner');
    assert(readPublicationFeedback(request));
    const nativeFile = path.join(root, `.claude-fixture/projects/test/${sessionId}.jsonl`);
    const record = JSON.parse(fs.readFileSync(nativeFile, 'utf8').split(/\r?\n/)[0]);
    fs.appendFileSync(nativeFile, JSON.stringify({ ...record, uuid: 'revoke-story', timestamp: '2026-11-11T12:03:00Z',
      message: { role: 'user', content: `继续 ${request.blueprintId} 的原请求，DEMO-42 不要本地 Story，不上传。` } }) + '\n');
    const updated = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature: request.blueprintId, sessionRef: nativeFile + '#' + record.uuid,
      designIntent: { user_id: 'revoke-story', publication: 'none', publication_quote: '不要本地 Story' } });
    assert.equal(updated?.intake?.design_intent?.publication, 'none');
    assert.equal(state().decision.mode, 'none');
    assert.equal(state().decision.reason, undefined);
    assert.equal(state().feedback.closed, true);
    assert.deepEqual(state().feedback.findings, [finding]);
    assert.equal(readPublicationFeedback(request), undefined);
    assert.equal(readPublicationFeedback(request, { includeAnswered: true }), undefined);
    assert.deepEqual(readPublicationCompletion(request), { required: false, complete: true });
    await submitPublicationResponse(request, { feedback_invoke_id: first.feedback_invoke_id!, explanation: '历史答复。', evidence_refs: [source] });
    assert.equal(state().feedback.response, undefined);
    assert.equal((await finish(async () => assert.fail('成文撤销不派作者'), async () => assert.fail('成文撤销不审读'))).status, 'skipped');
    assert(!fs.existsSync(ticket));
  }) },
  { name: '受管工程完成后收到 Story 问题但用户真实撤销可选稿件，原工程结束且零新角色', run: async () => {
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const publication = require('../../scripts/utils/design-publication') as typeof import('../../scripts/utils/design-publication');
    const originalDeliver = publication.deliverDesignPublication;
    await withManagedCompact('开发 DEMO-42，交付本地 Story，不上传。Story 审读期间可以先编码。跳过编译。跳过单测。明确排除真机。', async ({ root, manifest, events }) => {
      const runDir = path.resolve(root, manifest.report_dir);
      const phases: string[] = [];
      let revoked = false;
      const request = initialDesignRequestOptions(root, frameworkRoot, manifest);
      const nativeFile = `.codeagent-fixture/projects/test/${sessionId}.jsonl`;
      const originalUser = JSON.parse(fs.readFileSync(path.join(root, nativeFile), 'utf8').split(/\r?\n/)[0]);
      const finding = { kind: 'counterexample', problem: '原施工作用尚有一个事实需核实。', evidence: ['src/title.ts'], close_condition: '核对实际用户可见结果。' };
      Object.assign(publication, { deliverDesignPublication: async (...args: Parameters<typeof originalDeliver>) => {
        const result = await originalDeliver(...args);
        if (result.status === 'needs_owner' && !revoked) {
          revoked = true;
          assert.equal(readPublicationFeedback(request)?.feedback_invoke_id, result.feedback_invoke_id);
          fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ ...originalUser, uuid: 'revoke-story-goal', timestamp: '2026-11-11T12:03:00Z',
            message: { role: 'user', content: `继续 ${manifest.feature} 的原请求，DEMO-42 不要本地 Story，不上传。` } }) + '\n');
          const amended = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature: manifest.feature,
            sessionRef: path.join(root, nativeFile) + '#' + originalUser.uuid, designIntent: { user_id: 'revoke-story-goal', publication: 'none', publication_quote: '不要本地 Story' } });
          assert.equal(amended?.intake?.design_intent?.publication, 'none');
          assert.equal(readPublicationFeedback(request), undefined);
        }
        return result;
      } });
      const implemented = 'export const title = "最近使用";';
      try {
        __testing_setInvokeAgent(async (plan, _cwd, options) => {
          const issued = readExecutionRequestOriginal(runDir)!;
          const phase = issued.request.context.phase;
          phases.push(phase);
          options?.beforeSpawn?.();
          let answer: unknown;
          if (phase === REQUEST_EXPECTATIONS_PHASE) answer = { interpretations: [], items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
            initial_state: '打开钱包入口前', action: '打开钱包入口', expected_result: '最近使用状态可见', close_condition: '入口显示最近使用' }] };
          else if (phase === DESIGN_COMPARISON_PHASE) answer = { ownership: [], findings: [] };
          else if (phase === 'work-unit-author') { assert.equal(phases.filter(x => x === phase).length, 1); write(root, 'src/title.ts', implemented + '\n'); answer = {}; }
          else if (phase === 'work-unit-verifier') answer = { results: [{ status: 'satisfied', expectation: 0, actual: '最近使用状态可见', evidence: [`src/title.ts#${implemented}`] }] };
          else if (phase === DESIGN_PUBLICATION_AUTHOR) {
            assert.equal(phases.filter(x => x === phase).length, 1);
            const document = issued.request.write_boundary?.domains.find(domain => domain.path.endsWith('/AR/story.md'))?.path;
            assert(document); write(root, document, '# 半稿\n'); answer = { status: 'needs_owner', findings: [finding] };
          } else assert.fail(`撤销后不得增加角色：${phase}`);
          const sid = `revoke-goal-${phase}-${phases.length}`;
          const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(answer), session_id: sid }) + '\n';
          fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
          return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: sid, completion_observed: true };
        });
        const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot, '--feature', manifest.feature,
          '--resume', manifest.run_id, '--foreground-ok'] });
        assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 0, JSON.stringify(events().slice(-4)));
        assert(revoked);
        assert.deepEqual(phases, [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'work-unit-author', 'work-unit-verifier', DESIGN_PUBLICATION_AUTHOR]);
        const end = events().filter(event => event.type === 'run_end').at(-1);
        assert.equal(end?.status, 'COMPLETED');
        assert.deepEqual(readPublicationCompletion(request), { required: false, complete: true });
        assert.equal(projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest }).complete, true);
        const state = JSON.parse(fs.readFileSync(path.resolve(root, path.dirname(request.requestFile), 'publication.json'), 'utf8'));
        assert.equal(state.feedback.closed, true);
        assert.deepEqual(state.feedback.findings, [finding]);
      } finally { __testing_setInvokeAgent(null); Object.assign(publication, { deliverDesignPublication: originalDeliver }); }
    }, { explicitLocal: true, execute: true });
  } },
  { name: '独审修改实际稿件不能签审，恢复原件后仅续独立方', run: () => withReviewPublication(false, true, async ({ root, request, runtimeDir, document, state, ticket, finish }) => {
    const body = '# 正式业务稿\n\n说明现有功能结果。\n';
    let writes = 0, reads = 0;
    const author: PublicationExecutor = async (_instruction, guard) => {
      writes++;
      write(root, document, body);
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, writes, guard, { status: 'ready' });
    };
    const verifier: PublicationExecutor = async (_instruction, guard) => {
      reads++;
      assert.equal(guard.resolution.executionRole, 'verifier');
      if (reads === 1) write(root, document, '# 读者越界改稿\n');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'ready', findings: [] });
    };
    const failed = await finish(author, verifier);
    assert.equal(failed.status, 'waiting', JSON.stringify(failed));
    assert(!state().review);
    assert(!fs.existsSync(ticket));
    write(root, document, body);
    assert.equal((await finish(async () => assert.fail('已恢复实际稿无需重派作者'), verifier)).status, 'archived');
    assert.equal(reads, 2); assert.equal(writes, 1);
    assert.equal(readPublicationCompletion(request).complete, true);
  }) },
  { name: '可信坏稿交回可重放收件差距，同版无进展实际暂停且新稿可继续', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
    let attempts = 0;
    const bad = '# 当前业务稿\n\n![付款图](figures/absent.svg)\n';
    const author: PublicationExecutor = async (instruction, guard) => {
      attempts++;
      if (attempts === 1) write(root, document, bad);
      if (attempts > 1) {
        assert.match(instruction, /当前实际机器差距|本单当前实际机器差距/);
        assert.match(instruction, /figures\/absent\.svg/);
        assert.match(instruction, /指向本单获准的实际正式资源.*或从正文移除该引用/);
        assert.equal(guard.resumeInvocationId, `design-publication-author-fixture-${attempts - 1}`);
        assert.equal(state().draft, undefined);
      }
      const reply = reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
      if (attempts === 1) {
        const replay = { ...guard, pre: reply.postSnapshot };
        assert(reusablePublicationHandback(reply, replay), '实际坏稿的可信交回可以重现机器收件差距');
        assert(!reusablePublicationHandback({ ...reply, reportRef: undefined }, replay), '没有实际作者报告的坏稿不能重放');
      }
      return reply;
    };
    const noReview: PublicationExecutor = async () => assert.fail('原生坏稿不得送独审');
    const stopped = await finish(author, noReview);
    assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
    assert.match(stopped.reason ?? '', /no_progress_guard/);
    assert.match(stopped.findings![0].problem, /figures\/absent\.svg/);
    assert.equal(attempts, 2);
    assert.equal(state().correction.paused, true);
    assert.equal(readPublicationCompletion(request).complete, false);
    assert.match((await finish(author, noReview)).reason ?? '', /no_progress_guard/);
    assert.equal(attempts, 2, '未变原生候选重复续办不能派作者');
    write(root, document, '# 当前业务稿\n\n付款信息按实际原件记录。\n');
    const ready = await finish(author, async (instruction, guard) => {
      assert(!instruction.includes('absent.svg'), '原生修好后不再要求独审关闭已解决的断链');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [] });
    });
    assert.equal(ready.status, 'local', JSON.stringify(ready));
    assert.equal(attempts, 3);
    assert.equal(state().correction, undefined);
    assert(readPublicationCompletion(request).complete);
  }) },
  ...(['wording', 'rename', 'oscillate', 'validator', 'alternating', 'alternating-renamed', 'count-rotation'] as const).map(variant => ({
    name: `机器返修无相关改善有界结束 ${variant}`, run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
      const alternating = variant === 'alternating' || variant === 'alternating-renamed';
      const useValidator = variant === 'validator' || alternating;
      if (useValidator) withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
      const expected = alternating || variant === 'count-rotation' ? 4 : 3;
      let attempts = 0;
      const author: PublicationExecutor = async (instruction, guard) => {
        attempts++;
        if (attempts > expected) return { started: false, ok: false, detail: '旧行为有限试验保险：仍在空派作者' };
        if (attempts > 1) assert.match(instruction, /实际机器差距/);
        const wording = variant === 'oscillate' ? (attempts % 2 ? '甲稿' : '乙稿') : `标题第${attempts}版`;
        const name = variant === 'rename' || variant === 'alternating-renamed' || variant === 'count-rotation' ? `absent-${attempts}` : 'absent';
        const broken = !useValidator || alternating && attempts % 2 === 1;
        const links = variant === 'count-rotation' && attempts % 2 === 1 ? `![付款图](figures/${name}.svg)\n![恢复图](figures/${name}-extra.svg)\n` : `![付款图](figures/${name}.svg)\n`;
        write(root, document, `# ${wording}\n\n${broken ? links : '仍没有正式编号。\n'}`);
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
      };
      const neverReview: PublicationExecutor = async () => assert.fail('有真实机器差距不能送独审');
      const stopped = await finish(author, neverReview);
      assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
      assert.match(stopped.reason ?? '', /no_progress_guard.*仍无改善/);
      assert.equal(attempts, expected);
      const stoppedState = JSON.stringify(state());
      assert.equal(state().correction.paused, true);
      assert.equal(readPublicationCompletion(request).complete, false);
      assert.equal(JSON.stringify(state()), stoppedState, '只读查询不得扣机会或修改暂停态');
      assert.match((await finish(async () => assert.fail('无变化续办不能再派作者'), neverReview)).reason ?? '', /no_progress_guard/);
      assert.equal(attempts, expected);
      const improved = await finish(async (instruction, guard) => {
        attempts++;
        assert.match(instruction, /实际机器差距/);
        write(root, document, '# AC-1 最近使用状态可见。\n');
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
      }, async () => assert.fail('暂停后无新增事实不应发作者或独审'));
      assert.match(improved.reason ?? '', /no_progress_guard/);
      assert.equal(attempts, expected, '只提供不同的作者执行函数不能视为恢复事实');
      write(root, document, '# AC-1 最近使用状态可见。\n');
      const ready = await finish(async (_instruction, guard) => {
        attempts++;
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
      }, async (_instruction, guard) => reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [] }));
      assert.equal(ready.status, 'local', JSON.stringify(ready));
      assert(attempts <= expected + 1);
      assert.equal(state().correction, undefined);
      assert.equal(state().correction_progress, undefined);
      assert(readPublicationCompletion(request).complete);
    }) })),
  { name: '真实程序逐条首次发现新差距而前项确已解决，可超过两轮并清理返修事实', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
    write(root, `doc/extensions/${pluginId}/scripts/validate-story.mjs`, `import {readFileSync} from 'node:fs'; import path from 'node:path';
      export default function(input) {
        const body=readFileSync(path.join(input.project_root,input.document.path),'utf8');
        const checks=['V1','V2','V3','V4'];
        const first=checks.filter(check=>!body.includes(check))[0];
        const findings=first?[{kind:'counterexample',problem:'当前正文实际缺少 '+first,evidence:[input.document.path],close_condition:'正式正文实际包含 '+first}]:[];
        return {status:'success',scope_sha256:input.scope_sha256,validation:{status:findings.length?'findings':'pass',checked:checks,
          applicable_acceptance_ids:input.acceptance.ids,evidence_refs:[input.document.path],findings}};
      }`);
    let attempts = 0;
    const result = await finish(async (instruction, guard) => {
      attempts++;
      assert(attempts <= 5);
      if (attempts > 1) assert(instruction.includes(`当前正文实际缺少 V${attempts - 1}`));
      write(root, document, '# AC-1 最近使用状态可见。\n\n' + Array.from({ length: attempts - 1 }, (_, i) => `V${i + 1}`).join('\n'));
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
    }, async (_instruction, guard) => {
      assert.equal(attempts, 5);
      assert.equal(state().validation.result.validation.status, 'pass');
      assert(state().correction_progress, '通过正式校验但独审尚未通过时仍保留机器返修事实');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [] });
    });
    assert.equal(result.status, 'local', JSON.stringify(result));
    assert.equal(state().correction_progress, undefined);
    assert(readPublicationCompletion(request).complete);
  }) },
  { name: '正式程序反例引入三处缺图引用后逐张补齐实际文件可继续完成', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
    const manifestFile = `doc/extensions/${pluginId}/manifest.yaml`;
    const manifest = YAML.parse(fs.readFileSync(path.join(root, manifestFile), 'utf8'));
    manifest.bindings['story-writing'].write_paths = [{ path: 'AR/figures', match: 'directory', purpose: '本单实际正式图', delivery: 'local' }];
    write(root, manifestFile, YAML.stringify(manifest));
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
    write(root, `doc/extensions/${pluginId}/scripts/validate-story.mjs`, `export default function(input) {
      const findings=input.resources.length<3?[{kind:'counterexample',problem:'本单实际正式配图不足三张',evidence:[input.document.path],close_condition:'补齐三张实际正式图'}]:[];
      return {status:'success',scope_sha256:input.scope_sha256,validation:{status:findings.length?'findings':'pass',checked:['figure-count'],
        applicable_acceptance_ids:input.acceptance.ids,evidence_refs:[input.document.path],findings}};
    }`);
    const figures = `${path.posix.dirname(document)}/figures`;
    const names = ['payment.svg', 'exception.svg', 'state.svg'];
    let attempts = 0;
    const result = await finish(async (instruction, guard) => {
      attempts++;
      assert(attempts <= 5);
      if (attempts === 1) write(root, document, '# AC-1 最近使用状态可见。\n');
      else if (attempts === 2) {
        assert.match(instruction, /实际正式配图不足三张/);
        assert.equal(state().correction_progress.native_best.described, 0);
        write(root, document, '# AC-1 最近使用状态可见。\n\n' + names.map(name => `![实图](figures/${name})`).join('\n'));
      } else {
        assert.equal(state().correction.findings.length, 6 - attempts);
        assert.match(instruction, new RegExp(names[attempts - 3].replace('.', '\\.')));
        write(root, `${figures}/${names[attempts - 3]}`, `<svg xmlns="http://www.w3.org/2000/svg"><text y="20">${names[attempts - 3]}</text></svg>`);
      }
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard,
        { status: 'ready', resources: names.slice(0, Math.max(0, attempts - 2)).map(name => `${figures}/${name}`) });
    }, async (_instruction, guard) => {
      assert.equal(attempts, 5);
      assert.deepEqual(state().draft.resources.map((resource: { path: string }) => path.posix.basename(resource.path)).sort(), [...names].sort());
      assert.equal(state().validation.result.validation.status, 'pass');
      const body = fs.readFileSync(path.join(root, document), 'utf8');
      const observations = names.map(name => {
        const subject = `${figures}/${name}`;
        assert(body.includes(`![实图](figures/${name})`));
        assert.equal(fs.readFileSync(path.join(root, subject), 'utf8'), `<svg xmlns="http://www.w3.org/2000/svg"><text y="20">${name}</text></svg>`);
        return { subject, basis: 'source', evidence: [subject], finding: `最终 SVG 实际文本为 ${name}，与正文的当前配图引用相符；未实看显示。` };
      });
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [], observations });
    });
    assert.equal(result.status, 'local', `attempts=${attempts}, result=${JSON.stringify(result)}`);
    assert.equal(attempts, 5);
    assert.equal(state().correction_progress, undefined);
    assert(readPublicationCompletion(request).complete);
  }) },
  ...([false, true] as const).map(fromValidation => ({
    name: `新增实际图逐项补编辑源关系不会被历史零义务误停 ${fromValidation ? 'validator' : 'native'}`, run: () => withReviewPublication(!fromValidation, false, async ({ root, request, runtimeDir, document, state, finish }) => {
      if (fromValidation) {
        const manifestFile = `doc/extensions/${pluginId}/manifest.yaml`;
        const manifest = YAML.parse(fs.readFileSync(path.join(root, manifestFile), 'utf8'));
        manifest.bindings['story-writing'].write_paths = [
          { path: 'AR/figures', match: 'directory', purpose: '实际正式图', delivery: 'local', editor_source_required: true },
          { path: 'AR/story-src/figures', match: 'directory', purpose: '图编辑源', delivery: 'production' },
          { path: 'AR/story-src/views', match: 'directory', purpose: '实际查看件', delivery: 'production' },
        ];
        write(root, manifestFile, YAML.stringify(manifest));
        withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
        write(root, `doc/extensions/${pluginId}/scripts/validate-story.mjs`, `export default function(input) {
          const findings=input.resources.length<3?[{kind:'counterexample',problem:'本单实际正式配图不足三张',evidence:[input.document.path],close_condition:'补齐三张实际正式图'}]:[];
          return {status:'success',scope_sha256:input.scope_sha256,validation:{status:findings.length?'findings':'pass',checked:['figure-count'],
            applicable_acceptance_ids:input.acceptance.ids,evidence_refs:[input.document.path],findings}};
        }`);
      }
      let attempts = 0;
      const fullBody = figureBody + '\n![状态图](figures/state.svg)\n';
      const result = await finish(async (instruction, guard) => {
        attempts++;
        assert(attempts <= 5);
        if (attempts === 1) {
          write(root, document, fromValidation ? '# AC-1 最近使用状态可见。\n' : fullBody);
          return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
        }
        if (attempts === 2) {
          assert.match(instruction, fromValidation ? /实际正式配图不足三张/ : /实际正式资源缺失|必需成果资源缺失/);
          for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
          write(root, document, fullBody);
        } else {
          assert.match(instruction, /缺少真实编辑源关系/);
          assert.equal(state().correction_progress.collector.filter((item: { kind: string }) => item.kind === 'missing_editor_source').length, 6 - attempts);
        }
        const ready = { ...figureReady(document), resources: figureNames.map(name => figurePaths(document, name).resource) };
        ready.editor_sources = ready.editor_sources.slice(0, attempts - 2);
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, ready);
      }, async (_instruction, guard) => {
        assert.equal(attempts, 5);
        assert.equal(state().draft.editor_sources.length, 3);
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, renderedFixtureReview(root, document, guard.imageInputs));
      });
      assert.equal(result.status, 'local', JSON.stringify(result));
      assert.equal(attempts, 5);
      assert.equal(state().correction_progress, undefined);
      assert(readPublicationCompletion(request).complete);
    }) })),
  ...(['stable-gap', 'same-id-gap', 'new-unidentified-gap', 'stable-identified-gap', 'additional-same-check-gap'] as const).map(variant => ({
    name: `专业程序明确编号反例与实际缺证分开判断改善 ${variant}`, run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
      const ids = ['AC-1', 'AC-2', 'AC-3'];
      const prepared = prepareDesignRequest({ ...request, readonly: true });
      const { blueprint, update } = writeCompactDesign(root, prepared, request.blueprintId);
      const node = blueprint.design_views[0].nodes[0];
      node.verification_refs = ids;
      const template = node.acceptance.criteria[0];
      node.acceptance.criteria = ids.map(id => ({ ...template, id, description: `实际核实状态 ${id}`, expected_result: `状态 ${id} 可见`, ut_focus: `状态 ${id}` }));
      update();
      prepareCanonicalBlueprintSource(root, request.blueprintId, { requestIntake: prepared.intake, requestSourceItems: prepared.currentScopeItems, requestExternalSource: true }, { requestFile: prepared.requestFile });
      assert.deepEqual(bindDesignRequestBlueprint(request)?.acceptance_ids, ids);
      withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
      const dependency = `doc/extensions/${pluginId}/rules/checks.md`;
      write(root, `doc/extensions/${pluginId}/scripts/validate-story.mjs`, `import {readFileSync} from 'node:fs'; import path from 'node:path';
        export default function(input) {
          const body=readFileSync(path.join(input.project_root,input.document.path),'utf8');
          const rule=input.validation_inputs.find(item=>item.path.endsWith('/rules/checks.md'));
          const rules=readFileSync(path.join(input.project_root,rule.path),'utf8');
          const mode='${variant}';
          const findings=input.acceptance.ids.flatMap(id=>{
            if(mode==='same-id-gap' && id==='AC-1' && body.includes('AC-1 待证')) return [{kind:'missing_evidence',problem:'正式 AC-1 仍缺有效证明',evidence:[rule.path],close_condition:'提供 AC-1 实际证明'}];
            if(mode==='additional-same-check-gap' && id==='AC-1') return [body.includes('coverage 待证')
              ? {kind:'missing_evidence',problem:'coverage：首项仍缺证明',evidence:[rule.path],close_condition:'coverage：取得该项实际证明'}
              : {kind:'counterexample',problem:'coverage：首项实际差距',evidence:[input.document.path],close_condition:'coverage：正式正文实际满足覆盖条件'}];
            if(body.includes('已满足 '+id)) return [];
            const prefix=mode==='stable-identified-gap'?'coverage：':'';
            return [{kind:'counterexample',problem:prefix+'实际末稿未满足 '+id,evidence:[input.document.path],close_condition:prefix+'正式正文实际满足 '+id}];
          });
          if((mode==='stable-gap' || mode==='stable-identified-gap' || mode==='additional-same-check-gap' || mode==='new-unidentified-gap' && body.includes('新增缺证')) && !rules.includes('本次独立专业证据已取得')) {
            const prefix=mode==='stable-identified-gap'||mode==='additional-same-check-gap'?'coverage：':'';
            findings.push({kind:'missing_evidence',problem:prefix+'本轮独立专业证据尚缺',evidence:[rule.path],close_condition:prefix+'提供当前实际专业证明'});
          }
          return {status:'success',scope_sha256:input.scope_sha256,validation:{status:findings.length?'findings':'pass',checked:['coverage','evidence-check'],
            applicable_acceptance_ids:input.acceptance.ids,evidence_refs:[input.document.path,rule.path],findings}};
        }`);
      let attempts = 0;
      const stableGap = variant === 'stable-gap' || variant === 'stable-identified-gap';
      const author: PublicationExecutor = async (_instruction, guard) => {
        attempts++;
        assert(attempts <= (stableGap ? 4 : 3), '不得无限派发');
        let body = `# 标题稿 ${attempts}\n\n`;
        if (stableGap) body += ids.slice(0, attempts - 1).map(id => '已满足 ' + id).join('\n');
        else if (attempts > 1) body += variant === 'same-id-gap' ? 'AC-1 待证' : variant === 'additional-same-check-gap' ? 'coverage 待证' : '已满足 AC-1\n新增缺证';
        write(root, document, body);
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
      };
      const noReview: PublicationExecutor = async () => assert.fail('真实机器反例或缺证未解除不得送独审');
      const stopped = await finish(author, noReview);
      assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
      if (!stableGap) {
        assert.match(stopped.reason ?? '', /no_progress_guard/);
        assert.equal(attempts, 3);
        assert.equal(state().correction.paused, true);
        if (variant === 'additional-same-check-gap') {
          const missing = state().validation.result.validation.findings.filter((finding: { kind: string }) => finding.kind === 'missing_evidence');
          assert.equal(missing.length, 2);
          assert(missing.every((finding: { problem: string }) => finding.problem.includes('coverage')));
        }
        assert(!readPublicationCompletion(request).complete);
        return;
      }
      assert.equal(attempts, 4, '始终存在的无关缺证不能阻断逐项修正已确认反例');
      assert.deepEqual(stopped.findings?.map(finding => finding.kind), ['missing_evidence']);
      assert.equal(state().correction, undefined);
      assert.equal(readPublicationCompletion(request).complete, false);
      assert.deepEqual(readPublicationCompletion(request).result?.findings?.map(finding => finding.kind), ['missing_evidence']);
      fs.appendFileSync(path.join(root, dependency), '\n本次独立专业证据已取得。\n');
      const ready = await finish(async () => assert.fail('补独立证据不得重派作者'),
        async (_instruction, guard) => reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [] }));
      assert.equal(ready.status, 'local', JSON.stringify(ready));
      assert.equal(state().correction_progress, undefined);
      assert(readPublicationCompletion(request).complete);
    }) })),
  { name: '同数量断链但缺失的实际正式文件逐项补齐有可核新增成果，可超过两次处理', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
    const manifestFile = `doc/extensions/${pluginId}/manifest.yaml`;
    const manifest = YAML.parse(fs.readFileSync(path.join(root, manifestFile), 'utf8'));
    manifest.bindings['story-writing'].write_paths = [{ path: 'AR/figures', match: 'directory', purpose: '获准实际正式图', delivery: 'local' }];
    write(root, manifestFile, YAML.stringify(manifest));
    const figures = `${path.posix.dirname(document)}/figures`;
    let attempts = 0;
    const result = await finish(async (instruction, guard) => {
      attempts++;
      assert(attempts <= 5);
      if (attempts > 1) {
        assert(instruction.includes(`figures/part-${attempts - 1}.svg`));
        assert.equal(state().correction.findings.length, 1);
        write(root, `${figures}/part-${attempts - 1}.svg`, `<svg xmlns="http://www.w3.org/2000/svg"><text y="20">Part ${attempts - 1}</text></svg>`);
      }
      const links = Array.from({ length: Math.min(attempts, 4) }, (_, i) => `![实图${i + 1}](figures/part-${i + 1}.svg)`).join('\n');
      write(root, document, `# AC-1 最近使用状态可见。\n\n${links}\n`);
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard,
        { status: 'ready', resources: Array.from({ length: attempts - 1 }, (_, at) => `${figures}/part-${at + 1}.svg`) });
    }, async (_instruction, guard) => {
      assert.equal(attempts, 5);
      assert.equal(state().draft.resources.length, 4);
      assert(state().correction_progress, '收件合格时仍须等本单实际独审才清理纠错事实');
      const observations = Array.from({ length: 4 }, (_, at) => {
        const subject = `${figures}/part-${at + 1}.svg`;
        assert.equal(fs.readFileSync(path.join(root, subject), 'utf8'), `<svg xmlns="http://www.w3.org/2000/svg"><text y="20">Part ${at + 1}</text></svg>`);
        return { subject, basis: 'source', evidence: [subject], finding: `最终 SVG 实际文本为 Part ${at + 1}，对应正文第 ${at + 1} 个资源；未实看显示。` };
      });
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [], observations });
    });
    assert.equal(result.status, 'local', JSON.stringify(result));
    assert.equal(attempts, 5);
    assert.equal(state().correction_progress, undefined);
    assert(readPublicationCompletion(request).complete);
  }) },
  { name: '同一正式程序差距的关闭文案与实际证据文件轮换不能刷新纠错机会', run: () => withReviewPublication(true, false, async ({ root, request, runtimeDir, document, state, finish }) => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
    write(root, `doc/extensions/${pluginId}/scripts/validate-story.mjs`, `import {readFileSync} from 'node:fs'; import path from 'node:path';
      export default function(input) {
        const body=readFileSync(path.join(input.project_root,input.document.path),'utf8');
        const target=/bad-target-([0-9]+)/.exec(body);
        const evidence=target?input.resources[(Number(target[1])-1)%input.resources.length].path:input.document.path;
        const findings=target?[{kind:'counterexample',problem:'图片编号须与当前引用相符',evidence:[evidence],close_condition:'更正当前坏目标 '+target[0]+' 后核与引用相符'}]:[];
        return {status:'success',scope_sha256:input.scope_sha256,validation:{status:findings.length?'findings':'pass',checked:['reference-number-consistency'],
          applicable_acceptance_ids:input.acceptance.ids,evidence_refs:[evidence],findings}};
      }`);
    let attempts = 0;
    const result = await finish(async (_instruction, guard) => {
      attempts++;
      if (attempts > 3) return { started: false, ok: false, detail: '旧行为有限试验保险：证据轮换仍在空派作者' };
      if (attempts === 1) for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
      write(root, document, `# AC-1 最近使用状态可见。\n\n当前错误引用目标 bad-target-${attempts}\n`);
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, figureReady(document));
    }, async () => assert.fail('程序反例未解决不得送独审'));
    assert.equal(result.status, 'waiting');
    assert.match(result.reason ?? '', /no_progress_guard.*仍无改善/);
    assert.equal(attempts, 3);
    assert.equal(state().correction.paused, true);
    assert.match(state().correction.findings[0].close_condition, /bad-target-3/);
    assert.equal(readPublicationCompletion(request).complete, false);
    write(root, document, '# AC-1 最近使用状态可见。\n');
    assert.equal((await finish(async (_instruction, guard) => reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, ++attempts, guard, figureReady(document)),
      async (_instruction, guard) => reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, renderedFixtureReview(root, document, guard.imageInputs)))).status, 'local');
    assert.equal(state().correction_progress, undefined);
  }) },
  ...(['duplicate', 'missing-target', 'undeclared-target', 'outside-source', 'absolute-source'] as const).map(variant => ({
    name: `正式图编辑关系真实收件分类与续办 ${variant}`, run: () => withReviewPublication(true, false, async ({ root, request, runtimeDir, document, source, state, finish }) => {
      const payment = figurePaths(document, 'payment');
      const optionalFigure = `${path.posix.dirname(document)}/figures/optional.svg`;
      if (variant === 'missing-target') {
        const manifestFile = `doc/extensions/${pluginId}/manifest.yaml`;
        const manifest = YAML.parse(fs.readFileSync(path.join(root, manifestFile), 'utf8'));
        manifest.bindings['story-writing-figures'].write_paths.push({ path: 'AR/figures/optional.svg', match: 'exact', purpose: '可选成果',
          delivery: 'local', required: false, editor_source_required: true });
        write(root, manifestFile, YAML.stringify(manifest));
      }
      let attempts = 0;
      const fixable = variant === 'duplicate' || variant === 'missing-target';
      const target = variant === 'missing-target' ? optionalFigure : payment.resource;
      const close = variant === 'duplicate' ? /仅交回唯一真实编辑源关系/ : /补齐并列出已声明的实际正式资源.*或移除不适用的交回关系/;
      let reviewed = 0;
      const result = await finish(async (instruction, guard) => {
        attempts++;
        const reply = figureReady(document);
        if (attempts === 1) {
          write(root, document, figureBody);
          for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
          reply.editor_sources.push({ resource: variant === 'undeclared-target' ? 'doc/unowned-story-figure.svg' : target,
            source: variant === 'outside-source' ? source : variant === 'absolute-source' ? path.resolve(root, payment.source) : payment.source });
        } else {
          assert(fixable, '越权或无效路径关系不能转成原作者自动修稿');
          assert.equal(attempts, 2);
          assert(instruction.includes(target));
          assert.match(instruction, close);
          assert.equal(guard.resumeInvocationId, 'design-publication-author-fixture-1');
          assert.equal(state().draft, undefined);
          assert.equal(state().correction.source, 'collector');
          assert(state().correction.findings[0].evidence.includes(target));
        }
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, reply);
      }, async (_instruction, guard) => {
        assert(fixable, '声明或权限不符的交回不得送独审');
        assert.equal(attempts, 2);
        reviewed++;
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reviewed, guard, renderedFixtureReview(root, document, guard.imageInputs));
      });
      if (fixable) {
        assert.equal(result.status, 'local', JSON.stringify(result));
        assert.equal(attempts, 2);
        assert.equal(reviewed, 1);
        assert.equal(state().draft.editor_sources.length, 3);
        assert.equal(state().correction, undefined);
        assert(readPublicationCompletion(request).complete);
      } else {
        assert.equal(result.status, 'waiting', JSON.stringify(result));
        assert.equal(attempts, 1);
        assert.equal(reviewed, 0);
        assert.equal(state().draft, undefined);
        assert.equal(state().correction, undefined);
        assert(!readPublicationCompletion(request).complete);
      }
    }) })),
  ...(['first-draft', 'after-review', 'undeclared', 'missing-production', 'outside-editor-source'] as const).map(variant => ({
    name: `制作件误列正式成果的真实收件分类及原作者续办 ${variant}`, run: () => withReviewPublication(true, true, async ({ root, request, runtimeDir, document, source, state, ticket, finish }) => {
      const figures = figureNames.map(name => figurePaths(document, name));
      const formal = figures.map(figure => figure.resource);
      const production = figures.flatMap(figure => [figure.source, figure.view]);
      const missing = `${path.posix.dirname(document)}/story-src/views/absent.png`;
      const afterReview = variant === 'after-review';
      const fixable = variant === 'first-draft' || afterReview;
      const wrongAt = afterReview ? 2 : 1;
      const reviewProblem = '付款处理图仍允许再次付款';
      const actualHashes = () => [document, ...formal, ...production].map(file => createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'));
      let beforeCorrection: string[] = [];
      let attempts = 0;
      let reviews = 0;
      const result = await finish(async (instruction, guard) => {
        attempts++;
        if (attempts === 1) {
          write(root, document, figureBody);
          for (const name of figureNames) renderFigure(root, figurePaths(document, name), afterReview && name === 'payment' ? ['PAID', 'PAY AGAIN', 'DONE'] : correctSteps[name]);
        } else if (afterReview && attempts === 2) {
          assert(instruction.includes(reviewProblem));
          renderFigure(root, figures[0], correctSteps.payment);
        }
        const reply = { ...figureReady(document), resources: [...formal] };
        if (attempts === wrongAt) {
          beforeCorrection = actualHashes();
          reply.resources.push(...production);
          if (variant === 'undeclared') reply.resources.push(source);
          if (variant === 'missing-production') reply.resources.push(missing);
          if (variant === 'outside-editor-source') reply.editor_sources[0].source = source;
        } else if (attempts === wrongAt + 1) {
          assert(fixable, '批外或未实际存在的制作件不能转成自动修稿');
          assert.equal(guard.resumeInvocationId, `design-publication-author-fixture-${wrongAt}`);
          assert.match(instruction, /制作件错列为正式成果/);
          for (const file of production) assert(instruction.includes(file), `一次实际反馈遗漏制作件 ${file}`);
          assert.match(instruction, /resources.*正式成果.*editor_sources.*view_paths/);
          assert.deepEqual(actualHashes(), beforeCorrection, '只纠正 ready 分类前，原正确实物须保留');
          assert(!fs.existsSync(ticket), '未签收误分类稿不能归档');
          assert.equal(state().correction.source, 'collector');
          assert.equal(state().correction.findings.length, 1);
          assert(production.every(file => state().correction.findings[0].evidence.includes(file)));
          if (afterReview) {
            assert(instruction.includes(reviewProblem), '制作件分类反馈不能吞掉前次独审反例');
            assert.notEqual(state().draft.resources.find((file: { path: string }) => file.path === formal[0]).sha256, beforeCorrection[1]);
          } else assert.equal(state().draft, undefined, '首次错误分类不能产生有效稿件');
        }
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, reply);
      }, async (instruction, guard) => {
        reviews++;
        if (afterReview && reviews === 1) {
          assert.equal(attempts, 1);
          assert.match(fs.readFileSync(path.join(root, formal[0]), 'utf8'), /PAY AGAIN/);
          return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reviews, guard, { status: 'needs_owner', findings: [{
            kind: 'counterexample', problem: reviewProblem, evidence: [formal[0]], close_condition: '实际付款处理图只恢复原交易，不得再次付款。' }] });
        }
        assert(fixable);
        assert.equal(attempts, wrongAt + 1, '作者纠正实际分类前不能送独审');
        assert.deepEqual(actualHashes(), beforeCorrection);
        if (afterReview) assert(instruction.includes(reviewProblem));
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reviews, guard, renderedFixtureReview(root, document, guard.imageInputs));
      });
      if (fixable) {
        assert.equal(result.status, 'archived', JSON.stringify(result));
        assert.equal(attempts, wrongAt + 1, '六件制作件错误应一次反馈且只需纠正交回关系');
        assert.equal(reviews, afterReview ? 2 : 1);
        assert.deepEqual(actualHashes(), beforeCorrection);
        assert.deepEqual(state().draft.resources.map((file: { path: string }) => file.path).sort(), [...formal].sort());
        assert.deepEqual(state().draft.editor_sources.map((item: { source: string }) => item.source).sort(), figures.map(figure => figure.source).sort());
        assert.deepEqual(state().draft.view_paths, figures.map(figure => figure.view).sort());
        assert.deepEqual(state().success.payload.attachments.map((file: { path: string }) => file.path).sort(), formal.slice(0, 2).sort());
        assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
        assert.equal(state().correction, undefined);
        assert(readPublicationCompletion(request).complete);
      } else {
        assert.equal(result.status, 'waiting', JSON.stringify(result));
        assert(result.reason?.includes(variant === 'missing-production' ? missing : source));
        assert.equal(attempts, 1);
        assert.equal(reviews, 0);
        assert.equal(state().draft, undefined);
        assert.equal(state().correction, undefined);
        assert(!fs.existsSync(ticket));
      }
    }) })),
  { name: '专业规则实际误判经原责任方订正后保留正确稿，检查依赖换版只重核正式检查', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
    const script = `doc/extensions/${pluginId}/scripts/validate-story.mjs`;
    const dependency = `doc/extensions/${pluginId}/rules/checks.md`;
    const original = fs.readFileSync(path.join(root, script), 'utf8');
    write(root, script, `export default function(input) { return {status:'success', scope_sha256:input.scope_sha256, validation:{
      status:'findings', checked:['fixture-rule'], applicable_acceptance_ids:input.acceptance.ids,
      evidence_refs:[input.document.path], findings:[{kind:'counterexample',problem:'错误规则把已有 AC-1 判为漏项',evidence:[input.document.path],close_condition:'核正 AC-1 检查逻辑'}]}}; }`);
    const body = '# 当前业务稿\n\n**AC-1** 最近使用状态可见。\n';
    let attempts = 0;
    const author: PublicationExecutor = async (instruction, guard) => {
      attempts++;
      if (attempts === 1) write(root, document, body);
      else {
        assert.match(instruction, /validator/);
        assert.match(instruction, /错误规则把已有 AC-1 判为漏项/);
        assert.equal(fs.readFileSync(path.join(root, document), 'utf8'), body);
        assert.equal(state().validation.result.validation.status, 'findings');
      }
      if (attempts === 2) return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'needs_owner', findings: [{
        kind: 'counterexample', problem: '实际正文已包含 AC-1，正式校验逻辑误判。', evidence: [document, script], close_condition: '修正已采用校验程序并对当前正确稿复验。' }] });
      if (attempts === 3) assert.match(instruction, /已修正实际检查程序/);
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
    };
    const verify: PublicationExecutor = async (_instruction, guard) => {
      assert.equal(state().validation.result.validation.status, 'pass');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [] });
    };
    const owner = await finish(author, async () => assert.fail('程序发现差距未关闭前不得送独审'));
    assert.equal(owner.status, 'needs_owner', JSON.stringify(owner));
    assert.equal(attempts, 2);
    assert.equal(readPublicationFeedback(request)?.role, 'author');
    write(root, script, original);
    const ready = await finish(author, verify, { feedback_invoke_id: owner.feedback_invoke_id!, explanation: '已修正实际检查程序', evidence_refs: [script] });
    assert.equal(ready.status, 'local', JSON.stringify(ready));
    assert.equal(attempts, 3);
    assert.equal(fs.readFileSync(path.join(root, document), 'utf8'), body);
    assert(readPublicationCompletion(request).complete);
    const oldValidation = state().validation.result.scope_sha256;
    const oldReview = state().review.scope_sha256;
    fs.appendFileSync(path.join(root, dependency), '\n检查依据说明：当前编号范围仍相同。\n');
    assert(!readPublicationCompletion(request).complete, '正式校验依赖变化必须使旧结果失效');
    assert.equal((await finish(async () => assert.fail('只改检查依赖不能重派作者'), async () => assert.fail('只改检查依赖不失效原独审'))).status, 'local');
    assert.notEqual(state().validation.result.scope_sha256, oldValidation);
    assert.equal(state().review.scope_sha256, oldReview);
    assert(readPublicationCompletion(request).complete);
  }) },
  { name: '当前专业缺证替代旧程序反例且保留实际独审反例，补证后同版继续', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, state, finish }) => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding: 'story-validation' }));
    const script = `doc/extensions/${pluginId}/scripts/validate-story.mjs`;
    const dependency = `doc/extensions/${pluginId}/rules/checks.md`;
    write(root, script, `import {readFileSync} from 'node:fs'; import path from 'node:path';
      export default function(input) {
        const text = readFileSync(path.join(input.project_root, input.document.path), 'utf8');
        const rule = input.validation_inputs.find(item => item.path.endsWith('/rules/checks.md'));
        const rules = readFileSync(path.join(input.project_root, rule.path), 'utf8');
        const findings = !text.includes('AC-1') ? [{kind:'counterexample',problem:'末版实际缺 AC-1 标记',evidence:[input.document.path],close_condition:'补回正式 AC-1'}]
          : text.includes('规则附件的状态记录') && !rules.includes('本次状态记录已补齐')
            ? [{kind:'missing_evidence',problem:'当前规则附件尚缺状态记录',evidence:[rule.path],close_condition:'提供本次实际状态记录'}] : [];
        return {status:'success', scope_sha256:input.scope_sha256, validation:{status:findings.length?'findings':'pass',
          checked:['fixture-check'], applicable_acceptance_ids:input.acceptance.ids, evidence_refs:[input.document.path,rule.path],findings}};
      }`);
    const earlierBusinessProblem = '实际整稿错误隐藏最近使用状态';
    const oldMachineProblem = '末版实际缺 AC-1 标记';
    const currentGap = '当前规则附件尚缺状态记录';
    let attempts = 0;
    let reviews = 0;
    const author: PublicationExecutor = async (instruction, guard) => {
      attempts++;
      if (attempts === 1) write(root, document, '# AC-1 隐藏最近使用状态。\n');
      else if (attempts === 2) {
        assert(instruction.includes(earlierBusinessProblem));
        write(root, document, '# 最近使用状态可见。\n');
      } else {
        assert.equal(attempts, 3);
        assert(instruction.includes(earlierBusinessProblem));
        assert(instruction.includes(oldMachineProblem));
        write(root, document, '# AC-1 最近使用状态可见。\n\n说明：本轮使用规则附件的状态记录。\n');
      }
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, attempts, guard, { status: 'ready' });
    };
    const verifier: PublicationExecutor = async (instruction, guard) => {
      reviews++;
      if (reviews === 1) return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reviews, guard, { status: 'needs_owner', findings: [{
        kind: 'counterexample', problem: earlierBusinessProblem, evidence: [document], close_condition: '据正式 AC-1 表达最近使用状态可见' }] });
      assert.equal(reviews, 2);
      assert(instruction.includes(earlierBusinessProblem), '未关闭的原独立反例须进入真实复验');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reviews, guard, { status: 'ready', findings: [] });
    };
    const missing = await finish(author, verifier);
    assert.equal(missing.status, 'waiting', JSON.stringify(missing));
    assert.deepEqual(missing.findings?.map(finding => finding.problem), [currentGap]);
    assert.equal(attempts, 3);
    assert.equal(reviews, 1);
    assert.equal(state().correction, undefined, '当前真实缺证不能继续保留已过期的机器修稿反例');
    assert.equal(state().feedback.findings[0].problem, earlierBusinessProblem);
    const projection = readPublicationCompletion(request);
    assert.equal(projection.complete, false);
    assert.deepEqual(projection.result?.findings?.map(finding => finding.problem), [earlierBusinessProblem, currentGap]);
    const noAuthor: PublicationExecutor = async () => assert.fail('程序缺证不能重派作者');
    assert.deepEqual((await finish(noAuthor, async () => assert.fail('程序缺证不能提前独审'))).findings?.map(finding => finding.problem), [currentGap]);
    fs.appendFileSync(path.join(root, dependency), '\n本次状态记录已补齐。\n');
    assert.equal((await finish(noAuthor, verifier)).status, 'local');
    assert.equal(attempts, 3);
    assert.equal(reviews, 2);
    assert(readPublicationCompletion(request).complete);
  }) },
  { name: '同一独审反例无实物或新事实变化有界暂停，不循环空派作者与读者', run: () => withReviewPublication(false, true, async ({ root, request, runtimeDir, document, source, finish, ticket }) => {
    let writes = 0, reads = 0;
    const finding = { kind: 'counterexample', problem: '当前业务稿仍无业务结果。', evidence: [source, document], close_condition: '实际说明业务结果。' };
    const author: PublicationExecutor = async (_instruction, guard) => {
      writes++;
      assert(writes < 4, '不能重复空派作者');
      write(root, document, '# 标题\n');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, writes, guard, { status: 'ready' });
    };
    const verifier: PublicationExecutor = async (_instruction, guard) => {
      reads++;
      assert(reads < 3, '不能重复独立审读同一问题');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'needs_owner', findings: [finding] });
    };
    const stopped = await finish(author, verifier);
    assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
    assert.match(stopped.reason ?? '', /no_progress_guard/);
    assert.equal(writes, 2); assert.equal(reads, 1);
    assert.equal((await finish(async () => assert.fail('无新事实不空派作者'), async () => assert.fail('已有同版反例不再空审'))).status, 'waiting');
    assert.equal(readPublicationCompletion(request).complete, false);
    assert(!fs.existsSync(ticket));
  }) },
  { name: '作者已收到同一有据解释仍报告相同问题时暂停，避免重复退原责任方', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, source, finish }) => {
    let calls = 0;
    const finding = { kind: 'counterexample', problem: '恢复规则仍需查明。', evidence: [source], close_condition: '补实际接口事实。' };
    const author: PublicationExecutor = async (_instruction, guard) => {
      calls++;
      assert(calls < 3);
      write(root, document, '# 部分稿\n');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, calls, guard, { status: 'needs_owner', findings: [finding] });
    };
    const verifier: PublicationExecutor = async () => assert.fail('未成稿不审读');
    const first = await finish(author, verifier);
    assert.equal(first.status, 'needs_owner');
    const evidence = 'src/known-clarification.json';
    write(root, evidence, '{"recover":"query"}');
    const response = { feedback_invoke_id: first.feedback_invoke_id!, explanation: '已经核实原交易号查询接口。', evidence_refs: [evidence] };
    const stopped = await finish(author, verifier, response);
    assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
    assert.match(stopped.reason ?? '', /no_progress_guard/);
    assert.equal(readPublicationFeedback(request), undefined);
    assert.equal(readPublicationFeedback(request, { includeAnswered: true }), undefined);
    assert.equal((await finish(async () => assert.fail('相同处理意见不重复派发'), verifier)).status, 'waiting');
    assert.equal(calls, 2);
    await assert.rejects(() => submitPublicationResponse(request, { ...response, feedback_invoke_id: stopped.feedback_invoke_id! }), /尚无新增事实/);
  }) },
  { name: '独审标题稿实际反例回原作者，整稿同版复验通过前不归档', run: () => withReviewPublication(false, true, async ({ root, request, runtimeDir, document, source, state, ticket, finish }) => {
    let writes = 0, reads = 0;
    const problem = '正文只有标题，未说明原始需求的实际处理与可见结果。';
    const author: PublicationExecutor = async (instruction, guard) => {
      writes++;
      assert(!fs.existsSync(ticket));
      if (writes === 1) write(root, document, '# 标题稿\n');
      else {
        assert.match(instruction, /正文只有标题/);
        assert.equal(guard.resumeInvocationId, `${DESIGN_PUBLICATION_AUTHOR}-fixture-1`);
        write(root, document, '# 功能处理\n\n按来源完成钱包入口处理并核对用户可见结果。\n');
      }
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, writes, guard, { status: 'ready' });
    };
    const verifier: PublicationExecutor = async (instruction, guard) => {
      reads++;
      assert.equal(guard.resolution.executionRole, 'verifier');
      assert.deepEqual(guard.resolution.domains, []);
      assert.equal(guard.extensionTools, undefined);
      assert(guard.resolution.immutableInputPaths?.includes(document));
      assert(instruction.includes(source));
      const actual = fs.readFileSync(path.resolve(root, document), 'utf8');
      if (reads === 1) {
        assert(!fs.existsSync(ticket));
        assert.equal(actual, '# 标题稿\n');
        assert.equal(readPublicationCompletion(request).complete, false);
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'needs_owner', findings: [{ kind: 'counterexample', problem, evidence: [source, document], close_condition: '当前稿件须说明实际业务结果。' }] });
      }
      assert.match(actual, /用户可见结果/);
      assert.equal(guard.resumeInvocationId, `${DESIGN_PUBLICATION_VERIFIER}-fixture-${reads - 1}`);
      if (reads === 2) assert(!fs.existsSync(ticket));
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'ready', findings: [] });
    };
    const result = await finish(author, verifier);
    assert.equal(result.status, 'archived', JSON.stringify(result));
    assert.equal(writes, 2); assert.equal(reads, 2);
    assert.equal(state().review.verdict.status, 'ready');
    assert.equal(state().feedback.closed, true);
    assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
    assert.equal(readPublicationCompletion(request).complete, true);
    assert.equal((await finish(async () => assert.fail('同版无需写稿'), async () => assert.fail('同版无需审读'))).status, 'archived');
    fs.rmSync(path.resolve(root, state().review.report_ref), { force: true });
    assert.equal(readPublicationCompletion(request).complete, false);
    assert.equal((await finish(async () => assert.fail('独立报告缺失不要求重写稿件'), verifier)).receipt, result.receipt);
    assert.equal(reads, 3);
    assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
  }) },
  ...(['source', 'derived'] as const).map(changed => ({ name: `独审实际错误图返同作者、修图复看正确版 ${changed}`, run: () => withReviewPublication(true, true, async ({ root, request, runtimeDir, document, source, state, ticket, finish }) => {
    const payment = figurePaths(document, 'payment');
    let writes = 0, reads = 0;
    let originalBody: Buffer | undefined, originalSource: Buffer | undefined, originalView: Buffer | undefined;
    let acceptedObservations: ReturnType<typeof renderedFixtureReview>['observations'] | undefined;
    const author: PublicationExecutor = async (instruction, guard) => {
      writes++;
      if (writes === 1) {
        write(root, document, figureBody);
        for (const name of ['exception', 'state'] as const) renderFigure(root, figurePaths(document, name), correctSteps[name]);
        if (changed === 'source') renderFigure(root, payment, ['PAY AGAIN', 'DONE']);
        else {
          write(root, payment.source, JSON.stringify({ steps: correctSteps.payment }));
          renderFigure(root, { ...payment, source: `${path.posix.dirname(payment.source)}/wrong-cache.json` }, ['PAY AGAIN', 'DONE']);
        }
        originalBody = fs.readFileSync(path.join(root, document));
        originalSource = fs.readFileSync(path.join(root, payment.source));
        originalView = fs.readFileSync(path.join(root, payment.view));
      } else {
        assert.match(instruction, /实际付款图再次付款/);
        if (changed === 'source') renderFigure(root, payment, correctSteps.payment);
        else renderFigure(root, payment);
        assert(fs.readFileSync(path.join(root, document)).equals(originalBody!));
        if (changed === 'derived') assert(fs.readFileSync(path.join(root, payment.source)).equals(originalSource!));
      }
      const ready = figureReady(document);
      const reply = writes === 2
        ? `修正已完成并核实：\n\n- 已核对实际图源。\n- 已重新生成并查看对应实物。\n\n${changed === 'source' ? `\`\`\`json\n${JSON.stringify(ready, null, 2)}\n\`\`\`` : JSON.stringify(ready)}`
        : ready;
      const outcome = reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, writes, guard, reply);
      if (writes === 2) assert(reusablePublicationHandback(outcome, { ...guard, pre: outcome.postSnapshot }));
      return outcome;
    };
    const verifier: PublicationExecutor = async (_instruction, guard) => {
      reads++;
      assert(!fs.existsSync(ticket));
      assert.equal(guard.resolution.executionRole, 'verifier');
      assert(guard.resolution.immutableInputPaths?.includes(payment.resource));
      assert(guard.resolution.immutableInputPaths?.includes(payment.source));
      assert(guard.imageInputs?.some(ref => ref.path === payment.view && ref.sha256 === createHash('sha256').update(fs.readFileSync(path.join(root, payment.view))).digest('hex')));
      const actualSvg = fs.readFileSync(path.join(root, payment.resource), 'utf8');
      if (reads === 1) {
        assert.match(actualSvg, /PAY AGAIN/);
        const verdict = { status: 'needs_owner', findings: [{ kind: 'counterexample', problem: '实际付款图再次付款，和正文禁止重复付款矛盾。', evidence: [payment.resource, document, source], close_condition: '实际引用付款图显示已扣款待恢复，禁止重复付款。' }] };
        const outcome = reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard,
          `已核对实际图与原始依据。\n\n${changed === 'source' ? `\`\`\`json\n${JSON.stringify(verdict, null, 2)}\n\`\`\`` : JSON.stringify(verdict)}`);
        assert(reusablePublicationHandback(outcome, { ...guard, pre: outcome.postSnapshot }));
        return outcome;
      }
      assert.doesNotMatch(actualSvg, /PAY AGAIN/);
      assert.match(actualSvg, /WAIT FOR RECOVERY/);
      const verdict = renderedFixtureReview(root, document, guard.imageInputs);
      acceptedObservations = verdict.observations;
      const outcome = reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard,
        `实际复验已完成，图义与当前依据一致。\n\n${changed === 'source' ? `\`\`\`json\n${JSON.stringify(verdict, null, 2)}\n\`\`\`` : JSON.stringify(verdict)}`);
      assert(reusablePublicationHandback(outcome, { ...guard, pre: outcome.postSnapshot }));
      return outcome;
    };
    const result = await finish(author, verifier);
    assert.equal(result.status, 'archived', JSON.stringify(result));
    assert.equal(writes, 2); assert.equal(reads, 2);
    assert.equal(state().review.verdict.status, 'ready');
    assert.deepEqual(state().review.verdict.observations, acceptedObservations);
    assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
    if (changed === 'source') assert(!fs.readFileSync(path.join(root, payment.source)).equals(originalSource!));
    write(root, `${path.posix.dirname(payment.source)}/unrelated-cache.json`, '{}');
    assert.equal((await finish(async () => assert.fail('无关缓存不写稿'), async () => assert.fail('无关缓存不审稿'))).status, 'archived');
    assert.equal(readPublicationCompletion(request).complete, true);
    const currentView = fs.readFileSync(path.join(root, payment.view));
    assert(!currentView.equals(originalView!));
    fs.writeFileSync(path.join(root, payment.view), originalView!);
    assert.equal(readPublicationCompletion(request).complete, false, '旧同名查看件不能作为实际通过版本继续签收');
    assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
    fs.writeFileSync(path.join(root, payment.view), currentView);
    assert.equal((await finish(async () => assert.fail('同版查看原件恢复无需写稿'), async () => assert.fail('原已审同版查看件恢复无需重复审读'))).status, 'archived');
    assert.equal(readPublicationCompletion(request).complete, true);
    assert.equal(reads, 2); assert.equal(writes, 2);
  }) })),
  ...([false, true] as const).map(mixed => ({ name: `独审${mixed ? '混合反例与' : '纯'}缺证等待，补证继续独立方不重复退稿`, run: () => withReviewPublication(false, true, async ({ root, request, runtimeDir, document, source, state, ticket, finish }) => {
    let writes = 0, reads = 0;
    const gap = { kind: 'missing_evidence', problem: '尚缺实际观察证据。', evidence: [source], close_condition: '独立方取得实际可读的事实原件。' };
    const evidence = 'src/recovery-observation.json';
    const contradiction = { kind: 'counterexample', problem: '稿件省略业务结果。', evidence: [document, source], close_condition: '正文按实际来源写明业务结果。' };
    const author: PublicationExecutor = async (_instruction, guard) => {
      writes++;
      write(root, document, mixed && writes === 1 ? '# 标题稿\n' : '# 实际业务结果\n\n按来源说明钱包入口和可观察结果。\n');
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, writes, guard, { status: 'ready' });
    };
    const verifier: PublicationExecutor = async (instruction, guard) => {
      reads++;
      assert(!fs.existsSync(ticket));
      if (mixed && reads === 1) return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'needs_owner', findings: [contradiction, gap] });
      if (reads === (mixed ? 2 : 1)) return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'waiting', findings: [gap] });
      assert(instruction.includes(evidence));
      assert(guard.resolution.immutableInputPaths?.includes(evidence));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, evidence), 'utf8')), { visible: '钱包入口', inspected: true });
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'ready', findings: [] });
    };
    const paused = await finish(author, verifier);
    assert.equal(paused.status, 'waiting', JSON.stringify(paused));
    assert.deepEqual(paused.findings, [gap]);
    assert.equal(state().feedback.target, 'verifier');
    assert.equal(readPublicationFeedback(request), undefined);
    assert.equal(writes, mixed ? 2 : 1);
    assert.equal(readPublicationCompletion(request).complete, false);
    const noAuthor: PublicationExecutor = async () => assert.fail('纯缺证不得退回已可用正文的作者');
    const suspendedReads = reads;
    assert.equal((await finish(noAuthor, verifier)).status, 'waiting');
    assert.equal(reads, suspendedReads, '无新事实，重复办理不能消耗独立审读');
    assert(!fs.existsSync(ticket));
    write(root, evidence, JSON.stringify({ visible: '钱包入口', inspected: true }));
    const completed = await finish(noAuthor, verifier, { feedback_invoke_id: paused.feedback_invoke_id!,
      explanation: '已取得本次当前入口的实际观察记录，独立读者须核对后判定。', evidence_refs: [evidence] });
    assert.equal(completed.status, 'archived', JSON.stringify(completed));
    assert.equal(writes, mixed ? 2 : 1);
    assert.equal(reads, mixed ? 3 : 2);
    assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
  }) })),
  { name: '作者半稿 needs_owner 原问题不重派，原件澄清交同作者和独立方后同单完成', run: () => withReviewPublication(false, false, async ({ root, request, runtimeDir, document, source, state, ticket, finish }) => {
    const clarification = '重试仅按原交易号查询并补写，不再次扣款。';
    const evidence = 'src/payment-recovery-fact.json';
    const finding = { kind: 'counterexample', problem: '无法确定重试会不会再次发起付款。', evidence: [source], close_condition: '原责任方核实实际恢复接口。' };
    const needsOwner = { status: 'needs_owner', findings: [finding] };
    const draft = '# 已扣款待恢复\n\n通过原交易号查询并补写。\n';
    let writes = 0, reads = 0;
    const author: PublicationExecutor = async (instruction, guard) => {
      writes++;
      if (writes === 1) {
        write(root, document, draft); // Useful半稿, not a signed ready result.
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, writes, guard, needsOwner);
      }
      assert(instruction.includes(clarification));
      assert(instruction.includes(evidence));
      assert(guard.resolution.immutableInputPaths?.includes(evidence));
      assert.equal(guard.resumeInvocationId, `${DESIGN_PUBLICATION_AUTHOR}-fixture-1`);
      assert.equal(fs.readFileSync(path.join(root, document), 'utf8'), draft);
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, writes, guard, { status: 'ready' });
    };
    const verifier: PublicationExecutor = async (instruction, guard) => {
      reads++;
      assert(instruction.includes(clarification));
      assert(instruction.includes(evidence));
      assert(guard.resumeInvocationId === undefined);
      return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, reads, guard, { status: 'ready', findings: [] });
    };
    const first = await finish(author, verifier);
    assert.equal(first.status, 'needs_owner', JSON.stringify(first));
    assert.equal(first.request_file, request.requestFile);
    assert.equal(state().draft, undefined);
    assert.equal(reads, 0);
    const feedback = readPublicationFeedback(request);
    assert.equal(feedback?.feedback_invoke_id, first.feedback_invoke_id);
    assert.deepEqual(feedback?.findings, [finding]);
    assert.equal((await finish(async () => assert.fail('未获得新事实不重复派作者'), verifier)).status, 'needs_owner');
    assert.equal(writes, 1);
    write(root, evidence, JSON.stringify({ retry_recovery: 'query original transaction', initiates_payment: false }));
    const response = { feedback_invoke_id: feedback!.feedback_invoke_id, explanation: clarification, evidence_refs: [evidence] };
    await assert.rejects(() => submitPublicationResponse(request, { ...response, feedback_invoke_id: 'other-invocation' }), /不一致/);
    await submitPublicationResponse(request, response, { pendingOwner: true });
    assert.equal(readPublicationFeedback(request)?.response_pending_owner, true);
    assert.deepEqual(readPublicationFeedback(request)?.response, response);
    assert.equal((await finish(async () => assert.fail('外来补答尚未由原责任方查证'), verifier)).status, 'needs_owner');
    await submitPublicationResponse(request, response);
    assert.equal(readPublicationFeedback(request), undefined);
    assert.deepEqual(readPublicationFeedback(request, { includeAnswered: true })?.response, response);
    assert.equal(readPublicationFeedback(request, { includeAnswered: true })?.response_pending_owner, undefined);
    const blueprintFile = componentBlueprintPath(root, request.blueprintId);
    const originalBlueprint = fs.readFileSync(blueprintFile);
    const completed = await finish(author, verifier);
    assert.equal(completed.status, 'local', JSON.stringify(completed));
    assert.equal(fs.readFileSync(path.join(root, document), 'utf8'), draft);
    assert(fs.readFileSync(blueprintFile).equals(originalBlueprint));
    assert.equal(writes, 2); assert.equal(reads, 1);
    assert.equal(state().feedback.closed, true);
    assert.equal(readPublicationFeedback(request, { includeAnswered: true }), undefined);
    assert.equal(readPublicationCompletion(request).complete, true);
    assert.equal((await finish(async () => assert.fail('已关闭问题不重复派写'), async () => assert.fail('同版无须复审'))).status, 'local');
    assert(!fs.existsSync(ticket));
  }) },
  { name: '已声明编辑源的三图须有真实关系，只改图源复核而无关缓存不复核', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-editor-required-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const feature = 'editor-required-story';
      const ticketLocator = 'DEMO-43';
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: user('').id,
        message: { role: 'user', content: `开发 ${ticketLocator}，交付本地含图 Story。按小型处理。` } }) + '\n');
      const packageSource = path.join(root, 'provider-package');
      fs.cpSync(path.join(frameworkRoot, 'extensions', pluginId), packageSource, { recursive: true });
      const manifestFile = path.join(packageSource, 'manifest.yaml');
      const manifest = YAML.parse(fs.readFileSync(manifestFile, 'utf8'));
      manifest.bindings['story-writing-figures'].write_paths.push({ path: 'AR/manual.pdf', match: 'exact', purpose: '普通本地附件', delivery: 'local', required: true });
      fs.writeFileSync(manifestFile, YAML.stringify(manifest));
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source: packageSource }));
      enableFigurePublication(root);
      const original = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature, sessionRef: path.join(root, nativeFile) + '#' + user('').id,
        designIntent: { user_id: user('').id, publication: 'local', source: { locator: ticketLocator } } });
      assert(original?.externalSource && !original.originGap);
      const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, original.requestFile) };
      writeCompactDesign(root, original, feature);
      prepareCanonicalBlueprintSource(root, feature, { requestIntake: original.intake, requestSourceItems: original.currentScopeItems, requestExternalSource: true }, { requestFile: original.requestFile });
      assert(bindDesignRequestBlueprint(request));
      const document = describeDesignPublication(request)!.document!;
      const payment = figurePaths(document, 'payment');
      const manual = `${path.posix.dirname(document)}/manual.pdf`;
      let calls = 0;
      const author: Parameters<typeof deliverDesignPublication>[2] = async (instruction, guard) => {
        calls++;
        if (calls === 1) {
          write(root, document, figureBody);
          for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
          write(root, manual, 'fixture ordinary attachment');
        }
        if (calls === 2) {
          assert.match(instruction, /缺少真实编辑源关系/);
          assert.match(instruction, /collector/);
          assert.equal(guard.resumeInvocationId, 'design-publication-author-fixture-1');
          const state = JSON.parse(fs.readFileSync(path.join(original.reportDir, 'publication.json'), 'utf8'));
          assert.equal(state.draft, undefined, '交回缺少关系时不得签收先前坏稿');
        }
        if (calls === 3) {
          assert.match(fs.readFileSync(path.join(root, payment.source), 'utf8'), /PAY AGAIN/);
          assert.doesNotMatch(fs.readFileSync(path.join(root, payment.resource), 'utf8'), /PAY AGAIN/);
          renderFigure(root, payment, correctSteps.payment);
        }
        return reviewOutcome(root, path.join(original.reportDir, 'publication-author'), 'design-publication-author', calls, guard,
          calls === 1 ? { status: 'ready' } : figureReady(document));
      };
      const publish = () => deliverDesignPublication(request, 'direct', author);
      const first = await publish();
      assert.equal(first.status, 'local', JSON.stringify(first));
      assert.equal(calls, 2, '首次实际收件差距必须送还作者并修好才签收');
      const state = () => JSON.parse(fs.readFileSync(path.join(original.reportDir, 'publication.json'), 'utf8'));
      assert.equal(state().draft.resources.length, 4);
      assert.equal(state().draft.editor_sources.length, 3);
      assert(state().draft.resources.some((item: { path: string }) => item.path === manual));
      assert.equal(calls, 2);
      write(root, payment.source, JSON.stringify({ steps: ['PAY AGAIN', 'DONE'] }));
      assert.equal((await publish()).status, 'local');
      assert.equal(calls, 3);
      write(root, `${path.posix.dirname(payment.source)}/unrelated-cache.json`, 'cached');
      assert.equal((await publish()).status, 'local');
      assert.equal(calls, 3);
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  ...(['payment', 'state'] as const).map(changed => ({ name: `归档写后读回期间 ${changed} 变化，先核旧操作再放行当前整稿`, run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-archive-race-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const feature = 'archive-race-story';
      const ticketLocator = 'DEMO-43';
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: user('').id,
        message: { role: 'user', content: `开发 ${ticketLocator}，交付含图业务 Story，归档后施工。按小型处理。目标文件 src/title.ts。` } }) + '\n');
      write(root, 'src/title.ts', 'export const title = "等待恢复";\n');
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', pluginId) }));
      enableFigurePublication(root);
      enableArchive(root, frameworkRoot);
      const original = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature, sessionRef: path.join(root, nativeFile) + '#' + user('').id,
        designIntent: { user_id: user('').id, publication: 'archive', archive_locator: ticketLocator, source: { locator: ticketLocator }, archive_before_construction: true } });
      assert(original?.externalSource && !original.originGap);
      const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, original.requestFile) };
      writeCompactDesign(root, original, feature);
      prepareCanonicalBlueprintSource(root, feature, { requestIntake: original.intake, requestSourceItems: original.currentScopeItems, requestExternalSource: true }, { requestFile: original.requestFile });
      assert(bindDesignRequestBlueprint(request));
      const publication = describeDesignPublication(request);
      assert(publication?.archive_before_construction && publication.construction_command && publication.document);
      const document = publication.document;
      const changedFigure = figurePaths(document, changed);
      const simulator = path.join(root, 'doc/design-story-example-simulator');
      const ticket = path.join(simulator, `${ticketLocator}.json`);
      const stateFile = path.join(original.reportDir, 'publication.json');
      write(root, relative(root, path.join(simulator, 'controls.json')), '{"archive_readback_delay_ms":900}');
      let calls = 0;
      const author: Parameters<typeof deliverDesignPublication>[2] = async (_instruction, guard) => {
        calls++;
        if (calls === 1) {
          write(root, document, figureBody);
          for (const name of figureNames) renderFigure(root, figurePaths(document, name), correctSteps[name]);
        }
        return reviewOutcome(root, path.join(original.reportDir, 'publication-author'), 'design-publication-author', calls, guard, figureReady(document));
      };
      const pending = deliverDesignPublication(request, 'construction', author);
      let changedSha: string | undefined;
      try {
        const deadline = Date.now() + 10_000;
        while (!(fs.existsSync(ticket) && JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count === 1)) {
          assert(Date.now() < deadline, '归档未实际写入');
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        // The simulated platform has written the original operation and is deliberately waiting before its readback.
        assert(!fs.existsSync(path.join(root, JSON.parse(fs.readFileSync(stateFile, 'utf8')).pending.receipt)));
        renderFigure(root, changedFigure, changed === 'payment' ? ['PAID', 'WAIT FOR RECOVERY', 'QUERY ORIGINAL', 'DONE'] : ['WAITING', 'CHECK', 'DONE']);
        changedSha = createHash('sha256').update(fs.readFileSync(path.join(root, changedFigure.resource))).digest('hex');
      } finally {
        const result = await pending;
        // 不随传的件变了不影响已归档的版本；随传件变了，原授权不包含新版本。
        assert.deepEqual([result.status, result.wait_kind], changed === 'payment' ? ['waiting', 'human'] : ['archived', undefined], JSON.stringify(result));
        if (changed === 'payment') assert.match(result.reason!, /原授权不包含新版本/);
      }
      assert(changedSha);
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      assert.equal(state.draft.resources.find((item: { path: string }) => item.path === changedFigure.resource).sha256, changedSha, '旧回执不得签收当前已改变的整稿');
      assert.equal(calls, 2);
      const completion = readPublicationCompletion(request);
      assert.deepEqual([completion.local_current, completion.complete], [true, changed !== 'payment']);
      const remote = JSON.parse(fs.readFileSync(ticket, 'utf8'));
      assert.equal(remote.write_count, 1);
      if (changed === 'payment') {
        const actual = remote.attachments.find((item: { remote_name: string }) => item.remote_name === 'payment.svg');
        assert.notEqual(createHash('sha256').update(Buffer.from(actual.content_base64, 'base64')).digest('hex'), changedSha);
      }
      else assert(!remote.attachments.some((item: { remote_name: string }) => item.remote_name === 'state.svg'));
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } })),
  ...([{ figures: false, goal: false }, { figures: true, goal: false }, { figures: true, goal: true }] as const)
  .map(({ figures, goal }) => ({ name: `${goal ? 'Goal' : '直接'} DSH 专用作者真实受管签发与 Story 工具${figures ? '含图' : '纯正文'}`, run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-dsh-publication-')));
    const keys = ['DSH_HOME', 'DSH_SESSION_ID', 'DSH_PROFILE_DIR'] as const;
    const old = Object.fromEntries(keys.map(key => [key, process.env[key]]));
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const originalInvoke = native.invokeAgentHeadless;
    try {
      if (figures) fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const home = path.join(root, '.fixture-dsh');
      const profile = path.join(home, 'profiles', 'foreground');
      const model = 'fixture/offline-story';
      const provider = 'fixture-route';
      const config = path.join(profile, 'cordis.patch.yml');
      write(root, relative(root, config), YAML.stringify([{ id: 'llm-pi-ai', config: { providers: { [provider]: {
        api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1', apiKeyEnv: 'MAISON_STORY_FIXTURE_UNUSED',
        models: [{ id: model, contextWindow: 8192, input: ['text', 'image'] }],
      } } } }]));
      const sid = 'session-publication-fixture';
      Object.assign(process.env, { DSH_HOME: home, DSH_SESSION_ID: sid, DSH_PROFILE_DIR: profile });
      const nativeFile = path.join(home, 'sessions', 'project', sid, 'session.v4.jsonl.zstd');
      fs.mkdirSync(path.dirname(nativeFile), { recursive: true });
      const ticketLocator = figures ? 'DEMO-43' : 'DEMO-8';
      const feature = figures ? 'dsh-figure-story' : 'dsh-text-story';
      const requirement = `开发 ${ticketLocator}，交付本地 Story，不上传。按${figures ? '小型' : '特别简单'}处理。目标文件 src/title.ts。${goal ? '有人在场。跳过编译。跳过单测。明确排除真机。' : ''}`;
      const rows = [{ type: 'session', version: 4, id: sid, cwd: root, isSeeded: false, delegationDepth: 0 },
        { type: 'user/message', seq: 0, time: Date.now(), data: { id: 'human-story', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: requirement }] } }];
      fs.writeFileSync(nativeFile, Buffer.concat(rows.map(row => (zlib as any).zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')))));
      write(root, 'src/title.ts', 'export const title = "当前提示";\n');
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', pluginId) }));
      if (figures) enableFigurePublication(root);
      const front = { projectRoot: root, frameworkRoot, feature, sessionRef: nativeFile + '#human-story' };
      const original = await prepareDesignDeliverySource({ ...front, designIntent: { user_id: 'human-story', publication: 'local', source: { locator: ticketLocator } } });
      assert(original?.externalSource && !original.originGap);
      const modelArgs = { adapter: 'deepseek-harness', 'adapter-model': model, 'adapter-provider': provider, 'adapter-model-config': config };
      const preparedGoal = goal ? prepareGoalModeRun({ ...front, adapter: 'deepseek-harness', requirement, externalRequest: original,
        runId: 'dsh-story-figures', adapterModelPin: launchModelPin(modelArgs, 'deepseek-harness', root) }) : undefined;
      const goalManifest = preparedGoal && isInitialDesignManifest(preparedGoal.manifest) ? preparedGoal.manifest : undefined;
      if (goal) assert(goalManifest);
      if (figures) {
        const designInput = goalManifest ? readInitialDesignSource(root, frameworkRoot, goalManifest)! : original;
        writeCompactDesign(root, designInput, feature);
        prepareCanonicalBlueprintSource(root, feature, { requestIntake: designInput.intake, requestSourceItems: designInput.currentScopeItems, requestExternalSource: true }, { requestFile: designInput.requestFile });
        assert(bindDesignRequestBlueprint({ projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, original.requestFile) }));
      }
      const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, original.requestFile) };
      const document = describeDesignPublication(request)?.document;
      assert(document);
      let calls = 0;
      const invoke = async (plan: Parameters<typeof originalInvoke>[0], _cwd: string, options?: Parameters<typeof originalInvoke>[2]) => {
        calls++;
        const ref = options?.extraEnv?.MAISON_MANAGED_WRITE_REQUEST!;
        const signed = JSON.parse(fs.readFileSync(JSON.parse(ref).path, 'utf8'));
        const phase = signed.context.phase;
        const returnAnswer = (answer: unknown, readonly = false) => {
          const id = 'offline-dsh-' + calls;
          const stdout = [{ type: 'session', sessionId: id }, { type: 'final', sessionId: id, text: JSON.stringify(answer), reason: { kind: 'completed' } }]
            .map(row => JSON.stringify(row)).join('\n') + '\n';
          fs.writeFileSync(path.join(path.dirname(JSON.parse(ref).path), 'agent-events.jsonl'), stdout);
          return { exitCode: 0, stdout, stderr: '', command: plan.label, completion_observed: true, readonly_enforced: readonly, provider_session_id: id };
        };
        if (goalManifest && phase !== 'design-publication-author') {
          assert.notEqual(signed.context.authority.managed_execution_only, true, '普通工程角色未被专业作者收窄');
          options?.beforeSpawn?.();
          if (phase === REQUEST_EXPECTATIONS_PHASE) return returnAnswer({ interpretations: [], items: [{ source_ref: independentRequestSources(root, goalManifest)[0]!.source_ref,
            initial_state: '已扣款订单待补写', action: '查看交易', expected_result: '显示已扣款待恢复', close_condition: '可见已扣款待恢复' }] }, true);
          if (phase === DESIGN_COMPARISON_PHASE) return returnAnswer({ ownership: [], findings: [] }, true);
          if (phase === 'work-unit-author') {
            write(root, 'src/title.ts', 'export const title = "已扣款待恢复";\n');
            return returnAnswer({});
          }
          if (phase === 'work-unit-verifier') return returnAnswer({ results: [{ status: 'satisfied', expectation: 0, actual: '已扣款待恢复',
            evidence: ['src/title.ts#export const title = "已扣款待恢复";'] }] }, true);
          assert.fail(`未知 Goal 角色 ${phase}`);
        }
        assert.equal(options?.authorization?.managed_execution_only, true);
        const invocation = native.withInvocationAuthorization(plan, options!);
        assert.equal(invocation.managedExecutionOnly, true);
        assert(invocation.argv.some(value => value.endsWith('managed-author-patch.yaml')));
        assert(invocation.argv.some(value => value.endsWith('managed-read-patch.yaml')));
        assert.equal(signed.context.authority.managed_execution_only, true);
        assert.equal(signed.context.adapter, 'deepseek-harness');
        assert.equal(signed.context.phase, 'design-publication-author');
        const grant = signed.context.workInput.material.extensionTools;
        options?.beforeSpawn?.();
        if (figures) {
          assert(grant && grant.bindings.some((item: { id: string }) => item.id === 'story-render'));
          const payment = figurePaths(document, 'payment');
          write(root, payment.source, JSON.stringify({ steps: ['PAY AGAIN', 'DONE'] }));
          const denied = await callSignedExtensionTool(root, ref, [payment.source], ['doc/features/other/denied.svg']);
          assert.notEqual(denied.status, 'success');
          assert(!fs.existsSync(path.join(root, 'doc/features/other/denied.svg')));
          const bad = await callSignedExtensionTool(root, ref, [payment.source], [payment.resource, payment.view]);
          assert.equal(bad.status, 'success', JSON.stringify(bad));
          assert.match(fs.readFileSync(path.join(root, payment.resource), 'utf8'), /PAY AGAIN/);
          for (const name of figureNames) {
            const figure = figurePaths(document, name);
            write(root, figure.source, JSON.stringify({ steps: correctSteps[name] }));
            const result = await callSignedExtensionTool(root, ref, [figure.source], [figure.resource, figure.view]);
            assert.equal(result.status, 'success', JSON.stringify(result));
            assert(fs.readFileSync(path.join(root, figure.view)).subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
          }
          assert.doesNotMatch(fs.readFileSync(path.join(root, payment.resource), 'utf8'), /PAY AGAIN/);
          write(root, document, figureBody);
        } else {
          assert.equal(grant, undefined);
          assert.deepEqual(signed.write_boundary.domains.map((domain: { path: string }) => domain.path), [document]);
          assert.notEqual((await callSignedExtensionTool(root, ref, [], ['outside.svg'])).status, 'success');
          write(root, document, '# 提示文案\n');
        }
        return returnAnswer(figures ? figureReady(document) : { status: 'ready' });
      };
      if (goalManifest) {
        __testing_setInvokeAgent(invoke);
        const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', goalManifest.run_id, '--foreground-ok'] });
        assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 0);
        assert.equal(projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest: goalManifest }).publication?.status, 'local');
      } else {
        Object.assign(native, { invokeAgentHeadless: invoke });
        const result = await deliverDirectDesignPublication(request, modelArgs);
        assert.equal(result.status, 'local', JSON.stringify(result));
      }
      assert.equal(JSON.parse(fs.readFileSync(path.join(original.reportDir, 'publication.json'), 'utf8')).draft.resources.length, figures ? 3 : 0);
      assert(!fs.existsSync(path.join(root, 'doc/features/other/denied.svg')));
      assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator', ticketLocator + '.json')));
    } finally {
      __testing_setInvokeAgent(null);
      Object.assign(native, { invokeAgentHeadless: originalInvoke });
      for (const key of keys) if (old[key] === undefined) delete process.env[key]; else process.env[key] = old[key];
      fs.rmSync(root, { recursive: true, force: true });
    }
  } })),
  ...(['process', 'session'] as const).map(transport => ({ name: `受管含图作者全域签发、实际工具与缺必需图续派 ${transport}`, run: async () => {
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const originalInvoke = native.invokeAgentHeadless;
    const designOnly = transport === 'session';
    const requirement = designOnly ? '用单号 DEMO-43，只做设计，交付本地含图 Story，不上传。'
      : '开发 DEMO-43。完成本地含图 Story，不上传。跳过编译。跳过单测。明确排除真机。';
    await withManagedCompact(requirement, async ({ root, manifest, run, events, ticket }) => {
      const runDir = path.resolve(root, manifest.report_dir);
      const phases: string[] = [];
      let publicationCalls = 0;
      const implemented = 'export const title = "已扣款待恢复";';
      const invoke: typeof originalInvoke = async (plan, _cwd, options) => {
        const issued = readExecutionRequestOriginal(runDir)!;
        const phase = issued.request.context.phase;
        phases.push(phase);
        assert(phases.length < 10, phases.join(', '));
        options?.beforeSpawn?.();
        let reply: unknown;
        if (phase === REQUEST_EXPECTATIONS_PHASE) {
          reply = { interpretations: [], items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
            initial_state: '已扣款订单待补写', action: '查看交易', expected_result: '显示已扣款待恢复', close_condition: '可见已扣款待恢复' }] };
        } else if (phase === DESIGN_COMPARISON_PHASE) reply = { ownership: [], findings: [] };
        else if (phase === 'work-unit-author') { write(root, 'src/title.ts', implemented + '\n'); reply = {}; }
        else if (phase === 'work-unit-verifier') reply = { results: [{ status: 'satisfied', expectation: 0, actual: '已扣款待恢复', evidence: [`src/title.ts#${implemented}`] }] };
        else if (phase === 'design-publication-author') {
          publicationCalls++;
          const grant = issued.request.context.workInput?.material.extensionTools;
          assert(grant);
          assert.equal(grant.plugin_id, pluginId);
          assert.equal(grant.scratch_dir, relative(root, path.join(runDir, path.dirname(issued.reference.path), 'scratch')));
          assert.equal(grant.bindings[0]?.id, 'story-render');
          const document = grant.document;
          const domains = issued.request.write_boundary!.domains;
          assert.equal(domains.filter(domain => domain.match === 'exact' && domain.path.endsWith('.svg')).length, 3);
          assert.equal(domains.filter(domain => domain.match === 'prefix' && domain.path.includes('/story-src/')).length, 2);
          assert(domains.some(domain => domain.match === 'prefix' && domain.path === grant.scratch_dir));
          assert(issued.request.snapshot_options?.runtimeExcluded?.includes(grant.scratch_dir!));
          assert(!domains.some(domain => domain.path === path.posix.dirname(document)));
          if (publicationCalls === 1) {
            write(root, document, figureBody);
            for (const name of ['payment', 'exception'] as const) renderFigure(root, figurePaths(document, name), correctSteps[name]);
          } else {
            assert(fs.existsSync(path.resolve(root, document)));
            assert.match(issued.request.context.instruction ?? '', /必需成果资源缺失.*state\.svg/);
            assert.match(issued.request.context.instruction ?? '', /补齐必需资源/);
            const request = initialDesignRequestOptions(root, frameworkRoot, manifest);
            const partial = JSON.parse(fs.readFileSync(path.resolve(root, path.dirname(request.requestFile), 'publication.json'), 'utf8'));
            assert.equal(partial.draft, undefined);
            assert.equal(partial.correction.source, 'collector');
            renderFigure(root, figurePaths(document, 'state'), correctSteps.state);
          }
          reply = figureReady(document);
        } else assert.fail(`不应派发 ${phase}`);
        const sid = 'figure-managed-' + phase + '-' + phases.length;
        const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(reply), session_id: sid }) + '\n';
        fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
        return { exitCode: 0, stdout: raw, stderr: '', completion_observed: true, command: plan.label, provider_session_id: sid };
      };
      try {
        if (transport === 'process') __testing_setInvokeAgent(invoke);
        else Object.assign(native, { invokeAgentHeadless: invoke });
        if (transport === 'process') {
          const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
            '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok'] });
          assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 0, JSON.stringify(events().slice(-3)));
        } else {
          let next = await run({});
          while (next.type === 'phase_execute_request') {
            const requestPath = (next.request as { path: string }).path;
            const context = readSessionExecution(runDir, requestPath)!.request.context;
            const returned = await run({ action: 'execute', requestPath, adapter: context.adapter });
            assert.equal(returned.status, 'passed', JSON.stringify(returned));
            next = await run({});
          }
        }
        const end = events().filter(event => event.type === 'run_end').at(-1);
        assert.equal(end?.publication?.status, 'local', JSON.stringify(end));
        if (designOnly) assert.equal(end?.completion_target, 'design');
        assert.equal(publicationCalls, 2, '首稿缺图必须自动接回具体差距并修好后才签收');
        const request = initialDesignRequestOptions(root, frameworkRoot, manifest);
        const state = JSON.parse(fs.readFileSync(path.resolve(root, path.dirname(request.requestFile), 'publication.json'), 'utf8'));
        assert.equal(state.draft.resources.length, 3);
        assert.equal(state.draft.editor_sources.length, 3);
        assert.equal(state.draft.view_paths.length, 3);
        assert.equal(phases.filter(phase => phase === 'work-unit-author').length, designOnly ? 0 : 1);
        if (designOnly) {
          assert(phases.includes(REQUEST_EXPECTATIONS_PHASE));
          assert(phases.includes(DESIGN_COMPARISON_PHASE));
          assert(!phases.includes('work-unit-verifier'));
        }
        assert(!fs.existsSync(ticket));
      } finally {
        __testing_setInvokeAgent(null);
        Object.assign(native, { invokeAgentHeadless: originalInvoke });
      }
    }, { figures: true, execute: true, ...(designOnly ? { designOnly: true } : {}) });
  } })),
  { name: '直接含图成果按已采纳写域和实物归档，错图修正、附件恢复和本地子集不重传', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-story-figures-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const originalInvoke = native.invokeAgentHeadless;
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const feature = 'payment-story-figures';
      const ticketLocator = 'DEMO-43';
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      const record = { sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: user('').id,
        message: { role: 'user', content: `开发 ${ticketLocator}，交付含图业务 Story 并归档。按小型处理。目标文件 src/title.ts。` } };
      write(root, nativeFile, JSON.stringify(record) + '\n');
      write(root, 'src/title.ts', 'export const title = "等待恢复";\n');
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', pluginId) }));
      enableFigurePublication(root);
      enableArchive(root, frameworkRoot);
      const front = { projectRoot: root, frameworkRoot, feature, sessionRef: path.join(root, nativeFile) + '#' + user('').id };
      const original = await prepareDesignDeliverySource({ ...front, designIntent: { user_id: user('').id, publication: 'archive', archive_locator: ticketLocator, source: { locator: ticketLocator } } });
      assert(original?.externalSource?.materialization && !original.originGap);
      writeCompactDesign(root, original, feature);
      prepareCanonicalBlueprintSource(root, feature, { requestIntake: original.intake, requestSourceItems: original.currentScopeItems, requestExternalSource: true }, { requestFile: original.requestFile });
      const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, original.requestFile) };
      assert(bindDesignRequestBlueprint(request));
      const document = describeDesignPublication(request)?.document;
      assert(document);
      const payment = figurePaths(document, 'payment'), stateFigure = figurePaths(document, 'state');
      const settings = path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json');
      fs.writeFileSync(settings, '{}');
      const args = { adapter: 'claude', 'adapter-model': 'fixture-model', 'adapter-provider': 'anthropic', 'adapter-model-config': settings };
      const sourceFile = path.resolve(root, original.externalSource.materialization);
      const originalBytes = fs.readFileSync(sourceFile);
      const outside = 'doc/features/other/story-unauthorized.svg';
      let phase: 'violate' | 'initial' | 'inspect' | 'repair' = 'violate';
      let authorCalls = 0;
      Object.assign(native, { invokeAgentHeadless: async (plan: Parameters<typeof originalInvoke>[0], _cwd: string, options?: Parameters<typeof originalInvoke>[2]) => {
        authorCalls++;
        const ref = JSON.parse(options?.extraEnv?.MAISON_MANAGED_WRITE_REQUEST ?? '{}');
        const bytes = fs.readFileSync(ref.path);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), ref.sha256);
        const signed = JSON.parse(bytes.toString('utf8'));
        const grant = signed.context.workInput.material.extensionTools;
        assert.equal(grant.plugin_id, pluginId);
        assert.equal(grant.document, document);
        assert.equal(grant.request_file, request.requestFile);
        assert.equal(grant.scratch_dir, relative(root, path.join(path.dirname(ref.path), 'scratch')));
        assert.deepEqual(grant.bindings.map((binding: { id: string }) => binding.id), ['story-render']);
        assert.equal(signed.context.owner.owner_id, JSON.parse(fs.readFileSync(path.join(original.reportDir, 'publication.json.lock'), 'utf8')).ownerId);
        assert(signed.write_boundary.domains.some((domain: { path: string; match: string }) => domain.path === payment.resource && domain.match === 'exact'));
        assert(signed.write_boundary.domains.some((domain: { path: string; match: string }) => domain.path === path.posix.dirname(payment.source) && domain.match === 'prefix'));
        assert(!signed.write_boundary.domains.some((domain: { path: string }) => domain.path === path.posix.dirname(document)));
        assert(signed.write_boundary.domains.some((domain: { path: string }) => domain.path === grant.scratch_dir));
        options?.beforeSpawn?.();
        if (phase === 'violate' || phase === 'initial') {
          write(root, document, figureBody);
          const wrong = renderFigure(root, payment, ['PAY AGAIN', 'DONE']);
          assert.match(wrong.svg, /PAY AGAIN/);
          const corrected = renderFigure(root, payment, correctSteps.payment);
          assert.match(corrected.svg, /WAIT FOR RECOVERY/);
          assert.notEqual(corrected.png, wrong.png);
          for (const name of ['exception', 'state'] as const) renderFigure(root, figurePaths(document, name), correctSteps[name]);
          const denied = spawnSync(process.execPath, [path.join(root, 'doc/extensions', pluginId, 'scripts/render-story.mjs'), '--input', payment.source, '--output', outside], { cwd: root, encoding: 'utf8' });
          assert.notEqual(denied.status, 0);
          assert(!fs.existsSync(path.join(root, outside)));
          if (phase === 'violate') {
            write(root, outside, '未经授权');
            fs.appendFileSync(sourceFile, '\n');
          }
        } else if (phase === 'repair') {
          const oldBody = fs.readFileSync(path.join(root, document));
          const oldSource = fs.readFileSync(path.join(root, payment.source));
          assert.match(fs.readFileSync(path.join(root, payment.resource), 'utf8'), /PAY AGAIN/);
          renderFigure(root, payment);
          assert(fs.readFileSync(path.join(root, document)).equals(oldBody));
          assert(fs.readFileSync(path.join(root, payment.source)).equals(oldSource));
          assert.doesNotMatch(fs.readFileSync(path.join(root, payment.resource), 'utf8'), /PAY AGAIN/);
        }
        const sid = 'figure-writer-' + authorCalls;
        const stdout = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(figureReady(document)), session_id: sid }) + '\n';
        return { exitCode: 0, stdout, stderr: '', command: plan.label, completion_observed: true, provider_session_id: sid };
      } });
      const simulator = path.join(root, 'doc/design-story-example-simulator');
      const ticket = path.join(simulator, ticketLocator + '.json');
      const stateFile = path.join(original.reportDir, 'publication.json');
      const readState = () => JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const readTicket = () => JSON.parse(fs.readFileSync(ticket, 'utf8'));
      const publish = () => deliverDirectDesignPublication(request, args);
      /** 归档完成后稿件又变，须有新的归档原话才再次上传。 */
      const archiveAgain = async (id: string) => {
        fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ ...record, uuid: id, message: { role: 'user', content: `继续 ${feature} 的原请求，归档 ${ticketLocator} 的更新稿。` } }) + '\n');
        await prepareDesignDeliverySource({ ...front, designIntent: { user_id: id, publication: 'archive', archive_locator: ticketLocator } });
        return publish();
      };
      const violated = await publish();
      assert.equal(violated.status, 'waiting', JSON.stringify(violated));
      assert.match(violated.reason ?? '', /越出|之外.*story-unauthorized\.svg/);
      assert((violated.reason ?? '').includes(relative(root, sourceFile)));
      assert(!fs.existsSync(ticket));
      assert.equal(readState().draft, undefined);
      fs.rmSync(path.resolve(root, outside), { force: true });
      fs.writeFileSync(sourceFile, originalBytes);

      phase = 'initial';
      write(root, relative(root, path.join(simulator, 'controls.json')), '{"disconnect_after_write":true}');
      const interrupted = await publish();
      assert.equal(interrupted.reason, 'demo_write_unconfirmed', JSON.stringify(interrupted));
      const pending = readState().pending;
      assert.equal(readState().draft.resources.length, 3);
      assert.deepEqual(pending.payload.attachments.map((item: { remote_name: string }) => item.remote_name), ['exception.svg', 'payment.svg']);
      assert.equal(readTicket().write_count, 1);
      assert.equal(readTicket().attachments.length, 2);
      assert(readTicket().body.includes('attachments/payment.svg'));

      phase = 'inspect';
      renderFigure(root, stateFigure, ['WAITING', 'CHECK', 'DONE']);
      write(root, relative(root, path.join(simulator, 'controls.json')), '{}');
      const localChanged = await publish();
      assert.equal(localChanged.status, 'archived', JSON.stringify(localChanged));
      assert.equal(localChanged.receipt, pending.receipt);
      assert.equal(readTicket().write_count, 1);
      assert.equal(authorCalls, 3);
      const localReceipt = JSON.parse(fs.readFileSync(path.join(root, localChanged.receipt!), 'utf8'));
      assert(fs.existsSync(path.resolve(root, localReceipt.readback.reference_evidence)));
      write(root, `${path.posix.dirname(payment.source)}/unused-cache.json`, '{}');
      assert.equal((await publish()).status, 'archived');
      assert.equal(authorCalls, 3);

      renderFigure(root, payment, ['PAID', 'QUERY ORIGINAL', 'WAIT FOR RECOVERY', 'DONE']);
      write(root, relative(root, path.join(simulator, 'controls.json')), '{"disconnect_after_write":true}');
      const unapproved = await publish();
      assert.match(unapproved.reason!, /原授权不包含新版本/, JSON.stringify(unapproved));
      assert.deepEqual([unapproved.wait_kind, unapproved.document, readTicket().write_count], ['human', document, 1]);
      const changedPayment = await archiveAgain('archive-new-payment');
      assert.equal(changedPayment.reason, 'demo_write_unconfirmed', JSON.stringify(changedPayment));
      assert.equal(readTicket().write_count, 2);
      assert.equal(authorCalls, 4);
      const pendingPayment = readState().pending;
      // Recover exactly the old attempted version even when another necessary attachment has changed since the write.
      renderFigure(root, figurePaths(document, 'exception'), ['PAID', 'QUERY ORIGINAL', 'WAITING', 'DONE']);
      write(root, relative(root, path.join(simulator, 'controls.json')), '{}');
      assert.match((await publish()).reason!, /原授权不包含新版本/);
      const updated = await archiveAgain('archive-new-exception');
      assert.equal(updated.status, 'archived', JSON.stringify(updated));
      assert.notEqual(updated.receipt, pendingPayment.receipt);
      assert(fs.existsSync(path.join(root, pendingPayment.receipt)));
      assert.equal(readTicket().write_count, 3);
      assert.equal(authorCalls, 5);
      const latest = readState().success.payload;
      assert.notEqual(latest.attachments.find((item: { remote_name: string }) => item.remote_name === 'payment.svg').sha256,
        pending.payload.attachments.find((item: { remote_name: string }) => item.remote_name === 'payment.svg').sha256);
      assert.notEqual(latest.attachments.find((item: { remote_name: string }) => item.remote_name === 'exception.svg').sha256,
        pendingPayment.payload.attachments.find((item: { remote_name: string }) => item.remote_name === 'exception.svg').sha256);
      const unchangedDocument = fs.readFileSync(path.join(root, document));
      const unchangedSource = fs.readFileSync(path.join(root, payment.source));
      phase = 'repair';
      renderFigure(root, { ...payment, source: `${path.posix.dirname(payment.source)}/wrong-cache.json` }, ['PAY AGAIN', 'DONE']);
      const repaired = await publish();
      assert.equal(repaired.status, 'archived', JSON.stringify(repaired));
      assert.equal(repaired.receipt, updated.receipt);
      assert.equal(authorCalls, 6);
      assert.equal(readTicket().write_count, 3);
      assert(fs.readFileSync(path.join(root, document)).equals(unchangedDocument));
      assert(fs.readFileSync(path.join(root, payment.source)).equals(unchangedSource));

      fs.rmSync(path.join(root, repaired.receipt!), { force: true });
      const recovered = await publish();
      assert.equal(recovered.status, 'archived', JSON.stringify(recovered));
      assert.equal(recovered.receipt, repaired.receipt);
      assert(fs.existsSync(path.join(root, repaired.receipt!)));
      assert.equal(authorCalls, 6);
      assert.equal(readTicket().write_count, 3);
      phase = 'inspect';
      const thirdParty = readTicket();
      fs.writeFileSync(ticket, JSON.stringify({ ...thirdParty, revision: 'v999', body: '第三方已修改的正文。' }));
      renderFigure(root, payment, ['PAID', 'WAIT FOR RECOVERY', 'QUERY ORIGINAL', 'DONE']);
      const conflict = await archiveAgain('archive-over-third-party');
      assert.equal(conflict.reason, 'version_conflict', JSON.stringify(conflict));
      assert.equal(readTicket().body, '第三方已修改的正文。');
      assert.equal(readTicket().write_count, 3);
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ ...record, uuid: 'withdraw-figures', timestamp: '2026-11-11T12:03:00Z',
        message: { role: 'user', content: `继续 ${feature} 的原请求。${ticketLocator} 不再归档，只交本地 Story。` } }) + '\n');
      const withdrawn = await prepareDesignDeliverySource({ ...front, designIntent: { user_id: 'withdraw-figures', publication: 'local' } });
      assert.equal(withdrawn?.intake?.design_intent?.publication, 'local');
      assert.equal((await publish()).status, 'local');
      assert.equal(readTicket().write_count, 3);
      assert.equal(readTicket().body, '第三方已修改的正文。');
    } finally {
      Object.assign(native, { invokeAgentHeadless: originalInvoke });
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  { name: '没有项目规则时独审要求的更正可物化依据但不会自行要求成文或归档', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-review-only-decision-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      for (const [index, entry] of (['front-door', 'delivery'] as const).entries()) {
        const feature = `review-only-${entry}`;
        const sid = sessionId.slice(0, -1) + (index + 1);
        const file = `.claude-fixture/projects/test/${sid}.jsonl`;
        const nativeFile = path.join(root, file);
        const origin = { sessionId: sid, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: 'original',
          message: { role: 'user', content: '修改 src/title.ts 提示。按特别简单处理。' } };
        write(root, 'src/title.ts', 'export const title = "旧文案";\n');
        write(root, file, JSON.stringify(origin) + '\n');
        const input = { projectRoot: root, frameworkRoot, feature, sessionRef: nativeFile + '#original' };
        const prepared = await prepareDesignDeliverySource({ ...input, designIntent: { user_id: 'original', publication: 'unspecified' } });
        assert(prepared && !prepared.originGap, prepared?.originGap);
        const stateFile = path.join(prepared.reportDir, 'publication.json');
        const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, prepared.requestFile) };
        assert(!fs.existsSync(stateFile));
        const correction = `继续 ${feature} 的原请求。本单需要独立审读 Story。`;
        fs.appendFileSync(nativeFile, JSON.stringify({ ...origin, timestamp: '2026-11-11T12:01:00Z', uuid: 'review-only',
          message: { role: 'user', content: correction } }) + '\n');
        const designIntent = { user_id: 'review-only', publication: 'unspecified' as const, review_required: true as const };
        if (entry === 'front-door') {
          const amended = await prepareDesignDeliverySource({ ...input, designIntent });
          assert.equal(amended?.intake?.design_intent?.review_required, true);
        } else {
          const amended = await prepareDesignRequestWithSource({ ...request, sessionRef: input.sessionRef, designIntent });
          assert.equal(amended?.intake?.design_intent?.review_required, true);
          assert(!fs.existsSync(stateFile));
        }
        const skipped = await deliverDesignPublication(request, 'direct', async () => assert.fail('用户只要求独审时不能自动增加成文或归档'));
        assert.equal(skipped.status, 'skipped', JSON.stringify(skipped));
        const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        assert.equal(state.decision.mode, 'none');
        assert.equal(state.decision.review_required, true);
        assert.equal(state.draft, undefined);
        assert.equal(state.pending, undefined);
        assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));
      }
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  ...[false, true].map(archiveMayWait => ({
    name: archiveMayWait ? '外部微型直接入口只免等归档时，先签收本地稿再动码' : '外部微型直接前置归档命令真实放行，施工后同正文收尾不重复上传',
    run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-direct-preflight-archive-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const originalInvoke = native.invokeAgentHeadless;
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const feature = 'direct-micro-archive';
      const externalLocator = 'DEMO-8';
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      write(root, 'src/title.ts', 'export const title = "旧文案";\n');
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: user('').id,
        message: { role: 'user', content: `开发 ${externalLocator}，将 src/title.ts 提示修改为新文案。${archiveMayWait ? '本单归档。施工不用等归档回执。' : '归档后施工。'}按特别简单处理。` } }) + '\n');
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', pluginId) }));
      enableArchive(root, frameworkRoot);
      const input = { projectRoot: root, frameworkRoot, feature, sessionRef: path.join(root, nativeFile) + '#' + user('').id };
      const external = await prepareDesignDeliverySource({ ...input, designIntent: { user_id: user('').id, publication: 'archive', source: { locator: externalLocator }, archive_locator: externalLocator, ...(!archiveMayWait ? { archive_before_construction: true } : {}) } });
      assert(external?.intake && external.externalSource && !external.originGap);
      assert.equal(external.intake.control.transport, undefined);
      const route = designDeliveryNextStep({ ...input, externalRequest: external });
      assert.equal(route?.type, 'direct_change');
      assert.equal(route?.publication?.mode, 'archive');
      const projected = route.publication;
      assert('construction_command' in projected! && projected.construction_command);
      const firstStep = route.steps[0];
      assert(firstStep && 'command' in firstStep);
      assert.equal(firstStep.command, projected.construction_command);
      assert.match(projected.construction_command, /--deliver-publication --publication-before-construction --json/);
      assert.match(projected.command ?? '', /--deliver-publication --json/);
      assert(!projected.command?.includes('--publication-before-construction'));
      const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: relative(root, external.requestFile) };
      const document = describeDesignPublication(request)?.document;
      assert.equal(document, relative(root, path.join(external.reportDir, 'AR/story.md')));
      const settings = path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json');
      fs.writeFileSync(settings, '{}');
      const args = { adapter: 'claude', 'adapter-model': 'fixture-model', 'adapter-provider': 'anthropic', 'adapter-model-config': settings };
      let authorCalls = 0;
      const body = '# 提示文案\n\n本单将提示从旧文案改为新文案。\n';
      Object.assign(native, { invokeAgentHeadless: async (plan: Parameters<typeof originalInvoke>[0], _cwd: string, options?: Parameters<typeof originalInvoke>[2]) => {
        authorCalls++;
        const instruction = plan.stdin ?? plan.argv.join(' ');
        if (authorCalls === 1) {
          assert.match(instruction, /施工前只能描述预期/);
          assert.match(fs.readFileSync(path.join(root, 'src/title.ts'), 'utf8'), /旧文案/);
        } else {
          assert.match(instruction, /按当前实际目标核实结果/);
          assert.match(fs.readFileSync(path.join(root, 'src/title.ts'), 'utf8'), /新文案/);
        }
        options?.beforeSpawn?.();
        write(root, document!, body);
        const provider = 'native-direct-story-' + authorCalls;
        const stdout = JSON.stringify({ type: 'result', subtype: 'success', result: '{"status":"ready"}', session_id: provider }) + '\n';
        return { exitCode: 0, stdout, stderr: '', command: plan.label, provider_session_id: provider, completion_observed: true };
      } });
      const first = await deliverDirectDesignPublication({ ...request, beforeConstruction: true }, args);
      assert.equal(first.status, archiveMayWait ? 'local' : 'archived', JSON.stringify(first));
      assert(readPublicationCompletion(request).local_current);
      assert.equal(readPublicationCompletion(request).complete, !archiveMayWait);
      const ticket = path.join(root, 'doc/design-story-example-simulator', externalLocator + '.json');
      assert.equal(fs.existsSync(ticket), !archiveMayWait);
      if (!archiveMayWait) assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
      const runCommand = (beforeConstruction: boolean) => spawnSync(process.execPath,
        [...testCliArgs(path.join(frameworkRoot, 'harness/scripts/check-component-blueprint.ts')), '--project-root', root, '--framework-root', frameworkRoot,
          '--blueprint', feature, '--request-file', request.requestFile, '--deliver-publication', ...(beforeConstruction ? ['--publication-before-construction'] : []), '--json'],
        { cwd: path.join(frameworkRoot, 'harness'), encoding: 'utf8', env: { ...process.env, TS_NODE_PROJECT: path.join(frameworkRoot, 'harness/tsconfig.json') } });
      const release = runCommand(true);
      assert.equal(release.status, 0, release.stdout + release.stderr);
      assert.equal(JSON.parse(release.stdout).status, archiveMayWait ? 'local' : 'archived');
      write(root, 'src/title.ts', 'export const title = "新文案";\n');
      const done = await deliverDirectDesignPublication(request, args);
      assert.equal(done.status, 'archived', JSON.stringify(done));
      assert(done.receipt);
      if (!archiveMayWait) assert.equal(done.receipt, first.receipt);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
      const closeout = runCommand(false);
      assert.equal(closeout.status, 0, closeout.stdout + closeout.stderr);
      assert.equal(JSON.parse(closeout.stdout).receipt, done.receipt);
      assert.equal(authorCalls, 1);
      assert(!fs.existsSync(componentBlueprintPath(root, feature)));
    } finally {
      Object.assign(native, { invokeAgentHeadless: originalInvoke });
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } })),
  ...([{ transport: 'process', retry: false }, { transport: 'session', retry: false }, { transport: 'process', retry: true }, { transport: 'session', retry: true }] as const)
  .map(({ transport, retry }) => ({ name: retry ? `受管微型非 ready 与缺正文均能续派原作者 ${transport}` : `受管微型真实施工与 Story 收尾 ${transport}`, run: async () => {
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const original = native.invokeAgentHeadless;
    const archive = transport === 'session' && !retry;
    const requirement = `开发 DEMO-8，将 src/title.ts 改为新文案。${archive ? '本单归档，归档后施工。' : '不上传。'}跳过单测。明确排除真机。`;
    await withManagedCompact(requirement, async ({ root, manifest, run, events, ticket }) => {
      const runDir = path.resolve(root, manifest.report_dir);
      const phases: string[] = [];
      let publicationCalls = 0;
      const implemented = 'export const title = "新文案";';
      const body = '# 提示文案\n\n提示修改为新文案。\n';
      const invoke: typeof original = async (plan, _cwd, options) => {
        const issued = readExecutionRequestOriginal(runDir)!;
        const phase = issued.request.context.phase;
        phases.push(phase);
        assert(phases.length < (retry ? 10 : 8), phases.join(', '));
        options?.beforeSpawn?.();
        let answer: unknown;
        if (phase === REQUEST_EXPECTATIONS_PHASE) {
          answer = { interpretations: [], items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
            initial_state: '提示为旧文案', action: '查看提示', expected_result: '提示为新文案', close_condition: '提示为新文案' }] };
        } else if (phase === 'work-unit-author') {
          if (archive) assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1, '先读回再施工');
          else assert(publicationCalls > 0, '必交本地 Story 尚未成文就开始施工');
          write(root, 'src/title.ts', implemented + '\n');
          answer = { tools: [{ operation: 'compile' }] };
        } else if (phase === 'work-unit-verifier') {
          answer = { results: [{ status: 'satisfied', expectation: 0, actual: '提示为新文案', evidence: [`src/title.ts#${implemented}`] }] };
        } else if (phase === 'design-publication-author') {
          publicationCalls++;
          assert.match(issued.request.context.instruction ?? '', /无正式蓝图或 CU/);
          const target = issued.request.write_boundary?.domains.find(domain => domain.path.endsWith('/AR/story.md'))?.path;
          assert(target);
          assert.equal(fs.readFileSync(path.join(root, 'src/title.ts'), 'utf8'), 'export const title = "";\n');
          if (retry && publicationCalls === 2) fs.rmSync(path.resolve(root, target), { force: true });
          else write(root, target, body);
          answer = { status: retry && publicationCalls === 1 ? 'draft' : 'ready' };
        } else assert.fail(`微型不应调用 ${phase}`);
        const id = `native-${phase}-${phases.length}`;
        const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(answer), session_id: id }) + '\n';
        fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
        return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: id, completion_observed: true };
      };
      try {
        if (transport === 'process') __testing_setInvokeAgent(invoke);
        else Object.assign(native, { invokeAgentHeadless: invoke });
        for (let attempt = 0; attempt < (retry ? 2 : 1); attempt++) {
          if (transport === 'process') {
            const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
              '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok'] });
            assert.equal(await withRuntimeTest({ root }, () => runtime.run()), retry && attempt === 0 ? 1 : 0, JSON.stringify(events().slice(-3)));
          } else {
            let next = await run({});
            while (next.type === 'phase_execute_request') {
              const requestPath = (next.request as { path: string }).path;
              const context = readSessionExecution(runDir, requestPath)!.request.context;
              const returned = await run({ action: 'execute', requestPath, adapter: context.adapter });
              assert.equal(returned.status, 'passed', JSON.stringify(returned));
              next = await run({});
            }
          }
          if (retry && attempt === 0) {
            const paused = events().filter(event => event.type === 'run_end').at(-1);
            assert.equal(paused?.publication?.status, 'waiting', JSON.stringify(paused));
            assert.match(paused?.publication.reason, /明确的成稿/);
            assert.equal(publicationCalls, 1);
          }
        }
        const end = events().find(event => event.type === 'run_end' && event.status === 'COMPLETED');
        assert.equal(end?.publication?.status, archive ? 'archived' : 'local', JSON.stringify(events().slice(-3)));
        const request = initialDesignRequestOptions(root, frameworkRoot, manifest);
        const publication = JSON.parse(fs.readFileSync(path.resolve(root, path.dirname(request.requestFile), 'publication.json'), 'utf8'));
        assert.equal(publication.decision.mode, archive ? 'archive' : 'local');
        assert.equal(publicationCalls, retry ? 3 : 1, '施工后复用已签收的同版 Story');
        assert.equal(end.publication.document, publication.draft.document.path);
        assert.equal(fs.readFileSync(path.resolve(root, publication.draft.document.path), 'utf8'), body);
        assert.equal(fs.existsSync(componentBlueprintPath(root, manifest.feature)), false);
        assert.equal(fs.existsSync(ticket), archive);
        if (archive) {
          assert.equal(publication.success.payload.basis.kind, 'trivial');
          assert.equal(publication.success.payload.basis.design, undefined);
          assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
        }
      } finally {
        __testing_setInvokeAgent(null);
        Object.assign(native, { invokeAgentHeadless: original });
      }
    }, { trivial: true, execute: true, ...(archive ? { archive: true, intent: { archive_before_construction: true } } : {}) });
  } })),
  { name: '外部单等待解除后，DSH 短答后的本批七项判断可沿原请求和受管续办触发成文', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-source-answer-')));
    const home = root + '-dsh';
    const oldHome = process.env.DSH_HOME;
    process.env.DSH_HOME = home;
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const source = path.join(root, 'provider');
      fs.cpSync(path.join(frameworkRoot, 'extensions', pluginId), source, { recursive: true });
      const rule = path.join(source, 'rules/story-policy.md');
      const policy = path.join(source, 'scripts/story-policy.mjs');
      fs.writeFileSync(policy, fs.readFileSync(policy, 'utf8').replace('if (source) {', 'if (source && source.locator !== "DEMO-42") {'));
      const context = { projectRoot: root, frameworkRoot };
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...context, source }));
      withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...context, ability: pluginId, binding: 'story-policy' }));
      const file = path.join(home, 'sessions/project/session-answer/session.v4.jsonl.zstd');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const append = (row: object) => fs.appendFileSync(file, (zlib as any).zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')));
      append({ type: 'session', version: 4, id: 'session-answer', cwd: root, isSeeded: false, delegationDepth: 0 });
      let seq = 0;
      const message = (role: 'user' | 'assistant', id: string, text: string) => {
        const body = { id, role, content: [{ type: 'text', text }] };
        append({ type: role + '/message', seq: seq++, time: Date.now(), data: role === 'user'
          ? { ...body, source: { kind: 'user' } } : { message: body } });
      };
      const requirement = '请开发 DEMO-42 支付需求。';
      message('user', 'u1', requirement);
      const input = { ...context, feature: blueprintId, sessionRef: file + '#u1' };
      const controls = 'doc/design-story-example-simulator/controls.json';
      write(root, controls, '{"read_credential":false}');
      const waiting = await prepareDesignDeliverySource({ ...input, designIntent: { user_id: 'u1', source: { locator }, publication: 'unspecified' } });
      assert(waiting?.externalSource?.waiting && !waiting.externalSource.materialization);
      message('assistant', 'menu', '材料盘点已完成。\n1. 补充材料\n2. 使用现有材料');
      message('user', 'u2', '本单的材料就这些。');
      write(root, controls, '{}');
      const ready = await prepareDesignDeliverySource(input);
      assert(ready?.externalSource?.materialization && !ready.originGap);
      const request = { ...context, blueprintId, requestFile: relative(root, ready.requestFile) };
      const decision = () => JSON.parse(fs.readFileSync(path.join(ready.reportDir, 'publication.json'), 'utf8')).decision;
      const judgment = (ref: string) => 'Q1=是，Q2=是，Q3=否，依赖结果=否，跨部件=否，预期明确=是，做法唯一=否。依据：' + ref + '。';
      assert.equal(ready.intake?.policy.selected, 'unknown');
      assert.equal(decision().mode, 'none');
      message('assistant', 'other', judgment(relative(root, rule)));
      assert.equal(prepareDesignRequest({ ...request, readonly: true }).intake?.policy.selected, 'unknown');
      const goal = { ...input, adapter: 'deepseek-harness', runId: 'source-answer', runMode: 'attended' as const };
      const { manifest } = prepareGoalModeRun({ ...goal, requirement, externalRequest: ready });
      assert(isInitialDesignManifest(manifest));
      message('assistant', 'judgment', judgment(ready.externalSource.materialization));
      const original = readInitialDesignSource(root, frameworkRoot, manifest);
      assert.equal(original?.intake?.policy.selected, 'medium');
      assert.deepEqual(original?.intake?.user_messages?.map(user => user.id), ['u1']);
      assert.equal(original?.intake?.design_intent?.publication, 'unspecified');
      for (let turn = 0; turn < 2; turn++) {
        await withRuntimeTest({ root }, () => runGoalModeSessionStep(goal));
        assert.equal(decision().mode, 'local');
        assert.equal(decision().rule.required, true);
      }
    } finally {
      if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
    }
  } },
  { name: '无显式意图的本地微型通过异步原入口选规则，局部稿不要求归档绑定', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-rule-trivial-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    const actionModule = require('../../scripts/utils/design-extension-action') as typeof import('../../scripts/utils/design-extension-action');
    const originalAction = actionModule.runDesignExtensionAction;
    const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
    const originalInvoke = native.invokeAgentHeadless;
    let policyCalls = 0;
    Object.assign(actionModule, { runDesignExtensionAction: (...args: Parameters<typeof originalAction>) => {
      if (args[1].purpose === 'rule') policyCalls++;
      return originalAction(...args);
    } });
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      write(root, 'src/title.ts', 'export const title = "旧文案";\n');
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      const text = '将 src/title.ts 的旧文案改为新文案。按特别简单处理。';
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: user('').id,
        message: { role: 'user', content: text } }) + '\n');
      const input = { projectRoot: root, frameworkRoot, feature: blueprintId, sessionRef: path.join(root, nativeFile) + '#' + user('').id };
      assert.equal(await prepareDesignDeliverySource(input), undefined);
      for (const [index, phrase] of ['有人在场。', '本请求改为无人值守，后台继续到结果。'].entries()) {
        const sid = sessionId.slice(0, -1) + (index + 1);
        const file = `.claude-fixture/projects/test/${sid}.jsonl`;
        const id = `no-plugin-${index}`;
        write(root, file, JSON.stringify({ sessionId: sid, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: id,
          message: { role: 'user', content: `修改 src/title.ts 的提示文案。按特别简单处理。${phrase}` } }) + '\n');
        const ordinary = { ...input, feature: id, sessionRef: path.join(root, file) + '#' + id };
        assert.equal(readRequestIntake(ordinary).control.transport?.mode, index === 0 ? 'attended' : 'unattended');
        assert.equal(await prepareDesignDeliverySource(ordinary), undefined);
        assert.equal(designDeliveryNextStep(ordinary)?.type, 'direct_change');
      }
      assert(!fs.existsSync(path.join(root, 'doc/reports/request')), '普通无插件请求未创建业务出版记录');
      const source = path.join(root, 'provider-package');
      fs.cpSync(path.join(frameworkRoot, 'extensions', pluginId), source, { recursive: true });
      const rule = path.join(source, 'rules/story-policy.md');
      fs.writeFileSync(rule, fs.readFileSync(rule, 'utf8').replace('"trivial": false', '"trivial": true'));
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
      assert.equal(await prepareDesignDeliverySource(input), undefined);
      assert.equal(policyCalls, 0);
      const options = { projectRoot: root, frameworkRoot, ability: pluginId };
      withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-policy' }));
      const prepared = await prepareDesignDeliverySource(input);
      assert(prepared?.intake && !prepared.originGap, prepared?.originGap);
      assert.equal(prepared.intake.design_intent, undefined);
      assert.equal(prepared.intake.policy.selected, 'trivial');
      const projected = designDeliveryNextStep({ ...input, externalRequest: prepared });
      assert.equal(projected?.type, 'direct_change');
      assert.equal(projected?.publication?.mode, 'local');
      const first = projected.steps[0];
      assert('command' in first && first.command.includes('--deliver-publication --publication-before-construction'));
      const request = { projectRoot: root, frameworkRoot, blueprintId, requestFile: relative(root, prepared.requestFile) };
      const publication = describeDesignPublication(request);
      assert.equal(publication?.bindings_ready, true);
      assert.equal(publication?.document, relative(root, path.join(prepared.reportDir, 'AR/story.md')));
      assert.equal(policyCalls, 1);
      assert.equal((await prepareDesignDeliverySource(input))?.requestFile, prepared.requestFile);
      assert.equal(policyCalls, 1);
      write(root, 'src/title.ts', 'export const title = "新文案";\n');
      const settings = path.join(process.env.CLAUDE_CONFIG_DIR!, 'settings.json');
      fs.writeFileSync(settings, '{}');
      Object.assign(native, { invokeAgentHeadless: async (plan: Parameters<typeof originalInvoke>[0], _cwd: string, options?: Parameters<typeof originalInvoke>[2]) => {
        assert.match(plan.stdin ?? plan.argv.join(' '), /无正式蓝图或 CU/);
        options?.beforeSpawn?.();
        write(root, publication!.document!, '# 提示文案\n\n旧文案更改为新文案。\n');
        const stdout = JSON.stringify({ type: 'result', subtype: 'success', result: '{"status":"ready"}', session_id: 'native-local-story' }) + '\n';
        return { exitCode: 0, stdout, stderr: '', command: plan.label, provider_session_id: 'native-local-story', completion_observed: true };
      } });
      const result = await deliverDirectDesignPublication(request, { adapter: 'claude', 'adapter-model': 'fixture-model', 'adapter-provider': 'anthropic', 'adapter-model-config': settings });
      assert.equal(result.status, 'local', JSON.stringify(result));
      assert.equal(policyCalls, 1);
      assert(!fs.existsSync(componentBlueprintPath(root, blueprintId)));
      assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:01:00Z',
        type: 'user', uuid: 'refuse-story', message: { role: 'user', content: `继续 ${blueprintId} 的原请求，不要本地 Story。` } }) + '\n');
      const refusal = await prepareDesignDeliverySource({ ...input, designIntent: { user_id: 'refuse-story', publication: 'none', publication_quote: '不要本地 Story' } });
      assert.equal(refusal?.intake?.design_intent?.publication, 'none');
      assert.equal(policyCalls, 2);
      const conflict = await deliverDesignPublication(request, 'direct', async () => assert.fail('真实规则冲突不能要求写作者解决'));
      assert.equal(conflict.status, 'waiting');
      assert.equal(conflict.wait_kind, 'human');
      assert.match(conflict.reason ?? '', /明确不要稿.*必交规则/);
      assert.equal(policyCalls, 2);
      const installedRule = path.join(root, 'doc/extensions', pluginId, 'rules/story-policy.md');
      assert(fs.existsSync(installedRule));
      fs.renameSync(installedRule, installedRule + '.unavailable');
      try {
        const unavailable = await deliverDesignPublication(request, 'direct', async () => assert.fail('规则缺口时不得签收'));
        assert.equal(unavailable.status, 'waiting');
        assert.equal(unavailable.wait_kind, 'external');
        assert.equal(policyCalls, 3);
      } finally { fs.renameSync(installedRule + '.unavailable', installedRule); }
      const sourceOnlyId = 'source-only-with-policy';
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:02:00Z',
        type: 'user', uuid: sourceOnlyId, message: { role: 'user', content: '只拉取 DEMO-8 的材料。' } }) + '\n');
      const sourceOnly = await prepareDesignDeliverySource({ ...input, feature: 'source-only-policy',
        sessionRef: path.join(root, nativeFile) + '#' + sourceOnlyId, designIntent: { user_id: sourceOnlyId, source: { locator: 'DEMO-8' }, source_only: true, publication: 'unspecified' } });
      assert.equal(sourceOnly?.intake?.design_intent?.source_only, true);
      assert(sourceOnly?.externalSource?.materialization);
      assert.equal(policyCalls, 3);
      assert(!fs.existsSync(path.join(sourceOnly.reportDir, 'publication.json')));
      // 只设计没给意图也判一次适用；只核验不触发。
      const designOnlyId = 'design-only-with-policy';
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:02:30Z',
        type: 'user', uuid: designOnlyId, message: { role: 'user', content: '按特别简单处理。只做设计，不要实现。' } }) + '\n');
      const designOnly = { ...input, feature: designOnlyId, sessionRef: path.join(root, nativeFile) + '#' + designOnlyId };
      assert.equal(await prepareDesignDeliverySource({ ...designOnly, verificationOnly: true }), undefined);
      assert.equal(await prepareDesignDeliverySource({ ...designOnly, requestedPhases: ['review'] }), undefined);
      assert.equal(policyCalls, 3);
      const designOnlyRequest = await prepareDesignDeliverySource(designOnly);
      assert.equal(designOnlyRequest?.intake?.design_intent, undefined);
      assert.equal(policyCalls, 4);
      const externalDirectId = 'external-direct-trivial';
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:03:00Z',
        type: 'user', uuid: externalDirectId, message: { role: 'user', content: '开发 DEMO-8，按特别简单处理，目标文件 src/title.ts，不上传。' } }) + '\n');
      const externalInput = { ...input, feature: externalDirectId, sessionRef: path.join(root, nativeFile) + '#' + externalDirectId };
      const external = await prepareDesignDeliverySource({ ...externalInput, designIntent: { user_id: externalDirectId, source: { locator: 'DEMO-8' }, publication: 'unspecified' } });
      assert(external?.externalSource && !external.originGap);
      const direct = designDeliveryNextStep({ ...externalInput, externalRequest: external });
      assert.equal(direct?.type, 'direct_change');
      assert.equal(direct?.publication?.mode, 'local');
      assert.equal(policyCalls, 5);
    } finally {
      Object.assign(actionModule, { runDesignExtensionAction: originalAction });
      Object.assign(native, { invokeAgentHeadless: originalInvoke });
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  { name: 'CodeAgent-shaped attended short delivery completes from independent expectations to current candidate', run: () => codeAgentCompactDelivery('session') },
  { name: 'CodeAgent-shaped attended verifier write rejects its handback and supplies no completion evidence', run: () => codeAgentCompactDelivery('session', true) },
  { name: 'CodeAgent-shaped detached short delivery reuses the signed invocation and archived clean snapshots', run: () => codeAgentCompactDelivery('process') },
  { name: 'delivered short request pins signed ruling sources and accepts only the change in an explicit new request', run: () => codeAgentCompactDelivery('process', false, true, true) },
  { name: 'a same-name new full design reaches its design author without a compact ownership refusal', run: () => codeAgentCompactDelivery('process', false, true, 'full') },
  { name: 'delivered full design remains complete on read and both resume paths after a native correction', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delivered-full-design-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const feature = 'ledger-app-blueprint';
      const source = 'requirements/ledger.md#REQ-LEDGER-REFRESH';
      const requirement = `按复杂处理。使用 ${source}，只做设计，请交付设计稿。`;
      const native = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      write(root, native, JSON.stringify({ type: 'user', uuid: user('').id, sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z',
        message: { role: 'user', content: requirement } }) + '\n');
      const sessionRef = `${path.join(root, native)}#${user('').id}`;
      const externalRequest = await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId: feature, sessionRef,
        requirementSources: [source], designIntent: { user_id: user('').id, design_only: true, publication: 'none' } });
      assert.equal(externalRequest.intake?.policy.blueprint, 'full');
      assert(!externalRequest.originGap, externalRequest.originGap);
      const options = { projectRoot: root, frameworkRoot, feature, adapter: 'claude', sessionRef, runId: 'full-delivery' };
      const prepared = prepareGoalModeRun({ ...options, requirement, requirementSourceFiles: [source], externalRequest });
      assert(isInitialDesignManifest(prepared.manifest));
      const file = componentBlueprintPath(root, feature);
      const featureDir = path.dirname(path.dirname(file));
      for (const entry of fs.readdirSync(featureDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'blueprint' && entry.name !== 'goal-runs') fs.rmSync(path.join(featureDir, entry.name), { recursive: true });
      }
      const draft = YAML.parse(fs.readFileSync(file, 'utf8'));
      draft.discovery.inputs.current_scope_items = externalRequest.currentScopeItems;
      draft.discovery.requirement_traceability[0].item_id = externalRequest.currentScopeItems[0]!.item_id;
      const questioning = path.join(path.dirname(externalRequest.requestFile), 'questioning-output.json');
      write(root, relative(root, questioning), JSON.stringify(ledgerQuestioningFixture()) + '\n');
      draft.review_summary.questioning = questioningOriginalRef(root, questioning);
      refreshBlueprintFingerprints(draft);
      fs.writeFileSync(file, YAML.stringify(draft));
      const run: SessionStep = extra => withRuntimeTest({ root }, () => runGoalModeSessionStep({ ...options, runMode: 'attended', ...extra }));
      const result = await observeDesign(root, prepared.manifest, run);
      assert.equal((result.result as { status?: string })?.status, 'completed', JSON.stringify(result));
      await assertDeliveredRequestBoundary(root, prepared.manifest, path.join(root, native), run);
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  { name: 'independent design comparison corrects a numbered criterion before the author and final verifier receive it', run: () => codeAgentCompactDelivery('session', false, true) },
  { name: 'attended continuation accepts a late same-request ruling but not a transport-only or different-session message', run: () =>
    withManagedCompact('交付入口面板。打开后保留筛选，面板位于内容区一侧。', async ({ root, manifest, run, events }) => {
      const current = await run();
      assert.equal(current.type, 'phase_execute_request');
      const derived = readIndependentRequestExpectations(root, manifest)!;
      const native = path.join(root, '.claude-fixture', 'projects', 'test', `${sessionId}.jsonl`);
      const origin = JSON.parse(fs.readFileSync(native, 'utf8'));
      const accept = async (file: string, id: string, text: string, sid = sessionId) => {
        fs.appendFileSync(file, JSON.stringify({ ...origin, uuid: id, sessionId: sid, message: { role: 'user', content: text } }) + '\n');
        return run({ sessionRef: `${file}#${id}` });
      };
      const ruling = `更正原请求 ${origin.uuid}。面板只放在内容区右侧。`;
      const foreignId = 'aaaaaaaa-2222-4333-8444-bbbbbbbbbbbb';
      const foreign = path.join(path.dirname(native), `${foreignId}.jsonl`);
      await accept(native, 'continue-only', `继续原请求 ${origin.uuid}。`);
      await accept(foreign, 'foreign-ruling', ruling, foreignId);
      assert(!events().some(event => ['continue-only', 'foreign-ruling'].includes(event.user_control?.user?.id)));
      assert.equal(readIndependentRequestExpectations(root, manifest)?.pendingUserSources, undefined);

      await accept(native, 'accepted-ruling', ruling);
      const accepted = events().filter(event => event.type === 'run_start' && event.user_control?.user?.id === 'accepted-ruling');
      assert.equal(accepted.length, 1);
      assert.equal(accepted[0].user_control.run_id, manifest.run_id);
      assert.equal(accepted[0].user_control.user.text, ruling);
      const after = readIndependentRequestExpectations(root, manifest)!;
      assert.equal(after.invokeId, derived.invokeId);
      assert.deepEqual(after.pendingUserSources, [`native:${sessionId}#accepted-ruling`]);
      assert.equal(events().filter(event => event.type === 'agent_invoke_start' && event.phase === REQUEST_EXPECTATIONS_PHASE).length, 1);
      assert.equal(fs.readdirSync(path.dirname(path.resolve(root, manifest.report_dir))).length, 1);
      const replayed = fs.readFileSync(native, 'utf8').replace('只放在内容区右侧', '只放在内容区左侧');
      fs.writeFileSync(native, replayed);
      assert.equal(independentRequestSources(root, manifest).find(source => source.source_ref.endsWith('#accepted-ruling'))?.text, ruling);
    }) },
  { name: 'a refused design ruling returns a concrete correction and unchanged replies do not reissue it', run: () =>
    withManagedCompact('只交付设计。入口面板放在内容区一侧。', async ({ root, manifest, run, events }) => {
      const submit = async (issuedCall: Awaited<ReturnType<SessionStep>>, phase: string, details: string,
        extra: Partial<Parameters<SessionStep>[0]> = {}) => {
        assert.equal(issuedCall.type, 'phase_execute_request');
        const requestPath = (issuedCall.request as { path: string }).path;
        const runDir = path.resolve(root, manifest.report_dir);
        const issued = readSessionExecution(runDir, requestPath)!;
        assert.equal(issued.request.context.phase, phase, issued.request.context.instruction);
        fs.writeFileSync(path.join(path.dirname(requestPath), 'agent-events.jsonl'),
          JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture-independent-claude', result: details }) + '\n');
        fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_settled', phase,
          invoke_id: issued.request.invoke_id, completion_observed: true, readonly_enforced: true, exit_code: 0 }) + '\n');
        await run({ ...extra, requestPath, report: { status: 'passed', phase, details } });
        return issued.request.context.instruction;
      };
      const initial = await run({});
      const expected = { source_ref: independentRequestSources(root, manifest)[0]!.source_ref, initial_state: '入口打开前', action: '打开入口',
        expected_result: '面板位于任一侧', close_condition: '打开入口后有完整的侧边面板' };
      await submit(initial, REQUEST_EXPECTATIONS_PHASE, JSON.stringify({ items: [expected], interpretations: [] }));
      const file = path.join(root, '.claude-fixture', 'projects', 'test', `${sessionId}.jsonl`);
      const origin = JSON.parse(fs.readFileSync(file, 'utf8'));
      const id = 'ruling-position';
      const text = `更正原请求 ${origin.uuid}。面板只放在右侧。`;
      fs.appendFileSync(file, JSON.stringify({ ...origin, uuid: id, message: { role: 'user', content: text } }) + '\n');
      // The author has already included the new source in the design being compared.
      const options = initialDesignRequestOptions(root, frameworkRoot, manifest);
      const design = prepareDesignRequest({ ...options, readonly: true });
      writeCompactDesign(root, design);
      prepareCanonicalBlueprintSource(root, manifest.feature, { requestIntake: design.intake,
        requestSourceItems: design.currentScopeItems, requestExternalSource: false }, { requestFile: design.requestFile });
      assert(bindDesignRequestBlueprint({ ...options, requestFile: relative(root, design.requestFile) }));
      const entry = { sessionRef: `${file}#${id}` };
      const originalComparison = await run(entry);
      const runDir = path.resolve(root, manifest.report_dir);
      const basis = (step: typeof originalComparison) => readSessionExecution(runDir, (step.request as { path: string }).path)!
        .request.context.workInput?.material.segments[1] as { user_sources?: string[] };
      // An issued comparison can finish on its original basis. The newly accepted source needs its own issued basis.
      const hadOriginalComparison = !basis(originalComparison).user_sources?.length;
      if (hadOriginalComparison) await submit(originalComparison, DESIGN_COMPARISON_PHASE, JSON.stringify({ ownership: [], findings: [] }), entry);
      const first = hadOriginalComparison ? await run(entry) : originalComparison;
      assert.match(basis(first).user_sources?.join('') ?? '', /#ruling-position/u);
      const details = JSON.stringify({ ownership: [], findings: [], corrections: [{ ...expected, expectation: 0,
        source_ref: `native:${sessionId}#${id}`, source_anchor: '面板只放在左侧', reason: '按后到裁决订正' }] });
      assert.doesNotMatch(await submit(first, DESIGN_COMPARISON_PHASE, details, entry) ?? '', /上次裁决订正未采信/u);
      assert.match(readIndependentDesignComparison(root, manifest)!.correctionProblems!.join('\n'), /找不到锚点 "面板只放在左侧"/u);
      const fix = await run(entry);
      assert.match(await submit(fix, DESIGN_COMPARISON_PHASE, details, entry) ?? '', /上次裁决订正未采信[\s\S]*独立预期 0[\s\S]*找不到锚点 "面板只放在左侧"/u);
      const waiting = await run(entry);
      assert.notEqual(waiting.type, 'phase_execute_request');
      assert.notEqual((waiting.result as { status?: string })?.status, 'completed');
      assert.equal(events().filter(event => event.type === 'agent_invoke_start' && event.phase === DESIGN_COMPARISON_PHASE).length, hadOriginalComparison ? 3 : 2);
    }, { designOnly: true }) },
  { name: 'process design returns ruling rejection feedback before stopping an identical retry', run: () =>
    withManagedCompact('只交付设计。入口面板放在内容区一侧。', async ({ root, manifest, events }) => {
      const runDir = path.resolve(root, manifest.report_dir);
      const file = path.join(root, '.codeagent-fixture', 'projects', 'test', `${sessionId}.jsonl`);
      const origin = JSON.parse(fs.readFileSync(file, 'utf8'));
      const id = 'ruling-position-process';
      const text = `更正原请求 ${origin.uuid}。面板只放在右侧。`;
      fs.appendFileSync(file, JSON.stringify({ ...origin, uuid: id, message: { role: 'user', content: text } }) + '\n');
      const options = initialDesignRequestOptions(root, frameworkRoot, manifest);
      const design = prepareDesignRequest({ ...options, readonly: true });
      writeCompactDesign(root, design);
      prepareCanonicalBlueprintSource(root, manifest.feature, { requestIntake: design.intake,
        requestSourceItems: design.currentScopeItems, requestExternalSource: false }, { requestFile: design.requestFile });
      assert(bindDesignRequestBlueprint({ ...options, requestFile: relative(root, design.requestFile) }));
      const expected = { source_ref: independentRequestSources(root, manifest)[0]!.source_ref, initial_state: '入口打开前', action: '打开入口',
        expected_result: '面板位于任一侧', close_condition: '打开入口后有完整的侧边面板' };
      const requests: Array<{ phase: string; instruction: string }> = [];
      __testing_setInvokeAgent(async (plan, _cwd, invokeOptions) => {
        const issued = readExecutionRequestOriginal(runDir)!;
        const { phase, instruction } = issued.request.context;
        requests.push({ phase, instruction: instruction ?? '' });
        assert(requests.length <= 3, 'unchanged feedback should not start another comparison');
        assert(phase === REQUEST_EXPECTATIONS_PHASE || phase === DESIGN_COMPARISON_PHASE, phase);
        invokeOptions?.beforeSpawn?.();
        const reply = phase === REQUEST_EXPECTATIONS_PHASE ? { items: [expected], interpretations: [] }
          : { ownership: [], findings: [], corrections: [{ ...expected, expectation: 0, source_ref: `native:${sessionId}#${id}`,
            source_anchor: '面板只放在左侧', reason: '按后到裁决订正' }] };
        const nativeSession = `fixture-${phase}`;
        const raw = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(reply), session_id: nativeSession }) + '\n';
        fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), raw);
        return { exitCode: 0, stdout: raw, stderr: '', command: plan.label, provider_session_id: nativeSession, completion_observed: true };
      });
      try {
        const runtime = new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
          '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok', '--session-ref', `${file}#${id}`] });
        await withRuntimeTest({ root }, () => runtime.run());
        assert.deepEqual(requests.map(request => request.phase), [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, DESIGN_COMPARISON_PHASE]);
        assert.doesNotMatch(requests[1].instruction, /上次裁决订正未采信/u);
        assert.match(requests[2].instruction, /上次裁决订正未采信[\s\S]*找不到锚点 "面板只放在左侧"/u);
        const end = events().filter(event => event.type === 'run_end').at(-1);
        assert.equal(end?.halt_reason, 'executor_waiting');
        assert.match(String(end?.error), /找不到锚点 "面板只放在左侧"/u);
      } finally { __testing_setInvokeAgent(null); }
    }, { designOnly: true, execute: true }) },
  { name: '已发签普通请求写入后按原前像接回，关联只改与禁止修改收窄下次签发但保留产品比较', run: async () => {
    for (const only of [true, false]) await withManagedCompact('完成设计和开发。跳过编译。单测只跑 src/a.test.js 和 src/b.test.js。明确排除真机。', async ({ root, manifest, run }) => {
      const file = 'shared/catalog/value.data';
      const runDir = path.resolve(root, manifest.report_dir);
      write(root, 'src/a.test.js', 'exports.checkA = true;\n');
      write(root, 'src/b.test.js', 'exports.checkB = true;\n');
      const construction = require('../../scripts/utils/work-unit-construction') as typeof import('../../scripts/utils/work-unit-construction');
      const real = construction.runWorkUnitConstruction;
      const selections: Array<{ fixed: boolean | undefined; targets: readonly string[] | undefined }> = [];
      Object.assign(construction, { runWorkUnitConstruction: (input: Parameters<typeof real>[0]) => {
        selections.push({ fixed: input.testTargetsFixed, targets: input.testTargets });
        return real(input);
      } });
      try {
        const first = await run();
        assert.deepEqual(selections.at(-1), { fixed: true, targets: ['src/a.test.js', 'src/b.test.js'] });
        assert.equal(first.type, 'phase_execute_request');
        const requestPath = (first.request as { path: string }).path;
        const issued = readSessionExecution(runDir, requestPath)!;
        assert.equal(issued.request.context.phase, 'work-unit-author');
        assert.equal(workUnitWriteDisposition(issued.request.write_boundary!, file), 'observed');
        write(root, file, '{"result":2}\n');
        const native = path.join(root, '.claude-fixture', 'projects', 'test', `${sessionId}.jsonl`);
        const origin = JSON.parse(fs.readFileSync(native, 'utf8'));
        const userId = 'later-write-scope';
        const text = `更正原请求 ${origin.uuid}。${only ? '只改 src/title.ts。' : `不要改 ${file}。`}单测只跑 src/b.test.js。`;
        fs.appendFileSync(native, JSON.stringify({ ...origin, uuid: userId, message: { role: 'user', content: text } }) + '\n');
        const details = JSON.stringify({ deliver: false });
        write(runDir, path.posix.join(path.posix.dirname(issued.reference.path), 'agent-events.jsonl'),
          JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fixture-scope-author' }) + '\n'
          + JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture-scope-author', result: details }) + '\n');
        fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_settled', phase: 'work-unit-author',
          invoke_id: issued.request.invoke_id, completion_observed: true, exit_code: 0 }) + '\n');
        const handback = await run({ requestPath, report: { status: 'passed', phase: 'work-unit-author', details }, sessionRef: `${native}#${userId}` });
        let next = handback.type === 'phase_execute_request' ? handback : await run({ sessionRef: `${native}#${userId}` });
        if (next.type === 'phase_execute_request' && readSessionExecution(runDir, (next.request as { path: string }).path)?.request.context.phase === DESIGN_COMPARISON_PHASE) next = await run();
        assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
        const narrowed = readSessionExecution(runDir, (next.request as { path: string }).path)!.request;
        assert.equal(narrowed.context.phase, 'work-unit-author');
        assert.deepEqual(selections.at(-1), { fixed: true, targets: ['src/b.test.js'] });
        assert.equal(workUnitWriteDisposition(narrowed.write_boundary!, file), 'denied');
        assert.equal(workUnitWriteDisposition(narrowed.write_boundary!, 'src/title.ts'), 'allowed');
        assert.equal(workUnitWriteDisposition(narrowed.write_boundary!, 'src/other.ts'), only ? 'denied' : 'allowed');
        assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), '{"result":2}\n');
        const current = captureWorkUnitCandidate(root, manifest.feature, manifest.run_id);
        write(root, file, '{"result":1}\n');
        assert.notEqual(captureWorkUnitCandidate(root, manifest.feature, manifest.run_id), current);
        write(root, file, '{"result":2}\n');
        assert.equal(captureWorkUnitCandidate(root, manifest.feature, manifest.run_id), current);
      } finally { Object.assign(construction, { runWorkUnitConstruction: real }); }
    }, { scopedSource: true });
  } },
  ...(['only', 'excluded'] as const).map(last => ({
    name: `原请求后续三条真实改选即使末次重复原文也按最新单文件裁决签发 ${last}`,
    run: () => withManagedCompact('完成设计和开发。不要改 src/value.js。跳过编译。跳过单测。明确排除真机。', async ({ root, manifest, run }) => {
      const runDir = path.resolve(root, manifest.report_dir);
      const first = await run();
      assert.equal(first.type, 'phase_execute_request', JSON.stringify(first));
      const requestPath = (first.request as { path: string }).path;
      const issued = readSessionExecution(runDir, requestPath)!;
      assert.equal(issued.request.context.phase, 'work-unit-author');
      assert.equal(workUnitWriteDisposition(issued.request.write_boundary!, 'src/value.js'), 'denied');
      const native = path.join(root, '.claude-fixture', 'projects', 'test', `${sessionId}.jsonl`);
      const origin = JSON.parse(fs.readFileSync(native, 'utf8'));
      const other = last === 'only' ? 'excluded' : 'only';
      const messages = [last, other, last].map((role, index) => ({ ...origin, uuid: `later-file-correction-${index}`,
        timestamp: `2026-11-11T12:0${index + 1}:00Z`, message: { role: 'user',
          content: `更正原请求 ${origin.uuid}。${role === 'only' ? '只改 src/value.js。参考 src/title.ts。' : '不要改 src/value.js。'}` } }));
      for (const message of messages) fs.appendFileSync(native, JSON.stringify(message) + '\n');
      const userId = messages.at(-1)!.uuid;
      const details = JSON.stringify({ deliver: false });
      write(runDir, path.posix.join(path.posix.dirname(issued.reference.path), 'agent-events.jsonl'),
        JSON.stringify({ type: 'system', subtype: 'init', session_id: 'fixture-scope-author' }) + '\n'
        + JSON.stringify({ type: 'result', subtype: 'success', session_id: 'fixture-scope-author', result: details }) + '\n');
      fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_settled', phase: 'work-unit-author',
        invoke_id: issued.request.invoke_id, completion_observed: true, exit_code: 0 }) + '\n');
      const handback = await run({ requestPath, report: { status: 'passed', phase: 'work-unit-author', details }, sessionRef: `${native}#${userId}` });
      let next = handback.type === 'phase_execute_request' ? handback : await run({ sessionRef: `${native}#${userId}` });
      if (next.type === 'phase_execute_request' && readSessionExecution(runDir, (next.request as { path: string }).path)?.request.context.phase === DESIGN_COMPARISON_PHASE) next = await run();
      const accepted = readInitialDesignSource(root, frameworkRoot, manifest)?.intake?.user_messages?.filter(message => messages.some(item => item.uuid === message.id));
      assert.deepEqual(accepted?.map(message => message.id), messages.map(message => message.uuid));
      assert.equal(accepted?.[0].text, accepted?.[2].text);
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const signed = readSessionExecution(runDir, (next.request as { path: string }).path)!.request;
      if (last === 'only') assert.equal(signed.context.phase, 'work-unit-author');
      assert.equal(workUnitWriteDisposition(signed.write_boundary!, 'src/value.js'), last === 'only' ? 'allowed' : 'denied',
        'the latest accepted file-specific correction controls the next real signature');
      assert.equal(workUnitWriteDisposition(signed.write_boundary!, 'src/title.ts'), 'denied');
    }, { scopedSource: true }),
  })),
  { name: '真实原请求模块 Scope 笔误更正后原 Goal 能重派给作者', run: () => {
    const scope = (names: string) => `\n\n## Scope\n\`\`\`yaml\nin_scope_modules: [${names}]\nout_of_scope_modules: []\nrationale: 本次范围\n\`\`\`\n`;
    const pay = 'packages/pay/src/main/ets/Pay.ets', card = 'packages/card/src/main/ets/Card.ets';
    return withManagedCompact('完成设计和开发。跳过编译。跳过单测。明确排除真机。' + scope('Payy'), async ({ root, manifest, run, events }) => {
      const runDir = path.resolve(root, manifest.report_dir);
      const first = await run();
      assert.equal(first.type, 'goal_session_result', JSON.stringify(first));
      assert.match(JSON.stringify(first), /Payy.*未找到/u);
      const native = path.join(root, '.claude-fixture', 'projects', 'test', `${sessionId}.jsonl`);
      const origin = JSON.parse(fs.readFileSync(native, 'utf8'));
      const corrected = { ...origin, uuid: 'correct-module-scope', timestamp: '2026-11-11T12:01:00Z', message: {
        role: 'user', content: `更正原请求 ${origin.uuid} 的 Scope。` + scope('Pay') } };
      fs.appendFileSync(native, JSON.stringify(corrected) + '\n');
      let next = await run({ sessionRef: `${native}#${corrected.uuid}` });
      if (next.type === 'phase_execute_request' && readSessionExecution(runDir, (next.request as { path: string }).path)?.request.context.phase === DESIGN_COMPARISON_PHASE) next = await run();
      const accepted = readInitialDesignSource(root, frameworkRoot, manifest)?.intake?.user_messages?.find(message => message.id === corrected.uuid);
      assert.equal(accepted?.text, corrected.message.content);
      assert(events().some(event => event.type === 'run_start' && event.user_control?.user?.id === corrected.uuid
        && event.user_control.user.text === corrected.message.content), 'the original Goal accepted the exact native correction');
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const issued = readSessionExecution(runDir, (next.request as { path: string }).path)!.request;
      assert.equal(issued.context.phase, 'work-unit-author');
      assert.equal(workUnitWriteDisposition(issued.write_boundary!, pay), 'allowed');
      assert.equal(workUnitWriteDisposition(issued.write_boundary!, card), 'denied');
    }, { ordinary: true, setupCandidate: root => {
      write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'Scope fixture', project_profile: { name: 'hmos-app' } }));
      write(root, 'build-profile.json5', JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'Pay', srcPath: './packages/pay' }, { name: 'Card', srcPath: './packages/card' }] }));
      write(root, pay, 'export const pay = 1;\n'); write(root, card, 'export const card = 1;\n');
    } });
  } },
  { name: 'negative paths in a native request leave other product files writable and positive only paths still limit the author', run: async () => {
    for (const limited of [false, true]) await withManagedCompact(`完成设计和开发。不要改 src/value.js。${limited ? '只改 src/title.ts。' : ''}`,
      async ({ root, manifest, run }) => {
        const next = await run();
        assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
        if (next.type !== 'phase_execute_request') return;
        const request = readSessionExecution(path.resolve(root, manifest.report_dir), (next.request as { path: string }).path)?.request;
        assert.equal(request?.context.phase, 'work-unit-author');
        const boundary = request?.write_boundary;
        assert(boundary);
        assert(workUnitMayWritePath(boundary, 'src/title.ts'));
        assert(!workUnitMayWritePath(boundary, 'src/value.js'));
        assert.equal(workUnitMayWritePath(boundary, 'src/another.ts'), !limited);
      }, { scopedSource: true });
  } },
  { name: '本单入口受理五种主动归档，三种产品功能清单和六种开发请求沿原交付', run: async () => {
    const archive = [
      '用单号 DEMO-42 做设计，需要归档',
      '请用单号 DEMO-42 做设计，记得归档',
      '用单号 DEMO-42 完成设计和归档',
      '用单号 DEMO-42 做设计，并把 Story 归档',
      '取单 DEMO-42 做设计，做完帮我归档一下',
    ];
    const productActions = [
      '用单号 DEMO-42 做设计。这个需求是给消息列表加置顶、归档、删除三个操作',
      '用单号 DEMO-42 做设计，补充：列表项长按后支持置顶，归档，删除',
      '用单号 DEMO-42 做设计，范围包含：置顶；归档；删除',
    ];
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-publication-routing-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const nativeFile = '.claude-fixture/projects/test/' + sessionId + '.jsonl';
      const installed = () => {
        withExtensionWrite(root, frameworkRoot, () => changeExtension('install', {
          projectRoot: root, frameworkRoot, source: path.join(frameworkRoot, 'extensions', pluginId) }));
        enableArchive(root, frameworkRoot);
      };
      let index = 0;
      async function check(requirement: string, publication: 'archive' | 'none', designOnly = false) {
        const userId = 'native-route-' + ++index;
        const id = blueprintId + '-' + index;
        write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user',
          uuid: userId, message: { role: 'user', content: '按小型处理。' + requirement } }) + '\n');
        const sessionRef = path.join(root, nativeFile) + '#' + userId;
        const designIntent: DesignIntentProposal | undefined = requirement.includes(locator) || designOnly ? {
          user_id: userId, publication, ...(requirement.includes(locator) ? { source: { locator } } : {}),
          ...(publication === 'archive' ? { archive_locator: locator } : {}), ...(designOnly ? { design_only: true } : {}),
        } : undefined;
        const prepared = await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId: id, sessionRef, designIntent });
        assert(!prepared.originGap, prepared.originGap);
        const requestFile = relative(root, prepared.requestFile);
        const input = { projectRoot: root, frameworkRoot, blueprintId: id, requestFile };
        const routed = describeDesignPublication(input);
        assert(routed, requirement);
        assert.equal(routed.mode, publication, requirement);
        assert.equal(routed.design_only, designOnly, requirement);
        assert(routed.summary.includes(requirement), JSON.stringify(routed));
        assert(routed.summary.includes(designOnly ? '交付止于设计' : '沿原交付终点'), JSON.stringify(routed));
        if (publication === 'archive') assert.equal(routed.bindings_ready, true, requirement);
        else {
          assert.equal(routed.command, undefined, JSON.stringify(routed));
          const result = await deliverDesignPublication(input, 'construction', async () => assert.fail('未要求归档不应派发业务写作'));
          assert.equal(result.status, 'skipped', JSON.stringify(result));
        }
      }
      for (const requirement of developmentRequests.slice(0, 4)) await check(requirement, 'none');
      await check('只做设计，不要实现。', 'none', true);
      installed();
      for (const requirement of [...productActions, ...developmentRequests.slice(4)]) await check(requirement, 'none');
      for (const requirement of archive) await check(requirement, 'archive');
      await check('用单号 DEMO-42，只做设计并归档。', 'archive', true);
      assert.equal(fs.existsSync(path.join(root, 'doc/design-story-example-simulator', locator + '.json')), false);
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  { name: '短设计正式绑定才派业务稿，未知写只读恢复，首次读回放行后收口冲突保留施工', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-publication-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const requirement = '按小型处理。用 design-story-example 的单号 DEMO-42 完成设计并归档。随后施工。';
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z',
        type: 'user', uuid: user('').id, message: { role: 'user', content: requirement } }) + '\n');
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot,
        source: path.join(frameworkRoot, 'extensions', pluginId) }));
      enableArchive(root, frameworkRoot);
      const sessionRef = path.join(root, nativeFile) + '#' + user('').id;
      const source = { plugin_id: pluginId, locator };
      const originalIntent: DesignIntentProposal = { user_id: user('').id, source, publication: 'archive', archive_locator: locator, archive_before_construction: true };
      const frontDoor = await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId, sessionRef, designIntent: originalIntent });
      assert(!frontDoor.originGap, frontDoor.originGap);
      assert.equal(frontDoor.intake?.design_intent?.archive_before_construction, true);
      const input = { projectRoot: root, frameworkRoot, blueprintId, requestFile: relative(root, frontDoor.requestFile) };
      write(root, 'src/title.ts', 'export const title = "";\n');
      const { blueprint, canonical, update } = writeCompactDesign(root, frontDoor);
      const story = relative(root, path.resolve(root, canonical, '../../AR/story.md'));
      let authorCalls = 0;
      let body = '# 钱包首页入口\n\n验收 AC-1。\n';
      const author: Parameters<typeof deliverDesignPublication>[2] = async (instruction, guard) => {
        authorCalls++;
        assert(instruction.includes('附带成果的专用作者'));
        assert(instruction.includes('AC-1'));
        assert.deepEqual(guard.resolution.domains.map(domain => domain.path), [story]);
        write(root, story, body);
        return reviewOutcome(root, path.join(frontDoor.reportDir, 'publication-author'), 'design-publication-author', authorCalls, guard, { status: 'ready' });
      };
      assert.equal((await deliverDesignPublication(input, 'construction', author)).status, 'waiting');
      assert.equal(authorCalls, 0);
      assert(bindDesignRequestBlueprint(input));
      const original = JSON.parse(fs.readFileSync(path.join(root, nativeFile), 'utf8'));
      const append = (id: string, text: string) => fs.appendFileSync(path.join(root, nativeFile),
        JSON.stringify({ ...original, uuid: id, message: { role: 'user', content: text } }) + '\n');
      const accept = (id: string, publication: 'archive' | 'none', archiveOverride?: DesignIntentProposal['archive_override']) =>
        prepareDesignRequestWithSource({ ...input, sessionRef, designIntent: { user_id: id, source, publication,
          ...(publication === 'archive' ? { archive_locator: locator, ...(id === 'approved-publication' ? { archive_before_construction: true } : {}) } : { publication_quote: '先不要写 DEMO-42 的业务稿' }), ...(archiveOverride ? { archive_override: archiveOverride } : {}) } });
      append('another-request', '请归档。');
      await assert.rejects(accept('another-request', 'archive'), /指向本单/);
      assert.equal(authorCalls, 0);
      const simulator = 'doc/design-story-example-simulator';
      const ticket = path.join(root, simulator, locator + '.json');
      append('older-publication', '产品已批准。请归档 DEMO-42。');
      append('conditional-publication', '先不要写 DEMO-42 的业务稿，归档要等我批准');
      await accept('conditional-publication', 'none');
      for (const stage of ['direct', 'closeout', 'direct'] as const) {
        const repeated = await deliverDesignPublication(input, stage, author);
        assert.equal(repeated.status, 'skipped', JSON.stringify(repeated));
      }
      await assert.rejects(accept('older-publication', 'archive'), /最新的真实用户消息/);
      append('another-ticket', '产品已批准。请归档 DEMO-7。');
      await assert.rejects(accept('another-ticket', 'archive'), /指向本单/);
      const afterInvalid = await deliverDesignPublication(input, 'direct', author);
      assert.equal(afterInvalid.status, 'skipped');
      assert(!fs.existsSync(ticket));
      assert.equal(authorCalls, 0);

      append('approved-publication', '产品已批准。请归档 DEMO-42。归档读回后再施工。');
      await accept('approved-publication', 'archive');
      write(root, simulator + '/controls.json', '{"disconnect_after_write":true}');
      const first = await deliverDesignPublication(input, 'construction', author);
      assert.equal(first.status, 'waiting', JSON.stringify(first));
      assert.equal(first.reason, 'demo_write_unconfirmed', fs.readFileSync(path.join(frontDoor.reportDir, 'publication.json'), 'utf8'));
      assert.equal(readPublicationCompletion(input).complete, false);
      assert.equal(readPublicationCompletion(input).local_current, true, '渠道回执未确认时，正式本地稿仍已交付');
      assert.equal(authorCalls, 1);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);

      const resumed = await deliverDesignPublication(input, 'construction', author);
      assert.equal(resumed.status, 'archived', JSON.stringify(resumed));
      assert.equal(readPublicationCompletion(input).complete, true);
      assert.equal(authorCalls, 1);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);

      const revise = async () => {
        blueprint.revision++;
        update();
        assert.equal((await deliverDesignPublication(input, 'closeout', author)).status, 'waiting');
        // This case exercises the publication consumer after the compact design owner has re-signed.
        const request = JSON.parse(fs.readFileSync(frontDoor.requestFile, 'utf8'));
        delete request.blueprint;
        fs.writeFileSync(frontDoor.requestFile, JSON.stringify(request));
        assert(bindDesignRequestBlueprint(input));
      };
      await revise();
      const unchanged = await deliverDesignPublication(input, 'direct', author);
      assert.equal(unchanged.status, 'archived', JSON.stringify(unchanged));
      assert.equal(unchanged.receipt, resumed.receipt);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
      await revise();
      body += '\n验收期间保留原入口。\n';
      write(root, simulator + '/controls.json', '{}');
      const remote = JSON.parse(fs.readFileSync(ticket, 'utf8'));
      fs.writeFileSync(ticket, JSON.stringify({ ...remote, revision: 'v3', body: '第三方正文' }));
      append('archive-new-version', '归档 DEMO-42 的更新稿。');
      await accept('archive-new-version', 'archive');
      // 上一版的读回不能放行改版后的设计：开工前置按当前稿件重新办理。
      assert.equal((await deliverDesignPublication(input, 'construction', author)).reason, 'version_conflict');
      assert.equal(authorCalls, 3);
      const closeout = await deliverDesignPublication(input, 'closeout', author);
      assert.equal(closeout.reason, 'version_conflict', JSON.stringify(closeout));
      assert.equal(readPublicationCompletion(input).complete, false);
      assert.equal(authorCalls, 3);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).body, '第三方正文');
      const sha = createHash('sha256').update(stableStringify([createHash('sha256').update('第三方正文').digest('hex'), []])).digest('hex');
      const correction = closeout.unlock_condition?.split('\n').at(-1);
      assert.equal(correction, `DEMO-42 确认归档覆盖远端版本 "v3" SHA-256 ${sha}。`);
      append('user-deny-overwrite', 'DEMO-42 继续归档，但不同意覆盖第三方正文。');
      await accept('user-deny-overwrite', 'archive');
      const refused = await deliverDesignPublication(input, 'closeout', author);
      assert.equal(refused.reason, 'version_conflict', JSON.stringify(refused));
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).body, '第三方正文');
      append('same-approval-other-wording', '我同意用本单 Story 覆盖远端。DEMO-42 的归档基线为 v3，摘要 ' + sha + '。');
      const alternative = await accept('same-approval-other-wording', 'archive', { revision: 'v3', sha256: sha });
      assert.deepEqual(alternative.intake?.design_intent?.archive_override, { revision: 'v3', sha256: sha });
      append('wrong-remote-version', correction!.replace('"v3"', '"v4"'));
      await accept('wrong-remote-version', 'archive', { revision: 'v4', sha256: sha });
      assert.equal((await deliverDesignPublication(input, 'closeout', author)).reason, 'version_conflict');
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).body, '第三方正文');
      append('user-overwrite', correction!);
      await accept('user-overwrite', 'archive', { revision: 'v3', sha256: sha });
      const corrected = await deliverDesignPublication(input, 'closeout', author);
      assert.equal(corrected.status, 'archived', JSON.stringify(corrected));
      assert.equal(authorCalls, 3);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).body, body);
      prepareDesignRequest({ ...input, userDeadlineAt: '2025-01-01T00:00:00Z' });
      const expired = await deliverDesignPublication(input, 'direct', author);
      assert.equal(expired.status, 'waiting', JSON.stringify(expired));
      assert.match(expired.reason ?? '', /截止/);
      assert.equal(authorCalls, 3);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 2);
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  { name: '零 CU 完整设计须准入，业务稿取得整份同版评审而且仅本地交付', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-publication-full-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const id = 'ledger-app-blueprint';
      const requirement = 'requirements/ledger.md#REQ-LEDGER-REFRESH';
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user',
        uuid: user('').id, message: { role: 'user', content: `按复杂处理。使用 ${requirement} 完成设计，只生成本地 Story。` } }) + '\n');
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot,
        source: path.join(frameworkRoot, 'extensions', pluginId) }));
      const request = await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId: id, requirementSources: [requirement],
        sessionRef: path.join(root, nativeFile) + '#' + user('').id, designIntent: { user_id: user('').id, publication: 'local' } });
      assert(!request.originGap, request.originGap);
      const file = componentBlueprintPath(root, id);
      const feature = path.dirname(path.dirname(file));
      for (const entry of fs.readdirSync(feature, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name !== 'blueprint') fs.rmSync(path.join(feature, entry.name), { recursive: true });
      }
      const draft = YAML.parse(fs.readFileSync(file, 'utf8'));
      draft.discovery.inputs.current_scope_items = request.currentScopeItems;
      draft.discovery.requirement_traceability[0].item_id = request.currentScopeItems[0]!.item_id;
      const questioning = path.join(path.dirname(request.requestFile), 'questioning-output.json');
      const answer = JSON.stringify(ledgerQuestioningFixture()) + '\n';
      write(root, relative(root, questioning), answer);
      draft.review_summary.questioning = questioningOriginalRef(root, questioning);
      refreshBlueprintFingerprints(draft);
      const admitted = YAML.stringify(draft);
      draft.review_summary.admission.status = 'blocker';
      fs.writeFileSync(file, YAML.stringify(draft));
      const input = { projectRoot: root, frameworkRoot, blueprintId: id, requestFile: relative(root, request.requestFile) };
      let calls = 0;
      let writeOutside = true;
      const author: Parameters<typeof deliverDesignPublication>[2] = async (instruction, guard) => {
        calls++;
        const review = blueprintReviewPath(root, id);
        assert(instruction.includes(relative(root, review)));
        const text = fs.readFileSync(review, 'utf8');
        assert.match(text, /revision: 2/);
        assert.match(text, /change_units: \[\]/);
        write(root, relative(root, path.join(feature, 'AR/story.md')), '# 账本交付\n');
        if (writeOutside) write(root, 'outside.md', '未经授权的新根文件\n');
        return reviewOutcome(root, path.join(request.reportDir, 'publication-author'), 'design-publication-author', calls, guard, { status: 'ready' });
      };
      assert.equal((await deliverDesignPublication(input, 'direct', author)).status, 'waiting');
      assert.equal(calls, 0);
      fs.writeFileSync(file, admitted);
      fs.appendFileSync(questioning, ' ');
      const rejected = await deliverDesignPublication(input, 'direct', author);
      assert.equal(rejected.status, 'waiting', JSON.stringify(rejected));
      assert.match(rejected.reason ?? '', /本单正文以外的变化.*outside\.md/);
      fs.unlinkSync(path.join(root, 'outside.md'));
      writeOutside = false;
      const full = await deliverDesignPublication(input, 'direct', author);
      assert.equal(full.status, 'local', JSON.stringify(full));
      assert.equal(calls, 2);
      assert.equal(fs.existsSync(path.join(root, 'doc/design-story-example-simulator')), false);
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  { name: '仅设计交付先把开放对照交原设计作者并收到实际答复', run: () =>
    withManagedCompact('只做设计，请交付设计稿', async ({ events, run }) => {
      const next = await run();
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const requestPath = (next.request as { path: string }).path;
      const signed = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
      assert.equal(signed.context.phase, 'initial-design-author');
      assert.match(signed.context.instruction, /展示入口未写出最近使用的初态。/);
      assert.match(signed.context.instruction, /重新打开入口可看见已保存的最近使用状态。/);
      assert(!signed.write_boundary.domains.some((item: { kind: string }) => item.kind === 'source'));
      assert(!events().some(event => event.type === 'run_end' && event.status === 'COMPLETED'));
      await run({ requestPath, report: { status: 'passed', phase: signed.context.phase,
        details: '核了原合同的既有最近使用行为。保留原设计，候选执行需实际从已保存初态打开入口复核。' } });
      const end = await run();
      assert.equal(end.type, 'goal_session_result', JSON.stringify(end));
      assert(events().some(event => event.type === 'run_end' && event.completion_target === 'design' && event.status === 'COMPLETED'));
      assert(events().every(event => event.phase !== 'work-unit-author'));
    }, { designOnly: true, withFinding: true }) },
  { name: '受管短蓝图局部修订发布同一请求绑定并可继续施工', run: () =>
    withManagedCompact('完成设计和开发', async ({ root, manifest, run }) => {
      const runDir = path.resolve(root, manifest.report_dir);
      const events = path.join(runDir, 'events.jsonl');
      const source = readInitialDesignSource(root, frameworkRoot, manifest)!;
      const draftFile = path.join(runDir, 'design-repair/component-blueprint.yaml');
      const control = ensureRunControl(runDir, manifest.run_id);
      const owner = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'compact-writer', lease_ms: 60_000 });
      assert(owner.ok);
      const native = 'fixture-compact-writer';
      let record: Array<{ file: string; line: string }> | undefined;
      const emit = (event: Record<string, unknown>) => {
        const line = JSON.stringify({ ...event, ts: new Date().toISOString(), run_id: manifest.run_id }) + '\n';
        fs.appendFileSync(events, line);
        record?.push({ file: events, line });
      };
      emit({ type: 'run_start', session_started_at: new Date().toISOString() });
      const item = { class: 'B2' as const, check: 'construction:local-design', codes: ['view:development/node:change'], artifacts: [componentBlueprintPath(root, blueprintId)],
        basis: '原承诺需要明确重新打开原入口才能观察已保存结果。', needs: ['写回对应可观察的结果。'] };
      const result = await runUnattendedDesignRepair({ projectRoot: root, frameworkRoot, feature: blueprintId, requirement: manifest.requirement,
        requestSource: source, designTarget: designRepairTarget(root, blueprintId), phase: 'initial-design', runId: manifest.run_id, reportDir: manifest.report_dir,
        brief: { class: 'B2', items: [item] }, signature: 'fixture-compact-design-repair', heldFeatureLock: null, runtimeWrites: [manifest.report_dir],
        emit, registerLockRelease: () => undefined, recordEventLines: () => {
          const current: NonNullable<typeof record> = [];
          record = current;
          return () => { record = undefined; return current; };
        },
        invoke: async (purpose, instruction, guard) => {
          assert.equal(purpose, 'author');
          assert.match(instruction, /重新打开原入口/);
          assert(guard);
          const invokeId = 'compact-author';
          const invocationDir = path.join(runDir, 'phases/design-repair-author', invokeId);
          fs.mkdirSync(invocationDir, { recursive: true });
          const issued = writePhaseExecutionRequestMaterial({
            context: { ...workUnitExecutionInputs(manifest, purpose, root), runId: manifest.run_id, feature: blueprintId, workflowId: 'obligation-driven', track: 'full',
              chain: ['design-repair-author'], phase: 'design-repair-author', attemptId: invokeId, owner: { ...owner.token, kind: 'session' },
              projectRoot: root, frameworkRoot, runDir, reportDir: manifest.report_dir, adapter: 'claude',
              adapterModel: adapterModelBinding(manifest.adapter_model_pin), instruction,
              executionRole: 'author', runtimeFacts: { receiptRequired: false, resume: false, successor: false }, childEnv: {} },
            invokeId, purpose, issuedAt: new Date().toISOString(), timeoutMs: 0, gateTimeoutMs: 0, cleanupReserveMs: 0,
            preSnapshot: guard.pre, writeBoundary: { ...guard.resolution, feature: blueprintId, phaseOrder: [],
              domains: guard.resolution.domains ?? [], diagnostics: [], unresolvedSourcePhases: [] },
            snapshotOptions: guard.options,
          });
          emit({ type: 'agent_invoke_start', phase: 'design-repair-author', invoke_id: invokeId, purpose, handoff_request: issued.reference });
          const draft = YAML.parse(fs.readFileSync(draftFile, 'utf8'));
          draft.design_views[0].nodes[0].acceptance.criteria[0].expected_result = '重新打开后可见已保存的最近使用状态';
          // A device-preparation declaration left in place does not hold a no-CU repair open (plan 0dad87e7 §3.2a).
          const unitRow = (draft.design_views as Array<{ nodes?: Array<{ acceptance?: { criteria?: Array<Record<string, unknown>> } }> }>)
            .flatMap(view => view.nodes ?? []).flatMap(node => node.acceptance?.criteria ?? []).find(row => row.ut_layer === 'unit');
          assert(unitRow, JSON.stringify(draft.design_views[0].nodes[0].acceptance));
          unitRow.device_focus = '设备上再看一遍';
          assert(blueprintDeclaredAcceptanceIssues(root, blueprintId, draft).length);
          fs.writeFileSync(draftFile, YAML.stringify(draft));
          fs.writeFileSync(path.join(invocationDir, 'agent-events.jsonl'), JSON.stringify({ type: 'result', subtype: 'success',
            session_id: native, result: '已修正验收真源。' }) + '\n');
          emit({ type: 'agent_invoke_end', phase: 'design-repair-author', invoke_id: invokeId, purpose, status: 'passed', exit_code: 0, provider_session_id: native });
          return { started: true, ok: true, status: 'passed', detail: '已修正验收真源。', invokeId,
            preSnapshot: guard.pre, postSnapshot: capturePhaseInvocationSnapshot(guard.resolution, guard.options) };
        },
        recheckReadiness: () => ({ ready: readInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest }).kind === 'construction' }),
      });
      assert.equal(result.outcome, 'published', JSON.stringify(result));
      assert.equal(result.recovered, true, JSON.stringify(result));
      const canonical = YAML.parse(fs.readFileSync(componentBlueprintPath(root, blueprintId), 'utf8'));
      assert.equal(canonical.revision, 2);
      assert.equal(canonical.review_summary?.admission, undefined);
      const bound = JSON.parse(fs.readFileSync(source.requestFile, 'utf8')).blueprint;
      assert.equal(bound.ref.revision, 2);
      assert.equal(readInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest }).request?.frame, 'small');
      releaseRunOwner(runDir, owner.token);
      const resumed = await run();
      assert.equal(resumed.type, 'phase_execute_request', JSON.stringify(resumed));
      const issued = readSessionExecution(runDir, (resumed.request as { path: string }).path)!;
      assert.equal(issued.request.context.phase, 'work-unit-author');
      assert.equal(issued.request.context.provider_session_id, native, issued.request.context.instruction);
    }) },
  ...developmentRequests.map((requirement, index) => ({
    name: '原交付签发实际源码施工 — ' + requirement,
    run: () => withManagedCompact(requirement, async ({ ticket, events, run }) => {
      const next = await run();
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const signed = JSON.parse(fs.readFileSync((next.request as { path: string }).path, 'utf8'));
      assert.equal(signed.context.phase, 'work-unit-author');
      assert(signed.write_boundary.domains.some((domain: { path: string; kind: string }) => domain.path === 'src/title.ts' && domain.kind === 'source'));
      assert(workUnitMayWritePath(signed.write_boundary, 'src/title.ts'));
      assert.notEqual(workUnitWriteDisposition(signed.write_boundary, 'shared/catalog/value.data'), 'denied');
      assert(!signed.write_boundary.domains.some((domain: { path: string; userOnly?: boolean }) => domain.path === 'src/title.ts' && domain.userOnly));
      assert(events().every(event => event.type !== 'run_end' || event.status !== 'COMPLETED'));
      assert.equal(fs.existsSync(ticket), false);
    }, index === 0 ? { withoutIntent: true } : {}),
  })),
  ...([
    { name: '默认前置及设备缺证', order: '', runToWait: true },
    { name: '工程缺证等待时完成获准归档', order: '归档 DEMO-42。施工不等归档回执。', archive: true, runToWait: true },
    { name: '转述不授权独立施工', order: '同事说，Story 审读期间可以先编码。' },
    { name: '跨单不授权独立施工', order: 'DEMO-43 的 Story 审读期间可以先编码。' },
    { name: '明确并行后补齐 Story', order: '开发 DEMO-42，Story 审读期间可以先编码。', mayCode: true, runToWait: true },
    { name: '问句不授权独立施工', order: 'Story 审读期间可以先编码吗？' },
    { name: '否定句不授权独立施工', order: '不是说审读期间可以先编码。' },
    { name: '只免等归档回执时仍先签收本地 Story', order: '本单归档。施工不用等归档回执。', archive: true },
  ] as { name: string; order: string; mayCode?: boolean; archive?: true; runToWait?: boolean }[])
    .map(({ name, order, mayCode, archive, runToWait }) => ({ name: '必交 Story：' + name, run: () =>
      withManagedCompact('开发 DEMO-42，要求 Story 独立审读。' + (archive ? '' : '不上传。') + order, async ({ root, manifest, run, events, ticket }) => {
        const options = initialDesignRequestOptions(root, frameworkRoot, manifest);
        for (const binding of ['story-policy', 'story-validation']) withExtensionWrite(root, frameworkRoot, () =>
          changeExtension('enable', { projectRoot: root, frameworkRoot, ability: pluginId, binding }));
        const first = runToWait ? undefined : await run();
        if (first) assert.equal(first.phase, DESIGN_PUBLICATION_AUTHOR, JSON.stringify(first));
        if (!runToWait && !archive) return;
        const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
        const previous = native.invokeAgentHeadless;
        let review = 0;
        let constructionCalls = 0;
        const invoke: typeof previous = async (plan, _cwd, settings) => {
          const runDir = path.resolve(root, manifest.report_dir);
          const issued = readExecutionRequestOriginal(runDir)!;
          const phase = issued.request.context.phase;
          settings?.beforeSpawn?.();
          let answer: object = { status: 'ready' };
          if (phase === REQUEST_EXPECTATIONS_PHASE) answer = { interpretations: [], items: [{ source_ref: independentRequestSources(root, manifest)[0]!.source_ref,
            initial_state: '打开钱包前', action: '打开入口', expected_result: '显示最近使用', close_condition: '看到最近使用' }] };
          else if (phase === DESIGN_COMPARISON_PHASE) answer = { ownership: [], findings: [] };
          else if (phase === DESIGN_PUBLICATION_AUTHOR) write(root, 'doc/features/publication-demo/AR/story.md', '# 钱包入口\n\nAC-1：预计打开入口可见最近使用。\n');
          else if (phase === DESIGN_PUBLICATION_VERIFIER) {
            review++;
            answer = { status: 'ready', findings: [] };
            const saved = JSON.parse(fs.readFileSync(path.resolve(root, options.reportDir, 'publication.json'), 'utf8'));
            assert.equal(saved.validation.result.validation.status, 'pass', JSON.stringify(saved.validation));
          } else if (phase === 'work-unit-author') {
            if (mayCode || constructionCalls++ > 0) {
              assert.equal(review, mayCode ? 0 : 1);
              const stdout = JSON.stringify({ type: 'result', subtype: 'error', result: 'device_policy_unset：尚无获准测试设备', session_id: 'fixture-construction' }) + '\n';
              fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), stdout);
              return { exitCode: 1, stdout, stderr: 'device_policy_unset：尚无获准测试设备', command: plan.label,
                completion_observed: false, provider_session_id: 'fixture-construction' };
            }
            assert.equal(review, 1);
            const publication = readPublicationStatus(options);
            assert.equal(publication.complete, !archive, JSON.stringify(publication));
            assert(publication.review.current, JSON.stringify(publication));
            assert(!fs.existsSync(ticket), '未要求先归档时施工前只需完成本地写审');
            write(root, 'src/title.ts', 'export const title = "最近使用";\n');
            answer = { deliver: true };
          } else {
            answer = { results: [{ expectation: 0, status: 'missing_evidence', actual: 'device_policy_unset，尚未获得设备原件', evidence: [] }] };
          }
          const id = 'fixture-' + phase;
          const stdout = JSON.stringify({ type: 'result', subtype: 'success', result: JSON.stringify(answer), session_id: id }) + '\n';
          fs.writeFileSync(path.join(runDir, path.dirname(issued.reference.path), 'agent-events.jsonl'), stdout);
          return { exitCode: 0, stdout, stderr: '', command: plan.label, completion_observed: true, provider_session_id: id,
            readonly_enforced: issued.request.write_boundary?.executionRole === 'verifier' };
        };
        if (runToWait) __testing_setInvokeAgent(invoke);
        else Object.assign(native, { invokeAgentHeadless: invoke });
        try {
          if (runToWait) {
            assert.equal(await withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--project-root', root, '--framework-root', frameworkRoot,
              '--feature', manifest.feature, '--resume', manifest.run_id, '--foreground-ok'] }).run()), 1);
          }
          let next = first;
          const story = [DESIGN_PUBLICATION_AUTHOR, DESIGN_PUBLICATION_VERIFIER];
          const phases = archive && !runToWait ? story : [];
          for (const phase of phases) {
            assert(next && next.phase === phase, `expected ${phase}, got ${next?.phase}`);
            const returned = await run({ action: 'execute', requestPath: (next.request as { path: string }).path });
            assert.equal(returned.status, 'passed', JSON.stringify(returned));
            next = await run();
          }
          assert(!events().some(event => event.type === 'run_end' && event.status === 'COMPLETED'));
          const publication = readPublicationStatus(options);
          assert.equal(publication.complete, !archive || runToWait === true, JSON.stringify(publication));
          assert(publication.review.current, JSON.stringify(publication));
          if (archive && runToWait) {
            assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
            const stopped = events().filter(event => event.type === 'run_end').at(-1);
            assert.deepEqual([stopped?.status, stopped?.run_wait_kind, stopped?.publication?.status], ['HALTED', 'external', 'archived']);
          } else if (archive) {
            assert.equal(next?.phase, 'work-unit-author', JSON.stringify(next));
            assert(!fs.existsSync(ticket), '首次施工前不得越过用户要求的归档顺序');
          }
          if (mayCode) assert(events().some(event => event.type === 'run_end' && event.status === 'HALTED'
            && event.publication?.status === 'local' && event.run_disposition === 'WAITING'), JSON.stringify(events().slice(-4)));
          assert.equal(review, 1);
        } finally {
          __testing_setInvokeAgent(null);
          Object.assign(native, { invokeAgentHeadless: previous });
        }
      }, { execute: true, claude: true, reviewRequired: true, compactAcceptanceLayer: 'device', archive }),
    })),
  { name: '同文同单后继按实际出版原件与工程辅助材料区分变更', run: () =>
    withManagedCompact('开发 DEMO-43，交付本地 Story 并独立审读，不上传。跳过编译。跳过单测。明确排除真机。目标文件 src/title.ts。', async ({ root, manifest }) => {
      const controls = 'doc/design-story-example-simulator/controls.json';
      const original = initialDesignRequestOptions(root, frameworkRoot, manifest);
      const first = readInitialDesignSource(root, frameworkRoot, manifest)!;
      const nativeFile = first.intake!.session_ref.split('#')[0];
      const text = first.intake!.user.text;
      const design = componentBlueprintPath(root, manifest.feature);
      const originalDesign = fs.readFileSync(design, 'utf8');
      const issueStory = async (goal: InitialDesignGoalManifest, label: string) => {
        const input = initialDesignRequestOptions(root, frameworkRoot, goal);
        const asAuthor: PublicationExecutor = async (instruction, guard) => {
          const target = 'doc/features/publication-demo/AR/story.md';
          const word = readInitialDesignSource(root, frameworkRoot, goal)!.publicationMaterialSources!.find(file => file.endsWith('.docx'));
          assert(word && instruction.includes(word));
          write(root, target, '# 已核需求\n\n当前资料 ' + label + '。\n');
          return reviewOutcome(root, path.resolve(root, goal.report_dir), DESIGN_PUBLICATION_AUTHOR, 1, guard, { status: 'ready' });
        };
        const asReader: PublicationExecutor = async (_instruction, guard) =>
          reviewOutcome(root, path.resolve(root, goal.report_dir), DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [] });
        const result = await deliverDesignPublication(input, 'construction', asAuthor, path.resolve(root, goal.report_dir), asReader);
        assert.equal(result.status, 'local', JSON.stringify(result));
      };
      await issueStory(manifest, 'v1');
      let predecessor = manifest;
      for (const [version, dropMaterial] of [['v2', false], ['v2', false], ['v2', true]] as const) {
        const id = 'successor-of-' + predecessor.run_id;
        const sessionRef = nativeFile + '#' + id;
        fs.appendFileSync(nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: new Date().toISOString(), type: 'user',
          uuid: id, message: { role: 'user', content: text } }) + '\n');
        const previous = readInitialDesignSource(root, frameworkRoot, predecessor)!;
        write(root, controls, JSON.stringify({ publication_originals: version,
          ...(dropMaterial ? { unavailable_materials: ['publication-reading.md'] } : {}) }));
        const options = { projectRoot: root, frameworkRoot, feature: manifest.feature, sessionRef, adapter: manifest.adapter!,
          requirement: text, runId: id, supersede: [predecessor.run_id],
          designIntent: { user_id: id, publication: 'local', source: { locator: 'DEMO-43' }, review_required: true } as const };
        const externalRequest = await prepareDesignDeliverySource(options);
        assert(externalRequest?.externalSource && !externalRequest.originGap, externalRequest?.originGap);
        const prepared = prepareGoalModeRun({ ...options, externalRequest });
        assert(isInitialDesignManifest(prepared.manifest));
        const current = readInitialDesignSource(root, frameworkRoot, prepared.manifest)!;
        assert.equal(prepared.manifest.successor_of, predecessor.run_id);
        assert.equal(prepared.manifest.requirement, predecessor.requirement);
        assert.notEqual(current.externalSource?.materialization, previous.externalSource?.materialization);
        assert.notEqual(current.requestFile, original.requestFile);
        const observed = readInitialDesignDelivery({ ...options, manifest: prepared.manifest });
        if (dropMaterial) {
          assert.notEqual(current.engineeringIdentity, previous.engineeringIdentity);
          assert.equal(observed.kind, 'author');
          assert.deepEqual(current.replacedSourceItems, previous.currentScopeItems);
        } else {
          assert.equal(current.engineeringIdentity, previous.engineeringIdentity);
          assert.equal(observed.kind, 'construction', JSON.stringify(observed.issues));
          assert.deepEqual(current.currentScopeItems, previous.currentScopeItems);
          assert(bindDesignRequestBlueprint(initialDesignRequestOptions(root, frameworkRoot, prepared.manifest)));
          if (predecessor === manifest) {
            assert.equal(readPublicationStatus(initialDesignRequestOptions(root, frameworkRoot, prepared.manifest)).review.current, false);
            await issueStory(prepared.manifest, 'v2');
          } else {
            const input = initialDesignRequestOptions(root, frameworkRoot, prepared.manifest);
            await prepareDesignPublication(input);
            const reused = readPublicationStatus(input);
            assert(reused.complete && reused.review.current, JSON.stringify(reused));
          }
          assert.equal(fs.readFileSync(design, 'utf8'), originalDesign, '仅出版换件保留已准入设计');
        }
        predecessor = prepared.manifest;
      }
    }, { explicitLocal: true, reviewRequired: true, sourceLocator: 'DEMO-43', scopedSource: root =>
      write(root, 'doc/design-story-example-simulator/controls.json', '{"publication_originals":"v1"}') }) },
  { name: '受管只做设计并归档等待首次真实读回后结束，零施工', run: () =>
    withManagedCompact('用单号 DEMO-42，只做设计并归档', async ({ root, manifest, ticket, events, run }) => {
      const controls = 'doc/design-story-example-simulator/controls.json';
      write(root, controls, '{"disconnect_after_write":true}');
      const first = await run();
      assert.equal(first.type, 'phase_execute_request', JSON.stringify(first));
      const requestPath = (first.request as { path: string }).path;
      const runDir = path.resolve(root, manifest.report_dir);
      const issued = readSessionExecution(runDir, requestPath);
      const boundary = issued?.request.write_boundary;
      assert(issued && boundary);
      const signed = issued.request;
      assert.equal(signed.context.phase, 'design-publication-author');
      const domains = boundary.domains;
      assert(!domains.some(domain => domain.kind === 'source' || domain.path === 'src/title.ts'));
      const story = domains.find(domain => domain.path.endsWith('/AR/story.md'))?.path;
      assert(story);
      const body = '# 钱包入口\n\n验收 AC-1。\n';
      const bindingSnapshot = capturePhaseBinding(runDir, issued);
      assert(bindingSnapshot);
      const log = path.join(runDir, 'events.jsonl');
      const { owner } = signed.context;
      fs.appendFileSync(log, JSON.stringify({ type: 'agent_process_bound', run_id: manifest.run_id, phase: signed.context.phase,
        invoke_id: signed.invoke_id, owner_id: owner.owner_id, owner_epoch: owner.epoch, binding_snapshot: bindingSnapshot }) + '\n');
      write(root, story, body);
      fs.writeFileSync(sessionReportInputPath(runDir, issued), JSON.stringify({ status: 'passed', phase: signed.context.phase, details: '{"status":"ready"}' }));
      const handback = await run({ requestPath, action: 'execute' });
      assert.equal(handback.type, 'goal_session_report_received', JSON.stringify(handback));
      assert.equal(handback.status, 'passed', JSON.stringify(handback));
      assert.match(String(handback.next_command), /--next/);
      assert(!fs.existsSync(path.join(path.dirname(requestPath), 'design-result.json')));
      assert.equal(fs.existsSync(ticket), false);

      const continuation = await run();
      assert.equal(continuation.type, 'goal_session_result', JSON.stringify(continuation));
      assert(events().some(event => event.type === 'run_end' && event.status === 'HALTED' && event.publication?.reason === 'demo_write_unconfirmed'), JSON.stringify(events()));
      assert(!events().some(event => event.type === 'run_end' && event.status === 'COMPLETED'));
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
      write(root, controls, '{}');
      await run();
      assert(events().some(event => event.type === 'run_end' && event.status === 'COMPLETED' && event.completion_target === 'design'
        && event.publication?.status === 'archived' && fs.existsSync(path.join(root, event.publication.receipt))), JSON.stringify(events()));
      assert.deepEqual(events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase),
        [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'design-publication-author']);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).body, body);
      assert.equal(fs.readFileSync(path.join(root, 'src/title.ts'), 'utf8'), 'export const title = "";\n');
      assert.equal(projectInitialDesignDelivery({ projectRoot: root, frameworkRoot, manifest }).complete, true);
    }, { archive: true, designOnly: true }) },
  { name: '受管要求归档并施工时等待首次读回，恢复后签发真正源码施工', run: () =>
    withManagedCompact('用单号 DEMO-42 做设计，先归档再实现', async ({ root, ticket, events, run }) => {
      const controls = 'doc/design-story-example-simulator/controls.json';
      write(root, controls, '{"disconnect_after_write":true}');
      const first = await run();
      assert.equal(first.type, 'phase_execute_request', JSON.stringify(first));
      const requestPath = (first.request as { path: string }).path;
      const signed = JSON.parse(fs.readFileSync(requestPath, 'utf8'));
      assert.equal(signed.context.phase, 'design-publication-author');
      const story = signed.write_boundary.domains.find((domain: { path: string }) => domain.path.endsWith('/AR/story.md'))?.path;
      assert(story);
      write(root, story, '# 钱包入口\n\n验收 AC-1。\n');
      await run({ requestPath, report: { status: 'passed', phase: signed.context.phase, details: '{"status":"ready"}' } });
      assert.deepEqual(events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase),
        [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'design-publication-author']);
      assert(events().some(event => event.publication?.reason === 'demo_write_unconfirmed'), JSON.stringify(events()));
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);

      write(root, controls, '{}');
      const next = await run();
      assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
      const implementation = JSON.parse(fs.readFileSync((next.request as { path: string }).path, 'utf8'));
      assert.equal(implementation.context.phase, 'work-unit-author');
      assert(implementation.write_boundary.domains.some((domain: { path: string; kind: string }) =>
        domain.path === 'src/title.ts' && domain.kind === 'source'));
      assert.deepEqual(events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase),
        [REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE, 'design-publication-author', 'work-unit-author']);
      assert.equal(JSON.parse(fs.readFileSync(ticket, 'utf8')).write_count, 1);
    }, { archive: true, intent: { archive_before_construction: true } }) },
  { name: '原 Goal 固定特别简单又要求正式设计归档时等待真实裁决，零施工派发', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-publication-goal-')));
    const oldHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
      const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
      const requirement = '按特别简单处理。只做设计并归档本单。';
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user',
        uuid: user('').id, message: { role: 'user', content: requirement } }) + '\n');
      const sessionRef = path.join(root, nativeFile) + '#' + user('').id;
      const options = { projectRoot: root, frameworkRoot, feature: blueprintId, adapter: 'claude', sessionRef, runId: 'trivial-publication' };
      const original = await prepareDesignRequestWithSource({ ...options, blueprintId, designIntent: {
        user_id: user('').id, publication: 'none', design_only: true } });
      const prepared = prepareInitialDesignRun({ ...options, requirement, sourceRequestFile: relative(root, original.requestFile) });
      assert.equal(prepared.manifest.feature, blueprintId);
      await withRuntimeTest({ root }, () => runGoalModeSessionStep({ ...options, runMode: 'attended' }));
      const events = fs.readFileSync(path.join(prepared.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert(!events.some(event => event.type === 'agent_invoke_start'), JSON.stringify(events));
      assert(events.some(event => event.type === 'run_end' && event.status === 'HALTED' && /固定为特别简单/.test(event.halt_guidance)), JSON.stringify(events));
    } finally {
      if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = oldHome;
      fs.rmSync(root, { recursive: true, force: true });
    }
  } },
  { name: '原 Goal 已绑定短设计时按原用户顺序签发独立施工，依赖归档的施工等待首次读回', run: async () => {
    const requests = [
      { dependent: true, instruction: '请先归档再开始施工，但要等我批准。' },
      { dependent: false, instruction: '先编码，请归档本单，等我批准。' },
    ];
    for (const { dependent, instruction } of requests) {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-publication-order-')));
      const oldHome = process.env.CLAUDE_CONFIG_DIR;
      process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
      try {
        fs.cpSync(path.join(__dirname, '../fixtures/component-blueprint/valid'), root, { recursive: true });
        write(root, 'src/title.ts', 'export const title = "";\n');
        const requirement = '按小型处理。用 design-story-example 的单号 DEMO-42 做设计。施工目标 src/title.ts。' + instruction;
        const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
        const record = { sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user',
          uuid: user('').id, message: { role: 'user', content: requirement } };
        write(root, nativeFile, JSON.stringify(record) + '\n');
        const sessionRef = path.join(root, nativeFile) + '#' + record.uuid;
        withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot,
          source: path.join(frameworkRoot, 'extensions', pluginId) }));
        enableArchive(root, frameworkRoot);
        const source = { plugin_id: pluginId, locator };
        const frontDoor = await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId, sessionRef,
          designIntent: { user_id: record.uuid, source, publication: 'none', ...(dependent ? { construction_waits_for_approval: true, archive_before_construction: true } : {}) } });
        assert(!frontDoor.originGap, frontDoor.originGap);
        const requestFile = relative(root, frontDoor.requestFile);
        const options = { projectRoot: root, frameworkRoot, feature: blueprintId, adapter: 'claude', runId: 'compact-publication-order' };
        const prepared = prepareInitialDesignRun({ ...options, sessionRef, requirement, sourceRequestFile: requestFile });
        const original = prepareDesignRequest({ projectRoot: root, frameworkRoot, blueprintId, requestFile, readonly: true });
        writeCompactDesign(root, original);
        prepareCanonicalBlueprintSource(root, blueprintId, { requestIntake: original.intake,
          requestSourceItems: original.currentScopeItems, requestExternalSource: true }, { requestFile: original.requestFile });
        assert(bindDesignRequestBlueprint({ projectRoot: root, frameworkRoot, blueprintId, requestFile }));

        const ticket = path.join(root, `doc/design-story-example-simulator/${locator}.json`);
        const events = () => fs.readFileSync(path.join(prepared.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
        const invocations = () => events().filter(event => event.type === 'agent_invoke_start' && ![REQUEST_EXPECTATIONS_PHASE, DESIGN_COMPARISON_PHASE].includes(event.phase));
        const run = (ref: string) => observeDesign(root, prepared.manifest,
          extra => withRuntimeTest({ root }, () => runGoalModeSessionStep({ ...options, sessionRef: ref, runMode: 'attended', ...extra })));
        const first = await run(sessionRef);
        assert.equal(fs.existsSync(ticket), false);
        if (!dependent) {
          assert.equal(first.type, 'phase_execute_request', JSON.stringify(first));
          assert.deepEqual(invocations().map(event => event.phase), ['work-unit-author']);
          const signed = JSON.parse(fs.readFileSync((first.request as { path: string }).path, 'utf8'));
          assert(signed.write_boundary.domains.some((domain: { path: string; kind: string }) => domain.path === 'src/title.ts' && domain.kind === 'source'));
          continue;
        }
        const unexpected = first.request as { path: string } | undefined;
        assert.equal(first.type, 'goal_session_result', unexpected ? JSON.parse(fs.readFileSync(unexpected.path, 'utf8')).context.instruction : JSON.stringify(first));
        assert.equal(invocations().length, 0);
        assert(events().some(event => event.type === 'run_end' && event.status === 'HALTED' && event.run_wait_kind === 'human' && /批准条件/.test(event.halt_guidance)
          && /construction_waits_for_approval:false.*原 Goal/.test(event.halt_guidance) && event.publication === undefined), JSON.stringify(events()));

        const approval = { ...record, uuid: 'approved-archive', timestamp: '2026-11-11T12:01:00Z',
          message: { role: 'user', content: '已批准归档 DEMO-42，完成读回后可以开工。' } };
        fs.appendFileSync(path.join(root, nativeFile), JSON.stringify(approval) + '\n');
        await prepareDesignRequestWithSource({ projectRoot: root, frameworkRoot, blueprintId, sessionRef, requestFile,
          designIntent: { user_id: approval.uuid, source, publication: 'archive', archive_locator: locator, construction_waits_for_approval: false } });
        const approved = await run(sessionRef);
        assert.equal(approved.type, 'phase_execute_request', JSON.stringify(approved));
        assert.deepEqual(invocations().map(event => event.phase), ['design-publication-author']);
        assert.equal(fs.existsSync(ticket), false);
      } finally {
        if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
        else process.env.CLAUDE_CONFIG_DIR = oldHome;
        fs.rmSync(root, { recursive: true, force: true });
      }
    }
  } },
];

export function runAll() { return runUnitCasesAsync(cases); }
