import { describe, expect, it } from 'vitest';
import { REQUESTS } from '../../shared/web/ipc/contract';
import { BACKGROUND_READ_REQUEST_NAMES } from '../../shared/web/ipc/channels';
import { READS } from '../workers/reader-protocol';

describe('WhatsApp send IPC declaration', () => {
  const requests = REQUESTS as Record<
    string,
    { execution: string; args: { safeParse(value: unknown): { success: boolean } } }
  >;

  it('declares recipient Continue and send actions as effects with strict arguments', () => {
    const start = requests.whatsappStartDraft;
    const send = requests.whatsappSendAction;
    expect(start?.execution).toBe('effect');
    expect(send?.execution).toBe('effect');
    expect(
      start?.args.safeParse([
        {
          mode: 'phone',
          accountId: 'account',
          phone: '+14155550102',
          selectedIdentity: '+14155550102',
        },
      ]).success,
    ).toBe(true);
    expect(
      start?.args.safeParse([
        {
          mode: 'phone',
          accountId: 'account',
          phone: '+14155550102',
          selectedIdentity: '+14155550102',
          path: '/private/session.db',
        },
      ]).success,
    ).toBe(false);
    expect(send?.args.safeParse([{ action: 'check', operationId: 'operation', rawBytes: [1, 2, 3] }]).success).toBe(
      false,
    );
  });

  it('routes private status reads through the actual readonly catalog and background allowlist', () => {
    for (const [name, read] of [
      ['whatsappBatch', 'getWhatsappBatch'],
      ['whatsappBatches', 'listWhatsappBatches'],
    ] as const) {
      expect(REQUESTS[name].execution).toBe('reader');
      expect(read in READS).toBe(true);
      expect(BACKGROUND_READ_REQUEST_NAMES.includes(name)).toBe(true);
    }
    expect(BACKGROUND_READ_REQUEST_NAMES.includes('whatsappSendAction' as never)).toBe(false);
  });
});
