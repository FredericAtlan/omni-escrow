// Graph framing: zoom ≥ 1 and font ≥ 13 px at 1280×720, occupancy ≥ 70 %, centring, margin,
// re-framing depending on the panel size, on resize and when a run starts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './abi-utils.mjs';
import {
  computeGraphFit, DEMO_LAYOUT, DEMO_LEFT_PANEL, DEMO_VIEWPORT, demoLeftPanel, GRAPH_EDGE_ALLOWANCE, GRAPH_FIT_PADDING,
  GRAPH_MAX_ZOOM, GRAPH_MIN_ZOOM, NODE_FONT_PX, NODE_HEIGHT, NODE_LABEL_FONT_PX, NODE_WIDTH, projectBounds,
} from '../apps/web/src/logic/graph-fit.js';
import { getGraphBounds, GRAPH_BOUNDS, initialNodes, NODES } from '../apps/web/src/logic/graph-model.js';
import {
  computeFit, FIT_MARGIN_PX, GAP_MAX, GAP_MIN, graphPanelSize, MIN_TEXT_PX, nodesBoundingBox, WIDE_LAYOUT,
} from '../apps/web/src/logic/graph-fit.js';
import * as model from '../apps/web/src/logic/graph-model.js';

const read = (...p) => readFileSync(join(ROOT, ...p), 'utf8');
const WEB_SRC = ['apps', 'web', 'src'];
const EPS = 1e-9;

/** Checks that `fit` contains `bounds` in `panel` with the margin, and centres it. */
function assertContainedAndCentered(panel, bounds, fit, padding = GRAPH_FIT_PADDING) {
  const r = projectBounds(bounds, fit);
  const right = panel.width - (r.left + r.width);
  const bottom = panel.height - (r.top + r.height);
  for (const [side, m] of Object.entries({ left: r.left, top: r.top, right, bottom })) {
    assert.ok(m >= padding - EPS, `${side} margin ${m.toFixed(2)} px < ${padding} px (panel ${panel.width}×${panel.height})`);
  }
  assert.ok(Math.abs(r.left - right) < 1e-6, 'centred horizontally');
  assert.ok(Math.abs(r.top - bottom) < 1e-6, 'centred vertically');
  return r;
}

test('constants: 1280×720 viewport, left panel derived from the layout, minimal zoom = readability, font ≥ 11 px', () => {
  assert.deepEqual({ ...DEMO_VIEWPORT }, { width: 1280, height: 720 });
  assert.equal(GRAPH_MIN_ZOOM, MIN_TEXT_PX / NODE_FONT_PX);
  assert.ok(NODE_FONT_PX >= 11);
  assert.ok(NODE_LABEL_FONT_PX > NODE_FONT_PX);
  assert.ok(GRAPH_FIT_PADDING > 0);
  assert.deepEqual({ ...DEMO_LEFT_PANEL }, {
    width: 1280 - DEMO_LAYOUT.sidePanelWidth,
    height: 720 - DEMO_LAYOUT.topbarHeight - DEMO_LAYOUT.commandBarHeight,
  });
  assert.equal(DEMO_LAYOUT.commandBarHeight, 52, 'command bar (formerly the demo bar)');
  assert.deepEqual(demoLeftPanel({ width: 1600, height: 900 }), { width: 1600 - DEMO_LAYOUT.sidePanelWidth, height: 900 - 56 - 52 });
});

