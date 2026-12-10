import { describe, expect, it } from 'vitest';
import { bootConnectorPlan } from './bootConnectors.js';

describe('bootConnectorPlan', () => {
  it('resumes iMessage only through an enabled iMessage account', () => {
    expect(bootConnectorPlan({ imessageEnabled: true })).toEqual(['imessage']);
    expect(bootConnectorPlan({ imessageEnabled: false })).toEqual([]);
  });

  it('plans no Apple source: the 4 Apple sources resume their iCloud accounts themselves (task 17.10)', () => {
    expect(bootConnectorPlan({ imessageEnabled: true })).not.toContain('apple-contacts');
  });

  it('plans nothing off macOS and does not read the facts there', () => {
    let read = false;
    const plan = bootConnectorPlan(() => {
      read = true;
      return { imessageEnabled: true };
    }, 'win32');
    expect(plan).toEqual([]);
    expect(read).toBe(false);
  });
});
