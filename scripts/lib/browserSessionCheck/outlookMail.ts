/**
 * The read check of Outlook Mail for the real-account check runner (add-browser-session-sources task 12.3). It runs
 * the Outlook browser client read-only in the account's page and counts what came back. It covers each read that the
 * acquisition uses: the account, the folder tree and the well-known folders, the conversation walk of the inbox, the
 * items of a sample of conversations, the per-message reads (`GetItem`), the attachment metadata and the bytes of 2
 * file attachments, the catch-up read, and the id mapping (Exchange ids to the REST form of held records).
 *
 * The attachment bytes go to a temporary file with mode 0600 in a new temporary folder, are counted, and are removed
 * at once. The check reports counts only.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'playwright-core';
import { createOutlookBrowserClient, toEwsId, toRestId } from '../../../src/connectors/outlook-mail/browser/client';
import type { OwaConversation, OwaConversationItem } from '../../../src/connectors/outlook-mail/source-client';
import type { CheckAccount, SourceRun } from './sources';

/** The reason codes of the owa connector for an entry of another form (`src/shared/web/sourceFailureCodes.ts`). */
const CONVERSATION_UNREADABLE = 'outlook-mail-conversation-unreadable';
const MESSAGE_UNREADABLE = 'outlook-mail-message-unreadable';

/** The most conversation pages that the check walks: 25 conversations each. */
const CONVERSATION_PAGES = 5;
/** The conversations whose items the check reads. */
const ITEM_SAMPLE = 5;
/** The messages that the check reads one by one. */
const MESSAGE_SAMPLE = 2;
/** The file attachments whose bytes the check reads. */
const DOWNLOAD_SAMPLE = 2;

/** A REST id: URL-safe base64. Its Exchange form differs only in `-`/`_` against `/`/`+`. */
const REST_ID = /^[A-Za-z0-9_=-]+$/;

/** Exchange and REST ids map to each other without loss, and REST ids hold no `/` or `+`. */
export function idMappingFacts(restIds: readonly string[]): { rest_form_ids: number; ids_changed_by_mapping: number } {
  let restForm = 0;
  let changed = 0;
  for (const id of restIds) {
    if (REST_ID.test(id) && toRestId(toEwsId(id)) === id) restForm += 1;
    if (toEwsId(id) !== id) changed += 1;
  }
  return { rest_form_ids: restForm, ids_changed_by_mapping: changed };
}

