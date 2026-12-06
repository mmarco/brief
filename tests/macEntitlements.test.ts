/**
 * The packaged Mac app's entitlements and bundle layout (self-contained-mac-install D1, task 2.1). Under the hardened
 * runtime, an app without the personal-information entitlements is denied Calendars and Contacts before macOS ever
 * prompts, so the file and its wiring are pinned here rather than left to electron-builder's defaults.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const PLIST = 'build/entitlements.mac.plist';
const config = parse(readFileSync('electron-builder.yml', 'utf8'));

/** The keys the plist sets to `<true/>`. */
function trueKeys(xml: string): string[] {
  return [...xml.matchAll(/<key>([^<]+)<\/key>\s*<true\s*\/>/g)].map((m) => m[1] ?? '');
}

describe('the Mac entitlements', () => {
  it("declares electron-builder's three defaults plus Calendars and Contacts", () => {
    expect(trueKeys(readFileSync(PLIST, 'utf8')).sort()).toEqual([
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
      'com.apple.security.personal-information.addressbook',
      'com.apple.security.personal-information.calendars',
    ]);
  });

  it('applies the file to the app and, inherited, to its helpers', () => {
    expect(config.mac.hardenedRuntime).toBe(true);
    expect(config.mac.entitlements).toBe(PLIST);
    expect(config.mac.entitlementsInherit).toBe(PLIST);
  });

  it('no longer carries the shortcut note the file replaces', () => {
    expect(readFileSync('electron-builder.yml', 'utf8')).not.toContain('gstack-shortcut(dec-39ee7f18)');
  });
});

describe('the Mac package', () => {
  it('is an Apple Silicon DMG', () => {
    expect(config.mac.target).toEqual([{ target: 'dmg', arch: ['arm64'] }]);
  });

  it.each(['ollama', 'llama-prism'])('carries the pinned %s runtime without its install manifest', (name) => {
    const entry = (config.mac.extraResources as { from: string; to: string; filter: string[] }[]).find(
      (r) => r.to === name,
    );
    expect(entry).toEqual({ from: `resources/${name}`, to: name, filter: ['**/*', '!.installed.json'] });
  });
});
