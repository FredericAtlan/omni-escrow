import { memo, useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import StateBadge from './StateBadge.jsx';
import { t } from '../copy/en.js';
import { formatDemoAmount } from '../logic/demo-data.js';
import { toState } from '../logic/escrow-states.js';
import { shortHex } from '../logic/explorers.js';
import { amountLabel, scenarioSentence } from '../logic/live-scenarios.js';
import { EVENT_CONTRACT } from '../logic/graph-model.js';
import { PROVE_KIND } from '../logic/prove-map.js';
import { formatAbsoluteUtc } from '../logic/relative-time.js';
import { STEP_TYPES } from '../logic/scenarios.js';

const CHAIN_KEY = Object.freeze({ sepolia: 'chain.sepolia', lasna: 'chain.lasna' });
const OPEN_KEY = Object.freeze({ sepolia: 'proof.openSepolia', lasna: 'proof.openLasna' });
const COPIED_MS = 2000;

/** A hash: 'Simulated' in Simulate (no hash, no link), otherwise the short form and a Copy button. */
function HashValue({ value, simulated }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const id = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(id);
  }, [copied]);
  if (simulated) return <span className="proof-sim" title={t('proof.simulated.tooltip')}>{t('proof.simulated')}</span>;
  if (!value) return <span>{t('common.none')}</span>;
  const copy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(value).then(() => setCopied(true), () => setCopied(false));
    }
  };
  return (
    <span className="proof-hash">
      <code title={value}>{shortHex(value)}</code>
      <button type="button" className="ghost proof-copy" onClick={copy}>{t(copied ? 'proof.copied' : 'proof.copy')}</button>
    </span>
  );
}

/**
 * Level 3: the proof of ONE step, under its row. Event and ABI signature, transaction, contract,
 * chain, block time (UTC), escrowId, proofHash, explorer link, scenario data, Push preview, Prove line.
 * Simulate never shows a hash: every hash field reads 'Simulated' and no link is built (absent, not disabled).
 * Explorer links are built only from a real Live hash and the chain of its contract (logic/explorers.js).
 */
