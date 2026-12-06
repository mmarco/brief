import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAppleMailComposeFixture } from './appleMailComposeFixture';
import type { ComposeAccountFence, ProviderSaveInput, RenderedEmail } from '../../shared/node/emailComposeProvider';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const root = () => {
  const path = mkdtempSync(join(tmpdir(), 'brief-apple-compose-fixture-'));
  roots.push(path);
  return path;
};
const owner: ComposeAccountFence = { provider: 'apple-mail', accountId: 'apple-1', generation: 2 };
const message: RenderedEmail = {
  from: 'me@example.test',
  to: ['ana@example.test'],
  cc: [],
  bcc: [],
  subject: 'Plans',
  html: '<p>Hello</p>',
  text: 'Hello',
  semanticFingerprint: 'a'.repeat(64),
  files: [],
  thread: null,
};
const input: ProviderSaveInput = {
  ...owner,
  logicalDraftId: 'logical-1',
  operationId: 'save-1',
  localRevision: 1,
  binding: null,
  expectedRevision: null,
  message,
};

it('persists fixture-only drafts across a fresh fixture instance and refuses a stale revision', async () => {
  const path = root();
  const fixture = createAppleMailComposeFixture(path);
  const saved = await fixture.provider(owner).saveDraft(input, new AbortController().signal);
  expect(saved.kind).toBe('saved');
  if (saved.kind !== 'saved') return;
  expect(fixture.binding(owner, saved.snapshot.binding.messageId)).toEqual(saved.snapshot.binding);
  const relaunched = createAppleMailComposeFixture(path);
  expect(await relaunched.provider(owner).readDraft(saved.snapshot.binding, new AbortController().signal)).toEqual({
    kind: 'found',
    snapshot: saved.snapshot,
  });
  const changed = await relaunched.provider(owner).saveDraft(
    {
      ...input,
      operationId: 'save-2',
      localRevision: 2,
      binding: saved.snapshot.binding,
      expectedRevision: { ...saved.snapshot.revision, token: 'stale' },
    },
    new AbortController().signal,
  );
  expect(changed).toMatchObject({ kind: 'conflict', current: saved.snapshot });
  expect(relaunched.binding(owner, 'unrelated-message')).toBeNull();
});

it('accepts one fixture dispatch and leaves outcome unknown without acquired Sent evidence', async () => {
  const fixture = createAppleMailComposeFixture(root());
  const signal = new AbortController().signal;
  const saved = await fixture.provider(owner).saveDraft(input, signal);
  expect(saved.kind).toBe('saved');
  if (saved.kind !== 'saved') return;
  const attempt = {
    ...input,
    attemptId: 'attempt-1',
    authorizationId: 'auth-1',
    binding: saved.snapshot.binding,
    expectedRevision: saved.snapshot.revision,
    messageFingerprint: message.semanticFingerprint,
  };
  expect(await fixture.provider(owner).dispatch(attempt, signal)).toEqual({ kind: 'accepted', evidence: null });
  expect(await fixture.provider(owner).checkOutcome(attempt, signal)).toEqual({ kind: 'unknown' });
  expect(await fixture.provider(owner).readDraft(saved.snapshot.binding, signal)).toEqual({ kind: 'gone' });
  expect(await fixture.provider(owner).dispatch(attempt, signal)).toMatchObject({ kind: 'conflict' });
});

it('does not let another private draft mutate the same fixture binding', async () => {
  const fixture = createAppleMailComposeFixture(root());
  const signal = new AbortController().signal;
  const saved = await fixture.provider(owner).saveDraft(input, signal);
  expect(saved.kind).toBe('saved');
  if (saved.kind !== 'saved') return;
  const wrongOwner = {
    ...input,
    logicalDraftId: 'other-logical-draft',
    binding: saved.snapshot.binding,
    expectedRevision: saved.snapshot.revision,
  };
  expect(await fixture.provider(owner).saveDraft(wrongOwner, signal)).toMatchObject({ kind: 'unavailable' });
  expect(await fixture.provider(owner).discardDraft(wrongOwner, signal)).toMatchObject({ kind: 'unavailable' });
  expect(
    await fixture.provider(owner).dispatch(
      {
        ...wrongOwner,
        attemptId: 'another-attempt',
        authorizationId: 'another-auth',
        messageFingerprint: message.semanticFingerprint,
      },
      signal,
    ),
  ).toMatchObject({ kind: 'not-sent' });
  expect(await fixture.provider(owner).readDraft(saved.snapshot.binding, signal)).toEqual({
    kind: 'found',
    snapshot: saved.snapshot,
  });
});
