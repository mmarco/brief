/**
 * The write-only gog client (add-gmail-compose D1): Gmail drafts, and sending a
 * draft by id. Its one read outside the drafts is `readSentMessage`, the send
 * check's read of the message an accepted send returned, on a separate runner
 * confined to `gmail raw` under `--readonly --gmail-no-send`
 * (confirm-gmail-send-by-direct-read). Nothing else.
 *
 * It holds its own `GogRunner` whose flags are WRITER_FLAGS: `--json
 * --no-input --enable-commands-exact=<GOG_WRITER_COMMANDS>`. That exact-command
 * list is what confines the helper to `gmail drafts …`; it shares no command
 * with the read client's `GOG_ENABLED_COMMANDS`, and the read client keeps its
 * `--readonly --gmail-no-send` flags byte-for-byte. Main builds one writer per
 * Gmail account, only for a user action.
 *
 * Rules every call keeps (D2, D6):
 *   • the message body goes through `--body-file -` (a forward's text through
 *     `--note-file -`) and the child's stdin, never argv; recipients, the
 *     subject and attachment paths are argv
 *     (`gstack-shortcut(dec-gmail-compose-headers-argv)`);
 *   • every argv value is passed as `--flag=value`, because gog's parser reads
 *     a separate value that starts with `-` as a flag and refuses it;
 *   • every call runs with `noRetry: true`: retries are the compose service's.
 *     Send, create, reply and forward are not safe to repeat, so they also
 *     never re-run after a 401 (`reinvokeOnUnauthorized: false`); a send is
 *     never repeated automatically;
 *   • a blank subject or body, and an attachment path gog cannot carry, are
 *     refused before anything is spawned (`GmailDraftInputError`).
 *
 * gog v0.40.0 facts (task 1.1, `--help` and `--dry-run`):
 *   • `drafts reply` quotes the original by default (only `--no-quote`
 *     exists). Its `--to`/`--cc`/`--bcc` ADD or move recipients (one address
 *     per flag, never split on commas) over the ones gog derives from the
 *     original (its sender), and `--subject` overrides gog's. Reply all is
 *     not a gog command here: Brief computes the recipients.
 *   • `drafts forward` has no `--subject` and no `--attach`: gog sets the
 *     subject, carries the original's attachments unless `--skip-attachments`,
 *     and takes `--to`/`--cc`/`--bcc` as comma lists. Its note may be blank.
 *   • `drafts create` and `update` require a non-blank `--subject` and body,
 *     take comma-list recipients, and split `--attach` on commas unless
 *     escaped as `\,`. `update` keeps To when `--to` is omitted.
 *   • `drafts delete` needs `--force` under `--no-input`.
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GmailApiError, GmailNotFoundError, GogRunner, type GogRunnerOptions } from './gog-process.js';
import { headerValue, parseAddressList, type GmailMessage } from './message.js';
import { charsetOf, decodeBase64Url, type GmailPart } from './mime.js';

export const GOG_WRITER_COMMANDS = [
  'gmail.drafts.create',
  'gmail.drafts.update',
  'gmail.drafts.reply',
  'gmail.drafts.forward',
  'gmail.drafts.get',
  'gmail.drafts.list',
  'gmail.drafts.send',
  'gmail.drafts.delete',
] as const;

export const WRITER_FLAGS: readonly string[] = [
  '--json',
  '--no-input',
  `--enable-commands-exact=${GOG_WRITER_COMMANDS.join(',')}`,
];

/**
 * The send check's one read (confirm-gmail-send-by-direct-read): a separate runner confined to `gmail raw` under the
 * read client's `--readonly --gmail-no-send`, so the draft allowlist above stays draft-only.
 */
export const GOG_SENT_READ_COMMANDS = ['gmail.raw'] as const;
export const SENT_READ_FLAGS: readonly string[] = [
  '--json',
  '--no-input',
  '--readonly',
  '--gmail-no-send',
  `--enable-commands-exact=${GOG_SENT_READ_COMMANDS.join(',')}`,
];

/** What the send check reads of one sent message: its id, its labels and its RFC Message-ID. Nothing else. */
export interface GmailSentMessageRead {
  id: string;
  labelIds: string[];
  messageIdHeader: string | null;
}

/** A Gmail API message id as gog takes it: never empty, never read as a flag, never a path. */
const SENT_MESSAGE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,254}$/;

