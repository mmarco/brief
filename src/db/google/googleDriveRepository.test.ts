import { describe, expect, it } from 'vitest';
import { sourceAcceptanceSuite } from '../../index/testing/sourceAcceptance';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { googleDriveRepository } from './googleDriveRepository';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import { getSourceRecord } from '../source/sourceRecords';
import type { SourcePayload, SourcePayloads } from '../../source/contract';

sourceAcceptanceSuite({
  source: 'google-drive',
  repository: () => googleDriveRepository,
  payload: (key) => fixturePayload(key, 'google-drive'),
  nativeKey: (key) => key,
  snapshotSupported: false,
});

describe('Drive metadata authority', () => {
  it('rejects snapshots as deletion evidence', () => {
    expect(() => googleDriveRepository.validateScope({ kind: 'account' })).toThrow('unsupported-google-drive-snapshot');
  });
});

// complete-uat-ws05-search-drive D6 (REV-18): read text stays current only while Drive reports the version it was read
// from; a newer version drops it from the current record, and the version that held it keeps it for citations.
describe('read text and the provider version', () => {
  const NOW = 1_800_000_000_000;
  const open = () => createRetentionFixture('google-drive', { now: () => NOW });
  const meta = (h: RetentionFixture, revision: string, over: Record<string, unknown> = {}): SourcePayload =>
    ({
      ...h.payload('f'),
      providerRevision: revision,
      body: '',
      bodyStatus: 'not-downloaded',
      ...over,
    }) as SourcePayload;
  const withRead = (h: RetentionFixture, revision: string): SourcePayload =>
    ({
      ...meta(h, revision),
      body: 'The zephyr review is on Friday.',
      bodyStatus: 'ok',
      readProviderRevision: revision,
      readAt: NOW,
    }) as SourcePayload;
  const stored = (h: RetentionFixture) => {
    const record = getSourceRecord(h.db, h.recordId('f'))!;
    return googleDriveRepository.readStored(h.db, record)!.payload as SourcePayloads['google-drive'];
  };
  const versionsHolding = (h: RetentionFixture, word: string) =>
    h.db
      .prepare('SELECT count(*) FROM source_record_versions WHERE record_id=? AND value_json LIKE ?')
      .pluck()
      .get(h.recordId('f'), `%${word}%`) as number;

  it('same provider revision keeps read text', () => {
    const h = open();
    try {
      h.deliver('f', 'plan');
      h.send([{ type: 'upsert', payload: withRead(h, '7') }]);
      const versions = h.versionCount(h.recordId('f'));
      h.send([{ type: 'upsert', payload: meta(h, '7') }]);
      expect(stored(h)).toMatchObject({
        body: 'The zephyr review is on Friday.',
        bodyStatus: 'ok',
        readProviderRevision: '7',
      });
      expect(h.versionCount(h.recordId('f'))).toBe(versions);
    } finally {
      h.close();
    }
  });

  it('new provider revision drops text to not-downloaded and captures a version, old version keeps text', () => {
    const h = open();
    try {
      h.deliver('f', 'plan');
      h.send([{ type: 'upsert', payload: withRead(h, '7') }]);
      const versions = h.versionCount(h.recordId('f'));
      h.send([{ type: 'upsert', payload: meta(h, '8') }]);
      expect(stored(h)).toMatchObject({ body: '', bodyStatus: 'not-downloaded' });
      expect(stored(h).readProviderRevision).toBeUndefined();
      expect(h.versionCount(h.recordId('f'))).toBe(versions + 1);
      expect(versionsHolding(h, 'zephyr review')).toBeGreaterThanOrEqual(1);
    } finally {
      h.close();
    }
  });

  it('rename drops text', () => {
    const h = open();
    try {
      h.deliver('f', 'plan');
      h.send([{ type: 'upsert', payload: withRead(h, '7') }]);
      h.send([{ type: 'upsert', payload: meta(h, '8', { title: 'Renamed plan' }) }]);
      expect(stored(h)).toMatchObject({ title: 'Renamed plan', body: '', bodyStatus: 'not-downloaded' });
    } finally {
      h.close();
    }
  });
});
