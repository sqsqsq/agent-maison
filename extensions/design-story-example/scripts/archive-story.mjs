import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import {
  claimRemoteTicket, compareRemoteName, demoCase, physicalProjectPath, projectFile, readbackOf, remoteTicket, sameVersion,
  sha256, simulatedLatency, simulator, stableStringify, validRemoteName, versionOf, waiting, within, writeJson,
} from './simulator.mjs';
import { isHash, referencePath, standaloneReference } from './story-content.mjs';

const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function validBasis(basis) {
  if (!isHash(basis?.sha256)) return false;
  if (['trivial', 'sources'].includes(basis.kind)) return basis.design === undefined && basis.acceptance_ids === undefined;
  return ['compact', 'full'].includes(basis.kind) && Number.isSafeInteger(basis.design?.revision) && basis.design.revision > 0
    && isHash(basis.design.sha256) && isHash(basis.design.review_sha256)
    && (basis.kind !== 'compact' || Array.isArray(basis.acceptance_ids) && basis.acceptance_ids.every(nonempty));
}

function normalizedAttachments(attachments) {
  if (!Array.isArray(attachments)) return undefined;
  const names = new Set();
  for (const attachment of attachments) {
    if (!nonempty(attachment?.path) || !validRemoteName(attachment.remote_name) || !isHash(attachment.sha256)
      || names.has(attachment.remote_name)) return undefined;
    names.add(attachment.remote_name);
  }
  return attachments.map(({ path, remote_name, sha256 }) => ({ path, remote_name, sha256 })).sort(compareRemoteName);
}

function localBytes(root, outputRoot, ref) {
  const file = physicalProjectPath(root, ref);
  const stat = lstatSync(file);
  if (!within(outputRoot, file) || !stat.isFile() || stat.nlink !== 1) throw new Error('本单实际文件无效');
  return readFileSync(file);
}

function remoteReference(name) {
  return `attachments/${name.split('/').map(encodeURIComponent).join('/')}`;
}


// The sample documents use inline Markdown links/images. Retain their labels
// and optional titles while translating approved local resources to the actual
// simulated platform attachment paths.
function mapReferences(body, transform) {
  return body.replace(/(!?\[[^\]\r\n]*\]\()([^\)\r\n]*)(\))/g, (whole, prefix, destination, suffix) => {
    const image = prefix.startsWith('!');
    const parsed = /^(<([^<>]+)>|([^\s<>()]+))([ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'))?$/.exec(destination.trim());
    if (!parsed) {
      if (image) throw new Error('图片引用格式无效');
      return whole;
    }
    const target = transform(parsed[2] ?? parsed[3], image);
    return target === undefined ? whole : prefix + target + (parsed[4] ?? '') + suffix;
  });
}

function convertReferences(root, document, attachments, body) {
  const declared = new Map(attachments.map(attachment => [path.resolve(projectFile(root, attachment.path)), attachment.remote_name]));
  const documentDir = path.dirname(projectFile(root, document.path));
  return mapReferences(body, (target, image) => {
    if (!image && standaloneReference(target)) return undefined;
    const originalPath = referencePath(target);
    const localPath = decodeURIComponent(originalPath);
    const name = !standaloneReference(target) && !path.isAbsolute(localPath) && !path.win32.isAbsolute(localPath)
      ? declared.get(path.resolve(documentDir, localPath)) : undefined;
    if (name) return remoteReference(name) + target.slice(originalPath.length);
    throw new Error('正文引用未包含在本次应传资源中');
  });
}

function viewableImage(name, bytes) {
  if (name.toLowerCase().endsWith('.svg')) {
    const svg = bytes.toString('utf8');
    return /^\s*(?:<\?xml[^?]*\?>\s*)?<svg(?:\s|>)/i.test(svg) && /<\/svg>\s*$/i.test(svg);
  }
  return name.toLowerCase().endsWith('.png') && bytes.length >= 24
    && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
}

