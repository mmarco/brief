/**
 * What main does when boot throws: say why in a dialog and exit, so a process
 * that failed to start never keeps the single-instance lock with no window.
 * A profile written by a newer Brief (ProfileTooNewError) or one still holding
 * un-cleaned legacy data (LegacyProfileNotCleanedError) gets its own title;
 * `open()` refused it before writing anything, and nothing else has started.
 */
import { LegacyProfileNotCleanedError, ProfileTooNewError } from '../db/index.js';

export interface BootFailureDeps {
  showErrorBox(title: string, content: string): void;
  exit(code: number): void;
  log(message: string, error: unknown): void;
}

export function reportBootFailure(error: unknown, deps: BootFailureDeps): void {
  deps.log('[boot] startup failed; quitting:', error);
  const title =
    error instanceof ProfileTooNewError
      ? 'This profile needs a newer Brief'
      : error instanceof LegacyProfileNotCleanedError
        ? 'This profile needs the retired legacy cleanup'
        : 'Brief could not start';
  deps.showErrorBox(title, error instanceof Error ? error.message : String(error));
  deps.exit(1);
}
