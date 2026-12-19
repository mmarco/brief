import { ProfileAction } from '../ContactProfileHover';
import { ContactOrigin } from '../NavigationLink';
/**
 * Inbox's person-first row (docs/DESIGN.md "Record Row", person-first
 * variant; compact-inbox-density-and-controls D1). The person leads, in two
 * lines in every Inbox view: the person, the 14 px source mark, a bar and the
 * subject (a group's writer) with the date at the right; then the excerpt in
 * quotes, as the source wrote it. The account, conversation or place is in the
 * sender card, and the message count only in the row's accessible name. A
 * record that names no one (notes, vaults, files: `who` absent) stays
 * title-first. A person source whose record the Contact pass has not reached
 * yet (`who` null) keeps the avatar column, with a neutral glyph and its chat
 * or sender label, so the column never jumps.
 *
 * The row's record button and the avatar's Contact link are siblings, never
 * nested, and the button comes first so focus restore lands on it
 * (lib/usePageFocus.ts focusRow).
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { DrilldownLink as Link } from '../NavigationLink.js';
import type { InspectionItem, RowPerson } from '../../../../shared/web/sourceInspection';
import type { RowSummaryWording } from '../../../../shared/web/types/priorities';
import type { ContactDetail } from '../../../../shared/web/types';
import { Avatar } from '../Avatar.js';
import { Popover, PopoverAnchor, PopoverContent } from '../ui/popover';
import { Icon } from '../ui/Icon.js';
import { SourceLogo } from '../ui/SourceLogo.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '../ui/tooltip.js';
import { formatListDate } from '../../lib/listDate.js';
import { usePersonCard, type PersonCards } from './personCards.js';
import {
  InboxDoneButton,
  InboxQuickActions,
  InboxUndoDoneButton,
  type InboxAttentionActions,
} from './InboxQuickActions';
import { InboxRowStar, type InboxStarProps } from './InboxStar';

function FittedSummary({ summary, compact }: RowSummaryWording): JSX.Element {
  const container = useRef<HTMLSpanElement>(null);
  const ruler = useRef<HTMLSpanElement>(null);
  const [useCompact, setUseCompact] = useState(false);
  useLayoutEffect(() => {
    const box = container.current;
    const text = ruler.current;
    if (!box || !text) return;
    const measure = () => {
      const width = box.getBoundingClientRect().width;
      if (width > 0) setUseCompact(text.getBoundingClientRect().width > width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(text);
    return () => observer.disconnect();
  }, [summary, compact]);

  return (
    <span ref={container} className="inbox-row__summary" data-testid="inbox-row-summary">
      {compact && <span ref={ruler} className="inbox-row__summary-ruler" aria-hidden="true" data-wording={summary} />}
      <span className="inbox-row__summary-text">{useCompact && compact ? compact : summary}</span>
      <Icon name="auto_awesome" size={14} label="AI summary" className="inbox-row__sparkles" />
    </span>
  );
}

const contactHref = (id: string): string => `/contact/${encodeURIComponent(id)}`;

/** Line 1's lead: the person, "To" for the user's own mail, "+N" for more recipients. */
function PersonName({ who, senderSlot = false }: { who: RowPerson; senderSlot?: boolean }): JSX.Element {
  return (
    <span className="inbox-row__who">
      {who.to ? <span className="inbox-row__to">To </span> : null}
      <span className={senderSlot ? 'inbox-row__name inbox-row__sender-slot' : 'inbox-row__name'}>{who.name}</span>
      {who.more > 0 ? <span className="inbox-row__more"> +{who.more}</span> : null}
    </span>
  );
}

