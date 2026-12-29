import {
  Background,
  Controls,
  Handle,
  Panel,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from '@xyflow/react';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { NO_OFFSETS, arrange, moveTo, type Offsets } from '../graph/arrange';
import { describeReturn, type Throw } from '../graph/buildGraph';
import type { ExceptionPath } from '../graph/exceptionPath';
import { titleOf, type Folding, type VisibleGraph } from '../graph/foldGraph';
import {
  LABEL_HEIGHT,
  THROW_ARROW,
  branchText,
  contentOf,
  labelText,
  labelWidth,
  placeGraph,
  toPath,
  type Box,
  type PlacedEdge,
  type PlacedExit,
  type PlacedGraph,
  type PlacedGroup,
  type PlacedNode,
} from '../graph/layout';
import { getRevealViewport, getStartViewport, keepInPlace, type Viewport } from '../graph/viewport';

type LeafNode = Node<{ node: PlacedNode }, 'leaf'>;
type FrameNode = Node<{ group: PlacedGroup }, 'frame'>;
type DividerNode = Node<Record<string, never>, 'divider'>;
type AnyNode = LeafNode | FrameNode | DividerNode;
type ArrowEdge = Edge<{ edge: PlacedEdge }, 'arrow'>;
type Flow = ReactFlowInstance<AnyNode, ArrowEdge>;

interface Marks {
  /** The selected method. If it is in both middleware and the endpoint, both nodes are marked. */
  selected: string | null;
  path: ExceptionPath | null;
}

interface Actions {
  onSelect: (node: PlacedNode | null) => void;
  /** Fold or unfold an arrow that goes out of a node. */
  onFold: (node: string, edge: string) => void;
  /** Fold or unfold all branches that go out of a node or a group. */
  onFoldBranches: (id: string, isFolded: boolean) => void;
  /** Hide or show the content of a node or a group. */
  onHide: (id: string) => void;
}

/** What the buttons above the graph do to all its branches and to all content. */
export type GraphAction = 'fold' | 'unfold' | 'hide' | 'show';

// Marks go through a context, so that React Flow does not recreate and measure the nodes again.
const MarksContext = createContext<Marks & Actions>({
  selected: null,
  path: null,
  onSelect: () => {},
  onFold: () => {},
  onFoldBranches: () => {},
  onHide: () => {},
});

const nodeTypes = { leaf: Leaf, frame: Frame, divider: Divider };
const edgeTypes = { arrow: Arrow };

const LABELS = {
  'controls.ariaLabel': 'Zoom',
  'controls.zoomIn.ariaLabel': 'Zoom in',
  'controls.zoomOut.ariaLabel': 'Zoom out',
  'controls.fitView.ariaLabel': 'Fit view',
};

// From bottom to top: group frames and the divider, arrows, nodes with their buttons.
const FRAME_LAYER = 0;
const EDGE_LAYER = 1;
const NODE_LAYER = 2;

interface Props extends Marks {
  graph: VisibleGraph;
  offsets: Offsets;
  /** Which actions would change anything. */
  available: Record<GraphAction, boolean>;
  onSelect: (methodId: string | null) => void;
  onFold: (edge: string) => void;
  onFoldBranches: (id: string, isFolded: boolean) => void;
  onHide: (id: string) => void;
  onChangeAll: (action: GraphAction) => void;
  onMove: (offsets: Offsets) => void;
}

export function GraphView({ graph, ...rest }: Props) {
  const [placed, setPlaced] = useState<PlacedGraph | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    placeGraph(graph).then(
      (result) => {
        if (isCurrent) {
          setPlaced(result);
          setError(null);
        }
      },
      (reason: unknown) => {
        if (isCurrent) {
          setError(String(reason));
        }
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [graph]);

  return (
    <div className="graph">
      {error && (
        <p className="error" role="alert">
          Could not lay out the graph. {error}
        </p>
      )}
      {placed && <Canvas placed={placed} isStale={placed.source !== graph} {...rest} />}
    </div>
  );
}

interface CanvasProps extends Omit<Props, 'graph'> {
  placed: PlacedGraph;
  /** The graph has changed, but its new layout is not ready yet. */
  isStale: boolean;
}

function Canvas(props: CanvasProps) {
  const { placed, isStale, offsets, available, selected, path } = props;
  const { onSelect, onFold, onFoldBranches, onHide, onChangeAll, onMove } = props;
  /** Offsets during a drag. Only the result goes to the parent, so that the whole page does not render on every mouse move. */
  const [dragged, setDragged] = useState<Offsets | null>(null);
  const current = dragged ?? offsets;
  const graph = useMemo(() => arrange(placed, current), [placed, current]);
  const nodes = useMemo(() => toFlowNodes(graph), [graph]);
  const edges = useMemo(() => graph.edges.map(toFlowEdge), [graph]);

  const container = useRef<HTMLDivElement>(null);
  const flow = useRef<Flow | null>(null);
  /** What the viewport has already been adjusted to. */
  const seen = useRef({ placed, path, selected });
  /** The graph that is on screen now. */
  const shown = useRef(graph);
  const latestOffsets = useRef(current);
  /** The node or group whose button was just pressed. */
  const toggled = useRef<string | null>(null);
  /** A button above the graph was just pressed. Everything changes places, so the graph is shown from the start. */
  const isRestarting = useRef(false);
  /** The node selected on the graph itself, not in the panel. */
  const clicked = useRef<string | null>(null);

  const actions = useMemo(
    (): Actions => ({
      onSelect: (node) => {
        clicked.current = node?.id ?? null;
        onSelect(node?.methodId ?? null);
      },
      onFold: (node, edge) => {
        toggled.current = node;
        onFold(edge);
      },
      onFoldBranches: (id, isFolded) => {
        toggled.current = id;
        onFoldBranches(id, isFolded);
      },
      onHide: (id) => {
        toggled.current = id;
        onHide(id);
      },
    }),
    [onSelect, onFold, onFoldBranches, onHide],
  );
  const context = useMemo(() => ({ selected, path, ...actions }), [selected, path, actions]);

  /** A method or an exception path just selected in the panel may be off screen. */
  function findTarget(from: Viewport, before: Marks): Viewport | null {
    const pane = container.current!.getBoundingClientRect();
    if (selected !== null && selected !== before.selected) {
      const same = graph.nodes.filter((n) => n.methodId === selected);
      const node = same.find((n) => n.id === clicked.current) ?? same.find((n) => n.part === 'endpoint') ?? same[0];
      return node ? getRevealViewport(graph, new Set([node.id]), node.id, pane, from) : null;
    }
    if (path && path !== before.path) {
      return getRevealViewport(graph, path.nodes, path.thrownIn, pane, from);
    }
    return null;
  }

  // Dragging does not move the viewport, so graph itself is not a dependency here.
  useEffect(() => {
    if (!flow.current || isStale) {
      return;
    }
    const before = seen.current;
    const anchor = toggled.current;
    const viewport = flow.current.getViewport();
    if (isRestarting.current && before.placed !== placed) {
      void flow.current.setViewport(getStartViewport(graph, container.current!.getBoundingClientRect()));
    } else if (anchor !== null && before.placed !== placed) {
      void flow.current.setViewport(keepInPlace(shown.current, graph, anchor, viewport));
    } else {
      const target = findTarget(viewport, before);
      if (target) {
        void flow.current.setViewport(target, { duration: getDuration() });
      }
    }
    seen.current = { placed, path, selected };
    toggled.current = null;
    isRestarting.current = false;
    clicked.current = null;
  }, [placed, isStale, path, selected]);

  // The order matters: the effect above needs the graph that was on screen before the change.
  useEffect(() => {
    shown.current = graph;
    latestOffsets.current = current;
  }, [graph, current]);

  function showStart(instance: Flow) {
    flow.current = instance;
    seen.current = { placed, path, selected };
    const start = getStartViewport(graph, container.current!.getBoundingClientRect());
    void instance.setViewport(findTarget(start, { path: null, selected: null }) ?? start);
  }

  function drag(node: AnyNode) {
    latestOffsets.current = moveTo(placed, latestOffsets.current, node.id, node.position);
    setDragged(latestOffsets.current);
  }

  function finishDrag() {
    onMove(latestOffsets.current);
    setDragged(null);
  }

  function changeAll(action: GraphAction) {
    isRestarting.current = true;
    onChangeAll(action);
  }

  function resetPositions() {
    onMove(NO_OFFSETS);
    const start = getStartViewport(placed, container.current!.getBoundingClientRect());
    void flow.current?.setViewport(start, { duration: getDuration() });
  }

  return (
    <MarksContext value={context}>
      <div className="toolbar" role="group" aria-label="Whole graph">
        <button type="button" disabled={!available.fold} title="Fold all branches" onClick={() => changeAll('fold')}>
          <FoldIcon /> Fold all
        </button>
        <button type="button" disabled={!available.unfold} title="Unfold all branches" onClick={() => changeAll('unfold')}>
          <UnfoldIcon /> Unfold all
        </button>
        <button type="button" disabled={!available.hide} title="Hide the content of all blocks" onClick={() => changeAll('hide')}>
          <EyeIcon isCrossed /> Hide all
        </button>
        <button type="button" disabled={!available.show} title="Show the content of all blocks" onClick={() => changeAll('show')}>
          <EyeIcon /> Show all
        </button>
        {current.size > 0 && (
          <button type="button" className="toolbar-end" onClick={resetPositions}>
            Reset layout
          </button>
        )}
      </div>
      <div className="canvas" ref={container}>
        <ReactFlow<AnyNode, ArrowEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          ariaLabelConfig={LABELS}
          zIndexMode="manual"
          minZoom={0.05}
          maxZoom={2}
          nodeDragThreshold={4}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          zoomOnDoubleClick={false}
          onInit={showStart}
          onNodeDrag={(_, node) => drag(node)}
          onNodeDragStop={finishDrag}
          onPaneClick={() => onSelect(null)}
        >
          <Background gap={22} size={1} />
          <Controls showInteractive={false} />
          <Panel position="top-right" className="legend">
            <LegendItem kind="call">call</LegendItem>
            <LegendItem kind="return">return</LegendItem>
            {placed.nodes.some((n) => n.throws.length > 0) && <LegendItem kind="throw">exception</LegendItem>}
            {placed.edges.some((e) => e.isDelegate) && <LegendItem kind="delegate">passed as a delegate</LegendItem>}
          </Panel>
        </ReactFlow>
      </div>
    </MarksContext>
  );
}

const getDuration = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250);

const DIVIDER_WIDTH = 240;

function toFlowNodes({ divider, bounds, groups, nodes }: PlacedGraph): AnyNode[] {
  const line: DividerNode[] =
    divider === null
      ? []
      : [
          {
            ...toFlowBox({ id: 'divider', x: divider - DIVIDER_WIDTH / 2, y: bounds.y, width: DIVIDER_WIDTH, height: bounds.height }),
            type: 'divider',
            zIndex: FRAME_LAYER,
            draggable: false,
            data: {},
          },
        ];
  return [...line, ...groups.map(toFrameNode), ...nodes.map(toLeafNode)];
}

/** Returns the previous result for the same object, so that a drag only renders what has moved. */
function remember<Key extends object, Value>(create: (key: Key) => Value): (key: Key) => Value {
  const cache = new WeakMap<Key, Value>();
  return (key) => {
    let value = cache.get(key);
    if (value === undefined) {
      value = create(key);
      cache.set(key, value);
    }
    return value;
  };
}

const toFrameNode = remember(
  (group: PlacedGroup): FrameNode => ({ ...toFlowBox(group), type: 'frame', zIndex: FRAME_LAYER, data: { group } }),
);

const toLeafNode = remember(
  (node: PlacedNode): LeafNode => ({ ...toFlowBox(node), type: 'leaf', zIndex: NODE_LAYER, data: { node } }),
);

const toFlowEdge = remember(
  (edge: PlacedEdge): ArrowEdge => ({
    id: edge.id,
    type: 'arrow',
    source: edge.source,
    target: edge.target,
    zIndex: EDGE_LAYER,
    data: { edge },
  }),
);

/** Without measured, React Flow would treat the node as new on every step of a drag, and the arrows would flicker. */
const toFlowBox = ({ id, x, y, width, height }: { id: string } & Box) => ({
  id,
  position: { x, y },
  width,
  height,
  measured: { width, height },
});

function Leaf({ data: { node } }: NodeProps<LeafNode>) {
  const { selected, path, onSelect } = useContext(MarksContext);
  const { caption, type, name, throws, returns } = contentOf(node);
  const isThrower = path !== null && node.members.includes(path.thrownIn);
  const isCatcher = path !== null && node.members.some((id) => path.catchers.has(id));
  const isOnPath = path !== null && node.members.some((id) => path.nodes.has(id));
  const badge = [isThrower && 'throws', isCatcher && 'catches'].filter(Boolean).join(' and ');
  const classes = [
    'node',
    `node-${node.isAction ? 'action' : node.kind}`,
    node.methodId !== undefined && node.methodId === selected && 'selected',
    isThrower ? 'throws' : isCatcher ? 'catches' : path && !isOnPath && 'dimmed',
  ];
  const title = (
    <>
      {name}
      {node.callsItself && <span title="Calls itself"> ↻</span>}
    </>
  );

  // React Flow needs the handles to show arrows. The lines themselves follow the points from the layout.
  return (
    <>
      <Handle type="target" position={Position.Left} isConnectable={false} />
      {/* The keyboard selects a method with the name button, and its click bubbles up to here. */}
      <div className={classes.filter(Boolean).join(' ')} title={titleOf(node)} onClick={() => onSelect(node.methodId ? node : null)}>
        {badge && <span className="badge">{badge}</span>}
        {caption && <span className="small">{caption}</span>}
        {type && <span className="small node-type">{type}</span>}
        <div className="node-title">
          <Eye id={node.id} title={titleOf(node)} isHidden={node.isCompact} />
          <FoldBranches id={node.id} title={titleOf(node)} branches={node.branches} />
          {node.methodId ? (
            <button type="button" className="node-name" aria-pressed={selected === node.methodId}>
              {title}
            </button>
          ) : (
            <span className="node-name">{title}</span>
          )}
        </div>
        {throws.map((item, index) => (
          <span key={index} className="node-throw" title={`Line ${item.line}: throws ${item.exception}`}>
            ⚠ {item.exception}
          </span>
        ))}
        {returns.map((item, index) => (
          <span key={index} className="node-return" title={`Line ${item.line}: ${describeReturn(item)}`}>
            ↩ {describeReturn(item)}
          </span>
        ))}
      </div>
      {node.throws.map((item, index) => (
        <ThrowArrow key={index} item={item} y={node.throwRows[index]!} />
      ))}
      {node.exits.map((exit) => exit.canFold && <Toggle key={exit.edge} node={node} exit={exit} />)}
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </>
  );
}

/** Goes back out of the node like a return, but ends right away: where the exception is caught is shown by its path. */
function ThrowArrow({ item, y }: { item: Throw; y: number }) {
  const { path } = useContext(MarksContext);
  const isOnPath = path !== null && path.thrownIn === item.node && path.line === item.line;
  return (
    <svg
      className={`throw-arrow edge-throw ${path && !isOnPath ? 'dimmed' : ''}`}
      style={{ top: y }}
      width={THROW_ARROW}
      height="12"
      aria-hidden="true"
    >
      <title>{`${item.exception}, line ${item.line}`}</title>
      <rect width={THROW_ARROW} height="12" fill="transparent" />
      <path className="edge-line" d={`M ${THROW_ARROW} 6 L 2 6`} />
      <path className="edge-arrow" d={RETURN_ARROW} transform="translate(2 6) rotate(180)" />
    </svg>
  );
}

/** Hides the content of a node or a group. The arrows stay. */
function Eye({ id, title, isHidden }: { id: string; title: string; isHidden: boolean }) {
  const { onHide } = useContext(MarksContext);
  return (
    <button
      type="button"
      className="icon-button nodrag"
      aria-pressed={isHidden}
      aria-label={`Hide content of ${title}`}
      title={isHidden ? 'Show content' : 'Hide content'}
      onClick={(e) => {
        e.stopPropagation();
        onHide(id);
      }}
    >
      <EyeIcon isCrossed={isHidden} />
    </button>
  );
}

/** Folds all branches that go out of a node or a group at once, and unfolds them when all are folded. */
function FoldBranches({ id, title, branches }: { id: string; title: string; branches: Folding }) {
  const { onFoldBranches } = useContext(MarksContext);
  if (branches === null) {
    return null;
  }
  const isFolded = branches === 'folded';
  return (
    <button
      type="button"
      className="icon-button nodrag"
      aria-pressed={isFolded}
      aria-label={`Fold all branches of ${title}`}
      title={isFolded ? 'Unfold all branches' : 'Fold all branches'}
      onClick={(e) => {
        e.stopPropagation();
        onFoldBranches(id, !isFolded);
      }}
    >
      {isFolded ? <UnfoldIcon /> : <FoldIcon />}
    </button>
  );
}

function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
      {children}
    </svg>
  );
}

