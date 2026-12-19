import { teamsCitation } from '../../db/teams/teamsAsk';
/**
 * `get_record`: records whole: sanitized text, participants with roles and
 * typed metadata, through the same reader and entry shape Ask freezes (D45).
 * The tool takes up to GET_RECORD_MAX_IDS ids (broaden-ask-tools) so a model
 * reads every record it needs in one call; `readRecordWhole` is the single
 * read each one goes through.
 */
import { accountInMode } from '../../db/accountMode';
import { contactsOfRecord } from '../../db/contacts/recordContacts';
import { getSourceRecord } from '../../db/source/sourceRecords';
import { readProvenancedRetrievalSource, sourceEligibleSql } from '../../db/source/sourceRetrieval';
import { sourceEntryFromRead } from '../sources';
import { accountLabels } from './search';
import { askCited, citeToken, toolRecord } from './records';
import { isAllDayMetadata } from '../../shared/web/sourceRetrieval';
import { fail, type SentRecord, type ToolDeps, type ToolOutcome } from './types';
import { readAttachmentFacts } from '../../db/source/sourceAttachments';
import { obsidianNoteFacts } from '../../db/obsidian/obsidian';
import { replyThreadKeysOf, slackReplyParent, threadOf } from '../../db/threads';
import { assertNever } from '../../shared/web/assertNever';
import type { DriveReadOutcome } from '../../shared/web/googleDriveRead';
import { readFileEvidence } from '../../db/fileIndex/read';
import { filePageForTool, type SentFile } from './files';

export const GET_RECORD_MAX_IDS = 20;
export const GET_FILE_MAX_PAGES = 5;
export interface GetFileArgs {
  id: string;
  revision: string;
  page?: number | undefined;
  limit?: number | undefined;
}

export const GET_RECORD_DESCRIPTION =
  "For a Teams result, use its exact saved revision ID to read the message text. Read eligible Content records whole by id from search, list_records or a resolved Obsidian link: pass every id you need in one call (ids, up to 20), not one call per record. Sent and filed mail remain readable even when absent from Brief's Inbox; Apple Mail's Mailbox and Outlook Mail's Folder metadata reflect the last committed folder check. Each record comes back with its full sanitized imported text, participants, thread, dates, calendar fields, body status and source-reported attachment descriptors with kind and known availability. A Google Drive record carries its metadata, plus text only from an earlier explicit read while the file is unchanged. Pass read_files: true only when the user asks to read a Drive file or asks about what it says: Brief then fetches each Drive id's current text from Google (Docs and Slides as text, the first tab of a Sheet, plain-text files; other types cannot be read), stores it as that file's evidence and returns it with driveRead (its outcome); the text is sent to this backend. A metadata question, or a file the user did not ask about, is never read. A file Brief no longer holds as current (Deleted at source, or not found) is not fetched again. Previews and online Search matches are never file contents. For an Obsidian note (the user's own writing) it also returns `obsidian`: vault, folder, note date and its source, tags, typed properties and links; a resolved link carries the linked note's record id to read next. The tool never reads image contents or sends attachment bytes or paths. A Slack thread reply names the message it replies to (repliesTo) when that message is imported, and a Slack record in a reply chain carries replyThreadId, for list_records to read the whole chain. Nothing is shortened. A record whose source proved it deleted (a deleted WhatsApp message, a note missing from its vault, mail deleted at the provider) still comes back whole as the last version Brief acquired, labelled sourceStatus Deleted at source with its version: historical evidence, not current source state; a record without sourceStatus is current. An unknown id, a record deleted from Brief or one of an account being deleted is not returned: its id is listed under notFound (in the order given), while the records found are returned in the order given; its text is unavailable, and not-found does not show that the source never held it. Alternatively pass file with the exact id and revision from search; page and limit read at most five adjacent indexed pages. The result includes bounded native text, OCR and visual description with status and a page-specific cite token. Use nextPage for continuation. File and ids are mutually exclusive. This does not fetch bytes or start indexing; read_files remains Drive-only.";

const NOT_FOUND =
  'Record not found: it may have been deleted from Brief (its text is no longer available), or its account is being deleted.';

/** What a Drive read's outcome tells the model (complete-uat-ws05-search-drive D6). */
const DRIVE_READ_NOTES: Record<DriveReadOutcome, string> = {
  complete: 'Read the file’s current text from Google Drive; it was sent to this backend.',
  partial:
    'Read part of the file from Google Drive (a Sheet’s first tab, or text cut at the size bound); it was sent to this backend.',
  unsupported: 'This file type cannot be read as text; only its metadata is available.',
  'too-large': 'The file is too large to read; only its metadata is available.',
  changed: 'The file changed while it was read; nothing was stored. Read it again if the user still needs it.',
  'account-changed': 'The Drive account is not available right now; nothing was read.',
  'not-current': 'Brief does not hold this file as current, so it was not read again; what Brief holds is shown.',
  failed: 'The file could not be read now (offline, sign-in or a Google error); nothing was stored.',
};

