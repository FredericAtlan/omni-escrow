// Party music of the 3D page: a four-bar loop synthesised with WebAudio (drums from filtered noise and pitched sines,
// bass and chords from oscillators): no audio file, nothing fetched. Three styles to choose from; the dancers follow
// its beat (beat()). Pure module without three: importable by node --test with a fake audio context.

const mtof = (m) => 440 * 2 ** ((m - 69) / 12);

/**
 * The styles: tempo, four chords (MIDI notes, one per bar) and, per 16th-note step of a bar, what plays.
 * bass: [step, semitones above the chord's root an octave down]; keys/stab: steps where the chord sounds;
 * arp: steps where the next chord tone (an octave up) sounds.
 */
export const PARTY_MUSIC = Object.freeze({
  house: Object.freeze({
    label: 'House (122 BPM)', bpm: 122,
    chords: [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]],
    kick: [0, 4, 8, 12], clap: [4, 12], openHat: [2, 6, 10, 14], hat: [1, 3, 5, 7, 9, 11, 13, 15],
    bass: [[2, 0], [6, 0], [10, 0], [14, 12]], stab: [3, 6, 11], arp: [],
  }),
  afro: Object.freeze({
    label: 'Afrobeats (108 BPM)', bpm: 108,
    chords: [[53, 57, 60, 64], [50, 53, 57, 60], [46, 50, 53, 57], [48, 52, 55, 58]],
    kick: [0, 7, 10], clap: [4, 12], shaker: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], log: [0, 3, 6, 10, 13],
    bass: [], keys: [0, 6, 10], arp: [2, 5, 9, 12, 15],
  }),
  latin: Object.freeze({
    label: 'Latin (96 BPM)', bpm: 96,
    chords: [[57, 60, 64], [53, 57, 60], [48, 52, 55], [55, 59, 62]],
    kick: [0, 4, 8, 12], snare: [3, 6, 11, 14], hat: [0, 2, 4, 6, 8, 10, 12, 14],
    bass: [[0, 0], [3, 0], [8, 7], [11, 0]], arp: [0, 2, 4, 6, 8, 10, 12, 14],
  }),
});
export const PARTY_STYLE = 'afro';

/**
 * @param {AudioContext} ctx
 * @param {AudioNode} out where the music goes (the page's master gain: the sound button mutes it)
 * @param {string} style a key of PARTY_MUSIC
 */
export function createPartyMusic(ctx, out, style = PARTY_STYLE) {
  const S = PARTY_MUSIC[style] ?? PARTY_MUSIC[PARTY_STYLE];
  const spb = 60 / S.bpm, step = spb / 4;
  const bus = ctx.createGain();
  bus.gain.value = 0.35;
  bus.connect(out);
  const noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.5), ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;

  function env(t, level, decay, attack = 0.003) {
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(level, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    g.connect(bus);
    return g;
  }
  function kick(t, level = 0.9) {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    o.connect(env(t, level, 0.3)); o.start(t); o.stop(t + 0.4);
  }
  function hiss(t, type, freq, level, decay) {
    const src = ctx.createBufferSource(); src.buffer = noise;
    const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq;
    src.connect(f).connect(env(t, level, decay)); src.start(t); src.stop(t + decay + 0.05);
  }
  function tone(t, midi, { type = 'sine', level = 0.2, decay = 0.25, cutoff = 4000, attack = 0.005, glide = 1 } = {}) {
    const o = ctx.createOscillator(); o.type = type;
    o.frequency.setValueAtTime(mtof(midi), t);
    if (glide !== 1) o.frequency.exponentialRampToValueAtTime(mtof(midi) * glide, t + decay);
    const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = cutoff;
    o.connect(f).connect(env(t, level, decay, attack)); o.start(t); o.stop(t + attack + decay + 0.05);
  }

  function play(n, t) {
    const s = n % 16, chord = S.chords[Math.floor(n / 16) % S.chords.length], root = chord[0] - 12;
    if (S.kick.includes(s)) kick(t, s === 0 ? 0.95 : 0.8);
    if (S.clap?.includes(s)) hiss(t, 'bandpass', 1500, 0.35, 0.14);
    if (S.snare?.includes(s)) { hiss(t, 'bandpass', 1800, 0.3, 0.12); tone(t, 50, { level: 0.12, decay: 0.08 }); }
    if (S.openHat?.includes(s)) hiss(t, 'highpass', 7000, 0.12, 0.12);
    if (S.hat?.includes(s)) hiss(t, 'highpass', 8000, 0.06, 0.035);
    if (S.shaker?.includes(s)) hiss(t, 'highpass', 5500, s % 4 === 2 ? 0.09 : 0.04, 0.05);
    if (S.log?.includes(s)) tone(t, root - 12 + (s === 6 ? 12 : 0), { level: 0.45, decay: 0.32, glide: 0.92 }); // log drum
    for (const [at, semis] of S.bass) if (at === s) tone(t, root + semis, { type: 'triangle', level: 0.35, decay: step * 1.6, cutoff: 900 });
    if (S.stab?.includes(s)) for (const m of chord) tone(t, m, { type: 'sawtooth', level: 0.06, decay: 0.14, cutoff: 1800 });
    if (S.keys?.includes(s)) for (const m of chord) tone(t, m, { type: 'sine', level: 0.07, decay: 0.5, attack: 0.01 });
    if (S.arp.includes(s)) tone(t, chord[S.arp.indexOf(s) % chord.length] + 12, { type: style === 'latin' ? 'triangle' : 'sine', level: 0.1, decay: 0.18 });
  }

  let start = null, next = 0, n = 0, timer = null;
  function schedule() {
    while (next < ctx.currentTime + 0.12) { play(n, next); n += 1; next += step; }
  }
  return {
    style: S === PARTY_MUSIC[style] ? style : PARTY_STYLE,
    bpm: S.bpm,
    start() {
      if (timer) return;
      bus.gain.cancelScheduledValues?.(ctx.currentTime); bus.gain.value = 0.35;
      start = ctx.currentTime + 0.05; next = start; n = 0;
      schedule();
      timer = setInterval(schedule, 25);
    },
    stop() {
      clearInterval(timer); timer = null; start = null;
      bus.gain.setTargetAtTime?.(0, ctx.currentTime, 0.05);
    },
    /** Beats since the loop started, on the music's own clock (what the listener hears); null when stopped. */
    beat() {
      return start == null ? null : (ctx.currentTime - (ctx.outputLatency ?? 0) - start) / spb;
    },
  };
}