test('styles.css carries the DEMO_LAYOUT values at 1280 px; the graph fills the panel; node font not hard-coded', () => {
  const css = read(...WEB_SRC, 'styles.css');
  const media = /@media \(max-width: 1280px\) \{([\s\S]*?)\n\}/.exec(css)?.[1];
  assert.ok(media, 'bloc @media (max-width: 1280px)');
  assert.match(media, new RegExp(`--panel-width:\\s*${DEMO_LAYOUT.sidePanelWidth}px`));
  assert.match(media, new RegExp(`\\.topbar \\{[^}]*height:\\s*${DEMO_LAYOUT.topbarHeight}px`));
  assert.match(media, new RegExp(`\\.command-bar \\{[^}]*height:\\s*${DEMO_LAYOUT.commandBarHeight}px`));
  const graph = /^\.graph \{([^}]*)\}/m.exec(css)?.[1] ?? '';
  assert.match(graph, /width:\s*100%/);
  assert.match(graph, /height:\s*100%/);
  const node = /^\.node \{([^}]*)\}/m.exec(css)?.[1] ?? '';
  assert.doesNotMatch(node, /(^|[\s;])width:/, '.node: width set by EscrowNode.jsx (graph-fit.js)');
  assert.doesNotMatch(node, /font-size:/, '.node: font set by EscrowNode.jsx (graph-fit.js)');
  assert.doesNotMatch(/^\.node-label \{([^}]*)\}/m.exec(css)?.[1] ?? '', /font-size:/);
  for (const sel of ['.node-role', '.node-chain', '.node-escrow']) {
    const block = new RegExp(`^\\${sel} \\{([^}]*)\\}`, 'm').exec(css)?.[1] ?? '';
    const px = /font-size:\s*(\d+)px/.exec(block);
    assert.ok(!px || Number(px[1]) >= 11, `${sel}: font ${px?.[1]} px`);
  }
  const label = /^\.edge-label \{([^}]*)\}/m.exec(css)?.[1] ?? '';
  // A literal size or a type token of the desktop :root scale (M23: tokens, 12 px floor).
  const token = /font-size:\s*var\(--oe-(fs-\w+)\)/.exec(label)?.[1];
  const labelPx = token ? Number(new RegExp(`--oe-${token}:\\s*(\\d+)px`).exec(css)?.[1]) : Number(/font-size:\s*(\d+)px/.exec(label)?.[1]);
  assert.ok(labelPx >= 11, 'edge labels ≥ 11 px');
  const nodeJsx = read(...WEB_SRC, 'components', 'EscrowNode.jsx');
  assert.match(nodeJsx, /from '\.\.\/logic\/graph-fit\.js'/);
  assert.match(nodeJsx, /width: NODE_WIDTH, height: NODE_HEIGHT, fontSize: NODE_FONT_PX/);
  assert.match(nodeJsx, /style=\{NODE_STYLE\}/);
});

test('graph-model: bounding box of the real nodes (graph-fit.js dimensions + overflow of the refund edge)', () => {
  const xs = NODES.map((n) => n.position.x);
  const ys = NODES.map((n) => n.position.y);
  assert.deepEqual({ ...GRAPH_BOUNDS }, {
    x: Math.min(...xs),
    y: Math.min(...ys),
    width: Math.max(...xs) + NODE_WIDTH - Math.min(...xs),
    height: Math.max(...ys) + NODE_HEIGHT + GRAPH_EDGE_ALLOWANCE - Math.min(...ys),
  });
  assert.deepEqual(getGraphBounds(initialNodes()), GRAPH_BOUNDS, 'same bounds from the XYFlow nodes');
  assert.throws(() => getGraphBounds([]), TypeError);
  // No overlapping nodes.
  for (const a of NODES) {
    for (const b of NODES) {
      if (a === b) continue;
      const apart = Math.abs(a.position.x - b.position.x) >= NODE_WIDTH || Math.abs(a.position.y - b.position.y) >= NODE_HEIGHT;
      assert.ok(apart, `${a.id} overlaps ${b.id}`);
    }
  }
});

test('1280×720: zoom ≥ minimal zoom and NODE_FONT_PX × zoom ≥ MIN_TEXT_PX', () => {
  const fit = computeGraphFit(DEMO_LEFT_PANEL, GRAPH_BOUNDS);
  assert.ok(fit.zoom >= GRAPH_MIN_ZOOM, `zoom ${fit.zoom}`);
  assert.ok(NODE_FONT_PX * fit.zoom >= MIN_TEXT_PX, `police effective ${NODE_FONT_PX * fit.zoom} px`);
  // The zoom is not obtained through the floor: the graph really fits in the panel at this zoom.
  const natural = Math.min(
    (DEMO_LEFT_PANEL.width - 2 * GRAPH_FIT_PADDING) / GRAPH_BOUNDS.width,
    (DEMO_LEFT_PANEL.height - 2 * GRAPH_FIT_PADDING) / GRAPH_BOUNDS.height,
  );
  assert.ok(natural >= GRAPH_MIN_ZOOM, `natural zoom ${natural} < 1: nodes too far apart`);
  assert.equal(fit.zoom, Math.min(GRAPH_MAX_ZOOM, natural));
});

