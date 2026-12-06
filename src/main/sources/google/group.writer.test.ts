import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  identityCipher,
  loadAccountTokens,
  saveAccountTokens,
  type FetchImpl,
  type GmailTokens,
} from '../../../connectors/gmail/auth.js';
import type { GogRunResult, GogSpawnFn } from '../../../connectors/gmail/gog-process.js';
import { SENT_READ_FLAGS, WRITER_FLAGS } from '../../../connectors/gmail/gog-writer.js';
import { installDevFixtures, type DevFixtures } from '../../devFixturePort.js';

let userData = '';
vi.mock('electron', () => ({
  app: { getPath: () => userData, isPackaged: true, getAppPath: () => userData },
  safeStorage: {},
  shell: {},
}));

const { buildGmailClient, buildGmailWriter, googleConnection } = await import('./group.js');
const { GmailReadHeldError, holdGmailReads, releaseGmailReads } = await import('../../../shared/node/gmailReadHold.js');
const { connectorStateDir } = await import('../../env.js');

const ME = 'me@example.com';
const WORK = 'me@work.com';
const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose';
/** An access token already expired, so the writer's first call refreshes it. */
const expired = (refreshToken: string): GmailTokens => ({
  accessToken: `at-${refreshToken}`,
  refreshToken,
  expiresAtMs: 0,
  refreshTokenExpiresAtMs: null,
  scope: SCOPE,
});
const DRAFT_JSON = JSON.stringify({ id: 'd1', message: { id: 'm9', threadId: 't9' } });
const fields = { to: ['a@x.com'], cc: [], bcc: [], subject: 'S', body: 'Hello' };

interface SpawnCall {
  args: readonly string[];
  env: NodeJS.ProcessEnv;
}
let calls: SpawnCall[];
/** Runs while the fake token endpoint answers: a Disconnect landing mid-refresh. */
let duringRefresh: () => void;

const spawnFn: GogSpawnFn = (args, env) => {
  calls.push({ args, env });
  return Promise.resolve<GogRunResult>({ stdout: DRAFT_JSON, stderr: '', code: 0 });
};
const fetchImpl: FetchImpl = (() => {
  duringRefresh();
  return Promise.resolve(
    new Response(JSON.stringify({ access_token: 'ya29.refreshed', expires_in: 3600, token_type: 'Bearer' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );
}) as typeof fetch;

/** Gmail fixture mode with this file's fakes; the rest of the port is never called here. */
const fixtures = { gmailMode: () => '1', gmail: () => ({ fetchImpl, spawnFn }) } as unknown as DevFixtures;
const stored = (key: string): GmailTokens | null => loadAccountTokens(connectorStateDir(), identityCipher, key);

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'brief-gmail-writer-'));
  calls = [];
  duringRefresh = () => undefined;
  installDevFixtures(fixtures);
  saveAccountTokens(connectorStateDir(), identityCipher, ME, expired('r-me'));
  saveAccountTokens(connectorStateDir(), identityCipher, WORK, expired('r-work'));
});
afterEach(() => {
  installDevFixtures(null);
  rmSync(userData, { recursive: true, force: true });
});

describe('buildGmailWriter (add-gmail-compose)', () => {
  it('runs the writer flags in Brief’s gog home and stores a refresh only as the key’s credential', async () => {
    const writer = buildGmailWriter(ME, new AbortController().signal);
    await writer.updateDraft('d1', fields);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.args.slice(-WRITER_FLAGS.length)).toEqual(WRITER_FLAGS);
    expect(calls[0]?.env.GOG_ACCESS_TOKEN).toBe('ya29.refreshed');
    const home = join(userData, 'gog-home');
    expect(calls[0]?.env.GOG_HOME).toBe(home);
    // The fixture stub refuses drafts commands without this knob.
    expect(readFileSync(join(home, 'knobs.sh'), 'utf8')).toContain('GOG_STUB_ALLOW_WRITES=1');

    expect(stored(ME)?.accessToken).toBe('ya29.refreshed');
    expect(stored(ME)?.refreshToken).toBe('r-me');
    expect(stored(WORK)).toEqual(expired('r-work'));
  });

  it('drops a refresh that resolves after Disconnect removed the credential', async () => {
    const writer = buildGmailWriter(ME, new AbortController().signal);
    googleConnection().forget(ME);
    await writer.updateDraft('d1', fields);
    expect(googleConnection().exists(ME)).toBe(false);
    expect(stored(WORK)).toEqual(expired('r-work'));
  });

  it('drops a refresh that resolves after the operation was cancelled', async () => {
    const controller = new AbortController();
    const writer = buildGmailWriter(ME, controller.signal);
    duringRefresh = () => controller.abort();
    await expect(writer.updateDraft('d1', fields)).rejects.toThrow();
    expect(stored(ME)).toEqual(expired('r-me'));
  });

  it('refuses an account with no stored credential', () => {
    expect(() => buildGmailWriter('nobody@example.com', new AbortController().signal)).toThrow('reconnect-needed');
    expect(googleConnection().exists('nobody@example.com')).toBe(false);
  });
});

describe('buildGmailClient and the Gmail read hold (D10)', () => {
  const credentials = { clientId: 'c', clientSecret: 's' };

  it("a read for a held Gmail account is refused before any gog spawn; the account's writes go on", async () => {
    holdGmailReads('gmail-account', Date.now() + 60_000);
    try {
      const client = buildGmailClient(credentials, expired('r-me'), new AbortController().signal, ME, 'gmail-account');
      await expect(client.getProfile()).rejects.toBeInstanceOf(GmailReadHeldError);
      expect(calls).toHaveLength(0);
      // Writes are untouched by the hold.
      await buildGmailWriter(ME, new AbortController().signal).updateDraft('d1', fields);
      expect(calls).toHaveLength(1);
      releaseGmailReads('gmail-account');
      await client.getProfile().catch(() => undefined);
      expect(calls).toHaveLength(2);
    } finally {
      releaseGmailReads('gmail-account');
    }
  });

  // Value: protects=a send check confirms while a composer holds the account's acquisition (2026-12-04: "accepted" for 9+ minutes); fails_when=the sent read goes through gmailReadGate and throws GmailReadHeldError; why_new=no compose-owned read existed besides the draft read; seam=holdGmailReads + buildGmailWriter spawnFn
  it("the writer's sent read is not refused while compose holds the account's acquisition", async () => {
    holdGmailReads('gmail-account', Date.now() + 60_000);
    try {
      const client = buildGmailClient(credentials, expired('r-me'), new AbortController().signal, ME, 'gmail-account');
      await expect(client.getProfile()).rejects.toBeInstanceOf(GmailReadHeldError);
      expect(calls).toHaveLength(0);
      await buildGmailWriter(ME, new AbortController().signal).readSentMessage('m9');
      expect(calls).toHaveLength(1);
      expect(calls[0]?.args.slice(0, 5)).toEqual(['gmail', 'raw', 'm9', '--format', 'metadata']);
      expect(calls[0]?.args.slice(-SENT_READ_FLAGS.length)).toEqual(SENT_READ_FLAGS);
    } finally {
      releaseGmailReads('gmail-account');
    }
  });

  it('a client built without a Gmail account (a sign-in check) is never refused', async () => {
    holdGmailReads('gmail-account', Date.now() + 60_000);
    try {
      await buildGmailClient(credentials, expired('r-me'), new AbortController().signal)
        .getProfile()
        .catch(() => undefined);
      expect(calls).toHaveLength(1);
    } finally {
      releaseGmailReads('gmail-account');
    }
  });
});
