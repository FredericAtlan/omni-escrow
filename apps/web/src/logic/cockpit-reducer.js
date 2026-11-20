// Pure reducer of the cockpit graph: (state, action) → state.
// Actions: { type:'event', event, now? } | { type:'attempt', escrowId?, now? } | { type:'here', node, now? } | { type:'mode', mode }
//        | { type:'tick', now } | { type:'reset' }.
// Referential stability: an action with no effect returns the same state; a 'tick' that does not change the set
// of active edges returns the same state.nodes / state.edges (no XYFlow re-render).
import { DEFAULT_DURATION, isRunning, prune } from './animation.js';
import { applyTarget, toState } from './escrow-states.js';
import {
  EVENT_HERE, EVENT_TO_EDGES, EVENT_TO_STATE, initialEdges, initialNodes, isAnimatedEvent, READ_EVENT_CONTRACT, REJECTED_ATTEMPT_EDGE,
} from './graph-model.js';
import { edgeValue, mergeFacts, nodeRows, sameRows } from './node-facts.js';

export const MODES = Object.freeze(['sim', 'live']);
export const MAX_LOG = 200;

export function initialState(mode = 'sim') {
  return {
    mode: MODES.includes(mode) ? mode : 'sim',
    now: 0,
    focusId: null,
    escrows: {},
    activeAnimations: [],
    // Node the flow reached last (target of the latest started animation): it keeps a turning halo until the next step.
    here: null,
    log: [],
    nodes: initialNodes(),
    edges: initialEdges(),
  };
}

function latestRunning(animations, edgeId, now) {
  let best = null;
  for (const a of animations) {
    if (a.edgeId === edgeId && isRunning(a, now) && (best === null || a.startedAt > best.startedAt)) best = a;
  }
  return best;
}

/** Facts of the tracked escrow (logic/node-facts.js), or null. */
function focusFacts(focusId, escrows) {
  return focusId !== null && escrows[focusId] ? escrows[focusId].facts ?? null : null;
}

/**
 * Edges derived from the running animations; references kept when nothing changes.
 * done: the edge was travelled during this run (it stays coloured); value: what it carried, shown once travelled.
 */
export function deriveEdges(edges, animations, now, facts = null) {
  let changed = false;
  const next = edges.map((edge) => {
    const anim = latestRunning(animations, edge.id, now);
    const active = anim !== null;
    const activeSince = anim ? anim.startedAt : null;
    const duration = anim ? anim.duration : 0;
    const rejected = Boolean(anim && anim.rejected);
    const done = Boolean(edge.data.done) || (active && !rejected);
    const value = done ? edgeValue(edge.id, facts) : null;
    if (edge.data.active === active && edge.data.activeSince === activeSince && Boolean(edge.data.rejected) === rejected
      && Boolean(edge.data.done) === done && (edge.data.value ?? null) === value) return edge;
    changed = true;
    return { ...edge, animated: active, data: { ...edge.data, active, activeSince, duration, rejected, done, value } };
  });
  return changed ? next : edges;
}

/** Nodes derived from the tracked escrow and the active edges; references kept when nothing changes. */
export function deriveNodes(nodes, edges, focusId, escrows, here = null) {
  // A rejected attempt stops at ProofVerifier: the target is highlighted, nothing further.
  const activeTargets = new Set(edges.filter((e) => e.data.active).map((e) => e.target));
  const focusState = focusId !== null && escrows[focusId] ? escrows[focusId].state : null;
  let changed = false;
  const next = nodes.map((node) => {
    const active = activeTargets.has(node.id);
    const isHere = node.id === here;
    const state = node.id === 'escrow' ? focusState : null;
    const escrowId = node.id === 'escrow' || node.id === 'dao' ? focusId : null;
    const d = node.data;
    const rows = nodeRows(node.id, focusFacts(focusId, escrows));
    if (d.active === active && Boolean(d.here) === isHere && d.state === state && d.escrowId === escrowId && sameRows(d.rows, rows)) return node;
    changed = true;
    return { ...node, data: { ...d, active, here: isHere, state, escrowId, rows } };
  });
  return changed ? next : nodes;
}