/** The tool: each distinct id in order, in one read snapshot; an error only when none is found. */
export async function getRecords(
  deps: ToolDeps,
  args: { ids?: string[] | undefined; read_files?: boolean | null | undefined; file?: GetFileArgs | null | undefined },
  signal?: AbortSignal,
): Promise<ToolOutcome> {
  if (args.file) {
    if (args.ids?.length || args.read_files) return fail('file is mutually exclusive with ids and read_files');
    return deps.db.transaction((): ToolOutcome => {
      const page = args.file!.page ?? 1;
      const limit = args.file!.limit ?? 1;
      if (
        !Number.isSafeInteger(page) ||
        page < 1 ||
        !Number.isSafeInteger(limit) ||
        limit < 1 ||
        limit > GET_FILE_MAX_PAGES
      )
        return fail(`file: page must be positive and limit must be 1–${GET_FILE_MAX_PAGES}`);
      const first = readFileEvidence(deps.db, args.file!.id, args.file!.revision, page);
      if (!first) return fail('File revision or page unavailable');
      const sent: SentFile[] = [];
      const pages = [];
      for (let n = page; n < page + limit && n <= first.pageCount; n++) {
        const evidence = n === page ? first : readFileEvidence(deps.db, first.id, first.revision, n);
        if (!evidence) break;
        const data = filePageForTool(evidence);
        pages.push(data);
        sent.push({ evidence, sentText: JSON.stringify(data) });
      }
      return {
        ok: true,
        sent: [],
        files: sent,
        data: { files: pages, nextPage: page + pages.length <= first.pageCount ? page + pages.length : null },
      };
    })();
  }
  const ids = [...new Set(args.ids ?? [])];
  if (!ids.length || ids.length > GET_RECORD_MAX_IDS) return fail(`ids: pass 1 to ${GET_RECORD_MAX_IDS} record ids`);
  // An explicit read of the Drive ids first (read_files): each commits its file's current text before the snapshot.
  const reads = new Map<string, DriveReadOutcome>();
  if (args.read_files)
    for (const id of ids) {
      const record = getSourceRecord(deps.db, id);
      if (record?.kind !== 'google-drive') continue;
      // A Drive record Brief no longer holds as current is never fetched again; the model is told why.
      if (record.state !== 'live') reads.set(id, 'not-current');
      else reads.set(id, deps.readDriveFile ? (await deps.readDriveFile(id, signal)).outcome : 'failed');
    }
  return deps.db.transaction((): ToolOutcome => {
    const records: Record<string, unknown>[] = [];
    const sent: SentRecord[] = [];
    const notFound: string[] = [];
    for (const id of ids) {
      const one = readRecordWhole(deps, id);
      if (one.ok) {
        const read = reads.get(id);
        records.push(
          read
            ? { ...one.data, driveRead: { outcome: read, from: 'Google Drive', note: DRIVE_READ_NOTES[read] } }
            : one.data,
        );
        sent.push(...one.sent);
      } else notFound.push(id);
    }
    if (!records.length)
      return fail(
        ids.length === 1
          ? NOT_FOUND
          : `None of these records was found: they may have been deleted from Brief (their text is no longer available), or their accounts are being deleted.`,
      );
    return { ok: true, sent, data: { records, ...(notFound.length ? { notFound, notFoundNote: NOT_FOUND } : {}) } };
  })();
}

/** The single whole-record read, also used by list_records' whole pages. */
export function readRecordWhole(deps: ToolDeps, id: string): ToolOutcome {
  const read = readSharedRecordWhole(deps, id.startsWith('teams:') ? teamsCitation(deps.db, id)?.recordId : id);
  if (!read.ok || read.sent.length !== 1) return read;
  // A Teams record goes to Ask under its Teams citation, whichever ID asked for it (unify-teams-shared-surfaces 7.2).
  const cited = askCited(deps.db, read.sent[0]!, read.data as { id: string });
  return cited ? { ...read, sent: [cited.sent], data: cited.data } : fail(NOT_FOUND);
}

