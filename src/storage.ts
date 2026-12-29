import { SchemaError, parseSchema } from './schema/parse';
import type { ApiSchema } from './schema/types';

const KEY = 'api-schema';

interface Stored {
  schema: ApiSchema | null;
  error: string | null;
}

/** The last opened schema. Storage is optional: after any error the app starts with an empty screen. */
export function loadStored(): Stored {
  try {
    const text = localStorage.getItem(KEY);
    return { schema: text === null ? null : parseSchema(text), error: null };
  } catch (e) {
    clearStored();
    return { schema: null, error: e instanceof SchemaError ? `Could not open the previous schema. ${e.message}` : null };
  }
}

export function store(text: string) {
  try {
    localStorage.setItem(KEY, text);
  } catch {
    // The schema did not fit. Remove the old one too, otherwise a reload would open the wrong schema.
    clearStored();
  }
}

export function clearStored() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // Storage is disabled in the browser settings.
  }
}
