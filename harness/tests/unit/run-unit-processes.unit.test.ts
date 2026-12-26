import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { mapQueued, runDiscoveredSuite, summarizeCaseTimings, superviseProcess, type CaseTiming } from '../utils/unit-suite-processes';
import { runUnitCasesAsync } from '../utils/unit-cases';

export function runAll() {
  return runUnitCasesAsync([
    { name: 'idle slots take the next discovered task in order', async run() {
      const started: string[] = [];
      let releaseFirst!: () => void;
      const first = new Promise<void>(resolve => { releaseFirst = resolve; });
      const results = await mapQueued(['first', 'second', 'third'], 2, async name => {
        started.push(name);
        if (name === 'first') await first;
        if (name === 'third') releaseFirst();
        return name;
      });
      assert.deepEqual(started, ['first', 'second', 'third']);
      assert.deepEqual(results, started);
    } },
    { name: 'middle root afterEach failure preserves the case and lets the next case run', async run() {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'root-hook-failure-'));
      try {
        const modulePath = path.join(root, 'cleanup.unit.mjs');
        for (const assertionFails of [false, true]) {
          await fs.writeFile(modulePath, `
            import { test, afterEach } from 'node:test';
            test('A', () => {});
            test('B', () => { if (${assertionFails}) throw new Error('B assertion failed'); });
            test('C', () => {});
            afterEach(async ctx => { if (ctx.name === 'B') throw new Error('B cleanup failed'); });
          `);
          const run = await runDiscoveredSuite({ id: 'root hooks', modulePath, kind: 'root' },
            { root, signal: new AbortController().signal }, ['A', 'B', 'C']);
          assert.deepEqual([run.executed, run.passed, run.failed, run.missingResults], [3, 2, 1, 0]);
          assert.equal(run.error, undefined);
          assert.deepEqual(run.rows.map(row => [row.name, row.ok]), [['A', true], ['B', false], ['C', true]]);
          assert.match(run.rows[1].error!, /afterEach: Error: B cleanup failed/);
          assert.equal(run.rows[1].error!.includes('B assertion failed'), assertionFails);
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    } },
    { name: 'timing report retains every case over ten seconds beyond the longest thirty', run() {
      const measured: CaseTiming[] = Array.from({ length: 32 }, (_, index) => ({
        suite: 'suite', name: String(index), elapsedMs: 10_000 + index, outcome: 'completed',
      }));
      const report = summarizeCaseTimings(measured);
      assert.equal(report.slowestCases.length, 30);
      assert.deepEqual(report.slowestCases[0], measured[31]);
      assert.deepEqual(report.slowestCases.at(-1), measured[2]);
      assert.deepEqual(report.additionalCasesOver10s, [measured[1]]);
      assert.deepEqual(report.ranked.at(-1), measured[0]);
      assert.equal(measured[0].elapsedMs, 10_000);
      const ties = [measured[0], { ...measured[0], name: 'tie' }];
      assert.deepEqual(summarizeCaseTimings(ties).ranked, ties);
    } },
    { name: 'external deadline kills synchronous hangs and does not reset at case start', async run() {
      const supervisor = { root: os.tmpdir(), signal: new AbortController().signal };
      await assert.rejects(
        superviseProcess(['-e', "process.send('start'); while (true) {}"], {
          supervisor, limit: 1_500, label: 'Blocked',
          monitor: (_, watchdog) => watchdog.label('Blocked case'),
        }),
        /Blocked case timed out after 1500ms/,
      );
    } },
    { name: 'native root hook cleanup and synchronous callback use the same parent deadline', async run() {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'root-watchdog-'));
      try {
        const supervisor = { root, signal: new AbortController().signal };
        const hang = "writeFileSync(new URL('started', import.meta.url), 'entered'); while (true) {}";
        for (const declaration of [
          `test('blocked', () => { ${hang} });`,
          `test('blocked', () => {}); afterEach(ctx => { if (ctx.name === 'blocked') { ${hang} } });`,
        ]) {
          const modulePath = path.join(root, 'blocked.unit.mjs');
          const started = path.join(root, 'started');
          await fs.rm(started, { force: true });
          await fs.writeFile(modulePath, "import { test, afterEach } from 'node:test'; import { writeFileSync } from 'node:fs'; test('done', () => {});\n" + declaration);
          const run = await runDiscoveredSuite({ id: 'blocked', modulePath, kind: 'root' }, supervisor, ['done', 'blocked'], 1_500);
          assert.equal(await fs.readFile(started, 'utf8'), 'entered');
          assert.equal(run.timedOut, 1);
          assert.equal(run.executed, 1);
          assert.equal(run.missed, 1);
          assert.equal(run.missingResults, 1);
          assert.deepEqual(run.rows, [{ name: 'done', ok: true }]);
          assert.deepEqual(run.caseTimings.map(({ suite, name, outcome }) => [suite, name, outcome]), [
            ['blocked', 'done', 'completed'], ['blocked', 'blocked', 'timed-out'],
          ]);
          assert(run.caseTimings[1].elapsedMs >= 1_500);
          assert.match(run.error!, /blocked.*timed out after 1500ms/);
        }

        const modulePath = path.join(root, 'done.unit.mjs');
        await fs.writeFile(modulePath, "import { test } from 'node:test'; test('done', () => { setTimeout(() => {}, 50); });");
        const settled = await runDiscoveredSuite({ id: 'done', modulePath, kind: 'root' }, supervisor, ['done']);
        assert.equal(settled.error, undefined);
        assert.deepEqual(settled.caseTimings, [{ suite: 'done', name: 'done', elapsedMs: settled.workMs, outcome: 'completed' }]);

        await fs.writeFile(modulePath, "import { test, after } from 'node:test'; test('done', () => {}); test('last', () => {}); after(() => { throw new Error('root teardown failed'); });");
        const teardown = await runDiscoveredSuite({ id: 'done', modulePath, kind: 'root' }, supervisor, ['done', 'last']);
        assert.deepEqual(teardown.rows, [{ name: 'done', ok: true }]);
        assert.match(teardown.error!, /root teardown failed/);
        assert.match(teardown.error!, /missing case results \(interrupted\): last/);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    } },
    { name: 'completed pass and assertion failure survive an async suite timeout', async run() {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'unit-timeout-'));
      try {
        const modulePath = path.join(root, 'suite.cjs');
        await fs.writeFile(modulePath, `
          const { runUnitCasesAsync } = require(${JSON.stringify(path.resolve(__dirname, '../utils/unit-cases.ts'))});
          exports.runAll = () => runUnitCasesAsync([
            { name: 'A', run() {} }, { name: 'B', run() { throw new Error('B assertion'); } },
            { name: 'C', run() { while (true) {} } }, { name: 'D', run() {} }
          ]);
        `);
        const run = await runDiscoveredSuite({ id: 'timeout', modulePath, kind: 'unit' },
          { root, signal: new AbortController().signal }, ['A', 'B', 'C', 'D'], 1_500);
        assert.deepEqual([run.executed, run.passed, run.failed, run.missingResults, run.timedOut], [2, 1, 1, 2, 1]);
        assert.match(run.rows[1].error!, /B assertion/);
        assert.match(run.error!, /C timed out.*\n.*\(interrupted\): C\n.*\(not started\): D/);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    } },
    { name: 'worker exit keeps six reported results and distinguishes legacy boundary-only cases', async run() {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'unit-exit-'));
      try {
        const modulePath = path.join(root, 'suite.cjs');
        const expected = Array.from({ length: 14 }, (_, i) => 'case ' + (i + 1));
        const supervisor = { root, signal: new AbortController().signal };
        const suite = { id: 'exit', modulePath, kind: 'unit' as const };
        for (const common of [true, false]) {
          for (const abandon of [true, false]) {
            if (common && !abandon) continue;
            await fs.writeFile(modulePath, `
              const { runUnitCases, beginUnitCase } = require(${JSON.stringify(path.resolve(__dirname, '../utils/unit-cases.ts'))});
              const cases = ${JSON.stringify(expected)}.map(name => ({ name, run() {
                if (${abandon} && name === 'case 7') process.exit(17);
              }}));
              exports.runAll = ${common} ? () => runUnitCases(cases) : () => cases.flatMap(test => {
                const end = beginUnitCase(test.name);
                if (!end) return [];
                test.run();
                end();
                return [{ name: test.name, ok: true }];
              });
            `);
            const run = await runDiscoveredSuite(suite, supervisor, expected);
            assert.equal(run.executed, abandon ? 6 : 14);
            assert.equal(run.passed, abandon ? common ? 6 : 0 : 14);
            assert.equal(run.missingResults, abandon ? common ? 8 : 14 : 0);
            if (!abandon) { assert.equal(run.error, undefined); continue; }
            assert.match(run.error!, /worker exited with 17/);
            assert.match(run.error!, /\(interrupted\): case 7\n.*\(not started\): case 8/);
            assert.equal(run.error!.includes('(ended without a result): case 1'), !common);
          }
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    } },
    { name: 'late runtime failure revises a case and an unattributed failure blocks suite cleanup', async run() {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'unit-late-failure-'));
      try {
        const modulePath = path.join(root, 'suite.cjs');
        for (const cleanupFails of [false, true]) {
          await fs.writeFile(modulePath, `
            const { runUnitCases } = require(${JSON.stringify(path.resolve(__dirname, '../utils/unit-cases.ts'))});
            const { recordRuntimeTestFailure } = require(${JSON.stringify(path.resolve(__dirname, '../utils/runtime-test-control.ts'))});
            exports.runAll = () => {
              const rows = runUnitCases([{ name: 'A', run() {} }, { name: 'B', run() { throw new Error('B stays failed'); } }]);
              process.env.MAISON_TEST_EVIDENCE_DIR = process.env.TEMP;
              recordRuntimeTestFailure('late runtime error', [], ['A']);
              if (${cleanupFails}) throw new Error('suite teardown failed');
              return rows;
            };
          `);
          const run = await runDiscoveredSuite({ id: 'late', modulePath, kind: 'unit' },
            { root, signal: new AbortController().signal }, ['A', 'B']);
          assert.deepEqual([run.executed, run.passed, run.failed, run.missingResults], [2, 0, 2, 0]);
          assert.match(run.rows[0].error!, /late runtime error/);
          assert.match(run.rows[1].error!, /B stays failed/);
          if (cleanupFails) assert.match(run.error!, /suite teardown failed/);
          else assert.equal(run.error, undefined);
        }
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    } },
  ]);
}
