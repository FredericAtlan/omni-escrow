// Workflow graph of a plan (P1 'Pool project'): pure logic, no React, importable by node --test.
// Nodes: You (the homeowner), the budget vault, one escrow per step, the three trades, the Reactive loop (Lasna) and
// its CRON. The state of each escrow node is the ABI code (logic/escrow-states.js: 1 LOCKED, 4 VERIFIED, 2 RELEASED,
// 3 REFUNDED) reached by the events at or before the time cursor t (logic/plan.js planEscrows, same reader as the
// timeline and the cards). The layout is a four-column grid of compact nodes that fits 1280×720 without any
// horizontal scroll (fitPlanGraph). Node widths come from the length of their full label (wrapped on two lines at
// most, never cut), the state badge is one plain word, and edge labels are placed beside their line, clear of every
// node and of each other. Rendered by components/PlanGraph.jsx with EscrowNode and FlowEdge.
import { STATE, stateName } from './escrow-states.js';
import { EDGE_TYPE, NODE_FONT_PX, NODE_TYPE } from './graph-model.js';
import { planEscrows, planEscrowsFromFixture, stepIndexes } from './plan.js';
import { t } from '../copy/en.js';

/** Node sizes of the plan graph (px, at zoom 1): compact nodes, minimum widths. */
export const PLAN_NODE_HEIGHT = 44;
export const PLAN_SIDE_WIDTH = 170;
export const PLAN_ESCROW_WIDTH = 300;
export const PLAN_COLUMN_GAP = 90;
export const PLAN_ROW_GAP = 14;
/** Height of the graph panel on the plan screen (plan.css .plan-graph, same value). */
export const PLAN_GRAPH_HEIGHT = 360;
/** Margin kept inside the panel around the nodes (screen px). */
export const PLAN_FIT_MARGIN = 12;

/**
 * Text metrics of the graph (monospace font of styles.css): advance of one character as a fraction of the font size
 * (JetBrains Mono: 0.6 em, rounded up for the bold weight and the letter spacing).
 */
export const PLAN_CHAR_EM = 0.62;
export const PLAN_LABEL_FONT_PX = NODE_FONT_PX;
export const PLAN_LABEL_LINE_HEIGHT = 1.2;
/** Largest state badge font (styles.css --oe-fs-xs, 10 to 12 px depending on the screen). */
export const PLAN_BADGE_FONT_PX = 12;
/** A node label wraps at a space beyond this many characters (two lines at most for the plan labels). */
export const PLAN_LABEL_MAX_CHARS = 18;
/** Edge labels (styles.css .edge-label: 11 px mono, padding 2 px 8 px, 1 px border). */
export const PLAN_EDGE_LABEL_FONT_PX = 11;
export const PLAN_EDGE_LABEL_HEIGHT = 20;
/** Gap kept between an edge label and its own line (px). */
export const PLAN_EDGE_LABEL_CLEARANCE = 3;

// Fixed parts of a compact node (styles.css .node.is-compact): padding 10 px on each side, borders 3 + 1 px, 8 px
// gap between flex items, chain dot 8 px; icons of graph-obsidian (vault lock 26 px, radar 22 px).
const CHROME = 24;
const ITEM_GAP = 8;
const DOT = 8;
const ICON = Object.freeze({ escrow: 26, reactive: 22 });
const BADGE_CHROME = 2 * 8 + 12 + 4;
const BADGE_KEYS = Object.freeze(['LOCKED', 'VERIFIED', 'RELEASED', 'REFUNDED']);

/** Estimated width (px) of a text on one line. */
export function textWidth(text, fontPx = PLAN_LABEL_FONT_PX) {
  return Math.ceil(String(text ?? '').length * fontPx * PLAN_CHAR_EM);
}

/** Greedy wrap of a label at its spaces (a word is never cut). */
export function wrapLabel(text, maxChars = PLAN_LABEL_MAX_CHARS) {
  const lines = [];
  for (const word of String(text ?? '').split(' ')) {
    const last = lines.length - 1;
    if (last >= 0 && `${lines[last]} ${word}`.length <= maxChars) lines[last] = `${lines[last]} ${word}`;
    else lines.push(word);
  }
  return Object.freeze(lines);
}

