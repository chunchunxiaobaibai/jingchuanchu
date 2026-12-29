import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Engine } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  SceneManager,
  SceneResources,
  type SceneModule,
} from '@xiaobaibaifqy/jingchuanchu-core/scenes';
import { resource } from '@xiaobaibaifqy/jingchuanchu-ecs';

for (const action of ['switch', 'dispose'] as const)
  test(`scene preparation settles on ${action} even when the loader ignores cancellation`, async () => {
    const engine = new Engine();
    const scenes = new SceneManager(engine);
    let rejectLoad!: (reason: unknown) => void;
    let setups = 0;
    const pending = scenes.switchTo({
      id: 'slow',
      prepare: () =>
        new Promise<void>((_, reject) => {
          rejectLoad = reject;
        }),
      setup() {
        setups++;
      },
    });
    const outcome = pending.then(
      () => 'activated',
      () => 'cancelled',
    );
    try {
      if (action === 'switch') await scenes.switchTo({ id: 'next', setup() {} });
      else scenes.dispose();
      assert.equal(
        await Promise.race([
          outcome,
          new Promise<string>((resolve) => setImmediate(() => resolve('pending'))),
        ]),
        'cancelled',
      );
      // A late failure must remain handled after the transition has already rejected.
      rejectLoad(new Error('late load failure'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.equal(setups, 0);
      assert.equal(scenes.id, action === 'switch' ? 'next' : undefined);
    } finally {
      engine.dispose();
    }
  });

test('scenes own entities and systems, preserve old scenes on failure and dispose superseded preparation', async () => {
  const engine = new Engine(),
    scenes = new SceneManager(engine);
  let ticks = 0,
    cleanups = 0;
  await scenes.switchTo({
    id: 'a',
    setup(context) {
      context.create();
      context.scope.own(() => cleanups++);
      context.addSystem({
        id: 'tick',
        update() {
          ticks++;
        },
      });
    },
  });
  engine.start();
  engine.advance(engine.step);
  assert.equal(ticks, 1);
  scenes.pause();
  engine.advance(engine.step);
  assert.equal(ticks, 1);
  scenes.resume();
  await assert.rejects(
    scenes.switchTo({
      id: 'bad',
      setup(context) {
        context.create();
        throw new Error('setup');
      },
    }),
  );
  assert.equal(scenes.id, 'a');
  assert.equal(engine.world.size, 1);
  let release!: () => void;
  const pending = scenes.switchTo({
    id: 'slow',
    prepare: () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    setup(context) {
      context.create();
    },
  });
  await scenes.switchTo({
    id: 'b',
    setup(context) {
      context.create();
    },
  });
  release();
  await assert.rejects(pending);
  assert.equal(scenes.id, 'b');
  assert.equal(engine.world.size, 1);
  assert.equal(cleanups, 1);
  for (let i = 0; i < 20; i++)
    await scenes.switchTo({
      id: String(i),
      setup(context) {
        context.create();
        context.addSystem({ id: 'tick', update() {} });
      },
    });
  assert.equal(engine.world.size, 1);
  assert.equal(engine.getSystems().length, 1);
  engine.dispose();
  assert.equal(engine.world.size, 0);
});

test('SceneResources isolates per-scene state and clears on rollback and switch', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const Level = resource<number>('Level');
  const Flag = resource<string>('Flag');
  let firstResources: SceneResources | undefined;

  await scenes.switchTo({
    id: 'first',
    setup(context) {
      firstResources = context.resources;
      assert.equal(context.hasResource(Level), false);
      context.setResource(Level, 1);
      context.resources.set(Flag, 'ok');
      assert.equal(context.hasResource(Level), true);
      assert.equal(context.getResource(Level), 1);
      assert.equal(context.resources.get(Flag), 'ok');
      assert.equal(context.removeResource(Flag), true);
      assert.equal(context.hasResource(Flag), false);
    },
  });

  assert.equal(firstResources?.get(Level), 1);
  assert.equal(engine.world.hasResource(Level), false);

  await assert.rejects(
    scenes.switchTo({
      id: 'failed',
      setup(context) {
        context.setResource(Level, 99);
        assert.equal(context.getResource(Level), 99);
        throw new Error('rollback');
      },
    }),
    /rollback/,
  );

  assert.equal(scenes.id, 'first');
  assert.equal(firstResources?.get(Level), 1);

  await scenes.switchTo({ id: 'second', setup() {} });
  assert.throws(() => firstResources?.get(Level));
  assert.throws(() => firstResources?.set(Level, 2));
  engine.dispose();
});

test('transition guard blocks reentrancy, flush, shared resource writes and async setup while allowing managed provide', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const Shared = resource<string>('Shared');
  const Service = resource<string>('Service');
  engine.world.setResource(Shared, 'old');
  engine.start();

  await scenes.switchTo({
    id: 'first',
    setup() {},
  });

  assert.equal(engine.transitioning, false);
  let nestedRejection: unknown;

  await assert.rejects(
    scenes.switchTo({
      id: 'guarded',
      async prepare() {
        assert.equal(engine.transitioning, false);
      },
      setup(context) {
        assert.equal(engine.transitioning, true);
        assert.throws(
          () => engine.advance(engine.step),
          /Cannot advance engine during a scene transition/,
        );
        assert.throws(
          () => engine.world.flush(),
          /Cannot flush deferred commands during a scene transition/,
        );
        assert.throws(
          () => engine.world.setResource(Shared, 'polluted'),
          /Cannot mutate shared World resource during scene transition: Shared/,
        );
        assert.throws(
          () => engine.world.removeResource(Shared),
          /Cannot mutate shared World resource during scene transition: Shared/,
        );
        // 同步嵌套切换会被立即拒绝，且不取消外层事务。
        void scenes.switchTo({ id: 'nested', setup() {} }).catch((error) => {
          nestedRejection = error;
        });
        assert.equal(context.signal.aborted, false);
        // 受管 Engine.provide() 仍可正常写入并随安装失败回滚。
        assert.throws(() =>
          engine.install([
            {
              id: 'managed-mod',
              setup(target, scope) {
                target.provide(Service, 'temp', scope);
                throw new Error('mod failed');
              },
            },
          ]),
        );
        assert.equal(engine.world.hasResource(Service), false);
        throw new Error('outer setup failed');
      },
    }),
    /outer setup failed/,
  );

  assert.match(String(nestedRejection), /Cannot switch scenes during a scene transition/);
  assert.equal(engine.transitioning, false);
  assert.equal(scenes.id, 'first');
  assert.equal(engine.world.getResource(Shared), 'old');

  // 禁止 async setup / 返回 thenable。
  await assert.rejects(
    scenes.switchTo({
      id: 'async-setup',
      setup: (() => Promise.resolve()) as unknown as () => void,
    }),
    /Scene setup must be synchronous/,
  );
  assert.equal(engine.transitioning, false);
  assert.equal(scenes.id, 'first');

  // 事务完成后 engine.advance() 和 world.setResource() 恢复正常。
  engine.advance(engine.step);
  engine.world.setResource(Shared, 'updated');
  assert.equal(engine.world.getResource(Shared), 'updated');
  engine.dispose();
});

