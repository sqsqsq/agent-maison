import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { prepareDesignRequest, prepareDesignRequestWithSource } from '../../scripts/utils/automatic-request';
import { designSourceFrontDoorResult, prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { DESIGN_PUBLICATION_AUTHOR, DESIGN_PUBLICATION_VERIFIER, readPublicationStatus, deliverDesignPublication, describeDesignPublication, prepareDesignPublication, readPublicationCompletion } from '../../scripts/utils/design-publication';
import { deliverDirectDesignPublication } from '../../scripts/utils/direct-design-publication';
import type { AgentInvokeOptions, HeadlessInvokePlan } from '../../scripts/utils/agent-invoke';
import { capturePhaseInvocationSnapshot } from '../../scripts/utils/phase-write-boundary';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { publicationOriginalIdentity, publicationReferenceCandidates, requestSourceRole } from '../../scripts/utils/publication-originals';
import { namedRequestPaths, readRequestIntake } from '../../scripts/utils/request-intake';
import { workUnitWriteDisposition } from '../../scripts/utils/repair-responsibility';
import type { SessionExecutionRequest } from '../../scripts/utils/session-execution-handoff';
import { reviewOutcome } from './design-publication.unit.test';
import { readExtensionQuery } from '../../scripts/utils/extension-read';
import { runUnitCasesAsync } from '../utils/unit-cases';

const frameworkRoot = path.resolve(__dirname, '../../..');
const plugin = 'design-story-example';
const sessionId = '11111111-2222-4333-8444-555555555555';
const userId = 'm3-publication-original';
const name = 'publication-source-test';
const reference = 'doc/req/a.png';
const controls = 'doc/design-story-example-simulator/controls.json';

function write(root: string, relative: string, content: string | Buffer) {
  const filename = path.join(root, relative);
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  fs.writeFileSync(filename, content);
}

const rel = (root: string, file: string) => path.relative(root, file).replace(/\\/g, '/');

async function withFixture(run: (root: string) => Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-publication-sources-')));
  const oldHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
  try {
    clearFrameworkConfigCache();
    write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: name,
      project_profile: { name: 'generic' }, paths: { features_dir: 'doc/features' } }));
    write(root, 'src/title.ts', 'export const title = "new";\n');
    await run(root);
  } finally {
    if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function install(root: string, customize?: (source: string) => void) {
  let source = path.join(frameworkRoot, 'extensions', plugin);
  if (customize) {
    const original = source;
    source = path.join(root, 'provider-package');
    fs.cpSync(original, source, { recursive: true });
    customize(source);
  }
  withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
}

async function prepare(root: string, userText: string, external = false, publication: 'local' | 'none' | 'unspecified' = 'local', sourceOnly = false, publicationQuote?: string) {
  const nativeFile = '.claude-fixture/projects/test/' + sessionId + '.jsonl';
  write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user',
    uuid: userId, message: { role: 'user', content: userText } }) + '\n');
  const options = { projectRoot: root, frameworkRoot, feature: name, sessionRef: path.join(root, nativeFile) + '#' + userId };
  const prepared = await prepareDesignDeliverySource({ ...options, designIntent: { user_id: userId, publication, ...(publicationQuote ? { publication_quote: publicationQuote } : {}),
    ...(external ? { source: { locator: 'DEMO-43' } } : {}), ...(sourceOnly ? { source_only: true } : {}) } });
  assert(prepared && !prepared.originGap, prepared?.originGap);
  const request = { projectRoot: root, frameworkRoot, blueprintId: name, requestFile: rel(root, prepared.requestFile) };
  return { prepared, request, current: () => prepareDesignRequest({ ...request, readonly: true }),
    refresh: () => prepareDesignRequestWithSource(request) };
}

function writerControls(root: string, mode: string) {
  write(root, 'doc/m3-acquisition-control.txt', mode);
}

// The real source action writes its authorized material and returns a result;
// the fixture changes just its declared role or the materialization authority.
function customizedSource(source: string) {
  const base = path.join(source, 'scripts/fetch-source.mjs');
  fs.renameSync(base, path.join(source, 'scripts/fetch-base.mjs'));
  fs.writeFileSync(base, `import fs from 'node:fs';
import path from 'node:path';
import run from './fetch-base.mjs';
export default async (input) => {
  const result = await run(input);
  if (result.status !== 'success') return result;
  const mode = fs.readFileSync(path.join(input.project_root, 'doc/m3-acquisition-control.txt'), 'utf8');
  if (mode === 'empty') result.publication_sources = [];
  if (mode === 'partial') {
    result.publication_sources = result.publication_sources.filter(file => !file.endsWith('.docx'));
    result.missing_materials = [{kind:'enterprise-original.docx',reason:'fixture missing'}];
  }
  if (mode === 'rename') {
    const old = result.publication_sources.find(file => file.endsWith('.docx'));
    const renamed = old.replace('enterprise-original.docx', 'renamed.docx');
    fs.renameSync(path.join(input.project_root, old), path.join(input.project_root, renamed));
    result.publication_sources = result.publication_sources.map(file => file === old ? renamed : file);
  }
  if (mode === 'outside') result.publication_sources = ['doc/m3-acquisition-control.txt'];
  if (mode === 'conflict') result.publication_sources = [result.material_sources[0]];
  if (mode === 'failed') return {status:'waiting',reason:'fixture_retry',unlock_condition:'retry original source'};
  if (mode === 'authority' || mode === 'engineering-empty') {
    const file = path.join(input.project_root, result.materialization);
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    manifest.items[0].authority.owner = 'other-product-authority';
    fs.writeFileSync(file, JSON.stringify(manifest));
    if (mode === 'engineering-empty') result.publication_sources = [];
  }
  if (mode === 'role') {
    result.material_sources.push(result.publication_sources[1]);
    result.publication_sources = [result.publication_sources[0]];
  }
  return result;
};\n`, 'utf8');
}

