import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import acquisition from '../testing/media/acquisition.json';
import { createGmailFixture, fixtureTokens, fixtureWorkTokens, mediaFixtureMessages } from './test-fixtures';

const NOW = Date.UTC(2026, 9, 23, 15, 30, 20);
const sha = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');
const corpusFile = (file: string): Buffer => readFileSync(join(import.meta.dirname, '..', 'testing', 'media', file));

describe('Gmail media corpus (complete-uat-ws07 D2)', () => {
  // Value: protects=R02 exact-byte rows (Reveal/Save/View PDF act on the declared bytes, pairs stay distinct);
  // fails_when=a part serves the 30-byte stub or the wrong pair member; why_new=WS-07 R02-f/g
  it('serves every declared attachment with its exact corpus bytes, in both mailboxes', async () => {
    const out = mkdtempSync(join(tmpdir(), 'brief-gmail-media-'));
    try {
      const fx = createGmailFixture({ corpus: 'media', nowMs: () => NOW });
      for (const [box, token, messages] of [
        ['user', fixtureTokens().accessToken, acquisition.gmail.user],
        ['work', fixtureWorkTokens().accessToken, acquisition.gmail.work],
      ] as const)
        for (const declared of messages) {
          const raw = await fx.spawnFn(['gmail', 'raw', declared.id, '--format', 'full', '--json'], {
            GOG_ACCESS_TOKEN: token,
          });
          expect(raw.code, `${box} ${declared.id}`).toBe(0);
          const parts = (JSON.parse(raw.stdout) as { payload: { parts: Array<Record<string, any>> } }).payload.parts; // eslint-disable-line @typescript-eslint/no-explicit-any -- the Gmail resource as served
          const files = parts.filter((p) => p.filename);
          expect(files.map((p) => p.filename)).toEqual(declared.attachments.map((a) => a.filename));
          for (const [i, a] of declared.attachments.entries()) {
            const path = join(out, `${declared.id}-${i}`);
            const got = await fx.spawnFn(
              ['gmail', 'attachment', declared.id, files[i]!.body.attachmentId, '--out', path],
              {
                GOG_ACCESS_TOKEN: token,
              },
            );
            if (a.file === null) {
              expect(got.code, `${declared.id} ${a.filename}`).not.toBe(0);
              continue;
            }
            expect(got.code, `${declared.id} ${a.filename}`).toBe(0);
            expect(sha(readFileSync(path)), a.file).toBe(sha(corpusFile(a.file)));
            expect(files[i]!.mimeType).toBe(a.mime);
            expect(files[i]!.body.size).toBe(corpusFile(a.file).length);
          }
        }
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });

  // Value: protects=R01-c not-downloaded and R01-n inert HTML body; fails_when=the missing body downloads or the
  // HTML body is dropped; why_new=WS-07 D4
  it('defers a body that 404s and keeps the inert HTML body', async () => {
    const fx = createGmailFixture({ corpus: 'media', nowMs: () => NOW });
    const token = { GOG_ACCESS_TOKEN: fixtureTokens().accessToken };
    const raw = await fx.spawnFn(['gmail', 'raw', 'fxmd0006', '--format', 'full', '--json'], token);
    const parts = (
      JSON.parse(raw.stdout) as { payload: { parts: Array<{ filename: string; body: { attachmentId?: string } }> } }
    ).payload.parts;
    const body = parts.find((p) => !p.filename && p.body.attachmentId)!;
    const got = await fx.spawnFn(
      ['gmail', 'attachment', 'fxmd0006', body.body.attachmentId!, '--out', '/dev/null'],
      token,
    );
    expect(got.code).not.toBe(0);
    const inert = mediaFixtureMessages(NOW, 'user').find((m) => m.id === 'fxmd0004')!;
    expect(inert.bodyHtml).toContain('<script>');
  });

  // Value: protects=the minute-suffix then attachment-ID naming branch (R02-g); fails_when=the two pair messages
  // straddle a minute; why_new=WS-07 D3
  it('puts the two pair messages at the same instant, after the default corpus', () => {
    const [pair1, pair2] = ['fxmd0002', 'fxmd0003'].map((id) =>
      mediaFixtureMessages(NOW, 'user').find((m) => m.id === id)!,
    );
    expect(pair1!.internalDate).toBe(pair2!.internalDate);
    expect(createGmailFixture({ nowMs: () => NOW }).messages.some((m) => m.id.startsWith('fxmd'))).toBe(false);
  });
});
