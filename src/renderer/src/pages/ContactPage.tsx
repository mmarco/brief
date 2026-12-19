/**
 * /contact/:id — a Contact's page (redesign-contact-page): the header, the
 * conversation across every source (D105; oldest at the top, opened at the
 * newest, "Load older" above) with the reply box below it (contact-reply), and a
 * rail showing Ask about the Contact or, behind the header's Edit, the Contact
 * details pane with the identity corrections (add-contact-ask-and-reply D144).
 * Back from a record returns to the same loaded conversation and the same pane.
 *
 * First-paint instrumentation:
 *   - performance.now() captured on mount into mountMarkRef
 *   - performance.now() captured on first row render; the delta is exposed
 *     as window.__briefFirstPaintMs. Read by e2e/increment-1.spec.
 */

import { brief } from '../lib/brief.js';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useParams, useLocation } from 'react-router-dom';
import { RootLink as Link } from '../components/NavigationLink.js';
import {
  useNavigationNavigate,
  useNavigationVisitStore,
  useOptionalNavigationHistory,
} from '../lib/navigationHistoryContext.js';
import type { ContactDetail, ContactInteractionSource, ContactSourceCounts } from '../../../shared/web/types.js';
import type { ContactComposition, ContactIdentityKey } from '../../../shared/web/contactComposition.js';
import { ChatFavoriteButton } from '../components/chat/ChatFavoriteButton';
import { Avatar } from '../components/Avatar.js';
import { Icon } from '../components/ui/Icon.js';
import { contactMetaParts } from './contactMeta.js';
import {
  invalidatePeopleListCache,
  markContactDecisionPending,
  usePendingContactDecisions,
} from './ContactListPage.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged.js';
import { onMessageReactionsChange } from '../lib/useMessageReaction.js';
import {
  CONVERSATION_PAGE_SIZE,
  createConversationPositions,
  useConversationPages,
} from '../lib/useConversationPages.js';
import { useConversationMedia } from '../lib/useConversationMedia.js';
import { useExpandedMessages } from '../lib/useExpandedMessages.js';
import {
  ConversationSection,
  type ConversationSectionHandle,
} from '../components/contact-conversation/ConversationSection.js';
import { ContactUpcomingEvents } from '../components/contact-conversation/ContactUpcomingEvents.js';
import '../styles/contact.css';
import { searchContactsByName as searchMergeContacts } from '../lib/searchContacts.js';
import { ContactDetailsPane } from '../components/contacts/ContactDetailsPane.js';
import { ContactNameMatchBanner } from '../components/contacts/ContactNameMatchBanner.js';
import { ContactAskPane } from '../components/contact-ask/ContactAskPane.js';
import { ContactEmailPane } from '../components/contact-conversation/ContactEmailPane.js';
import { ContactSlackPane } from '../components/contact-conversation/ContactSlackPane.js';
import { ContactReplyBox } from '../components/contact-reply/ContactReplyBox.js';
import { reviewIdentityOf } from '../components/contacts/ContactNameReview.js';
import { DeleteContactDialog } from '../components/contacts/DeleteContactDialog.js';
import { ResetContactDialog } from '../components/contacts/ResetContactDialog.js';
import { contactRefusalCode, contactRefusalSentence } from '../lib/contactRefusals.js';
import { Button, IconButton } from '../components/ui/button.js';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu.js';
import { useContactGroups } from '../lib/useContactGroups.js';
import { holdStyle } from '../lib/holdStyle.js';
import { contactAskHeading } from '../lib/contactFirstName.js';
import type { SourceEmojiMap } from '../../../shared/web/sourceEmoji.js';

// The conversation's loaded pages, filter and opened record per history entry
// and Contact, so Back from a record returns to it (D105).
const savedConversations = createConversationPositions();

/** What the rail shows (D144): Ask about the Contact, or the Contact details pane behind the header's Edit. */
type RailPane = 'ask' | 'details';
/**
 * The rail's saved state: a pane, or an email opened from the conversation with the pane it returns to on close
 * (native-email-rendering D11). Saved in the visit, so Back and Forward restore an open email too.
 */
type RailThread = {
  source: 'email' | 'slack';
  contactId: string;
  recordId: string;
  back: RailPane;
  generation?: number;
};
type RailState = RailPane | RailThread;
// The visit's slot for the rail's pane, beside the conversation's `contact:<id>` (its own prefix, outside that
// namespace). It names no Contact, so a merge that moves the visit to the surviving Contact keeps the pane.
const RAIL_SLOT = 'contact-rail';
const EVENT_SLOT = 'contact-next-event';
type EventDisclosure = 'expanded' | 'collapsed';

declare global {
  interface Window {
    __briefFirstPaintMs?: number;
  }
}

