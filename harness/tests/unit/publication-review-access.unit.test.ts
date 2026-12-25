import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import * as YAML from 'yaml';
import { adapterModelBinding, freezeModelPin } from '../../scripts/utils/adapter-model';
import { sha256File } from '../../scripts/utils/evidence-bytes';
import { publicationReviewAccessForInvocation, publicationReviewCapability } from '../../scripts/utils/publication-review-access';
import type { SessionExecutionRequest } from '../../scripts/utils/session-execution-handoff';
import { runUnitCases } from '../utils/unit-cases';

function fixture(run: (root: string) => void) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'publication-review-access-')));
  try { run(root); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function profile(root: string, input?: string[]) {
  const home = path.join(root, 'dsh-home');
  const file = path.join(home, 'profiles', 'headless', 'cordis.patch.yml');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, YAML.stringify([{ id: 'llm-pi-ai', config: { providers: { fixture: {
    api: 'openai-completions', baseURL: 'http://127.0.0.1:9/v1', apiKeyEnv: 'FIXTURE_UNUSED',
    models: [{ id: 'review-model', contextWindow: 8192, ...(input ? { input } : {}) }],
  } } } }]));
  const pin = freezeModelPin({ adapter: 'deepseek-harness', provider: 'fixture', value: 'review-model', config_source: file })!;
  return { home, binding: adapterModelBinding(pin)! };
}

function image(root: string, relative: string, bytes: Buffer | string) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return { path: relative, sha256: sha256File(file)! };
}

function request(root: string, adapter: string, binding: string, imageInputs: { path: string; sha256: string }[]): SessionExecutionRequest {
  const phase = 'design-publication-verifier';
  return { type: 'phase_execute_request', invoke_id: 'reader-fixture', chain_phase: phase, purpose: phase, issued_at: '2026-01-01T00:00:00Z',
    gate_timeout_ms: 0, cleanup_reserve_ms: 0, pre_snapshot: null,
    context: { runId: 'fixture', feature: 'story', workflowId: 'component-design', track: 'full', chain: [phase], phase,
      attemptId: 'reader-fixture', owner: { run_id: 'fixture', owner_id: 'fixture', epoch: 1, kind: 'process' },
      projectRoot: root, frameworkRoot: root, runDir: root, reportDir: '.', adapter, adapterModel: binding,
      workInput: { material: { purpose: phase, segments: [], imageInputs } },
      runtimeFacts: { receiptRequired: false, resume: true, successor: false }, childEnv: {} },
    write_boundary: { projectRoot: root, feature: 'story', phaseOrder: [], executionRole: 'verifier', protectedRoots: [],
      immutableInputPaths: imageInputs.map(item => item.path), domains: [], diagnostics: [], unresolvedSourcePhases: [] } };
}

const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row)).join('\n') + '\n';