export interface GmailDraftFields {
  to: readonly string[];
  cc: readonly string[];
  bcc: readonly string[];
  subject: string;
  body: string;
  html?: string;
  text?: string;
  /**
   * updateDraft only: pass `--quote`. Every reply update sets it, since an
   * update without it drops the reply's quote (probe 2026-10-16).
   */
  quote?: boolean;
  /** undefined keeps the draft's attachments; [] clears them; otherwise replaces the set. */
  attachPaths?: readonly string[];
}
export interface GmailDraftRef {
  draftId: string;
  messageId: string;
  threadId: string;
}
export interface GmailDraftAttachment {
  attachmentId: string;
  filename: string;
  /** Validated MIME type carried by Gmail's actual message part. */
  mimeType: string;
  size: number;
}
export interface GmailDraft extends GmailDraftRef {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyText: string;
  bodyHtml: string;
  bodyHtmlOnly: boolean;
  attachments: GmailDraftAttachment[];
  from: string;
  inReplyTo: string | null;
  references: string[];
  /** The draft message's RFC Message-ID header, when Gmail holds one; drafts.send keeps it on the sent message. */
  messageIdHeader: string | null;
}
/** No `beforeSpawn`: compose writes never wait on the read hold (D10). */
export type GogGmailWriterOptions = Omit<GogRunnerOptions, 'flags' | 'beforeSpawn'>;

/** Why a draft write was refused before gog ran; each is also a `ComposeErrorCode`. */
export type GmailDraftInputCode = 'subject-required' | 'body-required' | 'attachments-invalid';

/** A draft write refused before anything was spawned. The message names the code only, never a field's value. */
export class GmailDraftInputError extends Error {
  readonly code: GmailDraftInputCode;
  constructor(code: GmailDraftInputCode) {
    super(`Gmail draft refused: ${code}`);
    this.name = 'GmailDraftInputError';
    this.code = code;
  }
}

/** Depth guard for a draft's part tree, as in mime.ts. */
const MAX_DEPTH = 20;

export class GogGmailWriter {
  private readonly runner: GogRunner;
  /** The send check's read-only runner; like the draft runner it has no `beforeSpawn` (D10). */
  private readonly sentReader: GogRunner;

  constructor(opts: GogGmailWriterOptions) {
    this.runner = new GogRunner({ ...opts, flags: WRITER_FLAGS });
    this.sentReader = new GogRunner({ ...opts, flags: SENT_READ_FLAGS });
  }

  /**
   * `gmail raw <id> --format metadata` under SENT_READ_FLAGS: the labels and headers of the one message an accepted
   * `drafts send` returned, or `'gone'` when Gmail does not have it. A pure read, spawned once (no re-run after a
   * 401): a send check that gets no answer tries again at its next scheduled check, never inside this one.
   */
  async readSentMessage(messageId: string): Promise<GmailSentMessageRead | 'gone'> {
    if (!SENT_MESSAGE_ID_RE.test(messageId)) throw new Error('gmail-message-id-invalid');
    const what = 'messages.get sent';
    let json: unknown;
    try {
      json = await this.sentReader.run(['gmail', 'raw', messageId, '--format', 'metadata'], what, {
        noRetry: true,
        reinvokeOnUnauthorized: false,
      });
    } catch (err) {
      if (err instanceof GmailNotFoundError) return 'gone';
      throw err;
    }
    const id = str(field(json, 'id'));
    if (!id) throw new GmailApiError(200, null, `${what} (unparseable message)`);
    const labels = field(json, 'labelIds');
    return {
      id,
      labelIds: Array.isArray(labels) ? labels.filter((label): label is string => typeof label === 'string') : [],
      messageIdHeader: headerValue(json as GmailMessage, 'Message-ID') || null,
    };
  }

  /**
   * `drafts reply <messageId>` with the composer's fields: gog sets the reply
   * headers and thread and quotes the original; the recipients and subject are
   * the ones Brief computed (Reply and Reply all alike).
   */
  async replyDraft(messageId: string, fields: GmailDraftFields): Promise<GmailDraftRef> {
    const what = 'drafts.reply';
    return this.withBody(fields, async (bodyArgs, stdin) => {
      const args = ['gmail', 'drafts', 'reply', messageId, ...replyArgs(fields, bodyArgs)];
      return draftRefOf(await this.write(args, what, { stdin, once: true }), what);
    });
  }

