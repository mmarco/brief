import type { EventName, EventPayload } from '../../src/shared/web/ipc/contract';

type StoragePort = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Notice = (message: string) => void;
type Listener = (value: unknown) => void;

export function createRuntime(storage: StoragePort | null, path: string, notify: Notice) {
  const storageKey = 'brief-sandbox:' + path;
  let fields: Record<string, unknown> = Object.create(null);
  let persisted = storage;
  const listeners = new Map<EventName, Set<Listener>>();

  try {
    const raw = storage?.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed?.version !== 1 || !parsed.fields || typeof parsed.fields !== 'object' || Array.isArray(parsed.fields))
        throw Error('Invalid workspace');
      fields = Object.assign(Object.create(null), parsed.fields);
    }
  } catch {
    notify('The saved sandbox could not be opened. The original fixtures are ready.');
    try {
      storage?.removeItem(storageKey);
    } catch {
      persisted = null;
    }
  }
  if (!persisted) notify('This tab keeps changes in memory until reload.');

  return {
    notify,
    read<T>(key: string, fallback: T): T {
      return structuredClone(Object.hasOwn(fields, key) ? (fields[key] as T) : fallback);
    },
    write<T>(key: string, value: T): T {
      fields[key] = structuredClone(value);
      try {
        persisted?.setItem(storageKey, JSON.stringify({ version: 1, fields }));
      } catch {
        persisted = null;
        notify('This tab keeps changes in memory until reload.');
      }
      return value;
    },
    reset() {
      fields = Object.create(null);
      // A quota error may prevent writes while still allowing removals.
      try {
        storage?.removeItem(storageKey);
      } catch {
        notify('Session storage is unavailable.');
      }
      listeners.clear();
    },
    subscribe<K extends EventName>(name: K, listener: (payload: EventPayload<K>) => void) {
      const set = listeners.get(name) ?? new Set<Listener>();
      listeners.set(name, set);
      set.add(listener as Listener);
      return () => {
        set.delete(listener as Listener);
      };
    },
    emit<K extends EventName>(name: K, payload: EventPayload<K>) {
      for (const listener of [...(listeners.get(name) ?? [])]) listener(structuredClone(payload));
    },
  };
}

export type SandboxRuntime = ReturnType<typeof createRuntime>;