/** Width of the label box of a node: its widest wrapped line. */
export function labelBoxWidth(text) {
  return Math.max(...wrapLabel(text).map((line) => textWidth(line)));
}

/** Text of the state badge of an escrow node: one plain word, from copy/en.js ('Released', never 'Released (RELEASED)'). */
export function stateBadgeText(code) {
  const name = stateName(code);
  return name ? t(`plan.graph.badge.${name}`) : null;
}

/** Widest badge of the four states, reserved on every escrow node so that a state change never resizes it. */
export function badgeWidth() {
  return BADGE_CHROME + Math.max(...BADGE_KEYS.map((k) => textWidth(t(`plan.graph.badge.${k}`), PLAN_BADGE_FONT_PX)));
}

/** Width a compact node needs to show its full label (and, for an escrow, its icon and badge). */
export function nodeWidthFor(kind, label) {
  const icon = ICON[kind] ? ICON[kind] + ITEM_GAP : 0;
  const badge = kind === 'escrow' ? ITEM_GAP + badgeWidth() : 0;
  return CHROME + icon + labelBoxWidth(label) + ITEM_GAP + DOT + badge;
}

const roundUp = (v) => Math.ceil(v / 10) * 10;

/** Trade key of a step (logic/scenarios.js) → node id of the trade. */
export const TRADE_NODE = Object.freeze({
  'excavation-crew': 'artisan-excavation',
  'pool-builder': 'artisan-pool',
  'heating-installer': 'artisan-heating',
  'new-heating-installer': 'artisan-new-heating',
});
/** Trades always drawn; a trade of a re-locked escrow (New heating installer) is added when the plan holds one. */
const TRADE_ORDER = Object.freeze(['excavation-crew', 'pool-builder', 'heating-installer']);

/** Height of one row of the graph (node and gap). */
export const PLAN_ROW = PLAN_NODE_HEIGHT + PLAN_ROW_GAP;
const ROW = PLAN_ROW;

/** A compact node of the plan graph (also used by the P4 graph, logic/p4-replay.js). */
export const planNode = (id, data, x, y, width) => Object.freeze({
  id,
  type: NODE_TYPE,
  position: Object.freeze({ x, y }),
  width,
  height: PLAN_NODE_HEIGHT,
  draggable: false,
  selectable: false,
  data: Object.freeze({
    rows: [], escrowId: null, state: null, badge: null, active: false, here: false, compact: true, width, height: PLAN_NODE_HEIGHT, ...data,
  }),
});

/** An edge of the plan graph (source handle 'out' and target handle 'in' by default). */
export const planEdge = (id, source, target, data = {}, handles = {}) => ({
  id, source, target, type: EDGE_TYPE, sourceHandle: handles.out ?? 'out', targetHandle: handles.in ?? 'in',
  data: { label: '', active: false, done: false, activeSince: 0, duration: 900, ...data },
});

/** Point of a handle of a node (same positions as the handles of EscrowNode). */
function handlePoint(n, handle) {
  const { x, y } = n.position;
  switch (handle) {
    case 'out-bottom': case 'in-bottom': return { x: x + n.width / 2, y: y + n.height };
    case 'out-top': case 'in-top': return { x: x + n.width / 2, y };
    case 'out-left': case 'in': return { x, y: y + n.height / 2 };
    default: return { x: x + n.width, y: y + n.height / 2 };
  }
}

/** Straight segment of an edge, from its source handle to its target handle. */
export function edgeSegment(e, nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  return Object.freeze({ a: handlePoint(byId.get(e.source), e.sourceHandle), b: handlePoint(byId.get(e.target), e.targetHandle) });
}

/** Distance from point p to the segment [a, b]. */
export function distanceToSegment(p, { a, b }) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const k = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + k * dx), p.y - (a.y + k * dy));
}

