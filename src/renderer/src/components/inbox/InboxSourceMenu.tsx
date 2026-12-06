/** Scope and account options for the Inbox Sources popover. */
import type { ReactNode } from 'react';
import { INBOX_FEED_SOURCES, type InboxSource } from '../../../../shared/web/sourceInspection';
import { inboxChoiceKey, type InboxSourceChoice, type InboxView } from '../../../../shared/web/inboxConversations';
import type { InboxCountKey } from '../../lib/useInboxFilterCounts';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';
import { SourceLogo } from '../ui/SourceLogo';
import type { CheckSummary, SourcesMenuProps } from './CheckStatus';

/** The count each view's menu shows: what that view lists. */
export const VIEW_UNIT: Record<InboxView, InboxCountKey> = {
  all: 'all',
  unread: 'unread',
  threads: 'threadsWithNewReplies',
  starred: 'starred',
  drafts: 'drafts',
  sent: 'sent',
};
/** The spoken unit after a menu count, as the sidebar names it. */
const UNIT_WORDS: Record<InboxView, string> = {
  all: 'in Inbox',
  unread: 'unread',
  threads: 'with new replies',
  starred: 'starred',
  drafts: 'drafts',
  sent: 'sent',
};

export interface InboxMenuAccount {
  accountId: string;
  source: InboxSource;
  label: string;
}

function optionLabel(choice: InboxSourceChoice): string {
  if (choice.kind === 'all') return 'All sources';
  if (choice.kind === 'group') return choice.group === 'email' ? 'Email only' : 'Messaging only';
  return CONTENT_SOURCE_LABELS[choice.source];
}

/** The choice's name for the list head: "All sources", "Email only", "Gmail" or "Gmail · me@x". */
export function inboxChoiceLabel(choice: InboxSourceChoice, accounts: readonly InboxMenuAccount[]): string {
  const label = optionLabel(choice);
  if (choice.kind !== 'source' || !choice.accountId) return label;
  const account = accounts.find((value) => value.accountId === choice.accountId);
  return account ? `${label} · ${account.label}` : label;
}

function MenuCount({ n, unit, unavailable }: { n: number | null; unit: string; unavailable: boolean }): JSX.Element {
  return n === null ? (
    <span className="inbox-menu__count">
      {unavailable ? '—' : '…'}
      <span className="brief-visually-hidden">{unavailable ? ' count unavailable' : ' count pending'}</span>
    </span>
  ) : (
    <span className="inbox-menu__count">
      {n.toLocaleString()}
      <span className="brief-visually-hidden"> {unit}</span>
    </span>
  );
}

const SCOPES: readonly InboxSourceChoice[] = [
  { kind: 'all' },
  { kind: 'group', group: 'email' },
  { kind: 'group', group: 'messaging' },
];

export function inboxChoiceShortLabel(choice: InboxSourceChoice, accounts: readonly InboxMenuAccount[]): string {
  if (choice.kind !== 'source' || !choice.accountId) return optionLabel(choice);
  return accounts.find((account) => account.accountId === choice.accountId)?.label ?? optionLabel(choice);
}

