import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installDevFixtures, type DevFixtures } from '../../devFixturePort.js';

let userData = '';
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getAppPath: () => userData },
  safeStorage: {},
  shell: {},
}));

const { gogHomeDir } = await import('./group.js');

/** Only the switch gogHomeDir reads; the rest of the port is never called here. */
const gmailFixture = (mode: string | undefined): DevFixtures => ({ gmailMode: () => mode }) as unknown as DevFixtures;

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'brief-gog-home-'));
});
afterEach(() => {
  installDevFixtures(null);
  rmSync(userData, { recursive: true, force: true });
});

describe('gogHomeDir and the gog stub knobs (add-gmail-compose)', () => {
  it('allows the stub drafts commands only under BRIEF_GMAIL_FIXTURE', () => {
    installDevFixtures(gmailFixture('1'));
    const home = gogHomeDir();
    expect(readFileSync(join(home, 'knobs.sh'), 'utf8')).toBe('GOG_STUB_ALLOW_WRITES=1\n');
    gogHomeDir();
    expect(readFileSync(join(home, 'knobs.sh'), 'utf8')).toBe('GOG_STUB_ALLOW_WRITES=1\n');
  });

  it('keeps knobs already there and adds the line once', () => {
    installDevFixtures(gmailFixture('1'));
    const home = join(userData, 'gog-home');
    gogHomeDir();
    writeFileSync(join(home, 'knobs.sh'), 'GOG_STUB_FAIL=3\n');
    gogHomeDir();
    gogHomeDir();
    expect(readFileSync(join(home, 'knobs.sh'), 'utf8')).toBe('GOG_STUB_FAIL=3\nGOG_STUB_ALLOW_WRITES=1\n');
  });

  it('writes no knobs without the fixture', () => {
    installDevFixtures(null);
    expect(existsSync(join(gogHomeDir(), 'knobs.sh'))).toBe(false);
    installDevFixtures(gmailFixture(undefined));
    expect(existsSync(join(gogHomeDir(), 'knobs.sh'))).toBe(false);
  });
});
