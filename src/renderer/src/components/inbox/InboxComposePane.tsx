/**
 * The Inbox reader pane's Gmail composer (add-gmail-compose task 6.4, gmail-compose spec "Composing from the mail
 * reader"): New message at `/inbox/compose`, Edit draft at `/inbox/compose?draft=<recordId>`.
 *
 *   • New message writes from the account the Inbox source choice names when it is a Gmail account allowed to send,
 *     else from the first account `composeAccounts()` lists. With none allowed to send it still opens, on the chosen
 *     Gmail account (the choice's, else the Inbox's first), and the composer asks for that account's grant (R56).
 *   • The account is settled once, as the composer opens: a source choice made later changes the list beside it, not
 *     its From (the composer's own From menu changes that).
 *   • Edit draft reads the draft record's account first, so a refused open names it in the grant dialog (R56).
 *   • New message saves its draft in Brief. The visit keeps nothing of the message.
 *     Open Inbox Drafts to resume it. A confirmed Send opens the ordinary conversation.
 */
import { useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { brief } from '../../lib/brief.js';
import { MailComposer } from '../compose/MailComposer';
import type { ComposeAccount, ComposeTarget, MailProvider } from '../../../../shared/web/emailCompose';
import { INBOX_VIEW_PATHS, type InboxSourceChoice } from '../../../../shared/web/inboxConversations';
import type { NewMessageSend } from '../../../../shared/web/newMessageSend';
import { useNewMessageDestination } from '../../lib/useNewMessageDestination';

/** A Gmail account the Inbox holds: the name the Inbox gives it, and its address (R57c: compose names it so). */
export interface InboxGmailAccount {
  accountId: string;
  label: string;
  address: string;
}

/** The longest `draft` an address may name, as the navigation screen accepts it. */
export const MAX_COMPOSE_DRAFT_PARAM = 1024;

/**
 * Prefer the chosen account, then a sendable account in the chosen provider, then the first sendable account.
 * With none allowed, use the chosen Gmail account or the Inbox's first to request its grant.
 */
export function newMessageAccount(
  choice: InboxSourceChoice,
  sendable: readonly ComposeAccount[],
  gmail: readonly InboxGmailAccount[],
): ComposeAccount | null {
  const named =
    choice.kind === 'source' &&
    (choice.source === 'gmail' || choice.source === 'apple-mail' || choice.source === 'outlook-mail')
      ? choice.accountId
      : null;
  const allowed =
    sendable.find((account) => account.accountId === named) ??
    (choice.kind === 'source' ? sendable.find((account) => account.provider === choice.source) : undefined) ??
    sendable[0];
  if (allowed) return allowed;
  const chosen = gmail.find((account) => account.accountId === named) ?? gmail[0];
  return chosen ? { accountId: chosen.accountId, address: chosen.address, provider: 'gmail' } : null;
}

interface Opening {
  target: ComposeTarget;
  account: ComposeAccount | undefined;
}

export function InboxComposePane({
  draft,
  resume,
  choice,
  choiceReady,
  gmailAccounts,
  onClosed,
}: {
  /** The draft's record id (Edit draft), or null for a New message. */
  draft: string | null;
  /** A private logical draft id recovered from Inbox Drafts; never a provider id. */
  resume: string | null;
  choice: InboxSourceChoice;
  choiceReady: boolean;
  /** The Inbox's Gmail accounts; null until they are known. */
  gmailAccounts: readonly InboxGmailAccount[] | null;
  onClosed: () => void;
}): JSX.Element | null {
  const [sendable, setSendable] = useState<ComposeAccount[] | null>(null);
  /** The draft record's account: undefined while it is read, null when it names none. */
  const [draftAccount, setDraftAccount] = useState<ComposeAccount | null | undefined>(undefined);
  const [opening, setOpening] = useState<Opening | 'none' | null>(null);
  const [sentAttempt, setSentAttempt] = useState<NewMessageSend | null>(null);
  const newAccount = opening && opening !== 'none' && opening.target.kind === 'new' ? opening.account : undefined;
  useNewMessageDestination(sentAttempt, newAccount?.accountId ?? '');

  useEffect(() => {
    let live = true;
    brief()
      .composeAccounts()
      .then(
        (list) => live && setSendable(list),
        () => live && setSendable([]),
      );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (draft === null || resume !== null) return;
    let live = true;
    brief()
      .inspectContent(draft)
      .then(
        (detail) => {
          if (!live) return;
          const provider =
            detail?.source === 'gmail' || detail?.source === 'apple-mail' || detail?.source === 'outlook-mail'
              ? (detail.source as MailProvider)
              : null;
          const address =
            provider && detail
              ? (('accountAddress' in detail ? detail.accountAddress : null) ?? detail.accountLabel)
              : null;
          setDraftAccount(
            provider && detail && detail.accountId !== null && address !== null
              ? { accountId: detail.accountId, address, provider }
              : null,
          );
        },
        () => live && setDraftAccount(null),
      );
    return () => {
      live = false;
    };
  }, [draft, resume]);

  useEffect(() => {
    if (opening !== null) return;
    if (resume !== null) {
      setOpening({ target: { kind: 'resume', composeId: resume }, account: undefined });
      return;
    }
    if (sendable === null) return;
    if (draft !== null) {
      if (draftAccount === undefined) return;
      // The address main writes from, when the account may send; else the record's account address.
      const listed = draftAccount ? sendable.find((account) => account.accountId === draftAccount.accountId) : null;
      setOpening({ target: { kind: 'draft', recordId: draft }, account: listed ?? draftAccount ?? undefined });
      return;
    }
    if (!choiceReady || (sendable.length === 0 && gmailAccounts === null)) return;
    const account = newMessageAccount(choice, sendable, gmailAccounts ?? []);
    setOpening(account ? { target: { kind: 'new', accountId: account.accountId }, account } : 'none');
  }, [opening, sendable, draft, resume, draftAccount, choiceReady, choice, gmailAccounts]);

  // No Gmail account: New message is absent from the sidebar, and its address opens the Inbox.
  if (opening === 'none') return <Navigate replace to={INBOX_VIEW_PATHS.all} />;
  if (opening === null) return null;
  return (
    <MailComposer
      key={JSON.stringify(opening.target)}
      target={opening.target}
      placement="pane"
      account={opening.account}
      onClosed={onClosed}
      {...(newAccount
        ? {
            onSendStarted: (attemptId: string, draftId: string) =>
              setSentAttempt({ source: newAccount.provider, accountId: newAccount.accountId, draftId, attemptId }),
          }
        : {})}
    />
  );
}