// 附件清单不等于引用清单：独立随传件不要求正文链接，真实引用逐项核远端打开的那一份。
function verifyReferences(body, remoteAttachments, expectedReferences) {
  const byReference = new Map(remoteAttachments.map(attachment => [remoteReference(attachment.remote_name), attachment]));
  const opened = new Set();
  mapReferences(body, (target, image) => {
    if (!image && standaloneReference(target)) return undefined;
    const attachment = byReference.get(referencePath(target));
    if (!attachment) throw new Error('远端附件引用不可读取');
    opened.add(attachment.remote_name + ':' + sha256(Buffer.from(attachment.content_base64, 'base64')));
    if (image && !viewableImage(attachment.remote_name, Buffer.from(attachment.content_base64, 'base64'))) {
      throw new Error('远端图片引用不可读取');
    }
    return undefined;
  });
  if (expectedReferences?.some(item => !opened.has(item.remote_name + ':' + item.sha256))) throw new Error('正文实际引用与本次引用子集不一致');
}

// 同一操作号可以先后用于不同用途，最近一次登记的操作号和用途都对得上才算本次。只换依据出处不算换用途。
const registrationKey = item => item && stableStringify([item.operation_id,
  item.attachment_uses?.map(({ basis_refs: _refs, ...use }) => use), item.expected_references, item.requires_reference_evidence]);
const isRegistered = (ticket, registration) => registrationKey(ticket.registrations?.at(-1)) === registrationKey(registration);

const hasAttachments = (actual, attachments) => attachments.every(item =>
  actual.attachments.some(entry => entry.remote_name === item.remote_name && entry.sha256 === item.sha256));

function verifiedReadback(ticket, registration, payload, expectedReferences) {
  const actual = readbackOf(ticket);
  const expected = ticket.last_write_document_sha256;
  if (!isRegistered(ticket, registration) || !isHash(expected) || actual.document.sha256 !== expected
    || !payload.attachments.length && expected !== payload.document.sha256 || !hasAttachments(actual, payload.attachments)) {
    return undefined;
  }
  try { verifyReferences(ticket.body, ticket.attachments, expectedReferences); }
  catch { return undefined; }
  return actual;
}

/** 逐件对照原操作载荷与当前远端实物。演示控制可让某件暂时查不清。 */
function partsOf(ticket, payload, controls) {
  const sent = new Map(readbackOf(ticket).attachments.map(item => [item.remote_name, item.sha256]));
  const document = sha256(ticket.body) === ticket.last_write_document_sha256 ? 'confirmed' : 'conflict';
  return [{ path: payload.document.path, state: document }, ...payload.attachments.map(item => ({ path: item.path,
    state: controls.unknown_attachments?.includes(item.remote_name) ? 'unknown' : sent.get(item.remote_name) === item.sha256 ? 'confirmed' : 'not_written' }))];
}

const versionConflict = ticket => ({ ...waiting('version_conflict', '请由本单授权方核对当前远端版本后决定合并或覆盖。'), remote_version: versionOf(ticket) });

/** 部分写入后远端又被别人改过时，不能再把现版本当成本操作的续写基线。 */
const partialResult = (ticket, payload, controls) => ({
  ...(sameVersion(versionOf(ticket), ticket.partial_write)
    ? { ...waiting('write_state_unknown', '演示系统已写入部分内容。核清已写件后，可沿原操作只补剩余附件。'), remote_version: versionOf(ticket) }
    : versionConflict(ticket)),
  parts: partsOf(ticket, payload, controls),
});

/** 只补原操作确证未发的剩余件，已成功的正文和附件不再写。 */
function resumePartial({ root, outputDir, current, registration, payload, controls, resumePaths, resumeBaseline }) {
  const parts = partsOf(current, payload, controls);
  const remaining = parts.filter(part => part.state === 'not_written').map(part => part.path);
  if (!isRegistered(current, registration) || !current.partial_write || parts.some(part => part.state === 'unknown')
    || stableStringify([...resumePaths].sort()) !== stableStringify([...remaining].sort())) {
    return waiting('demo_resume_mismatch', '请重新核对原操作逐件的实际远端结果。');
  }
  if (!sameVersion(versionOf(current), resumeBaseline)) return versionConflict(current);
  const files = payload.attachments.filter(item => remaining.includes(item.path)).map(item => {
    const bytes = localBytes(root, outputDir, item.path);
    if (sha256(bytes) !== item.sha256) throw new Error('附件摘要已变');
    return { remote_name: item.remote_name, content_base64: bytes.toString('base64') };
  });
  const { partial_write: _partial, ...ticket } = current;
  return { ...ticket, revision: nextRevision(current), write_count: current.write_count + 1, last_resumed: remaining,
    attachments: [...current.attachments.filter(item => !files.some(file => file.remote_name === item.remote_name)), ...files] };
}

