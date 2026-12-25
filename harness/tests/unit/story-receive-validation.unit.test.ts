import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as YAML from 'yaml';
import { prepareCanonicalBlueprintSource } from '../../scripts/check-component-blueprint';
import type { AgentInvokeOptions, HeadlessInvokePlan, AgentInvokeResult } from '../../scripts/utils/agent-invoke';
import { parseAdapterModelBinding } from '../../scripts/utils/adapter-model';
import { bindDesignRequestBlueprint } from '../../scripts/utils/automatic-request';
import { componentBlueprintPath } from '../../scripts/utils/component-blueprint-path';
import { readPublicationCompletion } from '../../scripts/utils/design-publication';
import { refreshBlueprintFingerprints } from '../../scripts/utils/design-repair-unattended';
import { deliverDirectDesignPublication } from '../../scripts/utils/direct-design-publication';
import { prepareDesignExtensions } from '../../scripts/utils/design-extension-preparation';
import { changeExtension, withExtensionWrite } from '../../scripts/utils/extension-lifecycle';
import { DESIGN_COMPARISON_PHASE, REQUEST_EXPECTATIONS_PHASE, independentRequestSources } from '../../scripts/utils/independent-request-observations';
import { projectInitialDesignDelivery } from '../../scripts/utils/initial-design-delivery';
import { readSessionExecution, type SessionExecutionRequest } from '../../scripts/utils/session-execution-handoff';
import { runRuntimeTestChild } from '../utils/runtime-test-control';
import { testCliArgs } from '../utils/test-cli-args';
import { runUnitCasesAsync } from '../utils/unit-cases';
import { enableArchive } from './extension-test-fixture';
import { withFixture, write, png, nativeResult, goalSession, signedFixturePixelObservation, type Fixture } from './story-publication-originals.unit.test';
import { renderedFixtureReview } from './design-publication.unit.test';

const native = require('../../scripts/utils/agent-invoke') as typeof import('../../scripts/utils/agent-invoke');
const authorSid = 'receive-author';
const readerSid = 'receive-independent-reader';
const ready = { status: 'ready' };
const accepted = { status: 'ready', findings: [] };
const missingLink = 'figures/flow.png';
const badPublication = '# 收款恢复\n![付款恢复图](figures/flow.png)\n';
const body = (f: Fixture) => fs.readFileSync(path.join(f.root, f.document), 'utf8');
const imagePath = (f: Fixture) => path.posix.join(path.posix.dirname(f.document), missingLink);
/** The author's own list decides what is formal; an existing file in the declared directory is never received by itself. */
const listed = (f: Fixture) => {
  const directory = path.posix.dirname(imagePath(f));
  const absolute = path.join(f.root, directory);
  return { ...ready, resources: fs.existsSync(absolute) ? fs.readdirSync(absolute).sort().map(name => `${directory}/${name}`) : [] };
};
const plugin = 'design-story-example';
const rule = 'rules/m1-receive.json';
const validator = 'story-validation';
const script = 'scripts/validate-m1-receive.mjs';
const marker = '核对：仅查原交易';
const independentProblem = '恢复图仍指向第二次付款';
const independentClose = '恢复图显示只查询原交易，不会再次扣款';
const rulePath = 'doc/extensions/' + plugin + '/' + rule;

interface ValidatorRule {
  marker?: string;
  outcome?: 'missing' | 'write';
}

// The installed fixture action reads and hashes actual signed file identities.
// Its returned checked marker identifies the rule and source bytes it saw.
const validatorScript = `import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
export default function(input) {
  const {project_root, scope_sha256, request_file, basis, acceptance, document, resources,
    editor_sources, sources, validation_inputs} = input;
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const bytes = ref => {
    const content = fs.readFileSync(path.join(project_root, ref.path));
    assert.equal(hash(content), ref.sha256, ref.path);
    return content;
  };
  assert.equal(input.plugin_id, 'design-story-example');
  assert.match(scope_sha256, /^[a-f0-9]{64}$/);
  assert(!sources.some(ref => ref.path === request_file), 'the request carrier is not a content dependency');
  assert(input.subject_id && sources.length);
  const ruleRef = validation_inputs.find(ref => ref.path === 'doc/extensions/design-story-example/rules/m1-receive.json');
  assert(ruleRef);
  const ruleBytes = bytes(ruleRef);
  const policy = JSON.parse(ruleBytes);
  const sourceHashes = [...sources, ...resources].map(ref => hash(bytes(ref)));
  for (const ref of editor_sources) bytes({path:ref.source.split('#')[0],sha256:ref.sha256});
  const text = bytes(document).toString('utf8');
  if (basis.kind === 'trivial') assert.deepEqual(acceptance, {kind:'none',ids:[]});
  else {
    assert.equal(basis.kind, 'compact');
    assert.deepEqual(acceptance, {kind:'bound',ids:['AC-1']});
  }
  if (policy.outcome === 'missing') return {status:'waiting',reason:'fixture_evidence_missing',
    unlock_condition:'由项目检查方恢复实际所需材料后重试'};
  if (policy.outcome === 'write') fs.writeFileSync(path.join(project_root, document.path), text + '\\n未经授权写正文\\n');
  const checked = [];
  const findings = [];
  const required = [...acceptance.ids, ...(policy.marker ? [policy.marker] : [])];
  if (required.length) checked.push('final-coverage-' + hash(ruleBytes), ...new Set(sourceHashes));
  for (const value of required) if (!text.includes(value)) findings.push({kind:'counterexample',
    problem:'末版正文缺正式项 ' + value, evidence:[document.path,ruleRef.path],
    close_condition:'当前正文实际写入 ' + value});
  return {status:'success',scope_sha256,validation:{status:findings.length?'findings':'pass',
    applicable_acceptance_ids:acceptance.ids,checked,evidence_refs:[request_file,ruleRef.path,document.path],
    findings,...(!checked.length?{no_applicable_reason:'本单无蓝图编号，采用规则仅核正式编号'}:{})}};
}`;

function upgradeProvider(f: Fixture, ruleValue: ValidatorRule | undefined, version = '1.99.1', imageOutput = false) {
  const source = path.join(f.root, 'fixture-validator-package');
  const installed = path.join(f.root, 'doc/extensions', plugin);
  fs.cpSync(installed, source, { recursive: true });
  const manifest = YAML.parse(fs.readFileSync(path.join(source, 'manifest.yaml'), 'utf8'));
  manifest.version = version;
  if (ruleValue) {
    manifest.bindings[validator] = { at: 'request.delivery@1', purpose: 'check', kind: 'action', ref: script,
      enabled_by_default: false, validation_inputs: [rule] };
    write(source, script, validatorScript);
    write(source, rule, JSON.stringify(ruleValue));
  }
  if (imageOutput) manifest.bindings['story-writing'].write_paths = [{ path: 'AR/figures', match: 'directory',
    purpose: '本单正式配图', delivery: 'local' }];
  write(source, 'manifest.yaml', YAML.stringify(manifest));
  const options = { projectRoot: f.root, frameworkRoot: f.request.frameworkRoot };
  withExtensionWrite(f.root, options.frameworkRoot, () => changeExtension('install', { ...options, source }));
  enableArchive(f.root, options.frameworkRoot);
  fs.rmSync(source, { recursive: true, force: true });
}

