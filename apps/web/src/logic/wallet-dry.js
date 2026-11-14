// E4 in 'Your wallet' mode, on the dedicated dry stack (logic/stacks.js): the stack's Reactive contract has no lREACT
// left, so its CRON is stalled and an expired escrow is not refunded. The visitor checks it is dry, locks an escrow,
// sees the deadline pass with no refund, gets a little lREACT from the Reactive faucet (Sepolia ETH sent to the faucet
// contract, lREACT received on Lasna), switches to Lasna and tops the contract up (depositTo on the system contract):
// the CRON catches up and refunds. The visitor only pays the debt plus a margin of one tick and the reactions around it,
// so what is left after the refund is less than one tick: the contract is dry again for the next visitor.
// Pure module (node --test): the network constants come from config/reactive-lasna.json, passed by the caller.
import { encodeAddress } from './wallet.js';

export const LASNA_SELECTORS = Object.freeze({
  'request(address)': '27c78c42',
  'depositTo(address)': 'b760faf9',
  'debts(address)': '2ecd4e7d',
  'reserves(address)': 'd66bd524',
});
/**
 * Margin added to the debt by the visitor's top-up (0.09 lREACT): one CRON tick (about 0.067) plus the reactions around
 * it (the re-announcement of the escrow, the refund's follow-up), so the contract is funded right after the top-up and
 * the refund goes through; what is left afterwards is less than one tick, so the contract runs dry again.
 */
export const TOPUP_MARGIN_WEI = 90_000_000_000_000_000n;
/** Smallest faucet request, in wei of Sepolia ETH (0.001 ETH = 0.1 lREACT). */
export const FAUCET_STEP_WEI = 1_000_000_000_000_000n;

const one = (sig) => (address) => `0x${LASNA_SELECTORS[sig]}${encodeAddress(address)}`;
export const lasnaCalls = Object.freeze({
  request: one('request(address)'),
  depositTo: one('depositTo(address)'),
  debts: one('debts(address)'),
  reserves: one('reserves(address)'),
});

export const toHex = (n) => `0x${BigInt(n).toString(16)}`;

/** JSON-RPC request to a public endpoint (Lasna), through fetch: the visitor's wallet stays on Sepolia for reads. */
export async function rpc(url, method, params, fetchFn = fetch) {
  const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message ?? 'RPC error');
  return body.result;
}

/**
 * Funding of a Reactive contract on Lasna: its debt and reserve at the system contract, and its own balance (which
 * also pays). 'dry' when it owes something or cannot pay one more CRON tick; 'funded' otherwise.
 */
export function dryStatus({ debt, reserve, balance, tickCost }) {
  const dry = debt > 0n || reserve + balance < tickCost;
  return Object.freeze({ status: dry ? 'dry' : 'funded', debt, reserve, balance });
}

/** Reads the funding of `reactive` on Lasna (three reads) and returns dryStatus. */
export async function readDryStatus(cfg, reactive, fetchFn = fetch) {
  const call = (data) => rpc(cfg.rpcUrl, 'eth_call', [{ to: cfg.systemContract, data }, 'latest'], fetchFn);
  const [debt, reserve, balance] = await Promise.all([
    call(lasnaCalls.debts(reactive)), call(lasnaCalls.reserves(reactive)), rpc(cfg.rpcUrl, 'eth_getBalance', [reactive, 'latest'], fetchFn),
  ]);
  return dryStatus({ debt: BigInt(debt), reserve: BigInt(reserve), balance: BigInt(balance), tickCost: BigInt(cfg.tickCostWei) });
}

/** lREACT the visitor sends with depositTo: the debt plus the margin (at least the margin). */
export function topUpAmount(debt) {
  return (debt > 0n ? debt : 0n) + TOPUP_MARGIN_WEI;
}

/** Sepolia ETH to send to the faucet for `needWei` lREACT, rounded up to FAUCET_STEP_WEI (0 when already enough). */
export function faucetValue(needWei, haveWei, lreactPerEth) {
  const missing = needWei - haveWei;
  if (missing <= 0n) return 0n;
  const eth = (missing + BigInt(lreactPerEth) - 1n) / BigInt(lreactPerEth);
  return ((eth + FAUCET_STEP_WEI - 1n) / FAUCET_STEP_WEI) * FAUCET_STEP_WEI;
}

/** wallet_addEthereumChain parameters of Lasna (when the wallet does not know it yet). */
export function lasnaChainParams(cfg) {
  return [{
    chainId: toHex(cfg.chainId), chainName: cfg.chainName, rpcUrls: [cfg.rpcUrl], blockExplorerUrls: [cfg.explorer],
    nativeCurrency: { ...cfg.currency },
  }];
}
