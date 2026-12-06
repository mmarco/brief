/**
 * Brief's Google sign-ins and the Gmail helper paths (master increment 6;
 * add-multiple-google-accounts): the per-account credentials
 * (src/main/google/googleConnection.ts), the OAuth client from
 * .env, the safeStorage cipher, the dev-only fixture mode, the pinned gog
 * helper and its Brief-owned home. Gmail, Google Calendar and Google Contacts
 * all go through here; the in-process worker path and the worker's
 * refreshed-token callback use googleConnection() too.
 */
import { app, safeStorage, shell } from 'electron';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { GogGmailClient } from '../../../connectors/gmail/gog-client.js';
import { GogGmailWriter } from '../../../connectors/gmail/gog-writer.js';
import { GogStarWriter } from '../../../connectors/gmail/gog-star-writer.js';
import {
  DEFAULT_AUTH_TIMEOUT_MS,
  authorize as gmailAuthorize,
  credentialBasis,
  identityCipher,
  type GmailCredentials,
  type GmailTokens,
  type TokenCipher,
} from '../../../connectors/gmail/auth.js';
import { GoogleConnection } from '../../google/googleConnection.js';
import { verifyGoogleIdentity } from '../../google/googleIdentity.js';
import { GoogleCalendarClient } from '../../../connectors/google-calendar/api-client.js';
import { devFixtures, type GmailFakes } from '../../devFixturePort.js';
import { connectorStateDir, helperBinaryOverride, isDevBuild } from '../../env.js';
import { resolveConfigValue } from '../../builtInConfig.js';
import { gmailReadGate } from '../../../shared/node/gmailReadHold.js';

/**
 * Where the `gog` helper (gogcli) lives. Mirrors resolveImsgBinaryPath()'s
 * four precedence levels exactly:
 *   BRIEF_GOG_BINARY override (development build only) → fixture stub → packaged resources → dev tree.
 *
 * PATH lookup is intentionally NOT supported: a stray `brew install gogcli`
 * would have a different signing identity, so macOS would treat it as a
 * different app for TCC and Keychain purposes. Same rule as imsg.
 */
export function resolveGogBinaryPath(platform: NodeJS.Platform = process.platform): string {
  const override = helperBinaryOverride('BRIEF_GOG_BINARY');
  if (override) return override;
  if (gmailFixtureMode()) {
    return resolve(app.getAppPath(), 'seeds', 'gog-fixture', 'gog-stub.sh');
  }
  const executable = platform === 'win32' ? 'gog.exe' : 'gog';
  if (app.isPackaged) {
    // electron-builder extraResources copies resources/gog/ → the app's
    // Contents/Resources/gog/ verbatim (see electron-builder.yml).
    return join(process.resourcesPath, 'gog', executable);
  }
  return resolve(process.env.BRIEF_DEV_PROJECT_DIR ?? app.getAppPath(), 'resources', 'gog', executable);
}

/**
 * gogcli's config/data/state/cache root, forced to a Brief-owned directory.
 * The helper must never read or write the user's real ~/.config/gogcli — it
 * would be able to fall back onto another account's stored refresh token,
 * which is exactly the boundary Brief keeps by owning OAuth itself.
 *
 * Under BRIEF_GMAIL_FIXTURE it also holds the stub's knobs.sh, which carries
 * `GOG_STUB_ALLOW_WRITES=1`: the fixture stub refuses every `gmail drafts`
 * command without it (add-gmail-compose).
 */
export function gogHomeDir(): string {
  const d = join(app.getPath('userData'), 'gog-home');
  if (!existsSync(d)) mkdirSync(d, { recursive: true });
  if (gmailFixtureMode()) allowFixtureDraftWrites(d);
  return d;
}

const ALLOW_WRITES_KNOB = 'GOG_STUB_ALLOW_WRITES=1';

/** Adds the knob line to `<gogHome>/knobs.sh` once, keeping any knob already there. */
function allowFixtureDraftWrites(gogHome: string): void {
  const knobs = join(gogHome, 'knobs.sh');
  const current = existsSync(knobs) ? readFileSync(knobs, 'utf8') : '';
  if (current.split('\n').includes(ALLOW_WRITES_KNOB)) return;
  const sep = current === '' || current.endsWith('\n') ? '' : '\n';
  writeFileSync(knobs, `${current}${sep}${ALLOW_WRITES_KNOB}\n`);
}

import { gmailNotConfiguredText } from './status.js';
export { GMAIL_NO_SAFE_STORAGE, GMAIL_NOT_CONFIGURED } from './status.js';

