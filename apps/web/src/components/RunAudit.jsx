import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { runAudit, whoGroupsOf } from '../logic/run-audit.js';
import { balanceView, runBalance } from '../logic/run-balance.js';
import { testAmount } from '../logic/token-amount.js';
import { auditFocus, isReactiveLink } from '../logic/step-cursor.js';
import { scenarioAudit } from '../logic/scenario-audit.js';
import { FROM_3D_TAB } from '../pool3d/cockpit-links.js';
import { RECORDED_SNAPSHOT } from '../data/recorded-snapshot.js';
import { recordedRegistryOf } from '../data/recorded-registry.js';
import OUTAGE_DEPLOYMENT from '../../../../deployments/testnet-outage.json' with { type: 'json' };
import DRY_DEPLOYMENT from '../../../../deployments/testnet-dry.json' with { type: 'json' };
import LIVE_SCENARIOS from '../../../../config/live-scenarios.json' with { type: 'json' };

/** Audit of a run: the pool project's recorded runs (P1, P4), or a 'What if…?' scenario's run (S1–S5, E1–E6). */
export function auditFor(scenarioId) {
  // Each recorded run on the contracts it was made on (v2 archive once v3 is live, phase 2), with the recorded snapshot
  // to trace each payment to its Reactive callback on Sepolia (3.4, 20/11).
  if (scenarioId === 'P1' || scenarioId === 'P4') return runAudit(recordedRegistryOf(scenarioId), scenarioId, RECORDED_SNAPSHOT);
  return scenarioAudit({
    deployments: { main: recordedRegistryOf(scenarioId), e1: OUTAGE_DEPLOYMENT, e4: DRY_DEPLOYMENT },
    snapshot: RECORDED_SNAPSHOT, mapping: LIVE_SCENARIOS, scenarioId,
  });
}

const short = (h) => `${String(h).slice(0, 10)}…`;

/** An address of the who's who as a link to its explorer (full address in the title). */
const addr = (w) => (
  <a className="proof-link" href={w.url} target="_blank" rel="noreferrer noopener" title={w.address}><code>{short(w.address)}</code></a>
);

/** A copy text with React nodes in its {placeholders}. */
function fill(text, nodes) {
  return text.split(/(\{\w+\})/).map((part, i) => {
    const m = /^\{(\w+)\}$/.exec(part);
    return m && nodes[m[1]] !== undefined ? <span key={i}>{nodes[m[1]]}</span> : part;
  });
}

