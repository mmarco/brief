/** The text of a search result row (search-ask-together): leads, places, people, marked words and the Drive merge. */
import { CURRENT_SOURCE_STATUS } from '../../../shared/web/sourceLifecycle';
import { describe, expect, it } from 'vitest';
import {
  copyTitle,
  markTerms,
  mergeDriveMatches,
  onlinePlace,
  personLine,
  queryTerms,
  rowLead,
  rowPeople,
  rowWhere,
} from './searchRowText';
import type { SearchHit, SearchHitPlace } from '../../../shared/web/types';
import type { DriveOnlineHit } from '../../../shared/web/googleDriveSearch';

const place = (p: Partial<SearchHitPlace>): SearchHitPlace => ({ sender: null, where: null, people: null, ...p });
const hit = (recordId: string, source: SearchHit['source'] = 'gmail'): SearchHit => ({
  recordId,
  accountId: 'a',
  source,
  kind: 'content',
  revision: 1,
  title: recordId,
  timestamp: 1,
  context: 'personal',
  bodyStatus: 'ok',
  allDay: false,
  snippet: '',
  score: 1,
  matchedBy: 'lexical',
  version: null,
  sourceStatus: CURRENT_SOURCE_STATUS,
});
const online = (fileId: string, recordId: string | null = null): DriveOnlineHit => ({
  accountId: 'a',
  fileId,
  recordId,
  title: fileId,
  mimeType: 'x',
  webViewLink: 'https://drive.google.com/x',
  ownerNames: ['Priya Shah'],
  modifiedAt: 1,
});

describe('rowLead', () => {
  it('leads a message with its sender, or You, and never "(no title)"', () => {
    expect(
      rowLead({ source: 'imessage', title: null, place: place({ sender: { self: false, name: 'Dev Patel' } }) }),
    ).toEqual({ lead: 'Dev Patel', separator: ': ' });
    expect(rowLead({ source: 'whatsapp', title: null, place: place({ sender: { self: true, name: '' } }) }).lead).toBe(
      'You',
    );
    expect(rowLead({ source: 'imessage', title: null, place: null }).lead).not.toBe('(no title)');
  });
  // Value: protects=a Slack row reads like a chat (sender, colon, text) and its thread reply's place reads "#design › thread" (basic-search "Slack thread reply"); fails_when=slack leads with its title or the channel place loses its words; why_new=Slack is a new messaging source; seam=none
  it('leads a Slack message with its sender, or You, and names its channel and thread', () => {
    expect(
      rowLead({ source: 'slack', title: '#design', place: place({ sender: { self: false, name: 'Dev Patel' } }) }),
    ).toEqual({ lead: 'Dev Patel', separator: ': ' });
    expect(
      rowLead({ source: 'slack', title: '#design', place: place({ sender: { self: true, name: '' } }) }).lead,
    ).toBe('You');
    const reply = place({ where: { kind: 'label', label: '#design › thread' } });
    expect([rowWhere(reply), rowPeople(reply, 3)]).toEqual(['#design › thread', null]);
    const counted = place({ where: { kind: 'group', name: '#design', firstNames: [], members: 42 } });
    expect([rowWhere(counted), rowPeople(counted, 3)]).toEqual(['#design', '42 people']);
  });
  it('leads everything else with its title and a dash', () => {
    expect(rowLead({ source: 'gmail', title: 'Re: budget v3', place: null })).toEqual({
      lead: 'Re: budget v3',
      separator: ' — ',
    });
  });
});

describe('copyTitle', () => {
  it('names a message by sender and place, and anything else by its title, else the source label', () => {
    expect(
      copyTitle(
        {
          source: 'slack',
          title: null,
          place: place({ sender: { self: false, name: 'Karen Larson' }, where: { kind: 'dm', with: null } }),
        },
        'Slack',
      ),
    ).toBe('Karen Larson · Slack › DM');
    expect(
      copyTitle(
        {
          source: 'imessage',
          title: null,
          place: place({ sender: { self: true, name: '' }, where: { kind: 'dm', with: 'Ana' } }),
        },
        'Messages',
      ),
    ).toBe('You · Messages › DM with Ana');
    expect(copyTitle({ source: 'slack', title: null }, 'Slack')).toBe('Slack');
    expect(copyTitle({ source: 'gmail', title: 'Offsite', place: null }, 'Gmail')).toBe('Offsite');
    expect(copyTitle({ source: 'gmail', title: '', place: null }, 'Gmail')).toBe('Gmail');
  });
});

