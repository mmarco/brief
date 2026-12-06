/** Fixture-only Apple Mail compose transport. It never opens Mail, the native store, or osascript. */
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ComposeAccountFence,
  EmailComposeProvider,
  ProviderDraftBinding,
  ProviderDraftSnapshot,
  ProviderRevision,
  RenderedEmail,
} from '../../shared/node/emailComposeProvider';
import { validateProviderBinding } from '../../shared/node/emailComposeProvider';

type AppleBinding = Extract<ProviderDraftBinding, { provider: 'apple-mail' }>;
interface HeldDraft {
  logicalId: string;
  snapshot: ProviderDraftSnapshot;
}
interface FixtureState {
  version: 1;
  nextId: number;
  nextRevision: number;
  drafts: Record<string, HeldDraft>;
  acceptedAttempts: string[];
}
const empty = (): FixtureState => ({ version: 1, nextId: 900_000, nextRevision: 1, drafts: {}, acceptedAttempts: [] });
const isApple = (binding: ProviderDraftBinding): binding is AppleBinding => binding.provider === 'apple-mail';
const sameRevision = (a: ProviderRevision | null, b: ProviderRevision): boolean =>
  a?.provider === 'apple-mail' && a.token === b.token && a.semanticFingerprint === b.semanticFingerprint;
const sameBinding = (a: ProviderDraftBinding, b: ProviderDraftBinding): boolean =>
  isApple(a) &&
  isApple(b) &&
  a.provider === b.provider &&
  a.accountId === b.accountId &&
  a.generation === b.generation &&
  a.storeEpoch === b.storeEpoch &&
  a.nativeAccountId === b.nativeAccountId &&
  a.mailboxId === b.mailboxId &&
  a.messageId === b.messageId;
const copyMessage = (message: RenderedEmail): RenderedEmail => ({
  ...message,
  to: [...message.to],
  cc: [...message.cc],
  bcc: [...message.bcc],
  files: [],
  thread: message.thread ? { ...message.thread, references: [...message.thread.references] } : null,
});