function setValidation(f: Fixture, enabled: boolean) {
  withExtensionWrite(f.root, f.request.frameworkRoot, () => changeExtension(enabled ? 'enable' : 'disable', {
    projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, ability: plugin, binding: validator,
  }));
}

function installValidation(f: Fixture, ruleValue: ValidatorRule, enabled = true, imageOutput = false) {
  upgradeProvider(f, ruleValue, '1.99.1', imageOutput);
  if (enabled) setValidation(f, true);
}

function bindCompactFixture(f: Fixture, criterion: string) {
  const original = f.current();
  const items = original.currentScopeItems;
  const feature = f.request.blueprintId;
  const blueprint = { artifact: 'component-blueprint@1', blueprint_id: feature, component_id: feature, revision: 1,
    discovery: { inputs: { current_scope_items: items }, requirement_traceability: items.map(item => ({ item_id: item.item_id, blueprint_refs: ['view:development/node:change'] })) },
    design_views: [{ view_id: 'development', nodes: [{ node_id: 'change', owner: 'wallet-owner', current_state: '当前钱包入口',
      target_state: '钱包入口展示最近使用', provenance: items[0]!.provenance, verification_refs: [criterion],
      acceptance: { criteria: [{ id: criterion, priority: 'P1', description: '显示最近使用状态', testable: true,
        verification_steps: ['打开钱包入口'], expected_result: '最近使用状态可见', ut_layer: 'unit', ut_focus: '入口状态' }] },
      contracts: { files: ['src/title.ts'] } }] }] };
  refreshBlueprintFingerprints(blueprint);
  write(f.root, componentBlueprintPath(f.root, feature), YAML.stringify(blueprint));
  prepareCanonicalBlueprintSource(f.root, feature, { requestIntake: original.intake, requestSourceItems: items,
    requestExternalSource: true }, { requestFile: original.requestFile });
  assert(bindDesignRequestBlueprint(f.request));
}

const hashFile = (f: Fixture, relative: string) => createHash('sha256').update(fs.readFileSync(path.join(f.root, relative))).digest('hex');

function assertFormalPass(f: Fixture, ref?: string) {
  const result = f.state().validation?.result;
  assert.equal(result?.validation?.status, 'pass', JSON.stringify(result));
  if (ref) assert(result.validation.checked.some((check: string) => check.includes(hashFile(f, ref))), JSON.stringify(result));
}

type ControlledRole = (issued: SessionExecutionRequest, options: AgentInvokeOptions, plan: HeadlessInvokePlan, call: number) =>
  object | Promise<object>;

type Rebuild = { nativeFailure: AgentInvokeResult };

function controlDirect(f: Fixture, author: ControlledRole, reader: ControlledRole) {
  const calls = { author: 0, reader: 0 };
  const deadline = new Date(Date.now() + 120_000).toISOString();
  const request = { ...f.request, deadline };
  Object.assign(native, { invokeAgentHeadless: async (plan: HeadlessInvokePlan, cwd: string, options: AgentInvokeOptions) => {
    assert.equal(cwd, f.root);
    const ref = JSON.parse(options.extraEnv?.MAISON_MANAGED_WRITE_REQUEST ?? '{}');
    const issued = JSON.parse(fs.readFileSync(ref.path, 'utf8')) as SessionExecutionRequest;
    assert.equal(issued.context.user_deadline_at, deadline);
    assert.equal(options.userDeadlineAt, deadline);
    assert.equal(issued.context.feature, request.blueprintId);
    options.beforeSpawn?.();
    if (options.executionRole === 'verifier') {
      assert.equal(issued.write_boundary?.executionRole, 'verifier');
      assert.deepEqual(issued.write_boundary?.domains, []);
      assert.equal(options.readonlyInvocation, true);
      assert.notEqual(options.providerSessionId, authorSid);
      assert.notEqual(options.providerSessionId, authorSid + '-rebuilt');
      const result = await reader(issued, options, plan, ++calls.reader);
      return nativeResult(plan, options, readerSid, result);
    }
    assert.equal(issued.context.phase, 'design-publication-author');
    assert.equal(issued.write_boundary?.executionRole, 'author');
    assert.equal(parseAdapterModelBinding('claude', plan.modelBinding)?.value, 'writer-fixture-model');
    const result = await author(issued, options, plan, ++calls.author);
    if ('nativeFailure' in result) return (result as Rebuild).nativeFailure;
    return nativeResult(plan, options, calls.author > 2 && !options.providerSessionId ? authorSid + '-rebuilt' : authorSid, result);
  } });
  const deliver = () => deliverDirectDesignPublication(request, f.argv);
  return { calls, request, deliver };
}

function assertCorrection(issued: SessionExecutionRequest, location: string) {
  const instruction = issued.context.instruction ?? '';
  assert(instruction.includes(location), instruction);
  assert.match(instruction, /close_condition/);
}

function assertMachineCorrection(f: Fixture, issued: SessionExecutionRequest, source: 'collector' | 'validator', location: string) {
  assertCorrection(issued, location);
  const correction = f.state().correction;
  assert.equal(correction?.source, source);
  const finding = correction.findings.find((item: { problem: string; evidence: string[] }) => item.problem.includes(location)
    || item.evidence.some(ref => ref.includes(location)));
  assert(finding?.close_condition, JSON.stringify(correction));
  assert(issued.context.instruction?.includes(JSON.stringify(correction.findings)));
}

async function continueDirect(controlled: ReturnType<typeof controlDirect>) {
  let result = await controlled.deliver();
  if (result.status === 'waiting') result = await controlled.deliver();
  return result;
}

function fixtureStop(plan: HeadlessInvokePlan): Rebuild {
  return { nativeFailure: { exitCode: 1, stdout: '', stderr: 'fixture stopped repeated unproductive author dispatch',
    command: plan.label, interrupted: true } };
}

const brokenBody = (target: string, title: string, criterion = '') => `# ${title}\n${criterion}\n![付款恢复图](${target})\n`;

const badRound = (variant: 'title' | 'new-target' | 'alternating', round: number) => {
  const target = variant === 'new-target' ? `figures/bad-${round}.png`
    : variant === 'alternating' ? `figures/bad-${round % 2 ? 'a' : 'b'}.png` : 'figures/bad.png';
  const title = variant === 'alternating' ? (round % 2 ? '甲稿' : '乙稿') : `业务稿版本 ${round}`;
  return { target, title };
};

