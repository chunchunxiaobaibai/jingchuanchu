import assert from 'node:assert/strict';
import test from 'node:test';
import { Cancellation } from '@xiaobaibaifqy/jingchuanchu-core';
import {
  AudioError as CoreAudioError,
  defineAudioSource,
  type AudioDriver,
  type AudioSourceToken,
  type AudioVoice,
} from '@xiaobaibaifqy/jingchuanchu-core/audio';
import {
  AudioError as AppAudioError,
  type AudioDriver as AppAudioDriver,
} from '@xiaobaibaifqy/jingchuanchu-app/application';

test('core/audio shares AudioError identity and AudioDriver contract with app/application', async () => {
  assert.equal(AppAudioError, CoreAudioError);
  const cause = new Error('decode boom');
  const error = new CoreAudioError('sfx', 'hit', 'decode', cause);
  assert.equal(error instanceof AppAudioError, true);
  assert.equal(error.name, 'AudioError');
  assert.equal(error.module, 'audio');
  assert.equal(error.group, 'sfx');
  assert.equal(error.key, 'hit');
  assert.equal(error.operation, 'decode');
  assert.equal(error.source, 'sfx.hit');
  assert.equal(error.cause, cause);
  assert.match(error.message, /Audio sfx\.hit: decode failed: decode boom/);

  const voice: AudioVoice = {
    setGain() {},
    pause() {},
    resume() {},
    stop() {},
  };
  const driver: AudioDriver = {
    async unlock() {
      return 'ready';
    },
    async decode() {
      return { id: 1 };
    },
    start() {
      return voice;
    },
    release() {},
    close() {},
  };
  // Verify type compatibility between core/audio and app/application re-export.
  const appDriver: AppAudioDriver = driver;
  const cancellation = new Cancellation();
  assert.equal(await appDriver.unlock(), 'ready');
  const decoded = await appDriver.decode(new ArrayBuffer(0), cancellation);
  assert.equal(
    appDriver.start(decoded, { loop: false, gain: 1, onEnded() {} }),
    voice,
  );
  appDriver.release(decoded);
  appDriver.close();
});

test('defineAudioSource creates frozen identity-unique tokens and rejects blank names', () => {
  const hitA: AudioSourceToken<{ readonly pitch: number }> = defineAudioSource('hit');
  const hitB = defineAudioSource<{ readonly pitch: number }>('hit');
  assert.equal(Object.isFrozen(hitA), true);
  assert.equal(hitA.name, 'hit');
  assert.equal(typeof hitA.key, 'symbol');
  assert.notEqual(hitA.key, hitB.key);

  assert.throws(() => defineAudioSource(''), /non-empty string/);
  assert.throws(() => defineAudioSource('   '), /non-empty string/);
});
