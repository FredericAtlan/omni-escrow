// Scenario P4 in 3D, "I buy the kit and hire the trades" (Simulated): the 8 steps of config/stream-scenarios.json, the
// 7 artisans and the 8 deliveries of materials (a truck drives in and drops a pallet; the material leaves the vault).
// Artisans paid continuously get a continuous trickle of gold coins from the stack to them while their stream flows, with
// a counter in test USDC over their head; the trickle stops dead at the pause (coins in flight vanish), the sign
// "Paused by Reactive · no check-in" shows, then a second landscaper finishes the job. Driven by the clock of the
// simulation: every frame, the state at time t (logic/stream-sim.js runP4) is applied to the scene.
// No static import of three: the scene API (world.THREE) brings it, so the pure helpers below load under node --test.
import { P4 } from '../logic/stream-scenarios.js';
import { counterText, pauseLabel, runP4, scenarioEnd } from '../logic/stream-sim.js';
import { fromMicro, TEST_UNIT } from '../logic/token-amount.js';
import { SIMULATED } from './scenarios-3d.js';
import { p4Run } from './run-data.js';
import { duoAmount } from './duos.js';
import { arrivalPath, buildVehicle, parkingOf, resetVehicle, ROAD, vehicleOnSite } from './vehicles.js';

/** 'Simulated' while P4R is not recorded; the 'Real run' badge of the recorded run otherwise (run-data.js). */
export const P4_MARK = p4Run.simulated ? SIMULATED : p4Run.view.badge;

/**
 * What the paused trade keeps, as the narration says it: in the recorded run, the stream's figure in the record (the
 * phones of the pause show the same, duos.js); in the simulation, what flowed in it (four decimals).
 */
export function pauseKeptText(step, run = p4Run) {
  const c = run.simulated ? null : run.contracts.find((x) => x.mode === 'stream' && x.step === step.n && !x.relocked);
  return c ? duoAmount(c.paid) : fromMicro(step.paid, 4);
}

/** Seconds of the step 0 'Deposit' at the start of P4, before the first trade (the sim clock waits at 0). */
export const DEPOSIT_SECONDS = 3;

/**
 * Step 0 'Deposit' at share u (0 to 1) of its animation: the homeowner pours the budget into the vault, nobody is
 * paid. 'Vault 1.00 of 1.00' once full.
 */
export function depositState(u, scenario = P4) {
  const k = Math.max(0, Math.min(1, Number(u) || 0));
  const budget = runP4(scenario, 0).budget;
  const inVault = Math.round(budget * k);
  return Object.freeze({
    index: 0, title: 'Deposit', from: 'Homeowner', to: 'vault', amount: fromMicro(budget), vaultMicro: inVault, budgetMicro: budget,
    paidToTrades: 0, text: `Vault ${fromMicro(inVault)} of ${fromMicro(budget)}`, done: k >= 1,
  });
}

/**
 * Clocks of P4 (t: the simulation, dep: the step 0 'Deposit') when the scene is shown or played. A run that starts
 * from zero always replays the deposit: when the scene becomes visible (show(true) after show(false), e.g. back from the
 * planning) or is played while the simulation is still at 0, a finished deposit clock goes back to 0. A run at its end
 * starts over (deposit included); a run in progress (t > 0, or a deposit half poured) goes on where it was.
 * @param {{ t: number, dep: number, end: number }} clock
 * @param {{ on?: boolean, wasVisible?: boolean, play?: boolean }} event
 */
export function clockOnStart({ t, dep, end }, { on = true, wasVisible = true, play = false } = {}) {
  if (play && t >= end) return Object.freeze({ t: 0, dep: 0 });
  const starting = play || (on && !wasVisible);
  if (starting && t <= 0 && dep >= DEPOSIT_SECONDS) return Object.freeze({ t: 0, dep: 0 });
  return Object.freeze({ t, dep });
}

