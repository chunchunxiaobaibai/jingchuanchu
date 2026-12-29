import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, extname, resolve, sep } from 'node:path';
import ts from 'typescript';

interface PackageExportEntry {
  source?: {
    types?: string;
    default?: string;
  };
  types?: string;
  default?: string;
}

interface PackageManifest {
  name: string;
  dependencies?: Record<string, string>;
  exports: Record<string, PackageExportEntry>;
}

interface FrozenExport {
  name: string;
  kind: 'type' | 'class' | 'function' | 'value';
  members?: string[];
}

interface ApiFreezeSnapshot {
  baselineVersion: string;
  adr: string;
  packageCount: number;
  entryCount: number;
  exportCount: number;
  packages: Record<
    string,
    {
      name: string;
      engineDependencies: string[];
      exports: Record<string, FrozenExport[]>;
    }
  >;
}

const CORE_PACKAGES = [
  'app',
  'assets',
  'browser',
  'core',
  'ecs',
  'input',
  'renderer-2d',
  'tooling',
] as const;

// ADR-01：0.7.0 固定为核心 8 包无环依赖图，不拆分第 9 个运行时包。
const ALLOWED_ENGINE_DAG: Record<(typeof CORE_PACKAGES)[number], readonly string[]> = {
  ecs: [],
  core: ['@xiaobaibaifqy/jingchuanchu-ecs'],
  browser: ['@xiaobaibaifqy/jingchuanchu-core'],
  assets: ['@xiaobaibaifqy/jingchuanchu-core', '@xiaobaibaifqy/jingchuanchu-ecs'],
  input: ['@xiaobaibaifqy/jingchuanchu-core', '@xiaobaibaifqy/jingchuanchu-ecs'],
  'renderer-2d': ['@xiaobaibaifqy/jingchuanchu-core', '@xiaobaibaifqy/jingchuanchu-ecs'],
  app: [
    '@xiaobaibaifqy/jingchuanchu-assets',
    '@xiaobaibaifqy/jingchuanchu-browser',
    '@xiaobaibaifqy/jingchuanchu-core',
    '@xiaobaibaifqy/jingchuanchu-ecs',
    '@xiaobaibaifqy/jingchuanchu-input',
    '@xiaobaibaifqy/jingchuanchu-renderer-2d',
  ],
  tooling: [],
};

const ENGINE_SCOPE_PREFIX = '@xiaobaibaifqy/jingchuanchu-';

function normalizePackageRoot(path: string): string {
  return path.replaceAll('\\', '/').toLowerCase();
}

async function collectSourceFiles(directory: string): Promise<string[]> {
  const result: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'dist' || entry.name === 'node_modules') continue;
    const fullPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      result.push(...(await collectSourceFiles(fullPath)));
    } else if (
      /\.(ts|mts|mjs)$/.test(entry.name) &&
      !entry.name.endsWith('.d.ts') &&
      !entry.name.endsWith('.d.mts')
    ) {
      result.push(fullPath);
    }
  }
  return result;
}

function getPackageSourceEntry(
  directoryName: string,
  subpath: string,
  entry: PackageExportEntry,
): string {
  let source = entry.source?.types ?? entry.source?.default;
  if (!source && directoryName === 'tooling') {
    source = subpath === './project' ? './project-check.d.mts' : './vite.d.ts';
  }
  assert.ok(source, `Missing source entry for packages/${directoryName} export "${subpath}"`);
  return source;
}

function collectDeclaredMemberNames(
  members: readonly ts.Symbol[],
  packagesRoot: string,
  prefix = '',
): string[] {
  return members
    .filter((member) => {
      if (member.name === 'prototype') return false;
      const declarations = member.declarations ?? [];
      const isNonPublic = declarations.some((declaration) => {
        const declarationName = ts.getNameOfDeclaration(declaration);
        return (
          (ts.getCombinedModifierFlags(declaration) &
            (ts.ModifierFlags.Private | ts.ModifierFlags.Protected)) !==
            0 ||
          (declarationName !== undefined && ts.isPrivateIdentifier(declarationName))
        );
      });
      if (isNonPublic) return false;
      // 仅冻结引擎包自身声明的成员，避免受 Node/TS 内置库版本变化影响。
      return declarations.some((declaration) =>
        normalizePackageRoot(declaration.getSourceFile().fileName).startsWith(`${packagesRoot}/`),
      );
    })
    .map((member) => `${prefix}${member.name}`)
    .sort();
}

