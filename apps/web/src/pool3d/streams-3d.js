// Scenario P4 in 3D, "I buy the kit and hire the trades" (Simulated): the 8 steps of config/stream-scenarios.json, the
// 7 artisans and the 8 deliveries of materials (a truck drives in and drops a pallet; the material leaves the vault).
// Artisans paid by the day get a continuous trickle of gold coins from the stack to them while their stream flows, with
// a counter in test USDC over their head; the trickle stops dead at the pause (coins in flight vanish), the sign
// "Paused by Reactive · no check-in" shows, then a second landscaper finishes the job. Driven by the clock of the
// simulation: every frame, the state at time t (logic/stream-sim.js runP4) is applied to the scene.
// No static import of three: the scene API (world.THREE) brings it, so the pure helpers below load under node --test.
import { P4 } from '../logic/stream-scenarios.js';
import { counterText, pauseLabel, runP4, scenarioEnd } from '../logic/stream-sim.js';
import { fromMicro, TEST_UNIT } from '../logic/token-amount.js';
import { SIMULATED } from './scenarios-3d.js';
import { p4Run } from './run-data.js';

/** 'Simulated' while P4R is not recorded; the 'Real run' badge of the recorded run otherwise (run-data.js). */
export const P4_MARK = p4Run.simulated ? SIMULATED : p4Run.view.badge;

/** True only while the stream of a step paid by the day flows: false at the pause, at the stop and for a task. */
export function trickleActive(stream) {
  return Boolean(stream) && stream.mode === 'by-the-day' && stream.state === 'flowing' && !stream.paused;
}

/** Counter over an artisan paid by the day: '0.0737 / 0.10 test USDC'. */
export function artisanCounter(step) {
  return counterText(step.paid, step.cap);
}

/**
 * Model of the P4 scene at time t, without WebGL: what the 3D scene draws. One coin emitter per step paid by the day
 * (active only while its stream flows, inactive from the pause), one counter in test USDC per artisan paid by the day,
 * the eight truck deliveries, the seven trades (the second landscaper is the same trade) and the 'Simulated' marker.
 */
export function p4SceneModel(t = 0, scenario = P4) {
  const run = runP4(scenario, t);
  const emitters = run.steps.filter((s) => s.mode === 'by-the-day').map((s) => Object.freeze({
    stepId: s.id, artisan: s.artisan, active: trickleActive(s), paused: s.paused, state: s.state,
  }));
  const counters = run.steps.filter((s) => s.mode === 'by-the-day' && s.started).map((s) => Object.freeze({
    stepId: s.id, artisan: s.artisan, text: artisanCounter(s), paid: s.paid, cap: s.cap,
  }));
  const trucks = run.deliveries.map((d) => Object.freeze({ id: d.id, label: d.label, step: d.step, at: d.at, delivered: d.delivered }));
  return Object.freeze({
    simulated: P4_MARK,
    trades: Object.freeze([...new Set(scenario.steps.map((s) => s.artisan))]),
    emitters: Object.freeze(emitters),
    counters: Object.freeze(counters),
    trucks: Object.freeze(trucks),
    pauseSign: run.steps.some((s) => s.paused) ? pauseLabel() : null,
    vaultText: run.vaultText,
    finished: run.finished,
  });
}

const LOOK = {
  'Excavation crew': { shirt: 0x546e7a, vest: 0xff7a1a, hat: 0xffffff },
  Mason: { shirt: 0x8d6e63, vest: 0xf9e04b, tool: 'hammer' },
  Plumber: { shirt: 0x1565c0, vest: 0x90caf9, hat: 0x1565c0 },
  Electrician: { shirt: 0x37474f, vest: 0xffd54f, hat: 0xffd54f },
  'Liner fitter': { shirt: 0x00838f, vest: 0x80deea, hat: 0x00838f },
  Installer: { shirt: 0x8e24aa, vest: 0xb2ff59, hat: 0xff5252 },
  Landscaper: { shirt: 0x558b2f, vest: 0xc5e1a5, hat: 0x33691e },
  'Second landscaper': { shirt: 0x2e7d32, vest: 0xffeb3b, hat: 0x2e7d32, tool: 'hammer' },
};

