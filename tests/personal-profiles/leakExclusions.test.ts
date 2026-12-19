/**
 * The causes of the false finds of a real leak check (add-personal-test-profiles design D9), on a generated profile:
 *
 * - Class (a), text that the fixture holds for a reason other than the source: a mail word that is part of a schema
 *   identifier (the whole-word search does not find it), an HTML attribute name, a CSS keyword, a value of a `keep`
 *   column, or the structure of a generated file. Each word is in the fixture (the test proves it), and the leak
 *   check counts it as no evidence by reason.
 * - Class (b), source text that the text rule kept: brand and campaign words in class names, ids, fonts, CSS strings
 *   and comments of mail HTML. After the rewrite none of them is in the fixture.
 *
 * The source and the fixture are in the temporary folder; the fixture is made by the routine's own steps.
 */
import Database from 'better-sqlite3';
import { cpSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { open, type Db } from '../../src/db/index';
import { seedRecord } from '../../src/db/rag/testing';
import type { SourcePayload } from '../../src/source/contract';
import { SOURCE_KINDS } from '../../src/source/kinds';
import { anonymizeProfile } from '../../scripts/personal-profiles/anonymize';
import {
  collectLeakNeedles,
  generatedFileSamples,
  searchFixture,
  type LeakNeedles,
  type LeakReport,
} from '../../scripts/personal-profiles/leakCheck';
import { rebuildSearchIndex } from '../../scripts/personal-profiles/rebuild';
import { sampleProfile } from '../../scripts/personal-profiles/sample';
import { OWNER, makeGeneratedProfile } from './generatedProfile';

const KEY = Buffer.alloc(32, 9);
const DICTIONARY = new Set(['hello', 'regards']);
/** Class (b): words that only the markup of a mail holds; the rewrite must leave none of them. */
const BRAND_WORDS = ['Zephyrbrand', 'Zephyrcampaign', 'Zephyrfont', 'Zephyrslogan', 'Zephyrcomment', 'Zephyrcolor'];
const BRANDED_HTML = `<html><head><style>/* Zephyrcomment */
.zephyrbrand-header { font-family: "Zephyrfont", Arial, sans-serif; --zephyrcolor: #123; }
.zephyrbrand-header::after { content: "Zephyrslogan"; }
</style></head><body><!--[if mso]><p>Zephyrcomment</p><![endif]-->
<table cellpadding="0" cellspacing="0" class="zephyrbrand-header" id="zephyrcampaign"
 style="border-collapse:collapse;text-transform:uppercase;font-family:Zephyrfont,Helvetica"><tr><td>Hello</td></tr></table>
</body></html>`;

let root = '';
let fixture = '';
let needles: LeakNeedles;
let report: LeakReport;
/** Class (a): the planted words, each a word of the source and a text of the fixture for another reason. */
let words: Record<'schemaPart' | 'markup' | 'css' | 'keepValue' | 'generated', string>;

function edit<T extends SourcePayload['source']>(
  _source: T,
  change: (payload: Extract<SourcePayload, { source: T }>) => void,
): (payload: SourcePayload) => void {
  return (payload) => change(payload as Extract<SourcePayload, { source: T }>);
}

/** A word that is part of a longer identifier of the schema and is not itself a whole identifier word. */
function schemaPrefixWord(db: Db): string {
  const runs = new Set(
    (db.prepare('SELECT group_concat(sql, char(10)) FROM sqlite_master').pluck().get() as string)
      .toLowerCase()
      .match(/[a-z]+/g),
  );
  for (const run of [...runs].sort())
    for (let cut = 1; cut <= 2; cut++) {
      const word = run.slice(0, run.length - cut);
      if (word.length >= 8 && !runs.has(word) && !/^[a-f]+$/.test(word) && !DICTIONARY.has(word))
        return word.charAt(0).toUpperCase() + word.slice(1);
    }
  throw new Error('No schema word fits.');
}

/** All bytes of the fixture as one lower-case text (the database and the files). */
function fixtureText(dir: string): string {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => readFileSync(join(entry.parentPath, entry.name)).toString('latin1'))
    .join('\n')
    .toLowerCase();
}

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'brief-personal-exclusions-')));
  const source = join(root, 'source');
  fixture = join(root, 'fixture');
  await makeGeneratedProfile(source);
  const db = open(join(source, 'brief.db'));
  words = {
    // Part of a longer identifier of the schema: the whole-word search does not find it there at all. (A whole word of
    // the schema is a common word of the source; leakCheck.test.ts covers the `schema` reason.)
    schemaPart: schemaPrefixWord(db),
    markup: 'Cellpadding',
    css: 'Uppercase',
    // Part of the kept MIME type of an attachment (gmail_attachments.mime_type is a keep column): no find at all.
    // A whole word of a keep column is a common word; leakRules.test.ts covers the `keep-value` reason.
    keepValue: 'Wordprocessing',
    // A word of the structure of a generated PDF (the source has a PDF attachment file).
    generated: 'Startxref',
  };
  let time = 1_766_000_000_000;
  seedRecord(db, 'gmail', 'brand-html', {
    accountKey: OWNER,
    edit: edit('gmail', (p) => {
      p.messageId = 'msgbrandhtml0001';
      p.nativeKey = p.messageId;
      p.threadId = 'thrbrand0001';
      p.timestamp = time++;
      p.title = 'Offer';
      p.bodyFormat = 'html';
      p.body = BRANDED_HTML;
      p.participants = [{ role: 'sender', kind: 'email', value: 'news@example.com' }];
    }),
  });
  seedRecord(db, 'gmail', 'brand-words', {
    accountKey: OWNER,
    edit: edit('gmail', (p) => {
      p.messageId = 'msgbrandwords001';
      p.nativeKey = p.messageId;
      p.threadId = 'thrbrand0002';
      p.timestamp = time++;
      p.title = 'Notes';
      p.bodyFormat = 'text';
      p.body = `Hello, ${[...Object.values(words), ...BRAND_WORDS].join(' ')}. Regards`;
      p.participants = [{ role: 'sender', kind: 'email', value: 'friend@example.com' }];
      p.attachments = [
        {
          partKey: '2',
          attachmentId: 'attbrand0001',
          filename: 'plan.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          disposition: 'attachment',
          contentId: null,
          size: 1000,
          bodyFormat: null,
          charset: null,
          inlineData: null,
        },
      ];
    }),
  });
  db.pragma('wal_checkpoint(TRUNCATE)');
  db.close();

  cpSync(source, fixture, { recursive: true });
  rmSync(join(fixture, 'browser-profile'), { recursive: true, force: true });
  sampleProfile(fixture, { fraction: 1, key: KEY, sourceKinds: SOURCE_KINDS });
  await anonymizeProfile(fixture, { key: KEY });
  await rebuildSearchIndex(fixture);
  const sourceDb = new Database(join(source, 'brief.db'), { readonly: true }) as Db;
  needles = collectLeakNeedles(sourceDb, { key: KEY, dictionary: DICTIONARY });
  sourceDb.close();
  report = searchFixture(needles, fixture, { generated: await generatedFileSamples(), details: true });
}, 120_000);

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('leak check exclusions (class a)', () => {
  it('has each planted word as a needle, and the fixture holds each one for a reason other than the source', () => {
    const text = fixtureText(fixture);
    for (const word of Object.values(words)) {
      expect(needles.has(word), word).toBe(true);
      expect(text, word).toContain(word.toLowerCase());
    }
  });

  it('counts each of them as no evidence by its reason, and passes', () => {
    const reasonOf = (word: string): string | undefined =>
      report.details?.find((detail) => detail.value === word)?.excluded;
    expect(report.details?.some((detail) => detail.value === words.schemaPart && !detail.excluded)).toBe(false);
    expect(reasonOf(words.markup)).toBe('kept-vocabulary');
    expect(reasonOf(words.css)).toBe('kept-vocabulary');
    expect(report.details?.some((detail) => detail.value === words.keepValue && !detail.excluded)).toBe(false);
    expect(reasonOf(words.generated)).toBe('generated-file');
    for (const reason of ['kept-vocabulary', 'generated-file'] as const)
      expect(report.skipped[reason], reason).toBeGreaterThan(0);
    expect(report.finds).toEqual([]);
    expect(report.passed).toBe(true);
  });
});

describe('mail markup rewrite (class b)', () => {
  it('leaves no brand word of class names, ids, fonts, CSS strings, custom properties or comments', () => {
    const text = fixtureText(fixture);
    for (const word of BRAND_WORDS) expect(text, word).not.toContain(word.toLowerCase());
    // The words were checked, so a kept one would have been a find.
    for (const word of BRAND_WORDS.filter((w) => w !== 'Zephyrcomment' && w !== 'Zephyrcolor'))
      expect(needles.has(word), word).toBe(true);
  });
});
