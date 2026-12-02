import { memo, useEffect, useState } from 'react';
import FaucetList from './FaucetList.jsx';
import Icon from './Icon.jsx';
import StateBadge from './StateBadge.jsx';
import WalletChooser from './WalletChooser.jsx';
import { LOOP_METRICS } from './MeasuredLine.jsx';
import { t } from '../copy/en.js';
import { STATE } from '../logic/escrow-states.js';
import { shortHex, txUrl } from '../logic/explorers.js';
import { siteTimeLine } from '../logic/site-time.js';
import {
  formatClock, formatLeft, formatUnits, formatUtc, RACE_MARGIN_S, racePhase, STALL_AFTER_S, USDC_DECIMALS, waitClock,
} from '../logic/wallet.js';
import { durationLabel, WAIT_ACTIONS } from '../logic/wallet-scripts.js';
import { lockFeeNote } from '../logic/lock-fee.js';
import { overTypical, stopwatch, typicalLabel, typicalRange } from '../logic/wallet-timing.js';

const MARK_ICON = Object.freeze({ done: 'check', current: 'pending', next: 'dot' });
const PRIMARY_KEY = Object.freeze({
  approve: 'wallet.step.approve', lock: 'wallet.step.lock', forge: 'wallet.step.forge', extend: 'wallet.step.extend', sign: 'wallet.step.sign',
  submit: 'wallet.step.submit', refund: 'wallet.step.refund', reapprove: 'wallet.step.reapprove', relock: 'wallet.step.relock',
  late: 'wallet.step.late', record: 'wallet.step.record', claim: 'wallet.step.claim',
  batch: 'wallet.step.batch', faucet: 'wallet.step.faucet', topup: 'wallet.step.topup', resync: 'wallet.step.resync',
});
/** E2 chapter 1: the countdown line by phase (logic/wallet.js racePhase). */
const RACE_KEY = Object.freeze({
  early: 'wallet.race.early', window: 'wallet.race.window', tight: 'wallet.race.tight', passed: 'wallet.race.passed',
});

/**
 * S5: who won the refund race. The visitor's refund mined (status 0x1), or the CRON first: the refund was not sent
 * (state read just before) or reverted (AlreadyRefunded, its receipt linked).
 */
function RefundResult({ refund, refundBy }) {
  if (!refundBy) return null;
  const link = refund?.txHash ? (
    <a href={txUrl('sepolia', refund.txHash)} target="_blank" rel="noreferrer">{shortHex(refund.txHash)} ↗</a>
  ) : null;
  if (refundBy === 'visitor') return <p className="wallet-done" role="status">{t('wallet.refund.won')} {link}</p>;
  return (
    <p className="wallet-alert wallet-race-lost" role="status">
      {t(refund?.status === 'reverted' ? 'wallet.refund.lostReverted' : 'wallet.refund.lost')} {link}
    </p>
  );
}

/**
 * Result of the forged attempt (S3, E6) or of E2b's late proof (`late`), from its receipt: rejected (status 0x0, the
 * reason decoded from the eth_call replay, or 'not decoded' when the wallet hides it) or ACCEPTED (status 0x1: red
 * alert, it must never happen).
 */
function ForgedResult({ forged, late = false }) {
  if (!forged) return null;
  const link = forged.txHash ? (
    <a href={txUrl('sepolia', forged.txHash)} target="_blank" rel="noreferrer">{shortHex(forged.txHash)} ↗</a>
  ) : null;
  if (forged.status === 'accepted') {
    return <p className="wallet-alert wallet-forged is-accepted" role="alert">{late ? t('wallet.late.accepted') : t('wallet.forged.accepted')} {link}</p>;
  }
  return (
    <p className="wallet-done wallet-forged" role="status">
      {t(late ? 'wallet.late.rejected' : 'wallet.forged.rejected', { reason: forged.reason ? t(`reason.${forged.reason}`) : t('wallet.forged.noReason') })} {link}
    </p>
  );
}

/**
 * Side panel of the 'Your wallet' mode (right column of the scenario screen, above the steps panel): the script of
 * the scenario as a checklist, the connected wallet (same connection as the top bar button), balances and faucets,
 * ONE button for the next action, the visitor's escrow on chain (state, wait note, manual fallbacks once the Reactive
 * loop is late, browser notification opt-in) and the explorer links of their transactions.
 * `w` is the result of hooks/useWalletRun.js.
 */