/**
 * Node where the flow is: target of the latest animation already started at `now` (queued ones do not count yet);
 * otherwise the previous one (animations are pruned once over, the halo stays until the next step). An animation may
 * name its own node (`here`: EVENT_HERE, or a 'here' action with no edge).
 */
export function hereOf(edges, animations, now, previous = null) {
  let latest = null;
  for (const a of animations) {
    if (a.startedAt <= now && (latest === null || a.startedAt >= latest.startedAt)) latest = a;
  }
  if (latest === null) return previous;
  return latest.here ?? edges.find((e) => e.id === latest.edgeId)?.target ?? previous;
}

function withDerived(state, patch) {
  const merged = { ...state, ...patch };
  const edges = deriveEdges(state.edges, merged.activeAnimations, merged.now, focusFacts(merged.focusId, merged.escrows));
  const here = hereOf(edges, merged.activeAnimations, merged.now, state.here ?? null);
  const nodes = deriveNodes(state.nodes, edges, merged.focusId, merged.escrows, here);
  return { ...merged, here, edges, nodes };
}

/**
 * Event read but never animated (READ_EVENT_CONTRACT: CallbackSkipped, E1's late Reactive callback): the escrow already
 * followed remembers it (Reactive then says 'callback skipped'), with no state change and no animation. Ignored for an
 * escrow the graph does not follow.
 */
function applyReadEvent(state, event, now) {
  const escrowId = String(event.escrowId);
  const previous = state.escrows[escrowId] ?? null;
  if (!previous) return state;
  if (event.id && state.log.some((entry) => entry.id === event.id)) return state;
  const entry = { ...event, escrowId, outcome: 'noop', from: previous.state, to: previous.state, receivedAt: now };
  const log = state.log.length >= MAX_LOG ? [...state.log.slice(state.log.length - MAX_LOG + 1), entry] : [...state.log, entry];
  const escrows = { ...state.escrows, [escrowId]: { ...previous, facts: mergeFacts(previous.facts, event) } };
  return withDerived(state, { now, log, escrows });
}

function applyEvent(state, event, now) {
  if (event && Object.prototype.hasOwnProperty.call(READ_EVENT_CONTRACT, event.name)
    && event.escrowId !== undefined && event.escrowId !== null) return applyReadEvent(state, event, now);
  if (!event || !isAnimatedEvent(event.name) || event.escrowId === undefined || event.escrowId === null) return state;
  if (event.id && state.log.some((entry) => entry.id === event.id)) return state;
  const escrowId = String(event.escrowId);
  const previous = state.escrows[escrowId] ?? null;
  const from = previous ? previous.state : null;
  const targetName = EVENT_TO_STATE[event.name];
  const outcome = targetName === null
    ? { state: from, applied: false, rejected: false }
    : applyTarget(from, toState(targetName));

  const status = outcome.rejected ? 'rejected' : outcome.applied ? 'applied' : 'noop';
  const entry = { ...event, escrowId, outcome: status, from, to: outcome.state, receivedAt: now };
  const log = state.log.length >= MAX_LOG ? [...state.log.slice(state.log.length - MAX_LOG + 1), entry] : [...state.log, entry];

  if (outcome.rejected) {
    // Recorded in the log, with no state change and no animation (e.g. release after refund).
    return { ...state, now, log };
  }

  const facts = mergeFacts(previous ? previous.facts : null, event);
  const escrows = { ...state.escrows, [escrowId]: { state: outcome.state, lastEvent: event.name, facts } };
  // Events received together (one Live poll) play one after another, never on top of each other.
  const pending = prune(state.activeAnimations, now);
  const start = pending.reduce((end, a) => Math.max(end, a.startedAt + a.duration), now);
  const edgeIds = EVENT_TO_EDGES[event.name];
  const added = edgeIds.map((edgeId, i) => ({
    edgeId,
    startedAt: start + i * DEFAULT_DURATION,
    duration: DEFAULT_DURATION,
    eventId: event.id ?? null,
    ...(i === edgeIds.length - 1 && EVENT_HERE[event.name] ? { here: EVENT_HERE[event.name] } : {}),
  }));
  // An event with no edge (EscrowVerified, a direct call to DAOEscrow) only moves the halo to its node.
  if (edgeIds.length === 0 && EVENT_HERE[event.name]) {
    added.push({ edgeId: null, startedAt: start, duration: 1, eventId: event.id ?? null, here: EVENT_HERE[event.name] });
  }
  const activeAnimations = [...pending, ...added];
  return withDerived(state, { now, log, escrows, activeAnimations, focusId: escrowId });
}

