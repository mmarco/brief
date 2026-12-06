/**
 * One window editor for a main-owned, provider-neutral logical mail draft.
 *
 * Placement 'box' (the shared reader's reply box, improve-inbox-reply-composers D4): the editor mounts at once, and
 * for a Reply, Reply all or Forward with no open composer in this window, `composeOpen` waits for the first edit (a
 * document change, an attachment pick or a formatting control). Text typed meanwhile stays in the editor and saves
 * with the first revision. From and To always show; To and Cc start from the box's reply preview (`seed`, edit-email-
 * recipients D4) and stay read-only until it answers. Cc and Bcc show on demand (D2), and a reply's Subject behind Edit
 * subject (D3). Text no session took (a declined grant, a failed open, a session another composer holds) goes back to
 * the box when the composer unmounts (`onUnsavedText`), and the box hands it to the next mount of that target
 * (`boxText`).
 *
 * Every placement edits To, Cc and Bcc as `RecipientField` chips; Send first commits text still in a recipient input.
 */
import type { TextCarry, TextCarryRef } from '../../lib/textCarry';

import { Icon } from '../ui/Icon';
import type { ComposerPresentation } from '../../lib/composerPresentation';

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode,
} from 'react';
import type { MDXEditorMethods } from '@mdxeditor/editor';
import { brief } from '../../lib/brief.js';
import {
  claimComposer,
  composerKey,
  focusSession,
  focusSessionHolder,
  holdsSession,
  newComposerKey,
  sessionHolder,
  type ComposerHandle,
} from '../../lib/composeRegistry';
import { lossLabels, lossList } from '../../lib/composeLossLabels';
import {
  closedSession,
  forgetSession,
  keepText,
  openAnswers,
  takeText,
  type UnsentText,
} from '../../lib/composeSessions';
import { httpsLink } from '../../lib/externalLink';
import {
  isSendable,
  recipientEntries,
  type ComposeAccount,
  type ComposeFields,
  type ComposeReplyPreview,
  type ComposeSession,
  type ComposeStatus,
  type ComposeTarget,
  type MailProvider,
} from '../../../../shared/web/emailCompose';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { ComposeConflict } from './ComposeConflict';
import {
  ComposerActions,
  ComposerTip,
  composerControlMeta,
  composerControlSet,
  type ComposerControl,
  type ComposerSource,
} from './ComposerControls';
import { ComposeGrantDialog } from './ComposeGrantDialog';
import { ComposeLeavePrompt } from './ComposeLeavePrompt';
import { EmailBodyEditor } from './EmailBodyEditor';
import { RecipientField } from './RecipientField';
import './MailComposer.css';

const EMPTY: ComposeFields = { to: '', cc: '', bcc: '', subject: '', markdown: '' };
const ADDRESS_FIELDS = ['to', 'cc', 'bcc'] as const;
type AddressField = (typeof ADDRESS_FIELDS)[number];
const SAVE_DELAY_MS = 2_000;
const TITLES: Record<ComposeTarget['kind'], string> = {
  new: 'New message',
  reply: 'Reply',
  'reply-all': 'Reply all',
  forward: 'Forward',
  draft: 'Edit draft',
  resume: 'Edit draft',
};
const PROVIDERS: Record<MailProvider, string> = {
  gmail: 'Gmail',
  'apple-mail': 'Apple Mail',
  'outlook-mail': 'Outlook',
};
const sameFields = (a: ComposeFields, b: ComposeFields): boolean =>
  a.to === b.to && a.cc === b.cc && a.bcc === b.bcc && a.subject === b.subject && a.markdown === b.markdown;
const blocked = (status: ComposeStatus | null): boolean =>
  status !== null &&
  ['conflict', 'draft-gone', 'unknown', 'unsupported', 'undo', 'sending', 'accepted', 'sent', 'closed'].includes(
    status.state,
  );
/** Unsupported source can be corrected, and editing during Undo cancels that send via composeSave. */
const editingBlocked = (status: ComposeStatus | null): boolean =>
  status !== null &&
  ['conflict', 'draft-gone', 'unknown', 'sending', 'accepted', 'sent', 'closed'].includes(status.state);
const reason = (error: unknown): string => {
  const code = errorCode(error);
  switch (code) {
    case 'compose-not-allowed':
      return 'Sending needs permission for this account.';
    case 'account-removed':
    case 'email-compose-account-changed':
      return 'This account is no longer connected.';
    case 'draft-gone':
    case 'email-compose-draft-gone':
      return 'This draft is no longer available at the provider.';
    case 'invalid-address':
      return 'Correct the marked addresses.';
    case 'attachments-too-large':
      return 'The attachments exceed this provider’s size limit.';
    case 'attachments-invalid':
    case 'email-compose-file-unavailable':
      return 'An attachment is unavailable.';
    case 'reconnect-needed':
      return 'Reconnect this account in Settings.';
    case 'revision-conflict':
    case 'email-compose-stale-draft':
      return 'This draft changed outside Brief.';
    case 'email-compose-formatting-unavailable':
      return 'This formatting cannot be safely saved by the provider.';
    case 'email-compose-not-provider-saved':
      return 'This revision is saved locally, but not confirmed at the provider.';
    case 'email-compose-send-held':
      return 'This message has a send in progress. Check its outcome first.';
    case 'email-compose-quitting':
      return 'Brief quit before sending.';
    case 'email-compose-local-save-failed':
      return 'Brief could not save the latest changes on this Mac.';
    default:
      return 'This operation could not be confirmed. Your text stays in Brief.';
  }
};
const errorCode = (error: unknown): string => {
  const message = error instanceof Error ? error.message : '';
  return /(?:^|: )([a-z][a-z-]+)$/.exec(message)?.[1] ?? 'compose-unavailable';
};
/** Main's compose error code and the reason a composer shows for it, for hosts that make compose requests too. */
export { errorCode as composeErrorCode, reason as composeErrorReason };
/** Box: the To, Cc and subject a Reply, Reply all or Forward starts with, and the names the held message gives. */
export type BoxSeed = ComposeReplyPreview;
/** The box's text typed before its session opened, above main's opening body (a reply's quote, a forward's original). */
const joinTyped = (typed: string, opening: string): string =>
  !opening.trim() ? typed : !typed.trim() ? opening : `${typed.trimEnd()}\n\n${opening.replace(/^\n+/, '')}`;
/** Puts the caret at the end of the editor's `blocks`-th top-level block (the typed text kept above main's body). */
function caretAfterBlocks(section: HTMLElement | null, blocks: number): void {
  const content = section?.querySelector('.email-body-editor__content');
  const block = content?.children[blocks - 1];
  const selection = window.getSelection();
  if (!block || !selection) return;
  const range = document.createRange();
  range.selectNodeContents(block);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}
/** A box's To, Cc, Bcc and Subject the user changed before a session took them. */
export type BoxChanged = UnsentText['changed'];
/** Text a box wrote for its target that no session holds yet. */
export type BoxText = UnsentText;
const sizeLabel = (size: number): string =>
  size < 1024
    ? `${size} B`
    : size < 1024 ** 2
      ? `${Math.round(size / 1024)} KB`
      : `${(size / 1024 ** 2).toFixed(1)} MB`;

