import { describe, expect, it } from 'vitest';
import { connectorLabel, shouldShowHint, type ConnectorCopy } from './connectorCopy.js';

describe('connectorCopy edge cases', () => {
  it('a hint without a hintWhen gate is always shown; one with a gate needs an exact id+status match', () => {
    const ungated: ConnectorCopy = { deniedPill: 'x', disconnectConfirm: 'y', revokeLink: 'z', hint: 'always' };
    expect(shouldShowHint(ungated, [])).toBe(true);
    const gated: ConnectorCopy = { ...ungated, hintWhen: { connectorId: 'apple-mail', status: 'error' } };
    expect(shouldShowHint(gated, [{ id: 'apple-mail', status: 'connected' }])).toBe(false);
    expect(shouldShowHint(gated, [{ id: 'gmail', status: 'error' }])).toBe(false);
    expect(shouldShowHint(gated, [{ id: 'apple-mail', status: 'error', error: 'boom' }])).toBe(true);
  });

  it('every known connector id has a human label', () => {
    for (const id of ['apple-contacts', 'apple-notes', 'imessage', 'apple-calendar', 'apple-mail', 'gmail']) {
      expect(connectorLabel(id)).not.toBe(id);
    }
  });
});
