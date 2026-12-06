/**
 * The window Brief shows while it compacts its database at launch
 * (reclaim-profile-storage, D5). It is loaded before any IPC handler exists
 * and without a preload, so it must never touch `brief()`: it is static
 * text. Main closes the window when the work ends; quitting meanwhile is safe.
 *
 * It renders without AppShell, which is what puts `brief-theme` (the scope
 * every design token lives under) on the document, so it carries the scope
 * and the resolved theme itself; both come from local storage and
 * `prefers-color-scheme`, never IPC.
 */
import { useResolvedTheme } from '../lib/appearance.js';

/** The hash route main loads in the updating window. App.tsx renders this page alone for it. */
export const UPDATING_ROUTE = '#/updating';

export function UpdatingPage(): JSX.Element {
  const theme = useResolvedTheme();
  return (
    <main className="brief-theme brief-updating" data-theme={theme} data-testid="updating" aria-live="polite">
      <h1>Updating your data…</h1>
      <p>Brief is tidying its database to give disk space back.</p>
      <p>This happens once and can take a few minutes. Brief will open when it is done.</p>
    </main>
  );
}
