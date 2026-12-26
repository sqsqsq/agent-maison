import * as fs from 'node:fs';
import * as path from 'node:path';

export function installFixtureToolchainNode(ide: string): void {
  const directory = path.join(ide, 'tools', 'node');
  if (process.platform === 'win32') {
    fs.mkdirSync(path.dirname(directory), { recursive: true });
    fs.symlinkSync(path.dirname(process.execPath), directory, 'junction');
    return;
  }
  fs.mkdirSync(directory, { recursive: true });
  const executable = path.join(directory, 'node');
  try { fs.linkSync(process.execPath, executable); }
  catch { fs.copyFileSync(process.execPath, executable); }
}
