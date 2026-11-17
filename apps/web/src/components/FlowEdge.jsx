import { memo } from 'react';
import { BaseEdge, EdgeLabelRenderer, getBezierPath } from '@xyflow/react';
import { cssVar, EDGE_STYLE, REJECTED_STYLE } from '../theme/state-style.js';

// Colour of each edge: token of the event it carries (theme/state-style.js), through the --oe-tone variable.
const TONES = Object.freeze(Object.fromEntries(
  Object.entries(EDGE_STYLE).map(([id, s]) => [id, Object.freeze({ '--oe-tone': cssVar(s.colorVar) })]),
));
const REJECTED_TONE = Object.freeze({ '--oe-tone': cssVar(REJECTED_STYLE.colorVar) });

/**
 * Animated edge: when data.active, a pulse runs along the edge through stroke-dashoffset (CSS animation composited
 * by the browser, no React re-render per frame), under a light halo, and a comet (bright head with a trail,
 * graph-obsidian.css) travels the same path through offset-path / offset-distance, for the same duration. Both are
 * one-shot CSS animations, no JavaScript frame loop; key = activeSince restarts them. A rejected attempt sends the
 * comet in --oe-danger, stopped short of its target. Under prefers-reduced-motion the comet is hidden.
 * Every edge is labelled: resting, the call it stands for (muted); once travelled (data.done), what it carried
 * (data.value: amount, proof hash, callback) in the colour of its event; active, the same label lit up.
 * A rejected attempt pulses once in --oe-danger (data.rejected).
 */
function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data, markerEnd }) {
  const [path, midX, midY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  // A label position computed by the model (plan graph: beside the line, clear of the nodes) wins over the midpoint.
  const placed = Number.isFinite(data?.labelX) && Number.isFinite(data?.labelY);
  const labelX = placed ? data.labelX : midX;
  const labelY = placed ? data.labelY : midY;
  const active = Boolean(data?.active);
  const done = Boolean(data?.done);
  const tone = data?.rejected ? REJECTED_TONE : TONES[id];
  const state = active ? ' is-active' : done ? ' is-done' : '';
  return (
    <>
      {active && <path d={path} className="flow-halo" style={tone} />}
      <BaseEdge id={id} path={path} markerEnd={markerEnd} className={`flow-edge${state}`} style={tone} />
      {active && (
        <path
          key={data.activeSince}
          d={path}
          pathLength={1}
          className="flow-pulse"
          style={{ ...tone, animationDuration: `${data.duration}ms` }}
        />
      )}
      <EdgeLabelRenderer>
        {active && (
          <div
            key={data.activeSince}
            className={`edge-comet${data?.rejected ? ' is-rejected' : ''}`}
            style={{ ...tone, offsetPath: `path('${path}')`, animationDuration: `${data.duration}ms` }}
            aria-hidden="true"
          />
        )}
        <div
          className={`edge-label edge-label-${id}${state}`}
          style={{ ...tone, transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
        >
          {data?.value
            ? data.value.split('\n').map((part, i) => <span key={part} className={i === 0 ? 'edge-label-name' : 'edge-label-value'}>{i > 0 ? `\n${part}` : part}</span>)
            : data?.label}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

export default memo(FlowEdge);
