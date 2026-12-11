import { runUnitCasesAsync } from '../../../../../harness/tests/utils/unit-cases';
import { issueManagedInvocation } from '../../../../../harness/tests/utils/managed-invocation';
import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'crypto';
import { parseLockScreenTree, readLockScreenSnapshot } from '../../../../../harness/scripts/utils/device-readiness-deps';
import { ensureDeviceReady, evaluateDeviceReadinessProbe } from '../../../../../harness/scripts/utils/device-readiness-gate';
import { ensureDeviceReadyAtRuntime } from '../../../../../harness/scripts/utils/device-runtime-recovery';
import { credentialRefOf } from '../../../../../harness/scripts/utils/device-credential-store';
import { FakeCredentialProvider } from '../../../../../harness/tests/helpers/fake-credential-provider';
import { DEVICE_SETUP_GUIDANCE, type UnlockDeps } from '../../../../../harness/scripts/utils/device-unlock-helper';
import { buildSummaryBlockers } from '../../../../../harness/scripts/utils/summary-blockers';
import { resolveVerdictFromChecks } from '../../../../../harness/scripts/utils/report-generator';
import { checkUtHvigorTest, utBuildCollectorKey } from '../../ut-host-impl';
import { buildUtHvigorTestFailDetails } from '../../ut-hvigor-test-failure';
import { runAaTest, resetHdcExecutableCache, resetHdcServerWarmState } from '../../hdc-runner';
import { listExecutionKeyRuns } from '../../execution-key';
import { withDefaultLayoutFields } from '../../../../../harness/tests/utils/layout-test-helper';
import type { CheckContext, CheckResult } from '../../../../../harness/scripts/utils/types';
import type { HvigorRunResult } from '../../hvigor-runner';

const repo = path.resolve(__dirname, '../../../../..');
const fixture = path.join(repo, 'harness/tests/fixtures/host-recovery-history/20261018-oobe');
export const oobeTree = () => JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(fixture, 'testing-oobe.json.gz'))).toString('utf8')).tree;
const lockedTree = () => JSON.parse(fs.readFileSync(path.join(fixture, 'readiness-layout.json'), 'utf8'));
const clearTree = () => { const tree = oobeTree(); tree.children[0].attributes.bundleName = 'example.normal.app'; return tree; };
const rawResult = (): HvigorRunResult => JSON.parse(fs.readFileSync(path.join(fixture, '20261018T080553Z-115/frozen.ut-result.WalletMain.json'), 'utf8'));
const cases: Array<{ name: string; run: () => void | Promise<void> }> = [];
const test = (name: string, run: () => void | Promise<void>) => cases.push({ name, run });

test('395 raw evidence hashes and focused windows: guide, lock cover, ordinary app, unfocused guide', () => {
  const sources = JSON.parse(fs.readFileSync(path.join(fixture, 'sources.json'), 'utf8'));
  for (const file of sources.sources) {
    const bytes = fs.readFileSync(path.join(fixture, file.file));
    assert.equal(crypto.createHash('sha256').update(bytes).digest('hex'), file.sha256);
    if (file.encoding === 'gzip') assert.equal(crypto.createHash('sha256').update(require('zlib').gunzipSync(bytes)).digest('hex'), file.source_sha256);
  }
  assert.equal(parseLockScreenTree(oobeTree()).systemSetup?.bundleName, 'com.huawei.hmos.hwstartupguide');
  assert.equal(parseLockScreenTree(lockedTree()).locked, true);
  assert(!parseLockScreenTree(lockedTree()).systemSetup);
  assert(!parseLockScreenTree(clearTree()).systemSetup);
  const background = oobeTree(); background.children[0].attributes.focused = 'false';
  assert(!parseLockScreenTree(background).systemSetup);
  const calls: string[][] = [];
  const snapshot = readLockScreenSnapshot('fixture', args => { calls.push(args); return { ok: true, out: args.includes('dumpLayout') ? '/data/local/tmp/layout_123.json' : JSON.stringify(oobeTree()) }; });
  assert(snapshot.systemSetup);
  assert.deepEqual(calls.map(a => a.slice(2, 4)), [['shell', 'uitest'], ['shell', 'cat']]);
  assert.equal(readLockScreenSnapshot('fixture', () => ({ ok: false, out: '' })).locked, undefined);
});

test('395 entry gate re-samples after unlock; probe remains read-only and original gate retains OOBE', async () => {
  let unlocked = false, unlocks = 0;
  const snapshot = () => parseLockScreenTree(unlocked ? oobeTree() : lockedTree());
  const input = { emulatorFallback: 'disabled' as const, deps: {
    listTargets: () => ['fixture'], wake: () => {}, isLocked: () => !unlocked, snapshot,
    unlockWithCredential: () => { unlocks++; unlocked = true; return { ok: true, note: 'fixture unlock' }; },
  } };
  const lockProbe = evaluateDeviceReadinessProbe({ targets: ['fixture'], snapshot: snapshot(), credentialReady: true });
  assert.equal(unlocks, 0);
  assert(!snapshot().systemSetup);
  const gate = await ensureDeviceReady(input);
  assert.equal(gate.state, 'BLOCKED'); assert.equal(unlocks, 1);
  assert(gate.state === 'BLOCKED' && gate.reason === DEVICE_SETUP_GUIDANCE);
  assert.equal(evaluateDeviceReadinessProbe({ targets: ['fixture'], snapshot: snapshot() }).ready, false);
  assert(lockProbe.reason, '锁屏探针保留原语义');
  assert.equal(evaluateDeviceReadinessProbe({ targets: ['fixture'], snapshot: parseLockScreenTree(clearTree()) }).ready, true);
  assert.equal(evaluateDeviceReadinessProbe({ targets: [], snapshot: parseLockScreenTree(clearTree()) }).ready, false);
});

