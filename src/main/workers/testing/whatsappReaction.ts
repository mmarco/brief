/**
 * Test setup for the WhatsApp reaction writer and worker (add-emoji-reactions-and-picker 6.6, add-browser-session-sources
 * task 17.8): an owned temporary profile with three WhatsApp messages (Ana's direct `ana-1`, Ana's `ana-old` from 400
 * days ago, outside every backfill window, and Ben's `fam-2` in the Family group), and a fake WhatsApp Web page that
 * holds the same messages, counts its calls and keeps the user's own reaction on each. Never a real account.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open, type Db } from '../../../db/index';
import { seedRecord } from '../../../db/rag/testing';
import { acceptReactionRequest, type ReactionRequestRow } from '../../../db/reactions/reactionRequests';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts';
import type { AttachedBrowser, Page } from '../../../shared/node/browser-session/attach';
import type { WhatsappMessageRow } from '../../../connectors/whatsapp/rows';
import type { WhatsappHelperOutcome } from '../../../connectors/whatsapp/send-protocol';
import type { WhatsappReactionContext, WhatsappReactionWork } from '../backfill-protocol';
import { BrowserLeaseDeniedError } from '../browserLeaseClient';
import { runWhatsappReactionWorker, type WhatsappReactionPagePort } from '../whatsappReactionWorker';

export const FIXTURE_NOW = Date.UTC(2026, 8, 20);
export const ME = '14155552699@s.whatsapp.net';
export const ANA_JID = '14155551234@s.whatsapp.net';
export const FAMILY_JID = '120363000000000001@g.us';
const BEN_JID = '14155552672@s.whatsapp.net';
const BINDING = 'reaction-epoch-1';

const ana = { jid: ANA_JID, kind: 'phone' as const, value: '+14155551234', name: 'Ana Silva' };
const ben = { jid: BEN_JID, kind: 'phone' as const, value: '+14155552672', name: 'Ben' };
const me = { jid: ME, kind: 'phone' as const, value: '+14155552699', name: null };

/** How the fake page answers the next write. */
export type PageWrite = 'acknowledge' | 'refuse' | 'lost' | 'unstored';

export interface PageRun {
  run(action: WhatsappReactionWork['action'], requestId: string): ReturnType<typeof runWhatsappReactionWorker>;
  calls: { execute: number; status: number; refresh: number };
}

export interface ReactionProfile {
  dir: string;
  db: Db;
  accountId: string;
  records: { direct: string; old: string; group: string };
  context(): WhatsappReactionContext;
  accept(recordId: string, emoji: string, action?: 'add' | 'remove'): ReactionRequestRow;
  /** The account's leased page; `write` says how the page answers writes, `status` how it answers a status read. */
  page(o?: { write?: PageWrite; status?: WhatsappHelperOutcome['state']; deny?: boolean }): PageRun;
  /** Writes that reached the fake WhatsApp Web. */
  dispatched(): number;
  /** The user's own reactions Brief stores for a record. */
  ownReactions(recordId: string): string[];
  /** WhatsApp Web now shows the user's own reaction on the message (a later read brings it). */
  showOwnReaction(chatJid: string, messageId: string, emoji: string): void;
  close(): void;
}

function messageRow(chatJid: string, msgId: string, ts: number): WhatsappMessageRow {
  const group = chatJid === FAMILY_JID;
  return {
    rowid: 0,
    chat_jid: chatJid,
    chat_kind: group ? 'group' : 'dm',
    chat_name: group ? 'Family' : 'Ana Silva',
    msg_id: msgId,
    sender_jid: group ? BEN_JID : chatJid,
    sender_name: group ? 'Ben' : 'Ana Silva',
    ts: Math.floor(ts / 1000),
    from_me: 0,
    text: 'fixture text',
    quoted_msg_id: null,
    is_forwarded: 0,
    reaction_to_id: null,
    reaction_emoji: null,
    media_type: null,
    media_caption: null,
    filename: null,
    mime_type: null,
    downloadable: 0,
    file_length: null,
    media_unavailable_at: null,
    revoked: 0,
    deleted_for_me: 0,
    deleted_at: null,
    deletion_reason: null,
    payload_purged_at: null,
    edited: 0,
    edited_ts: 0,
    is_poll: 0,
  };
}

