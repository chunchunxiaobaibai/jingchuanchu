import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { resolveConfig } from 'vite';
import {
  ProjectConfigError,
  loadProjectConfig,
  resolveWorkspaceRoot,
} from '../packages/tooling/project-config.mjs';
import { checkApplicationProject, checkWorkspace } from '../packages/tooling/project-check.mjs';
import { ENGINE_RUNTIME_PACKAGES, jingchuanchu } from '../packages/tooling/vite.mjs';

const cliPath = resolve('packages/tooling/cli.mjs');

async function withTempDir(prefix: string, run: (root: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), prefix));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function writeFiles(root: string, files: Record<string, string>) {
  for (const [relPath, content] of Object.entries(files)) {
    const target = join(root, relPath);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
  }
}

function appFiles(extra: Record<string, string> = {}) {
  return {
    'jingchuanchu.json': JSON.stringify({
      schemaVersion: 3,
      profile: 'application',
      workspace: { member: true },
    }),
    'src/main.ts': "import './app/boot.js';\n",
    'src/app/boot.ts': 'export const ok = true;\n',
    ...extra,
  };
}

test('Workspace v3 config loads root/member configs, enforces path containment, and preserves v1/v2 shapes', async () => {
  await withTempDir('jcc-ws-config-', async (root) => {
    await writeFiles(root, {
      'jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: {
          applications: ['./apps/game-a/', 'apps\\game-b'],
          shared: {
            contracts: 'shared/contracts',
            runtime: 'shared/runtime',
            ui: 'shared/ui',
            assets: 'shared/assets',
          },
        },
      }),
      'apps/game-a/jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'application',
        workspace: { member: true, root: '../..' },
      }),
      'apps/game-b/jingchuanchu.json': JSON.stringify({
        schemaVersion: 2,
        profile: 'application',
        workspace: { member: true },
      }),
    });

    const ws = await loadProjectConfig(root);
    assert.equal(ws.schemaVersion, 3);
    assert.equal(ws.profile, 'workspace');
    assert.equal(Object.isFrozen(ws), true);
    assert.equal(Object.isFrozen(ws.workspace), true);
    assert.deepEqual((ws.workspace as { applications: readonly string[] }).applications, [
      'apps/game-a',
      'apps/game-b',
    ]);
    assert.deepEqual(
      (ws.workspace as { shared: Record<string, string> }).shared,
      {
        contracts: 'shared/contracts',
        runtime: 'shared/runtime',
        ui: 'shared/ui',
        assets: 'shared/assets',
      },
    );

    const appA = await loadProjectConfig(join(root, 'apps/game-a'));
    const appB = await loadProjectConfig(join(root, 'apps/game-b'));
    assert.equal((await resolveWorkspaceRoot(appA))?.root, ws.root);
    assert.equal((await resolveWorkspaceRoot(appB))?.root, ws.root);

    // 未声明 workspace 的 v2 应用仍保持原对象形态。
    await writeFiles(root, {
      'standalone/jingchuanchu.json': JSON.stringify({
        schemaVersion: 2,
        profile: 'application',
      }),
    });
    const standalone = await loadProjectConfig(join(root, 'standalone'));
    assert.equal('workspace' in standalone, false);

    // 非法配置必须抛 ProjectConfigError。
    const invalidConfigs: unknown[] = [
      { schemaVersion: 3, profile: 'application' },
      { schemaVersion: 3, profile: 'workspace' },
      { schemaVersion: 3, profile: 'workspace', paths: {}, workspace: { applications: [] } },
      { schemaVersion: 3, profile: 'workspace', workspace: { applications: ['apps/a', 'apps/a'] } },
      {
        schemaVersion: 3,
        profile: 'workspace',
        workspace: { applications: ['apps/a'], shared: { unknown: 'shared/x' } },
      },
      {
        schemaVersion: 3,
        profile: 'workspace',
        workspace: { applications: ['apps/a'], shared: { contracts: 'apps/a/contracts' } },
      },
      {
        schemaVersion: 3,
        profile: 'workspace',
        workspace: { applications: ['../outside'] },
      },
      {
        schemaVersion: 3,
        profile: 'workspace',
        workspace: { applications: [], shared: { contracts: '/abs/contracts' } },
      },
      {
        schemaVersion: 3,
        profile: 'application',
        workspace: { member: true, root: '/abs/root' },
      },
    ];
    for (const invalid of invalidConfigs) {
      await writeFiles(root, { 'bad/jingchuanchu.json': JSON.stringify(invalid) });
      await assert.rejects(loadProjectConfig(join(root, 'bad')), ProjectConfigError);
    }

    await withTempDir('jcc-ws-outside-', async (outside) => {
      await writeFiles(root, {
        'symtest/jingchuanchu.json': JSON.stringify({
          schemaVersion: 3,
          profile: 'workspace',
          workspace: { applications: [], shared: { contracts: 'ext/contracts' } },
        }),
      });
      await symlink(outside, join(root, 'symtest/ext'), 'junction');
      await assert.rejects(loadProjectConfig(join(root, 'symtest')), /symbolic links/);
    });

    // P2-07：不同逻辑路径经 symlink/junction 指向同一物理目录或包含关系时必须拒绝。
    await writeFiles(root, {
      'symoverlap/jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: { applications: ['apps/game-a', 'apps/game-b'] },
      }),
      'symoverlap/apps/game-a/jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'application',
        workspace: { member: true },
      }),
    });
    await symlink(
      join(root, 'symoverlap/apps/game-a'),
      join(root, 'symoverlap/apps/game-b'),
      'junction',
    );
    await assert.rejects(loadProjectConfig(join(root, 'symoverlap')), /must not overlap/i);

    await writeFiles(root, {
      'symnested/jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: {
          applications: ['apps/game-a'],
          shared: { contracts: 'shared/link/contracts' },
        },
      }),
      'symnested/apps/game-a/jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'application',
        workspace: { member: true },
      }),
      'symnested/shared/.keep': '',
    });
    await symlink(
      join(root, 'symnested/apps/game-a'),
      join(root, 'symnested/shared/link'),
      'junction',
    );
    await assert.rejects(loadProjectConfig(join(root, 'symnested')), /must not overlap/i);
  });
});

