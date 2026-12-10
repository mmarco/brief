/** The durable steps of the browser-session upgrade pass (add-browser-session-sources D9). A done step never runs again. */
import type { Db } from '../index';
import { stmt } from '../statements';

export function markUpgradeStep(db: Db, step: string, at: number): void {
  stmt(db, 'INSERT OR IGNORE INTO browser_upgrade_steps(step, done_at) VALUES (?, ?)').run(step, at);
}

export function upgradeStepDone(db: Db, step: string): boolean {
  return stmt(db, 'SELECT 1 FROM browser_upgrade_steps WHERE step = ?').get(step) !== undefined;
}
