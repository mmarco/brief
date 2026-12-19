/**
 * Reaction chips of a message, and for a live Slack or WhatsApp record (`reactable`) the user's own reaction controls
 * (add-emoji-reactions-and-picker D6). A chip opens its details; the details offer one action for the user's own
 * reaction: add the same emoji, or remove it. The row ends with an add-reaction control that opens the picker. A
 * pending or not-confirmed request marks its chip; a removal shows as a pending removal, with the user already off the
 * count when other people use that emoji. A failed or refused request draws one line under the row with
 * its reason and Dismiss. Nothing is sent on reveal, focus or opening the details or the picker: a request leaves only
 * from the user's own pick, action or Dismiss. iMessage chips and frozen Ask copies show as before, with no control.
 */
import { useState, type ReactNode } from 'react';
import {
  contactName,
  type ImessageDetail,
  type PartyContact,
  type SlackDetail,
  type TeamsDetail,
  type WhatsappDetail,
} from '../../../../shared/web/sourceInspection';
import {
  REACTION_REASON_TEXT,
  isUnresolvedRemoval,
  type ReactionAvailability,
  type ReactionEmoji,
  type ReactionRequestMark,
} from '../../../../shared/web/messageReactions';
import type { SourceEmojiMap } from '../../../../shared/web/sourceEmoji';
import { formatRecordDate } from '../../lib/listDate';
import { useMessageReaction, type MessageReactionControl } from '../../lib/useMessageReaction';
import { SlackReactionEmoji } from '../markdown/sourceEmoji';
import { EmojiPicker, type PickedEmoji } from '../emoji/EmojiPicker';
import { useRecentEmoji, useSlackEmojiCatalog } from '../emoji/useEmojiPickerData';
import { Button, IconButton, InlineAction } from '../ui/button';
import { Icon } from '../ui/Icon';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tooltip, TooltipArrow, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import { PartyName } from './DetailParts';
import './messageReactions.css';

type NativeReactionDetail = Pick<ImessageDetail, 'source' | 'reactions'> | Pick<TeamsDetail, 'source' | 'reactions'>;
type LiveFields = 'id' | 'accountId' | 'canReact' | 'reactionRequests';
type SlackReactionDetail = Pick<SlackDetail, 'source' | 'reactions' | 'emoji' | LiveFields>;
type WhatsappReactionDetail = Pick<WhatsappDetail, 'source' | 'reactions' | LiveFields>;
type ReactionDetail = SlackReactionDetail | WhatsappReactionDetail | NativeReactionDetail;
type ReactableDetail = SlackReactionDetail | WhatsappReactionDetail;
/** The two sources that take a reaction from Brief. */
export type ReactionSource = 'slack' | 'whatsapp';

interface Reactor {
  text: string;
  contact?: PartyContact | null;
  timestamp?: number;
}

interface ReactionGroup {
  /** The stored emoji: a Slack name for Slack, the character for WhatsApp and iMessage. */
  emoji: string;
  label: string;
  count: number;
  self: boolean;
  people: Reactor[];
  /** The user's unresolved or failed request for this emoji (main merges it into the items). */
  request?: ReactionRequestMark | undefined;
}

const namesList = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });
const unavailableNames = (count: number): string =>
  count > 0 ? `${count.toLocaleString()} ${count === 1 ? 'name' : 'names'} unavailable` : '';
const SOURCE_NAME: Record<ReactionSource, string> = { slack: 'Slack', whatsapp: 'WhatsApp' };

/** The emoji that a request names: a Slack chip by its exact stored name, a WhatsApp chip by its character. */
export const reactionEmojiOf = (source: ReactionSource, emoji: string): ReactionEmoji =>
  source === 'slack' ? { slackName: emoji } : { char: emoji };