/** Seconds since mount, ticking every second (the stopwatch of a step: remounted with key={step}). */
function useElapsed() {
  const [start] = useState(() => Date.now());
  const [now, setNow] = useState(start);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return Math.floor((now - start) / 1000);
}

/**
 * Stopwatch of the step in progress, every scenario: time on this step and its typical time (logic/wallet-timing.js);
 * past the typical time, says why (a slow testnet on a wait, the wallet waiting for the visitor otherwise).
 */
function StepClock({ scenarioId, action }) {
  const elapsed = useElapsed();
  const range = typicalRange(scenarioId, action);
  const slow = overTypical(range, elapsed);
  return (
    <p className={`wallet-chrono${slow ? ' is-slow' : ''}`} role="timer" aria-live="off">
      <strong className="wallet-chrono-time">{stopwatch(elapsed)}</strong>
      <span className="wallet-chrono-label">
        {t('wallet.chrono', { typical: typicalLabel(range) || '—' })}
        {slow && <> · {t(WAIT_ACTIONS.includes(action) ? 'wallet.chrono.slowWait' : 'wallet.chrono.slowYou')}</>}
      </span>
    </p>
  );
}

/** Live wait clock (logic/wallet.js waitClock): its own 1-second tick, so only this line re-renders. */
function WaitClock({ scenarioId, deadline, submittedAt }) {
  const [nowS, setNowS] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(() => setNowS(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(id);
  }, []);
  const clock = waitClock(scenarioId, { deadline, submittedAt, nowS });
  return clock ? (
    <p className="wallet-chrono wallet-clock" role="timer" aria-live="off">
      <strong className="wallet-chrono-time">{stopwatch(clock.seconds)}</strong>
      <span className="wallet-chrono-label">{t(clock.key, clock.vars)}</span>
    </p>
  ) : null;
}

