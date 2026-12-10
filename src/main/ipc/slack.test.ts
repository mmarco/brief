/**
 * Slack's IPC (add-slack-source): through the real registry. The picker, the selection and the import window refuse a
 * malformed argument before main sees it.
 */
import { describe, expect, it, vi } from 'vitest';
import { IpcArgumentError } from './registry';
import { createSlackIpc } from './slack';
import { registered } from './testing/registered';

function setup() {
  const ops = {
    picker: vi.fn(),
    refreshPicker: vi.fn(),
    setSelection: vi.fn(),
    setWindow: vi.fn(),
    freeFiles: vi.fn(),
  };
  return { ops, invoke: registered(createSlackIpc(ops)) };
}

describe('Slack IPC', () => {
  it('refuses malformed picker selections and windows before main sees them', () => {
    const { ops, invoke } = setup();
    expect(() => invoke('setSlackSelection', 'a', [{ conversationId: 'C1;DROP', selected: true }])).toThrow(
      IpcArgumentError,
    );
    expect(() => invoke('setSlackSelection', 'a', [{ conversationId: 'C123', selected: true, token: 'x' }])).toThrow(
      IpcArgumentError,
    );
    expect(() => invoke('setSlackWindow', 'a', 17)).toThrow(IpcArgumentError);
    expect(() => invoke('getSlackPicker')).toThrow(IpcArgumentError);
    expect(() => invoke('refreshSlackPicker', 'a', 'everything')).toThrow(IpcArgumentError);
    for (const op of Object.values(ops)) expect(op).not.toHaveBeenCalled();
  });
});
