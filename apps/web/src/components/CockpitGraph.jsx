import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Background, BackgroundVariant, ReactFlow, useNodesInitialized, useReactFlow, ViewportPortal } from '@xyflow/react';
import EscrowNode from './EscrowNode.jsx';
import FlowEdge from './FlowEdge.jsx';
import { t } from '../copy/en.js';
import { chainBands, EDGE_TYPE, NODE_IDS, NODE_TYPE } from '../logic/graph-model.js';
import {
  computeFit, minFitHeight, DEMO_VIEWPORT, graphPanelSize, GRAPH_MAX_ZOOM, GRAPH_MIN_ZOOM, initialSideMargin,
} from '../logic/graph-fit.js';
import { edgeHandles, fitInPane, isVertical, layoutGraph } from '../logic/layout.js';
// "Obsidian Telemetry" layer of the graph (vault, radar, comets, horizon, telemetry grid): after styles.css.
import '../graph-obsidian.css';

// Colours: no value here; background, pattern and edges follow the --oe-* tokens of styles.css (classes .graph,
// .cockpit-flow, .flow-edge) through the --xy-* variables of XYFlow.
// Memoised outside render: XYFlow does not recreate the node / edge components on every frame.
const NODE_TYPES = { [NODE_TYPE]: EscrowNode };
const EDGE_TYPES = { [EDGE_TYPE]: FlowEdge };
const PRO_OPTIONS = { hideAttribution: false };
const REFIT_DURATION_MS = 250;

/**
 * Panel size before the first measure: estimated from the window by graphPanelSize (same layout as styles.css).
 * Then the real measure of the container (ResizeObserver) replaces it.
 */
function estimatedPanel() {
  const win = typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0
    ? { width: window.innerWidth, height: window.innerHeight }
    : DEMO_VIEWPORT;
  return graphPanelSize(win);
}

/**
 * Applies the viewport computed by computeFit (logic/graph-fit.js) or layoutGraph (logic/layout.js, phone) when the
 * nodes are mounted, on every resize of the panel (new viewport) and on every launch of a run (fitKey).
 */
function AutoFit({ viewport, fitKey }) {
  const { setViewport } = useReactFlow();
  const ready = useNodesInitialized();
  useEffect(() => {
    // The viewport only depends on the measured panel size, not on the node measure: it is applied as soon as it
    // changes, then once more when XYFlow has measured the nodes (without waiting for that signal, which may never
    // come when nodes are neither draggable nor selectable).
    const id = requestAnimationFrame(() =>
      setViewport(viewport, { duration: fitKey > 0 ? REFIT_DURATION_MS : 0 }),
    );
    return () => cancelAnimationFrame(id);
  }, [ready, viewport, fitKey, setViewport]);
  return null;
}

