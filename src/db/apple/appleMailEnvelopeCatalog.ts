import Database from 'better-sqlite3';

/** Bounded read-only Envelope catalog. Returns URLs only, never message data. */
export function listEnvelopeMailboxUrls(indexPath: string): string[] {
  const db = new Database(indexPath, { readonly: true, fileMustExist: true });
  try {
    return (db.prepare('SELECT url FROM mailboxes WHERE url IS NOT NULL ORDER BY url').all() as { url: string }[]).map(
      (row) => row.url,
    );
  } finally {
    db.close();
  }
}
