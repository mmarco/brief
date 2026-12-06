import { RootLink as Link } from '../../components/NavigationLink.js';
import { CHAT_SOURCES, isChatSource, type ChatSource } from '../../../../shared/web/chat';
import { useChatState } from '../../lib/chatState';
import { accountShown, toggleAccountChoice } from '../../lib/chatAccountChoice';
import { ChatSourceLogo } from '../../components/chat/ChatSourceLogo';
import { ChatSourceSelector, CHAT_SOURCE_LABELS, chatSettingsHref } from '../../components/chat/ChatSourceSelector';
import { ChatSourceNotice } from '../../components/chat/ChatSourceNotice';
export function ChatSourcesPage(): JSX.Element {
  const { navigation, summaries, ready, choose } = useChatState();
  // fix-chat-hidden-accounts: Chat saves the accounts the user hid, so an account connected later shows.
  const accounts = summaries
    .filter((s) => s.accountId && s.phase !== 'cleanup-pending' && isChatSource(s.source))
    .map((s) => ({ accountId: s.accountId!, source: s.source as ChatSource }));
  const toggleAccount = (id: string, source: ChatSource): void =>
    void choose(toggleAccountChoice(navigation, accounts, source, id));
  return (
    <main className="chat-page">
      <header className="chat-page-header">
        <h1>Chat sources</h1>
        <p>Choose the sources and accounts shown in Chat.</p>
        <ChatSourceSelector />
      </header>
      <div className="chat-page-content">
        {!ready && <p role="status">Loading sources…</p>}
        {CHAT_SOURCES.map((source) => (
          <section className="chat-source-section" key={source}>
            <h2>
              <ChatSourceLogo source={source} size={24} />
              {CHAT_SOURCE_LABELS[source]}
            </h2>
            {summaries
              .filter((s) => s.source === source && s.accountId)
              .map((summary) => (
                <div className="chat-account-choice" key={summary.accountId!}>
                  <label>
                    <input
                      type="checkbox"
                      checked={accountShown(navigation, source, summary.accountId!)}
                      disabled={summary.phase === 'cleanup-pending'}
                      onChange={() => toggleAccount(summary.accountId!, source)}
                    />
                    <span>{summary.label}</span>
                  </label>
                  <ChatSourceNotice source={source} summary={summary} />
                </div>
              ))}
            {!summaries.some((s) => s.source === source && s.accountId) && (
              <p>
                No account connected. <Link to={chatSettingsHref(source)}>Connect {CHAT_SOURCE_LABELS[source]}</Link>
              </p>
            )}
            <Link to={chatSettingsHref(source)}>
              {source === 'slack'
                ? 'Choose conversations, sign in or manage workspaces'
                : source === 'whatsapp'
                  ? 'Link a number or manage imports'
                  : 'Review Messages access and imports'}
            </Link>
          </section>
        ))}
        <div className="chat-source-section">
          <h2>
            <ChatSourceLogo source="teams" size={24} />
            MS Teams
          </h2>
          <p>Not available yet.</p>
        </div>
        <p className="muted">Chat filters change what you see here. Main Search and Brief Ask remain across the app.</p>
      </div>
    </main>
  );
}
