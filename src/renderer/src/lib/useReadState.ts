/**
 * Inbox read state in the renderer (src/db/inbox/recordReadState.ts owns the rule).
 * A row's `unread` comes from the list read; the user's choices made on this
 * page apply at once and are saved in Brief through `setRecordRead`, never to
 * a provider. Opening a record marks it read once the reader shows it (the
 * caller passes it as `opened`), once per opening, so Mark as unread on an
 * open record stays unread until the next opening. The document's entry
 * opening (an address Brief opened by itself at launch or after a crash,
 * lib/launchEntry.ts) marks nothing until the user acts.
 *
 * Under Inbox's Unread filter a group chosen on page 1 stays there, drawn
 * read, until an explicit list read (Refresh, a page turn, leaving and
 * reopening the view, or a change of source choice, account, view or mode).
 * A sync, the choice's own writes, focus or a timer re-read the page without
 * removing it (`useInboxConversationPages` holds a chosen group): rows never
 * vanish under the pointer. `delta` moves the Unread count at once.
 *
 * Choosing a group (`choose`, speed-inbox-and-unread D5) marks its target read
 * at once; a chat group also starts the conversation's Mark read job
 * (`markChatConversationRead`, local read state only). The group is drawn
 * from an overlay (`groupUnread`) while the list still carries the unread
 * count it had when chosen; once a list read carries another count, the
 * list's own value wins. A chat group's overlay holds while its job runs,
 * whatever the list carries, then follows the same rule from the count at
 * completion. A failed save or job drops the overlay.
 *
 * Every choice that changes what is unread also moves the Inbox counts at once (`inboxFilterCounts.pend`, for its
 * account): the sidebar and the list head drop on the click, before the save or the count read answers. A chosen
 * group pends its target (a chat: its whole unread count) once; a record marked directly pends only when its
 * current state is known and changes. The change is confirmed when the save (a chat: its job) completes and taken
 * back when it fails. A host that cannot tell whether a record is in Inbox (Ask's thread pane) passes `pendCounts: false`:
 * its saves only ask the counts to re-read.
 */
import { hasReadStatus } from '../../../shared/web/inboxDateRange';
import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatReadJob, SourceConversationRef } from '../../../shared/web/chat';
import type { InspectionItem } from '../../../shared/web/sourceInspection';
import type { InboxConversationRef } from '../../../shared/web/inboxConversations';
import { READ_STATE_CHANGED, inboxFilterCounts, type PendingHandle } from './useInboxFilterCounts';
import { useOptionalNavigationHistory } from './navigationHistoryContext';
import { holdsEntryOpening } from './launchEntry';

/** The account a read choice moves the Inbox counts for. */
export interface ReadAccount {
  source: string;
  accountId: string;
}

export interface ChosenGroup {
  /** The group's key in the list it was chosen from, as `listed` and `groupUnread` use it (InboxPage: per bucket). */
  key: string;
  targetId: string;
  unreadCount: number;
  /** Whether the target itself is unread: a group may hold an older unread message beside a read target. */
  targetUnread: boolean;
  /** Set for iMessage, WhatsApp and Slack groups with a native identity. */
  chat: SourceConversationRef | null;
  /** The group's account, whose Inbox counts the choice moves at once (a chat's comes from `chat`). */
  account?: ReadAccount | undefined;
  /** The group's conversation, which a row's Mark as read on a mail thread reads whole (harmonize-inbox-view-controls D7). */
  conversation?: InboxConversationRef | undefined;
}

export interface ReadOptions {
  /** Each listed group's unread count, by group key. */
  listed?: ReadonlyMap<string, number> | undefined;
  /** Chat read jobs as useChatState reports them. */
  jobs?: readonly ChatReadJob[] | undefined;
  /**
   * Whether choices move the Inbox counts at once (default true). False for a host whose records may be outside
   * Inbox (Ask's thread pane): a pended change there could move a count the record is not in.
   */
  pendCounts?: boolean | undefined;
}

interface OverlayEntry {
  /** The group's unread count when chosen (a chat's: when its job completed). */
  base: number;
  /** What the group shows until the list carries another count. */
  shown: number;
  targetId: string;
  /**
   * A chat group whose conversation Mark read job has not settled. The target's own save re-reads the list with a
   * partial count meanwhile, so the entry applies whatever the list carries until the job completes or fails.
   */
  running: boolean;
  /** Whether the row's target is unread as drawn, when a row read action set the entry. */
  targetUnread?: boolean;
}
type Overlay = ReadonlyMap<string, OverlayEntry>;
type FailedAction =
  | { kind: 'record'; id: string; read: boolean }
  | { kind: 'chat'; group: ChosenGroup }
  | { kind: 'group'; group: ChosenGroup; view?: 'starred' };

