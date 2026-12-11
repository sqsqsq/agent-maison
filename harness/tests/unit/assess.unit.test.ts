import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';
import { assessFeature } from '../../scripts/utils/feature-assessment';
import { buildGoalManifestFromInput } from '../../scripts/utils/goal-manifest';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';

export function runAll() {
  return runUnitCasesAsync([{
    name: 'assess reports a missing current independent result even when old phase reports and completion records say PASS',
    run() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-assess-'));
      const framework = path.resolve(__dirname, '../../..');
      try {
        fs.writeFileSync(path.join(root, 'framework.config.json'), JSON.stringify({ project_profile: { name: 'generic' } }));
        const feature = path.join(root, 'doc/features/sample');
        fs.mkdirSync(path.join(feature, 'review/reports'), { recursive: true });
        fs.writeFileSync(path.join(feature, 'review/reports/summary.json'), '{"verdict":"PASS","closure_status":"closed"}');
        fs.writeFileSync(path.join(feature, 'feature-completion.json'), '{"verdict":"VALID"}');
        const args = [...testCliArgs(path.join(framework, 'harness/scripts/assess.ts')), '--project-root', root, '--framework-root', framework, '--feature', 'sample'];
        const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
        assert.equal(result.status, 0, result.stderr);
        const assessment = JSON.parse(result.stdout);
        assert.equal(assessment.complete, false);
        assert.equal(assessment.record.state, 'absent');
        assert.equal(assessment.current_disposition.completionBlocking[0]?.id, 'required_check_conclusion');
        assert(!fs.existsSync(path.join(feature, 'next.json')));
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  }, {
    name: 'assess reports unreadable current evidence and preserves the original run identity',
    run() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-assess-damaged-'));
      try {
        const feature = 'sample';
        const runId = 'current';
        const manifest = buildGoalManifestFromInput({ feature, run_id: runId, adapter: 'generic',
          requirement: 'Check the selected result.', start_phase: 'work-unit-author', end_phase: 'work-unit-author',
          chain_override: ['work-unit-author'] }, { projectRoot: root });
        const { eventsPath } = createGoalRun({ projectRoot: root, manifest, chain: ['work-unit-author'] });
        fs.appendFileSync(eventsPath, [
          { type: 'run_start', run_id: runId, dry_run: false },
          { type: 'work_unit_start', phase: 'work-unit-author', run_id: runId },
        ].map(event => JSON.stringify(event)).join('\n') + '\nnot-json\n');
        const assessment = assessFeature(root, feature, { runId });
        assert.equal(assessment.record.state, 'broken');
        assert.equal(assessment.complete, false);
        assert(assessment.blocking.some(reason => reason.includes('原始事件不可读取')));
      } finally { fs.rmSync(root, { recursive: true, force: true }); }
    },
  }]);
}
