/**
 * Test-only OS process for the WhatsApp crash tests: the production driver,
 * repository and download publisher over the in-process wacli fixture. Runs
 * under node or as a real Electron utilityProcess (gmailCrashElectron.ts).
 */
import Database from 'better-sqlite3';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWhatsappSpec, type WhatsappSourceSpec } from '../whatsappSourceDriver';
import { fakeWacli } from '../../connectors/whatsapp/test-fixtures';
const [dir, specJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const NOW = Date.UTC(2026, 8, 20);
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const spec = JSON.parse(specJson) as WhatsappSourceSpec;
const block = async (): Promise<void> => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise(() => {});
};
const timer = setInterval(() => {}, 1000);
const options = {
  region: 'US',
  signal: new AbortController().signal,
  now: () => NOW,
  pageSize: 5,
  filesRoot: join(dir, 'files'),
  spawnFn: fakeWacli({ WACLI_STUB_NOW: String(NOW) }).spawnFn,
  beforeAccept: async (e: { type: string; mutations?: unknown[] }) => {
    if (barrier === 'before-commit' && e.type === 'batch' && e.mutations?.length) await block();
  },
  afterAccept: async (e: { type: string; mutations?: unknown[] }) => {
    if (barrier === 'after-commit' && e.type === 'batch' && e.mutations?.length) await block();
  },
  fileHooks: {
    afterWrite: async () => {
      if (barrier === 'after-write') await block();
    },
    afterRename: async () => {
      if (barrier === 'after-rename') await block();
    },
  },
};
try {
  await runWhatsappSpec(db, { ...spec, step: 'messages', sync: false }, options as never);
  await runWhatsappSpec(db, { ...spec, step: 'files' }, options as never);
} finally {
  clearInterval(timer);
  db.close();
}
