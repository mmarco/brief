import type { ComposerMark } from '../../../../shared/web/composerMarkers';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../ui/tooltip';
import './composerControls.css';

/** One icon control. `disabled` holds the reason it cannot act; null or absent means enabled. */
export type ComposerControl = {
  id: string;
  icon: string;
  label: string;
  pressed?: boolean;
  disabled?: string | null;
  onActivate: () => void;
  /**
   * Draws the button inside another element, for a control that opens a popover (the emoji picker takes the button as
   * its trigger). The button keeps its name, tooltip and selection guard. The element given is the tooltip's trigger
   * around the button, so pass it on as one child.
   */
  wrap?: ((button: JSX.Element) => JSX.Element) | undefined;
};
export type ComposerSource = 'gmail' | 'outlook-mail' | 'apple-mail' | 'slack' | 'teams' | 'whatsapp' | 'imessage';
export type ComposerAction = 'attach' | 'emoji' | 'mention' | 'preview';
export type ComposerControlId = ComposerMark | ComposerAction;

/** Icon and accessible label per control. WhatsApp names the fenced block Monospace. */
export const COMPOSER_CONTROLS: Readonly<
  Record<ComposerControlId, { icon: string; label: string; whatsappLabel?: string }>
> = {
  bold: { icon: 'format_bold', label: 'Bold' },
  italic: { icon: 'format_italic', label: 'Italic' },
  strike: { icon: 'strikethrough_s', label: 'Strikethrough' },
  code: { icon: 'code', label: 'Code' },
  block: { icon: 'data_object', label: 'Code block', whatsappLabel: 'Monospace' },
  quote: { icon: 'format_quote', label: 'Quote' },
  link: { icon: 'link', label: 'Link' },
  attach: { icon: 'attach_file', label: 'Attach files' },
  emoji: { icon: 'add_reaction', label: 'Emoji' },
  mention: { icon: 'alternate_email', label: 'Mention' },
  preview: { icon: 'visibility', label: 'Preview' },
};

export function composerControlMeta(id: ComposerControlId, source: ComposerSource): { icon: string; label: string } {
  const { icon, label, whatsappLabel } = COMPOSER_CONTROLS[id];
  return { icon, label: source === 'whatsapp' && whatsappLabel ? whatsappLabel : label };
}

/**
 * Only the controls each source can send (spec composer-controls). Footer order: attach, emoji, mention, preview. Mail's
 * row belongs to MDXEditor, and mail has no emoji control.
 */
export function composerControlSet(
  source: ComposerSource,
  ctx: { group: boolean },
): { format: ComposerMark[]; actions: ComposerAction[] } {
  switch (source) {
    case 'slack':
      return {
        format: ['bold', 'italic', 'strike', 'code', 'block', 'quote', 'link'],
        actions: ['emoji', 'mention', 'preview'],
      };
    case 'whatsapp':
      return {
        format: ['bold', 'italic', 'strike', 'block'],
        actions: ctx.group ? ['attach', 'emoji', 'mention'] : ['attach', 'emoji'],
      };
    case 'imessage':
      return { format: [], actions: ['attach', 'emoji'] };
    // Teams sends plain text only (docs/sources/teams.md).
    case 'teams':
      return { format: [], actions: ['emoji'] };
    case 'gmail':
    case 'outlook-mail':
    case 'apple-mail':
      return { format: [], actions: ['attach'] };
  }
}

/** How long the pointer rests on a control before its tooltip shows; keyboard focus shows it at once. */
const TOOLTIP_DELAY_MS = 400;

/**
 * One icon control with the app's own tooltip (composer-controls "Composer icons show the app tooltip"). It has no
 * `title`, so the system tooltip never shows beside it. A control that cannot act shows its reason.
 */
function ControlButton({ control }: { control: ComposerControl }): JSX.Element {
  const { icon, label, pressed, disabled, onActivate, wrap } = control;
  const trigger = (
    <TooltipTrigger asChild>
      <IconButton
        type="button"
        variant="ghost"
        size="compact"
        className="composer-control"
        label={label}
        aria-pressed={pressed}
        // Not `disabled`: the control stays in the Tab order so its reason is reachable.
        unavailableReason={disabled || undefined}
        // Keep the field's selection: formatting reads it after the click.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onActivate}
      >
        <Icon name={icon} size={18} />
      </IconButton>
    </TooltipTrigger>
  );
  return (
    <Tooltip>
      {/* A wrapper (the emoji picker) takes the tooltip trigger as its own trigger: both act on the one button. */}
      {wrap ? wrap(trigger) : trigger}
      <TooltipContent>{disabled || label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * The same tooltip for a composer icon that is not one of the shared controls: the formatting disclosure of the Inbox
 * reply box and Collapse reply. The child is one button that takes a ref.
 */
export function ComposerTip({ label, children }: { label: string; children: JSX.Element }): JSX.Element {
  return (
    <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function ComposerFormatRow({
  controls,
  label,
}: {
  controls: ComposerControl[];
  label: string;
}): JSX.Element | null {
  if (controls.length === 0) return null;
  return (
    // Its own provider: a composer also renders outside the app shell's (tests, detached hosts).
    <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
      <div className="composer-format-row" role="toolbar" aria-label={label}>
        {controls.map((control) => (
          <ControlButton key={control.id} control={control} />
        ))}
      </div>
    </TooltipProvider>
  );
}

export function ComposerActions({ controls }: { controls: ComposerControl[] }): JSX.Element | null {
  if (controls.length === 0) return null;
  return (
    <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>
      <span className="composer-actions">
        {controls.map((control) => (
          <ControlButton key={control.id} control={control} />
        ))}
      </span>
    </TooltipProvider>
  );
}