describe('rowWhere and rowPeople', () => {
  it('reads DM, DM with, a named group with its size, and an unnamed group by first names', () => {
    expect(rowWhere(place({ where: { kind: 'dm', with: null } }))).toBe('DM');
    expect(rowWhere(place({ where: { kind: 'dm', with: 'Ana Ruiz' } }))).toBe('DM with Ana Ruiz');
    const named = place({ where: { kind: 'group', name: 'Lisbon Offsite Crew', firstNames: ['Dev'], members: 6 } });
    expect([rowWhere(named), rowPeople(named, 3)]).toEqual(['Lisbon Offsite Crew', '6 people']);
    expect(
      rowWhere(place({ where: { kind: 'group', name: null, firstNames: ['Ana', 'Dev', 'Priya'], members: 6 } })),
    ).toBe('Ana, Dev, Priya +2');
  });
  it('shortens people to leading names plus +N', () => {
    expect(rowPeople(place({ people: { names: ['Ana Ruiz', 'Dev Patel', 'Priya Shah'], total: 4 } }), 2)).toBe(
      'Ana Ruiz, Dev Patel +2',
    );
    expect(rowPeople(place({}), 2)).toBeNull();
  });
});

describe('markTerms', () => {
  it('marks typed words at word starts, ignoring case, accents and punctuation', () => {
    expect(markTerms('Café budget, BUDGETS and rebudget', 'cafe budget')).toEqual([
      { text: 'Café', marked: true },
      { text: ' ', marked: false },
      { text: 'budget', marked: true },
      { text: ', ', marked: false },
      { text: 'BUDGET', marked: true },
      { text: 'S and rebudget', marked: false },
    ]);
  });
  it('marks the pieces of an identifier the way the engine matches them', () => {
    expect(queryTerms('ana@work.com INV-2041')).toEqual(['work', '2041', 'ana', 'com', 'inv']);
    expect(
      markTerms('Mail ana@work.com', 'ana@work.com')
        .filter((r) => r.marked)
        .map((r) => r.text),
    ).toEqual(['ana', 'work', 'com']);
  });
  it('keeps text whole when nothing is typed or nothing matches', () => {
    expect(markTerms('hello', '')).toEqual([{ text: 'hello', marked: false }]);
    expect(markTerms('hello', 'zz')).toEqual([{ text: 'hello', marked: false }]);
  });
  it('keeps surrogate pairs intact', () => {
    expect(
      markTerms('😀 budget', 'budget')
        .map((r) => r.text)
        .join(''),
    ).toBe('😀 budget');
  });
});

describe('mergeDriveMatches', () => {
  it('marks a local Drive row Google also matched, and appends the rest in order without moving local rows', () => {
    const local = [hit('m1'), hit('drive1', 'google-drive'), hit('m2')];
    const rows = mergeDriveMatches(local, [online('f9'), online('f1', 'drive1'), online('f8')], true);
    expect(rows.map((r) => (r.kind === 'local' ? [r.hit.recordId, r.alsoInFile] : ['online', r.hit.fileId]))).toEqual([
      ['m1', false],
      ['drive1', true],
      ['m2', false],
      ['online', 'f9'],
      ['online', 'f8'],
    ]);
  });
  it('ignores online results for another query and a missing reply', () => {
    expect(mergeDriveMatches([hit('m1')], [online('f1')], false)).toHaveLength(1);
    expect(mergeDriveMatches([hit('m1')], null, true)).toHaveLength(1);
  });
  it('lists an online match by its owners', () => {
    expect(onlinePlace(online('f1')).people).toEqual({ names: ['Priya Shah'], total: 1 });
  });
});

describe('personLine (add-search-source-filters)', () => {
  const now = new Date(2026, 8, 30, 12).getTime();
  const base = { id: 'c', displayName: 'Ana Costa', avatarUri: null, lastInteractionAt: null, contentCount: 12 };
  it('says what matched when it was not the name', () => {
    expect(personLine({ ...base, matched: { kind: 'email', value: 'ana@work.com' } }, now)).toBe('email ana@work.com');
  });
  it('otherwise counts items and dates the last interaction', () => {
    expect(personLine({ ...base, lastInteractionAt: new Date(2026, 2, 4, 9).getTime() }, now)).toBe(
      '12 items · last Mar 4',
    );
    expect(personLine({ ...base, contentCount: 1 }, now)).toBe('1 item');
  });
  it('shows an all-day last interaction as its date', () => {
    expect(personLine({ ...base, lastInteractionAt: Date.UTC(2026, 2, 4), lastInteractionAllDay: true }, now)).toBe(
      '12 items · last Mar 4',
    );
  });
});
