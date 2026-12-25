import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { asRecord } from './component-blueprint-model';
import { stableStringify } from './evidence-bytes';
import { realProjectPath } from './project-relative-path';
import type { PublicationDraft, PublicationFile } from './publication-artifacts';

/** 一次外写的实际集合、原操作身份和读回核实。选择、依赖和许可各自取得，这里不推断授权。 */
export interface RemoteVersion { revision: string; sha256: string }
/** 首写依据：已核实的远端版本，或渠道已证实目标不存在。未知不属于基线，用缺省或 null 表示。 */
export type RemoteBaseline = RemoteVersion | { kind: 'absent' };
export interface RemoteRef { remote_name: string; sha256: string }
export type ArchiveAttachment = PublicationFile & { remote_name: string };

export interface ArchivePayload<Basis = unknown> {
  locator: string;
  subject_id: string;
  request_file: string;
  basis: Basis;
  document: PublicationFile;
  attachments: ArchiveAttachment[];
  baseline: RemoteBaseline;
}

export interface ArchiveAttachmentUse {
  path: string;
  uses: ('referenced' | 'required' | 'named')[];
  purpose: string;
  original?: PublicationFile;
  basis_refs: string[];
}

/** 用户点名随传的独立件：与原件同字节的获准副本，不进入正文和独审范围。 */
export type NamedAttachmentCopy = ArchiveAttachment & { purpose: string; original: PublicationFile; basis_refs: string[] };

export interface ArchiveSelection {
  attachments: ArchiveAttachment[];
  attachment_uses: ArchiveAttachmentUse[];
  /** 正文确实引用且需在远端打开的附件。[] 为已知没有，null 为未知。 */
  expected_references: RemoteRef[] | null;
  requires_reference_evidence: boolean;
}

export type ArchivePartState = 'confirmed' | 'not_written' | 'unknown' | 'conflict';
export interface ArchivePart { path: string; state: ArchivePartState }

export interface ArchiveOperation<Basis = unknown> extends Omit<ArchiveSelection, 'attachments'> {
  payload: ArchivePayload<Basis>;
  receipt: string;
  plugin: string;
  authorization: string;
  archive_binding: string;
  correction?: string;
  /** 渠道最近一次逐件对账；缺项按未知处理。 */
  parts?: ArchivePart[];
  partial_version?: RemoteVersion;
}

const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const isHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const byRemoteName = (a: RemoteRef, b: RemoteRef) => a.remote_name < b.remote_name ? -1 : a.remote_name > b.remote_name ? 1 : 0;
const comparable = (value: string) => process.platform === 'win32' ? value.toLowerCase() : value;
const remoteRef = ({ remote_name, sha256 }: RemoteRef): RemoteRef => ({ remote_name, sha256 });
const equal = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

export const archiveOperationId = (payload: ArchivePayload): string => sha(stableStringify(payload));

/** The combined identity of one remote document and its attachments, independent of enumeration order. */
export function remoteContentSha256(documentSha256: string, attachments: readonly RemoteRef[]): string {
  return sha(stableStringify([documentSha256, attachments.map(remoteRef).sort(byRemoteName)]));
}

/** 用户确认覆盖时，本地可以核实的那一版。 */
export interface ConfirmedArchiveVersion {
  document: string;
  /** 附件位置当时的实物。required 是当时已列入应传清单的非点名件，之后少了它就不是同一版。 */
  attachments: (PublicationFile & { required?: true })[];
  /** 点名原件当时的实物和用户说的用途。副本可能还没同步，点名件一律以原件为准。 */
  originals: (PublicationFile & { purpose: string })[];
}

/** 同一件既是正式资源又被点名时，两处用途各说一次。 */
const joinedPurpose = (...purposes: string[]) => [...new Set(purposes)].join('；');

