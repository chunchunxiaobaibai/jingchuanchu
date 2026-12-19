import type { SpriteFrame } from '@xiaobaibaifqy/jingchuanchu-renderer-2d/features';

/**
 * Open-source sprite atlas registry for the PVZ example.
 * Uses a single 384x384 PNG atlas packed from Kenney CC0 1.0 assets
 * (`public/assets/kenney-pvz-atlas.png`, license in `public/assets/KENNEY-CC0-LICENSE.txt`).
 * Any key can still be overridden with a standalone URL via `loadPvzSprites(overrides)`.
 */

export type PvzSpriteKey =
  | 'plant.sunflower'
  | 'plant.peashooter'
  | 'plant.snowpea'
  | 'plant.wallnut'
  | 'zombie.normal'
  | 'zombie.conehead'
  | 'projectile.pea'
  | 'projectile.snowpea'
  | 'item.sun';

export interface PvzSpriteRef {
  readonly image: HTMLImageElement;
  readonly frame?: SpriteFrame;
}

export type PvzSpriteOverrides = Partial<Record<PvzSpriteKey, string>>;
export type PvzSpriteBank = Readonly<Record<PvzSpriteKey, PvzSpriteRef>>;

export const DEFAULT_ATLAS_URL = './assets/pvz-hd-atlas.png';

export const DEFAULT_ATLAS_FRAMES: Readonly<Record<PvzSpriteKey, SpriteFrame>> = Object.freeze({
  'plant.sunflower': Object.freeze({ x: 0, y: 0, width: 256, height: 256 }),
  'plant.peashooter': Object.freeze({ x: 256, y: 0, width: 256, height: 256 }),
  'plant.snowpea': Object.freeze({ x: 512, y: 0, width: 256, height: 256 }),
  'plant.wallnut': Object.freeze({ x: 0, y: 256, width: 256, height: 256 }),
  'zombie.normal': Object.freeze({ x: 256, y: 256, width: 256, height: 256 }),
  'zombie.conehead': Object.freeze({ x: 512, y: 256, width: 256, height: 256 }),
  'projectile.pea': Object.freeze({ x: 0, y: 512, width: 256, height: 256 }),
  'projectile.snowpea': Object.freeze({ x: 256, y: 512, width: 256, height: 256 }),
  'item.sun': Object.freeze({ x: 512, y: 512, width: 256, height: 256 }),
});

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      if (typeof img.decode === 'function') {
        void img.decode().then(
          () => resolve(img),
          () => resolve(img),
        );
      } else {
        resolve(img);
      }
    };
    img.onerror = () => reject(new Error(`Failed to load PVZ sprite: ${url}`));
    img.src = url;
  });
}

export async function loadPvzSprites(
  overrides: PvzSpriteOverrides = {},
  atlasUrl = DEFAULT_ATLAS_URL,
): Promise<PvzSpriteBank> {
  const keys = Object.keys(DEFAULT_ATLAS_FRAMES) as PvzSpriteKey[];
  const needsAtlas = keys.some((key) => !overrides[key]);
  const atlasImage = needsAtlas ? await loadImage(atlasUrl) : undefined;

  const entries = await Promise.all(
    keys.map(async (key) => {
      const overrideUrl = overrides[key];
      if (overrideUrl) {
        const image = await loadImage(overrideUrl);
        return [key, Object.freeze({ image })] as const;
      }
      return [
        key,
        Object.freeze({ image: atlasImage!, frame: DEFAULT_ATLAS_FRAMES[key] }),
      ] as const;
    }),
  );
  return Object.freeze(Object.fromEntries(entries) as Record<PvzSpriteKey, PvzSpriteRef>);
}
