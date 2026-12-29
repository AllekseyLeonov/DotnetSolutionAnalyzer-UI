import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode, ElkPort, LayoutOptions } from 'elkjs/lib/elk-api';
import { FILTERS, MIDDLEWARES, describeReturn } from './buildGraph';
import type { Branch, Entry, Exit, Folding, VisibleEdge, VisibleGraph, VisibleGroup, VisibleNode } from './foldGraph';

export interface Point {
  x: number;
  y: number;
}

/** x and y are the top left corner. */
export type Box = Point & { width: number; height: number };

/** The place of the button that folds and unfolds an arrow. y is from the top of the node. */
export interface PlacedExit extends Exit {
  y: number;
  /** Width of the caption to the right of the node. 0 if the arrow is unfolded. */
  stubWidth: number;
}

/** Points on the left edge of a node, y is from its top. */
interface PlacedEntry extends Entry {
  y: number;
  rows: number[];
}

interface Size {
  width: number;
  height: number;
  /** What sticks out of the node: exception arrows on the left, captions of folded arrows on the right. */
  outerLeft: number;
  outerRight: number;
  /** The middle of the name line, from the top of the node. */
  nameY: number;
  entries: PlacedEntry[];
  exits: PlacedExit[];
  /** Where exception arrows go out, y is from the top of the node. */
  throwRows: number[];
}

export type PlacedNode = Omit<VisibleNode, keyof Size> & Point & Size;
export type PlacedGroup = VisibleGroup & Box & { nameY: number };
export type PlacedEdge = VisibleEdge & { points: Point[]; label?: Point };

export interface PlacedGraph {
  /** The graph that was laid out. */
  source: VisibleGraph;
  nodes: PlacedNode[];
  groups: PlacedGroup[];
  edges: PlacedEdge[];
  /** The line between middleware and the endpoint. null if there is no middleware. */
  divider: number | null;
  /** The space the whole graph takes. */
  bounds: Box;
}

// Sizes are computed from the text, not measured in the browser. They match .node, .group and .toggle in styles.css.
const NAME_CHAR = 7.9;
const SMALL_CHAR = 6.7;
const LABEL_CHAR = 6.4;
const PADDING_X = 26;
const PADDING_Y = 8;
const MIN_WIDTH = 120;
const MAX_WIDTH = 260;
const SMALL_ROW = 16;
const NAME_ROW = 20;
const LIST_ROW = 19;
/** The line and the gap before the list of returns. */
const RETURNS_GAP = 5;
/** Distance between the start of a call and the end of its return on the edge of a node. */
const RESULT_GAP = 13;
/** Distance between neighbouring outgoing arrows. */
const EXIT_ROW = 28;
/** Distances on the left edge when the lists are hidden: between arrows of one method and between methods. */
const COMPACT_ROW = 12;
const COMPACT_GAP = 18;
/** A button to the left of the name. */
const ICON = 20;
const STUB_MAX_WIDTH = 300;
/** An exception arrow ends right after it leaves the node. */
export const THROW_ARROW = 26;
export const LABEL_HEIGHT = 18;

/** Margins around the graph. The top one leaves room for the captions of the divider. */
export const BOUNDS_TOP = 40;
export const BOUNDS_MARGIN = 12;

const SPACING: LayoutOptions = {
  'elk.spacing.nodeNode': '24',
  'elk.spacing.edgeEdge': '10',
  'elk.spacing.edgeNode': '14',
  'elk.layered.spacing.nodeNodeBetweenLayers': '44',
  'elk.layered.spacing.edgeNodeBetweenLayers': '16',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '10',
};

const ROOT_OPTIONS: LayoutOptions = {
  ...SPACING,
  'elk.algorithm': 'layered',
  'elk.direction': 'RIGHT',
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.json.shapeCoords': 'ROOT',
  'elk.json.edgeCoords': 'ROOT',
  'elk.padding': `[top=${BOUNDS_TOP},left=${BOUNDS_MARGIN},bottom=${BOUNDS_MARGIN},right=${BOUNDS_MARGIN}]`,
  // Everything that runs before the endpoint stands to the left of it.
  'elk.partitioning.activate': 'true',
};

