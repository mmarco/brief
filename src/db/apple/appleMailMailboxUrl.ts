/**
 * The one reading of an Apple Mail mailbox URL (`<scheme>://<authority>/<path>`), as SQL over the row alias `m`
 * (Inbox membership, before every LIMIT) and as TypeScript (Sent and Drafts roles, consolidate-inbox-filters
 * Decision 7). They must agree: appleMailMailboxUrl.test.ts runs both over the same URLs. The SQL fragments use the
 * fixed alias `m` and never interpolate user input.
 */
export const APPLE_MAIL_AUTHORITY_AND_PATH_SQL = "substr(m.mailbox_key,instr(m.mailbox_key,'://')+3)";
export const APPLE_MAIL_SCHEME_SQL = "lower(substr(m.mailbox_key,1,instr(m.mailbox_key,'://')-1))";
/** True when a non-empty authority is followed by a `/`: the SQL twin of `splitAppleMailboxUrl` returning a value. */
export const APPLE_MAIL_HAS_PATH_SQL = `instr(${APPLE_MAIL_AUTHORITY_AND_PATH_SQL},'/')>1`;
/** The path after the authority, lower-cased and still percent-encoded. */
export const APPLE_MAIL_PATH_SQL = `lower(substr(${APPLE_MAIL_AUTHORITY_AND_PATH_SQL},instr(${APPLE_MAIL_AUTHORITY_AND_PATH_SQL},'/')+1))`;

/** Only these schemes name a real mailbox Inbox or a role can use. */
const MAILBOX_SCHEMES = ['imap', 'local'] as const;
export const ROLE_SCHEMES: ReadonlySet<string> = new Set(MAILBOX_SCHEMES);
/** The SQL twin of `ROLE_SCHEMES.has(scheme)`, built from the same list. */
export const APPLE_MAIL_SCHEME_GATE_SQL = `${APPLE_MAIL_SCHEME_SQL} IN (${MAILBOX_SCHEMES.map((s) => `'${s}'`).join(',')})`;

/**
 * The scheme (lower-cased) and the still-encoded path after the authority. Null without `://`, with an empty
 * authority or with no path separator, the URLs `APPLE_MAIL_HAS_PATH_SQL` refuses.
 */
export function splitAppleMailboxUrl(url: string): { scheme: string; path: string } | null {
  const at = url.indexOf('://');
  if (at < 0) return null;
  const rest = url.slice(at + 3);
  const slash = rest.indexOf('/');
  if (slash < 1) return null;
  return { scheme: url.slice(0, at).toLowerCase(), path: rest.slice(slash + 1) };
}
