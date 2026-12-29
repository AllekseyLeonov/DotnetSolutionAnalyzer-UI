import { SUPPORTED_VERSION, type ApiSchema } from './types';

/** An error with a message that can be shown to the user. */
export class SchemaError extends Error {}

/** PowerShell 5.1 writes UTF-16 when output is redirected with >, so the encoding is detected by the BOM. */
export function decodeFile(bytes: Uint8Array): string {
  const encoding =
    bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}

export function parseSchema(text: string): ApiSchema {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new SchemaError('This is not JSON. Open a file that ApiAnalyzer created in the json format.');
  }

  const root = record(data, 'file root');
  if (typeof root.schemaVersion !== 'number') {
    throw new SchemaError('The file has no schemaVersion. It does not look like an ApiAnalyzer schema.');
  }

  if (root.schemaVersion !== SUPPORTED_VERSION) {
    throw new SchemaError(
      root.schemaVersion < SUPPORTED_VERSION
        ? `The file was created by an older analyzer (schema ${root.schemaVersion}, expected ${SUPPORTED_VERSION}). Create it again.`
        : `The file was created by a newer analyzer (schema ${root.schemaVersion}, expected ${SUPPORTED_VERSION}). Update the UI.`,
    );
  }

  const methods = record(root.methods, 'methods');
  const reference = (value: unknown, path: string) => {
    if (typeof value !== 'string' || !Object.hasOwn(methods, value)) {
      throw broken(path, 'refers to a method that is not in methods');
    }
  };

  string(root.project, 'project');
  each(root.diagnostics, 'diagnostics', string);
  for (const [id, value] of Object.entries(methods)) {
    const path = `methods.${id}`;
    const method = record(value, path);
    for (const field of ['namespace', 'type', 'name', 'signature', 'file'] as const) {
      string(method[field], `${path}.${field}`);
    }
    number(method.line, `${path}.line`);
    each(method.returns, `${path}.returns`, (item, returnPath) => {
      const { kind, line, expression } = record(item, returnPath);
      string(kind, `${returnPath}.kind`);
      number(line, `${returnPath}.line`);
      if (expression !== undefined) {
        string(expression, `${returnPath}.expression`);
      }
    });
    each(method.calls, `${path}.calls`, (item, callPath) => {
      const call = record(item, callPath);
      string(call.kind, `${callPath}.kind`);
      string(call.declared, `${callPath}.declared`);
      each(call.targets, `${callPath}.targets`, (target, targetPath) =>
        reference(record(target, targetPath).method, `${targetPath}.method`),
      );
    });
  }

  const exceptions = (value: unknown, path: string) =>
    each(value, path, (item, itemPath) => {
      const exception = record(item, itemPath);
      string(exception.type, `${itemPath}.type`);
      number(exception.line, `${itemPath}.line`);
      reference(exception.thrownIn, `${itemPath}.thrownIn`);
      each(exception.handledBy, `${itemPath}.handledBy`, (catcher, catcherPath) => {
        const { kind, method } = record(catcher, catcherPath);
        string(kind, `${catcherPath}.kind`);
        if (method !== undefined) {
          reference(method, `${catcherPath}.method`);
        }
      });
    });

  each(root.pipeline, 'pipeline', (item, path) => {
    const step = record(item, path);
    string(step.type, `${path}.type`);
    each(step.methods, `${path}.methods`, reference);
    exceptions(step.exceptions, `${path}.exceptions`);
  });
  each(root.endpoints, 'endpoints', (item, path) => {
    const endpoint = record(item, path);
    string(endpoint.httpMethod, `${path}.httpMethod`);
    string(endpoint.route, `${path}.route`);
    reference(endpoint.action, `${path}.action`);
    each(endpoint.filters, `${path}.filters`, (value, filterPath) => {
      const filter = record(value, filterPath);
      string(filter.type, `${filterPath}.type`);
      each(filter.methods, `${filterPath}.methods`, reference);
    });
    exceptions(endpoint.exceptions, `${path}.exceptions`);
  });

  return data as ApiSchema;
}

function broken(path: string, reason: string) {
  return new SchemaError(`The schema is broken: ${path} — ${reason}.`);
}

function record(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw broken(path, 'expected an object');
  }
  return value as Record<string, unknown>;
}

function each(value: unknown, path: string, check: (item: unknown, path: string) => void) {
  if (!Array.isArray(value)) {
    throw broken(path, 'expected a list');
  }
  value.forEach((item, index) => check(item, `${path}[${index}]`));
}

function string(value: unknown, path: string) {
  if (typeof value !== 'string') {
    throw broken(path, 'expected a string');
  }
}

function number(value: unknown, path: string) {
  if (typeof value !== 'number') {
    throw broken(path, 'expected a number');
  }
}
