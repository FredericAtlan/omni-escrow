import { useEffect, useRef, useState } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { TEST_UNIT } from '../logic/token-amount.js';
import '../signed-plan-howto.css';

/** Copy text with its key words between double asterisks: those words in bold (no HTML from the copy). */
const emphasized = (text) => text.split('**').map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part));

// Sections of the help, in order: each has a title key and paragraph keys (copy/signed/form.js, signed.howto.*).
const SECTIONS = Object.freeze([
  { key: 'clock', paragraphs: ['clock'] },
  { key: 'dates', paragraphs: ['planned', 'final'] },
  { key: 'penalty', paragraphs: ['ladder'] },
]);
const EXAMPLE_ROWS = Object.freeze(['onTime', 'first', 'second', 'never']);
const GOOD_TO_KNOW = Object.freeze(['cap', 'approval', 'minimum', 'wallets']);

/**
 * 'How to use' of the signed plan: a button and a panel that slides in from the right, over the page, which explains
 * the two dates, the penalty ladder (with a worked example) and a quick test. Not modal: the form stays usable while
 * it is open. Escape or the close button closes it and puts the focus back on the button.
 */
export default function SignedPlanHowTo() {
  const [open, setOpen] = useState(false);
  const opener = useRef(null);
  const closer = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    closer.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setOpen(false);
        opener.current?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <>
      <button
        ref={opener}
        type="button"
        className="ghost signed-howto-open"
        aria-expanded={open}
        aria-controls="signed-howto"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="help" size={14} /> {t('signed.howto.button')}
      </button>
      <aside id="signed-howto" className={`signed-howto${open ? ' is-open' : ''}`} aria-label={t('signed.howto.title')} inert={!open}>
        <header className="signed-howto-head">
          <h2>{t('signed.howto.title')}</h2>
          <button ref={closer} type="button" className="ghost signed-howto-close" onClick={() => { setOpen(false); opener.current?.focus(); }} aria-label={t('signed.howto.close')}>
            <Icon name="cross" size={14} />
          </button>
        </header>
        {SECTIONS.map((s) => (
          <section key={s.key}>
            <h3>{t(`signed.howto.${s.key}.title`)}</h3>
            {s.paragraphs.map((p) => <p key={p}>{emphasized(t(`signed.howto.${s.key}.${p}`))}</p>)}
          </section>
        ))}
        <section>
          <h3>{t('signed.howto.example.title')}</h3>
          <p>{t('signed.howto.example.setup')}</p>
          <table className="signed-howto-table">
            <caption>{t('signed.howto.example.unit', { unit: TEST_UNIT })}</caption>
            <thead>
              <tr>
                <th scope="col">{t('signed.howto.example.col.when')}</th>
                <th scope="col">{t('signed.howto.example.col.trade')}</th>
                <th scope="col">{t('signed.howto.example.col.back')}</th>
              </tr>
            </thead>
            <tbody>
              {EXAMPLE_ROWS.map((r) => (
                <tr key={r}>
                  <th scope="row">{t(`signed.howto.example.${r}.when`)}</th>
                  <td>{t(`signed.howto.example.${r}.trade`)}</td>
                  <td>{t(`signed.howto.example.${r}.back`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section>
          <h3>{t('signed.howto.know.title')}</h3>
          <ul>{GOOD_TO_KNOW.map((k) => <li key={k}>{t(`signed.howto.know.${k}`)}</li>)}</ul>
        </section>
        <section>
          <h3>{t('signed.howto.quick.title')}</h3>
          <p>{t('signed.howto.quick.body')}</p>
        </section>
      </aside>
    </>
  );
}
