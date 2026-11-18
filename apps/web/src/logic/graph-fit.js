// Pure fit of the cockpit graph (no React nor DOM). Same convention as the @xyflow/react viewport:
// a graph point (px, py) is shown at (px × zoom + viewport.x, py × zoom + viewport.y).
//
// computeFit: every node fully visible in the graph panel, with a margin FIT_MARGIN_PX, and a
// text rendered at MIN_TEXT_PX or more. When room is short, the gap between nodes shrinks (from gapMax towards
// gapMin); node size and font never change.
//
// Node sizes and fonts are defined in graph-model.js and re-exported here (EscrowNode.jsx reads them from this
// module): no diverging value elsewhere. The mobile vertical chain is laid out by logic/layout.js.

import {
  DEFAULT_GAP, GRAPH_EDGE_ALLOWANCE, layoutNodes, NODE_FONT_PX, NODE_HEIGHT, NODE_LABEL_FONT_PX, NODE_WIDTH,
} from './graph-model.js';
import { isVertical, MOBILE_SIDE_MARGIN_PX } from './layout.js';

export { GRAPH_EDGE_ALLOWANCE, NODE_FONT_PX, NODE_HEIGHT, NODE_LABEL_FONT_PX, NODE_WIDTH };

/** Format of the demo video. */
export const DEMO_VIEWPORT = Object.freeze({ width: 1280, height: 720 });

/**
 * Cockpit layout up to 1280 px wide, taken from styles.css (@media (max-width: 1280px)): width of the steps panel
 * at level 2 (--panel-width), heights of the top bar (.topbar) and of the command bar (.command-bar).
 * tests/cockpit-graph-fit.test.mjs checks that styles.css carries the same values.
 */
export const DEMO_LAYOUT = Object.freeze({ sidePanelWidth: 340, topbarHeight: 56, commandBarHeight: 52 });

/** Layout beyond 1280 px (e.g. 1920×1080), taken from styles.css (@media (min-width: 1281px)). */
export const WIDE_LAYOUT = Object.freeze({ sidePanelWidth: 360, topbarHeight: 56, commandBarHeight: 52 });

/** Width (px) up to which DEMO_LAYOUT applies; beyond, WIDE_LAYOUT. */
export const COMPACT_MAX_WIDTH = 1280;
/** Width (px) up to which the layout stacks in one column (@media (max-width: 900px)). */
export const STACKED_MAX_WIDTH = 900;
/** Minimal graph height in one column (.graph { min-height } of styles.css). */
export const STACKED_GRAPH_HEIGHT = 420;
/** Maximal height of the steps panel in one column (.panel { max-height: 40vh } of styles.css), as a fraction. */
export const STACKED_PANEL_MAX_VH = 0.4;

/** Minimal margin (screen px) between the fitted bounding box and each panel edge. */
export const FIT_MARGIN_PX = 24;
/** Minimal size (screen px) of the node text. */
export const MIN_TEXT_PX = 10;
/** Maximal / minimal gap between neighbouring nodes (px, at zoom 1). gapMin leaves room for edges and labels. */
export const GAP_MAX = DEFAULT_GAP;
export const GAP_MIN = 60;

/** Legacy aliases kept: same margin, minimal zoom = readability of NODE_FONT_PX. */
export const GRAPH_FIT_PADDING = FIT_MARGIN_PX;
export const GRAPH_MIN_ZOOM = MIN_TEXT_PX / NODE_FONT_PX;
/** Maximal zoom (large screens). */
export const GRAPH_MAX_ZOOM = 1.3;

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Size of the graph panel in a given viewport, following DEMO_LAYOUT (level 2: steps panel open). */
export function demoLeftPanel(viewport = DEMO_VIEWPORT, layout = DEMO_LAYOUT) {
  return Object.freeze({
    width: viewport.width - layout.sidePanelWidth,
    height: viewport.height - layout.topbarHeight - layout.commandBarHeight,
  });
}

/** Graph panel at 1280×720 with the steps panel open (940 × 612). */
export const DEMO_LEFT_PANEL = demoLeftPanel();

/**
 * Size of the graph panel for a window { width, height } (CSS px), following the layout of styles.css:
 * ≤ 900 px: one column, full-width graph; its height is the window minus the top bar, the command bar
 * (DEMO_LAYOUT) and the steps panel at its maximal height (40vh), never under STACKED_GRAPH_HEIGHT
 * (approximation: at run time, CockpitGraph measures the real container); ≤ 1280 px: DEMO_LAYOUT; beyond: WIDE_LAYOUT.
 */