/** Where each step is worked on (garden coordinates). */
const WORK_SPOT = {
  excavation: [-5.2, 3.2], 'slab-walls': [0, 3.0], plumbing: [4.6, -3.2], backfill: [-4.6, -2.8],
  electrical: [5.2, -4.8], liner: [-2.5, -2.8], 'plant-room': [8.4, -2.6], garden: [6.2, 5.6],
};
const dropSpot = (i) => [-9 + i * 1.6, 7.6];
const WAIT_SPOT = (i) => [13 + (i % 2) * 1.1, 9 - i * 0.9];

/**
 * @param {object} world the scene API of scene.js
 * @param {{ sound: { coin(): void }, narr: HTMLElement, onStep: (groups: string[], done: string[], title: string) => void, getSite: () => object }} o
 */
export function createStreams3D(world, { sound, narr, onStep, getSite }) {
  const { THREE, scene, mesh, box, M, mat, label, person, buildTruck, vaultPos, V, rnd } = world;
  const root = new THREE.Group();
  root.visible = false;
  scene.add(root);
  const end = scenarioEnd(P4);
  const inc = P4.incident;
  const incStep = P4.steps.find((s) => s.n === inc.step);

  // People: the seven artisans and the second landscaper; they wait by the gate until their step.
  const names = [...new Set(P4.steps.map((s) => s.artisan)), inc.replacementLabel];
  const people = {};
  names.forEach((name, i) => {
    const p = person(LOOK[name] ?? { shirt: 0x6d4c41 });
    const [x, z] = WAIT_SPOT(i);
    p.g.position.set(x, 0, z);
    p.home = new THREE.Vector3(x, 0, z);
    p.g.visible = false;
    people[name] = p;
  });

  // Truck of the deliveries and the pallets it drops (one per material).
  const truck = buildTruck(root);
  truck.position.set(-24, 0, 9.2);
  const pallets = P4.materials.map((m, i) => {
    const g = new THREE.Group();
    const [x, z] = dropSpot(i);
    g.position.set(x, 0, z);
    box(1.1, 0.12, 0.9, mat.wood, g, 0, 0.06, 0);
    box(0.9, 0.45, 0.7, M([0xe6dcc3, 0x90a4ae, 0xc9a26d, 0x4fc3f7][i % 4], { roughness: 0.9 }), g, 0, 0.36, 0);
    const tag = label(m.label, '#5d4037');
    tag.scale.set(2.6, 0.65, 1); tag.position.y = 1.2; tag.visible = false; g.add(tag);
    g.tag = tag;
    g.dropX = x;
    g.visible = false;
    root.add(g);
    return g;
  });

  // Gold coins: a pool of small discs reused for the trickle, each tagged with the step it pays.
  const coinGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.035, 18);
  const coins = Array.from({ length: 60 }, () => {
    const c = mesh(coinGeo, mat.gold, root, 0, -5, 0);
    c.castShadow = false;
    c.visible = false;
    c.life = -1;
    return c;
  });
  const stack = V(vaultPos.x, 0.9, vaultPos.z + 2.2);

  // Counter over each artisan paid by the day, and the pause sign.
  const counters = {};
  const counterCanvas = (text, paused) => {
    const c = document.createElement('canvas'); c.width = 640; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = paused ? '#b5541b' : '#14231b'; g.beginPath(); g.roundRect(4, 4, 632, 120, 40); g.fill();
    g.fillStyle = '#ffd24a'; g.font = 'bold 46px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(text, 320, 66);
    const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; return tx;
  };
  for (const s of P4.steps.filter((x) => x.mode === 'by-the-day')) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: counterCanvas(counterText(0, 1), false), depthTest: false }));
    sprite.scale.set(3, 0.6, 1); sprite.renderOrder = 11; sprite.visible = false; root.add(sprite);
    counters[s.id] = { sprite, text: '' };
  }
  const pauseSign = label(pauseLabel(), '#b5541b');
  pauseSign.scale.set(4.2, 1.05, 1); pauseSign.visible = false; root.add(pauseSign);
  const simBadge = label(`${P4_MARK} · ${P4.title}`, '#37474f');
  simBadge.scale.set(5.2, 1.3, 1); simBadge.position.set(9.5, 4.4, 7.5); root.add(simBadge);

  let t = 0;
  let playing = false;
  let lastText = '';
  let coinClock = 0;
  let clock = 0;
  let lastState = null;

  const spotOf = (id) => V(WORK_SPOT[id][0], 0, WORK_SPOT[id][1]);
  const taskProgress = (s, step) => (s.state === 'done' ? 1 : s.state === 'working' ? Math.min(1, (t - step.startAt) / Math.max(0.1, step.payAt - step.startAt)) : 0);

  /** Applies the state of the simulation at time t to the site (idempotent). */
  function apply(state, S) {
    const by = Object.fromEntries(state.steps.map((s) => [s.id, s]));
    const conf = Object.fromEntries(P4.steps.map((s) => [s.id, s]));
    const progress = (id) => { const s = by[id]; return s.mode === 'by-the-day' ? (s.cap ? Math.min(1, s.paid / s.cap) : 0) : taskProgress(s, conf[id]); };
    // Setting out & excavation: the pit gets deeper with the stream, the earth pile grows; the backfill takes it back.
    const dig = progress('excavation');
    S.plug.visible = dig === 0;
    S.pit.visible = dig > 0;
    S.setDepth(Math.max(0.001, world.DEPTH * dig));
    S.pile.scale.setScalar(Math.max(0.001, dig * (1 - 0.7 * progress('backfill'))));
    S.ex.g.visible = by.excavation.state === 'flowing';
    if (S.ex.g.visible) { S.ex.g.position.set(-6.6, 0, 0); S.ex.working = true; }
    // Floor slab & walls: the mason pours the floor then raises the walls.
    const shell = progress('slab-walls');
    S.slab.visible = shell > 0; S.slab.scale.x = Math.max(0.001, Math.min(1, shell * 2));
    S.shell.visible = shell > 0.5;
    const h = Math.max(0.001, world.DEPTH * Math.max(0, (shell - 0.5) * 2));
    S.shell.scale.y = h; S.shell.position.y = -world.DEPTH + h / 2;
    // Plumbing & pressure test: the pipes run out.
    const pipes = progress('plumbing');
    for (const p of S.pipes) { p.visible = pipes > 0; p.scale.z = Math.max(0.001, pipes); }
    // Electrical: the two pool lights.
    const lit = by.electrical.state === 'done';
    // Liner & filling: liner and steps, then the water rises.
    const liner = progress('liner');
    S.liner.visible = liner > 0; S.liner.scale.x = Math.max(0.001, Math.min(1, liner * 2)); S.liner.position.x = 0;
    S.steps.visible = liner >= 0.5;
    const fill = Math.max(0, (liner - 0.5) * 2);
    S.water.visible = S.waterTop.visible = fill > 0;
    if (fill > 0) { const d = Math.max(0.001, (world.DEPTH - 0.18) * fill); S.water.scale.y = d; S.water.position.y = -world.DEPTH + d / 2; S.waterTop.position.y = -world.DEPTH + d + 0.005; }
    S.poolLights.forEach((l) => { l.visible = lit; l.material.emissiveIntensity = lit && fill > 0 ? 2 : 0; });
    // Plant room: filtration and heat pump with its fan.
    const plant = progress('plant-room');
    S.pad.visible = plant > 0;
    S.equip.forEach((e, i) => { e.visible = plant >= (i + 1) / (S.equip.length + 1); e.position.y = 0; });
    S.fanOn = by['plant-room'].state === 'done';
    // Coping, paving & garden: the garden grows with the stream (both landscapers).
    S.props.scale.setScalar(Math.max(0.001, progress('garden')));
  }

  /** Moves people toward their place: the artisan of a step at work from its start until it is paid. */
  function placePeople(state, dt) {
    const k = 1 - Math.exp(-2.5 * dt);
    const working = new Map();
    for (const s of state.steps) if (s.started && s.state !== 'done') working.set(s.artisan, s);
    for (const [name, p] of Object.entries(people)) {
      if (name === inc.replacementLabel && state.landscapers < 2) { p.g.visible = false; continue; }
      p.g.visible = true;
      const s = working.get(name);
      let to = p.home;
      if (s) to = spotOf(s.id);
      // The first landscaper leaves the site once his stream is stopped.
      if (name === inc.artisan && state.t >= inc.stoppedAt) to = V(16, 0, 14);
      const dx = to.x - p.g.position.x, dz = to.z - p.g.position.z;
      p.walking = Math.hypot(dx, dz) > 0.15;
      if (p.walking) { p.g.position.x += dx * k; p.g.position.z += dz * k; p.g.rotation.y = Math.atan2(dx, dz); }
      p.mode = s && (s.state === 'flowing' || s.state === 'working') && !p.walking ? 'work' : s?.paused ? 'wait' : 'idle';
      const sw = p.walking ? Math.sin(clock * 11) : 0;
      p.legL.rotation.x = sw * 0.6; p.legR.rotation.x = -sw * 0.6; p.armL.rotation.x = -sw * 0.5;
      p.g.position.y = p.walking ? Math.abs(Math.sin(clock * 11)) * 0.06 : 0;
      if (p.mode === 'work') p.arm.rotation.x = -1.3 + Math.sin(clock * 12) * 0.7;
      else if (p.mode === 'wait') p.arm.rotation.x = Math.sin(clock * 2) * 0.1;
      else p.arm.rotation.x = sw * 0.5;
    }
  }

  /** Truck: around a delivery time it drives in, drops the pallet, drives away. */
  function placeTruck(state) {
    const now = state.t;
    const i = state.deliveries.findIndex((x) => now >= x.at - 1.2 && now < x.at + 1.6);
    if (i < 0) { truck.visible = false; truck.moving = false; return; }
    truck.visible = true;
    const px = pallets[i].dropX;
    const d = state.deliveries[i];
    const u = (now - (d.at - 1.2)) / 2.8;
    const x = u < 0.43 ? THREE.MathUtils.lerp(-24, px - 1.5, THREE.MathUtils.smoothstep(u / 0.43, 0, 1))
      : u < 0.57 ? px - 1.5 : THREE.MathUtils.lerp(px - 1.5, 26, THREE.MathUtils.smootherstep((u - 0.57) / 0.43, 0, 1));
    const dx = x - truck.position.x;
    truck.position.x = x; truck.moving = Math.abs(dx) > 1e-3;
    truck.wheels?.forEach((w) => { w.rotation.z -= dx / 0.42; });
    truck.bed.rotation.z = u >= 0.43 && u < 0.57 ? 0.5 : 0;
  }

  function spawnCoin(stepId, to) {
    const c = coins.find((x) => x.life < 0);
    if (!c) return;
    c.visible = true; c.life = 0; c.stepId = stepId;
    c.from = stack.clone().add(V(rnd(-0.2, 0.2), 0, rnd(-0.15, 0.15))); c.to = to.clone().setY(1.3);
  }
  function stepCoins(dt, active) {
    for (const c of coins) {
      if (c.life < 0) continue;
      // The trickle stops dead: the coins of a stream that is no longer flowing vanish at once.
      if (!active.has(c.stepId)) { c.life = -1; c.visible = false; continue; }
      c.life += dt / 0.9;
      if (c.life >= 1) { c.life = -1; c.visible = false; sound.coin(); continue; }
      const e = c.life;
      c.position.lerpVectors(c.from, c.to, e);
      c.position.y += Math.sin(Math.PI * e) * 2.2;
      c.rotation.set(e * 9, 0, e * 4);
    }
  }

  function narrate(state) {
    const paused = state.steps.find((s) => s.paused);
    const flowing = state.steps.find((s) => s.flowing);
    const delivering = state.deliveries.find((d) => state.t >= d.at && state.t < d.at + 1.5);
    let text;
    if (state.finished) text = `${P4_MARK}. Eight steps, seven trades: ${fromMicro(state.spent)} of materials and ${fromMicro(state.paid)} of labour, ${fromMicro(state.budget)} ${TEST_UNIT} in all. The landscaper who stopped checking in was paused by Reactive, and a second landscaper finished the garden.`;
    else if (paused) text = `${P4_MARK} · Step ${paused.n} · ${paused.title}. ${pauseLabel()}: the coins stop, the landscaper keeps the ${fromMicro(paused.paid, 4)} ${TEST_UNIT} that flowed.`;
    else if (delivering) text = `${P4_MARK} · Delivery: ${delivering.label}. You bought it directly: ${fromMicro(delivering.amount)} ${TEST_UNIT} leave the vault.`;
    else if (flowing) text = `${P4_MARK} · Step ${flowing.n} · ${flowing.title}. The ${flowing.trade.toLowerCase()} is paid by the day: coins flow while the work goes on (${flowing.counter}).`;
    else {
      const next = state.steps.find((s) => s.state !== 'done');
      // The next step says its own payment mode: by the day (a stream, coins flow while the work goes on) or by the task.
      text = !next ? P4_MARK : next.mode === 'by-the-day'
        ? `${P4_MARK} · Step ${next.n} · ${next.title}. The ${next.trade.toLowerCase()} is paid by the day (${next.amountLabel}): coins flow while the work goes on.`
        : `${P4_MARK} · Step ${next.n} · ${next.title}. The ${next.trade.toLowerCase()} is paid by the task (${next.amountLabel}), once it is approved.`;
    }
    if (text !== lastText) { narr.textContent = text; lastText = text; }
  }

  /** Per-frame update of the scenario (dt in seconds of the demo). */
  function update(dt, particleShare = 1) {
    if (!root.visible) return;
    const S = getSite();
    clock += dt;
    if (playing) t = Math.min(end, t + dt);
    if (t >= end) playing = false;
    const state = runP4(P4, t);
    lastState = state;
    apply(state, S);
    placePeople(state, dt);
    placeTruck(state);
    pallets.forEach((p, i) => { const d = state.deliveries[i]; p.visible = d.delivered; p.tag.visible = d.delivered && state.t < d.at + 4; });
    // Trickle and counters of the streams.
    coinClock += dt;
    const every = 0.1 / Math.max(0.2, particleShare);
    const active = new Set();
    for (const s of state.steps.filter((x) => x.mode === 'by-the-day')) {
      const p = people[s.artisan];
      const ctr = counters[s.id];
      ctr.sprite.visible = Boolean(p?.g.visible && ['flowing', 'paused', 'stopped'].includes(s.state));
      if (p) ctr.sprite.position.set(p.g.position.x, 2.6, p.g.position.z);
      const txt = artisanCounter(s);
      if (ctr.text !== `${txt}${s.paused}`) { ctr.text = `${txt}${s.paused}`; ctr.sprite.material.map.dispose(); ctr.sprite.material.map = counterCanvas(txt, s.paused); }
      if (trickleActive(s) && playing) {
        active.add(s.id);
        if (p && coinClock >= every) spawnCoin(s.id, p.g.position);
      }
    }
    if (coinClock >= every) coinClock = 0;
    stepCoins(dt, active);
    const incNow = state.steps.find((s) => s.n === inc.step);
    const first = people[inc.artisan];
    pauseSign.visible = incNow.paused || (incNow.state === 'stopped' && state.landscapers < 2);
    if (pauseSign.visible) pauseSign.position.set(first.g.position.x, 3.5, first.g.position.z);
    const current = state.steps.find((s) => s.started && s.state !== 'done') ?? null;
    onStep(current ? [...current.groups] : [], state.steps.filter((s) => s.state === 'done').flatMap((s) => s.groups), current?.title ?? (state.finished ? 'done' : P4.steps[0].title));
    narrate(state);
  }

  return {
    root,
    show(on) { root.visible = on; for (const p of Object.values(people)) p.g.visible = on; if (!on) { for (const c of coins) { c.life = -1; c.visible = false; } truck.visible = false; } },
    play() { if (t >= end) t = 0; playing = true; lastText = ''; },
    pause() { playing = false; },
    restart() { t = 0; playing = true; lastText = ''; },
    isPlaying: () => playing,
    time: () => t,
    vaultText: () => (lastState ?? runP4(P4, 0)).vaultText,
    end,
    incidentStep: incStep.id,
    update,
    people,
  };
}
