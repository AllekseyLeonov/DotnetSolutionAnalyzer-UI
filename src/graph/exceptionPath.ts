import type { ApiException, ApiSchema } from '../schema/types';
import { nodeId, type FullGraph, type Part } from './buildGraph';
import { walk } from './reach';

export interface FoundException {
  key: string;
  exception: ApiException;
  /** Where it is thrown: in middleware or in the endpoint itself. */
  part: Part;
  /** The nodes that start the chain it is thrown in. */
  entries: string[];
}

/** The exceptions of the endpoint and of the middleware the request goes through. */
export function listExceptions(schema: ApiSchema, endpointIndex: number, graph: FullGraph): FoundException[] {
  const describe = (origin: string, part: Part, entries: string[]) => (exception: ApiException) => ({
    key: `${origin}|${exception.type}@${exception.thrownIn}:${exception.line}`,
    exception,
    part,
    entries,
  });
  return [
    ...schema.endpoints[endpointIndex]!.exceptions.map(describe('endpoint', 'endpoint', graph.endpointEntries)),
    ...schema.pipeline.flatMap((step, index) =>
      step.exceptions.map(describe(`step ${index}`, 'before', [graph.stepEntries[index]!])),
    ),
  ];
}

export interface ExceptionPath {
  /** The nodes and call arrows the exception goes through. */
  nodes: Set<string>;
  edges: Set<string>;
  /** The nodes that catch it. */
  catchers: Set<string>;
  thrownIn: string;
  line: number;
}

export function findExceptionPath(graph: FullGraph, { exception, part, entries }: FoundException): ExceptionPath {
  const thrownIn = nodeId(part, exception.thrownIn);
  const inner = new Set<string>();
  const outer = new Set<string>();
  for (const { kind, method } of exception.handledBy) {
    if (method !== undefined) {
      const id = nodeId(kind === 'catch' ? part : kind === 'exceptionFilter' ? 'endpoint' : 'before', method);
      if (graph.nodes.has(id)) {
        (kind === 'catch' ? inner : outer).add(id);
      }
    }
    if (kind === 'useExceptionHandler' || kind === 'exceptionHandler') {
      graph.exceptionHandlers.forEach((id) => outer.add(id));
    }
  }

  // Inside the chain: from where it is caught, or from the start of the chain if the exception escapes.
  const calls = graph.edges.filter((e) => e.kind !== 'next');
  const starts = exception.escapes || inner.size === 0 ? [...inner, ...entries] : [...inner];
  const nodes = between(calls, starts, [thrownIn]);
  const edges = new Set(calls.filter((e) => nodes.has(e.source) && nodes.has(e.target)).map((e) => e.id));

  // Outside: along the pipeline from the catcher to the start of the chain.
  const chain = graph.edges.filter((e) => e.kind === 'next');
  const passed = between(chain, [...outer], entries.filter((id) => nodes.has(id)));
  for (const edge of chain) {
    if (passed.has(edge.source) && passed.has(edge.target)) {
      edges.add(edge.id);
    }
  }
  return { nodes: new Set([...nodes, ...passed, ...outer]), edges, catchers: new Set([...inner, ...outer]), thrownIn, line: exception.line };
}

function between(edges: readonly { source: string; target: string }[], starts: readonly string[], ends: readonly string[]) {
  const forward = walk(starts, (id) => edges.filter((e) => e.source === id).map((e) => e.target));
  const backward = walk(ends, (id) => edges.filter((e) => e.target === id).map((e) => e.source));
  return new Set([...forward].filter((id) => backward.has(id)));
}
