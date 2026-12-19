/**
 * The progress of each provider's browser sign-in (clarify-source-connection-settings D1). Main is the one owner: a
 * sign-in reports its phases here, and each change goes to every window. A window that opens later reads the current
 * value. Each report replaces the provider's progress, so the result of `done` stays until the next sign-in of that
 * provider starts or `clear` forgets it. The progress is memory only: a sign-in does not survive a restart of Brief.
 *
 * Each sign-in and each repair session reports as its own owner. While the progress of a provider runs (`opening`,
 * `open` or `checking`), only its owner can replace it: a second sign-in that gets `busy` does not hide the phase of the
 * sign-in that runs. Its result goes back to its caller only.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  BrowserProvider,
  BrowserSignInPhase,
  BrowserSignInProgress,
  BrowserSignInResultEntry,
} from '../../shared/web/browserSession';

// A connection effect can reach the shared sign-in through several source owners.
export const signInRequestContext = new AsyncLocalStorage<string | undefined>();

/** The source whose Connect signs in each provider, when the request does not name one. */
export const SIGN_IN_SOURCE: Readonly<Record<BrowserProvider, string>> = {
  google: 'gmail',
  microsoft: 'outlook-mail',
  slack: 'slack',
  whatsapp: 'whatsapp',
  apple: 'apple-mail',
};

export interface SignInProgressDeps {
  /** Sends the progress of every provider to every window. */
  send(progress: readonly BrowserSignInProgress[]): void;
}

export type SignInProgressBase = Omit<BrowserSignInProgress, 'phase' | 'results'>;

/** The owner of the reports of 1 sign-in or 1 repair session. */
export type SignInProgressOwner = symbol;

export interface VisibleSignInAttempt {
  id: number;
  signal: AbortSignal;
  finish(): void;
}

export interface SignInProgress {
  begin(): VisibleSignInAttempt;
  cancel(id: number): boolean;
  /** The progress of every provider that has one. */
  current(): BrowserSignInProgress[];
  /** A new owner, for the reports of 1 sign-in or 1 repair session. */
  owner(): SignInProgressOwner;
  /**
   * Replaces the progress of the provider of `progress`, and notifies. A report does nothing while the progress of
   * that provider runs under another owner.
   */
  report(progress: BrowserSignInProgress, owner: SignInProgressOwner): void;
  /**
   * The phase reporter of 1 sign-in of 1 account, with its own owner. `done` keeps the given result, or `failed` when
   * none is given.
   */
  reporter(base: SignInProgressBase): (phase: BrowserSignInPhase, result?: BrowserSignInResultEntry) => void;
  /** Forgets the progress of `provider`, and notifies when there was one. */
  clear(provider: BrowserProvider): void;
}

export function createSignInProgress(deps: SignInProgressDeps): SignInProgress {
  const byProvider = new Map<BrowserProvider, { progress: BrowserSignInProgress; owner: SignInProgressOwner }>();
  const cancellable = new Map<number, AbortController>();
  let nextAttemptId = 0;
  const current = (): BrowserSignInProgress[] =>
    [...byProvider.values()].map(({ progress }) => ({
      ...progress,
      results: progress.results ? [...progress.results] : null,
    }));
  const owner = (): SignInProgressOwner => Symbol('sign-in');
  const report = (progress: BrowserSignInProgress, by: SignInProgressOwner): void => {
    const held = byProvider.get(progress.provider);
    if (held && held.owner !== by && held.progress.phase !== 'done') return;
    byProvider.set(progress.provider, { progress, owner: by });
    deps.send(current());
  };
  return {
    begin() {
      const id = ++nextAttemptId;
      const controller = new AbortController();
      cancellable.set(id, controller);
      return { id, signal: controller.signal, finish: () => void cancellable.delete(id) };
    },
    cancel(id) {
      const controller = cancellable.get(id);
      if (!controller) return false;
      cancellable.delete(id);
      controller.abort();
      return true;
    },
    current,
    owner,
    report,
    reporter(base) {
      const mine = owner();
      return (phase, result) =>
        report(
          {
            ...base,
            phase,
            results:
              phase === 'done' ? [result ?? { accountKey: base.accountKey, label: null, outcome: 'failed' }] : null,
          },
          mine,
        );
    },
    clear(provider) {
      if (byProvider.delete(provider)) deps.send(current());
    },
  };
}
