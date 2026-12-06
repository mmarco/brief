// @vitest-environment jsdom
/**
 * The user's own Contacts in the renderer (add-contact-management): the level
 * mark, New contact, the Contact rail's details, Delete, the Groups and
 * priority page and the Identities page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { LevelMark } from '../LevelMark';
import { HOLDERS_CHANGED, NewContactDialog, previewOutcome, createError } from './NewContactDialog';
import { deleteCopy } from './DeleteContactDialog';
import { resetCopy } from './ResetContactDialog';
import { ContactDetailsPane, levelSourceText, type ContactDetailsPaneProps } from './ContactDetailsPane';
import { groupError } from '../people/groupParts';
import { IdentitiesPage, identityLine } from '../../pages/IdentitiesPage';
import { sharedSenderNote } from '../contact-conversation/format';
import type { ContactGroupsView, IdentityPreview } from '../../../../shared/web/contactManagement';
import type { ContactDetail } from '../../../../shared/web/types';
import type { ContactComposition } from '../../../../shared/web/contactComposition';
import { setBriefForTests } from '../../lib/brief.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = '';
});
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await act(async () => {});
};
const view: ContactGroupsView = {
  groups: [
    { id: 'g1', name: 'Close family', rank: 0, level: 'forward', memberCount: 4, relationships: ['Partner', 'Mother'] },
    { id: 'g2', name: 'Work VIPs', rank: 1, level: 'forward', memberCount: 5, relationships: [] },
    { id: 'g3', name: 'Recruiters', rank: 2, level: 'quiet', memberCount: 7, relationships: [] },
  ],
  defaults: { everyone: 'usual', services: 'quiet', favorites: 'forward', unknown: 'quiet' },
  ungrouped: { people: 1248, services: 312 },
};
const button = (text: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement | undefined;
const input = (el: HTMLInputElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
};

describe('LevelMark', () => {
  it('fills three, two or one Ink squares and names the level', () => {
    act(() =>
      root.render(
        React.createElement(
          'div',
          null,
          React.createElement(LevelMark, { level: 'forward' }),
          React.createElement(LevelMark, { level: 'usual' }),
          React.createElement(LevelMark, { level: 'quiet', labelled: true }),
        ),
      ),
    );
    const marks = [...host.querySelectorAll('.brief-level')];
    expect(marks.map((m) => m.querySelectorAll('.brief-level__square--on').length)).toEqual([3, 2, 1]);
    expect(marks.map((m) => m.getAttribute('aria-label'))).toEqual([
      'Level: Always',
      'Level: By priority',
      'Level: Never',
    ]);
    expect(marks[2]!.textContent).toBe('Never');
  });
});

describe('New contact', () => {
  it('associates required and preview feedback while retaining native inputs through refused creation', async () => {
    let refuse: (error: Error) => void = () => {};
    setBriefForTests({
      previewIdentity: async (_kind: string, text: string) =>
        text === 'bad'
          ? { identity: null, error: 'invalid-email', holders: [], records: 0, sources: [] }
          : preview({ identity: { kind: 'email', value: text } }),
      createContact: () =>
        new Promise<{ contactId: string }>((_resolve, reject) => {
          refuse = reject;
        }),
    });
    await act(async () =>
      root.render(
        React.createElement(NewContactDialog, {
          open: true,
          groups: view,
          onOpenChange: () => {},
          onCreated: () => {},
        }),
      ),
    );
    const name = document.querySelector<HTMLInputElement>('[data-testid="new-contact-name"]')!;
    const identity = document.querySelector<HTMLInputElement>('[data-testid="new-contact-identity"]')!;
    const described = () =>
      (identity.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter(Boolean)
        .map((id) => document.getElementById(id)!);
    expect(name.getAttribute('aria-required')).toBe('true');
    expect(name.required).toBe(false);
    expect(
      described()
        .map((e) => e.textContent)
        .join(' '),
    ).toContain('Brief checks each one');
    await act(async () => {
      input(name, 'Audit Person');
      input(identity, 'bad');
    });
    await act(async () => button('Add')!.click());
    expect(identity.getAttribute('aria-invalid')).toBe('true');
    const alert = described().find((e) => e.getAttribute('role') === 'alert')!;
    expect(alert.textContent).toContain('not a valid email');
    expect(name.value).toBe('Audit Person');
    expect(identity.value).toBe('bad');
    await act(async () => input(identity, 'audit@example.test'));
    await act(async () => identity.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(document.querySelector('[data-testid="new-contact-identity"]')).toBe(identity);
    expect(identity.hasAttribute('aria-invalid')).toBe(false);
    expect(described()).not.toContain(alert);
    expect(
      described()
        .map((e) => e.textContent)
        .join(' '),
    ).toContain('Brief checks each one');
    await act(async () => button('Create contact')!.click());
    expect(button('Create contact')!.disabled).toBe(true);
    await act(async () => refuse(new Error('Creation refused')));
    expect(button('Create contact')!.disabled).toBe(false);
    expect(document.body.textContent).toContain('Creation refused');
    expect(name.value).toBe('Audit Person');
    expect(document.body.textContent).toContain('audit@example.test');
  });

  it('offers only Brief-created groups when creating a contact', async () => {
    const groups = {
      ...view,
      groups: [
        ...view.groups,
        { ...view.groups[0]!, id: 'source-group', name: 'Imported Team', origin: 'imported' as const },
      ],
    };
    await act(async () =>
      root.render(
        React.createElement(NewContactDialog, { open: true, groups, onOpenChange: () => {}, onCreated: () => {} }),
      ),
    );
    expect(document.body.textContent).toContain('Close family');
    expect(document.body.textContent).not.toContain('Imported Team');
  });
  const preview = (extra: Partial<IdentityPreview>): IdentityPreview => ({
    identity: { kind: 'email', value: 'x@y.test' },
    error: null,
    holders: [],
    records: 0,
    sources: [],
    ...extra,
  });
  it('says what Brief holds for each identity, and owes a choice only for a named holder', () => {
    expect(previewOutcome({ preview: preview({}), placement: null })).toEqual({
      text: expect.stringContaining('Nobody holds it yet'),
      needsChoice: false,
    });
    expect(
      previewOutcome({
        preview: preview({ records: 86, holders: [{ id: 'u', name: '+351912345678', nameKnown: false }] }),
        placement: null,
      }),
    ).toEqual({
      text: expect.stringContaining('person with no name (86 items). That person becomes this Contact'),
      needsChoice: false,
    });
    expect(
      previewOutcome({
        preview: preview({ records: 31, holders: [{ id: 'r', name: 'Rui Silva', nameKnown: true }] }),
        placement: null,
      }),
    ).toEqual({ text: expect.stringContaining('Already belongs to Rui Silva'), needsChoice: true });
    expect(createError(new Error('name-required'))).toBe('Give the Contact a name.');
    expect(createError(new Error('holders-changed'))).toBe(HOLDERS_CHANGED);
  });

  it('refuses an invalid phone without losing the name, and creates only after Move or Share is picked', async () => {
    const created = vi.fn(async () => ({ contactId: 'new' }));
    const previews: Record<string, IdentityPreview> = {
      '555-01': { identity: null, error: 'invalid-phone', holders: [], records: 0, sources: [] },
      'silva.family@gmail.com': preview({
        identity: { kind: 'email', value: 'silva.family@gmail.com' },
        records: 31,
        sources: ['gmail'],
        holders: [{ id: 'r', name: 'Rui Silva', nameKnown: true }],
      }),
    };
    setBriefForTests({
      previewIdentity: vi.fn(async (_k: string, text: string) => previews[text]!),
      createContact: created,
    });
    const onCreated = vi.fn();
    await act(async () =>
      root.render(
        React.createElement(NewContactDialog, { open: true, groups: view, onOpenChange: () => undefined, onCreated }),
      ),
    );
    input(document.querySelector<HTMLInputElement>('[data-testid="new-contact-name"]')!, 'Marta Silva');
    await act(async () => button('Phone')!.click());
    input(document.querySelector<HTMLInputElement>('[data-testid="new-contact-identity"]')!, '555-01');
    await act(async () => button('Add')!.click());
    await settle();
    expect(document.body.textContent).toContain('That is not a valid phone number');
    expect(document.querySelector<HTMLInputElement>('[data-testid="new-contact-name"]')!.value).toBe('Marta Silva');
    await act(async () => button('Email')!.click());
    input(document.querySelector<HTMLInputElement>('[data-testid="new-contact-identity"]')!, 'silva.family@gmail.com');
    await act(async () => button('Add')!.click());
    await settle();
    expect(document.body.textContent).toContain('Already belongs to Rui Silva');
    expect(document.querySelector<HTMLButtonElement>('[data-testid="new-contact-create"]')!.disabled).toBe(true);
    await act(async () => button('Share with both')!.click());
    const family = [...document.querySelectorAll('label')]
      .find((l) => l.textContent?.includes('Close family'))!
      .querySelector('input')!;
    await act(async () => family.click());
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="new-contact-create"]')!.click());
    await settle();
    expect(created).toHaveBeenCalledWith({
      name: 'Marta Silva',
      relationship: null,
      groupIds: ['g1'],
      identities: [{ kind: 'email', value: 'silva.family@gmail.com', placement: 'share', knownHolders: ['r'] }],
    });
    expect(onCreated).toHaveBeenCalledWith('new');
  });
});

const ana: ContactDetail = {
  id: 'ana',
  displayName: 'Ana Morgan',
  avatarUri: null,
  lastInteractionAt: null,
  contentCount: 846,
  identifiers: [],
  metadataJson: null,
  relationship: 'Partner',
  groups: [{ id: 'g1', name: 'Close family', rank: 0, level: 'forward' }],
  level: 'forward',
  levelSource: { kind: 'group', groupId: 'g1', name: 'Close family', rank: 0 },
  profile: {
    name: 'Ana Morgan',
    relationship: 'Partner',
    relationshipKind: 'partner',
    created: false,
    hidden: false,
    cardName: 'Ana L. Morgan',
  },
  detailsRevision: 'rev-ana',
};

describe('The Contact details pane and Delete', () => {
  const anaComposition: ContactComposition = {
    contactId: 'ana',
    kind: 'person',
    created: false,
    identities: [],
    cards: [],
    decisions: [],
  };
  /** The pane with every callback a fake, and the given props over them. */
  const renderPane = async (o: Partial<ContactDetailsPaneProps> = {}): Promise<ContactDetailsPaneProps> => {
    const props: ContactDetailsPaneProps = {
      contact: ana,
      groups: view,
      composition: anaComposition,
      compositionError: null,
      held: false,
      decisionPending: false,
      decisionError: null,
      created: false,
      hidden: false,
      attaching: false,
      onChanged: vi.fn(),
      onDone: vi.fn(),
      onAttach: vi.fn(),
      onAttached: vi.fn(),
      onReset: vi.fn(),
      onDelete: vi.fn(),
      onHide: vi.fn(),
      onLinked: vi.fn(),
      onSplit: vi.fn(),
      onSetKind: vi.fn(),
      onMerge: vi.fn(),
      onUndo: vi.fn(),
      onDetach: vi.fn(),
      searchContacts: async () => [],
      ...o,
    };
    await act(async () =>
      root.render(React.createElement(MemoryRouter, null, React.createElement(ContactDetailsPane, props))),
    );
    return props;
  };
  const relationshipField = (): HTMLInputElement =>
    host.querySelector<HTMLInputElement>('[data-testid="relationship-input"]')!;
  const nameField = (): HTMLInputElement => host.querySelector<HTMLInputElement>('[data-testid="contact-name-input"]')!;
  const key = async (el: HTMLElement, name: string): Promise<void> => {
    await act(async () => el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })));
  };
  const done = (): HTMLButtonElement => host.querySelector<HTMLButtonElement>('[data-testid="contact-details-done"]')!;

  it('associates optional Name guidance without replacing the native input during a save', async () => {
    const update = vi.fn(async () => ({ contactId: 'ana' }));
    setBriefForTests({ updateContactProfile: update });
    await renderPane();
    const field = nameField();
    expect(host.querySelector(`label[for="${field.id}"]`)?.textContent).toBe('Name in Brief');
    const description = field.getAttribute('aria-describedby');
    expect(description).toBeTruthy();
    expect(document.getElementById(description!)?.textContent).toContain('leave it empty to use the automatic name');
    expect(document.getElementById(description!)?.textContent).toContain('Ana L. Morgan');
    expect(field.required).toBe(false);
    expect(field.hasAttribute('aria-required')).toBe(false);
    expect(field.maxLength).toBe(120);
    await act(async () => {
      field.focus();
      input(field, 'Ana M.');
      field.setSelectionRange(1, 4);
    });
    await key(field, 'Enter');
    expect(update).toHaveBeenCalledWith('ana', { name: 'Ana M.' });
    expect(nameField()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([1, 4]);
  });

  it('section order', async () => {
    await renderPane();
    const pane = host.querySelector('[data-testid="contact-details"]')!;
    expect(pane.querySelector('h2')?.textContent).toBe('Contact details');
    expect(pane.querySelector('.brief-contact__pane-head')?.textContent).toContain('Done');
    expect(pane.textContent).toContain('Changes stay in Brief. Apple and Google Contacts are never changed.');
    expect([...pane.querySelectorAll('.brief-contact__pane-title')].map((h) => h.textContent)).toEqual([
      'Profile',
      'Groups',
      'Needs your attention',
      'Identities',
    ]);
    // Both Profile fields are always shown, with the saved values.
    expect(nameField().value).toBe('Ana Morgan');
    expect(relationshipField().value).toBe('Partner');
    expect(pane.textContent).toContain('The card says “Ana L. Morgan”.');
    expect(pane.textContent).toContain('Shown under the name everywhere in Brief.');
    expect(host.querySelector('[data-testid="contact-level"]')!.textContent).toBe('Level: always, from Close family.');
    expect(levelSourceText({ kind: 'services' }, 'quiet')).toBe('Level: never, from Services.');
    // Identities: Attach identity…, Person or Service, then Merge with…; the footer closes the pane.
    const identities = pane.querySelector('[data-testid="contact-details-identities"]')!;
    expect(identities.querySelector('[data-testid="contact-attach"]')?.textContent).toBe('Attach identity…');
    expect(identities.querySelector('[role="group"][aria-label="Person or Service"]')).not.toBeNull();
    expect(identities.textContent).toContain('How Brief treats this contact.');
    expect(identities.textContent).toContain('Merge with…');
    expect(pane.lastElementChild?.lastElementChild?.getAttribute('data-testid')).toBe('contact-details-footer');
    expect(host.querySelector('[data-testid="contact-reset"]')?.textContent).toBe('Reset details…');
    expect(host.querySelector('[data-testid="contact-hide"]')?.textContent).toBe('Hide from People');
  });

  it('Enter saves relationship', async () => {
    const update = vi.fn(async () => ({ contactId: 'ana' }));
    setBriefForTests({ updateContactProfile: update });
    const props = await renderPane();
    await act(async () => input(relationshipField(), 'Manager'));
    await key(relationshipField(), 'Enter');
    await settle();
    expect(update).toHaveBeenCalledWith('ana', { relationship: 'Manager' });
    expect(relationshipField().value).toBe('Manager');
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    // Leaving the field after its save saves nothing more.
    await act(async () => relationshipField().dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    await settle();
    expect(update).toHaveBeenCalledTimes(1);
  });

  it('Escape restores name', async () => {
    const update = vi.fn(async () => ({ contactId: 'ana' }));
    setBriefForTests({ updateContactProfile: update });
    await renderPane();
    await act(async () => nameField().focus());
    await act(async () => input(nameField(), 'Ana M.'));
    await key(nameField(), 'Escape');
    expect(nameField().value).toBe('Ana Morgan');
    await act(async () => nameField().blur());
    await settle();
    expect(update).not.toHaveBeenCalled();
  });

  it('unchanged value saves nothing', async () => {
    const update = vi.fn(async () => ({ contactId: 'ana' }));
    setBriefForTests({ updateContactProfile: update });
    const props = await renderPane();
    await key(nameField(), 'Enter');
    await act(async () => input(relationshipField(), ' Partner '));
    await key(relationshipField(), 'Enter');
    await act(async () => done().click());
    await settle();
    expect(update).not.toHaveBeenCalled();
    expect(props.onDone).toHaveBeenCalledTimes(1);
  });

  it('Clear empties the relationship and saves it', async () => {
    const update = vi.fn(async () => ({ contactId: 'ana' }));
    setBriefForTests({ updateContactProfile: update, removeContactFromGroup: vi.fn(async () => undefined) });
    const props = await renderPane();
    await act(async () => button('Clear')!.click());
    await settle();
    expect(update).toHaveBeenCalledWith('ana', { relationship: null });
    expect(relationshipField().value).toBe('');
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove from Close family"]')!.click());
    await settle();
    expect(props.onChanged).toHaveBeenCalledTimes(2);
  });

  it('failed save keeps typed value and Done stays', async () => {
    const update = vi.fn(async () => {
      throw new Error('relationship-too-long');
    });
    setBriefForTests({ updateContactProfile: update });
    const props = await renderPane();
    await act(async () => relationshipField().focus());
    await act(async () => input(relationshipField(), 'A very long relationship'));
    await act(async () => done().click());
    await settle();
    expect(update).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[data-testid="contact-details-error"]')!.textContent).toContain('relationship-too-long');
    expect(relationshipField().value).toBe('A very long relationship');
    expect(props.onDone).not.toHaveBeenCalled();
    expect(props.onChanged).not.toHaveBeenCalled();
  });

  it('Done saves the focused field then closes', async () => {
    let finish!: () => void;
    const update = vi.fn(
      () =>
        new Promise<{ contactId: string }>((resolve) => {
          finish = () => resolve({ contactId: 'ana' });
        }),
    );
    setBriefForTests({ updateContactProfile: update });
    const props = await renderPane();
    await act(async () => relationshipField().focus());
    await act(async () => input(relationshipField(), 'Manager'));
    await act(async () => done().click());
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith('ana', { relationship: 'Manager' });
    // Done waits for the save.
    expect(props.onDone).not.toHaveBeenCalled();
    await act(async () => finish());
    await settle();
    expect(props.onDone).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledTimes(1);
  });

  // Value: protects=the text typed in one field when the other field's save lands and the page re-reads; fails_when=the re-read resets both fields; why_new=fix round 1 of Task 10; seam=the pane with a fake brief()
  it('a save of one field keeps what is typed in the other', async () => {
    let finish!: () => void;
    const update = vi.fn(
      () =>
        new Promise<{ contactId: string }>((resolve) => {
          finish = () => resolve({ contactId: 'ana' });
        }),
    );
    setBriefForTests({ updateContactProfile: update });
    const props = await renderPane();
    await act(async () => nameField().focus());
    await act(async () => input(nameField(), 'Ana M.'));
    await act(async () => relationshipField().focus());
    expect(update).toHaveBeenCalledWith('ana', { name: 'Ana M.' });
    await act(async () => input(relationshipField(), 'Manager'));
    await act(async () => finish());
    await settle();
    expect(props.onChanged).toHaveBeenCalledTimes(1);
    // The page re-reads the Contact with the saved name.
    const renamed = { ...ana, displayName: 'Ana M.', profile: { ...ana.profile!, name: 'Ana M.' } };
    await renderPane({ contact: renamed });
    expect(nameField().value).toBe('Ana M.');
    expect(relationshipField().value).toBe('Manager');
    expect(update).toHaveBeenCalledTimes(1);
  });

  // Value: protects=no detail write while a Contact decision is pending, Done included; fails_when=Done saves a typed field during the hold; why_new=fix round 1 of Task 10; seam=the pane with a fake brief()
  it('Done while held writes nothing and keeps the pane open', async () => {
    const update = vi.fn(async () => ({ contactId: 'ana' }));
    setBriefForTests({ updateContactProfile: update });
    await renderPane();
    await act(async () => input(relationshipField(), 'Manager'));
    const props = await renderPane({ held: true });
    await act(async () => done().click());
    await settle();
    expect(update).not.toHaveBeenCalled();
    expect(props.onDone).not.toHaveBeenCalled();
    expect(relationshipField().value).toBe('Manager');
    expect(host.querySelector('[data-testid="contact-details-waiting"]')?.textContent).toContain(
      'Regrouping this Contact',
    );
    // The hold ends: the notice goes, and Done saves the kept value.
    const after = await renderPane({ held: false });
    expect(host.querySelector('[data-testid="contact-details-waiting"]')).toBeNull();
    await act(async () => done().click());
    await settle();
    expect(update).toHaveBeenCalledWith('ana', { relationship: 'Manager' });
    expect(after.onDone).toHaveBeenCalledTimes(1);
  });

  it('held disables every write', async () => {
    await renderPane({ held: true });
    const hold = host.querySelector<HTMLFieldSetElement>('[data-testid="contact-details-hold"]')!;
    expect(hold.disabled).toBe(true);
    expect(hold.style.pointerEvents).toBe('none');
    const writes = [...host.querySelectorAll<HTMLElement>('[data-testid="contact-details"] :is(input, button)')].filter(
      (el) => el !== done(),
    );
    expect(writes.length).toBeGreaterThan(5);
    expect(writes.filter((el) => !el.matches(':disabled')).map((el) => el.outerHTML)).toEqual([]);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="contact-attach"]')!.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="contact-reset"]')!.disabled).toBe(true);
    // Done still closes the pane: it writes nothing while the fields wait.
    expect(done().disabled).toBe(false);
  });

  it('the header Edit puts the cursor in Relationship, only for a press made on this Contact', async () => {
    const bob = { ...ana, id: 'bob', displayName: 'Bob Silva', relationship: null, profile: null };
    // ContactPage keeps its press count when the route moves to another Contact; the pane remounts (keyed by Contact).
    await renderPane({ key: 'bob', contact: bob, editRequest: 1 } as Partial<ContactDetailsPaneProps>);
    expect(document.activeElement?.getAttribute('data-testid')).not.toBe('relationship-input');
    await renderPane({ key: 'bob', contact: bob, editRequest: 2 } as Partial<ContactDetailsPaneProps>);
    expect(document.activeElement?.getAttribute('data-testid')).toBe('relationship-input');
  });

  it('a created Contact offers Delete contact… in the footer', async () => {
    const props = await renderPane({ created: true });
    expect(host.querySelector('[data-testid="contact-reset"]')).toBeNull();
    expect(host.querySelector('[data-testid="contact-hide"]')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="contact-delete"]')!.click());
    expect(props.onDelete).toHaveBeenCalledTimes(1);
  });

  it('reset copy lists cleared and kept items', () => {
    // complete-uat-ws04 REV-25: the dialog lists, from the current details, what Reset clears and what stays.
    const tom: ContactDetail = {
      ...ana,
      favorite: true,
      groups: [
        { id: 'g1', name: 'Close family', rank: 0, level: 'forward' },
        { id: 'g2', name: 'Work VIPs', rank: 1, level: 'forward', origin: 'local' },
        {
          id: 'imported:google:acct:team',
          name: 'Team',
          rank: 2,
          level: 'usual',
          origin: 'imported',
          scopeName: 'Google',
        },
      ],
      attention: {
        level: 'always',
        explicit: true,
        inherited: { level: 'priorities', source: { kind: 'everyone' } },
        source: { kind: 'everyone' },
      },
      profile: { ...ana.profile!, hidden: true },
    };
    const copy = resetCopy(tom, 1);
    expect(copy.cleared).toEqual([
      'The name you gave: “Ana Morgan”',
      'Relationship: partner',
      'Groups: Close family, Work VIPs',
      '1 identity you attached or shared',
      'Your attention choice: Always',
    ]);
    expect(copy.kept).toEqual([
      'All 846 records',
      'Apple and Google cards, unchanged',
      'Imported group: Team',
      'Your earlier splits and merges, and whether Ana is a person or a service',
      'Hidden from People',
      'Favorite',
      'Name suggestions you dismissed',
      'Saved Ask chats that cite this Contact',
    ]);
    expect(copy.lede).toContain('the records stay');
    // A card names Ana, so Reset leaves her known: the dialog does not say she becomes Unknown.
    expect(copy.lede).not.toContain('Unknown');
    // Known only through the name the user gave or approved: Reset makes the Contact Unknown again.
    const named = resetCopy(
      {
        ...tom,
        status: 'known',
        recognition: { status: 'known', nameKnown: true, officialNameSource: 'user', incomplete: false },
        profile: { ...tom.profile!, cardName: null },
      },
      0,
    );
    expect(named.lede).toContain('Ana becomes Unknown again');
    // A card-backed Contact whose name the user changed stays known.
    const carded = resetCopy(
      {
        ...tom,
        status: 'known',
        recognition: { status: 'known', nameKnown: true, officialNameSource: 'user', incomplete: false },
      },
      0,
    );
    expect(carded.lede).not.toContain('Unknown');
    // Nothing set by the user: Reset only regroups; a listed Contact stays listed.
    const plain = resetCopy(
      { ...ana, relationship: null, groups: [], profile: { ...ana.profile!, name: null, relationship: null } },
      0,
    );
    expect(plain.cleared).toEqual(['Nothing you added; Brief regroups the identities']);
    expect(plain.kept).toContain('Listed in People');
    expect(plain.kept).not.toContain('Favorite');
  });

  it('delete copy is for a Contact the user created and names the attention choice it removes', () => {
    const created = deleteCopy(
      {
        ...ana,
        contentCount: 0,
        attention: {
          level: 'never',
          explicit: true,
          inherited: { level: 'priorities', source: { kind: 'everyone' } },
          source: { kind: 'everyone' },
        },
        profile: { ...ana.profile!, created: true },
      },
      0,
    );
    expect(created.lede).toContain('removed completely');
    expect(created.removed).toContain('Your attention choice: Never');
    expect(created.stays).toEqual([
      'Every record from those addresses and numbers',
      'Saved Ask chats that cite this Contact',
    ]);
  });

  it('marks a record from a shared address with the other holders', () => {
    const party = {
      role: 'sender',
      kind: 'email',
      value: 'person-2@example.invalid',
      self: false,
      resource: false,
      matchCount: 2,
      matchedHere: true,
      name: 'person-2@example.invalid',
      shared: {
        label: null,
        holders: [
          { id: 'ana', name: 'Ana Morgan' },
          { id: 'pedro', name: 'Pedro Morgan' },
        ],
      },
    };
    expect(sharedSenderNote([party], 'Ana Morgan')).toBe('From a shared address · also Pedro Morgan');
    expect(sharedSenderNote([{ ...party, shared: undefined } as never], 'Ana Morgan')).toBeNull();
  });
});

