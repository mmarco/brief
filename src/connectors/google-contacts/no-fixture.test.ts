import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

it('keeps People doubles out of production and has no Google Contacts fixture switch', () => {
  // Main's source wiring (index.ts and the modules it was split into, task 15.1).
  for (const file of [
    'src/main/index.ts',
    'src/main/sourceBackfill.ts',
    'src/main/sourceControl.ts',
    'src/main/ipc/compose.ts',
    'src/main/workers/backfill-worker.ts',
    'src/connectors/google-contacts/browser/client.ts',
    'src/connectors/google-contacts/source-connector.ts',
  ]) {
    const source = readFileSync(join(process.cwd(), file), 'utf8');
    expect(source).not.toContain('BRIEF_GOOGLE_CONTACTS_FIXTURE');
    expect(source).not.toMatch(/from\s+['"][^'"]*google-contacts\/[^'"]*(?:test-fixtures|\/testing\/)[^'"]*['"]/);
  }
});