/** Rectangle of an edge label centred on (x, y). */
export function labelRect(x, y, width, height) {
  return Object.freeze({ left: x - width / 2, top: y - height / 2, right: x + width / 2, bottom: y + height / 2 });
}

const nodeRect = (n) => ({ left: n.position.x, top: n.position.y, right: n.position.x + n.width, bottom: n.position.y + n.height });
export const rectsOverlap = (r, s, pad = 0) => r.left < s.right + pad && s.left < r.right + pad && r.top < s.bottom + pad && s.top < r.bottom + pad;

/**
 * Positions of the edge labels: each one beside its own line (offset along the normal of the segment by the
 * half-extent of the label plus a clearance), at the first spot along the line that covers no node and no other
 * label. Pure: computed without a DOM; FlowEdge draws the label at (labelX, labelY).
 */
export function placeEdgeLabels(nodes, edges) {
  const nodeRects = nodes.map(nodeRect);
  const placed = [];
  return edges.map((e) => {
    if (!e.data.label) return e;
    const width = textWidth(e.data.label, PLAN_EDGE_LABEL_FONT_PX) + 18;
    const height = PLAN_EDGE_LABEL_HEIGHT;
    const seg = edgeSegment(e, nodes);
    const dx = seg.b.x - seg.a.x;
    const dy = seg.b.y - seg.a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len;
    const ny = dx / len;
    const offset = Math.abs(nx) * width / 2 + Math.abs(ny) * height / 2 + PLAN_EDGE_LABEL_CLEARANCE;
    let best = null;
    for (const k of [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8]) {
      for (const side of [1, -1]) {
        const x = seg.a.x + k * dx + side * nx * offset;
        const y = seg.a.y + k * dy + side * ny * offset;
        const rect = labelRect(x, y, width, height);
        const free = !nodeRects.some((r) => rectsOverlap(rect, r, 2)) && !placed.some((r) => rectsOverlap(rect, r, 2));
        if (!best || free) best = { x, y, rect, free };
        if (free) break;
      }
      if (best.free) break;
    }
    placed.push(best.rect);
    return { ...e, data: { ...e.data, labelX: best.x, labelY: best.y, labelWidth: width, labelHeight: height } };
  });
}

/**
 * Graph of a plan from its escrow records (planEscrows / planEscrowsFromFixture, already cut at the cursor).
 * @param {object} plan catalog entry (kind 'plan')
 * @param {Array<object|null>} escrows records aligned with plan.steps
 * @param {{ escrowIds?: string[] }} [options] ids of the escrows (fixture ids in Simulate, testnet ids in Real run)
 */
