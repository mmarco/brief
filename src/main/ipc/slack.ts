/**
 * Slack requests beyond the shared source ones (add-slack-source): a pasted
 * sign-in link, a pasted session (D116), the channel picker, the selection,
 * the import window and Free up space. Main owns the session: only
 * `slackSignInWithSession` carries a token and cookie, into main, once; no
 * reply or event carries one back, and no request carries a path.
 */
import type { ConnectorState } from '../../shared/web/types.js';
import type { SlackPicker } from '../../shared/web/slack.js';
import { SourceContractError } from '../../source/contract.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type SlackRequest = keyof ReturnType<typeof createSlackIpc>;

/** Options of a sign-in that does not open the window (D116). */
export interface SlackSessionSignIn {
  signInId: string;
  accountKey?: string;
  backfillDays?: number;
}

/** The sign-in options the contract parsed, without absent fields. */
function signInOptions(o: {
  signInId: string;
  accountKey?: string | undefined;
  backfillDays?: number | undefined;
}): SlackSessionSignIn {
  return {
    signInId: o.signInId,
    ...(o.accountKey !== undefined ? { accountKey: o.accountKey } : {}),
    ...(o.backfillDays !== undefined ? { backfillDays: o.backfillDays } : {}),
  };
}

export interface SlackOperations {
  sendAction?(
    action: import('../../shared/web/slackSend').SlackSendAction,
  ): Promise<import('../../shared/web/slackSend').SlackSendAttempt>;
  signInLink(url: string): { ok: boolean };
  /** Connect Slack through the shared Connect path (retention fence, epoch), with a session or the browser sign-in instead of the window. */
  connect(
    options: SlackSessionSignIn & ({ slackSession: { token: string; cookie: string } } | { slackBrowser: true }),
  ): Promise<ConnectorState>;
  /** The `.env` session in a dev build (devSession.ts), else null. */
  devSession(): { token: string; cookie: string } | null;
  picker(accountId: string, includeRows?: boolean): SlackPicker | Promise<SlackPicker>;
  refreshPicker(accountId: string, part: 'catalog' | 'suggestions'): SlackPicker;
  setSelection(
    accountId: string,
    choices: ReadonlyArray<{ conversationId: string; selected: boolean }>,
  ): ConnectorState;
  setWindow(accountId: string, days: number): ConnectorState;
  freeFiles(accountId: string): Promise<{ files: number; bytes: number }>;
}

export function createSlackIpc(ops: SlackOperations) {
  return {
    slackSignInLink: (_e, url) => ops.signInLink(url),
    slackSignInWithSession: (_e, { token, cookie, ...options }) =>
      ops.connect({ ...signInOptions(options), slackSession: { token, cookie } }),
    slackSignInWithDevSession: (_e, options) => {
      const session = ops.devSession();
      if (!session) throw new SourceContractError('slack-dev-session-unavailable');
      return ops.connect({ ...signInOptions(options), slackSession: session });
    },
    slackSignInWithBrowser: (_e, options) => ops.connect({ ...signInOptions(options), slackBrowser: true }),
    getSlackDevSession: () => ({ available: ops.devSession() !== null }),
    getSlackPicker: (_e, accountId) => ops.picker(accountId),
    refreshSlackPicker: (_e, accountId, part) => ops.refreshPicker(accountId, part),
    setSlackSelection: (_e, accountId, choices) => ops.setSelection(accountId, choices),
    setSlackWindow: (_e, accountId, days) => ops.setWindow(accountId, days),
    freeSlackFiles: (_e, accountId) => ops.freeFiles(accountId),
  } satisfies DomainHandlers;
}
