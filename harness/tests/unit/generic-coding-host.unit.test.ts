import { runUnitCases } from '../utils/unit-cases';

import * as path from 'path';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache } from '../../config';
import { runCompile } from '../../scripts/compile';
import { checkArchitectureFiles } from '../../scripts/utils/architecture-checks';

function architectureProbe(run: (root: string, check: (source: string) => ReturnType<typeof checkArchitectureFiles>) => void): void {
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
    run(root, source => { write('src/A/main.ts', source); return checkArchitectureFiles(root, ['src/A/main.ts'], { phase: 'coding', structure_checks: {} } as any); });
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
  ]);
}
