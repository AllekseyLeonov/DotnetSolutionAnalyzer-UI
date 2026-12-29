import type { ApiSchema } from '../schema/types';

/** All methods reachable from the given ones, including themselves. */
export function reachableMethods(schema: ApiSchema, roots: readonly string[]): Set<string> {
  return walk(roots, (id) => schema.methods[id]!.calls.flatMap((call) => call.targets.map((t) => t.method)));
}

export function walk(starts: Iterable<string>, next: (id: string) => Iterable<string>): Set<string> {
  const seen = new Set(starts);
  // Iterating over a Set also yields what is added along the way.
  for (const id of seen) {
    for (const neighbour of next(id)) {
      seen.add(neighbour);
    }
  }
  return seen;
}

export interface MethodUsage {
  /** Methods that call this one directly. */
  callers: string[];
  /** Indexes of the endpoints whose action or filters lead here. */
  endpoints: number[];
  /** Indexes of the pipeline steps that lead here. */
  steps: number[];
}

/** Reverse lookup: which callers lead to each method and where they start. */
export function findUsages(schema: ApiSchema): Map<string, MethodUsage> {
  const usages = new Map<string, MethodUsage>(
    Object.keys(schema.methods).map((id) => [id, { callers: [], endpoints: [], steps: [] }]),
  );
  for (const [id, method] of Object.entries(schema.methods)) {
    for (const target of new Set(method.calls.flatMap((c) => c.targets.map((t) => t.method)))) {
      usages.get(target)!.callers.push(id);
    }
  }
  schema.endpoints.forEach((endpoint, index) => {
    for (const id of reachableMethods(schema, [endpoint.action, ...endpoint.filters.flatMap((f) => f.methods)])) {
      usages.get(id)!.endpoints.push(index);
    }
  });
  schema.pipeline.forEach((step, index) => {
    for (const id of reachableMethods(schema, step.methods)) {
      usages.get(id)!.steps.push(index);
    }
  });
  return usages;
}
