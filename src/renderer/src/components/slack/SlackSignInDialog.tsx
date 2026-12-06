/**
 * Signing in to a Slack workspace (add-slack-source, D116). The disclosure
 * comes first and nothing opens until the user continues; then main opens its
 * own sign-in window and relays only states and fixed error codes
 * (`onSlackSignIn`), never a token, cookie or URL. While that window is open
 * the user may paste the sign-in link Slack's "Sign in on mobile" offers in a
 * browser that is already signed in; main loads it only when it is a Slack
 * link. On `done` the picker opens (the parent's `onDone`), before any history
 * is read.
 *
 * When the workspace's identity provider refuses every embedded browser, the
 * advanced "Sign in with a session token" part takes the session token and
 * `d` cookie the user copies from their own signed-in browser (D116). The two
 * values live only in their (uncontrolled) inputs, never in React state; the
 * inputs are emptied as the request leaves, and main never sends them back.
 * In a dev build with a session in `.env`, a button signs in with that one
 * instead; the renderer only learns that it exists.
 *
 * On macOS the first option is "Sign in with your browser"
 * (slack-sign-in-macos-sheet): main opens macOS's sign-in sheet and keeps
 * Slack's hand-off; this dialog only sees the same states. Brief's window and
 * the session token stay offered, and Windows keeps the dialog as it was.
 */
import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import { StatusMark } from '../StatusMark';
import { Button } from '../ui/button.js';
import { FormField } from '../ui/form-field.js';
import type { CatalogProgress } from '../../../../shared/web/importProgress';
import { normalizeSlackSession, SLACK_SIGN_IN_MESSAGES, type SlackSignInEvent } from '../../../../shared/web/slack.js';
import type { PlatformId } from '../../../../shared/web/platformCapabilities.js';

const DISCLOSURE_REST =
  ' It reads the conversations you choose to import. When you choose Send, Brief sends your text and selected person mentions to that existing Slack conversation or thread as you. When you choose a reaction, Brief adds or removes your own reaction on that message as you. Your workspace’s administrators can see this session in Slack, as they can any other sign-in.';
/** What Brief tells the user before any sign-in starts (spec: Sign-in is explicit and happens as the user). */
export const SLACK_DISCLOSURE =
  'Brief signs in as you, with your own Slack session: in a window of its own, or with a session you copy from your own browser.' +
  DISCLOSURE_REST;
/** The same on macOS, which also offers the browser sign-in (slack-sign-in-macos-sheet). */
export const SLACK_BROWSER_DISCLOSURE =
  'Brief signs in as you, with your own Slack session: with your browser, in a window of its own, or with a session you copy from your own browser.' +
  DISCLOSURE_REST;
export const SLACK_LINK_HELP =
  'If your company’s sign-in will not finish in Brief’s window: in a browser where you are already signed in to this workspace, open Slack’s “Sign in on mobile” option, copy the sign-in link it offers, and paste it here. If your workspace sends it on to your company’s sign-in, finish signing in there.';
export const SLACK_SESSION_HELP =
  'If your company’s sign-in refuses Brief’s window altogether: open this workspace in your own browser where you are signed in, open the browser’s developer tools, and copy two values. The token starts with xoxc- (Console: JSON.parse(localStorage.localConfig_v2).teams, the token of this workspace); the d cookie is under Application (Storage) › Cookies › https://app.slack.com, the cookie named d. This is your browser’s own session: Brief keeps it in macOS secure storage, and does not sign it out when you disconnect, so your browser stays signed in.';
export const SLACK_LINK_REFUSED =
  'Brief loads only a Slack sign-in link (https, on slack.com) while Slack’s sign-in window is open. Nothing was loaded.';

/** The sentence for a sign-in main refused before it began: a pending Disconnect has its own, anything else a fixed one. */
export function startFailure(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  return /disconnect-pending|cleanup-pending/.test(message)
    ? SLACK_SIGN_IN_MESSAGES['cleanup-pending']
    : 'Brief could not start the Slack sign-in. Try again.';
}

/** A fresh id for one sign-in attempt (the contract's 8–64 letters, digits, `-` and `_`). */
export function newSignInId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;
}