test('ADR-01 fixes the workspace to the 8 approved engine packages and an acyclic dependency DAG', async () => {
  const actualPackages = (await readdir('packages')).sort();
  assert.deepEqual(actualPackages, [...CORE_PACKAGES]);

  const graph = new Map<string, string[]>();
  for (const dir of CORE_PACKAGES) {
    const manifest = JSON.parse(
      await readFile(resolve('packages', dir, 'package.json'), 'utf8'),
    ) as PackageManifest;
    const dependencies = manifest.dependencies ?? {};
    assert.equal(manifest.name, `${ENGINE_SCOPE_PREFIX}${dir}`);
    assert.equal('ws' in dependencies, false, `${manifest.name} must not depend on ws`);
    assert.equal('zod' in dependencies, false, `${manifest.name} must not depend on zod`);

    const engineDependencies = Object.keys(dependencies)
      .filter((dependency) => dependency.startsWith(ENGINE_SCOPE_PREFIX))
      .sort();
    assert.deepEqual(
      engineDependencies,
      [...ALLOWED_ENGINE_DAG[dir]].sort(),
      `Unexpected engine dependency edge(s) in ${manifest.name}`,
    );
    graph.set(manifest.name, engineDependencies);
  }

  // 显式 DFS 环检测，保证后续变更不会引入循环依赖。
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (pkg: string): void => {
    if (visited.has(pkg)) return;
    assert.equal(visiting.has(pkg), false, `Cycle detected in engine package DAG at ${pkg}`);
    visiting.add(pkg);
    for (const dependency of graph.get(pkg) ?? []) {
      assert.equal(graph.has(dependency), true, `Unknown engine dependency: ${dependency}`);
      visit(dependency);
    }
    visiting.delete(pkg);
    visited.add(pkg);
  };
  for (const pkg of graph.keys()) visit(pkg);
});