test('jingchuanchu Vite plugin dedupes all 7 runtime packages and exposes Workspace v3 shared dirs', async () => {
  await withTempDir('jcc-ws-vite-', async (root) => {
    await writeFiles(root, {
      'jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: {
          applications: ['apps/game-a'],
          shared: { contracts: 'shared/contracts', ui: 'shared/ui' },
        },
      }),
      'shared/contracts/index.ts': 'export const version = 1;\n',
      'shared/ui/index.ts': 'export const label = "ok";\n',
      'apps/game-a/jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'application',
        workspace: { member: true },
      }),
      'apps/game-a/src/main.ts': 'export {};\n',
    });

    assert.equal(ENGINE_RUNTIME_PACKAGES.length, 7);
    const appRoot = join(root, 'apps/game-a');
    const plugin = jingchuanchu({ root: appRoot });
    const resolved = await resolveConfig(
      {
        configFile: false,
        root: appRoot,
        resolve: {
          dedupe: ['custom-pkg', 'custom-pkg', '@xiaobaibaifqy/jingchuanchu-ecs'],
        },
        server: {
          fs: { allow: [join(appRoot, 'extra-allowed')] },
        },
        plugins: [plugin],
      },
      'serve',
    );

    assert.equal(
      resolved.resolve.dedupe.length,
      new Set(resolved.resolve.dedupe).size,
      'resolve.dedupe must not contain duplicates',
    );
    assert.ok(resolved.resolve.dedupe.includes('custom-pkg'));
    for (const pkg of ENGINE_RUNTIME_PACKAGES)
      assert.ok(resolved.resolve.dedupe.includes(pkg), `missing dedupe package: ${pkg}`);

    const allow = resolved.server.fs.allow.map((item) => item.replaceAll('\\', '/').toLowerCase());
    for (const expected of [
      join(appRoot, 'extra-allowed'),
      appRoot,
      root,
      join(root, 'shared/contracts'),
      join(root, 'shared/ui'),
    ]) {
      assert.ok(
        allow.includes(expected.replaceAll('\\', '/').toLowerCase()),
        `missing server.fs.allow entry: ${expected}`,
      );
    }

    const watched: string[] = [];
    const configureServer = plugin.configureServer as
      | ((server: { watcher: { add: (dirs: string[]) => void } }) => void)
      | undefined;
    configureServer?.({ watcher: { add: (dirs) => watched.push(...dirs) } });
    assert.ok(watched.some((dir) => dir.endsWith('contracts')));
    assert.ok(watched.some((dir) => dir.endsWith('ui')));

    // 验证既有 HMR full-reload 通道仍然保留。
    const events: unknown[] = [];
    const handleHotUpdate = plugin.handleHotUpdate as
      | ((ctx: {
          file: string;
          server: {
            moduleGraph: { getModuleById: () => undefined; invalidateModule: () => void };
            ws: { send: (payload: unknown) => void };
          };
        }) => unknown)
      | undefined;
    const sharedDir = join(root, 'shared/ui');
    await writeFiles(sharedDir, {
      'badge.html': '<span data-text="text"></span>',
      'badge.ts':
        "import { defineView } from '@xiaobaibaifqy/jingchuanchu-app'; export const Badge = defineView({ selector: 'ui-badge', text: { text: (c) => c.state.text } });",
    });
    const transform = plugin.transform as (
      this: { addWatchFile: (file: string) => void },
      code: string,
      id: string,
    ) => Promise<unknown>;
    await transform.call(
      { addWatchFile: () => {} },
      "import { defineView } from '@xiaobaibaifqy/jingchuanchu-app'; export const Badge = defineView({ selector: 'ui-badge', text: { text: (c) => c.state.text } });",
      join(sharedDir, 'badge.ts'),
    );
    handleHotUpdate?.({
      file: join(sharedDir, 'badge.html'),
      server: {
        moduleGraph: { getModuleById: () => undefined, invalidateModule: () => {} },
        ws: { send: (payload) => events.push(payload) },
      },
    });
    assert.deepEqual(events, [{ type: 'full-reload', path: '*' }]);
  });
});

