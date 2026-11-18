import { Fragment, memo, useEffect } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { formatPlanAmount } from '../logic/plan.js';
import { tokenOptions } from '../logic/token-amount.js';
import { tradeLabel } from '../logic/trust-view.js';

const STATE_MARK = Object.freeze({ paid: '✔', back: '↩', locked: '⏳', none: '·', mixed: '↩✔', streaming: '⏱', paused: '⏸', stopped: '⏹' });

const amountOf = (v, live) => formatPlanAmount(v, { live, ...(live ? tokenOptions() : {}) });

/**
 * While the replay plays, keeps the step of the cursor (.plan-card.is-now) in view under the sticky story band
 * (plan.css scroll-margin-top); a paused replay never moves the page. nowKey changes with the step of the cursor.
 */
export function useFollowNowCard(nowKey, playing) {
  useEffect(() => {
    if (!playing || nowKey === null || nowKey === undefined || typeof document === 'undefined') return;
    document.querySelector('.plan-trust .plan-card.is-now')?.scrollIntoView?.({ block: 'nearest' });
  }, [nowKey, playing]);
}

function CheckLink({ link, label }) {
  if (!link) return null;
  return (
    <a className="trust-check" href={link.url} target="_blank" rel="noreferrer noopener" title={link.address}>
      {label} <Icon name="external" size={12} />
    </a>
  );
}

/**
 * Left column of a plan screen (audit of 18 Nov, part 7 ter): what the homeowner sees at the cursor. The budget
 * vault (children), what was locked, paid and sent back, the only action after the lock, the homeowner's protection,
 * and in Real run the wallets of the Homeowner and of Who approves on Etherscan.
 */
export const HomeownerColumn = memo(function HomeownerColumn({ view = null, facts = null, relockTrade = null, actionsKey = 'trust.home.actions', protectKey = 'trust.home.protect', live, wallets, children }) {
  const totals = view?.totals ?? {};
  // P1: figures of the plan view; P4: the facts passed in (label key + amount), read from the replay state.
  const rows = facts ?? [
    { key: 'trust.home.locked', amount: view?.vault?.total ?? null },
    { key: 'trust.home.paid', amount: totals.paidToTrades ?? null },
    { key: 'trust.home.back', amount: totals.returnedToOwner ?? null },
  ];
  const relock = relockTrade ?? (totals.relockTrades?.length && BigInt(totals.relocked ?? 0) > 0n ? tradeLabel(totals.relockTrades[0]) : null);
  return (
    <section className="trust-col is-home" aria-labelledby="trust-home-title">
      <h2 id="trust-home-title" className="trust-title"><span aria-hidden="true">🏠 </span>{t('trust.home.title')}</h2>
      {children}
      <dl className="trust-facts">
        {rows.map((f) => <Fragment key={f.key}><dt>{t(f.key)}</dt><dd>{amountOf(f.amount, live)}</dd></Fragment>)}
      </dl>
      {relock && <p className="trust-sub">└ {t('trust.home.relocked', { trade: relock })}</p>}
      <p className="trust-note">{t(actionsKey)}</p>
      <p className="trust-protect"><Icon name="check" size={12} /> {t(protectKey)}</p>
      {live && (
        <ul className="trust-wallets">
          {['Homeowner', 'Who approves'].map((role) => wallets?.get(role) && (
            <li key={role}><span>{role}</span> <CheckLink link={wallets.get(role)} label={t('trust.check')} /></li>
          ))}
        </ul>
      )}
    </section>
  );
});

/**
 * Right column of a plan screen: what a trade sees, one trade at a time. A row of pills (one per trade, with its
 * state) chooses it; it follows the trade of the replay cursor until a pill is clicked. The trade shows all its
 * steps, what is reserved for it and what it was paid, its protection, and in Real run its wallet on Etherscan.
 */
export const TradeColumn = memo(function TradeColumn({ ledger, selected, onSelect, live, wallets }) {
  const current = ledger.find((x) => x.trade === selected) ?? ledger[0] ?? null;
  return (
    <section className="trust-col is-trade" aria-labelledby="trust-trade-title">
      <h2 id="trust-trade-title" className="trust-title"><span aria-hidden="true">👷 </span>{t('trust.trade.title')}</h2>
      <div className="trust-pills" role="group" aria-label={t('trust.trade.aria')}>
        {ledger.map((x) => (
          <button key={x.trade} type="button" className={`trust-pill is-${x.state}${current?.trade === x.trade ? ' is-on' : ''}`}
            aria-pressed={current?.trade === x.trade} onClick={() => onSelect(x.trade)}>
            {x.label} <span aria-hidden="true">{STATE_MARK[x.state]}</span>
          </button>
        ))}
      </div>
      <p className="trust-sub">{t('trust.trade.follow')}</p>
      {current && (
        <div className="trust-trade" data-trade={current.trade}>
          <h3>{current.label}</h3>
          <p className="trust-sub">{current.steps === 1 ? t('trust.trade.step1', { mode: t(`trust.mode.${current.mode ?? 'task'}`) }) : t('trust.trade.steps', { n: current.steps, mode: t(`trust.mode.${current.mode ?? 'task'}`) })}</p>
          <dl className="trust-facts">
            <dt>{t('trust.trade.reserved')}</dt><dd>{amountOf(current.reserved, live)}</dd>
            {/* A running or paused stream: the record knows what it paid only when it closes. */}
            <dt>{t('trust.trade.paidTotal')}</dt><dd>{current.mode === 'stream' && (current.state === 'streaming' || current.state === 'paused') ? t('trust.trade.paidLater') : amountOf(current.paid, live)}</dd>
          </dl>
          <ol className="trust-entries">
            {current.entries.map((e, i) => (
              <li key={`${e.n}-${e.escrowId ?? i}`} className={`trust-entry is-${e.state}`}>
                <span className="trust-entry-n">{e.n}</span>
                <span className="trust-entry-step">{e.step}{e.escrowId && live ? <code> #{e.escrowId}</code> : null}</span>
                <span className="trust-entry-amount">{e.amount !== null && e.amount !== undefined ? amountOf(e.amount, live) : t('plan.card.share', { pct: Math.round((e.share ?? 0) * 100) })}</span>
                <span className="trust-entry-state"><span aria-hidden="true">{STATE_MARK[e.state]} </span>{t(`trust.trade.entry.${e.mode === 'buy' ? 'bought' : e.state}`)}</span>
                {e.mode === 'stream' && e.rate !== null && (
                  <span className="trust-entry-detail">{t('trust.trade.rate', { rate: amountOf(e.rate, live), cap: amountOf(e.amount, live) })}</span>
                )}
                {e.state === 'stopped' && (
                  <span className="trust-entry-detail">{t('trust.trade.stoppedSplit', { paid: amountOf(e.paid, live), back: amountOf(e.back, live) })}</span>
                )}
                {e.retention && (
                  <span className="trust-entry-detail">{t('trust.trade.retention', { pct: e.retention.bps / 100, amount: amountOf(e.retention.amount, live) })}</span>
                )}
              </li>
            ))}
          </ol>
          <p className="trust-protect"><Icon name="check" size={12} /> {t(current.mode === 'stream' ? 'trust.trade.protectStream' : current.mode === 'buy' ? 'trust.trade.protectBuy' : 'trust.trade.protect')}</p>
          {current.mode !== 'buy' && <p className="trust-note">{t(current.mode === 'stream' ? 'trust.trade.acceptStream' : 'trust.trade.approver')}</p>}
          {live && <CheckLink link={wallets?.get(current.label)} label={t('trust.checkTrade')} />}
        </div>
      )}
    </section>
  );
});
