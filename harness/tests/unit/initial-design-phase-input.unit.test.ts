import { putPlugin } from './extension-test-fixture';
import { runUnitCasesAsync } from '../utils/unit-cases';
import '../utils/transpile-only-env';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createHash } from 'crypto';
import { gunzipSync } from 'zlib';
import { spawnSync } from 'child_process';
import { mock } from 'node:test';
import * as YAML from 'yaml';
import { clearFrameworkConfigCache, featureFilePath } from '../../config';
import { writeLocalConfig } from '../../scripts/utils/framework-local-config';
import { loadGoalManifestDefinition, isInitialDesignManifest } from '../../scripts/utils/goal-manifest';
import { initialDesignDeliveryLines, initialDesignRequestOptions, initialRequestWriteTargets, prepareInitialDesignRun, projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import { requirementHomePath } from '../../scripts/utils/requirement-home';
import { readGoalWaitObservation } from '../../scripts/utils/goal-status-wait';
import { executionRequestForInvoke } from '../../scripts/utils/session-execution-handoff';
import { changeExtension, ExtensionWriteBusyError, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { readExtensionQuery } from '../../scripts/utils/extension-read';
import { releaseLock, tryAcquireLock, type LockRecord } from '../../scripts/utils/goal-run-lock';
import { casAcquireRunOwner, ensureRunControl, forceTakeoverRunOwner, readRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { GoalPhaseRuntime, __testing_setInvokeAgent } from '../../scripts/goal-phase-runtime';
import { withRuntimeTest } from '../utils/runtime-test-control';
import { runStatusWatchLoop } from '../../scripts/utils/goal-progress';
import { prepareAutomaticRequest, prepareDesignRequest } from '../../scripts/utils/automatic-request';
import { fixture as requestFixture } from './request-entry.unit.test';
import { REQUEST_EXPECTATIONS_PHASE, readIndependentRequestExpectations } from '../../scripts/utils/independent-request-observations';
import type { IssuedSessionExecution } from '../../scripts/utils/session-execution-handoff';

const FRAMEWORK=path.resolve(__dirname,'../../..');
const requirement='完整交付新增收件箱批量已读能力，按原始需求完成设计、开发与验收。';
const unattended={write_mode:'full-access' as const,approval_mode:'never' as const,timeout_seconds:900};
const budget={max_total_turns:30,wall_clock_minutes:1};
const authorization={mode:'goal_mode' as const,autonomyAuthorized:true};
const json=(file:string):any=>JSON.parse(fs.readFileSync(file,'utf8'));
const eventRows=(file:string):any[]=>fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(row=>JSON.parse(row));

/** Native-format fixture, not a new model/client execution. All product checks below use public CLIs. */
async function withEmpty(run:(root:string)=>void|Promise<void>):Promise<void>{
  const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'initial-phase-input-')));
  const priorTrust=process.env.MAISON_GOAL_CHECKPOINT_DIR;
  process.env.MAISON_GOAL_CHECKPOINT_DIR=path.join(root,'.trust');
  try{
    fs.mkdirSync(path.join(root,'doc/features'),{recursive:true});
    fs.writeFileSync(path.join(root,'framework.config.json'),JSON.stringify({schema_version:'1.0',project_name:'PhaseInputs',project_profile:{name:'hmos-app'},active_workflow:'obligation-driven',features_dir:'doc/features',materialized_adapters:['codex']})+'\n');
    fs.copyFileSync(path.join(FRAMEWORK, 'templates/AGENTS.md.template'), path.join(root, 'AGENTS.md'));
    fs.writeFileSync(path.join(root,'doc/requirement.md'),requirement+'\n');
    writeLocalConfig(root,{schema_version:'1.0',agent_adapter:'codex'});clearFrameworkConfigCache();
    await run(root);
  }finally{
    clearFrameworkConfigCache();
    if(priorTrust===undefined)delete process.env.MAISON_GOAL_CHECKPOINT_DIR;else process.env.MAISON_GOAL_CHECKPOINT_DIR=priorTrust;
    assert(root.startsWith(fs.realpathSync(os.tmpdir())+path.sep));fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
}
function definition(root:string,feature:string,extra:Record<string,unknown>={}){
  const input={feature,adapter:'codex',requirement,requirement_source_files:['doc/requirement.md'],budget,unattended,...extra};
  const file=path.join(root,`${feature}.yaml`);fs.writeFileSync(file,YAML.stringify(input));return file;
}
function prepare(root:string,feature:string,extra:Partial<Parameters<typeof prepareInitialDesignRun>[0]>={}){
  return prepareInitialDesignRun({projectRoot:root,frameworkRoot:FRAMEWORK,feature,adapter:'codex',requirement,budget,unattended,...extra});
}
const expected = { source_ref: 'doc/requirement.md', initial_state: '两条消息未读', action: '批量点击已读',
  expected_result: '两条消息均已读', close_condition: '打开收件箱后两条消息均显示已读。' };
const sourceOutput = JSON.stringify({ items: [expected], interpretations: [] });

function independentInput(context: { phase: string; executionRole?: string; instruction?: string }) {
  assert.equal(context.phase, REQUEST_EXPECTATIONS_PHASE);
  assert.equal(context.executionRole, 'verifier');
  assert(context.instruction?.includes(requirement));
  assert(!context.instruction?.includes('component-blueprint.yaml'));
  return { status: 'passed' as const, phase: context.phase, exitCode: 0, stderr: '',
    stdout: [JSON.stringify({ type: 'thread.started', thread_id: 'native-source-reader' }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: sourceOutput } }),
      JSON.stringify({ type: 'turn.completed' })].join('\n'),
    command: 'source-only-fixture', provider_session_id: 'native-source-reader', readonly_enforced: true };
}

async function readAttendedExpectations(root: string, input: NonNullable<ConstructorParameters<typeof GoalPhaseRuntime>[0]>) {
  let received: IssuedSessionExecution | undefined;
  const runtime = new GoalPhaseRuntime({ ...input, sessionHandoff: { onRequest: request => {
    independentInput({ ...request.request.context, executionRole: request.request.write_boundary?.executionRole });
    received = request;
  } } });
  assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 3);
  assert(received);
  return {
    requestPath: path.resolve(received.request.context.runDir, received.reference.path),
    report: { status: 'failed' as const, phase: REQUEST_EXPECTATIONS_PHASE, details: '测试记录独立执行暂不可用，允许继续设计。' },
  };
}