/** 这次要传的正文、附件和点名原件，是否都是确认时的那一版。点名件的用途按确认时用户说的、连同声明用途整串核对，增减都不算同一版。 */
export function isConfirmedVersion(version: ConfirmedArchiveVersion, document: PublicationFile, { attachments, attachment_uses }: ArchiveSelection, declared: (file: string) => string): boolean {
  const named = new Map(attachment_uses.flatMap(use => use.original ? [[use.path, use] as const] : []));
  const has = (files: PublicationFile[], item: PublicationFile) => files.some(file => file.path === item.path && file.sha256 === item.sha256);
  return version.document === document.sha256
    && named.size === version.originals.length && [...named.values()].every(use => version.originals.some(({ purpose, ...file }) => has([file], use.original!)
      && use.purpose === joinedPurpose(...(use.uses.includes('required') ? [declared(use.path)] : []), purpose)))
    && attachments.every(item => named.has(item.path) || has(version.attachments, item))
    && version.attachments.every(item => !item.required || attachments.some(file => file.path === item.path));
}

export function remoteVersion(value: unknown): RemoteVersion | undefined {
  const version = asRecord(value);
  return typeof version?.revision === 'string' && version.revision.trim() && isHash(version.sha256)
    ? { revision: version.revision, sha256: version.sha256 } : undefined;
}

export function remoteBaseline(value: unknown): RemoteBaseline | undefined {
  if (asRecord(value)?.kind === undefined) return remoteVersion(value);
  return equal(value, { kind: 'absent' }) ? { kind: 'absent' } : undefined;
}

/**
 * 从同一次收件、提供方解析和用户点名确定本次应传集合；同一文件多种用途只发送一次。
 * 未提供引用解析时引用子集为未知，不当成没有引用，也不回退成全部附件。
 */
export function selectArchive(draft: Pick<PublicationDraft, 'resources'>, input: {
  references?: readonly { to: string }[];
  /** 提供方对远端引用证明的判断，只能加严。 */
  requires?: boolean;
  named?: readonly NamedAttachmentCopy[];
  declared: (file: string) => { purpose: string; basis_refs: string[] };
}): ArchiveSelection {
  const referenced = input.references && new Set(input.references.map(reference => comparable(reference.to.split('#', 1)[0])));
  const selected = new Map<string, { attachment: ArchiveAttachment; use: ArchiveAttachmentUse }>();
  for (const { path: file, sha256, remote_name } of draft.resources) {
    if (!remote_name) continue;
    const declared = input.declared(file);
    selected.set(comparable(file), { attachment: { path: file, remote_name, sha256 },
      use: { path: file, uses: [...(referenced?.has(comparable(file)) ? ['referenced' as const] : []), 'required'], ...declared } });
  }
  for (const { path: file, sha256, remote_name, purpose, original, basis_refs } of input.named ?? []) {
    const existing = selected.get(comparable(file));
    if (existing) {
      if (existing.attachment.sha256 !== sha256) throw new Error(`同一随传件的实际版本不一致：${file}`);
      existing.use = { ...existing.use, uses: [...existing.use.uses, 'named'], purpose: joinedPurpose(existing.use.purpose, purpose),
        original, basis_refs: [...new Set([...existing.use.basis_refs, ...basis_refs])] };
    } else selected.set(comparable(file), { attachment: { path: file, remote_name, sha256 }, use: { path: file, uses: ['named'], purpose, original, basis_refs } });
  }
  const items = [...selected.values()].sort((a, b) => byRemoteName(a.attachment, b.attachment));
  const attachments = items.map(item => item.attachment);
  if (new Set(attachments.map(item => item.remote_name)).size !== attachments.length) throw new Error('本次应传附件的远端名称重复，不同文件不能合并或互相覆盖。');
  // 没有应传附件时引用子集必为空，这是已知。有附件而解析缺失才是未知，须由渠道给出引用依据。
  const expected_references = referenced ? attachments.filter(item => referenced.has(comparable(item.path))).map(remoteRef) : attachments.length ? null : [];
  return { attachments, attachment_uses: items.map(item => item.use), expected_references,
    requires_reference_evidence: !!input.requires || expected_references === null || expected_references.length > 0 };
}