test('1280×720: occupancy ≥ 70 % of the constraining dimension, centred, margin ≥ GRAPH_FIT_PADDING', () => {
  const panel = DEMO_LEFT_PANEL;
  const fit = computeGraphFit(panel, GRAPH_BOUNDS);
  const r = assertContainedAndCentered(panel, GRAPH_BOUNDS, fit);
  const xRatio = (panel.width - 2 * GRAPH_FIT_PADDING) / GRAPH_BOUNDS.width;
  const yRatio = (panel.height - 2 * GRAPH_FIT_PADDING) / GRAPH_BOUNDS.height;
  const occupancy = xRatio <= yRatio ? r.width / panel.width : r.height / panel.height;
  assert.ok(occupancy >= 0.7, `occupation ${(occupancy * 100).toFixed(1)} %`);
  assert.ok(r.width / panel.width >= 0.7 || r.height / panel.height >= 0.7);
});

test('same framing as getViewportForBounds of @xyflow/system (installed library), margin in px', async () => {
  const { getViewportForBounds } = await import('@xyflow/system');
  for (const panel of [DEMO_LEFT_PANEL, { width: 1200, height: 800 }]) {
    const ours = computeGraphFit(panel, GRAPH_BOUNDS);
    const ref = getViewportForBounds(GRAPH_BOUNDS, panel.width, panel.height, GRAPH_MIN_ZOOM, GRAPH_MAX_ZOOM, `${GRAPH_FIT_PADDING}px`);
    assert.ok(Math.abs(ours.zoom - ref.zoom) < 1e-9, `zoom ${ours.zoom} ≠ ${ref.zoom}`);
    // XYFlow rounds the applied margins down (calculateAppliedPaddings): difference ≤ 1 px.
    assert.ok(Math.abs(ours.x - ref.x) <= 1 && Math.abs(ours.y - ref.y) <= 1, `translation (${ours.x}, ${ours.y}) ≠ (${ref.x}, ${ref.y})`);
  }
});

test('two panel sizes → two different framings, each contained and centred; bounded zoom; invalid inputs', () => {
  const a = { width: DEMO_LEFT_PANEL.width, height: DEMO_LEFT_PANEL.height };
  const b = { width: 1200, height: 800 };
  const fa = computeGraphFit(a, GRAPH_BOUNDS);
  const fb = computeGraphFit(b, GRAPH_BOUNDS);
  assert.notDeepEqual(fa, fb);
  assert.ok(fb.zoom > fa.zoom, 'bigger panel → bigger zoom');
  assertContainedAndCentered(a, GRAPH_BOUNDS, fa);
  assertContainedAndCentered(b, GRAPH_BOUNDS, fb);
  assert.deepEqual(computeGraphFit(a, GRAPH_BOUNDS), fa, 'deterministic');
  const huge = computeGraphFit({ width: 4000, height: 3000 }, GRAPH_BOUNDS);
  assert.equal(huge.zoom, GRAPH_MAX_ZOOM);
  const tiny = computeGraphFit({ width: 500, height: 300 }, GRAPH_BOUNDS);
  assert.equal(tiny.zoom, GRAPH_MIN_ZOOM, 'never below the readability zoom');
  assert.equal(computeGraphFit({ width: 500, height: 300 }, GRAPH_BOUNDS, { minZoom: 0.1 }).zoom < 1, true);
  const shifted = computeGraphFit(a, { ...GRAPH_BOUNDS, x: GRAPH_BOUNDS.x + 100 });
  assert.equal(shifted.zoom, fa.zoom);
  assert.ok(Math.abs(shifted.x - (fa.x - 100 * fa.zoom)) < 1e-9, 're-centring of a shifted box');
  assert.throws(() => computeGraphFit({ width: 0, height: 600 }, GRAPH_BOUNDS), TypeError);
  assert.throws(() => computeGraphFit(a, { x: 0, y: 0, width: 0, height: 10 }), TypeError);
  assert.throws(() => computeGraphFit(a, GRAPH_BOUNDS, { minZoom: 2, maxZoom: 1 }), TypeError);
});

