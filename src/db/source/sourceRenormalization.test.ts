/**
 * The stored-mail normalization sweep (native-email-rendering D10). A NORMALIZATION_VERSION change re-runs the
 * normalizer over what the profile already holds, without a source delivery: a changed body gets a new `normalized`
 * version and projection work; an unchanged one is only stamped; a saved Ask copy keeps the text it was sent; the walk
 * resumes from its cursor; Delete from Brief and an account in deletion get nothing written.
 */
import { afterEach, expect, it } from 'vitest';
import { createRetentionFixture, type RetentionFixture } from '../../index/testing/retainedSourceFixture';
import { normalizeContent, NORMALIZATION_VERSION } from '../../shared/node/contentNormalization';
import type { SourcePayload } from '../../source/contract';
import { getSourceRecord } from './sourceRecords';
import { getCurrentSourceVersion } from './sourceVersions';
import { beginSourceDisconnect } from './sourceRetention';
import { renormalizeStoredMailPage, sourceRenormalizationDone } from './sourceRenormalization';
import { RETRIEVAL_REPOSITORIES } from './sourceRetrieval';

let h: RetentionFixture | undefined;
afterEach(() => {
  h?.close();
  h = undefined;
});

const NOW = 1_800_000_000_000;
const PREHEADER = '<div style="display:none">Hidden preheader text</div>';

/** Version 1 kept hidden content: it is the current normalizer with hidden elements shown. */
const V1 = {
  version: 1,
  normalize: (payload: SourcePayload) =>
    normalizeContent(
      'body' in payload && typeof payload.body === 'string'
        ? ({ ...payload, body: payload.body.replace(/display:none/g, 'display:block') } as SourcePayload)
        : payload,
    ),
};
const fixture = (): RetentionFixture => createRetentionFixture('gmail', { now: () => NOW, normalization: V1 });

/** Delivers an HTML email as version 1 stored it. */
function deliverV1Html(fixture: RetentionFixture, key: string, visible: string, hidden: string | null): string {
  fixture.deliver(key, 'seed');
  const payload = {
    ...fixture.payload(key),
    body: `${hidden ?? ''}<p>${visible}</p>`,
    bodyFormat: 'html',
    bodyStatus: 'ok',
  } as SourcePayload;
  fixture.send([{ type: 'upsert', payload }]);
  return fixture.recordId(key);
}

const normalizedBody = (fixture: RetentionFixture, id: string): string =>
  (fixture.db.prepare('SELECT normalized_body b FROM gmail_messages WHERE record_id=?').get(id) as { b: string }).b;
const projections = (fixture: RetentionFixture, id: string): number =>
  (fixture.db.prepare('SELECT count(*) n FROM source_projection_work WHERE record_id=?').get(id) as { n: number }).n;
const sweep = (fixture: RetentionFixture, limit = 50) =>
  renormalizeStoredMailPage(fixture.db, RETRIEVAL_REPOSITORIES, limit, NOW);

it('is at normalization version 2', () => {
  expect(NORMALIZATION_VERSION).toBe(2);
});

it('rewrites a v1 Gmail row with a hidden preheader and stamps an unchanged row only', async () => {
  h = fixture();
  const changed = deliverV1Html(h, 'a', 'Visible body', PREHEADER);
  const unchanged = deliverV1Html(h, 'b', 'Plain body', null);
  await h.drainProjection();
  const before = getSourceRecord(h.db, changed)!;
  const versionsBefore = h.versionCount(changed);
  const plainBefore = getSourceRecord(h.db, unchanged)!;

  expect(sweep(h)).toMatchObject({ done: true, processed: 2, changed: 1 });

  const after = getSourceRecord(h.db, changed)!;
  expect(normalizedBody(h, changed)).not.toContain('Hidden preheader text');
  expect(normalizedBody(h, changed)).toContain('Visible body');
  expect(after).toMatchObject({ revision: before.revision + 1, normalization_version: 2 });
  expect(after.payload_hash).not.toBe(before.payload_hash);
  expect(h.versionCount(changed)).toBe(versionsBefore + 1);
  expect(projections(h, changed)).toBeGreaterThan(0);

  expect(getSourceRecord(h.db, unchanged)).toEqual({ ...plainBefore, normalization_version: 2 });
  expect(projections(h, unchanged)).toBe(0);
  expect(sourceRenormalizationDone(h.db)).toBe(true);
});

it('keeps the text of the version a saved Ask copy refers to', () => {
  h = fixture();
  const id = deliverV1Html(h, 'a', 'Visible body', PREHEADER);
  const old = getCurrentSourceVersion(h.db, id)!;
  const oldText = h.versionText(old);
  sweep(h);
  expect(h.versionText(old)).toBe(oldText);
  expect(getCurrentSourceVersion(h.db, id)!.versionId).not.toBe(old.versionId);
});

it('resumes from its cursor and finishes', () => {
  h = fixture();
  for (const key of ['a', 'b', 'c']) deliverV1Html(h, key, `Body ${key}`, PREHEADER);
  expect(sweep(h, 2)).toMatchObject({ done: false, processed: 2 });
  expect(sourceRenormalizationDone(h.db)).toBe(false);
  expect(sweep(h, 2)).toMatchObject({ done: true, processed: 1 });
  expect(sweep(h, 2)).toMatchObject({ done: true, processed: 0 });
});

it('writes nothing for a record deleted from Brief or an account in deletion', async () => {
  h = fixture();
  const purged = deliverV1Html(h, 'a', 'Purged body', PREHEADER);
  await h.purge(getCurrentSourceVersion(h.db, purged)!);
  const deleting = deliverV1Html(h, 'b', 'Deleting body', PREHEADER);
  beginSourceDisconnect(h.db, 'gmail', 'delete', h.accountId);
  const before = getSourceRecord(h.db, deleting)!;
  sweep(h);
  expect(getSourceRecord(h.db, deleting)).toEqual(before);
  expect(normalizedBody(h, deleting)).toContain('Hidden preheader text');
});
