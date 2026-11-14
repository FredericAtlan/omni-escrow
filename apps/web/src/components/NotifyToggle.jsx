// Opt-in of the real browser notifications (logic/browser-notify.js). Asking needs a click (browser rule).
import { memo, useState } from 'react';
import { t } from '../copy/en.js';
import { notificationSupport } from '../logic/browser-notify.js';
import Icon from './Icon.jsx';

function NotifyToggle() {
  const [state, setState] = useState(() => notificationSupport());
  if (state === 'unsupported') return <p className="notify-toggle is-muted">{t('notify.unsupported')}</p>;
  if (state === 'granted') return <p className="notify-toggle"><Icon name="bell" size={12} /> {t('notify.on')}</p>;
  if (state === 'denied') return <p className="notify-toggle is-muted">{t('notify.denied')}</p>;
  const ask = async () => {
    try { await window.Notification.requestPermission(); } catch { /* old Safari: callback form, state re-read below */ }
    setState(notificationSupport());
  };
  return (
    <button type="button" className="notify-toggle ghost" onClick={ask}>
      <Icon name="bell" size={12} /> {t('notify.enable')}
    </button>
  );
}

export default memo(NotifyToggle);
