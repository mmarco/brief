// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { ContactNameReview, approvalAttentionLine } from './ContactNameReview';
import type { AttentionLevel, ContactAttention } from '../../../../shared/web/attention';
import type { LevelSource } from '../../../../shared/web/contactManagement';

const { api } = vi.hoisted(() => ({
  api: {
    contactNameSuggestions: vi.fn(),
    contactNameSuggestionEvidence: vi.fn(),
    contactNameReviewRevision: vi.fn(),
    approveContactName: vi.fn(),
    dismissContactNameSuggestion: vi.fn(),
    undoContactNameReview: vi.fn(),
  },
}));
vi.mock('../../lib/brief', () => ({ brief: () => api }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root;
const identity = { kind: 'email' as const, value: 'alex@example.test' };
const button = (label: string): HTMLButtonElement =>
  [...host.querySelectorAll('button')].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)!;
beforeEach(() => {
  vi.resetAllMocks();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  api.contactNameSuggestions.mockResolvedValue([
    {
      id: 'suggestion',
      name: 'Alex Chen',
      identity,
      evidence: [{ source: 'gmail', accountId: 'mail', recordId: 'record', revision: 1, observedAt: 100 }],
    },
  ]);
  api.contactNameReviewRevision.mockResolvedValue('revision');
  api.contactNameSuggestionEvidence.mockResolvedValue([
    { source: 'gmail', accountId: 'mail', recordId: 'record', revision: 1, observedAt: 100 },
  ]);
  api.approveContactName.mockResolvedValue({ contactId: 'unknown', receiptId: 'receipt' });
  api.undoContactNameReview.mockResolvedValue(undefined);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
type Inherited = { level: AttentionLevel; source: LevelSource };
const UNKNOWN: ContactAttention = {
  level: 'never',
  explicit: false,
  inherited: { level: 'never', source: { kind: 'unknown' } },
  source: { kind: 'unknown' },
};
const EVERYONE: Inherited = { level: 'priorities', source: { kind: 'everyone' } };
/** Never, chosen in the pane's Needs your attention section before approval. */
const NEVER: ContactAttention = {
  level: 'never',
  explicit: true,
  inherited: { level: 'priorities', source: { kind: 'everyone' } },
  source: { kind: 'personal' },
};
const cancel = vi.fn();
async function render(
  attention: ContactAttention | undefined = UNKNOWN,
  inherited: Inherited = EVERYONE,
  name?: string,
): Promise<void> {
  await act(async () =>
    root.render(
      React.createElement(
        MemoryRouter,
        null,
        React.createElement(ContactNameReview, {
          contactId: 'unknown',
          identifier: identity.value,
          identity,
          attention,
          inherited,
          name,
          status: 'unnamed',
          onChanged: vi.fn(),
          onLink: vi.fn(),
          onCancel: cancel,
        }),
      ),
    ),
  );
}

it('labels source suggestions, approves a name and undoes it', async () => {
  await render();
  expect(host.textContent).toContain('Gmail');
  await act(async () => button('Approve name').click());
  expect(api.approveContactName).toHaveBeenCalledWith({
    contactId: 'unknown',
    identity,
    name: 'Alex Chen',
    expectedRevision: 'revision',
  });
  expect(host.textContent).toContain('Name approved');
  await act(async () => button('Undo').click());
  expect(api.undoContactNameReview).toHaveBeenCalledWith('receipt');
});

it('keeps a 36px minimum for the suggestion dismissal action with the actual shared styles', async () => {
  const style = document.createElement('style');
  style.textContent =
    readFileSync('src/renderer/src/components/ui/ui.css', 'utf8') +
    '\n' +
    readFileSync('src/renderer/src/styles/contact-name-review.css', 'utf8');
  document.head.append(style);
  document.body.classList.add('brief-theme');
  try {
    await render();
    const dismiss = host.querySelector<HTMLButtonElement>('.brief-name-review__dismiss')!;
    expect(getComputedStyle(dismiss).minHeight).toBe('36px');
    expect(api.dismissContactNameSuggestion).not.toHaveBeenCalled();
  } finally {
    style.remove();
    document.body.classList.remove('brief-theme');
  }
});

it('loads only bounded evidence when explicitly requested', async () => {
  await render();
  expect(api.contactNameSuggestionEvidence).not.toHaveBeenCalled();
  await act(async () => button('View evidence').click());
  expect(api.contactNameSuggestionEvidence).toHaveBeenCalledWith('unknown', 'suggestion', 20);
  expect(host.querySelector('[aria-label="Name evidence"]')?.textContent).toContain('Gmail');
});

it('keeps manual naming and linking available when the suggestion read fails', async () => {
  api.contactNameSuggestions.mockRejectedValue(new Error('reader unavailable'));
  await render();
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Contact name"]')!;
  expect(field).not.toBeNull();
  expect(button('Link to an existing contact…')).toBeDefined();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Manual Name');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Approve name').click());
  expect(api.approveContactName).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'Manual Name', expectedRevision: 'revision' }),
  );
});

