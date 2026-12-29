import sample from './schema/sample.json?raw';
import { parseSchema } from './schema/parse';
import type { ApiCall, ApiMethod, ApiSchema } from './schema/types';

/** The schema the analyzer built for sample. */
export const sampleSchema = () => parseSchema(sample);

/** A small schema: calls are given as { a: [call, ...] }, the endpoint starts with method a. */
export function makeSchema(calls: Record<string, ApiCall[]>): ApiSchema {
  const methods = Object.fromEntries(
    Object.entries(calls).map(([id, list]): [string, ApiMethod] => [
      id,
      { namespace: 'Test', type: `Type_${id}`, name: id, signature: `${id}()`, file: 'Test.cs', line: 1, calls: list, returns: [{ kind: 'end', line: 9 }] },
    ]),
  );
  return {
    schemaVersion: 2,
    project: 'Test',
    pipeline: [],
    endpoints: [{ httpMethod: 'GET', route: 'a', routing: 'attribute', action: 'a', filters: [], exceptions: [] }],
    methods,
    diagnostics: [],
  };
}

export const direct = (method: string): ApiCall => ({
  line: 1,
  kind: 'direct',
  declared: `Type_${method}.${method}`,
  targets: [{ method, resolvedBy: 'code', isDefault: false }],
});

export const viaDi = (...methods: string[]): ApiCall => ({
  line: 1,
  kind: 'di',
  declared: 'IService.Run',
  targets: methods.map((method, index) => ({
    method,
    implementation: `Type_${method}`,
    lifetime: 'Scoped',
    resolvedBy: 'registration',
    isDefault: index === methods.length - 1,
  })),
});
