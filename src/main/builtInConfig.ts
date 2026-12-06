/**
 * The OAuth clients a package build carries (self-contained-mac-install D2).
 * `npm run package:mac` builds with BRIEF_PACKAGE_OAUTH=1, and
 * electron.vite.config.ts then defines __BRIEF_BUILT_IN_OAUTH__ from the
 * builder's `.env`; every other build (`npm run build`, dev, e2e) defines it
 * as null, so they carry none. These are public client identifiers, never a
 * user token or API key. Brief's environment, when it has a value, still wins.
 */

export interface BuiltInOAuth {
  googleClientId: string | null;
  googleClientSecret: string | null;
  microsoftClientId: string | null;
}

export type BuiltInConfigName =
  'BRIEF_GMAIL_OAUTH_CLIENT_ID' | 'BRIEF_GMAIL_OAUTH_CLIENT_SECRET' | 'BRIEF_MICROSOFT_CLIENT_ID';

const NONE: BuiltInOAuth = { googleClientId: null, googleClientSecret: null, microsoftClientId: null };

const FIELD: Record<BuiltInConfigName, keyof BuiltInOAuth> = {
  BRIEF_GMAIL_OAUTH_CLIENT_ID: 'googleClientId',
  BRIEF_GMAIL_OAUTH_CLIENT_SECRET: 'googleClientSecret',
  BRIEF_MICROSOFT_CLIENT_ID: 'microsoftClientId',
};

export function builtInOAuth(): BuiltInOAuth {
  // Vitest has no define, so the identifier is guarded rather than assumed.
  const defined = typeof __BRIEF_BUILT_IN_OAUTH__ === 'undefined' ? null : __BRIEF_BUILT_IN_OAUTH__;
  return defined ?? NONE;
}

/** The trimmed environment value, else the built-in one, else null; a blank value counts as none. */
export function resolveConfigValue(
  name: BuiltInConfigName,
  from: { env: NodeJS.ProcessEnv; builtIn: BuiltInOAuth } = { env: process.env, builtIn: builtInOAuth() },
): string | null {
  return from.env[name]?.trim() || from.builtIn[FIELD[name]]?.trim() || null;
}
