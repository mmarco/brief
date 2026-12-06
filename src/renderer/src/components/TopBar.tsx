/**
 * TopBar — thin shell row hosting the persistent SearchBar on every route.
 * The bar has no page slot: Inbox's check status sits in its own toolbar
 * (polish-manuscript-red-screens).
 * Back and Forward sit before the search field at every width and on every
 * route (add-collapsible-left-navigation D6). The lead and trail groups have
 * equal shares of the row at desktop widths, so the search field between them
 * is centered (shell.css); at compact widths they are `display: contents`.
 */

import type { RefObject } from 'react';
import { NavigationHistoryRow } from './NavigationHistoryRow.js';
import { SearchBar } from './SearchBar.js';
import { Icon } from './ui/Icon.js';
import { Button, IconButton } from './ui/button.js';

interface TopBarProps {
  onOpenNavigation: () => void;
  navigationToggleRef: RefObject<HTMLButtonElement>;
  navigationOpen: boolean;
  assistantOpen?: boolean;
  onOpenAssistant?: () => void;
  onCollapseAssistant?: () => void;
  assistantRef?: RefObject<HTMLButtonElement>;
}

export function TopBar({
  onOpenNavigation,
  navigationToggleRef,
  navigationOpen,
  assistantOpen = false,
  onOpenAssistant,
  onCollapseAssistant,
  assistantRef,
}: TopBarProps): JSX.Element {
  return (
    <header className="top-bar">
      <div className="top-bar__lead">
        <IconButton
          type="button"
          className="top-bar__menu"
          data-testid="shell-nav-toggle"
          ref={navigationToggleRef}
          label="Open navigation"
          aria-expanded={navigationOpen}
          aria-controls="brief-sidebar"
          onClick={onOpenNavigation}
        >
          <Icon name="menu" />
        </IconButton>
        <NavigationHistoryRow />
      </div>
      <SearchBar />
      {assistantOpen ? (
        <div className="assistant-dock-title">
          <Icon name="auto_awesome" size={17} />
          Assistant
          <IconButton
            type="button"
            variant="ghost"
            size="compact"
            className="assistant-dock-title__collapse"
            label="Collapse Assistant"
            title="Collapse Assistant"
            aria-expanded={true}
            aria-controls="assistant-dock"
            onClick={onCollapseAssistant}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && !event.defaultPrevented) {
                event.preventDefault();
                onCollapseAssistant?.();
              }
            }}
          >
            <Icon name="right_panel_close" size={18} />
          </IconButton>
        </div>
      ) : (
        <div className="top-bar__trail">
          <Button
            ref={assistantRef}
            type="button"
            className="assistant-launch"
            aria-label="Assistant"
            aria-expanded={false}
            aria-controls="assistant-dock"
            onClick={onOpenAssistant}
          >
            <Icon name="auto_awesome" size={16} />
            <span>Assistant</span>
          </Button>
        </div>
      )}
    </header>
  );
}
