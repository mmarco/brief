/** A check that the runner refuses before it starts a browser: exit code 2 (add-browser-session-sources task 12.3). */
export class CheckRefusedError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'CheckRefusedError';
  }
}