test('onCommit runs after transition guard exits, skips on failure, and isolates errors', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const Active = resource<string>('Active');
  const events: string[] = [];

  // setup 校验失败（系统依赖环）时不执行 onCommit。
  await assert.rejects(
    scenes.switchTo({
      id: 'cycle',
      setup(context) {
        context.onCommit(() => events.push('should-not-run'));
        context.addSystem({ id: 'a', after: ['b'], update() {} });
        context.addSystem({ id: 'b', after: ['a'], update() {} });
      },
    }),
    /System dependency cycle/,
  );
  assert.equal(events.length, 0);

  // 成功后先释放旧场景，再退出事务守卫执行 onCommit，允许写入共享资源。
  await scenes.switchTo({
    id: 'old',
    setup(context) {
      context.scope.own(() => {
        assert.equal(engine.transitioning, true);
        events.push('old-disposed');
      });
    },
  });

  await scenes.switchTo({
    id: 'new',
    setup(context) {
      context.onCommit(() => {
        assert.equal(engine.transitioning, false);
        engine.world.setResource(Active, 'committed');
        events.push('commit-1');
        assert.throws(
          () => context.onCommit(() => {}),
          /Cannot register onCommit callback after scene transition has committed/,
        );
      });
      context.onCommit(() => {
        events.push('commit-2');
      });
    },
  });
  assert.deepEqual(events, ['old-disposed', 'commit-1', 'commit-2']);
  assert.equal(engine.world.getResource(Active), 'committed');

  // 旧场景清理失败与 onCommit 失败会被聚合，但仍保留已提交新场景并继续运行后续 onCommit。
  const oldError = new Error('old cleanup boom');
  const commitError = new Error('commit boom');
  const postEvents: string[] = [];
  await scenes.switchTo({
    id: 'throwing-old',
    setup(context) {
      context.scope.own(() => {
        throw oldError;
      });
    },
  });

  await assert.rejects(
    scenes.switchTo({
      id: 'committed-next',
      setup(context) {
        context.onCommit(() => {
          postEvents.push('first');
          throw commitError;
        });
        context.onCommit(() => {
          postEvents.push('second');
        });
      },
    }),
    (error: unknown) =>
      error instanceof AggregateError &&
      error.errors.length === 2 &&
      error.errors[0] instanceof AggregateError &&
      error.errors[0].errors[0] === oldError &&
      error.errors[1] === commitError,
  );
  assert.equal(scenes.id, 'committed-next');
  assert.deepEqual(postEvents, ['first', 'second']);
  engine.dispose();
});

