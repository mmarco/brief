import { describe, expect, it } from 'vitest';
import { failureScope, rowFailure, SOURCE_FAILURE_CODES, type SyncErrorCategory } from './sourceFailureCodes';

/** Every code that `src/main/sourceSyncErrors.ts` accepted before the table moved, by its category then. */
const BEFORE: Record<SyncErrorCategory, string[]> = {
  'source-needs-update': ['source-needs-update'],
  cancelled: [
    'aborted',
    'stale-generation',
    'stale-mail-control',
    'stale-note-control',
    'stale-imessage-request',
    'google-calendar-cancelled',
    'google-drive-cancelled',
    'stale-google-drive-request',
    'stale-gmail-request',
    'contacts-cancelled',
    'stale-whatsapp-request',
    'whatsapp-cancelled',
    'slack-cancelled',
    'stale-slack-request',
    'stale-outlook-mail-request',
  ],
  'rate-limited': [
    'gmail-rate-limited',
    'google-calendar-rate-limited',
    'google-contacts-rate-limited',
    'google-drive-rate-limited',
    'slack-rate-paused',
    'outlook-mail-rate-limited',
    'rate-limited',
  ],
  permission: [
    'permission-denied',
    'EACCES',
    'EPERM',
    'contacts-authorization-incomplete',
    'google-calendar-permission-denied',
    'google-contacts-permission-denied',
    'google-drive-permission-denied',
    'obsidian-permission-needed',
  ],
  transient: [
    'disabled-account',
    'contacts-unavailable',
    'contacts-snapshot-limit',
    'google-calendar-calendar-unavailable',
    'google-calendar-sync-expired',
    'google-calendar-unavailable',
    'google-calendar-page-stalled',
    'google-calendar-bad-page-token',
    'google-calendar-too-many-calendars',
    'google-contacts-sync-expired',
    'google-contacts-bad-page-token',
    'google-contacts-unavailable',
    'google-contacts-page-too-large',
    'google-contacts-page-stalled',
    'google-contacts-duplicate-key',
    'google-contacts-missing-sync-token',
    'google-contacts-account-mismatch',
    'google-drive-unavailable',
    'google-drive-page-expired',
    'google-drive-not-found',
    'google-drive-too-large',
    'google-drive-drives-page-stalled',
    'google-drive-page-stalled',
    'google-drive-uncommitted-delivery',
    'google-drive-missing-start-token',
    'google-drive-import-already-running',
    'google-calendar-account-mismatch',
    'google-calendar-import-already-running',
    'apple-calendar-read-failed',
    'apple-calendar-empty-read',
    'apple-calendar-import-already-running',
    'apple-calendar-uncommitted-delivery',
    'gmail-account-mismatch',
    'gmail-history-page-limit',
    'gmail-import-already-running',
    'gmail-message-id-mismatch',
    'gmail-mime-complexity',
    'gmail-missing-internal-date',
    'gmail-not-initialized',
    'gmail-paused',
    'gmail-recovery-exhausted',
    'gmail-repeated-page',
    'gmail-uncommitted-delivery',
    'imessage-import-already-running',
    'imessage-out-of-range',
    'imessage-page-stalled',
    'imessage-uncommitted-delivery',
    'imessage-unexpected-order',
    'imessage-wrong-chat',
    'mail-import-failed',
    'mail-import-already-running',
    'mail-checkpoint-policy-changed',
    'mail-body-envelope-limit',
    'note-import-failed',
    'contacts-empty-unverified',
    'contacts-payload-mismatch',
    'contacts-account-mismatch',
    'account-mismatch',
    'stale-record-revision',
    'run-stalled',
    'whatsapp-unreachable',
    'whatsapp-store-locked',
    'whatsapp-helper-failed',
    'whatsapp-helper-stalled',
    'whatsapp-store-unreadable',
    'whatsapp-import-already-running',
    'whatsapp-uncommitted-delivery',
    'whatsapp-undelete-refused',
    'slack-offline',
    'slack-not-found',
    'slack-forbidden',
    'slack-file-gone',
    'slack-helper-missing',
    'slack-helper-failed',
    'slack-helper-stalled',
    'slack-command-refused',
    'slack-schema-drift',
    'slack-store-missing',
    'slack-store-unreadable',
    'slack-import-already-running',
    'slack-uncommitted-delivery',
    'slack-session-unreadable',
    'slack-file-not-downloadable',
    'slack-cleanup-pending',
    'obsidian-vault-replaced',
    'obsidian-vault-unbound',
    'obsidian-account-disabled',
    'obsidian-check-already-running',
    'obsidian-cleanup-pending',
    'obsidian-account-conflict',
    'outlook-mail-account-mismatch',
    'outlook-mail-token-expired',
    'outlook-mail-token-rejected',
    'outlook-mail-unavailable',
    'outlook-mail-conversation-unavailable',
    'outlook-mail-request-refused',
    'outlook-mail-body-fallback',
    'outlook-mail-repeated-page',
    'outlook-mail-delta-expired',
    'outlook-mail-missing-received-time',
    'outlook-mail-recovery-exhausted',
    'outlook-mail-import-already-running',
    'outlook-mail-not-configured',
    'outlook-call-not-allowed',
    'microsoft-sign-in-in-progress',
    'microsoft-consent-required',
    'whatsapp-operation-refused',
    'whatsapp-source-without-page',
    'whatsapp-source-without-store',
    'fixture-cleanup-failed',
    'draft-gone',
    'send-outcome-unknown',
    'reconnect-needed',
    'attachments-too-large',
    'account-removed',
    'subject-required',
    'body-required',
  ],
  unavailable: [
    'mail-store-reimport-required',
    'notestore-reimport-required',
    'mail-account-unavailable',
    'note-account-unavailable',
    'google-calendar-api-disabled',
    'apple-calendar-account-unavailable',
    'google-contacts-api-disabled',
    'google-drive-api-disabled',
    'imessage-store-unavailable',
    'messages-not-set-up',
    'whatsapp-helper-missing',
    'whatsapp-schema-drift',
    'whatsapp-store-missing',
    'slack-catalog-unavailable',
    'obsidian-vault-unavailable',
    'whatsapp-history-unavailable',
    'whatsapp-media-unavailable',
    'helper-unavailable',
  ],
  'invalid-source': [
    'google-calendar-invalid-response',
    'google-contacts-invalid-response',
    'google-drive-invalid-response',
    'invalid-google-drive-checkpoint',
    'imessage-invalid-date',
    'imessage-invalid-row',
    'whatsapp-helper-malformed',
    'slack-helper-malformed',
    'outlook-mail-invalid-response',
    'invalid-outlook-mail-cursor',
    'invalid-outlook-mail-id',
    'invalid-outlook-mail-attachment',
    'invalid-address',
    'attachments-invalid',
  ],
  credential: [
    'whatsapp-not-linked',
    'slack-invalid-auth',
    'slack-session-missing',
    'outlook-mail-credential-rejected',
  ],
  'sign-in-needed': ['sign-in-needed'],
  'needs-update': ['needs-update'],
};

