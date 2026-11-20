// 3D scene of the pool project: renderer, sky and light, garden, house, budget vault and its 20 gold ingots, stage
// signposts, characters, vehicles (excavator, truck), the pool site and the wind. Procedural: every object is built in
// code, except the realistic people (people.js, apps/web/assets/people). Rendering functions of the validated design prototype (docs/design/pool-3d-prototype.html),
// moved here as they are; only the data source changed (run-data.js instead of values written in the page).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { danceFrame, stopDance } from './dance.js';
import { loadPeople, modelFor, PARTY_PEOPLE, rigPerson, SITE_PEOPLE, syncRig } from './people.js';

/**
 * Builds the scene in `container`.
 * @param {{ container: HTMLElement, mobile: boolean, speed: number, steps: Array<object>, titleOf: (s: object) => string,
 *   signRange: string }} options steps: the run (each with id, stage, …), titleOf: title of a signpost, signRange:
 *   '#180 – #185' for the project sign.
 */
export function createScene({ container, mobile, speed, steps, titleOf, signRange }) {
  const SPEED = speed;
  const RUN = steps;
  const { Vector3, Group } = THREE;
  const V = (x, y, z) => new Vector3(x, y, z);

  // ---------- renderer, sky, light ----------
  const renderer = new THREE.WebGLRenderer({ antialias: !mobile });
  renderer.setPixelRatio(Math.min(devicePixelRatio, mobile ? 1.5 : 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = mobile ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  container.appendChild(renderer.domElement);
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; scene.environmentIntensity = 0.55;

  const tex = (w, h, draw, rx = 1, ry = 1) => {
    const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(rx, ry); t.anisotropy = 4; return t;
  };
  const rnd = (a, b) => a + Math.random() * (b - a);
  // Sky: a gradient drawn on a canvas, redrawn by setDusk() (time of day, see below).
  const skyCanvas = document.createElement('canvas'); skyCanvas.width = 128; skyCanvas.height = 256;
  scene.background = new THREE.CanvasTexture(skyCanvas); scene.background.colorSpace = THREE.SRGBColorSpace;
  scene.fog = new THREE.Fog(0xdcefee, 38, 85);
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 200);
  const HOME = { pos: V(15, 14, 19), target: V(0, 0, 0) };
  camera.position.copy(HOME.pos);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true; controls.maxPolarAngle = 1.35; controls.minDistance = 5; controls.maxDistance = 45;
  const hemi = new THREE.HemisphereLight(0xdff1ff, 0x5d7f4a, 0.9); scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xfff1dc, 2.7); sun.position.set(12, 20, 9); sun.castShadow = true;
  sun.shadow.mapSize.set(mobile ? 1024 : 2048, mobile ? 1024 : 2048); sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -23, right: 23, top: 23, bottom: -23 });
  scene.add(sun);

  // Time of day: setDusk(0) is the day, setDusk(1) the sunset (the sun goes down in the west, the sky turns orange
  // and pink, the light warms up and dims). Sky, fog, sun and fill light blend between the two.
  const C = (h) => new THREE.Color(h);
  const DAY = { sky: ['#6fb7e3', '#9fd0ec', '#cfe9f2', '#eef6ef'], fog: C(0xdcefee), sun: C(0xfff1dc), hemiSky: C(0xdff1ff), hemiGround: C(0x5d7f4a) };
  const DUSK = { sky: ['#1f2760', '#a4568a', '#f2844c', '#ffcf86'], fog: C(0xe9a07e), sun: C(0xff8a3d), hemiSky: C(0xffb08a), hemiGround: C(0x3c3a52) };
  const SUN_DAY = V(12, 20, 9), SUN_DUSK = V(-24, 4, 4);
  const mix = (a, b, k) => C(a).lerp(C(b), k).getStyle();
  let dusk = -1;
  function setDusk(k) {
    k = Math.min(1, Math.max(0, k));
    if (k === dusk) return; dusk = k;
    const g = skyCanvas.getContext('2d'), w = skyCanvas.width, h = skyCanvas.height;
    const gr = g.createLinearGradient(0, 0, 0, h);
    [0, .5, .75, 1].forEach((at, i) => gr.addColorStop(at, mix(DAY.sky[i], DUSK.sky[i], k)));
    g.fillStyle = gr; g.fillRect(0, 0, w, h);
    if (k > 0) { // the low sun glows on the horizon, on the west side
      const glow = g.createRadialGradient(w * .2, h * .86, 0, w * .2, h * .86, h * .45);
      glow.addColorStop(0, `rgba(255,214,140,${.9 * k})`); glow.addColorStop(1, 'rgba(255,214,140,0)');
      g.fillStyle = glow; g.fillRect(0, 0, w, h);
    }
    scene.background.needsUpdate = true;
    scene.fog.color.copy(DAY.fog).lerp(DUSK.fog, k);
    sun.color.copy(DAY.sun).lerp(DUSK.sun, k); sun.intensity = lerp(2.7, 1.5, k);
    sun.position.lerpVectors(SUN_DAY, SUN_DUSK, k);
    hemi.color.copy(DAY.hemiSky).lerp(DUSK.hemiSky, k); hemi.groundColor.copy(DAY.hemiGround).lerp(DUSK.hemiGround, k);
    hemi.intensity = lerp(.9, .6, k);
    scene.environmentIntensity = lerp(.55, .35, k);
    renderer.toneMappingExposure = lerp(1.05, .98, k);
  }

  // ---------- materials and builders ----------
  const M = (c, o = {}) => new THREE.MeshStandardMaterial({ color: c, roughness: .7, ...o });
  const mat = {
    yellow: M(0xf4b400, { roughness: .45 }), yellowDark: M(0xc98f00, { roughness: .5 }), dark: M(0x2c2f33, { roughness: .8 }),
    steel: M(0xb8c0c6, { metalness: .9, roughness: .25 }), rubber: M(0x1d1f21, { roughness: .95 }),
    glass: M(0x1b2a33, { metalness: .4, roughness: .05, transparent: true, opacity: .82 }),
    glassLight: M(0x9fcbe0, { metalness: .3, roughness: .05 }), white: M(0xf7f7f4, { roughness: .5 }),
    wood: M(0x9a6b43, { roughness: .85 }), woodLight: M(0xc9a26d, { roughness: .85 }), stone: M(0xece4d4, { roughness: .9 }),
    concrete: M(0xbfc3c4, { roughness: .95 }), dirt: M(0x75553a, { roughness: 1, flatShading: true }), leaf: M(0x4f9a4a, { roughness: .9, flatShading: true }),
    gold: M(0xffd24a, { metalness: .7, roughness: .22, emissive: 0xc08a00, emissiveIntensity: .5, envMapIntensity: 2.2 }), orange: M(0xf57c00, { roughness: .55 }), brick: M(0xa4553a, { roughness: .9 }),
    emissive: M(0xfff3c0, { emissive: 0xfff3c0, emissiveIntensity: .8 }),
  };
  const mesh = (geo, m, parent, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; parent.add(o); return o; };
  const box = (w, h, d, m, parent, x, y, z) => mesh(new THREE.BoxGeometry(w, h, d), m, parent, x, y, z);
  const rbox = (w, h, d, r, m, parent, x, y, z) => mesh(new RoundedBoxGeometry(w, h, d, 3, r), m, parent, x, y, z);
  const cyl = (rt, rb, h, m, parent, x, y, z, seg = 16) => mesh(new THREE.CylinderGeometry(rt, rb, h, seg), m, parent, x, y, z);
  const taper = (geo, k, axis = 'x') => { const p = geo.attributes.position; for (let i = 0; i < p.count; i++) if ((axis === 'x' ? p.getX(i) : p.getY(i)) > 0) { if (axis === 'x') p.setY(i, p.getY(i) * k); else { p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); } } geo.computeVertexNormals(); return geo; };
  const label = (text, bg = '#0b7a5a') => {
    // Drawn at twice its layout size (512 × 128) so the text stays sharp up close.
    const c = document.createElement('canvas'); c.width = 1024; c.height = 256; const g = c.getContext('2d'); g.scale(2, 2);
    g.fillStyle = bg; g.beginPath(); g.roundRect(4, 4, 504, 120, 60); g.fill();
    g.fillStyle = '#fff'; let fs = 50; do { g.font = `bold ${fs}px system-ui, sans-serif`; fs -= 2; } while (g.measureText(text).width > 450 && fs > 20);
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 256, 66);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false })); s.scale.set(2.6, 0.65, 1); s.renderOrder = 10; return s;
  };
  // Bubbles above people: when the camera is far, they grow (up to 1.8 times; they start larger since 20/11) so their text stays readable on screen.
  const readable = new Set();
  const keepReadable = (s) => { s.userData.baseScale = s.scale.clone(); readable.add(s); return s; };
  const readableAt = new Vector3();
  const updateReadable = (cam) => {
    for (const s of readable) {
      if (!s.visible) continue;
      s.getWorldPosition(readableAt);
      const f = Math.min(1.8, Math.max(1, readableAt.distanceTo(cam.position) / 15));
      // It grows upwards: its bottom edge stays where it was, above the head.
      s.scale.copy(s.userData.baseScale).multiplyScalar(f); s.center.y = 0.5 / f;
    }
  };
  const ease = k => k < .5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
  const back = k => { const c = 1.7; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2; };
  const lerp = (a, b, k) => a + (b - a) * k;
  const tweens = [];
  const tween = (ms, fn) => new Promise(res => { let t = 0; const d = ms / SPEED / 1000; tweens.push(dt => { t += dt; const k = Math.min(1, t / d); fn(k); if (k === 1) { res(); return true; } }); });
  const wait = ms => tween(ms, () => {});

  // ---------- particles: hand-written physics (gravity, bounce, landing) ----------
  const particles = [];
  const spawn = (o, v, opts = {}) => { particles.push({ o, v, floor: 0, bounce: 0, spin: null, ttl: Infinity, ...opts }); return o; };
  function stepParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i]; p.ttl -= dt;
      if (!p.landed) {
        p.v.y -= 9.8 * dt; p.o.position.addScaledVector(p.v, dt);
        if (p.spin) { p.o.rotation.x += p.spin.x * dt; p.o.rotation.z += p.spin.z * dt; }
        if (p.o.position.y <= p.floor) {
          p.o.position.y = p.floor;
          if (p.bounce && Math.abs(p.v.y) > 1.2) { p.v.y *= -p.bounce; p.v.x *= .5; p.v.z *= .5; }
          else { p.landed = true; if (!p.spin) p.o.rotation.set(0, p.o.rotation.y, 0); p.onLand?.(p); }
        }
      }
      if (p.ttl <= 0 || (p.landed && p.removeOnLand)) { p.o.parent?.remove(p.o); particles.splice(i, 1); }
    }
  }

  // ---------- wind: one shared clock bends grass, flowers and leaves in the vertex shader ----------
  const windU = { value: 0 };
  function windify(m, { strength = .3, base = 0, flutter = 0 } = {}) {
    m.onBeforeCompile = sh => {
      sh.uniforms.uWind = windU;
      sh.vertexShader = 'uniform float uWind;\n' + sh.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
        vec4 wO = vec4(0., 0., 0., 1.);
        #ifdef USE_INSTANCING
          wO = instanceMatrix * wO;
        #endif
        wO = modelMatrix * wO;
        float wH = max(position.y + ${base.toFixed(3)}, 0.);
        float wGust = sin(uWind * .9 + wO.x * .15 + wO.z * .1) * .5 + .5;
        float wSway = sin(uWind * 2.3 + wO.x * .55 + wO.z * .35) * (.3 + wGust);
        transformed.x += wSway * wH * ${strength.toFixed(3)};
        transformed.z += wSway * wH * ${(strength * .4).toFixed(3)};
        ${flutter ? `transformed += normal * sin(uWind * 10. + wO.x * 3.1 + wO.y * 4.7 + wO.z * 2.3) * ${flutter.toFixed(3)} * (.4 + wGust);` : ''}`);
    };
    m.customProgramCacheKey = () => `wind-${strength}-${base}-${flutter}`;
    return m;
  }

  // ---------- garden: textured lawn with a hole for the pool, hedge, grass, flowers, trees, rocks ----------
  // Pool of the technical plan: 8 x 4 m.
  const PW = 8, PD = 4, DEPTH = 1.6;
  const grassTex = tex(256, 256, (g, w, h) => {
    g.fillStyle = '#78b25d'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 5000; i++) { g.fillStyle = Math.random() < .5 ? '#6aa451' : '#8cc46d'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2 + Math.random() * 3); }
  }, 0.22, 0.22);
  const lot = new THREE.Shape(); lot.absarc(0, 0, 22, 0, Math.PI * 2);
  const hole = new THREE.Path(); hole.moveTo(-PW / 2, -PD / 2); hole.lineTo(-PW / 2, PD / 2); hole.lineTo(PW / 2, PD / 2); hole.lineTo(PW / 2, -PD / 2); lot.holes.push(hole);
  const lawn = mesh(new THREE.ShapeGeometry(lot, 64).rotateX(-Math.PI / 2), M(0x9cc884, { map: grassTex, roughness: 1 }), scene); lawn.castShadow = false;
  const soilTex = tex(256, 64, (g, w, h) => { for (let y = 0; y < h; y += 8) { g.fillStyle = y < 10 ? '#4f7d3c' : ['#7a5a3a', '#6b4e33', '#856445'][(y / 8) % 3]; g.fillRect(0, y, w, 8); } }, 12, 1);
  mesh(new THREE.CylinderGeometry(22, 22.4, 1.4, 96, 1, true), M(0xffffff, { map: soilTex, side: THREE.DoubleSide, roughness: 1 }), scene, 0, -0.7, 0);
  mesh(new THREE.CircleGeometry(22.4, 64).rotateX(Math.PI / 2), M(0x5a4330), scene, 0, -1.4, 0);
  const blocked = (x, z) => (Math.abs(x) < 5 && Math.abs(z) < 3.4) || (Math.hypot(x + 6, z - 4.6) < 2.3) || (x > -17 && x < -7.5 && z > -10 && z < -3.8) || (Math.hypot(x - 17.2, z - 12.3) < 2.4) ||
    (x > -8 && x < -3 && z > -10.5 && z < -5) || (z < -9.5 && z > -11.5 && x > -2 && x < 14.5) || (Math.abs(z - 8.6) < 1.4);
  const dummy = new THREE.Object3D();
  const scatter = (geo, m, n, place) => { const im = new THREE.InstancedMesh(geo, m, n); im.receiveShadow = true; let k = 0, guard = 0;
    while (k < n && guard++ < n * 20) { const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 20.5; const x = Math.cos(a) * r, z = Math.sin(a) * r; if (blocked(x, z)) continue; place(dummy, x, z, k); dummy.updateMatrix(); im.setMatrixAt(k++, dummy.matrix); }
    im.count = k; scene.add(im); return im; };
  // Grass blades: tapered strips, each with its own green, bending in gusts.
  const bladeGeo = new THREE.PlaneGeometry(.075, .44, 1, 4).translate(0, .22, 0);
  { const bp = bladeGeo.attributes.position; for (let i = 0; i < bp.count; i++) bp.setX(i, bp.getX(i) * (1 - bp.getY(i) / .44 * .92)); bladeGeo.computeVertexNormals(); }
  const grass = scatter(bladeGeo, windify(M(0xffffff, { side: THREE.DoubleSide, roughness: 1, envMapIntensity: .25 }), { strength: .42 }), mobile ? 1400 : 4200, (d, x, z) => { d.position.set(x, 0, z); d.rotation.set(rnd(-.12, .12), rnd(0, 6.3), rnd(-.2, .2)); d.scale.set(rnd(.8, 1.3), rnd(.6, 1.6), 1); });
  { const gc = new THREE.Color(); for (let i = 0; i < grass.count; i++) grass.setColorAt(i, gc.setHSL(rnd(.22, .3), rnd(.5, .72), rnd(.2, .32))); }
  const flowers = scatter(new THREE.SphereGeometry(0.07, 6, 4), windify(M(0xffffff, { roughness: .6 }), { strength: .5, base: .28 }), 220, (d, x, z) => { d.position.set(x, .28, z); d.scale.setScalar(rnd(.8, 1.3)); });
  const petal = [0xffffff, 0xffd54f, 0xf06292, 0xba68c8].map(c => new THREE.Color(c));
  for (let i = 0; i < flowers.count; i++) flowers.setColorAt(i, petal[i % 4]);
  // Hedge around the plot, with a gap where the garden path enters.
  const hedge = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.85, 1), M(0x3f7f3a, { roughness: 1, flatShading: true }), 90); hedge.castShadow = hedge.receiveShadow = true;
  let hk = 0;
  for (let a = 0; a < Math.PI * 2; a += 0.075) { if (Math.abs(a - 0.62) < 0.09) continue; dummy.position.set(Math.cos(a) * 21.2, .55, Math.sin(a) * 21.2); dummy.scale.set(rnd(1, 1.25), rnd(.8, 1.1), rnd(1, 1.25)); dummy.rotation.set(0, rnd(0, 6), 0); dummy.updateMatrix(); if (hk < 90) hedge.setMatrixAt(hk++, dummy.matrix); }
  hedge.count = hk; scene.add(hedge);
  // Stepping-stone path from the gate.
  for (let i = 0; i < 11; i++) { const s = mesh(new THREE.CylinderGeometry(rnd(.38, .5), rnd(.42, .52), .08, 9), mat.stone, scene, 17.3 - i * 1.15, .04, 12.2 - i * .9); s.rotation.y = rnd(0, 3); }
  // Leafy trees: trunk, branches, a dark core per cluster and hundreds of alpha-tested leaf cards that flutter.
  const trees = [];
  const leafTex = tex(128, 128, (g) => {
    const leaf = (x, y, r, a) => { g.save(); g.translate(x, y); g.rotate(a); g.fillStyle = '#ffffff'; g.beginPath(); g.moveTo(0, -r); g.quadraticCurveTo(r * .7, 0, 0, r); g.quadraticCurveTo(-r * .7, 0, 0, -r); g.fill();
      g.strokeStyle = 'rgba(0,0,0,.28)'; g.lineWidth = 2.5; g.beginPath(); g.moveTo(0, -r * .9); g.lineTo(0, r * 1.05); g.stroke(); g.restore(); };
    leaf(64, 38, 34, .25); leaf(34, 82, 30, -.9); leaf(94, 84, 30, .95); });
  const leafMat = M(0xffffff, { map: leafTex, alphaTest: .5, side: THREE.DoubleSide, roughness: 1, envMapIntensity: .3 }); windify(leafMat, { strength: 0, flutter: .05 });
  const leafDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: leafTex, alphaTest: .5 });
  const leafGeo = new THREE.PlaneGeometry(.42, .42);
  const bark = M(0x6d4a2c, { roughness: .95, flatShading: true });
  function tree(x, z, s, pine) {
    const t = new Group(); t.position.set(x, 0, z); t.scale.setScalar(s); t.phase = rnd(0, 6); t.pine = pine; scene.add(t); trees.push(t);
    if (pine) { cyl(.14, .24, 1.4, bark, t, 0, .7, 0, 7); for (let i = 0; i < 4; i++) mesh(new THREE.ConeGeometry(1.4 - i * .28, 1.25, 10), M([0x2f6b3a, 0x357542, 0x3b7f49, 0x428a50][i], { flatShading: true, roughness: .9 }), t, 0, 1.6 + i * .62, 0); return; }
    cyl(.15, .3, 2.1, bark, t, 0, 1.05, 0, 8);
    for (const [rx, rz] of [[.25, .1], [-.2, .2], [0, -.28]]) { const root = cyl(.05, .12, .5, bark, t, rx, .12, rz, 6); root.rotation.set(rz * 2.5, 0, -rx * 2.5); }
    const clusters = [[0, 2.75, 0, 1.15], [.85, 2.3, .4, .85], [-.8, 2.4, -.35, .9], [.15, 3.45, -.15, .85], [-.3, 2.25, .8, .75], [.5, 2.6, -.75, .75]];
    for (const [cx, cy, cz] of clusters.slice(1)) {
      const from = V(0, 1.7, 0), to = V(cx * .8, cy - .1, cz * .8), d = to.clone().sub(from);
      const br = cyl(.05, .1, d.length(), bark, t, (from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2, 6); br.quaternion.setFromUnitVectors(V(0, 1, 0), d.normalize());
    }
    const per = mobile ? 45 : 110, leaves = new THREE.InstancedMesh(leafGeo, leafMat, clusters.length * per);
    leaves.castShadow = true; leaves.receiveShadow = true; leaves.customDepthMaterial = leafDepth;
    const col = new THREE.Color(); let k = 0;
    for (const [cx, cy, cz, r] of clusters) {
      mesh(new THREE.IcosahedronGeometry(r * .78, 1), M(0x2f6a2c, { flatShading: true, roughness: 1, envMapIntensity: .3 }), t, cx, cy, cz);
      for (let i = 0; i < per; i++) {
        const u = V(rnd(-1, 1), rnd(-.6, 1), rnd(-1, 1)).normalize(), pos = V(cx, cy, cz).addScaledVector(u, r * rnd(.7, 1.05));
        dummy.position.copy(pos); dummy.lookAt(pos.clone().add(u)); dummy.rotateZ(rnd(0, 6.3)); dummy.scale.setScalar(rnd(.75, 1.3)); dummy.updateMatrix(); leaves.setMatrixAt(k, dummy.matrix);
        leaves.setColorAt(k++, Math.random() < .06 ? col.setHSL(rnd(.07, .12), .8, .42) : col.setHSL(rnd(.24, .33), rnd(.5, .72), rnd(.18, .33)));
      }
    }
    t.add(leaves);
  }
  for (const [x, z, s, p] of [[-16, 8, 1.2, 0], [15, -11, 1, 1], [-17, -12, 1.4, 1], [18, 3, .9, 0], [-4, -15.5, 1.1, 0], [7, 16, 1, 1], [-12, 14, 1.1, 0], [3, -16, .9, 1]]) tree(x, z, s, p);
  for (const [x, z, s] of [[11, 4, .5], [-15, 2, .7], [6, 11, .4], [14, -4, .55]]) mesh(new THREE.DodecahedronGeometry(s, 0), M(0x9ea3a3, { flatShading: true }), scene, x, s * .4, z);

  // ---------- the homeowner's house ----------
  const house = new Group(); house.position.set(-11, 0, -7); scene.add(house);
  box(5.4, .3, 4.4, mat.concrete, house, 0, .15, 0);
  const wallTex = tex(128, 128, (g, w, h) => { g.fillStyle = '#f2e8d6'; g.fillRect(0, 0, w, h); for (let i = 0; i < 600; i++) { g.fillStyle = `rgba(150,120,80,${Math.random() * .08})`; g.fillRect(Math.random() * w, Math.random() * h, 3, 3); } }, 2, 2);
  const wallMat = M(0xffffff, { map: wallTex, roughness: .95 });
  box(5, 2.8, 4, wallMat, house, 0, 1.7, 0);
  const gable = new THREE.Shape(); gable.moveTo(-2.5, 0); gable.lineTo(2.5, 0); gable.lineTo(0, 1.5);
  mesh(new THREE.ExtrudeGeometry(gable, { depth: 4, bevelEnabled: false }).translate(0, 0, -2), wallMat, house, 0, 3.1, 0);
  const roofTex = tex(128, 128, (g, w, h) => { g.fillStyle = '#b4532f'; g.fillRect(0, 0, w, h); g.fillStyle = '#8f3f22'; for (let y = 0; y < h; y += 16) { g.fillRect(0, y, w, 3); for (let x = (y / 16) % 2 ? 0 : 8; x < w; x += 16) g.fillRect(x, y, 2, 16); } }, 3, 2);
  const roofMat = M(0xffffff, { map: roofTex, roughness: .8 });
  for (const sgn of [-1, 1]) { const r = box(3.4, .14, 4.7, roofMat, house, sgn * 1.38, 3.86, 0); r.rotation.z = -sgn * Math.atan2(1.5, 2.5); }
  box(.22, .22, 4.8, M(0x7e3418), house, 0, 4.66, 0);
  box(.55, 1.4, .55, mat.brick, house, -1.4, 4.4, -.9); box(.7, .12, .7, mat.concrete, house, -1.4, 5.12, -.9);
  const windowAt = (x, y, z, ry) => { const w = new Group(); w.position.set(x, y, z); w.rotation.y = ry; house.add(w);
    box(1.05, 1.05, .08, mat.white, w, 0, 0, 0); box(.85, .85, .05, mat.glassLight, w, 0, 0, .03); box(.05, .85, .07, mat.white, w, 0, 0, .05); box(.85, .05, .07, mat.white, w, 0, 0, .05);
    box(1.2, .08, .25, mat.white, w, 0, -.56, .1);
    for (const sx of [-.7, .7]) { box(.32, 1.05, .05, M(0x2e5e4e, { roughness: .6 }), w, sx, 0, .02); for (const y of [-.3, 0, .3]) box(.26, .03, .02, M(0x24493d), w, sx, y, .05); }
    return w; };
  windowAt(-1.3, 1.9, 2.02, 0); windowAt(2.52, 1.9, -.9, Math.PI / 2); windowAt(2.52, 1.9, .9, Math.PI / 2); windowAt(-2.52, 1.9, 0, -Math.PI / 2);
  box(.95, 1.9, .08, M(0x2e5e4e, { roughness: .6 }), house, 1, 1.25, 2.03); mesh(new THREE.SphereGeometry(.05, 8, 6), mat.gold, house, 1.33, 1.25, 2.1);
  box(1.4, .08, .7, mat.white, house, 1, 2.45, 2.3); box(1.2, .15, .6, mat.concrete, house, 1, .38, 2.4);
  box(1.3, .3, .35, mat.wood, house, -1.3, .45, 2.25);
  for (let i = 0; i < 5; i++) mesh(new THREE.SphereGeometry(.12, 6, 5), M([0xf06292, 0xffd54f, 0xffffff][i % 3]), house, -1.8 + i * .25, .68, 2.25);
  cyl(.06, .06, .3, mat.emissive, house, 1.75, 1.9, 2.1, 8);
  // Gutters, downpipe, solar panels on the right-hand slope.
  for (const x of [-2.78, 2.78]) cyl(.07, .07, 4.7, mat.steel, house, x, 3.12, 0, 10).rotation.x = Math.PI / 2;
  cyl(.05, .05, 3, mat.steel, house, 2.78, 1.6, 2.3, 8);
  const solarTex = tex(128, 96, (g, w, h) => { g.fillStyle = '#16314f'; g.fillRect(0, 0, w, h); g.strokeStyle = '#6f8fb3'; g.lineWidth = 2; for (let x = 0; x <= w; x += 21) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); } for (let y = 0; y <= h; y += 24) { g.beginPath(); g.moveTo(0, y); g.lineTo(w, y); g.stroke(); } });
  const solar = new Group(); solar.position.set(1.38, 3.86, 0); solar.rotation.z = -Math.atan2(1.5, 2.5); house.add(solar);
  for (const z of [-1.5, -.5, .5, 1.5]) { box(1.5, .05, .9, mat.steel, solar, 0, .1, z); box(1.42, .02, .84, M(0xffffff, { map: solarTex, metalness: .5, roughness: .2 }), solar, 0, .135, z); }
  // Terrace beside the house: deck, table, four chairs, a barbecue.
  const terrace = new Group(); terrace.position.set(-15.4, 0, -6.4); scene.add(terrace);
  for (let i = 0; i < 11; i++) box(.26, .1, 3.2, i % 2 ? mat.woodLight : M(0xbb9461, { roughness: .85 }), terrace, -1.4 + i * .28, .05, 0);
  cyl(.6, .6, .05, mat.white, terrace, 0, .78, 0, 24); cyl(.05, .05, .75, mat.dark, terrace, 0, .4, 0, 8); cyl(.3, .3, .03, mat.dark, terrace, 0, .11, 0, 16);
  for (let i = 0; i < 4; i++) { const a = i * Math.PI / 2 + .3, ch = new Group(); ch.position.set(Math.cos(a) * 1.0, 0, Math.sin(a) * 1.0); ch.rotation.y = -a + Math.PI / 2; terrace.add(ch);
    box(.42, .05, .42, mat.white, ch, 0, .48, 0); box(.42, .45, .04, mat.white, ch, 0, .72, -.2); for (const [dx, dz] of [[-.18, -.18], [.18, -.18], [-.18, .18], [.18, .18]]) box(.04, .46, .04, mat.dark, ch, dx, .23, dz); }
  const bbq = new Group(); bbq.position.set(-14.2, 0, -4.4); scene.add(bbq);
  mesh(new THREE.SphereGeometry(.35, 16, 10, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2), mat.dark, bbq, 0, .85, 0);
  mesh(new THREE.SphereGeometry(.35, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), mat.dark, bbq, 0, .87, 0);
  for (let i = 0; i < 3; i++) { const a = i / 3 * Math.PI * 2; const l = cyl(.025, .025, .8, mat.steel, bbq, Math.cos(a) * .2, .4, Math.sin(a) * .2, 6); l.rotation.set(Math.sin(a) * .25, 0, -Math.cos(a) * .25); }
  // Garden gate arch with roses where the path enters, lamp posts along the path, a mailbox.
  { const a = .62, cx = Math.cos(a) * 21.2, cz = Math.sin(a) * 21.2, tx = -Math.sin(a), tz = Math.cos(a);
    const arch = new Group(); arch.position.set(cx, 0, cz); arch.rotation.y = Math.atan2(-tz, tx); scene.add(arch);
    for (const x of [-1.05, 1.05]) box(.14, 2.4, .14, mat.white, arch, x, 1.2, 0);
    mesh(new THREE.TorusGeometry(1.05, .07, 8, 24, Math.PI), mat.white, arch, 0, 2.4, 0);
    for (let i = 0; i < 16; i++) { const t = i / 15 * Math.PI; mesh(new THREE.IcosahedronGeometry(.13, 0), M(i % 3 ? 0x3f7f3a : 0xe8506d, { flatShading: true }), arch, Math.cos(t) * 1.05 + rnd(-.08, .08), 2.4 + Math.sin(t) * 1.05, rnd(-.1, .1)); }
    for (const s of [-1, 1]) for (let i = 0; i < 5; i++) box(.08, .7, .04, mat.white, arch, s * (1.3 + i * .22), .35, 0); }
  // No lamp posts: they stood in the way of the camera.
  { const mb = new Group(); mb.position.set(15.4, 0, 10.6); mb.rotation.y = -2.2; scene.add(mb);
    box(.1, 1.05, .1, mat.wood, mb, 0, .52, 0); rbox(.32, .32, .5, .12, M(0x2f6f9f, { roughness: .4 }), mb, 0, 1.18, 0); box(.03, .25, .06, M(0xd32f2f), mb, .18, 1.32, .12); }
  // Drifting clouds (they cast moving shadows) and a few birds circling.
  const cloudMat = M(0xffffff, { roughness: 1, flatShading: true });
  const clouds = [[-30, 16, -6], [-8, 18, 10], [14, 17, -14], [30, 15, 6], [0, 19, -25]].map(([x, y, z]) => { const c = new Group(); c.position.set(x, y, z); scene.add(c);
    for (let i = 0; i < 6; i++) mesh(new THREE.IcosahedronGeometry(rnd(1.2, 2.2), 1), cloudMat, c, rnd(-2.6, 2.6), rnd(-.4, .6), rnd(-1.2, 1.2)); c.speed = rnd(.25, .5); return c; });
  const birds = [0, 1, 2, 3, 4].map(i => { const b = new Group(); scene.add(b); b.phase = i * 1.25; b.r = rnd(10, 15); b.h = rnd(8, 11);
    box(.32, .08, .09, mat.dark, b, 0, 0, 0); b.wings = [-1, 1].map(s => { const w = new Group(); w.position.z = s * .04; b.add(w); box(.16, .02, .34, mat.dark, w, 0, 0, s * .17); return w; }); return b; });
  // Falling leaves that drift with the wind, rest on the lawn, then start again from a canopy.
  const leafy = trees.filter(t => !t.pine);
  const fallMats = [0x8fbf45, 0xd9a43a, 0xc8642c].map(c => new THREE.MeshStandardMaterial({ color: c, map: leafTex, alphaTest: .5, side: THREE.DoubleSide, roughness: .8 }));
  const falling = Array.from({ length: mobile ? 10 : 26 }, (_, i) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(.32, .32), fallMats[i % 3]); m.castShadow = true; scene.add(m); m.rest = rnd(0, 6); m.position.y = -5; return m; });
  const dropLeaf = m => { const tr = leafy[Math.floor(Math.random() * leafy.length)]; m.position.set(tr.position.x + rnd(-1.2, 1.2) * tr.scale.x, rnd(2.2, 3.6) * tr.scale.x, tr.position.z + rnd(-1.2, 1.2) * tr.scale.x); m.rest = 0; m.spin = V(rnd(1, 3), rnd(-2, 2), rnd(1, 3)); m.ph = rnd(0, 6); };
  // Wind streaks: thin lines that slide across the garden now and then.
  const streaks = Array.from({ length: 7 }, () => { const m = new THREE.Mesh(new THREE.PlaneGeometry(2.6, .03), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })); m.rotation.x = -1.1; m.age = rnd(-3, 0); scene.add(m); return m; });
  // Puffs: exhaust smoke and wheel dust (rise, grow, fade).
  const puffs = [], puffGeo = new THREE.IcosahedronGeometry(.16, 1);
  const puff = (at, color, life = 1.4) => { const m = new THREE.Mesh(puffGeo, new THREE.MeshStandardMaterial({ color, transparent: true, opacity: .55, roughness: 1, depthWrite: false })); m.position.copy(at); scene.add(m); puffs.push({ m, age: 0, life }); };

  // ---------- budget vault: a safe, its door open, and a stack of 20 gold ingots ----------
  const vaultPos = V(-5.5, 0, -8.5);
  const vault = new Group(); vault.position.copy(vaultPos); scene.add(vault);
  rbox(2.6, .3, 2.2, .05, mat.concrete, vault, 0, .15, 0);
  rbox(2.2, 2.4, 2, .14, M(0x3d4b54, { metalness: .65, roughness: .35 }), vault, 0, 1.5, 0);
  box(1.7, 1.9, .05, M(0x15191c), vault, 0, 1.5, 1.0);
  for (const y of [.95, 1.5, 2.05]) box(1.6, .05, .9, mat.steel, vault, 0, y, .55);
  const door = new Group(); door.position.set(-.9, 1.5, 1.02); door.rotation.y = -1.95; vault.add(door);
  rbox(1.8, 2, .2, .05, M(0x4c5d68, { metalness: .7, roughness: .3 }), door, .9, 0, .1);
  cyl(.28, .28, .1, mat.steel, door, .9, .25, .25, 24).rotation.x = Math.PI / 2;
  for (let i = 0; i < 3; i++) { const s = cyl(.03, .03, .8, mat.steel, door, .9, -.35, .26); s.rotation.z = i * Math.PI / 3; }
  for (const y of [-.7, .7]) cyl(.07, .07, .3, mat.steel, door, .02, y, .1);
  const vLabel = label('Budget vault', '#37474f'); vLabel.position.set(vaultPos.x, 3.4, vaultPos.z); scene.add(vLabel);
  const ingotGeo = taper(new THREE.BoxGeometry(.5, .2, .26), .78, 'y');

  // ---------- project sign and the stage signposts (tap = proofs) ----------
  const signTex = tex(512, 256, (g) => { g.fillStyle = '#004d40'; g.fillRect(0, 0, 512, 256); g.strokeStyle = '#f2c349'; g.lineWidth = 8; g.strokeRect(10, 10, 492, 236);
    g.fillStyle = '#fff'; g.font = 'bold 54px system-ui'; g.fillText('Pool project', 34, 92); g.font = '32px system-ui'; g.fillText(`Escrows ${signRange}`, 34, 152); g.fillText('Sepolia · watched by Reactive', 34, 202); });
  const sign = new Group(); sign.position.set(9.5, 0, 7.5); sign.rotation.y = 0.55; scene.add(sign);
  for (const x of [-1.15, 1.15]) box(.14, 2.6, .14, mat.wood, sign, x, 1.3, 0);
  rbox(2.9, 1.5, .1, .03, mat.wood, sign, 0, 1.9, .14); mesh(new THREE.PlaneGeometry(2.8, 1.4), new THREE.MeshBasicMaterial({ map: signTex }), sign, 0, 1.9, .196);
  const posts = RUN.map((s, i) => {
    const g = new Group(); g.position.set(-1 + i * 2.8, 0, -10.5); g.userData = s; scene.add(g);
    cyl(.09, .11, 2.2, mat.wood, g, 0, 1.1, 0, 8);
    rbox(1.7, .8, .1, .03, mat.woodLight, g, 0, 1.6, .17);
    const t = tex(512, 240, (c) => { c.fillStyle = '#c9a26d'; c.fillRect(0, 0, 512, 240); c.strokeStyle = 'rgba(110,70,30,.25)'; for (let y = 8; y < 240; y += 14) { c.beginPath(); c.moveTo(0, y); c.bezierCurveTo(170, y + 6, 340, y - 6, 512, y + 2); c.stroke(); }
      c.fillStyle = '#3b2a17'; c.font = 'bold 84px system-ui'; c.textAlign = 'center'; c.fillText(`#${s.id}`, 256, 104);
      let fs = 44; do { c.font = `600 ${fs}px system-ui`; fs -= 2; } while (c.measureText(titleOf(s)).width > 470); c.fillText(titleOf(s), 256, 186); });
    mesh(new THREE.PlaneGeometry(1.62, .74), new THREE.MeshBasicMaterial({ map: t }), g, 0, 1.6, .226);
    g.lamp = mesh(new THREE.SphereGeometry(.16, 16, 12), M(0x9aa3a8, { emissive: 0x000000, roughness: .3 }), g, 0, 2.32, 0);
    return g;
  });
  const setLamp = (g, c) => { g.lamp.material.color.set(c); g.lamp.material.emissive.set(c); g.lamp.material.emissiveIntensity = .9; };

  // ---------- characters: legs, arms, hands, face, hard hat, hi-vis vest ----------
  /**
   * A figure. Workers wear a shirt (and a hi-vis vest), guests a shirt; longHair adds a ponytail. print: the white
   * T-shirt with the names of the two chains (the party guests; the homeowner always has it).
   */
  // Realistic people (people.js): loaded before the first figure is made (await peopleReady); a figure whose model is
  // not loaded (failed load, party guests before partyReady) keeps the simple figure. rigs: the rigged figures, synced to their limb pivots every frame.
  let humans = null, made = 0;
  const rigs = [];
  const peopleReady = loadPeople(SITE_PEOPLE).then((m) => { humans = m; });
  // The party's swimmers and guests load in the background once the site is up; poolParty awaits partyReady.
  const partyReady = peopleReady.then(() => (humans ? loadPeople(PARTY_PEOPLE) : null)).then((m) => { if (m) Object.assign(humans, m); });
  function rigged(o, g, kind) {
    const rig = rigPerson(humans, kind, g, { print: o.tool === 'phone' || o.print === true }); // the homeowner, the party
    const pivot = (at) => { const p = new Group(); p.position.copy(at); g.add(p); return p; };
    const arm = pivot(rig.at.armR), armL = pivot(rig.at.armL), legL = pivot(rig.at.legL), legR = pivot(rig.at.legR);
    if (o.vest && o.hat !== null) { // hard hat on the head bone
      const h = M(o.hat ?? 0xffd54f, { roughness: .35 }), cap = new Group(); cap.position.set(0, .13, .005); rig.head.add(cap);
      mesh(new THREE.SphereGeometry(.128, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), h, cap); cyl(.16, .16, .015, h, cap, 0, .005, .02, 20);
    }
    // Tools in the hand: the shoulder-to-hand distance of the models is about .44, the hand slightly forward.
    // (held: put away while the figure dances, its elbows bent.)
    const held = new Group(); arm.add(held);
    if (o.tool === 'hammer') { box(.03, .03, .3, mat.wood, held, 0, -.45, .2); box(.06, .07, .13, mat.steel, held, 0, -.45, .36).rotation.x = Math.PI / 2; }
    if (o.tool === 'phone') { rbox(.07, .14, .012, .015, M(0x1c1f24, { roughness: .3 }), held, 0, -.47, .16); box(.06, .12, .004, M(0x6fc3ff, { emissive: 0x6fc3ff, emissiveIntensity: .6 }), held, 0, -.47, .167); }
    const p = { g, arm, armL, legL, legR, rig, held, energy: o.energy ?? .8, mode: 'idle', walking: false };
    rigs.push(p);
    return p;
  }
  /** Bones follow the limb pivots (people.js); figures removed from the scene leave the list. */
  function syncPeople() {
    for (let i = rigs.length - 1; i >= 0; i--) { const p = rigs[i]; if (!p.g.parent) { rigs.splice(i, 1); continue; } if (p.g.visible) syncRig(p); }
  }
  function person(o) {
    const kind = humans ? modelFor(o, made++) : null;
    if (!kind || !humans[kind]) return simplePerson(o);
    const g = new Group(); scene.add(g);
    return rigged(o, g, kind);
  }
  function simplePerson({ shirt, vest = null, hat = 0xffd54f, hair = null, tool = null, longHair = false, skinTone = 0xf1c7a3, legs = 0x34404a }) {
    const g = new Group(); scene.add(g);
    const skin = M(skinTone, { roughness: .6 }), cloth = M(shirt, { roughness: .8 }), trousers = M(legs, { roughness: .9 });
    const leg = x => { const p = new Group(); p.position.set(x, .78, 0); g.add(p); mesh(new THREE.CapsuleGeometry(.11, .48, 4, 10).translate(0, -.36, 0), trousers, p); rbox(.2, .12, .32, .02, mat.dark, p, 0, -.72, .05); return p; };
    const legL = leg(-.14), legR = leg(.14);
    mesh(new THREE.CapsuleGeometry(.27, .42, 4, 12), cloth, g, 0, 1.13, 0);
    if (longHair) mesh(new THREE.CapsuleGeometry(.09, .32, 4, 8), M(hair ?? 0x4e342e, { roughness: .9 }), g, 0, 1.45, -.17);
    if (vest) { cyl(.295, .285, .5, M(vest, { roughness: .6 }), g, 0, 1.13, 0, 16); cyl(.3, .3, .05, mat.steel, g, 0, 1.02, 0, 16); cyl(.3, .3, .05, mat.steel, g, 0, 1.2, 0, 16);
      cyl(.29, .29, .07, M(0x5d4037, { roughness: .8 }), g, 0, .86, 0, 16); rbox(.14, .16, .08, .03, M(0x6d4c41), g, .2, .82, .2); rbox(.12, .14, .08, .03, M(0x6d4c41), g, -.22, .82, .17); }
    mesh(new THREE.SphereGeometry(.2, 18, 14), skin, g, 0, 1.62, 0);
    for (const x of [-.07, .07]) mesh(new THREE.SphereGeometry(.025, 8, 6), mat.dark, g, x, 1.65, .18);
    if (hat) { mesh(new THREE.SphereGeometry(.215, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), M(hat, { roughness: .35 }), g, 0, 1.66, 0); cyl(.27, .27, .03, M(hat, { roughness: .35 }), g, 0, 1.67, .03, 20); }
    if (hair) mesh(new THREE.SphereGeometry(.215, 18, 10, 0, Math.PI * 2, 0, Math.PI / 1.8), M(hair, { roughness: .9 }), g, 0, 1.64, -.02);
    const armAt = x => { const p = new Group(); p.position.set(x, 1.36, 0); g.add(p); mesh(new THREE.CapsuleGeometry(.075, .38, 4, 8).translate(0, -.26, 0), cloth, p); mesh(new THREE.SphereGeometry(.08, 10, 8), vest ? M(0x8d6e63, { roughness: .9 }) : skin, p, 0, -.53, 0); return p; };
    const armL = armAt(-.36), arm = armAt(.36);
    if (tool === 'hammer') { box(.04, .04, .4, mat.wood, arm, 0, -.55, .18); box(.08, .1, .18, mat.steel, arm, 0, -.55, .38).rotation.x = Math.PI / 2; }
    if (tool === 'phone') { rbox(.1, .18, .025, .02, M(0x1c1f24, { roughness: .3 }), arm, 0, -.62, .08); box(.085, .16, .005, M(0x6fc3ff, { emissive: 0x6fc3ff, emissiveIntensity: .6 }), arm, 0, -.62, .095); }
    return { g, arm, armL, legL, legR, mode: 'idle', walking: false };
  }
  async function walk(p, to, ms) {
    const from = p.g.position.clone(); p.g.rotation.y = Math.atan2(to.x - from.x, to.z - from.z);
    p.walking = true; await tween(ms, k => p.g.position.lerpVectors(from, to, k)); p.walking = false; p.g.position.y = 0;
  }
  const face = (p, x, z) => { p.g.rotation.y = Math.atan2(x - p.g.position.x, z - p.g.position.z); };

  // ---------- vehicles ----------
  function wheel(parent, x, z, r = .42, w = .32) {
    const g = new Group(); g.position.set(x, r, z); parent.add(g);
    cyl(r, r, w, mat.rubber, g, 0, 0, 0, 22).rotation.x = Math.PI / 2;
    cyl(r * .55, r * .55, w + .02, mat.steel, g, 0, 0, 0, 14).rotation.x = Math.PI / 2;
    for (let i = 0; i < 5; i++) { const a = i / 5 * Math.PI * 2; mesh(new THREE.SphereGeometry(.035, 6, 4), mat.dark, g, Math.cos(a) * r * .32, Math.sin(a) * r * .32, z > 0 ? w / 2 + .01 : -w / 2 - .01); }
    return g;
  }
  function buildTruck(root) {
    const t = new Group(); t.position.set(-22, 0, 8.6); t.visible = false; root.add(t);
    box(4.5, .3, 1.2, mat.dark, t, -.1, .72, 0);
    rbox(1.5, 1.55, 1.95, .16, mat.white, t, 1.55, 1.5, 0);
    box(.04, .7, 1.62, mat.glass, t, 2.31, 1.82, 0);
    for (const z of [-.99, .99]) { box(.85, .55, .04, mat.glass, t, 1.6, 1.82, z); box(.08, .3, .05, mat.dark, t, 2.05, 1.95, z * 1.13); }
    box(.06, .5, 1.25, mat.dark, t, 2.32, 1.05, 0); for (let i = 0; i < 4; i++) box(.07, .04, 1.15, mat.steel, t, 2.34, .88 + i * .11, 0);
    for (const z of [-.72, .72]) cyl(.13, .13, .06, mat.emissive, t, 2.34, 1.05, z, 16).rotation.z = Math.PI / 2;
    rbox(.22, .2, 2.05, .05, mat.dark, t, 2.42, .68, 0);
    t.beacon = cyl(.1, .1, .14, M(0xff9800, { emissive: 0xff6d00, emissiveIntensity: 1 }), t, 1.3, 2.34, 0, 12);
    cyl(.05, .05, 1.0, mat.steel, t, .72, 1.75, .88, 8); cyl(.21, .21, .8, mat.steel, t, .1, .62, .82, 14).rotation.z = Math.PI / 2;
    for (const z of [-.9, .9]) box(.04, .35, .34, mat.dark, t, -1.8, .4, z);
    box(.03, .14, .42, mat.white, t, 2.53, .68, 0); box(.6, .04, .12, mat.yellow, t, 2.0, .92, 0);
    t.wheels = [wheel(t, 1.5, .9), wheel(t, 1.5, -.9), wheel(t, -1.25, .9), wheel(t, -1.25, -.9), wheel(t, -.4, .9), wheel(t, -.4, -.9)];
    t.bed = new Group(); t.bed.position.set(-2.1, 1.0, 0); t.add(t.bed);
    rbox(3.0, .14, 1.95, .03, mat.orange, t.bed, 1.5, .07, 0);
    for (const z of [-.95, .95]) { rbox(3.0, .75, .07, .02, mat.orange, t.bed, 1.5, .45, z); for (const x of [.35, 1.1, 1.85, 2.6]) box(.07, .75, .1, M(0xd86a00), t.bed, x, .45, z); }
    rbox(.07, .75, 1.95, .02, mat.orange, t.bed, 2.97, .45, 0);
    t.cargo = [0, 1, 2].map(i => { const c = materials(); c.position.set(.6 + i * .95, .14, 0); t.bed.add(c); return c; });
    return t;
  }
  function materials() { // a wooden pallet of cement bags
    const g = new Group();
    for (const z of [-.33, 0, .33]) box(.18, .1, .2, mat.wood, g, 0, .05, z).scale.x = 4.4;
    for (const z of [-.36, -.12, .12, .36]) box(.85, .04, .16, mat.woodLight, g, 0, .12, z);
    for (const [x, z, y] of [[-.2, -.18, .23], [.2, -.18, .23], [-.2, .18, .23], [.2, .18, .23], [0, -.18, .39], [0, .18, .39]]) rbox(.4, .16, .33, .06, M(0xe6dcc3, { roughness: 1 }), g, x, y, z);
    return g;
  }
  function buildExcavator(root) {
    const ex = { g: new Group() }; ex.g.position.set(-22, 0, 0); ex.g.visible = false; root.add(ex.g);
    const trackTex = tex(64, 32, (g, w, h) => { g.fillStyle = '#26282b'; g.fillRect(0, 0, w, h); g.fillStyle = '#3d4044'; for (let x = 0; x < w; x += 8) g.fillRect(x, 0, 3, h); }, 6, 1);
    const trackMat = M(0xffffff, { map: trackTex, roughness: .95 });
    for (const z of [.8, -.8]) {
      rbox(3.1, .62, .56, .28, trackMat, ex.g, 0, .31, z);
      for (const x of [-.75, -.25, .25, .75]) cyl(.13, .13, .6, mat.steel, ex.g, x, .24, z, 12).rotation.x = Math.PI / 2;
      for (const x of [-1.3, 1.3]) cyl(.24, .24, .6, mat.dark, ex.g, x, .31, z, 14).rotation.x = Math.PI / 2;
    }
    box(1.8, .3, 1.05, mat.dark, ex.g, 0, .48, 0);
    ex.turret = new Group(); ex.turret.position.y = .66; ex.g.add(ex.turret);
    cyl(.75, .75, .14, mat.dark, ex.turret, 0, .07, 0, 24);
    rbox(2.6, .28, 1.85, .06, mat.yellowDark, ex.turret, -.25, .27, 0);
    rbox(1.05, 1.35, .9, .1, mat.yellow, ex.turret, .35, 1.05, .42);
    box(.04, .95, .72, mat.glass, ex.turret, .88, 1.15, .42); box(.75, .8, .04, mat.glass, ex.turret, .38, 1.15, .88);
    box(.6, .05, .5, mat.dark, ex.turret, .35, 1.75, .42);
    rbox(1.35, .8, 1.7, .12, mat.yellow, ex.turret, -.75, .8, 0);
    for (let i = 0; i < 4; i++) box(.5, .03, .04, mat.dark, ex.turret, -.75, .9 + i * .1, -.86);
    rbox(.5, .85, 1.75, .18, mat.yellowDark, ex.turret, -1.55, .72, 0);
    cyl(.05, .06, .55, mat.dark, ex.turret, -.95, 1.45, -.45, 10);
    ex.exhaustTip = new THREE.Object3D(); ex.exhaustTip.position.set(-.95, 1.78, -.45); ex.turret.add(ex.exhaustTip);
    ex.beacon = cyl(.09, .09, .13, M(0xff9800, { emissive: 0xff6d00, emissiveIntensity: 1 }), ex.turret, .2, 1.85, .42, 12);
    rbox(.4, .45, .4, .06, M(0x37474f), ex.turret, .2, .65, .42); box(.4, .5, .08, M(0x37474f), ex.turret, .05, .95, .42);
    for (const x of [-1.3, -.2]) cyl(.025, .025, .45, mat.steel, ex.turret, x, 1.42, -.85, 6);
    cyl(.025, .025, 1.1, mat.steel, ex.turret, -.75, 1.65, -.85, 6).rotation.z = Math.PI / 2;
    box(1.2, .06, .03, M(0x263238), ex.turret, -.75, .5, .86); box(.5, .06, .03, M(0x263238), ex.turret, .35, .55, .88);
    ex.boom = new Group(); ex.boom.position.set(.55, .95, -.32); ex.turret.add(ex.boom);
    mesh(taper(new THREE.BoxGeometry(2.6, .36, .3), .7).translate(1.3, 0, 0), mat.yellow, ex.boom);
    cyl(.07, .07, 1.3, mat.dark, ex.boom, .8, -.3, 0, 10).rotation.z = Math.PI / 2 - .12;
    cyl(.04, .04, .9, mat.steel, ex.boom, 1.75, -.2, 0, 10).rotation.z = Math.PI / 2 - .12;
    cyl(.09, .09, .34, mat.steel, ex.boom, 0, 0, 0, 12).rotation.x = Math.PI / 2;
    ex.stick = new Group(); ex.stick.position.set(2.6, 0, 0); ex.boom.add(ex.stick);
    mesh(taper(new THREE.BoxGeometry(2, .28, .24), .75).translate(1, 0, 0), mat.yellow, ex.stick);
    cyl(.06, .06, .9, mat.dark, ex.stick, .5, .22, 0, 10).rotation.z = Math.PI / 2;
    cyl(.035, .035, .6, mat.steel, ex.stick, 1.2, .2, 0, 10).rotation.z = Math.PI / 2;
    cyl(.08, .08, .3, mat.steel, ex.stick, 0, 0, 0, 12).rotation.x = Math.PI / 2;
    ex.bucket = new Group(); ex.bucket.position.set(2, 0, 0); ex.stick.add(ex.bucket);
    rbox(.55, .5, .75, .1, mat.dark, ex.bucket, .2, -.22, 0);
    for (let i = 0; i < 5; i++) mesh(new THREE.ConeGeometry(.045, .16, 4), mat.steel, ex.bucket, .42, -.52, -.3 + i * .15).rotation.z = Math.PI;
    return ex;
  }

  // ---------- dynamic site (rebuilt on every replay) ----------
  // Liner: a cheerful mosaic of turquoise and blue tiles on white grout, with a deep-blue frieze along the top.
  const linerTex = tex(256, 128, (g, w, h) => {
    const tiles = ['#3fc1d9', '#18a7d6', '#1fa3c9', '#00b8c8', '#27b5b0', '#2f8fe0'];
    g.fillStyle = '#0f6f96'; g.fillRect(0, 0, w, h);
    for (let y = 0, r = 0; y < h; y += 16, r++) for (let x = 0, c = 0; x < w; x += 16, c++) {
      g.fillStyle = y < 16 ? ['#0d4f8b', '#1667b0', '#f2b134'][c % 3] : tiles[(c * 7 + r * 13 + ((c * r) % 5)) % tiles.length];
      g.fillRect(x + 1.5, y + 1.5, 13, 13);
    } }, 5, 1);
  const concreteTex = tex(128, 128, (g, w, h) => { g.fillStyle = '#bcc0c1'; g.fillRect(0, 0, w, h); for (let i = 0; i < 1500; i++) { g.fillStyle = Math.random() < .5 ? '#a9adae' : '#cfd3d4'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); } }, 3, 2);
  const rippleTex = tex(256, 256, (g, w, h) => { g.fillStyle = '#000'; g.fillRect(0, 0, w, h); g.strokeStyle = 'rgba(255,255,255,.55)'; g.lineWidth = 2;
    for (let i = 0; i < 26; i++) { g.beginPath(); const y = Math.random() * h, x = Math.random() * w; g.moveTo(x - 40, y); g.bezierCurveTo(x - 15, y - 12, x + 15, y + 12, x + 40, y); g.stroke(); } }, 2, 1.2);
  // Textures of the gold shine, drawn once: soft rays from a bright core, and a four-point twinkle.
  const glowTex = (draw) => { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'); g.translate(128, 128); draw(g); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t; };
  const raysTex = glowTex((g) => {
    const core = g.createRadialGradient(0, 0, 0, 0, 0, 60); core.addColorStop(0, 'rgba(255,255,255,.9)'); core.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = core; g.fillRect(-128, -128, 256, 256);
    for (let i = 0; i < 14; i++) { g.save(); g.rotate(i / 14 * Math.PI * 2 + (i % 2) * .12); const len = i % 2 ? 92 : 124, ray = g.createLinearGradient(0, 0, 0, -len); ray.addColorStop(0, 'rgba(255,255,255,.75)'); ray.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = ray; g.beginPath(); g.moveTo(-7, 0); g.lineTo(0, -len); g.lineTo(7, 0); g.fill(); g.restore(); }
  });
  const glintTex = glowTex((g) => {
    const core = g.createRadialGradient(0, 0, 0, 0, 0, 40); core.addColorStop(0, 'rgba(255,255,255,1)'); core.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = core; g.fillRect(-128, -128, 256, 256);
    g.fillStyle = 'rgba(255,255,255,.95)'; for (const r of [0, Math.PI / 2]) { g.save(); g.rotate(r); g.beginPath(); g.moveTo(0, -124); g.lineTo(8, 0); g.lineTo(0, 124); g.lineTo(-8, 0); g.fill(); g.restore(); }
  });
  let site = null;
  function buildSite() {
    if (site) { scene.remove(site.root); site.people.forEach(p => scene.remove(p.g)); }
    particles.length = 0;
    const root = new Group(); scene.add(root);
    const S = { root };
    // Gold stack on a pallet in front of the vault: 6 + 5 + 4 + 3 + 2 = 20 ingots.
    const pal = materials(); pal.children.slice(7).forEach(c => c.visible = false); pal.position.set(vaultPos.x, 0, vaultPos.z + 2.2); pal.scale.set(1.9, 1, 1.4); root.add(pal);
    S.ingots = [];
    [6, 5, 4, 3, 2].forEach((n, L) => { for (let i = 0; i < n; i++) { const o = mesh(ingotGeo, mat.gold, root, vaultPos.x + (i - (n - 1) / 2) * .29, .26 + L * .2, vaultPos.z + 2.2 + (L % 2 ? .14 : -.14)); o.rotation.y = Math.PI / 2; S.ingots.push(o); } });
    // Shine of the stack: a slowly turning burst of rays and a few twinkles that ride on the top ingots.
    S.rays = new THREE.Sprite(new THREE.SpriteMaterial({ map: raysTex, color: 0xffd76a, transparent: true, opacity: .7, blending: THREE.AdditiveBlending, depthWrite: false }));
    S.rays.position.set(vaultPos.x, .75, vaultPos.z + 2.5); S.rays.scale.set(4.2, 4.2, 1); root.add(S.rays);
    S.glints = Array.from({ length: 5 }, () => { const g = new THREE.Sprite(new THREE.SpriteMaterial({ map: glintTex, color: 0xfff3c4, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false })); g.scale.setScalar(.001); root.add(g); return g; });
    // Lawn plug over the future pool, then the pit (inside faces only), shell, steps, liner, water.
    const plugTex = grassTex.clone(); plugTex.repeat.set(PW * .22, PD * .22); plugTex.needsUpdate = true;
    S.plug = box(PW, .02, PD, M(0x9cc884, { map: plugTex, roughness: 1 }), root, 0, .01, 0); S.plug.castShadow = false;
    S.pit = box(PW, 1, PD, M(0x8a6a45, { side: THREE.BackSide, roughness: 1, map: tex(64, 64, (g) => { g.fillStyle = '#8a6a45'; g.fillRect(0, 0, 64, 64); for (let i = 0; i < 300; i++) { g.fillStyle = Math.random() < .5 ? '#6f5233' : '#a07e55'; g.fillRect(Math.random() * 64, Math.random() * 64, 2, 2); } }, 4, 1) }), root, 0, 0, 0);
    S.pit.visible = false; S.pit.castShadow = false;
    S.setDepth = d => { S.depth = d; S.pit.scale.y = Math.max(d, 0.001); S.pit.position.y = -d / 2; };
    S.setDepth(0.001);
    S.slab = box(PW - .1, .12, PD - .1, M(0xffffff, { map: concreteTex }), root, 0, -DEPTH + .06, 0); S.slab.scale.x = .001; S.slab.visible = false;
    S.shell = box(PW - .1, 1, PD - .1, M(0xffffff, { map: concreteTex, side: THREE.BackSide }), root, 0, -DEPTH, 0); S.shell.visible = false; S.shell.castShadow = false;
    S.liner = box(PW - .2, DEPTH - .02, PD - .2, M(0xffffff, { map: linerTex, side: THREE.BackSide, roughness: .8 }), root, 0, -DEPTH / 2, 0); S.liner.scale.x = .001; S.liner.visible = false; S.liner.castShadow = false;
    S.steps = new Group(); S.steps.visible = false; root.add(S.steps);
    const stepMat = M(0xf4fbfd, { roughness: .4 });
    [[1.2, .5], [.8, 1.0], [.4, 1.42]].forEach(([w, h]) => box(w, h, 1.5, stepMat, S.steps, PW / 2 - .1 - w / 2, -DEPTH + h / 2, PD / 2 - .95));
    S.poolLights = [-1.5, 1.5].map(x => { const l = cyl(.12, .12, .03, M(0xffffff, { emissive: 0xbfefff, emissiveIntensity: 0 }), root, x, -1.0, -PD / 2 + .12, 16); l.rotation.x = Math.PI / 2; l.visible = false; return l; });
    S.water = box(PW - .3, 1, PD - .3, M(0x3fd0e8, { transparent: true, opacity: .45, roughness: .05, metalness: .1 }), root, 0, -DEPTH, 0); S.water.visible = false; S.water.castShadow = false;
    S.waterTop = mesh(new THREE.PlaneGeometry(PW - .3, PD - .3).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: rippleTex, transparent: true, opacity: .2, blending: THREE.AdditiveBlending, depthWrite: false }), root, 0, 0, 0);
    S.waterTop.visible = false; S.waterTop.castShadow = false;
    // Stakes with orange tops and string lines (Deposit).
    S.stakes = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sz]) => { const s = new Group(); s.position.set(sx * (PW / 2 + .2), 0, sz * (PD / 2 + .2)); root.add(s);
      box(.08, .8, .08, mat.woodLight, s, 0, .4, 0); box(.1, .14, .1, mat.orange, s, 0, .74, 0); s.scale.y = .001; s.visible = false; return s; });
    S.strings = [[0, -1, PW + .4, 0], [0, 1, PW + .4, 0], [-1, 0, PD + .4, 1], [1, 0, PD + .4, 1]].map(([sx, sz, len, rot]) => {
      const s = box(len, .02, .02, M(0xff5252), root, sx * (PW / 2 + .2), .6, sz * (PD / 2 + .2)); if (rot) s.rotation.y = Math.PI / 2; s.scale.x = .001; s.visible = false; return s; });
    // Dirt pile with rocks (Excavation), pallets delivered (Deposit), coping (Shell).
    S.pile = new Group(); S.pile.position.set(-6, 0, 4.6); S.pile.scale.setScalar(.001); root.add(S.pile);
    mesh(new THREE.ConeGeometry(1.6, 1, 12, 3).translate(0, .5, 0), mat.dirt, S.pile);
    for (let i = 0; i < 7; i++) mesh(new THREE.DodecahedronGeometry(rnd(.1, .2), 0), M(0x7a6a5a, { flatShading: true }), S.pile, rnd(-1.2, 1.2), rnd(.05, .3), rnd(-1.2, 1.2));
    S.pallets = []; S.coping = [];
    S.truck = buildTruck(root);
    S.ex = buildExcavator(root); setPose(S.ex, { yaw: 0, b: .55, s: -1.25, k: -.6 });
    // Equipment pad for filtration, pump & heating: drawn as a ghost (never delivered), with ghost pipes.
    S.pad = box(2.4, .1, 1.6, M(0xffffff, { map: concreteTex }), root, 6.8, .05, -4); S.pad.visible = false;
    S.ghost = new Group(); S.ghost.position.set(6.8, 0, -4); S.ghost.visible = false; root.add(S.ghost);
    S.gm = new THREE.MeshBasicMaterial({ color: 0x90a4ae, wireframe: true, transparent: true, opacity: .8 });
    mesh(new THREE.BoxGeometry(.9, 1.1, .9), S.gm, S.ghost, -.5, .65, 0); mesh(new THREE.CylinderGeometry(.3, .3, .7, 10), S.gm, S.ghost, .6, .45, 0);
    mesh(new THREE.CylinderGeometry(.06, .06, 3.2, 6), S.gm, S.ghost, -2.2, .1, .9).rotation.z = Math.PI / 2;
    S.clock = new Group(); S.clock.position.set(6.8, 3.1, -4); S.clock.scale.setScalar(.001); root.add(S.clock);
    mesh(new THREE.CylinderGeometry(.85, .85, .08, 32).rotateX(Math.PI / 2), mat.white, S.clock);
    for (let i = 0; i < 12; i++) { const a = i / 12 * Math.PI * 2; box(.05, .14, .02, mat.dark, S.clock, Math.sin(a) * .7, Math.cos(a) * .7, .05).rotation.z = -a; }
    S.ring = mesh(new THREE.TorusGeometry(.88, .09, 10, 40), M(0x0b7a5a), S.clock);
    S.hand = new Group(); S.hand.position.z = .07; S.clock.add(S.hand); mesh(new THREE.BoxGeometry(.07, .7, .04).translate(0, .3, 0), mat.dark, S.hand);
    const cl = label('Reactive cron · deadline', '#b5541b'); cl.position.y = 1.35; cl.scale.set(3.2, .8, 1); S.clock.add(cl);
    // Handover props: ladder, two loungers, striped parasol, potted plants.
    S.ladder = new Group(); S.ladder.position.set(-3.2, 0, -PD / 2 + .15); S.ladder.scale.setScalar(.001); root.add(S.ladder);
    for (const x of [-.3, .3]) { cyl(.04, .04, 1.9, mat.steel, S.ladder, x, -.35, 0, 10); const top = mesh(new THREE.TorusGeometry(.18, .04, 8, 16, Math.PI), mat.steel, S.ladder, x, .6, -.18); top.rotation.y = Math.PI / 2; }
    for (const y of [-.9, -.5, -.1]) box(.6, .04, .08, mat.steel, S.ladder, 0, y, 0);
    S.props = new Group(); S.props.scale.setScalar(.001); root.add(S.props);
    const lounger = (parent, x, z, color = 0x2b86b5, rotY = 0) => { const l = new Group(); l.position.set(x, 0, z); l.rotation.y = rotY; parent.add(l);
      box(.7, .05, 1.8, mat.white, l, 0, .32, 0); rbox(.62, .1, 1.3, .04, M(color), l, 0, .39, .2); const bk = rbox(.62, .1, .55, .04, M(color), l, 0, .55, -.65); bk.rotation.x = .7;
      for (const [dx, dz] of [[-.3, -.8], [.3, -.8], [-.3, .8], [.3, .8]]) box(.05, .3, .05, mat.white, l, dx, .15, dz); };
    for (const x of [-1.6, 0]) lounger(S.props, x, -3.7);
    // More loungers along both short sides and the front, shown by the scenario that asks for them (P4).
    S.moreLoungers = new Group(); S.moreLoungers.visible = false; S.props.add(S.moreLoungers);
    [[-5.3, -1.2, 0xff7043, Math.PI / 2], [-5.3, 1.2, 0xfdd835, Math.PI / 2], [5.3, -1.6, 0xec407a, -Math.PI / 2], [5.3, 0.8, 0x26a69a, -Math.PI / 2],
      [-3.2, -3.7, 0xff7043, 0], [3.4, -3.7, 0xfdd835, 0]].forEach(([x, z, c, r]) => lounger(S.moreLoungers, x, z, c, r));
    S.parasol = new Group(); S.parasol.position.set(1.6, 0, -3.9); S.props.add(S.parasol);
    cyl(.04, .04, 2.3, mat.white, S.parasol, 0, 1.15, 0, 8); cyl(.3, .35, .12, mat.concrete, S.parasol, 0, .06, 0, 12);
    const stripes = tex(256, 16, (g) => { for (let i = 0; i < 16; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#f57c00'; g.fillRect(i * 16, 0, 16, 16); } });
    mesh(new THREE.ConeGeometry(1.35, .55, 16, 1, true), M(0xffffff, { map: stripes, side: THREE.DoubleSide }), S.parasol, 0, 2.35, 0);
    for (const [x, z] of [[-4.8, -3.0], [4.8, -3.0]]) { cyl(.25, .18, .4, M(0xc0643c), S.props, x, .2, z, 12); mesh(new THREE.IcosahedronGeometry(.35, 1), mat.leaf, S.props, x, .62, z); }
    // Pool extras for the handover: a floating ring and a garden shower.
    S.float = mesh(new THREE.TorusGeometry(.36, .13, 12, 28), M(0xff6f91, { roughness: .35 }), S.props, 1.3, -.16, .7); S.float.rotation.x = Math.PI / 2;
    for (let i = 0; i < 4; i++) { const st = mesh(new THREE.TorusGeometry(.36, .135, 12, 6, Math.PI / 6), mat.white, S.props, 1.3, -.16, .7); st.rotation.set(Math.PI / 2, 0, i * Math.PI / 2); S.float.stripes = (S.float.stripes || []).concat(st); }
    cyl(.04, .04, 2.2, mat.steel, S.props, -5.3, 1.1, -1.4, 8); cyl(.14, .1, .05, mat.steel, S.props, -5.05, 2.18, -1.4, 14); box(.3, .03, .03, mat.steel, S.props, -5.17, 2.2, -1.4);
    box(.6, .04, .6, mat.wood, S.props, -5.3, .02, -1.4);
    // Site kit set out after the deposit: traffic cones and a striped barrier, removed at handover.
    S.kit = new Group(); S.kit.scale.setScalar(.001); S.kit.visible = false; root.add(S.kit);
    const stripeTex = tex(128, 16, (g) => { for (let i = 0; i < 8; i++) { g.fillStyle = i % 2 ? '#ffffff' : '#d32f2f'; g.beginPath(); g.moveTo(i * 16, 16); g.lineTo(i * 16 + 8, 0); g.lineTo(i * 16 + 24, 0); g.lineTo(i * 16 + 16, 16); g.fill(); } }, 2, 1);
    for (const [x, z] of [[5.2, 3.9], [5.2, -3.9], [-4.6, -3.9], [2.6, -3.9], [-2.2, 3.9]]) { const c = new Group(); c.position.set(x, 0, z); S.kit.add(c);
      box(.42, .05, .42, mat.dark, c, 0, .025, 0); mesh(new THREE.ConeGeometry(.17, .6, 16), mat.orange, c, 0, .33, 0); cyl(.105, .125, .09, mat.white, c, 0, .36, 0, 16); }
    const bar = new Group(); bar.position.set(5.6, 0, 0); bar.rotation.y = Math.PI / 2; S.kit.add(bar);
    for (const y of [.55, .9]) box(2.8, .2, .06, M(0xffffff, { map: stripeTex, roughness: .6 }), bar, 0, y, 0);
    for (const x of [-1.25, 1.25]) for (const s of [-1, 1]) { const l = box(.08, 1.0, .08, M(0x9e9e9e), bar, x, .48, s * .12); l.rotation.x = s * .22; }
    // Concrete mixer (spinning drum) and a wheelbarrow, used for the shell.
    S.mixer = new Group(); S.mixer.position.set(6.6, 0, 2.6); S.mixer.rotation.y = -.5; S.mixer.scale.setScalar(.001); S.mixer.visible = false; root.add(S.mixer);
    box(1.4, .12, .7, mat.dark, S.mixer, 0, .45, 0); wheel(S.mixer, -.3, .42, .3, .14); wheel(S.mixer, -.3, -.42, .3, .14);
    box(.06, .5, .06, mat.dark, S.mixer, .55, .2, 0); rbox(.4, .35, .4, .05, M(0xd32f2f), S.mixer, -.4, .7, 0);
    const tilt = new Group(); tilt.position.set(.2, 1.0, 0); tilt.rotation.z = -.6; S.mixer.add(tilt);
    S.drum = new Group(); tilt.add(S.drum);
    cyl(.42, .5, .55, M(0xf57c00, { roughness: .45 }), S.drum, 0, 0, 0, 20); mesh(new THREE.ConeGeometry(.42, .45, 20, 1, true), M(0xf57c00, { roughness: .45, side: THREE.DoubleSide }), S.drum, 0, .5, 0);
    mesh(new THREE.ConeGeometry(.5, .3, 20), M(0xf57c00, { roughness: .45 }), S.drum, 0, -.42, 0).rotation.x = Math.PI;
    for (let i = 0; i < 4; i++) { const b = box(.06, .55, .03, M(0xffffff), S.drum, Math.cos(i * Math.PI / 2) * .47, 0, Math.sin(i * Math.PI / 2) * .47); b.rotation.y = -i * Math.PI / 2; }
    S.barrow = new Group(); S.barrow.position.set(3.6, 0, 4.4); S.barrow.rotation.y = .4; S.barrow.scale.setScalar(.001); S.barrow.visible = false; root.add(S.barrow);
    mesh(taper(new THREE.BoxGeometry(.75, .35, .6), 1.25, 'y'), M(0x2e7d32, { roughness: .5 }), S.barrow, 0, .55, 0);
    box(.7, .05, .5, M(0x9e9e9e), S.barrow, 0, .7, 0); wheel(S.barrow, .55, 0, .17, .08);
    for (const z of [-.22, .22]) { const h = cyl(.025, .025, 1.3, mat.wood, S.barrow, -.2, .45, z, 6); h.rotation.z = Math.PI / 2 - .2; box(.04, .35, .04, mat.dark, S.barrow, -.15, .18, z); }
    // People: the three trades (hi-vis vests) and the homeowner.
    S.builder = person({ shirt: 0x1e88e5, vest: 0xf9e04b, tool: 'hammer' }); S.builder.g.position.set(14, 0, 12);
    S.crew = person({ shirt: 0x546e7a, vest: 0xff7a1a, hat: 0xffffff }); S.crew.g.position.set(-20, 0, 2);
    S.installer = person({ shirt: 0x8e24aa, vest: 0xb2ff59, hat: 0xff5252 }); S.installer.g.position.set(17, 0, -9); face(S.installer, 0, 0);
    S.owner = person({ shirt: 0x2e7d32, hat: null, hair: 0x4e342e, tool: 'phone' }); S.owner.g.position.set(-10, 0, -3.7); face(S.owner, 0, 0); // in front of the porch step (z -4.9 to -4.3), never in it
    S.installer2 = person({ shirt: 0x00897b, vest: 0xffeb3b, hat: 0x00897b, tool: 'hammer' }); S.installer2.g.position.set(17.2, 0, 12.3); S.installer2.g.visible = false;
    S.people = [S.builder, S.crew, S.installer, S.owner, S.installer2];
    // Equipment fitted by the new heating installer: filter tank, pump, heat pump with a fan; two pipes to the pool.
    S.equip = [];
    const eq = (x, z, build) => { const g = new Group(); g.position.set(6.8 + x, 4, -4 + z); g.visible = false; root.add(g); build(g); S.equip.push(g); };
    const tank = M(0x607d8b, { metalness: .3, roughness: .4 });
    eq(-.75, .2, g => { cyl(.28, .28, .9, tank, g, 0, .45, 0, 18); mesh(new THREE.SphereGeometry(.28, 18, 10, 0, Math.PI * 2, 0, Math.PI / 2), tank, g, 0, .9, 0); cyl(.08, .08, .14, mat.dark, g, 0, 1.22, 0, 10); });
    eq(.05, .4, g => { rbox(.5, .3, .32, .05, M(0x1e88e5, { roughness: .4 }), g, 0, .15, 0); cyl(.14, .14, .4, mat.steel, g, -.32, .18, 0, 14).rotation.z = Math.PI / 2; });
    eq(.6, -.3, g => { rbox(1.0, .8, .42, .06, mat.white, g, 0, .4, 0); mesh(new THREE.TorusGeometry(.27, .03, 8, 24), mat.dark, g, 0, .42, .22);
      S.fan = new Group(); S.fan.position.set(0, .42, .22); g.add(S.fan); for (let i = 0; i < 3; i++) box(.08, .48, .015, mat.dark, S.fan, 0, 0, 0).rotation.z = i * Math.PI / 3;
      for (let i = 0; i < 5; i++) box(.62, .015, .02, mat.steel, g, 0, .22 + i * .1, .235); box(.3, .1, .02, M(0x0b7a5a, { emissive: 0x0b7a5a, emissiveIntensity: .5 }), g, .3, .72, .22); });
    S.pipes = [[5.9, -3.5, -1.7], [5.9, -3.85, -2.0]].map(([x, z, ez], i) => { const g = new Group(); g.position.set(x, .12, z); root.add(g); g.lookAt(4.3, .12, ez);
      const L = Math.hypot(4.3 - x, ez - z); mesh(new THREE.CylinderGeometry(.06, .06, L, 8).rotateX(Math.PI / 2).translate(0, 0, L / 2), M(i ? 0xd32f2f : 0x1565c0, { roughness: .5 }), g);
      g.scale.z = .001; g.visible = false; return g; });
    site = S;
    return S;
  }
  function setPose(ex, p) { if (p.yaw != null) ex.turret.rotation.y = p.yaw; if (p.b != null) ex.boom.rotation.z = p.b; if (p.s != null) ex.stick.rotation.z = p.s; if (p.k != null) ex.bucket.rotation.z = p.k; }
  function pose(ex, to, ms) {
    const from = { yaw: ex.turret.rotation.y, b: ex.boom.rotation.z, s: ex.stick.rotation.z, k: ex.bucket.rotation.z };
    return tween(ms, k => { const e = ease(k); const p = {}; for (const key in to) p[key] = lerp(from[key], to[key], e); setPose(ex, p); });
  }
  // The party dance (dance.js): everyone on the beat set every frame by setBeat (the party music's clock when it
  // plays, otherwise the same tempo on the page clock). dance(p) for a figure in 'dance' mode, stopDance(p) otherwise.
  let beatNow = 0;
  const setBeat = (b) => { beatNow = b; };
  const dance = (p) => danceFrame(p, beatNow);
  const pop = (o, ms = 500, target = 1) => tween(ms, k => o.scale.setScalar(Math.max(.001, back(k) * target)));
  const dustMat = M(0xa1887f, { transparent: true, opacity: .8 });
  function dust(at, n = 10) {
    for (let i = 0; i < n; i++) spawn(mesh(new THREE.IcosahedronGeometry(rnd(.06, .12), 0), dustMat, scene, at.x, at.y, at.z), V(rnd(-1, 1), rnd(1, 3), rnd(-1, 1)), { floor: at.y - 1, ttl: 1, spin: V(5, 0, 5) });
  }
  const drive = (veh, x0, x1, ms, f = ease) => { veh.moving = true; return tween(ms, k => { const x = lerp(x0, x1, f(k)); const dx = x - veh.position.x; veh.position.x = x; veh.wheels?.forEach(w => w.rotation.z -= dx / .42); }).then(() => { veh.moving = false; }); };

  setDusk(0);
  return {
    THREE, V, renderer, scene, camera, controls, HOME, tex, rnd, M, mat, mesh, box, rbox, cyl, label, keepReadable, updateReadable,
    ease, back, lerp, tweens, tween, wait, particles, spawn, stepParticles, windU, trees, clouds, birds, falling,
    dropLeaf, streaks, puffs, puff, vaultPos, ingotGeo, posts, setLamp, person, peopleReady, partyReady, syncPeople, walk, face, dance, stopDance, setBeat, buildSite, setPose, pose,
    pop, dust, drive, rippleTex, PW, PD, DEPTH, buildTruck, materials, sun, sign, wheel, setDusk,
  };
}
