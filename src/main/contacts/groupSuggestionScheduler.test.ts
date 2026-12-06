/**
 * The main-owned Group suggestion scheduler (refresh-people-and-suggest-groups D5, D6, D9): debounce, budget, one active
 * run, fences and lifecycle, with an injected clock and a fake provider over a real temporary profile.
 */
import { describe, expect, it } from 'vitest';
import { open, type Db } from '../../db/index';
import { seedRecord } from '../../db/rag/testing';
import { setSourceEnabled } from '../../db/source/sourceAccounts';
import { insertCreatedContact, setContactHidden } from '../../db/contacts/contactProfiles';
import { getContactGroupSuggestion, listContactGroupSuggestions } from '../../db/contacts/contactGroupSuggestions';
import type { ModelStep } from '../../ask/backends/types';
import type { ToolChatDelta } from '../../llm/providers/types';
import {
  DEFAULT_GROUP_SUGGESTION_SETTINGS,
  type GroupSuggestionInput,
  type GroupSuggestionSettings,
} from '../../shared/web/contactGroupSuggestions';
import type { AskBackendId } from '../../shared/web/askBackends';
import { GroupSuggestionScheduler, type SchedulerClock } from './groupSuggestionScheduler';

const HOUR = 3_600_000;

class ManualClock implements SchedulerClock {
  t = 1_800_000_000_000;
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private next = 1;
  now = () => this.t;
  setTimeout = (fn: () => void, ms: number) => {
    const id = this.next++;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  };
  clearTimeout = (id: unknown) => {
    this.timers = this.timers.filter((t) => t.id !== id);
  };
  advance(ms: number): void {
    this.t += ms;
    const due = this.timers.filter((t) => t.at <= this.t);
    this.timers = this.timers.filter((t) => t.at > this.t);
    for (const timer of due) timer.fn();
  }
  pending(): number[] {
    return this.timers.map((t) => t.at);
  }
}

interface Harness {
  db: Db;
  clock: ManualClock;
  scheduler: GroupSuggestionScheduler;
  settings: {
    groupSuggestions: GroupSuggestionSettings;
    ask: { backend: AskBackendId; modelId: string | null; llmapiEffort: null };
  };
  env: Record<string, string>;
  calls: number;
  reads: number;
  input: GroupSuggestionInput;
  release: () => void;
  respond: (deltas: ToolChatDelta[]) => void;
  hold: boolean;
  recordId: string;
  ids: string[];
  make(): GroupSuggestionScheduler;
}

const OK_OUTPUT = (input: GroupSuggestionInput): ToolChatDelta[] => [
  {
    type: 'text',
    text: JSON.stringify({
      groups: [
        { name: 'Launch planning', reason: 'They plan.', members: ['p1', 'p2'], evidence: [input.records[0]!.ref] },
      ],
    }),
  },
  { type: 'done', finish: 'stop' },
];

function harness(opts: { enabled?: boolean; db?: Db } = {}): Harness {
  const db = opts.db ?? open(':memory:');
  const record = seedRecord(db, 'gmail', `rec-${Math.random()}`);
  setSourceEnabled(db, record.account_id, true);
  const ids = ['Ana', 'Bo'].map((name) => db.transaction(() => insertCreatedContact(db, { name }, 1))().contactId);
  const input: GroupSuggestionInput = {
    window: { from: 0, to: 1, days: 90 },
    candidates: ids.map((id, i) => ({ ref: `p${i + 1}`, id, name: `N${i}`, status: 'known' as const })),
    conversations: [{ ref: 'c1', source: 'gmail', accountLabel: 'me', recordCount: 1 }],
    records: [
      {
        ref: 'r1',
        recordId: record.id,
        revision: record.revision,
        source: 'gmail',
        accountLabel: 'me',
        conversation: 'c1',
        date: 1,
        text: 'Plan',
        truncated: false,
        participants: [
          { candidate: 'p1', ambiguous: false },
          { candidate: 'p2', ambiguous: false },
        ],
      },
    ],
    coverage: {
      windowDays: 90,
      windowFrom: 0,
      windowTo: 1,
      eligibleConversations: 1,
      selectedConversations: 1,
      selectedRecords: 1,
      omittedRecords: 0,
      truncatedRecords: 0,
      textCodePoints: 4,
      textLimited: false,
      candidateContacts: 2,
      omittedCandidates: 0,
      importingAccounts: 0,
      partial: false,
    },
    fingerprint: 'fp-1',
  };
  const h = {
    db,
    clock: new ManualClock(),
    settings: {
      groupSuggestions: {
        ...DEFAULT_GROUP_SUGGESTION_SETTINGS,
        enabled: opts.enabled ?? true,
        consentedRoute: 'anthropic:claude-x',
        generation: 1,
      },
      ask: { backend: 'anthropic' as AskBackendId, modelId: 'claude-x' as string | null, llmapiEffort: null },
    },
    env: { ANTHROPIC_API_KEY: 'key' } as Record<string, string>,
    calls: 0,
    reads: 0,
    input,
    hold: false,
    release: () => {},
    respond: () => {},
    recordId: record.id,
    ids,
  } as unknown as Harness;
  const step: ModelStep = (_m, _s, _t, _tools, _choice, signal) => {
    h.calls++;
    return (async function* () {
      if (h.hold) {
        const deltas = await new Promise<ToolChatDelta[] | null>((resolve) => {
          h.respond = resolve;
          signal.addEventListener('abort', () => resolve(null), { once: true });
        });
        if (!deltas) {
          yield { type: 'done', finish: 'cancelled' } as ToolChatDelta;
          return;
        }
        yield* deltas;
        return;
      }
      yield* OK_OUTPUT(h.input);
    })();
  };
  h.make = () =>
    new GroupSuggestionScheduler({
      db: () => h.db,
      settings: () => h.settings,
      env: () => h.env,
      readInput: async () => {
        h.reads++;
        return h.input;
      },
      step: () => step,
      clock: h.clock,
    });
  h.scheduler = h.make();
  return h;
}

