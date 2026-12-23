import { runUnitCases } from '../utils/unit-cases';
// ============================================================================
// diff-scope.unit.test.ts — 共享 diff-scope 契约单测（C1 feature-track，plan d4a7c1e8）
// ============================================================================
// 覆盖：
//   - classifyChangedFiles 分类三态（neutral / in_scope_hit / violation）
//   - resolveModulePathPrefixes 三级回退（contracts → catalog entry_file →
//     layer/name 目录存在性）与 unmapped fail-closed 证据
//   - [unit] 验收条目标记约定（unitAcceptanceEntries）
//   - resolveChainFromEvents 的 lite 事件链专项 case（cursor 四轮 review 建议）

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { clearFrameworkConfigCache } from '../../config';
import {
  classifyChangedFiles,
  isUnderLayerDir,
  limitToScope,
  projectImplementationModules,
  requestedScope,
  resolveImplementationScope,
  resolveModulePathPrefixes,
  sourceDirPrefixes,
} from '../../scripts/utils/diff-scope';
import { readProjectStructure } from '../../scripts/utils/project-structure';
import { readRequestExecutionInputs, requestBuildInputRoots, type RequestExecutionPhase } from '../../scripts/utils/request-execution-inputs';
import { isProductTarget } from '../../scripts/utils/request-intake';
import { captureWorkUnitCandidate } from '../../scripts/utils/work-unit-completion';

export interface UnitCaseResult {
  name: string;
  ok: boolean;
  error?: string;
}

function eq(actual: unknown, expected: unknown, label: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label}: expected ${b}, got ${a}`);
}

function tempRoot(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function writeCatalog(root: string, modulesYaml: string): void {
  fs.mkdirSync(path.join(root, 'doc'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'doc', 'module-catalog.yaml'),
    `schema_version: "1.0"\nmodules:\n${modulesYaml}`,
    'utf-8',
  );
}

const LAYERS = ['01-Product/', '02-Feature/', '03-Service/'];

function write(root: string, files: Record<string, string>): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  clearFrameworkConfigCache();
}

function commit(root: string): void {
  for (const args of [['init', '-q'], ['add', '-A'], ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base']]) {
    execFileSync('git', args, { cwd: root, stdio: 'ignore', windowsHide: true });
  }
}

const config = (profile: string, layers?: string[]) => JSON.stringify({ schema_version: '1.1', project_name: 'P', project_profile: { name: profile },
  ...(layers ? { architecture: { outer_layers: layers.map(id => ({ id, can_depend_on: [], intra_layer_deps: 'dag' })), module_inner_layers: ['shared'],
    inner_dependency_direction: 'upward', cross_module_exports_file: 'index.ets' } } : {}),
  paths: { features_dir: 'doc/features', module_catalog: 'doc/module-catalog.yaml' } });
const buildProfile = (modules: Record<string, string>) => JSON.stringify({ app: { products: [{ name: 'default' }] },
  modules: Object.entries(modules).map(([name, srcPath]) => ({ name, srcPath })) });
const scopeOf = (inScope: string[], out: string[] = []) => `# Scope\n\`\`\`yaml\nin_scope_modules: [${inScope}]\nout_of_scope_modules: [${out}]\nrationale: original request\n\`\`\`\n`;

function inProject(prefix: string, run: (root: string) => void): void {
  const root = fs.realpathSync(tempRoot(prefix));
  try { run(root); } finally { clearFrameworkConfigCache(); fs.rmSync(root, { recursive: true, force: true }); }
}

