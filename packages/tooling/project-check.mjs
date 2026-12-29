import { existsSync } from 'node:fs';
import { readFile, readdir, realpath, stat } from 'node:fs/promises';
import { resolve, relative, dirname, sep, isAbsolute } from 'node:path';
import ts from 'typescript';
import { loadProjectConfig, resolveWorkspaceRoot } from './project-config.mjs';
export { loadProjectConfig, resolveWorkspaceRoot } from './project-config.mjs';
const slash = (path) => path.split(sep).join('/');
const pathKey = (path) => (process.platform === 'win32' ? path.toLowerCase() : path);
const insidePath = (parent, child) => {
  const rel = relative(pathKey(parent), pathKey(child));
  return (
    rel === '' ||
    (!rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')) &&
      rel !== '..' &&
      !isAbsolute(rel))
  );
};
const dom = new Set([
  'document',
  'window',
  'navigator',
  'HTMLElement',
  'HTMLCanvasElement',
  'Element',
  'Document',
  'Window',
  'requestAnimationFrame',
  'cancelAnimationFrame',
]);
const webAudioGlobals = new Set([
  'AudioContext',
  'webkitAudioContext',
  'OfflineAudioContext',
]);
const globalRoots = new Set(['globalThis', 'window', 'self']);
const engineScopePrefix = '@xiaobaibaifqy/jingchuanchu-';
const allowed = {
  main: ['app', 'styles'],
  app: ['app', 'pages', 'game', 'components', 'themes', 'account', 'assets', 'styles'],
  pages: ['pages', 'game', 'components', 'themes', 'account', 'assets', 'styles'],
  game: ['game', 'assets'],
  components: ['components', 'themes', 'assets', 'styles'],
  themes: ['themes', 'assets'],
  account: ['account', 'game', 'assets'],
  styles: ['styles'],
  assets: [],
};
const sharedAllowed = {
  contracts: ['contracts'],
  assets: ['assets'],
  runtime: ['runtime', 'contracts', 'assets'],
  ui: ['ui', 'contracts', 'assets', 'runtime'],
};
const appToSharedAllowed = {
  main: [],
  app: ['contracts', 'runtime', 'ui', 'assets'],
  pages: ['contracts', 'runtime', 'ui', 'assets'],
  game: ['contracts', 'runtime', 'assets'],
  components: ['contracts', 'ui', 'assets'],
  themes: ['contracts', 'assets'],
  account: ['contracts', 'runtime', 'assets'],
  styles: [],
  assets: [],
};
const webAudioAdvice = (name) =>
  `Game domain code cannot access WebAudio global ${name}; use defineAudioSource from @xiaobaibaifqy/jingchuanchu-core/audio`;
const webAudioImportAdvice =
  'Game domain code cannot import @xiaobaibaifqy/jingchuanchu-browser/audio; use defineAudioSource from @xiaobaibaifqy/jingchuanchu-core/audio';
