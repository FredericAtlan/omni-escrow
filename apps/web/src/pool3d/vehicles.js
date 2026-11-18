// Vehicles of the trades (P1 and P4): every trade arrives by the road in its own vehicle (size, shape and colour of
// its own), parks, gets out, walks to its post, works, then walks back and drives away at the end of its step. Nobody
// queues on foot at the entrance. The delivery truck of the materials (scene.js buildTruck) is a separate vehicle and
// stays. Pure data and paths (no three import): buildVehicle receives the scene helpers of scene.js.

/** Road along the front of the garden (z), its two ends (x) and the parking bays along it. */
export const ROAD = Object.freeze({ z: 11.2, from: -30, to: 32, parkZ: 9.9 });
export const PHASES = Object.freeze(['road', 'park', 'alight', 'walkToPost', 'work', 'leave']);

/** One vehicle per trade: kind and shape distinct two by two; size [length, width, height] in metres. */
export const VEHICLES = Object.freeze({
  'Excavation crew': Object.freeze({ kind: 'small truck with mini-excavator', size: [5.2, 2.1, 2.4], shape: 'flatbed-excavator', color: 0xf2a900 }),
  'Pool builder': Object.freeze({ kind: 'crew-cab flatbed', size: [5.6, 2.0, 2.0], shape: 'crew-flatbed', color: 0x1e88e5 }),
  'Heating installer': Object.freeze({ kind: 'compact van', size: [4.2, 1.8, 1.9], shape: 'compact-van', color: 0xe53935 }),
  'New heating installer': Object.freeze({ kind: 'small hatchback', size: [3.8, 1.7, 1.5], shape: 'hatchback', color: 0x7e57c2 }),
  Mason: Object.freeze({ kind: 'mason van', size: [5.4, 2.0, 2.5], shape: 'high-roof-van', color: 0xd7ccc8 }),
  Plumber: Object.freeze({ kind: 'plumber light van', size: [4.6, 1.8, 2.0], shape: 'light-van', color: 0x1565c0 }),
  Electrician: Object.freeze({ kind: 'electrician utility', size: [4.4, 1.8, 1.8], shape: 'utility-ladder-rack', color: 0xffc107 }),
  'Liner fitter': Object.freeze({ kind: 'liner fitter van', size: [5.0, 1.9, 2.3], shape: 'box-van', color: 0x00838f }),
  Installer: Object.freeze({ kind: 'installer utility', size: [4.8, 1.9, 2.1], shape: 'utility-cage', color: 0x8e24aa }),
  Landscaper: Object.freeze({ kind: 'landscaper pickup', size: [5.3, 1.9, 1.8], shape: 'pickup-trailer', color: 0x558b2f }),
  'Second landscaper': Object.freeze({ kind: 'second landscaper tipper', size: [5.0, 2.0, 2.2], shape: 'tipper', color: 0x2e7d32 }),
});

const NAMES = Object.keys(VEHICLES);

/** Parking bay of a trade (x along the road), each its own. */
export function parkingOf(artisanId) {
  const i = NAMES.indexOf(artisanId);
  if (i < 0) throw new Error(`no vehicle for ${artisanId}`);
  return Object.freeze({ x: -14 + (i % 6) * 5.4, z: ROAD.parkZ - (i >= 6 ? 0 : 0) });
}

/** Default posts per step number (garden coordinates), used when the caller does not give one. */
const POSTS = Object.freeze([[0, 3], [-5.2, 3.2], [0, 3.0], [4.6, -3.2], [-4.6, -2.8], [5.2, -4.8], [-2.5, -2.8], [8.4, -2.6], [6.2, 5.6]]);

/**
 * Way of a trade for a step: ordered waypoints, one per phase road → park → alight → walkToPost → work → leave. No
 * 'queue' phase: the trade waits in its vehicle until its step starts.
 * @param {string} artisanId
 * @param {number} stepIndex step number (P1 1–5, P4 1–8)
 * @param {[number, number]} [post] where the work is done (x, z)
 */
export function arrivalPath(artisanId, stepIndex = 1, post = null) {
  if (!VEHICLES[artisanId]) throw new Error(`no vehicle for ${artisanId}`);
  const bay = parkingOf(artisanId);
  const [px, pz] = post ?? POSTS[stepIndex] ?? POSTS[0];
  return Object.freeze([
    Object.freeze({ phase: 'road', x: ROAD.from, z: ROAD.z, by: 'vehicle' }),
    Object.freeze({ phase: 'park', x: bay.x, z: bay.z, by: 'vehicle' }),
    Object.freeze({ phase: 'alight', x: bay.x + 1.3, z: bay.z - 1.2, by: 'foot' }),
    Object.freeze({ phase: 'walkToPost', x: px, z: pz, by: 'foot' }),
    Object.freeze({ phase: 'work', x: px, z: pz, by: 'foot' }),
    Object.freeze({ phase: 'leave', x: ROAD.to, z: ROAD.z, by: 'vehicle' }),
  ]);
}

/**
 * Where a trade stands with each of its steps in a state of the simulation (logic/stream-sim.js runP4 shape: steps with
 * artisan, firstArtisan, started, state, replacedBy): 'upcoming' (not started), 'active' (started, not finished) or
 * 'over' (done, or stopped / handed over to a replacement for the first trade of the incident step).
 */
