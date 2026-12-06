/**
 * The account checkboxes on the Chat sources page (fix-chat-hidden-accounts D4). Chat saves the accounts the user
 * hid, so an account connected later shows. These functions state only what the user asked for; main owns the rule
 * that keeps the choice whole (a source whose accounts are all hidden is deselected).
 */
import type { ChatNavigationChoice, ChatSource } from '../../../shared/web/chat';

/** An account lists in the Chat rail when its source is selected and the user has not hidden it. */
export const accountShown = (navigation: ChatNavigationChoice, source: ChatSource, accountId: string): boolean =>
  navigation.sources.includes(source) && !navigation.hiddenAccountIds.includes(accountId);

/** The choice after the user toggles one account. `accounts` are the connected accounts the page lists. */
export function toggleAccountChoice(
  navigation: ChatNavigationChoice,
  accounts: ReadonlyArray<{ accountId: string; source: ChatSource }>,
  source: ChatSource,
  accountId: string,
): ChatNavigationChoice {
  const { mode, sources, hiddenAccountIds } = navigation;
  if (accountShown(navigation, source, accountId))
    return { mode, sources, hiddenAccountIds: [...hiddenAccountIds, accountId] };
  if (sources.includes(source))
    return { mode, sources, hiddenAccountIds: hiddenAccountIds.filter((id) => id !== accountId) };
  // The source was not selected: the tick shows this one account, so its other accounts become hidden.
  const others = accounts.filter((a) => a.source === source && a.accountId !== accountId).map((a) => a.accountId);
  return {
    mode,
    sources: [...sources, source],
    hiddenAccountIds: [...hiddenAccountIds.filter((id) => !others.includes(id)), ...others],
  };
}
