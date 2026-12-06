#!/usr/bin/env node
/* eslint-disable */
//
// dev-launch.cjs — launch the Brief-Dev.app bundle via /usr/bin/open so
// macOS TCC attributes privacy prompts to the bundle (dev.briefapp.local)
// instead of the responsible-process ancestor (Terminal.app).
//
// Why this exists:
//   electron-vite spawns the electron binary directly as a child of node,
//   which is a child of the user's shell, which is a child of Terminal.
//   macOS walks that ancestry to find the "responsible process" for any
//   TCC prompt the bundle issues. The grant lands on Terminal, not
//   Brief-Dev. The bundle never appears in System Settings → Contacts.
//
//   `/usr/bin/open -n -a <bundle>` hands the launch to LaunchServices,
//   which spawns the app as a session-level child of launchd. The
//   responsible process is now the bundle itself, so grants land on
//   dev.briefapp.local where they belong.
//
// How it's invoked:
//   `package.json` `dev` script sets ELECTRON_EXEC_PATH=<this file>.
//   electron-vite reads ELECTRON_EXEC_PATH and spawns it as if it were
//   the electron binary, forwarding args (the project folder, so Electron
//   names the app "brief" from package.json and opens its profile, and any
//   electron flags).
//
// Env propagation:
//   `open` does NOT propagate the calling shell's env to the launched
//   app. We forward a curated allowlist via `--brief-env=KEY=VALUE`
//   args; main process parses those before anything else runs.
//
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

const base = process.env.BRIEF_DEV_APP_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Brief-Dev');
const bundle = path.join(base, 'Brief-Dev.app');

if (!fs.existsSync(bundle)) {
  console.error(`[dev-launch] Brief-Dev.app not found at ${bundle}`);
  console.error('[dev-launch] Run `npm run build:dev-app` first.');
  process.exit(1);
}

