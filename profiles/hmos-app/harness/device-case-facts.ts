import * as fs from 'fs';
import * as path from 'path';
import { createHash } from 'crypto';
import { readImageDimensions } from '../../../harness/scripts/utils/read-image-evidence';
import { spawnHylyre } from './hylyre-spawn';

export const CASE_FACTS = ['ui-dump.json', 'ui-texts.txt', 'screenshot.png', 'facts.log'];

interface DeviceNode {
  attributes?: Record<string, string>;
  children?: DeviceNode[];
}

function readTree(file: string): DeviceNode {
  const document = JSON.parse(fs.readFileSync(file, 'utf8')) as { schema_version?: string; tree?: DeviceNode };
  if (document.schema_version !== 'hylyre-hypium-ui-dump-v1' || !document.tree || typeof document.tree !== 'object') {
    throw new Error('控件树不可读');
  }
  return document.tree;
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

function treeCaptureGap(run: ReturnType<typeof spawnHylyre>): string {
  const reported = run.stderr?.match(/^case facts tree error: (.*)$/mu)?.[1]?.trim();
  if (reported) return reported.slice(0, 500);
  const code = (run.error as NodeJS.ErrnoException | undefined)?.code;
  if (typeof code === 'string' && /^[A-Z0-9_]+$/u.test(code)) return `采集进程错误：${code}`;
  // A Python import/startup failure may precede the wrapper's own tree diagnostic.
  // Keep only the actual exception type or missing module, never the raw traceback.
  const last = run.stderr?.trimEnd().split(/\r?\n/u).at(-1) ?? '';
  const missing = /^ModuleNotFoundError: No module named ['"]([A-Za-z_][A-Za-z0-9_.]{0,99})['"]$/u.exec(last)?.[1];
  if (missing) return `ModuleNotFoundError: No module named '${missing}'`;
  const exception = /^((?:[A-Za-z_][A-Za-z0-9_.]*)?(?:Error|Exception))(?::|$)/u.exec(last)?.[1];
  return exception?.slice(0, 500) || '控件树不可读';
}

/** Keep whole-screen originals. Comparison below scopes the tree to the app. */
export function captureCaseFacts(hypiumWorkDir: string, reportDir: string, pythonPath: string, device: string | undefined, reused: boolean,
  prefix = ''): string | undefined {
  const [dump, texts, shot, logPath] = CASE_FACTS.map(name => path.join(reportDir, prefix + name));
  if (!reused) {
    for (const file of [dump, texts, shot]) fs.rmSync(file, { force: true });
    fs.writeFileSync(logPath, '');
    const run = spawnHylyre({ pythonPath, hypiumWorkDir, logPath, echoToStdout: false,
      pythonScriptPath: path.join(__dirname, 'capture-case-facts.py'), maxBuffer: 24 * 1024 * 1024,
      hylyreArgv: ['--dump-out', dump, '--screenshot-out', shot, ...(device ? ['--device-sn', device] : [])] });
    const status = run.error || run.signal ? null : run.status;
    const image = status === 0 || status === 1 ? readImageDimensions(shot) : null;
    if (image?.format !== 'png' || !image.w || !image.h) fs.rmSync(shot, { force: true });
    if (status !== 0 && status !== 2) {
      fs.rmSync(dump, { force: true });
      return treeCaptureGap(run);
    }
    try {
      fs.writeFileSync(texts, visibleTexts(readTree(dump)).join('\n') + '\n');
    } catch {
      fs.rmSync(dump, { force: true });
      fs.rmSync(texts, { force: true });
      return '控件树不可读';
    }
  }
  return fs.existsSync(dump) && fs.existsSync(texts) ? undefined : '缺本次屏幕的控件树原件';
}

const comparedAttributes = ['type', 'text', 'checked', 'selected', 'enabled', 'visible', 'clickable', 'focused', 'description', 'bounds'];
const limit = 12;
const display = (text: string) => JSON.stringify(text.slice(0, 100));
const unavailable = '缺可比较的控件树原件';
const differentStructure = '控件树结构变化较大，无法可靠逐项对比';

function hasBundleName(node: DeviceNode): boolean {
  return !!node.attributes?.bundleName || !!node.children?.some(hasBundleName);
}

function appNodes(tree: DeviceNode, bundle: string) {
  const nodes = new Map<string, Record<string, string>>();
  const identities = new Map<string, number>();
  const pages = new Set<string>();
  let windows = 0;
  const visit = (node: DeviceNode, inheritedBundle: string, address: string) => {
    const attributes = node.attributes ?? {};
    const scope = attributes.bundleName || inheritedBundle;
    if (scope === bundle) {
      if (inheritedBundle !== bundle) address = `window-${++windows}`;
      const identity = attributes.id || attributes.key || `${attributes.type || 'node'}@${address}`;
      const occurrence = (identities.get(identity) ?? 0) + 1;
      identities.set(identity, occurrence);
      nodes.set(occurrence === 1 ? identity : `${identity} (${occurrence})`, attributes);
      if (attributes.pagePath) pages.add(attributes.pagePath);
    }
    node.children?.forEach((child, index) => visit(child, scope, `${address}/${index}`));
  };
  const labelled = hasBundleName(tree);
  // Hypium.UiTree can omit bundle names. In its window wrapper, app roots and system WindowScene nodes are siblings.
  const roots = !labelled && !tree.attributes?.type && tree.children?.some(node => node.attributes?.type === 'WindowScene')
    ? tree.children.filter(node => node.attributes?.type === 'root') : [tree];
  for (const [index, root] of roots.entries()) visit(root, labelled ? '' : bundle, `/${index}`);
  return { nodes, pages };
}

/** A comparable application tree, excluding platform bars and timestamps. No visual equality is inferred. */
export function comparableCaseScreen(reportDir: string, bundle: string, prefix = ''): string | undefined {
  try {
    const { nodes, pages } = appNodes(readTree(path.join(reportDir, prefix + 'ui-dump.json')), bundle);
    // A window/root alone (e.g. a canvas) exposes no reliable application controls.
    const opaque = /^(?:root|screen|WindowScene|Canvas|XComponent|Web(?:View)?|Column|Row|Stack|Flex)$/iu;
    if (![...nodes.values()].some(node => node.text || node.description
      || !opaque.test(node.type ?? '') && !!(node.id || node.key || ['checked', 'selected', 'clickable', 'checkable'].some(key => node[key] === 'true')))) return;
    return createHash('sha256').update(JSON.stringify([[...pages], [...nodes].map(([key, node]) =>
      [key, comparedAttributes.map(field => node[field] ?? null)])])).digest('hex');
  } catch { return; }
}

export function observationScreenPreview(reportDir: string, bundle: string, prefix = ''): string[] {
  try {
    const { nodes } = appNodes(readTree(path.join(reportDir, prefix + 'ui-dump.json')), bundle);
    const visible = [...nodes.values()].filter(node => node.visible !== 'false' && !!(node.text || node.description));
    return [...visible.slice(0, 16).map(node => `${(node.id || node.key || node.type || '').slice(0, 80)} ${String(node.text || node.description).slice(0, 100)}`),
      ...(visible.length > 16 ? ['其余可见文字见控件树'] : [])];
  } catch { return []; }
}

export function compareCaseScreens(reportDir: string, bundle: string) {
  let screenshotIdentical: boolean | null = null;
  try {
    screenshotIdentical = fs.readFileSync(path.join(reportDir, 'before-screenshot.png'))
      .equals(fs.readFileSync(path.join(reportDir, 'screenshot.png')));
  } catch { /* A missing screenshot cannot establish equality. */ }
  try {
    const before = appNodes(readTree(path.join(reportDir, 'before-ui-dump.json')), bundle);
    const after = appNodes(readTree(path.join(reportDir, 'ui-dump.json')), bundle);
    if (!before.nodes.size || !after.nodes.size) return { changes: [unavailable], screenshot_identical: screenshotIdentical };
    if (before.pages.size && after.pages.size && (before.pages.size !== after.pages.size
      || [...before.pages].some(page => !after.pages.has(page)))) {
      return { changes: ['控件树报告的页面路径不同，未逐项对比控件'], screenshot_identical: screenshotIdentical };
    }
    const removed = [...before.nodes.keys()].filter(key => !after.nodes.has(key));
    const added = [...after.nodes.keys()].filter(key => !before.nodes.has(key));
    const common = before.nodes.size - removed.length;
    if (added.length + removed.length > common) {
      return { changes: [differentStructure], screenshot_identical: screenshotIdentical };
    }
    const changes = [...before.nodes].flatMap(([key, previous]) => {
      const next = after.nodes.get(key);
      if (!next) return [];
      const changed = comparedAttributes.filter(field => previous[field] !== next[field]);
      return changed.length ? [`${display(key)}：${changed.map(field => `${field} ${display(previous[field] ?? '')} → ${display(next[field] ?? '')}`).join('；')}`] : [];
    });
    changes.push(...added.map(key => `新增 ${display(key)} ${display(after.nodes.get(key)?.text ?? '')}`),
      ...removed.map(key => `移除 ${display(key)} ${display(before.nodes.get(key)?.text ?? '')}`));
    if (changes.length > limit && changes.length > common / 2) return { changes: [differentStructure], screenshot_identical: screenshotIdentical };
    return { changes: changes.length ? changes.slice(0, limit) : ['已比较的控件树属性无变化'], screenshot_identical: screenshotIdentical };
  } catch { return { changes: [unavailable], screenshot_identical: screenshotIdentical }; }
}