/** A request's emoji as the chips draw it: a character, or a Slack name with its saved image when the map has it. */
export function ReactionGlyph({ emoji, map }: { emoji: ReactionEmoji; map?: SourceEmojiMap | undefined }): JSX.Element {
  return 'char' in emoji ? <>{emoji.char}</> : <SlackReactionEmoji name={emoji.slackName} emoji={map} />;
}

/**
 * One line about a reaction request: "<emoji> <text>", with Dismiss when the request can be dismissed. A refusal and a
 * failed or not-confirmed request use it in every view, and a Contact row also for a pending request.
 */
export function ReactionNoteLine({
  glyph,
  text,
  onDismiss,
  alert = false,
  className,
}: {
  glyph: ReactNode;
  text: string;
  onDismiss?: (() => void) | undefined;
  alert?: boolean;
  className?: string | undefined;
}): JSX.Element {
  return (
    <p
      className={className ? `message-reaction-note ${className}` : 'message-reaction-note'}
      role={alert ? 'alert' : 'status'}
    >
      <span className="message-reaction-note__emoji">{glyph}</span> {text}
      {onDismiss ? (
        <InlineAction
          type="button"
          size="small"
          onClick={(event) => {
            event.stopPropagation();
            onDismiss();
          }}
        >
          Dismiss
        </InlineAction>
      ) : null}
    </p>
  );
}

/**
 * The emoji picker for a reaction. It reads the recent list, and a Slack account's own custom emoji, only when it
 * first opens. A WhatsApp picker has no custom section. A standard pick is sent as its character (main gives it the
 * stored name of a chip with the same character), a custom pick by its Slack name.
 */
export function ReactionPicker({
  source,
  accountId,
  trigger,
  onPick,
  onOpenChange,
}: {
  source: ReactionSource;
  accountId: string | undefined;
  trigger: ReactNode;
  onPick(emoji: ReactionEmoji): void;
  onOpenChange?: ((open: boolean) => void) | undefined;
}): JSX.Element {
  const [opened, setOpened] = useState(false);
  const recent = useRecentEmoji(opened);
  const slack = source === 'slack';
  const custom = useSlackEmojiCatalog(slack && opened ? accountId : undefined);
  const pick = (picked: PickedEmoji): void => {
    // A custom name belongs to one Slack workspace; no other source offers or sends it.
    if ('custom' in picked && !slack) return;
    recent.record(picked, slack ? accountId : undefined);
    onPick('char' in picked ? { char: picked.char } : { slackName: picked.custom });
  };
  return (
    <EmojiPicker
      trigger={trigger}
      custom={slack ? custom : undefined}
      accountId={slack ? accountId : undefined}
      recent={recent.recent}
      onPick={pick}
      onOpenChange={(open) => {
        if (open) setOpened(true);
        onOpenChange?.(open);
      }}
    />
  );
}

function groupNativeReactions(reactions: ReactionDetail['reactions']): ReactionGroup[] {
  const groups = new Map<string, ReactionGroup>();
  /** The own rows of an unresolved WhatsApp remove, by group. */
  const removing = new Map<ReactionGroup, Reactor>();
  for (const reaction of reactions as Array<
    NativeReactionDetail['reactions'][number] | WhatsappDetail['reactions'][number]
  >) {
    const emoji = reaction.emoji || ('type' in reaction ? reaction.type : '');
    let group = groups.get(emoji);
    if (!group) {
      group = { emoji, label: emoji, count: 0, self: false, people: [] };
      groups.set(emoji, group);
    }
    const self = 'self' in reaction ? reaction.self : reaction.direction === 'outgoing';
    const person: Reactor = {
      text: self ? 'Me' : reaction.sender.trim(),
      contact: self ? null : reaction.contact,
      timestamp: reaction.timestamp,
    };
    group.count += 1;
    group.self ||= self;
    if (self && 'request' in reaction && reaction.request) {
      group.request = reaction.request;
      if (isUnresolvedRemoval(reaction.request)) removing.set(group, person);
    }
    group.people.push(person);
  }
  // The same count rule as the Slack merge: the user leaves a chip that other people also use at once, and a chip of
  // 1 stays, marked as the pending removal.
  for (const [group, person] of removing) {
    if (group.count < 2) continue;
    group.count -= 1;
    group.people = group.people.filter((p) => p !== person);
    group.self = false;
  }
  return [...groups.values()];
}

