import assert from 'node:assert/strict';
import test from 'node:test';
import {
  Texture2D,
  createTexture2D,
  inspectTextureSource,
  isTexture2D,
  type PortableTextureSource,
} from '@xiaobaibaifqy/jingchuanchu-renderer-2d';

function fakeSource(tag: string, props: Record<string, unknown>): PortableTextureSource {
  return { [Symbol.toStringTag]: tag, ...props } as unknown as PortableTextureSource;
}

function rgbaPixels(width: number, height: number, clamped = false) {
  const data = clamped
    ? new Uint8ClampedArray(width * height * 4)
    : new Uint8Array(width * height * 4);
  return { data, width, height };
}

test('Texture2D validates portable sources and rejects physical GPU handles', () => {
  const image = fakeSource('HTMLImageElement', { naturalWidth: 32, naturalHeight: 16 });
  const bitmap = fakeSource('ImageBitmap', { width: 24, height: 12 });
  const canvas = fakeSource('HTMLCanvasElement', { width: 64, height: 48 });
  const offscreen = fakeSource('OffscreenCanvas', { width: 8, height: 8 });
  const imageData = fakeSource('ImageData', rgbaPixels(4, 3, true));
  const rawPixels = rgbaPixels(2, 2);

  assert.deepEqual(inspectTextureSource(image), { kind: 'image', width: 32, height: 16 });
  assert.deepEqual(inspectTextureSource(bitmap), { kind: 'bitmap', width: 24, height: 12 });
  assert.deepEqual(inspectTextureSource(canvas), { kind: 'canvas', width: 64, height: 48 });
  assert.deepEqual(inspectTextureSource(offscreen), {
    kind: 'offscreen-canvas',
    width: 8,
    height: 8,
  });
  assert.deepEqual(inspectTextureSource(imageData), { kind: 'pixels', width: 4, height: 3 });
  assert.deepEqual(inspectTextureSource(rawPixels), { kind: 'pixels', width: 2, height: 2 });

  const notReadyImage = fakeSource('HTMLImageElement', {
    naturalWidth: 0,
    naturalHeight: 0,
    width: 32,
    height: 32,
  });
  assert.throws(() => createTexture2D(notReadyImage), /not ready or has no pixels/);

  const gpuTextureLike = {
    width: 16,
    height: 16,
    createView: () => ({}),
    destroy: () => {},
  } as unknown as PortableTextureSource;
  const webglTextureLike = {} as unknown as PortableTextureSource;
  assert.throws(() => createTexture2D(gpuTextureLike), /Unsupported portable texture source/);
  assert.throws(() => createTexture2D(webglTextureLike), /Unsupported portable texture source/);

  const shortPixels = {
    data: new Uint8Array(15),
    width: 2,
    height: 2,
  } as unknown as PortableTextureSource;
  assert.throws(() => createTexture2D(shortPixels), /at least 16 RGBA bytes/);
  assert.throws(
    () => createTexture2D(rawPixels, { filter: 'cubic' as 'linear' }),
    /Invalid Texture2D filter/,
  );
});

