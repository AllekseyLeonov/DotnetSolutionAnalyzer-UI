import { useEffect, useState } from 'react';
import { StartScreen } from './components/StartScreen';
import { SchemaView } from './components/SchemaView';
import { SchemaError, decodeFile, parseSchema } from './schema/parse';
import type { ApiSchema } from './schema/types';
import { clearStored, loadStored, store } from './storage';

// Read once on page load: reading also deletes a schema that is no longer usable.
const stored = loadStored();

export function App() {
  const [schema, setSchema] = useState<ApiSchema | null>(stored.schema);
  const [error, setError] = useState<string | null>(stored.error);
  const [isDragging, setIsDragging] = useState(false);

  function open(text: string) {
    try {
      setSchema(parseSchema(text));
      setError(null);
      store(text);
    } catch (e) {
      if (!(e instanceof SchemaError)) {
        throw e;
      }
      setError(e.message);
    }
  }

  async function openFile(file: File) {
    try {
      open(decodeFile(new Uint8Array(await file.arrayBuffer())));
    } catch {
      setError(`Could not read ${file.name}.`);
    }
  }

  function close() {
    clearStored();
    setSchema(null);
    setError(null);
  }

  useEffect(() => {
    document.title = schema ? `${schema.project} — API schema` : 'API schema';
  }, [schema]);

  return (
    <div
      className="app"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(e.dataTransfer.types.includes('Files'));
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDragging(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragging(false);
        const file = e.dataTransfer.files[0];
        if (file) {
          void openFile(file);
        }
      }}
    >
      {error && (
        <div className="error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {schema ? (
        // The key resets the selected endpoint and the search when another schema is opened.
        <SchemaView key={schemaKey(schema)} schema={schema} onOpenFile={openFile} onClose={close} />
      ) : (
        <StartScreen onOpenFile={openFile} onOpenText={open} />
      )}
      {isDragging && <div className="drop-hint">Drop the file to open the schema</div>}
    </div>
  );
}

const keys = new WeakMap<ApiSchema, number>();
let nextKey = 0;

function schemaKey(schema: ApiSchema) {
  if (!keys.has(schema)) {
    keys.set(schema, nextKey++);
  }
  return keys.get(schema);
}
