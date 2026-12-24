/**
 * Read the identity of device-installed HAPs and local build artifacts.
 * Current execution binds the actual HAP bytes with full SHA-256 digests.
 */
import * as fs from 'fs';
import * as crypto from 'crypto';
import { inflateRawSync } from 'node:zlib';
import { resolveHdcExecutableSync, runHdcRaw, loadOhosTestModuleName } from './hdc-runner';
import { listBuildProfileModules } from './hvigor-runner';
import { realProjectPath } from '../../../harness/scripts/utils/project-relative-path';
import type { RequestBuildArtifact } from '../../../harness/scripts/utils/request-execution-inputs';

/** Read the package/module from the HAP itself. AppScope alone does not identify the bytes being installed. */
export function readHapModuleIdentity(file: string): { bundle: string; module: string } | undefined {
  try {
    const hap = fs.readFileSync(file);
    const eocd = hap.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0 || eocd + 22 + hap.readUInt16LE(eocd + 20) !== hap.length) return;
    const first = hap.readUInt32LE(eocd + 16);
    const end = first + hap.readUInt32LE(eocd + 12);
    if (end > eocd) return;
    let identity: { bundle: string; module: string } | undefined;
    for (let at = first; at < end;) {
      if (at + 46 > end || hap.readUInt32LE(at) !== 0x02014b50) return;
      const nameLength = hap.readUInt16LE(at + 28);
      const next = at + 46 + nameLength + hap.readUInt16LE(at + 30) + hap.readUInt16LE(at + 32);
      if (next > end) return;
      if (hap.toString('utf8', at + 46, at + 46 + nameLength) === 'module.json') {
        if (identity) return;
        const local = hap.readUInt32LE(at + 42);
        if (local + 30 > first || hap.readUInt32LE(local) !== 0x04034b50) return;
        const localNameEnd = local + 30 + hap.readUInt16LE(local + 26);
        if (hap.toString('utf8', local + 30, localNameEnd) !== 'module.json') return;
        const start = localNameEnd + hap.readUInt16LE(local + 28);
        const size = hap.readUInt32LE(at + 20);
        const length = hap.readUInt32LE(at + 24);
        if (start + size > first || length > 1024 * 1024) return;
        const data = hap.subarray(start, start + size);
        const method = hap.readUInt16LE(at + 10);
        const body = method === 0 ? data : method === 8 ? inflateRawSync(data, { maxOutputLength: 1024 * 1024 }) : undefined;
        if (body?.length !== length) return;
        const metadata = JSON.parse(body.toString('utf8'));
        const bundle = metadata.app?.bundleName, module = metadata.module?.name;
        if (typeof bundle !== 'string' || !bundle || typeof module !== 'string' || !module) return;
        identity = { bundle, module };
      }
      at = next;
    }
    return identity;
  } catch { return undefined; }
}

export function readDeviceType(device: string): string | undefined {
  try {
    const result = runHdcRaw(resolveHdcExecutableSync(), ['-t', device, 'shell', 'param', 'get', 'const.product.devicetype'], { timeout: 5000 });
    const type = String(result.stdout ?? '').trim();
    return result.status === 0 && /^[\w-]+$/.test(type) ? type : undefined;
  } catch { return undefined; }
}

type InstalledMember = { name: string; path: string; sha256: string };

/** An identified member with unreadable bytes is distinct from a missing or replaced member. */
export function declaredTestModules(projectRoot: string): Set<string> {
  const names = new Set<string>();
  for (const module of listBuildProfileModules(projectRoot)) {
    try {
      realProjectPath(projectRoot, module.srcPath + '/src/ohosTest/module.json5', '测试模块声明');
      names.add(loadOhosTestModuleName(projectRoot, module.srcPath));
    } catch { /* Only readable and explicitly declared test modules may coexist. */ }
  }
  return names;
}

