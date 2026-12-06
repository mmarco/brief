/**
 * Reply, Reply all and Forward below an expanded mail body (add-gmail-compose, spec "Composing from the mail reader").
 * Supported mail accounts open a `MailComposer` inline, From the account that holds the message.
 * Apple Mail actions remain disabled unless main explicitly includes the account in its eligible catalog.
 *
 * One composer per kind and message (R50): choosing a kind whose composer is open focuses it; another kind opens its
 * own. The open kinds live in `lib/composeSessions.ts`, not in this component (R49): the thread reader's rows are
 * virtualized, collapsible and remounted by Refresh, and Ask's pane closes in place, so a row that mounts again
 * reopens each composer, and main answers with the same session and Gmail draft. Only a composer's deliberate end
 * (Close, Discard, sent) forgets it. The registry (`lib/composeRegistry.ts`) keeps one composer per target across
 * readers, and the app's `ComposeGuard` owns leave prompts and the sent notice. `account`, the account that holds the
 * message, lets a composer name it in the compose-grant dialog before main gives it a session (task 6.3).
 * Inside the shared live reader (a `ReaderReplyContext`), nothing renders here: the reader's reply box offers the
 * actions (improve-inbox-reply-composers D5).
 */
import { useContext, useEffect, useRef, useState } from 'react';
import type { ComposeAccount, MailProvider } from '../../../../shared/web/emailCompose';
import type { InboxSource } from '../../../../shared/web/sourceInspection';
import { brief } from '../../lib/brief';
import { composerKey, focusComposer } from '../../lib/composeRegistry';
import {
  answerSession,
  focusRequested,
  forgetAnswer,
  openAnswer,
  openAnswers,
  subscribeAnswers,
  type AnswerKind,
} from '../../lib/composeSessions';
import { MailComposer } from '../compose/MailComposer';
import { ReaderReplyContext } from '../inbox/readerReplyContext';
import { Button } from '../ui/button';
import { APPLE_MAIL_COMPOSE_UNAVAILABLE, MailComposePlaceholders } from './MailMessageActions';

const ACTIONS: { kind: AnswerKind; label: string }[] = [
  { kind: 'reply', label: 'Reply' },
  { kind: 'reply-all', label: 'Reply all' },
  { kind: 'forward', label: 'Forward' },
];

export function MailComposeActions({
  source,
  recordId,
  account,
}: {
  source: InboxSource;
  recordId: string;
  account?: Pick<ComposeAccount, 'accountId' | 'address'> | undefined;
}): JSX.Element | null {
  // The shared reader's reply box offers Reply, Reply all and Forward there (improve-inbox-reply-composers D5).
  if (useContext(ReaderReplyContext)) return null;
  if (source !== 'gmail' && source !== 'apple-mail' && source !== 'outlook-mail') return <MailComposePlaceholders />;
  // A different message starts from its own open composers: state never carries over.
  return (
    <GmailComposeActions
      key={recordId}
      recordId={recordId}
      provider={source}
      account={account ? { ...account, provider: source as MailProvider } : undefined}
    />
  );
}

/**
 * Whether composition is unavailable for the account that holds a message: Apple Mail stays unavailable unless main's
 * eligible catalog includes the account. The toolbar Reply and the actions below the body share this check.
 */
export function useMailComposeUnavailable(provider: string, accountId: string | null | undefined): boolean {
  const [enabledAppleAccount, setEnabledAppleAccount] = useState<string | null>(null);
  useEffect(() => {
    if (provider !== 'apple-mail' || !accountId) return;
    let current = true;
    void brief()
      .composeAccounts()
      .then((accounts) => {
        if (current)
          setEnabledAppleAccount(
            accounts.some((row) => row.accountId === accountId && row.provider === provider) ? accountId : null,
          );
      })
      .catch(() => {
        if (current) setEnabledAppleAccount(null);
      });
    return () => {
      current = false;
    };
  }, [provider, accountId]);
  return provider === 'apple-mail' && (!accountId || enabledAppleAccount !== accountId);
}

