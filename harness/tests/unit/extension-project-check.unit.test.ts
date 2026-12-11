import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { stringify } from 'yaml';
import { featurePhaseReportsDir } from '../../config';
import { runUnitCases } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';

const FRAMEWORK_ROOT = path.resolve(__dirname, '../../..');

function makeHost(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-extension-check-'));
  fs.symlinkSync(FRAMEWORK_ROOT, path.join(root, 'framework'), process.platform === 'win32' ? 'junction' : 'dir');
  fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({
    schema_version: '1.0', project_name: 'extension check example', project_profile: { name: 'generic' },
  }));
  fs.mkdirSync(path.join(root, 'doc/extensions'), { recursive: true });
  return root;
}

function projectCheck(root: string) {
  const cli = spawnSync(process.execPath, [...testCliArgs(path.join(FRAMEWORK_ROOT, 'harness/harness-runner.ts')),
    '--project-root', root, '--phase', 'docs', '--summary'], { cwd: path.join(root, 'framework/harness'), encoding: 'utf8', windowsHide: true });
  const file = path.join(featurePhaseReportsDir(root, '_global', 'docs', FRAMEWORK_ROOT), 'script-report.json');
  assert(fs.existsSync(file), cli.stderr + cli.stdout);
  const report = JSON.parse(fs.readFileSync(file, 'utf8')) as {
    checks: { id: string; status: string; severity: string; details: string }[];
    summary: { verdict: string };
  };
  return { cli, report };
}

export function runAll() {
  return runUnitCases([
    { name: 'the project check reports the legacy extension layout without activating its assets', run() {
      const root = makeHost();
      try {
        const baseline = projectCheck(root);
        const manifest = path.join(root, 'doc/extensions/manifest.yaml');
        const legacy = 'schema_version: "1.0"\nname: legacy-extension\nprovides:\n  skills: [old-skill]\n';
        const oldSkill = path.join(root, 'doc/extensions/skills/old-skill/SKILL.md');
        fs.mkdirSync(path.dirname(oldSkill), { recursive: true });
        fs.writeFileSync(oldSkill, '# HISTORICAL_SKILL_CONTENT\n', 'utf8');
        fs.writeFileSync(manifest, legacy, 'utf8');
        const result = projectCheck(root);
        assert.equal(result.cli.status, baseline.cli.status);
        assert.equal(result.report.summary.verdict, baseline.report.summary.verdict);
        assert(result.report.checks.some(check => check.id === 'extension_legacy_layout' && check.status === 'WARN'));
        assert(result.report.checks.some(check => check.id === 'inventory_exists'));
        assert(!result.cli.stdout.includes('HISTORICAL_SKILL_CONTENT'));
        assert(!fs.existsSync(path.join(root, '.cac/commands/old-skill.md')));
        assert.equal(fs.readFileSync(manifest, 'utf8'), legacy);
        assert.equal(fs.readFileSync(oldSkill, 'utf8'), '# HISTORICAL_SKILL_CONTENT\n');
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    } },
    { name: 'installed retired timings stay inspectable and only the current author binding reaches named UT', run() {
      const root = makeHost();
      try {
        const source = path.join(root, 'neutral-offer');
        fs.mkdirSync(path.join(source, 'knowledge'), { recursive: true });
        fs.writeFileSync(path.join(source, 'knowledge/ut.md'), 'Current UT author reads this');
        const before = 'feature.before_phase_verify@1';
        const after = 'feature.after_phase_verify_before_close@1';
        const active = 'feature.before_phase_work@1';
        const report = 'doc/retired-action.json';
        const tool = 'neutral.retired_action';
        const binding = (at: string, kind: string, ref: string) => ({ at, phase: 'ut', kind, ref, enabled_by_default: true });
        fs.writeFileSync(path.join(source, 'manifest.yaml'), stringify({
          schema_version: '2.0', kind: 'plugin', name: 'neutral-tools', version: '1.0.0',
          provides: { mcp_actions: { retired: { tool, required: true, produces: [report], usage: 'Historical action' } } },
          bindings: { before: binding(before, 'action', 'retired'), after: binding(after, 'action', 'retired'),
            current: binding(active, 'knowledge', 'knowledge/ut.md') },
        }));
        const cli = (script: string, ...args: string[]) => spawnSync(process.execPath,
          [...testCliArgs(path.join(FRAMEWORK_ROOT, 'harness', script)), ...args, '--project-root', root],
          { cwd: path.join(root, 'framework/harness'), encoding: 'utf8', windowsHide: true });
        const installed = cli('scripts/extension.ts', 'install', source, '--json');
        assert.equal(installed.status, 0, installed.stderr + installed.stdout);
        const inspected = cli('scripts/extension.ts', 'inspect', '--json');
        assert.equal(inspected.status, 0, inspected.stderr + inspected.stdout);
        const { inspection } = JSON.parse(inspected.stdout);
        for (const at of [before, after]) {
          const row = inspection.rows.find((item: { at?: string }) => item.at === at);
          assert.equal(row?.state, 'available');
          assert.match(row.status, /时点已退役/);
          assert.equal(inspection.timings.find((item: { id: string }) => item.id === at)?.retired, true);
        }
        assert.equal(inspection.rows.find((item: { at?: string }) => item.at === active)?.state, 'scheduled');
        assert.equal(inspection.rows.find((item: { type: string }) => item.type === 'mcp_action')?.state, 'available');
        const manual = cli('scripts/extension.ts', 'enable', 'neutral-tools', 'after', '--json');
        assert.notEqual(manual.status, 0);
        assert.match(manual.stderr, /时点不可用/);

        fs.mkdirSync(path.join(root, 'tests'));
        fs.writeFileSync(path.join(root, 'tests/value.test.js'), 'export const value = 42;');
        const prepared = cli('harness-runner.ts', '--phase', 'ut', '--test-target', 'tests/value.test.js', '--prepare-request');
        assert.equal(prepared.status, 0, prepared.stderr + prepared.stdout);
        const { knowledge } = JSON.parse(prepared.stdout);
        assert(knowledge.instructions.includes(active));
        assert(knowledge.instructions.includes('knowledge/ut.md'));
        assert(knowledge.entries.some((entry: { content?: string }) => entry.content === 'Current UT author reads this'));
        for (const absent of [before, after, tool, report]) assert(!JSON.stringify(knowledge).includes(absent), absent);
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    } },
    { name: 'an invalid host extension manifest stays a real project-check failure', run() {
      const root = makeHost();
      try {
        fs.writeFileSync(path.join(root, 'doc/extensions/manifest.yaml'),
          'schema_version: "2.0"\nkind: host\nplugins: {}\nunknown: true\n', 'utf8');
        const result = projectCheck(root);
        assert.equal(result.cli.status, 1);
        assert(result.report.checks.some(check => check.id.startsWith('extension_manifest_manifest_unknown_field')
          && check.status === 'FAIL' && check.severity === 'BLOCKER'));
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    } },
  ]);
}
