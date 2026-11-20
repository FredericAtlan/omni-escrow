// Real run of the pool project for the 3D page: pure module (no three, no DOM), importable by node --test.
// Every value comes from the public records: the escrows of plan P1 (config/live-scenarios.json, P1.escrowIds, in play
// order) and the facts of each escrow as recorded in deployments/testnet.json (liveScenarios.P1R.stages). No hash, no
// address and no amount is written here: a hash missing from the record gives a missing proof link, never a made-up
// one. Explorer links come from logic/explorers.js, amounts from logic/token-amount.js.
import { recordedRegistryOf } from '../data/recorded-registry.js';
// The recorded runs P1R and P4R, read on the deployment they were made on (v2 archive once v3 is live, phase 2).
const P1_REGISTRY = recordedRegistryOf('P1');
const P4_REGISTRY = recordedRegistryOf('P4');
import LIVE_SCENARIOS from '../../../../config/live-scenarios.json' with { type: 'json' };
import { isTxHash, txUrl } from '../logic/explorers.js';
import { escrowIdsFor, tryNormalizeEscrowId } from '../logic/live-scenarios.js';
import { formatTokenAmount, readToken } from '../logic/token-amount.js';
import { p4RealRunView, p4RecordOf } from '../logic/p4-real-run.js';
import { p4StateAt } from '../logic/p4-replay.js';
import { SIMULATED_LABEL } from '../logic/stream-scenarios.js';
import { runAddresses } from '../logic/run-addresses.js';
import { runAudit } from '../logic/run-audit.js';
import { reactiveTxOf } from '../logic/reactive-tx.js';

/** Plan of the 3D page and the recorded run that holds its escrows. */
export const POOL_PLAN_ID = 'P1';
export const POOL_RUN_KEY = 'P1R';

const OUTCOMES = new Set(['LOCKED', 'VERIFIED', 'RELEASED', 'REFUNDED']);
const RAW = /^\d+$/;

const text = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const hashOf = (v) => {
  const h = typeof v === 'string' ? v : v?.hash;
  return isTxHash(h) ? h : null;
};
const rawOf = (v) => {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return String(v);
  return typeof v === 'string' && RAW.test(v.trim()) ? v.trim() : null;
};

/**
 * Amount in base units → fixed number of decimals ('1000000' → '1.00' for a 6-decimal token), rounded half up.
 * BigInt arithmetic, no float. null when the amount or the token is unknown.
 */
export function fixedAmount(raw, token = readToken(), places = 2) {
  const r = typeof raw === 'bigint' ? (raw >= 0n ? raw : null) : rawOf(raw) === null ? null : BigInt(rawOf(raw));
  if (r === null || !token) return null;
  const d = BigInt(token.decimals);
  const p = BigInt(places);
  const scaled = d >= p ? (r + (10n ** (d - p)) / 2n) / 10n ** (d - p) : r * 10n ** (p - d);
  if (places === 0) return scaled.toString();
  const s = scaled.toString().padStart(places + 1, '0');
  return `${s.slice(0, -places)}.${s.slice(-places)}`;
}

/** Who refunded a REFUNDED escrow: as recorded, 'owner' with a manual refund transaction, else null (unknown: plain 'Refunded'). */
function refundedByOf(stage, outcome) {
  if (outcome !== 'REFUNDED') return null;
  const recorded = text(stage.refundedBy);
  if (recorded) return recorded;
  return hashOf(stage.refundTx) ? 'owner' : null;
}

/**
 * Steps of the pool project's real run, in the order of scenarios.P1.escrowIds, with the facts of
 * deployments.liveScenarios.P1R. An escrow of the plan without a recorded stage is left out (nothing is invented).
 * @returns {Array<{ id: number, title: string|null, trade: string|null, amount: string, amountRaw: string|null,
 *   outcome: string|null, replaces: number|null, refundedBy: string|null,
 *   proofs: { lock?: string, approval?: string, callback?: string },
 *   hashes: { lock?: string, approval?: string, callback?: string } }>}
 */
export function buildPoolRun({ deployments = P1_REGISTRY, scenarios = LIVE_SCENARIOS, token = readToken() } = {}) {
  const ids = escrowIdsFor(POOL_PLAN_ID, scenarios) ?? [];
  const stages = deployments?.liveScenarios?.[POOL_RUN_KEY]?.stages;
  const byId = new Map();
  for (const s of Array.isArray(stages) ? stages : []) {
    const id = tryNormalizeEscrowId(s?.escrowId);
    if (id !== null && !byId.has(id)) byId.set(id, s);
  }
  const steps = [];
  for (const id of ids) {
    const stage = byId.get(id);
    if (!stage) continue;
    const outcome = OUTCOMES.has(stage.outcome) ? stage.outcome : null;
    const amountRaw = rawOf(stage.amount);
    const replaces = stage.replaces === undefined || stage.replaces === null ? null : tryNormalizeEscrowId(stage.replaces);
    const hashes = {};
    const proofs = {};
    const add = (key, chain, value) => {
      const hash = hashOf(value);
      const url = hash ? txUrl(chain, hash) : null;
      if (url) {
        hashes[key] = hash;
        proofs[key] = url;
      }
    };
    add('lock', 'sepolia', stage.lockTx);
    add('approval', 'sepolia', stage.submitProofTx);
    // The Reactive decision of the stage, on the chain logic/reactive-tx.js gives for this run (Lasna for P1R).
    const reactive = reactiveTxOf(POOL_RUN_KEY, stage);
    if (reactive) add('callback', reactive.chain, reactive.hash);
    steps.push(Object.freeze({
      id: Number(id),
      title: text(stage.stage),
      trade: text(stage.trade),
      amount: formatTokenAmount(amountRaw ?? stage.amount, token),
      amountRaw,
      outcome,
      replaces: replaces === null ? null : Number(replaces),
      refundedBy: refundedByOf(stage, outcome),
      proofs: Object.freeze(proofs),
      hashes: Object.freeze(hashes),
    }));
  }
  return Object.freeze(steps);
}