export function runAll() {
  return runUnitCasesAsync([
    { name: '外部单直接交付固化本批七项，后续只读查询沿已审版本', run: () => withFixture(async root => {
      install(root);
      withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-policy' }));
      const { prepared, request, current } = await prepare(root, '请开发 DEMO-43。', true, 'unspecified');
      assert.equal(prepared.intake?.policy.selected, 'unknown');
      const file = prepared.intake!.session_ref.split('#')[0];
      const append = (role: 'user' | 'assistant', uuid: string, content: string) => fs.appendFileSync(file,
        JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:01:00Z', type: role, uuid, message: { role, content } }) + '\n');
      const judgment = 'Q1=否；Q2=否；Q3=否；依赖结果=否；跨部件=否；预期明确=是；做法唯一=是。依据：' + prepared.externalSource!.materialization + '。';
      append('user', 'answer', '已放入，另外补了一份接口文档。');
      append('assistant', 'research', judgment);
      assert.equal(current().intake?.policy.selected, 'trivial');
      const runtimeDir = path.join(prepared.reportDir, 'publication-author');
      const deliver = () => deliverDesignPublication(request, 'direct', async (_, guard) => {
        write(root, describeDesignPublication(request)!.document!, '# 当前业务稿\n\n付款信息按实际原件记录。\n');
        return reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_AUTHOR, 1, guard, { status: 'ready' });
      }, runtimeDir, async (_, guard) => reviewOutcome(root, runtimeDir, DESIGN_PUBLICATION_VERIFIER, 1, guard, { status: 'ready', findings: [] }));
      const result = await deliver();
      assert.equal(result.status, 'local', JSON.stringify(result));
      const check = () => {
        const status = readPublicationStatus(request);
        assert(status.complete && status.review.current, JSON.stringify(status));
        const reply = readExtensionQuery(root, frameworkRoot, { kind: 'delivery', request_file: request.requestFile });
        assert.equal(reply.status, 'ok', JSON.stringify(reply));
        assert.equal((reply as { data: { publication: { complete: boolean } } }).data.publication.complete, true);
      };
      check();
      const saved = fs.readFileSync(prepared.requestFile);
      append('assistant', 'late', judgment.replace('跨部件=否', '跨部件=是'));
      check();
      assert.deepEqual(fs.readFileSync(prepared.requestFile), saved);
    }) },
    { name: '外部单按本批可读出处识别短答后的调研，旧批和其他请求不能替代本批', run: () => withFixture(async root => {
      install(root, source => {
        const simulator = path.join(source, 'scripts/simulator.mjs');
        fs.writeFileSync(simulator, fs.readFileSync(simulator, 'utf8').replace("'DEMO-43'].includes", "'DEMO-43', 'DEMO-44'].includes"));
        fs.copyFileSync(path.join(source, 'fixtures/DEMO-43.md'), path.join(source, 'fixtures/DEMO-44.md'));
      });
      const f = await prepare(root, '请开发 DEMO-43。', true, 'unspecified');
      const sessionRef = f.prepared.intake!.session_ref;
      const file = sessionRef.split('#')[0];
      const append = (role: 'user' | 'assistant', uuid: string, content: string) => fs.appendFileSync(file,
        JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:01:00Z', type: role, uuid, message: { role, content } }) + '\n');
      const judgment = (ref: string) => 'Q1=是；Q2=否；Q3=否；依赖结果=否；跨部件=否；预期明确=是；做法唯一=否。依据：' + ref + '。';
      const old = f.prepared.externalSource!.materialization!;
      append('user', 'answer', '2');
      append('assistant', 'partial', 'Q1=是。依据：' + old);
      assert.equal(f.current().intake?.policy.selected, 'unknown');
      append('assistant', 'original', judgment(old));
      const same = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature: name, sessionRef });
      assert.equal(same?.intake?.policy.selected, 'medium');
      assert.equal(f.current().intake?.policy.selected, 'medium');
      const sealed = () => prepareDesignRequest({ ...f.request, readonly: true, publicationReviewScope: { omittedRelated: false, sourceGaps: [] } });
      append('assistant', 'merge', judgment(old).replace('Q1=是', 'Q1=否').replace('Q2=否', 'Q2=否，已核依赖'));
      await f.refresh();
      assert.equal(sealed().intake?.policy.selected, 'medium', '独审可重验逐项合并的判断');
      append('assistant', 'late', judgment(old).replace('跨部件=否', '跨部件=是'));
      assert.equal(sealed().intake?.policy.selected, 'medium');
      fs.appendFileSync(path.join(root, old), '\n');
      assert.equal(f.current().intake?.policy.selected, 'unknown');
      const latest = await f.refresh();
      assert(latest.externalSource?.materialization && !latest.originGap);
      assert.notEqual(latest.externalSource.materialization, old);
      assert.equal(latest.intake?.policy.selected, 'unknown');
      append('user', 'supplement', '已放入，另外补了一份接口文档。');
      append('assistant', 'new', judgment(latest.sourceRefs[0]));
      assert.equal(f.current().intake?.policy.selected, 'medium', '材料答复里的“另外”不切断本批调研');
      append('user', 'independent', '请开发 DEMO-44。');
      const other = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature: 'another-ticket',
        sessionRef: file + '#independent', designIntent: { user_id: 'independent', source: { locator: 'DEMO-44' }, publication: 'unspecified' } });
      assert(other?.externalSource?.materialization);
      append('assistant', 'unrelated', judgment(other.sourceRefs[0]).replace('Q1=是', 'Q1=否').replace('依赖结果=否', '依赖结果=否，依赖说明见 ' + latest.sourceRefs[0]));
      assert.equal(f.current().intake?.policy.selected, 'medium', '另一单引用本单材料不能改写本单');
    }) },
    { name: 'Publication reference roles reuse explicit image discovery without neighboring, output or modification files', run: () => withFixture(async root => {
      for (const file of [reference, 'doc/req/b.png', 'src/assets/ref.png']) write(root, file, 'image bytes');
      const paths = (text: string, explicit_targets: string[] = []) => publicationReferenceCandidates(root, [{ text }],
        { targets: ['src/assets/ref.png'], explicit_targets }).map(item => item.path);
      for (const text of ['参考图：doc/req/a.png', '布局参见 doc/req/a.png', '像素级还原 doc/req/a.png']) {
        assert.deepEqual(paths(text), [reference]);
      }
      for (const text of ['修改 src/title.ts 布局参见 doc/req/a.png', 'Change src/title.ts to match doc/req/a.png',
        '只修改 src/x.ts 参考 doc/req/a.png', '参考 doc/req/a.png，但不能修改 doc/req/a.png',
        '参考 doc/req/a.png，但无需修改 doc/req/a.png', '参考 doc/req/a.png，do not modify doc/req/a.png',
        "参考 doc/req/a.png，don't edit doc/req/a.png"]) {
        assert.deepEqual(paths(text), [reference], text);
      }
      assert.deepEqual(paths('参考图：src/assets/ref.png'), ['src/assets/ref.png']);
      assert.deepEqual(paths('参考图：src/assets/ref.png', ['src/assets/ref.png']), []);
      assert.deepEqual(paths('修改 doc/req/a.png'), []);
      assert.deepEqual(paths('修改 doc/req/a.png 和 doc/req/b.png'), []);
      assert.deepEqual(paths('只修改 doc/req/a.png and doc/req/b.png'), []);
      assert.deepEqual(paths('只修改 doc/req/a.png'), []);
      assert.deepEqual(paths('输出到 doc/req/a.png'), []);
      assert.deepEqual(paths('参考 doc/req/a.png。不要参考 doc/req/a.png'), []);
      assert.deepEqual(paths('参考 doc/req/a.png。不要修改 doc/req/a.png'), [reference]);
      assert.deepEqual(paths('参考 ../outside.png'), []);
      assert.deepEqual(paths('参考图：doc/req/b.png，另外参考 doc/req/a.png'), ['doc/req/b.png', reference]);
      assert.deepEqual(publicationReferenceCandidates(root, [{ text: '参考图：doc/req/missing.png' }]), [{ path: 'doc/req/missing.png', required: false, explicitReference: true }]);
      assert.deepEqual(publicationReferenceCandidates(root, [{ text: '参考 doc/req/missing.png' }]), [{ path: 'doc/req/missing.png', required: true, explicitReference: true }]);
    }) },
    { name: 'Publication originals require authorized ordinary physical files and produce current byte identities', run: () => withFixture(async root => {
      write(root, reference, 'original');
      const before = publicationOriginalIdentity(root, reference);
      write(root, reference, 'changed');
      const after = publicationOriginalIdentity(root, reference);
      assert.equal(before.path, after.path);
      assert.notEqual(before.sha256, after.sha256);
      write(root, 'doc/req/credentials.png', 'fictional');
      assert.throws(() => publicationOriginalIdentity(root, 'doc/req/credentials.png'), /可读的普通文件/);
      assert.throws(() => publicationOriginalIdentity(root, '../outside.png'), /安全路径|\.\./);
      fs.linkSync(path.join(root, reference), path.join(root, 'doc/req/alias.png'));
      assert.throws(() => publicationOriginalIdentity(root, 'doc/req/alias.png'), /普通文件/);
      assert.throws(() => publicationOriginalIdentity(root, reference), /普通文件/);
      fs.unlinkSync(path.join(root, 'doc/req/alias.png'));
      fs.symlinkSync(path.join(root, 'doc/req'), path.join(root, 'doc/redirect'), 'junction');
      assert.throws(() => publicationOriginalIdentity(root, 'doc/redirect/a.png'), /普通文件/);
    }) },
    { name: 'Publication source admission remembers a real image and optional missing mentions remain notices', run: () => withFixture(async root => {
      install(root);
      write(root, reference, 'original');
      const { request } = await prepare(root, '修改 src/title.ts 提示，按特别简单处理。参考图：doc/req/a.png。参考图：doc/req/optional.png。参考图：doc/req/diagram.svg。要求本地 Story。');
      const valid = describeDesignPublication(request);
      assert(valid?.bindings_ready, valid?.reason);
      assert(valid.source_notices?.some(notice => notice.includes('optional.png')));
      assert(valid.source_notices?.some(notice => notice.includes('diagram.svg')));
      const stateFile = path.join(root, path.dirname(request.requestFile), 'publication.json');
      assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).reference_images, [publicationOriginalIdentity(root, reference)]);
      fs.unlinkSync(path.join(root, reference));
      const deleted = describeDesignPublication(request);
      assert.equal(deleted?.bindings_ready, false);
      assert.match(deleted?.reason ?? '', /doc\/req\/a\.png/);
      await prepareDesignPublication(request);
      assert.equal(JSON.parse(fs.readFileSync(stateFile, 'utf8')).reference_images[0].path, reference);
      write(root, reference, 'fixed');
      await prepareDesignPublication(request);
      assert(describeDesignPublication(request)?.bindings_ready);
      assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).reference_images, [publicationOriginalIdentity(root, reference)]);
    }) },
    { name: 'Existing SVG GIF BMP reference originals bind bytes without native image attachment and revalidate a changed SVG', run: () => withFixture(async root => {
      install(root);
      const svg = 'doc/req/flow.svg', gif = 'doc/req/flow.gif', bmp = 'doc/req/flow.bmp';
      write(root, svg, '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="red"/></svg>');
      write(root, gif, Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'));
      const bitmap = Buffer.alloc(58);
      bitmap.write('BM'); bitmap.writeUInt32LE(58, 2); bitmap.writeUInt32LE(54, 10);
      bitmap.writeUInt32LE(40, 14); bitmap.writeInt32LE(1, 18); bitmap.writeInt32LE(1, 22);
      bitmap.writeUInt16LE(1, 26); bitmap.writeUInt16LE(24, 28); bitmap.writeUInt32LE(4, 34);
      write(root, bmp, bitmap);
      write(root, reference, fs.readFileSync(path.join(frameworkRoot, 'extensions', plugin, 'fixtures/publication-reference.png')));
      const { request } = await prepare(root, '按特别简单处理。修改 src/title.ts。参考 doc/req/flow.svg、doc/req/flow.gif、doc/req/flow.bmp 和 doc/req/a.png。要求本地 Story。');
      const valid = describeDesignPublication(request);
      assert(valid?.bindings_ready, valid?.reason);
      const document = valid.document!;
      const reportDir = path.dirname(path.resolve(root, request.requestFile));
      const runtimeDir = path.join(reportDir, 'publication-author');
      const providerSessionId = 'svg-reference-fixture-author';
      let authors = 0;
      const deliver = () => deliverDesignPublication(request, 'direct', async (instruction, guard) => {
        authors++;
        assert.equal(guard.resumeInvocationId, authors === 1 ? undefined : 'author-' + (authors - 1));
        for (const file of [svg, gif, bmp, reference]) {
          assert(guard.resolution.immutableInputPaths?.includes(file), file);
          assert(guard.publicationScope.sources.includes(file), file);
        }
        assert.deepEqual(guard.imageInputs?.map(item => item.path), [reference]);
        assert.match(instruction, /无法观察时报告实际缺证/);
        write(root, document, '# Story\n');
        const invokeId = 'author-' + authors;
        const reportRef = rel(root, path.join(runtimeDir, 'phases', DESIGN_PUBLICATION_AUTHOR, invokeId, 'design-result.json'));
        const outcome = { started: true, ok: true, detail: 'controlled local result', output: '{"status":"ready"}',
          invokeId, providerSessionId, reportRef, preSnapshot: guard.pre, postSnapshot: capturePhaseInvocationSnapshot(guard.resolution, guard.options) };
        write(root, reportRef, JSON.stringify({ outcome }));
        return outcome;
      }, runtimeDir);
      const assertAuthorReport = (number: number) => {
        const stored = JSON.parse(fs.readFileSync(path.join(reportDir, 'publication.json'), 'utf8'));
        const reportRef = rel(root, path.join(runtimeDir, 'phases', DESIGN_PUBLICATION_AUTHOR, 'author-' + number, 'design-result.json'));
        assert.equal(stored.author.invoke_id, 'author-' + number);
        assert.equal(stored.author.provider_session_id, providerSessionId);
        assert.equal(stored.author.report_ref, reportRef);
        assert.equal(stored.author.report_sha256, createHash('sha256').update(fs.readFileSync(path.join(root, reportRef))).digest('hex'));
        assert.equal(stored.draft.author_invocation, 'author-' + number);
      };
      const first = await deliver();
      assert.equal(first.status, 'local', JSON.stringify(first));
      assert(readPublicationCompletion(request).complete);
      assertAuthorReport(1);
      write(root, svg, '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="blue"/></svg>');
      assert(!readPublicationCompletion(request).complete);
      const refreshed = await deliver();
      assert.equal(refreshed.status, 'local', JSON.stringify(refreshed));
      assert(readPublicationCompletion(request).complete);
      assertAuthorReport(2);
      assert.equal(authors, 2);
    }) },
    { name: 'An explicitly referenced input inside selected Story output directories remains protected and cannot be signed as writable', run: () => withFixture(async root => {
      install(root);
      withExtensionWrite(root, frameworkRoot, () => {
        changeExtension('disable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-writing' });
        changeExtension('enable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-writing-figures' });
      });
      const reportId = createHash('sha256').update(sessionId + '\n' + userId).digest('hex').slice(0, 16);
      const input = `doc/reports/request/${reportId}/component-design/AR/story-src/views/inside.png`;
      write(root, input, 'original referenced bytes');
      const { request } = await prepare(root, `修改 src/title.ts 提示，按特别简单处理。参考图：${input}。要求本地 Story。`);
      const stateFile = path.join(root, path.dirname(request.requestFile), 'publication.json');
      assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')).reference_images, [publicationOriginalIdentity(root, input)]);
      const result = await deliverDesignPublication(request, 'direct', async () => assert.fail('reference overlapping a write declaration must not dispatch author'));
      assert.equal(result.status, 'waiting', JSON.stringify(result));
      assert.match(result.reason ?? '', /成果声明与受保护输入或用户限制重叠/);
      assert.equal(fs.readFileSync(path.join(root, input), 'utf8'), 'original referenced bytes');
    }) },
    { name: 'A real user prohibits modifying either of two paths including a selected Story output, so no overlapping write domain is issued', run: () => withFixture(async root => {
      install(root);
      withExtensionWrite(root, frameworkRoot, () => {
        changeExtension('disable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-writing' });
        changeExtension('enable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-writing-figures' });
      });
      const reportId = createHash('sha256').update(sessionId + '\n' + userId).digest('hex').slice(0, 16);
      const output = `doc/reports/request/${reportId}/component-design/AR/story-src/views/flow.png`;
      write(root, reference, 'existing reference');
      write(root, output, 'existing protected output');
      const { request } = await prepare(root, `不要修改 ${reference} 或 ${output}。按特别简单处理。交付本地 Story。`);
      let authorCalls = 0;
      const result = await deliverDesignPublication(request, 'direct', async () => {
        authorCalls++;
        return { started: false, ok: false, detail: 'unexpected author issuance; no file was changed' };
      });
      assert.equal(authorCalls, 0, JSON.stringify(result));
      assert.equal(result.status, 'waiting', JSON.stringify(result));
      assert.match(result.reason ?? '', /成果声明与受保护输入或用户限制重叠/);
      assert.equal(fs.readFileSync(path.join(root, output), 'utf8'), 'existing protected output');
      for (const connector of ['或', '或者', 'or', '以及明确要求保留的']) {
        const restrictions = namedRequestPaths(root, `不要修改 ${reference} ${connector} ${output}`);
        assert.equal(restrictions.get(reference)?.write, 'excluded');
        assert.equal(restrictions.get(output)?.write, 'excluded', connector);
      }
      for (const connector of ['或', '或者', 'or']) {
        const paths = publicationReferenceCandidates(root, [{ text: `修改 ${reference} ${connector} ${output}` }]);
        assert.deepEqual(paths, [], connector);
      }
    }) },
    { name: 'A same-message file exception inside Story output directories remains denied when referenced again; a genuine later user correction authorizes it', run: () => withFixture(async root => {
      install(root);
      withExtensionWrite(root, frameworkRoot, () => {
        changeExtension('disable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-writing' });
        changeExtension('enable', { projectRoot: root, frameworkRoot, ability: plugin, binding: 'story-writing-figures' });
      });
      const reportId = createHash('sha256').update(sessionId + '\n' + userId).digest('hex').slice(0, 16);
      const outputRoot = `doc/reports/request/${reportId}/component-design/AR`;
      const palette = `${outputRoot}/story-src/figures/palette.json`;
      const sibling = `${outputRoot}/story-src/figures/next-figure.json`;
      const bytes = '{"theme":"existing approved palette","color":"#335577"}\n';
      write(root, palette, bytes);
      const settings = path.join(root, '.claude-fixture/settings.json');
      write(root, '.claude-fixture/settings.json', '{}');
      const text = `按特别简单处理。更新本地 Story 及其配图。不要修改 ${palette}。只修改 ${outputRoot} 并参考 ${palette} 的原有样式。交付本地 Story，不上传。`;
      const f = await prepare(root, text);
      assert.equal(namedRequestPaths(root, text).get(palette)?.write, 'excluded');
      assert.equal(namedRequestPaths(root, text).get(outputRoot)?.write, 'only');
      const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
      const originalInvoke = native.invokeAgentHeadless;
      const signed: SessionExecutionRequest[] = [];
      Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, _cwd: string, options: AgentInvokeOptions) => {
        const reference = JSON.parse(options.extraEnv?.MAISON_MANAGED_WRITE_REQUEST ?? '{}');
        const requestBytes = fs.readFileSync(reference.path);
        assert.equal(createHash('sha256').update(requestBytes).digest('hex'), reference.sha256);
        const request = JSON.parse(requestBytes.toString('utf8')) as SessionExecutionRequest;
        assert.equal(request.context.phase, DESIGN_PUBLICATION_AUTHOR);
        signed.push(request);
        options.beforeSpawn?.();
        return { exitCode: 1, stdout: '', stderr: 'fixture stopped before any write or model execution', command: plan.label };
      } });
      try {
        const deliver = () => deliverDirectDesignPublication(f.request, { adapter: 'claude',
          'adapter-model': 'fixture-model', 'adapter-provider': 'anthropic', 'adapter-model-config': settings });
        const denied = await deliver();
        assert.equal(denied.status, 'waiting', JSON.stringify(denied));
        assert.match(denied.reason ?? '', /成果声明与受保护输入或用户限制重叠/);
        assert.equal(signed.length, 0, 'must not issue write authority over the explicitly protected palette');
        assert.equal(fs.readFileSync(path.join(root, palette), 'utf8'), bytes);

        const nativeFile = path.join(root, '.claude-fixture/projects/test', sessionId + '.jsonl');
        const referenceAgain = `继续 ${userId} 原请求，仍然只修改 ${outputRoot} 并参考 ${palette} 的原有样式。`;
        const referenceId = 'later-palette-reference';
        fs.appendFileSync(nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:01:00Z', type: 'user',
          uuid: referenceId, message: { role: 'user', content: referenceAgain } }) + '\n');
        const referenced = await f.refresh();
        assert(!referenced.originGap, referenced.originGap);
        assert(referenced.intake?.user_messages?.some(message => message.id === referenceId && message.text === referenceAgain));
        const stillDenied = await deliver();
        assert.equal(stillDenied.status, 'waiting');
        assert.match(stillDenied.reason ?? '', /成果声明与受保护输入或用户限制重叠/);
        assert.equal(signed.length, 0, 'repeating a directory grant and a read reference is not a revocation of the file denial');

        const correctionId = 'later-palette-correction';
        const correction = `继续 ${userId} 原请求。更正此前禁写限制，现在明确允许修改 ${palette}。只修改 ${palette} 和 ${outputRoot}。`;
        fs.appendFileSync(nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:02:00Z', type: 'user',
          uuid: correctionId, message: { role: 'user', content: correction } }) + '\n');
        const corrected = await f.refresh();
        assert(!corrected.originGap, corrected.originGap);
        assert(corrected.intake?.user_messages?.some(message => message.id === correctionId && message.text === correction));
        assert.equal(namedRequestPaths(root, correction).get(palette)?.write, 'only');
        const allowed = await deliver();
        assert.equal(allowed.status, 'waiting', JSON.stringify(allowed));
        assert.equal(signed.length, 1, JSON.stringify(allowed));
        const issued = signed[0];
        assert(issued.write_boundary);
        assert.equal(workUnitWriteDisposition(issued.write_boundary, palette, issued.snapshot_options), 'allowed');
        assert.equal(workUnitWriteDisposition(issued.write_boundary, sibling, issued.snapshot_options), 'allowed');
        assert.equal(fs.readFileSync(path.join(root, palette), 'utf8'), bytes, 'the probe must not actually write the palette');
      } finally { Object.assign(native, { invokeAgentHeadless: originalInvoke }); }
    }) },
    { name: 'Ordinary request intake keeps a same-message read-only file exception and accepts a later explicit user correction', run: () => withFixture(async root => {
      const palette = 'src/palette.json';
      write(root, palette, '{"theme":"original"}\n');
      const nativeFile = '.claude-fixture/projects/test/' + sessionId + '.jsonl';
      const text = `按特别简单处理。更新 src/title.ts。不要修改 ${palette}。只修改 src 并参考 ${palette} 的原有样式。`;
      write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user',
        uuid: userId, message: { role: 'user', content: text } }) + '\n');
      const options = { projectRoot: root, frameworkRoot, sessionRef: path.join(root, nativeFile) + '#' + userId };
      const original = readRequestIntake(options);
      assert(original.targets.includes('src/title.ts'));
      assert(!original.targets.includes(palette));
      const referenceId = 'refer-palette-again';
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:01:00Z', type: 'user',
        uuid: referenceId, message: { role: 'user', content: `继续 ${userId} 原请求。仍然只修改 src 并参考 ${palette} 的配置。` } }) + '\n');
      const referenced = readRequestIntake({ ...options, previous: original });
      assert(referenced.user_messages?.some(message => message.id === referenceId));
      assert(!referenced.targets.includes(palette));
      assert(referenced.targets.includes('src/title.ts'));
      const correction = `继续 ${userId} 原请求。更正此前限制，现在明确允许修改 ${palette}。只修改 ${palette} 和 src/title.ts。`;
      const correctionId = 'allow-palette-later';
      fs.appendFileSync(path.join(root, nativeFile), JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:02:00Z', type: 'user',
        uuid: correctionId, message: { role: 'user', content: correction } }) + '\n');
      const corrected = readRequestIntake({ ...options, previous: referenced });
      assert(corrected.user_messages?.some(message => message.id === correctionId));
      assert(corrected.targets.includes(palette));
      assert(corrected.targets.includes('src/title.ts'));
    }) },
    { name: 'Reacquisition rejects missing roles, out-of-batch originals and engineering-role conflicts while preserving valid engineering', run: () => withFixture(async root => {
      install(root, customizedSource);
      write(root, controls, JSON.stringify({ publication_originals: 'v1' }));
      writerControls(root, 'valid');
      const f = await prepare(root, '开发 DEMO-43。按小型处理。要求本地 Story，不上传。', true);
      const original = f.prepared.externalSource!;
      const word = original.publication_sources!.find(item => item.path.endsWith('.docx'))!;
      assert(word && fs.statSync(path.join(root, word.path)).size > 256 * 1024);
      fs.unlinkSync(path.join(root, word.path));
      const firstRead = f.current();
      assert(!firstRead.originGap);
      assert.match(firstRead.publicationMaterialGap ?? '', /enterprise-original\.docx/);
      assert.match(describeDesignPublication(f.request)?.command ?? '', /--prepare-source/);
      assert.match(readPublicationCompletion(f.request).result?.next_command ?? '', /--prepare-source/);
      for (const mode of ['empty', 'partial', 'engineering-empty', 'rename', 'outside', 'conflict']) {
        writerControls(root, mode);
        const rejected = await f.refresh();
        assert(!rejected.originGap, rejected.originGap);
        assert(rejected.publicationMaterialGap, JSON.stringify(rejected.externalSource));
        assert.equal(rejected.externalSource?.materialization, original.materialization);
        assert.deepEqual(rejected.currentScopeItems, f.prepared.currentScopeItems);
        assert.deepEqual(rejected.externalSource?.publication_sources, original.publication_sources);
        assert(rejected.externalSource?.waiting?.reason);
      }
      write(root, controls, JSON.stringify({ publication_originals: 'v2' }));
      writerControls(root, 'valid');
      const restored = await f.refresh();
      assert(!restored.publicationMaterialGap, restored.publicationMaterialGap);
      assert.equal(restored.externalSource?.materialization, original.materialization);
      assert.equal(restored.externalSource?.materialization_sha256, original.materialization_sha256);
      assert.deepEqual(restored.currentScopeItems, f.prepared.currentScopeItems);
      assert.deepEqual(restored.materialSources, f.prepared.materialSources);
      assert(restored.externalSource?.publication_batch);
      assert.notEqual(restored.externalSource!.publication_sources!.find(item => item.path.endsWith('.docx'))!.sha256, word.sha256);
      const same = await f.refresh();
      assert.deepEqual(same.externalSource, restored.externalSource);
    }) },
    { name: 'An engineering source failure preserves publication identities across failed and incomplete acquisition attempts', run: () => withFixture(async root => {
      install(root, customizedSource);
      write(root, controls, JSON.stringify({ publication_originals: 'v1' }));
      writerControls(root, 'valid');
      const f = await prepare(root, '开发 DEMO-43。按小型处理。要求本地 Story，不上传。', true);
      const original = f.prepared.externalSource!;
      const word = original.publication_sources!.find(item => item.path.endsWith('.docx'))!;
      fs.unlinkSync(path.join(root, word.path));
      fs.unlinkSync(path.join(root, original.material_sources![0]));
      writerControls(root, 'failed');
      const failed = await f.refresh();
      assert(failed.originGap);
      assert.deepEqual(failed.externalSource?.publication_sources, original.publication_sources);
      assert.deepEqual(failed.externalSource?.publication_batch, { path: original.materialization, sha256: original.materialization_content_sha256 });
      writerControls(root, 'empty');
      const incomplete = await f.refresh();
      assert.match(incomplete.originGap ?? '', /此前受理的出版来源.*enterprise-original\.docx/);
      assert.deepEqual(incomplete.externalSource?.publication_sources, original.publication_sources);
      assert.deepEqual(incomplete.externalSource?.publication_batch, failed.externalSource?.publication_batch);
      writerControls(root, 'valid');
      const restored = await f.refresh();
      assert(!restored.originGap && !restored.publicationMaterialGap);
      assert.notEqual(restored.externalSource?.materialization, original.materialization);
      assert.equal(restored.externalSource!.publication_sources!.length, original.publication_sources!.length);
    }) },
    { name: 'An exempt Story obligation does not prevent repairing a real engineering batch when the provider misses a previously acquired Word', run: () => withFixture(async root => {
      install(root);
      write(root, controls, JSON.stringify({ publication_originals: 'v1' }));
      const f = await prepare(root, '开发 DEMO-43。按小型处理。不用本地 Story，不上传。', true, 'none', false, '不用本地 Story');
      const original = f.prepared.externalSource!;
      const word = original.publication_sources!.find(item => item.path.endsWith('.docx'))!;
      fs.unlinkSync(path.join(root, word.path));
      fs.unlinkSync(path.join(root, original.material_sources![0]));
      write(root, controls, JSON.stringify({ publication_originals: 'v2', unavailable_materials: ['enterprise-original.docx'] }));
      const recovered = await f.refresh();
      assert(!recovered.originGap, recovered.originGap);
      assert.notEqual(recovered.externalSource?.materialization, original.materialization);
      assert.match(recovered.publicationMaterialGap ?? '', /enterprise-original\.docx/);
      assert.deepEqual(recovered.externalSource?.publication_sources, original.publication_sources);
      assert.deepEqual(recovered.externalSource?.publication_batch, { path: original.materialization, sha256: original.materialization_content_sha256 });
      assert.deepEqual(readPublicationCompletion(f.request), { required: false, complete: true });
      assert.deepEqual((await f.refresh()).externalSource, recovered.externalSource);
      // A subsequent real publication decision restores the original obligation,
      // and the same incomplete provider return must never complete publication.
      const nativeFile = path.join(root, '.claude-fixture/projects/test', sessionId + '.jsonl');
      const newUser = 'm3-requires-publication';
      fs.appendFileSync(nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:01:00Z', type: 'user',
        uuid: newUser, message: { role: 'user', content: `继续 ${name} 原请求，DEMO-43 现在需要本地 Story，不上传。` } }) + '\n');
      const publish = () => prepareDesignRequestWithSource({ ...f.request,
        sessionRef: nativeFile + '#' + userId, designIntent: { user_id: newUser, publication: 'local' } });
      const incomplete = await publish();
      assert(!incomplete.originGap, incomplete.originGap);
      assert(incomplete.publicationMaterialGap);
      assert.deepEqual(incomplete.externalSource?.publication_sources, original.publication_sources);
      await prepareDesignPublication(f.request);
      assert(!readPublicationCompletion(f.request).complete);
      write(root, controls, JSON.stringify({ publication_originals: 'v2' }));
      const complete = await publish();
      assert(!complete.originGap && !complete.publicationMaterialGap);
      assert.equal(complete.externalSource?.materialization, recovered.externalSource?.materialization);
      assert.notEqual(complete.externalSource?.publication_batch?.path, original.materialization);
    }) },
    { name: 'A source-only request still waits for its previously accepted publication original when a re-fetch is partial', run: () => withFixture(async root => {
      install(root);
      write(root, controls, JSON.stringify({ publication_originals: 'v1' }));
      const f = await prepare(root, '只拉取 DEMO-43 的材料。', true, 'unspecified', true);
      const original = f.prepared.externalSource!;
      fs.unlinkSync(path.join(root, original.publication_sources!.find(item => item.path.endsWith('.docx'))!.path));
      write(root, controls, JSON.stringify({ publication_originals: 'v2', unavailable_materials: ['enterprise-original.docx'] }));
      const incomplete = await f.refresh();
      assert(!incomplete.originGap);
      assert.match(incomplete.publicationMaterialGap ?? '', /enterprise-original\.docx/);
      assert.deepEqual(incomplete.externalSource?.publication_sources, original.publication_sources);
      assert.equal(designSourceFrontDoorResult(root, incomplete)?.type, 'design_source_waiting');
      assert.deepEqual(readPublicationCompletion(f.request), { required: false, complete: true });
    }) },
    { name: 'Engineering, first review and publication share one source role that ignores directories and suffixes', run: () => {
      const batch = 'doc/reports/source/batch-1';
      const known = {
        named: new Map([['doc/req/old.png', { role: 'excluded' }], ['doc/req/a.png', { role: 'source' }]]),
        engineeringRefs: [`${batch}/requirement.md#REQ-1`],
        external: { plugin_id: plugin, locator: 'DEMO-43', materialization: `${batch}/materialization.json`,
          material_sources: [`${batch}/api.json`], publication_sources: [{ path: `${batch}/original.docx`, sha256: 'a' }] } as Parameters<typeof requestSourceRole>[1]['external'],
        isOutput: (file: string) => file === 'AR/figures/flow.png',
      };
      for (const [file, role] of [[`${batch}/requirement.md`, 'engineering'], [`${batch}/api.json`, 'auxiliary'], [`${batch}/original.docx`, 'publication'],
        ['AR/figures/flow.png', 'output'], ['doc/req/old.png', 'excluded'], [`${batch}/neighbor.png`, 'excluded'], ['doc/req/a.png', undefined], ['AR/figures/other.png', undefined]] as const) {
        assert.equal(requestSourceRole(file, known), role, file);
      }
      // 同一文件换了登记就换用途。
      assert.equal(requestSourceRole(`${batch}/original.docx`, { ...known, engineeringRefs: [`${batch}/original.docx`] }), 'engineering');
    } },
    { name: 'Acquisition receives the original request position without persisting it', run: () => withFixture(async root => {
      install(root, source => {
        const base = path.join(source, 'scripts/fetch-source.mjs');
        fs.renameSync(base, path.join(source, 'scripts/fetch-base.mjs'));
        fs.writeFileSync(base, `import fs from 'node:fs';
import path from 'node:path';
import run from './fetch-base.mjs';
export default async input => {
  fs.writeFileSync(path.join(input.project_root, input.material_dir, '../../origin.json'), JSON.stringify(input.origin));
  return run(input);
};\n`);
      });
      for (const sourceOnly of [false, true]) {
        const { prepared } = await prepare(root, sourceOnly ? '只拉取 DEMO-43 的材料。' : '开发 DEMO-43。按小型处理。', true, 'unspecified', sourceOnly);
        const origin = JSON.parse(fs.readFileSync(path.join(root, path.dirname(prepared.externalSource!.materialization!), '../../origin.json'), 'utf8'));
        assert.deepEqual(origin, { session_ref: prepared.intake!.session_ref, user_id: userId, source_only: sourceOnly });
        assert(!/"origin"\s*:/.test(fs.readFileSync(prepared.requestFile, 'utf8')));
        fs.rmSync(prepared.reportDir, { recursive: true, force: true });
      }
    }) },
    { name: 'The publication provider follows the user, then the acquired source, and never the first of several equals', run: () => withFixture(async root => {
      install(root);
      const other = 'other-provider';
      const source = path.join(root, 'other-package');
      fs.cpSync(path.join(frameworkRoot, 'extensions', plugin), source, { recursive: true });
      const manifest = path.join(source, 'manifest.yaml');
      fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replace(`name: ${plugin}`, `name: ${other}`));
      withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
      for (const ability of [plugin, other]) withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability, binding: 'story-policy' }));
      withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { projectRoot: root, frameworkRoot, ability: other, binding: 'fetch-source' }));
      const choose = async (text: string, intent: Record<string, unknown> = {}) => {
        const nativeFile = '.claude-fixture/projects/test/' + sessionId + '.jsonl';
        write(root, nativeFile, JSON.stringify({ sessionId, cwd: root, timestamp: '2026-11-11T12:00:00Z', type: 'user', uuid: userId, message: { role: 'user', content: text } }) + '\n');
        const prepared = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature: name, sessionRef: path.join(root, nativeFile) + '#' + userId,
          designIntent: { user_id: userId, publication: 'unspecified', ...intent } });
        assert(prepared && !prepared.originGap, prepared?.originGap);
        const { decision } = JSON.parse(fs.readFileSync(path.join(prepared.reportDir, 'publication.json'), 'utf8'));
        fs.rmSync(prepared.reportDir, { recursive: true, force: true });
        return decision.rule?.plugin ?? decision.reason;
      };
      const change = '修改 src/title.ts。按小型处理。';
      assert.match(await choose(change), /多个已选/);
      assert.equal(await choose(change + `用 ${other} 的规则。`), other);
      assert.equal(await choose(change + '按内部模板成文。', { publication_provider: other, publication_quote: '按内部模板成文' }), other);
      assert.equal(await choose('开发 DEMO-8。按小型处理。', { source: { plugin_id: plugin, locator: 'DEMO-8' } }), plugin);
      assert.match(await choose(change + `比较 ${plugin} 和 ${other}。`), /多个已选/);
      withExtensionWrite(root, frameworkRoot, () => changeExtension('disable', { projectRoot: root, frameworkRoot, ability: other, binding: 'story-policy' }));
      assert.equal(await choose(change), plugin);
    }) },
    { name: 'Real authority or material role changes rebind engineering even when original text bytes are unchanged', run: () => withFixture(async root => {
      install(root, customizedSource);
      write(root, controls, JSON.stringify({ publication_originals: 'v1' }));
      writerControls(root, 'valid');
      const f = await prepare(root, '开发 DEMO-43。按小型处理。要求本地 Story，不上传。', true);
      const initial = f.prepared.externalSource!;
      const firstWord = initial.publication_sources!.find(item => item.path.endsWith('.docx'))!;
      fs.unlinkSync(path.join(root, firstWord.path));
      writerControls(root, 'authority');
      const authorityChanged = await f.refresh();
      assert(!authorityChanged.originGap && !authorityChanged.publicationMaterialGap);
      assert.notEqual(authorityChanged.externalSource?.materialization, initial.materialization);
      assert.equal(authorityChanged.currentScopeItems[0].source_sha256, f.prepared.currentScopeItems[0].source_sha256);
      const manifest = JSON.parse(fs.readFileSync(path.join(root, authorityChanged.externalSource!.materialization!), 'utf8'));
      assert.equal(manifest.items[0].authority.owner, 'other-product-authority');
      fs.unlinkSync(path.join(root, authorityChanged.externalSource!.publication_sources!.find(item => item.path.endsWith('.docx'))!.path));
      writerControls(root, 'role');
      const roleChanged = await f.refresh();
      assert(!roleChanged.originGap && !roleChanged.publicationMaterialGap);
      assert.notEqual(roleChanged.externalSource?.materialization, authorityChanged.externalSource?.materialization);
      assert(roleChanged.materialSources?.some(ref => ref.endsWith('publication-reference.png')));
      assert(!roleChanged.publicationMaterialSources?.some(ref => ref.endsWith('publication-reference.png')));
    }) },
  ]);
}
