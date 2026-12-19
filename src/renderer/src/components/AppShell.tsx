import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { matchPath, useLocation } from 'react-router-dom';
import { RootNavLink as NavLink } from './NavigationLink.js';
import {
  ASSISTANT_DRAFT_EVENT,
  ASSISTANT_SEARCH_EVENT,
  AssistantScreenSource,
  type AssistantDraft,
  type AssistantSearchRequest,
} from '../lib/assistantDraft';
import { AssistantDock } from './ask/AssistantDock';
import '../styles/assistant-dock.css';
import { TopBar } from './TopBar.js';
import { ChatRail, NewMessageLink } from './chat/ChatRail';
import { ChatStateProvider } from '../lib/chatState';
import { InboxChoiceNotice, InboxChoiceProvider, useInboxChoice } from '../lib/inboxChoice';
import { AccountModeMenu } from './sidebar/AccountModeMenu';
import { InboxNav } from './sidebar/InboxNav';
import { Sheet, SheetContent, SheetTitle } from './ui/sheet.js';
import { Icon } from './ui/Icon.js';
import { IconButton } from './ui/button.js';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover.js';
import { TooltipProvider } from './ui/tooltip.js';
import { RailTip } from './sidebar/RailTip';
import { setNavigationCollapsed, setPeopleOpen, useNavigationLayout } from '../lib/navigationLayout.js';
import { useDockWidth } from '../lib/assistantDockWidth.js';
import { useResolvedTheme } from '../lib/appearance.js';
import { useInboxFilterCountsOwner } from '../lib/useInboxFilterCounts';
import { useWarmPages } from '../lib/warmPages';
import { usePeopleReviewCount, usePeopleReviewCountOwner } from '../lib/usePeopleReviewCount.js';
import { ComposeGuard } from './compose/ComposeGuard';
import { SearchPickerProvider } from '../lib/searchPickerContext.js';
import { isBrandId } from '../../../shared/web/sourceBrands.js';

const PEOPLE_LIST_ID = 'brief-people-list';
/** The People decisions that wait; none while the count is 0, pending or unavailable. */
function PeopleReviewBadge(): JSX.Element | null {
  const total = usePeopleReviewCount()?.total;
  if (!total) return null;
  const text = total.toLocaleString();
  return (
    <span className="sidebar__count" data-testid="sidebar-people-review">
      <span aria-hidden="true">{text}</span>
      <span className="brief-visually-hidden">
        , {text} {total === 1 ? 'decision waits' : 'decisions wait'}
      </span>
    </span>
  );
}

function useCompactNavigation(routeKey: string, sourceSettings: boolean): boolean {
  const maxWidth = sourceSettings ? 1039 : 1100;
  const mediaQuery = `(max-width: ${maxWidth}px)`;
  const isCompact = (): boolean =>
    window.innerWidth <= maxWidth || (typeof window.matchMedia === 'function' && window.matchMedia(mediaQuery).matches);
  const [compact, setCompact] = useState(isCompact);

  useLayoutEffect(() => {
    const query = typeof window.matchMedia === 'function' ? window.matchMedia(mediaQuery) : null;
    const update = (): void => setCompact(isCompact());
    update();
    // Electron can apply native zoom after the media-query check. Recheck
    // after layout, including on a route entered at the new zoom level.
    const frame = window.requestAnimationFrame(update);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(update) : null;
    observer?.observe(document.documentElement);
    // Native Electron zoom has also been observed changing innerWidth without
    // either event. This cheap shell-only check keeps compact navigation in
    // sync after a route transition while the app remains open.
    const zoomCheck = window.setInterval(update, 500);
    query?.addEventListener('change', update);
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearInterval(zoomCheck);
      observer?.disconnect();
      query?.removeEventListener('change', update);
      window.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('resize', update);
    };
  }, [routeKey, maxWidth, mediaQuery]);
  return compact;
}

/**
 * The People entry of the icon rail: a menu beside the rail with All people, then the same Favorites and Recent as
 * the wide People list (add-collapsible-left-navigation D5). It opens no page itself; a choice in it, a page change
 * from elsewhere and Escape close it.
 */
