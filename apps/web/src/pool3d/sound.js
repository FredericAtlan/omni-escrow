// Sound of the 3D page: a faint coin chime, a soft garden hum and the party music (party-music.js), synthesised with
// WebAudio (no audio file, nothing fetched). Muted by default, and never switched on by the page (lot 5, 18/11: a juror
// at a desk must not be surprised): the sound button appears only once the party music is available, and only the
// viewer's click switches it on. The small sounds (coins, garden) follow the same button: no visible button, no sound,
// so the end of the party mutes it again. Pure module without three: importable by node --test with a fake context.

import { createPartyMusic } from './party-music.js';

export const SOUND_ON = 'Sound on';
export const SOUND_OFF = 'Sound off';

/**
 * @param {{ audioContextFactory?: (() => object)|null, AudioContextCtor?: Function|null }} [env] how to make the
 *   AudioContext: a factory, or its constructor (window.AudioContext); none → silent
 */
export function createSound({ audioContextFactory = null, AudioContextCtor = null } = {}) {
  const make = audioContextFactory ?? (AudioContextCtor ? () => new AudioContextCtor() : null);
  let ctx = null;
  let master = null;
  let hum = null;
  const state = { muted: true, userMuted: false, gestured: false };
  let partyStyle = null, music = null;

  function ensure() {
    if (ctx || !make) return ctx;
    ctx = make();
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    // Soft hum: a low sine, very quiet.
    hum = ctx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 110;
    const humGain = ctx.createGain();
    humGain.gain.value = 0.015;
    hum.connect(humGain).connect(master);
    hum.start();
    return ctx;
  }
  function level() {
    if (!ctx) return;
    if (!state.muted && ctx.state === 'suspended') ctx.resume?.();
    master.gain.setTargetAtTime?.(state.muted ? 0 : 0.6, ctx.currentTime, 0.05);
    if (!master.gain.setTargetAtTime) master.gain.value = state.muted ? 0 : 0.6;
  }
  const startMusic = () => {
    if (partyStyle && !music && !state.muted && ensure()) { music = createPartyMusic(ctx, master, partyStyle); music.start(); }
  };

  const api = {
    get muted() { return state.muted; },
    isMuted() { return state.muted; },
    /** A user gesture happened (click, key). It never switches the sound on by itself. */
    gesture() { state.gestured = true; },
    /** Switches the sound on or off by the viewer's choice (the sound button); returns the new muted state. */
    toggle() {
      state.gestured = true;
      if (state.muted) api.unmute(); else api.mute();
      return state.muted;
    },
    /** Explicit mute: the party will not switch it back on. */
    mute() { state.muted = true; state.userMuted = true; level(); },
    /** Explicit unmute (also a gesture). */
    unmute() { state.gestured = true; state.muted = false; state.userMuted = false; ensure(); level(); startMusic(); },
    /** The party starts: its music becomes available (the sound button appears); heard once the viewer switches it on. */
    party(style = 'pool') {
      if (partyStyle === style && music) return;
      api.stopParty();
      partyStyle = style;
      startMusic();
    },
    /** The party ends: the music stops and the button goes away, so the sound is muted again. */
    stopParty() {
      partyStyle = null;
      music?.stop();
      music = null;
      if (!state.muted) { state.muted = true; level(); }
    },
    /** Beats of the party music as heard, or null when it does not play. */
    partyBeat() { return music ? music.beat() : null; },
    /** What the sound button shows. */
    state() {
      return Object.freeze({ available: Boolean(partyStyle), on: !state.muted, userMuted: state.userMuted, musicPlaying: Boolean(music), label: state.muted ? SOUND_OFF : SOUND_ON });
    },
    /** One coin chime (two short high partials), only when the sound is on. */
    coin() {
      if (state.muted || !ensure()) return;
      const now = ctx.currentTime;
      for (const [freq, lvl] of [[2093, 0.08], [3136, 0.04]]) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'triangle';
        o.frequency.value = freq * (0.98 + Math.random() * 0.04);
        g.gain.value = lvl;
        g.gain.setTargetAtTime?.(0, now + 0.02, 0.06);
        o.connect(g).connect(master);
        o.start(now);
        o.stop?.(now + 0.35);
      }
    },
  };
  return api;
}
