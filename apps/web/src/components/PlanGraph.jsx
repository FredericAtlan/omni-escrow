import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Background, ReactFlow, useReactFlow } from '@xyflow/react';
import EscrowNode from './EscrowNode.jsx';
import FlowEdge from './FlowEdge.jsx';
import { t } from '../copy/en.js';
import { EDGE_TYPE, NODE_TYPE } from '../logic/graph-model.js';
import { fitPlanGraph, planGraphPanel, PLAN_GRAPH_HEIGHT } from '../logic/plan-graph.js';
import '../graph-obsidian.css';

// Same node and edge components as the scenario graph (CockpitGraph), memoised outside render.
const NODE_TYPES = { [NODE_TYPE]: EscrowNode };
const EDGE_TYPES = { [EDGE_TYPE]: FlowEdge };
const PRO_OPTIONS = { hideAttribution: false };

/** Applies the fitted viewport whenever the panel width changes. */
function ApplyViewport({ viewport }) {
  const { setViewport } = useReactFlow();
  useEffect(() => {
    const id = requestAnimationFrame(() => setViewport({ x: viewport.x, y: viewport.y, zoom: viewport.zoom }, { duration: 0 }));
    return () => cancelAnimationFrame(id);
  }, [viewport, setViewport]);
  return null;
}

/**
 * Workflow graph of a plan: nodes and edges of logic/plan-graph.js, rebuilt by the screen only when a state
 * changes (the cursor alone does not create new objects), fitted inside the panel width (no horizontal scroll), no
 * pan nor zoom: the page scrolls as usual. height: taller panel for a plan with more rows (P4, logic/p4-replay.js).
 */
function PlanGraph({ graph, height = PLAN_GRAPH_HEIGHT, ariaLabel = null }) {
  const ref = useRef(null);
  const [width, setWidth] = useState(() => planGraphPanel(typeof window !== 'undefined' ? window.innerWidth : 1280).width);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const w = Math.round(entry.contentRect.width);
      if (w > 0) setWidth((old) => (old === w ? old : w));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const viewport = useMemo(() => fitPlanGraph(graph.nodes, { width, height }), [graph.nodes, width, height]);
  const [initial] = useState(() => ({ x: viewport.x, y: viewport.y, zoom: viewport.zoom }));
  return (
    <div className="plan-graph" ref={ref} role="group" aria-label={ariaLabel ?? t('plan.graph.aria')} style={height === PLAN_GRAPH_HEIGHT ? undefined : { height }}>
      <ReactFlow
        className="cockpit-flow"
        colorMode="dark"
        nodes={graph.nodes}
        edges={graph.edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        defaultViewport={initial}
        minZoom={0.2}
        maxZoom={1}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag={false}
        panOnScroll={false}
        zoomOnScroll={false}
        zoomOnPinch={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        proOptions={PRO_OPTIONS}
      >
        <ApplyViewport viewport={viewport} />
        <Background gap={24} className="graph-grid" />
      </ReactFlow>
    </div>
  );
}

export default memo(PlanGraph);
