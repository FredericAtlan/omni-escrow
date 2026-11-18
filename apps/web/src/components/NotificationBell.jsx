import { memo, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import Icon from './Icon.jsx';
import NotifyToggle from './NotifyToggle.jsx';
import { t } from '../copy/en.js';
import { badgeText, notificationCenter } from '../logic/notification-center.js';

const time = (ms) => new Date(ms).toISOString().slice(11, 16);

/**
 * Bell of the top bar (every page): the number of unread notifications on it; a click opens the list of this visit's
 * notifications (newest first) and, at its foot, the opt-in of the browser notifications (NotifyToggle.jsx). Opening
 * the list reads them. Escape or a click outside closes it and the focus goes back to the bell.
 */
function NotificationBell({ center = notificationCenter }) {
  const { notes, unread } = useSyncExternalStore(center.subscribe, center.snapshot, center.snapshot);
  const [open, setOpen] = useState(false);
  // Phone: the list is fixed under the bell (the bar wraps on two lines there), styles.css --bell-top.
  const [top, setTop] = useState(null);
  const root = useRef(null);
  const trigger = useRef(null);
  const listId = useId();
  const close = useCallback((refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    center.markRead();
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const onDown = (e) => { if (root.current && !root.current.contains(e.target)) close(false); };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, [open, close, center, notes]);
  const badge = badgeText(unread);
  const label = unread > 0 ? t('notify.bell.unread', { n: unread }) : t('notify.bell');
  return (
    <div className="notify-bell" ref={root}>
      <button ref={trigger} type="button" className="notify-bell-trigger" aria-label={label} title={label}
        aria-haspopup="true" aria-expanded={open} aria-controls={listId} onClick={() => {
          setTop(Math.round((trigger.current?.getBoundingClientRect().bottom ?? 58) + 6));
          setOpen((o) => !o);
        }}>
        <Icon name="bell" size={16} />
        {badge && <span className="notify-bell-badge" aria-hidden="true">{badge}</span>}
      </button>
      {open && (
        <div id={listId} className="notify-bell-panel" role="region" aria-label={t('notify.bell.title')} style={top === null ? undefined : { '--bell-top': `${top}px` }}>
          <p className="notify-bell-title">{t('notify.bell.title')}</p>
          {notes.length === 0 ? (
            <p className="notify-bell-empty">{t('notify.bell.empty')}</p>
          ) : (
            <ol className="notify-bell-list">
              {notes.map((n) => (
                <li key={n.tag}>
                  <span className="notify-bell-note-title">{n.title}</span>
                  {n.body && <span className="notify-bell-note-body">{n.body}</span>}
                  <time dateTime={new Date(n.at).toISOString()}>{time(n.at)} UTC</time>
                </li>
              ))}
            </ol>
          )}
          <div className="notify-bell-foot"><NotifyToggle /></div>
        </div>
      )}
    </div>
  );
}

export default memo(NotificationBell);
