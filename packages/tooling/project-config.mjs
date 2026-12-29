import { realpathSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { resolve, relative, dirname, isAbsolute, win32 } from 'node:path';
export const defaultApplicationPaths = Object.freeze({
  app: 'src/app',
  pages: 'src/pages',
  game: 'src/game',
  components: 'src/components',
  themes: 'src/themes',
  account: 'src/account',
});
export const workspaceSharedLayers = Object.freeze(['contracts', 'runtime', 'ui', 'assets']);
export class ProjectConfigError extends Error {
  constructor(file, field, message, cause) {
    super(`${file} [project-config:${field}] ${message}`, { cause });
    this.name = 'ProjectConfigError';
    this.file = file;
    this.field = field;
  }
}
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const pathKey = (path) => (process.platform === 'win32' ? path.toLowerCase() : path);
const inside = (root, target) => {
  const path = relative(pathKey(root), pathKey(target));
  return (
    path === '' ||
    (!path.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) &&
      path !== '..' &&
      !isAbsolute(path))
  );
};
async function existingParent(path) {
  for (;;) {
    try {
      return await realpath(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(path);
      if (parent === path) throw error;
      path = parent;
    }
  }
}
function normalizePortablePath(rawPath, fail, field) {
  if (
    typeof rawPath !== 'string' ||
    !rawPath ||
    isAbsolute(rawPath) ||
    win32.isAbsolute(rawPath) ||
    /^[a-z]:/i.test(rawPath)
  )
    fail(field, 'Expected a portable project-relative directory');
  const portable = rawPath.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '');
  if (
    !portable ||
    !portable.split('/').every((part) => /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(part))
  )
    fail(field, 'Use lowercase kebab-case directory segments without dot segments');
  return portable;
}
async function validateContainedPath(root, realRoot, rawPath, fail, field) {
  const portable = normalizePortablePath(rawPath, fail, field);
  const target = resolve(root, portable);
  if (!inside(root, target) || !inside(realRoot, await existingParent(target)))
    fail(field, 'Directory escapes the project root (including symbolic links)');
  return portable;
}
function resolvePhysicalPath(target) {
  const missingSegments = [];
  let current = resolve(target);
  for (;;) {
    try {
      const realBase = realpathSync(current);
      return missingSegments.length > 0
        ? resolve(realBase, ...missingSegments.reverse())
        : realBase;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      missingSegments.push(relative(parent, current));
      current = parent;
    }
  }
}
function assertNoOverlap(entries, fail, messageFor, root) {
  const resolved = entries.map(([key, path]) => ({
    key,
    logical: pathKey(path),
    physical: root ? resolvePhysicalPath(resolve(root, path)) : null,
  }));
  for (let i = 0; i < resolved.length; i++)
    for (let j = i + 1; j < resolved.length; j++) {
      const a = resolved[i];
      const b = resolved[j];
      const logicalOverlap =
        a.logical === b.logical ||
        a.logical.startsWith(b.logical + '/') ||
        b.logical.startsWith(a.logical + '/');
      const physicalOverlap =
        a.physical !== null &&
        b.physical !== null &&
        (inside(a.physical, b.physical) || inside(b.physical, a.physical));
      if (logicalOverlap || physicalOverlap) fail(a.key, messageFor(b.key));
    }
}
function parseMemberWorkspace(rawWorkspace, fail) {
  if (!object(rawWorkspace)) fail('workspace', 'Expected a workspace member object');
  for (const key of Object.keys(rawWorkspace))
    if (key !== 'member' && key !== 'root')
      fail('workspace.' + key, 'Unknown workspace member field');
  if (rawWorkspace.member !== true)
    fail('workspace.member', 'Workspace member applications must set workspace.member:true');
  const member = { member: true };
  if (rawWorkspace.root !== undefined) {
    // 子应用的 workspace.root 允许使用 .. 指回父级工作区根，但禁止绝对路径。
    if (
      typeof rawWorkspace.root !== 'string' ||
      !rawWorkspace.root ||
      isAbsolute(rawWorkspace.root) ||
      win32.isAbsolute(rawWorkspace.root) ||
      /^[a-z]:/i.test(rawWorkspace.root)
    )
      fail('workspace.root', 'Expected a relative path to the workspace root');
    const normalized = rawWorkspace.root.replaceAll('\\', '/').replace(/\/+$/, '');
    if (!normalized) fail('workspace.root', 'Expected a relative path to the workspace root');
    member.root = normalized;
  }
  return Object.freeze(member);
}
async function parseApplicationPaths(root, realRoot, rawPaths, fail) {
  if (rawPaths !== undefined && !object(rawPaths)) fail('paths', 'Expected a paths object');
  for (const key of Object.keys(rawPaths ?? {}))
    if (!Object.hasOwn(defaultApplicationPaths, key)) fail('paths.' + key, 'Unknown business path');
  const paths = { ...defaultApplicationPaths, ...rawPaths };
  for (const [key, value] of Object.entries(paths))
    paths[key] = await validateContainedPath(root, realRoot, value, fail, 'paths.' + key);
  const entries = Object.entries(paths).map(([key, value]) => ['paths.' + key, value]);
  assertNoOverlap(
    entries,
    fail,
    (otherKey) => `Business directories must not overlap ${otherKey}`,
    root,
  );
  return Object.freeze(paths);
}
/** Read-only resolver; does not migrate files or create any optional business directories. */
export async function loadProjectConfig(directory) {
  const root = resolve(directory),
    file = resolve(root, 'jingchuanchu.json');
  const fail = (field, message, cause) => {
    throw new ProjectConfigError(file, field, message, cause);
  };
  let raw;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') raw = {};
    else fail('json', 'Cannot read a JSON project configuration', error);
  }
  if (!object(raw)) fail('root', 'Expected a configuration object');
  const preset = raw.preset ?? 'singleplayer',
    style = raw.style ?? 'css';
  if (!['core', 'singleplayer'].includes(preset)) fail('preset', 'Unknown project preset');
  if (!['css', 'less'].includes(style)) fail('style', 'Expected css or less');
  const legacy =
    (raw.profile === undefined || raw.profile === 'legacy-v0.4') &&
    (raw.schemaVersion === undefined || raw.schemaVersion === 1);
  if (legacy)
    return Object.freeze({
      root,
      file,
      schemaVersion: 1,
      profile: 'legacy-v0.4',
      preset,
      style,
      paths: Object.freeze({}),
    });
  if (raw.schemaVersion === 2) {
    if (raw.profile !== 'application')
      fail(
        'profile',
        'schemaVersion:2 requires profile:"application"; migrate legacy projects explicitly',
      );
    const realRoot = await realpath(root);
    const paths = await parseApplicationPaths(root, realRoot, raw.paths, fail);
    const workspace =
      raw.workspace !== undefined ? parseMemberWorkspace(raw.workspace, fail) : undefined;
    const config = {
      root,
      file,
      schemaVersion: 2,
      profile: 'application',
      preset,
      style,
      paths,
    };
    if (workspace) config.workspace = workspace;
    return Object.freeze(config);
  }
  if (raw.schemaVersion === 3) {
    const realRoot = await realpath(root);
    if (raw.profile === 'workspace') {
      if (raw.paths !== undefined)
        fail(
          'paths',
          'Workspace root configuration uses workspace.applications and workspace.shared instead of paths',
        );
      if (!object(raw.workspace))
        fail('workspace', 'schemaVersion:3 profile:"workspace" requires a workspace object');
      for (const key of Object.keys(raw.workspace))
        if (key !== 'applications' && key !== 'shared')
          fail('workspace.' + key, 'Unknown workspace field');
      if (!Array.isArray(raw.workspace.applications))
        fail('workspace.applications', 'Expected an array of application relative directories');
      const applications = [];
      const seenApps = new Set();
      const layoutEntries = [];
      for (let i = 0; i < raw.workspace.applications.length; i++) {
        const field = `workspace.applications[${i}]`;
        const portable = await validateContainedPath(
          root,
          realRoot,
          raw.workspace.applications[i],
          fail,
          field,
        );
        if (seenApps.has(portable)) fail(field, `Duplicate workspace application: ${portable}`);
        seenApps.add(portable);
        applications.push(portable);
        layoutEntries.push([field, portable]);
      }
      const rawShared = raw.workspace.shared ?? {};
      if (!object(rawShared))
        fail('workspace.shared', 'Expected a shared layers object');
      const shared = {};
      for (const [key, value] of Object.entries(rawShared)) {
        if (!workspaceSharedLayers.includes(key))
          fail('workspace.shared.' + key, 'Unknown workspace shared layer');
        const field = 'workspace.shared.' + key;
        const portable = await validateContainedPath(root, realRoot, value, fail, field);
        shared[key] = portable;
        layoutEntries.push([field, portable]);
      }
      assertNoOverlap(
        layoutEntries,
        fail,
        (otherKey) => `Workspace directories must not overlap ${otherKey}`,
        root,
      );
      return Object.freeze({
        root,
        file,
        schemaVersion: 3,
        profile: 'workspace',
        preset,
        style,
        paths: Object.freeze({}),
        workspace: Object.freeze({
          applications: Object.freeze(applications),
          shared: Object.freeze(shared),
        }),
      });
    }
    if (
      raw.profile === 'application' &&
      object(raw.workspace) &&
      raw.workspace.member === true
    ) {
      const workspace = parseMemberWorkspace(raw.workspace, fail);
      const paths = await parseApplicationPaths(root, realRoot, raw.paths, fail);
      return Object.freeze({
        root,
        file,
        schemaVersion: 3,
        profile: 'application',
        preset,
        style,
        paths,
        workspace,
      });
    }
    // 兼容既有校验约定：schemaVersion:3 不接受未声明 workspace.member:true 的普通 application。
    fail(
      'profile',
      'schemaVersion:3 requires profile:"workspace" or profile:"application" with workspace.member:true',
    );
  }
  fail(
    'schemaVersion',
    'Supported schemaVersion values are 1 (legacy-v0.4), 2 (application), and 3 (workspace); unsupported versions are not legacy projects',
  );
}

