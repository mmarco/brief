import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { ImsgProcessError, ImsgRpcError, ImsgTimeoutError } from './imsg-client';
import { classifySendFailure, ImessageAutomationDeniedError, ImessageSendClient } from './send-client';

/**
 * What the pinned imsg v0.8.1 answers a `send` with when macOS refuses its Apple event to Messages: the in-process
 * NSAppleScript -1743 falls back to `/usr/bin/osascript`, whose refused run exits 1 with `<range>: execution error:
 * <message> (-1743)` on stderr, wrapped as `AppleScript failed: …` in a JSON-RPC internal error's `data`
 * (docs/sources/imessage.md, "Automation denial").
 */
const DENIED_DATA =
  'AppleScript failed: 18:68: execution error: Not authorized to send Apple events to Messages. (-1743)';
const denial = () => new ImsgRpcError(-32603, 'Internal error', DENIED_DATA);
const textPart = {
  kind: 'text' as const,
  target: { kind: 'direct' as const, address: '+14155550100' },
  service: 'imessage' as const,
  text: 'hello',
};

describe('ImessageSendClient', () => {
  it('sends one text part to an explicit direct destination', async () => {
    const request = vi.fn(async () => ({ ok: true, id: 42, guid: 'native-guid' }));
    const client = new ImessageSendClient({ request, kill: vi.fn(async () => {}) });
    await expect(
      client.sendPart({
        kind: 'text',
        target: { kind: 'direct', address: '+14155550100' },
        service: 'sms',
        text: 'hello',
      }),
    ).resolves.toEqual({ accepted: true, nativeRowId: 42, nativeGuid: 'native-guid' });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('send', {
      to: '+14155550100',
      text: 'hello',
      service: 'sms',
      transport: 'applescript',
    });
  });

  it('sends a file-only part to an existing chat with no fabricated identity', async () => {
    const request = vi.fn(async () => ({ ok: true }));
    const client = new ImessageSendClient({ request, kill: vi.fn(async () => {}) });
    await expect(
      client.sendPart({
        kind: 'file',
        target: { kind: 'conversation', guid: 'iMessage;-;chat1' },
        service: 'imessage',
        filePath: '/owned/file',
      }),
    ).resolves.toEqual({ accepted: true, nativeRowId: null, nativeGuid: null });
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith('send', {
      chat_guid: 'iMessage;-;chat1',
      file: '/owned/file',
      service: 'imessage',
      transport: 'applescript',
    });
  });

  it('rejects malformed parts before handing a request to imsg', async () => {
    const request = vi.fn(async () => ({ ok: true }));
    const client = new ImessageSendClient({ request, kill: vi.fn(async () => {}) });
    await expect(
      client.sendPart({ kind: 'text', target: { kind: 'direct', address: '' }, service: 'imessage', text: 'x' }),
    ).rejects.toThrow('imessage-send-invalid-part');
    expect(request).not.toHaveBeenCalled();
  });

  it('rejects a malformed acknowledgement after one request', async () => {
    const request = vi.fn(async () => ({ ok: 'yes' }));
    const client = new ImessageSendClient({ request, kill: vi.fn(async () => {}) });
    await expect(
      client.sendPart({
        kind: 'text',
        target: { kind: 'direct', address: 'person@example.com' },
        service: 'imessage',
        text: 'x',
      }),
    ).rejects.toThrow('imessage-send-invalid-acknowledgement');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('-1743 output classifies as automation-denied', async () => {
    expect(classifySendFailure(denial())).toBe('automation-denied');
    // The number, not the system's (localizable) wording, is the proof; osascript's range prefix may differ.
    expect(
      classifySendFailure(
        new ImsgRpcError(
          -32603,
          'Internal error',
          'AppleScript failed: 0:412: execution error: Keine Berechtigung, Apple-Events an „Nachrichten“ zu senden. (-1743)',
        ),
      ),
    ).toBe('automation-denied');

    const request = vi.fn(async () => {
      throw denial();
    });
    const client = new ImessageSendClient({ request, kill: vi.fn(async () => {}) });
    const refused = client.sendPart(textPart);
    await expect(refused).rejects.toBeInstanceOf(ImessageAutomationDeniedError);
    await expect(refused).rejects.toThrow(/^imessage-automation-denied$/);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('other helper errors stay unknown', async () => {
    const others: unknown[] = [
      // Another AppleScript failure from the same path.
      new ImsgRpcError(
        -32603,
        'Internal error',
        'AppleScript failed: 18:45: execution error: Can’t get buddy id "x". (-1728)',
      ),
      // Denial-shaped wording without the -1743 number stays uncertain.
      new ImsgRpcError(
        -32603,
        'Internal error',
        'AppleScript failed: Not authorized to send Apple events to Messages.',
      ),
      new ImsgRpcError(
        -32603,
        'Internal error',
        'AppleScript failed: Not authorized to send Apple events to Messages. (-1744)',
      ),
      // -1743 that is not osascript's final error number.
      new ImsgRpcError(
        -32603,
        'Internal error',
        'AppleScript failed: 1:2: execution error: Can’t get "(-1743)". (-1728)',
      ),
      new ImsgRpcError(
        -32603,
        'Internal error',
        'AppleScript failed: 18:68: execution error: Not authorized to send Apple events to Messages. (-1743)\nmore',
      ),
      new ImsgRpcError(
        -32603,
        'Internal error',
        `AppleScript failed: ${'x'.repeat(5000)} execution error: no. (-1743)`,
      ),
      // The right text under the wrong envelope.
      new ImsgRpcError(-32602, 'Invalid params', DENIED_DATA),
      new ImsgRpcError(-32603, 'Internal error', DENIED_DATA.replace('AppleScript failed: ', '')),
      new ImsgRpcError(-32603, 'Internal error', undefined),
      new ImsgRpcError(-32603, 'Internal error', { message: DENIED_DATA }),
      // The provisional stub shape (code -1743, no data) is not what imsg sends.
      new ImsgRpcError(-1743, 'fixture: Messages automation denied', undefined),
      new ImsgRpcError(-32001, 'fixture pre-dispatch failure', undefined),
      new ImsgTimeoutError('send', 60_000),
      new ImsgProcessError('imsg exited before replying', 1),
      new Error(DENIED_DATA),
      DENIED_DATA,
      { code: -32603, data: DENIED_DATA },
      undefined,
    ];
    for (const failure of others) expect(classifySendFailure(failure)).toBe('unknown');

    for (const failure of others.slice(0, 3)) {
      const request = vi.fn(async () => {
        throw failure;
      });
      const client = new ImessageSendClient({ request, kill: vi.fn(async () => {}) });
      const error = await client.sendPart(textPart).catch((caught: unknown) => caught);
      expect(error).toBe(failure);
      expect(error).not.toBeInstanceOf(ImessageAutomationDeniedError);
    }
  });

  it('keeps helper error data out of messages and inspection', () => {
    const error = denial();
    expect(error.message).toBe('imsg error -32603: Internal error');
    expect(inspect(error)).not.toContain('Not authorized');
    expect(JSON.stringify(error)).not.toContain('Not authorized');
    expect(new ImessageAutomationDeniedError().message).toBe('imessage-automation-denied');
  });
});
