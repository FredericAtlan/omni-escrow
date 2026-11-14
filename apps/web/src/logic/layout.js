// Graph orientation: horizontal grid on desktop (computeFit of graph-fit.js),
// vertical chain of compact nodes on a phone. Pure: positions are computed here, never measured in the DOM.
// Mobile target: 390 px wide, 358 px of content (16 px margins), nodes of 326 × 44 px, the refund edge drawn as a
// return arrow in a 32 px lane on the right. The graph is neither pannable nor zoomable (no horizontal scroll trap).
import { computeFit } from './graph-fit.js';
import { NODE_HEIGHT, NODE_IDS } from './graph-model.js';

/** Target phone width. */
export const MOBILE_WIDTH = 390;
/** Widest graph area laid out vertically: phones and narrowed windows (below it the horizontal graph cannot fit with
 * readable 10 px text, it would be cut on the sides). */
export const VERTICAL_MAX_WIDTH = 640;
export const MOBILE_NODE_WIDTH = 326;
export const MOBILE_NODE_HEIGHT = 44;
export const MOBILE_LANE_WIDTH = 32;
export const MOBILE_GAP = 20;
/** Largest gap of the magnetic chain: the nodes spread over the height of the graph area, up to this gap. */
export const MOBILE_GAP_MAX = 64;

/**
 * Gap of the vertical chain in an area of `height` px ('magnetic' layout): the nodes spread to fill the height, so
 * every relation between two nodes has room for its line and its label; MOBILE_GAP without a height or when short.
 */
export function magneticGap(count, height) {
  if (!positive(height) || count < 2) return MOBILE_GAP;
  const spread = Math.floor((height - count * MOBILE_NODE_HEIGHT) / (count - 1));
  return Math.max(MOBILE_GAP, Math.min(MOBILE_GAP_MAX, spread));
}
/** Side margin of the phone graph; same value as .graph.is-vertical in styles.css. */
export const MOBILE_SIDE_MARGIN_PX = 16;
/** Desktop panel height used when the caller does not know it yet. */
const DEFAULT_PANEL_HEIGHT = 560;

const positive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Node width guard: a width ≤ 0 or not finite (NaN, Infinity) is a degenerate layout → RangeError. */
function assertNodeWidth(w) {
  if (!positive(w)) throw new RangeError(`node width must be a finite number > 0 (got ${String(w)})`);
  return w;
}

/** True when a graph area of `width` px uses the vertical chain. */
export function isVertical(width) {
  return positive(width) && width <= VERTICAL_MAX_WIDTH;
}

/**
 * Positions of the graph nodes for an area of `width` (and `height` on desktop) px.
 * - width ≤ VERTICAL_MAX_WIDTH: vertical chain (layoutVertical), every node and the refund lane inside
 *   [sideMargin, width − sideMargin]; viewport at zoom 1 (nothing to pan).
 * - otherwise: horizontal grid fitted by computeFit (graph-fit.js).
 * Coordinates are those of the whole graph area of `width` px (padding included).
 * @param {Array<string|{id:string}>} nodes node ids (or nodes) in chain order
 * @returns {{ orientation:'vertical'|'horizontal', nodes:{id:string, position:{x:number,y:number}, width:number,
 *   height:number}[], viewport:{x:number, y:number, zoom:number}, width:number, height:number, lane:object|null }}
 */
export function layoutGraph(nodes = NODE_IDS, { width, height, sideMargin = MOBILE_SIDE_MARGIN_PX, nodeWidth } = {}) {
  if (!positive(width)) throw new TypeError('window {width, height} > 0 required');
  if (nodeWidth !== undefined) assertNodeWidth(nodeWidth);
  if (isVertical(width)) return layoutVertical(nodes, { width, height, sideMargin, nodeWidth });
  const ids = nodes.map((n) => (typeof n === 'string' ? n : n.id));
  const panel = { width, height: positive(height) ? height : DEFAULT_PANEL_HEIGHT };
  const fit = nodeWidth === undefined
    ? computeFit({ panel })
    : computeFit({ panel, nodeSize: { width: nodeWidth, height: NODE_HEIGHT } });
  const byId = new Map(fit.nodes.map((n) => [n.id, n]));
  return Object.freeze({
    orientation: 'horizontal',
    nodes: Object.freeze(ids.map((id) => byId.get(id)).filter(Boolean)),
    viewport: fit.viewport,
    width: panel.width,
    height: panel.height,
    lane: null,
    fits: fit.fits,
  });
}

