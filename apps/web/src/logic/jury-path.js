// Jury path, no wallet: three clicks from the home page to a transaction of our recorded run on its explorer.
// 1) open a recorded run of the pool project (Real run, audit window open), one link per card of the hero, with its
// words: PAY PER TASK (P1) and CONTINUOUS PAYMENT (P4) (20/11), 2) play it step by step, 3) open any
// transaction on its explorer. Then, as a bonus, 'Try to break it': the negative proofs (what the escrow refuses,
// each named as such) and 'More scenarios', down to the 'What if…?' list (20/11: the wallet link, a repeat of the
// P1 card, is gone). Pure module (node --test): no JSX, no DOM.
import { t } from '../copy/en.js';
import { heroCards } from './hero-routes.js';
import { hasLiveRun } from './live-scenarios.js';
import { routeHash, scenarioRoute } from './routes.js';
import { SCENARIOS, STEP_TYPES } from './scenarios.js';

/** Plan of the recorded run the path opens: the pool project. */
export const JURY_PLAN_ID = 'P1';
/** Where 'More scenarios' leads: the 'What if…?' list further down the home page (its heading's id). */
export const MORE_TARGET = 'what-if-title';
/** Clicks from the home page to an explorer page: open the run, play it, open a transaction. */
export const JURY_CLICKS = 3;

/**
 * Negative proof: the scenario shows what the escrow refuses (a forged or late proof, a release after a refund) or a
 * refund that does not happen (no refund before the new deadline). Read from its steps: a rejected attempt, or a wait
 * still LOCKED after the deadline was moved.
 */
export function isNegativeProof(scenario) {
  const steps = scenario?.steps ?? [];
  if (steps.some((s) => s.type === STEP_TYPES.REJECTED)) return true;
  const moved = steps.findIndex((s) => s.event === 'DeadlineExtended');
  return moved >= 0 && steps.slice(moved + 1).some((s) => s.type === STEP_TYPES.WAIT && s.state === 'LOCKED')
    && !steps.slice(moved + 1).some((s) => s.type === STEP_TYPES.TRANSITION);
}

/**
 * Model of the jury path: null when the pool project has no recorded run (nothing to replay without a wallet).
 * { steps: [{ n, title, body, links? }], bonus: { title, lead, proofs: [{ id, label, href }], more: { label, target } } }
 * Step 1 links to the recorded run of each card of the hero (its 'Real run' button: P1 always, P4 once it ran on
 * testnet), labelled like the card. The negative proofs open their Real run when it ran on testnet, else their simulation (said by the label).
 */
export function juryPath(liveScenarios = null, scenarios = SCENARIOS) {
  if (!hasLiveRun(JURY_PLAN_ID, liveScenarios)) return null;
  const runs = heroCards(liveScenarios).flatMap((card) => card.links.filter((l) => l.key === 'proofs').map((l) => Object.freeze({
    id: card.id, kind: card.id === JURY_PLAN_ID ? 'task' : 'stream', label: card.pay, href: l.href,
  })));
  const proofs = scenarios.filter(isNegativeProof).map((s) => {
    const live = Boolean(s.live) && hasLiveRun(s.id, liveScenarios);
    return Object.freeze({
      id: s.id,
      label: t(live ? 'jury.bonus.proof' : 'jury.bonus.proof.sim', { name: t(s.titleKey) }),
      href: routeHash(scenarioRoute(s.id, live ? 'live' : 'simulate')),
    });
  });
  return Object.freeze({
    title: t('jury.title'),
    lead: t('jury.lead', { clicks: JURY_CLICKS }),
    steps: Object.freeze([
      Object.freeze({ n: 1, title: t('jury.step1.title'), body: t('jury.step1.body'), links: Object.freeze(runs) }),
      Object.freeze({ n: 2, title: t('jury.step2.title'), body: t('jury.step2.body') }),
      Object.freeze({ n: 3, title: t('jury.step3.title'), body: t('jury.step3.body') }),
    ]),
    bonus: Object.freeze({
      title: t('jury.bonus.title'),
      lead: t('jury.bonus.lead'),
      proofs: Object.freeze(proofs),
      more: Object.freeze({ label: t('jury.bonus.more'), target: MORE_TARGET }),
    }),
  });
}
