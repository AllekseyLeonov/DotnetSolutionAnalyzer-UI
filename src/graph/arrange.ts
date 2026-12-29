import { BOUNDS_MARGIN, BOUNDS_TOP, headerWidth, type Box, type PlacedEdge, type PlacedGraph, type PlacedGroup, type PlacedNode, type Point } from './layout';

/**
 * How far the user moved nodes and groups from the places chosen by the layout. A node moves along with its group.
 * Offsets are stored, not coordinates: folding changes the layout, but what was moved stays moved.
 */
export type Offsets = ReadonlyMap<string, Point>;

export const NO_OFFSETS: Offsets = new Map();

/** Applies the offsets. What they do not affect stays the same objects, so that the screen does not render more than it has to. */
export function arrange(placed: PlacedGraph, offsets: Offsets): PlacedGraph {
  if (offsets.size === 0) {
    return placed;
  }
  const shiftOf = (node: PlacedNode): Point => {
    const own = offsets.get(node.id);
    const group = node.group === null ? undefined : offsets.get(node.group);
    return { x: (own?.x ?? 0) + (group?.x ?? 0), y: (own?.y ?? 0) + (group?.y ?? 0) };
  };
  const shifts = new Map(placed.nodes.map((n) => [n.id, shiftOf(n)]));
  const nodes = placed.nodes.map((n) => {
    const { x, y } = shifts.get(n.id)!;
    return x === 0 && y === 0 ? n : { ...n, x: n.x + x, y: n.y + y };
  });

  const before = Map.groupBy(placed.nodes, (n) => n.group);
  const after = Map.groupBy(nodes, (n) => n.group);
  const groups = placed.groups.map((g) => wrap(g, unite(before.get(g.id)!.map(fullBox)), unite(after.get(g.id)!.map(fullBox))));

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const lanes = createLanes(placed.edges);
  const edges = placed.edges.map((e) => moveEdge(e, shifts, byId, lanes));

  const boxes = [...nodes.map(fullBox), ...groups, ...edges.flatMap((e) => e.points.map((p) => ({ ...p, width: 0, height: 0 })))];
  const content = unite(boxes);
  return {
    source: placed.source,
    nodes,
    groups,
    edges,
    divider: moveDivider(placed.divider, nodes, groups),
    bounds: {
      x: content.x - BOUNDS_MARGIN,
      y: content.y - BOUNDS_TOP,
      width: content.width + 2 * BOUNDS_MARGIN,
      height: content.height + BOUNDS_TOP + BOUNDS_MARGIN,
    },
  };
}

/** The offsets after a node or a group is dragged to a new place. */
export function moveTo(placed: PlacedGraph, offsets: Offsets, id: string, position: Point): Offsets {
  const graph = arrange(placed, offsets);
  const box = graph.nodes.find((n) => n.id === id) ?? graph.groups.find((g) => g.id === id);
  if (!box) {
    return offsets;
  }
  const { x, y } = offsets.get(id) ?? { x: 0, y: 0 };
  return new Map(offsets).set(id, { x: x + position.x - box.x, y: y + position.y - box.y });
}

/** A node together with everything that sticks out of it. */
const fullBox = ({ x, y, width, height, outerLeft, outerRight }: PlacedNode): Box => ({
  x: x - outerLeft,
  y,
  width: outerLeft + width + outerRight,
  height,
});

function unite(boxes: readonly Box[]): Box {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y, width, height } of boxes) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** A frame keeps its margins around the content wherever the content is dragged. */
function wrap(group: PlacedGroup, before: Box, after: Box): PlacedGroup {
  if (before.x === after.x && before.y === after.y && before.width === after.width && before.height === after.height) {
    return group;
  }
  return {
    ...group,
    x: group.x + after.x - before.x,
    y: group.y + after.y - before.y,
    width: Math.max(headerWidth(group), group.width + after.width - before.width),
    height: group.height + after.height - before.height,
  };
}

const DIVIDER_GAP = 20;

/** The divider stays in place until a block pushes it: neither part may end up on the wrong side. */
function moveDivider(divider: number | null, nodes: readonly PlacedNode[], groups: readonly PlacedGroup[]): number | null {
  if (divider === null) {
    return null;
  }
  const parts = new Map(nodes.map((n) => [n.group ?? n.id, n.part]));
  const boxes = [...groups, ...nodes.filter((n) => n.group === null).map((n) => ({ id: n.id, ...fullBox(n) }))];
  const left = Math.max(...boxes.filter((b) => parts.get(b.id) === 'before').map((b) => b.x + b.width)) + DIVIDER_GAP;
  const right = Math.min(...boxes.filter((b) => parts.get(b.id) === 'endpoint').map((b) => b.x)) - DIVIDER_GAP;
  return left > right ? (left + right) / 2 : Math.min(Math.max(divider, left), right);
}

