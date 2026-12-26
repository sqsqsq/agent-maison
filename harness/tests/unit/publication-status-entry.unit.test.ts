import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { runComponentBlueprintCli } from '../../scripts/check-component-blueprint';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { withFixture, write } from './story-publication-originals.unit.test';

const publication = require('../../scripts/utils/design-publication') as typeof import('../../scripts/utils/design-publication');
const storyTool = require('../../scripts/utils/story-local-tool') as typeof import('../../scripts/utils/story-local-tool');

async function cli(args: string[]) {
  const oldLog = console.log, oldError = console.error, oldExit = process.exitCode;
  const output: string[] = [], errors: string[] = [];
  try {
    console.log = (...values: unknown[]) => { output.push(values.join(' ')); };
    console.error = (...values: unknown[]) => { errors.push(values.join(' ')); };
    await runComponentBlueprintCli(args);
    return { code: process.exitCode, output, errors };
  } finally { console.log = oldLog; console.error = oldError; process.exitCode = oldExit; }
}

function fingerprint(root: string, dir = root): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const file = path.join(dir, entry.name);
    const rel = path.relative(root, file).replace(/\\/g, '/');
    return entry.isDirectory() ? [`directory:${rel}`, ...fingerprint(root, file)]
      : [`file:${rel}:${createHash('sha256').update(fs.readFileSync(file)).digest('hex')}`];
  });
}

async function readOnly(run: () => Promise<void>) {
  const native = require('node:fs') as Record<string, unknown>;
  const changes = ['writeFileSync', 'appendFileSync', 'mkdirSync', 'rmSync', 'unlinkSync', 'renameSync', 'copyFileSync',
    'writeFile', 'appendFile', 'mkdir', 'rm', 'unlink', 'rename', 'copyFile'];
  const original = new Map(changes.map(name => [name, native[name]]));
  const attempts: string[] = [];
  const open = native.openSync as typeof fs.openSync;
  const denied = (name: string) => { attempts.push(name); throw new Error(`只读查询试图执行 ${name}`); };
  try {
    for (const name of changes) native[name] = () => denied(name);
    native.openSync = (file: fs.PathLike, flags: string | number, mode?: fs.Mode) => {
      const writing = typeof flags === 'number' ? Boolean(flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_APPEND))
        : /[wa+]/.test(flags);
      if (writing) return denied('openSync');
      return open(file, flags, mode);
    };
    await run();
  } finally {
    for (const [name, method] of original) native[name] = method;
    native.openSync = open;
  }
  assert.deepEqual(attempts, [], 'even an attempted or later-rolled-back write is a regression');
}

function failure(result: Awaited<ReturnType<typeof cli>>, expected: RegExp) {
  assert.equal(result.code, 1, JSON.stringify(result));
  assert.deepEqual(result.errors, []);
  assert.equal(result.output.length, 1, JSON.stringify(result));
  const payload = JSON.parse(result.output[0]);
  assert.equal(payload.status, 'FAIL');
  assert.equal(payload.publication, undefined);
  assert(Array.isArray(payload.issues) && payload.issues.length > 0);
  assert.equal(payload.issues[0].severity, 'BLOCKER');
  assert.match(payload.issues[0].message, expected);
}

