// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { upgradeNoteText } from './SourceVersionUpgradeNote.js';

describe('the upgrade progress note (section 9)', () => {
  it('discloses incomplete conversion, then skipped items, and says nothing once a clean upgrade finished', () => {
    expect(upgradeNoteText({ complete: false, phase: 'context-items', examined: 1200, skipped: 0 })).toContain(
      'still updating saved Ask sources',
    );
    expect(upgradeNoteText({ complete: true, phase: null, examined: 10, skipped: 2 })).toContain(
      '2 saved items could not be updated',
    );
    expect(upgradeNoteText({ complete: true, phase: null, examined: 10, skipped: 0 })).toBeNull();
  });
});
