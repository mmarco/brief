/**
 * One Obsidian check of one vault, in the backfill worker (add-obsidian-source
 * D95): the connector walks and reads; this driver owns what needs the
 * database. Each note's file-list row commits with the note; stored notes the
 * walk no longer finds are republished as removed only after a complete walk
 * of an accessible, same-inode vault that saw at least one note (D98); notes
 * Obsidian now excludes are republished as excluded (D102); links re-resolve
 * from stored text (D97). The vault is never written.
 */
import { randomUUID } from 'node:crypto';
import type { Db } from '../db';
import type { RunBackfillResult } from './workers/backfill-protocol.js';
import { getSourceAccount, getSourceConnection, beginSourceOperation } from '../db/source/sourceAccounts';
import { sourceCheckpoint } from '../db/source/sourceSync';
import { setAsideKeys, setAsidePorts } from '../db/source/sourceSetAside';
import { readSourceRecords } from '../db/source/sourceRecords';
import { SourceIngestion } from '../index/sourceIngestion';
import { requireSource, SourceContractError, type SourceEnvelope } from '../source/contract';
import { acceptPages, budgetAndBarriers, runExclusive } from '../index/sourceStream';
import {
  deleteObsidianFiles,
  obsidianCheckRepository,
  obsidianFileList,
  obsidianRemovedByPath,
  obsidianRepository,
  obsidianNotesToRelabel,
  obsidianVaultCounts,
  obsidianVault,
  resolveObsidianLinks,
  setObsidianAccountState,
  setObsidianExclusions,
  writeObsidianFileRows,
  type ObsidianAccessState,
} from '../db/obsidian/obsidian';
import { compileExclusions } from '../shared/web/obsidianMarkdown';
import { nodeObsidianFs, type ObsidianFs } from '../connectors/obsidian/fs';
import { readExcludedFiles } from '../connectors/obsidian/exclusions';
import { ObsidianSourceConnector, OBSIDIAN_STREAM, assertVaultRoot } from '../connectors/obsidian/source-connector';
import type { ObsidianPayload } from '../connectors/obsidian/source-mapper';

export interface ObsidianRunOptions {
  accountId: string;
  /** The generation the request was made for; a newer one refuses it (a Disconnect or Reimport came between). */
  generation?: number;
  signal: AbortSignal;
  maxCommittedPages?: number;
  fs?: ObsidianFs;
  now?: () => number;
  timeZone?: string;
  mintKey?: () => string;
  beforeAccept?: (e: SourceEnvelope) => Promise<void>;
  afterAccept?: (e: SourceEnvelope, committed: boolean) => Promise<void>;
}

/** The access errors a check stops on, as the state each leaves the account in. */
const ACCESS: Record<string, ObsidianAccessState> = {
  'obsidian-permission-needed': 'permission-needed',
  'obsidian-vault-unavailable': 'unavailable',
  'obsidian-vault-replaced': 'replaced',
};
export const obsidianAccessOf = (code: string): ObsidianAccessState | undefined => ACCESS[code];

/** The stored payload of a live note, republished removed or excluded; its first removal time stays. */
function republished(
  db: Db,
  accountId: string,
  nativeKey: string,
  reason: 'missing' | 'excluded',
  now: number,
): ObsidianPayload | null {
  const record = readSourceRecords(db, accountId, [nativeKey]).get(nativeKey);
  if (!record || record.state !== 'live') return null;
  const stored = obsidianRepository.readStored(db, record);
  if (!stored || stored.payload.source !== 'obsidian') return null;
  const p = stored.payload;
  return { ...p, removedAt: p.removedReason === reason ? p.removedAt : now, removedReason: reason };
}

