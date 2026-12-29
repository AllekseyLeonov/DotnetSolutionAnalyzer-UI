import { describe, expect, it } from 'vitest';
import { direct, makeSchema, sampleSchema, viaDi } from '../testSchema';
import type { ApiException, ApiMethod, ApiSchema } from '../schema/types';
import { NO_OFFSETS, arrange, moveTo } from './arrange';
import { FILTERS, MIDDLEWARES, buildGraph, type FullGraph } from './buildGraph';
import { findExceptionPath, listExceptions } from './exceptionPath';
import { edgesToOpen, foldGraph, listBranches, titleOf, type VisibleGraph } from './foldGraph';
import { hideContent, listContents } from './hideContent';
import { THROW_ARROW, branchText, contentOf, placeGraph, toPath, type PlacedGraph } from './layout';
import { findUsages } from './reach';
import { getRevealViewport, getStartViewport, keepInPlace } from './viewport';

const GET_ORDER = 1;
const nameOf = (full: FullGraph, id: string) => titleOf(full.nodes.get(id)!);
const sampleGroup = (full: FullGraph, title: string) => [...full.groups.values()].find((g) => g.title === title)!.id;
const names = (full: FullGraph, ids: Iterable<string>) => [...ids].map((id) => nameOf(full, id));

/** Folds arrows given as "caller > called". */
function fold(full: FullGraph, ...arrows: string[]) {
  const ids = arrows.map((arrow) => full.edges.find((e) => `${nameOf(full, e.source)} > ${nameOf(full, e.target)}` === arrow)!.id);
  return foldGraph(full, new Set(ids));
}

/** Arrows as "from > to (labels)", returns as "from < caller #index in the list". */
function arrows(full: FullGraph, graph: VisibleGraph, kind: 'calls' | 'returns') {
  return graph.edges
    .filter((e) => (e.kind === 'return') === (kind === 'returns'))
    .map((e) => {
      const labels = e.labels.length > 0 ? ` (${e.labels.join(', ')})` : '';
      const row = e.row === null ? '' : ` #${e.row}`;
      return `${nameOf(full, e.source)} ${kind === 'calls' ? '>' : '<'} ${nameOf(full, e.target)}${row}${labels}`;
    });
}

const calls = (schema: ApiSchema, ...folded: string[]) => {
  const full = buildGraph(schema, 0);
  return arrows(full, fold(full, ...folded), 'calls');
};
const returns = (schema: ApiSchema, ...folded: string[]) => {
  const full = buildGraph(schema, 0);
  return arrows(full, fold(full, ...folded), 'returns');
};

/** Adds a middleware with one method to the pipeline. */
function addMiddleware(schema: ApiSchema, method: string, conditional = false) {
  schema.pipeline.push({ kind: 'middleware', type: `Type_${method}`, conditional, methods: [method], exceptions: [] });
}

const thrown = (thrownIn: string, line: number, type = 'E'): ApiException => ({
  type,
  thrownIn,
  line,
  escapes: true,
  unhandled: true,
  handledBy: [],
});

const twoReturns: ApiMethod['returns'] = [
  { kind: 'return', line: 2, expression: 'x' },
  { kind: 'return', line: 3, expression: 'y' },
];

