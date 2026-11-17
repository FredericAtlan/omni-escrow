import { useEffect, useMemo, useState } from 'react';
import TopBar from './TopBar.jsx';
import { t } from '../copy/en.js';
import { streamPlanDuration, streamPlanView } from '../logic/stream-plan.js';
import '../plan.css';

/**
 * Screen of a stream plan (P4 'I buy the kit and hire the trades'), Simulate only: the 'Simulated' badge, a clock that
 * moves one second at a time, the vault in test USDC, one card per step with its payment mode, its amount or cap, the
 * materials bought, the counter of an active stream and the pause of the landscaper ('Paused by Reactive · no
 * check-in'), then the list of the materials (delivered / to order). No Real run control exists here.
 */
export default function StreamPlanScreen({ plan, onBack }) {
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
