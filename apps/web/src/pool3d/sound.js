// Sound of the 3D page: a faint coin chime and a soft garden hum, synthesised with WebAudio (no audio file, nothing
// fetched). Muted by default; the audio context is only created after a click on the sound button. Pure module without
// three: importable by node --test with a fake audio context.

/**
 * @param {{ AudioContextCtor?: Function|null }} [env] the AudioContext constructor (window.AudioContext), or none
 * @returns {{ muted: boolean, toggle(): boolean, coin(): void, isMuted(): boolean }}
 */
export function createSound({ AudioContextCtor = null } = {}) {
  let ctx = null;
  let master = null;
  let hum = null;
  const state = { muted: true };

  function ensure() {
    if (ctx || !AudioContextCtor) return ctx;
    ctx = new AudioContextCtor();
    master = ctx.createGain();
    master.gain.value = 0;
    master.connect(ctx.destination);
    // Soft hum: a low sine with a slow tremolo, very quiet.
    hum = ctx.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 110;
    const humGain = ctx.createGain();
    humGain.gain.value = 0.015;
    hum.connect(humGain).connect(master);
    hum.start();
    return ctx;
  }

  const api = {
    get muted() {
      return state.muted;
    },
    isMuted() {
      return state.muted;
    },
    /** Switches the sound on or off; returns the new muted state. */
    toggle() {
      state.muted = !state.muted;
      if (!state.muted) ensure();
      if (ctx) {
        if (!state.muted && ctx.state === 'suspended') ctx.resume?.();
        master.gain.setTargetAtTime?.(state.muted ? 0 : 0.6, ctx.currentTime, 0.05);
        if (!master.gain.setTargetAtTime) master.gain.value = state.muted ? 0 : 0.6;
      }
      return state.muted;
    },
    /** One coin chime (two short high partials), only when the sound is on. */
    coin() {
      if (state.muted || !ensure()) return;
      const now = ctx.currentTime;
      for (const [freq, level] of [[2093, 0.08], [3136, 0.04]]) {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'triangle';
        o.frequency.value = freq * (0.98 + Math.random() * 0.04);
        g.gain.value = level;
        g.gain.setTargetAtTime?.(0, now + 0.02, 0.06);
        o.connect(g).connect(master);
        o.start(now);
        o.stop?.(now + 0.35);
      }
    },
  };
  return api;
}
