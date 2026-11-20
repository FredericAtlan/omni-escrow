// Addresses of a recorded real run, for the audit of its proofs: the contracts it used and the wallets that played the
// homeowner and the trades, each with its explorer link. Everything is read from the deployment record passed in by the
// caller (deployments/testnet.json): no address is written here. Pure module (node --test).
import { addressUrl, isAddress } from './explorers.js';

const RUN_KEYS = Object.freeze({ P1: 'P1R', P4: 'P4R' });

/** Short form of an address, 0x1234…abcd. */
export function shortAddress(a) {
  return isAddress(a) ? `${a.slice(0, 6)}…${a.slice(-4)}` : '';
}

const same = (a, b) => isAddress(a) && isAddress(b) && a.toLowerCase() === b.toLowerCase();

/**
 * Addresses of the real run of a scenario: [{ group: 'contract'|'wallet', label, address, chain, url }], contracts
 * first. Empty when the scenario has no recorded run. When the record names one wallet per role (wallets.roles), each
 * role is listed under its own name. Older records: a wallet that plays several roles is listed once, with all its
 * roles in its label (on testnet one wallet may play the homeowner and every trade).
 * @param {object} deployment deployments/testnet.json
 * @param {'P1'|'P4'} scenarioId
 */
export function runAddresses(deployment, scenarioId) {
  const run = deployment?.liveScenarios?.[RUN_KEYS[scenarioId]];
  if (!run) return [];
  const out = [];
  const add = (group, label, address, chain) => {
    const url = addressUrl(chain, address);
    if (url) out.push({ group, label, address, chain, url });
  };
  const streams = scenarioId === 'P4' && run.streams?.length ? deployment.streams : null;
  add('contract', 'Budget vault (task escrows)', deployment.daoEscrow, 'sepolia');
  if (streams) add('contract', 'Stream escrow (pay by the second)', streams.streamEscrow, 'sepolia');
  add('contract', 'Proof verifier', deployment.proofVerifier, 'sepolia');
  add('contract', 'Test USDC', deployment.usdc, 'sepolia');
  add('contract', 'Reactive contract (approvals and refunds)', deployment.reactiveContract, 'lasna');
  // The only sender allowed to call the payment and refund functions of the escrows (onlyCallbackSender): read from
  // the record, so that a visitor can match the 'To' field of every payment transaction against it.
  add('contract', 'Reactive callback proxy (sends every payment and refund)', deployment.callbackProxy, 'sepolia');
  if (streams) add('contract', 'Reactive stream relay (pause for absence)', streams.streamReactiveRelay, 'lasna');

  const wallets = run.wallets ?? {};
  // One wallet per role (runs recorded from 18 Nov 2026): each role is listed under its own name, in the order of the
  // record (Homeowner, Who approves, then the trades and the supplier).
  if (wallets.roles && typeof wallets.roles === 'object') {
    for (const [name, address] of Object.entries(wallets.roles)) if (isAddress(address)) add('wallet', name, address, 'sepolia');
    return out;
  }
  const roles = [];
  const role = (address, name) => {
    if (!isAddress(address)) return;
    const hit = roles.find((r) => same(r.address, address));
    if (hit) { if (!hit.names.includes(name)) hit.names.push(name); } else roles.push({ address, names: [name] });
  };
  role(wallets.homeowner, 'Homeowner');
  const trades = [...(wallets.trades ?? []), ...(run.stages ?? []).map((s) => s.beneficiary)].filter(isAddress);
  for (const t of trades) role(t, 'Trades');
  role(wallets.supplier, 'Supplier');
  for (const r of roles) add('wallet', `${r.names.join(', ')} wallet`, r.address, 'sepolia');
  return out;
}
