/**
 * Start defaults for a fresh or upgraded profile (simplify-ai-provider-settings D7, default-on-matching-at-upgrade).
 *
 * A profile is fresh when, at the start, it has neither a preferences file nor `brief.db`. A fresh profile starts with
 * both Slack history choices on. So does the first start after an upgrade from preferences version 23 or older (owner
 * decision 2026-12-12): Brief writes both choices on once and saves the preferences, so the next start reads version 24
 * and keeps the user's later choices. A missing preferences file next to an existing `brief.db` is not fresh: main
 * saves matching consent as off before matching can start, so a damaged profile with saved keys never starts background
 * sends by itself. An unreadable preferences file already reads as consent off (prefs-store.ts) and is left as it is.
 * Neither is an upgrade from a known version, so their history choices stay as stored.
 *
 * No SQL migration does this: a migration cannot tell a fresh profile from an upgraded one.
 */
import { existsSync } from 'node:fs';
import type { Db } from '../db/index.js';
import { setPriorityContextSettings } from '../db/inbox/priorities.js';
import { isUpgradeVersion, storedPrefsVersion, updatePrefs } from './prefs-store.js';

export interface ProfilePaths {
  prefsFile: string;
  dbFile: string;
}

/** True when neither file exists. Evaluate it before anything creates either file. */
export function isFreshProfile(paths: ProfilePaths): boolean {
  return !existsSync(paths.prefsFile) && !existsSync(paths.dbFile);
}

/**
 * Open the profile's database (which runs the migrations) and apply the start defaults once. Freshness and the stored
 * preferences version are read before `open` creates `brief.db` and before anything saves the preferences. The
 * preferences file is written last, so a start that ends before it repeats the defaults next time (fresh or upgraded),
 * or reads as "database without preferences", which is the safe side.
 */
export function openProfileDb(paths: ProfilePaths, open: (path: string) => Db): Db {
  const fresh = isFreshProfile(paths);
  const prefsMissing = !existsSync(paths.prefsFile);
  const upgraded = isUpgradeVersion(storedPrefsVersion(paths.prefsFile));
  const db = open(paths.dbFile);
  if (fresh || upgraded) {
    setPriorityContextSettings(db, { historyEnabled: true, includeSentReplies: true });
    // Saves the defaults (fresh) or the upgraded read (matching and consent on) as version 24, so the next start
    // finds a version 24 preferences file and does not repeat this.
    updatePrefs(paths.prefsFile, {});
  } else if (prefsMissing) {
    updatePrefs(paths.prefsFile, { llm: { priorityMatchingConsent: false } });
  }
  return db;
}
