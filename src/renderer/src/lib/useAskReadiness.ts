/**
 * Whether each cloud Ask backend's key is set, and where it comes from (complete-uat-ws06-ask-sessions D3,
 * self-contained-mac-install D3): presence only, never the key. Read once per window session and read again when
 * Settings saves or removes a key (`refreshAskReadiness`), so every question box follows without a restart. Null until
 * the read lands or when it fails; main's refusal stays authoritative either way.
 */
import { useCallback, useEffect, useState } from 'react';
import type { AskBackendReadiness } from '../../../shared/web/askBackends.js';
import type { LocalAskModelStatus } from '../../../shared/web/localAskModels.js';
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
}

/** While the local model changes on its own (a download, a hash, a server loading), it is read every second. */
const LOCAL_BUSY_POLL_MS = 1_000;
/** Otherwise it is read now and then, to notice a server that stopped or one the user started. */
const LOCAL_IDLE_POLL_MS = 10_000;
const LOCAL_BUSY: ReadonlySet<LocalAskModelStatus['state']> = new Set([
  'downloading',
  'verifying',
  'starting',
  'loading',
]);

/**
 * The local model's state (self-contained-mac-install D5) while Bonsai is selected: Brief's own download and server, or
 * a server the user runs. Null while unknown or disabled; a failed read reads as unknown, so nothing is blocked by it.
 * `refresh` reads it again at once (after Download, Cancel, Use found file or Start).
 */
export function useLocalAskStatus(enabled: boolean): { status: LocalAskModelStatus | null; refresh: () => void } {
  const [status, setStatus] = useState<LocalAskModelStatus | null>(null);
  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) {
      setStatus(null);
      return;
    }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Right after Bonsai is chosen or an action is taken, main's work may not show yet: read quickly a few times.
    let quick = 5;
    const read = (): void => {
      void Promise.resolve()
        .then(() => brief().getLocalAskStatus())
        .then((next) => {
          if (!live) return;
          setStatus(next);
          quick -= 1;
          timer = setTimeout(read, LOCAL_BUSY.has(next.state) || quick > 0 ? LOCAL_BUSY_POLL_MS : LOCAL_IDLE_POLL_MS);
        })
        .catch(() => {
          if (!live) return;
          setStatus(null);
          timer = setTimeout(read, LOCAL_IDLE_POLL_MS);
        });
    };
    read();
    return () => {
      live = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [enabled, tick]);
  return { status, refresh };
}