test('SceneContext.install orders dependencies, rejects invalid installs, and rolls back caught failures atomically', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const events: string[] = [];

  engine.install([{ id: 'global-dep', setup() {} }]);

  const depA: SceneModule = {
    id: 'a',
    dependencies: ['global-dep'],
    setupScene(context) {
      events.push('setup-a');
      context.addSystem({
        id: 'sys-a',
        update() {
          events.push('tick-a');
        },
      });
      context.onCommit(() => events.push('commit-a'));
      context.scope.own(() => events.push('dispose-a'));
    },
  };
  const depB: SceneModule = {
    id: 'b',
    dependencies: ['a'],
    setupScene(context) {
      events.push('setup-b');
      context.addSystem({
        id: 'sys-b',
        after: ['sys-a'],
        update() {
          events.push('tick-b');
        },
      });
    },
  };
  let capturedInstall: ((modules: readonly SceneModule[]) => void) | undefined;

  await scenes.switchTo({
    id: 'install-ok',
    setup(context) {
      capturedInstall = context.install;
      // 传入逆序依赖，仍应先装 a 再装 b。
      context.install([depB, depA]);

      // 验证重复安装、同批重复、循环依赖、缺失依赖、重入与异步 setupScene。
      assert.throws(() => context.install([depA]), /Scene module already installed: a/);
      assert.throws(
        () =>
          context.install([
            { id: 'dup', setupScene() {} },
            { id: 'dup', setupScene() {} },
          ]),
        /Duplicate module ID: dup/,
      );
      assert.throws(
        () =>
          context.install([
            { id: 'c1', dependencies: ['c2'], setupScene() {} },
            { id: 'c2', dependencies: ['c1'], setupScene() {} },
          ]),
        /Module dependency cycle/,
      );
      assert.throws(
        () => context.install([{ id: 'orphan', dependencies: ['missing'], setupScene() {} }]),
        /Missing module: missing/,
      );
      assert.throws(
        () =>
          context.install([
            {
              id: 'reenter',
              setupScene(inner) {
                inner.install([{ id: 'nested', setupScene() {} }]);
              },
            },
          ]),
        /Scene module installation is already in progress/,
      );
      assert.throws(
        () =>
          context.install([
            {
              id: 'async-mod',
              setupScene: (() => Promise.resolve()) as unknown as SceneModule['setupScene'],
            },
          ]),
        /Scene module setup must be synchronous: async-mod/,
      );

      // 被 catch 的失败批次应回滚首个模块已注册的实体、系统、scope 与 onCommit。
      assert.throws(
        () =>
          context.install([
            {
              id: 'rollback-a',
              setupScene(inner) {
                inner.create();
                inner.addSystem({ id: 'ghost', update() {} });
                inner.onCommit(() => events.push('should-not-commit'));
                inner.scope.own(() => events.push('rollback-a-disposed'));
              },
            },
            {
              id: 'rollback-b',
              dependencies: ['rollback-a'],
              setupScene() {
                throw new Error('batch boom');
              },
            },
          ]),
        /batch boom/,
      );
      assert.equal(engine.world.size, 0);
      assert.deepEqual(
        engine.getSystems().map((system) => system.id),
        [`scene:${scenes.managerId}:1:install-ok:sys-a`, `scene:${scenes.managerId}:1:install-ok:sys-b`],
      );
      // 回滚后可重试同名模块。
      context.install([{ id: 'rollback-a', setupScene() {} }]);
    },
  });

  assert.deepEqual(events, ['setup-a', 'setup-b', 'rollback-a-disposed', 'commit-a']);
  assert.throws(
    () => capturedInstall?.([{ id: 'late', setupScene() {} }]),
    /Cannot install scene modules after scene transition has committed/,
  );

  engine.start();
  engine.advance(engine.step);
  assert.deepEqual(events.slice(-2), ['tick-a', 'tick-b']);
  engine.dispose();
});

