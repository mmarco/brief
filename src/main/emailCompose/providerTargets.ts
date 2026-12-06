import type { Db } from '../../db';
import { emailComposeTarget, type HeldEmailTarget } from '../../db/email-compose/targets';
import { findEmailPreparation } from '../../db/email-compose/drafts';
import {
  parseAddressList,
  EMAIL_BODY_MAX_CHARACTERS,
  type ComposeReplyPreview,
  type ComposeReplyTarget,
  type ComposeTarget,
} from '../../shared/web/emailCompose';
import type { ComposeAccountContext, ResolvedComposeTarget } from './service';
import { replyAddressing, replyFields, type ComposeHeldMessage } from './targets';
import type { EmailReplyQuoteResult } from '../../shared/node/emailReplyQuote';

export interface ProviderTargetDeps {
  db(): Db;
  account(accountId: string): Promise<ComposeAccountContext>;
  /** Reads complete safe content for this exact held source version; decline if unavailable or lossy. */
  readBody(held: HeldEmailTarget): Promise<{ markdown: string; complete: boolean }>;
  prepareReplyQuote(markdown: string): Promise<EmailReplyQuoteResult>;
}

/**
 * A new message's To (add-contact-ask-and-reply D148): each entry must be exactly one address by the composer's own
 * parser, checked before anything is read or written.
 */
function recipients(entries: readonly string[]): string {
  for (const entry of entries) {
    const parsed = parseAddressList(entry);
    if (parsed.valid.length !== 1 || parsed.invalid.length > 0) throw new Error('compose-invalid-recipient');
  }
  return entries.map((entry) => entry.trim()).join(', ');
}

/** The held message and its account, fenced to the held generation; refuses a draft as a reply parent. */
async function heldParent(
  deps: Pick<ProviderTargetDeps, 'db' | 'account'>,
  recordId: string,
): Promise<{ held: HeldEmailTarget; account: ComposeAccountContext }> {
  const held = emailComposeTarget(deps.db(), recordId);
  if (!held) throw new Error('email-compose-target-gone');
  const account = await deps.account(held.accountId);
  if (
    account.accountId !== held.accountId ||
    account.provider !== held.provider ||
    account.generation !== held.generation
  )
    throw new Error('email-compose-account-changed');
  return { held, account };
}

/** A held message's addressing facts: its participants and Reply-To, from the payload only. */
function heldMessage(held: HeldEmailTarget): Omit<ComposeHeldMessage, 'bodyMarkdown'> {
  const payload = held.payload;
  const replyTo =
    payload.source === 'outlook-mail'
      ? payload.replyTo.map((part) => part.address).join(', ')
      : (payload.headers.find((header) => header.name.toLowerCase() === 'reply-to')?.value ?? '');
  return {
    provider: held.provider,
    accountId: held.accountId,
    recordId: held.recordId,
    nativeMessageId: payload.messageId,
    isDraft: held.isDraft,
    subject: payload.title ?? '',
    replyTo,
    participants: payload.participants
      .filter((part) => part.kind === 'email' && ['sender', 'to', 'cc', 'bcc'].includes(part.role))
      .map((part) => ({
        role: part.role as 'sender' | 'to' | 'cc' | 'bcc',
        address: part.value,
      })),
  };
}

/**
 * The reply box's recipients before any draft (edit-email-recipients D4): the draft's addressing rule over held data.
 * It reads no body and needs no compose grant, so `account` here is the grant-free account read.
 */
export function createReplyPreviewer(deps: Pick<ProviderTargetDeps, 'db' | 'account'>) {
  return async (
    target: ComposeReplyTarget,
  ): Promise<{ account: ComposeAccountContext; preview: ComposeReplyPreview }> => {
    const { held, account } = await heldParent(deps, target.recordId);
    if (held.isDraft) throw new Error('email-compose-draft-parent');
    const { to, cc, subject } = replyAddressing(target.kind, heldMessage(held), account);
    // Names only for the shown recipients, and only where the held message gives one.
    const shown = new Set(parseAddressList(`${to}, ${cc}`).valid.map((address) => address.toLowerCase()));
    const names: Record<string, string> = {};
    for (const part of held.payload.participants) {
      const address = part.value.toLowerCase(),
        name = part.name?.trim();
      if (part.kind === 'email' && name && shown.has(address) && !(address in names)) names[address] = name;
    }
    return { account, preview: { to, cc, subject, names } };
  };
}

/** Source-held record resolution for initial composer fields; provider binding is rechecked by the initializer. */
export function createProviderTargetResolver(deps: ProviderTargetDeps) {
  return async (target: Exclude<ComposeTarget, { kind: 'resume' }>): Promise<ResolvedComposeTarget> => {
    if (target.kind === 'new') {
      const to = recipients(target.to ?? []);
      const account = await deps.account(target.accountId);
      return { account, kind: 'new', fields: { to, cc: '', bcc: '', subject: '', markdown: '' } };
    }
    const { held, account } = await heldParent(deps, target.recordId);
    if (target.kind === 'draft') {
      if (!held.isDraft) throw new Error('email-compose-target-not-draft');
      // initializeDraft reads the current provider draft and imports actual content.
      return {
        account,
        kind: 'draft',
        parentRecordId: held.recordId,
        fields: { to: '', cc: '', bcc: '', subject: '', markdown: '' },
      };
    }
    if (held.isDraft) throw new Error('email-compose-draft-parent');
    if (target.kind === 'reply' || target.kind === 'reply-all') {
      const existing = findEmailPreparation(deps.db(), account.accountId, target.kind, held.recordId);
      if (existing) {
        if (existing.provider !== account.provider || existing.generation !== account.generation)
          throw new Error('email-compose-account-changed');
        return {
          account,
          kind: target.kind,
          parentRecordId: held.recordId,
          existingId: existing.id,
          fields: existing.fields,
        };
      }
    }
    const body = await deps.readBody(held);
    if (!body.complete) throw new Error('email-compose-parent-body-unavailable');
    let markdown = body.markdown;
    if (target.kind === 'reply' || target.kind === 'reply-all') {
      const prepared = await deps.prepareReplyQuote(markdown);
      if (prepared.kind !== 'ok') throw new Error('email-compose-parent-body-unavailable');
      const current = await heldParent(deps, target.recordId);
      if (JSON.stringify(current.held) !== JSON.stringify(held)) throw new Error('email-compose-target-changed');
      const currentBody = await deps.readBody(current.held);
      if (!currentBody.complete || currentBody.markdown !== body.markdown)
        throw new Error('email-compose-target-changed');
      markdown = prepared.markdown;
    }
    const message: ComposeHeldMessage = { ...heldMessage(held), bodyMarkdown: markdown };
    const fields = replyFields(target.kind, message, account);
    if (fields.markdown.length > EMAIL_BODY_MAX_CHARACTERS) throw new Error('email-compose-parent-body-unavailable');
    return {
      account,
      kind: target.kind,
      parentRecordId: held.recordId,
      fields,
    };
  };
}
