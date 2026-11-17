// Technical plan of the pool. One drawing, two renderings:
// - renderPlanSvg: the architect's plan in SVG (light squared paper, sharp grey lines, dimensions, labels HOUSE,
//   terrace, excavation, POOL 8 × 4 m, plant room, heat pump, power line, beach, planting beds). Every element carries
//   data-group; the groups of the step in progress are drawn in colour, the others in grey. Variant 'full' for the plan
//   view, variant 'medallion' for the small plan over the 3D scene. Pure string building: importable by node --test.
// - createBlueprint: the same plan laid flat on the lawn in the 3D scene, seen from above when the camera comes down.
//   It takes three from the scene API (world.THREE): no static import of three here.
import { GROUP_COLORS, PLAN_ELEMENTS, PLAN_GROUPS } from './plan-groups.js';

const GREY_LINE = '#6f7477';
const GREY_FILL = '#e4e4e0';
const PAPER = '#f7f6f1';
const GRID = '#dfe3e6';
const INK = '#4b5155';

/** Class carried by every element of a lit group (the groups of the step hovered or in progress). */
export const LIT_CLASS = 'is-lit';

/** Labels of the plan, written on the drawing. */
export const PLAN_LABELS = Object.freeze(['HOUSE', 'terrace', 'excavation', 'POOL 8 × 4 m', 'plant room', 'heat pump', 'power line', 'beach', 'planting beds']);

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Drawing in plan units (1 m = 20 units, x right, y down). Each shape: [group, element id, kind, ...geometry, options].
// kinds: rect (x, y, w, h), circle (cx, cy, r), ellipse (cx, cy, rx, ry), line (points), text (x, y, label).
const POOL = { x: 260, y: 200, w: 160, h: 80 };
const SHAPES = [
  ['garden', 'hedge', 'rect', 8, 8, 624, 424, { fill: 'none', dash: '2 6', width: 3 }],
  ['garden', 'house', 'rect', 24, 24, 196, 116, {}],
  ['garden', 'terrace', 'rect', 24, 140, 196, 56, { hatch: true }],
  ['garden', 'deck', 'rect', 226, 166, 228, 148, { fill: 'none', width: 10, soft: true }],
  ['excavation', 'dig', 'rect', 248, 188, 184, 104, { fill: 'none', dash: '8 5', width: 2 }],
  ['excavation', 'setting-out', 'line', [[236, 180], [444, 180]], { dash: '3 4' }],
  ['excavation', 'setting-out', 'line', [[236, 300], [444, 300]], { dash: '3 4' }],
  ['shell', 'basin', 'rect', POOL.x, POOL.y, POOL.w, POOL.h, { width: 3 }],
  ['liner', 'liner', 'rect', POOL.x + 5, POOL.y + 5, POOL.w - 10, POOL.h - 10, { fill: 'water' }],
  ['shell', 'steps', 'rect', 392, 205, 23, 70, { stripes: 3 }],
  ['shell', 'coping', 'rect', 254, 194, 172, 92, { fill: 'none', width: 4 }],
  ['plumbing', 'skimmers', 'rect', 292, 192, 14, 9, {}],
  ['plumbing', 'skimmers', 'rect', 372, 192, 14, 9, {}],
  ['plumbing', 'returns', 'circle', 300, 282, 4, {}],
  ['plumbing', 'returns', 'circle', 380, 282, 4, {}],
  ['plumbing', 'pipes', 'line', [[299, 192], [299, 160], [520, 160], [520, 124]], { width: 2.5 }],
  ['plumbing', 'pipes', 'line', [[380, 286], [380, 330], [560, 330], [560, 124]], { width: 2.5 }],
  ['electrical', 'power-line', 'line', [[220, 60], [500, 60], [500, 80]], { dash: '10 4 2 4', width: 2 }],
  ['electrical', 'switchboard', 'rect', 494, 80, 12, 10, {}],
  ['electrical', 'lights', 'circle', 340, 205, 3.5, {}],
  ['electrical', 'lights', 'circle', 340, 275, 3.5, {}],
  ['plant-room', 'plant-room', 'rect', 500, 64, 90, 60, { width: 2.5 }],
  ['plant-room', 'pump', 'rect', 520, 96, 18, 14, {}],
  ['plant-room', 'filter', 'circle', 562, 100, 9, {}],
  ['heating', 'heat-pump', 'rect', 520, 140, 56, 28, { width: 2 }],
  ['heating', 'heat-pipes', 'line', [[548, 140], [548, 124]], { width: 2.5 }],
  ['garden', 'beds', 'ellipse', 520, 380, 70, 26, { fill: 'garden' }],
  ['garden', 'beds', 'ellipse', 120, 300, 62, 34, { fill: 'garden' }],
  ['garden', 'beds', 'ellipse', 300, 390, 54, 18, { fill: 'garden' }],
  ['excavation', 'dimensions', 'line', [[260, 336], [420, 336]], { ticks: true }],
  ['excavation', 'dimensions', 'line', [[236, 200], [236, 280]], { ticks: true }],
];
const TEXTS = [
  ['garden', 122, 86, 'HOUSE', { size: 16, weight: 700 }],
  ['garden', 122, 172, 'terrace', {}],
  ['excavation', 340, 183, 'excavation', { size: 10 }],
  ['shell', 336, 244, 'POOL 8 × 4 m', { size: 14, weight: 700 }],
  ['plant-room', 545, 58, 'plant room', {}],
  ['heating', 548, 184, 'heat pump', {}],
  ['electrical', 360, 52, 'power line', {}],
  ['garden', 340, 326, 'beach', { size: 10 }],
  ['garden', 120, 348, 'planting beds', {}],
  ['excavation', 340, 352, '8 m', { size: 10, medal: false }],
  ['excavation', 222, 244, '4 m', { size: 10, medal: false }],
];