test('SceneManager assigns unique managerIds and isolates restarted and concurrent scenes', async () => {
  const engine = new Engine();
  const first = new SceneManager(engine);
  const second = new SceneManager(engine);
  const calls: string[] = [];

  const sceneDef = (label: string) => ({
    id: 'stage',
    setup(context: Parameters<Parameters<SceneManager['switchTo']>[0]['setup']>[0]) {
      context.install([
        {
          id: 'mod',
          setupScene(inner) {
            inner.addSystem({
              id: 'tick',
              update() {
                calls.push(label);
              },
            });
          },
        },
      ]);
    },
  });

  await first.switchTo(sceneDef('m1-g1'));
  await second.switchTo(sceneDef('m2-g1'));
  await first.switchTo(sceneDef('m1-g2'));

  assert.deepEqual(
    engine.getSystems().map((system) => system.id),
    [
      `scene:${second.managerId}:1:stage:tick`,
      `scene:${first.managerId}:2:stage:tick`,
    ],
  );
  engine.start();
  engine.advance(engine.step);
  assert.deepEqual(calls, ['m2-g1', 'm1-g2']);
  engine.dispose();
});

test('failed candidate setup and module batch cannot leak unguarded world.defer commands into old scene flush', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const Shared = resource<string>('Shared');
  const calls: string[] = [];
  engine.world.setResource(Shared, 'old-scene-value');

  await scenes.switchTo({
    id: 'old',
    setup() {
      engine.world.defer(() => calls.push('old-committed-defer'));
    },
  });

  // 候选场景 setup 期间调用无 guard 的 world.defer() 后抛错，绝不能在旧场景 flush 时执行。
  await assert.rejects(
    scenes.switchTo({
      id: 'bad-candidate',
      setup() {
        engine.world.defer((world) => {
          calls.push('polluted-from-failed-candidate');
          world.setResource(Shared, 'corrupted');
        });
        throw new Error('candidate setup boom');
      },
    }),
    /candidate setup boom/,
  );

  assert.equal(scenes.id, 'old');
  engine.world.flush();
  assert.equal(engine.world.getResource(Shared), 'old-scene-value');
  assert.deepEqual(calls, ['old-committed-defer']);

  // 被 catch 的失败模块批次内调用的 world.defer() 也必须回滚，不影响同场景合法 defer。
  await scenes.switchTo({
    id: 'next',
    setup(context) {
      assert.throws(
        () =>
          context.install([
            {
              id: 'defer-a',
              setupScene() {
                engine.world.defer(() => calls.push('leaked-from-failed-module'));
              },
            },
            {
              id: 'defer-b',
              dependencies: ['defer-a'],
              setupScene() {
                throw new Error('module defer boom');
              },
            },
          ]),
        /module defer boom/,
      );
      engine.world.defer(() => calls.push('next-committed-defer'));
    },
  });

  engine.world.flush();
  assert.deepEqual(calls, ['old-committed-defer', 'next-committed-defer']);
  engine.dispose();
});

