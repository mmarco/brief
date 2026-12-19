/**
 * SQL for the Teams source account of a Microsoft account key bound as one `?` (unify-teams-shared-surfaces D2). The
 * Teams reads keep the Microsoft key as their account identity and find the account through it.
 */
export const TEAMS_ACCOUNT = "(SELECT id FROM source_accounts WHERE source='teams' AND account_key=?)";
/** The same subquery with a named parameter. */
export const teamsAccountOf = (parameter: string): string =>
  `(SELECT id FROM source_accounts WHERE source='teams' AND account_key=${parameter})`;
/** SQL: the Teams conversation row `c` is a local Favorite (chat_favorites, unify-teams-shared-surfaces D3). */
export const TEAMS_FAVORITE_SQL = `EXISTS(SELECT 1 FROM chat_favorites f WHERE f.kind='conversation' AND f.source='teams'
 AND f.account_id=c.account_id AND f.conversation_id=c.conversation)`;
/** SQL: the Teams message row `m` is starred (message_stars, unify-teams-shared-surfaces D3). */
export const TEAMS_STAR_SQL = `EXISTS(SELECT 1 FROM message_stars s WHERE s.record_id=m.record_id AND s.starred=1)`;
