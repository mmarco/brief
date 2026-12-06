import { describe, it, expect } from 'vitest';
import { normalizeHandleToE164 } from './normalize.js';

describe('normalizeHandleToE164', () => {
  it.each([
    ['+14155551234', { kind: 'phone', value: '+14155551234' }],
    ['+442071838750', { kind: 'phone', value: '+442071838750' }],
    ['4155551234', { kind: 'phone', value: '+14155551234' }],
    ['(415) 555-1234', { kind: 'phone', value: '+14155551234' }],
    ['415-555-1234', { kind: 'phone', value: '+14155551234' }],
    ['415.555.1234', { kind: 'phone', value: '+14155551234' }],
    ['1-415-555-1234', { kind: 'phone', value: '+14155551234' }],
    ['14155551234', { kind: 'phone', value: '+14155551234' }],
    ['+16174318466(smsfp)', { kind: 'phone', value: '+16174318466' }],
  ])('phone %s with a US region → %j', (input, expected) => {
    expect(normalizeHandleToE164(input, 'US')).toEqual(expected);
  });

  it('reads a local number with the region it is given', () => {
    expect(normalizeHandleToE164('11912345678', 'BR')).toEqual({ kind: 'phone', value: '+5511912345678' });
    expect(normalizeHandleToE164('07712345678', 'GB')).toEqual({ kind: 'phone', value: '+447712345678' });
  });

  it.each([
    ['alice@example.com', { kind: 'email', value: 'alice@example.com' }],
    ['Bob.Smith@Company.CO', { kind: 'email', value: 'bob.smith@company.co' }],
    ['  carol@x.io  ', { kind: 'email', value: 'carol@x.io' }],
    ['5551234567@example.com', { kind: 'email', value: '5551234567@example.com' }],
  ])('email %s → %j', (input, expected) => {
    expect(normalizeHandleToE164(input, 'US')).toEqual(expected);
  });

  it.each([
    '',
    '   ',
    'not-a-handle',
    '123', // too short to be a phone
    '11912345678', // a Brazilian local number read with US rules is not valid
    '999999999999999999', // way too long
  ])('unknown with a US region: %s', (input) => {
    expect(normalizeHandleToE164(input, 'US').kind).toBe('unknown');
  });

  it('a local number with no region is unknown rather than guessed', () => {
    expect(normalizeHandleToE164('4155551234', '').kind).toBe('unknown');
  });

  it('preserves original value on unknown kind for debug surfacing', () => {
    expect(normalizeHandleToE164('garbage-handle', 'US')).toEqual({
      kind: 'unknown',
      value: 'garbage-handle',
    });
  });
});
