/**
 * The pure parts of the iCloud item-link probe (`scripts/lib/browserSessionCheck/appleLinks.ts`): address shapes that
 * hold no value, the request guard that keeps every page read-only, and the item and candidate rules.
 */
import { describe, expect, it } from 'vitest';
import {
  addressItem,
  decodedShapes,
  base64Token,
  candidateLinks,
  encodeLike,
  firstOfEach,
  guardRequest,
  idKindsIn,
  indexOf,
  maskToken,
  normalizeText,
  routeString,
  selectedItem,
  uniqueItems,
  urlShape,
  type LinkItem,
} from '../scripts/lib/browserSessionCheck/appleLinks';
import { linkApps } from '../scripts/browser-session-check';

const DOMAINS = ['icloud.com', 'apple.com'];
const NOTE = 'A1b2C3d4-E5f6-4789-9abc-def012345678';
const item = (needles: string[], ids: Array<[string, string]>, safe = true): LinkItem => ({
  needles,
  ids: ids.map(([kind, value]) => ({ kind, value })),
  safe,
});

describe('urlShape', () => {
  const index = new Map([[NOTE, 'note_record']]);

  it('keeps route words and masks every other token with its class, length and id kind', () => {
    expect(urlShape(`https://www.icloud.com/notes/${NOTE}`, index, DOMAINS)).toBe(
      'www.icloud.com/notes/<uuid36=note_record>',
    );
    expect(urlShape('https://www.icloud.com/mail/', index, DOMAINS)).toBe('www.icloud.com/mail/');
  });

  it('masks names, titles and addresses in the path, the query and the hash', () => {
    const shape = urlShape(
      'https://www.icloud.com/notes/Groceries%20for%20Ann?who=ann@example.com#Secret%20plan/inbox',
      index,
      DOMAINS,
    );
    expect(shape).toBe('www.icloud.com/notes/<text17>?who=<enc15>#<text11>/inbox');
    for (const word of ['Groceries', 'Ann', 'ann', 'example', 'Secret', 'plan']) expect(shape).not.toContain(word);
  });

  it('marks an id inside a longer token and masks a host outside the provider', () => {
    expect(urlShape(`https://other.example/x/note-${NOTE}`, index, DOMAINS)).toBe('<host>/<id1>/<id41~note_record>');
  });

  it('masks a query key that is not a plain name', () => {
    expect(urlShape('https://www.icloud.com/calendar/?123456=1', index, DOMAINS)).toBe(
      'www.icloud.com/calendar/?<key>=<n1>',
    );
  });

  it('maskToken lower-cases a route word and masks digits', () => {
    expect(maskToken('INBOX', index)).toBe('inbox');
    expect(maskToken('20261208', index)).toBe('<n8>');
  });
});

describe('idKindsIn', () => {
  it('finds a whole-token id and a long id inside a token, never a short id inside a token', () => {
    const ids = [
      { kind: 'mail_uid', value: '42' },
      { kind: 'note_record', value: NOTE },
    ];
    expect(idKindsIn('https://www.icloud.com/mail/#/inbox/42', ids)).toEqual(['mail_uid']);
    expect(idKindsIn('https://www.icloud.com/mail/#/inbox/1423', ids)).toEqual([]);
    expect(idKindsIn(`https://www.icloud.com/notes/x${encodeURIComponent(NOTE)}`, ids)).toEqual(['note_record']);
  });
});

