import { useCallback, useMemo, useState } from 'react';
import { MIDDLEWARES, buildGraph, nodeId, type FullGraph } from '../graph/buildGraph';
import { findExceptionPath, listExceptions } from '../graph/exceptionPath';
import { NO_OFFSETS, type Offsets } from '../graph/arrange';
import { edgesToOpen, foldGraph, listBranches } from '../graph/foldGraph';
import { hideContent, listContents } from '../graph/hideContent';
import { findUsages } from '../graph/reach';
import type { ApiSchema } from '../schema/types';
import { DetailsPanel } from './DetailsPanel';
import { EndpointList } from './EndpointList';
import { GraphView, type GraphAction } from './GraphView';
import { OpenFileButton } from './OpenFileButton';

interface Props {
  schema: ApiSchema;
  onOpenFile: (file: File) => void;
  onClose: () => void;
}

export function SchemaView({ schema, onOpenFile, onClose }: Props) {
  return (
    <div className="schema">
      <header className="header">
        <h1>{schema.project}</h1>
        {schema.diagnostics.length > 0 && (
          <details className="diagnostics">
            <summary>The schema may be incomplete: {schema.diagnostics.length}</summary>
            <ul>
              {schema.diagnostics.map((text, index) => (
                <li key={index}>{text}</li>
              ))}
            </ul>
          </details>
        )}
        <div className="header-actions">
          <OpenFileButton onOpenFile={onOpenFile} />
          <button type="button" onClick={onClose}>
            Close schema
          </button>
        </div>
      </header>
      {schema.endpoints.length > 0 ? (
        <Explorer schema={schema} />
      ) : (
        <p className="empty">The schema has no endpoints. The analyzer only finds controllers, not Minimal API.</p>
      )}
    </div>
  );
}

const NOTHING: ReadonlySet<string> = new Set();

/** How the user arranged an endpoint's graph. Kept while the schema is open, so they can leave the endpoint and come back. */
interface View {
  /** Folded arrows. */
  folded: ReadonlySet<string>;
  /** Nodes and groups with hidden content. */
  hidden: ReadonlySet<string>;
  offsets: Offsets;
}

/** Middleware is the same for every endpoint, so its content starts hidden. */
const UNTOUCHED: View = { folded: NOTHING, hidden: new Set([MIDDLEWARES]), offsets: NO_OFFSETS };

