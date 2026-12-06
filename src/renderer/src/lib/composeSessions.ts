/**
 * The reader's open Reply, Reply all and Forward composers, per message (add-gmail-compose R49, spec "Composing from
 * the mail reader"): a composer survives its message's row being collapsed, recycled by the virtualized thread or
 * remounted by Refresh. The row's actions read this store when they mount again and reopen each composer, and main
 * answers that open with the same session and Gmail draft (R49).
 *
 * Keyed by the message's record id, then by kind, in the order the user opened them: the session each composer holds
 * and the text it held when it unmounted (its close may not have saved it, or not yet). Window memory only, never disk. An entry ends only when its composer ends
 * deliberately (Close, Discard, sent) or a send it started is under way, or (R53) when its unmount's close saved it
 * to Gmail and main's resume window (COMPOSE_RESUME_WINDOW_MS) has passed: main no longer has that session, and the
 * text is in the Gmail draft (Inbox › Drafts), so the row does not reopen a fresh composer that would start a second.
 */
import { COMPOSE_RESUME_WINDOW_MS, type ComposeFields, type ComposeTarget } from '../../../shared/web/emailCompose';
import type { SourceDataChange } from '../../../shared/web/sourceDataChange';
import { holdsSession } from './composeRegistry';
import { useSourceDataChanged } from './useSourceDataChanged';

export type AnswerKind = Extract<ComposeTarget['kind'], 'forward' | 'reply' | 'reply-all'>;
interface Answer {
  /** The session main gave the composer, and its Gmail account; null until it opened. */
  composeId: string | null;
  accountId: string | null;
  /** The text its composer held when it unmounted; the reopened composer starts from it. */
  text: ComposeFields | null;
  /** R53: when its unmount's close answered closed (saved to Gmail); null while it is open or its close failed. */
  closedAt: number | null;
  /** The user chose it while no row of the message was mounted: the composer that mounts next takes focus. */
  focus: boolean;
}
/**
 * Told the open kinds after each open, hold or forget, the kind the user chose (null for a forget or a held session) and the control that
 * chose it (null when not given). Returns true when it opened or focused the composer for the choice.
 */
export type AnswersListener = (
  kinds: AnswerKind[],
  chosen: AnswerKind | null,
  origin: Element | null,
) => boolean | void;

const answers = new Map<string, Map<AnswerKind, Answer>>();
/** Text the reader's reply box wrote for a target that no session took (a declined grant, a failed open). */
export interface UnsentText {
  markdown: string;
  /** The To, Cc, Bcc and Subject the user changed. */
  changed: Partial<Record<'to' | 'cc' | 'bcc' | 'subject', string>>;
}
/** By account, record and kind; window memory only, as `answers`. */
const unsent = new Map<string, { accountId: string; recordId: string; kind: AnswerKind; text: UnsentText }>();
const unsentKey = (accountId: string, recordId: string, kind: AnswerKind): string =>
  JSON.stringify([accountId, recordId, kind]);
const listeners = new Map<string, Set<AnswersListener>>();

/** Tells the record's listeners; true when one of them took the choice. */
function notify(recordId: string, chosen: AnswerKind | null, origin: Element | null): boolean {
  const kinds = [...(answers.get(recordId)?.keys() ?? [])];
  let taken = false;
  for (const listener of [...(listeners.get(recordId) ?? [])])
    if (listener(kinds, chosen, origin) === true) taken = true;
  return taken;
}

/**
 * A mounted row's actions hear every open and forget of its message (improve-inbox-reply-composers decision 2), so
 * the toolbar Reply opens or focuses the composer under the body. Returns the unsubscribe.
 */
export function subscribeAnswers(recordId: string, listener: AnswersListener): () => void {
  const set = listeners.get(recordId) ?? new Set<AnswersListener>();
  set.add(listener);
  listeners.set(recordId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0 && listeners.get(recordId) === set) listeners.delete(recordId);
  };
}

/** Whether `kind`'s composer should take focus when it mounts: chosen while no row took it, and no session yet. */
export function focusRequested(recordId: string, kind: AnswerKind): boolean {
  return answers.get(recordId)?.get(kind)?.focus ?? false;
}

/** R53: its close saved it to Gmail longer ago than main keeps the session, and no mounted composer holds it. */
const expired = (answer: Answer, now: number): boolean =>
  answer.closedAt !== null &&
  now - answer.closedAt > COMPOSE_RESUME_WINDOW_MS &&
  !(answer.composeId !== null && holdsSession(answer.composeId));

/** The kinds open on a message, in the order they were opened; entries past main's resume window go first (R53). */
export function openAnswers(recordId: string, now: number = Date.now()): AnswerKind[] {
  const kinds = answers.get(recordId);
  if (!kinds) return [];
  for (const [kind, answer] of kinds) if (expired(answer, now)) kinds.delete(kind);
  if (kinds.size === 0) answers.delete(recordId);
  return [...kinds.keys()];
}

/**
 * The user chose `kind` on the message (Reply below the body or the toolbar Reply), with `origin`, the control they
 * used. The mounted row around that control opens or focuses the composer; another host of the message only focuses
 * one it already shows. When no row takes it (a collapsed reader row), the composer that mounts next takes focus.
 */
export function openAnswer(recordId: string, kind: AnswerKind, origin: Element | null = null): void {
  const kinds = answers.get(recordId) ?? new Map<AnswerKind, Answer>();
  const kept = kinds.get(kind);
  // An entry past main's resume window would go when the row mounts (R53): the choice starts a fresh composer.
  const answer =
    kept && !expired(kept, Date.now())
      ? kept
      : { composeId: null, accountId: null, text: null, closedAt: null, focus: false };
  if (answer !== kept) kinds.delete(kind);
  kinds.set(kind, answer);
  answers.set(recordId, kinds);
  if (!notify(recordId, kind, origin)) answer.focus = true;
}