function PeopleRailMenu(): JSX.Element {
  const [open, setOpen] = useState(false);
  const location = useLocation();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const close = (): void => setOpen(false);
  useEffect(() => {
    setOpen(false);
  }, [location.key]);
  // The same match as the wide People link.
  const here = matchPath({ path: '/contacts', end: false }, location.pathname) !== null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {/* Always wrapped: a wrapper that came and went with `open` would remount the trigger and lose its focus. */}
      <RailTip label="People" show>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={`sidebar__link sidebar__people-trigger${here ? ' active' : ''}`}
            data-testid="people-menu-trigger"
            ref={triggerRef}
            aria-current={here ? 'page' : undefined}
          >
            <Icon name="person" />
            {/* No count on the rail's People icon: the menu's All people row shows it. */}
            <span className="sidebar__label">People</span>
          </button>
        </PopoverTrigger>
      </RailTip>
      <PopoverContent
        side="right"
        align="start"
        className="sidebar__people-menu"
        data-testid="people-menu"
        aria-label="People"
        ref={contentRef}
        // Escape returns focus by itself. After a press outside, the icon gets focus only when the press gave it to
        // nothing: a control the user pressed keeps it, and a page change has its own focus owner.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const active = document.activeElement;
          if (!active || active === document.body || contentRef.current?.contains(active)) {
            triggerRef.current?.focus();
          }
        }}
      >
        <NavLink to="/contacts" className="sidebar__link sidebar__people-all" onClick={close}>
          <Icon name="group" />
          <span className="sidebar__label">All people</span>
          <PeopleReviewBadge />
        </NavLink>
        <div className="chat-rail-body">
          <ChatRail onNavigate={close} />
        </div>
      </PopoverContent>
    </Popover>
  );
}

/**
 * The left navigation's content, wide or as the icon rail (`collapsed`, add-collapsible-left-navigation D2). One
 * tree for both, so a destination, its count and its name have one definition; the rail hides the labels and names
 * each control in a tooltip. `onToggleCollapsed` is absent in the compact sheet, which is always wide.
 */
function SidebarContents({
  onNavigate,
  collapsed,
  onToggleCollapsed,
}: {
  onNavigate: () => void;
  collapsed: boolean;
  onToggleCollapsed?: (() => void) | undefined;
}): JSX.Element {
  const { peopleOpen } = useNavigationLayout();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    toggleRef.current?.focus();
  }, [collapsed]);
  // One control for both states. It moves between the rail and the footer row, so after the change focus goes to the
  // new instance, which names the opposite action (D8).
  const toggle = onToggleCollapsed && (
    <IconButton
      type="button"
      className="sidebar__collapse"
      size="compact"
      data-testid="navigation-collapse-toggle"
      label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
      ref={toggleRef}
      onClick={() => {
        refocus.current = true;
        onToggleCollapsed();
      }}
    >
      <Icon name={collapsed ? 'left_panel_open' : 'left_panel_close'} size={18} />
    </IconButton>
  );
  return (
    <TooltipProvider delayDuration={400}>
      <div className="sidebar__header">
        <div className="sidebar__wordmark-row">
          {/* The wordmark opens Priorities in both states; the rail shows it as the B. */}
          <NavLink to="/" className="sidebar__brand" aria-label="Brief" onClick={onNavigate}>
            {collapsed ? 'B' : 'Brief'}
          </NavLink>
        </div>
      </div>
      {/* Between the wordmark and the footer: above short heights only the People list scrolls; at short
          heights or zoom it scrolls as one, keeping the wordmark and the footer in view. */}
      <div className="sidebar__scroll">
        <div className="sidebar__compose">
          <NewMessageLink onNavigate={onNavigate} collapsed={collapsed} />
        </div>
        {/* Above the destinations, so it never sits between People and its list. */}
        <InboxChoiceNotice />
        <nav className="sidebar__nav" aria-label="Shared navigation">
          <RailTip label="Priorities" show={collapsed}>
            <NavLink to="/" end className="sidebar__link" onClick={onNavigate}>
              <Icon name="grid_view" />
              <span className="sidebar__label">Priorities</span>
            </NavLink>
          </RailTip>
          <InboxNav onNavigate={onNavigate} collapsed={collapsed} />
          <RailTip label="Knowledge" show={collapsed}>
            <NavLink to="/knowledge" className="sidebar__link" onClick={onNavigate}>
              <Icon name="menu_book" />
              <span className="sidebar__label">Knowledge</span>
            </NavLink>
          </RailTip>
          {collapsed ? (
            <PeopleRailMenu />
          ) : (
            // People is a link and a separate expander: the link opens the page, the button only shows or hides
            // Favorites and Recent (D3).
            <div className="sidebar__people">
              <NavLink to="/contacts" className="sidebar__link" onClick={onNavigate}>
                <Icon name="person" />
                <span className="sidebar__inbox-label">People</span>
                <PeopleReviewBadge />
              </NavLink>
              <IconButton
                type="button"
                className="sidebar__people-expander"
                size="compact"
                data-testid="people-expander"
                label={peopleOpen ? 'Hide favorites and recent' : 'Show favorites and recent'}
                aria-expanded={peopleOpen}
                aria-controls={PEOPLE_LIST_ID}
                onClick={() => setPeopleOpen(!peopleOpen)}
              >
                <Icon name={peopleOpen ? 'expand_less' : 'expand_more'} size={18} />
              </IconButton>
            </div>
          )}
        </nav>
        {/* Unmounted while closed: Chat state lives in the provider above, so nothing is read for a hidden list (D4). */}
        {!collapsed && peopleOpen && (
          <div
            id={PEOPLE_LIST_ID}
            className="chat-rail-body sidebar__people-list"
            data-testid="people-list"
            role="group"
            aria-label="Favorites and recent"
          >
            <ChatRail onNavigate={onNavigate} />
          </div>
        )}
      </div>
      {/* In the rail the toggle sits above the footer's rule; in the wide sidebar it is the first control of the
          footer row, before the accounts mode menu (the owner's 2026-12-04 choice). */}
      {collapsed && toggle && <div className="sidebar__rail-expand">{toggle}</div>}
      {/* One row: the accounts mode menu, then Settings as its gear at the end. In the rail they stack. */}
      <div className="chat-rail-footer">
        {!collapsed && toggle}
        <AccountModeMenu compact={collapsed} />
        <nav className="sidebar__settings-nav" aria-label="App settings">
          <RailTip label="Settings" show={collapsed}>
            <NavLink
              to="/settings"
              className="sidebar__link sidebar__link--muted sidebar__settings"
              aria-label="Settings"
              {...(collapsed ? {} : { title: 'Settings' })}
              onClick={onNavigate}
            >
              <Icon name="settings" />
            </NavLink>
          </RailTip>
        </nav>
      </div>
    </TooltipProvider>
  );
}

