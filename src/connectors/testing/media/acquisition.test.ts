import { expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import acquisition from './acquisition.json';
import manifest from './formats/manifest.json';

interface Entry {
  file: string | null;
  filename: string | null;
  mime: string;
  outcome: string;
}

const OUTCOMES = new Set(['acquired', 'source-missing', 'over-limit', 'expired']);
const entries: Array<[string, Entry]> = [
  ...acquisition.gmail.user.flatMap((m) => m.attachments.map((a): [string, Entry] => [`gmail ${m.id}`, a])),
  ...acquisition.gmail.work.flatMap((m) => m.attachments.map((a): [string, Entry] => [`gmail ${m.id}`, a])),
  ...acquisition.imessage.attachments.map((a): [string, Entry] => ['imessage', a]),
  ...acquisition.whatsapp.messages.map((m): [string, Entry] => [`whatsapp ${m.id}`, m]),
];

it('declares only corpus files with pinned bytes, and known outcomes (complete-uat-ws07 D2)', () => {
  const root = import.meta.dirname;
  for (const [where, entry] of entries) {
    expect(OUTCOMES.has(entry.outcome), `${where} ${entry.outcome}`).toBe(true);
    if (entry.file === null) {
      expect(['source-missing', 'over-limit'], where).toContain(entry.outcome);
      continue;
    }
    expect(existsSync(join(root, entry.file)), `${where} ${entry.file}`).toBe(true);
    if (entry.file.startsWith('formats/')) {
      const pinned = manifest.find((item) => `formats/${item.name}` === entry.file);
      expect(pinned, entry.file).toBeDefined();
      const digest = createHash('sha256')
        .update(readFileSync(join(root, entry.file)))
        .digest('hex');
      expect(digest, entry.file).toBe(pinned!.sha256);
    }
  }
});

it('gives each unequal-byte pair one shared readable name', () => {
  const named = (from: Entry[], file: string): string | null | undefined => from.find((a) => a.file === file)?.filename;
  const media = acquisition.gmail.user[0]!.attachments;
  expect(named(media, 'formats/pair-report-a.pdf')).toBe('report.pdf');
  expect(named(media, 'formats/pair-report-b.pdf')).toBe('report.pdf');
  expect(named(acquisition.imessage.attachments, 'formats/pair-report-a.pdf')).toBe('report.pdf');
  expect(named(acquisition.imessage.attachments, 'formats/pair-report-b.pdf')).toBe('report.pdf');
  const [pair1, pair2] = [acquisition.gmail.user[1]!, acquisition.gmail.user[2]!];
  expect(pair1.attachments[0]!.filename).toBe(pair2.attachments[0]!.filename);
  // The same minute, so the readable-name reservation reaches its attachment-ID branch.
  expect(pair1.minutes).toBe(pair2.minutes);
});
