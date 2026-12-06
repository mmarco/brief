/** Deterministic fixture-driver measurements. Not provider/network performance. */
import { execFileSync } from 'node:child_process';
import { copyFileSync, readdirSync, statSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { arch, cpus, platform } from 'node:os';
import Database from 'better-sqlite3';
import { open } from '../../db';
import { activateGmail } from '../../db/gmail/gmailAccounts';
import { inspectContent } from '../../db/source/sourceInspection';
import { runGmailSource } from '../../main/gmailSourceDriver';
import { runAppleMailSource } from '../../main/appleMailSourceDriver';
import { createRun, removeRunDirectory } from './run';
import { corpus, NOW, type MailCase } from './corpus';
import { appleFixture, gmailFixtureClient } from './fixtures';

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]!;
const percentile = (values: number[], q: number) =>
  [...values].sort((a, b) => a - b)[Math.ceil(q * values.length) - 1]!;
function disk(path: string): number {
  return readdirSync(path, { withFileTypes: true }).reduce(
    (n, f) => n + (f.isDirectory() ? disk(join(path, f.name)) : f.isFile() ? statSync(join(path, f.name)).size : 0),
    0,
  );
}
function workload(n: number): MailCase[] {
  const base = corpus()[0]!;
  const attachment = Buffer.alloc(4096, 0xa5);
  return Array.from({ length: n }, (_, i) => ({
    ...base,
    id: `case-${i + 1}`,
    rfcId: `<scale-${i + 1}@fixture.test>`,
    part:
      (i + 1) % 10 === 0
        ? {
            type: 'multipart/mixed',
            children: [
              { type: 'text/plain', text: 'Scale body.' },
              {
                type: 'application/octet-stream',
                bytes: attachment,
                filename: 'scale.bin',
                disposition: 'attachment' as const,
                transfer: 'base64' as const,
              },
            ],
          }
        : { type: 'text/plain', text: 'Scale body.' },
  }));
}
async function child(lane: 'gmail' | 'apple-mail', count: number) {
  const run = createRun(execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim());
  const delta = count / 100,
    cases = workload(count + delta);
  let index = '';
  const db = open(join(run.root, 'source.db'));
  const files = join(run.root, 'files');
  try {
    if (lane === 'apple-mail') {
      index = await appleFixture(run, cases);
      copyFileSync(index, join(run.root, 'full-index'));
      const source = new Database(index);
      source.prepare('DELETE FROM messages WHERE ROWID>?').run(count);
      source.close();
    }
    const account = lane === 'gmail' ? activateGmail(db, 'fixture-a@gmail.com', 0) : null;
    const observations = [];
    for (const phase of ['fresh', 'warm'] as const) {
      if (phase === 'warm' && lane === 'apple-mail') {
        const source = new Database(index);
        source.prepare('ATTACH DATABASE ? AS complete').run(join(run.root, 'full-index'));
        source.prepare('INSERT INTO messages SELECT * FROM complete.messages WHERE ROWID>?').run(count);
        source.close();
      }
      const client =
        lane === 'gmail'
          ? gmailFixtureClient(
              run,
              phase === 'fresh' ? cases.slice(0, count) : cases,
              'a',
              phase === 'fresh'
                ? undefined
                : { ids: cases.slice(count).map((c) => `fixture${Number(c.id.slice(5))}`), revision: '200' },
            )
          : null;
      let first: number | null = null,
        enumerated: number | null = null,
        peak = process.memoryUsage().rss;
      const idle = peak,
        start = performance.now(),
        cpu = process.cpuUsage();
      const hooks = {
        afterAccept: async () => {
          if (
            first === null &&
            db.prepare(`SELECT 1 FROM ${lane === 'gmail' ? 'gmail' : 'apple_mail'}_messages LIMIT 1`).get()
          )
            first = performance.now() - start;
          enumerated = performance.now() - start;
          peak = Math.max(peak, process.memoryUsage().rss);
        },
      };
      const timer = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss);
      }, 10);
      try {
        if (lane === 'gmail')
          await runGmailSource(db, client!, account!, {
            days: 365,
            now: () => NOW,
            workDomains: [],
            filesRoot: files,
            signal: new AbortController().signal,
            ...hooks,
          });
        else
          await runAppleMailSource(db, {
            indexPath: index,
            activate: phase === 'fresh',
            controlGeneration: 0,
            days: 365,
            now: () => NOW,
            workDomains: [],
            filesRoot: files,
            signal: new AbortController().signal,
            ...hooks,
          });
      } finally {
        clearInterval(timer);
      }
      const elapsed = performance.now() - start,
        used = process.cpuUsage(cpu),
        prefix = lane === 'gmail' ? 'gmail' : 'apple_mail';
      const actual = (db.prepare(`SELECT COUNT(*) n FROM ${prefix}_messages`).get() as { n: number }).n;
      if (actual !== (phase === 'fresh' ? count : count + delta)) throw new Error('scale-message-count');
      const jobCounts = db
        .prepare(`SELECT state,COUNT(*) n,SUM(byte_count) bytes FROM ${prefix}_attachment_downloads GROUP BY state`)
        .all();
      const incomplete = (
        db.prepare(`SELECT COUNT(*) n FROM ${prefix}_attachment_downloads WHERE state!='downloaded'`).get() as {
          n: number;
        }
      ).n;
      if (incomplete) throw new Error('scale-files-incomplete');
      const ids = db.prepare(`SELECT record_id FROM ${prefix}_messages ORDER BY record_id LIMIT 100`).all() as {
        record_id: string;
      }[];
      const reads = ids.map(({ record_id }) => {
        const t = performance.now();
        if (!inspectContent(db, record_id)) throw new Error('scale-detail-missing');
        return performance.now() - t;
      });
      observations.push({
        phase,
        messages: actual,
        arrivals: phase === 'warm' ? delta : count,
        firstCommittedMessageMs: first,
        enumerationMs: enumerated,
        fullImportAndFilesMs: elapsed,
        cpuMs: (used.user + used.system) / 1000,
        hostIdleRssBytes: idle,
        hostSampledPeakRssBytes: peak,
        storageBytes: disk(run.root),
        jobCounts,
        detailSamples: reads,
        detailP50Ms: percentile(reads, 0.5),
        detailP95Ms: percentile(reads, 0.95),
      });
    }
    return { lane, count, observations };
  } finally {
    db.close();
    removeRunDirectory(run);
  }
}
async function main() {
  if (process.argv[2] === 'child') {
    const lane = process.argv[3];
    const count = Number(process.argv[4]);
    if (!['gmail', 'apple-mail'].includes(lane ?? '') || ![1000, 10000].includes(count))
      throw new Error('invalid-scale-input');
    console.log(JSON.stringify(await child(lane as 'gmail' | 'apple-mail', count)));
    return;
  }
  const results = [];
  for (const lane of ['gmail', 'apple-mail'])
    for (const count of [1000, 10000])
      for (let repetition = 1; repetition <= 3; repetition++) {
        const raw = execFileSync(
          process.execPath,
          ['--import', 'tsx', process.argv[1]!, 'child', lane, String(count)],
          { encoding: 'utf8', timeout: 300000, maxBuffer: 10 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
        );
        results.push({ ...(JSON.parse(raw) as Awaited<ReturnType<typeof child>>), repetition });
        console.log(JSON.stringify({ lane, count, repetition, completed: true }));
      }
  const medians = [];
  for (const lane of ['gmail', 'apple-mail'])
    for (const count of [1000, 10000])
      for (const phase of ['fresh', 'warm']) {
        const group = results
          .filter((r) => r.lane === lane && r.count === count)
          .flatMap((r) => r.observations.filter((o) => o.phase === phase));
        medians.push({
          lane,
          count,
          phase,
          samples: group.length,
          fullImportAndFilesMs: median(group.map((g) => g.fullImportAndFilesMs)),
          detailP50Ms: median(group.map((g) => g.detailP50Ms)),
          detailP95Ms: median(group.map((g) => g.detailP95Ms)),
        });
      }
  mkdirSync('docs/validation', { recursive: true });
  writeFileSync(
    'docs/validation/nextcloud-mail-scale.json',
    JSON.stringify(
      {
        schema: 1,
        baseline: execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
        environment: { node: process.version, arch: arch(), platform: platform(), cpuModel: cpus()[0]?.model },
        workload: {
          bodyBytes: 11,
          attachmentBytes: 4096,
          attachmentEvery: 10,
          warmArrivalsFraction: 0.01,
          transport: 'Gmail injected helper responses; Apple on-disk fixture',
          storageIncludes: 'fixtures, source DB, private copies; dependencies excluded',
          firstMessageMeaning: 'first committed message observed by afterAccept; warm rows already usable',
          memoryMeaning: 'sampled same-process RSS; includes fixture allocation, excludes Electron and VM',
        },
        results,
        medians,
        nextcloud: { status: 'blocked-by-gate', comparativeBudget: 'not-evaluable' },
      },
      null,
      2,
    ) + '\n',
  );
}
main().catch(() => {
  console.error('scale-failed');
  process.exitCode = 1;
});
