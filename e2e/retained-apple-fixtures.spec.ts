import { test, expect } from '@playwright/test';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { createTestProfile, holdTestProfile } from './helpers/profileOwnership';
import { seedRetainedAppleFixtures, appendRetainedMessageFixture } from './helpers/retainedAppleFixtures';

test('offline retained Apple fixtures require an owned profile and never reseed held state', async () => {
  const foreign = mkdtempSync(join(tmpdir(), 'brief-unowned-seed-'));
  const profile = createTestProfile();
  try {
    await expect(seedRetainedAppleFixtures(foreign, { imessage: true, contacts: true })).rejects.toThrow();
    expect(readdirSync(foreign)).toEqual([]);
    await seedRetainedAppleFixtures(profile.profileDir, { imessage: true, contacts: true, appleMail: true });
    const db = new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT count(*) FROM imessage_messages').pluck().get()).toBeGreaterThan(40);
      expect(db.prepare("SELECT count(*) FROM imessage_attachment_copies WHERE state='copied'").pluck().get()).toBe(2);
      expect(
        db.prepare("SELECT count(*) FROM source_records WHERE kind='apple-contacts' AND state='live'").pluck().get(),
      ).toBe(5);
      expect(
        db.prepare("SELECT count(*) FROM source_records WHERE kind='apple-mail' AND state='live'").pluck().get(),
      ).toBe(3);
      expect(db.prepare('SELECT count(*) FROM source_connections WHERE enabled=1').pluck().get()).toBe(0);
    } finally {
      db.close();
    }
    await expect(seedRetainedAppleFixtures(profile.profileDir, { imessage: true })).rejects.toThrow(
      'retained-fixture-already-seeded',
    );
  } finally {
    profile.cleanup();
    rmSync(foreign, { recursive: true, force: true });
  }
});

test('later retained fixture arrival preserves held identities and leaves Apple acquisition disabled', async () => {
  const profile = createTestProfile();
  const now = Math.floor(Date.now() / 86400000) * 86400000;
  try {
    await expect(appendRetainedMessageFixture(profile.profileDir, { now })).rejects.toThrow(
      'retained-fixture-requires-seeded-profile',
    );
    await seedRetainedAppleFixtures(profile.profileDir, { imessage: true, now });
    const read = () => new Database(join(profile.profileDir, 'brief.db'), { readonly: true });
    const before = read();
    const ids = before.prepare('SELECT record_id FROM imessage_messages ORDER BY record_id').pluck().all();
    before.close();
    // A closed Electron launch may leave this file behind; owned liveness is authoritative.
    writeFileSync(join(profile.profileDir, 'DevToolsActivePort'), '9222\n');
    const release = holdTestProfile(profile.profileDir);
    try {
      await expect(appendRetainedMessageFixture(profile.profileDir, { now })).rejects.toThrow(
        'Test profile still has an active app',
      );
    } finally {
      release();
    }
    await appendRetainedMessageFixture(profile.profileDir, { now });
    const after = read();
    try {
      expect(after.prepare("SELECT count(*) FROM imessage_messages WHERE guid='FX-LATE-0001'").pluck().get()).toBe(1);
      expect(
        after
          .prepare("SELECT record_id FROM imessage_messages WHERE guid<>'FX-LATE-0001' ORDER BY record_id")
          .pluck()
          .all(),
      ).toEqual(ids);
      expect(after.prepare('SELECT count(*) FROM source_connections WHERE enabled=1').pluck().get()).toBe(0);
    } finally {
      after.close();
    }
  } finally {
    profile.cleanup();
  }
});
