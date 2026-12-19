import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { TEAMS_ACCOUNT, teamsAccountOf } from './teamsAccountSql';
import { teamsScope } from './teamsReads';
import type {
  NewTeamsChatDraft,
  SavedNewTeamsChatDraft,
  TeamsDraft,
  TeamsDraftTarget,
} from '../../shared/web/teamsDraft';

/**
 * SQL that is 1 while a send of a conversation draft is pending (in flight or uncertain), else 0: a pending `send`
 * attempt of the Teams source account for the same conversation and the same root. The arguments are SQL expressions
 * for the Teams source account id, the conversation and the root (NULL for a chat message or a new channel post).
 * getTeamsDraft and the Inbox Drafts read (inboxOutbox.ts) use this one rule. It seeks the `teams_pending` index.
 */
export function teamsSendPendingSql(accountId: string, conversation: string, root: string): string {
  return `EXISTS (SELECT 1 FROM teams_attempts a WHERE a.account_id=${accountId} AND a.state='pending'
    AND a.operation='send' AND json_extract(a.proof,'$.conversation')=${conversation}
    AND json_extract(a.proof,'$.root') IS ${root})`;
}

export function getTeamsDraft(db: Db, { account, conversation, root }: TeamsDraftTarget): TeamsDraft {
  const current = teamsScope(db).find((a) => a.key === account);
  if (!current) throw Error('teams-account-unavailable');
  const row = db
    .prepare(
      `SELECT coalesce(d.body,'') body,coalesce(d.revision,0) version
 FROM teams_conversations c LEFT JOIN chat_drafts d ON d.account_id=c.account_id AND d.source='teams'
 AND d.conversation_id=c.conversation AND coalesce(d.parent_id,'')=coalesce(@root,'')
 WHERE c.account_id=${teamsAccountOf('@account')} AND c.conversation=@conversation AND c.accessible=1
 AND (@root IS NULL OR (c.kind='channel' AND EXISTS (
 SELECT 1 FROM teams_messages m WHERE m.account_id=c.account_id AND m.conversation=c.conversation
 AND m.message=@root AND m.parent IS NULL AND m.payload IS NOT NULL)))`,
    )
    .get({ account, conversation, root }) as Pick<TeamsDraft, 'body' | 'version'> | undefined;
  if (!row) throw Error('teams-destination-unavailable');
  const pending = db
    .prepare(`SELECT ${teamsSendPendingSql(teamsAccountOf('@account'), '@conversation', '@root')}`)
    .pluck()
    .get({ account, conversation, root });
  return {
    account,
    conversation,
    root,
    generation: current.updated,
    ...row,
    ...(pending ? { pending: true as const } : {}),
  };
}

export function saveTeamsDraft(db: Db, draft: TeamsDraft): TeamsDraft {
  return db.transaction(() => {
    const current = getTeamsDraft(db, draft);
    if (current.pending) throw Error('teams-send-pending');
    if (current.generation !== draft.generation || current.version !== draft.version) throw Error('teams-draft-stale');
    const next = { ...draft, version: draft.version + 1 };
    // Keep a cleared version so a delayed save cannot recreate a discarded draft. A Teams draft is a shared chat
    // draft (unify-teams-shared-surfaces D3); its version is the draft's revision.
    const now = Date.now();
    const updated = db
      .prepare(
        `UPDATE chat_drafts SET body=?,revision=?,updated_at=? WHERE account_id=${TEAMS_ACCOUNT} AND source='teams'
 AND conversation_id=? AND coalesce(parent_id,'')=?`,
      )
      .run(next.body, next.version, now, next.account, next.conversation, next.root ?? '').changes;
    if (!updated)
      db.prepare(
        `INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,generation,created_at,updated_at)
 VALUES(?,${TEAMS_ACCOUNT},'teams',?,?,?,?,0,?,?)`,
      ).run(randomUUID(), next.account, next.conversation, next.root, next.body, next.version, now, now);
    return next;
  })();
}

/**
 * A new Teams chat's draft (unify-teams-shared-surfaces 5.11): the chat_drafts row of the Teams account without a
 * conversation, by its id, or the newest one of the account. Its people are its chat_draft_recipients, in order.
 */
