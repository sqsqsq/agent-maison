import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  claimRemoteTicket, demoCase, projectFile, readbackOf, remoteTicket, sameVersion, sha256, simulatedLatency, simulator,
  stableStringify, versionOf, waiting, writeJson,
} from './simulator.mjs';

const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

function validBasis(basis) {
  if (!isHash(basis?.sha256)) return false;
  if (basis.kind === 'trivial') return basis.design === undefined && basis.acceptance_ids === undefined;
  return ['compact', 'full'].includes(basis.kind) && Number.isSafeInteger(basis.design?.revision) && basis.design.revision > 0
    && isHash(basis.design.sha256) && isHash(basis.design.review_sha256)
    && (basis.kind !== 'compact' || Array.isArray(basis.acceptance_ids) && basis.acceptance_ids.every(nonempty));
}

export default async function archiveStory({
  project_root: projectRoot, output_root: outputRoot, locator, subject_id: subjectId, request_file: requestFile,
  basis, document, attachments, baseline, operation_id: operationId, receipt_path: receiptPath, recover_only: recoverOnly,
}) {
  const example = demoCase(locator);
  if (!example) return waiting('demo_ticket_missing', '请核对本次请求绑定的演示单号。');
  if (![projectRoot, outputRoot, subjectId, requestFile, document?.path, baseline?.revision, receiptPath].every(nonempty)
    || !isHash(document.sha256) || !isHash(baseline.sha256) || !validBasis(basis) || !Array.isArray(attachments)) {
    return waiting('demo_payload_invalid', '请回到交付协调器核对本次实际成文依据和归档载荷。');
  }
  if (attachments.length !== 0) {
    return waiting('demo_attachments_unavailable', '当前演示样例支持纯正文，请核对本次必要附件的回传能力。');
  }
  if (path.resolve(projectFile(projectRoot, document.path)) !== path.resolve(projectFile(projectRoot, outputRoot), 'AR/story.md')) {
    return waiting('demo_document_path_mismatch', '请核对本单已声明的正文位置和输出根。');
  }
  const payload = { locator, subject_id: subjectId, request_file: requestFile, basis, document, attachments, baseline };
  const operation = sha256(stableStringify(payload));
  if (operationId !== operation) {
    return waiting('demo_operation_mismatch', '请回到交付协调器核对原归档操作身份。');
  }
  const { controls, root, ticket, lock } = simulator(projectRoot, locator);
  if (controls.read_credential === false) return waiting('demo_read_credential_missing', '请恢复演示平台的读回访问，再续办原请求。');
  if (!recoverOnly && controls.write_credential === false) return waiting('demo_write_credential_missing', '请通过宿主替身启用归档访问，再续办原请求。');
  await simulatedLatency(controls, 'archive_delay_ms');
  const backup = path.join(root, 'backups', locator + '-' + operation + '.json');
  const release = claimRemoteTicket(lock);
  if (!release) return waiting('demo_target_busy', '等演示系统完成正在进行的写入后续办本单。');

  try {
    const current = remoteTicket(ticket, example);
    const wasWritten = entry => entry.last_write === operation && sha256(entry.body) === document.sha256;
    if (!wasWritten(current)) {
      if (recoverOnly && !existsSync(backup)) return waiting('not_written', '演示系统没有该次写入记录，可续办原归档。');
      const currentVersion = versionOf(current);
      if (!sameVersion(currentVersion, baseline)) {
        return { ...waiting('version_conflict', '请由本单授权方核对当前远端版本后决定合并或覆盖。'), remote_version: currentVersion };
      }
      if (recoverOnly) return waiting('not_written', '演示系统确认原基线仍有效，可续办原归档。');

      const body = readFileSync(projectFile(projectRoot, document.path), 'utf8');
      if (sha256(body) !== document.sha256) return waiting('demo_document_changed', '请回到交付协调器复核当前 Story 正文。');
      writeJson(backup, current);
      writeJson(ticket, {
        revision: 'v' + (Number(current.revision.slice(1)) + 1), body,
        attachments: current.attachments, write_count: current.write_count + 1, last_write: operation,
      });
      await simulatedLatency(controls, 'archive_readback_delay_ms');
      if (controls.disconnect_after_write) return waiting('demo_write_unconfirmed', '请恢复演示平台连接后，通过原请求读回并补回执。');
    }

    const readback = remoteTicket(ticket, example);
    if (!wasWritten(readback)) return waiting('demo_readback_mismatch', '请检查演示单并续办原请求的读回。');
    writeJson(projectFile(projectRoot, receiptPath), {
      operation_id: operation, payload, expected_document_sha256: document.sha256, readback: readbackOf(readback),
    });
    return { status: 'success', receipt: receiptPath };
  } finally {
    release();
  }
}
