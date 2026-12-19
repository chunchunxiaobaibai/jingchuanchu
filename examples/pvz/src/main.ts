import './style.css';
import { runBrowser } from '@xiaobaibaifqy/jingchuanchu-browser';
import { preparePreferredRendererFactory } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/webgpu';
import { loadPvzSprites } from './sprites.js';
import {
  createPvzGame,
  PLANT_CARDS,
  PVZ_CONFIG,
  PVZ_LEVELS,
  type PvzGameController,
  type PvzHudSnapshot,
  type ToolSelection,
} from './pvz-game.js';

const sunEl = document.querySelector<HTMLElement>('#sun-count')!;
const cardTray = document.querySelector<HTMLElement>('#card-tray')!;
const levelSelect = document.querySelector<HTMLSelectElement>('#level-select')!;
const waveEl = document.querySelector<HTMLElement>('#wave-label')!;
const backendEl = document.querySelector<HTMLElement>('#backend-label')!;
const speedBtn = document.querySelector<HTMLButtonElement>('#speed-btn')!;
const pauseBtn = document.querySelector<HTMLButtonElement>('#pause-btn')!;
const restartBtn = document.querySelector<HTMLButtonElement>('#restart-btn')!;
const canvasHost = document.querySelector<HTMLElement>('#canvas-host')!;
const bannerEl = document.querySelector<HTMLElement>('#banner')!;
const bannerTextEl = document.querySelector<HTMLElement>('#banner-text')!;
const bannerNextBtn = document.querySelector<HTMLButtonElement>('#banner-next-btn')!;
const bannerRetryBtn = document.querySelector<HTMLButtonElement>('#banner-retry-btn')!;

let currentLevelId = 1;
let latestLaunchToken = 0;
let activeLaunchAbort: AbortController | undefined;
let activeGame: PvzGameController | undefined;
let cleanupSession: (() => void) | undefined;

for (const lvl of PVZ_LEVELS) {
  const opt = document.createElement('option');
  opt.value = String(lvl.id);
  opt.textContent = lvl.name;
  levelSelect.appendChild(opt);
}

const cardButtons = new Map<
  string,
  { btn: HTMLButtonElement; cdEl: HTMLSpanElement }
>();

function initCardTray() {
  cardTray.innerHTML = '';
  cardButtons.clear();
  for (const card of PLANT_CARDS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'plant-card';
    const nameEl = document.createElement('span');
    nameEl.className = 'name';
    nameEl.textContent = card.label;
    const costEl = document.createElement('span');
    costEl.className = 'cost';
    costEl.textContent = `☀ ${card.cost}`;
    const cdEl = document.createElement('span');
    cdEl.className = 'cd';
    cdEl.style.display = 'none';
    btn.append(nameEl, costEl, cdEl);
    btn.addEventListener('click', () => activeGame?.selectTool(card.kind));
    cardTray.appendChild(btn);
    cardButtons.set(card.kind, { btn, cdEl });
  }

  const shovelBtn = document.createElement('button');
  shovelBtn.type = 'button';
  shovelBtn.className = 'plant-card';
  shovelBtn.innerHTML = `<span class="name">铲子</span><span class="cost">移除植物</span>`;
  const shovelCd = document.createElement('span');
  shovelCd.className = 'cd';
  shovelCd.style.display = 'none';
  shovelBtn.appendChild(shovelCd);
  shovelBtn.addEventListener('click', () => activeGame?.selectTool('shovel'));
  cardTray.appendChild(shovelBtn);
  cardButtons.set('shovel', { btn: shovelBtn, cdEl: shovelCd });
}

initCardTray();

function renderHud(hud: PvzHudSnapshot) {
  sunEl.textContent = String(hud.sun);
  levelSelect.value = String(hud.levelId);
  waveEl.textContent = `波次 ${hud.wave} / ${hud.totalWaves} · 剩余 ${hud.remainingZombies}`;
  speedBtn.textContent = `${hud.timeScale}× 速度`;
  pauseBtn.textContent = hud.paused ? '继续' : '暂停';

  for (const card of PLANT_CARDS) {
    const entry = cardButtons.get(card.kind);
    if (!entry) continue;
    const cd = hud.cooldowns[card.kind];
    const noSun = hud.sun < card.cost;
    const cooling = cd > 0;
    entry.btn.disabled = hud.status !== 'playing' || noSun || cooling;
    entry.btn.classList.toggle('selected', hud.selected === card.kind);
    entry.btn.classList.toggle('no-sun', noSun && !cooling);
    entry.btn.classList.toggle('cooling', cooling);
    entry.cdEl.style.display = cooling ? 'flex' : 'none';
    if (cooling) entry.cdEl.textContent = `${cd.toFixed(1)}s`;
  }

  const shovel = cardButtons.get('shovel');
  if (shovel) {
    shovel.btn.disabled = hud.status !== 'playing';
    shovel.btn.classList.toggle('selected', hud.selected === 'shovel');
  }

  if (hud.status === 'won') {
    bannerTextEl.textContent = hud.hasNextLevel
      ? `${hud.levelName} 通关！`
      : '恭喜！全部 3 个关卡已通关！';
    bannerNextBtn.classList.toggle('hidden', !hud.hasNextLevel);
    bannerEl.classList.remove('hidden');
  } else if (hud.status === 'lost') {
    bannerTextEl.textContent = `${hud.levelName} 防线失守！`;
    bannerNextBtn.classList.add('hidden');
    bannerEl.classList.remove('hidden');
  } else {
    bannerEl.classList.add('hidden');
  }
}