/**
 * Vertical chain of the phone in a graph area of `width` px: nodes at x = sideMargin, width
 * min(MOBILE_NODE_WIDTH, width − 2 × sideMargin − lane), the refund lane right after them, so that everything stays
 * in [sideMargin, width − sideMargin]. At 390 px: nodes [16, 342], lane [342, 374].
 */
export function layoutVertical(nodes = NODE_IDS, { width, height, sideMargin = MOBILE_SIDE_MARGIN_PX, nodeWidth: maxNodeWidth } = {}) {
  if (!positive(width)) throw new TypeError('width > 0 required');
  if (!(sideMargin >= 0) || 2 * sideMargin >= width) throw new TypeError('invalid side margin');
  const cap = maxNodeWidth === undefined ? MOBILE_NODE_WIDTH : assertNodeWidth(maxNodeWidth);
  const ids = nodes.map((n) => (typeof n === 'string' ? n : n.id));
  // Never a degenerate chain: an area too narrow for the margins and the refund lane is rejected, not squashed to 0.
  const nodeWidth = assertNodeWidth(Math.min(cap, width - 2 * sideMargin - MOBILE_LANE_WIDTH));
  const gap = magneticGap(ids.length, height);
  const placed = ids.map((id, i) => Object.freeze({
    id,
    position: Object.freeze({ x: sideMargin, y: i * (MOBILE_NODE_HEIGHT + gap) }),
    width: nodeWidth,
    height: MOBILE_NODE_HEIGHT,
  }));
  const total = ids.length * MOBILE_NODE_HEIGHT + Math.max(0, ids.length - 1) * gap;
  return Object.freeze({
    orientation: 'vertical',
    nodes: Object.freeze(placed),
    viewport: Object.freeze({ x: 0, y: 0, zoom: 1 }),
    width: nodeWidth + MOBILE_LANE_WIDTH,
    height: total,
    sideMargin,
    lane: Object.freeze({ x: sideMargin + nodeWidth, width: MOBILE_LANE_WIDTH }),
  });
}

/**
 * Viewport of the XYFlow pane when its container has a CSS side padding of `inset` px (.graph.is-vertical): the
 * pane starts `inset` px right of the graph area, so area coordinates are shifted by −inset. Screen x of a node =
 * inset + x × zoom + viewport.x = its area x: the margin is counted once.
 */
export function paneViewport(viewport, inset = 0) {
  if (!(inset > 0)) return viewport;
  return Object.freeze({ ...viewport, x: viewport.x - inset });
}

/** Layout result with its viewport moved into the padded pane (paneViewport); positions unchanged. */
export function fitInPane(fit, inset = 0) {
  if (!(inset > 0)) return fit;
  return Object.freeze({ ...fit, viewport: paneViewport(fit.viewport, inset), paneInset: inset });
}

/**
 * Edge handles for an orientation. Horizontal: the model's handles. Vertical: every forward edge leaves from the
 * bottom of its source and enters the top of its target; the refund edge (DAOEscrow → DAO) leaves from the right
 * of DAOEscrow and comes back to the right of the DAO, through the lane.
 */
export function edgeHandles(edge, orientation) {
  if (orientation !== 'vertical') return { sourceHandle: edge.sourceHandle, targetHandle: edge.targetHandle };
  if (edge.id === 'escrow-dao') return { sourceHandle: 'out', targetHandle: 'in-right' };
  return { sourceHandle: 'out-bottom', targetHandle: 'in-top' };
}
