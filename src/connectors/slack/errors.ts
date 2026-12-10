/**
 * The errors of Slack's reads and writes in the workspace's page (add-slack-source; add-browser-session-sources D7).
 * They carry a fixed code, never Slack's text, a message id, a token or a cookie.
 */
export type SlackErrorCode =
  | 'slack-rate-paused'
  | 'slack-offline'
  | 'slack-forbidden'
  | 'slack-file-gone'
  | 'slack-command-refused'
  /** 1 file read got no answer in time or 2 server failures (make-source-imports-resilient 16.2). */
  | 'slack-file-read-failed';

export class SlackError extends Error {
  constructor(
    readonly code: SlackErrorCode,
    message: string = code,
  ) {
    super(message);
    this.name = 'SlackError';
  }
}

/** A read gave the workspace's turn to waiting work at a page boundary (the run's yield signal). */
export class SlackReadYieldedError extends Error {
  constructor() {
    super('slack-read-yielded');
  }
}
