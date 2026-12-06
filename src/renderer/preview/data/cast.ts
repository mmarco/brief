/**
 * The preview's made-up world: accounts and people that exist nowhere. Every
 * address uses an `.example` domain (RFC 2606) and every number the 555-01xx
 * fictional range, so nothing here can name a real person or account.
 */
import type { ContactSummary } from '../../../shared/web/types.js';

/** The preview's clock: the page's load time, so relative dates read as current. */
export const NOW = Date.now();
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const ACCOUNTS = {
  gmail: { id: 'preview-gmail', label: 'alex@northwind.example' },
  outlook: { id: 'preview-outlook', label: 'alex.rivera@contoso.example' },
  slack: { id: 'preview-slack', label: 'Northwind' },
  imessage: { id: 'preview-imessage', label: 'Messages' },
  whatsapp: { id: 'preview-whatsapp', label: 'WhatsApp' },
  googleCalendar: { id: 'preview-google-calendar', label: 'alex@northwind.example' },
  appleCalendar: { id: 'preview-apple-calendar', label: 'iCloud' },
  appleNotes: { id: 'preview-apple-notes', label: 'iCloud' },
  obsidian: { id: 'preview-obsidian', label: 'Field notes' },
} as const;

function person(
  id: string,
  displayName: string,
  lastInteractionAgo: number,
  contentCount: number,
  extra: Partial<ContactSummary> = {},
): ContactSummary {
  return {
    id: `preview-contact-${id}`,
    displayName,
    avatarUri: null,
    lastInteractionAt: NOW - lastInteractionAgo,
    contentCount,
    kind: 'person',
    nameKnown: true,
    status: 'known',
    identityCount: 3,
    relationship: null,
    favorite: false,
    ...extra,
  };
}

export const PEOPLE = {
  maya: person('maya', 'Maya Chen', 25 * MINUTE, 412, { relationship: 'Design lead', favorite: true }),
  jonas: person('jonas', 'Jonas Berg', 2 * HOUR, 286, { relationship: 'Engineering manager' }),
  priya: person('priya', 'Priya Nair', 5 * HOUR, 173, { favorite: true }),
  sam: person('sam', 'Sam Okafor', 1 * DAY, 98, { relationship: 'Sister-in-law' }),
  lena: person('lena', 'Lena Hoffmann', 2 * DAY, 64),
  diego: person('diego', 'Diego Alvarez', 3 * DAY, 51, { relationship: 'Investor' }),
  ruth: person('ruth', 'Ruth Adeyemi', 6 * DAY, 37),
  tom: person('tom', 'Tom Whitaker', 9 * DAY, 22),
  noor: person('noor', 'Noor Haddad', 14 * DAY, 15),
  kai: person('kai', 'Kai Tanaka', 21 * DAY, 9),
  billing: person('billing', 'Northwind Billing', 4 * DAY, 31, { kind: 'service', identityCount: 1 }),
  unknown: person('unknown', '+1 555 0142', 3 * HOUR, 4, {
    nameKnown: false,
    status: 'unknown',
    identityCount: 1,
  }),
} satisfies Record<string, ContactSummary>;

export const PEOPLE_LIST: ContactSummary[] = Object.values(PEOPLE);