function ProofLevel({ row, view, mode, notification, onClose, signatureOf, data, prove }) {
  const simulated = mode !== 'live';
  const obs = simulated ? view.expected.observation : view.actual;
  const step = row.step;
  const eventName = obs?.event ?? step.event ?? null;
  const signature = eventName && signatureOf ? signatureOf(eventName) : null;
  const contract = obs?.contract ?? (eventName ? EVENT_CONTRACT[eventName] : null) ?? signature?.contract ?? null;
  // Proof link of THIS step, from the view model (logic/scenario-view.js): null in Simulate and when not observed.
  const chain = view.proof?.explorer ?? obs?.chain ?? 'sepolia';
  const link = view.proof?.url ?? null;
  const proofHash = obs?.args?.proofHash ?? null;
  // Real run: no amount is announced unless it comes from the real escrow (logic/live-scenarios.js).
  const stepLabel = scenarioSentence(step.labelKey, { mode, escrow: data ?? null });
  const amountText = !data?.amount ? t('common.none')
    : simulated ? formatDemoAmount(data.amount)
      : (amountLabel(data) ?? t('field.amount.raw', { amount: data.amount }));
  return (
    <section className={`proof-panel hud-receipt ${simulated ? 'is-sim' : 'is-live'}`} aria-label={t('proof.title', { step: stepLabel })}>
      <div className="proof-head">
        <div className="hud-receipt-title">
          <p className="hud-kicker">{t(simulated ? 'proof.receipt.kicker.sim' : 'proof.receipt.kicker.live')}</p>
          <h3>{t('proof.title', { step: stepLabel })}</h3>
        </div>
        <button type="button" className="ghost" onClick={onClose}>{t('level.hideProof')}</button>
      </div>
      <h4>{t('proof.expectedVsActual')}</h4>
      <p className="proof-compare">
        <span className="proof-side">
          <span className="proof-side-label">{t('steps.col.expected')}</span>
          {view.expected.observation ? <StateBadge code={toState(view.expected.observation.state)} /> : <span>{t('common.none')}</span>}
        </span>
        <span className="proof-bridge" aria-hidden="true" />
        <span className="proof-side">
          <span className="proof-side-label">{t('steps.col.actual')}</span>
          {view.actual
            ? <StateBadge code={toState(view.actual.state)} />
            : <span>{view.notRun ? view.notRunLabel : t('compare.notRun')}</span>}
        </span>
      </p>
      <h4>{t('proof.receipt.chain')}</h4>
      <dl className="proof-fields hud-receipt-grid">
        {step.type === STEP_TYPES.REJECTED && (
          <>
            <dt>{t('step.attemptRejected')}</dt>
            <dd>{t(`reason.${step.reason}`)}</dd>
          </>
        )}
        <dt>{t('field.event')}</dt>
        <dd>{eventName ? <code>{signature?.signature ?? eventName}</code> : t('step.noEvent')}</dd>
        <dt>{t('field.tx')}</dt>
        <dd><HashValue value={obs?.txHash ?? null} simulated={simulated} /></dd>
        <dt>{t('field.contract')}</dt>
        <dd>{contract ? <code>{contract}</code> : t('common.none')}</dd>
        <dt>{t('field.chain')}</dt>
        <dd>{t(CHAIN_KEY[chain] ?? 'common.unknown')}</dd>
        <dt>{t('field.block')}</dt>
        <dd>{formatAbsoluteUtc(obs?.timestamp)}</dd>
        <dt>{t('field.escrowId')}</dt>
        <dd>{obs?.escrowId ?? t('common.none')}</dd>
        <dt>{t('field.proofHash')}</dt>
        <dd><HashValue value={proofHash} simulated={simulated && proofHash !== null} /></dd>
      </dl>
      {link && (
        <a className="proof-link" href={link} target="_blank" rel="noreferrer noopener">
          {t(OPEN_KEY[chain])} <Icon name="external" size={12} />
        </a>
      )}
      {data && <h4>{t('proof.receipt.data')}</h4>}
      {data && (
        <dl className="proof-fields proof-data hud-receipt-grid" aria-label={t('proof.data.aria')}>
          <dt>{t('field.dao')}</dt><dd><code>{shortHex(data.dao) || t('common.none')}</code></dd>
          <dt>{t('field.beneficiary')}</dt><dd><code>{shortHex(data.beneficiary) || t('common.none')}</code></dd>
          {data.signer && (<><dt>{t('field.signer')}</dt><dd><code>{shortHex(data.signer)}</code></dd></>)}
          <dt>{t('field.amount')}</dt><dd>{amountText}</dd>
        </dl>
      )}
      {notification && (
        <div className="push-preview" aria-label={t('push.aria')}>
          <p className="push-mode"><Icon name="bell" size={12} /> {t(simulated ? 'push.mode.sim' : 'push.mode.live')}</p>
          <strong className="push-title">{notification.title}</strong>
          <p className="push-body">{notification.body}</p>
          <dl className="proof-fields">
            <dt>{t('field.amount')}</dt><dd>{notification.amount}</dd>
            <dt>{t('field.escrowId')}</dt><dd>{notification.escrowId}</dd>
            <dt>{t('field.to')}</dt><dd>{(notification.recipients ?? []).map(shortHex).join(', ')}</dd>
          </dl>
          {notification.cta
            ? <a className="proof-link" href={notification.cta} target="_blank" rel="noreferrer noopener">{t('proof.viewTx')}</a>
            : <span className="cell-note">{t('proof.noLink')}</span>}
        </div>
      )}
      <p className="proof-prove" title={t('mode.prove.hint')}>
        <strong>{t('mode.prove')}</strong> ·{' '}
        {prove && prove.kind === PROVE_KIND.MAPPED
          ? (
            <span aria-label={t('mode.prove.tests.aria')}>
              {prove.tests.map((x, i) => (
                <span key={`${x.file}:${x.label}`}>
                  {i > 0 && ', '}
                  <code title={x.file}>{x.label}</code>
                </span>
              ))}
            </span>
          )
          : (prove ? prove.text : t('mode.prove.unmapped'))}
      </p>
    </section>
  );
}

export default memo(ProofLevel);
