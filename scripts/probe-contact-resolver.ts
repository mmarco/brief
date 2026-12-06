/**
 * The people resolver's latency on a copy of a real profile
 * (read-contacts-through-identities, task 6.2).
 *
 * Never touches the profile itself: it takes a `VACUUM INTO` snapshot through
 * a read-only connection into an owned temp directory, opens THAT copy (which
 * migrates the copy, not the profile), fills the identity search keys the way
 * an upgraded profile's Contact pass does, then times `resolvePeople` and the
 * whole `searchCurrentSources` composition (with an engine that answers at
 * once) for representative typed text, and the person leg's record pool
 * (`recordsOfContacts`) for the Contacts with the most records. The queries are drawn from the copy's
 * own names, addresses and numbers and are never printed: the output is counts
 * and milliseconds only, so it can go straight into a validation report. The
 * copy is deleted at the end.
 *
 *   npx vite-node scripts/probe-contact-resolver.ts [--profile <dir>] [--region US]
 *
 * vite-node, not tsx: the migrations are `?raw` imports.
 */
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from '../src/db/index';
import { fillSearchKeys } from '../src/db/contacts/contactIdentities';
import { foldTokens } from '../src/db/contacts/contactIdentityNames';
import { resolvePeople } from '../src/db/contacts/personResolution';
import { searchCurrentSources } from '../src/db/search';
import { recordsOfContacts } from '../src/db/contacts/contactRelations';

const arg = (flag: string, fallback: string): string => {
  const at = process.argv.indexOf(flag);
  return at > 0 ? process.argv[at + 1]! : fallback;
};
const profile = arg('--profile', join(homedir(), 'Library/Application Support/Brief'));
const region = arg('--region', 'US');
const RUNS = 20;

function time<T>(run: () => T): number {
  const t = performance.now();
  run();
  return performance.now() - t;
}
function percentiles(samples: number[]): { p50: number; p95: number; max: number } {
  const s = [...samples].sort((a, b) => a - b);
  const at = (q: number) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * q))]! * 10) / 10;
  return { p50: at(0.5), p95: at(0.95), max: at(1) };
}

async function main(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'brief-real-resolver-'));
  const copy = join(dir, 'brief.db');
  try {
    const started = performance.now();
    const source = new Database(join(profile, 'brief.db'), { readonly: true, fileMustExist: true });
    try {
      source.prepare('VACUUM INTO ?').run(copy);
    } finally {
      source.close();
    }
    const copySeconds = Math.round((performance.now() - started) / 100) / 10;

    const db = open(copy);
    try {
      const fillStarted = performance.now();
      let filled = 0;
      for (let page = fillSearchKeys(db); page > 0; page = fillSearchKeys(db)) filled += page;
      const fillSeconds = Math.round((performance.now() - fillStarted) / 100) / 10;
      const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;

      // Typed text drawn from the copy itself, never printed.
      const names = (
        db
          .prepare(
            `SELECT display_name FROM contact_identities WHERE display_name IS NOT NULL
        ORDER BY random() LIMIT 400`,
          )
          .pluck()
          .all() as string[]
      )
        .map(foldTokens)
        .filter((t) => t.length >= 2);
      const pick = <T>(list: T[], n: number): T[] => list.slice(0, n);
      const categories: Record<string, string[]> = {
        'two letters': pick([...new Set(names.map((t) => t[0]!.slice(0, 2)).filter((p) => p.length === 2))], 5),
        'four letters': pick([...new Set(names.map((t) => t[0]!.slice(0, 4)).filter((p) => p.length === 4))], 5),
        'name and surname prefix': pick(
          names.map((t) => `${t[0]} ${t[1]!.slice(0, 3)}`),
          4,
        ),
        'full email': db
          .prepare(
            "SELECT identity_value FROM contact_identities WHERE identity_kind='email' ORDER BY random() LIMIT 2",
          )
          .pluck()
          .all() as string[],
        'email prefix': (
          db
            .prepare(
              "SELECT identity_value FROM contact_identities WHERE identity_kind='email' ORDER BY random() LIMIT 2",
            )
            .pluck()
            .all() as string[]
        ).map((v) => v.slice(0, Math.max(3, v.indexOf('@') + 3))),
        'phone digits': (
          db
            .prepare(
              "SELECT identity_value FROM contact_identities WHERE identity_kind='phone' ORDER BY random() LIMIT 2",
            )
            .pluck()
            .all() as string[]
        ).map((v) => v.replace(/\D/g, '').slice(-6)),
      };

      const engine = {
        query: async () => ({
          hits: [],
          modeRequested: 'hybrid' as const,
          modeUsed: 'lexical' as const,
          indexing: false,
        }),
      };
      const report: Record<string, unknown> = {};
      const all: number[] = [],
        searchAll: number[] = [];
      for (const [category, queries] of Object.entries(categories)) {
        const samples: number[] = [],
          searches: number[] = [];
        let matched = 0;
        for (const query of queries) {
          resolvePeople(db, query, region, { limit: 8 }); // warm
          matched += resolvePeople(db, query, region, { limit: 8 }).people.length;
          for (let i = 0; i < RUNS; i++) samples.push(time(() => resolvePeople(db, query, region, { limit: 8 })));
          for (let i = 0; i < 5; i++) {
            const t = performance.now();
            await searchCurrentSources(db, query, engine, undefined, { region });
            searches.push(performance.now() - t);
          }
        }
        all.push(...samples);
        searchAll.push(...searches);
        report[category] = {
          queries: queries.length,
          meanMatches: queries.length ? Math.round((matched / queries.length) * 10) / 10 : 0,
          resolver: percentiles(samples),
          search: percentiles(searches),
        };
      }
      // The person leg's pool for the heaviest Contacts: counts and ms only.
      const heaviest = db
        .prepare(
          `SELECT i.contact_id id,count(DISTINCT p.record_id) records
        FROM contact_identities i JOIN source_participant_identifiers p ON p.identity_kind=i.identity_kind AND p.identity_value=i.identity_value
        GROUP BY i.contact_id ORDER BY records DESC LIMIT 5`,
        )
        .all() as { id: string; records: number }[];
      const prolific = heaviest.map(({ id, records }) => {
        recordsOfContacts(db, [id], 150, { indexed: true });
        const samples = Array.from({ length: RUNS }, () =>
          time(() => recordsOfContacts(db, [id], 150, { indexed: true })),
        );
        return { records, pool: percentiles(samples) };
      });
      console.log(
        JSON.stringify(
          {
            profileBytes: statSync(join(profile, 'brief.db')).size,
            copySeconds,
            fillSeconds,
            keysFilled: filled,
            identities: count('SELECT count(*) n FROM contact_identities'),
            emailIdentities: count("SELECT count(*) n FROM contact_identities WHERE identity_kind='email'"),
            phoneIdentities: count("SELECT count(*) n FROM contact_identities WHERE identity_kind='phone'"),
            contacts: count('SELECT count(*) n FROM contacts'),
            overall: { resolver: percentiles(all), search: percentiles(searchAll) },
            byCategory: report,
            prolific,
          },
          null,
          2,
        ),
      );
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void main();
