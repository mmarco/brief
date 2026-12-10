/**
 * The Apple upgrade (add-browser-session-sources D9 step 5). The 4 Apple sources move from the local readers to the
 * iCloud session, and the owner decided that their earlier local data is deleted, not kept:
 *
 * 1. The upgrade notice names the Apple sources that lose their earlier local records and accounts. Nothing is removed
 *    before the notice shows (the durable step `apple-notice-shown`).
 * 2. The removal is one Delete through the existing source-scoped deletion (`acceptSourceRetention` and the retention
 *    owner's worker deletion), as an explicit Delete of each source does. It is durable: the accepted operation is in
 *    the retention journal, and boot replays it before anything acquires.
 * 3. Stars, attention choices and drafts follow the record-lifecycle rules of that Delete.
 * 4. An iCloud import of a source starts only after its own removal completes (`appleImportAllowed`).
 *
 * Scope: only Brief's own records and accounts of the 4 Apple sources. Nothing in the Mail, Notes, Contacts or Calendar apps, at Apple, or
 * of another source changes.
 */
import type { Db } from '../../db/index';
import { markUpgradeStep, upgradeStepDone } from '../../db/browser/browserUpgradeSteps';
import { retentionOperations } from '../../db/source/sourceRetentionOperations';
import {
  acceptSourceRetention,
  migratedAccounts,
  sourceDeletionPending,
  type MigratedSource,
} from '../../db/source/sourceRetention';
import {
  BROWSER_APPLE_SOURCES,
  type BrowserAppleSource,
  type BrowserUpgradeNotice,
} from '../../shared/web/browserSession';
import { repairCandidates } from './repairIpc';

/** The Apple sources whose earlier local data the upgrade removes, in Settings order. */
export const APPLE_SOURCES = BROWSER_APPLE_SOURCES satisfies readonly MigratedSource[];
export type AppleSource = BrowserAppleSource;

export function isAppleSource(source: string): source is AppleSource {
  return (APPLE_SOURCES as readonly string[]).includes(source);
}

export const APPLE_NOTICE_STEP = 'apple-notice-shown';
const APPLE_REMOVAL_ACCEPTED_STEP = 'apple-local-removal-accepted';
export const appleRemovalStep = (source: AppleSource): string => `apple-local-removal:${source}`;

/** What the upgrade notice names: the Apple sources that hold earlier local accounts. */
export interface AppleUpgradeNotice {
  sources: AppleSource[];
}

function holding(db: Db): AppleSource[] {
  return APPLE_SOURCES.filter((source) => migratedAccounts(db, source).length > 0);
}

/** The pending retention operations of an Apple source, by identity. */
function pendingAppleOperations(db: Db): string[] {
  const apple = new Set<string>(APPLE_SOURCES);
  return [
    ...new Set(
      retentionOperations(db)
        .filter((op) => apple.has(op.source))
        .map((op) => op.operationId),
    ),
  ];
}

/** The upgrade notice to show, or null when it showed or nothing is to remove. */
export function appleUpgradeNotice(db: Db): AppleUpgradeNotice | null {
  if (upgradeStepDone(db, APPLE_NOTICE_STEP)) return null;
  if (upgradeStepDone(db, APPLE_REMOVAL_ACCEPTED_STEP)) return null;
  const sources = holding(db);
  return sources.length > 0 ? { sources } : null;
}

/** The user saw the upgrade notice: the removal can start. */
export function markAppleNoticeShown(db: Db, at: number): void {
  markUpgradeStep(db, APPLE_NOTICE_STEP, at);
}

/**
 * Main's upgrade notice (D9): the Apple sources whose earlier local data goes, and how many accounts sign in again
 * through Repair sign-ins (D17). It also records that Settings showed the notice, which `runAppleLocalRemoval` waits
 * for.
 */
export function createUpgradeNotice(o: { db(): Db | undefined; now(): number }) {
  let shown!: () => void;
  const whenShown = new Promise<void>((resolve) => (shown = resolve));
  return {
    notice: (): BrowserUpgradeNotice | null => {
      const db = o.db();
      if (!db) return null;
      const appleSources = appleUpgradeNotice(db)?.sources ?? [];
      const signInAgain = repairCandidates(db).filter((candidate) => candidate.state === 'sign-in-again').length;
      return appleSources.length > 0 || signInAgain > 0 ? { appleSources, signInAgain } : null;
    },
    markShown: (): void => {
      const db = o.db();
      if (!db) return;
      markAppleNoticeShown(db, o.now());
      shown();
    },
    whenShown: (): Promise<void> => whenShown,
  };
}

/**
 * False while the removal of `source`'s earlier local data is not complete. Every import of that source waits until
 * then.
 */
export function appleImportAllowed(db: Db, source: AppleSource): boolean {
  return upgradeStepDone(db, appleRemovalStep(source));
}

export interface AppleLocalRemovalDeps {
  db: Db;
  now(): number;
  /** Settles when the user saw the upgrade notice (`markAppleNoticeShown`). It never settles before. */
  noticeShown(): Promise<void>;
  /** Runs one accepted retention operation through the retention owner, as Retry in Settings does. */
  retry(operationId: string): Promise<'complete' | 'pending' | 'unavailable'>;
}

/**
 * Removes the earlier local records and accounts of the 4 Apple sources, once. It waits for the notice, accepts one
 * Delete of every Apple source that holds an account, and runs it. A stop leaves the accepted Delete in the retention
 * journal: boot replays it, and the next call completes the steps.
 */
export async function runAppleLocalRemoval(deps: AppleLocalRemovalDeps): Promise<void> {
  const { db } = deps;
  if (APPLE_SOURCES.every((source) => upgradeStepDone(db, appleRemovalStep(source)))) return;

  if (!upgradeStepDone(db, APPLE_REMOVAL_ACCEPTED_STEP)) {
    if (holding(db).length > 0 && !upgradeStepDone(db, APPLE_NOTICE_STEP)) {
      await deps.noticeShown();
      if (!upgradeStepDone(db, APPLE_NOTICE_STEP)) return;
    }
    // An earlier Disconnect of an Apple source that is still pending finishes first: its scope stays as accepted.
    for (const id of pendingAppleOperations(db)) await deps.retry(id);
    if (pendingAppleOperations(db).length > 0) return;
    // Immediate: it reads, then writes; the write lock comes first (review 14.1, finding 12).
    db.transaction(() => {
      const sources = holding(db);
      if (sources.length > 0) acceptSourceRetention(db, sources, 'delete');
      markUpgradeStep(db, APPLE_REMOVAL_ACCEPTED_STEP, deps.now());
    }).immediate();
  }

  for (const id of pendingAppleOperations(db)) await deps.retry(id);
  const pending = new Set(retentionOperations(db).map((op) => op.source));
  for (const source of APPLE_SOURCES)
    if (!pending.has(source) && !sourceDeletionPending(db, source))
      markUpgradeStep(db, appleRemovalStep(source), deps.now());
}