test('SceneModule batch rollback restores added, overwritten, removed, and cleared SceneResources', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const Existing = resource<string>('Existing');
  const Removable = resource<number>('Removable');
  const UndefinedExisting = resource<string | undefined>('UndefinedExisting');
  const Added = resource<string>('Added');
  const Direct = resource<string>('Direct');

  await scenes.switchTo({
    id: 'resource-rollback',
    setup(context) {
      context.setResource(Existing, 'original');
      context.setResource(Removable, 42);
      context.setResource(UndefinedExisting, undefined);

      // 批次 1：新增、覆盖（含二次覆盖）、删除，最终失败回滚。
      assert.throws(
        () =>
          context.install([
            {
              id: 'mutator-a',
              setupScene(inner) {
                inner.setResource(Added, 'temp');
                inner.setResource(Existing, 'override-1');
                inner.resources.set(Existing, 'override-2');
                inner.resources.set(Direct, 'direct-temp');
                inner.removeResource(Removable);
                inner.setResource(UndefinedExisting, 'filled');
              },
            },
            {
              id: 'mutator-b',
              dependencies: ['mutator-a'],
              setupScene() {
                throw new Error('resource batch boom');
              },
            },
          ]),
        /resource batch boom/,
      );

      assert.equal(context.getResource(Existing), 'original');
      assert.equal(context.getResource(Removable), 42);
      assert.equal(context.hasResource(UndefinedExisting), true);
      assert.equal(context.getResource(UndefinedExisting), undefined);
      assert.equal(context.hasResource(Added), false);
      assert.equal(context.hasResource(Direct), false);

      // 批次 2：调用 resources.clear() 后失败也应恢复原状。
      assert.throws(
        () =>
          context.install([
            {
              id: 'clear-a',
              setupScene(inner) {
                inner.resources.clear();
                inner.setResource(Added, 'after-clear');
                throw new Error('clear boom');
              },
            },
          ]),
        /clear boom/,
      );

      assert.equal(context.getResource(Existing), 'original');
      assert.equal(context.getResource(Removable), 42);
      assert.equal(context.hasResource(UndefinedExisting), true);
      assert.equal(context.hasResource(Added), false);
    },
  });

  engine.dispose();
});

