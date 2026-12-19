/**
 * The plain text of every failure code (make-source-imports-resilient D11). Main and the renderer read failure text
 * only from here, so no code, class name or provider text reaches a page.
 *
 * 3 templates build a row's text:
 * - account: "<Provider> stopped: <what>. <how to recover>."
 * - source: "Importing <Source> stopped: <what>. Brief tries again at the next check."
 * - item: the fragment "<N> <things> set aside" (`setAsideFragment`), or for 1 code "<Source> is connected. …".
 */
import { SET_ASIDE_KINDS, type SetAsideKind } from './setAsideKinds';
import { SOURCE_DESCRIPTORS, type SourceKind } from './sourceDescriptors';
import { failureCategory, failureScope, isFailureCode } from './sourceFailureCodes';

/** The text parts of 1 code. */
interface CodeCopy {
  /** What happened, in plain words, as the middle of a sentence. */
  what: string;
  /** Account codes: how the user recovers, as a sentence. */
  recover?: string;
  /** Source codes: the sentence after the cause, when Brief does not simply try again. Empty: no sentence. */
  next?: string;
  /**
   * Item codes: true when Brief tries the item again by itself. False for a definitive answer: the item leaves the
   * list, or Brief does not read it again by itself. Every item code sets it (test).
   */
  retried?: boolean;
  /** Item codes that are not retried: the sentence after the cause. Default: ", and Brief does not try it again." */
  instead?: string;
}

/** The text of a failure that has no text of its own. */
export const GENERAL_FAILURE_WHAT = 'something went wrong';

const SLOW_DOWN = 'the service asked Brief to slow down';
const NO_ACCESS = 'Brief does not have access to this source';
const SIGN_IN_AGAIN = 'sign in again to continue';
const NOT_REACHED = 'Brief could not reach this source';
const BAD_ANSWER = 'the service sent a response Brief could not use';
const API_OFF = 'this service is turned off for Brief’s Google project';
const REIMPORT = 'the source changed; reimport to continue';
const REPLACED = 'a newer import or a Disconnect replaced this run';
const START_AGAIN = 'the service asked Brief to read the source again from the start';
const LOST_PLACE = 'the service lost Brief’s place in the list';
const WRONG_ACCOUNT = 'the signed-in account is not the one that Brief imports';
const ALREADY_RUNNING = 'another import of this source was running';
// Not "… of the import": electron-vite's CommonJS shim reads a string that ends in ` import"` before a line break as an
// import statement and breaks the main bundle (found 2026-12-09).
const NOT_SAVED = 'Brief could not save an import page';
const HELPER = 'a part of Brief that reads this source';
const SIGN_IN_ENDED = 'the sign-in ended';
const ACCOUNT_SIGN_IN = 'Sign in again to continue.';