describe('guardRequest', () => {
  const mail = 'https://p131-mccgateway.icloud.com/mailws2/v1';

  it('lets out the Mail reads and aborts every other Mail call', () => {
    expect(guardRequest({ method: 'POST', url: `${mail}/geqs/query`, postData: '{}' }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url: `${mail}/thread/get`, postData: '{}' }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url: `${mail}/message/flag`, postData: '{}' })).toEqual({
      allow: false,
      service: 'mail',
    });
    expect(guardRequest({ method: 'POST', url: `${mail}/draft/send`, postData: '{}' }).allow).toBe(false);
    expect(guardRequest({ method: 'GET', url: `${mail}/message/download?guid=x`, postData: null }).allow).toBe(false);
  });

  it('lets out a Mail message/get only with dontMarkAsRead true', () => {
    const url = `${mail}/message/get`;
    expect(guardRequest({ method: 'POST', url, postData: '{"dontMarkAsRead": true}' }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url, postData: '{"dontMarkAsRead":false}' }).allow).toBe(false);
    expect(guardRequest({ method: 'POST', url, postData: null }).allow).toBe(false);
  });

  it('lets out reads of Contacts, Calendar and Notes and aborts their writes', () => {
    const contacts = 'https://p131-contactsws.icloud.com';
    const calendar = 'https://p131-calendarws.icloud.com';
    const notes = 'https://p131-ckdatabasews.icloud.com/database/1/com.apple.notes/production/private';
    expect(guardRequest({ method: 'GET', url: `${contacts}/co/startup`, postData: null }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url: `${contacts}/co/changeset`, postData: '{}' }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url: `${contacts}/co/contacts/card/`, postData: '{}' }).allow).toBe(false);
    expect(guardRequest({ method: 'GET', url: `${calendar}/ca/events/`, postData: null }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url: `${calendar}/ca/events/x`, postData: '{}' }).allow).toBe(false);
    expect(guardRequest({ method: 'POST', url: `${notes}/changes/zone`, postData: '{}' }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url: `${notes}/records/lookup`, postData: '{}' }).allow).toBe(true);
    expect(guardRequest({ method: 'POST', url: `${notes}/records/modify`, postData: '{}' })).toEqual({
      allow: false,
      service: 'notes',
    });
  });

  it('lets out the session check and aborts other writes on the provider', () => {
    expect(
      guardRequest({ method: 'POST', url: 'https://setup.icloud.com/setup/ws/1/validate', postData: '' }).allow,
    ).toBe(true);
    expect(
      guardRequest({ method: 'POST', url: 'https://p131-keyvalueservice.icloud.com/json/sync', postData: '{}' }),
    ).toEqual({ allow: true, service: 'shell' });
    expect(
      guardRequest({ method: 'POST', url: 'https://p131-keyvalueservice.icloud.com/json/put', postData: '{}' }),
    ).toEqual({ allow: false, service: 'other' });
    expect(guardRequest({ method: 'POST', url: 'https://www.icloud.com/reportStats', postData: '{}' }).allow).toBe(
      false,
    );
    expect(guardRequest({ method: 'GET', url: 'https://www.icloud.com/notes/', postData: null }).allow).toBe(true);
  });
});

describe('items and candidates', () => {
  it('normalizes text as the page compares it', () => {
    expect(normalizeText('  Team\n  Lunch ')).toBe('team lunch');
  });

  it('keeps only items with a needle of 3 characters or more that no other item has', () => {
    const a = item(['plan'], [['note_record', 'r1']]);
    const twin1 = item(['same'], [['note_record', 'r2']]);
    const twin2 = item(['same'], [['note_record', 'r3']]);
    const short = item(['ab'], [['note_record', 'r4']]);
    expect(uniqueItems([a, twin1, twin2, short])).toEqual([a]);
  });

  it('leaves short digit ids out of the address index', () => {
    const index = indexOf([
      item(
        ['x'],
        [
          ['mail_uid', '42'],
          ['mail_thread', 'T-abc'],
        ],
      ),
    ]);
    expect([...index.entries()]).toEqual([['T-abc', 'mail_thread']]);
  });

  it('builds the observed pattern for another item and the fixed guesses of the app', () => {
    const a = item(['a'], [['note_record', 'RecordAAAA']]);
    const c = item(['c'], [['note_record', 'RecordCCCC']]);
    expect(
      candidateLinks('notes', 'https://www.icloud.com/notes/', c, {
        url: 'https://www.icloud.com/notes/#/RecordAAAA',
        item: a,
      }),
    ).toEqual([
      { label: 'pattern_note_record', url: 'https://www.icloud.com/notes/#/RecordCCCC' },
      { label: 'path_note_record', url: 'https://www.icloud.com/notes/RecordCCCC' },
      { label: 'hash_note_record', url: 'https://www.icloud.com/notes/#RecordCCCC' },
    ]);
  });

  it('reads the app list of the environment', () => {
    expect(linkApps(undefined, ['notes'])).toEqual(['notes']);
    expect(linkApps('calendar, mail,unknown', ['notes'])).toEqual(['mail', 'calendar']);
    expect(linkApps('', ['notes'])).toEqual([]);
  });
});

