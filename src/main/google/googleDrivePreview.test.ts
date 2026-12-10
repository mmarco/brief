import { describe, it, expect, vi } from 'vitest';
import { open } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { createDrivePreview } from './googleDrivePreview';
import type { GoogleDriveLiveClient } from '../../connectors/google-drive/live-client';

describe('ephemeral Drive preview', () => {
  // Value: protects=failed Slides preview falls back to a temporary provider thumbnail; fails_when=a Slides API error prevents a usable thumbnail from appearing; why_new=existing preview test covers a direct thumbnail but no provider fallback; seam=none
  it('falls back to the provider thumbnail when the first slide cannot load', async () => {
    const db = open(':memory:');
    try {
      const record = seedRecord(db, 'google-drive', 'deck');
      setSourceEnabled(db, record.account_id, true);
      db.prepare('UPDATE google_drive_files SET mime_type=? WHERE record_id=?').run(
        'application/vnd.google-apps.presentation',
        record.id,
      );
      const firstSlideImage = vi.fn(async () => {
        throw new Error('Slides API disabled');
      });
      const thumbnail = vi.fn(async () => ({ bytes: Uint8Array.of(1, 2), mimeType: 'image/png' as const }));
      const store = createDrivePreview({
        db: () => db,
        client: () => ({ firstSlideImage, thumbnail }) as unknown as GoogleDriveLiveClient,
      });
      const owner = { window: 1, frame: '1:2' };
      const preview = await store.prepare(owner, record.id, () => true);
      expect(firstSlideImage).toHaveBeenCalledWith('deck');
      expect(thumbnail).toHaveBeenCalledWith('deck');
      expect(preview).toMatchObject({ kind: 'image', label: 'First slide preview · may not show the full deck' });
      if (preview.kind === 'image') expect(store.resource(preview.url)?.bytes).toEqual(Uint8Array.of(1, 2));
    } finally {
      db.close();
    }
  });
  it('serves only the owning view and expires or disconnects without a disk copy', async () => {
    const db = open(':memory:');
    try {
      const record = seedRecord(db, 'google-drive', 'file');
      setSourceEnabled(db, record.account_id, true);
      let time = 1000;
      const store = createDrivePreview({
        db: () => db,
        now: () => time,
        client: () =>
          ({
            thumbnail: async () => ({ bytes: Uint8Array.of(1, 2, 3), mimeType: 'image/png' }),
          }) as unknown as GoogleDriveLiveClient,
      });
      const owner = { window: 1, frame: '1:2' },
        other = { window: 2, frame: '1:2' };
      const preview = await store.prepare(owner, record.id, () => true);
      expect(preview.kind).toBe('image');
      if (preview.kind !== 'image') return;
      expect(store.allowed(owner, preview.url)).toBe(true);
      expect(store.allowed(other, preview.url)).toBe(false);
      expect(store.resource(preview.url)?.bytes).toEqual(Uint8Array.of(1, 2, 3));
      store.release(owner, preview.grantId);
      expect(store.resource(preview.url)).toBeNull();
      const reopened = await store.prepare(owner, record.id, () => true);
      expect(reopened.kind).toBe('image');
      if (reopened.kind !== 'image') return;
      time += 60_001;
      expect(store.allowed(owner, reopened.url)).toBe(false);
      const next = await store.prepare(owner, record.id, () => true);
      expect(next.kind).toBe('image');
      if (next.kind !== 'image') return;
      store.deleteAccount(record.account_id);
      expect(store.resource(next.url)).toBeNull();
    } finally {
      db.close();
    }
  });
});
