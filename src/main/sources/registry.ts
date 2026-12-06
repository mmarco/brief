/**
 * The source registry (design.md Decision 6): one entry per SourceKind, with
 * the facts every caller needs and no behavior of its own. Behavior lives in
 * each SourceModule; buildSourceModules refuses a registry that misses one.
 */
import { restrictSourceModule } from '../platform/capabilities';
import { SOURCE_KINDS, type SourceKind } from '../../source/contract.js';
import { GOOGLE_PERMISSIONS_PAGE } from '../../connectors/gmail/auth.js';
import type { SourceModule } from './module.js';
import type { RetentionPorts } from '../sourceRetention.js';
import type { MigratedSource } from '../../db/source/sourceRetention.js';
import { MICROSOFT_REVOKE_URL } from '../../shared/web/microsoft.js';

export interface SourceFacts {
  /** Sources that share one credential and disconnect together. */
  readonly group: readonly SourceKind[];
  /** Where the user revokes the grant outside Brief. */
  readonly revokeUrl: string;
}

const GOOGLE_GROUP = [
  'gmail',
  'google-calendar',
  'google-contacts',
  'google-drive',
] as const satisfies readonly SourceKind[];
const PRIVACY = 'x-apple.systempreferences:com.apple.preference.security?';

export const SOURCE_FACTS: Record<SourceKind, SourceFacts> = {
  gmail: { group: GOOGLE_GROUP, revokeUrl: GOOGLE_PERMISSIONS_PAGE },
  'google-calendar': { group: GOOGLE_GROUP, revokeUrl: GOOGLE_PERMISSIONS_PAGE },
  'google-contacts': { group: GOOGLE_GROUP, revokeUrl: GOOGLE_PERMISSIONS_PAGE },
  'google-drive': { group: GOOGLE_GROUP, revokeUrl: GOOGLE_PERMISSIONS_PAGE },
  imessage: { group: ['imessage'], revokeUrl: `${PRIVACY}Privacy_AllFiles` },
  'apple-calendar': { group: ['apple-calendar'], revokeUrl: `${PRIVACY}Privacy_Calendars` },
  'apple-mail': { group: ['apple-mail'], revokeUrl: `${PRIVACY}Privacy_AllFiles` },
  'apple-notes': { group: ['apple-notes'], revokeUrl: `${PRIVACY}Privacy_AllFiles` },
  'apple-contacts': { group: ['apple-contacts'], revokeUrl: `${PRIVACY}Privacy_Contacts` },
  // Disconnect unlinks the device itself; there is no grant to revoke elsewhere.
  whatsapp: { group: ['whatsapp'], revokeUrl: '' },
  // Vaults in ~/Documents or iCloud Drive are read under Full Disk Access or macOS's folder grant.
  obsidian: { group: ['obsidian'], revokeUrl: `${PRIVACY}Privacy_AllFiles` },
  // Disconnect signs Brief's own Slack session out (D121); the user can also end it in Slack's account settings.
  slack: { group: ['slack'], revokeUrl: '' },
  // Each Microsoft source signs in on its own; a per-account link (personal or work) comes from the account's state.
  'outlook-mail': { group: ['outlook-mail'], revokeUrl: MICROSOFT_REVOKE_URL.work },
};

/**
 * The order boot resumes the 'planned' modules in, one after another; each
 * resumes separately, so one failure never stops the others.
 */
export const PLANNED_BOOT_ORDER = [
  'apple-contacts',
  'apple-calendar',
  'apple-mail',
  'apple-notes',
  'imessage',
] as const satisfies readonly SourceKind[];

export function isSourceKind(id: string): id is SourceKind {
  return (SOURCE_KINDS as readonly string[]).includes(id);
}

/** Refuse a registry that misses a kind or files a module under another kind. */
export function buildSourceModules(
  modules: Record<SourceKind, SourceModule>,
  platform: string = process.platform,
): Record<SourceKind, SourceModule> {
  for (const kind of SOURCE_KINDS) {
    const module = modules[kind];
    if (!module) throw new Error(`No source module for ${kind}`);
    if (module.kind !== kind) throw new Error(`Source module for ${kind} says it is ${module.kind}`);
    if (!module.retention) throw new Error(`Source module for ${kind} must supply retention parts`);
    if (!!module.resume !== !!module.boot) throw new Error(`Source module for ${kind} must name when boot resumes it`);
    if ((module.boot === 'planned') !== (PLANNED_BOOT_ORDER as readonly string[]).includes(kind))
      throw new Error(
        `Source module for ${kind} must ${module.boot === 'planned' ? 'be' : 'not be'} in PLANNED_BOOT_ORDER`,
      );
  }
  return Object.fromEntries(
    SOURCE_KINDS.map((kind) => [kind, restrictSourceModule(modules[kind], platform)]),
  ) as Record<SourceKind, SourceModule>;
}

/** What main adds to the modules' own retention parts: queue removal, scheduled checks and the worker's record deletion. */
export interface SharedRetentionPorts {
  removeScheduled?(source: MigratedSource, accountIds: readonly string[]): void;
  /** Abort and wait, bounded, for the source's scheduled checks before its own runs. */
  quiesceScheduled(source: MigratedSource, accountId?: string): Promise<void>;
  deleteRecords(source: MigratedSource, accountId: string): Promise<void>;
  /** After a successful release: settle the scope's waiting Delete from Brief jobs (erase-helper-cached-records). */
  afterRelease?: RetentionPorts['afterRelease'];
}

/** The ports src/main/sourceRetention.ts drives, each source's part taken from its module. */
export function retentionPortsFor(
  modules: Record<SourceKind, SourceModule>,
  shared: SharedRetentionPorts,
): RetentionPorts {
  const parts = (source: MigratedSource) => modules[source].retention;
  return {
    ...(shared.removeScheduled ? { removeScheduled: shared.removeScheduled } : {}),
    ...(shared.afterRelease ? { afterRelease: shared.afterRelease } : {}),
    async quiesce(source, accountId) {
      await shared.quiesceScheduled(source, accountId);
      await parts(source).quiesce(accountId);
    },
    release: (source, mode, replay, scope) => parts(source).release(mode, replay, scope),
    deleteRecords: shared.deleteRecords,
    cleanupFiles: (source, accountId) => parts(source).cleanupFiles(accountId),
    settle: async (source, accountId) => {
      await parts(source).settle?.(accountId);
    },
  };
}
