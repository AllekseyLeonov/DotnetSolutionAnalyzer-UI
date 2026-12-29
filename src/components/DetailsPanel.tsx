import { useState } from 'react';
import { describeReturn } from '../graph/buildGraph';
import type { FoundException } from '../graph/exceptionPath';
import type { MethodUsage } from '../graph/reach';
import type { ApiMethod, ApiSchema, ExceptionCatcher } from '../schema/types';
import { EndpointButton } from './EndpointList';

interface Props {
  schema: ApiSchema;
  endpointIndex: number;
  exceptions: FoundException[];
  usages: Map<string, MethodUsage>;
  method: string | null;
  exception: string | null;
  onSelectMethod: (id: string | null) => void;
  onSelectException: (key: string | null) => void;
  onSelectEndpoint: (index: number, method: string) => void;
}

export function DetailsPanel(props: Props) {
  const { schema, endpointIndex, exceptions, method, exception, onSelectException } = props;
  const { httpMethod, route } = schema.endpoints[endpointIndex]!;
  const title = `${httpMethod} /${route}`;
  const own = exceptions.filter((e) => e.part === 'endpoint');
  const fromMiddleware = exceptions.filter((e) => e.part === 'before');
  const list = (items: FoundException[]) => (
    <ExceptionList schema={schema} exceptions={items} selected={exception} onSelect={onSelectException} />
  );

  return (
    <aside className="details" aria-label="Details">
      {method ? (
        <MethodDetails {...props} id={method} title={title}>
          {list(exceptions.filter((e) => e.exception.thrownIn === method))}
        </MethodDetails>
      ) : (
        <>
          <h2 className="details-title">{title}</h2>
          <h3>Exceptions</h3>
          {exceptions.length > 0 && <p className="hint">Click an exception to see its path.</p>}
          {own.length > 0 ? (
            list(own)
          ) : (
            <p className="hint">None found in your own code. The analyzer does not see exceptions thrown by libraries.</p>
          )}
          {fromMiddleware.length > 0 && (
            <>
              <h3>Exceptions from middleware</h3>
              {list(fromMiddleware)}
            </>
          )}
        </>
      )}
    </aside>
  );
}

function MethodDetails({
  schema,
  exceptions,
  usages,
  id,
  title,
  onSelectMethod,
  onSelectEndpoint,
  children,
}: Props & { id: string; title: string; children: React.ReactNode }) {
  const method = schema.methods[id]!;
  const { callers, endpoints, steps } = usages.get(id)!;
  return (
    <>
      <button type="button" className="link" onClick={() => onSelectMethod(null)}>
        ← {title}
      </button>
      <h2 className="details-title">
        <span className="details-type">{method.type}</span>
        {method.signature}
      </h2>
      <Location method={method} />

      <h3>Returns</h3>
      {method.returns.length === 0 && <p className="hint">Never: the method always throws or does not finish.</p>}
      <ul className="plain returns">
        {method.returns.map((item, index) => (
          <li key={index} className="code">
            <span className="returns-line">{item.line}</span>
            {describeReturn(item)}
          </li>
        ))}
      </ul>

      {exceptions.some((e) => e.exception.thrownIn === id) && (
        <>
          <h3>Throws</h3>
          {children}
        </>
      )}

      <h3>Called by</h3>
      {callers.length === 0 && <p className="hint">None of your own methods: the chain starts here.</p>}
      <ul className="plain">
        {callers.map((caller) => (
          <li key={caller}>
            <button type="button" className="link code" onClick={() => onSelectMethod(caller)}>
              {fullName(schema, caller)}
            </button>
          </li>
        ))}
      </ul>

      <h3>Reachable from</h3>
      <ul className="plain">
        {steps.map((index) => (
          <li key={`step-${index}`}>Any request, through {schema.pipeline[index]!.type}</li>
        ))}
        {endpoints.map((index) => (
          <li key={index}>
            <EndpointButton schema={schema} index={index} onSelect={() => onSelectEndpoint(index, id)} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Location({ method }: { method: ApiMethod }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const text = `${method.file}:${method.line}`;
  return (
    <div className="location">
      <span className="code">{text}</span>
      <button
        type="button"
        onBlur={() => setState('idle')}
        onClick={() =>
          navigator.clipboard.writeText(text).then(
            () => setState('copied'),
            () => setState('failed'),
          )
        }
      >
        <span aria-live="polite">{{ idle: 'Copy', copied: 'Copied', failed: 'Could not copy' }[state]}</span>
      </button>
    </div>
  );
}

interface ExceptionListProps {
  schema: ApiSchema;
  exceptions: FoundException[];
  selected: string | null;
  onSelect: (key: string | null) => void;
}

function ExceptionList({ schema, exceptions, selected, onSelect }: ExceptionListProps) {
  return (
    <ul className="exceptions">
      {exceptions.map(({ key, exception }) => {
        const isSelected = key === selected;
        return (
          <li key={key}>
            <button type="button" className="exception" aria-pressed={isSelected} onClick={() => onSelect(isSelected ? null : key)}>
              <span className="exception-type">{exception.type}</span>
              <span className="exception-place">
                {fullName(schema, exception.thrownIn)}:{exception.line}
              </span>
              <span className="exception-catchers">
                {exception.handledBy.map((catcher, index) => (
                  <span key={index}>→ {describeCatcher(schema, catcher)}</span>
                ))}
                {exception.unhandled && (
                  <span className="danger">
                    → {exception.handledBy.length === 0 ? 'not caught' : 'may stay unhandled'}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function describeCatcher(schema: ApiSchema, catcher: ExceptionCatcher): string {
  const type = catcher.method && schema.methods[catcher.method]!.type;
  const line = catcher.line === undefined ? '' : `:${catcher.line}`;
  const place = {
    catch: () => `catch in ${fullName(schema, catcher.method!)}${line}`,
    middleware: () => `middleware ${type}${line}`,
    exceptionFilter: () => `filter ${type}`,
    exceptionHandler: () => `${type}`,
    useExceptionHandler: () => 'UseExceptionHandler',
  }[catcher.kind]();
  return `${place}${catcher.rethrows ? ', rethrows' : catcher.certain ? '' : ', maybe'}`;
}

const fullName = (schema: ApiSchema, id: string) => `${schema.methods[id]!.type}.${schema.methods[id]!.name}`;
