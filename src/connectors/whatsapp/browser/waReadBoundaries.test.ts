import { afterEach, describe, expect, it } from 'vitest';
import { readWaJs } from './waRead';

const jid = '15550002222@c.us';
const own = '15550001234';

function chat(unreadCount: unknown, complete = true) {
  const message = { id: { id: 'A1234', remote: jid, fromMe: false, _serialized: `false_${jid}_A1234` }, t: 100 };
  return {
    id: jid,
    t: 100,
    unreadCount,
    lastReceivedKey: message.id,
    msgs: { getModelsArray: () => [message], msgLoadState: { noEarlierMsgs: complete } },
  };
}

afterEach(() => {
  delete (globalThis as { WPP?: unknown }).WPP;
});

describe('WhatsApp list read boundary', () => {
  it.each([0, 2, -1, undefined])('preserves count %s without opening a chat', async (count) => {
    const row = chat(count, false);
    const opened = { count: 0 };
    (globalThis as { WPP?: unknown }).WPP = {
      conn: { getMyUserWid: () => ({ user: own }), getMyUserLid: () => `${own}@lid` },
      whatsapp: { ChatStore: { getModelsArray: () => [row] } },
      chat: {
        open: () => {
          opened.count++;
        },
      },
    };
    const result = (await readWaJs({ mode: 'list', own, limit: 10 })) as Array<{
      unreadCount: number | null;
      readBoundary: string | null;
      coveredIncomingIds: string[];
    }>;
    expect(result[0]?.unreadCount).toBe(count ?? null);
    expect(result[0]?.readBoundary).toBe(count === 0 ? 'A1234' : null);
    expect(result[0]?.coveredIncomingIds).toEqual(count === 0 ? ['A1234'] : []);
    expect(opened.count).toBe(0);
  });
});
