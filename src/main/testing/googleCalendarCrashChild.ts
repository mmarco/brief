/**
 * Test-only OS process for the Google Calendar crash tests (task 5.7): the
 * production driver and repository, a real GoogleCalendarClient, and the
 * test-only fake Calendar API. Blocks at a barrier until the parent kills it,
 * or, for the disable race, until the parent has disabled the account.
 */
import Database from 'better-sqlite3';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runGoogleCalendarSource } from '../googleCalendarSourceDriver';
import { GoogleCalendarClient } from '../../connectors/google-calendar/api-client';
import { crashCalendarApi, CRASH_T0 } from './googleCalendarCrashFixture';

const [dir, accountJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const api = crashCalendarApi();
const client = new GoogleCalendarClient({
  credentials: { clientId: 'c', clientSecret: 's' },
  fetchImpl: api.fetchImpl,
  now: () => CRASH_T0,
  tokens: { accessToken: 'a', refreshToken: 'r', expiresAtMs: 9e15, refreshTokenExpiresAtMs: null, scope: '' },
});
const block = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise(() => undefined);
};
const waitForParent = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  while (!existsSync(join(dir, 'go'))) await new Promise((r) => setTimeout(r, 10));
};
const timer = setInterval(() => undefined, 1000);
let pages = 0;
try {
  await runGoogleCalendarSource(db, client, JSON.parse(accountJson), {
    workDomains: [],
    signal: new AbortController().signal,
    now: () => CRASH_T0,
    beforeAccept: async (e) => {
      if (barrier === 'before-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
    afterAccept: async (e) => {
      if (e.type !== 'batch' || !e.mutations.length) return;
      pages++;
      if (barrier === 'after-commit') await block();
      if (barrier === 'disable-race' && pages === 1) await waitForParent();
    },
  });
  writeFileSync(join(dir, 'result'), 'completed');
} catch (err) {
  writeFileSync(join(dir, 'result'), (err as Error).message);
} finally {
  clearInterval(timer);
  db.close();
}
