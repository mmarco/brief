/**
 * The one renderer error boundary (refactoring-roadmap-2026-10, M2). App.tsx
 * wraps the whole shell in it, so a component that throws while rendering
 * shows a failure page with Reload instead of an empty window.
 *
 * It may replace AppShell itself, which is what puts `brief-theme` (the scope
 * every design token lives under) on the document, so the failure page
 * carries the scope and the resolved theme itself, as the updating window
 * does, and reuses that window's full-page treatment (`brief-updating`), the
 * 3px Error rule of a failure (`settings-failure`) and the owned Button. It
 * reads nothing over IPC: the bridge may be what failed.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useResolvedTheme } from '../lib/appearance.js';
import { Button } from './ui/button.js';

interface ErrorBoundaryProps {
  children: ReactNode;
  /** What Reload does after the boundary resets: by default the window reloads on the home route, Priorities. */
  reload?: (() => void) | undefined;
}

interface ErrorBoundaryState {
  failed: boolean;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { failed: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { failed: true };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    // The renderer's own console only; nothing here reaches main.log.
    console.error('[renderer] a view failed to render', error, info.componentStack);
  }

  private readonly onReload = (): void => {
    this.setState({ failed: false });
    (this.props.reload ?? reloadOnHome)();
  };

  render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return <FailedView onReload={this.onReload} />;
  }
}

/**
 * Reload opens the home route, Priorities, rather than the page that failed: the boundary replaces
 * the sidebar too, so a page that fails every time would otherwise bring the
 * failure back on each Reload with no way out. Back still returns to it.
 */
export function reloadOnHome(location: Pick<Location, 'hash' | 'reload'> = window.location): void {
  location.hash = '#/';
  location.reload();
}

function FailedView({ onReload }: { onReload: () => void }): JSX.Element {
  const theme = useResolvedTheme();
  return (
    <main className="brief-theme brief-updating" data-theme={theme} data-testid="error-boundary">
      <h1>Brief could not show this page</h1>
      <div role="alert" className="settings-failure">
        Part of this page failed while it was drawn.
      </div>
      <p>Reload opens Brief again on Priorities. Your sources and saved chats are not affected.</p>
      <Button type="button" onClick={onReload}>
        Reload
      </Button>
    </main>
  );
}