/**
 * `BRIEF_GMAIL_FIXTURE`: '1' (instant fixture tokens) | 'oauth-no-compose' (as '1', the first consent without
 * `gmail.compose`) | 'oauth-no-star' (as '1', the first consent without `gmail.modify`) | 'oauth-pending' (sign-in
 * never completes) | unset.
 */
export function gmailFixtureMode(): string | undefined {
  // Dev/e2e only: a stray env var on a packaged install must never swap the
  // real API and the safeStorage cipher for the fixture + identity cipher.
  // Main installs the fixtures in a dev build only (src/main/devFixturePort.ts).
  return devFixtures()?.gmailMode();
}

export function gmailCredentials(): GmailCredentials | null {
  if (gmailFixtureMode()) return { clientId: 'fixture-client-id', clientSecret: 'fixture-client-secret' };
  // Brief's environment first, then the client a package build carries (self-contained-mac-install D2).
  const clientId = resolveConfigValue('BRIEF_GMAIL_OAUTH_CLIENT_ID');
  const clientSecret = resolveConfigValue('BRIEF_GMAIL_OAUTH_CLIENT_SECRET');
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret };
}

/** Why Google sign-in is unavailable: dev points at `.env`, a packaged build at rebuilding it. */
export function gmailNotConfigured(): string {
  return gmailNotConfiguredText(!isDevBuild());
}

/**
 * Electron safeStorage behind the TokenCipher port. Fixture/e2e runs use the
 * identity cipher so Playwright's stock Electron never touches the Keychain
 * (macOS keys the "Safe Storage" item on the binary's signature and prompts
 * when it changes). No plaintext fallback: unavailable → connect refuses.
 */
export function gmailCipher(): TokenCipher | null {
  if (gmailFixtureMode()) return identityCipher;
  if (!safeStorage.isEncryptionAvailable()) return null;
  return {
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (buf) => safeStorage.decryptString(buf),
  };
}

/** The Gmail fixture's fakes while BRIEF_GMAIL_FIXTURE is on, else null. */
function gmailFakes(): GmailFakes | null {
  const fixtures = devFixtures();
  return fixtures?.gmailMode() ? fixtures.gmail(gogHomeDir()) : null;
}

export function gmailFetch(): typeof fetch {
  return gmailFakes()?.fetchImpl ?? fetch;
}

