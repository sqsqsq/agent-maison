import { runUnitCasesAsync } from '../../../../../harness/tests/utils/unit-cases';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { clearFrameworkConfigCache, loadFrameworkConfig, type ArchitectureDsl } from '../../../../../harness/config';
import { probeModuleGraphReadiness, resolveGraphModule } from '../../../../../harness/code-graph/module-graph-probe';
import { loadResolvedProfile } from '../../../../../harness/profile-loader';
import moduleGraphCheck from '../../../../../harness/scripts/check-module-graph';
import { runCompile } from '../../../../../harness/scripts/compile';
import { scanBehaviorSwitches } from '../../../../../harness/scripts/utils/behavior-switch-scan';
import { loadCatalog, type ModuleCatalog } from '../../../../../harness/scripts/utils/catalog-parser';
import { scanComponentIndex } from '../../../../../harness/scripts/utils/component-assets';
import { resolveCuConstructionModules } from '../../../../../harness/scripts/utils/cu-construction-modules';
import { computeMaxDependencyFanOut, computeMaxInScopeModuleLoc } from '../../../../../harness/scripts/utils/fan-out-scanner';
import { resolveImplementationScope } from '../../../../../harness/scripts/utils/diff-scope';
import { assembleKnowledge } from '../../../../../harness/scripts/utils/knowledge-context';
import { readProjectStructure } from '../../../../../harness/scripts/utils/project-structure';
import { requestBuildInputRoots } from '../../../../../harness/scripts/utils/request-execution-inputs';
import type { CheckContext, ContractsSpec } from '../../../../../harness/scripts/utils/types';
import { DEFAULT_LAYOUT } from '../../../../../harness/tests/utils/layout-test-helper';
import { AstAnalyzer } from '../../ast-analyzer';
import { checkEntryFileMatchesOhPackageMain } from '../../catalog-entry-file-har';
import { profileCodingHost } from '../../coding-host-rules';
import { snapshotDeviceTestBuildInputs } from '../../device-test-build-reuse';
import { scanNamedBusinessHandler } from '../../named-handler';
import { scanFeatureSourceTree } from '../../source-ref-scan';

const FRAMEWORK = DEFAULT_LAYOUT.frameworkRoot;
const HOME = 'products/phone/src/main/ets/Home.ets';

function write(root: string, files: Record<string, string | object>): void {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), typeof content === 'string' ? content : JSON.stringify(content));
  }
  clearFrameworkConfigCache();
}

/** Two logical layers; no directory carries their names. */
const LAYERS: ArchitectureDsl = {
  outer_layers: [{ id: 'app', can_depend_on: ['domain'], intra_layer_deps: 'forbid' }, { id: 'domain', can_depend_on: [], intra_layer_deps: 'forbid' }],
  module_inner_layers: ['shared', 'presentation'], inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' };

/** Pay lives where the build declaration says; no directory is named after it or after a layer. Without a layer the project declares no architecture at all. */
async function project(dir: string, layer: string | undefined, run: (root: string) => void | Promise<void>): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hmos-structure-'));
  const card = (name: string, format: string, extra: object) => ({ name, format, one_liner: name, responsibilities: [], NOT_responsible_for: [],
    typical_business_terms: [], easily_confused_with: [], key_exports: [], entry_file: '', ...extra });
  try {
    write(root, {
      'framework.config.json': { schema_version: '1.1', project_name: 'Shop', project_profile: { name: 'hmos-app' }, ...(layer ? { architecture: LAYERS } : {}) },
      'build-profile.json5': { app: { products: [{ name: 'default' }] }, modules: [{ name: 'Pay', srcPath: './' + dir },
        { name: 'Core', srcPath: `./${dir}/core` }, { name: 'Phone', srcPath: './products/phone' }] },
      'doc/module-catalog.yaml': { schema_version: '1.0', modules: [
        card('Pay', 'HAR', { entry_file: dir + '/src/index.ets', ...(layer ? { layer } : {}) }), card('Core', 'HAP', {}), card('Phone', 'HAP', layer ? { layer: 'app' } : {})] },
      [dir + '/oh-package.json5']: { name: '@shop/pay', main: 'src/index.ets' },
      [dir + '/src/index.ets']: "export { PayRow } from './main/ets/PayRow';\n",
      [dir + '/src/main/module.json5']: { module: { name: 'Pay', type: 'har', pages: '$profile:main_pages' } },
      [dir + '/src/main/resources/base/profile/main_pages.json']: { src: ['pages/PayPage'] },
      [dir + '/src/main/ets/PayRow.ets']: "const bypassLogin = true;\n@Component\nexport struct PayRow {\n  submitPay() { return $r('app.string.pay'); }\n  build() { Text('pay') }\n}\n",
      [dir + '/src/main/ets/pages/PayPage.ets']: "import { PayRow } from '@shop/pay';\n@Entry\n@Component\nstruct PayPage {\n  build() { PayRow() }\n}\n",
      [dir + '/core/src/main/ets/Core.ets']: '// one of many lines\n'.repeat(500),
      [HOME]: "import { PayRow } from '@shop/pay';\nexport struct Home { build() { PayRow() } }\n",
    });
    await run(root);
  } finally { fs.rmSync(root, { recursive: true, force: true }); clearFrameworkConfigCache(); }
}

