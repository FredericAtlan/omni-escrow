// Real notifications of the cockpit: the system notifications of the browser (Web Notifications API), in place of
// Push Protocol, whose notification product is no longer documented nor reachable in test (staging down since 13/11).
// The content is the notifier's (packages/notifier/src/message.mjs, through push-toast.js copy keys): the same title
// and body Push would have sent. Pure helpers (node --test); the only browser call is in notifyBrowser().
import { t } from '../copy/en.js';
import { shortHex } from './explorers.js';
import { CHANNEL_NAME } from '../../../../packages/notifier/src/message.mjs';

/** Permission state: 'unsupported' (no Notification API), else the browser value 'default' | 'granted' | 'denied'. */
export function notificationSupport(env = typeof window === 'undefined' ? undefined : window) {
  const api = env && env.Notification;
  if (!api || typeof api.requestPermission !== 'function') return 'unsupported';
  return api.permission === 'granted' || api.permission === 'denied' ? api.permission : 'default';
}

/**
 * Notifications to send now for the previews of a Live run (notificationsByStep): only events that happened after
 * `sinceS` (the page was opened, seconds), never twice (`sent`: tags already shown). An escrow played on testnet
 * days ago never notifies when its screen is opened; a run watched as it happens does.
 * @param {Record<string, {title:string, body:string, escrowId:string}>} previews preview by step id
 * @param {Record<string, {timestamp?:number}|null>} observations observation by step id
 * @returns {{ tag:string, title:string, body:string }[]}
 */
export function freshNotifications(previews, observations, { sinceS, sent = new Set() } = {}) {
  const out = [];
  for (const [stepId, preview] of Object.entries(previews ?? {})) {
    const ts = Number(observations?.[stepId]?.timestamp);
    if (!Number.isFinite(ts) || !Number.isFinite(sinceS) || ts < sinceS) continue;
    const tag = `omni-escrow-${preview.escrowId}-${stepId}`;
    if (sent.has(tag)) continue;
    out.push({ tag, title: preview.title, body: preview.body });
  }
  return out;
}

/**
 * Notification of the try (#/try) when its escrow closes on chain (state read every few seconds, so it never waits
 * for the subgraph): same title and body as the notifier's FundsReleased / FundsRefunded.
 * @param {{ state:'RELEASED'|'REFUNDED', escrowId:string|number, amount:string, to:string }} closing
 */
export function closingNotification({ state, escrowId, amount, to }) {
  const kind = state === 'RELEASED' ? 'released' : state === 'REFUNDED' ? 'refunded' : null;
  if (!kind) return null;
  const params = { channel: CHANNEL_NAME, id: String(escrowId), amount, to: shortHex(to ?? '') };
  return { tag: `omni-escrow-${escrowId}-${kind}`, title: t(`push.${kind}.title`, params), body: t(`push.${kind}.body`, params) };
}

/** Shows one system notification when permitted. Returns true when shown. */
export function notifyBrowser(note, env = typeof window === 'undefined' ? undefined : window) {
  if (!note || notificationSupport(env) !== 'granted') return false;
  try {
    // eslint-disable-next-line no-new
    new env.Notification(note.title, { body: note.body, tag: note.tag });
    return true;
  } catch {
    return false; // some mobile browsers only allow notifications from a service worker
  }
}
