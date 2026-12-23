import * as fs from 'fs';
import * as path from 'path';
import type { ProjectStructureProvider } from '../../../harness/profile-host-loader';

/** acme.project.json 是本平台的构建声明。读不了就让错误抛出，不当成没有模块。 */
export const readModules = (projectRoot: string): Array<{ name: string; path: string }> =>
  JSON.parse(fs.readFileSync(path.join(projectRoot, 'acme.project.json'), 'utf8')).modules;

export const discoverProjectStructure: ProjectStructureProvider = projectRoot => {
  const modules = readModules(projectRoot);
  return { modules: modules.map(module => ({ name: module.name, package_path: module.path })), sourceRoots: modules.map(module => module.path) };
};