describe('buildGraph', () => {
  it('builds the sample chain together with middleware', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    expect(arrows(full, fold(full), 'calls').sort()).toEqual(
      [
        'RequestLoggingMiddleware.InvokeAsync > UseExceptionHandler',
        'RequestLoggingMiddleware.InvokeAsync > RequestLoggingMiddleware.LogRequest',
        'UseExceptionHandler > GlobalExceptionHandler.TryHandleAsync (on exception)',
        'GlobalExceptionHandler.TryHandleAsync > GlobalExceptionHandler.GetStatusCode',
        'UseExceptionHandler > OrdersController.GetById',
        'OrdersController.GetById > OrdersController.EnsureValidId',
        'OrdersController.GetById > OrderService.GetById (IOrderService)',
        'OrderService.GetById > OrderService.WithStock',
        'OrderService.WithStock > OrderService.IsInStock',
        'OrderService.IsInStock > IStockProvider.GetAvailable',
        'IStockProvider.GetAvailable > StubStockProvider.GetAvailable (Scoped)',
        'IStockProvider.GetAvailable > WarehouseStockProvider.GetAvailable (Scoped)',
      ].sort(),
    );
  });

  it('puts methods of one type into a group, and all middleware into a common one', () => {
    const { groups, nodes } = buildGraph(sampleSchema(), GET_ORDER);
    expect([...groups.values()].map((g) => [g.caption, g.title])).toEqual([
      ['', 'Middlewares'],
      ['Controller', 'OrdersController'],
      ['Service', 'OrderService'],
      ['Service', 'StubStockProvider'],
      ['Service', 'WarehouseStockProvider'],
    ]);
    const before = [...nodes.values()].filter((n) => n.part === 'before');
    expect(before.map((n) => [n.name, n.group])).toEqual(
      ['InvokeAsync', 'UseExceptionHandler', 'TryHandleAsync', 'LogRequest', 'GetStatusCode'].map((n) => [n, MIDDLEWARES]),
    );
  });

  it('puts filters between middleware and the action', () => {
    const schema = makeSchema({ a: [], f: [], g: [], m: [] });
    addMiddleware(schema, 'm', true);
    schema.endpoints[0]!.filters = [
      { type: 'Type_f', scope: 'global', methods: ['f'] },
      { type: 'Both', scope: 'action', methods: ['f', 'g'] },
    ];
    const full = buildGraph(schema, 0);
    expect(calls(schema).sort()).toEqual(['Both > Type_a.a', 'Both > Type_f.f', 'Both > Type_g.g', 'Type_f.f > Both', 'Type_m.m > Type_f.f']);
    expect(['f', 'g', 'filter:1'].map((id) => full.nodes.get(id)!.group)).toEqual([FILTERS, FILTERS, FILTERS]);
    expect([full.nodes.get('before:m')!.note, full.nodes.get('f')!.note]).toEqual(['conditional', 'global']);
  });

  it('draws a method shared by middleware and the endpoint on both sides of the divider', () => {
    const schema = makeSchema({ a: [direct('s')], m: [direct('s')], s: [direct('t')], t: [] });
    addMiddleware(schema, 'm');
    const { nodes, edges } = buildGraph(schema, 0);
    expect([...nodes.values()].filter((n) => n.name === 's').map((n) => n.part).sort()).toEqual(['before', 'endpoint']);
    const crossing = edges.filter((e) => nodes.get(e.source)!.part !== nodes.get(e.target)!.part);
    expect(crossing.map((e) => [e.source, e.target, e.kind])).toEqual([['before:m', 'a', 'next']]);
  });

  it('draws a shared method and a shared choice once', () => {
    const full = buildGraph(
      makeSchema({ a: [direct('b'), direct('c')], b: [direct('d'), viaDi('x', 'y')], c: [direct('d'), viaDi('x', 'y')], d: [], x: [], y: [] }),
      0,
    );
    expect(full.nodes.size).toBe(7);
    expect(full.edges).toHaveLength(8);
  });

  it('marks the default implementation', () => {
    expect(calls(makeSchema({ a: [viaDi('x', 'y')], x: [], y: [] }))).toContain('IService.Run > Type_y.y (Scoped, default)');
  });

  it('does not loop on recursion', () => {
    const schema = makeSchema({ a: [direct('b')], b: [direct('a'), direct('b')] });
    expect(calls(schema)).toEqual(['Type_a.a > Type_b.b', 'Type_b.b > Type_a.a']);
    expect([...buildGraph(schema, 0).nodes.values()].map((n) => n.callsItself)).toEqual([false, true]);
  });

  it('shows a dead end when there are no implementations, and draws no return from it', () => {
    const schema = makeSchema({ a: [{ ...viaDi(), kind: 'interface' }] });
    expect([...buildGraph(schema, 0).nodes.values()][1]).toMatchObject({ kind: 'missing', type: 'IService', name: 'Run' });
    expect(returns(schema)).toEqual([]);
  });

  it('treats a call as a delegate only if all the calls are', () => {
    const delegate = { ...direct('b'), kind: 'reference' as const };
    expect(buildGraph(makeSchema({ a: [delegate], b: [] }), 0).edges[0]!.isDelegate).toBe(true);
    expect(buildGraph(makeSchema({ a: [delegate, direct('b')], b: [] }), 0).edges[0]!.isDelegate).toBe(false);
  });
});

describe('returns', () => {
  it('draws a separate arrow from every return to every caller', () => {
    const schema = makeSchema({ a: [direct('b'), direct('c')], b: [direct('c')], c: [] });
    schema.methods.c!.returns = twoReturns;
    expect(returns(schema).filter((r) => r.startsWith('Type_c'))).toEqual([
      'Type_c.c < Type_a.a #0',
      'Type_c.c < Type_a.a #1',
      'Type_c.c < Type_b.b #0',
      'Type_c.c < Type_b.b #1',
    ]);
  });

  it('draws no return from a method that does not return', () => {
    const schema = makeSchema({ a: [direct('b')], b: [] });
    schema.methods.b!.returns = [];
    expect(returns(schema)).toEqual([]);
  });

  it('brings the returns of implementations together at the choice', () => {
    const schema = makeSchema({ a: [viaDi('x', 'y')], x: [], y: [] });
    schema.methods.x!.returns = twoReturns;
    expect(returns(schema).sort()).toEqual([
      'IService.Run < Type_a.a',
      'Type_x.x < IService.Run #0',
      'Type_x.x < IService.Run #1',
      'Type_y.y < IService.Run #0',
    ]);
  });

  it('returns the response from the action back through middleware', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const items = arrows(full, fold(full), 'returns');
    expect(items).toContain('OrdersController.GetById < UseExceptionHandler #0');
    expect(items).toContain('UseExceptionHandler < RequestLoggingMiddleware.InvokeAsync');
  });

  it('hides a return together with the folded arrow', () => {
    const schema = makeSchema({ a: [direct('b'), direct('c')], b: [direct('c')], c: [] });
    expect(returns(schema, 'Type_a.a > Type_c.c')).toEqual(['Type_b.b < Type_a.a #0', 'Type_c.c < Type_b.b #0']);
  });
});

