/**
 * Test-only: a Slack account with records written through the real ingestion
 * path and repository, plus helpers to shape payloads. Never imported by
 * production code.
 */
import { open, type Db } from '../index';
import { beginSourceOperation, setSourceEnabled } from '../source/sourceAccounts';
import { readSourceRecords, type SourceRecord } from '../source/sourceRecords';
import { SourceIngestion } from '../../index/sourceIngestion';
import { slackRepository } from '../slack/slack';
import { activateSlack, slackAccountKey, type ActivateSlack, type SlackSourceAccount } from '../slack/slackAccounts';
import { activateAccount } from '../source/sourceRepositoryHelpers';
import {
  markSlackImported,
  markSlackWalkProgress,
  slackConversation,
  upsertSlackCatalog,
  type SlackCatalogInput,
} from '../slack/slackConversations';
import { stmt } from '../statements';
import {
  slackMessageKey,
  type SlackParty,
  type SourceEnvelope,
  type SourceMutation,
  type SourcePayloads,
} from '../../source/contract';

export type SlackPayload = SourcePayloads['slack'];
export const TEAM = 'T0FIXTURE';
export const SELF = 'U0ME';
export const party = (userId: string, name: string | null = null, team = TEAM): SlackParty => ({
  userId,
  value: `slack:${team}:${userId}`,
  name,
  bot: userId.startsWith('B'),
});
/** A second workspace's identity, for equal native ids in two accounts. */
export const SECOND = { team: 'T0SECOND', self: 'U0ME2' } as const;
export const ME = party(SELF);

export function slackTs(seconds: number, micros = 100): string {
  return `${seconds}.${String(micros).padStart(6, '0')}`;
}

export interface MessageSpec {
  conversation: string;
  kind?: 'channel' | 'private' | 'im' | 'mpim';
  name?: string;
  ts: string;
  from: SlackParty;
  to?: SlackParty[];
  body?: string;
  subtype?: string;
  threadTs?: string | null;
  replyCount?: number;
  mentionsSelf?: boolean;
  system?: boolean;
  attachments?: Extract<SlackPayload, { type: 'message' }>['attachments'];
  /** The workspace's identity (default T0FIXTURE / U0ME). */
  identity?: { team: string; self: string };
}
export function slackMessage(s: MessageSpec): SlackPayload {
  const kind = s.kind ?? 'channel';
  const team = s.identity?.team ?? TEAM,
    self = s.identity?.self ?? SELF;
  const me = party(self, null, team);
  const outgoing = s.from.userId === self;
  const dm = kind === 'im' || kind === 'mpim';
  const others = (s.to ?? []).filter((p) => p.userId !== self);
  const participants = outgoing
    ? [
        { role: 'sender' as const, self: true, party: me },
        ...others.map((p) => ({ role: 'to' as const, self: false, party: p })),
      ]
    : [
        { role: 'sender' as const, self: false, party: s.from },
        ...(dm ? [{ role: 'to' as const, self: true, party: me }] : []),
        ...others
          .filter((p) => p.userId !== s.from.userId)
          .map((p) => ({ role: 'to' as const, self: false, party: p })),
      ];
  return {
    source: 'slack',
    type: 'message',
    nativeKey: slackMessageKey(s.conversation, s.ts),
    teamId: team,
    conversationId: s.conversation,
    conversation: { kind, name: s.name ?? s.conversation.toLowerCase(), members: dm ? others : [] },
    ts: s.ts,
    threadTs: s.threadTs ?? null,
    replyCount: s.replyCount ?? 0,
    sender: s.from,
    participants,
    direction: outgoing ? 'outgoing' : 'incoming',
    system: s.system ?? false,
    subtype: s.subtype ?? (s.system ? 'channel_join' : null),
    mentionsSelf: s.mentionsSelf ?? false,
    editedAt: null,
    attachments: s.attachments ?? [],
    reactions: [],
    context: 'work',
    title: null,
    timestamp: Number(s.ts.split('.')[0]) * 1000,
    body: s.body ?? 'hello',
    bodyFormat: 'text',
    bodyStatus: 'ok',
  };
}

/**
 * activateSlack on a profile at any version. A profile before migration 106 still has the Slack helper store binding
 * (`store_id`, `store_epoch`), so the account row is written with those columns, as the earlier activateSlack did.
 */
