import { randomUUID } from 'node:crypto';
import { relative } from 'node:path';
import type { Connector, ConnectorInitOptions, BackfillOptions } from '../types';
import {
  requireSource,
  type SourceEnvelope,
  type JsonValue,
  type SourcePayloads,
  type SourceMutation,
} from '../../source/contract';
import { defaultEnvelopeIndexOpener, type EnvelopeIndexOpener } from './envelope-index';
import {
  assertMailStoreBinding,
  countMailUnknownDates,
  mailAccountPresent,
  mailHighWatermark,
  mailKeySequence,
  mailMessageMailboxes,
  readMailPage,
  readExactMail,
  type MailStoreBinding,
  type SourceMailRow,
} from './source-reader';
import { buildEmlxIndex, resolveMailboxDir, type EmlxIndex } from './emlx';
import { indexMailMime, addSeparateMailFiles } from './source-mime';
import { classifyParticipants } from '../../index/classify-context';
import { fingerprint } from '../../source/fingerprint';
export const APPLE_MAIL_STREAM = 'apple-mail-source-v1';
export interface MailCheckpoint {
  version: 1;
  phase: 'walk' | 'verify' | 'done';
  since: number;
  through: number;
  after: number;
  retainedAfter: string;
  days: number;
  epoch: string;
  excludedUnknownDateCount?: number;
}
export interface AppleMailConnectorOptions {
  binding: MailStoreBinding;
  storeRoot: string;
  epoch: string;
  accountId: string;
  authority: string;
  generation: number;
  operationId: string;
  days: number;
  workDomains: readonly string[];
  /** Every Google account address Brief holds, read once per run (src/db/contacts/ownAddresses.ts). */
  ownAddresses?: readonly string[];
  /** Apple Mail accounts' own addresses (src/db/contacts/ownAddresses.ts): never counterparts, never a work domain. */
  personalAddresses?: readonly string[];
  /** The mailbox role owner's Trash test (src/db/apple/appleMailMailboxRole.ts). */
  trashMailbox(url: string): boolean;
  signal: AbortSignal;
  checkpoint: MailCheckpoint | null;
  sequence: number;
  now?: () => number;
  open?: EnvelopeIndexOpener;
  retained(after: string): Array<{
    id: string;
    nativeKey: string;
    sourceMessageId: string | null;
    mailboxKey: string;
    hasUncopiedPart: number;
  }>;
  /** Read only on a verified move; the prior body and file descriptors stay authoritative. */
  storedRetained(id: string): SourcePayloads['apple-mail'];
  /** Lightweight lookup while walking; load the full stored payload only for a move. */
  storedCurrent(nativeKey: string): {
    id: string;
    sourceMessageId: string | null;
    storeKey: string;
    mailboxKey: string;
    hasUncopiedPart: number;
  } | null;
  /** Part keys without a completed local copy; their source locators may need rebinding. */
  uncopiedParts(id: string): ReadonlySet<string>;
}

/** A folder rename changes a source file's path and ctime, but not its bytes. */
function sameMailBytes(
  a: NonNullable<SourcePayloads['apple-mail']['attachments'][number]['locator']>,
  b: typeof a,
): boolean {
  const left = a.fingerprint.split(':'),
    right = b.fingerprint.split(':');
  return left.length === 5 && right.length === 5 && left.slice(0, 4).every((value, index) => value === right[index]);
}