describe('exception arrows', () => {
  // Methods s1 and s2 are in one group S. s2 is only called from inside the group.
  const throwing = () => {
    const schema = makeSchema({ a: [direct('s1')], s1: [direct('s2')], s2: [], m: [] });
    schema.methods.s1!.type = schema.methods.s2!.type = 'S';
    schema.endpoints[0]!.exceptions = [thrown('s1', 7), thrown('s1', 5), thrown('s2', 3, 'F')];
    return schema;
  };
  const place = (schema: ApiSchema, ...hidden: string[]) =>
    placeGraph(hideContent(foldGraph(buildGraph(schema, 0), new Set()), new Set(hidden)));
  const find = (graph: PlacedGraph, id: string) => graph.nodes.find((n) => n.id === id)!;

  it('gives every throw its own arrow, in the order of the code', () => {
    const { nodes } = buildGraph(throwing(), 0);
    expect(nodes.get('s1')!.throws.map((t) => t.line)).toEqual([5, 7]);
    expect(nodes.get('a')!.throws).toEqual([]);
  });

  it('does not repeat a throw that several pipeline steps lead to', () => {
    const schema = throwing();
    addMiddleware(schema, 'm');
    addMiddleware(schema, 'm');
    schema.pipeline.forEach((step) => (step.exceptions = [thrown('m', 1)]));
    expect(buildGraph(schema, 0).nodes.get('before:m')!.throws).toHaveLength(1);
  });

  it('starts every arrow at its own row of the list', async () => {
    const { throwRows, nameY, height } = find(await place(throwing()), 's1');
    expect(throwRows[0]).toBeGreaterThan(nameY);
    expect(throwRows[1]! - throwRows[0]!).toBe(19);
    expect(throwRows[1]).toBeLessThan(height);
  });

  it('keeps every arrow when the content of a method or a group is hidden', async () => {
    const [method, group] = await Promise.all([place(throwing(), 's1'), place(throwing(), 'type:Test.S')]);
    expect(contentOf(find(method, 's1')).throws).toEqual([]);
    expect(find(method, 's1').throwRows).toHaveLength(2);

    const { throws, throwRows, entries, height } = find(group, 'type:Test.S');
    expect(throws.map((t) => [t.node, t.line])).toEqual([['s1', 5], ['s1', 7], ['s2', 3]]);
    const taken = [...throwRows, ...entries.flatMap((e) => [e.y, ...e.rows])];
    expect(new Set(taken).size).toBe(taken.length);
    expect(Math.max(...taken)).toBeLessThan(height);
  });

  it('leaves room for the arrows, and other lines still reach the node itself', async () => {
    const { nodes, groups, edges } = await place(throwing());
    for (const node of nodes.filter((n) => n.throws.length > 0)) {
      expect(node.x - THROW_ARROW).toBeGreaterThan(groups.find((g) => g.id === node.group)!.x);
      for (const edge of edges.filter((e) => e.callee === node.id)) {
        const line = edge.kind === 'return' ? edge.points : edge.points.toReversed();
        expect(line[0]!.x).toBeCloseTo(node.x);
        expect(line[1]!.x).toBeLessThan(node.x - THROW_ARROW);
      }
    }
  });

  it('keeps room for the arrows after a node is moved', async () => {
    const placed = await place(throwing());
    const node = find(placed, 's1');
    const moved = arrange(placed, moveTo(placed, NO_OFFSETS, 's1', { x: node.x + 200, y: node.y + 150 }));
    const call = moved.edges.find((e) => e.id === 'a→s1')!;
    expect(call.points.at(-1)!.x).toBeCloseTo(node.x + 200);
    expect(call.points.at(-2)!.x).toBeLessThan(node.x + 200 - THROW_ARROW);
  });
});

describe('contentOf', () => {
  it('shows only the interface name at a choice of implementation', () => {
    const { nodes } = foldGraph(buildGraph(makeSchema({ a: [viaDi('x', 'y')], x: [], y: [] }), 0), new Set());
    const choice = nodes.find((n) => n.kind === 'choice')!;
    expect(contentOf(choice)).toEqual({ type: '', name: 'IService', caption: '', throws: [], returns: [] });
    expect(titleOf(choice)).toBe('IService.Run');
  });

  it('keeps the method name when no implementation is found: it is not shown anywhere else', () => {
    const { nodes } = foldGraph(buildGraph(makeSchema({ a: [viaDi()] }), 0), new Set());
    expect(contentOf(nodes[1]!)).toMatchObject({ type: 'IService', name: 'Run', caption: 'Implementation not found' });
  });
});