/** Recorded budget of the run, in base units (string), or null. */
export function poolBudgetRaw(deployments = P1_REGISTRY) {
  return rawOf(deployments?.liveScenarios?.[POOL_RUN_KEY]?.budget);
}

/**
 * Totals of the run, with two decimals: paid to the trades (RELEASED escrows) and refunded then locked again (REFUNDED
 * escrows that another escrow of the run replaces).
 */
export function poolTotals(steps, token = readToken()) {
  const list = Array.isArray(steps) ? steps : [];
  const sum = (pick) => list.filter(pick).reduce((acc, s) => acc + (s.amountRaw ? BigInt(s.amountRaw) : 0n), 0n);
  const replaced = new Set(list.map((s) => s.replaces).filter((id) => id !== null && id !== undefined));
  return Object.freeze({
    paidToTrades: fixedAmount(sum((s) => s.outcome === 'RELEASED'), token),
    refundedThenRelocked: fixedAmount(sum((s) => s.outcome === 'REFUNDED' && replaced.has(s.id)), token),
  });
}

/** '#180–#185' (or with another separator) from the ids of the steps; '' without steps. */
export function idRange(steps, separator = '–') {
  const ids = (Array.isArray(steps) ? steps : []).map((s) => s.id).filter(Number.isSafeInteger);
  if (ids.length === 0) return '';
  const lo = Math.min(...ids);
  const hi = Math.max(...ids);
  return lo === hi ? `#${lo}` : `#${lo}${separator}#${hi}`;
}

/**
 * Data of scenario P4 for the 3D page: the recorded run (liveScenarios.P4R, declared by config/live-scenarios.json)
 * when it exists — then `simulated` is false and `marker` is null, so the 'Simulated' mention is removed — otherwise
 * the simulated data stay in use (`simulated: true`, `view: null`). Proof links come from logic/explorers.js.
 * @returns {{ simulated: boolean, marker: string|null, view: object|null }}
 */
export function buildP4Run({ deployments = P4_REGISTRY, scenarios = LIVE_SCENARIOS, token = readToken() } = {}) {
  const record = p4RecordOf(deployments, scenarios);
  const view = p4RealRunView(record, token);
  // Contracts of the run (one escrow per task, one stream per trade paid continuously) with their transactions.
  const contracts = record ? p4StateAt(record, Infinity).rows : Object.freeze([]);
  return Object.freeze(view
    ? { simulated: false, marker: null, view, contracts }
    : { simulated: true, marker: SIMULATED_LABEL, view: null, contracts });
}

/** P4 as the 3D page reads it from the public records. */
export const p4Run = buildP4Run();

/** The run of the 3D page, read from the public records. */
export const poolRun = buildPoolRun();

/** Same as poolRun, as a function (fresh read of the same records). */
export function getPoolRun() {
  return poolRun;
}

/** Contracts and wallets of the real run of a scenario (P1, or P4 once recorded), for the audit of its proofs. */
export const addressesOf = (scenarioId) => runAddresses(recordedRegistryOf(scenarioId), scenarioId);

/** Audit of the real run of a scenario (who's who, step by step links, how to check, JSON), or null. */
export const auditOf = (scenarioId) => runAudit(recordedRegistryOf(scenarioId), scenarioId);

const RUN_KEY_OF = Object.freeze({ P1: POOL_RUN_KEY, P4: 'P4R' });

/**
 * Who signs the approvals of a recorded run, read from its wallets (the rule of plan-view.js p1Lead and
 * logic/run-audit.js): Who approves when the run has its own approver wallet, apart from the homeowner's; else the
 * homeowner. name: subject of a sentence; phone: the role on the approval phone; note: one line for the trade's phone.
 * @param {'P1'|'P4'} scenarioId
 */
export function approverOfRun(scenarioId, deployments = recordedRegistryOf(scenarioId)) {
  const w = deployments?.liveScenarios?.[RUN_KEY_OF[scenarioId]]?.wallets;
  const home = String(w?.homeowner ?? '').toLowerCase();
  const apart = typeof w?.approver === 'string' && w.approver.toLowerCase() !== home;
  return Object.freeze(apart
    ? { apart: true, name: 'Who approves', phone: 'Who approves', note: 'Who approves: the site inspector, a wallet apart from the homeowner.' }
    : { apart: false, name: 'The homeowner', phone: 'homeowner', note: 'Who approves: the homeowner.' });
}
