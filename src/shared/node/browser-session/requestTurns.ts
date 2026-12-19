import { AsyncLocalStorage } from 'node:async_hooks';

// A page grant also owns the per-request permit. A lost worker releases both in main.
export type TurnKind = 'request' | 'maintenance';
export interface RequestTurns {
  begin(kind: TurnKind): Promise<void>;
  end(kind: TurnKind, retryMs?: number): void;
}
const current = new AsyncLocalStorage<RequestTurns | undefined>();
export const currentTurns = () => current.getStore();
export function withRequestTurns<T>(turns: RequestTurns | undefined, run: () => Promise<T>): Promise<T> {
  return current.run(turns, run);
}

export async function withTeamsMaintenance<T>(run: () => Promise<T>): Promise<T> {
  const turns = currentTurns();
  turns?.end('request');
  await turns?.begin('maintenance');
  try {
    return await run();
  } finally {
    turns?.end('maintenance');
  }
}