export function createAppleMailComposeFixture(profileRoot: string): {
  provider(owner: ComposeAccountFence): EmailComposeProvider;
  binding(owner: ComposeAccountFence, nativeMessageId: string): AppleBinding | null;
} {
  const file = join(profileRoot, 'apple-mail-compose-fixture.json');
  const read = (): FixtureState => {
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as FixtureState;
      if (parsed.version !== 1 || !parsed.drafts || !Number.isSafeInteger(parsed.nextId))
        throw new Error('apple-compose-fixture-invalid');
      return parsed;
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return empty();
      throw error;
    }
  };
  const write = (state: FixtureState): void => {
    mkdirSync(profileRoot, { recursive: true, mode: 0o700 });
    const pending = `${file}.${randomUUID()}.tmp`;
    writeFileSync(pending, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
    renameSync(pending, file);
  };
  const owned = (owner: ComposeAccountFence, binding: ProviderDraftBinding): binding is AppleBinding =>
    isApple(binding) && validateProviderBinding(owner, binding).ok;
  const find = (state: FixtureState, owner: ComposeAccountFence, binding: ProviderDraftBinding): HeldDraft | null => {
    const draft = isApple(binding) ? state.drafts[binding.messageId] : undefined;
    return draft && owned(owner, binding) && sameBinding(draft.snapshot.binding, binding) ? draft : null;
  };
  return {
    binding(owner, nativeMessageId) {
      const draft = read().drafts[nativeMessageId];
      return draft && owned(owner, draft.snapshot.binding) ? (draft.snapshot.binding as AppleBinding) : null;
    },
    provider(owner) {
      return {
        capabilities: () => ({
          newMessage: true,
          reply: true,
          replyAll: true,
          forward: true,
          editDraft: true,
          unavailableReason: null,
        }),
        async readDraft(binding, signal) {
          if (!owned(owner, binding)) return { kind: 'unavailable', code: 'account-mismatch' };
          if (signal.aborted) return { kind: 'unavailable', code: 'fixture-cancelled' };
          const draft = find(read(), owner, binding);
          return draft ? { kind: 'found', snapshot: draft.snapshot } : { kind: 'gone' };
        },
        async saveDraft(input, signal) {
          if (
            owner.provider !== 'apple-mail' ||
            input.provider !== 'apple-mail' ||
            owner.accountId !== input.accountId ||
            owner.generation !== input.generation ||
            (input.binding && !owned(owner, input.binding))
          )
            return { kind: 'unavailable', code: 'account-mismatch' };
          if (signal.aborted) return { kind: 'unavailable', code: 'fixture-cancelled' };
          if (input.message.files.length) return { kind: 'unavailable', code: 'fixture-attachment-unavailable' };
          const state = read(),
            before = input.binding ? find(state, owner, input.binding) : null;
          if (input.binding && !before) return { kind: 'gone' };
          if (before && before.logicalId !== input.logicalDraftId)
            return { kind: 'unavailable', code: 'fixture-draft-mismatch' };
          if (before && !sameRevision(input.expectedRevision, before.snapshot.revision))
            return { kind: 'conflict', current: before.snapshot, candidate: null };
          if (!input.binding && input.expectedRevision) return { kind: 'unavailable', code: 'fixture-binding-invalid' };
          const binding: AppleBinding = before
            ? (before.snapshot.binding as AppleBinding)
            : {
                provider: 'apple-mail',
                accountId: owner.accountId,
                generation: owner.generation,
                storeEpoch: 'fixture-store',
                nativeAccountId: owner.accountId,
                mailboxId: 'fixture://Drafts',
                messageId: String(state.nextId++),
              };
          const snapshot: ProviderDraftSnapshot = {
            binding,
            revision: {
              provider: 'apple-mail',
              token: String(state.nextRevision++),
              semanticFingerprint: input.message.semanticFingerprint,
            },
            message: copyMessage(input.message),
          };
          state.drafts[binding.messageId] = { logicalId: input.logicalDraftId, snapshot };
          write(state);
          return { kind: 'saved', snapshot };
        },
        async discardDraft(input, signal) {
          if (!owned(owner, input.binding)) return { kind: 'unavailable', code: 'account-mismatch' };
          if (signal.aborted) return { kind: 'unavailable', code: 'fixture-cancelled' };
          const state = read(),
            draft = find(state, owner, input.binding);
          if (draft && draft.logicalId !== input.logicalDraftId)
            return { kind: 'unavailable', code: 'fixture-draft-mismatch' };
          if (!draft || !sameRevision(input.expectedRevision, draft.snapshot.revision))
            return { kind: 'conflict', current: draft?.snapshot ?? null };
          delete state.drafts[input.binding.messageId];
          write(state);
          return { kind: 'discarded' };
        },
        async dispatch(input, signal) {
          if (!owned(owner, input.binding)) return { kind: 'not-sent', code: 'account-mismatch' };
          if (signal.aborted) return { kind: 'not-sent', code: 'fixture-cancelled' };
          const state = read(),
            draft = find(state, owner, input.binding);
          if (draft && draft.logicalId !== input.logicalDraftId)
            return { kind: 'not-sent', code: 'fixture-draft-mismatch' };
          if (
            !draft ||
            !sameRevision(input.expectedRevision, draft.snapshot.revision) ||
            draft.snapshot.message.semanticFingerprint !== input.messageFingerprint
          )
            return { kind: 'conflict', current: draft?.snapshot ?? null };
          delete state.drafts[input.binding.messageId];
          state.acceptedAttempts.push(input.attemptId);
          write(state);
          return { kind: 'accepted', evidence: null };
        },
        async checkOutcome() {
          // Acceptance in the fixture is not an acquired Sent record or delivery proof.
          return { kind: 'unknown' };
        },
      };
    },
  };
}
