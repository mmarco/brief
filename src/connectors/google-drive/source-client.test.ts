import { describe, expect, it } from 'vitest';
import { GoogleDriveError, parseDriveFile } from './source-client';
import { mapDriveFile } from './source-mapper';

// Value: protects=a Drive file whose name is empty is imported, as the mapper allows, and does not stop the page;
// fails_when=the parser refuses what the mapper maps; why_new=make-source-imports-resilient 7.2; seam=none
describe('parseDriveFile', () => {
  it('accepts a file with an empty name, which maps to "Untitled file"', () => {
    const file = parseDriveFile({ id: 'f1', name: '', mimeType: 'application/pdf' });
    expect(file.name).toBe('');
    expect(mapDriveFile(file).title).toBe('Untitled file');
  });

  it('still refuses a file with no id, no type, or a name that is not text', () => {
    for (const value of [
      { name: 'A', mimeType: 'application/pdf' },
      { id: 'f1', name: 'A' },
      { id: 'f1', name: 7, mimeType: 'application/pdf' },
    ])
      expect(() => parseDriveFile(value)).toThrow(GoogleDriveError);
  });
});