export function getNewTeamsChatDraft(
  db: Db,
  query: { id: string } | { account: string },
): SavedNewTeamsChatDraft | null {
  const row = (
    'id' in query
      ? db
          .prepare(
            `SELECT d.id,a.account_key account,d.revision,d.body FROM chat_drafts d JOIN source_accounts a ON a.id=d.account_id
            WHERE d.id=? AND d.source='teams' AND d.conversation_id IS NULL`,
          )
          .get(query.id)
      : db
          .prepare(
            `SELECT d.id,a.account_key account,d.revision,d.body FROM chat_drafts d JOIN source_accounts a ON a.id=d.account_id
            WHERE d.account_id=${TEAMS_ACCOUNT} AND d.source='teams' AND d.conversation_id IS NULL
            ORDER BY d.updated_at DESC,d.id DESC LIMIT 1`,
          )
          .get(query.account)
  ) as { id: string; account: string; revision: number; body: string } | undefined;
  if (!row) return null;
  if (!teamsScope(db).some((a) => a.key === row.account)) throw Error('teams-account-unavailable');
  const recipients = db
    .prepare('SELECT native_id id,label name FROM chat_draft_recipients WHERE draft_id=? ORDER BY ordinal')
    .all(row.id) as Array<{ id: string; name: string }>;
  const pending = newTeamsChatPending(
    db,
    row.account,
    recipients.map((person) => person.id),
  );
  return {
    account: row.account,
    id: row.id,
    revision: row.revision,
    body: row.body,
    recipients,
    ...(pending ? { pending: true as const } : {}),
  };
}

/**
 * Whether a start to these people has a pending (in flight or uncertain) attempt in the account. A `start` proof
 * has no draft ID, so its sorted people are the key that ties the attempt to a new chat's draft. The draft cannot
 * change its people while the attempt is pending (saveNewTeamsChatDraft refuses), so the key stays its own.
 */
export function newTeamsChatPending(db: Db, account: string, recipients: readonly string[]): boolean {
  if (!recipients.length) return false;
  const key = JSON.stringify([...recipients].sort());
  const proofs = db
    .prepare(
      `SELECT proof FROM teams_attempts WHERE account_id=${TEAMS_ACCOUNT} AND state='pending' AND operation='start'`,
    )
    .all(account) as Array<{ proof: string | null }>;
  return proofs.some(({ proof }) => {
    // An unreadable proof cannot show which people it names, so it fences every new chat of the account.
    if (!proof) return true;
    try {
      const people = (JSON.parse(proof) as { recipients?: unknown }).recipients;
      return !Array.isArray(people) || JSON.stringify([...(people as string[])].sort()) === key;
    } catch {
      return true;
    }
  });
}

/** Saves a new Teams chat's draft at the next revision; a save from an older revision is refused. */
export function saveNewTeamsChatDraft(db: Db, draft: NewTeamsChatDraft): NewTeamsChatDraft {
  return db.transaction(() => {
    if (!teamsScope(db).some((a) => a.key === draft.account)) throw Error('teams-account-unavailable');
    const current = draft.id ? getNewTeamsChatDraft(db, { id: draft.id }) : null;
    if (current?.pending) throw Error('teams-send-pending');
    if (
      draft.id
        ? !current || current.account !== draft.account || current.revision !== draft.revision
        : draft.revision !== 0
    )
      throw Error('teams-draft-stale');
    const now = Date.now();
    const id = draft.id ?? randomUUID();
    const revision = draft.revision + 1;
    if (draft.id)
      db.prepare('UPDATE chat_drafts SET body=?,revision=?,updated_at=? WHERE id=?').run(draft.body, revision, now, id);
    else
      db.prepare(
        `INSERT INTO chat_drafts(id,account_id,source,conversation_id,parent_id,body,revision,generation,created_at,updated_at)
        VALUES(?,${TEAMS_ACCOUNT},'teams',NULL,NULL,?,?,0,?,?)`,
      ).run(id, draft.account, draft.body, revision, now, now);
    db.prepare('DELETE FROM chat_draft_recipients WHERE draft_id=?').run(id);
    const add = db.prepare(
      "INSERT INTO chat_draft_recipients(draft_id,ordinal,native_id,kind,label,contact_id) VALUES(?,?,?,'handle',?,NULL)",
    );
    draft.recipients.forEach((person, ordinal) => add.run(id, ordinal, person.id, person.name));
    return { ...draft, id, revision };
  })();
}

/** Whether a new chat's first send is still the saved draft: the same revision, text and people, in order. */
export function newTeamsChatDraftMatches(
  db: Db,
  fence: { id: string; revision: number },
  account: string,
  action: { body: string; recipients: readonly string[] },
): boolean {
  const current = getNewTeamsChatDraft(db, { id: fence.id });
  return (
    !!current &&
    current.account === account &&
    current.revision === fence.revision &&
    current.body === action.body &&
    current.recipients.length === action.recipients.length &&
    current.recipients.every((person, i) => person.id === action.recipients[i])
  );
}

/** Removes a new chat's draft once its first send is confirmed. */
export function removeNewTeamsChatDraft(db: Db, id: string): void {
  db.prepare("DELETE FROM chat_drafts WHERE id=? AND source='teams' AND conversation_id IS NULL").run(id);
}
