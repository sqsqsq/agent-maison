import { runUnitCases } from '../utils/unit-cases';

import * as path from 'path';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache } from '../../config';
import { main as compileMain, runCompile } from '../../scripts/compile';
import { architectureResults, judgeArchitecture } from '../../scripts/utils/architecture-checks';
import { isBlockingCheck, isRequiredCheckGap } from '../../scripts/utils/check-disposition';
import type { SourceReferenceReader } from '../../profile-host-loader';

const phaseRule = { phase: 'coding', structure_checks: {} } as any;

/** Pay 与 Other 是两个有模块卡的包：卡片给出位置和逻辑层，目录名里没有层。 */
function payOther(files: Record<string, string>, run: (probe: {
  root: string;
  /** 「包内分层 / 模块依赖」两项的状态，和两项的说明。 */
  judge: (targets: string[], reader?: SourceReferenceReader) => { status: string; details: string };
  cli: (targets: string[]) => { code: number; status: string; message: string };
}) => void, options: { layers?: Array<Record<string, unknown>>; architecture?: null; pay?: string; other?: string } = {}): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-pay-other-'));
  const layers = options.layers ?? [{ id: 'ui', can_depend_on: [] }, { id: 'service', can_depend_on: [] }];
  const all: Record<string, string> = {
    'framework.config.json': JSON.stringify({ project_profile: { name: 'generic' }, ...options.architecture === null ? {} : { architecture: {
      outer_layers: layers, module_inner_layers: ['shared', 'pages'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.js' } } }),
    'doc/module-catalog.yaml': YAML.stringify({ schema_version: '1.0', modules: [
      { name: 'Pay', package_path: 'packages/pay', layer: options.pay ?? 'ui' }, { name: 'Other', package_path: 'packages/other', layer: options.other ?? 'service' }] }),
    'packages/pay/package.json': '{"name":"pay"}', 'packages/other/package.json': '{"name":"other"}',
    'packages/pay/index.js': 'export const pay = 1;\n', 'packages/other/index.js': 'export const other = 1;\n', ...files };
  try {
    for (const [file, content] of Object.entries(all)) { const abs = path.join(root, file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content); }
    clearFrameworkConfigCache();
    run({ root,
      judge: (targets, reader) => {
        const results = architectureResults(judgeArchitecture(root, targets, reader && (() => reader)), phaseRule);
        assert.deepEqual(results.map(item => item.id), ['layer_compliance', 'inter_module_dependency']);
        assert.deepEqual(results.filter(item => item.status !== 'FAIL' && (isBlockingCheck(item) || isRequiredCheckGap(item))), [], '判不了只报缺口，不拦正常构建');
        return { status: results.map(item => item.status).join(' / '), details: results.map(item => item.details).join('\n') };
      },
      cli: targets => {
        const log = console.log, out: string[] = [];
        console.log = (text: string) => { out.push(text); };
        try {
          const code = compileMain(['--project-root', root, '--architecture-only', '--json', ...targets.flatMap(file => ['--target', file])]);
          return { code, ...JSON.parse(out.join('\n')) };
        } finally { console.log = log; }
      } });
  } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
}

function architectureProbe(run: (root: string, check: (source: string) => ReturnType<typeof architectureResults>) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-module-exports-'));
  const write = (file: string, content: string): void => { const abs = path.join(root, file); fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.writeFileSync(abs, content); };
  try {
    clearFrameworkConfigCache();
    write('framework.config.json', JSON.stringify({ project_profile: { name: 'generic' }, architecture: {
      outer_layers: [{ id: 'src', can_depend_on: [], intra_layer_deps: 'dag' }], module_inner_layers: ['shared'],
      inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ts' } }));
    write('doc/module-catalog.yaml', YAML.stringify({ schema_version: '1.0', modules: ['A', 'B'].map(name => ({ name, layer: 'src', entry_file: `src/${name}/index.ts` })) }));
    for (const name of ['A', 'B']) { write(`src/${name}/private.ts`, 'export const value = 1;\n'); write(`src/${name}/index.ts`, "export { value } from './private';\n"); }
    write('src/B/oh-package.json5', '{"name":"@sample/b"}');
    write('package.json', '{"dependencies":{"external-lib":"1.0.0"}}');
    write('src/A/main.ts', '');
    run(root, source => { write('src/A/main.ts', source); return architectureResults(judgeArchitecture(root, ['src/A/main.ts']), phaseRule); });
  } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
}

export function runAll() {
  return runUnitCases([
    { name: 'generic architecture checks distinguish an exported entry from a private module import', run: () => architectureProbe((_root, check) => {
      const checkImport = (line: string) => check(line).find(item => item.id === 'inter_module_dependency')?.status;
      assert.equal(checkImport("import { value } from '../B/index'; export const exposed = value;"), 'PASS');
      assert.equal(checkImport("import { value } from '../B/private'; export const exposed = value;"), 'FAIL');
    }) },
    { name: 'generic architecture-only compile returns its actual architecture check without a native compiler', run: () => architectureProbe((root, check) => {
      check("import { value } from '../B/private'; export const exposed = value;");
      const result = runCompile({ projectRoot: root, frameworkRoot: path.resolve(__dirname, '../../..'),
        targets: ['src/A/main.ts'], architectureOnly: true });
      assert.equal(result.execution?.executed, false);
      const report = JSON.parse(fs.readFileSync(path.join(result.reportDir, 'compile-report.json'), 'utf8'));
      assert(report.checks.some((item: { id: string; status: string }) => item.id === 'inter_module_dependency' && item.status === 'FAIL'));
    }) },
    { name: '每种常规静态引用都按模块卡的层判定；读不出目标或没有读全时不算通过', run: () => {
      const target = '../other/index.js';
      const forms: Array<[string, string]> = [
        ['index.js', `import { other } from '${target}';`], ['index.mjs', `export * from '${target}';`],
        ['index.cjs', `const x = require("${target}");`], ['late.js', `function later() { return require(\`${target}\`); }`],
        ['late.mjs', `export const later = () => import('${target}');`], ['view.jsx', `export const view = <div>{require('${target}')}</div>;`],
        ['legacy.ts', `import x = require('${target}');`], ['types.ts', `export let x: import('${target}').Other;`],
        ['module.cjs', `const x = module.require('${target}');`],
        ['lazy.ets', `import lazy { other } from '${target}';\n@Component struct Page { build() { Text(other) } }`],
      ];
      const files = Object.fromEntries(forms.map(([file, source]) => [`packages/pay/${file}`, source + '\n']));
      payOther(files, ({ judge, cli }) => {
        for (const file of Object.keys(files)) {
          const { status, details } = judge([file]);
          assert.equal(status, 'PASS / FAIL', `${file}: ${details}`);
          assert.match(details, /ui 层不可依赖 service 层/);
        }
        const run = cli(['packages/pay/index.cjs']);
        assert.deepEqual([run.code, run.status], [1, 'FAIL']); assert.match(run.message, /不符合分层依赖规则/);
      });
      payOther(files, ({ judge }) => {
        for (const file of Object.keys(files)) assert.equal(judge([file]).status, 'PASS / PASS', file);
      }, { layers: [{ id: 'ui', can_depend_on: ['service'] }, { id: 'service', can_depend_on: [] }] });
      const unread: Array<[string, RegExp]> = [['const x = require(name);', /index\.cjs line 1/], ['const x = import(`../${name}`);', /index\.cjs line 1/],
        ['const all = require.context("../other", true);', /line 1 <require\.context>/], ['const all = import.meta.glob("../other/*.js");', /line 1 <import\.meta\.glob>/],
        [`const ok = 1;\nconst x = {{ require('${target}'`, /index\.cjs line 2/]];
      for (const [source, where] of unread) payOther({ 'packages/pay/index.cjs': source }, ({ judge, cli }) => {
        const { status, details } = judge(['packages/pay/index.cjs']);
        assert.match(status, /^WARN \/ (?:WARN|FAIL)$/, `${source}: ${details}`); assert.match(details, where);
        assert.equal(cli(['packages/pay/index.cjs']).code, 1);
      });
    } },
    { name: '同层 dag 只有取得对方的全部引用才宣称无环', run: () => {
      const dag = { layers: [{ id: 'ui', can_depend_on: [], intra_layer_deps: 'dag' }], other: 'ui' };
      const cases: Array<[string, Record<string, string>, string, RegExp]> = [
        ['对方没有别的引用', {}, 'PASS / PASS', /均符合/],
        ['图片和文档不影响查环', { 'packages/other/readme.md': '# other', 'packages/other/icon.png': 'png' }, 'PASS / PASS', /均符合/],
        ['目标缺失但位置确定', { 'packages/other/index.js': "import './missing.js';" }, 'PASS / PASS', /均符合/],
        ['动态引用去向不明', { 'packages/other/index.js': 'export const load = modName => import(modName);' }, 'PASS / WARN', /Other[^\n]*packages\/other\/index\.js/],
        ['有读不了的源码', { 'packages/other/Back.java': 'class Back {}' }, 'PASS / WARN', /Other[^\n]*packages\/other\/Back\.java/],
        ['已经查到回路', { 'packages/other/index.js': "import '../pay/index.js';\nexport const load = modName => import(modName);" }, 'PASS / FAIL', /Pay → Other → Pay/],
      ];
      for (const [name, files, expected, why] of cases) payOther({ 'packages/pay/index.js': "import { other } from '../other/index.js';", ...files }, ({ judge, cli }) => {
        const { status, details } = judge(['packages/pay/index.js']);
        assert.equal(status, expected, `${name}: ${details}`); assert.match(details, why, name);
        const run = cli(['packages/pay/index.js']);
        assert.equal(run.code, expected === 'PASS / PASS' ? 0 : 1, name);
        if (expected === 'PASS / WARN') assert.match(run.message, /无法判定/, name);
      }, dag);
    } },
    { name: '说不清引用两端是哪个模块、哪一层时不算合规；同一目录和真正的第三方包照常通过', run: () => {
      const js = 'packages/pay/index.js', dag = [{ id: 'ui', can_depend_on: [], intra_layer_deps: 'dag' }];
      const cards = YAML.stringify({ schema_version: '1.0', modules: [{ name: 'Pay', package_path: 'packages/pay', layer: 'ui' },
        { name: 'Other', package_path: 'packages/other', layer: 'ui' }, { name: 'Mid', package_path: 'packages/mid' }] });
      const cases: Array<[string, string, Record<string, string>, string, RegExp]> = [
        ['两端都没有登记', 'packages/x/index.js', { 'packages/x/index.js': "import '../y/index.js';", 'packages/y/index.js': '' }, 'PASS / WARN', /packages\/x\/index\.js 不属于已知模块/],
        ['没有登记也照查包内方向', 'src/shared/a.js', { 'src/shared/a.js': "import '../pages/b.js';", 'src/pages/b.js': '' }, 'FAIL / WARN', /不允许 import pages 层[^]*src\/shared\/a\.js 不属于已知模块/],
        ['同一目录必在同一模块', 'tools/a.js', { 'tools/a.js': "import './b.js';", 'tools/b.js': '' }, 'PASS / PASS', /均符合/],
        ['回路经过没有写层的模块', js, { 'doc/module-catalog.yaml': cards, [js]: "import '../other/index.js';", 'packages/other/index.js': "import '../mid/index.js';",
          'packages/mid/index.js': "import '../pay/index.js';" }, 'PASS / WARN', /Other[^\n]*packages\/other\/index\.js/],
        ['软链接装进来的自有包', js, { [js]: "import 'linked';", 'packages/linked/index.js': '', 'packages/linked/package.json': '{"name":"linked","main":"index.js"}' }, 'PASS / WARN', /packages\/linked\/index\.js/],
        ['装好的第三方包', js, { [js]: "import 'left';", 'node_modules/left/index.js': '', 'node_modules/left/package.json': '{"name":"left","main":"index.js"}' }, 'PASS / PASS', /均符合/],
      ];
      for (const [name, target, files, expected, why] of cases) payOther({ 'node_modules/.keep': '', ...files }, ({ root, judge }) => {
        if (files['packages/linked/index.js'] !== undefined) fs.symlinkSync(path.join(root, 'packages/linked'), path.join(root, 'node_modules/linked'), 'junction');
        const { status, details } = judge([target]);
        assert.equal(status, expected, `${name}: ${details}`); assert.match(details, why, name);
      }, { layers: dag });
    } },
    { name: '点名的源码有一个没能分析就不报通过；图片、文档和自有读取器覆盖的文件不受影响', run: () => {
      const [js, java] = ['packages/pay/index.js', 'packages/pay/Opaque.java'];
      const others = ['packages/pay/icon.png', 'packages/pay/readme.md', 'packages/pay/package.json'];
      const files = { [java]: 'class Opaque {}', [others[0]]: 'png', [others[1]]: '# pay' };
      payOther(files, ({ root, judge, cli }) => {
        assert.deepEqual([judge([js]).status, judge([js, ...others]).status, judge(others).status], ['PASS / PASS', 'PASS / PASS', 'SKIP / SKIP']);
        assert.deepEqual([cli([js, ...others]).code, cli([js, ...others]).status], [0, 'PASS']);
        for (const targets of [[js, java], [java]]) {
          const { status, details } = judge(targets);
          assert.equal(status, 'WARN / WARN', details); assert.match(details, /Opaque\.java/);
          const run = cli(targets);
          assert.deepEqual([run.code, run.status], [1, 'FAIL']); assert.match(run.message, /无法判定/);
        }
        const own: SourceReferenceReader = { entryFile: mod => `${mod.package_path}/index.js`,
          read: list => list.filter(file => /\.(?:js|java)$/.test(file)).map(filePath => ({ filePath, imports: [] })) };
        assert.equal(judge([js, java], own).status, 'PASS / PASS', '平台自己的读取器分析了的文件不是缺口');
        assert(fs.existsSync(root));
      });
      payOther(files, ({ judge, cli }) => {
        assert.equal(judge([js, java]).status, 'SKIP / SKIP', '没有架构约束时没有要核对的规则');
        assert.deepEqual([cli([js, java]).code, cli([js, java]).status], [1, 'SKIP']);
      }, { architecture: null });
    } },
  ]);
}
