/**
 * One renderer map turns Contact refusal codes into words (complete-uat-ws04 D4).
 */
import { describe, expect, it } from 'vitest';
import {
  CHANGE_HOLDERS_CHANGED,
  CONTACT_REFUSAL_CODES,
  contactRefusalCode,
  contactRefusalMessage,
  contactRefusalSentence,
} from './contactRefusals';
import { HOLDERS_CHANGED } from '../components/contacts/NewContactDialog';

describe('contactRefusalMessage', () => {
  it('maps every refusal code to a sentence', () => {
    expect([...CONTACT_REFUSAL_CODES].sort()).toEqual(
      [
        'created-contact',
        'not-created',
        'details-changed',
        'merge-changed',
        'merge-same',
        'decision-changed',
        'holders-changed',
        'identity-not-in-contact',
        'contact-has-one-identity',
        'nothing-would-remain',
        'contact-has-no-identity',
        'contact-not-found',
      ].sort(),
    );
    for (const code of CONTACT_REFUSAL_CODES) {
      const sentence = contactRefusalMessage(code);
      expect(sentence, code).toMatch(/^[A-Z].*\.$/);
      expect(sentence, code).not.toContain(code);
    }
    // The Attach form keeps its existing words for a holder that changed.
    expect(contactRefusalMessage('holders-changed')).toBe(HOLDERS_CHANGED);
    // Change… on the Identities page has its own, true for an added or a removed holder.
    expect(CHANGE_HOLDERS_CHANGED).toMatch(/^[A-Z].*\.$/);
    expect(CHANGE_HOLDERS_CHANGED).not.toBe(HOLDERS_CHANGED);
    expect(CHANGE_HOLDERS_CHANGED).not.toMatch(/someone else/i);
  });

  it('gives null for an unknown code', () => {
    expect(contactRefusalMessage('disk-full')).toBeNull();
    expect(contactRefusalMessage('')).toBeNull();
    expect(contactRefusalMessage('toString')).toBeNull();
  });

  it('reads the code from an error as IPC delivers it', () => {
    expect(contactRefusalCode(new Error('details-changed'))).toBe('details-changed');
    expect(
      contactRefusalCode(
        new Error("Error invoking remote method 'brief:resetContactDetails': ContactProfileError: details-changed"),
      ),
    ).toBe('details-changed');
    expect(contactRefusalCode(new Error("Error invoking remote method 'x': Error: DB not open"))).toBeNull();
    expect(contactRefusalCode('not-created')).toBe('not-created');
  });

  it('gives the sentence for an error that carries a known code, else null', () => {
    expect(
      contactRefusalSentence(new Error("Error invoking remote method 'brief:deleteContact': Error: not-created")),
    ).toBe(contactRefusalMessage('not-created'));
    expect(contactRefusalSentence(new Error('SqliteError: busy'))).toBeNull();
  });
});