test('SceneContext delegates entity ownership to EntityGroup and supports adopt with module rollback', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const externalGroup = engine.world.createGroup();
  const ownedByOtherGroup = externalGroup.create();
  const deadEntity = engine.world.create();
  engine.world.destroy(deadEntity);

  let sceneCreated!: ReturnType<typeof engine.world.create>;
  let sceneAdopted!: ReturnType<typeof engine.world.create>;
  let moduleAdopted!: ReturnType<typeof engine.world.create>;
  let rolledBackCreated!: ReturnType<typeof engine.world.create>;
  let rolledBackAdopted!: ReturnType<typeof engine.world.create>;

  await scenes.switchTo({
    id: 'entity-group-scene',
    setup(context) {
      sceneCreated = context.create();
      const factoryEntity = engine.world.create();
      sceneAdopted = context.adopt(factoryEntity);
      // 同组重复 adopt 幂等。
      assert.equal(context.adopt(factoryEntity), sceneAdopted);
      // 拒绝已归属其他 EntityGroup 或已销毁实体。
      assert.throws(
        () => context.adopt(ownedByOtherGroup),
        /Entity already belongs to another EntityGroup/,
      );
      assert.throws(() => context.adopt(deadEntity), /Stale or destroyed entity/);

      // 失败模块批次中 create 与 adopt 的实体统一回滚销毁，且不影响场景既有实体。
      assert.throws(
        () =>
          context.install([
            {
              id: 'spawn-a',
              setupScene(inner) {
                rolledBackCreated = inner.create();
                rolledBackAdopted = inner.adopt(engine.world.create());
                // 模块拥有独立 EntityGroup，不能重复接管场景主组实体。
                assert.throws(
                  () => inner.adopt(sceneCreated),
                  /Entity already belongs to another EntityGroup/,
                );
              },
            },
            {
              id: 'spawn-b',
              dependencies: ['spawn-a'],
              setupScene() {
                throw new Error('spawn failed');
              },
            },
          ]),
        /spawn failed/,
      );

      assert.equal(engine.world.isAlive(rolledBackCreated), false);
      assert.equal(engine.world.isAlive(rolledBackAdopted), false);
      assert.equal(engine.world.isAlive(sceneCreated), true);
      assert.equal(engine.world.isAlive(sceneAdopted), true);

      // 成功安装的模块接管实体在场景退出时一并销毁。
      context.install([
        {
          id: 'spawn-ok',
          setupScene(inner) {
            moduleAdopted = inner.adopt(engine.world.create());
          },
        },
      ]);
    },
  });

  assert.equal(engine.world.isAlive(sceneCreated), true);
  assert.equal(engine.world.isAlive(sceneAdopted), true);
  assert.equal(engine.world.isAlive(moduleAdopted), true);
  assert.equal(engine.world.isAlive(ownedByOtherGroup), true);

  // 切换场景时销毁旧场景及模块接管的全部实体，不影响外部独立 EntityGroup。
  await scenes.switchTo({ id: 'empty', setup() {} });
  assert.equal(engine.world.isAlive(sceneCreated), false);
  assert.equal(engine.world.isAlive(sceneAdopted), false);
  assert.equal(engine.world.isAlive(moduleAdopted), false);
  assert.equal(engine.world.isAlive(ownedByOtherGroup), true);

  externalGroup.dispose();
  engine.dispose();
});

test('rollback cleanup callbacks cannot leak world.defer mutations into shared World', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const Shared = resource<string>('Shared');
  engine.world.setResource(Shared, 'clean');

  await scenes.switchTo({ id: 'old', setup() {} });

  // 候选场景 setup 失败后触发的 scope.own 清理回调中调用 world.defer()，必须随事务丢弃。
  await assert.rejects(
    scenes.switchTo({
      id: 'bad-candidate-cleanup',
      setup(context) {
        context.scope.own(() => {
          engine.world.defer((world) => {
            world.setResource(Shared, 'polluted-by-candidate-cleanup');
          });
        });
        throw new Error('candidate failed');
      },
    }),
    /candidate failed/,
  );

  assert.equal(scenes.id, 'old');
  engine.world.flush();
  assert.equal(engine.world.getResource(Shared), 'clean');

  // 失败模块批次的 scope.own 清理回调中调用 world.defer()，无论被 catch 还是继续冒泡，均不得污染共享 World。
  await assert.rejects(
    scenes.switchTo({
      id: 'bad-module-cleanup',
      setup(context) {
        assert.throws(
          () =>
            context.install([
              {
                id: 'mod-a',
                setupScene(inner) {
                  inner.scope.own(() => {
                    engine.world.defer((world) => {
                      world.setResource(Shared, 'polluted-by-caught-module-cleanup');
                    });
                  });
                },
              },
              {
                id: 'mod-b',
                dependencies: ['mod-a'],
                setupScene() {
                  throw new Error('caught module batch failed');
                },
              },
            ]),
          /caught module batch failed/,
        );

        context.install([
          {
            id: 'mod-c',
            setupScene(inner) {
              inner.scope.own(() => {
                engine.world.defer((world) => {
                  world.setResource(Shared, 'polluted-by-uncaught-module-cleanup');
                });
              });
            },
          },
          {
            id: 'mod-d',
            dependencies: ['mod-c'],
            setupScene() {
              throw new Error('uncaught module batch failed');
            },
          },
        ]);
      },
    }),
    /uncaught module batch failed/,
  );

  assert.equal(scenes.id, 'old');
  engine.world.flush();
  assert.equal(engine.world.getResource(Shared), 'clean');

  // 被 catch 的失败模块批次清理回调中的 world.defer() 也不得在同场景成功提交后污染共享 World。
  await scenes.switchTo({
    id: 'committed-after-caught-module-cleanup',
    setup(context) {
      assert.throws(
        () =>
          context.install([
            {
              id: 'mod-x',
              setupScene(inner) {
                inner.scope.own(() => {
                  engine.world.defer((world) => {
                    world.setResource(Shared, 'polluted-after-commit');
                  });
                });
              },
            },
            {
              id: 'mod-y',
              dependencies: ['mod-x'],
              setupScene() {
                throw new Error('caught before commit');
              },
            },
          ]),
        /caught before commit/,
      );
    },
  });

  engine.world.flush();
  assert.equal(engine.world.getResource(Shared), 'clean');
  engine.dispose();
});

