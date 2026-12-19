/**
 * Whether each cloud Ask backend's key is set, and where it comes from (complete-uat-ws06-ask-sessions D3,
 * self-contained-mac-install D3): presence only, never the key. Read once per window session and read again when
 * Settings saves or removes a key (`refreshAskReadiness`), so every question box follows without a restart. Null until
 * the read lands or when it fails; main's refusal stays authoritative either way. The user's Ollama has its own shared
 * catalog below (useOllamaCatalog).
 */
import { useEffect, useState } from 'react';
import type { AskBackendReadiness } from '../../../shared/web/askBackends.js';
import type { OllamaCatalog } from '../../../shared/web/ollama.js';
import { brief } from './brief.js';

let cached: AskBackendReadiness | null = null;
let pending: Promise<AskBackendReadiness | null> | null = null;
const listeners = new Set<(value: AskBackendReadiness) => void>();

function publish(value: AskBackendReadiness): AskBackendReadiness {
  cached = value;
  for (const listener of listeners) listener(value);
  return value;
}

function readOnce(): Promise<AskBackendReadiness | null> {
  // Any failure, even a synchronous one, reads as unknown: the box stays usable and main decides.
  pending ??= Promise.resolve()
    .then(() => brief().getAskBackendReadiness())
    .then(publish)
    .catch(() => {
      pending = null;
      return null;
    });
  return pending;
}

/** Read the readiness again (after a key is saved or removed) and update every mounted reader. */
export function refreshAskReadiness(): Promise<AskBackendReadiness | null> {
  pending = null;
  return readOnce();
}

export function useAskReadiness(): AskBackendReadiness | null {
  const [readiness, setReadiness] = useState<AskBackendReadiness | null>(cached);
  useEffect(() => {
    let live = true;
    const listener = (value: AskBackendReadiness): void => {
      if (live) setReadiness(value);
    };
    listeners.add(listener);
    if (cached !== null) setReadiness(cached);
    else void readOnce();
    return () => {
      live = false;
      listeners.delete(listener);
    };
  }, []);
  return readiness;
}

export function resetAskReadinessForTests(): void {
  cached = null;
  pending = null;
  listeners.clear();
  ollamaCached = null;
  ollamaRead = 0;
  ollamaListeners.clear();
}

/*
 * The user's Ollama as the window last read it from main (simplify-ai-provider-settings D10). One copy for every
 * reader: Settings' status row and "Check again", and each Ask question box. A refresh anywhere reaches every mounted
 * reader, so Ask follows "Check again" without a restart. Main reads Ollama and stays authoritative.
 */
let ollamaCached: OllamaCatalog | null = null;
let ollamaRead = 0;
const ollamaListeners = new Set<(value: OllamaCatalog) => void>();

/**
 * Read the catalog from main and update every mounted reader. Without `refresh`, main answers with its last read (no
 * request to Ollama when it has one); with it, main reads Ollama again, as "Check again" does. A read that started
 * earlier never replaces a later one. Rejects when the read fails; the readers keep what they had.
 */
export function refreshOllamaCatalog(refresh = true): Promise<OllamaCatalog> {
  const n = ++ollamaRead;
  return Promise.resolve()
    .then(() => brief().getOllamaCatalog(refresh))
    .then((value) => {
      if (n === ollamaRead) {
        ollamaCached = value;
        for (const listener of ollamaListeners) listener(value);
      }
      return value;
    });
}

/** While Ollama cannot answer, the question box reads it again now and then, to notice an Ollama the user started. */
const OLLAMA_BLOCKED_POLL_MS = 10_000;

/**
 * The catalog while Ollama is the selected vendor, for the Ask question box: null while unknown, when disabled, or when
 * the read failed (unknown never blocks; main refuses). While the state cannot answer, it is read again every 10 s.
 */
export function useOllamaCatalog(enabled: boolean): OllamaCatalog | null {
  const [catalog, setCatalog] = useState<OllamaCatalog | null>(enabled ? ollamaCached : null);
  useEffect(() => {
    if (!enabled) {
      setCatalog(null);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = (value: OllamaCatalog): void => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (value.state !== 'running')
        timer = setTimeout(() => void refreshOllamaCatalog(true).catch(() => undefined), OLLAMA_BLOCKED_POLL_MS);
    };
    const listener = (value: OllamaCatalog): void => {
      if (!live) return;
      setCatalog(value);
      schedule(value);
    };
    ollamaListeners.add(listener);
    if (ollamaCached !== null) setCatalog(ollamaCached);
    void refreshOllamaCatalog(false).catch(() => undefined);
    return () => {
      live = false;
      ollamaListeners.delete(listener);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [enabled]);
  return enabled ? catalog : null;
}
