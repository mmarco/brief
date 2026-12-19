import { ChatMessageActions } from '../chat/ChatMessageActions.js';
import { ChatMessageView } from '../chat/ChatMessageView.js';
import { ContactProfileHover, type UnresolvedIdentity } from '../ContactProfileHover.js';
import { unresolvedIdentity } from '../content-detail/unresolvedParty.js';
import { DrilldownLink as Link } from '../NavigationLink.js';
import type { ConversationEntry } from '../../lib/conversationLayout.js';
import type { ConversationParty } from '../../../../shared/web/types.js';
import type { ConversationRow as Row } from '../../lib/useConversationPages.js';
import type { Thumbnail } from '../../lib/useConversationMedia.js';
import { contentHref } from '../../lib/openContent.js';
import { conversationHref } from '../../../../shared/web/chat.js';
import { formatAllDayKey } from '../../lib/calendarTime.js';
import { markdownPreview } from '../markdown/markdown.js';
import { Avatar } from '../Avatar.js';
import { SourceLogo } from '../ui/SourceLogo.js';
import { Icon } from '../ui/Icon.js';
import { TruncatedText } from './TruncatedText.js';
import { bodyDialect } from '../../../../shared/web/sourceBody/index.js';
import type { ExpandedMessages } from '../../lib/useExpandedMessages.js';
import { brief } from '../../lib/brief';
import { showToast } from '../../lib/openInSource';
import { MediaPreview } from './MediaPreview.js';
import { REACTION_REASON_TEXT } from '../../../../shared/web/messageReactions.js';
import { useMessageReaction } from '../../lib/useMessageReaction.js';
import { ReactionGlyph, ReactionNoteLine, reactionEmojiOf } from '../content-detail/MessageReactions.js';
import {
  attachmentSummary,
  eventPeople,
  eventWhen,
  senderLabel,
  sharedSenderNote,
  sourceName,
  timeOf,
} from './format.js';

export interface RowContext {
  contactName: string;
  avatarUri: string | null;
  /** False when the Contact's name is a fallback title, so its avatar shows a glyph (docs/DESIGN.md). */
  nameKnown?: boolean | undefined;
  thumbnails: ReadonlyMap<string, Thumbnail[]>;
  onOpen(recordId: string): void;
  locale?: string | undefined;
  /** The record's whole text past its excerpt (Show more); null when it is no longer there. */
  fullText?: ((recordId: string) => Promise<string | null>) | undefined;
  /** A Slack record's saved custom emoji of its whole text, known once `fullText` read it. */
  fullEmoji?:
    ((recordId: string) => import('../../../../shared/web/sourceEmoji.js').SourceEmojiMap | undefined) | undefined;
  /** Which messages are expanded, and their whole text; one entry per record, kept outside the rows. */
  expansion: ExpandedMessages;
  /** Open an email in the rail's email pane (native-email-rendering D11); absent, emails expand in place. */
  openEmail?: ((recordId: string) => void) | undefined;
  onOpenSlack?: ((recordId: string, trigger: HTMLButtonElement) => void) | undefined;
  selectedSlackRecordId?: string | undefined;
  onRefresh?: (() => void) | undefined;
}

/** Every email source: each offers "Show email" when the page has an email pane. */
const EMAIL = new Set(['gmail', 'apple-mail', 'outlook-mail']);
const MESSAGES = new Set(['imessage', 'whatsapp', 'slack']);
const EVENTS = new Set(['google-calendar', 'apple-calendar']);

const partyContacts = (party: ConversationParty | undefined): Array<{ id: string; displayName: string }> => {
  if (!party || party.self || party.resource) return [];
  if (party.shared) return party.shared.holders.map((holder) => ({ id: holder.id, displayName: holder.name }));
  return party.contactId ? [{ id: party.contactId, displayName: party.name ?? party.value }] : [];
};