export function MailComposer({
  target,
  placement,
  onClosed,
  onYielded,
  onSession,
  autoFocus = true,
  account,
  onOpenFailed,
  inboxInline = false,
  leading,
  initialBody,
  carryRef,
  seed,
  boxText,
  onUnsavedText,

  onPresentationChange,
  onDraftStarted,
  renderSender,
}: {
  target: ComposeTarget;
  placement: 'inline' | 'pane' | 'box';
  renderSender?: (close: (after?: () => void) => void, busy: boolean) => ReactNode;
  onClosed: () => void;
  /**
   * This composer gave way to another one that holds its target or session (one composer per target), so it never
   * owned the draft. Called instead of `onClosed` when given: the holder's store entry must stay.
   */
  onYielded?: (() => void) | undefined;
  /** Every session main hands back, with its state: a resumed draft that was already sent reads `sent`. */
  onSession?: ((composeId: string, accountId: string, state: ComposeStatus['state']) => void) | undefined;
  autoFocus?: boolean | undefined;
  account?: ComposeAccount | undefined;
  /**
   * The opening target was refused (not the grant prompt), with main's code: a Contact's reply box drops a stale draft.
   * A box also gets the text typed for it (`typed`), so it can carry that text to another target.
   */
  onOpenFailed?: ((code: string, typed: BoxText | null) => void) | undefined;
  /** Drawn first in the footer, before Attach (a Contact's reply box puts its channel picker there). */
  inboxInline?: boolean;
  leading?: ReactNode | undefined;
  /** A new message's body, carried in from the reply box's channel just left (align-contact-page-with-mocks D6a). */
  initialBody?: string | undefined;
  /** Registers this composer's body for a Contact's reply box to carry across channels; Subject and recipients stay. */
  carryRef?: TextCarryRef | undefined;
  /**
   * Box: the To, Cc and Subject shown before the session opens (the reply preview, edit-email-recipients D4), with the
   * display names for their chips. `null` while the preview is pending: To and Cc show a loading state, and To, Cc and
   * Subject accept no edits. A field the user changed keeps their value.
   */
  seed?: BoxSeed | null | undefined;
  /**
   * Box: what the user wrote for this target that no session holds yet, from an earlier mount (it waits for the next
   * edit) or carried from a message main refused as a draft parent (`opens`: its session opens at once). A target that
   * already has a draft gets it above the draft's body.
   */
  boxText?: (BoxText & { opens: boolean }) | undefined;
  /** Box: this composer unmounted, or its open failed after it unmounted, holding text no session took. */
  onUnsavedText?: ((text: BoxText) => void) | undefined;

  onPresentationChange?: ((value: ComposerPresentation) => void) | undefined;
  onDraftStarted?: (() => void) | undefined;
}): JSX.Element | null {
  const [session, setSession] = useState<ComposeSession | null>(null);
  // A box shows its seed's Subject (a Forward's fields are open before the session) and the text the box kept for this
  // target (boxText); main's values replace the others when the session opens, below the kept text.
  const typedIn = useRef(placement === 'box' ? boxText : undefined);
  const [fields, setFields] = useState<ComposeFields>(() =>
    placement === 'box'
      ? {
          ...EMPTY,
          to: seed?.to ?? '',
          cc: seed?.cc ?? '',
          subject: seed?.subject ?? '',
          markdown: typedIn.current?.markdown ?? '',
          ...typedIn.current?.changed,
        }
      : EMPTY,
  );
  const [editorVersion, setEditorVersion] = useState(0);
  const [status, setStatus] = useState<ComposeStatus | null>(null);
  const [accounts, setAccounts] = useState<ComposeAccount[]>([]);
  const [notice, setNotice] = useState('');
  const [attachmentNotice, setAttachmentNotice] = useState('');
  // Cc and Bcc each show on demand, at once when they hold addresses, and stay until the composer unmounts (D2).
  const [ccShown, setCcShown] = useState(() => !!(typedIn.current?.changed.cc?.trim() || seed?.cc.trim()));
  const [bccShown, setBccShown] = useState(() => !!typedIn.current?.changed.bcc?.trim());
  /** The row the user just asked for: its input takes focus as it mounts. */
  const [asked, setAsked] = useState<'cc' | 'bcc' | 'subject' | null>(null);
  /** Box: a reply's Subject row, shown by Edit subject or by a changed subject (D3). */
  const [expandedTools, setExpandedTools] = useState(false);
  const [subjectShown, setSubjectShown] = useState(() => typedIn.current?.changed.subject !== undefined);
  /** Each recipient input's text that is not a chip yet: Send takes it (it commits first). */
  const [pending, setPending] = useState<Record<AddressField, string>>({ to: '', cc: '', bcc: '' });
  const commits = useRef<Record<AddressField, MutableRefObject<(() => void) | null>>>({
    to: { current: null },
    cc: { current: null },
    bcc: { current: null },
  });
  /** Lowercase address → display name known in this mount: the preview, chosen suggestions, "Name <address>" entries. */
  const [names, setNames] = useState<ReadonlyMap<string, string>>(
    () => new Map(Object.entries(seed?.names ?? {}).map(([address, name]) => [address.toLowerCase(), name])),
  );
  const [busy, setBusy] = useState(false);
  const [composing, setComposing] = useState(false);
  const composingRef = useRef(false);
  const [leaving, setLeaving] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const [grant, setGrant] = useState<{ account: ComposeAccount; byUser: boolean; retryFrom?: boolean } | null>(null);
  const [fromChoice, setFromChoice] = useState<ComposeAccount | null>(null);
  const [loadFailure, setLoadFailure] = useState(false);
  /** Set by a lossy draft's separate copy whose original reply parent is not held once (REV-08). */
  const [unthreaded, setUnthreaded] = useState(false);
  /**
   * Box: this composer opens its session at the first edit, not on mount (D4). A target already open in this window
   * (composeSessions) or a saved draft (resume) opens at once, as a reopened inline composer does.
   */
  const [deferred] = useState(
    () =>
      placement === 'box' &&
      (target.kind === 'reply' || target.kind === 'reply-all' || target.kind === 'forward') &&
      !openAnswers(target.recordId).includes(target.kind),
  );
  const id = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<MDXEditorMethods>(null);
  const toRef = useRef<HTMLInputElement>(null);
  const sessionRef = useRef(session);
  const fieldsRef = useRef(fields);
  const statusRef = useRef(status);
  const onClosedRef = useRef(onClosed);
  const afterClose = useRef<(() => void) | undefined>(undefined);
  const onYieldedRef = useRef(onYielded);
  const onSessionRef = useRef(onSession);
  const onOpenFailedRef = useRef(onOpenFailed);
  const onUnsavedTextRef = useRef(onUnsavedText);
  const mounted = useRef(true);
  const finished = useRef(false);
  const dirtySaved = useRef<ComposeFields>(EMPTY);
  const saving = useRef<Promise<ComposeSession | null> | null>(null);
  const sendPending = useRef(false);
  const focusOnOpen = useRef(false);
  const newKey = useRef<string | null>(null);
  /** A deferred box's composeOpen in flight, started by its first edit. */
  const opening = useRef<Promise<void> | null>(null);
  /** After main's opening body joins the typed text: the typed blocks the caret goes back after. */
  const caretBlocks = useRef<number | null>(null);
  const grantRef = useRef(grant);
  grantRef.current = grant;
  /** A deferred box's To, Cc, Bcc and Subject the user changed before the session: they win over main's values. */
  const changedBefore = useRef(
    new Set(Object.keys(typedIn.current?.changed ?? {}) as ('to' | 'cc' | 'bcc' | 'subject')[]),
  );
  /** This mount changed the draft (an edit, a file, carried text): an unedited box makes no save as it unmounts. */
  const editedRef = useRef(false);
  /**
   * A deferred box's opening body that waits to join the typed text: until the editor shows it, a keystroke keeps it
   * below (`joinBase`); during an IME composition the join waits for its end (`afterComposition`).
   */
  const joinBase = useRef<ComposeFields | null>(null);
  const afterComposition = useRef<(() => void) | null>(null);
  /**
   * A deferred box whose session another composer turned out to hold: its typed text stays here, read-only, with a
   * notice, and is never dropped (the holder keeps its own text).
   */
  const [orphanOf, setOrphanOf] = useState<string | null>(null);
  const orphanRef = useRef(orphanOf);
  orphanRef.current = orphanOf;
  sessionRef.current = session;
  fieldsRef.current = fields;
  statusRef.current = status;
  onClosedRef.current = onClosed;
  onYieldedRef.current = onYielded;
  onSessionRef.current = onSession;
  onOpenFailedRef.current = onOpenFailed;
  onUnsavedTextRef.current = onUnsavedText;

  const learnNames = useCallback((pairs: Iterable<readonly [string, string]>): void => {
    setNames((now) => {
      let next: Map<string, string> | null = null;
      for (const [address, name] of pairs) {
        const key = address.toLowerCase();
        if (name && now.get(key) !== name) (next ??= new Map(now)).set(key, name);
      }
      return next ?? now;
    });
  }, []);
  /** Shows the Cc and Bcc rows that hold addresses. */
  const showCopies = useCallback((shown: Pick<ComposeFields, 'cc' | 'bcc'>): void => {
    if (shown.cc.trim()) setCcShown(true);
    if (shown.bcc.trim()) setBccShown(true);
  }, []);
  const finish = useCallback((): void => {
    if (finished.current) return;
    finished.current = true;
    (afterClose.current ?? onClosedRef.current)();
  }, []);
  const yieldToHolder = useCallback((): void => {
    if (finished.current) return;
    finished.current = true;
    (onYieldedRef.current ?? onClosedRef.current)();
  }, []);
  /** Box: text typed here that no session holds. */
  const typedText = (): BoxText | null => {
    if (placement !== 'box') return null;
    const own = fieldsRef.current,
      changed: BoxChanged = {};
    for (const name of changedBefore.current) changed[name] = own[name];
    return own.markdown.trim() || changedBefore.current.size > 0 ? { markdown: own.markdown, changed } : null;
  };
  const handOver = (): void => {
    const text = typedText();
    if (text) onUnsavedTextRef.current?.(text);
  };
  const focus = useCallback((): void => {
    sectionRef.current?.scrollIntoView?.({ block: 'nearest' });
    bodyRef.current?.focus();
    if (sectionRef.current && !sectionRef.current.contains(document.activeElement)) sectionRef.current.focus();
  }, []);
  const accept = useCallback(
    (next: ComposeSession, replaceFields = false): void => {
      if (finished.current) return;
      sessionRef.current = next;
      statusRef.current = next.status;
      dirtySaved.current = next.fields;
      if (replaceFields) {
        fieldsRef.current = next.fields;
      }
      if (!mounted.current) return;
      setSession(next);
      setStatus(next.status);
      if (replaceFields) {
        setFields(next.fields);
        setEditorVersion((version) => version + 1);
        showCopies(next.fields);
      }
      onSessionRef.current?.(next.composeId, next.accountId, next.status.state);
    },
    [showCopies],
  );
  const saveLatest = useCallback(async (): Promise<ComposeSession | null> => {
    if (saving.current) {
      await saving.current;
      if (!sameFields(fieldsRef.current, dirtySaved.current)) return saveLatest();
      return sessionRef.current;
    }
    const current = sessionRef.current;
    if (!current || sameFields(fieldsRef.current, dirtySaved.current) || editingBlocked(statusRef.current))
      return current;
    const asked = { ...fieldsRef.current };
    const run = brief()
      .composeSave(current.composeId, current.revision, asked)
      .then((next) => {
        if (sessionRef.current?.composeId === current.composeId) accept(next);
        return next;
      })
      .catch((error: unknown) => {
        if (mounted.current) {
          const code = errorCode(error);
          setNotice(reason(error));
          setStatus(
            code === 'email-compose-stale-draft' || code === 'revision-conflict'
              ? { ...current.status, state: 'conflict' }
              : code === 'email-compose-draft-gone' || code === 'draft-gone'
                ? { ...current.status, state: 'draft-gone' }
                : { ...current.status, state: 'save-failed', code },
          );
          if (code === 'compose-not-allowed')
            setGrant({
              account: { accountId: current.accountId, address: current.from, provider: current.provider },
              byUser: sendPending.current,
            });
        }
        return null;
      });
    saving.current = run;
    const saved = await run;
    if (saving.current === run) saving.current = null;
    // The user may have typed during the save. Only the latest fields follow it, in order.
    if (saved && !sameFields(fieldsRef.current, dirtySaved.current)) return saveLatest();
    return saved;
  }, [accept]);
  const flush = useCallback(async (): Promise<ComposeSession | null> => {
    const saved = await saveLatest();
    if (!saved || blocked(statusRef.current)) return saved;
    try {
      const next = await brief().composeFlush(saved.composeId);
      accept(next);
      return next;
    } catch (error) {
      if (mounted.current) setNotice(reason(error));
      return null;
    }
  }, [accept, saveLatest]);

  /**
   * Text still in a recipient input is part of the message: it becomes chips (edit-email-recipients ruling 5). Send,
   * Close, Escape and the leave guard's close run it first, so no exit drops a typed address.
   */
  const commitPending = useCallback((): void => {
    for (const name of ADDRESS_FIELDS) commits.current[name].current?.();
  }, []);
  const close = useCallback(async (): Promise<'closed' | 'unsaved'> => {
    if (finished.current) return 'closed';
    commitPending();
    // A box whose first edit is opening its session: that text closes with the session, not without it.
    if (!sessionRef.current && opening.current) await opening.current;
    const current = sessionRef.current;
    // A box's text that no session took (a declined grant, a failed open) is not saved anywhere yet.
    if (!current) return typedText() ? 'unsaved' : 'closed';
    if (statusRef.current?.state === 'unknown') {
      if (statusRef.current.operation !== 'send') return 'unsaved';
      // A frozen lost send holds no unsaved text: end main's session (and its Gmail read hold) with no provider
      // effect, so acquisition can bring in the Sent message that Check again matches (BUG-016).
      await brief()
        .composeAbandon(current.composeId)
        .catch(() => {});
      forgetSession(current.composeId);
      return 'closed';
    }
    if (['undo', 'sending', 'accepted', 'sent'].includes(statusRef.current?.state ?? '')) return 'closed';
    const saved = await flush();
    if (!saved || saved.status.state === 'conflict' || saved.status.state === 'unknown') return 'unsaved';
    try {
      const result = await brief().composeClose(saved.composeId);
      if (result.kind === 'closed') {
        closedSession(saved.composeId, Date.now());
        return 'closed';
      }
    } catch (error) {
      if (mounted.current) setNotice(reason(error));
    }
    return 'unsaved';
  }, [commitPending, flush]);
  const handle = useMemo<ComposerHandle>(
    () => ({
      focus,
      composeId: () => (finished.current ? null : (sessionRef.current?.composeId ?? null)),
      close,
      // A Send request in flight counts from the click: a quit then keeps this composer open while main drains it.
      sendPending: () =>
        !finished.current &&
        (sendPending.current || ['undo', 'sending', 'accepted'].includes(statusRef.current?.state ?? '')),
      abandon: () => {
        const current = sessionRef.current;
        if (current)
          void brief()
            .composeAbandon(current.composeId)
            .catch(() => {});
        sessionRef.current = null;
      },
    }),
    [close, focus],
  );
  const key = composerKey(target) ?? (newKey.current ??= newComposerKey());
  const targetIdentity = JSON.stringify(target);
  useEffect(() => {
    // The reader's box claims with its thread, not by a user action: a held target yields with no focus move.
    const release = claimComposer(key, handle, placement !== 'box');
    if (release === false) {
      setDuplicate(true);
      yieldToHolder();
      return;
    }
    return release;
  }, [key, handle, yieldToHolder]);

  const open = useCallback(
    async (nextTarget: ComposeTarget): Promise<void> => {
      setLoadFailure(false);
      try {
        const next = await brief().composeOpen(nextTarget);
        // A deferred box's text typed while this opened (D4): it saves with the first revision.
        const typed = deferred ? fieldsRef.current.markdown : '';
        const edited = deferred && (typed.trim() !== '' || changedBefore.current.size > 0);
        /** Main's fields, with what the user wrote before the session over them. */
        const withTyped = (base: ComposeFields): ComposeFields => {
          const own = fieldsRef.current,
            joined = { ...base, markdown: joinTyped(own.markdown, base.markdown) };
          for (const name of changedBefore.current) joined[name] = own[name];
          return joined;
        };
        if (!mounted.current || finished.current) {
          if (holdsSession(next.composeId)) {
            // Another composer holds the session: the text typed here goes back to the box.
            if (!finished.current && edited) handOver();
            return;
          }
          if (!finished.current && edited) {
            // The box changed target while this opened: its text still saves to this target's draft, and the box
            // learns the session, so returning to the target reopens it.
            const fields = withTyped(next.fields);
            onSessionRef.current?.(next.composeId, next.accountId, next.status.state);
            keepText(next.composeId, fields);
            void (async () => {
              try {
                await brief().composeSave(next.composeId, next.revision, fields);
                await brief().composeFlush(next.composeId);
                const result = await brief().composeClose(next.composeId);
                if (result.kind === 'closed') closedSession(next.composeId, Date.now());
              } catch {
                /* Keep the text for a remount; main retains private preparation. */
              }
            })();
            return;
          }
          void brief()
            .composeClose(next.composeId)
            .catch(() => {});
          return;
        }
        // Another composer holds this session. The box never moves focus there by opening; other placements do.
        if (placement === 'box' ? sessionHolder(next.composeId, handle) : focusSessionHolder(next.composeId, handle)) {
          if (edited) {
            setOrphanOf(next.composeId);
            return;
          }
          setDuplicate(true);
          yieldToHolder();
          return;
        }
        const kept = takeText(next.composeId);
        if (deferred) {
          accept(next);
          // The text this session's composer left when it unmounted is its latest; the box's typed text goes above it.
          const base = kept ?? next.fields;
          const join = (): void => {
            // Read the typed text now: the user may have typed since main answered.
            const now = fieldsRef.current.markdown,
              joined = withTyped(base);
            fieldsRef.current = joined;
            if (!mounted.current) return;
            setFields(joined);
            showCopies(joined);
            if (joined.markdown !== now) {
              // Main's opening body (a quote, a forward's original) goes below the typed text; the caret stays after
              // it. Until the editor shows it, a keystroke keeps it (edit).
              const content = sectionRef.current?.querySelector('.email-body-editor__content');
              caretBlocks.current =
                content && content.contains(document.activeElement) ? Math.max(1, content.children.length) : null;
              joinBase.current = base;
              setEditorVersion((version) => version + 1);
            }
          };
          // Replacing the document would break an IME composition in progress: the join waits for its end.
          if (composingRef.current) afterComposition.current = join;
          else join();
          setNotice('');
          setGrant(null);
          return;
        }
        accept(next, true);
        // A box's text from another target or an earlier mount goes above this target's draft (or main's body).
        const own = typedIn.current,
          base = kept ?? next.fields,
          joinedIn =
            own && (own.markdown.trim() || Object.keys(own.changed).length > 0)
              ? { ...base, ...own.changed, markdown: joinTyped(own.markdown, base.markdown) }
              : null;
        const carried =
          !kept && !joinedIn && initialBody !== undefined && next.kind === 'new'
            ? { ...next.fields, markdown: initialBody }
            : null;
        if (joinedIn) editedRef.current = true;
        if (joinedIn || kept || carried) {
          const shown = joinedIn ?? kept ?? carried!;
          fieldsRef.current = shown;
          setFields(shown);
          showCopies(shown);
          setEditorVersion((version) => version + 1);
        }
        setNotice('');
        setGrant(null);
        focusOnOpen.current = autoFocus;
      } catch (error) {
        if (!mounted.current) {
          // A deferred box's open that fails after it unmounted: its text goes back to the box. (Other mounts handed
          // their text over as they unmounted.)
          if (deferred && !finished.current) handOver();
          return;
        }
        if (errorCode(error) === 'compose-not-allowed') {
          const known =
            account ?? accounts.find((a) => a.accountId === (nextTarget.kind === 'new' ? nextTarget.accountId : ''));
          if (known) {
            // A box asks at its first edit: the user's own action.
            setGrant({ account: known, byUser: autoFocus || deferred });
            return;
          }
        }
        setNotice(reason(error));
        setLoadFailure(true);
        onOpenFailedRef.current?.(errorCode(error), typedText());
      }
    },
    [accept, account, accounts, autoFocus, deferred, handle, showCopies, yieldToHolder],
  );
  // The opening target is stable for this mount. A grant explicitly retries it.
  const openRef = useRef(open);
  openRef.current = open;
  /** A deferred box's first edit: opens its session once (a failure or a pending grant waits for Try again). */
  const startOpen = useCallback((): Promise<void> => {
    if (!deferred || sessionRef.current || finished.current || grantRef.current || orphanRef.current)
      return Promise.resolve();
    if (!opening.current) {
      const run: Promise<void> = openRef.current(target).finally(() => {
        if (!sessionRef.current && opening.current === run) opening.current = null;
      });
      opening.current = run;
    }
    return opening.current;
    // The target is stable for this mount (see the open effect below).
  }, [deferred, targetIdentity]);
  useEffect(() => {
    // The editor applied the replaced document before this effect (child effects run first).
    joinBase.current = null;
    if (caretBlocks.current === null) return;
    const blocks = caretBlocks.current;
    caretBlocks.current = null;
    // The editor applies the replaced document after this commit.
    const frame = requestAnimationFrame(() => caretAfterBlocks(sectionRef.current, blocks));
    return () => cancelAnimationFrame(frame);
  }, [editorVersion]);
  useEffect(() => {
    mounted.current = true;
    if (!deferred) void openRef.current(target);
    // A body carried in from a message main refused is an edit already: it saves to this target. Text from an earlier
    // mount waits for the next edit, so coming back asks nothing.
    else if (typedIn.current?.opens && typedText()) void startOpen();
    return () => {
      mounted.current = false;
      // The join of a session that opened during an IME composition: the draft gets main's body too.
      afterComposition.current?.();
      afterComposition.current = null;
      const current = sessionRef.current;
      if (!current) {
        // Text no session took goes back to the box. An open in flight decides when it lands.
        if (!opening.current) handOver();
        return;
      }
      if (finished.current) return;
      // The explicit Send owns its flush and dispatch even if acquisition recycles this reader row.
      if (sendPending.current) return;
      if (statusRef.current?.state === 'unknown' && statusRef.current.operation !== 'send') {
        keepText(current.composeId, fieldsRef.current);
        return;
      }
      if (['undo', 'sending', 'accepted', 'sent', 'unknown'].includes(statusRef.current?.state ?? '')) {
        forgetSession(current.composeId);
        return;
      }
      keepText(current.composeId, fieldsRef.current);
      // An unedited box (a thread opened with a saved draft) only ends its session: browsing saves nothing.
      const unedited = placement === 'box' && !editedRef.current && sameFields(fieldsRef.current, dirtySaved.current);
      // A recycled reader row must hand its newest text to main before closing the held draft.
      void (async () => {
        try {
          if (!unedited) {
            if (!sameFields(fieldsRef.current, dirtySaved.current))
              await brief().composeSave(current.composeId, current.revision, fieldsRef.current);
            await brief().composeFlush(current.composeId);
          }
          const result = await brief().composeClose(current.composeId);
          if (result.kind === 'closed') closedSession(current.composeId, Date.now());
        } catch {
          /* Keep the text for a remount; main retains private preparation. */
        }
      })();
    };
  }, [targetIdentity]);
  // Box: the preview answered after mount (or the box handed a new one). It fills the fields the user has not changed,
  // until a session holds the draft.
  const seedShown = useRef(seed);
  useEffect(() => {
    if (placement !== 'box' || !seed || seedShown.current === seed) return;
    seedShown.current = seed;
    learnNames(Object.entries(seed.names));
    if (sessionRef.current) return;
    const next = { ...fieldsRef.current };
    for (const name of ['to', 'cc', 'subject'] as const) if (!changedBefore.current.has(name)) next[name] = seed[name];
    fieldsRef.current = next;
    setFields(next);
    showCopies(next);
  }, [seed]);
  // Names the draft's own entries give ("Name <address>"), so the chip keeps the name if the entry comes back bare.
  useEffect(() => {
    learnNames(
      ADDRESS_FIELDS.flatMap((name) =>
        recipientEntries(fields[name]).flatMap((entry) =>
          entry.valid && entry.name ? [[entry.address, entry.name] as const] : [],
        ),
      ),
    );
  }, [fields.to, fields.cc, fields.bcc, learnNames]);
  useEffect(() => {
    if (!session || !focusOnOpen.current) return;
    focusOnOpen.current = false;
    if (session.kind === 'new' || session.kind === 'forward') toRef.current?.focus();
    else bodyRef.current?.focus(undefined, { defaultSelection: 'rootStart' });
  }, [session]);
  useEffect(() => {
    if (target.kind !== 'new') return;
    let live = true;
    void brief()
      .composeAccounts()
      .then((list) => {
        if (live) setAccounts(list);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [target.kind]);
  useEffect(
    () =>
      brief().onComposeStatus((next) => {
        if (next.composeId !== sessionRef.current?.composeId || finished.current) return;
        if (statusRef.current && next.revision < statusRef.current.revision) return;
        statusRef.current = next;
        setStatus(next);
        if (next.state === 'sent' || next.state === 'closed') finish();
      }),
    [finish],
  );
  useEffect(() => {
    if (!session || composing || sameFields(fields, dirtySaved.current) || editingBlocked(status)) return;
    const timer = setTimeout(() => {
      void saveLatest();
    }, SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [composing, fields, session, status, saveLatest]);

  useEffect(() => {
    if (!carryRef) return;
    const handle: TextCarry = {
      text: () => fieldsRef.current.markdown,
      exchange: async (next) => {
        if (!sessionRef.current || editingBlocked(statusRef.current)) return null;
        const previous = fieldsRef.current.markdown;
        const shown = { ...fieldsRef.current, markdown: next };
        fieldsRef.current = shown;
        if (mounted.current) {
          setFields(shown);
          setEditorVersion((version) => version + 1);
        }
        const saved = await saveLatest();
        if (saved && saved.fields.markdown === next) return previous;
        // Not saved: the body goes back to what it held, so nothing moves.
        fieldsRef.current = { ...fieldsRef.current, markdown: previous };
        if (mounted.current) {
          setFields(fieldsRef.current);
          setEditorVersion((version) => version + 1);
        }
        return null;
      },
    };
    carryRef.current = handle;
    return () => {
      if (carryRef.current === handle) carryRef.current = null;
    };
  }, [carryRef, saveLatest]);
  const edit = (name: keyof ComposeFields, value: string): void => {
    editedRef.current = true;
    // Main's opening body is not in the editor yet: a keystroke now keeps it below the typed text.
    const base = name === 'markdown' ? joinBase.current : null;
    const next = { ...fieldsRef.current, [name]: base ? joinTyped(value, base.markdown) : value };
    fieldsRef.current = next;
    setFields(next);
    if (base) setEditorVersion((version) => version + 1);
    setNotice('');
    if (deferred && !sessionRef.current && name !== 'markdown') changedBefore.current.add(name);
    if (deferred && !sessionRef.current && !loadFailure) void startOpen();
    // The send timer is already running. The first completed keystroke must cancel it before the idle autosave delay.
    if (statusRef.current?.state === 'undo' && !composingRef.current) void saveLatest();
  };
  const runSession = async (
    action: (current: ComposeSession) => Promise<ComposeSession>,
    replaceFields = false,
  ): Promise<void> => {
    const current = sessionRef.current;
    if (!current || busy) return;
    setBusy(true);
    try {
      accept(await action(current), replaceFields);
      setNotice('');
    } catch (error) {
      setNotice(reason(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const send = async (): Promise<void> => {
    commitPending();
    if (!sessionRef.current || busy || composing || !isSendable(fieldsRef.current) || blocked(statusRef.current))
      return;
    setBusy(true);
    sendPending.current = true;
    try {
      const current = await flush();
      if (!current || !sendPending.current || blocked(statusRef.current)) return;
      accept(await brief().composeSend(current.composeId, current.revision));
    } catch (error) {
      if (mounted.current) setNotice(reason(error));
    } finally {
      sendPending.current = false;
      const held = sessionRef.current;
      if (!mounted.current && held && !sameFields(fieldsRef.current, dirtySaved.current))
        keepText(held.composeId, fieldsRef.current);
      if (mounted.current) setBusy(false);
    }
  };
  const pick = async (): Promise<void> => {
    editedRef.current = true;
    // A box's attachment pick is a first edit: its session opens first.
    if (deferred && !sessionRef.current && !busy && !loadFailure) await startOpen();
    if (!sessionRef.current || busy || !mounted.current) return;
    setBusy(true);
    try {
      const current = await flush();
      if (!current || blocked(statusRef.current)) return;
      const result = await brief().composePickAttachments(current.composeId, current.revision);
      accept(result.session);
      setAttachmentNotice(
        [
          result.refused ? 'Some files exceed the provider’s size limit.' : '',
          result.unreadable ? 'Some files could not be read.' : '',
        ]
          .filter(Boolean)
          .join(' '),
      );
    } catch (error) {
      setAttachmentNotice(reason(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const remove = (attachmentId: string): void => {
    void runSession(async () => {
      const current = await flush();
      if (!current || blocked(statusRef.current)) throw new Error('compose-unavailable');
      return brief().composeRemoveAttachment(current.composeId, current.revision, attachmentId);
    });
  };
  const changeFrom = (next: ComposeAccount): void => {
    setFromChoice(null);
    void runSession(async () => {
      const current = await flush();
      if (!current || blocked(statusRef.current)) throw new Error('compose-unavailable');
      try {
        return await brief().composeCloneFrom(current.composeId, current.revision, next.accountId);
      } catch (error) {
        if (errorCode(error) === 'compose-not-allowed') setGrant({ account: next, byUser: true, retryFrom: true });
        throw error;
      }
    }, true);
  };
  const resolve = (choice: 'load-provider' | 'keep-separate'): void => {
    void runSession(async (current) => {
      let latest = current;
      if (
        choice === 'keep-separate' &&
        (statusRef.current?.state === 'draft-gone' || statusRef.current?.state === 'conflict')
      ) {
        if (saving.current) await saving.current;
        latest = sessionRef.current ?? current;
        if (latest.composeId !== current.composeId) throw new Error('compose-unavailable');
        if (!sameFields(fieldsRef.current, latest.fields)) {
          latest = await brief().composeSave(latest.composeId, latest.revision, { ...fieldsRef.current });
          accept(latest);
        }
      }
      return brief().composeResolveConflict(latest.composeId, choice, latest.revision);
    }, true);
  };
  /** The lossy-draft choice (REV-08, D5): the latest private text is saved first, then the choice is bound to it. */
  const resolveImport = (choice: 'convert' | 'separate'): void => {
    void runSession(async (current) => {
      const latest = await saveLatest();
      if (!latest || latest.composeId !== current.composeId) throw new Error('compose-unavailable');
      const next = await brief().composeResolveImport(latest.composeId, choice, latest.revision);
      if (choice === 'separate') setUnthreaded(next.unthreadedCopy === true);
      return next;
    }, choice === 'separate');
  };
  /** Continue in Gmail/Outlook: MailDetail's Open in action on the held draft's own record. Brief writes nothing. */
  const continueInProvider = async (): Promise<void> => {
    const current = sessionRef.current;
    if (!current || busy) return;
    const unavailable = `This draft can't be opened in ${PROVIDERS[current.provider]} from here.`;
    if (!current.draftRecordId) {
      setNotice(unavailable);
      return;
    }
    setBusy(true);
    try {
      const detail = await brief().inspectContent(current.draftRecordId);
      const link = detail && 'deepLinkUri' in detail ? detail.deepLinkUri : null;
      const uri = current.provider === 'outlook-mail' ? httpsLink(link) : link;
      if (uri) await brief().openExternal(uri);
      else setNotice(unavailable);
    } catch (error) {
      setNotice(reason(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const closeClicked = async (after?: () => void): Promise<void> => {
    if (busy) return;
    afterClose.current = after;
    setBusy(true);
    const result = await close();
    if (mounted.current) setBusy(false);
    if (result === 'closed') finish();
    else setLeaving(true);
  };
  const discard = async (): Promise<void> => {
    const current = sessionRef.current;
    if (!current || busy || (status && ['undo', 'sending', 'accepted', 'unknown', 'sent'].includes(status.state)))
      return;
    setBusy(true);
    try {
      const result = await brief().composeDiscard(current.composeId);
      if (result.kind === 'discarded') finish();
      else if (result.kind === 'conflict') setStatus({ ...current.status, state: 'conflict' });
      else if (result.kind === 'unknown') setStatus({ ...current.status, state: 'unknown', operation: 'discard' });
      else setNotice('Discard is unavailable. The draft remains in Brief.');
    } catch (error) {
      setNotice(reason(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || composing || grant || leaving || fromChoice) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      if (!busy) void send();
    } else if (event.key === 'Escape') {
      // An embedded reader tray owns collapse; its mounted controller keeps saving normally.

      if (placement === 'box' && onPresentationChange) return;

      event.preventDefault();
      // The box saves its draft and stays; other placements close with the save and leave rules.
      if (placement === 'box') {
        commitPending();
        void flush();
      } else void closeClicked();
    }
  };

  const className = `mail-composer mail-composer--${placement}${renderSender ? ' mail-composer--message' : ''}`;
  const untouched = Boolean(renderSender && !editedRef.current);
  const title = TITLES[target.kind];
  const frozen = busy || blocked(status);
  // An imported draft's losses, not authored Markdown: the choice panel replaces the editor error.
  const importLosses = status?.state === 'unsupported' && status.importBlocked ? lossLabels(status.reasons) : null;
  const editorFrozen = busy || editingBlocked(status) || orphanOf !== null;
  const ready = session !== null && !loadFailure;
  // Send also counts a recipient input's pending text: it commits that text first.
  const withPending = { ...fields };
  for (const name of ADDRESS_FIELDS)
    if (pending[name].trim())
      withPending[name] = [fields[name], pending[name]].filter((text) => text.trim()).join(', ');
  const canSend = ready && !frozen && !composing && isSendable(withPending);
  const canChangeFrom = ready && session.kind === 'new' && accounts.length > 1 && !frozen;
  const provider = session ? PROVIDERS[session.provider] : 'provider';
  // The reason files cannot change now, or null; the icons stay focusable and show it.
  // A deferred box opens at once when its first edit is a file pick.
  const boxOpening = deferred && !session;
  const filesLocked = !ready
    ? boxOpening && !loadFailure
      ? null
      : 'The draft is still opening.'
    : busy
      ? 'Wait for the current action to finish.'
      : blocked(status)
        ? 'Files cannot change in this draft now.'
        : null;
  // Every mail provider offers the same footer actions, so a session still opening uses Gmail's set.
  const mailSource: ComposerSource = session?.provider ?? 'gmail';
  const actionControls: ComposerControl[] = composerControlSet(mailSource, { group: false }).actions.flatMap(
    (id): ComposerControl[] =>
      id === 'attach'
        ? [{ id, ...composerControlMeta(id, mailSource), disabled: filesLocked, onActivate: () => void pick() }]
        : [],
  );
  const dirty = !sameFields(fields, dirtySaved.current);
  const currentStatus = status?.revision === session?.revision ? status : null;
  const providerSavedRevision = currentStatus
    ? currentStatus.providerSavedRevision
    : (session?.providerSavedRevision ?? null);
  const localSavedRevision = currentStatus ? currentStatus.localSavedRevision : (session?.localSavedRevision ?? null);
  const providerVersionAtRisk = dirty || (session !== null && providerSavedRevision !== session.revision);
  const saveLine = (() => {
    if (!session) return '';
    if (dirty) return 'Unsaved changes on this Mac';
    if (currentStatus?.state === 'saving') return 'Saving to provider…';
    if (currentStatus?.state === 'save-failed')
      return localSavedRevision === null || localSavedRevision < session.revision
        ? `Not saved locally or to ${provider}`
        : `Saved locally · Not saved to ${provider}`;
    if (currentStatus?.state === 'local' || providerSavedRevision === null || providerSavedRevision < session.revision)
      return `Saved locally · Not saved to ${provider}`;
    return `Saved to ${provider}`;
  })();

  const hasDraft =
    session !== null || !!fields.markdown || busy || ADDRESS_FIELDS.some((name) => !!pending[name].trim());

  const presentationError =
    notice ||
    (status?.state === 'unknown'
      ? 'Outcome unknown. Open reply to check the current operation.'
      : status?.state === 'conflict'
        ? 'This draft changed outside Brief.'
        : status?.state === 'draft-gone'
          ? 'This draft is no longer at the provider.'
          : status?.state === 'save-failed'
            ? saveLine
            : status?.state === 'not-sent'
              ? `Not sent. ${reason(new Error(status.code))}`
              : null);

  const presentationStatus =
    status?.state === 'undo'
      ? 'Send pending. Open reply for Undo.'
      : status?.state === 'sending'
        ? 'Sending…'
        : status?.state === 'accepted'
          ? 'Accepted by provider; checking sent evidence.'
          : busy
            ? 'Saving reply…'
            : saveLine || null;

  useEffect(() => {
    onPresentationChange?.({ hasDraft, statusText: presentationStatus, blockingError: presentationError });
  }, [onPresentationChange, hasDraft, presentationStatus, presentationError]);

  if (duplicate) return null;

  // Box: To, Cc and Subject wait for the reply preview (D4). A Reply's Subject stays behind Edit subject until asked or
  // changed.
  const previewPending = placement === 'box' && seed === null && !session;
  const subjectHidden =
    !inboxInline && placement === 'box' && (session?.kind ?? target.kind) !== 'forward' && !subjectShown;
  const addressRow = (name: AddressField, label: string, trailing?: ReactNode): JSX.Element => (
    <div className="mail-composer__row mail-composer__recipients" key={name}>
      <RecipientField
        id={`${id}-${name}`}
        name={name}
        label={label}
        placeholder={renderSender ? 'Add a recipient...' : undefined}
        value={fields[name]}
        onChange={(value) => edit(name, value)}
        readOnly={editorFrozen}
        loading={previewPending && name !== 'bcc'}
        exclude={ADDRESS_FIELDS.filter((other) => other !== name).map((other) => fields[other])}
        names={names}
        onPickName={(address, picked) => learnNames([[address, picked]])}
        autoFocus={asked === name}
        inputRef={name === 'to' ? toRef : undefined}
        commitRef={commits.current[name]}
        onPendingChange={(text) => setPending((now) => (now[name] === text ? now : { ...now, [name]: text }))}
      />
      {trailing}
    </div>
  );
  const disclosures =
    !ccShown || !bccShown || subjectHidden ? (
      <span className="mail-composer__disclosures">
        {!ccShown ? (
          <Button
            variant="ghost"
            size="compact"
            aria-expanded={false}
            onClick={() => {
              setAsked('cc');
              setCcShown(true);
            }}
          >
            Cc
          </Button>
        ) : null}
        {!bccShown ? (
          <Button
            variant="ghost"
            size="compact"
            aria-expanded={false}
            onClick={() => {
              setAsked('bcc');
              setBccShown(true);
            }}
          >
            Bcc
          </Button>
        ) : null}
        {subjectHidden ? (
          <Button
            variant="ghost"
            size="compact"
            aria-expanded={false}
            onClick={() => {
              setAsked('subject');
              setSubjectShown(true);
            }}
          >
            Edit subject
          </Button>
        ) : null}
      </span>
    ) : null;
  const grantDialog = grant ? (
    <ComposeGrantDialog
      accountId={grant.account.accountId}
      address={grant.account.address}
      byUser={grant.byUser}
      onGranted={() => {
        setGrant(null);
        grantRef.current = null;
        if (grant.retryFrom) changeFrom(grant.account);
        else if (sessionRef.current) void saveLatest();
        // Through startOpen, so an edit made during the retry opens nothing more.
        else if (deferred) void startOpen();
        else void openRef.current(target);
      }}
      onClose={() => {
        setGrant(null);
        // A box keeps its typed text and composer; its next edit (or Try again) asks again.
        if (!sessionRef.current && !deferred) finish();
      }}
      onReturnFocus={() => bodyRef.current?.focus()}
    />
  ) : null;
  if (grant && !session && !deferred) return grantDialog;
  if (loadFailure && !session && !deferred)
    return (
      <section ref={sectionRef} className={className} aria-label={title}>
        <p className="mail-composer__notice" role="alert">
          {notice}
        </p>
        <div className="mail-composer__footer">
          {leading}
          <Button variant="secondary" size="compact" onClick={finish}>
            Close
          </Button>
        </div>
      </section>
    );
  if (!session && !deferred)
    return (
      <section ref={sectionRef} className={className} aria-label={title} aria-busy="true">
        <p role="status">Opening draft…</p>
        {leading}
        <Button variant="secondary" size="compact" onClick={finish}>
          Close
        </Button>
      </section>
    );

  return (
    <section
      ref={sectionRef}
      className={className + (inboxInline ? ' mail-composer--inbox-inline' : '')}
      data-expanded-tools={expandedTools || undefined}
      aria-label={title}
      data-untouched={untouched || undefined}
      aria-busy={(!session && !loadFailure && !deferred) || undefined}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onClickCapture={
        deferred
          ? (event) => {
              // A formatting control is a first edit, even one that changes nothing in an empty box (D4).
              if (event.target instanceof Element && event.target.closest('.email-body-editor [role="toolbar"] button'))
                void startOpen();
            }
          : undefined
      }
      onCompositionStart={() => {
        composingRef.current = true;
        setComposing(true);
        const current = sessionRef.current;
        // Cancel the timer without saving an unfinished IME composition.
        if (current && statusRef.current?.state === 'undo')
          void brief()
            .composeUndo(current.composeId)
            .then((next) => {
              if (sessionRef.current?.composeId === next.composeId) accept(next);
            })
            .catch((error: unknown) => {
              if (mounted.current) setNotice(reason(error));
            });
      }}
      onCompositionEnd={() => {
        composingRef.current = false;
        setComposing(false);
        const join = afterComposition.current;
        afterComposition.current = null;
        join?.();
      }}
    >
      {renderSender ? (
        renderSender((after) => void closeClicked(after), busy)
      ) : (
        <div className="mail-composer__row mail-composer__from">
          <span className="mail-composer__label" id={`${id}-from`}>
            From
          </span>
          {canChangeFrom ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="compact"
                  className="mail-composer__from-menu"
                  aria-labelledby={`${id}-from`}
                >
                  {session.from}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" aria-label="From">
                <DropdownMenuRadioGroup
                  value={session.accountId}
                  onValueChange={(accountId) => setFromChoice(accounts.find((a) => a.accountId === accountId) ?? null)}
                >
                  {accounts.map((a) => (
                    <DropdownMenuRadioItem key={a.accountId} value={a.accountId}>
                      {a.address} · {PROVIDERS[a.provider]}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <span className="mail-composer__value">
              {session
                ? `${session.from} · ${provider}`
                : account
                  ? `${account.address} · ${PROVIDERS[account.provider]}`
                  : ''}
            </span>
          )}
        </div>
      )}
      {addressRow('to', 'To', disclosures)}
      {ccShown ? addressRow('cc', 'Cc') : null}
      {bccShown ? addressRow('bcc', 'Bcc') : null}
      {subjectHidden ? null : (
        <div className="mail-composer__row">
          <label className="mail-composer__label" htmlFor={`${id}-subject`}>
            Subject
          </label>
          <input
            id={`${id}-subject`}
            name="subject"
            placeholder={renderSender ? 'Add a subject...' : undefined}
            className="mail-composer__input"
            type="text"
            autoComplete="off"
            autoFocus={asked === 'subject'}
            value={fields.subject}
            readOnly={editorFrozen || previewPending}
            aria-busy={previewPending || undefined}
            onChange={(event) => edit('subject', event.target.value)}
          />
        </div>
      )}
      <EmailBodyEditor
        ref={bodyRef}
        markdown={fields.markdown}
        placeholder={inboxInline ? 'Write your reply…' : renderSender ? 'Write your message...' : undefined}
        externalVersion={editorVersion}
        onChange={(markdown) => {
          edit('markdown', markdown);
          if (markdown.trim()) onDraftStarted?.();
        }}
        readOnly={editorFrozen}
        error={status?.state === 'unsupported' && !importLosses ? status.reasons.join(' ') : null}
      />
      {importLosses ? (
        <div className="mail-composer__notice mail-composer__import" role="group" aria-label="Draft formatting">
          <p>Brief can't keep everything in this draft: {lossList(importLosses)}.</p>
          <div className="mail-composer__choices">
            <Button size="compact" disabled={busy} onClick={() => resolveImport('convert')}>
              Convert this draft
            </Button>
            <Button variant="secondary" size="compact" disabled={busy} onClick={() => resolveImport('separate')}>
              Edit a separate copy
            </Button>
            <Button variant="secondary" size="compact" disabled={busy} onClick={() => void continueInProvider()}>
              Continue in {provider}
            </Button>
          </div>
        </div>
      ) : null}
      {unthreaded ? (
        <p className="mail-composer__notice" role="status">
          This copy is a new message. It won't be threaded with the original conversation.
        </p>
      ) : null}
      {status?.state === 'conflict' ? (
        <ComposeConflict
          kind="changed"
          busy={busy}
          hasUnsavedChanges={providerVersionAtRisk}
          onLoadProviderVersion={() => resolve('load-provider')}
          onKeepBriefSeparate={() => resolve('keep-separate')}
          onCheckAgain={() => {}}
        />
      ) : null}
      {status?.state === 'unknown' ? (
        <ComposeConflict
          kind="unknown"
          busy={busy}
          hasUnsavedChanges={dirty}
          onLoadProviderVersion={() => {}}
          onKeepBriefSeparate={() => {}}
          onCheckAgain={() => void runSession((current) => brief().composeCheckSent(current.composeId))}
        />
      ) : null}
      {status?.state === 'draft-gone' ? (
        <div className="mail-composer__notice" role="alert">
          This draft is no longer at the provider.{' '}
          <Button variant="secondary" size="compact" onClick={() => resolve('keep-separate')}>
            Keep as separate draft
          </Button>
        </div>
      ) : null}
      {status?.state === 'undo' ? (
        <div className="mail-composer__notice" role="status">
          Sending in five seconds.
          {status.quitting ? ' Brief will quit after this message is sent.' : null}
          <Button
            variant="secondary"
            size="compact"
            onClick={() => void runSession((current) => brief().composeUndo(current.composeId))}
          >
            Undo
          </Button>
        </div>
      ) : null}
      {status?.state === 'sending' ? (
        <p className="mail-composer__notice" role="status">
          Sending…
        </p>
      ) : null}
      {status?.state === 'accepted' ? (
        <p className="mail-composer__notice" role="status">
          Accepted by provider; checking sent evidence.
          <Button
            variant="secondary"
            size="compact"
            disabled={busy}
            onClick={() => void runSession((current) => brief().composeCheckSent(current.composeId))}
          >
            Check again
          </Button>
        </p>
      ) : null}
      {status?.state === 'not-sent' ? (
        <p className="mail-composer__notice" role="alert">
          Not sent. {reason(new Error(status.code))}
        </p>
      ) : null}
      {orphanOf ? (
        <p className="mail-composer__notice" role="status">
          This reply is open in another composer. What you typed here is not in it: copy it before you leave this
          thread.
          <Button variant="secondary" size="compact" onClick={() => focusSession(orphanOf)}>
            Show it
          </Button>
        </p>
      ) : null}
      {notice ? (
        <p className="mail-composer__notice" role="alert">
          {notice}
          {boxOpening && loadFailure ? (
            <Button
              variant="secondary"
              size="compact"
              onClick={() => {
                setLoadFailure(false);
                void startOpen();
              }}
            >
              Try again
            </Button>
          ) : null}
        </p>
      ) : null}
      {session?.attachments.length ? (
        <ul className="mail-composer__files" aria-label="Attachments">
          {session.attachments.map((file) => (
            <li key={file.attachmentId} className="mail-composer__file">
              <span className="mail-composer__file-name">{file.name}</span>
              <span className="mail-composer__file-size">{sizeLabel(file.size)}</span>
              <ComposerActions
                controls={[
                  {
                    id: 'remove',
                    icon: 'close',
                    label: `Remove ${file.name}`,
                    disabled: filesLocked,
                    onActivate: () => remove(file.attachmentId),
                  },
                ]}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {attachmentNotice ? (
        <p className="mail-composer__notice" role="status">
          {attachmentNotice}
        </p>
      ) : null}
      {fromChoice ? (
        <div className="mail-composer__notice" role="alertdialog" aria-label="Change From">
          <p>
            This creates a separate draft on {fromChoice.address}. The current provider draft stays on {session?.from}.
          </p>
          <Button variant="secondary" size="compact" onClick={() => setFromChoice(null)}>
            Cancel
          </Button>
          <Button size="compact" onClick={() => changeFrom(fromChoice)}>
            Create separate draft
          </Button>
        </div>
      ) : null}
      <div className="mail-composer__footer">
        {!inboxInline && leading}
        <ComposerActions controls={actionControls} />
        {inboxInline && (
          <ComposerTip label="Formatting and sender options">
            <button
              type="button"
              className="mail-compose-tools"
              aria-label="Formatting and sender options"
              aria-expanded={expandedTools}
              onClick={() => setExpandedTools((open) => !open)}
            >
              <Icon name="text_format" size={16} />
            </button>
          </ComposerTip>
        )}
        {inboxInline && leading}
        <div className="mail-composer__status">
          <span role="status">{untouched && status?.state === 'local' ? '' : saveLine}</span>
          {status?.state === 'save-failed' && !busy ? (
            <Button variant="secondary" size="compact" onClick={() => void saveLatest()}>
              Retry
            </Button>
          ) : null}
        </div>
        {!untouched && (!inboxInline || (ready && expandedTools)) && (
          <Button
            variant="ghost"
            size="compact"
            disabled={
              !ready || busy || !!(status && ['undo', 'sending', 'accepted', 'unknown', 'sent'].includes(status.state))
            }
            onClick={() => void discard()}
          >
            Discard
          </Button>
        )}
        {/* The reader's box stays under its thread: it has no Close, and its draft stays until Send or Discard. */}
        {placement === 'box' || renderSender ? null : (
          <Button variant="ghost" size="compact" disabled={busy} onClick={() => void closeClicked()}>
            Close
          </Button>
        )}
        <Button className="mail-composer__send" size="compact" disabled={!canSend} onClick={() => void send()}>
          {status?.state === 'not-sent' ? 'Send again' : 'Send'}
        </Button>
      </div>
      <ComposeLeavePrompt
        open={leaving}
        onKeepEditing={() => {
          afterClose.current = undefined;
          setLeaving(false);
        }}
        onLeave={() => {
          const current = sessionRef.current;
          if (current)
            void brief()
              .composeAbandon(current.composeId)
              .catch(() => {});
          setLeaving(false);
          finish();
        }}
      />
      {grantDialog}
    </section>
  );
}