describe('foldGraph', () => {
  // a → b → c → e, a → d → c: method c is shared.
  const shared = () => makeSchema({ a: [direct('b'), direct('d')], b: [direct('c'), direct('p')], c: [direct('e')], d: [direct('c')], e: [], p: [] });
  const B = 'Type_a.a > Type_b.b';
  const D = 'Type_a.a > Type_d.d';
  const shown = (schema: ApiSchema, ...folded: string[]) => {
    const full = buildGraph(schema, 0);
    return fold(full, ...folded).nodes.map((n) => n.id);
  };
  const branches = (graph: VisibleGraph, id: string) =>
    graph.nodes.find((n) => n.id === id)!.exits.map((e) => (e.folded ? branchText(e.folded) : e.title));

  it('hides the whole branch but keeps what is called from other places', () => {
    expect(shown(shared(), B)).toEqual(['a', 'd', 'c', 'e']);
    expect(shown(shared(), B, D)).toEqual(['a']);
    expect(shown(shared(), 'Type_b.b > Type_c.c')).toEqual(['a', 'b', 'd', 'p', 'c', 'e']);
  });

  it('folds the arrows of one method independently', () => {
    const full = buildGraph(shared(), 0);
    expect(branches(fold(full, B), 'a')).toEqual(['Type_b.b · 1 more', 'Type_d.d']);
    expect(branches(fold(full, B, D), 'a')).toEqual(['Type_b.b · 3 more', 'Type_d.d · 2 more']);
  });

  it('marks a folded arrow with the exceptions thrown inside', () => {
    const schema = shared();
    schema.endpoints[0]!.exceptions = [thrown('p', 1), thrown('p', 2)];
    const full = buildGraph(schema, 0);
    const [branch] = fold(full, B).nodes[0]!.exits;
    expect(branch!.folded).toEqual({ title: 'Type_b.b', more: 1, throws: ['E'] });
    expect(branchText(branch!.folded!)).toBe('Type_b.b · 1 more ⚠');
  });

  it('can fold one implementation out of several', () => {
    const schema = makeSchema({ a: [viaDi('x', 'y')], x: [direct('z')], y: [], z: [] });
    expect(shown(schema, 'IService.Run > Type_x.x').slice(2)).toEqual(['y']);
  });

  it('does not fold passing control down the pipeline', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const next = full.edges.filter((e) => e.kind === 'next');
    const graph = foldGraph(full, new Set(next.map((e) => e.id)));
    expect(graph.nodes).toHaveLength(full.nodes.size);
    const exits = graph.nodes.find((n) => n.name === 'InvokeAsync')!.exits;
    expect(exits.map((e) => [e.title, e.canFold])).toEqual([
      ['UseExceptionHandler', false],
      ['RequestLoggingMiddleware.LogRequest', true],
    ]);
  });

  it('removes the frame of a group when nothing is left in it', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const graph = fold(full, 'OrdersController.GetById > OrderService.GetById');
    expect(graph.groups.map((g) => g.title)).toEqual(['Middlewares', 'OrdersController']);
  });

  it('finds the arrows to unfold for a method', () => {
    const schema = shared();
    schema.methods.m = { ...schema.methods.a!, type: 'Type_m', name: 'm', calls: [direct('e')] };
    addMiddleware(schema, 'm');
    const full = buildGraph(schema, 0);
    expect([...edgesToOpen(full, ['p'])].sort()).toEqual(['a→b', 'b→p']);
    expect([...edgesToOpen(full, ['before:e'])]).toEqual(['before:m→before:e']);
    expect([...edgesToOpen(full, ['a', 'before:m'])]).toEqual([]);
  });
});

describe('all branches', () => {
  // Methods s1 and s2 are in one group S. s1 calls s2 inside the group, and both call x outside it.
  const service = () => {
    const schema = makeSchema({ a: [direct('s1')], s1: [direct('s2'), direct('x')], s2: [direct('x'), direct('y')], x: [], y: [] });
    schema.methods.s1!.type = schema.methods.s2!.type = 'S';
    return buildGraph(schema, 0);
  };
  const S = 'type:Test.S';

  it('of a method are all its calls, of a group only those that go out of it', () => {
    expect(listBranches(service(), 's1').sort()).toEqual(['s1→s2', 's1→x']);
    expect(listBranches(service(), S).sort()).toEqual(['s1→x', 's2→x', 's2→y']);
    expect(listBranches(service())).toHaveLength(5);
  });

  it('of a group fold without hiding its own methods', () => {
    const full = service();
    const { nodes, groups } = foldGraph(full, new Set(listBranches(full, S)));
    expect(nodes.map((n) => n.id)).toEqual(['a', 's1', 's2']);
    expect(groups.find((g) => g.id === S)!.branches).toBe('folded');
    // s1 still has an open arrow to s2.
    expect(nodes.map((n) => n.branches)).toEqual(['unfolded', 'unfolded', 'folded']);
  });

  it('are nothing to fold for a method without calls and for a group that calls nothing outside', () => {
    const { nodes, groups } = foldGraph(service(), new Set());
    expect(nodes.find((n) => n.id === 'x')!.branches).toBeNull();
    expect(groups.map((g) => [g.title, g.branches])).toEqual([['Type_a', 'unfolded'], ['S', 'unfolded'], ['Type_x', null], ['Type_y', null]]);
  });

  it('of the whole graph fold down to the pipeline and the action, and unfold one level at a time', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const all = listBranches(full);
    expect(foldGraph(full, new Set(all)).nodes.map((n) => n.name)).toEqual(['InvokeAsync', 'UseExceptionHandler', 'GetById']);

    const toService = full.edges.find((e) => titleOf(full.nodes.get(e.target)!) === 'OrderService.GetById')!.id;
    const opened = foldGraph(full, new Set(all.filter((id) => id !== toService)));
    expect(opened.nodes.map((n) => titleOf(n)).slice(3)).toEqual(['OrderService.GetById']);
    expect(opened.nodes.at(-1)!.branches).toBe('folded');
  });

  it('keep their button on a group with hidden content', () => {
    const full = service();
    const hidden = (folded: string[]) => hideContent(foldGraph(full, new Set(folded)), new Set([S])).nodes.find((n) => n.id === S)!;
    expect(hidden([]).branches).toBe('unfolded');
    expect(hidden(listBranches(full, S)).branches).toBe('folded');
    expect(hidden(listBranches(full, S)).exits.every((e) => e.folded)).toBe(true);
  });

  it('leave room for the button next to the name', async () => {
    const schema = makeSchema({ a: [direct('b')], b: [direct('c')], c: [] });
    schema.methods.b!.name = schema.methods.c!.name = 'AMethodWithALongName';
    const { nodes } = await placeGraph(foldGraph(buildGraph(schema, 0), new Set()));
    expect(nodes[1]!.width - nodes[2]!.width).toBe(20);
  });
});

