import { wacliFixtureOptions } from '../../../tests/fixtures/helper-spawn';
/**
 * The real WacliClient and store reader against both the spawned stub
 * (seeds/wacli-fixture/wacli-stub.sh) and the in-process fake: one corpus,
 * identical rows.
 */
import Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { WacliClient } from './wacli-client';
import { WacliStoreReader } from './store-reader';
import { fakeWacli } from './test-fixtures';
import { FIXTURE_JIDS, FIXTURE_NUMBERS, MEDIA_CHAT_JID, runWacliFixture } from './fixture-core.mjs';

const STUB = resolve('seeds/wacli-fixture/wacli-stub.sh');
const NOW = String(Date.UTC(2026, 8, 20));
const dirs: string[] = [];
const store = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'wa-fixture-'));
  dirs.push(d);
  return join(d, 'store');
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function linkAndSync(client: WacliClient): Promise<{ codes: string[]; rows: unknown[] }> {
  const codes: string[] = [];
  await client.pair({
    onEvent: (e) => {
      if (e.event === 'qr_code') codes.push(String(e.data?.code));
    },
  });
  expect(await client.status()).toEqual({
    authenticated: true,
    linkedJid: `${FIXTURE_NUMBERS.personal}@s.whatsapp.net`,
    phone: FIXTURE_NUMBERS.personal,
  });
  await client.syncOnce();
  const reader = WacliStoreReader.open(client.storeDir);
  try {
    return { codes, rows: reader.rowsAfter(0, 5000).map((r) => ({ ...r })) };
  } finally {
    reader.close();
  }
}

