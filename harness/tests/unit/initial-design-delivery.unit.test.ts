import { putPlugin } from './extension-test-fixture';
import { beginUnitCase } from '../utils/unit-cases';
import { testCliArgs } from '../utils/test-cli-args';
import '../utils/transpile-only-env';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { execFile, execFileSync, spawn, spawnSync, type ExecFileException } from 'child_process';
import * as YAML from 'yaml';
import { provisionFrameworkUnder, git, writeHostFile } from '../utils/real-chain-host';
import { writeLocalConfig } from '../../scripts/utils/framework-local-config';
import { clearFrameworkConfigCache } from '../../config';
import type { UnitCaseResult } from '../run-unit';
import { runRuntimeTestChild, withRuntimeTest } from '../utils/runtime-test-control';

const ORIGINAL_BUDGET={max_total_turns:30,wall_clock_minutes:120,max_retries_per_phase:3};
const UNATTENDED={write_mode:'full-access' as const,approval_mode:'never' as const,timeout_seconds:900,max_turns:20};
const MODULE='02-Feature/Inbox',SOURCE_DIR=MODULE+'/src/main/ets';
type Project={root:string;frameworkRoot:string;harnessDir:string;feature:string;requirement:string;requirementSourceFiles:string[]};
async function withProject(run:(project:Project)=>void|Promise<void>, profile = 'hmos-app'):Promise<void>{
  const directory=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'initial-design-delivery-'))),root=path.join(directory,'host');
  const priorTrust=process.env.MAISON_GOAL_CHECKPOINT_DIR;process.env.MAISON_GOAL_CHECKPOINT_DIR=path.join(directory,'.trust');
  try{
    fs.mkdirSync(path.join(root,'doc/features'),{recursive:true});
    const framework=provisionFrameworkUnder(root, { inProcessOnly: true });
    fs.writeFileSync(path.join(root,'framework.config.json'),JSON.stringify({schema_version:'1.0',project_name:'InitialDesignControl',project_profile:{name:profile},active_workflow:'obligation-driven',features_dir:'doc/features',materialized_adapters:['claude']})+'\n');
    fs.copyFileSync(path.join(framework.frameworkRoot, 'templates/AGENTS.md.template'), path.join(root, 'CLAUDE.md'));
    writeLocalConfig(root,{schema_version:'1.0',agent_adapter:'claude'});clearFrameworkConfigCache();
    const requirement='为已有Inbox新增批量已读内部能力，完整完成设计、独立质询、实施与验收，保留已有单条已读行为。';
    const write=(file:string,value:string)=>{const absolute=path.join(root,file);fs.mkdirSync(path.dirname(absolute),{recursive:true});fs.writeFileSync(absolute,value);};
    write('doc/requirement.md',requirement+'\n');
    write(SOURCE_DIR+'/InboxStore.ets','export class InboxStore { markRead(id: string): boolean { return id.length > 0; } }\n');
    write(MODULE+'/index.ets',"export { InboxStore } from './src/main/ets/InboxStore';\n");
    write(MODULE+'/src/ohosTest/ets/test/InboxExisting.test.ets',"import { describe, it, expect } from '@ohos/hypium';\nexport default function inboxExisting(){describe('Inbox existing',()=>{it('existing boolean',0,()=>expect(true).assertTrue());});}\n");
    write('doc/request-input.yaml',YAML.stringify({feature:'inbox-batch-read',adapter:'claude',requirement,requirement_source_files:['doc/requirement.md'],budget:ORIGINAL_BUDGET,unattended:UNATTENDED,adapter_model_pin:{adapter:'claude',value:'claude-opus-5-5'}}));
    write('.gitignore','framework/\nframework.local.json\n.trust/\n');
    git(root,['init','-q','-b','main']);git(root,['add','-A']);
    git(root,['-c','user.name=Control Fixture','-c','user.email=control-fixture@test','commit','-qm','Original control inputs']);
    await run({root,...framework,feature:'inbox-batch-read',requirement,requirementSourceFiles:['doc/requirement.md']});
  }finally{
    for(const file of Object.keys(require.cache))if(file.startsWith(directory+path.sep))delete require.cache[file];
    clearFrameworkConfigCache();if(priorTrust===undefined)delete process.env.MAISON_GOAL_CHECKPOINT_DIR;else process.env.MAISON_GOAL_CHECKPOINT_DIR=priorTrust;
    assert(directory.startsWith(fs.realpathSync(os.tmpdir())+path.sep));fs.rmSync(directory,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
function publicCli(project:Project,script:string,args:string[]):Record<string,any>{
  const invoke=()=>spawnSync(process.execPath,[...testCliArgs(path.join(project.harnessDir, 'scripts', script + '.ts')), '--project-root',project.root,'--framework-root',project.frameworkRoot,'--feature',project.feature,...args],{cwd:project.harnessDir,encoding:'utf8',timeout:30_000});
  const result=script==='goal-mode-entry'?runRuntimeTestChild({root:project.root},invoke):invoke();
  assert.equal(result.status,0,`${script}: ${result.stderr}\n${result.stdout}\n${result.error??''}`);return JSON.parse(result.stdout.trim());
}
type SessionStep = (extra?: { requestPath?: string; report?: import('../../scripts/utils/session-execution-handoff').SessionExecutionReport }) =>
  ReturnType<typeof import('../../scripts/goal-mode-entry').runGoalModeSessionStep>;
async function nextDesignAuthor(next: SessionStep) {
  const first = await next();
  assert.equal(first.type, 'phase_execute_request');
  const path = (first.request as { path: string }).path;
  const request = JSON.parse(fs.readFileSync(path, 'utf8'));
  assert.equal(request.context.phase, 'initial-design-expectations');
  assert.equal(request.write_boundary.executionRole, 'verifier');
  assert(!request.context.instruction.includes('component-blueprint.yaml'));
  await next({ requestPath: path, report: { status: 'failed', phase: request.context.phase, details: '用例模拟原独立执行暂不可用。' } });
  return next();
}
const cases: Array<{ name: string; run(): void | Promise<void> }> = [{
  name: 'public Goal preview of review through UT cannot include a device test',
  async run() {
    await withProject(project => {
      const file = path.join(project.root, 'framework.config.json');
      const config = JSON.parse(fs.readFileSync(file, 'utf8'));
      fs.writeFileSync(file, JSON.stringify({ ...config, active_workflow: 'spec-driven' }));
      const preview = publicCli(project, 'goal-runner', ['--dry-run', '--start', 'review', '--end', 'ut']);
      assert.deepEqual(preview, { type: 'request_verification_preview', phases: ['review', 'ut'] });
      assert.deepEqual(fs.readdirSync(path.join(project.root, 'doc/features')), []);
    }, 'generic');
  },
}, {
  name: 'retired prepare-scope cannot issue a stage candidate or modify the project',
  async run() {
    await withProject(project => {
      const result = spawnSync(process.execPath, [...testCliArgs(path.join(project.harnessDir, 'scripts/goal-mode-entry.ts')),
        '--project-root', project.root, '--feature', project.feature, '--prepare-scope', '--requested-phases', 'review',
        '--requirement-file', 'doc/requirement.md'], { cwd: project.harnessDir, encoding: 'utf8', timeout: 15_000 });
      assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
      assert.match(result.stderr, /--prepare-scope.*--prepare-run/);
      assert.equal(execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], { cwd: project.root, encoding: 'utf8' }), '');
      assert.deepEqual(fs.readdirSync(path.join(project.root, 'doc/features')), []);
    }, 'generic');
  },
}, {
  name: 'generic public Goal starts independent source verification before the original design author',
  async run() {
    const { loadGoalRunManifestFromRun, isInitialDesignManifest } = require('../../scripts/utils/goal-manifest') as typeof import('../../scripts/utils/goal-manifest');
    const { GoalPhaseRuntime } = require('../../scripts/goal-phase-runtime') as typeof import('../../scripts/goal-phase-runtime');
    const { componentBlueprintPath } = require('../../scripts/utils/component-blueprint-path') as typeof import('../../scripts/utils/component-blueprint-path');
    const { REQUEST_EXPECTATIONS_PHASE, independentExpectationProblems, readIndependentRequestExpectations,
      expectationFromCorrection, readExpectationCorrections } = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
    await withProject(async project => {
      const { root: projectRoot, frameworkRoot, feature, requirement, requirementSourceFiles } = project;
      const quoted = '保留已有单条已读行为';
      const shared = '批量处理时，不能修改本次未选中的消息';
      const exportsReport = '在应用中点击导出后生成消息清单';
      const runDirections = '请无人值守推进，实际执行授权的检查，结束后汇报进展。';
      const source = [requirement, '#### 批量操作：', `6.${quoted}，${shared}。`, '#### 导出页', `- 4）${exportsReport}。`,
        '布局参见 doc/result-reference.png。', runDirections].join('\n');
      const image = 'doc/result-reference.png';
      fs.writeFileSync(path.join(projectRoot, requirementSourceFiles[0]), source);
      fs.writeFileSync(path.join(projectRoot, image), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/uUAAAAASUVORK5CYII=', 'base64'));
      const prepared = publicCli(project, 'goal-mode-entry', ['--prepare-run', '--run-mode', 'attended', '--adapter', 'claude',
        '--run-id', 'independent-source-first', '--requirement-file', requirementSourceFiles[0]]);
      const manifest = loadGoalRunManifestFromRun(projectRoot, prepared.run_id, { feature });
      assert(isInitialDesignManifest(manifest));
      assert(manifest.requirement_source_files?.includes(requirementSourceFiles[0]));
      const observed: string[] = [];
      const item = { source_ref: 'doc/requirement.md', initial_state: '两条未读', action: '执行批量已读',
        expected_result: '两条记录均读', close_condition: '两个状态均为已读，单条已读仍可操作。等待交付汇报。' };
      const assumption = '在一组两条未读的样例中';
      const label = `批量操作6：“${quoted}”`;
      const limitation = `批量操作6：“${shared}”`;
      const anchored = { ...item, initial_state: assumption, source_requirements: [label, limitation], model_assumptions: [assumption] };
      const exportLabel = `导出页4：“${exportsReport}”`;
      const exportItem = { ...item, action: '点击应用里的导出', expected_result: '产品生成消息清单', close_condition: '产品生成消息清单。',
        source_requirements: [exportLabel], model_assumptions: ['判据没有写过这个条件'] };
      const imageObject = '列表右侧显示选择标记';
      const imageItem = { ...item, source_ref: image, expected_result: imageObject, close_condition: imageObject, source_requirements: [imageObject] };
      const wrongSection = `导出页4：“${quoted}”`;
      const invented = '原用户没有写过这条额外摘录';
      const mixed = { ...anchored, source_requirements: [label, limitation, wrongSection, invented, `图源 ${image} ${imageObject}`] };
      const runtime = new GoalPhaseRuntime({
        args: ['--project-root', projectRoot, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id, '--foreground-ok'],
        executor: { async execute(context) {
          observed.push(context.phase);
          const base = { phase: context.phase, stdout: '', stderr: '', command: 'source-first fixture' };
          if (context.phase === REQUEST_EXPECTATIONS_PHASE) {
            assert(!fs.existsSync(componentBlueprintPath(projectRoot, feature)));
            assert(context.instruction?.includes(requirement));
            assert(context.instruction?.includes(runDirections), 'the raw execution and reporting instructions remain visible');
            assert(context.instruction?.includes('用户明确要求本次实际做的动作仍须按授权执行'));
            assert(context.instruction?.includes('产品自身执行操作或生成报告'));
            assert(!context.instruction?.includes('component-blueprint.yaml'));
            assert.equal(context.executionRole, 'verifier');
            const items = [mixed, { ...exportItem, source_requirements: exportLabel }, imageItem];
            return { ...base, status: 'passed', exitCode: 0, provider_session_id: 'independent-native', readonly_enforced: true,
              stdout: JSON.stringify({ type: 'result', subtype: 'success', session_id: 'independent-native',
                result: JSON.stringify({ items, interpretations: [] }) }) };
          }
          assert.equal(context.phase, 'initial-design-author');
          assert(context.instruction?.includes(item.close_condition), 'the original author sees the observable closure');
          return { ...base, status: 'waiting', exitCode: 1, details: '测试在原作者拿到当前材料后停止。' };
        } },
      });
      await withRuntimeTest({ root: projectRoot }, () => runtime.run());
      assert.deepEqual(observed, [REQUEST_EXPECTATIONS_PHASE, 'initial-design-author']);
      const retained = readIndependentRequestExpectations(projectRoot, manifest);
      assert(retained);
      const { model_assumptions: _ignored, ...unannotatedExport } = exportItem;
      const { model_assumptions: _unverified, ...unannotatedBatch } = anchored;
      assert.deepEqual(retained.items, [{ ...unannotatedBatch, source_requirements: [quoted, shared] },
        { ...unannotatedExport, source_requirements: [exportsReport] }, imageItem]);
      assert.deepEqual([...retained.conditionProblems!.keys()], [0]);
      const diagnostic = retained.conditionProblems!.get(0)!;
      for (const fragment of [wrongSection, invented, imageObject, '请引用实际图件']) assert(diagnostic.includes(fragment), fragment);
      assert(!diagnostic.includes(label), 'valid excerpts are not reported as unlocated');
      assert.equal(independentExpectationProblems(projectRoot, manifest), undefined);
      const previous = [retained.items[0]];
      const correction = { ...anchored, expectation: 0, source_anchor: label, misread_condition: '等待交付汇报',
        expected_result: `所选记录均读，${shared}`, close_condition: `所选状态均为已读，单条仍可读；${shared}。`,
        reason: '用户要求运行结束后给出汇报，应用行为按批量操作原句验收。' };
      const revised = readExpectationCorrections([correction], retained.sources, [0], previous);
      assert.deepEqual([...revised.problems], []);
      assert.equal(revised.changes[0].source_anchor, quoted);
      const corrected = expectationFromCorrection(retained.items[0], revised.changes[0]);
      assert.equal(corrected?.close_condition, correction.close_condition);
      assert.deepEqual(corrected?.source_requirements, [quoted, shared]);
      const badAnchor = readExpectationCorrections([{ ...correction, source_anchor: wrongSection }], retained.sources, [0], previous);
      assert(badAnchor.problems.get(0)?.includes(wrongSection));
      const weakened = { ...correction, source_requirements: [label, '修改本次未选中的消息'] };
      const weaker = readExpectationCorrections([weakened], retained.sources, [0], previous);
      assert.equal(expectationFromCorrection(retained.items[0], weaker.changes[0]), undefined, 'an inner quote cannot replace a recorded user limitation');
      const result = path.join(projectRoot, manifest.report_dir, 'phases', REQUEST_EXPECTATIONS_PHASE, retained!.invokeId, 'design-result.json');
      const original = fs.readFileSync(result);
      fs.appendFileSync(result, '\n');
      assert.equal(readIndependentRequestExpectations(projectRoot, manifest), undefined, 'a replacement file cannot become the independent return');
      fs.writeFileSync(result, original);
      fs.appendFileSync(path.join(projectRoot, requirementSourceFiles[0]), '后来的来源变更');
      assert.equal(readIndependentRequestExpectations(projectRoot, manifest), undefined);
    }, 'generic');
  },
}, {
  name: 'new Goal verification rejects standalone options before birth while standalone and normal verification keep their inputs',
  async run() {
    const { GoalPhaseRuntime } = require('../../scripts/goal-phase-runtime') as typeof import('../../scripts/goal-phase-runtime');
    await withProject(async project => {
      const source = SOURCE_DIR + '/InboxStore.ets';
      const test = MODULE + '/src/ohosTest/ets/test/InboxExisting.test.ets';
      const launch = 'doc/request-input.yaml';
      const manifestPath = path.join(project.root, launch);
      const input = YAML.parse(fs.readFileSync(manifestPath, 'utf8'));
      fs.writeFileSync(manifestPath, YAML.stringify({ ...input, requested_phases: ['ut'] }));
      const inputBytes = fs.readFileSync(manifestPath);
      const targetArgs = ['--target', source, '--test-target', test, '--allow-test-write', test, '--report-dir', 'doc/scope-probe'];
      const standaloneOptions = [...targetArgs, '--cases', 'doc/cases.md', '--test-plan', 'doc/testing.md', '--request-file', 'doc/phase.json'];
      const goalVerification = ['--completion-target', 'verification', '--manifest', launch];
      const common = ['--project-root', project.root, '--framework-root', project.frameworkRoot, '--feature', project.feature];
      const prepare = ['--prepare-run', '--run-mode', 'attended'];
      for (const [entry, entryArgs] of [['goal-mode-entry', prepare], ['goal-runner', ['--dry-run']]] as const) {
        const failed = spawnSync(process.execPath, [
          ...testCliArgs(path.join(project.harnessDir, 'scripts', entry + '.ts')), ...common, ...entryArgs, ...goalVerification, ...standaloneOptions,
        ], { cwd: project.harnessDir, encoding: 'utf8', timeout: 20_000 });
        assert.equal(failed.status, 1, failed.stderr || failed.stdout);
        for (const option of standaloneOptions.filter(value => value.startsWith('--'))) assert(failed.stderr.includes(option), failed.stderr);
        assert.match(failed.stderr, /单阶段.*--requested-phases/u);
      }
      let dispatches = 0;
      const runtime = new GoalPhaseRuntime({ args: [...common, ...goalVerification, '--test-target', test],
        executor: { async execute(context) {
          dispatches += 1;
          return { phase: context.phase, status: 'waiting', exitCode: 1, stdout: '', stderr: '', command: 'disallowed fixture dispatch' };
        } } });
      await assert.rejects(runtime.run(), /--test-target.*单阶段/u);
      assert.equal(dispatches, 0);
      assert.deepEqual(fs.readdirSync(path.join(project.root, 'doc/features')), []);
      assert.deepEqual(fs.readFileSync(manifestPath), inputBytes);

      const standalone = publicCli(project, 'goal-mode-entry', [...prepare, '--requested-phases', 'ut', ...targetArgs]);
      assert.equal(standalone.type, 'request_verification_prepared');
      const request = JSON.parse(fs.readFileSync(standalone.requests[0].requestFile, 'utf8'));
      assert.deepEqual(request.targets, { files: [source], tests: [test] });
      assert.deepEqual(request.allowed_test_writes, [test]);
      assert.equal(standalone.requests[0].reportDir, path.join(project.root, 'doc/scope-probe'));
      assert.deepEqual(publicCli(project, 'goal-runner', ['--dry-run', '--requested-phases', 'ut', ...targetArgs]),
        { type: 'request_verification_preview', phases: ['ut'] });
      const requestPhase = require('../../scripts/utils/request-phase') as typeof import('../../scripts/utils/request-phase');
      const originalRunExplicitRequest = requestPhase.runExplicitRequest;
      let forwarded: Parameters<typeof requestPhase.runExplicitRequest>[0]['args'] | undefined;
      try {
        Object.assign(requestPhase, { runExplicitRequest: async (options: Parameters<typeof originalRunExplicitRequest>[0]) => {
          forwarded = options.args;
          return 0;
        } });
        assert.equal(await new GoalPhaseRuntime({ args: [...common, '--adapter', 'claude', '--requested-phases', 'ut', ...standaloneOptions] }).run(), 0);
      } finally {
        Object.assign(requestPhase, { runExplicitRequest: originalRunExplicitRequest });
      }
      for (let index = 0; index < standaloneOptions.length; index += 2) {
        assert.equal(forwarded?.[standaloneOptions[index].slice(2)], standaloneOptions[index + 1]);
      }

      const accepted = publicCli(project, 'goal-mode-entry', [...prepare, ...goalVerification, '--verify-built-candidate-with-install']);
      const manifest = JSON.parse(fs.readFileSync(accepted.manifest, 'utf8'));
      assert.equal(accepted.type, 'goal_run_prepared');
      assert.deepEqual(manifest.initial_design.requested_phases, ['ut']);
      assert.equal(manifest.initial_design.verify_built_candidate_with_install, true);
      assert.deepEqual(manifest.requirement_source_files, input.requirement_source_files);
      assert.deepEqual(fs.readFileSync(manifestPath), inputBytes);
    }, 'generic');
  },
}, {
  name: 'product Goal birth and continuation reject the standalone file options instead of silently losing them',
  async run() {
    const { GoalPhaseRuntime } = require('../../scripts/goal-phase-runtime') as typeof import('../../scripts/goal-phase-runtime');
    await withProject(async project => {
      const source = SOURCE_DIR + '/InboxStore.ets';
      const test = MODULE + '/src/ohosTest/ets/test/InboxExisting.test.ets';
      const targetOptions = ['--target', source, '--test-target', test];
      const requirement = ['--requirement', '实现记录标题可见，完整完成本次交付。'];
      const prepare = ['--prepare-run', '--run-mode', 'attended', '--adapter', 'claude'];
      const common = ['--project-root', project.root, '--framework-root', project.frameworkRoot, '--feature', project.feature];
      const runEntry = (entry: string, args: string[]) => spawnSync(process.execPath, [
        ...testCliArgs(path.join(project.harnessDir, 'scripts', entry + '.ts')), ...common, ...args, ...targetOptions,
      ], { cwd: project.harnessDir, encoding: 'utf8', timeout: 20_000 });
      const assertUnsupported = (value: ReturnType<typeof runEntry>) => {
        assert.equal(value.status, 1, value.stderr || value.stdout);
        assert.match(value.stderr, /--target、--test-target.*单阶段/u);
      };
      assertUnsupported(runEntry('goal-mode-entry', [...prepare, ...requirement]));
      assertUnsupported(runEntry('goal-runner', ['--dry-run', ...requirement]));
      let calls = 0;
      const runtime = (args: string[]) => new GoalPhaseRuntime({ args: [...common, ...args, ...targetOptions],
        executor: { async execute(context) {
          calls++;
          return { phase: context.phase, status: 'waiting', exitCode: 1, stdout: '', stderr: '', command: 'inert product fixture' };
        } } });
      await assert.rejects(runtime(requirement).run(), /--test-target.*单阶段/u);
      assert.deepEqual(fs.readdirSync(path.join(project.root, 'doc/features')), []);

      const prepared = publicCli(project, 'goal-mode-entry', [...prepare, ...requirement]);
      assert.equal(prepared.type, 'goal_run_prepared');
      const manifestBytes = fs.readFileSync(prepared.manifest);
      assertUnsupported(runEntry('goal-mode-entry', ['--next', '--run-mode', 'attended', '--run-id', prepared.run_id]));
      await assert.rejects(runtime(['--resume', prepared.run_id]).run(), /--test-target.*单阶段/u);
      assert.deepEqual(fs.readFileSync(prepared.manifest), manifestBytes);
      assert.equal(calls, 0);
    }, 'generic');
  },
}, {
  name: 'public verify-existing uses only independent roles and preserves the same result on resume',
  async run() {
    const runtimeModule = require('../../scripts/goal-phase-runtime') as typeof import('../../scripts/goal-phase-runtime');
    const { isInitialDesignManifest, loadGoalRunManifestFromRun } = require('../../scripts/utils/goal-manifest') as typeof import('../../scripts/utils/goal-manifest');
    const { projectInitialDesignDelivery } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
    const { componentBlueprintPath } = require('../../scripts/utils/component-blueprint-path') as typeof import('../../scripts/utils/component-blueprint-path');
    await withProject(async ({ root: projectRoot, frameworkRoot, feature, ...project }) => {
      const sourceFile = 'doc/verify.md';
      const source = '只核验已有 markRead：空 id 调用返回 true。';
      fs.writeFileSync(path.join(projectRoot, sourceFile), source);
      const prepared = publicCli({ ...project, root: projectRoot, frameworkRoot, feature }, 'goal-mode-entry', [
        '--prepare-run', '--run-mode', 'attended', '--adapter', 'claude', '--requirement-file', sourceFile,
        '--completion-target', 'verification', '--requested-phases', 'review',
      ]);
      const manifest = loadGoalRunManifestFromRun(projectRoot, prepared.run_id, { feature });
      assert(isInitialDesignManifest(manifest));
      assert.deepEqual(manifest.initial_design.requested_phases, ['review']);
      const repeat = publicCli({ ...project, root: projectRoot, frameworkRoot, feature }, 'goal-mode-entry', [
        '--prepare-run', '--run-mode', 'attended', '--adapter', 'claude', '--requirement-file', sourceFile,
        '--completion-target', 'verification', '--requested-phases', 'review,review',
      ]);
      assert.equal(repeat.run_id, manifest.run_id);
      const runDir = path.resolve(projectRoot, manifest.report_dir);
      const before = fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8');
      for (const [script, transport] of [
        ['goal-mode-entry', ['--prepare-run', '--run-mode', 'attended']], ['goal-runner', ['--detach']],
      ] as const) {
        const result = runRuntimeTestChild({ root: projectRoot }, () => spawnSync(process.execPath, [
          ...testCliArgs(path.join(project.harnessDir, 'scripts', `${script}.ts`)), '--project-root', projectRoot,
          '--feature', feature, '--adapter', 'claude', '--requirement-file', sourceFile,
          '--completion-target', 'verification', '--requested-phases', 'testing', ...transport,
        ], { cwd: project.harnessDir, encoding: 'utf8', timeout: 20_000 }));
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /不同交付终点或核验范围/);
      }
      assert.equal(fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf8'), before);
      assert(!fs.existsSync(path.join(runDir, 'detach.log')));
      const calls: string[] = [];
      const userCondition = '空 id 调用返回 true';
      const unlocated = '图源 doc/another-reference.png 的状态标记';
      const misread = '等待交付汇报';
      const item = { source_ref: sourceFile, initial_state: '现有实现', action: '调用 markRead(空字符串)',
        expected_result: '返回 true', close_condition: `按空字符串实际返回值判定，${misread}。`, source_requirements: [userCondition, unlocated] };
      const correction = { ...item, expectation: 0, source_anchor: userCondition, reason: '本条原文只要求核验返回值。',
        close_condition: '按空字符串实际返回值判定', source_requirements: userCondition, misread_condition: misread };
      const evidence = `${SOURCE_DIR}/InboxStore.ets#return id.length > 0;`;
      const runtime = new runtimeModule.GoalPhaseRuntime({
        args: ['--project-root', projectRoot, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id],
        executor: { async execute(context) {
          calls.push(context.phase);
          assert.equal(context.executionRole, 'verifier');
          assert(['initial-design-expectations', 'work-unit-verifier'].includes(context.phase));
          let result: object;
          if (context.phase === 'initial-design-expectations') result = { items: [item], interpretations: [] };
          else if (calls.length === 2) {
            assert(context.instruction?.includes(`独立预期 0：原件 ${sourceFile} 中找不到`));
            assert(context.instruction?.includes(unlocated));
            const material = context.workInput!.material.segments.at(-1) as { expectations: Array<{ source_requirements?: string[] }> };
            assert.deepEqual(material.expectations[0].source_requirements, [userCondition]);
            result = { tools: [], corrections: [correction] };
          } else {
            assert.equal(calls.length, 3);
            assert(!context.instruction?.includes(unlocated));
            const material = context.workInput!.material.segments.at(-1) as { expectations: Array<{ close_condition: string }> };
            assert.equal(material.expectations[0].close_condition, correction.close_condition);
            result = { results: [{ expectation: 0, status: 'counterexample', actual: '空字符串的 length 是 0，该表达式返回 false', evidence: [evidence] }] };
          }
          return { phase: context.phase, status: 'passed', exitCode: 0, stderr: '', command: 'verify-existing fixture',
            provider_session_id: 'independent-native', readonly_enforced: true,
            stdout: JSON.stringify({ type: 'result', subtype: 'success', session_id: 'independent-native', result: JSON.stringify(result) }) };
        } },
      });
      const verified = await withRuntimeTest({ root: projectRoot }, () => runtime.run());
      assert.equal(verified, 0, fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8').split('\n').filter(line => line.includes('phase_write_violation')).join('\n')
        || JSON.stringify(projectInitialDesignDelivery({ projectRoot, frameworkRoot, manifest })));
      assert.deepEqual(calls, ['initial-design-expectations', 'work-unit-verifier', 'work-unit-verifier']);
      const view = projectInitialDesignDelivery({ projectRoot, frameworkRoot, manifest });
      assert.equal(view.completion_target, 'verification');
      assert.equal(view.complete, false);
      const report = fs.readFileSync(path.join(runDir, 'goal-report.md'), 'utf8');
      assert.match(report, /状态：核验已完成/);
      assert.match(report, /独立结论：满足 0 项，反例 1 项，缺证 0 项/);
      assert.match(report, /独立预期 0（反例）[\s\S]*返回 false/);
      assert(!fs.existsSync(componentBlueprintPath(projectRoot, feature)));
      assert.equal(await withRuntimeTest({ root: projectRoot }, () => runtime.run()), 0);
      assert.equal(calls.length, 3);
    }, 'generic');
  },
}, {
  name: 'public verification retains a counterexample and puts an author-only observation back at the authorization boundary',
  async run() {
    const { GoalPhaseRuntime } = require('../../scripts/goal-phase-runtime') as typeof import('../../scripts/goal-phase-runtime');
    const { loadGoalRunManifestFromRun } = require('../../scripts/utils/goal-manifest') as typeof import('../../scripts/utils/goal-manifest');
    await withProject(async ({ root, frameworkRoot, feature, ...project }) => {
      const sourceFile = 'doc/verify.md';
      fs.writeFileSync(path.join(root, sourceFile), '只核验已有实现。空 id 应返回 true，另需取得持久化值的观察。');
      const prepared = publicCli({ ...project, root, frameworkRoot, feature }, 'goal-mode-entry', [
        '--prepare-run', '--run-mode', 'attended', '--adapter', 'claude', '--requirement-file', sourceFile,
        '--completion-target', 'verification', '--requested-phases', 'review',
      ]);
      const manifest = loadGoalRunManifestFromRun(root, prepared.run_id, { feature });
      const runDir = path.resolve(root, manifest.report_dir);
      const calls: string[] = [];
      const item = { source_ref: sourceFile, initial_state: '现有实现', action: '调用 markRead(空字符串)',
        expected_result: '返回 true', close_condition: '按空字符串实际返回值判定' };
      const runtime = new GoalPhaseRuntime({
        args: ['--project-root', root, '--framework-root', frameworkRoot, '--feature', feature, '--resume', manifest.run_id],
        executor: { async execute(context) {
          calls.push(context.phase);
          assert.equal(context.executionRole, 'verifier');
          const result = context.phase === 'initial-design-expectations'
            ? { items: [item, { ...item, action: '核对保存后的持久化值', expected_result: '能取得持久化值', close_condition: '取得实际保存值' }], interpretations: [] }
            : { results: [{ expectation: 0, status: 'counterexample', actual: '空字符串返回 false', evidence: [`${SOURCE_DIR}/InboxStore.ets#return id.length > 0;`] },
              { expectation: 1, status: 'missing_evidence', actual: '现有原件没有保存后的值，缺少能读回该值的断言', evidence: [], author_action: true }] };
          return { phase: context.phase, status: 'passed', exitCode: 0, stderr: '', command: 'verify-existing fixture',
            provider_session_id: 'independent-native', readonly_enforced: true,
            stdout: JSON.stringify({ type: 'result', subtype: 'success', session_id: 'independent-native', result: JSON.stringify(result) }) };
        } },
      });
      assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 1);
      assert.deepEqual(calls, ['initial-design-expectations', 'work-unit-verifier']);
      const report = JSON.parse(fs.readFileSync(path.join(runDir, 'goal-report.json'), 'utf8'));
      assert.equal(report.status, 'HALTED');
      assert.equal(report.complete, false);
      assert.equal(report.current_disposition.verificationComplete, false);
      assert.equal(report.recovery.run_wait_kind, 'human');
      assert.deepEqual(report.current_disposition.workUnitResults.map((row: { status: string }) => row.status), ['counterexample', 'missing_evidence']);
      const markdown = fs.readFileSync(path.join(runDir, 'goal-report.md'), 'utf8');
      assert.match(markdown, /负责方 原授权方/);
      assert.match(markdown, /独立预期 1（缺证）[\s\S]*缺少能读回该值的断言/);
      const { readInitialDesignPresentation } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
      const { loadAuthoritativeEvents } = require('../../scripts/utils/goal-runner-phase') as typeof import('../../scripts/utils/goal-runner-phase');
      const events = loadAuthoritativeEvents(path.join(runDir, 'events.jsonl'));
      const stop = [...events].reverse().find(event => event.type === 'run_end');
      assert(stop);
      const sourceDetail = '已取得本单原件。原用户请求到取材为止。';
      const presentation = readInitialDesignPresentation(root, feature, manifest.run_id, report.current_disposition.candidateSha256,
        events.map(event => event === stop ? { ...stop, error: sourceDetail, halt_guidance: sourceDetail } : event));
      assert.equal(presentation?.wait?.causes[0].detail, sourceDetail);
      assert.notEqual(presentation?.wait?.causes[0].step, '核验授权');
    }, 'generic');
  },
}, {
  name: '3ec91fa7 same native followup selects original run transport only when the request is identified',
  async run() {
    const entry = require('../../scripts/goal-mode-entry') as typeof import('../../scripts/goal-mode-entry');
    const runtime = require('../../scripts/goal-phase-runtime') as typeof import('../../scripts/goal-phase-runtime');
    const projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-followup-')));
    const frameworkRoot = path.resolve(__dirname, '../../..');
    const sid = 'user-transport-followup';
    const home = path.join(projectRoot, 'native-claude');
    const file = path.join(home, 'projects', 'fixture', sid + '.jsonl');
    const environment = {
      CLAUDE_CONFIG_DIR: home,
      CLAUDE_CODE_SESSION_ID: sid,
      MAISON_GOAL_CHECKPOINT_DIR: path.join(projectRoot, '.trust'),
    };
    const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
    try {
      Object.assign(process.env, environment);
      const requirement = '为 Inbox 新增批量已读，完成设计、独立质询、实施与验收，保留已有单条已读行为。';
      writeHostFile(projectRoot, 'framework.config.json', JSON.stringify({
        schema_version: '1.0', project_name: 'NativeFollowup', project_profile: { name: 'hmos-app' },
        materialized_adapters: ['claude'], active_workflow: 'obligation-driven', features_dir: 'doc/features',
        paths: { state_file: 'doc/.current-phase.json' },
      }));
      writeHostFile(projectRoot, 'CLAUDE.md', '# Host fixture\n');
      writeHostFile(projectRoot, 'doc/requirement.md', requirement + '\n');
      writeLocalConfig(projectRoot, { schema_version: '1.0', agent_adapter: 'claude' });
      git(projectRoot, ['init', '-q', '-b', 'main']);
      git(projectRoot, ['add', 'CLAUDE.md', 'framework.config.json', 'doc/requirement.md']);
      git(projectRoot, ['-c', 'user.name=Control Fixture', '-c', 'user.email=control-fixture@test', 'commit', '-qm', 'Original request']);

      fs.mkdirSync(path.dirname(file), { recursive: true });
      const user = (uuid: string, content: string) => fs.appendFileSync(file, JSON.stringify({
        type: 'user', uuid, sessionId: sid, cwd: projectRoot, timestamp: new Date().toISOString(),
        message: { role: 'user', content },
      }) + '\n');
      user('origin', requirement + '\n我会看着。');
      const options = { projectRoot, frameworkRoot, feature: 'inbox-batch-read',
        runId: 'followup-transport-original', adapter: 'claude', runMode: 'attended' };
      entry.prepareGoalModeRun({ ...options, requirement, requirementSourceFiles: ['doc/requirement.md'], sessionRef: file + '#origin' });

      const next = () => withRuntimeTest({ root: projectRoot }, () => entry.runGoalModeSessionStep(options));
      const launches: string[][] = [];
      runtime.__testing_setDetachSpawn(((_file: string, args: string[]) => {
        launches.push([...args]);
        return spawn(process.execPath, ['-e', 'process.exit(7)'], { windowsHide: true });
      }) as unknown as typeof spawn);

      user('unbound-followup', '我离开一会，继续跑。');
      const retained = await next();
      assert.equal(launches.length, 0, 'a native message without original identity does not grant transport');
      assert.equal(retained.type, 'phase_execute_request');
      assert.equal(retained.run_id, options.runId);
      const request = (retained.request as { path: string }).path;
      const requestBytes = fs.readFileSync(request);

      user('bound-followup', '继续同一份 ' + options.runId + ' 已签请求。我离开一会，继续跑。');
      const transferred = await next();
      assert.equal(launches.length, 1);
      assert.equal(launches[0][launches[0].indexOf('--resume') + 1], options.runId);
      assert.equal(transferred.type, 'goal_detach_result');
      assert.equal(transferred.run_id, options.runId);
      assert.deepEqual(fs.readFileSync(request), requestBytes, 'transport handoff preserves the original signed request');
    } finally {
      runtime.__testing_setDetachSpawn(null);
      clearFrameworkConfigCache();
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      fs.rmSync(projectRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  },
}, {
  name: '8f2c6b91 followup OpenCode public prepare reads variant from frontend with only a source directory',
  async run() {
    await withProject(project => {
      const file = path.join(project.root, 'frontend-export.json'), config = path.join(project.root, 'native-home/.config/opencode');
      fs.mkdirSync(config, { recursive: true });
      fs.writeFileSync(file, JSON.stringify({ info: { id: 'session-export', directory: project.root }, messages: [{ info: { id: 'message-export', role: 'user',
        model: { providerID: 'fixture', modelID: 'model', variant: 'high' } } }] }));
      const prepared = publicCli(project, 'goal-mode-entry', ['--prepare-run', '--run-mode', 'attended', '--adapter', 'opencode',
        '--requirement-file', 'doc/requirement.md', '--frontend-request-file', file, '--frontend-session-id', 'session-export',
        '--frontend-request-id', 'message-export', '--adapter-model-config', config]);
      const manifest = JSON.parse(fs.readFileSync(prepared.manifest, 'utf8'));
      assert.deepEqual(manifest.adapter_model_pin, { adapter: 'opencode', value: 'fixture/model', source: 'frontend', provider: 'fixture', reasoning_effort: 'high', config_source: config });
      assert(!fs.readFileSync(path.join(path.dirname(prepared.manifest), 'events.jsonl'), 'utf8').includes('agent_invoke_start'));
    });
  },
}, {
  name: 'DSH 新任务预览按最终选定模型核对真实来源，已有任务不受无关前台模型影响',
  async run() {
    await withProject(project => {
      const home = path.join(project.root, '.dsh-fixture'), profile = path.join(home, 'profiles/desktop'), source = path.join(profile, 'cordis.patch.yml');
      const configFile = path.join(project.root, 'framework.config.json');
      fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, 'utf8')), materialized_adapters: ['claude', 'deepseek-harness'] }));
      writeLocalConfig(project.root, { schema_version: '1.0', agent_adapter: 'deepseek-harness' });
      fs.copyFileSync(path.join(project.root, 'CLAUDE.md'), path.join(project.root, 'AGENTS.md'));
      fs.mkdirSync(profile, { recursive: true });
      fs.writeFileSync(source, '[]\n');
      fs.writeFileSync(path.join(home, 'cordis.patch.yml'), YAML.stringify([{ id: 'llm-pi-ai', config: { providers: { fixture: {
        api: 'openai-completions', baseURL: 'https://fixture.invalid/v1', apiKeyEnv: 'FIXTURE_KEY', models: [{ id: 'vendor/home-model', contextWindow: 1000, input: ['text'] }] } } } }]));
      const session = 'session-preview', file = path.join(home, 'sessions/project', session, 'session.v4.jsonl.zstd');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const select = (model: string) => fs.writeFileSync(file, Buffer.concat([{ type: 'session/header', data: { id: session, cwd: project.root } },
        { type: 'request/header', seq: 1, data: { header: { config: { provider: 'fixture', model } } } }]
        .map(row => (zlib as any).zstdCompressSync(Buffer.from(JSON.stringify(row) + '\n')))));
      const env = { DSH_SESSION_ID: session, DSH_HOME: home, DSH_PROFILE_DIR: profile };
      const prior = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
      Object.assign(process.env, env);
      try {
        const request = ['--adapter', 'deepseek-harness', '--requirement-file', 'doc/requirement.md'];
        const explicit = (model: string) => ['--adapter-model', model, '--adapter-provider', 'fixture', '--adapter-model-config', source];
        const refused = (args: string[]) => {
          const result = spawnSync(process.execPath, [...testCliArgs(path.join(project.harnessDir, 'scripts/goal-runner.ts')), '--project-root', project.root,
            '--framework-root', project.frameworkRoot, '--feature', project.feature, '--dry-run', ...request, ...args], { cwd: project.harnessDir, encoding: 'utf8', timeout: 30_000 });
          assert.notEqual(result.status, 0, result.stdout);
          assert.match(result.stderr, /已声明该 provider，但其中没有该模型/);
        };
        select('vendor/home-model');
        const implicit = publicCli(project, 'goal-runner', ['--dry-run', ...request]);
        assert.equal(implicit.adapter_model_pin.value, 'vendor/home-model');
        assert.equal(implicit.adapter_model_pin.config_source, source);
        assert.match(implicit.adapter_model_pin.route_identity, /^[a-f0-9]{64}$/);
        select('undeclared-model');
        assert.equal(publicCli(project, 'goal-runner', ['--dry-run', ...request, ...explicit('vendor/home-model')]).adapter_model_pin.route_identity,
          implicit.adapter_model_pin.route_identity, '显式选定的模型不受前台无效模型影响');
        refused([]);
        select('vendor/home-model');
        refused(explicit('undeclared-model'));
        assert.deepEqual(fs.readdirSync(path.join(project.root, 'doc/features')), [], '预览不写入任务');
        const prepared = publicCli(project, 'goal-mode-entry', ['--prepare-run', '--run-mode', 'attended', ...request]);
        const pin = JSON.parse(fs.readFileSync(prepared.manifest, 'utf8')).adapter_model_pin;
        assert.equal(pin.route_identity, implicit.adapter_model_pin.route_identity);
        select('undeclared-model');
        assert.deepEqual(publicCli(project, 'goal-runner', ['--dry-run', ...request]).adapter_model_pin, pin, '已有任务沿用原绑定');
      } finally { for (const [key, value] of Object.entries(prior)) if (value === undefined) delete process.env[key]; else process.env[key] = value; }
    });
  },
},  {
  name: '8f2c6b91 detached launcher treats explicit new run-id as birth and captures the pin before controlled child startup',
  async run() {
    await withProject(async project => {
      const runtime = require(path.join(project.harnessDir, 'scripts/goal-phase-runtime')) as typeof import('../../scripts/goal-phase-runtime');
      const before = process.argv, id = 'new-detached-model-task'; let spawns = 0;
      const configFile = path.join(project.root, 'framework.config.json');
      fs.writeFileSync(configFile, JSON.stringify({ ...JSON.parse(fs.readFileSync(configFile, 'utf8')), materialized_adapters: ['claude'] }));
      fs.writeFileSync(path.join(project.root, 'CLAUDE.md'), '# Controlled host entry\n');
      const runDir = path.join(project.root, 'doc/features', project.feature, 'goal-runs', id);
      assert(!fs.existsSync(path.join(runDir, 'manifest.json')));
      const args = ['--project-root', project.root, '--feature', project.feature, '--detach', '--run-id', id, '--adapter', 'claude',
        '--requirement-file', 'doc/requirement.md', '--adapter-model', 'claude-opus-5-5', '--adapter-provider', 'anthropic',
        '--adapter-model-config', path.join(project.root, 'native/settings.json')];
      runtime.__testing_setDetachSpawn(((_exec: string, childArgs: string[]) => {
        spawns++; const captured = JSON.parse(childArgs[childArgs.indexOf('--captured-model-pin') + 1]);
        assert.equal(captured.value, 'claude-opus-5-5'); assert.equal(captured.provider, 'anthropic');
        fs.writeFileSync(path.join(runDir, 'manifest.json'), JSON.stringify({ run_id: id }));
        fs.writeFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'run_start', run_id: id }) + '\n');
        return { pid: process.pid, exitCode: null, once: () => undefined, unref: () => undefined };
      }) as never);
      try {
        process.argv = [process.execPath, path.join(project.harnessDir, 'scripts/goal-runner.ts'), ...args];
        const result = await withRuntimeTest({ root: project.root }, () => runtime.main({ args }));
        assert.equal(result, 0); assert.equal(spawns, 1);
      } finally { process.argv = before; runtime.__testing_setDetachSpawn(null); }
    });
  },
}, {
  name: '8f2c6b91 backend initial author persists model mismatch and cold recovery excludes its native SID',
  async run() {
    await withProject(async project => {
      writeLocalConfig(project.root, { schema_version: '1.0', agent_adapter: 'claude' });
      const runtime = require(path.join(project.harnessDir, 'scripts/goal-phase-runtime')) as typeof import('../../scripts/goal-phase-runtime');
      const phases = require(path.join(project.harnessDir, 'scripts/utils/goal-phase-executor')) as typeof import('../../scripts/utils/goal-phase-executor');
      let calls = 0, observed: import('../../scripts/utils/goal-phase-executor').WorkUnitExecutionContext | undefined;
      const args = ['--project-root', project.root, '--feature', project.feature, '--adapter', 'claude', '--requirement-file', 'doc/requirement.md',
        '--foreground-ok', '--authorize-autonomy', '--adapter-model', 'claude-opus-5-5',
        '--adapter-provider', 'anthropic', '--adapter-model-config', path.join(project.root, 'native/settings.json')];
      const result = await withRuntimeTest({ root: project.root }, () => new runtime.GoalPhaseRuntime({ args, ownerKind: 'process', executor: {
        async execute(context) {
          if (context.phase === 'initial-design-expectations') return { status: 'failed', phase: context.phase, exitCode: 1,
            stdout: '', stderr: '', command: 'controlled-independent-failure' };
          calls++; observed = context; return { status: 'failed', phase: context.phase, exitCode: 1, stdout: '', stderr: '',
          command: 'controlled-model-result', provider_session_id: 'wrong-native-sid', model_binding_mismatch: 'controlled native provider mismatch' }; },
      } }).run());
      assert.notEqual(result, 0); assert.equal(calls, 1); assert(observed);
      const events = fs.readFileSync(path.join(observed.runDir, 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      const ended = events.find(event => event.type === 'agent_invoke_end' && event.phase === 'initial-design-author');
      assert.equal(ended.model_binding_mismatch, 'controlled native provider mismatch');
      const recovered = phases.observeWorkUnitProviderSession({ ...observed, attemptId: 'cold-model-retry' });
      assert(!('status' in recovered)); assert.equal(recovered.provider_session_id, undefined);
    });
  },
},  {
  name: 'f3b8e6a1 real public prepare CLI preserves the explicit user deadline and model pin while ignoring legacy quota fields',
  async run() {
    await withProject(project => {
      assert.deepEqual(fs.readdirSync(path.join(project.root, 'doc/features')), []);
      const inputPath = path.join(project.root, 'doc/request-input.yaml');
      const definition = YAML.parse(fs.readFileSync(inputPath, 'utf8'));
      definition.user_deadline_at = '2030-01-01T00:00:00.000Z';
      fs.writeFileSync(inputPath, YAML.stringify(definition));
      const inputBytes = fs.readFileSync(inputPath);
      const preview = publicCli(project, 'goal-runner', ['--manifest', 'doc/request-input.yaml', '--dry-run']);
      assert.equal(preview.type, 'design_preparation_required');
      assert.deepEqual(fs.readdirSync(path.join(project.root, 'doc/features')), []);
      const result = publicCli(project, 'goal-mode-entry', ['--prepare-run', '--manifest', 'doc/request-input.yaml', '--run-mode', 'attended']);
      assert.equal(result.type, 'goal_run_prepared');
      const manifest = JSON.parse(fs.readFileSync(result.manifest, 'utf8'));
      assert(manifest.initial_design);
      assert.equal(manifest.requirement, project.requirement);
      assert.deepEqual(manifest.requirement_source_files, ['doc/requirement.md']);
      assert.equal(manifest.user_deadline_at, definition.user_deadline_at);
      assert.equal(manifest.budget, undefined);
      assert.equal(manifest.unattended.timeout_seconds, undefined);
      assert.equal(manifest.unattended.max_turns, undefined);
      assert.equal(manifest.unattended.phase_timeout_seconds, undefined);
      assert.deepEqual(manifest.adapter_model_pin, { adapter: 'claude', value: 'claude-opus-5-5' });
      assert.equal(manifest.execution_scope, undefined);
      const events = fs.readFileSync(path.join(path.dirname(result.manifest), 'events.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line));
      assert.equal(events.filter(event => event.type === 'run_created').length, 1);
      assert(!events.some(event => event.type === 'agent_invoke_start'));
      assert(!fs.existsSync(path.join(project.root, 'doc/features', project.feature, 'blueprint')));
      assert.deepEqual(fs.readFileSync(inputPath), inputBytes, 'the source input definition is not mutated into runtime state');
    });
  },
},  {
  name: 'f3b8e6a1 an explicit review-only request retains its original responsibility and never births an initial-design root',
  async run() {
    await withProject(project => {
      const entry = require(path.join(project.harnessDir, 'scripts/goal-mode-entry')) as typeof import('../../scripts/goal-mode-entry');
      const manifests = require(path.join(project.harnessDir, 'scripts/utils/goal-manifest')) as typeof import('../../scripts/utils/goal-manifest');
      let prepared: ReturnType<typeof entry.prepareGoalModeRun> | undefined;
      try {
        prepared = entry.prepareGoalModeRun({ projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: project.feature, adapter: 'claude',
          runId: 'review-only', requirement: '只读审查现有 InboxStore 和 MemoryStorage 的单条 markRead 行为。仅交 review 本职结果，不做设计，不改产品，不声明完整交付。',
          startPhase: 'review', endPhase: 'review', requestedPhases: ['review'] });
      } catch (error) {
        assert(!String(error).includes('design_preparation_required'), 'an original missing-input failure must not be turned into App design work');
      }
      if (prepared) assert(!manifests.isInitialDesignManifest(prepared.manifest));
      const feature = path.join(project.root, 'doc/features', project.feature, 'goal-runs');
      if (fs.existsSync(feature)) for (const directory of fs.readdirSync(feature)) {
        const file = path.join(feature, directory, 'manifest.json');
        if (fs.existsSync(file)) assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).initial_design, undefined);
      }
    });
  },
}, ];


cases.push({
  name: '5247db24 signed design retains the original extension input through a host toggle',
  async run() {
    await withProject(async project => {
      const entry = require(path.join(project.harnessDir, 'scripts/goal-mode-entry')) as typeof import('../../scripts/goal-mode-entry');
      const handoff = require(path.join(project.harnessDir, 'scripts/utils/session-execution-handoff')) as typeof import('../../scripts/utils/session-execution-handoff');
      const skill = 'doc/extensions/ux/skills/ux/SKILL.md';
      const manifest = 'doc/extensions/manifest.yaml';
      putPlugin(project.root, 'ux', { declaration: {
        provides: { skills: { ux: 'skills/ux/SKILL.md' } },
        bindings: { fill: { at: 'component-design.before_discovery@1', kind: 'action', ref: 'ux' } },
      }, files: { 'skills/ux/SKILL.md': '# Original UX action\n' } });
      putPlugin(project.root, 'host-background', { declaration: { bindings: {
        notes: { at: 'component-design.before_discovery@1', kind: 'knowledge', ref: 'intake.md' },
      } }, files: { 'intake.md': '主持有的独立设计背景。\n' } });
      const prepared = entry.prepareGoalModeRun({ projectRoot: project.root, frameworkRoot: project.frameworkRoot,
        feature: project.feature, adapter: 'claude', runId: 'initial-extension-window', requirement: project.requirement,
        requirementSourceFiles: project.requirementSourceFiles, unattended: UNATTENDED, autonomyAuthorized: true });
      const options = { projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: project.feature, adapter: 'claude',
        runId: prepared.manifest.run_id, runMode: 'attended', authorization: { mode: 'goal_mode' as const, autonomyAuthorized: true } };
      const next = (changes: Partial<typeof options & { requestPath: string; report: import('../../scripts/utils/session-execution-handoff').SessionExecutionReport }> = {}) =>
        withRuntimeTest({ root: project.root }, () => entry.runGoalModeSessionStep({ ...options, ...changes }));
      const first = await nextDesignAuthor(next);
      assert.equal(first.type, 'phase_execute_request');
      const reference = first.request as { path: string };
      const issued = handoff.readSessionExecution(prepared.runDir, reference.path)!;
      const { context, invoke_id: invokeId } = issued.request;
      assert(context.instruction?.includes(`设计前动作 ux:fill [${skill}]`));
      assert(context.instruction?.includes('\nextension-result: {"ability":"能力ID","binding":"绑定ID","status":"reused"'));
      assert(context.instruction?.includes('主持有的独立设计背景。'));
      assert(context.instruction?.includes('doc/requirement.md'));
      assert(issued.request.write_boundary?.immutableInputPaths?.includes(skill));
      const binding_snapshot = handoff.capturePhaseBinding(prepared.runDir, issued);
      assert(binding_snapshot);
      fs.appendFileSync(path.join(prepared.runDir, 'events.jsonl'), JSON.stringify({ type: 'agent_process_bound',
        phase: context.phase, invoke_id: invokeId, owner_id: context.owner.owner_id, owner_epoch: context.owner.epoch,
        pid: 42, binding_snapshot, ts: new Date().toISOString() }) + '\n');
      const cli = (childEnv: Readonly<Record<string, string>>) => spawnSync(process.execPath,
        [...testCliArgs(path.join(project.harnessDir, 'scripts/extension.ts')), 'disable', 'ux', '--project-root', project.root, '--json'],
        { cwd: project.harnessDir, encoding: 'utf8', timeout: 15_000,
          env: { ...process.env, MAISON_GOAL_RUN_ID: '', MAISON_GOAL_ATTEMPT: '', ...childEnv } });
      const denied = cli(context.childEnv);
      assert.equal(denied.status, 1, denied.stderr + denied.stdout);
      assert.match(denied.stderr, /宿主管理入口/);
      const changed = cli({});
      assert.equal(changed.status, 1, changed.stderr + changed.stdout);
      const waiting = JSON.parse(changed.stdout).mutation;
      const pending = { operation: 'disable', command: ['disable', 'ux'] };
      assert.equal(waiting.changed, true);
      assert.deepEqual(waiting.requestIds, [invokeId]);
      assert.deepEqual(waiting.outcomes, [{ ability: 'ux', state: 'pending', pending }]);
      const selection = () => YAML.parse(fs.readFileSync(path.join(project.root, manifest), 'utf8')).plugins.ux;
      assert.equal(selection().enabled, false);
      assert.equal(selection().pending_cleanup, undefined);
      assert.deepEqual((await next()).request, first.request, 'ordinary next reuses the original signed inputs');
      assert.equal(fs.readFileSync(path.join(project.root, skill), 'utf8'), '# Original UX action\n');
      await next({ requestPath: reference.path, report: { status: 'passed', phase: context.phase, details: '执行结束，初建设计仍未交付。' } });
      assert.equal(handoff.acceptedSessionReport(prepared.runDir, issued)?.event.status, 'passed');
      assert.equal(selection().pending_cleanup, undefined);
      const stopped = cli({});
      assert.equal(stopped.status, 0, stopped.stderr + stopped.stdout);
      const completed = JSON.parse(stopped.stdout).mutation;
      assert.equal(completed.requestIds, undefined);
      assert.equal(completed.outcomes[0]?.state, 'disabled');
      assert.equal(selection().pending_cleanup, undefined);
      assert.equal(fs.readFileSync(path.join(project.root, skill), 'utf8'), '# Original UX action\n');
      const events = handoff.sessionEvents(prepared.runDir);
      assert(events.some(event => event.type === 'phase_write_observed' && event.invoke_id === invokeId
        && 'producer' in event && event.producer === 'extension-management' && 'produced' in event
        && Array.isArray(event.produced) && event.produced.some(write => write.path === manifest)));
      assert(!events.some(event => event.type === 'phase_write_violation' && event.invoke_id === invokeId));
      const retry = handoff.readSessionExecution(prepared.runDir);
      if (retry && retry.request.invoke_id !== invokeId) {
        assert(!retry.request.context.instruction?.includes('设计前动作 ux:fill'));
        assert(retry.request.context.instruction?.includes('主持有的独立设计背景。'));
      }
    });
  },
}, {
  name: '5247db24 the signed design author cannot write a configured extension root inside its blueprint workspace',
  async run() {
    await withProject(async project => {
      const entry = require(path.join(project.harnessDir, 'scripts/goal-mode-entry')) as typeof import('../../scripts/goal-mode-entry');
      const handoff = require(path.join(project.harnessDir, 'scripts/utils/session-execution-handoff')) as typeof import('../../scripts/utils/session-execution-handoff');
      const extensionDir = `doc/features/${project.feature}/blueprint/local-extensions`;
      const config = path.join(project.root, 'framework.config.json');
      const previous = JSON.parse(fs.readFileSync(config, 'utf8'));
      fs.writeFileSync(config, JSON.stringify({ ...previous, paths: { ...previous.paths, extension_dir: extensionDir } }));
      clearFrameworkConfigCache();
      const target = `${extensionDir}/manifest.yaml`;
      writeHostFile(project.root, target, 'schema_version: "2.0"\nname: local\n');
      const prepared = entry.prepareGoalModeRun({ projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: project.feature,
        adapter: 'claude', runId: 'initial-extension-write', requirement: project.requirement,
        requirementSourceFiles: project.requirementSourceFiles, unattended: UNATTENDED, autonomyAuthorized: true });
      const options = { projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: project.feature, adapter: 'claude',
        runId: prepared.manifest.run_id, runMode: 'attended', authorization: { mode: 'goal_mode' as const, autonomyAuthorized: true } };
      const first = await nextDesignAuthor(extra => withRuntimeTest({ root: project.root }, () => entry.runGoalModeSessionStep({ ...options, ...extra })));
      assert.equal(first.type, 'phase_execute_request');
      const reference = first.request as { path: string };
      const issued = handoff.readSessionExecution(prepared.runDir, reference.path)!;
      assert(issued.request.snapshot_options?.ownedPrefixes?.some(prefix => target.startsWith(prefix + '/')));
      const absolute = path.join(project.root, target);
      fs.appendFileSync(absolute, 'description: A managed author tried to update configuration.\n');
      fs.writeFileSync(path.join(path.dirname(reference.path), 'agent-events.jsonl'), [
        { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit-manifest', name: 'Edit', input: { file_path: absolute } }] } },
        { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'edit-manifest', content: 'Applied edit.' }] } },
      ].map(row => JSON.stringify(row)).join('\n') + '\n');
      await withRuntimeTest({ root: project.root }, () => entry.runGoalModeSessionStep({ ...options, requestPath: reference.path,
        report: { status: 'passed', phase: issued.request.context.phase } }));
      assert.equal(handoff.acceptedSessionReport(prepared.runDir, issued)?.event.status, 'failed');
      assert(handoff.sessionEvents(prepared.runDir).some(event => event.type === 'phase_write_violation'
        && event.invoke_id === issued.request.invoke_id && 'violations' in event && Array.isArray(event.violations)
        && event.violations.some(write => write.path === target && write.violation === 'outside_authority' && write.authority_confirmed)));
    });
  },
});