/** How an attempt signs in: Brief's window, the browser (macOS), a session the user pasted, or (dev builds) the one in `.env`. */
export type SlackSignInVia = { session: { token: string; cookie: string } } | 'dev' | 'browser';

type View =
  | { state: 'intro' }
  | { state: 'starting'; pasted: boolean }
  | { state: 'opened' }
  | { state: 'verifying' }
  | { state: 'reading-catalog'; workspace?: string | undefined; user?: string | undefined; catalog?: CatalogProgress }
  | {
      state: 'done';
      workspace: string | null;
      accountId?: string | undefined;
      user?: string | undefined;
      catalog?: CatalogProgress;
    }
  | { state: 'failed'; message: string }
  | { state: 'cancelled' };

/**
 * The failure sentence. A wrong account on Sign in again names the workspace
 * and user the row belongs to: main's `expected` (the user's email or name),
 * else what the row knows (its workspace and the Slack user id).
 */
export function signInFailure(
  event: SlackSignInEvent,
  row: { workspace?: string | undefined; user?: string | undefined },
): string {
  const base = SLACK_SIGN_IN_MESSAGES[event.error ?? 'verify-failed'];
  const workspace = event.expected?.workspace || row.workspace;
  const user = event.expected?.user || row.user;
  if (event.error !== 'wrong-account' || !workspace) return base;
  return `${base} Expected: ${workspace}${user ? `, signed in as ${user}` : ''}.`;
}

const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const n = (value: number, one: string, many: string): string => `${value.toLocaleString()} ${value === 1 ? one : many}`;

interface CatalogStep {
  key: string;
  label: string;
  state: 'done' | 'now' | 'next' | 'failed';
  notes: string[];
}

/**
 * The catalog read's steps (show-import-progress D7): signed in, finding the conversations, checking what's new,
 * picking suggestions. Counts come only from the helper's reports; one it has not reported is left out, never 0.
 * An older helper reports none, so the steps move only on the sign-in's own events.
 */
function catalogSteps(view: Extract<View, { state: 'reading-catalog' | 'done' }>): CatalogStep[] {
  const c = view.catalog;
  // How many of the three reads have finished: an event names the read it just finished, except `suggest`, which
  // reports how far it has searched until it names the suggestions it found.
  const finished = !c
    ? 0
    : c.phase === 'catalog'
      ? 1
      : c.phase === 'counts'
        ? 2
        : c.phase === 'suggest'
          ? c.suggested !== undefined
            ? 3
            : 2
          : 3;
  const reached = view.state === 'done' ? 3 : finished;
  // A read that failed is marked failed; the reads after it never ran.
  const failedAt = c?.readFailed ? (c.readFailed.phase === 'catalog' ? 0 : 1) : null;
  const at = (i: number): CatalogStep['state'] =>
    failedAt !== null && i >= failedAt
      ? i === failedAt
        ? 'failed'
        : 'next'
      : reached > i
        ? 'done'
        : reached === i
          ? 'now'
          : 'next';
  const suggest: CatalogStep['state'] = failedAt !== null ? 'next' : c?.suggestFailed ? 'failed' : at(2);
  return [
    {
      key: 'signed-in',
      label: view.workspace ? `Signed in to ${view.workspace}` : 'Signed in',
      state: 'done',
      notes: view.user ? [`As ${view.user}`] : [],
    },
    {
      key: 'conversations',
      label: 'Finding your conversations',
      state: at(0),
      notes:
        c?.channels !== undefined && c.directMessages !== undefined
          ? [`${n(c.channels, 'channel', 'channels')} · ${n(c.directMessages, 'direct message', 'direct messages')}`]
          : [],
    },
    {
      key: 'counts',
      label: 'Checking what’s new',
      state: at(1),
      notes: c?.unread !== undefined ? [`${c.unread.toLocaleString()} with unread messages`] : [],
    },
    {
      key: 'suggest',
      label: 'Picking suggestions',
      state: suggest,
      notes: [
        'From your messages and mentions in the last year',
        ...(c?.suggested !== undefined
          ? [n(c.suggested, 'suggested conversation', 'suggested conversations')]
          : c?.suggestReachedAt !== undefined && !c.suggestFailed
            ? [`Searched back to ${DATE.format(new Date(c.suggestReachedAt))}`]
            : []),
      ],
    },
  ];
}

