import { describe, expect, it } from 'vitest';
import { fixturePayload } from '../../index/testing/sourceFixture';
import { SOURCE_KINDS } from '../kinds';
import { validateBasePayload } from './base';
import { refusal, variant, type Edit } from './testing';

const gmail = fixturePayload('m1', 'gmail');
const check = (edit: Edit, payload: object = gmail): string | null =>
  refusal(() => validateBasePayload(variant(payload, edit), 'gmail'));

describe('validateBasePayload (the checks every kind shares)', () => {
  it.each(SOURCE_KINDS)('accepts the %s acceptance fixture', (kind) => {
    expect(refusal(() => validateBasePayload(variant(fixturePayload('a', kind)), kind))).toBeNull();
  });

  it('accepts a payload with a preview, a deep link and a provider revision', () => {
    const optional: Edit = (d) => Object.assign(d, { preview: 'Hello', deepLink: 'message:1', providerRevision: '7' });
    expect(check(optional)).toBeNull();
  });

  it('accepts Markdown only from Obsidian (D96), and HTML or text from every other kind', () => {
    const obsidian = fixturePayload('o1', 'obsidian');
    expect(refusal(() => validateBasePayload(variant(obsidian), 'obsidian'))).toBeNull();
    expect(
      refusal(() =>
        validateBasePayload(
          variant(obsidian, (d) => (d.bodyFormat = 'text')),
          'obsidian',
        ),
      ),
    ).toBe('invalid-format');
    expect(check((d) => (d.bodyFormat = 'html'))).toBeNull();
    expect(check((d) => (d.bodyFormat = 'markdown'))).toBe('invalid-format');
  });

  it('refuses what is not a plain JSON object before anything else', () => {
    for (const value of [null, 'payload', 1, [gmail]])
      expect(refusal(() => validateBasePayload(value, 'gmail'))).toBe('invalid-object');
    expect(refusal(() => validateBasePayload(new Date(0), 'gmail'))).toBe('invalid-object');
    expect(refusal(() => validateBasePayload({ ...gmail, at: Number.NaN }, 'gmail'))).toBe('invalid-number');
    let deep: unknown = 'leaf';
    for (let level = 0; level < 40; level++) deep = [deep];
    expect(refusal(() => validateBasePayload({ ...gmail, deep }, 'gmail'))).toBe('json-depth');
  });

  it.each<[string, Edit, string]>([
    ['another kind than the account', (d) => (d.source = 'apple-mail'), 'source-mismatch'],
    ['an empty native key', (d) => (d.nativeKey = ''), 'empty-key'],
    ['a native key that is not text', (d) => (d.nativeKey = 1), 'invalid-text'],
    ['an unknown context', (d) => (d.context = 'home'), 'invalid-context'],
    ['a missing context', (d) => delete d.context, 'invalid-context'],
    ['a title that is not text', (d) => (d.title = 1), 'invalid-text'],
    ['a timestamp that is not an integer', (d) => (d.timestamp = 1.5), 'invalid-date'],
    ['a body that is not text', (d) => (d.body = null), 'invalid-text'],
    ['an unknown body format', (d) => (d.bodyFormat = 'rtf'), 'invalid-format'],
    ['an unknown body state', (d) => (d.bodyStatus = 'missing'), 'invalid-body-state'],
    ['a pre-cleaned body that bypasses the converter', (d) => (d.bodyMd = 'Hello'), 'clean-body-bypass'],
    ['a preview that is not text', (d) => (d.preview = null), 'invalid-text'],
    ['a deep link that is not text', (d) => (d.deepLink = 1), 'invalid-text'],
    ['a provider revision that is not text', (d) => (d.providerRevision = 7), 'invalid-text'],
  ])('refuses %s', (_case, edit, code) => {
    expect(check(edit)).toBe(code);
  });

  it('accepts a missing title and timestamp as null', () => {
    expect(check((d) => ((d.title = null), (d.timestamp = null)))).toBeNull();
  });
});
