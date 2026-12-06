/**
 * Obsidian requests beyond the shared source ones (add-obsidian-source): a
 * vault's privacy context (D100). Main owns the vault; no request names a path.
 */
import type { ConnectorState } from '../../shared/web/types.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type ObsidianRequest = keyof ReturnType<typeof createObsidianIpc>;

export interface ObsidianOperations {
  setContext(accountId: string, context: 'personal' | 'work' | 'ambiguous'): Promise<ConnectorState>;
  openInObsidian(recordId: string): Promise<{ ok: true } | { ok: false; error: string }>;
}

export function createObsidianIpc(ops: ObsidianOperations) {
  return {
    setObsidianVaultContext: (_e, accountId, context) => ops.setContext(accountId, context),
    openInObsidian: (_e, recordId) => ops.openInObsidian(recordId),
  } satisfies DomainHandlers;
}
