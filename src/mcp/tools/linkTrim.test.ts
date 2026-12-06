/**
 * What the model receives and what Ask freezes, once the read boundary trims
 * tracking links (retrieval-link-trimming).
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { toolDeps, getRecord } from './testing';

const SAFE_LINKS =
  'https://eur01.safelinks.protection.outlook.com/?url=https%3A%2F%2Fapp.example.com%2Fchat%3Fa%3D00000000&data=05%7C02%7Csomeone%40example.test%7C11112222333344445555666677778888%7Caaaaaaaabbbbccccddddeeeeeeeeeeee%7C0%7C0%7C600000000000000000%7C0%7C%7C%7C&sdata=AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHHIIIIJJJJKKK%3D&reserved=0';
const TRACKING = `https://e.e.mail.realtor.com/c2/1946/${'t'.repeat(600)}`;

let db: Db;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => db.close());

it('sends the record whole, with tracking targets replaced by their text and host', async () => {
  const prose = 'Every apartment we looked at in Medford. '.repeat(600); // ~24 KB of real words
  seedRecord(db, 'gmail', 'listing', {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.bodyFormat = 'html';
      p.body = `<html><body><p>${prose}</p><p><a href="${TRACKING}">4-7 Sherborn Ct</a></p></body></html>`;
    },
  });

  const out = await getRecord(toolDeps(db), { id: 'gmail:listing' });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const text = out.data.text as string;

  // Whole, not shortened: every word of the prose is still there (D45).
  expect(text.length).toBeGreaterThan(20_000);
  expect(text.split('Every apartment we looked at in Medford.').length - 1).toBe(600);
  // The link keeps its words and its host; the tracking target is gone.
  expect(text).toContain('4-7 Sherborn Ct (e.e.mail.realtor.com)');
  expect(text).not.toContain('realtor.com/c2');
});

it('freezes exactly what it sent, so the saved copy carries the trimmed text', async () => {
  seedRecord(db, 'gmail', 'copy', {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.bodyFormat = 'html';
      p.body = `<p><a href="${TRACKING}">4-7 Sherborn Ct</a></p>`;
    },
  });

  const out = await getRecord(toolDeps(db), { id: 'gmail:copy' });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  expect(out.sent).toHaveLength(1);
  const sent = out.sent[0]!;
  expect(sent.sentAs).toBe('whole');
  expect(sent.entry.bodyMd).toBe(out.data.text);
  expect(sent.entry.bodyMd).not.toContain('realtor.com/c2');
});

it('never carries a recipient identifier that existed only inside a link wrapper', async () => {
  seedRecord(db, 'gmail', 'wrapped', {
    edit: (p) => {
      if (p.source !== 'gmail') return;
      p.bodyFormat = 'html';
      p.body = `<p>Try <a href="${SAFE_LINKS}">Langdock</a>.</p>`;
      p.participants = [{ role: 'sender', kind: 'email', value: 'colleague@example.test' }];
    },
  });

  const out = await getRecord(toolDeps(db), { id: 'gmail:wrapped' });
  expect(out.ok).toBe(true);
  if (!out.ok) return;
  const everything = JSON.stringify(out);
  expect(everything).toContain('app.example.com/chat');
  expect(everything).not.toContain('someone');
  expect(everything).not.toContain('aaaaaaaabbbb');
  expect(everything).not.toContain('safelinks');
  expect(everything).not.toContain('sdata');
});