function unwrapExpression(node) {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isNonNullExpression(current))
  )
    current = current.expression;
  return current;
}
function createScope(parent = null, isVarScope = false) {
  return { parent, isVarScope, bindings: new Map() };
}
function nearestVarScope(scope) {
  let current = scope;
  while (current && !current.isVarScope) current = current.parent;
  return current ?? scope;
}
function ensureBinding(scope, name) {
  let info = scope.bindings.get(name);
  if (!info) {
    info = { global: false, reflect: false, reflectGet: false };
    scope.bindings.set(name, info);
  }
  return info;
}
function addBindingName(scope, nameNode) {
  if (!nameNode) return;
  if (ts.isIdentifier(nameNode)) {
    ensureBinding(scope, nameNode.text);
    return;
  }
  if (ts.isObjectBindingPattern(nameNode) || ts.isArrayBindingPattern(nameNode)) {
    for (const element of nameNode.elements)
      if (ts.isBindingElement(element)) addBindingName(scope, element.name);
  }
}
function lookupBinding(name, scope) {
  let current = scope;
  while (current) {
    if (current.bindings.has(name)) return current.bindings.get(name);
    current = current.parent;
  }
  return null;
}
function isGlobalObject(node, scope) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (ts.isIdentifier(expr)) {
    const info = lookupBinding(expr.text, scope);
    if (info) return info.global;
    return globalRoots.has(expr.text);
  }
  if (ts.isPropertyAccessExpression(expr))
    return isGlobalObject(expr.expression, scope) && globalRoots.has(expr.name.text);
  if (
    ts.isElementAccessExpression(expr) &&
    expr.argumentExpression &&
    ts.isStringLiteralLike(expr.argumentExpression)
  )
    return isGlobalObject(expr.expression, scope) && globalRoots.has(expr.argumentExpression.text);
  return false;
}
function isReflectObject(node, scope) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (ts.isIdentifier(expr)) {
    const info = lookupBinding(expr.text, scope);
    if (info) return info.reflect;
    return expr.text === 'Reflect';
  }
  if (ts.isPropertyAccessExpression(expr))
    return isGlobalObject(expr.expression, scope) && expr.name.text === 'Reflect';
  if (
    ts.isElementAccessExpression(expr) &&
    expr.argumentExpression &&
    ts.isStringLiteralLike(expr.argumentExpression)
  )
    return isGlobalObject(expr.expression, scope) && expr.argumentExpression.text === 'Reflect';
  return false;
}
function isReflectGetCallee(node, scope) {
  const expr = unwrapExpression(node);
  if (!expr) return false;
  if (ts.isIdentifier(expr)) return lookupBinding(expr.text, scope)?.reflectGet === true;
  if (ts.isPropertyAccessExpression(expr))
    return isReflectObject(expr.expression, scope) && expr.name.text === 'get';
  if (
    ts.isElementAccessExpression(expr) &&
    expr.argumentExpression &&
    ts.isStringLiteralLike(expr.argumentExpression)
  )
    return isReflectObject(expr.expression, scope) && expr.argumentExpression.text === 'get';
  return false;
}
function isFunctionLikeNode(node) {
  return (
    ts.isFunctionDeclaration(node) ||
    ts.isFunctionExpression(node) ||
    ts.isArrowFunction(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isConstructorDeclaration(node) ||
    ts.isGetAccessorDeclaration(node) ||
    ts.isSetAccessorDeclaration(node)
  );
}
function isBlockScopedVarList(list) {
  return Boolean(list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const));
}
function registerImportClause(scope, importClause) {
  if (!importClause) return;
  if (importClause.name) ensureBinding(scope, importClause.name.text);
  const bindings = importClause.namedBindings;
  if (!bindings) return;
  if (ts.isNamespaceImport(bindings)) ensureBinding(scope, bindings.name.text);
  else if (ts.isNamedImports(bindings))
    for (const element of bindings.elements) ensureBinding(scope, element.name.text);
}
function collectHoistedVarDeclarations(node, varScope, varDecls) {
  if (!node || isFunctionLikeNode(node) || ts.isClassLike(node) || ts.isModuleBlock(node)) return;
  if (ts.isVariableStatement(node) && !isBlockScopedVarList(node.declarationList)) {
    for (const decl of node.declarationList.declarations) {
      addBindingName(varScope, decl.name);
      varDecls.push({ decl, targetScope: varScope, evalScope: varScope });
    }
    return;
  }
  if (
    (ts.isForStatement(node) || ts.isForInStatement(node) || ts.isForOfStatement(node)) &&
    node.initializer &&
    ts.isVariableDeclarationList(node.initializer) &&
    !isBlockScopedVarList(node.initializer)
  ) {
    for (const decl of node.initializer.declarations) {
      addBindingName(varScope, decl.name);
      varDecls.push({ decl, targetScope: varScope, evalScope: varScope });
    }
  }
  ts.forEachChild(node, (child) => collectHoistedVarDeclarations(child, varScope, varDecls));
}
function collectDirectStatementsBindings(statements, scope, varDecls, includeImports = false) {
  const varScope = nearestVarScope(scope);
  for (const stmt of statements) {
    if (includeImports && ts.isImportDeclaration(stmt)) {
      registerImportClause(scope, stmt.importClause);
    } else if (ts.isVariableStatement(stmt)) {
      const targetScope = isBlockScopedVarList(stmt.declarationList) ? scope : varScope;
      for (const decl of stmt.declarationList.declarations) {
        addBindingName(targetScope, decl.name);
        varDecls.push({ decl, targetScope, evalScope: scope });
      }
    } else if (ts.isFunctionDeclaration(stmt) && stmt.name) {
      ensureBinding(scope, stmt.name.text);
    } else if (ts.isClassDeclaration(stmt) && stmt.name) {
      ensureBinding(scope, stmt.name.text);
    }
  }
}
function classifyAliasBindings(varDecls) {
  let changed = true;
  while (changed) {
    changed = false;
    for (const { decl, targetScope, evalScope } of varDecls) {
      if (!decl.initializer) continue;
      if (ts.isIdentifier(decl.name)) {
        const info = targetScope.bindings.get(decl.name.text);
        if (!info) continue;
        if (!info.global && isGlobalObject(decl.initializer, evalScope)) {
          info.global = true;
          changed = true;
        }
        if (!info.reflect && isReflectObject(decl.initializer, evalScope)) {
          info.reflect = true;
          changed = true;
        }
        if (!info.reflectGet && isReflectGetCallee(decl.initializer, evalScope)) {
          info.reflectGet = true;
          changed = true;
        }
      } else if (ts.isObjectBindingPattern(decl.name)) {
        const initIsReflect = isReflectObject(decl.initializer, evalScope);
        const initIsGlobal = isGlobalObject(decl.initializer, evalScope);
        if (!initIsReflect && !initIsGlobal) continue;
        for (const element of decl.name.elements) {
          if (!ts.isIdentifier(element.name)) continue;
          const prop = element.propertyName
            ? ts.isIdentifier(element.propertyName) || ts.isStringLiteralLike(element.propertyName)
              ? element.propertyName.text
              : null
            : element.name.text;
          if (!prop) continue;
          const info = targetScope.bindings.get(element.name.text);
          if (!info) continue;
          if (initIsReflect && prop === 'get' && !info.reflectGet) {
            info.reflectGet = true;
            changed = true;
          }
          if (initIsGlobal && globalRoots.has(prop) && !info.global) {
            info.global = true;
            changed = true;
          }
          if (initIsGlobal && prop === 'Reflect' && !info.reflect) {
            info.reflect = true;
            changed = true;
          }
        }
      }
    }
  }
}
function isDisallowedEngineGlobalBinding(node) {
  if (!ts.isIdentifier(node)) return false;
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isPropertyAssignment(parent) && parent.name === node) return false;
  if (ts.isPropertySignature(parent) && parent.name === node) return false;
  if (ts.isMethodDeclaration(parent) && parent.name === node) return false;
  if (ts.isMethodSignature(parent) && parent.name === node) return false;
  if (ts.isImportSpecifier(parent) && parent.propertyName === node) return false;
  if (ts.isBindingElement(parent)) return false;
  return true;
}
function checkDestructuredWebAudio(pattern, ast, reportWebAudio) {
  if (ts.isObjectBindingPattern(pattern)) {
    for (const element of pattern.elements) {
      const key = element.propertyName
        ? ts.isIdentifier(element.propertyName) || ts.isStringLiteralLike(element.propertyName)
          ? element.propertyName.text
          : undefined
        : ts.isIdentifier(element.name)
          ? element.name.text
          : undefined;
      if (key && webAudioGlobals.has(key))
        reportWebAudio(key, ast.getLineAndCharacterOfPosition(element.getStart(ast)).line + 1);
      else if (ts.isObjectBindingPattern(element.name))
        checkDestructuredWebAudio(element.name, ast, reportWebAudio);
    }
  } else if (ts.isObjectLiteralExpression(pattern)) {
    for (const property of pattern.properties) {
      if (ts.isShorthandPropertyAssignment(property)) {
        if (webAudioGlobals.has(property.name.text))
          reportWebAudio(
            property.name.text,
            ast.getLineAndCharacterOfPosition(property.getStart(ast)).line + 1,
          );
      } else if (ts.isPropertyAssignment(property)) {
        const key =
          ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)
            ? property.name.text
            : undefined;
        if (key && webAudioGlobals.has(key))
          reportWebAudio(key, ast.getLineAndCharacterOfPosition(property.getStart(ast)).line + 1);
        else if (ts.isObjectLiteralExpression(property.initializer))
          checkDestructuredWebAudio(property.initializer, ast, reportWebAudio);
      }
    }
  }
}
function isForbiddenBrowserAudioImport(cleanSpecifier, resolved) {
  if (
    cleanSpecifier === '@xiaobaibaifqy/jingchuanchu-browser/audio' ||
    cleanSpecifier.startsWith('@xiaobaibaifqy/jingchuanchu-browser/audio/')
  )
    return true;
  if (resolved?.packageId?.name === '@xiaobaibaifqy/jingchuanchu-browser') {
    const sub = resolved.packageId.subModuleName ?? '';
    if (sub === 'audio' || sub.startsWith('audio/') || sub.endsWith('/audio.js') || sub.endsWith('/audio.d.ts'))
      return true;
  }
  return false;
}
function isForbiddenEngineImport(node) {
  const bindings = node.importClause?.namedBindings ?? node.exportClause;
  return (
    ts.isCallExpression(node) ||
    (bindings &&
      (ts.isNamespaceImport(bindings) ||
        bindings.elements?.some((item) => (item.propertyName ?? item.name).text === 'Engine')))
  );
}
function moduleExists(direct) {
  return [
    direct,
    direct.replace(/\.js$/, '.ts'),
    direct + '.ts',
    resolve(direct, 'index.ts'),
  ].some((candidate) => existsSync(candidate));
}
async function tryRealpath(path) {
  try {
    return await realpath(path);
  } catch (error) {
    if (error.code === 'ENOENT') return resolve(path);
    throw error;
  }
}
async function readTsConfigOptions(root, report) {
  try {
    const text = await readFile(resolve(root, 'tsconfig.json'), 'utf8');
    const parsed = ts.parseConfigFileTextToJson('tsconfig.json', text);
    if (parsed.error)
      report(
        resolve(root, 'tsconfig.json'),
        'tsconfig',
        ts.flattenDiagnosticMessageText(parsed.error.messageText, '\n'),
      );
    else return ts.parseJsonConfigFileContent(parsed.config, ts.sys, root).options;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return {};
}
async function walkDirectory(directory, files, optional = false, skipDirs = new Set()) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (optional && error.code === 'ENOENT') return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.isDirectory() && skipDirs.has(entry.name)) continue;
    const file = resolve(directory, entry.name);
    if (entry.isDirectory()) await walkDirectory(file, files, false, skipDirs);
    else if (entry.isFile()) files.add(file);
  }
}
async function buildWorkspaceContext(workspaceConfig) {
  const realRoot = await tryRealpath(workspaceConfig.root);
  const shared = [];
  for (const [name, relDir] of Object.entries(workspaceConfig.workspace.shared)) {
    const logicalDir = resolve(workspaceConfig.root, relDir);
    shared.push({ name, relDir, logicalDir, realDir: await tryRealpath(logicalDir) });
  }
  return { config: workspaceConfig, realRoot, shared };
}
function findSharedLayer(targetPath, workspaceContext) {
  const abs = resolve(targetPath);
  for (const entry of workspaceContext.shared)
    if (insidePath(entry.logicalDir, abs) || insidePath(entry.realDir, abs)) return entry;
  return null;
}
function extractPackageName(specifier) {
  if (
    !specifier ||
    specifier.startsWith('.') ||
    specifier.startsWith('/') ||
    specifier.startsWith('#') ||
    /^[a-z][a-z0-9+.-]*:/i.test(specifier)
  )
    return null;
  const parts = specifier.split('/');
  if (specifier.startsWith('@'))
    return parts.length >= 2 && parts[0].length > 1 && parts[1] ? `${parts[0]}/${parts[1]}` : null;
  return parts[0] || null;
}
function extractEnginePackageName(specifier) {
  const name = extractPackageName(specifier);
  return name && name.startsWith(engineScopePrefix) ? name : null;
}
function collectManifestDeps(manifest, { includeDevEngineOnly = false } = {}) {
  const deps = new Set();
  const fields = includeDevEngineOnly
    ? ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies']
    : ['dependencies', 'optionalDependencies', 'peerDependencies'];
  for (const field of fields) {
    const section = manifest?.[field];
    if (!section || typeof section !== 'object' || Array.isArray(section)) continue;
    for (const name of Object.keys(section)) {
      if (field === 'devDependencies' && !name.startsWith(engineScopePrefix)) continue;
      deps.add(name);
    }
  }
  return [...deps];
}
async function readJsonOptional(file) {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
async function findPackageDirectory(packageName, startDirectory) {
  let current = resolve(startDirectory);
  for (;;) {
    const candidate = resolve(current, 'node_modules', ...packageName.split('/'));
    try {
      const stats = await stat(resolve(candidate, 'package.json'));
      if (stats.isFile()) return candidate;
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
    }
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}
async function collectDuplicateEnginePackageDiagnostics(workspaceConfig, appConfigs) {
  const diagnostics = [];
  const seenPackages = new Map();
  const checkedLookups = new Set();
  const inspectedPackageDirs = new Set();
  const manifestCache = new Map();
  const queue = [];
  const relLabel = (target) => {
    const rel = slash(relative(workspaceConfig.root, target));
    return rel === '' ? '.' : rel;
  };
  const readManifestCached = async (realDir) => {
    const key = pathKey(realDir);
    if (manifestCache.has(key)) return manifestCache.get(key);
    const manifest = await readJsonOptional(resolve(realDir, 'package.json'));
    manifestCache.set(key, manifest);
    return manifest;
  };
  const recordEngineCopy = (packageName, realPath, sourceLabel) => {
    const key = pathKey(realPath);
    let copies = seenPackages.get(packageName);
    if (!copies) {
      copies = new Map();
      seenPackages.set(packageName, copies);
    }
    let info = copies.get(key);
    if (!info) {
      info = { realPath, sources: new Set() };
      copies.set(key, info);
    }
    info.sources.add(sourceLabel);
  };
  const enqueue = (packageName, startDir, sourceLabel, ancestorReals = new Set()) => {
    const normalizedStart = resolve(startDir);
    const key = `${packageName}\0${pathKey(normalizedStart)}`;
    if (checkedLookups.has(key)) return;
    checkedLookups.add(key);
    queue.push({ packageName, startDir: normalizedStart, sourceLabel, ancestorReals });
  };
  const recordPackageDir = async (
    packageName,
    packageDir,
    sourceLabel,
    ancestorReals = new Set(),
  ) => {
    const real = await realpath(packageDir);
    const realKey = pathKey(real);
    const manifest = await readManifestCached(real);
    const engineName = packageName.startsWith(engineScopePrefix)
      ? packageName
      : typeof manifest?.name === 'string' && manifest.name.startsWith(engineScopePrefix)
        ? manifest.name
        : null;
    if (engineName) recordEngineCopy(engineName, real, sourceLabel);
    // 用 realpath 祖先集合拦截符号链接环，同时保留不同 logical packageDir 的解析视角。
    if (ancestorReals.has(realKey)) return;
    const inspectKey = `${realKey}\0${pathKey(packageDir)}`;
    if (inspectedPackageDirs.has(inspectKey)) return;
    inspectedPackageDirs.add(inspectKey);
    if (!manifest) return;
    const nextAncestors = new Set(ancestorReals);
    nextAncestors.add(realKey);
    const nextSource = `${packageName} (from ${sourceLabel})`;
    for (const dep of collectManifestDeps(manifest)) {
      enqueue(dep, packageDir, nextSource, nextAncestors);
      if (realKey !== pathKey(packageDir)) enqueue(dep, real, nextSource, nextAncestors);
    }
  };
  const scanNodeModulesScope = async (directory, sourceLabel) => {
    const scopeDir = resolve(directory, 'node_modules/@xiaobaibaifqy');
    let entries;
    try {
      entries = await readdir(scopeDir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.name.startsWith('jingchuanchu-')) continue;
      const packageDir = resolve(scopeDir, entry.name);
      try {
        const stats = await stat(resolve(packageDir, 'package.json'));
        if (!stats.isFile()) continue;
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') continue;
        throw error;
      }
      await recordPackageDir(`@xiaobaibaifqy/${entry.name}`, packageDir, sourceLabel);
    }
  };
  const scanSourcesInDir = async (directory, sourceLabel) => {
    const files = new Set();
    await walkDirectory(directory, files, true, new Set(['node_modules', 'dist']));
    for (const file of files) {
      if (!/\.(?:[cm]?ts|[cm]?js)$/.test(file)) continue;
      const source = await readFile(file, 'utf8');
      const ast = ts.createSourceFile(
        file,
        source,
        ts.ScriptTarget.Latest,
        true,
        /\.[cm]?js$/.test(file) ? ts.ScriptKind.JS : ts.ScriptKind.TS,
      );
      const visit = (node) => {
        let specifier = null;
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteralLike(node.moduleSpecifier)
        )
          specifier = node.moduleSpecifier.text;
        else if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
          node.arguments[0] &&
          ts.isStringLiteralLike(node.arguments[0])
        )
          specifier = node.arguments[0].text;
        if (specifier) {
          const packageName = extractPackageName(specifier.split(/[?#]/)[0]);
          if (packageName) enqueue(packageName, dirname(file), relLabel(file));
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
  };
  const rootManifest = await readJsonOptional(resolve(workspaceConfig.root, 'package.json'));
  for (const dep of collectManifestDeps(rootManifest, { includeDevEngineOnly: true }))
    enqueue(dep, workspaceConfig.root, 'workspace root package.json');
  await scanNodeModulesScope(workspaceConfig.root, 'workspace root node_modules');
  for (const relDir of Object.values(workspaceConfig.workspace.shared)) {
    const sharedDir = resolve(workspaceConfig.root, relDir);
    const sharedManifest = await readJsonOptional(resolve(sharedDir, 'package.json'));
    for (const dep of collectManifestDeps(sharedManifest, { includeDevEngineOnly: true }))
      enqueue(dep, sharedDir, `${relDir}/package.json`);
    await scanNodeModulesScope(sharedDir, `${relDir}/node_modules`);
    await scanSourcesInDir(sharedDir, relDir);
  }
  for (const appConfig of appConfigs) {
    const appLabel = relLabel(appConfig.root);
    const appManifest = await readJsonOptional(resolve(appConfig.root, 'package.json'));
    for (const dep of collectManifestDeps(appManifest, { includeDevEngineOnly: true }))
      enqueue(dep, appConfig.root, `${appLabel}/package.json`);
    await scanNodeModulesScope(appConfig.root, `${appLabel}/node_modules`);
    await scanSourcesInDir(appConfig.root, appLabel);
  }
  while (queue.length) {
    const { packageName, startDir, sourceLabel, ancestorReals } = queue.shift();
    const packageDir = await findPackageDirectory(packageName, startDir);
    if (!packageDir) continue;
    await recordPackageDir(packageName, packageDir, sourceLabel, ancestorReals);
  }
  for (const packageName of [...seenPackages.keys()].sort()) {
    const copies = seenPackages.get(packageName);
    if (copies.size <= 1) continue;
    const details = [...copies.values()]
      .sort((a, b) => a.realPath.localeCompare(b.realPath))
      .map(
        (item) =>
          `${item.realPath} (from ${[...item.sources].sort().join(', ')})`,
      )
      .join('; ');
    diagnostics.push(
      `jingchuanchu.json:1 [duplicate-engine-package] Duplicate physical copies of ${packageName} detected (causes Symbol/Token identity split): ${details}`,
    );
  }
  return diagnostics;
}
/** Application-profile structure/dependency diagnostics. Resource typing remains in compileViews. */
export async function checkApplicationProject(configuration, options = {}) {
  if (configuration.profile !== 'application') throw new Error('Expected application profile');
  const root = configuration.root,
    diagnostics = [],
    files = new Set();
  const normalized = (file) => slash(relative(root, file));
  const paths = { ...configuration.paths, styles: 'src/styles', assets: 'src/assets' };
  const layer = (file) => {
    const path = normalized(file);
    if (path === 'src/main.ts' || path === 'src/env.d.ts') return 'main';
    return Object.entries(paths).find(([, directory]) => path.startsWith(directory + '/'))?.[0];
  };
  const report = (file, rule, message, line = 1) =>
    diagnostics.push(`${normalized(file)}:${line} [${rule}] ${message}`);
  let workspaceContext = null;
  if (options.workspace !== undefined) {
    if (options.workspace) workspaceContext = await buildWorkspaceContext(options.workspace);
  } else if (configuration.workspace?.member === true) {
    try {
      const ws = await resolveWorkspaceRoot(configuration);
      if (ws) workspaceContext = await buildWorkspaceContext(ws);
    } catch (error) {
      report(configuration.file, 'workspace-config', error.message);
    }
  }
  const appRealRoot = workspaceContext ? await tryRealpath(root) : null;
  await walkDirectory(resolve(root, 'src'), files);
  for (const path of Object.values(configuration.paths))
    await walkDirectory(resolve(root, path), files, true);
  const tsOptions = await readTsConfigOptions(root, report);
  for (const file of [...files].sort()) {
    if (!/\.(ts|html|css|less)$/.test(file)) continue;
    const origin = layer(file),
      path = normalized(file);
    if (!origin)
      report(file, 'file-location', 'Move business sources into the configured application paths');
    if (origin !== 'assets' && !['src/main.ts', 'src/env.d.ts'].includes(path)) {
      const local = path.startsWith('src/') ? path.slice(4) : path;
      if (
        local
          .split('/')
          .some(
            (part) =>
              !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*(?:\.d)?\.(?:ts|html|css|less)$/.test(part) &&
              !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(part),
          )
      )
        report(
          file,
          'business-name',
          'Use kebab-case business files/directories and matching component basenames',
        );
    }
    if (!file.endsWith('.ts')) continue;
    const source = await readFile(file, 'utf8'),
      ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    const reportWebAudio = (name, line) => report(file, 'game-audio', webAudioAdvice(name), line);
    function dependency(specifier, line, node) {
      const clean = specifier.split(/[?#]/)[0];
      if (
        /(?:^|\/)packages\//.test(clean) ||
        (clean.includes('jingchuanchu-') && /\/(?:dist|src)\/|\.ts$/.test(clean))
      )
        report(file, 'engine-internals', 'Use public engine package entries', line);
      const resolved = ts.resolveModuleName(clean, file, tsOptions, ts.sys).resolvedModule;
      if (origin === 'game' && isForbiddenBrowserAudioImport(clean, resolved)) {
        report(file, 'game-audio', webAudioImportAdvice, line);
        return;
      }
      const engineName = clean.startsWith(engineScopePrefix)
        ? extractEnginePackageName(clean)
        : resolved?.packageId?.name;
      if (engineName?.startsWith(engineScopePrefix)) {
        if (
          origin === 'components' &&
          engineName === '@xiaobaibaifqy/jingchuanchu-core' &&
          isForbiddenEngineImport(node)
        )
          report(
            file,
            'dependency-boundary',
            'Shared UI must use page capabilities rather than Engine',
            line,
          );
        return;
      }
      let target = resolved?.resolvedFileName;
      if (!target && clean.startsWith('.')) {
        const direct = resolve(dirname(file), clean);
        target = [
          direct,
          direct.replace(/\.js$/, '.ts'),
          direct + '.ts',
          resolve(direct, 'index.ts'),
        ].find((candidate) => files.has(candidate));
      }
      // 即使目标文件尚未存在，也检测相对导入是否跨出应用目录绕过 workspace.shared。
      const boundaryTarget =
        target && !resolved?.isExternalLibraryImport
          ? target
          : clean.startsWith('.')
            ? resolve(dirname(file), clean)
            : null;
      if (workspaceContext && boundaryTarget) {
        const targetIsInsideApp =
          insidePath(root, boundaryTarget) || insidePath(appRealRoot, boundaryTarget);
        if (!targetIsInsideApp) {
          const sharedTarget = findSharedLayer(boundaryTarget, workspaceContext);
          if (sharedTarget) {
            if (!appToSharedAllowed[origin]?.includes(sharedTarget.name))
              report(
                file,
                'shared-boundary',
                `${origin ?? 'unknown'} cannot depend on workspace shared layer "${sharedTarget.name}" (${sharedTarget.relDir})`,
                line,
              );
            else if (!resolved && clean.startsWith('.') && !moduleExists(boundaryTarget))
              report(
                file,
                'unresolved-import',
                `Cannot resolve ${specifier}; check installation and tsconfig paths`,
                line,
              );
            return;
          }
          report(
            file,
            'workspace-boundary',
            `Cross-directory import "${specifier}" bypasses workspace.shared`,
            line,
          );
          return;
        }
      }
      if (target && !resolved?.isExternalLibraryImport) {
        const destination = layer(target);
        if (!allowed[origin]?.includes(destination))
          report(
            file,
            'dependency-boundary',
            `${origin ?? 'unknown'} cannot depend on ${normalized(target)}`,
            line,
          );
      } else if (!resolved && !clean.startsWith('node:'))
        report(
          file,
          'unresolved-import',
          `Cannot resolve ${specifier}; check installation and tsconfig paths`,
          line,
        );
    }
    function checkNode(node, scope) {
      const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteralLike(node.moduleSpecifier)
      )
        dependency(node.moduleSpecifier.text, line, node);
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
      ) {
        if (node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]))
          dependency(node.arguments[0].text, line, node);
        else
          report(
            file,
            'dynamic-import',
            'Use static module paths for dependency diagnostics',
            line,
          );
      }
      if (origin === 'game') {
        if (
          ts.isIdentifier(node) &&
          dom.has(node.text) &&
          !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
        )
          report(
            file,
            'game-dom',
            'Game domain code cannot access browser DOM; adapt it in pages/app',
            line,
          );
        if (
          ts.isPropertyAccessExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'globalThis' &&
          dom.has(node.name.text)
        )
          report(
            file,
            'game-dom',
            'Game domain code cannot access browser DOM through globalThis',
            line,
          );
        if (
          ts.isIdentifier(node) &&
          webAudioGlobals.has(node.text) &&
          isDisallowedEngineGlobalBinding(node) &&
          !lookupBinding(node.text, scope)
        )
          reportWebAudio(node.text, line);
        if (
          ts.isPropertyAccessExpression(node) &&
          isGlobalObject(node.expression, scope) &&
          webAudioGlobals.has(node.name.text)
        )
          reportWebAudio(node.name.text, line);
        if (
          ts.isElementAccessExpression(node) &&
          isGlobalObject(node.expression, scope) &&
          node.argumentExpression &&
          ts.isStringLiteralLike(node.argumentExpression) &&
          webAudioGlobals.has(node.argumentExpression.text)
        )
          reportWebAudio(node.argumentExpression.text, line);
        if (
          ts.isCallExpression(node) &&
          isReflectGetCallee(node.expression, scope) &&
          node.arguments.length >= 2 &&
          isGlobalObject(node.arguments[0], scope) &&
          ts.isStringLiteralLike(node.arguments[1]) &&
          webAudioGlobals.has(node.arguments[1].text)
        )
          reportWebAudio(node.arguments[1].text, line);
        if (
          ts.isVariableDeclaration(node) &&
          ts.isObjectBindingPattern(node.name) &&
          node.initializer &&
          isGlobalObject(node.initializer, scope)
        )
          checkDestructuredWebAudio(node.name, ast, reportWebAudio);
        if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          ts.isObjectLiteralExpression(node.left) &&
          isGlobalObject(node.right, scope)
        )
          checkDestructuredWebAudio(node.left, ast, reportWebAudio);
      }
    }
    function visit(node, scope) {
      let nextScope = scope;
      if (ts.isSourceFile(node)) {
        nextScope = createScope(null, true);
        const varDecls = [];
        collectDirectStatementsBindings(node.statements, nextScope, varDecls, true);
        for (const stmt of node.statements)
          if (!ts.isVariableStatement(stmt))
            collectHoistedVarDeclarations(stmt, nextScope, varDecls);
        classifyAliasBindings(varDecls);
      } else if (isFunctionLikeNode(node)) {
        nextScope = createScope(scope, true);
        if (ts.isFunctionExpression(node) && node.name)
          ensureBinding(nextScope, node.name.text);
        const varDecls = [];
        for (const param of node.parameters) {
          addBindingName(nextScope, param.name);
          if (param.initializer) varDecls.push({ decl: param, targetScope: nextScope, evalScope: nextScope });
        }
        if (node.body) collectHoistedVarDeclarations(node.body, nextScope, varDecls);
        classifyAliasBindings(varDecls);
      } else if (ts.isBlock(node)) {
        nextScope = createScope(scope, false);
        const varDecls = [];
        collectDirectStatementsBindings(node.statements, nextScope, varDecls);
        classifyAliasBindings(varDecls);
      } else if (ts.isClassExpression(node) && node.name) {
        nextScope = createScope(scope, false);
        ensureBinding(nextScope, node.name.text);
      } else if (
        ts.isForStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isForOfStatement(node)
      ) {
        nextScope = createScope(scope, false);
        if (
          node.initializer &&
          ts.isVariableDeclarationList(node.initializer) &&
          isBlockScopedVarList(node.initializer)
        ) {
          const varDecls = [];
          for (const decl of node.initializer.declarations) {
            addBindingName(nextScope, decl.name);
            varDecls.push({ decl, targetScope: nextScope, evalScope: nextScope });
          }
          classifyAliasBindings(varDecls);
        }
      } else if (ts.isCatchClause(node)) {
        nextScope = createScope(scope, false);
        if (node.variableDeclaration) addBindingName(nextScope, node.variableDeclaration.name);
      } else if (ts.isCaseBlock(node)) {
        nextScope = createScope(scope, false);
        const varDecls = [];
        for (const clause of node.clauses)
          collectDirectStatementsBindings(clause.statements, nextScope, varDecls);
        classifyAliasBindings(varDecls);
      } else if (ts.isModuleBlock(node)) {
        nextScope = createScope(scope, true);
        const varDecls = [];
        collectDirectStatementsBindings(node.statements, nextScope, varDecls);
        for (const stmt of node.statements)
          if (!ts.isVariableStatement(stmt))
            collectHoistedVarDeclarations(stmt, nextScope, varDecls);
        classifyAliasBindings(varDecls);
      }
      checkNode(node, nextScope);
      ts.forEachChild(node, (child) => visit(child, nextScope));
    }
    visit(ast, createScope(null, true));
  }
  return Object.freeze([...new Set(diagnostics)]);
}

/** Workspace v3 diagnostics: config consistency, shared layer boundaries, and single-instance engine packages (H4). */
export async function checkWorkspace(configuration) {
  let rootConfig = configuration;
  if (configuration.profile === 'application' && configuration.workspace?.member === true) {
    rootConfig = await resolveWorkspaceRoot(configuration);
    if (!rootConfig)
      return Object.freeze([
        `${slash(relative(configuration.root, configuration.file))}:1 [workspace-config] Cannot locate owning Workspace v3 root configuration`,
      ]);
  }
  if (rootConfig.profile !== 'workspace') throw new Error('Expected workspace profile');
  const root = rootConfig.root;
  const diagnostics = [];
  const normalized = (file) => slash(relative(root, file));
  const report = (file, rule, message, line = 1) =>
    diagnostics.push(`${normalized(file)}:${line} [${rule}] ${message}`);
  const workspaceContext = await buildWorkspaceContext(rootConfig);
  const appConfigs = [];

  for (const appRel of rootConfig.workspace.applications) {
    const appDir = resolve(root, appRel);
    let appStats;
    try {
      appStats = await stat(appDir);
    } catch (error) {
      if (error.code === 'ENOENT') {
        report(
          rootConfig.file,
          'workspace-config',
          `Workspace application directory does not exist: ${appRel}`,
        );
        continue;
      }
      throw error;
    }
    if (!appStats.isDirectory()) {
      report(rootConfig.file, 'workspace-config', `Workspace application is not a directory: ${appRel}`);
      continue;
    }
    const appRealDir = await realpath(appDir);
    if (!insidePath(workspaceContext.realRoot, appRealDir)) {
      report(
        rootConfig.file,
        'workspace-config',
        `Workspace application escapes workspace root (including symbolic links): ${appRel}`,
      );
      continue;
    }
    let appConfig;
    try {
      appConfig = await loadProjectConfig(appDir);
    } catch (error) {
      report(resolve(appDir, 'jingchuanchu.json'), 'workspace-config', error.message);
      continue;
    }
    if (appConfig.profile !== 'application' || appConfig.workspace?.member !== true) {
      report(
        appConfig.file,
        'workspace-config',
        `Workspace application "${appRel}" must declare profile:"application" and workspace:{ member:true }`,
      );
      continue;
    }
    if (appConfig.workspace.root !== undefined) {
      const declaredRoot = await tryRealpath(resolve(appConfig.root, appConfig.workspace.root));
      if (pathKey(declaredRoot) !== pathKey(workspaceContext.realRoot)) {
        report(
          appConfig.file,
          'workspace-config',
          `Workspace application "${appRel}" declares workspace.root pointing to a different root (${appConfig.workspace.root})`,
        );
        continue;
      }
    }
    appConfigs.push(appConfig);
    const appDiagnostics = await checkApplicationProject(appConfig, { workspace: rootConfig });
    for (const item of appDiagnostics) diagnostics.push(`${appRel}/${item}`);
  }

  const rootTsOptions = await readTsConfigOptions(root, report);
  for (const sharedEntry of workspaceContext.shared) {
    const sharedRealDir = await tryRealpath(sharedEntry.logicalDir);
    if (!insidePath(workspaceContext.realRoot, sharedRealDir)) {
      report(
        rootConfig.file,
        'workspace-config',
        `Workspace shared layer "${sharedEntry.name}" escapes workspace root (including symbolic links): ${sharedEntry.relDir}`,
      );
      continue;
    }
    const sharedFiles = new Set();
    await walkDirectory(sharedEntry.logicalDir, sharedFiles, true, new Set(['node_modules', 'dist']));
    for (const file of [...sharedFiles].sort()) {
      if (!file.endsWith('.ts')) continue;
      const source = await readFile(file, 'utf8');
      const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
      const checkSharedDependency = (specifier, line, node) => {
        const clean = specifier.split(/[?#]/)[0];
        if (
          /(?:^|\/)packages\//.test(clean) ||
          (clean.includes('jingchuanchu-') && /\/(?:dist|src)\/|\.ts$/.test(clean))
        )
          report(file, 'engine-internals', 'Use public engine package entries', line);
        const resolved = ts.resolveModuleName(clean, file, rootTsOptions, ts.sys).resolvedModule;
        const engineName = clean.startsWith(engineScopePrefix)
          ? extractEnginePackageName(clean)
          : resolved?.packageId?.name;
        if (engineName?.startsWith(engineScopePrefix)) {
          if (
            sharedEntry.name === 'ui' &&
            engineName === '@xiaobaibaifqy/jingchuanchu-core' &&
            isForbiddenEngineImport(node)
          )
            report(
              file,
              'dependency-boundary',
              'Shared UI must use page capabilities rather than Engine',
              line,
            );
          return;
        }
        const boundaryTarget =
          resolved?.resolvedFileName && !resolved.isExternalLibraryImport
            ? resolved.resolvedFileName
            : clean.startsWith('.')
              ? resolve(dirname(file), clean)
              : null;
        if (!boundaryTarget) return;
        if (
          insidePath(sharedEntry.logicalDir, boundaryTarget) ||
          insidePath(sharedEntry.realDir, boundaryTarget)
        )
          return;
        const destination = findSharedLayer(boundaryTarget, workspaceContext);
        if (destination) {
          if (!sharedAllowed[sharedEntry.name]?.includes(destination.name))
            report(
              file,
              'shared-boundary',
              `Workspace shared layer "${sharedEntry.name}" cannot depend on "${destination.name}"`,
              line,
            );
          return;
        }
        report(
          file,
          'workspace-boundary',
          `Cross-directory import "${specifier}" escapes workspace shared layer "${sharedEntry.name}"`,
          line,
        );
      };
      const visit = (node) => {
        const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteralLike(node.moduleSpecifier)
        )
          checkSharedDependency(node.moduleSpecifier.text, line, node);
        if (
          ts.isCallExpression(node) &&
          (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
            (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
        ) {
          if (node.arguments[0] && ts.isStringLiteralLike(node.arguments[0]))
            checkSharedDependency(node.arguments[0].text, line, node);
          else
            report(
              file,
              'dynamic-import',
              'Use static module paths for dependency diagnostics',
              line,
            );
        }
        ts.forEachChild(node, visit);
      };
      visit(ast);
    }
  }

  diagnostics.push(...(await collectDuplicateEnginePackageDiagnostics(rootConfig, appConfigs)));
  return Object.freeze([...new Set(diagnostics)]);
}