async function settle(h: Harness): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
  await h.scheduler.idle();
}

const runs = (db: Db) =>
  db
    .prepare('SELECT trigger,state,failure FROM contact_group_suggestion_runs ORDER BY created_at,rowid')
    .all() as Array<{
    trigger: string;
    state: string;
    failure: string | null;
  }>;

describe('GroupSuggestionScheduler', () => {
  it('coalesces many changes for 60 seconds into one bounded run and publishes its suggestions', async () => {
    const h = harness();
    h.scheduler.start();
    for (let i = 0; i < 20; i++) {
      h.scheduler.notifyChange();
      h.clock.advance(1_000);
    }
    await settle(h);
    expect(h.calls).toBe(0);
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(1);
    expect(runs(h.db)).toEqual([{ trigger: 'automatic', state: 'succeeded', failure: null }]);
    expect(listContactGroupSuggestions(h.db, {}).items.map((s) => s.name)).toEqual(['Launch planning']);
    expect(h.scheduler.status()).toMatchObject({ enabled: true, readiness: 'ready', run: 'succeeded' });
  });

  it('keeps the 6-hour interval and 4 starts in a rolling 24 hours across restarts, toggles and prompt edits', async () => {
    const h = harness();
    h.scheduler.start();
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(1);
    // New input, but within 6 hours: waits.
    h.input = { ...h.input, fingerprint: 'fp-2' };
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(1);
    // A prompt save and a toggle do not reset the budget.
    h.settings.groupSuggestions = {
      ...h.settings.groupSuggestions,
      instructions: 'New',
      instructionsRevision: 1,
      generation: 2,
    };
    h.scheduler.settingsChanged();
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(1);
    // A relaunch keeps the starts already consumed.
    await h.scheduler.stop();
    h.scheduler = h.make();
    h.scheduler.start();
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(1);
    expect(h.scheduler.status().nextRunAt).toBeGreaterThanOrEqual(h.clock.t);
    // After 6 hours it runs; 3 more spaced starts fill the rolling day.
    for (let n = 2; n <= 4; n++) {
      h.clock.advance(6 * HOUR);
      h.input = { ...h.input, fingerprint: `fp-${n + 10}` };
      h.scheduler.notifyChange();
      h.clock.advance(60_000);
      await settle(h);
      expect(h.calls).toBe(n);
    }
    // 6-hour spacing already allows only 4 starts a day. Durable starts closer together (a clock change) still count:
    // with 4 starts in the last 24 hours, the next waits for the oldest to age out.
    const now = h.clock.t;
    h.db
      .prepare('UPDATE contact_group_suggestion_runs SET started_at=started_at-? WHERE started_at IS NOT NULL')
      .run(100 * HOUR);
    for (const hoursAgo of [20, 19, 18, 17])
      h.db
        .prepare(
          `INSERT INTO contact_group_suggestion_runs(id,trigger,state,prompt_hash,prompt_revision,route,settings_generation,
          created_at,started_at,finished_at) VALUES(?,'automatic','succeeded','h',0,'anthropic:claude-x',1,?,?,?)`,
        )
        .run(`old-${hoursAgo}`, now - hoursAgo * HOUR, now - hoursAgo * HOUR, now - hoursAgo * HOUR);
    h.input = { ...h.input, fingerprint: 'fp-99' };
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(4);
    expect(h.scheduler.status().nextRunAt).toBe(now + 4 * HOUR);
    h.clock.advance(4 * HOUR);
    await settle(h);
    expect(h.calls).toBe(5);
  });

  it('suppresses unchanged input and never runs twice at once', async () => {
    const h = harness();
    h.scheduler.start();
    h.hold = true;
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await Promise.resolve();
    expect(h.scheduler.retry()).toEqual({ started: false, reason: 'active' });
    h.respond(OK_OUTPUT(h.input));
    await settle(h);
    expect(h.calls).toBe(1);
    h.hold = false;
    h.clock.advance(7 * HOUR);
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await settle(h);
    // Same prompt, same input fingerprint: nothing is sent.
    expect(h.calls).toBe(1);
    expect(h.reads).toBe(2);
  });

  it('pauses automatic work after a failure until an explicit Retry, and Retry uses current settings', async () => {
    const h = harness();
    h.scheduler.start();
    h.hold = true;
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await Promise.resolve();
    await Promise.resolve();
    h.respond([
      { type: 'text', text: 'not json' },
      { type: 'done', finish: 'stop' },
    ]);
    await settle(h);
    expect(runs(h.db)).toEqual([{ trigger: 'automatic', state: 'failed', failure: 'invalid-output' }]);
    expect(h.scheduler.status()).toMatchObject({ run: 'failed', failure: 'invalid-output', paused: true });
    h.hold = false;
    h.clock.advance(7 * HOUR);
    h.input = { ...h.input, fingerprint: 'fp-new' };
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(1);
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await settle(h);
    expect(h.calls).toBe(2);
    expect(runs(h.db).at(-1)).toEqual({ trigger: 'retry', state: 'succeeded', failure: null });
  });

  it('marks a run without a recorded completion Interrupted at relaunch and waits for Retry', async () => {
    const h = harness();
    h.scheduler.start();
    h.hold = true;
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await Promise.resolve();
    await Promise.resolve();
    // The app dies mid-request: a new scheduler starts on the same profile.
    h.scheduler = h.make();
    h.scheduler.start();
    expect(runs(h.db)).toEqual([{ trigger: 'automatic', state: 'interrupted', failure: 'interrupted' }]);
    expect(h.scheduler.status()).toMatchObject({ run: 'interrupted', paused: true });
    h.hold = false;
    h.clock.advance(7 * HOUR);
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await settle(h);
    expect(h.calls).toBe(1);
  });

  it('binds consent to the route and refuses a missing key before reading or sending anything', async () => {
    const h = harness();
    h.scheduler.start();
    h.settings.ask = { ...h.settings.ask, modelId: 'claude-y' };
    h.scheduler.settingsChanged();
    expect(h.scheduler.status()).toMatchObject({ readiness: 'consent-required' });
    h.clock.advance(60_000);
    await settle(h);
    expect(h.reads).toBe(0);
    expect(h.scheduler.retry()).toEqual({ started: false, reason: 'consent-required' });
    h.settings.ask = { ...h.settings.ask, modelId: 'claude-x' };
    h.env = {};
    h.scheduler.settingsChanged();
    expect(h.scheduler.status()).toMatchObject({ readiness: 'missing-key' });
    expect(h.scheduler.retry()).toEqual({ started: false, reason: 'missing-key' });
    h.clock.advance(60_000);
    await settle(h);
    expect(h.reads).toBe(0);
    expect(h.calls).toBe(0);
    expect(runs(h.db)).toEqual([]);
  });

  it('fences a late completion after disablement and after source deletion during the request', async () => {
    const h = harness();
    h.scheduler.start();
    h.hold = true;
    h.scheduler.notifyChange();
    h.clock.advance(60_000);
    await Promise.resolve();
    await Promise.resolve();
    const reply = h.respond;
    h.settings.groupSuggestions = { ...h.settings.groupSuggestions, enabled: false, generation: 2 };
    h.scheduler.settingsChanged();
    reply(OK_OUTPUT(h.input));
    await settle(h);
    expect(runs(h.db)).toEqual([{ trigger: 'automatic', state: 'cancelled', failure: 'settings-changed' }]);
    expect(listContactGroupSuggestions(h.db, {}).items).toEqual([]);
    // Re-enabled; the source record is deleted while the model works.
    h.settings.groupSuggestions = { ...h.settings.groupSuggestions, enabled: true, generation: 3 };
    h.scheduler.settingsChanged();
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await Promise.resolve();
    await Promise.resolve();
    h.db.prepare("UPDATE source_records SET state='deleted' WHERE id=?").run(h.recordId);
    h.respond(OK_OUTPUT(h.input));
    await settle(h);
    expect(runs(h.db).at(-1)).toEqual({ trigger: 'retry', state: 'cancelled', failure: 'stale' });
    expect(listContactGroupSuggestions(h.db, {}).items).toEqual([]);
  });

  it('rebuilds later instead of dispatching when evidence was purged or a Contact changed before dispatch', async () => {
    const h = harness();
    h.scheduler.start();
    h.db
      .prepare(
        `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,deletion_reason,purge_state,updated_at)
      SELECT id,'gmail',account_id,'deleted-from-brief','user','pending',1 FROM source_records WHERE id=?`,
      )
      .run(h.recordId);
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await settle(h);
    expect(h.calls).toBe(0);
    expect(runs(h.db)).toEqual([]);
    const fresh = seedRecord(h.db, 'gmail', 'fresh');
    h.input = { ...h.input, records: [{ ...h.input.records[0]!, recordId: fresh.id, revision: fresh.revision }] };
    setContactHidden(h.db, h.ids[1]!, true, 2);
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await settle(h);
    expect(h.calls).toBe(0);
    setContactHidden(h.db, h.ids[1]!, false, 3);
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await settle(h);
    expect(h.calls).toBe(1);
    const [published] = listContactGroupSuggestions(h.db, {}).items;
    expect(getContactGroupSuggestion(h.db, { suggestionId: published!.id })!.evidence[0]!.recordId).toBe(fresh.id);
  });

  it('stops the active request at shutdown and records it as Interrupted', async () => {
    const h = harness();
    h.scheduler.start();
    h.hold = true;
    h.scheduler.retry();
    await Promise.resolve();
    await Promise.resolve();
    await h.scheduler.stop();
    expect(runs(h.db)).toEqual([{ trigger: 'retry', state: 'interrupted', failure: 'interrupted' }]);
    expect(h.clock.pending()).toEqual([]);
  });
});