const cases = [
  {
    name: 'status mode rejects ambiguous options and tool, delivery or preparation mixtures before dispatch in either argument order',
    run: () => withFixture({ none: true }, async f => {
      const root = f.root, request = f.request.requestFile;
      const base = ['--project-root', root, '--framework-root', f.request.frameworkRoot, '--json'];
      const own = ['--publication-status', '--request-file', request];
      const read = publication.readPublicationStatus, tool = storyTool.runStoryToolCli;
      let calls = 0;
      const unexpected = () => { calls++; throw new Error('invalid CLI must not dispatch'); };
      const before = fingerprint(root);
      try {
        Object.assign(publication, { readPublicationStatus: unexpected });
        Object.assign(storyTool, { runStoryToolCli: unexpected });
        await readOnly(async () => {
          failure(await cli([...base, '--publication-status']), /request-file/);
          failure(await cli([...base, '--publication-status', '--request-file']), /单个非空参数/);
          failure(await cli([...base, ...own, '--request-file', request]), /单个非空参数/);
          failure(await cli([...base, ...own, '--blueprint', f.request.blueprintId, '--blueprint', 'other']), /单个非空参数/);
          for (const conflict of [['--prepare-source'], ['--prepare-design'], ['--design-knowledge'], ['--write-review'],
            ['--deliver-publication'], ['--deliver-publication=false'], ['--publication-before-construction'], ['--publication-response', '{}'],
            ['--external-source', 'x:y'], ['--design-intent', '{}'], ['--material-source', 'x'], ['--ux-source', 'x'], ['--skip-extension-action', 'x:y'],
            ['--materialization', 'x'], ['--projection', 'x'], ['--feedback', 'x'], ['--ref', '{}'], ['--report-dir', 'x'], ['--target', 'x'],
            ['--requirement-source', 'x'], ['--session-ref', 'x'], ['--adapter', 'claude'], ['--questioning-output', 'x'],
            ['--story-tool', 'binding', '--tool-input', '{}'], ['--unrecognized'], ['--json.foo', 'bad'], ['--no-deliver-publication'], ['--', 'positional'], ['positional']]) {
            failure(await cli([...base, ...own, ...conflict]), /独立只读查询/);
            failure(await cli([...conflict, ...base, ...own]), /独立只读查询/);
          }
          failure(await cli([...base, '--publication-status=false', '--request-file', request, '--story-tool']), /独立只读查询/);
          failure(await cli([...base, '--no-publication-status', '--request-file', request, '--story-tool']), /独立只读查询/);
        });
      } finally {
        Object.assign(publication, { readPublicationStatus: read });
        Object.assign(storyTool, { runStoryToolCli: tool });
      }
      assert.equal(calls, 0);
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'NODE_USE_ENV_PROXY'));
      const actual = f.cliWithEnv(env, '--story-tool', 'binding', '--tool-input', '{}', '--publication-status');
      assert.equal(actual.status, 1, actual.stderr || actual.stdout);
      assert.equal(actual.stderr.trim(), '');
      failure({ code: actual.status, output: [actual.stdout], errors: [] }, /独立只读查询/);
      assert.deepEqual(fingerprint(root), before);
    }),
  },
  {
    name: 'status entry rejects missing, out-of-project, adjacent, malformed and conflicting original request subjects before reading publication',
    run: () => withFixture({ none: true }, async f => {
      const root = f.root, requestFile = f.request.requestFile;
      const original = JSON.parse(fs.readFileSync(path.join(root, requestFile), 'utf8'));
      const fixtureFile = (name: string, value: unknown) => {
        const file = `doc/status-negative/${name}/request.json`;
        write(root, file, JSON.stringify(value));
        return file;
      };
      const adjacent = path.posix.join(path.posix.dirname(requestFile), 'copy.json');
      write(root, adjacent, JSON.stringify(original));
      const phase = fixtureFile('wrong-phase', { ...original, phase: 'ut' });
      const schema = fixtureFile('wrong-schema', { ...original, schema_version: 'unknown' });
      const badJson = 'doc/status-negative/bad-json/request.json';
      write(root, badJson, '{not valid JSON');
      const noId = fixtureFile('no-id', { ...original, blueprint: undefined, design_target: undefined });
      const invalidBinding = fixtureFile('binding', { ...original, blueprint: { ref: null } });
      const badTarget = fixtureFile('target', { ...original, blueprint: undefined, design_target: 'doc/unrelated.yml' });
      const conflict = fixtureFile('conflict', { ...original, blueprint: { ref: { artifact: 'component-blueprint@1', blueprint_id: 'other',
        component_id: 'other', revision: 1, source_fingerprint: `sha256:${'a'.repeat(64)}`, artifact_sha256: `sha256:${'b'.repeat(64)}`,
        target: { kind: 'blueprint', id: 'other' } }, acceptance_ids: [] } });
      const intent = fixtureFile('wrong-intent', { ...original, intake_context: { ...original.intake_context,
        design_intent: { ...original.intake_context.design_intent, blueprint_id: 'other' } } });
      const wrongGoal = fixtureFile('wrong-goal', { ...original, origin_request: 'doc/status-negative/non-goal/request.json' });
      write(root, 'doc/status-negative/non-goal/request.json', JSON.stringify(original));
      const base = ['--publication-status', '--project-root', root, '--framework-root', f.request.frameworkRoot, '--json'];
      const before = fingerprint(root);
      const read = publication.readPublicationStatus;
      let calls = 0;
      try {
        Object.assign(publication, { readPublicationStatus: () => { calls++; throw new Error('invalid request must not read publication'); } });
        await readOnly(async () => {
          const check = async (file: string, expected: RegExp) => failure(await cli([...base, '--request-file', file]), expected);
          await check('absent/request.json', /无法读取/);
          await check('../outside/request.json', /不得包含/);
          await check(path.join(root, requestFile), /相对/);
          await check(adjacent, /真实原/);
          await check(phase, /不是本项目原 component-design/);
          await check(schema, /不是本项目原 component-design/);
          await check(badJson, /JSON 损坏/);
          await check(noId, /无法确定主体/);
          await check(invalidBinding, /ref 必须是对象/);
          await check(badTarget, /canonical 蓝图/);
          await check(conflict, /蓝图绑定与 design_target 不一致/);
          await check(intent, /已受理意图与蓝图主体不一致/);
          await check(wrongGoal, /Goal|goal|run_id|manifest|无法读取/i);
          failure(await cli([...base, '--request-file', requestFile, '--blueprint', 'other']), /主体不一致/);
        });
      } finally { Object.assign(publication, { readPublicationStatus: read }); }
      assert.equal(calls, 0);
      assert.deepEqual(fingerprint(root), before);
    }),
  },
  {
    name: 'an actual original request with no publication duty gives a human-readable and JSON answer; an invented request cannot borrow its result',
    run: () => withFixture({ none: true }, async f => {
      const root = f.root, requestFile = f.request.requestFile;
      const base = ['--publication-status', '--project-root', root, '--framework-root', f.request.frameworkRoot];
      const request = JSON.parse(fs.readFileSync(path.join(root, requestFile), 'utf8'));
      const fake = 'doc/status-negative/invented/request.json';
      write(root, fake, JSON.stringify({ schema_version: '1.0', phase: 'component-design', requested_result: '未受理的自造请求',
        targets: { files: [], tests: [] }, baseline: { head: 'WORKTREE' }, inputs: {}, allowed_test_writes: [], design_target: request.design_target }));
      const copied = 'doc/status-negative/copied/request.json';
      write(root, copied, JSON.stringify(request));
      const before = fingerprint(root);
      await readOnly(async () => {
        const result = await cli([...base, '--request-file', requestFile, '--json']);
        assert.equal(result.code, 0, JSON.stringify(result));
        assert.deepEqual(result.errors, []);
        assert.equal(result.output.length, 1);
        const parsed = JSON.parse(result.output[0]);
        assert.equal(parsed.status, 'OK');
        assert.equal(parsed.request_file, requestFile);
        assert.equal(parsed.blueprint_id, f.request.blueprintId);
        assert.equal(parsed.publication.required, false);
        assert.equal(parsed.publication.complete, true);
        assert.equal(parsed.publication.review.current, false);
        const human = await cli([...base, '--request-file', requestFile, '--blueprint', f.request.blueprintId]);
        assert.equal(human.code, 0, JSON.stringify(human));
        assert.deepEqual(human.errors, []);
        assert.match(human.output.join('\n'), /成文义务：无/);
        assert.match(human.output.join('\n'), /当前稿件是否适用独审通过结论：否/);
        const invented = await cli([...base, '--request-file', fake, '--json']);
        failure(invented, /原设计请求|原请求|原生|受理|来源|义务/);
        failure(await cli([...base, '--request-file', copied, '--json']), /原设计请求|原请求|原生|受理|来源|义务|错单/);
        const humanFailure = await cli([...base, '--request-file', requestFile, '--blueprint', 'other']);
        assert.equal(humanFailure.code, 1);
        assert.deepEqual(humanFailure.output, []);
        assert.match(humanFailure.errors.join('\n'), /主体不一致/);
      });
      assert.deepEqual(fingerprint(root), before);
    }),
  },
];

export function runAll() { return runUnitCasesAsync(cases); }
