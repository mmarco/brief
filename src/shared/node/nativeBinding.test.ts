/**
 * Where an Apple native binding loads from (self-contained-mac-install task
 * 2.2). A packaged Brief.app has no checkout and no symlinked binding package,
 * so main and the backfill worker load the `.node` electron-builder copies into
 * Contents/Resources. Brief-Dev.app (BRIEF_DEV_PROJECT_DIR) and stock Electron
 * keep the checkout's package.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { APPLE_NATIVE_BINDINGS, nativeBindingModule } from './nativeBinding';

const resourcesPath = '/Applications/Brief.app/Contents/Resources';
const contacts = APPLE_NATIVE_BINDINGS.contacts;

describe('nativeBindingModule', () => {
  it('loads the Resources copy when a packaged build ships it', () => {
    const exists = (p: string) => p === join(resourcesPath, 'apple-contacts', 'contacts.node');
    expect(nativeBindingModule(contacts, { env: {}, resourcesPath, exists })).toBe(
      join(resourcesPath, 'apple-contacts', 'contacts.node'),
    );
  });

  it('keeps the dev bundle on the checkout package even when a copy exists', () => {
    expect(
      nativeBindingModule(contacts, { env: { BRIEF_DEV_PROJECT_DIR: '/repo' }, resourcesPath, exists: () => true }),
    ).toBe('brief-apple-contacts-native');
  });

  it('falls back to the package for stock Electron, tests and plain Node', () => {
    expect(nativeBindingModule(contacts, { env: {}, resourcesPath, exists: () => false })).toBe(
      'brief-apple-contacts-native',
    );
    expect(nativeBindingModule(contacts, { env: {}, resourcesPath: undefined, exists: () => true })).toBe(
      'brief-apple-contacts-native',
    );
  });

  it('names exactly what electron-builder copies for each binding', () => {
    const config = parse(readFileSync('electron-builder.yml', 'utf8'));
    const entries = config.mac.extraResources as { from: string; to: string }[];
    for (const binding of Object.values(APPLE_NATIVE_BINDINGS)) {
      const entry = entries.find((r) => r.to === binding.resource);
      expect(entry?.from, binding.resource).toBe(binding.buildOutput);
    }
  });
});