/** Codes whose meaning is their own. */
const BY_CODE: Readonly<Record<string, CodeCopy>> = {
  'source-needs-update': { what: 'Brief could not read the data returned by this source' },
  'source-check-failed': { what: 'the last check did not finish' },
  'disabled-account': { what: 'the account is turned off in Brief' },
  'run-stalled': { what: 'the check stopped making progress and was ended' },
  'stale-record-revision': { what: 'a record changed while Brief saved it' },
  'fixture-cleanup-failed': { what: 'Brief could not remove the data of this source' },
  // Account codes.
  'sign-in-needed': { what: SIGN_IN_ENDED, recover: ACCOUNT_SIGN_IN },
  'needs-update': {
    what: 'its web page changed, and Brief needs an update',
    recover: 'Choose Check again to try now. Nothing that Brief holds is lost.',
  },
  'whatsapp-not-linked': { what: 'this phone is no longer linked', recover: 'Link WhatsApp again to continue.' },
  'slack-invalid-auth': { what: 'Slack ended the sign-in', recover: ACCOUNT_SIGN_IN },
  'slack-session-missing': { what: 'Brief has no saved sign-in for this workspace', recover: ACCOUNT_SIGN_IN },
  'outlook-mail-token-expired': { what: 'the sign-in expired', recover: ACCOUNT_SIGN_IN },
  'outlook-mail-credential-rejected': { what: 'Microsoft did not accept the sign-in', recover: ACCOUNT_SIGN_IN },
  'outlook-mail-token-rejected': { what: 'Microsoft did not accept the sign-in', recover: ACCOUNT_SIGN_IN },
  'microsoft-sign-in-in-progress': { what: 'a sign-in is not finished', recover: 'Finish the sign-in to continue.' },
  'microsoft-consent-required': {
    what: 'Microsoft asks for your consent',
    recover: 'Sign in again and give your consent to continue.',
  },
  'reconnect-needed': { what: SIGN_IN_ENDED, recover: ACCOUNT_SIGN_IN },
  // Google.
  'contacts-snapshot-limit': { what: 'the address book is larger than Brief reads at once' },
  'google-calendar-too-many-calendars': { what: 'this account has more calendars than Brief reads' },
  'google-calendar-calendar-unavailable': { what: 'Google could not give 1 calendar', retried: true },
  'google-calendar-calendar-refused': { what: 'Google refused to give 1 calendar', retried: true },
  'google-calendar-calendar-unreadable': { what: '1 calendar has a form that Brief cannot read', retried: true },
  'google-calendar-event-unreadable': { what: '1 event has a form that Brief cannot read', retried: true },
  'google-calendar-event-unavailable': { what: 'Google could not give 1 event', retried: true },
  'google-calendar-series-unreadable': { what: '1 repeating event has a form that Brief cannot read', retried: true },
  'google-calendar-series-unavailable': { what: 'Google could not give 1 repeating event', retried: true },
  'google-contacts-duplicate-key': { what: 'Google gave the same contact twice' },
  'google-contacts-contact-unreadable': { what: '1 contact has a form that Brief cannot read', retried: true },
  'google-drive-not-found': { what: '1 file is no longer available', retried: false },
  'google-drive-too-large': { what: '1 file is too large for Brief to read', retried: false },
  'google-drive-file-unreadable': { what: '1 file has a form that Brief cannot read', retried: true },
  'google-drive-file-unavailable': { what: 'Google could not give 1 file', retried: true },
  'google-drive-drive-denied': { what: 'Google refused to give 1 shared drive', retried: true },
  'google-drive-drive-unavailable': { what: 'Google could not give 1 shared drive', retried: true },
  'invalid-google-drive-checkpoint': { what: 'Brief could not use its saved place in Drive' },
  'gmail-history-page-limit': { what: 'Gmail had more changes than Brief reads at once' },
  'gmail-message-id-mismatch': { what: 'Gmail gave another message than the one Brief asked for', retried: true },
  'gmail-mime-complexity': { what: '1 message is too complex for Brief to read', retried: true },
  'gmail-missing-internal-date': { what: '1 message has no date', retried: true },
  'gmail-not-initialized': { what: 'the Gmail import has not started yet' },
  'gmail-paused': { what: 'the Gmail import is paused' },
  'gmail-message-unreadable': { what: '1 message has a form that Brief cannot read', retried: true },
  'gmail-message-unavailable': { what: 'Gmail could not give 1 message', retried: true },
  // Apple and the Mac.
  'apple-calendar-read-failed': { what: 'Brief could not read the calendar' },
  'apple-calendar-empty-read': { what: 'iCloud gave an empty calendar that Brief did not expect' },
  'apple-contacts-card-unreadable': { what: '1 contact has a form that Brief cannot read', retried: true },
  'apple-contacts-card-missing': { what: 'iCloud listed 1 contact and did not give it', retried: true },
  'apple-calendar-event-unreadable': { what: '1 event has a form that Brief cannot read', retried: true },
  'apple-calendar-event-unavailable': { what: 'iCloud could not give 1 event', retried: true },
  'icloud-unavailable': { what: 'iCloud did not answer' },
  'icloud-data-protected': {
    what: 'the data is protected by Advanced Data Protection',
    next: 'Brief cannot read it.',
  },
  'icloud-notes-sync-reset-loop': { what: 'iCloud asked Brief to read the notes from the start too many times' },
  'contacts-store-mismatch': { what: WRONG_ACCOUNT },
  'apple-mail-message-unreadable': { what: '1 message has a form that Brief cannot read', retried: true },
  'apple-mail-message-unavailable': { what: 'iCloud could not give 1 message', retried: true },
  'apple-mail-folder-refused': { what: 'iCloud refused to give 1 mail folder', retried: true },
  'apple-mail-message-missing': { what: 'iCloud did not give 1 message that its folder lists', retried: true },
  'apple-mail-folder-unavailable': { what: 'iCloud could not give 1 mail folder', retried: true },
  'apple-mail-part-missing': { what: 'iCloud did not give 1 file of a message', retried: true },
  'apple-notes-note-unreadable': { what: '1 note has a form that Brief cannot read', retried: true },
  'apple-notes-note-unavailable': { what: 'iCloud could not give 1 note', retried: true },
  'imessage-invalid-date': { what: '1 message has a date that Brief cannot read', retried: true },
  'imessage-invalid-row': { what: '1 message has a form that Brief cannot read', retried: true },
  'imessage-out-of-range': { what: '1 message has a value that Brief cannot read', retried: true },
  'imessage-unexpected-order': { what: 'Messages gave the messages in an order that Brief did not expect' },
  'imessage-wrong-chat': { what: '1 message came with another chat', retried: true },
  'imessage-chat-unreadable': { what: '1 chat has a form that Brief cannot read', retried: true },
  'imessage-chat-unavailable': { what: 'Messages could not give 1 chat', retried: true },
  'imessage-unavailable': { what: `${HELPER} stopped answering` },
  'messages-not-set-up': { what: 'Messages is not set up on this Mac' },
  'mail-import-failed': { what: 'the mail import did not finish' },
  'mail-checkpoint-policy-changed': { what: 'the import settings changed, and Brief reads the mail again' },
  'mail-body-envelope-limit': { what: '1 message is too large for Brief to read', retried: false },
  'note-import-failed': { what: 'the notes import did not finish' },
  'contacts-empty-unverified': { what: 'the address book came back empty, and Brief did not trust it' },
  'contacts-payload-mismatch': { what: 'the address book changed while Brief read it' },
  // WhatsApp.
  'whatsapp-unreachable': { what: 'WhatsApp did not answer' },
  'whatsapp-undelete-refused': { what: 'Brief could not bring back a deleted chat' },
  'whatsapp-operation-refused': { what: 'WhatsApp refused a read' },
  'whatsapp-history-unavailable': { what: 'WhatsApp could not give older messages' },
  'whatsapp-media-unavailable': { what: 'WhatsApp could not give 1 file', retried: true },
  'whatsapp-message-unreadable': { what: '1 message has a form that Brief cannot read', retried: true },
  'whatsapp-chat-unreadable': { what: '1 chat did not open', retried: true },
  'whatsapp-chat-unread': {
    what: '1 chat has unread messages',
    retried: false,
    instead: 'Brief reads it after you have read it.',
  },
  'whatsapp-media-read-failed': { what: 'WhatsApp Web could not read 1 file', retried: true },
  'whatsapp-source-without-page': { what: 'the WhatsApp page was not open' },
  'whatsapp-source-without-store': { what: 'Brief could not find its WhatsApp folder' },
  // Slack.
  'slack-rate-paused': { what: SLOW_DOWN },
  'slack-offline': { what: 'Slack did not answer' },
  'slack-not-found': { what: '1 conversation or file is no longer in Slack', retried: false },
  'slack-forbidden': { what: 'Slack refused 1 conversation or file', retried: true },
  'slack-file-gone': { what: '1 file is no longer in Slack', retried: false },
  'slack-file-not-downloadable': { what: 'Slack does not let Brief copy 1 file', retried: false },
  'slack-command-refused': { what: 'Slack refused a read' },
  'slack-session-unreadable': { what: 'macOS secure storage would not open the saved session; sign in again' },
  'slack-message-unreadable': { what: '1 message has a form that Brief cannot read', retried: true },
  'slack-conversation-unreadable': { what: 'Slack gave the same page of 1 conversation again', retried: true },
  'slack-conversation-unavailable': { what: 'Slack could not give 1 conversation', retried: true },
  'slack-file-read-failed': { what: 'Slack could not give 1 file', retried: true },
  // Obsidian.
  'obsidian-permission-needed': { what: NO_ACCESS, next: 'Give Brief access to the vault to continue.' },
  'obsidian-vault-replaced': { what: 'another vault is now in the vault’s folder' },
  'obsidian-vault-unbound': { what: 'Brief lost its link to the vault' },
  'obsidian-account-disabled': { what: 'the vault is turned off in Brief' },
  'obsidian-account-conflict': { what: 'another account of Brief uses this vault' },
  'obsidian-file-unreadable': { what: 'the disk did not let Brief read 1 note', retried: true },
  'obsidian-file-too-large': { what: '1 note is too large for Brief to read', retried: true },
  'obsidian-folder-unreadable': { what: 'the disk did not let Brief list 1 folder', retried: true },
  // Outlook Mail (the texts of commit 6d1d03d9 stay).
  'outlook-mail-unavailable': { what: 'Outlook did not answer' },
  'outlook-mail-conversation-unavailable': { what: 'Outlook could not give 1 conversation', retried: true },
  'outlook-mail-message-unavailable': { what: 'Outlook could not give 1 message', retried: true },
  'outlook-mail-folder-unavailable': { what: 'Outlook could not give the list of 1 folder', retried: true },
  'outlook-mail-message-unreadable': { what: '1 message has a form that Brief cannot read', retried: true },
  'outlook-mail-conversation-unreadable': { what: '1 conversation has a form that Brief cannot read', retried: true },
  'outlook-mail-rate-limited': { what: 'Microsoft asked Brief to slow down' },
  'outlook-mail-invalid-response': {
    what: 'Microsoft could not serve this mailbox (the account may have no Outlook mailbox)',
  },
  'outlook-mail-request-refused': { what: 'Microsoft refused to read this mailbox' },
  'outlook-mail-recovery-exhausted': { what: 'Brief could not confirm some changes in this mailbox' },
  'outlook-mail-unfinished': { what: 'the import did not finish after several tries' },
  'outlook-mail-body-fallback': { what: '1 message has a body that Brief cannot read', retried: true },
  'outlook-mail-missing-received-time': { what: '1 message has no time', retried: true },
  'outlook-mail-not-configured': { what: 'Outlook Mail is not set up in Brief' },
  'invalid-outlook-mail-cursor': { what: 'Brief could not use its saved place in the mailbox' },
  'invalid-outlook-mail-id': { what: 'Outlook gave an id that Brief cannot use' },
  'invalid-outlook-mail-attachment': { what: '1 attachment has a form that Brief cannot read', retried: true },
  'outlook-mail-attachment-http-rejected': { what: 'Outlook refused 1 attachment download', retried: false },
  'outlook-mail-attachment-item-refused': { what: 'Outlook could not give 1 attachment', retried: false },
  'outlook-mail-attachment-shape-changed': {
    what: '1 attachment response has a form that Brief cannot read',
    retried: true,
  },
  'outlook-mail-attachment-missing-bytes': {
    what: 'Outlook did not provide the contents of 1 attachment',
    retried: false,
  },
  'outlook-call-not-allowed': { what: 'Brief refused a read that it does not allow' },
  // Gmail compose: a failure of a draft or a send.
  'draft-gone': { what: 'the draft is no longer there' },
  'rate-limited': { what: SLOW_DOWN },
  'helper-unavailable': { what: NOT_REACHED },
  'send-outcome-unknown': { what: 'Brief does not know whether the message was sent' },
  'attachments-too-large': { what: 'the attachments are too large' },
  'invalid-address': { what: 'an address is not valid' },
  'account-removed': { what: 'the account is no longer in Brief' },
  'subject-required': { what: 'the message has no subject' },
  'body-required': { what: 'the message has no text' },
  'attachments-invalid': { what: 'an attachment cannot be sent' },
};