test('SceneModule cleanup callbacks cannot bypass SceneResources rollback journal', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const Existing = resource<string>('Existing');
  const Ghost = resource<string>('Ghost');

  await scenes.switchTo({
    id: 'cleanup-journal',
    setup(context) {
      context.setResource(Existing, 'original');

      assert.throws(
        () =>
          context.install([
            {
              id: 'ghost-writer',
              setupScene(inner) {
                inner.scope.own(() => {
                  inner.setResource(Ghost, 'ghost');
                  inner.setResource(Existing, 'corrupted-in-cleanup');
                });
              },
            },
            {
              id: 'failing-peer',
              dependencies: ['ghost-writer'],
              setupScene() {
                throw new Error('module batch boom');
              },
            },
          ]),
        /module batch boom/,
      );

      assert.equal(context.hasResource(Ghost), false);
      assert.equal(context.getResource(Existing), 'original');
    },
  });

  engine.dispose();
});

test('SceneManager.switchTo allows previous scene cleanup to remove shared World resources before next onCommit', async () => {
  const engine = new Engine();
  const scenes = new SceneManager(engine);
  const ActiveCamera = resource<{ readonly id: string }>('ActiveCamera');
  const order: string[] = [];

  await scenes.switchTo({
    id: 'scene-a',
    setup(context) {
      context.onCommit(() => {
        order.push('a:commit');
        engine.world.setResource(ActiveCamera, { id: 'cam-a' });
      });
      context.scope.own(() => {
        order.push('a:dispose');
        engine.world.removeResource(ActiveCamera);
      });
    },
  });
  assert.deepEqual(engine.world.getResource(ActiveCamera), { id: 'cam-a' });

  await scenes.switchTo({
    id: 'scene-b',
    setup(context) {
      context.onCommit(() => {
        order.push('b:commit');
        engine.world.setResource(ActiveCamera, { id: 'cam-b' });
      });
      context.scope.own(() => {
        order.push('b:dispose');
        engine.world.removeResource(ActiveCamera);
      });
    },
  });
  assert.deepEqual(engine.world.getResource(ActiveCamera), { id: 'cam-b' });
  assert.deepEqual(order, ['a:commit', 'a:dispose', 'b:commit']);

  // 切换到无相机场景时，旧相机应被干净移除而不残留。
  await scenes.switchTo({
    id: 'scene-no-camera',
    setup() {},
  });
  assert.equal(engine.world.hasResource(ActiveCamera), false);
  assert.deepEqual(order, ['a:commit', 'a:dispose', 'b:commit', 'b:dispose']);

  engine.dispose();
});