/** Resolve the owning Workspace v3 configuration for a workspace root or member application. */
export async function resolveWorkspaceRoot(configuration) {
  if (configuration.profile === 'workspace') return configuration;
  if (configuration.profile !== 'application' || configuration.workspace?.member !== true)
    return null;
  const appRealRoot = await realpath(configuration.root);
  if (configuration.workspace.root !== undefined) {
    const candidate = resolve(configuration.root, configuration.workspace.root);
    let rootConfig;
    try {
      rootConfig = await loadProjectConfig(candidate);
    } catch (error) {
      throw new ProjectConfigError(
        configuration.file,
        'workspace.root',
        `Cannot load workspace root configuration at ${configuration.workspace.root}`,
        error,
      );
    }
    if (rootConfig.profile !== 'workspace')
      throw new ProjectConfigError(
        configuration.file,
        'workspace.root',
        'Configured workspace.root does not point to a schemaVersion:3 profile:"workspace" project',
      );
    if (!inside(await realpath(rootConfig.root), appRealRoot))
      throw new ProjectConfigError(
        configuration.file,
        'workspace.root',
        'Application directory escapes the configured workspace root (including symbolic links)',
      );
    return rootConfig;
  }
  let current = dirname(configuration.root);
  for (;;) {
    const candidateFile = resolve(current, 'jingchuanchu.json');
    try {
      await readFile(candidateFile, 'utf8');
      const candidateConfig = await loadProjectConfig(current);
      if (
        candidateConfig.profile === 'workspace' &&
        inside(await realpath(candidateConfig.root), appRealRoot)
      )
        return candidateConfig;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/** Recheck an actual output/owner path immediately before generation writes. */
export async function assertProjectPath(directory, target) {
  const root = resolve(directory),
    file = resolve(root, target);
  if (!inside(root, file) || !inside(await realpath(root), await existingParent(file)))
    throw new ProjectConfigError(
      resolve(root, 'jingchuanchu.json'),
      'output',
      'Generation path escapes project root (including symbolic links)',
    );
}
