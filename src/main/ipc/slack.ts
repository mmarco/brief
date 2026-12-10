/**
 * Slack requests beyond the shared source ones (add-slack-source): the channel picker, the selection, the import window
 * and Free up space. No request or reply carries a session or a path.
 */
import type { ConnectorState } from '../../shared/web/types.js';
import type { SlackPicker } from '../../shared/web/slack.js';
import type { DomainHandlers } from './registry.js';

/** The requests this module answers, derived from its handler object (no hand-kept list). */
export type SlackRequest = keyof ReturnType<typeof createSlackIpc>;

export interface SlackOperations {
  sendAction?(
    action: import('../../shared/web/slackSend').SlackSendAction,
  ): Promise<import('../../shared/web/slackSend').SlackSendAttempt>;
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
    getSlackPicker: (_e, accountId) => ops.picker(accountId),
    refreshSlackPicker: (_e, accountId, part) => ops.refreshPicker(accountId, part),
    setSlackSelection: (_e, accountId, choices) => ops.setSelection(accountId, choices),
    setSlackWindow: (_e, accountId, days) => ops.setWindow(accountId, days),
    freeSlackFiles: (_e, accountId) => ops.freeFiles(accountId),
  } satisfies DomainHandlers;
}
