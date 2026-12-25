import * as fs from 'fs';
import * as path from 'path';
import { realProjectPath, isInsideProjectRoot } from '../../../harness/scripts/utils/project-relative-path';
import { orderedArtifacts, type RequestBuildArtifact } from '../../../harness/scripts/utils/request-execution-inputs';
import { parseProductJson5, readBuildProfileModules, detectStaleSignedSuspect, loadResolvedCodingConfig } from './hvigor-runner';
import { deriveExpectedTargetName } from './generated-source-classifier';
import { resolveDependency } from './device-test-build-reuse';
import { computeHapSha256Full, readHapModuleIdentity } from './build-fingerprint';
import { loadAppBundleName } from './hdc-runner';

export interface DeploymentModule {
  name: string;
  srcPath: string;
  target: string;
  type: 'entry' | 'feature' | 'shared' | 'har';
  deliveryWithInstall?: boolean;
  requiredBy?: string[];
}

type Metadata = {
  hapName?: string;
  hspName?: string;
  isSigned?: boolean;
  deviceTypes?: string[];
  entryModule?: { moduleName?: string; deviceType?: string[] };
  dependRemoteHsps?: Array<{ hspName: string; hspPath: string; hspVersion: string }>;
};

function manifest(root: string, file: string) {
  const actual = realProjectPath(root, file, 'HMOS 工程配置');
  if (!fs.existsSync(actual)) return;
  try { return parseProductJson5(fs.readFileSync(actual, 'utf8')) as Record<string, unknown>; }
  catch { throw new Error(`${file} 不可解析`); }
}

/** Modules are selected before a build, without using output directory contents as a target selector. */
export function deploymentModules(projectRoot: string, product: string, testModules?: readonly string[]): DeploymentModule[] {
  const root = fs.realpathSync(projectRoot);
  const modules = readBuildProfileModules(root);
  const profile = manifest(root, 'build-profile.json5') as { modules?: Array<{ name: string; targets?: Array<{ applyToProducts?: string[] }> }> };
  const local = new Map<string, DeploymentModule>();
  const selected = new Set<DeploymentModule>();
  const names = new Set<string>();
  for (const mod of modules) {
    const srcPath = mod.srcPath.replace(/\\/g, '/').replace(/\/$/, '');
    const dir = realProjectPath(root, srcPath, 'HMOS 模块');
    const info = manifest(root, path.join(srcPath, 'src/main/module.json5'))?.module as Partial<DeploymentModule> | undefined;
    if (!info) continue;
    if (!['entry', 'feature', 'shared', 'har'].includes(info.type ?? '') || names.has(mod.name) || local.has(dir)) {
      throw new Error(`${mod.name} 模块类型或声明不唯一`);
    }
    names.add(mod.name);
    const target = deriveExpectedTargetName(root, srcPath, product, true);
    const module = { ...mod, srcPath, target: target ?? '', type: info.type!, deliveryWithInstall: info.deliveryWithInstall };
    local.set(dir, module);
    const targets = profile.modules?.find(entry => entry.name === module.name)?.targets;
    const inactive = targets?.length && targets.every(item => Array.isArray(item.applyToProducts) && !item.applyToProducts.includes(product));
    if (testModules ? testModules.includes(module.name)
      : !inactive && (module.type === 'entry' || module.type !== 'har' && module.deliveryWithInstall === true)) selected.add(module);
  }
  if (testModules && !selected.size) return [];
  if (!selected.size) {
    if (!local.size) return [];
    if (local.size === 1 && [...local.values()][0].type === 'har') return [];
    throw new Error(`product=${product} 缺少入口模块`);
  }
  const visited = new Set<string>();
  const include = (dir: string, owner: string) => {
    const key = owner + '\0' + dir;
    if (visited.has(key)) return;
    visited.add(key);
    const module = local.get(dir);
    if (module) {
      if (!(testModules?.includes(module.name) && module.type === 'har') && (!module.target || !/^[\w.-]+$/.test(module.target) || !/^[\w.-]+$/.test(module.name)
        || ['.', '..'].includes(module.target))) throw new Error(`${module.name} 在 ${product} 下的有效目标缺失或有歧义`);
      selected.add(module);
      if (module.type === 'shared' && !module.deliveryWithInstall) (module.requiredBy ??= []).push(owner);
    }
    const pkg = manifest(root, path.join(path.relative(root, dir), 'oh-package.json5'));
    const dependencies = pkg?.dependencies as Record<string, string> | undefined;
    const dynamic = pkg?.dynamicDependencies as Record<string, string> | undefined;
    for (const [name, version] of [...Object.entries(dependencies ?? {}), ...Object.entries(dynamic ?? {})]) {
      const dependency = resolveDependency(root, dir, name, version);
      if (fs.statSync(dependency).isDirectory()) include(dependency, owner);
    }
  };
  for (const [dir, module] of local) if (selected.has(module) && !module.requiredBy) include(dir, module.name);
  return [...selected].filter(module => testModules ? module.type === 'shared' && !testModules.includes(module.name) : module.type !== 'har');
}