function GmailComposeActions({
  recordId,
  provider,
  account,
}: {
  recordId: string;
  provider: MailProvider;
  account: ComposeAccount | undefined;
}): JSX.Element {
  const unavailable = useMailComposeUnavailable(provider, account?.accountId);
  const unavailableReason = APPLE_MAIL_COMPOSE_UNAVAILABLE;
  // The composers open when the row mounted are reopened ones: they open without taking focus, except one the user
  // chose while no row was mounted (the toolbar Reply on a collapsed reader row).
  const [reopened] = useState(() => new Set(openAnswers(recordId).filter((kind) => !focusRequested(recordId, kind))));
  const [open, setOpen] = useState<AnswerKind[]>(() => openAnswers(recordId));
  const shown = useRef(open);
  shown.current = open;
  const group = useRef<HTMLDivElement>(null);
  // Every choice goes through the store (the button here and the toolbar Reply alike, decision 2). Only the host
  // around the control that chose opens the kind; another host of the same message (Inbox and Ask) only focuses a
  // composer it already shows, so the composer never opens in the wrong host.
  useEffect(
    () =>
      subscribeAnswers(recordId, (_kinds, chosen, origin) => {
        if (chosen === null) return false;
        // The control is one of this host's buttons, or sits in the message scope (row or article) around it.
        const here = group.current;
        const scope = origin?.closest('[data-message-action-scope]') ?? null;
        const mine = !origin || (here !== null && (here.contains(origin) || scope?.contains(here) === true));
        const key = composerKey({ kind: chosen, recordId });
        // A composer for the kind is already open, here or in another host (the reader's reply box, Ask): it takes
        // focus and no second one mounts. Focused counts as taken, so no composer that mounts later takes focus too.
        if (key !== null && focusComposer(key)) return true;
        if (!mine) return false;
        // Not open here, or listed but not claimed yet: it opens (or will open) focused.
        reopened.delete(chosen);
        if (!shown.current.includes(chosen)) {
          shown.current = [...shown.current, chosen];
          setOpen(shown.current);
        }
        return true;
      }),
    [recordId, reopened],
  );
  const choose = (kind: AnswerKind, from: Element): void => openAnswer(recordId, kind, from);
  const ended = (kind: AnswerKind): void => {
    shown.current = shown.current.filter((k) => k !== kind);
    setOpen((now) => now.filter((k) => k !== kind));
  };
  return (
    <>
      <div ref={group} className="mail-compose-actions" role="group" aria-label="Email actions">
        {ACTIONS.map(({ kind, label }) => (
          <Button
            key={kind}
            variant="secondary"
            size="compact"
            disabled={unavailable}
            title={unavailable ? unavailableReason : undefined}
            onClick={(event) => choose(kind, event.currentTarget)}
          >
            {label}
          </Button>
        ))}
      </div>
      {unavailable && <p className="reader-placeholder-help">{unavailableReason}</p>}
      {open.map((kind) => (
        <AnswerComposer
          key={`${kind}:${recordId}`}
          kind={kind}
          recordId={recordId}
          account={account}
          reopened={reopened.has(kind)}
          onEnded={() => ended(kind)}
        />
      ))}
    </>
  );
}

function AnswerComposer({
  kind,
  recordId,
  account,
  reopened,
  onEnded,
}: {
  kind: AnswerKind;
  recordId: string;
  account: ComposeAccount | undefined;
  reopened: boolean;
  onEnded: () => void;
}): JSX.Element {
  /** The session this composer reported; a composer that yielded to another one never had one. */
  const held = useRef<string | null>(null);
  return (
    <MailComposer
      target={{ kind, recordId }}
      placement="inline"
      account={account}
      autoFocus={!reopened}
      onSession={(composeId, accountId) => {
        held.current = composeId;
        answerSession(recordId, kind, composeId, accountId);
      }}
      onClosed={() => {
        forgetAnswer(recordId, kind, held.current);
        onEnded();
      }}
      // It gave way to the composer that holds this target: the store entry is that one's and stays.
      onYielded={onEnded}
    />
  );
}
