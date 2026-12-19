/**
 * The window's mounted Gmail composers (add-gmail-compose D8, spec "One composer per draft").
 *
 * A composer claims its key when it mounts: a draft's record id, a reply, reply all or forward's `kind:recordId`, or
 * for a New message a key of its own (`newComposerKey`). A second claim on a held key focuses the first composer and
 * is refused, so the second never opens a session. Main answers a second Edit draft of a draft an open composer holds
 * with that composer's session (R41), so a composer also yields when another one holds the session it was given
 * (`focusSessionHolder`).
 *
 * The app-level compose guard (`ComposeGuard`) checks registered editors before navigation, and its
 * status notices skip sessions a mounted composer shows itself. Window memory only: keys and handles, never text.
 */
import type { ComposeTarget } from '../../../shared/web/emailCompose';

/** What the registry and the guard may ask of a mounted composer. */
export interface ComposerHandle {
  /** Brings the composer into view and focuses it. */
  focus: () => void;
  /** The session the composer holds now; null while opening or after it ended. */
  composeId: () => string | null;
  /** A deferred editor can hold user input before it has a session ID. */
  hasPendingWork?: () => boolean;
  /** Flush the draft without closing its session until navigation succeeds. */
  prepareLeave?: () => Promise<'ready' | 'unsaved'>;
  /** Identifies edits made while a leave decision is pending. */
  editToken?: () => unknown;
  /** Explicit Close and Quit also end the session after a successful save. */
  close: () => Promise<'closed' | 'unsaved'>;
  /** Ends its session without saving (Leave anyway): Gmail keeps the draft as it was last saved. */
  abandon: () => void;
  /**
   * Whether its Send is pending (sending or accepted): a quit leaves it open while main drains that Send
   * (REV-32, D4). Absent means none is.
   */
  sendPending?: (() => boolean) | undefined;
  /** Whether it shows a message that was sent: its work is done, and it holds no text to keep. Absent means no. */
  sent?: (() => boolean) | undefined;
}

export interface LocalDraftCheck {
  blocks(): boolean;
  flush(): Promise<boolean>;
  editToken?(): unknown;
}
const drafts = new Set<LocalDraftCheck>();
export function registerLocalDraft(draft: LocalDraftCheck): () => void {
  drafts.add(draft);
  return () => {
    drafts.delete(draft);
  };
}
export function localDrafts(): LocalDraftCheck[] {
  return [...drafts];
}

const owners = new Map<string, ComposerHandle>();
let newKeys = 0;

/** The key a composer for `target` claims; null for a New message, which claims `newComposerKey()`. */
export function composerKey(target: ComposeTarget): string | null {
  if (target.kind === 'new') return null;
  if (target.kind === 'draft') return target.recordId;
  if (target.kind === 'resume') return `resume:${target.composeId}`;
  return `${target.kind}:${target.recordId}`;
}

/** A key no other composer holds, for a New message. */
export function newComposerKey(): string {
  newKeys += 1;
  return `new:${newKeys}`;
}

/**
 * Claims `key` for a composer. Returns the release, or false when another composer holds the key: that composer is
 * focused instead, unless `focusHolder` is false (a claim no user action asked for, such as the reader's reply box
 * opening with its thread). A release from an earlier owner never frees a later one's claim.
 */
export function claimComposer(key: string, handle: ComposerHandle, focusHolder = true): (() => void) | false {
  const held = owners.get(key);
  if (held) {
    if (focusHolder) held.focus();
    return false;
  }
  owners.set(key, handle);
  return () => {
    if (owners.get(key) === handle) owners.delete(key);
  };
}

/** Focuses the composer holding `key`; false when none is open. */
export function focusComposer(key: string): boolean {
  const held = owners.get(key);
  if (!held) return false;
  held.focus();
  return true;
}

/** Focuses an open New message composer (the Inbox pane's); false when none is open. */
export function focusNewComposer(): boolean {
  for (const [key, handle] of owners) {
    if (!key.startsWith('new:')) continue;
    handle.focus();
    return true;
  }
  return false;
}

const freshListeners = new Set<() => void>();
/** The New message page listens here: it replaces its composer with a new one. Returns the release. */
export function onFreshNewMessage(listener: () => void): () => void {
  freshListeners.add(listener);
  return () => freshListeners.delete(listener);
}
/**
 * New message, asked for while the New message page is open. When its composer shows a sent message, the page starts
 * a new message and this returns true. With a message in progress it returns false, and the caller focuses that
 * composer as before.
 */
export function startFreshNewMessage(): boolean {
  let sent = false;
  for (const [key, handle] of owners) if (key.startsWith('new:') && handle.sent?.()) sent = true;
  if (!sent || freshListeners.size === 0) return false;
  for (const listener of [...freshListeners]) listener();
  return true;
}

/** Focuses the composer other than `self` that holds session `composeId`; false when none does. */
export function focusSessionHolder(composeId: string, self: ComposerHandle): boolean {
  for (const handle of owners.values()) {
    if (handle !== self && handle.composeId() === composeId) {
      handle.focus();
      return true;
    }
  }
  return false;
}

/** The composer other than `self` that holds session `composeId`, without focusing it; null when none does. */
export function sessionHolder(composeId: string, self?: ComposerHandle): ComposerHandle | null {
  for (const handle of owners.values()) if (handle !== self && handle.composeId() === composeId) return handle;
  return null;
}

/** Focuses the composer that holds session `composeId`, whatever key it claimed; false when none does. */
export function focusSession(composeId: string): boolean {
  const held = sessionHolder(composeId);
  held?.focus();
  return held !== null;
}

/** Whether a mounted composer holds session `composeId` (it shows that session's statuses itself). */
export function holdsSession(composeId: string): boolean {
  for (const handle of owners.values()) if (handle.composeId() === composeId) return true;
  return false;
}

/** Every mounted composer, in claim order. */
export function openComposers(): ComposerHandle[] {
  return [...owners.values()];
}
