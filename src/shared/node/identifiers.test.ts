import { describe, expect, it } from 'vitest';
import { looksLikeEmail, looksLikePhone, normalizeIdentifier } from './identifiers';

describe('normalizeIdentifier', () => {
  it('lowercases and trims emails, keeping dots and plus tags', () => {
    expect(normalizeIdentifier('email', '  Anna.Silva+Work@Example.COM ', 'US')).toBe('anna.silva+work@example.com');
  });
  it('rejects an email without @', () => {
    expect(normalizeIdentifier('email', 'not-an-email', 'US')).toBe('');
  });
  it('formats valid national and international phones as E.164', () => {
    expect(normalizeIdentifier('phone', '(508) 555-1234', 'US')).toBe('+15085551234');
    expect(normalizeIdentifier('phone', '+44 20 7946 0018', 'US')).toBe('+442079460018');
    expect(normalizeIdentifier('phone', '11 91234-5678', 'BR')).toBe('+5511912345678');
  });
  it('keeps digits for an invalid phone, like storedPhone', () => {
    expect(normalizeIdentifier('phone', '555-1234', 'US')).toBe('5551234');
    expect(normalizeIdentifier('phone', 'no digits', 'US')).toBe('');
  });
  it('strips the imsg (smsfp) suffix', () => {
    expect(normalizeIdentifier('phone', '+16174318466(smsfp)', 'US')).toBe('+16174318466');
  });
  it('lowercases handles', () => {
    expect(normalizeIdentifier('handle', ' Room-A@Resource.Calendar.Google.com ', 'US')).toBe(
      'room-a@resource.calendar.google.com',
    );
  });
});

describe('normalizer parity with phone.ts', () => {
  it('matches storedPhone for every phone form the Contact projection used to store', async () => {
    const { storedPhone } = await import('./phone');
    for (const raw of ['(508) 555-1234', '+1 508 555 1234', '555-1234', '11912345678', '+55 11 91234-5678']) {
      expect(normalizeIdentifier('phone', raw, 'US')).toBe(storedPhone(raw, 'US'));
    }
  });
});

describe('typed identifier predicates', () => {
  it('recognize a whole email or phone, never a sentence containing one', () => {
    expect(looksLikeEmail(' anna@example.com ')).toBe(true);
    expect(looksLikeEmail('from anna@example.com')).toBe(false);
    expect(looksLikePhone('+1 (508) 555-1234')).toBe(true);
    expect(looksLikePhone('call 555-1234')).toBe(false);
  });
});
