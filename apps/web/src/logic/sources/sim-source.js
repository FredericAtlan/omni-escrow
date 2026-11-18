// Simulate source: replays a typed fixture of packages/subgraph/mock/fixtures (local-sim.json for the basic
// loop, one fixture per catalog scenario) with no network call. The tour plays the same fixtures (S1 then S2) on the
// scenario screen. Clock and scheduler are injectable.
import { REPLAY_STEP_MS } from '../animation.js';
import { replayScenario } from '../fixtures.js';
import { ANIMATED_EVENTS, isAnimatedEvent, READ_EVENT_CONTRACT } from '../graph-model.js';
import { makeEvent } from './event.js';

export const DEFAULT_STEP_MS = REPLAY_STEP_MS;

/**
 * Expected column of a scenario in Simulate: observations of its steps replayed from its typed fixtures.
 * { available: false } when the scenario has no fixture yet ('Fixture not available yet').
 */
export function simulateScenario(scenario, fixtures) {
  return replayScenario(scenario, fixtures);
}

/**
 * Typed event (sources/event.js) of an observation, for the graph animation; null for steps without an animated
 * event (wait, rejected attempt, CallbackSkipped).
 */
export function observationEvent(obs) {
  // Animated events, plus the ones read but never animated (CallbackSkipped: E1's late callback, remembered by the graph).
  if (!obs || !obs.event || !(isAnimatedEvent(obs.event) || Object.prototype.hasOwnProperty.call(READ_EVENT_CONTRACT, obs.event))) return null;
  const { escrowId: _id, ...args } = obs.args ?? {};
  return makeEvent({ name: obs.event, escrowId: obs.escrowId, txHash: obs.txHash, blockTimestamp: obs.timestamp, args, chain: obs.chain });
}

/**
 * Fixture → sequence of typed events, in fixture order (replay order of the local loop).
 * Only animated events are kept (MilestoneRegistered, EscrowTermsSet, CallbackSkipped: ignored).
 * @param {{ events: Array<object> }} fixture
 * @param {{ names?: string[], escrowIds?: string[] }} [filter]
 */
export function fixtureToEvents(fixture, filter = {}) {
  if (!fixture || !Array.isArray(fixture.events)) throw new TypeError('invalid fixture: missing events field');
  const names = new Set(filter.names ?? ANIMATED_EVENTS);
  const ids = filter.escrowIds ? new Set(filter.escrowIds.map(String)) : null;
  return fixture.events
    .filter((raw) => isAnimatedEvent(raw.event) && names.has(raw.event))
    .filter((raw) => ids === null || ids.has(String(raw.args?.escrowId)))
    .map((raw) => {
      const { escrowId, ...args } = raw.args ?? {};
      return makeEvent({ name: raw.event, escrowId, txHash: raw.txHash, blockTimestamp: raw.timestamp, args });
    });
}

/**
 * Replayed source: { start(onEvent), stop() }.
 * schedule(fn, ms) must return a cancel function; clock() gives the reception time.
 * transitions: optional filter of the replayed event names (by default, every animated event).
 */
export function createSimSource({ fixture, clock, schedule, transitions, escrowIds, stepMs = DEFAULT_STEP_MS }) {
  if (typeof schedule !== 'function') throw new TypeError('schedule(fn, ms) required');
  if (typeof clock !== 'function') throw new TypeError('clock() required');
  const events = fixtureToEvents(fixture, { names: transitions, escrowIds });
  let cancel = null;
  let index = 0;
  let running = false;

  function emitNext(onEvent) {
    cancel = null;
    if (!running) return;
    if (index >= events.length) {
      running = false;
      return;
    }
    onEvent(events[index], clock());
    index += 1;
    if (index < events.length) cancel = schedule(() => emitNext(onEvent), stepMs);
    else running = false;
  }

  return {
    events,
    start(onEvent) {
      if (running) return;
      running = true;
      index = 0;
      cancel = schedule(() => emitNext(onEvent), 0);
    },
    stop() {
      running = false;
      if (cancel) cancel();
      cancel = null;
    },
    isRunning() {
      return running;
    },
  };
}
