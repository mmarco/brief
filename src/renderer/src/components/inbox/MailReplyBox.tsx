/**
 * The reply box of the shared live reader for an email thread (improve-inbox-reply-composers D4, inbox-conversations
 * "The conversation reader ends with a reply box", Email). ReaderReplyBox renders it for Gmail, Outlook and Apple Mail.
 *
 *   • The box keeps a target message and a choice (Reply, Reply all, Forward), named on its label line ("Reply to Ana
 *     Ruiz · Oct 28") with a chip for the choice. The default target is the thread's newest held message that is not
 *     the user's draft, with Reply. The toolbar Reply on a message makes it the target with Reply (ReaderReply).
 *   • It mounts `MailComposer` with placement 'box' at once: the editor is real, and `composeOpen` waits for the first
 *     edit, so an untouched box opens no compose session and no provider draft.
 *   • Its To, Cc and Subject before the draft are main's reply preview (`composeReplyPreview`, edit-email-recipients
 *     D4): the draft's own addressing rule on held data, with no grant, session or provider request. It is asked on
 *     mount and on every change of target or kind; a refusal shows its reason and no recipients.
 *   • On open it asks main for the thread's saved reply drafts (`emailThreadReplyDrafts`) and reopens the newest one
 *     through resume, with its own target and choice; a kind still open in this window (composeSessions) comes next.
 *   • Each target and choice is its own draft. Changing them unmounts the current composer, whose save and close rules
 *     keep its text for that target; nothing moves between drafts. The box never calls `forgetAnswer` for a change.
 *   • One composer per draft: a target another composer holds (Ask, a standalone detail) yields there.
 *   • Apple Mail uses the inline composer when main lists the source account as eligible.
 *   • Opening the thread moves no focus: a target another composer holds shows "open in another composer", and only
 *     an explicit action (the toolbar Reply, the chip, Show it) focuses that composer.
 *   • A message main refuses as a draft parent (a Drafts folder under another name) moves the box to the next older
 *     message. A refused preview moves an untouched box; a box that holds text waits for its open's refusal, which
 *     carries the text (an open that waits on the grant dialog leaves the preview's refusal on show instead).
 *   • Text no session took (a declined grant, a failed open) stays with its target: the composer hands it back as it
 *     unmounts, composeSessions keeps it by account, message and kind (so it survives another Inbox row or leaving the
 *     thread), and the next mount of that target shows it; it opens first when the thread opens again. Carried or kept
 *     text goes above a draft the target has.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import type { ComposeAccount, ComposeTarget, MailProvider } from '../../../../shared/web/emailCompose';
import type { InspectionDetail, InspectionItem } from '../../../../shared/web/sourceInspection';
import {
  composeErrorCode,
  composeErrorReason,
  MailComposer,
  type BoxSeed,
  type BoxText,
} from '../compose/MailComposer';
import { useMailComposeUnavailable } from '../content-detail/MailComposeActions';
import { APPLE_MAIL_COMPOSE_UNAVAILABLE } from '../content-detail/MailMessageActions';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';
import { brief } from '../../lib/brief';
import { composerKey, focusComposer, focusSession } from '../../lib/composeRegistry';
import {
  forgetAnswer,
  forgetUnsentText,
  holdAnswer,
  keepUnsentText,
  openAnswers,
  unsentKinds,
  unsentText,
  type AnswerKind,
} from '../../lib/composeSessions';
import { formatListDate } from '../../lib/listDate';
import type { ReaderThread } from './conversationReaderPort';
import type { ReaderReply } from './readerReplyContext';
import { prepareAssistantDraft } from '../../lib/assistantDraft';
import { InboxReplyLayout } from './InboxReplyLayout';
import { ReaderReplyTray, type ReaderReplyTrayHandle } from './ReaderReplyTray';
import { EMPTY_COMPOSER_PRESENTATION } from '../../lib/composerPresentation';

const MAIL_CHOICES: { kind: AnswerKind; label: string }[] = [
  { kind: 'reply', label: 'Reply' },
  { kind: 'reply-all', label: 'Reply all' },
  { kind: 'forward', label: 'Forward' },
];
interface MailTarget {
  recordId: string;
  kind: AnswerKind;
}
const mailTargetKey = (target: MailTarget): string => `${target.kind}:${target.recordId}`;
/** Only the user's own messages can be their drafts: a draft is written From the account. */
const ownMessage = (row: InspectionItem): boolean => row.who?.kind === 'me' || row.from === 'Me';
/** Whether a held message is a draft at its provider (Gmail's DRAFT label, the Drafts folder or mailbox). */
function isDraftDetail(detail: InspectionDetail | null): boolean {
  if (!detail) return false;
  if (detail.source === 'gmail') return detail.labels.includes('DRAFT');
  if (detail.source === 'outlook-mail') return /^drafts$/i.test(detail.folder.trim());
  if (detail.source === 'apple-mail') return /\bdrafts\b/i.test(detail.mailbox);
  return false;
}
const newestFirst = (rows: readonly InspectionItem[]): InspectionItem[] =>
  [...rows].sort((a, b) => (b.timestamp ?? -Infinity) - (a.timestamp ?? -Infinity));
