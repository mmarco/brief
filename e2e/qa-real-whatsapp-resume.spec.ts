/**
 * Resume the owned WhatsApp real-source observation after its human checkpoint timed out.
 * The original profile must still be linked and must not be the user's normal Brief profile.
 *
 * BRIEF_WHATSAPP_QA_RESUME=1 \
 * BRIEF_WHATSAPP_QA_RESUME_PROFILE=/private/var/folders/.../T/brief-whatsapp-qa-... \
 * BRIEF_SOURCE_OBSERVATION_DIR=/private/var/folders/.../T/brief-whatsapp-resume-markers \
 * npx playwright test e2e/qa-real-whatsapp-resume.spec.ts --workers=1
 *
 * Once restored.ready appears, the person unmutes the same chat and unstars the
 * same message on their phone, then creates the restored marker. Failure retains
 * the private profile and baseline for another attempt; success disconnects with
 * Delete and removes both owned temporary directories.
 */
import { expect, test, _electron as electron, type ElectronApplication } from '@playwright/test';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import Database from 'better-sqlite3';

interface Baseline {
  profile: string;
  accountId: string;
  chatKeys: string[];
  muteHash: string;
  starHash: string;
  lastSuccessAt: number;
  starAcquiredAt: number;
}

interface Snapshot {
  muteHash: string;
  starHash: string;
  lastSuccessAt: number;
  starAcquiredAt: number;
}

const ENABLED = process.env.BRIEF_WHATSAPP_QA_RESUME === '1';
const EXPECTED = { messages: 3625, chats: 51, stars: 27, lastSuccessAt: 1791943660531, starAcquiredAt: 1791943660528 };

function ownedDirectory(value: string, prefix: string): string {
  if (lstatSync(value).isSymbolicLink()) throw new Error('WhatsApp resume requires a real temporary directory');
  const path = realpathSync(value);
  if (dirname(path) !== realpathSync(tmpdir()) || !new RegExp(`^${prefix}[A-Za-z0-9]+$`).test(basename(path)))
    throw new Error('WhatsApp resume requires its owned temporary directory');
  if ((statSync(path).mode & 0o077) !== 0) throw new Error('WhatsApp resume directory is not private');
  return path;
}

function hashRows(rows: Iterable<readonly unknown[]>): string {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(JSON.stringify(row)).update('\n');
  return hash.digest('hex');
}

function snapshot(file: string, accountId: string, chatKeys: readonly string[]): Snapshot {
  const db = new Database(file, { readonly: true });
  try {
    const keys = JSON.stringify(chatKeys);
    const mutes = db
      .prepare(
        `SELECT chat_jid,mute_state,mute_until FROM whatsapp_chats
         WHERE account_id=? AND chat_jid IN (SELECT value FROM json_each(?)) ORDER BY chat_jid`,
      )
      .all(accountId, keys) as Array<{ chat_jid: string; mute_state: string | null; mute_until: number | null }>;
    if (mutes.length !== chatKeys.length) throw new Error('An observed WhatsApp chat disappeared');
    const stars = db
      .prepare(
        `SELECT chat_jid,msg_id FROM whatsapp_starred_messages
         WHERE account_id=? AND chat_jid IN (SELECT value FROM json_each(?)) ORDER BY chat_jid,msg_id`,
      )
      .all(accountId, keys) as Array<{ chat_jid: string; msg_id: string }>;
    const starState = db.prepare('SELECT acquired_at FROM whatsapp_starred_state WHERE account_id=?').get(accountId) as
      { acquired_at: number } | undefined;
    if (!starState) throw new Error('WhatsApp exact-star acquisition is incomplete');
    const sync = db.prepare('SELECT last_success_at FROM source_sync_schedule WHERE account_id=?').get(accountId) as
      { last_success_at: number | null } | undefined;
    if (!sync) throw new Error('WhatsApp source schedule is missing');
    return {
      muteHash: hashRows(mutes.map((row) => [row.chat_jid, row.mute_state, row.mute_until])),
      starHash: hashRows(stars.map((row) => [row.chat_jid, row.msg_id])),
      lastSuccessAt: sync.last_success_at ?? 0,
      starAcquiredAt: starState.acquired_at,
    };
  } finally {
    db.close();
  }
}

