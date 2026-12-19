import type { OutboxEntry } from '../../../../shared/web/inboxConversations';
/**
 * Inbox › Drafts & Sent (consolidate-inbox-filters "Drafts & Sent lists drafts and sent messages from every
 * source"): one list of outbox rows, each the Inbox Record Row led by its recipient ("To …", the label main
 * resolved, never a sender-written name). The sender card names the account and where the row lives
 * (compact-inbox-density-and-controls D1). Opening a row only reports it: nothing here reads or writes read state.
 */
import type { Ref } from 'react';
import type { InboxOutboxKind, InboxOutboxRow } from '../../../../shared/web/inboxConversations';
import type { InboxSource, InspectionItem } from '../../../../shared/web/sourceInspection';
import { CONTENT_SOURCE_LABELS } from '../content/sourceLabels';
import { recordRowClass } from '../RecordRow';
import { InboxRow, type InboxSenderCardSlot } from './InboxRow';
import { usePersonCards } from './personCards';

/** The app a held mail draft is edited in. */
const MAIL_APP: Partial<Record<InboxSource, string>> = {
  gmail: 'Gmail',
  'apple-mail': 'Apple Mail',
  'outlook-mail': 'Outlook',
};
const mailApp = (source: InboxSource): string => MAIL_APP[source] ?? CONTENT_SOURCE_LABELS[source];

/** Where each kind of outbox row lives, for the sender card's header. */
export const OUTBOX_PLACE: Readonly<Record<InboxOutboxKind, (source: InboxSource) => string>> = {
  'local-draft': () => 'Saved in Brief',
  'email-draft': () => 'Saved in Brief',
  'mail-draft': (source) => `Draft in ${mailApp(source)}`,
  sent: () => 'Sent',
};

/** The reader's line above a held mail draft Brief does not edit: it is read-only here and edited in its app. */
export const mailDraftNotice = (source: InboxSource): string => `This draft is edited in ${mailApp(source)}.`;

/** Whether a held mail draft can open in the shared composer. Main checks the selected account's capability. */
export const editsDraftInBrief = (source: InboxSource): boolean =>
  source === 'gmail' || source === 'apple-mail' || source === 'outlook-mail';

/** Where Edit draft opens: the Inbox composer on the draft's record (`/inbox/compose?draft=<recordId>`). */
export const editDraftPath = (recordId: string): string =>
  `/inbox/compose?${new URLSearchParams({ draft: recordId }).toString()}`;

/** The mark of a Teams draft whose send is pending: Teams did not confirm it, and Brief does not send it again. */
export const SEND_STATUS_UNKNOWN = 'Send status unknown';

/**
 * An outbox row as the Inbox Record Row draws it: the recipient leads, with no Contact card. A pending Teams draft
 * (it has no subject) shows "Send status unknown" in the subject place after the bar.
 */
export function outboxItem(row: InboxOutboxRow): InspectionItem {
  return {
    id: row.id,
    source: row.source,
    accountId: row.accountId,
    title: row.pending ? SEND_STATUS_UNKNOWN : row.subject,
    preview: row.excerpt,
    timestamp: row.timestamp,
    // Never shown: InboxRow draws no context, and an outbox row has none (A8).
    context: 'ambiguous',
    who: { kind: 'person', name: row.to, to: true, more: 0, contact: null, identity: null },
  };
}

export function InboxOutboxList({
  rows,
  selectedId,
  senderCard,
  onOpen,
  listRef,
  label = 'Drafts and sent messages',
  onScroll,
}: {
  rows: readonly OutboxEntry[];
  selectedId: string | null;
  /** A row's sender trigger and card (compact-inbox-density-and-controls D4); the card names the row's place. */
  senderCard?: ((row: InboxOutboxRow) => InboxSenderCardSlot | undefined) | undefined;
  onOpen(row: OutboxEntry): void;
  listRef?: Ref<HTMLOListElement> | undefined;
  label?: string | undefined;
  onScroll?: ((top: number) => void) | undefined;
}): JSX.Element {
  // A recipient has no Contact here, so no card is ever read; the rows still take the list's card cache.
  const cards = usePersonCards(rows);
  return (
    <ol
      ref={listRef}
      tabIndex={-1}
      className="brief-inbox__list"
      data-testid="inbox-outbox-list"
      aria-label={label}
      onScroll={onScroll ? (event) => onScroll(event.currentTarget.scrollTop) : undefined}
    >
      {rows.map((row) => (
        <li key={row.id}>
          <div data-row-id={row.id} className="brief-inbox__item">
            <InboxRow
              row={outboxItem(row)}
              selected={selectedId === row.id}
              onSelect={() => onOpen(row)}
              cards={cards}
              senderCard={senderCard?.(row)}
              className={recordRowClass({ selected: selectedId === row.id }, 'brief-inbox__row')}
            />
          </div>
        </li>
      ))}
    </ol>
  );
}
