import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { deflateSync } from 'node:zlib';
import { physicalProjectPath, sha256, waiting, within } from './simulator.mjs';

// A small built-in 5×7 font keeps the SVG and PNG text identical without an
// installed font or an image-rendering package.
const font = {
  A: '01110 10001 10001 11111 10001 10001 10001',
  B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01111 10000 10000 10000 10000 10000 01111',
  D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01111 10000 10000 10111 10001 10001 01111',
  H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111',
  J: '00111 00010 00010 00010 10010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 11001 10101 10011 10001 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110',
  P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110',
  V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 11011 10001',
  X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100',
  Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10001 10011 10101 11001 10001 01110',
  1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00010 00100 01000 11111',
  3: '11110 00001 00001 01110 00001 00001 11110',
  4: '10010 10010 10010 11111 00010 00010 00010',
  5: '11111 10000 10000 11110 00001 00001 11110',
  6: '01110 10000 10000 11110 10001 10001 01110',
  7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00001 01110',
  '-': '00000 00000 00000 11111 00000 00000 00000',
  '/': '00001 00010 00010 00100 01000 01000 10000',
  '.': '00000 00000 00000 00000 00000 00110 00110',
  ':': '00000 00110 00110 00000 00110 00110 00000',
  '?': '01110 10001 00001 00010 00100 00000 00100',
};

function diagram(steps) {
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 6 || steps.some(label =>
    typeof label !== 'string' || !label.trim() || label.length > 28 || [...label].some(char => char !== ' ' && !Object.hasOwn(font, char)))) {
    throw new Error('需要 2 至 6 个有效的英文步骤标签');
  }
  const scale = 3;
  const margin = 24;
  const boxHeight = 56;
  const gap = 36;
  const boxWidth = Math.max(312, Math.max(...steps.map(label => label.length)) * 6 * scale + 48);
  const width = boxWidth + margin * 2;
  const height = steps.length * boxHeight + (steps.length - 1) * gap + margin * 2;
  const shapes = [];
  const rect = (x, y, w, h, color) => shapes.push({ x, y, w, h, color });
  rect(0, 0, width, height, '#ffffff');
  for (const [index, label] of steps.entries()) {
    const top = margin + index * (boxHeight + gap);
    rect(margin, top, boxWidth, boxHeight, '#244257');
    rect(margin + 2, top + 2, boxWidth - 4, boxHeight - 4, '#e7f0f4');
    const textWidth = (label.length * 6 - 1) * scale;
    const textLeft = Math.floor((width - textWidth) / 2);
    const textTop = top + Math.floor((boxHeight - 7 * scale) / 2);
    for (const [column, char] of [...label].entries()) {
      if (char === ' ') continue;
      for (const [y, row] of font[char].split(' ').entries()) {
        for (const [x, pixel] of [...row].entries()) {
          if (pixel === '1') rect(textLeft + (column * 6 + x) * scale, textTop + y * scale, scale, scale, '#17394d');
        }
      }
    }
    if (index < steps.length - 1) {
      const center = Math.floor(width / 2);
      const start = top + boxHeight + 4;
      rect(center - 1, start, 3, gap - 15, '#244257');
      for (let row = 0; row < 9; row++) rect(center - 8 + row, start + gap - 15 + row, 17 - row * 2, 1, '#244257');
    }
  }
  return { width, height, shapes, title: steps.join(' → ') };
}

function svgBytes({ width, height, shapes, title }) {
  const body = shapes.map(({ x, y, w, h, color }) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`).join('\n');
  // The label alphabet has no XML-special characters.
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges" role="img"><title>${title}</title>\n${body}\n</svg>\n`);
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data = Buffer.alloc(0)) {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length);
  header.write(type, 4, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4), data])));
  return Buffer.concat([header, data, crc]);
}

