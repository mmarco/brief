/**
 * Test setup for the WhatsApp reaction writer and worker (add-emoji-reactions-and-picker 6.6): an owned temporary
 * profile with three WhatsApp messages that the fixture helper's store also holds (Ana's direct `ana-1`, Ana's
 * `ana-old` from 400 days ago, outside every backfill window, and Ben's `fam-2` in the Family group), the store
 * paired through the spawned fixture helper, and a helper client that counts its calls. Never a real account.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { wacliFixtureOptions } from '../../../../tests/fixtures/helper-spawn';
import { open, type Db } from '../../../db/index';
import { seedRecord } from '../../../db/rag/testing';
import { acceptReactionRequest, type ReactionRequestRow } from '../../../db/reactions/reactionRequests';
import { getSourceConnection, setSourceEnabled } from '../../../db/source/sourceAccounts';
import { FIXTURE_JIDS, FIXTURE_NUMBERS } from '../../../connectors/whatsapp/fixture-core.mjs';
import { WacliClient } from '../../../connectors/whatsapp/wacli-client';
import type { WhatsappReactionContext } from '../backfill-protocol';
import type { WhatsappReactionHelper } from '../whatsappReactionWorker';
import { createWhatsappStoreOwnership } from '../whatsappWorkOwnership';

export const STUB = resolve('seeds/wacli-fixture/wacli-stub.sh');
export const FIXTURE_NOW = String(Date.UTC(2026, 8, 20));
export const ME = `${FIXTURE_NUMBERS.personal}@s.whatsapp.net`;
const BINDING = 'reaction-epoch-1';

const ana = { jid: FIXTURE_JIDS.ana, kind: 'phone' as const, value: '+14155551234', name: 'Ana Silva' };
const ben = { jid: FIXTURE_JIDS.ben, kind: 'phone' as const, value: '+14155552672', name: 'Ben' };
const me = { jid: ME, kind: 'phone' as const, value: `+${FIXTURE_NUMBERS.personal}`, name: null };

export interface ReactionProfile {
  dir: string;
  db: Db;
  accountId: string;
  storeDir: string;
  records: { direct: string; old: string; group: string };
  context(fixtureEnv?: Record<string, string>): WhatsappReactionContext;
  accept(recordId: string, emoji: string, action?: 'add' | 'remove'): ReactionRequestRow;
  helper(fixtureEnv?: Record<string, string>): {
    client: WhatsappReactionHelper;
    calls: { execute: number; status: number };
  };
  /** Dispatches that reached the fixture's WhatsApp (`briefReactions`). */
  dispatched(): number;
  /** The user's own reactions Brief stores for a record. */
  ownReactions(recordId: string): string[];
  /** A later sync brings the user's own reaction row into the helper store. */
  storeOwnReaction(chatJid: string, messageId: string, emoji: string): void;
  close(): void;
}

export async function reactionProfile(): Promise<ReactionProfile> {
  const dir = mkdtempSync(join(tmpdir(), 'brief-wa-react-'));
  const db = open(join(dir, 'brief.db'));
  const storeDir = join(dir, 'store');
  await new WacliClient({
    ...wacliFixtureOptions,
    binaryPath: STUB,
    storeDir,
    fixtureEnv: { WACLI_STUB_NOW: FIXTURE_NOW, WACLI_STUB_QR_MS: '0' },
  }).pair({});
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
  const t = Number(FIXTURE_NOW);
  const records = {
    direct: direct('ana-1', t - 2 * 86_400_000).id,
    old: direct('ana-old', t - 400 * 86_400_000).id,
    group: seedRecord(db, 'whatsapp', 'fam-2', {
      edit: (p) => {
        if (p.source !== 'whatsapp') return;
        Object.assign(p, {
          chatKey: FIXTURE_JIDS.family,
          nativeKey: JSON.stringify([FIXTURE_JIDS.family, 'fam-2']),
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
    `INSERT INTO whatsapp_stores(store_id,account_id,store_epoch,own_jid,link_state,created_at,linked_at)
     VALUES('reaction-store',?,?,?,'linked',1,1)`,
  ).run(accountId, BINDING, ME);
  const generation = (): number => getSourceConnection(db, accountId).generation;
  return {
    dir,
    db,
    accountId,
    storeDir,
    records,
    context: (fixtureEnv = {}) => ({
      accountId,
      accountJid: ME,
      accountGeneration: generation(),
      storeBinding: BINDING,
      storeDir,
      binaryPath: STUB,
      draftFileRoot: join(dir, 'drafts'),
      fixtureEnv: { WACLI_STUB_NOW: FIXTURE_NOW, ...fixtureEnv },
      region: 'US',
    }),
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
    helper: (fixtureEnv = {}) => {
      const real = new WacliClient({
        ...wacliFixtureOptions,
        platform: 'darwin',
        binaryPath: STUB,
        storeDir,
        fixtureEnv: { WACLI_STUB_NOW: FIXTURE_NOW, ...fixtureEnv },
        ownership: createWhatsappStoreOwnership(),
      });
      const calls = { execute: 0, status: 0 };
      return {
        calls,
        client: {
          executeOperation: (request, opts) => {
            calls.execute++;
            return real.executeOperation(request, opts);
          },
          operationStatus: (lookup, opts) => {
            calls.status++;
            return real.operationStatus(lookup, opts);
          },
        },
      };
    },
    dispatched: () =>
      (JSON.parse(readFileSync(join(storeDir, '.fixture-state.json'), 'utf8')) as { briefReactions?: number })
        .briefReactions ?? 0,
    ownReactions: (recordId) =>
      (
        db
          .prepare('SELECT emoji FROM whatsapp_reactions WHERE record_id=? AND is_self=1 ORDER BY ordinal')
          .all(recordId) as Array<{ emoji: string }>
      ).map((r) => r.emoji),
    storeOwnReaction: (chatJid, messageId, emoji) => {
      const store = new Database(join(storeDir, 'wacli.db'));
      try {
        store
          .prepare(
            `INSERT INTO messages(chat_jid,msg_id,sender_jid,sender_name,ts,from_me,reaction_to_id,reaction_emoji)
             VALUES(?,?,?,'me',?,1,?,?)`,
          )
          .run(chatJid, `synced-${randomUUID()}`, ME, Math.floor(Date.now() / 1000), messageId, emoji);
      } finally {
        store.close();
      }
    },
    close: () => {
      db.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}
