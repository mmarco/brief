import type { DraftContact } from './contactMention.js';

/** State owned by one local navigation visit, never by a saved Ask chat. */
export type NavigationViewAnchor = {
  messageId: string;
  blockIndex: number;
  viewportTop: number;
};

export type AskNavigationSnapshot = {
  chatId: string | null;
  headId: string | null;
  draft: string;
  contact?: DraftContact | undefined;
  draftRevision: number;
  anchor: NavigationViewAnchor | null;
};

export const ASK_VISIT_SLOT = 'ask';

export function emptyAskSnapshot(chatId: string | null): AskNavigationSnapshot {
  return { chatId, headId: null, draft: '', draftRevision: 0, anchor: null };
}

export function editAskDraft(
  snapshot: AskNavigationSnapshot,
  draft: string,
  contact?: DraftContact,
): AskNavigationSnapshot {
  return {
    ...snapshot,
    draft,
    ...(contact || snapshot.contact ? { contact } : {}),
    draftRevision: snapshot.draftRevision + 1,
  };
}

/** Only the revision sent by this visit may be consumed by its acknowledgement. */
export function acceptAskSend(
  snapshot: AskNavigationSnapshot,
  sentRevision: number,
  chatId: string,
): AskNavigationSnapshot {
  return {
    ...snapshot,
    chatId,
    draft: snapshot.draftRevision === sentRevision ? '' : snapshot.draft,
    ...(snapshot.contact && snapshot.draftRevision === sentRevision ? { contact: undefined } : {}),
  };
}