describe('listContents', () => {
  it('hides everything: only names are left, also inside a group that is opened again', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const all = new Set(listContents(full));
    const closed = hideContent(foldGraph(full, new Set()), all);
    expect(closed.groups).toEqual([]);
    expect(closed.nodes.every((n) => n.isCompact)).toBe(true);

    all.delete(MIDDLEWARES);
    const opened = hideContent(foldGraph(full, new Set()), all);
    expect(opened.groups.map((g) => g.title)).toEqual(['Middlewares']);
    expect(opened.nodes.every((n) => n.isCompact)).toBe(true);
  });
});

describe('hideContent', () => {
  const groupOf = (id: string) => `type:Test.Type_${id}`;
  // Methods s1 and s2 are in one group S and call each other and the shared x.
  const service = () => {
    const schema = makeSchema({ a: [direct('s1'), direct('s2')], s1: [direct('s2'), direct('x')], s2: [direct('x')], x: [] });
    schema.methods.s1!.type = schema.methods.s2!.type = 'S';
    schema.methods.s2!.returns = twoReturns;
    return schema;
  };
  const hide = (schema: ApiSchema, hidden: string[], folded: string[] = []) => {
    const full = buildGraph(schema, 0);
    return hideContent(fold(full, ...folded), new Set(hidden));
  };

  it('keeps every arrow that goes into a hidden group and out of it, and merges none', () => {
    const { nodes, groups, edges } = hide(service(), ['type:Test.S']);
    expect(nodes.map((n) => [n.id, n.kind])).toEqual([['a', 'method'], ['type:Test.S', 'group'], ['x', 'method']]);
    expect(groups.map((g) => g.title)).toEqual(['Type_a', 'Type_x']);
    const count = (from: string, to: string) => edges.filter((e) => e.source === from && e.target === to).length;
    expect(count('a', 'type:Test.S')).toBe(2);
    // One return from s1 and two from s2.
    expect(count('type:Test.S', 'a')).toBe(3);
    expect(count('type:Test.S', 'x')).toBe(2);
    expect(count('x', 'type:Test.S')).toBe(2);
    expect(edges).toHaveLength(9);
  });

  it('keeps the fold buttons of the outer arrows of a hidden group', () => {
    const [, group] = hide(service(), ['type:Test.S'], ['S.s2 > Type_x.x']).nodes;
    expect(group!.exits.map((e) => [e.edge, e.folded !== null])).toEqual([['s1→x', false], ['s2→x', true]]);
    expect(group!.entries).toEqual([{ callee: 's1', returns: 1 }, { callee: 's2', returns: 2 }]);
  });

  it('leaves only the name of a hidden method and does not change the arrows', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const open = fold(full);
    const id = open.nodes.find((n) => n.name === 'IsInStock')!.id;
    const hidden = hideContent(open, new Set([id]));
    expect(hidden.edges).toEqual(open.edges);
    expect(hidden.nodes.filter((n) => n.isCompact).map((n) => n.id)).toEqual([id]);
  });

  it('hides all groups at once and keeps the graph connected', () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const { nodes, edges } = hideContent(fold(full), new Set(full.groups.keys()));
    expect(nodes.map((n) => n.name)).toEqual([
      'Middlewares', 'OrdersController', 'OrderService', 'GetAvailable', 'StubStockProvider', 'WarehouseStockProvider',
    ]);
    const next = edges.filter((e) => e.kind === 'next');
    expect(next.map((e) => [e.source, nodes.find((n) => n.id === e.target)!.name])).toEqual([[MIDDLEWARES, 'OrdersController']]);
  });

  it('gives every arrow of a hidden group a point of its own', async () => {
    const graph = hide(service(), ['type:Test.S']);
    const placed = await placeGraph(graph);
    const group = placed.nodes.find((n) => n.kind === 'group')!;
    const own = placed.edges.filter((e) => e.source === group.id || e.target === group.id);
    const ends = own.map((e) => (e.source === group.id ? e.points[0]! : e.points.at(-1)!));
    expect(new Set(ends.map((p) => `${Math.round(p.x)}:${Math.round(p.y)}`)).size).toBe(own.length);
    for (const point of ends) {
      expect(point.y).toBeGreaterThan(group.y);
      expect(point.y).toBeLessThan(group.y + group.height);
      expect([group.x, group.x + group.width].some((x) => Math.abs(x - point.x) < 1)).toBe(true);
    }
  });

  it('makes a hidden method smaller, but every return still goes out separately', async () => {
    const schema = makeSchema({ a: [direct('b')], b: [] });
    schema.methods.b!.returns = [...twoReturns, ...twoReturns];
    const [open, compact] = await Promise.all([placeGraph(hide(schema, [])), placeGraph(hide(schema, ['b']))]);
    const find = (graph: PlacedGraph) => graph.nodes.find((n) => n.id === 'b')!;
    expect(find(compact).height).toBeLessThan(find(open).height);
    const starts = compact.edges.filter((e) => e.kind === 'return').map((e) => e.points[0]!.y);
    expect(new Set(starts).size).toBe(4);
  });

  it('hides one group by its id and leaves the others alone', () => {
    const schema = makeSchema({ a: [direct('b')], b: [direct('c')], c: [] });
    expect(hide(schema, [groupOf('b')]).nodes.map((n) => n.isCompact)).toEqual([false, true, false]);
  });
});

