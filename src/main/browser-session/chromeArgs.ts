/**
 * The command line of the one Brief-owned Chrome (add-browser-session-sources D1, D3, D4, D8). Hidden: a DevTools
 * endpoint on loopback and a random port, a DevTools pipe that ties Chrome to Brief's process, the Brief profile,
 * headless, and Chrome's background services off so the profile contacts only the provider. Visible (a sign-in): the same profile and services off, with no remote-debugging and no
 * automation switch, and the addresses of its tabs on the command line. Google refuses a sign-in in a Chrome that
 * listens for DevTools ("This browser or app may not be secure"), so Brief does not watch or drive a visible Chrome.
 */

/** The flags that turn off each background service. */
export const CHROME_OFF_FLAGS = {
  /** Update, variations and other background checks. */
  update: ['--disable-background-networking'],
  sync: ['--disable-sync'],
  /** Metrics are recorded locally only and never uploaded, and no crash report is sent. */
  metrics: ['--metrics-recording-only', '--disable-breakpad'],
  componentDownloads: ['--disable-component-update'],
} as const satisfies Record<string, readonly string[]>;

export type ChromeArgsInput = { profileDir: string; extraArgs?: readonly string[] } & (
  | { mode: 'hidden' }
  | {
      mode: 'visible';
      /** The addresses of the window's tabs, last on the command line. They also give a macOS Chrome its window. */
      urls: readonly string[];
      /** Tests only: a visible session with no window on the screen, on the first address. No DevTools endpoint. */
      headless?: boolean;
    }
);

export function chromeArgs(o: ChromeArgsInput): string[] {
  const common = [
    `--user-data-dir=${o.profileDir}`,
    ...Object.values(CHROME_OFF_FLAGS).flat(),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-default-apps',
    ...(o.extraArgs ?? []),
  ];
  if (o.mode === 'hidden')
    return [
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      // The lifetime pipe on fds 3 and 4 (`HIDDEN_SPAWN` in runtime.ts): Chrome quits when it closes.
      '--remote-debugging-pipe',
      '--headless=new',
      ...common,
    ];
  // Headless Chrome refuses more than 1 address on the command line ("Multiple targets are not supported").
  return o.headless ? ['--headless=new', ...common, ...o.urls.slice(0, 1)] : [...common, ...o.urls];
}
