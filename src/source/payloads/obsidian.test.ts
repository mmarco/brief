import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { allDayKey } from '../../shared/web/allDayDate';
import { validateObsidianPayload } from './obsidian';
import { refusal, variant, type Edit } from './testing';

/** The acceptance fixture (`Notes/o1.md`) with every property type, both tag origins and two links. */
const full = variant(fixturePayload('o1', 'obsidian'), (d) => {
  d.properties = [
    { name: 'date', type: 'date', value: '2026-09-01' },
    { name: 'tags', type: 'list', value: ['project'] },
    { name: 'Date', type: 'text', value: 'case kept, so a different name' },
    { name: 'meta', type: 'object', value: { a: 1 } },
    { name: 'empty', type: 'null', value: null },
  ];
  d.tags = [
    { tag: 'project', origin: 'property' },
    { tag: 'idea/later', origin: 'body' },
  ];
  d.links = [
    { target: 'Other note', subpath: 'Heading', display: 'see', embed: false, origin: 'body' },
    { target: 'diagram.png', subpath: null, display: null, embed: true, origin: 'property' },
  ];
});
const check = (edit: Edit): string | null => refusal(() => validateObsidianPayload(variant(full, edit)));
/** Moves the note to `path`, keeping folder and title in step with it. */
const at =
  (path: string): Edit =>
  (d) => {
    d.path = path;
    const slash = path.lastIndexOf('/');
    d.folder = slash < 0 ? '' : path.slice(0, slash);
    d.title = path.slice(slash + 1, -3);
  };
/** Dates the note `date`, keeping its timestamp the all-day key of that date. */
const dated =
  (date: string): Edit =>
  (d) => {
    d.noteDate = date;
    d.timestamp = allDayKey(date);
  };

describe('validateObsidianPayload', () => {
  it('accepts the acceptance fixture and a note with properties, tags and links', () => {
    expect(refusal(() => validateObsidianPayload(variant(fixturePayload('o1', 'obsidian'))))).toBeNull();
    expect(check(() => undefined)).toBeNull();
  });

  it('accepts a note at the vault root, a dated file name and a removed note', () => {
    expect(check(at('Inbox.MD'))).toBeNull();
    expect(
      check((d) => (at('a/b/c/2026-10-01 Plan.md')(d), dated('2026-10-01')(d), (d.dateSource = 'file-name'))),
    ).toBeNull();
    expect(check((d) => ((d.removedAt = 500), (d.removedReason = 'excluded')))).toBeNull();
    expect(check((d) => ((d.propertiesState = 'invalid'), (d.properties = [])))).toBeNull();
  });

  it.each<[string, Edit, string]>([
    ['a native key Brief did not mint', (d) => (d.nativeKey = 'Notes/o1.md'), 'invalid-obsidian-note-key'],
    ['a native key with upper-case hex', (d) => (d.nativeKey = d.nativeKey.toUpperCase()), 'invalid-obsidian-note-key'],
    ['an account that is not a vault path', (d) => (d.accountKey = 'obsidian:vault'), 'invalid-obsidian-account'],
    ['a note without a path', (d) => (d.path = ''), 'empty-key'],
    ['a path that is not text', (d) => (d.path = ['Notes', 'o1.md']), 'invalid-text'],
    ['an absolute path', at('/Notes/o1.md'), 'invalid-obsidian-path'],
    ['a path that is not Markdown', at('Notes/o1.txt'), 'invalid-obsidian-path'],
    ['a path through a hidden folder', at('.trash/o1.md'), 'invalid-obsidian-path'],
    ['a path that climbs out of the vault', at('../o1.md'), 'invalid-obsidian-path'],
    ['a path with an empty segment', at('Notes//o1.md'), 'invalid-obsidian-path'],
    ['a path not in NFC', at('Notes/café.md'), 'invalid-obsidian-path'],
    ['a folder that is not the path’s', (d) => (d.folder = 'Other'), 'invalid-obsidian-folder'],
    ['a title that is not the file name', (d) => (d.title = 'o1.md'), 'invalid-obsidian-title'],
    ['a creation date that is not an integer', (d) => (d.createdAt = '2026'), 'invalid-date'],
    ['a modification date that is not an integer', (d) => (d.modifiedAt = 0.5), 'invalid-date'],
    ['a note date that is not a day', (d) => (d.noteDate = '2026-9-1'), 'invalid-obsidian-date'],
    ['a timestamp of another day', (d) => (d.timestamp = allDayKey('2026-09-02')), 'invalid-obsidian-date'],
    ['an impossible date', (d) => (d.noteDate = '2026-02-30'), 'invalid-obsidian-date'],
    ['a date from an unknown place', (d) => (d.dateSource = 'guess'), 'invalid-obsidian-date'],
    ['an unknown properties state', (d) => (d.propertiesState = 'partial'), 'invalid-obsidian-properties'],
    ['properties that are not a list', (d) => (d.properties = {}), 'invalid-list'],
    ['properties kept from invalid YAML', (d) => (d.propertiesState = 'invalid'), 'invalid-obsidian-properties'],
    ['a property that is not an object', (d) => (d.properties = ['date']), 'invalid-object'],
    ['a property without a name', (d) => (d.properties[0].name = ''), 'empty-key'],
    ['two properties with one name', (d) => (d.properties[2].name = 'date'), 'duplicate-obsidian-property'],
    ['a property of an unknown type', (d) => (d.properties[0].type = 'time'), 'invalid-obsidian-properties'],
    ['tags that are not a list', (d) => (d.tags = 'project'), 'invalid-list'],
    ['a tag that is not an object', (d) => (d.tags = ['project']), 'invalid-object'],
    ['an empty tag', (d) => (d.tags[0].tag = ''), 'empty-key'],
    ['a tag from an unknown place', (d) => (d.tags[1].origin = 'title'), 'invalid-obsidian-origin'],
    ['links that are not a list', (d) => (d.links = null), 'invalid-list'],
    ['a link that is not an object', (d) => (d.links = ['[[Other note]]']), 'invalid-object'],
    ['a link without a target', (d) => (d.links[0].target = ''), 'empty-key'],
    ['a subpath that is not text', (d) => (d.links[0].subpath = 1), 'invalid-text'],
    ['a display text that is not text', (d) => (d.links[0].display = false), 'invalid-text'],
    ['an embed flag that is not a boolean', (d) => (d.links[1].embed = 'yes'), 'invalid-obsidian-link'],
    ['a link from an unknown place', (d) => delete d.links[0].origin, 'invalid-obsidian-origin'],
    ['a removal date that is not an integer', (d) => (d.removedAt = 'today'), 'invalid-date'],
    ['a removal without a reason', (d) => (d.removedAt = 500), 'invalid-obsidian-removal'],
    [
      'a removal for an unknown reason',
      (d) => ((d.removedAt = 500), (d.removedReason = 'deleted')),
      'invalid-obsidian-removal',
    ],
    ['a reason without a removal', (d) => (d.removedReason = 'missing'), 'invalid-obsidian-removal'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });
});
