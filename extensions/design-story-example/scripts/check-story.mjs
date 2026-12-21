import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { physicalProjectPath, sha256, waiting, within, writeJson } from './simulator.mjs';
import { coverageResult, readActualFile, readRule, ruleFile, validIds } from './check-acceptance-coverage.mjs';

const same = (root, first, second) => path.relative(path.resolve(root, first), path.resolve(root, second)) === '';
const unavailable = () => waiting('demo_self_check_unavailable', '请从本单原请求核实适用验收编号，提供实际正文及本调用临时报告路径后再自查。');

// Author's optional trial uses the actual request and draft. The coordinator
// separately issues the official validation for the final version.
export default function checkStory({ project_root: projectRoot, request_file: requestFile, document, scratch_dir: scratchDir, input, output }) {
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
    const request = JSON.parse(readActualFile(root, requestFile).toString('utf8'));
    const selected = request.intake_context?.policy?.selected;
    const ids = selected === 'trivial' ? [] : request.blueprint?.acceptance_ids;
    if (!validIds(ids) || !ids.length && selected !== 'trivial') return unavailable();
    const documentBytes = readActualFile(root, document);
    const result = coverageResult({ text: documentBytes.toString('utf8'), documentPath: document,
      rulePath: path.relative(root, fileURLToPath(ruleFile)).replace(/\\/g, '/'), ids, checkId: readRule().check_id,
      sourceEvidence: [requestFile], ...(!ids.length ? { noApplicableReason: '本次试查为微型无设计编号。' } : {}) });
    writeJson(report, { kind: 'story-acceptance-self-check', document_sha256: sha256(documentBytes), ...result });
    return { status: 'success', outputs: output, observations: [result.status === 'pass' ? '本次试查未发现编号遗漏' : result.findings.map(item => item.problem).join('；')] };
  } catch { return unavailable(); }
}

function command(args) {
  const values = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--request-file', '--document', '--scratch-dir', '--output'].includes(args[i]) || !args[i + 1]) return unavailable();
    values[args[i]] = args[i + 1];
  }
  return checkStory({ project_root: process.cwd(), request_file: values['--request-file'], document: values['--document'],
    scratch_dir: values['--scratch-dir'], input: [values['--request-file'], values['--document']], output: [values['--output']] });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const result = command(process.argv.slice(2));
  console.log(JSON.stringify(result));
  if (result.status !== 'success') process.exitCode = 1;
}