export async function reactionProfile(): Promise<ReactionProfile> {
  const dir = mkdtempSync(join(tmpdir(), 'brief-wa-react-'));
  const db = open(join(dir, 'brief.db'));
  const direct = (key: string, ts: number) =>
    seedRecord(db, 'whatsapp', key, {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        Object.assign(p, {
          chatKey: ana.jid,
          nativeKey: JSON.stringify([ana.jid, key]),
          timestamp: ts,
          chat: { kind: 'direct', name: 'Ana Silva', members: [ana] },
          participants: [
            { role: 'sender', self: false, party: ana },
            { role: 'to', self: true, party: me },
          ],
        });
      },
    });
  const t = FIXTURE_NOW;
  const records = {
    direct: direct('ana-1', t - 2 * 86_400_000).id,
    old: direct('ana-old', t - 400 * 86_400_000).id,
    group: seedRecord(db, 'whatsapp', 'fam-2', {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        Object.assign(p, {
          chatKey: FAMILY_JID,
          nativeKey: JSON.stringify([FAMILY_JID, 'fam-2']),
          chat: { kind: 'group', name: 'Family', members: [ana, ben] },
          participants: [
            { role: 'sender', self: false, party: ben },
            { role: 'to', self: true, party: me },
            { role: 'to', self: false, party: ana },
          ],
        });
      },
    }).id,
  };
  const accountId = (
    db.prepare('SELECT account_id FROM source_records WHERE id=?').get(records.direct) as {
      account_id: string;
    }
  ).account_id;
  setSourceEnabled(db, accountId, true);
  db.prepare(
    `INSERT INTO whatsapp_stores(account_id,epoch,own_jid,link_state,created_at,linked_at)
     VALUES(?,?,?,'linked',1,1)`,
  ).run(accountId, BINDING, ME);
  const generation = (): number => getSourceConnection(db, accountId).generation;
  // The fake WhatsApp Web: its messages and the user's own reaction on each.
  const messages = [
    messageRow(ANA_JID, 'ana-1', t - 2 * 86_400_000),
    messageRow(ANA_JID, 'ana-old', t - 400 * 86_400_000),
    messageRow(FAMILY_JID, 'fam-2', t - 86_400_000),
  ];
  const own = new Map<string, string>();
  let dispatched = 0;
  const context = (): WhatsappReactionContext => ({
    accountId,
    accountJid: ME,
    accountGeneration: generation(),
    storeBinding: BINDING,
    storeDir: join(dir, 'store'),
    draftFileRoot: join(dir, 'drafts'),
    region: 'US',
    browser: {
      endpoint: '',
      account: { provider: 'whatsapp', accountKey: 'whatsapp:+14155552699' },
      origins: {
        signIn: 'http://web.whatsapp.localhost:1',
        app: { web: 'http://web.whatsapp.localhost:1' },
        siteDataDomains: [],
      },
    },
  });
  const page: ReactionProfile['page'] = (o = {}) => {
    const calls = { execute: 0, status: 0, refresh: 0 };
    const port: WhatsappReactionPagePort = {
      held: {
        message: (chatJid, msgId) => messages.find((m) => m.chat_jid === chatJid && m.msg_id === msgId),
        reactions: (chatJid) =>
          messages
            .filter((m) => m.chat_jid === chatJid && own.has(m.msg_id))
            .map((m) => ({
              msg_id: `own-${m.msg_id}`,
              reaction_to_id: m.msg_id,
              sender_jid: null,
              from_me: 1,
              emoji: own.get(m.msg_id)!,
              ts: 1,
              rowid: 0,
            })),
        groupMembers: (jid) => (jid === FAMILY_JID ? [ANA_JID, BEN_JID] : []),
        contactName: () => undefined,
      },
      refresh: async () => {
        calls.refresh++;
        return true;
      },
      executeOperation: async (request) => {
        calls.execute++;
        const reaction = request.reaction!;
        if (o.write === 'refuse')
          return {
            operationId: request.operationId,
            state: 'failed-before-dispatch',
            requestDigest: request.requestDigest!,
            reason: 'target-unavailable',
          };
        dispatched++;
        if (reaction.emoji) own.set(reaction.messageId, reaction.emoji);
        else own.delete(reaction.messageId);
        if (o.write === 'lost') throw new Error('page lost after the click');
        return {
          operationId: request.operationId,
          state: 'acknowledged',
          requestDigest: request.requestDigest!,
          nativeId: `${reaction.messageId}:self`,
          envelope: {
            kind: 'reaction',
            accountJid: request.accountJid,
            chatJid: request.targetJid,
            nativeId: `${reaction.messageId}:self`,
            reaction: { targetMessageId: reaction.messageId, emoji: reaction.emoji },
            stored: o.write !== 'unstored',
          },
        };
      },
      operationStatus: async (lookup) => {
        calls.status++;
        return { operationId: lookup.operationId, state: o.status ?? 'uncertain', requestDigest: '0'.repeat(64) };
      },
    };
    const lease = {
      port: {
        async acquire() {
          if (o.deny) throw new BrowserLeaseDeniedError('not-usable');
          return { requestId: 'lease-1', targetId: 'target-1', endpoint: 'ws://127.0.0.1:1/devtools/browser/x' };
        },
        release: () => undefined,
      },
      attach: async () =>
        ({ pageByTarget: async () => ({}) as Page, close: async () => undefined }) as unknown as AttachedBrowser,
    };
    return {
      calls,
      run: (action, requestId) =>
        runWhatsappReactionWorker(db, { action, requestId }, context(), {
          signal: new AbortController().signal,
          lease,
          browserPort: () => port,
        }),
    };
  };
  return {
    dir,
    db,
    accountId,
    records,
    context,
    accept: (recordId, emoji, action = 'add') => {
      const result = acceptReactionRequest(
        db,
        {
          id: randomUUID(),
          source: 'whatsapp',
          account_id: accountId,
          generation: generation(),
          record_id: recordId,
          emoji,
          action,
          authorization_id: randomUUID(),
          request_digest: 'binding-digest',
          created_at: Date.now(),
        },
        { onePerRecord: true },
      );
      if (!('row' in result)) throw new Error('refused');
      return result.row;
    },
    page,
    dispatched: () => dispatched,
    ownReactions: (recordId) =>
      (
        db
          .prepare('SELECT emoji FROM whatsapp_reactions WHERE record_id=? AND is_self=1 ORDER BY ordinal')
          .all(recordId) as Array<{ emoji: string }>
      ).map((r) => r.emoji),
    showOwnReaction: (_chatJid, messageId, emoji) => void own.set(messageId, emoji),
    close: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