export function runObsidianSource(db: Db, o: ObsidianRunOptions): Promise<RunBackfillResult> {
  return runExclusive(db, o.accountId, 'obsidian-check-already-running', async () => {
    const start = Date.now();
    const now = o.now ?? Date.now;
    const fs = o.fs ?? nodeObsidianFs;
    o.signal.throwIfAborted();
    requireSource(getSourceAccount(db, o.accountId).source === 'obsidian', 'source-mismatch');
    let c = getSourceConnection(db, o.accountId);
    requireSource(c.enabled, 'obsidian-account-disabled');
    requireSource(o.generation === undefined || c.generation === o.generation, 'stale-generation');
    const vault = obsidianVault(db, o.accountId);
    requireSource(vault, 'obsidian-vault-unbound');
    const binding = { device: vault.device, inode: vault.inode };

    // An unreadable, missing or replaced vault changes nothing but its state.
    const recordAccess = (error: unknown): never => {
      const access = error instanceof SourceContractError ? obsidianAccessOf(error.code) : undefined;
      if (access)
        setObsidianAccountState(
          db,
          o.accountId,
          { access_state: access, error_code: (error as SourceContractError).code },
          now(),
        );
      throw error;
    };
    try {
      assertVaultRoot(vault.path, binding, fs);
    } catch (error) {
      recordAccess(error);
    }

    // Obsidian's Excluded files: the file as written now, or the last list applied (D102).
    const settings = readExcludedFiles(vault.path, fs);
    const filters =
      settings.state === 'ok'
        ? settings.filters
        : settings.state === 'missing'
          ? []
          : (JSON.parse(vault.exclusions_json) as string[]);
    const exclusions = compileExclusions(filters);
    if (settings.state !== 'failed') setObsidianExclusions(db, o.accountId, filters);

    const pending = new Map<
      string,
      Parameters<typeof writeObsidianFileRows>[2][number] & { replaces: string | null }
    >();
    const written = new Set<string>();
    const repository = obsidianCheckRepository({ get: (key) => pending.get(key) }, written);
    const ingest = new SourceIngestion(
      db,
      { obsidian: repository },
      { limits: { records: 200, bytes: 36 * 1024 * 1024 }, now },
    );
    ingest.recover(o.accountId);
    c = getSourceConnection(db, o.accountId);
    const checkpoint = sourceCheckpoint(db, o.accountId, OBSIDIAN_STREAM) as { phase?: string } | null;
    if (c.ingestion_status !== 'active' || c.stream_id !== OBSIDIAN_STREAM || checkpoint?.phase === 'done')
      c = beginSourceOperation(db, o.accountId, OBSIDIAN_STREAM);

    const connector = new ObsidianSourceConnector({
      root: vault.path,
      binding,
      accountId: o.accountId,
      accountKey: getSourceAccount(db, o.accountId).account_key,
      context: vault.context,
      generation: c.generation,
      operationId: c.ingestion_operation_id!,
      sequence: c.last_sequence,
      stored: obsidianFileList(db, o.accountId),
      removedByPath: obsidianRemovedByPath(db, o.accountId),
      excluded: (path) => exclusions.test(path),
      signal: o.signal,
      fs,
      ...(o.mintKey ? { mintKey: o.mintKey } : {}),
      ...(o.timeZone ? { timeZone: o.timeZone } : {}),
      // The set-aside notes and folders (make-source-imports-resilient 15.5): a due path is read again.
      ...setAsidePorts(db, o.accountId, now),
      setAsideKeys: (kind) => setAsideKeys(db, o.accountId, kind),
      finalPayloads: (outcome) => {
        const at = now();
        const out: ObsidianPayload[] = [];
        for (const key of outcome.excludedNotes) {
          const p = republished(db, o.accountId, key, 'excluded', at);
          if (p) out.push(p);
        }
        // Absence is evidence only after a complete walk that saw a note (D98).
        if (outcome.complete && outcome.notesSeen > 0)
          for (const m of outcome.missingNotes) {
            const p = republished(db, o.accountId, m.nativeKey, 'missing', at);
            if (p) out.push(p);
          }
        return out;
      },
    });
    const walk = await acceptPages(ingest, connector.backfill(), {
      signal: o.signal,
      ...budgetAndBarriers(o),
      // The file rows of the page being committed are the connector's.
      guard: () => {
        pending.clear();
        for (const [k, v] of connector.pendingFiles) pending.set(k, v);
      },
    }).catch(recordAccess);
    const outcome = connector.outcome;
    // Rows that commit on their own: other files, excluded paths, same-bytes re-reads, gone files.
    db.transaction(() => {
      writeObsidianFileRows(db, o.accountId, outcome.fileRows);
      deleteObsidianFiles(db, o.accountId, outcome.goneFiles);
      if (outcome.complete && outcome.notesSeen > 0 && outcome.finished)
        deleteObsidianFiles(
          db,
          o.accountId,
          outcome.missingNotes.map((m) => m.path),
        );
    }).immediate();
    resolveObsidianLinks(db, o.accountId, { names: outcome.changedNames, records: written });
    const counts = obsidianVaultCounts(db, o.accountId);
    const done = outcome.finished && !walk.yielded;
    setObsidianAccountState(
      db,
      o.accountId,
      {
        access_state: 'connected',
        error_code: outcome.blocked ? 'obsidian-folder-blocked' : null,
        note_count: counts.notes,
        file_count: counts.files,
        invalid_exclusions_json: JSON.stringify(exclusions.invalid),
        ...(done ? { last_walk_at: now() } : {}),
      },
      now(),
    );
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: walk.seen,
      contactsSeen: 0,
      durationMs: Date.now() - start,
      accountOutcomes: [
        {
          accountId: o.accountId,
          generation: c.generation,
          state: walk.yielded ? 'yielded' : 'completed',
          ...(done ? { checkedAt: now() } : {}),
        },
      ],
      yielded: walk.yielded,
    };
  });
}

