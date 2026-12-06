import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../index';
import { INBOX_WHERE } from '../inbox/inboxMembership';
import {
  APPLE_MAIL_HAS_PATH_SQL,
  APPLE_MAIL_PATH_SQL,
  APPLE_MAIL_SCHEME_GATE_SQL,
  APPLE_MAIL_SCHEME_SQL,
  ROLE_SCHEMES,
  splitAppleMailboxUrl,
} from './appleMailMailboxUrl';
let db: Db;
beforeEach(() => (db = open(':memory:')));
afterEach(() => db.close());
const URLS = [
  'imap://acct/INBOX',
  'IMAP://acct/Sent%20Messages',
  'imap://acct/%5BGmail%5D/Sent%20Mail',
  'local://acct/Outbox',
  'imap:///Sent',
  'imap://acct',
  'imap://acct/',
  'inbox',
  'imap/acct/Sent',
  'ews://acct/Sent Items',
  'imap://a/b/c/Sent',
  'Local://acct/Itens Enviados/relatório',
];
// Value: protects=Inbox membership (SQL) and Sent/Drafts roles (TypeScript) read one mailbox the same way; fails_when=either split, has-path check or scheme list changes alone; why_new=Decision 7 moved role decoding to TypeScript; seam=the exported SQL fragments run over a one-row alias m
// Parity covers the split, the has-path check and the scheme gate, not case folding: SQLite lower() folds ASCII
// only, so the non-ASCII row holds only lower-case non-ASCII letters (roles fold case in TypeScript after decoding).
it('the SQL split and the TypeScript split agree on every URL', () => {
  for (const url of URLS) {
    const sql = db
      .prepare(
        `SELECT ${APPLE_MAIL_SCHEME_SQL} scheme, ${APPLE_MAIL_SCHEME_GATE_SQL} gate, ${APPLE_MAIL_HAS_PATH_SQL} hasPath,
          ${APPLE_MAIL_PATH_SQL} path FROM (SELECT ? mailbox_key) m`,
      )
      .get(url) as { scheme: string; gate: number; hasPath: number; path: string };
    const ts = splitAppleMailboxUrl(url);
    // The two gates together are what Inbox membership and a role both require.
    expect(ts !== null && ROLE_SCHEMES.has(ts.scheme), url).toBe(Boolean(sql.gate && sql.hasPath));
    if (!url.includes('://')) {
      expect(ts, url).toBeNull();
      continue;
    }
    expect(ts !== null, url).toBe(Boolean(sql.hasPath));
    expect(ROLE_SCHEMES.has(url.slice(0, url.indexOf('://')).toLowerCase()), url).toBe(Boolean(sql.gate));
    if (ts)
      expect({ scheme: ts.scheme, path: ts.path.toLowerCase() }, url).toEqual({ scheme: sql.scheme, path: sql.path });
  }
});

// Value: protects=Inbox membership's Apple Mail predicate is untouched by the extraction; fails_when=a shared fragment changes INBOX_WHERE; why_new=3.3 moved its fragments to appleMailMailboxUrl.ts; seam=the exported predicate string
it('keeps the Apple Mail Inbox predicate byte-identical', () => {
  expect(INBOX_WHERE['apple-mail']).toBe(
    "lower(substr(m.mailbox_key,1,instr(m.mailbox_key,'://')-1)) IN ('imap','local') AND instr(substr(m.mailbox_key,instr(m.mailbox_key,'://')+3),'/')>1\n    AND replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(lower(substr(substr(m.mailbox_key,instr(m.mailbox_key,'://')+3),instr(substr(m.mailbox_key,instr(m.mailbox_key,'://')+3),'/')+1)),'%69','i'),'%49','i'),'%6e','n'),'%4e','n'),'%62','b'),'%42','b'),'%6f','o'),'%4f','o'),'%78','x'),'%58','x')='inbox'",
  );
});
