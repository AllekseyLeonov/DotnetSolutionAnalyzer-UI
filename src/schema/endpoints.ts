import type { ApiSchema } from './types';

export interface EndpointGroup {
  controller: string;
  /** Indexes of the endpoints in the schema. */
  endpoints: number[];
}

/** Groups endpoints by controller. Every word of the query must be in the HTTP method, the route or the action name. */
export function groupEndpoints(schema: ApiSchema, query = ''): EndpointGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const groups = new Map<string, EndpointGroup>();
  schema.endpoints.forEach((endpoint, index) => {
    const action = schema.methods[endpoint.action]!;
    const text = `${endpoint.httpMethod} /${endpoint.route} ${action.type}.${action.name}`.toLowerCase();
    if (!words.every((word) => text.includes(word))) {
      return;
    }
    const key = `${action.namespace}.${action.type}`;
    const group = groups.get(key) ?? { controller: action.type.replace(/Controller$/, '') || action.type, endpoints: [] };
    group.endpoints.push(index);
    groups.set(key, group);
  });
  return [...groups.values()];
}
