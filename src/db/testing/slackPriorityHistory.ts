/** Fictional conversations used only by the priority history reader tests. */
import { catalogEntry, party, slackHarness, slackMessage, type MessageSpec, type SlackHarness } from './slack';
import { slackMessageKey } from '../../source/contract';
import type { Db } from '../index';

export const BASE_SECOND = 1_800_000_000;
export const stamp = (seconds: number, micros = 0): string => `${seconds}.${String(micros).padStart(6, '0')}`;

export function prioritySlackFixture(db: Db): {
  h: SlackHarness;
  add: (ts: string, body: string, options?: Partial<Omit<MessageSpec, 'ts' | 'body'>>) => string;
} {
  const h = slackHarness(
    [
      catalogEntry('DPRINT', 'im'),
      catalogEntry('DOTHER', 'im'),
      catalogEntry('CRELEASE', 'channel'),
      catalogEntry('GTEAM', 'mpim'),
    ],
    db,
  );
  const add = (ts: string, body: string, options: Partial<Omit<MessageSpec, 'ts' | 'body'>> = {}): string => {
    const conversation = options.conversation ?? 'DPRINT';
    h.send([
      slackMessage({
        conversation,
        kind: options.kind ?? 'im',
        from: options.from ?? party('UANA', 'Ana'),
        ts,
        body,
        ...options,
      }),
    ]);
    return h.record(slackMessageKey(conversation, ts)).id;
  };
  return { h, add };
}
