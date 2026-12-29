import type { PlacedGraph, Point } from './layout';

export type Viewport = Point & { zoom: number };
export type Pane = { width: number; height: number };

const MARGIN = 24;

/** Smaller text cannot be read: a big graph opens at the start of the chain, not as a whole. */
const READABLE_ZOOM = 0.7;

/** To show a whole path the graph may get smaller, but the names should still be recognizable. */
const SMALLEST_ZOOM = 0.45;

/** How much to leave to the left of the divider when middleware does not fit, to show that there is something. */
const BEFORE_DIVIDER = 130;

/** The initial viewport: the whole graph, or the start of the endpoint if the graph is big. */
export function getStartViewport(graph: PlacedGraph, pane: Pane): Viewport {
  const { bounds } = graph;
  const fit = Math.min(1, (pane.width - 2 * MARGIN) / bounds.width, (pane.height - 2 * MARGIN) / bounds.height);
  const first = graph.nodes.find((n) => n.part === 'endpoint');
  if (fit >= READABLE_ZOOM || !first) {
    return {
      zoom: fit,
      x: (pane.width - bounds.width * fit) / 2 - bounds.x * fit,
      y: (pane.height - bounds.height * fit) / 2 - bounds.y * fit,
    };
  }
  const zoom = 0.85;
  const y = pane.height / 2 - (first.y + first.height / 2) * zoom;
  if (graph.divider !== null) {
    return { zoom, x: BEFORE_DIVIDER - graph.divider * zoom, y };
  }
  // The edge of the group with the first node should fit on the left too.
  const left = graph.groups.find((g) => g.id === first.group)?.x ?? first.x;
  return { zoom, x: MARGIN - left * zoom, y };
}

/**
 * Moves the graph so that the nodes are on screen. A group with hidden content stands in for the nodes inside it.
 * null if they are already fully visible.
 * Shows only the main one if all of them would make the graph too small to read.
 */
export function getRevealViewport(
  graph: PlacedGraph,
  ids: ReadonlySet<string>,
  mainId: string,
  pane: Pane,
  current: Viewport,
): Viewport | null {
  const nodes = graph.nodes.filter((n) => n.members.some((id) => ids.has(id)));
  if (nodes.length === 0) {
    return null;
  }
  const left = Math.min(...nodes.map((n) => n.x));
  const top = Math.min(...nodes.map((n) => n.y));
  const right = Math.max(...nodes.map((n) => n.x + n.width));
  const bottom = Math.max(...nodes.map((n) => n.y + n.height));

  const isVisible =
    left * current.zoom + current.x >= 0 &&
    top * current.zoom + current.y >= 0 &&
    right * current.zoom + current.x <= pane.width &&
    bottom * current.zoom + current.y <= pane.height;
  if (isVisible) {
    return null;
  }

  // There is no need to zoom in, and zooming out only helps when the nodes do not fit.
  const zoom = Math.min(current.zoom, (pane.width - 2 * MARGIN) / (right - left), (pane.height - 2 * MARGIN) / (bottom - top));
  if (zoom < SMALLEST_ZOOM && ids.size > 1) {
    return getRevealViewport(graph, new Set([mainId]), mainId, pane, { ...current, zoom: Math.max(current.zoom, READABLE_ZOOM) });
  }
  return { zoom, x: (pane.width - (left + right) * zoom) / 2, y: (pane.height - (top + bottom) * zoom) / 2 };
}

/** After a button of a node or a group is pressed, its name stays in place, and so does the button under the cursor. */
export function keepInPlace(before: PlacedGraph, after: PlacedGraph, id: string, current: Viewport): Viewport {
  const old = findName(before, id);
  const moved = findName(after, id);
  if (!old || !moved) {
    return current;
  }
  const { zoom } = current;
  return { zoom, x: current.x + (old.x - moved.x) * zoom, y: current.y + (old.y - moved.y) * zoom };
}

function findName(graph: PlacedGraph, id: string): Point | undefined {
  const box = graph.nodes.find((n) => n.id === id) ?? graph.groups.find((g) => g.id === id);
  return box && { x: box.x, y: box.y + box.nameY };
}
