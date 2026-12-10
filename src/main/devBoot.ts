/**
 * The main process's first statements, as a side-effect module. index.ts
 * imports it FIRST, so under ESM order its body runs before every other
 * module of the main bundle evaluates: the dev launcher's `--brief-env` flags
 * and `.env` reach process.env before anything reads them. What still runs
 * earlier is only what the bundle imports ahead of index.js's own code: the
 * external packages (electron, better-sqlite3, …) and the shared chunks
 * rollup splits out because the workers use them too (out/main/chunks/).
 * Neither reads process.env at load, and env.ts keeps it that way by reading
 * every value when called. Keep this module free of imports beyond node:*,
 * ./dotenv.js, ./devLog.js and ./devSwitches.js, so nothing it pulls in can
 * read the environment early.
 *
 * Every development step below runs only in a bundle built with development
 * switches (./devSwitches.js). A bundle built without them, which is every
 * package, reads no `--brief-env` flag and no `.env`, keeps its working
 * directory, writes no development log, and first removes every
 * development-only name from its environment, so no later module and no
 * worker process can see one.
 *
 * It must stay inlined into out/main/index.js (only index.ts imports it): the
 * `.env` lookup below resolves the checkout root from this bundle's path.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir as bootHomedir } from 'node:os';
import { resolveDotenvFile } from './dotenv.js';
import { createDevLog, resolveDevLogFile, sanitizedBootArgs } from './devLog.js';
import { applyBootEnvironment, devSwitchesCompiled } from './devSwitches.js';

const devSwitches = devSwitchesCompiled();

// ─── Dev-launch bootstrap ─────────────────────────────────────────
// When launched via `/usr/bin/open` (scripts/dev-launch.cjs), env
// vars from the calling shell do NOT propagate, and the working
// directory is "/". The launcher forwards a curated env allowlist
// and the project dir via --brief-env=KEY=VALUE argv flags. Parse
// those BEFORE any module-scope code reads process.env or cwd.
//
// Stale fragments stay in argv after parsing — Electron tolerates
// unknown flags, and downstream `process.argv[1]` (the main bundle
// path) is unaffected because --brief-env args precede it after
// open(1) reorders argv: `open --args ARGS BUNDLE_EXEC`.
applyBootEnvironment({ compiled: devSwitches, argv: process.argv, env: process.env });
if (devSwitches && process.env.BRIEF_DEV_PROJECT_DIR) {
  try {
    process.chdir(process.env.BRIEF_DEV_PROJECT_DIR);
  } catch {
    // dir may have been deleted between launches; the rest of boot
    // tolerates a non-project cwd because .env + seed paths resolve
    // off import.meta.url / app.getAppPath().
  }
}

// ─── File-based logging in dev ────────────────────────────────────
// `open` launches the bundle under launchd; stdout/stderr have no
// terminal. Mirror console writes into ~/Library/Logs/Brief-Dev/
// so dev developers can `tail -f` the log instead of opening
// Console.app. Gate on BRIEF_DEV_PROJECT_DIR (set by the dev-launch
// wrapper) — `app.isPackaged` is TRUE for our ad-hoc-signed
// Brief-Dev.app because process.execPath isn't the stock Electron
// binary, so it can't be used as the dev/prod discriminator here.
// The file is rotated at 20 MB into main.1.log … main.5.log (src/main/devLog.ts).
if (devSwitches && process.env.BRIEF_DEV_PROJECT_DIR) {
  try {
    const profileEquals = process.argv.find((arg) => arg.startsWith('--user-data-dir='));
    const profileAt = process.argv.indexOf('--user-data-dir');
    const profile =
      profileEquals?.slice('--user-data-dir='.length) ?? (profileAt >= 0 ? process.argv[profileAt + 1] : undefined);
    const logFile = resolveDevLogFile({
      platform: process.platform,
      home: bootHomedir(),
      ...(profile ? { userDataDir: profile } : {}),
      ...(process.env.LOCALAPPDATA ? { localAppData: process.env.LOCALAPPDATA } : {}),
    });
    const logDir = dirname(logFile);
    if (!existsSync(logDir)) mkdirSync(logDir, { recursive: true });
    const log = createDevLog(logFile, { appendFileSync, statSync, renameSync, rmSync });
    const format = (level: string, args: unknown[]): string =>
      `${new Date().toISOString()} [${level}] ${args
        .map((a) =>
          typeof a === 'string'
            ? a
            : (() => {
                try {
                  return JSON.stringify(a);
                } catch {
                  return String(a);
                }
              })(),
        )
        .join(' ')}\n`;
    // Disk full, read-only or a failed rotation: the line reaches the console only.
    const write = (level: string, args: unknown[]): void => {
      log.write(format(level, args));
    };
    const origLog = console.log.bind(console);
    const origErr = console.error.bind(console);
    const origWarn = console.warn.bind(console);
    console.log = (...args: unknown[]): void => {
      write('LOG', args);
      origLog(...args);
    };
    console.error = (...args: unknown[]): void => {
      write('ERR', args);
      origErr(...args);
    };
    console.warn = (...args: unknown[]): void => {
      write('WARN', args);
      origWarn(...args);
    };
    const boot = format('LOG', [
      `[boot] pid=${process.pid} cwd=${process.cwd()} argv=${JSON.stringify(sanitizedBootArgs(process.argv))}`,
    ]);
    log.markSession(boot);
    log.write(boot);
    process.on('uncaughtException', (err: Error) => {
      write('ERR', [`uncaughtException: ${err.stack ?? err.message}`]);
    });
    process.on('unhandledRejection', (reason: unknown) => {
      write('ERR', [`unhandledRejection: ${String(reason)}`]);
    });
  } catch {
    // Best-effort. Never block startup on logging.
  }
}

// ─── TCC sanity check ─────────────────────────────────────────────
// Catches future regressions where someone reintroduces in-worktree
// builds (which would create a new TCC identity per worktree).
// Same dev/prod discriminator note as the log redirect above.
if (devSwitches && process.env.BRIEF_DEV_PROJECT_DIR && process.platform === 'darwin') {
  const expectedBase =
    process.env.BRIEF_DEV_APP_DIR || join(bootHomedir(), 'Library', 'Application Support', 'Brief-Dev');
  const execPath = process.execPath;
  if (!execPath.startsWith(expectedBase)) {
    console.warn(
      `[TCC] running from ${execPath} but expected under ${expectedBase}. ` +
        'macOS TCC grants are keyed on bundle path + ID; permissions will not persist. ' +
        'See CLAUDE.md core architectural rule #6.',
    );
  }
  if (process.execPath.includes('/.claude/worktrees/') || process.execPath.includes('/dist-dev/')) {
    console.error(
      `[TCC] FATAL: bundle is inside a worktree (${execPath}). ` +
        'macOS will key TCC grants on this worktree path and re-prompt on every rebuild. ' +
        'Rebuild without BRIEF_DEV_APP_DIR or unset it before npm run dev.',
    );
  }
}

// Load .env from the checkout root in dev so ANTHROPIC_API_KEY,
// model overrides, the Microsoft OAuth client, etc. flow into process.env
// without having to shell-export them. Shell vars take precedence
// (loadEnvFile only fills missing keys). A linked git worktree with
// no .env of its own uses the main checkout's; see src/main/dotenv.ts
// for why that is a fallback and never a merge. Silently no-op when
// neither exists. A bundle without development switches never looks for one:
// a package takes its configuration from Settings, its built-in OAuth clients
// and the production names in its environment.
if (devSwitches) {
  try {
    // import.meta.url points to the dev/prod main bundle; resolve
    // up to the checkout root where .env lives.
    const here = fileURLToPath(import.meta.url);
    const dotenv = resolveDotenvFile(resolve(here, '..', '..', '..'));
    if (dotenv) {
      // Node 20.6+ built-in. Avoid the dotenv dep.
      process.loadEnvFile(dotenv.path);
      if (dotenv.from === 'main-checkout') {
        console.log(`[env] no .env in this worktree; loaded the main checkout's ${dotenv.path}`);
      }
    }
  } catch {
    // Malformed .env or an unreadable file — fall back to whatever
    // the shell already gave us. Never crash startup.
  }
}