export function gmailOauthTimeoutMs(): number {
  const raw = Number(process.env.BRIEF_GMAIL_OAUTH_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_AUTH_TIMEOUT_MS;
}

export function buildGmailClient(
  credentials: GmailCredentials,
  tokens: GmailTokens,
  signal: AbortSignal,
  /** The Google account whose credential a refresh is stored as; none for a sign-in check, which stores nothing. */
  key?: string,
  /**
   * D10: the Gmail source account a run reads for; its gog reads wait while compose holds it
   * (src/shared/node/gmailReadHold.ts). None for a sign-in check, which no composer can hold.
   */
  gmailAccountId?: string,
): GogGmailClient {
  const basis = credentialBasis(tokens);
  const fakes = gmailFakes();
  return new GogGmailClient({
    credentials,
    tokens,
    binaryPath: resolveGogBinaryPath(),
    gogHome: gogHomeDir(),
    // fetchImpl reaches only the OAuth token endpoint; gog owns every Gmail
    // API call. The access token is handed to gog through GOG_ACCESS_TOKEN in
    // the child's environment, never as an argv flag.
    fetchImpl: fakes?.fetchImpl ?? fetch,
    ...(fakes ? { spawnFn: fakes.spawnFn } : {}),
    ...(gmailAccountId === undefined ? {} : { beforeSpawn: gmailReadGate(gmailAccountId) }),
    signal,
    // Behind the refresh fence: a refresh that resolves after Cancel or
    // Disconnect, or after the credential was replaced, never reaches disk,
    // and lands only in `key`'s own credential. Account checks during
    // sign-in (no key) never store anything.
    onTokens: (t) => {
      if (key !== undefined) googleConnection().acceptRefresh({ key, current: !signal.aborted, basis, tokens: t });
    },
  });
}

/**
 * The write-only gog client for one Google account (add-gmail-compose D1),
 * built only for a user action: the same helper, Brief-owned home, dev fakes
 * and refresh fence as buildGmailClient, over `key`'s stored credential. A
 * refresh that resolves after Cancel or Disconnect, or after the credential
 * was replaced, is dropped. Throws `reconnect-needed` when the account holds
 * no credential (Disconnect or a revoked grant removed it).
 */
export function buildGmailWriter(key: string, signal: AbortSignal): GogGmailWriter {
  const credentials = gmailCredentials();
  if (!credentials) throw new Error(gmailNotConfigured());
  const tokens = googleConnection().load(key);
  if (!tokens) throw new Error('reconnect-needed');
  const basis = credentialBasis(tokens);
  const fakes = gmailFakes();
  return new GogGmailWriter({
    credentials,
    tokens,
    binaryPath: resolveGogBinaryPath(),
    gogHome: gogHomeDir(),
    fetchImpl: fakes?.fetchImpl ?? fetch,
    ...(fakes ? { spawnFn: fakes.spawnFn } : {}),
    signal,
    onTokens: (t) => {
      googleConnection().acceptRefresh({ key, current: !signal.aborted, basis, tokens: t });
    },
  });
}

/**
 * The star writer for one Google account (complete-uat-ws03-chat-threads-stars D7), built only for the user's Star,
 * Unstar or Retry: the same helper, Brief-owned home, dev fakes and refresh fence as buildGmailWriter, confined to
 * `gmail.messages.modify` with the STARRED label (gog-star-writer.ts). Throws `reconnect-needed` when the account
 * holds no credential.
 */
export function buildGmailStarWriter(key: string, signal: AbortSignal): GogStarWriter {
  const credentials = gmailCredentials();
  if (!credentials) throw new Error(gmailNotConfigured());
  const tokens = googleConnection().load(key);
  if (!tokens) throw new Error('reconnect-needed');
  const basis = credentialBasis(tokens);
  const fakes = gmailFakes();
  return new GogStarWriter({
    credentials,
    tokens,
    binaryPath: resolveGogBinaryPath(),
    gogHome: gogHomeDir(),
    fetchImpl: fakes?.fetchImpl ?? fetch,
    ...(fakes ? { spawnFn: fakes.spawnFn } : {}),
    signal,
    onTokens: (t) => {
      googleConnection().acceptRefresh({ key, current: !signal.aborted, basis, tokens: t });
    },
  });
}

let googleConnectionSingleton: GoogleConnection | null = null;

/**
 * Brief's Google sign-ins (src/main/google/googleConnection.ts), one credential per
 * Google account, each shared by that account's Gmail, Google Calendar and
 * Google Contacts. Under BRIEF_GMAIL_FIXTURE the fake sign-in grants the
 * Gmail scopes only: Google Calendar has no fixture (user decision), so it
 * never runs in a fixture profile.
 */
export function googleConnection(): GoogleConnection {
  googleConnectionSingleton ??= new GoogleConnection({
    stateDir: connectorStateDir,
    cipher: gmailCipher,
    consent: async ({ scopes, loginHint, prompt, signal }) => {
      const credentials = gmailCredentials();
      if (!credentials) throw new Error(gmailNotConfigured());
      const fixtures = devFixtures(),
        mode = fixtures?.gmailMode();
      if (fixtures && mode && mode !== 'oauth-pending') return fixtures.gmailTokens(loginHint);
      // Real consent, or the 'oauth-pending' fixture: same loopback flow. The
      // fixture never opens a browser, so only Cancel or the timeout ends it.
      if (!mode) console.log('[google] opening Google consent in the default browser');
      return gmailAuthorize({
        credentials,
        scopes,
        signal,
        timeoutMs: gmailOauthTimeoutMs(),
        openUrl: mode ? () => undefined : (url) => shell.openExternal(url),
        ...(loginHint ? { loginHint } : {}),
        ...(prompt ? { prompt } : {}),
      });
    },
    verify: {
      identity: async (tokens, signal) => {
        const credentials = gmailCredentials();
        if (!credentials) throw new Error(gmailNotConfigured());
        return verifyGoogleIdentity(tokens, credentials, signal);
      },
      gmail: async (tokens, signal) => {
        const credentials = gmailCredentials();
        if (!credentials) throw new Error(gmailNotConfigured());
        const client = buildGmailClient(credentials, tokens, signal);
        const profile = await client.getProfile();
        return { address: profile.emailAddress, tokens: client.currentTokens };
      },
      calendar: async (tokens, signal) => {
        const credentials = gmailCredentials();
        if (!credentials) throw new Error(gmailNotConfigured());
        const client = new GoogleCalendarClient({
          credentials,
          tokens,
          fetchImpl: fetch,
          signal,
          log: (l) => console.log(l),
        });
        const primary = await client.primaryCalendar();
        return { address: primary.id, tokens: client.currentTokens };
      },
    },
    fetchImpl: gmailFetch,
    log: (line) => console.log(line),
  });
  return googleConnectionSingleton;
}
