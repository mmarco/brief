import { rendererPlatform } from '../lib/platform';
import { platformShortcutLabel } from '../../../shared/web/platformPresentation';
import { useNavigationHistory } from '../lib/navigationHistoryContext.js';
import { IconButton } from './ui/button.js';
import { Icon } from './ui/Icon.js';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './ui/tooltip.js';
import '../styles/navigation-history.css';

type Destination = { href: string; screenKey: string; label: string } | null;

function fallbackLabel(destination: NonNullable<Destination>): string {
  const category = `${destination.screenKey} ${destination.href}`.toLowerCase();
  if (category.includes('ask')) return 'Ask';
  if (category.includes('contact')) return 'Contact';
  if (category.includes('conversation') || category.includes('chat')) return 'Conversation';
  if (category.includes('saved')) return 'Saved source';
  if (category.includes('record') || category.includes('content')) return 'Record';
  if (category.includes('search')) return 'Search';
  if (category.includes('inbox')) return 'Inbox';
  if (category.includes('setting')) return 'Settings';
  return 'Page';
}

function destinationLabel(destination: Destination): string {
  return destination?.label.trim() || (destination ? fallbackLabel(destination) : '');
}

export function NavigationHistoryRow(): JSX.Element {
  const { back, forward, go } = useNavigationHistory();

  const control = (direction: 'Back' | 'Forward', destination: Destination): JSX.Element => {
    const enabled = destination !== null;
    const name = enabled ? `${direction} to ${destinationLabel(destination)}` : direction;
    const shortcut = platformShortcutLabel(rendererPlatform(), direction === 'Back' ? 'back' : 'forward');
    const label = enabled ? `${name} (${shortcut})` : name;
    const button = (
      <IconButton
        className="navigation-history__button"
        variant="ghost"
        size="compact"
        disabled={!enabled}
        label={label}
        onClick={() => go(direction === 'Back' ? -1 : 1)}
      >
        <Icon name={direction === 'Back' ? 'chevron_left' : 'chevron_right'} size={18} />
      </IconButton>
    );
    return (
      <Tooltip key={direction}>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    );
  };

  return (
    <nav className="navigation-history" data-testid="navigation-history" aria-label="Navigation history">
      <TooltipProvider delayDuration={400}>
        {control('Back', back)}
        {control('Forward', forward)}
      </TooltipProvider>
    </nav>
  );
}
