import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import { prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { buildInitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { initialDesignAuthorInstruction, initialDesignRequestOptions, prepareInitialDesignDraft, type InitialDesignObservation } from '../../scripts/utils/initial-design-delivery';
import * as observations from '../../scripts/utils/independent-request-observations';
import { writeHostFile } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';

export function runAll() {
  return runUnitCasesAsync([true, false].map(managed => ({
    name: `work-unit and design author prompts reflect ${managed ? 'managed-only' : 'ordinary'} execution`,
    async run() {
      const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'goal-author-tool-feedback-')));
      const frameworkRoot = path.resolve(__dirname, '../../..');
      const readExpectations = observations.readIndependentRequestExpectations;
      const readComparison = observations.readIndependentDesignComparison;
      try {
        writeHostFile(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'Tool feedback',
          project_profile: { name: 'hmos-app' }, architecture: { outer_layers: [{ id: 'app', can_depend_on: [], intra_layer_deps: 'forbid' }] } }));
        writeHostFile(root, 'app/index.ets', 'export const notice = "ready";\n');
        const requirement = '显示就绪提示，完成实现。运行设备单测和应用界面核验。';
        const manifest = buildInitialDesignGoalManifest({ feature: 'tool-feedback', run_id: 'run-1', adapter: 'deepseek-harness', requirement,
          unattended: { write_mode: 'full-access', approval_mode: 'never', ...(managed ? { managed_execution_only: true } : {}) },
          initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: ['coding', 'ut', 'testing'] } },
        { projectRoot: root });
        const born = createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
        const runDir = path.dirname(born.manifestPath);
        const { blueprintPath } = prepareInitialDesignDraft({ projectRoot: root, blueprintId: manifest.feature,
          sourceRefs: [`${manifest.report_dir}/manifest.json#requirement`], observedAt: manifest.created_at });
        const prepared = prepareDesignRequest({ ...initialDesignRequestOptions(root, frameworkRoot, manifest), targets: ['app/index.ets'] });
        const observation: InitialDesignObservation = { kind: 'author', blueprintPath,
          candidatesPath: path.join(path.dirname(blueprintPath), 'change-unit-candidates.json'), issues: [],
          request: { frame: 'small', prepared } };
        Object.assign(observations, {
          readIndependentRequestExpectations: () => ({ items: [{ source_ref: 'doc/request.md', initial_state: '已进入应用', action: '查看提示',
            expected_result: '显示就绪', close_condition: '可以看到就绪提示' }], sources: [], interpretations: [], invokeId: 'source', providerSessionId: 'independent' }),
          readIndependentDesignComparison: () => undefined,
        });
        const designPrompt = initialDesignAuthorInstruction({ projectRoot: root, frameworkRoot, manifest, observation, autonomyAuthorized: true });
        assert.equal(designPrompt.includes('npm run check:component-blueprint'), !managed);
        writeHostFile(root, path.relative(root, observation.candidatesPath), '[]\n');
        const decompositionPrompt = initialDesignAuthorInstruction({ projectRoot: root, frameworkRoot, manifest,
          observation: { ...observation, kind: 'decompose', request: { frame: 'medium', prepared } }, autonomyAuthorized: true });
        assert.equal(decompositionPrompt.includes('npm run check:change-unit'), !managed);
        assert.match(decompositionPrompt, /独立方从原来源取得的现行预期/u);

        const control = ensureRunControl(runDir, manifest.run_id);
        const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'process', owner_id: 'fixture', pid: process.pid });
        assert(acquired.ok);
        try {
          const emit = (event: Record<string, unknown>) => fs.appendFileSync(born.eventsPath, JSON.stringify({
            ts: new Date().toISOString(), run_id: manifest.run_id, ...event,
          }) + '\n');
          emit({ type: 'run_start' });
          const runtime = new GoalPhaseRuntime();
          let prompt: string | undefined;
          runtime.invokeDesignOwner = async (_manifest, _root, _framework, _token, purpose, instruction, _guard, _emit, _continued, _accepted, label) => {
            assert.equal(purpose, 'author');
            assert.equal(label, 'work-unit-author');
            prompt = instruction;
            return { started: true, ok: true, handoff: true, detail: 'fixture stops before the native invocation' };
          };
          const result = await runtime.constructWorkUnit(manifest, root, frameworkRoot, acquired.token, emit, observation);
          assert.equal(result.status, 'handoff', JSON.stringify(result));
          assert(prompt);
          assert.match(prompt, /交回 JSON 的 tools/u);
          assert.match(prompt, /"operation":"ut","test_targets"/u);
          assert.match(prompt, /检查失败不授予设备维护权限/u);
          assert.equal(prompt.includes('本请求只通过受管能力执行命令'), managed);
          assert.equal(prompt.includes('需要即席自查 UT 时'), !managed);
          assert.equal(prompt.includes('即席自查的步骤文件和临时文件都放'), !managed);
        } finally {
          releaseRunOwner(runDir, acquired.token);
        }
      } finally {
        Object.assign(observations, { readIndependentRequestExpectations: readExpectations, readIndependentDesignComparison: readComparison });
        clearFrameworkConfigCache();
        fs.rmSync(root, { recursive: true, force: true });
      }
    },
  })));
}
