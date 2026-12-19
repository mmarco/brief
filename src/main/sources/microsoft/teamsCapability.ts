import type { TeamsAction } from '../../../shared/web/teamsActions';
import type { TeamsPermissions } from '../../../shared/web/teamsView';
import type { performTeamsAction, TeamsActionPort } from './teamsActions';
import type { TeamsMediaPort } from './teamsMedia';

type NativePort = Omit<TeamsActionPort, 'journal'>;
type Outcome = Awaited<ReturnType<typeof performTeamsAction>>;

/**
 * What main can do in Teams for the Teams IPC handlers. It lives with the Teams source, not with the IPC handlers, so
 * the dev fixtures can name it without importing the IPC layer.
 */
export interface TeamsActionCapability {
  withPort?: (
    account: string,
    action: TeamsAction,
    current: () => boolean,
    run: (port: NativePort) => Promise<Outcome>,
    attempt: string,
  ) => Promise<Outcome>;
  media?: TeamsMediaPort;
  recipients?: (account: string) => readonly { id: string; name: string }[];
  /** Held grants only. Opening a conversation cannot acquire a provider page. */
  permissions?: (
    accountKey: string,
    conversation: string,
    root: string | null,
    messages?: ReadonlyArray<{ id: string; revision?: number }>,
  ) => TeamsPermissions | undefined;
  /** Main authorizes this explicit user request before inspection. */
  authorize: (accountKey: string, action: TeamsAction) => boolean | Promise<boolean>;
  /** No port exists until receipt-safe native controls have been validated. */
  port?: (accountKey: string) => NativePort | null;
}
