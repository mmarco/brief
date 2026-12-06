/**
 * Read-only timing of the reads that restructure-people-three-tabs adds, on the real profile:
 *   node node_modules/vite-node/vite-node.mjs scripts/probe-people-three-tabs.ts
 * It opens brief.db through openReadOnly, confirms that a write is refused, and prints only counts and timings,
 * never row content. It never writes, migrates, ANALYZEs or VACUUMs the profile.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { openReadOnly } from '../src/db/index';
import { attentionGroups, contactAttentionSources } from '../src/db/contacts/contactGroups';
import { listContactsPage } from '../src/db/contacts/contacts';
import { listPeopleReview, peopleReviewCounts } from '../src/db/contacts/peopleReview';
import { attentionPreview } from '../src/db/inbox/attentionPreview';

const db = openReadOnly(join(homedir(), 'Library', 'Application Support', 'Brief', 'brief.db'));
try {
  let refused = false;
  try {
    db.prepare('CREATE TABLE probe_must_fail(x)').run();
  } catch {
    refused = true;
  }
  if (!refused) throw Error('The profile accepted a write; stopping');
  const now = Date.now();
  const timed = <T>(name: string, read: () => T, facts: (value: T) => Record<string, number | boolean>): void => {
    const runs: number[] = [];
    let value!: T;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      value = read();
      runs.push(performance.now() - start);
    }
    const warm = runs.slice(1).sort((a, b) => a - b);
    console.log(
      JSON.stringify({
        read: name,
        firstMs: Math.round(runs[0]!),
        warmMedianMs: Math.round(warm[Math.floor(warm.length / 2)]!),
        warmMaxMs: Math.round(warm.at(-1)!),
        ...facts(value),
      }),
    );
  };
  timed(
    'peopleReviewCounts',
    () => peopleReviewCounts(db, now),
    (v) => ({ newSenders: v.newSenders, samePerson: v.samePerson, suggestedGroups: v.suggestedGroups }),
  );
  timed(
    'listPeopleReview new-senders 50',
    () => listPeopleReview(db, { section: 'new-senders', limit: 50, now }),
    (v) => ({ rows: v.items.length }),
  );
  timed(
    'attentionPreview 3',
    () => attentionPreview(db, { now, limit: 3 }),
    (v) => ({
      window: v.counts.attention + v.counts['caught-up'] + v.counts.muted,
      capped: v.capped,
    }),
  );
  timed(
    'listContactsPage recent',
    () => listContactsPage(db, { limit: 50, order: 'recent', now }),
    (v) => ({ rows: v.items.length, total: v.total ?? -1 }),
  );
  timed(
    'listContactsPage name',
    () => listContactsPage(db, { limit: 50 }),
    (v) => ({ rows: v.items.length, total: v.total ?? -1 }),
  );
  timed(
    'listContactsPage explicit never',
    () => listContactsPage(db, { limit: 5, filter: 'all', attention: 'never', explicit: true }),
    (v) => ({ rows: v.items.length, total: v.total ?? -1 }),
  );
  timed(
    'attentionGroups',
    () => attentionGroups(db),
    (v) => ({ rows: v.rows.length }),
  );
  const first = listContactsPage(db, { limit: 1 }).items[0];
  if (first)
    timed(
      'contactAttentionSources',
      () => contactAttentionSources(db, first.id),
      (v) => ({ rows: v?.rows.length ?? 0 }),
    );
} finally {
  db.close();
}
