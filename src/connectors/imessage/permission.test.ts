import { describe, it, expect } from 'vitest';
import { probeImessageAccess, defaultChatDbPath } from './permission.js';

describe('probeImessageAccess', () => {
  it('returns messages-not-set-up when file does not exist', () => {
    const state = probeImessageAccess({
      chatDbPath: '/nonexistent/chat.db',
      probeExists: () => false,
      probeOpenable: () => true,
    });
    expect(state).toBe('messages-not-set-up');
  });

  it('returns granted when file exists and is openable', () => {
    const state = probeImessageAccess({
      chatDbPath: '/fake/chat.db',
      probeExists: () => true,
      probeOpenable: () => true,
    });
    expect(state).toBe('granted');
  });

  it('returns permission-denied when file exists but EPERM on open', () => {
    const state = probeImessageAccess({
      chatDbPath: '/fake/chat.db',
      probeExists: () => true,
      probeOpenable: () => false,
    });
    expect(state).toBe('permission-denied');
  });
});

describe('defaultChatDbPath', () => {
  it('builds the canonical macOS path', () => {
    expect(defaultChatDbPath('/Users/alice')).toBe('/Users/alice/Library/Messages/chat.db');
  });
});