describe('Group refusals', () => {
  it('says a refused Group write in words', () => {
    expect(groupError(new Error('group-name-taken'))).toBe('A group with that name exists.');
    expect(groupError(new Error('group-name-required'))).toBe('Give the group a name.');
    expect(groupError(new Error('group-name-too-long'))).toBe('Keep the group name to 60 characters.');
  });
});

describe('Identities', () => {
  it('shows tab counts, every holder, the incomplete state, and saves a new holder set with a label', async () => {
    const rows = [
      {
        kind: 'phone' as const,
        value: '+14155550100',
        label: null,
        origin: 'matched' as const,
        sources: ['imessage'],
        records: 140,
        holders: [{ id: 'h', name: 'Helena Morgan', nameKnown: true }],
      },
    ];
    const holders = vi.fn(async () => undefined);
    setBriefForTests({
      listIdentitiesPage: vi.fn(async () => ({
        items: rows,
        nextCursor: null,
        counts: { all: 3906, shared: 7, attached: 12, unnamed: 410 },
        updating: true,
      })),
      setIdentityHolders: holders,
      listContactsPage: vi.fn(async () => ({
        items: [{ id: 'j', displayName: 'João Morgan', avatarUri: null, lastInteractionAt: null, contentCount: 0 }],
        nextCursor: null,
      })),
      onSourceDataChanged: () => () => {},
    });
    await act(async () => root.render(React.createElement(MemoryRouter, null, React.createElement(IdentitiesPage))));
    await settle();
    expect([...host.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      'All 3,906',
      'Shared 7',
      'Attached by you 12',
      'No name 410',
    ]);
    expect(host.querySelector('[data-testid="identities-updating"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="identity-row-+14155550100"]')!.textContent).toContain('Helena Morgan');
    expect(identityLine({ ...rows[0]!, origin: 'shared', label: "Parents' home" })).toBe(
      'Phone · “Parents’ home”'.replace('’', "'"),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('[data-testid="identity-change-+14155550100"]')!.click(),
    );
    await settle();
    await act(async () =>
      input(document.querySelector<HTMLInputElement>('[data-testid="identity-add-person"]')!, 'João'),
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    await settle();
    const joao = [...document.querySelectorAll('label')]
      .find((l) => l.textContent === 'João Morgan')!
      .querySelector('input')!;
    await act(async () => joao.click());
    await act(async () =>
      input(document.querySelector<HTMLInputElement>('[data-testid="identity-label"]')!, "Parents' home"),
    );
    await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="identity-save"]')!.click());
    await settle();
    expect(holders).toHaveBeenCalledWith({ kind: 'phone', value: '+14155550100' }, ['h', 'j'], "Parents' home", ['h']);
  });
});
