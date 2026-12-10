/**
 * The read checks and the write proof of the 4 Apple sources for the real-account check runner (add-browser-session-
 * sources tasks 12.3, 15.8 and 15.9). Each check runs the source's own iCloud browser client read-only in the Apple
 * Account's page and counts what came back. Numbers and booleans only: no subject, name, address or note title.
 *
 * - `apple-mail`: every imported folder walked to the end of the 90-day window, the messages read with "do not mark as
 *   read", 1 attachment of a read message, the folders' change points and their VANISHED events, and the unread count
 *   before and after (it must not change).
 * - `apple-contacts`: every card, the completeness of the read, the contact groups (counts and field kinds), and a
 *   change-set read after its tokens.
 * - `apple-calendar`: the calendars and the occurrences of 90 days back and 30 days ahead, in 30-day slices.
 * - `apple-notes`: the zone sync to its end, the decoded bodies, and a second sync after the last token (nothing new).
 *
 * The write proof (`apple-mail` with `--write` only): 1 draft saved and read back, 1 message sent to the approved
 * recipient, and 1 reply to it, each through the recipient read-back and the Sent Messages confirmation. Nothing else
 * is written: no flag, no move, no deletion.
 */
import type { Page } from 'playwright-core';
import { systemClock } from '../../../src/shared/node/browser-session/clock';
import { createIcloudMailBrowserClient } from '../../../src/connectors/apple-mail/browser/client';
import { ICLOUD_MAIL_PAGE } from '../../../src/connectors/apple-mail/browser/connector';
import { createIcloudMailBrowserWriter } from '../../../src/connectors/apple-mail/browser/writer';
import { readStoredMessage } from '../../../src/connectors/apple-mail/browser/storedMessage';
import { storedFidelity } from '../../../src/connectors/apple-mail/browser/fidelity';
import { createHash } from 'node:crypto';
import { createIcloudContactsBrowserClient } from '../../../src/connectors/apple-contacts/browser/client';
import { createIcloudSession } from '../../../src/shared/node/browser-session/icloud';
import { createIcloudCalendarBrowserClient } from '../../../src/connectors/apple-calendar/browser/client';
import { createIcloudNotesBrowserClient } from '../../../src/connectors/apple-notes/browser/client';
import { decodeNoteBody } from '../../../src/connectors/apple-notes/notedata';
import type { IcloudMailMeta } from '../../../src/connectors/apple-mail/source-client';
import { SourceItemError } from '../../../src/source/itemErrors';
import type { CheckAccount, SourceRun } from './sources';

const DAY_MS = 86_400_000;
const WINDOW_DAYS = 90;
const READ_SAMPLE = 5;
const SKIPPED = new Set(['junk', 'deleted messages', 'trash', 'notes']);
const SYSTEM = new Set(['inbox', 'sent messages', 'drafts', 'archive']);

/** The reason codes of the Apple connectors (`src/shared/web/sourceFailureCodes.ts`). */
const MAIL_MESSAGE_UNREADABLE = 'apple-mail-message-unreadable';
const MAIL_MESSAGE_MISSING = 'apple-mail-message-missing';
const CARD_UNREADABLE = 'apple-contacts-card-unreadable';
const CARD_MISSING = 'apple-contacts-card-missing';

const folderLabel = (name: string): string =>
  SYSTEM.has(name.toLowerCase()) ? name.toLowerCase().replace(/\s+/g, '_') : 'custom';