export function graphPanelSize({ width, height } = {}) {
  if (!positive(width) || !positive(height)) throw new TypeError('window {width, height} > 0 required');
  if (width <= STACKED_MAX_WIDTH) {
    const rest = height - DEMO_LAYOUT.topbarHeight - DEMO_LAYOUT.commandBarHeight - STACKED_PANEL_MAX_VH * height;
    return Object.freeze({ width, height: Math.max(STACKED_GRAPH_HEIGHT, Math.floor(rest)) });
  }
  const layout = width <= COMPACT_MAX_WIDTH ? DEMO_LAYOUT : WIDE_LAYOUT;
  return Object.freeze({
    width: width - layout.sidePanelWidth,
    height: Math.max(0, height - layout.topbarHeight - layout.commandBarHeight),
  });
}

/**
 * Bounding box of nodes, width and height of each node included (not only their origin).
 * Accepts the nodes of layoutNodes ({position, width, height}) or XYFlow nodes; without size, a node
 * measures NODE_WIDTH × NODE_HEIGHT.
 * @returns {{minX:number, minY:number, maxX:number, maxY:number}}
 */
export function nodesBoundingBox(nodes) {
  if (!Array.isArray(nodes) || nodes.length === 0) throw new TypeError('nodes required');
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const n of nodes) {
    const x = n?.position?.x;
    const y = n?.position?.y;
    const w = n?.width ?? n?.measured?.width ?? NODE_WIDTH;
    const h = n?.height ?? n?.measured?.height ?? NODE_HEIGHT;
    if (![x, y, w, h].every(Number.isFinite) || w < 0 || h < 0) throw new TypeError(`invalid node: ${n?.id}`);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  }
  return Object.freeze({ minX, minY, maxX, maxY });
}

/**
 * Full fit: the largest gap in [gapMin, gapMax] (1 px step, gapMin included) for which the bounding box of the
 * nodes, plus the overflow `edgeAllowance` of the refund edge (added at the top and the bottom to keep the node box
 * centred), fits in the panel minus the margin at a zoom such that zoom × baseFontPx ≥ MIN_TEXT_PX.
 * Zoom = largest zoom that fits, capped by maxZoom; box centred.
 * When even gapMin does not fit (very small panel, outside the target sizes 1280×720 and 1920×1080), no solution
 * can satisfy both inclusion and readability: readability wins (gapMin, readability zoom, centred box) and
 * `fits: false` says so explicitly; inclusion is only guaranteed when `fits` is true.
 * @returns {{gap:number, zoom:number, viewport:{x:number, y:number, zoom:number}, nodes:object[],
 *   bounds:{minX:number, minY:number, maxX:number, maxY:number},
 *   contentBounds:{minX:number, minY:number, maxX:number, maxY:number}, fits:boolean}}
 */
export function computeFit({
  panel,
  nodeSize = { width: NODE_WIDTH, height: NODE_HEIGHT },
  baseFontPx = NODE_FONT_PX,
  gapMax = GAP_MAX,
  gapMin = GAP_MIN,
  margin = FIT_MARGIN_PX,
  maxZoom = GRAPH_MAX_ZOOM,
  edgeAllowance = GRAPH_EDGE_ALLOWANCE,
} = {}) {
  if (!panel || !positive(panel.width) || !positive(panel.height)) throw new TypeError('panel {width, height} > 0 required');
  if (!nodeSize || !positive(nodeSize.width) || !positive(nodeSize.height)) throw new TypeError('invalid node size');
  if (!positive(baseFontPx)) throw new TypeError('invalid base font');
  if (!Number.isFinite(gapMin) || !Number.isFinite(gapMax) || gapMin < 0 || gapMin > gapMax) throw new TypeError('invalid gaps');
  if (!(margin >= 0) || !(edgeAllowance >= 0) || !positive(maxZoom)) throw new TypeError('invalid fit options');

  const minZoom = MIN_TEXT_PX / baseFontPx;
  const zoomCap = Math.max(maxZoom, minZoom);
  const availW = panel.width - 2 * margin;
  const availH = panel.height - 2 * margin;

  // Fitted box = node box + overflow of the refund edge at the bottom, mirrored at the top: the same box serves
  // the zoom AND the centring, and its centre is the centre of the node box.
  const attempt = (gap) => {
    const nodes = layoutNodes(gap, nodeSize);
    const bounds = nodesBoundingBox(nodes);
    const contentBounds = Object.freeze({
      minX: bounds.minX, minY: bounds.minY - edgeAllowance, maxX: bounds.maxX, maxY: bounds.maxY + edgeAllowance,
    });
    const boxW = contentBounds.maxX - contentBounds.minX;
    const boxH = contentBounds.maxY - contentBounds.minY;
    const fitZoom = availW > 0 && availH > 0 ? Math.min(availW / boxW, availH / boxH) : 0;
    return { gap, nodes, bounds, contentBounds, fitZoom };
  };

  let chosen = null;
  for (let gap = gapMax; ; gap = Math.max(gapMin, gap - 1)) {
    const a = attempt(gap);
    if (a.fitZoom >= minZoom) {
      chosen = { ...a, zoom: Math.min(zoomCap, a.fitZoom), fits: true };
      break;
    }
    if (gap <= gapMin) {
      chosen = { ...a, zoom: minZoom, fits: false };
      break;
    }
  }

  const { bounds, contentBounds, zoom } = chosen;
  const cx = (contentBounds.minX + contentBounds.maxX) / 2;
  const cy = (contentBounds.minY + contentBounds.maxY) / 2;
  const viewport = Object.freeze({ x: panel.width / 2 - cx * zoom, y: panel.height / 2 - cy * zoom, zoom });
  return { gap: chosen.gap, zoom, viewport, nodes: chosen.nodes, bounds, contentBounds, fits: chosen.fits };
}

