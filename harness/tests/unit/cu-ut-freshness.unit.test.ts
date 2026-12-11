import assert from 'node:assert/strict';
import { fixture as requestFixture } from './request-entry.unit.test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadAuthoritativeEvents, type GoalRunEvent } from '../../scripts/utils/goal-runner-phase';
import { provisionFrameworkUnder } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { runWorkUnitTool, workUnitToolCurrent, workUnitToolDir } from '../../scripts/utils/work-unit-tools';





const testFile = 'src/demo/value.test.cjs';
const sourceFile = 'src/demo/value.js';
const newHelper = 'src/demo/helper.js';

async function withActualUt(run: (f: ReturnType<typeof requestFixture> & {
  events: GoalRunEvent[];
  write(file: string, content: string): void;
  execute(overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>): ReturnType<typeof runWorkUnitTool>;
}) => Promise<void>) {
  const f = requestFixture('ut');
  const events: GoalRunEvent[] = [];
  const native = path.join(f.framework, 'profiles/request-test/harness/providers/native-request.js');
  const config = path.join(f.root, 'framework.config.json');
  const write = (file: string, content: string) => {
    const absolute = path.join(f.root, file);
    fs.mkdirSync(path.dirname(absolute), { recursive: true });
    fs.writeFileSync(absolute, content);
  };
  try {
    fs.writeFileSync(config, JSON.stringify({ ...JSON.parse(fs.readFileSync(config, 'utf8')),
      architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }], module_inner_layers: ['shared'] } }));
    // Keep a physical CLI entry so the installed runner resolves the fixture profile.
    for (const folder of ['harness', 'skills', 'specs', 'docs', 'agents']) fs.unlinkSync(path.join(f.framework, folder));
    fs.rmSync(path.join(f.framework, 'workflows'), { recursive: true, force: true });
    provisionFrameworkUnder(f.root, { linkDependencies: true, inProcessOnly: true });
    fs.appendFileSync(native, [
      '',
      'const run = exports.runRequestTests;',
      'exports.runRequestTests = ctx => {',
      '  const result = run(ctx);',
      "  fs.appendFileSync(path.join(ctx.projectRoot, '.ut-native-calls'), 'run\\n');",
      "  const trigger = path.join(ctx.projectRoot, 'drift-during-test');",
      '  if (fs.existsSync(trigger)) {',
      "    fs.appendFileSync(path.join(ctx.projectRoot, " + JSON.stringify(newHelper) + "), '\\n// changed during actual execution');",
      '    fs.unlinkSync(trigger);',
      '  }',
      '  return result;',
      '};',
    ].join('\n'));
    write(sourceFile, "exports.value = require('./helper.js').value;\n");
    write(newHelper, 'exports.value = 42;\n');
    write(testFile, "const {test}=require('node:test'),assert=require('node:assert/strict');test('value',()=>assert.equal(require('./value.js').value,42));\n");
    const execute = (overrides?: Partial<Parameters<typeof runWorkUnitTool>[0]>) => runWorkUnitTool({
      projectRoot: f.root, frameworkRoot: f.framework, runId: 'actual-ut', feature: 'ledger', runDir: f.root,
      targets: ['src/demo'], allowed: ['ut'], candidate: 'ledger-candidate', tool: { operation: 'ut', test_targets: [testFile] },
      invokeId: 'independent-ut', history: () => events,
      emit(event) { events.push({ ...event, ts: new Date().toISOString() } as GoalRunEvent); },
      ...overrides,
    });
    await run({ ...f, events, write, execute });
  } finally {
    const dependencies = path.join(f.framework, 'harness/node_modules');
    if (fs.lstatSync(dependencies, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(dependencies);
    fs.rmSync(f.root, { recursive: true, force: true });
  }
}

export function runAll() {
  return runUnitCasesAsync([
    { name: 'a scoped module addition runs actual UT and unchanged input reuses exactly that original', run: () => withActualUt(async f => {
      const first = await f.execute();
      assert(first.successful && first.executed, first.detail);
      assert(first.binding?.targets.includes(newHelper), 'the newly used helper must belong to the executed input');
      const original = first.observations?.find(file => file.path.endsWith('/native-test.log'));
      assert(original, first.detail);
      assert.match(fs.readFileSync(path.join(f.root, original.path), 'utf8'), /# pass 1/);
      fs.utimesSync(path.join(f.root, newHelper), 1, 1);
      assert.deepEqual(await f.execute(), first);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 1);
      f.write(newHelper, 'exports.value = 41;\n');
      assert(!workUnitToolCurrent(f.root, f.framework, first));
      const failed = await f.execute();
      assert(failed.executed && failed.conclusive_failure && !failed.successful, failed.detail);
      assert.notEqual(failed.invoke_id, first.invoke_id);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 2);
      fs.appendFileSync(path.join(f.root, testFile), '// test inputs also affect the evidence\n');
      assert(!workUnitToolCurrent(f.root, f.framework, failed), 'changed test inputs cannot inherit historical UT');
    }) },
    { name: 'input drift during actual UT cannot count as a pass and explicit continuation covers stable input', run: () => withActualUt(async f => {
      f.write('drift-during-test', 'trigger the controlled provider once');
      const changed = await f.execute();
      assert(!changed.executed && !changed.successful && !changed.conclusive_failure, changed.detail);
      assert.deepEqual(await f.execute(), changed, 'the same unverified invocation is not blindly retried');
      const current = await f.execute({ retryAfter: new Date(Date.now() + 1).toISOString() });
      assert(current.executed && current.successful, current.detail);
      assert.equal(f.events.filter(event => event.type === 'harness_start').length, 2);
    }) },
    { name: 'an already started UT without a published end cannot launch a duplicate native test', run: () => withActualUt(async f => {
      f.events.push({ type: 'harness_start', phase: 'ut', invoke_id: 'independent-ut', work_unit_evidence_tool: 'ut' });
      const pending = await f.execute();
      assert(pending.pending && !pending.executed, pending.detail);
      assert.equal(f.events.length, 1);
    }) },
    { name: 'a cold restart settles the true UT originals after the coordinator lost its end event', run: () => withActualUt(async f => {
      const ledger = path.join(f.root, 'tool-events.jsonl');
      const history = () => loadAuthoritativeEvents(ledger);
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(ledger, JSON.stringify({ ...event, ts: new Date().toISOString() }) + '\n');
      await assert.rejects(f.execute({ history, emit(event) {
        if (event.type === 'harness_end') throw new Error('coordinator stopped before publishing the end');
        emit(event);
      } }), /coordinator stopped/);
      assert.deepEqual(history().map(event => event.type), ['harness_start', 'agent_process_bound', 'agent_process_settled']);
      const reportDir = workUnitToolDir(f.root, 'ledger', 'actual-ut', 'ut', 'independent-ut');
      const report = path.join(reportDir, 'script-report.json');
      const reportBytes = fs.readFileSync(report);
      const log = path.join(reportDir, 'invocation.log');
      const logBytes = fs.readFileSync(log);
      assert.match(logBytes.toString(), /"verdict"\s*:\s*"PASS"/);
      const recovered = await f.execute({ history, emit });
      assert(recovered.executed && recovered.successful, recovered.detail);
      assert.equal(recovered.invoke_id, 'independent-ut');
      assert.deepEqual(await f.execute({ history, emit }), recovered);
      assert.deepEqual(history().map(event => event.type), ['harness_start', 'agent_process_bound', 'agent_process_settled', 'harness_end']);
      assert.equal(fs.readFileSync(path.join(f.root, '.ut-native-calls'), 'utf8'), 'run\n');
      assert(fs.readFileSync(report).equals(reportBytes));
      assert(fs.readFileSync(log).equals(logBytes));
    }) },
  ]);
}
