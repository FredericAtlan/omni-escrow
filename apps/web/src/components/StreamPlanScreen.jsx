import { useCallback, useEffect, useMemo, useState } from 'react';
import BudgetVault from './BudgetVault.jsx';
import Icon from './Icon.jsx';
import PlanGraph from './PlanGraph.jsx';
import ReplayControls from './ReplayControls.jsx';
import TopBar from './TopBar.jsx';
import { shortHex } from '../logic/explorers.js';
import {
  P4_GRAPH_HEIGHT, P4_STATUS, p4GraphAt, p4Narration, p4ProofRows, p4ReplayEvents, p4ReplaySequence, p4StateAt, p4StepsRows, p4Summary, p4VaultLines,
  statusText,
} from '../logic/p4-replay.js';
import { createReplay, replayReducer } from '../logic/replay.js';
import { formatTokenAmount, readToken, TEST_UNIT } from '../logic/token-amount.js';
import { t } from '../copy/en.js';
import { p4RealRunView, p4RecordOf, streamPlanDuration, streamPlanView } from '../logic/stream-plan.js';
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json';
import LIVE_SCENARIOS from '../../../../config/live-scenarios.json';
import RunAudit from './RunAudit.jsx';
import '../plan.css';

const LEVELS = Object.freeze([
  Object.freeze({ n: 1, key: 'plan.level.story' }),
  Object.freeze({ n: 2, key: 'plan.level.steps' }),
  Object.freeze({ n: 3, key: 'plan.level.proof' }),
]);
const STEP_MS = 1200;
const CHAIN_KEY = Object.freeze({ sepolia: 'chain.sepolia', lasna: 'chain.lasna' });
const OPEN_KEY = Object.freeze({ sepolia: 'proof.openSepolia', lasna: 'proof.openLasna' });