/** The avatar by trust: a verified Contact's photo or initials, "Me", a group, else a person glyph. */
function PersonMark({ who }: { who: RowPerson }): JSX.Element {
  if (who.kind === 'me')
    return (
      <span className="avatar avatar--sm avatar--monogram inbox-row__me" aria-hidden="true">
        Me
      </span>
    );
  if (who.kind === 'group')
    return (
      <span className="avatar avatar--sm avatar--monogram avatar--glyph" aria-hidden="true">
        <Icon name="group" size={18} />
      </span>
    );
  // A shared address or number (add-contact-management): a household glyph, never one holder's face.
  if (who.shared)
    return (
      <span className="avatar avatar--sm avatar--monogram avatar--glyph" aria-hidden="true">
        <Icon name="home" size={18} />
      </span>
    );
  const verified = who.contact?.verified === true;
  return (
    <Avatar name={who.name} uri={verified ? (who.contact?.avatarUri ?? null) : null} nameKnown={verified} size="sm" />
  );
}

/** The intro card a hover or focus on a person's avatar opens. */
function PersonCardBody({ who, detail }: { who: RowPerson; detail: ContactDetail | null | 'loading' }): JSX.Element {
  const verified = who.contact?.verified === true;
  const loaded = detail && detail !== 'loading' ? detail : null;
  const facts = loaded
    ? [
        loaded.kind === 'service' ? 'Service' : 'Person',
        loaded.identityCount
          ? `${loaded.identityCount.toLocaleString()} ${loaded.identityCount === 1 ? 'identity' : 'identities'}`
          : null,
        `${loaded.contentCount.toLocaleString()} source ${loaded.contentCount === 1 ? 'item' : 'items'}`,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  return (
    <div className="inbox-card" data-testid="inbox-person-card">
      <div className="inbox-card__head">
        <PersonMark who={who} />
        <div className="inbox-card__who">
          {/* Inbox email rows can use their stored From name; only Contact verification grants a photo or initials. */}
          <p className={verified ? 'inbox-card__name' : 'inbox-card__address'}>{who.name}</p>
          {!verified ? <p className="inbox-card__fact">Not on your contact cards</p> : null}
          {facts ? (
            <p className="inbox-card__fact">{facts}</p>
          ) : detail === 'loading' ? (
            <p className="inbox-card__fact" role="status">
              Loading…
            </p>
          ) : null}
        </div>
      </div>
      {who.identity && who.identity !== who.name ? <p className="inbox-card__fact">Here as {who.identity}</p> : null}
      {loaded?.lastInteractionAt ? (
        <p className="inbox-card__fact">
          Last interaction {formatListDate(loaded.lastInteractionAt, loaded.lastInteractionAllDay === true, Date.now())}
        </p>
      ) : null}
      {loaded && <ProfileAction id={who.contact!.id} name={who.name} />}
    </div>
  );
}

/** A shared address or number's card: its label or value, and every Contact who holds it, each a link. */
export function SharedCardBody({ who }: { who: RowPerson }): JSX.Element {
  const holders = who.shared?.holders ?? [];
  return (
    <div className="inbox-card" data-testid="inbox-shared-card">
      <div className="inbox-card__head">
        <PersonMark who={who} />
        <div className="inbox-card__who">
          <p className="inbox-card__name">{who.name}</p>
        </div>
      </div>
      {who.identity && who.identity !== who.name ? <p className="inbox-card__fact">Here as {who.identity}</p> : null}
      {holders.map((h) => (
        <div key={h.id} className="contact-profile-card__holder">
          <span>{h.name}</span>
          <ProfileAction id={h.id} name={h.name} />
        </div>
      ))}
    </div>
  );
}

/** The avatar: a link to the Contact with its intro card, or a plain mark for the user, a group or no Contact yet. */
function PersonAvatar({ who, cards }: { who: RowPerson; cards: PersonCards }): JSX.Element {
  if (who.shared)
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            className="inbox-row__avatar"
            tabIndex={0}
            role="img"
            aria-label={`${who.name}, shared by ${who.shared.holders.map((h) => h.name).join(' and ')}`}
            data-testid="inbox-row-shared"
          >
            <PersonMark who={who} />
          </span>
        </TooltipTrigger>
        <TooltipContent side="right" align="start" sideOffset={10} className="inbox-card__surface">
          <SharedCardBody who={who} />
        </TooltipContent>
      </Tooltip>
    );
  return <ContactAvatar who={who} cards={cards} />;
}

