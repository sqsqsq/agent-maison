import { lstatSync, readFileSync } from 'node:fs';
import { physicalProjectPath, sha256 } from './simulator.mjs';

export const ruleFile = new URL('../rules/checks.md', import.meta.url);
export const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const validIds = ids => Array.isArray(ids) && ids.every(id => typeof id === 'string' && id.trim() && id.trim() === id
  && !/[\r\n\0]/.test(id)) && new Set(ids).size === ids.length;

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

export function readRule(bytes = readFileSync(ruleFile)) {
  const rule = JSON.parse(/^```json\r?\n([\s\S]*?)\r?\n```$/m.exec(bytes.toString('utf8'))?.[1] ?? '');
  if (typeof rule.check_id !== 'string' || !rule.check_id.trim() || typeof rule.source_kind !== 'string' || !rule.source_kind.trim()
    || typeof rule.source_number_prefix !== 'string' || !/^[A-Z0-9-]+$/.test(rule.source_number_prefix)) {
    throw new Error('正式编号规则无效');
  }
  return rule;
}

const regexLiteral = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function numberedSourceItems(text, prefix) {
  const pattern = new RegExp(`^\\s*-\\s+(${regexLiteral(prefix)}[A-Z0-9_-]+)\\s*[：:]`, 'gm');
  return [...new Set([...text.matchAll(pattern)].map(match => match[1]))];
}

function visibleNumberText(text) {
  const labels = new Set();
  const literalCode = [];
  const labelKey = value => value.trim().replace(/\s+/g, ' ').toLowerCase();
  // Fenced code is displayed literally. Link-shaped examples inside it have
  // no hidden destination or reference label.
  const markdown = text.replace(/<!--[\s\S]*?-->/g, '').replace(
    /^ {0,3}(`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)([\s\S]*?)(?:^ {0,3}\1[`~]*[ \t]*$|(?![\s\S]))/gm,
    (_, _fence, code) => { literalCode.push(code); return '\n'; });
  // A reference definition (including its destination and optional title) is
  // not displayed in the body. Record its label for reference-style links.
  const definitions = /^[ \t]{0,3}\[([^\]\r\n]+)\]:[ \t]*(?:\r?\n[ \t]{0,3})?(?:<[^<>\r\n]+>|[^\s<>]+)(?:[ \t]+(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^\)\r\n]*\)))?[ \t]*(?=\r?$)(?:\r?\n[ \t]{0,3}(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^\)\r\n]*\))[ \t]*(?=\r?$))?/gm;
  const prose = markdown.replace(definitions, (_, label) => {
    labels.add(labelKey(label));
    return '';
  });
  // Preserve displayed labels and literal unresolved references. Handle the
  // usual inline destinations (including one balanced parenthesis) and links
  // whose reference label was actually defined above. A visible inline code
  // span stays literal, while code inside a hidden link title is still removed.
  const display = prose.replace(/(`[^`\r\n]*`)|(!?\[([^\]\r\n]*)\])(?:\[([^\]\r\n]*)\]|\((?:[^()\r\n]|\([^()\r\n]*\))*\))|<a\b(?:[^"'<>]|"[^"]*"|'[^']*')*>|<\/a\s*>/gi,
    (whole, code, visible, caption, reference) => {
      if (code) return whole;
      if (!visible) return '';
      return reference === undefined || labels.has(labelKey(reference || caption)) ? visible : whole;
    });
  return [display, ...literalCode].join('\n');
}

export function coverageResult({ text, documentPath, rulePath, ids, checkId, sourceEvidence = [], noApplicableReason, scopeReason }) {
  const evidence = [...new Set([documentPath, rulePath, ...sourceEvidence])];
  if (!ids.length) {
    if (!noApplicableReason) throw new Error('缺无适用编号的明确依据');
    return { status: 'pass', applicable_acceptance_ids: [], checked: [], evidence_refs: evidence,
      no_applicable_reason: noApplicableReason, findings: [], ...(scopeReason ? { scope_reason: scopeReason } : {}) };
  }
  const visible = visibleNumberText(text);
  const missing = ids.filter(id => !new RegExp(`(?:^|[^A-Za-z0-9_-])${regexLiteral(id)}(?![A-Za-z0-9_-]|[.:][A-Za-z0-9])`).test(visible));
  return { status: missing.length ? 'findings' : 'pass', applicable_acceptance_ids: ids, checked: [checkId], evidence_refs: evidence,
    ...(scopeReason ? { scope_reason: scopeReason } : {}), findings: missing.map(id => ({
      kind: 'counterexample', problem: `末版正文缺正式 ${id}`, evidence, close_condition: `正式正文实际覆盖本次适用 ${id}`,
    })) };
}