export function planGraphFromEscrows(plan, escrows, { escrowIds = null } = {}) {
  const ids = (escrowIds ?? escrows.map((e, i) => e?.escrowId ?? plan.fixtureEscrowIds?.[i] ?? String(i + 1))).map(String);
  // One escrow row per escrow of the plan (a step re-locked for another trade holds two rows), at least one per step.
  const count = Math.max(ids.length, plan.steps.length);
  const padded = Array.from({ length: count }, (_, i) => escrows[i] ?? (ids[i] !== undefined ? null : null));
  const indexes = stepIndexes(plan, padded);
  const rowsOf = padded.map((e, i) => ({ e, i, step: plan.steps[indexes[i]] ?? null })).filter((r) => r.step !== null);
  const tradeOf = (r) => r.e?.trade ?? r.step.trade;
  const tradeOrder = [...TRADE_ORDER, ...[...new Set(rowsOf.map(tradeOf))].filter((k) => TRADE_NODE[k] && !TRADE_ORDER.includes(k))];
  const n = rowsOf.length;
  const height = n * ROW - PLAN_ROW_GAP;
  const anyLocked = escrows.some((e) => e && e.state !== null);

  const side = [
    ['you', { kind: 'dao', label: t('plan.owner'), chain: 'sepolia', role: t('plan.graph.you.role') }],
    ['vault', { kind: 'vault', label: t('plan.vault.title'), chain: 'sepolia', role: t('plan.graph.vault.role'), active: anyLocked }],
    ['reactive', { kind: 'reactive', label: t('plan.graph.reactive'), chain: 'lasna', role: t('plan.graph.reactive.role') }],
    ['cron', { kind: 'cron', label: t('plan.graph.cron'), chain: 'lasna', role: t('plan.graph.cron.role') }],
  ];
  const stepLabels = plan.steps.map((s) => s.label ?? t(s.labelKey));
  const sideWidth = roundUp(Math.max(PLAN_SIDE_WIDTH, ...side.map(([, d]) => nodeWidthFor(d.kind, d.label))));
  const escrowWidth = roundUp(Math.max(PLAN_ESCROW_WIDTH, ...stepLabels.map((l) => nodeWidthFor('escrow', l))));
  const tradeWidth = roundUp(Math.max(PLAN_SIDE_WIDTH, ...tradeOrder.map((k) => nodeWidthFor('beneficiary', t(`plan.trade.${k}`)))));
  const colEscrow = sideWidth + PLAN_COLUMN_GAP;
  const colTrades = colEscrow + escrowWidth + PLAN_COLUMN_GAP;

  // Side column spread over the height of the escrow column: room between You and the vault for the 'lock' label.
  const sideStep = side.length > 1 ? Math.max(ROW, (height - PLAN_NODE_HEIGHT) / (side.length - 1)) : ROW;
  const sideTop = (height - ((side.length - 1) * sideStep + PLAN_NODE_HEIGHT)) / 2;
  const tradeTop = (height - (tradeOrder.length * ROW - PLAN_ROW_GAP)) / 2;

  const nodes = side.map(([id, d], i) => planNode(id, d, 0, sideTop + i * sideStep, sideWidth));
  const edges = [planEdge('you-vault', 'you', 'vault', { label: t('plan.graph.edge.lock'), done: anyLocked }, { out: 'out-bottom', in: 'in-top' })];

  rowsOf.forEach((r, row) => {
    const { e, i, step: s } = r;
    const state = e?.state ?? null;
    const id = `escrow-${ids[i] ?? e?.escrowId ?? String(i + 1)}`;
    const tradeKey = tradeOf(r);
    nodes.push(planNode(id, {
      kind: 'escrow', label: s.label ?? t(s.labelKey), chain: 'sepolia', role: t(`plan.trade.${tradeKey}`),
      escrowId: state === null ? null : (ids[i] ?? e?.escrowId ?? null), state, badge: state === null ? null : stateBadgeText(state),
      stepKey: s.key, replaces: e?.replaces ?? null,
    }, colEscrow, row * ROW, escrowWidth));
    edges.push(planEdge(`vault-${id}`, 'vault', id, { done: state !== null }));
    const verified = state === STATE.VERIFIED;
    const released = state === STATE.RELEASED;
    const refunded = state === STATE.REFUNDED;
    edges.push(planEdge(`reactive-${id}`, 'reactive', id, {
      active: verified, done: released, activeSince: e?.verifiedAt ?? 0,
    }));
    if ((s.expected === 'REFUNDED' && !(e?.replaces)) || refunded) {
      const byCron = refunded && (e?.manualRefunds ?? 0) === 0;
      edges.push(planEdge(`cron-${id}`, 'cron', id, {
        label: t('plan.graph.edge.refund'), active: byCron, done: byCron, activeSince: e?.closedAt ?? 0,
      }));
      edges.push(planEdge(`${id}-you`, id, 'you', { done: refunded }, { out: 'out-top', in: 'in-right' }));
    }
    const trade = TRADE_NODE[tradeKey];
    if (trade) edges.push(planEdge(`${id}-${trade}`, id, trade, { done: released, active: released, activeSince: e?.closedAt ?? 0 }));
  });

  tradeOrder.forEach((key, i) => {
    const paid = rowsOf.some((r) => tradeOf(r) === key && r.e?.state === STATE.RELEASED);
    nodes.push(planNode(TRADE_NODE[key], {
      kind: 'beneficiary', label: t(`plan.trade.${key}`), chain: 'sepolia', role: t('plan.graph.trade.role'), active: paid,
    }, colTrades, tradeTop + i * ROW, tradeWidth));
  });
  const placed = placeEdgeLabels(nodes, edges).map((e) => Object.freeze({ ...e, data: Object.freeze(e.data) }));
  return Object.freeze({ nodes: Object.freeze(nodes), edges: Object.freeze(placed) });
}

