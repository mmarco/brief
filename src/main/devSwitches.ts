/**
 * Whether this build has development switches, and what a build without them
 * does to its environment (gate-dev-switches-at-build-time, design decisions
 * 1 to 3).
 *
 * The build decides. electron.vite.config.ts defines __BRIEF_DEV_SWITCHES__ as
 * `true` only for `electron-vite dev` and for a build made with
 * BRIEF_BUILD_DEV_SWITCHES=1 (the Electron specs' preparation). Every other
 * build, the package build included, carries `false`, and no argument,
 * environment variable or executable name can turn it on afterwards.
 *
 * This module imports nothing, so src/main/devBoot.ts can use it before any
 * other code reads the environment.
 */

/** True only for the boolean `true`: an undefined or unreplaced value is off. */
export function devSwitchesFrom(defined: unknown): boolean {
  return defined === true;
}

/** Whether this bundle was built with development switches; false where the build defined nothing. */
export function devSwitchesCompiled(): boolean {
  return devSwitchesFrom(typeof __BRIEF_DEV_SWITCHES__ === 'undefined' ? undefined : __BRIEF_DEV_SWITCHES__);
}

/**
 * The `BRIEF_*` names a build without development switches keeps. The OAuth
 * client names are required by the mac-packaged-app spec; the others tune Ask
 * and classification and give a local attacker nothing new. A name that is not
 * here is removed at start, so a new development name is safe by default.
 */
export const PRODUCTION_ENV_NAMES: ReadonlySet<string> = new Set([
  'BRIEF_GMAIL_OAUTH_CLIENT_ID',
  'BRIEF_GMAIL_OAUTH_CLIENT_SECRET',
  'BRIEF_MICROSOFT_CLIENT_ID',
  'BRIEF_WORK_DOMAINS',
  'BRIEF_LLM_MODEL_T0',
  'BRIEF_LLM_MODEL_T1',
  'BRIEF_LLM_MODEL_LLMAPI',
  'BRIEF_LLM_EFFORT_LLMAPI',
  'BRIEF_LLM_MAX_OUTPUT',
  'BRIEF_LLM_LLAMACPP_URL',
]);

/** The helper fixtures' knobs, which their stub binaries read. */
const STUB_PREFIXES = ['WACLI_STUB_', 'SLACRAWL_STUB_', 'IMSG_STUB_'] as const;

/** Development names without the `BRIEF_` prefix: the `.env` Slack session and the renderer's dev server. */
const OTHER_DEVELOPMENT_NAMES: ReadonlySet<string> = new Set([
  'SLACK_USER_TOKEN',
  'SLACK_USER_COOKIE',
  'ELECTRON_RENDERER_URL',
]);

function isDevelopmentName(name: string): boolean {
  // Windows reads an environment name without regard to case, so compare in upper case.
  const upper = name.toUpperCase();
  if (upper.startsWith('BRIEF_')) return !PRODUCTION_ENV_NAMES.has(upper);
  return OTHER_DEVELOPMENT_NAMES.has(upper) || STUB_PREFIXES.some((prefix) => upper.startsWith(prefix));
}

/** Whether `env` still holds a development-only name. */
export function hasDevelopmentName(env: NodeJS.ProcessEnv): boolean {
  return Object.keys(env).some(isDevelopmentName);
}

/** Deletes every development-only name from `env`; the production names and all other names stay. */
export function removeDevelopmentNames(env: NodeJS.ProcessEnv): void {
  for (const name of Object.keys(env)) if (isDevelopmentName(name)) delete env[name];
}

const BRIEF_ENV_FLAG = '--brief-env=';

/**
 * The first step of main's start. With development switches, the dev
 * launcher's `--brief-env=KEY=VALUE` arguments fill names the environment does
 * not have (scripts/dev-launch.cjs: `open` passes no environment). Without
 * them, the arguments are not read and every development name is removed.
 */
export function applyBootEnvironment(input: {
  compiled: boolean;
  argv: readonly string[];
  env: NodeJS.ProcessEnv;
}): void {
  const { compiled, argv, env } = input;
  if (!compiled) {
    removeDevelopmentNames(env);
    return;
  }
  for (const arg of argv) {
    if (typeof arg !== 'string' || !arg.startsWith(BRIEF_ENV_FLAG)) continue;
    const eq = arg.indexOf('=', BRIEF_ENV_FLAG.length);
    if (eq <= 0) continue;
    const key = arg.slice(BRIEF_ENV_FLAG.length, eq);
    const value = arg.slice(eq + 1);
    if (key && env[key] === undefined) env[key] = value;
  }
}
