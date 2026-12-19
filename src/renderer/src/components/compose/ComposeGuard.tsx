/**
 * The window's one compose guard (add-gmail-compose, rulings R39 and R40), mounted once in AppShell.
 *
 *   • Navigation checks local drafts and prepares mail while editors are mounted. Keep editing leaves every
 *     session usable. A successful move unmounts the reader, which ends its own session.
 *   • The controller asks first. Direct router moves use the same decision through the window's only blocker.
 *   • R76: quitting (main's `onComposeQuit`) runs the same check and answers `composeQuitAnswer`: 'closed' lets the
 *     quit go on, 'unsaved' holds it for the prompt, and Leave anyway answers 'leave', which quits. REV-32 (D4): a
 *     quit closes only composers without a pending Send; one in sending or accepted stays open with
 *     its quitting note, while main drains that Send.
 *   • R58: Brief's own Back and Forward (the Destination row and ⌘← / ⌘→) traverse with a replace, which the router's
 *     blocker lets through; the history provider asks this guard first (`useHistoryTraversalGate`), under the same
 *     rules, and moves only when it may.
 *   • Notices: one `onComposeStatus` subscription says "Message sent" for every sent message (the composer may be
 *     gone: closed during sending), and "Not sent" for a not-sent or unknown outcome no mounted composer shows itself.
 *     Both go through the app's toast (`ToastHost`).
 *   • R54: an account retention removed leaves no reader composer to reopen (`lib/composeSessions.ts`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker } from 'react-router-dom';
import { describeNavigationScreen } from '../../lib/navigationScreen';
import { settingsGuard } from '../../lib/settingsLeave';
import { brief } from '../../lib/brief.js';
import { localDrafts, holdsSession, openComposers, type ComposerHandle } from '../../lib/composeRegistry';
import { useForgetRemovedAccounts } from '../../lib/composeSessions';
import { useHistoryTraversalGate } from '../../lib/navigationHistoryContext.js';
import { TOAST_EVENT, type ToastDetail } from '../../lib/openInSource.js';
import { ComposeLeavePrompt } from './ComposeLeavePrompt';

/** The app's compose notice (its toast): "Message sent" and "Not sent" go through here. */
export function composeNotice(message: 'Message sent' | 'Not sent'): void {
  window.dispatchEvent(new CustomEvent<ToastDetail>(TOAST_EVENT, { detail: { message } }));
}

const holdsWork = (composer: ComposerHandle): boolean => composer.composeId() !== null || !!composer.hasPendingWork?.();
const holdsAny = (): boolean => localDrafts().some((d) => d.blocks()) || openComposers().some(holdsWork);