export async function readAppleMailCheck(page: Page, account: CheckAccount, run: SourceRun): Promise<void> {
  const client = createIcloudMailBrowserClient(page, {
    origins: run.origins,
    pacer: run.pacer('apple'),
    signal: run.signal,
    account: account.address ?? '',
  });
  const boxes = await run.op('mailboxes', () => client.mailboxes());
  if (!boxes) return;
  const unreadBefore = boxes.reduce((sum, b) => sum + b.unseenCount, 0);
  run.tally.set('mailboxes', boxes.length);
  run.tally.set('unread_before', unreadBefore);
  run.tally.set(
    'messages_in_folders',
    boxes.reduce((sum, b) => sum + b.messageCount, 0),
  );
  const since = run.now() - WINDOW_DAYS * DAY_MS;
  const read: Array<{ folder: string; uid: number; threadId: string; seen: boolean; attach: boolean }> = [];
  const started = run.now();
  for (const box of boxes) {
    if (SKIPPED.has(box.name.toLowerCase())) {
      run.tally.add('folders_skipped');
      continue;
    }
    const label = folderLabel(box.name);
    let before: number | null = null;
    run.tally.set(`walk_${label}_complete`, false);
    for (let pages = 0; pages < 200; pages++) {
      const page = await run.op('list', () => client.list(box, { since, before, limit: ICLOUD_MAIL_PAGE }));
      if (!page) break;
      run.tally.add('list_pages');
      run.tally.add(`messages_${label}`, page.length);
      run.tally.add('messages_listed', page.length);
      for (const item of page) {
        run.tally.date('message', item.receivedAt);
        if (read.length < READ_SAMPLE * 4)
          read.push({
            folder: box.name,
            uid: item.uid,
            threadId: item.threadId,
            seen: (item.flags & 32) !== 0,
            attach: item.hasAttachment,
          });
      }
      if (page.length < ICLOUD_MAIL_PAGE) {
        run.tally.set(`walk_${label}_complete`, true);
        break;
      }
      before = page[page.length - 1]!.receivedAt;
    }
  }
  run.tally.set('walk_ms', run.now() - started);
  // A sample of messages read as the import reads them: thread metadata, header block and body, "do not mark as read".
  let attachmentDone = false;
  for (const item of read.slice(0, READ_SAMPLE * 4)) {
    if (
      run.tally.counts.messages_read !== undefined &&
      Number(run.tally.counts.messages_read) >= READ_SAMPLE &&
      attachmentDone
    )
      break;
    // The import reads each message through its thread: 1 message read for the item rules.
    const metas = await run.op('thread', () => client.thread(item.folder, item.threadId), { item: 'message' });
    if (!metas) continue;
    const meta: IcloudMailMeta | undefined = metas.messages.find((m) => m.uid === item.uid);
    if (!meta) {
      run.tally.add('thread_without_meta');
      run.tally.add(`thread_without_meta_${folderLabel(item.folder)}`);
    }
    // A message of another form in its thread is set aside (apple-mail connector), and its content is not read.
    if (metas.bad.includes(String(item.uid)) || (!meta && metas.bad.includes(null))) {
      run.listed('message', 0, [{ kind: 'message', code: MAIL_MESSAGE_UNREADABLE }]);
      continue;
    }
    const textPart = meta?.parts.find((p) => !p.isAttach && /^text\//.test(p.contentType))?.partId ?? '1';
    // The connector reads a message that its thread read leaves out by its UID (the header block, section 1). When
    // iCloud refuses that read too, the connector sets the message aside as missing.
    const content = await run.op(
      'message',
      async () => {
        try {
          return await client.content(item.folder, item.uid, [textPart]);
        } catch (error) {
          if (!meta && error instanceof SourceItemError && error.code === MAIL_MESSAGE_UNREADABLE)
            throw new SourceItemError(MAIL_MESSAGE_MISSING, 'message', null);
          throw error;
        }
      },
      { item: 'message', counted: true },
    );
    if (content) {
      if (!meta) run.tally.add('thread_without_meta_read_by_uid');
      run.tally.add('messages_read');
      if (content.header.length > 0) run.tally.add('messages_with_headers');
      if ((content.parts[textPart] ?? '').length > 0) run.tally.add('messages_with_body');
    }
    const attachment = meta?.parts.find((p) => p.isAttach);
    if (!attachmentDone && item.seen && attachment) {
      attachmentDone = true;
      const bytes = await run.op('attachment', () => client.partBytes(item.folder, item.uid, attachment.partId));
      if (bytes) run.tally.set('attachment_bytes', bytes.length);
    }
  }
  // Deletion evidence: the change point of each folder now, and its VANISHED events since (none expected in a run).
  for (const box of boxes) {
    if (SKIPPED.has(box.name.toLowerCase())) continue;
    const point = await run.op('change_point', () => client.changePoint(box.name));
    if (!point) continue;
    const since = await run.op('vanished', () => client.vanished(box.name, point));
    if (since && !('expired' in since)) run.tally.add('vanished_since_point', since.uids.length);
    const older = await run.op('vanished_older', () =>
      client.vanished(box.name, {
        modseq: Math.max(1, point.modseq - 5000),
        threadmodseq: Math.max(1, point.threadmodseq - 5000),
      }),
    );
    if (older && !('expired' in older)) run.tally.add('vanished_in_recent_history', older.uids.length);
  }
  const after = await run.op('mailboxes_after', () => client.mailboxes());
  if (after) {
    const unreadAfter = after.reduce((sum, b) => sum + b.unseenCount, 0);
    run.tally.set('unread_after', unreadAfter);
    run.tally.set('unread_unchanged', unreadAfter === unreadBefore);
  }
}

export async function readAppleContactsCheck(page: Page, account: CheckAccount, run: SourceRun): Promise<void> {
  const client = createIcloudContactsBrowserClient(page, {
    origins: run.origins,
    pacer: run.pacer('apple'),
    signal: run.signal,
    account: account.address ?? '',
  });
  // The field kinds of the startup answer's groups, read raw first, so they show also when the client refuses the form.
  const session = createIcloudSession(page, {
    origins: run.origins,
    account: account.address ?? '',
    pacer: run.pacer('apple'),
    signal: run.signal,
    where: 'icloud.contacts',
    assertCall: (method, service, path) => {
      if (service !== 'contacts' || `${method} ${path}` !== 'GET /co/startup')
        throw new Error('icloud-contacts-call-not-allowed');
    },
  });
  const startup = await run.op('group_fields', () =>
    session.call('contacts', { method: 'GET', path: '/co/startup', query: { locale: 'en_US', order: 'last,first' } }),
  );
  if (startup)
    for (const [key, value] of Object.entries(icloudGroupFieldKinds(startup.json))) run.tally.set(key, value);
  const started = run.now();
  const read = await run.op('cards', () => client.cards());
  if (!read) return;
  // Every listed card counts as 1 read; a keyed card of another form and a listed card that iCloud does not give are
  // set aside (apple-contacts connector, review M1).
  const keyedBad = (read.bad ?? []).filter((key) => key !== null).length;
  const missing = read.missing?.length ?? 0;
  run.listed('contact', Math.max(0, read.listed - keyedBad - missing), [
    ...Array.from({ length: keyedBad }, () => ({ kind: 'contact' as const, code: CARD_UNREADABLE })),
    ...Array.from({ length: missing }, () => ({ kind: 'contact' as const, code: CARD_MISSING })),
  ]);
  run.tally.set('cards_ms', run.now() - started);
  run.tally.set('cards', read.cards.length);
  run.tally.set('cards_listed', read.listed);
  run.tally.set('cards_complete', read.cards.length === read.listed);
  run.tally.add('cards_with_email', read.cards.filter((c) => c.emailAddresses.length > 0).length);
  run.tally.add('cards_with_phone', read.cards.filter((c) => c.phoneNumbers.length > 0).length);
  run.tally.add('cards_with_address', read.cards.filter((c) => c.postalAddresses.length > 0).length);
  run.tally.add('cards_with_birthday', read.cards.filter((c) => c.birthday !== null).length);
  // The contact groups as the client read them: counts, and members that are cards of the same read.
  const cardIds = new Set(read.cards.map((c) => c.identifier));
  const groups = read.groups ?? [];
  run.tally.set('groups', groups.length);
  run.tally.set('groups_empty', groups.filter((g) => g.memberIds.length === 0).length);
  run.tally.set(
    'group_members',
    groups.reduce((n, g) => n + g.memberIds.length, 0),
  );
  run.tally.set(
    'group_members_resolved',
    groups.reduce((n, g) => n + g.memberIds.filter((id) => cardIds.has(id)).length, 0),
  );
  // The change set after this read's tokens: nothing removed in between is the expected answer.
  const since = await run.op('changeset', () =>
    client.removedSince({ syncToken: read.syncToken, prefToken: read.prefToken }),
  );
  if (since) {
    run.tally.set('changeset_expired', 'expired' in since);
    if (!('expired' in since)) {
      run.tally.set('changeset_removed', since.removed.length);
      run.tally.set('changeset_removed_groups', since.removedGroups?.length ?? 0);
    }
  }
}

const FIELD_NAME = /^[A-Za-z][A-Za-z0-9_]{0,40}$/;
const kindOf = (value: unknown): string => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);

