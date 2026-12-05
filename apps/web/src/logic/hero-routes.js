// Home page routes. 1) The hero: its proof link (homeHeroLinks, 'See the proofs', Real run of P1, only when P1 ran on
// testnet), its two scenario cards (heroCards), one shape and the same buttons for P1 and P4, then the signed-plan
// card SP (components/SignedPlanCard.jsx): three cards in the order HOME_CARD_IDS.
// 2) The loop of 'What if…?' (HeroLoop.jsx): one animated route per scenario, in the same five nodes. A row click shows
// its route. A route is the list of the token's stops; each stop lights its node in a tone and names what happens there.
// Tones: 'ok' (green, released), 'lasna' (violet, Reactive acts), 'hold' (amber, funds locked), 'refund' (orange,
// funds back to the DAO), 'reject' (red, refused or out of service).
import { hasLiveRun } from './live-scenarios.js';
import { PLAN_FLOW, planRoute, routeHash, streamPlanRoute } from './routes.js';
import { P4, SIMULATED_LABEL, sourceLabel } from './stream-scenarios.js';
import { t } from '../copy/en.js';
import { resolveEntry } from '../pool3d/entry-route.js';

/** Plan of the hero: the pool project. */
export const HERO_PLAN_ID = 'P1';

/** Proof link of the home hero: 'See the proofs' (Real run of P1), absent without association. */
export function homeHeroLinks(liveScenarios) {
  const proven = hasLiveRun(HERO_PLAN_ID, liveScenarios);
  return Object.freeze({
    proof: proven
      ? Object.freeze({ textKey: 'home.hero.proof', linkKey: 'home.hero.proofLink', href: routeHash(planRoute(HERO_PLAN_ID, 'live', null, true)) })
      : null,
  });
}

/** The three cards of the home page, in order: P1 and P4 (heroCards), then the signed plan (SignedPlanCard). */
export const HOME_CARD_IDS = Object.freeze(['P1', 'P4', 'SP']);

/** 'Plan your own' of the signed-plan card: a new signed plan on the one-step-at-a-time page (#/plan/flow). */
export const SIGNED_PLAN_HREF = routeHash(PLAN_FLOW);

/**
 * 'Check the proofs' of the signed-plan card: the tracking address of the first recorded signed-plan run
 * (liveScenarios.SP1 of the live deployment record), or null when none is recorded (the card then shows no
 * proofs menu button).
 */
export function signedRealRunHref(registry) {
  const hash = registry?.liveScenarios?.SP1?.trackingHash;
  return typeof hash === 'string' && hash.startsWith('#/plan/yours?') ? hash : null;
}

/**
 * Recorded signed-plan runs of the live deployment record, in order (SP1, SP2, ...): [{ key, name, href }], only those
 * with a tracking address. Kept for the record; the menu of the signed-plan card reads recordedSignedRuns (logic/project-table.js).
 */
export function signedRealRuns(registry) {
  const live = registry?.liveScenarios ?? {};
  return Object.freeze(Object.keys(live).filter((k) => /^SP\d+$/.test(k)).sort().flatMap((key) => {
    const hash = live[key]?.trackingHash;
    return typeof hash === 'string' && hash.startsWith('#/plan/yours?')
      ? [Object.freeze({ key, name: String(live[key]?.name ?? key), href: hash })] : [];
  }));
}

/** Links of the hero cards: 'See the plan' opens the plan view, 'Watch in 3D' the 3D scene (plan view without WebGL). */
export const P4_PLAN_HREF = './pool-3d.html?scenario=P4';
export const P4_3D_HREF = './pool-3d.html?scenario=P4&view=3d';
export const P1_PLAN_HREF = './pool-3d.html?scenario=P1';
export const P1_3D_HREF = './pool-3d.html?scenario=P1&view=3d';

/** The one class of every button of the two hero cards (its font-size lives in launchpad.css, nowhere else). */
export const HERO_CARD_LINK_CLASS = 'home-hero-card-link';

/** 'See the plan' is offered for P1 only if the 3D page opens the 3D planning of P1 for ?scenario=P1. */
export function p1HasPlanView() {
  const entry = resolveEntry(P1_PLAN_HREF.slice(P1_PLAN_HREF.indexOf('?')));
  return entry.scenario === 'P1' && entry.screen === 'planning';
}

/** Screen of the 3D page a hero link opens ('planning' for 'See the plan', 'animation' for 'Watch in 3D'), or null. */
export function heroLinkScreen(href) {
  const i = String(href).indexOf('pool-3d.html');
  if (i < 0) return null;
  const q = String(href).indexOf('?', i);
  return resolveEntry(q < 0 ? '' : String(href).slice(q));
}

