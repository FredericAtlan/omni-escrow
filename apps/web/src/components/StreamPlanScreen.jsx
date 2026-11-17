import { useEffect, useMemo, useState } from 'react';
import TopBar from './TopBar.jsx';
import { t } from '../copy/en.js';
import { p4RealRunView, p4RecordOf, streamPlanDuration, streamPlanView } from '../logic/stream-plan.js';
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json';
import LIVE_SCENARIOS from '../../../../config/live-scenarios.json';
import '../plan.css';

/**
 * Recorded run of P4 (liveScenarios.P4R, declared by config/live-scenarios.json): badge 'Real run', the 8 recorded
 * steps with their proof links (logic/explorers.js, read through logic/stream-plan.js), trade labels only (no address).
 */
export function StreamPlanRecorded({ view, onBack, title }) {
  return (
    <div className="plan-page">
      <TopBar title={title} onBack={onBack} />
      <main className="plan-screen stream-plan stream-recorded">
        <div className="plan-head">
          <p className="stream-badge" role="note"><strong>{view.badge}</strong> · {view.note}</p>
          <div className="stream-controls"><a href="./pool-3d.html">{t('plan.P4.see3d')}</a></div>
        </div>
        <ol className="stream-steps" aria-label={t('plan.P4.steps.aria')}>
          {view.steps.map((s) => (
            <li key={s.id} className="stream-step">
              <div className="plan-card-head">
                <span className="plan-card-n">{s.n}</span>
                <h3 className="plan-card-title">{s.label}</h3>
              </div>
              <p className="plan-card-trade">{s.trade} · {s.modeLabel} · {s.amountLabel}</p>
              <p className="plan-card-badge" role="status">{s.stateText}</p>
              {s.streams.map((st, i) => (
                <p key={i} className="plan-card-note">
                  {st.label} · {st.paid}{st.pausedText ? ` · ${st.pausedText}` : ''}
                  {st.proofs.map((p, i) => <span key={`${i}-${p.label}`}> · <a href={p.url} target="_blank" rel="noreferrer">{p.label}</a></span>)}
                </p>
              ))}
              {s.proofs.length > 0 && (
                <p className="plan-card-note">
                  {s.proofs.map((p, i) => <span key={`${i}-${p.label}`}>{i ? ' · ' : ''}<a href={p.url} target="_blank" rel="noreferrer">{p.label}</a></span>)}
                </p>
              )}
            </li>
          ))}
        </ol>
        <h2 className="stream-materials-title">{t('plan.P4.materials.title')}</h2>
        <ul className="stream-materials" aria-label={t('plan.P4.materials.aria')}>
          {view.materials.map((m) => (
            <li key={m.id} className="is-delivered">
              {m.label} · {m.amountLabel} · step {m.step}
              {m.proof && <> · <a href={m.proof.url} target="_blank" rel="noreferrer">{m.proof.label}</a></>}
            </li>
          ))}
        </ul>
      </main>
    </div>
  );
}

/**
 * Screen of a stream plan (P4 'I buy the kit and hire the trades'): the recorded run (StreamPlanRecorded) as soon as
 * liveScenarios.P4R is recorded and declared, otherwise the simulation below.
 */
export default function StreamPlanScreen({ plan, onBack, deployment = TESTNET_DEPLOYMENT, config = LIVE_SCENARIOS }) {
  const recorded = useMemo(() => p4RealRunView(p4RecordOf(deployment, config)), [deployment, config]);
  if (recorded) return <StreamPlanRecorded view={recorded} onBack={onBack} title={t('plan.P4.name')} />;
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