describe('the WhatsApp fixture', () => {
  it('the spawned stub and the in-process fake produce identical stores', async () => {
    const spawned = await linkAndSync(
      new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: STUB,
        storeDir: store(),
        fixtureEnv: { WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '10', ANTHROPIC_API_KEY: 'dropped' },
      }),
    );
    const fake = fakeWacli({ WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '10' });
    const inProcess = await linkAndSync(
      new WacliClient({ ...wacliFixtureOptions, binaryPath: 'unused', storeDir: store(), spawnFn: fake.spawnFn }),
    );
    expect(spawned.codes).toHaveLength(2);
    expect(inProcess.codes).toEqual(spawned.codes);
    expect(inProcess.rows).toEqual(spawned.rows);
    expect(spawned.rows.length).toBeGreaterThan(1200);
  }, 30_000);

  it('answers older history for Ana and never for the Family group chat', async () => {
    const fake = fakeWacli({ WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '1' });
    const client = new WacliClient({
      ...wacliFixtureOptions,
      binaryPath: 'x',
      storeDir: store(),
      spawnFn: fake.spawnFn,
    });
    await client.pair({});
    expect(await client.historyBackfill(FIXTURE_JIDS.ana, 5)).toMatchObject({
      stop: 'start-of-history',
      messagesAdded: 3,
    });
    expect(await client.historyBackfill(FIXTURE_JIDS.ana, 5)).toMatchObject({
      stop: 'no-older-messages',
      messagesAdded: 0,
    });
    await expect(client.historyBackfill(FIXTURE_JIDS.family, 5)).rejects.toMatchObject({
      code: 'whatsapp-unreachable',
    });
  });

  it('downloads media, refuses expired and over-limit media, and reports each scenario', async () => {
    const fake = fakeWacli({ WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '1' });
    const dir = store();
    const client = new WacliClient({ ...wacliFixtureOptions, binaryPath: 'x', storeDir: dir, spawnFn: fake.spawnFn });
    await client.pair({});
    await client.mediaDownload(FIXTURE_JIDS.ana, 'ana-photo', join(dir, '..', 'out', 'photo'));
    await expect(
      client.mediaDownload(FIXTURE_JIDS.ana, 'ana-expired', join(dir, '..', 'out', 'x')),
    ).rejects.toMatchObject({ code: 'whatsapp-media-expired' });
    await expect(
      client.mediaDownload(FIXTURE_JIDS.ana, 'ana-video', join(dir, '..', 'out', 'y')),
    ).rejects.toMatchObject({ code: 'whatsapp-media-over-limit' });
    for (const [scenario, code] of [
      ['offline', 'whatsapp-unreachable'],
      ['locked', 'whatsapp-store-locked'],
      ['logged-out', 'whatsapp-link-lost'],
    ] as const) {
      const c = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: 'x',
        storeDir: dir,
        spawnFn: fakeWacli({ WACLI_STUB_SCENARIO: scenario, WACLI_STUB_NOW: NOW }).spawnFn,
      });
      await expect(c.syncOnce(), scenario).rejects.toMatchObject({ code });
    }
  });

  // Value: protects=the WS-07 UAT media corpus for WhatsApp: under WACLI_STUB_SCENARIO=media both fakes add the chat
  // "UAT media" with the declared image, video, voice note and document (exact corpus bytes on download), an expired
  // image (403, then the phone's retry returns its declared bytes) and an over-limit video; fails_when=the scenario is
  // missing, the fakes disagree, a download's bytes differ from the declared file, the expired or over-limit paths
  // change, or the rows leak into the default corpus; why_new=complete-uat-ws07-readers-media-calendar D2 (task 1.5)
  describe('media scenario', () => {
    const mediaRoot = resolve('src/connectors/testing/media');
    const declared = (
      JSON.parse(readFileSync(join(mediaRoot, 'acquisition.json'), 'utf8')) as {
        whatsapp: {
          chat: string;
          messages: Array<{
            id: string;
            type: string;
            file: string | null;
            filename: string | null;
            mime: string;
            days: number;
            outcome: string;
          }>;
        };
      }
    ).whatsapp;
    const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
    const media = { WACLI_STUB_SCENARIO: 'media', WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '1' };
    const mediaRows = (rows: unknown[]) =>
      (rows as Array<Record<string, unknown>>).filter((r) => r.chat_name === declared.chat);

    it('adds the declared messages, identically in both fakes and only under that scenario', async () => {
      const spawned = await linkAndSync(
        new WacliClient({ ...wacliFixtureOptions, binaryPath: STUB, storeDir: store(), fixtureEnv: media }),
      );
      const inProcess = await linkAndSync(
        new WacliClient({
          ...wacliFixtureOptions,
          binaryPath: 'unused',
          storeDir: store(),
          spawnFn: fakeWacli(media).spawnFn,
        }),
      );
      expect(inProcess.rows).toEqual(spawned.rows);
      const rows = mediaRows(spawned.rows);
      expect(rows.map((r) => r.msg_id)).toEqual(declared.messages.map((m) => m.id));
      const t = Math.floor(Number(NOW) / 1000);
      declared.messages.forEach((m, i) => {
        const row = rows[i]!;
        expect(row.chat_jid).toBe(MEDIA_CHAT_JID);
        expect(row.media_type, m.id).toBe(m.type);
        expect(row.mime_type, m.id).toBe(m.mime);
        expect(row.filename ?? null, m.id).toBe(m.filename);
        expect(row.downloadable, m.id).toBeTruthy();
        // Recent entries stay inside the automatic window; the expired one is past WhatsApp's ~30 days.
        expect(Math.floor((t - Number(row.ts)) / 86_400), m.id).toBe(m.days);
      });
      // The default corpus has none of them.
      const plain = await linkAndSync(
        new WacliClient({
          ...wacliFixtureOptions,
          binaryPath: 'unused',
          storeDir: store(),
          spawnFn: fakeWacli({ WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '1' }).spawnFn,
        }),
      );
      expect(mediaRows(plain.rows)).toEqual([]);
      // Additive: every default row is still there (row ids shift past the inserted media rows).
      const withoutRowid = (rows: unknown[]) => (rows as Array<Record<string, unknown>>).map(({ rowid: _, ...r }) => r);
      expect(withoutRowid(spawned.rows.filter((r) => !mediaRows([r]).length))).toEqual(withoutRowid(plain.rows));
    }, 30_000);

    it('downloads the declared bytes, and answers the expired and over-limit paths', async () => {
      for (const via of ['stub', 'fake'] as const) {
        const dir = store();
        const client = new WacliClient({
          ...wacliFixtureOptions,
          ...(via === 'stub'
            ? { binaryPath: STUB, fixtureEnv: media }
            : { binaryPath: 'unused', spawnFn: fakeWacli(media).spawnFn }),
          storeDir: dir,
        });
        await client.pair({});
        for (const m of declared.messages) {
          const out = join(dir, '..', 'out', m.id);
          const download = client.mediaDownload(MEDIA_CHAT_JID, m.id, out);
          if (m.outcome === 'acquired') {
            await download;
            expect(sha(readFileSync(out)), `${via} ${m.id}`).toBe(sha(readFileSync(join(mediaRoot, m.file!))));
          } else if (m.outcome === 'expired') {
            await expect(download, `${via} ${m.id}`).rejects.toMatchObject({ code: 'whatsapp-media-expired' });
            expect(existsSync(out)).toBe(false);
          } else {
            expect(m.outcome).toBe('over-limit');
            await expect(download, `${via} ${m.id}`).rejects.toMatchObject({ code: 'whatsapp-media-over-limit' });
          }
        }
        // The phone's retry re-uploads the expired image's declared bytes.
        const expired = declared.messages.find((m) => m.outcome === 'expired')!;
        const reader = WacliStoreReader.open(dir);
        let plan;
        try {
          plan = reader.mediaRetryPlan(MEDIA_CHAT_JID, expired.id);
        } finally {
          reader.close();
        }
        expect(plan, `${via} retry plan`).not.toBeNull();
        const retried = await client.mediaRetry(MEDIA_CHAT_JID, expired.id, plan!);
        expect(retried).toMatchObject({ status: 'recovered' });
        expect(sha(readFileSync(retried.path!))).toBe(sha(readFileSync(join(mediaRoot, expired.file!))));
      }
    }, 30_000);

    it('reports the real length, and keeps fixture bytes for other messages', async () => {
      const dir = store();
      await new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: 'unused',
        storeDir: dir,
        spawnFn: fakeWacli(media).spawnFn,
      }).pair({});
      const download = async (chat: string, id: string) => {
        const stdout = new PassThrough();
        let text = '';
        stdout.on('data', (c: Buffer) => (text += c.toString('utf8')));
        const out = join(dir, '..', 'out', id);
        const code = await runWacliFixture(
          ['media', 'download', '--store', dir, '--chat', chat, '--id', id, '--output', out, '--json'],
          media,
          { stdout, stderr: new PassThrough() },
          Database,
        );
        expect(code).toBe(0);
        return { data: (JSON.parse(text) as { data: { bytes: number } }).data, bytes: readFileSync(out) };
      };
      const document = declared.messages.find((m) => m.type === 'document')!;
      const got = await download(MEDIA_CHAT_JID, document.id);
      expect(got.data.bytes).toBe(readFileSync(join(mediaRoot, document.file!)).length);
      expect(got.bytes.length).toBe(got.data.bytes);
      const other = await download(FIXTURE_JIDS.ana, 'ana-photo');
      expect(other.bytes.toString('utf8')).toBe('fixture-media:ana-photo\n'.repeat(64));
      expect(other.data.bytes).toBe(other.bytes.length);
    });

    it('still hangs a download with WACLI_STUB_MEDIA_HANG=1', async () => {
      const dir = store();
      const fake = fakeWacli({ ...media, WACLI_STUB_MEDIA_HANG: '1' });
      const client = new WacliClient({
        ...wacliFixtureOptions,
        binaryPath: 'unused',
        storeDir: dir,
        spawnFn: fake.spawnFn,
      });
      await client.pair({});
      const abort = new AbortController();
      const out = join(dir, '..', 'out', 'hang');
      const download = client.mediaDownload(MEDIA_CHAT_JID, declared.messages[0]!.id, out, { signal: abort.signal });
      const settled = await Promise.race([
        download.then(
          () => 'resolved',
          () => 'rejected',
        ),
        new Promise((r) => setTimeout(() => r('pending'), 300)),
      ]);
      expect(settled).toBe('pending');
      expect(existsSync(out)).toBe(false);
      abort.abort();
      await expect(download).rejects.toThrow();
    });
  });

  // erase-helper-cached-records: the stub implements Delete from Brief's local erase like the pinned helper.
  it('erases one message offline, never reads it back, and keeps it out of later syncs', async () => {
    const client = new WacliClient({
      ...wacliFixtureOptions,
      binaryPath: STUB,
      storeDir: store(),
      fixtureEnv: { WACLI_STUB_NOW: NOW, WACLI_STUB_QR_MS: '10' },
    });
    const { rows } = await linkAndSync(client);
    const first = rows[0] as { chat_jid: string; msg_id: string };
    const request = {
      protocolVersion: 1 as const,
      accountJid: `${FIXTURE_NUMBERS.personal}@s.whatsapp.net`,
      storeBinding: 'fixture-binding',
      chatJid: first.chat_jid,
      messageId: first.msg_id,
    };
    expect(await client.eraseMessage(request)).toEqual({ erased: true, checkpoint: 'truncated' });
    await client.syncOnce();
    const reader = WacliStoreReader.open(client.storeDir);
    try {
      expect(reader.message(first.chat_jid, first.msg_id)).toBeUndefined();
      expect(reader.tombstones().some((x) => x.msg_id === first.msg_id)).toBe(false);
    } finally {
      reader.close();
    }
    expect(await client.eraseMessage(request)).toEqual({ erased: false, checkpoint: 'truncated' });
    await expect(client.eraseMessage({ ...request, accountJid: '1@s.whatsapp.net' })).rejects.toThrow();
  }, 30_000);
});