it('keeps the chosen identity and typed name together when retrying a stale review', async () => {
  const other = { kind: 'email' as const, value: 'other@example.test' };
  api.contactNameSuggestions.mockResolvedValue([
    { id: 'first', name: 'First Name', identity, evidence: [] },
    { id: 'second', name: 'Second Name', identity: other, evidence: [] },
  ]);
  api.approveContactName.mockRejectedValueOnce(new Error('stale-review'));
  await render();
  await act(async () =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Second Name'))!.click(),
  );
  await act(async () => button('Approve name').click());
  await act(async () => button('Retry approval').click());
  await act(async () => button('Approve name').click());
  expect(api.approveContactName).toHaveBeenLastCalledWith(
    expect.objectContaining({ identity: other, name: 'Second Name' }),
  );
});

it('preserves an earlier explicit Always: approval sends no attention', async () => {
  await render({
    level: 'always',
    source: { kind: 'personal' },
    explicit: true,
    inherited: { level: 'priorities', source: { kind: 'everyone' } },
  });
  await act(async () => button('Approve name').click());
  expect(api.approveContactName.mock.calls[0]![0]).not.toHaveProperty('attention');
  expect(host.textContent).toContain('Always');
});

it('retains the form and committed state after refusal and offers retry', async () => {
  api.approveContactName.mockRejectedValueOnce(new Error('stale-name-review'));
  await render();
  await act(async () => button('Approve name').click());
  expect(host.querySelector('[role=alert]')?.textContent).toContain('Review changed');
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Contact name"]')?.value).toBe('Alex Chen');
  expect(host.textContent).not.toContain('Name approved');
  expect(button('Retry approval').disabled).toBe(false);
});

it('renders hostile names as text and keeps the exact 120-character name limit', async () => {
  api.contactNameSuggestions.mockResolvedValue([
    { id: 'hostile', name: '<img src=x onerror=alert(1)>', identity, evidence: [] },
  ]);
  await render();
  expect(host.querySelector('img')).toBeNull();
  expect(host.querySelector<HTMLInputElement>('input[aria-label="Contact name"]')?.maxLength).toBe(120);
});

// Value: protects=the result copy names the inheritance that applies; "stays muted" only for an effective Never;
// fails_when=the result says Set directly for an inherited level, or says muted when it is not; why_new=REV-02; seam=brief() mocked
it('result copy names the inheritance', async () => {
  await render();
  await act(async () => button('Approve name').click());
  expect(host.textContent).toContain('By priority · From Everyone else');
  expect(host.textContent).not.toContain('Set directly');
  expect(host.textContent).not.toContain('This contact stays muted');
  act(() => root.unmount());
  root = createRoot(host);
  api.approveContactName.mockResolvedValue({ contactId: 'unknown', receiptId: 'receipt' });
  await render(UNKNOWN, { level: 'never', source: { kind: 'group', groupId: 'g', name: 'Recruiters', rank: 1 } });
  await act(async () => button('Approve name').click());
  expect(host.textContent).toContain('Never · From Recruiters');
  expect(host.textContent).toContain('This contact stays muted');
});

