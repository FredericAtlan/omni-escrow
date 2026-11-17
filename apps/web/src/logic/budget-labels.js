// Placement of the labels of the Budget schema under the home hero (HomeHero.jsx, .home-anim in plan.css): each row
// shows the step name and, UNDER it, the trade (artisan) — never side by side, so 'Excavation' and 'Excavation crew'
// cannot overlap at any width. Long names wrap (CSS overflow-wrap: anywhere), long words are broken.
// node --test does no real layout: this is the documented layout measure. A character is counted 0.6 em wide (Inter
// averages about 0.55 em at weight 600; 0.6 is a prudent upper bound) and the font size is the largest the CSS can
// give the row (15 px on a touch phone, 14 px on a touch tablet). Widths come from plan.css and styles.css.
// Also: the lines of the budget vault of the plan screen at the replay cursor (vaultLines).
import { t } from '../copy/en.js';
import { formatTokenAmount, readToken } from './token-amount.js';

/** Constants of the schema, in px, copied from plan.css (.home-hero, .home-anim, .home-anim-step) and styles.css. */
export const BUDGET_CSS = Object.freeze({
  stackBelow: 760, // .home-hero is one column at max-width: 760px
  phoneBelow: 480, // .home-anim has a narrow vault column at max-width: 480px
  heroMax: 1200, // .home-hero max-width
  heroPadWide: 24, // .home-hero padding-inline (space-5)
  heroPadNarrow: 16, // .home-hero padding-inline at max-width: 760px
  heroGap: 32, // .home-hero column gap (space-6)
  animPad: 16, // .home-anim padding (space-4)
  animPadPhone: 12,
  vault: 96, // .home-anim vault column
  vaultPhone: 64,
  animGap: 16, // .home-anim gap (space-4)
  animGapPhone: 12,
  stepPad: 12, // .home-anim-step padding-inline (space-3)
  coin: 16, // .home-anim-step coin column
  stepGap: 8, // .home-anim-step column gap (space-2)
  rowGap: 2, // .home-anim-step row gap, between the step name and the trade
  rowSpacing: 8, // .home-anim-steps gap (space-2)
  stepPadBlock: 8, // .home-anim-step padding-block (space-2)
  fontPhone: 15, // --oe-fs-md, phone with touch (largest)
  fontWide: 14, // --oe-fs-md, touch tablet (largest above 480 px)
});

/** Width (px) of the text column of a row and the font size, for a viewport width. */
export function budgetTextWidth(viewportPx) {
  const c = BUDGET_CSS;
  const vw = Math.max(0, viewportPx);
  const phone = vw <= c.phoneBelow;
  let anim;
  if (vw <= c.stackBelow) anim = vw - 2 * c.heroPadNarrow;
  else anim = (Math.min(vw, c.heroMax) - 2 * c.heroPadWide - c.heroGap) / 2;
  const steps = anim - 2 * (phone ? c.animPadPhone : c.animPad) - (phone ? c.vaultPhone : c.vault) - (phone ? c.animGapPhone : c.animGap);
  const text = steps - 2 * c.stepPad - c.coin - c.stepGap;
  return Object.freeze({ width: Math.max(0, Math.floor(text)), fontPx: phone ? c.fontPhone : c.fontWide });
}

