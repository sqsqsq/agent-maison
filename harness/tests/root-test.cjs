const nodeTest = require('node:test');
const { syncBuiltinESMExports } = require('node:module');
const { pathToFileURL } = require('node:url');

async function runRootTests(file, discover, boundary) {
  const cases = [];
  const hooks = { before: [], beforeEach: [], afterEach: [], after: [] };
  const original = Object.fromEntries(['test', 'it', 'describe', 'suite', ...Object.keys(hooks)].map(key => [key, nodeTest[key]]));
  function register(name, options, run) {
    if (typeof options === 'function') { run = options; options = undefined; }
    if (typeof name !== 'string' || typeof run !== 'function' || options?.skip || options?.todo || options?.only) {
      throw new Error(`invalid root test registration: ${name}`);
    }
    cases.push({ name, run, options });
  }
  for (const name of ['only', 'skip', 'todo']) {
    register[name] = () => { throw new Error(`root test cannot use ${name}`); };
  }
  nodeTest.test = register;
  nodeTest.it = register;
  nodeTest.describe = nodeTest.suite = () => { throw new Error('declare root test cases at module level'); };
  for (const key of Object.keys(hooks)) nodeTest[key] = (...args) => hooks[key].push(args);
  syncBuiltinESMExports();
  try { await import(pathToFileURL(file).href); }
  finally {
    Object.assign(nodeTest, original);
    syncBuiltinESMExports();
  }
  const names = cases.map(test => test.name);
  const results = new Map();
  if (discover || !names.length) return { names, results: [] };

  const last = names.at(-1);
  let lastCaseHooksFinished = false;
  function fail(name, error) {
    const detail = error instanceof Error ? error.stack ?? error.message : String(error);
    const prior = results.get(name)?.error;
    results.set(name, { name, ok: false, error: prior ? prior + '\n' + detail : detail });
  }
  original.beforeEach(ctx => {
    boundary('start', ctx.name);
  });
  const failedBeforeEach = new Set();
  const failedAfterEach = new Set();
  for (const [key, handlers] of Object.entries(hooks)) {
    const failures = key === 'beforeEach' ? failedBeforeEach : key === 'afterEach' ? failedAfterEach : undefined;
    for (const args of handlers) {
      if (!failures) {
        original[key](...args);
        continue;
      }
      const [hook, options] = args;
      const failed = (ctx, error) => {
        failures.add(ctx.name);
        fail(ctx.name, new Error(`${key}: ${error instanceof Error ? error.stack ?? error.message : String(error)}`));
      };
      if (hook.length >= 2) {
        original[key](function (ctx, done) {
          if (failures.has(ctx.name)) return done();
          try {
            return hook.call(this, ctx, error => {
              if (error) failed(ctx, error);
              done();
            });
          } catch (error) {
            failed(ctx, error);
            done();
          }
        }, options);
      } else {
        original[key](async function (ctx) {
          if (failures.has(ctx.name)) return;
          try { await hook.call(this, ctx); }
          catch (error) { failed(ctx, error); }
        }, options);
      }
    }
  }
  original.afterEach(ctx => {
    if (ctx.name === last) lastCaseHooksFinished = true;
    else boundary('end', ctx.name, results.get(ctx.name));
  });
  let finish;
  const finished = new Promise(resolve => { finish = resolve; });
  original.after(() => {
    if (lastCaseHooksFinished) boundary('end', last, results.get(last));
    finish();
  });
  const runs = cases.map(({ name, options, run }) => original.test(name, { ...options, concurrency: false }, async ctx => {
    ctx.test = () => { throw new Error('declare root test cases at module level'); };
    ctx.skip = () => { throw new Error('root test cannot skip'); };
    ctx.todo = () => { throw new Error('root test cannot be todo'); };
    if (failedBeforeEach.has(name)) return;
    try {
      await run(ctx);
      results.set(name, { name, ok: true });
    } catch (error) {
      fail(name, error);
    }
  }));
  await Promise.all([...runs, finished]);
  return { names, results: [...results.values()] };
}

module.exports = { runRootTests };