test('395 runtime bridge unlock uses fresh snapshot and never reports ready while guide is visible', () => {
  const id = { serial: '395-fixture', version: 1 }; let unlocked = false, taps = 0;
  const provider = new FakeCredentialProvider({ onClick: () => { taps++; unlocked = true; return true; } });
  provider.seedReady(id, '123456');
  const keypad = JSON.parse(fs.readFileSync(path.join(repo, 'harness/tests/fixtures/device-lockscreen/keypad-stable.json'), 'utf8'));
  const deps: UnlockDeps = { wake: () => {}, reveal: () => ({ ok: true, timedOut: false }), settle: () => {}, tap: () => {},
    snapshot: () => parseLockScreenTree(unlocked ? oobeTree() : keypad) };
  const result = ensureDeviceReadyAtRuntime({ serial: id.serial, credentialRef: credentialRefOf(id), deps, provider });
  assert(taps > 0); assert(!result.recovered && result.systemSetup); assert.equal(result.note, DEVICE_SETUP_GUIDANCE);
});

test('395 actual unsigned + no-result is not missing signed; known OOBE survives summary and real assertion still fails', () => {
  const result = rawResult(); assert.equal(result.onDeviceFailureEvidence?.unsignedPresent, true);
  const unknown = buildUtHvigorTestFailDetails([{ module: 'WalletMain', result }]);
  assert(!/signed 缺失|仅产出 unsigned|签名环境缺口/.test(unknown.lines[0]));
  result.onDeviceFailureEvidence!.runDiagnosis!.systemSetup = parseLockScreenTree(oobeTree()).systemSetup;
  const blocked = buildUtHvigorTestFailDetails([{ module: 'WalletMain', result }]);
  assert.equal(blocked.lines[0], DEVICE_SETUP_GUIDANCE);
  const check: CheckResult = { id: 'ut_hvigor_test', severity: 'BLOCKER', status: 'FAIL', category: 'structure', description: 'UT',
    details: blocked.lines.join('\n'), failure_kind: blocked.failureKind, blocking_class: blocked.blockingClass, device_setup: blocked.systemSetup };
  assert.equal(resolveVerdictFromChecks([{ ...check, id: 'ut_hvigor_build', status: 'PASS', device_setup: undefined }, check]), 'INCOMPLETE');
  assert.deepEqual(buildSummaryBlockers([check], s => s, () => undefined)[0].device_setup, blocked.systemSetup);
  result.testResult = { total: 1, passed: 0, failed: 1, skipped: 0, failures: [{ suite: 's', test: 't', message: 'assertion failed' }] };
  result.onDeviceFailureEvidence!.runDiagnosis!.kind = 'test_failed';
  assert.notEqual(buildUtHvigorTestFailDetails([{ module: 'WalletMain', result }]).blockingClass, 'externalBlocked');
});

test('395 aa test no-result diagnoses focused guide without whitelist line; crash remains code evidence', () => {
  const old = process.env.HARNESS_HDC_TARGET; process.env.HARNESS_HDC_TARGET = 'fixture';
  try {
    for (const crash of [false, true]) {
      let ls = 0;
      const aa = runAaTest({ bundleName: 'example.app', ohosTestModuleName: 'test', testRunner: '/runner', testTimeoutMs: 1000 }, undefined, args => {
        let stdout = '';
        if (args.includes('ls')) stdout = crash && ++ls > 1 ? 'jscrash-example.app-new' : '';
        else if (args.includes('dumpLayout')) stdout = '/data/local/tmp/layout_123.json';
        else if (args.some(a => a.includes('layout_123'))) stdout = JSON.stringify(oobeTree());
        else if (args.includes('cat')) stdout = 'ReferenceError: broken';
        else if (args.includes('test')) stdout = 'start ability successfully';
        return { stdout, stderr: '', status: 0, signal: null, pid: 0, output: [] };
      });
      if (crash) { assert.equal(aa.diagnosis?.kind, 'test_failed'); assert(!aa.diagnosis?.systemSetup); }
      else { assert(aa.diagnosis?.systemSetup); assert(aa.diagnosis?.summary.startsWith(DEVICE_SETUP_GUIDANCE)); }
    }
  } finally { if (old === undefined) delete process.env.HARNESS_HDC_TARGET; else process.env.HARNESS_HDC_TARGET = old; }
});

export async function runAll() {
  return runUnitCasesAsync(cases);
}