function colours(group, lit) {
  const on = lit.has(group);
  const c = GROUP_COLORS[group];
  return { on, stroke: on ? c : GREY_LINE, fill: on ? `${c}55` : GREY_FILL, solid: on ? c : '#c9cbcc' };
}

function shapeSvg([group, id, kind, ...rest], lit) {
  const { on, stroke, fill, solid } = colours(group, lit);
  const opts = rest[rest.length - 1] ?? {};
  const fillOf = opts.fill === 'none' ? 'none' : opts.fill === 'water' ? (on ? `${GROUP_COLORS.liner}88` : '#d5dadc') : opts.fill === 'garden' ? (on ? `${GROUP_COLORS.garden}66` : '#dcdedb') : fill;
  const attrs = `data-group="${group}" data-element="${id}" data-lit="${on}"${on ? ` class="${LIT_CLASS}"` : ''} stroke="${opts.soft && !on ? '#d0d2d0' : stroke}" stroke-width="${opts.width ?? 1.6}"${opts.dash ? ` stroke-dasharray="${opts.dash}"` : ''}`;
  if (kind === 'rect') {
    const [x, y, w, h] = rest;
    let out = `<rect ${attrs} x="${x}" y="${y}" width="${w}" height="${h}" fill="${fillOf}"/>`;
    if (opts.stripes) for (let i = 1; i < opts.stripes; i++) out += `<line data-group="${group}" data-element="${id}" data-lit="${on}" x1="${x + (w * i) / opts.stripes}" y1="${y}" x2="${x + (w * i) / opts.stripes}" y2="${y + h}" stroke="${stroke}" stroke-width="1"/>`;
    if (opts.hatch) for (let i = 12; i < w; i += 14) out += `<line data-group="${group}" data-element="${id}" data-lit="${on}" x1="${x + i}" y1="${y}" x2="${x + i - 10}" y2="${y + h}" stroke="${stroke}" stroke-width="0.6"/>`;
    return out;
  }
  if (kind === 'circle') { const [cx, cy, r] = rest; return `<circle ${attrs} cx="${cx}" cy="${cy}" r="${r}" fill="${solid}"/>`; }
  if (kind === 'ellipse') { const [cx, cy, rx, ry] = rest; return `<ellipse ${attrs} cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}" fill="${fillOf}"/>`; }
  if (kind === 'line') {
    const [pts] = rest;
    let out = `<polyline ${attrs} fill="none" points="${pts.map((p) => p.join(',')).join(' ')}"/>`;
    if (opts.ticks) {
      const [[x1, y1], [x2, y2]] = pts;
      const v = x1 === x2;
      for (const [x, y] of [[x1, y1], [x2, y2]]) out += `<line data-group="${group}" data-element="${id}" data-lit="${on}" x1="${v ? x - 5 : x}" y1="${v ? y : y - 5}" x2="${v ? x + 5 : x}" y2="${v ? y : y + 5}" stroke="${stroke}" stroke-width="1.4"/>`;
    }
    return out;
  }
  return '';
}

