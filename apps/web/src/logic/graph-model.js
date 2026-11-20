// Pure model of the cockpit graph: nodes, edges, and the event → edges / state tables.
// Event names in these tables are checked against the frozen ABI (tests/cockpit-abi-events.test.mjs and
// ABI_PROBLEMS in logic/abi.js): a name missing from packages/contracts/abi/*.json fails the tests.
// Labels and roles come from the copy table (copy/en.js); on-chain names stay as they are.

// This module imports nothing from graph-fit.js (which imports it): no module cycle.
import { t } from '../copy/en.js';
import { nodeRows } from './node-facts.js';

export const NODE_TYPE = 'escrowNode';
export const EDGE_TYPE = 'flowEdge';

/** Node text font (px, at zoom 1), the smallest font of a node, and node title font. */
export const NODE_FONT_PX = 11;
export const NODE_LABEL_FONT_PX = 14;
/** Fixed node size (px, at zoom 1): the bounding box is computed without measuring the DOM. */
export const NODE_WIDTH = 184;
export const NODE_HEIGHT = 138;
/** Room kept above and below the nodes for edge curves and the chain band labels. */
export const GRAPH_EDGE_ALLOWANCE = 28;

/**
 * Default gap between two neighbouring nodes (px, at zoom 1), horizontal and vertical. It is also the maximal gap
 * of the fit (graph-fit.js): when the panel lacks room, only this gap shrinks, never the node size or font.
 */
export const DEFAULT_GAP = 130;
export const COLUMN_STEP = NODE_WIDTH + DEFAULT_GAP;
export const ROW_STEP = NODE_HEIGHT + DEFAULT_GAP;

/**
 * Grid topology, split by chain ([column, row] per node): Ethereum Sepolia on the left (2 × 2 block: DAO and
 * ProofVerifier on top, Beneficiary and DAOEscrow below), Reactive Lasna alone in the right column, at mid-height.
 * The flow is a loop that crosses the chain boundary twice: DAO → ProofVerifier → (Lasna) reactive contract →
 * (back to Sepolia) DAOEscrow → Beneficiary; the refund goes up from DAOEscrow to the DAO. Same 3 × 2 footprint as
 * before (the fit of graph-fit.js is unchanged); the order is also the order of the vertical chain on mobile
 * (logic/layout.js).
 */
const NODE_SPECS = Object.freeze([
  Object.freeze({ id: 'dao', label: t('node.dao.label'), chain: 'sepolia', role: t('node.dao.role'), slot: [0, 0] }),
  Object.freeze({ id: 'verifier', label: t('node.verifier.label'), chain: 'sepolia', role: t('node.verifier.role'), slot: [1, 0] }),
  Object.freeze({ id: 'reactive', label: t('node.reactive.label'), chain: 'lasna', role: t('node.reactive.role'), slot: [2, 0.5] }),
  Object.freeze({ id: 'escrow', label: t('node.escrow.label'), chain: 'sepolia', role: t('node.escrow.role'), slot: [1, 1] }),
  Object.freeze({ id: 'beneficiary', label: t('node.beneficiary.label'), chain: 'sepolia', role: t('node.beneficiary.role'), slot: [0, 1] }),
]);

/** Node ids in chain order (DAO → ProofVerifier → reactive contract → DAOEscrow → Beneficiary). */
export const NODE_IDS = Object.freeze(NODE_SPECS.map((n) => n.id));

function slotPosition([col, row], gap, width, height) {
  return Object.freeze({ x: col * (width + gap), y: row * (height + gap) });
}

function checkGap(gap) {
  if (typeof gap !== 'number' || !Number.isFinite(gap) || gap < 0) throw new TypeError(`invalid gap: ${gap}`);
}

/**
 * Node positions for a given gap (px, at zoom 1). Node size does not depend on the gap: it is
 * NODE_WIDTH × NODE_HEIGHT unless explicitly overridden.
 * @returns {{id:string, position:{x:number, y:number}, width:number, height:number}[]}
 */
export function layoutNodes(gap = DEFAULT_GAP, { width = NODE_WIDTH, height = NODE_HEIGHT } = {}) {
  checkGap(gap);
  return NODE_SPECS.map((n) => ({ id: n.id, position: slotPosition(n.slot, gap, width, height), width, height }));
}

