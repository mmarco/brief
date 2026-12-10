import { describe, expect, it } from 'vitest';
import { SOURCE_FAILURE_CODES } from './sourceFailureCodes';
import {
  GENERAL_FAILURE_WHAT,
  failureProviderName,
  failureReason,
  failureRetried,
  failureText,
  failureWhat,
  setAsideFragment,
  setAsideNoun,
} from './sourceFailureCopy';
import { SET_ASIDE_KINDS } from './setAsideKinds';

const CODES = Object.keys(SOURCE_FAILURE_CODES);
const HYPHENATED = CODES.filter((code) => code.includes('-'));
const outlook = { provider: 'Microsoft', source: 'Outlook Mail' };

describe('the failure copy (make-source-imports-resilient D11)', () => {
  it('gives every code of the table its own text, not the general text', () => {
    const general = CODES.filter((code) => failureWhat(code) === GENERAL_FAILURE_WHAT);
    expect(general).toEqual([]);
  });

  it('gives an account code the account template', () => {
    expect(failureText('sign-in-needed', { provider: 'Google', source: 'Gmail' })).toBe(
      'Google stopped: the sign-in ended. Sign in again to continue.',
    );
    expect(failureText('needs-update', { provider: 'the Apple Account', source: 'Apple Notes' })).toMatch(
      /^The Apple Account stopped: /,
    );
  });

  it('gives a source code the source template', () => {
    expect(failureText('outlook-mail-unavailable', outlook)).toBe(
      'Importing Outlook Mail stopped: Outlook did not answer. Brief tries again at the next check.',
    );
    expect(failureText('google-contacts-rate-limited', { provider: 'Google', source: 'Google Contacts' })).toBe(
      'Importing Google Contacts stopped: the service asked Brief to slow down. Brief tries again at the next check.',
    );
  });

  it('says that protected data cannot be read, and not that Brief tries again', () => {
    const text = failureText('icloud-data-protected', { provider: 'the Apple Account', source: 'Apple Notes' });
    expect(text).toContain('protected');
    expect(text).toContain('Brief cannot read it');
    expect(text).not.toContain('tries again');
  });

  it('keeps the 2 Outlook texts and says that the source is connected for an item code', () => {
    expect(failureWhat('outlook-mail-unavailable')).toBe('Outlook did not answer');
    expect(failureWhat('outlook-mail-conversation-unavailable')).toBe('Outlook could not give 1 conversation');
    expect(failureText('outlook-mail-conversation-unavailable', outlook)).toBe(
      'Outlook Mail is connected. Outlook could not give 1 conversation, and Brief tries it again later.',
    );
  });

  // Review (catalog texts): an item code that Brief does not try again must not say that Brief tries it again.
  it('says for every item code whether Brief tries the item again', () => {
    const items = CODES.filter((code) => SOURCE_FAILURE_CODES[code]!.scope === 'item');
    const missing = items.filter((code) => typeof failureRetried(code) !== 'boolean');
    expect(missing).toEqual([]);
    expect(failureRetried('outlook-mail-unavailable')).toBeUndefined();
  });

  it('gives a retried item code and an item code that is not retried their own forms', () => {
    expect(failureRetried('slack-conversation-unavailable')).toBe(true);
    expect(failureText('slack-conversation-unavailable', { provider: 'Slack', source: 'Slack' })).toBe(
      'Slack is connected. Slack could not give 1 conversation, and Brief tries it again later.',
    );
    for (const code of [
      'google-drive-not-found',
      'google-drive-too-large',
      'slack-not-found',
      'slack-file-gone',
      'slack-file-not-downloadable',
      'mail-body-envelope-limit',
    ]) {
      expect(failureRetried(code), code).toBe(false);
      const text = failureText(code, { provider: 'Google', source: 'Gmail' });
      expect(text, code).toMatch(/, and Brief does not try it again\.$/);
      expect(text, code).not.toContain('tries it again');
    }
    expect(failureText('slack-file-gone', { provider: 'Slack', source: 'Slack' })).toBe(
      'Slack is connected. 1 file is no longer in Slack, and Brief does not try it again.',
    );
    expect(failureRetried('whatsapp-chat-unread')).toBe(false);
    expect(failureText('whatsapp-chat-unread', { provider: 'WhatsApp', source: 'WhatsApp' })).toBe(
      'WhatsApp is connected. 1 chat has unread messages. Brief reads it after you have read it.',
    );
  });

  // Review M6: the recorded failure of a run that stopped reads as a stopped import, also with an item code.
  it('gives an item code that stopped a run the source template', () => {
    expect(failureText('outlook-mail-body-fallback', { ...outlook, run: true })).toBe(
      'Importing Outlook Mail stopped: 1 message has a body that Brief cannot read. Brief tries again at the next check.',
    );
    expect(failureText('outlook-mail-unavailable', { ...outlook, run: true })).toBe(
      failureText('outlook-mail-unavailable', outlook),
    );
  });

  it('gives an unknown code the general text', () => {
    expect(failureWhat('no-such-code')).toBe(GENERAL_FAILURE_WHAT);
    expect(failureReason('no-such-code')).toBeNull();
    expect(failureText('no-such-code', outlook)).toBe(
      `Importing Outlook Mail stopped: ${GENERAL_FAILURE_WHAT}. Brief tries again at the next check.`,
    );
  });

  it('keeps the reasons that the status line gave before', () => {
    expect(failureReason('source-check-failed')).toBe('the last check did not finish');
    expect(failureReason('outlook-mail-unavailable')).toBe('Brief could not reach this source');
    expect(failureReason('outlook-mail-credential-rejected')).toBe('sign in again to continue');
    expect(failureReason('google-drive-permission-denied')).toBe('Brief does not have access to this source');
    expect(failureReason('google-drive-api-disabled')).toBe('this service is turned off for Brief’s Google project');
    expect(failureReason('notestore-reimport-required')).toBe('the source changed; reimport to continue');
    expect(failureReason('google-calendar-invalid-response')).toBe('the service sent a response Brief could not use');
    // An item code gives its part text.
    expect(failureReason('gmail-message-unavailable')).toBe(failureWhat('gmail-message-unavailable'));
  });

  it('puts no code into any text', () => {
    const texts = CODES.flatMap((code) => [
      failureText(code, { provider: 'Google', source: 'Gmail' }),
      failureReason(code) ?? '',
    ]);
    for (const text of texts) {
      for (const code of HYPHENATED) expect(text).not.toContain(code);
      expect(text).not.toMatch(/\bE(ACCES|PERM)\b/);
    }
  });

  it('names the set-aside items by the nouns of the source', () => {
    expect(setAsideFragment({ thread: 2 }, 'outlook-mail')).toBe('2 conversations set aside');
    expect(setAsideFragment({ message: 1 }, 'gmail')).toBe('1 message set aside');
    expect(setAsideFragment({ chat: 3 }, 'whatsapp')).toBe('3 chats set aside');
    expect(setAsideFragment({ conversation: 1 }, 'slack')).toBe('1 conversation set aside');
    expect(setAsideFragment({ drive: 2 }, 'google-drive')).toBe('2 shared drives set aside');
    expect(setAsideFragment({ event: 1, series: 2, calendar: 1 }, 'google-calendar')).toBe(
      '3 events and 1 calendar set aside',
    );
    expect(setAsideFragment({ thread: 2, message: 1, folder: 1 }, 'outlook-mail')).toBe(
      '1 message, 2 conversations and 1 folder set aside',
    );
    expect(setAsideFragment({ file: 1, folder: 2 }, 'obsidian')).toBe('1 file and 2 folders set aside');
    expect(setAsideFragment({ note: 2, contact: 1, attachment: 3 }, 'apple-notes')).toBe(
      '1 contact, 2 notes and 3 attachments set aside',
    );
    expect(setAsideFragment({}, 'gmail')).toBe('');
    expect(setAsideFragment({ message: 0 }, 'gmail')).toBe('');
  });

  it('names the provider of each source', () => {
    expect(failureProviderName('gmail')).toBe('Google');
    expect(failureProviderName('outlook-mail')).toBe('Microsoft');
    expect(failureProviderName('apple-contacts')).toBe('the Apple Account');
    expect(failureProviderName('whatsapp')).toBe('WhatsApp');
    expect(failureProviderName('slack')).toBe('Slack');
  });

  // Value: protects=the set-aside list names each part in the source's own noun (clarify-source-connection-settings
  // D7); fails_when=a kind has no noun, or an Outlook thread is not a conversation; why_new=CSCS 4.4; seam=none
  it("names 1 set-aside part of each kind in the source's own noun", () => {
    expect(setAsideNoun('thread', 'outlook-mail')).toBe('conversation');
    expect(setAsideNoun('series', 'google-calendar')).toBe('event');
    expect(setAsideNoun('drive', 'google-drive')).toBe('shared drive');
    for (const kind of SET_ASIDE_KINDS) expect(setAsideNoun(kind, 'gmail'), kind).toMatch(/^[a-z][a-z ]+$/);
  });
  // Value: protects=the production and dev builds; fails_when=a failure text ends with the word "import", which
  // electron-vite's CommonJS shim reads as an import statement and breaks the main bundle; why_new=the stock-Electron
  // build failed on 2026-12-09 for 1 such text; seam=none
  it('no failure text ends with the word import', () => {
    for (const code of Object.keys(SOURCE_FAILURE_CODES)) {
      const text = failureText(code, { provider: 'Google', source: 'Gmail' });
      expect(text.replace(/[.\s]+$/, ''), code).not.toMatch(/\bimport$/);
      expect(failureWhat(code), code).not.toMatch(/\bimport$/);
    }
  });
});