function ContactAvatar({ who, cards }: { who: RowPerson; cards: PersonCards }): JSX.Element {
  const id = who.kind === 'person' ? (who.contact?.id ?? null) : null;
  const card = usePersonCard(cards, id);
  if (!id)
    return (
      <span className="inbox-row__avatar" aria-hidden="true">
        <PersonMark who={who} />
      </span>
    );
  const name = who.name;
  return (
    <Tooltip
      onOpenChange={(open) => {
        if (open) card.load();
      }}
    >
      <TooltipTrigger asChild>
        <Link
          className="inbox-row__avatar"
          to={contactHref(id)}
          aria-label={`${name}: open Contact`}
          data-testid="inbox-row-person"
        >
          <PersonMark who={who} />
        </Link>
      </TooltipTrigger>
      <TooltipContent side="right" align="start" sideOffset={10} className="inbox-card__surface">
        <PersonCardBody who={who} detail={card.detail} />
      </TooltipContent>
    </Tooltip>
  );
}

/** The sender trigger and its card (compact-inbox-density-and-controls group 5). */
export interface InboxSenderCardSlot {
  open: boolean;
  onOpenChange(open: boolean): void;
  card: ReactNode;
}

/** Where the trigger sits: the leading person, or a group's writer after the bar. */
type SenderTarget = { at: 'lead' | 'writer'; name: string };

/**
 * The sender a row's trigger names (D4): the leading person on a person row (also "To …" on the user's own mail), the
 * writer after the bar on a channel or group row, the sender label before the Contact pass reaches a mail record. A
 * row that names no sender (a note, a file, a group with no writer, the user) has none.
 */
function senderTarget(row: InspectionItem): SenderTarget | null {
  const who = row.who;
  if (who === undefined) return null;
  if (who === null) return row.from ? { at: 'lead', name: row.from } : null;
  if (who.kind === 'group') return who.sender ? { at: 'writer', name: who.sender } : null;
  if (who.kind === 'me') return null;
  return { at: 'lead', name: who.name };
}

/** The name the row's sender trigger shows, or null when the row has no trigger. */
export const senderTriggerName = (row: InspectionItem): string | null => senderTarget(row)?.name ?? null;

/** Pointer rest before a hover opens the card, and the grace before a hover-opened card closes (Check Status's). */
const HOVER_OPEN_MS = 400;
const HOVER_CLOSE_MS = 150;

/**
 * The sender trigger: a focusable sibling of the record button, laid over the name it covers in line 1 (the record
 * button keeps that name, drawn transparent, for its accessible name and layout). Hover opens the card after the
 * owned delay and keeps it open while the pointer is on the trigger or the card; Enter, Space, a click and a tap open
 * it. A press or focus inside a hover card makes it a pressed card, so it stays open while the user uses its controls.
 * Escape and an outside press close it and return focus to the trigger. Opening it never selects the row.
 */
