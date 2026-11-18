import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { runAudit } from '../logic/run-audit.js';
import { scenarioAudit } from '../logic/scenario-audit.js';
import { RECORDED_SNAPSHOT } from '../data/recorded-snapshot.js';
import TESTNET_DEPLOYMENT from '../../../../deployments/testnet.json' with { type: 'json' };
import OUTAGE_DEPLOYMENT from '../../../../deployments/testnet-outage.json' with { type: 'json' };
import DRY_DEPLOYMENT from '../../../../deployments/testnet-dry.json' with { type: 'json' };
import LIVE_SCENARIOS from '../../../../config/live-scenarios.json' with { type: 'json' };

/** Audit of a run: the pool project's recorded runs (P1, P4), or a 'What if…?' scenario's run (S1–S5, E1–E6). */
export function auditFor(scenarioId) {
  if (scenarioId === 'P1' || scenarioId === 'P4') return runAudit(TESTNET_DEPLOYMENT, scenarioId);
  return scenarioAudit({
    deployments: { main: TESTNET_DEPLOYMENT, e1: OUTAGE_DEPLOYMENT, e4: DRY_DEPLOYMENT },
    snapshot: RECORDED_SNAPSHOT, mapping: LIVE_SCENARIOS, scenarioId,
  });
}

const short = (h) => `${String(h).slice(0, 10)}…`;

/**
 * 'Audit this run' for a recorded real run (the pool project P1, P4, or a 'What if…?' scenario): a button, then a native modal <dialog>
 * (Escape or the backdrop closes it, focus back to the button) with who's who (contracts and wallets, copy buttons),
 * step by step who locked, who proved, who decided and where the money went, how to check it yourself and the JSON
 * download. Models: logic/run-audit.js (same as the 3D plan view) and logic/scenario-audit.js, public records only.
 */
export default function RunAudit({ scenarioId }) {
  const audit = useMemo(() => auditFor(scenarioId), [scenarioId]);
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(null);
  const dialog = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) {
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
  const copy = useCallback(async (address) => {
    try { await navigator.clipboard.writeText(address); setCopied(address); } catch { setCopied(null); }
    setTimeout(() => setCopied(null), 1500);
  }, []);
  const download = useCallback(() => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(audit.file.data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = audit.file.name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [audit]);
  if (!audit) return null;
  const tx = (l) => (
    <a className="proof-link" href={l.url} target="_blank" rel="noreferrer noopener" title={l.hash}>
      {short(l.hash)} · {l.explorer} <Icon name="external" size={12} />
    </a>
  );
  return (
    <>
      <button ref={trigger} type="button" className="run-audit-open" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="check" size={14} /> {t('audit.open')}
      </button>
      {open && (
        <dialog ref={dialog} className="help-dialog run-audit" aria-labelledby="run-audit-title"
          onCancel={(e) => { e.preventDefault(); close(); }}
          onClick={(e) => { if (e.target === dialog.current) close(); }}>
          <div className="help-body">
            <div className="help-head">
              <h2 id="run-audit-title">{t('audit.open')}</h2>
              <button type="button" className="ghost help-close" onClick={close} aria-label={t('common.close')}>
                <Icon name="cross" size={16} />
              </button>
            </div>
            <p className="run-audit-lead">{t('audit.lead', { date: audit.date ?? '', chains: audit.chains.join(' · ') })}</p>
            {audit.note && <p className="run-audit-lead">{audit.note}</p>}
            <h3>{t('audit.who')}</h3>
            <ul className="run-audit-who">
              {audit.who.map((w) => (
                <li key={`${w.chain}-${w.address}`}>
                  <span className="run-audit-who-label">{w.label}</span>
                  <a href={w.url} target="_blank" rel="noreferrer noopener"><code>{w.address}</code></a>
                  <button type="button" className="ghost run-audit-copy" onClick={() => copy(w.address)}>
                    {copied === w.address ? t('audit.copied') : t('audit.copy')}
                  </button>
                </li>
              ))}
            </ul>
            <h3>{t('audit.steps')}</h3>
            <ol className="run-audit-steps">
              {audit.steps.map((s, i) => (
                <li key={`${s.n}-${i}`} className={`run-audit-step is-${s.outcome}`}>
                  <div className="run-audit-step-head"><span className="run-audit-dot" aria-hidden="true" /><b>{s.n}. {s.title}</b> · {s.trade} · {s.amount}</div>
                  <ol className="run-audit-chain">
                    {s.links.map((l) => <li key={l.hash + l.role}><b>{l.role}</b> <span className="cell-note">{t('audit.by', { actor: l.actor })}</span> {tx(l)}</li>)}
                  </ol>
                  <p className="run-audit-result">{s.result}</p>
                </li>
              ))}
            </ol>
            {audit.purchases.length > 0 && (
              <>
                <h3>{t('audit.buys')}</h3>
                <ul className="run-audit-buys">
                  {audit.purchases.map((p) => <li key={p.label}>{p.label} · {p.amount} {p.link && tx(p.link)}</li>)}
                </ul>
              </>
            )}
            <h3>{t('audit.checks')}</h3>
            <ol className="run-audit-checks">
              {audit.checks.map((c) => (
                <li key={c.title}><b>{c.title}</b>: {c.text} {c.url && <a href={c.url} target="_blank" rel="noreferrer noopener">{t('audit.openLink')}</a>}</li>
              ))}
            </ol>
            <p><button type="button" className="primary" onClick={download}>{t('audit.download')}</button> <span className="cell-note">{audit.file.name}</span></p>
          </div>
        </dialog>
      )}
    </>
  );
}
