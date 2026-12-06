/**
 * The toast event contract.
 *
 * `<ToastHost/>` listens for `brief:toast` on `window`; anything that needs a
 * transient message dispatches a CustomEvent carrying a `ToastDetail`. Kept in
 * one place so the event name and its payload cannot drift between the
 * dispatcher and the listener.
 *
 * This module used to also hold `placeholderOpenInSource`, which logged a
 * deep-link URI and raised a "Would open: …" toast instead of opening
 * anything. The Content detail screen now goes through `brief:openExternal`
 * (see ContentPage's `openDeepLink`), so the placeholder had no callers left
 * and was removed rather than left as a second, non-working way to do the
 * same thing.
 */

export const TOAST_EVENT = 'brief:toast' as const;

/**
 * A message, or a message with one action (prioritized-attention-by-turn: Undo after Done for now or a change that
 * moves a row). A toast with an action stays 8,000 ms unless `durationMs` says otherwise; the action runs once and
 * closes the toast.
 */
export interface ToastDetail {
  message: string;
  action?: { label: string; run: () => void };
  durationMs?: number;
}

/** Shows a toast through the one ToastHost. */
export function showToast(detail: ToastDetail): void {
  window.dispatchEvent(new CustomEvent<ToastDetail>(TOAST_EVENT, { detail }));
}
