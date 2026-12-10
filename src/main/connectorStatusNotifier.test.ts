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
});

describe('createConnectorStatusSetter', () => {
  it('stores the row and notifies only on a change', () => {
    const statuses = new Map<string, ConnectorState>();
    const changed = vi.fn();
    const setStatus = createConnectorStatusSetter(statuses, { changed });
    expect(setStatus('gmail', 'connected')).toEqual({ id: 'gmail', status: 'connected' });
    expect(changed).toHaveBeenCalledTimes(1);
    setStatus('gmail', 'connected');
    expect(changed).toHaveBeenCalledTimes(1);
    const failed = setStatus('gmail', 'not-connected', 'add it');
    expect(failed).toEqual({ id: 'gmail', status: 'not-connected', error: 'add it' });
    expect(statuses.get('gmail')).toEqual(failed);
    expect(changed).toHaveBeenCalledTimes(2);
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
