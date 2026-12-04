import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';

export const waiting = (reason, unlock_condition) => ({ status: 'waiting', reason, unlock_condition });
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export const readJson = file => JSON.parse(readFileSync(file, 'utf8'));

export function projectFile(projectRoot, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.split(/[\\/]/).includes('..') || /[:]/.test(relativePath) ||
    path.isAbsolute(relativePath) || path.win32.isAbsolute(relativePath)) throw new Error('需要宿主相对路径');
  return path.join(projectRoot, relativePath);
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
  if (locator !== 'DEMO-42' && locator !== 'DEMO-7') return undefined;
  const original = readFileSync(new URL(`../fixtures/${locator}.md`, import.meta.url));
  const full = locator === 'DEMO-42';
  return {
    original, full,
    formality: full ? 'formal_requirement' : 'unspecified',
    materials: full ? ['management-console.json', 'interface-platform.json'] : [],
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

export function remoteTicket(file, example) {
  return existsSync(file) ? readJson(file) : {
    revision: 'v1', body: example.original.toString('utf8'), write_count: 0,
  };
}

export const versionOf = ticket => ({ revision: ticket.revision, sha256: sha256(ticket.body) });
export const sameVersion = (a, b) => a.revision === b.revision && a.sha256 === b.sha256;
