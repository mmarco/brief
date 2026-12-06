/**
 * Contact refusals in the user's words (complete-uat-ws04-contacts-groups D4): main refuses a Contact
 * write with a fixed code (ContactProfileError, ContactDecisionError, ContactShareError), and every
 * Contact surface turns it into one sentence here. A surface that shows one of these offers a way to
 * review the Contact again; an unknown code keeps that surface's generic message.
 */

const REFUSALS = {
  // ContactProfileError (Reset details…, Delete contact…)
  'created-contact': 'You created this Contact, so it can be deleted but not reset.',
  'not-created': 'Brief built this Contact from your records, so it can be reset or hidden but not deleted.',
  'details-changed': 'This Contact changed after you opened this. Nothing was changed; review it again.',
  // ContactDecisionError (merge, split, undo)
  'merge-changed': 'One of these Contacts changed after you opened this. Nothing was merged; review it again.',
  'merge-same': 'These are already one Contact.',
  'decision-changed': 'This decision changed after the list was shown. Nothing was undone; review it again.',
  'identity-not-in-contact': 'That identity is no longer part of this Contact.',
  'contact-has-one-identity': 'This Contact has only one identity, so there is nothing to split off.',
  'nothing-would-remain': 'Splitting that off would leave this Contact with no identity.',
  'contact-has-no-identity': 'One of these Contacts holds no identity, so Brief cannot change how it is grouped.',
  // ContactShareError (Attach, the Identities page's Change…); the words New contact and Attach already used.
  'holders-changed': 'Someone else now holds an address or number you chose for. Check who holds it and choose again.',
  // Every Contact write
  'contact-not-found': 'This Contact no longer exists.',
} as const satisfies Record<string, string>;

export type ContactRefusalCode = keyof typeof REFUSALS;
export const CONTACT_REFUSAL_CODES = Object.keys(REFUSALS) as ContactRefusalCode[];

const isRefusal = (code: string): code is ContactRefusalCode => Object.prototype.hasOwnProperty.call(REFUSALS, code);

/** The sentence for a refusal code, or null for a code this map does not know. */
export function contactRefusalMessage(code: string): string | null {
  return isRefusal(code) ? REFUSALS[code] : null;
}

/**
 * The refusal code an error carries. IPC delivers main's error wrapped
 * ("Error invoking remote method '…': ContactProfileError: details-changed"), so the code is the
 * message itself or its last part after a colon.
 */
export function contactRefusalCode(err: unknown): ContactRefusalCode | null {
  const message = (err instanceof Error ? err.message : String(err)).trim();
  const code = message.slice(message.lastIndexOf(':') + 1).trim();
  return isRefusal(code) ? code : null;
}

/**
 * The Identities page's Change… refused because the identity's holders changed (added or removed)
 * since it opened (contact-management "Holders changed while choosing"); Attach keeps 'holders-changed'.
 */
export const CHANGE_HOLDERS_CHANGED =
  'Who holds this changed while you were choosing. Here is who holds it now; choose again.';

/**
 * A stale merge confirmation, naming the Contact (or both) that changed since it was opened
 * (contact-consolidation "Stale merge confirmation": Brief says Beta changed).
 */
export function mergeChangedSentence(names: readonly string[]): string {
  if (names.length === 0) return REFUSALS['merge-changed'];
  const who = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
  return `${who} changed after you opened this. Nothing was merged; review it again.`;
}

/** The sentence for the refusal an error carries, or null when it carries none this map knows. */
export function contactRefusalSentence(err: unknown): string | null {
  const code = contactRefusalCode(err);
  return code ? REFUSALS[code] : null;
}
