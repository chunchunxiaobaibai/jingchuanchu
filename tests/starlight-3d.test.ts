import assert from 'node:assert/strict';
import test from 'node:test';
import { StarlightGame } from '../examples/starlight-3d/src/game.js';

const VIEW_W = 1280;
const VIEW_H = 720;

function steerToward(
  game: StarlightGame,
  targetX: number,
  targetZ: number,
  maxSteps = 450,
  tolerance = 0.85,
): void {
  // 保持 yaw = 0：forward(+1) => -Z, right(+1) => +X
  game.setCameraOrbit(0, 0.34, 10.6);
  for (let i = 0; i < maxSteps; i++) {
    const pos = game.getPlayerPosition();
    const dx = targetX - pos.x;
    const dz = targetZ - pos.z;
    const dist = Math.hypot(dx, dz);
    if (dist <= tolerance) return;

    const inv = 1 / dist;
    game.step(1 / 60, {
      right: dx * inv,
      forward: -dz * inv,
    });
  }
}

test('Level 1 startup, WASD + moveAndSlide3D bounds collision, jump & double-jump', () => {
  const sounds: string[] = [];
  const game = new StarlightGame({ onSound: (ev) => sounds.push(ev) });

  assert.equal(game.getHudState(VIEW_W, VIEW_H).phase, 'menu');

  game.startLevel(0);
  const initialHud = game.getHudState(VIEW_W, VIEW_H);
  assert.equal(initialHud.phase, 'playing');
  assert.equal(initialHud.levelIndex, 0);
  assert.equal(initialHud.coresTarget, 5);
  assert.equal(initialHud.dronesTarget, 3);
  assert.equal(initialHud.gateActive, false);
  assert.ok(initialHud.entityCount >= 90, `expected >= 90 3D entities, got ${initialHud.entityCount}`);

  // 稳定落地
  for (let i = 0; i < 20; i++) game.step(1 / 60);
  assert.equal(game.isPlayerGrounded(), true);
  const startPos = game.getPlayerPosition();

  // WASD 前移（yaw = 0 时 forward=1 向 -Z 移动）
  for (let i = 0; i < 20; i++) {
    game.step(1 / 60, { forward: 1 });
  }
  const afterForward = game.getPlayerPosition();
  assert.ok(afterForward.z < startPos.z - 1.5, 'player should move toward -Z when pressing W');

  // 持续向东（+X）移动，验证 moveAndSlide3D 与竞技场边界墙阻挡（arenaHalf = 13.0）
  for (let i = 0; i < 240; i++) {
    game.step(1 / 60, { right: 1 });
  }
  const atWall = game.getPlayerPosition();
  assert.ok(atWall.x > 8.0 && atWall.x < 13.0, `expected wall clamp inside arena, got x=${atWall.x}`);

  // 跳跃 + 空中二段跳 + 落地恢复二段跳次数
  const groundY = game.getPlayerPosition().y;
  game.step(1 / 60, { jumpPressed: true });
  for (let i = 0; i < 8; i++) game.step(1 / 60);
  const midJumpY = game.getPlayerPosition().y;
  assert.ok(midJumpY > groundY + 0.5, 'first jump should lift player above ground');
  assert.equal(game.isPlayerGrounded(), false);

  game.step(1 / 60, { jumpPressed: true });
  assert.equal(game.getHudState(VIEW_W, VIEW_H).jumpsRemaining, 0);
  for (let i = 0; i < 10; i++) game.step(1 / 60);
  const doubleJumpY = game.getPlayerPosition().y;
  assert.ok(doubleJumpY > midJumpY + 0.4, 'double jump should boost player higher');

  for (let i = 0; i < 120; i++) game.step(1 / 60);
  assert.equal(game.isPlayerGrounded(), true);
  assert.equal(game.getHudState(VIEW_W, VIEW_H).jumpsRemaining, 2);
  assert.ok(sounds.includes('jump') && sounds.includes('double-jump'));

  // 暂停与恢复
  game.togglePause();
  assert.equal(game.getHudState(VIEW_W, VIEW_H).phase, 'paused');
  game.togglePause();
  assert.equal(game.getHudState(VIEW_W, VIEW_H).phase, 'playing');

  game.dispose();
});