/** Codes that share a meaning, by the form of the code. The first match wins. */
const BY_PATTERN: ReadonlyArray<readonly [(code: string) => boolean, CodeCopy]> = [
  [(c) => c.endsWith('-rate-limited'), { what: SLOW_DOWN }],
  [
    (c) =>
      c === 'permission-denied' ||
      c === 'permission-required' ||
      c === 'EACCES' ||
      c === 'EPERM' ||
      c === 'contacts-authorization-incomplete' ||
      c.endsWith('-permission-denied') ||
      c.endsWith('-access-denied'),
    { what: NO_ACCESS, next: 'Give Brief access to continue.' },
  ],
  [(c) => c.endsWith('-api-disabled'), { what: API_OFF }],
  [(c) => c.endsWith('-reimport-required'), { what: 'the source changed', next: 'Choose Reimport to continue.' }],
  [(c) => c === 'aborted' || c.startsWith('stale-') || c.endsWith('-cancelled'), { what: REPLACED }],
  [(c) => /-(sync|delta|page)-expired$/.test(c), { what: START_AGAIN }],
  [(c) => /-(bad-page-token|missing-sync-token|missing-start-token)$/.test(c), { what: LOST_PLACE }],
  [(c) => c === 'account-mismatch' || c.endsWith('-account-mismatch'), { what: WRONG_ACCOUNT }],
  [(c) => /-(import|check)-already-running$/.test(c), { what: ALREADY_RUNNING }],
  [(c) => c.endsWith('-uncommitted-delivery'), { what: NOT_SAVED }],
  [(c) => c.endsWith('-repeated-page'), { what: 'the service gave the same page twice' }],
  [(c) => c.endsWith('-recovery-exhausted'), { what: 'Brief could not confirm some changes in this source' }],
  [(c) => c.endsWith('-cleanup-pending'), { what: 'Brief is still removing data of this source' }],
  [(c) => c.endsWith('-helper-missing'), { what: `${HELPER} is missing` }],
  [(c) => c.endsWith('-helper-failed'), { what: `${HELPER} failed` }],
  [(c) => c.endsWith('-helper-stalled'), { what: `${HELPER} stopped answering` }],
  [(c) => c.endsWith('-helper-malformed'), { what: `${HELPER} gave an answer that Brief could not use` }],
  [(c) => c.endsWith('-schema-drift'), { what: 'the app’s saved data has a form that Brief does not know' }],
  [(c) => c.endsWith('-store-missing'), { what: 'Brief could not find the app’s saved data' }],
  [(c) => c.endsWith('-store-unreadable'), { what: 'Brief could not read the app’s saved data' }],
  [(c) => c.endsWith('-store-locked'), { what: 'the app’s saved data was in use' }],
  [(c) => c.endsWith('-unavailable'), { what: NOT_REACHED }],
  [(c) => /-(invalid-response|page-stalled|page-too-large)$/.test(c), { what: BAD_ANSWER }],
];

