import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { mock } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { inflateSync } from 'node:zlib';
import { loadInstanceExtensions } from '../../extension-loader';
import { validateRequirementSourceMaterialization } from '../../scripts/utils/blueprint-host-seams';
import { DESIGN_SOURCE_TIMING, resolveDesignExtensionBindings, runDesignExtensionAction, extensionActionInputs, REQUEST_DELIVERY_TIMING } from '../../scripts/utils/design-extension-action';
import { stableStringify } from '../../scripts/utils/evidence-bytes';
import { inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { enableArchive, putPlugin } from './extension-test-fixture';

const frameworkRoot = path.resolve(__dirname, '../../..');
const pluginId = 'design-story-example';
const source = path.join(frameworkRoot, 'extensions', pluginId);
const returnScript = 'export default input => ({ status: "success", data: input });';
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const collectionHash = (documentSha: string, attachments: { remote_name: string; sha256: string }[] = []) =>
  hash(stableStringify([documentSha, attachments]));

function archiveTransport(root: string, payload: object, recoverOnly = false, outputRoot = 'doc/feature') {
  return { ...payload, operation_id: hash(stableStringify(payload)), project_root: root, output_root: outputRoot,
    receipt_path: 'doc/receipt.json', recover_only: recoverOnly };
}

function publicationBindings(root: string) {
  enableArchive(root, frameworkRoot);
  const bindings = [...resolveDesignExtensionBindings(root, 'author', pluginId), ...resolveDesignExtensionBindings(root, 'external_write', pluginId)];
  const archive = bindings.find(binding => binding.id === 'archive-story')!;
  const writing = bindings.find(binding => binding.id === 'story-writing')!;
  assert.equal(archive.document, undefined);
  assert.equal(writing.document, 'AR/story.md');
  return { archive, publicationPath: 'doc/feature/' + writing.document };
}

function installFigures(root: string) {
  const options = { projectRoot: root, frameworkRoot, ability: pluginId };
  withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
  const initial = [...resolveDesignExtensionBindings(root, 'author', pluginId), ...resolveDesignExtensionBindings(root, 'external_write', pluginId)];
  assert.equal(initial.find(binding => binding.id === 'story-writing')?.enabled, true);
  assert.equal(initial.find(binding => binding.id === 'story-writing-figures')?.enabled, false);
  assert.equal(resolveDesignExtensionBindings(root, 'tool', pluginId)[0]?.enabled, false);
  for (const [action, binding] of [['disable', 'story-writing'], ['enable', 'story-writing-figures'], ['enable', 'story-render']] as const) {
    withExtensionWrite(root, frameworkRoot, () => changeExtension(action, { ...options, binding }));
  }
  const writing = resolveDesignExtensionBindings(root, 'author', pluginId).find(binding => binding.id === 'story-writing-figures')!;
  assert(writing.enabled);
  assert.equal(writing.document, 'AR/story.md');
  assert.deepEqual(writing.writePaths?.filter(item => item.delivery === 'archive').map(item => [item.path, item.remote_name]), [
    ['AR/figures/payment.svg', 'payment.svg'], ['AR/figures/exception.svg', 'exception.svg'], ['AR/attachments', undefined],
  ]);
  assert.deepEqual(writing.writePaths?.filter(item => item.editor_source_required).map(item => item.path), [
    'AR/figures/payment.svg', 'AR/figures/exception.svg', 'AR/figures/state.svg',
  ]);
  return resolveDesignExtensionBindings(root, 'tool', pluginId)[0];
}

function graphPaths(outputRoot: string, name: string) {
  return { sourcePath: `${outputRoot}/AR/story-src/figures/${name}.json`, svg: `${outputRoot}/AR/figures/${name}.svg`,
    png: `${outputRoot}/AR/story-src/views/${name}.png` };
}

function graphInput(root: string, outputRoot: string, name: string) {
  const { sourcePath, svg, png } = graphPaths(outputRoot, name);
  return { project_root: root, output_root: outputRoot, document: `${outputRoot}/AR/story.md`,
    request_file: `${outputRoot}/request.json`, input: [sourcePath], output: [svg, png],
    allowed_writes: [{ path: `${outputRoot}/AR/story-src/views`, match: 'prefix' },
      { path: svg, match: 'exact' }], scratch_dir: `${outputRoot}/scratch` };
}

function pngPixels(image: Buffer) {
  assert(image.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])));
  const parts: Buffer[] = [];
  for (let offset = 8; offset < image.length;) {
    const length = image.readUInt32BE(offset);
    if (image.toString('ascii', offset + 4, offset + 8) === 'IDAT') parts.push(image.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  return inflateSync(Buffer.concat(parts));
}

/** Decode the generated RGB PNG and compare it with every visible SVG rectangle. */
function assertSameDrawing(root: string, svg: string, png: string) {
  const image = fs.readFileSync(path.join(root, png));
  const vector = fs.readFileSync(path.join(root, svg), 'utf8');
  const width = image.readUInt32BE(16);
  const height = image.readUInt32BE(20);
  assert(vector.includes(`width="${width}" height="${height}"`));
  const actual = pngPixels(image);
  const stride = 1 + width * 3;
  const expected = Buffer.alloc(stride * height);
  const rectangles = [...vector.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)" fill="(#[a-f0-9]{6})"\/>/g)];
  assert(rectangles.length > 50, 'the sample should render real visible label glyphs');
  for (const [, x, y, w, h, color] of rectangles) {
    const rgb = Buffer.from(color.slice(1), 'hex');
    for (let row = Number(y); row < Number(y) + Number(h); row++) {
      for (let column = Number(x); column < Number(x) + Number(w); column++) {
        rgb.copy(expected, row * stride + 1 + column * 3);
      }
    }
  }
  assert(actual.equals(expected), 'PNG must display the same figure as the actual SVG');
}

/** The official DOCX fixtures are stored OOXML packages. Read their actual parts. */
function storedOfficeParts(bytes: Buffer) {
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    assert.equal(bytes.readUInt16LE(offset + 6) & 8, 0, 'fixture part has no deferred size');
    assert.equal(bytes.readUInt16LE(offset + 8), 0, 'fixture part is stored');
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.toString('utf8', offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength + extraLength;
    const end = start + size;
    assert(end <= bytes.length && !files.has(name));
    files.set(name, bytes.subarray(start, end));
    offset = end;
  }
  assert.equal(bytes.readUInt32LE(offset), 0x02014b50, 'fixture has a ZIP central directory');
  return files;
}

async function inHost(run: (root: string) => void | Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-design-extension-')));
  try { await run(root); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function write(root: string, file: string, bytes: string) {
  const target = path.join(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
}

function readJson(root: string, file: string) {
  return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
}

async function waitForFile(root: string, file: string) {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (fs.existsSync(path.join(root, file))) return;
    await delay(20);
  }
  assert.fail('expected subprocess output: ' + file);
}

const cases = [
  { name: '取材与归档时点只消费自己的包内资源且保留原设计作者动作', run: () => inHost(root => {
    const sourceAction = { at: DESIGN_SOURCE_TIMING, kind: 'action', ref: 'fetch.mjs' };
    const publishAction = { at: REQUEST_DELIVERY_TIMING, purpose: 'external_write', kind: 'action', ref: 'archive.mjs' };
    const writing = { at: REQUEST_DELIVERY_TIMING, purpose: 'author', kind: 'knowledge', ref: 'write.md', document: 'AR/story.md' };
    putPlugin(root, 'sample', { declaration: { bindings: {
      fetch: sourceAction, publish: publishAction, guide: writing,
      wrong_resource: { ...sourceAction, ref: 'tool' },
      wrong_timing: { ...sourceAction, document: 'AR/story.md' },
      escape: { ...sourceAction, ref: '../another/fetch.mjs' },
      override: sourceAction,
      old_design: { at: 'component-design.before_discovery@1', kind: 'action', ref: 'old' },
    }, provides: { skills: { old: 'skills/old/SKILL.md' } } },
    selection: { binding_overrides: { override: { at: 'harness.pre_phase@1', phase: 'spec' } } },
    files: { 'fetch.mjs': returnScript, 'archive.mjs': returnScript, 'write.md': '# guide', 'skills/old/SKILL.md': '# old' } });
    putPlugin(root, 'wrong', { declaration: { bindings: {
      wrong_path: { ...writing, document: '../requirement.md' },
      wrong_archive: { ...publishAction, document: 'AR/story.md' },
      wrong_knowledge: { ...writing, ref: 'fetch.mjs' },
    } }, files: { 'fetch.mjs': returnScript, 'archive.mjs': returnScript, 'write.md': '# guide' } });

    const rows = loadInstanceExtensions(root).bindings;
    assert.deepEqual(rows.filter(row => row.enabled).map(row => [row.id, row.resource, row.document]), [
      ['fetch', 'hook_script', undefined], ['publish', 'hook_script', undefined],
      ['guide', 'knowledge_file', 'AR/story.md'], ['old_design', 'skill', undefined],
    ]);
    assert.equal(rows.find(row => row.id === 'fetch')?.hookEvent, undefined);
    assert.equal(rows.filter(row => row.issue).length, 7);
    const inspect = inspectInstanceExtensions(root, frameworkRoot);
    assert(inspect.rows.some(row => row.bindingId === 'fetch' && row.state === 'scheduled' && /统一前门/.test(row.consumer)));
    assert(inspect.rows.some(row => row.bindingId === 'guide' && /写作作者/.test(row.consumer)));
    assert(inspect.rows.some(row => row.bindingId === 'publish' && /协调器/.test(row.consumer)));
  }) },
  { name: '官方规则须经宿主显式启用，按已有规模和来源判断本地成文且不调用平台', run: () => inHost(async root => {
    const options = { projectRoot: root, frameworkRoot, ability: pluginId };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    assert(loadInstanceExtensions(root).manualSkills.some(skill => skill.skillId === 'story'));
    const binding = () => resolveDesignExtensionBindings(root, 'rule', pluginId)[0];
    const review = () => resolveDesignExtensionBindings(root, 'review', pluginId)[0];
    const input = { project_root: root, request_file: 'doc/request.json', subject_id: 'issue-206', scale: 'small',
      intent: { publication: 'unspecified' }, user_messages: [{ id: 'u1', text: '修复本地 ISSUE-206' }],
      source_refs: [], material_sources: [] };
    assert.equal(binding().enabled, false);
    assert.equal(review().id, 'story-review');
    assert.equal(review().enabled, true);
    assert.equal(review().resource, 'knowledge_file');
    assert.equal(review().document, undefined);
    assert.equal(review().writePaths, undefined);
    assert.equal((await runDesignExtensionAction(root, binding(), input)).reason, 'binding_unavailable');
    assert.equal((await runDesignExtensionAction(root, review(), input)).reason, 'binding_unavailable');
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-policy' }));
    assert.equal(binding().enabled, true);

    for (const [scale, required] of [['trivial', false], ['small', false], ['medium', true], ['complex', true]] as const) {
      const outcome = await runDesignExtensionAction(root, binding(), { ...input, scale });
      assert(outcome.status === 'success', JSON.stringify(outcome));
      assert.equal(outcome.required, required);
      assert.equal(outcome.review_required, false);
      assert.equal(outcome.display_required, undefined);
      assert.deepEqual(outcome.rule_refs, ['rules/story-policy.md']);
      assert.equal(typeof outcome.reason, 'string');
      assert(fs.existsSync(path.join(binding().rootDir, 'rules/story-policy.md')));
    }
    for (const [locator, scale, publication] of [['DEMO-7', 'small', 'unspecified'], ['DEMO-8', 'trivial', 'none'],
      ['DEMO-42', 'complex', 'archive'], ['DEMO-43', 'small', 'unspecified']] as const) {
      const outcome = await runDesignExtensionAction(root, binding(), { ...input, scale, intent: { publication },
        source: { plugin_id: pluginId, locator } });
      assert(outcome.status === 'success', JSON.stringify(outcome));
      assert.equal(outcome.required, true);
      assert.equal(outcome.review_required, locator === 'DEMO-43');
      assert.equal(outcome.display_required, locator === 'DEMO-43' ? true : undefined);
      assert.deepEqual(outcome.rule_refs, ['rules/story-policy.md']);
    }
    assert.equal((await runDesignExtensionAction(root, binding(), { ...input, scale: 'unknown' })).reason, 'demo_policy_scale_unknown');
    assert.equal((await runDesignExtensionAction(root, binding(), { ...input,
      source: { plugin_id: pluginId, locator: 'DEMO-999' } })).reason, 'demo_policy_source_unknown');
    withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { ...options, binding: 'story-review' }));
    assert.equal(review().enabled, false);
    const requiredWithoutReader = await runDesignExtensionAction(root, binding(), { ...input,
      source: { plugin_id: pluginId, locator: 'DEMO-43' } });
    assert(requiredWithoutReader.status === 'success');
    assert.equal(requiredWithoutReader.review_required, true, 'missing review knowledge must not silently withdraw project rule');
    assert.equal(requiredWithoutReader.display_required, true);
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-review' }));
    assert.equal(review().enabled, true);
    assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));
    const bindings = [...resolveDesignExtensionBindings(root, 'author', pluginId), ...resolveDesignExtensionBindings(root, 'external_write', pluginId)];
    assert.equal(bindings.find(item => item.id === 'archive-story')?.enabled, false);
    assert.equal(bindings.find(item => item.id === 'story-writing')?.enabled, true);
    assert.equal(bindings.find(item => item.id === 'story-writing')?.document, 'AR/story.md');
    withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { ...options, binding: 'story-policy' }));
    assert.equal(binding().enabled, false);
  }) },
  { name: '官方审读知识区分业务反例、缺证与同版通过，真实接口原件的取得与缺失可复现', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [review] = resolveDesignExtensionBindings(root, 'review', pluginId);
    const examples = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/^```json\n([\s\S]*?)\n```$/gm)]
      .map(match => JSON.parse(match[1]));
    const [counterexample, missing, pass, mermaidPass, figuresPass] = examples(review.absPath!);
    assert.equal(counterexample.status, 'needs_owner');
    assert.equal(counterexample.findings[0].kind, 'counterexample');
    assert.match(counterexample.findings[0].problem, /PAY AGAIN/);
    assert.equal(missing.status, 'waiting');
    assert.equal(missing.findings[0].kind, 'missing_evidence');
    assert.deepEqual(pass, { status: 'ready', findings: [] });
    assert.equal(mermaidPass.status, 'ready');
    assert.deepEqual(mermaidPass.findings, []);
    assert.deepEqual(mermaidPass.observations.map((observation: { subject: string; basis: string }) => [observation.subject, observation.basis]),
      [['doc/features/acceptance/AR/story.md#mermaid-1', 'source']]);
    assert.match(mermaidPass.observations[0].finding, /未实看/);
    assert.equal(figuresPass.status, 'ready');
    assert.deepEqual(figuresPass.findings, []);
    const output = 'doc/features/payment-recovery/AR';
    assert.deepEqual(figuresPass.observations.map(({ subject, basis, evidence }: { subject: string; basis: string; evidence: string[] }) => ({ subject, basis, evidence })),
      ['payment', 'exception', 'state'].map(name => ({
      subject: `${output}/figures/${name}.svg`, basis: 'display',
      evidence: [`${output}/figures/${name}.svg`, `${output}/story-src/figures/${name}.json`, `${output}/story-src/views/${name}.png`],
    })));
    assert(figuresPass.observations.every((observation: { finding: string }) => /箭头|指向/.test(observation.finding) && /裁切|遮挡/.test(observation.finding)));
    const [writerReturn] = examples(path.join(review.rootDir, 'story-writing.md'));
    assert.equal(writerReturn.status, 'needs_owner');
    assert.equal(writerReturn.findings[0].kind, 'counterexample');
    for (const result of [counterexample, missing, writerReturn]) for (const item of result.findings) {
      assert(item.problem && item.close_condition && item.evidence.length);
    }

    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const input = { project_root: root, plugin_id: pluginId, locator: 'DEMO-43', request_ref: 'doc/request.json',
      blueprint_id: 'payment-recovery', component_id: 'payment-recovery', material_dir: 'doc/source' };
    const simulator = 'doc/design-story-example-simulator';
    const material = 'doc/source/payment-recovery-interface.json';
    write(root, `${simulator}/controls.json`, '{"unavailable_materials":["payment-recovery-interface.json"]}');
    const absent = await runDesignExtensionAction(root, fetch, input);
    assert(absent.status === 'success');
    assert.deepEqual(absent.material_sources, []);
    assert.deepEqual(absent.missing_materials, [{ kind: 'payment-recovery-interface.json', reason: '演示平台当前未返回这份辅助材料。' }]);
    assert(!fs.existsSync(path.join(root, material)));
    write(root, `${simulator}/controls.json`, '{}');
    const recovered = await runDesignExtensionAction(root, fetch, input);
    assert(recovered.status === 'success');
    assert.deepEqual(recovered.material_sources, [material]);
    assert.equal(recovered.missing_materials, undefined);
    assert.deepEqual(recovered.remote_baseline, absent.remote_baseline);
    const contract = readJson(root, material);
    assert.equal(contract.operations.retry_recovery.identity, 'original_transaction_id');
    assert.equal(contract.operations.retry_recovery.initiates_payment, false);
    assert.equal(contract.operations.create_payment.initiates_payment, true);
    assert(!fs.existsSync(path.join(root, simulator, 'DEMO-43.json')));
  }) },
  { name: '官方正式编号检查显式采用，漏号末稿被发现，作者试查共用真实逻辑而图义仍须独审', run: () => inHost(async root => {
    const render = installFigures(root);
    const options = { projectRoot: root, frameworkRoot, ability: pluginId };
    const formal = () => resolveDesignExtensionBindings(root, 'check', pluginId)[0];
    const trial = () => resolveDesignExtensionBindings(root, 'tool', pluginId).find(item => item.id === 'story-acceptance-check')!;
    assert.equal(formal().id, 'story-validation');
    assert.equal(formal().enabled, false);
    assert.equal(trial().enabled, false);
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', options));
    assert.equal(formal().enabled, false, 'enabling the package must not adopt formal validation');
    assert.equal((await runDesignExtensionAction(root, formal(), {})).reason, 'binding_unavailable');
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-validation' }));
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-acceptance-check' }));
    const binding = formal();
    const selfCheck = trial();
    assert(binding.enabled && selfCheck.enabled);
    const validationInputs = extensionActionInputs(root, binding);
    const rulePath = 'doc/extensions/design-story-example/rules/checks.md';
    assert.deepEqual(validationInputs.map(item => item.path).sort(), [rulePath,
      'doc/extensions/design-story-example/scripts/check-acceptance-coverage.mjs', 'doc/extensions/design-story-example/scripts/story-content.mjs',
      'doc/extensions/design-story-example/scripts/simulator.mjs'].sort());
    const identity = (file: string) => ({ path: file, sha256: hash(fs.readFileSync(path.join(root, file))) });
    assert(validationInputs.every(item => identity(item.path).sha256 === item.sha256));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const outputRoot = 'doc/features/payment-recovery';
    const requestFile = `${outputRoot}/request.json`;
    const document = `${outputRoot}/AR/story.md`;
    const fetched = await runDesignExtensionAction(root, fetch, { project_root: root, plugin_id: pluginId, locator: 'DEMO-43',
      blueprint_id: 'payment-recovery', component_id: 'payment-recovery', request_ref: requestFile, material_dir: 'doc/source' });
    assert(fetched.status === 'success');
    const ids = ['AC-1', 'AC-3'];
    // This is an action fixture for a formally bound short-design subset.
    write(root, requestFile, JSON.stringify({ intake_context: { policy: { selected: 'small' } }, blueprint: { acceptance_ids: ids } }));
    const finalFiles: ReturnType<typeof graphPaths>[] = [];
    for (const [name, steps] of [['payment', ['PAID', 'PAY AGAIN', 'DONE']], ['exception', ['TIMEOUT', 'LOOK UP ORIGINAL']], ['state', ['PAID', 'PENDING']]] as const) {
      const graph = graphPaths(outputRoot, name);
      write(root, graph.sourcePath, JSON.stringify({ steps }));
      const result = await runDesignExtensionAction(root, render, graphInput(root, outputRoot, name));
      assert(result.status === 'success', JSON.stringify(result));
      finalFiles.push(graph);
    }
    const body = '# 支付恢复\n- AC-1：已扣款等待恢复。\n- AC-3：查询原交易后补写。\n![付款](figures/payment.svg)\n![异常](figures/exception.svg)\n';
    write(root, document, body);
    const scratch = `${outputRoot}/scratch`;
    const report = `${scratch}/acceptance-check.json`;
    const selfInput = { project_root: root, request_file: requestFile, document, output_root: outputRoot, acceptance: { kind: 'bound', ids },
      scratch_dir: scratch, input: [requestFile, document], output: [report] };
    const self = await runDesignExtensionAction(root, selfCheck, selfInput);
    assert(self.status === 'success', JSON.stringify(self));
    assert.deepEqual(self.outputs, [report]);
    const checked = readJson(root, report);
    assert.equal(checked.kind, 'story-acceptance-self-check');
    assert.equal(checked.status, 'pass');
    assert.deepEqual(checked.applicable_acceptance_ids, ids);
    assert.equal(checked.document_sha256, hash(body));
    assert.deepEqual(checked.checked, ['acceptance-number-coverage']);
    assert.equal((await runDesignExtensionAction(root, selfCheck, { ...selfInput, output: [requestFile] })).reason, 'demo_self_check_unavailable');
    assert.equal((await runDesignExtensionAction(root, selfCheck, { ...selfInput, acceptance: { kind: 'from_sources', ids: [] } })).reason, 'demo_self_check_unavailable');

    const payload = () => ({ project_root: root, plugin_id: pluginId, request_file: requestFile,
      basis: { kind: 'compact', sha256: hash('short design') }, rule_refs: [], validation_inputs: validationInputs,
      sources: [identity('doc/source/original-requirement.md'), identity('doc/source/payment-recovery-interface.json')],
      acceptance: { kind: 'bound', ids }, document: identity(document), resources: finalFiles.map(item => identity(item.svg)),
      editor_sources: finalFiles.map(item => ({ resource: item.svg, source: item.sourcePath, sha256: identity(item.sourcePath).sha256 })),
      view_paths: finalFiles.map(item => identity(item.png)) });
    const signed = () => { const value = payload(); return { ...value, scope_sha256: hash(stableStringify(value)) }; };
    const invoke = (input: ReturnType<typeof signed>) => runDesignExtensionAction(root, binding, input, {
      expectedSha256: hash(fs.readFileSync(binding.absPath!)), expectedInputs: validationInputs,
    });
    const previous = signed();
    // The writer had genuinely checked the document before dropping an actual
    // bound ID. A prefix match and a hidden comment cannot satisfy the rule.
    const omitted = body.replace('AC-3：查询原交易后补写。', 'AC-30：查询原交易后补写。\n<!-- AC-3 -->');
    write(root, document, omitted);
    assert.equal((await invoke(previous)).reason, 'demo_validation_input_unavailable');
    const latest = signed();
    const result = await invoke(latest);
    assert(result.status === 'success', JSON.stringify(result));
    assert.equal(result.scope_sha256, latest.scope_sha256);
    assert.notEqual(result.scope_sha256, previous.scope_sha256);
    assert.deepEqual(result.validation, { status: 'findings', applicable_acceptance_ids: ids,
      checked: ['acceptance-number-coverage'], evidence_refs: [document, rulePath], findings: [{ kind: 'counterexample',
        problem: '末版正文缺正式 AC-3', evidence: [document, rulePath], close_condition: '正式正文实际覆盖本次适用 AC-3' }] });
    assert.equal(readJson(root, report).document_sha256, hash(body), 'the old self-check still describes the former draft');

    const corrected = omitted.replace('AC-30：', '`AC-3`：').replace('\n<!-- AC-3 -->', '');
    write(root, document, corrected);
    const current = signed();
    const receipt = await invoke(current);
    assert(receipt.status === 'success', JSON.stringify(receipt));
    assert.deepEqual(receipt.validation, { status: 'pass', applicable_acceptance_ids: ids,
      checked: ['acceptance-number-coverage'], evidence_refs: [document, rulePath], findings: [] });
    assert.equal(receipt.scope_sha256, current.scope_sha256);
    assert.deepEqual(signed(), current, 'formal checker must not alter its actual objects');
    assert.match(fs.readFileSync(path.join(root, finalFiles[0].svg), 'utf8'), /PAY AGAIN/, 'a number-coverage pass is not a business diagram verdict');
    assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));

    // The actual formal action checks a visible marker, not a link destination
    // or its hidden reference identity. Keep ordinary displayed links valid.
    const numberless = body.replace('- AC-3：查询原交易后补写。\n', '');
    const linkCases = [
      ['[查看说明][detail]\n\n[detail]: https://example.org/AC-3', 'findings'],
      ['[查看说明][AC-3]\n\n[AC-3]: https://example.org/detail', 'findings'],
      ['[查看说明][detail]\n\n[detail]: <https://example.org/page> "文档 AC-3"', 'findings'],
      ['[查看说明][detail]\n\n[detail]:\n  https://example.org/AC-3', 'findings'],
      ['[查看说明](https://example.org/AC-3)', 'findings'],
      ['[查看说明](https://example.org/(guide)/AC-3)', 'findings'],
      ['[查看付款图](figures/payment.svg#AC-3)', 'findings'],
      ['[查看付款图][detail]\n\n[detail]: figures/payment.svg#AC-3', 'findings'],
      ['<a href="https://example.org/AC-3">查看说明</a>', 'findings'],
      ['[AC-3：查看说明][detail]\n\n[detail]: https://example.org/page', 'pass'],
      ['[AC-3][]\n\n[AC-3]: https://example.org/page', 'pass'],
      ['[AC-3]\n\n[AC-3]: https://example.org/page', 'pass'],
      ['[AC-3：查看付款图](figures/payment.svg)', 'pass'],
      ['<a href="https://example.org/page">AC-3：查看说明</a>', 'pass'],
      ['`AC-3`：正常验收标记。', 'pass'],
      ['`[查看说明][AC-3]`\n\n[AC-3]: https://example.org/page', 'pass'],
      ['```text\n[detail]: https://example.org/AC-3\n```', 'pass'],
      ['[查看说明](https://example.org/page "`AC-3`")', 'findings'],
      ['[查看说明][AC-3]', 'pass'],
      ['[AC-3]: 正常 业务 标记', 'pass'],
    ] as const;
    for (const [text, expected] of linkCases) {
      write(root, document, numberless + '\n' + text + '\n');
      const input = signed();
      const response = await invoke(input);
      assert(response.status === 'success', JSON.stringify(response));
      const validation = response.validation as { status: string; findings: { problem: string }[] };
      assert.equal(validation.status, expected, text);
      assert.deepEqual(validation.findings.map(finding => finding.problem), expected === 'pass' ? [] : ['末版正文缺正式 AC-3'], text);
      assert.deepEqual(signed(), input, 'formal checker must not alter a linked draft');
    }
    write(root, document, corrected);
    // The plain command asks the host's public read entry; extension-read covers that entry with real requests.
    write(root, 'framework/harness/extension-read.cjs', `exports.read = (_root, query) => query.kind === 'delivery' && query.request_file === ${JSON.stringify(requestFile)}
  ? { status: 'ok', data: { basis: { kind: 'compact', acceptance_ids: ${JSON.stringify(ids)} } } } : { status: 'missing', reason: 'absent' };`);
    const directReport = `${scratch}/direct-check.json`;
    const direct = JSON.parse(execFileSync(process.execPath, [selfCheck.absPath!, '--request-file', requestFile, '--document', document,
      '--scratch-dir', scratch, '--output', directReport], { cwd: root, encoding: 'utf8' }));
    assert.deepEqual(direct.outputs, [directReport]);
    assert.equal(readJson(root, directReport).document_sha256, hash(corrected));
    assert.deepEqual(readJson(root, directReport).checked, ['acceptance-number-coverage']);
  }) },
  { name: '官方正式检查区分微型确无编号、真实外部适用范围与缺少范围依据', run: () => inHost(async root => {
    const options = { projectRoot: root, frameworkRoot, ability: pluginId };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-validation' }));
    const [binding] = resolveDesignExtensionBindings(root, 'check', pluginId);
    const validationInputs = extensionActionInputs(root, binding);
    const rulePath = 'doc/extensions/design-story-example/rules/checks.md';
    const identity = (file: string) => ({ path: file, sha256: hash(fs.readFileSync(path.join(root, file))) });
    const requestFile = 'doc/request.json', document = 'doc/feature/AR/story.md';
    const call = (value: object) => runDesignExtensionAction(root, binding, { project_root: root, plugin_id: pluginId, request_file: requestFile,
      validation_inputs: validationInputs, rule_refs: [], resources: [], editor_sources: [], sources: [], ...value,
      document: identity(document), scope_sha256: hash(stableStringify([value, identity(document)])) },
    { expectedSha256: hash(fs.readFileSync(binding.absPath!)), expectedInputs: validationInputs });
    write(root, requestFile, JSON.stringify({ intake_context: { policy: { selected: 'trivial' } } }));
    write(root, document, '# 微型说明\n现有提示修正一字。\n');
    const micro = await call({ basis: { kind: 'trivial', sha256: hash('micro facts') }, acceptance: { kind: 'none', ids: [] } });
    assert(micro.status === 'success');
    assert.deepEqual(micro.validation, { status: 'pass', applicable_acceptance_ids: [], checked: [],
      evidence_refs: [document, rulePath, requestFile], findings: [], no_applicable_reason: '本次微型请求无正式设计编号，本规则只检查正式适用编号。' });
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const grab = (locator: string, material_dir: string) => runDesignExtensionAction(root, fetch, { project_root: root, plugin_id: pluginId,
      locator, blueprint_id: 'demo', component_id: 'demo', request_ref: requestFile, material_dir });
    const fetched = await grab('DEMO-42', 'doc/full-source');
    assert(fetched.status === 'success');
    const sourceItems = readJson(root, String(fetched.materialization)).items;
    const original = 'doc/full-source/original-requirement.md';
    const sourceInput = { basis: { kind: 'full', sha256: hash('formal full scope') }, acceptance: { kind: 'from_sources', ids: [] },
      sources: [identity(original)], current_scope_items: sourceItems };
    const firstThree = '# 申请恢复\nAC-DEMO-42-ROLLBACK\nAC-DEMO-42-RECOVERY\nAC-DEMO-42-METRIC\n';
    write(root, document, firstThree);
    const missing = await call(sourceInput);
    assert(missing.status === 'success', JSON.stringify(missing));
    const actual = missing.validation as { status: string; applicable_acceptance_ids: string[]; scope_reason: string; evidence_refs: string[];
      findings: { problem: string }[] };
    assert.equal(actual.status, 'findings');
    assert.deepEqual(actual.applicable_acceptance_ids, ['AC-DEMO-42-ROLLBACK', 'AC-DEMO-42-RECOVERY', 'AC-DEMO-42-METRIC', 'AC-DEMO-42-CLEANUP']);
    assert(actual.scope_reason.includes(original) && actual.evidence_refs.includes(original));
    assert.deepEqual(actual.findings.map(finding => finding.problem), ['末版正文缺正式 AC-DEMO-42-CLEANUP']);
    write(root, document, firstThree + 'AC-DEMO-42-CLEANUP\n');
    const received = await call({ ...sourceInput, basis: { kind: 'sources', sha256: hash('accepted originals') } });
    assert.equal((received as { validation?: { status: string } }).validation?.status, 'pass', '没有正式设计的核收同样按来源原件核对：' + JSON.stringify(received));
    const full = await call(sourceInput);
    assert(full.status === 'success', JSON.stringify(full));
    assert.equal((full.validation as { status: string }).status, 'pass');
    assert.equal((await call({ ...sourceInput, sources: [] })).reason, 'demo_validation_scope_unresolved');
    const unnumbered = await grab('DEMO-43', 'doc/unknown-scope');
    assert(unnumbered.status === 'success');
    assert.equal((await call({ ...sourceInput, sources: [identity('doc/unknown-scope/original-requirement.md')],
      current_scope_items: readJson(root, String(unnumbered.materialization)).items })).reason, 'demo_validation_scope_unresolved');
    assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));
  }) },
  { name: '显式 DEMO-43 成文原件取材保留工程身份、真实 Word 同路径换版及未映射原件零外写', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, publicationPath } = publicationBindings(root);
    const input = { project_root: root, plugin_id: pluginId, locator: 'DEMO-43', request_ref: 'doc/request.json',
      blueprint_id: 'payment-recovery', component_id: 'payment-recovery', material_dir: 'doc/source/default' };
    const simulator = 'doc/design-story-example-simulator';
    const controls = `${simulator}/controls.json`;
    const ordinary = await runDesignExtensionAction(root, fetch, input);
    assert(ordinary.status === 'success');
    assert.equal(ordinary.publication_sources, undefined);
    assert.deepEqual(ordinary.material_sources, ['doc/source/default/payment-recovery-interface.json']);
    assert(!fs.existsSync(path.join(root, 'doc/source/default/enterprise-original.docx')));

    write(root, controls, '{"publication_originals":"v1"}');
    const micro = await runDesignExtensionAction(root, fetch, { ...input, locator: 'DEMO-8', material_dir: 'doc/micro-source' });
    assert(micro.status === 'success');
    assert.deepEqual(micro.material_sources, []);
    assert.equal(micro.publication_sources, undefined);

    const firstDir = 'doc/source/batch-v1';
    const first = await runDesignExtensionAction(root, fetch, { ...input, material_dir: firstDir });
    assert(first.status === 'success', JSON.stringify(first));
    const originals = ['enterprise-original.docx', 'publication-reference.png'];
    const engineering = ['payment-recovery-interface.json', 'publication-reading.md'];
    assert.deepEqual(first.publication_sources, originals.map(name => `${firstDir}/${name}`));
    assert.deepEqual(first.material_sources, engineering.map(name => `${firstDir}/${name}`));
    const firstMaterialization = readJson(root, String(first.materialization));
    assert.deepEqual(validateRequirementSourceMaterialization(firstMaterialization, {
      projectRoot: root, blueprintId: input.blueprint_id, componentId: input.component_id,
    }), []);
    assert.equal(firstMaterialization.items[0].source_ref, `${firstDir}/original-requirement.md`);
    const read = (dir: string, name: string) => fs.readFileSync(path.join(root, dir, name));
    const firstWord = read(firstDir, originals[0]);
    const reference = read(firstDir, originals[1]);
    assert(firstWord.length > 256 * 1024, 'the actual original must exceed the engineering non-image text limit');
    const firstParts = storedOfficeParts(firstWord);
    assert.match(firstParts.get('[Content_Types].xml')!.toString('utf8'), /wordprocessingml\.document\.main\+xml/);
    assert.match(firstParts.get('_rels/.rels')!.toString('utf8'), /Target="word\/document\.xml"/);
    assert.match(firstParts.get('word/_rels/document.xml.rels')!.toString('utf8'), /Target="media\/reference\.png"/);
    assert.match(firstParts.get('word/document.xml')!.toString('utf8'), /不得再次付款/);
    assert.match(read(firstDir, 'publication-reading.md').toString('utf8'), /不得再次付款/);
    assert(pngPixels(firstParts.get('word/media/reference.png')!).equals(pngPixels(reference)), 'Word and publication reference are the same actual drawing');

    write(root, controls, '{"publication_originals":"v2","unavailable_materials":["enterprise-original.docx"]}');
    const incompleteDir = 'doc/source/batch-incomplete';
    const incomplete = await runDesignExtensionAction(root, fetch, { ...input, material_dir: incompleteDir });
    assert(incomplete.status === 'success', JSON.stringify(incomplete));
    assert.deepEqual(incomplete.publication_sources, [`${incompleteDir}/publication-reference.png`]);
    assert.deepEqual(incomplete.missing_materials, [{ kind: 'enterprise-original.docx', reason: '演示平台当前未返回这份出版原件。' }]);
    assert.deepEqual(incomplete.material_sources, engineering.map(name => `${incompleteDir}/${name}`));
    assert(!fs.existsSync(path.join(root, incompleteDir, originals[0])));
    assert(read(incompleteDir, originals[1]).equals(reference));
    for (const name of ['original-requirement.md', ...engineering]) assert(read(firstDir, name).equals(read(incompleteDir, name)), name);
    assert(read(firstDir, originals[0]).equals(firstWord), 'partial refetch must not write over the earlier original');

    write(root, controls, '{"publication_originals":"v2"}');
    const secondDir = 'doc/source/batch-v2';
    const second = await runDesignExtensionAction(root, fetch, { ...input, material_dir: secondDir });
    assert(second.status === 'success', JSON.stringify(second));
    assert.deepEqual(second.publication_sources, originals.map(name => `${secondDir}/${name}`));
    assert.deepEqual(second.material_sources, engineering.map(name => `${secondDir}/${name}`));
    assert.deepEqual(second.remote_baseline, first.remote_baseline);
    const secondMaterialization = readJson(root, String(second.materialization));
    const firstItem = firstMaterialization.items[0], secondItem = secondMaterialization.items[0];
    assert.equal(secondItem.item_id, firstItem.item_id);
    assert.equal(secondItem.source_revision, firstItem.source_revision);
    assert.equal(secondItem.source_sha256, firstItem.source_sha256);
    assert.deepEqual(secondItem.authority, firstItem.authority);
    assert.equal(secondItem.source_ref, `${secondDir}/original-requirement.md`);
    for (const name of ['original-requirement.md', ...engineering, originals[1]]) assert(read(firstDir, name).equals(read(secondDir, name)), name);

    const secondWord = read(secondDir, originals[0]);
    assert(secondWord.length > 256 * 1024);
    assert.notEqual(hash(firstWord), hash(secondWord));
    const secondParts = storedOfficeParts(secondWord);
    const ignoreTopMargin = (xml: Buffer) => xml.toString('utf8').replace(/<w:pgMar w:top="\d+"/, '<w:pgMar w:top="<layout>"');
    assert.equal(ignoreTopMargin(firstParts.get('word/document.xml')!), ignoreTopMargin(secondParts.get('word/document.xml')!));
    assert(firstParts.get('word/media/reference.png')!.equals(secondParts.get('word/media/reference.png')!));
    assert(read(firstDir, originals[0]).equals(firstWord), 'new batch must not replace earlier original');

    const originalPaths = second.publication_sources as string[];
    const references = originalPaths.map(file => path.posix.relative(path.posix.dirname(publicationPath), file));
    const story = `# 本地业务稿\n[Word 原件](${references[0]})\n[成文参考图](${references[1]})\n`;
    write(root, publicationPath, story);
    const payload = { locator: input.locator, subject_id: input.blueprint_id, request_file: input.request_ref,
      basis: { kind: 'trivial', sha256: hash(read(secondDir, 'original-requirement.md')) }, document: { path: publicationPath, sha256: hash(story) },
      attachments: [], baseline: second.remote_baseline };
    const delivery = archiveTransport(root, payload);
    const blocked = await runDesignExtensionAction(root, archive, delivery);
    assert.equal(blocked.reason, 'demo_reference_unavailable');
    const attemptedUpload = { ...payload, attachments: [{ path: originalPaths[0], remote_name: 'enterprise-original.docx', sha256: hash(secondWord) }] };
    const declined = await runDesignExtensionAction(root, archive, archiveTransport(root, attemptedUpload));
    assert.equal(declined.reason, 'demo_document_path_mismatch');
    assert(!fs.existsSync(path.join(root, simulator, 'DEMO-43.json')));
    assert(!fs.existsSync(path.join(root, delivery.receipt_path)));
    assert(!fs.existsSync(path.join(root, simulator, 'backups')));
    assert(read(secondDir, originals[0]).equals(secondWord));
  }) },
  { name: '经安装和实际子进程取材、归档，并恢复读回且不复写或重新采纳归档稿', run: () => inHost(async root => {
    const options = { projectRoot: root, frameworkRoot };
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, publicationPath } = publicationBindings(root);
    const materialDir = 'doc/source';
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-42', request_ref: 'doc/request.json',
      blueprint_id: 'wallet-entry', component_id: 'wallet-entry', material_dir: materialDir };
    const simulator = 'doc/design-story-example-simulator';
    const ticket = simulator + '/DEMO-42.json';
    const short = { ...acquisition, locator: 'DEMO-7', blueprint_id: 'card-pack-empty', material_dir: 'doc/short-source' };
    write(root, simulator + '/controls.json', '{"read_credential":false}');
    const blocked = await runDesignExtensionAction(root, fetch, short);
    assert.equal(blocked.reason, 'demo_read_credential_missing');
    assert(!fs.existsSync(path.join(root, short.material_dir)));
    write(root, simulator + '/controls.json', '{}');
    const shortFetched = await runDesignExtensionAction(root, fetch, short);
    assert(shortFetched.status === 'success' && typeof shortFetched.materialization === 'string');
    const shortMaterialization = readJson(root, shortFetched.materialization);
    assert.equal(shortMaterialization.items[0].authority.formality, 'unspecified');
    assert.match(fs.readFileSync(path.join(root, shortMaterialization.items[0].source_ref), 'utf8'), /AC-DEMO-7-EMPTY/);
    assert(!fs.existsSync(path.join(root, ticket)));
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert.equal(fetched.status, 'success', JSON.stringify(fetched));
    assert(fetched.status === 'success');
    assert.equal(fetched.materialization, materialDir + '/materialization.json');
    const materialization = readJson(root, fetched.materialization);
    assert.deepEqual(validateRequirementSourceMaterialization(materialization, {
      projectRoot: root, blueprintId: acquisition.blueprint_id, componentId: acquisition.component_id,
    }), []);
    assert.equal(materialization.items[0].item_id, 'DEMO-42-request');
    assert.equal(materialization.items[0].authority.formality, 'formal_requirement');
    assert.deepEqual(fetched.material_sources, [materialDir + '/management-console.json', materialDir + '/interface-platform.json']);
    const original = fs.readFileSync(path.join(root, materialization.items[0].source_ref), 'utf8');
    assert.deepEqual(fetched.remote_baseline, { revision: 'v1', sha256: collectionHash(hash(original)) });
    assert(!fs.existsSync(path.join(root, ticket)));

    const story = '# 业务归档成稿\n';
    write(root, publicationPath, story);
    write(root, simulator + '/controls.json', '{"disconnect_after_write":true}');
    const payload = {
      locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'full', sha256: hash('basis'), design: { revision: 1, sha256: hash('blueprint'), review_sha256: hash('review') } },
      document: { path: publicationPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline,
    };
    const delivery = archiveTransport(root, payload);
    const first = await runDesignExtensionAction(root, archive, delivery);
    assert.equal(first.status, 'waiting');
    assert.equal(first.reason, 'demo_write_unconfirmed');
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.equal(fs.readdirSync(path.join(root, simulator, 'backups')).length, 1);

    fs.unlinkSync(path.join(root, publicationPath));
    write(root, simulator + '/controls.json', '{"write_credential":false}');
    const reordered = { baseline: payload.baseline, attachments: [], document: { sha256: hash(story), path: publicationPath },
      basis: { design: { review_sha256: hash('review'), sha256: hash('blueprint'), revision: 1 }, sha256: hash('basis'), kind: 'full' },
      request_file: payload.request_file, subject_id: payload.subject_id, locator: payload.locator };
    const recovery = archiveTransport(root, reordered, true);
    assert.equal(delivery.operation_id, recovery.operation_id);
    const recovered = await runDesignExtensionAction(root, archive, recovery);
    assert.deepEqual(recovered, { status: 'success', receipt: delivery.receipt_path });
    const receipt = readJson(root, delivery.receipt_path);
    assert.deepEqual(receipt, { operation_id: delivery.operation_id, payload, expected_document_sha256: hash(story),
      readback: { revision: 'v2', sha256: collectionHash(hash(story)), document: { sha256: hash(story) }, attachments: [] } });
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.equal(readJson(root, ticket).body, story);
    const refetch = await runDesignExtensionAction(root, fetch, acquisition);
    assert.equal(refetch.status, 'success');
    assert.deepEqual(refetch.remote_baseline, { revision: receipt.readback.revision, sha256: receipt.readback.sha256 });
    assert.equal(readJson(root, fetched.materialization).items[0].source_sha256, materialization.items[0].source_sha256);
  }) },
  { name: '慢取材在真实子进程中保留本包资源，其他包继续运行，交回等待后可立即卸载', run: () => inHost(async root => {
    const pack = 'provider-package';
    const installed = 'doc/extensions/slow-fetch';
    write(root, pack + '/manifest.yaml', [
      'schema_version: "2.0"', 'kind: plugin', 'name: slow-fetch', 'version: "1"', 'bindings:',
      '  fetch:', '    at: ' + DESIGN_SOURCE_TIMING, '    kind: action', '    ref: fetch.mjs', '    enabled_by_default: true',
    ].join('\n'));
    write(root, pack + '/fetch.mjs', [
      'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'import { setTimeout } from "node:timers/promises";',
      'export default async ({ project_root }) => {',
      '  writeFileSync(join(project_root, "started"), "ready");',
      '  while (!existsSync(join(project_root, "resume"))) await setTimeout(20);',
      '  const reason = readFileSync(new URL("./late.txt", import.meta.url), "utf8");',
      '  return {status:"waiting", reason, unlock_condition:"Resume the same request."};',
      '};',
    ].join('\n'));
    write(root, pack + '/late.txt', 'source_dependency');
    const manage = (action: 'install' | 'disable' | 'uninstall', sourcePath?: string) =>
      withExtensionWrite(root, frameworkRoot, () => changeExtension(action, {
        projectRoot: root, frameworkRoot, ability: 'slow-fetch', source: sourcePath,
      }));
    manage('install', path.join(root, pack));
    putPlugin(root, 'unrelated', { declaration: {
      bindings: { fetch: { at: DESIGN_SOURCE_TIMING, kind: 'action', ref: 'fetch.mjs' } },
    }, files: { 'fetch.mjs': returnScript } });

    const [binding] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'slow-fetch');
    const active = runDesignExtensionAction(root, binding, { project_root: root }, { timeoutMs: 10_000 });
    try {
      await waitForFile(root, 'started');
      assert.equal(manage('disable').outcomes[0].state, 'pending');
      assert.equal(manage('uninstall').outcomes[0].state, 'pending');
      assert(fs.existsSync(path.join(root, installed, 'late.txt')));
      assert.equal(resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'slow-fetch')[0].enabled, false);
      const [unrelated] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'unrelated');
      assert.deepEqual(await runDesignExtensionAction(root, unrelated, { other: true }), { status: 'success', data: { other: true } });
    } finally {
      write(root, 'resume', '');
      await active;
    }
    assert.equal((await active).reason, 'source_dependency');
    assert.equal(manage('uninstall').outcomes[0].state, 'uninstalled');
    assert(!fs.existsSync(path.join(root, installed, 'late.txt')));
  }) },
  { name: '微型无蓝图归档子进程写后强退保留读回，活 owner 未被移除且恢复不复写', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, publicationPath } = publicationBindings(root);
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-8', request_ref: 'doc/request.json',
      blueprint_id: 'payment-copy', component_id: 'payment-copy', material_dir: 'doc/source' };
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert(fetched.status === 'success');
    const materialization = readJson(root, String(fetched.materialization));
    const original = fs.readFileSync(path.join(root, materialization.items[0].source_ref), 'utf8');
    assert.match(original, /已扣款，请稍候/);
    assert(!original.includes('AC-'));
    const simulator = 'doc/design-story-example-simulator';
    const ticket = simulator + '/DEMO-8.json';
    const story = '# 本次归档\n';
    write(root, publicationPath, story);
    write(root, simulator + '/controls.json', '{"archive_readback_delay_ms":12000}');
    const payload = {
      locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'trivial', sha256: hash(original) },
      document: { path: publicationPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline,
    };
    const delivery = archiveTransport(root, payload);
    const cancel = new AbortController();
    const active = runDesignExtensionAction(root, archive, delivery, { signal: cancel.signal });
    const claims = () => fs.readdirSync(path.join(root, simulator)).filter(name => name.startsWith('DEMO-8.lock.'));
    try {
      await waitForFile(root, ticket);
      const live = claims();
      assert.equal(live.length, 1);
      const competing = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: true });
      assert.equal(competing.reason, 'demo_target_busy');
      assert.deepEqual(claims(), live);
    } finally {
      cancel.abort();
      await active;
    }
    assert.equal((await active).reason, 'action_cancelled');
    assert.equal(claims().length, 1, 'the forced process exit bypassed its release handler');
    assert(!fs.existsSync(path.join(root, delivery.receipt_path)));
    assert.equal(readJson(root, ticket).write_count, 1);
    fs.unlinkSync(path.join(root, publicationPath));
    const recovered = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: true });
    assert.deepEqual(recovered, { status: 'success', receipt: delivery.receipt_path });
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.deepEqual(readJson(root, delivery.receipt_path), { operation_id: delivery.operation_id, payload,
      expected_document_sha256: hash(story), readback: { revision: 'v2', sha256: collectionHash(hash(story)),
        document: { sha256: hash(story) }, attachments: [] } });
    assert.deepEqual(claims(), []);
  }) },
  { name: '纯正文归档的基线及读回核实际附件集合，冲突不覆盖且保留远端既有附件', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, publicationPath } = publicationBindings(root);
    const ticket = 'doc/design-story-example-simulator/DEMO-7.json';
    const body = '既有平台正文';
    const remoteAttachments = [
      { remote_name: 'z.svg', content_base64: Buffer.from('existing Z').toString('base64') },
      { remote_name: 'a.svg', content_base64: Buffer.from('existing A').toString('base64') },
    ];
    const identities = [{ remote_name: 'a.svg', sha256: hash('existing A') }, { remote_name: 'z.svg', sha256: hash('existing Z') }];
    const remote = { revision: 'v2', body, attachments: remoteAttachments, write_count: 0 };
    write(root, ticket, JSON.stringify(remote));
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-7', request_ref: 'doc/request.json',
      blueprint_id: 'card-pack-empty', component_id: 'wallet', material_dir: 'doc/source' };
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert(fetched.status === 'success');
    assert.deepEqual(fetched.remote_baseline, { revision: 'v2', sha256: collectionHash(hash(body), identities) });
    const story = '# 新版本正文\n';
    write(root, publicationPath, story);
    const payload = { locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'compact', sha256: hash('basis'), design: { revision: 1, sha256: hash('blueprint'), review_sha256: hash('review') },
        acceptance_ids: ['AC-DEMO-7-EMPTY'] },
      document: { path: publicationPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline };
    const delivery = archiveTransport(root, payload);
    const badId = await runDesignExtensionAction(root, archive, { ...delivery, operation_id: '0'.repeat(64) });
    assert.equal(badId.reason, 'demo_operation_mismatch');
    assert.deepEqual(readJson(root, ticket), remote);
    const missingAttachment = await runDesignExtensionAction(root, archive, archiveTransport(root, { ...payload,
      attachments: [{ path: 'doc/feature/AR/figures/new.svg', remote_name: 'new.svg', sha256: hash('new') }] }));
    assert.equal(missingAttachment.reason, 'demo_attachment_changed');
    assert.deepEqual(readJson(root, ticket), remote);
    const absent = await runDesignExtensionAction(root, archive, { ...delivery, recover_only: true });
    assert.equal(absent.reason, 'not_written');
    assert.deepEqual(readJson(root, ticket), remote);

    const thirdParty = { ...remote, revision: 'v3', attachments: [
      { remote_name: 'z.svg', content_base64: Buffer.from('third-party Z').toString('base64') }, remoteAttachments[1],
    ] };
    const revisedIdentities = [identities[0], { remote_name: 'z.svg', sha256: hash('third-party Z') }];
    write(root, ticket, JSON.stringify(thirdParty));
    const conflict = await runDesignExtensionAction(root, archive, delivery);
    assert.equal(conflict.reason, 'version_conflict');
    const baseline = { revision: 'v3', sha256: collectionHash(hash(body), revisedIdentities) };
    assert.deepEqual(conflict.remote_version, baseline);
    assert.deepEqual(readJson(root, ticket), thirdParty);

    const approved = archiveTransport(root, { ...payload, baseline });
    assert.equal((await runDesignExtensionAction(root, archive, approved)).status, 'success');
    const receipt = readJson(root, approved.receipt_path);
    assert.deepEqual(receipt.readback, { revision: 'v4', sha256: collectionHash(hash(story), revisedIdentities),
      document: { sha256: hash(story) }, attachments: revisedIdentities });
    assert.deepEqual(readJson(root, ticket).attachments, thirdParty.attachments);
    assert.equal(readJson(root, ticket).write_count, 1);
  }) },
  { name: '显式选带图样例后真实工具修正图源及旧派生件，同版 SVG 与 PNG 实际显示一致', run: () => inHost(async root => {
    const render = installFigures(root);
    assert(render.enabled);
    const outputRoot = 'doc/reports/request/figure/component-design';
    const { sourcePath, svg, png } = graphPaths(outputRoot, 'payment');
    const input = graphInput(root, outputRoot, 'payment');
    const story = '# 业务说明\n![付款图](figures/payment.svg)\n';
    write(root, input.document, story);
    write(root, sourcePath, JSON.stringify({ steps: ['PAID', 'PAY AGAIN', 'DONE'] }));
    const first = await runDesignExtensionAction(root, render, input);
    assert(first.status === 'success', JSON.stringify(first));
    assert.deepEqual(first.outputs, [svg, png]);
    const wrongSvg = fs.readFileSync(path.join(root, svg));
    const wrongPng = fs.readFileSync(path.join(root, png));
    assert(Array.isArray(first.observations) && first.observations.some(value => value.includes(hash(wrongSvg)))
      && first.observations.some(value => value.includes(hash(wrongPng))));
    assert.match(wrongSvg.toString('utf8'), /PAY AGAIN/);
    assertSameDrawing(root, svg, png);

    const correctSource = JSON.stringify({ steps: ['PAID', 'WAIT FOR RECOVERY', 'DONE'] });
    write(root, sourcePath, correctSource);
    const repaired = await runDesignExtensionAction(root, render, input);
    assert(repaired.status === 'success', JSON.stringify(repaired));
    const goodSvg = fs.readFileSync(path.join(root, svg));
    const goodPng = fs.readFileSync(path.join(root, png));
    assert.match(goodSvg.toString('utf8'), /WAIT FOR RECOVERY/);
    assert.notEqual(hash(goodSvg), hash(wrongSvg));
    assert.notEqual(hash(goodPng), hash(wrongPng));
    assertSameDrawing(root, svg, png);

    // A stale actual SVG with correct independent source and stable Markdown
    // requires regeneration, not a new business decision or source edit.
    fs.writeFileSync(path.join(root, svg), wrongSvg);
    assert.notEqual(hash(fs.readFileSync(path.join(root, svg))), hash(goodSvg));
    const stale = await runDesignExtensionAction(root, render, input);
    assert(stale.status === 'success', JSON.stringify(stale));
    assert(fs.readFileSync(path.join(root, svg)).equals(goodSvg));
    assert(fs.readFileSync(path.join(root, png)).equals(goodPng));
    assertSameDrawing(root, svg, png);
    assert.equal(fs.readFileSync(path.join(root, sourcePath), 'utf8'), correctSource);
    assert.equal(fs.readFileSync(path.join(root, input.document), 'utf8'), story);

    const outside = 'doc/features/another/AR/figures/payment.png';
    assert.equal((await runDesignExtensionAction(root, render, { ...input, output: [svg, outside] })).reason, 'demo_renderer_invalid');
    assert(!fs.existsSync(path.join(root, outside)));
    const undeclared = `${outputRoot}/AR/figures/undeclared.svg`;
    assert.equal((await runDesignExtensionAction(root, render, { ...input, output: [undeclared] })).reason, 'demo_renderer_invalid');
    assert(!fs.existsSync(path.join(root, undeclared)));
    assert(fs.readFileSync(path.join(root, svg)).equals(goodSvg));

    const scratchPng = `${input.scratch_dir}/actual-view.png`;
    assert.equal((await runDesignExtensionAction(root, render, { ...input, output: [scratchPng] })).status, 'success');
    assertSameDrawing(root, svg, scratchPng);
    assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));

    // The exact same installed script is the ordinary offline command used by
    // adapters that can already run a specifically authorized local tool.
    const otherRoot = 'doc/features/direct-story';
    const direct = graphPaths(otherRoot, 'exception');
    write(root, direct.sourcePath, JSON.stringify({ steps: ['TIMEOUT', 'LOOK UP ORIGINAL', 'RECOVER'] }));
    const result = JSON.parse(execFileSync(process.execPath, [render.absPath!, '--input', direct.sourcePath,
      '--output', direct.svg, '--output', direct.png], { cwd: root, encoding: 'utf8' }));
    assert.deepEqual(result.outputs, [direct.svg, direct.png]);
    assertSameDrawing(root, direct.svg, direct.png);
    assert.match(fs.readFileSync(path.join(root, direct.svg), 'utf8'), /LOOK UP ORIGINAL/);
  }) },
  { name: '三图两传以实际字节读回与引用为准，断连换稿先恢复旧操作再归档新版', run: () => inHost(async root => {
    const render = installFigures(root);
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    enableArchive(root, frameworkRoot);
    const archive = resolveDesignExtensionBindings(root, 'external_write', pluginId).find(binding => binding.id === 'archive-story')!;
    const outputRoot = 'doc/features/payment-recovery';
    const simulator = 'doc/design-story-example-simulator';
    const ticket = `${simulator}/DEMO-43.json`;
    const controls = `${simulator}/controls.json`;
    const legacy = { remote_name: 'legacy.svg', content_base64: Buffer.from('<svg></svg>').toString('base64') };
    const existing = { revision: 'v2', body: '原平台正文', attachments: [legacy], write_count: 0 };
    write(root, ticket, JSON.stringify(existing));
    const acquisition = { project_root: root, plugin_id: pluginId, locator: 'DEMO-43', request_ref: `${outputRoot}/request.json`,
      blueprint_id: 'payment-recovery', component_id: 'payment-recovery', material_dir: 'doc/source' };
    const fetched = await runDesignExtensionAction(root, fetch, acquisition);
    assert(fetched.status === 'success');
    const legacyIdentity = { remote_name: legacy.remote_name, sha256: hash(Buffer.from(legacy.content_base64, 'base64')) };
    assert.deepEqual(fetched.remote_baseline, { revision: 'v2', sha256: collectionHash(hash(existing.body), [legacyIdentity]) });
    const materialization = readJson(root, String(fetched.materialization));
    const original = fs.readFileSync(path.join(root, materialization.items[0].source_ref));
    assert.match(original.toString('utf8'), /禁止再次付款/);

    const produce = async (name: string, steps: string[]) => {
      const graph = graphPaths(outputRoot, name);
      write(root, graph.sourcePath, JSON.stringify({ steps }));
      const result = await runDesignExtensionAction(root, render, graphInput(root, outputRoot, name));
      assert(result.status === 'success', JSON.stringify(result));
      assertSameDrawing(root, graph.svg, graph.png);
      return graph;
    };
    const payment = await produce('payment', ['PAID', 'WAIT FOR RECOVERY', 'DONE']);
    const exception = await produce('exception', ['TIMEOUT', 'LOOK UP ORIGINAL', 'RECOVER']);
    const state = await produce('state', ['PAID', 'PENDING', 'COMPLETE']);
    const originalStateHash = hash(fs.readFileSync(path.join(root, state.svg)));
    const publicationPath = `${outputRoot}/AR/story.md`;
    const story = '# 支付恢复\n![付款图](figures/payment.svg)\n![异常图](figures/exception.svg)\n[查看付款图](figures/payment.svg)\n'
      + '[参考资料](https://example.invalid/docs) [返回本节](#支付恢复) [联系](mailto:qa@example.invalid)\n本地另附状态图。\n';
    const remoteBody = (body: string) => body.replace(/figures\/payment\.svg/g, 'attachments/payment.svg')
      .replace(/figures\/exception\.svg/g, 'attachments/exception.svg');
    const attachment = (name: string, file: string) => ({ path: file, remote_name: name, sha256: hash(fs.readFileSync(path.join(root, file))) });
    const attachments = () => [attachment('exception.svg', exception.svg), attachment('payment.svg', payment.svg)];
    write(root, publicationPath, story);
    const payload = { locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'trivial', sha256: hash(original) }, document: { path: publicationPath, sha256: hash(story) },
      attachments: attachments(), baseline: fetched.remote_baseline };
    const transport = archiveTransport(root, payload, false, outputRoot);

    const duplicate = { ...payload, attachments: [payload.attachments[0], { ...payload.attachments[1], remote_name: 'exception.svg' }] };
    assert.equal((await runDesignExtensionAction(root, archive, archiveTransport(root, duplicate, false, outputRoot))).reason, 'demo_payload_invalid');
    for (const reference of ['![本地图](figures/state.svg)', '[查看状态图](figures/state.svg)']) {
      const brokenPublication = story + reference + '\n';
      write(root, publicationPath, brokenPublication);
      const broken = { ...payload, document: { path: publicationPath, sha256: hash(brokenPublication) } };
      assert.equal((await runDesignExtensionAction(root, archive, archiveTransport(root, broken, false, outputRoot))).reason, 'demo_reference_unavailable');
      assert.deepEqual(readJson(root, ticket), existing);
      assert(!fs.existsSync(path.join(root, transport.receipt_path)));
    }
    write(root, publicationPath, story);
    const originalPayment = fs.readFileSync(path.join(root, payment.svg));
    write(root, payment.svg, '实际字节不是可查看的 SVG');
    const unreadable = { ...payload, attachments: attachments() };
    assert.equal((await runDesignExtensionAction(root, archive, archiveTransport(root, unreadable, false, outputRoot))).reason, 'demo_reference_unavailable');
    fs.unlinkSync(path.join(root, payment.svg));
    assert.equal((await runDesignExtensionAction(root, archive, transport)).reason, 'demo_attachment_changed');
    assert.deepEqual(readJson(root, ticket), existing);
    await produce('payment', ['PAID', 'WAIT FOR RECOVERY', 'DONE']);
    assert(fs.readFileSync(path.join(root, payment.svg)).equals(originalPayment));

    write(root, controls, '{"disconnect_after_write":true}');
    const first = await runDesignExtensionAction(root, archive, { ...transport, attachments: [...payload.attachments].reverse() });
    assert.equal(first.reason, 'demo_write_unconfirmed');
    const written = readJson(root, ticket);
    assert.equal(written.body, remoteBody(story));
    assert.equal(written.write_count, 1);
    assert.deepEqual(written.attachments.map((item: { remote_name: string }) => item.remote_name).sort(), ['exception.svg', 'legacy.svg', 'payment.svg']);
    assert(Buffer.from(written.attachments.find((item: { remote_name: string }) => item.remote_name === 'payment.svg').content_base64, 'base64').equals(originalPayment));
    assert.deepEqual(written.attachments.find((item: { remote_name: string }) => item.remote_name === 'legacy.svg'), legacy);

    const revisedPublication = story + '核实原交易号后补写。\n';
    write(root, publicationPath, revisedPublication);
    await produce('payment', ['PAID', 'LOOK UP ORIGINAL', 'DONE']);
    await produce('state', ['PAID', 'LOCAL ONLY', 'DONE']);
    assert.notEqual(hash(fs.readFileSync(path.join(root, state.svg))), originalStateHash);
    write(root, controls, '{"write_credential":false}');
    assert.equal((await runDesignExtensionAction(root, archive, { ...transport, recover_only: true })).status, 'success');
    const firstReceipt = readJson(root, transport.receipt_path);
    const oldIdentities = [payload.attachments[0], legacyIdentity, payload.attachments[1]].map(({ remote_name, sha256 }) => ({ remote_name, sha256 }));
    const firstEvidence = firstReceipt.readback.reference_evidence;
    assert.match(firstEvidence, /^doc\/design-story-example-simulator\/readbacks\/DEMO-43-/);
    assert.deepEqual(readJson(root, firstEvidence), written);
    assert.deepEqual(firstReceipt.payload, payload);
    assert.equal(firstReceipt.expected_document_sha256, hash(remoteBody(story)));
    assert.deepEqual(firstReceipt.readback, { revision: 'v3', sha256: collectionHash(hash(remoteBody(story)), oldIdentities),
      document: { sha256: hash(remoteBody(story)) }, attachments: oldIdentities, reference_evidence: firstEvidence });
    assert.deepEqual(readJson(root, ticket), written);

    const newPayload = { ...payload, document: { path: publicationPath, sha256: hash(revisedPublication) }, attachments: attachments() };
    assert.equal((await runDesignExtensionAction(root, archive, archiveTransport(root, newPayload, true, outputRoot))).reason, 'not_written');
    assert.equal((await runDesignExtensionAction(root, archive, archiveTransport(root, newPayload, false, outputRoot))).reason, 'demo_write_credential_missing');
    assert.deepEqual(readJson(root, ticket), written);
    write(root, controls, '{}');
    const stale = await runDesignExtensionAction(root, archive, archiveTransport(root, newPayload, false, outputRoot));
    assert.equal(stale.reason, 'version_conflict');
    assert.deepEqual(stale.remote_version, { revision: firstReceipt.readback.revision, sha256: firstReceipt.readback.sha256 });
    const newDelivery = archiveTransport(root, { ...newPayload, baseline: stale.remote_version }, false, outputRoot);
    assert.equal((await runDesignExtensionAction(root, archive, newDelivery)).status, 'success');
    const secondReceipt = readJson(root, newDelivery.receipt_path);
    const secondRemote = readJson(root, ticket);
    assert.equal(secondRemote.write_count, 2);
    assert.equal(secondRemote.body, remoteBody(revisedPublication));
    assert.equal(secondReceipt.expected_document_sha256, hash(secondRemote.body));
    assert.deepEqual(readJson(root, firstEvidence), written, 'a newer archive must preserve the old actual readback evidence');
    assert.deepEqual(readJson(root, secondReceipt.readback.reference_evidence), secondRemote);

    // Changing only a local resource does not change this archive operation.
    await produce('state', ['PAID', 'LOCAL VIEW', 'DONE']);
    assert.equal((await runDesignExtensionAction(root, archive, { ...newDelivery, recover_only: true })).status, 'success');
    assert.deepEqual(readJson(root, ticket), secondRemote);

    // Changing only an uploadable attachment requires a new remote readback.
    await produce('payment', ['PAID', 'WAIT FOR RECOVERY', 'DONE']);
    const finalPayload = { ...newPayload, attachments: attachments(), baseline: { revision: secondReceipt.readback.revision, sha256: secondReceipt.readback.sha256 } };
    assert.equal(finalPayload.document.sha256, newPayload.document.sha256);
    const finalDelivery = archiveTransport(root, finalPayload, false, outputRoot);
    assert.notEqual(finalDelivery.operation_id, newDelivery.operation_id);
    assert.equal((await runDesignExtensionAction(root, archive, finalDelivery)).status, 'success');
    const lastReceipt = readJson(root, finalDelivery.receipt_path);
    const lastRemote = readJson(root, ticket);
    assert.equal(lastRemote.write_count, 3);
    assert.equal(lastReceipt.readback.document.sha256, secondReceipt.readback.document.sha256);
    assert.notEqual(lastReceipt.readback.sha256, secondReceipt.readback.sha256);
    assert.deepEqual(lastRemote.attachments.find((item: { remote_name: string }) => item.remote_name === 'legacy.svg'), legacy);
    for (const item of finalPayload.attachments) {
      const remote = lastRemote.attachments.find((entry: { remote_name: string }) => entry.remote_name === item.remote_name);
      assert(Buffer.from(remote.content_base64, 'base64').equals(fs.readFileSync(path.join(root, item.path))));
    }

    // A remote version containing an unresolved ordinary local link must not
    // receive a new readback receipt, even when its recorded body hash matches.
    const danglingLink = lastRemote.body + '\n[查看状态图](figures/state.svg)\n';
    write(root, ticket, JSON.stringify({ ...lastRemote, body: danglingLink, last_write_document_sha256: hash(danglingLink) }));
    const badLink = await runDesignExtensionAction(root, archive, { ...finalDelivery, recover_only: true });
    assert.equal(badLink.reason, 'demo_readback_mismatch');
    assert.equal(readJson(root, ticket).write_count, 3);
    assert.deepEqual(readJson(root, finalDelivery.receipt_path), lastReceipt);

    lastRemote.attachments = lastRemote.attachments.filter((item: { remote_name: string }) => item.remote_name !== 'payment.svg');
    write(root, ticket, JSON.stringify(lastRemote));
    const incomplete = await runDesignExtensionAction(root, archive, { ...finalDelivery, recover_only: true });
    assert.equal(incomplete.reason, 'demo_readback_mismatch');
    assert.equal(readJson(root, ticket).write_count, 3);
  }) },
  { name: '核对坏结果脱敏、默认 30 分钟兜底、取消和请求硬截止', run: () => inHost(async root => {
    const ref = 'fetch.mjs';
    const put = (script: string, enabled = true) => putPlugin(root, 'sample', {
      declaration: { bindings: { fetch: { at: DESIGN_SOURCE_TIMING, kind: 'action', ref } } },
      selection: { bindings: { fetch: enabled } }, files: { [ref]: script },
    });
    put('export default () => { throw new Error("SAMPLE_PRIVATE_SENTINEL"); };');
    const [binding] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, 'sample');
    const failed = await runDesignExtensionAction(root, binding, {});
    assert.equal(failed.reason, 'action_process_failed');
    assert(!JSON.stringify(failed).includes('SAMPLE_PRIVATE_SENTINEL'));
    put('export default () => ({ status: "unexpected", result: "SAMPLE_PRIVATE_SENTINEL" });');
    const invalid = await runDesignExtensionAction(root, binding, {});
    assert.equal(invalid.reason, 'invalid_action_result');
    assert(!JSON.stringify(invalid).includes('SAMPLE_PRIVATE_SENTINEL'));

    put('export default async () => { await new Promise(resolve => setTimeout(resolve, 10_000)); return { status: "success" }; };');
    const cancelled = new AbortController();
    const timer = mock.method(globalThis, 'setTimeout');
    try {
      const active = runDesignExtensionAction(root, binding, {}, { signal: cancelled.signal });
      setTimeout(() => cancelled.abort(), 100);
      assert.equal((await active).reason, 'action_cancelled');
      assert.equal(timer.mock.calls[0]?.arguments[1], 1_800_000);
    } finally { timer.mock.restore(); }
    assert.equal((await runDesignExtensionAction(root, binding, {}, { timeoutMs: 100 })).reason, 'action_timeout');
    const deadline = new Date(Date.now() + 300).toISOString();
    assert.equal((await runDesignExtensionAction(root, binding, {}, { deadline })).reason, 'request_deadline');

    put(returnScript, false);
    assert.equal((await runDesignExtensionAction(root, binding, {})).reason, 'binding_unavailable');
  }) },
  { name: 'Story 正式动作底层运输按实际脚本及声明依赖身份重新核对', run: () => inHost(async root => {
    const script = [
      'import { readFileSync } from "node:fs";',
      'import { join } from "node:path";',
      'export default input => ({ status: "success", scope_sha256: input.scope_sha256,',
      '  observed: readFileSync(join(input.project_root, input.validation_inputs[0].path), "utf8") });',
    ].join('\n');
    const checker = { at: REQUEST_DELIVERY_TIMING, purpose: 'check', kind: 'action', ref: 'validate.mjs', validation_inputs: ['rules/checks.md'], enabled_by_default: false };
    const pack = putPlugin(root, 'sample', { declaration: { bindings: { validator: checker } },
      selection: { bindings: { validator: true } }, files: { 'validate.mjs': script, 'rules/checks.md': '# ready' } });
    const [binding] = resolveDesignExtensionBindings(root, 'check', 'sample');
    const dependencies = extensionActionInputs(root, binding);
    assert.deepEqual(dependencies, [{ path: 'doc/extensions/sample/rules/checks.md', sha256: hash('# ready') }]);
    const input = { project_root: root, scope_sha256: hash('scope'), validation_inputs: dependencies };
    const options = { expectedSha256: hash(script), expectedInputs: dependencies };
    assert.deepEqual(await runDesignExtensionAction(root, binding, input, options), {
      status: 'success', scope_sha256: input.scope_sha256, observed: '# ready',
    });
    write(pack, 'rules/checks.md', '# changed');
    assert.equal((await runDesignExtensionAction(root, binding, input, options)).reason, 'binding_unavailable');
    const current = extensionActionInputs(root, binding);
    assert.deepEqual(current, [{ path: dependencies[0].path, sha256: hash('# changed') }]);
    assert.deepEqual(await runDesignExtensionAction(root, binding, { ...input, validation_inputs: current }, {
      ...options, expectedInputs: current,
    }), { status: 'success', scope_sha256: input.scope_sha256, observed: '# changed' });
    write(pack, 'validate.mjs', script + '\n');
    assert.equal((await runDesignExtensionAction(root, binding, input, { ...options, expectedInputs: current })).reason, 'binding_unavailable');
    fs.unlinkSync(path.join(pack, 'rules/checks.md'));
    assert.throws(() => extensionActionInputs(root, binding), /validation_inputs/);
    assert.equal(resolveDesignExtensionBindings(root, 'check', 'sample')[0].enabled, false);
  }) },
  { name: 'Story 正式动作在途期间保留本包依赖，按实际取消、超时与硬截止完成回收', run: () => inHost(async root => {
    write(root, 'provider/manifest.yaml', [
      'schema_version: "2.0"', 'kind: plugin', 'name: validator', 'version: "1"', 'bindings:',
      '  check:', '    at: ' + REQUEST_DELIVERY_TIMING, '    purpose: check', '    kind: action', '    ref: check.mjs', '    enabled_by_default: false',
      '    validation_inputs: [rule.md]',
    ].join('\n'));
    const script = 'export default async () => { await new Promise(resolve => setTimeout(resolve, 10_000)); return { status:"success" }; };';
    write(root, 'provider/check.mjs', script);
    write(root, 'provider/rule.md', '# validator rule');
    const manage = (action: 'install' | 'disable' | 'enable' | 'uninstall', binding?: string) =>
      withExtensionWrite(root, frameworkRoot, () => changeExtension(action, { projectRoot: root, frameworkRoot,
        ability: 'validator', source: action === 'install' ? path.join(root, 'provider') : undefined, binding }));
    manage('install');
    manage('enable', 'check');
    const [binding] = resolveDesignExtensionBindings(root, 'check', 'validator');
    const validation_inputs = extensionActionInputs(root, binding);
    const options = { expectedSha256: hash(script), expectedInputs: validation_inputs };
    const abort = new AbortController();
    const active = runDesignExtensionAction(root, binding, { validation_inputs }, { ...options, signal: abort.signal });
    try {
      assert.equal(manage('disable', 'check').outcomes[0].state, 'pending');
      assert.equal(manage('uninstall').outcomes[0].state, 'pending');
      assert(fs.existsSync(path.join(root, 'doc/extensions/validator/rule.md')));
    } finally {
      abort.abort();
      await active;
    }
    assert.equal((await active).reason, 'action_cancelled');
    manage('enable');
    manage('enable', 'check');
    assert.equal((await runDesignExtensionAction(root, binding, { validation_inputs }, { ...options, timeoutMs: 100 })).reason, 'action_timeout');
    const deadline = new Date(Date.now() + 300).toISOString();
    assert.equal((await runDesignExtensionAction(root, binding, { validation_inputs }, { ...options, deadline })).reason, 'request_deadline');
    assert.equal(manage('uninstall').outcomes[0].state, 'uninstalled');
    assert(!fs.existsSync(path.join(root, 'doc/extensions/validator/rule.md')));
  }) },
];

export function runAll() {
  return runUnitCasesAsync(cases);
}
