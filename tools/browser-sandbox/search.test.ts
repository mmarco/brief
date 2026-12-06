import { describe, expect, it } from 'vitest';
import { createRuntime } from './runtime';
import { createSearchHandlers } from './search';
import { createWorkspace } from './workspace';

describe('sandbox search', () => {
  it('finds a topic across source kinds and opens exact records', async () => {
    const workspace = createWorkspace();
    const handlers = createSearchHandlers(
      workspace,
      createRuntime(null, '/search', () => {}),
    );
    const result = await handlers.search!('pricing');
    expect(result.sourceHits?.map((hit) => hit.source)).toEqual(
      expect.arrayContaining(['gmail', 'slack', 'google-drive', 'obsidian']),
    );
    expect(result.sourceHits?.every((hit) => workspace.records.some((record) => record.id === hit.recordId))).toBe(
      true,
    );
  });

  it('scopes contact results and excludes deleted records', async () => {
    const workspace = createWorkspace();
    const anna = workspace.contacts.find((contact) => contact.displayName === 'Anna Lopez')!;
    const runtime = createRuntime(null, '/search', () => {});
    const handlers = createSearchHandlers(workspace, runtime);
    runtime.write('removedRecordIds', ['sandbox-pricing-anna-email']);
    const result = await handlers.search!('offsite', { contactId: anna.id });
    expect(result.sourceHits?.some((hit) => hit.recordId === 'sandbox-pricing-anna-email')).toBe(false);
    expect(result.sourceHits?.every((hit) => workspace.recordContacts[hit.recordId]?.includes(anna.id))).toBe(true);
  });

  it('keeps merged Contact records reachable from Search', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/search-merge', () => {});
    const handlers = createSearchHandlers(workspace, runtime);
    runtime.write('contact-aliases', { 'sandbox-contact-mia': 'sandbox-contact-anna' });
    const result = await handlers.search!('refund', { contactId: 'sandbox-contact-anna' });
    expect(result.sourceHits?.some((hit) => hit.recordId === 'sandbox-refund-slack')).toBe(true);
  });

  it('scopes sent mail to every recipient from its persisted contact map', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/sent-search', () => {});
    runtime.write('sent-records', [
      {
        ...workspace.records.find((record) => record.id === 'sandbox-pricing-anna-email')!,
        id: 'sandbox-sent-multi',
        direction: 'outgoing' as const,
      },
    ]);
    runtime.write('sent-record-contacts', { 'sandbox-sent-multi': ['sandbox-contact-anna', 'sandbox-contact-mia'] });
    const handlers = createSearchHandlers(workspace, runtime);
    const result = await handlers.search!('pricing', { contactId: 'sandbox-contact-mia' });
    expect(
      result.sourceHits?.some(
        (hit) => hit.recordId === 'sandbox-sent-multi' && hit.place.people?.names.includes('Mia Park'),
      ),
    ).toBe(true);
  });
});
