import type { ApiCall, ApiException, ApiMethod, ApiReturn, ApiSchema, CallTarget } from '../schema/types';

export const MIDDLEWARES = 'middlewares';
export const FILTERS = 'filters';

/** What runs before the endpoint (middleware and everything it calls), and the endpoint itself with its filters. */
export type Part = 'before' | 'endpoint';

/**
 * method: a method from the schema, choice: one of several implementations, missing: no implementation found,
 * step: a step without a single method of its own, such as UseExceptionHandler or a filter with several methods.
 */
export type NodeKind = 'method' | 'choice' | 'missing' | 'step';

/** One throw in the code of a method. */
export interface Throw {
  exception: string;
  /** The node of the method that throws. */
  node: string;
  line: number;
}

export interface GraphNode {
  id: string;
  kind: NodeKind;
  part: Part;
  /** The group the node is in. null if it stands on its own. */
  group: string | null;
  caption: string;
  type: string;
  name: string;
  /** Only for nodes that stand for a method from the schema. */
  methodId?: string;
  isAction: boolean;
  callsItself: boolean;
  /** A note next to the caption, for example "conditional". */
  note?: string;
  throws: Throw[];
  returns: ApiReturn[];
}

/** A frame around the methods of one type, around all middleware or around all filters. */
export interface GraphGroup {
  id: string;
  caption: string;
  title: string;
}

/** next passes control further down the pipeline, handler is a call made when an exception is thrown. */
export type EdgeKind = 'call' | 'next' | 'handler';

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  kind: EdgeKind;
  labels: string[];
  /** The method is passed as a delegate: it may or may not be called. */
  isDelegate: boolean;
}

/**
 * The full graph of one endpoint with middleware and filters. Each method appears once in each part:
 * one shared by middleware and the endpoint is drawn on both sides of the divider.
 */
export interface FullGraph {
  nodes: Map<string, GraphNode>;
  groups: Map<string, GraphGroup>;
  edges: GraphEdge[];
  /** Where each pipeline step starts, in order. */
  stepEntries: string[];
  /** Where each filter starts, and the action. */
  endpointEntries: string[];
  /** UseExceptionHandler nodes. */
  exceptionHandlers: string[];
}

/** The node that shows a method in the given part of the graph. */
export const nodeId = (part: Part, method: string) => (part === 'before' ? `before:${method}` : method);

const SCOPES = { global: 'global', controller: 'on controller', action: 'on action' };

export function buildGraph(schema: ApiSchema, endpointIndex: number): FullGraph {
  const endpoint = schema.endpoints[endpointIndex]!;
  const exceptions = { before: schema.pipeline.flatMap((s) => s.exceptions), endpoint: endpoint.exceptions };
  const findGroup = createGroupCatalog(schema, endpointIndex);

  const nodes = new Map<string, GraphNode>();
  const groups = new Map<string, GraphGroup>();
  const edges = new Map<string, GraphEdge>();
  const queue: GraphNode[] = [];
  const graph: FullGraph = { nodes, groups, edges: [], stepEntries: [], endpointEntries: [], exceptionHandlers: [] };

  let previous: string | null = null;
  schema.pipeline.forEach((step, index) => {
    const note = step.conditional ? 'conditional' : undefined;
    const [method] = step.methods;
    let entry: string;
    if (step.kind === 'middleware' && method !== undefined) {
      entry = visit('before', method, note);
    } else {
      const isHandler = step.kind === 'exceptionHandler';
      entry = addStep(`step:${index}`, 'before', isHandler ? 'Exception handling' : 'Middleware', step.type, note);
      for (const handler of step.methods) {
        addEdge(entry, visit('before', handler), 'handler', ['on exception']);
      }
      if (isHandler) {
        graph.exceptionHandlers.push(entry);
      }
    }
    graph.stepEntries.push(entry);
    passControl(entry);
  });

  endpoint.filters.forEach((filter, index) => {
    const note = SCOPES[filter.scope];
    const [method] = filter.methods;
    let entry: string;
    if (method !== undefined && filter.methods.length === 1 && !isExceptionFilter(schema.methods[method]!)) {
      entry = visit('endpoint', method, note);
    } else {
      entry = addStep(`filter:${index}`, 'endpoint', 'Filter', filter.type, note);
      for (const own of filter.methods) {
        const isHandler = isExceptionFilter(schema.methods[own]!);
        addEdge(entry, visit('endpoint', own), isHandler ? 'handler' : 'call', isHandler ? ['on exception'] : []);
      }
    }
    graph.endpointEntries.push(entry);
    passControl(entry);
  });

  const action = visit('endpoint', endpoint.action);
  nodes.get(action)!.isAction = true;
  graph.endpointEntries.push(action);
  passControl(action);

  for (let node = queue.shift(); node !== undefined; node = queue.shift()) {
    for (const call of schema.methods[node.methodId!]!.calls) {
      addCall(node, call);
    }
  }
  graph.edges = [...edges.values()];
  return graph;

  function passControl(entry: string) {
    if (previous !== null && previous !== entry) {
      addEdge(previous, entry, 'next', []);
    }
    previous = entry;
  }

  function visit(part: Part, methodId: string, note?: string): string {
    const id = nodeId(part, methodId);
    if (!nodes.has(id)) {
      const method = schema.methods[methodId]!;
      const group = findGroup(part, method);
      groups.set(group.id, group);
      const node = addNode({
        id,
        kind: 'method',
        part,
        group: group.id,
        caption: '',
        type: method.type,
        name: method.name,
        methodId,
        ...(note === undefined ? {} : { note }),
        throws: listThrows(id, exceptions[part].filter((e) => e.thrownIn === methodId)),
        returns: method.returns,
      });
      queue.push(node);
    }
    return id;
  }

  function addStep(id: string, part: Part, caption: string, name: string, note: string | undefined): string {
    const group = part === 'before' ? MIDDLEWARES_GROUP : FILTERS_GROUP;
    groups.set(group.id, group);
    addNode({ id, kind: 'step', part, group: group.id, caption, type: '', name, ...(note === undefined ? {} : { note }) });
    return id;
  }

  function addNode(node: Omit<GraphNode, 'isAction' | 'callsItself' | 'throws' | 'returns'> & Partial<GraphNode>): GraphNode {
    const full = { isAction: false, callsItself: false, throws: [], returns: [], ...node };
    nodes.set(node.id, full);
    return full;
  }

  function addCall(caller: GraphNode, call: ApiCall) {
    const { part } = caller;
    const isDelegate = call.kind === 'reference';
    const [single] = call.targets;
    if (single && call.targets.length === 1) {
      const target = visit(part, single.method);
      if (target === caller.id) {
        caller.callsItself = true;
      } else {
        addEdge(caller.id, target, 'call', describeSingle(call, single), isDelegate);
      }
      return;
    }

    // The same choice made in different places is one node.
    const id = nodeId(part, `choice:${call.declared}:${JSON.stringify(call.targets)}`);
    if (!nodes.has(id)) {
      const isMissing = call.targets.length === 0;
      addNode({
        id,
        kind: isMissing ? 'missing' : 'choice',
        part,
        group: null,
        caption: isMissing ? 'Implementation not found' : '',
        ...splitDeclared(call.declared),
      });
      for (const target of call.targets) {
        addEdge(id, visit(part, target.method), 'call', describeTarget(schema, target));
      }
    }
    addEdge(caller.id, id, 'call', [], isDelegate);
  }

  function addEdge(source: string, target: string, kind: EdgeKind, labels: string[], isDelegate = false) {
    const id = `${source}→${target}`;
    const existing = edges.get(id);
    if (existing) {
      existing.labels = [...new Set([...existing.labels, ...labels])];
      existing.isDelegate &&= isDelegate;
    } else {
      edges.set(id, { id, source, target, kind, labels, isDelegate });
    }
  }
}