/** A party no Contact holds previews its recorded identity; the user and this page's Contact need none. */
const partyUnresolved = (
  party: ConversationParty | undefined,
  source: Row['source'],
  conversationLabel?: string | null,
): UnresolvedIdentity | undefined =>
  !party || party.self || party.resource || party.matchedHere
    ? undefined
    : unresolvedIdentity(source, party.value, party.name, conversationLabel);

function PartyLabel({
  party,
  contactName,
  source,
}: {
  party: ConversationParty;
  contactName: string;
  source: Row['source'];
}): JSX.Element {
  const name = party.self ? 'you' : party.matchedHere ? contactName : (party.name ?? party.value);
  return (
    <ContactProfileHover
      contacts={partyContacts(party)}
      identity={party.value}
      unresolved={partyUnresolved(party, source)}
    >
      {name}
    </ContactProfileHover>
  );
}

function RecipientLine({
  parties,
  contactName,
  source,
}: {
  parties: readonly ConversationParty[];
  contactName: string;
  source: Row['source'];
}): JSX.Element | null {
  const unique = (roles: string[]): ConversationParty[] => [
    ...new Map(
      parties
        .filter((party) => !party.resource && roles.includes(party.role))
        .map((party) => [party.self ? 'self' : party.value, party]),
    ).values(),
  ];
  const to = unique(['to']);
  const cc = unique(['cc', 'bcc']);
  const all = [...to, ...cc];
  if (all.every((party) => party.self || party.matchedHere)) return null;
  const list = (people: ConversationParty[]) =>
    people.map((party, index) => (
      <span key={`${party.role}-${party.value}-${index}`}>
        {index ? ', ' : null}
        <PartyLabel party={party} contactName={contactName} source={source} />
      </span>
    ));
  return (
    <p className="contact-conversation__recipients">
      {all.length > 3 ? (
        <>
          To {list(all.slice(0, 2))} and {all.length - 2} others
        </>
      ) : (
        <>
          {to.length ? <>To {list(to)}</> : null}
          {to.length && cc.length ? ' · ' : null}
          {cc.length ? <>Cc {list(cc)}</> : null}
        </>
      )}
    </p>
  );
}

function when(row: Row, locale?: string): string {
  if (row.timestamp === null) return 'Date not recorded';
  return row.allDay
    ? formatAllDayKey(row.timestamp, locale).replace(/ \(all day\)$/, '')
    : timeOf(row.timestamp, locale);
}

const REACTION_SOURCE_NAME = { slack: 'Slack', whatsapp: 'WhatsApp' } as const;

/**
 * A Slack or WhatsApp row's own reaction requests (add-emoji-reactions-and-picker group 7). A Contact row draws no
 * chips, so each request is one line with its emoji: pending, not confirmed (with Dismiss) or failed (with its reason
 * and Dismiss). Dismiss sends nothing to the source.
 */
function ReactionRequestLines({ row }: { row: Row & { source: 'slack' | 'whatsapp' } }): JSX.Element | null {
  const control = useMessageReaction(row.recordId);
  if (!row.reactionRequests?.length) return null;
  return (
    <>
      {row.reactionRequests.map((note) => {
        const emoji = reactionEmojiOf(row.source, note.emoji);
        const text =
          note.state === 'pending'
            ? `Waiting for ${REACTION_SOURCE_NAME[row.source]} to confirm${note.action === 'remove' ? ' the removal' : ''}.`
            : REACTION_REASON_TEXT[note.state === 'unconfirmed' ? 'not-confirmed' : (note.reason ?? 'not-dispatched')];
        return (
          <ReactionNoteLine
            key={note.requestId}
            className="contact-conversation__reaction"
            glyph={<ReactionGlyph emoji={emoji} map={row.emoji} />}
            text={text}
            onDismiss={note.state === 'pending' ? undefined : () => void control.dismiss(note.requestId, emoji)}
          />
        );
      })}
    </>
  );
}

