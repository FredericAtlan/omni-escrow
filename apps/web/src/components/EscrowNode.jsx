import { memo } from 'react';
import { Handle, Position } from '@xyflow/react';
import Icon from './Icon.jsx';
import LasnaRadar from './LasnaRadar.jsx';
import VaultLock from './VaultLock.jsx';
import { t } from '../copy/en.js';
import { shownEscrowId } from '../logic/stacks.js';
import { NODE_FONT_PX, NODE_HEIGHT, NODE_LABEL_FONT_PX, NODE_WIDTH } from '../logic/graph-fit.js';
import { MOBILE_NODE_HEIGHT, MOBILE_NODE_WIDTH } from '../logic/layout.js';
import { cssVar, stateStyle } from '../theme/state-style.js';

const CHAIN_KEY = Object.freeze({ sepolia: 'chain.sepolia', lasna: 'chain.lasna' });
// Sizes and fonts from logic/graph-fit.js (same values as the bounding box of the fit).
const NODE_STYLE = Object.freeze({ width: NODE_WIDTH, height: NODE_HEIGHT, fontSize: NODE_FONT_PX });
// Compact node of the vertical phone chain (logic/layout.js).
const COMPACT_STYLE = Object.freeze({ width: MOBILE_NODE_WIDTH, height: MOBILE_NODE_HEIGHT, fontSize: NODE_FONT_PX });
const LABEL_STYLE = Object.freeze({ fontSize: NODE_LABEL_FONT_PX });
// The Reactive title sits next to the radar: 2 px smaller so "Reactive contract" fits the node untruncated
// (still above the node body text).
const REACTIVE_LABEL_STYLE = Object.freeze({ fontSize: NODE_LABEL_FONT_PX - 2 });
// State colour through a CSS variable (--oe-tone); cached objects: no allocation per frame.
const TONE = new Map();
function toneOf(colorVar) {
  if (!TONE.has(colorVar)) TONE.set(colorVar, Object.freeze({ '--oe-tone': cssVar(colorVar) }));
  return TONE.get(colorVar);
}

// Compact node of the plan graph (logic/plan-graph.js): its own width and height, cached per size.
const SIZED = new Map();
function compactStyle(data) {
  if (!data.width || !data.height) return COMPACT_STYLE;
  const key = `${data.width}x${data.height}`;
  if (!SIZED.has(key)) SIZED.set(key, Object.freeze({ width: data.width, height: data.height, fontSize: NODE_FONT_PX }));
  return SIZED.get(key);
}

function chainLabel(chain) {
  return CHAIN_KEY[chain] ? t(CHAIN_KEY[chain]) : chain;
}

function Handles() {
  return (
    <>
      <Handle type="target" position={Position.Left} id="in" />
      <Handle type="target" position={Position.Top} id="in-top" />
      <Handle type="target" position={Position.Bottom} id="in-bottom" />
      <Handle type="target" position={Position.Right} id="in-right" />
      <Handle type="source" position={Position.Right} id="out" />
      <Handle type="source" position={Position.Bottom} id="out-bottom" />
      <Handle type="source" position={Position.Left} id="out-left" />
      <Handle type="source" position={Position.Top} id="out-top" />
    </>
  );
}

/** Fact rows of a node (logic/node-facts.js): key, value, explorer link when a real transaction exists. */
function Facts({ rows }) {
  if (!rows || rows.length === 0) return null;
  return (
    <dl className="node-facts">
      {rows.map((r) => (
        <div key={r.key} className={`node-fact${r.tone ? ` tone-${r.tone}` : ''}${r.muted ? ' is-muted' : ''}`}>
          <dt>{r.key}</dt>
          <dd>{r.href ? <a className="nodrag nopan" href={r.href} target="_blank" rel="noreferrer">{r.value}</a> : r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Graph node: label, chain, then the facts of the tracked escrow (address, amount, proof, transaction).
 * Idle, the rows say what the node does: never an empty box. The role stays in the tooltip. Only the
 * DAOEscrow node carries the vault (VaultLock: state ring and padlock) and the state badge (icon + label + colour,
 * theme/state-style.js: never colour alone); the Reactive Lasna contract carries the radar / CRON ring
 * (LasnaRadar). data.compact: one-line node of the vertical phone chain.
 */
function EscrowNode({ data }) {
  const isEscrow = data.kind === 'escrow';
  const tracked = data.escrowId !== null;
  const style = tracked && isEscrow ? stateStyle(data.state) : null;
  const isReactive = data.kind === 'reactive';
  const className = `node node-${data.kind} chain-${data.chain}${data.active ? ' is-active' : ''}${data.here ? ' is-here' : ''}${style ? ` has-state state-${style.key.toLowerCase()}` : ''}${isEscrow ? ' is-vault' : ''}`;
  const state = style ? data.state : null;
  if (data.compact) {
    return (
      <div className={`${className} is-compact`} style={compactStyle(data)} title={data.role}>
        {data.here && <span className="node-halo" aria-hidden="true" />}
        <Handles />
        {isEscrow && <VaultLock state={state} size={26} />}
        {isReactive && <LasnaRadar active={data.active} size={22} />}
        <span className="node-label">{data.label}</span>
        <span className={`chain-dot chain-dot-${data.chain}`} aria-hidden="true" />
        {style && (
          <span className="state-badge" style={toneOf(style.colorVar)} title={style.onchain}>
            <Icon name={style.icon} size={12} />
            {data.badge ?? style.label}
          </span>
        )}
      </div>
    );
  }
  return (
    <div className={className} style={NODE_STYLE} title={data.role}>
      {data.here && <span className="node-halo" aria-hidden="true" />}
      <Handles />
      <div className="node-head">
        {isEscrow && <VaultLock state={state} size={34} />}
        {isReactive && <LasnaRadar active={data.active} size={28} />}
        <div className="node-titles">
          <div className="node-label" style={isReactive ? REACTIVE_LABEL_STYLE : LABEL_STYLE}>{data.label}</div>
          <div className="node-chain"><span className={`chain-dot chain-dot-${data.chain}`} aria-hidden="true" />{chainLabel(data.chain)}</div>
        </div>
      </div>
      <Facts rows={data.rows} />
      {tracked && isEscrow && (
        <div className="node-state">
          <span className="node-escrow-id">#{shownEscrowId(data.escrowId)}</span>
          {style && (
            <span className="state-badge" style={toneOf(style.colorVar)} title={style.onchain}>
              <Icon name={style.icon} size={13} />
              {style.label}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(EscrowNode);
