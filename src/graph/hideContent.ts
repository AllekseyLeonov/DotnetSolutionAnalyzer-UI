import type { FullGraph } from './buildGraph';
import type { VisibleGraph, VisibleGroup, VisibleNode } from './foldGraph';

/**
 * Hides the content of nodes and groups, leaving only names and arrows. Arrows are not merged:
 * a group keeps as many as went into it and out of it, and one for every throw inside.
 * Arrows between the nodes of a group are hidden together with them.
 */
export function hideContent(graph: VisibleGraph, hidden: ReadonlySet<string>): VisibleGraph {
  const groups = new Map(graph.groups.filter((g) => hidden.has(g.id)).map((g) => [g.id, g]));
  const contents = Map.groupBy(
    graph.nodes.filter((n) => n.group !== null && groups.has(n.group)),
    (n) => n.group!,
  );
  const shownAs = new Map([...contents].flatMap(([group, nodes]) => nodes.map((n) => [n.id, group])));
  const show = (id: string) => shownAs.get(id) ?? id;

  const edges = graph.edges
    .map((e) => ({ ...e, source: show(e.source), target: show(e.target) }))
    .filter((e) => e.source !== e.target);
  const called = new Set(edges.map((e) => e.callee));

  const nodes = new Map<string, VisibleNode>();
  for (const node of graph.nodes) {
    const id = show(node.id);
    if (id === node.id) {
      nodes.set(id, hidden.has(id) ? { ...node, isCompact: true } : node);
    } else if (!nodes.has(id)) {
      // The group takes the place of its first node, so that the layout order does not change.
      nodes.set(id, toNode(groups.get(id)!, contents.get(id)!));
    }
  }
  return { nodes: [...nodes.values()], groups: graph.groups.filter((g) => !groups.has(g.id)), edges };

  function toNode(group: VisibleGroup, members: VisibleNode[]): VisibleNode {
    return {
      id: group.id,
      kind: 'group',
      part: members[0]!.part,
      group: null,
      caption: '',
      type: '',
      name: group.title,
      isAction: false,
      callsItself: false,
      throws: members.flatMap((n) => n.throws),
      returns: [],
      entries: members.flatMap((n) => n.entries).filter((e) => called.has(e.callee)),
      exits: members
        .flatMap((n) => n.exits)
        .filter((e) => e.targetGroup !== group.id)
        .toSorted((a, b) => Number(a.canFold) - Number(b.canFold)),
      branches: group.branches,
      isCompact: true,
      members: members.map((n) => n.id),
    };
  }
}

/** Everything with content to hide: all groups, and the nodes inside them too, so that an opened group shows only names. */
export const listContents = (full: FullGraph): string[] => [...full.groups.keys(), ...full.nodes.keys()];