/** The default target: the newest held message that is not the user's draft, with Reply; null when there is none. */
async function defaultMailTarget(
  rows: readonly InspectionItem[],
  inspect: ReaderThread['inspect'],
): Promise<MailTarget | null> {
  for (const row of newestFirst(rows)) {
    if (!ownMessage(row)) return { recordId: row.id, kind: 'reply' };
    const detail = await Promise.resolve()
      .then(() => inspect(row.id))
      .catch(() => null);
    if (!isDraftDetail(detail)) return { recordId: row.id, kind: 'reply' };
  }
  return null;
}
const senderOf = (row: InspectionItem | undefined): string => row?.from ?? row?.who?.name ?? 'an unknown sender';
function mailTargetLabel(target: MailTarget, row: InspectionItem | undefined): string {
  const name = senderOf(row);
  const date =
    typeof row?.timestamp !== 'number' ? 'Date not recorded' : formatListDate(row.timestamp, false, Date.now());
  const what =
    target.kind === 'forward'
      ? `Forward the email from ${name}`
      : `${target.kind === 'reply' ? 'Reply' : 'Reply all'} to ${name}`;
  return `${what} · ${date}`;
}
/** A refused preview's fields: no recipients (none are invented), and main's subject rule (Re:, Fwd:) on the title. */
function refusedSeed(target: MailTarget, row: InspectionItem | undefined): BoxSeed {
  const subject = row?.title?.trim() ?? '';
  const forward = target.kind === 'forward',
    present = forward ? /^fwd?:/i : /^re:/i;
  return {
    to: '',
    cc: '',
    subject: !subject || present.test(subject) ? subject : `${forward ? 'Fwd: ' : 'Re: '}${subject}`,
    names: {},
  };
}
/** A target's reply preview: main's fields, or a refusal's reason with fields that hold no recipients. */
type Preview = { seed: BoxSeed; refused: string | null };