function Explorer({ schema }: { schema: ApiSchema }) {
  const [endpointIndex, setEndpointIndex] = useState(0);
  const [views, setViews] = useState<ReadonlyMap<number, View>>(new Map());
  const [method, setMethod] = useState<string | null>(null);
  const [exceptionKey, setExceptionKey] = useState<string | null>(null);
  const { folded, hidden, offsets } = views.get(endpointIndex) ?? UNTOUCHED;

  const usages = useMemo(() => findUsages(schema), [schema]);
  const full = useMemo(() => buildGraph(schema, endpointIndex), [schema, endpointIndex]);
  const graph = useMemo(() => hideContent(foldGraph(full, folded), hidden), [full, folded, hidden]);
  const exceptions = useMemo(() => listExceptions(schema, endpointIndex, full), [schema, endpointIndex, full]);
  const path = useMemo(() => {
    const found = exceptions.find((e) => e.key === exceptionKey);
    return found ? findExceptionPath(full, found) : null;
  }, [exceptions, exceptionKey, full]);

  const branches = useMemo(() => listBranches(full), [full]);
  const contents = useMemo(() => listContents(full), [full]);
  const available: Record<GraphAction, boolean> = {
    fold: branches.some((id) => !folded.has(id)),
    unfold: branches.some((id) => folded.has(id)),
    hide: contents.some((id) => !hidden.has(id)),
    show: contents.some((id) => hidden.has(id)),
  };

  const updateView = useCallback((index: number, change: (view: View) => Partial<View>) => {
    setViews((current) => {
      const view = current.get(index) ?? UNTOUCHED;
      return new Map(current).set(index, { ...view, ...change(view) });
    });
  }, []);
  const toggleFolded = useCallback(
    (edge: string) => updateView(endpointIndex, (v) => ({ folded: toggle(v.folded, edge) })),
    [updateView, endpointIndex],
  );
  const toggleHidden = useCallback(
    (id: string) => updateView(endpointIndex, (v) => ({ hidden: toggle(v.hidden, id) })),
    [updateView, endpointIndex],
  );
  const foldBranches = useCallback(
    (id: string, isFolded: boolean) => {
      const own = listBranches(full, id);
      updateView(endpointIndex, (v) => ({ folded: isFolded ? new Set([...v.folded, ...own]) : without(v.folded, own) }));
    },
    [updateView, endpointIndex, full],
  );
  const changeAll = useCallback(
    (action: GraphAction) => {
      const changes: Record<GraphAction, Partial<View>> = {
        fold: { folded: new Set(branches) },
        unfold: { folded: NOTHING },
        hide: { hidden: new Set(contents) },
        show: { hidden: NOTHING },
      };
      updateView(endpointIndex, () => changes[action]);
    },
    [updateView, endpointIndex, branches, contents],
  );
  const move = useCallback(
    (next: Offsets) => updateView(endpointIndex, () => ({ offsets: next })),
    [updateView, endpointIndex],
  );

  /** The method may be behind a folded arrow or in a group with hidden content. */
  function openMethod(index: number, graph: FullGraph, id: string) {
    const nodes = findNodes(graph, id);
    updateView(index, (v) => ({
      folded: without(v.folded, edgesToOpen(graph, nodes)),
      hidden: without(v.hidden, nodes.map((node) => graph.nodes.get(node)!.group ?? '')),
    }));
  }

  function showEndpoint(index: number, id: string | null = null) {
    setEndpointIndex(index);
    setMethod(id);
    setExceptionKey(null);
    if (id !== null) {
      openMethod(index, buildGraph(schema, index), id);
    }
  }

  function showMethod(id: string | null) {
    if (id === null) {
      setMethod(null);
    } else if (findNodes(full, id).length > 0) {
      setMethod(id);
      openMethod(endpointIndex, full, id);
    } else {
      // A method from the panel may belong to another endpoint.
      const [other] = usages.get(id)!.endpoints;
      if (other !== undefined) {
        showEndpoint(other, id);
      }
    }
  }

  /** Hidden content stays hidden: the path is visible on the groups it goes through. */
  function showException(key: string | null) {
    const found = exceptions.find((e) => e.key === key);
    setExceptionKey(key);
    if (found) {
      const { nodes, edges } = findExceptionPath(full, found);
      updateView(endpointIndex, (v) => ({ folded: without(v.folded, [...edges, ...edgesToOpen(full, nodes)]) }));
    }
  }

  const selectOnGraph = useCallback((id: string | null) => {
    setMethod(id);
    if (id === null) {
      setExceptionKey(null);
    }
  }, []);

  return (
    <div className="explorer">
      <EndpointList schema={schema} selected={endpointIndex} onSelect={showEndpoint} />
      <main className="stage">
        {schema.endpoints[endpointIndex]!.routing === 'conventional' && (
          <p className="notice">The route is not set by attributes, so it is approximate.</p>
        )}
        <GraphView
          key={endpointIndex}
          graph={graph}
          offsets={offsets}
          selected={method}
          path={path}
          onSelect={selectOnGraph}
          available={available}
          onFold={toggleFolded}
          onFoldBranches={foldBranches}
          onHide={toggleHidden}
          onChangeAll={changeAll}
          onMove={move}
        />
      </main>
      <DetailsPanel
        schema={schema}
        endpointIndex={endpointIndex}
        exceptions={exceptions}
        usages={usages}
        method={method}
        exception={exceptionKey}
        onSelectMethod={showMethod}
        onSelectException={showException}
        onSelectEndpoint={showEndpoint}
      />
    </div>
  );
}

/** A method shared by middleware and the endpoint is in both parts of the graph. */
const findNodes = (full: FullGraph, method: string) =>
  [nodeId('endpoint', method), nodeId('before', method)].filter((id) => full.nodes.has(id));

const toggle = (ids: ReadonlySet<string>, id: string) => (ids.has(id) ? without(ids, [id]) : new Set([...ids, id]));

/** Returns the same set if there is nothing to remove, so that the graph is not laid out again. */
function without(ids: ReadonlySet<string>, removed: Iterable<string>): ReadonlySet<string> {
  const next = new Set(ids);
  for (const id of removed) {
    next.delete(id);
  }
  return next.size === ids.size ? ids : next;
}
