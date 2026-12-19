/**
 * The stored form of one live Teams message: its source payload, normalized text and the two fingerprints that
 * source ingestion keeps on a record (unify-teams-shared-surfaces D4). Pure: the Teams store and migration 127 use it,
 * so both write the same record for the same message.
 */
import { normalizeContent, type NormalizedContent } from '../../shared/node/contentNormalization';
import { fingerprint } from '../../source/fingerprint';
import {
  teamsSourcePayload,
  type TeamsConversationKind,
  type TeamsMessage,
  type TeamsPayload,
} from '../../source/payloads/teams';

export interface TeamsConversationFacts {
  id: string;
  kind: TeamsConversationKind;
  teamId: string | null;
  name: string;
}
export interface BuiltTeamsMessage {
  payload: TeamsPayload;
  stored: { payload: TeamsPayload; normalized: NormalizedContent };
  inputHash: string;
  payloadHash: string;
}

export function buildTeamsMessage(conversation: TeamsConversationFacts, message: TeamsMessage): BuiltTeamsMessage {
  const payload = teamsSourcePayload(conversation, message);
  const stored = { payload, normalized: normalizeContent(payload) };
  return { payload, stored, inputHash: fingerprint(payload), payloadHash: fingerprint(stored) };
}
