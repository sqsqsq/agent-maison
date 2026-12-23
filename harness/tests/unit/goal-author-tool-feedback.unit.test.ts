import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { clearFrameworkConfigCache } from '../../config';
import { GoalPhaseRuntime } from '../../scripts/goal-phase-runtime';
import { prepareAutomaticRequest, prepareDesignRequest, prepareDesignRequestWithSource } from '../../scripts/utils/automatic-request';
import { buildInitialDesignGoalManifest, type InitialDesignGoalManifest } from '../../scripts/utils/goal-manifest';
import { casAcquireRunOwner, ensureRunControl, releaseRunOwner } from '../../scripts/utils/goal-run-control';
import { createGoalRun } from '../../scripts/utils/goal-run-creation';
import { initialDesignAuthorInstruction, initialDesignRequestOptions, initialRequestTestWrites, prepareInitialDesignDraft, type InitialDesignObservation } from '../../scripts/utils/initial-design-delivery';
import * as observations from '../../scripts/utils/independent-request-observations';
import type { PhaseWriteBoundaryResolution } from '../../scripts/utils/phase-write-boundary';
import { workUnitMayWritePath, workUnitWriteDisposition } from '../../scripts/utils/repair-responsibility';
import { writeHostFile } from '../utils/real-chain-host';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { oneLayer } from '../utils/architecture-fixture';

interface Issued { label?: string; prompt: string; boundary?: PhaseWriteBoundaryResolution }
interface Prepared { root: string; frameworkRoot: string; manifest: InitialDesignGoalManifest; observation: InitialDesignObservation }