test('checkWorkspace validates shared boundaries, prevents cross-app bypass, and allows symlinked single-instance packages', async () => {
  await withTempDir('jcc-ws-check-', async (root) => {
    await writeFiles(root, {
      'jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: {
          applications: ['apps/game-a', 'apps/game-b'],
          shared: {
            contracts: 'shared/contracts',
            runtime: 'shared/runtime',
            ui: 'shared/ui',
          },
        },
      }),
      'node_modules/@xiaobaibaifqy/jingchuanchu-ecs/package.json': JSON.stringify({
        name: '@xiaobaibaifqy/jingchuanchu-ecs',
        version: '0.7.0',
      }),
      'shared/contracts/types.ts': 'export interface MatchState { score: number }\n',
      'shared/runtime/helper.ts': "export type { MatchState } from '../contracts/types.js';\n",
      'shared/ui/banner.ts': "export type { MatchState } from '../contracts/types.js';\n",
      ...Object.fromEntries(
        Object.entries(
          appFiles({
            'src/game/rules.ts':
              "import type { MatchState } from '../../../../shared/contracts/types.js';\nimport { defineAudioSource } from '@xiaobaibaifqy/jingchuanchu-core/audio';\nexport const tone = defineAudioSource('tone');\nexport type State = MatchState;\n",
          }),
        ).map(([k, v]) => [`apps/game-a/${k}`, v]),
      ),
      ...Object.fromEntries(
        Object.entries(appFiles()).map(([k, v]) => [`apps/game-b/${k}`, v]),
      ),
    });

    // 通过 junction 指向同一个物理包目录，不应误报 H4。
    await mkdir(join(root, 'apps/game-a/node_modules/@xiaobaibaifqy'), { recursive: true });
    await symlink(
      join(root, 'node_modules/@xiaobaibaifqy/jingchuanchu-ecs'),
      join(root, 'apps/game-a/node_modules/@xiaobaibaifqy/jingchuanchu-ecs'),
      'junction',
    );

    const wsConfig = await loadProjectConfig(root);
    assert.deepEqual(await checkWorkspace(wsConfig), []);
    const cliOk = spawnSync(process.execPath, [cliPath, 'check', '--workspace', root], {
      encoding: 'utf8',
    });
    assert.equal(cliOk.status, 0, cliOk.stderr);
    assert.match(cliOk.stdout, /workspace:/);

    // 注入违反分级边界、跨应用绕过与 shared.ui 导入 Engine 的代码。
    await writeFiles(root, {
      'shared/contracts/bad.ts': "import '../runtime/helper.js';\n",
      'shared/ui/bad-engine.ts': "import { Engine } from '@xiaobaibaifqy/jingchuanchu-core';\nexport { Engine };\n",
      'apps/game-a/src/game/bad-ui.ts':
        "import '../../../../shared/ui/banner.js';\nimport '../../../game-b/src/app/boot.js';\n",
    });
    const diagnostics = await checkWorkspace(wsConfig);
    assert.ok(diagnostics.some((d) => d.includes('shared-boundary') && d.includes('contracts')));
    assert.ok(diagnostics.some((d) => d.includes('shared-boundary') && d.includes('game')));
    assert.ok(diagnostics.some((d) => d.includes('workspace-boundary') && d.includes('game-b')));
    assert.ok(
      diagnostics.some((d) => d.includes('dependency-boundary') && d.includes('bad-engine.ts')),
    );
  });
});