describe('moving', () => {
  const full = buildGraph(sampleSchema(), GET_ORDER);
  const byName = (graph: PlacedGraph, name: string) => graph.nodes.find((n) => n.name === name)!;
  const service = sampleGroup(full, 'OrderService');
  const groupBox = (graph: PlacedGraph, id: string) => graph.groups.find((g) => g.id === id)!;

  /** Arrows end at the same points of the nodes as before the move. */
  function expectAttached(before: PlacedGraph, after: PlacedGraph) {
    const anchor = (graph: PlacedGraph, id: string, point: { x: number; y: number }) => {
      const node = graph.nodes.find((n) => n.id === id)!;
      return [Math.round(point.x - node.x), Math.round(point.y - node.y)];
    };
    after.edges.forEach((edge, index) => {
      const old = before.edges[index]!;
      expect(anchor(after, edge.source, edge.points[0]!)).toEqual(anchor(before, old.source, old.points[0]!));
      expect(anchor(after, edge.target, edge.points.at(-1)!)).toEqual(anchor(before, old.target, old.points.at(-1)!));
      for (let i = 1; i < edge.points.length; i++) {
        const [a, b] = [edge.points[i - 1]!, edge.points[i]!];
        expect(Math.abs(a.x - b.x) < 0.01 || Math.abs(a.y - b.y) < 0.01).toBe(true);
      }
    });
  }

  it('puts a node where it was dragged and stretches the frame after it', async () => {
    const placed = await placeGraph(fold(full));
    const node = byName(placed, 'WithStock');
    const moved = arrange(placed, moveTo(placed, NO_OFFSETS, node.id, { x: node.x + 40, y: node.y + 300 }));
    expect(byName(moved, 'WithStock')).toMatchObject({ x: node.x + 40, y: node.y + 300 });
    const [before, after] = [groupBox(placed, service), groupBox(moved, service)];
    expect(after.y).toBe(before.y);
    expect(after.y + after.height).toBeGreaterThan(node.y + 300 + node.height);
    expectAttached(placed, moved);
  });

  it('moves a group with all its nodes, and the next drag continues from the new place', async () => {
    const placed = await placeGraph(fold(full));
    const start = groupBox(placed, service);
    const once = moveTo(placed, NO_OFFSETS, service, { x: start.x - 100, y: start.y + 250 });
    const twice = moveTo(placed, once, service, { x: start.x + 10, y: start.y - 60 });
    const moved = arrange(placed, twice);
    expect(groupBox(moved, service)).toMatchObject({ x: start.x + 10, y: start.y - 60, width: start.width, height: start.height });
    for (const node of placed.nodes) {
      const isInside = node.group === service;
      expect(moved.nodes.find((n) => n.id === node.id)).toMatchObject({ x: node.x + (isInside ? 10 : 0), y: node.y - (isInside ? 60 : 0) });
    }
    expectAttached(placed, moved);
  });

  it('connects arrows to a node even if the called method is dragged to the left of the caller', async () => {
    const placed = await placeGraph(fold(full));
    const node = byName(placed, 'EnsureValidId');
    const action = placed.nodes.find((n) => n.isAction)!;
    for (const y of [action.y, action.y + 400, action.y - 400]) {
      expectAttached(placed, arrange(placed, moveTo(placed, NO_OFFSETS, node.id, { x: action.x - 300, y })));
    }
  });

  it('keeps the same objects for everything the move does not affect', async () => {
    const placed = await placeGraph(fold(full));
    const node = placed.nodes.at(-1)!;
    const moved = arrange(placed, moveTo(placed, NO_OFFSETS, node.id, { x: node.x, y: node.y + 80 }));
    expect(moved.nodes.filter((n, i) => n !== placed.nodes[i])).toHaveLength(1);
    expect(moved.groups.filter((g, i) => g !== placed.groups[i])).toHaveLength(1);
    expect(moved.edges.filter((e, i) => e !== placed.edges[i]).every((e) => [e.source, e.target].includes(node.id))).toBe(true);
    expect(arrange(placed, NO_OFFSETS)).toBe(placed);
  });

  it('moves the divider when a block is pushed against it', async () => {
    const placed = await placeGraph(fold(full));
    const start = groupBox(placed, MIDDLEWARES);
    const shiftBy = (dx: number) => arrange(placed, moveTo(placed, NO_OFFSETS, MIDDLEWARES, { x: start.x + dx, y: start.y })).divider!;
    expect(shiftBy(-200)).toBe(placed.divider);
    const controller = placed.groups.find((g) => g.title === 'OrdersController')!;
    const room = controller.x - (start.x + start.width);
    expect(shiftBy(room - 41)).toBeGreaterThan(placed.divider! - 0.01);
    expect(shiftBy(room - 41)).toBeLessThan(controller.x);
  });

  it('keeps the offset of a group when its content is hidden and shown', async () => {
    const [open, hidden] = await Promise.all([fold(full), hideContent(fold(full), new Set([service]))].map(placeGraph));
    const start = groupBox(open!, service);
    const offsets = moveTo(open!, NO_OFFSETS, service, { x: start.x + 30, y: start.y + 90 });
    const box = hidden!.nodes.find((n) => n.id === service)!;
    expect(arrange(hidden!, offsets).nodes.find((n) => n.id === service)).toMatchObject({ x: box.x + 30, y: box.y + 90 });
  });
});