/**
 * A composer that opened without a choice (the reader's reply box at its first edit) holds session `composeId` for
 * `kind`: the kind is open on the message, as if chosen, but no host is asked to open or focus anything. Listeners hear
 * the new kinds with no choice, once.
 */
export function holdAnswer(recordId: string, kind: AnswerKind, composeId: string, accountId: string): void {
  const kinds = answers.get(recordId) ?? new Map<AnswerKind, Answer>();
  const kept = kinds.get(kind);
  if (kept) {
    answerSession(recordId, kind, composeId, accountId);
    return;
  }
  kinds.set(kind, { composeId, accountId, text: null, closedAt: null, focus: false });
  answers.set(recordId, kinds);
  notify(recordId, null, null);
}

/** The composer for `kind` holds session `composeId` (a reopen may get a new one: the kept text goes with it). */
export function answerSession(recordId: string, kind: AnswerKind, composeId: string, accountId: string): void {
  const answer = answers.get(recordId)?.get(kind);
  if (!answer) return;
  answer.composeId = composeId;
  answer.accountId = accountId;
  answer.closedAt = null;
  answer.focus = false;
}

/**
 * The composer for `kind` ended (`held`: the session it held, if any). Its entry goes, unless another mounted
 * composer holds the entry's session: then this one only yielded to it (one composer per target).
 */
export function forgetAnswer(recordId: string, kind: AnswerKind, held: string | null): void {
  const kinds = answers.get(recordId);
  const answer = kinds?.get(kind);
  if (!kinds || !answer) return;
  if (answer.composeId !== null && answer.composeId !== held && holdsSession(answer.composeId)) return;
  kinds.delete(kind);
  if (kinds.size === 0) answers.delete(recordId);
  notify(recordId, null, null);
}

/** Ends the entry of session `composeId` (a send under way when its composer unmounted). */
export function forgetSession(composeId: string): void {
  for (const [recordId, kinds] of answers)
    for (const [kind, answer] of kinds)
      if (answer.composeId === composeId) {
        kinds.delete(kind);
        if (kinds.size === 0) answers.delete(recordId);
      }
}

/** Session `composeId`'s composer unmounted holding `fields`: the reopened composer starts from them. */
export function keepText(composeId: string, fields: ComposeFields): void {
  for (const kinds of answers.values())
    for (const answer of kinds.values())
      if (answer.composeId === composeId) {
        answer.text = { ...fields };
        answer.closedAt = null;
      }
}

/** R53: session `composeId`'s unmount close answered closed at `at`: its entry lasts as long as main keeps it. */
export function closedSession(composeId: string, at: number): void {
  for (const kinds of answers.values())
    for (const answer of kinds.values()) if (answer.composeId === composeId) answer.closedAt = at;
}

/** The text session `composeId`'s composer left, once. */
export function takeText(composeId: string): ComposeFields | null {
  for (const kinds of answers.values())
    for (const answer of kinds.values())
      if (answer.composeId === composeId && answer.text) {
        const text = answer.text;
        answer.text = null;
        return text;
      }
  return null;
}

/**
 * The reader's reply box for `kind` on the message unmounted holding `text` that no session took. It survives the
 * reader's remount (another Inbox row, leaving the thread) until the box for that target mounts again.
 */
export function keepUnsentText(accountId: string, recordId: string, kind: AnswerKind, text: UnsentText): void {
  unsent.set(unsentKey(accountId, recordId, kind), {
    accountId,
    recordId,
    kind,
    text: { markdown: text.markdown, changed: { ...text.changed } },
  });
}

/** The unsent text kept for the target, without taking it (a render may read it twice). */
export function unsentText(accountId: string, recordId: string, kind: AnswerKind): UnsentText | null {
  return unsent.get(unsentKey(accountId, recordId, kind))?.text ?? null;
}

/** The target's box mounted with its unsent text, or the text went into a session or was discarded: it ends. */
export function forgetUnsentText(accountId: string, recordId: string, kind: AnswerKind): void {
  unsent.delete(unsentKey(accountId, recordId, kind));
}

/** The kinds on a message that have unsent box text. */
export function unsentKinds(accountId: string, recordId: string): AnswerKind[] {
  return [...unsent.values()]
    .filter((entry) => entry.accountId === accountId && entry.recordId === recordId)
    .map((entry) => entry.kind);
}

/** Drops every entry of an account retention removed: its sessions and records are gone, nothing reopens. */
export function forgetAccount(accountId: string): void {
  for (const [recordId, kinds] of answers) {
    for (const [kind, answer] of kinds) if (answer.accountId === accountId) kinds.delete(kind);
    if (kinds.size === 0) answers.delete(recordId);
  }
  for (const [key, entry] of unsent) if (entry.accountId === accountId) unsent.delete(key);
}

const onSourceDataChanged = (change: SourceDataChange): void => {
  if (change.removal) forgetAccount(change.accountId);
};
/** Mounted once, by the app's compose guard: retention's account removals (`SourceDataChange.removal`) clear
 * the store. */
export function useForgetRemovedAccounts(): void {
  useSourceDataChanged(onSourceDataChanged);
}

/** Tests only: an empty store. */
export function clearComposeSessionsForTests(): void {
  answers.clear();
  listeners.clear();
  unsent.clear();
}