// Reduced legacy process history, matching 960fa0: the old three-author policy halted with total budget left.
// These are historical input events; today's runtime must not be used to recreate that retired local limit.
function seedLegacyContentLimitHistory(project: Project, maxTurns = 30) {
  const configFile = path.join(project.root, 'framework.config.json');
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
  fs.writeFileSync(configFile, JSON.stringify({ ...config, materialized_adapters: ['codex'] }));
  writeHostFile(project.root, 'AGENTS.md', fs.readFileSync(path.join(project.frameworkRoot, 'templates/AGENTS.md.template'), 'utf8'));
  writeLocalConfig(project.root, { schema_version: '1.0', agent_adapter: 'codex' });
  clearFrameworkConfigCache();
  const entry = require(path.join(project.harnessDir, 'scripts/goal-mode-entry')) as typeof import('../../scripts/goal-mode-entry');
  const manifests = require(path.join(project.harnessDir, 'scripts/utils/goal-manifest')) as typeof import('../../scripts/utils/goal-manifest');
  const prepared = entry.prepareGoalModeRun({ projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: project.feature,
    adapter: 'codex', runId: 'exhausted-original', requirement: project.requirement, requirementSourceFiles: project.requirementSourceFiles,
    requestedResults: ['原始请求完整交付'], budget: { ...ORIGINAL_BUDGET, max_total_turns: maxTurns, max_retries_per_phase: 2 }, unattended: UNATTENDED });
  const eventsPath = path.join(prepared.runDir, 'events.jsonl');
  const append = (event: Record<string, unknown>, offset: number) => fs.appendFileSync(eventsPath,
    JSON.stringify({ ...event, run_id: prepared.manifest.run_id, ts: new Date(Date.now() - 6000 + offset).toISOString() }) + '\n');
  append({ type: 'run_start' }, 0);
  for (let index = 1; index <= 3; index++) {
    const invokeId = `initial-design-author-i${index}`;
    append({ type: 'agent_invoke_start', phase: 'initial-design-author', invoke_id: invokeId, purpose: 'author' }, index * 1000);
    const directory = path.join(prepared.runDir, 'phases', 'initial-design-author', invokeId);
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, 'agent-output.log'), [
      JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'TOOL-DATA'.repeat(20000) } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: `事故原调用最终正文${index}：已写发现笔记，尚未交付蓝图。` } }),
      JSON.stringify({ type: 'turn.completed' }),
    ].join('\n'));
    append({ type: 'agent_invoke_end', phase: 'initial-design-author', invoke_id: invokeId, purpose: 'author', status: 'passed',
      completion_observed: true, exit_code: 1, duration_ms: 500 }, index * 1000 + 500);
  }
  append({ type: 'run_end', status: 'HALTED', halt_reason: 'content_retry_exhausted', run_disposition: 'TERMINAL' }, 4500);
  const note = path.join(project.root, 'doc/features', project.feature, 'blueprint/author-findings.md');
  fs.mkdirSync(path.dirname(note), { recursive: true });
  fs.writeFileSync(note, '真实发现中间材料，不能作为蓝图或准入。\n');
  assert(manifests.isInitialDesignManifest(prepared.manifest));
  return { ...prepared, manifest: prepared.manifest, eventsPath, note };
}

