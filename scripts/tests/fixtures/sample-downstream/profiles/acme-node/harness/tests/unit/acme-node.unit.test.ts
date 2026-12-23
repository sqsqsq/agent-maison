import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runUnitCases } from '../../../../../harness/tests/utils/unit-cases';
import type { ProjectCompileContext } from '../../../../../harness/profile-host-loader';
import { profileCodingHost } from '../../coding-host-rules';
import { discoverProjectStructure } from '../../project-structure';

function project(files: Record<string, string>, run: (root: string) => void): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'acme-node-'));
  try {
    for (const [file, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), content);
    }
    run(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const declaration = JSON.stringify({ name: 'shop', modules: [{ name: 'Orders', path: 'server' }] });

export const runAll = () => runUnitCases([
  { name: '模块位置来自 acme.project.json，声明坏了要报错而不是返回空', run() {
    project({ 'acme.project.json': declaration }, root => assert.deepStrictEqual(discoverProjectStructure(root),
      { modules: [{ name: 'Orders', package_path: 'server' }], sourceRoots: ['server'] }));
    project({ 'acme.project.json': '{' }, root => assert.throws(() => discoverProjectStructure(root), /JSON/));
  } },
  { name: '编译如实返回工具的成败', run() {
    for (const [source, exitCode, status] of [['exports.total = 1;\n', 0, 'PASS'], ['exports.total = ;\n', 1, 'FAIL']] as const) {
      project({ 'acme.project.json': declaration, 'server/index.cjs': source }, root => {
        const result = profileCodingHost.compileProject!({ projectRoot: root } as ProjectCompileContext);
        assert.deepStrictEqual([result.execution?.exitCode, result.checks[0].status], [exitCode, status]);
      });
    }
  } },
]);
