import { memo } from 'react';
import Icon from './Icon.jsx';
import HelpButton from './HelpButton.jsx';
import BoardsBar from './BoardsBar.jsx';
import WalletButton from './WalletButton.jsx';
import NotificationBell from './NotificationBell.jsx';
import { t } from '../copy/en.js';

/**
 * Telemetry top bar, on every page: logo and product
 * name (the promise in its tooltip) with a short subtitle, the help '?' next to it (HelpButton.jsx) and the architecture boards (BoardsBar.jsx), 'Home' back to the home screen, the screen title
 * (a node: scenario id pill + name, truncated with an ellipsis), the chains pill 'Sepolia ⇄ Lasna', a right-hand
 * slot (data-source pill, tour timer), the notification bell (NotificationBell.jsx), then 'Connect your wallet' (WalletButton.jsx, one connection for the whole
 * app).
 * Height unchanged (styles.css: 56 px up to 1280 px, 72 px beyond), the graph fit (logic/graph-fit.js) relies on it.
 */
function TopBar({ title = null, onBack = null, children = null }) {
  return (
    <header className={`topbar hud-topbar${title ? ' has-title' : ''}`}>
      <div className="brand">
        <img className="brand-logo" src={`${import.meta.env.BASE_URL}logo.svg`} alt="" width="32" height="32" />
        <span className="brand-name" title={t('app.promise')}>{t('app.name')}</span>
        <span className="hud-subtitle">{t('app.subtitle')}</span>
        <HelpButton />
        <BoardsBar />
      </div>
      {onBack && (
        <button type="button" className="ghost back" onClick={onBack}>
          <Icon name="back" size={14} /> {t('app.back')}
        </button>
      )}
      {title && <h1 className="topbar-title">{title}</h1>}
      <div className="hud-telemetry">
        <span className="hud-chains" title={t('app.chains.aria')} aria-label={t('app.chains.aria')} role="img">
          <span aria-hidden="true">{t('app.chains')}</span>
        </span>
      </div>
      {children && <div className="topbar-side">{children}</div>}
      <div className="topbar-account">
        <NotificationBell />
        <WalletButton />
      </div>
    </header>
  );
}

export default memo(TopBar);