const cases: Array<{ name: string; run: () => void }> = [

  {
    name: 'classifyChangedFiles：层外 neutral / 命中 in_scope / 层内未命中 violation',
    run: () => {
      const cls = classifyChangedFiles(
        [
          'doc/features/foo/change.md', // 层外 → neutral
          'harness/scripts/check-coding.ts', // 层外 → neutral
          '02-Feature/ModA/src/main/ets/A.ets', // in_scope
          '02-Feature/ModB/src/main/ets/B.ets', // 层内未命中 → violation
        ],
        ['02-Feature/ModA/'],
        LAYERS,
      );
      eq(cls.neutralCount, 2, 'neutral');
      eq(cls.inScopeHits, ['02-Feature/ModA/src/main/ets/A.ets'], 'hits');
      eq(cls.violations, ['02-Feature/ModB/src/main/ets/B.ets'], 'violations');
    },
  },
  {
    name: 'classifyChangedFiles：反斜杠路径归一化后再分类',
    run: () => {
      const cls = classifyChangedFiles(
        ['02-Feature\\ModA\\src\\main\\ets\\A.ets'],
        ['02-Feature/ModA/'],
        LAYERS,
      );
      eq(cls.inScopeHits, ['02-Feature/ModA/src/main/ets/A.ets'], 'hits');
      eq(cls.violations, [], 'violations');
      if (!isUnderLayerDir('02-Feature\\X\\y.ets', LAYERS)) throw new Error('反斜杠层判定失败');
    },
  },
  {
    name: 'resolveModulePathPrefixes：contracts package_path 优先于 catalog',
    run: () => {
      const root = tempRoot('diff-scope-contracts-');
      try {
        writeCatalog(root, '  - { name: ModA, layer: 02-Feature, entry_file: "02-Feature/WrongDir/index.ets" }\n');
        const r = resolveModulePathPrefixes(root, ['ModA'], [
          { name: 'ModA', package_path: '02-Feature/ModA' },
        ]);
        eq(r.allowedPrefixes, ['02-Feature/ModA/'], 'prefix 应来自 contracts 而非 catalog');
        eq(r.unmapped, [], 'unmapped');
        eq(r.prefixByModule.get('ModA'), '02-Feature/ModA/', 'prefixByModule');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'resolveModulePathPrefixes：catalog entry_file dirname 兜底',
    run: () => {
      const root = tempRoot('diff-scope-catalog-');
      try {
        writeCatalog(root, '  - { name: ModA, layer: 02-Feature, entry_file: "02-Feature/ModA/index.ets" }\n');
        const r = resolveModulePathPrefixes(root, ['ModA']);
        eq(r.allowedPrefixes, ['02-Feature/ModA/'], 'prefix');
        eq(r.unmapped, [], 'unmapped');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'resolveModulePathPrefixes：缺 entry_file 时 layer/name 目录存在才回退，否则 unmapped',
    run: () => {
      const root = tempRoot('diff-scope-layerdir-');
      try {
        writeCatalog(
          root,
          '  - { name: ModOnDisk, layer: 02-Feature }\n  - { name: ModGhost, layer: 02-Feature }\n',
        );
        fs.mkdirSync(path.join(root, '02-Feature', 'ModOnDisk'), { recursive: true });
        const r = resolveModulePathPrefixes(root, ['ModOnDisk', 'ModGhost']);
        eq(r.allowedPrefixes, ['02-Feature/ModOnDisk/'], 'prefix：磁盘存在的才映射');
        eq(r.unmapped, ['ModGhost'], 'unmapped：目录不存在不猜');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  {
    name: 'resolveModulePathPrefixes：catalog 整体缺失 → 全部 unmapped（fail-closed 证据）',
    run: () => {
      const root = tempRoot('diff-scope-nocatalog-');
      try {
        const r = resolveModulePathPrefixes(root, ['ModA']);
        eq(r.allowedPrefixes, [], 'prefix');
        eq(r.unmapped, ['ModA'], 'unmapped');
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  },
  ...(['packages/checkout', 'entry'] as const).flatMap(dir => ['    layer: domain\n', ''].map(layer => ({
    name: `工程结构：Pay 在 ${dir}、入口在 src/index.ets、${layer ? '逻辑层是 domain' : '没有写逻辑层'} → 各读取方得到同一包根`,
    run: () => inProject('structure-declared-', root => {
      write(root, { 'framework.config.json': config('hmos-app'), 'build-profile.json5': `// 真实工程常见注释\n${buildProfile({ Pay: `./${dir}` })}`,
        [`${dir}/src/index.ets`]: 'export class Pay {}', 'doc/module-catalog.yaml': `modules:\n  - name: Pay\n${layer}    entry_file: ${dir}/src/index.ets\n` });
      eq(projectImplementationModules(root), [{ name: 'Pay', package_path: dir }], '模块');
      eq(resolveModulePathPrefixes(root, ['Pay']).allowedPrefixes, [`${dir}/`], '按名定位');
      eq(resolveImplementationScope(root, 'demo', [], undefined, scopeOf(['Pay'])).allowedPrefixes, [`${dir}/`], '显式范围');
      eq(sourceDirPrefixes(root), [`${dir}/`], '观察目录里没有重复套层，也没有不存在的默认层');
      eq(readProjectStructure(root).diagnostics, [], '诊断');
    }),
  }))),
  {
    name: '工程结构：构建声明读不出时保留诊断，不当作空工程，也不影响其余已知事实',
    run: () => inProject('structure-broken-', root => {
      write(root, { 'framework.config.json': config('hmos-app', ['02-Feature']), 'build-profile.json5': '{ modules: [', '02-Feature/Pay/src/main/ets/A.ets': '' });
      const structure = readProjectStructure(root);
      if (!structure.diagnostics.some(row => row.includes('工程结构未能读取'))) throw new Error(JSON.stringify(structure.diagnostics));
      eq(structure.modules, [{ name: 'Pay', package_path: '02-Feature/Pay' }], '旧布局仍可用');
    }),
  },
  {
    name: '工程结构：同名包只凭名称不选，明确路径可以指明一个；契约不能改写已声明包的位置',
    run: () => inProject('structure-names-', root => {
      write(root, { 'framework.config.json': config('hmos-app', ['apps', 'libs']), 'apps/Pay/src/main/ets/A.ets': '', 'libs/Pay/src/main/ets/B.ets': '' });
      const byName = resolveImplementationScope(root, 'demo', [], undefined, scopeOf(['Pay']));
      eq([byName.allowedPrefixes, byName.unmapped], [[], ['Pay']], '不自动选两个');
      eq(resolveModulePathPrefixes(root, ['Pay']).unmapped, ['Pay'], '按名定位');
      eq(resolveImplementationScope(root, 'demo', [{ name: 'Pay', package_path: 'libs/Pay' }], undefined, scopeOf(['Pay'])).allowedPrefixes, ['libs/Pay/'], '路径消歧');
      write(root, { 'build-profile.json5': buildProfile({ Pay: './packages/checkout' }), 'packages/checkout/src/index.ets': '' });
      const moved = resolveModulePathPrefixes(root, ['Pay'], [{ name: 'Pay', package_path: 'apps/Pay' }]);
      eq(moved.allowedPrefixes, ['packages/checkout/'], '以构建声明为准');
      if (!moved.diagnostics.some(row => row.includes('apps/Pay') && row.includes('packages/checkout'))) throw new Error(JSON.stringify(moved.diagnostics));
    }),
  },
  {
    name: '工程结构：嵌套包按最长边界归属，允许外层不带回内层；包内目录不能自称独立包',
    run: () => inProject('structure-nested-', root => {
      write(root, { 'framework.config.json': config('hmos-app'), 'build-profile.json5': buildProfile({ Pay: './packages/pay', Core: './packages/pay/core' }),
        'packages/pay/src/index.ets': '', 'packages/pay/core/src/index.ets': '' });
      const structure = readProjectStructure(root, { hints: [{ name: 'PayUi', package_path: 'packages/pay/ui' }] });
      eq(structure.ownerOf('packages/pay/core/src/index.ets')?.name, 'Core', '内层文件');
      eq(structure.ownerOf('packages/pay/corex/index.ets')?.name, 'Pay', '同前缀的兄弟目录仍属外层');
      eq(structure.locate('PayUi'), [], '包内目录');
      for (const out of [[], ['Core']]) {
        const scope = resolveImplementationScope(root, 'demo', [], undefined, scopeOf(['Pay'], out));
        eq([scope.allowedPrefixes, scope.excludedPrefixes], [['packages/pay/'], ['packages/pay/core/']], `排除 ${out}`);
      }
      eq(resolveImplementationScope(root, 'demo', [], undefined, scopeOf(['Core'])).allowedPrefixes, ['packages/pay/core/'], '只允许内层');
    }),
  },
  {
    name: '工程结构：平铺工程只有源码目录，不造模块；范围点名却找不到时不退回全工程',
    run: () => {
      for (const dir of ['src', 'app']) inProject('structure-flat-', root => {
        write(root, { 'framework.config.json': config('generic'), [`${dir}/feature/index.ts`]: 'export const a = 1;' });
        const structure = readProjectStructure(root);
        eq([structure.modules, structure.sourceRoots], [[], [dir]], '结构');
        eq(resolveImplementationScope(root, 'demo', [], undefined, '改进 feature').allowedPrefixes, [`${dir}/`], '未限定范围');
        const named = resolveImplementationScope(root, 'demo', [], undefined, scopeOf(['feature']));
        eq([named.allowedPrefixes, named.unmapped], [[], ['feature']], '目录名不是模块');
        write(root, { 'doc/module-catalog.yaml': `modules:\n  - { name: feature, package_path: ${dir}/feature }\n` });
        eq(resolveImplementationScope(root, 'demo', [], undefined, scopeOf(['feature'])).allowedPrefixes, [`${dir}/feature/`], '模块卡写明位置');
      });
    },
  },
  {
    name: '工程结构：链接到工程外、框架、需求与依赖目录都不作产品根；移除和改名在下一次读取可见',
    run: () => inProject('structure-bounds-', root => {
      const outside = tempRoot('structure-outside-');
      try {
        write(outside, { 'src/main/ets/X.ets': '' });
        write(root, { 'framework.config.json': config('hmos-app', ['02-Feature']), '02-Feature/Real/src/main/ets/A.ets': '', 'framework/skills/README.md': '',
          'build-profile.json5': buildProfile({ Out: '../elsewhere', Linked: './02-Feature/Linked', Fw: './framework/harness', Doc: './doc/features/x', Dep: './oh_modules/dep', Real: './02-Feature/Real' }) });
        fs.symlinkSync(outside, path.join(root, '02-Feature', 'Linked'), 'junction');
        const structure = readProjectStructure(root, { frameworkRoot: path.resolve(__dirname, '../../..') });
        eq(structure.modules, [{ name: 'Real', package_path: '02-Feature/Real' }], '只剩工程内的真实包');
        eq(structure.diagnostics.filter(row => row.includes('未采用')).length, 5, JSON.stringify(structure.diagnostics));
        for (const dir of ['src', 'app']) inProject('structure-flat-link-', flat => {
          write(flat, { 'framework.config.json': config('generic') });
          fs.symlinkSync(outside, path.join(flat, dir), 'junction');
          const linked = readProjectStructure(flat);
          fs.unlinkSync(path.join(flat, dir));
          eq([linked.sourceRoots, linked.diagnostics.length], [[], 1], `平铺工程的 ${dir} 链接到工程外`);
        });
      } finally { fs.rmSync(outside, { recursive: true, force: true }); }
      fs.unlinkSync(path.join(root, '02-Feature', 'Linked'));
      fs.renameSync(path.join(root, '02-Feature', 'Real'), path.join(root, '02-Feature', 'Renamed'));
      write(root, { 'build-profile.json5': buildProfile({ Renamed: './02-Feature/Renamed', Added: './packages/added' }) });
      const after = readProjectStructure(root, { frameworkRoot: path.resolve(__dirname, '../../..') });
      eq(after.modules.map(module => module.package_path), ['02-Feature/Renamed', 'packages/added'], '改名与新增');
      eq(after.locate('Real'), [], '旧名');
    }),
  },
  {
    name: '工程结构：只在工作区里改层名或加卡片不带来新目录；已提交的旧声明照旧',
    run: () => inProject('structure-label-', root => {
      const files = { '02-Feature/Pay/index.ets': '', 'scripts/deploy/run.sh': 'echo' };
      write(root, { ...files, 'framework.config.json': config('hmos-app', ['02-Feature']) });
      commit(root);
      const before = readProjectStructure(root);
      eq([before.modules.map(module => module.package_path), before.sourceRoots], [['02-Feature/Pay'], ['02-Feature']], '原声明');
      write(root, { 'framework.config.json': config('hmos-app', ['02-Feature', 'scripts']),
        'doc/module-catalog.yaml': 'modules:\n  - { name: Deploy, package_path: scripts/deploy, entry_file: scripts/deploy/run.sh }\n' });
      const label = readProjectStructure(root);
      eq([label.modules, label.sourceRoots, label.locate('Deploy')], [before.modules, before.sourceRoots, []], '层名和卡片都不能自证');
      eq(label.diagnostics.filter(row => row.includes('scripts')).length, 2, JSON.stringify(label.diagnostics));
      eq(readProjectStructure(root, { hints: [{ name: 'Deploy', package_path: 'scripts/deploy' }] }).modules, before.modules, '契约也不能');
      eq(readProjectStructure(root, { hints: [{ name: 'New', package_path: '02-Feature/New' }] }).locate('New'), ['02-Feature/New'], '在已有产品目录里新建模块可以');
      commit(root);
      eq(readProjectStructure(root).locate('Deploy'), ['scripts/deploy'], '已提交的记录');
    }),
  },
  {
    name: '工程结构：未提交的卡片不能给已声明的包改名而让别的名字拿到它；提交后按已有记录使用',
    run: () => inProject('structure-alias-', root => {
      write(root, { 'framework.config.json': config('hmos-app'), 'build-profile.json5': buildProfile({ Pay: './packages/checkout' }), 'packages/checkout/src/index.ets': '' });
      commit(root);
      write(root, { 'doc/module-catalog.yaml': 'modules:\n  - { name: Wallet, package_path: packages/checkout }\n' });
      const alias = readProjectStructure(root);
      eq([alias.locate('Wallet'), alias.locate('Pay')], [[], ['packages/checkout']], '改名前后');
      if (!alias.diagnostics.some(row => row.includes('Wallet') && row.includes('请更正名称'))) throw new Error(JSON.stringify(alias.diagnostics));
      eq(resolveImplementationScope(root, 'demo', [{ name: 'Wallet', package_path: 'packages/checkout' }], undefined, scopeOf(['Wallet'])).allowedPrefixes, [], '契约同样不能改名');
      commit(root);
      eq(readProjectStructure(root).locate('Wallet'), ['packages/checkout'], '已提交的名称');
    }),
  },
  {
    name: '显式范围：声明不完整或读不出时仍然是限制，不退回全工程；没有这个声明才不限',
    run: () => inProject('scope-forms-', root => {
      write(root, { 'framework.config.json': config('hmos-app'), 'build-profile.json5': buildProfile({ Pay: './packages/pay', Core: './packages/pay/core', Card: './packages/card' }),
        'packages/pay/src/index.ets': '', 'packages/pay/core/src/index.ets': '', 'packages/card/src/index.ets': '' });
      const structure = readProjectStructure(root);
      const fenced = (body: string) => `# Scope\n\`\`\`yaml\n${body}\n\`\`\`\n`;
      const pay = ['packages/pay/'], core = ['packages/pay/core/'], card = ['packages/card/'], none: string[] = [], open = [...card, ...pay, ...core];
      const inside = (file: string, prefixes: readonly string[]) => prefixes.some(prefix => file.startsWith(prefix));
      for (const [why, text, expected] of [
        ['完整声明', scopeOf(['Pay']), pay],
        ['漏写理由', fenced('in_scope_modules: [Pay]'), pay],
        ['列表里空了一项', fenced('in_scope_modules:\n  - Pay\n  -'), pay],
        ['内层在列、外层排除', scopeOf(['Core'], ['Pay']), core],
        ['同一个模块又列又排除', scopeOf(['Pay', 'Card'], ['Card']), pay],
        ['前面另有一个只是带着这个词的标题', '## Out of Scope\n- 后台改造\n\n' + scopeOf(['Pay']), pay],
        ['只写了排除', fenced('out_of_scope_modules: [Card]'), [...pay, ...core]],
        ['只写了排除，连同它里面的包', fenced('out_of_scope_modules: [Pay]\nrationale: x'), card],
        ['正向列表为空', scopeOf([], ['Card']), none],
        ['正向列表留白', fenced('in_scope_modules:\nout_of_scope_modules: [Card]\nrationale: x'), none],
        ['正向列表不是名单', fenced('in_scope_modules: {Pay: true}\nout_of_scope_modules: [Card]\nrationale: x'), none],
        ['正向列表写坏了', fenced('in_scope_modules: [Pay\nrationale: x'), none],
        ['正向列表套在别的键下', fenced('scope:\n  in_scope_modules: [Pay]'), none],
        ['正向列表没有放进代码块', '# Scope\nin_scope_modules：[Pay]', none],
        ['只写了排除，但不是名单', fenced('out_of_scope_modules:\n  - name: Card'), none],
        ['只写了排除，但写坏了', fenced('out_of_scope_modules: [Card'), none],
        ['只写了排除，但工程里没有', fenced('out_of_scope_modules: [Ghost]'), none],
        ['没有这一节', '改进结算', open],
        ['另一段不相干的坏 YAML', fenced('note: [x'), open],
        ['只有理由', fenced('rationale: 只改结算'), open],
        ['排除为空', fenced('out_of_scope_modules: []\nrationale: x'), open],
        ['模板里的注释', fenced('# in_scope_modules: [模块名]\nnote: x'), open],
      ] as const) {
        const limited = limitToScope(structure, requestedScope(text));
        eq(limited.allowedPrefixes, expected, why);
        eq(limited.unmapped, text.includes('Ghost') ? ['Ghost'] : none, `${why}：只有真写了名字又找不到的才列出来`);
        // The two ways of asking agree on every package, so a caller cannot reopen by path what the list closes.
        for (const [dir, file] of [[pay, 'packages/pay/src/ohosTest/A.ets'], [core, 'packages/pay/core/src/ohosTest/A.ets'], [card, 'packages/card/src/ohosTest/A.ets']] as const) {
          eq(limited.allows(file), expected.includes(dir[0] as never), `${why}：${file}`);
          eq(limited.allows(file), inside(file, limited.allowedPrefixes) && !inside(file, limited.excludedPrefixes), `${why}：${file} 的两种问法`);
        }
      }
    }),
  },
  {
    name: '产品目标：真实包、平铺源码与根级源文件都认得；兄弟目录、新写的层名、框架与需求目录不因点名或改名变成目标',
    run: () => inProject('product-target-', root => {
      const framework = path.resolve(__dirname, '../../..');
      const seen = (file: string, named: string[] = []) => isProductTarget(root, framework, file, named);
      write(root, { 'framework.config.json': config('hmos-app', ['02-Feature']), 'build-profile.json5': buildProfile({ Pay: './packages/checkout' }),
        'packages/checkout/Index.ets': '', 'packages/tooling/run.ets': '', '02-Feature/Old/Index.ets': '', 'doc/features/x/spec.md': '', 'doc/reports/a.md': '' });
      commit(root);
      eq(['packages/checkout/Index.ets', '02-Feature/Old/Index.ets', '02-Feature/Old/Planned.ets', 'build-profile.json5'].map(file => seen(file)), [true, true, true, true], '声明的包、旧布局、计划新增、工程配置');
      eq(seen('packages/tooling/run.ets'), false, '同一父目录下没有声明的目录');
      eq(seen('packages/tooling/run.ets', ['packages/tooling/run.ets']), true, '用户点名的单个文件');
      eq(seen('packages/tooling/other.ets', ['packages/tooling/run.ets']), false, '点名不带出旁边的文件');
      eq(['doc/features/x/spec.md', 'doc/reports/a.md', '.claude/settings.json'].map(file => seen(file, [file])), [false, false, false], '需求、报告与工具目录');
      write(root, { 'framework.config.json': config('hmos-app', ['02-Feature', 'packages/tooling']) });
      eq(seen('packages/tooling/run.ets'), false, '工作区里新写的层名');
      for (const [files, target, other] of [
        [{ 'src/app/main.ts': '', 'tools/a.ts': '' }, 'src/app/main.ts', 'tools/a.ts'],
        [{ 'main.py': '', 'tools/a.py': '' }, 'main.py', 'tools/a.py'],
      ] as const) inProject('product-flat-', flat => {
        write(flat, { 'framework.config.json': config('generic'), ...files });
        const structure = readProjectStructure(flat);
        eq([structure.flat, structure.holds(target), structure.holds(other)], [true, true, false], '平铺判断');
        eq([isProductTarget(flat, framework, target), isProductTarget(flat, framework, other)], [true, false], '平铺目标');
      });
    }),
  },
  {
    name: '构建证据与候选：改另一个参与构建的包会使整包证据和候选失效，只测内层包的证据不受影响；日志和构建产物不算输入',
    run: () => inProject('evidence-packages-', root => {
      const source = 'packages/pay/src/main/ets/Pay.ets', test = 'packages/pay/core/src/ohosTest/ets/test/Core.test.ets';
      write(root, { 'framework.config.json': config('hmos-app'), '.gitignore': 'build/\n', [source]: '', [test]: '', 'packages/pay/core/src/main/ets/Core.ets': '',
        'packages/card/src/main/ets/Card.ets': '', 'build-profile.json5': buildProfile({ Pay: './packages/pay', Core: './packages/pay/core', Card: './packages/card' }) });
      commit(root);
      const inputs = (phase: RequestExecutionPhase, file: string) => readRequestExecutionInputs(root, path.resolve(__dirname, '../../..'), phase, [file]);
      eq([inputs('ut', test)?.scope, inputs('ut', source)?.scope, inputs('compile', source)?.scope],
        [['packages/pay/core'], ['packages/pay'], ['packages/card', 'packages/pay', 'packages/pay/core']], '内层测试只选内层包，编译看全部');
      const read = () => [inputs('ut', test)?.sha256, inputs('compile', source)?.sha256, captureWorkUnitCandidate(root, 'demo', 'run-1')];
      const before = read();
      write(root, { 'doc/reports/run.log': 'x', 'packages/card/build/app.hap': 'x', 'doc/features/demo/compile/reports/1/invocation.log': 'x' });
      eq(read(), before, '日志与产物');
      write(root, { 'packages/card/src/main/ets/Card.ets': 'export const changed = 1;' });
      eq(read().map((value, index) => value === before[index]), [true, false, false], '兄弟包');
    }),
  },
  {
    name: '构建证据与候选：平铺目录、根级单文件和旧分层工程都按真实源码取输入，旁边的脚本既不是输入，也不能冒充产品目标',
    run: () => {
      const beside = 'tools/run.ts', framework = path.resolve(__dirname, '../../..');
      for (const [source, scope, observed, layers] of [['src/app/main.ts', 'src', 'src'], ['app/pay/index.js', 'app', 'app'], ['main.py', 'main.py', 'main.py'],
        ['app/Pay/main.ts', 'app/Pay', 'app', ['app']]] as Array<[string, string, string, string[]?]>) inProject('evidence-flat-', root => {
        write(root, { 'framework.config.json': config('generic', layers), '.gitignore': 'build/\n', [source]: 'a = 1', [beside]: 'b = 1', 'web/assets/logo.txt': '1' });
        commit(root);
        const inputs = (...files: string[]) => readRequestExecutionInputs(root, framework, 'testing', files);
        eq([inputs(source)?.scope, inputs(beside), inputs(source, beside)], [[scope], null, null], source);
        eq(requestBuildInputRoots(root, framework).includes(observed), true, '源码本身算构建输入');
        const read = () => [inputs(source)?.sha256, captureWorkUnitCandidate(root, 'demo', 'run-1')];
        const before = read();
        write(root, { [beside]: 'b = 2', 'src/build/out.js': 'x', 'doc/reports/run.log': 'x' });
        eq(read()[1], before[1], '旁边的脚本、产物与日志');
        write(root, { 'web/assets/logo.txt': '2' });
        eq(read()[1] === before[1], !!layers, '平铺工程没有声明资源在哪，逐个文件判断');
        write(root, { [source]: 'a = 2' });
        eq(read().map((value, index) => value === before[index]), [false, false], '源码');
      });
    },
  },
  {
    name: '候选：作者获准改过的源码在哪里都算，没说明源码位置的工程按全部源码核对；构建产物和旁边没改过的脚本不算',
    run: () => {
      for (const [files, authored, expected] of [
        [['server/index.js', 'server/db.js', 'dist/out.js'], 'server/index.js', [true, true, false]],
        [['src/index.js', 'tools/run.js', 'tools/other.js'], 'tools/run.js', [true, true, false]],
      ] as const) inProject('candidate-authored-', root => {
        write(root, { 'framework.config.json': config('generic'), ...Object.fromEntries(files.map(file => [file, 'a = 1'])) });
        commit(root);
        write(root, { 'doc/features/demo/goal-runs/run-1/events.jsonl': JSON.stringify({ ts: '2026-01-01T00:00:00Z', run_id: 'run-1',
          type: 'phase_write_observed', phase: 'work-unit-author', owned: [{ path: authored, how: 'modified' }] }) + '\n' });
        eq(files.map(file => {
          const before = captureWorkUnitCandidate(root, 'demo', 'run-1');
          write(root, { [file]: 'a = 2' });
          return captureWorkUnitCandidate(root, 'demo', 'run-1') !== before;
        }), [...expected], `作者改过 ${authored}`);
      });
    },
  },
  {
    name: '工程结构：其他平台经自己的入口给出工作区包与源码目录，不套用鸿蒙规则',
    run: () => inProject('structure-web-', root => {
      write(root, { 'framework/skills/README.md': '', 'framework/profiles/web-sample/harness/project-structure.js': `
const fs = require('fs'), path = require('path');
exports.discoverProjectStructure = root => {
  const modules = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).workspaces.map(dir => (
    { name: JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8')).name, package_path: dir }));
  return { modules, sourceRoots: modules.map(item => item.package_path + '/src').concat('src') };
};`, 'framework.config.json': config('web-sample'), 'package.json': '{"workspaces":["packages/checkout"]}',
      'packages/checkout/package.json': '{"name":"@shop/pay"}', 'packages/checkout/src/index.ts': '', 'src/app.ts': '', 'tools/src/main/x.ts': '' });
      const structure = readProjectStructure(root);
      eq([structure.modules, structure.sourceRoots, structure.diagnostics], [[{ name: '@shop/pay', package_path: 'packages/checkout' }], ['packages/checkout', 'src'], []], '结构');
      eq(resolveImplementationScope(root, 'demo', [], undefined, '改结算').allowedPrefixes, ['packages/checkout/', 'src/'], '未限定范围');
      write(root, { 'package.json': '{ broken' });
      if (!readProjectStructure(root).diagnostics.length) throw new Error('入口运行失败必须留下诊断');
    }),
  },
];

export function runAll(): UnitCaseResult[] {
  return runUnitCases(cases);
}