describe('base64 address tokens', () => {
  const index = new Map([[NOTE, 'note_record']]);
  const token = Buffer.from(`Note/${NOTE}`).toString('base64');

  it('decodes a base64 token of text and refuses one of binary bytes or plain words', () => {
    expect(base64Token(token)?.text).toBe(`Note/${NOTE}`);
    expect(base64Token(Buffer.from([0, 1, 2, 250, 251, 252, 3, 4, 5, 6, 7, 8]).toString('base64'))).toBeNull();
    expect(base64Token('short')).toBeNull();
  });

  it('marks the id kind inside the decoded text and never prints the text', () => {
    const shape = urlShape(`https://www.icloud.com/notes/note/${encodeURIComponent(token)}`, index, DOMAINS);
    expect(shape).toMatch(/^www\.icloud\.com\/notes\/note\/<(enc|id)\d+\^b64~note_record>$/);
    expect(idKindsIn(`https://www.icloud.com/notes/note/${token}`, [{ kind: 'note_record', value: NOTE }])).toEqual([
      'note_record',
    ]);
  });

  it('encodes in the same base64 form and builds the base64 pattern for another item', () => {
    const urlSafeToken = Buffer.from('Note>>>???xyz').toString('base64url');
    const urlSafe = base64Token(urlSafeToken)!;
    expect(urlSafe).toMatchObject({ text: 'Note>>>???xyz', urlSafe: true, padded: false });
    expect(encodeLike('Note>>>???xyz', urlSafe)).toBe(urlSafeToken);
    const a = item(['a'], [['note_record', NOTE]]);
    const other = 'B1b2C3d4-E5f6-4789-9abc-def012345678';
    const c = item(['c'], [['note_record', other]]);
    const links = candidateLinks('notes', 'https://www.icloud.com/notes/', c, {
      url: `https://www.icloud.com/notes/note/${token}`,
      item: a,
    });
    expect(links[0]).toEqual({
      label: 'pattern_b64',
      url: `https://www.icloud.com/notes/note/${Buffer.from(`Note/${other}`).toString('base64')}`,
    });
  });

  it('shows the decoded text of a base64 token as a masked shape', () => {
    expect(decodedShapes(`https://www.icloud.com/notes/note/${token}`, index)).toEqual(['note/<uuid36=note_record>']);
  });

  it('keeps the first item of each title', () => {
    const one = item(['standup'], [['event_guid', 'g1']]);
    const two = item(['standup'], [['event_guid', 'g2']]);
    const three = item(['review'], [['event_guid', 'g3']]);
    expect(firstOfEach([one, two, three])).toEqual([one, three]);
  });
});

describe('the selected item and the item of an address', () => {
  const short = item(['plan'], [['note_record', 'RecordPPPP']]);
  const long = item(['plan for q3'], [['note_record', 'RecordQQQQ']]);
  const other = item(['groceries'], [['note_record', 'RecordGGGG']]);

  it('drops an item whose texts are all inside another item texts', () => {
    expect(uniqueItems([short, long, other])).toEqual([long, other]);
  });

  it('picks the item with the most text among the items that a selected row shows', () => {
    expect(selectedItem(['plan for q3 tuesday'], [short, long, other])).toBe(long);
    expect(selectedItem(['groceries milk'], [short, long, other])).toBe(other);
    expect(selectedItem(['nothing here'], [short, long, other])).toBeNull();
  });

  it('names the item whose own id is in the address', () => {
    expect(addressItem('https://www.icloud.com/notes/RecordGGGG', [short, long, other])).toBe(other);
    expect(addressItem('https://www.icloud.com/notes/', [short, long, other])).toBeNull();
  });

  it('keeps a route string of static code only', () => {
    expect(routeString('/notes/note/:noteId')).toBe('/notes/note/:noteId');
    expect(routeString('/mail/ Ann Smith')).toBeNull();
  });
});
