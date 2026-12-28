import { Scope } from '@xiaobaibaifqy/jingchuanchu-core';
import { bindPointerLock } from '@xiaobaibaifqy/jingchuanchu-input/pointer-lock';
import { prepareWebGPU3DRendererFactory } from '@xiaobaibaifqy/jingchuanchu-renderer-3d';
import { SynthAudio } from './audio.js';
import {
  LEVEL_SUMMARIES,
  StarlightGame,
  type GamePhase,
  type HudState,
  type ScreenMarker,
  type ScreenPopup,
} from './game.js';

const LOGICAL_WIDTH = 1280;
const LOGICAL_HEIGHT = 720;

/** 生成离屏径向辉光贴图，供 `Billboard3D`（加色混合）共享使用。 */
function createRadialGlowTexture(): HTMLCanvasElement {
  const size = 128;
  const texCanvas = document.createElement('canvas');
  texCanvas.width = size;
  texCanvas.height = size;
  const ctx = texCanvas.getContext('2d');
  if (ctx) {
    const half = size * 0.5;
    const grad = ctx.createRadialGradient(half, half, 2, half, half, half);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.28, 'rgba(255, 255, 255, 0.78)');
    grad.addColorStop(0.62, 'rgba(255, 255, 255, 0.24)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return texCanvas;
}

function requireEl<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el as T;
}

interface MarkerDomEntry {
  readonly root: HTMLDivElement;
  readonly label: HTMLDivElement;
  readonly track: HTMLDivElement;
  readonly fill: HTMLDivElement;
}