/** Saves the JSON of an audit (audit.file: { name, data }) as a file of the visitor's. */
export function downloadAuditFile(file) {
  if (!file) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(file.data, null, 2)], { type: 'application/json' }));
  const a = document.createElement('a'); a.href = url; a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * 'Audit this run' for a recorded real run (the pool project P1, P4, or a 'What if…?' scenario): a button, then a native modal <dialog>
 * (Escape or the backdrop closes it, focus back to the button) with who's who (contracts and wallets, copy buttons),
 * step by step who locked, who proved, who decided and where the money went, how to check it yourself and the JSON
 * download. Models: logic/run-audit.js (same as the 3D plan view) and logic/scenario-audit.js, public records only.
 * Reactive's own transactions are marked (⚡). autoOpen opens the window on arrival (?audit=1); for P1 and P4 the
 * step named by the 3D page (focusStep), or else the first step Reactive settled, is highlighted. The window always
 * opens at its beginning (who's who, then the steps in order); a link jumps to the step seen in 3D. Opened by the 3D
 * page (a tab named FROM_3D_TAB), it offers to go back to the 3D: the tab closes, the 3D is where it was left.
 * label and className replace the text and the class of the button (the 'Proof' button of the trio).
 * audit (with title) shows an audit built elsewhere: a run played with the visitor's wallet (logic/wallet-run-audit.js).
 */
export default function RunAudit({ scenarioId, audit: given = null, title = null, autoOpen = false, focusStep = null, label = null, className = 'run-audit-open' }) {
  const audit = useMemo(() => given ?? auditFor(scenarioId), [given, scenarioId]);
  // Where every cent went (P1, P4 recorded runs only): record, cross-checked against the indexed events of the snapshot.
  const balance = useMemo(() => (given || (scenarioId !== 'P1' && scenarioId !== 'P4') ? null
    : balanceView(runBalance(recordedRegistryOf(scenarioId), scenarioId, RECORDED_SNAPSHOT), { amount: testAmount, t })), [given, scenarioId]);
  const focus = useMemo(() => (scenarioId === 'P1' || scenarioId === 'P4' ? auditFocus(audit, scenarioId, focusStep) : []), [audit, scenarioId, focusStep]);
  const [open, setOpen] = useState(Boolean(autoOpen));
  const [copied, setCopied] = useState(null);
  const dialog = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    const el = dialog.current;
    if (open && el && !el.open) {
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
      // Always from the beginning: who's who, then the steps in order (the step seen in 3D is one click away).
      el.scrollTop = 0;
    }
  }, [open]);
  // Who's who in two lists, contracts then wallets, as in the 3D page; with one wallet per role, the honest note.
  const whoGroups = useMemo(() => whoGroupsOf(audit?.who ?? []), [audit]);
  const fromThreeD = (scenarioId === 'P1' || scenarioId === 'P4') && typeof window !== 'undefined' && window.name === FROM_3D_TAB;
  const backToThreeD = useCallback(() => {
    window.close();
    // A tab the browser will not close (opened another way): go to the same project in 3D instead.
    setTimeout(() => { if (!window.closed) window.location.href = `./pool-3d.html?scenario=${scenarioId}&view=3d`; }, 200);
  }, [scenarioId]);
  const jumpToFocus = useCallback(() => {
    dialog.current?.querySelector('.run-audit-step.is-focus')?.scrollIntoView({ block: 'center' });
  }, []);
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
  const download = useCallback(() => downloadAuditFile(audit?.file), [audit]);
  if (!audit) return null;
  const tx = (l) => (
    <a className="proof-link" href={l.url} target="_blank" rel="noreferrer noopener" title={l.hash}>
      {short(l.hash)} · {l.explorer} <Icon name="external" size={12} />
    </a>
  );
  return (
    <>
      <button ref={trigger} type="button" className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <Icon name="check" size={14} /> {label ?? t('audit.open')}
      </button>
      {open && (
        <dialog ref={dialog} className="help-dialog run-audit" aria-labelledby="run-audit-title"
          onCancel={(e) => { e.preventDefault(); close(); }}
          onClick={(e) => { if (e.target === dialog.current) close(); }}>
          <div className="help-body">
            <div className="help-head">
              <h2 id="run-audit-title">{title ?? t('audit.open')}</h2>
              <button type="button" className="ghost help-close" onClick={close} aria-label={t('common.close')}>
                <Icon name="cross" size={16} />
              </button>
            </div>
            {fromThreeD && (
              <p className="run-audit-back"><button type="button" className="primary" onClick={backToThreeD}>{t('audit.back3d')}</button></p>
            )}
            <p className="run-audit-lead">{t('audit.lead', { date: audit.date ?? '', chains: audit.chains.join(' · ') })}</p>
            {focusStep !== null && focus.length > 0 && (
              <p className="run-audit-jump"><button type="button" className="ghost" onClick={jumpToFocus}>{fromThreeD ? t('audit.jump3d', { n: focusStep }) : t('audit.jumpStep', { n: focusStep })}</button></p>
            )}
            {audit.note && <p className="run-audit-lead">{audit.note}</p>}
            <h3>{t('audit.who')}</h3>
            {whoGroups.map((g) => (
              <div key={g.key} className="run-audit-who-group">
                {g.title && <h4>{g.title}</h4>}
                <ul className="run-audit-who">
                  {g.items.map((w) => (
                    <li key={`${w.chain}-${w.address}`}>
                      <span className="run-audit-who-label">{w.label}</span>
                      <a href={w.url} target="_blank" rel="noreferrer noopener"><code>{w.address}</code></a>
                      <span className="cell-note">{w.chain === 'lasna' ? 'Reactscan' : 'Etherscan'}</span>
                      <button type="button" className="ghost run-audit-copy" onClick={() => copy(w.address)}>
                        {copied === w.address ? t('audit.copied') : t('audit.copy')}
                      </button>
                    </li>
                  ))}
                </ul>
                {g.note && <p className="cell-note run-audit-who-note">{g.note}</p>}
              </div>
            ))}
            {audit.origin?.proxy && audit.origin.reactive && (
              <section className="run-audit-origin" aria-labelledby="run-audit-origin-title">
                <h3 id="run-audit-origin-title">{t('audit.origin')}</h3>
                <p className="run-audit-result">
                  {fill(t('audit.originProxy'), { proxy: addr(audit.origin.proxy), reactive: addr(audit.origin.reactive) })}
                </p>
                <p className="run-audit-result">{t('audit.originManual')}</p>
                {audit.origin.approver?.item && (
                  <p className="run-audit-result">{fill(t('audit.originApprover'), { approver: addr(audit.origin.approver.item) })}</p>
                )}
                <p className={`run-audit-balance-verdict ${audit.origin.byReactive === audit.origin.tasks ? 'is-ok' : ''}`}>
                  <Icon name="check" size={14} /> {t('audit.originCount', audit.origin)}
                  {audit.origin.byWallet > 0 && ` ${t('audit.originWallet', { n: audit.origin.byWallet })}`}
                  {audit.origin.unknown > 0 && ` ${t('audit.originUnknown', { n: audit.origin.unknown })}`}
                </p>
                <p className="run-audit-result">{t('audit.originCheck')}</p>
              </section>
            )}
            <h3>{t('audit.steps')}</h3>
            <ol className="run-audit-steps">
              {audit.steps.map((s, i) => (
                <li key={`${s.n}-${i}`} className={`run-audit-step is-${s.outcome}${focus.includes(i) ? ' is-focus' : ''}`}>
                  <div className="run-audit-step-head"><span className="run-audit-dot" aria-hidden="true" /><b>{s.n}. {s.title}</b> · {s.trade} · {s.amount}</div>
                  <ol className="run-audit-chain">
                    {s.links.map((l) => (
                      <li key={l.hash + l.role} className={isReactiveLink(l) ? 'is-reactive' : undefined}>
                        {isReactiveLink(l) && <span className="run-audit-bolt" aria-hidden="true">⚡ </span>}
                        <b>{l.role}</b> <span className="cell-note">{t('audit.by', { actor: l.actor })}</span> {tx(l)}
                      </li>
                    ))}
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
            {balance && (
              <section className="run-audit-balance" aria-labelledby="run-audit-balance-title">
                <h3 id="run-audit-balance-title">{t('audit.balance')}</h3>
                <table className="run-audit-balance-table">
                  <tbody>
                    {balance.rows.map((r) => (
                      <tr key={r.key} className={`is-${r.key}`}><th scope="row">{r.label}</th><td>{r.value}</td></tr>
                    ))}
                  </tbody>
                </table>
                <p className={`run-audit-balance-verdict ${balance.ok ? 'is-ok' : 'is-ko'}`} role={balance.ok ? undefined : 'alert'}>
                  <Icon name={balance.ok ? 'check' : 'cross'} size={14} /> {balance.verdict}
                </p>
                {balance.mismatches.length > 0 && (
                  <ul className="run-audit-balance-mismatches">{balance.mismatches.map((m) => <li key={m}>{m}</li>)}</ul>
                )}
                {balance.notes.map((n) => <p key={n} className="run-audit-result">{n}</p>)}
                <p className="run-audit-result">{balance.recount}</p>
                <p className="run-audit-balance-command">
                  <code>{balance.command}</code>
                  <button type="button" className="ghost run-audit-copy" onClick={() => copy(balance.command)}>
                    {copied === balance.command ? t('audit.copied') : t('audit.copy')}
                  </button>
                </p>
              </section>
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
