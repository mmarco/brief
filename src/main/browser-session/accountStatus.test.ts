import { describe, expect, it } from 'vitest';
import { browserAccountStatus } from './accountStatus';

describe('browserAccountStatus', () => {
  it('offers import for a connected account', () => {
    expect(browserAccountStatus('connected', null)).toEqual({ state: 'connected', actions: ['import', 'disconnect'] });
  });

  it('offers Reconnect and no import for an account that needs sign-in', () => {
    for (const state of ['sign-in-needed', 'sign-in-again'] as const)
      expect(browserAccountStatus(state, null)).toEqual({ state, actions: ['reconnect', 'disconnect'] });
  });

  it('offers no import for an account whose web app changed', () => {
    const status = browserAccountStatus('needs-update', null);
    expect(status.state).toBe('needs-update');
    expect(status.actions).not.toContain('import');
    expect(status.actions).not.toContain('reconnect');
  });

  it('moves a connected account to the state of a worker error', () => {
    expect(browserAccountStatus('connected', 'sign-in-needed')).toEqual({
      state: 'sign-in-needed',
      actions: ['reconnect', 'disconnect'],
    });
    expect(browserAccountStatus('connected', 'needs-update').state).toBe('needs-update');
    // Other error categories do not change the browser state.
    expect(browserAccountStatus('connected', 'transient').state).toBe('connected');
    // A stored state that already needs the user wins over a later error.
    expect(browserAccountStatus('sign-in-again', 'needs-update').state).toBe('sign-in-again');
  });
});
