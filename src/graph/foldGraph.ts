import type { EdgeKind, FullGraph, GraphEdge, GraphGroup, GraphNode, NodeKind } from './buildGraph';
import { walk } from './reach';

/** What is hidden behind a folded arrow. */
export interface Branch {
  /** The method the arrow pointed to. */
  title: string;
  /** How many more methods are hidden along with it. */
  more: number;
  /** Exceptions thrown in the hidden part. */
  throws: string[];
}

/** An outgoing arrow of a node. */
export interface Exit {
  edge: string;
  title: string;
  /** The group of the called method. */
  targetGroup: string | null;
  /** Passing control down the pipeline cannot be folded: the whole endpoint is behind it. */
  canFold: boolean;
  /** null if the arrow is unfolded. */
  folded: Branch | null;
}

/** Whether all outgoing branches of a node or a group are folded. null if there is nothing to fold. */
export type Folding = 'folded' | 'unfolded' | null;

/** Where call arrows come in and returns go out. */
export interface Entry {
  /** The called node of the full graph. */
  callee: string;
  /** How many returns it has. null if there is no list and the return is a single common one. */
  returns: number | null;
}

/** A node on screen: a node of the full graph, or a group with hidden content. */
export interface VisibleNode extends Omit<GraphNode, 'kind'> {
  kind: NodeKind | 'group';
  entries: Entry[];
  exits: Exit[];
  branches: Folding;
  /** Only the name is shown. */
  isCompact: boolean;
  /** The nodes of the full graph that it shows. */
  members: string[];
}

export interface VisibleEdge {
  id: string;
  source: string;
  target: string;
  /** A return arrow goes from the called method to the caller. */
  kind: EdgeKind | 'return';
  /** The call arrow of the full graph. For a return, the one it was called by. */
  call: string;
  /** The called node of the full graph. A group may stand in for it on screen. */
  callee: string;
  /** For a return, its index in the returns of the method it comes from. null if the node has no such list. */
  row: number | null;
  labels: string[];
  isDelegate: boolean;
}

export interface VisibleGroup extends GraphGroup {
  /** Only counts the arrows that go out of the group. */
  branches: Folding;
}

export interface VisibleGraph {
  nodes: VisibleNode[];
  groups: VisibleGroup[];
  edges: VisibleEdge[];
}

/**
 * Removes folded arrows and everything reachable only through them.
 * What other visible places also call stays on screen.
 */
export function foldGraph(full: FullGraph, folded: ReadonlySet<string>): VisibleGraph {
  const outgoing = Map.groupBy(full.edges, (e) => e.source);
  // Passing control goes first, so that the request runs along the top edge.
  const exitsOf = (id: string) => (outgoing.get(id) ?? []).toSorted((a, b) => Number(isNext(b)) - Number(isNext(a)));
  const calleesOf = (id: string) => (outgoing.get(id) ?? []).filter((e) => !isNext(e)).map((e) => e.target);

  const isOpen = (edge: GraphEdge) => isNext(edge) || !folded.has(edge.id);
  const visible = walk([...full.stepEntries, ...full.endpointEntries], (id) =>
    (outgoing.get(id) ?? []).filter(isOpen).map((e) => e.target),
  );

  const nodes = [...visible].map((id): VisibleNode => {
    const node = full.nodes.get(id)!;
    const exits = exitsOf(id).map(toExit);
    return {
      ...node,
      entries: [{ callee: id, returns: node.kind === 'method' ? node.returns.length : null }],
      exits,
      branches: foldingOf(exits),
      isCompact: false,
      members: [id],
    };
  });
  const contents = Map.groupBy(nodes, (n) => n.group);
  const calls = full.edges.filter((e) => visible.has(e.source) && isOpen(e));
  return {
    nodes,
    groups: [...full.groups.values()].flatMap((group) => {
      const exits = contents.get(group.id)?.flatMap((n) => n.exits);
      return exits ? [{ ...group, branches: foldingOf(exits.filter((e) => e.targetGroup !== group.id)) }] : [];
    }),
    edges: calls.flatMap((e) => [{ ...e, call: e.id, callee: e.target, row: null }, ...createReturns(e)]),
  };

  function toExit(edge: GraphEdge): Exit {
    const target = full.nodes.get(edge.target)!;
    const title = titleOf(target);
    return {
      edge: edge.id,
      title,
      targetGroup: target.group,
      canFold: !isNext(edge),
      folded: isOpen(edge) ? null : describeBranch(edge.target, title),
    };
  }

  function describeBranch(target: string, title: string): Branch {
    const hidden = [...walk([target], calleesOf)].filter((id) => !visible.has(id)).map((id) => full.nodes.get(id)!);
    return {
      title,
      more: hidden.filter((n) => n.methodId !== undefined && n.id !== target).length,
      throws: [...new Set(hidden.flatMap((n) => n.throws).map((t) => t.exception))],
    };
  }

  function createReturns(call: GraphEdge): VisibleEdge[] {
    const base = { ...call, source: call.target, target: call.source, kind: 'return' as const, call: call.id, callee: call.target, labels: [] };
    const node = full.nodes.get(call.target)!;
    if (node.kind === 'method') {
      return node.returns.map((_, row) => ({ ...base, id: `${call.id}↩${row}`, row }));
    }
    // One arrow comes out of a choice of implementation, however many returns there are inside.
    return canReturn(node) ? [{ ...base, id: `${call.id}↩`, row: null }] : [];
  }

  function canReturn(node: GraphNode): boolean {
    switch (node.kind) {
      case 'method':
        return node.returns.length > 0;
      case 'choice':
        return calleesOf(node.id).some((id) => canReturn(full.nodes.get(id)!));
      case 'step':
        return true;
      case 'missing':
        return false;
    }
  }
}

function foldingOf(exits: readonly Exit[]): Folding {
  const branches = exits.filter((e) => e.canFold);
  return branches.length === 0 ? null : branches.every((e) => e.folded) ? 'folded' : 'unfolded';
}

/** The arrows that can be folded: in the whole graph, of one node, or going out of a group. */
export function listBranches(full: FullGraph, owner?: string): string[] {
  const groupOf = (id: string) => full.nodes.get(id)!.group;
  const isOwn = ({ source, target }: GraphEdge) =>
    owner === undefined || source === owner || (groupOf(source) === owner && groupOf(target) !== owner);
  return full.edges.filter((e) => !isNext(e) && isOwn(e)).map((e) => e.id);
}

/** The arrows to unfold to make the nodes visible. */
export function edgesToOpen(full: FullGraph, ids: Iterable<string>): Set<string> {
  // Shortest paths from the start of each part: for every node, the arrow that led to it.
  const cameBy = new Map<string, GraphEdge | null>([...full.stepEntries, ...full.endpointEntries].map((id) => [id, null]));
  for (const id of cameBy.keys()) {
    for (const edge of full.edges) {
      if (edge.source === id && !isNext(edge) && !cameBy.has(edge.target)) {
        cameBy.set(edge.target, edge);
      }
    }
  }
  const result = new Set<string>();
  for (const id of ids) {
    for (let edge = cameBy.get(id); edge; edge = cameBy.get(edge.source)) {
      result.add(edge.id);
    }
  }
  return result;
}

const isNext = (edge: GraphEdge) => edge.kind === 'next';

export const titleOf = (node: Pick<GraphNode, 'type' | 'name'>) => [node.type, node.name].filter(Boolean).join('.');
