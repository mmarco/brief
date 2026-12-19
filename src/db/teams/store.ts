import { bodyDecision } from '../../source/messageBodyRecovery';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../index';
import { teamsBatchSchema, teamsMessageSchema, type TeamsBatch } from '../../source/teamsBatch';
import { teamsMessageKey, type TeamsConversationKind } from '../../source/payloads/teams';
import { NORMALIZATION_VERSION } from '../../shared/node/contentNormalization';
import { getSourceRecord, putSourceRecord, type SourceRecord } from '../source/sourceRecords';
import { enqueueProjection } from '../source/sourceProjection';
import { recordTeamsVerifiedEmail, reprojectTeamsAuthor, verifiedTeamsEmails } from './teamsContacts';
import { buildTeamsMessage } from './teamsMessageBuild';
import { teamsRepository, writeTeamsTombstoneRow } from './teamsRepository';
import { ensureTeamsAccount, teamsAccountId } from './teamsSourceAccounts';

export type { TeamsBatch };
type Cursor = { sentAt: number; id: string };

/** The states of a Teams action attempt (`teams_attempts`). */
export type TeamsAttemptState = 'pending' | 'confirmed' | 'refused';
/**
 * The attempt states that end an action: Teams confirmed it or refused it. A `pending` attempt can still reach Teams.
 * The live profile step of the personal test profiles reads this set.
 */
export const TEAMS_ATTEMPT_FINAL_STATES: readonly TeamsAttemptState[] = ['confirmed', 'refused'];

/** The acquired message of a stored Teams payload (unify-teams-shared-surfaces D3: `payload.message`). */
export function decodeTeamsMessage(payload: string) {
  return z.object({ message: teamsMessageSchema }).parse(JSON.parse(payload)).message;
}

/**
 * The only writer of Teams history (unify-teams-shared-surfaces D4). `commit(TeamsBatch)` keeps its seam: a message
 * becomes a source record through the Teams repository, then its normalized row. Every other method reads or journals
 * for the Microsoft account `key`.
 */