// Re-framing goes through computeFit (adaptive gap) instead of computeGraphFit + fitView.
test('CockpitGraph.jsx: ResizeObserver on the panel, re-framing by computeFit on resize and on start', () => {
  const src = read(...WEB_SRC, 'components', 'CockpitGraph.jsx');
  assert.match(src, /new ResizeObserver\(/);
  assert.match(src, /observer\.observe\(el\)/);
  assert.match(src, /observer\.disconnect\(\)/);
  assert.match(src, /useMemo\(\(\) => computeFit\(\{ panel \}\), \[panel\]\)/, 'viewport recomputed when the panel changes');
  assert.match(src, /setViewport\(viewport, /);
  assert.match(src, /\[ready, viewport, fitKey, setViewport\]/, 're-framing triggered again when the viewport or fitKey changes');
  assert.match(src, /minZoom=\{GRAPH_MIN_ZOOM\}/);
  assert.match(src, /maxZoom=\{GRAPH_MAX_ZOOM\}/);
  assert.match(src, /<AutoFit viewport=\{fit\.viewport\} fitKey=\{fitKey\} \/>/);
  // The scenario screen re-frames on every Play; the "Play the demo" tour replays this screen (S1 then S2).
  const screen = read(...WEB_SRC, 'components', 'ScenarioScreen.jsx');
  assert.match(screen, /setFitKey\(\(k\) => k \+ 1\)/);
  assert.match(screen, /<CockpitGraph nodes=\{graphNodes\} edges=\{graph\.edges\} fitKey=\{fitKey\} \/>/);
});

test('tour: each chapter (S1 then S2) and each Replay re-trigger the framing, in Live as in Simulate', () => {
  const screen = read(...WEB_SRC, 'components', 'ScenarioScreen.jsx');
  // Simulate (chapter or resume after a switch) and Run live (fresh read): new fitKey on start.
  const sim = screen.slice(screen.indexOf('const playSimulate = useCallback'), screen.indexOf('const startLive = useCallback'));
  assert.match(sim, /graphDispatch\(\{ type: 'reset' \}\);\s*setFitKey\(\(k\) => k \+ 1\);/);
  const live = screen.slice(screen.indexOf('const startLive = useCallback'), screen.indexOf('const play = useCallback'));
  assert.match(live, /if \(fresh\) \{[\s\S]*?setFitKey\(\(k\) => k \+ 1\);/);
  // The tour remounts the screen on every chapter and every Replay (key = start + scenario).
  const tour = read(...WEB_SRC, 'components', 'TourScreen.jsx');
  assert.match(tour, /key=\{`\$\{run\}-\$\{scenario\.id\}`\}/);
  assert.match(tour, /setRun\(\(r\) => r \+ 1\)/);
});

// ---------- Framing (nodes fully visible at 1280×720 and 1920×1080) ----------

const TARGETS = [
  { label: '1280×720', win: { width: 1280, height: 720 } },
  { label: '1920×1080', win: { width: 1920, height: 1080 } },
];

/** Screen rectangle of the node box: (p × zoom + viewport.x, p × zoom + viewport.y). */
function screenBox(fit) {
  const { x, y, zoom } = fit.viewport;
  const b = nodesBoundingBox(fit.nodes);
  return { left: b.minX * zoom + x, top: b.minY * zoom + y, right: b.maxX * zoom + x, bottom: b.maxY * zoom + y };
}

/** Inclusion with margin in [m, W − m] × [m, H − m], node by node and for the whole box. */
function assertInside(panel, fit, where) {
  const m = FIT_MARGIN_PX;
  const s = screenBox(fit);
  assert.ok(s.left >= m - EPS, `${where}: left edge ${s.left.toFixed(2)} < ${m}`);
  assert.ok(s.top >= m - EPS, `${where}: top edge ${s.top.toFixed(2)} < ${m}`);
  assert.ok(s.right <= panel.width - m + EPS, `${where}: right edge ${s.right.toFixed(2)} > ${panel.width - m}`);
  assert.ok(s.bottom <= panel.height - m + EPS, `${where}: bottom edge ${s.bottom.toFixed(2)} > ${panel.height - m}`);
  for (const n of fit.nodes) {
    const l = n.position.x * fit.zoom + fit.viewport.x;
    const r = (n.position.x + n.width) * fit.zoom + fit.viewport.x;
    assert.ok(l >= m - EPS && r <= panel.width - m + EPS, `${where}: node ${n.id} out of frame (${l.toFixed(1)} → ${r.toFixed(1)})`);
  }
  return s;
}

test('graph-fit: framing constants (24 px margin, text ≥ 10 px, gaps) and styles.css aligned at 1920×1080', () => {
  assert.equal(FIT_MARGIN_PX, 24);
  assert.equal(MIN_TEXT_PX, 10);
  assert.ok(GAP_MIN > 0 && GAP_MIN < GAP_MAX, `gaps ${GAP_MIN} < ${GAP_MAX}`);
  assert.equal(GAP_MAX, model.DEFAULT_GAP);
  assert.equal(NODE_WIDTH, model.NODE_WIDTH, 'graph-fit re-exports the graph-model dimensions');
  assert.equal(NODE_HEIGHT, model.NODE_HEIGHT);
  assert.equal(NODE_FONT_PX, model.NODE_FONT_PX);
  assert.deepEqual(graphPanelSize({ width: 1280, height: 720 }), { ...DEMO_LEFT_PANEL });
  assert.deepEqual(graphPanelSize({ width: 1920, height: 1080 }), {
    width: 1920 - WIDE_LAYOUT.sidePanelWidth,
    height: 1080 - WIDE_LAYOUT.topbarHeight - WIDE_LAYOUT.commandBarHeight,
  });
  const css = read(...WEB_SRC, 'styles.css');
  assert.match(css, new RegExp(`\\.cockpit \\{ --panel-width: ${WIDE_LAYOUT.sidePanelWidth}px;`));
  const wide = /@media \(min-width: 1281px\) \{([\s\S]*?)\n\}/.exec(css)?.[1];
  assert.ok(wide, 'bloc @media (min-width: 1281px)');
  assert.match(wide, new RegExp(`\\.topbar \\{[^}]*height:\\s*${WIDE_LAYOUT.topbarHeight}px`));
  assert.match(wide, new RegExp(`\\.command-bar \\{[^}]*height:\\s*${WIDE_LAYOUT.commandBarHeight}px`));
  assert.throws(() => graphPanelSize({ width: 0, height: 720 }), TypeError);
});

for (const { label, win } of TARGETS) {
  test(`${label}: node bounding box inside the panel with a ${FIT_MARGIN_PX} px margin (DAO included)`, () => {
    const panel = graphPanelSize(win);
    const fit = computeFit({ panel });
    assert.equal(fit.fits, true);
    assertInside(panel, fit, label);
    const dao = fit.nodes.find((n) => n.id === 'dao');
    assert.ok(dao.position.x * fit.zoom + fit.viewport.x >= FIT_MARGIN_PX - EPS, 'left edge of the DAO node ≥ margin');
    assert.equal(fit.viewport.zoom, fit.zoom);
  });
}

test('1280×720 and 1920×1080: zoom × baseFontPx ≥ 13 px (readable node text)', () => {
  for (const { label, win } of TARGETS) {
    const fit = computeFit({ panel: graphPanelSize(win) });
    assert.ok(fit.zoom * NODE_FONT_PX >= MIN_TEXT_PX - EPS, `${label}: ${fit.zoom * NODE_FONT_PX} px`);
    assert.ok(NODE_LABEL_FONT_PX * fit.zoom >= MIN_TEXT_PX, `${label}: readable title`);
  }
});

test('nodesBoundingBox includes the width and height of each node', () => {
  const nodes = [
    { id: 'a', position: { x: 10, y: 20 }, width: 100, height: 50 },
    { id: 'b', position: { x: 300, y: -40 }, width: 80, height: 30 },
    { id: 'c', position: { x: 200, y: 100 }, width: 150, height: 90 },
  ];
  const b = nodesBoundingBox(nodes);
  assert.equal(b.maxX, Math.max(...nodes.map((n) => n.position.x + n.width)));
  assert.equal(b.maxY, Math.max(...nodes.map((n) => n.position.y + n.height)));
  assert.deepEqual({ ...b }, { minX: 10, minY: -40, maxX: 380, maxY: 190 });
  // Without an explicit dimension: cockpit node (NODE_WIDTH × NODE_HEIGHT), including measured XYFlow nodes.
  assert.deepEqual({ ...nodesBoundingBox([{ position: { x: 0, y: 0 } }]) }, { minX: 0, minY: 0, maxX: NODE_WIDTH, maxY: NODE_HEIGHT });
  assert.equal(nodesBoundingBox([{ position: { x: 5, y: 0 }, measured: { width: 40, height: 10 } }]).maxX, 45);
  assert.deepEqual({ ...nodesBoundingBox(initialNodes()) }, {
    minX: GRAPH_BOUNDS.x, minY: GRAPH_BOUNDS.y, maxX: GRAPH_BOUNDS.x + GRAPH_BOUNDS.width,
    maxY: GRAPH_BOUNDS.y + GRAPH_BOUNDS.height - GRAPH_EDGE_ALLOWANCE,
  });
  assert.throws(() => nodesBoundingBox([]), TypeError);
  assert.throws(() => nodesBoundingBox([{ id: 'x', position: { x: Number.NaN, y: 0 } }]), TypeError);
});

test('panel too narrow: the gap shrinks (gap < gapMax), never the node size or the font', () => {
  const panel = graphPanelSize({ width: 1100, height: 720 });
  const wide = computeFit({ panel: graphPanelSize({ width: 1280, height: 720 }) });
  assert.equal(wide.gap, GAP_MAX, '1280×720: maximal gap kept');
  const fit = computeFit({ panel });
  assert.ok(fit.gap < GAP_MAX, `gap ${fit.gap}`);
  assert.ok(fit.gap >= GAP_MIN);
  assert.equal(fit.fits, true);
  assert.ok(fit.zoom * NODE_FONT_PX >= MIN_TEXT_PX - EPS, 'font always ≥ MIN_TEXT_PX');
  for (const n of fit.nodes) {
    assert.equal(n.width, model.NODE_WIDTH, `${n.id}: width unchanged`);
    assert.equal(n.height, model.NODE_HEIGHT, `${n.id}: height unchanged`);
  }
  assert.equal(NODE_FONT_PX, model.NODE_FONT_PX);
  assertInside(panel, fit, '1100×720');
  // Largest possible gap: the next gap (+1) would no longer fit at a readable zoom.
  const tighter = computeFit({ panel, gapMax: fit.gap + 1, gapMin: fit.gap + 1 });
  assert.equal(tighter.fits, false);
  // Same ids and topology as at rest, positions recomputed with the chosen gap.
  assert.deepEqual(fit.nodes.map((n) => n.id), NODES.map((n) => n.id));
  assert.deepEqual(fit.nodes.map((n) => n.position), initialNodes(fit.gap).map((n) => n.position));
  assert.deepEqual(model.layoutNodes(GAP_MAX).map((n) => n.position), NODES.map((n) => ({ ...n.position })));
  // Tiny panel: readability comes first (gapMin, readability zoom), flagged by fits: false.
  const tiny = computeFit({ panel: { width: 400, height: 300 } });
  assert.equal(tiny.gap, GAP_MIN);
  assert.equal(tiny.fits, false);
  assert.equal(tiny.zoom * NODE_FONT_PX, MIN_TEXT_PX);
  assert.throws(() => computeFit({ panel: { width: 0, height: 10 } }), TypeError);
  assert.throws(() => computeFit({ panel, gapMin: 200, gapMax: 100 }), TypeError);
  assert.throws(() => model.layoutNodes(-1), TypeError);
});

test('node box centred: left/right and top/bottom margins equal within 1 px', () => {
  for (const win of [...TARGETS.map((t) => t.win), { width: 1180, height: 720 }, { width: 1440, height: 900 }]) {
    const panel = graphPanelSize(win);
    const fit = computeFit({ panel });
    const s = screenBox(fit);
    assert.ok(Math.abs(s.left - (panel.width - s.right)) <= 1, `${win.width}×${win.height}: horizontal centring`);
    assert.ok(Math.abs(s.top - (panel.height - s.bottom)) <= 1, `${win.width}×${win.height}: vertical centring`);
  }
});

test('CockpitGraph.jsx imports computeFit from graph-fit.js and applies its viewport', () => {
  const src = read(...WEB_SRC, 'components', 'CockpitGraph.jsx');
  assert.match(src, /import \{[^}]*\bcomputeFit\b[^}]*\} from '\.\.\/logic\/graph-fit\.js'/);
  assert.match(src, /import \{[^}]*\bgraphPanelSize\b[^}]*\} from '\.\.\/logic\/graph-fit\.js'/);
  assert.match(src, /computeFit\(\{ panel \}\)/);
  assert.match(src, /usePositionedNodes\(nodes, fit\.nodes\)/, 'node positions from the framing (adaptive gap)');
  assert.match(src, /nodes=\{positioned\}/);
  assert.doesNotMatch(src, /^\s*fitView\s*$/m, 'no competing fitView');
});