export function matchInstalled(installed: InstalledMember[] | null, artifacts: readonly RequestBuildArtifact[],
  allowedExtra?: ReadonlySet<string> | 'ut'): 'match' | 'mismatch' | 'unreadable' {
  if (!installed) return 'unreadable';
  if (new Set(installed.map(item => item.name)).size !== installed.length) return 'mismatch';
  if (allowedExtra !== 'ut' && installed.some(item => !artifacts.some(artifact => artifact.module === item.name)
    && !(allowedExtra?.has(item.name) && (!item.path || item.path.endsWith('.hap'))))) return 'mismatch';
  for (const artifact of artifacts) {
    const member = installed.find(item => item.name === artifact.module);
    if (!member || artifact.kind && member.path && !member.path.endsWith('.' + artifact.kind) || member.sha256 && member.sha256 !== artifact.sha256) return 'mismatch';
  }
  return artifacts.every(artifact => installed.some(item => item.name === artifact.module && item.path && item.sha256)) ? 'match' : 'unreadable';
}

/** Read the installed HAP bytes; bundle version or a local build is insufficient for reuse. */
export function probeInstalledHaps(bundleName: string, device: string | null, includeUnreadable = false): InstalledMember[] | null {
  if (!device || !/^[A-Za-z0-9_.]+$/.test(bundleName)) return null;
  try {
    const exe = resolveHdcExecutableSync();
    const dump = runHdcRaw(exe, ['-t', device, 'shell', 'bm', 'dump', '-n', bundleName], { timeout: 5000 });
    if (dump.status !== 0) return null;
    const output = String(dump.stdout ?? '').trim();
    const data = JSON.parse(output.slice(output.indexOf('{'))) as { name?: string; bundleName?: string; hapModuleInfos?: Array<{ name?: string; hapPath?: string }> };
    if ((data.name ?? data.bundleName) !== bundleName || !Array.isArray(data.hapModuleInfos)) return null;
    if (!data.hapModuleInfos.length) return includeUnreadable ? [] : null;
    const inputs: Array<{ name: string; path: string; sha256: string }> = [];
    for (const module of data.hapModuleInfos) {
      if (!module.name || !module.hapPath || !/^\/(?:data|system|vendor|product)\/[A-Za-z0-9_./-]+\.(?:hap|hsp)$/.test(module.hapPath) || module.hapPath.split('/').includes('..')) {
        if (!includeUnreadable) return null;
        inputs.push({ name: module.name ?? '', path: '', sha256: '' });
        continue;
      }
      const read = runHdcRaw(exe, ['-t', device, 'shell', 'sha256sum', module.hapPath], { timeout: 5000 });
      const hash = /^([a-fA-F0-9]{64})\s+/.exec(String(read.stdout ?? ''))?.[1];
      if ((read.status !== 0 || !hash) && !includeUnreadable) return null;
      inputs.push({ name: module.name, path: module.hapPath, sha256: read.status === 0 ? hash?.toLowerCase() ?? '' : '' });
    }
    return inputs;
  } catch { return null; }
}

export function installedHapDigest(inputs: ReturnType<typeof probeInstalledHaps>): string | null {
  return inputs?.length && inputs.every(item => item.sha256) ? crypto.createHash('sha256').update(inputs.map(hap => `${hap.name}:${hap.path}:${hap.sha256}`).sort().join('\n')).digest('hex') : null;
}

export function probeInstalledHapSha256(bundleName: string, device: string | null): string | null {
  return installedHapDigest(probeInstalledHaps(bundleName, device));
}

/** 实际 hap 文件内容 sha256 前 12 hex；文件缺失/读取失败 → null（消费侧保守处理）。 */
export function computeHapBuildFingerprint(hapPath: string | null | undefined): string | null {
  if (typeof hapPath !== 'string' || !hapPath.trim()) return null;
  try {
    if (!fs.existsSync(hapPath)) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(hapPath)).digest('hex').slice(0, 12);
  } catch {
    return null;
  }
}

/** 实际 HAP 文件的完整 SHA256，用于核对候选和执行对象。 */
export function computeHapSha256Full(hapPath: string | null | undefined): string | null {
  if (typeof hapPath !== 'string' || !hapPath.trim()) return null;
  try {
    if (!fs.existsSync(hapPath)) return null;
    return crypto.createHash('sha256').update(fs.readFileSync(hapPath)).digest('hex');
  } catch {
    return null;
  }
}
