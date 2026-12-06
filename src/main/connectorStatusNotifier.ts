/**
 * Tells open windows that a connector's status changed, so Settings re-reads
 * `brief:listConnectorStatus` instead of keeping the answer it got on mount.
 *
 * Before this, statuses lived only in main's map: a boot resume that finished
 * after Settings opened (iMessage takes ~30 s) left the row on "Not connected"
 * with a Connect button beside "Checked 1m ago" until the page was reopened
 * (2026-09-21). The hint carries no state; the window re-reads the full list,
 * which is where retained-data and cleanup fields are added.
 */
import type { ConnectorState, ConnectorStatus } from '../shared/web/types';

/**
 * Only a different status, message or scopeMissing flag is a change; a
 * repeated setStatus is not. scopeMissing alone changes the row's button
 * between Connect and "Add Gmail" (task 14.1); absent and false are equal.
 */
export function connectorStateChanged(previous: ConnectorState | undefined, next: ConnectorState): boolean {
  return (
    previous === undefined ||
    previous.status !== next.status ||
    previous.error !== next.error ||
    !!previous.scopeMissing !== !!next.scopeMissing
  );
}

/** What a status write may carry besides status and message. */
export interface ConnectorStatusFlags {
  /** The Google credential lacks this row's scope: Settings offers "Add …" (ConnectorState.scopeMissing). */
  scopeMissing?: boolean;
}

export interface ConnectorStatusNotifier {
  /** Schedule one hint; changes inside the delay share it. */
  changed(): void;
}

/** Coalesces bursts (a Gmail sign-in moves through several states) into one hint per `delayMs`. */
export function createConnectorStatusNotifier(
  send: () => void,
  delayMs = 150,
  timers: { setTimeout: typeof setTimeout } = { setTimeout },
): ConnectorStatusNotifier {
  let pending = false;
  return {
    changed(): void {
      if (pending) return;
      pending = true;
      timers.setTimeout(() => {
        pending = false;
        send();
      }, delayMs);
    },
  };
}

/**
 * main's one status setter (SourceContext.setStatus): store the row's state in
 * `statuses` and tell the window when it changed.
 */
export function createConnectorStatusSetter(
  statuses: Map<string, ConnectorState>,
  notifier: ConnectorStatusNotifier,
): (id: string, status: ConnectorStatus, error?: string, flags?: ConnectorStatusFlags) => ConnectorState {
  return (id, status, error, flags) => {
    const state: ConnectorState = error ? { id, status, error } : { id, status };
    if (flags?.scopeMissing) state.scopeMissing = true;
    const previous = statuses.get(id);
    statuses.set(id, state);
    if (connectorStateChanged(previous, state)) notifier.changed();
    return state;
  };
}
