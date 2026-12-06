import { describe, expect, it } from 'vitest';
import { createWorkspace } from './workspace';
import { createRecordHandlers } from './records';
import { createRuntime } from './runtime';

describe('sandbox content', () => {
  it('opens source-specific detail for every inspection source', async () => {
    const workspace = createWorkspace();
    const handlers = createRecordHandlers(
      workspace,
      createRuntime(null, '/test', () => {}),
    );
    for (const record of workspace.records) {
      const detail = await handlers.inspectContent!(record.id);
      expect(detail?.source).toBe(record.source);
      expect(detail?.bodyMd).toBe(workspace.bodies[record.id]);
    }
  });

  it('hides records after deletion and keeps other account records visible', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/test', () => {});
    const handlers = createRecordHandlers(workspace, runtime);
    runtime.write('removedRecordIds', ['sandbox-pricing-anna-email']);
    expect(await handlers.inspectContent!('sandbox-pricing-anna-email')).toBeNull();
    const result = await handlers.listInspectedContent!({ source: 'gmail', accountId: null, limit: 50 });
    expect(result.rows.some((row) => row.id === 'sandbox-pricing-anna-email')).toBe(false);
    expect(result.rows.some((row) => row.accountId === 'sandbox-gmail-personal')).toBe(true);
  });

  it('opens Anna’s original email as HTML and keeps the exact sender identity', async () => {
    const workspace = createWorkspace();
    const handlers = createRecordHandlers(
      workspace,
      createRuntime(null, '/original', () => {}),
    );
    const detail = await handlers.inspectContent!('sandbox-pricing-anna-email');
    expect(detail?.bodyFormat).toBe('html');
    if (detail?.source === 'gmail')
      expect(detail.participants.find((part) => part.role === 'sender')?.address).toBe('anna@lumen.example');
  });

  it('shows every persisted recipient on sent mail', async () => {
    const workspace = createWorkspace();
    const runtime = createRuntime(null, '/sent-detail', () => {});
    const original = workspace.records.find((record) => record.id === 'sandbox-pricing-anna-email')!;
    runtime.write('sent-records', [{ ...original, id: 'sandbox-sent-multi', direction: 'outgoing' as const }]);
    runtime.write('sent-recipient-addresses', { 'sandbox-sent-multi': ['anna@lumen.example', 'dev@lumen.example'] });
    runtime.write('sent-record-contacts', { 'sandbox-sent-multi': ['sandbox-contact-anna', 'sandbox-contact-dev'] });
    const detail = await createRecordHandlers(workspace, runtime).inspectContent!('sandbox-sent-multi');
    if (detail?.source !== 'gmail') throw new Error('Expected sent Gmail detail');
    expect(detail.participants.filter((person) => person.role === 'to').map((person) => person.address)).toEqual([
      'anna@lumen.example',
      'dev@lumen.example',
    ]);
  });
});