export interface ReadState {
  /** The row's state now: true unread, false read, undefined for a source without read state. */
  unreadOf(row: InspectionItem): boolean | undefined;
  /** Record the user's choice for a row: true read, false unread. */
  mark(id: string, read: boolean): void;
  /** How the choices made here move the shown rows' unread count since the list read them: -1 per unread row marked read, +1 per read row marked unread. */
  delta: number;
  error: string;
  retry(): void;
  chooseUnread(id: string): (saved: boolean) => void;
  /** Mark a chosen group read at once (the target; a chat's whole conversation). A group with nothing unread writes nothing. */
  choose(group: ChosenGroup): void;
  /** A chosen group's state now: true unread, false read, undefined to draw the list's own value. */
  groupUnread(key: string): boolean | undefined;
  /**
   * A row's Mark as read (harmonize-inbox-view-controls D7): every unread message of the conversation, drawn read and
   * counted at once. A chat reads through its Mark read job; a mail thread through one main write. A repeat while it
   * runs does nothing.
   */
  markGroupRead(group: ChosenGroup, view?: 'starred'): void;
  /** A row's Mark as unread: the row's target, drawn unread and counted at once. */
  markGroupUnread(group: ChosenGroup): void;
  /** Whether a row's read is still running: its read action takes no input until it settles. */
  groupBusy(key: string): boolean;
}

