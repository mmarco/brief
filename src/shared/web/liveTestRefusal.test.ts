import { describe, expect, it } from 'vitest';
import { LIVE_TEST_REFUSALS, liveTestRefusalIn, liveTestRefusalText } from './liveTestRefusal';

describe('live test guard refusals (add-personal-test-profiles task 7.4)', () => {
  it('finds the code at the end of an error that crossed the IPC boundary', () => {
    for (const code of LIVE_TEST_REFUSALS) {
      expect(liveTestRefusalIn(new Error(`Error invoking remote method 'x': Error: ${code}`))).toBe(code);
      expect(liveTestRefusalIn(new Error(code))).toBe(code);
      expect(liveTestRefusalIn(code)).toBe(code);
    }
  });

  it('finds no code in another error', () => {
    for (const cause of [new Error('whatsapp-send-stale'), new Error('live-test-unknown'), null, 42, {}])
      expect(liveTestRefusalIn(cause)).toBeNull();
  });

  it('names the guard and the reason, and says that the text stays', () => {
    for (const code of LIVE_TEST_REFUSALS) {
      expect(liveTestRefusalText(code)).toMatch(/^The live test guard refused this send: .+\. Your text stays/);
    }
  });
});