const MARK: Record<CatalogStep['state'], 'on' | 'busy' | 'off' | 'err'> = {
  done: 'on',
  now: 'busy',
  next: 'off',
  failed: 'err',
};

function CatalogSteps({ view }: { view: Extract<View, { state: 'reading-catalog' | 'done' }> }): JSX.Element {
  const failed = view.catalog?.suggestFailed;
  const read = view.catalog?.readFailed;
  return (
    <>
      <ol className="slack-dialog__steps" data-testid="slack-catalog-steps">
        {catalogSteps(view).map((step) => (
          <li key={step.key} data-state={step.state}>
            <StatusMark kind={MARK[step.state]}>{step.label}</StatusMark>
            {step.notes.map((note) => (
              <span key={note} className="slack-dialog__step-note">
                {note}
              </span>
            ))}
          </li>
        ))}
      </ol>
      {read ? (
        <p className="settings-failure" role="alert" data-testid="slack-catalog-read-failure">
          {read.reason === 'offline'
            ? 'Slack could not be reached'
            : read.reason === 'paused'
              ? 'Slack paused Brief for a few minutes; it resumes by itself'
              : read.phase === 'catalog'
                ? 'Brief could not read your conversations'
                : 'Brief could not check what’s new'}
        </p>
      ) : null}
      {failed && !read ? (
        <p className="settings-failure" role="alert" data-testid="slack-catalog-suggest-failure">
          {failed === 'offline' ? 'Slack could not be reached' : 'Brief could not search your messages'}
        </p>
      ) : null}
    </>
  );
}

