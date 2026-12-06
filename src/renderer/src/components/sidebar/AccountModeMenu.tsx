/**
 * The sidebar footer's mode menu: All accounts, Work or Personal. Its trigger names the chosen mode after the mode's
 * icon, with a chevron at its end. Brief keeps the choice in the profile (`lib/accountMode`, add-account-modes); a
 * change shows other accounts on every page. `compact` is the icon rail's form: the mode's icon only, with the same
 * name and the same menu, opened beside the rail (add-collapsible-left-navigation D7).
 */
import { ACCOUNT_MODE_ICONS, ACCOUNT_MODE_LABELS, ACCOUNT_MODES } from '../../../../shared/web/accountMode';
import { chooseAccountMode, useAccountModeView } from '../../lib/accountMode';
import { Button } from '../ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';
import { RailTip } from './RailTip';

export function AccountModeMenu({ compact = false }: { compact?: boolean }): JSX.Element {
  const { mode } = useAccountModeView();
  const label = ACCOUNT_MODE_LABELS[mode];
  return (
    <DropdownMenu>
      <RailTip label={`Accounts: ${label}`} show={compact}>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            className="sidebar__context"
            aria-label={`Accounts: ${label}`}
            data-testid="account-mode"
          >
            <Icon name={ACCOUNT_MODE_ICONS[mode]} size={compact ? 20 : 18} />
            {compact ? null : (
              <>
                <span className="sidebar__context-name">{label}</span>
                <Icon name="expand_more" size={16} />
              </>
            )}
          </Button>
        </DropdownMenuTrigger>
      </RailTip>
      <DropdownMenuContent
        align={compact ? 'end' : 'start'}
        side={compact ? 'right' : 'top'}
        aria-label="Accounts"
        className="inbox-menu sidebar__context-menu"
      >
        <DropdownMenuRadioGroup
          value={mode}
          onValueChange={(value) => {
            const next = ACCOUNT_MODES.find((option) => option === value);
            if (next && next !== mode) void chooseAccountMode(next).catch(() => undefined);
          }}
        >
          {ACCOUNT_MODES.map((option) => (
            <DropdownMenuRadioItem key={option} value={option} className="inbox-menu__item">
              <Icon name={ACCOUNT_MODE_ICONS[option]} size={16} />
              <span className="inbox-menu__label">{ACCOUNT_MODE_LABELS[option]}</span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