/** Container size followed by a ResizeObserver (window or layout resize). */
function usePanelSize(ref) {
  const [size, setSize] = useState({ width: 0, height: 0, outerWidth: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      // Border box: the graph area with its side padding (.graph.is-vertical, 16 px on the phone).
      const box = Array.isArray(entry.borderBoxSize) ? entry.borderBoxSize[0] : entry.borderBoxSize;
      const outerWidth = Math.round(box && box.inlineSize > 0 ? box.inlineSize : width);
      setSize((s) => (s.width === width && s.height === height && s.outerWidth === outerWidth ? s : { width, height, outerWidth }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/**
 * Positions of the fit (adaptive gap, or vertical chain) applied to the reducer nodes. A node whose input object and
 * position did not change keeps the same reference (no useless re-render during animations).
 */
function usePositionedNodes(nodes, fitNodes) {
  const cache = useRef({ fitNodes: null, map: new WeakMap() });
  return useMemo(() => {
    if (cache.current.fitNodes !== fitNodes) cache.current = { fitNodes, map: new WeakMap() };
    const { map } = cache.current;
    const positions = new Map(fitNodes.map((n) => [n.id, n.position]));
    return nodes.map((n) => {
      const position = positions.get(n.id);
      if (!position) return n;
      let out = map.get(n);
      if (!out) {
        out = { ...n, position: { x: position.x, y: position.y } };
        map.set(n, out);
      }
      return out;
    });
  }, [nodes, fitNodes]);
}

/** Nodes marked compact on the phone chain (same references while nothing changes). */
function useOrientedNodes(nodes, vertical) {
  const cache = useRef(new WeakMap());
  return useMemo(() => {
    if (!vertical) return nodes;
    return nodes.map((n) => {
      let out = cache.current.get(n);
      if (!out) {
        out = { ...n, data: { ...n.data, compact: true } };
        cache.current.set(n, out);
      }
      return out;
    });
  }, [nodes, vertical]);
}

/** Edge handles of the orientation (logic/layout.js): top → bottom chain and refund lane on the phone. */
function useOrientedEdges(edges, vertical) {
  const cache = useRef(new WeakMap());
  return useMemo(() => {
    if (!vertical) return edges;
    return edges.map((e) => {
      let out = cache.current.get(e);
      if (!out) {
        out = { ...e, ...edgeHandles(e, 'vertical') };
        cache.current.set(e, out);
      }
      return out;
    });
  }, [edges, vertical]);
}

/**
 * Chain bands behind the horizontal graph (graph coordinates, under the nodes): Ethereum Sepolia on the left,
 * Reactive Lasna on the right, each with its own halo, and the cross-chain horizon between them (a lit dashed line
 * with its label). Decorative: the chain of each node is also written in the node itself (never colour alone).
 */
const ChainBands = memo(function ChainBands({ fitNodes }) {
  const bands = useMemo(() => chainBands(fitNodes), [fitNodes]);
  if (!bands) return null;
  const box = (b) => ({ transform: `translate(${b.x}px, ${b.y}px)`, width: b.width, height: b.height });
  return (
    <ViewportPortal>
      <div className="chain-band chain-band-sepolia" style={box(bands.sepolia)} aria-hidden="true">
        <span className="chain-band-label">{t('graph.band.sepolia')}</span>
      </div>
      <div className="chain-band chain-band-lasna" style={box(bands.lasna)} aria-hidden="true">
        <span className="chain-band-label">{t('graph.band.lasna')}</span>
      </div>
      <div className="chain-horizon" style={box({ x: bands.lasna.x, y: bands.lasna.y, width: 0, height: bands.lasna.height })} aria-hidden="true">
        <span className="chain-horizon-label">{t('graph.horizon')}</span>
      </div>
    </ViewportPortal>
  );
});

/**
 * Cockpit graph: nodes and edges come from the reducer (stable references between two frames).
 * Desktop fit: computeFit on the measured panel size → node gap and viewport {x, y, zoom}.
 * Phone (panel ≤ 480 px): vertical chain of compact nodes from layoutGraph, inside the width, no pan nor zoom.
 * fitKey changes on every launch of a run: the fit is applied again.
 */
function CockpitGraph({ nodes: modelNodes, edges: modelEdges, fitKey = 0 }) {
  const ref = useRef(null);
  const measured = usePanelSize(ref);
  const [initialPanel] = useState(estimatedPanel);
  // Margin before the first measure (graph-fit.js): MOBILE_SIDE_MARGIN_PX on a phone, applied from the first render.
  const [initialInset] = useState(() => initialSideMargin(initialPanel.width));
  const hasMeasure = measured.width > 0 && measured.height > 0;
  const panel = hasMeasure ? measured : initialPanel;
  const vertical = isVertical(panel.width);
  const desktop = useMemo(() => computeFit({ panel }), [panel]);
  // Desktop: never shorter than the readable fit, so the bottom nodes stay reachable by scrolling the page.
  const minHeight = useMemo(() => (vertical ? undefined : minFitHeight(panel.width)), [vertical, panel.width]);
  // Phone: layout in the whole graph area (padding included, margin MOBILE_SIDE_MARGIN_PX), then shifted into the
  // padded XYFlow pane, so the 16 px margin is counted once.
  // Before the first measure, the estimate is the whole window width and the inset is initialInset.
  const areaWidth = hasMeasure && panel.outerWidth > panel.width ? panel.outerWidth : panel.width;
  const inset = hasMeasure ? Math.max(0, (areaWidth - panel.width) / 2) : initialInset;
  const fit = useMemo(
    () => (vertical ? fitInPane(layoutGraph(NODE_IDS, { width: areaWidth, height: panel.height }), inset) : desktop),
    [vertical, areaWidth, inset, desktop, panel.height],
  );
  const [defaultViewport] = useState(() => fit.viewport);
  const nodes = useOrientedNodes(modelNodes, vertical);
  const edges = useOrientedEdges(modelEdges, vertical);
  const positioned = usePositionedNodes(nodes, fit.nodes);
  return (
    <div className={`graph${vertical ? ' is-vertical' : ''}`} ref={ref} style={minHeight ? { minHeight } : undefined} role="group" aria-label={t('graph.aria')} title={t('graph.flowSummary')}>
      <ReactFlow
        className="cockpit-flow"
        colorMode="dark"
        nodes={positioned}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        defaultViewport={defaultViewport}
        minZoom={GRAPH_MIN_ZOOM}
        maxZoom={GRAPH_MAX_ZOOM}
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
        <AutoFit viewport={fit.viewport} fitKey={fitKey} />
        {!vertical && <ChainBands fitNodes={fit.nodes} />}
        <Background gap={24} className="graph-grid" />
        <Background id="major" variant={BackgroundVariant.Lines} gap={96} bgColor="transparent" className="graph-grid-major" />
      </ReactFlow>
    </div>
  );
}

export default memo(CockpitGraph);
