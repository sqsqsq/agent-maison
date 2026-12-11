import * as fs from 'fs';
import * as path from 'path';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureFilePath } from '../../config';
import * as os from 'os';

export function setupRunlessProject(options?: { chain?: string[]; uiFile?: boolean; completionTarget?: 'feature' | 'request' }): { root: string; frameworkRoot: string; feature: string } {
  const repo = path.resolve(__dirname, '../../..');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'd1-runless-'));
  const frameworkRoot = path.join(root, 'framework');
  fs.mkdirSync(path.join(frameworkRoot, 'workflows'), { recursive: true });
  for (const dir of ['harness', 'profiles', 'agents', 'skills', 'specs', 'templates', 'docs']) {
    fs.symlinkSync(path.join(repo, dir), path.join(frameworkRoot, dir), process.platform === 'win32' ? 'junction' : 'dir');
  }
  fs.cpSync(path.join(repo, 'workflows'), path.join(frameworkRoot, 'workflows'), { recursive: true });
  const source = YAML.parse(fs.readFileSync(path.join(repo, 'workflows/spec-driven.workflow.yaml'), 'utf8'));
  source.schema_version = '1.2'; delete source.auto_chain_by_track;
  source.artifacts = source.artifacts.filter((a: { id: string }) => !['change', 'exit'].includes(a.id));
  for (const artifact of source.artifacts) { delete artifact.tracks; delete artifact.requires_by_track; artifact.obligation_provider_id = artifact.scope === 'global' ? 'obligations.project' : `obligations.${artifact.id}`; }
  fs.writeFileSync(path.join(frameworkRoot, 'workflows/d1.workflow.yaml'), YAML.stringify(source));
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
    schema_version: '1.1', project_name: 'D1', project_profile: { name: 'generic' }, active_workflow: 'd1',
    // 真实 CLI 会先过 personal-setup preflight：没有物化 adapter 就走不到冻结入口；
    // personal 字段（agent_adapter）必须落在 framework.local.json，不能留在 project config。
    materialized_adapters: ['generic'],
    paths: { features_dir: 'doc/features' },
    architecture: { outer_layers: [{ id: 'src', can_depend_on: [] }], module_inner_layers: ['shared', 'data', 'domain', 'presentation'] },
  }));
  fs.writeFileSync(path.join(root, 'framework.local.json'), JSON.stringify({ schema_version: '1.0', agent_adapter: 'generic' }));
  // adapter 入口产物（AGENTS.md）——preflight 要求已物化，否则走不到冻结入口。
  fs.writeFileSync(path.join(root, 'AGENTS.md'), '# AGENTS' + String.fromCharCode(10));
  clearFrameworkConfigCache();
  const feature = 'runless';
  fs.mkdirSync(path.join(root, 'src/demo'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/demo/value.ts'), 'export const value: number = 1;\n');
  if (options?.uiFile) fs.writeFileSync(path.join(root, 'src/demo/Page.ets'), '@Entry @Component struct Page { build() { Column() {} } }\n');
  const files = ['src/demo/value.ts', ...(options?.uiFile ? ['src/demo/Page.ets'] : [])];
  fs.mkdirSync(path.dirname(featureFilePath(root, feature, 'contracts.yaml')), { recursive: true });
  fs.writeFileSync(featureFilePath(root, feature, 'contracts.yaml'), YAML.stringify({
    feature, source: 'approved design', version: '1', modules: [{ name: 'demo', layer: 'src', package_path: 'src/demo' }],
    files, module_dependencies: {}, data_models: [], interfaces: [], components: [], prd_to_code_traceability: [{ prd_id: 'AC-1', key_files: ['src/demo/value.ts'] }],
  }));
  fs.writeFileSync(featureFilePath(root, feature, 'acceptance.yaml'), YAML.stringify({
    feature, source: 'approved behavior', version: '1',
    criteria: [{ id: 'AC-1', description: 'value is 42', priority: 'P1', testable: true, verification_steps: ['read value'], expected_result: '42', ut_layer: 'unit', ut_focus: 'value is 42' }], boundaries: [],
  }));
  fs.writeFileSync(featureFilePath(root, feature, 'spec.md'), '# spec\n');
  fs.writeFileSync(featureFilePath(root, feature, 'plan.md'), '# plan\n');
  const chain = options?.chain ?? ['coding', 'review', 'ut'];
  // 单职责 spec 请求：验收缺失才会在出生时留下定义缺口（与 run 侧 `request-spec` 的前置同一条）。
  if (options?.completionTarget === 'request' && chain.includes('spec')) fs.rmSync(featureFilePath(root, feature, 'acceptance.yaml'), { force: true });
  return { root, frameworkRoot, feature };
}