export function tradeSteps(name, state) {
  const out = [];
  for (const s of state?.steps ?? []) {
    const first = s.firstArtisan ?? s.artisan;
    const replacement = s.replacedBy === name || (s.artisan === name && first !== name);
    if (first !== name && !replacement) continue;
    if (replacement) out.push(s.state === 'done' ? 'over' : 'active');
    else if (s.replacedBy || s.state === 'stopped' || s.state === 'done') out.push('over');
    else out.push(s.started ? 'active' : 'upcoming');
  }
  return out;
}

/**
 * True while the vehicle of a trade belongs on the site: it drives in when the first step of its trade starts, stays
 * parked between two of its steps, and drives away once all of its steps are over. Never on site before its first
 * step nor after its last one.
 */
export function vehicleOnSite(name, state) {
  const mine = tradeSteps(name, state);
  if (mine.includes('active')) return true;
  return mine.includes('over') && mine.includes('upcoming');
}

/** Puts a vehicle back at the start of the road, hidden (a new run of the 3D starts from there). */
export function resetVehicle(v) {
  v.visible = false;
  v.leaving = false;
  v.position.set(ROAD.from, 0, ROAD.z);
  return v;
}

/**
 * Builds the vehicle of a trade from primitives (scene.js helpers: THREE, box, cyl, M, RoundedBoxGeometry-free): body,
 * cab, wheels, and the part that tells it apart (mini-excavator, ladder rack, cage, trailer, tipper, high roof…).
 * @returns the group, with .wheels and .alight (local point where the driver gets out)
 */
export function buildVehicle(world, artisanId) {
  const { THREE, box, cyl, M } = world;
  const v = VEHICLES[artisanId];
  const [l, w, h] = v.size;
  const g = new THREE.Group();
  const paint = M(v.color, { roughness: 0.45, metalness: 0.25 });
  const dark = M(0x263238, { roughness: 0.8 });
  const glass = M(0x90caf9, { roughness: 0.1, metalness: 0.5 });
  const cabL = Math.min(1.8, l * 0.35);
  const wheels = [];
  for (const x of [-l / 2 + 0.8, l / 2 - 0.8]) for (const z of [-w / 2, w / 2]) {
    const wh = cyl(0.38, 0.38, 0.28, dark, g, x, 0.38, z, 14); wh.rotation.x = Math.PI / 2; wheels.push(wh);
  }
  // Cab at the front (+x), windscreen.
  box(cabL, h * 0.62, w, paint, g, l / 2 - cabL / 2, 0.45 + h * 0.31, 0);
  box(0.05, h * 0.28, w * 0.86, glass, g, l / 2 + 0.01, 0.45 + h * 0.45, 0);
  const rearL = l - cabL;
  const rx = -l / 2 + rearL / 2;
  switch (v.shape) {
    case 'flatbed-excavator': {
      box(rearL, 0.18, w, dark, g, rx, 0.7, 0);
      box(1.2, 0.5, 1.0, M(0xffb300), g, rx, 1.05, 0);
      const arm = box(1.5, 0.14, 0.14, M(0xffb300), g, rx - 0.7, 1.45, 0); arm.rotation.z = 0.5;
      box(0.35, 0.3, 0.5, dark, g, rx - 1.35, 1.1, 0);
      break;
    }
    case 'crew-flatbed': box(rearL, 0.16, w, M(0x9e9e9e), g, rx, 0.7, 0); box(0.8, h * 0.55, w, paint, g, l / 2 - cabL - 0.4, 0.45 + h * 0.28, 0); break;
    case 'compact-van': box(rearL, h * 0.75, w, paint, g, rx, 0.45 + h * 0.38, 0); break;
    case 'hatchback': box(rearL, h * 0.5, w, paint, g, rx, 0.45 + h * 0.25, 0); break;
    case 'high-roof-van': box(rearL, h, w, paint, g, rx, 0.45 + h / 2, 0); break;
    case 'light-van': box(rearL, h * 0.8, w, paint, g, rx, 0.45 + h * 0.4, 0); box(rearL * 0.9, 0.05, 0.25, M(0xffffff), g, rx, 0.45 + h * 0.45, w / 2 + 0.01); break;
    case 'utility-ladder-rack':
      box(rearL, h * 0.7, w, paint, g, rx, 0.45 + h * 0.35, 0);
      for (const z of [-0.3, 0.3]) box(rearL * 1.1, 0.05, 0.08, M(0xb0bec5, { metalness: 0.7 }), g, rx, 0.5 + h * 0.75, z);
      break;
    case 'box-van': box(rearL, h, w * 1.05, M(0xf5f5f5), g, rx, 0.45 + h / 2, 0); box(rearL, 0.3, w * 1.06, paint, g, rx, 0.45 + h * 0.6, 0); break;
    case 'utility-cage':
      box(rearL, 0.16, w, dark, g, rx, 0.7, 0);
      for (const x of [-rearL / 2 + 0.1, rearL / 2 - 0.1]) for (const z of [-w / 2 + 0.05, w / 2 - 0.05]) box(0.06, 0.9, 0.06, M(0x9e9e9e, { metalness: 0.7 }), g, rx + x, 1.2, z);
      break;
    case 'pickup-trailer':
      box(rearL, 0.5, w, paint, g, rx, 0.75, 0);
      box(2.0, 0.4, w * 0.9, M(0x6d4c41), g, -l / 2 - 1.3, 0.55, 0);
      break;
    case 'tipper': { const bed = box(rearL, 0.7, w, M(0x9e9e9e), g, rx, 1.0, 0); bed.rotation.z = -0.08; break; }
    default: box(rearL, h * 0.7, w, paint, g, rx, 0.45 + h * 0.35, 0);
  }
  g.wheels = wheels;
  g.userData.tip = `${artisanId} · ${v.kind}`;
  return g;
}
