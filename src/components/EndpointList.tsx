import { useMemo, useState } from 'react';
import { groupEndpoints } from '../schema/endpoints';
import type { ApiSchema } from '../schema/types';

interface Props {
  schema: ApiSchema;
  selected: number;
  onSelect: (index: number) => void;
}

export function EndpointList({ schema, selected, onSelect }: Props) {
  const [query, setQuery] = useState('');
  const groups = useMemo(() => groupEndpoints(schema, query), [schema, query]);

  return (
    <nav className="endpoints" aria-label="Endpoints">
      <input
        type="search"
        value={query}
        placeholder="Route, method or action"
        aria-label="Search endpoints"
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="endpoints-scroll">
        {groups.length === 0 && <p className="empty">Nothing found</p>}
        {groups.map((group) => (
          <section key={group.endpoints[0]}>
            <h2>{group.controller}</h2>
            <ul>
              {group.endpoints.map((index) => (
                <li key={index}>
                  <EndpointButton schema={schema} index={index} isSelected={index === selected} onSelect={() => onSelect(index)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  );
}

interface ButtonProps {
  schema: ApiSchema;
  index: number;
  isSelected?: boolean;
  onSelect: () => void;
}

export function EndpointButton({ schema, index, isSelected = false, onSelect }: ButtonProps) {
  const endpoint = schema.endpoints[index]!;
  const isRisky = endpoint.exceptions.some((e) => e.unhandled);
  return (
    <button type="button" className="endpoint" aria-current={isSelected || undefined} onClick={onSelect}>
      <span className={`verb verb-${endpoint.httpMethod.toLowerCase()}`}>{endpoint.httpMethod}</span>
      <span className="route">/{endpoint.route}</span>
      {isRisky && (
        <span className="risk" role="img" aria-label="Has unhandled exceptions" title="Has unhandled exceptions">
          !
        </span>
      )}
    </button>
  );
}