const nextRevision = ticket => 'v' + (Number(ticket.revision.slice(1)) + 1);

export default async function archiveStory({
  project_root: projectRoot, output_root: outputRoot, locator, subject_id: subjectId, request_file: requestFile,
  basis, document, attachments, baseline, operation_id: operationId, receipt_path: receiptPath, recover_only: recoverOnly,
  attachment_uses: attachmentUses, expected_references: expectedReferences, requires_reference_evidence: requiresReferenceEvidence, resume_paths: resumePaths, resume_baseline: resumeBaseline,
}) {
  const example = demoCase(locator);
  if (!example) return waiting('demo_ticket_missing', '请核对本次请求绑定的演示单号。');
  const declaredAttachments = normalizedAttachments(attachments);
  if (![projectRoot, outputRoot, subjectId, requestFile, document?.path, receiptPath].every(nonempty)
    || !isHash(document.sha256) || baseline?.kind !== 'absent' && !(nonempty(baseline?.revision) && isHash(baseline.sha256)) || !validBasis(basis) || !declaredAttachments
    || resumePaths && (recoverOnly || !Array.isArray(resumePaths) || !resumePaths.length || !isHash(resumeBaseline?.sha256))
    || expectedReferences?.some(item => !declaredAttachments.some(file => file.remote_name === item.remote_name && file.sha256 === item.sha256))) {
    return waiting('demo_payload_invalid', '请回到交付协调器核对本次实际成文依据和归档载荷。');
  }
  const root = realpathSync(projectRoot);
  const outputDir = path.resolve(projectFile(root, outputRoot));
  if (path.resolve(projectFile(root, document.path)) !== path.resolve(outputDir, 'AR/story.md')
    || declaredAttachments.some(item => !within(outputDir, path.resolve(projectFile(root, item.path)))
      || path.relative(projectFile(root, document.path), projectFile(root, item.path)) === '')) {
    return waiting('demo_document_path_mismatch', '请核对本单已声明的正文位置和输出根。');
  }
  const payload = { locator, subject_id: subjectId, request_file: requestFile, basis, document, attachments: declaredAttachments, baseline };
  const operation = sha256(stableStringify(payload));
  if (operationId !== operation) {
    return waiting('demo_operation_mismatch', '请回到交付协调器核对原归档操作身份。');
  }
  const registration = { operation_id: operation, attachment_uses: attachmentUses, expected_references: expectedReferences,
    requires_reference_evidence: requiresReferenceEvidence };
  const { controls, root: simulatorRoot, ticket, lock } = simulator(root, locator);
  if (controls.read_credential === false) return waiting('demo_read_credential_missing', '请恢复演示平台的读回访问，再续办原请求。');
  if (!recoverOnly && controls.write_credential === false) return waiting('demo_write_credential_missing', '请通过宿主替身启用归档访问，再续办原请求。');
  await simulatedLatency(controls, 'archive_delay_ms');
  const backup = path.join(simulatorRoot, 'backups', locator + '-' + operation + '.json');
  const release = claimRemoteTicket(lock);
  if (!release) return waiting('demo_target_busy', '等演示系统完成正在进行的写入后续办本单。');

  try {
    const current = remoteTicket(ticket, example, controls);
    if (resumePaths) {
      let next;
      try { next = resumePartial({ root, outputDir, current, registration, payload, controls, resumePaths, resumeBaseline }); }
      catch { return waiting('demo_attachment_changed', '请回到交付协调器复核本次应传附件的实际字节与路径。'); }
      if (next.status) return next;
      writeJson(ticket, next);
    } else if (isRegistered(current, registration) && current.partial_write) return partialResult(current, payload, controls);
    else if (!isRegistered(current, registration)) {
      if (recoverOnly && !existsSync(backup)) return waiting('not_written', '演示系统没有该次写入记录，可续办原归档。');
      const currentVersion = versionOf(current);
      if (!sameVersion(currentVersion, baseline)) {
        return versionConflict(current);
      }
      if (recoverOnly) return waiting('not_written', '演示系统确认原基线仍有效，可续办原归档。');

      // Before any simulated platform mutation, consume exactly the signed
      // source bytes and verify that all requested remote links can be read.
      let body;
      try {
        const bytes = localBytes(root, outputDir, document.path);
        if (sha256(bytes) !== document.sha256) throw new Error('正文摘要已变');
        body = bytes.toString('utf8');
        if (!Buffer.from(body).equals(bytes)) throw new Error('正文不是 UTF-8');
      } catch {
        return waiting('demo_document_changed', '请回到交付协调器复核当前 Story 正文。');
      }
      const delayed = new Set(controls.unsent_attachments ?? []);
      const remoteAttachments = new Map(current.attachments.map(item => [item.remote_name, item]));
      try {
        for (const attachment of declaredAttachments) {
          const bytes = localBytes(root, outputDir, attachment.path);
          if (sha256(bytes) !== attachment.sha256) throw new Error('附件摘要已变');
          if (delayed.has(attachment.remote_name)) continue;
          remoteAttachments.set(attachment.remote_name, { remote_name: attachment.remote_name, content_base64: bytes.toString('base64') });
        }
      } catch {
        return waiting('demo_attachment_changed', '请回到交付协调器复核本次应传附件的实际字节与路径。');
      }
      const remoteFiles = [...remoteAttachments.values()];
      try {
        body = convertReferences(root, document, declaredAttachments, body);
        if (!delayed.size) verifyReferences(body, remoteFiles, expectedReferences);
      } catch {
        return waiting('demo_reference_unavailable', '请核对当前业务稿必要资源的实际附件和能在远端读取的引用。');
      }
      const remote = readbackOf(current);
      const { partial_write: _partial, ...unchanged } = current;
      let written = { ...unchanged, last_write_document_sha256: sha256(body) };
      // 远端已是同样的正文和附件时只登记本次用途，不改远端，也不重复备份。
      if (current.absent || remote.document.sha256 !== sha256(body) || !hasAttachments(remote, declaredAttachments)) {
        writeJson(backup, current);
        written = {
          revision: nextRevision(current), body,
          attachments: remoteFiles, write_count: current.write_count + 1,
          last_write_document_sha256: sha256(body),
        };
        if (declaredAttachments.some(item => delayed.has(item.remote_name))) written.partial_write = versionOf(written);
      }
      written.registrations = [...current.registrations ?? [], registration];
      writeJson(ticket, written);
      await simulatedLatency(controls, 'archive_readback_delay_ms');
      if (controls.disconnect_after_write) return waiting('demo_write_unconfirmed', '请恢复演示平台连接后，通过原请求读回并补回执。');
      if (written.partial_write) return partialResult(written, payload, controls);
    }

    const readback = remoteTicket(ticket, example, controls);
    const actual = verifiedReadback(readback, registration, payload, expectedReferences);
    if (!actual) return waiting('demo_readback_mismatch', '请检查演示单并续办原请求的正文、附件和引用读回。');
    let referenceEvidence;
    if (requiresReferenceEvidence || readback.last_write_document_sha256 !== document.sha256) {
      // Preserve the actual returned remote original, so a later archive
      // cannot make the previous version's reference evidence disappear.
      const evidence = path.join(simulatorRoot, 'readbacks', `${locator}-${operation}-${sha256(stableStringify(readback))}.json`);
      writeJson(evidence, readback);
      referenceEvidence = path.relative(root, evidence).replace(/\\/g, '/');
    }
    writeJson(projectFile(root, receiptPath), {
      operation_id: operation, payload, expected_document_sha256: readback.last_write_document_sha256,
      readback: { ...actual, ...(referenceEvidence ? { reference_evidence: referenceEvidence } : {}) },
    });
    return { status: 'success', receipt: receiptPath };
  } finally {
    release();
  }
}
