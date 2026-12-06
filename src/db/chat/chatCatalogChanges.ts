/** Committed catalog facts, independent of message revisions and file progress. */
import { createHash } from 'node:crypto';
import type { Db } from '../index';
import { CHAT_ADAPTERS } from './adapters/index';
import { isChatSource } from '../../shared/web/chat';
export function chatCatalogSignature(db: Db, source: string, accountId: string): string {
  const query = isChatSource(source) ? CHAT_ADAPTERS[source].catalogSignatureSql : null;
  return query
    ? createHash('sha256')
        .update(JSON.stringify(db.prepare(query).all(accountId)))
        .digest('hex')
    : '';
}