describe('findExceptionPath', () => {
  const sample = () => {
    const schema = sampleSchema();
    const full = buildGraph(schema, GET_ORDER);
    const find = (type: string) => listExceptions(schema, GET_ORDER, full).find((e) => e.exception.type === type)!;
    return { full, path: (type: string) => findExceptionPath(full, find(type)) };
  };

  it('leads from catch to throw', () => {
    const { full, path } = sample();
    const { nodes, catchers, thrownIn } = path('StockUnavailableException');
    expect(names(full, nodes)).toEqual(['OrderService.IsInStock', 'IStockProvider.GetAvailable', 'WarehouseStockProvider.GetAvailable']);
    expect(names(full, catchers)).toEqual(['OrderService.IsInStock']);
    expect(nameOf(full, thrownIn)).toBe('WarehouseStockProvider.GetAvailable');
  });

  it('leads from UseExceptionHandler if the exception escapes', () => {
    const { full, path } = sample();
    const { nodes, catchers } = path('NotFoundException');
    expect(names(full, nodes).sort()).toEqual(
      ['GlobalExceptionHandler.TryHandleAsync', 'OrderService.GetById', 'OrdersController.GetById', 'UseExceptionHandler'],
    );
    expect(names(full, catchers).sort()).toEqual(['GlobalExceptionHandler.TryHandleAsync', 'UseExceptionHandler']);
  });

  it('looks for a middleware exception in its part of the graph, even if the method is shared with the endpoint', () => {
    const schema = makeSchema({ a: [direct('n')], m: [direct('n')], n: [] });
    addMiddleware(schema, 'm');
    schema.pipeline[0]!.exceptions = [thrown('n', 1)];
    const full = buildGraph(schema, 0);
    const [found] = listExceptions(schema, 0, full);
    expect(found!.part).toBe('before');
    expect([...findExceptionPath(full, found!).nodes]).toEqual(['before:m', 'before:n']);
    expect(full.nodes.get('before:n')!.throws).toEqual([{ exception: 'E', node: 'before:n', line: 1 }]);
    expect(full.nodes.get('n')!.throws).toEqual([]);
  });
});

describe('a hidden group on screen', () => {
  it('stays in place with its button and is shown instead of the methods inside it', async () => {
    const full = buildGraph(sampleSchema(), GET_ORDER);
    const service = sampleGroup(full, 'OrderService');
    const [open, hidden] = await Promise.all([fold(full), hideContent(fold(full), new Set([service]))].map(placeGraph));
    const before = { x: -500, y: 20, zoom: 0.8 };
    const after = keepInPlace(open!, hidden!, service, before);
    const frame = open!.groups.find((g) => g.id === service)!;
    const box = hidden!.nodes.find((n) => n.id === service)!;
    expect(box.x * after.zoom + after.x).toBeCloseTo(frame.x * before.zoom + before.x);
    expect((box.y + box.nameY) * after.zoom + after.y).toBeCloseTo((frame.y + frame.nameY) * before.zoom + before.y);

    const inside = box.members[0]!;
    const pane = { width: 400, height: 300 };
    const moved = getRevealViewport(hidden!, new Set([inside]), inside, pane, { x: 0, y: 0, zoom: 1 })!;
    expect((box.x + box.width / 2) * moved.zoom + moved.x).toBeCloseTo(200);
  });
});

describe('findUsages', () => {
  it('finds callers and endpoints', () => {
    const schema = sampleSchema();
    const [id] = Object.entries(schema.methods).find(([, m]) => m.name === 'WithStock')!;
    const usage = findUsages(schema).get(id)!;
    expect(usage.callers.map((c) => schema.methods[c]!.signature)).toEqual(['GetAll()', 'GetById(int id)']);
    expect(usage.endpoints).toEqual([0, 1]);
    expect(usage.steps).toEqual([]);
  });
});

