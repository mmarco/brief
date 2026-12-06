import type { ImessageStoreBinding } from '../../db/imessage/imessageSendAttempts';

export type ImessageSendWork =
  { action: 'execute'; partId: string; authorizationId: string } | { action: 'check'; partId: string };
export interface ImessageExecutionContext extends ImessageStoreBinding {
  chatDbPath: string;
  binaryPath: string;
  draftFileRoot: string;
  fixture: boolean;
  region: string;
}