async function startSession(levelId: number, launchToken: number, signal: AbortSignal) {
  const requestedLevelId = levelId;
  // 使用 allSettled 保证任一并行加载失败或已过期时，仍能释放另一路已取得的渲染工厂
  const [spritesResult, preferredResult] = await Promise.allSettled([
    loadPvzSprites(),
    preparePreferredRendererFactory({ textureTtlFrames: 180, signal }),
  ]);

  const preferred = preferredResult.status === 'fulfilled' ? preferredResult.value : undefined;
  if (launchToken !== latestLaunchToken) {
    preferred?.dispose();
    return;
  }

  if (spritesResult.status === 'rejected') {
    preferred?.dispose();
    throw spritesResult.reason;
  }
  if (preferredResult.status === 'rejected' || !preferred) {
    throw preferredResult.status === 'rejected'
      ? preferredResult.reason
      : new Error('Renderer factory unavailable');
  }

  const sprites = spritesResult.value;
  let renderer: ReturnType<typeof preferred.createRenderer> | undefined;
  let game: PvzGameController | undefined;
  let stopBrowser: (() => void) | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let listenersAttached = false;
  let disposed = false;

  const onPointerMove = (event: PointerEvent) => {
    if (!renderer || !game) return;
    const pt = renderer.toPoint(event.clientX, event.clientY);
    game.setHover(pt.x, pt.y, true);
  };
  const onPointerLeave = () => {
    game?.setHover(0, 0, false);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!renderer || !game) return;
    const pt = renderer.toPoint(event.clientX, event.clientY);
    if (event.button === 2) {
      event.preventDefault();
      game.cancelSelection();
      return;
    }
    if (event.button === 0) {
      game.handlePrimaryClick(pt.x, pt.y);
    }
  };
  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (!game) return;
    const keyMap: Record<string, ToolSelection> = {
      Digit1: 'sunflower',
      Digit2: 'peashooter',
      Digit3: 'snowpea',
      Digit4: 'wallnut',
      Digit5: 'shovel',
    };
    const mappedTool = keyMap[event.code];
    if (mappedTool) {
      game.selectTool(mappedTool);
    } else if (event.code === 'Escape') {
      game.cancelSelection();
    } else if (event.code === 'Space') {
      event.preventDefault();
      game.setPaused(!game.getHud().paused);
    }
  };

  const disposeOwned = () => {
    if (disposed) return;
    disposed = true;
    if (listenersAttached && canvas) {
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('keydown', onKeyDown);
      listenersAttached = false;
    }
    stopBrowser?.();
    stopBrowser = undefined;
    const ownedGame = game;
    game = undefined;
    ownedGame?.dispose();
    if (renderer && 'dispose' in renderer) renderer.dispose();
    renderer = undefined;
    preferred.dispose();
    if (ownedGame && activeGame === ownedGame) {
      activeGame = undefined;
    }
  };

  try {
    backendEl.textContent = `渲染：${preferred.backend.toUpperCase()}`;

    canvas = document.createElement('canvas');
    canvasHost.replaceChildren(canvas);
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    renderer = preferred.createRenderer(canvas, PVZ_CONFIG.width, PVZ_CONFIG.height, pixelRatio);

    game = createPvzGame({
      sprites,
      levelId: requestedLevelId,
      onHudChange: (hud) => {
        if (launchToken === latestLaunchToken) renderHud(hud);
      },
    });

    const activeRenderer = renderer;
    game.engine.addSystem(
      {
        id: 'pvz:render',
        phase: 'render',
        order: 1000,
        update({ world }) {
          activeRenderer.clear('#1d3b27');
          activeRenderer.drawWorld(world);
        },
      },
      game.scope,
    );

    stopBrowser = runBrowser(
      game.engine,
      (error) => {
        console.error('PVZ frame error:', error);
      },
      { scope: game.scope, autoStart: false },
    );

    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('keydown', onKeyDown);
    listenersAttached = true;

    if (launchToken !== latestLaunchToken) {
      disposeOwned();
      return;
    }

    activeGame = game;
    cleanupSession = disposeOwned;
  } catch (error) {
    disposeOwned();
    throw error;
  }
}

const launch = (levelId = currentLevelId) => {
  const launchToken = ++latestLaunchToken;
  currentLevelId = levelId;
  activeLaunchAbort?.abort();
  const launchAbort = new AbortController();
  activeLaunchAbort = launchAbort;

  const previousCleanup = cleanupSession;
  cleanupSession = undefined;
  previousCleanup?.();

  void startSession(levelId, launchToken, launchAbort.signal)
    .catch((error) => {
      if (launchToken !== latestLaunchToken) return;
      console.error('PVZ startup failed:', error);
      backendEl.textContent = '启动失败';
      bannerTextEl.textContent = `启动失败：${error instanceof Error ? error.message : String(error)}`;
      bannerNextBtn.classList.add('hidden');
      bannerEl.classList.remove('hidden');
    })
    .finally(() => {
      if (activeLaunchAbort === launchAbort) {
        activeLaunchAbort = undefined;
      }
    });
};

levelSelect.addEventListener('change', () => {
  const next = Number(levelSelect.value);
  if (Number.isInteger(next)) launch(next);
});
speedBtn.addEventListener('click', () => {
  if (!activeGame) return;
  const current = activeGame.getHud().timeScale;
  activeGame.setTimeScale(current === 1 ? 2 : 1);
});
pauseBtn.addEventListener('click', () => {
  if (!activeGame) return;
  activeGame.setPaused(!activeGame.getHud().paused);
});
restartBtn.addEventListener('click', () => launch(currentLevelId));
bannerRetryBtn.addEventListener('click', () => launch(currentLevelId));
bannerNextBtn.addEventListener('click', () => {
  if (currentLevelId < PVZ_LEVELS.length) launch(currentLevelId + 1);
});

launch(1);
