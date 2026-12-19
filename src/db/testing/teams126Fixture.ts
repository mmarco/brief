/**
 * Test-only: a profile at schema 126 with every Teams table filled (unify-teams-shared-surfaces task 2.1), for two
 * Microsoft work accounts: OUTLOOK also holds Outlook Mail, TEAMS_ONLY does not. Slack, WhatsApp and iMessage rows sit
 * in each shared table that migration 127 rebuilds. `fillTeams126` checks its own row counts before it returns them.
 */
import type { Db } from '../index';

export const OUTLOOK_KEY = 'work:ana@contoso.test';
export const TEAMS_ONLY_KEY = 'work:bo@fabrikam.test';
export const OUTLOOK_ACCOUNT_ID = 'outlook-account';
export const SLACK_ACCOUNT_ID = 'slack-account';
export const WHATSAPP_ACCOUNT_ID = 'whatsapp-account';
export const IMESSAGE_ACCOUNT_ID = 'imessage-account';
export const PRIORITY_ID = 'priority-1';

/** The Teams message as the connector delivers it, before migration 127 wrapped as `{version: 1, message}`. */
export function teams126Message(
  conversation: string,
  id: string,
  options: { parent?: string | null; body?: string; own?: boolean; mentionsSelf?: boolean; sentAt?: number } = {},
) {
  return {
    id,
    conversation,
    author: options.own ? 'member-me' : 'member-ana',
    body: options.body ?? `Body of ${id}`,
    sentAt: options.sentAt ?? 1_700_000_000_000,
    revision: 1,
    parent: options.parent ?? null,
    deleted: false,
    mentions: [],
    files: [],
    reactions: [],
    ...(options.own !== undefined ? { own: options.own } : {}),
    ...(options.mentionsSelf !== undefined ? { mentionsSelf: options.mentionsSelf } : {}),
  };
}

export interface Teams126Counts {
  accounts: number;
  conversations: number;
  messages: number;
  liveMessages: number;
  deletedMessages: number;
  members: number;
  verifiedEmails: number;
  privateChannels: number;
  checkpoints: number;
  importSettings: number;
  importChoices: number;
  favorites: number;
  stars: number;
  orphanStars: number;
  drafts: number;
  follows: number;
  attention: number;
  attempts: number;
  citations: number;
  priorityAnswers: number;
  priorityCache: number;
}

const COUNT_SQL: Record<keyof Teams126Counts, string> = {
  accounts: `SELECT count(*) FROM (SELECT account_key FROM teams_account_state UNION SELECT account_key FROM teams_conversations
    UNION SELECT account_key FROM teams_checkpoints UNION SELECT account_key FROM teams_attempts UNION SELECT account_key FROM teams_import_settings)`,
  conversations: 'SELECT count(*) FROM teams_conversations',
  messages: 'SELECT count(*) FROM teams_messages',
  liveMessages: 'SELECT count(*) FROM teams_messages WHERE payload IS NOT NULL',
  deletedMessages: 'SELECT count(*) FROM teams_messages WHERE payload IS NULL',
  members: 'SELECT count(*) FROM teams_members',
  verifiedEmails: 'SELECT count(*) FROM teams_verified_emails',
  privateChannels: 'SELECT count(*) FROM teams_private_channels',
  checkpoints: 'SELECT count(*) FROM teams_checkpoints',
  importSettings: 'SELECT count(*) FROM teams_import_settings',
  importChoices: 'SELECT count(*) FROM teams_import_choices',
  favorites: 'SELECT count(*) FROM teams_favorites',
  stars: 'SELECT count(*) FROM teams_stars',
  orphanStars: `SELECT count(*) FROM teams_stars s JOIN teams_messages m USING(account_key,conversation,message) WHERE m.payload IS NULL`,
  drafts: 'SELECT count(*) FROM teams_drafts',
  follows: 'SELECT count(*) FROM teams_thread_follows',
  attention: 'SELECT count(*) FROM teams_conversation_attention',
  attempts: 'SELECT count(*) FROM teams_attempts',
  citations: 'SELECT count(*) FROM teams_citations',
  priorityAnswers: 'SELECT count(*) FROM teams_priority_answers',
  priorityCache: 'SELECT count(*) FROM teams_priority_decision_cache',
};