  /**
   * `drafts forward <messageId>`: the original's body and attachments become
   * the draft's, with the user's text (may be blank) above them. gog chooses
   * the subject; `attachPaths: []` leaves the original's attachments out, and
   * other paths cannot be given here (update the draft afterwards).
   */
  async forwardDraft(messageId: string, fields: GmailDraftFields): Promise<GmailDraftRef> {
    const what = 'drafts.forward';
    const args = ['gmail', 'drafts', 'forward', messageId, ...forwardArgs(fields)];
    return draftRefOf(await this.write(args, what, { stdin: fields.body, once: true }), what);
  }

  async createDraft(fields: GmailDraftFields): Promise<GmailDraftRef> {
    const what = 'drafts.create';
    return this.withBody(fields, async (bodyArgs, stdin) => {
      const args = ['gmail', 'drafts', 'create', ...fieldArgs(fields, bodyArgs, false)];
      return draftRefOf(await this.write(args, what, { stdin, once: true }), what);
    });
  }

  /**
   * Every field is written; `quote: true` keeps a reply's quote. A 404 (sent or
   * deleted elsewhere) throws GmailNotFoundError.
   */
  async updateDraft(draftId: string, fields: GmailDraftFields): Promise<GmailDraftRef> {
    const what = 'drafts.update';
    return this.withBody(fields, async (bodyArgs, stdin) => {
      const args = [
        'gmail',
        'drafts',
        'update',
        draftId,
        ...fieldArgs(fields, bodyArgs),
        ...(fields.quote === true ? ['--quote'] : []),
      ];
      return draftRefOf(await this.write(args, what, { stdin }), what);
    });
  }

