/**
 * Shared mechanics of the read-side inspection and source-card modules: the
 * one text cleaner, the one null-timestamp sentinel, the one keyset condition
 * over a nullable timestamp, the one limit+1 pager and the one account guard.
 * Semantics (which columns, which rows, which detail) stay in each source's
 * module. Cursor encoding itself stays in `_cursor.ts`.
 */
import type { Db } from '../index';
import type { InspectionListRequest, InspectionPage, InspectionSource } from '../../shared/web/sourceInspection';
import { encodeCursor } from '../_cursor';
import { getSourceAccount, getSourceConnection, phaseHidden } from './sourceAccounts';
import { requireSource } from '../../source/contract';
import { toMarkdown } from '../../shared/node/markdown';

/** Every inspected text value leaves through the shared sanitizer as plain text. */
export const cleanText = (text: string): string => toMarkdown(text, { format: 'text' });
export const cleanTextOrNull = (text: string | null): string | null => (text === null ? null : cleanText(text));

/**
 * Null dates sort last without fabricating a product-visible timestamp:
 * lists order by `coalesce(timestamp, MIN_TIMESTAMP)` and a null-dated row's
 * cursor carries it. Migrations 013, 014 and 016 index the same literal, so
 * never change it.
 */
export const MIN_TIMESTAMP = -8640000000000001;

export interface TimestampCursor {
  timestamp: number;
  id: string;
}

/** `AND` condition for the rows after `cursor` in `coalesce(column,MIN) DESC, id DESC` order ('' without a cursor). */
export function afterTimestampCursor(cursor: TimestampCursor | null, column: string, idColumn: string): string {
  return cursor
    ? `AND (coalesce(${column},${MIN_TIMESTAMP})<? OR (coalesce(${column},${MIN_TIMESTAMP})=? AND ${idColumn}<?))`
    : '';
}
/** The bound values `afterTimestampCursor` expects, in order. */
export function afterTimestampCursorArgs(cursor: TimestampCursor | null): Array<number | string> {
  return cursor ? [cursor.timestamp, cursor.timestamp, cursor.id] : [];
}
/** A row's cursor in `coalesce(timestamp,MIN) DESC, id DESC` order. */
export const timestampCursorOf = (row: { timestamp: number | null; id: string }): string =>
  encodeCursor(row.timestamp ?? MIN_TIMESTAMP, row.id);

/**
 * The limit+1 pager: `rows` were queried with `LIMIT limit+1`. Keeps the first
 * `limit`, and names the next page from the last kept row only when the extra
 * row proved there is one.
 */
export function pageOf<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (row: T) => string,
): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: rows.length > limit && last !== undefined ? cursorOf(last) : null };
}

/**
 * The account a Content list may read, or null for an empty page: no account
 * requested, or its deletion is pending. An account of another source is
 * refused (`account-mismatch`).
 */
export function listableAccount(db: Db, request: InspectionListRequest, source: InspectionSource): string | null {
  if (!request.accountId) return null;
  requireSource(getSourceAccount(db, request.accountId).source === source, 'account-mismatch');
  return phaseHidden(getSourceConnection(db, request.accountId).phase) ? null : request.accountId;
}
export const emptyPage = (): InspectionPage => ({ rows: [], nextCursor: null });

/** Source file display fields share normalization across inspection and conversation windows. */
export function normalizeInspectionFile<T extends { mimeType: string; filename?: string; name?: string }>(file: T): T {
  const { record_id: _record, ...publicFile } = file as T & { record_id?: string };
  return {
    ...publicFile,
    mimeType: cleanText(file.mimeType),
    ...(file.filename !== undefined ? { filename: cleanText(file.filename) } : {}),
    ...(file.name !== undefined ? { name: cleanText(file.name) } : {}),
  } as T;
}
