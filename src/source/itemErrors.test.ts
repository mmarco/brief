import { describe, expect, it } from 'vitest';
import { SET_ASIDE_KINDS, SourceItemError } from './itemErrors';
import { describeSyncError, safeSyncError } from '../main/sourceSyncErrors';

// Value: protects=only a known item code can set an item aside, and the item's key never reaches a log or a page;
// fails_when=an account or source code makes a SourceItemError, or the key appears in the safe error;
// why_new=make-source-imports-resilient 1.2; seam=none
describe('SourceItemError', () => {
  it('carries the code, the kind, the key and the container', () => {
    const error = new SourceItemError('outlook-mail-conversation-unavailable', 'thread', 'conv-1', 'inbox');
    expect(error).toMatchObject({
      code: 'outlook-mail-conversation-unavailable',
      itemKind: 'thread',
      itemKey: 'conv-1',
      containerKey: 'inbox',
      name: 'SourceItemError',
    });
    expect(error).toBeInstanceOf(Error);
  });

  it('accepts an item with no key', () => {
    expect(new SourceItemError('gmail-mime-complexity', 'message', null).itemKey).toBeNull();
  });

  it('throws at construction for a code that is not in the table', () => {
    expect(() => new SourceItemError('no-such-code', 'message', 'm-1')).toThrow();
  });

  it('throws at construction for a code whose scope is not item', () => {
    expect(() => new SourceItemError('outlook-mail-unavailable', 'thread', 't-1')).toThrow();
    expect(() => new SourceItemError('sign-in-needed', 'message', 'm-1')).toThrow();
  });

  it('throws at construction for a kind that is not in the list', () => {
    expect(() => new SourceItemError('gmail-mime-complexity', 'page' as never, 'm-1')).toThrow();
  });

  it('gives the scope item through safeSyncError and never the key', () => {
    const error = new SourceItemError('outlook-mail-conversation-unavailable', 'thread', 'secret-key-1', 'box-9');
    const safe = safeSyncError(error);
    expect(safe).toMatchObject({
      scope: 'item',
      code: 'outlook-mail-conversation-unavailable',
      name: 'SourceItemError',
    });
    expect(JSON.stringify(safe)).not.toContain('secret-key-1');
    expect(JSON.stringify(safe)).not.toContain('box-9');
    expect(describeSyncError(error)).not.toContain('secret-key-1');
  });

  it('lists the 13 kinds of the plan', () => {
    expect(SET_ASIDE_KINDS).toHaveLength(13);
  });
});