/** 原操作传的和登记的，是不是现在要的这一次：正文、附件、每件的用途和点名原件、引用子集、证明要求都没变。只换依据出处不算变。 */
export function sameArchive(operation: ArchiveOperation, document: PublicationFile, selection: ArchiveSelection): boolean {
  const registered = ({ attachment_uses, expected_references, requires_reference_evidence }: Omit<ArchiveSelection, 'attachments'>) =>
    [attachment_uses.map(({ path, uses, purpose, original }) => ({ path, uses, purpose, original })), expected_references, requires_reference_evidence];
  return operation.payload.document.sha256 === document.sha256 && equal(operation.payload.attachments.map(remoteRef), selection.attachments.map(remoteRef))
    && equal(registered(operation), registered(selection));
}

/** 只认本操作的载荷、整组远端实物和真实引用证明；缺任何一项都不算读回。 */
export function readArchiveReceipt(root: string, operation: ArchiveOperation): RemoteVersion | undefined {
  try {
    const file = realProjectPath(root, operation.receipt, '本单回传回执');
    if (path.relative(root, file).replace(/\\/g, '/') !== operation.receipt) return undefined;
    const receipt = asRecord(JSON.parse(fs.readFileSync(file, 'utf8')));
    const { payload } = operation;
    const actual = asRecord(receipt?.readback);
    const version = remoteVersion(actual);
    const docSha = asRecord(actual?.document)?.sha256;
    if (!version || !isHash(docSha) || receipt!.expected_document_sha256 !== docSha || receipt!.operation_id !== archiveOperationId(payload)
      || !equal(receipt!.payload, payload) || !Array.isArray(actual!.attachments)) return undefined;
    const entries = actual!.attachments.map(entry => asRecord(entry));
    if (entries.some(entry => !entry || typeof entry.remote_name !== 'string' || !entry.remote_name.trim() || !isHash(entry.sha256))) return undefined;
    const remote = entries as unknown as RemoteRef[];
    if (new Set(remote.map(entry => entry.remote_name)).size !== remote.length || version.sha256 !== remoteContentSha256(docSha, remote)) return undefined;
    const present = (wanted: RemoteRef) => remote.some(item => item.remote_name === wanted.remote_name && item.sha256 === wanted.sha256);
    if (!payload.attachments.every(present) || operation.expected_references?.some(item => !present(item))) return undefined;
    // A changed body needs the conversion's own evidence even when nothing is referenced.
    if ((operation.requires_reference_evidence || docSha !== payload.document.sha256)
      && (typeof actual!.reference_evidence !== 'string' || !actual!.reference_evidence.trim())) return undefined;
    if (docSha !== payload.document.sha256 && !payload.attachments.length) return undefined;
    return version;
  } catch { return undefined; }
}

/** Accept a per-item account only for this operation's own files; an unlisted item stays unknown. */
export function archiveParts(value: unknown, payload: ArchivePayload): ArchivePart[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const files = [payload.document.path, ...payload.attachments.map(item => item.path)];
  const states = new Map<string, ArchivePartState>();
  for (const item of value.map(row => asRecord(row))) {
    if (typeof item?.path !== 'string' || !files.includes(item.path) || states.has(item.path)
      || !['confirmed', 'not_written', 'unknown', 'conflict'].includes(String(item.state))) return undefined;
    states.set(item.path, item.state as ArchivePartState);
  }
  return files.map(file => ({ path: file, state: states.get(file) ?? 'unknown' }));
}

/** 旧后果全部核清、其余确证未发时，才给出沿原操作补传的精确剩余范围。 */
export function resumableArchive(operation: ArchiveOperation): { resume_paths: string[]; resume_baseline: RemoteVersion } | undefined {
  const { parts, partial_version } = operation;
  if (!partial_version || !parts?.some(part => part.state === 'confirmed') || parts.some(part => part.state === 'unknown' || part.state === 'conflict')) return undefined;
  const resume_paths = parts.filter(part => part.state === 'not_written').map(part => part.path);
  return resume_paths.length ? { resume_paths, resume_baseline: partial_version } : undefined;
}
