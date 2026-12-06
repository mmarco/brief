import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  connectorStateChanged,
  createConnectorStatusNotifier,
  createConnectorStatusSetter,
} from './connectorStatusNotifier';
import type { ConnectorState } from '../shared/web/types';

afterEach(() => vi.useRealTimers());

describe('connectorStateChanged', () => {
  it('counts a first status, a new status and a new message as changes', () => {
    expect(connectorStateChanged(undefined, { id: 'imessage', status: 'not-connected' })).toBe(true);
    // The 2026-09-21 case: boot resume finishing after Settings loaded.
    expect(
      connectorStateChanged({ id: 'imessage', status: 'not-connected' }, { id: 'imessage', status: 'connected' }),
    ).toBe(true);
    expect(
      connectorStateChanged({ id: 'gmail', status: 'error', error: 'a' }, { id: 'gmail', status: 'error', error: 'b' }),
    ).toBe(true);
    expect(connectorStateChanged({ id: 'gmail', status: 'error', error: 'a' }, { id: 'gmail', status: 'error' })).toBe(
      true,
    );
  });

  it('ignores a repeated identical status', () => {
    expect(
      connectorStateChanged({ id: 'imessage', status: 'connected' }, { id: 'imessage', status: 'connected' }),
    ).toBe(false);
  });

  it('counts a scopeMissing flip alone as a change (task 14.1)', () => {
    // Same status and message, but the row's button changes between Connect and "Add Gmail".
    const base: ConnectorState = { id: 'gmail', status: 'not-connected', error: 'x' };
    expect(connectorStateChanged(base, { ...base, scopeMissing: true })).toBe(true);
    expect(connectorStateChanged({ ...base, scopeMissing: true }, base)).toBe(true);
    expect(connectorStateChanged({ ...base, scopeMissing: true }, { ...base, scopeMissing: true })).toBe(false);
    // An absent flag and `false` mean the same thing.
    expect(connectorStateChanged(base, { ...base, scopeMissing: false })).toBe(false);
  });
});

describe('createConnectorStatusSetter', () => {
  it('stores the row, carries scopeMissing only when set, and notifies only on a change', () => {
    const statuses = new Map<string, ConnectorState>();
    const changed = vi.fn();
    const setStatus = createConnectorStatusSetter(statuses, { changed });
    expect(setStatus('gmail', 'connected')).toEqual({ id: 'gmail', status: 'connected' });
    expect(changed).toHaveBeenCalledTimes(1);
    setStatus('gmail', 'connected');
    expect(changed).toHaveBeenCalledTimes(1);
    const missing = setStatus('gmail', 'not-connected', 'add it', { scopeMissing: true });
    expect(missing).toEqual({ id: 'gmail', status: 'not-connected', error: 'add it', scopeMissing: true });
    expect(statuses.get('gmail')).toEqual(missing);
    expect(changed).toHaveBeenCalledTimes(2);
    // The flag clears on the next plain setStatus, and that is a change too.
    expect(setStatus('gmail', 'not-connected', 'add it')).toEqual({
      id: 'gmail',
      status: 'not-connected',
      error: 'add it',
    });
    expect(changed).toHaveBeenCalledTimes(3);
  });
});

describe('createConnectorStatusNotifier', () => {
  it('sends one hint for a burst of changes, and another for a later change', () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const notifier = createConnectorStatusNotifier(send, 150);
    notifier.changed();
    notifier.changed();
    notifier.changed();
    expect(send).not.toHaveBeenCalled();
    vi.advanceTimersByTime(150);
    expect(send).toHaveBeenCalledTimes(1);
    notifier.changed();
    vi.advanceTimersByTime(150);
    expect(send).toHaveBeenCalledTimes(2);
  });
});