export async function readOutlookMailCheck(page: Page, account: CheckAccount, run: SourceRun): Promise<void> {
  const { tally } = run;
  const client = createOutlookBrowserClient(page, {
    origins: run.origins,
    pacer: run.pacer('microsoft'),
    signal: run.signal,
    account: account.address ?? '',
  });
  const me = await run.op('me', () => client.me());
  if (me) tally.set('me_matches_account', me.mail === account.address);
  const known = await run.op('well_known_folders', () => client.wellKnownFolderIds());
  if (known) tally.add('well_known_folders', Object.keys(known).length);
  const folders = await run.op('folders', () => client.folders());
  if (folders) {
    tally.add('folders', folders.length);
    const ids = new Set(folders.map((f) => f.id));
    tally.set(
      'folders_with_parent_listed',
      folders.filter((f) => f.parentFolderId && ids.has(f.parentFolderId)).length,
    );
    tally.set('well_known_in_tree', Object.values(known ?? {}).filter((id) => ids.has(id)).length);
  }
  const inbox = known?.inbox;
  if (!inbox) return;

  // The conversation walk of the inbox, from the newest.
  const conversations: OwaConversation[] = [];
  tally.set('conversations_complete', false);
  let cursor: string | null = null;
  for (let n = 0; n < CONVERSATION_PAGES; n++) {
    const listing = await run.op('conversations', () => client.conversationPage(inbox, cursor));
    if (!listing) break;
    // A conversation entry of another form is set aside as 1 `thread` (owa connector).
    const stopped = run.listed(
      'thread',
      listing.conversations.length,
      (listing.bad ?? []).map(() => ({ kind: 'thread' as const, code: CONVERSATION_UNREADABLE })),
    );
    if (stopped) break;
    tally.add('conversations_pages');
    conversations.push(...listing.conversations);
    if (listing.next === null) {
      tally.set('conversations_complete', true);
      break;
    }
    cursor = listing.next;
  }
  tally.add('conversations', conversations.length);
  tally.set('conversations_distinct', new Set(conversations.map((c) => c.id)).size);
  tally.set(
    'conversations_newest_first',
    conversations.every((c, i) => i === 0 || c.lastDeliveryMs <= conversations[i - 1]!.lastDeliveryMs),
  );
  for (const c of conversations) tally.date('conversation', c.lastDeliveryMs);
  if (conversations.length === 0) return;

  // The items of a sample of conversations, in every folder.
  const first =
    (await run.op('items', () => client.conversationItems(conversations.slice(0, ITEM_SAMPLE).map((c) => c.id)))) ?? [];
  // The conversations and messages that Outlook refused or gave in another form (make-source-imports-resilient 8.2).
  tally.add('conversations_refused', first.filter((r) => 'error' in r).length);
  // The item guard's second try asks for a refused conversation alone; a second refusal sets it aside (`readEach`).
  const reads: typeof first = [];
  for (const answer of first) {
    if (!('error' in answer)) {
      reads.push(answer);
      continue;
    }
    const again = await run.op(
      'items_again',
      async () => {
        const [alone] = await client.conversationItems([answer.id]);
        if (!alone || 'error' in alone) throw alone?.error ?? answer.error;
        return alone;
      },
      { item: 'thread', counted: true, retry: false },
    );
    if (again) reads.push(again);
  }
  const items = reads.flatMap((r) => ('items' in r ? r.items : []));
  const badMessages = reads.reduce((sum, r) => sum + ('bad' in r ? r.bad.length : 0), 0);
  tally.add('messages_of_another_form', badMessages);
  // A message of another form is set aside as 1 `message` (owa connector).
  run.listed(
    'message',
    items.length,
    Array.from({ length: badMessages }, () => ({ kind: 'message' as const, code: MESSAGE_UNREADABLE })),
  );
  tally.add('messages', items.length);
  tally.add('unread_messages', items.filter((i) => !i.message.isRead).length);
  tally.add('messages_in_inbox', items.filter((i) => i.message.parentFolderId === inbox).length);
  tally.add(
    'attachments',
    items.reduce((sum, i) => sum + i.attachments.length, 0),
  );
  tally.add('messages_with_body', items.filter((i) => i.message.body.content.length > 0).length);
  tally.add('messages_with_headers', items.filter((i) => (i.message.internetMessageHeaders?.length ?? 0) > 0).length);
  for (const i of items) tally.date('message', Date.parse(i.message.receivedDateTime ?? ''));

  // The id mapping: every id that the acquisition stores is in the REST form, and maps back to its Exchange form.
  const ids = [
    ...(folders ?? []).map((f) => f.id),
    ...conversations.map((c) => c.id),
    ...items.flatMap((i) => [i.message.id, ...i.attachments.map((a) => a.id)]),
  ];
  const mapping = idMappingFacts(ids);
  tally.set('ids_checked', ids.length);
  tally.set('rest_form_ids', mapping.rest_form_ids);
  tally.set('ids_changed_by_mapping', mapping.ids_changed_by_mapping);

  // The per-message reads of the verification step: GetItem for the message and for its folder.
  for (const item of items.slice(0, MESSAGE_SAMPLE)) {
    const message = await run.op('message', () => client.message(item.message.id), {
      item: 'message',
      counted: true,
    });
    if (message) {
      tally.add('messages_read');
      if (message.id === item.message.id && message.parentFolderId === item.message.parentFolderId)
        tally.add('message_matches_item');
    }
    const folder = await run.op('message_folder', () => client.messageFolder(item.message.id));
    if (folder !== undefined && folder === item.message.parentFolderId) tally.add('message_folder_matches');
  }

  // The attachment metadata of 1 message and the bytes of 2 file attachments.
  const withFiles = items.find((i) => i.message.hasAttachments);
  if (withFiles) {
    const meta = await run.op('attachments_read', () => client.attachments(withFiles.message.id));
    if (meta) {
      tally.set('attachment_meta', meta.length);
      tally.set('attachment_meta_matches_item', meta.length === withFiles.attachments.length);
    }
  }
  const files = items
    .flatMap((i: OwaConversationItem) => i.attachments.map((a) => ({ messageId: i.message.id, a })))
    .filter(({ a }) => a['@odata.type'] === '#microsoft.graph.fileAttachment')
    .slice(0, DOWNLOAD_SAMPLE);
  if (files.length) {
    const dir = await mkdtemp(join(tmpdir(), 'brief-outlook-check-'));
    try {
      for (const [n, { messageId, a }] of files.entries()) {
        const bytes = await run.op('download', async () => {
          const result = await client.downloadAttachment(messageId, a.id, 'file', join(dir, String(n)), run.signal);
          if (typeof result !== 'number') throw new Error('Unexpected preview for a file attachment');
          return result;
        });
        if (bytes === undefined) continue;
        tally.add('downloads');
        tally.add('download_bytes', bytes);
        if (bytes > 0) tally.add('downloads_not_empty');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  // The catch-up read: from a saved point (here the 3rd conversation), the first page again lists the point and the
  // conversations after it, as the connector's catch-up mode reads them.
  const point = conversations[Math.min(2, conversations.length - 1)]!;
  const again = await run.op('catchup', () => client.conversationPage(inbox, null));
  if (again) {
    let found = false;
    let newer = 0;
    for (const c of again.conversations) {
      if (c.id === point.id) {
        found = true;
        break;
      }
      if (c.lastDeliveryMs >= point.lastDeliveryMs) newer += 1;
    }
    tally.set('catchup_point_found', found);
    tally.set('catchup_newer', newer);
  }
}
