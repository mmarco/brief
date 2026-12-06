/** Renderer-safe descriptions of private Messages preparation and send state. */
export type ImessageSendService = 'imessage' | 'sms';
export interface ImessageConversationMember {
  handle: string;
  kind: 'email' | 'phone' | 'handle';
  value: string;
}
export type ImessageSendTarget =
  | {
      kind: 'conversation';
      guid: string;
      rowId: number | null;
      isGroup?: boolean;
      members?: ImessageConversationMember[];
    }
  | { kind: 'direct'; address: string };

export interface ImessageDraftPreparation {
  version: 1;
  draftRevision: number;
  target: ImessageSendTarget;
  service: ImessageSendService;
  /** A typed direct destination must be selected explicitly. */
  directApproved: boolean;
}

export interface ImessageFrozenFile {
  id: string;
  filename: string;
  bytes: number;
  sha256: string;
}

export interface ImessageSendSnapshot {
  accountId: string;
  draftId: string;
  revision: number;
  accountGeneration: number;
  storeIdentity: string;
  target: ImessageSendTarget;
  service: ImessageSendService;
  body: string;
  files: ImessageFrozenFile[];
}

export type ImessagePartState =
  'prepared' | 'dispatching' | 'accepted' | 'observed' | 'failed-before-dispatch' | 'uncertain' | 'cancelled';

export interface ImessageSendPart {
  id: string;
  batchId: string;
  index: number;
  kind: 'text' | 'file';
  state: ImessagePartState;
  predecessorId: string | null;
  nativeGuid: string | null;
  nativeRowId: number | null;
  errorCode: string | null;
  file: ImessageFrozenFile | null;
  createdAt: number;
  updatedAt: number;
}

export interface ImessageBatch {
  id: string;
  accountId: string;
  draftId: string;
  revision: number;
  service: ImessageSendService;
  target: ImessageSendTarget;
  body: string;
  files: ImessageFrozenFile[];
  createdAt: number;
  parts: ImessageSendPart[];
}

export interface ImessageBatchQuery {
  accountId: string;
  draftId?: string;
  conversationGuid?: string;
  cursor?: string;
  limit?: number;
}

export interface ImessageBatchPage {
  items: ImessageBatch[];
  nextCursor: string | null;
}