/**
 * The field kinds of a `co/startup` answer, for the contact groups: its top-level fields (`startup_field_<name>_<type>`),
 * whether it has a group list, how many groups and group members it lists, for each field name of a group how many
 * groups hold it with each value type (`group_field_<name>_<type>`), and the same for the cards that it holds inline
 * (`card_field_<name>_<type>`), where a membership field of a card would show. No value, id or name leaves this
 * function. A field name of another form counts as `other`.
 */
export function icloudGroupFieldKinds(startup: unknown): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {};
  const add = (key: string, n = 1): void => void (out[key] = ((out[key] as number | undefined) ?? 0) + n);
  const isObject = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  const fields = (prefix: string, value: Record<string, unknown>): void => {
    for (const [key, field] of Object.entries(value))
      add(`${prefix}_field_${FIELD_NAME.test(key) ? key : 'other'}_${kindOf(field)}`);
  };
  const groups = isObject(startup) ? startup.groups : undefined;
  out.startup_group_list = Array.isArray(groups);
  if (!isObject(startup)) return out;
  fields('startup', startup);
  if (Array.isArray(startup.contacts)) for (const card of startup.contacts) if (isObject(card)) fields('card', card);
  if (!Array.isArray(groups)) return out;
  out.startup_groups = groups.length;
  out.startup_group_members = 0;
  for (const group of groups) {
    if (!isObject(group)) {
      add('startup_group_not_object');
      continue;
    }
    fields('group', group);
    if (Array.isArray(group.contactIds)) add('startup_group_members', group.contactIds.length);
  }
  return out;
}

