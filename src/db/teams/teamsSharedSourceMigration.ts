/**
 * Migration 127 (unify-teams-shared-surfaces D3). SQL alone cannot normalize message text or fingerprint a payload,
 * so the migration's precheck registers `teams127_message()` on the connection before the migration runs. The
 * function builds a record exactly as the Teams store does (`buildTeamsMessage`). It writes nothing.
 */
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { NORMALIZATION_VERSION } from '../../shared/node/contentNormalization';
import { teamsMessageSchema } from '../../source/teamsBatch';
import { TEAMS_CONVERSATION_KINDS, type TeamsConversationKind } from '../../source/payloads/teams';
import { buildTeamsMessage } from './teamsMessageBuild';

/** The payload Teams saved before migration 127: a versioned message, or null for a deleted one. */
const legacyPayload = z.object({ version: z.literal(1), message: teamsMessageSchema });

/**
 * One saved Teams message as migration 127 stores it: null for a deleted message, else its payload, normalized text,
 * fingerprints, direction and mention flag. Throws on a payload the current schema refuses, so the migration rolls
 * back and the profile stays on 126.
 */
export function teams127Message(
  payload: string | null,
  conversation: string,
  kind: string,
  teamId: string | null,
  name: string,
): string | null {
  if (payload === null) return null;
  if (!TEAMS_CONVERSATION_KINDS.some((k) => k === kind)) throw new Error('teams-127-conversation-kind');
  const { message } = legacyPayload.parse(JSON.parse(payload));
  const built = buildTeamsMessage({ id: conversation, kind: kind as TeamsConversationKind, teamId, name }, message);
  return JSON.stringify({
    payload: built.payload,
    title: built.stored.normalized.title,
    body: built.stored.normalized.body,
    preview: built.stored.normalized.preview,
    status: built.stored.normalized.bodyStatus,
    inputHash: built.inputHash,
    payloadHash: built.payloadHash,
    normalizationVersion: NORMALIZATION_VERSION,
    direction: built.payload.direction,
    mentionsSelf: built.payload.mentionsSelf ? 1 : 0,
  });
}

const registered = new WeakSet<Database.Database>();
/**
 * Migration 127's precheck. It refuses nothing: it registers the function the migration's SQL calls. The runner calls
 * every pending precheck before the first migration and again inside the migration's own transaction.
 */
export function teamsSharedSourcePrecheck(db: Database.Database): void {
  if (registered.has(db)) return;
  db.function('teams127_message', { deterministic: true }, (payload, conversation, kind, teamId, name) =>
    teams127Message(
      payload as string | null,
      conversation as string,
      kind as string,
      teamId as string | null,
      name as string,
    ),
  );
  registered.add(db);
}