interface Lane {
  index: number;
  count: number;
}

const callerOf = (edge: PlacedEdge) => (edge.kind === 'return' ? edge.target : edge.source);
const calleeOf = (edge: PlacedEdge) => (edge.kind === 'return' ? edge.source : edge.target);

/** Each arrow has its own lane next to the caller, otherwise the vertical segments would merge into one line. */
function createLanes(edges: readonly PlacedEdge[]): Map<string, Lane> {
  const lanes = new Map<string, Lane>();
  for (const group of Map.groupBy(edges, callerOf).values()) {
    group.forEach((edge, index) => lanes.set(edge.id, { index, count: group.length }));
  }
  return lanes;
}

function moveEdge(
  edge: PlacedEdge,
  shifts: ReadonlyMap<string, Point>,
  nodes: ReadonlyMap<string, PlacedNode>,
  lanes: ReadonlyMap<string, Lane>,
): PlacedEdge {
  const source = shifts.get(edge.source)!;
  const target = shifts.get(edge.target)!;
  const start = edge.points[0];
  const end = edge.points.at(-1);
  if (!start || !end || (source.x === 0 && source.y === 0 && target.x === 0 && target.y === 0)) {
    return edge;
  }
  if (source.x === target.x && source.y === target.y) {
    return {
      ...edge,
      points: edge.points.map((p) => shift(p, source)),
      ...(edge.label ? { label: shift(edge.label, source) } : {}),
    };
  }

  const isReturn = edge.kind === 'return';
  const ends = [shift(start, source), shift(end, target)] as const;
  const [from, to] = isReturn ? [ends[1], ends[0]] : ends;
  const route = connect(from, to, nodes.get(callerOf(edge))!, nodes.get(calleeOf(edge))!, lanes.get(edge.id)!);
  return {
    ...edge,
    points: isReturn ? route.reverse() : route,
    ...(edge.label ? { label: findLabelPoint(route) } : {}),
  };
}

const shift = (point: Point, by: Point): Point => ({ x: point.x + by.x, y: point.y + by.y });

/** Distance between a node and the first turn of a line. */
const EXIT_GAP = 22;
const ENTRY_GAP = 16;
const LANE = 8;

/** Draws a line with right angles from the right edge of the caller to the left edge of the called node. */
function connect(from: Point, to: Point, caller: PlacedNode, callee: PlacedNode, { index, count }: Lane): Point[] {
  const outMin = from.x + caller.outerRight + EXIT_GAP;
  const inMax = to.x - callee.outerLeft - ENTRY_GAP;
  const room = inMax - outMin;
  if (room >= 0) {
    const x = outMin + index * Math.min(LANE, room / count);
    return from.y === to.y ? [from, to] : [from, { x, y: from.y }, { x, y: to.y }, to];
  }

  // The called node is to the left: go out to the right, come back between the nodes or below them, and enter from the left.
  const out = outMin + index * LANE;
  const back = inMax - index * LANE;
  const y = findChannel(caller, callee, { index, count });
  return [from, { x: out, y: from.y }, { x: out, y }, { x: back, y }, { x: back, y: to.y }, to];
}

function findChannel(caller: PlacedNode, callee: PlacedNode, { index, count }: Lane): number {
  const [upper, lower] = caller.y < callee.y ? [caller, callee] : [callee, caller];
  const top = upper.y + upper.height;
  const gap = lower.y - top;
  return gap > 0
    ? top + (gap * (index + 1)) / (count + 1)
    : Math.max(top, lower.y + lower.height) + EXIT_GAP + index * LANE;
}

/** The label goes on the longest horizontal segment. */
function findLabelPoint(points: readonly Point[]): Point {
  let best = { x: points[0]!.x, y: points[0]!.y, length: -1 };
  points.slice(1).forEach((point, index) => {
    const previous = points[index]!;
    const length = Math.abs(point.x - previous.x);
    if (previous.y === point.y && length > best.length) {
      best = { x: (previous.x + point.x) / 2, y: point.y, length };
    }
  });
  return { x: best.x, y: best.y };
}
