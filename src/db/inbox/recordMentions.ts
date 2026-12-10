/**
 * Records that mention the user (add-ask-attention-filters, D2): the ONE owner
 * of "the source reports this record mentions the user directly". Today only
 * Slack reports it: a message whose text carries a user mention of the
 * user's own Slack ID (`slack_messages.mentions_self`, set by the Slack
 * page source from the message's `<@user>` mentions). `@here`, `@channel` and
 * `@everyone` are broadcasts, not user mentions, so they never count, and a
 * mention counts in a muted channel too. Every other source reports no
 * mentions and matches nothing; nothing here guesses from text.
 *
 * Mentions are sparse, so Ask's scope reads them first: the candidate select
 * reads migration 059's partial index `slack_messages_mentions`, which holds
 * only the mentioning rows, never every Slack message.
 */

/** The sources that report mentions of the user. */
export const MENTION_SOURCES = ['slack'] as const;

/** Every record whose source reports a direct mention of the user, as a select of `record_id`. Binds nothing. */
export const MENTIONED_RECORDS_SQL = 'SELECT record_id FROM slack_messages WHERE mentions_self=1';

/**
 * The predicate over the rag document `d`: the record mentions the user. A
 * caller that drives from the candidates reads `d` by its primary key
 * (recordListing.ts `scopeIndex`).
 */
export function mentionsMeSql(d: string): string {
  return `(${d}.kind IN (${MENTION_SOURCES.map((source) => `'${source}'`).join(',')}) AND ${d}.record_id IN (${MENTIONED_RECORDS_SQL}))`;
}
