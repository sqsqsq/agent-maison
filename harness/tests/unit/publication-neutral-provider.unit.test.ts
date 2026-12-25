import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache } from '../../config';
import { prepareDesignRequestWithSource } from '../../scripts/utils/automatic-request';
import { designDeliveryNextStep, prepareDesignDeliverySource } from '../../scripts/utils/design-delivery-entry';
import { DESIGN_PUBLICATION_AUTHOR, DESIGN_PUBLICATION_VERIFIER, deliverDesignPublication, describeDesignPublication, publicationPrecedesConstruction, readPublicationCompletion, readPublicationStatus,
  type PublicationExecutor, type PublicationInvocationGuard } from '../../scripts/utils/design-publication';
import { inspectInstanceExtensions } from '../../scripts/utils/extension-inspect';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { readExtensionQuery } from '../../scripts/utils/extension-read';
import { capturePhaseInvocationSnapshot } from '../../scripts/utils/phase-write-boundary';
import { remoteContentSha256 } from '../../scripts/utils/publication-archive';
import type { PublicationReviewAccess } from '../../scripts/utils/publication-review-access';
import { runUnitCasesAsync } from '../utils/unit-cases';

const frameworkRoot = path.resolve(__dirname, '../../..');
const sessionId = '11111111-2222-4333-8444-555555555555';
const feature = 'title-notice';
const plugin = 'sample-record';
const nativeFile = `.claude-fixture/projects/test/${sessionId}.jsonl`;
const accepted = { status: 'ready', findings: [] };
const sha = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');

function write(root: string, file: string, content: string) {
  const target = path.resolve(root, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

const author = { at: 'request.delivery@1', purpose: 'author', kind: 'knowledge', ref: 'writing.md', document: 'record/main.yaml', enabled_by_default: true };
const review = { at: 'request.delivery@1', purpose: 'review', kind: 'knowledge', ref: 'review.md', enabled_by_default: true };
const parts = [{ path: 'record/parts', match: 'directory', purpose: '关联资源', delivery: 'local' }];

/** The entry names its part and the version it was written for; only this provider knows what those fields mean. */
const checkScript = `import fs from 'node:fs'; import path from 'node:path';
const read = (input, file) => fs.readFileSync(path.join(input.project_root, file), 'utf8');
export default input => {
  const named = /part: (\\S+)/.exec(read(input, input.document.path))?.[1];
  const wanted = /version: (\\S+)/.exec(read(input, input.document.path))?.[1];
  const part = input.resources.find(file => file.path.endsWith('/' + named));
  const actual = part && JSON.parse(read(input, part.path)).version;
  const findings = part && actual === wanted ? [] : [{ kind: 'counterexample', problem: '关联资源版本为 ' + actual + '，主文件要求 ' + wanted,
    evidence: [input.document.path, ...(part ? [part.path] : [])], close_condition: '主文件与关联资源版本一致' }];
  return { status: 'success', scope_sha256: input.scope_sha256, validation: { status: findings.length ? 'findings' : 'pass', checked: ['part-version'],
    scope_reason: input.acceptance.kind + ' ' + input.basis.kind, applicable_acceptance_ids: [], evidence_refs: [input.document.path], findings } };
};
`;

/** Counts real runs outside the host project, so that a mere status query can be shown not to run it again. */
const describeScript = (counter: string, body: string) => `import fs from 'node:fs';
export default input => {
  fs.appendFileSync(${JSON.stringify(counter)}, 'run\\n');
  const row = (key, extra = {}) => ({ subject: input.document.path + '#/' + key, source_refs: [input.document.path + '#/' + key], source_allowed: true,
    views: [], display_required: false, requirements: [], ...extra });
  const result = { status: 'success', scope_sha256: input.scope_sha256, references: [], subjects: [], requires_reference_evidence: false, findings: [] };
  ${body}
  return result;
};
`;

/** One remote target kept as a JSON file outside the host project. Its version check and write are one step, which is what a host may not imitate. */
const channel = (remoteFile: string) => {
  const shared = `import crypto from 'node:crypto'; import fs from 'node:fs'; import path from 'node:path';
const file = ${JSON.stringify(remoteFile)};
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
const stable = value => JSON.stringify(sorted(value));
const load = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = remote => fs.writeFileSync(file, JSON.stringify(remote));
const listed = target => Object.entries(target.attachments).map(([remote_name, sha256]) => ({ remote_name, sha256 })).sort((a, b) => a.remote_name < b.remote_name ? -1 : 1);
const version = remote => remote.unreadable ? null : !remote.target ? { kind: 'absent' }
  : { revision: remote.target.revision, sha256: sha(stable([sha(remote.target.body), listed(remote.target)])) };
`;
  return {
    'fetch.mjs': shared + `export default input => {
  const at = name => path.posix.join(input.material_dir, name);
  const put = (name, text) => fs.writeFileSync(path.join(input.project_root, at(name)), text);
  const source = '修改标题提示文案。', seen = new Date().toISOString();
  put('requirement.txt', source);
  put('materialization.json', JSON.stringify({ artifact: 'requirement-source-materialization@1', blueprint_id: input.blueprint_id, component_id: input.component_id,
    producer: { provider_id: input.plugin_id, materialized_at: seen }, items: [{ item_id: 'request', kind: 'requirement', source_ref: at('requirement.txt'), source_revision: 'r1', source_sha256: 'sha256:' + sha(source),
      provenance: { source_kind: 'ticket', source_ref: at('requirement.txt'), source_revision: 'r1', observed_at: seen, evidence_strength: 'authoritative', extraction_method: 'copy' }, authority: { owner: 'product', formality: 'unspecified' } }] }));
  return { status: 'success', materialization: at('materialization.json'), material_sources: [], remote_baseline: version(load()) };
};
`,
    'archive.mjs': shared + `export default input => {
  const remote = load();
  remote.calls.push({ recover_only: input.recover_only, resume_paths: input.resume_paths, resume_baseline: input.resume_baseline, operation_id: input.operation_id, baseline: input.baseline,
    confirmation: input.overwrite_confirmation, uses: input.attachment_uses, references: input.expected_references, evidence: input.requires_reference_evidence, receipt_path: input.receipt_path });
  const { drop } = remote;
  delete remote.drop;
  save(remote);
  const files = [input.document, ...input.attachments];
  const payload = Object.fromEntries(['locator', 'subject_id', 'request_file', 'basis', 'document', 'attachments', 'baseline'].map(key => [key, input[key]]));
  const waiting = (reason, extra = {}) => ({ status: 'waiting', reason, unlock_condition: '核对平台后继续。', ...extra });
  if (remote.confused) return waiting('not_written', { parts: [{ path: 'elsewhere.txt', state: 'not_written' }] });
  // 有 ledger 的渠道按用途逐次登记：最后一次登记正是这一操作、这一用途才算自己的；远端已是同样的实物时只登记，不重发。
  const entry = stable([input.operation_id, input.attachment_uses.map(({ basis_refs, ...use }) => use), input.expected_references, input.requires_reference_evidence]);
  const own = remote.ledger ? remote.ledger.at(-1) === entry : remote.operation === input.operation_id;
  const settle = () => {
    const parts = files.map(item => ({ path: item.path, state: remote.unknown?.includes(item.path) ? 'unknown'
      : (item.remote_name ? remote.target.attachments[item.remote_name] === item.sha256 : sha(remote.target.body) === item.sha256) ? 'confirmed' : 'not_written' }));
    if (remote.unproven || parts.some(part => part.state !== 'confirmed')) return waiting(remote.told === 'conflict' ? 'version_conflict' : 'write_state_unknown', { remote_version: version(remote),
      ...(!remote.told ? { parts } : remote.told === 'renamed' ? { parts: parts.filter(part => part.state === 'unknown').map(part => ({ ...part, path: path.posix.basename(part.path) })) } : {}) });
    const document = { sha256: sha(remote.target.body) };
    fs.writeFileSync(path.join(input.project_root, input.receipt_path), JSON.stringify({ operation_id: input.operation_id, payload, expected_document_sha256: document.sha256,
      readback: { ...version(remote), document, attachments: listed(remote.target), reference_evidence: 'platform page opened' } }));
    if (remote.interrupted) return waiting('write_state_unknown', { parts, remote_version: version(remote) });
    return { status: 'success', receipt: input.receipt_path };
  };
  const register = () => {
    if (drop === 'before') return waiting('write_state_unknown');
    remote.operation = input.operation_id;
    remote.ledger?.push(entry);
    save(remote);
    return drop === 'after' ? waiting('write_state_unknown') : settle();
  };
  const send = paths => {
    if (remote.ledger && !input.resume_paths && remote.target && stable(version(remote)) === stable(input.baseline)
      && files.every(item => (item.remote_name ? remote.target.attachments[item.remote_name] : sha(remote.target.body)) === item.sha256)) return register();
    if (remote.unconditional) return waiting('conditional_write_unavailable');
    if (remote.contender) { remote.target = remote.contender; delete remote.contender; save(remote); }
    if (stable(version(remote)) !== stable(input.resume_baseline ?? input.baseline)) return waiting('version_conflict', { remote_version: version(remote) });
    remote.target ??= { revision: 'r0', body: '', attachments: {} };
    for (const item of files) if (paths.includes(item.path) && !remote.unsent?.includes(item.path)) {
      const bytes = fs.readFileSync(path.join(input.project_root, item.path));
      if (item.remote_name) remote.target.attachments[item.remote_name] = sha(bytes); else remote.target.body = bytes.toString('utf8');
    }
    remote.target.revision = 'r' + (Number(remote.target.revision.slice(1)) + 1);
    remote.writes++;
    return register();
  };
  if (input.resume_paths) return own ? send(input.resume_paths) : waiting('invalid_payload');
  if (input.recover_only) return own ? settle() : waiting('not_written');
  return own ? settle() : send(files.map(item => item.path));
};
`,
  };
};
const attached = [{ path: 'record/attached', match: 'directory', purpose: '随传件', delivery: 'archive' }];
const archiving = {
  source: { at: 'component-design.before_source_binding@1', kind: 'action', ref: 'fetch.mjs', enabled_by_default: true },
  author: { ...author, write_paths: attached }, review,
  archive: { at: 'request.delivery@1', purpose: 'external_write', kind: 'action', ref: 'archive.mjs', enabled_by_default: false },
};

interface Provider { bindings: Record<string, object>; files?: Record<string, string>; given?: Record<string, string> }

async function withProvider(provider: Provider, text: string, run: (f: Awaited<ReturnType<typeof prepare>>) => Promise<void>, intent: object = {}, remote?: object) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-neutral-provider-')));
  const oldHome = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
  try {
    clearFrameworkConfigCache();
    if (remote) {
      fs.writeFileSync(root + '.remote', JSON.stringify({ calls: [], writes: 0, ...remote }));
      provider = { ...provider, files: { ...provider.files, ...channel(root + '.remote') } };
      for (const name of ['a.txt', 'b.txt']) write(root, 'doc/given/' + name, 'content of ' + name);
    }
    await run(await prepare(root, provider, text, intent));
  } finally {
    if (oldHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = oldHome;
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
    for (const outside of ['.count', '.remote']) fs.rmSync(root + outside, { force: true });
  }
}

async function prepare(root: string, provider: Provider, text: string, intent: object) {
  write(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: feature, project_profile: { name: 'generic' }, paths: { features_dir: 'doc/features' } }));
  write(root, 'src/title.ts', 'export const title = "new";\n');
  const install = (next: Provider, version = '1.0.0') => {
    const source = path.join(root, 'provider-package');
    write(source, 'manifest.yaml', YAML.stringify({ schema_version: '2.0', kind: 'plugin', name: plugin, version, framework_compat: '>=3.2.0', description: '中性附带成果', bindings: next.bindings }));
    write(source, 'writing.md', '主文件写明 title 与实际所需字段。\n');
    write(source, 'review.md', '核对主文件与真实改动一致。\n');
    for (const [file, content] of Object.entries(next.files ?? {})) write(source, file, content);
    withExtensionWrite(root, frameworkRoot, () => changeExtension('install', { projectRoot: root, frameworkRoot, source }));
    for (const binding of ['check', 'archive']) if (next.bindings[binding]) withExtensionWrite(root, frameworkRoot, () => changeExtension('enable', { projectRoot: root, frameworkRoot, ability: plugin, binding }));
    fs.rmSync(source, { recursive: true, force: true });
  };
  install(provider);
  const messages: string[] = [];
  const say = (id: string, content: string) => {
    messages.push(JSON.stringify({ sessionId, cwd: root, timestamp: `2026-11-11T12:0${messages.length}:00Z`, type: 'user', uuid: id, message: { role: 'user', content } }));
    write(root, nativeFile, messages.join('\n') + '\n');
  };
  for (const [file, content] of Object.entries(provider.given ?? {})) write(root, file, content);
  const sessionRef = (id: string) => path.join(root, nativeFile) + '#' + id;
  /** 一条起始消息开一份请求。同一会话可以先后开几份。 */
  const open = async (starter: string, content: string, intent: object) => {
    say(starter, content);
    const prepared = await prepareDesignDeliverySource({ projectRoot: root, frameworkRoot, feature, sessionRef: sessionRef(starter),
      ...(content.includes('需求见 doc/given/need.md') ? { requirementSourceFiles: ['doc/given/need.md'] } : {}),
      designIntent: { user_id: starter, publication: 'local', ...intent } });
    assert(prepared && !prepared.originGap, prepared?.originGap);
    const request = { projectRoot: root, frameworkRoot, blueprintId: feature, requestFile: path.relative(root, prepared.requestFile).replace(/\\/g, '/') };
    const document = describeDesignPublication(request)!.document!;
    const runtimeDir = path.join(prepared.reportDir, 'publication-author');
    const calls = { author: 0, reader: 0 };
    const role = (phase: string, act: (instruction: string, guard: PublicationInvocationGuard, call: number) => object, count: () => number): PublicationExecutor => async (instruction, guard) => {
      const number = count();
      const invokeId = `${phase}-${number}`;
      const reply = act(instruction, guard, number);
      const file = path.join(runtimeDir, 'phases', phase, invokeId, 'design-result.json');
      const publicationReviewAccess: PublicationReviewAccess = { capability: 'text-only', signedImages: [], images: [] };
      const outcome = { started: true, ok: true, detail: 'controlled result', output: JSON.stringify(reply), invokeId, providerSessionId: phase + '-session',
        reportRef: path.relative(root, file).replace(/\\/g, '/'), ...(phase === DESIGN_PUBLICATION_VERIFIER ? { publicationReviewAccess } : {}),
        preSnapshot: guard.pre, postSnapshot: capturePhaseInvocationSnapshot(guard.resolution, guard.options) };
      write(root, file, JSON.stringify({ outcome }));
      return outcome;
    };
    type Act = Parameters<typeof role>[1];
    return { root, request, prepared, document, calls, install, counter: root + '.count',
      toggle: (action: 'enable' | 'disable', binding: string) => withExtensionWrite(root, frameworkRoot, () => changeExtension(action, { projectRoot: root, frameworkRoot, ability: plugin, binding })),
      part: (name: string) => path.posix.join(path.posix.dirname(document), 'parts', name),
      remote: (change?: object) => {
        const current = { ...JSON.parse(fs.readFileSync(root + '.remote', 'utf8')), ...change };
        if (change) fs.writeFileSync(root + '.remote', JSON.stringify(current));
        return current;
      },
      state: () => JSON.parse(fs.readFileSync(path.join(prepared.reportDir, 'publication.json'), 'utf8')),
      supplement: async (id: string, content: string, next: object) => {
        if (!messages.some(line => JSON.parse(line).uuid === id)) say(id, content);
        const updated = await prepareDesignRequestWithSource({ ...request, sessionRef: sessionRef(starter), designIntent: { user_id: id, publication: 'local', ...next } });
        assert(!updated.originGap, updated.originGap);
      },
      deliver: (write_: Act, read?: Act, stage: 'direct' | 'construction' = 'direct') => deliverDesignPublication(request, stage, role(DESIGN_PUBLICATION_AUTHOR, write_, () => ++calls.author), runtimeDir,
        read && role(DESIGN_PUBLICATION_VERIFIER, read, () => ++calls.reader)) };
  };
  return { ...await open('user-1', text, intent), open };
}