/**
 * Smallest panel height (px) in which computeFit fits the whole graph at the readable zoom (smallest gap, minimal
 * zoom, margins). Below it the cockpit gives the graph this height and the page scrolls, instead of clipping the
 * bottom nodes (a short window during a replay, result banner shown).
 */
export function minFitHeight(width, opts = {}, chipAllowance = 24) {
  const f = computeFit({ ...opts, panel: { width: positive(width) ? width : 1, height: 1 } });
  const b = f.contentBounds;
  // chipAllowance: a node grows by its state chip (e.g. « Refunded ») under the fitted node height.
  return Math.ceil((b.maxY - b.minY) * f.zoom + 2 * (opts.margin ?? FIT_MARGIN_PX) + chipAllowance);
}

/**
 * Legacy fit of a box {x, y, width, height} (kept for compatibility and compared with getViewportForBounds of
 * @xyflow/system): zoom bounded to [minZoom, maxZoom], centred box. The cockpit now uses computeFit.
 * @returns {{zoom:number, x:number, y:number}}
 */
export function computeGraphFit(panel, bounds, opts = {}) {
  const { padding = GRAPH_FIT_PADDING, minZoom = GRAPH_MIN_ZOOM, maxZoom = GRAPH_MAX_ZOOM } = opts;
  if (!panel || !positive(panel.width) || !positive(panel.height)) throw new TypeError('panel {width, height} > 0 required');
  if (!bounds || !positive(bounds.width) || !positive(bounds.height) || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)) {
    throw new TypeError('bounding box {x, y, width, height} required');
  }
  if (!(padding >= 0) || !positive(minZoom) || !positive(maxZoom) || minZoom > maxZoom) throw new TypeError('invalid fit options');
  const fitZoom = Math.min((panel.width - 2 * padding) / bounds.width, (panel.height - 2 * padding) / bounds.height);
  const zoom = Math.min(maxZoom, Math.max(minZoom, fitZoom));
  const x = panel.width / 2 - (bounds.x + bounds.width / 2) * zoom;
  const y = panel.height / 2 - (bounds.y + bounds.height / 2) * zoom;
  return { zoom, x, y };
}

/** Side inset of the XYFlow pane above the phone threshold: the desktop graph area has no CSS side padding. */
export const DESKTOP_SIDE_MARGIN_PX = 0;

/**
 * Side margin (CSS padding of .graph.is-vertical) assumed before the first measure of the container, from the
 * estimated graph width: MOBILE_SIDE_MARGIN_PX at or under the phone threshold (isVertical, logic/layout.js),
 * DESKTOP_SIDE_MARGIN_PX above. CockpitGraph uses it for its initial state, so the first fit already counts the
 * 16 px phone margin instead of waiting for the ResizeObserver.
 * (layout.js imports this module too: the binding is only read when the function runs, the cycle is harmless.)
 * @param {number} viewportWidth estimated graph area width (window width on a phone)
 */
export function initialSideMargin(viewportWidth) {
  return isVertical(viewportWidth) ? MOBILE_SIDE_MARGIN_PX : DESKTOP_SIDE_MARGIN_PX;
}

/** On-screen rectangle of `bounds` fitted by `fit` (to check margin, centring and occupancy). */
export function projectBounds(bounds, fit) {
  return {
    left: bounds.x * fit.zoom + fit.x,
    top: bounds.y * fit.zoom + fit.y,
    width: bounds.width * fit.zoom,
    height: bounds.height * fit.zoom,
  };
}
