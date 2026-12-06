import { describe, expect, it } from 'vitest';
import { addressBookConnected, bootConnectorPlan, googleCalendarBootPlan, type BootFacts } from './bootConnectors.js';

const facts = (over: Partial<BootFacts> = {}): BootFacts => ({
  contactsBinding: true,
  contactsEnabled: true,
  permissions: { contacts: 'granted', calendars: 'unprompted' },
  calendarEnabled: false,
  mailConnected: false,
  mailConfigExists: false,
  imessageEnabled: false,
  ...over,
});

describe('bootConnectorPlan', () => {
  it('resumes Apple Contacts only while it is connected (D15)', () => {
    expect(bootConnectorPlan(facts())).toContain('apple-contacts');
    expect(bootConnectorPlan(facts({ contactsEnabled: false }))).not.toContain('apple-contacts');
    for (const contacts of ['unprompted', 'denied'] as const) {
      expect(bootConnectorPlan(facts({ permissions: { contacts, calendars: 'unprompted' } })), contacts).not.toContain(
        'apple-contacts',
      );
    }
  });

  it('skips Apple Contacts when the Contacts binding did not load; iMessage no longer needs it', () => {
    const plan = bootConnectorPlan(facts({ contactsBinding: false, imessageEnabled: true }));
    expect(plan).not.toContain('apple-contacts');
    expect(plan).toContain('imessage');
  });

  it('never resumes iMessage from anything but an enabled source account', () => {
    // A legacy cursor, retained rows or a Full Disk Access grant are not in the facts at all.
    expect(bootConnectorPlan(facts({ imessageEnabled: false }))).not.toContain('imessage');
  });

  it('never activates Apple Notes from an FDA grant or legacy data', () => {
    expect(
      bootConnectorPlan(
        facts({ contactsBinding: false, permissions: { contacts: 'unprompted', calendars: 'unprompted' } }),
      ),
    ).toEqual([]);
  });

  it('never resumes Apple Calendar from a macOS grant, a preference or legacy rows', () => {
    // A granted Calendars permission is not activation: the user reimports.
    expect(bootConnectorPlan(facts({ permissions: { contacts: 'granted', calendars: 'granted' } }))).not.toContain(
      'apple-calendar',
    );
    expect(bootConnectorPlan(facts({ calendarEnabled: false }))).not.toContain('apple-calendar');
    // Only an enabled account whose EventKit account this launch exposes resumes.
    expect(bootConnectorPlan(facts({ calendarEnabled: true }))).toContain('apple-calendar');
  });

  it('resumes Mail by status or config, iMessage by its enabled account', () => {
    expect(bootConnectorPlan(facts({ mailConnected: true }))).toContain('apple-mail');
    expect(bootConnectorPlan(facts({ mailConfigExists: true }))).toContain('apple-mail');
    expect(bootConnectorPlan(facts({ imessageEnabled: true }))).toContain('imessage');
    expect(bootConnectorPlan(facts())).toEqual(['apple-contacts']);
  });

  it('keeps the order the boot loop has always used', () => {
    expect(bootConnectorPlan(facts({ calendarEnabled: true, mailConfigExists: true, imessageEnabled: true }))).toEqual([
      'apple-contacts',
      'apple-calendar',
      'apple-mail',
      'imessage',
    ]);
  });
});

describe('addressBookConnected', () => {
  it('is true only for a granted Contacts preference (D10)', () => {
    expect(addressBookConnected({ contacts: 'granted' })).toBe(true);
    expect(addressBookConnected({ contacts: 'unprompted' })).toBe(false);
    expect(addressBookConnected({ contacts: 'denied' })).toBe(false);
  });
});

describe('googleCalendarBootPlan', () => {
  it('resumes only an enabled account whose credential holds the Calendar scope', () => {
    expect(googleCalendarBootPlan({ credential: true, calendarScope: true, calendarEnabled: true })).toBe('resume');
    expect(googleCalendarBootPlan({ credential: true, calendarScope: true, calendarEnabled: false })).toBe('idle');
    expect(googleCalendarBootPlan({ credential: false, calendarScope: false, calendarEnabled: true })).toBe('idle');
  });
  it('offers to add Calendar for a Gmail-only credential (an upgraded profile), whatever the account state', () => {
    expect(googleCalendarBootPlan({ credential: true, calendarScope: false, calendarEnabled: false })).toBe(
      'scope-missing',
    );
    expect(googleCalendarBootPlan({ credential: true, calendarScope: false, calendarEnabled: true })).toBe(
      'scope-missing',
    );
  });
});
