import { describe, expect, it } from 'vitest';
import { fileCitationId, parseFileCitationId } from './fileCitation';

describe('file citation identity', () => {
  it('round trips an opaque file revision and page without confusing a replacement', () => {
    const id = fileCitationId('added:a/b', 'rev:2', 3);
    expect(parseFileCitationId(id)).toEqual({ id: 'added:a/b', revision: 'rev:2', page: 3 });
    expect(id).not.toBe(fileCitationId('added:a/b', 'rev:3', 3));
    expect(id).not.toBe(fileCitationId('added:a/b', 'rev:2', 4));
  });

  it('rejects malformed or invented pages', () => {
    expect(parseFileCitationId('file:a:b:0')).toBeNull();
    expect(parseFileCitationId('file:a:b:1.5')).toBeNull();
    expect(parseFileCitationId('file:%ZZ:b:1')).toBeNull();
  });
});
