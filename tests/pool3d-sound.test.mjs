// Lot 5 (18/11, decision 8) — the sound is muted by default and never switched on by the page: party() makes the music
// available (the sound button appears) and only the viewer's click switches it on; a viewer who muted it stays muted;
// the end of the party mutes it again and hides the button. Fake AudioContext.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';

import { createSound } from '../apps/web/src/pool3d/sound.js';

function fakeFactory() {
  const made = [];
  const param = () => ({ value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime(v) { this.value = v; }, cancelScheduledValues() {} });
  const node = () => ({ connect(n) { return n ?? this; }, disconnect() {}, start() {}, stop() {}, gain: param(), frequency: param(), Q: param(), type: '', buffer: null, playbackRate: param(), detune: param(), pan: param() });
  const factory = () => {
    const ctx = {
      state: 'running', currentTime: 0, sampleRate: 44100, destination: node(),
      createGain: node, createOscillator: node, createBiquadFilter: node, createBufferSource: node, createStereoPanner: node,
      createDynamicsCompressor: node, createDelay: node, createWaveShaper: node,
      createBuffer: (ch, len) => ({ getChannelData: () => new Float32Array(len), length: len, numberOfChannels: ch }),
      resume() {},
    };
    made.push(ctx);
    return ctx;
  };
  return { factory, made };
}

test('sound:off and unavailable before the party; party() → available but still off; the click → on, music playing', () => {
  const { factory, made } = fakeFactory();
  const s = createSound({ audioContextFactory: factory });
  assert.deepEqual({ ...s.state() }, { available: false, on: false, userMuted: false, musicPlaying: false, label: 'Sound off' });
  s.gesture();
  assert.equal(s.state().on, false, 'a gesture alone does not switch it on');
  assert.equal(made.length, 0, 'no audio context before it is needed');
  s.party('pool');
  assert.equal(s.state().available, true, 'the music is available: the button appears');
  assert.equal(s.state().on, false, 'the party never switches the sound on by itself');
  assert.equal(s.state().musicPlaying, false);
  assert.equal(made.length, 0, 'still no audio context');
  s.toggle(); // the viewer's click on the sound button
  assert.equal(s.state().on, true);
  assert.equal(s.state().musicPlaying, true);
  assert.equal(s.state().label, 'Sound on');
  assert.equal(made.length, 1);
  s.stopParty(); // the music schedules on a timer: stop it so the test process ends
  assert.equal(s.state().musicPlaying, false);
  assert.equal(s.state().available, false, 'the button goes away with the party');
  assert.equal(s.state().on, false, 'no visible button, no sound');
});

test('sound:mute() then party() stays off; the party never switches back on a viewer who muted', () => {
  const { factory } = fakeFactory();
  const s = createSound({ audioContextFactory: factory });
  s.gesture();
  s.mute();
  s.party('pool');
  assert.equal(s.state().on, false);
  assert.equal(s.state().musicPlaying, false);
  assert.equal(s.state().userMuted, true);
  assert.equal(s.state().label, 'Sound off');
  // Muting during the party stops it from being heard; it is not switched on again by a new party.
  const t = createSound({ audioContextFactory: fakeFactory().factory });
  t.gesture(); t.party('pool'); t.mute(); t.stopParty(); t.party('pool');
  assert.equal(t.state().on, false);
});

test('sound:party() then any gesture (Replay, a click in the page) plays nothing; only the sound button does', () => {
  const { factory, made } = fakeFactory();
  const s = createSound({ audioContextFactory: factory });
  s.party('pool');
  assert.equal(s.state().on, false);
  assert.equal(s.state().musicPlaying, false);
  assert.equal(made.length, 0);
  s.gesture();
  assert.equal(s.state().on, false, 'a gesture is not a request for sound');
  assert.equal(s.state().musicPlaying, false);
  assert.equal(made.length, 0);
  s.coin();
  assert.equal(made.length, 0, 'the small sounds follow the same button');
  s.stopParty();
});

test('sound:the button is hidden in the page until the music is available, and repaints at the end of the party', () => {
  const html = readFileSync(join(ROOT, 'apps', 'web', 'pool-3d.html'), 'utf8');
  assert.match(html, /<button type="button" id="sound" hidden /);
  assert.match(html, /#sound\[hidden\] \{ display:none !important; \}/);
  const fx = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'fx.js'), 'utf8');
  assert.match(fx, /soundButton\.hidden = !st\.available;/);
  assert.match(fx, /stopParty: \(\) => \{ raw\.stopParty\(\); paintSound\(\); \}/);
  const src = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'sound.js'), 'utf8');
  assert.doesNotMatch(src, /autoOn/, 'no path switches the sound on without the button');
});

test('sound:the click on Replay / Start calls gesture(); a first click in the page too (for ?auto)', () => {
  const main = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'main.js'), 'utf8');
  assert.match(main, /querySelector\('\[data-cta="replay"\]'\)\?\.addEventListener\('click', \(\) => \{ scene3d\?\.gesture\(\); go\('start'\); \}\)/);
  assert.match(main, /addEventListener\('pointerdown', \(\) => scene3d\?\.gesture\(\)/);
  const replay = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'replay.js'), 'utf8');
  assert.match(replay, /gesture: \(\) => fx\.sound\.gesture\(\)/);
  assert.match(replay, /fx\.sound\.party\(MUSIC\)/);
  const fx = readFileSync(join(ROOT, 'apps', 'web', 'src', 'pool3d', 'fx.js'), 'utf8');
  assert.match(fx, /party: \(style\) => \{ raw\.party\(style\); paintSound\(\); \}/, 'the button appears with the party');
});
