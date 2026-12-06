import { it, expect } from 'vitest';
import { mapDriveFile } from './source-mapper';

it('bounds hostile Drive metadata, refuses a foreign link and never maps file bytes', () => {
  const mapped = mapDriveFile({
    id: 'doc-1',
    name: 'Report\u0000'.repeat(200),
    mimeType: 'application/pdf',
    description: 'private\n'.repeat(1000),
    owners: [{ displayName: 'Owner\u0000', emailAddress: 'owner@example.com' }],
    webViewLink: 'https://evil.example/steal',
    size: '999999999999999999999999999999',
  });
  expect(mapped.title?.length).toBeLessThanOrEqual(512);
  expect(mapped.title).not.toContain('\u0000');
  expect(mapped.description?.length).toBeLessThanOrEqual(4096);
  expect(mapped.webViewLink).toBe('https://drive.google.com/open?id=doc-1');
  expect(mapped.size).toBeNull();
  expect(mapped.body).toBe('');
  expect(mapped.bodyStatus).toBe('not-downloaded');
  expect(JSON.stringify(mapped)).not.toContain('evil.example');
});