test('H4 checkWorkspace detects duplicate physical copies of engine packages including transitive dependencies', async () => {
  await withTempDir('jcc-ws-h4-', async (root) => {
    await writeFiles(root, {
      'jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: {
          applications: ['apps/game-a', 'apps/game-b'],
          shared: {},
        },
      }),
      'node_modules/@xiaobaibaifqy/jingchuanchu-ecs/package.json': JSON.stringify({
        name: '@xiaobaibaifqy/jingchuanchu-ecs',
        version: '0.7.0',
      }),
      ...Object.fromEntries(
        Object.entries(
          appFiles({
            'package.json': JSON.stringify({
              name: 'game-a',
              dependencies: { '@xiaobaibaifqy/jingchuanchu-ecs': '0.7.0' },
            }),
          }),
        ).map(([k, v]) => [`apps/game-a/${k}`, v]),
      ),
      ...Object.fromEntries(
        Object.entries(
          appFiles({
            'package.json': JSON.stringify({
              name: 'game-b',
              dependencies: { '@xiaobaibaifqy/jingchuanchu-app': '0.7.0' },
            }),
            // 仅通过 jingchuanchu-app 的嵌套依赖引入第二份物理 ecs 副本。
            'node_modules/@xiaobaibaifqy/jingchuanchu-app/package.json': JSON.stringify({
              name: '@xiaobaibaifqy/jingchuanchu-app',
              version: '0.7.0',
              dependencies: { '@xiaobaibaifqy/jingchuanchu-ecs': '0.7.0' },
            }),
            'node_modules/@xiaobaibaifqy/jingchuanchu-app/node_modules/@xiaobaibaifqy/jingchuanchu-ecs/package.json':
              JSON.stringify({
                name: '@xiaobaibaifqy/jingchuanchu-ecs',
                version: '0.7.0',
              }),
          }),
        ).map(([k, v]) => [`apps/game-b/${k}`, v]),
      ),
    });

    const cliFail = spawnSync(process.execPath, [cliPath, 'check', '--workspace', root], {
      encoding: 'utf8',
    });
    assert.notEqual(cliFail.status, 0);
    assert.match(cliFail.stderr, /duplicate-engine-package/);
    assert.match(cliFail.stderr, /@xiaobaibaifqy\/jingchuanchu-ecs/);
    assert.ok(cliFail.stderr.includes('jingchuanchu-app'));
  });
});