export interface ObsidianRelabelOptions {
  accountId: string;
  /** As ObsidianRunOptions.generation. */
  generation?: number;
  signal: AbortSignal;
  maxCommittedPages?: number;
  afterAccept?: (e: SourceEnvelope, committed: boolean) => Promise<void>;
}
const RELABEL_PAGE = 50;

/**
 * The vault's context changed (D100): republish every stored note, removed
 * ones included, with the new context, in bounded pages through the normal
 * ingestion, so revisions and projection stay consistent. No vault file is
 * read, and since context is not indexed text, chunks and vectors stay.
 */
export function runObsidianRelabel(db: Db, o: ObsidianRelabelOptions): Promise<RunBackfillResult> {
  return runExclusive(db, o.accountId, 'obsidian-check-already-running', async () => {
    const start = Date.now();
    o.signal.throwIfAborted();
    const vault = obsidianVault(db, o.accountId);
    requireSource(vault, 'obsidian-vault-unbound');
    const written = new Set<string>();
    const ingest = new SourceIngestion(
      db,
      { obsidian: obsidianCheckRepository({ get: () => undefined }, written) },
      { limits: { records: 200, bytes: 36 * 1024 * 1024 } },
    );
    ingest.recover(o.accountId);
    let c = getSourceConnection(db, o.accountId);
    requireSource(o.generation === undefined || c.generation === o.generation, 'stale-generation');
    const checkpoint = sourceCheckpoint(db, o.accountId, OBSIDIAN_STREAM) as { phase?: string } | null;
    if (c.ingestion_status !== 'active' || c.stream_id !== OBSIDIAN_STREAM || checkpoint?.phase === 'done')
      c = beginSourceOperation(db, o.accountId, OBSIDIAN_STREAM);
    const operationId = c.ingestion_operation_id!;
    let sequence = c.last_sequence;
    const context = vault.context;
    async function* pages(): AsyncIterable<SourceEnvelope> {
      let after = '';
      for (;;) {
        // Notes still under another context, in id order; a relabelled note leaves the set.
        const records = obsidianNotesToRelabel(db, o.accountId, context, after, RELABEL_PAGE);
        if (!records.length) break;
        after = records.at(-1)!.id;
        const mutations = records.flatMap((record) => {
          const stored = obsidianRepository.readStored(db, record);
          return stored && stored.payload.source === 'obsidian'
            ? [{ type: 'upsert' as const, payload: { ...stored.payload, context } }]
            : [];
        });
        yield {
          contractVersion: 1,
          source: 'obsidian',
          accountId: o.accountId,
          streamId: OBSIDIAN_STREAM,
          ingestionOperationId: operationId,
          generation: c.generation,
          batchId: randomUUID(),
          sequence: ++sequence,
          checkpoint: { version: 1, phase: 'walk' },
          type: 'batch',
          terminal: false,
          mutations,
        };
      }
      yield {
        contractVersion: 1,
        source: 'obsidian',
        accountId: o.accountId,
        streamId: OBSIDIAN_STREAM,
        ingestionOperationId: operationId,
        generation: c.generation,
        batchId: randomUUID(),
        sequence: ++sequence,
        checkpoint: { version: 1, phase: 'done' },
        type: 'batch',
        terminal: true,
        mutations: [],
      };
    }
    const walk = await acceptPages(ingest, pages(), { signal: o.signal, ...budgetAndBarriers(o) });
    return {
      batchesProcessed: walk.batchesProcessed,
      contentSeen: walk.seen,
      contactsSeen: 0,
      durationMs: Date.now() - start,
      yielded: walk.yielded,
    };
  });
}
