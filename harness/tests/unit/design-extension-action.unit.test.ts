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
import { DESIGN_PUBLICATION_TIMING, DESIGN_SOURCE_TIMING, STORY_LOCAL_TOOL_TIMING, STORY_PUBLICATION_REQUIREMENT_TIMING, STORY_REVIEW_TIMING,
  resolveDesignExtensionBindings, runDesignExtensionAction } from '../../scripts/utils/design-extension-action';
import { stableStringify } from '../../scripts/utils/evidence-bytes';
import { inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { putPlugin } from './extension-test-fixture';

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
  const bindings = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId);
  const archive = bindings.find(binding => binding.id === 'archive-story')!;
  const writing = bindings.find(binding => binding.id === 'story-writing')!;
  assert.equal(archive.document, undefined);
  assert.equal(writing.document, 'AR/story.md');
  return { archive, storyPath: 'doc/feature/' + writing.document };
}

function installFigures(root: string) {
  const options = { projectRoot: root, frameworkRoot, ability: pluginId };
  withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { ...options, source }));
  const initial = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId);
  assert.equal(initial.find(binding => binding.id === 'story-writing')?.enabled, true);
  assert.equal(initial.find(binding => binding.id === 'story-writing-figures')?.enabled, false);
  assert.equal(resolveDesignExtensionBindings(root, STORY_LOCAL_TOOL_TIMING, pluginId)[0]?.enabled, false);
  for (const [action, binding] of [['disable', 'story-writing'], ['enable', 'story-writing-figures'], ['enable', 'story-render']] as const) {
    withExtensionWrite(root, frameworkRoot, () => changeExtension(action, { ...options, binding }));
  }
  const writing = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId).find(binding => binding.id === 'story-writing-figures')!;
  assert(writing.enabled);
  assert.equal(writing.document, 'AR/story.md');
  assert.deepEqual(writing.writePaths?.filter(item => item.delivery === 'archive').map(item => [item.path, item.remote_name]), [
    ['AR/figures/payment.svg', 'payment.svg'], ['AR/figures/exception.svg', 'exception.svg'],
  ]);
  assert.deepEqual(writing.writePaths?.filter(item => item.editor_source_required).map(item => item.path), [
    'AR/figures/payment.svg', 'AR/figures/exception.svg', 'AR/figures/state.svg',
  ]);
  return resolveDesignExtensionBindings(root, STORY_LOCAL_TOOL_TIMING, pluginId)[0];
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
    const publishAction = { at: DESIGN_PUBLICATION_TIMING, kind: 'action', ref: 'archive.mjs' };
    const writing = { at: DESIGN_PUBLICATION_TIMING, kind: 'knowledge', ref: 'write.md', document: 'AR/story.md' };
    putPlugin(root, 'sample', { declaration: { bindings: {
      fetch: sourceAction, publish: publishAction, guide: writing,
      wrong_resource: { ...sourceAction, ref: 'tool' },
      wrong_timing: { ...sourceAction, document: 'AR/story.md' },
      wrong_path: { ...writing, document: '../requirement.md' },
      wrong_archive: { ...publishAction, document: 'AR/story.md' },
      wrong_knowledge: { ...writing, ref: 'fetch.mjs' },
      escape: { ...sourceAction, ref: '../another/fetch.mjs' },
      override: sourceAction,
      old_design: { at: 'component-design.before_discovery@1', kind: 'action', ref: 'old' },
    }, provides: { skills: { old: 'skills/old/SKILL.md' } } },
    selection: { binding_overrides: { override: { at: 'harness.pre_phase@1', phase: 'spec' } } },
    files: { 'fetch.mjs': returnScript, 'archive.mjs': returnScript, 'write.md': '# guide', 'skills/old/SKILL.md': '# old' } });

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
    const binding = () => resolveDesignExtensionBindings(root, STORY_PUBLICATION_REQUIREMENT_TIMING, pluginId)[0];
    const review = () => resolveDesignExtensionBindings(root, STORY_REVIEW_TIMING, pluginId)[0];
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
    withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { ...options, binding: 'story-review' }));
    assert.equal(review().enabled, true);
    assert(!fs.existsSync(path.join(root, 'doc/design-story-example-simulator')));
    withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { ...options, binding: 'archive-story' }));
    const bindings = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId);
    assert.equal(bindings.find(item => item.id === 'archive-story')?.enabled, false);
    assert.equal(bindings.find(item => item.id === 'story-writing')?.enabled, true);
    assert.equal(bindings.find(item => item.id === 'story-writing')?.document, 'AR/story.md');
    withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { ...options, binding: 'story-policy' }));
    assert.equal(binding().enabled, false);
  }) },
  { name: '官方审读知识区分业务反例、缺证与同版通过，真实接口原件的取得与缺失可复现', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [review] = resolveDesignExtensionBindings(root, STORY_REVIEW_TIMING, pluginId);
    const examples = (file: string) => [...fs.readFileSync(file, 'utf8').matchAll(/^```json\n([\s\S]*?)\n```$/gm)]
      .map(match => JSON.parse(match[1]));
    const [counterexample, missing, pass] = examples(review.absPath!);
    assert.equal(counterexample.status, 'needs_owner');
    assert.equal(counterexample.findings[0].kind, 'counterexample');
    assert.match(counterexample.findings[0].problem, /PAY AGAIN/);
    assert.equal(missing.status, 'waiting');
    assert.equal(missing.findings[0].kind, 'missing_evidence');
    assert.deepEqual(pass, { status: 'ready', findings: [] });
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
  { name: '显式 DEMO-43 成文原件取材保留工程身份、真实 Word 同路径换版及未映射原件零外写', run: () => inHost(async root => {
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    const [fetch] = resolveDesignExtensionBindings(root, DESIGN_SOURCE_TIMING, pluginId);
    const { archive, storyPath } = publicationBindings(root);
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
    const references = originalPaths.map(file => path.posix.relative(path.posix.dirname(storyPath), file));
    const story = `# 本地业务稿\n[Word 原件](${references[0]})\n[成文参考图](${references[1]})\n`;
    write(root, storyPath, story);
    const payload = { locator: input.locator, subject_id: input.blueprint_id, request_file: input.request_ref,
      basis: { kind: 'trivial', sha256: hash(read(secondDir, 'original-requirement.md')) }, document: { path: storyPath, sha256: hash(story) },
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
    const { archive, storyPath } = publicationBindings(root);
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
    write(root, storyPath, story);
    write(root, simulator + '/controls.json', '{"disconnect_after_write":true}');
    const payload = {
      locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'full', sha256: hash('basis'), design: { revision: 1, sha256: hash('blueprint'), review_sha256: hash('review') } },
      document: { path: storyPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline,
    };
    const delivery = archiveTransport(root, payload);
    const first = await runDesignExtensionAction(root, archive, delivery);
    assert.equal(first.status, 'waiting');
    assert.equal(first.reason, 'demo_write_unconfirmed');
    assert.equal(readJson(root, ticket).write_count, 1);
    assert.equal(fs.readdirSync(path.join(root, simulator, 'backups')).length, 1);

    fs.unlinkSync(path.join(root, storyPath));
    write(root, simulator + '/controls.json', '{"write_credential":false}');
    const reordered = { baseline: payload.baseline, attachments: [], document: { sha256: hash(story), path: storyPath },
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
    const { archive, storyPath } = publicationBindings(root);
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
    write(root, storyPath, story);
    write(root, simulator + '/controls.json', '{"archive_readback_delay_ms":12000}');
    const payload = {
      locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'trivial', sha256: hash(original) },
      document: { path: storyPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline,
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
    fs.unlinkSync(path.join(root, storyPath));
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
    const { archive, storyPath } = publicationBindings(root);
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
    write(root, storyPath, story);
    const payload = { locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'compact', sha256: hash('basis'), design: { revision: 1, sha256: hash('blueprint'), review_sha256: hash('review') },
        acceptance_ids: ['AC-DEMO-7-EMPTY'] },
      document: { path: storyPath, sha256: hash(story) }, attachments: [], baseline: fetched.remote_baseline };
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
    const archive = resolveDesignExtensionBindings(root, DESIGN_PUBLICATION_TIMING, pluginId).find(binding => binding.id === 'archive-story')!;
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
    const storyPath = `${outputRoot}/AR/story.md`;
    const story = '# 支付恢复\n![付款图](figures/payment.svg)\n![异常图](figures/exception.svg)\n[查看付款图](figures/payment.svg)\n'
      + '[参考资料](https://example.invalid/docs) [返回本节](#支付恢复) [联系](mailto:qa@example.invalid)\n本地另附状态图。\n';
    const remoteBody = (body: string) => body.replace(/figures\/payment\.svg/g, 'attachments/payment.svg')
      .replace(/figures\/exception\.svg/g, 'attachments/exception.svg');
    const attachment = (name: string, file: string) => ({ path: file, remote_name: name, sha256: hash(fs.readFileSync(path.join(root, file))) });
    const attachments = () => [attachment('exception.svg', exception.svg), attachment('payment.svg', payment.svg)];
    write(root, storyPath, story);
    const payload = { locator: acquisition.locator, subject_id: acquisition.blueprint_id, request_file: acquisition.request_ref,
      basis: { kind: 'trivial', sha256: hash(original) }, document: { path: storyPath, sha256: hash(story) },
      attachments: attachments(), baseline: fetched.remote_baseline };
    const transport = archiveTransport(root, payload, false, outputRoot);

    const duplicate = { ...payload, attachments: [payload.attachments[0], { ...payload.attachments[1], remote_name: 'exception.svg' }] };
    assert.equal((await runDesignExtensionAction(root, archive, archiveTransport(root, duplicate, false, outputRoot))).reason, 'demo_payload_invalid');
    for (const reference of ['![本地图](figures/state.svg)', '[查看状态图](figures/state.svg)']) {
      const brokenStory = story + reference + '\n';
      write(root, storyPath, brokenStory);
      const broken = { ...payload, document: { path: storyPath, sha256: hash(brokenStory) } };
      assert.equal((await runDesignExtensionAction(root, archive, archiveTransport(root, broken, false, outputRoot))).reason, 'demo_reference_unavailable');
      assert.deepEqual(readJson(root, ticket), existing);
      assert(!fs.existsSync(path.join(root, transport.receipt_path)));
    }
    write(root, storyPath, story);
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

    const revisedStory = story + '核实原交易号后补写。\n';
    write(root, storyPath, revisedStory);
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

    const newPayload = { ...payload, document: { path: storyPath, sha256: hash(revisedStory) }, attachments: attachments() };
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
    assert.equal(secondRemote.body, remoteBody(revisedStory));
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
];

export function runAll() {
  return runUnitCasesAsync(cases);
}