test('framed box (nodes + overflow of the refund edge): same box for zoom and centring, included with margin', () => {
  for (const { label, win } of TARGETS) {
    const panel = graphPanelSize(win);
    const fit = computeFit({ panel });
    const c = fit.contentBounds;
    assert.equal(c.minY, fit.bounds.minY - GRAPH_EDGE_ALLOWANCE);
    assert.equal(c.maxY, fit.bounds.maxY + GRAPH_EDGE_ALLOWANCE);
    assert.equal(c.minX, fit.bounds.minX);
    assert.equal(c.maxX, fit.bounds.maxX);
    const z = fit.zoom; const v = fit.viewport;
    const left = c.minX * z + v.x; const right = panel.width - (c.maxX * z + v.x);
    const top = c.minY * z + v.y; const bottom = panel.height - (c.maxY * z + v.y);
    for (const [side, m] of Object.entries({ left, right, top, bottom })) {
      assert.ok(m >= FIT_MARGIN_PX - EPS, `${label}: ${side} margin of the framed box ${m.toFixed(2)} px`);
    }
    assert.ok(Math.abs(left - right) <= 1e-6 && Math.abs(top - bottom) <= 1e-6, `${label}: framed box centred`);
  }
});

test('fits: false is honest (real overflow); as soon as fits is true, inclusion with margin and text ≥ 13 px', () => {
  const tiny = { width: 400, height: 300 };
  const fit = computeFit({ panel: tiny });
  assert.equal(fit.fits, false);
  const c = fit.contentBounds;
  const w = (c.maxX - c.minX) * fit.zoom; const h = (c.maxY - c.minY) * fit.zoom;
  assert.ok(w > tiny.width - 2 * FIT_MARGIN_PX || h > tiny.height - 2 * FIT_MARGIN_PX, 'real overflow flagged');
  let checked = 0;
  for (let width = 1000; width <= 2560; width += 80) {
    for (const height of [700, 720, 800, 900, 1080, 1440]) {
      const panel = graphPanelSize({ width, height });
      const f = computeFit({ panel });
      if (!f.fits) continue;
      assertInside(panel, f, `${width}×${height}`);
      assert.ok(f.zoom * NODE_FONT_PX >= MIN_TEXT_PX - EPS, `${width}×${height}: readable text`);
      checked += 1;
    }
  }
  assert.ok(checked > 50, `windows checked: ${checked}`);
});