cases.push({
  name: '9f6c2e41 explicit successor preserves exhausted history and process feedback across session handoff without branching',
  async run() {
    await withProject(async project => {
      const entry = require(path.join(project.harnessDir, 'scripts/goal-mode-entry')) as typeof import('../../scripts/goal-mode-entry');
      const handoff = require(path.join(project.harnessDir, 'scripts/utils/session-execution-handoff')) as typeof import('../../scripts/utils/session-execution-handoff');
      const origin = require(path.join(project.harnessDir, 'scripts/utils/delivery-origin')) as typeof import('../../scripts/utils/delivery-origin');
      const old = seedLegacyContentLimitHistory(project);
      const originalBytes = fs.readFileSync(old.eventsPath);
      const options = { projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: project.feature, adapter: 'codex',
        requirement: project.requirement, requirementSourceFiles: project.requirementSourceFiles, supersede: [old.manifest.run_id] };
      assert.throws(() => entry.prepareGoalModeRun({ ...options, adapter: 'claude' }), /adapter/);
      const legacyEnd = handoff.sessionEvents(old.runDir).at(-1)!;
      assert.equal(legacyEnd.halt_reason, 'content_retry_exhausted');
      assert('run_disposition' in legacyEnd && legacyEnd.run_disposition === 'TERMINAL');
      assert.equal(origin.readOriginalDeliveryActivity(project.root, old.manifest)!.calls, 3);
      assert.equal(handoff.sessionEvents(old.runDir).filter(event => event.type === 'agent_invoke_start').length, 3);
      assert(!fs.existsSync(path.join(old.runDir, 'phases/initial-design-author/initial-design-author-i4/prompt.md')));
      assert.equal(entry.prepareGoalModeRun({ ...options, supersede: undefined }).manifest.run_id, old.manifest.run_id);
      const stoppedBytes = fs.readFileSync(old.eventsPath);
      const successor = entry.prepareGoalModeRun({ ...options, runId: 'explicit-successor', adapterModelPin: { adapter: 'codex', value: 'gpt-6.1-terra' } });
      const manifests = require(path.join(project.harnessDir, 'scripts/utils/goal-manifest')) as typeof import('../../scripts/utils/goal-manifest');
      assert(manifests.isInitialDesignManifest(successor.manifest));
      assert.equal(successor.continuation.kind, 'successor');
      assert.equal(successor.manifest.successor_of, old.manifest.run_id);
      assert.deepEqual(successor.manifest.initial_design, old.manifest.initial_design);
      assert.deepEqual(successor.manifest.requirement_source_files, old.manifest.requirement_source_files);
      assert.equal(successor.manifest.requirement, old.manifest.requirement);
      assert.equal(origin.readOriginalDeliveryActivity(project.root, successor.manifest)!.calls, 3);
      assert(origin.readOriginalDeliveryActivity(project.root, successor.manifest)!.active_ms >= 1500);
      assert.deepEqual(fs.readFileSync(old.eventsPath), stoppedBytes, 'successor cannot rewrite its source history');
      assert(stoppedBytes.subarray(0, originalBytes.length).equals(originalBytes));
      const step = { ...options, runId: successor.manifest.run_id, runMode: 'attended', authorization: { mode: 'goal_mode' as const, autonomyAuthorized: true } };
      const next = await nextDesignAuthor(extra => withRuntimeTest({ root: step.projectRoot }, () => entry.runGoalModeSessionStep({ ...step, ...extra })));
      assert.equal(next.type, 'phase_execute_request');
      const request = handoff.readSessionExecution(successor.runDir, (next.request as { path: string }).path)!;
      const instruction = request.request.context.instruction!;
      assert(instruction.includes('事故原调用最终正文3'), 'session successor must read the old process output');
      assert(instruction.includes('蓝图写') && instruction.includes(project.requirement));
      assert(!instruction.includes('TOOL-DATA') && instruction.length < 20000, 'tool stdout must not inflate continuation');
      assert.equal(origin.readOriginalDeliveryActivity(project.root, successor.manifest)!.calls, 5);
      assert.deepEqual((await withRuntimeTest({ root: step.projectRoot }, () => entry.runGoalModeSessionStep(step))).request, next.request);
      assert.equal(origin.readOriginalDeliveryActivity(project.root, successor.manifest)!.calls, 5);
      assert.throws(() => entry.prepareGoalModeRun({ ...options, supersede: [successor.manifest.run_id], runId: 'blocked-by-pending' }), /尚未报告/);
      const rejoined = entry.prepareGoalModeRun({ ...options, runId: 'must-not-fork' });
      assert.equal(rejoined.manifest.run_id, successor.manifest.run_id, 'stale target must rejoin the current audited successor');
      assert(!fs.existsSync(path.join(path.dirname(successor.runDir), 'must-not-fork')));
    });
  },
},  {
  name: '9f6c2e41 public prepare CLI and runtime both honor explicit same-requirement supersede',
  async run() {
    for (const lane of ['prepare', 'runtime']) await withProject(async project => {
      const old = seedLegacyContentLimitHistory(project);
      const origin = require(path.join(project.harnessDir, 'scripts/utils/delivery-origin')) as typeof import('../../scripts/utils/delivery-origin');
      if (lane === 'prepare') {
        const launch = path.join(project.root, 'doc/successor-input.yaml');
        fs.writeFileSync(launch, YAML.stringify({ ...old.manifest, adapter_model_pin: { adapter: 'codex', value: 'gpt-6.1-terra' } }));
        const result = publicCli(project, 'goal-mode-entry', ['--prepare-run', '--manifest', launch, '--run-mode', 'attended', '--supersede', old.manifest.run_id]);
        assert.equal(result.continuation, 'successor');
        const manifest = JSON.parse(fs.readFileSync(result.manifest, 'utf8'));
        assert.equal(manifest.successor_of, old.manifest.run_id);
        assert.deepEqual(manifest.initial_design.requested_results, old.manifest.initial_design.requested_results);
        assert.equal(manifest.adapter_model_pin.value, 'gpt-6.1-terra');
        assert.equal(origin.readOriginalDeliveryActivity(project.root, manifest)!.calls, 3);
        assert.equal(manifest.budget, undefined);
      } else {
        const runtime = require(path.join(project.harnessDir, 'scripts/goal-phase-runtime')) as typeof import('../../scripts/goal-phase-runtime');
        const end = JSON.parse(fs.readFileSync(old.eventsPath, 'utf8').trim().split('\n').at(-1)!);
        assert.equal(end.halt_reason, 'content_retry_exhausted'); assert.equal(end.run_disposition, 'TERMINAL');
        const historyBefore = fs.readFileSync(old.eventsPath);
        const recoveryArgs = ['--project-root', project.root, '--framework-root', project.frameworkRoot, '--feature', project.feature,
          '--manifest', old.manifestPath, '--supersede', old.manifest.run_id];
        assert(recoveryArgs.includes('--manifest') && recoveryArgs.includes('--supersede'));
        assert(!recoveryArgs.includes('--requirement') && !recoveryArgs.includes('--authorize-autonomy'));
        let calls = 0;
        const driver = new runtime.GoalPhaseRuntime({ args: recoveryArgs,
          executor: { async execute(context) {
            if (context.phase === 'initial-design-expectations') return { status: 'failed', phase: context.phase, exitCode: 1,
              stdout: '', stderr: '', command: 'controlled-independent-failure' };
            calls++; assert(context.instruction?.includes('事故原调用最终正文3'));
            return { status: 'waiting', phase: context.phase, details: 'Bounded transport observation.', exitCode: 0, stdout: '', stderr: '', command: 'bounded-executor' }; } } });
        assert.equal(await withRuntimeTest({ root: project.root }, () => driver.run()), 1);
        assert.equal(calls, 1);
        const current = origin.currentOriginalDelivery(project.root, old.manifest as never);
        assert.notEqual(current.run_id, old.manifest.run_id);
        assert.equal(current.successor_of, old.manifest.run_id);
        assert.equal(origin.readOriginalDeliveryActivity(project.root, current)!.calls, 5);
        assert.equal(current.budget, undefined);
        assert.deepEqual(fs.readFileSync(old.eventsPath), historyBefore, 'runtime supersede preserves the legacy source events');
      }
    });
  },
}, {
  name: '9f6c2e41 stale supersede with changed requirement preserves the increment and succeeds from the current request',
  async run() {
    for (const lane of ['prepare', 'runtime']) await withProject(async project => {
      const entry = require(path.join(project.harnessDir, 'scripts/goal-mode-entry')) as typeof import('../../scripts/goal-mode-entry');
      const origin = require(path.join(project.harnessDir, 'scripts/utils/delivery-origin')) as typeof import('../../scripts/utils/delivery-origin');
      const old = seedLegacyContentLimitHistory(project);
      const common = { projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: project.feature, adapter: 'codex', requirement: project.requirement };
      const current = entry.prepareGoalModeRun({ ...common, runId: 'current-successor', supersede: [old.manifest.run_id] });
      fs.appendFileSync(path.join(current.runDir, 'events.jsonl'), JSON.stringify({ type: 'run_start', run_id: current.manifest.run_id,
        ts: new Date().toISOString() }) + '\n');
      const increment = '新增要求：批量已读结果必须保留失败条目的原状态。';
      if (lane === 'prepare') {
        const next = entry.prepareGoalModeRun({ ...common, requirement: increment, runId: 'increment-successor', supersede: [old.manifest.run_id] });
        assert.equal(next.manifest.successor_of, current.manifest.run_id);
        assert(next.manifest.requirement!.includes(project.requirement) && next.manifest.requirement!.includes(increment));
        assert.equal(next.continuation.kind, 'successor');
        if (next.continuation.kind === 'successor') { assert.equal(next.continuation.change, 'requirement_increment'); assert.equal(next.continuation.explicit, false); }
      } else {
        const runtime = require(path.join(project.harnessDir, 'scripts/goal-phase-runtime')) as typeof import('../../scripts/goal-phase-runtime');
        let calls = 0;
        const driver = new runtime.GoalPhaseRuntime({ args: ['--project-root', project.root, '--framework-root', project.frameworkRoot,
          '--feature', project.feature, '--adapter', 'codex', '--requirement', increment, '--supersede', old.manifest.run_id],
          executor: { async execute(context) {
            if (context.phase === 'initial-design-expectations') return { status: 'failed', phase: context.phase, exitCode: 1,
              stdout: '', stderr: '', command: 'controlled-independent-failure' };
            calls++; assert(context.instruction?.includes(project.requirement) && context.instruction.includes(increment));
            return { status: 'waiting', phase: context.phase, details: 'Only observe increment delivery.', exitCode: 0, stdout: '', stderr: '', command: 'bounded-executor' }; } } });
        assert.equal(await withRuntimeTest({ root: project.root }, () => driver.run()), 1);
        assert.equal(calls, 1);
        const next = origin.currentOriginalDelivery(project.root, old.manifest);
        assert.equal(next.successor_of, current.manifest.run_id);
        assert(next.requirement!.includes(increment));
        assert.equal(origin.readOriginalDeliveryActivity(project.root, next)!.calls, 5);
      }
    });
  },
});

