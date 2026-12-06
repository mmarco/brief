/**
 * /cited/:chatId?thread=<itemId> — the record a citation in the Assistant dock names, in the main area beside the dock
 * (assistant-dock "A dock citation opens the cited record beside the dock"; refine-dock-citations-and-inbox-controls D2).
 *
 * The page is the shared `AskThreadPane` and nothing else: the same Ask thread bridge, authority checks, reader, target
 * scroll and temporary highlight as the Assistant page's right pane. It holds no Ask session. It reads the chat only to
 * know the head the bridge checks and whether the cited copy is on the shown branch, and reads again when the chat
 * changes (a follow-up or a branch switch in the dock moves the head). It sends no question.
 */
import { useEffect, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import type { ChatView } from '../../../shared/web/types.js';
import { AskThreadPane } from '../components/ask/AskThreadPane';
import { Button } from '../components/ui/button';
import { brief } from '../lib/brief.js';
import { useNavigationNavigate, useOptionalNavigationHistory } from '../lib/navigationHistoryContext.js';
import '../styles/inbox.css';
import '../styles/ask.css';

/** A stream sends many deltas; the chat is read again at most this often for them. */
const DELTA_REREAD_MS = 2000;

export function CitedSourcePage(): JSX.Element {
  const { chatId = '' } = useParams<{ chatId: string }>();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const itemId = params.get('thread');
  const recordId = params.get('threadRecord');
  const navigateUpdate = useNavigationNavigate('update');
  const navigateRoot = useNavigationNavigate('root');
  const navigation = useOptionalNavigationHistory();
  const [state, setState] = useState<{ chatId: string; view: ChatView | null; failed: boolean } | null>(null);
  const [reads, setReads] = useState(0);
  const lastRead = useRef(0);

  useEffect(() => {
    let live = true;
    lastRead.current = Date.now();
    void brief()
      .getChat(chatId)
      .then((view) => {
        if (live) setState({ chatId, view, failed: false });
      })
      .catch(() => {
        // A failed re-read keeps the view that is shown; a failed first read says so.
        if (live)
          setState((shown) => (shown?.chatId === chatId && shown.view ? shown : { chatId, view: null, failed: true }));
      });
    return () => {
      live = false;
    };
  }, [chatId, reads]);

  useEffect(() => {
    const again = (): void => setReads((n) => n + 1);
    const forChat = (event: { chatId: string }): void => {
      if (event.chatId === chatId) again();
    };
    const offState = brief().onChatState(forChat);
    const offTool = brief().onChatTool(forChat);
    // The first text of a new answer arrives before its state: read once for it, not for each delta.
    const offDelta = brief().onChatDelta((event) => {
      if (event.chatId === chatId && Date.now() - lastRead.current > DELTA_REREAD_MS) again();
    });
    const offChats = brief().onChatsChanged(again);
    return () => {
      offState();
      offTool();
      offDelta();
      offChats();
    };
  }, [chatId]);

  const close = (): void => {
    // Close returns to the screen the user left; a cited address opened directly has none, so it opens Priorities.
    if (navigation?.back) navigation.go(-1);
    else navigateRoot('/');
  };
  const select = (id: string | null): void => {
    const next = new URLSearchParams(location.search);
    if (id) next.set('threadRecord', id);
    else next.delete('threadRecord');
    navigateUpdate(`${location.pathname}?${next.toString()}`, { replace: true, state: location.state });
  };

  const view = state?.chatId === chatId ? state.view : null;
  const loading = state?.chatId !== chatId;
  const head = view?.chat.headMessageId ?? null;
  const onBranch =
    view !== null &&
    view.items.some((item) => item.id === itemId && view.messages.some((message) => message.id === item.messageId));

  return (
    <main className="page page--cited brief-ask" data-testid="cited-source-page">
      {view && head && itemId ? (
        <AskThreadPane
          sourceOnBranch={onBranch}
          selection={{ chatId, itemId, headMessageId: head, ...(recordId ? { recordId } : {}) }}
          onSelect={select}
          onClose={close}
        />
      ) : (
        <div className="cited-source__status">
          {loading ? (
            <p role="status">Loading the cited record…</p>
          ) : (
            <p role={state?.failed ? 'alert' : 'status'}>
              {state?.failed ? 'Could not read this citation. ' : 'This citation is no longer available. '}
              {state?.failed ? (
                <Button variant="ghost" size="compact" onClick={() => setReads((n) => n + 1)}>
                  Retry
                </Button>
              ) : null}
            </p>
          )}
          <Button variant="secondary" size="compact" onClick={close}>
            Back
          </Button>
        </div>
      )}
    </main>
  );
}