export function runAll() {
  return runUnitCasesAsync([
    ...(['title', 'new-target', 'alternating'] as const).map(variant => ({ name: `c4a968f2 B direct ${variant} cannot buy extra corrective opportunities by changing bad drafts`, run: () =>
      withFixture({}, async f => {
        installValidation(f, {}, false, true);
        let recover = false;
        let lastTarget = '';
        const controlled = controlDirect(f, (issued, options, plan, call) => {
          if (call > 1) {
            assert.equal(options.providerSessionId, authorSid);
            assertMachineCorrection(f, issued, 'collector', lastTarget);
          }
          if (recover) return listed(f);
          if (call > 3) return fixtureStop(plan);
          const { target, title } = badRound(variant, call);
          lastTarget = target;
          write(f.root, f.document, brokenBody(target, title));
          return listed(f);
        }, issued => {
          assert(recover);
          const subject = path.posix.join(path.posix.dirname(f.document), lastTarget);
          return { ...accepted, observations: [signedFixturePixelObservation(f.root, issued, subject, 150)] };
        });
        const stopped = await controlled.deliver();
        assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
        assert.match(stopped.reason ?? '', /no_progress_guard/, JSON.stringify({ stopped, calls: controlled.calls }));
        assert.deepEqual(controlled.calls, { author: 3, reader: 0 });
        assert(f.state().correction.paused);
        assert(!f.state().draft);
        const current = body(f);
        assert(current.includes(lastTarget));
        const paused = JSON.stringify(f.state().correction);
        write(f.root, 'ignored-renewal-cache.txt', 'unrelated fact');
        assert(!readPublicationCompletion(controlled.request).complete);
        assert.equal((await controlled.deliver()).status, 'waiting');
        assert.equal(JSON.stringify(f.state().correction), paused);
        assert.deepEqual(controlled.calls, { author: 3, reader: 0 });
        assert.equal(body(f), current);
        const actual = path.posix.join(path.posix.dirname(f.document), lastTarget);
        write(f.root, actual, png(150));
        recover = true;
        const local = await controlled.deliver();
        assert.equal(local.status, 'local', JSON.stringify(local));
        assert.deepEqual(controlled.calls, { author: 4, reader: 1 });
        assert(readPublicationCompletion(controlled.request).complete);
        assert(!f.state().correction);
      }) })),
    { name: 'c4a968f2 B direct alternates native collection and actual formal validator but never resolves the two recurring failures', run: () =>
      withFixture({}, async f => {
        installValidation(f, { marker }, true, true);
        let lastSource: 'collector' | 'validator' | undefined;
        const controlled = controlDirect(f, (issued, options, plan, call) => {
          if (lastSource) {
            assert.equal(options.providerSessionId, authorSid);
            assertMachineCorrection(f, issued, lastSource, lastSource === 'collector' ? missingLink : marker);
          }
          if (call > 4) return fixtureStop(plan);
          if (call % 2) {
            write(f.root, f.document, brokenBody(missingLink, '甲稿', marker));
            lastSource = 'collector';
          } else {
            write(f.root, f.document, '# 乙稿\n暂缺项目要求的恢复编号。\n');
            lastSource = 'validator';
          }
          return listed(f);
        }, () => assert.fail('an unresolved collector/validator cycle must never reach independent review'));
        const waiting = await controlled.deliver();
        assert.equal(waiting.status, 'waiting');
        assert.match(waiting.reason ?? '', /no_progress_guard/, JSON.stringify({ waiting, calls: controlled.calls }));
        assert(controlled.calls.author >= 3 && controlled.calls.author <= 4, JSON.stringify(controlled.calls));
        assert.equal(controlled.calls.reader, 0);
        assert(f.state().correction.paused);
        const previous = { ...controlled.calls };
        assert(!readPublicationCompletion(controlled.request).complete);
        assert.equal((await controlled.deliver()).status, 'waiting');
        assert.deepEqual(controlled.calls, previous);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'c4a968f2 B official AC-3 alternating with continually renamed collector targets still pauses within two unproductive rounds', run: () =>
      withFixture({ goal: true, reference: '钱包入口展示最近使用状态' }, async f => {
        // The official provider survives the upgrade unchanged; only the local
        // fixture grants a directory for the optional Story illustrations.
        upgradeProvider(f, undefined, '1.99.1', true);
        setValidation(f, true);
        bindCompactFixture(f, 'AC-3');
        let lastSource: 'collector' | 'validator' | undefined;
        let lastLink = '';
        const controlled = controlDirect(f, (issued, options, plan, call) => {
          if (lastSource) {
            assert.equal(options.providerSessionId, authorSid);
            assertMachineCorrection(f, issued, lastSource, lastSource === 'collector' ? lastLink : 'AC-3');
          }
          if (call > 4) return fixtureStop(plan);
          if (call % 2) {
            lastLink = `figures/bad-${Math.ceil(call / 2)}.png`;
            write(f.root, f.document, brokenBody(lastLink, `甲类稿 ${call}`, 'AC-3 最近使用状态'));
            lastSource = 'collector';
          } else {
            write(f.root, f.document, `# 乙类稿 ${call}\n仅写恢复说明，未列适用编号。\n`);
            lastSource = 'validator';
          }
          return listed(f);
        }, () => assert.fail('continually renamed missing images cannot resolve the formal acceptance finding'));
        const waiting = await controlled.deliver();
        assert.equal(waiting.status, 'waiting', JSON.stringify(waiting));
        assert.match(waiting.reason ?? '', /no_progress_guard/, JSON.stringify({ waiting, calls: controlled.calls }));
        assert(controlled.calls.author >= 3 && controlled.calls.author <= 4, JSON.stringify(controlled.calls));
        assert.equal(controlled.calls.reader, 0);
        const checked = f.state().validation.result.validation;
        assert.equal(checked.status, 'findings');
        assert.deepEqual(checked.applicable_acceptance_ids, ['AC-3']);
        assert(f.state().correction.paused);
        assert(!readPublicationCompletion(controlled.request).complete);
        const stopped = { ...controlled.calls };
        assert.equal((await controlled.deliver()).status, 'waiting');
        assert.deepEqual(controlled.calls, stopped);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'c4a968f2 C direct signed author receives every distinct broken link at once and can resolve them one at a time beyond two rounds', run: () =>
      withFixture({ reference: '参考图：doc/req/a.png' }, async f => {
        installValidation(f, { marker }, true, true);
        const reference = 'doc/req/a.png';
        const link = path.posix.relative(path.posix.dirname(f.document), reference);
        const targets = ['figures/unavailable-one.png', 'figures/unavailable-two.png', 'figures/unavailable-three.png'];
        const forbiddenImage = `![来源只获准普通链接，不能作为正式成果](${link})\n`;
        const initial = `# 付款恢复\n${marker}\n![一](${targets[0]})\n![一重复](figures/./unavailable-one.png#detail)\n`
          + `![二][second]\n[second]: ${targets[1]}\n<img src="${targets[2]}">\n`
          + `[合法参考原件](${link})\n` + forbiddenImage + '[锚点](#付款恢复)\n[外部说明](https://example.invalid/notes)\n'
          + '~~~md\n![代码中的示例](figures/ignored-example.png)\n~~~\n';
        const obligations = [...targets, reference];
        const actual = (relative: string) => path.posix.join(path.posix.dirname(f.document), relative);
        const controlled = controlDirect(f, (issued, options, plan, call) => {
          if (call === 1) {
            write(f.root, f.document, initial);
            return listed(f);
          }
          if (call > obligations.length + 1) return fixtureStop(plan);
          assert.equal(options.providerSessionId, authorSid);
          const remaining = obligations.slice(call - 2);
          for (const target of remaining) assertMachineCorrection(f, issued, 'collector', target);
          const correction = f.state().correction;
          const observed = JSON.stringify(correction.findings);
          for (const fixed of obligations.slice(0, call - 2)) assert(!observed.includes(fixed), observed);
          assert.equal(correction.findings.length, remaining.length, observed);
          assert(!observed.includes('ignored-example.png'));
          assert(!observed.includes('example.invalid'));
          assert(!f.state().draft);
          assert(!f.state().validation?.result);
          assert.equal(controlled.calls.reader, 0);
          const next = remaining[0];
          if (next === reference) write(f.root, f.document, body(f).replace(forbiddenImage, ''));
          else write(f.root, actual(next), png(70 + call));
          return listed(f);
        }, issued => {
          assert.equal(controlled.calls.author, obligations.length + 1);
          assertFormalPass(f, reference);
          assert(issued.write_boundary?.immutableInputPaths?.includes(reference));
          const draft = f.state().draft;
          assert.deepEqual(draft.resources.map((item: { path: string }) => item.path), targets.map(actual).sort());
          assert(body(f).includes(`[合法参考原件](${link})`));
          assert(!body(f).includes(forbiddenImage));
          return { ...accepted, observations: targets.map((target, index) => signedFixturePixelObservation(f.root, issued, actual(target), 72 + index)) };
        });
        const completed = await controlled.deliver();
        assert.equal(completed.status, 'local', JSON.stringify(completed));
        assert.deepEqual(controlled.calls, { author: 5, reader: 1 });
        assert(readPublicationCompletion(controlled.request).complete);
        assert(!f.state().correction);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'c4a968f2 C hard rejection of an unauthorized editor source wins over repairable broken links at direct receipt', run: () =>
      withFixture({}, async f => {
        installValidation(f, {}, true, true);
        const existing = imagePath(f);
        const outside = 'src/title.ts';
        const outsideBytes = hashFile(f, outside);
        const controlled = controlDirect(f, (_, __, plan, call) => {
          if (call > 1) return fixtureStop(plan);
          write(f.root, existing, png(121));
          write(f.root, f.document, '# 付款恢复\n![已备图](figures/flow.png)\n![缺一](figures/missing-1.png)\n![缺二](figures/missing-2.png)\n![缺三](figures/missing-3.png)\n');
          return { status: 'ready', resources: [existing], editor_sources: [{ resource: existing, source: outside }] };
        }, () => assert.fail('an unauthorized editor source must never reach independent review'));
        const stopped = await controlled.deliver();
        assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
        assert.match(stopped.reason ?? '', /超出本单授权|越权|越界/, JSON.stringify({ stopped, calls: controlled.calls }));
        assert(stopped.reason?.includes(outside));
        assert.deepEqual(controlled.calls, { author: 1, reader: 0 });
        assert(!f.state().correction);
        assert(!f.state().draft);
        assert(!f.state().validation?.result);
        assert.equal(hashFile(f, outside), outsideBytes);
        assert(!readPublicationCompletion(controlled.request).complete);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'c4a968f2 B attended Goal retains real corrective opportunities across next, duplicate handback and a fresh process', run: () =>
      withFixture({ goal: true, compactOnly: true, reference: '钱包入口展示最近使用状态' }, async f => {
        installValidation(f, {}, true, true);
        const { manifest, events, run, submit } = await goalSession(f);
        Object.assign(native, { invokeAgentHeadless: async () => assert.fail('attended Goal must not start an in-process provider') });
        const actualSource = independentRequestSources(f.root, manifest).find(source => source.source_ref.startsWith('native:'));
        assert(actualSource);
        const expected = { source_ref: actualSource.source_ref, initial_state: '尚未打开钱包入口',
          action: '打开钱包入口', expected_result: '展示最近使用状态', close_condition: '实际可见最近使用状态' };
        const writer = 'design-publication-author';
        const verifier = 'design-publication-verifier';
        const calls = () => events().filter(event => event.type === 'agent_invoke_start' && event.phase === writer).map(event => event.invoke_id);
        const readerCalls = () => events().filter(event => event.type === 'agent_invoke_start' && event.phase === verifier).length;
        const freshCli = (...args: string[]) => {
          const entry = path.join(f.request.frameworkRoot, 'harness/scripts/goal-mode-entry.ts');
          const launched = runRuntimeTestChild({ root: f.root }, () => spawnSync(process.execPath,
            [...testCliArgs(entry), '--project-root', f.root, '--framework-root', f.request.frameworkRoot, '--feature', manifest.feature,
              '--run-id', manifest.run_id, '--adapter', 'claude', '--run-mode', 'attended', ...args], { cwd: f.root,
              env: { ...process.env, TS_NODE_PROJECT: path.join(f.request.frameworkRoot, 'harness/tsconfig.json') },
              encoding: 'utf8', windowsHide: true, timeout: 12000 }));
          assert.equal(launched.status, 0, launched.error?.message || launched.stderr || launched.stdout);
          return JSON.parse(launched.stdout) as Record<string, unknown>;
        };
        const checkResumed = (issued: SessionExecutionRequest) => {
          assert.equal(issued.context.runId, manifest.run_id);
          assert.equal(issued.context.provider_session_id, 'fixture-' + writer);
          assertMachineCorrection(f, issued, 'collector', missingLink);
        };
        let next = await run();
        next = await submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [expected], interpretations: [] });
        next = await submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [] });
        const firstRequest = (next.request as { path: string }).path;
        next = await submit(next, writer, ready, () => write(f.root, f.document, brokenBody(missingLink, '第一次', 'AC-1 最近使用状态')));
        const firstCorrection = JSON.stringify(f.state().correction);
        const firstInvocations = calls();
        assert.equal(firstInvocations.length, 2);
        // The identical accepted result is replayed through a fresh normal CLI
        // process without issuing a second binding or rewriting the native stream.
        const replay = freshCli('--request', firstRequest, '--report-result', JSON.stringify({ status: 'passed', phase: writer, details: JSON.stringify(ready) }));
        assert.equal(replay.type, 'goal_session_report_received', JSON.stringify(replay));
        assert.equal(replay.duplicate, true);
        assert.deepEqual(calls(), firstInvocations);
        assert.equal(JSON.stringify(f.state().correction), firstCorrection);
        next = await submit(next, writer, ready, issued => {
          checkResumed(issued);
          write(f.root, f.document, brokenBody(missingLink, '第二次改文案', 'AC-1 最近使用状态'));
        });
        assert.equal(calls().length, 3, JSON.stringify(next));
        next = await submit(next, writer, ready, issued => {
          checkResumed(issued);
          write(f.root, f.document, brokenBody(missingLink, '第三次改文案', 'AC-1 最近使用状态'));
        });
        assert.equal(next.type, 'goal_session_result', JSON.stringify({ next, calls: calls() }));
        assert.notEqual((next.result as { status?: string })?.status, 'completed');
        assert.equal(calls().length, 3);
        assert.equal(readerCalls(), 0);
        assert(f.state().correction.paused);
        const paused = JSON.stringify(f.state().correction);
        const resumed = await run();
        assert.equal(resumed.type, 'goal_session_result', JSON.stringify(resumed));
        assert.equal(calls().length, 3);
        assert.equal(JSON.stringify(f.state().correction), paused);
        assert(!readPublicationCompletion(f.request).complete);
        assert(!f.state().draft);

        write(f.root, imagePath(f), png(70));
        next = await run();
        next = await submit(next, writer, listed(f), issued => checkResumed(issued));
        // The real resumed author has passed collection and the current official
        // check. The next actual independent reader still owns semantic acceptance.
        assert.equal(next.type, 'phase_execute_request', JSON.stringify(next));
        assert.equal(next.phase, verifier);
        const reader = readSessionExecution(path.resolve(f.root, manifest.report_dir), (next.request as { path: string }).path)?.request;
        assert(reader);
        assert.equal(reader.context.runId, manifest.run_id);
        assert.equal(reader.write_boundary?.executionRole, 'verifier');
        assert.deepEqual(reader.write_boundary?.domains, []);
        assertFormalPass(f, imagePath(f));
        assert(reader.context.workInput?.material.imageInputs?.some(ref => ref.path === imagePath(f)));
        assert.equal(calls().length, 4);
        assert.equal(readerCalls(), 1);
        assert(!readPublicationCompletion(f.request).complete);
        assert(f.state().draft);
        assert(!f.state().correction);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'M1 candidate07 ready with six signed production files mislisted in resources is corrected in one original-author continuation', run: () =>
      withFixture({ external: true, goal: true }, async f => {
        const selection = { projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, ability: plugin };
        for (const [operation, binding] of [['disable', 'story-writing'], ['enable', 'story-writing-figures'], ['enable', validator]] as const) {
          withExtensionWrite(f.root, selection.frameworkRoot, () => changeExtension(operation, { ...selection, binding }));
        }
        bindCompactFixture(f, 'AC-1');

        const ar = path.posix.dirname(f.document);
        const diagrams = [
          { name: 'payment', steps: ['PAID', 'WAIT FOR RECOVERY', 'DONE'] },
          { name: 'exception', steps: ['PAID', 'QUERY ORIGINAL', 'DONE'] },
          { name: 'state', steps: ['WAITING', 'DONE'] },
        ].map(diagram => ({ ...diagram, resource: `${ar}/figures/${diagram.name}.svg`,
          source: `${ar}/story-src/figures/${diagram.name}.json`, view: `${ar}/story-src/views/${diagram.name}.png` }));
        const resources = diagrams.map(diagram => diagram.resource);
        const sources = diagrams.map(diagram => diagram.source);
        const views = diagrams.map(diagram => diagram.view);
        const production = [...sources, ...views];
        const allFiles = [f.document, ...resources, ...production];
        const cleanReply = { status: 'ready', document: f.document, resources,
          editor_sources: diagrams.map(({ resource, source }) => ({ resource, source })), view_paths: views };
        const actualCandidateShape = { ...cleanReply, resources: [...resources, ...production] };
        const snapshot = () => allFiles.map(file => ({ path: file, sha256: hashFile(f, file) }));
        let originalBytes: ReturnType<typeof snapshot> = [];

        const controlled = controlDirect(f, (issued, options, _, call) => {
          const expectedDomains = [f.document, ...resources, `${ar}/attachments`, `${ar}/story-src/figures`, `${ar}/story-src/views`].sort();
          assert.deepEqual(issued.write_boundary?.domains.map(domain => domain.path).sort(), expectedDomains);
          if (call === 1) {
            assert.equal(options.providerSessionId, undefined);
            write(f.root, f.document, '# 已扣款待恢复\n\nAC-1 最近使用状态可见。原交易号查询后补写订单，禁止再次付款。\n\n'
              + '![付款处理](figures/payment.svg)\n![异常恢复](figures/exception.svg)\n本地另有状态图。\n');
            const renderer = path.join(f.root, 'doc/extensions', plugin, 'scripts/render-story.mjs');
            for (const diagram of diagrams) {
              write(f.root, diagram.source, JSON.stringify({ steps: diagram.steps }));
              const rendered = spawnSync(process.execPath, [renderer, '--input', diagram.source, '--output', diagram.resource,
                '--output', diagram.view], { cwd: f.root, encoding: 'utf8' });
              assert.equal(rendered.status, 0, rendered.stdout + rendered.stderr);
              assert.equal(JSON.parse(rendered.stdout).status, 'success');
            }
            originalBytes = snapshot();
            return actualCandidateShape;
          }
          assert.equal(call, 2, 'the six production-list mistakes should reach one corrective invocation');
          assert.equal(options.providerSessionId, authorSid);
          assert(!f.state().draft, 'the failed receipt must not mint an accepted draft');
          assert(!f.state().validation?.result, 'formal validation must follow native receipt');
          assert.equal(controlled.calls.reader, 0);
          for (const file of production) assertMachineCorrection(f, issued, 'collector', file);
          const close = f.state().correction.findings.map((finding: { close_condition: string }) => finding.close_condition).join('\n');
          for (const field of ['resources', 'editor_sources', 'view_paths']) assert(close.includes(field), close);
          assert.match(close, /无需修改/);
          assert.deepEqual(snapshot(), originalBytes);
          return cleanReply;
        }, issued => {
          assert.equal(controlled.calls.author, 2);
          assert.deepEqual(snapshot(), originalBytes);
          const validation = f.state().validation.result.validation;
          assert.equal(validation.status, 'pass');
          assert.deepEqual(validation.checked, ['acceptance-number-coverage']);
          assert.deepEqual(validation.applicable_acceptance_ids, ['AC-1']);
          for (const file of allFiles) {
            assert(issued.write_boundary?.immutableInputPaths?.includes(file), file);
            assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === file)?.sha256, hashFile(f, file));
          }
          for (const file of views) assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === file));
          return renderedFixtureReview(f.root, f.document, issued.context.workInput?.material.imageInputs);
        });
        const delivered = await controlled.deliver();
        assert.equal(delivered.status, 'local', JSON.stringify(delivered));
        assert.deepEqual(controlled.calls, { author: 2, reader: 1 });
        assert.deepEqual(snapshot(), originalBytes);
        assert(readPublicationCompletion(controlled.request).complete);
        assert(!f.state().correction);
        const published = f.state().draft;
        assert.deepEqual(published.resources.map((resource: { path: string }) => resource.path).sort(), [...resources].sort());
        assert.deepEqual(published.editor_sources.map(({ resource, source }: { resource: string; source: string }) => ({ resource, source })),
          [...cleanReply.editor_sources].sort((a, b) => a.resource.localeCompare(b.resource)));
        assert.deepEqual(published.view_paths, [...views].sort());
        assert(!f.state().pending && !f.state().success);
        assert(!fs.existsSync(f.ticket));
        assert.equal((await controlled.deliver()).status, 'local');
        assert.deepEqual(controlled.calls, { author: 2, reader: 1 });
      }) },
    ...[false, true].map(rebuild => ({ name: rebuild
      ? 'M1-03 direct first collection correction survives an actual native session-not-found and rebuild'
      : 'M1-01 direct first ready with a missing image reaches the original author with the actual retained draft before review', run: () =>
      withFixture({}, async f => {
        installValidation(f, {}, false, true);
        const controlled = controlDirect(f, (issued, options, plan, call) => {
          if (call === 1) {
            assert.equal(options.providerSessionId, undefined);
            write(f.root, f.document, badPublication);
          } else {
            assert.equal(options.providerSessionId, call === 2 ? authorSid : undefined);
            assertMachineCorrection(f, issued, 'collector', missingLink);
            assert.equal(body(f), badPublication);
            assert(!f.state().draft, 'failed first collection must not mint an accepted draft');
            assert.equal(controlled.calls.reader, 0);
            assert(!readPublicationCompletion(controlled.request).complete);
            if (rebuild && call === 2) return { nativeFailure: { exitCode: 1, stdout: '', stderr: 'fixture original session unavailable',
              command: plan.label, nativeSessionRebuildReason: 'provider_session_not_found' } };
            assert.equal(call, rebuild ? 3 : 2);
            write(f.root, imagePath(f), png(130));
          }
          return listed(f);
        }, issued => {
          assert.equal(controlled.calls.author, rebuild ? 3 : 2);
          assert.equal(body(f), badPublication);
          assert(fs.existsSync(path.join(f.root, imagePath(f))));
          return { ...accepted, observations: [signedFixturePixelObservation(f.root, issued, imagePath(f), 130)] };
        });
        const result = await continueDirect(controlled);
        assert.equal(result.status, 'local', JSON.stringify(result));
        assert.deepEqual(controlled.calls, { author: rebuild ? 3 : 2, reader: 1 });
        assert(readPublicationCompletion(controlled.request).complete);
        assert(!fs.existsSync(f.ticket));
        assert.equal((await controlled.deliver()).status, 'local');
        assert.deepEqual(controlled.calls, { author: rebuild ? 3 : 2, reader: 1 });
      }) })),
    { name: 'M1-12 unchanged first ready receives a correction once, waits without empty redispatch, and resumes on new real evidence', run: () =>
      withFixture({}, async f => {
        installValidation(f, {}, false, true);
        const controlled = controlDirect(f, (issued, options, _, call) => {
          if (call === 1) write(f.root, f.document, badPublication);
          else {
            assert.equal(options.providerSessionId, authorSid);
            assertMachineCorrection(f, issued, 'collector', missingLink);
            assert.equal(body(f), badPublication);
            assert(!f.state().draft);
          }
          assert(call <= 3, 'unchanged rejected draft must not cause an unbounded author loop');
          return listed(f);
        }, issued => {
          assert.equal(controlled.calls.author, 3);
          assert(fs.existsSync(path.join(f.root, imagePath(f))));
          return { ...accepted, observations: [signedFixturePixelObservation(f.root, issued, imagePath(f), 150)] };
        });
        const stopped = await continueDirect(controlled);
        assert.equal(stopped.status, 'waiting', JSON.stringify(stopped));
        assert.match(stopped.reason ?? '', /no_progress_guard/);
        assert(JSON.stringify(stopped).includes(missingLink));
        assert(stopped.unlock_condition);
        assert.deepEqual(controlled.calls, { author: 2, reader: 0 });
        assert(!f.state().draft);
        assert(!readPublicationCompletion(controlled.request).complete);
        write(f.root, 'fixture-unrelated.cache', 'changed outside the Story scope');
        assert(!readPublicationCompletion(controlled.request).complete);
        assert.equal((await controlled.deliver()).status, 'waiting');
        assert.deepEqual(controlled.calls, { author: 2, reader: 0 });
        write(f.root, imagePath(f), png(150));
        const completed = await continueDirect(controlled);
        assert.equal(completed.status, 'local', JSON.stringify(completed));
        assert.deepEqual(controlled.calls, { author: 3, reader: 1 });
        assert(readPublicationCompletion(controlled.request).complete);
      }) },
    { name: 'M1-04,05,06,07,15 actual Goal session hands back native and professional differences and completes the same short design', run: () =>
      withFixture({ external: true, goal: true, compactOnly: true, outputImage: true, reference: '参考图：doc/req/a.png' }, async f => {
        installValidation(f, {});
        const { manifest, events, run, submit } = await goalSession(f);
        let directCalls = 0;
        Object.assign(native, { invokeAgentHeadless: async () => { directCalls++; assert.fail('attended Goal must not dispatch a direct model'); } });
        const additionalFigure = path.posix.join(path.posix.dirname(f.document), 'figures/extra.png');
        const engineeringSources = () => independentRequestSources(f.root, manifest);
        const originalSources = engineeringSources();
        const verifyEngineeringInputs = (sources = engineeringSources()) => {
          assert(!sources.some(source => source.source_ref === imagePath(f) || source.source_ref === additionalFigure),
            'declared Story output must never appear as an engineering source, even before generation');
          assert(sources.some(source => source.source_ref === 'doc/req/a.png' && !source.missing));
          assert.deepEqual(sources, originalSources);
        };
        verifyEngineeringInputs(originalSources);
        const actualSource = originalSources.find(source => source.source_ref.endsWith('/original-requirement.md'));
        assert(actualSource);
        const expected = { source_ref: actualSource.source_ref, initial_state: '已申请但客户端响应超时',
          action: '恢复原申请', expected_result: '只查询原请求 ID 并显示权威结果', close_condition: '不发起第二次创建' };
        let next = await run();
        next = await submit(next, REQUEST_EXPECTATIONS_PHASE, { items: [expected], interpretations: [] });
        next = await submit(next, DESIGN_COMPARISON_PHASE, { ownership: [], findings: [] });
        const phases = () => events().filter(event => event.type === 'agent_invoke_start').map(event => event.phase);
        const writer = 'design-publication-author';
        const verifier = 'design-publication-verifier';
        const resumedAuthor = (issued: SessionExecutionRequest) => {
          assert.equal(issued.context.runId, manifest.run_id);
          assert.equal(issued.context.provider_session_id, 'fixture-' + writer);
          assert.equal(issued.write_boundary?.executionRole, 'author');
          assert(issued.write_boundary?.domains?.some(domain => domain.path === f.document));
        };
        next = await submit(next, writer, ready, () => write(f.root, f.document, badPublication));
        assert(!f.state().draft);
        assert(!phases().includes(verifier));
        const routed = await deliverDirectDesignPublication(f.request, f.argv);
        assert(routed.next_command?.includes(manifest.run_id));
        assert.equal(directCalls, 0);
        next = await submit(next, writer, { ...ready, resources: [imagePath(f), additionalFigure] }, issued => {
          resumedAuthor(issued);
          assertMachineCorrection(f, issued, 'collector', missingLink);
          assert.equal(body(f), badPublication);
          write(f.root, imagePath(f), png(140));
          write(f.root, additionalFigure, png(60));
        });
        verifyEngineeringInputs();
        assert(!phases().includes(verifier), 'last draft still lacks the formally bound AC-1');
        assert(!projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, manifest }).complete);
        const previousScope = f.state().validation.result.scope_sha256;
        next = await submit(next, writer, { ...ready, resources: [imagePath(f), additionalFigure] }, issued => {
          resumedAuthor(issued);
          assertMachineCorrection(f, issued, 'validator', '末版正文缺正式项 AC-1');
          assert(!body(f).includes('AC-1'));
          write(f.root, imagePath(f), png(70));
          write(f.root, f.document, badPublication + '\n![补充图](figures/extra.png)\nAC-1 最近使用状态。\n');
        });
        const signedReader = readSessionExecution(path.resolve(f.root, manifest.report_dir), (next.request as { path: string }).path)?.request;
        assert(signedReader);
        const observed = { ...accepted, observations: [signedFixturePixelObservation(f.root, signedReader, imagePath(f), 70),
          signedFixturePixelObservation(f.root, signedReader, additionalFigure, 60)] };
        next = await submit(next, verifier, observed, issued => {
          assert.equal(issued.context.provider_session_id, undefined);
          assert.equal(issued.write_boundary?.executionRole, 'verifier');
          assert.deepEqual(issued.write_boundary?.domains, []);
          assertFormalPass(f, imagePath(f));
          assertFormalPass(f, additionalFigure);
          assertFormalPass(f, 'doc/req/a.png');
          assert.notEqual(f.state().validation.result.scope_sha256, previousScope);
          assert.deepEqual(fs.readFileSync(path.join(f.root, imagePath(f))), png(70));
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === imagePath(f)));
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === additionalFigure));
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === 'doc/req/a.png'));
          assert(body(f).includes('AC-1'));
        });
        verifyEngineeringInputs();
        const current = f.current();
        const prepared = prepareDesignExtensions({ ...f.request, requirement: current.intake?.user.text,
          preparedRequest: current, requirementSources: current.sourceRefs, materialSources: current.materialSources,
          externalSource: current.externalSource }).extension_preparation;
        assert(prepared);
        assert(prepared.reference_images.includes('doc/req/a.png'));
        assert(!prepared.reference_images.includes(imagePath(f)) && !prepared.reference_images.includes(additionalFigure));
        assert.equal((next.result as { status?: string })?.status, 'completed', JSON.stringify(next));
        assert(projectInitialDesignDelivery({ projectRoot: f.root, frameworkRoot: f.request.frameworkRoot, manifest }).complete);
        assert.equal(directCalls, 0);
        const before = phases();
        assert.equal(before.filter(phase => phase === writer).length, 3);
        assert.equal(before.filter(phase => phase === verifier).length, 1);
        assert.equal(before.filter(phase => phase === REQUEST_EXPECTATIONS_PHASE).length, 1);
        assert.equal(before.filter(phase => phase === DESIGN_COMPARISON_PHASE).length, 1);
        assert(!fs.existsSync(f.ticket));
        const reused = await run();
        assert.equal((reused.result as { status?: string })?.status, 'completed', JSON.stringify(reused));
        assert.deepEqual(phases(), before);
      }) },
    { name: 'M1-06,09 passed formal coverage cannot overrule the independent reader; an ensuing machine correction preserves the real diagram feedback', run: () =>
      withFixture({ external: true }, async f => {
        installValidation(f, { marker }, true, true);
        const recoverySource = f.current().materialSources?.find(ref => ref.endsWith('/publication-reading.md'));
        assert(recoverySource);
        assert.match(fs.readFileSync(path.join(f.root, recoverySource), 'utf8'), /不得再次付款/);
        const diagram = path.posix.join(path.posix.dirname(f.document), 'figures/recovery.svg');
        const story = '# 付款恢复\n![恢复图](figures/recovery.svg)\n';
        const svg = (action: string) => '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="90">'
          + '<rect x="10" y="10" width="140" height="60" fill="white" stroke="black"/>'
          + '<text x="18" y="44">已扣款，待恢复</text><path d="M150 40 H180" stroke="black"/>'
          + '<rect x="180" y="10" width="130" height="60" fill="white" stroke="black"/>'
          + '<text x="190" y="44">' + action + '</text></svg>';
        const correct = '查询原交易';
        const wrong = '再次付款';
        const controlled = controlDirect(f, (issued, options, _, call) => {
          if (call === 1) {
            write(f.root, f.document, story + marker + '\n');
            write(f.root, diagram, svg(wrong));
          } else {
            assert.equal(options.providerSessionId, authorSid);
            assertCorrection(issued, independentProblem);
            assert(issued.context.instruction?.includes(independentClose));
            if (call === 2) {
              write(f.root, diagram, svg(correct));
              // The author fixes the graphic but deletes the required marker.
              write(f.root, f.document, story);
            } else {
              assert.equal(call, 3);
              assertMachineCorrection(f, issued, 'validator', '末版正文缺正式项 ' + marker);
              assert.equal(controlled.calls.reader, 1);
              assert.equal(fs.readFileSync(path.join(f.root, diagram), 'utf8'), svg(correct));
              write(f.root, f.document, story + marker + '\n');
            }
          }
          return listed(f);
        }, (issued, _, __, call) => {
          assertFormalPass(f, diagram);
          assert(issued.write_boundary?.immutableInputPaths?.includes(diagram));
          assert(issued.write_boundary?.immutableInputPaths?.includes(recoverySource));
          assert.equal(issued.pre_snapshot?.entries.find(entry => entry.path === diagram)?.sha256, hashFile(f, diagram));
          const actual = fs.readFileSync(path.join(f.root, diagram), 'utf8');
          if (call === 1) {
            assert.equal(actual, svg(wrong));
            return { status: 'needs_owner', findings: [{ kind: 'counterexample', problem: independentProblem,
              evidence: [diagram], close_condition: independentClose }] };
          }
          assert.equal(actual, svg(correct));
          assert(body(f).includes(marker));
          return { ...accepted, observations: [{ subject: diagram, basis: 'source', evidence: [diagram, recoverySource],
            finding: '当前最终 SVG 从已扣款待恢复左节点以实际连线通向查询原交易右节点；与源文不得再次付款一致，未实看显示布局。' }] };
        });
        const result = await continueDirect(controlled);
        assert.equal(result.status, 'local', JSON.stringify(result));
        assert.deepEqual(controlled.calls, { author: 3, reader: 2 });
        assert(readPublicationCompletion(controlled.request).complete);
        assert(!fs.existsSync(f.ticket));
      }) },
    { name: 'M1-07,13 unadopted validator leaves a micro Story unchanged; explicit adoption obtains a genuine no-number verdict and subsequent disable keeps the obligation pending', run: () =>
      withFixture({}, async f => {
        installValidation(f, {}, false);
        const controlled = controlDirect(f, () => {
          write(f.root, f.document, '# 特别简单的真实修改\n最近使用提示。\n');
          return listed(f);
        }, () => accepted);
        const first = await controlled.deliver();
        assert.equal(first.status, 'local', JSON.stringify(first));
        assert(!f.state().validation);
        assert(readPublicationCompletion(controlled.request).complete);
        setValidation(f, true);
        assert(!readPublicationCompletion(controlled.request).complete);
        const adopted = await controlled.deliver();
        assert.equal(adopted.status, 'local', JSON.stringify(adopted));
        assertFormalPass(f);
        const verdict = f.state().validation.result.validation;
        assert.deepEqual(verdict.checked, []);
        assert.deepEqual(verdict.applicable_acceptance_ids, []);
        assert.match(verdict.no_applicable_reason, /无蓝图编号/);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
        setValidation(f, false);
        assert(!readPublicationCompletion(controlled.request).complete);
        const unavailable = await controlled.deliver();
        assert.equal(unavailable.status, 'waiting', JSON.stringify(unavailable));
        assert(unavailable.unlock_condition);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
        setValidation(f, true);
        assert.equal((await controlled.deliver()).status, 'local');
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
        assert(!fs.existsSync(f.ticket));
      }) },
    ...(['missing', 'write'] as const).map(outcome => ({ name: outcome === 'missing'
      ? 'M1-08 formal action missing input retains the real draft without inventing an author counterexample, then resumes after the actual checker changes'
      : 'M1-08 a successful formal action which writes the signed document cannot pass, dispatch review or invent an author counterexample', run: () =>
      withFixture({}, async f => {
        installValidation(f, { outcome, marker });
        const controlled = controlDirect(f, () => {
          write(f.root, f.document, '# 业务 Story\n' + marker + '\n');
          return listed(f);
        }, () => accepted);
        const result = await controlled.deliver();
        assert.equal(result.status, 'waiting', JSON.stringify(result));
        assert.deepEqual(controlled.calls, { author: 1, reader: 0 });
        assert(!f.state().correction);
        assert(!f.state().validation?.result?.validation || f.state().validation.result.validation.status !== 'pass');
        assert(!result.findings?.some(finding => finding.kind === 'counterexample'));
        assert(!readPublicationCompletion(controlled.request).complete);
        assert(!fs.existsSync(f.ticket));
        if (outcome === 'write') {
          assert.match(result.reason ?? '', /只读.*实际改变/);
          assert.equal(result.wait_kind, 'human');
          assert.match(body(f), /未经授权写正文/);
        } else {
          assert.equal(result.reason, 'fixture_evidence_missing');
          assert.equal(body(f), '# 业务 Story\n' + marker + '\n');
          upgradeProvider(f, { marker }, '1.99.2');
          const resumed = await controlled.deliver();
          assert.equal(resumed.status, 'local', JSON.stringify(resumed));
          assertFormalPass(f, rulePath);
          assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
          assert(readPublicationCompletion(controlled.request).complete);
        }
      }) })),
    { name: 'M1-10,11,14 original uncertain archive is read back first; changed source and validator rule renew only the affected checks without another remote write', run: () =>
      withFixture({ external: true, archive: true, reference: '参考图：doc/req/a.png' }, async f => {
        installValidation(f, { marker });
        const original = 'doc/req/a.png';
        const controls = 'doc/design-story-example-simulator/controls.json';
        const revisedMarker = '异常未确认时继续等待';
        const controlled = controlDirect(f, () => {
          write(f.root, f.document, '# 归档业务 Story\n' + marker + '\n' + revisedMarker + '\n');
          return listed(f);
        }, issued => {
          assertFormalPass(f, original);
          assert(issued.context.workInput?.material.imageInputs?.some(ref => ref.path === original && ref.sha256 === hashFile(f, original)));
          return accepted;
        });
        write(f.root, controls, JSON.stringify({ disconnect_after_write: true }));
        const pending = await controlled.deliver();
        assert.equal(pending.status, 'waiting', JSON.stringify(pending));
        const remote = () => JSON.parse(fs.readFileSync(f.ticket, 'utf8'));
        assert.equal(remote().write_count, 1);
        assert(f.state().pending);
        assertFormalPass(f, original);
        const documentHash = hashFile(f, f.document);
        const previousValidation = f.state().validation.result.scope_sha256;
        const pendingReceipt = f.state().pending.receipt;
        write(f.root, original, png(180));
        assert(!readPublicationCompletion(controlled.request).complete);
        assert.deepEqual(controlled.calls, { author: 1, reader: 1 });
        write(f.root, controls, JSON.stringify({ write_credential: false }));
        const recovered = await controlled.deliver();
        assert.equal(recovered.status, 'archived', JSON.stringify(recovered));
        assert.equal(recovered.receipt, pendingReceipt);
        assert.equal(remote().write_count, 1);
        assert.equal(hashFile(f, f.document), documentHash);
        assertFormalPass(f, original);
        assert.notEqual(f.state().validation.result.scope_sha256, previousValidation);
        assert.deepEqual(controlled.calls, { author: 2, reader: 2 });

        const secondScope = f.state().validation.result.scope_sha256;
        const priorRuleHash = hashFile(f, rulePath);
        write(f.root, rulePath, JSON.stringify({ marker: revisedMarker }));
        assert.notEqual(hashFile(f, rulePath), priorRuleHash);
        assert(!readPublicationCompletion(controlled.request).complete);
        const refreshed = await controlled.deliver();
        assert.equal(refreshed.status, 'archived', JSON.stringify(refreshed));
        assert.equal(refreshed.receipt, recovered.receipt);
        assert.notEqual(f.state().validation.result.scope_sha256, secondScope);
        assertFormalPass(f, rulePath);
        assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
        assert.equal(remote().write_count, 1);
        const stable = JSON.stringify(f.state().validation);
        write(f.root, 'unrelated-cache.txt', 'updated');
        assert(readPublicationCompletion(controlled.request).complete);
        assert.equal(JSON.stringify(f.state().validation), stable);
        assert.equal((await controlled.deliver()).status, 'archived');
        assert.deepEqual(controlled.calls, { author: 2, reader: 2 });
        assert.equal(remote().write_count, 1);
      }) },
  ]);
}
