/**
 * The renderer shell: sidebar, TopBar (search) above the routes, and one
 * ToastHost so any page can dispatch `brief:toast`.
 *
 *   ┌──────────┬────────────────────────────────┐
 *   │ nav      │  TopBar (SearchBar)            │
 *   │ ───────  ├────────────────────────────────┤
 *   │ Chats    │  <Routes />, incl. /ask        │
 *   └──────────┴────────────────────────────────┘
 *
 * Home (`/`) is Priorities. A new Mac profile opens on first-run Setup (`/setup`). Ask (`/ask`, `/ask/:chatId`) is always available, and
 * the Chats group under the nav reopens a saved conversation. Topics and
 * Groups were removed (refactor-reliability-foundation): nothing wrote them.
 * One ErrorBoundary around the shell turns a render error into a failure page
 * with Reload instead of an empty window.
 */

import { useEffect } from 'react';
import { createHashRouter, RouterProvider, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { BootBannerProvider, useBootBanner } from './lib/bootBanner.js';
import { NavigationHistoryProvider } from './lib/navigationHistoryContext.js';
import { DebugPage } from './pages/DebugPage.js';
import { ContactListPage } from './pages/ContactListPage.js';
import { IdentitiesPage } from './pages/IdentitiesPage.js';
import { ContentPage, LegacyCardRedirect } from './pages/ContentPage.js';
import { ContactPage } from './pages/ContactPage.js';
import { InspectedContentPage } from './pages/InspectedContentPage.js';
import { SavedSourcePage } from './pages/SavedSourcePage.js';
import { SavedFilePage } from './pages/SavedFilePage.js';
import { LegacyPeopleRedirect } from './pages/LegacyPeopleRedirect.js';
import { InboxPage } from './pages/InboxPage.js';
import { KnowledgePage } from './pages/KnowledgePage.js';
import { AskPage } from './pages/AskPage.js';
import { CitedSourcePage } from './pages/CitedSourcePage.js';
import { SearchPage } from './pages/SearchPage.js';
import { SettingsPage } from './pages/SettingsPage.js';
import { SetupPage } from './pages/SetupPage.js';
import { PrioritiesPage } from './pages/PrioritiesPage.js';
import { AppShell } from './components/AppShell.js';
import { BrowserSignInTakeoverScope } from './components/settings/BrowserSignInTakeover.js';
import { ToastHost } from './components/ToastHost.js';
import { ErrorBoundary } from './components/ErrorBoundary.js';
import { ChatConversationPage } from './pages/chat/ChatConversationPage';
import { ChatComposePage } from './pages/chat/ChatComposePage';
import { ChatSourcesPage } from './pages/chat/ChatSourcesPage';
import { ChatFavoritesPage } from './pages/chat/ChatCatchUpPage';
import { RetiredChatRoute } from './pages/InboxRedirects';
import { UPDATING_ROUTE, UpdatingPage } from './pages/UpdatingPage.js';

export function App(): JSX.Element {
  // The launch-time updating window (reclaim-profile-storage): static text,
  // shown before IPC exists, so none of the shell below may mount.
  if (window.location.hash === UPDATING_ROUTE) return <UpdatingPage />;
  // The boundary sits inside the route element: the data router's own error
  // boundary would otherwise catch a render error first.
  router ??= createHashRouter([
    {
      path: '*',
      element: (
        <ErrorBoundary>
          <AppContent />
        </ErrorBoundary>
      ),
    },
  ]);
  return <RouterProvider router={router} />;
}
let router: ReturnType<typeof createHashRouter> | null = null;
export function AppContent(): JSX.Element {
  return (
    <BootBannerProvider>
      <BrowserSignInTakeoverScope>
        <BootBannerRedirect />
        <NavigationHistoryProvider>
          <AppShell>
            <Routes>
              <Route path="/chat" element={<RetiredChatRoute view="unread" />} />
              <Route path="/chat/unread" element={<RetiredChatRoute view="unread" />} />
              <Route path="/chat/threads" element={<RetiredChatRoute view="threads" />} />
              <Route path="/chat/drafts" element={<RetiredChatRoute view="drafts" />} />
              <Route path="/chat/favorites" element={<ChatFavoritesPage />} />
              <Route path="/chat/sources" element={<ChatSourcesPage />} />
              <Route path="/chat/new" element={<ChatComposePage />} />
              <Route path="/chat/draft/:draftId" element={<ChatComposePage />} />
              <Route path="/chat/conversation/:accountId/:nativeId" element={<ChatConversationPage />} />
              <Route path="/__debug" element={<DiagnosticsRoute />} />
              <Route path="/contacts" element={<ContactListPage />} />
              <Route path="/attention-rules" element={<LegacyPeopleRedirect />} />
              <Route path="/contacts/groups" element={<LegacyPeopleRedirect />} />
              <Route path="/contacts/identities" element={<IdentitiesPage />} />
              <Route path="/apple-contacts" element={<LegacyCardRedirect tab="apple-cards" />} />
              <Route path="/google-contacts" element={<LegacyCardRedirect tab="google-cards" />} />
              <Route path="/contact/:id" element={<ContactPage />} />
              <Route path="/content" element={<ContentPage />} />
              <Route path="/inbox" element={<InboxPage />} />
              <Route path="/inbox/:view" element={<InboxPage />} />
              <Route path="/knowledge" element={<KnowledgePage />} />
              <Route path="/content/:id" element={<InspectedContentPage />} />
              <Route path="/ask" element={<AskPage />} />
              <Route path="/ask/:chatId" element={<AskPage />} />
              <Route path="/ask/:chatId/sources/:itemId" element={<SavedSourcePage />} />
              <Route path="/ask/:chatId/files/:fileItemId" element={<SavedFilePage />} />
              {/* A citation opened from the Assistant dock: outside /ask, so the dock stays open beside it. */}
              <Route path="/cited/:chatId" element={<CitedSourcePage />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/settings/:section" element={<SettingsPage />} />
              <Route path="/setup" element={<SetupPage />} />
              <Route path="*" element={<PrioritiesPage />} />
            </Routes>
          </AppShell>
        </NavigationHistoryProvider>
        <ToastHost />
      </BrowserSignInTakeoverScope>
    </BootBannerProvider>
  );
}

/**
 * On boot, if the FDA evaluator produced a banner ('fda-granted' or
 * 'fda-still-denied'), navigate to /settings so the user lands on the
 * page that surfaces the banner. Fires once per app launch — the
 * banner provider only sets state when the IPC drain returns non-null. It
 * runs after the window loaded its launch destination, so it wins over a
 * restored location (complete-uat-ws10-navigation-recovery D1). Setup is the
 * exception: its Relaunch for Full Disk Access reopens Setup, which shows the
 * result itself (self-contained-mac-install D6).
 */
export function BootBannerRedirect(): null {
  const { banner } = useBootBanner();
  const navigate = useNavigate();
  const onSetup = useLocation().pathname === '/setup';
  useEffect(() => {
    if (banner && !onSetup) {
      console.log('[FDA] BootBannerRedirect navigating to /settings');
      navigate('/settings');
    }
  }, [banner, navigate, onSetup]);
  return null;
}
function DiagnosticsRoute(): JSX.Element {
  return useLocation().state?.settingsDiagnostics ? <SettingsPage diagnostics /> : <DebugPage />;
}