export class TeamsStore {
  constructor(
    private readonly db: Db,
    private readonly key: string,
  ) {}
  get accountKey() {
    return this.key;
  }
  /**
   * The Teams source account, if it exists. Nothing is created by a read. It is looked up each time: an account a
   * rolled-back page created does not exist.
   */
  private account(): string | undefined {
    return teamsAccountId(this.db, this.key);
  }
  private ensureAccount(): string {
    return ensureTeamsAccount(this.db, this.key);
  }
  checkpoint(stream: string) {
    const id = this.account();
    if (id === undefined) return null;
    const row = this.db
      .prepare('SELECT cursor FROM teams_checkpoints WHERE account_id=? AND stream=?')
      .get(id, stream) as { cursor: string } | undefined;
    return row?.cursor ?? null;
  }
  /**
   * Writes 1 run marker of the Teams history read (import-full-teams-history, design decisions 4 and 9): the stored
   * read-safety proof, or the state of the last history pass. Any other stream changes only through `commit`. Creates no
   * account: returns false when the Teams source account does not exist.
   */
  putRunMarker(stream: 'read-safety' | 'history-pass' | 'read-pass', value: string): boolean {
    if (stream !== 'read-safety' && stream !== 'history-pass' && stream !== 'read-pass')
      throw new Error('teams-run-marker');
    const id = this.account();
    if (id === undefined) return false;
    this.db
      .prepare(
        'INSERT INTO teams_checkpoints VALUES(?,?,?) ON CONFLICT(account_id,stream) DO UPDATE SET cursor=excluded.cursor',
      )
      .run(id, stream, value);
    return true;
  }
  /**
   * The saved conversations among `ids`, most recently active first (the newest saved message; a conversation without
   * one comes last). A selected conversation that is not saved is not in the list. `accessible` is false when access to
   * the conversation is gone (`historyCounted`).
   */
  historyConversations(
    ids: readonly string[],
  ): Array<{ id: string; kind: TeamsConversationKind; last: number | null; accessible: boolean }> {
    const id = this.account();
    if (id === undefined || !ids.length) return [];
    const wanted = new Set(ids);
    const rows = this.db
      .prepare(
        `SELECT c.conversation id, c.kind, c.accessible,
          (SELECT max(m.timestamp) FROM teams_messages m WHERE m.account_id=c.account_id AND m.conversation=c.conversation) last
         FROM teams_conversations c WHERE c.account_id=?`,
      )
      .all(id) as Array<{ id: string; kind: TeamsConversationKind; last: number | null; accessible: number }>;
    return rows
      .filter((row) => wanted.has(row.id))
      .map((row) => ({ ...row, accessible: row.accessible === 1 }))
      .sort((a, b) => (b.last ?? -1) - (a.last ?? -1) || a.id.localeCompare(b.id));
  }
  /** The saved parent and time of each held message among `messages` of `conversation`. */
  heldPlacement(
    conversation: string,
    messages: readonly string[],
  ): Map<string, { parent: string | null; sentAt: number }> {
    const id = this.account();
    const out = new Map<string, { parent: string | null; sentAt: number }>();
    if (id === undefined || !messages.length) return out;
    const read = this.db.prepare(
      'SELECT parent,timestamp FROM teams_messages WHERE account_id=? AND conversation=? AND message=?',
    );
    for (const message of new Set(messages)) {
      const row = read.get(id, conversation, message) as { parent: string | null; timestamp: number } | undefined;
      if (row) out.set(message, { parent: row.parent, sentAt: row.timestamp });
    }
    return out;
  }
  /**
   * The saved mentions, self mention, files and reactions of each held message among `messages` of `conversation`. A
   * deleted message holds none. A history read keeps them: its answer does not carry them (import-full-teams-history,
   * design decision 3).
   */
  heldDetails(
    conversation: string,
    messages: readonly string[],
  ): Map<string, Pick<TeamsBatch['messages'][number], 'mentions' | 'files' | 'reactions' | 'mentionsSelf'>> {
    const id = this.account();
    const out = new Map<
      string,
      Pick<TeamsBatch['messages'][number], 'mentions' | 'files' | 'reactions' | 'mentionsSelf'>
    >();
    if (id === undefined || !messages.length) return out;
    const read = this.db
      .prepare('SELECT payload FROM teams_messages WHERE account_id=? AND conversation=? AND message=?')
      .pluck();
    for (const message of new Set(messages)) {
      const payload = read.get(id, conversation, message) as string | null | undefined;
      if (typeof payload !== 'string') continue;
      const { mentions, files, reactions, mentionsSelf } = decodeTeamsMessage(payload);
      out.set(message, { mentions, files, reactions, ...(mentionsSelf !== undefined ? { mentionsSelf } : {}) });
    }
    return out;
  }
  commit(input: TeamsBatch) {
    const batch = teamsBatchSchema.parse(input);
    if (batch.accountKey !== this.key) throw new Error('teams-wrong-account');
    if (
      batch.accessRestored?.some(
        (restored) =>
          !batch.conversations.some((conversation) => conversation.id === restored) ||
          batch.accessLost?.includes(restored),
      )
    )
      throw new Error('teams-restore-unverified');
    this.db.transaction(() => {
      const id = this.ensureAccount();
      if (this.checkpoint(batch.stream) !== batch.previous) throw new Error('teams-stale-page');
      const upsert = this.db
        .prepare(`INSERT INTO teams_conversations(account_id,conversation,kind,team_id,name,accessible)
        VALUES(?,?,?,?,?,1)
        ON CONFLICT(account_id,conversation) DO UPDATE SET name=excluded.name
        WHERE kind=excluded.kind AND team_id IS excluded.team_id`);
      for (const c of batch.conversations) {
        if (!upsert.run(id, c.id, c.kind, c.teamId ?? null, c.name).changes)
          throw new Error('teams-conversation-changed');
        if (c.private !== undefined) {
          if (c.kind !== 'channel') throw new Error('teams-invalid-privacy');
          if (c.private) this.db.prepare('INSERT OR IGNORE INTO teams_private_channels VALUES(?,?)').run(id, c.id);
          else
            this.db.prepare('DELETE FROM teams_private_channels WHERE account_id=? AND conversation=?').run(id, c.id);
        }
        if (c.members) {
          const verified = verifiedTeamsEmails(this.db, id, c.id);
          if (!c.membersPartial)
            this.db.prepare('DELETE FROM teams_members WHERE account_id=? AND conversation=?').run(id, c.id);
          const add = this.db.prepare(
            "INSERT INTO teams_members VALUES(?,?,?,?) ON CONFLICT(account_id,conversation,member) DO UPDATE SET name=excluded.name WHERE excluded.name<>''",
          );
          for (const member of c.members) {
            add.run(id, c.id, member.id, member.name);
            if (member.verifiedEmail)
              recordTeamsVerifiedEmail(this.db, this.key, c.id, member.id, member.verifiedEmail);
          }
          // A party is a Contact only by its verified email: a member whose email arrived, changed or went has the
          // held messages it is a party of projected again (in a chat, every message).
          const now = verifiedTeamsEmails(this.db, id, c.id);
          const changed = [...new Set([...verified.keys(), ...now.keys()])].filter(
            (member) => verified.get(member) !== now.get(member),
          );
          if (c.kind === 'channel') for (const member of changed) reprojectTeamsAuthor(this.db, id, c.id, member);
          else if (changed.length) reprojectTeamsAuthor(this.db, id, c.id, null);
        }
      }
      const generation = this.db
        .prepare('SELECT generation FROM source_connections WHERE account_id=?')
        .pluck()
        .get(id) as number;
      const conversation = this.db.prepare(
        'SELECT kind,team_id teamId,name,accessible FROM teams_conversations WHERE account_id=? AND conversation=?',
      );
      // `detailless`: a live row whose acquired message has no `mentionsSelf`. Only the history read writes such a row: its
      // answer names no mention, file or reaction (import-full-teams-history, design decision 3). The cache pass always
      // sets `mentionsSelf`.
      const held = this.db.prepare(
        `SELECT record_id,parent,timestamp,revision,payload,payload IS NULL deleted,
          payload IS NOT NULL AND json_type(payload,'$.message.mentionsSelf') IS NULL detailless
         FROM teams_messages WHERE account_id=? AND conversation=? AND message=?`,
      );
      for (const { legacyBody, uncertainBody, ...input } of batch.messages) {
        let m = input;
        const facts = conversation.get(id, m.conversation) as
          { kind: TeamsConversationKind; teamId: string | null; name: string; accessible: number } | undefined;
        if (!facts) throw new Error('teams-conversation-missing');
        const old = held.get(id, m.conversation, m.id) as
          | {
              record_id: string;
              payload: string | null;
              parent: string | null;
              timestamp: number;
              revision: number;
              deleted: number;
              detailless: number;
            }
          | undefined;
        if (old && old.revision <= m.revision && (old.parent !== m.parent || old.timestamp !== m.sentAt))
          throw new Error('teams-message-moved');
        if (
          (batch.accessLost?.includes(m.conversation) ||
            (!facts.accessible && !batch.accessRestored?.includes(m.conversation))) &&
          !m.deleted
        )
          continue;
        // At the same revision a message with its details (`mentionsSelf` set) fills in a row that only the history read
        // wrote. It keeps the saved body: an equal revision changes a body only through the proven conversion below.
        const fillsIn = !!old?.detailless && !m.deleted && m.mentionsSelf !== undefined;
        if (old && (m.revision < old.revision || (old.deleted && m.revision === old.revision))) continue;
        // The selected cache is read again on the next check. Preserve real file-only posts.
        if (!m.deleted && uncertainBody && (!old || old.deleted) && !m.files.length) continue;
        if (old && !old.deleted && !m.deleted) {
          const equal = old.revision === m.revision;
          const previous = decodeTeamsMessage(old.payload!);
          const readChanged =
            m.read !== undefined && m.read !== previous.read && previous.author === m.author && !m.own;
          if (m.read === undefined && previous.read !== undefined && previous.author === m.author)
            m = { ...m, read: previous.read };
          if (equal && legacyBody === undefined && !fillsIn) {
            if (!readChanged) continue;
            m = { ...previous, read: m.read! };
          } else {
            const decision = bodyDecision(
              previous.body,
              m.body,
              equal ? 'same' : 'newer',
              // Both conversions omit unknown images. Equal revisions still require the exact legacy body.
              uncertainBody && !equal ? 'incomplete' : m.body ? 'complete' : 'empty',
              legacyBody,
            );
            if (decision === 'defer' || decision === 'reject') continue;
            if (equal) {
              const repaired = decision === 'accept' && previous.author === m.author;
              if (!repaired && !fillsIn) continue;
              const body = repaired ? m.body : previous.body;
              m = fillsIn ? { ...m, body } : { ...previous, body, ...(readChanged ? { read: m.read! } : {}) };
            }
          }
        }
        const nativeKey = teamsMessageKey(m.conversation, m.id);
        const before: SourceRecord | undefined = old
          ? getSourceRecord(this.db, old.record_id)
          : (this.db.prepare('SELECT * FROM source_records WHERE account_id=? AND native_key=?').get(id, nativeKey) as
              SourceRecord | undefined);
        const base = { id: before?.id ?? randomUUID(), account_id: id, native_key: nativeKey, kind: 'teams' as const };
        if (m.deleted) {
          // A deletion is the record's state; the row keeps the message's place in its thread and no content.
          const record: SourceRecord = {
            ...base,
            revision: (before?.revision ?? 0) + 1,
            input_hash: '',
            normalization_version: 0,
            payload_hash: '',
            state: 'deleted',
          };
          putSourceRecord(this.db, record);
          writeTeamsTombstoneRow(this.db, record, m);
          enqueueProjection(this.db, record, generation);
          continue;
        }
        const built = buildTeamsMessage({ id: m.conversation, ...facts }, m);
        const changed = !before || before.state === 'deleted' || before.payload_hash !== built.payloadHash;
        const record: SourceRecord = {
          ...base,
          revision: (before?.revision ?? 0) + (changed ? 1 : 0),
          input_hash: built.inputHash,
          normalization_version: NORMALIZATION_VERSION,
          payload_hash: built.payloadHash,
          state: 'live',
        };
        putSourceRecord(this.db, record);
        teamsRepository.write(this.db, record, built.stored);
        if (changed) enqueueProjection(this.db, record, generation);
      }
      for (const lost of batch.accessLost ?? [])
        this.db
          .prepare('UPDATE teams_conversations SET accessible=0 WHERE account_id=? AND conversation=?')
          .run(id, lost);
      for (const restored of batch.accessRestored ?? [])
        this.db
          .prepare('UPDATE teams_conversations SET accessible=1 WHERE account_id=? AND conversation=?')
          .run(id, restored);
      this.db
        .prepare(
          `INSERT INTO teams_checkpoints VALUES(?,?,?) ON CONFLICT(account_id,stream) DO UPDATE SET cursor=excluded.cursor`,
        )
        .run(id, batch.stream, batch.next);
    })();
  }
  channelTarget(
    target: { teamId: string; conversation: string; root: string | null } & (
      { message: string; revision: number } | { message?: never; revision?: never }
    ),
  ) {
    const id = this.account();
    if (id === undefined) return false;
    const { teamId, conversation, root } = target;
    const channel = this.db.prepare(`SELECT 1 FROM teams_conversations
      WHERE account_id=? AND conversation=? AND kind='channel' AND team_id=? AND accessible=1`);
    if (!channel.get(id, conversation, teamId)) return false;
    const live = this.db.prepare(`SELECT 1 FROM teams_messages
      WHERE account_id=? AND conversation=? AND message=? AND parent IS ? AND payload IS NOT NULL
        AND (? IS NULL OR revision=?)`);
    if (root !== null && !live.get(id, conversation, root, null, null, null)) return false;
    return (
      target.message === undefined ||
      !!live.get(id, conversation, target.message, root, target.revision, target.revision)
    );
  }
  nativeDestination(conversation: string) {
    const id = this.account();
    if (id === undefined) return undefined;
    return this.db
      .prepare(
        'SELECT name,team_id AS teamId,kind FROM teams_conversations WHERE account_id=? AND conversation=? AND accessible=1',
      )
      .get(id, conversation) as
      { name: string; teamId: string | null; kind: 'direct' | 'group' | 'meeting' | 'channel' } | undefined;
  }
  ownedChatMessage(conversation: string, message: string, revision: number, parent: string | null = null) {
    const id = this.account();
    if (id === undefined) return null;
    const payload = this.db
      .prepare(
        'SELECT payload FROM teams_messages WHERE account_id=? AND conversation=? AND message=? AND revision=? AND parent IS ? AND payload IS NOT NULL',
      )
      .pluck()
      .get(id, conversation, message, revision, parent);
    if (typeof payload !== 'string') return null;
    const row = decodeTeamsMessage(payload);
    return row.id === message &&
      row.conversation === conversation &&
      row.revision === revision &&
      row.own === true &&
      !row.deleted
      ? row
      : null;
  }
  heldChatMessage(conversation: string, message: string, revision: number) {
    const id = this.account();
    if (id === undefined) return false;
    return !!this.db
      .prepare(
        `SELECT 1 FROM teams_messages WHERE account_id=? AND conversation=? AND message=? AND revision=? AND parent IS NULL AND payload IS NOT NULL`,
      )
      .get(id, conversation, message, revision);
  }
  /** The stored member ids of a conversation (the live test send guard, add-personal-test-profiles D12). */
  conversationMembers(conversationId: string): string[] {
    const id = this.account();
    if (id === undefined) return [];
    return this.db
      .prepare('SELECT member FROM teams_members WHERE account_id=? AND conversation=? ORDER BY member')
      .pluck()
      .all(id, conversationId) as string[];
  }
  writableChat(conversationId: string) {
    const id = this.account();
    if (id === undefined) return null;
    const kind = this.db
      .prepare(
        'SELECT kind FROM teams_conversations WHERE account_id=? AND conversation=? AND accessible=1 AND team_id IS NULL',
      )
      .pluck()
      .get(id, conversationId);
    return kind === 'direct' || kind === 'group' || kind === 'meeting'
      ? (kind as 'direct' | 'group' | 'meeting')
      : null;
  }
  history(conversationId: string, before?: Cursor, root?: string) {
    const id = this.account();
    if (id === undefined) return [];
    const rows = this.db
      .prepare(
        `SELECT m.payload FROM teams_messages m JOIN teams_conversations c ON c.account_id=m.account_id AND c.conversation=m.conversation
      WHERE m.account_id=? AND m.conversation=? AND c.accessible=1 AND m.payload IS NOT NULL
      AND (? IS NULL OR (m.timestamp,m.message)<(?,?)) AND (? IS NULL OR m.parent=? OR m.message=?)
      ORDER BY m.timestamp DESC,m.message DESC LIMIT 25`,
      )
      .all(
        id,
        conversationId,
        before?.sentAt ?? null,
        before?.sentAt ?? null,
        before?.id ?? null,
        root ?? null,
        root ?? null,
        root ?? null,
      ) as { payload: string }[];
    return rows.map((row) => decodeTeamsMessage(row.payload));
  }
  begin(attempt: string, operation: string, digest: string, now: number, proof: string | null = null) {
    this.db
      .prepare(
        "INSERT INTO teams_attempts(account_id,id,operation,digest,state,updated_at,proof) VALUES(?,?,?,?,'pending',?,?)",
      )
      .run(this.ensureAccount(), attempt, operation, digest, now, proof);
  }
  pending() {
    const id = this.account();
    if (id === undefined) return [];
    return this.db
      .prepare(
        "SELECT id,operation,digest,proof,updated_at AS updatedAt FROM teams_attempts WHERE account_id=? AND state='pending'",
      )
      .all(id) as { id: string; operation: string; digest: string; proof: string | null; updatedAt: number }[];
  }
  settle(attempt: string, state: 'confirmed' | 'refused', now: number) {
    const id = this.account();
    this.db.transaction(() => {
      const result = this.db
        .prepare("UPDATE teams_attempts SET state=?,updated_at=? WHERE account_id=? AND id=? AND state='pending'")
        .run(state, now, id ?? null, attempt);
      if (!result.changes) throw new Error('teams-attempt-not-pending');
      // Both immediate confirmation and read-only reconciliation retire the same frozen draft.
      if (state === 'confirmed')
        this.db
          .prepare(
            `UPDATE chat_drafts AS d SET body='',revision=d.revision+1,updated_at=@now
    WHERE d.account_id=@account AND d.source='teams' AND EXISTS(
      SELECT 1 FROM teams_attempts a JOIN source_accounts s ON s.id=a.account_id
      JOIN browser_accounts b ON b.account_key=s.account_key AND b.provider='microsoft'
      WHERE a.account_id=d.account_id AND a.id=@attempt AND a.operation='send'
        AND json_extract(a.proof,'$.conversation')=d.conversation_id
        AND coalesce(json_extract(a.proof,'$.root'),'')=coalesce(d.parent_id,'')
        AND json_extract(a.proof,'$.draftVersion')=d.revision
        AND json_extract(a.proof,'$.generation')=b.updated_at)`,
          )
          .run({ account: id, attempt, now });
    })();
  }
}