/** Figures of the P4 card, counted from config/stream-scenarios.json: steps, trades, trades paid continuously. */
export function heroCardCounts(scenario = P4) {
  return Object.freeze({
    steps: scenario.steps.length,
    trades: new Set(scenario.steps.map((s) => s.artisan)).size,
    byDay: scenario.steps.filter((s) => s.mode === 'by-the-day').length,
  });
}

const button = (key, labelKey, href, primary = false) =>
  Object.freeze({ key, labelKey, label: t(labelKey), href, primary, className: HERO_CARD_LINK_CLASS });

/**
 * The two cards of the hero, at the same level and in the same shape — {id, title, badge?, text, facts, links} —
 * rendered by one template in HomeHero.jsx: 'I pay each trade when its step is done' (P1, pay by milestone; its fact line is the
 * proof line of the real run, shown only when P1 ran on testnet) and 'I buy the kit and hire the trades' (P4, figures
 * counted from config/stream-scenarios.json, badge 'Simulated' while no run P4R is recorded, otherwise its proof line
 * first, with the live dot). No amount here.
 * Buttons, same class and same order on both cards: 'See the plan' (P1 only when ?scenario=P1 opens its plan view),
 * 'Watch in 3D' (the one primary button), 'Check the proofs' (the cockpit's recorded run with its audit window open, only
 * once the scenario ran on testnet). 'Try with your wallet' left the P1 card when the signed plan came: the
 * pre-filled form stays reachable from the pool project's screen ('Try it yourself').
 */
export function heroCards(liveScenarios = null, scenario = P4) {
  const proven = hasLiveRun(HERO_PLAN_ID, liveScenarios);
  const counts = heroCardCounts(scenario);
  const simulated = sourceLabel('P4') === SIMULATED_LABEL;
  const p1Links = [
    ...(p1HasPlanView() ? [button('plan', 'home.hero.p1.plan', P1_PLAN_HREF)] : []),
    button('see3d', 'home.hero.card.replay3d', P1_3D_HREF, true),
    ...(proven ? [button('proofs', 'home.hero.card.proofs', routeHash(planRoute(HERO_PLAN_ID, 'live', null, true)))] : []),
  ];
  return Object.freeze([
    Object.freeze({
      id: 'P1', payKey: 'pay.perTask', pay: t('pay.perTask'), titleKey: 'home.hero.p1.title', modeKey: 'home.hero.p1.mode', title: t('home.hero.p1.title'), text: t('home.hero.p1.mode'),
      facts: Object.freeze(proven ? [t('home.hero.proof')] : []), live: proven, simulated: false, links: Object.freeze(p1Links),
    }),
    Object.freeze({
      id: 'P4', payKey: 'pay.continuous', pay: t('pay.continuous'), titleKey: 'home.hero.p4.title', modeKey: 'home.hero.p4.mode', title: t('home.hero.p4.title'), text: t('home.hero.p4.mode'),
      ...(simulated ? { badge: t('home.hero.p4.badge') } : {}),
      facts: Object.freeze([...(simulated ? [] : [t('home.hero.p4.proof')]), t('home.hero.p4.facts', counts)]), live: !simulated, simulated,
      links: Object.freeze([
        button('plan', 'home.hero.p4.plan', P4_PLAN_HREF),
        button('see3d', 'home.hero.p4.see3d', P4_3D_HREF, true),
        ...(simulated ? [] : [button('proofs', 'home.hero.card.proofs', routeHash(streamPlanRoute('P4', 'live', null, true)))]),
      ]),
    }),
  ]);
}

/** The three steps of the hero, aligned on its animation: lock once, approve → paid, missed deadline → back. */
/**
 * The hero title cut into plain text and its accents (the ways to pay): 'per task' in violet, 'continuously' in
 * green and, when the title says it after them, 'on a signed plan' in blue (plan.css). A title without the first
 * two comes back whole; one without the third keeps its two accents as before.
 * @returns {{ text: string, accent?: 'step'|'second'|'signed' }[]}
 */
export function heroTitleParts(title) {
  const m = /^(.*?)(per task)(.*?)(continuously)(.*)$/i.exec(String(title));
  if (!m) return [{ text: String(title) }];
  const tail = /^(.*?)(on a signed plan)(.*)$/i.exec(m[5]);
  const rest = tail ? [{ text: tail[1] }, { text: tail[2], accent: 'signed' }, { text: tail[3] }] : [{ text: m[5] }];
  return [{ text: m[1] }, { text: m[2], accent: 'step' }, { text: m[3] }, { text: m[4], accent: 'second' }, ...rest]
    .filter((p) => p.text);
}