function SenderTrigger({
  slot,
  label,
  children,
}: {
  slot: InboxSenderCardSlot;
  label: string;
  children: ReactNode;
}): JSX.Element {
  const triggerRef = useRef<HTMLSpanElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  // How the open card was opened: a hover card closes when the pointer leaves; a pressed one stays until dismissed.
  const openedBy = useRef<'hover' | 'press' | null>(null);
  const closingBy = useRef<'hover' | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const touch = useRef(false);
  const clear = (): void => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  useEffect(() => {
    if (!slot.open) openedBy.current = null;
  }, [slot.open]);
  const open = (by: 'hover' | 'press'): void => {
    clear();
    if (slot.open && openedBy.current === 'press') return;
    openedBy.current = by;
    if (!slot.open) slot.onOpenChange(true);
  };
  const close = (): void => {
    clear();
    slot.onOpenChange(false);
  };
  const pointerIn = (event: { pointerType: string }): void => {
    if (event.pointerType === 'touch' || touch.current) return;
    clear();
    if (slot.open) return;
    timer.current = setTimeout(() => open('hover'), HOVER_OPEN_MS);
  };
  const pointerOut = (event: { pointerType: string }): void => {
    if (event.pointerType === 'touch') return;
    clear();
    if (!slot.open) return;
    if (openedBy.current !== 'hover') return;
    timer.current = setTimeout(() => {
      // Focus inside the card means the user is using it: it stays open.
      if (contentRef.current?.contains(document.activeElement)) return;
      closingBy.current = 'hover';
      close();
    }, HOVER_CLOSE_MS);
  };
  // A press or focus inside the card turns a hover card into a pressed one: it stays until dismissed.
  const engage = (): void => {
    clear();
    openedBy.current = 'press';
  };
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>): void => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (slot.open && openedBy.current === 'press') close();
    else open('press');
  };
  return (
    <Popover open={slot.open} onOpenChange={(next) => (next ? open('press') : close())}>
      <span
        ref={triggerRef}
        className="inbox-row__sender-trigger"
        role="button"
        tabIndex={0}
        aria-haspopup="dialog"
        aria-expanded={slot.open}
        data-testid="inbox-row-sender"
        onPointerDown={(event) => {
          touch.current = event.pointerType === 'touch';
        }}
        onPointerEnter={pointerIn}
        onPointerLeave={pointerOut}
        onClick={(event) => {
          event.stopPropagation();
          touch.current = false;
          if (slot.open && openedBy.current === 'press') close();
          else open('press');
        }}
        onKeyDown={onKeyDown}
      >
        {children}
      </span>
      {/* The card hangs 4px under the row, at the start of its text column. */}
      <PopoverAnchor asChild>
        <span className="inbox-row__card-anchor" aria-hidden="true" />
      </PopoverAnchor>
      <PopoverContent
        side="bottom"
        align="start"
        sideOffset={4}
        collisionPadding={8}
        className="inbox-sender-card__surface"
        aria-label={label}
        ref={contentRef}
        onPointerEnter={() => clear()}
        onPointerLeave={pointerOut}
        onPointerDown={engage}
        onFocusCapture={engage}
        // A press on the trigger is the trigger's own toggle, not a press outside the card.
        onInteractOutside={(event) => {
          if (triggerRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
        // A hover card never takes the focus; a pressed one moves it into the card.
        onOpenAutoFocus={(event) => {
          if (openedBy.current === 'hover') event.preventDefault();
        }}
        onEscapeKeyDown={() => triggerRef.current?.focus()}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const byHover = closingBy.current === 'hover';
          closingBy.current = null;
          const trigger = triggerRef.current;
          const lost = document.activeElement === null || document.activeElement === document.body;
          if (!byHover && lost && trigger?.isConnected) trigger.focus();
        }}
      >
        {slot.card}
      </PopoverContent>
    </Popover>
  );
}

