// Readability of the P1 graph (logic/plan-graph.js) at 1280×720: full labels in nodes wide enough for their text,
// a one-word state badge, edge labels beside their own line without covering a node or another label, and a layout
// fitted into the panel without horizontal scroll at the readability zoom of logic/graph-fit.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { STATE } from '../apps/web/src/logic/escrow-states.js';
import { GRAPH_MIN_ZOOM, MIN_TEXT_PX } from '../apps/web/src/logic/graph-fit.js';
import {
  buildPlanGraph, buildPlanGraphFromFixture, distanceToSegment, edgeSegment, fitPlanGraph, labelRect, labelBoxWidth,
  nodeWidthFor, PLAN_CHAR_EM, PLAN_LABEL_FONT_PX, PLAN_LABEL_LINE_HEIGHT, planGraphBounds, planGraphFromEscrows,
  planGraphPanel, rectsOverlap, stateBadgeText, textWidth, wrapLabel,
} from '../apps/web/src/logic/plan-graph.js';
import { createPlanLiveSource } from '../apps/web/src/logic/plan.js';
import { PLAN_P1 } from '../apps/web/src/logic/scenarios.js';
import { countingFetch, TEST_URL } from './cockpit-live-helpers.mjs';
import { P1_IDS, p1LiveResponse } from './cockpit-plan-live-p1.mjs';
import { read, readFixture } from './cockpit-scenario-helpers.mjs';

const FIXTURE = readFixture('p1.json');
const FULL = ['Deposit', 'Excavation', 'Pool shell & liner', 'Filtration, pump & heating', 'Filtration, pump & heating', 'Handover'];
const BADGES = { [STATE.LOCKED]: 'Locked', [STATE.VERIFIED]: 'Verified', [STATE.RELEASED]: 'Released', [STATE.REFUNDED]: 'Refunded' };

async function liveEvents() {
  const { fetch } = countingFetch(p1LiveResponse());
  const source = createPlanLiveSource('P1', { P1: { escrowIds: P1_IDS } }, { url: TEST_URL, fetch, schedule: () => () => {} });
  const got = [];
  await source.start((ev) => got.push(ev));
  source.stop();
  return got;
}

const cursorTimes = (events) => [...new Set(events.map((e) => e.timestamp).filter(Number.isFinite))].sort((a, b) => a - b);

test('P1 graph: full labels, each node at least as wide as its text, two lines at most inside the node height', () => {
  const g = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, null);
  const escrows = g.nodes.filter((n) => n.id.startsWith('escrow-'));
  assert.deepEqual(escrows.map((n) => n.data.label), FULL);
  const reactive = g.nodes.find((n) => n.id === 'reactive');
  assert.equal(reactive.data.label, 'Reactive loop (Lasna)');
  for (const n of g.nodes) {
    const lines = wrapLabel(n.data.label);
    assert.equal(lines.join(' '), n.data.label, `${n.id}: wrapping keeps every word`);
    assert.ok(lines.length <= 2, `${n.id}: ${lines.length} lines`);
    const textW = Math.max(...lines.map((l) => l.length)) * PLAN_LABEL_FONT_PX * PLAN_CHAR_EM;
    assert.ok(n.width >= textW, `${n.id}: width ${n.width} < text ${textW}`);
    assert.ok(n.width >= nodeWidthFor(n.data.kind, n.data.label), `${n.id}: room for icon, label, dot and badge`);
    assert.ok(n.height >= lines.length * PLAN_LABEL_FONT_PX * PLAN_LABEL_LINE_HEIGHT + 10, `${n.id}: lines fit the height`);
    assert.equal(n.data.width, n.width);
  }
  // One-line widths: the long labels are not silently squeezed.
  assert.ok(labelBoxWidth('Filtration, pump & heating') >= textWidth('Filtration, pump &'));
  assert.equal(textWidth('abcd', 10), Math.ceil(4 * 10 * PLAN_CHAR_EM));
  // CSS: no ellipsis on the plan graph labels and badges.
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.doesNotMatch(css, /ellipsis/);
  assert.match(css, /\.plan-graph \.node\.is-compact \.node-label \{[^}]*text-overflow: clip;[^}]*\}/);
  assert.match(css, /\.plan-graph \.node\.is-compact \.node-label \{[^}]*white-space: normal;/);
  assert.match(css, /\.plan-graph \.node\.is-compact \.state-badge \{[^}]*text-overflow: clip;/);
});

