import { describe, expect, it } from 'vitest';
import { initialRoute } from './setup.js';
import type { SetupState } from '../shared/web/types.js';

const setup = (status: SetupState['status'], startedFrom: SetupState['startedFrom'] = 'first-run'): SetupState => ({
  status,
  checked: [],
  importWindow: null,
  updatedAt: 1,
  startedFrom,
});
const none = { enabledOrRetained: false };
const some = { enabledOrRetained: true };

// Value: protects=a new Mac opens Setup while an upgraded profile and a finished or skipped Setup open as before (first-run-setup "Setup opens on a new profile and stays reachable"); fails_when=boot ignores the recorded choice or the accounts; why_new=self-contained-mac-install 6.1; seam=main's first-route decision
describe('initialRoute', () => {
  it('opens Setup on a profile that never recorded Setup and has no enabled or retained account', () => {
    expect(initialRoute({ setup: null }, none, 'darwin')).toBe('/setup');
  });

  it('opens the Inbox on an upgraded profile with an account, even with no Setup recorded', () => {
    expect(initialRoute({ setup: null }, some, 'darwin')).toBe('/inbox');
  });

  it('opens the Inbox once Setup was finished or skipped', () => {
    for (const accounts of [none, some]) {
      expect(initialRoute({ setup: setup('finished') }, accounts, 'darwin')).toBe('/inbox');
      expect(initialRoute({ setup: setup('skipped') }, accounts, 'darwin')).toBe('/inbox');
    }
  });

  it('reopens a Setup in progress, including after its first connects', () => {
    expect(initialRoute({ setup: setup('pending') }, none, 'darwin')).toBe('/setup');
    expect(initialRoute({ setup: setup('pending') }, some, 'darwin')).toBe('/setup');
  });

  // Value: protects=first-run-setup "Upgraded profile … Inbox opens as before"; fails_when=a Setup the person opened from
  // Settings › Run setup on an upgraded profile reopens on every launch; seam=main's first-route decision
  it('a pending Setup started from Settings opens as usual: the Inbox when accounts exist', () => {
    expect(initialRoute({ setup: setup('pending', 'settings') }, some, 'darwin')).toBe('/inbox');
    expect(initialRoute({ setup: setup('pending', 'settings') }, none, 'darwin')).toBe('/setup');
    expect(initialRoute({ setup: setup('pending', 'first-run') }, some, 'darwin')).toBe('/setup');
  });

  it('always opens the Inbox on Windows', () => {
    expect(initialRoute({ setup: null }, none, 'win32')).toBe('/inbox');
    expect(initialRoute({ setup: setup('pending') }, none, 'win32')).toBe('/inbox');
  });
});
