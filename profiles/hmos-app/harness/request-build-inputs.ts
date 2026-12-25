import * as path from 'path';
import { listBuildProfileModules, discoverAppHapArtifacts, detectStaleSignedSuspect } from './hvigor-runner';
import { ROOT_BUILD_INPUTS, inspectBuildInputs } from './device-test-build-reuse';
export { opaqueRequestBuildInputs } from './device-test-build-reuse';
import { resolveProductSelection, summarizeUnresolvedCause } from './product-selection';
import { resolveDeviceTestBuildMode } from './testing-build-conventions';
import { computeHapSha256Full } from './build-fingerprint';
import { deploymentModules, collectDeployment, captureCustomSigning, uncoveredModules } from './deployment';
import { realProjectPath } from '../../../harness/scripts/utils/project-relative-path';
import type { RequestExecutionInputs, RequestExecutionPhase, RequestBuildArtifact, RequestInputDiagnostic } from '../../../harness/scripts/utils/request-execution-inputs';

function modulePaths(projectRoot: string): string[] {
  return listBuildProfileModules(projectRoot).map(module => module.srcPath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, ''));
}

export function requestBuildInputRoots(projectRoot: string): string[] {
  return [...ROOT_BUILD_INPUTS, ...modulePaths(projectRoot)];
}

/** The project compile and installed app share build inputs; a Hypium request uses its selected modules. */
export function readRequestBuildInputs(projectRoot: string, _frameworkRoot: string, phase: RequestExecutionPhase,
  targets: readonly string[], diagnostic: RequestInputDiagnostic = {}): RequestExecutionInputs | null {
  const selection = resolveProductSelection({ projectRoot, purpose: phase === 'compile' ? 'coding' : phase === 'ut' ? 'ut' : 'device_test' });
  if (!selection.product) diagnostic.issue = summarizeUnresolvedCause(selection);
  const registered = modulePaths(projectRoot);
  if (targets.some(file => !registered.some(module => file.startsWith(module + '/'))
    && !ROOT_BUILD_INPUTS.some(input => file === input || file.startsWith(input + '/')))) return null;
  // A nested package is its own test object: its files do not select the package around it.
  const owner = (file: string) => registered.filter(module => file.startsWith(module + '/')).sort((left, right) => right.length - left.length)[0];
  const scope = [...new Set(phase === 'ut' ? targets.map(owner).filter(Boolean) : registered)].sort();
  if (!scope.length) return null;
  diagnostic.scope = scope;
  if (!selection.product) return null;
  const mode = phase === 'ut' ? 'test' : resolveDeviceTestBuildMode();
  const facts = inspectBuildInputs(projectRoot, selection.product, mode, scope);
  diagnostic.issue = facts.issue;
  return facts.sha256 ? { scope, sha256: facts.sha256, product: selection.product, mode, signing: facts.signing,
    artifactEligible: facts.artifactEligible, dependencies: facts.dependencies.sort() } : null;
}

export function captureRequestCompileArtifacts(projectRoot: string) {
  const product = resolveProductSelection({ projectRoot, purpose: 'coding' }).product;
  if (product) return captureCustomSigning(projectRoot, product, deploymentModules(projectRoot, product));
}

export function readRequestCompileArtifacts(projectRoot: string): RequestBuildArtifact[] {
  const product = resolveProductSelection({ projectRoot, purpose: 'coding' }).product;
  if (!product) return [];
  const modules = deploymentModules(projectRoot, product);
  if (modules.length) {
    const missing = uncoveredModules(projectRoot, modules);
    if (missing.length) throw new Error(`本次编译未覆盖 ${missing.map(item => item.name + '@' + item.target).join('、')}，需获准真机构建补齐`);
    return collectDeployment(projectRoot, product, modules);
  }
  const artifact = readRequestCompileHap(projectRoot);
  return artifact ? [artifact] : [];
}

export function readRequestCompileHap(projectRoot: string): RequestBuildArtifact | null {
  const product = resolveProductSelection({ projectRoot, purpose: 'coding' }).product;
  if (!product) return null;
  const discovery = discoverAppHapArtifacts(projectRoot, product);
  const candidate = discovery.candidates[0];
  if (!candidate || !discovery.signedPath || detectStaleSignedSuspect(discovery.signedPath).status !== 'valid') return null;
  const safe = path.relative(projectRoot, discovery.signedPath).replace(/\\/g, '/');
  const sha256 = computeHapSha256Full(realProjectPath(projectRoot, safe, 'request compile HAP'));
  return sha256 ? { path: safe, sha256, module: candidate.moduleName } : null;
}
