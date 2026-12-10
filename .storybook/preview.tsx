import type { Preview } from '@storybook/react-vite';
import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider, useRouteError } from 'react-router-dom';
import { TooltipProvider } from '../src/renderer/src/components/ui/tooltip';
import { createPreviewBridge } from '../src/renderer/preview/bridge';
import { previewHandlers } from '../src/renderer/preview/handlers';
import { screenHandlers } from '../src/renderer/preview/data/screenExamples';
import { setAppearance } from '../src/renderer/src/lib/appearance';
import { ChatStateProvider } from '../src/renderer/src/lib/chatState';
import { NavigationHistoryProvider } from '../src/renderer/src/lib/navigationHistoryContext';
import { BootBannerProvider } from '../src/renderer/src/lib/bootBanner';
import '../src/renderer/src/styles/fonts.css';
import '../src/renderer/src/styles/tokens.css';
import '../src/renderer/src/styles.css';
import '../src/renderer/src/styles/shell.css';
import '../src/renderer/src/styles/surfaces.css';
import '../src/renderer/src/styles/search.css';
import '../src/renderer/src/styles/content.css';
import '../src/renderer/src/styles/tailwind.css';
import '../src/renderer/src/styles/markdown.css';
import '../src/renderer/src/styles/chat.css';
// The Settings components (Import Entry, app rows) take their layout from the Settings page styles.
import '../src/renderer/src/styles/settings.css';

window.brief = createPreviewBridge(previewHandlers).api;
const Content = createContext<ReactNode>(null);
function StoryRouteError() {
  const error = useRouteError();
  return (
    <p role="alert" data-testid="story-route-error">
      {error instanceof Error ? error.message : String(error)}
    </p>
  );
}

function StoryRoute() {
  return useContext(Content);
}

function StoryRouter({ path, theme, children }: { path: string; theme: 'light' | 'dark'; children: ReactNode }) {
  useLayoutEffect(() => {
    setAppearance(theme);
    document.body.classList.add('brief-theme');
    document.body.dataset.theme = theme;
    return () => {
      document.body.classList.remove('brief-theme');
      delete document.body.dataset.theme;
    };
  }, [theme]);
  const [router] = useState(() =>
    createMemoryRouter([{ path: '*', element: <StoryRoute />, errorElement: <StoryRouteError /> }], {
      initialEntries: [path],
    }),
  );
  useEffect(() => () => router.dispose(), [router]);
  return (
    <Content.Provider value={children}>
      <RouterProvider router={router} />
    </Content.Provider>
  );
}

const preview: Preview = {
  globalTypes: {
    appearance: {
      description: 'Brief appearance',
      toolbar: { icon: 'paintbrush', items: ['light', 'dark'], dynamicTitle: true },
    },
  },
  initialGlobals: { appearance: 'light' },
  parameters: { layout: 'fullscreen' },
  beforeEach({ parameters }) {
    window.brief = createPreviewBridge(
      { ...previewHandlers, ...screenHandlers, ...parameters.briefHandlers },
      { platform: parameters.platform ?? 'darwin' },
    ).api;
    const preferences = Object.entries(localStorage).filter(([key]) => key.startsWith('brief.'));
    return () => {
      for (const key of Object.keys(localStorage)) if (key.startsWith('brief.')) localStorage.removeItem(key);
      for (const [key, value] of preferences) localStorage.setItem(key, value);
    };
  },
  decorators: [
    (Story, context) => {
      const theme = context.globals.appearance === 'dark' ? 'dark' : 'light';
      const screen = context.title.startsWith('Screens/') && context.parameters.briefRoute !== undefined;
      return (
        <div
          className="brief-theme"
          data-theme={theme}
          style={{
            minHeight: '100vh',
            padding: screen ? 0 : 16,
            color: 'var(--brief-ink)',
            background: 'var(--brief-paper)',
          }}
        >
          <StoryRouter key={context.id} theme={theme} path={context.parameters.briefRoute ?? '/'}>
            {screen ? (
              <Story />
            ) : (
              <BootBannerProvider>
                <NavigationHistoryProvider>
                  <ChatStateProvider>
                    <TooltipProvider>
                      <Story />
                    </TooltipProvider>
                  </ChatStateProvider>
                </NavigationHistoryProvider>
              </BootBannerProvider>
            )}
          </StoryRouter>
        </div>
      );
    },
  ],
};
export default preview;
