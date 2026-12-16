'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function stageManagedImageSdk(directory) {
  const write = (name, contents) => {
    const file = path.join(directory, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents, 'utf8');
  };
  const entry = path.join(directory, 'driver.cjs');
  fs.copyFileSync(__filename, entry);
  const declaration = (name, contents) => {
    write('node_modules/' + name + '/package.json', '{"main":"index.cjs"}');
    write('node_modules/' + name + '/index.cjs', contents);
  };
  declaration('@deepseek-ai/dsh-tools', [
    'exports.defineTool = tool => tool;',
    'exports.ToolArgsError = class ToolArgsError extends Error {',
    "  constructor(problems) { super(problems.join(', ')); }",
    '};',
  ].join('\n'));
  declaration('@deepseek-ai/dsh-fs', [
    'exports.FsError = class FsError extends Error {',
    '  constructor(message, code) { super(message); this.code = code; }',
    '};',
  ].join('\n'));
  declaration('@deepseek-ai/dsh-util-ripgrep', "exports.resolveRgPath = () => 'unused-fixture-ripgrep';");
  declaration('@deepseek-ai/dsh-fs-patch', "exports.parsePatch = () => { throw new Error('fixture must not patch'); };");
  declaration('@deepseek-ai/dsh-attachment-local', 'module.exports = {};');
  declaration('sharp', [
    "'use strict';",
    "const assert = require('node:assert/strict');",
    'const encoded = [',
    "  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAsSAAALEgHS3X78AAAADElEQVQImWOQTT8KAAHuAUrHVYCMAAAAAElFTkSuQmCC',",
    "  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAACXBIWXMAAAsSAAALEgHS3X78AAAADElEQVQImWN4t10TAARlAc9XjNaeAAAAAElFTkSuQmCC',",
    '];',
    'module.exports = (bytes, options) => {',
    "  assert.deepEqual(options, { failOn: 'error', limitInputPixels: 1024 });",
    "  assert.equal(bytes.subarray(1, 4).toString('ascii'), 'PNG');",
    '  let oriented = false, left;',
    '  const image = {',
    "    metadata: async () => ({ format: 'png', width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }),",
    '    autoOrient() { oriented = true; return this; },',
    '    extract(region) {',
    '      assert(oriented);',
    '      assert.deepEqual(region, { left: region.left, top: 0, width: 1, height: 1 });',
    '      assert([0, 1].includes(region.left));',
    '      left = region.left;',
    '      return this;',
    '    },',
    '    resize(width, height, options) {',
    "      assert.deepEqual([width, height, options], [1, 1, { fit: 'fill' }]);",
    '      return this;',
    '    },',
    '    png() { assert.notEqual(left, undefined); return this; },',
    '    async toBuffer(options) {',
    '      assert.deepEqual(options, { resolveWithObject: true });',
    "      return { data: Buffer.from(encoded[left], 'base64'), info: { width: 1, height: 1 } };",
    '    },',
    '  };',
    '  return image;',
    '};',
  ].join('\n'));
  return entry;
}