// Env vars the bundle needs in dev. ELECTRON_RENDERER_URL is the Vite
// HMR URL — without it the renderer falls back to disk and you lose
// hot reload. The rest are user-controlled feature flags.
const FORWARD = [
  'ELECTRON_RENDERER_URL',
  'NODE_ENV',
  'BRIEF_IMESSAGE_FIXTURE',
  'BRIEF_CONTACTS_FIXTURE',
  'BRIEF_APPLE_MAIL_FIXTURE',
  // Owned temporary-profile authorization for the development-only native Mail QA gate.
  'BRIEF_APPLE_MAIL_COMPOSE_QA_MANIFEST',
  'BRIEF_APPLE_NOTES_FIXTURE',
  // add-obsidian-source: `1` connects seeds/obsidian-fixture/vault; an absolute path names a copy.
  'BRIEF_OBSIDIAN_FIXTURE',
  'BRIEF_SLACK_WEB_AUTH_FIXTURE',
  'BRIEF_APPLE_MAIL_INDEX_PATH',
  'BRIEF_GMAIL_FIXTURE',
  'BRIEF_GMAIL_OAUTH_TIMEOUT_MS',
  'BRIEF_WORK_DOMAINS',
  'BRIEF_IMSG_BINARY',
  // The iMessage stub's corpus variant (seeds/imsg-fixture): shared-landline adds a text from the Parks' home line (add-contact-management).
  'IMSG_STUB_SCENARIO',
  // The stub's corpus anchor (epoch ms); complete-uat-ws02 D9 (with IMSG_STUB_SCENARIO=later-arrival).
  'IMSG_STUB_NOW',
  // complete-uat-ws08 D8: per-part send outcomes, and the state file that keeps the sequence's position across the
  // per-part helpers (set both: without the file every part starts the sequence again).
  'IMSG_STUB_SEND_SEQUENCE',
  'IMSG_STUB_SEND_STATE',
  // Mirrors BRIEF_IMSG_BINARY for the gog helper (Gmail).
  'BRIEF_GOG_BINARY',
  // WhatsApp (add-whatsapp-source): the fixture switch, a helper override and the stub's knobs.
  'BRIEF_WHATSAPP_FIXTURE',
  'BRIEF_WACLI_BINARY',
  'WACLI_STUB_SCENARIO',
  'WACLI_STUB_ACCOUNT',
  'WACLI_STUB_NOW',
  'WACLI_STUB_QR_MS',
  // complete-uat-ws08 D8: the wacli stub's send interruptions (W03-a/b), held upload/ack gates and argv log.
  'WACLI_STUB_BARRIER',
  'WACLI_STUB_WAIT_UPLOAD',
  'WACLI_STUB_WAIT_ACK',
  'WACLI_STUB_LOG',
  // complete-uat-ws07 D5: hold the stub's media download open, for a pending download (UAT R03-b).
  'WACLI_STUB_MEDIA_HANG',
  // complete-uat-ws07 D2: the iMessage stub's attachments root. Brief copies only originals inside it, so the media
  // scenario points it at src/connectors/testing/media.
  'IMSG_STUB_ATTACHMENTS_ROOT',
  // Slack (add-slack-source): the fixture switch, a helper override and the stub's knobs.
  'BRIEF_SLACK_FIXTURE',
  'BRIEF_SLACRAWL_BINARY',
  'SLACRAWL_STUB_SCENARIO',
  'SLACRAWL_STUB_ACCOUNT',
  'SLACRAWL_STUB_NOW',
  // A conversation (or its threads) Slack refuses, and Slack's code (slack-refused-conversations).
  'SLACRAWL_STUB_REFUSE',
  'SLACRAWL_STUB_REFUSE_THREADS',
  'SLACRAWL_STUB_REFUSE_CODE',
  // complete-uat-ws08 D8: the slacrawl stub's forced send stop and result (L02-a/c/d/e/g).
  'SLACRAWL_STUB_SEND_STOP',
  'SLACRAWL_STUB_SEND_RESULT',
  // Outlook Mail (add-microsoft-outlook-mail): the fixture switch. The client id comes from .env (process.loadEnvFile), never argv.
  'BRIEF_OUTLOOK_MAIL_FIXTURE',
  // Kill switch: run backfill on the main thread instead of the
  // utilityProcess. Useless unless it survives the open(1) hop.
  'BRIEF_BACKFILL_IN_PROCESS',
  // reclaim-profile-storage: a lowered compaction threshold for the e2e spec (dev builds only).
  'BRIEF_STORAGE_COMPACT_MIN_BYTES',
  'BRIEF_NOTESTORE_PATH',
  'BRIEF_CHATDB_PATH',
  // Real-source acceptance: provider request counter (src/main/qaRequestLog.ts).
  'BRIEF_QA_REQUEST_LOG',
  'BRIEF_LLM_LLAMACPP_URL',
  'BRIEF_DEV_APP_DIR',
  // add-gmail-compose D10: the Gmail fakes' quota contention and a busy first import (src/main/devFixtures.ts).
  'BRIEF_GMAIL_FIXTURE_CONTENTION',
  'BRIEF_GMAIL_FIXTURE_SLOW_WALK',
  // complete-uat-ws02 D9: `filing` adds the Gmail fixture's filing corpus (src/main/devFixtures.ts).
  'BRIEF_GMAIL_FIXTURE_CORPUS',
  // complete-uat-ws03 D11: the Gmail fixture's star-write outcome (src/main/devFixtures.ts).
  'BRIEF_GMAIL_FIXTURE_STARS',
  // complete-uat-ws03 D11: the Outlook fixture's star-write outcome (src/main/devFixtures.ts).
  'BRIEF_OUTLOOK_MAIL_FIXTURE_STARS',
  // complete-uat-ws08 D8: the Gmail and Outlook fixtures' forced compose outcomes (src/main/devFixtures.ts).
  'BRIEF_GMAIL_FIXTURE_COMPOSE',
  'BRIEF_OUTLOOK_MAIL_FIXTURE_COMPOSE',
  // add-inbox-priorities D13: the priority matcher's scripted answers in place of llmapi.ai (src/main/devFixtures.ts).
  'BRIEF_PRIORITY_MATCH_FIXTURE',
];

const envArgs = [];
for (const key of FORWARD) {
  const value = process.env[key];
  if (typeof value === 'string') {
    envArgs.push(`--brief-env=${key}=${value}`);
  }
}

// Pass the project directory so main can chdir() before anything that
// reads relative paths (e.g. seed dir resolution in dev).
envArgs.push(`--brief-env=BRIEF_DEV_PROJECT_DIR=${process.cwd()}`);

// electron-vite passes the compiled main bundle path (often '.' or a
// path relative to the project) as argv[2]. `open` resets the
// launched bundle's cwd to '/', so relative paths break — resolve
// them to absolute now, before they're forwarded via --args.
const passthrough = process.argv.slice(2).map((arg) => {
  if (typeof arg !== 'string' || arg.startsWith('-')) return arg;
  if (path.isAbsolute(arg)) return arg;
  return path.resolve(process.cwd(), arg);
});

const args = ['-W', '-n', '-a', bundle, '--args', ...envArgs, ...passthrough];

const child = spawn('/usr/bin/open', args, { stdio: 'inherit' });
child.on('error', (err) => {
  console.error('[dev-launch] failed to spawn /usr/bin/open:', err.message);
  process.exit(1);
});
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
  } else {
    process.exit(code ?? 0);
  }
});
