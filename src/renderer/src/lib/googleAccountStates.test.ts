/**
 * What a Google account allows (add-multiple-google-accounts): each state
 * offers only the actions the spec table allows. The rendering of the Google
 * page is in components/settings/BrandPage.test.ts.
 */
import { it, expect } from 'vitest';
import {
  GOOGLE_ACCOUNT_STATE,
  googleAccountActions,
  googleActionLabel,
  googleEntryActions,
} from './googleAccountStates';
import { BROWSER_DRIVE_DISCLOSURE } from '../../../shared/web/browserSession';
import type { ConnectorState } from '../../../shared/web/types';

type Account = NonNullable<ConnectorState['accounts']>[number];

it('offers each state only the actions the spec table allows', () => {
  const at = (state: Account['state'], count = 3) => googleAccountActions({ id: 'a', state, count });
  expect(at('importing')).toEqual(['cancel', 'reimport', 'disconnect']);
  expect(at('connected')).toEqual(['reimport', 'disconnect']);
  expect(at('interrupted')).toEqual(['reimport', 'disconnect']);
  expect(at('reconnect-needed')).toEqual([]);
  expect(at('paused')).toEqual(['connect']);
  expect(at('available')).toEqual(['connect']);
  expect(at('disconnected-retained')).toEqual(['reimport', 'delete']);
  expect(at('disconnected-retained', 0)).toEqual(['reimport']);
  expect(at('cleanup-pending')).toEqual([]);
  for (const state of Object.keys(GOOGLE_ACCOUNT_STATE) as Account['state'][])
    expect(GOOGLE_ACCOUNT_STATE[state], state).toBeTruthy();
});

it('offers Disconnect Drive on the Drive entry of a connected account only (D13)', () => {
  const connected = { id: 'a', state: 'connected' as const, count: 3 };
  expect(googleEntryActions(connected, 'google-drive')).toEqual(['reimport', 'disconnect']);
  expect(googleActionLabel('disconnect', 'google-drive')).toBe('Disconnect Drive');
  for (const source of ['gmail', 'google-calendar', 'google-contacts'] as const)
    expect(googleEntryActions(connected, source)).toEqual(['reimport']);
  // A Drive off by the user's choice offers Connect on its row; an account that needs sign-in offers nothing there.
  expect(googleEntryActions({ id: 'a', state: 'paused', count: 3 }, 'google-drive')).toEqual(['connect']);
  expect(googleEntryActions({ id: 'a', state: 'sign-in-needed', count: 3 }, 'google-drive')).toEqual([]);
  expect(googleEntryActions({ id: 'a', state: 'sign-in-again', count: 3 }, 'google-drive')).toEqual([]);
});

it('puts the Drive disclosure in the notice before a Google sign-in (D13)', () => {
  expect(BROWSER_DRIVE_DISCLOSURE).toMatch(/connects Google Drive/);
  expect(BROWSER_DRIVE_DISCLOSURE).toMatch(/Search sends the words you type to Google/);
  expect(BROWSER_DRIVE_DISCLOSURE).toMatch(/Ask reads and keeps a file’s text only when you ask/);
});