function copyOf(code: string): CodeCopy | null {
  if (Object.hasOwn(BY_CODE, code)) return BY_CODE[code]!;
  return BY_PATTERN.find(([test]) => test(code))?.[1] ?? null;
}

/** What happened, for `code`, in plain words. An unknown code gives the general text. */
export function failureWhat(code: string): string {
  return copyOf(code)?.what ?? GENERAL_FAILURE_WHAT;
}

/**
 * The status line's reasons before the catalog (SourceFreshness `syncReason`). They stay for the codes that they
 * matched, so a status line reads as before.
 */
function statusReason(code: string): string | null {
  if (copyOf(code)?.what === NO_ACCESS) return NO_ACCESS;
  if (code === 'slack-session-unreadable') return BY_CODE[code]!.what;
  if (code === 'reconnect-required' || code.includes('credential') || code.includes('scope')) return SIGN_IN_AGAIN;
  if (code.endsWith('-rate-limited')) return SLOW_DOWN;
  if (code.endsWith('-reimport-required')) return REIMPORT;
  if (code.endsWith('-unavailable')) return NOT_REACHED;
  if (/-(invalid-response|page-stalled|page-too-large)$/.test(code)) return BAD_ANSWER;
  return null;
}

/**
 * The short reason of a status line ("Waiting to retry: <reason>"), or null for a code with no text. An item code
 * gives its part text.
 */
