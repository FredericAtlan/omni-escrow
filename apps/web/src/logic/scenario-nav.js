// Navigation between scenarios on the scenario screen (video, demo): previous / next in the order of the home sections
// (logic/picker.js SCENARIO_GROUPS), so a recording walks the stories as the home page tells them. Pure module.
import { groupScenarios } from './picker.js';
import { SCENARIOS } from './scenarios.js';

/** Scenario ids in home order: it does what it promises, someone cheats, the network fails. */
export const NAV_ORDER = Object.freeze(groupScenarios(SCENARIOS).flatMap((g) => g.list.map((s) => s.id)));

/** { index (1-based), total, prev, next } for an id; prev/next are null at the ends (no wrap: the video ends). */
export function neighbours(id, order = NAV_ORDER) {
  const i = order.indexOf(id);
  if (i < 0) return { index: 0, total: order.length, prev: null, next: null };
  return { index: i + 1, total: order.length, prev: order[i - 1] ?? null, next: order[i + 1] ?? null };
}

/** Keys of the scenario screen: ← previous, → next, Escape all scenarios. */
export const NAV_KEYS = Object.freeze({ ArrowLeft: 'prev', ArrowRight: 'next', Escape: 'home' });

/**
 * Action of a keydown on the scenario screen, or null: never with a modifier, never while typing in a field, never
 * once another handler (a dialog, a menu) took the key, never while a dialog is open.
 */
export function navAction(event, { dialogOpen = false } = {}) {
  if (!event || event.defaultPrevented || dialogOpen) return null;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  const tag = String(event.target?.tagName ?? '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return null;
  return NAV_KEYS[event.key] ?? null;
}
