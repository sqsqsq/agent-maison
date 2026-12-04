import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  claimRemoteTicket, demoCase, projectFile, remoteTicket, sameVersion, sha256, simulatedLatency, simulator, versionOf, waiting, writeJson,
} from './simulator.mjs';

export default async function archiveStory({
  project_root: projectRoot, locator, blueprint_id: blueprintId, component_id: componentId, request_file: requestFile,
  design, document, baseline, receipt_path: receiptPath, recover_only: recoverOnly,
}) {
  const example = demoCase(locator);
  if (!example) return waiting('demo_ticket_missing', '请核对本次请求绑定的演示单号。');
  const { controls, root, ticket, lock } = simulator(projectRoot, locator);
  if (controls.write_credential === false) return waiting('demo_write_credential_missing', '请通过宿主替身启用归档访问，再续办原请求。');
  await simulatedLatency(controls, 'archive_delay_ms');
  const identity = { locator, blueprint_id: blueprintId, component_id: componentId, request_file: requestFile, design, document, baseline };
  const operation = sha256(JSON.stringify(identity));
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
        write_count: current.write_count + 1, last_write: operation,
      });
      await simulatedLatency(controls, 'archive_readback_delay_ms');
      if (controls.disconnect_after_write) return waiting('demo_write_unconfirmed', '请恢复演示平台连接后，通过原请求读回并补回执。');
    }

    const readback = remoteTicket(ticket, example);
    if (!wasWritten(readback)) return waiting('demo_readback_mismatch', '请检查演示单并续办原请求的读回。');
    writeJson(projectFile(projectRoot, receiptPath), { ...identity, readback: versionOf(readback) });
    return { status: 'success', receipt: receiptPath };
  } finally {
    release();
  }
}