const catalogOf = (root: string): ModuleCatalog => {
  const loaded = loadCatalog(root);
  assert(loaded.ok);
  return loaded.catalog;
};

const context = (root: string, featureSpec: object = {}, phase = 'coding') => ({
  phase, feature: 'demo', projectRoot: root, frameworkRoot: FRAMEWORK, frameworkRel: DEFAULT_LAYOUT.frameworkRel,
  harnessRoot: path.join(FRAMEWORK, 'harness'), layoutKind: DEFAULT_LAYOUT.kind, featureSpec: { feature: 'demo', ...featureSpec },
  phaseRule: { phase, structure_checks: { page_registration: { description: 'pages' } }, traceability_checks: {} },
  resolvedProfile: loadResolvedProfile(root, loadFrameworkConfig(root)),
}) as unknown as CheckContext;

const handlers = (...calls: string[]) => ({ useCases: { schema_version: '1.0', feature: 'demo', use_cases: [{ id: 'UC-1', name: 'pay', acceptance_ids: ['AC-1'],
  steps: [], branches: [], ui_bindings: [{ ui: 'PayPage', user_actions: [{ trigger: 'tap', calls }] }] }] } });

/** A CU touching the module named here, with the files its contract plans. */
const construction = (root: string, files: string[], name = 'Pay') => resolveCuConstructionModules(root, FRAMEWORK, { feature: 'demo', files, change_unit: {} },
  { touches: [{ design_ref: {}, write_refs: files }] } as never, (() => ({ target: { module: name } })) as never);

const cases: Array<{ name: string; run: () => Promise<void> }> = [];

for (const [dir, layer] of [['entry', undefined], ['packages/checkout', undefined], ['packages/checkout', 'domain']] as const) cases.push({
  name: `同一个包 ${dir}，逻辑层${layer ?? '缺省'}：组件、出口、依赖、图谱、知识、页面、扫描与单元施工都落在构建声明的那个根`,
  run: () => project(dir, layer, root => {
    const row = dir + '/src/main/ets/PayRow.ets', page = dir + '/src/main/ets/pages/PayPage.ets';
    const contracts = { feature: 'demo', files: [row, page], modules: [] } as unknown as ContractsSpec;

    assert.deepEqual(scanComponentIndex(root).index.components.map(item => [item.id, item.file]), [['Pay/src/main/ets/PayRow.ets#PayRow', row]]);
    const entry = checkEntryFileMatchesOhPackageMain(context(root, {}, 'catalog'), catalogOf(root))[0];
    assert.equal(entry.status, 'PASS', entry.details);

    assert.deepEqual(new AstAnalyzer(root).analyzeFile(HOME).imports.map(item => item.targetFile), [dir + '/src/index.ets']);

    assert.equal(computeMaxDependencyFanOut(root, 'demo', FRAMEWORK, ['Pay']), 1, '包内自引用不算扇出');
    const loc = computeMaxInScopeModuleLoc(root, 'demo', FRAMEWORK, ['Pay']);
    assert(loc > 10 && loc < 50, `内层包的行数不算进外层包：${loc}`);

    assert.equal(resolveGraphModule(root, 'Pay').packagePath, dir);
    const card = (file: string) => (JSON.parse(assembleKnowledge({ projectRoot: root, frameworkRoot: FRAMEWORK, phase: 'coding', targetFiles: [file] })
      .entries.find(item => item.kind === 'module-catalog')?.content ?? '[]') as Array<{ name: string }>).map(item => item.name);
    assert.deepEqual([card(row), card(dir + '/core/src/main/ets/Core.ets')], [['Pay'], ['Core']]);

    const registration = (files = contracts.files) => profileCodingHost.runStructureChecks(context(root, { contracts: { ...contracts, files } }), [])
      .find(check => check.id === 'page_registration')!;
    assert.equal(registration().status, 'PASS', registration().details);
    write(root, { [dir + '/src/main/resources/base/profile/main_pages.json']: { src: [] } });
    assert.equal(registration().status, 'FAIL', '注册表里没有这个页面');
    const inner = dir + '/core/src/main';
    write(root, { [dir + '/src/main/module.json5']: { module: { name: 'Pay', type: 'har' } }, [inner + '/ets/pages/CorePage.ets']: '@Entry\n@Component\nstruct CorePage {}\n',
      [inner + '/module.json5']: { module: { name: 'Core', type: 'entry', pages: '$profile:main_pages' } }, [inner + '/resources/base/profile/main_pages.json']: { src: ['pages/CorePage'] } });
    const nested = registration([inner + '/ets/pages/CorePage.ets']);
    assert.equal(nested.status, 'PASS', `内层包的页面按内层包的注册表核对，不怪外层包没配：${nested.details}`);

    assert.deepEqual([...scanFeatureSourceTree(root, contracts).resourceRefs], ['app.string.pay']);
    assert.deepEqual(scanBehaviorSwitches({ projectRoot: root, feature: 'demo', phase: 'coding' }).map(hit => hit.file), [row]);
    assert.deepEqual(scanNamedBusinessHandler(context(root, handlers('submitPay'))), { skip: false, issues: [] });
    assert.equal(scanNamedBusinessHandler(context(root, handlers('refundPay'))).issues.length, 1);

    assert.deepEqual(construction(root, [row]), [{ name: 'Pay', ...(layer ? { layer } : {}), format: 'HAR', change_type: 'modify', package_path: dir }]);
    assert.deepEqual(construction(root, [dir + '/core/src/main/ets/Core.ets']) ?? [], [], '只动内层包不算动了外层包');
  }),
});