export async function readAppleCalendarCheck(page: Page, account: CheckAccount, run: SourceRun): Promise<void> {
  const client = createIcloudCalendarBrowserClient(page, {
    origins: run.origins,
    pacer: run.pacer('apple'),
    signal: run.signal,
    account: account.address ?? '',
  });
  const calendars = await run.op('calendars', () => client.calendars());
  if (!calendars) return;
  run.tally.set('calendars', calendars.length);
  const ids = calendars.map((c) => c.identifier);
  const lower = run.now() - WINDOW_DAYS * DAY_MS;
  const upper = run.now() + 30 * DAY_MS;
  const started = run.now();
  const seen = new Set<string>();
  for (let from = lower; from < upper; from += 30 * DAY_MS) {
    const to = Math.min(from + 30 * DAY_MS, upper);
    const range = await run.op('events', () => client.eventsInRange(from, to, ids));
    if (!range) continue;
    const events = range.events;
    run.tally.add('occurrences_set_aside', range.setAside.length);
    if (
      run.listed(
        'event',
        events.length,
        range.setAside.map((aside) => ({ kind: aside.kind, code: aside.code })),
      )
    )
      break;
    run.tally.add('slices');
    run.tally.add('occurrences', events.length);
    for (const e of events) {
      seen.add(e.eventIdentifier);
      run.tally.date('occurrence', e.startMs);
      if (e.hasRecurrenceRules) run.tally.add('recurring_occurrences');
      if (e.allDay) run.tally.add('all_day_occurrences');
      if (e.attendees.length > 0) run.tally.add('occurrences_with_invitees');
      if (e.notes.length > 0) run.tally.add('occurrences_with_notes');
    }
  }
  run.tally.set('distinct_occurrences', seen.size);
  run.tally.set('events_ms', run.now() - started);
}