test('H4 checkWorkspace traverses full dependency graph through non-engine packages and handles cycles', async () => {
  await withTempDir('jcc-ws-h4-indirect-', async (root) => {
    await writeFiles(root, {
      'jingchuanchu.json': JSON.stringify({
        schemaVersion: 3,
        profile: 'workspace',
        workspace: {
          applications: ['apps/game-a', 'apps/game-b'],
          shared: { contracts: 'shared/contracts' },
        },
      }),
      'node_modules/@xiaobaibaifqy/jingchuanchu-ecs/package.json': JSON.stringify({
        name: '@xiaobaibaifqy/jingchuanchu-ecs',
        version: '0.7.0',
      }),
      'shared/contracts/types.ts': 'export interface SharedInfo { ok: boolean }\n',
      ...Object.fromEntries(
        Object.entries(
          appFiles({
            'package.json': JSON.stringify({
              name: 'game-a',
              dependencies: { '@xiaobaibaifqy/jingchuanchu-ecs': '0.7.0' },
            }),
          }),
        ).map(([k, v]) => [`apps/game-a/${k}`, v]),
      ),
      ...Object.fromEntries(
        Object.entries(
          appFiles({
            'package.json': JSON.stringify({
              name: 'game-b',
              dependencies: { 'shared-lib': '1.0.0' },
            }),
            // game-b -> shared-lib（普通非引擎包）-> 嵌套第二份 @xiaobaibaifqy/jingchuanchu-ecs
            'node_modules/shared-lib/package.json': JSON.stringify({
              name: 'shared-lib',
              version: '1.0.0',
              dependencies: {
                'cycle-a': '1.0.0',
                '@xiaobaibaifqy/jingchuanchu-ecs': '0.7.0',
              },
            }),
            'node_modules/shared-lib/node_modules/@xiaobaibaifqy/jingchuanchu-ecs/package.json':
              JSON.stringify({
                name: '@xiaobaibaifqy/jingchuanchu-ecs',
                version: '0.7.0',
              }),
            'node_modules/cycle-a/package.json': JSON.stringify({
              name: 'cycle-a',
              version: '1.0.0',
              dependencies: { 'cycle-b': '1.0.0' },
            }),
            'node_modules/cycle-b/package.json': JSON.stringify({
              name: 'cycle-b',
              version: '1.0.0',
              dependencies: { 'cycle-a': '1.0.0' },
            }),
          }),
        ).map(([k, v]) => [`apps/game-b/${k}`, v]),
      ),
    });

    const cliFail = spawnSync(process.execPath, [cliPath, 'check', '--workspace', root], {
      encoding: 'utf8',
    });
    assert.notEqual(cliFail.status, 0);
    assert.match(cliFail.stderr, /duplicate-engine-package/);
    assert.match(cliFail.stderr, /@xiaobaibaifqy\/jingchuanchu-ecs/);
    assert.ok(cliFail.stderr.includes('shared-lib'));
  });
});

