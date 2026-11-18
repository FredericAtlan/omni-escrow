// Connects the cockpit events (Simulate and Live sources, type of sources/event.js) to the notifier's
// buildNotification: the level-2 step annotation and the level-3 Push preview show the notification Push would
// send (kind, recipients, amount, escrow, explorer link). The visible title and body are the English copy keys
// push.<kind>.* filled with these fields (pushPreview). Pure module (node --test): no network call, no key.
import { shownEscrowId } from './stacks.js';
import { buildNotification } from '../../../../packages/notifier/src/message.mjs';
import { CHANNEL_NAME } from '../../../../packages/notifier/src/message.mjs';
import { isNotifiable } from '../../../../packages/notifier/src/events.mjs';
import { t } from '../copy/en.js';
import { EXPLORERS, shortHex } from './explorers.js';
import { observationEvent } from './sources/sim-source.js';

export const MAX_TOASTS = 4;

/** Explorer root of the chain of the event (existing logic of explorers.js), or undefined. */
export function explorerBaseFor(chain) {
  return Object.prototype.hasOwnProperty.call(EXPLORERS, chain) ? EXPLORERS[chain] : undefined;
}

/** Initial queue state: known escrows (FundsLocked) and notifications (most recent first). */
export function initialToastState() {
  return { escrows: {}, toasts: [] };
}

/**
 * Applies a cockpit event. FundsLocked feeds the escrow registry (dao, beneficiary, amount); a notifiable event
 * produces a notification. FallbackClaimed replaces the FundsReleased notification of the same transaction
 * (claimFallback emits both): a single 'funds released' alert per release.
 */
export function applyToastEvent(state, event, options = {}) {
  const id = String(event.escrowId);
  let escrows = state.escrows;
  if (event.name === 'FundsLocked') {
    escrows = { ...escrows, [id]: { id, dao: event.args.dao, beneficiary: event.args.beneficiary, amount: event.args.amount } };
    return { ...state, escrows };
  }
  if (!isNotifiable(event.name)) return state;
  const escrow = escrows[id] ?? { id };
  let notification;
  try {
    notification = buildNotification(
      { name: event.name, args: event.args, txHash: event.txHash },
      escrow,
      { ...options, explorerBaseUrl: options.explorerBaseUrl ?? explorerBaseFor(event.chain) },
    );
  } catch {
    return state; // incomplete data (e.g. Live without a known FundsLocked): no notification.
  }
  const toast = { id: event.id, name: event.name, txHash: event.txHash, notification };
  let toasts = state.toasts;
  if (event.name === 'FallbackClaimed') {
    toasts = toasts.filter((x) => !(x.name === 'FundsReleased' && x.txHash === event.txHash && x.notification.escrowId === id));
  }
  if (toasts.some((x) => x.id === toast.id)) return state;
  return { ...state, toasts: [toast, ...toasts].slice(0, options.max ?? MAX_TOASTS) };
}

export function dismissToast(state, toastId) {
  return { ...state, toasts: state.toasts.filter((x) => x.id !== toastId) };
}

/**
 * Reducer fed with the same actions as cockpit-reducer.js (demo runner and Live source):
 * 'event' → possible notification; 'reset' / 'mode' → queue emptied; 'dismiss' → notification closed.
 */
export function pushToastReducer(state, action) {
  switch (action?.type) {
    case 'event':
      return applyToastEvent(state, action.event);
    case 'reset':
    case 'mode':
      return initialToastState();
    case 'dismiss':
      return dismissToast(state, action.id);
    default:
      return state;
  }
}

/** Replays a list of events (tests and catch-up). */
export function toastsFromEvents(events, options = {}) {
  return events.reduce((state, event) => applyToastEvent(state, event, options), initialToastState());
}

/** Copy keys of the English preview, per notifier kind (packages/notifier/src/message.mjs). */
const PREVIEW_KEYS = Object.freeze({
  released: { title: 'push.released.title', body: 'push.released.body' },
  'released-fallback': { title: 'push.fallback.title', body: 'push.fallback.body' },
  refunded: { title: 'push.refunded.title', body: 'push.refunded.body' },
  verified: { title: null, body: 'push.verified.body' },
  'deadline-extended': { title: null, body: 'push.extended.body' },
  'deadline-soon': { title: null, body: 'push.soon.body' },
});

/**
 * English preview of a notification: title and body from the copy keys push.<kind>.*, filled with the fields of
 * the notifier's notification. Kinds without a copy title keep the notifier title (already English).
 */
export function pushPreview(notification) {
  const keys = PREVIEW_KEYS[notification.kind] ?? { title: null, body: null };
  const params = {
    channel: CHANNEL_NAME,
    id: shownEscrowId(notification.escrowId), // the id on its own stack (E1 #4, not 1000004)
    amount: notification.amount,
    to: shortHex(notification.recipients?.[0] ?? ''),
    ...(notification.dates ?? {}),
  };
  return {
    kind: notification.kind,
    // The notifier's own title names the indexed id: shown with the id on its own stack, like the copy keys.
    title: keys.title ? t(keys.title, params)
      : String(notification.title ?? '').replace(`#${notification.escrowId}`, `#${params.id}`),
    body: keys.body ? t(keys.body, params) : '',
    amount: notification.amount,
    escrowId: notification.escrowId,
    recipients: notification.recipients,
    cta: notification.cta,
  };
}

/**
 * Push preview of each step that sends a notification: the observations of a
 * run (Simulate or Real run, logic/comparison.js) are replayed in step order through applyToastEvent, so the
 * content is exactly the notifier's. Steps without an animated event (wait, rejected attempt, skip) send nothing.
 * Simulated observations carry no hash: no explorer link is built (notification.cta stays null).
 * @returns {Record<string, ReturnType<typeof pushPreview>>} preview by step id
 */
export function notificationsByStep(steps, observations, { simulated = false } = {}) {
  let state = initialToastState();
  const out = {};
  for (const step of steps) {
    const obs = observations?.[step.id];
    const raw = observationEvent(obs);
    if (!raw) continue;
    const event = simulated ? { ...raw, txHash: null } : raw;
    state = applyToastEvent(state, event, { max: Number.MAX_SAFE_INTEGER });
    const toast = state.toasts.find((x) => x.id === event.id);
    if (toast) out[step.id] = pushPreview(toast.notification);
  }
  return out;
}
