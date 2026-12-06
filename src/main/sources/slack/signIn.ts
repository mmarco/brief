/**
 * Signing in to Slack as the user, inside Brief (add-slack-source, D116).
 *
 * The core here is pure over a `SignInSurface` (a window: load, navigation,
 * one cookie, one localStorage value, close), so it is tested without
 * Electron; signInWindow.ts is the Electron surface. The workspace's own sign-in,
 * SSO and MFA run unchanged in that window. When Slack's web client opens at
 * `https://app.slack.com/client/<team>`, the core reads the team's xoxc token
 * from the client's own `localConfig_v2` and the httpOnly `d` cookie, then the
 * window closes and its in-memory session is discarded. Nothing here logs,
 * stores or returns a URL with a token; the caller verifies the session with
 * the helper's auth test before anything is saved.
 */

export interface SignInSurface {
  load(url: string): void;
  onNavigate(listener: (url: string) => void): void;
  /** The value of a cookie on slack.com, or null. */
  cookie(name: string): Promise<string | null>;
  /** `localStorage.localConfig_v2` of the app.slack.com page, or null. */
  localConfig(): Promise<string | null>;
  /** The text of Slack's `auth.loginMagicBulk` answer page, or null on any other page. */
  pageText(): Promise<string | null>;
  close(): void;
  onClosed(listener: () => void): void;
}

export type SignInResult =
  | { state: 'signed-in'; teamId: string; token: string; cookie: string }
  | { state: 'cancelled' }
  | { state: 'failed'; error: 'session-unreadable' | 'timed-out' | 'handoff-refused' };

export const SLACK_SIGN_IN_URL = 'https://app.slack.com/';

/** slack.com or a subdomain, as WHATWG URL normalizes hosts (lowercase, punycode); a trailing dot or empty label is not one. */
const SLACK_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*slack\.com$/;

/**
 * A link the window may load: https on slack.com or one of its subdomains,
 * nothing else. No user name or password (`https://slack.com@evil.io` is
 * evil.io's) and no explicit port.
 */
export function isSlackLink(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return false;
  }
  return (
    url.protocol === 'https:' && !url.username && !url.password && url.port === '' && SLACK_HOST.test(url.hostname)
  );
}

/** The team of Slack's web client page (`/client/<team>`), or null. */
export function teamFromClientUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'app.slack.com') return null;
  const m = /^\/client\/([TE][A-Z0-9]{2,40})(?:\/|$)/.exec(url.pathname);
  return m?.[1] ?? null;
}

/** Where the browser sign-in starts: Slack's desktop hand-off page (slack-sign-in-macos-sheet, D2). */
export const SLACK_BROWSER_SIGN_IN_URL = 'https://slack.com/ssb/redirect';
/** The scheme Slack hands the browser sign-in back on; the macOS sheet catches it, nothing registers it. */
export const SLACK_HANDOFF_SCHEME = 'slack';

/** One team's one-time sign-in from Slack's hand-off, and the Slack host to redeem it on. */
export interface SlackHandoff {
  teamId: string;
  key: string;
  host: string;
}

/**
 * Slack's browser hand-off, `slack://<team>/magic-login/<key>[?host=<slack host>]`
 * (D3), or null for anything else: another scheme or shape, a second
 * `magic-login` path, a key outside `[A-Za-z0-9-]`, or a host off slack.com.
 * The key is a credential: callers keep it in main and never log it.
 */
export function slackHandoff(raw: string): SlackHandoff | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== `${SLACK_HANDOFF_SCHEME}:`) return null;
  const teamId = url.host.toUpperCase();
  const m = /^\/magic-login\/([A-Za-z0-9-]{1,256})$/.exec(url.pathname);
  if (!/^[TE][A-Z0-9]{2,40}$/.test(teamId) || !m?.[1]) return null;
  const host = (url.searchParams.get('host') ?? 'slack.com').toLowerCase();
  if (!SLACK_HOST.test(host)) return null;
  return { teamId, key: m[1], host };
}

/** A Slack host's `auth.loginMagicBulk` page: the only page whose text the sign-in reads. */
export function isRedeemPage(raw: string): boolean {
  return isSlackLink(raw) && new URL(raw).pathname === '/api/auth.loginMagicBulk';
}

/** `auth.loginMagicBulk` for a hand-off; loading it in the sign-in window sets the `d` cookie (D3). */
export function slackRedeemUrl(h: SlackHandoff): string {
  const url = new URL(`https://${h.host}/api/auth.loginMagicBulk`);
  url.searchParams.set('magic_tokens', `z-app-${h.teamId}-${h.key}`);
  url.searchParams.set('ssb', '1');
  return url.toString();
}