/** Takes a real project to its first construction call and stops there, before any native invocation. */
async function launch(input: { files: Record<string, string>; config: object; requirement: string; phases: string[]; targets?: string[]; tests?: string[]; managed?: boolean;
  scopeMessages?: Array<{ text: string; accepted: boolean }>; independentScope?: string },
  check: (result: Awaited<ReturnType<GoalPhaseRuntime['constructWorkUnit']>>, issued: Issued | undefined) => void, prepared?: (state: Prepared) => void): Promise<void> {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'goal-author-tool-feedback-')));
  const frameworkRoot = path.resolve(__dirname, '../../..');
  const readExpectations = observations.readIndependentRequestExpectations;
  const readComparison = observations.readIndependentDesignComparison;
  const nativeHome = process.env.CLAUDE_CONFIG_DIR;
  try {
    const { requirement } = input;
    writeHostFile(root, 'framework.config.json', JSON.stringify({ schema_version: '1.0', project_name: 'Tool feedback', ...input.config }));
    for (const [file, text] of Object.entries({ ...input.files, 'doc/request.md': requirement })) writeHostFile(root, file, text);
    const manifest = buildInitialDesignGoalManifest({ feature: 'tool-feedback', run_id: 'run-1', adapter: 'deepseek-harness', requirement,
      unattended: { write_mode: 'full-access', approval_mode: 'never', ...(input.managed ? { managed_execution_only: true } : {}) },
      initial_design: { completion_target: 'feature', requested_results: [requirement], requested_phases: input.phases } },
    { projectRoot: root });
    const born = createGoalRun({ projectRoot: root, frameworkRoot, manifest, chain: [] });
    const runDir = path.dirname(born.manifestPath);
    const { blueprintPath } = prepareInitialDesignDraft({ projectRoot: root, blueprintId: manifest.feature,
      sourceRefs: [`${manifest.report_dir}/manifest.json#requirement`], observedAt: manifest.created_at });
    const session = 'native/projects/project/native.jsonl', sessionRef = (input.tests || input.scopeMessages) && `${path.join(root, session)}#source-user`;
    const original = { type: 'user', uuid: 'source-user', cwd: root, sessionId: 'native', timestamp: new Date().toISOString(), message: { role: 'user', content: requirement } };
    if (sessionRef) {
      process.env.CLAUDE_CONFIG_DIR = path.join(root, 'native');
      writeHostFile(root, session, JSON.stringify(original) + '\n');
    }
    const options = { ...initialDesignRequestOptions(root, frameworkRoot, manifest), sessionRef, targets: input.targets };
    let design = prepareDesignRequest(options);
    for (const [index, message] of (input.scopeMessages ?? []).entries()) {
      const id = `scope-message-${index}`;
      fs.appendFileSync(path.join(root, session), JSON.stringify({ ...original, uuid: id, message: { role: 'user', content: message.text } }) + '\n');
      if (message.accepted) {
        design = await prepareDesignRequestWithSource(options);
        const stored = JSON.parse(fs.readFileSync(design.requestFile, 'utf8')).intake_context;
        assert(stored?.user_messages.some((user: { id: string; text: string }) => user.id === id && user.text === message.text), `正常准备已受理 ${id}`);
      } else {
        design = prepareDesignRequest({ ...options, readonly: true });
        assert(design.intake?.user_messages?.some(user => user.id === id && user.text === message.text), `只读原生可见 ${id}`);
        assert(!JSON.parse(fs.readFileSync(design.requestFile, 'utf8')).intake_context.user_messages.some((user: { id: string }) => user.id === id));
      }
    }
    if (input.tests) {
      prepareAutomaticRequest(root, frameworkRoot, { phase: 'ut', 'session-ref': sessionRef, 'test-target': input.tests, 'allow-test-write': input.tests,
        'prepare-request': true, 'report-dir': path.relative(root, path.join(design.reportDir, 'ut')) }, { ...design, requestedResult: requirement });
      assert.deepEqual(initialRequestTestWrites(root, frameworkRoot, design), [...input.tests].sort(), 'the named unit tests are part of this request');
    }
    const observation: InitialDesignObservation = { kind: 'author', blueprintPath,
      candidatesPath: path.join(path.dirname(blueprintPath), 'change-unit-candidates.json'), issues: [],
      request: { frame: input.tests ? 'trivial' : 'small', prepared: design, implementation: true } };
    const scopeSources = input.scopeMessages ? observations.independentRequestSources(root, manifest) : undefined;
    if (input.independentScope) {
      writeHostFile(root, 'doc/independent-scope.md', input.independentScope);
      scopeSources!.push({ source_ref: 'doc/independent-scope.md', text: input.independentScope, sha256: createHash('sha256').update(input.independentScope).digest('hex') });
    }
    Object.assign(observations, {
      readIndependentRequestExpectations: () => ({ items: [{ source_ref: scopeSources?.[0]?.source_ref ?? 'doc/request.md', initial_state: '已进入应用', action: '查看提示',
        expected_result: '显示就绪', close_condition: '可以看到就绪提示' }], interpretations: [], invokeId: 'source', providerSessionId: 'independent',
        sources: scopeSources ?? [{ source_ref: 'doc/request.md', text: requirement, sha256: createHash('sha256').update(requirement).digest('hex') }] }),
      readIndependentDesignComparison: () => undefined,
    });
    prepared?.({ root, frameworkRoot, manifest, observation });

    const control = ensureRunControl(runDir, manifest.run_id);
    const acquired = casAcquireRunOwner(runDir, manifest.run_id, control.current_epoch, { kind: 'process', owner_id: 'fixture', pid: process.pid });
    assert(acquired.ok);
    try {
      const emit = (event: Record<string, unknown>) => fs.appendFileSync(born.eventsPath, JSON.stringify({
        ts: new Date().toISOString(), run_id: manifest.run_id, ...event,
      }) + '\n');
      emit({ type: 'run_start' });
      const runtime = new GoalPhaseRuntime();
      let issued: Issued | undefined;
      runtime.invokeDesignOwner = async (_manifest, _root, _framework, _token, _purpose, prompt, guard, _emit, _continued, _accepted, label) => {
        issued = { label, prompt, boundary: guard?.resolution as PhaseWriteBoundaryResolution | undefined };
        return { started: true, ok: true, handoff: true, detail: 'fixture stops before the native invocation' };
      };
      check(await runtime.constructWorkUnit(manifest, root, frameworkRoot, acquired.token, emit, observation), issued);
    } finally {
      releaseRunOwner(runDir, acquired.token);
    }
  } finally {
    Object.assign(observations, { readIndependentRequestExpectations: readExpectations, readIndependentDesignComparison: readComparison });
    if (nativeHome === undefined) delete process.env.CLAUDE_CONFIG_DIR; else process.env.CLAUDE_CONFIG_DIR = nativeHome;
    clearFrameworkConfigCache();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const stated = (body: string) => `结算页显示余额。\n\n## Scope 声明与继承\n\`\`\`yaml\n${body}\nrationale: 只改结算\n\`\`\`\n`;
const scoped = (names: string) => stated(`in_scope_modules: [${names}]\nout_of_scope_modules: []`);
const nestedPackages = {
  'build-profile.json5': JSON.stringify({ app: { products: [{ name: 'default' }] }, modules: [{ name: 'Pay', srcPath: './packages/pay' },
    { name: 'Core', srcPath: './packages/pay/core' }, { name: 'Card', srcPath: './packages/card' }] }),
  'packages/pay/src/main/ets/Pay.ets': '', 'packages/pay/core/src/main/ets/Core.ets': '', 'packages/card/src/main/ets/Card.ets': '',
  'packages/tooling/src/main/ets/Deploy.ets': '',
};
const hmos = { project_profile: { name: 'hmos-app' } }, generic = { project_profile: { name: 'generic' } };

/** What the issued boundary lets this caller write, asked through the same reader that judges real writes. */
const writes = (issued: Issued | undefined, files: string[]) => files.map(file => {
  assert(issued?.boundary, 'the call carries its write boundary');
  return workUnitMayWritePath(issued.boundary, file);
});

export function runAll() {
  return runUnitCasesAsync([...[true, false].map(managed => ({
    name: `work-unit and design author prompts reflect ${managed ? 'managed-only' : 'ordinary'} execution`,
    run: () => launch({ managed, requirement: '显示就绪提示，完成实现。运行设备单测和应用界面核验。', phases: ['coding', 'ut', 'testing'], targets: ['app/index.ets'],
      config: { ...hmos, architecture: oneLayer('app', 'forbid') },
      files: { 'app/index.ets': 'export const notice = "ready";\n' } }, (result, issued) => {
      assert.equal(result.status, 'handoff', JSON.stringify(result));
      assert.equal(issued?.label, 'work-unit-author');
      const { prompt } = issued!;
      assert.match(prompt, /交回 JSON 的 tools/u);
      assert.match(prompt, /"operation":"ut","test_targets"/u);
      assert.match(prompt, /检查失败不授予设备维护权限/u);
      assert.equal(prompt.includes('本请求只通过受管能力执行命令'), managed);
      assert.equal(prompt.includes('需要即席自查 UT 时'), !managed);
      assert.equal(prompt.includes('即席自查的步骤文件和临时文件都放'), !managed);
    }, ({ root, frameworkRoot, manifest, observation }) => {
      const designPrompt = initialDesignAuthorInstruction({ projectRoot: root, frameworkRoot, manifest, observation, autonomyAuthorized: true });
      assert.equal(designPrompt.includes('npm run check:component-blueprint'), !managed);
      writeHostFile(root, path.relative(root, observation.candidatesPath), '[]\n');
      const decompositionPrompt = initialDesignAuthorInstruction({ projectRoot: root, frameworkRoot, manifest,
        observation: { ...observation, kind: 'decompose', request: { ...observation.request!, frame: 'medium' } }, autonomyAuthorized: true });
      assert.equal(decompositionPrompt.includes('npm run check:change-unit'), !managed);
      assert.match(decompositionPrompt, /独立方从原来源取得的现行预期/u);
    }),
  })), {
    name: '施工授权：原请求只许 Pay 时，内层包、兄弟包和工程构建文件都不放开；没有限定时按真实包放开，旁边的目录仍不放开',
    run: async () => {
      const inside = ['packages/pay/src/main/ets/Pay.ets', 'packages/pay/src/main/ets/Added.ets'];
      const elsewhere = ['packages/pay/core/src/main/ets/Core.ets', 'packages/card/src/main/ets/Card.ets', 'build-profile.json5'];
      const never = ['packages/tooling/src/main/ets/Deploy.ets', 'doc/request.md', 'framework.config.json'];
      await launch({ requirement: scoped('Pay'), phases: ['coding'], config: hmos, files: nestedPackages }, (result, issued) => {
        assert.equal(result.status, 'handoff', JSON.stringify(result));
        assert.equal(issued?.label, 'work-unit-author');
        assert.deepEqual(writes(issued, inside), [true, true], '限定的包');
        assert.deepEqual(writes(issued, [...elsewhere, ...never]), Array(6).fill(false), '限定之外');
        assert.equal(issued!.boundary!.observeNewPaths, false, '限定之外的新路径不作为待观察的改动');
        assert.deepEqual(elsewhere.map(file => workUnitWriteDisposition(issued!.boundary!, file)), ['denied', 'denied', 'denied'], '限定之外的改动是拒绝，不是只记录');
      });
      await launch({ requirement: '结算页显示余额。', phases: ['coding'], config: hmos, files: nestedPackages }, (_result, issued) => {
        assert.deepEqual(writes(issued, [...inside, ...elsewhere]), Array(5).fill(true), '未限定时的真实包和构建文件');
        assert.deepEqual(writes(issued, never), [false, false, false], '放着源码但构建声明里没有的目录、原始来源和框架配置');
        assert.equal(workUnitWriteDisposition(issued!.boundary!, 'packages/tooling/src/main/ets/Deploy.ets'), 'observed', '整单交付时域外改动照旧只记录');
      });
    },
  }, {
    name: '施工授权：点名的模块找不到、同名多处或声明读不出时停在原请求，不退回全工程，也不启动作者',
    run: async () => {
      const twins = { 'apps/Pay/src/main/ets/A.ets': '', 'libs/Pay/src/main/ets/B.ets': '' };
      for (const [names, files, reason] of [['Pay, Ghost', nestedPackages, /Ghost（未找到）/u], ['Pay', twins, /Pay（apps\/Pay、libs\/Pay）/u],
        ['Pay\nx', nestedPackages, /声明不可读/u]] as const) {
        await launch({ requirement: scoped(names), phases: ['coding'], files,
          config: files === twins ? { ...hmos, architecture: { ...oneLayer(), outer_layers: ['apps', 'libs'].map(id => ({ id, can_depend_on: [], intra_layer_deps: 'dag' })) } } : hmos }, (result, issued) => {
          assert.equal(result.status, 'wait', JSON.stringify(result));
          assert.match((result as { detail: string }).detail, reason);
          assert.equal(issued, undefined, '没有启动作者');
        });
      }
    },
  }, {
    name: '施工授权：单测与源码受同一个 Scope 约束，请求点名的单测也不例外；只写排除时其余照旧，正向列表为空时不启动作者',
    run: async () => {
      const dirs = ['packages/pay', 'packages/pay/core', 'packages/card'];
      const sources = ['Pay', 'Core', 'Card'].map((name, index) => `${dirs[index]}/src/main/ets/${name}.ets`), tests = dirs.map(dir => `${dir}/src/ohosTest/ets/test/Added.test.ets`);
      const files = { ...nestedPackages, ...Object.fromEntries(dirs.map(dir => [`${dir}/src/ohosTest/module.json5`, '{"module":{"name":"test"}}'])) };
      for (const named of [false, true]) for (const [scope, open] of [[scoped('Pay'), [true, false, false]],
        [stated('in_scope_modules: [Core]\nout_of_scope_modules: [Pay]'), [false, true, false]], [stated('out_of_scope_modules: [Card]'), [true, true, false]],
        ['结算页显示余额。', [true, true, true]]] as const) {
        await launch({ requirement: named ? `按特别简单处理：${scope}` : scope, phases: ['coding', 'ut'], config: hmos, files, ...(named ? { targets: sources, tests } : {}) }, (result, issued) => {
          const why = `${named ? '点名' : '未点名'}单测；${scope}；${JSON.stringify(result)}`;
          assert.equal(issued?.label, 'work-unit-author', why);
          assert.deepEqual(writes(issued, sources), open, `源码；${why}`);
          assert.deepEqual(writes(issued, tests), open, `单测；${why}`);
          assert.deepEqual([...sources, ...tests].map(file => workUnitWriteDisposition(issued!.boundary!, file)),
            [...open, ...open].map(allowed => allowed ? 'allowed' : 'denied'), `范围外是拒绝；${why}`);
          if (named) assert.deepEqual(/本请求的单测可写 ([^。]*)。/u.exec(issued!.prompt)?.[1].split('、').sort(), tests.filter((_, index) => open[index]).sort(), `告诉作者的单测也一致；${why}`);
        });
      }
      await launch({ requirement: `按特别简单处理：${stated('in_scope_modules: []\nout_of_scope_modules: [Card]')}`, phases: ['coding', 'ut'], config: hmos, files,
        targets: sources, tests }, (result, issued) => {
        assert.equal(result.status, 'wait', JSON.stringify(result));
        assert.equal(issued, undefined, '没有启动作者');
      });
    },
  }, {
    name: '已受理的明确模块 Scope 更正逐字段生效，不扩大文件限制或独立来源',
    run: async () => {
      const files = ['packages/pay/src/main/ets/Pay.ets', 'packages/pay/core/src/main/ets/Core.ets', 'packages/card/src/main/ets/Card.ets'];
      const correction = (body: string, accepted = true) => ({ text: '更正原请求 source-user 的 Scope。' + stated(body), accepted });
      const broader = 'in_scope_modules: [Pay, Card]';
      const both = broader + '\nout_of_scope_modules: [Card]';
      const clear = correction('out_of_scope_modules: []');
      const contexts: Array<{ requirement: string; scopeMessages: Array<{ text: string; accepted: boolean }>; open: boolean[]; independentScope?: string }> = [
        { requirement: stated(both), scopeMessages: [clear], open: [true, false, true] },
        { requirement: stated(both), scopeMessages: [clear, correction('out_of_scope_modules: [Card]')], open: [true, false, false] },
        { requirement: scoped('Pay'), scopeMessages: [correction(broader)], open: [true, false, true] },
        { requirement: stated(both), scopeMessages: [correction(broader)], open: [true, false, false] },
        { requirement: scoped('Pay'), scopeMessages: [correction(broader)], independentScope: scoped('Card'), open: [false, false, true] },
        { requirement: scoped('Pay'), scopeMessages: [{ text: '继续原请求 source-user，补充：' + stated(broader), accepted: true }], open: [true, false, false] },
        { requirement: scoped('Pay'), scopeMessages: [correction(broader, false)], open: [true, false, false] },
        { requirement: scoped('Pay'), scopeMessages: [correction(broader)], independentScope: stated('out_of_scope_modules: [Card]'), open: [true, false, false] },
        { requirement: stated(both), scopeMessages: [correction('out_of_scope_modules: null')], open: [true, false, false] },
        { requirement: scoped('Pay') + '\n只修改 packages/pay/src/main/ets/Pay.ets。', scopeMessages: [correction(broader)], open: [true, false, false] },
        { requirement: stated(both), scopeMessages: [{ text: '更正原请求 source-user。参考 packages/card/src/main/ets/Card.ets。', accepted: true }], open: [true, false, false] },
      ];
      for (const { requirement, scopeMessages, open, independentScope } of contexts) {
        await launch({ requirement, phases: ['coding'], files: nestedPackages, config: hmos, scopeMessages, independentScope }, (result, issued) => {
          const why = JSON.stringify({ requirement, scopeMessages, result });
          assert.equal(issued?.label, 'work-unit-author', why);
          assert.deepEqual(writes(issued, files), open, why);
          assert.deepEqual(files.map(file => workUnitWriteDisposition(issued!.boundary!, file)), open.map(value => value ? 'allowed' : 'denied'), why);
        });
      }
    },
  }, {
    name: '施工授权：平铺目录和根级单文件工程各自可写，旁边的脚本不带入；仅核验时任何产品文件都不可写',
    run: async () => {
      for (const [files, own, other] of [[{ 'src/app/main.ts': '', 'tools/run.ts': '' }, ['src/app/main.ts', 'src/app/added.ts'], 'tools/run.ts'],
        [{ 'app/pay/index.js': '', 'tools/run.js': '' }, ['app/pay/index.js', 'app/pay/added.js'], 'tools/run.js'],
        [{ 'main.py': '', 'tools/run.py': '' }, ['main.py'], 'tools/run.py']] as const) {
        await launch({ requirement: '显示余额。', phases: ['coding'], config: generic, files }, (result, issued) => {
          assert.equal(issued?.label, 'work-unit-author', JSON.stringify(result));
          assert.deepEqual(writes(issued, [...own, other]), [...own.map(() => true), false], JSON.stringify(own));
        });
      }
      await launch({ requirement: '只修改 tools/run.js，让它显示余额。', phases: ['coding'], config: generic,
        files: { 'src/main.js': '', 'tools/run.js': '', 'tools/other.js': '' } }, (result, issued) => {
        assert.equal(issued?.label, 'work-unit-author', JSON.stringify(result));
        assert.deepEqual(writes(issued, ['tools/run.js', 'tools/other.js']), [true, false], '原请求只许改已知源码之外的一个文件');
      });
      await launch({ requirement: '核对结算页是否显示余额。', phases: ['review'], config: hmos, files: nestedPackages }, (result, issued) => {
        assert.equal(issued?.label, 'work-unit-verifier', JSON.stringify(result));
        assert.deepEqual(writes(issued, Object.keys(nestedPackages)), Object.keys(nestedPackages).map(() => false), '独立核验方');
      });
    },
  }]);
}
