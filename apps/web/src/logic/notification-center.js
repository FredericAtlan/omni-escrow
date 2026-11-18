// Notification centre of the top bar (bell, NotificationBell.jsx): every notification of this visit (escrow released
// or refunded in Real run and in Your wallet), newest first, with the number not yet read. The system notification of
// the browser stays optional (browser-notify.js): announce() records the note here and shows it there when permitted.
// Pure store (node --test): no React, no DOM; components read it through subscribe/snapshot (useSyncExternalStore).
import { notifyBrowser } from './browser-notify.js';

/** Most notes kept: older ones drop off the end of the list. */
export const MAX_NOTES = 50;

/** Store of { tag, title, body, at (ms) } notes, newest first; a tag is recorded once. */
export function createNotificationCenter({ now = () => Date.now(), max = MAX_NOTES } = {}) {
  let state = Object.freeze({ notes: Object.freeze([]), unread: 0 });
  const listeners = new Set();
  const set = (next) => {
    state = Object.freeze(next);
    for (const l of listeners) l();
  };
  return Object.freeze({
    snapshot: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Records a note; false when the tag is already in the list (never twice). */
    add(note) {
      if (!note || !note.tag || !note.title || state.notes.some((n) => n.tag === note.tag)) return false;
      const entry = Object.freeze({ tag: note.tag, title: note.title, body: note.body ?? '', at: now() });
      set({ notes: Object.freeze([entry, ...state.notes].slice(0, max)), unread: Math.min(max, state.unread + 1) });
      return true;
    },
    /** Opening the list reads every note. */
    markRead() {
      if (state.unread > 0) set({ ...state, unread: 0 });
    },
    clear() {
      set({ notes: Object.freeze([]), unread: 0 });
    },
  });
}

/** The centre of the app (one per page). */
export const notificationCenter = createNotificationCenter();

/** Records the note in the centre and shows the browser notification when permitted. True when it was new. */
export function announce(note, { center = notificationCenter, browser = notifyBrowser } = {}) {
  if (!center.add(note)) return false;
  browser(note);
  return true;
}

/** Badge text of the bell: '' without unread notes, '9+' beyond nine. */
export function badgeText(unread) {
  const n = Number(unread) || 0;
  return n <= 0 ? '' : n > 9 ? '9+' : String(n);
}
