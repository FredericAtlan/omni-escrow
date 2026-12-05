// 'What to do now' of the signed plan, as a list of steps and buttons: which wallet must act next, which buttons the
// page shows. Pure: the caller passes the plan, the signature status and the connected account. Every text is a copy
// key with its params, never a literal.
import { ROLES, roleOf } from './signed-plan-sign.js';

const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const label = (key, params = {}) => Object.freeze({ key, params: Object.freeze(params) });

/**
 * @param {{ plan: object, status: object, account?: string|null, chainOk?: boolean, locked?: boolean,
 *   busy?: boolean, connected?: boolean }} input
 * @returns {Readonly<{ steps: ReadonlyArray<object>, expected: object|null, connectedRole: string|null,
 *   buttons: ReadonlyArray<object> }>}
 */
export function actionsModel(input = {}) {
  const { plan, status = {}, account = null, chainOk = true, locked = false, busy = false, connected = false } = input;
  const signed = (role) => status[role] === 'valid';
  const pending = ROLES.filter((role) => !signed(role));
  const complete = pending.length === 0;

  // Steps: three signatures, the lock, then the two stages that run after it (approval, payment).
  const ids = [...ROLES.map((r) => `sign.${r}`), 'lock', 'approve', 'paid'];
  const doneOf = (id) => {
    if (id.startsWith('sign.')) return signed(id.slice(5));
    if (id === 'lock') return locked;
    return false;
  };
  let nowId = 'approve';
  if (!complete) nowId = `sign.${pending[0]}`;
  else if (!locked) nowId = 'lock';
  const steps = ids.map((id) => Object.freeze({
    id,
    label: label(`signed.actions.step.${id}`),
    state: doneOf(id) ? 'done' : (id === nowId ? 'now' : 'todo'),
  }));

  const connectedRole = connected && account ? roleOf(plan, account) : null;
  const expectedRole = locked ? null : (pending[0] ?? 'homeowner');
  const expected = expectedRole
    ? Object.freeze({ n: ROLES.indexOf(expectedRole) + 1, role: expectedRole, address: plan?.[expectedRole] ?? null })
    : null;

  const button = (id, key, params, primary) => Object.freeze({ id, label: label(key, params), primary, disabled: busy });
  const buttons = [];
  if (!locked) {
    if (!connected) buttons.push(button('connect', 'signed.actions.btn.connect', {}, true));
    else if (!chainOk) buttons.push(button('switchChain', 'signed.actions.btn.switchChain', {}, true));
    else if (!same(account, expected.address)) {
      buttons.push(button('switchAccount', 'signed.actions.btn.switchAccount',
        { n: expected.n, role: expected.role, address: expected.address }, true));
    } else if (complete) buttons.push(button('lock', 'signed.actions.btn.lock', {}, true));
    else buttons.push(button('sign', 'signed.actions.btn.sign', { n: expected.n, role: expected.role }, true));
    if (!complete) buttons.push(button('copy', 'signed.actions.btn.copy', {}, false));
  }
  return Object.freeze({ steps: Object.freeze(steps), expected, connectedRole, buttons: Object.freeze(buttons) });
}
