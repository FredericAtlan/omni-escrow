import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import FaucetList from './FaucetList.jsx';
import { MeasuredHelp } from './MeasuredLine.jsx';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { addressUrl, sourcifyUrl } from '../logic/explorers.js';
// Public addresses and chain ids of the deployment: read from the deployment record, never written in the code.
import DEPLOYMENT from '../../../../deployments/testnet.json';

/** Verified contracts of the deployment: explorer page and Sourcify page of each. */
/** Introduction of the help, told as a pitch: today, our solution, the three situations, the technology, proof (acronyms spelled out, key words in bold). */
const ABOUT = Object.freeze(['today', 'solution', 'cases', 'tech', 'trust']);
/** Copy text with its key words between double asterisks: those words in bold (no HTML from the copy). */
function emphasized(text) {
  return text.split('**').map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part));
}

const CONTRACTS = Object.freeze([
  { name: 'ProofVerifier', chain: 'sepolia', chainId: DEPLOYMENT.originChainId, address: DEPLOYMENT.proofVerifier, explorerKey: 'help.verify.etherscan' },
  { name: 'DAOEscrow', chain: 'sepolia', chainId: DEPLOYMENT.originChainId, address: DEPLOYMENT.daoEscrow, explorerKey: 'help.verify.etherscan' },
  { name: 'EscrowReactiveRelay', chain: 'lasna', chainId: DEPLOYMENT.reactiveChainId, address: DEPLOYMENT.reactiveContract, explorerKey: 'help.verify.reactscan' },
  // The two contracts of the streams (P4, paid by the second), when the record has them.
  { name: 'StreamEscrow', chain: 'sepolia', chainId: DEPLOYMENT.originChainId, address: DEPLOYMENT.streams?.streamEscrow, explorerKey: 'help.verify.etherscan' },
  { name: 'StreamReactiveRelay', chain: 'lasna', chainId: DEPLOYMENT.reactiveChainId, address: DEPLOYMENT.streams?.streamReactiveRelay, explorerKey: 'help.verify.reactscan' },
].filter((c) => typeof c.address === 'string' && /^0x[0-9a-fA-F]{40}$/.test(c.address)));

/**
 * Help '?' of the top bar (every page): a short modal panel, in English: what the project does, then the three modes, how to play with one's
 * own wallet (network, test funds, faucets, the USDC always comes back) and how to check everything (Proof links,
 * verified contracts, repository README). Native modal <dialog>: the rest of the page is inert while it is open
 * (focus stays inside), Escape closes it, and the focus goes back to the '?' button.
 */
export default function HelpButton() {
  const [open, setOpen] = useState(false);
  const dialog = useRef(null);
  const trigger = useRef(null);

  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
    }
  }, [open]);
  const close = useCallback(() => {
    const el = dialog.current;
    if (el?.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
    }
    setOpen(false);
    trigger.current?.focus();
  }, []);

  return (
    <>
      <button ref={trigger} type="button" className="help-trigger" aria-label={t('help.open')} title={t('help.open')} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <span aria-hidden="true">?</span>
      </button>
      {open && (
        <dialog
          ref={dialog}
          className="help-dialog"
          aria-labelledby="help-title"
          onCancel={(e) => { e.preventDefault(); close(); }}
          onClick={(e) => { if (e.target === dialog.current) close(); }}
        >
          <div className="help-body">
            <div className="help-head">
              <h2 id="help-title">{t('help.title')}</h2>
              <button type="button" className="ghost help-close" onClick={close} aria-label={t('common.close')}>
                <Icon name="cross" size={16} />
              </button>
            </div>
            <section className="help-about">
              <h3>{t('help.about.title')}</h3>
              {ABOUT.map((k) => (
                <Fragment key={k}>
                  <p>{emphasized(t(`help.about.${k}`))}</p>
                  {k === 'tech' && <MeasuredHelp />}
                </Fragment>
              ))}
            </section>
            <section>
              <h3>{t('help.modes.title')}</h3>
              <ul className="help-list">
                <li><strong>{t('mode.simulate')}</strong> · {t('help.mode.simulate')}</li>
                <li><strong>{t('mode.realRun')}</strong> · {t('help.mode.realRun')}</li>
                <li><strong>{t('mode.wallet')}</strong> · {t('help.mode.wallet')}</li>
              </ul>
              <p>{t('help.keys')}</p>
            </section>
            <section>
              <h3>{t('help.wallet.title')}</h3>
              <p>{t('help.wallet.network')}</p>
              <p>{t('help.wallet.funds')}</p>
              <FaucetList />
              <p>{t('help.wallet.back')}</p>
              <p className="help-cron-delay">{t('cron.delay')}</p>
              <p>{t('help.wallet.forged')}</p>
              <p>{t('help.wallet.advanced')}</p>
            </section>
            <section>
              <h3>{t('signed.help.title')}</h3>
              {['what', 'penalty', 'approve', 'limits'].map((k) => (
                <p key={k}>{emphasized(t(`signed.help.${k}`))}</p>
              ))}
            </section>
            <section>
              <h3>{t('help.own.title')}</h3>
              {['what', 'approve', 'third', 'funds', 'guide', 'projects', 'dispute'].map((k) => (
                <p key={k}>{emphasized(t(`help.own.${k}`))}</p>
              ))}
            </section>
            <section>
              <h3>{t('help.verify.title')}</h3>
              <p>{t('help.verify.proof')}</p>
              <p>{t('help.verify.contracts')}</p>
              <ul className="help-list help-contracts">
                {CONTRACTS.map((c) => (
                  <li key={c.name}>
                    <code>{c.name}</code>{' · '}
                    <a href={addressUrl(c.chain, c.address)} target="_blank" rel="noopener noreferrer">{t(c.explorerKey)} ↗</a>{' · '}
                    <a href={sourcifyUrl(c.chainId, c.address)} target="_blank" rel="noopener noreferrer">{t('help.verify.sourcify')} ↗</a>
                  </li>
                ))}
              </ul>
              <p>{t('help.verify.readme')}</p>
            </section>
          </div>
        </dialog>
      )}
    </>
  );
}