test('graphPanelSize in one column (≤ 900 px): window minus bars and side panel (40vh), 420 px floor', async () => {
  const { STACKED_GRAPH_HEIGHT, STACKED_PANEL_MAX_VH } = await import('../apps/web/src/logic/graph-fit.js');
  const css = read(...WEB_SRC, 'styles.css');
  const stacked = /@media \(max-width: 900px\) \{([\s\S]*?)\n\}/.exec(css)?.[1];
  assert.ok(stacked, 'bloc @media (max-width: 900px)');
  assert.match(stacked, new RegExp(`\\.graph \\{ min-height: ${STACKED_GRAPH_HEIGHT}px; \\}`));
  assert.match(stacked, new RegExp(`max-height: ${STACKED_PANEL_MAX_VH * 100}vh`));
  assert.deepEqual({ ...graphPanelSize({ width: 800, height: 1200 }) }, {
    width: 800,
    height: Math.floor(1200 - DEMO_LAYOUT.topbarHeight - DEMO_LAYOUT.commandBarHeight - STACKED_PANEL_MAX_VH * 1200),
  });
  assert.deepEqual({ ...graphPanelSize({ width: 800, height: 600 }) }, { width: 800, height: STACKED_GRAPH_HEIGHT });
});

test('initialNodes(gap) reproduces exactly the positions of layoutNodes(gap) (single source)', () => {
  for (const gap of [GAP_MIN, 95, GAP_MAX]) {
    assert.deepEqual(
      initialNodes(gap).map((n) => [n.id, n.position]),
      model.layoutNodes(gap).map((n) => [n.id, { ...n.position }]),
    );
  }
  assert.deepEqual(initialNodes().map((n) => n.data.label), NODES.map((n) => n.label));
  assert.throws(() => initialNodes(-1), TypeError);
});
