/**
 * The Slack session in `.env`, for development only (add-slack-source, D116).
 * `SLACK_USER_TOKEN` and `SLACK_USER_COOKIE` (gitignored `.env`, loaded by
 * src/main/dotenv.ts; a plaintext dev convenience like the API keys) let a dev
 * build sign in with the developer's own browser session through the pasted
 * path, origin `pasted`. Only main reads them, and only when BOTH hold:
 *
 *   - the main bundle was compiled for development: `electron-vite dev`
 *     (`npm run dev`) or an explicit `electron-vite build --mode development`
 *     (the real-Slack QA spec's build). `electron.vite.config.ts` defines
 *     `import.meta.env.DEV` as a literal at build time, so `npm run build`
 *     (the packaged app's bundle) carries `false` and no launch environment
 *     can turn it on;
 *   - `isDevBuild()` holds at run time.
 *
 * `isDevBuild()` alone is not enough: it trusts BRIEF_DEV_PROJECT_DIR from the
 * launch environment, which anyone could set on a packaged Brief.app. The
 * renderer learns only whether a session is there.
 */
import { normalizeSlackSession } from '../../../shared/web/slack.js';
import { isDevBuild } from '../../env.js';

/** Whether this main bundle was compiled for development; false if the build left the flag unreplaced. */
export function compiledForDev(): boolean {
  try {
    return import.meta.env.DEV === true;
  } catch {
    return false;
  }
}

/** The `.env` session, normalized, or null: not a dev bundle and dev build, a value missing, or not the expected shape. */
export function slackEnvSession(
  env: NodeJS.ProcessEnv = process.env,
  devBuild: boolean = compiledForDev() && isDevBuild(),
): { token: string; cookie: string } | null {
  if (!devBuild) return null;
  const token = env.SLACK_USER_TOKEN,
    cookie = env.SLACK_USER_COOKIE;
  if (!token || !cookie) return null;
  return normalizeSlackSession(token, cookie);
}
