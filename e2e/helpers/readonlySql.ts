import Database from 'better-sqlite3';

/** Aggregate QA evidence only. Never create or mutate a profile from a test assertion. */
export function readonlySqlText(file: string, query: string): string {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const statement = db.prepare(query);
    if (!statement.readonly) throw new Error('QA evidence query must be read-only');
    return String(statement.pluck().get() ?? '').trim();
  } finally {
    db.close();
  }
}

/** Rows of a read-only query on an owned fixture profile's database. */
export function readonlyRows<T>(file: string, query: string, ...args: unknown[]): T[] {
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    const statement = db.prepare(query);
    if (!statement.readonly) throw new Error('QA evidence query must be read-only');
    return statement.all(...args) as T[];
  } finally {
    db.close();
  }
}

/** The `n` column of a read-only count query. */
export const readonlyCount = (file: string, query: string, ...args: unknown[]): number =>
  readonlyRows<{ n: number }>(file, query, ...args)[0]?.n ?? 0;