// Value: protects=BUG-005: the approval result reads the Contact's current attention, like the attention panel, so a
// later Reset cannot leave two different effective levels on one page; fails_when=the result keeps the approval-time
// snapshot after a newer attention arrives; why_new=BUG-005; seam=brief() mocked, attention prop re-rendered
it('result card follows a later attention reset instead of the approval snapshot', async () => {
  api.undoContactNameReview.mockRejectedValue(new Error('stale-review'));
  // Never was chosen in the pane's Needs your attention before approving (align-contact-page-with-mocks D2).
  await render(NEVER);
  await act(async () => button('Approve name').click());
  await render({
    level: 'never',
    explicit: true,
    inherited: { level: 'priorities', source: { kind: 'everyone' } },
    source: { kind: 'personal' },
  });
  expect(host.textContent).toContain('Never · Set directly');
  expect(host.textContent).toContain('This contact stays muted');
  await render({
    level: 'priorities',
    explicit: false,
    inherited: { level: 'priorities', source: { kind: 'everyone' } },
    source: { kind: 'everyone' },
  });
  expect(host.textContent).toContain('By priority · From Everyone else');
  expect(host.textContent).not.toContain('Set directly');
  expect(host.textContent).not.toContain('This contact stays muted');
  await act(async () => button('Undo').click());
  expect(api.undoContactNameReview).toHaveBeenCalledWith('receipt');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('This contact changed after approval');
  expect(host.textContent).toContain('Name approved');
  expect(host.textContent).toContain('By priority · From Everyone else');
});

// Value: protects=BUG-009: once the Contact's name moves off the approved one (Reset details, a later edit), the result
// card no longer says "Name approved"; fails_when=the card keeps the approval after the name it approved is gone;
// why_new=BUG-009 (uat-20261022-11); seam=brief() mocked, the Contact's name re-rendered
it('result card closes when the approved name no longer stands', async () => {
  await render(UNKNOWN, EVERYONE, identity.value);
  await act(async () => button('Approve name').click());
  // The page's re-read after approval brings the approved name: the card stays.
  await render(UNKNOWN, EVERYONE, 'Alex Chen');
  expect(host.textContent).toContain('Name approved');
  expect(cancel).not.toHaveBeenCalled();
  // Reset details gives the name back to Brief's rules: the approval no longer stands.
  await render(UNKNOWN, EVERYONE, identity.value);
  expect(cancel).toHaveBeenCalledTimes(1);
});

// Value: protects=BUG-005's no-flash rule: until the post-approval refresh hands a newer attention, the result shows the
// approval's own value, never the pre-approval Unknown one; fails_when=the result reads the stale prop it saw at
// approval; why_new=BUG-005; seam=brief() mocked
it('result card keeps the approval value until a newer attention arrives', async () => {
  await render(NEVER);
  await act(async () => button('Approve name').click());
  await render(NEVER);
  expect(host.textContent).toContain('Never · Set directly');
  expect(host.textContent).not.toContain('Unknown contact');
  expect(host.textContent).toContain('This contact stays muted');
});

it('keeps every form control disabled while the approval is pending', async () => {
  let finish: (value: { contactId: string; receiptId: string }) => void = () => {};
  api.approveContactName.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await act(async () => button('Approve name').click());
  expect(host.querySelector('section')?.getAttribute('aria-busy')).toBe('true');
  expect([...host.querySelectorAll('button')].every((item) => item.disabled)).toBe(true);
  await act(async () => finish({ contactId: 'unknown', receiptId: 'receipt' }));
});

it('uses the dismissed suggestion identity rather than another selected identity for its revision', async () => {
  const other = { kind: 'email' as const, value: 'other@example.test' };
  api.contactNameSuggestions.mockResolvedValue([
    { id: 'first', name: 'Alex Chen', identity, evidence: [] },
    { id: 'other', name: 'Alexandra', identity: other, evidence: [] },
  ]);
  await render();
  await act(async () =>
    [...host.querySelectorAll('button')]
      .filter((item) => item.getAttribute('aria-label') === 'Dismiss suggestion')[1]!
      .click(),
  );
  expect(api.contactNameReviewRevision).toHaveBeenCalledWith('unknown', other);
});