/**
 * Rejected attempt (e.g. InvalidSignature): no on-chain event, no state change. The DAO → ProofVerifier edge
 * pulses once in --oe-danger and stops at ProofVerifier; the DAOEscrow badge is untouched.
 */
function applyAttempt(state, now, reason = null) {
  const anim = { edgeId: REJECTED_ATTEMPT_EDGE, startedAt: now, duration: DEFAULT_DURATION, eventId: null, rejected: true };
  // The tracked escrow remembers the refused attempt (ProofVerifier shows it): its state and badge do not change.
  const tracked = state.focusId !== null && state.focusId !== undefined ? state.escrows[state.focusId] : null;
  const escrows = tracked
    ? { ...state.escrows, [state.focusId]: { ...tracked, facts: { ...tracked.facts, rejected: reason ?? 'rejected' } } }
    : state.escrows;
  return withDerived(state, { now, escrows, activeAnimations: [...prune(state.activeAnimations, now), anim] });
}

/**
 * Step with no on-chain event (e.g. the deadline alert): the halo moves to `node` once the animations already queued
 * are over. No edge, no state change.
 */
function applyHere(state, node, now) {
  if (!state.nodes.some((n) => n.id === node)) return state;
  const pending = prune(state.activeAnimations, now);
  const start = pending.reduce((end, a) => Math.max(end, a.startedAt + a.duration), now);
  const marker = { edgeId: null, startedAt: start, duration: 1, eventId: null, here: node };
  return withDerived(state, { now, activeAnimations: [...pending, marker] });
}

function applyTick(state, now) {
  if (!Number.isFinite(now)) return state;
  // 'here' is read before pruning: an animation that ends on this tick still names the node it reached.
  const here = hereOf(state.edges, state.activeAnimations, now, state.here ?? null);
  const activeAnimations = prune(state.activeAnimations, now);
  const edges = deriveEdges(state.edges, activeAnimations, now, focusFacts(state.focusId, state.escrows));
  const nodes = deriveNodes(state.nodes, edges, state.focusId, state.escrows, here);
  if (activeAnimations === state.activeAnimations && edges === state.edges && nodes === state.nodes && here === state.here) return state;
  return { ...state, now, here, activeAnimations, edges, nodes };
}

export function reducer(state, action) {
  if (!action || typeof action.type !== 'string') return state;
  switch (action.type) {
    case 'event':
      return applyEvent(state, action.event, Number.isFinite(action.now) ? action.now : state.now);
    case 'attempt':
      return applyAttempt(state, Number.isFinite(action.now) ? action.now : state.now, action.reason ?? null);
    case 'here':
      return applyHere(state, action.node, Number.isFinite(action.now) ? action.now : state.now);
    case 'tick':
      return applyTick(state, action.now);
    case 'mode':
      if (action.mode === state.mode || !MODES.includes(action.mode)) return state;
      return initialState(action.mode);
    case 'reset':
      return initialState(state.mode);
    default:
      return state;
  }
}