export const EXPECTED_TEAMS_126_COUNTS: Teams126Counts = {
  accounts: 2,
  conversations: 6,
  messages: 9,
  liveMessages: 7,
  deletedMessages: 2,
  members: 4,
  verifiedEmails: 2,
  privateChannels: 1,
  checkpoints: 2,
  importSettings: 2,
  importChoices: 3,
  favorites: 2,
  stars: 3,
  orphanStars: 1,
  drafts: 3,
  follows: 2,
  attention: 2,
  attempts: 3,
  citations: 7,
  priorityAnswers: 2,
  priorityCache: 1,
};

export function teams126Counts(db: Db): Teams126Counts {
  return Object.fromEntries(
    Object.entries(COUNT_SQL).map(([name, sql]) => [name, db.prepare(sql).pluck().get() as number]),
  ) as unknown as Teams126Counts;
}

/** The rows of other sources in each shared table that migration 127 rebuilds. */
export const SHARED_TABLES = [
  'chat_favorites',
  'chat_drafts',
  'chat_follow_overrides',
  'conversation_star_opt_outs',
  'inbox_conversation_done',
  'message_stars',
] as const;
export function otherSourceRows(db: Db): Record<(typeof SHARED_TABLES)[number], unknown[]> {
  const read = (table: string, order: string) =>
    db.prepare(`SELECT * FROM ${table} WHERE source IS NOT 'teams' ORDER BY ${order}`).all();
  return {
    chat_favorites: read('chat_favorites', 'id'),
    chat_drafts: read('chat_drafts', 'id'),
    chat_follow_overrides: read('chat_follow_overrides', 'account_id,conversation_id,parent_id'),
    conversation_star_opt_outs: read('conversation_star_opt_outs', 'account_id,conversation_id'),
    inbox_conversation_done: read('inbox_conversation_done', 'source,account_key,native_conversation_id'),
    message_stars: read('message_stars', 'record_id'),
  };
}

function save(
  db: Db,
  key: string,
  conversation: string,
  message: ReturnType<typeof teams126Message> | null,
  id: string,
) {
  db.prepare('INSERT INTO teams_messages VALUES(?,?,?,?,?,?,?)').run(
    key,
    conversation,
    id,
    message?.parent ?? null,
    message?.sentAt ?? 1_700_000_000_000,
    1,
    message ? JSON.stringify({ version: 1, message }) : null,
  );
}

