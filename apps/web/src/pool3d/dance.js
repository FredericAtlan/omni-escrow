// The party dance of the 3D page. Everyone dances on one tempo (the beat: the party music's own clock when it plays,
// see sound.js), arms always below the shoulders. Four styles, each figure with its own order (it changes style every
// four bars), its own lead side and its own energy (older guests dance more quietly); the youngest spin now and then.
// Small personal differences on top: each dancer holds the arms at its own angle, moves a little more or less, is a
// touch asymmetric and a hair early or late, and its amplitude drifts slowly, so no two figures (and no two bars) match.
// Pure module without three: it sets the figure's limb pivots (arm, armL, legL, legR: rotation.x forward < 0), its
// group (g: bounce and sway) and, for a rigged figure, rig.extra (elbows, knees, chest, head, weight shift; people.js).

export const DANCE_STYLES = Object.freeze(['bounce', 'step', 'snap', 'twist']);
/** Upper arm and forearm lengths of the models (metres), to keep the hands under the shoulders. */
export const ARM = Object.freeze({ upper: 0.28, fore: 0.26 });
const THIGH = 0.45;
const TAU = Math.PI * 2;

/** Which style a figure dances at a given beat. */
export function styleAt(p, beat) {
  const n = DANCE_STYLES.length; // (a slightly early dancer can be just before beat 0)
  return DANCE_STYLES[(((p.style0 + Math.floor(beat / 16)) % n) + n) % n];
}

/**
 * One frame of dance for figure p at the given beat (a real number: 0, 1, 2… on the beats).
 * @param {object} p a figure of scene.js: g, arm, armL, legL, legR, optional rig, energy (0.4–1), mode 'dance'
 * @param {number} beat
 * @param {() => number} [random] for the per-figure choices made once (style order, lead side)
 */