/**
 * The plan in SVG.
 * @param {{ variant?: 'full'|'medallion', lit?: string[], title?: string }} o
 * @returns {string}
 */
export function renderPlanSvg({ variant = 'full', lit = [], title = 'Technical plan of the pool, seen from above' } = {}) {
  const on = new Set(lit.filter((g) => PLAN_GROUPS.includes(g)));
  const medal = variant === 'medallion';
  const grid = `plan-grid-${medal ? 'm' : 'f'}`;
  const body = SHAPES.map((s) => shapeSvg(s, on)).join('');
  const texts = TEXTS.filter(([, , , , o]) => !(medal && o.medal === false)).map(([group, x, y, label, o]) => {
    const c = on.has(group) ? GROUP_COLORS[group] : INK;
    return `<text data-group="${group}" data-lit="${on.has(group)}"${on.has(group) ? ` class="${LIT_CLASS}"` : ''} x="${x}" y="${y}" fill="${c}" font-size="${(o.size ?? 12) * (medal ? 1.5 : 1)}" font-weight="${o.weight ?? 500}" text-anchor="middle" font-family="system-ui, sans-serif">${esc(label)}</text>`;
  }).join('');
  // Inline SVG in the HTML page: no namespace attribute needed (and no URL in the app sources).
  return `<svg class="plan-svg plan-${variant}" data-variant="${variant}" data-groups-declared="${PLAN_GROUPS.join(' ')}" viewBox="0 0 640 440" role="img" aria-label="${esc(title)}">`
    + `<defs><pattern id="${grid}" width="20" height="20" patternUnits="userSpaceOnUse"><path d="M 20 0 L 0 0 0 20" fill="none" stroke="${GRID}" stroke-width="0.8"/></pattern></defs>`
    + `<rect x="0" y="0" width="640" height="440" fill="${PAPER}"/><rect x="0" y="0" width="640" height="440" fill="url(#${grid})"/>`
    + `${body}${texts}</svg>`;
}