/** Fill a schema-126 profile. Throws when a count differs from EXPECTED_TEAMS_126_COUNTS. */
export function fillTeams126(db: Db): Teams126Counts {
  db.transaction(() => {
    for (const [key, address] of [
      [OUTLOOK_KEY, 'ana@contoso.test'],
      [TEAMS_ONLY_KEY, 'bo@fabrikam.test'],
    ] as const) {
      db.prepare(
        "INSERT INTO microsoft_accounts(account_key,address,tenant_id,account_type,created_at,verified_at) VALUES(?,?,'tenant','work',1,1)",
      ).run(key, address);
      db.prepare(
        "INSERT INTO browser_accounts(provider,account_key,state,identity_label,signed_in_at,updated_at) VALUES('microsoft',?,'connected',?,1,7)",
      ).run(key, address);
    }
    // Outlook Mail of the first Microsoft account, and one account of each chat source.
    const account = db.prepare('INSERT INTO source_accounts(id,source,account_key,label) VALUES(?,?,?,NULL)');
    const connection = db.prepare(
      "INSERT INTO source_connections(account_id,enabled,generation,connection_operation_id) VALUES(?,1,4,'op')",
    );
    for (const [id, source, key] of [
      [OUTLOOK_ACCOUNT_ID, 'outlook-mail', OUTLOOK_KEY],
      [SLACK_ACCOUNT_ID, 'slack', 'T1:U1'],
      [WHATSAPP_ACCOUNT_ID, 'whatsapp', 'whatsapp:1'],
      [IMESSAGE_ACCOUNT_ID, 'imessage', 'imessage:1'],
    ] as const) {
      account.run(id, source, key);
      connection.run(id);
    }

    db.prepare(
      "INSERT INTO teams_account_state(account_key,enabled,generation,phase,last_success_at,error_code) VALUES(?,1,3,'complete',111,NULL)",
    ).run(OUTLOOK_KEY);
    db.prepare(
      "INSERT INTO teams_account_state(account_key,enabled,generation,phase,last_success_at,error_code) VALUES(?,0,2,'disconnected-retained',222,NULL)",
    ).run(TEAMS_ONLY_KEY);

    const conversation = db.prepare('INSERT INTO teams_conversations VALUES(?,?,?,?,?,?)');
    conversation.run(OUTLOOK_KEY, '19:direct', 'direct', null, 'Ana Direct', 1);
    conversation.run(OUTLOOK_KEY, '19:group', 'group', null, 'Group chat', 1);
    conversation.run(OUTLOOK_KEY, '19:meeting', 'meeting', null, 'Weekly sync', 1);
    conversation.run(OUTLOOK_KEY, '19:channel@thread.tacv2', 'channel', 'team-1', 'General', 1);
    conversation.run(TEAMS_ONLY_KEY, '19:bo-direct', 'direct', null, 'Bo Direct', 1);
    conversation.run(TEAMS_ONLY_KEY, '19:lost', 'group', null, 'Lost access', 0);

    const channel = '19:channel@thread.tacv2';
    save(db, OUTLOOK_KEY, '19:direct', teams126Message('19:direct', 'd1', { mentionsSelf: true }), 'd1');
    save(
      db,
      OUTLOOK_KEY,
      '19:direct',
      teams126Message('19:direct', 'd2', { own: true, sentAt: 1_700_000_001_000 }),
      'd2',
    );
    save(db, OUTLOOK_KEY, '19:direct', null, 'd3');
    save(db, OUTLOOK_KEY, '19:group', teams126Message('19:group', 'g1'), 'g1');
    save(db, OUTLOOK_KEY, '19:meeting', teams126Message('19:meeting', 'm1'), 'm1');
    save(db, OUTLOOK_KEY, channel, teams126Message(channel, 'root'), 'root');
    save(db, OUTLOOK_KEY, channel, teams126Message(channel, 'reply', { parent: 'root', own: true }), 'reply');
    save(db, OUTLOOK_KEY, channel, null, 'gone');
    save(db, TEAMS_ONLY_KEY, '19:bo-direct', teams126Message('19:bo-direct', 'b1'), 'b1');

    const member = db.prepare('INSERT INTO teams_members VALUES(?,?,?,?)');
    member.run(OUTLOOK_KEY, '19:direct', 'member-ana', 'Ana');
    member.run(OUTLOOK_KEY, '19:direct', 'member-me', 'Me');
    member.run(OUTLOOK_KEY, channel, 'member-ana', 'Ana');
    member.run(TEAMS_ONLY_KEY, '19:bo-direct', 'member-bo', 'Bo');
    db.prepare('INSERT INTO teams_verified_emails VALUES(?,?,?,?)').run(
      OUTLOOK_KEY,
      '19:direct',
      'member-ana',
      'ana@contoso.test',
    );
    db.prepare('INSERT INTO teams_verified_emails VALUES(?,?,?,?)').run(
      TEAMS_ONLY_KEY,
      '19:bo-direct',
      'member-bo',
      'bo@fabrikam.test',
    );
    db.prepare('INSERT INTO teams_private_channels VALUES(?,?)').run(OUTLOOK_KEY, channel);
    db.prepare('INSERT INTO teams_checkpoints VALUES(?,?,?)').run(OUTLOOK_KEY, 'history', 'cursor-a');
    db.prepare('INSERT INTO teams_checkpoints VALUES(?,?,?)').run(TEAMS_ONLY_KEY, 'history', 'cursor-b');
    db.prepare('INSERT INTO teams_import_settings VALUES(?,?)').run(OUTLOOK_KEY, 365);
    db.prepare('INSERT INTO teams_import_settings VALUES(?,?)').run(TEAMS_ONLY_KEY, 90);
    db.prepare('INSERT INTO teams_import_choices VALUES(?,?)').run(OUTLOOK_KEY, '19:direct');
    db.prepare('INSERT INTO teams_import_choices VALUES(?,?)').run(OUTLOOK_KEY, channel);
    db.prepare('INSERT INTO teams_import_choices VALUES(?,?)').run(TEAMS_ONLY_KEY, '19:bo-direct');

    db.prepare('INSERT INTO teams_favorites VALUES(?,?,?)').run(OUTLOOK_KEY, '19:direct', 10);
    db.prepare('INSERT INTO teams_favorites VALUES(?,?,?)').run(TEAMS_ONLY_KEY, '19:bo-direct', 11);
    db.prepare('INSERT INTO teams_stars VALUES(?,?,?,?)').run(OUTLOOK_KEY, '19:direct', 'd1', 20);
    db.prepare('INSERT INTO teams_stars VALUES(?,?,?,?)').run(OUTLOOK_KEY, channel, 'reply', 21);
    db.prepare('INSERT INTO teams_drafts VALUES(?,?,?,?,?,?)').run(OUTLOOK_KEY, '19:direct', '', 'Chat draft', 2, 30);
    db.prepare('INSERT INTO teams_drafts VALUES(?,?,?,?,?,?)').run(OUTLOOK_KEY, channel, 'root', 'Reply draft', 1, 31);
    // A cleared draft keeps its version, so a delayed save cannot recreate it.
    db.prepare('INSERT INTO teams_drafts VALUES(?,?,?,?,?,?)').run(TEAMS_ONLY_KEY, '19:bo-direct', '', '', 3, 32);
    db.prepare('INSERT INTO teams_thread_follows VALUES(?,?,?,?,?)').run(OUTLOOK_KEY, channel, 'root', 40, 1);
    db.prepare('INSERT INTO teams_thread_follows VALUES(?,?,?,?,?)').run(OUTLOOK_KEY, channel, 'other-root', 41, 0);
    db.prepare('INSERT INTO teams_conversation_attention VALUES(?,?,?,?)').run(OUTLOOK_KEY, '19:group', 'never', 50);
    db.prepare('INSERT INTO teams_conversation_attention VALUES(?,?,?,?)').run(
      TEAMS_ONLY_KEY,
      '19:bo-direct',
      'always',
      51,
    );

    const attempt = db.prepare('INSERT INTO teams_attempts VALUES(?,?,?,?,?,?,?)');
    attempt.run(OUTLOOK_KEY, 'attempt-pending', 'send', 'digest-1', 'pending', 60, null);
    // Dispatched with no confirmation: uncertain. It must stay pending and never be sent again.
    attempt.run(
      OUTLOOK_KEY,
      'attempt-uncertain',
      'send',
      'digest-2',
      'pending',
      61,
      JSON.stringify({ conversation: '19:direct', root: null, draftVersion: 2, generation: 7, dispatchedAt: 61 }),
    );
    attempt.run(TEAMS_ONLY_KEY, 'attempt-done', 'send', 'digest-3', 'confirmed', 62, JSON.stringify({ ok: true }));

    db.prepare(
      "INSERT INTO inbox_priorities(id,quadrant,rank,text,text_updated_at,created_at,updated_at) VALUES(?,1,1,'Ship it',1,1,1)",
    ).run(PRIORITY_ID);
    const cite = (key: string, conv: string, message: string) =>
      db
        .prepare('SELECT record_id FROM teams_citations WHERE account_key=? AND conversation=? AND message=?')
        .pluck()
        .get(key, conv, message) as string;
    const answer = db.prepare('INSERT INTO teams_priority_answers VALUES(?,?,?,?,?,?,?)');
    answer.run(cite(OUTLOOK_KEY, '19:direct', 'd1'), PRIORITY_ID, 0.9, 70, 0, 'sig-1', 600);
    answer.run(cite(TEAMS_ONLY_KEY, '19:bo-direct', 'b1'), PRIORITY_ID, 0.2, 71, 0, 'sig-2', 600);
    db.prepare('INSERT INTO teams_priority_decision_cache VALUES(?,?,?)').run(
      cite(OUTLOOK_KEY, '19:direct', 'd1'),
      'input-1',
      '{"priority-1":0.9}',
    );

    // Rows of the other chat sources in each shared table that 127 rebuilds.
    const favorite = db.prepare(
      'INSERT INTO chat_favorites(id,target_key,kind,account_id,source,conversation_id,contact_id,query,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
    );
    for (const [id, account, source] of [
      ['fav-slack', SLACK_ACCOUNT_ID, 'slack'],
      ['fav-whatsapp', WHATSAPP_ACCOUNT_ID, 'whatsapp'],
      ['fav-imessage', IMESSAGE_ACCOUNT_ID, 'imessage'],
    ] as const)
      favorite.run(
        id,
        JSON.stringify(['conversation', source, account, `${source}-conv`]),
        'conversation',
        account,
        source,
        `${source}-conv`,
        null,
        null,
        80,
      );
    favorite.run('fav-search', JSON.stringify(['search', 'budget']), 'search', null, null, null, null, 'budget', 81);
    const draft = db.prepare(
      'INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,generation,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
    );
    draft.run('draft-slack', SLACK_ACCOUNT_ID, 'slack', 'C1', '1700000000.000100', 'Slack reply', 2, 4, 90, 91);
    draft.run('draft-whatsapp', WHATSAPP_ACCOUNT_ID, 'whatsapp', 'wa-1', null, 'WhatsApp', 1, 4, 92, 93);
    draft.run('draft-imessage', IMESSAGE_ACCOUNT_ID, 'imessage', null, null, 'New iMessage', 1, 4, 94, 95);
    const follow = db.prepare('INSERT INTO chat_follow_overrides VALUES(?,?,?,?,?,?)');
    follow.run(SLACK_ACCOUNT_ID, 'slack', 'C1', '1700000000.000100', 1, 100);
    follow.run(IMESSAGE_ACCOUNT_ID, 'imessage', 'chat-1', 'parent-guid', 0, 101);
    db.prepare('INSERT INTO conversation_star_opt_outs VALUES(?,?,?,?)').run(SLACK_ACCOUNT_ID, 'slack', 'C1', 110);
    const done = db.prepare(
      'INSERT INTO inbox_conversation_done(source,account_key,identity_kind,native_conversation_id,done_through,updated_at) VALUES(?,?,?,?,?,?)',
    );
    done.run('slack', 'T1:U1', 'native', 'C1', 120, 121);
    done.run('whatsapp', 'whatsapp:1', 'native', 'wa-1', 122, 123);
    done.run('imessage', 'imessage:1', 'native', 'chat-1', 124, 125);
    db.prepare(
      "INSERT INTO message_stars(record_id,account_id,source,starred,revision,sync,updated_at) VALUES('slack-record',?,'slack',1,1,'local',130)",
    ).run(SLACK_ACCOUNT_ID);
  })();
  // A star on a message that Teams later deleted: written as an older build could, past the deletion trigger.
  db.prepare('INSERT INTO teams_stars VALUES(?,?,?,?)').run(OUTLOOK_KEY, '19:direct', 'd3', 22);

  const counts = teams126Counts(db);
  for (const [name, expected] of Object.entries(EXPECTED_TEAMS_126_COUNTS))
    if (counts[name as keyof Teams126Counts] !== expected)
      throw new Error(`teams 126 fixture: ${name} is ${counts[name as keyof Teams126Counts]}, expected ${expected}`);
  return counts;
}
