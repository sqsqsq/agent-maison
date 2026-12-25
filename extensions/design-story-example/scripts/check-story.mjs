import { lstatSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { physicalProjectPath, sha256, waiting, within, writeJson } from './simulator.mjs';
import { coverageResult, readRule, ruleFile, validIds } from './check-acceptance-coverage.mjs';
import { readActualFile } from './story-content.mjs';

const same = (root, first, second) => path.relative(path.resolve(root, first), path.resolve(root, second)) === '';
const unavailable = () => waiting('demo_self_check_unavailable', '请从本单原请求核实适用验收编号，提供实际正文及本调用临时报告路径后再自查。');

// Author's optional trial uses the actual request and draft. The coordinator
// separately issues the official validation for the final version.
export default function checkStory({ project_root: projectRoot, request_file: requestFile, document, scratch_dir: scratchDir, acceptance, input, output }) {
  try {
    const root = realpathSync(projectRoot);
    if (!Array.isArray(input) || input.length !== 2 || !input.some(file => same(root, file, requestFile))
      || !input.some(file => same(root, file, document)) || !Array.isArray(output) || output.length !== 1 || !scratchDir) return unavailable();
    const scratch = physicalProjectPath(root, scratchDir);
    const report = physicalProjectPath(root, output[0]);
    const stat = lstatSync(report, { throwIfNoEntry: false });
    if (!within(scratch, report) || path.relative(scratch, report) === '' || !/\.json$/i.test(report)
      || same(root, output[0], requestFile) || same(root, output[0], document)
      || stat && (!stat.isFile() || stat.nlink !== 1)) return unavailable();
    const ids = acceptance?.ids;
    if (!validIds(ids) || acceptance.kind !== (ids.length ? 'bound' : 'none')) return unavailable();
    const documentBytes = readActualFile(root, document);
    const result = coverageResult({ text: documentBytes.toString('utf8'), documentPath: document,
      rulePath: path.relative(root, fileURLToPath(ruleFile)).replace(/\\/g, '/'), ids, checkId: readRule().check_id,
      sourceEvidence: [requestFile], ...(!ids.length ? { noApplicableReason: '本次试查为微型无设计编号。' } : {}) });
    writeJson(report, { kind: 'story-acceptance-self-check', document_sha256: sha256(documentBytes), ...result });
    return { status: 'success', outputs: output, observations: [result.status === 'pass' ? '本次试查未发现编号遗漏' : result.findings.map(item => item.problem).join('；')] };
  } catch { return unavailable(); }
}

/** A plain command asks Maison for the bound scope. The request file's own fields are not a public format. */
function boundAcceptance(root, requestFile) {
  const { status, data } = createRequire(import.meta.url)(path.join(root, 'framework/harness/extension-read.cjs')).read(root, { kind: 'delivery', request_file: requestFile });
  const basis = status === 'ok' ? data.basis : undefined;
  return basis?.kind === 'trivial' ? { kind: 'none', ids: [] } : basis?.acceptance_ids && { kind: 'bound', ids: basis.acceptance_ids };
}

function command(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--request-file', '--document', '--scratch-dir', '--output'].includes(args[i]) || !args[i + 1]) return unavailable();
    values[args[i]] = args[i + 1];
  }
  let acceptance;
  try { acceptance = boundAcceptance(process.cwd(), values['--request-file']); } catch { return unavailable(); }
  return checkStory({ project_root: process.cwd(), acceptance, request_file: values['--request-file'], document: values['--document'],
    scratch_dir: values['--scratch-dir'], input: [values['--request-file'], values['--document']], output: [values['--output']] });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = command(process.argv.slice(2));
  console.log(JSON.stringify(result));
  if (result.status !== 'success') process.exitCode = 1;
}
