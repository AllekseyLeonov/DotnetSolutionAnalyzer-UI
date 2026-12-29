import { describe, expect, it } from 'vitest';
import { makeSchema, sampleSchema } from '../testSchema';
import { groupEndpoints } from './endpoints';
import { decodeFile, parseSchema } from './parse';

const broken = (change: (schema: any) => void) => {
  const schema = structuredClone(sampleSchema());
  change(schema);
  return () => parseSchema(JSON.stringify(schema));
};

describe('parseSchema', () => {
  it('accepts a schema from the analyzer', () => {
    expect(sampleSchema().endpoints).toHaveLength(4);
  });

  it.each([
    ['not JSON', () => parseSchema('Project DotnetApi'), 'not JSON'],
    ['some other JSON', () => parseSchema('{"name":"x"}'), 'does not look like an ApiAnalyzer schema'],
    ['a list instead of an object', () => parseSchema('[]'), 'expected an object'],
    ['an older version', broken((s) => (s.schemaVersion = 1)), 'Create it again'],
    ['a newer version', broken((s) => (s.schemaVersion = 3)), 'Update the UI'],
    ['no returns', broken((s) => delete s.methods.m4.returns), 'methods.m4.returns — expected a list'],
    ['a missing section', broken((s) => delete s.pipeline), 'pipeline — expected a list'],
    ['a broken reference', broken((s) => (s.endpoints[1].action = 'm999')), 'endpoints[1].action — refers to a method'],
    ['a reference to an Object member', broken((s) => (s.endpoints[0].action = 'toString')), 'endpoints[0].action'],
    ['a broken call', broken((s) => (s.methods.m4.calls[0].targets[0].method = 'x')), 'methods.m4.calls[0].targets[0].method'],
  ])('rejects %s', (_, parse, message) => {
    expect(parse).toThrow(message);
  });
});

describe('decodeFile', () => {
  it('reads UTF-8 with a BOM and UTF-16 from PowerShell', () => {
    expect(decodeFile(new Uint8Array([0xef, 0xbb, 0xbf, 0x7b, 0x7d]))).toBe('{}');
    expect(decodeFile(new Uint8Array([0xff, 0xfe, 0x7b, 0, 0x7d, 0]))).toBe('{}');
  });
});

describe('groupEndpoints', () => {
  it('groups by controller', () => {
    expect(groupEndpoints(sampleSchema()).map((g) => [g.controller, g.endpoints])).toEqual([
      ['Orders', [0, 1]],
      ['Products', [2, 3]],
    ]);
  });

  it.each([
    ['orders', [0, 1]],
    ['GET {id', [1, 3]],
    ['getbyid prod', [3]],
    ['post', []],
  ])('searches for "%s"', (query, expected) => {
    expect(groupEndpoints(sampleSchema(), query).flatMap((g) => g.endpoints)).toEqual(expected);
  });

  it('does not hide a controller named Controller', () => {
    const schema = makeSchema({ a: [] });
    schema.methods.a!.type = 'Controller';
    expect(groupEndpoints(schema)[0]!.controller).toBe('Controller');
  });
});