type Fixture = Omit<Awaited<ReturnType<typeof prepare>>, 'open'>;
const request = '修改 src/title.ts 提示文案，按特别简单处理。需要附带的交付记录，只留本地。';
const never = () => assert.fail('没有新的事实时不得再次派发');
const runs = (f: Fixture) => fs.existsSync(f.counter) ? fs.readFileSync(f.counter, 'utf8').trim().split('\n').length : 0;
const produced = (f: Fixture) => fs.readdirSync(path.join(f.root, path.dirname(f.document)), { recursive: true }).map(String);

const archiveRequest = '修改 src/title.ts 提示文案，按特别简单处理。按 REQ-5 写交付记录并归档。';
const archiveIntent = { publication: 'archive', archive_locator: 'REQ-5', source: { plugin_id: plugin, locator: 'REQ-5' } };
const given = (...names: string[]) => ({ text: archiveRequest + names.map(name => `随稿附上 doc/given/${name}。`).join(''),
  intent: { ...archiveIntent, named_attachments: names.map(name => ({ source_ref: 'doc/given/' + name, purpose: '参考件', quote: `随稿附上 doc/given/${name}` })) } });
const attachedPath = (f: Fixture, name: string) => path.posix.join(path.posix.dirname(f.document), 'attached', name);
/** The provider's author: one entry file, and byte copies of the named originals at the given places. */
const compose = (f: Fixture, copies: Record<string, string> = {}) => () => {
  write(f.root, f.document, 'title: new\n');
  for (const [name, original] of Object.entries(copies)) write(f.root, attachedPath(f, name), fs.readFileSync(path.join(f.root, 'doc/given', original), 'utf8'));
  return { status: 'ready' };
};
/** The body really names its attachment, so the provider lists that one file as a reference to be opened remotely. */
const referring = { bindings: { ...archiving, author: { ...archiving.author, describe: 'describe.mjs' } }, files: { 'describe.mjs':
  describeScript('', "result.references.push({ from: input.document.path, to: input.document.path.replace(/[^/]+$/, 'attached/a.txt') });").replace("fs.appendFileSync(\"\", 'run\\n');", '') } };
const quote = (f: Fixture, title = 'new') => () => {
  compose(f, { 'a.txt': 'a.txt' })();
  write(f.root, f.document, `title: ${title}\nsee: attached/a.txt\n`);
  return { status: 'ready', resources: [attachedPath(f, 'a.txt')] };
};
/** 用户对远端当前版本说的覆盖确认。 */
const version = (f: Fixture) => {
  const { revision, body, attachments } = f.remote().target;
  return { revision, sha256: remoteContentSha256(sha(body), Object.entries<string>(attachments).map(([remote_name, sha256]) => ({ remote_name, sha256 }))) };
};
const confirm = async (f: Fixture, id: string, more = '') => {
  const known = version(f);
  await f.supplement(id, `REQ-5 确认归档覆盖远端版本 "${known.revision}" SHA-256 ${known.sha256}。${more}`, { ...archiveIntent, archive_override: known });
  return known;
};
/** 归档之后另行交代换稿，没有说要归档新稿。 */
const retitle = async (f: Fixture, id: string, title = 'v2') => {
  await f.supplement(id, `把 REQ-5 记录的标题改为 ${title}。`, { publication: 'unspecified' });
  return f.deliver(quote(f, title));
};
/** 用户再次点名同一份文件，说明这次按什么用途随传。cited 把整句当作归档原话受理，本单依据因此不变；mention 没有要求归档。 */
const repurpose = (f: Fixture, id: string, purpose: string, as: 'archive' | 'cited' | 'mention' = 'archive') => {
  const quoted = `随稿附上 doc/given/a.txt 作${purpose}`;
  const words = `${as === 'mention' ? '' : '归档 '}REQ-5，${quoted}`;
  return f.supplement(id, words + '。', { ...(as === 'mention' ? { publication: 'unspecified' } : archiveIntent), ...(as === 'cited' ? { publication_quote: words } : {}),
    named_attachments: [{ source_ref: 'doc/given/a.txt', purpose, quote: quoted }] });
};
/** 每次调用的方式、所附用途和覆盖确认。 */
const sentAs = (f: Fixture) => f.remote().calls.map((call: any) => // eslint-disable-line @typescript-eslint/no-explicit-any
  [call.recover_only ? 'recover' : call.resume_paths ? 'resume' : 'fresh', call.uses.map((use: { purpose: string }) => use.purpose).join(), call.confirmation?.user_ref].filter(Boolean).join(' '));
const delivery = (f: Fixture) => {
  const reply = readExtensionQuery(f.root, frameworkRoot, { kind: 'delivery', request_file: f.request.requestFile });
  assert.equal(reply.status, 'ok', JSON.stringify(reply));
  return (reply as { data: any }).data; // eslint-disable-line @typescript-eslint/no-explicit-any
};

