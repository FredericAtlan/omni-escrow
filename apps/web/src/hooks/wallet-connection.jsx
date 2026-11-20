// Wallet connection of the whole app (one state for every page): installed wallets (EIP-6963), the chosen one, the
// account shared with the page, the network (Ethereum Sepolia or not) and the balances of that account. The top bar
// button (components/WalletButton.jsx) and the 'Your wallet' mode of the scenario screen (hooks/useWalletRun.js)
// read the same state, so a visitor connected once stays connected from page to page.
// Disconnect is a local forget: a page cannot revoke the wallet's permission, the wallet itself does that.
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { calls, decodeUint, SEPOLIA_CHAIN_HEX } from '../logic/wallet.js';
import { discoverWallets, pickAccount } from '../logic/wallet-discovery.js';
// Public addresses of the live deployment (v2 or v3): read from the deployment records, never written in the code.
import { DEPLOYMENTS } from './stack-contracts.js';

const ESCROW = DEPLOYMENTS.main.daoEscrow;
const USDC = DEPLOYMENTS.main.usdc;
const NO_BALANCES = Object.freeze({ eth: null, usdc: null, allowance: null });

const WalletContext = createContext(null);

export function WalletProvider({ children }) {
  // Installed wallets, null while discovering; the chosen one signs and sends.
  const [wallets, setWallets] = useState(null);
  const [chosen, setChosen] = useState(null);
  const provider = chosen?.provider ?? null;
  const [account, setAccount] = useState(null);
  const [chainOk, setChainOk] = useState(false);
  const [balances, setBalances] = useState(NO_BALANCES);
  // DAOEscrow whose USDC allowance is read: the main one, or the dedicated stack of the scenario played (E1, E4).
  const [spender, setSpender] = useState(ESCROW);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    let alive = true;
    discoverWallets().then((list) => {
      if (!alive) return;
      setWallets(list);
      if (list.length === 1) setChosen(list[0]);
    });
    return () => { alive = false; };
  }, []);

  const readCall = useCallback((to, data) => provider.request({ method: 'eth_call', params: [{ to, data }, 'latest'] }), [provider]);

  /** Network and balances of the account (Sepolia ETH, test USDC, USDC allowance for the DAOEscrow played). */
  const refresh = useCallback(async (who = account) => {
    if (!provider || !who) return;
    const chain = await provider.request({ method: 'eth_chainId' });
    const ok = String(chain).toLowerCase() === SEPOLIA_CHAIN_HEX;
    setChainOk(ok);
    if (!ok) return;
    const [eth, usdc, allowance] = await Promise.all([
      provider.request({ method: 'eth_getBalance', params: [who, 'latest'] }),
      readCall(USDC, calls.balanceOf(who)),
      readCall(USDC, calls.allowance(who, spender)),
    ]);
    setBalances({ eth: BigInt(eth), usdc: decodeUint(usdc), allowance: decodeUint(allowance) });
  }, [account, provider, readCall, spender]);

  useEffect(() => {
    if (!provider) return undefined;
    const onAccounts = (list) => { setAccount(list?.[0] ?? null); setBalances(NO_BALANCES); };
    const onChain = () => { refresh().catch(() => {}); };
    provider.on?.('accountsChanged', onAccounts);
    provider.on?.('chainChanged', onChain);
    return () => {
      provider.removeListener?.('accountsChanged', onAccounts);
      provider.removeListener?.('chainChanged', onChain);
    };
  }, [refresh, provider]);

  useEffect(() => { if (account) refresh(account).catch((e) => setError(e?.message ?? String(e))); }, [account, refresh]);

  const guarded = useCallback(async (fn) => {
    setError(null);
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  // Connect and 'Switch account' both open the wallet's account picker, so the visitor sees which account is shared.
  const connect = useCallback((target = chosen) => guarded(async () => {
    if (!target) return;
    if (target !== chosen) setChosen(target);
    setAccount(await pickAccount(target.provider));
  }), [chosen, guarded]);
  const switchChain = useCallback(() => guarded(async () => {
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: SEPOLIA_CHAIN_HEX }] });
    await refresh();
  }), [guarded, provider, refresh]);
  /** Picks another installed wallet: the account is asked again. */
  const chooseWallet = useCallback((w) => {
    setChosen(w);
    setAccount(null);
    setBalances(NO_BALANCES);
    setError(null);
  }, []);
  /** Local forget: back to 'Connect your wallet' (the wallet keeps its own permission until revoked there). */
  const disconnect = useCallback(() => {
    setAccount(null);
    setBalances(NO_BALANCES);
    setChainOk(false);
    setError(null);
    if (wallets && wallets.length > 1) setChosen(null);
  }, [wallets]);

  const value = useMemo(() => ({
    wallets, chosen, provider, account, chainOk, balances, busy, error,
    readCall, refresh, connect, switchChain, chooseWallet, disconnect, setError, spender, setSpender,
  }), [wallets, chosen, provider, account, chainOk, balances, busy, error, readCall, refresh, connect, switchChain, chooseWallet, disconnect, spender]);
  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}

/** The app's wallet connection (WalletProvider in App.jsx). */
export function useWalletConnection() {
  const value = useContext(WalletContext);
  if (!value) throw new Error('useWalletConnection outside WalletProvider');
  return value;
}