export function runAll() {
  return runUnitCases([
    { name: 'Story 独立 DSH 能力读取实际冻结的模型输入声明，未知与路由变化不猜测', run: () => fixture(root => {
      const text = profile(root, ['text']);
      assert.equal(publicationReviewCapability('deepseek-harness', text.binding), 'text-only');
      const images = profile(root, ['text', 'image']);
      assert.equal(publicationReviewCapability('deepseek-harness', images.binding), 'image');
      assert.equal(publicationReviewCapability('deepseek-harness', text.binding), 'unknown', '更换同名冻结模型声明不能沿用旧能力');
      assert.equal(publicationReviewCapability('deepseek-harness', profile(root).binding), 'unknown');
      assert.equal(publicationReviewCapability('claude', 'fixture-vision-model'), 'unknown');
    }) },
    { name: 'Story DSH 精确本次根会话、当前 turn、tool 关联及同版签入实图才记录原生读取', run: () => fixture(root => {
      const { home, binding } = profile(root, ['text', 'image']);
      const a = image(root, 'doc/reference/a.png', 'synthetic fixture a');
      const b = image(root, 'doc/reference/b.png', 'synthetic fixture b');
      const c = image(root, 'doc/reference/unsigned.png', 'synthetic fixture c');
      const issued = request(root, 'deepseek-harness', binding, [a, b]);
      const sid = 'session-story-review-fixture';
      const nativeFile = path.join(home, 'sessions', 'workspace-fixture', sid, 'session.v4.jsonl.zstd');
      fs.mkdirSync(path.dirname(nativeFile), { recursive: true });
      const nativeCall = (seq: number, turn: number, callId: string, filePath: string) => ({ type: 'tool/call', seq, data: {
        turn, callId, name: 'read_image', arguments: JSON.stringify({ file_path: filePath }),
      } });
      const nativeResult = (seq: number, call: number, callId: string, digest: string, filePath: string) => ({ type: 'tool/result', seq,
        sourceEventSeqs: [call], data: { meta: { path: path.join(root, filePath) }, message: {
          source: { kind: 'tool', callId }, toolCallId: callId, isError: false,
          content: [{ type: 'image', attachment: { attachmentId: `sha256:${digest}` } }],
        } } });
      const nativeRows = [{ type: 'session', version: 4, id: sid, cwd: root },
        nativeCall(1, 1, 'same-call', a.path), nativeResult(2, 1, 'same-call', b.sha256, a.path),
        nativeCall(11, 2, 'same-call', a.path), nativeResult(12, 11, 'same-call', a.sha256, a.path),
        nativeCall(13, 2, 'unsigned', c.path), nativeResult(14, 13, 'unsigned', c.sha256, c.path)];
      fs.writeFileSync(nativeFile, Buffer.concat(nativeRows.map(row => zlib.zstdCompressSync(Buffer.from(jsonl([row]))))));
      const call = (callId: string, ref: typeof a) => ({ type: 'tool_call', callId, tool: 'read_image', input: { file_path: ref.path } });
      const result = (callId: string, status: string) => ({ type: 'tool_result', callId, status });
      const raw = jsonl([{ type: 'session', sessionId: sid }, { type: 'status', phase: 'turn_start', turn: 2 },
        call('same-call', a), result('same-call', 'completed'), call('failed', b), result('failed', 'error'),
        call('unsigned', c), result('unsigned', 'completed')]);
      assert.deepEqual(publicationReviewAccessForInvocation(issued, sid, raw), { capability: 'image', signedImages: [a, b], images: [
        { ...a, read: 'success', source: 'native-read' }, { ...b, read: 'failure', source: 'native-read' },
      ] });
      assert.deepEqual(publicationReviewAccessForInvocation(issued, 'session-other', raw)?.images, []);
      const laterFailure = raw + jsonl([call('later-a', a), result('later-a', 'error')]);
      assert.deepEqual(publicationReviewAccessForInvocation(issued, sid, laterFailure)?.images, [
        { ...a, read: 'failure', source: 'native-read' }, { ...b, read: 'failure', source: 'native-read' },
      ], '本次之后明确读图失败不得沿用此前成功');
      fs.writeFileSync(nativeFile, Buffer.concat(nativeRows.map(row => zlib.zstdCompressSync(Buffer.from(jsonl([
        'seq' in row && row.seq === 12 ? nativeResult(12, 11, 'same-call', b.sha256, a.path) : row,
      ]))))));
      assert.deepEqual(publicationReviewAccessForInvocation(issued, sid, raw)?.images, [
        { ...a, read: 'failure', source: 'native-read' }, { ...b, read: 'failure', source: 'native-read' },
      ], '已经确认回传的是其他签入图片，不能当成本图显示');
      fs.writeFileSync(nativeFile, Buffer.concat(nativeRows.filter(row => !('seq' in row) || row.seq !== 12 || row.type !== 'tool/result')
        .map(row => zlib.zstdCompressSync(Buffer.from(jsonl([row]))))));
      assert.deepEqual(publicationReviewAccessForInvocation(issued, sid, raw)?.images, [{ ...b, read: 'failure', source: 'native-read' }], '旧 turn 或缺原生图片均不得记成功');
    }) },
    { name: 'Story 原生图片附件只登记真实传入的签入版本，Claude 失败读图不得被报告替代', run: () => fixture(root => {
      const a = image(root, 'doc/a.png', 'fixture input image');
      const b = image(root, 'doc/b.png', 'fixture failed image');
      const codex = request(root, 'codex', 'fixture', [a, b]);
      const codexRaw = jsonl([{ type: 'thread.started', thread_id: 'fixture' }]);
      assert.deepEqual(publicationReviewAccessForInvocation(codex, 'fixture', codexRaw)?.images, [], '签入本身不是实际附件');
      assert.deepEqual(publicationReviewAccessForInvocation(codex, 'fixture', codexRaw, ['codex', '--image', path.join(root, a.path)])?.images,
        [{ ...a, read: 'success', source: 'native-input' }]);
      const claude = request(root, 'claude', 'fixture', [a, b]);
      const claudeRaw = jsonl([{ type: 'system', subtype: 'init', session_id: 'fixture' },
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: a.path } },
          { type: 'tool_use', id: 'b', name: 'Read', input: { file_path: b.path } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: [{ type: 'image', source: {
          type: 'base64', data: fs.readFileSync(path.join(root, a.path)).toString('base64'),
        } }] }, { type: 'tool_result', tool_use_id: 'b', is_error: true }] } }]);
      assert.deepEqual(publicationReviewAccessForInvocation(claude, 'fixture', claudeRaw), { capability: 'unknown', signedImages: [a, b], images: [
        { ...a, read: 'success', source: 'native-read' }, { ...b, read: 'failure', source: 'native-read' },
      ] });
      assert.equal(publicationReviewAccessForInvocation({ ...claude, context: { ...claude.context, phase: 'questioning' } }, 'fixture', claudeRaw), undefined);
    }) },
  ]);
}