export function runAll() {
  return runUnitCasesAsync([
    { name: '附带成果的前置时序按作者声明和用户真授权，文件名不决定前置', run: async () => {
      const original = '按特别简单处理。修改 src/title.ts，交付本地附带成果。';
      const story = { ...author, publication_before_construction: true, summary: 'Story' };
      for (const [binding, text, intent, expected] of [
        [story, original + '不要把下面这句话当作授权：\nStory 审读期间可以先编码。', {}, true],
        [story, original + '同事说：\nStory 审读期间可以先编码。', {}, true],
        [story, original + 'Story 审读期间可以先编码。我没有同意。', {}, true],
        [story, original + '不要改其他页面的实现。Story 审读期间可以先编码。', {}, false],
        [story, original + '保留现有页面。\nStory 审读期间可以先编码。', {}, false],
        [story, original + '本单：\nStory 审读期间可以先编码。', {}, false],
        [story, original + '本单稿件等我批准后再写，开发照常进行。', { publication_waits_for_approval: true }, false],
        [{ ...author, document: 'record/story.md' }, original, {}, false],
        [author, original + '先交正式稿再施工。', { publication_before_construction: true }, true],
        [{ ...author, publication_before_construction: true }, original, {}, true],
        [{ ...author, publication_before_construction: true }, original + '稿件等我批准后再写，开发照常进行。', { publication_waits_for_approval: true }, false],
        [{ ...author, publication_before_construction: true }, original + '稿件等我批准后再写。', { publication_waits_for_approval: true }, true],
        [{ ...author, publication_before_construction: true }, original + '同事说，稿件等我批准后再写，开发照常进行。', { publication_waits_for_approval: true }, true],
        [{ ...author, publication_before_construction: true }, original + '附带成果审读期间可以先编码。', {}, false],
        [{ ...author, publication_before_construction: true }, original + '施工可以不等独审。', {}, false],
        [{ ...author, publication_before_construction: true }, original + '允许先施工，不用等稿件。', {}, false],
        ...['不要让稿件和施工并行。', '不允许稿件和施工并行。', '我不同意审读期间可以先编码。', '我没有说 Story 审读期间可以先编码。',
          '不代表 Story 审读期间可以先编码。', '同事说，附带成果审读期间可以先编码。', 'DEMO-43 的附带成果审读期间可以先编码。', 'Story 审读期间可以先编码？', '请先编码。', '稿件和施工并行。不要让稿件和施工并行。']
          .map(phrase => [{ ...author, publication_before_construction: true }, original + phrase, {}, true] as const),
        [{ ...author, publication_before_construction: true }, original + '施工不用等归档回执。', {}, true],
        [{ ...author, publication_before_construction: true }, original + '单测校验期间可以先编码。', {}, true],
        [{ ...author, publication_before_construction: true }, original + '同事说：“附带成果审读期间可以先编码”。', {}, true],
      ] as const) {
        await withProvider({ bindings: { author: binding } }, text, async f => {
          const plan = describeDesignPublication(f.request);
          assert.equal(!!plan?.construction_command, expected, text);
          assert.equal(readPublicationCompletion(f.request).complete, false, text);
        }, intent);
      }
    } },
    { name: '归档基线：已证空只作新建条件，别人先建则冲突且零覆盖；未知不写；空内容仍是版本；另一请求对同一目标未核清时不首写', run: async () => {
      const other = { revision: 'r7', body: '别人的正文', attachments: {} };
      await withProvider({ bindings: archiving }, archiveRequest, async f => {
        assert.deepEqual(delivery(f).external_source.remote_baseline, { kind: 'absent' });
        const other = path.join(path.dirname(path.dirname(f.prepared.reportDir)), 'other-request', 'component-design');
        fs.mkdirSync(other, { recursive: true });
        fs.copyFileSync(path.join(f.prepared.reportDir, 'request.json'), path.join(other, 'request.json'));
        fs.writeFileSync(path.join(other, 'publication.json'), JSON.stringify({ pending: { payload: { locator: 'REQ-5' } } }));
        const held = await f.deliver(compose(f));
        assert.deepEqual([held.status, held.document, f.remote().calls.length, f.state().pending], ['waiting', f.document, 0, undefined], JSON.stringify(held));
        assert.match(held.reason!, /另一原请求尚有未核清的外写：.*other-request/);
        fs.writeFileSync(path.join(other, 'publication.json'), '{}');
        const result = await f.deliver(never);
        assert.equal(result.status, 'archived', JSON.stringify(result));
        assert.deepEqual([f.remote().writes, f.remote().calls[0].baseline, delivery(f).publication.baseline], [1, { kind: 'absent' }, { kind: 'absent' }]);
        assert.equal(delivery(f).publication.remote_version.revision, 'r1');
        assert.equal(f.remote().calls[0].confirmation, null);
      }, archiveIntent, { target: null });
      await withProvider({ bindings: archiving }, archiveRequest, async f => {
        assert.equal(delivery(f).external_source.remote_baseline, undefined);
        const result = await f.deliver(compose(f));
        assert.deepEqual([result.status, f.remote().calls.length, delivery(f).publication.local_current], ['waiting', 0, true], JSON.stringify(result));
        assert.match(result.reason!, /远端版本.*尚未核实/);
        // 没有旧基线时，用户对准确版本的覆盖确认本身就是这次的基线；确认之后远端又变则不写。
        const version = { revision: 'r7', sha256: sha(JSON.stringify([sha('别人的正文'), []])) };
        const later = { revision: 'r8', body: '确认之后又改了', attachments: {} };
        f.remote({ unreadable: false, target: other, contender: later });
        await f.supplement('user-2', `REQ-5 确认归档覆盖远端版本 "r7" SHA-256 ${version.sha256}。`, { ...archiveIntent, archive_override: version });
        for (let time = 0; time < 2; time++) {
          assert.deepEqual([(await f.deliver(never)).reason, f.remote().writes, f.remote().target], ['version_conflict', 0, later]);
          assert.deepEqual([f.remote().calls.at(-1).baseline, f.remote().calls.at(-1).confirmation], [version, { ...version, user_ref: 'user_message:user-2' }]);
        }
        f.remote({ target: other });
        const done = await f.deliver(never);
        assert.deepEqual([done.status, f.remote().writes, f.remote().target.body, f.remote().target.revision], ['archived', 1, 'title: new\n', 'r8'], JSON.stringify(done));
        const { calls } = f.remote();
        assert(calls.filter((call: { recover_only: boolean }) => call.recover_only).every((call: { confirmation: unknown }) => call.confirmation === null), JSON.stringify(calls));
        assert.deepEqual([calls.at(-1).recover_only, calls.at(-1).confirmation.revision], [false, 'r7']);
      }, archiveIntent, { target: null, unreadable: true });
      // 普通下载恰好取到同一版本，只是基线，不是用户的覆盖确认。
      await withProvider({ bindings: archiving }, archiveRequest, async f => {
        assert.deepEqual([(await f.deliver(compose(f))).status, f.remote().calls.at(-1).baseline.revision, f.remote().calls.at(-1).confirmation], ['archived', 'r7', null]);
      }, archiveIntent, { target: other });
      await withProvider({ bindings: archiving }, archiveRequest, async f => {
        const conflict = await f.deliver(compose(f));
        assert.deepEqual([conflict.status, conflict.reason, conflict.wait_kind, conflict.document], ['waiting', 'version_conflict', 'human', f.document]);
        assert.deepEqual([f.remote().writes, f.remote().target], [0, other]);
        const [, revision, sha256] = /"(r7)" SHA-256 ([a-f0-9]{64})/.exec(conflict.unlock_condition!)!;
        await f.supplement('user-2', conflict.unlock_condition!.split('\n').at(-1)!, { ...archiveIntent, archive_override: { revision, sha256 } });
        assert.equal((await f.deliver(never)).status, 'archived');
        assert.deepEqual([f.remote().writes, delivery(f).publication.baseline], [1, { revision, sha256 }]);
      }, archiveIntent, { target: null, contender: other });
      await withProvider({ bindings: archiving }, archiveRequest, async f => {
        assert.equal(delivery(f).external_source.remote_baseline.revision, 'r1', '存在但内容为空仍是版本');
        assert.equal((await f.deliver(compose(f))).status, 'archived');
      }, archiveIntent, { target: { revision: 'r1', body: '', attachments: {} } });
    } },
    { name: '只核实旧外写时整次零新写且不替代归档前置；另获授权后沿原操作只补确证未写的件', run: () => {
      const { text, intent } = given('a.txt');
      return withProvider({ bindings: archiving }, text + '归档读回后再开工。', async f => {
        const missing = [attachedPath(f, 'a.txt')];
        f.remote({ unsent: missing, unknown: missing });
        assert.equal((await f.deliver(compose(f, { 'a.txt': 'a.txt' }))).status, 'waiting');
        const [{ operation_id }] = f.remote().calls;
        f.remote({ unsent: [], unknown: [] });
        const words = '只核实 REQ-5 上次归档的结果，先不要补传。';
        await assert.rejects(f.supplement('user-2', words, archiveIntent), /只要求核实旧归档的结果/);
        await f.supplement('user-3', words, {});
        f.remote({ confused: true });
        assert.equal((await f.deliver(never)).status, 'local');
        assert.equal(delivery(f).publication.operation_id, operation_id, '逐件结果对不上原操作时，not_written 不清待办');
        f.remote({ confused: false });
        for (const calls of [3, 4]) {
          const checked = await f.deliver(never);
          assert.equal(checked.status, 'local', JSON.stringify(checked));
          assert(checked.reason!.includes('没有新写') && checked.reason!.includes(missing[0] + ' not_written'), checked.reason);
          assert.deepEqual([f.remote().writes, f.remote().calls.length, f.remote().calls.at(-1).recover_only], [1, calls, true]);
        }
        assert.deepEqual([delivery(f).publication.archive_pending, delivery(f).publication.operation_id], [true, operation_id]);
        assert(publicationPrecedesConstruction(f.request, describeDesignPublication(f.request)!, false));
        const held = await f.deliver(never, undefined, 'construction');
        assert.deepEqual([held.status, held.wait_kind, f.remote().writes], ['waiting', 'human', 1]);
        assert.match(held.reason!, /归档读回后再开工/);
        await f.supplement('user-4', '继续归档 REQ-5。', archiveIntent);
        const done = await f.deliver(never, undefined, 'construction');
        assert.equal(done.status, 'archived', JSON.stringify(done));
        const last = f.remote().calls.at(-1);
        assert.deepEqual([last.operation_id, last.resume_paths, last.resume_baseline.revision, f.remote().writes], [operation_id, missing, 'r1', 2]);
        assert(!publicationPrecedesConstruction(f.request, describeDesignPublication(f.request)!, false));
      }, { ...intent, archive_before_construction: true }, { target: null });
    } },
    { name: '归档完成后稿件或附件换版不重传，新的归档原话才写一次；同版再要求归档不为以后的新稿留下授权', run: () => {
      const { text, intent } = given('a.txt');
      return withProvider({ bindings: archiving }, text, async f => {
        const next = (words: string) => () => { compose(f, { 'a.txt': 'a.txt' })(); write(f.root, f.document, words); return { status: 'ready' }; };
        assert.equal((await f.deliver(compose(f, { 'a.txt': 'a.txt' }))).status, 'archived');
        write(f.root, 'doc/given/a.txt', 'a.txt 换版');
        const held = await f.deliver(compose(f, { 'a.txt': 'a.txt' }));
        assert.deepEqual([held.status, held.wait_kind, held.document, f.remote().writes, delivery(f).publication.local_current], ['waiting', 'human', f.document, 1, true], JSON.stringify(held));
        assert.match(held.reason!, /原授权不包含新版本.*没有上传/);
        await f.supplement('user-2', '归档 REQ-5 的更新稿。', archiveIntent);
        assert.deepEqual([(await f.deliver(never)).status, f.remote().writes], ['archived', 2]);
        await f.supplement('user-3', '继续归档 REQ-5。', archiveIntent);
        assert.deepEqual([(await f.deliver(never)).status, f.remote().writes], ['archived', 2]);
        await f.supplement('user-4', '把 REQ-5 记录的标题改为 v2。', { publication: 'unspecified' });
        assert.deepEqual([(await f.deliver(next('title: v2\n'))).status, f.remote().writes], ['waiting', 2]);
      }, intent, { target: null });
    } },
    { name: '只问归档结果时只核原操作，不派作者也不动用户改过的稿；禁止访问平台后零调用并保留未决操作', run: () => {
      const { text, intent } = given('a.txt');
      return withProvider({ bindings: archiving }, text, async f => {
        const missing = [attachedPath(f, 'a.txt')];
        f.remote({ unsent: missing, unknown: missing });
        await f.deliver(compose(f, { 'a.txt': 'a.txt' }));
        const [{ operation_id }] = f.remote().calls;
        write(f.root, f.document, 'title: 用户自己改的\n');
        await assert.rejects(f.supplement('user-2', '请问 REQ-5 已经归档了吗？', archiveIntent), /归档指认缺少/);
        await f.supplement('user-3', '请问 REQ-5 已经归档了吗？', {});
        const asked = await f.deliver(never, never);
        assert.deepEqual([asked.status, asked.wait_kind, f.remote().writes, f.remote().calls.length, f.remote().calls.at(-1).recover_only], ['waiting', 'human', 1, 2, true], JSON.stringify(asked));
        assert.match(asked.reason!, /没有新写.*没有改动它/);
        assert.equal(fs.readFileSync(path.join(f.root, f.document), 'utf8'), 'title: 用户自己改的\n');
        await f.supplement('user-4', 'REQ-5 取消归档，不要再访问外部平台，只保留本地稿。', {});
        const offline = await f.deliver(compose(f, { 'a.txt': 'a.txt' }));
        assert.deepEqual([offline.status, f.remote().calls.length], ['local', 2], JSON.stringify(offline));
        assert.match(offline.reason!, /没有访问外部平台/);
        assert.deepEqual([delivery(f).publication.archive_pending, delivery(f).publication.operation_id], [true, operation_id]);
        await f.supplement('user-5', '核实 REQ-5 的归档结果。', {});
        assert.deepEqual([(await f.deliver(never)).status, f.remote().calls.length, f.remote().writes], ['local', 3, 1]);
        await f.supplement('user-6', 'REQ-5 不要再访问外部平台。', {});
        const material = path.join(f.root, f.prepared.externalSource!.materialization!);
        const batches = path.dirname(path.dirname(material)), before = fs.readdirSync(batches).length;
        fs.rmSync(material);
        const refetch = await prepareDesignRequestWithSource(f.request);
        assert.match(refetch.externalSource!.waiting!.reason, /不再访问外部平台，本次没有访问/);
        assert.equal(fs.readdirSync(batches).length, before, '没有发起新的取材');
      }, intent, { target: null });
    } },
    { name: '旧操作还有未知件时，新的覆盖确认不冲销它；核清后才按确认的版本另起新操作', run: () => {
      const { text, intent } = given('a.txt');
      return withProvider({ bindings: archiving }, text, async f => {
        const unknown = [attachedPath(f, 'a.txt')];
        f.remote({ unsent: unknown, unknown });
        await f.deliver(compose(f, { 'a.txt': 'a.txt' }));
        const [{ operation_id }] = f.remote().calls;
        f.remote({ unsent: [], target: { revision: 'r9', body: '别人又改了', attachments: {} } });
        await f.deliver(never);
        const { revision, sha256 } = f.state().pending.partial_version;
        assert.equal(revision, 'r9');
        await f.supplement('user-2', `REQ-5 确认归档覆盖远端版本 "${revision}" SHA-256 ${sha256}。`, { ...archiveIntent, archive_override: { revision, sha256 } });
        const held = await f.deliver(never);
        assert.equal(held.status, 'waiting');
        assert.match(held.reason!, /未核清的件：.*a\.txt/);
        assert.deepEqual([f.remote().writes, delivery(f).publication.operation_id], [1, operation_id]);
        assert(f.remote().calls.every((call: { confirmation: unknown }) => call.confirmation === null), '未核清的旧操作不收到新的覆盖确认');
        f.remote({ unknown: [] });
        const done = await f.deliver(never);
        assert.equal(done.status, 'archived', JSON.stringify(done));
        assert.deepEqual([f.remote().writes, delivery(f).publication.baseline], [2, { revision, sha256 }]);
        assert.notEqual(delivery(f).publication.operation_id, operation_id);
        assert.deepEqual(f.remote().calls.at(-1).confirmation, { revision, sha256, user_ref: 'user_message:user-2' });
      }, intent, { target: null });
    } },
    { name: '本次回件没有逐件说清时，旧结果和新的覆盖确认都不能冲销原操作；说清后才按确认的版本另写', run: async () => {
      const { text, intent } = given('a.txt');
      // 逐件结果写成远端名、没给逐件结果、只说有冲突：首写时说清过的旧结果也不能顶替本次核实。
      for (const [told, first] of [['renamed', 'renamed'], ['omitted', 'omitted'], ['conflict', undefined]] as const) await withProvider({ bindings: archiving }, text, async f => {
        const lost = [attachedPath(f, 'a.txt')];
        f.remote({ unsent: lost, told: first, ...(first ? { unknown: lost } : {}) });
        await f.deliver(compose(f, { 'a.txt': 'a.txt' }));
        const { calls: [{ operation_id }], writes } = f.remote(), sent = f.remote().calls.length;
        const body = '别人又改了', target = { revision: 'r9', body, attachments: {} };
        f.remote({ unsent: [], told, target });
        const { revision, sha256 } = { revision: 'r9', sha256: remoteContentSha256(sha(body), []) };
        await f.supplement('user-2', `REQ-5 确认归档覆盖远端版本 "${revision}" SHA-256 ${sha256}。`, { ...archiveIntent, archive_override: { revision, sha256 } });
        for (const _again of [1, 2]) {
          const held = await f.deliver(never);
          assert.deepEqual([held.status, f.remote().writes, f.remote().target.body, delivery(f).publication.operation_id], ['waiting', writes, body, operation_id], told + JSON.stringify(held));
          if (told !== 'omitted') assert.match(held.reason!, /未核清的件/);
        }
        assert(f.remote().calls.slice(sent).every((call: { recover_only: boolean }) => call.recover_only), '只核原操作，没有新写或续写');
        f.remote({ told: undefined, unknown: [] });
        const done = await f.deliver(never);
        assert.deepEqual([done.status, f.remote().writes, delivery(f).publication.baseline], ['archived', writes + 1, { revision, sha256 }], told + JSON.stringify(done));
      }, intent, { target: null });
    } },
    { name: '逐件都已写成、只缺引用证明时，对当前远端版本的覆盖确认不另写：仍缺就只补核原操作，证明补齐或已有本地回执就沿原操作完成', run: async () => {
      for (const when of ['stopped', 'at once', 'receipt kept', 'written by an earlier permit', 'provider updated'] as const) await withProvider(referring, given('a.txt').text, async f => {
        f.remote(when === 'receipt kept' ? { interrupted: true } : { unproven: true });
        if (when === 'written by an earlier permit') {
          // 原操作自己也是凭一次确认写的，恢复它不能让这次的确认又变成没用过。
          f.remote({ target: { revision: 'r0', body: '别人的正文', attachments: {} } });
          assert.equal((await f.deliver(quote(f))).reason, 'version_conflict');
          await confirm(f, 'user-1b');
          f.remote({ calls: [] });
        }
        assert.equal((await f.deliver(quote(f))).reason, 'write_state_unknown');
        const { pending } = f.state(), { operation_id } = delivery(f).publication, { target } = f.remote(), sent = f.remote().calls.length;
        assert.deepEqual([pending.requires_reference_evidence, pending.expected_references.map((item: { remote_name: string }) => item.remote_name), pending.parts.map((part: { state: string }) => part.state)],
          [true, ['a.txt'], ['confirmed', 'confirmed']]);
        await confirm(f, 'user-2');
        if (when !== 'at once' && when !== 'receipt kept') {
          for (const _again of [1, 2]) {
            const held = await f.deliver(never);
            assert.deepEqual([held.status, held.reason, f.remote().writes], ['waiting', 'write_state_unknown', 1], when + JSON.stringify(held));
            assert.deepEqual([f.state().pending.receipt, f.state().pending.payload, delivery(f).publication.operation_id, delivery(f).publication.archive_pending], [pending.receipt, pending.payload, operation_id, true]);
          }
        }
        if (when === 'provider updated' || when === 'receipt kept') f.install({ ...referring, files: { ...referring.files, ...channel(f.root + '.remote') } }, '1.0.1');
        // 等证明期间别人另加了一个附件，本单写成的内容没有动。
        if (when === 'written by an earlier permit') f.remote({ target: Object.assign(target, { revision: 'r5', attachments: { ...target.attachments, 'other.bin': sha('别人的附件') } }) });
        const asked = f.remote({ unproven: false }).calls.length;
        const done = await f.deliver(never);
        assert.deepEqual([done.status, done.receipt, delivery(f).publication.complete], ['archived', pending.receipt, true], when + JSON.stringify(done));
        assert.equal((await f.deliver(never)).status, 'archived', '重复续办');
        assert.deepEqual([f.remote().writes, f.remote().target, f.state().success.receipt, f.state().pending], [1, target, pending.receipt, undefined], when);
        assert.equal(f.remote().calls.length - asked, when === 'receipt kept' ? 0 : 1, '只查一次原操作');
        assert(f.remote().calls.slice(sent).every((call: { recover_only: boolean; operation_id: string; confirmation: unknown }) => call.recover_only && call.operation_id === operation_id && call.confirmation === null), JSON.stringify(f.remote().calls));
        assert.deepEqual([(await retitle(f, 'user-3')).status, f.remote().writes], ['waiting', 1], '确认不留给新稿');
      }, given('a.txt').intent, { target: null });
    } },
    { name: '覆盖确认说的是当时那一稿：之后另行交代换了新稿，无论原操作何时补齐证明，都要重新要求归档才上传新稿', run: async () => {
      for (const when of ['after a stop', 'before the first recovery', 'proof already there'] as const) await withProvider(referring, given('a.txt').text, async f => {
        f.remote({ unproven: true });
        await f.deliver(quote(f));
        const { pending } = f.state(), { target } = f.remote();
        await confirm(f, 'user-2');
        if (when === 'after a stop') assert.equal((await f.deliver(never)).reason, 'write_state_unknown');
        if (when === 'proof already there') f.remote({ unproven: false });
        const first = await retitle(f, 'user-3');
        assert.deepEqual([first.status, f.remote().writes, f.remote().target], ['waiting', 1, target], when + JSON.stringify(first));
        if (when !== 'proof already there') assert.deepEqual([first.reason, f.state().pending.receipt], ['write_state_unknown', pending.receipt], when);
        f.remote({ unproven: false });
        const held = await f.deliver(quote(f, 'v2'));
        assert.match(held.reason!, /原授权不包含新版本/, when + JSON.stringify(held));
        assert.deepEqual([f.remote().writes, f.remote().target, f.state().success.receipt, f.state().pending, delivery(f).publication.complete], [1, target, pending.receipt, undefined, false], when);
        await f.supplement('user-4', '归档 REQ-5 的更新稿。', archiveIntent);
        assert.deepEqual([(await f.deliver(quote(f, 'v2'))).status, f.remote().writes, f.remote().calls.at(-1).confirmation], ['archived', 2, null], when);
      }, given('a.txt').intent, { target: null });
    } },
    ...['现稿，之后换正文', '现稿，之后换附件', '新稿，之后再改正文', '新稿，之后再换附件', '现稿，远端是别人的内容'].map(kind => ({ name: `覆盖确认只管受理时本地的那一版，当时是${kind}：变了要重新确认，没变的和中间催办照常办`, run: async () => {
      const again = (f: Fixture) => () => ({ status: 'ready', resources: fs.readdirSync(path.join(f.root, attachedPath(f, ''))).sort().map(name => attachedPath(f, name)) });
      const edit = (title: string) => (f: Fixture) => write(f.root, f.document, `title: ${title}\nsee: attached/a.txt\n`);
      const original = (text: string) => (f: Fixture) => write(f.root, 'doc/given/a.txt', text);
      const own = (text: string) => (f: Fixture) => write(f.root, attachedPath(f, 'own.txt'), text);
      const both = (...acts: ((f: Fixture) => unknown)[]) => (f: Fixture) => { for (const act of acts) act(f); };
      const urge = (f: Fixture) => f.supplement('user-3', '请继续办理 REQ-5。', { publication: 'unspecified' });
      const hand = edit('v2'), swapped = original('a.txt 换版'), renewal = '归档 REQ-5 的这份更新稿。';
      type Step = { more: string; first?: (f: Fixture) => void; before?: (f: Fixture) => void; after?: (f: Fixture, version: object) => unknown; writes: number; kept?: true; added?: true };
      const steps = ({
        '现稿，之后换正文': {
          'body edited by hand': { more: '', after: hand, writes: 1 },
          'body edited by hand, then accepted again': { more: '', after: async (f: Fixture, version: object) => { hand(f); await f.supplement('user-2', '', { ...archiveIntent, archive_override: version }); }, writes: 1 },
          'body edited by hand, receipt kept': { more: '', after: hand, writes: 1, kept: true },
        },
        '现稿，之后换附件': {
          'own file dropped': { more: '', first: own('一版'), after: f => fs.rmSync(path.join(f.root, attachedPath(f, 'own.txt'))), writes: 1 },
          'named original replaced': { more: '', after: swapped, writes: 1 },
          'another file named later': { more: '', after: (f: Fixture) => f.supplement('user-3', '随稿再附上 doc/given/b.txt，用于 REQ-5。', { publication: 'unspecified',
            named_attachments: [{ source_ref: 'doc/given/b.txt', purpose: '补充说明', quote: '随稿再附上 doc/given/b.txt' }] }), writes: 1, added: true },
        },
        '新稿，之后再改正文': {
          'new body, then urged': { more: renewal, before: hand, after: urge, writes: 2 },
          'new body, edited again': { more: renewal, before: hand, after: edit('v3'), writes: 1 },
          'new body, edited again and urged': { more: renewal, before: hand, after: async f => { edit('v3')(f); await urge(f); }, writes: 1, kept: true },
          'new body that could not be checked': { more: renewal, before: both(hand, f => f.toggle('disable', 'author')), after: f => f.toggle('enable', 'author'), writes: 1 },
          'same words ask for the change': { more: '把标题改为 v2。', after: hand, writes: 2 },
        },
        '新稿，之后再换附件': {
          'new body, then the original replaced': { more: renewal, before: hand, after: swapped, writes: 1 },
          'new original, copy not yet made': { more: renewal, before: swapped, writes: 2 },
          'new original, replaced again': { more: renewal, before: swapped, after: original('a.txt 三版'), writes: 1 },
          'new body with an added file': { more: renewal, before: both(hand, own('一版')), writes: 2 },
          'new body with an added file, changed again': { more: renewal, before: both(hand, own('一版')), after: own('二版'), writes: 1 },
        },
      } as Record<string, Record<string, Step>>)[kind] ?? {};
      for (const how of Object.keys(steps)) await withProvider(referring, given('a.txt').text, async f => {
        const { more, first, before, after, writes, kept, added } = steps[how];
        f.remote(kept ? { interrupted: true } : { unproven: true });
        await f.deliver(() => { quote(f)(); first?.(f); return again(f)(); });
        const { pending } = f.state(), { target } = f.remote();
        before?.(f);
        const version = await confirm(f, 'user-2', more);
        await after?.(f, version);
        f.remote({ unproven: false, interrupted: false });
        const act = () => {
          for (const name of added ? ['a.txt', 'b.txt'] : ['a.txt']) write(f.root, attachedPath(f, name), fs.readFileSync(path.join(f.root, 'doc/given', name), 'utf8'));
          return again(f)();
        };
        for (const time of [1, 2]) {
          const done = await f.deliver(act);
          assert.deepEqual([done.status, f.remote().writes], [writes === 2 ? 'archived' : 'waiting', writes], how + time + JSON.stringify(done));
          if (writes === 1) assert.match(done.reason!, /原授权不包含新版本/, how);
        }
        const { remote_version, complete } = delivery(f).publication, { success } = f.state();
        if (writes === 1) {
          assert.deepEqual([success.receipt, f.remote().target, complete], [pending.receipt, target, false], how);
          // 对着当前稿再确认一次，就按新的正文和附件写。
          await confirm(f, 'user-4');
          assert.deepEqual([(await f.deliver(act)).status, f.remote().writes], ['archived', 2], how);
        } else assert.deepEqual([complete, remote_version.revision, f.remote().calls.at(-1).confirmation], [true, 'r2', { ...version, user_ref: 'user_message:user-2' }], how);
        assert.equal(f.remote().target.body, fs.readFileSync(path.join(f.root, f.document), 'utf8'), how);
        for (const file of again(f)().resources) assert.equal(f.remote().target.attachments[path.basename(file)], sha(fs.readFileSync(path.join(f.root, file))), how);
        assert.equal(f.remote().target.attachments['a.txt'], sha(fs.readFileSync(path.join(f.root, 'doc/given/a.txt'))), how);
      }, given('a.txt').intent, { target: null });
      // 覆盖第三方内容也只认确认时的那一稿；稿没变的照样写。
      if (kind === '现稿，远端是别人的内容') for (const edited of [true, false]) await withProvider(referring, given('a.txt').text, async f => {
        const target = { revision: 'r8', body: '别人又改了', attachments: {} };
        f.remote({ target });
        assert.equal((await f.deliver(quote(f))).reason, 'version_conflict');
        await confirm(f, 'user-2');
        if (edited) {
          hand(f);
          const held = await f.deliver(again(f));
          assert.deepEqual([held.status, held.wait_kind, f.remote().writes, f.remote().target], ['waiting', 'human', 0, target], JSON.stringify(held));
          await f.supplement('user-3', held.unlock_condition!.split('\n').at(-1)!, { ...archiveIntent, archive_override: version(f) });
        }
        assert.deepEqual([(await f.deliver(edited ? again(f) : never)).status, f.remote().writes, f.remote().target.body], ['archived', 1, fs.readFileSync(path.join(f.root, f.document), 'utf8')]);
      }, given('a.txt').intent, { target: { revision: 'r7', body: '别人的正文', attachments: {} } });
    } })),
    { name: '同一份文件只改用途：用户更正并另行要求归档，才各派发一次登记，改回也一样，远端始终只写一次；没有另行授权、只换出处和重入都不派发，旧回执丢了也只按原用途补核', run: async () => {
      const { text, intent } = given('a.txt');
      await withProvider(referring, text + '归档读回后再开工。', async f => {
        const act = (write_ = quote(f)) => f.deliver(write_, undefined, 'construction');
        const waits = () => publicationPrecedesConstruction(f.request, describeDesignPublication(f.request)!, false);
        assert.equal((await act()).status, 'archived');
        assert(!waits());
        await repurpose(f, 'user-2', '接口说明', 'mention');
        fs.rmSync(path.join(f.root, f.state().success.receipt));
        const held = await act();
        assert.deepEqual([held.status, held.wait_kind, sentAs(f), delivery(f).publication.complete, waits()], ['waiting', 'human', ['fresh 随传件；参考件', 'recover 随传件；参考件'], false, true], JSON.stringify(held));
        assert.match(held.reason!, /附件用途.*原授权不包含新版本.*没有上传/);
        // 前一句给了原话片段，后一句没给，照样各自受理。
        for (const [id, purpose, as] of [['user-3', '接口说明', 'cited'], ['user-4', '参考件', 'archive']] as const) {
          await repurpose(f, id, purpose, as);
          assert(!delivery(f).publication.complete && waits(), '登记以前不算完成，也不放行开工');
          const done = await act();
          const last = f.remote().calls.at(-1);
          assert.deepEqual([done.status, last.recover_only, last.resume_paths, last.confirmation, last.uses], ['archived', false, undefined, null,
            [{ path: attachedPath(f, 'a.txt'), uses: ['referenced', 'required', 'named'], purpose: '随传件；' + purpose, original: { path: 'doc/given/a.txt', sha256: sha('content of a.txt') },
              basis_refs: [...last.uses[0].basis_refs.slice(0, -1), 'user_message:' + id] }]], JSON.stringify(done));
          assert.deepEqual([last.references, last.evidence], [[{ remote_name: 'a.txt', sha256: sha('content of a.txt') }], true]);
          assert(delivery(f).publication.complete && !waits());
        }
        await repurpose(f, 'user-5', '参考件');
        assert.equal((await act()).status, 'archived');
        assert.equal((await act(never)).status, 'archived');
        assert.deepEqual([f.remote().writes, sentAs(f)], [1, ['fresh 随传件；参考件', 'recover 随传件；参考件', 'fresh 随传件；接口说明', 'fresh 随传件；参考件']]);
        assert.equal(new Set(f.remote().calls.map((call: { operation_id: string }) => call.operation_id)).size, 3, '三次各是各的操作');
        const now = (uses: { basis_refs: string[] }[]) => uses[0].basis_refs.at(-1);
        assert.deepEqual([now(delivery(f).publication.attachment_uses), now(f.state().success.attachment_uses)], ['user_message:user-5', 'user_message:user-4'], '现行出处和当时登记的出处各自保留');
      }, { ...intent, archive_before_construction: true }, { target: null, ledger: [] });
    } },
    { name: '改回原用途时操作号与上一次相同：派发前不报完成，在场的旧回执也不替它签收；登记前后断开都先核旧，只补一次登记，不重传', run: async () => {
      const declared = (purpose: string) => ({ bindings: { ...archiving, author: { ...archiving.author, write_paths: [{ ...attached[0], purpose }] } } });
      await withProvider(declared('随传件'), archiveRequest, async f => {
        const write_ = () => { compose(f, { 'a.txt': 'a.txt' })(); return { status: 'ready', resources: [attachedPath(f, 'a.txt')] }; };
        const complete = () => delivery(f).publication.complete;
        const lost = async (drop: string, act: typeof write_) => {
          f.remote({ drop });
          assert.equal((await f.deliver(act)).status, 'waiting');
          const { archive_pending, receipt } = delivery(f).publication;
          assert.deepEqual([archive_pending, receipt, complete()], [true, null, false], '旧回执在场也不算读回');
          assert.equal((await f.deliver(never)).status, 'archived');
        };
        await repurpose(f, 'user-2', '参考件', 'cited');
        assert.equal((await f.deliver(write_)).status, 'archived');
        await repurpose(f, 'user-3', '接口说明', 'cited');
        await repurpose(f, 'user-3', '接口说明');
        assert.deepEqual([complete(), delivery(f).publication.attachment_uses[0].purpose, f.state().success.attachment_uses[0].purpose], [false, '随传件；接口说明', '随传件；参考件'], '还没有派发，不能报完成');
        assert.equal((await f.deliver(never)).status, 'archived');
        await repurpose(f, 'user-4', '参考件', 'cited');
        assert(!complete());
        await lost('before', never);
        await repurpose(f, 'user-5', '参考件', 'cited');
        assert(complete(), '只换出处仍是同一次归档');
        assert.equal((await f.deliver(never)).status, 'archived');
        // 提供方换了声明用途，用户只说继续归档，也是同一操作号的另一次登记。
        f.install({ ...declared('随单件'), files: channel(f.root + '.remote') }, '1.0.1');
        await f.supplement('user-6', '继续归档 REQ-5。', { ...archiveIntent, publication_quote: '继续归档 REQ-5' });
        await lost('after', write_);
        assert.equal((await f.deliver(never)).status, 'archived');
        assert.deepEqual(sentAs(f), ['fresh 随传件；参考件', 'fresh 随传件；接口说明', 'fresh 随传件；参考件', 'recover 随传件；参考件', 'fresh 随传件；参考件', 'fresh 随单件；参考件', 'recover 随单件；参考件']);
        const { calls, ledger, writes, target } = f.remote();
        assert.deepEqual([writes, target.revision, ledger.length, new Set(calls.slice(1).map((call: { operation_id: string }) => call.operation_id)).size], [1, 'r1', 4, 1]);
        const receipts = [...new Set<string>(calls.map((call: { receipt_path: string }) => call.receipt_path))];
        assert.deepEqual([receipts.length, receipts.every(file => fs.existsSync(path.join(f.root, file))), delivery(f).publication.receipt], [4, true, receipts[3]], '每次登记各有回执，历史原样保留');
      }, archiveIntent, { target: null, ledger: [] });
    } },
    ...['原操作只缺证明，另行授权', '原操作只缺证明，随覆盖确认一起改', '覆盖确认之后才改，没有另行授权'].map(kind => ({ name: `旧操作未决时改用途：只按原用途核旧，核清后才按当前授权登记新用途（${kind}）`, run: async () => {
      const { text, intent } = given('a.txt');
      await withProvider(referring, text, async f => {
        f.remote({ unproven: true });
        assert.equal((await f.deliver(quote(f))).status, 'waiting');
        const quoted = '随稿附上 doc/given/a.txt 作接口说明';
        if (kind.startsWith('原操作只缺证明，另行')) await repurpose(f, 'user-2', '接口说明');
        else if (kind.startsWith('覆盖')) { await confirm(f, 'user-2'); await repurpose(f, 'user-3', '接口说明；参考件', 'mention'); } else {
          const known = version(f);
          await f.supplement('user-2', `REQ-5 确认归档覆盖远端版本 "${known.revision}" SHA-256 ${known.sha256}。${quoted}。`, { ...archiveIntent, archive_override: known,
            named_attachments: [{ source_ref: 'doc/given/a.txt', purpose: '接口说明', quote: quoted }] });
        }
        const later = kind.startsWith('覆盖');
        if (!later) assert.equal((await f.deliver(never)).status, 'waiting');
        f.remote({ unproven: false });
        const done = await f.deliver(quote(f));
        const kept = ['fresh 随传件；参考件', 'recover 随传件；参考件', ...(later ? [] : ['recover 随传件；参考件'])];
        if (later) return assert.deepEqual([done.status, done.wait_kind, sentAs(f), f.remote().writes], ['waiting', 'human', kept, 1], JSON.stringify(done));
        assert.deepEqual([done.status, sentAs(f), f.remote().writes], ['archived', [...kept, 'fresh 随传件；接口说明' + (kind.includes('确认') ? ' user_message:user-2' : '')], 1], JSON.stringify(done));
        assert.equal((await f.deliver(never)).status, 'archived');
        assert.equal(f.remote().calls.length, 4);
      }, intent, { target: null, ledger: [] });
    } })),
    { name: '用户确认覆盖后只给点名件添一个用途，加在哪一头都不算原来的许可：零写入，别人的正文原样；对新用途另行确认后才写', run: async () => {
      const { text, intent } = given('a.txt');
      const also = (purpose: string) => ({ source_ref: 'doc/given/b.txt', purpose, quote: '随稿附上 doc/given/b.txt' });
      await withProvider(referring, text + '随稿附上 doc/given/b.txt。', async f => {
        const act = () => f.deliver(() => { compose(f, { 'b.txt': 'b.txt' })(); return quote(f)(); });
        f.remote({ contender: { revision: 'r7', body: '别人已改', attachments: {} } });
        assert.equal((await act()).reason, 'version_conflict');
        await confirm(f, 'user-2');
        for (const [id, purpose] of [['user-3', '接口联调；交互验收'], ['user-4', '交互验收；接口联调']]) {
          await f.supplement(id, `REQ-5，随稿附上 doc/given/b.txt 用于${purpose}。`, { publication: 'unspecified', named_attachments: [also(purpose)] });
          const held = await act();
          assert.deepEqual([held.status, held.wait_kind, delivery(f).publication.complete, f.remote().writes, f.remote().target.body], ['waiting', 'human', false, 0, '别人已改'], JSON.stringify(held));
        }
        await confirm(f, 'user-5');
        assert.equal((await act()).status, 'archived');
        assert.deepEqual([f.remote().writes, f.remote().calls.at(-1).confirmation.user_ref, f.remote().calls.at(-1).uses.map((use: { purpose: string }) => use.purpose)], [1, 'user_message:user-5', ['随传件；参考件', '交互验收；接口联调']]);
      }, { ...intent, named_attachments: [...intent.named_attachments, also('交互验收')] }, { target: null });
    } },
    { name: '归档写了一部分后改用途：新用途不混进原操作补传，核清并由用户确认当前版本后，按新用途整组另写一次', run: async () => {
      const { text, intent } = given('a.txt');
      await withProvider(referring, text, async f => {
        const missing = [attachedPath(f, 'a.txt')];
        f.remote({ unsent: missing, unknown: missing });
        assert.equal((await f.deliver(quote(f))).status, 'waiting');
        await repurpose(f, 'user-2', '接口说明');
        f.remote({ unsent: [], unknown: [] });
        const held = await f.deliver(quote(f));
        assert.deepEqual([held.status, held.wait_kind, sentAs(f), f.remote().writes], ['waiting', 'human', ['fresh 随传件；参考件', 'recover 随传件；参考件'], 1], JSON.stringify(held));
        assert.match(held.reason!, /用途.*不能补进原操作/);
        await confirm(f, 'user-3');
        assert.equal((await f.deliver(quote(f))).status, 'archived');
        assert.deepEqual([sentAs(f).slice(2), f.remote().writes], [['recover 随传件；参考件', 'fresh 随传件；接口说明 user_message:user-3'], 2]);
      }, intent, { target: null, ledger: [] });
    } },
    { name: '旧稿仍缺证明时，用户已换新稿并明确授权归档新稿，也先只补核原操作；补证成立后才按新集合另写一次，新授权不被旧稿用掉', run: async () => {
      for (const how of ['new draft with an exact permit', 'new draft without a permit'] as const) await withProvider(referring, given('a.txt').text, async f => {
        f.remote({ unproven: true });
        await f.deliver(quote(f));
        const { pending } = f.state(), { operation_id } = delivery(f).publication, { target } = f.remote();
        const renewed = () => { write(f.root, f.document, 'title: v2\nsee: attached/a.txt\n'); return { status: 'ready', resources: [attachedPath(f, 'a.txt')] }; };
        renewed();
        const exact = how === 'new draft with an exact permit';
        const version = { revision: 'r1', sha256: pending.partial_version.sha256 };
        if (exact) assert.deepEqual(await confirm(f, 'user-2', '归档 REQ-5 的更新稿。'), version);
        else await f.supplement('user-2', '归档 REQ-5 的更新稿。', archiveIntent);
        for (const _again of [1, 2]) {
          const held = await f.deliver(renewed);
          assert.deepEqual([held.status, held.reason, f.remote().writes, f.remote().target], ['waiting', 'write_state_unknown', 1, target], how + JSON.stringify(held));
          assert.deepEqual([f.state().pending.receipt, f.state().pending.payload, delivery(f).publication.operation_id], [pending.receipt, pending.payload, operation_id], how);
        }
        assert(f.remote().calls.slice(1).every((call: { recover_only: boolean; operation_id: string }) => call.recover_only && call.operation_id === operation_id));
        f.remote({ unproven: false });
        const done = await f.deliver(renewed);
        assert.deepEqual([done.status, f.remote().writes, f.remote().target.body], ['archived', 2, fs.readFileSync(path.join(f.root, f.document), 'utf8')], how + JSON.stringify(done));
        const [recovered, call] = f.remote().calls.slice(-2);
        assert.deepEqual([recovered.recover_only, recovered.operation_id, call.recover_only, call.baseline, call.confirmation], [true, operation_id, false, version, exact ? { ...version, user_ref: 'user_message:user-2' } : null], how);
        assert.notEqual(call.operation_id, operation_id);
        assert.deepEqual([(await f.deliver(never)).status, (await retitle(f, 'user-3', 'v3')).status, f.remote().writes], ['archived', 'waiting', 2], how);
      }, given('a.txt').intent, { target: null });
    } },
    { name: '远端真被别人改过，或获准的是内容相同的另一个版本时，按确认的准确版本另写；写前又变则冲突且不算完成', run: async () => {
      for (const changed of ['remote', 'revision', 'revision then body', 'revision then no proof'] as const) await withProvider(referring, given('a.txt').text, async f => {
        const bumped = changed.startsWith('revision');
        f.remote({ unproven: !bumped });
        assert.equal((await f.deliver(quote(f))).status, bumped ? 'archived' : 'waiting');
        const { operation_id } = delivery(f).publication, { target } = f.remote();
        f.remote({ target: bumped ? { ...target, revision: 'r2' } : { revision: 'r9', body: '别人又改了', attachments: {} } });
        await f.deliver(never);
        const version = await confirm(f, 'user-2');
        const later = { revision: 'r3', body: '确认之后又改了', attachments: {} };
        if (changed === 'revision then body') f.remote({ contender: later });
        if (changed === 'revision then no proof') f.remote({ unproven: true });
        const next = await f.deliver(never);
        const call = f.remote().calls.at(-1);
        assert.deepEqual([call.recover_only, call.baseline, call.confirmation], [false, version, { ...version, user_ref: 'user_message:user-2' }], changed);
        assert.notEqual(call.operation_id, operation_id);
        if (changed === 'revision then body') {
          assert.deepEqual([next.status, next.reason, f.remote().writes, f.remote().target, delivery(f).publication.complete], ['waiting', 'version_conflict', 1, later, false], JSON.stringify(next));
          return;
        }
        if (changed === 'revision then no proof') {
          // 早先那次成功的回执只证明旧版本，不能替这次仍缺证明的写入签收。
          const { receipt } = f.state().pending;
          await confirm(f, 'user-3');
          const held = await f.deliver(never);
          assert.deepEqual([held.status, held.reason, f.state().pending?.receipt, delivery(f).publication.complete, f.remote().writes], ['waiting', 'write_state_unknown', receipt, false, 2], JSON.stringify(held));
        }
        f.remote({ unproven: false });
        assert.deepEqual([(await f.deliver(never)).status, f.remote().writes, f.remote().target.body], ['archived', 2, fs.readFileSync(path.join(f.root, f.document), 'utf8')], changed);
      }, given('a.txt').intent, { target: null });
    } },
    { name: '直办正式交付后手改现稿归新请求；没签收过、另有交代、返修、反馈或上传未了的仍归原请求', run: async () => {
      const owner = (f: Fixture) => { const { publication: p, request: r } = delivery(f); return [r.next_action, p.local_current, p.complete]; };
      const edit = (f: Fixture, words: string) => write(f.root, f.document, words);
      await withProvider({ bindings: { author, review } }, request + '交付后独立审读。', async f => {
        edit(f, 'title: 自己写的\n');
        assert.deepEqual(owner(f), ['resume_publication', false, false], '从未签收');
        const counterexample = { kind: 'counterexample', problem: '标题不符', evidence: [f.document], close_condition: '写对标题' };
        assert.equal((await f.deliver((_i, _g, call) => call === 1 ? compose(f)() : { status: 'needs_owner', findings: [counterexample] },
          () => ({ status: 'needs_owner', findings: [counterexample] }))).status, 'needs_owner');
        assert.deepEqual(owner(f)[0], 'resume_publication', '独审反馈未了');
      }, { review_required: true });
      await withProvider({ bindings: { author, review } }, request + '交付后独立审读。', async f => {
        await f.deliver(compose(f), () => accepted);
        assert.deepEqual(owner(f), [null, true, true]);
        edit(f, 'title: new，用户补了一句\n');
        const { publication, request: open } = delivery(f);
        assert.deepEqual(owner(f), ['new_request', false, false]);
        assert.deepEqual([open.complete, publication.review.verdict, publication.review.current, publication.document.sha256], [false, 'ready', false, sha('title: new\n')],
          '历史签收和独审照旧可见，当前稿不沿用');
        await f.supplement('user-2', '标题改成 v2 后重新交稿。', { publication: 'local' });
        assert.deepEqual(owner(f)[0], 'resume_publication', '沿原请求另有交代就是重新办理');
        assert.equal((await f.deliver(() => { edit(f, 'title: v2\n'); return { status: 'ready' }; }, () => accepted)).status, 'local');
        edit(f, 'title: v2，又手改\n');
        assert.deepEqual(owner(f)[0], 'new_request');
        // 续办命令把手改后的稿重新交给作者，返修一开始就不再是了结的那次。
        await f.deliver(() => { assert.equal(f.state().delivered, undefined); return { status: 'needs_owner', findings: [{ kind: 'missing_evidence', problem: '缺依据', evidence: [f.document], close_condition: '补依据' }] }; });
        assert.deepEqual(owner(f)[0], 'resume_publication');
      }, { review_required: true });
      await withProvider({ bindings: { author } }, request + '先交正式稿，施工等我批准。', async f => {
        await f.deliver(compose(f), undefined, 'construction');
        assert.deepEqual(owner(f)[0], 'await_construction_approval');
        edit(f, 'title: 手改\n');
        assert.deepEqual(owner(f)[0], 'resume_publication', '施工仍待批');
      }, { publication_before_construction: true, construction_waits_for_approval: true });
      await withProvider({ bindings: archiving }, archiveRequest, async f => {
        await f.deliver(compose(f));
        edit(f, 'title: 手改\n');
        assert.deepEqual(owner(f)[0], 'new_request');
        await f.supplement('user-2', '请问 REQ-5 已经归档了吗？', {});
        assert.deepEqual(owner(f)[0], 'new_request', '只问结果不重新开办');
        await f.supplement('user-3', '归档 REQ-5 的更新稿。', archiveIntent);
        f.remote({ unknown: [f.document] });
        assert.equal((await f.deliver(() => { edit(f, 'title: v3\n'); return { status: 'ready' }; })).status, 'waiting');
        assert.deepEqual([owner(f)[0], delivery(f).publication.archive_pending], ['resume_publication', true], '上传后果未核清');
      }, archiveIntent, { target: null });
    } },
    { name: '点名件有多份同字节副本时退回作者说明是哪一件，同名且唯一的才采用', run: () => {
      const { text, intent } = given('a.txt', 'b.txt');
      return withProvider({ bindings: archiving }, text, async f => {
        const result = await f.deliver((instruction, _guard, call) => {
          assert(call <= 2);
          if (call === 1) return compose(f, { 'x/a.txt': 'a.txt', 'y/a.txt': 'a.txt', 'b.txt': 'b.txt', 'spare.txt': 'b.txt' })();
          assert(instruction.includes(`doc/given/a.txt（参考件，已有多份同字节副本，不能确定用哪一份：${attachedPath(f, 'x/a.txt')}、${attachedPath(f, 'y/a.txt')}`), instruction);
          assert(!instruction.includes('doc/given/b.txt（参考件，'), instruction);
          fs.rmSync(path.join(f.root, attachedPath(f, 'x/a.txt')));
          return { status: 'ready' };
        });
        assert.equal(result.status, 'archived', JSON.stringify(result));
        const { publication } = delivery(f);
        assert.deepEqual(publication.attachments.map((item: { remote_name: string }) => item.remote_name), ['b.txt', 'y/a.txt']);
        assert.deepEqual([publication.resources, publication.expected_references, publication.requires_reference_evidence], [[], null, true]);
      }, intent, { target: null });
    } },
    { name: '没有正式收件的现稿只读可见但不能归档；接纳后同版核收并独审，字节不变', run: () => withProvider({ bindings: archiving }, archiveRequest + '交付后独立审读。', async f => {
      write(f.root, f.document, 'title: new # 人写的现稿\n');
      const bytes = fs.readFileSync(path.join(f.root, f.document));
      const before = delivery(f).publication;
      assert.deepEqual([before.local_current, before.complete, before.preview_only, before.document.path], [false, false, true, f.document]);
      assert.deepEqual([f.calls, f.remote().calls], [{ author: 0, reader: 0 }, []], '查询不补审、不派作者、不外写');
      const result = await f.deliver(instruction => { assert.match(instruction, /正确的原样保留并交回/); return { status: 'ready' }; }, () => accepted);
      assert.equal(result.status, 'archived', JSON.stringify(result));
      assert.deepEqual([f.calls, f.remote().writes], [{ author: 1, reader: 1 }, 1]);
      assert.deepEqual(fs.readFileSync(path.join(f.root, f.document)), bytes);
      assert.deepEqual([delivery(f).publication.local_current, delivery(f).publication.document.sha256], [true, before.document.sha256]);
    }, { ...archiveIntent, review_required: true }, { target: null }) },
    { name: '渠道没有可靠条件写时零写入，本地成果与归档义务保留，渠道恢复后续办', run: () => withProvider({ bindings: archiving }, archiveRequest, async f => {
      for (const act of [compose(f), never]) {
        const held = await f.deliver(act);
        assert.deepEqual([held.status, held.reason, held.document, f.remote().writes], ['waiting', 'conditional_write_unavailable', f.document, 0]);
        assert.deepEqual([delivery(f).publication.local_current, delivery(f).publication.archive_pending], [true, true]);
      }
      f.remote({ unconditional: false });
      assert.equal((await f.deliver(never)).status, 'archived');
      assert.equal(f.remote().writes, 1);
    }, archiveIntent, { target: null, unconditional: true }) },
    { name: '只声明一个 YAML 主文件的提供方无需解析、检查或工具即可本地签收', run: () => withProvider({ bindings: { author } }, request, async f => {
      assert(f.document.endsWith('/record/main.yaml'));
      const result = await f.deliver((instruction, guard) => {
        assert(instruction.includes(request) && instruction.includes(`${plugin}/writing.md`));
        assert.deepEqual(guard.resolution.domains.map(domain => domain.path), [f.document]);
        write(f.root, f.document, 'title: new\n');
        return { status: 'ready' };
      });
      assert.equal(result.status, 'local', JSON.stringify(result));
      assert(!('description' in f.state()) && !('validation' in f.state()), '没有声明的步骤不留空记录');
      assert(readPublicationCompletion(f.request).complete);
      assert.equal((await f.deliver(never)).status, 'local');
      assert.equal(f.calls.author, 1);
      assert.deepEqual(produced(f), ['main.yaml']);
    }) },
    { name: '关联资源与检查：错版由检查退回，独核反例由原作者续办，目录旧件与漏报新件分开处置', run: () => withProvider({
      bindings: { author: { ...author, write_paths: parts }, review, check: { at: 'request.delivery@1', purpose: 'check', kind: 'action', ref: 'check.mjs', enabled_by_default: false } },
      files: { 'check.mjs': checkScript },
    }, request + '交付后独立审读。', async f => {
      const older = f.part('older.json');
      write(f.root, older, '{"version":"v0"}');
      const part = (version: string, limit = 5) => write(f.root, f.part('limits.json'), JSON.stringify({ version, limit }));
      const result = await f.deliver((instruction, guard, call) => {
        assert.equal(guard.resumeInvocationId, call === 1 ? undefined : `${DESIGN_PUBLICATION_AUTHOR}-${call - 1}`);
        if (call === 1) {
          write(f.root, f.document, 'title: new\npart: limits.json\nversion: v2\n');
          part('v1');
          return { status: 'ready' };
        }
        if (call === 2) assert(instruction.includes('未列入正式资源') && instruction.includes(f.part('limits.json')) && !instruction.includes('older.json'), instruction);
        if (call === 3) { assert.match(instruction, /关联资源版本为 v1，主文件要求 v2/); part('v2'); }
        if (call === 4) { assert.match(instruction, /上限应为 3/); part('v2', 3); }
        assert(call <= 4);
        return { status: 'ready', resources: [f.part('limits.json')] };
      }, (instruction, guard, call) => {
        assert(instruction.includes(request));
        assert(guard.resolution.immutableInputPaths?.includes(f.part('limits.json')));
        const { limit } = JSON.parse(fs.readFileSync(path.join(f.root, f.part('limits.json')), 'utf8'));
        assert.equal(limit, call === 1 ? 5 : 3);
        return limit === 3 ? accepted : { status: 'needs_owner', findings: [{ kind: 'counterexample', problem: '上限应为 3', evidence: [f.part('limits.json')], close_condition: '关联资源的上限为 3' }] };
      });
      assert.equal(result.status, 'local', JSON.stringify(result));
      assert.deepEqual(f.calls, { author: 4, reader: 2 });
      assert.deepEqual(f.state().draft.resources.map((file: { path: string }) => file.path), [f.part('limits.json')]);
      assert.equal(fs.readFileSync(path.join(f.root, older), 'utf8'), '{"version":"v0"}');
      assert(readPublicationCompletion(f.request).complete);
      assert(produced(f).every(file => !file.endsWith('.md')));
      assert(!f.state().pending && !f.state().success);
    }, { review_required: true }) },
    { name: '解析结果只存一份且查询不重跑；解析不可用时保留原稿，修好后无需重派作者', run: () => withProvider({
      bindings: { author: { ...author, describe: 'describe.mjs' }, review },
      files: { 'describe.mjs': describeScript('', '') },
    }, request + '交付后独立审读。', async f => {
      const provider = (body: string) => ({ bindings: { author: { ...author, describe: 'describe.mjs' }, review }, files: { 'describe.mjs': describeScript(f.counter, body) } });
      const invalid = ["result.scope_sha256 = 'ab'.repeat(32);", "result.subjects = [row('title', { source_refs: ['src/title.ts'] })];",
        "result.subjects = [row('title', { views: [{ path: 'src/title.ts', association: 'reported', native_only: false }] })];",
        "result.references = [{ from: 'src/title.ts', to: input.document.path }];", "result.findings = [{ kind: 'counterexample', problem: '缺', evidence: ['src/none.ts'], close_condition: '补' }];"];
      for (const [index, body] of invalid.entries()) {
        f.install(provider(body), `1.0.${index + 1}`);
        const waiting = await f.deliver((_instruction, _guard, call) => {
          assert.equal(call, 1);
          write(f.root, f.document, 'title: new\nlimit: 3\n');
          return { status: 'ready' };
        }, never);
        assert.equal(waiting.status, 'waiting', body);
        assert.match(waiting.reason ?? '', /专业解析/, body);
        assert(f.state().draft && !f.state().description, body);
        assert(!readPublicationCompletion(f.request).complete);
      }
      f.install(provider("result.subjects = [row('title'), row('limit')];"), '1.1.0');
      const before = runs(f);
      const observations = ['title', 'limit'].map(key => ({ subject: `${f.document}#/${key}`, basis: 'source', evidence: [`${f.document}#/${key}`], finding: `${key} 的当前取值与 src/title.ts 的实际改动相符。` }));
      const result = await f.deliver(never, (instruction, _guard, call) => {
        assert(instruction.includes(`${f.document}#/limit`));
        // The first handback cites the neighbouring object in the same file, which cannot stand for this one.
        return { ...accepted, observations: call === 1 ? [observations[0], { ...observations[1], evidence: observations[0].evidence }] : observations };
      });
      assert.equal(result.status, 'local', JSON.stringify(result));
      assert.deepEqual(f.calls, { author: 1, reader: 2 });
      assert.deepEqual(f.state().description.subjects.map((item: { subject: string }) => item.subject), observations.map(item => item.subject));
      assert(readPublicationCompletion(f.request).complete);
      assert.equal((await f.deliver(never, never)).status, 'local');
      assert.equal(runs(f), before + 1);
      f.install(provider("result.subjects = [row('title'), row('limit', { display_required: true })];"), '1.2.0');
      assert(!readPublicationCompletion(f.request).complete, '解析实现变化后旧结果不再适用');
      assert.equal(runs(f), before + 1, '只读查询不重跑解析');
    }, { review_required: true }) },
    { name: '解析依赖按声明覆盖，经另一依赖间接引入的文件变化也使结果失效；未声明的由安装内容核对指出', run: () => withProvider({
      bindings: { author: { ...author, describe: 'describe.mjs', description_inputs: ['lib/entry.mjs', 'lib/nested.mjs'] } },
      files: { 'lib/entry.mjs': "export { rows } from './nested.mjs';\nimport './undeclared.mjs';\n", 'lib/nested.mjs': 'export const rows = 1;\n', 'lib/undeclared.mjs': '\n', 'describe.mjs': '' },
    }, request, async f => {
      const describe = "import './lib/entry.mjs';\n" + describeScript(f.counter, '');
      f.install({ bindings: { author: { ...author, describe: 'describe.mjs', description_inputs: ['lib/entry.mjs', 'lib/nested.mjs'] } }, files: { 'describe.mjs': describe,
        'lib/entry.mjs': "export { rows } from './nested.mjs';\nimport './undeclared.mjs';\n", 'lib/nested.mjs': 'export const rows = 1;\n', 'lib/undeclared.mjs': '\n' } }, '1.1.0');
      const write_ = () => { write(f.root, f.document, 'title: new\n'); return { status: 'ready' }; };
      assert.equal((await f.deliver(write_)).status, 'local');
      assert.equal(runs(f), 1);
      const installed = `doc/extensions/${plugin}/lib/`;
      write(f.root, installed + 'nested.mjs', 'export const rows = 2;\n');
      assert(!readPublicationCompletion(f.request).complete);
      assert.equal((await f.deliver(never)).status, 'local', '只重跑解析，不重派作者');
      assert.equal(runs(f), 2);
      write(f.root, installed + 'undeclared.mjs', '// changed\n');
      assert(readPublicationCompletion(f.request).complete, '未声明的依赖不参与解析结果的适用判断');
      assert.deepEqual(inspectInstanceExtensions(f.root, frameworkRoot).findings.filter(item => item.code === 'extension_file_modified')
        .map(item => [item.path, item.bindings!.map(row => [row.id, row.purpose, row.fields])]),
      [[installed + 'nested.mjs', [['author', 'author', ['description_inputs']]]], [installed + 'undeclared.mjs', []]]);
    }) },
    { name: '两处工程知识不经 rule_refs 也可被作者、工具与独立读者取用；集合变化只由同一读者重判，稿件不重写', run: () => withProvider({
      bindings: { author, review, render: { at: 'request.delivery@1', purpose: 'tool', kind: 'action', ref: 'render.mjs', enabled_by_default: true },
        guide: { at: 'project.entry@1', kind: 'knowledge', ref: 'guide.md', enabled_by_default: true, indexes: [{ path: 'company/manifest.yaml' }, { path: 'project/manifest.yaml', optional: true }] } },
      files: { 'render.mjs': 'export default () => ({ status: "success", outputs: [] });\n', 'guide.md': '按清单查原件。\n',
        'company/manifest.yaml': 'entries: [{path: limit.md, enabled: true}]\n', 'company/limit.md': '标题不超过 20 字。\n' },
    }, request + '交付后独立审读。', async f => {
      const base = `doc/extensions/${plugin}/`;
      const [company, project, index] = ['company/limit.md', 'project/limit.md', 'project/manifest.yaml'].map(file => base + file);
      const cites = (file: string) => ({ ...accepted, observations: [{ subject: file, basis: 'source', evidence: [file, f.document], finding: '标题 new 在该条限制之内。' }] });
      const signed = await f.deliver((instruction, guard) => {
        assert(instruction.includes(company) && !instruction.includes(project));
        const granted = guard.extensionTools!.read_paths;
        assert([company, base + 'company/manifest.yaml', base + 'writing.md', f.request.requestFile].every(file => granted.includes(file)), granted.join());
        assert(!granted.includes(guard.extensionTools!.document) && guard.extensionTools!.document === f.document, '首写前正文只给位置，不当输入');
        write(f.root, f.document, 'title: new\n');
        return { status: 'ready' };
      }, (instruction, guard) => {
        assert(instruction.includes(company) && guard.resolution.immutableInputPaths!.includes(company));
        return cites(company);
      });
      assert.equal(signed.status, 'local', JSON.stringify(signed));
      assert(readPublicationCompletion(f.request).complete);

      write(f.root, index, 'entries: [{path: limit.md, enabled: true}]\n');
      write(f.root, project, '标题须为英文。\n');
      assert(!readPublicationCompletion(f.request).complete, '新增条目先待重判');
      const kept = await f.deliver(never, (instruction, guard, call) => {
        assert.equal(guard.resumeInvocationId, `${DESIGN_PUBLICATION_VERIFIER}-${call - 1}`);
        assert(instruction.includes(project) && instruction.includes(company));
        // 清单只供查找，拿它当依据要重新指到原件。
        return cites(call === 2 ? index : project);
      });
      assert.equal(kept.status, 'local', JSON.stringify(kept));
      assert.deepEqual(f.calls, { author: 1, reader: 3 });

      write(f.root, project, '标题须带版本号。\n');
      const revised = await f.deliver((instruction, _guard, call) => {
        assert.equal(call, 2);
        assert(instruction.includes('标题缺版本号') && instruction.includes(project));
        write(f.root, f.document, 'title: new v2\n');
        return { status: 'ready' };
      }, () => fs.readFileSync(path.join(f.root, f.document), 'utf8').includes('v2') ? cites(project)
        : { status: 'needs_owner', findings: [{ kind: 'counterexample', problem: '标题缺版本号', evidence: [project, f.document], close_condition: '标题带版本号' }] });
      assert.equal(revised.status, 'local', JSON.stringify(revised));
      assert.deepEqual(f.calls, { author: 2, reader: 5 });
      assert(readPublicationCompletion(f.request).complete);
    }, { review_required: true }) },
    { name: '空解析结果不抹去用户原话的目检要求；引用未列出的文件作为差距退回', run: () => withProvider({
      bindings: { author: { ...author, write_paths: parts, describe: 'describe.mjs' }, review },
      files: { 'describe.mjs': describeScript('', '').replace("fs.appendFileSync(\"\", 'run\\n');", '') .replace('return result;',
        "const named = /part: (\\S+)/.exec(fs.readFileSync(input.project_root + '/' + input.document.path, 'utf8'))?.[1];\n  if (named) result.references.push({ from: input.document.path, to: input.document.path.replace('main.yaml', 'parts/' + named) });\n  return result;") },
    }, request + '交付后独立审读，记录中的示意图必须目视检查。', async f => {
      write(f.root, f.part('older.json'), '{}');
      const missing = { kind: 'missing_evidence', problem: '示意图没有可看的实际画面', evidence: [f.document], close_condition: '交回同版实际画面' };
      const result = await f.deliver((instruction, _guard, call) => {
        if (call === 1) write(f.root, f.document, 'title: new\npart: older.json\n');
        else assert(instruction.includes('未列入本次正式资源') && instruction.includes(f.part('older.json')), instruction);
        assert(call <= 2);
        return { status: 'ready', resources: call === 1 ? [] : [f.part('older.json')] };
      }, instruction => {
        assert(instruction.includes('记录中的示意图必须目视检查') && instruction.includes('"subjects":[]'));
        assert.match(instruction, /即使不在其中，也须据原话核实/);
        return { status: 'waiting', findings: [missing] };
      });
      assert.equal(result.status, 'waiting', JSON.stringify(result));
      assert.deepEqual(result.findings, [missing]);
      assert.deepEqual(f.calls, { author: 2, reader: 1 });
      assert(!readPublicationCompletion(f.request).complete);
    }, { review_required: true }) },
    { name: '只改施工许可不重写、不重检、不重审；同条消息改业务条件则重核', run: () => withProvider({
      bindings: { author: { ...author, describe: 'describe.mjs', write_paths: parts }, review, check: { at: 'request.delivery@1', purpose: 'check', kind: 'action', ref: 'check.mjs', enabled_by_default: false } },
      files: { 'check.mjs': checkScript, 'describe.mjs': describeScript('', '') },
    }, request + '交付后独立审读，待批准后施工。', async f => {
      f.install({ bindings: { author: { ...author, describe: 'describe.mjs', write_paths: parts }, review, check: { at: 'request.delivery@1', purpose: 'check', kind: 'action', ref: 'check.mjs', enabled_by_default: false } },
        files: { 'check.mjs': checkScript, 'describe.mjs': describeScript(f.counter, '') } }, '1.1.0');
      const compose = (version: string) => {
        write(f.root, f.document, `title: new\npart: limits.json\nversion: ${version}\n`);
        write(f.root, f.part('limits.json'), JSON.stringify({ version }));
        return { status: 'ready', resources: [f.part('limits.json')] };
      };
      const first = await f.deliver(() => compose('v1'), () => accepted);
      assert.equal(first.status, 'local', JSON.stringify(first));
      const settled = f.state();
      await f.supplement('user-2', `继续 ${feature} 的原请求，批准施工。`, { construction_waits_for_approval: false });
      assert(readPublicationCompletion(f.request).complete, JSON.stringify(readPublicationCompletion(f.request)));
      assert.equal((await f.deliver(never, never)).status, 'local');
      const approved = f.state();
      for (const key of ['draft', 'description', 'validation', 'review']) assert.deepEqual(approved[key], settled[key], key);
      assert.equal(runs(f), 1);
      await f.supplement('user-3', `继续 ${feature} 的原请求，批准施工，并把记录的版本改为 v2。`, {});
      assert(!readPublicationCompletion(f.request).complete);
      const changed = await f.deliver(instruction => {
        assert(instruction.includes('把记录的版本改为 v2') && !instruction.includes('批准施工。'));
        return compose('v2');
      }, instruction => { assert(instruction.includes('把记录的版本改为 v2')); return accepted; });
      assert.equal(changed.status, 'local', JSON.stringify(changed));
      assert.deepEqual(f.calls, { author: 2, reader: 2 });
      assert.equal(runs(f), 2);
      assert.notEqual(f.state().validation.result.scope_sha256, settled.validation.result.scope_sha256);
    }, { review_required: true, construction_waits_for_approval: true }) },
    { name: '只看初稿停在可读初稿：不检查、不独审、不施工，转为正式稿时沿用原稿补齐', run: () => withProvider({
      bindings: { author: { ...author, write_paths: parts }, review, check: { at: 'request.delivery@1', purpose: 'check', kind: 'action', ref: 'check.mjs', enabled_by_default: false } },
      files: { 'check.mjs': checkScript },
    }, '修改 src/title.ts 提示文案，按特别简单处理。先给我看交付记录初稿。', async f => {
      const next = designDeliveryNextStep({ projectRoot: f.root, frameworkRoot, feature, externalRequest: f.prepared });
      assert.deepEqual([next?.type, next?.steps.length], ['direct_change', 1]);
      assert(!JSON.stringify(next?.steps).includes('compile'), '只看初稿不给施工步骤');
      const compose = (instruction: string) => {
        assert.match(instruction, /本次只交可读初稿/);
        write(f.root, f.document, 'title: new\npart: limits.json\nversion: v1\n');
        write(f.root, f.part('limits.json'), JSON.stringify({ version: 'v1' }));
        return { status: 'ready', resources: [f.part('limits.json')] };
      };
      for (const act of [compose, never]) {
        const preview = await f.deliver(act, never);
        assert.deepEqual([preview.status, preview.wait_kind, preview.document], ['waiting', 'human', f.document]);
        assert.match(preview.reason!, /可读初稿已交出.*sha256:[0-9a-f]{64}.*不算正式稿/);
      }
      const status = readPublicationStatus(f.request);
      assert.deepEqual([status.required, status.complete, status.local_current], [false, false, false]);
      assert.equal(f.state().validation?.result, undefined);
      await f.supplement('user-2', `继续 ${feature} 的原请求，出正式的交付记录并独立审读。`, { review_required: true });
      const formal = await f.deliver(() => ({ status: 'ready', resources: [f.part('limits.json')] }), () => accepted);
      assert.equal(formal.status, 'local', JSON.stringify(formal));
      assert.equal(f.calls.reader, 1);
      assert.equal(f.state().validation.result.validation.status, 'pass');
    }, { publication: 'unspecified', preview_only: true, publication_quote: '先给我看交付记录初稿' }) },
    { name: '没有原请求的手写稿经用户委托后按原字节核收：只读、零平台访问、如实记依据和活动；只说归档不核收', run: async () => {
      const hand = 'title: new # 手写\n';
      const own = 'doc/features/title-notice/record/main.yaml';
      const provider = { bindings: archiving, given: { [own]: hand, 'doc/given/need.md': '标题提示文案改为 new。\n' } };
      const words = `${own} 是我手写的，请核收为正式交付记录，按特别简单处理。需求见 doc/given/need.md。`;
      await withProvider(provider, words, async f => {
        assert.equal(f.document, own, '沿实际位置核收，不搬到请求目录');
        const next = designDeliveryNextStep({ projectRoot: f.root, frameworkRoot, feature, externalRequest: f.prepared });
        assert.deepEqual([next?.type, next?.steps.length], ['direct_change', 1]);
        const before = delivery(f);
        assert.deepEqual([before.request.target, before.request.complete, before.request.next_action, before.publication.document.sha256], ['publication', false, 'resume_publication', sha(hand)]);
        // 作者写了稿：交回不采信，正式收件不成立。
        const wrote = await f.deliver(() => { write(f.root, own, 'title: 改过\n'); return { status: 'ready' }; });
        assert.deepEqual([wrote.status, f.state().draft], ['waiting', undefined], JSON.stringify(wrote));
        assert.match(wrote.reason!, /只获准核收.*record\/main\.yaml/);
        write(f.root, own, hand);
        const done = await f.deliver((instruction, guard) => {
          assert.match(instruction, /只有只读权限/);
          assert(!/写作范围|可写|不为重新登记而改写/.test(instruction), instruction);
          assert.deepEqual([guard.resolution.domains, guard.options?.strictRead, guard.extensionTools], [[], true, undefined]);
          assert(guard.resolution.immutableInputPaths!.includes(own));
          return { status: 'ready' };
        });
        assert.equal(done.status, 'local', JSON.stringify(done));
        assert.equal(fs.readFileSync(path.join(f.root, own), 'utf8'), hand);
        const reply = delivery(f), { request: open, publication: p, basis } = reply;
        assert.deepEqual([open.target, open.complete, open.next_action, p.plugin_id, p.document.sha256], ['publication', true, null, plugin, sha(hand)]);
        assert.deepEqual([Object.keys(basis).sort(), basis.kind], [['kind', 'sha256'], 'sources']);
        assert.deepEqual(['locator', 'external_source'].map(key => [key in reply, key in p, reply[key]]), [[true, false, null], [true, false, null]]);
        assert.deepEqual(f.remote().calls, []);
        const { activities } = (readExtensionQuery(f.root, frameworkRoot, { kind: 'activities', request_file: f.request.requestFile }) as { data: any }).data; // eslint-disable-line @typescript-eslint/no-explicit-any
        const roles = activities.map((item: { role: string }) => item.role);
        assert(roles.includes('publication_receipt') && !roles.includes('publication_author'), JSON.stringify(activities));
        assert.equal((await f.deliver(never)).status, 'local', '同版不重复核收');
        // 依据换版后旧收件不再适用。
        write(f.root, 'doc/given/need.md', '标题提示文案改为 newer。\n');
        assert.equal(delivery(f).publication.local_current, false);
        write(f.root, 'doc/given/need.md', provider.given['doc/given/need.md']);
        write(f.root, own, hand + '# 又补一句\n');
        assert.deepEqual([delivery(f).request.next_action, delivery(f).publication.local_current], ['new_request', false]);
      }, { receive_only: true }, { target: null });
      for (const spoken of [`把 ${own} 归档到 REQ-5，按特别简单处理。`, '请把 REQ-5 现有的验收报告归档。按特别简单处理。']) {
        await assert.rejects(withProvider(provider, spoken + '需求见 doc/given/need.md。', never, { ...archiveIntent, receive_only: true }, { target: null }), /只说归档不补办核收/, spoken);
      }
      await withProvider(provider, words + '核收后归档到 REQ-5。', async f => {
        assert.equal((await f.deliver(() => ({ status: 'ready' }))).status, 'archived');
        assert.deepEqual([f.calls.author, f.remote().writes, f.remote().target.body], [1, 1, hand]);
        for (const [index, spoken] of ['把已经核收过的稿归档到 REQ-5。', '现有交付记录可以核收吗？', '如果没问题就核收现稿。',
          '等我批准后再核收现有交付记录。', '如果同意，就核收现有交付记录。', '等我批准后，再核收现有交付记录。', '核收现有交付记录，但要等我同意。', '请归档 REQ-5 的验收截图。'].entries()) {
          await assert.rejects(f.open('spoken-' + index, feature + '：' + spoken, { receive_only: true }), /明确要求核收现稿的原话/, spoken);
        }
      }, { ...archiveIntent, receive_only: true }, { target: null });
    } },
    { name: '核收发现差距只报告不改稿，也不反复派作者；用户同意修改后才开放写入，自行改好则重新核收', run: async () => {
      const own = 'doc/features/title-notice/record/main.yaml';
      const provider = { bindings: { author: { ...author, write_paths: parts }, check: { at: 'request.delivery@1', purpose: 'check', kind: 'action', ref: 'check.mjs', enabled_by_default: false } },
        files: { 'check.mjs': checkScript },
        given: { [own]: 'title: new\npart: limits.json\nversion: v2\n', 'doc/features/title-notice/record/parts/limits.json': '{"version":"v1"}', 'doc/given/need.md': '提示文案和限额版本保持一致。\n' } };
      const words = `${own} 是现有的交付记录，请核收，按特别简单处理。需求见 doc/given/need.md。`;
      const collected = (f: Fixture) => () => ({ status: 'ready', resources: [f.part('limits.json')] });
      await withProvider(provider, words, async f => {
        for (const act of [collected(f), never]) {
          const gap = await f.deliver(act);
          assert.deepEqual([gap.status, gap.wait_kind, gap.document, gap.findings?.length], ['waiting', 'human', own, 1], JSON.stringify(gap));
          assert.match(gap.reason!, /只获准核收，没有改动它：关联资源版本为 v1/);
        }
        for (const [index, spoken] of ['这个差距我知道了', '不同意修改', '我已经自己改好了', '请告诉我怎么修改', '我来修改', '我再补一张图', '等我批准后再修改', '允许我自己修改', '请核对修改意见'].entries()) {
          await assert.rejects(f.supplement('user-2-' + index, `${feature} 的交付记录，${spoken}。`, { receive_only: false, publication_quote: spoken }), /用户同意由办理方修改的原话/, spoken);
        }
        assert.equal((await f.deliver(never)).status, 'waiting');
        assert.deepEqual([delivery(f).design_intent.receive_only, f.calls.author], [true, 1]);
        await f.supplement('user-3', `${feature} 的交付记录同意按差距修改。`, { receive_only: false, publication_quote: '同意按差距修改' });
        const fixed = await f.deliver((instruction, guard) => {
          assert.match(instruction, /关联资源版本为 v1/);
          assert(guard.resolution.domains!.length > 0);
          write(f.root, f.part('limits.json'), '{"version":"v2"}');
          return collected(f)();
        });
        assert.equal(fixed.status, 'local', JSON.stringify(fixed));
        assert.deepEqual([f.calls.author, f.state().author.received, delivery(f).basis.kind, f.state().validation.result.validation.scope_reason], [2, undefined, 'sources', 'from_sources sources']);
      }, { receive_only: true });
      await withProvider(provider, words, async f => {
        await f.deliver(collected(f));
        write(f.root, f.part('limits.json'), '{"version":"v2"}');
        assert.equal((await f.deliver(collected(f))).status, 'local');
        assert.deepEqual([f.calls.author, f.state().author.received], [2, true]);
      }, { receive_only: true });
      // 核收者自己看出的差距同样只报一次；现稿改好或用户同意修改后都能沿原命令继续，不必另交答复。
      const lacking = { status: 'needs_owner', findings: [{ kind: 'counterexample', problem: '缺编辑源', evidence: [own], close_condition: '补齐编辑源' }] };
      for (const agreed of [false, true]) await withProvider({ ...provider, bindings: { author: provider.bindings.author } }, words, async f => {
        for (const act of [() => lacking, never]) {
          const gap = await f.deliver(act);
          assert.deepEqual([gap.status, gap.wait_kind, gap.findings], ['waiting', 'human', lacking.findings]);
          assert(gap.feedback_invoke_id);
        }
        if (agreed) await f.supplement('user-2', feature + ' 的差距我已经看过了，请修改稿件。', { receive_only: false, publication_quote: '请修改稿件' });
        else write(f.root, own, 'title: new\npart: limits.json\nversion: v1\n');
        const done = await f.deliver((instruction, guard) => {
          assert.match(instruction, /缺编辑源/);
          assert.equal(guard.resolution.domains!.length > 0, agreed);
          return collected(f)();
        });
        assert.deepEqual([done.status, f.calls.author, f.state().feedback.closed], ['local', 2, true], JSON.stringify(done));
      }, { receive_only: true });
    } },
    { name: '用户直接吩咐改稿时开放写入，说自己改、问怎么改、点名修改稿或不同意时仍只读', run: () => withProvider({ bindings: { author },
      given: { 'doc/features/title-notice/record/main.yaml': 'title: new\n', 'doc/given/need.md': '标题改为 new。\n' } }, '请核收现有交付记录，按特别简单处理。需求见 doc/given/need.md。', async f => {
      const say = (id: string, spoken: string, receive_only: boolean) => f.supplement(id, `${feature} 的交付记录，${spoken}。`, { receive_only, ...(receive_only ? {} : { publication_quote: spoken }) });
      for (const [index, spoken] of ['我按刚才的建议修改', '稿子我刚改了', '请告诉我怎么改稿', '请核收刚才修改的稿', '请按修改稿', '不同意按上面的意见改稿'].entries()) {
        await assert.rejects(say('user-no-' + index, spoken, false), /用户同意由办理方修改的原话/, spoken);
        assert.equal(delivery(f).design_intent.receive_only, true, spoken);
      }
      for (const [index, spoken] of ['请改稿', '请修改稿件', '按刚才的建议修改', '按上面的意见改稿'].entries()) {
        await say('user-yes-' + index, spoken, false);
        assert.notEqual(delivery(f).design_intent.receive_only, true, spoken);
        await say('user-back-' + index, '请核收现稿', true);
        assert.equal(delivery(f).design_intent.receive_only, true);
      }
      await say('user-last', '请改稿', false);
      const done = await f.deliver((_instruction, guard) => { assert(guard.resolution.domains!.length > 0); write(f.root, f.document, 'title: new # 按吩咐改过\n'); return { status: 'ready' }; });
      assert.deepEqual([done.status, f.calls.author], ['local', 1], JSON.stringify(done));
    }, { receive_only: true }) },
    { name: '核收缺现稿、业务原件、规模判断或应有的正式设计时如实报缺，不派作者也不造依据', run: async () => {
      const own = 'doc/features/title-notice/record/main.yaml';
      const given = { [own]: 'title: new\n', 'doc/given/need.md': '标题改为 new。\n' };
      const need = '需求见 doc/given/need.md。';
      for (const [files, words, reason] of [
        [given, `请核收 ${own}，按特别简单处理。`, /没有可以用来核对现有成果的业务原件/],
        [given, `请核收 ${own}。${need}`, /是否需要正式设计尚未核定/],
        [given, `请核收 ${own}，按中型处理。${need}`, /本应有正式设计/],
        [given, `请核收 ${own}，按中型处理。标题必须是“new”。`, /本应有正式设计/],
        [given, `请核收 ${own}，按特别简单处理。必须今天归档到 REQ-5，不能再等。`, /没有可以用来核对现有成果的业务原件/],
        [{ 'doc/given/need.md': given['doc/given/need.md'] }, `请核收现有交付记录，按特别简单处理。${need}`, /没有可核收的现稿/],
      ] as const) await withProvider({ bindings: { author }, given: files }, words, async f => {
        const held = await f.deliver(never);
        assert.equal(held.status, 'waiting');
        assert.match(held.reason!, reason);
        assert.deepEqual([delivery(f).request.complete, delivery(f).publication.local_current, f.calls.author], [false, false, 0]);
        if (reason.source.includes('业务原件')) {
          for (const [index, spoken] of ['请再核收一次。', '我已自行改好，请重新核收。', '业务原件已经放好了，请再处理一次。', '必须重新核收一次。', '交付记录就是 main.yaml，图片都放好了，请快点。'].entries()) {
            await f.supplement('user-1-' + index, feature + ' ' + spoken, { publication: 'unspecified' });
            const again = await f.deliver(never);
            assert.deepEqual([again.status, delivery(f).publication.local_current], ['waiting', false], spoken);
            assert.match(again.reason!, reason);
          }
          await f.supplement('user-2', `${feature} 的标题要写成 new。`, { publication: 'unspecified' });
          assert.equal((await f.deliver(() => ({ status: 'ready' }))).status, 'local', '用户补来业务内容后可核收');
        }
      }, { receive_only: true });
      // 同一句业务要求写在起始委托里，效力与后来补充相同，不必再说一遍。
      await withProvider({ bindings: { author }, given: { [own]: given[own] } }, '请核收现有交付记录，按特别简单处理。标题必须是“new”。', async f => {
        const done = await f.deliver(instruction => { assert.match(instruction, /标题必须是“new”/); return { status: 'ready' }; });
        assert.deepEqual([done.status, delivery(f).basis.kind, f.calls.author], ['local', 'sources', 1], JSON.stringify(done));
      }, { receive_only: true });
    } },
    { name: '现有成果有原请求时沿原请求认领：在办不另立，已完成的沿原位置和原依据核收，多份须指明', run: () => withProvider({ bindings: { author } }, request, async f => {
      const words = `${feature} 的交付记录我手工改过，请核收现稿。`;
      await assert.rejects(f.open('user-2', words, { receive_only: true }), /仍由原请求 .*request\.json 办理/);
      // 在办的沿原请求核收，本单原来的依据不变。
      write(f.root, f.document, 'title: new # 先写好的\n');
      await f.supplement('user-2b', feature + ' 的交付记录现稿请核收。', { receive_only: true });
      assert.equal((await f.deliver((_text, guard) => { assert.deepEqual(guard.resolution.domains, []); return { status: 'ready' }; })).status, 'local');
      assert.deepEqual([delivery(f).request.target, delivery(f).basis.kind, f.state().author.received], ['delivery', 'trivial', true]);
      write(f.root, f.document, 'title: new # 手工改过\n');
      const again = await f.open('user-3', words, { receive_only: true });
      assert.deepEqual([again.document, delivery(again).design_intent.original_request], [f.document, f.request.requestFile]);
      assert.equal((await again.deliver(() => ({ status: 'ready' }))).status, 'local');
      assert.deepEqual([delivery(again).basis.kind, delivery(again).publication.document.sha256], ['sources', sha('title: new # 手工改过\n')]);
      assert.equal(delivery(f).request.next_action, 'new_request', '原请求的旧签收不变');
      const second = await f.open('user-4', request, {});
      await second.deliver(compose(second));
      await assert.rejects(f.open('user-5', words, { receive_only: true }), /请用 original_request 指明/);
      await assert.rejects(f.open('user-6', words, { receive_only: true, original_request: 'doc/reports/none/request.json' }), /请用 original_request 指明/);
      const chosen = await f.open('user-7', words, { receive_only: true, original_request: second.request.requestFile });
      assert.equal(chosen.document, second.document);
    }) },
    { name: '用户拒审而规则必审时保留稿件交有权人裁定；随包必需规则被关闭时报缺口，不当作无需成果', run: () => {
      const rule = { at: 'request.delivery@1', purpose: 'rule', kind: 'action', ref: 'rule.mjs', required: true, enabled_by_default: true };
      return withProvider({ bindings: { author, review, rule }, files: { 'policy.md': '交付记录须独立审读。\n',
        'rule.mjs': 'export default () => ({ status: "success", required: true, review_required: true, reason: "交付记录须独立审读", rule_refs: ["policy.md"] });\n' },
      }, '修改 src/title.ts 提示文案，按特别简单处理。需要附带的交付记录，不用独审。', async f => {
        const held = await f.deliver(() => { write(f.root, f.document, 'title: new\n'); return { status: 'ready' }; }, never);
        assert.deepEqual([held.status, held.wait_kind, held.document], ['waiting', 'human', f.document]);
        assert.match(held.reason!, /不要独立审读.*交付记录须独立审读/);
        const status = readPublicationStatus(f.request);
        assert.deepEqual([status.complete, status.review.required, status.review.current], [false, true, false]);
        f.toggle('disable', 'rule');
        const gap = describeDesignPublication(f.request)!;
        assert.equal(readPublicationStatus(f.request).complete, false);
        assert.equal((await f.deliver(never, never)).status, 'waiting');
        assert.match([gap.reason, describeDesignPublication(f.request)!.reason].join(), /已采用|不能判断/);
        fs.rmSync(path.join(f.prepared.reportDir, 'publication.json'));
        const fresh = await f.deliver(never, never);
        assert.equal(fresh.status, 'waiting');
        assert.match(fresh.reason!, new RegExp(`插件 ${plugin} 当前不能判断本单是否须交付成果.*extension enable ${plugin} rule`));
      }, { review_declined: true });
    } },
  ]);
}