export function InboxSourceMenu({
  choice,
  view,
  accounts,
  count,
  onChoose,
  status,
  providerStatus,
  coverage,
  countsUnavailable,
  menuContainer,
  menuProps,
}: {
  choice: InboxSourceChoice;
  view: InboxView;
  accounts: readonly InboxMenuAccount[];
  count(choice: InboxSourceChoice): number | null;
  onChoose(choice: InboxSourceChoice): void;
  status(accountId: string): ReactNode;
  providerStatus(accountIds: readonly string[]): CheckSummary;
  coverage: ReactNode;
  countsUnavailable: boolean;
  menuContainer?: HTMLElement | null | undefined;
  menuProps?(key: string): SourcesMenuProps;
}): JSX.Element {
  const unit = UNIT_WORDS[view];
  const selected = inboxChoiceKey(choice);
  const countOf = (option: InboxSourceChoice) => (
    <MenuCount n={count(option)} unit={unit} unavailable={countsUnavailable} />
  );
  return (
    <>
      <div className="inbox-sources__scopes" aria-label="Show messages from" role="group">
        <h2 className="inbox-sources__heading">Show messages from</h2>
        {SCOPES.map((option) => {
          const key = inboxChoiceKey(option);
          return (
            <Button
              key={key}
              variant="ghost"
              size="compact"
              className="inbox-sources__option"
              aria-pressed={selected === key}
              onClick={() => onChoose(option)}
            >
              <Icon name="check" size={16} className="inbox-sources__check" />
              <span className="inbox-sources__label">{optionLabel(option)}</span>
              {countOf(option)}
            </Button>
          );
        })}
        {accounts.length && choice.kind === 'all' ? (
          <details className="inbox-check__coverage inbox-check__coverage--details">
            <summary aria-label="Source coverage">Coverage</summary>
            {coverage}
          </details>
        ) : null}
      </div>
      {accounts.length ? (
        <div className="inbox-sources__providers" role="group" aria-label="Providers">
          {INBOX_FEED_SOURCES.map((source) => {
            const sourceAccounts = accounts.filter((account) => account.source === source);
            const [first] = sourceAccounts;
            if (!first) return null;
            const option: InboxSourceChoice = { kind: 'source', source, accountId: null };
            const providerSelected = choice.kind === 'source' && choice.source === source;
            const label = CONTENT_SOURCE_LABELS[source];
            const multiAccount = sourceAccounts.length > 1;
            const health = multiAccount ? providerStatus(sourceAccounts.map((account) => account.accountId)) : null;
            const row = (
              <Button
                variant="ghost"
                size="compact"
                className="inbox-sources__option inbox-sources__provider"
                aria-pressed={providerSelected}
                onClick={multiAccount ? undefined : () => onChoose(option)}
              >
                <SourceLogo source={source} size={16} />
                <span className="inbox-sources__label">
                  <strong>{label}</strong>
                  {health ? (
                    <span className="inbox-sources__status" data-kind={health.kind}>
                      {sourceAccounts.length} accounts · {health.label}
                    </span>
                  ) : (
                    status(first.accountId)
                  )}
                </span>
                {countOf(option)}
                {multiAccount ? <Icon name="chevron_right" size={16} /> : null}
              </Button>
            );
            if (!multiAccount) return <div key={source}>{row}</div>;
            return (
              <DropdownMenu key={source} modal={false} {...menuProps?.(source)}>
                <DropdownMenuTrigger asChild>{row}</DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  portalContainer={menuContainer}
                  aria-label={`${label} accounts`}
                  className="inbox-menu inbox-menu--accounts"
                >
                  <DropdownMenuRadioGroup value={selected}>
                    <DropdownMenuRadioItem
                      value={inboxChoiceKey(option)}
                      className="inbox-menu__item"
                      onSelect={() => onChoose(option)}
                    >
                      <span className="inbox-menu__label">All accounts</span>
                      {countOf(option)}
                    </DropdownMenuRadioItem>
                    {sourceAccounts.map((account) => {
                      const accountChoice = { ...option, accountId: account.accountId };
                      return (
                        <DropdownMenuRadioItem
                          key={account.accountId}
                          value={inboxChoiceKey(accountChoice)}
                          className="inbox-menu__item"
                          onSelect={() => onChoose(accountChoice)}
                        >
                          <span className="inbox-menu__label">
                            <strong>{account.label}</strong>
                            {status(account.accountId)}
                          </span>
                          {countOf(accountChoice)}
                        </DropdownMenuRadioItem>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            );
          })}
        </div>
      ) : null}
      {!accounts.length || choice.kind !== 'all' ? <div className="inbox-check__coverage">{coverage}</div> : null}
    </>
  );
}