export async function readAppleNotesCheck(page: Page, account: CheckAccount, run: SourceRun): Promise<void> {
  const client = createIcloudNotesBrowserClient(page, {
    origins: run.origins,
    pacer: run.pacer('apple'),
    signal: run.signal,
    account: account.address ?? '',
  });
  let token: string | null = null;
  const started = run.now();
  run.tally.set('sync_complete', false);
  for (let pages = 0; pages < 500; pages++) {
    const page = await run.op('changes', () => client.changes(token));
    if (!page) return;
    if ('expired' in page) {
      run.tally.set('sync_expired', true);
      return;
    }
    run.tally.add('sync_pages');
    // A record of another form is set aside as 1 note with its code (apple-notes connector).
    const unreadable = page.changes.flatMap((change) =>
      change.kind === 'unreadable' ? [{ kind: 'note' as const, code: change.code }] : [],
    );
    const notes = page.changes.filter((change) => change.kind === 'note').length;
    if (run.listed('note', notes, unreadable)) return;
    for (const change of page.changes) {
      run.tally.add(`records_${change.kind}`);
      if (change.kind !== 'note') continue;
      if (change.deleted) run.tally.add('notes_recently_deleted');
      if (change.locked) run.tally.add('notes_locked');
      const decoded = change.locked ? null : decodeNoteBody(change.body);
      if (decoded) run.tally.add(`bodies_${decoded.status}`);
      run.tally.date('note', change.modifiedAt);
    }
    token = page.syncToken;
    if (!page.moreComing) {
      run.tally.set('sync_complete', true);
      break;
    }
  }
  run.tally.set('sync_ms', run.now() - started);
  // A second sync after the last token: nothing new is the expected answer.
  const again = await run.op('changes_again', () => client.changes(token));
  if (again && !('expired' in again)) run.tally.set('changes_after_token', again.changes.length);
}