/** Nodes go from top to bottom in the order of calls in the code. That is ten times slower on a big graph, so there the order is free. */
const KEEP_ORDER: LayoutOptions = { 'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES' };
const FAST: LayoutOptions = { 'elk.layered.thoroughness': '2' };
const MAX_ORDERED_EDGES = 100;

const HEADER = PADDING_Y + NAME_ROW + PADDING_Y;

const elk = new ELK();

/** Lays nodes out from left to right, inside the frames of their groups. */
export async function placeGraph(graph: VisibleGraph): Promise<PlacedGraph> {
  const root: ElkNode = {
    id: 'root',
    layoutOptions: { ...ROOT_OPTIONS, ...(graph.edges.length <= MAX_ORDERED_EDGES ? KEEP_ORDER : FAST) },
    children: [],
    edges: graph.edges.map(toElkEdge),
  };
  const sizes = new Map(graph.nodes.map((node) => [node.id, measure(node)]));
  const groups = new Map(graph.groups.map((g) => [g.id, g]));
  const frames = new Map<string, ElkNode>();
  // The layout keeps the order of elements, so a frame is added along with its first node.
  for (const node of graph.nodes) {
    const leaf = toElkLeaf(node, sizes.get(node.id)!);
    const partition = { 'elk.partitioning.partition': node.part === 'before' ? '0' : '1' };
    if (node.group === null) {
      leaf.layoutOptions = { ...leaf.layoutOptions, ...partition };
      root.children!.push(leaf);
      continue;
    }
    let frame = frames.get(node.group);
    if (!frame) {
      frame = toElkGroup(groups.get(node.group)!);
      frame.layoutOptions = { ...frame.layoutOptions, ...partition };
      frames.set(node.group, frame);
      root.children!.push(frame);
    }
    frame.children!.push(leaf);
  }

  const result = await elk.layout(root);
  const placed = new Map(result.children!.flatMap((c) => [c, ...(c.children ?? [])]).map((c) => [c.id, c]));
  const edges = new Map(result.edges!.map((e) => [e.id, e]));
  const nodes = graph.nodes.map((node): PlacedNode => {
    const { x = 0, y = 0 } = placed.get(node.id)!;
    const size = sizes.get(node.id)!;
    return { ...node, x: x + size.outerLeft, y, ...size };
  });
  const byId = new Map(nodes.map((n) => [n.id, n]));

  return {
    source: graph,
    bounds: { x: 0, y: 0, width: result.width ?? 0, height: result.height ?? 0 },
    nodes,
    groups: graph.groups.map((group) => {
      const { x = 0, y = 0, width = 0, height = 0 } = placed.get(group.id)!;
      return { ...group, x, y, width, height, nameY: PADDING_Y + NAME_ROW / 2 };
    }),
    edges: graph.edges.map((edge) => placeEdge(edge, edges.get(edge.id)!, byId)),
    divider: findDivider(),
  };

  function findDivider(): number | null {
    let left = -Infinity;
    let right = Infinity;
    for (const node of graph.nodes) {
      const { x = 0, width = 0 } = placed.get(node.group ?? node.id)!;
      if (node.part === 'before') {
        left = Math.max(left, x + width);
      } else {
        right = Math.min(right, x);
      }
    }
    return left === -Infinity ? null : (left + right) / 2;
  }
}

/** The width that fits the title of a frame. */
export const headerWidth = (group: VisibleGroup) =>
  Math.ceil(iconsWidth(group.branches) + group.caption.length * SMALL_CHAR + group.title.length * NAME_CHAR + PADDING_X + 8);

/** Every node and group has an eye, and those with branches also have a button to fold them. */
const iconsWidth = (branches: Folding) => (branches === null ? ICON : 2 * ICON);

function toElkGroup(group: VisibleGroup): ElkNode {
  return {
    id: group.id,
    children: [],
    layoutOptions: {
      ...SPACING,
      'elk.padding': `[top=${HEADER},left=16,bottom=16,right=16]`,
      'elk.nodeSize.constraints': 'MINIMUM_SIZE',
      'elk.nodeSize.minimum': `(${headerWidth(group)},${HEADER})`,
    },
  };
}