cases.push({
  name: '9f6c2e41 author cannot change the issued original and the questioning role cannot write the blueprint',
  run() {
    const { validateInitialDesignInvocation } = require('../../scripts/utils/initial-design-delivery') as typeof import('../../scripts/utils/initial-design-delivery');
    const before = { revision: 1, review_summary: { questioning: { path: 'doc/reports/questioning-output.json',
      sha256: '1'.repeat(64), handoff: [{ acceptance_id: 'AC-1', step: '从实际源验证', question_id: 'q' }] } } };
    const original = YAML.stringify(before);
    const after = structuredClone(before); after.revision = 2;
    assert.equal(validateInitialDesignInvocation('author', original, YAML.stringify(after)), null);
    for (const change of [
      (doc: typeof after) => { doc.review_summary.questioning.path = 'different-output.json'; },
      (doc: typeof after) => { doc.review_summary.questioning.sha256 = '2'.repeat(64); },
      (doc: typeof after) => { doc.review_summary.questioning.handoff[0].step = '自报已交接'; },
    ]) {
      const changed = structuredClone(after); change(changed);
      assert(validateInitialDesignInvocation('author', original, YAML.stringify(changed)), '原件定位、摘要和摘录由 writer 维护');
    }
    assert.equal(validateInitialDesignInvocation('questioning', original, original), null);
    assert(validateInitialDesignInvocation('questioning', original, YAML.stringify(after)));
    assert(validateInitialDesignInvocation('questioning', original, original + '# verifier write\n'));
    assert.equal(YAML.stringify(before), original, '角色核对不能改写原件字节');
  },
});

