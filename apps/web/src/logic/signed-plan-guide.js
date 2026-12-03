// 'What to do now' while the three parties sign a signed plan: which signature comes next, with which wallet, and
// what happens once everyone has signed. Pure: the caller passes the plan, the signature status and the connected
// account. The first rule that holds gives the phase and the title key; every text is a copy key, never a literal.

export const GUIDE_PHASE = Object.freeze({ DRAFT: 'draft', SIGNING: 'signing', READY: 'ready', LOCKED: 'locked' });

const ROLES = Object.freeze(['homeowner', 'trade', 'approver']);
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

const shortOf = (a) => (typeof a === 'string' && ADDRESS.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : null);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

/**
 * @param {{ plan: object, status: { homeowner: string, trade: string, approver: string, complete: boolean, missing?: string[] },
 *   account?: string|null, valid?: boolean, locked?: boolean, busy?: boolean }} input
 * @returns {Readonly<{ phase: string, role: string|null, title: { key: string, params: object },
 *   use: { key: string, params: object }|null, items: ReadonlyArray<{ key: string, state: string, params: object }> }>}
 */
export function agreementGuide(input = {}) {
  const { plan, status = {}, account = null, valid = true, locked = false, busy = false } = input;
  const stateOf = (role) => status[role];
  // A role still needs a signature when its state is not 'valid' (missing or invalid); the order is the role order.
  const pending = ROLES.filter((role) => stateOf(role) !== 'valid');
  const first = pending[0] ?? 'homeowner';
  const complete = status.complete === true;
  const role = ROLES.find((r) => same(plan?.[r], account)) ?? null;
  const ctx = (r) => {
    const address = plan?.[r] ?? null;
    return Object.freeze({ role: r, address, short: shortOf(address) });
  };
  const items = ROLES.map((r) => {
    let state = 'todo';
    if (stateOf(r) === 'valid') state = 'done';
    else if (r === pending[0]) state = 'now';
    return Object.freeze({ key: `signed.guide.item.${r}`, state, params: ctx(r) });
  });
  const result = (phase, titleKey, params, use = null) => Object.freeze({
    phase,
    role,
    title: Object.freeze({ key: titleKey, params }),
    use: use ? Object.freeze({ key: 'signed.guide.use.connect', params: use }) : null,
    items: Object.freeze(items),
  });

  if (locked) return result(GUIDE_PHASE.LOCKED, 'signed.guide.title.locked', ctx(first));
  if (!valid) return result(GUIDE_PHASE.DRAFT, 'signed.guide.title.fix', ctx(first));
  if (busy) return result(GUIDE_PHASE.SIGNING, 'signed.guide.title.busy', ctx(first));
  if (complete) {
    if (role === 'homeowner') return result(GUIDE_PHASE.READY, 'signed.guide.title.lock', ctx('homeowner'));
    return result(GUIDE_PHASE.READY, 'signed.guide.title.lockOther', ctx('homeowner'), ctx('homeowner'));
  }
  if (!account) return result(GUIDE_PHASE.SIGNING, 'signed.guide.title.connect', ctx(first), ctx(first));
  if (role && stateOf(role) !== 'valid') return result(GUIDE_PHASE.SIGNING, 'signed.guide.title.signYou', ctx(role));
  if (role) return result(GUIDE_PHASE.SIGNING, 'signed.guide.title.sendLink', ctx(first));
  return result(GUIDE_PHASE.SIGNING, 'signed.guide.title.notParty', ctx(first), ctx(first));
}