interface AppShellProps {
  children: ReactNode;
}

/** One navigation tree, one Chats subscription and one Inbox source choice at every window size. */
export function AppShell(props: AppShellProps): JSX.Element {
  return (
    <ChatStateProvider>
      <InboxChoiceProvider>
        <SearchPickerProvider>
          <ShellLayout {...props} />
        </SearchPickerProvider>
      </InboxChoiceProvider>
    </ChatStateProvider>
  );
}
function ShellLayout({ children }: AppShellProps): JSX.Element {
  const location = useLocation();
  const [dock, setDock] = useState<'unused' | 'open' | 'closed'>('unused');
  const [screenSource, setScreenSource] = useState<import('../../../shared/web/sourceDescriptors').SourceKind | null>(
    null,
  );
  const [draftRequest, setDraftRequest] = useState<AssistantDraft | null>(null);
  const [searchRequest, setSearchRequest] = useState<AssistantSearchRequest | null>(null);
  const [searchVisit, setSearchVisit] = useState<string | null>(null);
  useEffect(() => {
    const showSearch = (event: Event) => {
      setSearchRequest((event as CustomEvent<AssistantSearchRequest>).detail);
      setSearchVisit(location.key);
      setDock('open');
    };
    window.addEventListener(ASSISTANT_SEARCH_EVENT, showSearch);
    return () => window.removeEventListener(ASSISTANT_SEARCH_EVENT, showSearch);
  }, [location.key]);
  useEffect(() => {
    const prepare = (event: Event) => {
      setDraftRequest((event as CustomEvent<AssistantDraft>).detail);
      setDock('open');
    };
    window.addEventListener(ASSISTANT_DRAFT_EVENT, prepare);
    return () => window.removeEventListener(ASSISTANT_DRAFT_EVENT, prepare);
  }, []);
  const assistantRef = useRef<HTMLButtonElement>(null);
  const routedAsk = location.pathname === '/ask' || location.pathname.startsWith('/ask/');
  const dockOpen = dock === 'open' && (!routedAsk || searchVisit === location.key);
  const returnAssistantFocus = useRef(false);
  const closeAssistant = () => {
    returnAssistantFocus.current = true;
    setDock('closed');
  };
  // The Assistant button is back in the commit that closes the dock, and focus returns to it in that commit. A later
  // frame must not move focus: the user can be in a field by then, and the text they type would go nowhere.
  useLayoutEffect(() => {
    if (dockOpen || !returnAssistantFocus.current) return;
    returnAssistantFocus.current = false;
    assistantRef.current?.focus();
  }, [dockOpen]);
  const section = matchPath('/settings/:section', location.pathname)?.params.section;
  const compact = useCompactNavigation(location.key, section !== undefined && isBrandId(section));
  // The rail is a desktop-width layout only: the compact sheet is always wide (left-navigation-layout).
  const layout = useNavigationLayout();
  const collapsed = !compact && layout.collapsed;
  // The dock and its top-bar header read one width (assistant-dock "The dock width is adjustable").
  const dockWidth = useDockWidth();
  const theme = useResolvedTheme();
  const inboxChoice = useInboxChoice();
  // Inbox and Inbox Unread keep page 1 ready for a sidebar click under the saved source choice
  // (speed-inbox-and-unread D2, consolidate-inbox-filters); nothing before that choice is known.
  useWarmPages({
    choice: inboxChoice.choice,
    loaded: inboxChoice.loaded,
    dateBounds: inboxChoice.dateBounds,
    prioritizedBounds: inboxChoice.prioritized.dateBounds,
    standardSort: inboxChoice.sort,
    prioritizedSort: inboxChoice.prioritized.sort,
  });
  // Every Inbox count: one read, re-read on the changes that move it (consolidate-inbox-filters D4).
  useInboxFilterCountsOwner();
  // People's count of decisions that wait: one read for the sidebar and the Review tab.
  usePeopleReviewCountOwner();
  const [navigationOpen, setNavigationOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const navigationWasOpenRef = useRef(false);
  // A close after navigation leaves focus to the destination. Dismissal returns focus to the toggle.
  // Kept until the sheet opens again: Radix reports its close focus after the close render.
  const openedOnRef = useRef<string | null>(null);
  const navigationCloseRef = useRef(false);
  if (openedOnRef.current !== null && openedOnRef.current !== location.key) navigationCloseRef.current = true;

  useEffect(() => {
    document.body.classList.add('brief-theme');
    document.body.dataset.theme = theme;
    document.documentElement.dataset.theme = theme;
    return () => {
      document.body.classList.remove('brief-theme');
      delete document.body.dataset.theme;
      delete document.documentElement.dataset.theme;
    };
  }, [theme]);

  useEffect(() => {
    setNavigationOpen(false);
  }, [location.key]);

  useEffect(() => {
    if (!compact) setNavigationOpen(false);
  }, [compact]);

  useEffect(() => {
    if (navigationOpen) {
      navigationWasOpenRef.current = true;
      openedOnRef.current = location.key;
      navigationCloseRef.current = false;
      return;
    }
    if (!navigationWasOpenRef.current) return;
    navigationWasOpenRef.current = false;
    // Destination navigation already has a focus owner.
    if (navigationCloseRef.current) return;
    // Radix removes its focus scope after the close render. Restore focus once
    // that cleanup has finished, including after route-driven closes.
    const timer = window.setTimeout(() => toggleRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [navigationOpen]);

  const closeNavigation = (): void => setNavigationOpen(false);

  return (
    <Sheet open={compact && navigationOpen} onOpenChange={setNavigationOpen}>
      <div
        className={`shell brief-theme${compact ? ' shell--compact' : ''}${collapsed ? ' shell--collapsed' : ''}`}
        data-theme={theme}
        data-testid="app-shell"
      >
        {compact ? (
          <SheetContent
            id="brief-sidebar"
            side="left"
            className="sidebar shell__compact-sidebar"
            data-testid="shell-sidebar"
            data-open={navigationOpen ? 'true' : 'false'}
            aria-describedby={undefined}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              if (!navigationCloseRef.current) toggleRef.current?.focus();
            }}
          >
            <SheetTitle className="brief-visually-hidden">Navigation</SheetTitle>
            <SidebarContents onNavigate={closeNavigation} collapsed={false} />
          </SheetContent>
        ) : (
          <aside
            id="brief-sidebar"
            className="sidebar"
            data-testid="shell-sidebar"
            data-collapsed={collapsed || undefined}
            aria-label="Main navigation"
          >
            <SidebarContents
              onNavigate={closeNavigation}
              collapsed={collapsed}
              onToggleCollapsed={() => setNavigationCollapsed(!collapsed)}
            />
          </aside>
        )}
        <div className="shell__main" style={{ '--assistant-dock-width': `${dockWidth}px` } as CSSProperties}>
          <TopBar
            assistantRef={assistantRef}
            assistantOpen={dockOpen}
            onCollapseAssistant={closeAssistant}
            onOpenAssistant={() => {
              if (routedAsk) document.querySelector<HTMLElement>('[data-testid="ask-question"]')?.focus();
              else setDock('open');
            }}
            onOpenNavigation={() => setNavigationOpen(true)}
            navigationToggleRef={toggleRef}
            navigationOpen={navigationOpen}
          />
          <div className={dockOpen ? 'shell__workspace shell__workspace--open' : 'shell__workspace'}>
            <div className="shell__content">
              <AssistantScreenSource.Provider value={setScreenSource}>{children}</AssistantScreenSource.Provider>
            </div>
            {dock !== 'unused' && (
              <AssistantDock
                screenSource={screenSource}
                draftRequest={draftRequest}
                searchRequest={searchRequest}
                open={dockOpen}
                onClose={closeAssistant}
              />
            )}
          </div>
        </div>
        {/* One navigation guard and status notice for every Gmail composer (add-gmail-compose R39, R40). */}
        <ComposeGuard />
      </div>
    </Sheet>
  );
}
