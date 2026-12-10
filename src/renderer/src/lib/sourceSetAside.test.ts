import { describe, expect, it } from 'vitest';
import { setAsideRows } from './sourceSetAside';

describe('setAsideRows', () => {
  it('gives each set-aside item its plain reason and never the code', () => {
    const rows = setAsideRows([
      { kind: 'thread', reasonCode: 'outlook-mail-conversation-unavailable', firstFailedAt: 1, nextTryAt: 2 },
      { kind: 'message', reasonCode: 'no-such-code', firstFailedAt: 3, nextTryAt: null },
    ]);
    expect(rows).toEqual([
      { kind: 'thread', reason: 'Outlook could not give 1 conversation', firstFailedAt: 1, nextTryAt: 2 },
      { kind: 'message', reason: 'something went wrong', firstFailedAt: 3, nextTryAt: null },
    ]);
  });
});
