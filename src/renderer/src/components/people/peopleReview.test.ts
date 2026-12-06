/** restructure-people-three-tabs task 12: the keyboard answers and the result line of the Review card. */
import { describe, expect, it } from 'vitest';
import { resultLine, reviewAnswerKey } from './peopleReview';

const key = (k: string, over: Partial<{ tag: string; editable: boolean; isComposing: boolean; meta: boolean }> = {}) =>
  reviewAnswerKey({
    key: k,
    isComposing: over.isComposing ?? false,
    metaKey: over.meta ?? false,
    ctrlKey: false,
    altKey: false,
    target: over.tag
      ? ({ tagName: over.tag, isContentEditable: over.editable ?? false } as unknown as EventTarget)
      : null,
  });

describe('reviewAnswerKey', () => {
  it('maps A, S, V and M to the four answers, in either case', () => {
    expect(key('a')).toBe('person');
    expect(key('A')).toBe('person');
    expect(key('s')).toBe('existing');
    expect(key('v')).toBe('service');
    expect(key('M')).toBe('muted');
    expect(key('x')).toBeNull();
  });
  it('ignores a key typed into a field, during composition or with a modifier', () => {
    expect(key('s', { tag: 'INPUT' })).toBeNull();
    expect(key('s', { tag: 'TEXTAREA' })).toBeNull();
    expect(key('s', { tag: 'SELECT' })).toBeNull();
    expect(key('s', { tag: 'DIV', editable: true })).toBeNull();
    expect(key('s', { isComposing: true })).toBeNull();
    expect(key('a', { meta: true })).toBeNull();
    expect(key('s', { tag: 'BUTTON' })).toBe('existing');
  });
});

describe('resultLine', () => {
  const everyone = { level: 'priorities' as const, source: { kind: 'everyone' as const } };
  it('names the level and its source with no Group', () => {
    expect(resultLine('Dana Whitfield', everyone, null)).toEqual({
      level: 'priorities',
      text: "Dana's messages will reach you: By priority, from Everyone else.",
    });
  });
  it('uses the Group when it is more attentive, and keeps the inherited level when it is not', () => {
    expect(resultLine('Dana Whitfield', everyone, { name: 'Family', level: 'always' })).toEqual({
      level: 'always',
      text: "Dana's messages will reach you: Always, from Family.",
    });
    expect(
      resultLine(
        'Dana Whitfield',
        { level: 'always', source: { kind: 'favorites' } },
        { name: 'Vendors', level: 'never' },
      ),
    ).toEqual({ level: 'always', text: "Dana's messages will reach you: Always, from Favorites." });
  });
  it('keeps a personal choice and Favorites ahead of any Group, as the precedence owner does', () => {
    expect(
      resultLine(
        'Dana Whitfield',
        { level: 'never', source: { kind: 'personal' } },
        { name: 'Family', level: 'always' },
      ),
    ).toEqual({ level: 'never', text: "Dana's messages will stay muted: Never, from a personal choice." });
    expect(
      resultLine(
        'Dana Whitfield',
        { level: 'priorities', source: { kind: 'favorites' } },
        { name: 'Family', level: 'always' },
      ),
    ).toEqual({ level: 'priorities', text: "Dana's messages will reach you: By priority, from Favorites." });
    // Between an existing Group and the chosen one, the more attentive applies.
    expect(
      resultLine(
        'Dana Whitfield',
        { level: 'priorities', source: { kind: 'group', groupId: 'g', name: 'Book club', rank: 1 } },
        { name: 'Family', level: 'always' },
      ).text,
    ).toBe("Dana's messages will reach you: Always, from Family.");
  });
  it('says muted for Never, and works without a name', () => {
    expect(resultLine('', everyone, { name: 'Vendors', level: 'never' }).text).toBe(
      "This person's messages will stay muted: Never, from Vendors.",
    );
  });
});