describe('placeGraph', () => {
  const full = buildGraph(sampleSchema(), GET_ORDER);
  const open = fold(full);

  it('puts the called method to the right, nodes do not overlap and lie inside their groups', async () => {
    const { nodes, groups, edges } = await placeGraph(open);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const edge of edges.filter((e) => e.kind !== 'return')) {
      const source = byId.get(edge.source)!;
      expect(byId.get(edge.target)!.x).toBeGreaterThan(source.x + source.width);
    }
    for (const a of nodes) {
      for (const b of nodes) {
        const overlap = a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        expect(a !== b && overlap).toBe(false);
      }
    }
    for (const node of nodes.filter((n) => n.group !== null)) {
      const outer = groups.find((g) => g.id === node.group)!;
      expect(node.x).toBeGreaterThan(outer.x);
      expect(node.y).toBeGreaterThan(outer.y + 30);
      expect(node.x + node.width).toBeLessThan(outer.x + outer.width);
      expect(node.y + node.height).toBeLessThan(outer.y + outer.height);
    }
  });

  it('draws the divider between middleware and the endpoint', async () => {
    const { nodes, groups, divider } = await placeGraph(open);
    const middlewares = groups.find((g) => g.id === MIDDLEWARES)!;
    expect(middlewares.x + middlewares.width).toBeLessThan(divider!);
    for (const node of nodes.filter((n) => n.part === 'endpoint')) {
      expect(node.x).toBeGreaterThan(divider!);
    }
    expect((await placeGraph(fold(buildGraph(makeSchema({ a: [] }), 0)))).divider).toBeNull();
  });

  it('gives every outgoing arrow its own button, and the line starts at it', async () => {
    const schema = makeSchema({ a: [direct('b'), direct('c'), direct('d')], b: [], c: [], d: [] });
    const { nodes, edges } = await placeGraph(fold(buildGraph(schema, 0), 'Type_a.a > Type_c.c'));
    const caller = nodes.find((n) => n.id === 'a')!;
    const [toB, toC, toD] = caller.exits;
    expect(toC!.y - toB!.y).toBe(toD!.y - toC!.y);
    expect(caller.height).toBeGreaterThan(toD!.y);
    expect([toB!.stubWidth, toC!.stubWidth > 60]).toEqual([0, true]);
    for (const exit of [toB!, toD!]) {
      const [start] = edges.find((e) => e.id === exit.edge)!.points;
      expect(start!.x).toBeCloseTo(caller.x + caller.width);
      expect(start!.y).toBeCloseTo(caller.y + exit.y);
    }
    // The caption of the folded arrow does not run over the neighbouring nodes.
    for (const other of nodes.filter((n) => n !== caller)) {
      expect(other.x).toBeGreaterThan(caller.x + caller.width + toC!.stubWidth);
    }
  });

  it('leads a return from the called method to the caller, each one from its own row', async () => {
    const { nodes, edges } = await placeGraph(open);
    const boxes = new Map(nodes.map((n) => [n.id, n]));
    const items = edges.filter((e) => e.kind === 'return');
    for (const { source, target, points } of items) {
      const from = boxes.get(source)!;
      const to = boxes.get(target)!;
      expect(points[0]!.x).toBeCloseTo(from.x);
      expect(points.at(-1)!.x).toBeCloseTo(to.x + to.width);
    }
    const inStock = items.filter((e) => nameOf(full, e.source) === 'OrderService.IsInStock');
    expect(inStock.map((e) => e.row)).toEqual([0, 1]);
    expect(inStock[1]!.points[0]!.y - inStock[0]!.points[0]!.y).toBeCloseTo(19);
  });

  it('fits the group title even if it is longer than the content', async () => {
    const schema = makeSchema({ a: [direct('b')], b: [] });
    schema.methods.b!.type = 'VeryLongServiceTypeName';
    const { groups } = await placeGraph(fold(buildGraph(schema, 0)));
    expect(groups.find((g) => g.title === 'VeryLongServiceTypeName')!.width).toBeGreaterThan(200);
  });

  it('copes with recursion between groups and with a big graph', async () => {
    const chain = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [i === 0 ? 'a' : `m${i}`, [direct(`m${Math.min(i + 1, 59)}`), direct(i % 7 === 6 ? 'a' : 'm59')]]),
    );
    const placed = await placeGraph(fold(buildGraph(makeSchema(chain), 0)));
    expect(placed.nodes).toHaveLength(60);
    expect(placed.edges.every((e) => e.points.length > 1)).toBe(true);
  }, 20_000);

  it('draws a line from the first point to the last with a rounded corner', () => {
    expect(toPath([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }])).toBe('M 0 0 L 13 0 Q 20 0 20 7 L 20 20');
  });
});

describe('viewport', () => {
  const full = buildGraph(sampleSchema(), GET_ORDER);
  const pane = { width: 400, height: 300 };
  const reveal = (graph: Awaited<ReturnType<typeof placeGraph>>, id: string, from: { x: number; y: number; zoom: number }) =>
    getRevealViewport(graph, new Set([id]), id, pane, from);

  it('shows a small graph as a whole and a big one from the divider', async () => {
    const graph = await placeGraph(fold(full));
    expect(getStartViewport(graph, { width: graph.bounds.width + 100, height: graph.bounds.height + 100 })).toEqual({ zoom: 1, x: 50, y: 50 });

    const start = getStartViewport(graph, { width: 700, height: 300 });
    const action = graph.nodes.find((n) => n.isAction)!;
    expect(start.zoom).toBeGreaterThan(0.7);
    expect(graph.divider! * start.zoom + start.x).toBeCloseTo(130);
    expect(action.x * start.zoom + start.x).toBeGreaterThan(130);
    expect((action.x + action.width) * start.zoom + start.x).toBeLessThan(700);
  });

  it('starts at the edge of the first group when there is no middleware', async () => {
    const schema = sampleSchema();
    schema.pipeline = [];
    const graph = await placeGraph(fold(buildGraph(schema, GET_ORDER)));
    const start = getStartViewport(graph, pane);
    expect(graph.groups[0]!.x * start.zoom + start.x).toBeCloseTo(24);
  });

  it('moves the graph only if the node is not visible', async () => {
    const graph = await placeGraph(fold(full));
    const last = graph.nodes.at(-1)!;
    const moved = reveal(graph, last.id, getStartViewport(graph, pane))!;
    expect((last.x + last.width / 2) * moved.zoom + moved.x).toBeCloseTo(200);
    expect(reveal(graph, last.id, moved)).toBeNull();
  });

  it('does not make the graph too small to read', async () => {
    const graph = await placeGraph(fold(full));
    const last = graph.nodes.at(-1)!;
    const all = new Set(graph.nodes.map((n) => n.id));
    const tight = getRevealViewport(graph, all, last.id, pane, { x: 0, y: 0, zoom: 0.85 })!;
    expect(tight.zoom).toBe(0.85);
    expect((last.x + last.width / 2) * tight.zoom + tight.x).toBeCloseTo(200);
  });

  it('keeps a node in place when its arrow is folded', async () => {
    const graphs = [fold(full), fold(full, 'OrderService.WithStock > OrderService.IsInStock')];
    const [open, folded] = await Promise.all(graphs.map(placeGraph));
    const find = (graph: typeof open) => graph!.nodes.find((n) => n.name === 'WithStock')!;
    const before = { x: -120, y: 35, zoom: 0.8 };
    const after = keepInPlace(open!, folded!, find(open).id, before);
    expect(find(folded).x * after.zoom + after.x).toBeCloseTo(find(open).x * before.zoom + before.x);
    expect(find(folded).y * after.zoom + after.y).toBeCloseTo(find(open).y * before.zoom + before.y);
    expect(find(folded).exits[0]!.y).toBe(find(open).exits[0]!.y);
  });
});
