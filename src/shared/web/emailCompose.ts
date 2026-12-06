/** Provider-neutral authoring values; main generates provider markup. */
export type MailProvider = 'gmail' | 'apple-mail' | 'outlook-mail';
export type ComposeRevision = number;
export interface ComposeFields {
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  markdown: string;
}

export type ComposeTarget =
  /** `to`: one address per entry, saved as the new draft's first revision (a Contact's reply box, D148). */
  | { kind: 'new'; accountId: string; to?: string[] }
  | { kind: 'reply' | 'reply-all' | 'forward' | 'draft'; recordId: string }
  | { kind: 'resume'; composeId: string };
export type ComposeState =
  | { state: 'local' | 'saving' | 'saved' | 'closed' }
  | { state: 'save-failed'; code: string }
  | { state: 'unsupported'; reasons: string[] }
  | { state: 'conflict' | 'draft-gone' }
  | { state: 'unknown'; operation: 'save' | 'discard' | 'send' }
  | { state: 'undo'; sendsAt: number; attemptId: string; quitting?: true }
  | { state: 'sending' | 'accepted' | 'sent' }
  | { state: 'not-sent'; code: string };
export type ComposeStatus = {
  composeId: string;
  revision: number;
  localSavedRevision: number;
  providerSavedRevision: number | null;
  operationId: string;
  /**
   * Set while an imported provider draft waits for the explicit lossy choice (REV-08, D5): its `unsupported` reasons are
   * import losses, not authored Markdown, and nothing is written to the provider until the user chooses.
   */
  importBlocked?: true;
} & ComposeState;
export interface ComposeAttachment {
  attachmentId: string;
  name: string;
  size: number;
  forwarded: boolean;
}
export interface ComposeAttachmentPick {
  session: ComposeSession;
  refused: number;
  unreadable: number;
}
export interface ComposeAccount {
  accountId: string;
  address: string;
  provider: MailProvider;
}
export interface EnableSendingResult {
  allowed: boolean;
  busy?: true;
  needsAdminApproval?: true;
}
export function enableSendingNotice(result: EnableSendingResult | null, address: string): string | null {
  if (result?.allowed) return null;
  if (result?.busy) return 'Another sign-in is in progress. Try again when it finishes.';
  if (result?.needsAdminApproval) return `An administrator must approve sending for ${address}.`;
  return `Sending is not allowed for ${address}.`;
}
export interface ComposeCloseResult {
  kind: 'closed' | 'unsaved';
  localSavedRevision: number;
  providerSavedRevision: number | null;
}
export interface ComposeDiscardResult {
  kind: 'discarded' | 'conflict' | 'unknown' | 'unavailable';
}
export interface ComposeSession {
  composeId: string;
  accountId: string;
  provider: MailProvider;
  from: string;
  /** The draft's original action, retained when opening it through Resume. */
  kind: 'new' | 'reply' | 'reply-all' | 'forward' | 'draft';
  target: ComposeTarget;
  fields: ComposeFields;
  revision: number;
  localSavedRevision: number;
  providerSavedRevision: number | null;
  capabilities: ComposeCapabilities;
  attachments: ComposeAttachment[];
  status: ComposeStatus;
  reused: boolean;
  /** Set only on the session a lossy draft's separate copy returns, when the original's reply parent is not held once. */
  unthreadedCopy?: true;
  /** The held provider draft record this session edits (kind 'draft' only), which Continue in Gmail/Outlook opens. */
  draftRecordId?: string;
}
/** A thread whose saved reply drafts a reader asks for: the held message ids it already shows (at most 200). */
export interface EmailThreadReplyRef {
  source: MailProvider;
  accountId: string;
  recordIds: string[];
}
/** One saved reply draft of a thread: ids and a time only, never its fields or body. `draftId` resumes it. */
export interface EmailThreadReplyDraft {
  draftId: string;
  kind: 'reply' | 'reply-all' | 'forward';
  parentRecordId: string;
  updatedAt: number;
}
/** What a mail composer's recipient field asks for: 2-256 typed characters, and up to 200 addresses already chosen. */
export interface EmailRecipientQuery {
  query: string;
  exclude: string[];
}
/** One locally held email identity a recipient field can offer. `name` is null when no name is known for it. */
export interface EmailRecipientSuggestion {
  address: string;
  name: string | null;
  contactId: string | null;
  kind: 'person' | 'service';
}
/** A Reply, Reply all or Forward of a held message, before its draft exists. */
export type ComposeReplyTarget = { kind: 'reply' | 'reply-all' | 'forward'; recordId: string };
/**
 * Who a Reply, Reply all or Forward will start with, by the rule its draft uses (edit-email-recipients D4). `names`:
 * display names the held message gives for these To and Cc addresses, keyed by lowercase address.
 */