export function InboxRow({
  row,
  selected,
  unread = false,
  onSelect,
  cards,
  className: rowClassName,
  messageCount,
  star,
  readAction,
  attentionActions,
  onOpenContact,
  senderCard,
  doneMark,
  prioritySummary,
}: {
  /** A validated display value for the representative waiting message. */
  prioritySummary?:
    | (RowSummaryWording & {
        version: string;
        loadOriginal: () => Promise<string | null>;
      })
    | undefined;
  /**
   * A done row of a priority group's done list (add-inbox-priorities 6.4): drawn as done, with the control that takes
   * back its last Done where a waiting row has its Done button. It has no Done button. The caller adds the row class
   * `inbox-row--done` to `className`.
   */
  doneMark?: { onUndo(): void } | undefined;
  /** The sender trigger and its card (group 5); ignored on a row that names no sender. */
  senderCard?: InboxSenderCardSlot | undefined;
  attentionActions?: InboxAttentionActions | undefined;
  onOpenContact?: (() => void) | undefined;
  messageCount?: number | undefined;
  star?: InboxStarProps | undefined;
  readAction?: { onToggle(): void } | undefined;
  row: InspectionItem;
  selected: boolean;
  unread?: boolean;
  onSelect(): void;
  cards: PersonCards;
  className: string;
}): JSX.Element {
  // `who` absent: a source that names no one. Null: a person source not reached yet.
  const personRow = row.who !== undefined;
  const who = row.who ?? null;
  const date =
    row.timestamp === null
      ? 'Date not recorded'
      : formatListDate(row.timestamp, row.when?.allDay ?? row.source === 'obsidian', Date.now());
  const subject = row.title?.trim() || null;
  const excerpt = row.preview?.trim() || null;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [inspecting, setInspecting] = useState(false);
  const [original, setOriginal] = useState<{ owner: typeof prioritySummary; text: string } | null>(null);
  const originalRequest = useRef<typeof prioritySummary>(undefined);
  const currentSummary = useRef(prioritySummary);
  currentSummary.current = prioritySummary;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const item = buttonRef.current?.closest('.brief-inbox__item') ?? buttonRef.current;
    if (!item) return;
    let hovered = item.matches(':hover');
    let focused = item.contains(document.activeElement);
    const update = () => setInspecting(hovered || focused);
    const enter = () => {
      hovered = true;
      update();
    };
    const leave = () => {
      hovered = false;
      update();
    };
    const focus = () => {
      focused = true;
      update();
    };
    const blur = (event: Event) => {
      focused =
        event instanceof FocusEvent && event.relatedTarget instanceof Node && item.contains(event.relatedTarget);
      update();
    };
    item.addEventListener('mouseenter', enter);
    item.addEventListener('mouseleave', leave);
    item.addEventListener('focusin', focus);
    item.addEventListener('focusout', blur);
    update();
    return () => {
      item.removeEventListener('mouseenter', enter);
      item.removeEventListener('mouseleave', leave);
      item.removeEventListener('focusin', focus);
      item.removeEventListener('focusout', blur);
    };
  }, []);
  useEffect(() => {
    if (!prioritySummary || !inspecting || originalRequest.current === prioritySummary) return;
    originalRequest.current = prioritySummary;
    void prioritySummary.loadOriginal().then(
      (text) => {
        if (mounted.current && currentSummary.current === prioritySummary && text)
          setOriginal({ owner: prioritySummary, text });
      },
      () => undefined,
    );
  }, [prioritySummary, inspecting]);
  const originalText = original && original.owner === prioritySummary ? original.text : null;
  // Line 1 named a person (or a chat or sender label): the subject follows the bar.
  const leadsWithPerson = who !== null || (personRow && !!(row.from ?? row.label));
  const leadText = who
    ? who.name
    : ((personRow ? (row.from ?? row.label) : null) ?? subject ?? row.label ?? '(No title)');
  // After the bar: a group chat's writer, else the record's subject.
  const second = who?.kind === 'group' ? (who.sender ?? null) : leadsWithPerson ? subject : null;
  // The sender trigger (D4): on the leading person, or on a group's writer; the record button keeps the name it covers.
  const target = senderCard ? senderTarget(row) : null;
  const cardOpen = !!target && senderCard!.open;
  const nameClass = `inbox-row__sender-name${cardOpen ? ' inbox-row__sender-name--open' : ''}`;
  const hasActions = !!(star || readAction || attentionActions || onOpenContact);
  const markedDone = !!doneMark;
  const rowName = subject && subject !== leadText ? `${leadText}, ${subject}` : leadText;
  // Done for now is a button on a waiting row's line 1, before the date (add-inbox-priorities 6.2), never in More.
  const done = markedDone ? undefined : attentionActions?.done;
  const actions = (starControl?: ReactNode) => (
    <InboxQuickActions
      rowName={rowName}
      contact={onOpenContact}
      read={readAction ? { unread, toggle: readAction.onToggle } : undefined}
      star={starControl}
      attention={attentionActions}
    />
  );
  return (
    <ContactOrigin.Provider value={row}>
      <button
        ref={buttonRef}
        type="button"
        className={`${rowClassName}${personRow ? ' inbox-row--person' : ''}${unread ? ' inbox-row--unread' : ''}${hasActions ? ' inbox-row--with-more' : ''}${cardOpen ? ' inbox-row--open' : ''}`}
        data-testid="inbox-row"
        data-inbox-record={row.id}
        data-unread={unread || undefined}
        aria-pressed={selected}
        onClick={onSelect}
      >
        {/* Unread is drawn as weight; a screen reader hears it. */}
        {unread ? <span className="brief-visually-hidden">Unread: </span> : null}
        {/* Done is drawn as the filled check and a muted row, never as color alone; a screen reader hears it. */}
        {markedDone ? <span className="brief-visually-hidden">Done: </span> : null}
        <span className="inbox-row__line inbox-row__line1">
          {/* The lead and, directly after it, the 14 px source mark (D1). */}
          <span className={`inbox-row__lead${second ? '' : ' inbox-row__lead--alone'}`}>
            {who ? (
              <PersonName who={who} senderSlot={target?.at === 'lead'} />
            ) : (
              <span className={target?.at === 'lead' ? 'inbox-row__name inbox-row__sender-slot' : 'inbox-row__name'}>
                {leadText}
              </span>
            )}
            <SourceLogo source={row.source} size={14} className="inbox-row__mark" />
          </span>
          {second ? (
            <>
              <span className="inbox-row__bar" aria-hidden="true">
                |
              </span>
              <span className="inbox-row__subject">
                {target?.at === 'writer' ? <span className="inbox-row__sender-slot">{second}</span> : second}
              </span>
            </>
          ) : null}
          {/* The place the Done button is drawn over (inbox.css anchors it here), so the date keeps its own place. */}
          {done || markedDone ? <span className="inbox-row__done-slot" aria-hidden="true" /> : null}
          <span className="inbox-row__date">{date}</span>
        </span>
        {/* Line 2 is the source's own words, quoted; a title-first row already led with its title. */}
        <span className={`inbox-row__line inbox-row__line2${originalText ? ' inbox-row__line2--original-ready' : ''}`}>
          {prioritySummary ? (
            <>
              <FittedSummary {...prioritySummary} />
              <span className="inbox-row__source-preview">
                {excerpt ? `\u201C${excerpt}\u201D` : 'No preview available'}
              </span>
              {originalText ? (
                <span
                  className="inbox-row__original"
                  data-testid="inbox-row-original"
                >{`\u201C${originalText}\u201D`}</span>
              ) : null}
            </>
          ) : excerpt ? (
            <span className="inbox-row__excerpt">{`\u201C${excerpt}\u201D`}</span>
          ) : (
            <span className="inbox-row__excerpt">No preview available</span>
          )}
        </span>
        {/* The count is not drawn (D1); a screen reader hears it with the row. */}
        {messageCount === undefined ? null : (
          <span className="brief-visually-hidden">{`, ${messageCount.toLocaleString()} ${messageCount === 1 ? 'message' : 'messages'}`}</span>
        )}
      </button>
      {target ? (
        <SenderTrigger slot={senderCard!} label={target.name}>
          <span className={nameClass}>{target.name}</span>
        </SenderTrigger>
      ) : null}
      {who ? (
        <PersonAvatar who={who} cards={cards} />
      ) : personRow ? (
        <span className="inbox-row__avatar" aria-hidden="true">
          <Avatar name="" uri={null} nameKnown={false} size="sm" />
        </span>
      ) : null}
      {done ? <InboxDoneButton rowName={rowName} onDone={done} /> : null}
      {doneMark ? <InboxUndoDoneButton rowName={rowName} onUndo={doneMark.onUndo} /> : null}
      {hasActions ? star ? <InboxRowStar {...star}>{actions}</InboxRowStar> : actions() : null}
    </ContactOrigin.Provider>
  );
}
