// Balances of the three wallets of a signed plan (Sepolia ETH and test USDC), read through the connected wallet only:
// the wallet's provider makes the calls, and the token address comes from the public deployment records. Nothing is
// read without a connected wallet on Sepolia; every value stays null until then. Re-read when the plan's addresses
// change, and on refresh().
import { useCallback, useEffect, useMemo, useState } from 'react';
import { decodeUint } from '../logic/wallet.js';
import { balanceOfData } from '../logic/signed-plan-funds.js';
import { useWalletConnection } from './wallet-connection.jsx';
import { contractsFor } from './stack-contracts.js';

const ROLES = Object.freeze(['homeowner', 'trade', 'approver']);
const UNKNOWN = Object.freeze({ usdc: null, eth: null });
const EMPTY = Object.freeze({ homeowner: UNKNOWN, trade: UNKNOWN, approver: UNKNOWN });

/** Reads the balances of each address; a wallet whose read fails keeps unknown values. */
async function readBalances(addresses, { provider, readCall, token }) {
  const entries = await Promise.all(ROLES.map(async (role, index) => {
    const who = addresses[index];
    if (!who) return [role, UNKNOWN];
    try {
      const [eth, usdc] = await Promise.all([
        provider.request({ method: 'eth_getBalance', params: [who, 'latest'] }),
        readCall(token, balanceOfData(who)),
      ]);
      return [role, Object.freeze({ usdc: decodeUint(usdc), eth: BigInt(eth) })];
    } catch {
      return [role, UNKNOWN];
    }
  }));
  return Object.freeze(Object.fromEntries(entries));
}

/**
 * useWalletBalances(plan) -> { balances, refresh, loading }. balances = { homeowner: { usdc, eth }, trade, approver },
 * each value a bigint or null. Valid addresses only: a missing or invalid address stays unknown.
 */
export function useWalletBalances(plan) {
  const { provider, readCall, chainOk } = useWalletConnection();
  const addresses = useMemo(() => ROLES.map((role) => (plan?.[role] ?? '')), [plan]);
  const key = addresses.join('|');
  const token = contractsFor(null).usdc;
  const [balances, setBalances] = useState(EMPTY);
  const [loading, setLoading] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    if (!provider || !chainOk) {
      setBalances(EMPTY);
      return undefined;
    }
    let alive = true;
    setLoading(true);
    readBalances(key.split('|').map((a) => (/^0x[0-9a-fA-F]{40}$/.test(a) ? a : '')), { provider, readCall, token })
      .then((next) => { if (alive) setBalances(next); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [key, provider, readCall, chainOk, token, tick]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);
  return { balances, refresh, loading };
}
