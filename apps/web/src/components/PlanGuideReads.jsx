import { useEffect, useState } from 'react';
import Icon from './Icon.jsx';
import { t } from '../copy/en.js';
import { nextReadIn } from '../logic/plan-guide.js';

/** 'Next reload: chain in 3 s · index in 11 s', ticking every second from the time of the last reads. */
export default function PlanGuideReads({ reads }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  if (!reads) return null;
  const chain = !reads.connected ? t('plan.guide.next.noWallet')
    : (() => { const s = nextReadIn(reads.chainReadAt, reads.chainMs, now); return s === null ? t('plan.guide.next.chainNow') : t('plan.guide.next.chain', { s }); })();
  const index = reads.indexDone ? t('plan.guide.next.indexDone')
    : (() => { const s = nextReadIn(reads.indexReadAt, reads.indexMs, now); return s === null ? t('plan.guide.next.indexNow') : t('plan.guide.next.index', { s }); })();
  return (
    <p className="plan-guide-next" role="timer" aria-live="off">
      <Icon name="clock" size={14} /> <b>{t('plan.guide.next')}</b>: <span>{chain}</span> · <span>{index}</span>
    </p>
  );
}
