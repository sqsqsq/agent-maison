import { strict as assert } from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { archiveOperationId, archiveParts, isConfirmedVersion, readArchiveReceipt, remoteBaseline, remoteContentSha256, resumableArchive, selectArchive,
  type ArchiveOperation, type ArchivePayload } from '../../scripts/utils/publication-archive';

const digest = (char: string) => char.repeat(64);
/** The joint sample both sides recompute, see the DevOps adaptation contract. */
const sample = (attachment = digest('d')): ArchivePayload => ({ locator: 'DEMO-1', subject_id: 'example', request_file: 'doc/reports/example/request.json',
  basis: { kind: 'trivial', sha256: digest('b') }, document: { path: 'out/AR/story.md', sha256: digest('c') },
  attachments: [{ path: 'out/AR/figures/publish/a.svg', remote_name: 'a.svg', sha256: attachment }], baseline: { revision: 'v7', sha256: digest('e') } });
const declared = () => ({ purpose: '正式图', basis_refs: ['rules/policy.md'] });

const cases = [
  { name: '原操作身份与远端组合摘要和跨仓样本一致，附件换字节即为另一操作', run: async () => {
    assert.equal(archiveOperationId(sample()), '495584df454655f8a65df28933b34db214e7fb9e7d2f49aabc503fa90c71b726');
    assert.equal(archiveOperationId(sample(digest('9'))), '20622f8a317fad112673ce1053eb698e6e1e0d7d9d2d10c995873235f5cc4995');
    assert.equal(remoteContentSha256(digest('f'), sample().attachments), '4b7ddd27ea23538bb7331cec37e911779081aaf52c36c5fd9338f564129fe9b8');
    const two = [{ remote_name: 'b', sha256: digest('1') }, { remote_name: 'a', sha256: digest('2') }];
    assert.equal(remoteContentSha256(digest('f'), two), remoteContentSha256(digest('f'), [...two].reverse()));
  } },
  { name: '归档基线只有版本对象和已证空两种，空值、混写和自造形态都算未知', run: async () => {
    const version = { revision: 'v7', sha256: digest('e') };
    assert.deepEqual([remoteBaseline(version), remoteBaseline({ kind: 'absent' })], [version, { kind: 'absent' }]);
    for (const unknown of [undefined, null, {}, 'absent', { kind: 'missing' }, { kind: 'absent', ...version }, { revision: '', sha256: digest('e') }, { revision: 'v7', sha256: 'e' }]) {
      assert.equal(remoteBaseline(unknown), undefined, JSON.stringify(unknown));
    }
    assert.notEqual(archiveOperationId({ ...sample(), baseline: { kind: 'absent' } }), archiveOperationId(sample()));
  } },
  { name: '一张引用图、两份点名件和一个未选旧件只传三件，引用子集只有那张图，已知空与未知分开', run: async () => {
    const draft = { resources: [{ path: 'out/figures/g.svg', remote_name: 'g.svg', sha256: digest('1') }, { path: 'out/figures/local.svg', sha256: digest('2') }] };
    const named = ['interaction', 'api'].map((name, index) => ({ path: `out/attached/${name}.md`, remote_name: `${name}.md`, sha256: digest(String(index + 3)),
      purpose: '随传说明', original: { path: `doc/req/${name}.md`, sha256: digest(String(index + 3)) }, basis_refs: ['user_message:m1'] }));
    const selected = selectArchive(draft, { references: [{ to: 'out/figures/g.svg#top' }, { to: 'src/existing.ts' }], named, declared });
    assert.deepEqual(selected.attachments.map(item => item.remote_name), ['api.md', 'g.svg', 'interaction.md']);
    assert.deepEqual(selected.expected_references, [{ remote_name: 'g.svg', sha256: digest('1') }]);
    assert.deepEqual(selected.attachment_uses.map(item => item.uses), [['named'], ['referenced', 'required'], ['named']]);
    assert.equal(selected.requires_reference_evidence, true);
    assert.deepEqual([selectArchive(draft, { references: [], named, declared })].map(item => [item.expected_references, item.requires_reference_evidence]), [[[], false]]);
    assert.deepEqual([selectArchive(draft, { named, declared })].map(item => [item.expected_references, item.requires_reference_evidence]), [[null, true]]);
    assert.deepEqual([selectArchive({ resources: [] }, { declared })].map(item => [item.expected_references, item.requires_reference_evidence]), [[[], false]], '没有应传附件是已知空');
    // The same file named by the user and referenced by the document is sent once with both reasons.
    const both = selectArchive(draft, { references: [{ to: 'out/figures/g.svg' }], declared,
      named: [{ ...named[0], path: 'out/figures/g.svg', remote_name: 'g.svg', sha256: digest('1') }] });
    assert.equal(both.attachments.length, 1);
    assert.deepEqual(both.attachment_uses[0].uses, ['referenced', 'required', 'named']);
    assert.throws(() => selectArchive(draft, { declared, named: [{ ...named[0], remote_name: 'g.svg' }] }), /名称重复/);
  } },
  { name: '覆盖确认的那一版：点名件只认原件，副本可以晚到或挪位；其它附件须是当时的实物，已列入清单的不能少', run: async () => {
    const [document, own, a1, a2] = ['5', '6', '1', '2'].map(char => ({ path: 'out/' + char, sha256: digest(char) }));
    const original = { path: 'doc/a.md', sha256: a2.sha256 };
    const version = { document: document.sha256, originals: [{ ...original, purpose: '参考' }], attachments: [{ ...own, required: true as const }, a1] };
    const send = (path: string, from = original, more = [own], purpose = '参考') => selectArchive({ resources: more.map(item => ({ ...item, remote_name: item.path })) },
      { declared, references: [], named: [{ path, remote_name: path, sha256: from.sha256, purpose, original: from, basis_refs: [] }] });
    const confirmed = (selection: ReturnType<typeof send>, body = document) => isConfirmedVersion(version, body, selection, () => declared().purpose);
    for (const path of [a1.path, 'out/moved']) assert(confirmed(send(path)), path);
    for (const [why, selection] of Object.entries({ '用途改了': send(a1.path, original, [own], '正式图'), '用途加在前面': send(a1.path, original, [own], '说明；参考'), '用途加在后面': send(a1.path, original, [own], '参考；说明'), '原件又换': send(a1.path, { ...original, sha256: digest('3') }), '另一原件': send(a1.path, { ...original, path: 'doc/b.md' }),
      '少交': send(a1.path, original, []), '其它附件换版': send(a1.path, original, [{ ...own, sha256: digest('7') }]), '新增附件': send(a1.path, original, [own, a2]),
      '不再点名': selectArchive({ resources: [{ ...own, remote_name: 'own' }] }, { declared, references: [] }) })) assert(!confirmed(selection), why);
    assert(!confirmed(send(a1.path), { ...document, sha256: digest('9') }));
    // 点名件同时列入正式清单时，声明用途和用户说的用途合在一起；用户说的没变就仍是同一版，加在哪一头都不是。
    const both = (purpose: string) => confirmed(send(a1.path, original, [own, { path: a1.path, sha256: original.sha256 }], purpose));
    assert.deepEqual(['参考', '说明；参考', '参考；说明', '正式图；参考'].map(both), [true, false, false, false]);
  } },
  { name: '读回须覆盖整组附件和真实引用，单缺引用证明或换件都不签', run: async () => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'maison-archive-receipt-')));
    try {
      const payload = sample();
      const operation: ArchiveOperation = { payload, receipt: 'out.receipt.json', plugin: 'demo', authorization: 'a', archive_binding: digest('0'),
        attachment_uses: [], expected_references: [{ remote_name: 'a.svg', sha256: digest('d') }], requires_reference_evidence: true };
      const write = (attachments: unknown[], evidence?: string, doc = digest('f')) => fs.writeFileSync(path.join(root, operation.receipt), JSON.stringify({
        operation_id: archiveOperationId(payload), payload, expected_document_sha256: doc,
        readback: { revision: 'v8', sha256: remoteContentSha256(doc, attachments as never), document: { sha256: doc }, attachments, ...(evidence ? { reference_evidence: evidence } : {}) } }));
      const kept = { remote_name: 'other.pdf', sha256: digest('7') };
      write([{ remote_name: 'a.svg', sha256: digest('d') }, kept], 'readbacks/a.json');
      assert.equal(readArchiveReceipt(root, operation)?.revision, 'v8', '远端其它原件保留不影响本次读回');
      write([{ remote_name: 'a.svg', sha256: digest('d') }]);
      assert.equal(readArchiveReceipt(root, operation), undefined, '真实引用缺证明');
      write([{ remote_name: 'a.svg', sha256: digest('8') }], 'readbacks/a.json');
      assert.equal(readArchiveReceipt(root, operation), undefined, '远端是另一版附件');
      // Known-empty references need no link evidence, yet cannot excuse an unexplained different body.
      const plain: ArchiveOperation = { ...operation, expected_references: [], requires_reference_evidence: false };
      write([{ remote_name: 'a.svg', sha256: digest('d') }], undefined, digest('c'));
      assert(readArchiveReceipt(root, plain));
      assert.equal(readArchiveReceipt(root, operation), undefined);
      write([{ remote_name: 'a.svg', sha256: digest('d') }]);
      assert.equal(readArchiveReceipt(root, plain), undefined);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  } },
  { name: '部分成功只在后果全部核清后给出精确剩余范围', run: async () => {
    const payload = sample();
    const operation = (parts: unknown, partial_version = { revision: 'v8', sha256: digest('a') } as ArchiveOperation['partial_version']): ArchiveOperation => ({
      payload, receipt: 'r', plugin: 'demo', authorization: 'a', archive_binding: digest('0'), attachment_uses: [], expected_references: [], requires_reference_evidence: false,
      parts: archiveParts(parts, payload), partial_version });
    const [doc, figure] = [payload.document.path, payload.attachments[0].path];
    const partial = [{ path: doc, state: 'confirmed' }, { path: figure, state: 'not_written' }];
    assert.deepEqual(resumableArchive(operation(partial)), { resume_paths: [figure], resume_baseline: { revision: 'v8', sha256: digest('a') } });
    assert.equal(resumableArchive(operation([partial[0]])), undefined, '未列出的件按未知处理');
    assert.equal(resumableArchive(operation([partial[0], { path: figure, state: 'conflict' }])), undefined);
    assert.equal(resumableArchive(operation([{ path: doc, state: 'not_written' }, partial[1]])), undefined, '全未发走原 not_written，不是续写');
    assert.equal(resumableArchive({ ...operation(partial), partial_version: undefined }), undefined);
    assert.equal(archiveParts([...partial, { path: 'out/unknown.svg', state: 'confirmed' }], payload), undefined, '不接收原操作以外的文件');
  } },
];

export function runAll() { return runUnitCasesAsync(cases); }