const EyeIcon = ({ isCrossed = false }: { isCrossed?: boolean }) => (
  <Icon>
    <path d="M1.5 8 C3.5 4.6 5.6 3.5 8 3.5 S12.5 4.6 14.5 8 C12.5 11.4 10.4 12.5 8 12.5 S3.5 11.4 1.5 8 Z" />
    <circle cx="8" cy="8" r="2" />
    {isCrossed && <path d="M3 13.5 L13 2.5" />}
  </Icon>
);

const FoldIcon = () => (
  <Icon>
    <path d="M8 4 L4 8 L8 12 M13 4 L9 8 L13 12" />
  </Icon>
);

const UnfoldIcon = () => (
  <Icon>
    <path d="M3 4 L7 8 L3 12 M8 4 L12 8 L8 12" />
  </Icon>
);

/** The button at the start of an arrow: folds the whole branch. A folded one says what is behind it. */
function Toggle({ node, exit }: { node: PlacedNode; exit: PlacedExit }) {
  const { path, onFold } = useContext(MarksContext);
  const { folded } = exit;
  const state = !path ? '' : path.edges.has(exit.edge) ? 'on-path' : 'dimmed';
  const hint = folded?.throws.length ? `\nThrown inside: ${folded.throws.join(', ')}` : '';
  return (
    <button
      type="button"
      className={`toggle nodrag ${state}`}
      style={{ top: exit.y, width: folded ? exit.stubWidth : undefined }}
      aria-expanded={!folded}
      aria-label={`Branch ${exit.title}`}
      title={`${folded ? 'Unfold' : 'Fold'} branch ${exit.title}${hint}`}
      onClick={() => onFold(node.id, exit.edge)}
    >
      <span className="toggle-sign">{folded ? '+' : '−'}</span>
      {folded && <span className="toggle-text">{branchText(folded)}</span>}
    </button>
  );
}