  private async withBody<T>(
    fields: GmailDraftFields,
    run: (bodyArgs: string[], stdin: string) => Promise<T>,
  ): Promise<T> {
    if (fields.html === undefined) return run(['--body-file', '-'], fields.body);
    const dir = await mkdtemp(join(tmpdir(), 'brief-gmail-body-'));
    const path = join(dir, 'body.txt');
    try {
      await writeFile(path, fields.text ?? fields.body, { mode: 0o600, flag: 'wx' });
      return await run(['--body-html-file', '-', `--body-file=${path}`], fields.html);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /** The draft as Gmail holds it, or `'gone'` when Gmail no longer has it (sent, or deleted). */
  async getDraft(draftId: string): Promise<GmailDraft | 'gone'> {
    let json: unknown;
    try {
      json = await this.write(['gmail', 'drafts', 'get', draftId], 'drafts.get');
    } catch (err) {
      if (err instanceof GmailNotFoundError) return 'gone';
      throw err;
    }
    return draftOf(json);
  }

  /** The draft whose current message is `messageId`, by listing every draft. */
  async findDraftByMessageId(messageId: string): Promise<string | undefined> {
    const json = await this.write(['gmail', 'drafts', 'list', '--all'], 'drafts.list');
    const drafts = field(json, 'drafts') ?? field(field(json, 'result'), 'drafts');
    if (!Array.isArray(drafts)) return undefined;
    for (const d of drafts) {
      const ids = idsOf(d);
      if (ids.messageId === messageId && ids.draftId) return ids.draftId;
    }
    return undefined;
  }

  /**
   * `drafts send <draftId>`. Runs gog exactly once: a failure whose outcome is
   * unknown is settled by `getDraft` (404 means sent), never by sending again.
   */
  async sendDraft(draftId: string): Promise<{ messageId: string; threadId: string }> {
    const what = 'drafts.send';
    const json = await this.write(['gmail', 'drafts', 'send', draftId], what, { once: true });
    const message = field(json, 'message');
    const messageId = str(field(message, 'id')) ?? str(field(json, 'messageId')) ?? str(field(json, 'id'));
    const threadId = str(field(message, 'threadId')) ?? str(field(json, 'threadId'));
    if (!messageId || !threadId) throw new GmailApiError(200, null, `${what} (unparseable sent message)`);
    return { messageId, threadId };
  }

  /** `drafts delete <draftId> --force`: permanent (Gmail does not move drafts to Trash). */
  async deleteDraft(draftId: string): Promise<void> {
    try {
      await this.write(['gmail', 'drafts', 'delete', draftId, '--force'], 'drafts.delete');
    } catch (err) {
      // gog exited 0 but printed no JSON document: the delete happened.
      if (err instanceof GmailApiError && !(err instanceof GmailNotFoundError) && err.status === 200) return;
      throw err;
    }
  }

  /**
   * The one way the writer runs gog. `once` marks a command that is not safe to
   * repeat: it is spawned exactly once, even after a 401.
   */
  private write(
    commandArgs: readonly string[],
    what: string,
    opts: { stdin?: string; once?: boolean } = {},
  ): Promise<unknown> {
    return this.runner.run(commandArgs, what, {
      noRetry: true,
      ...(opts.stdin === undefined ? {} : { stdin: opts.stdin }),
      ...(opts.once ? { reinvokeOnUnauthorized: false } : {}),
    });
  }
}

const isBlank = (text: string): boolean => text.trim().length === 0;

/** gog refuses a blank subject or body on create, update and reply; refuse it first, with a code. */
function requireSubjectAndBody(fields: GmailDraftFields): void {
  if (isBlank(fields.subject)) throw new GmailDraftInputError('subject-required');
  if (isBlank(fields.body)) throw new GmailDraftInputError('body-required');
}

/**
 * The argv for create and update. Every recipient field is always passed, so
 * an emptied one clears the draft's instead of keeping it (gog keeps To when
 * `--to` is omitted). The body is not here: it goes on stdin. Only update can
 * clear attachments: gog's `drafts create` has no `--clear-attachments` (it
 * exits 2), and a new draft has none to clear.
 */
function fieldArgs(
  fields: GmailDraftFields,
  bodyArgs: string[] = ['--body-file', '-'],
  canClearAttachments = true,
): string[] {
  requireSubjectAndBody(fields);
  const args = [
    `--to=${fields.to.join(',')}`,
    `--cc=${fields.cc.join(',')}`,
    `--bcc=${fields.bcc.join(',')}`,
    `--subject=${fields.subject}`,
    ...bodyArgs,
  ];
  if (fields.attachPaths !== undefined) {
    if (fields.attachPaths.length === 0) {
      if (canClearAttachments) args.push('--clear-attachments');
    } else for (const path of fields.attachPaths) args.push(`--attach=${attachValue(path)}`);
  }
  return args;
}

/**
 * The argv for `drafts reply`: one flag per address and per path, since these
 * flags repeat instead of splitting on commas. A new reply has no attachments,
 * so `[]` and `undefined` both pass none.
 */
function replyArgs(fields: GmailDraftFields, bodyArgs: string[] = ['--body-file', '-']): string[] {
  requireSubjectAndBody(fields);
  return [
    ...fields.to.map((a) => `--to=${a}`),
    ...fields.cc.map((a) => `--cc=${a}`),
    ...fields.bcc.map((a) => `--bcc=${a}`),
    `--subject=${fields.subject}`,
    ...bodyArgs,
    ...(fields.html === undefined ? [] : ['--no-quote']),
    ...(fields.attachPaths ?? []).map((path) => `--attach=${path}`),
  ];
}

/** The argv for `drafts forward`: comma-list recipients and the note on stdin; no subject or paths. */
function forwardArgs(fields: GmailDraftFields): string[] {
  const args = [
    `--to=${fields.to.join(',')}`,
    `--cc=${fields.cc.join(',')}`,
    `--bcc=${fields.bcc.join(',')}`,
    '--note-file',
    '-',
  ];
  if (fields.attachPaths !== undefined) {
    if (fields.attachPaths.length > 0) throw new GmailDraftInputError('attachments-invalid');
    args.push('--skip-attachments');
  }
  return args;
}

/**
 * gog splits each create/update `--attach` value on commas; `\,` keeps one. A
 * path that already holds `\,` has no spelling gog reads back unchanged, so it
 * is refused before anything is spawned (the path stays out of the error).
 */
function attachValue(path: string): string {
  if (path.includes('\\,')) throw new GmailDraftInputError('attachments-invalid');
  return path.replaceAll(',', '\\,');
}

// ─── result parsing ────────────────────────────────────────────────────────
//
// gog's JSON shapes for the draft commands are not yet recorded against a real
// account (task 1.1's probe), so every reader below accepts the Gmail API
// resource at the top level or under `draft`, and gog's flat id fields.

function field(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** The draft resource: under `draft`, or the document itself. */
function draftResource(json: unknown): unknown {
  const draft = field(json, 'draft');
  return draft !== null && typeof draft === 'object' ? draft : json;
}

function idsOf(json: unknown): { draftId?: string; messageId?: string; threadId?: string } {
  const draft = draftResource(json);
  const message = field(draft, 'message');
  const draftId = str(field(draft, 'id')) ?? str(field(draft, 'draftId')) ?? str(field(json, 'draftId'));
  const messageId = str(field(message, 'id')) ?? str(field(draft, 'messageId')) ?? str(field(json, 'messageId'));
  const threadId = str(field(message, 'threadId')) ?? str(field(draft, 'threadId')) ?? str(field(json, 'threadId'));
  return {
    ...(draftId ? { draftId } : {}),
    ...(messageId ? { messageId } : {}),
    ...(threadId ? { threadId } : {}),
  };
}

/**
 * A created or updated draft's ids. No draft id means Brief cannot address the
 * draft again (and covers a gog that exited 0 without reading the body), so it
 * fails rather than returning an empty id.
 */
function draftRefOf(json: unknown, what: string): GmailDraftRef {
  const ids = idsOf(json);
  if (!ids.draftId) throw new GmailApiError(200, null, `${what} (unparseable draft)`);
  return { draftId: ids.draftId, messageId: ids.messageId ?? '', threadId: ids.threadId ?? '' };
}

function draftOf(json: unknown): GmailDraft {
  const ref = draftRefOf(json, 'drafts.get');
  const raw = field(draftResource(json), 'message');
  const message: GmailMessage =
    raw !== null && typeof raw === 'object' ? (raw as GmailMessage) : { id: ref.messageId, threadId: ref.threadId };
  const addresses = (name: string): string[] => parseAddressList(headerValue(message, name)).map((a) => a.email);
  const content = draftContent(message.payload);
  return {
    ...ref,
    to: addresses('To'),
    cc: addresses('Cc'),
    bcc: addresses('Bcc'),
    subject: headerValue(message, 'Subject') ?? '',
    bodyText: content.text ?? '',
    bodyHtml: content.html ?? '',
    bodyHtmlOnly: content.text === undefined && content.hasHtml,
    attachments: content.attachments,
    from: addresses('From')[0] ?? '',
    inReplyTo: headerValue(message, 'In-Reply-To') ?? null,
    references: (headerValue(message, 'References') ?? '').split(/\s+/).filter(Boolean),
    messageIdHeader: headerValue(message, 'Message-ID') || null,
  };
}

/**
 * The draft's first text/plain body, whether it has an HTML body, and its
 * attached files. Unlike `selectBody` (mime.ts), plain text wins: the composer
 * edits text, and an HTML-only draft is flagged instead.
 */
function draftContent(payload: GmailPart | undefined): {
  text: string | undefined;
  html: string | undefined;
  hasHtml: boolean;
  attachments: GmailDraftAttachment[];
} {
  let text: string | undefined;
  let html: string | undefined;
  let hasHtml = false;
  const attachments: GmailDraftAttachment[] = [];
  const visit = (part: GmailPart, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (typeof part.filename === 'string' && part.filename.length > 0) {
      const attachmentId = part.body?.attachmentId;
      // An inline part (a signature image) belongs to the body, not the attachment list (R29).
      if (typeof attachmentId === 'string' && attachmentId.length > 0 && !isInlinePart(part)) {
        const mimeType = part.mimeType?.toLowerCase();
        attachments.push({
          attachmentId,
          filename: part.filename,
          mimeType:
            mimeType && /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/.test(mimeType)
              ? mimeType
              : 'application/octet-stream',
          size: part.body?.size ?? 0,
        });
      }
      return;
    }
    const mime = (part.mimeType ?? '').toLowerCase();
    if (mime === 'text/plain' && text === undefined && typeof part.body?.data === 'string') {
      text = decodeBase64Url(part.body.data, charsetOf(part));
    } else if (mime === 'text/html') {
      hasHtml = true;
      if (html === undefined && typeof part.body?.data === 'string')
        html = decodeBase64Url(part.body.data, charsetOf(part));
    }
    for (const child of part.parts ?? []) visit(child, depth + 1);
  };
  if (payload) visit(payload, 0);
  return { text, html, hasHtml, attachments };
}

/** `Content-Disposition: inline`, or a Content-ID without `Content-Disposition: attachment`. */
function isInlinePart(part: GmailPart): boolean {
  const header = (name: string): string | undefined =>
    part.headers
      ?.find((h) => h.name.toLowerCase() === name)
      ?.value.trim()
      .toLowerCase();
  const disposition = header('content-disposition')?.split(';')[0]?.trim();
  if (disposition === 'inline') return true;
  return disposition !== 'attachment' && (header('content-id') ?? '').length > 0;
}