/** One escrow or stream of the run at the cursor, in the shape of a P1 step card (plan.css .plan-card). */
function P4Card({ row, token }) {
  const [open, setOpen] = useState(false);
  const tone = P4_STATUS[row.status].tone;
  const pay = row.mode === 'task' ? formatTokenAmount(row.amount, token) : t('plan.P4.card.rate', { rate: formatTokenAmount(row.rate, token), cap: formatTokenAmount(row.amount, token) });
  return (
    <li className={`plan-card tone-${tone}`} data-step={row.id}>
      <div className="plan-card-head">
        <span className="plan-card-n">{row.step}</span>
        <h3 className="plan-card-title">{row.stage}</h3>
      </div>
      <p className="plan-card-trade">{row.trade}</p>
      <dl className="plan-card-facts">
        <dt>{t('plan.P4.card.pay')}</dt>
        <dd>{t(row.mode === 'task' ? 'plan.P4.real.byTask' : 'plan.P4.real.byDay')}</dd>
        <dt>{t('plan.card.amount')}</dt>
        <dd>{pay}</dd>
      </dl>
      <p className="plan-card-badge" role="status">{statusText(row.status)}</p>
      {row.paid > 0n && row.mode === 'stream' && <p className="plan-card-note">{t('plan.P4.card.paid', { amount: formatTokenAmount(row.paid, token) })}</p>}
      {row.back > 0n && <p className="plan-card-note">{t('plan.P4.card.back', { amount: formatTokenAmount(row.back, token) })}</p>}
      <button type="button" className="ghost plan-card-proof" aria-expanded={open} onClick={() => setOpen((v) => !v)} disabled={row.txs.length === 0}>
        <Icon name="external" size={12} /> {t('plan.card.proof')}
      </button>
      {open && (
        <ul className="plan-card-txs" aria-label={t('plan.card.proof.aria', { step: row.stage })}>
          {row.txs.map((x) => (
            <li key={x.tx}>
              <span className="plan-tx-name">{t(`plan.P4.tx.${x.kind}`)}</span>{' '}
              {x.url ? <a href={x.url} target="_blank" rel="noreferrer noopener"><code>{shortHex(x.tx)}</code> <Icon name="external" size={12} /></a> : null}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * Recorded run of P4 (liveScenarios.P4R, declared by config/live-scenarios.json), on the same skeleton as the pool
 * project of P1: budget vault, replay cursor (one recorded transaction per step, opened on the last one), the workflow
 * graph (nodes and relations, the pause of the landscaper by Reactive), one card per escrow or stream, the Steps and
 * Proof levels and the final summary. Badge 'Real run', proof links from logic/explorers.js, trade labels only.
 */
export function StreamPlanRecorded({ record, view, onBack, title }) {
  const token = useMemo(() => readToken(), []);
  const events = useMemo(() => p4ReplayEvents(record), [record]);
  const count = events.length + 1;
  const [level, setLevel] = useState(1);
  const [cursor, setCursor] = useState(() => replayReducer(createReplay(count), { type: 'seek', index: count - 1 }));
  useEffect(() => {
    if (!cursor.playing) return undefined;
    const id = setTimeout(() => setCursor((c) => replayReducer(c, { type: 'tick' })), STEP_MS);
    return () => clearTimeout(id);
  }, [cursor]);
  const onReplay = useCallback((action) => setCursor((c) => replayReducer(c, action)), []);
  const at = useMemo(() => p4StateAt(record, cursor.index - 1), [record, cursor.index]);
  const graph = useMemo(() => p4GraphAt(record, cursor.index - 1), [record, cursor.index]);
  const story = p4Narration(at.last, token, at.budget);
  const stepsRows = useMemo(() => p4StepsRows(record), [record]);
  const proofRows = useMemo(() => p4ProofRows(record), [record]);
  const summary = useMemo(() => p4Summary(record, token), [record, token]);
  // Step 0 'Deposit' heads the replay sequence (p4ReplaySequence): the vault is filled before the first trade.
  const deposit = useMemo(() => p4ReplaySequence(record)[0], [record]);
  const date = view.date ? new Date(`${view.date}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
  return (
    <div className="plan-page">
      <TopBar title={title} onBack={onBack} />
      <main className="plan-screen stream-recorded">
        <div className="plan-head">
          <p className="plan-lead">{t('plan.P4.real.lead', { date })}</p>
          <p className="stream-badge" role="note"><strong>{view.badge}</strong> · {view.note} · <a href="./pool-3d.html?scenario=P4&amp;view=3d">{t('home.hero.card.replay3d')}</a></p>
        </div>
        <div className="plan-levels" role="tablist" aria-label={t('plan.level.aria')}>
          {LEVELS.map((l) => (
            <button key={l.n} type="button" role="tab" aria-selected={level === l.n}
              className={`ghost plan-level-tab${level === l.n ? ' is-on' : ''}`} onClick={() => setLevel(l.n)}>
              {t(l.key)}
            </button>
          ))}
        </div>
        <div className="plan-body">
          <BudgetVault total={at.budget} remaining={at.remaining} live lines={p4VaultLines(at, token)} />
          <div className="plan-main">
            <ReplayControls count={count} index={cursor.index} playing={cursor.playing} onAction={onReplay} label={story} />
            {level === 1 && <PlanGraph graph={graph} height={P4_GRAPH_HEIGHT} ariaLabel={t('plan.P4.graph.aria')} />}
            {level === 2 && (
              <section className="panel plan-level" aria-labelledby="p4-steps-title">
                <h2 id="p4-steps-title" className="plan-level-title">{t('steps.title')}</h2>
                <div className="plan-level-cols" aria-hidden="true">
                  <span>{t('steps.col.step')}</span><span>{t('plan.P4.steps.col.mode')}</span><span>{t('plan.P4.steps.col.outcome')}</span><span />
                </div>
                <ol className="plan-level-list">
                  {stepsRows.map((r) => (
                    <li key={r.key} className="plan-level-row is-match">
                      <span className="plan-level-step">{r.step}. {r.label} · {r.trade} <code>{r.ref}</code></span>
                      <span>{r.mode}</span>
                      <span className={`p4-outcome tone-${r.tone}`}>{r.outcome}</span>
                      <span className="plan-level-match"><Icon name="check" size={12} /></span>
                    </li>
                  ))}
                </ol>
                <p className="steps-summary">{t('plan.P4.steps.summary', { n: stepsRows.length })}</p>
              </section>
            )}
            {level === 3 && (
              <section className="panel plan-level" aria-labelledby="p4-proof-title">
                <h2 id="p4-proof-title" className="plan-level-title">{t('plan.proof.title')}</h2>
                <p className="story-note">{t('plan.P4.proof.lead', { n: proofRows.length })}</p>
                <div className="run-audit-bar"><RunAudit scenarioId="P4" /></div>
                <ol className="plan-level-list">
                  {proofRows.map((r) => (
                    <li key={r.key} className="plan-level-row is-proof">
                      <span className="plan-level-step">{r.step}. {r.who}</span>
                      <span>{r.what}</span>
                      <span className="cell-note">{t(CHAIN_KEY[r.chain])}</span>
                      <span>{r.url && <a className="proof-link" href={r.url} target="_blank" rel="noreferrer noopener" title={r.hash}>{shortHex(r.hash)} · {t(OPEN_KEY[r.chain])} <Icon name="external" size={12} /></a>}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            <p className="stream-deposit" data-step="0">{deposit.line} · <small>{deposit.note}</small></p>
            <ol className="plan-cards is-p4">
              {at.rows.map((r) => <P4Card key={r.id} row={r} token={token} />)}
            </ol>
          </div>
        </div>
        <section className="story-area plan-story" aria-label={title} aria-live="polite">
          <p className="story">{story}</p>
          <p className="story-note"><Icon name="bolt" size={14} /> {view.note}</p>
        </section>
        <h2 className="stream-materials-title">{t('plan.P4.materials.title')}</h2>
        <ul className="stream-materials" aria-label={t('plan.P4.materials.aria')}>
          {view.materials.map((m, i) => (
            <li key={m.id} className={i < at.purchases.length ? 'is-delivered' : 'is-to-order'}>
              {m.label} · {m.amountLabel} · step {m.step}
              {m.proof && <> · <a href={m.proof.url} target="_blank" rel="noreferrer">{m.proof.label}</a></>}
            </li>
          ))}
        </ul>
        <section className={`plan-summary${at.finished ? ' is-settled' : ''}`} aria-label={t('plan.summary.title')}>
          <h2 className="plan-summary-title">{t('plan.summary.title')}</h2>
          <dl className="plan-summary-list">
            <div><dt>{t('plan.P4.summary.labour')}</dt><dd><span className="plan-summary-value">{summary.labour}</span></dd></div>
            <div><dt>{t('plan.P4.summary.materials')}</dt><dd><span className="plan-summary-value">{summary.materials}</span><span className="plan-summary__detail">{t('plan.P4.summary.materialsDetail', { n: summary.purchases })}</span></dd></div>
            <div><dt>{t('plan.P4.summary.back')}</dt><dd><span className="plan-summary-value">{summary.back}</span><span className="plan-summary__detail">{t('plan.P4.summary.backDetail')}</span></dd></div>
            <div><dt>{t('plan.P4.summary.actions')}</dt><dd><span className="plan-summary-value">{t('plan.P4.summary.actionsValue', { n: summary.actions })}</span><span className="plan-summary__detail">{t('plan.P4.summary.actionsDetail', { approvals: summary.approvals, reactive: summary.reactive })}</span></dd></div>
          </dl>
        </section>
      </main>
    </div>
  );
}

/**
 * Screen of a stream plan (P4 'I buy the kit and hire the trades'): the recorded run (StreamPlanRecorded) as soon as
 * liveScenarios.P4R is recorded and declared, otherwise the simulation below.
 */
export default function StreamPlanScreen({ plan, onBack, deployment = TESTNET_DEPLOYMENT, config = LIVE_SCENARIOS }) {
  const record = useMemo(() => p4RecordOf(deployment, config), [deployment, config]);
  const recorded = useMemo(() => p4RealRunView(record), [record]);
  if (recorded) return <StreamPlanRecorded record={record} view={recorded} onBack={onBack} title={t('plan.P4.name')} />;
  return <StreamPlanSimulate plan={plan} onBack={onBack} />;
}

/**
 * Simulate (no P4R recorded yet): the 'Simulated' badge, a clock that
 * moves one second at a time, the vault in test USDC, one card per step with its payment mode, its amount or cap, the
 * materials bought, the counter of an active stream and the pause of the landscaper ('Paused by Reactive · no
 * check-in'), then the list of the materials (delivered / to order). No Real run control exists here.
 */
function StreamPlanSimulate({ plan, onBack }) {
  const end = useMemo(() => streamPlanDuration(plan), [plan]);
  const [seconds, setSeconds] = useState(0);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playing) return undefined;
    const id = setInterval(() => setSeconds((s) => {
      if (s + 1 >= end) setPlaying(false);
      return Math.min(end, s + 1);
    }), 1000);
    return () => clearInterval(id);
  }, [playing, end]);
  const view = useMemo(() => streamPlanView(plan, seconds), [plan, seconds]);
  const restart = () => { setSeconds(0); setPlaying(true); };

  return (
    <div className="plan-page">
      <TopBar title={view.title} onBack={onBack} />
      <main className="plan-screen stream-plan">
        <div className="plan-head">
          <p className="plan-lead">{view.story}</p>
          <p className="stream-badge" role="note">
            <strong>{view.badge}</strong> · {t('plan.P4.badgeNote')}
          </p>
          <div className="stream-controls">
            <span className="stream-mode">{t('plan.P4.mode.simulate')}</span>
            <button type="button" className="primary" onClick={() => (view.finished ? restart() : setPlaying((p) => !p))}>
              {playing ? t('plan.P4.pause') : t('plan.P4.play')}
            </button>
            <button type="button" onClick={restart}>{t('plan.P4.restart')}</button>
            <a href="./pool-3d.html">{t('plan.P4.see3d')}</a>
          </div>
          <p className="stream-clock" aria-live="polite">{view.clockText} · {view.paidText} · {view.vaultText}</p>
        </div>
        <ol className="stream-steps" aria-label={t('plan.P4.steps.aria')}>
          <li key="deposit" className="stream-step state-done is-deposit" data-step="0">
            <div className="plan-card-head">
              <span className="plan-card-n">0</span>
              <h3 className="plan-card-title">{view.deposit.title}</h3>
            </div>
            <p className="plan-card-trade">{view.deposit.from} → {view.deposit.to} · {view.deposit.amount} {TEST_UNIT}</p>
            <p className="plan-card-badge" role="status"><strong>{view.badge}</strong> · {view.deposit.note}</p>
          </li>
          {view.steps.map((s) => (
            <li key={s.id} className={`stream-step state-${s.state}${s.paused ? ' is-paused' : ''}`}>
              <div className="plan-card-head">
                <span className="plan-card-n">{s.n}</span>
                <h3 className="plan-card-title">{s.label}</h3>
              </div>
              <p className="plan-card-trade">{s.trade} · {s.modeLabel} · {s.amountLabel}</p>
              {s.materialsText && <p className="plan-card-note">{s.materialsText}</p>}
              {s.counter && <p className="stream-counter" aria-label={t('plan.P4.counter.aria')}>{s.counter}</p>}
              <p className="plan-card-badge" role="status">{s.stateText}</p>
              {s.replacedText && <p className="plan-card-note">{s.replacedText}</p>}
            </li>
          ))}
        </ol>
        <h2 className="stream-materials-title">{t('plan.P4.materials.title')}</h2>
        <ul className="stream-materials" aria-label={t('plan.P4.materials.aria')}>
          {view.materials.map((m) => (
            <li key={m.id} className={m.delivered ? 'is-delivered' : 'is-to-order'}>
              {m.label} · {m.amountLabel} · step {m.step} · <strong>{m.status}</strong>
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}