test('H12 checkApplicationProject blocks browser/audio and WebAudio globals in game layer without false positives', async () => {
  await withTempDir('jcc-h12-positive-', async (root) => {
    await writeFiles(root, {
      'jingchuanchu.json': JSON.stringify({
        schemaVersion: 2,
        profile: 'application',
      }),
      'src/app/audio-host.ts': [
        "import { createWebAudioDriver } from '@xiaobaibaifqy/jingchuanchu-browser/audio';",
        'export const host = () => ({ driver: createWebAudioDriver, ctx: new AudioContext() });',
      ].join('\n'),
      'src/game/local-audio.ts': 'export class AudioContext {}\n',
      'src/game/sound-ok.ts': [
        "import { defineAudioSource } from '@xiaobaibaifqy/jingchuanchu-core/audio';",
        "import { AudioContext as LocalImportedCtx } from './local-audio.js';",
        'export const sfx = defineAudioSource("sfx");',
        'export const imported = () => new LocalImportedCtx();',
        'export const readCustom = (holder: { AudioContext?: string }) => holder.AudioContext;',
        'export const destructureLocal = (localObj: { AudioContext?: string }) => {',
        '  const { AudioContext: ctx } = localObj;',
        '  return ctx;',
        '};',
        'export const literalKey = { AudioContext: "ok" }.AudioContext;',
        'export const localClass = () => { class AudioContext {} return new AudioContext(); };',
        'export const localVar = () => { const AudioContext = class {}; return new AudioContext(); };',
        'export const localFn = () => { function AudioContext() {} return AudioContext; };',
        'export const localParam = (AudioContext: new () => unknown) => new AudioContext();',
        'export const localReflect = (holder: Record<string, unknown>) => Reflect.get(holder, "AudioContext");',
        'export const safeReflectKey = () => Reflect.get(globalThis, "Math");',
        'export const shadowedReflect = () => { const Reflect = { get: () => null }; return Reflect.get(globalThis, "AudioContext"); };',
        'export const shadowedGlobalAlias = (() => { const g = globalThis; return (g: { AudioContext?: string }) => g.AudioContext; })();',
      ].join('\n'),
      'src/game/sound-import-shadow.ts': [
        "import { AudioContext } from './local-audio.js';",
        'export const created = () => new AudioContext();',
      ].join('\n'),
    });

    const config = await loadProjectConfig(root);
    assert.deepEqual(await checkApplicationProject(config), []);

    await writeFiles(root, {
      'src/game/sound-bad.ts': [
        "import { createWebAudioDriver } from '@xiaobaibaifqy/jingchuanchu-browser/audio';",
        'export const a = () => new AudioContext();',
        'export const b = () => new webkitAudioContext();',
        'export const c = () => new OfflineAudioContext(2, 44100, 44100);',
        'export const d = () => new globalThis.AudioContext();',
        "export const e = () => new globalThis['AudioContext']();",
        "export const f = () => new self['webkitAudioContext']();",
        'export const g = () => { const { AudioContext: Ctx } = globalThis; return Ctx; };',
        'export const h = () => { const ref = globalThis; return new ref.AudioContext(); };',
        'export const i = () => { let Ctx: unknown; ({ AudioContext: Ctx } = globalThis); return Ctx; };',
        "export const j = () => Reflect.get(globalThis, 'AudioContext');",
        "export const k = () => Reflect.get(window, 'webkitAudioContext');",
        "export const l = () => Reflect.get(self, 'OfflineAudioContext');",
        "export const m = () => Reflect['get'](globalThis, 'AudioContext');",
        "export const n = () => { const R = Reflect; return R.get(globalThis, 'AudioContext'); };",
        "export const o = () => { const { get: rget } = Reflect; return rget(globalThis, 'OfflineAudioContext'); };",
        "export const p = () => { const ref = globalThis; const rget = Reflect.get; return rget(ref, 'AudioContext'); };",
        'export const q = () => { { const AudioContext = class {}; void AudioContext; } return new AudioContext(); };',
        'export const r = () => { const AudioContext = globalThis.AudioContext; return AudioContext; };',
        'export { createWebAudioDriver };',
      ].join('\n'),
    });

    const diagnostics = await checkApplicationProject(config);
    for (const line of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19]) {
      assert.ok(
        diagnostics.some(
          (item) =>
            item.startsWith(`src/game/sound-bad.ts:${line} [game-audio]`) &&
            item.includes('defineAudioSource'),
        ),
        `expected game-audio diagnostic on line ${line}, got:\n${diagnostics.join('\n')}`,
      );
    }
  });
});
