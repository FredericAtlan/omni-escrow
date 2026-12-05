// 'What if…?' of the home page: a compact list grouped as 'Single job', 'Your money is safe' and 'It keeps running'
// (logic/scenarios.js whatIfGroups), and one detail panel for the selected scenario (title, story, the animated loop
// and the actions, each once). Pure module (node --test): no JSX, no DOM.
import { t } from '../copy/en.js';
import { hasLiveRun } from './live-scenarios.js';
import { routeHash, scenarioRoute } from './routes.js';
import { cardCopy, scenarioById, whatIfGroups } from './scenarios.js';
import { walletScriptFor } from './wallet-scripts.js';
import { isNegativeProof } from './jury-path.js';
import { signedRunMenuEntry } from './project-table.js';

/**
 * List model: groups of compact rows { id, title, outcome, simulated, negative }. `negative`: a negative proof
 * (logic/jury-path.js isNegativeProof), badged as such. A row has no action of its own; `simulated`
 * is true only for a scenario without testnet association (the 'Simulated' badge).
 */
export function whatIfModel(scenarios, liveScenarios, groups = whatIfGroups) {
  const byId = new Map((scenarios ?? []).map((s) => [s.id, s]));
  return Object.freeze({
    groups: Object.freeze(groups.map((g) => Object.freeze({
      key: g.key,
      title: t(`whatIf.group.${g.key}`),
      note: t(`whatIf.group.${g.key}.note`),
      rows: Object.freeze(g.ids.map((id) => byId.get(id)).filter(Boolean).map((s) => {
        const copy = cardCopy(s);
        return Object.freeze({ id: s.id, title: copy.name, outcome: copy.outcome, simulated: !hasLiveRun(s.id, liveScenarios), negative: isNegativeProof(s) });
      })),
    }))),
  });
}

/**
 * The recorded cases of the signed plan (A · Slight delay, B · Very late), listed after the scenario groups: one entry
 * per recorded run (recordedSignedRuns, logic/project-table.js), { key, title, where, refunded, href }. They are not
 * scenarios of the catalog: no panel and no loop, the entry opens the tracking page of the recorded run. The texts are
 * those of the 'Check the proofs' menu of the signed-plan card (copy keys signed.home.run.*).
 */
export function signedCaseRows(runs) {
  return Object.freeze((runs ?? []).map((run) => {
    const entry = signedRunMenuEntry(run);
    return Object.freeze({ key: entry.key, title: entry.label, where: entry.where, refunded: entry.refunded, href: entry.href });
  }));
}

/** Ids of the list, in display order. */
export function rowIds(model) {
  return (model?.groups ?? []).flatMap((g) => g.rows.map((r) => r.id));
}

/** Next scenario of the list (stays on the last one); the first one when `id` is unknown. */
export function selectNext(model, id) {
  const ids = rowIds(model);
  const i = ids.indexOf(id);
  return ids.length === 0 ? null : i < 0 ? ids[0] : ids[Math.min(ids.length - 1, i + 1)];
}

/** Previous scenario of the list (stays on the first one); the first one when `id` is unknown. */
export function selectPrev(model, id) {
  const ids = rowIds(model);
  const i = ids.indexOf(id);
  return ids.length === 0 ? null : i < 0 ? ids[0] : ids[Math.max(0, i - 1)];
}

/** Route opened by Enter on a row: the scenario screen, in the mode chosen by the visitor (none = its Real run when it ran on testnet, else Simulate: App.jsx). */
export function openRouteFor(id, mode) {
  return routeHash(scenarioRoute(id, mode));
}

/**
 * Detail panel of a scenario: title, story (two lines), the loop to draw (scenario id), and the actions, each once,
 * the proof first: 'Real run, with proofs' (primary, only when it ran on testnet), 'Simulation' (discreet), then 'Test
 * with your wallet' (when the scenario has a wallet script; primary only when there is no real run).
 */
export function panelFor(id, liveScenarios = null) {
  const scenario = scenarioById(id);
  if (!scenario) return null;
  const copy = cardCopy(scenario);
  const actions = [];
  const run = scenario.live && hasLiveRun(id, liveScenarios);
  if (run) actions.push(Object.freeze({ kind: 'run', label: t('whatIf.action.run'), hint: t('whatIf.action.run.hint'), href: openRouteFor(id, 'live'), mode: 'live', primary: true }));
  actions.push(Object.freeze({ kind: 'sim', label: t('whatIf.action.sim'), hint: t('whatIf.action.sim.hint'), href: openRouteFor(id, 'simulate'), mode: 'simulate', primary: false }));
  if (walletScriptFor(scenario)) actions.push(Object.freeze({ kind: 'wallet', label: t('whatIf.action.wallet'), hint: t('whatIf.action.wallet.hint'), href: openRouteFor(id, 'wallet'), mode: 'wallet', primary: !run }));
  return Object.freeze({
    id, title: copy.name, story: copy.story, outcome: copy.outcome, loop: id, actions: Object.freeze(actions),
  });
}

/** Keyboard of the list: ↑ ↓ choose a scenario, Enter opens it. */
export function whatIfKey(model, id, key) {
  if (key === 'ArrowDown') return { type: 'select', id: selectNext(model, id) };
  if (key === 'ArrowUp') return { type: 'select', id: selectPrev(model, id) };
  if (key === 'Enter' && id) return { type: 'open', id, href: openRouteFor(id) };
  return null;
}