describe('evidence lifecycle', () => {
  it('keeps no readable copy of source text, and a purge after publication scrubs the reason but keeps the draft', async () => {
    const h = harness();
    h.input = { ...h.input, records: [{ ...h.input.records[0]!, text: 'Secret launch details' }] };
    h.scheduler.start();
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await settle(h);
    const [published] = listContactGroupSuggestions(h.db, {}).items;
    const text = (): string =>
      JSON.stringify(
        [
          'contact_group_suggestion_runs',
          'contact_group_suggestion_run_inputs',
          'contact_group_suggestions',
          'contact_group_suggestion_evidence',
          'contact_group_suggestion_drafts',
          'contact_group_suggestion_draft_members',
        ].map((table) => h.db.prepare(`SELECT * FROM ${table}`).all()),
      );
    expect(text()).not.toContain('Secret launch details');
    h.db
      .prepare(
        `INSERT INTO source_record_lifecycle(record_id,source,account_id,state,deletion_reason,purge_state,updated_at)
      SELECT id,'gmail',account_id,'deleted-from-brief','user','pending',1 FROM source_records WHERE id=?`,
      )
      .run(h.recordId);
    const detail = getContactGroupSuggestion(h.db, { suggestionId: published!.id })!;
    expect(detail).toMatchObject({ reason: null, evidenceAvailable: false, evidence: [] });
    expect(detail.draft.members).toHaveLength(2);
    expect(h.db.prepare('SELECT count(*) n FROM contact_group_suggestion_run_inputs').get()).toEqual({ n: 0 });
  });
});

describe('review fixes', () => {
  it('sends nothing when the Ask route changes while the input is being read (I1)', async () => {
    const h = harness();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    h.scheduler = new GroupSuggestionScheduler({
      db: () => h.db,
      settings: () => h.settings,
      env: () => h.env,
      readInput: async () => {
        await gate;
        return h.input;
      },
      step: () => () => {
        h.calls++;
        return (async function* () {
          yield* OK_OUTPUT(h.input);
        })();
      },
      clock: h.clock,
    });
    h.scheduler.start();
    expect(h.scheduler.retry()).toMatchObject({ started: true });
    await Promise.resolve();
    // The user moves Ask to another model while the background read runs.
    h.settings.ask = { ...h.settings.ask, modelId: 'claude-other' };
    h.scheduler.settingsChanged();
    release();
    await settle(h);
    expect(h.calls).toBe(0);
    expect(runs(h.db)).toEqual([]);
  });
});