export function danceFrame(p, beat, random = Math.random) {
  p.danceY ??= p.g.rotation.y;
  p.style0 ??= Math.floor(random() * DANCE_STYLES.length);
  p.side ??= random() < 0.5 ? 1 : -1;
  // The personal differences, drawn once: amplitude factors (0.8–1.2), angle offsets (radians), a timing offset (beats).
  p.vary ??= {
    arm: 0.8 + 0.4 * random(), knee: 0.8 + 0.4 * random(), sway: 0.8 + 0.4 * random(), turn: 0.8 + 0.4 * random(),
    up: (random() - 0.5) * 0.2, elbow: (random() - 0.5) * 0.3, asym: (random() - 0.5) * 0.16, lag: (random() - 0.5) * 0.08,
    seed: random() * TAU,
  };
  const v = p.vary;
  beat += v.lag;
  const drift = 1 + 0.12 * Math.sin(beat * 0.13 + v.seed); // the amplitude breathes over a few bars
  const en = p.energy ?? 0.8;
  const style = styleAt(p, beat);
  const dip = (1 + Math.cos(TAU * beat)) / 2; // 1 on the beat (knees bent), 0 between
  const sway = Math.sin(Math.PI * beat) * p.side; // one side per beat
  const e = { elbowL: 1.3, elbowR: 1.3, kneeL: 0, kneeR: 0, spine: 0, nod: 0, tilt: 0, shift: 0 };
  let upR = -0.35, upL = -0.35, turn = 0;
  if (style === 'bounce') { // two-step: a knee bounce on every beat, the weight from one foot to the other
    e.kneeL = e.kneeR = 0.1 + 0.3 * en * dip; // knees stay soft between the beats
    e.shift = 0.05 * en * sway;
    upR = -0.35 + 0.18 * sway; upL = -0.35 - 0.18 * sway;
    e.spine = 0.15 * sway; e.nod = 0.12 * dip; turn = 0.15 * sway;
  } else if (style === 'step') { // side steps: the body travels a little to each side, the free knee lifts
    e.shift = 0.11 * en * sway;
    e.kneeL = 0.2 * dip + 0.35 * en * Math.max(0, sway);
    e.kneeR = 0.2 * dip + 0.35 * en * Math.max(0, -sway);
    upR = -0.3 - 0.2 * sway; upL = -0.3 + 0.2 * sway; e.elbowL = e.elbowR = 1.1;
    e.spine = -0.1 * sway; e.nod = 0.08 * dip;
  } else if (style === 'snap') { // swaying, hands at the chest, a finger snap on beats 2 and 4
    const snap = Math.max(0, Math.cos(Math.PI * (beat - 1))) ** 8;
    e.kneeL = e.kneeR = 0.2 * en * dip;
    e.shift = 0.04 * en * sway;
    upR = upL = -0.45; e.elbowR = 1.5 + 0.3 * snap; e.elbowL = 1.5 + 0.3 * snap;
    e.tilt = 0.1 * sway; e.nod = 0.06 * snap; turn = 0.1 * sway;
  } else { // twist: the hips turn one way, the chest the other, knees soft
    turn = 0.45 * en * Math.sin(Math.PI * beat);
    e.spine = -0.35 * en * Math.sin(Math.PI * beat);
    e.kneeL = e.kneeR = 0.25 + 0.1 * dip;
    upR = upL = -0.3; e.elbowL = e.elbowR = 1.4; e.nod = 0.05 * dip;
  }
  // Personal differences applied to the style's moves (the hands stay under the shoulders: elbow + upper arm ≤ 2.2 rad).
  e.kneeL *= v.knee * drift; e.kneeR *= v.knee * drift;
  e.shift = Math.max(-0.12, Math.min(0.12, e.shift * v.sway * drift));
  e.spine *= v.turn * drift; e.nod *= v.turn; e.tilt *= v.turn; turn *= v.turn * drift;
  const arm = (x) => Math.max(-0.8, Math.min(-0.05, x)); // always a little forward, never raised
  upR = arm(upR * v.arm * drift + v.up + v.asym / 2); upL = arm(upL * v.arm * drift + v.up - v.asym / 2);
  e.elbowR = Math.min(e.elbowR + v.elbow + v.asym, elbowMax(upR));
  e.elbowL = Math.min(e.elbowL + v.elbow - v.asym, elbowMax(upL));
  // The liveliest guests spin once every eight bars (two beats for a full turn). The spin follows the shared beat
  // (without the personal lag), so it always ends exactly on the beat, facing the same way.
  const inCycle = (((beat - v.lag) % 32) + 32) % 32;
  const spin = en >= 0.9 && inCycle < 2 ? TAU * (1 - Math.cos(Math.PI * inCycle / 2)) / 2 : 0;
  p.g.rotation.y = p.danceY + turn + spin;
  // Knees bent: the thighs go forward by half the knee angle, the shins back, the hips drop.
  p.legL.rotation.x = -e.kneeL / 2; p.legR.rotation.x = -e.kneeR / 2;
  const drop = THIGH * (2 - Math.cos(e.kneeL / 2) - Math.cos(e.kneeR / 2));
  p.g.position.y = (p.baseY ?? 0) - drop; // baseY: the level of a dancer in the pool
  p.arm.rotation.x = upR; p.armL.rotation.x = upL;
  p.arm.rotation.z = p.armL.rotation.z = 0;
  if (p.rig) p.rig.extra = e;
  if (p.held) p.held.visible = false; // the tool is put away while dancing
  return { style, extra: e };
}

/** Back to standing after a dance (another mode): no extra bend, the tool in hand again. */
export function stopDance(p) {
  if (p.danceY == null && !p.rig?.extra) return;
  p.danceY = null;
  p.g.position.y = p.baseY ?? 0;
  if (p.rig) p.rig.extra = null;
  if (p.held) p.held.visible = true;
}

/**
 * Largest elbow bend for an upper-arm angle that keeps the hand at least HAND_MARGIN under the shoulder (and the arm
 * folded no further than 2.2 rad). The old cap (2.2 rad only) let some personal draws lift a hand to the shoulder.
 */
const HAND_MARGIN = 0.08;
export function elbowMax(up) {
  const c = (HAND_MARGIN - ARM.upper * Math.cos(up)) / ARM.fore; // cos(|up| + elbow) must stay at least this
  return Math.min(2.2, Math.acos(Math.max(-1, Math.min(1, c)))) - Math.abs(up);
}

/** Height of a hand relative to its shoulder (metres, < 0 = below) for an upper-arm angle and an elbow bend. */
export function handHeight(up, elbow) {
  return -ARM.upper * Math.cos(up) - ARM.fore * Math.cos(Math.abs(up) + elbow);
}