function WalletPanel({ scenario, script, w, after = null }) {
  const {
    conn, run, onchain, chainFacts, busy, error, step, checklist, closed, stalled, fallback, lowUsdc, checkAt, ended, reached, nowS,
    followedId, refundBy, raceLost,
  } = w;
  const { wallets, chosen, account, balances } = conn;
  const disabled = busy !== null;
  return (
    <section className="wallet-panel" id="wallet-panel" aria-label={t('wallet.panel.aria', { id: scenario.id })}>
      <div className="wallet-head">
        <h2>{t('wallet.panel.title', { id: scenario.id })}</h2>
        <span className="wallet-duration">
          {script.advanced && <span className="wallet-advanced">{t('wallet.advanced')}</span>}
          <Icon name="clock" size={12} /> {durationLabel(script)}
        </span>
      </div>
      <p className="wallet-note">{t(script.introKey)}</p>
      {script.cronNoteKey && <p className="wallet-note wallet-cron-delay">{t(script.cronNoteKey)}</p>}
      {/* Deployed contracts: Who approves cannot be the wallet that locks (SignerIsPayer); hooks/useWalletRun.js. */}
      <p className="wallet-note wallet-approver">{t('wallet.approver.note')}</p>
      <ol className="wallet-checklist" aria-label={t('wallet.checklist.aria')}>
        {checklist.map((c) => (
          <li key={c.action} className={`is-${c.status}`}>
            <Icon name={MARK_ICON[c.status]} size={12} />
            <span>{t(c.action === 'watch' ? script.watchKey : `wallet.step.${c.action}`)}</span>
            {c.status !== 'done' && <small className="wallet-typical" title={t('wallet.typical.title')}>{typicalLabel(typicalRange(scenario.id, c.action))}</small>}
            <span className="visually-hidden"> · {t(`steps.mark.${c.status}`)}</span>
          </li>
        ))}
      </ol>
      {account && !closed && !ended && step && <StepClock key={step} scenarioId={scenario.id} action={step} />}

      {!account && (
        <>
          <WalletChooser wallets={wallets} chosenId={chosen?.id ?? null} disabled={disabled} onPick={(x) => conn.connect(x)} />
          {wallets?.length === 1 && (
            <button type="button" className="cta" disabled={disabled} onClick={() => conn.connect()}>{t('wallet.connect')}</button>
          )}
        </>
      )}
      {account && (
        <dl className="wallet-facts">
          <div><dt>{t('wallet.account')}</dt><dd title={account}>{shortHex(account)}{chosen?.name ? ` · ${chosen.name}` : ''}</dd></div>
          <div>
            <dt>{t('wallet.balance.eth')} / USDC</dt>
            <dd>{formatUnits(balances.eth, 18, 'ETH') ?? '—'} · {formatUnits(balances.usdc, USDC_DECIMALS, 'USDC') ?? '—'}</dd>
          </div>
        </dl>
      )}
      {step === 'switch' && <button type="button" className="cta" disabled={disabled} onClick={() => conn.switchChain()}>{t('wallet.switch')}</button>}
      {lowUsdc && <p className="wallet-alert">{t('wallet.lowUsdc')}</p>}
      {script.dryStack && run.escrowId === null && (
        <p className={w.dry?.status === 'funded' ? 'wallet-alert' : 'wallet-note'} role="status">
          {t(w.dry === null ? 'wallet.dry.reading' : w.dry.status !== 'dry' ? 'wallet.dry.notDry' : w.dry.debt > 0n ? 'wallet.dry.isDry' : 'wallet.dry.isEmpty', {
            debt: w.dry ? formatUnits(w.dry.debt, 18, 'lREACT') : '—',
          })}
        </p>
      )}
      {step === 'forge' && (
        <div className="wallet-warn" role="note">
          <p>{t('wallet.forge.warning')}</p>
          <p className="wallet-note">{t('wallet.forge.key')}</p>
        </div>
      )}
      {/* E3: the cockpit's 'deadline soon' alert, while the short deadline of the lock still applies. */}
      {script.alertKey && run.escrowId !== null && !run.extended && !closed && run.deadline && (
        <p className="wallet-alert wallet-deadline-soon" role="alert">
          {t(script.alertKey, { id: run.escrowId, time: formatClock(run.deadline), left: formatLeft(run.deadline, nowS) })}
        </p>
      )}
      {step === 'extend' && script.extendByS && (
        <p className="wallet-note">{t('wallet.extend.note', { minutes: script.extendByS / 60 })}</p>
      )}
      {/* S5: the refund opens once the deadline has passed (the contract requires it); then the race with the CRON. */}
      {step === 'refund' && run.deadline && (
        <p className={nowS > run.deadline ? 'wallet-alert wallet-race' : 'wallet-note wallet-race'} role="status">
          {t(nowS > run.deadline ? 'wallet.refund.open' : 'wallet.refund.wait', {
            time: formatClock(run.deadline), left: formatLeft(run.deadline, nowS),
          })}
        </p>
      )}
      {/* E2 chapter 1: the countdown of the race, a suggestion only (the proof may be sent at any time before). */}
      {script.race && run.escrowId !== null && !run.second && !run.submitted && !closed && run.deadline && (step === 'sign' || step === 'submit') && (
        <p className={`wallet-race ${['tight', 'passed'].includes(racePhase(run.deadline, nowS)) ? 'wallet-alert' : 'wallet-note'}`} role="status">
          {t(RACE_KEY[racePhase(run.deadline, nowS)], {
            id: run.escrowId, time: formatClock(run.deadline), left: formatLeft(run.deadline, nowS), margin: RACE_MARGIN_S,
          })}
        </p>
      )}
      {step === 'late' && (
        <div className="wallet-warn" role="note">
          <p>{t('wallet.late.warning')}</p>
        </div>
      )}
      {/* S5: the visitor's refund races the Reactive CRON; said before the button, not only after a loss. */}
      {step === 'refund' && run.deadline && (
        <p className="wallet-warn wallet-refund-race" role="note">{t('wallet.refund.raceWarning')}</p>
      )}
      {/* v3: a lock also sends the callback fee; said before the wallet asks for it (logic/lock-fee.js). The batch of E5
          sends one per escrow still to lock. */}
      {(step === 'lock' || step === 'relock' || step === 'batch')
        && lockFeeNote(w.feeWei, { locks: step === 'batch' ? Math.max(1, (script.many ?? 1) - run.many.length) : 1 }) && (
        <p className="wallet-note wallet-fee" role="note">
          {lockFeeNote(w.feeWei, { locks: step === 'batch' ? Math.max(1, (script.many ?? 1) - run.many.length) : 1 })}
        </p>
      )}
      {PRIMARY_KEY[step] && (
        <button
          type="button"
          className={`cta wallet-next${step === 'refund' ? ' wallet-refund-now' : ''}`}
          disabled={disabled || (lowUsdc && (step === 'approve' || step === 'lock'))
            || (script.dryStack && run.escrowId === null && w.dry?.status !== 'dry' && (step === 'approve' || step === 'lock'))
            || (step === 'faucet' && w.faucetEth === 0n)
            || (step === 'refund' && !(nowS > run.deadline))
            || (script.race && step === 'submit' && racePhase(run.deadline, nowS) === 'passed')}
          onClick={w.doStep}
        >
          {t(PRIMARY_KEY[step])}
        </button>
      )}
      {run.escrowId === null && <FaucetList />}

      {busy && <p className="wallet-note" role="status">{t(busy === 'mining' ? 'wallet.busy.mining' : 'wallet.busy.wallet')}</p>}
      {error && <p className="wallet-alert" role="alert">{t('wallet.error', { message: error })}</p>}

      {run.escrowId !== null && (
        <div className="wallet-watch">
          {run.second && (
            <p className="wallet-note wallet-chapter">{t('wallet.race.chapter1Done', { id: run.escrowId })}</p>
          )}
          <p className="wallet-state">
            {t('wallet.watching', { id: followedId })} · {onchain ? <StateBadge code={onchain} compact /> : '—'}
          </p>
          <ForgedResult forged={run.forged} />
          <ForgedResult forged={run.late} late />
          <RefundResult refund={run.refund} refundBy={refundBy} />
          {raceLost && <p className="wallet-alert" role="alert">{t('wallet.race.lost', { id: run.escrowId })}</p>}
          {run.extended && run.firstDeadline && (
            <p className="wallet-note wallet-extended">
              {t('wallet.extended', { old: formatClock(run.firstDeadline), time: formatClock(run.deadline) })}
            </p>
          )}
          {reached && (
            <p className="wallet-note">
              {t(script.heldKey, {
                time: run.deadline ? (script.holdS ? formatClock(run.deadline) : formatUtc(run.deadline)) : '—',
                old: run.firstDeadline ? formatClock(run.firstDeadline) : '—',
              })}
            </p>
          )}
          {/* S3, S4: once the scenario's own end is reached, the held note replaces the wait note. */}
          {!closed && (step === 'watch' || step === 'hold' || step === 'release' || step === 'expire') && !ended && (
            <p className="wallet-note">
              {t(step === 'expire' ? 'wallet.wait.expire' : script.waitKey, {
                id: followedId,
                time: run.second ? formatClock(run.second.deadline) : '—',
                old: run.firstDeadline ? formatClock(run.firstDeadline) : '—',
                check: checkAt ? formatClock(checkAt) : '—',
                left: checkAt ? formatLeft(checkAt, nowS) : '—',
              })}
            </p>
          )}
          {!closed && (step === 'watch' || step === 'hold' || step === 'release' || step === 'expire') && !ended && (
            <WaitClock scenarioId={scenario.id} deadline={w.followedDeadline ?? run.deadline} submittedAt={run.submittedAt} />
          )}
          {/* The wait in the words of the building site (logic/site-time.js), measured on our own runs. */}
          {!closed && (step === 'watch' || step === 'hold' || step === 'release' || step === 'expire') && !ended
            && siteTimeLine(step === 'expire' ? 'wallet.wait.expire' : script.waitKey, LOOP_METRICS) && (
            <p className="wallet-note wallet-site-time">{siteTimeLine(step === 'expire' ? 'wallet.wait.expire' : script.waitKey, LOOP_METRICS)}</p>
          )}
          {/* E4: the CRON stalls, then the faucet and the top-up on Lasna. */}
          {!closed && step === 'stall' && w.stallCheckAt && (
            <p className="wallet-note" role="status">{t('wallet.dry.stall', { check: formatClock(w.stallCheckAt), left: formatLeft(w.stallCheckAt, nowS) })}</p>
          )}
          {!closed && step === 'faucet' && (
            <p className="wallet-note">
              {t(run.faucetTx ? 'wallet.dry.faucetWait' : 'wallet.dry.faucet', { eth: formatUnits(w.faucetEth, 18, 'ETH'), lreact: formatUnits(w.topUp, 18, 'lREACT') })}
            </p>
          )}
          {!closed && step === 'topup' && <p className="wallet-note">{t('wallet.dry.topup', { lreact: formatUnits(w.topUp, 18, 'lREACT') })}</p>}
          {!closed && step === 'resync' && <p className="wallet-note">{t('wallet.resync.why')}</p>}
          {closed && script.dryStack && !run.toppedUp && <p className="wallet-alert" role="status">{t('wallet.dry.refundedAnyway')}</p>}
          {/* E5: how many of the 25 are locked, then refunded. */}
          {script.many && run.many.length > 0 && run.many.length < script.many && (
            <p className="wallet-note" role="status">{t('wallet.batch.progress', { done: run.many.length, total: script.many })}</p>
          )}
          {script.many && run.many.length >= script.many && (
            <p className="wallet-note" role="status">
              {t('wallet.batch.back', { back: w.manyBack, total: script.many, time: run.deadline ? formatClock(run.deadline) : '—' })}
            </p>
          )}
          {/* E1: no callback can come on the outage stack; the visitor plays the fallback path. */}
          {!closed && step === 'record' && <p className="wallet-note">{t('wallet.outage.record')}</p>}
          {!closed && step === 'delay' && (
            <p className="wallet-note" role="status">
              {chainFacts.claimableAt
                ? t('wallet.outage.delay', { time: formatClock(chainFacts.claimableAt), left: formatLeft(chainFacts.claimableAt, nowS) })
                : t('wallet.outage.delayUnknown')}
            </p>
          )}
          {stalled && !script.ownFallback && <p className="wallet-alert" role="status">{t('wallet.stalled', { minutes: STALL_AFTER_S / 60 })}</p>}
          {fallback.refund && (
            <>
              <p className="wallet-note">{t('wallet.fallback.refundNote')}</p>
              <button type="button" className="cta" disabled={disabled} onClick={w.refundManually}>{t('wallet.fallback.refund')}</button>
            </>
          )}
          {fallback.claim && (
            <>
              <p className="wallet-note">
                {fallback.needsRecord && t('wallet.fallback.recordNote')}
                {!fallback.needsRecord && fallback.claimReady && t('wallet.fallback.claimNow')}
                {!fallback.needsRecord && !fallback.claimReady && chainFacts.claimableAt
                  ? t('wallet.fallback.claimAt', { time: formatUtc(chainFacts.claimableAt) }) : null}
              </p>
              <button
                type="button"
                className="cta"
                disabled={disabled || (!fallback.needsRecord && !fallback.claimReady)}
                onClick={w.claimFallback}
              >
                {t('wallet.fallback.claim')}
              </button>
            </>
          )}
          {onchain === STATE.RELEASED && <p className="wallet-done">{t('wallet.done.released')}</p>}
          {/* S5: the refund result says who refunded; E2: the CRON refund of E2b, then the end of the run. */}
          {onchain === STATE.REFUNDED && !refundBy && !raceLost && (
            <p className="wallet-done">
              {t(script.endsBeforeClose && (script.forgedStep || ended) ? script.refundedKey
                : script.lateStep && run.late ? 'wallet.done.race' : 'wallet.done.refunded')}
            </p>
          )}
        </div>
      )}

      {run.txs.length > 0 && (
        <ul className="wallet-txs" aria-label={t('wallet.tx')}>
          {run.txs.map((tx) => (
            <li key={tx.hash}>
              <span>{t(`wallet.tx.${tx.label}`)}</span>
              <a href={txUrl('sepolia', tx.hash)} target="_blank" rel="noreferrer">{shortHex(tx.hash)} ↗</a>
            </li>
          ))}
        </ul>
      )}
      {/* Once the run is over: its audit and JSON (WalletHistory.jsx WalletRunActions), kept for the visit. */}
      {after}
      {closed && <button type="button" className="ghost" onClick={w.restart}>{t('wallet.restart')}</button>}
    </section>
  );
}

export default memo(WalletPanel);
