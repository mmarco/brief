import { IconButton } from '../ui/button';
/**
 * "Ask about <first name>" on a Contact's page (contact-ask, D145): the Contact's latest linked chat, its turns and
 * Ask's question box, pinned at the bottom.
 *
 *   contactAskChats(contact.id)   newest first, through merge redirects; re-read on a Contact change and chats-changed
 *   shown                         the chat the pane holds: the newest linked one, or the one a first send created
 *   New question                  shows no chat until the next send creates (and links) one; a re-read adopts a
 *                                 linked chat newer than the press that it did not know, in case the send's own
 *                                 reply was dropped (a merge moved the page before it came back)
 *   a shown chat deleted elsewhere  a re-read (or the next opening) without it shows the newest remaining one, or none
 *
 * The visit slot is `contact-ask:<the Contact id this visit opened with>`, so a merge that moves the page to the
 * surviving Contact keeps the unsent question and the shown chat. A citation opens its thread in place of the turns;
 * Close returns to them where the reader left off, and Back or Forward to the visit restores the reading position (a
 * fresh visit opens at the newest turn). While a Contact decision is pending, Send and Regenerate wait and the text
 * stays.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ChatSummary, ContactDetail } from '../../../../shared/web/types.js';
import { brief } from '../../lib/brief.js';
import { contactAskHeading } from '../../lib/contactFirstName.js';
import { useAskSession } from '../../lib/useAskSession.js';
import { useAskReadiness } from '../../lib/useAskReadiness.js';
import { atBottom, useStickToBottom } from '../../lib/useStickToBottom.js';
import { useNavigationVisitStore, useOptionalNavigationHistory } from '../../lib/navigationHistoryContext.js';
import { DrilldownLink } from '../NavigationLink.js';
import { AskComposer } from '../ask/AskComposer.js';
import { AskTurns } from '../ask/AskTurns.js';
import { AskThreadPane } from '../ask/AskThreadPane.js';
import { CitationPreviewProvider } from '../ask/CitationPreview.js';
import { ToolActivityChoicesProvider } from '../ask/AnswerPresentation.js';
import { citationMapsByAnswer } from '../ask/citationMaps.js';
import { Icon } from '../ui/Icon.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip.js';
import '../../styles/inbox.css';
import '../../styles/ask.css';
import './contact-ask.css';

export const CONTACT_ASK_COPY = {
  placeholder: (name: string) => `Ask about ${name}…`,
  held: 'Sending waits while this Contact’s change finishes. Your question stays here.',
  openInAsk: 'Open in Ask',
  newQuestion: 'New question',
} as const;

/**
 * What the pane shows, kept per visit so Back restores it: a chat, or a new question (`fresh`) not yet sent, with the
 * linked chats known when New question was pressed (`known`) and when (`since`).
 */
type PaneChoice = { shown: string | undefined; fresh: boolean; known: readonly string[]; since: number };
const NO_CHOICE: PaneChoice = { shown: undefined, fresh: false, known: [], since: 0 };
/** Where the reader was in a chat's turns; null follows the newest turn. */
type ReadingAnchor = { chatId: string; messageId: string; viewportTop: number } | null;

/**
 * The choice after a linked-chats read. A read started while `shownAtStart` was shown, that no longer lists it, means
 * it was deleted, here or while the pane was away (a visit's stored choice restored on Back): the pane lets it go. A
 * chat shown during the read is not judged by it; a created chat is linked before the pane learns of it. A pane with no
 * chat adopts the newest; while a new question is open, only a chat it did not know, active since the press: that is
 * the question's own chat.
 */
export function nextPaneChoice(
  current: PaneChoice,
  chats: readonly ChatSummary[],
  shownAtStart: string | undefined,
): PaneChoice {
  let choice = current;
  if (choice.shown !== undefined && choice.shown === shownAtStart && !chats.some((chat) => chat.id === choice.shown))
    choice = NO_CHOICE;
  const newest = chats[0];
  if (choice.shown !== undefined || newest === undefined) return choice;
  if (choice.fresh && (choice.known.includes(newest.id) || newest.lastActiveAt < choice.since)) return choice;
  return { ...NO_CHOICE, shown: newest.id };
}
/** Where a choice is kept: the visit and the pane's own slot beside the session's draft slot. */
type ChoiceSlot = { key: string; visitId: string | null; slot: string };