/**
 * Graph of a plan at the cursor time `t` (seconds; null = every event) from typed events.
 * @param {object} plan catalog entry
 * @param {Array<object>} events typed events (fixture or live source)
 * @param {number|null} t cursor time
 * @param {{ escrowIds?: string[], cronRefunds?: Set<string>|null }} [options] escrowIds: plan.fixtureEscrowIds by default
 */
export function buildPlanGraph(plan, events, t, { escrowIds = null, cronRefunds = null, stages = null } = {}) {
  const ids = (escrowIds ?? plan.fixtureEscrowIds).map(String);
  const escrows = planEscrows(events, ids, { cronRefunds, stages, until: Number.isFinite(t) ? t : null });
  return planGraphFromEscrows(plan, escrows, { escrowIds: ids });
}

/** Graph of a plan in Simulate at the cursor time, from its typed fixture (CRON markers attribute the refund). */
export function buildPlanGraphFromFixture(plan, fixture, t) {
  const escrows = planEscrowsFromFixture(plan, fixture, { until: Number.isFinite(t) ? t : null });
  return planGraphFromEscrows(plan, escrows, { escrowIds: plan.fixtureEscrowIds });
}

/** Stable signature of the states of the graph: the component rebuilds the graph only when it changes. */
export function planGraphKey(escrows) {
  return (escrows ?? []).map((e) => `${e?.escrowId ?? '-'}:${e?.state ?? '-'}:${e?.manualRefunds ?? 0}`).join('|');
}

/** Bounding box of the nodes (sizes included). */
export function planGraphBounds(nodes) {
  const xs = nodes.map((n) => n.position.x);
  const ys = nodes.map((n) => n.position.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...nodes.map((n) => n.position.x + n.width));
  const maxY = Math.max(...nodes.map((n) => n.position.y + n.height));
  return Object.freeze({ minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY });
}

/**
 * Width of the graph panel on the plan screen for a window width (plan.css: page padding 24 px on each side,
 * budget vault column 180 px and its 16 px gap above 760 px; one column below).
 */
export function planGraphPanel(windowWidth) {
  const w = Math.max(320, Math.floor(Number(windowWidth) || 1280));
  const page = Math.min(w, 1280) - 2 * (w <= 760 ? 16 : 24);
  return Object.freeze({ width: w <= 760 ? page : page - 180 - 16, height: PLAN_GRAPH_HEIGHT });
}

/**
 * Viewport that fits the whole graph inside the panel (zoom ≤ 1, centred): no node leaves the panel, so the page
 * never scrolls horizontally. Same convention as @xyflow/react: screen = graph × zoom + offset.
 * @returns {{ x: number, y: number, zoom: number, screen: { left, top, right, bottom } }}
 */
export function fitPlanGraph(nodes, panel, margin = PLAN_FIT_MARGIN) {
  const b = planGraphBounds(nodes);
  const zoom = Math.min(1, (panel.width - 2 * margin) / b.width, (panel.height - 2 * margin) / b.height);
  const x = panel.width / 2 - (b.minX + b.width / 2) * zoom;
  const y = panel.height / 2 - (b.minY + b.height / 2) * zoom;
  return Object.freeze({
    x, y, zoom,
    screen: Object.freeze({ left: b.minX * zoom + x, top: b.minY * zoom + y, right: b.maxX * zoom + x, bottom: b.maxY * zoom + y }),
  });
}
