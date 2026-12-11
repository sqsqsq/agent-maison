import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseHypiumStdout } from '../../../profiles/hmos-app/harness/hdc-runner';
import { executedUtChecks } from '../../scripts/utils/ut-execution-evidence';
import { createClosureEvidenceIdentity } from '../../scripts/utils/component-closure-evidence';
import { generateScriptReport } from '../../scripts/utils/report-generator';
import { runUnitCases } from '../utils/unit-cases';

export function runAll() {
  return runUnitCases([
    { name: 'native case observations reach exact closure identities and retain the executed checks', run: () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ut-executed-proof-'));
      try {
        const file = 'test/balance.test.ets', name = '[AC-1] restores balance';
        fs.mkdirSync(path.join(root, 'test'));
        fs.writeFileSync(path.join(root, file), `it('${name}', () => {});\n`);
        const raw = `OHOS_REPORT_STATUS: class=Balance\nOHOS_REPORT_STATUS: test=${name}\nOHOS_REPORT_STATUS_CODE: 0\nOHOS_REPORT_RESULT: Tests run: 1, Failure: 0, Error: 0, Pass: 1`;
        const observations = parseHypiumStdout(raw)!.passed_tests!;
        const checks = executedUtChecks(root, [{ path: file, test: name }], observations);
        assert(checks.length === 1 && checks[0].id === name && checks[0].status === 'PASS', JSON.stringify(checks));
        generateScriptReport('', 'ut', 'balance', root, checks);
        assert(checks[0].affected_files?.includes(file) === true, 'actual executed assertions retain their source files');
        assert(Boolean(createClosureEvidenceIdentity(root, 'balance', `${file}#${name}`, ['balance'], 'unit_contract')), 'exact native identity must resolve');
        assert(executedUtChecks(root, [{ path: file, test: name }], []).length === 0, 'aggregate PASS is not a case observation');
        assert(executedUtChecks(root, [{ path: file, test: name }, { path: 'other.test.ets', test: name }], observations).length === 0, 'ambiguous source cannot be guessed');
        assert(executedUtChecks(root, [{ path: '../outside.test.ets', test: name }], observations).length === 0, 'outside source cannot be admitted');
        fs.writeFileSync(path.join(root, file), 'unrelated source');
        assert(executedUtChecks(root, [{ path: file, test: name }], observations).length === 0, 'missing current symbol cannot borrow native evidence');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    } },
  ]);
}
