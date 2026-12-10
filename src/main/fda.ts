/**
 * Full Disk Access detection + boot-time evaluation + live polling.
 *
 *                ┌──────────────────────────────────────────┐
 *                │  User clicks Connect on FDA-gated row    │
 *                └──────────────┬───────────────────────────┘
 *                               ▼
 *                  FdaRequestModal in Settings
 *                  ┌──────────────────────────────────────┐
 *                  │  [Open System Settings] →             │
 *                  │  System Settings → Privacy → FDA      │
 *                  │  user toggles Brief on                 │
 *                  │  [Restart Brief] →                    │
 *                  │  fda_check_pending = true             │
 *                  │  app.relaunch() + app.quit()          │
 *                  └──────────────────────────────────────┘
 *                               ▼
 *                  Brief reboots; main calls evaluateBootFda():
 *                  ┌──────────────────────────────────────┐
 *                  │  1. probeFda() → granted | denied     │
 *                  │  2. update Preferences.permissions    │
 *                  │     .full_disk_access accordingly     │
 *                  │  3. clear fda_check_pending           │
 *                  │  4. return BootBanner state           │
 *                  └──────────────────────────────────────┘
 *                               ▼
 *                  Renderer reads bootBanner via IPC,
 *                  navigates to /settings, shows banner,
 *                  runs backfill for FDA-gated connectors.
 *
 * `[FDA]` log prefix on every state-relevant log line so dev-mode
 * troubleshooting is greppable: `npm run dev 2>&1 | grep '\[FDA\]'`
 */

import Database from 'better-sqlite3';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';

import { defaultChatDbPath } from '../connectors/imessage/permission.js';
import { readPrefs, updatePrefs } from './prefs-store.js';

/**
 * Outcome of probing the FDA-gated iMessage chat.db file. iMessage is the
 * only source that needs Full Disk Access: the Apple sources read iCloud
 * in the browser (add-browser-session-sources task 17.10).
 *
 *   granted  — file opened cleanly; FDA is effective right now.
 *   denied   — file exists but open() returned EACCES/EPERM.
 *              User has not granted FDA, OR macOS has a stale-grant
 *              cache (rare; remediation: toggle off + on in Settings).
 *   no-file  — the path doesn't exist on disk. Messages never used,
 *              or the user is on an unusual setup. Treat as denied for
 *              UI purposes — we can't read what isn't there.
 */
export type FdaProbeResult = 'granted' | 'denied' | 'no-file';

/**
 * Stateful one-shot signal from main → renderer about the result of a
 * boot-time FDA evaluation. Set when the user just relaunched after
 * granting (or attempting to grant) FDA. The renderer reads it on
 * mount and shows a banner; main clears it after the read so the
 * banner doesn't re-show on subsequent navigations.
 */
export type BootBanner = 'fda-granted' | 'fda-still-denied' | null;

/**
 * Try to open chat.db read-only. Most reliable signal — macOS
 * TCC daemon caching can make System Settings show "granted" while
 * the actual file open still EACCES'es. Trust the file, not the UI.
 */
export function probeFda(chatDbPath: string = defaultChatDbPath(homedir())): FdaProbeResult {
  console.log('[FDA] probe path=' + chatDbPath);
  if (!existsSync(chatDbPath)) {
    console.log('[FDA] probe result=no-file');
    return 'no-file';
  }
  try {
    const db = new Database(chatDbPath, { readonly: true, fileMustExist: true });
    db.close();
    console.log('[FDA] probe result=granted');
    return 'granted';
  } catch (err) {
    const msg = (err as Error).message ?? '';
    console.log('[FDA] probe result=denied error=' + msg.replace(/\n/g, ' '));
    return 'denied';
  }
}

/**
 * Boot-time FDA evaluator. Always runs (cheap) so prefs stay honest
 * about the current OS-level grant. Computes the bootBanner only when
 * the user explicitly asked us to check (fda_check_pending was set
 * before the relaunch).
 *
 * Returns:
 *   - 'fda-granted'       — user just granted, surface success
 *   - 'fda-still-denied'  — user clicked Restart but probe still denies
 *   - null                — silent boot (probe ran, prefs synced, no UI)
 */
export function evaluateBootFda(prefsPath: string, chatDbPath: string = defaultChatDbPath(homedir())): BootBanner {
  const prefs = readPrefs(prefsPath);
  const pending = prefs.fda_check_pending === true;
  console.log(
    '[FDA] boot eval: fda_check_pending=' + String(pending) + ' prior_state=' + prefs.permissions.full_disk_access,
  );

  const probe = probeFda(chatDbPath);

  // Map probe result → permission state. `no-file` collapses to denied
  // for UI purposes (nothing to read).
  const newState = probe === 'granted' ? 'granted' : 'denied';

  // Always sync prefs to reality. This catches the case where the user
  // revoked FDA in System Settings between Brief launches.
  if (newState !== prefs.permissions.full_disk_access) {
    console.log('[FDA] boot eval: state changed ' + prefs.permissions.full_disk_access + ' → ' + newState);
  }
  updatePrefs(prefsPath, {
    permissions: { full_disk_access: newState },
    fda_check_pending: false, // always clear after evaluating
  });

  if (!pending) {
    console.log('[FDA] boot eval: no pending check; banner=null');
    return null;
  }
  const banner: BootBanner = newState === 'granted' ? 'fda-granted' : 'fda-still-denied';
  console.log('[FDA] boot eval: banner=' + banner);
  return banner;
}

/**
 * Live polling watcher. Run while the user is in Settings looking at a
 * permission-denied state. Every intervalMs, runs the probe; if it
 * newly succeeds, fires onGrant exactly once and stops itself. Useful
 * when the user goes to System Settings, toggles FDA on, and comes
 * back to Brief without explicitly clicking Restart — we detect the
 * new grant passively and prompt them to relaunch.
 *
 * Returns a stop() handle so callers can cancel mid-poll (e.g., the
 * user navigated away from Settings).
 */
export function startFdaWatcher(opts: { chatDbPath?: string; intervalMs?: number; onGrant: () => void }): {
  stop: () => void;
} {
  const chatDbPath = opts.chatDbPath ?? defaultChatDbPath(homedir());
  const intervalMs = opts.intervalMs ?? 3000;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;

  console.log('[FDA] watcher start (interval=' + intervalMs + 'ms)');

  function tick(): void {
    if (stopped) return;
    const result = probeFda(chatDbPath);
    if (result === 'granted') {
      console.log('[FDA] watcher detected grant; firing onGrant + stopping');
      stopped = true;
      if (timer) clearTimeout(timer);
      opts.onGrant();
      return;
    }
    timer = setTimeout(tick, intervalMs);
  }
  // Fire-and-schedule pattern instead of setInterval so the probe is
  // serial — no overlapping calls if the file open is slow.
  timer = setTimeout(tick, intervalMs);

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      if (timer) clearTimeout(timer);
      console.log('[FDA] watcher stopped');
    },
  };
}
