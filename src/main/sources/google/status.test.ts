import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => '/tmp', isPackaged: true } }));

import { SOURCE_FAILURE_CODES } from '../../../shared/web/sourceFailureCodes';
import { googleFailureMessage } from './accountRows';

// Value: protects=every Gmail and Calendar row text comes from the 1 catalog and never shows a code
// (make-source-imports-resilient 4.4, 5.4, D11); fails_when=a code has no plain text or a text holds a code;
// why_new=the 2 mappers of status.ts are gone; seam=none
describe('googleFailureMessage', () => {
  it('gives the catalog text of each Gmail and Calendar code, in plain words', () => {
    expect(googleFailureMessage('google-calendar', 'google-calendar-unavailable')).toMatch(
      /^Importing Google Calendar stopped: .+\. Brief tries again at the next check\.$/,
    );
    expect(googleFailureMessage('gmail', 'gmail-rate-limited')).toMatch(/^Importing Gmail stopped: /);
    for (const code of Object.keys(SOURCE_FAILURE_CODES).filter((c) => /^(gmail|google-calendar)-/.test(c)))
      for (const kind of ['gmail', 'google-calendar'] as const)
        expect(googleFailureMessage(kind, code), code).not.toMatch(/[a-z]+-[a-z]+-[a-z]+/);
  });

  it('never echoes an unknown code, which could carry provider text', () => {
    expect(googleFailureMessage('google-calendar', 'something with event text in it')).not.toContain('event text');
  });
});
