// @vitest-environment jsdom
/** The sender card's content (inbox-attention "The user can change the sender's attention in the sender card"). */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import {
  ATTENTION_LABELS,
  type ContactAttention,
  type RecordAttentionPriority,
} from '../../../../shared/web/attention';
import { InboxSenderCard, senderHelpLine } from './InboxSenderCard';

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
});

const always: ContactAttention = {
  level: 'always',
  explicit: false,
  source: { kind: 'favorites' },
  inherited: { level: 'always', source: { kind: 'favorites' } },
};
type Props = Parameters<typeof InboxSenderCard>[0];
function show(extra: Partial<Props> = {}): Props {
  const props: Props = {
    source: 'gmail',
    place: 'Work',
    contact: always,
    contactName: 'Anna Lindqvist',
    onSave: vi.fn(async () => undefined),
    onReset: vi.fn(async () => undefined),
    ...extra,
  };
  act(() => root.render(React.createElement(MemoryRouter, null, React.createElement(InboxSenderCard, props))));
  return props;
}
/** An element's visible words, without the decorative icons' ligature text (Icon is aria-hidden). */
const words = (el: Element): string =>
  [...el.childNodes]
    .filter((node) => !(node instanceof Element && node.classList.contains('brief-icon')))
    .map((node) => (node instanceof Element ? words(node) : (node.textContent ?? '')))
    .join('');
const card = () => host.querySelector('[data-testid="inbox-sender-card"]')!;
const help = () => [...host.querySelectorAll('button')].find((b) => words(b) === 'What do these do?');
const pressed = () =>
  [...host.querySelectorAll('[role="group"] button')].filter((b) => b.getAttribute('aria-pressed') === 'true');

// Value: protects=the contact-first card: identity before source, rules below the divider, accessible choice label,
// and closed help; fails_when=the old title returns or rules move above the profile; why_new=contact-first-inbox-card.
it('shows the Contact before the source, then attention rules and closed help', () => {
  show({
    contacts: [{ id: 'anna', displayName: 'Anna Lindqvist' }],
    identity: 'anna@example.test',
    loadedProfile: {
      detail: {
        id: 'anna',
        displayName: 'Anna Lindqvist',
        avatarUri: null,
        lastInteractionAt: null,
        contentCount: 0,
        identifiers: [],
        metadataJson: null,
        profile: null,
        detailsRevision: '0'.repeat(64),
      },
    },
  });
  expect(words(host.querySelector('[data-testid="inbox-sender-card-head"]')!)).toBe('Gmail · Work');
  expect(
    host.querySelector('[data-testid="inbox-sender-card-head"] .brief-source-logo img')?.getAttribute('width'),
  ).toBe('14');
  const markup = card().textContent!;
  expect(markup.indexOf('Anna Lindqvist')).toBeLessThan(markup.indexOf('Gmail · Work'));
  expect(markup.indexOf('Gmail · Work')).toBeLessThan(markup.indexOf('Attention rules'));
  expect(markup.indexOf('Attention rules')).toBeLessThan(markup.indexOf('Always'));
  expect(markup).toContain('anna@example.test');
  expect(markup.indexOf('Gmail')).toBeLessThan(markup.indexOf('View profile'));
  expect(card().querySelector('a')?.textContent).not.toContain('Anna');
  expect(card().querySelectorAll('.brief-source-logo')).toHaveLength(1);
  expect(markup).not.toContain('Show messages from Anna Lindqvist…');
  expect(card().querySelector('[role="group"]')?.getAttribute('aria-label')).toBe('Show messages from Anna Lindqvist');
  expect(pressed().map((b) => b.textContent)).toEqual(['Always']);
  expect([...card().querySelectorAll('button')].some((button) => button.textContent === 'Reset')).toBe(false);
  expect(help()?.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('[data-testid="inbox-sender-card-help"]')).toBeNull();
});
it('links every trusted sender holder from the existing attention card', () => {
  show({
    contact: null,
    identity: 'shared@example.test',
    priorities: [today],
    contacts: [
      { id: 'ana', displayName: 'Ana' },
      { id: 'ben', displayName: 'Ben' },
    ],
  });
  expect([...card().querySelectorAll('a[href^="/contact/"]')].map((link) => link.getAttribute('href'))).toEqual([
    '/contact/ana',
    '/contact/ben',
  ]);
  const markup = card().textContent!;
  expect(markup.indexOf('shared@example.test')).toBeLessThan(markup.indexOf('Gmail · Work'));
  expect(markup).toContain('Matched priority');
  expect(markup).toContain('Today: Land the Q3 pricing decision before Berlin.');
  expect(card().querySelector('[role="group"]')).toBeNull();
});