async function run() {
  const [, , framework, mode, source, output] = process.argv;
  const guard = require(path.join(framework, 'agents/deepseek-harness/managed-read-scope.cjs'));
  const tools = new Map(), scopeGuards = [], writes = [];
  const root = fs.realpathSync.native(process.cwd());
  const exec = { agent: { session: { header: { id: 'session-portable-' + mode, cwd: root } } } };
  const stat = target => {
    if (!fs.existsSync(target)) return undefined;
    const bytes = fs.readFileSync(target);
    return { type: 'file', size: bytes.length, version: hash(bytes) };
  };
  let ready;
  const ctx = {
    tools: {
      guard: hook => scopeGuards.push(hook),
      register: tool => tools.set(tool.name, tool),
    },
    fs: {
      async resolve(file) {
        const target = path.resolve(root, file);
        return fs.existsSync(target) ? fs.realpathSync.native(target) : target;
      },
      processPath: target => target,
      stat,
      async readBytes(target, _signal, limit) {
        const bytes = fs.readFileSync(target);
        assert(bytes.length <= limit);
        return bytes;
      },
      async writeBytes(target, bytes, intent, _signal, policy) {
        assert.equal(policy.mode, 'workspace-write');
        assert(Buffer.isBuffer(bytes) && bytes.subarray(1, 4).toString('ascii') === 'PNG');
        if (intent.kind === 'createIfAbsent') fs.writeFileSync(target, bytes, { flag: 'wx' });
        else {
          assert.equal(intent.kind, 'replaceIfVersion');
          assert.equal(intent.version, stat(target)?.version);
          fs.writeFileSync(target, bytes);
        }
        writes.push({ kind: intent.kind, version: intent.version, sha256: hash(bytes) });
        return { version: hash(bytes) };
      },
    },
    sandboxPolicy: { resolve: () => ({ mode: 'workspace-write' }) },
    subprocess: { spawn: () => { throw new Error('fixture must not launch tools'); } },
    spillStore: { root: path.dirname(__filename) },
    get: name => name === 'attachments' ? { imageLimits: { maxImageBytes: 4096, maxImagePixels: 1024, maxImageDimension: 32 } } : undefined,
    on() {},
    emit(name, target, observation, actor) {
      assert.equal(name, 'fs/observed');
      assert.equal(observation.version, stat(target).version);
      assert.equal(actor.agent, exec.agent);
    },
    provide(name, enabled) { if (name === 'maisonManagedReadScope') ready = enabled; },
  };
  await guard.apply(ctx);
  const tool = tools.get('crop_image');
  assert(ready && tool, 'the production managed scope must register crop_image');
  const crop = (left, target = output, ref = source, replaceHash) => {
    const args = { source_path: ref, file_path: target, region: { left, top: 0, width: 1, height: 1 },
      resize: { width: 1, height: 1 }, ...(replaceHash === undefined ? {} : { replace_sha256: replaceHash }) };
    const call = { ...exec, name: tool.name, arguments: args };
    for (const check of scopeGuards) assert.equal(check(call), undefined);
    return tool.execute(args, call);
  };

  if (mode === 'create') {
    await assert.rejects(crop(0, 'outside.png'), /product write domain/u);
    await assert.rejects(crop(0, output, 'doc/material/unsigned.png'), /outside the signed user material/u);
    const result = await crop(0);
    const saved = fs.readFileSync(result.path);
    assert.deepEqual([result.width, result.height, result.sha256], [1, 1, hash(saved)]);
    assert.equal(writes.length, 1);
    assert(!fs.existsSync(path.join(root, 'outside.png')));
    console.log(JSON.stringify({ writes, result }));
  } else if (mode === 'replace') {
    const old = stat(path.resolve(root, output));
    let disclosed;
    await assert.rejects(crop(1), error => {
      disclosed = /current SHA-256 is ([0-9a-f]{64})/u.exec(error.message)?.[1];
      return disclosed === old.version;
    });
    assert.equal(writes.length, 0);
    const result = await crop(1, output, source, disclosed);
    assert.equal(writes[0]?.version, old.version);
    assert.notEqual(result.sha256, disclosed);
    assert.equal(hash(fs.readFileSync(result.path)), result.sha256);
    await assert.rejects(crop(0, output, source, disclosed), error => error.message.includes(result.sha256));
    assert.equal(writes.length, 1);
    console.log(JSON.stringify({ writes, result, priorSha256: disclosed }));
  } else {
    assert.equal(mode, 'stale-source');
    await assert.rejects(crop(0, output.replace(/\.png$/u, '-denied.png')), /signed image.*changed/u);
    assert.equal(writes.length, 0);
    console.log(JSON.stringify({ writes }));
  }
}
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { stageManagedImageSdk };
