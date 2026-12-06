/**
 * The window's one compose guard (add-gmail-compose, rulings R39 and R40), mounted once in AppShell.
 *
 *   • Navigation: a user navigation (push or pop, never a replace: the app's own canonical and source-choice
 *     updates) away from the current address while any composer holds a session first closes every registered
 *     composer (`composeClose`, which saves once). When all answer closed the navigation goes on; otherwise the leave
 *     prompt asks: Keep editing stays, Leave anyway abandons the unsaved ones and goes on. React Router runs one
 *     blocker, so composers never block on their own.
 *   • One leave check at a time (R48a, R61b): a navigation, a traversal or a quit that comes while one is under way
 *     shares it (its closes and, when one could not save, its prompt), so the composers close once and a second
 *     caller never answers a prompt the user has not.
 *   • R76: quitting (main's `onComposeQuit`) runs the same check and answers `composeQuitAnswer`: 'closed' lets the
 *     quit go on, 'unsaved' holds it for the prompt, and Leave anyway answers 'leave', which quits. REV-32 (D4): a
 *     quit closes only composers without a pending Send; one in Undo, sending or accepted stays open, with Undo and
 *     its quitting note, while main drains that Send.
 *   • R58: Brief's own Back and Forward (the Destination row and ⌘← / ⌘→) traverse with a replace, which the router's
 *     blocker lets through; the history provider asks this guard first (`useHistoryTraversalGate`), under the same
 *     rules, and moves only when it may.
 *   • Notices: one `onComposeStatus` subscription says "Message sent" for every sent message (the composer may be
 *     gone: closed during Undo), and "Not sent" for a not-sent or unknown outcome no mounted composer shows itself.
 *     Both go through the app's toast (`ToastHost`).
 *   • R54: an account retention removed leaves no reader composer to reopen (`lib/composeSessions.ts`).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useBlocker } from 'react-router-dom';
import { brief } from '../../lib/brief.js';
import { holdsSession, openComposers, type ComposerHandle } from '../../lib/composeRegistry';
import { useForgetRemovedAccounts } from '../../lib/composeSessions';
import { useHistoryTraversalGate } from '../../lib/navigationHistoryContext.js';
import { TOAST_EVENT, type ToastDetail } from '../../lib/openInSource.js';
import { ComposeLeavePrompt } from './ComposeLeavePrompt';

/** The app's compose notice (its toast): "Message sent" and "Not sent" go through here. */
export function composeNotice(message: 'Message sent' | 'Not sent'): void {
  window.dispatchEvent(new CustomEvent<ToastDetail>(TOAST_EVENT, { detail: { message } }));
}

/** Whether a mounted composer holds a session: only then does a navigation away ask first. */
const holdsAny = (): boolean => openComposers().some((composer) => composer.composeId() !== null);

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
   * Closes every registered composer once (a quit skips those with a pending Send, `keepPending`), or joins the check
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
      const results = await Promise.all(
        composers.map((composer) => composer.close().catch((): 'unsaved' => 'unsaved')),
      );
      const left = composers.filter((_, index) => results[index] === 'unsaved');
      if (left.length === 0) {
        settleLeave(true);
        return true;
      }
      decide.current = settleLeave;
      setUnsaved(left);
      return false;
    })();
    const current = { closed, leave };
    check.current = current;
    void leave.then(() => {
      if (check.current === current) check.current = null;
    });
    return current;
  }, []);
  /** True when every composer closed, else the prompt's answer. */
  const confirmLeave = useCallback((): Promise<boolean> => startCheck().leave, [startCheck]);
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
        const current = startCheck(true);
        void current.closed.then(async (allClosed) => {
          answer(allClosed ? 'closed' : 'unsaved');
          if (!allClosed && (await current.leave)) answer('leave');
        });
      }),
    [startCheck],
  );
  useHistoryTraversalGate(useMemo(() => ({ blocks: holdsAny, confirm: confirmLeave }), [confirmLeave]));
  /** The blocked navigation already answered: a re-render while it stays blocked closes nothing again. */
  const handled = useRef<object | null>(null);
  const blocker = useBlocker(
    ({ historyAction, currentLocation, nextLocation }) =>
      historyAction !== 'REPLACE' &&
      (currentLocation.pathname !== nextLocation.pathname || currentLocation.search !== nextLocation.search) &&
      holdsAny(),
  );
  const blockerRef = useRef(blocker);
  blockerRef.current = blocker;
  useEffect(() => {
    if (blocker.state !== 'blocked' || blocker === handled.current) return;
    handled.current = blocker;
    void confirmLeave().then((leave) => {
      const current = blockerRef.current;
      if (current.state !== 'blocked') return;
      if (leave) current.proceed();
      else current.reset();
    });
  }, [blocker, confirmLeave]);
  const answer = (leave: boolean): void => {
    const resolve = decide.current;
    decide.current = null;
    setUnsaved(null);
    resolve?.(leave);
  };
  return (
    <ComposeLeavePrompt
      open={unsaved !== null}
      onKeepEditing={() => answer(false)}
      onLeave={() => {
        for (const composer of unsaved ?? []) composer.abandon();
        answer(true);
      }}
    />
  );
}