export function SlackSignInDialog({
  workspace,
  user,
  platform,
  onStart,
  onCancel,
  onClose,
  onDone,
}: {
  /** Sign in again: the workspace (and user) this row belongs to. */
  workspace?: string | undefined;
  user?: string | undefined;
  /** The host platform: only macOS offers "Sign in with your browser". */
  platform?: PlatformId | undefined;
  /**
   * Starts the sign-in with this attempt's id, called only after the user
   * continues: through Brief's window (no `via`), or with a pasted or `.env`
   * session. A rejection is this attempt's failure.
   */
  onStart: (signInId: string, via?: SlackSignInVia) => Promise<void> | void;
  onCancel: () => void;
  onClose: () => void;
  /** The workspace Brief now holds, with the name Slack reports for it: open its picker. */
  onDone: (accountId: string, workspace: string | null) => void;
}): JSX.Element {
  const [view, setView] = useState<View>({ state: 'intro' });
  const browserOffered = platform === 'darwin';
  // Whether this attempt runs in macOS's sheet: its open state has no link field.
  const [viaBrowser, setViaBrowser] = useState(false);
  const [link, setLink] = useState('');
  const [linkNote, setLinkNote] = useState<{ ok: boolean; text: string } | null>(null);
  const actionRef = useRef<HTMLButtonElement>(null);
  // The pasted session lives only in these inputs (never in state) and is emptied as it is sent.
  const tokenRef = useRef<HTMLInputElement>(null);
  const cookieRef = useRef<HTMLInputElement>(null);
  const [sessionNote, setSessionNote] = useState<string | null>(null);
  const [devSession, setDevSession] = useState(false);
  useEffect(() => {
    let live = true;
    // Dev builds only: whether `.env` holds a session (a boolean, never the session).
    void Promise.resolve(brief().getSlackDevSession?.())
      .then((r) => {
        if (live) setDevSession(r?.available === true);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  const expected = useRef({ workspace, user });
  expected.current = { workspace, user };
  const done = useRef(onDone);
  done.current = onDone;
  // This dialog's attempt (D116): nothing until the user continues, then only
  // events carrying the id this dialog gave main for it, so a late event of an
  // earlier, cancelled attempt never moves this dialog or opens a picker.
  const attempt = useRef<string | null>(null);
  useEffect(
    () =>
      brief().onSlackSignIn?.((event: SlackSignInEvent) => {
        if (attempt.current === null || event.signInId !== attempt.current) return;
        if (event.state === 'done' || event.state === 'failed' || event.state === 'cancelled') attempt.current = null;
        switch (event.state) {
          case 'opened':
            setView({ state: 'opened' });
            setLinkNote(null);
            return;
          case 'verifying':
            setView({ state: 'verifying' });
            return;
          case 'reading-catalog':
            setView((prev) => {
              const was = prev.state === 'reading-catalog' ? prev : null;
              return {
                state: 'reading-catalog',
                workspace: event.workspace ?? was?.workspace,
                user: event.user ?? was?.user,
                ...(event.catalog ? { catalog: event.catalog } : was?.catalog ? { catalog: was.catalog } : {}),
              };
            });
            return;
          case 'done':
            // The picker opens when the user chooses it, never on its own: no history is read before then.
            setView((prev) => {
              const was = prev.state === 'reading-catalog' ? prev : null;
              return {
                state: 'done',
                workspace: event.workspace ?? was?.workspace ?? null,
                accountId: event.accountId,
                user: was?.user,
                ...(was?.catalog ? { catalog: was.catalog } : {}),
              };
            });
            return;
          case 'failed':
            setView({ state: 'failed', message: signInFailure(event, expected.current) });
            return;
          case 'cancelled':
            setView({ state: 'cancelled' });
            return;
        }
      }),
    [],
  );
  const running =
    view.state === 'starting' ||
    view.state === 'opened' ||
    view.state === 'verifying' ||
    view.state === 'reading-catalog';
  const phase = view.state === 'intro' ? 'intro' : running ? 'running' : 'settled';
  // Focus follows the action button as the phase changes it, never a new callback from a parent re-render.
  useEffect(() => {
    actionRef.current?.focus();
  }, [phase]);
  const escape = useRef({ running, onCancel, onClose });
  escape.current = { running, onCancel, onClose };
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        const k = escape.current;
        (k.running ? k.onCancel : k.onClose)();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const start = (via?: SlackSignInVia): void => {
    const signInId = newSignInId();
    attempt.current = signInId;
    setView({ state: 'starting', pasted: via !== undefined && via !== 'browser' });
    setViaBrowser(via === 'browser');
    setLinkNote(null);
    setSessionNote(null);
    // Main can refuse before it sends any event (a Disconnect pending): the dialog must not wait forever.
    const refused = (err: unknown): void => {
      if (attempt.current !== signInId) return;
      attempt.current = null;
      setView({ state: 'failed', message: startFailure(err) });
    };
    try {
      void Promise.resolve(via === undefined ? onStart(signInId) : onStart(signInId, via)).catch(refused);
    } catch (err) {
      refused(err);
    }
  };
  const pasteSession = (): void => {
    const token = tokenRef.current?.value ?? '',
      cookie = cookieRef.current?.value ?? '';
    const session = normalizeSlackSession(token, cookie);
    // Emptied before anything else: the values leave the inputs once, in the request.
    if (tokenRef.current) tokenRef.current.value = '';
    if (cookieRef.current) cookieRef.current.value = '';
    if (!session) {
      setSessionNote(SLACK_SIGN_IN_MESSAGES['session-invalid']);
      return;
    }
    start({ session });
  };
  const paste = async (): Promise<void> => {
    const url = link.trim();
    if (!url) return;
    try {
      const result = await brief().slackSignInLink(url);
      setLinkNote(
        result.ok ? { ok: true, text: 'Loaded in Slack’s sign-in window.' } : { ok: false, text: SLACK_LINK_REFUSED },
      );
      if (result.ok) setLink('');
    } catch {
      setLinkNote({ ok: false, text: SLACK_LINK_REFUSED });
    }
  };
  return (
    <div className="explainer-modal__backdrop" role="presentation" data-testid="slack-sign-in-backdrop">
      <div
        className="explainer-modal slack-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="slack-sign-in-title"
        data-testid="slack-sign-in-dialog"
      >
        <h2 id="slack-sign-in-title" className="explainer-modal__title">
          {workspace ? `Sign in to ${workspace} again` : 'Add Slack workspace'}
        </h2>
        <p className="explainer-modal__body slack-dialog__disclosure" data-testid="slack-disclosure">
          {browserOffered ? SLACK_BROWSER_DISCLOSURE : SLACK_DISCLOSURE}
        </p>
        {view.state === 'intro' ? (
          <p className="explainer-modal__body">
            Brief installs no Slack app or bot and never reads another browser’s storage by itself: a session you paste
            is one you copied. You can cancel at any time.
          </p>
        ) : null}
        {view.state === 'starting' ? (
          <p className="explainer-modal__body" role="status">
            {view.pasted
              ? 'Checking the session with Slack…'
              : viaBrowser
                ? 'Opening macOS’s sign-in…'
                : 'Opening Slack’s sign-in…'}
          </p>
        ) : null}
        {view.state === 'opened' && viaBrowser ? (
          <p className="explainer-modal__body" role="status" data-testid="slack-sign-in-browser-open">
            Finish signing in in the window macOS opened…
          </p>
        ) : null}
        {view.state === 'opened' && !viaBrowser ? (
          <>
            <p className="explainer-modal__body" role="status" data-testid="slack-sign-in-open">
              Slack’s sign-in is open in its own window. Sign in there with your workspace’s usual steps, including
              single sign-on.
            </p>
            <form
              className="slack-dialog__link"
              onSubmit={(e) => {
                e.preventDefault();
                void paste();
              }}
            >
              <FormField
                controlId="slack-sign-in-link"
                label="Paste a sign-in link"
                describedBy="slack-sign-in-link-help"
              >
                {(field) => (
                  <>
                    <p className="settings-note" id="slack-sign-in-link-help">
                      {SLACK_LINK_HELP}
                    </p>
                    <div className="slack-dialog__link-row">
                      <input
                        {...field}
                        type="url"
                        value={link}
                        onChange={(e) => setLink(e.target.value)}
                        autoComplete="off"
                        spellCheck={false}
                        data-testid="slack-sign-in-link"
                      />
                      <Button
                        type="submit"
                        variant="secondary"
                        size="compact"
                        disabled={!link.trim()}
                        data-testid="slack-sign-in-link-load"
                      >
                        Load link
                      </Button>
                    </div>
                  </>
                )}
              </FormField>
              {linkNote ? (
                <p
                  className={linkNote.ok ? 'settings-note' : 'settings-failure'}
                  role={linkNote.ok ? 'status' : 'alert'}
                  data-testid="slack-sign-in-link-note"
                >
                  {linkNote.text}
                </p>
              ) : null}
            </form>
          </>
        ) : null}
        {view.state === 'verifying' ? (
          <p className="explainer-modal__body" role="status" data-testid="slack-sign-in-verifying">
            Checking the session with Slack…
          </p>
        ) : null}
        {view.state === 'reading-catalog' || view.state === 'done' ? <CatalogSteps view={view} /> : null}
        {view.state === 'reading-catalog' ? (
          <p className="explainer-modal__body" role="status" data-testid="slack-sign-in-catalog">
            No messages are imported yet. You choose what to import next.
          </p>
        ) : null}
        {view.state === 'done' ? (
          <p className="explainer-modal__body" role="status" data-testid="slack-sign-in-done">
            No messages are imported yet. Choose which conversations to import.
          </p>
        ) : null}
        {view.state === 'failed' ? (
          <p className="settings-failure" role="alert" data-testid="slack-sign-in-error">
            {view.message}
          </p>
        ) : null}
        {view.state === 'cancelled' ? (
          <p className="explainer-modal__body" role="status" data-testid="slack-sign-in-cancelled">
            Sign-in cancelled. Nothing was stored.
          </p>
        ) : null}
        {phase !== 'running' && view.state !== 'done' ? (
          <details className="slack-dialog__session" data-testid="slack-sign-in-session">
            <summary>Sign in with a session token</summary>
            <form
              className="slack-dialog__link"
              onSubmit={(e) => {
                e.preventDefault();
                pasteSession();
              }}
            >
              <p className="settings-note" id="slack-sign-in-session-help">
                {SLACK_SESSION_HELP}
              </p>
              <FormField
                controlId="slack-sign-in-token"
                label="Session token (xoxc-…)"
                describedBy="slack-sign-in-session-help"
              >
                {(field) => (
                  <input
                    {...field}
                    ref={tokenRef}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="slack-sign-in-token"
                  />
                )}
              </FormField>
              <FormField controlId="slack-sign-in-cookie" label="The d cookie">
                {(field) => (
                  <input
                    {...field}
                    ref={cookieRef}
                    type="password"
                    autoComplete="off"
                    spellCheck={false}
                    data-testid="slack-sign-in-cookie"
                  />
                )}
              </FormField>
              <div className="slack-dialog__link-row">
                <Button type="submit" variant="secondary" size="compact" data-testid="slack-sign-in-session-submit">
                  Sign in with this session
                </Button>
              </div>
              {sessionNote ? (
                <p className="settings-failure" role="alert" data-testid="slack-sign-in-session-note">
                  {sessionNote}
                </p>
              ) : null}
            </form>
            {devSession ? (
              <div className="slack-dialog__link-row">
                <Button
                  type="button"
                  variant="secondary"
                  size="compact"
                  onClick={() => start('dev')}
                  data-testid="slack-sign-in-dev-session"
                >
                  Use the Slack session from .env (dev)
                </Button>
              </div>
            ) : null}
          </details>
        ) : null}
        <div className="explainer-modal__actions">
          {view.state === 'intro' && browserOffered ? (
            <>
              <Button
                type="button"
                variant="secondary"
                className="explainer-modal__secondary"
                onClick={onClose}
                data-testid="slack-sign-in-close"
              >
                Cancel
              </Button>
              <Button
                type="button"
                variant="secondary"
                className="explainer-modal__secondary"
                onClick={() => start()}
                data-testid="slack-sign-in-start"
              >
                Use Brief’s window
              </Button>
              <Button
                type="button"
                ref={actionRef}
                variant="default"
                className="explainer-modal__primary"
                onClick={() => start('browser')}
                data-testid="slack-sign-in-browser"
              >
                Sign in with your browser
              </Button>
            </>
          ) : view.state === 'intro' ? (
            <>
              <Button
                type="button"
                variant="secondary"
                className="explainer-modal__secondary"
                onClick={onClose}
                data-testid="slack-sign-in-close"
              >
                Cancel
              </Button>
              <Button
                type="button"
                ref={actionRef}
                variant="default"
                className="explainer-modal__primary"
                onClick={() => start()}
                data-testid="slack-sign-in-start"
              >
                Continue to Slack
              </Button>
            </>
          ) : running ? (
            <Button
              type="button"
              ref={actionRef}
              variant="secondary"
              className="explainer-modal__secondary"
              onClick={onCancel}
              data-testid="slack-sign-in-cancel"
            >
              Cancel
            </Button>
          ) : (
            <>
              {(view.state === 'failed' || view.state === 'cancelled') && browserOffered ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    className="explainer-modal__secondary"
                    onClick={() => start()}
                    data-testid="slack-sign-in-start"
                  >
                    Use Brief’s window
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    className="explainer-modal__secondary"
                    onClick={() => start('browser')}
                    data-testid="slack-sign-in-browser"
                  >
                    Sign in with your browser
                  </Button>
                </>
              ) : view.state === 'failed' || view.state === 'cancelled' ? (
                <Button
                  type="button"
                  variant="secondary"
                  className="explainer-modal__secondary"
                  onClick={() => start()}
                  data-testid="slack-sign-in-retry"
                >
                  Try again
                </Button>
              ) : null}
              {view.state === 'done' && view.accountId ? (
                <>
                  <Button
                    type="button"
                    variant="secondary"
                    className="explainer-modal__secondary"
                    onClick={onClose}
                    data-testid="slack-sign-in-close"
                  >
                    Close
                  </Button>
                  <Button
                    type="button"
                    ref={actionRef}
                    variant="default"
                    className="explainer-modal__primary"
                    onClick={() => {
                      if (view.accountId) done.current(view.accountId, view.workspace);
                    }}
                    data-testid="slack-sign-in-choose"
                  >
                    Choose conversations
                  </Button>
                </>
              ) : (
                <Button
                  type="button"
                  ref={actionRef}
                  variant="default"
                  className="explainer-modal__primary"
                  onClick={onClose}
                  data-testid="slack-sign-in-close"
                >
                  Close
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
