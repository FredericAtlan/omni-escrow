// The party dance (apps/web/src/pool3d/dance.js) and its music (party-music.js, sound.js): arms always under the
// shoulders, knees and steps within reason, a style change every four bars, one tempo; the music synthesised on a
// fake audio context (nothing fetched), its beat driving the dancers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DANCE_STYLES, danceFrame, handHeight, stopDance, styleAt } from '../apps/web/src/pool3d/dance.js';
import { createPartyMusic, PARTY_MUSIC, PARTY_STYLE } from '../apps/web/src/pool3d/party-music.js';
import { createSound } from '../apps/web/src/pool3d/sound.js';
import { readReplayOptions } from '../apps/web/src/pool3d/replay.js';

const pivot = () => ({ rotation: { x: 0, y: 0, z: 0 } });
const figure = (energy, style0 = 0) => ({
  g: { rotation: { y: 0.5 }, position: { y: 0 } }, arm: pivot(), armL: pivot(), legL: pivot(), legR: pivot(),
  rig: {}, held: { visible: true }, energy, style0, side: 1,
});

test('dance: hands under the shoulders, knees, steps and turns within reason, for every style and energy', () => {
  for (const energy of [0.45, 0.8, 1]) {
    const p = figure(energy);
    const seen = new Set();
    for (let beat = 0; beat < 80; beat += 0.05) {
      const { style, extra: e } = danceFrame(p, beat);
      seen.add(style);
      assert.ok(handHeight(p.arm.rotation.x, e.elbowR) < -0.05, `${style} @${beat.toFixed(2)}: right hand under the shoulder`);
      assert.ok(handHeight(p.armL.rotation.x, e.elbowL) < -0.05, `${style} @${beat.toFixed(2)}: left hand under the shoulder`);
      assert.ok(p.arm.rotation.x <= 0 && p.arm.rotation.x >= -0.8, 'upper arm forward, never raised');
      assert.ok(Math.max(e.kneeL, e.kneeR) <= 0.8 && Math.min(e.kneeL, e.kneeR) >= 0, 'knees bent forward only, at most 0.8 rad');
      assert.ok(Math.abs(e.shift) <= 0.12, 'the body stays on its spot (people are a metre apart)');
      assert.ok(p.g.position.y <= 0 && p.g.position.y > -0.1, 'the hips drop a little, the feet stay on the ground');
      assert.equal(p.held.visible, false, 'the tool is put away');
      assert.equal(p.rig.extra, e);
    }
    assert.deepEqual([...seen].sort(), [...DANCE_STYLES].sort(), 'all four styles over 64 beats');
    stopDance(p);
    assert.equal(p.rig.extra, null); assert.equal(p.held.visible, true); assert.equal(p.g.position.y, 0); assert.equal(p.danceY, null);
  }
});

test('dance in the pool: the same moves about the level of the dancer in the water', () => {
  const p = { ...figure(0.9), baseY: -1.25 };
  for (let beat = 0; beat < 40; beat += 0.1) {
    danceFrame(p, beat);
    assert.ok(p.g.position.y <= -1.25 && p.g.position.y > -1.35, `level ${p.g.position.y}`);
  }
  stopDance(p);
  assert.equal(p.g.position.y, -1.25);
});

test('dance: personal differences in angles and amplitudes, a slow drift, the hands still under the shoulders', () => {
  let k = 0;
  const seq = (xs) => () => xs[k++ % xs.length];
  const a = figure(0.8), b = figure(0.8);
  danceFrame(a, 3.3, seq([0.05, 0.1, 0.2, 0.9, 0.3, 0.7, 0.4, 0.6, 0.5, 0.15]));
  k = 0;
  danceFrame(b, 3.3, seq([0.95, 0.8, 0.7, 0.1, 0.8, 0.2, 0.9, 0.3, 0.2, 0.85]));
  for (const key of ['arm', 'knee', 'sway', 'turn']) {
    for (const p of [a, b]) assert.ok(p.vary[key] >= 0.8 && p.vary[key] <= 1.2, `${key} factor within 0.8–1.2`);
  }
  assert.notEqual(a.arm.rotation.x, b.arm.rotation.x, 'the same style, two arm angles');
  assert.notEqual(a.rig.extra.elbowR, b.rig.extra.elbowR);
  assert.ok(Math.abs(a.vary.lag) <= 0.04 && Math.abs(a.vary.up) <= 0.1, 'small: a hair early or late, a few degrees');
  // The same dancer, same style, eight bars apart (same place in the style cycle): the amplitude has drifted.
  const c = figure(0.8, 0);
  danceFrame(c, 0.5); const first = c.rig.extra.kneeL;
  danceFrame(c, 0.5 + 64); const later = c.rig.extra.kneeL;
  assert.notEqual(first.toFixed(4), later.toFixed(4));
  // Extreme personal draws (all at 0 or all at 1): the hands stay under the shoulders, knees and steps bounded.
  for (const r of [0, 0.999]) {
    const p = figure(1);
    for (let beat = 0; beat < 80; beat += 0.05) {
      const { extra: e } = danceFrame(p, beat, () => r);
      assert.ok(handHeight(p.arm.rotation.x, e.elbowR) < -0.05 && handHeight(p.armL.rotation.x, e.elbowL) < -0.05, `hands @${beat}`);
      assert.ok(p.arm.rotation.x <= 0 && p.arm.rotation.x >= -0.8 && p.armL.rotation.x <= 0 && p.armL.rotation.x >= -0.8);
      assert.ok(Math.max(e.kneeL, e.kneeR) <= 0.8 && Math.abs(e.shift) <= 0.12);
    }
  }
});

