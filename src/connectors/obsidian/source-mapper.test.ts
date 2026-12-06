import { describe, expect, it } from 'vitest';
import { validatePayload } from '../../source/contract';
import { allDayKey } from '../../shared/web/allDayDate';
import { mapObsidianNote, type NoteFileFacts } from './source-mapper';

const TODAY = Date.parse('2026-09-28T12:00:00Z');
const note = (path: string, text: string, over: Partial<NoteFileFacts> = {}) => {
  const payload = mapObsidianNote({
    accountKey: 'obsidian:/vault',
    nativeKey: 'note:00000000-0000-4000-8000-000000000001',
    context: 'ambiguous',
    path,
    mtimeMs: TODAY,
    birthtimeMs: TODAY - 1000,
    sha256: 'abc',
    read: { state: 'ok', text },
    timeZone: 'America/New_York',
    ...over,
  });
  validatePayload(payload, 'obsidian');
  return payload;
};

describe('Obsidian note fidelity', () => {
  it('stores the file text whole, with title, folder, times and context', () => {
    const text = '---\nstatus: draft\n---\n# Plan\n\n%%private%% Body';
    const p = note('1 Projects/Launch/Plan.md', text, { context: 'work' });
    expect(p).toMatchObject({
      body: text,
      title: 'Plan',
      folder: '1 Projects/Launch',
      path: '1 Projects/Launch/Plan.md',
      context: 'work',
      createdAt: TODAY - 1000,
      modifiedAt: TODAY,
      bodyFormat: 'markdown',
      bodyStatus: 'ok',
      providerRevision: 'abc',
    });
    expect(p.preview).toBe('Plan Body');
    expect(note('Root.md', 'x').folder).toBe('');
  });
  it('reads a highlight and a callout in its preview as words', () => {
    expect(note('m.md', '> [!warning] Deadline\n> Freeze is ==Friday==').preview).toBe('Deadline Freeze is Friday');
  });
  it('keeps typed properties, names as written, and a quoted link among the links', () => {
    const p = note(
      'a.md',
      '---\ndue: 2026-10-01\npriority: 2\ndone: false\nrelated: ["[[Budget]]"]\nStarts At: 2026-10-01T09:30\nMeta: {a: 1}\nempty:\nodd: .inf\n---\nBody',
    );
    expect(p.properties).toEqual([
      { name: 'due', type: 'date', value: '2026-10-01' },
      { name: 'priority', type: 'number', value: 2 },
      { name: 'done', type: 'boolean', value: false },
      { name: 'related', type: 'list', value: ['[[Budget]]'] },
      { name: 'Starts At', type: 'datetime', value: '2026-10-01T09:30' },
      { name: 'Meta', type: 'object', value: { a: 1 } },
      { name: 'empty', type: 'null', value: null },
      { name: 'odd', type: 'text', value: 'Infinity' },
    ]);
    expect(p.propertiesState).toBe('ok');
    expect(p.links).toEqual([{ target: 'Budget', subpath: null, display: null, embed: false, origin: 'property' }]);
  });
  it('keeps a note with invalid YAML importable, its properties marked invalid', () => {
    const text = '---\ntitle: [unclosed\n  - : :\n---\nThe body stays.';
    const p = note('a.md', text);
    expect(p).toMatchObject({ propertiesState: 'invalid', properties: [], body: text, bodyStatus: 'ok' });
    expect(note('b.md', '---\n- a list\n---\nx').propertiesState).toBe('invalid');
    expect(note('c.md', '---\na: 1\na: 2\n---\nx').propertiesState).toBe('invalid');
    expect(note('d.md', 'No properties').propertiesState).toBe('none');
  });
  it('collects tags from the tags property and the body, with their origin', () => {
    const p = note(
      'a.md',
      '---\ntags: [project, "#area/work"]\ntag: solo\n---\nBody #inline #project and `#code` #123',
    );
    expect(p.tags).toEqual([
      { tag: 'project', origin: 'property' },
      { tag: 'area/work', origin: 'property' },
      { tag: 'solo', origin: 'property' },
      { tag: 'inline', origin: 'body' },
      { tag: 'project', origin: 'body' },
    ]);
    expect(note('b.md', '---\ntags: one, two\n---\n').tags.map((t) => t.tag)).toEqual(['one', 'two']);
  });
  it('stores body links and embeds in document order, outside comments and code, and not links to itself', () => {
    const p = note(
      'a.md',
      '[[Plan#Risks|the risks]] ![[diagram.png]] %%[[Hidden]]%% `[[Code]]` [[#Self]] [[Folder/Note]]',
    );
    expect(p.links).toEqual([
      { target: 'Plan', subpath: 'Risks', display: 'the risks', embed: false, origin: 'body' },
      { target: 'diagram.png', subpath: null, display: null, embed: true, origin: 'body' },
      { target: 'Folder/Note', subpath: null, display: null, embed: false, origin: 'body' },
    ]);
  });
  it('keeps plugin syntax as ordinary text', () => {
    const text = 'Status:: active\n- [ ] Ship it 📅 2026-10-01 ⏫\n```dataview\nTABLE file.day\n```';
    const p = note('a.md', text);
    expect(p.body).toBe(text);
    expect(p.properties).toEqual([]);
  });
  it('gives each body status', () => {
    expect(note('empty.md', '').bodyStatus).toBe('source-empty');
    expect(note('props.md', '---\na: 1\n---\n\n').bodyStatus).toBe('source-empty');
    expect(note('cloud.md', '', { read: { state: 'not-downloaded' }, sha256: null })).toMatchObject({
      bodyStatus: 'not-downloaded',
      body: '',
    });
    expect(note('big.md', '', { read: { state: 'failed' }, sha256: null })).toMatchObject({
      bodyStatus: 'failed',
      body: '',
      dateSource: 'modified',
    });
  });
});