function pngBytes({ width, height, shapes }) {
  const stride = 1 + width * 3;
  const scanlines = Buffer.alloc(stride * height);
  for (const { x, y, w, h, color } of shapes) {
    const rgb = Buffer.from(color.slice(1), 'hex');
    for (let row = y; row < y + h; row++) {
      for (let column = x; column < x + w; column++) {
        rgb.copy(scanlines, row * stride + 1 + column * 3);
      }
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2; // RGB, one unfiltered scanline per row.
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(scanlines)), pngChunk('IEND')]);
}

export default function renderStory({ project_root: projectRoot, output_root: outputRoot, scratch_dir: scratchDir,
  allowed_writes: allowedWrites, input, output }) {
  try {
    const inputs = Array.isArray(input) ? input : [input];
    const outputs = Array.isArray(output) ? output : [output];
    const formats = outputs.map(file => path.extname(file).toLowerCase());
    if (inputs.length !== 1 || !/\.json$/i.test(inputs[0]) || !outputs.length || new Set(formats).size !== formats.length
      || formats.some(format => !['.svg', '.png'].includes(format))) throw new Error('图源与输出格式无效');

    const root = realpathSync(projectRoot);
    const source = physicalProjectPath(root, inputs[0]);
    if (!lstatSync(source).isFile()) throw new Error('缺少图源文件');
    const scopes = [outputRoot, scratchDir].filter(Boolean).map(ref => physicalProjectPath(root, ref));
    if (!scopes.length) throw new Error('缺少本单输出根');
    const allowed = file => {
      if (!scopes.some(scope => within(scope, file))) return false;
      if (scratchDir && within(physicalProjectPath(root, scratchDir), file)) return true;
      if (allowedWrites === undefined) return true; // Ordinary invocation uses its explicit output root.
      return allowedWrites.some(domain => {
        const granted = physicalProjectPath(root, domain.path);
        const inside = domain.match === 'exact' ? path.relative(granted, file) === '' : domain.match === 'prefix' && within(granted, file);
        return inside && !domain.excludedPrefixes?.some(ref => within(physicalProjectPath(root, ref), file));
      });
    };
    const targets = outputs.map(ref => {
      const file = physicalProjectPath(root, ref);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!allowed(file) || stat && (!stat.isFile() || stat.nlink !== 1)) {
        throw new Error('输出路径在本次范围之外或不是独立文件');
      }
      return file;
    });
    const sourceBytes = readFileSync(source);
    const view = diagram(JSON.parse(sourceBytes.toString('utf8')).steps);
    const files = formats.map(format => format === '.svg' ? svgBytes(view) : pngBytes(view));
    const observations = [`同一实际图源 ${inputs[0]} SHA-256 ${sha256(sourceBytes)}`];
    for (const [index, file] of targets.entries()) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, files[index]);
      observations.push(`${outputs[index]} ${view.width}×${view.height} SHA-256 ${sha256(readFileSync(file))}`);
    }
    return { status: 'success', outputs, observations };
  } catch {
    return waiting('demo_renderer_invalid', '请核对本单独立 JSON 图源、步骤标签及获准的 SVG/PNG 输出位置，再续办渲染。');
  }
}

function command(args) {
  const input = [];
  const output = [];
  let outputRoot;
  for (let i = 0; i < args.length; i += 2) {
    if (!args[i + 1]) throw new Error('缺少路径参数');
    if (args[i] === '--input') input.push(args[i + 1]);
    else if (args[i] === '--output') output.push(args[i + 1]);
    else if (args[i] === '--output-root') outputRoot = args[i + 1];
    else throw new Error('未知参数');
  }
  const sourceRoot = /^(?:(.+)\/)?AR\/story-src\/figures\/[^/]+\.json$/i.exec(input[0]?.replace(/\\/g, '/') ?? '');
  return renderStory({ project_root: process.cwd(), output_root: outputRoot ?? (sourceRoot && (sourceRoot[1] || '.')), input, output });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  let result;
  try { result = command(process.argv.slice(2)); }
  catch { result = waiting('demo_renderer_invalid', '请传入本单的 --input、--output 路径。'); }
  console.log(JSON.stringify(result));
  if (result.status !== 'success') process.exitCode = 1;
}