export const HERO_STEPS = Object.freeze([
  Object.freeze({ key: 'lock', icon: 'lock', titleKey: 'home.hero.step1.title', bodyKey: 'home.hero.step1.body' }),
  Object.freeze({ key: 'paid', icon: 'check', titleKey: 'home.hero.step2.title', bodyKey: 'home.hero.step2.body' }),
  Object.freeze({ key: 'back', icon: 'undo', titleKey: 'home.hero.step3.title', bodyKey: 'home.hero.step3.body' }),
]);

/** Nodes of the hero (viewBox 560×210): top-left corner; the box is NODE_W × NODE_H. */
export const NODE_W = 94;
export const NODE_H = 44;
export const HERO_NODES = Object.freeze({
  dao: { x: 24, y: 30, chain: 'sepolia' },
  verifier: { x: 198, y: 30, chain: 'sepolia' },
  reactive: { x: 424, y: 83, chain: 'lasna' },
  escrow: { x: 198, y: 136, chain: 'sepolia' },
  beneficiary: { x: 24, y: 136, chain: 'sepolia' },
});

const s = (node, act, tone) => Object.freeze({ node, act, tone });

/** Route of each scenario: stops in order (act: a short word, at most 9 characters, shown under the node). */
export const HERO_ROUTES = Object.freeze({
  S1: [s('dao', 'lock', 'hold'), s('verifier', 'proof', 'ok'), s('reactive', 'decide', 'lasna'), s('escrow', 'release', 'ok'), s('beneficiary', 'paid', 'ok')],
  S2: [s('dao', 'lock', 'hold'), s('escrow', 'locked', 'hold'), s('reactive', 'CRON', 'lasna'), s('escrow', 'refund', 'refund'), s('dao', 'refunded', 'refund')],
  S3: [s('dao', 'lock', 'hold'), s('escrow', 'locked', 'hold'), s('verifier', 'forged ✕', 'reject')],
  S4: [s('dao', 'lock', 'hold'), s('escrow', 'locked', 'hold'), s('dao', 'extend', 'hold'), s('escrow', 'new date', 'hold'), s('reactive', 'not due', 'lasna')],
  S5: [s('dao', 'lock', 'hold'), s('escrow', 'expired', 'hold'), s('dao', 'refund()', 'refund'), s('escrow', 'refund', 'refund'), s('dao', 'refunded', 'refund')],
  E1: [s('dao', 'lock', 'hold'), s('verifier', 'proof', 'ok'), s('reactive', 'down ✕', 'reject'), s('escrow', 'fallback', 'ok'), s('beneficiary', 'paid', 'ok')],
  E2: [s('dao', 'lock', 'hold'), s('verifier', 'proof', 'ok'), s('reactive', 'race won', 'lasna'), s('escrow', 'release', 'ok'), s('beneficiary', 'paid', 'ok')],
  E3: [s('dao', 'lock', 'hold'), s('escrow', 'locked', 'hold'), s('dao', 'extend', 'hold'), s('verifier', 'proof', 'ok'), s('reactive', 'decide', 'lasna'), s('escrow', 'release', 'ok'), s('beneficiary', 'paid', 'ok')],
  E4: [s('dao', 'lock', 'hold'), s('escrow', 'locked', 'hold'), s('reactive', 'dry ✕', 'reject'), s('reactive', 'top-up', 'lasna'), s('escrow', 'refund', 'refund'), s('dao', 'refunded', 'refund')],
  E5: [s('dao', '25 locks', 'hold'), s('escrow', 'expire', 'hold'), s('reactive', '3 ticks', 'lasna'), s('escrow', 'refund', 'refund'), s('dao', '25 back', 'refund')],
  E6: [s('dao', 'lock', 'hold'), s('verifier', 'forged ✕', 'reject'), s('verifier', 'valid', 'ok'), s('reactive', 'decide', 'lasna'), s('escrow', 'release', 'ok'), s('beneficiary', 'paid', 'ok')],
});

/** E5: several tokens (25 escrows); the others: one. */
export const HERO_TOKENS = Object.freeze({ E5: 3 });

const center = (id) => ({ x: HERO_NODES[id].x + NODE_W / 2, y: HERO_NODES[id].y + NODE_H / 2 });

