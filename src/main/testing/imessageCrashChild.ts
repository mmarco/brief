/**
 * Test-only OS process for the iMessage crash and measurement tests: the
 * production driver, repository and copy publisher over the in-process
 * fixture helper. Runs under node or as a real Electron utilityProcess.
 */
import Database from 'better-sqlite3';
import { writeFileSync, openSync, writeSync, closeSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { runImessageSource } from '../imessageSourceDriver';
import { copyImessageFiles } from '../storage/imessageFileStore';
import { changeImessageFile } from '../../db/imessage/imessageFiles';
import { ImsgClient } from '../../connectors/imessage/imsg-client';
import { createImessageFixture } from '../../connectors/imessage/test-fixtures';
const [dir, accountJson, barrier] = (
  process.env.BRIEF_CRASH_ARGS ? JSON.parse(process.env.BRIEF_CRASH_ARGS) : process.argv.slice(2)
) as [string, string, string];
const NOW = Date.parse('2026-09-19T12:00:00.000Z');
const db = new Database(join(dir, 'db'));
db.pragma('foreign_keys=ON');
db.pragma('busy_timeout=5000');
const attachments = join(dir, 'Attachments');
const fixture = createImessageFixture({ now: NOW, attachmentsRoot: attachments });
if (barrier === 'benchmark-import') {
  // A long chat: 5,000 messages to import in 500-message pages.
  const chat = fixture.server.corpus.history.get(5)!;
  const template = chat[0]!;
  for (let i = 0; i < 5000; i++)
    chat.push({
      ...template,
      id: 100_000 + i,
      guid: `BENCH-${i}`,
      text: `benchmark message ${i}`,
      created_at: new Date(NOW - 40 * 3_600_000 + i * 1000).toISOString(),
    });
  chat.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}
if (barrier === 'benchmark-copy') {
  // A 512 MiB original, written in 8 MiB chunks so this process never holds it.
  mkdirSync(join(attachments, 'dd/04/FX-ATT-4'), { recursive: true });
  const fd = openSync(join(attachments, 'dd/04/FX-ATT-4/video.mov'), 'w');
  const chunk = Buffer.alloc(8 * 1024 * 1024, 7);
  for (let i = 0; i < 64; i++) writeSync(fd, chunk);
  closeSync(fd);
}
const client = new ImsgClient({
  binaryPath: '/unused',
  capabilities: ['read'] as const,
  spawnFn: fixture.spawnFn,
  respawn: false,
  stderr: () => {},
});
const block = async () => {
  writeFileSync(join(dir, 'barrier'), barrier);
  await new Promise(() => {});
};
const timer = setInterval(() => {}, 1000);
try {
  const start = performance.now();
  const account = JSON.parse(accountJson);
  const result = await runImessageSource(db, client, account, {
    region: 'US',
    signal: new AbortController().signal,
    now: () => NOW,
    pageSize: barrier.startsWith('benchmark') ? 500 : 5,
    filesRoot: join(dir, 'files'),
    attachmentsRoot: attachments,
    beforeAccept: async (e) => {
      if (barrier === 'before-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
    afterAccept: async (e) => {
      if (barrier === 'after-commit' && e.type === 'batch' && e.mutations.length) await block();
    },
    fileHooks: {
      afterWrite: async () => {
        if (barrier === 'after-write') await block();
      },
      afterRename: async () => {
        if (barrier === 'after-rename') await block();
      },
    },
  });
  if (barrier === 'benchmark-copy') {
    // The automatic pass defers large files. Measure the worker copying a requested video.
    const video = db.prepare("SELECT id FROM imessage_attachments WHERE original_path LIKE '%video.mov'").get() as {
      id: string;
    };
    changeImessageFile(db, video.id, 'fetch');
    await copyImessageFiles(
      db,
      join(dir, 'files'),
      attachments,
      account.id,
      account.generation,
      new AbortController().signal,
    );
  }
  if (barrier.startsWith('benchmark')) {
    writeFileSync(
      join(dir, 'metrics.json'),
      JSON.stringify({
        elapsedMs: Math.round(performance.now() - start),
        workerPeakRssKiB: process.resourceUsage().maxRSS,
        messages: result.contentSeen,
      }),
    );
    await block();
  }
} finally {
  clearInterval(timer);
  db.close();
}
