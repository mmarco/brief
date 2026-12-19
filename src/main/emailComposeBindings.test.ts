import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { open } from '../db';
import { activateAccount } from '../db/source/sourceRepositoryHelpers';
import { createEmailDraft } from '../db/email-compose/drafts';
import { renderEmailMarkdown, importEmailHtml } from '../shared/node/emailMarkup';
import { createEmailComposeBindings } from './emailComposeBindings';
import { createDevFixtures } from './devFixtures';
import { installDevFixtures } from './devFixturePort';
import type { ProviderAttemptRef } from '../shared/node/emailComposeProvider';

const sentEvidence = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock('../db/email-compose/sentEvidence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../db/email-compose/sentEvidence')>();
  sentEvidence.read.mockImplementation(actual.acquiredGmailSentEvidence);
  return { ...actual, acquiredGmailSentEvidence: sentEvidence.read };
});
let db: ReturnType<typeof open>;
beforeEach(() => {
  db = open(':memory:');
});
afterEach(() => {
  installDevFixtures(null);
  db.close();
  vi.unstubAllEnvs();
});

function bindingsFor(profileRoot: string) {
  return createEmailComposeBindings({
    platform: 'darwin',
    db: () => db,
    profileRoot,
    markup: {
      import: async (html) => importEmailHtml(html),
      shape: async (html) => html,
      render: async (_id, _revision, markdown) => renderEmailMarkdown(markdown),
    },
    changed: () => {},
  });
}
// Value: protects=BRIEF_GMAIL_FIXTURE_COMPOSE=check-fail fails the Sent-evidence read of Check again, so the outcome
// stays unknown even when acquisition holds the Sent message; fails_when=the knob is ignored, the read is still trusted,
// or it applies while the fixture is off; why_new=complete-uat-ws08-compose-sending 1.1 fix round 1 (D8); seam=none
it('check-fail makes Check again read fail and the outcome stays unknown', async () => {
  const active = activateAccount(db, 'gmail', 'me@example.test', null, 'unavailable');
  const draft = createEmailDraft(db, {
    accountId: active.account.id,
    provider: 'gmail',
    generation: active.connection.generation,
    kind: 'new',
    fields: { to: 'ana@example.test', cc: '', bcc: '', subject: 'Hello', markdown: 'Hello' },
    now: 1,
  });
  const fence = { provider: 'gmail' as const, accountId: draft.accountId, generation: draft.generation };
  const attempt: ProviderAttemptRef = {
    ...fence,
    logicalDraftId: draft.id,
    operationId: 'op',
    localRevision: draft.revision,
    attemptId: 'attempt-1',
    binding: { ...fence, draftId: 'r000001', messageId: 'fxd000001' },
    expectedRevision: { provider: 'gmail', token: 'fxd000001', semanticFingerprint: 'hash' },
    messageFingerprint: 'hash',
  };
  const port = await bindingsFor('/unused')
    .providers({ stageComposeFiles: vi.fn(), resolveComposeFiles: vi.fn(), releaseComposeFiles: vi.fn() })
    .providerFor(draft, draft, new AbortController().signal);
  const check = () => port.checkOutcome(attempt, new AbortController().signal);
  // Acquisition holds the Sent message: Check again confirms it.
  const evidence = { nativeMessageId: 'fxs000001', observedAt: 5 };
  sentEvidence.read.mockReturnValue(evidence);
  expect(await check()).toEqual({ kind: 'sent-confirmed', evidence });
  // A stray knob without the Gmail fixture changes nothing.
  installDevFixtures(createDevFixtures({ BRIEF_GMAIL_FIXTURE_COMPOSE: 'check-fail' }));
  expect(await check()).toEqual({ kind: 'sent-confirmed', evidence });
  // check-fail: the same evidence is never read, and the outcome stays unknown.
  installDevFixtures(createDevFixtures({ BRIEF_GMAIL_FIXTURE: '1', BRIEF_GMAIL_FIXTURE_COMPOSE: 'check-fail' }));
  sentEvidence.read.mockClear();
  expect(await check()).toEqual({ kind: 'unknown' });
  expect(sentEvidence.read).not.toHaveBeenCalled();
});
