/**
 * Microsoft sign-in configuration and main's one MicrosoftConnection (add-microsoft-outlook-mail). The client id is
 * config, not a secret (.env). Credentials go through safeStorage only; the plain cipher is for a dev fixture alone.
 */
import { safeStorage, shell } from 'electron';
import { createOutlookGraph } from '../../../connectors/outlook-mail/graph-client.js';
import { GraphStarWriter } from '../../../connectors/outlook-mail/graph-star-writer.js';
import type { MicrosoftAccount } from '../../../db/microsoft/microsoftAccounts.js';
import {
  microsoftUnavailableText,
  outlookFixtureMode,
  type OutlookFixtureMode,
} from '../../../shared/web/microsoft.js';
import { devFixtures, requireDevFixtures } from '../../devFixturePort.js';
import { resolveConfigValue } from '../../builtInConfig.js';
import { connectorStateDir, isDevBuild } from '../../env.js';
import { MicrosoftAuthError } from '../../microsoft/authPort.js';
import type { MicrosoftCipher } from '../../microsoft/credentialStore.js';
import { MicrosoftConnection, type MicrosoftConnectionDeps } from '../../microsoft/microsoftConnection.js';
import { createMsalAuth } from '../../microsoft/msalAuth.js';
import { countingFetch } from '../../qaRequestLog.js';
import { outlookStarTokenFailure } from '../../stars/outlookStars.js';

/** How long a sign-in waits for the browser before it gives up (the user can Cancel sooner). */
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;

export function outlookMailFixtureMode(): OutlookFixtureMode | null {
  return outlookFixtureMode(devFixtures()?.outlookMailMode());
}

export function microsoftClientId(): string | null {
  if (outlookMailFixtureMode()) return 'fixture-microsoft-client';
  // Brief's environment first, then the client a package build carries (self-contained-mac-install D2).
  return resolveConfigValue('BRIEF_MICROSOFT_CLIENT_ID');
}

/** Why Microsoft sign-in is unavailable in this build: a packaged one must be rebuilt with a client. */
export function microsoftNotConfigured(): string {
  return microsoftUnavailableText(!isDevBuild());
}

let instance: MicrosoftConnection | null = null;
let testDeps: MicrosoftConnectionDeps | null = null;

/** Test seam: the next `microsoftConnection()` is built over `deps` (null: the app's own). */
export function setMicrosoftConnectionForTests(deps: MicrosoftConnectionDeps | null): void {
  testDeps = deps;
  instance = null;
}

/** A dev fixture's cipher: no Keychain, so fixture and e2e runs never prompt. */
const plainCipher: MicrosoftCipher = {
  encrypt: async (text) => Buffer.from(text, 'utf8'),
  decrypt: async (data) => data.toString('utf8'),
};

/** Main's Graph fetch: the fixture's in a dev fixture run, else the real one, counted with BRIEF_QA_REQUEST_LOG. */
const graphFetch = (): typeof fetch =>
  outlookMailFixtureMode() ? requireDevFixtures().outlookGraphFetch() : countingFetch('outlook-mail');

function appDeps(): MicrosoftConnectionDeps {
  // A real sign-in's Graph reads are counted, like the worker's, in a dev launch with BRIEF_QA_REQUEST_LOG.
  return {
    stateDir: connectorStateDir,
    cipher: () =>
      outlookMailFixtureMode()
        ? plainCipher
        : safeStorage.isEncryptionAvailable()
          ? {
              encrypt: (text) => safeStorage.encryptStringAsync(text),
              decrypt: async (data) => (await safeStorage.decryptStringAsync(data)).result,
            }
          : null,
    auth: () => {
      if (outlookMailFixtureMode()) return requireDevFixtures().microsoftAuth();
      const clientId = microsoftClientId();
      if (!clientId) throw new MicrosoftAuthError('not_configured');
      return createMsalAuth(clientId, (url) => shell.openExternal(url), SIGN_IN_TIMEOUT_MS);
    },
    me: (accessToken, signal) =>
      createOutlookGraph({ accessToken, expiresAtMs: Date.now() + 600_000, signal, fetchImpl: graphFetch() }).me(),
    // Callers pass codes only (no token, cache, address or AADSTS text).
    log: (line) => console.log(line),
  };
}

/** Main's one Microsoft connection: one sign-in at a time, one credential per account (D136). */
export function microsoftConnection(): MicrosoftConnection {
  return (instance ??= new MicrosoftConnection(testDeps ?? appDeps()));
}

/**
 * The star writer for one Microsoft account (complete-uat-ws03-chat-threads-stars D7), built only for the user's Star,
 * Unstar or Retry: a star-write token of the account's own credential (Mail.ReadWrite, renewed once after a 401) and
 * main's Graph fetch, confined to one flag PATCH (graph-star-writer.ts). Throws when this build has no Microsoft client.
 */
export function buildOutlookStarWriter(account: MicrosoftAccount): GraphStarWriter {
  if (!microsoftClientId()) throw new Error('outlook-mail-not-configured');
  return new GraphStarWriter({
    accessToken: async (forceRefresh) =>
      (await microsoftConnection().starWriteAccessToken(account, forceRefresh ? { forceRefresh: true } : {}))
        .accessToken,
    fetchImpl: graphFetch(),
    tokenFailure: outlookStarTokenFailure,
  });
}
