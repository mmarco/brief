/**
 * Contact cards among source records (add-slack-source, D117): every record
 * of the two address-book sources, and a Slack record that is a profile. One
 * Slack kind carries both messages (`message:<conversation>:<ts>`) and
 * profile cards (`profile:<user>`), told apart by the native key's prefix, so
 * "card" is a property of the record, not of its kind.
 *
 * The ONE owner of that test for reads over the index: the engine marks a
 * card hit (Search and Ask fold it into its Contact), the Search tab counts
 * leave cards out (cards belong to no tab), and Ask's record reads return
 * Slack's cards only when a card source is asked for, with or without other
 * filters (brief-mcp-tools "Slack records in tool results"). Apple's and
 * Google's cards are their own kinds and keep their behavior: a read with no
 * sources still includes them.
 */
import type { Db } from './index';
import { stmt } from './statements';
import { SLACK_PROFILE_KEY_PREFIX } from '../source/contract';

/** The sources whose every record is a card; naming one in a scope asks for cards. */
export const CARD_SOURCES = ['apple-contacts', 'google-contacts'] as const;

/** Whether a scope's sources name a card source. */
export function asksForCards(sources: readonly string[] | undefined): boolean {
  return !!sources?.some((source) => (CARD_SOURCES as readonly string[]).includes(source));
}

/** SQL: the source record `r` (a `source_records` alias) is a Slack profile card. */
export function slackProfileSql(r: string): string {
  return `(${r}.kind='slack' AND substr(${r}.native_key,1,${SLACK_PROFILE_KEY_PREFIX.length})='${SLACK_PROFILE_KEY_PREFIX}')`;
}

/** A held Slack record's profile subtype, independent of Contact projection. */
export function isSlackProfileRecord(db: Db, recordId: string): boolean {
  return !!stmt(db, `SELECT 1 FROM source_records r WHERE r.id=? AND ${slackProfileSql('r')}`).get(recordId);
}

/** SQL: the source record `r` is a card of any source. */
export function cardRecordSql(r: string): string {
  return `(${r}.kind IN (${CARD_SOURCES.map((s) => `'${s}'`).join(',')}) OR ${slackProfileSql(r)})`;
}

/**
 * SQL leaving out Slack's profile cards from a record read that did not ask
 * for cards, or null when nothing needs leaving out: a card source is named,
 * or the named sources do not include `slack`. No sources (everything) and
 * `sources: ["slack"]` both mean Slack's messages, never its cards.
 */
export function unaskedCardsSql(r: string, sources: readonly string[] | undefined): string | null {
  if (asksForCards(sources) || (sources?.length && !sources.includes('slack'))) return null;
  return `NOT ${slackProfileSql(r)}`;
}

/** Whether any Slack profile card is stored, so a record-only read must leave cards out before ranking. */
export function holdsSlackCards(db: Db): boolean {
  return !!stmt(db, 'SELECT 1 FROM slack_profiles LIMIT 1').get();
}