/** What a trade does, shown when the pointer is on it: its steps and how it is paid (the incident for the landscapers). */
export function personTip(name, scenario = P4) {
  const inc = scenario.incident;
  if (name === inc.replacementLabel) {
    const step = scenario.steps.find((x) => x.n === inc.step);
    const first = inc.artisan.toLowerCase();
    return `${name} · ${step.title} · paid continuously, hired after Reactive paused the first ${first}`;
  }
  const own = scenario.steps.filter((x) => x.artisan === name);
  const how = [...new Set(own.map((x) => (x.mode === 'by-the-day' ? 'continuously' : 'per task')))].join(' and ');
  const extra = name === inc.artisan ? ` · paused by Reactive: ${inc.reason}` : '';
  return `${name} · ${own.map((x) => x.title).join(', ')} · paid ${how}${extra}`;
}

/** What a delivered pallet is, shown when the pointer is on it. */
export function materialTip(m) {
  return `${m.label} · for step ${m.step} · bought directly, ${m.amount} ${TEST_UNIT}`;
}

/**
 * Share of a delivered pallet still on site (1 = whole, 0 = used up): it shrinks while its step is built and is gone
 * once the step is done. Step paid continuously: what its stream has paid out of its cap; task: the time of its work.
 */
export function materialLeft(delivered, step, conf, t) {
  if (!delivered || !step) return delivered ? 1 : 0;
  if (step.state === 'done') return 0;
  if (!step.started) return 1;
  if (step.mode === 'by-the-day') return step.cap ? Math.max(0, 1 - step.paid / step.cap) : 1;
  const span = Math.max(0.1, Number(conf.payAt) - Number(conf.startAt));
  return Math.max(0, Math.min(1, 1 - (t - Number(conf.startAt)) / span));
}

/** How many of the n items of a pallet are still on it for a share left (0 to 1): all while whole, none once used. */
export function piecesLeft(n, left) {
  if (left <= 0) return 0;
  if (left >= 1) return n;
  return Math.max(0, Math.min(n, Math.ceil(n * left)));
}

/**
 * State of each contract of the recorded run (run-data.js p4Run.contracts) at a moment of the 3D simulation:
 * 'active' while its step works or its stream flows, 'paid' / 'settled' once done, 'paused' then 'stopped' for the
 * landscaper who stopped checking in; the replacement stream starts once the second landscaper is hired.
 */
export function contractStatus(contract, state, scenario = P4) {
  const step = state?.steps?.find((x) => x.n === contract.step);
  if (!step) return '';
  const inc = scenario.incident;
  if (contract.step === inc.step && contract.mode === 'stream') {
    const first = !contract.relocked;
    if (first) return step.replacedBy ? 'stopped' : step.paused ? 'paused' : step.started ? 'active' : '';
    if (!step.replacedBy) return '';
    return step.state === 'done' ? 'settled' : 'active';
  }
  if (step.state === 'done') return contract.mode === 'stream' ? 'settled' : 'paid';
  return step.started ? 'active' : '';
}

/** True only while the stream of a step paid continuously flows: false at the pause, at the stop and for a task. */
export function trickleActive(stream) {
  return Boolean(stream) && stream.mode === 'by-the-day' && stream.state === 'flowing' && !stream.paused;
}

/** Counter over an artisan paid continuously: '0.0737 / 0.10 test USDC'. */
export function artisanCounter(step) {
  return counterText(step.paid, step.cap);
}

/**
 * Model of the P4 scene at time t, without WebGL: what the 3D scene draws. One coin emitter per step paid continuously
 * (active only while its stream flows, inactive from the pause), one counter in test USDC per artisan paid continuously,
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
const dropSpot = (i) => [-11.5 + i * 2.6, 7.2];

/**
 * @param {object} world the scene API of scene.js
 * @param {{ sound: { coin(): void }, narr: HTMLElement, onStep: (groups: string[], done: string[], title: string) => void, getSite: () => object }} o
 */