test('Shooting drones via fireAtScreen (screenToRay + raycast3D), collecting cores, and clearing Level 1 via GLB Warp Gate', () => {
  const game = new StarlightGame();
  game.startLevel(0);
  for (let i = 0; i < 15; i++) game.step(1 / 60);

  // 1. 使用 fireAtScreen 逐一精准击毁全部 3 架哨兵无人机
  const initialDrones = game.getActiveDrones();
  assert.equal(initialDrones.length, 3);

  for (const initialDrone of initialDrones) {
    let destroyed = false;
    for (let attempt = 0; attempt < 18; attempt++) {
      const current = game.getActiveDrones().find((d) => d.id === initialDrone.id);
      if (!current) {
        destroyed = true;
        break;
      }

      // 调整相机朝向目标无人机并让射界畅通
      const playerPos = game.getPlayerPosition();
      const yawToDrone = Math.atan2(playerPos.x - current.position.x, playerPos.z - current.position.z);
      game.setCameraOrbit(yawToDrone, 0.25, 9.5);

      const projected = game.camera.worldToScreen(current.position, {
        width: VIEW_W,
        height: VIEW_H,
      });
      assert.equal(projected.visible, true, 'target drone should project inside viewport');

      const hpBefore = current.hp;
      const res = game.fireAtScreen(projected.x, projected.y, VIEW_W, VIEW_H);
      assert.equal(res.fired, true);
      if (res.hitKind === 'drone' && res.targetId === current.id) {
        assert.ok((res.damage ?? 0) > 0, 'drone hit should deal positive damage');
        if (res.killed) {
          destroyed = true;
          for (let s = 0; s < 12; s++) game.step(1 / 60);
          break;
        }
        const after = game.getActiveDrones().find((d) => d.id === current.id);
        assert.ok(after && after.hp < hpBefore, 'drone HP should decrease after raycast hit');
      } else if (res.hitKind === 'world') {
        // 射线被掩体柱遮挡时，侧移绕出掩体获取清晰射界
        for (let s = 0; s < 24; s++) {
          game.step(1 / 60, { right: attempt % 2 === 0 ? 1 : -1, forward: 0.4 });
        }
        continue;
      }

      // 等待射击冷却并略微推进世界
      for (let s = 0; s < 12; s++) game.step(1 / 60);
    }
    assert.equal(destroyed, true, `drone #${initialDrone.id} should be destroyed via fireAtScreen`);
  }

  const afterDronesHud = game.getHudState(VIEW_W, VIEW_H);
  assert.equal(afterDronesHud.dronesDestroyed, 3);
  assert.ok(afterDronesHud.score >= 600, `expected score >= 600 after 3 drones, got ${afterDronesHud.score}`);
  assert.equal(afterDronesHud.gateActive, false, 'gate stays locked until all 5 star cores are collected');

  // 2. 收集全部 5 枚星核（部分在跳台上，靠拢后起跳触碰收集）
  let guard = 0;
  while (game.getActiveCores().length > 0 && guard < 25) {
    guard++;
    const core = game.getActiveCores()[0]!;
    steerToward(game, core.position.x, core.position.z, 350, 0.9);
    // 若晶核在较高平台上，触发跳跃/二段跳以触碰收集
    if (game.getActiveCores().some((c) => c.id === core.id)) {
      game.step(1 / 60, { jumpPressed: true });
      for (let i = 0; i < 12; i++) {
        steerToward(game, core.position.x, core.position.z, 1, 0.1);
      }
      if (game.getActiveCores().some((c) => c.id === core.id)) {
        game.step(1 / 60, { jumpPressed: true });
        for (let i = 0; i < 18; i++) {
          steerToward(game, core.position.x, core.position.z, 1, 0.1);
        }
      }
    }
    // 落地稳定
    for (let i = 0; i < 30; i++) game.step(1 / 60);
  }

  const gateReadyHud = game.getHudState(VIEW_W, VIEW_H);
  assert.equal(gateReadyHud.coresCollected, 5, 'all 5 star cores should be collected');
  assert.equal(gateReadyHud.gateActive, true, 'GLB Warp Gate should activate once objectives are met');

  // 3. 移动至 GLB 跃迁门触发第一关过关
  const gatePos = game.getWarpGatePosition();
  assert.ok(gatePos !== null);
  steerToward(game, gatePos.x, gatePos.z, 450, 1.5);
  assert.equal(game.getHudState(VIEW_W, VIEW_H).phase, 'level-clear');

  game.dispose();
});