export function activateSlackAt(db: Db, o: ActivateSlack): SlackSourceAccount & { storeEpoch: string } {
  const legacy = db.prepare("SELECT 1 FROM pragma_table_info('slack_accounts') WHERE name='store_epoch'").get();
  if (!legacy) return activateSlack(db, o);
  return db
    .transaction(() => {
      const key = slackAccountKey(o.teamId, o.userId);
      const { account, connection } = activateAccount(db, 'slack', key, o.teamName, 'slack-cleanup-pending');
      const storeEpoch = `epoch-${account.id}`;
      db.prepare(
        `INSERT INTO slack_accounts(account_id,store_id,store_epoch,team_id,enterprise_id,user_id,team_name,team_url,window_days,created_at)
        VALUES(?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        account.id,
        `store-${account.id}`,
        storeEpoch,
        o.teamId,
        o.enterpriseId,
        o.userId,
        o.teamName,
        o.teamUrl,
        o.windowDays,
        o.now,
      );
      return { id: account.id, key, generation: connection.generation, storeEpoch };
    })
    .immediate();
}

export interface SlackHarness {
  db: Db;
  account: string;
  send(payloads: SlackPayload[]): void;
  record(nativeKey: string): SourceRecord;
}
export function slackHarness(
  catalog: SlackCatalogInput[] = [],
  db: Db = open(':memory:'),
  identity: { team: string; self: string } = { team: TEAM, self: SELF },
): SlackHarness {
  const a = activateSlackAt(db, {
    teamId: identity.team,
    userId: identity.self,
    teamName: 'Fixture Co',
    teamUrl: 'https://fixture.slack.com/',
    enterpriseId: null,
    windowDays: 365,
    now: Date.now(),
  });
  setSourceEnabled(db, a.id, true);
  upsertHistoricalSlackCatalog(db, a.id, catalog, Date.now());
  const op = beginSourceOperation(db, a.id, 'slack-v1');
  const ingest = new SourceIngestion(db, { slack: slackRepository }, { limits: { records: 1000, bytes: 10_000_000 } });
  let sequence = 0;
  return {
    db,
    account: a.id,
    send(payloads) {
      const mutations: SourceMutation[] = payloads.map((payload) => ({ type: 'upsert', payload }));
      ingest.accept(
        {
          contractVersion: 1,
          source: 'slack',
          accountId: a.id,
          streamId: 'slack-v1',
          ingestionOperationId: op.ingestion_operation_id!,
          generation: op.generation,
          batchId: `b${sequence}`,
          sequence,
          checkpoint: sequence,
          type: 'batch',
          terminal: false,
          mutations,
        } as SourceEnvelope,
        'available',
      );
      sequence++;
    },
    record: (key) => readSourceRecords(db, a.id, [key]).get(key)!,
  };
}

export const catalogEntry = (
  id: string,
  kind: SlackCatalogInput['kind'],
  over: Partial<SlackCatalogInput> = {},
): SlackCatalogInput => ({
  conversationId: id,
  kind,
  name: id.toLowerCase(),
  dmUserId: null,
  member: true,
  archived: false,
  starred: false,
  muted: false,
  priority: null,
  memberCount: null,
  sectionId: null,
  sectionName: null,
  lastRead: null,
  latest: null,
  mentionCount: null,
  fromMe: null,
  mentions: null,
  suggestionTs: null,
  ...over,
});

/** Slack's read point and newest message for conversations client.counts reported, as the driver's catalog import leaves them. */
export function applySlackCounts(
  db: Db,
  accountId: string,
  counts: ReadonlyArray<{ conversationId: string; lastRead: string; latest: string; mentionCount: number }>,
  now: number,
): void {
  const update = stmt(
    db,
    'UPDATE slack_conversations SET last_read=?,latest=?,mention_count=?,updated_at=? WHERE account_id=? AND conversation_id=?',
  );
  for (const c of counts)
    update.run(c.lastRead || null, c.latest || null, c.mentionCount, now, accountId, c.conversationId);
}

/** The window start of these helpers' walks: older than every timestamp the tests use. */
export const WINDOW_START = '1000000000.000000';

/**
 * A walk of the conversation and its import, as the driver records them: a walk
 * from the top that read Slack's newest messages (`latest`: the conversation's
 * own by default) through `newest`, down to the window start (`reached`) or
 * only to `oldest`, then Brief's import of it, whose newest message is `imported`.
 */
export function walkedThrough(
  db: Db,
  accountId: string,
  conversationId: string,
  o: {
    imported?: string | null;
    reached?: boolean;
    oldest?: string | null;
    newest?: string | null;
    latest?: string | null;
    now?: number;
  } = {},
): void {
  const now = o.now ?? Date.now();
  const latest = o.latest !== undefined ? o.latest : (slackConversation(db, accountId, conversationId)?.latest ?? null);
  const reached = o.reached ?? true;
  markSlackWalkProgress(
    db,
    accountId,
    conversationId,
    {
      oldest: reached ? WINDOW_START : (o.oldest ?? null),
      newest: o.newest ?? o.imported ?? null,
      latest,
      importSince: WINDOW_START,
    },
    now,
  );
  markSlackImported(db, accountId, conversationId, o.imported ?? null, WINDOW_START, now);
}

/** Historical migration fixtures deliberately use an older schema, which production cannot open. */
export function upsertHistoricalSlackCatalog(
  db: Db,
  accountId: string,
  rows: readonly SlackCatalogInput[],
  now: number,
): void {
  if (db.prepare('SELECT 1 FROM schema_migrations WHERE version=64').get()) {
    upsertSlackCatalog(db, accountId, rows, now);
    return;
  }
  const insert =
    db.prepare(`INSERT INTO slack_conversations(account_id,conversation_id,kind,name,dm_user_id,is_member,is_archived,starred,muted,priority,member_count,section_id,section_name,last_read,latest,mention_count,from_me,mentions,suggestion_ts,selected,selected_by,updated_at)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const row of rows) {
    const dm = row.kind === 'im' || row.kind === 'mpim';
    insert.run(
      accountId,
      row.conversationId,
      row.kind,
      row.name,
      row.dmUserId,
      Number(row.member),
      Number(row.archived),
      Number(row.starred),
      Number(row.muted),
      row.priority,
      row.memberCount,
      row.sectionId,
      row.sectionName,
      row.lastRead,
      row.latest,
      row.mentionCount,
      row.fromMe,
      row.mentions,
      row.suggestionTs,
      Number(dm),
      dm ? 'default' : null,
      now,
    );
  }
}
