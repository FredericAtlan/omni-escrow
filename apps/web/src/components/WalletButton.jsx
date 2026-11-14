import { useEffect, useId, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import WalletChooser from './WalletChooser.jsx';
import { t } from '../copy/en.js';
import { useWalletConnection } from '../hooks/wallet-connection.jsx';
import { shortHex } from '../logic/explorers.js';

/**
 * Top bar 'Connect your wallet' (every page). One installed wallet: a click opens its account picker. Several: the
 * same EIP-6963 choice as the 'Your wallet' panel. None: a short help with the install link. Once connected, the
 * button shows the short account and the wallet name; a click offers 'Switch account', 'Use another wallet' and
 * 'Disconnect' (a local forget). The 'Your wallet' mode of the scenario screen uses this same account.
 */
export default function WalletButton() {
  const conn = useWalletConnection();
  const { wallets, chosen, account, busy, error } = conn;
  const [open, setOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const box = useRef(null);
  const trigger = useRef(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') { setOpen(false); trigger.current?.focus(); }
    };
    const onDown = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);
  // Connected: the menu closes by itself.
  useEffect(() => { if (account) { setOpen(false); setChoosing(false); } }, [account]);

  const onClick = () => {
    if (!account && wallets?.length === 1) {
      conn.connect(wallets[0]);
      return;
    }
    setChoosing(false);
    setOpen((o) => !o);
  };
  const label = account ? t('wallet.button.connected', { account: shortHex(account), name: chosen?.name ?? '' }) : t('wallet.button.connect');

  return (
    <div className="wallet-button" ref={box}>
      <button
        ref={trigger}
        type="button"
        className={`wallet-button-trigger${account ? ' is-connected' : ''}`}
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={label}
        title={label}
        disabled={busy && !open}
        onClick={onClick}
      >
        <Icon name="wallet" size={16} />
        {account ? (
          <>
            <span className="wallet-button-account">{shortHex(account)}</span>
            {chosen?.name && <span className="wallet-button-name">{chosen.name}</span>}
          </>
        ) : <span className="wallet-button-text">{t('wallet.button.connect')}</span>}
      </button>
      {open && (
        <div className="wallet-menu" id={menuId} role="group" aria-label={t('wallet.button.menu')}>
          {account && !choosing ? (
            <>
              <p className="wallet-menu-who" title={account}>{t('wallet.button.connected', { account: shortHex(account), name: chosen?.name ?? '' })}</p>
              <button type="button" className="ghost" disabled={busy} onClick={() => conn.connect()}>{t('wallet.switchAccount')}</button>
              {wallets?.length > 1 && (
                <button type="button" className="ghost" disabled={busy} onClick={() => setChoosing(true)}>{t('wallet.switchWallet')}</button>
              )}
              <button type="button" className="ghost" onClick={() => { conn.disconnect(); setOpen(false); trigger.current?.focus(); }}>
                {t('wallet.disconnect')}
              </button>
            </>
          ) : (
            <WalletChooser wallets={wallets} chosenId={chosen?.id ?? null} disabled={busy} always onPick={(w) => conn.connect(w)} />
          )}
          {error && <p className="wallet-alert" role="alert">{t('wallet.error', { message: error })}</p>}
        </div>
      )}
    </div>
  );
}