// Leg from a to b: a gentle curve; the way back (b → a) bends to the other side, so both lanes stay visible.
function leg(a, b) {
  const p = center(a);
  const q = center(b);
  const [lo, hi] = a < b ? [p, q] : [q, p];
  const dx = hi.x - lo.x;
  const dy = hi.y - lo.y;
  const len = Math.hypot(dx, dy) || 1;
  const side = a < b ? 1 : -1;
  const c = { x: (p.x + q.x) / 2 + (-dy / len) * 14 * side, y: (p.y + q.y) / 2 + (dx / len) * 14 * side };
  let length = 0;
  let prev = p;
  for (let i = 1; i <= 16; i += 1) {
    const t = i / 16;
    const pt = { x: (1 - t) ** 2 * p.x + 2 * (1 - t) * t * c.x + t ** 2 * q.x, y: (1 - t) ** 2 * p.y + 2 * (1 - t) * t * c.y + t ** 2 * q.y };
    length += Math.hypot(pt.x - prev.x, pt.y - prev.y);
    prev = pt;
  }
  return { d: ` Q ${c.x.toFixed(1)} ${c.y.toFixed(1)} ${q.x.toFixed(1)} ${q.y.toFixed(1)}`, length };
}

const LEG_S = 1.1; // seconds per leg (and per pause on the same node)
const HOLD_S = 1.8; // pause on the last node before the loop starts again

/**
 * Plan of a route: SVG path, cycle length, arrival time of each stop (share of the cycle), the token's keyPoints /
 * keyTimes along the path, and what each node shows (its acts, numbered, and its arrivals).
 */
export function heroPlan(id) {
  const stops = HERO_ROUTES[id] ?? HERO_ROUTES.S1;
  const first = center(stops[0].node);
  let d = `M ${first.x} ${first.y}`;
  const lengths = [0];
  for (let i = 1; i < stops.length; i += 1) {
    if (stops[i].node === stops[i - 1].node) { lengths.push(lengths.at(-1)); continue; }
    const l = leg(stops[i - 1].node, stops[i].node);
    d += l.d;
    lengths.push(lengths.at(-1) + l.length);
  }
  const total = lengths.at(-1) || 1;
  const cycle = (stops.length - 1) * LEG_S + HOLD_S;
  const at = stops.map((_, i) => (i * LEG_S) / cycle);
  const keyTimes = [...at, 1];
  const keyPoints = [...lengths.map((l) => l / total), 1];
  const nodes = {};
  stops.forEach((st, i) => {
    const n = (nodes[st.node] ??= { acts: [], arrivals: [] });
    n.acts.push({ text: `${i + 1} · ${st.act}`, at: at[i] });
    n.arrivals.push({ at: at[i], tone: st.tone, last: i === stops.length - 1 });
  });
  return Object.freeze({
    id: HERO_ROUTES[id] ? id : 'S1', d, cycle, at, nodes,
    keyTimes: keyTimes.map((x) => x.toFixed(4)).join(';'),
    keyPoints: keyPoints.map((x) => x.toFixed(4)).join(';'),
    tokens: HERO_TOKENS[id] ?? 1,
    endTone: stops.at(-1).tone,
  });
}

/**
 * Opacity of a node's glow over one cycle, sampled: lights up when the token arrives (`at`) and fades within 18 % of
 * the cycle; the last stop keeps its glow until the loop starts again.
 */
export function glowValues(at, holdToEnd = false, samples = 40) {
  const keyTimes = [];
  const values = [];
  for (let i = 0; i <= samples; i += 1) {
    const time = i / samples;
    const since = time - at;
    let v = 0;
    if (since >= 0) v = since < 0.03 ? (since / 0.03) * 0.9 : holdToEnd ? (time >= 0.985 ? 0 : 0.9) : since < 0.18 ? 0.9 * (1 - (since - 0.03) / 0.15) : 0;
    keyTimes.push(time.toFixed(3));
    values.push(v.toFixed(2));
  }
  return { keyTimes: keyTimes.join(';'), values: values.join(';') };
}

/**
 * Discrete opacity of the act shown under a node: act i shows from its arrival until the next arrival at that node
 * (the first act shows dimmed before its arrival, so a node is never blank).
 */
export function actWindow(acts, i) {
  const start = acts[i].at;
  const end = i + 1 < acts.length ? acts[i + 1].at : 1;
  const times = [0];
  const values = [i === 0 ? 0.45 : 0];
  if (start > 0) { times.push(start); values.push(1); } else values[0] = 1;
  if (end < 1) { times.push(end); values.push(0); }
  return { keyTimes: times.map((x) => x.toFixed(4)).join(';'), values: values.join(';') };
}