/** The write proof of iCloud Mail: 1 draft, 1 send and 1 reply, to the approved recipient only. */
export async function appleMailWriteProof(
  page: Page,
  account: CheckAccount,
  run: SourceRun,
  plan: { recipient: string; approve(value: string): string },
): Promise<void> {
  const writer = createIcloudMailBrowserWriter(page, {
    origins: run.origins,
    account: account.address ?? '',
    clock: systemClock,
    signal: run.signal,
    confirmTimeoutMs: 120_000,
    sessionState: () => 'connected',
  });
  const subject = `Brief check ${new Date(run.now()).toISOString().replace(/[-:]/g, '').slice(0, 13)}`;
  const to = () => plan.approve(plan.recipient);
  const fields = (body: string, s = subject) => ({
    to: [to()],
    cc: [],
    bcc: [],
    subject: s,
    text: body,
    html: `<p>${body}</p>`,
  });
  const unreadBefore = await run.op('unread_before', () => writer.unread());
  /** Exactly the approved recipient, read back from the stored draft, or nothing is sent. */
  const onlyApproved = async (uid: number): Promise<true> => {
    const held = await writer.draft(uid);
    if (!held) throw new Error('draft-gone');
    if (held.to.length !== 1 || held.to[0] !== to() || held.cc.length > 0 || held.bcc.length > 0)
      throw new Error('draft-recipient-mismatch');
    return true;
  };
  // `BRIEF_CHECK_WRITE_OPS` (all by default): `drafts`; `files` (a draft with 1 invented file, read back from the stored
  // message); `replace` (a new version of that draft); `discard` (the drafts of this run that are still in Drafts move to
  // Deleted Messages); `fidelity` (a formatted draft with the file, checked against the stored message, then sent by
  // `send`); `send`; `reply`. `send-existing` sends the newest test draft that an earlier run left in Drafts.
  const ops = new Set(
    (process.env.BRIEF_CHECK_WRITE_OPS
      ? process.env.BRIEF_CHECK_WRITE_OPS.split(',')
      : ['drafts', 'files', 'replace', 'discard', 'fidelity', 'send', 'reply']
    ).map((v) => v.trim()),
  );
  const from = await run.op('from', () => writer.from());
  if (from !== undefined)
    run.tally.set('from_is_account', from.toLowerCase() === (account.address ?? '').toLowerCase());
  if (ops.has('drafts')) {
    const draft = await run.op('draft_save', () => writer.saveDraft(fields('A draft of the Brief check.')));
    if (draft && (await run.op('draft_read_back', () => onlyApproved(draft.uid))))
      run.tally.set('draft_left_in_drafts', true);
  }
  // An invented test file with every byte value: its stored bytes must be exact.
  const testFile = {
    name: 'brief-check.bin',
    mimeType: 'application/octet-stream',
    bytes: Buffer.from([...Array(256).keys()]),
  };
  const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const fileFacts = { name: testFile.name, size: testFile.bytes.length, sha256: sha(testFile.bytes) };
  /** The drafts that this run saved and that are still to be discarded, by UID. Never another draft. */
  const mine: number[] = [];
  if (ops.has('files')) {
    const part = await run.op('file_upload', () => writer.uploadFile(testFile));
    const saved =
      part &&
      (await run.op('file_draft', () =>
        writer.saveDraft({ ...fields('A draft with a file of the Brief check.'), attachments: [part] }),
      ));
    if (saved) {
      mine.push(saved.uid);
      const raw = await run.op('file_read_back', () => writer.raw(saved.uid));
      run.tally.set('draft_raw_readable', !!raw);
      if (raw) {
        const stored = readStoredMessage(raw);
        run.tally.set('file_count', stored.files.length);
        run.tally.set(
          'file_exact',
          stored.files.length === 1 &&
            stored.files[0]!.sha256 === fileFacts.sha256 &&
            stored.files[0]!.name === fileFacts.name,
        );
        run.tally.set('file_draft_recipient_ok', stored.to.length === 1 && stored.to[0] === to());
      }
      if (ops.has('replace')) {
        const next = await run.op('replace', () =>
          writer.saveDraft(
            { ...fields('A second version of the Brief check draft.'), attachments: [part] },
            { replaces: saved.uid },
          ),
        );
        if (next) {
          mine.push(next.uid);
          const old = await run.op('replace_old_read', () => writer.draft(saved.uid));
          run.tally.set('replace_new_uid', next.uid !== saved.uid);
          run.tally.set('replace_old_gone', old === null);
          const raw2 = await run.op('replace_read_back', () => writer.raw(next.uid));
          if (raw2)
            run.tally.set(
              'replace_file_exact',
              readStoredMessage(raw2).files.some((f) => f.sha256 === fileFacts.sha256),
            );
        }
      }
    }
  }
  if (ops.has('discard'))
    for (const uid of [...mine].reverse()) {
      const result = await run.op('discard', () => writer.discard(uid));
      if (result) run.tally.add(`discard_${result.replace('-', '_')}`);
    }
  let fidelityDraft: { uid: number } | undefined;
  const fidelityHtml =
    '<p>A message of the <strong>Brief</strong> check with <a href="https://example.com/brief-check">a link</a>.</p>' +
    '<ul><li>One</li><li><em>Two</em></li></ul><blockquote><p>A quoted line.</p></blockquote>';
  if (ops.has('fidelity')) {
    const part = await run.op('fidelity_upload', () => writer.uploadFile(testFile));
    fidelityDraft =
      part &&
      (await run.op('fidelity_draft', () =>
        writer.saveDraft({
          ...fields('A message of the Brief check with a link. One Two. A quoted line.'),
          html: fidelityHtml,
          attachments: [part],
        }),
      ));
    if (fidelityDraft) {
      const uid = fidelityDraft.uid;
      const raw = await run.op('fidelity_read_back', () => writer.raw(uid));
      if (raw) {
        const result = storedFidelity({ html: fidelityHtml, files: [fileFacts] }, readStoredMessage(raw));
        run.tally.set('fidelity_stored_draft_ok', result.ok);
        for (const feature of result.failed) run.tally.set(`fidelity_draft_failed_${feature}`, true);
      }
    }
  }
  const reads = createIcloudMailBrowserClient(page, {
    origins: run.origins,
    pacer: run.pacer('apple'),
    signal: run.signal,
    account: account.address ?? '',
  });
  /** The newest test draft of an earlier run: its fixed subject and only the approved recipient. */
  const existing = async (): Promise<{ uid: number }> => {
    const drafts = (await reads.mailboxes()).find((b) => b.name === 'Drafts');
    if (!drafts) throw new Error('no-drafts-folder');
    for (const item of await reads.list(drafts, { since: run.now() - 2 * DAY_MS, before: null, limit: 20 })) {
      const held = await writer.draft(item.uid);
      if (held && /^Brief check \d{8}T\d{4}$/.test(held.subject) && held.to.length === 1 && held.to[0] === to())
        return { uid: item.uid };
    }
    throw new Error('no-test-draft');
  };
  const toSend = ops.has('send-existing')
    ? await run.op('send_draft', existing)
    : ops.has('send')
      ? (fidelityDraft ?? (await run.op('send_draft', () => writer.saveDraft(fields('A message of the Brief check.')))))
      : undefined;
  let sentUid: number | null = null;
  if (toSend && (await run.op('send_recipients', () => onlyApproved(toSend.uid)))) {
    const sent = await run.op('send', () => writer.send(toSend.uid, { to: [to()], cc: [], bcc: [] }));
    const last = writer.lastWrite();
    if (last) {
      run.tally.set('send_call_status', last.status);
      if (last.code) run.tally.set(`send_call_code_${last.code.toLowerCase()}`, true);
    }
    if (sent) {
      run.tally.add('writes_dispatched', sent.outcome.kind === 'not-sent' ? 0 : 1);
      run.tally.set('send_outcome_confirmed', sent.outcome.kind === 'sent-confirmed');
      sentUid = sent.sentUid;
    }
    // The sent copy as Sent Messages stores it: the same fidelity check.
    if (sentUid !== null && toSend === fidelityDraft) {
      const uid = sentUid;
      const raw = await run.op('fidelity_sent_read', () => reads.rawMessage('Sent Messages', uid));
      if (raw) {
        const result = storedFidelity({ html: fidelityHtml, files: [fileFacts] }, readStoredMessage(raw));
        run.tally.set('fidelity_sent_ok', result.ok);
        for (const feature of result.failed) run.tally.set(`fidelity_sent_failed_${feature}`, true);
      }
    }
  }
  if (sentUid !== null && ops.has('reply')) {
    const uid = sentUid;
    const reply = await run.op('reply_draft', () =>
      writer.saveDraft(fields('A reply of the Brief check.', `Re: ${subject}`), {
        reply: { folder: 'Sent Messages', uid, messageId: null },
      }),
    );
    if (reply && (await run.op('reply_recipients', () => onlyApproved(reply.uid)))) {
      const raw = await run.op('reply_read_back', () => writer.raw(reply.uid));
      if (raw) run.tally.set('reply_in_reply_to_set', readStoredMessage(raw).inReplyTo !== null);
      const replied = await run.op('reply', () => writer.send(reply.uid, { to: [to()], cc: [], bcc: [] }));
      if (replied) {
        run.tally.add('writes_dispatched', replied.outcome.kind === 'not-sent' ? 0 : 1);
        run.tally.set('reply_outcome_confirmed', replied.outcome.kind === 'sent-confirmed');
      }
    }
  }
  const unreadAfter = await run.op('unread_after', () => writer.unread());
  if (unreadBefore !== undefined) run.tally.set('inbox_unread_before', unreadBefore);
  if (unreadAfter !== undefined) run.tally.set('inbox_unread_after', unreadAfter);
  if (unreadBefore !== undefined && unreadAfter !== undefined)
    run.tally.set('inbox_unread_not_lower', unreadAfter >= unreadBefore);
}