/** What a reactable row hands each chip. */
interface OwnReaction {
  source: ReactionSource;
  /** Why the user cannot react now, or null. */
  blocked: string | null;
  control: MessageReactionControl;
}

function ReactionDetails({
  label,
  group,
  showTimes,
  own,
  onDone,
}: {
  label: string;
  group: ReactionGroup;
  showTimes: boolean;
  own: OwnReaction | null;
  onDone(): void;
}): JSX.Element {
  const { count, people, request } = group;
  const unreported = unavailableNames(count - people.length);
  const unresolved = request?.state === 'pending' || request?.state === 'unconfirmed';
  const removing = isUnresolvedRemoval(request);
  // While a removal is unresolved the chip is no longer the user's own.
  const self = group.self && !removing;
  const emoji = own ? reactionEmojiOf(own.source, group.emoji) : null;
  return (
    <PopoverContent className="message-reaction-details" aria-label={label} side="top" align="center">
      <strong>{label}</strong>
      {people.length ? (
        <ul>
          {people.map((person, index) => (
            <li key={index}>
              <PartyName text={person.text || 'Name unavailable'} contact={person.contact} />
              {showTimes && person.timestamp !== undefined ? (
                <time dateTime={new Date(person.timestamp).toISOString()}>
                  {formatRecordDate(person.timestamp, false)}
                </time>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {unreported ? <span>{unreported}</span> : null}
      {own && emoji ? (
        <div className="message-reaction-details__own">
          {request?.state === 'pending' ? (
            <span>
              Waiting for {SOURCE_NAME[own.source]} to confirm{removing ? ' the removal' : ''}.
            </span>
          ) : null}
          {request?.state === 'unconfirmed' ? (
            <span>
              {REACTION_REASON_TEXT['not-confirmed']}{' '}
              <InlineAction
                type="button"
                size="small"
                onClick={() => {
                  onDone();
                  void own.control.dismiss(request.requestId, emoji);
                }}
              >
                Dismiss
              </InlineAction>
            </span>
          ) : null}
          {/* Only the user's own reaction: another person's reaction has no remove or change. */}
          <Button
            variant="secondary"
            size="compact"
            unavailableReason={own.blocked ?? (unresolved ? REACTION_REASON_TEXT['request-pending'] : undefined)}
            onClick={() => {
              onDone();
              void own.control.react(emoji, self ? 'remove' : 'add');
            }}
          >
            {self ? 'Remove your reaction' : 'Add your reaction'}
          </Button>
        </div>
      ) : null}
    </PopoverContent>
  );
}

function ReactionChip({
  group,
  detail,
  showTimes,
  own,
}: {
  group: ReactionGroup;
  detail: ReactionDetail;
  showTimes: boolean;
  own: OwnReaction | null;
}): JSX.Element {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const { count, emoji, label, people, self } = group;
  const total = count.toLocaleString();
  const names = people.map((person) => (person.contact ? (contactName(person.contact) ?? person.text) : person.text));
  const known = names.filter(Boolean);
  const missing = unavailableNames(count - known.length);
  const attribution = namesList.format(known);
  const description = [attribution, missing].filter(Boolean).join('. ');
  // A failed request marks no chip: its line under the row says what happened.
  const state = own && group.request?.state !== 'failed' ? group.request?.state : undefined;
  // An unresolved removal: the pending mark, no own mark, and no "you reacted".
  const removing = !!state && isUnresolvedRemoval(group.request);
  const ownMark = !!own && self && !removing;
  const stateText = removing
    ? { pending: 'Pending removal', unconfirmed: 'Removal not confirmed' }
    : { pending: 'Pending', unconfirmed: 'Not confirmed' };
  const accessibleLabel =
    `${total} ${count === 1 ? 'reaction' : 'reactions'} with ${label}` +
    (state === 'pending' || state === 'unconfirmed' ? `, ${stateText[state].toLowerCase()}` : '') +
    (ownMark ? ', you reacted' : '');
  const glyph = detail.source === 'slack' ? <SlackReactionEmoji name={emoji} emoji={detail.emoji} /> : emoji;

  return (
    <li>
      <Popover
        open={detailsOpen}
        onOpenChange={(open) => {
          setDetailsOpen(open);
          if (open) setTooltipOpen(false);
        }}
      >
        <Tooltip open={tooltipOpen && !detailsOpen} onOpenChange={setTooltipOpen}>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <button
                type="button"
                className="message-reaction-chip"
                data-self={(self && !removing) || undefined}
                data-own={ownMark || undefined}
                data-request={state}
                aria-label={accessibleLabel}
              >
                <span aria-hidden="true">{glyph}</span> <span className="message-reaction-chip__count">{total}</span>
                {state === 'pending' ? (
                  <Icon name="schedule" size={14} className="message-reaction-chip__mark" />
                ) : null}
                {state === 'unconfirmed' ? (
                  <Icon name="help" size={14} className="message-reaction-chip__mark" />
                ) : null}
              </button>
            </PopoverTrigger>
          </TooltipTrigger>
          <TooltipContent
            className="message-reaction-tooltip"
            aria-label={description}
            side="top"
            sideOffset={8}
            collisionPadding={12}
          >
            {attribution ? <strong className="message-reaction-tooltip__names">{attribution}</strong> : null}
            {missing ? <span>{missing}</span> : null}
            {state === 'pending' || state === 'unconfirmed' ? <span>{stateText[state]}</span> : null}
            <TooltipArrow className="message-reaction-tooltip__arrow" />
          </TooltipContent>
        </Tooltip>
        <ReactionDetails
          label={accessibleLabel}
          group={group}
          showTimes={showTimes}
          own={own}
          onDone={() => setDetailsOpen(false)}
        />
      </Popover>
    </li>
  );
}

function reactionGroups(detail: ReactionDetail): ReactionGroup[] {
  return detail.source === 'slack'
    ? detail.reactions.map(({ emoji, count, self, by, request }) => {
        const names = by.map((name) => name.trim()).filter(Boolean);
        if (self) {
          const selfIndex = names.indexOf('You');
          if (selfIndex >= 0) names.splice(selfIndex, 1);
          if (selfIndex >= 0 || names.length < count) names.unshift('You');
        }
        return {
          emoji,
          label: /[\p{Emoji_Presentation}\p{Extended_Pictographic}\u20E3]/u.test(emoji) ? emoji : `:${emoji}:`,
          count,
          self,
          people: names.map((text) => ({ text })),
          request,
        };
      })
    : groupNativeReactions(detail.reactions);
}

/** Why the user cannot react to this record now, or null. */
const blockedReason = (availability: ReactionAvailability | undefined): string | null =>
  availability && !availability.ok ? REACTION_REASON_TEXT[availability.reason] : null;

function ReactionRow({
  detail,
  groups,
  testId,
  inContent,
  own,
}: {
  detail: ReactionDetail;
  groups: ReactionGroup[];
  testId?: string | undefined;
  inContent: boolean;
  own: OwnReaction | null;
}): JSX.Element {
  // The Reactions list holds the chips only. The add-reaction control is not a reaction: it follows the list in the
  // same row, outside it, and the row takes the list's Chat spacing.
  const chat = inContent ? '' : ' chat-reactions';
  const add = own && 'accountId' in detail ? <AddReaction own={own} accountId={detail.accountId} /> : null;
  const list = (
    <ul className={add ? 'message-reactions' : `message-reactions${chat}`} data-testid={testId} aria-label="Reactions">
      {groups.map((group) => (
        <ReactionChip key={group.emoji} group={group} detail={detail} showTimes={inContent} own={own} />
      ))}
    </ul>
  );
  if (!add) return list;
  return (
    <div className={`message-reactions-row${chat}`}>
      {list}
      {add}
    </div>
  );
}

function AddReaction({ own, accountId }: { own: OwnReaction; accountId: string | null }): JSX.Element {
  const label = 'Add reaction';
  return (
    <div className="message-reactions__add">
      <Tooltip>
        {own.blocked ? (
          <TooltipTrigger asChild>
            <IconButton size="small" label={label} title={own.blocked} unavailableReason={own.blocked}>
              <Icon name="add_reaction" size={18} />
            </IconButton>
          </TooltipTrigger>
        ) : (
          <ReactionPicker
            source={own.source}
            accountId={accountId ?? undefined}
            onPick={(emoji) => void own.control.react(emoji, 'add')}
            trigger={
              <TooltipTrigger asChild>
                <IconButton size="small" label={label} title={label}>
                  <Icon name="add_reaction" size={18} />
                </IconButton>
              </TooltipTrigger>
            }
          />
        )}
        <TooltipContent>{own.blocked ?? label}</TooltipContent>
      </Tooltip>
    </div>
  );
}

/** The chips and the user's own controls of a live Slack or WhatsApp record. */
function ReactableReactions({
  detail,
  testId,
  inContent,
}: {
  detail: ReactableDetail;
  testId?: string | undefined;
  inContent: boolean;
}): JSX.Element | null {
  const control = useMessageReaction(detail.id);
  const own: OwnReaction = { source: detail.source, blocked: blockedReason(detail.canReact), control };
  const groups = reactionGroups(detail);
  const map = detail.source === 'slack' ? detail.emoji : undefined;
  const notes = detail.reactionRequests?.filter((note) => note.state === 'failed') ?? [];
  const { refusal } = control;
  if (!groups.length && !notes.length && !refusal) return null;
  return (
    <TooltipProvider delayDuration={400}>
      {groups.length ? (
        <ReactionRow detail={detail} groups={groups} testId={testId} inContent={inContent} own={own} />
      ) : null}
      {notes.map((note) => {
        const emoji = reactionEmojiOf(detail.source, note.emoji);
        return (
          <ReactionNoteLine
            key={note.requestId}
            glyph={<ReactionGlyph emoji={emoji} map={map} />}
            text={REACTION_REASON_TEXT[note.reason ?? 'not-dispatched']}
            onDismiss={() => void control.dismiss(note.requestId, emoji)}
          />
        );
      })}
      {refusal ? (
        <ReactionNoteLine
          glyph={<ReactionGlyph emoji={refusal.emoji} map={map} />}
          text={REACTION_REASON_TEXT[refusal.reason]}
          onDismiss={control.clearRefusal}
          alert
        />
      ) : null}
    </TooltipProvider>
  );
}

export function MessageReactions({
  detail,
  testId,
  inContent = false,
  reactable = false,
}: {
  detail: ReactionDetail;
  testId?: string;
  inContent?: boolean;
  /** A live Slack or WhatsApp record: draw the user's own reaction controls. iMessage and frozen copies never do. */
  reactable?: boolean;
}): JSX.Element | null {
  if (reactable && detail.source !== 'imessage' && detail.source !== 'teams')
    return <ReactableReactions detail={detail} testId={testId} inContent={inContent} />;
  const groups = reactionGroups(detail);
  if (!groups.length) return null;
  return (
    <TooltipProvider delayDuration={400}>
      <ReactionRow detail={detail} groups={groups} testId={testId} inContent={inContent} own={null} />
    </TooltipProvider>
  );
}