/** The record's footer: its link to Content, named by sender, source and time, with an attachment summary. */
function Footer({ row, context, align }: { row: Row; context: RowContext; align: 'start' | 'end' }): JSX.Element {
  const summary = attachmentSummary(row.attachments);
  const who = row.sender.kind === 'self' ? 'You · ' : '';
  const shared = sharedSenderNote(row.parties, context.contactName);
  return (
    <p className={`contact-conversation__footer contact-conversation__footer--${align}`}>
      <Link to={contentHref(row.recordId)} onClick={() => context.onOpen(row.recordId)}>
        {who}
        {sourceName(row.source)} · {when(row, context.locale)}
      </Link>
      {summary ? <span> · {summary}</span> : null}
      {shared ? <span data-testid="conversation-shared"> · {shared}</span> : null}
    </p>
  );
}

function Body({ row, context, lines }: { row: Row; context: RowContext; lines: 4 | 6 }): JSX.Element | null {
  const href = contentHref(row.recordId),
    open = () => context.onOpen(row.recordId);
  const load = row.excerptTruncated && context.fullText ? () => context.fullText!(row.recordId) : undefined;
  const showEmail =
    EMAIL.has(row.source) && context.openEmail && (row.bodyStatus === 'ok' || row.bodyStatus === 'partial')
      ? () => {
          context.onOpen(row.recordId);
          context.openEmail!(row.recordId);
        }
      : undefined;
  if (row.excerpt)
    return (
      <TruncatedText
        text={row.excerpt}
        dialect={bodyDialect(row.source, row.bodyFormat)}
        lines={lines}
        excerptTruncated={row.excerptTruncated}
        expanded={showEmail ? false : context.expansion.isExpanded(row.recordId)}
        full={context.expansion.full(row.recordId)}
        onToggle={() => context.expansion.toggle(row.recordId, load)}
        href={href}
        onOpen={open}
        onShowEmail={showEmail}
        emoji={row.emoji}
        fullEmoji={context.fullEmoji?.(row.recordId)}
      />
    );
  const missing = row.bodyStatus !== 'ok' && row.bodyStatus !== 'source-empty';
  return (
    <>
      {row.preview ? <p className="contact-conversation__preview">{row.preview}</p> : null}
      {missing ? (
        <p className="contact-conversation__note">
          {row.bodyStatus === 'not-downloaded' ? 'The body is not available yet.' : 'The body is not available.'}
        </p>
      ) : null}
    </>
  );
}

