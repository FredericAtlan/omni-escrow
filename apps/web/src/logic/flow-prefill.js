// A new signed plan starts from the last recorded run (liveScenarios.SP1, SP2, ... of the deployment record): its plan is
// read from the agreement carried by the tracking address, and the project name takes the next number ('Kitchen' →
// 'Kitchen 2', then 'Kitchen 3'). The parties are left empty on purpose: the addresses of the recorded run are the
// project's test wallets, nobody else can sign for them; the Homeowner is the connected wallet. Pure: no storage.
import { agreementFromTracking } from './signed-plan-link.js';

/** Plan of the last recorded signed-plan run (highest SPn with a tracking address), or null. */
export function lastRecordedPlan(registry) {
  const live = registry?.liveScenarios ?? {};
  const keys = Object.keys(live).filter((k) => /^SP\d+$/.test(k)).sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)));
  for (const key of keys.reverse()) {
    const agreement = agreementFromTracking(live[key]?.trackingHash);
    if (agreement?.plan) return agreement.plan;
  }
  return null;
}

/** 'Kitchen' with ['Kitchen', 'Kitchen 2'] → 'Kitchen 3'; no existing name → 'Kitchen 2' (the recorded run is the first). */
export function nextProjectName(name, existingNames = []) {
  const base = String(name ?? '').trim().replace(/\s+\d+$/, '') || 'Plan';
  const same = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s+(\\d+))?$`, 'i');
  let top = 1;
  for (const n of existingNames) {
    const m = same.exec(String(n ?? '').trim());
    if (m) top = Math.max(top, m[1] ? Number(m[1]) : 1);
  }
  return `${base} ${top + 1}`;
}

/**
 * Draft of a new plan: the last recorded plan with the next project name, the Homeowner = the connected wallet, the
 * Trade and Who approves empty, revision 1. null when no run is recorded (the form then starts empty).
 */
export function prefillPlan({ registry, existingNames = [], escrow = '', chainId, homeowner = '' }) {
  const last = lastRecordedPlan(registry);
  if (!last) return null;
  return {
    v: 1,
    chainId,
    escrow: String(escrow ?? ''),
    name: nextProjectName(last.name, existingNames),
    homeowner: String(homeowner ?? ''),
    trade: '',
    approver: '',
    steps: last.steps.map((s) => ({ label: s.label, amount: s.amount, plannedMinutes: s.plannedMinutes, finalMinutes: s.finalMinutes })),
    penalty: { tranches: last.penalty.tranches, percent: last.penalty.percent, everyMinutes: last.penalty.everyMinutes },
    revision: 1,
    previous: null,
  };
}