describe('Obsidian note date', () => {
  it('property date', () => {
    const p = note('a.md', '---\nDate: 2019-12-10\n---\nBody');
    expect(p).toMatchObject({ noteDate: '2019-12-10', dateSource: 'property', timestamp: allDayKey('2019-12-10') });
  });
  it('Dataview inline field', () => {
    expect(note('a.md', 'Some text\ndate:: 2024-03-12\n')).toMatchObject({
      noteDate: '2024-03-12',
      dateSource: 'inline-field',
    });
  });
  it('bracketed inline field in a sentence', () => {
    expect(note('a.md', 'Met the team [day:: 2023-06-01] in Boston')).toMatchObject({
      noteDate: '2023-06-01',
      dateSource: 'inline-field',
    });
  });
  it('daily note by file name', () => {
    expect(note('Daily/2024-03-12.md', 'x')).toMatchObject({ noteDate: '2024-03-12', dateSource: 'file-name' });
    expect(note('Standup 20240312.md', 'x')).toMatchObject({ noteDate: '2024-03-12', dateSource: 'file-name' });
  });
  it('date and time keeps the day written, whatever the zone', () => {
    for (const timeZone of ['Pacific/Kiritimati', 'Pacific/Pago_Pago', 'UTC'])
      expect(note('a.md', '---\ndate: 2024-03-12T23:30:00-05:00\n---\n', { timeZone })).toMatchObject({
        noteDate: '2024-03-12',
        dateSource: 'property',
      });
  });
  it('invalid or partial dates fall back to the modification day', () => {
    const p = note('Invoice 20241399.md', '---\ndate: 2024-03\n---\n');
    expect(p).toMatchObject({ noteDate: '2026-09-28', dateSource: 'modified' });
    expect(note('a.md', '---\nday: 2024-02-30\n---\n')).toMatchObject({ dateSource: 'modified' });
    // The modification day is the Mac's local day.
    expect(
      note('a.md', 'x', { mtimeMs: Date.parse('2026-09-28T02:00:00Z'), timeZone: 'America/Los_Angeles' }).noteDate,
    ).toBe('2026-09-27');
  });
  it('field inside code is ignored', () => {
    expect(note('a.md', '```\ndate:: 2020-01-01\n```')).toMatchObject({ dateSource: 'modified' });
  });
  it('reads lists, links and properties before inline fields', () => {
    expect(note('a.md', '---\ndate: [2021-05-04, 2022-01-01]\n---\n')).toMatchObject({ noteDate: '2021-05-04' });
    expect(note('a.md', '---\nday: "[[2024-03-12]]"\n---\n')).toMatchObject({ noteDate: '2024-03-12' });
    expect(note('a.md', '---\ndate: "[[Journal#2022-02-02|that day]]"\n---\n')).toMatchObject({
      noteDate: '2022-02-02',
    });
    expect(note('a.md', '---\nDay: 2020-02-02\n---\ndate:: 2021-01-01')).toMatchObject({
      noteDate: '2020-02-02',
      dateSource: 'property',
    });
    expect(note('Ref 20231105 invoice.md', 'x')).toMatchObject({ noteDate: '2023-11-05', dateSource: 'file-name' });
  });
});
