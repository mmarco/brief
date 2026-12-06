import { describe, expect, it } from 'vitest';
import { legacyPhoneForms, phoneDocForms, phoneLabel, storedPhone, toE164 } from './phone.js';
import { normalizeIdentifier } from './identifiers.js';

describe('toE164', () => {
  it.each([['(508) 555-1234'], ['508-555-1234'], ['5085551234'], ['15085551234'], ['+1 508 555 1234']])(
    'reads the US local form %s with a US region',
    (raw) => {
      expect(toE164(raw, 'US')).toBe('+15085551234');
    },
  );

  it('leaves an E.164 number from another country in that country, whatever the region', () => {
    expect(toE164('+5511912345678', 'US')).toBe('+5511912345678');
    expect(toE164('+6281234567890', 'US')).toBe('+6281234567890');
    expect(toE164('+447123456789', 'BR')).toBe('+447123456789');
  });

  it('reads a local number with the region it is given', () => {
    expect(toE164('11912345678', 'BR')).toBe('+5511912345678');
  });

  it('refuses a number that parses but is not valid, so a misread never merges (D20.1)', () => {
    // A Brazilian local number read with US rules parses as +11912345678.
    expect(toE164('11912345678', 'US')).toBeNull();
    expect(toE164('123', 'US')).toBeNull();
  });

  it('with an empty or malformed region, only a + number parses', () => {
    expect(toE164('5085551234', '')).toBeNull();
    expect(toE164('5085551234', 'USA')).toBeNull();
    expect(toE164('+15085551234', '')).toBe('+15085551234');
  });

  it('accepts a lower-case region', () => {
    expect(toE164('5085551234', 'us')).toBe('+15085551234');
  });

  it('strips the trailing parenthetical imsg adds to some SMS handles (TODOS.md:555)', () => {
    expect(toE164('+16174318466(smsfp)', 'US')).toBe('+16174318466');
    expect(toE164('+16174318466 (smsfp)', 'US')).toBe('+16174318466');
  });

  it('is null for text with no number in it', () => {
    expect(toE164('', 'US')).toBeNull();
    expect(toE164('junk', 'US')).toBeNull();
    expect(toE164('(smsfp)', 'US')).toBeNull();
  });
});

describe('storedPhone', () => {
  it('stores a valid number as E.164', () => {
    expect(storedPhone('(415) 555-1234', 'US')).toBe('+14155551234');
  });

  it('keeps the digits, and a leading +, for a number that is not valid', () => {
    expect(storedPhone('11912345678', 'US')).toBe('11912345678');
    expect(storedPhone('+1 555 000 0001', 'US')).toBe('+15550000001');
    expect(storedPhone('+44 (0) 12', 'US')).toBe('+44012');
  });

  it('the digits-only form of an unparsed number never equals another number in E.164', () => {
    expect(storedPhone('11912345678', 'US')).not.toBe(storedPhone('+11912345678', 'US'));
  });

  it('is empty when there are no digits', () => {
    expect(storedPhone('', 'US')).toBe('');
    expect(storedPhone('   ', 'US')).toBe('');
    expect(storedPhone('---', 'US')).toBe('');
  });

  it('strips the imsg suffix before falling back to digits', () => {
    expect(storedPhone('12(smsfp)', 'US')).toBe('12');
  });
});

describe('phoneDocForms', () => {
  it('writes a valid number as E.164, national format and national digits', () => {
    expect(phoneDocForms('+15085551234')).toEqual(['+15085551234', '(508) 555-1234', '5085551234']);
    expect(phoneDocForms('+5511912345678')).toEqual(['+5511912345678', '(11) 91234-5678', '11912345678']);
    // A national format with a trunk prefix keeps it in the digit form.
    expect(phoneDocForms('+442079460018')).toEqual(['+442079460018', '020 7946 0018', '02079460018']);
  });

  it('writes anything else as stored', () => {
    expect(phoneDocForms('11912345678')).toEqual(['11912345678']);
    expect(phoneDocForms('+15550000001')).toEqual(['+15550000001']);
    expect(phoneDocForms('')).toEqual(['']);
  });
});

describe("Brazil's ninth digit", () => {
  it('writes an old 8-digit mobile in its 9-digit form, however it is typed', () => {
    expect(toE164('+554499098085', '')).toBe('+5544999098085');
    expect(toE164('44 9909-8085', 'BR')).toBe('+5544999098085');
    expect(toE164('+55 61 8123-4567', '')).toBe('+5561981234567');
    expect(storedPhone('+554499098085', '')).toBe('+5544999098085');
    expect(normalizeIdentifier('phone', '+554499098085', '')).toBe('+5544999098085');
  });

  it('leaves fixed lines, 9-digit mobiles and other countries unchanged', () => {
    expect(toE164('+55 44 3222-1234', '')).toBe('+554432221234');
    expect(toE164('+55 44 99909-8085', '')).toBe('+5544999098085');
    expect(toE164('+1 508 555 1234', '')).toBe('+15085551234');
    expect(toE164('11 91234-5678', 'BR')).toBe('+5511912345678');
  });
});

describe('legacyPhoneForms', () => {
  it('names the 8-digit Brazilian mobile the formatter turns into this stored form', () => {
    expect(legacyPhoneForms('+5511987654321')).toEqual(['+551187654321']);
    expect(storedPhone('+551187654321', '')).toBe('+5511987654321');
  });
  it('names nothing for a number the formatter never rewrote', () => {
    expect(legacyPhoneForms('+15085551234')).toEqual([]);
    // Whatever it names is a value the formatter maps back to the stored phone, never another number.
    for (const stored of ['+5511987654321', '+15085551234', '+5544999098085', '12345'])
      for (const old of legacyPhoneForms(stored)) expect(storedPhone(old, '')).toBe(stored);
  });
});

describe('phoneLabel', () => {
  it('writes a stored phone as people read it, and anything that does not parse as stored', () => {
    expect(phoneLabel('+14155550100')).toBe('+1 415 555 0100');
    expect(phoneLabel('12345')).toBe('12345');
    expect(phoneLabel('not a phone')).toBe('not a phone');
  });
});