export function ContactPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const contactId = id ? decodeURIComponent(id) : '';

  const [contact, setContact] = useState<ContactDetail | null>(null);
  const [contactLoaded, setContactLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourceRevision, setSourceRevision] = useState(0);
  const [nameMatchCount, setNameMatchCount] = useState<number | null>(null);
  const [decisionRevision, setDecisionRevision] = useState(0);
  const navigate = useNavigationNavigate('update');
  const navigateRoot = useNavigationNavigate('root');
  const navigationHistory = useOptionalNavigationHistory();
  const location = useLocation();
  const visit = navigationHistory?.visitId ?? location.key;
  const visits = useNavigationVisitStore();
  useEffect(() => {
    if (contact?.displayName) navigationHistory?.setLabel(contact.displayName);
  }, [contact?.displayName, navigationHistory?.setLabel]);
  const activeContactId = useRef(contactId);
  const loadedContactId = useRef('');
  // The contact whose data is on screen: a failed refresh of it keeps that
  // data and shows an inline notice instead of replacing the page.
  const shownContactId = useRef('');
  const detailLane = useRef<'foreground' | 'background'>('foreground');
  const countsLoadedContactId = useRef('');
  // The Contact a merged-away id redirects to within this visit: the page stays on screen while it loads, so the rail's
  // Ask pane keeps its question, its chat and its stream (Review focus: a Contact merged while its pane is open).
  const followedContactId = useRef<string | null>(null);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [composition, setComposition] = useState<ContactComposition | null>(null);
  const [compositionError, setCompositionError] = useState<string | null>(null);
  const [decisionBusy, setDecisionBusy] = useState(false);
  const [decisionError, setDecisionError] = useState<string | null>(null);
  const decisionGeneration = useRef(0);
  // A decision saved on main whose regrouping still runs in the background (refactoring-roadmap-2026-10 D8).
  const decisionPending = usePendingContactDecisions().has(contactId);
  // While a decision is in flight or the regrouping it started is pending, every control that writes
  // this Contact's details or identities waits: a merge's fold would otherwise drop an edit made on the
  // side that does not survive, or a second decision would act on the old grouping.
  // While the page follows a redirect, it still shows the Contact it left (so the rail's Ask pane stays mounted) until
  // the survivor's details arrive: its writes would act on the Contact the user is no longer on, so they wait too.
  const following = contact !== null && contact.id !== contactId;
  useEffect(() => {
    if (!contact || contact.id !== contactId || typeof brief().peopleReviewItem !== 'function') {
      setNameMatchCount(null);
      return;
    }
    let live = true;
    void brief()
      .peopleReviewItem({ kind: 'name-match', id: contact.id })
      .then(
        (item) => {
          if (live) setNameMatchCount(item?.kind === 'name-match' ? Math.max(0, item.candidates.length - 1) : null);
        },
        () => {
          if (live) setNameMatchCount(null);
        },
      );
    return () => {
      live = false;
    };
  }, [contact?.id, contactId, sourceRevision, decisionRevision]);
  const held = decisionBusy || decisionPending || following;
  const awaitingRegroup = useRef(false);
  // add-contact-management: the user's groups for the rail, and the Attach and Delete states.
  const groups = useContactGroups();
  const [attaching, setAttaching] = useState(false);
  const [mergeRequest, setMergeRequest] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const [resetting, setResetting] = useState(false);
  // Delete is for a created Contact, Reset for one Brief built. When a re-read changes which it is (a
  // not-created refusal, then Review again), the open dialog no longer applies: close both, so neither
  // vanishes while still marked open nor reopens on a later re-read.
  const contactCreated = contact?.profile?.created === true;
  useEffect(() => {
    setDeleting(false);
    setResetting(false);
  }, [contactCreated]);
  /** A saved detail (relationship, group, name, hidden): re-read the Contact and its composition. */
  const changedDetails = useCallback(() => {
    invalidatePeopleListCache();
    detailLane.current = 'foreground';
    setSourceRevision((n) => n + 1);
  }, []);
  // How many name suggestions the Contact holds (D3): the header's "No name yet · N name suggestions" and the pane's
  // Suggested names disclosure. Kept with the id it was read for, so a late answer for a Contact left behind is ignored.
  const [suggestionCount, setSuggestionCount] = useState<{ id: string; n: number } | null>(null);
  const reviewable = contact !== null && reviewIdentityOf(contact) !== null;
  useEffect(() => {
    if (!contact || !reviewable) return;
    const id = contact.id;
    let live = true;
    brief()
      .contactNameSuggestions(id)
      .then(
        (rows) => live && setSuggestionCount({ id, n: rows.length }),
        () => live && setSuggestionCount(null),
      );
    return () => {
      live = false;
    };
  }, [contact?.id, contact?.detailsRevision, reviewable]);
  const suggestions = suggestionCount !== null && suggestionCount.id === contact?.id ? suggestionCount.n : null;
  // An Attach form already open closes when a decision starts or a regrouping is pending.
  useEffect(() => {
    if (held) setAttaching(false);
  }, [held]);
  activeContactId.current = contactId;
  const mountMarkRef = useRef<number | null>(null);
  const firstPaintRecordedRef = useRef(false);

  // Mark mount time for first-paint measurement.
  useEffect(() => {
    mountMarkRef.current = performance.now();
    firstPaintRecordedRef.current = false;
    delete window.__briefFirstPaintMs;
  }, [contactId]);

  // The conversation (D105): newest page first, older pages above on request.
  const conversationSlot = `${visit}|${contactId}`;
  type SavedConversation = NonNullable<ReturnType<typeof savedConversations.get>>;
  const saved =
    decisionRevision === 0
      ? (savedConversations.get(conversationSlot) ?? visits.get<SavedConversation>(visit, `contact:${contactId}`))
      : undefined;
  const [filter, setFilter] = useState<ContactInteractionSource | null>(
    () => (saved?.filter || null) as ContactInteractionSource | null,
  );
  const [restoring, setRestoring] = useState(saved);
  const historyReady = contactLoaded && contact !== null && contact.id === contactId;
  const readHistory = useCallback(
    (cursor: string | null, lane: 'foreground' | 'background' = 'foreground') =>
      (lane === 'background' ? brief('background') : brief()).listContactInteractions(contactId, {
        limit: CONVERSATION_PAGE_SIZE,
        scope: 'exchanges',
        ...(cursor ? { cursor } : {}),
        ...(filter ? { sources: [filter] } : {}),
      }),
    [contactId, filter],
  );
  const history = useConversationPages({
    key: `${contactId}|${filter ?? ''}|${decisionRevision}`,
    read: readHistory,
    enabled: historyReady,
    restore: restoring && (restoring.filter || null) === filter ? restoring.cursors : undefined,
    visitId: visit,
  });
  const media = useConversationMedia(`${contactId}|${filter ?? ''}|${decisionRevision}`);
  // A Slack record's saved custom emoji of its whole text, kept beside the text that "Show more" reads.
  const fullEmojiMaps = useRef(new Map<string, SourceEmojiMap>());
  const fullText = useCallback(
    async (recordId: string) => {
      const whole = await brief().getContactInteractionText(contactId, recordId, 'exchanges');
      if (whole?.emoji) fullEmojiMaps.current.set(recordId, whole.emoji);
      return whole?.text ?? null;
    },
    [contactId],
  );
  const fullEmoji = useCallback((recordId: string) => fullEmojiMaps.current.get(recordId), []);
  const expansion = useExpandedMessages(`${contactId}|${filter ?? ''}|${decisionRevision}`, visit, fullText);
  const conversation = useRef<ConversationSectionHandle>(null);
  const [editRequest, setEditRequest] = useState(0);
  const [doneRequest, setDoneRequest] = useState(0);
  // The rail's pane, kept in the visit (D144): Back and Forward restore it, and a fresh visit opens on Ask.
  const [railChoice, setRailChoice] = useState<{ visit: string; pane: RailState } | null>(null);
  const savedRail: RailState =
    railChoice?.visit === visit ? railChoice.pane : (visits.get<RailState>(visit, RAIL_SLOT) ?? 'ask');
  const rail: RailState =
    typeof savedRail === 'string' || savedRail.contactId === contactId ? savedRail : savedRail.back;
  const railPane = typeof rail === 'string' ? rail : rail.source;
  const showRail = useCallback(
    (pane: RailState) => {
      visits.set(visit, RAIL_SLOT, pane);
      setRailChoice({ visit, pane });
    },
    [visits, visit],
  );
  // The rail state Edit opened Contact details from: Done returns to it (an open email included).
  const beforeEdit = useRef<RailState>('ask');
  const restingPane: RailPane = typeof rail === 'string' ? rail : rail.back;
  const threadOrigin = useRef<{
    visit: string;
    recordId: string;
    offset: number | undefined;
    trigger: HTMLElement | null;
  } | null>(null);
  const restoreThreadOrigin = useRef(false);
  const openThread = useCallback(
    (source: RailThread['source'], recordId: string, trigger: HTMLElement | null) => {
      threadOrigin.current = { visit, recordId, offset: conversation.current?.offsetOf(recordId), trigger };
      restoreThreadOrigin.current = false;
      showRail({ source, contactId, recordId, back: restingPane });
    },
    [contactId, restingPane, showRail, visit],
  );
  const openEmail = useCallback(
    (recordId: string) =>
      openThread('email', recordId, document.activeElement instanceof HTMLElement ? document.activeElement : null),
    [openThread],
  );
  const openSlack = useCallback(
    (recordId: string, trigger: HTMLButtonElement) => openThread('slack', recordId, trigger),
    [openThread],
  );
  const closeThread = useCallback(() => {
    // Back can restore an open Thread after this page was unmounted. Its saved rail still names the timeline record,
    // but the original trigger ref belongs to the old mount.
    if ((!threadOrigin.current || threadOrigin.current.visit !== visit) && typeof rail !== 'string') {
      threadOrigin.current = {
        visit,
        recordId: rail.recordId,
        offset: conversation.current?.offsetOf(rail.recordId),
        trigger: null,
      };
    }
    restoreThreadOrigin.current = true;
    showRail(restingPane);
  }, [showRail, restingPane, rail, visit]);
  const rememberThreadGeneration = useCallback(
    (generation: number) => {
      if (typeof rail !== 'string' && rail.generation === undefined) showRail({ ...rail, generation });
    },
    [rail, showRail],
  );
  useLayoutEffect(() => {
    if (typeof rail !== 'string' || !restoreThreadOrigin.current) return;
    const origin = threadOrigin.current;
    if (!origin || origin.visit !== visit) {
      restoreThreadOrigin.current = false;
      return;
    }
    if (origin.trigger?.isConnected) {
      restoreThreadOrigin.current = false;
      origin.trigger.focus({ preventScroll: true });
      return;
    }
    // Back can restore the rail before the Contact's timeline read settles. Keep the focus request until that read
    // has supplied the row, or failed, so an early Close does not leave focus on Edit permanently.
    if (!history.error && !history.olderError) {
      if (!history.loaded || (restoring && history.cursors.length < restoring.cursors.length)) return;
    }
    restoreThreadOrigin.current = false;
    if (!conversation.current?.scrollToRecord(origin.recordId, true, origin.offset)) {
      const surviving = conversation.current?.visibleRecord();
      if (surviving) conversation.current?.scrollToRecord(surviving, true);
      else editTrigger.current?.focus({ preventScroll: true });
    }
  }, [rail, visit, history.loaded, history.error, history.olderError, history.rows, history.cursors.length, restoring]);
  const editTrigger = useRef<HTMLButtonElement>(null);
  /** Edit opens Contact details with the cursor in Relationship; Edit again is the pane's Done (save, then Ask). */
  const toggleDetails = (): void => {
    if (railPane === 'details') {
      setDoneRequest((n) => n + 1);
      return;
    }
    beforeEdit.current = rail;
    showRail('details');
    setEditRequest((n) => n + 1);
  };
  const [counts, setCounts] = useState<ContactSourceCounts | null>(null);
  const [eventState, setEventState] = useState<{ visit: string; disclosure: EventDisclosure } | null>(null);
  const eventDisclosure =
    eventState?.visit === visit ? eventState.disclosure : visits.get<EventDisclosure>(visit, EVENT_SLOT);
  const setEventDisclosure = useCallback(
    (disclosure: EventDisclosure) => {
      visits.set(visit, EVENT_SLOT, disclosure);
      setEventState({ visit, disclosure });
    },
    [visit, visits],
  );
  const rememberRecord = useCallback(
    (recordId: string) => {
      const position: SavedConversation = {
        filter: filter ?? '',
        cursors: history.cursors,
        focusId: recordId,
        offset: conversation.current?.offsetOf(recordId),
      };
      savedConversations.set(conversationSlot, position);
      visits.set(visit, `contact:${contactId}`, position);
    },
    [conversationSlot, filter, history.cursors, visits, visit, contactId],
  );
  useEffect(() => {
    if (!history.loaded || !history.cursors.length) return;
    const previous =
      savedConversations.get(conversationSlot) ?? visits.get<SavedConversation>(visit, `contact:${contactId}`);
    const position: SavedConversation = {
      filter: filter ?? '',
      cursors: history.cursors,
      ...(previous?.focusId ? { focusId: previous.focusId, offset: previous.offset } : {}),
    };
    savedConversations.set(conversationSlot, position);
    visits.set(visit, `contact:${contactId}`, position);
  }, [history.loaded, history.cursors, conversationSlot, filter, visits, visit, contactId]);
  // Back to this entry: once the saved pages are loaded, put the opened record back where it was and focus it.
  useEffect(() => {
    if (!restoring?.focusId || !history.loaded || history.cursors.length < restoring.cursors.length) return;
    conversation.current?.scrollToRecord(restoring.focusId, true, restoring.offset);
    setRestoring(undefined);
  }, [restoring, history.loaded, history.cursors.length]);
  // Another Contact or history entry starts from its own saved position, or the newest page.
  useEffect(() => {
    const entry =
      savedConversations.get(conversationSlot) ?? visits.get<SavedConversation>(visit, `contact:${contactId}`);
    setFilter((entry?.filter || null) as ContactInteractionSource | null);
    setRestoring(entry);
    setCounts(null);
  }, [conversationSlot, visits, visit, contactId]);
  const chooseFilter = useCallback(
    (source: ContactInteractionSource | null) => {
      setRestoring(undefined);
      setFilter(source);
      visits.update<Array<string | null>>(
        visit,
        `conversation:${contactId}|${source ?? ''}|${decisionRevision}`,
        () => undefined,
      );
    },
    [visits, visit, contactId, decisionRevision],
  );
  const refreshHistory = history.refresh;
  // A row shows its own reaction requests (add-emoji-reactions-and-picker group 7): a change of a shown record's
  // requests reads the history again in place, as a source commit does, so the reading position stays.
  const shownRows = useRef(history.rows);
  shownRows.current = history.rows;
  useEffect(
    () =>
      onMessageReactionsChange((recordId) => {
        if (shownRows.current.some((row) => row.recordId === recordId && !row.gone)) refreshHistory('background');
      }),
    [refreshHistory],
  );
  // Only a Contact decision (the 'contacts' change) can move people across
  // People's pages; an import leaves its saved page for Back.
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (change.accountId === 'contacts') {
          invalidatePeopleListCache();
          if (awaitingRegroup.current) {
            // The regrouping a decision waited for is done: re-read the Contact (a merge
            // may have moved it), and reload its conversation at the newest.
            awaitingRegroup.current = false;
            setDecisionBusy(false);
            setDecisionRevision((n) => n + 1);
            setRestoring(undefined);
            detailLane.current = 'background';
            setSourceRevision((n) => n + 1);
            return;
          }
        }
        detailLane.current = 'background';
        setSourceRevision((n) => n + 1);
        refreshHistory('background');
      },
      [refreshHistory],
    ),
  );
  // Per-source counts follow the Contact, its decisions and source changes.
  useEffect(() => {
    if (!historyReady) return;
    let cancelled = false;
    void (
      countsLoadedContactId.current === contactId && detailLane.current === 'background' ? brief('background') : brief()
    )
      .getContactSourceCounts(contactId, 'exchanges')
      .then(
        (next) => {
          if (!cancelled) {
            countsLoadedContactId.current = contactId;
            setCounts(next);
          }
        },
        () => {
          if (!cancelled) setCounts(null);
        },
      );
    return () => {
      cancelled = true;
    };
  }, [contactId, historyReady, sourceRevision, decisionRevision]);
  const clock = useMemo(
    () => ({ now: Date.now(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    [history.rows],
  );

  // Initial load.
  useEffect(() => {
    if (!contactId) return;
    let cancelled = false;
    if (loadedContactId.current !== contactId) {
      // The redirect's Contact keeps the page it left on screen (writes held, `following`) until its own details
      // arrive. It is not shown yet: a failed read of it is the error page, never the old Contact under its id.
      if (followedContactId.current !== contactId) {
        setContact(null);
        setContactLoaded(false);
      }
      setRefreshFailed(false);
      shownContactId.current = '';
      followedContactId.current = null;
      setComposition(null);
      setCompositionError(null);
      setDecisionError(null);
      setDecisionBusy(false);
      awaitingRegroup.current = false;
      ++decisionGeneration.current;
      loadedContactId.current = contactId;
    }
    setError(null);

    const reader =
      shownContactId.current === contactId && detailLane.current === 'background' ? brief('background') : brief();
    void reader
      .getContactComposition(contactId)
      .then((next) => {
        if (!cancelled) {
          setComposition(next);
          setCompositionError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setCompositionError(e instanceof Error ? e.message : String(e));
      });
    reader
      .getContact(contactId)
      .then(async (detail) => {
        if (detail && detail.id !== contactId) {
          if (!cancelled) {
            if (shownContactId.current === contactId) followedContactId.current = detail.id;
            navigate(`/contact/${encodeURIComponent(detail.id)}`, { replace: true, state: location.state });
          }
          return null;
        }
        return { detail };
      })
      .then((result) => {
        if (cancelled || !result) return;
        setContact(result.detail);
        setContactLoaded(true);
        shownContactId.current = contactId;
        setRefreshFailed(false);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (shownContactId.current === contactId) setRefreshFailed(true);
        else setError(e instanceof Error ? e.message : String(e));
      });

    return () => {
      cancelled = true;
    };
  }, [contactId, sourceRevision, navigate, location.state]);

  /**
   * A split, merge, kind change or undo is saved at once and answers
   * `{ pending: true }`: the regrouping runs in the background, and the page
   * shows the decision as pending, with the corrections held, until the
   * Contacts change it announces (refactoring-roadmap-2026-10 D8). A detach
   * still answers with the fresh composition. The page follows the Contact the
   * user is looking at — a merge can move it — and reloads its history.
   */
  const applyDecision = useCallback(
    (
      run: () => Promise<
        ContactComposition | null | { pending: true } | { contactId: string; composition: ContactComposition | null }
      >,
      others: readonly string[] = [],
    ) => {
      const operationContactId = contactId;
      const operationGeneration = ++decisionGeneration.current;
      let pending = false;
      setDecisionBusy(true);
      setDecisionError(null);
      void Promise.resolve()
        .then(run)
        .then((result) => {
          if (operationContactId !== activeContactId.current || operationGeneration !== decisionGeneration.current)
            return;
          if (result && 'pending' in result) {
            pending = true;
            awaitingRegroup.current = true;
            invalidatePeopleListCache();
            markContactDecisionPending([contactId, ...others]);
            return;
          }
          const next = result && 'composition' in result ? result.composition : result;
          const moved = result && 'contactId' in result ? result.contactId : null;
          invalidatePeopleListCache();
          setComposition(next);
          if (moved && moved !== contactId) {
            followedContactId.current = moved;
            navigate(`/contact/${encodeURIComponent(moved)}`, { state: location.state });
          } else {
            setSourceRevision((n) => n + 1);
            setDecisionRevision((n) => n + 1);
            setRestoring(undefined);
          }
        })
        .catch((e: unknown) => {
          if (operationContactId !== activeContactId.current || operationGeneration !== decisionGeneration.current)
            return;
          // A refusal in the user's words (contactRefusals.ts); anything else keeps its own message.
          setDecisionError(contactRefusalSentence(e) ?? (e instanceof Error ? e.message : String(e)));
          // A refusal means the page asked about a grouping that no longer stands (a stale Undo, a split of
          // an identity that moved): read the identities and corrections again and show what stands now,
          // keeping the rest of the page where it is (contact-consolidation "Refusals", D3).
          if (contactRefusalCode(e)) setSourceRevision((n) => n + 1);
        })
        .finally(() => {
          if (
            !pending &&
            operationContactId === activeContactId.current &&
            operationGeneration === decisionGeneration.current
          )
            setDecisionBusy(false);
        });
    },
    [contactId, navigate, location.state],
  );

  // First-paint mark — fires once after the first row renders.
  useEffect(() => {
    if (!firstPaintRecordedRef.current && history.rows.length > 0 && mountMarkRef.current !== null) {
      const ms = performance.now() - mountMarkRef.current;
      window.__briefFirstPaintMs = ms;
      firstPaintRecordedRef.current = true;
    }
  }, [history.rows.length]);

  if (error) {
    return (
      <main className="page brief-contact__state" data-testid="people-detail-error">
        <Icon name="error" size={28} />
        <h1>Contact unavailable</h1>
        <p role="alert">{error}</p>
        {!navigationHistory?.back && (
          <Link to="/contacts">
            <Icon name="arrow_back" size={17} /> People
          </Link>
        )}
      </main>
    );
  }

  if (!contactLoaded || (loadedContactId.current !== contactId && followedContactId.current !== contactId)) {
    return (
      <main className="page brief-contact__state" data-testid="people-detail-loading">
        <p role="status">Loading Contact…</p>
      </main>
    );
  }

  // An ID that resolves to nothing (a deleted created Contact reached by Back, history or a saved
  // link) opens no other Contact: deleting leaves no redirect. People is offered even when Back has
  // somewhere to go (WS-04, contact-management "Old link to a deleted Contact").
  if (!contact) {
    return (
      <main className="page brief-contact__state" data-testid="people-detail-empty">
        <Icon name="person_off" size={28} />
        <h1>Contact not found</h1>
        <p>This Contact no longer exists.</p>
        <Link to="/contacts">
          <Icon name="arrow_back" size={17} /> People
        </Link>
      </main>
    );
  }

  // Edit in the header puts the cursor in the pane's Relationship field (ContactDetailsPane).
  // complete-uat-ws04 REV-25: a Contact the user created is deleted; one Brief built from records is
  // reset or hidden instead (Hide is immediate, with no dialog; the hidden notice's Show in People undoes it).
  const created = contact.profile?.created === true;
  const hidden = contact.profile?.hidden === true;
  // What Reset or Delete gives back: identities the user placed here, not a line Brief's rules share (BUG-008).
  const attached = composition?.identities.filter((i) => i.placedByUser).length ?? 0;
  const setHidden = (next: boolean): void => {
    setDecisionError(null);
    void brief()
      .setContactHidden(contact.id, next)
      .then(changedDetails, (e: unknown) =>
        setDecisionError(contactRefusalSentence(e) ?? (e instanceof Error ? e.message : String(e))),
      );
  };
  const openManagement = (action: 'attach' | 'merge'): void => {
    if (held) return;
    if (railPane !== 'details') {
      beforeEdit.current = rail;
      showRail('details');
    }
    if (action === 'attach') setAttaching(true);
    else setMergeRequest((request) => request + 1);
  };
  return (
    <main className="page page--contact brief-contact" data-testid="people-detail-page" data-contact-id={contact.id}>
      <div className="brief-pane-layout brief-contact__layout" data-thread-open={typeof rail !== 'string'}>
        <div className="brief-pane-layout__primary brief-contact__primary">
          {/* The Destination row's Back returns to People; the header has no second link (align-contact-page-with-mocks). */}
          <header className="contact-header">
            <div className="contact-header__profile">
              <Avatar
                name={contact.displayName}
                uri={contact.avatarUri}
                nameKnown={contact.nameKnown}
                size="lg"
                round
              />
              <div className="contact-header__meta">
                <div className="contact-header__name-row">
                  <h1 className="contact-header__name" tabIndex={-1}>
                    {contact.displayName}
                  </h1>
                  <div className="brief-contact__detail-actions">
                    {/* A Contact favorite announces a Contacts change, which would end the hold early. */}
                    <fieldset disabled={held} data-testid="contact-favorite-hold" style={holdStyle(held)}>
                      <ChatFavoriteButton target={{ kind: 'contact', contactId: contact.id }} />
                    </fieldset>
                    <Button
                      ref={editTrigger}
                      variant="secondary"
                      size="compact"
                      className="contact-header__edit"
                      data-testid="contact-edit"
                      aria-pressed={railPane === 'details'}
                      aria-label={contact.nameKnown === false ? 'Edit, name to review' : undefined}
                      disabled={held}
                      onClick={toggleDetails}
                    >
                      Edit
                      {contact.nameKnown === false ? (
                        <span className="contact-header__edit-mark" aria-hidden="true" />
                      ) : null}
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <IconButton
                          label="More actions"
                          size="compact"
                          variant="secondary"
                          data-testid="contact-more"
                          disabled={held}
                        >
                          <Icon name="more_horiz" size={18} />
                        </IconButton>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" aria-label="More actions">
                        <DropdownMenuItem disabled={held || attaching} onSelect={() => openManagement('attach')}>
                          Attach identity…
                        </DropdownMenuItem>
                        <DropdownMenuItem disabled={held || !composition} onSelect={() => openManagement('merge')}>
                          Merge with…
                        </DropdownMenuItem>
                        {created ? (
                          <DropdownMenuItem disabled={held} onSelect={() => setDeleting(true)}>
                            Delete contact…
                          </DropdownMenuItem>
                        ) : (
                          <>
                            <DropdownMenuItem disabled={held} onSelect={() => setResetting(true)}>
                              Reset details…
                            </DropdownMenuItem>
                            {hidden ? null : (
                              <DropdownMenuItem disabled={held} onSelect={() => setHidden(true)}>
                                Hide from People
                              </DropdownMenuItem>
                            )}
                          </>
                        )}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </div>
                <p className="contact-header__subtitle" data-testid="contact-meta">
                  {contactMetaParts(contact, suggestions, Date.now()).map((part, at) => (
                    <Fragment key={part.key}>
                      {at > 0 ? ' · ' : ''}
                      <span data-testid={`contact-${part.key}`}>{part.text}</span>
                    </Fragment>
                  ))}
                </p>
              </div>
            </div>
          </header>
          {nameMatchCount ? <ContactNameMatchBanner contactId={contact.id} otherCount={nameMatchCount} /> : null}
          {refreshFailed ? (
            <p role="status" className="brief-contact__notice" data-testid="contact-refresh-failed">
              Could not refresh this Contact. Showing what was last loaded.
            </p>
          ) : null}
          {hidden ? (
            <p className="brief-contact__hidden" data-testid="contact-hidden">
              Hidden from People. Search, Inbox and Ask still reach {contact.displayName}.
              <Button variant="secondary" size="compact" disabled={held} onClick={() => setHidden(false)}>
                Show in People
              </Button>
            </p>
          ) : null}
          <ConversationSection
            ref={conversation}
            pages={history}
            counts={counts}
            total={Object.values(counts ?? {}).reduce((total, count) => total + (count ?? 0), 0)}
            filter={filter}
            onFilter={chooseFilter}
            context={{
              contactName: contact.displayName,
              avatarUri: contact.avatarUri,
              nameKnown: contact.nameKnown,
              thumbnails: media.thumbnails,
              onOpen: rememberRecord,
              fullText,
              fullEmoji,
              expansion,
              openEmail,
              onOpenSlack: openSlack,
              ...(typeof rail !== 'string' && rail.source === 'slack' ? { selectedSlackRecordId: rail.recordId } : {}),
              onRefresh: () => history.refresh('background'),
            }}
            clock={clock}
            onRange={media.inView}
            initialRecord={restoring?.focusId}
            initialOffset={restoring?.offset}
            holdPosition={typeof rail !== 'string' || restoring?.focusId !== undefined}
          />
          <ContactReplyBox contact={contact} />
        </div>
        <aside
          className="brief-pane-layout__rail brief-contact__rail"
          aria-label={
            railPane === 'details'
              ? 'Contact details'
              : railPane === 'email'
                ? 'Email'
                : railPane === 'slack'
                  ? 'Thread'
                  : contactAskHeading(contact)
          }
        >
          {/* Both panes stay mounted (D144): the hidden one is `hidden` and inert, so Ask's stream, unsent question
              and reading place, and a details field being edited, survive a switch. The Ask pane has no key: a merge
              redirect within the visit keeps it, and it names its slot by the Contact the visit opened with. */}
          <div
            className="brief-contact__rail-pane brief-contact__rail-pane--ask"
            data-testid="contact-rail-ask"
            hidden={railPane !== 'ask'}
            {...inertUnless(railPane === 'ask')}
          >
            <ContactUpcomingEvents
              contactId={contact.id}
              sourceRevision={sourceRevision}
              collapsed={eventDisclosure !== 'expanded'}
              onCollapsedChange={(collapsed) => setEventDisclosure(collapsed ? 'collapsed' : 'expanded')}
              onOpen={() => {
                const recordId = conversation.current?.visibleRecord();
                if (recordId) rememberRecord(recordId);
              }}
            />
            <ContactAskPane contact={contact} held={held} shownInRail={railPane === 'ask'} />
          </div>
          {typeof rail !== 'string' ? (
            <div
              className="brief-contact__rail-pane brief-contact__rail-pane--thread"
              data-testid={`contact-rail-${rail.source}`}
              onKeyDown={
                rail.source === 'email'
                  ? (event) => {
                      if (event.key === 'Escape' && !event.defaultPrevented) {
                        event.stopPropagation();
                        closeThread();
                      }
                    }
                  : undefined
              }
            >
              {rail.source === 'email' ? (
                <ContactEmailPane
                  key={`${visit}:${rail.recordId}`}
                  contactId={contact.id}
                  recordId={rail.recordId}
                  expectedGeneration={rail.generation}
                  onClose={closeThread}
                  onGeneration={rememberThreadGeneration}
                />
              ) : (
                <ContactSlackPane
                  key={`${visit}:${rail.recordId}`}
                  contactId={contact.id}
                  recordId={rail.recordId}
                  expectedGeneration={rail.generation}
                  onClose={closeThread}
                  onGeneration={rememberThreadGeneration}
                />
              )}
            </div>
          ) : null}
          <div
            className="brief-contact__rail-pane"
            data-testid="contact-rail-details"
            hidden={railPane !== 'details'}
            {...inertUnless(railPane === 'details')}
          >
            <ContactDetailsPane
              key={contact.id}
              contact={contact}
              groups={groups.view}
              composition={composition}
              compositionError={compositionError}
              held={held}
              decisionPending={decisionPending}
              decisionError={decisionError}
              created={created}
              hidden={hidden}
              attaching={attaching}
              editRequest={editRequest}
              mergeRequest={mergeRequest}
              suggestionCount={suggestions}
              // A name review that links this identity to another Contact follows it there (contact-management).
              onLinked={(targetId) => {
                changedDetails();
                navigate('/contact/' + encodeURIComponent(targetId));
              }}
              doneRequest={doneRequest}
              onChanged={changedDetails}
              // Done saved any field still being edited: back to Ask, and the focus to the header's Edit.
              onDone={() => {
                const back = beforeEdit.current;
                beforeEdit.current = 'ask';
                showRail(back === 'details' ? 'ask' : back);
                editTrigger.current?.focus();
              }}
              onAttach={setAttaching}
              onAttached={() => {
                setAttaching(false);
                changedDetails();
                setDecisionRevision((n) => n + 1);
              }}
              onReset={() => setResetting(true)}
              onDelete={() => setDeleting(true)}
              onHide={() => setHidden(true)}
              onSplit={(identity: ContactIdentityKey) =>
                applyDecision(() => brief().splitContactIdentity(contactId, identity))
              }
              // The confirmation recorded the merge with its preview's digest; the pending regrouping follows here.
              onMerge={(other, merged) => applyDecision(async () => merged, [other])}
              onSetKind={(kind) => applyDecision(() => brief().setContactKind(contactId, kind))}
              onUndo={(version) => applyDecision(() => brief().undoContactDecision(contactId, version))}
              searchContacts={searchMergeContacts}
              onDetach={(identity) =>
                applyDecision(async () => {
                  await brief().detachIdentity(
                    contactId,
                    identity as { kind: 'email' | 'phone' | 'handle'; value: string },
                  );
                  return brief().getContactComposition(contactId);
                })
              }
            />
          </div>
          {created ? (
            <DeleteContactDialog
              contact={contact}
              attached={attached}
              open={deleting}
              onOpenChange={setDeleting}
              onReviewAgain={changedDetails}
              onDeleted={(result) => {
                setDeleting(false);
                invalidatePeopleListCache();
                if (!result.exists) navigateRoot('/contacts');
                else changedDetails();
              }}
            />
          ) : (
            <ResetContactDialog
              contact={contact}
              attached={attached}
              held={held}
              open={resetting}
              onOpenChange={setResetting}
              onReviewAgain={changedDetails}
              onReset={(result) => {
                setResetting(false);
                invalidatePeopleListCache();
                if (!result.exists) navigateRoot('/contacts');
                else if (result.contactId !== contact.id) {
                  followedContactId.current = result.contactId;
                  navigate(`/contact/${encodeURIComponent(result.contactId)}`, { state: location.state });
                } else {
                  // Reset regroups the Contact's identities: re-read it, its identities and its conversation.
                  changedDetails();
                  setDecisionRevision((n) => n + 1);
                  setRestoring(undefined);
                }
              }}
            />
          )}
        </aside>
      </div>
    </main>
  );
}

/** `inert` for a hidden rail pane. React 18's types lack the attribute; an empty string sets it. */
function inertUnless(shown: boolean): Record<string, string> {
  return shown ? {} : { inert: '' };
}
