/** restructure-people-three-tabs D1: the one People route, its three tab values and the earlier addresses. */
import { describe, expect, it } from 'vitest';
import { legacyPeopleRedirect, peopleHref, resolvePeopleLocation } from './peopleLocation';

const at = (search: string, count: number | null = null) => resolvePeopleLocation(new URLSearchParams(search), count);

describe('resolvePeopleLocation', () => {
  it('an explicit view wins', () => {
    expect(at('view=review')).toMatchObject({ tab: 'review' });
    expect(at('view=attention')).toMatchObject({ tab: 'attention', rules: 'people', focus: null });
    expect(at('view=attention&rules=messages')).toMatchObject({ tab: 'attention', rules: 'messages' });
    expect(at('view=all')).toMatchObject({ tab: 'all', list: 'people' });
    expect(at('view=all&list=groups')).toMatchObject({ tab: 'all', list: 'groups' });
  });

  it('an address with a scope and no view opens All contacts', () => {
    for (const scope of ['group=g1', 'query=ana', 'filter=services', 'order=recent', 'list=groups'])
      expect(at(scope, 15).tab).toBe('all');
  });

  it('an address with no view and no scope opens Review only when a decision is known to wait', () => {
    expect(at('', 15).tab).toBe('review');
    expect(at('', 0).tab).toBe('all');
    expect(at('', null).tab).toBe('all');
    expect(at('view=nonsense', 15).tab).toBe('review');
    expect(at('view=nonsense', null).tab).toBe('all');
  });

  it('reads the focus of Manage attention and ignores a malformed one', () => {
    expect(at('view=attention&focus=contact:c-1').focus).toEqual({ kind: 'contact', id: 'c-1' });
    expect(at('view=attention&focus=group:imported:google-contacts:a%3Ab:g').focus).toEqual({
      kind: 'group',
      id: 'imported:google-contacts:a:b:g',
    });
    for (const bad of ['focus=contact:', 'focus=person:c1', 'focus=c1', 'focus='])
      expect(at(`view=attention&${bad}`).focus).toBeNull();
    // A focus belongs to the board only.
    expect(at('view=all&focus=contact:c-1').focus).toBeNull();
  });

  it('falls back to the default view and list for unknown values', () => {
    expect(at('view=attention&rules=groups').rules).toBe('people');
    expect(at('view=all&list=cards').list).toBe('people');
  });
});

describe('legacyPeopleRedirect', () => {
  const to = (pathname: string, search = '') => legacyPeopleRedirect(pathname, new URLSearchParams(search));
  it('maps each earlier address to its tab', () => {
    expect(to('/attention-rules')).toBe('/contacts?view=attention');
    expect(to('/attention-rules', 'tab=groups')).toBe('/contacts?view=attention');
    expect(to('/attention-rules', 'tab=people')).toBe('/contacts?view=attention');
    expect(to('/attention-rules', 'tab=messages')).toBe('/contacts?view=attention&rules=messages');
    expect(to('/attention-rules', 'tab=conversations')).toBe('/contacts?view=attention&rules=messages');
    expect(to('/contacts/groups')).toBe('/contacts?view=all&list=groups');
    expect(to('/contacts', 'view=favorites')).toBe('/contacts?view=all&group=favorites');
    expect(to('/contacts', 'view=groups')).toBe('/contacts?view=all&list=groups');
    expect(to('/contacts', 'status=unknown')).toBe('/contacts?view=all&group=unknown');
    expect(to('/contacts', 'status=unknown&query=ana')).toBe('/contacts?view=all&group=unknown&query=ana');
  });

  it('leaves a current address alone', () => {
    expect(to('/contacts')).toBeNull();
    expect(to('/contacts', 'view=all&group=g1')).toBeNull();
    expect(to('/contacts', 'view=attention&rules=messages')).toBeNull();
    expect(to('/contacts/identities')).toBeNull();
    expect(to('/contacts', 'status=known')).toBeNull();
  });
});

describe('peopleHref', () => {
  it('builds the address of a tab, a view and a focus', () => {
    expect(peopleHref({ tab: 'review' })).toBe('/contacts?view=review');
    expect(peopleHref({ tab: 'attention', rules: 'messages' })).toBe('/contacts?view=attention&rules=messages');
    expect(peopleHref({ tab: 'attention', focus: { kind: 'contact', id: 'c 1' } })).toBe(
      '/contacts?view=attention&focus=contact%3Ac+1',
    );
    expect(peopleHref({ tab: 'all', list: 'groups' })).toBe('/contacts?view=all&list=groups');
    expect(peopleHref({ tab: 'all', group: 'favorites' })).toBe('/contacts?view=all&group=favorites');
  });
});
