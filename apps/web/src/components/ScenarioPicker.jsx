import { memo, useCallback, useEffect, useState } from 'react';
import ScenarioCard from './ScenarioCard.jsx';
import HeroLoop from './HeroLoop.jsx';
import { MeasuredHero } from './MeasuredLine.jsx';
import { t } from '../copy/en.js';
import { groupScenarios, idList, isPlayed, splitPromise } from '../logic/picker.js';
import { cardCopy, scenarioById, SCENARIOS } from '../logic/scenarios.js';
import '../launchpad.css';

// Three sections told by outcome (logic/picker.js SCENARIO_GROUPS): it does what it promises, someone cheats, the
// network fails. The ids S1…E6 stay those of the catalog.
// Hero figures: scenarios replayed on-chain (from the live record), failure modes survived (the 'failure' section),
// humans needed to release or refund (none).
const STATS = ['replayed', 'failures', 'humans'];

const GROUPS = groupScenarios(SCENARIOS);

/**
 * Home page, 'Launchpad': a hero with the promise, three figures and the animated cross-chain loop (HeroLoop,
 * SVG), then the 11 scenario cards in three sections (it does what it promises, someone cheats, the network fails). Everything starts from a card: 'Test
 * with your wallet', 'See the real run with proof', 'See the simulation' (the hero has no second entry point; the
 * tour stays reachable at #/tour). A card body shows its route in the hero animation (HeroLoop, logic/hero-routes.js);
 * onOpen(id, mode): the card's buttons open the modes ('See the simulation' opens Simulate). focusId: the scenario the
 * visitor comes back from (its card scrolled into view and shown in the hero animation).
 */
function ScenarioPicker({ onOpen, liveScenarios = null, focusId = null }) {
  const promise = splitPromise(t('app.promise'));
  // Without the live record, the first figure falls back to the catalog size, labelled 'scenarios' (never a claim).
  const played = liveScenarios ? SCENARIOS.filter((s) => isPlayed(s, liveScenarios)).length : null;
  const failures = GROUPS.find((g) => g.id === 'failure')?.list.length ?? 0;
  const statLabel = (k) => t(k === 'replayed' && played === null ? 'hero.stat.replayed.labelOffline' : `hero.stat.${k}.label`);
  const [heroId, setHeroId] = useState(() => (focusId && scenarioById(focusId) ? focusId : 'S1'));
  // Back from a scenario: its card in view again, its route in the hero animation (the recording picks up where it was).
  useEffect(() => {
    if (!focusId) return;
    document.querySelector(`[data-scenario="${focusId}"]`)?.scrollIntoView({ block: 'center' });
  }, [focusId]);
  const heroCopy = cardCopy(scenarioById(heroId) ?? SCENARIOS[0]);
  // Card click: its route in the hero animation, which stays in view (sticky strip above the cards).
  const select = useCallback((id) => {
    setHeroId(id);
  }, []);
  const toCards = useCallback(() => {
    document.getElementById('lp-catalog-title')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  return (
    <main className="launchpad">
      <div className="lp-inner">
        <section className="lp-hero" aria-labelledby="lp-title">
          <div className="lp-hero-text">
            <p className="lp-eyebrow">{t('picker.hero.eyebrow')}</p>
            <h1 id="lp-title" className="lp-title">
              {promise.lead && <>{promise.lead} </>}
              <span className="lp-title-glow">{promise.highlight}</span>
            </h1>
            <p className="lp-subtitle">{t('picker.subtitle')}</p>
            <ul className="lp-stats" aria-label={t('hero.stats.aria')}>
              {STATS.map((k) => (
                <li key={k} className="lp-stat">
                  <span className="lp-stat-value">{t(`hero.stat.${k}.value`, { played: played ?? SCENARIOS.length, failures })}</span>
                  <span className="lp-stat-label">{statLabel(k)}</span>
                </li>
              ))}
            </ul>
            <MeasuredHero />
            <button type="button" className="lp-scroll" onClick={toCards}>
              {t('hero.toCards')} <span aria-hidden="true">↓</span>
            </button>
          </div>
        </section>
        {/* The animation stays in view (sticky strip) while the cards scroll under it: a card click shows its route. */}
        <div className="lp-dock">
          <HeroLoop scenarioId={heroId} name={heroCopy.name} outcome={heroCopy.outcome} />
        </div>
        <section className="lp-catalog" aria-labelledby="lp-catalog-title">
          <div className="lp-catalog-head">
            <h2 id="lp-catalog-title" className="lp-catalog-title visually-hidden">{t('picker.title')}</h2>
          </div>
          {GROUPS.map(({ id, list }) => {
            if (!list.length) return null;
            const g = { id, titleKey: `picker.group.${id}`, noteKey: `picker.group.${id}.note` };
            return (
              <section key={g.id} className={`lp-group is-${g.id}`} aria-labelledby={`lp-group-${g.id}`}>
                <h3 id={`lp-group-${g.id}`} className="lp-group-title">
                  {t(g.titleKey)} <span className="lp-group-range">{idList(list)}</span>
                  <span className="lp-group-note">{t(g.noteKey)}</span>
                </h3>
                <ul className={`lp-grid${list.length < 4 ? ' is-few' : ''}`}>
                  {list.map((s) => (
                    <ScenarioCard key={s.id} scenario={s} played={liveScenarios ? isPlayed(s, liveScenarios) : undefined} onOpen={onOpen} selected={s.id === heroId} onSelect={select} />
                  ))}
                </ul>
              </section>
            );
          })}
        </section>
      </div>
    </main>
  );
}

export default memo(ScenarioPicker);