export function failureReason(code: string): string | null {
  const copy = copyOf(code);
  if (!copy) return null;
  if (failureScope(code) === 'item') return copy.what;
  return statusReason(code) ?? copy.what;
}

/**
 * For an item code: true when Brief tries the item again by itself, false when it does not. Undefined for a code of
 * another scope.
 */
export function failureRetried(code: string): boolean | undefined {
  if (failureScope(code) !== 'item') return undefined;
  return copyOf(code)?.retried;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The row text of a failure. `provider`: "Google", "the Apple Account". `source`: "Gmail", "Apple Notes". `run`: the
 * code is the recorded failure of a run, which stopped. An item code then reads as a stopped import, not as a part
 * that the import set aside (review M6).
 */
export function failureText(code: string, o: { provider: string; source: string; run?: boolean }): string {
  const copy = copyOf(code);
  const what = copy?.what ?? GENERAL_FAILURE_WHAT;
  const known = isFailureCode(code) ? failureScope(code) : copy?.recover ? 'account' : 'source';
  const scope = o.run === true && known === 'item' ? 'source' : known;
  if (scope === 'account') {
    const category = failureCategory(code);
    const recover =
      copy?.recover ?? (category === 'needs-update' ? BY_CODE['needs-update']!.recover! : ACCOUNT_SIGN_IN);
    return `${capital(o.provider)} stopped: ${what}. ${recover}`;
  }
  if (scope === 'item') {
    const later =
      copy?.retried === false
        ? copy.instead !== undefined
          ? `. ${copy.instead}`
          : ', and Brief does not try it again.'
        : ', and Brief tries it again later.';
    return `${o.source} is connected. ${capital(what)}${later}`;
  }
  const next = copy?.next ?? 'Brief tries again at the next check.';
  return `Importing ${o.source} stopped: ${what}.${next ? ` ${next}` : ''}`;
}

/** The name of the provider of each source, as a row names it. */
const PROVIDER_NAMES: Readonly<Record<(typeof SOURCE_DESCRIPTORS)[SourceKind]['brand'], string>> = {
  google: 'Google',
  microsoft: 'Microsoft',
  apple: 'the Apple Account',
  whatsapp: 'WhatsApp',
  slack: 'Slack',
  obsidian: 'Obsidian',
};

export function failureProviderName(source: SourceKind): string {
  return PROVIDER_NAMES[SOURCE_DESCRIPTORS[source].brand];
}

/** The row text of a failure of `source`, with the source's provider and name (`failureText`). */
export function sourceFailureText(code: string, source: SourceKind, o: { run?: boolean } = {}): string {
  return failureText(code, {
    provider: failureProviderName(source),
    source: SOURCE_DESCRIPTORS[source].displayName,
    ...(o.run === true ? { run: true } : {}),
  });
}

type Noun = readonly [one: string, many: string];

/** The noun of each set-aside kind. */
const KIND_NOUNS: Readonly<Record<SetAsideKind, Noun>> = {
  message: ['message', 'messages'],
  thread: ['conversation', 'conversations'],
  event: ['event', 'events'],
  series: ['event', 'events'],
  contact: ['contact', 'contacts'],
  file: ['file', 'files'],
  note: ['note', 'notes'],
  attachment: ['attachment', 'attachments'],
  calendar: ['calendar', 'calendars'],
  drive: ['shared drive', 'shared drives'],
  folder: ['folder', 'folders'],
  conversation: ['conversation', 'conversations'],
  chat: ['chat', 'chats'],
};

/** Where a source names a kind otherwise than KIND_NOUNS. */
const SOURCE_NOUNS: Partial<Record<SourceKind, Partial<Record<SetAsideKind, Noun>>>> = {
  // An Outlook Mail thread is a conversation in Outlook's own words.
  'outlook-mail': { thread: ['conversation', 'conversations'] },
};

/** The noun of 1 set-aside part of `kind`, in the source's own words ("conversation" for an Outlook Mail thread). */
export function setAsideNoun(kind: SetAsideKind, source: SourceKind): string {
  return (SOURCE_NOUNS[source]?.[kind] ?? KIND_NOUNS[kind])[0];
}

/**
 * "2 conversations set aside", "3 events and 1 calendar set aside". Kinds with the same noun (an event and a
 * series) count together. Empty when nothing is set aside.
 */
export function setAsideFragment(counts: Partial<Record<SetAsideKind, number>>, source: SourceKind): string {
  const totals = new Map<string, { noun: Noun; n: number }>();
  for (const kind of SET_ASIDE_KINDS) {
    const n = counts[kind] ?? 0;
    if (n <= 0) continue;
    const noun = SOURCE_NOUNS[source]?.[kind] ?? KIND_NOUNS[kind];
    const entry = totals.get(noun[0]) ?? { noun, n: 0 };
    entry.n += n;
    totals.set(noun[0], entry);
  }
  const parts = [...totals.values()].map(
    ({ noun, n }) => `${n.toLocaleString('en-US')} ${n === 1 ? noun[0] : noun[1]}`,
  );
  if (!parts.length) return '';
  const list = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;
  return `${list} set aside`;
}

/** The phrase of each WhatsApp older-history code that is not a wait for the phone (10.5). */
const HISTORY_PHRASES: Readonly<Record<string, Noun>> = {
  'whatsapp-history-unavailable': ['could not be read', 'could not be read'],
  'whatsapp-chat-unread': ['waits until you read it', 'wait until you read them'],
};

/**
 * The count part of WhatsApp's older-history line for chats that do not wait for the phone: "3 could not be read",
 * "1 waits until you read it". Empty for 0, or for a code with no phrase.
 */
export function historyCountText(code: string, n: number): string {
  const phrase = Object.hasOwn(HISTORY_PHRASES, code) ? HISTORY_PHRASES[code]! : null;
  if (!phrase || n <= 0) return '';
  return `${n.toLocaleString('en-US')} ${n === 1 ? phrase[0] : phrase[1]}`;
}