// Value: protects=What do these do? (spec scenario): three entries in order, each with its level mark and the existing
// help text, opened and closed in place; fails_when=an entry, a mark or the text changes, or the list stays open;
// why_new=compact-inbox-density 5.1
it('opens and closes the three help entries with their marks and texts', () => {
  show();
  act(() => help()!.click());
  expect(help()?.getAttribute('aria-expanded')).toBe('true');
  const list = host.querySelector('[data-testid="inbox-sender-card-help"]')!;
  expect(help()?.getAttribute('aria-controls')).toBe(list.id);
  const entries = [...list.querySelectorAll('li')];
  expect(entries.map((li) => li.querySelector('strong')?.textContent)).toEqual([
    ATTENTION_LABELS.always,
    ATTENTION_LABELS.priorities,
    ATTENTION_LABELS.never,
  ]);
  expect(entries.every((li) => li.querySelector('.brief-level[role="img"]'))).toBe(true);
  expect(entries.map((li) => li.querySelector('.inbox-sender-card__help-text')?.textContent)).toEqual([
    senderHelpLine('always', 'Anna Lindqvist'),
    senderHelpLine('priorities', 'Anna Lindqvist'),
    senderHelpLine('never', 'Anna Lindqvist'),
  ]);
  expect(senderHelpLine('always', 'Anna Lindqvist')).toBe(
    'Every message from Anna Lindqvist waits in Needs your attention until you reply or mark it done.',
  );
  // The By priority entry names the user's priorities and For your information (inbox-attention "Help text").
  expect(senderHelpLine('priorities', 'Anna Lindqvist')).toBe(
    'A message waits only when another rule is on Always, for example Direct messages, or when it matches one of your active priorities. Other messages go to For your information.',
  );
  expect(senderHelpLine('never', 'Anna Lindqvist')).toBe(
    'Messages from Anna Lindqvist go to Muted by rule. You can still read them there.',
  );
  act(() => help()!.click());
  expect(host.querySelector('[data-testid="inbox-sender-card-help"]')).toBeNull();
});

// Value: protects=a shared, absent or ambiguous sender gets the header only, and the card never shows a reason,
// provenance or group label (D3, D4); fails_when=a setting shows without one Contact, or removed texts return;
// why_new=compact-inbox-density 5.1
it('shows the source only without one Contact, and no reason, provenance or group label', () => {
  show({ contact: null, contactName: null, place: null });
  expect(words(host.querySelector('[data-testid="inbox-sender-card-head"]')!)).toBe('Gmail');
  expect(host.querySelector('[data-testid="inbox-sender-card-body"]')).toBeNull();
  expect(host.querySelector('[role="group"]')).toBeNull();
  show({ contact: { ...always, level: 'never', explicit: true } });
  act(() => help()!.click());
  for (const removed of ['This person, on every source', 'wrote last', 'Your choice', 'overrides it'])
    expect(card().textContent).not.toContain(removed);
  // An override offers Reset beside Attention rules.
  const reset = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Reset')!;
  expect(reset).toBeDefined();
  expect(reset.closest('[data-testid="inbox-sender-card-body"]')?.textContent).toContain('Attention rules');
});

// Value: protects=a failed save keeps the committed value and shows the setting's alert in the card (spec "Failed
// save"); fails_when=the failed choice looks saved or the error is not shown; why_new=compact-inbox-density 5.1
it('keeps the previous value and shows the alert when a save fails', async () => {
  show({ onSave: vi.fn(async () => Promise.reject(new Error('reader-unavailable'))) });
  const never = [...host.querySelectorAll('[role="group"] button')].find((b) => b.textContent === 'Never')!;
  await act(async () => (never as HTMLButtonElement).click());
  expect(pressed().map((b) => b.textContent)).toEqual(['Always']);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('reader-unavailable');
});

const today: RecordAttentionPriority = {
  id: 'p-today',
  text: 'Land the Q3 pricing decision before Berlin.',
  today: true,
  active: true,
};
const important: RecordAttentionPriority = {
  id: 'p-important',
  text: 'Get the team to decide without me in the room.',
  today: false,
  active: true,
};
const matches = () => host.querySelector('ul[aria-label="Matching priorities"]');

