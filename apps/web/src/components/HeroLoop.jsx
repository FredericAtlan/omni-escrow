import { memo, useEffect, useMemo, useState } from 'react';
import { t } from '../copy/en.js';
import { actWindow, glowValues, heroPlan, HERO_NODES, NODE_H, NODE_W } from '../logic/hero-routes.js';

const NODE_IDS = Object.keys(HERO_NODES);
const TAIL = [0, 1, 2, 3];

function useReducedMotion() {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(query).matches);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined;
    const m = window.matchMedia(query);
    const on = () => setReduced(m.matches);
    m.addEventListener?.('change', on);
    return () => m.removeEventListener?.('change', on);
  }, []);
  return Boolean(reduced);
}

/**
 * Hero animation of the home page: the route of the selected scenario (logic/hero-routes.js), drawn in SVG over the
 * two chains, looping. A glowing token (SVG animateMotion with keyPoints, no JavaScript frame loop) runs from stop to
 * stop with a tail of fading dots; each node glows in the tone of what happens there (released, Reactive, locked,
 * refunded, rejected) and names it under its title. A card click changes the scenario: the SVG restarts (key).
 * Reduced motion: the static route, every node in its last tone, no token.
 */
function HeroLoop({ scenarioId = 'S1', name = '', outcome = '' }) {
  const reduced = useReducedMotion();
  const plan = useMemo(() => heroPlan(scenarioId), [scenarioId]);
  const dur = `${plan.cycle.toFixed(2)}s`;
  const motion = { dur, repeatCount: 'indefinite', path: plan.d, keyPoints: plan.keyPoints, keyTimes: plan.keyTimes, calcMode: 'linear' };
  const fade = { attributeName: 'opacity', dur, repeatCount: 'indefinite', keyTimes: '0;0.02;0.97;1' };
  return (
    <figure className="lp-loop" role="img" aria-label={t('hero.aria', { id: plan.id, name, outcome })}>
      <svg key={plan.id} viewBox="0 0 560 210" className="lp-loop-svg" aria-hidden="true">
        <defs>
          <radialGradient id="lp-token-glow">
            <stop offset="0%" className="lp-token-core" />
            <stop offset="100%" className="lp-token-fade" />
          </radialGradient>
        </defs>
        <rect x="4" y="4" width="388" height="202" rx="8" className="lp-band is-sepolia" />
        <rect x="400" y="4" width="156" height="202" rx="8" className="lp-band is-lasna" />
        <line x1="396" y1="8" x2="396" y2="202" className="lp-horizon" />
        <text x="14" y="20" className="lp-band-label">{t('hero.band.sepolia')}</text>
        <text x="410" y="20" className="lp-band-label is-lasna">{t('hero.band.lasna')}</text>
        <path d={plan.d} className="lp-rail" />
        <path d={plan.d} className="lp-flow" />
        {NODE_IDS.map((id) => {
          const n = HERO_NODES[id];
          const visit = plan.nodes[id];
          return (
            <g key={id} className={`lp-node is-${n.chain}${visit ? '' : ' is-idle'}`} transform={`translate(${n.x} ${n.y})`}>
              {visit && visit.arrivals.map((a, i) => {
                const g = glowValues(a.at, a.last);
                return (
                  <rect key={i} width={NODE_W} height={NODE_H} rx="6" className={`lp-node-glow tone-${a.tone}`} opacity={reduced && i === visit.arrivals.length - 1 ? 0.6 : 0}>
                    {!reduced && <animate attributeName="opacity" dur={dur} repeatCount="indefinite" calcMode="linear" keyTimes={g.keyTimes} values={g.values} />}
                  </rect>
                );
              })}
              <rect width={NODE_W} height={NODE_H} rx="6" className="lp-node-box" />
              <text x={NODE_W / 2} y="19" className="lp-node-label">{t(`hero.node.${id}`)}</text>
              {visit ? visit.acts.map((a, i) => {
                const w = actWindow(visit.acts, i);
                const shown = reduced ? (i === visit.acts.length - 1 ? 1 : 0) : Number(w.values.split(';')[0]);
                return (
                  <text key={i} x={NODE_W / 2} y="34" className={`lp-node-step tone-${visit.arrivals[i].tone}`} opacity={shown}>
                    {a.text}
                    {!reduced && <animate attributeName="opacity" dur={dur} repeatCount="indefinite" calcMode="discrete" keyTimes={w.keyTimes} values={w.values} />}
                  </text>
                );
              }) : <text x={NODE_W / 2} y="34" className="lp-node-step">—</text>}
            </g>
          );
        })}
        {!reduced && Array.from({ length: plan.tokens }, (_, k) => {
          const begin = `${(k * 0.35).toFixed(2)}s`;
          return (
            <g key={k} opacity="0">
              {TAIL.map((d) => (
                <circle key={d} r={3.6 - d * 0.6} className={`lp-tail-dot tone-${plan.endTone}`} opacity={0.7 - d * 0.15}>
                  <animateMotion {...motion} begin={`${(k * 0.35 + (d + 1) * 0.09).toFixed(2)}s`} />
                </circle>
              ))}
              <g className="lp-token">
                <circle r="16" fill="url(#lp-token-glow)" />
                <circle r="4.5" className="lp-token-dot" />
                <animateMotion {...motion} begin={begin} />
              </g>
              <animate {...fade} values="0;1;1;0" begin={begin} />
            </g>
          );
        })}
      </svg>
      <figcaption className="lp-loop-caption">
        <span className="lp-loop-id">{plan.id}</span> <span className="lp-loop-name">{name}</span> <span className="lp-loop-sep">·</span> <span className={`lp-loop-outcome tone-${plan.endTone}`}>{outcome}</span>
        <span className="lp-loop-hint"> {t('hero.hint')}</span>
      </figcaption>
    </figure>
  );
}

export default memo(HeroLoop);