async function main(): Promise<void> {
  const canvas = requireEl<HTMLCanvasElement>('canvas');
  const overlay = requireEl<HTMLDivElement>('overlay');
  const crosshair = requireEl<HTMLDivElement>('crosshair');
  const hudTop = requireEl<HTMLElement>('hud-top');
  const hudFooter = requireEl<HTMLDivElement>('hud-footer');
  const hpBarsEl = requireEl<HTMLDivElement>('hp-bars');
  const dashFillEl = requireEl<HTMLDivElement>('dash-fill');
  const jumpPillEl = requireEl<HTMLDivElement>('jump-pill');
  const levelNameEl = requireEl<HTMLSpanElement>('level-name');
  const scorePillEl = requireEl<HTMLSpanElement>('score-pill');
  const comboPillEl = requireEl<HTMLSpanElement>('combo-pill');
  const objectiveTextEl = requireEl<HTMLDivElement>('objective-text');
  const bossBarEl = requireEl<HTMLDivElement>('boss-bar');
  const bossNameEl = requireEl<HTMLSpanElement>('boss-name');
  const bossHpTextEl = requireEl<HTMLSpanElement>('boss-hp-text');
  const bossFillEl = requireEl<HTMLDivElement>('boss-fill');
  const telemetryEl = requireEl<HTMLDivElement>('telemetry');

  const muteBtn = requireEl<HTMLButtonElement>('mute-btn');
  const lockBtn = requireEl<HTMLButtonElement>('lock-btn');
  const pauseBtn = requireEl<HTMLButtonElement>('pause-btn');

  const menuOverlay = requireEl<HTMLElement>('menu-overlay');
  const levelGrid = requireEl<HTMLDivElement>('level-grid');
  const startBtn = requireEl<HTMLButtonElement>('start-btn');
  const menuMuteBtn = requireEl<HTMLButtonElement>('menu-mute-btn');

  const pauseOverlay = requireEl<HTMLElement>('pause-overlay');
  const resumeBtn = requireEl<HTMLButtonElement>('resume-btn');
  const pauseRestartBtn = requireEl<HTMLButtonElement>('pause-restart-btn');
  const pauseMenuBtn = requireEl<HTMLButtonElement>('pause-menu-btn');

  const resultOverlay = requireEl<HTMLElement>('result-overlay');
  const resultEyebrow = requireEl<HTMLDivElement>('result-eyebrow');
  const resultTitle = requireEl<HTMLHeadingElement>('result-title');
  const resultDesc = requireEl<HTMLParagraphElement>('result-desc');
  const resultScore = requireEl<HTMLElement>('result-score');
  const resultHigh = requireEl<HTMLElement>('result-high');
  const resultTime = requireEl<HTMLElement>('result-time');
  const resultPrimaryBtn = requireEl<HTMLButtonElement>('result-primary-btn');
  const resultSecondaryBtn = requireEl<HTMLButtonElement>('result-secondary-btn');
  const resultMenuBtn = requireEl<HTMLButtonElement>('result-menu-btn');

  const errorOverlay = requireEl<HTMLElement>('error-overlay');
  const errorText = requireEl<HTMLParagraphElement>('error-text');

  // 初始化 WebGPU 3D 渲染器工厂
  let factory;
  try {
    factory = await prepareWebGPU3DRendererFactory({ powerPreference: 'high-performance' });
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    errorText.textContent = `无法初始化 WebGPU 3D 设备：${msg}`;
    menuOverlay.classList.add('hidden');
    errorOverlay.classList.remove('hidden');
    return;
  }

  const renderer = factory.create(
    canvas,
    LOGICAL_WIDTH,
    LOGICAL_HEIGHT,
    window.devicePixelRatio || 1,
  );
  const scope = new Scope();
  const audio = new SynthAudio();
  const glowTexture = createRadialGlowTexture();
  const game = new StarlightGame({
    glowImage: glowTexture,
    onSound: (event) => audio.play(event),
  });

  // 预创建 5 格生命条 DOM
  const hpCells: HTMLDivElement[] = [];
  for (let i = 0; i < 5; i++) {
    const cell = document.createElement('div');
    cell.className = 'hp-cell filled';
    hpBarsEl.appendChild(cell);
    hpCells.push(cell);
  }

  // 构建 3 个关卡选择卡片
  let selectedLevel = 0;
  const levelButtons: HTMLButtonElement[] = [];
  for (const summary of LEVEL_SUMMARIES) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `level-card${summary.index === 0 ? ' selected' : ''}`;
    card.setAttribute('role', 'radio');
    card.setAttribute('aria-checked', summary.index === 0 ? 'true' : 'false');

    const sub = document.createElement('span');
    sub.className = 'level-card-sub';
    sub.textContent = summary.subtitle;

    const title = document.createElement('span');
    title.className = 'level-card-name';
    title.textContent = summary.name;

    const desc = document.createElement('span');
    desc.className = 'level-card-desc';
    desc.textContent = summary.description;

    card.append(sub, title, desc);
    const onSelect = (): void => {
      selectedLevel = summary.index;
      levelButtons.forEach((btn, idx) => {
        const active = idx === selectedLevel;
        btn.classList.toggle('selected', active);
        btn.setAttribute('aria-checked', active ? 'true' : 'false');
      });
    };
    card.addEventListener('click', onSelect);
    scope.own(() => card.removeEventListener('click', onSelect));
    levelGrid.appendChild(card);
    levelButtons.push(card);
  }

  // DOM 池：3D->2D 悬浮血条与飘字，避免每帧重复创建销毁节点
  const markerNodes = new Map<string, MarkerDomEntry>();
  const popupNodes = new Map<number, HTMLDivElement>();

  const syncProjectedMarkers = (markers: readonly ScreenMarker[]): void => {
    const seen = new Set<string>();
    for (const m of markers) {
      seen.add(m.id);
      let entry = markerNodes.get(m.id);
      if (!entry) {
        const root = document.createElement('div');
        const label = document.createElement('div');
        label.className = 'marker-label';
        const track = document.createElement('div');
        track.className = 'marker-hp-track';
        const fill = document.createElement('div');
        fill.className = 'marker-hp-fill';
        track.appendChild(fill);
        root.append(label, track);
        overlay.appendChild(root);
        entry = { root, label, track, fill };
        markerNodes.set(m.id, entry);
      }

      entry.root.className = `marker ${m.kind}`;
      entry.root.style.left = `${m.x.toFixed(1)}px`;
      entry.root.style.top = `${m.y.toFixed(1)}px`;
      entry.label.textContent = m.label;

      if (m.hp !== undefined && m.maxHp !== undefined && m.maxHp > 0) {
        entry.track.style.display = 'block';
        const pct = Math.max(0, Math.min(100, (m.hp / m.maxHp) * 100));
        entry.fill.style.width = `${pct.toFixed(1)}%`;
      } else {
        entry.track.style.display = 'none';
      }
    }

    for (const [id, entry] of markerNodes) {
      if (!seen.has(id)) {
        entry.root.remove();
        markerNodes.delete(id);
      }
    }
  };

  const syncProjectedPopups = (popups: readonly ScreenPopup[]): void => {
    const seen = new Set<number>();
    for (const p of popups) {
      seen.add(p.id);
      let el = popupNodes.get(p.id);
      if (!el) {
        el = document.createElement('div');
        el.className = 'popup';
        overlay.appendChild(el);
        popupNodes.set(p.id, el);
      }
      el.textContent = p.text;
      el.style.color = p.color;
      el.style.left = `${p.x.toFixed(1)}px`;
      el.style.top = `${p.y.toFixed(1)}px`;
      el.style.opacity = p.alpha.toFixed(3);
      el.style.transform = `translate(-50%, -50%) scale(${p.scale.toFixed(3)})`;
    }

    for (const [id, el] of popupNodes) {
      if (!seen.has(id)) {
        el.remove();
        popupNodes.delete(id);
      }
    }
  };

  // Pointer Lock + 非锁定拖拽轨道控制共存
  let pendingYawDelta = 0;
  let pendingPitchDelta = 0;
  let pendingZoomDelta = 0;

  let dragging = false;
  let dragPointerId = -1;
  let downX = 0;
  let downY = 0;
  let lastX = 0;
  let lastY = 0;
  let dragMoved = 0;
  let crosshairPulseTimer = 0;

  const updateLockUI = (locked: boolean): void => {
    lockBtn.textContent = locked ? '退出锁定 (ESC)' : '锁定视角';
    lockBtn.classList.toggle('active', locked);
    canvas.classList.toggle('locked', locked);
    crosshair.classList.toggle('active', locked);
  };

  const pointerLock = bindPointerLock(
    canvas,
    {
      onLockChange(locked) {
        if (locked) {
          dragging = false;
          canvas.classList.remove('dragging');
        }
        updateLockUI(locked);
      },
      onWheel(deltaY) {
        pendingZoomDelta += deltaY * 0.0085;
      },
    },
    scope,
    { sensitivity: 0.0042, preventWheelDefault: true },
  );
  updateLockUI(pointerLock.locked);

  const pulseCrosshair = (): void => {
    crosshair.classList.add('pulse');
    crosshairPulseTimer = 0.09;
  };

  const onPointerDown = (e: PointerEvent): void => {
    audio.unlock();
    if (e.button !== 0) return;

    const currentPhase = game.getHudState(LOGICAL_WIDTH, LOGICAL_HEIGHT).phase;
    if (currentPhase !== 'playing') return;

    if (pointerLock.locked) {
      const res = game.fireAtScreen(
        LOGICAL_WIDTH * 0.5,
        LOGICAL_HEIGHT * 0.5,
        LOGICAL_WIDTH,
        LOGICAL_HEIGHT,
      );
      if (res.fired) pulseCrosshair();
      return;
    }

    dragging = true;
    dragPointerId = e.pointerId;
    downX = e.clientX;
    downY = e.clientY;
    lastX = e.clientX;
    lastY = e.clientY;
    dragMoved = 0;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // 忽略不支持指针捕获的合成事件
    }
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (!dragging || pointerLock.locked || e.pointerId !== dragPointerId) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    dragMoved = Math.max(dragMoved, Math.hypot(e.clientX - downX, e.clientY - downY));
    if (dragMoved >= 6) {
      canvas.classList.add('dragging');
    }
    pendingYawDelta += dx * 0.0072;
    pendingPitchDelta += dy * 0.0072;
    lastX = e.clientX;
    lastY = e.clientY;
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (!dragging || e.pointerId !== dragPointerId) return;
    dragging = false;
    canvas.classList.remove('dragging');
    if (dragMoved < 6 && !pointerLock.locked) {
      const pt = renderer.toPoint(e.clientX, e.clientY);
      const res = game.fireAtScreen(pt.x, pt.y, LOGICAL_WIDTH, LOGICAL_HEIGHT);
      if (res.fired) pulseCrosshair();
    }
  };

  const onPointerCancel = (): void => {
    dragging = false;
    canvas.classList.remove('dragging');
  };

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerCancel);
  scope.own(() => {
    canvas.removeEventListener('pointerdown', onPointerDown);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerup', onPointerUp);
    canvas.removeEventListener('pointercancel', onPointerCancel);
  });

  // 键盘输入管理
  const keys = new Set<string>();
  let jumpQueued = false;
  let dashQueued = false;
  let fireQueued = false;

  const onKeyDown = (e: KeyboardEvent): void => {
    audio.unlock();
    if (
      e.code === 'Space' ||
      e.code === 'ArrowUp' ||
      e.code === 'ArrowDown' ||
      e.code === 'ArrowLeft' ||
      e.code === 'ArrowRight'
    ) {
      e.preventDefault();
    }
    if (!e.repeat) {
      if (e.code === 'Space') jumpQueued = true;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') dashQueued = true;
      if (e.code === 'KeyF') fireQueued = true;
      if (e.code === 'KeyP') {
        game.togglePause();
        if (pointerLock.locked) pointerLock.exit();
      }
    }
    keys.add(e.code);
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    keys.delete(e.code);
  };

  const onWindowBlur = (): void => {
    keys.clear();
    jumpQueued = false;
    dashQueued = false;
    fireQueued = false;
    dragging = false;
    canvas.classList.remove('dragging');
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onWindowBlur);
  scope.own(() => {
    window.removeEventListener('keydown', onKeyDown);
    window.removeEventListener('keyup', onKeyUp);
    window.removeEventListener('blur', onWindowBlur);
  });

  // 静音按钮同步
  const updateMuteUI = (): void => {
    const label = audio.isMuted() ? '音效：关' : '音效：开';
    muteBtn.textContent = label;
    menuMuteBtn.textContent = label;
    muteBtn.classList.toggle('active', !audio.isMuted());
  };
  updateMuteUI();

  const onToggleMute = (): void => {
    audio.unlock();
    audio.toggleMute();
    updateMuteUI();
  };

  const clearQueuedInputs = (): void => {
    keys.clear();
    jumpQueued = false;
    dashQueued = false;
    fireQueued = false;
    pendingYawDelta = 0;
    pendingPitchDelta = 0;
    pendingZoomDelta = 0;
  };

  const bindClick = (btn: HTMLButtonElement, fn: () => void): void => {
    btn.addEventListener('click', fn);
    scope.own(() => btn.removeEventListener('click', fn));
  };

  bindClick(muteBtn, onToggleMute);
  bindClick(menuMuteBtn, onToggleMute);

  bindClick(lockBtn, () => {
    audio.unlock();
    if (pointerLock.locked) {
      pointerLock.exit();
    } else {
      pointerLock.request();
    }
  });

  bindClick(pauseBtn, () => {
    audio.unlock();
    game.togglePause();
    if (pointerLock.locked) pointerLock.exit();
  });

  bindClick(startBtn, () => {
    audio.unlock();
    clearQueuedInputs();
    game.startLevel(selectedLevel, { preserveScore: false });
  });

  bindClick(resumeBtn, () => {
    audio.unlock();
    game.togglePause();
  });

  bindClick(pauseRestartBtn, () => {
    audio.unlock();
    clearQueuedInputs();
    game.restart();
  });

  bindClick(pauseMenuBtn, () => {
    audio.unlock();
    clearQueuedInputs();
    if (pointerLock.locked) pointerLock.exit();
    game.returnToMenu();
  });

  bindClick(resultPrimaryBtn, () => {
    audio.unlock();
    clearQueuedInputs();
    const current = game.getHudState(LOGICAL_WIDTH, LOGICAL_HEIGHT);
    if (current.phase === 'level-clear') {
      game.nextLevel();
    } else {
      game.restart();
    }
  });

  bindClick(resultSecondaryBtn, () => {
    audio.unlock();
    clearQueuedInputs();
    game.restart();
  });

  bindClick(resultMenuBtn, () => {
    audio.unlock();
    clearQueuedInputs();
    if (pointerLock.locked) pointerLock.exit();
    game.returnToMenu();
  });

  // 界面状态切换追踪，避免非必要 DOM 抖动
  let lastPhase: GamePhase | null = null;
  const syncOverlaysAndHud = (hud: HudState): void => {
    const inGame = hud.phase !== 'menu';
    hudTop.classList.toggle('hidden', !inGame);
    hudFooter.classList.toggle('hidden', hud.phase !== 'playing');

    if (hud.phase !== lastPhase) {
      lastPhase = hud.phase;
      menuOverlay.classList.toggle('hidden', hud.phase !== 'menu');
      pauseOverlay.classList.toggle('hidden', hud.phase !== 'paused');
      const showResult =
        hud.phase === 'level-clear' || hud.phase === 'victory' || hud.phase === 'gameover';
      resultOverlay.classList.toggle('hidden', !showResult);

      if (showResult) {
        if (pointerLock.locked) pointerLock.exit();
        resultScore.textContent = String(hud.score);
        resultHigh.textContent = String(hud.highScore);
        resultTime.textContent = `${hud.elapsedTime.toFixed(1)}s`;

        if (hud.phase === 'level-clear') {
          resultEyebrow.textContent = 'WARP COMPLETE';
          resultTitle.textContent = `${hud.levelName} · 突破成功！`;
          resultDesc.textContent = '星核收集与哨兵清剿全部完成，准备跃迁至下一星区。';
          resultPrimaryBtn.textContent = '进入下一关';
          resultSecondaryBtn.classList.remove('hidden');
          resultSecondaryBtn.textContent = '重玩本关';
        } else if (hud.phase === 'victory') {
          resultEyebrow.textContent = 'MISSION ACCOMPLISHED';
          resultTitle.textContent = '星核终局 · 全关卡通关！';
          resultDesc.textContent = '你成功击破了 3D GLB 守护核心 Boss，完成全部星轨突围任务！';
          resultPrimaryBtn.textContent = '重新挑战';
          resultSecondaryBtn.classList.add('hidden');
        } else {
          resultEyebrow.textContent = 'SIGNAL LOST';
          resultTitle.textContent = '护盾耗尽 · 突围失败';
          resultDesc.textContent = '善用空格二段跳与 Shift 无敌冲刺躲避弹幕，再试一次！';
          resultPrimaryBtn.textContent = '重新挑战';
          resultSecondaryBtn.classList.add('hidden');
        }
      }
    }

    // 同步生命值条
    const isDanger = hud.hp <= 1;
    for (let i = 0; i < hpCells.length; i++) {
      const cell = hpCells[i]!;
      const filled = i < hud.hp;
      cell.classList.toggle('filled', filled && !isDanger);
      cell.classList.toggle('danger', filled && isDanger);
    }

    // 冲刺冷却与二段跳
    const dashReadyPct = Math.round((1 - hud.dashCooldownRatio) * 100);
    dashFillEl.style.width = `${dashReadyPct}%`;
    jumpPillEl.textContent = `二段跳：${hud.jumpsRemaining}/2`;

    // 关卡目标、分数与连击
    levelNameEl.textContent = hud.levelName;
    scorePillEl.textContent = `SCORE ${hud.score}`;
    if (hud.combo >= 2) {
      comboPillEl.classList.remove('hidden');
      comboPillEl.textContent = `×${hud.combo} COMBO`;
    } else {
      comboPillEl.classList.add('hidden');
    }
    objectiveTextEl.textContent = hud.objectiveText;

    // Boss 顶部血条
    if (hud.bossActive && hud.bossMaxHp > 0) {
      bossBarEl.classList.remove('hidden');
      bossNameEl.textContent =
        hud.bossPhase === 2 ? `${hud.bossName} [过载]` : hud.bossName;
      bossHpTextEl.textContent = `${hud.bossHp} / ${hud.bossMaxHp}`;
      bossFillEl.style.width = `${Math.max(0, (hud.bossHp / hud.bossMaxHp) * 100).toFixed(1)}%`;
    } else {
      bossBarEl.classList.add('hidden');
    }

    telemetryEl.textContent = `WebGPU 3D · DC ${renderer.lastDrawCalls} · 实体 ${hud.entityCount}`;
  };

  // 主循环
  let rafId = 0;
  let prevTime = performance.now();
  let disposed = false;

  const loop = (now: number): void => {
    if (disposed) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - prevTime) / 1000));
    prevTime = now;

    if (crosshairPulseTimer > 0) {
      crosshairPulseTimer -= dt;
      if (crosshairPulseTimer <= 0) {
        crosshair.classList.remove('pulse');
      }
    }

    let yawDelta = pendingYawDelta;
    let pitchDelta = pendingPitchDelta;
    const zoomDelta = pendingZoomDelta;
    pendingYawDelta = 0;
    pendingPitchDelta = 0;
    pendingZoomDelta = 0;

    if (pointerLock.locked) {
      const delta = pointerLock.consumeDelta();
      yawDelta += delta.dx;
      pitchDelta += delta.dy;
    }

    const forward =
      (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) -
      (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const right =
      (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) -
      (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);

    game.step(dt, {
      forward,
      right,
      jumpPressed: jumpQueued,
      dashPressed: dashQueued,
      firePressed: fireQueued,
      cameraYawDelta: yawDelta,
      cameraPitchDelta: pitchDelta,
      cameraZoomDelta: zoomDelta,
    });
    jumpQueued = false;
    dashQueued = false;
    fireQueued = false;

    renderer.clear(game.skyColor);
    renderer.drawWorld(game.world);

    const rect = canvas.getBoundingClientRect();
    const viewW = rect.width || LOGICAL_WIDTH;
    const viewH = rect.height || LOGICAL_HEIGHT;
    const hud = game.getHudState(viewW, viewH);

    syncOverlaysAndHud(hud);
    if (hud.phase === 'playing' || hud.phase === 'paused') {
      syncProjectedMarkers(hud.markers);
      syncProjectedPopups(hud.popups);
    } else {
      syncProjectedMarkers([]);
      syncProjectedPopups([]);
    }

    rafId = requestAnimationFrame(loop);
  };

  rafId = requestAnimationFrame(loop);

  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(rafId);
    scope.dispose();
    audio.dispose();
    game.dispose();
    renderer.dispose();
    factory.dispose();
  };

  window.addEventListener('beforeunload', cleanup, { once: true });
}

void main();
