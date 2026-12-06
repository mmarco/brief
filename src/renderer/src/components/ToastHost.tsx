/**
 * ToastHost — single mount point at the App shell. Listens for
 * `brief:toast` CustomEvents and renders one auto-dismissing toast at
 * fixed bottom-right. Subsequent events while a toast is visible
 * replace the toast in place; we don't queue or stack.
 *
 * A toast may carry one action (prioritized-attention-by-turn: Undo). It
 * stays 8,000 ms by default, its button runs the action once and closes
 * the toast, and Escape inside the toast closes it without running it.
 * Its timer pauses while the toast is hovered or holds focus, and runs its
 * full time again once both leave, so a keyboard user can reach Undo.
 */

import { useEffect, useRef, useState } from 'react';
import { TOAST_EVENT, type ToastDetail } from '../lib/openInSource.js';
import { InlineAction } from './ui/button';

const DURATION_MS = 2000;
const ACTION_DURATION_MS = 8000;

export function ToastHost(): JSX.Element | null {
  const [toast, setToast] = useState<{ detail: ToastDetail; id: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The toast whose action already ran: a second click on the same toast does nothing.
  const ran = useRef<number | null>(null);

  // Hovered or focused: the timer waits.
  const held = useRef({ hover: false, focus: false });

  const close = (): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    setToast(null);
  };
  /** (Re)starts the toast's full time, unless the pointer or the focus holds it. */
  const arm = (id: number, detail: ToastDetail): void => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (held.current.hover || held.current.focus) return;
    timer.current = setTimeout(
      () => setToast((current) => (current?.id === id ? null : current)),
      detail.durationMs ?? (detail.action ? ACTION_DURATION_MS : DURATION_MS),
    );
  };
  const armRef = useRef(arm);
  armRef.current = arm;

  useEffect(() => {
    let id = 0;
    const onToast = (e: Event): void => {
      const { detail } = e as CustomEvent<ToastDetail>;
      const next = ++id;
      held.current = { hover: false, focus: false };
      setToast({ detail, id: next });
      armRef.current(next, detail);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => {
      window.removeEventListener(TOAST_EVENT, onToast);
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  if (toast === null) return null;
  const { detail, id } = toast;
  if (!detail.action)
    return (
      <div className="toast-host" role="status" aria-live="polite" data-testid="toast">
        {detail.message}
      </div>
    );
  const action = detail.action;
  const hold = (part: 'hover' | 'focus', on: boolean): void => {
    held.current = { ...held.current, [part]: on };
    if (on) {
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    } else arm(id, detail);
  };
  return (
    <div
      className="toast-host toast-host--action"
      role="status"
      aria-live="polite"
      data-testid="toast"
      onKeyDown={(event) => {
        if (event.key === 'Escape') close();
      }}
      onMouseEnter={() => hold('hover', true)}
      onMouseLeave={() => hold('hover', false)}
      onFocus={() => hold('focus', true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) hold('focus', false);
      }}
    >
      <span className="toast-host__message">{detail.message}</span>
      <InlineAction
        strong
        className="toast-host__action"
        data-testid="toast-action"
        onClick={() => {
          if (ran.current === id) return;
          ran.current = id;
          close();
          action.run();
        }}
      >
        {action.label}
      </InlineAction>
    </div>
  );
}
