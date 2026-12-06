import { describe, expect, it } from 'vitest';
import {
  CONSUMER_DOMAINS,
  classifyByEmailDomain,
  classifyParticipants,
  domainOf,
  parseWorkDomains,
} from './classify-context.js';

describe('domainOf', () => {
  it('lower-cases the domain after the last @', () => {
    expect(domainOf('Anna@Example.COM')).toBe('example.com');
    expect(domainOf('weird@"quoted@x"@acme.com')).toBe('acme.com');
  });
  it('returns null without a usable domain', () => {
    expect(domainOf('nope')).toBeNull();
    expect(domainOf('trailing@')).toBeNull();
    expect(domainOf('')).toBeNull();
  });
});

describe('parseWorkDomains', () => {
  it('splits, trims, lower-cases, de-dupes and drops empties', () => {
    expect(parseWorkDomains(' Acme.com, sub.acme.com ,, acme.com ,')).toEqual(['acme.com', 'sub.acme.com']);
  });
  it('undefined / empty → []', () => {
    expect(parseWorkDomains(undefined)).toEqual([]);
    expect(parseWorkDomains('')).toEqual([]);
    expect(parseWorkDomains(' , ')).toEqual([]);
  });
});

describe('classifyByEmailDomain', () => {
  const base = { selfDomain: null, workDomains: [] as string[] };

  it('empty counterpart set → ambiguous', () => {
    expect(classifyByEmailDomain({ ...base, counterpartDomains: [] })).toBe('ambiguous');
    expect(classifyByEmailDomain({ ...base, counterpartDomains: ['', ' '] })).toBe('ambiguous');
  });

  it('all consumer domains → personal (case-insensitive)', () => {
    expect(classifyByEmailDomain({ ...base, counterpartDomains: ['Gmail.com', 'icloud.com'] })).toBe('personal');
  });

  it('all declared work domains → work', () => {
    expect(
      classifyByEmailDomain({
        selfDomain: null,
        workDomains: ['Acme.com'],
        counterpartDomains: ['acme.com', 'ACME.com'],
      }),
    ).toBe('work');
  });

  it('a non-consumer self domain counts as a work domain', () => {
    expect(
      classifyByEmailDomain({
        selfDomain: 'personal.example.invalid',
        workDomains: [],
        counterpartDomains: ['personal.example.invalid'],
      }),
    ).toBe('work');
  });

  it('a consumer self domain does NOT count as a work domain', () => {
    expect(
      classifyByEmailDomain({
        selfDomain: 'gmail.com',
        workDomains: [],
        counterpartDomains: ['gmail.com'],
      }),
    ).toBe('personal');
    expect(
      classifyByEmailDomain({
        selfDomain: 'gmail.com',
        workDomains: [],
        counterpartDomains: ['unknown.example'],
      }),
    ).toBe('ambiguous');
  });

  it('mixed consumer + work → ambiguous (privacy-safe default)', () => {
    expect(
      classifyByEmailDomain({
        selfDomain: null,
        workDomains: ['acme.com'],
        counterpartDomains: ['acme.com', 'gmail.com'],
      }),
    ).toBe('ambiguous');
  });

  it('any unknown domain → ambiguous', () => {
    expect(classifyByEmailDomain({ ...base, counterpartDomains: ['example.com'] })).toBe('ambiguous');
    expect(
      classifyByEmailDomain({
        selfDomain: null,
        workDomains: ['acme.com'],
        counterpartDomains: ['acme.com', 'vendor.example'],
      }),
    ).toBe('ambiguous');
  });

  it('subdomains of a work domain are NOT matched (exact match only — CLAUDE.md rule #5)', () => {
    expect(
      classifyByEmailDomain({ selfDomain: null, workDomains: ['acme.com'], counterpartDomains: ['mail.acme.com'] }),
    ).toBe('ambiguous');
  });

  it('CONSUMER_DOMAINS contains the obvious providers', () => {
    for (const d of ['gmail.com', 'icloud.com', 'outlook.com', 'yahoo.com']) {
      expect(CONSUMER_DOMAINS.has(d)).toBe(true);
    }
  });
});

describe('classifyParticipants', () => {
  it('excludes the self address and classifies the rest', () => {
    expect(
      classifyParticipants(['Me@Gmail.com', 'friend@icloud.com'], { account: 'me@gmail.com', addresses: [] }, []),
    ).toBe('personal');
  });

  it('self-only participant list → ambiguous', () => {
    expect(classifyParticipants(['me@gmail.com'], { account: 'me@gmail.com', addresses: [] }, [])).toBe('ambiguous');
  });

  it('+suffix aliases classify by their domain', () => {
    expect(classifyParticipants(['bob+news@acme.com'], { account: null, addresses: [] }, ['acme.com'])).toBe('work');
  });

  it('null self address (Apple Mail) still honors work domains', () => {
    expect(classifyParticipants(['a@acme.com', 'b@acme.com'], { account: null, addresses: [] }, ['acme.com'])).toBe(
      'work',
    );
  });

  describe('with several own Google accounts (add-multiple-google-accounts)', () => {
    const own = { account: 'me@gmail.com', addresses: ['me@gmail.com', 'me@work.com'] };
    it("mail between the user's own accounts has no counterpart → ambiguous", () => {
      expect(classifyParticipants(['me@work.com', 'Me@Gmail.com'], own, [])).toBe('ambiguous');
    });
    it('a colleague at an own non-consumer domain writing to the personal account → work', () => {
      expect(classifyParticipants(['colleague@work.com', 'me@gmail.com'], own, [])).toBe('work');
    });
    it('a friend on a consumer domain → personal, exactly as before', () => {
      expect(classifyParticipants(['friend@gmail.com', 'me@gmail.com'], own, [])).toBe('personal');
    });
    it('mixed counterparts on undeclared, unowned domains → ambiguous, exactly as before', () => {
      expect(classifyParticipants(['friend@gmail.com', 'vendor@example.org'], own, [])).toBe('ambiguous');
    });
    it("own addresses count even when the record's own account is unknown (Apple Mail)", () => {
      expect(
        classifyParticipants(['me@work.com', 'colleague@work.com'], { account: null, addresses: own.addresses }, []),
      ).toBe('work');
    });
    it('an own consumer domain never becomes a work domain', () => {
      expect(classifyParticipants(['stranger@gmail.com'], own, [])).toBe('personal');
    });
  });
});

describe('Apple Mail own addresses (redesign-contact-page)', () => {
  it('are never counterparts, and their custom domain is not a work domain', () => {
    const own = { account: 'me@gmail.com', addresses: ['me@gmail.com'], personal: ['me@own-domain.example'] };
    expect(classifyParticipants(['me@own-domain.example', 'friend@gmail.com'], own, [])).toBe('personal');
    expect(classifyParticipants(['me@own-domain.example'], own, [])).toBe('ambiguous');
    expect(classifyParticipants(['someone@own-domain.example'], own, [])).toBe('ambiguous');
    // The same address as a Google (Workspace) account would make its domain work.
    expect(
      classifyParticipants(
        ['someone@own-domain.example'],
        { ...own, addresses: ['me@gmail.com', 'me@own-domain.example'], personal: [] },
        [],
      ),
    ).toBe('work');
  });
});
