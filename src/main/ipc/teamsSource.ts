import type { TeamsSourceRuntime } from '../sources/microsoft/teamsSource';
import type { DomainHandlers } from './registry';
import { signInRequestContext } from '../browser-session/signInProgress';

export function createTeamsSourceIpc(runtime: Pick<TeamsSourceRuntime, 'states' | 'connect' | 'pause' | 'disconnect'>) {
  return {
    getTeamsSourceStates: (_event: unknown) => runtime.states(),
    connectTeamsSource: (_event, accountKey, requestId) =>
      signInRequestContext.run(requestId, () => runtime.connect(accountKey)),
    pauseTeamsSource: (_event: unknown, accountKey: string) => runtime.pause(accountKey),
    disconnectTeamsSource: (_event: unknown, accountKey: string, retention: 'keep' | 'delete') =>
      runtime.disconnect(accountKey, retention),
  } satisfies DomainHandlers;
}
