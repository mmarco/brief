/**
 * Microsoft requests beyond the shared source ones (add-microsoft-outlook-mail):
 * the admin-approval link a user copies to their IT team. No request carries a
 * token, and Brief never opens the link itself.
 */
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type MicrosoftRequest = keyof ReturnType<typeof createMicrosoftIpc>;

export interface MicrosoftOperations {
  /** The account's tenant link, or (null) the organization-wide link for a blocked sign-in. */
  approvalLink(accountKey: string | null, source: 'outlook-mail'): string;
}

export function createMicrosoftIpc(ops: MicrosoftOperations) {
  return {
    microsoftApprovalLink: (_e, key, source) => ops.approvalLink(key, source),
  } satisfies DomainHandlers;
}
