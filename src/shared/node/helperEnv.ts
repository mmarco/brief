/**
 * The environment Brief gives a helper it starts: the process basics and
 * nothing else, so no API key from the launching shell and no BRIEF_* name
 * reaches a helper that does not need one (gate-dev-switches-at-build-time,
 * design decision 6). A helper that needs more names them itself.
 */

/**
 * What any child needs to find programs, its home and temporary folders, and to encode text. An app that macOS
 * starts from Finder has no LANG or LC_* name; `__CF_USER_TEXT_ENCODING` is what CoreFoundation programs such as
 * osascript then use to encode what they print.
 */
const POSIX_KEYS = [
  'PATH',
  'HOME',
  'TMPDIR',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'USER',
  'LOGNAME',
  '__CF_USER_TEXT_ENCODING',
] as const;

/** What a Windows child also needs to start at all. Windows compares these names without regard to case. */
const WINDOWS_KEYS = [
  'SYSTEMROOT',
  'WINDIR',
  'PATHEXT',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'COMSPEC',
] as const;

export interface HelperEnvOptions {
  platform?: NodeJS.Platform;
  /** Names that start with one of these also pass, for example a fixture helper's `IMSG_STUB_` knobs. */
  passPrefixes?: readonly string[];
}

export function minimalHelperEnv(env: NodeJS.ProcessEnv, options: HelperEnvOptions = {}): NodeJS.ProcessEnv {
  const windows = (options.platform ?? process.platform) === 'win32';
  const keep = new Set<string>(windows ? [...POSIX_KEYS, ...WINDOWS_KEYS] : POSIX_KEYS);
  const prefixes = options.passPrefixes ?? [];
  const out: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue;
    const key = windows ? name.toUpperCase() : name;
    if (keep.has(key) || prefixes.some((prefix) => name.startsWith(prefix))) out[name] = value;
  }
  return out;
}