// Value: protects=the move of the code table keeps every code and its category, and each code has 1 scope;
// fails_when=a code is lost, changes its category or has the wrong scope; why_new=make-source-imports-resilient 1.1;
// seam=none
describe('SOURCE_FAILURE_CODES', () => {
  it('keeps every code that was accepted before, with the same category', () => {
    for (const [category, codes] of Object.entries(BEFORE)) {
      for (const code of codes)
        expect({ code, category: SOURCE_FAILURE_CODES[code]?.category }).toEqual({ code, category });
    }
  });

  it('gives a lost sign-in and a changed page the scope account', () => {
    expect(failureScope('sign-in-needed')).toBe('account');
    expect(failureScope('needs-update')).toBe('account');
    expect(failureScope('slack-invalid-auth')).toBe('account');
  });

  it('gives a failed mailbox the scope source and a refused conversation the scope item', () => {
    expect(failureScope('outlook-mail-unavailable')).toBe('source');
    expect(failureScope('outlook-mail-conversation-unavailable')).toBe('item');
  });

  it('gives an unknown code the scope source', () => {
    expect(failureScope('no-such-code')).toBe('source');
    expect(failureScope('constructor')).toBe('source');
  });

  it('gives a fault only to item codes, and each transport code an outage code of scope source', () => {
    for (const [code, entry] of Object.entries(SOURCE_FAILURE_CODES)) {
      if (entry.fault !== undefined) expect({ code, scope: entry.scope }).toEqual({ code, scope: 'item' });
      if (entry.fault === 'transport') {
        expect({ code, outage: entry.outage && SOURCE_FAILURE_CODES[entry.outage]?.scope }).toEqual({
          code,
          outage: 'source',
        });
      } else expect({ code, outage: entry.outage }).toEqual({ code, outage: undefined });
    }
    expect(SOURCE_FAILURE_CODES['outlook-mail-conversation-unavailable']).toMatchObject({
      fault: 'transport',
      outage: 'outlook-mail-unavailable',
    });
    expect(SOURCE_FAILURE_CODES['gmail-message-id-mismatch']?.fault).toBe('form');
  });

  it('gives the Gmail message codes the scope item, and a dead message the outage code of the source', () => {
    expect(SOURCE_FAILURE_CODES['gmail-message-unreadable']).toMatchObject({ scope: 'item', fault: 'form' });
    expect(SOURCE_FAILURE_CODES['gmail-message-unavailable']).toMatchObject({
      scope: 'item',
      fault: 'transport',
      outage: 'gmail-unavailable',
    });
    expect(failureScope('gmail-unavailable')).toBe('source');
  });

  it('gives the Outlook Mail item codes the scope item, and a refused part the outage code of the source', () => {
    for (const code of ['outlook-mail-message-unreadable', 'outlook-mail-conversation-unreadable'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'form' },
      });
    for (const code of ['outlook-mail-message-unavailable', 'outlook-mail-folder-unavailable'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'transport', outage: 'outlook-mail-unavailable' },
      });
  });

  it('gives the Google Calendar item codes the scope item, and a dead event or series the outage code of Calendar', () => {
    for (const code of [
      'google-calendar-event-unreadable',
      'google-calendar-series-unreadable',
      'google-calendar-calendar-unreadable',
    ])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'form' },
      });
    for (const code of [
      'google-calendar-event-unavailable',
      'google-calendar-series-unavailable',
      'google-calendar-calendar-unavailable',
    ])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'transport', outage: 'google-calendar-unavailable' },
      });
    // A calendar that Google refuses (403 or 404) is a definitive answer: it counts for neither rule of the tally.
    expect(SOURCE_FAILURE_CODES['google-calendar-calendar-refused']).toEqual({
      category: 'unavailable',
      scope: 'item',
    });
  });

  it('gives the Slack item codes the scope item, and a dead conversation or file the outage code of Slack', () => {
    for (const code of ['slack-message-unreadable', 'slack-conversation-unreadable'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'form' },
      });
    for (const code of ['slack-conversation-unavailable', 'slack-file-read-failed'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'transport', outage: 'slack-offline' },
      });
    expect(failureScope('slack-offline')).toBe('source');
  });

  it('gives the Apple Contacts card codes the scope item and the form fault', () => {
    expect(SOURCE_FAILURE_CODES['apple-contacts-card-unreadable']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
    // Many listed cards that iCloud does not give mean a changed card read (review S2).
    expect(SOURCE_FAILURE_CODES['apple-contacts-card-missing']).toEqual({
      category: 'transient',
      scope: 'item',
      fault: 'form',
    });
  });

  it('gives the Apple Calendar event codes the scope item, and a dead event the outage code of iCloud', () => {
    expect(SOURCE_FAILURE_CODES['apple-calendar-event-unreadable']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
    expect(SOURCE_FAILURE_CODES['apple-calendar-event-unavailable']).toMatchObject({
      scope: 'item',
      fault: 'transport',
      outage: 'icloud-unavailable',
    });
    expect(failureScope('icloud-unavailable')).toBe('source');
  });

  it('gives the WhatsApp item codes the scope item, and a failed file read the outage code of WhatsApp', () => {
    for (const code of ['whatsapp-message-unreadable', 'whatsapp-chat-unreadable'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'form' },
      });
    // A chat with an unread count is a deliberate skip: it counts for neither rule of the tally.
    expect(SOURCE_FAILURE_CODES['whatsapp-chat-unread']).toEqual({ category: 'transient', scope: 'item' });
    expect(SOURCE_FAILURE_CODES['whatsapp-media-read-failed']).toMatchObject({
      scope: 'item',
      fault: 'transport',
      outage: 'whatsapp-unreachable',
    });
    expect(failureScope('whatsapp-unreachable')).toBe('source');
  });

  it('has the iCloud codes and gives the stale-generation codes the category cancelled (D11)', () => {
    expect(SOURCE_FAILURE_CODES['icloud-data-protected']).toEqual({ category: 'unavailable', scope: 'source' });
    expect(SOURCE_FAILURE_CODES['icloud-unavailable']).toEqual({ category: 'transient', scope: 'source' });
    expect(SOURCE_FAILURE_CODES['contacts-store-mismatch']).toEqual({ category: 'transient', scope: 'source' });
    expect(SOURCE_FAILURE_CODES['icloud-notes-sync-reset-loop']).toEqual({ category: 'transient', scope: 'source' });
    for (const code of ['stale-apple-calendar-request', 'stale-apple-calendar-generation', 'stale-contacts-generation'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toEqual({
        code,
        entry: { category: 'cancelled', scope: 'source' },
      });
  });

  it('gives the Google Contacts contact code the scope item and the form fault', () => {
    expect(SOURCE_FAILURE_CODES['google-contacts-contact-unreadable']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
    // A page that fails for ever stays a failure of the source.
    expect(failureScope('google-contacts-unavailable')).toBe('source');
  });

  it('gives the Google Drive item codes the scope item, and a dead file or shared drive the outage code of Drive', () => {
    expect(SOURCE_FAILURE_CODES['google-drive-file-unreadable']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
    for (const code of ['google-drive-file-unavailable', 'google-drive-drive-unavailable'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'transport', outage: 'google-drive-unavailable' },
      });
    // A shared drive that Google refuses is a definitive answer: it counts for neither rule of the tally, and it never
    // blocks the Drive schedule. A refusal of the whole Drive still does.
    expect(SOURCE_FAILURE_CODES['google-drive-drive-denied']).toEqual({ category: 'transient', scope: 'item' });
    expect(SOURCE_FAILURE_CODES['google-drive-permission-denied']).toEqual({ category: 'permission', scope: 'source' });
  });

  it('gives the Apple Mail item codes the scope item, and a dead message or folder the outage code of iCloud', () => {
    expect(SOURCE_FAILURE_CODES['apple-mail-message-unreadable']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
    for (const code of ['apple-mail-message-unavailable', 'apple-mail-folder-unavailable'])
      expect({ code, entry: SOURCE_FAILURE_CODES[code] }).toMatchObject({
        code,
        entry: { scope: 'item', fault: 'transport', outage: 'icloud-unavailable' },
      });
    // A folder that iCloud refuses is a definitive answer: it counts for neither rule of the tally.
    // Many refused folders mean a changed folder list (review S2).
    expect(SOURCE_FAILURE_CODES['apple-mail-folder-refused']).toEqual({
      category: 'unavailable',
      scope: 'item',
      fault: 'form',
    });
    // A listed message that neither its thread read nor its own read gives is set aside. Many of them mean a changed
    // message read, so it carries the form fault.
    expect(SOURCE_FAILURE_CODES['apple-mail-message-missing']).toEqual({
      category: 'unavailable',
      scope: 'item',
      fault: 'form',
    });
    // A part that the message does not hold fails only its file's job (11.4).
    expect(SOURCE_FAILURE_CODES['apple-mail-part-missing']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
  });

  it('gives the Apple Notes note codes the scope item, and a dead note body the outage code of iCloud', () => {
    expect(SOURCE_FAILURE_CODES['apple-notes-note-unreadable']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
    expect(SOURCE_FAILURE_CODES['apple-notes-note-unavailable']).toMatchObject({
      scope: 'item',
      fault: 'transport',
      outage: 'icloud-unavailable',
    });
  });

  it('gives the iMessage chat codes the scope item, and a silent chat the outage code of the helper', () => {
    expect(SOURCE_FAILURE_CODES['imessage-chat-unreadable']).toEqual({
      category: 'invalid-source',
      scope: 'item',
      fault: 'form',
    });
    expect(SOURCE_FAILURE_CODES['imessage-chat-unavailable']).toMatchObject({
      scope: 'item',
      fault: 'transport',
      outage: 'imessage-unavailable',
    });
    // A helper that stops answering, and an answer of another form, end the run of the source.
    expect(failureScope('imessage-unavailable')).toBe('source');
    expect(failureScope('imessage-invalid-response')).toBe('source');
  });

  it('gives the Obsidian file and folder codes the scope item, with no fault for the tally', () => {
    for (const code of ['obsidian-file-unreadable', 'obsidian-file-too-large', 'obsidian-folder-unreadable'])
      expect({ code, scope: failureScope(code), fault: SOURCE_FAILURE_CODES[code]?.fault }).toEqual({
        code,
        scope: 'item',
        fault: undefined,
      });
  });

  it('gives every code a known scope', () => {
    for (const [code, entry] of Object.entries(SOURCE_FAILURE_CODES)) {
      expect({ code, scope: ['account', 'source', 'item'].includes(entry.scope) }).toEqual({ code, scope: true });
    }
  });
});

// Review S11: an Outlook import that never finished its walk records a failure of the source.
it('gives an unfinished Outlook import the scope source', () => {
  expect(SOURCE_FAILURE_CODES['outlook-mail-unfinished']).toEqual({ category: 'transient', scope: 'source' });
});

// Review M6: a run that failed with an item code is a stuck run. The row shows it until a page commits.
describe('rowFailure', () => {
  it('gives every recorded run failure, whatever the scope of its code', () => {
    expect(rowFailure('outlook-mail-body-fallback')).toBe('outlook-mail-body-fallback');
    expect(rowFailure('outlook-mail-unavailable')).toBe('outlook-mail-unavailable');
    expect(rowFailure(null)).toBeNull();
    expect(rowFailure(undefined)).toBeNull();
  });

  it('leaves a lost session and a changed web app to the browser state when the row shows that state', () => {
    expect(rowFailure('sign-in-needed', { browserState: true })).toBeNull();
    expect(rowFailure('needs-update', { browserState: true })).toBeNull();
    expect(rowFailure('needs-update')).toBe('needs-update');
  });
});