/** Words wrapped into lines of at most `max` characters; a word longer than a line is broken (overflow-wrap). */
export function wrapText(text, max) {
  const per = Math.max(1, Math.floor(max));
  const lines = [];
  let line = '';
  for (const word of String(text ?? '').split(/\s+/).filter(Boolean)) {
    let w = word;
    while (w.length > per) {
      if (line) { lines.push(line); line = ''; }
      lines.push(w.slice(0, per));
      w = w.slice(per);
    }
    if (!line) line = w;
    else if (line.length + 1 + w.length <= per) line += ` ${w}`;
    else { lines.push(line); line = w; }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

/**
 * Boxes of the labels, in px in the frame of the text column (x = 0 at its left edge, y = 0 at the top of the list).
 * The trade sits under the step name: title box, then rowGap, then artisan box; rows follow each other.
 * @param {{title: string, artisan: string}[]} steps
 * @param {number} widthPx width of the text column
 * @param {{fontPx?: number, charEm?: number, lineHeight?: number}} [opts]
 * @returns {{title: Box, artisan: Box}[]} with Box = {x, y, w, h, lines}
 */
export function layoutBudgetLabels(steps, widthPx, opts = {}) {
  const { fontPx = BUDGET_CSS.fontPhone, charEm = 0.6, lineHeight = 1.3 } = opts;
  const charPx = fontPx * charEm;
  const perLine = Math.max(1, Math.floor(widthPx / charPx));
  const lineH = fontPx * lineHeight;
  const box = (text, y) => {
    const lines = wrapText(text, perLine);
    const w = Math.min(widthPx, Math.max(...lines.map((l) => l.length)) * charPx);
    return Object.freeze({ x: 0, y, w, h: lines.length * lineH, lines: Object.freeze(lines) });
  };
  let y = BUDGET_CSS.stepPadBlock;
  return steps.map((s) => {
    const title = box(s.title, y);
    const artisan = box(s.artisan, title.y + title.h + BUDGET_CSS.rowGap);
    y = artisan.y + artisan.h + BUDGET_CSS.stepPadBlock * 2 + BUDGET_CSS.rowSpacing;
    return Object.freeze({ title, artisan });
  });
}

/**
 * Flat events of the budget vault from the escrow records of a plan (logic/plan.js planEscrows): every lock, payment and
 * refund with the amount of its escrow, its time and the escrow it replaces (a step re-locked for another trade).
 * @returns {Array<{ name: string, escrowId: string, amount: bigint|null, at: number, replaces: string|null }>}
 */
export function vaultEvents(escrows) {
  const out = [];
  for (const e of Array.isArray(escrows) ? escrows : []) {
    if (!e) continue;
    for (const ev of e.events ?? []) {
      if (!VAULT_EVENTS.has(ev.name)) continue;
      out.push(Object.freeze({
        name: ev.name, escrowId: String(e.escrowId), amount: e.amount ?? null, at: Number(ev.timestamp) || 0, replaces: e.replaces ?? null,
      }));
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

const VAULT_EVENTS = new Set(['FundsLocked', 'FundsReleased', 'FallbackClaimed', 'FundsRefunded']);

const bigOf = (v) => {
  if (typeof v === 'bigint') return v;
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === 'string' && /^\d+$/.test(v.trim())) return BigInt(v.trim());
  return null;
};

/**
 * Lines of the budget vault at the cursor (seconds; events at or before it count), in order:
 * '<x> USDC still locked' (locked − paid − refunded); then '<y> USDC back to you' once a FundsRefunded is passed
 * (y = sum of the refunds up to the cursor); then 're-locked' once the lock of a replacement escrow is passed.
 * Amounts come from the escrows (never written here), formatted by logic/token-amount.js with the token of
 * config/token.json.
 * @param {{ events: Array<object>, cursor: number|null, token?: { symbol: string, decimals: number }|null }} input
 * @returns {string[]}
 */
export function vaultLines({ events, cursor, token = readToken() } = {}) {
  const until = Number.isFinite(cursor) ? cursor : Infinity;
  let locked = 0n;
  let out = 0n;
  let back = 0n;
  let refunds = 0;
  let relocked = false;
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || !(Number(ev.at) <= until)) continue;
    const amount = bigOf(ev.amount) ?? 0n;
    if (ev.name === 'FundsLocked') {
      locked += amount;
      if (ev.replaces !== null && ev.replaces !== undefined && ev.replaces !== '') relocked = true;
    } else if (ev.name === 'FundsReleased' || ev.name === 'FallbackClaimed') {
      out += amount;
    } else if (ev.name === 'FundsRefunded') {
      out += amount;
      back += amount;
      refunds += 1;
    }
  }
  const remaining = locked > out ? locked - out : 0n;
  const lines = [t('plan.vault.line.locked', { amount: formatTokenAmount(remaining, token) })];
  if (refunds > 0) lines.push(t('plan.vault.line.back', { amount: formatTokenAmount(back, token) }));
  if (relocked) lines.push(t('plan.vault.line.relocked'));
  return lines;
}

/** True when two boxes share some area. */
export function boxesOverlap(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}
