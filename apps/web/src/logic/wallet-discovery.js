// Browser wallets of the page (EIP-6963): each installed extension announces itself with its name, so the visitor
// picks the wallet they mean instead of whichever extension took window.ethereum. Pure module: the window is injected.

/**
 * Collects the wallets that answer eip6963:requestProvider within `waitMs`, unique by uuid, in announce order.
 * Falls back to window.ethereum (name 'Browser wallet') when none announces itself.
 * @returns {Promise<Array<{ id: string, name: string, icon: string|null, provider: object }>>}
 */
export function discoverWallets(env = typeof window === 'undefined' ? undefined : window, { waitMs = 400 } = {}) {
  if (!env || typeof env.addEventListener !== 'function') return Promise.resolve([]);
  const found = new Map();
  const onAnnounce = (event) => {
    const { info, provider } = event?.detail ?? {};
    if (!info?.uuid || !provider || typeof provider.request !== 'function' || found.has(info.uuid)) return;
    const icon = typeof info.icon === 'string' && info.icon.startsWith('data:image/') ? info.icon : null;
    found.set(info.uuid, { id: info.uuid, name: String(info.name || 'Wallet'), icon, provider });
  };
  env.addEventListener('eip6963:announceProvider', onAnnounce);
  env.dispatchEvent(new env.Event('eip6963:requestProvider'));
  return new Promise((resolve) => {
    setTimeout(() => {
      env.removeEventListener('eip6963:announceProvider', onAnnounce);
      const list = [...found.values()];
      const legacy = env.ethereum;
      if (list.length === 0 && legacy && typeof legacy.request === 'function') {
        list.push({ id: 'injected', name: 'Browser wallet', icon: null, provider: legacy });
      }
      resolve(list);
    }, waitMs);
  });
}

/**
 * Asks the wallet to (re)choose the account shared with the page: wallet_requestPermissions opens the account picker
 * of MetaMask and most wallets; wallets without it fall back to eth_requestAccounts. Returns the first account or null.
 */
export async function pickAccount(provider) {
  try {
    await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    const list = await provider.request({ method: 'eth_accounts' });
    return list?.[0] ?? null;
  } catch (e) {
    if (e?.code === 4001) throw e; // the visitor refused: no silent retry
    const list = await provider.request({ method: 'eth_requestAccounts' });
    return list?.[0] ?? null;
  }
}