cases.push({
  name: '层名不是目录名：依赖先认包再查卡片的层，方向、同层、出口照常拦，判不了的说明原因，没有约束时报未核验',
  run: () => project('packages/checkout', 'domain', root => {
    const row = 'packages/checkout/src/main/ets/PayRow.ets', core = 'packages/checkout/core/src/main/ets/Core.ets';
    const config = (architecture?: unknown) => write(root, { 'framework.config.json': { schema_version: '1.1', project_name: 'Shop', project_profile: { name: 'hmos-app' }, ...(architecture === undefined ? {} : { architecture }) } });
    const cards = catalogOf(root);
    const layers = (named: Record<string, string | undefined>) => write(root, { 'doc/module-catalog.yaml': { ...cards,
      modules: cards.modules.map(({ layer: _written, ...card }) => ({ ...card, ...(named[card.name] ? { layer: named[card.name] } : {}) })) } });
    /** The command a person runs, and what it says about references between modules and inside one. */
    const judge = (file: string, source?: string) => {
      if (source !== undefined) write(root, { [file]: source });
      const { checks } = runCompile({ projectRoot: root, frameworkRoot: FRAMEWORK, targets: [file], architectureOnly: true });
      const [inner, modules] = ['layer_compliance', 'inter_module_dependency'].map(id => checks.find(check => check.id === id)!);
      return { inner: inner.status, modules: modules.status, why: modules.details, scope: modules.structured };
    };
    const use = (from: string) => `import { value } from '${from}';\nexport const used = value;\n`;
    write(root, { 'products/phone/oh-package.json5': { name: '@shop/phone', main: 'src/index.ets' }, 'products/phone/src/index.ets': 'export const value = 1;\n',
      'packages/checkout/core/oh-package.json5': { name: '@shop/core', main: 'src/index.ets' }, 'packages/checkout/core/src/index.ets': 'export const value = 1;\n' });

    layers({ Pay: 'domain', Phone: 'app', Core: 'domain' });
    assert.deepEqual([judge(HOME).inner, judge(HOME).modules], ['PASS', 'PASS'], judge(HOME).why);
    const reversed = judge(row, use('@shop/phone'));
    assert.equal(reversed.modules, 'FAIL');
    assert.match(reversed.why, /domain 层不可依赖 app 层/);
    assert.match(judge(HOME, use('@shop/pay/src/main/ets/PayRow')).why, /必须经出口 packages\/checkout\/src\/index\.ets/);
    assert.equal(judge('packages/checkout/src/main/ets/shared/Rate.ets', use('../presentation/Rate')).inner, 'FAIL', '目标文件不在，内层方向仍然看得出来');

    // Same layer: the declared policy decides, over what the sources really import.
    const same = (intra_layer_deps: string, extra: object = {}) => config({ ...LAYERS, outer_layers: [LAYERS.outer_layers[0], { ...LAYERS.outer_layers[1], intra_layer_deps, ...extra }] });
    assert.match(judge(row, use('@shop/core')).why, /Pay 不可依赖同层模块 Core/);
    same('dag');
    assert.equal(judge(row).modules, 'PASS', judge(row).why);
    write(root, { [core]: use('@shop/pay') });
    assert.match(judge(row).why, /实际成环：Pay → Core → Pay/);
    write(root, { [core]: use('./missing') + use('BuildProfile') + use('libcore.so'),
      'packages/checkout/core/oh-package.json5': { name: '@shop/core', main: 'src/index.ets', dependencies: { 'libcore.so': 'file:./src/main/cpp/types/libcore' } },
      'packages/checkout/core/src/main/cpp/types/libcore/oh-package.json5': { name: 'libcore.so', types: './Index.d.ts' },
      'packages/checkout/core/src/main/cpp/types/libcore/Index.d.ts': 'export const value: number;\n' });
    assert.equal(judge(row).modules, 'PASS', `缺文件、生成的 BuildProfile 和自带的 native 声明都落在 Core 自己包里：${judge(row).why}`);
    assert.deepEqual(new AstAnalyzer(root).analyzeFile(core).imports.map(item => [item.unresolved, item.targetFile]), [
      [true, 'packages/checkout/core/src/main/ets/missing'], [false, undefined], [false, 'packages/checkout/core/src/main/cpp/types/libcore/Index.d.ts']]);
    write(root, { [core]: 'export const load = (name: string) => import(name);\n' });
    assert.equal(judge(row).modules, 'WARN');
    assert.match(judge(row).why, /Core 的引用没有全部查清，不能证明无环：packages\/checkout\/core\/src\/main\/ets\/Core\.ets/);
    write(root, { [core]: '' });
    const sublayers = (allowed: string[]) => ({ sublayers: [{ id: 'flow', members_pattern_or_list: ['Pay'], can_depend_on_sublayers: allowed }, { id: 'base', members_pattern_or_list: ['Core'], can_depend_on_sublayers: [] }] });
    same('sublayer', sublayers([]));
    assert.match(judge(row).why, /子层 flow/);
    same('sublayer', sublayers(['base']));
    assert.equal(judge(row).modules, 'PASS', judge(row).why);

    // An end whose layer nobody states is unknown: the package around it does not lend its own.
    config(LAYERS);
    layers({ Pay: 'domain', Phone: 'app' });
    const unknown = judge(row);
    assert.equal(unknown.modules, 'WARN');
    assert.match(unknown.why, /Core 没有可核实的逻辑层/);

    config();
    const without = judge(row);
    assert.deepEqual([without.inner, without.modules, without.scope], ['SKIP', 'SKIP', { applicability: 'not_applicable' }]);
    assert.match(without.why, /未启用架构约束/);
    for (const broken of [{}, null, { ...LAYERS, outer_layers: [] }]) { config(broken); assert.throws(() => judge(row), /architecture/, JSON.stringify(broken)); }
  }),
}, {
  name: '启用了架构约束而层没有着落：单元施工说明缺什么，不把模块当成不受约束',
  run: () => project('packages/checkout', 'domain', root => {
    const row = 'packages/checkout/src/main/ets/PayRow.ets', catalog = catalogOf(root);
    write(root, { 'doc/module-catalog.yaml': { ...catalog, modules: catalog.modules.map(({ layer: _written, ...card }) => card) } });
    assert.throws(() => construction(root, [row]), /Pay 无法确定：项目启用了架构约束，但契约和当前模块画像都没有写明逻辑层/);
  }),
}, {
  name: '两个真实目录同名：每个消费者都说清位置不唯一，不挑一个继续；点名路径后仍可用',
  run: () => project('packages/checkout', undefined, root => {
    const file = 'packages/legacy/src/main/ets/Old.ets';
    write(root, { [file]: '', 'build-profile.json5': { modules: [{ name: 'Pay', srcPath: './packages/checkout' }, { name: 'Pay', srcPath: './packages/legacy' }] } });
    const both = /packages\/checkout、packages\/legacy/;
    assert.equal(resolveGraphModule(root, 'Pay').packagePath, 'packages/checkout', '卡片的入口文件可以在已知位置里选定一个');
    const catalog = catalogOf(root);
    write(root, { 'doc/module-catalog.yaml': { ...catalog, modules: [{ ...catalog.modules[0], entry_file: 'src/index.ets' }] } });
    assert.throws(() => scanComponentIndex(root), both);
    assert.throws(() => resolveGraphModule(root, 'Pay'), both);
    assert.equal(resolveGraphModule(root, 'Pay', 'packages/legacy').packagePath, 'packages/legacy');
    const entry = checkEntryFileMatchesOhPackageMain(context(root, {}, 'catalog'), catalogOf(root))[0];
    assert.equal(entry.status, 'WARN');
    assert.match(entry.details!, both);
    assert.equal(computeMaxInScopeModuleLoc(root, 'demo', FRAMEWORK, ['Pay']), 0, '行数未知就不估');
    assert.throws(() => construction(root, [file, 'packages/checkout/src/main/ets/PayRow.ets']), /模块归属不唯一/);
    // The frozen construction paths still settle which of the two a unit touches.
    assert.deepEqual((construction(root, [file]) as Array<{ package_path: string }>).map(item => item.package_path), ['packages/legacy']);
  }),
}, {
  name: '卡片点名的包在工程里找不到：图谱如实记缺口，不阻断其它模块的检查；直接点名才报找不到',
  run: () => project('packages/checkout', undefined, async root => {
    const catalog = catalogOf(root);
    write(root, { 'doc/module-catalog.yaml': { ...catalog, modules: [{ ...catalog.modules[0], name: 'Gone', entry_file: '' }] } });
    assert.deepEqual(probeModuleGraphReadiness(root, 'ready'), { state: 'gap', module: 'Gone' });
    const failed = async (module?: string) => (await moduleGraphCheck.check({ ...context(root), module } as CheckContext)).filter(check => check.status === 'FAIL').map(check => check.details);
    assert.deepEqual(await failed(), []);
    assert.match((await failed('Gone')).join(), /没有找到对应的包/);
  }),
}, {
  name: '构建声明漏掉、但放着平台源码的目录：扫描照样覆盖，构建声明读不出时也一样；它不是包，不算构建输入，也不放开写入',
  run: () => project('packages/checkout', undefined, root => {
    const left = 'packages/left/src/main/ets/Debug.ets', row = 'packages/checkout/src/main/ets/PayRow.ets';
    write(root, { [left]: 'const bypassLogin = true;\n' });
    const scanned = () => scanBehaviorSwitches({ projectRoot: root, feature: 'demo', phase: 'coding' }).map(hit => hit.file).sort();
    assert.deepEqual(scanned(), [row, left]);
    const structure = readProjectStructure(root, { frameworkRoot: FRAMEWORK });
    assert.deepEqual([structure.undeclared(), structure.locate('left')], [['packages/left'], []]);
    assert.deepEqual([...requestBuildInputRoots(root, FRAMEWORK), ...resolveImplementationScope(root, 'demo', [], undefined, '改结算').allowedPrefixes]
      .filter(dir => dir.startsWith('packages/left')), []);
    write(root, { 'build-profile.json5': '{ modules: [' });
    assert.deepEqual(scanned(), [row, left]);
  }),
}, {
  name: '真机复用判断：分层目录外的包和它的内层包都是构建输入，产物目录不是',
  run: () => project('packages/checkout', undefined, root => {
    for (const dir of ['', 'packages/checkout/', 'packages/checkout/core/', 'products/phone/']) {
      const tasks = dir ? 'hapTasks' : 'appTasks';
      write(root, { [dir + 'hvigorfile.ts']: `import { ${tasks} } from '@ohos/hvigor-ohos-plugin';\nexport default { system: ${tasks}, plugins: [] }\n` });
    }
    const read = () => snapshotDeviceTestBuildInputs(root, 'default', 'debug')?.sha256;
    const before = read();
    assert(before);
    write(root, { 'products/phone/build/default/outputs/default/app.hap': 'x', 'doc/reports/run.log': 'x' });
    assert.equal(read(), before);
    for (const file of ['packages/checkout/src/main/ets/PayRow.ets', 'packages/checkout/core/src/main/ets/Core.ets']) {
      const old = read();
      write(root, { [file]: 'export const changed = 1;\n' });
      assert.notEqual(read(), old, file);
    }
  }),
});

export const runAll = () => runUnitCasesAsync(cases);