test('engine packages declare dependencies and never import sibling internals, node APIs in runtime packages, or game code', async () => {
  for (const name of await readdir('packages')) {
    const directory = resolve('packages', name);
    const manifest = JSON.parse(
      await readFile(resolve(directory, 'package.json'), 'utf8'),
    ) as PackageManifest;
    const dependencies = manifest.dependencies ?? {};
    for (const path of await collectSourceFiles(directory)) {
      const source = ts.createSourceFile(
        path,
        await readFile(path, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        extname(path) === '.mjs' ? ts.ScriptKind.JS : ts.ScriptKind.TS,
      );
      const checkSpecifier = (specifier: string): void => {
        if (specifier.startsWith('.')) {
          assert.ok(
            resolve(dirname(path), specifier).startsWith(directory + sep),
            `${manifest.name} imports internals: ${specifier} from ${path}`,
          );
        } else if (specifier.startsWith(ENGINE_SCOPE_PREFIX)) {
          const packageName = specifier.split('/').slice(0, 2).join('/');
          assert.ok(
            packageName in dependencies,
            `Undeclared dependency: ${specifier} in ${manifest.name} (${path})`,
          );
        } else if (specifier.startsWith('node:')) {
          assert.equal(
            name,
            'tooling',
            `Runtime package ${manifest.name} must not import Node API ${specifier} (${path})`,
          );
        } else {
          const packageName = specifier.startsWith('@')
            ? specifier.split('/').slice(0, 2).join('/')
            : specifier.split('/')[0]!;
          assert.ok(
            packageName in dependencies,
            `Unexpected dependency: ${specifier} in ${manifest.name} (${path})`,
          );
        }
      };
      const visitNode = (node: ts.Node): void => {
        if (
          (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
          node.moduleSpecifier &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          checkSpecifier(node.moduleSpecifier.text);
        } else if (
          ts.isCallExpression(node) &&
          node.expression.kind === ts.SyntaxKind.ImportKeyword &&
          node.arguments[0] &&
          ts.isStringLiteral(node.arguments[0])
        ) {
          checkSpecifier(node.arguments[0].text);
        }
        ts.forEachChild(node, visitNode);
      };
      visitNode(source);
    }
  }
});

test('core 8 packages retain all frozen 0.6.0 public entries, export symbols, and class members', async () => {
  const root = resolve('.');
  const packagesRoot = normalizePackageRoot(resolve(root, 'packages'));
  const snapshot = JSON.parse(
    await readFile(resolve(root, 'tests/fixtures/api-freeze-0.6.json'), 'utf8'),
  ) as ApiFreezeSnapshot;
  assert.deepEqual(Object.keys(snapshot.packages).sort(), [...CORE_PACKAGES]);

  const configuration = ts.readConfigFile(resolve(root, 'tsconfig.json'), ts.sys.readFile);
  assert.equal(
    configuration.error,
    undefined,
    configuration.error
      ? ts.flattenDiagnosticMessageText(configuration.error.messageText, '\n')
      : undefined,
  );
  const parsed = ts.parseJsonConfigFileContent(configuration.config, ts.sys, root);

  const entryPoints: Array<{ dir: string; subpath: string; sourcePath: string }> = [];
  for (const dir of CORE_PACKAGES) {
    const manifest = JSON.parse(
      await readFile(resolve(root, 'packages', dir, 'package.json'), 'utf8'),
    ) as PackageManifest;
    const frozenPkg = snapshot.packages[dir];
    assert.ok(frozenPkg, `Missing package in API freeze snapshot: ${dir}`);
    assert.equal(manifest.name, frozenPkg.name);

    for (const subpath of Object.keys(frozenPkg.exports)) {
      const exportEntry = manifest.exports[subpath];
      assert.ok(exportEntry, `Removed public export subpath: ${manifest.name}${subpath === '.' ? '' : subpath.slice(1)}`);
      const source = getPackageSourceEntry(dir, subpath, exportEntry);
      const sourcePath = resolve(root, 'packages', dir, source);
      assert.equal(existsSync(sourcePath), true, `Missing source file for ${manifest.name} (${subpath}): ${sourcePath}`);
      entryPoints.push({ dir, subpath, sourcePath });
    }
  }

  const program = ts.createProgram(
    [
      ...new Set([
        ...parsed.fileNames.filter((file) =>
          normalizePackageRoot(file).startsWith(`${packagesRoot}/`),
        ),
        ...entryPoints.map((entry) => entry.sourcePath),
      ]),
    ],
    parsed.options,
  );
  const checker = program.getTypeChecker();

  let verifiedExports = 0;
  for (const { dir, subpath, sourcePath } of entryPoints) {
    const sourceFile = program.getSourceFile(sourcePath);
    const moduleSymbol = sourceFile ? checker.getSymbolAtLocation(sourceFile) : undefined;
    assert.ok(moduleSymbol, `Cannot inspect exports of ${sourcePath}`);

    const currentExports = new Map<string, FrozenExport>();
    for (const symbol of checker.getExportsOfModule(moduleSymbol)) {
      const target =
        (symbol.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(symbol) : symbol;
      const declaration = target.declarations?.[0];
      assert.ok(declaration, `Missing declaration for export ${symbol.name} in ${sourcePath}`);
      if (ts.isInterfaceDeclaration(declaration) || ts.isTypeAliasDeclaration(declaration)) {
        currentExports.set(symbol.name, { name: symbol.name, kind: 'type' });
      } else if (ts.isClassDeclaration(declaration)) {
        const type = checker.getTypeOfSymbolAtLocation(target, declaration);
        const instance = checker.getDeclaredTypeOfSymbol(target);
        const members = [
          ...new Set([
            ...collectDeclaredMemberNames(checker.getPropertiesOfType(type), packagesRoot, 'static '),
            ...collectDeclaredMemberNames(checker.getPropertiesOfType(instance), packagesRoot),
          ]),
        ].sort();
        currentExports.set(symbol.name, { name: symbol.name, kind: 'class', members });
      } else if (ts.isFunctionDeclaration(declaration)) {
        currentExports.set(symbol.name, { name: symbol.name, kind: 'function' });
      } else {
        currentExports.set(symbol.name, { name: symbol.name, kind: 'value' });
      }
    }

    const label = `${snapshot.packages[dir]!.name}${subpath === '.' ? '' : subpath.slice(1)}`;
    for (const frozenExport of snapshot.packages[dir]!.exports[subpath] ?? []) {
      const actual = currentExports.get(frozenExport.name);
      assert.ok(actual, `Removed or renamed public export: ${label}#${frozenExport.name}`);
      assert.equal(
        actual.kind,
        frozenExport.kind,
        `Changed export kind for ${label}#${frozenExport.name}: expected ${frozenExport.kind}, got ${actual.kind}`,
      );
      if (frozenExport.members) {
        const actualMembers = new Set(actual.members ?? []);
        for (const member of frozenExport.members) {
          assert.equal(
            actualMembers.has(member),
            true,
            `Removed public class member: ${label}#${frozenExport.name}.${member}`,
          );
        }
      }
      verifiedExports++;
    }
  }

  assert.equal(verifiedExports, snapshot.exportCount);
});
