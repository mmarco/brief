import { describe, expect, it } from 'vitest';
import { connectButtonLabel, connectorCopy, connectorLabel, shouldShowHint } from './connectorCopy.js';

describe('connectorCopy', () => {
  it('Gmail uses OAuth vocabulary', () => {
    const c = connectorCopy('gmail');
    expect(c.deniedPill).toBe('Reconnect needed');
    expect(c.disconnectConfirm).toMatch(/Google access token/);
    expect(c.disconnectConfirm).not.toMatch(/macOS/);
    expect(c.revokeLink).toMatch(/Google/);
  });

  it('Apple connectors keep the macOS TCC vocabulary with their label filled in', () => {
    const c = connectorCopy('apple-mail');
    expect(c.deniedPill).toBe('Permission denied');
    expect(c.disconnectConfirm).toContain('Disconnect Apple Mail?');
    expect(c.disconnectConfirm).toMatch(/System Settings/);
    expect(c.revokeLink).toBe('Also revoke macOS access for Apple Mail');
    expect(c.hint).toBeUndefined();
  });

  it('Apple Calendar names the one grant that reads events, and keeps the generic rest', () => {
    const c = connectorCopy('apple-calendar');
    expect(c.deniedPill).toBe('Allow Full Access');
    expect(c.disconnectConfirm).toContain('Disconnect Apple Calendar?');
    expect(c.revokeLink).toBe('Also revoke macOS access for Apple Calendar');
    expect(c.hint).toBeUndefined();
  });

  it('unknown ids fall back to the id as label', () => {
    expect(connectorLabel('teams')).toBe('teams');
    expect(connectorCopy('teams').revokeLink).toBe('Also revoke macOS access for teams');
    expect(connectorLabel('slack')).toBe('Slack');
  });

  it('the Gmail duplicate-rows hint shows only while Apple Mail is connected', () => {
    const c = connectorCopy('gmail');
    expect(shouldShowHint(c, [{ id: 'apple-mail', status: 'connected' }])).toBe(true);
    expect(shouldShowHint(c, [{ id: 'apple-mail', status: 'not-connected' }])).toBe(false);
    expect(shouldShowHint(c, [])).toBe(false);
    expect(shouldShowHint(connectorCopy('apple-mail'), [{ id: 'apple-mail', status: 'connected' }])).toBe(false);
  });
});

describe('Google Calendar', () => {
  it('uses the Google vocabulary and states its fixed window and shared sign-in', () => {
    const copy = connectorCopy('google-calendar');
    expect(connectorLabel('google-calendar')).toBe('Google Calendar');
    expect(copy.deniedPill).toBe('Reconnect needed');
    expect(copy.revokeLink).toBe('Review or revoke Google access');
    expect(copy.hint).toMatch(/past 2 years and the next 12 months/);
    expect(copy.hint).toMatch(
      /Disconnecting an account stops its Gmail, Google Calendar, Google Contacts and Google Drive; other accounts keep importing/,
    );
    expect(shouldShowHint(copy, [])).toBe(true);
  });
  it('offers to add the missing Google scope instead of a fresh Connect', () => {
    expect(connectButtonLabel({ id: 'google-calendar', status: 'not-connected', scopeMissing: true })).toBe(
      'Add Google Calendar',
    );
    expect(connectButtonLabel({ id: 'gmail', status: 'not-connected', scopeMissing: true })).toBe('Add Gmail');
    expect(connectButtonLabel({ id: 'google-calendar', status: 'permission-denied' })).toBe('Reconnect');
    expect(connectButtonLabel({ id: 'google-calendar', status: 'not-connected' })).toBe('Connect');
    expect(
      connectButtonLabel({
        id: 'apple-mail',
        status: 'not-connected',
        error: 'Reimport Apple Mail to use source storage',
      }),
    ).toBe('Reimport Apple Mail');
    expect(
      connectButtonLabel({
        id: 'apple-notes',
        status: 'not-connected',
        error: 'Reimport Apple Notes to use source storage',
      }),
    ).toBe('Reimport Apple Notes');
    expect(
      connectButtonLabel({
        id: 'apple-contacts',
        status: 'not-connected',
        error: 'Reimport Contacts to use source storage',
      }),
    ).toBe('Reimport Contacts');
  });
});