cases.push({
  name: 'attended design keeps source-only verification and the original writer authorization distinct',
  async run() {
    await withProject(async project => {
      const entry = require(path.join(project.harnessDir, 'scripts/goal-mode-entry')) as typeof import('../../scripts/goal-mode-entry');
      const handoff = require(path.join(project.harnessDir, 'scripts/utils/session-execution-handoff')) as typeof import('../../scripts/utils/session-execution-handoff');
      const { renderDesignAuthorityBoundary } = require(path.join(project.harnessDir, 'scripts/utils/design-repair-unattended')) as typeof import('../../scripts/utils/design-repair-unattended');
      for (const authorized of [false, true]) {
        const options = { projectRoot: project.root, frameworkRoot: project.frameworkRoot, feature: `authority-${authorized}`,
          runId: `runtime-${authorized}`, adapter: 'claude', runMode: 'attended', requirement: project.requirement,
          requirementSourceFiles: project.requirementSourceFiles, authorization: { mode: 'goal_mode' as const, autonomyAuthorized: authorized } };
        const born = entry.prepareGoalModeRun(options);
        const request = await nextDesignAuthor(extra => withRuntimeTest({ root: project.root }, () => entry.runGoalModeSessionStep({ ...options, ...extra })));
        assert.equal(request.type, 'phase_execute_request', JSON.stringify(request));
        const issued = handoff.readSessionExecution(born.runDir, (request.request as { path: string }).path)!;
        const instruction = issued.request.context.instruction!;
        assert.equal(issued.request.context.phase, 'initial-design-author');
        assert.equal(issued.request.write_boundary?.executionRole, 'author');
        assert(instruction.includes(project.requirement));
        assert.equal(instruction.includes('本次控制入口已核实可信原请求'), authorized);
        for (const line of renderDesignAuthorityBoundary('author')) assert.equal(instruction.includes(line), authorized);
        assert(!instruction.includes('首次先读原句'));
      }
    });
  },
});

export function getCases() { return cases; }
export async function runAll() {
  const results: UnitCaseResult[] = [];
  for (const test of cases) {
    const endUnitCase = beginUnitCase(test.name);
    if (!endUnitCase) continue;
    try { await test.run(); results.push({ name: test.name, ok: true }); }
    catch (error) { results.push({ name: test.name, ok: false, error: (error as Error).stack ?? String(error) }); }
    finally {  endUnitCase(); }
  }
  return results;
}