test.describe('WhatsApp retained real-source observation', () => {
  test.skip(!ENABLED, 'Opt-in retained WhatsApp QA only');
  test.skip(process.platform !== 'darwin', 'macOS only');

  test('acquires changed and restored native preferences before deleting the owned link', async () => {
    test.setTimeout(90 * 60_000);
    const requestedProfile = process.env.BRIEF_WHATSAPP_QA_RESUME_PROFILE;
    const requestedMarkers = process.env.BRIEF_SOURCE_OBSERVATION_DIR;
    if (!requestedProfile || !requestedMarkers)
      throw new Error('Retained profile and observation directory are required');
    const profile = ownedDirectory(requestedProfile, 'brief-whatsapp-qa-');
    const sentinel = join(profile, '.brief-attention-qa-owned');
    const sentinelEntry = lstatSync(sentinel);
    if (
      !sentinelEntry.isFile() ||
      sentinelEntry.isSymbolicLink() ||
      readFileSync(sentinel, 'utf8') !== 'improve-attention-rules\n'
    )
      throw new Error('Retained WhatsApp profile ownership sentinel is invalid');
    mkdirSync(requestedMarkers, { recursive: true, mode: 0o700 });
    const markers = ownedDirectory(requestedMarkers, 'brief-whatsapp-resume-');
    const baselineFile = join(markers, 'baseline.json');
    const databaseFile = join(profile, 'brief.db');
    if (!existsSync(databaseFile)) throw new Error('The retained WhatsApp profile is missing');
    if (existsSync(join(markers, 'restored'))) throw new Error('A stale restored marker is present');
    const profileArgs = [profile, profile.replace(/^\/private(?=\/var\/)/, '')].map(
      (path) => `--user-data-dir=${path}`,
    );
    const active = execFileSync('ps', ['-axo', 'command='], { encoding: 'utf8' })
      .split('\n')
      .some((command) => command.split(/\s+/).some((arg) => profileArgs.includes(arg)));
    if (active) throw new Error('Retained WhatsApp profile must be closed before baseline capture');
    for (const file of [databaseFile, `${databaseFile}-wal`, `${databaseFile}-shm`]) {
      if (!existsSync(file)) continue;
      const entry = lstatSync(file);
      if (!entry.isFile() || entry.isSymbolicLink() || dirname(realpathSync(file)) !== profile)
        throw new Error('Retained WhatsApp database files must be regular owned-profile files');
    }
    if (existsSync(baselineFile)) {
      const entry = lstatSync(baselineFile);
      if (!entry.isFile() || entry.isSymbolicLink() || (entry.mode & 0o077) !== 0)
        throw new Error('Saved WhatsApp baseline must be a private regular file');
    }

    const db = new Database(databaseFile, { readonly: true });
    let accountId: string;
    let chatKeys: string[];
    let counts: { messages: number; chats: number; stars: number };
    try {
      const accounts = db.prepare("SELECT id FROM source_accounts WHERE source='whatsapp'").all() as Array<{
        id: string;
      }>;
      if (accounts.length !== 1) throw new Error('Expected exactly one retained WhatsApp account');
      accountId = accounts[0]!.id;
      chatKeys = (
        db.prepare('SELECT chat_jid FROM whatsapp_chats WHERE account_id=? ORDER BY chat_jid').all(accountId) as Array<{
          chat_jid: string;
        }>
      ).map((row) => row.chat_jid);
      const count = (table: 'whatsapp_messages' | 'whatsapp_starred_messages'): number =>
        (db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE account_id=?`).get(accountId) as { n: number }).n;
      counts = {
        messages: count('whatsapp_messages'),
        chats: chatKeys.length,
        stars: count('whatsapp_starred_messages'),
      };
    } finally {
      db.close();
    }

    let baseline: Baseline;
    if (existsSync(baselineFile)) {
      baseline = JSON.parse(readFileSync(baselineFile, 'utf8')) as Baseline;
      if (
        baseline.profile !== profile ||
        baseline.accountId !== accountId ||
        baseline.chatKeys.length !== EXPECTED.chats ||
        baseline.chatKeys.some((key, index) => key !== chatKeys[index])
      )
        throw new Error('Saved WhatsApp baseline does not match this retained profile');
    } else {
      expect(counts, 'the retained profile is still at its original pre-change acquisition').toEqual({
        messages: EXPECTED.messages,
        chats: EXPECTED.chats,
        stars: EXPECTED.stars,
      });
      const before = snapshot(databaseFile, accountId, chatKeys);
      expect(before.lastSuccessAt).toBe(EXPECTED.lastSuccessAt);
      expect(before.starAcquiredAt).toBe(EXPECTED.starAcquiredAt);
      baseline = { profile, accountId, chatKeys, ...before };
      // The keyset contains private chat IDs. Keep it only under the owned 0700 directory, never in logs.
      writeFileSync(baselineFile, JSON.stringify(baseline), { flag: 'wx', mode: 0o600 });
    }
    console.log('[qa-whatsapp-resume] original baseline secured before launch');

    let app: ElectronApplication | undefined;
    let cleaned = false;
    try {
      app = await electron.launch({
        args: ['.', `--user-data-dir=${profile}`],
        timeout: 60_000,
        env: { ...process.env, BRIEF_NOTESTORE_PATH: join(profile, 'absent') },
      });
      const page = await app.firstWindow();
      await page.waitForFunction(() => !!window.brief);
      await expect
        .poll(
          () => {
            const current = snapshot(databaseFile, accountId, baseline.chatKeys);
            return (
              current.lastSuccessAt > baseline.lastSuccessAt &&
              current.muteHash !== baseline.muteHash &&
              current.starHash !== baseline.starHash
            );
          },
          { timeout: 20 * 60_000, intervals: [5_000] },
        )
        .toBe(true);
      const changed = snapshot(databaseFile, accountId, baseline.chatKeys);
      console.log('[qa-whatsapp-resume] changed native mute and exact star acquired');

      const restoredReady = join(markers, 'restored.ready');
      writeFileSync(restoredReady, 'ready\n', { mode: 0o600 });
      console.log('[qa-whatsapp-resume] restored.ready; waiting for the person to unmute and unstar');
      await expect
        .poll(() => existsSync(join(markers, 'restored')), { timeout: 45 * 60_000, intervals: [1_000] })
        .toBe(true);
      await expect
        .poll(
          () => {
            const current = snapshot(databaseFile, accountId, baseline.chatKeys);
            return (
              current.lastSuccessAt > changed.lastSuccessAt &&
              current.muteHash === baseline.muteHash &&
              current.starHash === baseline.starHash
            );
          },
          { timeout: 20 * 60_000, intervals: [5_000] },
        )
        .toBe(true);
      console.log('[qa-whatsapp-resume] restored native facts match the original baseline');

      await page.evaluate(
        (id) => window.brief.disconnectConnector('whatsapp', { retention: 'delete', accountId: id }),
        accountId,
      );
      await expect
        .poll(
          () => {
            const check = new Database(databaseFile, { readonly: true });
            try {
              return (check.prepare('SELECT COUNT(*) AS n FROM whatsapp_messages').get() as { n: number }).n;
            } finally {
              check.close();
            }
          },
          { timeout: 5 * 60_000, intervals: [5_000] },
        )
        .toBe(0);
      const storesPath = join(profile, 'whatsapp', 'stores');
      expect(existsSync(storesPath) ? readdirSync(storesPath) : []).toEqual([]);
      const statuses = await page.evaluate(() => window.brief.listConnectorStatus());
      const unlinkConfirmed = !statuses
        .find((entry) => entry.id === 'whatsapp')
        ?.accounts?.some((entry) => entry.message);
      console.log(
        '[qa-whatsapp-resume] result',
        JSON.stringify({
          changedAcquired: true,
          restoredToOriginal: true,
          messagesDeleted: true,
          unlinkConfirmed,
        }),
      );
      expect(unlinkConfirmed, 'the owned linked device logged out during Delete').toBe(true);
      cleaned = true;
    } finally {
      await app?.close();
      if (cleaned) {
        rmSync(profile, { recursive: true, force: true });
        rmSync(markers, { recursive: true, force: true });
      } else {
        console.log('[qa-whatsapp-resume] incomplete; owned profile and private baseline retained for retry');
      }
    }
  });
});