export function ContactAskPane({
  contact,
  held,
  onDraftStarted,
  shownInRail = true,
}: {
  contact: ContactDetail;
  held: boolean;
  onDraftStarted?: () => void;
  shownInRail?: boolean;
}): JSX.Element {
  const navigation = useOptionalNavigationHistory();
  const visitStore = useNavigationVisitStore();
  const visitId = navigation?.visitId ?? null;
  // The Contact this visit opened with names the slot: a merge redirect within the visit keeps it.
  const opened = useRef({ visitId, contactId: contact.id });
  if (opened.current.visitId !== visitId || (visitId === null && opened.current.contactId !== contact.id))
    opened.current = { visitId, contactId: contact.id };
  const slot = `contact-ask:${opened.current.contactId}`;

  const where: ChoiceSlot = { key: `${visitId ?? ''}|${slot}`, visitId, slot: `${slot}:pane` };
  const whereRef = useRef(where);
  whereRef.current = where;
  const readChoice = useCallback(
    (at: ChoiceSlot): PaneChoice =>
      (at.visitId ? visitStore.get<PaneChoice>(at.visitId, at.slot) : undefined) ?? NO_CHOICE,
    [visitStore],
  );
  const [state, setState] = useState(() => ({ key: where.key, choice: readChoice(where) }));
  const choice = state.key === where.key ? state.choice : readChoice(where);
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const knownLinked = useRef<readonly string[]>([]);
  // A change belongs to the visit and slot shown when it lands; another visit's starts from its own stored choice.
  const choose = useCallback(
    (change: (current: PaneChoice) => PaneChoice) => {
      const at = whereRef.current;
      setState((previous) => {
        const current = previous.key === at.key ? previous.choice : readChoice(at);
        const next = change(current);
        return previous.key === at.key && next === current ? previous : { key: at.key, choice: next };
      });
    },
    [readChoice],
  );
  useEffect(() => {
    const at = whereRef.current;
    if (state.key === at.key && at.visitId) visitStore.set(at.visitId, at.slot, state.choice);
  }, [state, visitStore]);

  // The Contact's linked chats (`nextPaneChoice`): on opening, a Contact change and every chats-changed.
  const readSequence = useRef(0);
  const readLinked = useCallback(
    (reason: 'open' | 'changed') => {
      const sequence = ++readSequence.current;
      const key = whereRef.current.key;
      const shownAtStart = choiceRef.current.shown;
      void (reason === 'changed' ? brief('background') : brief())
        .contactAskChats(contact.id)
        .then((chats) => {
          if (sequence !== readSequence.current || key !== whereRef.current.key) return;
          knownLinked.current = chats.map((chat) => chat.id);
          choose((current) => nextPaneChoice(current, chats, shownAtStart));
        })
        .catch(() => {
          // The next change re-reads; the pane keeps what it shows.
        });
    },
    // A new visit or slot reads again: its stored choice may show no chat yet.
    [contact.id, choose, where.key],
  );
  useEffect(() => {
    knownLinked.current = [];
    readLinked('open');
    return () => {
      readSequence.current++;
    };
  }, [readLinked]);
  useEffect(() => brief().onChatsChanged(() => readLinked('changed')), [readLinked]);

  const session = useAskSession({
    chatId: choice.shown,
    slot,
    contactId: contact.id,
    onCreated: (chatId) => choose(() => ({ ...NO_CHOICE, shown: chatId })),
  });
  const readiness = useAskReadiness();
  const { chat, question, setQuestion, busy, error, answering } = session;
  const messages = chat?.messages ?? [];
  const items = chat?.items ?? [];
  const streamingAnswer = messages.find((message) => message.status === 'streaming');
  const citationBranch = JSON.stringify(messages.map(({ id, role }) => [id, role]));
  const citationMaps = useMemo(
    () => citationMapsByAnswer(messages, items, undefined, chat?.files),
    [citationBranch, items, chat?.files],
  );

  const turnsRef = useRef<HTMLDivElement>(null);
  const stopFollowing = useStickToBottom(
    turnsRef,
    `${chat?.chat.id ?? ''}:${chat?.chat.headMessageId ?? ''}`,
    messages.map((message) => `${message.id}:${message.content.length}`).join('|'),
    shownInRail,
  );

  // The reading position, per visit: remembered as the reader scrolls, restored once per visit and chat after the
  // newest-turn pin above, so only a visit that was read before moves off the newest turn.
  const readingSlot = `${slot}:reading`;
  const railPosition = useRef<{ chatId: string; scrollTop: number } | null>(null);
  const previousRailShown = useRef(shownInRail);
  const rememberReading = (): void => {
    const scroll = turnsRef.current;
    if (!chat || !scroll || scroll.hidden || !shownInRail) return;
    railPosition.current = atBottom(scroll) ? null : { chatId: chat.chat.id, scrollTop: scroll.scrollTop };
    if (!visitId) return;
    const top = scroll.getBoundingClientRect().top;
    const turn = atBottom(scroll)
      ? undefined
      : [...scroll.querySelectorAll<HTMLElement>('[data-ask-message-id]')].find(
          (node) => node.getBoundingClientRect().bottom > top,
        );
    const anchor: ReadingAnchor = turn?.dataset.askMessageId
      ? {
          chatId: chat.chat.id,
          messageId: turn.dataset.askMessageId,
          viewportTop: turn.getBoundingClientRect().top - top,
        }
      : null;
    visitStore.set(visitId, readingSlot, anchor);
  };
  const restoredReading = useRef<string | null>(null);
  useLayoutEffect(() => {
    const wasShown = previousRailShown.current;
    previousRailShown.current = shownInRail;
    const scroll = turnsRef.current;
    const position = railPosition.current;
    if (!wasShown && shownInRail && scroll && position && position.chatId === chat?.chat.id) {
      stopFollowing();
      scroll.scrollTop = position.scrollTop;
    }
  }, [shownInRail, chat?.chat.id, stopFollowing]);
  useLayoutEffect(() => {
    const scroll = turnsRef.current;
    if (!shownInRail || !visitId || !chat || !scroll) return;
    const key = `${visitId}|${chat.chat.id}`;
    if (restoredReading.current === key) return;
    restoredReading.current = key;
    const anchor = visitStore.get<ReadingAnchor>(visitId, readingSlot);
    if (!anchor || anchor.chatId !== chat.chat.id) return;
    const turn = [...scroll.querySelectorAll<HTMLElement>('[data-ask-message-id]')].find(
      (node) => node.dataset.askMessageId === anchor.messageId,
    );
    if (!turn) return;
    scroll.scrollTop += turn.getBoundingClientRect().top - scroll.getBoundingClientRect().top - anchor.viewportTop;
    // A delta arriving before this move's scroll event must not pin the thread back to the newest turn, unless the
    // restored place is the newest turn: then the thread keeps following.
    if (!atBottom(scroll)) stopFollowing();
  }, [shownInRail, visitId, chat?.chat.id, readingSlot, visitStore, stopFollowing]);

  // A cited thread replaces the turns; Close brings them back at the same reading position.
  const [thread, setThread] = useState<{ chatId: string; itemId: string; recordId?: string } | null>(null);
  const readingTop = useRef(0);
  const activator = useRef<HTMLAnchorElement | null>(null);
  const threadOpen = thread !== null && chat !== null && thread.chatId === chat.chat.id;
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    const turns = turnsRef.current;
    if (wasOpen.current && !threadOpen && turns) {
      turns.scrollTop = readingTop.current;
      if (activator.current?.isConnected) activator.current.focus({ preventScroll: true });
    }
    wasOpen.current = threadOpen;
  }, [threadOpen]);

  const heading = contactAskHeading(contact);
  const send = (): void => {
    // A pending Contact decision holds the question: it stays in the box and sends on a later Enter.
    if (held) return;
    if (question.trim()) onDraftStarted?.();
    session.send();
  };
  // Regenerate starts a run too, so it waits with Send (switching branches only shows another saved answer).
  const turnsSession = held ? { ...session, regenerating: true, regenerate: () => undefined } : session;

  return (
    <section className="brief-ask contact-ask" aria-labelledby="contact-ask-heading" data-testid="contact-ask">
      <header className="contact-ask__header">
        <h2 id="contact-ask-heading" className="contact-ask__heading" data-testid="contact-ask-heading">
          {heading}
        </h2>
        <TooltipProvider>
          <nav className="contact-ask__actions" aria-label="Ask actions">
            <Tooltip>
              <TooltipTrigger asChild>
                <IconButton
                  type="button"
                  variant="ghost"
                  size="compact"
                  className="contact-ask__action"
                  label={CONTACT_ASK_COPY.newQuestion}
                  data-testid="contact-ask-new"
                  onClick={() => {
                    setThread(null);
                    choose(() => ({ shown: undefined, fresh: true, known: knownLinked.current, since: Date.now() }));
                  }}
                >
                  <Icon name="add" size={18} />
                </IconButton>
              </TooltipTrigger>
              <TooltipContent>{CONTACT_ASK_COPY.newQuestion}</TooltipContent>
            </Tooltip>
            {chat !== null && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <DrilldownLink
                    to={`/ask/${encodeURIComponent(chat.chat.id)}`}
                    className="contact-ask__action contact-ask__action--link"
                    aria-label={CONTACT_ASK_COPY.openInAsk}
                    data-testid="contact-ask-open"
                  >
                    <Icon name="open_in_new" size={18} />
                  </DrilldownLink>
                </TooltipTrigger>
                <TooltipContent>{CONTACT_ASK_COPY.openInAsk}</TooltipContent>
              </Tooltip>
            )}
          </nav>
        </TooltipProvider>
      </header>
      {/* Tool activity choices outlive the remount below (refine-contact-ask-presentation D3). */}
      <ToolActivityChoicesProvider>
        <CitationPreviewProvider
          key={`${chat?.chat.id ?? ''}:${chat?.chat.headMessageId ?? ''}`}
          maps={citationMaps}
          readingRef={turnsRef}
          onOpenThread={(itemId, anchor) => {
            if (!chat) return;
            activator.current = anchor;
            readingTop.current = turnsRef.current?.scrollTop ?? 0;
            setThread({ chatId: chat.chat.id, itemId });
          }}
        >
          <div
            className="contact-ask__turns"
            ref={turnsRef}
            data-testid="contact-ask-turns"
            tabIndex={-1}
            hidden={threadOpen}
            onScroll={rememberReading}
          >
            {/* The empty pane is the heading and the question box (align-contact-page-with-mocks #13). */}
            <AskTurns
              session={turnsSession}
              citationMaps={citationMaps}
              onBranch={() => setThread(null)}
              variant="pane"
            />
          </div>
        </CitationPreviewProvider>
      </ToolActivityChoicesProvider>
      {threadOpen && chat?.chat.headMessageId && (
        <div className="contact-ask__thread">
          <AskThreadPane
            // As on the Ask page: while the cited copy stays on the shown branch, a moving head does not reload the thread.
            sourceOnBranch={items.some(
              (item) => item.id === thread.itemId && messages.some((message) => message.id === item.messageId),
            )}
            selection={{
              chatId: chat.chat.id,
              itemId: thread.itemId,
              headMessageId: chat.chat.headMessageId,
              ...(thread.recordId ? { recordId: thread.recordId } : {}),
            }}
            onSelect={(recordId) => setThread({ ...thread, recordId })}
            onClose={() => setThread(null)}
          />
        </div>
      )}
      <div className="contact-ask__composer">
        {held && (
          <p role="status" className="contact-ask__held" data-testid="contact-ask-held">
            {CONTACT_ASK_COPY.held}
          </p>
        )}
        <AskComposer
          value={question}
          contact={session.draftContact}
          onChange={(value, contact) => {
            setQuestion(value, contact);
            if (value.trim()) onDraftStarted?.();
          }}
          onSend={send}
          onStop={() => {
            if (streamingAnswer) session.stop(streamingAnswer.id);
          }}
          streaming={answering && streamingAnswer !== undefined}
          busy={busy}
          readiness={readiness}
          placeholder={CONTACT_ASK_COPY.placeholder(contact.displayName)}
          error={error}
        />
      </div>
    </section>
  );
}