function Frame({ data: { group } }: NodeProps<FrameNode>) {
  const { onSelect } = useContext(MarksContext);
  return (
    <div className="group" onClick={() => onSelect(null)}>
      <Eye id={group.id} title={group.title} isHidden={false} />
      <FoldBranches id={group.id} title={group.title} branches={group.branches} />
      {group.caption && <span className="small">{group.caption}</span>}
      <span className="node-name">{group.title}</span>
    </div>
  );
}

function Divider() {
  return (
    <div className="divider">
      <span>before the endpoint</span>
      <span>endpoint</span>
    </div>
  );
}

const CALL_ARROW = 'M 0 0 L -8 -4 L -8 4 Z';
const RETURN_ARROW = 'M -7 -4 L 0 0 L -7 4';

function Arrow({ data }: EdgeProps<ArrowEdge>) {
  const { path } = useContext(MarksContext);
  const { edge } = data!;
  const last = edge.points.at(-1);
  if (!last) {
    return null;
  }
  const previous = edge.points.at(-2) ?? last;
  const angle = (Math.atan2(last.y - previous.y, last.x - previous.x) * 180) / Math.PI;
  const width = labelWidth(edge);
  const isReturn = edge.kind === 'return';
  const state = !path ? '' : !isReturn && path.edges.has(edge.call) ? 'on-path' : 'dimmed';

  return (
    <g className={`${isReturn ? 'edge-return' : ''} ${edge.isDelegate ? 'edge-delegate' : ''} ${state}`}>
      <path className="edge-line" d={toPath(edge.points)} />
      <path
        className="edge-arrow"
        d={isReturn ? RETURN_ARROW : CALL_ARROW}
        transform={`translate(${last.x} ${last.y}) rotate(${angle})`}
      />
      {edge.label && (
        <g transform={`translate(${edge.label.x} ${edge.label.y})`}>
          <rect className="edge-label-back" x={-width / 2} y={-LABEL_HEIGHT / 2} width={width} height={LABEL_HEIGHT} rx={4} />
          <text className="edge-label" textAnchor="middle" dominantBaseline="central">
            {labelText(edge)}
          </text>
        </g>
      )}
    </g>
  );
}

function LegendItem({ kind, children }: { kind: 'call' | 'return' | 'throw' | 'delegate'; children: React.ReactNode }) {
  return (
    <span>
      <svg width="34" height="10" className={`edge-${kind}`} aria-hidden="true">
        <path className="edge-line" d="M 1 5 L 32 5" />
        <path className="edge-arrow" d={kind === 'return' || kind === 'throw' ? RETURN_ARROW : CALL_ARROW} transform="translate(33 5)" />
      </svg>
      {children}
    </span>
  );
}
