import { createContext } from 'react';
import type { DraftContact } from './contactMention';
import type { SourceKind } from '../../../shared/web/sourceDescriptors';
/** The mounted record reader supplies its source, so suggestions need no second record read. */
export const AssistantScreenSource = createContext<(source: SourceKind | null) => void>(() => {});
/** A user-initiated handoff prepares a question locally. It never calls Ask or a provider. */
export interface AssistantDraft {
  id: string;
  accountId: string | null;
  title: string;
  source: string;
  question: string;
}
export const ASSISTANT_DRAFT_EVENT = 'brief:assistant-draft';
export type AssistantSearchRequest =
  { chatId: string } | { chatId: null; question: string; contact?: DraftContact | undefined };
export const ASSISTANT_SEARCH_EVENT = 'brief:assistant-search';
export function openAssistantSearch(request: AssistantSearchRequest): void {
  window.dispatchEvent(new CustomEvent(ASSISTANT_SEARCH_EVENT, { detail: request }));
}
export function prepareAssistantDraft(draft: AssistantDraft): void {
  window.dispatchEvent(new CustomEvent(ASSISTANT_DRAFT_EVENT, { detail: draft }));
}
