import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { physicalProjectPath, sha256 } from './simulator.mjs';

// 正文引用、内嵌图块、图形类别和看图要求的唯一解析。解析、编号检查、制图与归档脚本共用，全部只读签入内容。
export const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function readActualFile(root, ref) {
  const file = physicalProjectPath(root, ref);
  if (!lstatSync(file).isFile()) throw new Error('缺实际文件');
  return readFileSync(file);
}

export function readSignedFile(root, identity) {
  if (!isHash(identity?.sha256)) throw new Error('缺实际文件摘要');
  const bytes = readActualFile(root, identity.path);
  if (sha256(bytes) !== identity.sha256) throw new Error('文件摘要不一致');
  return bytes;
}

export const filePart = ref => ref.split('#', 1)[0];
export const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
export const standaloneReference = target => /^(?:https?:|data:|mailto:|#)/i.test(target);
export const referencePath = target => target.split(/[?#]/, 1)[0];
const blank = span => span.replace(/[^\r\n]/g, ' ');
const lineAt = (body, index) => body.slice(0, index).split('\n').length;
const fence = () => /^ {0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r?\n|$)([\s\S]*?)(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm;

export function replaceFences(text, replace) {
  return text.replace(fence(), (whole, _marker, info, code) => replace(code, info.trim(), whole));
}

/** 去掉代码但保留位置，便于按行定位。 */
function prose(body) {
  return replaceFences(body, (_code, _info, whole) => blank(whole)).replace(/`[^`\r\n]*`/g, blank);
}

function references(text) {
  const links = [];
  const definitions = new Map();
  for (const match of text.matchAll(/^\s*\[([^\]]+)\]:\s*(?:<([^>]+)>|([^\s]+))/gm)) definitions.set(match[1].toLowerCase(), match[2] ?? match[3]);
  const add = (match, destination, image, label) => links.push({ destination, image, label: label.trim(), index: match.index });
  for (const match of text.matchAll(/(!?)\[([^\]]*)\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+[^)]*)?\)/g)) add(match, match[3] ?? match[4], !!match[1], match[2]);
  for (const match of text.matchAll(/(!?)\[([^\]]+)\]\[([^\]]*)\]/g)) {
    const destination = definitions.get((match[3] || match[2]).toLowerCase());
    if (destination) add(match, destination, !!match[1], match[2]);
  }
  for (const match of text.matchAll(/<(img|a)\b[^>]*?\s(?:src|href)\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    add(match, match[2], match[1].toLowerCase() === 'img', /\balt\s*=\s*["']([^"']+)["']/i.exec(match[0])?.[1] ?? '');
  }
  return links;
}

/** 外部地址与同页锚点无需解析，返回 undefined。 */
function resolveReference(document, destination) {
  if (standaloneReference(destination)) return undefined;
  const written = referencePath(destination);
  let local;
  try { local = decodeURIComponent(written); }
  catch { return { target: written, invalid: '引用格式无效' }; }
  if (!local || path.posix.isAbsolute(local) || /^[a-z]:/i.test(local) || local.startsWith('\\')) return { target: written, invalid: '引用不是本单相对资源' };
  const target = path.posix.normalize(path.posix.join(path.posix.dirname(document), local.replace(/\\/g, '/')));
  return target === '..' || target.startsWith('../') ? { target: written, outside: true } : { target };
}

export function describeReferences({ body, document, resources, sources }) {
  const formal = new Map(resources.map(file => [file.path.toLowerCase(), file.path]));
  const readable = sources.map(filePart);
  const resolved = [];
  const findings = [];
  const seen = new Set();
  for (const { destination, image, label, index } of references(prose(body))) {
    const reference = resolveReference(document, destination);
    if (!reference) continue;
    const { target, invalid, outside } = reference;
    const from = `${document}#L${lineAt(body, index)}`;
    const to = !invalid && !outside && (target === document ? document
      : resources.find(file => samePath(file.path, target))?.path ?? (image ? undefined : readable.find(file => samePath(file, target))));
    if (to) {
      resolved.push({ from, to, image, label, formal: formal.has(to.toLowerCase()) });
      continue;
    }
    const key = [image, invalid, target.toLowerCase()].join('\n');
    if (seen.has(key)) continue;
    seen.add(key);
    const use = image ? '嵌图需要已声明的实际正式资源' : '普通链接需要实际正式资源或获准来源';
    findings.push({ kind: 'counterexample',
      problem: invalid ? `正文${invalid}：${destination}（${image ? '嵌图' : '普通链接'}）`
        : `正文引用的实际正式资源缺失或未经声明：${destination}（${outside ? '目标越出项目范围' : `解析为 ${target}`}，${use}）`,
      evidence: invalid || outside ? [from] : [from, target],
      close_condition: `${image ? '嵌图' : '链接'} ${target} 指向本单获准的实际正式资源（须在 resources 列出）${image ? '' : '或已签入来源'}，或从正文移除该引用。` });
  }
  return { references: resolved, findings };
}

export function imageKind(bytes) {
  const prefix = bytes.toString('utf8', 0, Math.min(bytes.length, 4096));
  if (/^\s*(?:(?:<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)\s*)*<svg\b/i.test(prefix)) return 'svg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    || bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    || /^GIF8[79]a/.test(prefix) || prefix.startsWith('RIFF') && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image';
  return undefined;
}

function headingAt(text, index) {
  return [...text.slice(0, index).matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*\s*$/gm)].at(-1)?.[1]?.trim();
}

function diagramType(code) {
  const keyword = /^\s*(?:%%[^\n]*\n\s*)*(flowchart|graph|sequenceDiagram|stateDiagram(?:-v2)?)\b/i.exec(code)?.[1]?.toLowerCase();
  if (!keyword) return undefined;
  return keyword.startsWith('sequence') ? 'sequence' : keyword.startsWith('state') ? 'state' : 'flow';
}

/** 每个内嵌图块给出独立定位，代码示例和文本图不算图形对象。 */
export function inlineFigures(body, document) {
  const text = prose(body).replace(/<!--[\s\S]*?-->/g, blank);
  const mermaids = [...body.matchAll(fence())].filter(match => /^mermaid(?:\s|$)/i.test(match[2].trim()) && match[3].trim());
  return [
    ...mermaids.map((match, index) => ({ index: match.index, kind: 'mermaid', position: index + 1, diagramType: diagramType(match[3]) })),
    ...[...text.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg\s*>/gi)].map((match, index) => ({ index: match.index, kind: 'svg', position: index + 1 })),
  ].sort((a, b) => a.index - b.index).map(({ index, kind, position, diagramType: type }) => {
    const label = headingAt(text, index);
    return { subject: `${document}#${kind}-${position}`, kind, labels: label ? [label] : [], ...(type ? { diagramType: type } : {}) };
  });
}

const quoted = /(?<backticks>`+)[\s\S]*?\k<backticks>|“[^”]*(?:”|$)|‘[^’]*(?:’|$)|「[^」]*(?:」|$)|『[^』]*(?:』|$)|«[^»]*(?:»|$)|＂[^＂]*(?:＂|$)|"(?:\\.|[^"\\\r\n])*(?:"|$)|(?<![A-Za-z])'(?:\\.|[^'\\\r\n])*(?:'|$)/gmu;

/** 只取用户自己的正面表述，去掉代码、引述和引号内文字。 */
function ownWords(message) {
  return replaceFences(message, () => '\n').replace(/^[\x20\t]*(?:>|&gt;).*|^(?: {4}|\t).*/gm, '\n').replace(quoted, '\n');
}

function explicitTargets(clause, figures) {
  const generic = /^(?:流程图|时序图|状态图|图|图示|图形|图表|配图|图片|Mermaid\s*图|SVG\s*图)$/i;
  const named = figures.filter(figure => [figure.subject, ...(figure.subject.includes('#') ? [] : [path.posix.basename(figure.subject)]),
    ...figure.labels.filter(label => /图|diagram|chart/i.test(label) && !generic.test(label))].some(name => name && clause.toLowerCase().includes(name.toLowerCase())));
  if (named.length) return named;
  const types = [
    [/(?:^|[\s，、：:检看查对视验和与及]|所有|每张|本单|的)(?:流程图|flowchart)/i, 'flow', /流程图|flowchart/i],
    [/(?:^|[\s，、：:检看查对视验和与及]|所有|每张|本单|的)(?:时序图|sequence diagram)/i, 'sequence', /时序图|sequence diagram/i],
    [/(?:^|[\s，、：:检看查对视验和与及]|所有|每张|本单|的)(?:状态图|state diagram)/i, 'state', /状态图|state diagram/i],
  ].filter(([pattern]) => pattern.test(clause));
  if (types.length) return figures.filter(figure => types.some(([, type, label]) => figure.diagramType === type || figure.labels.some(value => label.test(value))));
  if (/Mermaid\s*(?:图|diagram|diagrams)/i.test(clause)) return figures.filter(figure => figure.kind === 'mermaid');
  if (/SVG\s*(?:图|diagram|diagrams)/i.test(clause)) return figures.filter(figure => figure.kind === 'svg');
  if (/(?:Story|文稿|正文|稿件)\s*(?:(?:中|里|内|的|所有|全部|各|每张|每幅)\s*)*(?:图示|配图|图形|图表|图片|图)(?![义意])/i.test(clause)
    || /(?:所有|全部|每张|每幅|本单)\s*(?:图示|配图|图形|图表|图片|图)(?![义意])/i.test(clause)
    || /(?:目检|目视(?:检查)?|查看|看|检查|核对|核验)\s*(?:这些|本次|本单)?\s*(?:图示|配图|图形|图表|图片|图)(?![义意])/i.test(clause)
    || /\b(?:Story(?:'s)?\s+(?:all\s+)?|all\s+|each\s+)(?:diagrams?|figures?|images?)\b/i.test(clause)) return figures;
  return [];
}

const visualAspects = [
  ['clipping', /裁切|裁剪|clipping|cropping/i], ['obstruction', /遮挡|重叠|overlap|occlusion/i],
  ['layout', /排版|布局|可读性|readability|layout/i], ['arrows', /箭头落点|arrowheads?/i],
  ['appearance', /视觉(?:呈现|还原|一致)|实际显示|画面呈现|visual (?:appearance|presentation)|rendered appearance/i],
];

function displayDirective(text) {
  const aspects = visualAspects.filter(([, pattern]) => pattern.test(text)).map(([kind]) => kind);
  const sourceOnly = [...text.matchAll(/(?:只+|仅+)(?:需|要)?(?:核|检查|核对|确认)?(?:业务)?图义|(?:source|semantics) only/gi)]
    .some(match => !/(?:不(?:能|可以|可|要|得|应(?:该|当)?|该|是|许|用|需要|必)|并非|无需|(?<!分)别)\s*(?:再\s*)?$|\b(?:not|cannot|can't|don't|do not|must not|should not)\s*$/i.test(text.slice(0, match.index)));
  const negative = /(?:无需|不用|不必|不需要|不要求|取消|撤回|不要)\s*(?:(?:再|实际|额外|单独|做|进行|此前的|之前的|刚才的|上述)\s*)*(?:目检|目视|视觉|查看|看|检查|核对|核验|验证|显示|呈现)|(?:无需|不用|不必|不需要|不要求)\s*对[^，,。]{1,40}(?:目检|目视|视觉检查)|(?:do not|no need to)\s+(?:visually|inspect|view|check)/i.test(text);
  const action = /目检|目视|视觉(?:检查|核对|核验|复核|验收|还原)|visually (?:inspect|check|review)|visual inspection/i.test(text)
    || aspects.length > 0 && /看|查看|检查|核对|核验|验证|确认|inspect|check|review/i.test(text);
  return { aspects, sourceOnly, negative, action };
}

const unrelatedContext = text => !/Story|文稿|稿件|正文/i.test(text) && /真机|应用(?:页面|界面)|页面|界面|\bUI\b|原型图|参考图|截图/i.test(text);

function requestedClauses(message, figures) {
  const clauses = [];
  const shape = text => {
    const intent = displayDirective(text);
    return { instruction: intent.action || intent.sourceOnly || intent.negative,
      target: explicitTargets(text, figures).length > 0, aspect: intent.aspects.length > 0 };
  };
  for (const sentence of ownWords(message).split(/[。！？!?；;\r\n]+|(?=更正[：:]|改为[：:])/u)) {
    // 转折两侧各自保留肯定或否定，前半句否定不能取消随后的看图要求。
    const [first, ...parts] = sentence.split(/[，,]|(?<!不)但(?:是)?|而是|\bbut\b/iu);
    let current = first;
    for (const part of parts) {
      const left = shape(current);
      const right = shape(part);
      // 只合并互补的对象、动作或观察方面，独立分句不合并。
      const continuation = !unrelatedContext(current) && !unrelatedContext(part) && (left.target && !left.instruction && right.instruction && !right.target
        || left.instruction && right.target && !right.instruction
        || left.target && left.instruction && right.aspect && !right.instruction && !right.target
        || !left.instruction && !left.target && right.instruction && /^(?:例如|比如|示例|样例|建议|最好|如果方便|有空|可选)\s*[：:]?\s*$/u.test(current.trim()));
      if (continuation) current += `，${part}`;
      else { clauses.push(current); current = part; }
    }
    clauses.push(current);
  }
  return clauses;
}

/** 按消息先后取当前仍有效的看图要求，保留出处原话。 */
export function displayRequirements(figures, messages) {
  const active = new Map(figures.map(figure => [figure.subject, new Map()]));
  for (const message of messages) {
    for (const clause of requestedClauses(message.text, figures)) {
      const text = clause.trim();
      if (!text || /^(?:例如|比如|示例|样例)/u.test(text) || unrelatedContext(text)) continue;
      if (/(?:建议|最好|可以|如果方便|有空|尽量|可选|optional|suggest)/i.test(text) && !/(?:必须|务必|要求|请|must|required)/i.test(text)) continue;
      const { aspects, sourceOnly, negative, action } = displayDirective(text);
      if (!action && !sourceOnly && !(negative && aspects.length)) continue;
      let subjects = explicitTargets(text, figures);
      const scoped = subjects.length > 0;
      // “不用看裁切”这类更正可以撤回同一请求此前的看图要求。
      if (!subjects.length && (negative || sourceOnly) && !/图|Mermaid|SVG/i.test(text.replace(/图义/g, ''))) {
        subjects = figures.filter(figure => active.get(figure.subject).size > 0);
      }
      for (const { subject } of subjects) {
        const requirements = active.get(subject);
        if (negative || sourceOnly) {
          if (sourceOnly || !aspects.length) requirements.clear();
          else {
            for (const aspect of aspects) requirements.delete(aspect);
            if (!scoped) requirements.delete('display');
          }
        } else for (const aspect of aspects.length ? aspects : ['display']) requirements.set(aspect, `用户消息 ${message.id}：${text}`);
      }
    }
  }
  return new Map([...active].map(([subject, requirements]) => [subject, [...new Set(requirements.values())]]));
}
