/** Account-owned, held Slack people used by explicit composition mentions. */
import type { Db } from '../index';
import type { SlackComposition } from '../../shared/web/slackCompose';
import type { SlackMentionSuggestion } from '../../shared/web/slackSend';
import { contactBySlackIdentity } from '../contacts/recordContacts';
import { contactName } from '../../shared/web/sourceInspection';
import { cleanText } from '../source/inspectionHelpers';
import { requireChatAccount } from '../chat/chatLocalState';

const HELD_PEOPLE = `
  SELECT a.user_id user_id,a.team_id team_id,'Me' label,
    'slack:'||a.team_id||':'||a.user_id handle,-1 priority
  FROM slack_accounts a
  WHERE a.account_id=@accountId
    AND NOT EXISTS (SELECT 1 FROM slack_profiles p WHERE p.account_id=a.account_id
      AND p.user_id=a.user_id AND (p.bot=1 OR p.deactivated=1))
  UNION ALL
  SELECT p.user_id user_id,p.team_id team_id,
    coalesce(nullif(p.display_name,''),nullif(p.real_name,''),p.handle,p.user_id) label,
    p.handle handle,0 priority
  FROM slack_profiles p JOIN source_records r ON r.id=p.record_id AND r.state='live'
  WHERE p.account_id=@accountId AND p.bot=0 AND p.deactivated=0 AND p.is_self=0
  UNION ALL
  SELECT json_extract(j.value,'$.party.userId'),m.team_id,
    coalesce(nullif(json_extract(j.value,'$.party.name'),''),json_extract(j.value,'$.party.userId')),
    json_extract(j.value,'$.party.value'),1
  FROM slack_messages m JOIN source_records r ON r.id=m.record_id AND r.state='live'
    JOIN json_each(m.participants_json) j
  WHERE m.account_id=@accountId AND json_extract(j.value,'$.self')=0
    AND coalesce(json_extract(j.value,'$.party.bot'),0)=0
    AND NOT EXISTS (SELECT 1 FROM slack_profiles p WHERE p.account_id=m.account_id
      AND p.user_id=json_extract(j.value,'$.party.userId')
      AND (p.bot=1 OR p.deactivated=1 OR p.is_self=1))
  UNION ALL
  SELECT c.dm_user_id,a.team_id,coalesce(nullif(c.name,''),c.dm_user_id),
    'slack:'||a.team_id||':'||c.dm_user_id,2
  FROM slack_conversations c JOIN slack_accounts a ON a.account_id=c.account_id
  WHERE c.account_id=@accountId AND c.kind='im' AND c.dm_user_id IS NOT NULL
    AND c.dm_user_id<>a.user_id
    AND NOT EXISTS (SELECT 1 FROM slack_profiles p WHERE p.account_id=c.account_id
      AND p.user_id=c.dm_user_id AND (p.bot=1 OR p.deactivated=1 OR p.is_self=1))
`;

const PEOPLE = `WITH held AS (${HELD_PEOPLE}), ranked AS (
  SELECT *,row_number() OVER(PARTITION BY user_id ORDER BY priority,lower(label),user_id) rank FROM held
) SELECT user_id userId,team_id teamId,label,handle FROM ranked WHERE rank=1`;

/** A selected native identity must still be held in this exact account. */
export function validateSlackMentionIdentities(db: Db, accountId: string, composition: SlackComposition | null): void {
  if (!composition?.mentions.length) return;
  requireChatAccount(db, 'slack', accountId);
  const known = db.prepare(`SELECT 1 FROM (${PEOPLE}) WHERE userId=@userId LIMIT 1`);
  for (const userId of new Set(composition.mentions.map((span) => span.userId))) {
    if (!known.get({ accountId, userId })) throw new Error('slack-mention-unavailable');
  }
}

/** Only local facts are searched; verified Contact names change labels, never native IDs. */
export function slackMentionSuggestions(
  db: Db,
  request: { accountId: string; query?: string; limit?: number },
): SlackMentionSuggestion[] {
  const query = request.query?.trim() ?? '';
  if (
    query.length > 200 ||
    (request.limit !== undefined && (!Number.isSafeInteger(request.limit) || request.limit < 1))
  )
    throw new Error('invalid-slack-mention-query');
  requireChatAccount(db, 'slack', request.accountId);
  const rows = db
    .prepare(
      `SELECT * FROM (${PEOPLE}) p WHERE
    @query='' OR instr(lower(p.label),lower(@query))>0 OR instr(lower(p.userId),lower(@query))>0
    OR instr(lower(p.handle),lower(@query))>0
    OR EXISTS (SELECT 1 FROM contact_identity_holders h JOIN contacts c ON c.id=h.contact_id
      WHERE h.identity_kind='handle' AND h.identity_value='slack:'||p.teamId||':'||p.userId
        AND instr(lower(c.display_name),lower(@query))>0)
    ORDER BY lower(p.label),p.userId LIMIT @limit`,
    )
    .all({ accountId: request.accountId, query, limit: Math.min(request.limit ?? 20, 20) }) as Array<{
    userId: string;
    teamId: string;
    label: string;
    handle: string | null;
  }>;
  return rows
    .filter((row) => /^[UW][A-Z0-9]{1,63}$/.test(row.userId))
    .map((row) => ({
      userId: row.userId,
      label: cleanText(
        contactName(contactBySlackIdentity(db, `slack:${row.teamId}:${row.userId}`)) ?? row.label,
      ).trim(),
      handle: row.handle,
    }));
}
