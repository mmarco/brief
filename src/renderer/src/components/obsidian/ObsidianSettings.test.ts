import { describe, expect, it } from 'vitest';
import { obsidianVaultActions } from './ObsidianSettings';

describe('vault actions', () => {
  it('allows only the actions each state permits', () => {
    expect(obsidianVaultActions({ state: 'importing', count: 0 })).toEqual(['cancel', 'disconnect']);
    expect(obsidianVaultActions({ state: 'connected', count: 3 })).toEqual(['reimport', 'disconnect']);
    expect(obsidianVaultActions({ state: 'replaced', count: 3 })).toEqual(['reimport', 'disconnect']);
    expect(obsidianVaultActions({ state: 'disconnected-retained', count: 3 })).toEqual(['reimport', 'delete']);
    expect(obsidianVaultActions({ state: 'cleanup-pending', count: 3 })).toEqual([]);
  });
});
