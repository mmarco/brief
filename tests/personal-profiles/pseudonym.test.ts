/**
 * add-personal-test-profiles task 4.3: the keyed pseudonyms and the time shift of design D5. Inputs are reserved
 * example values (example.com addresses, 555-01xx numbers) and generated ids.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PROVIDER_CONSTANTS, Pseudonymizer, TimeShift } from '../../scripts/personal-profiles/pseudonym';
import { PSEUDONYM_KINDS, type PseudonymKind } from '../../scripts/personal-profiles/columnClasses';
import { SLACKBOT_USER_ID } from '../../src/shared/web/slack';
import { TEAMS_NOTES_ID } from '../../src/shared/web/teamsSource';

const KEY = Buffer.alloc(32, 3);
const OTHER = Buffer.alloc(32, 4);
const DAY = 86_400_000;

const SAMPLES: Record<PseudonymKind, string[]> = {
  name: ['Avery Example', 'Jordan Q. Sample', 'Taylor'],
  nameKey: ['avery example', 'jordan sample'],
  email: ['avery.example@example.com', 'Jordan+news@sub.example.org'],
  phone: ['+1 (202) 555-0143', '+12025550178'],
  handle: ['@averyexample', 'jordan_sample'],
  opaque: ['18c7f2a9d4e5b6c1', 'C04ABCDEF12', '7f9c2ba4-e88f-4a2b-9c3d-1e5f6a7b8c9d'],
  label: ['Example Workspace', 'avery.example@example.com'],
  domain: ['example.org', 'sub.example.net'],
  url: ['https://www.example.org/docs/file.pdf?x=1#top', 'http://example.net/a/b/'],
  auto: ['avery.example@example.com', '+1 202 555 0187', 'U0123ABCDE', 'https://example.org/x'],
  mailLabel: ['Label_1234567890', 'INBOX'],
  teamsStream: ['history:19:abc123def456@thread.v2', 'read-safety'],
};

/** The samples that are enums of the app and stay. */
const KEPT_SAMPLES = new Set(['mailLabel INBOX', 'teamsStream read-safety']);

