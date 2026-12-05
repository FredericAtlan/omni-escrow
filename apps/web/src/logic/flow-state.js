// Main-button rule of the signed plan flow: which step the flow has reached, the single primary button, the secondary
// buttons, the wallet pill (a state, never a button: connecting is the primary button) and the "Next" sentence. Pure:
// the caller passes what it knows, every text is a copy key with its params (the caller adds roleName from the role, as for the actions model), never a literal.
import { ROLES, roleOf } from './signed-plan-sign.js';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const text = (labelKey, params = {}) => ({ labelKey, params: Object.freeze({ ...params }) });
const nextOf = (key, params = {}) => Object.freeze({ key, params: Object.freeze({ ...params }) });

/**
 * @param {{ planValid?: boolean, partiesValid?: boolean, status?: object|null, locked?: boolean,
 *   account?: string|null, connected?: boolean, chainOk?: boolean, busy?: boolean,
 *   expected?: { n: number, role: string, address: string|null }|null,
 *   plan?: object|null, view?: number|null }} input
 *   plan: used only to name the role of the connected account (pill). view: the step the screen shows (1 to 4,
 *   default the current one); when it is behind the current step, the primary button moves forward.
 * @returns {Readonly<{ current: number, done: ReadonlyArray<number>, primary: object,
 *   secondary: ReadonlyArray<object>, pill: object, next: object }>}
 */
export function flowState(input = {}) {
  const {
    planValid = false, partiesValid = false, status = null, locked = false, account = null, connected = false,
    chainOk = true, busy = false, expected = null, plan = null, view = null,
  } = input;
  const wallet = Boolean(connected && account);
  const complete = Boolean(status && status.complete);

  let current = 4;
  if (!planValid) current = 1;
  else if (!partiesValid) current = 2;
  else if (!complete) current = 3;
  const done = locked ? [1, 2, 3, 4] : [1, 2, 3, 4].filter((n) => n < current);
  const shown = Number.isInteger(view) && view >= 1 && view <= 4 ? Math.min(view, current) : current;

  // Next human action: the expected wallet (given by the caller, else the first missing signature).
  const nextRole = expected?.role ?? status?.missing?.[0] ?? null;
  const nextN = expected?.n ?? (nextRole ? ROLES.indexOf(nextRole) + 1 : null);

  const button = (id, labelKey, params = {}, disabled = busy) => Object.freeze({
    id, ...text(labelKey, params), disabled: Boolean(disabled),
  });
  // Wallet gates shared by the steps that need a wallet: connect, network, then the wallet expected for the action.
  const gate = (needsAccount) => {
    if (!wallet) return button('connect', 'signed.flowshell.btn.connect');
    if (!chainOk) return button('switchChain', 'signed.flowshell.btn.switchChain');
    if (needsAccount && expected && !same(account, expected.address)) {
      return button('switchAccount', 'signed.flowshell.btn.switchAccount', { n: expected.n, role: expected.role, address: expected.address });
    }
    return null;
  };

  let primary;
  if (locked) {
    primary = button('follow', 'signed.flowshell.btn.follow');
  } else if (shown < current) {
    // Revisiting a finished step: the button leads to the next one.
    primary = shown === 2 ? button('review', 'signed.flowshell.btn.review') : button('continue', 'signed.flowshell.btn.continue');
  } else if (current === 1) {
    primary = button('continue', 'signed.flowshell.btn.continue', {}, busy || !planValid);
  } else if (current === 2) {
    primary = gate(false) ?? button('review', 'signed.flowshell.btn.review', {}, busy || !partiesValid);
  } else if (current === 3 && !status) {
    primary = button('review', 'signed.flowshell.btn.review');
  } else if (current === 3) {
    primary = gate(true) ?? button('sign', 'signed.flowshell.btn.sign', { n: nextN, role: nextRole });
  } else {
    primary = gate(true) ?? button('lock', 'signed.flowshell.btn.lock');
  }

  const link = (id, labelKey) => Object.freeze({ id, ...text(labelKey) });
  const secondary = [];
  if (!locked && shown > 1) secondary.push(link('back', 'signed.flowshell.btn.back'));
  if (!locked && current === 3 && shown === 3 && status && !complete) secondary.push(link('copy', 'signed.flowshell.btn.copy'));
  secondary.push(link('help', 'signed.flowshell.btn.help'));

  const role = wallet ? roleOf(plan, account) : null;
  let pill;
  if (!wallet) pill = { state: 'none', ...text('signed.flowshell.pill.none') };
  else if (!chainOk) pill = { state: 'wrongNetwork', ...text('signed.flowshell.pill.wrongNetwork') };
  else if (role) {
    pill = { state: 'ok', ...text('signed.flowshell.pill.role', { n: ROLES.indexOf(role) + 1, role }) };
  } else if (!partiesValid) pill = { state: 'ok', ...text('signed.flowshell.pill.connected') };
  else pill = { state: 'notInPlan', ...text('signed.flowshell.pill.notInPlan') };

  let next;
  if (locked) next = nextOf('signed.flowshell.next.locked');
  else if (current === 1) next = nextOf('signed.flowshell.next.plan');
  else if (current === 2) next = nextOf('signed.flowshell.next.wallets');
  else if (current === 3 && !status) next = nextOf('signed.flowshell.next.review');
  else if (current === 3) next = nextOf('signed.flowshell.next.sign', { n: nextN, role: nextRole });
  else next = nextOf('signed.flowshell.next.lock');

  return Object.freeze({
    current,
    done: Object.freeze(done),
    primary,
    secondary: Object.freeze(secondary),
    pill: Object.freeze(pill),
    next,
  });
}