export const NODES = Object.freeze(NODE_SPECS.map((n) => Object.freeze({
  id: n.id, label: n.label, chain: n.chain, role: n.role, position: slotPosition(n.slot, DEFAULT_GAP, NODE_WIDTH, NODE_HEIGHT),
})));

/**
 * Bounding box of the nodes (fixed size NODE_WIDTH × NODE_HEIGHT of graph-fit.js), plus the overflow of the refund
 * curve under the nodes. Accepts model nodes or XYFlow nodes (position field).
 * @returns {{x:number, y:number, width:number, height:number}}
 */
export function getGraphBounds(nodes = NODES, { width = NODE_WIDTH, height = NODE_HEIGHT, bottomAllowance = GRAPH_EDGE_ALLOWANCE } = {}) {
  if (!Array.isArray(nodes) || nodes.length === 0) throw new TypeError('nodes required');
  const xs = nodes.map((n) => n.position.x);
  const ys = nodes.map((n) => n.position.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return Object.freeze({
    x,
    y,
    width: Math.max(...xs) + width - x,
    height: Math.max(...ys) + height + bottomAllowance - y,
  });
}

/** Bounding box of the cockpit graph. */
export const GRAPH_BOUNDS = getGraphBounds();

export const EDGES = Object.freeze([
  Object.freeze({ id: 'dao-verifier', source: 'dao', target: 'verifier', sourceHandle: 'out', targetHandle: 'in', label: t('edge.daoVerifier') }),
  // On-chain event name, never translated.
  Object.freeze({ id: 'verifier-reactive', source: 'verifier', target: 'reactive', sourceHandle: 'out', targetHandle: 'in-top', label: 'MilestoneVerified' }),
  Object.freeze({ id: 'reactive-escrow', source: 'reactive', target: 'escrow', sourceHandle: 'out-bottom', targetHandle: 'in-right', label: t('edge.callback') }),
  Object.freeze({ id: 'escrow-beneficiary', source: 'escrow', target: 'beneficiary', sourceHandle: 'out-left', targetHandle: 'in-right', label: t('edge.release') }),
  Object.freeze({ id: 'escrow-dao', source: 'escrow', target: 'dao', sourceHandle: 'out-top', targetHandle: 'in-bottom', label: t('edge.refund') }),
]);

/** Edges animated per event, in order (the 2nd starts when the 1st ends). */
export const EVENT_TO_EDGES = Object.freeze({
  FundsLocked: Object.freeze(['dao-verifier']),
  DeadlineExtended: Object.freeze(['dao-verifier']),
  MilestoneVerified: Object.freeze(['verifier-reactive']),
  // EscrowVerified comes only from DAOEscrow.recordVerification, called by an account (in E1 the visitor), never by a
  // Reactive callback: no edge travels, the halo lands on DAOEscrow (EVENT_HERE).
  EscrowVerified: Object.freeze([]),
  FundsReleased: Object.freeze(['reactive-escrow', 'escrow-beneficiary']),
  FallbackClaimed: Object.freeze(['escrow-beneficiary']),
  FundsRefunded: Object.freeze(['escrow-dao']),
});

/**
 * Node where the turning halo lands after an event, when it is not the target of its last edge: the DAO extends the
 * deadline itself (the edge only shows that the proof window reopens); the verification recorded on DAOEscrow
 * (EscrowVerified, no edge) lands there.
 */
export const EVENT_HERE = Object.freeze({ DeadlineExtended: 'dao', EscrowVerified: 'escrow' });

/** Node where the halo lands on a step with no on-chain event: the deadline alert reaches the DAO; E4's gas story is the Reactive contract's. */
export const STEP_HERE = Object.freeze({
  'E3.alert': 'dao', 'E4.alert': 'dao',
  // E4: the Reactive contract runs out of gas, stalls, then is topped up.
  'E4.debt': 'reactive', 'E4.stalled': 'reactive', 'E4.topup': 'reactive',
});

/** Edge that pulses once in --oe-danger for an 'Attempt rejected' step: DAO → ProofVerifier. */
export const REJECTED_ATTEMPT_EDGE = 'dao-verifier';

/** Emitting contract of each animated event (checked against the frozen ABI). */
export const EVENT_CONTRACT = Object.freeze({
  FundsLocked: 'DAOEscrow',
  DeadlineExtended: 'DAOEscrow',
  MilestoneVerified: 'ProofVerifier',
  EscrowVerified: 'DAOEscrow',
  FundsReleased: 'DAOEscrow',
  FallbackClaimed: 'DAOEscrow',
  FundsRefunded: 'DAOEscrow',
});

/**
 * Emitting contract of the events read on chain but never animated: CallbackSkipped, a callback the escrow skipped
 * without reverting (E1's late Reactive callback). Real run matches it to its step; the graph does not move.
 */
export const READ_EVENT_CONTRACT = Object.freeze({ CallbackSkipped: 'DAOEscrow' });

/** ABI state targeted by each event (null: no state change, e.g. extension). */
export const EVENT_TO_STATE = Object.freeze({
  FundsLocked: 'LOCKED',
  DeadlineExtended: null,
  MilestoneVerified: 'VERIFIED',
  EscrowVerified: 'VERIFIED',
  FundsReleased: 'RELEASED',
  FallbackClaimed: 'RELEASED',
  FundsRefunded: 'REFUNDED',
});

/** Rank of an event in the life cycle of an escrow (stable sort of events with the same timestamp). */
export const EVENT_RANK = Object.freeze({
  FundsLocked: 0,
  DeadlineExtended: 1,
  MilestoneVerified: 2,
  EscrowVerified: 3,
  FundsReleased: 4,
  FallbackClaimed: 5,
  FundsRefunded: 6,
});

export const ANIMATED_EVENTS = Object.freeze(Object.keys(EVENT_TO_EDGES));

export function isAnimatedEvent(name) {
  return Object.prototype.hasOwnProperty.call(EVENT_TO_EDGES, name);
}

/** Initial XYFlow nodes (no tracked escrow, nothing animated), placed with `gap` (DEFAULT_GAP by default). */
export function initialNodes(gap = DEFAULT_GAP) {
  const positions = layoutNodes(gap);
  return NODE_SPECS.map((n, i) => ({
    id: n.id,
    type: NODE_TYPE,
    position: { ...positions[i].position },
    draggable: false,
    data: { label: n.label, chain: n.chain, role: n.role, kind: n.id, state: null, escrowId: null, active: false, rows: nodeRows(n.id, null) },
  }));
}

/** Initial XYFlow edges (none animated). */
export function initialEdges() {
  return EDGES.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle,
    targetHandle: e.targetHandle,
    type: EDGE_TYPE,
    animated: false,
    data: { label: e.label, active: false, activeSince: null, duration: 0, rejected: false, done: false, value: null },
  }));
}