/** Uncopied parts may change freely; a copied part must still describe the same bytes. */
function sameCopiedParts(
  prior: SourcePayloads['apple-mail'],
  fresh: SourcePayloads['apple-mail'],
  uncopied: ReadonlySet<string>,
): boolean {
  const nextByKey = new Map(fresh.attachments.map((part) => [part.partKey, part]));
  return prior.attachments.every((old) => {
    if (uncopied.has(old.partKey)) return true;
    const next = nextByKey.get(old.partKey);
    if (!next || fingerprint({ ...old, locator: null }) !== fingerprint({ ...next, locator: null })) return false;
    if (old.locator === null || next.locator === null) return old.locator === next.locator;
    return (
      old.locator.start === next.locator.start &&
      old.locator.end === next.locator.end &&
      old.locator.encoding === next.locator.encoding &&
      sameMailBytes(old.locator, next.locator)
    );
  });
}
function stalePendingLocator(
  prior: SourcePayloads['apple-mail'],
  uncopied: ReadonlySet<string>,
  storeRoot: string,
  mailboxUrl: string,
): boolean {
  const mailboxDir = resolveMailboxDir(storeRoot, mailboxUrl);
  if (!mailboxDir) return false;
  const prefix = relative(storeRoot, mailboxDir).replaceAll('\\', '/') + '/';
  return prior.attachments.some(
    (part) => uncopied.has(part.partKey) && (part.locator === null || !part.locator.path.startsWith(prefix)),
  );
}
function movedAttachments(
  prior: SourcePayloads['apple-mail'],
  fresh: SourcePayloads['apple-mail'],
  uncopied: ReadonlySet<string>,
): SourcePayloads['apple-mail']['attachments'] {
  const old = new Map(prior.attachments.map((part) => [part.partKey, part]));
  return fresh.attachments.map((part) => (uncopied.has(part.partKey) ? part : (old.get(part.partKey) ?? part)));
}
/** A partial MIME file cannot prove a previously copied part was removed. */
function partialMovedAttachments(
  prior: SourcePayloads['apple-mail'],
  fresh: SourcePayloads['apple-mail'],
  uncopied: ReadonlySet<string>,
): SourcePayloads['apple-mail']['attachments'] {
  const oldByKey = new Map(prior.attachments.map((part) => [part.partKey, part]));
  const seen = new Set<string>();
  const merged = fresh.attachments.map((part) => {
    seen.add(part.partKey);
    const old = oldByKey.get(part.partKey);
    return old && (!uncopied.has(part.partKey) || part.locator === null) ? old : part;
  });
  return [...merged, ...prior.attachments.filter((part) => !seen.has(part.partKey))];
}
export class AppleMailSourceConnector implements Connector<SourceEnvelope> {
  readonly id = 'apple-mail';
  readonly source = 'apple-mail' as const;
  readonly defaultContext = 'personal' as const;
  constructor(private readonly options: AppleMailConnectorOptions) {}
  async initialize(_opts: ConnectorInitOptions): Promise<void> {
    assertMailStoreBinding(this.options.binding);
    const db = (this.options.open ?? defaultEnvelopeIndexOpener)(this.options.binding.path);
    db.close();
  }
  async *watch(): AsyncIterable<SourceEnvelope> {
    throw new Error('Apple Mail continuous watch belongs to increment 11');
  }
  async *backfill(_opts?: BackfillOptions): AsyncIterable<SourceEnvelope> {
    const o = this.options;
    const db = (o.open ?? defaultEnvelopeIndexOpener)(o.binding.path);
    let sequence = o.sequence;
    const mailboxIndexes = new Map<string, EmlxIndex>();
    try {
      let checkpoint: MailCheckpoint = o.checkpoint ?? {
        version: 1,
        phase: 'walk',
        since: Math.floor((o.now?.() ?? Date.now()) / 1000) - o.days * 86400,
        through: mailHighWatermark(db),
        after: 0,
        retainedAfter: '',
        days: o.days,
        epoch: o.epoch,
      };
      checkpoint = {
        ...checkpoint,
        excludedUnknownDateCount:
          checkpoint.excludedUnknownDateCount ?? countMailUnknownDates(db, o.authority, checkpoint.through),
      };
      requireSource(
        checkpoint.version === 1 && checkpoint.days === o.days && checkpoint.epoch === o.epoch,
        'mail-checkpoint-policy-changed',
      );
      const envelope = (mutations: SourceMutation[], terminal = false): SourceEnvelope => ({
        contractVersion: 1,
        source: 'apple-mail',
        accountId: o.accountId,
        streamId: APPLE_MAIL_STREAM,
        ingestionOperationId: o.operationId,
        generation: o.generation,
        batchId: randomUUID(),
        sequence: ++sequence,
        checkpoint: checkpoint as unknown as JsonValue,
        type: 'batch',
        terminal,
        mutations,
      });
      while (checkpoint.phase === 'walk') {
        o.signal.throwIfAborted();
        assertMailStoreBinding(o.binding);
        const page = readMailPage(db, {
          account: o.authority,
          after: checkpoint.after,
          through: checkpoint.through,
          since: checkpoint.since,
          limit: 200,
        });
        // One decoded message per envelope bounds memory without an attachment byte ceiling.
        for (const row of page.rows) {
          o.signal.throwIfAborted();
          let bodies = mailboxIndexes.get(row.mailboxUrl);
          if (!bodies) {
            bodies = buildEmlxIndex({ mailRoot: o.storeRoot, mailboxUrls: [row.mailboxUrl], strictPermissions: true });
            mailboxIndexes.set(row.mailboxUrl, bodies);
          }
          const fresh = await this.payload(db, row, bodies);
          const committed = o.storedCurrent(String(row.rowid));
          if (committed)
            requireSource(
              committed.sourceMessageId === row.messageId && committed.storeKey === o.epoch,
              'mail-native-identity-conflict',
            );
          const prior =
            committed &&
            (committed.mailboxKey !== row.mailboxUrl || committed.hasUncopiedPart || fresh.bodyStatus === 'partial')
              ? o.storedRetained(committed.id)
              : null;
          if (prior)
            requireSource(
              prior.nativeKey === String(row.rowid) &&
                prior.sourceMessageId === row.messageId &&
                prior.storeKey === o.epoch,
              'mail-native-identity-conflict',
            );
          const uncopied = prior ? o.uncopiedParts(committed!.id) : new Set<string>();
          const moved = committed !== null && committed.mailboxKey !== row.mailboxUrl;
          const stale =
            prior && committed!.hasUncopiedPart && stalePendingLocator(prior, uncopied, o.storeRoot, row.mailboxUrl);
          // The walk also sees recent moved messages. A changed locator path
          // would otherwise discard the hydrated body and verified file job.
          // Keep those bytes only when MIME parts still describe the same file,
          // or Mail has not supplied the moved .emlx yet. Fresh row metadata
          // (subject, flags, participants and filing) still replaces the old.
          const preserve =
            prior &&
            (moved || stale || fresh.bodyStatus === 'partial') &&
            (fresh.bodyStatus === 'partial' ||
              sameCopiedParts(prior, fresh, uncopied) ||
              (fresh.bodyStatus === 'not-downloaded' && fresh.attachmentCoverage === 'unknown'));
          const payload = preserve
            ? {
                ...fresh,
                body: prior.body,
                bodyFormat: prior.bodyFormat,
                bodyStatus: prior.bodyStatus,
                headers: prior.headers,
                attachments:
                  fresh.bodyStatus === 'partial'
                    ? partialMovedAttachments(prior, fresh, uncopied)
                    : fresh.bodyStatus === 'not-downloaded' && fresh.attachmentCoverage === 'unknown'
                      ? prior.attachments
                      : movedAttachments(prior, fresh, uncopied),
                attachmentCoverage: prior.attachmentCoverage,
              }
            : fresh;
          assertMailStoreBinding(o.binding);
          checkpoint = { ...checkpoint, after: row.rowid };
          yield envelope([{ type: 'upsert', payload }]);
        }
        checkpoint = { ...checkpoint, after: page.cursor, phase: page.done ? 'verify' : 'walk' };
        yield envelope([]);
      }
      while (checkpoint.phase === 'verify') {
        o.signal.throwIfAborted();
        assertMailStoreBinding(o.binding);
        const retained = o.retained(checkpoint.retainedAfter);
        const sequence = mailKeySequence(db);
        let present: boolean | undefined;
        let mutations: SourceMutation[] = [];
        let processed = checkpoint.retainedAfter;
        for (const record of retained) {
          const row = readExactMail(db, Number(record.nativeKey));
          if (!row) {
            // Mail removes a deleted message's row (outright, or reinserted under a new ROWID in
            // Trash) instead of flagging it. A passed, never-reused key that is gone was removed,
            // provided the account is still in this store. A copy reinserted outside Trash is a
            // move, not a deletion: the message is still in Mail.
            if (
              sequence !== null &&
              Number(record.nativeKey) <= sequence &&
              record.sourceMessageId !== null &&
              record.sourceMessageId !== '0'
            ) {
              present ??= mailAccountPresent(db, o.authority);
              requireSource(present, 'mail-account-unavailable');
              if (mailMessageMailboxes(db, o.authority, record.sourceMessageId).every((url) => o.trashMailbox(url)))
                mutations.push({ type: 'delete', nativeKey: record.nativeKey });
            }
          } else if (row.accountKey === o.authority) {
            requireSource(row.messageId === record.sourceMessageId, 'mail-native-identity-conflict');
            if (row.deleted) mutations.push({ type: 'delete', nativeKey: record.nativeKey });
            else if (row.mailboxUrl !== record.mailboxKey || record.hasUncopiedPart) {
              const prior = o.storedRetained(record.id);
              requireSource(
                prior.nativeKey === record.nativeKey &&
                  prior.sourceMessageId === record.sourceMessageId &&
                  prior.storeKey === o.epoch,
                'mail-native-identity-conflict',
              );
              const uncopied = o.uncopiedParts(record.id);
              const moved = row.mailboxUrl !== record.mailboxKey;
              if (!moved && !stalePendingLocator(prior, uncopied, o.storeRoot, row.mailboxUrl)) {
                processed = record.id;
                continue;
              }
              // Flush earlier deletions before advancing the checkpoint past them.
              if (mutations.length) {
                checkpoint = { ...checkpoint, retainedAfter: processed };
                yield envelope(mutations);
                mutations = [];
              }
              let bodies = mailboxIndexes.get(row.mailboxUrl);
              if (!bodies) {
                bodies = buildEmlxIndex({
                  mailRoot: o.storeRoot,
                  mailboxUrls: [row.mailboxUrl],
                  strictPermissions: true,
                });
                mailboxIndexes.set(row.mailboxUrl, bodies);
              }
              const fresh = await this.payload(db, row, bodies);
              const unavailable = fresh.bodyStatus === 'not-downloaded' && fresh.attachmentCoverage === 'unknown';
              if (!moved && unavailable) {
                processed = record.id;
                continue;
              }
              const payload =
                unavailable || fresh.bodyStatus === 'partial' || sameCopiedParts(prior, fresh, uncopied)
                  ? {
                      ...fresh,
                      body: prior.body,
                      bodyFormat: prior.bodyFormat,
                      bodyStatus: prior.bodyStatus,
                      headers: prior.headers,
                      attachments: unavailable
                        ? prior.attachments
                        : fresh.bodyStatus === 'partial'
                          ? partialMovedAttachments(prior, fresh, uncopied)
                          : movedAttachments(prior, fresh, uncopied),
                      attachmentCoverage: prior.attachmentCoverage,
                    }
                  : fresh;
              // Commit the move and any new locator together. A later check
              // retries an uncopied part if Mail had not moved its file yet.
              checkpoint = { ...checkpoint, retainedAfter: record.id };
              yield envelope([{ type: 'upsert', payload }]);
            }
          }
          processed = record.id;
        }
        checkpoint = {
          ...checkpoint,
          retainedAfter: retained.at(-1)?.id ?? checkpoint.retainedAfter,
          phase: retained.length ? 'verify' : 'done',
        };
        yield envelope(mutations, checkpoint.phase === 'done');
      }
    } finally {
      db.close();
    }
  }
  private async payload(
    db: ReturnType<EnvelopeIndexOpener>,
    r: SourceMailRow,
    bodies: EmlxIndex,
  ): Promise<SourcePayloads['apple-mail']> {
    const o = this.options;
    const location = bodies.lookup(r.rowid);
    let headers: SourcePayloads['apple-mail']['headers'] = [],
      attachments: SourcePayloads['apple-mail']['attachments'] = [],
      attachmentCoverage: 'complete' | 'unknown' = 'unknown';
    let bodyStatus: SourcePayloads['apple-mail']['bodyStatus'] = 'not-downloaded';
    if (location) {
      try {
        const mime = await indexMailMime(
          o.storeRoot,
          relative(o.storeRoot, location.path).replaceAll('\\', '/'),
          location.partial,
          o.signal,
        );
        await addSeparateMailFiles(db, o.storeRoot, location.path, r.rowid, mime);
        headers = mime.headers;
        attachments = mime.attachments;
        attachmentCoverage = mime.coverage;
        bodyStatus = mime.encrypted
          ? 'encrypted'
          : mime.partial
            ? 'partial'
            : attachments.some((a) => a.bodyFormat)
              ? 'not-downloaded'
              : 'source-empty';
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'EACCES' || code === 'EPERM' || o.signal.aborted) throw e;
        bodyStatus = code === 'ENOENT' ? 'not-downloaded' : 'failed';
      }
    }
    // Index metadata remains useful even when Mail has not supplied the MIME file.
    const known = db
      .prepare('SELECT attachment_id,name FROM attachments WHERE message=? ORDER BY attachment_id')
      .all(r.rowid) as {
      attachment_id: string;
      name: string | null;
    }[];
    for (const item of known)
      if (!attachments.some((a) => a.partKey === item.attachment_id || a.partKey === '1.' + item.attachment_id)) {
        attachments.push({
          partKey: 'unresolved:' + item.attachment_id,
          filename: item.name ?? '',
          mimeType: 'application/octet-stream',
          disposition: 'attachment',
          contentId: null,
          size: null,
          bodyFormat: null,
          charset: null,
          locator: null,
        });
        attachmentCoverage = 'unknown';
      }
    return {
      source: 'apple-mail',
      nativeKey: String(r.rowid),
      messageId: String(r.rowid),
      sourceMessageId: r.messageId,
      storeKey: o.epoch,
      mailboxKey: r.mailboxUrl,
      rfcMessageId: r.rfcMessageId,
      threadId: r.conversationId,
      sentAt: r.sentAt,
      receivedAt: r.receivedAt,
      timestamp: r.receivedAt ?? r.sentAt,
      title: r.subject || null,
      preview: r.preview,
      participants: r.participants,
      context: classifyParticipants(
        r.participants.map((p) => p.value),
        { account: null, addresses: o.ownAddresses ?? [], personal: o.personalAddresses ?? [] },
        o.workDomains,
      ),
      body: '',
      bodyFormat: attachments.find((a) => a.bodyFormat)?.bodyFormat ?? 'text',
      bodyStatus,
      headers,
      attachments,
      attachmentCoverage,
      flags: r.flags,
      read: r.read,
      flagged: r.flagged,
      ...(r.rfcMessageId
        ? { deepLink: `message:%3C${encodeURIComponent(r.rfcMessageId.replace(/^<|>$/g, ''))}%3E` }
        : {}),
    };
  }
}