export function createStreams3D(world, { sound, narr, onStep, getSite }) {
  const { THREE, scene, mesh, box, cyl, M, mat, label, keepReadable, person, dance, stopDance, buildTruck, vaultPos, V, rnd } = world;
  const root = new THREE.Group();
  root.userData.container = true; // replay.js hides what is inside, never the whole scenario
  root.visible = false;
  scene.add(root);
  const end = scenarioEnd(P4);
  const inc = P4.incident;
  const incStep = P4.steps.find((s) => s.n === inc.step);

  // People: the seven artisans and the second landscaper. Nobody queues at the gate: each one comes by the road in
  // its own vehicle (vehicles.js), parks, gets out, walks to its post, and drives away at the end of its step.
  const names = [...new Set(P4.steps.map((s) => s.artisan)), inc.replacementLabel];
  const people = {};
  const vehicles = {};
  names.forEach((name) => {
    const p = person(LOOK[name] ?? { shirt: 0x6d4c41 });
    const bay = parkingOf(name);
    const out = arrivalPath(name, 1)[2];
    p.g.position.set(out.x, 0, out.z);
    p.home = new THREE.Vector3(out.x, 0, out.z);
    p.g.visible = false;
    p.g.userData.tip = personTip(name);
    people[name] = p;
    const v = buildVehicle(world, name);
    v.position.set(ROAD.from, 0, ROAD.z);
    v.visible = false;
    v.bay = bay;
    root.add(v);
    vehicles[name] = v;
  });
  /**
   * Vehicle of a trade: on site (drives in along the road, parks) from its first step until its last one is done,
   * then drives away. Returns true once parked (its driver may get out).
   */
  function placeVehicle(name, onSite, dt) {
    const v = vehicles[name];
    const k = 1 - Math.exp(-1.6 * dt);
    if (onSite) {
      if (!v.visible) { v.visible = true; v.position.set(ROAD.from, 0, ROAD.z); v.leaving = false; }
      const tx = v.bay.x, tz = v.position.x > tx - 1.5 ? v.bay.z : ROAD.z;
      const dx = tx - v.position.x;
      v.position.x += dx * k; v.position.z += (tz - v.position.z) * k;
      v.wheels.forEach((w) => { w.rotation.y -= (dx * k) / 0.38; });
      return Math.abs(dx) < 0.3;
    }
    if (!v.visible) return false;
    v.leaving = true;
    v.position.z += (ROAD.z - v.position.z) * k;
    v.position.x += Math.max(0.05, (ROAD.to - v.position.x) * k * 0.6);
    if (v.position.x > ROAD.to - 1) v.visible = false;
    return false;
  }

  // What each pallet carries, recognisable at a glance (the tooltip names it): kit panels, cement bags and rebar,
  // PVC pipes, a cable drum, the liner roll, the sand filter and its pump, the heat pump, slabs and plants.
  function materialModel(id, g) {
    const on = 0.12;
    const MODELS = {
      'pool-kit': () => {
        for (let k = 0; k < 4; k++) box(0.95, 0.06, 0.75, M(0xb0bec5, { metalness: 0.4, roughness: 0.4 }), g, 0, on + 0.04 + k * 0.07, 0);
        for (const x of [-0.3, 0, 0.3]) cyl(0.06, 0.06, 0.12, M(0x263238), g, x, on + 0.37, 0.2, 10);
      },
      concrete: () => {
        for (const [x, z, y] of [[-0.25, -0.15, 0], [0.25, -0.15, 0], [-0.25, 0.2, 0], [0.25, 0.2, 0], [0, 0.02, 0.18]]) {
          const b = box(0.42, 0.16, 0.3, M(0xe8e0cc, { roughness: 1 }), g, x, on + 0.09 + y, z); b.rotation.y = x * 0.4;
        }
        for (let k = 0; k < 5; k++) { const r = cyl(0.015, 0.015, 1.05, M(0x6d4c41, { metalness: 0.6, roughness: 0.5 }), g, -0.35 + k * 0.03, on + 0.42, 0.33, 6); r.rotation.z = Math.PI / 2; }
        mesh(new THREE.ConeGeometry(0.28, 0.25, 12), M(0x9e9e9e, { roughness: 1, flatShading: true }), g, 0.62, 0.12, 0);
      },
      pipes: () => {
        for (let r = 0; r < 3; r++) for (let c = 0; c < 4 - r; c++) {
          const pi = cyl(0.06, 0.06, 1.0, M(0xf5f5f5, { roughness: 0.35 }), g, -0.2 + c * 0.13 + r * 0.065, on + 0.07 + r * 0.11, 0, 12); pi.rotation.z = Math.PI / 2;
        }
        const el = mesh(new THREE.TorusGeometry(0.1, 0.045, 8, 12, Math.PI / 2), M(0xeceff1), g, 0.3, on + 0.1, 0.3); el.rotation.x = Math.PI / 2;
      },
      cable: () => {
        const drum = new THREE.Group(); drum.position.set(-0.1, on + 0.35, 0); drum.rotation.x = Math.PI / 2; g.add(drum);
        cyl(0.34, 0.34, 0.05, mat.wood, drum, 0, -0.2, 0, 20); cyl(0.34, 0.34, 0.05, mat.wood, drum, 0, 0.2, 0, 20);
        cyl(0.26, 0.26, 0.36, M(0xff6f00, { roughness: 0.6 }), drum, 0, 0, 0, 20);
        box(0.22, 0.26, 0.12, M(0x90a4ae), g, 0.38, on + 0.13, 0.25);
        for (const x of [0.32, 0.44]) cyl(0.04, 0.04, 0.05, M(0xfff59d, { emissive: 0xfff176, emissiveIntensity: 0.5 }), g, x, on + 0.03, -0.25, 10);
      },
      liner: () => {
        const roll = cyl(0.22, 0.22, 0.95, M(0x29b6f6, { roughness: 0.5 }), g, 0, on + 0.22, 0, 20); roll.rotation.z = Math.PI / 2;
        const band = cyl(0.225, 0.225, 0.12, M(0x0d47a1), g, 0, on + 0.22, 0, 20); band.rotation.z = Math.PI / 2;
      },
      'pump-filter': () => {
        cyl(0.22, 0.24, 0.5, M(0x1565c0, { roughness: 0.4 }), g, -0.2, on + 0.25, 0, 18);
        mesh(new THREE.SphereGeometry(0.22, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), M(0x1565c0, { roughness: 0.4 }), g, -0.2, on + 0.5, 0);
        cyl(0.05, 0.05, 0.12, M(0x212121), g, -0.2, on + 0.75, 0, 8);
        const motor = cyl(0.11, 0.11, 0.3, M(0x607d8b, { metalness: 0.5 }), g, 0.25, on + 0.15, 0, 14); motor.rotation.z = Math.PI / 2;
        cyl(0.1, 0.1, 0.12, M(0x546e7a), g, 0.25, on + 0.32, 0, 12);
      },
      'heat-pump': () => {
        box(0.85, 0.55, 0.38, M(0xfafafa, { roughness: 0.4 }), g, 0, on + 0.28, 0);
        const grill = cyl(0.19, 0.19, 0.02, M(0x37474f), g, 0.15, on + 0.28, 0.2, 20); grill.rotation.x = Math.PI / 2;
        box(0.18, 0.08, 0.02, M(0x4fc3f7, { emissive: 0x4fc3f7, emissiveIntensity: 0.6 }), g, -0.25, on + 0.42, 0.2);
      },
      paving: () => {
        for (let k = 0; k < 5; k++) box(0.8, 0.05, 0.5, M(k % 2 ? 0xe9dcc0 : 0xdccaa5, { roughness: 0.95 }), g, -0.05, on + 0.03 + k * 0.055, -0.1);
        for (const x of [-0.3, 0.05, 0.35]) {
          cyl(0.09, 0.07, 0.14, M(0xa1543a, { roughness: 0.9 }), g, x, on + 0.07, 0.3, 10);
          mesh(new THREE.SphereGeometry(0.13, 10, 8), M(0x43a047, { roughness: 0.9, flatShading: true }), g, x, on + 0.24, 0.3);
        }
      },
    };
    (MODELS[id] ?? (() => box(0.9, 0.45, 0.7, M(0xc9a26d, { roughness: 0.9 }), g, 0, 0.36, 0)))();
  }

  // Truck of the deliveries and the pallets it drops (one per material).
  const truck = buildTruck(root);
  truck.position.set(-24, 0, 9.2);
  const pallets = P4.materials.map((m, i) => {
    const g = new THREE.Group();
    const [x, z] = dropSpot(i);
    g.position.set(x, 0, z);
    box(1.1, 0.12, 0.9, mat.wood, g, 0, 0.06, 0);
    const first = g.children.length;
    materialModel(m.id, g);
    // The items on the pallet, in the order they were stacked: the last one is used first.
    g.pieces = g.children.slice(first);
    const tag = label(m.label, '#5d4037');
    tag.scale.set(1.3, 0.33, 1); tag.position.y = 0.9; tag.visible = false; g.add(tag);
    g.tag = tag;
    g.userData.tip = materialTip(m);
    g.dropX = x;
    g.scale.setScalar(2);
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

  // Counter over each artisan paid continuously, and the pause sign.
  const counters = {};
  // The bubble above a trade paid continuously (lot 4b): what it earned so far, and under it whether it checked in today.
  const counterCanvas = (text, paused, line2 = '') => {
    // Twice its layout size (640 × 192): sharp up close.
    const c = document.createElement('canvas'); c.width = 1280; c.height = 384;
    const g = c.getContext('2d'); g.scale(2, 2);
    g.fillStyle = paused ? '#b5541b' : '#14231b'; g.beginPath(); g.roundRect(4, 4, 632, line2 ? 184 : 120, 40); g.fill();
    g.fillStyle = '#ffd24a'; g.textAlign = 'center'; g.textBaseline = 'middle';
    let fs = 46; do { g.font = `bold ${fs}px system-ui, sans-serif`; fs -= 2; } while (g.measureText(text).width > 590 && fs > 24);
    g.fillText(text, 320, 66);
    if (line2) { g.fillStyle = '#ffffff'; g.font = '600 36px system-ui, sans-serif'; g.fillText(line2, 320, 140); }
    const tx = new THREE.CanvasTexture(c); tx.colorSpace = THREE.SRGBColorSpace; return tx;
  };
  for (const s of P4.steps.filter((x) => x.mode === 'by-the-day')) {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: counterCanvas(counterText(0, 1), false), depthTest: false }));
    sprite.scale.set(4.2, 1.26, 1); sprite.renderOrder = 11; sprite.visible = false; root.add(sprite); keepReadable(sprite);
    counters[s.id] = { sprite, text: '' };
  }
  const pauseSign = label(pauseLabel(), '#b5541b');
  pauseSign.scale.set(5.2, 1.3, 1); pauseSign.visible = false; root.add(pauseSign); keepReadable(pauseSign);

  let t = 0;
  let dep = DEPOSIT_SECONDS; // step 0 'Deposit' clock: replayed from 0 by restart()
  let playing = false;
  /** During the deposit no trade is on site: every vehicle that was there drives away. */
  const placeVehicleIdle = (dt) => { for (const name of Object.keys(vehicles)) placeVehicle(name, false, dt); };
  let lastText = '';
  let coinClock = 0;
  let clock = 0;
  let lastState = null;

  const spotOf = (id) => V(WORK_SPOT[id][0], 0, WORK_SPOT[id][1]);
  const taskProgress = (s, step) => (s.state === 'done' ? 1 : s.state === 'working' ? Math.min(1, (t - step.startAt) / Math.max(0.1, step.payAt - step.startAt)) : 0);

  /** Applies the state of the simulation at time t to the site (idempotent). */
  function apply(state, S) {
    // The gold stack is the budget: it goes down with the vault (top ingots first) and is gone when nothing is left.
    if (S.ingots?.length) {
      const all = S.ingots.length;
      const keep = state.vaultLeft <= 0 || !state.budget ? 0 : Math.ceil((all * state.vaultLeft) / state.budget);
      S.ingots.forEach((o, i) => { o.visible = i < keep; });
    }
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
    S.moreLoungers.visible = true;
  }

  /** Moves people toward their place: the artisan of a step at work from its start until it is paid. */
  function placePeople(state, dt) {
    const k = 1 - Math.exp(-2.5 * dt);
    const working = new Map();
    for (const s of state.steps) if (s.started && s.state !== 'done') working.set(s.artisan, s);
    for (const [name, p] of Object.entries(people)) {
      // A phone moment (replay.js sets mode 'phone'): the trade stands still and stays in view beside its phone, as in
      // P1, instead of walking back to its vehicle once paid (20/11). Its vehicle waits for it.
      if (p.mode === 'phone') {
        placeVehicle(name, true, dt);
        p.g.visible = true; p.walking = false; p.g.position.y = 0;
        p.legL.rotation.x = p.legR.rotation.x = p.armL.rotation.x = 0;
        continue;
      }
      if (name === inc.replacementLabel && state.landscapers < 2) { p.g.visible = false; placeVehicle(name, false, dt); continue; }
      const s = working.get(name);
      // The vehicle is on site from the start of the first step of its trade to the end of its last one
      // (vehicleOnSite, from the state of the steps). Once its steps are over, the trade walks back to the vehicle
      // (boarding), gets in, and only then the vehicle drives away.
      const onSite = vehicleOnSite(name, state);
      const boarding = !onSite && p.g.visible;
      const parked = placeVehicle(name, onSite || boarding, dt);
      if (!p.g.visible) {
        if (!(onSite && s && parked)) continue;
        p.g.position.copy(p.home);
      }
      p.g.visible = true;
      let to = p.home;
      if (s && onSite) to = spotOf(s.id);
      const dx = to.x - p.g.position.x, dz = to.z - p.g.position.z;
      p.walking = Math.hypot(dx, dz) > 0.15;
      if (p.walking) { p.g.position.x += dx * k; p.g.position.z += dz * k; p.g.rotation.y = Math.atan2(dx, dz); }
      // Back at the vehicle with no step in progress: the trade gets in and is hidden until one of its steps starts
      // (between two steps the vehicle stays parked; once all its steps are over, it leaves on the next frames).
      if ((!s || !onSite) && !p.walking) { p.g.visible = false; continue; }
      p.mode = s && (s.state === 'flowing' || s.state === 'working') && !p.walking ? 'work' : s?.paused ? 'wait' : 'idle';
      // The job is done: the trades still on site dance with the homeowner.
      if (state.finished && !p.walking) p.mode = 'dance';
      if (p.mode !== 'dance') stopDance(p);
      const sw = p.walking ? Math.sin(clock * 11) : 0;
      p.legL.rotation.x = sw * 0.6; p.legR.rotation.x = -sw * 0.6; p.armL.rotation.x = -sw * 0.5;
      p.g.position.y = p.walking ? Math.abs(Math.sin(clock * 11)) * 0.06 : 0;
      if (p.mode === 'work') p.arm.rotation.x = -1.3 + Math.sin(clock * 12) * 0.7;
      else if (p.mode === 'wait') p.arm.rotation.x = Math.sin(clock * 2) * 0.1;
      else if (p.mode === 'dance') dance(p);
      else p.arm.rotation.x = sw * 0.5;
      if (p.mode !== 'dance') p.arm.rotation.z = p.armL.rotation.z = 0;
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
    const x = u < 0.43 ? THREE.MathUtils.lerp(-24, px - 2.6, THREE.MathUtils.smoothstep(u / 0.43, 0, 1))
      : u < 0.57 ? px - 2.6 : THREE.MathUtils.lerp(px - 2.6, 26, THREE.MathUtils.smootherstep((u - 0.57) / 0.43, 0, 1));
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
    else if (paused) text = `${P4_MARK} · Step ${paused.n} · ${paused.title}. ${pauseLabel()}: the coins stop, the landscaper keeps the ${pauseKeptText(paused)} ${TEST_UNIT} that flowed.`;
    else if (delivering) text = `${P4_MARK} · Delivery: ${delivering.label}. You bought it directly: ${fromMicro(delivering.amount)} ${TEST_UNIT} leave the vault.`;
    else if (flowing) text = `${P4_MARK} · Step ${flowing.n} · ${flowing.title}. The ${flowing.trade.toLowerCase()} is paid continuously: coins flow while the work goes on (${flowing.counter}).`;
    else {
      const next = state.steps.find((s) => s.state !== 'done');
      // The next step says its own payment mode: continuously (a stream, coins flow while the work goes on) or per task.
      text = !next ? P4_MARK : next.mode === 'by-the-day'
        ? `${P4_MARK} · Step ${next.n} · ${next.title}. The ${next.trade.toLowerCase()} is paid continuously (${next.amountLabel}): coins flow while the work goes on.`
        : `${P4_MARK} · Step ${next.n} · ${next.title}. The ${next.trade.toLowerCase()} is paid per task (${next.amountLabel}), once it is approved.`;
    }
    if (text !== lastText) { narr.textContent = text; lastText = text; }
  }

  /** Per-frame update of the scenario (dt in seconds of the demo). */
  function update(dt, particleShare = 1) {
    if (!root.visible) return;
    const S = getSite();
    clock += dt;
    // Step 0 'Deposit' first: the sim clock waits at 0 while the homeowner fills the vault (nobody is paid).
    if (playing) { if (dep < DEPOSIT_SECONDS) dep = Math.min(DEPOSIT_SECONDS, dep + dt); else t = Math.min(end, t + dt); }
    if (t >= end) playing = false;
    const state = runP4(P4, t);
    lastState = state;
    apply(state, S);
    if (dep < DEPOSIT_SECONDS) {
      const d = depositState(dep / DEPOSIT_SECONDS);
      // The gold stack fills up with the deposit, bottom ingots first.
      if (S.ingots?.length) {
        const keep = Math.ceil((S.ingots.length * d.vaultMicro) / Math.max(1, d.budgetMicro));
        S.ingots.forEach((o, i) => { o.visible = i < keep; });
      }
      placeVehicleIdle(dt);
      onStep([], [], d.title);
      const text = `${P4_MARK} · Step 0 · Deposit. The homeowner puts the budget in the vault before the first trade: ${d.text} ${TEST_UNIT}. Nobody is paid yet.`;
      if (text !== lastText) { narr.textContent = text; lastText = text; }
      return;
    }
    placePeople(state, dt);
    placeTruck(state);
    // The items leave the pallet one by one while its step uses them (top of the stack first); the empty pallet goes
    // once the step is done.
    pallets.forEach((p, i) => {
      const d = state.deliveries[i];
      const m = P4.materials[i];
      const left = materialLeft(d.delivered, state.steps.find((x) => x.n === m.step), P4.steps.find((x) => x.n === m.step), state.t);
      p.visible = left > 0;
      const keep = piecesLeft(p.pieces.length, left);
      p.pieces.forEach((o, k) => { o.visible = k < keep; });
      p.tag.visible = p.visible && state.t < d.at + 4;
    });
    // Trickle and counters of the streams.
    coinClock += dt;
    const every = 0.1 / Math.max(0.2, particleShare);
    const active = new Set();
    for (const s of state.steps.filter((x) => x.mode === 'by-the-day')) {
      const p = people[s.artisan];
      const ctr = counters[s.id];
      ctr.sprite.visible = Boolean(p?.g.visible && ['flowing', 'paused', 'stopped'].includes(s.state));
      if (p) ctr.sprite.position.set(p.g.position.x, 2.6, p.g.position.z);
      const txt = `earned ${artisanCounter(s)}`;
      const line2 = s.paused ? '⏸ no check-in · paused by Reactive' : s.state === 'flowing' ? '✓ checked in today' : '';
      if (ctr.text !== `${txt}${line2}`) { ctr.text = `${txt}${line2}`; ctr.sprite.material.map.dispose(); ctr.sprite.material.map = counterCanvas(txt, s.paused, line2); }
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
    // People are on site only once their vehicle has parked: show() hides them all, their vehicles too.
    show(on) { ({ t, dep } = clockOnStart({ t, dep, end }, { on, wasVisible: root.visible })); root.visible = on; for (const p of Object.values(people)) p.g.visible = false; for (const v of Object.values(vehicles)) resetVehicle(v); if (!on) { for (const c of coins) { c.life = -1; c.visible = false; } truck.visible = false; } },
    play() { ({ t, dep } = clockOnStart({ t, dep, end }, { play: true })); playing = true; lastText = ''; },
    pause() { playing = false; },
    restart() { t = 0; dep = 0; playing = true; lastText = ''; },
    isPlaying: () => playing,
    time: () => t,
    /** True while the step 0 'Deposit' plays (before the first trade). */
    inDeposit: () => root.visible && dep < DEPOSIT_SECONDS,
    vehicles,
    vaultText: () => (dep < DEPOSIT_SECONDS ? depositState(dep / DEPOSIT_SECONDS).text : (lastState ?? runP4(P4, 0)).vaultText),
    end,
    incidentStep: incStep.id,
    update,
    people,
    /** State of the simulation at the last frame (contracts list of the page). */
    state: () => lastState ?? runP4(P4, t),
    /** A trade of the scenario (its figure), for the phone moments of replay.js. */
    person: (name) => people[name] ?? null,
    /** Objects that show a tip under the pointer: the visible people and the delivered pallets. */
    pickables: () => (root.visible ? [...Object.values(people).map((p) => p.g), ...pallets].filter((o) => o.visible) : []),
  };
}