// Value: protects=contact-management's source-labelled suggestions for Outlook Mail: a suggestion and its evidence name
// "Outlook Mail", not the raw kind; fails_when=the label map misses a source kind (it was hand-kept without
// outlook-mail); why_new=merge review I3; seam=brief() mocked
it('labels an Outlook Mail suggestion and its evidence by the source name', async () => {
  const outlook = { source: 'outlook-mail', accountId: 'mail', recordId: 'record', revision: 1, observedAt: 100 };
  api.contactNameSuggestions.mockResolvedValue([
    { id: 'suggestion', name: 'Alex Chen', identity, evidence: [outlook] },
  ]);
  api.contactNameSuggestionEvidence.mockResolvedValue([outlook]);
  await render();
  expect(host.textContent).toContain('Outlook Mail');
  expect(host.textContent).not.toContain('outlook-mail');
  await act(async () => button('View evidence').click());
  expect(host.querySelector('[aria-label="Name evidence"]')?.textContent).toContain('Outlook Mail');
});

// align-contact-page-with-mocks D2: attention is the Contact details pane's section, saved at once; approval keeps it.
it('has no attention control and approval sends no attention', async () => {
  await render();
  expect(host.querySelector('.brief-attention-setting')).toBeNull();
  expect(host.textContent).toContain('Approving uses the Needs your attention choice below.');
  await act(async () => button('Approve name').click());
  expect(api.approveContactName.mock.calls[0]![0]).not.toHaveProperty('attention');
});

it('reads as Name in Brief, not approved yet, with Evidence, dismiss and the link action', async () => {
  await render();
  expect(host.textContent).toContain('Name in Brief');
  expect(host.textContent).toContain('Not approved yet');
  expect(host.querySelector('button[aria-label="View evidence"]')?.textContent).toBe('Evidence');
  expect(host.querySelector('button[aria-label="Dismiss suggestion"]')?.textContent).toBe('×');
  expect(
    [...host.querySelectorAll('button')].find((b) => b.textContent === 'Link to an existing contact…'),
  ).toBeDefined();
  expect([...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel')).toBeUndefined();
});

it('states what approval does to attention', () => {
  expect(approvalAttentionLine(UNKNOWN, EVERYONE)).toBe(
    'Unknown contacts default to Never. Approving a name releases it: then By priority, from Everyone else.',
  );
  expect(
    approvalAttentionLine(UNKNOWN, {
      level: 'never',
      source: { kind: 'group', groupId: 'g', name: 'Recruiters', rank: 1 },
    }),
  ).toBe('Unknown contacts default to Never. Approving a name releases it: then Never, from Recruiters.');
  expect(
    approvalAttentionLine(
      {
        level: 'always',
        explicit: true,
        inherited: { level: 'priorities', source: { kind: 'everyone' } },
        source: { kind: 'personal' },
      },
      EVERYONE,
    ),
  ).toBe('Approving a name keeps Always.');
  expect(approvalAttentionLine(UNKNOWN, undefined)).toBe(
    'Unknown contacts default to Never. Approving a name releases it: then By priority, from Everyone else.',
  );
});

// align-contact-page-with-mocks D2: an attention choice saved in the pane changes the Contact the review's revision
// covers, so the review re-reads its revision (keeping the typed name) and approval is not refused as stale.
it('re-reads its revision when the Contact’s attention changes, keeping the typed name', async () => {
  api.contactNameReviewRevision.mockResolvedValueOnce('before').mockResolvedValue('after');
  await render(UNKNOWN);
  await render(NEVER);
  await act(async () => button('Approve name').click());
  expect(api.approveContactName).toHaveBeenCalledWith(
    expect.objectContaining({ name: 'Alex Chen', expectedRevision: 'after' }),
  );
});

// Review finding: Escape in an unnamed Contact's review must not close it (the pane's other fields restore on Escape).
it('Escape in an unnamed Contact’s review does not close it', async () => {
  await render();
  const field = host.querySelector<HTMLInputElement>('input[aria-label="Contact name"]')!;
  await act(async () => field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(cancel).not.toHaveBeenCalled();
});

// Review finding: a known Contact without a name is not under the Unknown default, so approval releases nothing.
it('states no release for a known Contact without a name', () => {
  expect(
    approvalAttentionLine(
      {
        level: 'priorities',
        explicit: false,
        inherited: { level: 'priorities', source: { kind: 'everyone' } },
        source: { kind: 'everyone' },
      },
      EVERYONE,
      'known',
    ),
  ).toBeNull();
  expect(approvalAttentionLine(UNKNOWN, EVERYONE, 'unknown')).toBe(
    'Unknown contacts default to Never. Approving a name releases it: then By priority, from Everyone else.',
  );
});
