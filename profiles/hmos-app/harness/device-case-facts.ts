import * as fs from 'fs';
import * as path from 'path';
import { readImageDimensions } from '../../../harness/scripts/utils/read-image-evidence';
import type { RequestCheckContext } from '../../../harness/scripts/utils/types';
import { resolveHylyreRuntimeWorkDir, spawnHylyre } from './hylyre-spawn';

export const CASE_FACTS = ['ui-dump.json', 'ui-texts.txt', 'screenshot.png', 'facts.log'];

interface DeviceNode {
  attributes?: { text?: string; bounds?: string; type?: string };
  children?: DeviceNode[];
}

function visibleTexts(root: DeviceNode): string[] {
  if (!root || typeof root !== 'object') return [];
  const attributes = root.attributes;
  const text = typeof attributes?.text === 'string' ? attributes.text.trim() : '';
  const rawBounds = typeof attributes?.bounds === 'string' ? attributes.bounds.trim() : '';
  const bounds = /^\[-?\d+,-?\d+\]\[-?\d+,-?\d+\]$/.test(rawBounds) ? rawBounds : '';
  const type = typeof attributes?.type === 'string' ? attributes.type : '';
  const rows = text ? [`${type}\t${bounds}\t${text}`] : [];
  if (Array.isArray(root.children)) rows.push(...root.children.flatMap(visibleTexts));
  return rows;
}

/** Capture the whole screen immediately after the case, including text from dialogs or other windows. */
export function captureCaseFacts(ctx: RequestCheckContext, reportDir: string, pythonPath: string, device: string | undefined, reused: boolean): string | undefined {
  const [dump, texts, shot, logPath] = CASE_FACTS.map(name => path.join(reportDir, name));
  if (!reused) {
    const { hypiumWorkDir } = resolveHylyreRuntimeWorkDir(ctx.projectRoot, undefined, 'testing', ctx.frameworkRoot, reportDir);
    const options = { pythonPath, hypiumWorkDir, logPath, echoToStdout: false };
    const capture = (command: string, file: string, maxBuffer: number) => {
      const hylyreArgv = [command, '--out', file, ...(device ? ['--device-sn', device] : [])];
      return spawnHylyre({ ...options, hylyreArgv, maxBuffer });
    };
    fs.writeFileSync(logPath, '');
    const tree = capture('dump-ui', dump, 16 * 1024 * 1024);
    const screenshot = capture('screenshot', shot, 8 * 1024 * 1024);
    const image = screenshot.status === 0 ? readImageDimensions(shot) : null;
    if (image?.format !== 'png' || !image.w || !image.h) fs.rmSync(shot, { force: true });
    if (tree.status !== 0) return `${tree.stderr ?? ''}${tree.stdout ?? ''}`.trim().slice(0, 500) || '控件树不可读';
    try {
      const document = JSON.parse(fs.readFileSync(dump, 'utf8')) as { schema_version?: string; tree?: DeviceNode };
      if (document.schema_version !== 'hylyre-hypium-ui-dump-v1' || !document.tree || typeof document.tree !== 'object') return '控件树不可读';
      fs.writeFileSync(texts, visibleTexts(document.tree).join('\n') + '\n');
    } catch { return '控件树不可读'; }
  }
  return fs.existsSync(dump) && fs.existsSync(texts) ? undefined : '缺本用例结束时的控件树原件';
}
