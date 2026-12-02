// 'What to do now' on the tracking page of a visitor plan: one step at a time, who acts, with which wallet, and what
// runs by itself meanwhile (the chain read, the Reactive CRON at the deadline, the Reactive payment after an approval).
// Pure: the page passes its steps (planView merged with the chain), the approver of each escrow (subgraph), the
// connected wallet and whether this tab holds the stand-in approval key of an approver.
import { STEP_STATUS } from './plan.js';

export const GUIDE_STATE = Object.freeze({ DONE: 'done', NOW: 'now', AUTO: 'auto', TODO: 'todo' });

const short = (a) => (typeof a === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : null);
const same = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();
const minutesLeft = (deadline, nowSec) => (Number.isFinite(deadline) && Number.isFinite(nowSec) ? Math.max(0, Math.ceil((deadline - nowSec) / 60)) : null);
const clock = (sec) => (Number.isFinite(sec) ? new Date(sec * 1000).toISOString().slice(11, 16) : null);

/**
 * @param {{ steps: Array<{ label?: string, status: string|null, deadline?: number|null, escrowId?: string|null }>,
 *   approvers?: Array<string|null>, account?: string|null, chainOk?: boolean, tabKeyFor?: (address: string) => boolean,
 *   busy?: boolean, nowSec: number }} input
 * @returns {{ focus: number|null, title: { key: string, params: object }, items: Array<{ key: string, state: string, params: object }>,
 *   running: Array<{ key: string, params: object }>, wallet: { key: string, params: object }|null }}
 */
export function planGuide({ steps = [], approvers = [], account = null, chainOk = false, tabKeyFor = () => false, busy = false, nowSec }) {
  const total = steps.length;
  const closed = steps.filter((s) => s.status === STEP_STATUS.PAID || s.status === STEP_STATUS.REFUNDED).length;
  const wallet = account ? { key: 'plan.guide.wallet', params: { address: short(account) } } : null;
  // The first step not closed yet; none = the plan is over.
  const focus = steps.findIndex((s) => s.status !== STEP_STATUS.PAID && s.status !== STEP_STATUS.REFUNDED);
  if (total === 0 || steps.every((s) => s.status === null)) {
    return { focus: null, title: { key: 'plan.guide.title.reading', params: {} }, items: [], wallet, running: [{ key: 'plan.guide.run.read', params: {} }] };
  }
  if (focus < 0) {
    const paid = steps.filter((s) => s.status === STEP_STATUS.PAID).length;
    return {
      focus: null, title: { key: 'plan.guide.title.over', params: { paid, refunded: total - paid } }, items: [], wallet, running: [],
    };
  }
  const s = steps[focus];
  const label = s.label || `#${s.escrowId ?? focus + 1}`;
  const approver = approvers[focus] ?? null;
  const left = minutesLeft(s.deadline, nowSec);
  const at = clock(s.deadline);
  const params = { label, n: focus + 1, total, closed, approver: short(approver), you: short(account), left, at };
  const items = [{ key: 'plan.guide.item.locked', state: GUIDE_STATE.DONE, params }];
  const running = [{ key: 'plan.guide.run.read', params }];

  switch (s.status) {
    case STEP_STATUS.LOCKED: {
      items.push({ key: 'plan.guide.item.approve', state: GUIDE_STATE.NOW, params });
      items.push({ key: 'plan.guide.item.pay', state: GUIDE_STATE.TODO, params });
      running.push({ key: 'plan.guide.run.cron', params });
      let title;
      if (busy) title = 'plan.guide.title.signing';
      else if (!account) title = approver && !tabKeyFor(approver) ? 'plan.guide.title.connectApprover' : 'plan.guide.title.connect';
      else if (!chainOk) title = 'plan.guide.title.switchChain';
      else if (approver && same(approver, account)) title = 'plan.guide.title.approveYou';
      else if (approver && tabKeyFor(approver)) title = 'plan.guide.title.approveTab';
      else if (approver) title = 'plan.guide.title.switchWallet';
      else title = 'plan.guide.title.approveRead';
      // The account to use now, in full: compared at a glance with the account shown in the wallet.
      const useKey = approver && !tabKeyFor(approver) && !same(approver, account) ? 'plan.guide.use.approver'
        : (approver && same(approver, account) ? 'plan.guide.use.ok' : null);
      const use = useKey ? { key: useKey, params: { address: approver } } : null;
      return { focus, title: { key: title, params }, items, wallet, running, use };
    }
    case STEP_STATUS.APPROVED:
      items.push({ key: 'plan.guide.item.approved', state: GUIDE_STATE.DONE, params });
      items.push({ key: 'plan.guide.item.pay', state: GUIDE_STATE.AUTO, params });
      running.push({ key: 'plan.guide.run.pay', params });
      return { focus, title: { key: 'plan.guide.title.paying', params }, items, wallet, running };
    case STEP_STATUS.DEADLINE_PASSED:
      items.push({ key: 'plan.guide.item.missed', state: GUIDE_STATE.DONE, params });
      items.push({ key: 'plan.guide.item.refund', state: GUIDE_STATE.AUTO, params });
      running.push({ key: 'plan.guide.run.refund', params });
      return { focus, title: { key: 'plan.guide.title.refunding', params }, items, wallet, running };
    default:
      return { focus, title: { key: 'plan.guide.title.reading', params }, items, wallet, running };
  }
}

/**
 * Whole seconds before the next read of a source polled every `intervalMs`, from the time of its last read (ms);
 * null before the first read and once the next one is due (the page shows 'reading…').
 */
export function nextReadIn(lastAt, intervalMs, nowMs) {
  if (!Number.isFinite(lastAt) || !Number.isFinite(intervalMs) || !Number.isFinite(nowMs)) return null;
  const left = Math.ceil((lastAt + intervalMs - nowMs) / 1000);
  return left > 0 ? left : null;
}
