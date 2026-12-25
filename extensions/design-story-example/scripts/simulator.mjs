import { createHash, randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';

export const waiting = (reason, unlock_condition) => ({ status: 'waiting', reason, unlock_condition });
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

// The extension is distributed independently of the framework, with the same
// canonical JSON representation as harness/scripts/utils/evidence-bytes.ts.
function sortValue(value) {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, sortValue(value[key])]));
  }
  return value;
}

export const stableStringify = value => JSON.stringify(sortValue(value));

export function projectFile(projectRoot, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.split(/[\\/]/).includes('..') || /[:]/.test(relativePath) ||
    path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) throw new Error('需要宿主相对路径');
  return path.join(projectRoot, relativePath);
}

export function within(root, file) {
  const relative = path.relative(root, file);
  return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

export function physicalProjectPath(root, ref) {
  const file = path.resolve(projectFile(root, ref));
  if (!within(root, file)) throw new Error('路径在宿主范围之外');
  let parent = file;
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = path.dirname(parent);
  if (path.relative(parent, realpathSync(parent))) throw new Error('路径经过重新解析');
  return file;
}

export function writeAtomic(file, contents) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, contents, { flag: 'wx' });
    renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function writeJson(file, value) {
  writeAtomic(file, JSON.stringify(value, null, 2) + '\n');
}

export function demoCase(locator) {
  if (!['DEMO-7', 'DEMO-8', 'DEMO-42', 'DEMO-43'].includes(locator)) return undefined;
  const original = readFileSync(new URL(`../fixtures/${locator}.md`, import.meta.url));
  const full = locator === 'DEMO-42';
  return {
    original, full,
    formality: full ? 'formal_requirement' : 'unspecified',
    materials: full ? ['management-console.json', 'interface-platform.json'] : locator === 'DEMO-43' ? ['payment-recovery-interface.json'] : [],
  };
}

export function fixture(name) {
  return readFileSync(new URL('../fixtures/' + name, import.meta.url));
}

export function simulator(projectRoot, locator) {
  const root = path.join(projectRoot, 'doc', 'design-story-example-simulator');
  const controlsFile = path.join(root, 'controls.json');
  const controls = existsSync(controlsFile) ? readJson(controlsFile) : {};
  return {
    root, controls,
    ticket: path.join(root, locator + '.json'),
    lock: path.join(root, locator + '.lock'),
  };
}

export async function simulatedLatency(controls, key) {
  if (Number.isFinite(controls[key]) && controls[key] > 0) await setTimeout(controls[key]);
}

export function claimRemoteTicket(lock) {
  const root = path.dirname(lock);
  const prefix = path.basename(lock) + '.';
  const claim = prefix + process.pid + '.' + randomUUID();
  const file = path.join(root, claim);
  mkdirSync(root, { recursive: true });
  writeFileSync(file, '', { flag: 'wx' });
  const release = () => rmSync(file, { force: true });
  let acquired = false;
  try {
    // Publish intent before looking for another owner. Simultaneous contenders may both back off.
    for (const name of readdirSync(root)) {
      if (name === claim || !name.startsWith(prefix)) continue;
      const match = /^(\d+)\.[a-f0-9-]{36}$/.exec(name.slice(prefix.length));
      if (!match) continue;
      try {
        process.kill(Number(match[1]), 0);
        return undefined;
      } catch (error) {
        if (error.code !== 'ESRCH') return undefined;
        // A unique filename is never reassigned, even if a contender cleans it concurrently.
        rmSync(path.join(root, name), { force: true });
      }
    }
    acquired = true;
    return release;
  } finally {
    if (!acquired) release();
  }
}

export function remoteTicket(file, example, controls) {
  if (existsSync(file)) return readJson(file);
  return controls.target_absent ? { absent: true, revision: 'v0', body: '', attachments: [], write_count: 0 }
    : { revision: 'v1', body: example.original.toString('utf8'), attachments: [], write_count: 0 };
}

export const validRemoteName = name => typeof name === 'string' && name.trim().length > 0
  && !/[\\:\x00-\x1f]/.test(name) && name.split('/').every(part => part && part !== '.' && part !== '..');

export const compareRemoteName = (a, b) => a.remote_name < b.remote_name ? -1 : a.remote_name > b.remote_name ? 1 : 0;

function attachmentIdentities(attachments) {
  if (!Array.isArray(attachments)) throw new Error('演示平台附件集合无效');
  const names = new Set();
  const identities = attachments.map(({ remote_name, content_base64 }) => {
    if (!validRemoteName(remote_name) || names.has(remote_name)
      || typeof content_base64 !== 'string') throw new Error('演示平台附件身份无效');
    const bytes = Buffer.from(content_base64, 'base64');
    if (bytes.toString('base64') !== content_base64) throw new Error('演示平台附件原件无效');
    names.add(remote_name);
    return { remote_name, sha256: sha256(bytes) };
  });
  return identities.sort(compareRemoteName);
}

export function readbackOf(ticket) {
  const document = { sha256: sha256(ticket.body) };
  const attachments = attachmentIdentities(ticket.attachments);
  return { revision: ticket.revision, sha256: sha256(stableStringify([document.sha256, attachments])), document, attachments };
}

/** 平台核实目标不存在时交回 absent。内容为空但已存在的目标仍有版本。 */
export function versionOf(ticket) {
  if (ticket.absent) return { kind: 'absent' };
  const { revision, sha256 } = readbackOf(ticket);
  return { revision, sha256 };
}

export const sameVersion = (a, b) => stableStringify(a) === stableStringify(b);
