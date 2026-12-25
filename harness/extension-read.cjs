'use strict';
// Public read-only entry for installed extensions. It resolves only this package's own dependencies.
const path = require('node:path');

let query;
function load() {
  // ts-node would otherwise save a compile cache to the system temporary directory; a query writes nothing anywhere.
  const cache = process.env.DISABLE_V8_COMPILE_CACHE;
  process.env.DISABLE_V8_COMPILE_CACHE = '1';
  try {
    // `scope` leaves every TypeScript file outside this framework to the host's own loader.
    require('ts-node').register({ project: path.join(__dirname, 'tsconfig.json'), transpileOnly: true, scope: true,
      scopeDir: path.dirname(__dirname) });
    return require('./scripts/utils/extension-read.ts').readExtensionQuery;
  } finally {
    if (cache === undefined) delete process.env.DISABLE_V8_COMPILE_CACHE; else process.env.DISABLE_V8_COMPILE_CACHE = cache;
  }
}

exports.apiVersion = 1;
exports.read = (projectRoot, request) => {
  try { query ??= load(); } catch (error) {
    return { status: 'unavailable', reason: `框架只读入口无法加载（${error?.code ?? error?.name ?? '未知原因'}）。请先恢复 framework/harness 的完整文件和依赖。` };
  }
  return query(projectRoot, path.dirname(__dirname), request);
};