test('Texture2D exposes filter, unique logical id, version and non-destructive multi-surface dirty rects', () => {
  const first = createTexture2D(rgbaPixels(32, 32), { label: 'hero' });
  const second = createTexture2D(rgbaPixels(16, 16), { filter: 'nearest' });

  assert.equal(isTexture2D(first), true);
  assert.equal(first instanceof Texture2D, true);
  assert.equal(isTexture2D({}), false);
  assert.notEqual(first.id, second.id);
  assert.equal(first.label, 'hero');
  assert.equal(first.filter, 'linear');
  assert.equal(second.filter, 'nearest');
  assert.equal(first.version, 1);
  assert.equal(first.disposed, false);
  assert.equal(first.getDirtyRectSince(1), undefined);
  assert.equal(first.getDirtyRectSince(0), 'full');
  assert.equal(first.getDirtyRectSince(2), 'full');

  first.update({ x: 2, y: 3, width: 4, height: 5 });
  assert.equal(first.version, 2);
  first.update({ x: 10, y: 1, width: 6, height: 4 });
  assert.equal(first.version, 3);

  // 多个 Surface 独立查询不会相互清空脏矩形历史。
  assert.deepEqual(first.getDirtyRectSince(1), { x: 2, y: 1, width: 14, height: 7 });
  assert.deepEqual(first.getDirtyRectSince(2), { x: 10, y: 1, width: 6, height: 4 });
  assert.equal(first.getDirtyRectSince(3), undefined);

  // 越界或非整数脏矩形不得推进 version 或污染历史。
  assert.throws(() => first.update({ x: 30, y: 0, width: 4, height: 4 }), RangeError);
  assert.throws(() => first.update({ x: -1, y: 0, width: 2, height: 2 }), RangeError);
  assert.throws(() => first.update({ x: 0.5, y: 0, width: 2, height: 2 }), RangeError);
  assert.equal(first.version, 3);
  assert.deepEqual(first.getDirtyRectSince(2), { x: 10, y: 1, width: 6, height: 4 });

  // 超过有界历史长度的滞后 Surface 自动退回 full，新 Surface 仍可走增量矩形。
  for (let i = 0; i < 16; i++) {
    first.update({ x: i, y: 0, width: 1, height: 1 });
  }
  assert.equal(first.version, 19);
  assert.equal(first.getDirtyRectSince(1), 'full');
  assert.equal(first.getDirtyRectSince(2), 'full');
  assert.deepEqual(first.getDirtyRectSince(3), { x: 0, y: 0, width: 16, height: 1 });
  assert.deepEqual(first.getDirtyRectSince(18), { x: 15, y: 0, width: 1, height: 1 });

  // 无参全量更新覆盖此前局部历史。
  first.update();
  assert.equal(first.version, 20);
  assert.equal(first.getDirtyRectSince(19), 'full');
  assert.equal(first.getDirtyRectSince(20), undefined);
});

test('Texture2D refreshes dimensions on full update and guards partial updates after canvas resize', () => {
  const mutableCanvas = {
    [Symbol.toStringTag]: 'HTMLCanvasElement',
    width: 16,
    height: 16,
  };
  const texture = createTexture2D(mutableCanvas as unknown as PortableTextureSource, {
    filter: 'nearest',
  });

  mutableCanvas.width = 32;
  mutableCanvas.height = 24;
  assert.throws(
    () => texture.update({ x: 0, y: 0, width: 4, height: 4 }),
    /dimensions changed/,
  );
  assert.equal(texture.version, 1);
  assert.equal(texture.width, 16);
  assert.equal(texture.height, 16);

  texture.update();
  assert.equal(texture.version, 2);
  assert.equal(texture.width, 32);
  assert.equal(texture.height, 24);
  assert.equal(texture.getDirtyRectSince(1), 'full');
});

test('Texture2D dispose is idempotent, releases source reference and isolates listener failures', () => {
  const texture = createTexture2D(rgbaPixels(8, 8));
  const events: string[] = [];
  const offRemoved = texture.onDispose(() => events.push('removed'));
  offRemoved();
  texture.onDispose(() => {
    events.push('first-fail');
    throw new Error('boom-1');
  });
  texture.onDispose(() => {
    events.push('second-ok');
  });
  texture.onDispose(() => {
    events.push('third-fail');
    throw new Error('boom-2');
  });

  assert.throws(
    () => texture.dispose(),
    (error: unknown) => error instanceof AggregateError && error.errors.length === 2,
  );
  assert.deepEqual(events, ['first-fail', 'second-ok', 'third-fail']);
  assert.equal(texture.disposed, true);
  assert.throws(() => texture.source, /disposed/);
  assert.throws(() => texture.update(), /disposed/);
  assert.throws(() => texture.getDirtyRectSince(1), /disposed/);
  assert.throws(() => texture.onDispose(() => {}), /disposed/);

  // 重复 dispose 保持幂等且不再触发监听。
  texture.dispose();
  assert.equal(events.length, 3);
});