/** For the layout a node is wider than on screen: it includes everything that sticks out of it. */
function toElkLeaf(node: VisibleNode, { width, height, outerLeft, outerRight, entries, exits }: Size): ElkNode {
  const port = (id: string, x: number, y: number): ElkPort => ({
    id,
    x,
    y,
    width: 0,
    height: 0,
    layoutOptions: { 'elk.port.side': x === 0 ? 'WEST' : 'EAST' },
  });
  const right = outerLeft + width + outerRight;
  return {
    id: node.id,
    width: right,
    height,
    layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
    ports: [
      ...entries.flatMap(({ callee, y, rows }) => [
        port(`in ${callee}`, 0, y),
        port(`return ${callee}`, 0, y + RESULT_GAP),
        ...rows.map((rowY, row) => port(`return ${callee} ${row}`, 0, rowY)),
      ]),
      ...exits
        .filter((exit) => !exit.folded)
        .flatMap((exit) => [port(`call ${exit.edge}`, right, exit.y), port(`result ${exit.edge}`, right, exit.y + RESULT_GAP)]),
    ],
  };
}

/** Returns are reversed for the layout, otherwise they would pull the caller to the right of the called method. */
function toElkEdge(edge: VisibleEdge): ElkExtendedEdge {
  const isReturn = edge.kind === 'return';
  return {
    id: edge.id,
    sources: [`${isReturn ? 'result' : 'call'} ${edge.call}`],
    targets: [isReturn ? `return ${edge.callee}${edge.row === null ? '' : ` ${edge.row}`}` : `in ${edge.callee}`],
    labels:
      edge.labels.length === 0
        ? []
        : [{ text: labelText(edge), width: labelWidth(edge), height: LABEL_HEIGHT, layoutOptions: { 'elk.edgeLabels.inline': 'true' } }],
  };
}

function placeEdge(edge: VisibleEdge, placed: ElkExtendedEdge, nodes: ReadonlyMap<string, PlacedNode>): PlacedEdge {
  const points = (placed.sections ?? []).flatMap((s) => [s.startPoint, ...(s.bendPoints ?? []), s.endPoint]);
  const isReturn = edge.kind === 'return';
  const caller = nodes.get(isReturn ? edge.target : edge.source)!;
  const callee = nodes.get(isReturn ? edge.source : edge.target)!;
  // The line runs up to the edges of the nodes themselves, past everything that sticks out of them.
  const [first] = points;
  if (first && caller.outerRight > 0) {
    points[0] = { x: caller.x + caller.width, y: first.y };
  }
  const last = points.at(-1);
  if (last && callee.outerLeft > 0) {
    points[points.length - 1] = { x: callee.x, y: last.y };
  }
  const [label] = placed.labels ?? [];
  return {
    ...edge,
    points: isReturn ? points.reverse() : points,
    ...(label ? { label: { x: label.x! + label.width! / 2, y: label.y! + label.height! / 2 } } : {}),
  };
}

/** What a node says. */
export function contentOf(node: Omit<VisibleNode, keyof Size>) {
  // The type is shown on nodes that are not in a group of their own type. It is part of the name, so it is not hidden.
  const type = node.group === null || node.group === MIDDLEWARES || node.group === FILTERS ? node.type : '';
  if (node.kind === 'choice') {
    // The arrows lead to the implementations, and those already show the method.
    return { type: '', name: node.type || node.name, caption: '', throws: [], returns: [] };
  }
  if (node.isCompact) {
    return { type, name: node.name, caption: '', throws: [], returns: [] };
  }
  // An ordinary method has no caption: the group title says it all.
  const caption = node.kind === 'method' ? (node.isAction ? 'Action' : '') : node.caption;
  return {
    type,
    name: node.name,
    caption: [caption, node.note].filter(Boolean).join(' · '),
    throws: node.throws,
    returns: node.returns,
  };
}

