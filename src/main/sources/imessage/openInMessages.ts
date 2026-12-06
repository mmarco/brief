import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { Db } from '../../../db/index';
import { getSourceRecord } from '../../../db/source/sourceRecords';
import { getSourceConnection } from '../../../db/source/sourceAccounts';
import { chatRecordTarget } from '../../../db/chat/chatTargets';
import { getChatDraft } from '../../../db/chat/chatDrafts';
import type { ImessageHandoffAction, ImessageHandoffResult } from '../../../shared/web/imessageHandoff';

const execute = promisify(execFile);
type NativeLauncher = (file: string, args: string[]) => Promise<unknown>;

export async function launchMessages(run: NativeLauncher = (file, args) => execute(file, args)): Promise<void> {
  await run('/usr/bin/open', ['-b', 'com.apple.MobileSMS']);
}

/** Authorization is bounded to held identities. The native app owns reply selection. */
export async function openInMessages(
  db: Db,
  action: ImessageHandoffAction,
  deps: { launch?: () => Promise<void> } = {},
): Promise<ImessageHandoffResult> {
  let accountId: string;
  if (action.kind === 'reply') {
    const record = getSourceRecord(db, action.recordId);
    if (!record || record.kind !== 'imessage' || record.state !== 'live')
      throw new Error('imessage-handoff-unavailable');
    accountId = record.account_id;
    const target = chatRecordTarget(db, action.recordId);
    if (!target || target.conversation.source !== 'imessage' || target.conversation.accountId !== accountId)
      throw new Error('imessage-handoff-unavailable');
  } else if (action.kind === 'batch') {
    const batch = getImessageBatch(db, action.accountId, action.batchId);
    if (!batch) throw new Error('imessage-handoff-unavailable');
    accountId = batch.accountId;
  } else {
    const draft = getChatDraft(db, action.draftId);
    if (!draft || draft.source !== 'imessage' || draft.revision !== action.revision)
      throw new Error('imessage-handoff-unavailable');
    accountId = draft.accountId;
  }
  if (getSourceConnection(db, accountId).phase === 'deleting') throw new Error('imessage-handoff-unavailable');
  try {
    await (deps.launch ?? launchMessages)();
  } catch {
    throw new Error('imessage-handoff-open-failed');
  }
  return {
    state: 'opened-app',
    instruction:
      action.kind === 'reply'
        ? 'Choose this conversation and message in Messages to reply.'
        : action.kind === 'batch'
          ? 'Check this conversation in Messages before deciding whether to send again.'
          : 'Create the group in Messages. Your Brief draft stays here.',
  };
}
import { getImessageBatch } from '../../../db/imessage/imessageSendAttempts';
