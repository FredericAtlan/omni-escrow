// Real run of P4 "I buy the kit and hire the trades": pure reading of liveScenarios.P4R (deployments/testnet.json),
// written by scripts/live-p4.sh run by the maintainer. config/live-scenarios.json declares P4 with { title, run: 'P4R' }.
// Without a recorded P4R, P4 stays in Simulate (null here). Proof links come from logic/explorers.js only (a value that
// is not a transaction hash gives no link, never a made-up one). No address is ever returned for display.
import { txUrl } from './explorers.js';
import { reactiveTxOf } from './reactive-tx.js';
import { formatTokenAmount, readToken } from './token-amount.js';
import { t } from '../copy/en.js';

export const P4_PLAN_ID = 'P4';
export const P4_RUN_KEY = 'P4R';
const ADDRESS_ANYWHERE = /0x[0-9a-fA-F]{40}/;

const text = (v) => (typeof v === 'string' && v.trim() && !ADDRESS_ANYWHERE.test(v) ? v.trim() : null);

/** The P4 entry of config/live-scenarios.json ({ title, run: 'P4R' }), or null. */
export function p4ConfigEntry(config) {
  const v = config?.[P4_PLAN_ID];
  return v && typeof v === 'object' && !Array.isArray(v) && v.run === P4_RUN_KEY ? v : null;
}

/** liveScenarios.P4R when declared in the config and recorded with its 8 steps and its streams; null otherwise. */
export function p4RecordOf(deployment, config) {
  if (!p4ConfigEntry(config)) return null;
  const r = deployment?.liveScenarios?.[P4_RUN_KEY];
  if (!r || typeof r !== 'object') return null;
  if (!Array.isArray(r.stages) || r.stages.length !== 8 || !Array.isArray(r.streams) || r.streams.length === 0) return null;
  return r;
}

/** 'real' when P4R is recorded, 'simulate' otherwise. */
export function p4Mode(deployment, config) {
  return p4RecordOf(deployment, config) ? 'real' : 'simulate';
}

/** Proof link of one recorded transaction ({ tx, chain? } or a bare hash; chain defaults to sepolia). */
function proof(kind, entry) {
  const hash = typeof entry === 'string' ? entry : entry?.tx;
  const chain = (typeof entry === 'object' && entry?.chain) || 'sepolia';
  const url = txUrl(chain, hash);
  return url ? Object.freeze({ kind, label: t(`plan.P4.proof.${kind}`, {}) || kind, url }) : null;
}

const KINDS = new Set(['opened', 'checked-in', 'paused', 'stopped', 'accepted', 'lock', 'approval', 'release',
  'pauseForAbsence', 'settleRetention', 'purchase']);
const kindOf = (k) => (KINDS.has(k) ? k : null);

function stateKey(stage, streams) {
  if (stage.mode === 'task') return stage.outcome === 'REFUNDED' ? 'refunded' : 'done';
  return streams.some((s) => s?.paused?.by === 'reactive') ? 'replaced' : 'done';
}

/**
 * View of the real run for the cockpit and the 3D page: badge 'Real run' (never 'Simulated'), 8 steps with trade,
 * payment mode, amount, state and proof links, the streams (one paused by Reactive for no check-in) and the materials.
 * @returns {null | { mode: 'real', badge: string, note: string, steps: object[], materials: object[] }}
 */
export function p4RealRunView(record, token = readToken()) {
  if (!record) return null;
  const streams = Array.isArray(record.streams) ? record.streams : [];
  const steps = [...record.stages].sort((a, b) => Number(a?.step) - Number(b?.step)).map((st) => {
    const n = Number(st?.step);
    const own = streams.filter((s) => Number(s?.step) === n);
    const proofs = [];
    if (st?.mode === 'task') {
      // The release: the Reactive callback, on the chain logic/reactive-tx.js gives for P4R (Sepolia).
      const reactive = reactiveTxOf(P4_RUN_KEY, st);
      const release = reactive ? { tx: reactive.hash, chain: reactive.chain } : null;
      for (const [k, v] of [['lock', st.lockTx], ['approval', st.submitProofTx], ['release', release]]) {
        const p = proof(k, v);
        if (p) proofs.push(p);
      }
    }
    const streamViews = own.map((s) => {
      const links = [];
      for (const e of Array.isArray(s.events) ? s.events : []) {
        const k = kindOf(e?.kind);
        const p = k && proof(k, e);
        if (p) links.push(p);
      }
      // A Reactive callback that is also a stream event (the pause for absence) is one transaction: one link, named
      // after the callback, at the place of the event.
      for (const c of Array.isArray(s.callbacks) ? s.callbacks : []) {
        const k = kindOf(c?.kind);
        const p = k && proof(k, c);
        if (!p) continue;
        const same = links.findIndex((l) => l.url === p.url);
        if (same >= 0) links[same] = p;
        else links.push(p);
      }
      return Object.freeze({
        label: text(s.beneficiaryLabel) ?? text(s.role),
        paid: formatTokenAmount(s.paidToArtisan ?? '0', token),
        pausedText: s?.paused?.by === 'reactive' && s?.paused?.reason === 'no-check-in' ? t('plan.P4.state.paused') : null,
        stopped: Boolean(s.stoppedTx),
        proofs: Object.freeze(links),
      });
    });
    return Object.freeze({
      id: `step-${n}`,
      n,
      label: text(st?.stage),
      trade: text(st?.trade),
      modeLabel: st?.mode === 'task' ? t('plan.P4.real.byTask') : t('plan.P4.real.byDay'),
      amountLabel: formatTokenAmount(st?.amount ?? '0', token),
      stateText: t(`plan.P4.real.state.${stateKey(st, own)}`),
      proofs: Object.freeze(proofs),
      streams: Object.freeze(streamViews),
    });
  });
  const materials = (Array.isArray(record.purchases) ? record.purchases : []).map((p, i) => Object.freeze({
    id: `m-${i}`,
    label: text(p?.label),
    amountLabel: formatTokenAmount(p?.amount ?? '0', token),
    step: Number(p?.beforeStep),
    proof: proof('purchase', p),
  }));
  return Object.freeze({
    mode: 'real',
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(record.date ?? '')) ? record.date : null,
    badge: t('plan.P4.real.badge'),
    note: t('plan.P4.real.note'),
    steps: Object.freeze(steps),
    materials: Object.freeze(materials),
  });
}