export function deploymentTasks(modules: readonly DeploymentModule[]): { task: string; modules: string[] }[] {
  return (['hap', 'hsp'] as const).flatMap(kind => {
    const entries = modules.filter(module => (module.type === 'shared') === (kind === 'hsp'))
      .map(module => `${module.name}@${module.target}`);
    return entries.length ? [{ task: kind === 'hap' ? 'assembleHap' : 'assembleHsp', modules: entries }] : [];
  });
}

/** A coding invocation may cover only a subset of the deployment. A project build covers its own applicable modules. */
export function uncoveredModules(projectRoot: string, modules: readonly DeploymentModule[]): DeploymentModule[] {
  const config = loadResolvedCodingConfig(projectRoot);
  const selection = config.extraArgs.filter(arg => arg.startsWith('module=')).at(-1)?.slice(7).split(',');
  if (!selection && config.task === 'assembleApp') return [];
  if (!['assembleApp', 'assembleHap', 'assembleHsp'].includes(config.task)) return [...modules];
  return modules.filter(module => {
    if (selection && !selection.includes(`${module.name}@${module.target}`) && !selection.includes(module.name)) return true;
    return config.task !== 'assembleApp' && (module.type === 'shared') !== (config.task === 'assembleHsp');
  });
}

/** When a host signs outside the standard declaration, only this execution's new local outputs can prove it. */
export function captureCustomSigning(projectRoot: string, product: string, modules: readonly DeploymentModule[]) {
  const before = new Map<string, string | null>();
  const roots = new Set<string>();
  for (const module of modules) {
    const dir = path.posix.join(module.srcPath, 'build', product, 'outputs', module.target);
    roots.add(dir);
    const absolute = realProjectPath(projectRoot, dir, '构建前制品目录');
    if (!fs.existsSync(absolute)) continue;
    for (const name of fs.readdirSync(absolute)) {
      if (!/-signed\.(?:hap|hsp)$/.test(name)) continue;
      const file = path.posix.join(dir, name);
      before.set(file, computeHapSha256Full(realProjectPath(projectRoot, file, '构建前签名制品')));
    }
  }
  const existingDigests = new Set(before.values());
  return (members: readonly RequestBuildArtifact[]) => members.some(item => item.entry && item.source === 'local')
    && members.every(item => item.source === 'remote' || item.source === 'local' && roots.has(path.posix.dirname(item.path))
      && /-signed\.(?:hap|hsp)$/.test(item.path) && before.get(item.path) !== null && !existingDigests.has(item.sha256));
}