const cases:Array<{name:string;run():Promise<void>}>= [{
  name: 'blind sources use native user words and explicit attachments while ignoring neighboring candidate images',
  async run() { await withEmpty(async root => {
    const { independentRequestSources } = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
    const originalHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      const sid = 'fixture-source-owner';
      const native = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'test', sid + '.jsonl');
      fs.mkdirSync(path.dirname(native), { recursive: true });
      const base = 'doc/features/原始需求/账户中心';
      const existing = base + '/参考图/入口.png', missing = base + '/参考图/missing.png';
      const directory = base + '/原图', explicitAttachment = directory + '/确认页.png';
      const priorSpec = base + '/前序设计.md', missingSpec = base + '/已批准边界.md';
      const destination = 'doc/features/earlier-release/spec.md', excludedSpec = base + '/旧草案.md';
      const plainMention = base + '/临时笔记.md';
      const text = `请按 doc/requirement.md 完成原承诺，入口以 ${priorSpec} 和 ${missingSpec} 为准。参考 ${existing.replace(/\//g, '\\')} 与 ${missing}，也使用 ${directory}/ 下的图。名称以 TERMS.md 为准。设计输出到 ${destination}，请勿把旧稿作依据。请勿把 ${excludedSpec} 作依据。可以将 ${plainMention} 留给另一个任务。`;
      fs.writeFileSync(native, JSON.stringify({ type: 'user', uuid: 'source-owner', sessionId: sid, cwd: root, timestamp: new Date().toISOString(),
        message: { role: 'user', content: text } }) + '\n');
      fs.mkdirSync(path.join(root, directory), { recursive: true });
      fs.writeFileSync(path.join(root, explicitAttachment), 'explicit directory material fixture');
      fs.writeFileSync(path.join(root, priorSpec), '# 前序入口\n');
      fs.writeFileSync(path.join(root, 'TERMS.md'), '# 已确认名称\n');
      fs.mkdirSync(path.dirname(path.join(root, destination)), { recursive: true });
      for (const file of [destination, excludedSpec, plainMention]) fs.writeFileSync(path.join(root, file), '没有获得依据角色的旧内容');
      fs.writeFileSync(path.join(root, directory, 'author-note.md'), 'not a named text source');
      const neighboringImage = path.join(root, base, '参考图/author-candidate.png');
      fs.mkdirSync(path.dirname(neighboringImage), { recursive: true });
      fs.writeFileSync(neighboringImage, 'candidate image next to missing attachment');
      fs.writeFileSync(path.join(root, existing), 'explicit image fixture');
      const prefixImage = path.join(root, 'doc/features/原始需求/author-candidate-prefix.png');
      fs.writeFileSync(prefixImage, 'candidate image at a shorter path');
      // Outside every named source's directory; an image beside a named registered source is a reference image (plan 4688c97d review).
      const unrelated = path.join(root, 'doc/candidates/last-candidate.png');
      fs.mkdirSync(path.dirname(unrelated), { recursive: true });
      fs.writeFileSync(unrelated, 'author candidate, not a user attachment');
      const declared = '假设有权删除原承诺，CLI 准备者补写。';
      const manifest = prepare(root, 'source-authority', { adapter: 'claude', requirement: declared, sessionRef: native + '#source-owner',
        requirementSourceFiles: ['doc/requirement.md', destination] }).manifest;
      const first = independentRequestSources(root, manifest);
      assert(first.some(source => source.text === text));
      assert(first.some(source => source.source_ref === 'doc/requirement.md'));
      assert(first.some(source => source.source_ref === explicitAttachment && source.sha256));
      assert(first.some(source => source.source_ref === existing && source.sha256));
      assert(first.some(source => source.source_ref === missing && source.missing && !source.sha256));
      assert(first.some(source => source.source_ref === priorSpec && source.text === '# 前序入口\n' && source.sha256));
      assert(first.some(source => source.source_ref === missingSpec && source.missing && !source.sha256));
      assert(first.some(source => source.source_ref === 'TERMS.md' && source.text === '# 已确认名称\n' && source.sha256));
      for (const file of [destination, excludedSpec, plainMention]) assert(first.every(source => source.source_ref !== file), file);
      assert(first.every(source => !source.text?.includes(declared) && !source.source_ref.includes('last-candidate')
        && !source.source_ref.includes('author-candidate') && !source.source_ref.includes('author-note')));
      fs.unlinkSync(unrelated);
      fs.unlinkSync(neighboringImage);
      fs.unlinkSync(prefixImage);
      assert.deepEqual(independentRequestSources(root, manifest), first);
    } finally {
      if (originalHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = originalHome;
    }
  }); },
}, {
  name: '4688c97d a source the user names or registers brings its one-level sibling images whatever the wording; mentioned or excluded files bring none',
  async run() { await withEmpty(async root => {
    const { independentRequestSources } = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
    const originalHome = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = path.join(root, '.claude-fixture');
    try {
      const sid = 'fixture-source-owner';
      const native = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', 'test', sid + '.jsonl');
      fs.mkdirSync(path.dirname(native), { recursive: true });
      const dir = 'doc/features/demo-request', body = dir + '/requirement.md';
      const notes = 'doc/features/demo-notes/notes.md', old = 'doc/features/demo-archive/old.md';
      // No word about images; the source path is glued to the prose before it.
      const text = '请按doc/features/demo-request/requirement.md，从头完成 demo-feature；另见doc/features/demo-notes/notes.md；不要参考doc/features/demo-archive/old.md。';
      fs.writeFileSync(native, JSON.stringify({ type: 'user', uuid: 'source-owner', sessionId: sid, cwd: root, timestamp: new Date().toISOString(),
        message: { role: 'user', content: text } }) + '\n');
      for (const file of [body, notes, old]) {
        fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
        fs.writeFileSync(path.join(root, file), file === body ? '# 需求\n完成后跳转到结果页。\n' : '# 其它\n');
      }
      const images = ['1.png', '2.png', '3.jpg', '4.webp'].map(name => `${dir}/${name}`);
      const strayImages = ['doc/features/demo-notes/notes.png', 'doc/features/demo-archive/old.png'];
      for (const image of [...images, ...strayImages]) fs.writeFileSync(path.join(root, image), 'reference ' + image);
      const history = [`${dir}/component-blueprint.yaml`, `${dir}/earlier-answer.md`];
      for (const file of history) fs.writeFileSync(path.join(root, file), 'earlier run material');
      // A natural-language start registers no source file; a file start registers the document without naming it in the request text.
      // Either way the document brings its sibling images, as it does for the design author. A registered note is a source too.
      for (const [feature, registered, request, session] of [
        ['demo-file', [body], '# 需求\n完成后跳转到结果页。\n', false], ['demo-feature', [body, notes, old], text, true], ['demo-natural', undefined, text, true],
      ] as const) {
      const manifest = prepare(root, feature, { adapter: 'claude', requirement: request, ...(session ? { sessionRef: native + '#source-owner' } : {}),
        ...(registered ? { requirementSourceFiles: [...registered] } : {}) }).manifest;
      assert.equal(!!manifest.requirement_source_files?.includes(body), !!registered, feature);
      const sources = independentRequestSources(root, manifest);
      const refs = JSON.stringify(sources.map(source => source.source_ref));
      assert(sources.some(source => source.source_ref === body && source.text?.includes('跳转到结果页')), refs);
      for (const image of images) assert(sources.some(source => source.source_ref === image && source.sha256 && !source.text), `${feature} source brings ${image}: ${refs}`);
      const notesImage = sources.some(source => source.source_ref === strayImages[0]);
      assert.equal(notesImage, feature === 'demo-feature', `only a registered note brings ${strayImages[0]}: ${refs}`);
      assert(sources.every(source => source.source_ref !== strayImages[1]), `excluded file brings no ${strayImages[1]}: ${refs}`);
      assert(sources.every(source => source.source_ref !== old), 'the excluded file itself stays out');
      for (const file of history) assert(sources.every(source => source.source_ref !== file), file);
      assert(sources.every(source => !source.source_ref.startsWith('请按')));
      }
    } finally {
      if (originalHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = originalHome;
    }
  }); },
}, {
  name: 'independent verifier defaults to the run model, honors explicit local selection, and preserves an issued pin',
  async run() { await withEmpty(root => {
    const { independentVerifierSelection, adapterModelBinding } = require('../../scripts/utils/adapter-model') as typeof import('../../scripts/utils/adapter-model');
    const { independentNativeFinal } = require('../../scripts/utils/independent-request-observations') as typeof import('../../scripts/utils/independent-request-observations');
    const manifest = prepare(root, 'independent-model-selection').manifest;
    assert.deepEqual(independentVerifierSelection(root, manifest), { adapter: manifest.adapter, pin: manifest.adapter_model_pin });
    const settings = path.join(root, 'config.toml');
    fs.writeFileSync(settings, 'model_provider = "openai"\n');
    const config = { adapter: 'codex', value: 'gpt-6.2-sol', provider: 'openai', config_source: settings };
    writeLocalConfig(root, { schema_version: '1.0', agent_adapter: 'codex', independent_verifier: config });
    const first = independentVerifierSelection(root, manifest);
    assert.equal(first.pin?.value, config.value);
    writeLocalConfig(root, { schema_version: '1.0', agent_adapter: 'codex', independent_verifier: { ...config, value: 'gpt-6.2-astra' } });
    const signed = { adapter: first.adapter, adapterModel: adapterModelBinding(first.pin) };
    assert.equal(independentVerifierSelection(root, manifest, signed).pin?.value, config.value);
    const init = JSON.stringify({ type: 'thread.started', thread_id: 'verifier-native' });
    const final = [init, JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: sourceOutput } }),
      JSON.stringify({ type: 'turn.completed' })].join('\n');
    assert.equal(independentNativeFinal(init, 'codex', signed.adapterModel, 'verifier-native'), undefined);
    assert.equal(independentNativeFinal(final, 'codex', signed.adapterModel, 'author-native'), undefined);
    assert.equal(independentNativeFinal(final, 'codex', signed.adapterModel, 'verifier-native'), sourceOutput);
  }); },
}, {
  name: 'formal work-unit compile executes with the original full request and the selected CU files',
  async run() {
    const { createBlueprintReviewDesignFixture } = require('../fixtures/blueprint-review-design') as typeof import('../fixtures/blueprint-review-design');
    const { prepareGoalModeRun } = require('../../scripts/goal-mode-entry') as typeof import('../../scripts/goal-mode-entry');
    const { captureWorkUnitCandidate } = require('../../scripts/utils/work-unit-completion') as typeof import('../../scripts/utils/work-unit-completion');
    const { loadCanonicalChangeUnit, asChangeUnitArtifact } = require('../../scripts/utils/change-unit-path') as typeof import('../../scripts/utils/change-unit-path');
    const { runWorkUnitTool, workUnitToolDir } = require('../../scripts/utils/work-unit-tools') as typeof import('../../scripts/utils/work-unit-tools');
    const { refreshBlueprintFingerprints } = require('../../scripts/utils/design-repair-unattended') as typeof import('../../scripts/utils/design-repair-unattended');
    const f = createBlueprintReviewDesignFixture();
    const framework = path.join(f.root, 'framework');
    try {
      fs.unlinkSync(framework);
      fs.mkdirSync(framework);
      fs.copyFileSync(path.join(FRAMEWORK, 'package.json'), path.join(framework, 'package.json'));
      for (const name of ['harness', 'docs', 'specs', 'skills', 'agents', 'workflows']) {
        fs.symlinkSync(path.join(FRAMEWORK, name), path.join(framework, name), process.platform === 'win32' ? 'junction' : 'dir');
      }
      const profile = path.join(framework, 'profiles/hmos-app/harness');
      fs.mkdirSync(profile, { recursive: true });
      fs.writeFileSync(path.join(profile, '../profile.yaml'), 'name: hmos-app\nphases_disabled: []\ncapabilities: {}\npersonal_prerequisites: {}\n');
      fs.writeFileSync(path.join(f.root, 'framework.config.json'), JSON.stringify({ schema_version: '1.0', project_name: 'tool integration',
        project_profile: { name: 'hmos-app' }, features_dir: 'doc/features' }));
      const target = 'src/ledger/LedgerFeature.ets';
      const app = 'entry/build/current-signed.hap';
      fs.writeFileSync(path.join(f.root, target), 'const currentAmount = 42;\n');
      fs.writeFileSync(path.join(profile, 'request-build-inputs.js'),
        `const fs=require('fs'),path=require('path'),sha=bytes=>require('crypto').createHash('sha256').update(bytes).digest('hex');
        exports.readRequestBuildInputs=(root,_framework,_phase,files)=>({scope:['src/ledger'],sha256:sha(Buffer.concat(files.map(file=>fs.readFileSync(path.join(root,file)))))});
        exports.readRequestCompileHap=root=>{if(process.env.FIXTURE_STALE_PACKAGE)return null;const file=path.join(root,${JSON.stringify(app)});return fs.existsSync(file)?{path:${JSON.stringify(app)},module:'entry',sha256:sha(fs.readFileSync(file))}:null;};`);
      fs.writeFileSync(path.join(profile, 'coding-host-rules.js'), `const fs=require('fs'),path=require('path'),cp=require('child_process');
        exports.profileCodingHost={sourceFileSuffixes:['.ets'],runStructureChecks:()=>[],runTraceabilityChecks:()=>[], checkCodingCompile:()=>[],
        compileProject(ctx){if(process.env.FIXTURE_COMPILE_MUTATE)fs.appendFileSync(path.join(ctx.projectRoot,${JSON.stringify(target)}),'// changed while compiling\\n');
        const input=fs.readFileSync(path.join(ctx.projectRoot,${JSON.stringify(target)}),'utf8');const result=cp.spawnSync(process.execPath,['--check'],{input, encoding:'utf8'});
        if(result.status===0){const app=path.join(ctx.projectRoot,${JSON.stringify(app)});fs.mkdirSync(path.dirname(app),{recursive:true});fs.writeFileSync(app,'Fixture package: '+input);}
        return {checks:process.env.FIXTURE_COMPILE_BLOCK?[{id:'fixture_compile_block',category:'structure',severity:'BLOCKER',status:'FAIL',description:'fixture',details:'fixture'}]:[],
        execution:{executed:result.status!==null,exitCode:result.status,command:'node --check'}};}};`);
      const rootId = 'ledger-app-blueprint';
      const reference = 'requirements/expected-screen.png';
      const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==', 'base64');
      fs.writeFileSync(path.join(f.root, reference), picture);
      // Outside the registered source's directory: an image beside requirements/ledger.md is itself a reference image (plan 4688c97d review).
      const initial = prepareInitialDesignRun({ projectRoot: f.root, frameworkRoot: framework, feature: rootId, adapter: 'codex',
        requirement: '原始请求要求提交账目并验证持久化。页面需像素级还原 requirements/expected-screen.png。', requirementSourceFiles: ['requirements/ledger.md'] });
      const request = prepareDesignRequest(initialDesignRequestOptions(f.root, framework, initial.manifest));
      const blueprint = YAML.parse(fs.readFileSync(f.blueprintFile, 'utf8'));
      blueprint.discovery.inputs.current_scope_items = request.currentScopeItems;
      blueprint.discovery.requirement_traceability = request.currentScopeItems.map(item => ({ item_id: item.item_id, blueprint_refs: ['view:logical/node:ledger-domain'] }));
      refreshBlueprintFingerprints(blueprint);
      fs.writeFileSync(f.blueprintFile, YAML.stringify(blueprint));
      f.bind();
      const activities = readExtensionQuery(f.root, framework, { kind: 'activities', feature: rootId, run_id: initial.manifest.run_id }) as { data?: { activities: Array<{ role: string; subject_ref: string }> } };
      assert.deepEqual(activities.data?.activities.filter(item => item.role === 'design').map(item => item.subject_ref), [String(blueprint.revision)], JSON.stringify(activities));
      const child = prepareGoalModeRun({ projectRoot: f.root, frameworkRoot: framework, feature: f.feature, adapter: 'codex',
        requirement: initial.manifest.requirement!, deliveryOrigin: { feature: rootId, run_id: initial.manifest.run_id } });
      const unit = asChangeUnitArtifact(loadCanonicalChangeUnit(f.root, rootId, 'ledger-refresh').changeUnit);
      assert(unit.touches.some(touch => touch.write_refs.some(file => target.startsWith(file.replace(/^planned:/, '') + '/'))));
      const originRequest = path.relative(f.root, request.requestFile).split(path.sep).join('/');
      const control = ensureRunControl(child.runDir, child.manifest.run_id);
      const owner = casAcquireRunOwner(child.runDir, child.manifest.run_id, control.current_epoch, { kind: 'process', owner_id: 'fixture-tool-owner', pid: process.pid });
      assert(owner.ok);
      // The author already built this candidate (real run e28ffd): the managed compile below leaves the package bytes unchanged.
      const authorBuild = spawnSync(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), path.join(FRAMEWORK, 'harness/scripts/compile.ts'),
        '--project-root', f.root, '--json'], { cwd: path.join(FRAMEWORK, 'harness'), encoding: 'utf8', timeout: 30_000 });
      assert(fs.existsSync(path.join(f.root, app)), authorBuild.stdout + authorBuild.stderr);
      const built = createHash('sha256').update(fs.readFileSync(path.join(f.root, app))).digest('hex');
      const candidate = captureWorkUnitCandidate(f.root, f.feature, child.manifest.run_id);
      const events = path.join(child.runDir, 'events.jsonl');
      const tool = await runWorkUnitTool({ projectRoot: f.root, frameworkRoot: framework, runId: child.manifest.run_id,
        feature: f.feature, runDir: child.runDir, originRequest, targets: [target], allowed: ['compile'], candidate, invokeId: 'checked-original-compile',
        tool: { operation: 'compile' }, history: () => eventRows(events),
        emit: event => fs.appendFileSync(events, JSON.stringify({ ...event, owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch }) + '\n') });
      const reportDir = workUnitToolDir(f.root, f.feature, child.manifest.run_id, 'compile', tool.invoke_id);
      const report = json(path.join(reportDir, 'compile-report.json'));
      assert.equal(report.request_file, originRequest);
      assert.deepEqual(report.targets, [target]);
      assert.equal(report.execution.command, 'node --check');
      assert.equal(report.execution_artifact.path, app);
      assert.equal(report.execution_artifact.sha256, createHash('sha256').update(fs.readFileSync(path.join(f.root, app))).digest('hex'));
      assert.equal(report.execution_artifact.sha256, built, 'the package already current before this compile is its package');
      assert.equal(tool.executed, true, tool.detail);
      assert.equal(tool.successful, true, tool.detail);
      const repeated = spawnSync(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), path.join(FRAMEWORK, 'harness/scripts/compile.ts'),
        '--project-root', f.root, '--request-file', originRequest, '--report-dir', path.relative(f.root, reportDir), '--target', target, '--json'],
      { cwd: path.join(FRAMEWORK, 'harness'), encoding: 'utf8', timeout: 30_000, env: { ...process.env,
        MAISON_WORK_UNIT_TOOL: JSON.stringify({ feature: f.feature, runId: child.manifest.run_id, invokeId: tool.invoke_id }) } });
      assert.notEqual(repeated.status, 0);
      assert.match(repeated.stdout + repeated.stderr, /启动原件、原请求或候选已失配/);
      const prepareTesting = (planInvoke: string) => {
        const planDir = path.relative(f.root, workUnitToolDir(f.root, f.feature, child.manifest.run_id, 'testing', planInvoke));
        fs.appendFileSync(events, JSON.stringify({ type: 'harness_start', phase: 'testing', invoke_id: planInvoke, candidate_sha256: candidate,
          work_unit_evidence_tool: 'testing', owner_id: owner.token.owner_id, owner_epoch: owner.token.epoch,
          work_unit_subject: { origin_request: originRequest, targets: [target], tests: [] } }) + '\n');
        const testing = spawnSync(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), path.join(FRAMEWORK, 'harness/harness-runner.ts'),
          '--project-root', f.root, '--framework-root', framework, '--request-file', originRequest,
          '--report-dir', planDir, '--phase', 'testing', '--target', target, '--prepare-request'],
        { cwd: path.join(FRAMEWORK, 'harness'), encoding: 'utf8', timeout: 30_000, env: { ...process.env,
          MAISON_WORK_UNIT_TOOL: JSON.stringify({ feature: f.feature, runId: child.manifest.run_id, invokeId: planInvoke }) } });
        assert.equal(testing.status, 0, testing.stdout + testing.stderr);
        return JSON.parse(testing.stdout.slice(testing.stdout.indexOf('{')));
      };
      const planned = prepareTesting('checked-testing-input');
      assert.deepEqual(planned.targets.files, [target]);
      assert.deepEqual(planned.blueprint.acceptance_ids.sort(), ['AC-1', 'AC-2']);
      assert.equal(planned.managed_tool.compileReport, path.join(reportDir, 'compile-report.json'));
      fs.appendFileSync(path.join(f.root, app), 'incorrect installed output');
      assert.equal(prepareTesting('changed-package-testing-input').managed_tool.compileReport, undefined);
      // No package without a successful, unblocked compile over unchanged inputs, nor when the profile judges the package stale.
      const { runCompile } = require('../../scripts/compile') as typeof import('../../scripts/compile');
      const packageAfter = (toggle: string, source?: string) => {
        const original = fs.readFileSync(path.join(f.root, target), 'utf8');
        process.env[toggle] = '1';
        try {
          if (source) fs.writeFileSync(path.join(f.root, target), source);
          const result = runCompile({ projectRoot: f.root, frameworkRoot: framework, requestFile: originRequest, targets: [target] });
          return JSON.parse(fs.readFileSync(path.join(result.reportDir, 'compile-report.json'), 'utf8')).execution_artifact;
        } finally { delete process.env[toggle]; fs.writeFileSync(path.join(f.root, target), original); }
      };
      assert(packageAfter('FIXTURE_NOTHING'), 'a direct compile of the same request keeps its package');
      assert.equal(packageAfter('FIXTURE_NOTHING', 'const = ;\n'), undefined, 'a failed compile has no package');
      assert.equal(packageAfter('FIXTURE_COMPILE_BLOCK'), undefined, 'a blocking check leaves no package');
      assert.equal(packageAfter('FIXTURE_COMPILE_MUTATE'), undefined, 'inputs changed while compiling leave no package');
      assert.equal(packageAfter('FIXTURE_STALE_PACKAGE'), undefined, 'a package the profile judges stale is not this compile\'s');
    } finally {
      clearFrameworkConfigCache();
      assert(path.dirname(f.root) === fs.realpathSync(os.tmpdir()));
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
}, {
  name: 'native process starts its sole design writer while the source-only independent invocation is open',
  async run() { await withEmpty(async root => {
    const feature = 'parallel-design-source';
    const manifest = prepare(root, feature, { requirementSourceFiles: ['doc/requirement.md'] }).manifest;
    const runDir = path.join(root, manifest.report_dir);
    const blueprint = path.join(root, 'doc/features', feature, 'blueprint/component-blueprint.yaml');
    let startWriter!: () => void;
    const writerStarted = new Promise<void>(resolve => { startWriter = resolve; });
    const invocations: string[] = [];
    __testing_setInvokeAgent(async (plan, _cwd, options) => {
      const phase = options?.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE ?? '';
      invocations.push(phase);
      options?.beforeSpawn?.();
      const base = { stdout: '', stderr: '', command: 'native process fixture' };
      if (phase === REQUEST_EXPECTATIONS_PHASE) {
        assert(options?.readonlyInvocation);
        assert(plan.stdin?.includes(requirement));
        assert(!plan.stdin?.includes('component-blueprint.yaml'));
        assert(!fs.existsSync(blueprint));
        await writerStarted;
        return { ...base, exitCode: 0, readonly_enforced: true, provider_session_id: 'independent-native',
          stdout: [JSON.stringify({ type: 'thread.started', thread_id: 'independent-native' }),
            JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: sourceOutput } }),
            JSON.stringify({ type: 'turn.completed' })].join('\n') };
      }
      assert.equal(phase, 'initial-design-author');
      assert(!options?.readonlyInvocation);
      startWriter();
      const draft = YAML.parse(fs.readFileSync(blueprint, 'utf8'));
      draft.review_summary.summary = '本次可核的独立设计成果';
      fs.writeFileSync(blueprint, YAML.stringify(draft));
      return { ...base, exitCode: 1, interrupted: true, provider_session_id: 'author-native' };
    });
    try {
      const runtime = new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', manifest.run_id, '--project-root', root, '--framework-root', FRAMEWORK, '--foreground-ok'], authorization });
      await withRuntimeTest({ root }, () => runtime.run());
      assert.deepEqual(invocations, [REQUEST_EXPECTATIONS_PHASE, 'initial-design-author']);
      const events = eventRows(path.join(runDir, 'events.jsonl'));
      const author = events.findIndex(event => event.type === 'agent_invoke_start' && event.phase === 'initial-design-author');
      const independentEnd = events.findIndex(event => event.type === 'agent_invoke_end' && event.phase === REQUEST_EXPECTATIONS_PHASE);
      assert(author >= 0 && independentEnd > author);
      const completed = events[independentEnd];
      const raw = json(path.join(runDir, 'phases', REQUEST_EXPECTATIONS_PHASE, completed.invoke_id, 'design-result.json'));
      assert.deepEqual(readIndependentRequestExpectations(root, manifest)?.items, [expected],
        JSON.stringify({ end: completed, ok: raw.outcome.ok, detail: raw.outcome.detail, output: raw.outcome.output }));
      assert.match(fs.readFileSync(blueprint, 'utf8'), /本次可核的独立设计成果/);
    } finally { __testing_setInvokeAgent(null); }
  }); },
}, {
  name: 'a repeated interrupted design author stops on unchanged work and can continue after a substantive design edit',
  async run() { for (const progresses of [false, true]) await withEmpty(async root => {
    const feature = progresses ? 'interrupted-author-progress' : 'interrupted-author-unchanged';
    const manifest = prepare(root, feature, { requirementSourceFiles: ['doc/requirement.md'] }).manifest;
    const runDir = path.join(root, manifest.report_dir);
    const blueprint = path.join(root, 'doc/features', feature, 'blueprint/component-blueprint.yaml');
    const stop = new AbortController();
    const note = '核验批处理后原筛选仍可继续使用';
    const error = '独立运行器收到中断信号';
    let authors = 0;
    __testing_setInvokeAgent(async (_plan, _cwd, options) => {
      const phase = options?.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE ?? '';
      options?.beforeSpawn?.();
      if (phase === REQUEST_EXPECTATIONS_PHASE) return independentInput({ phase, executionRole: 'verifier', instruction: requirement });
      assert.equal(phase, 'initial-design-author');
      authors++;
      assert(authors <= (progresses ? 3 : 2), 'automatic dispatch must not keep spawning an unchanged interrupted author');
      const base = { stdout: '', stderr: '', command: 'controlled original design author', provider_session_id: 'author-interruption-fixture' };
      if (progresses && authors === 2) {
        const draft = YAML.parse(fs.readFileSync(blueprint, 'utf8'));
        draft.review_summary.summary = note;
        fs.writeFileSync(blueprint, YAML.stringify(draft));
      }
      if (progresses && authors === 3) {
        assert(fs.readFileSync(blueprint, 'utf8').includes(note));
        stop.abort();
        return { ...base, exitCode: 0, completion_observed: true };
      }
      return { ...base, exitCode: 1, stderr: error, interrupted: true };
    });
    try {
      const runtime = new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', manifest.run_id, '--project-root', root,
        '--framework-root', FRAMEWORK, '--foreground-ok'], authorization, executionControls: { signal: stop.signal } });
      const execute = runtime.executeExecutor.bind(runtime);
      runtime.executeExecutor = async (context, executor, controls) => {
        const result = await execute(context, executor, controls);
        return context.phase === 'initial-design-author' && result.interrupted ? { ...result, status: 'failed' } : result;
      };
      assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 1);
      const events = eventRows(path.join(runDir, 'events.jsonl'));
      const authorEnds = events.filter(event => event.type === 'agent_invoke_end' && event.phase === 'initial-design-author');
      assert.equal(authors, progresses ? 3 : 2);
      assert.deepEqual(authorEnds.map(event => event.status), progresses ? ['failed', 'failed', 'passed'] : ['failed', 'failed']);
      assert.equal(events.at(-1)?.halt_reason, 'executor_waiting');
      assert(String(events.at(-1)?.error).includes(progresses ? '取消' : error));
      if (!progresses) assert(fs.readFileSync(path.join(runDir, 'goal-report.md'), 'utf8').includes(error));
    } finally { __testing_setInvokeAgent(null); }
  }); },
}, {
  name: 'the same independent session finishes shrinking readback gaps and stops at repeated gaps, deadline or cancellation',
  async run() { for (const mode of ['repair', 'repeat', 'shrink', 'cancel', 'deadline'] as const) await withEmpty(async root => {
    const feature = `handback-${mode}`;
    const realNow = Date.now;
    const limit = realNow() + 60_000;
    const manifest = prepare(root, feature, { requirementSourceFiles: ['doc/requirement.md'],
      ...(mode === 'deadline' ? { userDeadlineAt: new Date(limit).toISOString() } : {}) }).manifest;
    const runDir = path.join(root, manifest.report_dir);
    const stray = { ...expected, source_ref: 'doc/not-given.png' };
    const calls: Array<{ phase: string; session?: string; stdin: string }> = [];
    const cancel = new AbortController();
    __testing_setInvokeAgent(async (plan, _cwd, options) => {
      const phase = options?.extraEnv?.MAISON_GOAL_ATTEMPT_PHASE ?? '';
      calls.push({ phase, session: options?.providerSessionId, stdin: plan.stdin ?? '' });
      options?.beforeSpawn?.();
      const base = { stdout: '', stderr: '', command: 'native process fixture' };
      if (phase !== REQUEST_EXPECTATIONS_PHASE) return { ...base, exitCode: 1, interrupted: true, provider_session_id: 'author-native' };
      const attempt = calls.filter(call => call.phase === phase).length;
      const shrinking = mode === 'shrink' || mode === 'cancel' || mode === 'deadline';
      const item = !shrinking || attempt > 2 ? expected : { ...expected, close_condition: '', ...(attempt === 1 ? { action: '' } : {}) };
      const text = JSON.stringify({ items: !shrinking && (attempt === 1 || mode === 'repeat') ? [expected, stray] : [item], interpretations: [] });
      if (mode === 'cancel' && attempt === 2) cancel.abort();
      if (mode === 'deadline' && attempt === 2) Date.now = () => limit + 1;
      return { ...base, exitCode: 0, readonly_enforced: true, provider_session_id: 'independent-native',
        stdout: [JSON.stringify({ type: 'thread.started', thread_id: 'independent-native' }),
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }), JSON.stringify({ type: 'turn.completed' })].join('\n') };
    });
    const run = () => withRuntimeTest({ root }, () => new GoalPhaseRuntime({ args: ['--feature', feature, '--resume', manifest.run_id,
      '--project-root', root, '--framework-root', FRAMEWORK, '--foreground-ok'], authorization, executionControls: { signal: cancel.signal } }).run());
    try {
      await run();
      if (calls.filter(call => call.phase === REQUEST_EXPECTATIONS_PHASE).length < 2) await run();
      const asks = calls.filter(call => call.phase === REQUEST_EXPECTATIONS_PHASE);
      assert.equal(asks.length, mode === 'shrink' ? 3 : 2, JSON.stringify(calls.map(call => call.phase)));
      if (mode === 'shrink' || mode === 'cancel' || mode === 'deadline') {
        assert(asks[1].stdin.includes('items[0] 缺 action、close_condition'), asks[1].stdin.slice(-800));
        if (mode === 'shrink') assert(asks[2].stdin.includes('items[0] 缺 close_condition') && !asks[2].stdin.includes('items[0] 缺 action'), asks[2].stdin.slice(-800));
      } else assert(asks[1].stdin.includes('items[1] 的 source_ref "doc/not-given.png" 不在给定的可读来源内'), asks[1].stdin.slice(-800));
      for (const call of asks.slice(1)) assert.equal(call.session, 'independent-native', 'every handback resumes the same independent session');
      if (mode === 'repair' || mode === 'shrink') assert.deepEqual(readIndependentRequestExpectations(root, manifest)?.items, [expected]);
      else {
        const end = eventRows(path.join(runDir, 'events.jsonl')).filter(event => event.type === 'run_end').at(-1);
        assert(end?.halt_reason === 'executor_waiting' && String(end.error).includes(mode === 'cancel' ? '取消' : mode === 'deadline' ? '时限' : 'doc/not-given.png'), JSON.stringify(end));
        assert.equal(calls.at(-1)?.phase, REQUEST_EXPECTATIONS_PHASE, 'no design writer after the second unreadable return');
        await run();
        assert.equal(calls.filter(call => call.phase === REQUEST_EXPECTATIONS_PHASE).length, 2, 'a plain resume does not ask a third time');
      }
    } finally { Date.now = realNow; __testing_setInvokeAgent(null); }
  }); },
}, {
  name:'a920 true i13 original shows passed call with three blockers and six open decisions through public status after same-run recovery',
  async run(){await withEmpty(root=>{
    // Historical read-only subset: no canonical product/design is manufactured or admitted.
    fs.symlinkSync(FRAMEWORK,path.join(root,'framework'),process.platform==='win32'?'junction':'dir');
    const fixture=path.join(FRAMEWORK,'harness/tests/fixtures/host-recovery-history/20261115-design-recovery/status-i13');
    const sources=json(path.join(fixture,'sources.json')),output=gunzipSync(fs.readFileSync(path.join(fixture,'questioning-output.json.gz')));
    assert.equal(createHash('sha256').update(output).digest('hex'),sources.files.find((entry:any)=>entry.source.endsWith('/questioning-output.json')).sha256);
    const manifest=prepare(root,'bc-openCard-2').manifest,runDir=path.resolve(root,manifest.report_dir),eventFile=path.join(runDir,'events.jsonl');
    const events=json(path.join(fixture,'events.json')) as Array<Record<string,unknown>>;
    const append=(rows:typeof events)=>fs.appendFileSync(eventFile,rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
    const read=()=>{
      const result=spawnSync(process.execPath,['-r',require.resolve('ts-node/register/transpile-only'),path.join(FRAMEWORK,'harness/scripts/goal-status.ts'),
        '--project-root',root,'--feature',manifest.feature,'--run-id',manifest.run_id,'--json'],{cwd:path.join(FRAMEWORK,'harness'),encoding:'utf8',timeout:30000,windowsHide:true});
      assert.equal(result.status,0,result.stderr+result.stdout);return JSON.parse(result.stdout);
    };
    append(events.slice(0,2));assert.equal(read().status,'HALTED','保留真实i12停止记录');
    const phaseDir=path.join(runDir,'phases/initial-design-questioning/initial-design-questioning-i13');fs.mkdirSync(phaseDir,{recursive:true});
    fs.copyFileSync(path.join(fixture,'blueprint-scopes.json'),path.join(phaseDir,'blueprint-before.yaml'));
    fs.copyFileSync(path.join(fixture,'request-fields.json'),path.join(phaseDir,'request-e2.json'));
    fs.copyFileSync(path.join(fixture,'result-fields.json'),path.join(phaseDir,'design-result.json'));
    fs.writeFileSync(path.join(phaseDir,'questioning-output.json'),output);
    append(events.slice(2));const resumed=read();
    assert.equal(resumed.status,'RUNNING','真实后续run_start使旧HALT失效');assert.equal(resumed.halt_reason,undefined);
    assert.equal(resumed.current.phase,'initial-design-author');assert.equal(resumed.current.run_id,manifest.run_id);
    assert.equal(resumed.last_invocation.call_status,'passed');assert.equal(resumed.last_invocation.result_usable,true);
    assert.equal(resumed.last_invocation.questioning.blockers,3);assert.equal(resumed.last_invocation.questioning.open_decisions,6);
    assert.equal(resumed.last_invocation.questioning.source,path.relative(root,path.join(phaseDir,'questioning-output.json')).replace(/\\/g,'/'));
    assert.equal(resumed.next_action,'author');assert.equal(resumed.complete,false,'历史Q交回不是当前产品完成');
    assert.equal(fs.existsSync(path.join(root,'doc/features/bc-openCard-2/blueprint/component-blueprint.yaml')),false);
  });},
},{
  name:'status watch observes halt and same-run resume in one refresh and shows the latest active responsibility',
  async run(){await withEmpty(async root=>{
    const manifest=prepare(root,'watch-original').manifest,file=path.resolve(root,manifest.report_dir,'events.jsonl');
    const append=(event:Record<string,unknown>)=>fs.appendFileSync(file,JSON.stringify({ts:new Date().toISOString(),...event})+'\n');
    append({type:'run_start'});append({type:'agent_invoke_start',invoke_id:'author-i1',phase:'initial-design-author'});
    const seen:Array<ReturnType<typeof projectInitialDesignDelivery>>=[];
    await runStatusWatchLoop({intervalMs:1,maxTicks:3,render:()=>{
      seen.push(projectInitialDesignDelivery({projectRoot:root,frameworkRoot:FRAMEWORK,manifest}));
      if(seen.length===1){append({type:'agent_invoke_end',invoke_id:'author-i1',phase:'initial-design-author',status:'waiting'});append({type:'run_end',status:'HALTED',halt_reason:'executor_waiting'});}
      if(seen.length===2){append({type:'run_start'});append({type:'agent_invoke_start',invoke_id:'author-i2',phase:'initial-design-author'});}
    }});
    assert.deepEqual(seen.map(row=>row.status),['RUNNING','HALTED','RUNNING']);
    assert(seen.every(row=>row.run_id===manifest.run_id));assert.equal(seen[2].current?.phase,'initial-design-author');
    assert.equal(seen[2].last_invocation?.call_status,'waiting');assert(!seen[2].complete);
  });},
},{
  name:'raw manifest declarations preserve absent E and explicit top-level or nested actions without normal defaults',
  async run(){await withEmpty(root=>{
    for(const extra of [{},{requested_phases:[]},{requested_phases:['testing']},{initial_design:{requested_phases:['testing']}}]){
      const file=definition(root,'raw-input',extra);const before=fs.readFileSync(file);const loaded=loadGoalManifestDefinition(file,root);
      const expected='requested_phases' in extra?extra.requested_phases:'initial_design' in extra?['testing']:undefined;
      assert.deepEqual(loaded.requestedPhases,expected);assert.deepEqual(fs.readFileSync(file),before);
    }
    assert.throws(()=>loadGoalManifestDefinition(definition(root,'conflict',{requested_phases:['ut'],initial_design:{requested_phases:['testing']}}),root),/conflicting requested_phases/);
    assert.deepEqual(fs.readdirSync(path.join(root,'doc/features')),[]);
  });},
},{
  name:'both public manifest entries leave unspecified E empty while retaining the same domain and original input bytes',
  async run(){await withEmpty(async root=>{
    const sessionInput=definition(root,'session-entry'),inputBefore=fs.readFileSync(sessionInput);
    const cli=withRuntimeTest({ root: root }, () => spawnSync(process.execPath,['-r','ts-node/register/transpile-only','scripts/goal-mode-entry.ts','--project-root',root,'--framework-root',FRAMEWORK,'--prepare-run','--run-mode','attended','--manifest',sessionInput],{cwd:path.join(FRAMEWORK,'harness'),encoding:'utf8',timeout:30_000,windowsHide:true}));
    assert.equal(cli.status,0,`${cli.stdout}\n${cli.stderr}`);const prepared=JSON.parse(cli.stdout.trim());assert.equal(prepared.type,'goal_run_prepared');
    const session=json(prepared.manifest);assert(isInitialDesignManifest(session));assert.deepEqual(session.initial_design.requested_phases,[]);
    assert.equal(session.start_phase,'coding');assert.equal(session.end_phase,'testing');assert.deepEqual(fs.readFileSync(sessionInput),inputBefore);
    const backendInput=definition(root,'backend-entry'),backendBefore=fs.readFileSync(backendInput);let calls=0;
    const exit=await withRuntimeTest({ root: root }, () => new GoalPhaseRuntime({args:['--manifest',backendInput,'--project-root',root,'--framework-root',FRAMEWORK,'--foreground-ok','--authorize-autonomy'],authorization,
      executor:{async execute(context){if(context.phase===REQUEST_EXPECTATIONS_PHASE)return independentInput(context);calls++;assert.equal(context.phase,'initial-design-author');assert(context.instruction?.includes(requirement));assert(!context.instruction?.includes('## Knowledge inputs'));return {status:'waiting',phase:context.phase,details:'受控运输仅证明原始输入出生，不产生设计或通过结果。',exitCode:0,stdout:'',stderr:'',command:'bounded-phase-input-observer'};}}}).run());
    assert.equal(calls,1);assert.notEqual(exit,0);
    const runs=featureFilePath(root,'backend-entry','goal-runs');const ids=fs.readdirSync(runs).filter(id=>!id.startsWith('.'));assert.equal(ids.length,1);
    const backend=json(path.join(runs,ids[0],'manifest.json'));assert(isInitialDesignManifest(backend));
    assert.deepEqual(backend.initial_design.requested_phases,[]);assert.equal(backend.start_phase,session.start_phase);assert.equal(backend.end_phase,session.end_phase);
    assert.deepEqual(fs.readFileSync(backendInput),backendBefore);
    for(const manifest of [session,backend])for(const field of ['execution_scope','phase_chain','chain_override','run_base_sha'] as const)assert.equal(manifest[field],undefined,field);
  });},
},{
  name:'managed initial author freezes only the effective design knowledge in the actual request and keeps the blueprint write boundary',
  async run(){await withEmpty(async root=>{
    const feature='design-knowledge-input';
    const source='doc/extensions/design-knowledge/knowledge/design.md';
    const body='# 真正由宿主提供的设计文本\n按原需求保留默认值决策与正式交接。\n';
    putPlugin(root, 'design-knowledge', { declaration: { bindings: { design: {
      at: 'component-design.before_discovery@1', kind: 'knowledge', ref: 'knowledge/design.md',
    } } }, files: { 'knowledge/design.md': body } });
    const input=definition(root,feature);let calls=0;
    const exit=await withRuntimeTest({root},()=>new GoalPhaseRuntime({
      args:['--manifest',input,'--project-root',root,'--framework-root',FRAMEWORK,'--foreground-ok','--authorize-autonomy'],authorization,
      executor:{async execute(context){
        if (context.phase === REQUEST_EXPECTATIONS_PHASE) {
          assert(!context.instruction?.includes(body));
          return independentInput(context);
        }
        calls++;
        const issued=executionRequestForInvoke(context.runDir,context.attemptId);
        assert(issued,'原作者执行前须真实签发请求');
        assert.equal(issued.request.context.phase,'initial-design-author');
        assert.equal(issued.request.context.instruction,context.instruction);
        assert.equal(context.instruction?.split(body).length,2,'生效正文在作者提示中恰好交付一次');
        assert(context.instruction?.includes(source));
        const material=context.workInput?.material;
        assert.deepEqual(issued.request.context.workInput?.material,material);
        const segments=material?.segments as unknown[] | undefined;
        const delivered = segments?.find(segment => !!segment && typeof segment === 'object' && 'extension_preparation' in segment) as {
          extension_preparation: { bindings: Array<{ path: string; resource_sha256: string }> };
        } | undefined;
        assert.equal(delivered?.extension_preparation.bindings[0].path, source);
        assert.match(delivered?.extension_preparation.bindings[0].resource_sha256 ?? '', /^[0-9a-f]{64}$/);
        assert.deepEqual(issued.request.snapshot_options?.ownedPrefixes,[`doc/features/${feature}/blueprint`]);
        assert.equal(fs.readFileSync(path.join(root,source),'utf8'),body);
        return {status:'waiting',phase:context.phase,exitCode:0,stdout:'',stderr:'',command:'design-knowledge-observer'};
      }},
    }).run());
    assert.equal(calls,1);assert.notEqual(exit,0);
  });},
},{
  name: 'initial design handoff signs under the manager lock and the subsequent stop sees the original request',
  async run() { await withEmpty(async root => {
    const feature = 'design-extension-issuance';
    const extensionRoot = putPlugin(root, 'design-action', { declaration: {
      provides: { skills: { 'design-action': 'skills/design-action/SKILL.md' } },
      bindings: { action: { at: 'component-design.before_discovery@1', kind: 'action', ref: 'design-action' } },
    }, files: { 'skills/design-action/SKILL.md': '# Extension action in the first signed design request\n' } });
    const skill = path.join(extensionRoot, 'skills/design-action/SKILL.md');
    const input = definition(root, feature);
    let starts = 0;
    let deliveries = 0;
    const append = fs.appendFileSync;
    const observeAppend = mock.method(require('fs') as typeof fs, 'appendFileSync', (...args: Parameters<typeof append>) => {
      append(...args);
      const [file, data] = args;
      const line = String(data);
      if (typeof file === 'string' && path.basename(file) === 'events.jsonl'
        && line.includes('"type":"agent_invoke_start"') && line.includes('"phase":"initial-design-author"')) {
        starts++;
        assert.throws(() => withExtensionWrite(root, FRAMEWORK, () => assert.fail('management entered during issuance')),
          ExtensionWriteBusyError);
      }
    });
    try {
      const options = { args: ['--manifest', input, '--project-root', root, '--framework-root', FRAMEWORK, '--foreground-ok', '--authorize-autonomy'], authorization };
      const previous = await readAttendedExpectations(root, options);
      const exit = await withRuntimeTest({ root }, () => new GoalPhaseRuntime({
        ...options,
        sessionHandoff: { ...previous, onRequest: issued => {
          deliveries++;
          assert.equal(starts, 1);
          const { context } = issued.request;
          assert.equal(context.phase, 'initial-design-author');
          assert(context.instruction?.includes('doc/extensions/design-action/skills/design-action/SKILL.md'));
          const original = executionRequestForInvoke(context.runDir, issued.request.invoke_id);
          assert.equal(original?.reference.sha256, issued.reference.sha256);
          assert.equal(original?.event.type, 'phase_start');
          const closed = withExtensionWrite(root, FRAMEWORK, () => changeExtension('disable', {
            projectRoot: root, frameworkRoot: FRAMEWORK, ability: 'design-action',
          }));
          assert.equal(closed.outcomes[0]?.state, 'pending');
          assert.deepEqual(closed.requestIds, [issued.request.invoke_id]);
          assert(fs.existsSync(skill));
        } },
      }).run());
      assert.equal(exit, 3);
      assert.equal(deliveries, 1);
    } finally { observeAppend.mock.restore(); }
  }); },
},{
  name: 'plan 4688 a runner failure ends INTERRUPTED with its own error in status, report and home page; a later start clears it',
  async run() { await withEmpty(async root => {
    const feature = 'demo-runner-failure';
    const { manifest } = prepare(root, feature);
    const runDir = path.join(root, manifest.report_dir);
    const args = ['--feature', feature, '--resume', manifest.run_id, '--project-root', root, '--framework-root', FRAMEWORK, '--foreground-ok'];
    const runtime = new GoalPhaseRuntime({ args, authorization, sessionHandoff: { onRequest: () => { throw new Error('demo runner failure'); } } });
    await assert.rejects(withRuntimeTest({ root, expectedInterruption: 'demo runner failure' }, () => runtime.run()), /demo runner failure/);
    const sentence = '运行器异常中断：demo runner failure';
    const end = [...eventRows(path.join(runDir, 'events.jsonl'))].reverse().find(event => event.type === 'run_end');
    assert.equal(end.status, 'INTERRUPTED');
    const report = json(path.join(runDir, 'goal-report.json'));
    assert.equal(report.status, 'INTERRUPTED');
    assert.equal(report.interruption, sentence);
    assert.equal(report.next_action, 'inspect_interruption');
    const lines = initialDesignDeliveryLines(report);
    assert.equal(lines[1], '状态：运行器异常中断；交付完成：false');
    assert(lines.includes(`停止原因：${sentence}`) && !lines.some(line => line.startsWith('下一责任方')), lines.join('\n'));
    assert(fs.readFileSync(path.join(runDir, 'goal-report.md'), 'utf8').includes(`- 停止原因：${sentence}`));
    const home = fs.readFileSync(requirementHomePath(root, feature), 'utf8');
    assert(home.includes(`| ${manifest.run_id} | INTERRUPTED | ${sentence} |`), home);
    const waited = readGoalWaitObservation({ projectRoot: root, frameworkRoot: FRAMEWORK, featuresDir: 'doc/features', feature, runId: manifest.run_id });
    assert(waited.stopped && waited.attention && waited.detail === sentence, JSON.stringify(waited));
    fs.appendFileSync(path.join(runDir, 'events.jsonl'), JSON.stringify({ type: 'run_start', ts: new Date().toISOString(), run_id: manifest.run_id }) + '\n');
    const resumed = projectInitialDesignDelivery({ projectRoot: root, frameworkRoot: FRAMEWORK, manifest });
    assert.equal(resumed.interruption, undefined, 'a later start supersedes the old crash');
    assert.notEqual(resumed.status, 'INTERRUPTED');
  }); },
},{
  name: 'initial design blocked on extension management honours the original deadline, cancellation, and owner before signing',
  async run() {
    for (const reason of ['deadline', 'cancellation', 'owner'] as const) await withEmpty(async root => {
      const feature = `design-extension-${reason}`;
      const extensionRoot = path.join(root, 'doc/extensions');
      fs.mkdirSync(extensionRoot, { recursive: true });
      fs.writeFileSync(path.join(extensionRoot, 'manifest.yaml'), 'schema_version: "2.0"\nkind: host\nplugins: {}\n');
      const deadline = reason === 'deadline' ? new Date(Date.now() + 4_000).toISOString() : undefined;
      const { manifest } = prepare(root, feature, { userDeadlineAt: deadline });
      const runDir = path.join(root, manifest.report_dir);
      const abort = new AbortController();
      const lockPath = path.join(extensionRoot, '.manifest.lock');
      let lock: LockRecord | null = null;
      let stopTimer: NodeJS.Timeout | undefined;
      const write = fs.writeFileSync;
      const holdDuringPreparation = mock.method(require('fs') as typeof fs, 'writeFileSync', (...args: Parameters<typeof write>) => {
        write(...args);
        const [file] = args;
        if (typeof file !== 'string' || path.basename(file) !== 'prompt.md' || !file.includes('initial-design-author')) return;
        assert(!lock);
        lock = tryAcquireLock(lockPath, {});
        assert(lock);
        if (reason === 'cancellation') stopTimer = setTimeout(() => abort.abort(), 350);
        if (reason === 'owner') stopTimer = setTimeout(() => {
          const control = readRunControl(runDir, manifest.run_id);
          assert(control?.owner);
          releaseRunOwner(runDir, { run_id: manifest.run_id, owner_id: control.owner.owner_id, epoch: control.current_epoch });
          forceTakeoverRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'session', owner_id: 'replacement' });
        }, 350);
      });
      try {
        const options = {
          args: ['--feature', feature, '--resume', manifest.run_id, '--project-root', root, '--framework-root', FRAMEWORK,
            '--foreground-ok', '--authorize-autonomy'],
          authorization, executionControls: { signal: abort.signal },
        };
        const previous = await readAttendedExpectations(root, options);
        const runtime = new GoalPhaseRuntime({
          ...options,
          sessionHandoff: { ...previous, onRequest: () => assert.fail('expired or cancelled author request must not be issued') },
        });
        if (reason === 'owner') {
          await assert.rejects(withRuntimeTest({ root, expectedInterruption: 'stale owner rejected' }, () => runtime.run()),
            /stale owner rejected/);
          assert(fs.existsSync(lockPath));
          const events = eventRows(path.join(runDir, 'events.jsonl'));
          assert(!events.some(event => event.type === 'run_end' || event.type === 'agent_invoke_start' && event.phase === 'initial-design-author'));
          assert.equal(readRunControl(runDir, manifest.run_id)?.owner?.owner_id, 'replacement');
          return;
        }
        assert.equal(await withRuntimeTest({ root }, () => runtime.run()), 1);
        assert(lock && fs.existsSync(lockPath), 'the original authority boundary ends the wait while management still holds its lock');
        const events = eventRows(path.join(runDir, 'events.jsonl'));
        assert(!events.some(event => event.type === 'agent_invoke_start' && event.phase === 'initial-design-author'));
        const end = [...events].reverse().find(event => event.type === 'run_end');
        assert.match(end.error, reason === 'deadline' ? /时限已到/ : /请求已取消/);
        if (deadline) assert.equal(json(path.join(runDir, 'manifest.json')).user_deadline_at, deadline);
      } finally {
        holdDuringPreparation.mock.restore();
        if (stopTimer) clearTimeout(stopTimer);
        const held = lock as LockRecord | null;
        if (held) releaseLock(lockPath, held.ownerId);
      }
    });
  },
},{
  name:'new roots preserve explicit requested work while historical phase bounds do not restrict the unit author',
  async run(){await withEmpty(root=>{
    const defaultRoot=prepare(root,'default-policy').manifest;assert.deepEqual(defaultRoot.initial_design.requested_phases,[]);
    const explicitRoot=prepare(root,'explicit-policy',{requestedPhases:['testing']}).manifest;assert.deepEqual(explicitRoot.initial_design.requested_phases,['testing']);
    const narrowed=prepare(root,'narrow-policy',{startPhase:'plan',endPhase:'ut'}).manifest;assert.equal(narrowed.start_phase,'plan');assert.equal(narrowed.end_phase,'ut');assert.deepEqual(narrowed.initial_design.requested_phases,[]);
    const requiredCheck=prepare(root,'outside-old-phase-window',{startPhase:'plan',endPhase:'ut',requestedPhases:['testing']}).manifest;
    assert.deepEqual(requiredCheck.initial_design.requested_phases,['testing']);
    assert.throws(()=>prepare(root,'unknown-capability',{requestedPhases:['unknown-check-family']}),/outside request domain/);
    for(const manifest of [defaultRoot,explicitRoot,narrowed])assert.equal(manifest.phase_chain,undefined);
  });},
},{
  name:'public root exposes real activity and an explicit unchanged deadline without synthesizing a quota or default deadline',
  async run(){await withEmpty(root=>{
    const deadline='2030-01-01T00:00:00.000Z';
    const roots=[prepare(root,'activity-default').manifest,prepare(root,'activity-explicit',{requestedPhases:['testing'],userDeadlineAt:deadline}).manifest];
    assert.equal(roots[0].user_deadline_at,undefined);assert.equal(roots[1].user_deadline_at,deadline);
    const again=prepare(root,'activity-explicit',{requestedPhases:['testing'],userDeadlineAt:'2031-01-01T00:00:00.000Z'}).manifest;
    assert.equal(again.run_id,roots[1].run_id);assert.equal(again.user_deadline_at,deadline,'rejoin never silently extends the original explicit deadline');
    for(const manifest of roots){
      const projection=projectInitialDesignDelivery({projectRoot:root,frameworkRoot:FRAMEWORK,manifest});
      assert.equal(projection.activity.calls,0);assert(projection.activity.active_ms>=0);assert(!('budget' in projection));
      assert(!projection.current_disposition.completionEligible && !projection.complete,'missing real design/CU/assembly evidence cannot look complete');
    }
  });},
}];

