/**
 * Mail attachments as one wrapping row of chips (unify-inbox-reader-headers D4; content-inspection "Mail attachments
 * are one row of chips"). Presentation only: `MailAttachments` keeps each file's availability, wording and stored-ID
 * callbacks. Slack, WhatsApp and Messages keep `ReaderAttachmentRow`.
 */
import { attachmentIcon } from './attachmentIcon';
import { useId } from 'react';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '../ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';

export interface MailChipAction {
  key: string;
  label: string;
  onClick: () => void;
  disabled?: boolean | undefined;
}

export interface MailChip {
  mimeType?: string | null;
  id: string;
  filename: string;
  size: number | null;
  /** A ready file: its filename acts and its menu holds `menu`. */
  ready: boolean;
  /** The filename's own action; `disabled` holds the reason it cannot act yet (a PDF whose viewer is not ready). */
  open: { onActivate: () => void; disabled: boolean; unavailableReason: string };
  /** Reveal and Save a copy, as text items. */
  menu: readonly MailChipAction[];
  /** Retry or Cancel, as one icon button. */
  recovery: (MailChipAction & { icon: string }) | null;
  /** The state and its explanation, for a file that is not ready or has a notice. */
  explanation: string | null;
  /** Announced once while a transfer runs. */
  progress: string | null;
}

/** The short size the filename button uses: bytes below 1 KB, else whole KB rounded up. */
const shortSize = (size: number): string => (size < 1024 ? `${size} B` : `${Math.ceil(size / 1024)} KB`);

function Chip({ chip }: { chip: MailChip }): JSX.Element {
  const base = useId();
  const nameId = `${base}-name`;
  const whyId = `${base}-why`;
  const describedBy = chip.explanation ? `${nameId} ${whyId}` : nameId;
  return (
    <li
      className={`mail-attachment-chip${chip.ready ? '' : ' mail-attachment-chip--pending'}`}
      data-attachment-id={chip.id}
      tabIndex={-1}
    >
      <Icon
        name={chip.ready ? attachmentIcon(chip.mimeType) : chip.progress ? 'progress_activity' : 'cloud_off'}
        size={16}
      />
      {chip.ready ? (
        <button
          type="button"
          id={nameId}
          // `reader-attachment`: the filename control of every source's attachment, for shared tests and specs.
          className="reader-attachment mail-attachment-chip__name"
          disabled={chip.open.disabled}
          // The full name, with a ready file's notice (a size limit, a local naming error).
          title={
            chip.open.disabled
              ? chip.open.unavailableReason
              : chip.explanation
                ? `${chip.filename} · ${chip.explanation}`
                : chip.filename
          }
          onClick={(event) => {
            event.stopPropagation();
            chip.open.onActivate();
          }}
        >
          {chip.filename}
        </button>
      ) : (
        <span id={nameId} className="mail-attachment-chip__name" title={chip.filename}>
          {chip.filename}
        </span>
      )}
      {chip.size !== null ? <span className="mail-attachment-chip__size">{shortSize(chip.size)}</span> : null}
      {chip.explanation ? (
        <span id={whyId} className="brief-visually-hidden">
          {chip.explanation}
        </span>
      ) : null}
      {chip.ready && chip.menu.length > 0 ? (
        <span className="mail-attachment-chip__action">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <IconButton
                variant="ghost"
                size="inline"
                type="button"
                label="File actions"
                aria-describedby={describedBy}
              >
                <Icon name="expand_more" size={16} />
              </IconButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" collisionPadding={12}>
              {chip.menu.map((action) => (
                <DropdownMenuItem key={action.key} disabled={action.disabled ?? false} onSelect={action.onClick}>
                  {action.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        </span>
      ) : null}
      {chip.recovery ? (
        <span className="mail-attachment-chip__action">
          <Tooltip>
            <TooltipTrigger asChild>
              <IconButton
                variant="ghost"
                size="inline"
                type="button"
                label={chip.recovery.label}
                aria-describedby={describedBy}
                disabled={chip.recovery.disabled}
                onClick={chip.recovery.onClick}
              >
                <Icon name={chip.recovery.icon} size={16} />
              </IconButton>
            </TooltipTrigger>
            <TooltipContent>
              {chip.recovery.label}
              {chip.explanation ? ` · ${chip.explanation}` : ''}
            </TooltipContent>
          </Tooltip>
        </span>
      ) : null}
      {chip.progress ? (
        <span role="status" className="brief-visually-hidden">
          {chip.progress}
        </span>
      ) : null}
    </li>
  );
}

export function MailAttachmentChips({ chips }: { chips: readonly MailChip[] }): JSX.Element | null {
  if (!chips.length) return null;
  return (
    // Its own provider: a mail detail also renders outside the app shell's (Content, Search, tests).
    <TooltipProvider delayDuration={400}>
      <section className="mail-attachment-chips" aria-label="Attachments">
        <ul>
          {chips.map((chip) => (
            <Chip key={chip.id} chip={chip} />
          ))}
        </ul>
      </section>
    </TooltipProvider>
  );
}
