import { describe, expect, it } from 'vitest';
import * as shared from './backfillWindow.js';
import * as imessage from './imessageBackfill.js';
import * as mail from './appleMailBackfill.js';

describe('backfillWindow shims', () => {
  it('imessageBackfill re-exports the shared values', () => {
    expect(imessage.ALLOWED_BACKFILL_DAYS).toBe(shared.ALLOWED_BACKFILL_DAYS);
    expect(imessage.DEFAULT_BACKFILL_DAYS).toBe(shared.DEFAULT_BACKFILL_DAYS);
    expect(imessage.BACKFILL_WINDOW_OPTIONS).toBe(shared.BACKFILL_WINDOW_OPTIONS);
  });

  it('appleMailBackfill re-exports the shared values under the Inc 11 names', () => {
    expect(mail.ALLOWED_MAIL_BACKFILL_DAYS).toBe(shared.ALLOWED_BACKFILL_DAYS);
    expect(mail.DEFAULT_MAIL_BACKFILL_DAYS).toBe(shared.DEFAULT_BACKFILL_DAYS);
    expect(mail.MAIL_BACKFILL_WINDOW_OPTIONS).toBe(shared.BACKFILL_WINDOW_OPTIONS);
  });

  it('every option day is in the allowed list and the default is allowed', () => {
    for (const o of shared.BACKFILL_WINDOW_OPTIONS) {
      expect(shared.ALLOWED_BACKFILL_DAYS).toContain(o.days);
    }
    expect(shared.ALLOWED_BACKFILL_DAYS).toContain(shared.DEFAULT_BACKFILL_DAYS);
  });

  it('uses the short month labels shown in Settings', () => {
    expect(shared.BACKFILL_WINDOW_OPTIONS.map(({ label }) => label)).toEqual(['3 mo', '6 mo', '12 mo', '24 mo']);
  });
});