test('state badge: one plain word per ABI code at every cursor position, Simulate and Real run', async () => {
  for (const [code, word] of Object.entries(BADGES)) assert.equal(stateBadgeText(Number(code)), word);
  assert.equal(stateBadgeText(99), null);
  const check = (g, where) => {
    for (const n of g.nodes.filter((x) => x.id.startsWith('escrow-'))) {
      if (n.data.state === null) {
        assert.equal(n.data.badge, null, where);
        continue;
      }
      assert.equal(n.data.badge, BADGES[n.data.state], `${where} ${n.id}`);
      assert.doesNotMatch(n.data.badge, /[()]/);
      assert.doesNotMatch(n.data.badge, /\b(LOCKED|VERIFIED|RELEASED|REFUNDED)\b/);
    }
  };
  const simTimes = cursorTimes(FIXTURE.events);
  for (const at of [simTimes[0] - 1, ...simTimes, null]) check(buildPlanGraphFromFixture(PLAN_P1, FIXTURE, at), `sim ${at}`);
  const events = await liveEvents();
  for (const at of [...cursorTimes(events), null]) check(buildPlanGraph(PLAN_P1, events, at, { escrowIds: P1_IDS }), `live ${at}`);
  const node = read('apps', 'web', 'src', 'components', 'EscrowNode.jsx');
  assert.match(node, /data\.badge \?\? style\.label/);
  // Every state reached at least once.
  const all = [STATE.LOCKED, STATE.VERIFIED, STATE.RELEASED, STATE.REFUNDED].map((s) => ({ escrowId: '1', state: s }));
  const g = planGraphFromEscrows(PLAN_P1, [...all, null]);
  assert.deepEqual(g.nodes.filter((n) => n.id.startsWith('escrow-')).map((n) => n.data.badge), ['Locked', 'Verified', 'Released', 'Refunded', null]);
});

test('edge labels: beside their own line, clear of every node and of each other', () => {
  for (const g of [buildPlanGraphFromFixture(PLAN_P1, FIXTURE, null), planGraphFromEscrows(PLAN_P1, [null, null, null, null, null])]) {
    const labelled = g.edges.filter((e) => e.data.label);
    assert.deepEqual(labelled.map((e) => e.data.label).sort(), ['lock', 'refund']);
    const rects = [];
    for (const e of labelled) {
      const { labelX, labelY, labelWidth, labelHeight } = e.data;
      assert.ok([labelX, labelY, labelWidth, labelHeight].every(Number.isFinite), e.id);
      assert.ok(labelWidth >= textWidth(e.data.label, 11), e.id);
      const seg = edgeSegment(e, g.nodes);
      assert.ok(distanceToSegment({ x: labelX, y: labelY }, seg) >= labelHeight / 2, `${e.id}: centre on the line`);
      const rect = labelRect(labelX, labelY, labelWidth, labelHeight);
      for (const n of g.nodes) {
        const nr = { left: n.position.x, top: n.position.y, right: n.position.x + n.width, bottom: n.position.y + n.height };
        assert.ok(!rectsOverlap(rect, nr), `${e.id} covers ${n.id}`);
      }
      for (const other of rects) assert.ok(!rectsOverlap(rect, other), `${e.id} overlaps another label`);
      rects.push(rect);
      // Inside the node bounding box: the fit of the nodes keeps the labels on screen too.
      const b = planGraphBounds(g.nodes);
      assert.ok(rect.left >= b.minX && rect.right <= b.maxX && rect.top >= b.minY && rect.bottom <= b.maxY, `${e.id} inside the layout`);
    }
    for (const e of g.edges.filter((x) => !x.data.label)) assert.equal(e.data.labelX, undefined, e.id);
  }
  const edge = read('apps', 'web', 'src', 'components', 'FlowEdge.jsx');
  assert.match(edge, /Number\.isFinite\(data\?\.labelX\)/);
  const css = read('apps', 'web', 'src', 'plan.css');
  assert.match(css, /\.plan-graph \.edge-label \{[^}]*background: var\(--oe-bg\);/);
  assert.match(css, /\.plan-graph \.edge-label:empty \{ display: none; \}/);
});

test('fitted into 1280×720: no horizontal scroll, zoom above the readability threshold of graph-fit', () => {
  const g = buildPlanGraphFromFixture(PLAN_P1, FIXTURE, null);
  for (const w of [1280, 1024, 1920]) {
    const panel = planGraphPanel(w);
    const fit = fitPlanGraph(g.nodes, panel);
    assert.ok(fit.screen.left >= 0 && fit.screen.right <= panel.width, `${w}: horizontal overflow`);
    assert.ok(fit.screen.top >= 0 && fit.screen.bottom <= panel.height, `${w}: vertical overflow`);
    assert.ok(fit.zoom >= GRAPH_MIN_ZOOM, `${w}: zoom ${fit.zoom} below ${GRAPH_MIN_ZOOM}`);
    assert.ok(fit.zoom * PLAN_LABEL_FONT_PX >= MIN_TEXT_PX, `${w}: text under ${MIN_TEXT_PX} px`);
  }
  assert.equal(fitPlanGraph(g.nodes, planGraphPanel(1280)).zoom, 1, '1280: drawn at full size');
  assert.ok(planGraphPanel(1280).width <= 1280);
});