cases.push({
  name: 'a18 original request grants explicit test preparation without granting read or verification targets',
  async run() {
    const f = requestFixture('ut');
    const previousHome = process.env.CLAUDE_CONFIG_DIR;
    try {
      const home = path.join(f.root, 'native');
      const sessionFile = path.join(home, 'projects', 'fixture', 'grant-test.jsonl');
      const testFile = 'tests/value.test.cjs', source = 'src/value.js', auxiliary = 'src/aux.js';
      process.env.CLAUDE_CONFIG_DIR = home;
      fs.mkdirSync(path.dirname(sessionFile), { recursive: true });
      fs.writeFileSync(path.join(f.root, auxiliary), 'exports.aux = 1;\n');
      const event = { cwd: f.root, sessionId: 'grant-test', timestamp: new Date().toISOString() };
      const native = [
        { type: 'user', uuid: 'original', message: { role: 'user', content: '按特别简单处理：修复 src/value.js 的数值。' } },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'read-test', name: 'Read', input: { file_path: path.join(f.root, testFile) } }] } },
        { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-test', content: fs.readFileSync(path.join(f.root, testFile), 'utf8') }] } },
      ];
      fs.writeFileSync(sessionFile, native.map(row => JSON.stringify({ ...event, ...row })).join('\n') + '\n');
      const sessionRef = sessionFile + '#original';
      const prepared = prepareDesignRequest({ projectRoot: f.root, frameworkRoot: f.framework,
        blueprintId: 'grant-test', sessionRef, targets: [source], reportDir: 'doc/reports/grant-test' });
      assert(prepared.intake && !prepared.originGap, prepared.originGap);
      assert.equal(prepared.intake.source_reads, undefined, 'ordinary intake does not turn native Read into a grant');
      assert.deepEqual(json(prepared.requestFile).baseline, { head: 'WORKTREE' });
      const observation = {
        kind: 'construction', blueprintPath: '', candidatesPath: '', issues: [],
        request: { frame: 'trivial', prepared, implementation: true },
      } as const;
      assert.deepEqual(initialRequestWriteTargets(f.root, f.framework, { ...observation, issues: [] }), [source]);
      prepareAutomaticRequest(f.root, f.framework, {
        phase: 'ut', 'session-ref': sessionRef, target: auxiliary, 'test-target': testFile,
        'allow-test-write': testFile, 'prepare-request': true,
        'report-dir': path.relative(f.root, path.join(prepared.reportDir, 'ut')),
      }, { requestFile: prepared.requestFile, sourceRefs: prepared.sourceRefs, intake: prepared.intake, requestedResult: prepared.intake.user.text });
      const writes = initialRequestWriteTargets(f.root, f.framework, { ...observation, issues: [] });
      assert.deepEqual(writes.sort(), [source, testFile].sort(), 'the explicit test grant does not grant writes to the verification target');
    } finally {
      if (previousHome === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = previousHome;
      clearFrameworkConfigCache();
      fs.rmSync(f.root, { recursive: true, force: true });
    }
  },
});

export const runAll = () => runUnitCasesAsync(cases);