/** Groups declared by an SVG plan (data-group attributes), each once, in the order of PLAN_GROUPS. */
export function declaredGroups(svg) {
  const found = new Set([...String(svg).matchAll(/data-group="([^"]+)"/g)].map((m) => m[1]));
  return PLAN_GROUPS.filter((g) => found.has(g));
}

/** Groups drawn in colour in an SVG plan. */
export function litGroups(svg) {
  const found = new Set([...String(svg).matchAll(/data-group="([^"]+)"[^>]*data-lit="true"/g)].map((m) => m[1]));
  return PLAN_GROUPS.filter((g) => found.has(g));
}

// ---------- the plan laid on the lawn, in 3D ----------

const GREY = 0xa3a7a9;
const GREY_DARK = 0x6f7477;
const PAPER_3D = 0xe9e6df;

/** Drawing of each element in garden coordinates (x right, z toward the viewer), metres. */
function drawing(PW, PD) {
  const hw = PW / 2, hd = PD / 2;
  return {
    hedge: [{ circle: [0, 0, 21.2, 0.9] }],
    house: [{ rect: [-11, -7, 5.4, 4.4] }],
    terrace: [{ rect: [-15.4, -6.4, 3.1, 3.2] }],
    deck: [{ ring: [0, 0, PW + 3.2, PD + 3.2, 1.2] }],
    dig: [{ ring: [0, 0, PW + 1, PD + 1, 0.22] }],
    'setting-out': [{ line: [-hw - 1.2, -hd - 0.7, hw + 1.2, -hd - 0.7, 0.05] }, { line: [-hw - 1.2, hd + 0.7, hw + 1.2, hd + 0.7, 0.05] }],
    basin: [{ rect: [0, 0, PW, PD] }],
    liner: [{ rect: [0, 0, PW - 0.3, PD - 0.3] }],
    steps: [{ rect: [hw - 0.7, hd - 0.95, 1.2, 1.45] }],
    coping: [{ ring: [0, 0, PW + 0.5, PD + 0.5, 0.25] }],
    skimmers: [{ rect: [-2, -hd - 0.25, 0.45, 0.35] }, { rect: [2, -hd - 0.25, 0.45, 0.35] }],
    returns: [{ disc: [-2.6, hd - 0.05, 0.18] }, { disc: [2.6, hd - 0.05, 0.18] }],
    pipes: [{ line: [-2, -hd - 0.45, 5.6, -hd - 0.45, 0.09] }, { line: [5.6, -hd - 0.45, 5.6, -3.6, 0.09] }, { line: [2.6, hd + 0.3, 6.2, hd + 0.3, 0.09] }, { line: [6.2, hd + 0.3, 6.2, -3.2, 0.09] }],
    'power-line': [{ line: [-8.3, -5.6, 5.4, -5.6, 0.07] }, { line: [5.4, -5.6, 5.4, -4.6, 0.07] }],
    switchboard: [{ rect: [5.4, -4.6, 0.5, 0.3] }],
    'plant-room': [{ ring: [6.8, -4, 2.6, 1.8, 0.12] }],
    pump: [{ rect: [6.9, -3.7, 0.5, 0.35] }],
    filter: [{ disc: [6.1, -3.9, 0.3] }],
    'heat-pump': [{ rect: [9.4, -4, 1.0, 0.5] }],
    'heat-pipes': [{ line: [8.9, -4, 7.6, -4, 0.08] }],
    beds: [{ disc: [6.5, 4.4, 1.1] }, { disc: [-7.2, 2.6, 1.0] }, { disc: [-3, -4.9, 0.8] }],
    dimensions: [{ line: [-hw, -hd - 2.6, hw, -hd - 2.6, 0.05] }, { line: [-hw - 2.4, -hd, -hw - 2.4, hd, 0.05] }],
  };
}

/**
 * The plan laid on the lawn: lighting by group, hover highlight and fade when the camera comes down.
 * @param {{ THREE: object, scene: object, PW: number, PD: number }} world
 */
export function createBlueprint({ THREE, scene, PW, PD }) {
  const fill = {}; const line = {};
  for (const g of PLAN_GROUPS) {
    fill[g] = new THREE.MeshBasicMaterial({ color: g === 'garden' ? PAPER_3D : GREY, transparent: true, opacity: 0.92, depthWrite: false, toneMapped: false });
    line[g] = new THREE.MeshBasicMaterial({ color: GREY_DARK, transparent: true, opacity: 1, depthWrite: false, toneMapped: false });
  }
  const root = new THREE.Group();
  root.name = 'technical-plan';
  const pickables = [];
  const flat = (geo, m, y, id) => {
    const o = new THREE.Mesh(geo.rotateX(-Math.PI / 2), m);
    o.position.y = y;
    o.userData.elementId = id;
    o.renderOrder = 2;
    root.add(o);
    pickables.push(o);
    return o;
  };
  const shapes = drawing(PW, PD);
  for (const el of PLAN_ELEMENTS) {
    const m = fill[el.group];
    const ml = line[el.group];
    const y = 0.02 + PLAN_ELEMENTS.indexOf(el) * 0.0015;
    for (const s of shapes[el.id] ?? []) {
      if (s.rect) {
        const [cx, cz, w, d] = s.rect;
        flat(new THREE.PlaneGeometry(w, d), m, y, el.id).position.set(cx, y, cz);
      } else if (s.ring) {
        const [cx, cz, w, d, t] = s.ring;
        const shape = new THREE.Shape();
        shape.moveTo(-w / 2, -d / 2); shape.lineTo(w / 2, -d / 2); shape.lineTo(w / 2, d / 2); shape.lineTo(-w / 2, d / 2); shape.lineTo(-w / 2, -d / 2);
        const hole = new THREE.Path();
        hole.moveTo(-w / 2 + t, -d / 2 + t); hole.lineTo(-w / 2 + t, d / 2 - t); hole.lineTo(w / 2 - t, d / 2 - t); hole.lineTo(w / 2 - t, -d / 2 + t); hole.lineTo(-w / 2 + t, -d / 2 + t);
        shape.holes.push(hole);
        flat(new THREE.ShapeGeometry(shape), ml, y, el.id).position.set(cx, y, cz);
      } else if (s.disc) {
        const [cx, cz, r] = s.disc;
        flat(new THREE.CircleGeometry(r, 40), m, y, el.id).position.set(cx, y, cz);
      } else if (s.circle) {
        const [cx, cz, r, t] = s.circle;
        flat(new THREE.RingGeometry(r - t / 2, r + t / 2, 96), ml, y, el.id).position.set(cx, y, cz);
      } else if (s.line) {
        const [x1, z1, x2, z2, w] = s.line;
        const o = flat(new THREE.PlaneGeometry(Math.hypot(x2 - x1, z2 - z1), w), ml, y, el.id);
        o.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
        o.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
      }
    }
  }
  scene.add(root);

  const highlight = new THREE.MeshBasicMaterial({ color: 0xffb547, toneMapped: false });
  const lit = new Set();
  const target = {};
  const current = {};
  for (const g of PLAN_GROUPS) { current[g] = new THREE.Color(g === 'garden' ? PAPER_3D : GREY); target[g] = current[g].clone(); }

  /** Lights the groups of the step in progress; groups of finished steps keep a soft tint. */
  function setLit(groups = [], finished = []) {
    lit.clear();
    for (const g of groups) if (PLAN_GROUPS.includes(g)) lit.add(g);
    for (const g of PLAN_GROUPS) {
      const base = new THREE.Color(g === 'garden' ? PAPER_3D : GREY);
      target[g] = lit.has(g) ? new THREE.Color(GROUP_COLORS[g]) : finished.includes(g) ? base.lerp(new THREE.Color(GROUP_COLORS[g]), 0.35) : base;
    }
  }

  let hovered = null;
  function setHover(mesh) {
    if (hovered === mesh) return;
    if (hovered) hovered.material = hovered.userData.baseMaterial;
    hovered = mesh;
    if (mesh) { mesh.userData.baseMaterial = mesh.userData.baseMaterial ?? mesh.material; mesh.material = highlight; }
  }

  let opacity = 1;
  let opacityTarget = 1;
  /** Shows (1) or fades out (0) the plan laid in the garden. */
  function setGardenVisible(on) { opacityTarget = on ? 1 : 0; if (on) root.visible = true; }

  /** Per-frame update: colour transitions and fade, damped. */
  function update(dt) {
    const k = 1 - Math.exp(-6 * dt);
    for (const g of PLAN_GROUPS) {
      current[g].lerp(target[g], k);
      fill[g].color.copy(current[g]);
      line[g].color.copy(current[g]).multiplyScalar(lit.has(g) ? 0.8 : 0.68);
    }
    highlight.color.setHSL(0.1, 0.9, 0.58 + 0.08 * Math.sin(performance.now() / 160));
    opacity += (opacityTarget - opacity) * (1 - Math.exp(-3 * dt));
    for (const g of PLAN_GROUPS) { fill[g].opacity = 0.92 * opacity; line[g].opacity = opacity; }
    root.visible = opacity > 0.02;
  }

  return { garden: root, gardenPickables: pickables, setLit, setHover, setGardenVisible, update, lit: () => [...lit] };
}