export function useReadState(
  rows: readonly InspectionItem[],
  opened: string | null,
  opening: string | null = opened,
  options: ReadOptions = {},
): ReadState {
  const { listed, jobs } = options;
  const visitId = useOptionalNavigationHistory()?.visitId;
  const pendCounts = options.pendCounts ?? true;
  const pendCountsRef = useRef(pendCounts);
  pendCountsRef.current = pendCounts;
  /** A count change, unless this host does not pend them. */
  const pendCount = useCallback(
    (unread: Parameters<typeof inboxFilterCounts.pend>[0]): PendingHandle | null =>
      pendCountsRef.current ? inboxFilterCounts.pend(unread) : null,
    [],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // Each chosen target's account, for a later Mark unread of it.
  const targetAccounts = useRef(new Map<string, ReadAccount>());
  const [overlay, setOverlayState] = useState<Overlay>(() => new Map());
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  /** Drop the overlay entries `drop` names. */
  const dropOverlay = useCallback((drop: (key: string, entry: OverlayEntry) => boolean) => {
    const next = new Map([...overlayRef.current].filter(([key, entry]) => !drop(key, entry)));
    if (next.size === overlayRef.current.size) return;
    overlayRef.current = next;
    setOverlayState(next);
  }, []);
  const [choices, setChoices] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const choicesRef = useRef(choices);
  choicesRef.current = choices;
  const setChoice = useCallback((id: string, read: boolean | null) => {
    const next = new Map(choicesRef.current);
    if (read === null) next.delete(id);
    else next.set(id, read);
    choicesRef.current = next;
    setChoices(next);
  }, []);
  const unreadOf = useCallback(
    (row: InspectionItem): boolean | undefined =>
      !hasReadStatus(row.timestamp) || row.unread === undefined
        ? undefined
        : choices.has(row.id)
          ? !choices.get(row.id)
          : row.unread,
    [choices],
  );
  /** Pends the count change a direct choice makes: only when the record's state now is known and changes. */
  const pendFor = useCallback(
    (id: string, read: boolean): PendingHandle | null => {
      const row = rowsRef.current.find((item) => item.id === id);
      const unreadNow = choicesRef.current.has(id) ? !choicesRef.current.get(id) : row?.unread;
      const account =
        targetAccounts.current.get(id) ??
        (row?.accountId ? { source: row.source, accountId: row.accountId } : undefined);
      if (unreadNow === undefined || unreadNow !== read || !account) return null;
      return pendCount({ ...account, by: read ? -1 : 1 });
    },
    [pendCount],
  );
  const marked = useRef<string | null>(null),
    openingId = useRef(opening),
    explicit = useRef(new Set<string>());
  if (openingId.current !== opening) {
    openingId.current = opening;
    explicit.current.clear();
    marked.current = null;
  }
  const [error, setError] = useState(''),
    tickets = useRef(new Map<string, number>()),
    failed = useRef<FailedAction | null>(null);
  // Each group's choice generation and the target it chose. Every choose, and Mark unread of that target, starts a
  // new one; a chat job settles only for the generation that started it, so a superseded job changes nothing.
  const generations = useRef(new Map<string, { generation: number; targetId: string }>());
  const supersede = useCallback((targetId: string) => {
    for (const [key, value] of generations.current)
      if (value.targetId === targetId) generations.current.set(key, { ...value, generation: value.generation + 1 });
  }, []);
  const chooseUnread = useCallback(
    (id: string): ((saved: boolean) => void) => {
      const pending = pendFor(id, false);
      explicit.current.add(id);
      marked.current = id;
      const ticket = (tickets.current.get(id) ?? 0) + 1,
        previous = choicesRef.current.get(id);
      tickets.current.set(id, ticket);
      // An explicit unread retires a failed read of the same target, so Retry cannot mark it read again.
      const action = failed.current;
      if (action && (action.kind === 'record' ? action.id : action.group.targetId) === id) {
        failed.current = null;
        setError('');
      }
      dropOverlay((_, entry) => entry.targetId === id);
      supersede(id);
      setChoice(id, false);
      return (saved) => {
        if (saved) pending?.saved();
        else pending?.failed();
        if (tickets.current.get(id) !== ticket) return;
        if (!saved) setChoice(id, previous ?? null);
      };
    },
    [setChoice, dropOverlay, supersede, pendFor],
  );
  /** Saves a read choice; `pending` is the count change it carries (pended by the caller), settled with the save. */
  const save = useCallback(
    (id: string, read: boolean, pending: PendingHandle | null): void => {
      if (!read) {
        explicit.current.add(id);
        // Mark unread of a chosen target ends its group's overlay and choice: the row shows the choice again.
        dropOverlay((_, entry) => entry.targetId === id);
        supersede(id);
      }
      const ticket = (tickets.current.get(id) ?? 0) + 1;
      tickets.current.set(id, ticket);
      setError('');
      setChoice(id, read);
      // A choice Brief could not save falls back to what the list last read.
      // A saved choice moves the sidebar's unread count (lib/useInboxFilterCounts.ts).
      void brief()
        .setRecordRead(id, read)
        .then(
          () => {
            pending?.saved();
            window.dispatchEvent(new Event(READ_STATE_CHANGED));
          },
          () => {
            pending?.failed();
            if (tickets.current.get(id) !== ticket) return;
            failed.current = { kind: 'record', id, read };
            setError('Could not save this read choice.');
            setChoice(id, null);
            dropOverlay((_, entry) => entry.targetId === id);
          },
        );
    },
    [setChoice, dropOverlay, supersede],
  );
  const mark = useCallback(
    (id: string, read: boolean): void => {
      const row = rowsRef.current.find((item) => item.id === id);
      if (row && !hasReadStatus(row.timestamp)) return;
      save(id, read, pendFor(id, read));
    },
    [save, pendFor],
  );
  // A chat group's Mark read job, by job ID, with the choice generation that started it, until it completes or fails.
  const jobGroups = useRef(
      new Map<string, { group: ChosenGroup; generation: number; pending: PendingHandle | null }>(),
    ),
    jobsRef = useRef(jobs),
    listedRef = useRef(listed);
  const current = (key: string, generation: number): boolean => generations.current.get(key)?.generation === generation;
  jobsRef.current = jobs;
  listedRef.current = listed;
  /**
   * A chat group's job completed: from here its entry follows the mail rule against the count the list carries now,
   * so the row stays read until the re-read the completion asks for carries the saved state (no flicker), and is
   * gone at once when the list already carries it.
   */
  const settleChat = useCallback((key: string) => {
    const entry = overlayRef.current.get(key);
    if (!entry?.running) return;
    const next = new Map(overlayRef.current),
      count = listedRef.current?.get(key);
    if (count === undefined || count === entry.shown) next.delete(key);
    else next.set(key, { ...entry, base: count, running: false });
    overlayRef.current = next;
    setOverlayState(next);
  }, []);
  const failChat = useCallback(
    (group: ChosenGroup) => {
      dropOverlay((key) => key === group.key);
      failed.current = { kind: 'chat', group };
      setError('Could not save this read choice.');
    },
    [dropOverlay],
  );
  const settleJob = useCallback(
    (job: ChatReadJob) => {
      const tracked = jobGroups.current.get(job.id);
      if (!tracked) return;
      // Nothing resumes a paused job (a worker crash), so it ends here like a failed one.
      if (job.state === 'preparing' || job.state === 'running') return;
      jobGroups.current.delete(job.id);
      // The count change follows what the job did, whether or not a newer choice superseded it; a saved one asks the
      // counts, the sidebar total and warm pages to re-read, so a reply that predates it cannot keep it.
      if (job.state === 'complete') {
        tracked.pending?.saved();
        window.dispatchEvent(new Event(READ_STATE_CHANGED));
      } else tracked.pending?.failed();
      // A job a newer choice or Mark unread superseded settles nothing: no overlay change, no notice, no Retry.
      if (!current(tracked.group.key, tracked.generation)) return;
      if (job.state === 'complete') settleChat(tracked.group.key);
      else failChat(tracked.group);
    },
    [failChat, settleChat],
  );
  useEffect(() => {
    for (const job of jobs ?? []) settleJob(job);
  }, [jobs, settleJob]);
  // The first list read that carries another count for a chosen group ends its overlay for good (a chat's: once its
  // job has completed).
  useEffect(() => {
    if (listed) dropOverlay((key, entry) => !entry.running && listed.has(key) && listed.get(key) !== entry.base);
  }, [listed, dropOverlay]);
  const choose = useCallback(
    (group: ChosenGroup): void => {
      const generation = (generations.current.get(group.key)?.generation ?? 0) + 1;
      generations.current.set(group.key, { generation, targetId: group.targetId });
      // setRecordRead always bumps the record's choice revision, so a read group, or a read target, is not written.
      // A mail group whose target is read changes nothing (its older unread message stays as listed); a chat's
      // conversation job still reads the rest.
      if (group.unreadCount <= 0 || (!group.chat && !group.targetUnread)) return;
      const account =
        group.account ?? (group.chat ? { source: group.chat.source, accountId: group.chat.accountId } : undefined);
      if (account) targetAccounts.current.set(group.targetId, account);
      // Once per message: the target goes with its own save, and a chat's other unread messages with its Mark read
      // job (settled by the job's events through the count store, the page open or not).
      const pend = (by: number): PendingHandle | null => (account && by < 0 ? pendCount({ ...account, by }) : null);
      const targetPending = group.targetUnread ? pend(-1) : null;
      const pending = group.chat ? pend(-(group.unreadCount - (group.targetUnread ? 1 : 0))) : null;
      const next = new Map(overlayRef.current);
      next.set(group.key, {
        base: group.unreadCount,
        shown: group.chat ? 0 : group.unreadCount - 1,
        targetId: group.targetId,
        running: !!group.chat,
      });
      overlayRef.current = next;
      setOverlayState(next);
      if (group.targetUnread) save(group.targetId, true, targetPending);
      if (!group.chat) return;
      void brief()
        .markChatConversationRead(group.chat)
        .then(
          (job) => {
            pending?.job(job.id);
            jobGroups.current.set(job.id, { group, generation, pending });
            settleJob(job);
            // Progress may have reached the chat state before the start answered.
            const seen = jobsRef.current?.find((item) => item.id === job.id);
            if (seen) settleJob(seen);
          },
          () => {
            pending?.failed();
            if (current(group.key, generation)) failChat(group);
          },
        );
    },
    [save, settleJob, failChat, pendCount],
  );
  // A row's read actions start from what the row shows: while an entry applies, its drawn count and target state,
  // not the list's last read (final review: Mark as read right after Mark as unread found the stale 0).
  const shownGroup = (group: ChosenGroup): ChosenGroup => {
    const entry = overlayRef.current.get(group.key),
      count = listedRef.current?.get(group.key);
    if (!entry || count === undefined || !(entry.running || count === entry.base)) return group;
    return { ...group, unreadCount: entry.shown, targetUnread: entry.targetUnread ?? group.targetUnread };
  };
  // A row's Mark as read: a chat's conversation job, as choosing it does, or one write for a mail thread's every unread
  // message. A running entry for the group means a call is already out. Main's count settles it: when it marked fewer
  // messages than the row showed, the row is not drawn read and the counts and list re-read.
  const markGroupRead = useCallback(
    (chosen: ChosenGroup, view?: 'starred'): void => {
      const group = shownGroup(chosen);
      if (group.unreadCount <= 0 || overlayRef.current.get(group.key)?.running) return;
      if (group.chat || !group.conversation) {
        choose(group);
        return;
      }
      const conversation = group.conversation;
      const generation = (generations.current.get(group.key)?.generation ?? 0) + 1;
      generations.current.set(group.key, { generation, targetId: group.targetId });
      const pending = group.account ? pendCount({ ...group.account, by: -group.unreadCount }) : null;
      const next = new Map(overlayRef.current);
      next.set(group.key, {
        base: listedRef.current?.get(group.key) ?? group.unreadCount,
        shown: 0,
        targetId: group.targetId,
        running: true,
        targetUnread: false,
      });
      overlayRef.current = next;
      setOverlayState(next);
      setError('');
      void brief()
        .markInboxConversationRead(conversation, view)
        .then(
          ({ marked }) => {
            if (marked < group.unreadCount) pending?.failed();
            else pending?.saved();
            window.dispatchEvent(new Event(READ_STATE_CHANGED));
            if (!current(group.key, generation)) return;
            if (marked < group.unreadCount) dropOverlay((key) => key === group.key);
            else settleChat(group.key);
          },
          () => {
            pending?.failed();
            if (!current(group.key, generation)) return;
            dropOverlay((key) => key === group.key);
            failed.current = { kind: 'group', group: chosen, ...(view ? { view } : {}) };
            setError('Could not save this read choice.');
          },
        );
    },
    // shownGroup and current read refs only.
    [choose, pendCount, settleChat, dropOverlay],
  );
  // A row's Mark as unread: the target's own choice, with the group drawn unread until a list read carries it.
  const markGroupUnread = useCallback(
    (chosen: ChosenGroup): void => {
      const group = shownGroup(chosen);
      const account =
        group.account ?? (group.chat ? { source: group.chat.source, accountId: group.chat.accountId } : undefined);
      if (account) targetAccounts.current.set(group.targetId, account);
      const pending = !group.targetUnread && account ? pendCount({ ...account, by: 1 }) : null;
      save(group.targetId, false, pending);
      const next = new Map(overlayRef.current);
      next.set(group.key, {
        base: listedRef.current?.get(group.key) ?? chosen.unreadCount,
        shown: group.unreadCount + (group.targetUnread ? 0 : 1),
        targetId: group.targetId,
        running: false,
        targetUnread: true,
      });
      overlayRef.current = next;
      setOverlayState(next);
    },
    // shownGroup reads refs only.
    [save, pendCount],
  );
  useEffect(() => {
    if (!opened) {
      marked.current = null;
      return;
    }
    if (opened === marked.current || explicit.current.has(opened)) return;
    // Brief opened this address by itself: this opening is not the user's, so it marks nothing (REV-23).
    if (holdsEntryOpening(visitId, opening ?? opened)) {
      marked.current = opened;
      return;
    }
    const row = rows.find((item) => item.id === opened);
    // A record opened by its address waits for its row to arrive.
    if (!row) return;
    marked.current = opened;
    if (unreadOf(row)) mark(opened, true);
  }, [opened, opening, visitId, rows, unreadOf, mark]);
  // A chosen group applies while the list still carries the count it had when chosen, or while its chat job runs.
  const applying = (key: string): OverlayEntry | undefined => {
    const entry = overlay.get(key),
      count = listed?.get(key);
    return entry && count !== undefined && (entry.running || count === entry.base) ? entry : undefined;
  };
  // An applying group counts for its target, so the per-row loop skips that target. It moves the count from what
  // the list carries now to what it shows (for a running chat job the list may already carry part of it).
  let delta = 0;
  const covered = new Set<string>();
  for (const [key, entry] of overlay) {
    if (!applying(key)) continue;
    covered.add(entry.targetId);
    delta += entry.shown - (listed?.get(key) ?? entry.base);
  }
  // A row read again after a choice already carries it (row.unread equals the choice), so it adds nothing.
  for (const row of rows) {
    if (row.unread === undefined || !choices.has(row.id) || covered.has(row.id)) continue;
    const now = !choices.get(row.id);
    if (now !== row.unread) delta += now ? 1 : -1;
  }
  return {
    unreadOf,
    mark,
    delta,
    error,
    chooseUnread,
    choose,
    markGroupRead,
    markGroupUnread,
    groupBusy: (key) => overlay.get(key)?.running === true,
    groupUnread: (key) => {
      const entry = applying(key);
      return entry ? entry.shown > 0 : undefined;
    },
    retry: () => {
      const action = failed.current;
      if (!action) return;
      if (action.kind === 'record') {
        mark(action.id, action.read);
        return;
      }
      failed.current = null;
      setError('');
      if (action.kind === 'group') markGroupRead({ ...action.group }, action.view);
      else choose({ ...action.group });
    },
  };
}

/** U toggles the open record's read state, outside fields and editors. */
export function useToggleReadKey(toggle: (() => void) | null): void {
  useEffect(() => {
    if (!toggle) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'u' && event.key !== 'U') return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      // A key aimed at the window or document has no element to check.
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggle]);
}