test('Level 3 GLB Guardian Core Boss fight, worldToScreen HUD projection, victory, gameover, and restart', () => {
  const game = new StarlightGame();
  game.startLevel(2);
  for (let i = 0; i < 15; i++) game.step(1 / 60);

  const initialBoss = game.getBossState();
  assert.ok(initialBoss !== null, 'Level 3 should spawn GLB Guardian Core Boss');
  assert.equal(initialBoss.hp, 200);

  // 验证 Boss 血条通过 Camera3D.worldToScreen 投影到 2D 屏幕坐标
  const bossHud = game.getHudState(VIEW_W, VIEW_H);
  const bossMarker = bossHud.markers.find((m) => m.kind === 'boss');
  assert.ok(bossMarker !== undefined, 'Boss HP marker should be projected to screen');
  assert.ok(bossMarker.x > 0 && bossMarker.x < VIEW_W);
  assert.ok(bossMarker.y > 0 && bossMarker.y < VIEW_H);

  // 持续用 fireAtScreen 瞄准并击败 Boss
  for (let shot = 0; shot < 20; shot++) {
    const boss = game.getBossState();
    if (!boss) break;

    const playerPos = game.getPlayerPosition();
    const yawToBoss = Math.atan2(playerPos.x - boss.position.x, playerPos.z - boss.position.z);
    game.setCameraOrbit(yawToBoss, 0.24, 10.2);

    const projected = game.camera.worldToScreen(boss.position, {
      width: VIEW_W,
      height: VIEW_H,
    });
    assert.equal(projected.visible, true);

    const res = game.fireAtScreen(projected.x, projected.y, VIEW_W, VIEW_H);
    assert.equal(res.fired, true);
    if (res.hitKind === 'boss' && res.killed) {
      break;
    }

    for (let s = 0; s < 12; s++) game.step(1 / 60);
  }

  const victoryHud = game.getHudState(VIEW_W, VIEW_H);
  assert.equal(victoryHud.phase, 'victory', 'defeating Level 3 Boss should trigger victory');
  assert.equal(victoryHud.bossActive, false);
  assert.ok(victoryHud.score >= 1500, 'victory should award boss defeat bonus');

  // 切换到第一关并测试受伤至 0 HP 进入 gameover，以及 restart() 重置
  game.startLevel(0);
  const hpStart = game.getHudState(VIEW_W, VIEW_H).hp;
  assert.equal(hpStart, 5);

  for (let hit = 0; hit < hpStart; hit++) {
    game.applyPlayerDamage(1);
    // 等待无敌帧结束
    for (let s = 0; s < 60; s++) game.step(1 / 60);
  }

  const overHud = game.getHudState(VIEW_W, VIEW_H);
  assert.equal(overHud.hp, 0);
  assert.equal(overHud.phase, 'gameover');

  game.restart();
  const restartedHud = game.getHudState(VIEW_W, VIEW_H);
  assert.equal(restartedHud.phase, 'playing');
  assert.equal(restartedHud.hp, restartedHud.maxHp);
  assert.equal(restartedHud.score, 0);

  game.dispose();
});