describe('Pseudonymizer', () => {
  it('gives one output for one input and kind, and other outputs for another key', () => {
    const a = new Pseudonymizer(KEY);
    const b = new Pseudonymizer(KEY);
    const other = new Pseudonymizer(OTHER);
    for (const kind of PSEUDONYM_KINDS)
      for (const input of SAMPLES[kind]) {
        expect(a.value(kind, input), `${kind} ${input}`).toBe(b.value(kind, input));
        expect(a.value(kind, input), `${kind} ${input}`).toBe(a.value(kind, input));
        if (!KEPT_SAMPLES.has(`${kind} ${input}`))
          expect(other.value(kind, input), `${kind} ${input}`).not.toBe(a.value(kind, input));
      }
  });

  it('never returns an output that contains the input', () => {
    const p = new Pseudonymizer(KEY);
    for (const kind of PSEUDONYM_KINDS)
      for (const input of SAMPLES[kind]) {
        if (KEPT_SAMPLES.has(`${kind} ${input}`)) continue; // A Gmail system label or a Teams run marker stays.
        const out = p.value(kind, input);
        expect(out.toLowerCase(), `${kind} ${input}`).not.toContain(input.toLowerCase());
      }
  });

  it('makes addresses example.com forms, one per address whatever its case', () => {
    const p = new Pseudonymizer(KEY);
    const out = p.value('email', 'Avery.Example@Example.org');
    expect(out).toMatch(/^[a-z0-9]+@[a-z0-9]+\.example\.com$/);
    expect(p.value('email', 'avery.example@example.org')).toBe(out);
    expect(p.value('email', ' mailto:avery.example@example.org')).toBe(`mailto:${out}`);
    expect(p.value('auto', '<avery.example@example.org>')).toBe(`<${out}>`);
    // One domain gives one pseudonym domain, so colleagues stay colleagues.
    const domain = (address: string): string => address.split('@')[1]!;
    expect(domain(p.value('email', 'jordan@example.org'))).toBe(domain(out));
    expect(p.value('domain', 'Example.org')).toBe(domain(out));
    expect(p.value('name', 'avery.example@example.org')).toBe(out);
  });

  it('makes phone numbers fictional 555-01xx numbers, one per number whatever its format, without collisions', () => {
    const p = new Pseudonymizer(KEY);
    const out = p.value('phone', '+1 (202) 555-0143');
    expect(out).toMatch(/^\+1[2-9][0-8]\d55501\d\d$/);
    for (const form of ['+12025550143', '(202) 555-0143', '202.555.0143']) expect(p.value('phone', form)).toBe(out);
    expect(p.value('auto', '+1 202-555-0143')).toBe(out);
    expect(p.value('name', '+1 202 555 0143')).toBe(out);
    // A WhatsApp address of the same number gets the same digits.
    expect(p.value('opaque', '12025550143@s.whatsapp.net')).toBe(`${out.slice(1)}@s.whatsapp.net`);
    const seen = new Set<string>();
    for (let n = 0; n < 5000; n++) {
      const value = p.value('phone', `+4420${String(7946_0000 + n).padStart(8, '0')}`);
      expect(value).toMatch(/^\+1[2-9][0-8]\d55501\d\d$/);
      seen.add(value);
    }
    expect(seen.size).toBe(5000);
  });

  it('keeps the length and alphabet class of an opaque id, and its separators', () => {
    const p = new Pseudonymizer(KEY);
    const uuid = '7f9c2ba4-e88f-4a2b-9c3d-1e5f6a7b8c9d';
    expect(p.value('opaque', uuid)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    const slack = p.value('opaque', 'C04ABCDEF12');
    expect(slack).toMatch(/^[A-Z0-9]{11}$/);
    expect(slack).not.toBe('C04ABCDEF12');
    expect(p.value('opaque', '18446744073709551')).toMatch(/^\d{17}$/);
    // Case variants of one id stay case variants of one output.
    expect(p.value('opaque', 'c04abcdef12')).toBe(slack.toLowerCase());
    expect(p.value('handle', 'C04ABCDEF12')).toBe(slack.toLowerCase());
    // Ids that share a part keep sharing it.
    const thread = p.value('opaque', '19:abcdef0123456789@thread.v2');
    expect(thread).toMatch(/^19:[0-9a-f]{16}@thread\.v2$/);
    // A Slack time stamp is a time: it moves with the time shift.
    const shift = new TimeShift(KEY);
    expect(p.value('opaque', '1700000000.000100')).toBe(shift.text('1700000000.000100'));
    // Many short ids stay distinct.
    const seen = new Set<string>();
    for (let n = 0; n < 900; n++) seen.add(p.value('opaque', `id${String(n).padStart(3, '0')}`));
    expect(seen.size).toBe(900);
    // Many provider GUIDs stay distinct, though their 4-character groups repeat.
    const guids = new Set<string>();
    for (let n = 0; n < 5000; n++) {
      const guid = randomUUID();
      const out = p.value('opaque', guid);
      expect(out).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      guids.add(out);
    }
    expect(guids.size).toBe(5000);
  });

  it('keeps the constant ids of the providers, which name no person, in every table', () => {
    const p = new Pseudonymizer(KEY);
    for (const constant of PROVIDER_CONSTANTS) expect(p.value('opaque', constant), constant).toBe(constant);
    expect(PROVIDER_CONSTANTS).toContain('DefaultFolder-CloudKit');
    expect(PROVIDER_CONSTANTS).toContain('TrashFolder-CloudKit');
    // The app's own constants: Slackbot's user id and the Teams chat with oneself.
    expect(PROVIDER_CONSTANTS).toContain(SLACKBOT_USER_ID);
    expect(PROVIDER_CONSTANTS).toContain(TEAMS_NOTES_ID);
    expect(p.value('opaque', TEAMS_NOTES_ID)).toBe(TEAMS_NOTES_ID);
    // Another folder key is an id of the account and changes.
    expect(p.value('opaque', 'ZephyrFolder-CloudKit')).not.toBe('ZephyrFolder-CloudKit');
  });

  it('keeps the token count of a name, one per name whatever its case or accents', () => {
    const p = new Pseudonymizer(KEY);
    const out = p.value('name', 'Avery Q Example');
    expect(out.split(' ')).toHaveLength(3);
    expect(out).toMatch(/^([A-Z][a-z]+ ){2}[A-Z][a-z]+$/);
    expect(p.value('name', 'AVERY q ÉXAMPLE')).toBe(out);
    expect(p.value('nameKey', 'avery q example')).toBe(out.toLowerCase());
    const seen = new Set<string>();
    for (let n = 0; n < 3000; n++) seen.add(p.value('name', `Person Number${n}`));
    expect(seen.size).toBe(3000);
  });

  it('makes links example.invalid links with the same path depth', () => {
    const p = new Pseudonymizer(KEY);
    const out = p.value('url', 'https://www.example.org/docs/2024/file.pdf?x=1#top');
    expect(out).toMatch(/^https:\/\/example\.invalid\/[a-z0-9]+\/[a-z0-9]+\/[a-z0-9]+\.pdf\?q=[a-z0-9]+#[a-z0-9]+$/);
    expect(p.value('url', 'http://example.net/a/b/')).toMatch(/^http:\/\/example\.invalid\/[a-z0-9]+\/[a-z0-9]+\/$/);
    expect(p.value('url', 'mailto:avery@example.org?subject=x')).toBe(
      `mailto:${p.value('email', 'avery@example.org')}`,
    );
    expect(p.value('url', 'tel:+12025550143')).toBe(`tel:${p.value('phone', '+12025550143')}`);
  });

  it('dispatches an identity by its kind and keeps Brief ids', () => {
    const p = new Pseudonymizer(KEY);
    expect(p.identity('card', 'record-1')).toBe('record-1');
    expect(p.identity('local', 'local-1')).toBe('local-1');
    expect(p.identity('record', 'record-2')).toBe('record-2');
    expect(p.identity('email', 'avery@example.org')).toBe(p.value('email', 'avery@example.org'));
    expect(p.identity('phone', '+12025550143')).toBe(p.value('phone', '+12025550143'));
    expect(p.identity('native', 'thread-abc123')).toBe(p.value('opaque', 'thread-abc123'));
    expect(p.identity(null, 'avery@example.org')).toBe(p.value('email', 'avery@example.org'));
  });

  it('keeps Gmail system labels and replaces label ids', () => {
    const p = new Pseudonymizer(KEY);
    expect(p.value('mailLabel', 'INBOX')).toBe('INBOX');
    expect(p.value('mailLabel', 'CATEGORY_UPDATES')).toBe('CATEGORY_UPDATES');
    expect(p.value('mailLabel', 'Label_1234567890')).not.toBe('Label_1234567890');
    expect(p.value('label', 'Example Workspace')).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
  });

  it('gives the conversation part of a Teams stream the pseudonym of the conversation id, and keeps run markers', () => {
    const p = new Pseudonymizer(KEY);
    const conversation = '19:abc123def456@thread.v2';
    expect(p.value('teamsStream', `history:${conversation}`)).toBe(`history:${p.value('opaque', conversation)}`);
    expect(p.value('teamsStream', conversation)).toBe(p.value('opaque', conversation));
    expect(p.value('teamsStream', 'read-safety')).toBe('read-safety');
    expect(p.value('teamsStream', 'history-pass')).toBe('history-pass');
  });
});

describe('TimeShift', () => {
  it('moves every time by one whole number of weeks back, and keeps order', () => {
    const shift = new TimeShift(KEY);
    expect(Math.abs(shift.offsetMs % (7 * DAY))).toBe(0);
    expect(shift.offsetMs).toBeLessThan(0);
    expect(new TimeShift(OTHER).offsetMs).not.toBe(shift.offsetMs);
    const ms = 1_765_000_000_000;
    expect(shift.number(ms)).toBe(ms + shift.offsetMs);
    expect(shift.number(1_765_000_000)).toBe(1_765_000_000 + shift.offsetMs / 1000);
    expect(shift.number(0)).toBe(0);
    expect(shift.number(42)).toBe(42);
    expect(shift.number(ms + 1)! - shift.number(ms)!).toBe(1);
    const days = shift.offsetMs / DAY;
    const date = new Date(Date.UTC(2026, 11, 16) + days * DAY).toISOString().slice(0, 10);
    expect(shift.text('2026-12-16')).toBe(date);
    expect(shift.text('2026-12-16T09:30:00Z')).toBe(`${date}T09:30:00Z`);
    expect(shift.text('2026-12-16T09:30:00.123+02:00')).toBe(`${date}T09:30:00.123+02:00`);
    expect(shift.text('20261216T093000Z')).toBe(`${date.replace(/-/g, '')}T093000Z`);
    expect(shift.text('1700000000.000100')).toBe(`${1_700_000_000 + shift.offsetMs / 1000}.000100`);
    expect(shift.text('1765000000000')).toBe(String(ms + shift.offsetMs));
    expect(shift.text('1765000000000000000')).toBe(
      (1_765_000_000_000_000_000n + BigInt(shift.offsetMs) * 1_000_000n).toString(),
    );
    expect(shift.text('not a time')).toBeNull();
  });
});