// Value: protects=inbox-priorities "Two matches": one line per matching priority under the setting, in the given group
// order, the Today one first with "Today:", and the setting still saves; fails_when=a line is missing or out of order,
// the Today prefix is lost, the list moves away from the setting or the setting stops working; why_new=add-inbox-priorities 6.6
it('Two matches: lists the matching priorities under the setting, Today first, and the setting works as before', async () => {
  const props = show({ contact: { ...always, level: 'priorities' }, priorities: [today, important] });
  const list = matches();
  expect(list).not.toBeNull();
  expect([...list!.querySelectorAll('li')].map(words)).toEqual([
    'Today: Land the Q3 pricing decision before Berlin.',
    'Get the team to decide without me in the room.',
  ]);
  expect(words(list!.querySelector('li')!).startsWith('Today:')).toBe(true);
  const body = host.querySelector('[data-testid="inbox-sender-card-body"]')!;
  expect(body.textContent).toContain('Attention rules');
  expect(body.textContent).toContain('Matched priorities');
  expect(body.textContent).not.toContain('Show messages from Anna Lindqvist…');
  expect(body.textContent!.indexOf('Matched priorities')).toBeLessThan(body.textContent!.indexOf('Today:'));
  expect(pressed().map((b) => b.textContent)).toEqual(['By priority']);
  const never = [...host.querySelectorAll('[role="group"] button')].find((b) => b.textContent === 'Never')!;
  await act(async () => (never as HTMLButtonElement).click());
  expect(props.onSave).toHaveBeenCalledWith('never');
});

// Value: protects=the list offers no control and adds no tab stop, and keeps a match with a priority that is not active
// (spec requirement); fails_when=a link, button or focusable element enters the list, or an inactive match is dropped;
// why_new=add-inbox-priorities 6.6
it('offers no control in the list and keeps a match with a priority that is not active', () => {
  show({ priorities: [important, { ...today, today: false, active: false, text: 'Plan the offsite.' }] });
  const list = matches()!;
  expect(list.querySelectorAll('a, button, input, select, textarea, [tabindex], [role="button"]')).toHaveLength(0);
  expect([...list.querySelectorAll('li')].map(words)).toEqual([
    'Get the team to decide without me in the room.',
    'Plan the offsite.',
  ]);
  // A shared sender has no setting, but the message still lists its matches under the header.
  show({ contact: null, priorities: [today] });
  expect(host.querySelector('[role="group"]')).toBeNull();
  expect([...matches()!.querySelectorAll('li')].map(words)).toEqual([
    'Today: Land the Q3 pricing decision before Berlin.',
  ]);
  expect(card().textContent).toContain('Matched priority');
  expect(card().textContent).not.toContain('Attention rules');
});

// Value: protects=inbox-priorities "No match": with no match, or with matching off (an empty list), the card shows the
// header and the setting only, with no list and no placeholder; fails_when=an empty list, heading or caption shows;
// why_new=add-inbox-priorities 6.6
it('No match: shows the header and the setting only', () => {
  for (const priorities of [[], undefined]) {
    show(priorities ? { priorities } : {});
    expect(matches()).toBeNull();
    expect(host.querySelector('[data-testid="inbox-sender-card"] ul')).toBeNull();
    const body = host.querySelector('[data-testid="inbox-sender-card-body"]')!;
    expect(body.textContent).toContain('Attention rules');
    expect(body.textContent).toContain('What do these do?');
    expect(body.textContent).not.toContain('Show messages from Anna Lindqvist…');
    expect(card().textContent).not.toContain('Today:');
    expect(card().textContent).not.toContain('Matching');
    expect(card().textContent).not.toContain('Matched priority');
  }
});

// Value: protects=a Contact that could not be read says so in the card instead of offering a setting;
// fails_when=the error is hidden or a setting shows without its Contact; why_new=compact-inbox-density 5.1
it('says when the attention setting is unavailable', () => {
  show({ contact: null, contactError: 'reader-unavailable' });
  expect(host.querySelector('[role="alert"]')?.textContent).toBe(
    'The attention setting is unavailable: reader-unavailable',
  );
  expect(host.querySelector('[role="group"]')).toBeNull();
});

it.each(['gmail', 'slack', 'teams', 'whatsapp', 'outlook-mail', 'imessage'] as const)(
  'keeps one source summary for %s even without a profile',
  (source) => {
    show({
      source,
      place: 'Work account',
      contacts: [{ id: 'anna', displayName: 'Anna' }],
      loadedProfile: { detail: null },
    });
    expect(card().querySelectorAll('.brief-source-logo')).toHaveLength(1);
    expect(card().textContent).toContain('Work account');
    expect(card().querySelector('a')).toBeNull();
  },
);
it('omits the separator when there is no account', () => {
  show({ place: null });
  expect(words(card().querySelector('[data-testid="inbox-sender-card-head"]')!)).toBe('Gmail');
});
