import { expect, it } from 'vitest';
import { INBOX_LIST_VISIT, INBOX_VIEW_OPTIONS, inboxViewOfPath, inboxViewPath } from './inboxViews';

// Value: protects=the View selector and the sidebar read one list of views in the spec order (inbox-filters "Inbox
// views open from the toolbar"); fails_when=a view is missing, out of order or renamed, or Unread or Starred returns as a
// view; why_new=compact-inbox-density 1.1, move-unread-starred-to-filters 3.4
it('lists the three views in order, with no count for All', () => {
  expect(INBOX_VIEW_OPTIONS.map((o) => o.label)).toEqual(['All', 'Threads', 'Drafts & Sent']);
  expect(INBOX_VIEW_OPTIONS[0]!.key).toBeNull();
  expect(INBOX_VIEW_OPTIONS.find((o) => o.view === 'drafts')?.also).toBe('sent');
  expect(INBOX_LIST_VISIT).toEqual({ listVisit: true, focusList: true });
});

// Value: protects=All and Unread carry the People and Attachments filters between them, and the other views drop
// them (harmonize-inbox-view-controls D10); fails_when=a move to Unread loses the Contact or Starred keeps it;
// why_new=compact-inbox-density 1.1
it('carries the People and Attachments filters between All and Unread only', () => {
  expect(inboxViewPath('unread', 'all', '?contact=c1&attachments=1')).toBe('/inbox/unread?contact=c1&attachments=1');
  expect(inboxViewPath('all', 'unread', '?only=email&contact=c1')).toBe('/inbox?contact=c1');
  expect(inboxViewPath('starred', 'all', '?contact=c1')).toBe('/inbox/starred');
  expect(inboxViewPath('unread', 'starred', '?contact=c1')).toBe('/inbox/unread');
  expect(inboxViewPath('all', null, '?contact=c1')).toBe('/inbox');
});

it('maps Inbox paths to their views', () => {
  expect(inboxViewOfPath('/inbox')).toBe('all');
  expect(inboxViewOfPath('/inbox/sent')).toBe('sent');
  expect(inboxViewOfPath('/inbox/drafts')).toBe('drafts');
  expect(inboxViewOfPath('/inbox/nope')).toBeNull();
  expect(inboxViewOfPath('/today')).toBeNull();
});