/** The same throw can be listed several times: once for every pipeline step that leads to it. */
function listThrows(node: string, exceptions: readonly ApiException[]): Throw[] {
  const found = new Map(exceptions.map((e) => [`${e.type}:${e.line}`, { exception: e.type, node, line: e.line }]));
  return [...found.values()].toSorted((a, b) => a.line - b.line);
}

export function describeReturn({ kind, expression }: ApiReturn): string {
  if (kind === 'end') {
    return 'end of method';
  }
  return [kind === 'yield' ? 'yield return' : 'return', expression].filter(Boolean).join(' ');
}

const isExceptionFilter = (method: ApiMethod) => method.name === 'OnException' || method.name === 'OnExceptionAsync';

function describeSingle(call: ApiCall, target: CallTarget): string[] {
  const { type } = splitDeclared(call.declared);
  return [
    ...(target.implementation && target.implementation !== type ? [type] : []),
    ...(target.resolvedBy === 'sourceScan' ? ['not registered'] : []),
  ];
}

function describeTarget(schema: ApiSchema, target: CallTarget): string[] {
  const { type } = schema.methods[target.method]!;
  return [
    // The method is inherited: without the implementation name the branches look the same.
    ...(target.implementation && target.implementation !== type ? [`for ${target.implementation}`] : []),
    ...(target.lifetime ? [target.lifetime] : []),
    ...(target.isDefault ? ['default'] : []),
    ...(target.resolvedBy === 'sourceScan' ? ['not registered'] : []),
  ];
}

function splitDeclared(declared: string) {
  const dot = declared.lastIndexOf('.');
  return dot < 0 ? { type: '', name: declared } : { type: declared.slice(0, dot), name: declared.slice(dot + 1) };
}

const MIDDLEWARES_GROUP: GraphGroup = { id: MIDDLEWARES, caption: '', title: 'Middlewares' };
const FILTERS_GROUP: GraphGroup = { id: FILTERS, caption: '', title: 'Filters' };

/** Decides which group shows a method: the common one for middleware or filters, or the group of its own type. */
function createGroupCatalog(schema: ApiSchema, endpointIndex: number): (part: Part, method: ApiMethod) => GraphGroup {
  const endpoint = schema.endpoints[endpointIndex]!;
  const typesOf = (ids: readonly string[]) => new Set(ids.map((id) => typeKey(schema.methods[id]!)));
  const controller = typeKey(schema.methods[endpoint.action]!);
  const middlewares = typesOf(schema.pipeline.flatMap((s) => s.methods));
  const filters = typesOf(endpoint.filters.flatMap((f) => f.methods));
  const services = typesOf(
    Object.values(schema.methods).flatMap((method) =>
      method.calls.flatMap((call) =>
        call.targets
          .filter((t) => call.kind === 'di' || call.kind === 'interface' || t.resolvedBy === 'registration')
          .map((t) => t.method),
      ),
    ),
  );

  return (part, method) => {
    const key = typeKey(method);
    if (part === 'before' && middlewares.has(key)) {
      return MIDDLEWARES_GROUP;
    }
    // A controller can be a filter too, but it stays a controller.
    if (part === 'endpoint' && filters.has(key) && key !== controller) {
      return FILTERS_GROUP;
    }
    const caption = key === controller ? 'Controller' : services.has(key) ? 'Service' : 'Class';
    return { id: nodeId(part, `type:${key}`), caption, title: method.type };
  };
}

const typeKey = (method: ApiMethod) => `${method.namespace}.${method.type}`;