export interface ComposeReplyPreview {
  to: string;
  cc: string;
  subject: string;
  names: Record<string, string>;
}
export interface ComposeCapabilities {
  newMessage: boolean;
  reply: boolean;
  replyAll: boolean;
  forward: boolean;
  editDraft: boolean;
  unavailableReason: string | null;
}
export const EMAIL_BODY_MAX_CHARACTERS = 1_048_576;
export const EMAIL_HEADER_MAX_CHARACTERS = 10_000;
export const COMPOSE_RESUME_WINDOW_MS = 10 * 60_000;

const ADDRESS = /^[^\s@<>"]+@[^\s@<>".]+(?:\.[^\s@<>".]+)+$/;

const NAMED = /^(?:"[^"]*"\s*|[^<>"]*)<([^<>]*)>$/;

function entriesOf(text: string): string[] {
  const entries: string[] = [];
  let current = '';
  let quoted = false;
  for (const char of text) {
    if (char === '"') quoted = !quoted;
    if (!quoted && (char === ',' || char === ';' || char === '\n' || char === '\r')) {
      entries.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  entries.push(current);
  return entries.map((entry) => entry.trim()).filter((entry) => entry !== '');
}

export function parseAddressList(text: string): { valid: string[]; invalid: string[] } {
  const valid: string[] = [];
  const invalid: string[] = [];
  for (const entry of entriesOf(text)) {
    const address = NAMED.exec(entry)?.[1]?.trim() ?? entry;
    if (ADDRESS.test(address)) valid.push(address);
    else invalid.push(entry);
  }
  return { valid, invalid };
}

/** One entry of a To, Cc or Bcc field: its text as typed, its address and display name, and whether it can be sent. */
export interface RecipientEntry {
  raw: string;
  address: string;
  name: string | null;
  valid: boolean;
}

/** A field's entries in order, with the same splitting and address rule as `parseAddressList`. */
export function recipientEntries(text: string): RecipientEntry[] {
  return entriesOf(text).map((raw) => {
    const named = NAMED.exec(raw);
    const address = named?.[1]?.trim() ?? raw;
    const name = named
      ? raw
          .slice(0, raw.lastIndexOf('<'))
          .trim()
          .replace(/^"(.*)"$/, '$1')
          .trim()
      : '';
    return { raw, address, name: name || null, valid: ADDRESS.test(address) };
  });
}

/** Characters that would split or misparse an unquoted display name. */
const NAME_NEEDS_QUOTES = /[,;<>@()[\]:\\]/;

/**
 * The field text for `entries`: `Name <address>` when a name is known, else the address. A name that would split or
 * misparse is quoted, and its own quotes are dropped. An invalid entry keeps its text, so it stays visible and blocks
 * Send. An open quote is closed at its end, so the next parse reads it as the same one invalid entry and does not read
 * every later entry as quoted. Deleting the quote instead could split it or make it a valid address.
 */
export function formatRecipients(entries: readonly RecipientEntry[]): string {
  return entries
    .map((entry) => {
      if (!entry.valid) return (entry.raw.match(/"/g)?.length ?? 0) % 2 === 1 ? `${entry.raw}"` : entry.raw;
      const name = entry.name?.replaceAll('"', '').trim();
      if (!name) return entry.address;
      return `${NAME_NEEDS_QUOTES.test(name) ? `"${name}"` : name} <${entry.address}>`;
    })
    .join(', ');
}

export function isSendable(fields: ComposeFields): boolean {
  if (!fields.subject.trim() || !fields.markdown.trim()) return false;
  if (fields.markdown.length > EMAIL_BODY_MAX_CHARACTERS) return false;
  if ([fields.to, fields.cc, fields.bcc, fields.subject].some((field) => field.length > EMAIL_HEADER_MAX_CHARACTERS)) {
    return false;
  }
  const recipients = [fields.to, fields.cc, fields.bcc].map(parseAddressList);
  return recipients.every((list) => list.invalid.length === 0) && recipients.some((list) => list.valid.length > 0);
}