/** Needs the app's data router (useBlocker); AppShell's tests mount under one too. */
export function ComposeGuard(): JSX.Element {
  useForgetRemovedAccounts();
  useEffect(
    () =>
      brief().onComposeStatus((status) => {
        if (status.state === 'sent') composeNotice('Message sent');
        else if (
          (status.state === 'not-sent' || (status.state === 'unknown' && status.operation === 'send')) &&
          !holdsSession(status.composeId)
        )
          composeNotice('Not sent');
      }),
    [],
  );
  const [unsaved, setUnsaved] = useState<ComposerHandle[] | null>(null);
  /** How the leave prompt's answer reaches the check waiting on it: true to go on. */
  const decide = useRef<((leave: boolean) => void) | null>(null);
  /** The leave check under way: whether every composer closed, then whether to leave (the prompt's answer). */
  const check = useRef<{ closed: Promise<boolean>; leave: Promise<boolean> } | null>(null);
  /**
   * Checks every registered composer once (a quit skips those with a pending Send, `keepPending`), or joins the check
   * already under way.
   */
  const startCheck = useCallback((keepPending = false): { closed: Promise<boolean>; leave: Promise<boolean> } => {
    if (check.current) return check.current;
    let settleLeave: (leave: boolean) => void = () => undefined;
    const leave = new Promise<boolean>((resolve) => {
      settleLeave = resolve;
    });
    const closed = (async (): Promise<boolean> => {
      const composers = openComposers().filter((composer) => !(keepPending && composer.sendPending?.()));
      const drafts = localDrafts().filter((d) => d.blocks());
      const veto = () => {
        settleLeave(false);
        return false;
      };
      const saved = await Promise.all(drafts.map(async (draft) => draft.flush()));
      if (saved.includes(false)) return veto();
      const tokens = drafts.map((d) => d.editToken?.());
      const preparing = composers.map(async (composer) => {
        // Navigation keeps ready sessions alive until the reader actually unmounts.
        // Quit still needs an explicit close before the process exits.
        if (!keepPending && composer.prepareLeave) return composer.prepareLeave().catch(() => 'unsaved' as const);
        return composer.close().catch(() => 'unsaved' as const);
      });
      // Preparation commits pending recipient inputs synchronously. Later edits invalidate this decision.
      const edits = composers.map((c) => c.editToken?.());
      const results = await Promise.all(preparing);
      const valid = () =>
        drafts.every((d, i) => localDrafts().includes(d) && d.editToken?.() === tokens[i]) &&
        localDrafts().every((d) => !d.blocks() || drafts.includes(d)) &&
        composers.every((c, i) => openComposers().includes(c) && c.editToken?.() === edits[i]) &&
        openComposers().every((c) => !holdsWork(c) || composers.includes(c) || (keepPending && c.sendPending?.()));
      if (!keepPending && !valid()) return veto();
      const left = composers.filter((_, index) => results[index] === 'unsaved');
      if (left.length === 0) {
        settleLeave(true);
        return true;
      }
      decide.current = (allowed) => {
        const accepted = allowed && valid();
        if (accepted) for (const owner of left) owner.abandon();
        else left[0]?.focus();
        settleLeave(accepted);
      };
      setUnsaved(left);
      return false;
    })().catch(() => {
      settleLeave(false);
      return false;
    });
    const current = { closed, leave };
    check.current = current;
    void leave.then(() => {
      if (check.current === current) check.current = null;
    });
    return current;
  }, []);
  /** True when every composer closed, else the prompt's answer. */
  const checking = useRef(false);
  const confirmLeave = useCallback(async (): Promise<boolean> => {
    if (checking.current || check.current) return false;
    checking.current = true;
    try {
      const confirm = settingsGuard();
      if (confirm && !(await confirm())) return false;
      return await startCheck().leave;
    } catch {
      return false;
    } finally {
      checking.current = false;
    }
  }, [startCheck]);
  // R76: Brief is quitting. Every composer without a pending Send closes (each saves once) and main hears whether the
  // quit may go on; after a failed save it waits for the prompt: Leave anyway quits, Keep editing stays. A composer
  // with a pending Send stays open: main drains its Send before quitting (REV-32).
  useEffect(
    () =>
      brief().onComposeQuit(() => {
        const answer = (value: 'closed' | 'unsaved' | 'leave'): void =>
          void brief()
            .composeQuitAnswer(value)
            .catch(() => {});
        const confirm = settingsGuard();
        if (confirm) {
          // Cancel immediately. A user's decision can take longer than main's quit timeout.
          answer('unsaved');
          void confirm().then(async (discard) => {
            if (discard && (await startCheck(true).leave)) answer('leave');
          });
          return;
        }
        const current = startCheck(true);
        void current.closed.then(async (allClosed) => {
          answer(allClosed ? 'closed' : 'unsaved');
          if (!allClosed && (await current.leave)) answer('leave');
        });
      }),
    [startCheck],
  );
  const approved = useHistoryTraversalGate(
    useMemo(() => ({ blocks: () => !!settingsGuard() || holdsAny(), confirm: confirmLeave }), [confirmLeave]),
  );
  /** The blocked navigation already answered: a re-render while it stays blocked closes nothing again. */
  const handled = useRef<object | null>(null);
  const blocker = useBlocker(
    ({ historyAction, currentLocation, nextLocation }) =>
      !approved(nextLocation) &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search) &&
      (!!settingsGuard() ||
        (holdsAny() &&
          (historyAction !== 'REPLACE' ||
            describeNavigationScreen(currentLocation.pathname + currentLocation.search).screenKey !==
              describeNavigationScreen(nextLocation.pathname + nextLocation.search).screenKey))),
  );
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  useEffect(() => {
    if (blocker.state !== 'blocked' || handled.current) return;
    handled.current = blocker;
    void confirmLeave().then((leave) => {
      handled.current = null;
      if (blockerRef.current.state !== 'blocked') return;
      if (leave) blocker.proceed();
      else blocker.reset();
    });
  }, [blocker, confirmLeave]);
  const answer = (leave: boolean): void => {
    const resolve = decide.current;
    decide.current = null;
    setUnsaved(null);
    resolve?.(leave);
  };
  return (
    <ComposeLeavePrompt open={unsaved !== null} onKeepEditing={() => answer(false)} onLeave={() => answer(true)} />
  );
}