function measure(node: VisibleNode): Size {
  const { caption, type, name, throws, returns } = contentOf(node);
  const nameTop = PADDING_Y + (caption ? SMALL_ROW : 0) + (type ? SMALL_ROW : 0);
  const nameY = nameTop + NAME_ROW / 2;
  const listTop = nameTop + NAME_ROW;
  const throwsEnd = listTop + throws.length * LIST_ROW;
  const textEnd = throwsEnd + (returns.length > 0 ? RETURNS_GAP + returns.length * LIST_ROW : 0);
  const entries = node.isCompact
    ? placeCompactEntries(node.entries, nameY)
    : node.entries.map((entry) => ({
        ...entry,
        y: nameY,
        rows: returns.map((_, index) => throwsEnd + RETURNS_GAP + (index + 0.5) * LIST_ROW),
      }));
  const entriesEnd = Math.max(nameY, ...entries.map(bottomOf));
  const throwRows = node.throws.map((_, index) =>
    node.isCompact ? entriesEnd + (index + 1) * COMPACT_ROW : listTop + (index + 0.5) * LIST_ROW,
  );
  const exits = node.exits.map((exit, index) => ({
    ...exit,
    y: nameY + index * EXIT_ROW,
    stubWidth: exit.folded ? Math.ceil(Math.min(STUB_MAX_WIDTH, branchText(exit.folded).length * SMALL_CHAR + 28)) : 0,
  }));
  return {
    width: textWidth([
      [caption, SMALL_CHAR],
      [type, SMALL_CHAR],
      [name + (node.callsItself ? ' ↻' : ''), NAME_CHAR, iconsWidth(node.branches)],
      ...throws.map((item) => [`⚠ ${item.exception}`, SMALL_CHAR] as const),
      ...returns.map((item) => [`↩ ${describeReturn(item)}`, SMALL_CHAR] as const),
    ]),
    height: Math.max(textEnd, entriesEnd, ...throwRows, ...exits.map((e) => e.y + RESULT_GAP)) + PADDING_Y,
    outerLeft: throwRows.length > 0 ? THROW_ARROW : 0,
    outerRight: Math.max(0, ...exits.map((e) => e.stubWidth)),
    nameY,
    entries,
    exits,
    throwRows,
  };
}

/** The list of returns is not visible, but each one still goes out of its own point. */
function placeCompactEntries(entries: readonly Entry[], top: number): PlacedEntry[] {
  let y = top;
  return entries.map((entry) => {
    const start = y;
    const rows = Array.from({ length: entry.returns ?? 0 }, (_, index) => start + RESULT_GAP + index * COMPACT_ROW);
    const placed = { ...entry, y: start, rows };
    y = bottomOf(placed) + COMPACT_GAP;
    return placed;
  });
}

const bottomOf = ({ y, rows, returns }: PlacedEntry) => rows.at(-1) ?? (returns === null ? y + RESULT_GAP : y);

/** The caption of a folded arrow. */
export const branchText = ({ title, more, throws }: Branch) =>
  [title, more > 0 && `· ${more} more`, throws.length > 0 && '⚠'].filter(Boolean).join(' ');

function textWidth(lines: readonly (readonly [text: string, charWidth: number, icon?: number])[]) {
  const longest = Math.max(...lines.map(([text, charWidth, icon = 0]) => text.length * charWidth + icon));
  return Math.ceil(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, longest + PADDING_X)));
}

export const labelText = (edge: VisibleEdge) => edge.labels.join(', ');

export const labelWidth = (edge: VisibleEdge) => (edge.labels.length === 0 ? 0 : labelText(edge).length * LABEL_CHAR + 12);

const CORNER = 7;

/** A line through the points with rounded corners. */
export function toPath(points: readonly Point[]): string {
  return points
    .map((point, index) => {
      const previous = points[index - 1];
      const next = points[index + 1];
      if (!previous) {
        return `M ${point.x} ${point.y}`;
      }
      if (!next) {
        return `L ${point.x} ${point.y}`;
      }
      const radius = Math.min(CORNER, distance(previous, point) / 2, distance(point, next) / 2);
      const start = moveTowards(point, previous, radius);
      const end = moveTowards(point, next, radius);
      return `L ${start.x} ${start.y} Q ${point.x} ${point.y} ${end.x} ${end.y}`;
    })
    .join(' ');
}

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function moveTowards(from: Point, to: Point, length: number): Point {
  const total = distance(from, to);
  const share = total === 0 ? 0 : length / total;
  return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
}
