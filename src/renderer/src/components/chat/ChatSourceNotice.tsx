import { RootLink as Link } from '../NavigationLink.js';
import type { InspectionSummary } from '../../../../shared/web/sourceInspection';
import type { ChatSource, SourceConversation } from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import { slackCoverageState } from '../../pages/ContentBrowserPage';
import { chatSettingsHref, CHAT_SOURCE_LABELS } from './ChatSourceSelector';
import { isFailureCode, rowFailure } from '../../../../shared/web/sourceFailureCodes';
import { setAsideFragment, sourceFailureText } from '../../../../shared/web/sourceFailureCopy';
/**
 * Why a Slack conversation is set aside, with what Brief keeps. Slack's own refusal names Slack's code; a failure of
 * Brief's read (make-source-imports-resilient 9.2) is in plain words only.
 */
function refusalSentence(code: string): string {
  const kept = 'Its committed history is retained; new messages may be missing.';
  if (code === 'slack-conversation-unavailable') return `Slack did not answer for this conversation. ${kept}`;
  if (isFailureCode(code)) return `Brief could not read this conversation from Slack. ${kept}`;
  return `Slack refused this conversation (${code}). ${kept}`;
}
export function chatCoverageLine(summary: InspectionSummary): string {
  if (summary.phase === 'cleanup-pending')
    return 'Imported messages and local work are being removed. They are hidden while cleanup finishes.';
  if (summary.source === 'slack') return slackCoverageState(summary, Date.now());
  if (!summary.enabled)
    return summary.accountId
      ? 'Disconnected. Imported messages and local drafts are retained.'
      : 'Connect this source in Settings to import conversations.';
  if (summary.phase === 'importing' || summary.phase === 'interrupted')
    return 'Import is incomplete. Only committed messages are shown.';
  if (summary.phase === 'not-imported') return 'No completed import yet. Check this source in Settings.';
  if (summary.history && summary.history.pending + summary.history.unanswered > 0)
    return 'Older history is still waiting for your phone. This conversation may be incomplete.';
  return `${summary.count.toLocaleString()} imported messages${summary.lowerBound ? ` · Import window starts ${new Date(summary.lowerBound).toLocaleDateString()}` : ''}.`;
}
export function ChatSourceNotice({
  source,
  summary,
  conversation,
}: {
  source: ChatSource;
  summary: InspectionSummary | null;
  conversation?: SourceConversation | undefined;
}): JSX.Element {
  const { statuses } = useChatState(),
    status = statuses.find((s) => s.id === source);
  const line =
    status?.status === 'permission-denied'
      ? 'Permission is needed to read new messages. Imported messages remain available; review access in Settings.'
      : summary
        ? chatCoverageLine(summary)
        : 'Source status unavailable.';
  // The current failure of the last run, from the sync status, in the catalog's words: never a code. A run that failed
  // with an item code is stuck too (make-source-imports-resilient D10, D11, review M6).
  const failure = rowFailure(summary?.failureCode);
  return (
    <aside className="chat-source-notice" aria-label="Import coverage">
      {!conversation && (
        <p>
          <strong>
            {CHAT_SOURCE_LABELS[source]}
            {summary?.accountId && summary.label ? ` · ${summary.label}` : ''}
          </strong>
        </p>
      )}
      <p>
        {line}
        {conversation?.archived ? ' This conversation is archived.' : ''}
        {conversation && !conversation.selected
          ? ' This conversation is no longer selected for import; its stored history remains available.'
          : ''}
        {conversation?.unavailable ? ' The source no longer exposes this conversation.' : ''}
        {conversation?.refusal ? ` ${refusalSentence(conversation.refusal.code)}` : ''}
      </p>
      {!conversation && summary?.slack?.refused?.count ? (
        <p>
          {setAsideFragment({ conversation: summary.slack.refused.count }, 'slack')}. Brief tries them again later, and
          the Slack row in Settings shows the count.
        </p>
      ) : null}
      {failure ? <p role="status">{sourceFailureText(failure, source, { run: true })}</p> : null}
      {!failure && status?.status === 'error' ? <p role="status">Source check needs attention.</p> : null}
      <Link to={chatSettingsHref(source)}>Source settings</Link>
    </aside>
  );
}
