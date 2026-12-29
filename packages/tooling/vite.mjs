import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { compileViews } from './compiler.mjs';
import { loadProjectConfig, resolveWorkspaceRoot } from './project-config.mjs';

export const ENGINE_RUNTIME_PACKAGES = Object.freeze([
  '@xiaobaibaifqy/jingchuanchu-ecs',
  '@xiaobaibaifqy/jingchuanchu-core',
  '@xiaobaibaifqy/jingchuanchu-browser',
  '@xiaobaibaifqy/jingchuanchu-assets',
  '@xiaobaibaifqy/jingchuanchu-input',
  '@xiaobaibaifqy/jingchuanchu-renderer-2d',
  '@xiaobaibaifqy/jingchuanchu-app',
]);

async function resolveExistingDirs(directories) {
  const result = [];
  const seen = new Set();
  const add = (dir) => {
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    if (seen.has(key)) return;
    seen.add(key);
    result.push(dir);
  };
  for (const directory of directories) {
    const abs = resolve(directory);
    add(abs);
    try {
      add(await realpath(abs));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return result;
}

export function jingchuanchu(options = {}) {
  const styles = new Map(),
    dependents = new Map(),
    ownerStyles = new Map();
  let sharedWatchDirs = [];
  const normalize = (file) => file.replaceAll('\\', '/');
  return {
    name: 'jingchuanchu-components',
    enforce: 'pre',
    async config(userConfig) {
      // 原地去重合并，避免 Vite mergeConfig 对数组做拼接后产生重复项。
      const dedupe = [...new Set([...(userConfig.resolve?.dedupe ?? []), ...ENGINE_RUNTIME_PACKAGES])];
      userConfig.resolve = { ...userConfig.resolve, dedupe };
      const projectRoot = resolve(options?.root ?? userConfig.root ?? process.cwd());
      const projectConfig = await loadProjectConfig(projectRoot);
      const workspaceConfig = await resolveWorkspaceRoot(projectConfig);
      if (!workspaceConfig) return;
      const sharedDirs = Object.values(workspaceConfig.workspace.shared).map((dir) =>
        resolve(workspaceConfig.root, dir),
      );
      sharedWatchDirs = await resolveExistingDirs(sharedDirs);
      const allow = await resolveExistingDirs([
        ...(userConfig.server?.fs?.allow ?? []),
        projectRoot,
        workspaceConfig.root,
        ...sharedDirs,
      ]);
      userConfig.server = {
        ...userConfig.server,
        fs: {
          ...userConfig.server?.fs,
          allow,
        },
      };
    },
    configureServer(server) {
      if (sharedWatchDirs.length && server.watcher?.add) server.watcher.add(sharedWatchDirs);
    },
    resolveId(id) {
      if (styles.has(id.split('?')[0])) return id;
    },
    load(id) {
      return styles.get(id.split('?')[0]);
    },
    async transform(code, id) {
      if (!/\.[cm]?ts$/.test(id) || id.includes('/node_modules/')) return;
      const compiled = await compileViews(code, id);
      if (!compiled) return;
      for (const resource of compiled.resources) styles.set(resource.id, resource.css);
      ownerStyles.set(
        id,
        compiled.resources.map((resource) => resource.id + '?inline'),
      );
      for (const owners of dependents.values()) owners.delete(id);
      for (const file of compiled.dependencies) {
        this.addWatchFile(file);
        const key = normalize(file);
        if (!dependents.has(key)) dependents.set(key, new Set());
        dependents.get(key).add(id);
      }
      return { code: compiled.code, map: compiled.map };
    },
    handleHotUpdate(context) {
      const owners = dependents.get(normalize(context.file));
      if (!owners?.size) return;
      for (const id of owners) {
        const module = context.server.moduleGraph.getModuleById(id);
        if (module) context.server.moduleGraph.invalidateModule(module);
        for (const style of ownerStyles.get(id) ?? []) {
          const dependency = context.server.moduleGraph.getModuleById(style);
          if (dependency) context.server.moduleGraph.invalidateModule(dependency);
        }
      }
      // Recreate application-owned resources on reload; no stale component instances survive.
      context.server.ws.send({ type: 'full-reload', path: '*' });
      return [];
    },
  };
}
export default jingchuanchu;