function readSharedRecordWhole(deps: ToolDeps, id: string | undefined): ToolOutcome {
  // Callers hold one read transaction: the source revision and its attachment facts are one snapshot.
  const { db } = deps;
  if (id === undefined) return fail(NOT_FOUND);
  const held = db
    .prepare(
      `SELECT r.account_id accountId FROM source_records r JOIN source_connections c ON c.account_id=r.account_id WHERE r.id=? AND ${sourceEligibleSql('r', 'c', 'retrieval')}`,
    )
    .get(id) as { accountId: string } | undefined;
  // A record of an account the mode hides reads as not found (add-account-modes D4).
  const eligible = held && accountInMode(db, held.accountId);
  const record = eligible ? getSourceRecord(db, id) : undefined;
  // A record retained Deleted at source reads its last acquired version, labelled (retain-deleted-source-records).
  const read = record ? readProvenancedRetrievalSource(db, record) : undefined;
  if (!record || !read) return fail(NOT_FOUND);
  const attachmentFacts = readAttachmentFacts(db, read.source, read.recordId);
  const entry = sourceEntryFromRead(read, attachmentFacts);
  // A body the source never gave us: send the preview, labelled as one (never presented as the body).
  const previewOnly = read.source !== 'google-drive' && !read.body.trim() && read.preview.trim().length > 0;
  const text = previewOnly ? read.preview : read.body;
  const sentEntry = { ...entry, bodyMd: text };
  // A preview is not the stored body, so its saved copy records no body format.
  if (previewOnly) delete sentEntry.bodyFormat;
  const label = accountLabels(db, [read.accountId]).get(read.accountId) ?? null;
  // A Slack thread reply names the message it replies to when that parent is imported (add-slack-source).
  const parent =
    read.metadata.source === 'slack' && read.metadata.record === 'message' && read.metadata.threadRole === 'reply'
      ? slackReplyParent(db, read.recordId)
      : null;
  // The reply chain as indexed (migration 059), so the ID it sends always scopes list_records; a Slack record not yet
  // replayed after an upgrade has none until it is.
  const replyThreadKey =
    read.metadata.source === 'slack' ? replyThreadKeysOf(db, [read.recordId]).get(read.recordId) : undefined;
  const parties = contactsOfRecord(db, read.recordId).parties;
  let sourceFacts: { obsidian?: ReturnType<typeof obsidianNoteFacts>; note?: string } = {};
  switch (read.source) {
    case 'obsidian':
      sourceFacts = { obsidian: obsidianNoteFacts(db, read.recordId) };
      break;
    case 'google-drive':
      sourceFacts = {
        note:
          read.bodyStatus === 'not-downloaded'
            ? 'This Google Drive file body was not imported. Only its name and metadata are available; get_record with read_files reads it when the user asks about its contents.'
            : `This text was read from Google Drive at the user’s request${read.bodyStatus === 'partial' ? ' (partial: a Sheet’s first tab, or cut at the size bound)' : ''}, for the file version it is shown with.`,
      };
      break;
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
    case 'imessage':
    case 'whatsapp':
    case 'apple-notes':
    case 'apple-calendar':
    case 'apple-contacts':
    case 'google-calendar':
    case 'google-contacts':
    case 'slack':
    case 'teams':
      break;
    default:
      assertNever(read.source);
  }
  return {
    ok: true,
    sent: [{ entry: sentEntry, sentAs: 'whole', version: read.version }],
    data: {
      ...toolRecord(
        { ...read, allDay: isAllDayMetadata(read.metadata), threadKey: threadOf(read)?.key, replyThreadKey },
        label,
        deps.zone,
      ),
      participants:
        'participants' in read.metadata
          ? read.metadata.participants.map((p, ordinal) => {
              // The party's Contact by the anti-spoof rule, or its holders when it is shared (add-contact-management).
              const known = parties.find((k) => k.ordinal === ordinal);
              return {
                role: p.role,
                name: p.name ?? null,
                value: p.value,
                ...(p.self ? { self: true } : {}),
                ...(known?.shared
                  ? {
                      shared: {
                        label: known.shared.label,
                        holders: known.shared.holders.map((h) => ({ contactId: h.id, name: h.name })),
                      },
                    }
                  : {}),
                ...(!known?.shared && known?.contact?.verified && known.contact.name
                  ? { contact: { contactId: known.contact.id, name: known.contact.name } }
                  : {}),
              };
            })
          : [],
      metadata: entry.metadataLines,
      ...(parent ? { repliesTo: { id: parent, cite: citeToken(parent) } } : {}),
      attachments: attachmentFacts,
      ...sourceFacts,
      ...(previewOnly
        ? { previewOnly: true, note: `The body is ${read.bodyStatus}; only the source's preview is available.` }
        : {}),
      ...(read.bodyStatus !== 'ok' && !previewOnly && read.source !== 'google-drive'
        ? { note: `Body status: ${read.bodyStatus}. The text below is what is available.` }
        : {}),
      text,
    },
  };
}