export function MailReplyBox({
  source,
  thread,
  onFirstEdit,
  handleRef,
}: {
  source: MailProvider;
  thread: ReaderThread;
  onFirstEdit?: (() => void) | undefined;
  handleRef?: MutableRefObject<ReaderReply | null> | undefined;
}): JSX.Element {
  const inline = useContext(InboxReplyLayout);
  const accountId = thread.accountId,
    unavailable = useMailComposeUnavailable(source, accountId),
    [target, setTarget] = useState<MailTarget | null>(null),
    [account, setAccount] = useState<ComposeAccount | undefined>(undefined),
    // Composers that ended deliberately (Close, Discard, sent) start afresh: a new mount per target.
    [versions, setVersions] = useState<ReadonlyMap<string, number>>(new Map()),
    [yielded, setYielded] = useState<ReadonlySet<string>>(new Set()),
    [focusRequest, setFocusRequest] = useState(0),
    // Each target's reply preview by target key, kept while the box lives (a held message's addressing is fixed).
    [previews, setPreviews] = useState<ReadonlyMap<string, Preview>>(new Map()),
    // Each target's saved draft: from main's read, then the session each composer reports. Read when a composer
    // mounts, so a session reported later never changes the target of a mounted composer.
    drafts = useRef(new Map<string, string>()),
    // Text carried from a message main refused as a draft parent, by target key, taken by the target's next mount (it
    // opens at once). Text a composer hands back goes to composeSessions (keepUnsentText) instead.
    carried = useRef(new Map<string, BoxText & { opens: boolean }>()),
    // Targets whose text moved to the next older message: their composer's handed-back text is dropped.
    moved = useRef(new Set<string>()),
    // Composer mounts (target key and version) the user edited: a refused preview does not move their text.
    touched = useRef(new Set<string>()),
    // Messages main refused as reply parents (the user's drafts the name test missed).
    refused = useRef(new Set<string>()),
    // The user's own choice of target or kind is in progress: a yield then focuses the holder.
    explicit = useRef(false),
    root = useRef<HTMLElement>(null),
    edited = useRef(false),
    firstEdit = useRef(onFirstEdit),
    rows = useRef(thread.rows),
    resolved = useRef(false);
  firstEdit.current = onFirstEdit;
  rows.current = thread.rows;
  const tray = useRef<ReaderReplyTrayHandle>(null);
  const [presentation, setPresentation] = useState(EMPTY_COMPOSER_PRESENTATION);
  // The opening target: a message with text no session took, then the newest saved reply draft of the thread, then a
  // kind still open in this window, then the default. Once per box: later windows of the same thread keep the user's target.
  useEffect(() => {
    if (unavailable || resolved.current || !thread.rows.length) return;
    resolved.current = true;
    let current = true,
      done = false;
    const held = thread.rows;
    void (async () => {
      const [saved, fallback] = await Promise.all([
        // A failed read leaves the default target: the box still works, it only cannot reopen a saved draft.
        Promise.resolve()
          .then(() =>
            brief().emailThreadReplyDrafts({ source, accountId, recordIds: held.map((row) => row.id).slice(-200) }),
          )
          .catch(() => []),
        defaultMailTarget(held, thread.inspect),
      ]);
      if (!current) return;
      done = true;
      for (const draft of saved) {
        const key = mailTargetKey({ recordId: draft.parentRecordId, kind: draft.kind });
        if (!drafts.current.has(key)) drafts.current.set(key, draft.draftId);
      }
      const newest = saved[0];
      const kindsOn = (kindsOf: (recordId: string) => AnswerKind[]) =>
        newestFirst(held)
          .map((row) => ({ recordId: row.id, kinds: kindsOf(row.id) }))
          .find((entry) => entry.kinds.length > 0);
      const unsent = kindsOn((recordId) => unsentKinds(accountId, recordId)),
        reopened = kindsOn(openAnswers);
      setTarget(
        (now) =>
          now ??
          (unsent
            ? { recordId: unsent.recordId, kind: unsent.kinds.at(-1)! }
            : newest
              ? { recordId: newest.parentRecordId, kind: newest.kind }
              : reopened
                ? { recordId: reopened.recordId, kind: reopened.kinds.at(-1)! }
                : fallback),
      );
    })();
    return () => {
      current = false;
      if (!done) resolved.current = false;
    };
  }, [unavailable, thread, source, accountId]);
  // The account that holds the thread, for the compose-grant dialog before main gives the composer a session.
  useEffect(() => {
    if (unavailable) return;
    let current = true;
    void Promise.resolve()
      .then(() => brief().composeAccounts())
      .then((list) => {
        if (current) setAccount(list.find((row) => row.accountId === accountId && row.provider === source));
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [unavailable, accountId, source]);
  const key = target ? mailTargetKey(target) : null,
    version = key ? (versions.get(key) ?? 0) : 0;
  // The composer's opening target, fixed for its mount: a saved draft resumes, otherwise the reply target. `version`
  // remounts the composer with its target read afresh. Carried text goes with the mount that takes it; the render only
  // reads it (StrictMode renders twice), and the commit's effect below removes it.
  const opening = useMemo<{ target: ComposeTarget; text: (BoxText & { opens: boolean }) | undefined } | null>(() => {
    if (!target || !key) return null;
    const draftId = drafts.current.get(key);
    const kept = unsentText(accountId, target.recordId, target.kind);
    return {
      target: draftId ? { kind: 'resume', composeId: draftId } : { kind: target.kind, recordId: target.recordId },
      text: carried.current.get(key) ?? (kept ? { ...kept, opens: false } : undefined),
    };
  }, [key, version]);
  useEffect(() => {
    if (!target || !key) return;
    carried.current.delete(key);
    forgetUnsentText(accountId, target.recordId, target.kind);
  }, [key, version]);
  const composeTarget = opening?.target ?? null;
  // An untouched box shows its preview: a target with a saved draft (resume) or open in this window opens at once.
  const previewed =
    !!target &&
    composeTarget?.kind !== 'resume' &&
    composeTarget !== null &&
    !openAnswers(target.recordId).includes(target.kind);
  const targetRef = useRef(target),
    composeTargetRef = useRef(composeTarget);
  targetRef.current = target;
  composeTargetRef.current = composeTarget;
  useEffect(() => {
    if (!handleRef || unavailable) return;
    const handle: ReaderReply = {
      setChatTarget: () => {},
      setMailTarget: (recordId, kind) =>
        tray.current?.reveal(() => {
          const now = targetRef.current;
          if (now?.recordId === recordId && now.kind === kind) return;
          explicit.current = true;
          setTarget({ recordId, kind });
        }),
      focus: () => tray.current?.reveal(() => setFocusRequest((n) => n + 1)),
    };
    handleRef.current = handle;
    return () => {
      if (handleRef.current === handle) handleRef.current = null;
    };
  }, [handleRef, unavailable]);
  /**
   * Focuses the target's composer: the box's own, or the one that holds it elsewhere, by key or else by its draft's
   * session (the box resumes by draft id, another host may hold it as `reply:<record>`). Only explicit actions call it.
   */
  const focusTarget = (): void => {
    const opened = composeTargetRef.current,
      claimed = opened ? composerKey(opened) : null;
    if (claimed && focusComposer(claimed)) return;
    const draftId = targetRef.current ? drafts.current.get(mailTargetKey(targetRef.current)) : undefined;
    if (draftId) focusSession(draftId);
  };
  // A focus request lands after the target's composer mounted and claimed its key.
  useEffect(() => {
    if (focusRequest > 0) focusTarget();
  }, [focusRequest]);
  // An explicit choice applies to the composer it mounts; that composer's claim runs before this effect.
  useEffect(() => {
    explicit.current = false;
  }, [key]);
  // A target that yielded tries again when the user comes back to it: leaving it clears the mark. (The mark a
  // composer sets as it mounts lands before this effect, so it stays.)
  useEffect(() => {
    setYielded((now) => (key && now.has(key) ? now : now.size ? new Set() : now));
  }, [key]);
  /**
   * Main refused `from` as a draft parent (a Drafts folder the name test missed): the next older message becomes the
   * target, and typed text and changed fields go with it. False when no older message is left.
   */
  const moveOlder = (from: MailTarget, typed: BoxText | null): boolean => {
    refused.current.add(from.recordId);
    const older = newestFirst(rows.current),
      at = older.findIndex((item) => item.id === from.recordId),
      next = older.slice(at + 1).find((item) => !refused.current.has(item.id));
    if (!next) return false;
    const nextTarget = { recordId: next.id, kind: from.kind };
    if (typed) {
      carried.current.set(mailTargetKey(nextTarget), { ...typed, opens: true });
      moved.current.add(mailTargetKey(from));
    }
    setTarget(nextTarget);
    return true;
  };
  const moveOlderRef = useRef(moveOlder);
  moveOlderRef.current = moveOlder;
  // The preview for the target and kind on show (D4): on mount and on every change of either.
  useEffect(() => {
    if (!target || !key || !previewed) return;
    let live = true;
    const asked = target,
      mount = `${key}\n${version}`,
      // Text from an earlier mount or a refused message is the box's text too.
      kept = opening?.text !== undefined;
    void Promise.resolve()
      .then(() => brief().composeReplyPreview({ kind: asked.kind, recordId: asked.recordId }))
      .then(
        (answer): Preview => ({ seed: answer, refused: null }),
        (error: unknown): Preview | null => {
          if (!live) return null;
          // Only an untouched box moves here: a box with text moves when its open is refused (onOpenFailed), with the
          // text; until then (an open that waits on the grant dialog) it shows this refusal.
          if (
            composeErrorCode(error) === 'email-compose-draft-parent' &&
            !kept &&
            !touched.current.has(mount) &&
            moveOlderRef.current(asked, null)
          )
            return null;
          const row = rows.current.find((item) => item.id === asked.recordId);
          return { seed: refusedSeed(asked, row), refused: composeErrorReason(error) };
        },
      )
      .then((preview) => {
        if (live && preview) setPreviews((now) => new Map(now).set(key, preview));
      });
    return () => {
      live = false;
    };
  }, [key, version, previewed]);
  const touch = () => {
    if (key) touched.current.add(`${key}\n${version}`);
  };
  useLayoutEffect(() => {
    const form = root.current;
    const reader = form?.closest<HTMLElement>('.brief-inbox__reader-pane');
    if (!inline || !form || !reader || typeof ResizeObserver === 'undefined') return;
    const measure = () => {
      const body = form.querySelector<HTMLElement>('[contenteditable="true"],.email-body-editor textarea');
      const footer = form.querySelector<HTMLElement>('.mail-composer__footer');
      if (!body || !footer || !form.offsetHeight) return;
      const available =
        reader.getBoundingClientRect().bottom - body.getBoundingClientRect().top - footer.offsetHeight - 28;
      body.style.setProperty('--mail-body-space', Math.max(60, Math.floor(available)) + 'px');
    };
    const observer = new ResizeObserver(measure);
    observer.observe(form);
    observer.observe(reader);
    reader.addEventListener('scroll', measure, true);
    measure();
    return () => {
      observer.disconnect();
      reader.removeEventListener('scroll', measure, true);
    };
  }, [inline, target?.recordId]);
  const edit = () => {
    if (edited.current) return;
    edited.current = true;
    firstEdit.current?.();
  };
  const row = target ? rows.current.find((item) => item.id === target.recordId) : undefined;
  const preview = key ? previews.get(key) : undefined;
  const current = MAIL_CHOICES.find((choice) => choice.kind === (target?.kind ?? 'reply'))!;
  if (unavailable)
    return <p className="reader-placeholder-help reader-reply-unavailable">{APPLE_MAIL_COMPOSE_UNAVAILABLE}</p>;
  return (
    <ReaderReplyTray
      ref={tray}
      inlineActions={
        inline && (
          <>
            {presentation.hasDraft && (
              <Button
                variant="secondary"
                size="compact"
                onClick={() => tray.current?.reveal(() => setFocusRequest((n) => n + 1))}
              >
                Continue reply
              </Button>
            )}
            {MAIL_CHOICES.map((choice) => (
              <Button
                key={choice.kind}
                type="button"
                variant="secondary"
                size="compact"
                onClick={() => {
                  tray.current?.reveal(() => {
                    explicit.current = true;
                    setTarget({ recordId: inline.recordId, kind: choice.kind });
                    setFocusRequest((n) => n + 1);
                  });
                }}
              >
                <Icon
                  name={choice.kind === 'reply-all' ? 'reply_all' : choice.kind === 'forward' ? 'forward' : 'reply'}
                  size={16}
                />
                {choice.label}
              </Button>
            ))}
          </>
        )
      }
      onOpenFocus={focusTarget}
      label={target ? mailTargetLabel(target, row) : 'Reply…'}
      // The sender is one person only when the row names one.
      person={!!(row?.from ?? (row?.who?.kind === 'person' ? row.who.name : null))}
      presentation={{
        ...presentation,
        statusText:
          key && yielded.has(key)
            ? 'This reply is open in another composer. Open reply for Show it.'
            : presentation.statusText,
        blockingError: preview?.refused || presentation.blockingError,
      }}
    >
      <section
        ref={root}
        className="reader-reply reader-reply--mail"
        aria-label="Reply box"
        onInputCapture={edit}
        onPasteCapture={edit}
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest('button')) edit();
        }}
      >
        <div className="reader-reply__target">
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={unavailable || !target}>
              <Button
                variant="secondary"
                size="compact"
                className="reader-reply__choice"
                aria-label={`${current.label}. Choose Reply, Reply all or Forward`}
                title={unavailable ? APPLE_MAIL_COMPOSE_UNAVAILABLE : undefined}
              >
                {inline && (
                  <Icon
                    name={current.kind === 'reply-all' ? 'reply_all' : current.kind === 'forward' ? 'forward' : 'reply'}
                    size={16}
                  />
                )}
                <span className={inline ? 'brief-visually-hidden' : undefined}>{current.label}</span>
                <Icon name="expand_more" size={16} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuRadioGroup
                value={current.kind}
                onValueChange={(kind) => {
                  const now = targetRef.current;
                  if (now && now.kind !== kind) {
                    explicit.current = true;
                    setTarget({ ...now, kind: kind as AnswerKind });
                  }
                }}
              >
                {MAIL_CHOICES.map((choice) => (
                  <DropdownMenuRadioItem key={choice.kind} value={choice.kind}>
                    {choice.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          {target && <span className="reader-reply__label">{mailTargetLabel(target, row)}</span>}
        </div>
        {unavailable ? (
          <p className="reader-placeholder-help">{APPLE_MAIL_COMPOSE_UNAVAILABLE}</p>
        ) : target && key && composeTarget ? (
          yielded.has(key) ? (
            <p className="reader-reply__notice" role="status">
              This reply is open in another composer.
              <Button variant="secondary" size="compact" onClick={focusTarget}>
                Show it
              </Button>
            </p>
          ) : (
            <div
              className="reader-reply__frame"
              onInputCapture={touch}
              onPasteCapture={touch}
              onClickCapture={(event) => {
                if (event.target instanceof Element && event.target.closest('button')) touch();
              }}
            >
              {previewed && preview?.refused ? (
                <p className="reader-reply__notice" role="alert">
                  {preview.refused}
                </p>
              ) : null}
              <MailComposer
                key={`${key}\n${version}`}
                target={composeTarget}
                boxText={opening?.text}
                onUnsavedText={(text) => {
                  // Kept outside the box: the reader remounts on another Inbox row. Text that moved stays moved.
                  if (moved.current.delete(key)) return;
                  keepUnsentText(accountId, target.recordId, target.kind, text);
                }}
                placement="box"
                // Pending (null) until the preview answers: To and Cc wait, read-only.
                seed={previewed ? (preview?.seed ?? null) : undefined}
                account={account}
                leading={
                  inline &&
                  row && (
                    <Button
                      type="button"
                      size="compact"
                      variant="secondary"
                      onClick={() =>
                        prepareAssistantDraft({
                          id: row.id,
                          accountId,
                          title: row.title ?? '(No subject)',
                          source,
                          question: 'Help me draft a reply to this email.',
                        })
                      }
                    >
                      <Icon name="auto_awesome" size={16} />
                      Write for me
                    </Button>
                  )
                }
                inboxInline={!!inline}
                autoFocus={false}
                onPresentationChange={setPresentation}
                onSession={(composeId, sessionAccount) => {
                  drafts.current.set(key, composeId);
                  // The box's draft is one of the message's open kinds, as an inline composer's is: another host of the
                  // message (Ask, a standalone detail) reopens it, and a remount gets its kept text. Held, not chosen:
                  // no host takes focus from the box while the user types.
                  holdAnswer(target.recordId, target.kind, composeId, sessionAccount);
                }}
                onOpenFailed={(code, typed) => {
                  if (code === 'email-compose-draft-parent') moveOlder(target, typed);
                }}
                onClosed={() => {
                  // Discarded or sent (the box has no Close): the target starts afresh, with no draft.
                  forgetAnswer(target.recordId, target.kind, drafts.current.get(key) ?? null);
                  forgetUnsentText(accountId, target.recordId, target.kind);
                  drafts.current.delete(key);
                  setVersions((now) => new Map(now).set(key, version + 1));
                }}
                onYielded={() => {
                  setYielded((now) => new Set(now).add(key));
                  // Only the user's own choice of this target shows them the composer that holds it.
                  if (explicit.current) focusTarget();
                }}
              />
            </div>
          )
        ) : null}
      </section>
    </ReaderReplyTray>
  );
}