export function collectDeployment(projectRoot: string, product: string, modules: readonly DeploymentModule[]): RequestBuildArtifact[] {
  const root = fs.realpathSync(projectRoot);
  const bundle = loadAppBundleName(root);
  const result = new Map<string, RequestBuildArtifact>();
  function collect(file: string, member: Omit<RequestBuildArtifact, 'sha256' | 'path' | 'module'>, name?: string) {
    const actual = realProjectPath(root, file, 'HMOS 制品');
    const identity = readHapModuleIdentity(actual);
    const sha256 = computeHapSha256Full(actual);
    if (!identity || identity.bundle !== bundle || name && identity.module !== name || !sha256) {
      throw new Error(`${file} 缺失或包内应用、模块身份不符`);
    }
    if (file.endsWith('-signed.hap') || file.endsWith('-signed.hsp')) {
      const check = detectStaleSignedSuspect(actual);
      if (check.status !== 'valid') throw new Error(check.note ?? `${file} 无有效签名配对`);
    }
    const artifact = { ...member, module: identity.module, path: file.replace(/\\/g, '/'), sha256 };
    const previous = result.get(artifact.path);
    if (previous && previous.source === 'remote' && artifact.source === 'remote' && previous.target === artifact.target) {
      artifact.requiredBy = [...new Set([...previous.requiredBy ?? [], ...artifact.requiredBy ?? []])].sort();
    } else if (previous && JSON.stringify(previous) !== JSON.stringify(artifact)) throw new Error(`${file} 的目标或来源冲突`);
    result.set(artifact.path, artifact);
  }
  for (const module of modules) {
    const kind = module.type === 'shared' ? 'hsp' : 'hap';
    const build = path.join(module.srcPath, 'build', product);
    const metadata = path.join(build, 'intermediates', kind + '_metadata', module.target, 'output_metadata.json');
    const file = realProjectPath(root, metadata, 'HMOS 输出元数据');
    let rows: Metadata[];
    try { rows = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch { throw new Error(`${module.name}@${module.target} 缺少可读元数据 ${metadata}`); }
    if (!Array.isArray(rows) || !rows.length) throw new Error(`${metadata} 无制品`);
    for (const row of rows) {
      const name = kind === 'hap' ? row.hapName : row.hspName;
      if (!name || path.basename(name) !== name || !name.endsWith('.' + kind) || typeof row.isSigned !== 'boolean'
        || row.deviceTypes !== undefined && (!Array.isArray(row.deviceTypes) || row.deviceTypes.some(type => typeof type !== 'string' || !type))) {
        throw new Error(`${metadata} 中 ${name ?? module.name} 文件名、签名或设备类型未核实`);
      }
      const signed = row.isSigned ? name : name.replace(/-unsigned\.(hap|hsp)$/, '-signed.$1');
      if (!row.isSigned && signed === name) throw new Error(`${metadata} 未找到配对签名包`);
      collect(path.join(build, 'outputs', module.target, signed), { product, target: module.target, kind,
        source: 'local', deviceTypes: [...row.deviceTypes ?? []].sort(), entry: module.type === 'entry',
        ...(module.requiredBy ? { requiredBy: [...module.requiredBy].sort() } : {}),
        ...(row.entryModule?.moduleName ? { relatedEntry: row.entryModule.moduleName } : {}) }, module.name);
      for (const remote of row.dependRemoteHsps ?? []) {
        const remoteFile = path.resolve(root, build, 'outputs', module.target, remote.hspPath);
        if (!isInsideProjectRoot(root, remoteFile) || path.basename(remoteFile) !== remote.hspName || !remote.hspName.endsWith('.hsp')) {
          throw new Error(`${module.name}@${module.target} 外部 HSP 路径不可核实`);
        }
        collect(path.relative(root, remoteFile), { product, target: remote.hspVersion, kind: 'hsp', source: 'remote', requiredBy: module.requiredBy ?? [module.name] });
      }
    }
  }
  return orderedArtifacts([...result.values()]);
}

export function selectDeployment(artifacts: readonly RequestBuildArtifact[], deviceType?: string): RequestBuildArtifact[] {
  if (!artifacts.length) throw new Error('缺少本轮安装集合');
  const selected = artifacts.filter(item => !item.deviceTypes?.length || !deviceType || item.deviceTypes.includes(deviceType));
  const entries = selected.filter(item => item.entry || artifacts.length === 1 && !item.kind);
  if (entries.length !== 1) throw new Error(`设备类型 ${deviceType ?? '未核实'} 的适用入口数量为 ${entries.length}`);
  const owners = selected.filter(item => item.kind !== 'hsp' && (!item.relatedEntry || item.relatedEntry === entries[0].module));
  const required = (item: RequestBuildArtifact) => !item.requiredBy || owners.some(owner => item.requiredBy!.includes(owner.module));
  const applicable = [...owners, ...selected.filter(item => item.kind === 'hsp' && required(item))];
  if (new Set(applicable.map(item => item.module)).size !== applicable.length) throw new Error('安装集合存在同名模块或目标冲突');
  for (const member of artifacts) {
    if (member.kind === 'hsp' && required(member) && !applicable.some(item => item.module === member.module)) {
      throw new Error(`设备缺少适用的 HSP ${member.module}`);
    }
  }
  return orderedArtifacts(applicable);
}