/** One entry of a Contact's conversation: a day, a group chat, or a record by its kind. */
export function ConversationEntryView({
  entry,
  context,
}: {
  entry: ConversationEntry;
  context: RowContext;
}): JSX.Element {
  if (entry.type === 'day')
    return (
      <div className="contact-conversation__day" role="separator" aria-label={entry.label}>
        <span>{entry.label}</span>
      </div>
    );
  if (entry.type === 'group')
    return (
      <p className="contact-conversation__group">
        <Icon name="groups" size={15} /> In <strong>{entry.name || 'a group'}</strong> ·{' '}
        {entry.source === 'slack' ? 'Slack conversation' : `${sourceName(entry.source)} group`} · {entry.memberCount}{' '}
        people
      </p>
    );
  const { row, runStart, runEnd } = entry;
  const href = contentHref(row.recordId),
    open = () => context.onOpen(row.recordId);
  if ((row as Row).gone)
    return (
      <article className="contact-conversation__record contact-conversation__record--gone" data-row-id={row.recordId}>
        <p>This record is no longer stored.</p>
      </article>
    );
  if (row.chatMessage && MESSAGES.has(row.source)) {
    const message = row.chatMessage;
    const label = row.conversationLabel?.trim() || `${sourceName(row.source)} conversation`;
    // A shared number, address or handle stays marked, with its other holders named (contact-management).
    const shared = sharedSenderNote(row.parties, context.contactName);
    return (
      <div
        className="contact-conversation__source-message"
        data-row-id={row.recordId}
        tabIndex={-1}
        role="group"
        aria-label={`${senderLabel(row.sender, context.contactName)}${shared ? `, ${shared.toLowerCase()}` : ''} · ${sourceName(row.source)} · ${when(row, context.locale)}`}
      >
        {entry.provenanceStart ? (
          <Link
            className="contact-conversation__provenance"
            to={conversationHref(message.conversation, message.id)}
            onClick={() => context.onOpen(row.recordId)}
          >
            <SourceLogo source={row.source} size={14} />
            <span>
              {sourceName(row.source)} · {label}
            </span>
          </Link>
        ) : null}
        <ChatMessageView
          message={message}
          actionLayout="contact"
          runPosition={runStart ? (runEnd ? 'single' : 'first') : runEnd ? 'last' : 'middle'}
          current={row.source === 'slack' && context.selectedSlackRecordId === row.recordId}
          onOpenRecord={context.onOpen}
          onReactionsChanged={context.onRefresh}
          reactionAvailability={row.source === 'slack' || row.source === 'whatsapp' ? 'unchecked' : undefined}
          threadSummary={row.source === 'slack' ? row.slackThread : undefined}
          onOpenThread={row.source === 'slack' ? context.onOpenSlack : undefined}
          displaySender={senderLabel(row.sender, context.contactName)}
          timelineBody={<Body row={row} context={context} lines={6} />}
          deferMedia={row.source !== 'imessage'}
        />
        {shared ? (
          <p className="contact-conversation__shared" data-testid="conversation-shared">
            {shared}
          </p>
        ) : null}
      </div>
    );
  }
  const shared = sharedSenderNote(row.parties, context.contactName);
  const label = `${senderLabel(row.sender, context.contactName)}${shared ? `, ${shared.toLowerCase()}` : ''} · ${sourceName(row.source)} · ${when(row, context.locale)}`;

  if (EVENTS.has(row.source) && row.event) {
    const e = row.event;
    return (
      <article
        className={`contact-conversation__record contact-conversation__record--event${e.canceled || e.removed ? ' is-canceled' : ''}`}
        aria-label={label}
        data-row-id={row.recordId}
      >
        <Link to={href} onClick={open} className="contact-conversation__event">
          <Icon name={e.canceled || e.removed ? 'event_busy' : 'event'} size={17} />
          <strong>{row.title || 'Untitled event'}</strong>
          <span>
            {e.canceled ? 'Canceled · ' : e.removed ? 'Removed · ' : ''}
            {eventWhen(e, context.locale)}
            {eventPeople(e, context.contactName) ? ` · ${eventPeople(e, context.contactName)}` : ''}
          </span>
          <span className="contact-conversation__source">{sourceName(row.source)}</span>
        </Link>
      </article>
    );
  }

  if (row.sender.kind === 'none')
    return (
      <article
        className="contact-conversation__record contact-conversation__record--note"
        aria-label={label}
        data-row-id={row.recordId}
      >
        <Link to={href} onClick={open} className="contact-conversation__note-card">
          <strong>{row.title || sourceName(row.source)}</strong>
          {row.excerpt || row.preview ? <span>{markdownPreview(row.excerpt || row.preview, 160)}</span> : null}
          <span className="contact-conversation__source">
            {sourceName(row.source)} · {when(row, context.locale)}
          </span>
        </Link>
      </article>
    );

  const senderParty = row.parties.find((party) => party.role === 'sender' && party.value === row.sender.identity);
  const senderContacts = partyContacts(senderParty);
  const mine = row.sender.kind === 'self',
    other = row.sender.kind === 'other';
  const side = mine ? 'mine' : other ? 'other' : 'theirs';
  const media = (
    <MediaPreview
      downloads={row.fileDownloads}
      onDownload={(attachmentId) => {
        void brief()
          .activateKnowledgeAttachment({ kind: 'attachment', recordId: row.recordId, attachmentId })
          .then(
            () => context.onRefresh?.(),
            () => showToast({ message: 'Could not download this attachment.' }),
          );
      }}
      facts={row.attachments}
      thumbnails={context.thumbnails.get(row.recordId)}
      href={href}
      onOpen={open}
    />
  );
  const bubble = EMAIL.has(row.source) ? (
    <div className="contact-conversation__bubble contact-conversation__bubble--mail">
      <h3>{row.title || '(No subject)'}</h3>
      <RecipientLine parties={row.parties} contactName={context.contactName} source={row.source} />
      <Body row={row} context={context} lines={4} />
      {media}
    </div>
  ) : (
    <div className={`contact-conversation__bubble${MESSAGES.has(row.source) && !runStart ? ' is-continued' : ''}`}>
      {row.excerpt || row.preview || row.bodyStatus !== 'ok' ? <Body row={row} context={context} lines={6} /> : null}
      {media}
    </div>
  );
  return (
    <>
      {EMAIL.has(row.source) && entry.provenanceStart && row.conversationLabel ? (
        <Link className="contact-conversation__provenance" to={href} onClick={open}>
          {row.conversationLabel}
        </Link>
      ) : null}
      <article
        className={`contact-conversation__record contact-conversation__record--${side}${runEnd ? '' : ' is-run'}`}
        aria-label={label}
        data-row-id={row.recordId}
        tabIndex={-1}
      >
        {!mine ? (
          <div className="contact-conversation__avatar">
            {runStart ? (
              other ? (
                senderContacts.length ? (
                  <ContactProfileHover
                    contacts={senderContacts}
                    identity={row.sender.identity ?? undefined}
                    label={`View ${senderLabel(row.sender, context.contactName)} profile`}
                  >
                    <Avatar name={row.sender.name ?? ''} uri={null} round />
                  </ContactProfileHover>
                ) : (
                  <Avatar name={row.sender.name ?? ''} uri={null} round />
                )
              ) : senderContacts.length ? (
                <ContactProfileHover
                  contacts={senderContacts}
                  identity={row.sender.identity ?? undefined}
                  label={`View ${senderLabel(row.sender, context.contactName)} profile`}
                >
                  <Avatar name={context.contactName} uri={context.avatarUri} nameKnown={context.nameKnown} round />
                </ContactProfileHover>
              ) : (
                <Avatar name={context.contactName} uri={context.avatarUri} nameKnown={context.nameKnown} round />
              )
            ) : null}
          </div>
        ) : null}
        <div
          className={`contact-conversation__stack${MESSAGES.has(row.source) ? ' chat-action-message chat-message--contact-actions' : ''}`}
          data-contact-body-first={(MESSAGES.has(row.source) && !(other && runStart)) || undefined}
        >
          {other && runStart ? (
            <p className="contact-conversation__sender">
              <ContactProfileHover
                contacts={senderContacts}
                identity={row.sender.identity ?? undefined}
                unresolved={
                  senderParty
                    ? partyUnresolved(
                        senderParty,
                        row.source,
                        row.conversation?.kind === 'group' ? row.conversation.name : null,
                      )
                    : undefined
                }
              >
                {senderLabel(row.sender, context.contactName)}
              </ContactProfileHover>
            </p>
          ) : null}
          {(row.source === 'slack' || row.source === 'imessage' || row.source === 'whatsapp') && (
            <ChatMessageActions
              timestamp={row.timestamp}
              recordId={row.recordId}
              density="mini"
              expected={{ source: row.source, accountId: row.accountId }}
              onOpenRecord={context.onOpen}
              // No availability read for a history row: main checks the request when the user picks an emoji.
              canReact={row.source === 'imessage' ? undefined : 'unchecked'}
            />
          )}
          {bubble}
          {row.source === 'slack' || row.source === 'whatsapp' ? (
            <ReactionRequestLines row={row as Row & { source: 'slack' | 'whatsapp' }} />
          ) : null}
          {runEnd ? <Footer row={row} context={context} align={mine ? 'end' : 'start'} /> : null}
        </div>
      </article>
    </>
  );
}