/**
 * Chain bands of the horizontal graph (graph coordinates): the boundary between Sepolia and Lasna runs through the
 * middle of the gap that separates the ProofVerifier / DAOEscrow column from the reactive contract column.
 * @param {{id:string, position:{x:number,y:number}, width?:number, height?:number}[]} nodes positioned nodes
 * @returns {{sepolia:{x:number,y:number,width:number,height:number}, lasna:{x:number,y:number,width:number,height:number}}|null}
 */
export function chainBands(nodes, { pad = 16, allowance = GRAPH_EDGE_ALLOWANCE } = {}) {
  if (!Array.isArray(nodes) || nodes.length === 0) return null;
  const w = (n) => n.width ?? NODE_WIDTH;
  const h = (n) => n.height ?? NODE_HEIGHT;
  const chainOf = new Map(NODE_SPECS.map((n) => [n.id, n.chain]));
  const sep = nodes.filter((n) => chainOf.get(n.id) === 'sepolia');
  const las = nodes.filter((n) => chainOf.get(n.id) === 'lasna');
  if (sep.length === 0 || las.length === 0) return null;
  const sepRight = Math.max(...sep.map((n) => n.position.x + w(n)));
  const lasLeft = Math.min(...las.map((n) => n.position.x));
  const lasRight = Math.max(...las.map((n) => n.position.x + w(n)));
  const left = Math.min(...nodes.map((n) => n.position.x)) - pad;
  const top = Math.min(...nodes.map((n) => n.position.y)) - allowance;
  const bottom = Math.max(...nodes.map((n) => n.position.y + h(n))) + allowance;
  const boundary = (sepRight + lasLeft) / 2;
  return Object.freeze({
    sepolia: Object.freeze({ x: left, y: top, width: boundary - left, height: bottom - top }),
    lasna: Object.freeze({ x: boundary, y: top, width: lasRight + pad - boundary, height: bottom - top }),
  });
}