test('dance: a style lasts four bars; only the liveliest spin; the facing direction is kept', () => {
  const p = figure(0.8, 1);
  assert.equal(styleAt(p, 0), DANCE_STYLES[1]);
  assert.equal(styleAt(p, 15.9), DANCE_STYLES[1]);
  assert.equal(styleAt(p, 16), DANCE_STYLES[2]);
  const calm = figure(0.6), lively = figure(0.95);
  danceFrame(calm, 1); danceFrame(lively, 1);
  assert.ok(lively.g.rotation.y - lively.danceY > 3, 'a spin at the start of every eight bars');
  assert.ok(Math.abs(calm.g.rotation.y - calm.danceY) < 0.6, 'no spin for a calm dancer');
  danceFrame(lively, 2);
  assert.ok(Math.abs(((lively.g.rotation.y - lively.danceY) % (2 * Math.PI))) < 0.6, 'the spin ends facing the same way');
});

/** A fake WebAudio context: records the nodes started, advances by hand. */
function fakeContext() {
  const param = () => ({ value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, setTargetAtTime() {}, cancelScheduledValues() {} });
  const node = (extra = {}) => ({ connect(n) { return n; }, ...extra });
  const ctx = {
    currentTime: 0, sampleRate: 8000, state: 'running', started: 0,
    createGain: () => node({ gain: param() }),
    createOscillator: () => node({ type: 'sine', frequency: param(), start() { ctx.started += 1; }, stop() {} }),
    createBiquadFilter: () => node({ type: 'lowpass', frequency: param() }),
    createBufferSource: () => node({ buffer: null, start() { ctx.started += 1; }, stop() {} }),
    createBuffer: (ch, n) => ({ getChannelData: () => new Float32Array(n) }),
    destination: node(),
    resume() {},
  };
  return ctx;
}

test('party music: three styles synthesised (no file), a four-bar loop, its beat follows its own clock', () => {
  assert.deepEqual(Object.keys(PARTY_MUSIC).sort(), ['afro', 'house', 'latin']);
  assert.ok(PARTY_MUSIC[PARTY_STYLE]);
  for (const [name, S] of Object.entries(PARTY_MUSIC)) {
    assert.equal(S.chords.length, 4, `${name}: four bars`);
    assert.ok(S.bpm >= 90 && S.bpm <= 125);
    const ctx = fakeContext();
    const m = createPartyMusic(ctx, ctx.destination, name);
    assert.equal(m.beat(), null);
    m.start();
    try {
      assert.ok(ctx.started > 0, `${name}: the first notes are scheduled`);
      ctx.currentTime = 0.05 + 4 * 60 / S.bpm;
      assert.ok(Math.abs(m.beat() - 4) < 1e-9, `${name}: four beats later`);
    } finally {
      m.stop();
    }
    assert.equal(m.beat(), null);
  }
  const src = readFileSync(new URL('../apps/web/src/pool3d/party-music.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /fetch\(|https?:\/\/|\.mp3|\.ogg|\.wav/);
});

test('sound: the party music plays only once the sound is on, and stops with the party', () => {
  let made = null;
  class Ctor { constructor() { made = fakeContext(); return made; } }
  const sound = createSound({ AudioContextCtor: Ctor });
  sound.party('latin');
  assert.equal(made, null, 'muted: no audio context yet');
  assert.equal(sound.partyBeat(), null, 'the dancers keep the page clock');
  sound.toggle();
  try {
    assert.ok(made && made.started > 0, 'sound on: the music starts');
    assert.equal(typeof sound.partyBeat(), 'number');
  } finally {
    sound.stopParty(); // nothing left running after the test
  }
  assert.equal(sound.partyBeat(), null);
});

test('page option ?music= picks the style; anything else falls back to the default', () => {
  assert.equal(readReplayOptions({ search: '?music=house' }).music, 'house');
  assert.equal(readReplayOptions({ search: '?music=../x' }).music, PARTY_STYLE);
  assert.equal(readReplayOptions({}).music, PARTY_STYLE);
});

// 18/11: 'hands under the shoulders' failed about once in twenty runs. Not the test: some personal draws (a small
// upper-arm angle and a large elbow offset) lifted a hand to 0.047 m under the shoulder, because the elbow was capped
// by 2.2 rad only. dance.js elbowMax now caps it by the hand height itself; 600 seeded dancers check every style.
test('dance: the elbow cap keeps every hand under the shoulder, whatever the personal draws (seeded)', async () => {
  const { elbowMax } = await import('../apps/web/src/pool3d/dance.js');
  for (let up = -0.8; up <= -0.05; up += 0.01) assert.ok(handHeight(up, elbowMax(up)) <= -0.079, `cap @${up.toFixed(2)}`);
  let s = 42;
  const rnd = () => { s = (s + 0x6D2B79F5) | 0; let x = Math.imul(s ^ (s >>> 15), 1 | s); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  for (let n = 0; n < 600; n += 1) {
    const p = figure([0.45, 0.8, 1][n % 3]);
    danceFrame(p, 0, rnd);
    for (let beat = 0; beat < 64; beat += 0.05) {
      const { extra: e } = danceFrame(p, beat);
      assert.ok(handHeight(p.arm.rotation.x, e.elbowR) < -0.05 && handHeight(p.armL.rotation.x, e.elbowL) < -0.05, `dancer ${n} @${beat.toFixed(2)}`);
    }
  }
});
