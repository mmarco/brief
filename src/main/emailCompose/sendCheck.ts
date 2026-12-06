import type { ComposeStatus } from '../../shared/web/emailCompose';

/**
 * Whether a compose status is a send's outcome that asks for one acquisition check: an accepted or sent receipt, or
 * a lost send's Outcome unknown (complete-uat-ws08-compose-sending D11, BUG-016). The check is a read: it brings in
 * the Sent message the outcome is confirmed by, and it never dispatches.
 */
export const asksAcquisitionCheck = (event: ComposeStatus): boolean =>
  event.state === 'accepted' || event.state === 'sent' || (event.state === 'unknown' && event.operation === 'send');

/** Main's compose status emitter: every status goes to the windows, and a send's outcome asks for one check. */
export function composeStatusEmitter(deps: {
  send(event: ComposeStatus): void;
  requestCheck(composeId: string): void;
}): (event: ComposeStatus) => void {
  return (event) => {
    deps.send(event);
    if (asksAcquisitionCheck(event)) deps.requestCheck(event.composeId);
  };
}
