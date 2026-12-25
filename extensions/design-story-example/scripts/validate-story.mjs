import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256, waiting } from './simulator.mjs';
import { coverageResult, numberedSourceItems, readRule, ruleFile, validIds } from './check-acceptance-coverage.mjs';
import { isHash, readActualFile, readSignedFile } from './story-content.mjs';

const scopeUnresolved = () => waiting('demo_validation_scope_unresolved', '请核对原请求当前正式适用编号，或提供当前完整的适用原件和范围依据后继续本单。');
const inputUnavailable = () => waiting('demo_validation_input_unavailable', '请核对本次签发的实际正文、规则、检查实现及必要原件摘要后续办。');

function signedRule(root, identities) {
  const files = [ruleFile, ...['check-acceptance-coverage.mjs', 'story-content.mjs', 'simulator.mjs'].map(name => new URL(name, import.meta.url))];
  if (!Array.isArray(identities)) throw new Error('缺正式校验依赖');
  const rows = files.map(file => {
    const relativePath = path.relative(root, fileURLToPath(file)).replace(/\\/g, '/');
    const row = identities.find(item => item.path === relativePath);
    return { path: relativePath, bytes: readSignedFile(root, row) };
  });
  return { rule: readRule(rows[0].bytes), path: rows[0].path };
}

function sourceScope(root, input, rule) {
  const originals = Array.isArray(input.current_scope_items) ? input.current_scope_items.filter(item =>
    item.kind === 'requirement' && item.provenance?.source_kind === rule.source_kind) : [];
  if (originals.length !== 1) return undefined;
  const item = originals[0];
  if (typeof item.source_ref !== 'string' || !item.source_ref || item.source_ref.includes('#')) return undefined;
  const source = Array.isArray(input.sources) && input.sources.find(row => row.path === item.source_ref);
  if (!source) return undefined;
  const bytes = readSignedFile(root, source);
  if (item.source_sha256 !== 'sha256:' + sha256(bytes)) return undefined;
  const ids = numberedSourceItems(bytes.toString('utf8'), rule.source_number_prefix);
  if (!ids.length) return undefined; // No explicit source numbers does not establish that a full-design scope has no obligations.
  if (input.acceptance.ids.length && (input.acceptance.ids.length !== ids.length || input.acceptance.ids.some(id => !ids.includes(id)))) return undefined;
  return { ids, sourceEvidence: [source.path], scopeReason: `按当前正式物化项 ${item.item_id} 的原件 ${source.path} 中显式编号行确定适用范围。` };
}

export default function validateStory(input) {
  try {
    if (input.plugin_id !== 'design-story-example' || !isHash(input.scope_sha256) || !isHash(input.basis?.sha256)
      || !['trivial', 'compact', 'full', 'sources'].includes(input.basis.kind) || !validIds(input.acceptance?.ids) || !input.request_file) return inputUnavailable();
    const root = realpathSync(input.project_root);
    const signed = signedRule(root, input.validation_inputs);
    const document = readSignedFile(root, input.document);
    let scope;
    if (input.acceptance.kind === 'none' && input.basis.kind === 'trivial' && !input.acceptance.ids.length) {
      readActualFile(root, input.request_file);
      scope = { ids: [], sourceEvidence: [input.request_file], noApplicableReason: '本次微型请求无正式设计编号，本规则只检查正式适用编号。' };
    } else if (input.acceptance.kind === 'bound' && input.basis.kind !== 'trivial' && input.acceptance.ids.length) {
      scope = { ids: input.acceptance.ids };
    } else if (input.acceptance.kind === 'from_sources' && input.basis.kind !== 'trivial') {
      scope = sourceScope(root, input, signed.rule);
    }
    if (!scope) return scopeUnresolved();
    return { status: 'success', scope_sha256: input.scope_sha256, validation: coverageResult({
      ...scope, text: document.toString('utf8'), documentPath: input.document.path, rulePath: signed.path, checkId: signed.rule.check_id,
    }) };
  } catch {
    return inputUnavailable();
  }
}