/** The xoxc token Slack's client keeps for a team in `localConfig_v2`; the only team when none is named. */
export function tokenFromLocalConfig(
  raw: string | null,
  teamId: string | null,
): { teamId: string; token: string } | null {
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  const teams = (value as { teams?: Record<string, { token?: unknown; id?: unknown }> } | null)?.teams;
  if (!teams || typeof teams !== 'object') return null;
  const entries = Object.entries(teams).filter(
    ([, t]) => typeof t?.token === 'string' && (t.token as string).startsWith('xoxc-'),
  );
  const pick = teamId
    ? entries.find(([id, t]) => id === teamId || t.id === teamId)
    : entries.length === 1
      ? entries[0]
      : undefined;
  return pick ? { teamId: teamId ?? pick[0], token: pick[1].token as string } : null;
}

export interface SignInOptions {
  /** Where to start: Slack's sign-in page, or a pasted sign-in link (checked with isSlackLink). */
  start?: string;
  signal?: AbortSignal;
  /** How long to wait for the client to write its config once it opened (default 30 s). */
  readMs?: number;
  /** The whole sign-in, user time included (default 15 min). */
  timeoutMs?: number;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /**
   * A browser hand-off to redeem (slack-sign-in-macos-sheet, D3): load `url`
   * (from slackRedeemUrl) instead of `start`, accept it only when Slack answers
   * ok for every token, then open the team's web client and read it as usual.
   */
  redeem?: { url: string; teamId: string };
}

/** Slack's `auth.loginMagicBulk` answer accepted every token it was given. */
function handoffAccepted(text: string | null): boolean {
  let body: unknown;
  try {
    body = JSON.parse(text ?? '');
  } catch {
    return false;
  }
  if (!body || typeof body !== 'object' || (body as { ok?: unknown }).ok !== true) return false;
  const results = (body as { token_results?: unknown }).token_results;
  if (!results || typeof results !== 'object') return true;
  return Object.values(results).every((r) => !!r && typeof r === 'object' && (r as { ok?: unknown }).ok === true);
}

/** Run one sign-in in a surface; resolves once, and always closes the surface. */
export function runSlackSignIn(surface: SignInSurface, o: SignInOptions = {}): Promise<SignInResult> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const readMs = o.readMs ?? 30_000,
    pollMs = o.pollMs ?? 500;
  return new Promise<SignInResult>((resolve) => {
    let done = false,
      reading = false,
      // A browser hand-off must be accepted before the client page counts.
      redeemed = !o.redeem;
    const finish = (result: SignInResult): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      surface.close();
      resolve(result);
    };
    const onAbort = (): void => finish({ state: 'cancelled' });
    const timer = setTimeout(() => finish({ state: 'failed', error: 'timed-out' }), o.timeoutMs ?? 15 * 60_000);
    (timer as { unref?: () => void }).unref?.();
    if (o.signal?.aborted) {
      finish({ state: 'cancelled' });
      return;
    }
    o.signal?.addEventListener('abort', onAbort, { once: true });
    surface.onClosed(() => finish({ state: 'cancelled' }));
    surface.onNavigate((url) => {
      if (!redeemed && o.redeem && isRedeemPage(url)) {
        reading = true;
        const { teamId } = o.redeem;
        void surface
          .pageText()
          .catch(() => null)
          .then((text) => {
            reading = false;
            if (done) return;
            if (!handoffAccepted(text)) return finish({ state: 'failed', error: 'handoff-refused' });
            redeemed = true;
            surface.load(`https://app.slack.com/client/${teamId}`);
          });
        return;
      }
      const team = redeemed ? teamFromClientUrl(url) : null;
      if (!team || reading || done) return;
      reading = true;
      void (async () => {
        for (let waited = 0; waited <= readMs && !done; waited += pollMs) {
          const found = tokenFromLocalConfig(await surface.localConfig().catch(() => null), team);
          const cookie = found ? await surface.cookie('d').catch(() => null) : null;
          if (found && cookie) {
            finish({ state: 'signed-in', teamId: found.teamId, token: found.token, cookie });
            return;
          }
          await sleep(pollMs);
        }
        reading = false;
        if (!done) finish({ state: 'failed', error: 'session-unreadable' });
      })();
    });
    const start = o.start && isSlackLink(o.start) ? o.start : SLACK_SIGN_IN_URL;
    surface.load(o.redeem ? o.redeem.url : start);
  });
}
