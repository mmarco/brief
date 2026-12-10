import { describe, expect, it } from 'vitest';
import { contactGroupsUrl, parseContactGroupsPage } from './groups-client';

describe('Google contact groups page', () => {
  it('asks for a bounded native page with the group fields only', () => {
    const parsed = new URL(contactGroupsUrl({ pageToken: 'next' }));
    expect(parsed.origin + parsed.pathname).toBe('https://people.googleapis.com/v1/contactGroups');
    expect(Object.fromEntries(parsed.searchParams)).toEqual({
      pageSize: '500',
      groupFields: 'groupType,name,metadata,memberCount',
      pageToken: 'next',
    });
  });

  it('reads a native page and preserves group identity across names', () => {
    expect(
      parseContactGroupsPage({
        contactGroups: [
          {
            resourceName: 'contactGroups/work-a',
            name: 'Clients',
            groupType: 'USER_CONTACT_GROUP',
            memberCount: 4,
            metadata: { updateTime: '2026-10-01T00:00:00Z' },
          },
          {
            resourceName: 'contactGroups/work-b',
            name: 'Clients',
            groupType: 'USER_CONTACT_GROUP',
            memberCount: 0,
            metadata: { updateTime: '2026-10-02T00:00:00Z' },
          },
          { resourceName: 'contactGroups/starred', name: 'Starred', groupType: 'SYSTEM_CONTACT_GROUP' },
          { resourceName: 'contactGroups/removed', metadata: { deleted: true } },
        ],
        nextPageToken: 'more',
      }),
    ).toEqual({
      contactGroups: [
        {
          resourceName: 'contactGroups/work-a',
          name: 'Clients',
          groupType: 'USER_CONTACT_GROUP',
          memberCount: 4,
          metadata: { deleted: false, updateTime: '2026-10-01T00:00:00Z' },
        },
        {
          resourceName: 'contactGroups/work-b',
          name: 'Clients',
          groupType: 'USER_CONTACT_GROUP',
          memberCount: 0,
          metadata: { deleted: false, updateTime: '2026-10-02T00:00:00Z' },
        },
        {
          resourceName: 'contactGroups/starred',
          name: 'Starred',
          groupType: 'SYSTEM_CONTACT_GROUP',
          memberCount: null,
          metadata: { deleted: false, updateTime: null },
        },
        {
          resourceName: 'contactGroups/removed',
          name: null,
          groupType: null,
          memberCount: null,
          metadata: { deleted: true, updateTime: null },
        },
      ],
      nextPageToken: 'more',
    });
  });

  it('returns an explicitly empty complete page without inventing memberships', () => {
    expect(parseContactGroupsPage({})).toEqual({ contactGroups: [], nextPageToken: null });
  });

  it('rejects an error or unrecognized body', () => {
    for (const body of [{ error: { message: 'upstream failure' } }, { unexpected: 'value' }])
      expect(() => parseContactGroupsPage(body)).toThrow('google-contacts-invalid-response');
  });

  it('rejects invalid native member counts rather than publishing a false provider total', () => {
    for (const memberCount of [-1, 1.5, '3', null])
      expect(() =>
        parseContactGroupsPage({
          contactGroups: [
            { resourceName: 'contactGroups/work', name: 'Work', groupType: 'USER_CONTACT_GROUP', memberCount },
          ],
        }),
      ).toThrow('google-contacts-invalid-response');
  });

  it('rejects malformed native pages so the caller cannot publish a partial snapshot', () => {
    const malformed = [
      { contactGroups: {} },
      { contactGroups: [{ resourceName: 'people/wrong', name: 'Clients' }] },
      { contactGroups: [{ resourceName: 'contactGroups/one', name: 'Clients', metadata: { deleted: 'yes' } }] },
      { contactGroups: [{ resourceName: 'contactGroups/one', name: 'Clients' }], nextPageToken: '' },
      { contactGroups: Array.from({ length: 501 }, (_, i) => ({ resourceName: `contactGroups/${i}`, name: 'A' })) },
    ];
    for (const body of malformed)
      expect(() => parseContactGroupsPage(body)).toThrow('google-contacts-invalid-response');
  });

  it('rejects a live group whose requested native type is missing', () => {
    expect(() =>
      parseContactGroupsPage({ contactGroups: [{ resourceName: 'contactGroups/work', name: 'Work' }] }),
    ).toThrow('google-contacts-invalid-response');
  });
});
