/**
 * The two failure kinds of a browser-session source (add-browser-session-sources D7). They are distinct states:
 *
 * - Sign-in needed: the page shows the provider's signed-out state, a challenge, or a data call is refused for
 *   authentication. The source stops and shows Reconnect. Brief does not retry.
 * - Brief needs an update: a data call succeeds, but its response does not have the form the collector validates,
 *   or a page control that a write needs is absent. The source stops. Held records and checkpoints stay.
 *
 * Their messages are fixed text and a code label. They never hold page content.
 */

export class BrowserSignInNeededError extends Error {
  readonly code = 'sign-in-needed';
  constructor() {
    super('the provider session needs a sign-in');
    this.name = 'BrowserSignInNeededError';
  }
}

/** A code label such as `gmail.thread`; anything else becomes `unknown`, so no page text can pass as a label. */
const SAFE_WHERE = /^[A-Za-z][\w.-]{0,63}$/;

export class BrowserNeedsUpdateError extends Error {
  readonly code: 'source-needs-update' | 'needs-update';
  recoveryOperation?: string;
  /** Which call or page control changed, as a code label. */
  readonly where: string;
  constructor(where: string, scope: 'source' | 'account' = 'source') {
    const label = SAFE_WHERE.test(where) ? where : 'unknown';
    super(`the response of ${label} does not have the expected form`);
    this.name = 'BrowserNeedsUpdateError';
    this.where = label;
    this.code = scope === 'account' ? 'needs-update' : 'source-needs-update';
  }
}
