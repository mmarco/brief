import { describe, expect, it } from 'vitest';
import { PROVIDER_ORIGINS } from '../shared/node/browser-session/providerOrigins';
import { SourceSyncCoordinator, backfillExecutionKey, storeExecutionKey } from './sourceSyncCoordinator';
import { SOURCE_SYNC_LANE, laneQueue } from './sourceSyncScheduler';
import { SOURCE_KINDS, type SourceKind } from '../source/contract';
import type { BackfillSpec } from './workers/backfill-protocol';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('source run coordinator', () => {
  it.each(['Connect', 'Reimport', 'Retry', 'boot'] as const)(
    '%s racing a tick never runs the account twice concurrently',
    async (entry) => {
      const owner = new SourceSyncCoordinator();
      const current = deferred<string>();
      let running = 0,
        peak = 0,
        operations = 0;
      const explicit = owner.run('account', 'google', { priority: entry === 'boot' ? 'boot' : 'manual' }, async () => {
        operations++;
        peak = Math.max(peak, ++running);
        const result = await current.promise;
        running--;
        return result;
      });
      const tick = owner.run('account', 'google', { priority: 'automatic' }, async () => {
        operations++;
        return 'duplicate';
      });
      expect(operations).toBe(1);
      current.resolve('checked');
      await expect(explicit).resolves.toBe('checked');
      await expect(tick).resolves.toBe('checked');
      expect({ peak, operations }).toEqual({ peak: 1, operations: 1 });
    },
  );

  it('retains a queued Mail window-change intent and lets another lane progress', async () => {
    const owner = new SourceSyncCoordinator();
    const first = deferred<number>();
    const sequence: string[] = [];
    const initial = owner.run('mail-store', 'local', { priority: 'boot' }, async () => {
      sequence.push('boot:365');
      return first.promise;
    });
    const changed = owner.run('mail-store', 'local', { priority: 'manual' }, async () => {
      sequence.push('reimport:730');
      return 730;
    });
    const google = owner.run('google-account', 'google', { priority: 'automatic' }, async () => {
      sequence.push('google');
      return 1;
    });
    await expect(google).resolves.toBe(1);
    expect(sequence).toEqual(['boot:365', 'google']);
    first.resolve(365);
    await initial;
    await expect(changed).resolves.toBe(730);
    expect(sequence).toEqual(['boot:365', 'google', 'reimport:730']);
  });

  it('uses store exclusion for Mail/Notes, and ignores a cancelled queued operation', async () => {
    expect(
      backfillExecutionKey({
        kind: 'apple-mail',
        workDomains: [],
        sourceModel: { activate: false, controlGeneration: 1 },
        browser: {
          endpoint: '',
          account: { provider: 'apple', accountKey: 'me@icloud.example' },
          origins: PROVIDER_ORIGINS.apple,
        },
      }),
    ).toEqual({
      key: storeExecutionKey('apple-mail'),
      lane: 'local',
    });
    const owner = new SourceSyncCoordinator();
    const first = deferred<void>();
    const active = owner.run('notes-store', 'local', { priority: 'boot' }, () => first.promise);
    const abort = new AbortController();
    let invoked = false;
    const queued = owner.run('notes-store', 'local', { priority: 'manual', signal: abort.signal }, async () => {
      invoked = true;
    });
    abort.abort();
    first.resolve();
    await active;
    await expect(queued).rejects.toBeDefined();
    expect(invoked).toBe(false);
  });
  it('drops queued reimport and file work on Disconnect without touching a sibling', async () => {
    const owner = new SourceSyncCoordinator(),
      first = deferred<void>();
    const active = owner.run('gmail:a', 'google', { priority: 'manual' }, () => first.promise);
    let invoked = false;
    const queued = owner.run('gmail:a', 'google', { priority: 'manual' }, async () => {
      invoked = true;
    });
    const sibling = owner.run('gmail:b', 'google', { priority: 'manual' }, async () => 42);
    owner.remove('gmail:a');
    await expect(queued).rejects.toThrow('source-disconnected');
    first.resolve();
    await active;
    await expect(sibling).resolves.toBe(42);
    expect(invoked).toBe(false);
  });
  it('queues an automatic metadata check behind a file batch instead of treating files as a check', async () => {
    const owner = new SourceSyncCoordinator(),
      release = deferred<void>();
    const files = owner.run('gmail:a', 'google', { priority: 'boot', phase: 'files' }, () => release.promise);
    let checked = false;
    const metadata = owner.run('gmail:a', 'google', { priority: 'automatic', phase: 'metadata' }, async () => {
      checked = true;
      return 'checked';
    });
    expect(checked).toBe(false);
    release.resolve();
    await files;
    await expect(metadata).resolves.toBe('checked');
    expect(checked).toBe(true);
  });

  it('joins repeated automatic ticks queued behind a user run into one operation', async () => {
    const owner = new SourceSyncCoordinator(),
      first = deferred<string>();
    const manual = owner.run('gmail:a', 'google', { priority: 'manual', phase: 'files' }, () => first.promise);
    let operations = 0;
    const one = owner.run('gmail:a', 'google', { priority: 'automatic', phase: 'metadata' }, async () => {
      operations++;
      return 'checked';
    });
    const two = owner.run('gmail:a', 'google', { priority: 'automatic', phase: 'metadata' }, async () => {
      operations++;
      return 'duplicate';
    });
    first.resolve('files');
    await manual;
    await expect(one).resolves.toBe('checked');
    await expect(two).resolves.toBe('checked');
    expect(operations).toBe(1);
  });
  it('runs boot work before automatic work on a busy lane', async () => {
    const owner = new SourceSyncCoordinator(),
      first = deferred<void>(),
      order: string[] = [];
    const active = owner.run('x', 'local', { priority: 'manual' }, () => first.promise);
    const auto = owner.run('y', 'local', { priority: 'automatic' }, async () => {
      order.push('automatic');
    });
    const boot = owner.run('z', 'local', { priority: 'boot' }, async () => {
      order.push('boot');
    });
    first.resolve();
    await active;
    await Promise.all([auto, boot]);
    expect(order).toEqual(['boot', 'automatic']);
  });
  it('rejects an operation that throws synchronously and frees its lane', async () => {
    const owner = new SourceSyncCoordinator();
    await expect(
      owner.run('x', 'local', { priority: 'manual' }, () => {
        throw new Error('spawn failed');
      }),
    ).rejects.toThrow('spawn failed');
    await expect(owner.run('x', 'local', { priority: 'manual' }, async () => 'next')).resolves.toBe('next');
  });
  it('drops queued work for every account under a prefix only (Apple Contacts quiesce)', async () => {
    const owner = new SourceSyncCoordinator(),
      first = deferred<void>();
    const active = owner.run('apple-contacts:a', 'local', { priority: 'boot' }, () => first.promise);
    const queued = owner.run('apple-contacts:a', 'local', { priority: 'manual' }, async () => 'contacts');
    const other = owner.run(storeExecutionKey('apple-mail'), 'local', { priority: 'manual' }, async () => 'mail');
    owner.removePrefix('apple-contacts:');
    await expect(queued).rejects.toThrow('source-disconnected');
    first.resolve();
    await active;
    await expect(other).resolves.toBe('mail');
  });
  it('keys every source to its own exclusion and lane', () => {
    const account = { id: 'acct', key: 'k', generation: 1 };
    const browser = {
      endpoint: 'ws://127.0.0.1:1/devtools/browser/none',
      account: { provider: 'google' as const, accountKey: 'k' },
      origins: PROVIDER_ORIGINS.google,
    };
    expect(backfillExecutionKey({ kind: 'google-contacts', sourceAccount: account, browser })).toEqual({
      key: 'google-contacts:acct',
      lane: 'google:acct',
    });
    expect(
      backfillExecutionKey({
        kind: 'apple-contacts',
        sourceModel: { accountId: 'acct', generation: 1 },
        browser: { ...browser, account: { provider: 'apple', accountKey: 'k' }, origins: PROVIDER_ORIGINS.apple },
      }),
    ).toEqual({ key: 'apple-contacts:acct', lane: 'local' });
    expect(
      backfillExecutionKey({
        kind: 'imessage',
        sourceAccount: account,
        binaryPath: '/i',
        chatDbPath: '/c',
        attachmentsRoot: '/a',
      }),
    ).toEqual({ key: 'imessage:acct', lane: 'local' });
  });
  it("keys a Mail or Notes store run with the scheduler's one store key, so remove() drops it without a prefix", async () => {
    const mail = (accountKey: string) =>
      backfillExecutionKey({
        kind: 'apple-mail',
        workDomains: [],
        sourceModel: { activate: false, controlGeneration: 1, step: 'files' },
        browser: { endpoint: '', account: { provider: 'apple', accountKey }, origins: PROVIDER_ORIGINS.apple },
      });
    const notes = backfillExecutionKey({
      kind: 'apple-notes',
      sourceModel: { activate: false, controlGeneration: 1 },
      browser: {
        endpoint: '',
        account: { provider: 'apple', accountKey: 'me@icloud.example' },
        origins: PROVIDER_ORIGINS.apple,
      },
    });
    // Whatever Apple Account the run reads, it is the store's one key.
    expect(mail('me@icloud.example')).toEqual({
      key: storeExecutionKey('apple-mail'),
      lane: 'mail-files:apple-mail-store',
    });
    expect(mail('other@icloud.example').key).toBe(storeExecutionKey('apple-mail'));
    expect(notes).toEqual({ key: storeExecutionKey('apple-notes'), lane: 'local' });
    expect(storeExecutionKey('apple-mail')).not.toBe(storeExecutionKey('apple-notes'));

    const owner = new SourceSyncCoordinator(),
      first = deferred<void>();
    const active = owner.run(mail('me@icloud.example').key, 'local', { priority: 'boot' }, () => first.promise);
    let invoked = false;
    const queued = owner.run(
      mail('other@icloud.example').key,
      'local',
      { priority: 'automatic', phase: 'files' },
      async () => {
        invoked = true;
      },
    );
    const other = owner.run(notes.key, 'local', { priority: 'manual' }, async () => 'notes');
    owner.remove(storeExecutionKey('apple-mail'));
    await expect(queued).rejects.toThrow('source-disconnected');
    first.resolve();
    await active;
    await expect(other).resolves.toBe('notes');
    expect(invoked).toBe(false);
  });
});

describe('WhatsApp lanes (add-whatsapp-source)', () => {
  const account = { id: 'wa', key: 'whatsapp:+14155552699', generation: 1 };
  const spec = (step: 'messages' | 'history' | 'files') => ({
    kind: 'whatsapp' as const,
    sourceAccount: account,
    browser: {
      endpoint: '',
      account: { provider: 'whatsapp' as const, accountKey: account.key },
      origins: PROVIDER_ORIGINS.whatsapp,
    },
    storeDir: '/s',
    storeEpoch: 'e',
    ownJid: '14155552699@s.whatsapp.net',
    backfillDays: 365,
    step,
  });
  it('keys checks and history on the WhatsApp lane and downloads on their own', () => {
    expect(backfillExecutionKey(spec('messages'))).toEqual({ key: 'whatsapp:wa', lane: 'whatsapp' });
    expect(backfillExecutionKey(spec('history'))).toEqual({ key: 'whatsapp:wa', lane: 'whatsapp' });
    expect(backfillExecutionKey(spec('files'))).toEqual({ key: 'whatsapp:files:wa', lane: 'whatsapp-files' });
  });
  it('downloads run while an older-history request is still waiting on the phone, and local sources are not held up', async () => {
    const coordinator = new SourceSyncCoordinator();
    let releaseHistory!: () => void;
    const history = coordinator.run(
      'whatsapp:wa',
      'whatsapp',
      { priority: 'boot', phase: 'metadata' },
      () =>
        new Promise<void>((r) => {
          releaseHistory = r;
        }),
    );
    const order: string[] = [];
    await coordinator.run('whatsapp:files:wa', 'whatsapp-files', { priority: 'boot', phase: 'files' }, async () => {
      order.push('download');
    });
    await coordinator.run('imessage:im', 'local', { priority: 'automatic', phase: 'metadata' }, async () => {
      order.push('imessage');
    });
    expect(order).toEqual(['download', 'imessage']);
    releaseHistory();
    await history;
  });
});

describe('obsidian lane (add-obsidian-source D95)', () => {
  it('runs a vault on its own lane, so a long vault check never delays Gmail or a local store', async () => {
    const account = { id: 'v1', key: 'obsidian:/vault', generation: 1 };
    expect(backfillExecutionKey({ kind: 'obsidian', sourceAccount: account })).toEqual({
      key: 'obsidian:v1',
      lane: 'obsidian',
    });
    expect(backfillExecutionKey({ kind: 'obsidian', sourceAccount: account, step: 'relabel' })).toEqual({
      key: 'obsidian:v1',
      lane: 'obsidian',
    });
    const owner = new SourceSyncCoordinator();
    const vault = deferred<string>();
    const order: string[] = [];
    const long = owner.run('obsidian:v1', 'obsidian', { priority: 'automatic' }, async () => {
      order.push('vault');
      return vault.promise;
    });
    const gmail = owner.run('gmail:a', 'google', { priority: 'automatic' }, async () => {
      order.push('gmail');
      return 'gmail';
    });
    const notes = owner.run(storeExecutionKey('apple-notes'), 'local', { priority: 'automatic' }, async () => {
      order.push('notes');
      return 'notes';
    });
    await expect(gmail).resolves.toBe('gmail');
    await expect(notes).resolves.toBe('notes');
    expect(order).toEqual(['vault', 'gmail', 'notes']);
    vault.resolve('done');
    await expect(long).resolves.toBe('done');
  });
});

describe('one lane owner (one-owner-for-sync-lanes)', () => {
  // Only the fields backfillExecutionKey reads; the Record makes a new kind add a spec here.
  const sourceAccount = { id: 'acct', key: 'k', generation: 1 };
  // Teams history runs as TeamsHistoryWork, not as a backfill spec (backfill-protocol.ts).
  const minimal: Record<Exclude<SourceKind, 'teams'>, BackfillSpec> = {
    gmail: { kind: 'gmail', sourceAccount } as BackfillSpec,
    'google-calendar': { kind: 'google-calendar', sourceAccount } as BackfillSpec,
    'google-contacts': { kind: 'google-contacts', sourceAccount } as BackfillSpec,
    'google-drive': { kind: 'google-drive', sourceAccount } as BackfillSpec,
    'apple-mail': { kind: 'apple-mail', sourceModel: { activate: false, controlGeneration: 1 } } as BackfillSpec,
    'apple-notes': { kind: 'apple-notes', sourceModel: { activate: false, controlGeneration: 1 } } as BackfillSpec,
    'apple-calendar': { kind: 'apple-calendar', sourceAccount: { ...sourceAccount, label: null } } as BackfillSpec,
    'apple-contacts': { kind: 'apple-contacts', sourceModel: { accountId: 'acct', generation: 1 } } as BackfillSpec,
    imessage: { kind: 'imessage', sourceAccount } as BackfillSpec,
    whatsapp: { kind: 'whatsapp', sourceAccount, step: 'messages' } as BackfillSpec,
    obsidian: { kind: 'obsidian', sourceAccount },
    slack: { kind: 'slack', sourceAccount, step: 'check' } as BackfillSpec,
    'outlook-mail': { kind: 'outlook-mail', sourceAccount } as BackfillSpec,
  };
  it.each(SOURCE_KINDS.filter((kind) => kind !== 'teams'))(
    'runs a %s spec on the lane the table gives that kind',
    (kind) => {
      expect(backfillExecutionKey(minimal[kind]).lane).toBe(laneQueue(SOURCE_SYNC_LANE[kind], 'acct'));
    },
  );
  it('runs a Google Drive check on its own google queue, per app and account', () => {
    expect(backfillExecutionKey(minimal['google-drive'])).toEqual({ key: 'google-drive:acct', lane: 'google:acct' });
  });
  it('downloads on a dedicated mail lane while metadata continues', async () => {
    const owner = new SourceSyncCoordinator();
    const metadata = { kind: 'gmail', sourceAccount: { id: 'g', key: 'g', generation: 1 } } as BackfillSpec;
    const files = { ...metadata, step: 'files' } as BackfillSpec;
    const a = backfillExecutionKey(metadata);
    const b = backfillExecutionKey(files);
    expect(a.key).toEqual(b.key);
    expect(a.lane).not.toEqual(b.lane);
    let release: () => void = () => {};
    const order: string[] = [];
    const first = owner.run(
      a.key,
      a.lane,
      { priority: 'manual' },
      () =>
        new Promise<void>(
          (r) =>
            (release = () => {
              order.push('metadata');
              r();
            }),
        ),
    );
    const second = owner.run(b.key, b.lane, { priority: 'manual' }, async () => {
      order.push('files');
    });
    await Promise.resolve();
    expect(order).toEqual(['files']);
    release();
    await Promise.all([first, second]);
    expect(order).toEqual(['files', 'metadata']);
  });
  it('runs Slack downloads and Free up space on the slack-files lane, beside its checks (add-slack-source)', () => {
    expect(backfillExecutionKey(minimal.slack)).toEqual({ key: 'slack:acct', lane: 'slack:acct' });
    expect(backfillExecutionKey({ ...minimal.slack, step: 'files' } as BackfillSpec)).toEqual({
      key: 'slack:files:acct',
      lane: 'slack-files:acct',
    });
    expect(backfillExecutionKey({ ...minimal.slack, step: 'free-files' } as BackfillSpec)).toEqual({
      key: 'slack:files:acct',
      lane: 'slack-files:acct',
    });
  });
  it('runs Slack custom emoji runs on the slack-emoji lane, beside checks and downloads', () => {
    for (const step of ['emoji', 'emoji-files'] as const)
      expect(backfillExecutionKey({ ...minimal.slack, step } as BackfillSpec)).toEqual({
        key: 'slack:emoji:acct',
        lane: 'slack-emoji:acct',
      });
  });
  it("keeps its own lane for a run that is not a source kind's own", () => {
    expect(backfillExecutionKey({ ...minimal.whatsapp, step: 'files' } as BackfillSpec)).toEqual({
      key: 'whatsapp:files:acct',
      lane: 'whatsapp-files',
    });
  });
});

// Value: protects=Slack workspaces run on their own queues, so one workspace's long first import never holds up another's sign-in or 30 s check; fails_when=the Slack lane is shared again (one operation for every workspace) or a workspace's own operations stop serializing; why_new=Slack lanes were one queue for every workspace; seam=none
describe('Slack lanes are one queue per workspace (add-slack-source)', () => {
  const spec = (id: string, step: 'check' | 'catalog' | 'suggest' | 'files' | 'free-files') =>
    ({ kind: 'slack', sourceAccount: { id, key: `slack:T:${id}`, generation: 1 }, step }) as BackfillSpec;
  const run = (
    owner: SourceSyncCoordinator,
    s: BackfillSpec,
    priority: 'boot' | 'manual' | 'automatic',
    op: () => Promise<string>,
  ) => {
    const { key, lane } = backfillExecutionKey(s);
    return owner.run(key, lane, { priority }, op);
  };

  it("keys each workspace's checks, picker reads and downloads to its own queue, derived from the kind's lane name", () => {
    for (const step of ['check', 'catalog', 'suggest'] as const)
      expect(backfillExecutionKey(spec('a', step))).toEqual({ key: 'slack:a', lane: `${SOURCE_SYNC_LANE.slack}:a` });
    expect(backfillExecutionKey(spec('b', 'files'))).toEqual({ key: 'slack:files:b', lane: 'slack-files:b' });
    expect(() => laneQueue('slack', undefined)).toThrow();
    // Google is one queue per app and account; every other lane stays one queue for all its accounts.
    expect(laneQueue('google', 'a')).toBe('google:a');
    expect(() => laneQueue('google', undefined)).toThrow();
    for (const lane of ['local', 'microsoft', 'whatsapp', 'whatsapp-files', 'obsidian'] as const)
      expect(laneQueue(lane, 'a')).toBe(lane);
  });

  it("runs two workspaces' checks at the same time", async () => {
    const owner = new SourceSyncCoordinator();
    const a = deferred<string>(),
      b = deferred<string>();
    let running = 0,
      peak = 0;
    const op = (d: { promise: Promise<string> }) => async () => {
      peak = Math.max(peak, ++running);
      const r = await d.promise;
      running--;
      return r;
    };
    const first = run(owner, spec('a', 'check'), 'automatic', op(a));
    const second = run(owner, spec('b', 'check'), 'automatic', op(b));
    expect(peak).toBe(2);
    b.resolve('b');
    a.resolve('a');
    await expect(Promise.all([first, second])).resolves.toEqual(['a', 'b']);
  });

  it("a second workspace's sign-in catalog read does not wait behind another workspace's running import", async () => {
    const owner = new SourceSyncCoordinator();
    const longImport = deferred<string>();
    const active = run(owner, spec('a', 'check'), 'boot', () => longImport.promise);
    await expect(run(owner, spec('b', 'catalog'), 'boot', async () => 'catalog')).resolves.toBe('catalog');
    longImport.resolve('import');
    await expect(active).resolves.toBe('import');
  });

  it("one workspace's check and picker read still run one after the other, its downloads beside them", async () => {
    const owner = new SourceSyncCoordinator();
    const check = deferred<string>();
    const order: string[] = [];
    const active = run(owner, spec('a', 'check'), 'boot', async () => {
      order.push('check');
      return check.promise;
    });
    const picker = run(owner, spec('a', 'suggest'), 'manual', async () => {
      order.push('suggest');
      return 'suggest';
    });
    await expect(
      run(owner, spec('a', 'files'), 'boot', async () => {
        order.push('files');
        return 'files';
      }),
    ).resolves.toBe('files');
    expect(order).toEqual(['check', 'files']);
    check.resolve('check');
    await expect(Promise.all([active, picker])).resolves.toEqual(['check', 'suggest']);
    expect(order).toEqual(['check', 'files', 'suggest']);
  });

  it('a Disconnect of one workspace drops only its queued work', async () => {
    const owner = new SourceSyncCoordinator();
    const a = deferred<string>(),
      b = deferred<string>();
    const activeA = run(owner, spec('a', 'check'), 'boot', () => a.promise);
    const activeB = run(owner, spec('b', 'check'), 'boot', () => b.promise);
    let invokedA = false;
    const queuedA = run(owner, spec('a', 'catalog'), 'manual', async () => {
      invokedA = true;
      return 'a';
    });
    const queuedB = run(owner, spec('b', 'catalog'), 'manual', async () => 'b-catalog');
    owner.removePrefix('slack:a');
    await expect(queuedA).rejects.toThrow('source-disconnected');
    a.resolve('a');
    b.resolve('b');
    await Promise.all([activeA, activeB]);
    await expect(queuedB).resolves.toBe('b-catalog');
    expect(invokedA).toBe(false);
  });
});

describe('Microsoft accounts share one lane (add-microsoft-outlook-mail)', () => {
  const spec = (id: string, step?: 'metadata' | 'files'): BackfillSpec => ({
    kind: 'outlook-mail',
    sourceAccount: { id, key: `tenant:${id}@outlook.com`, generation: 1 },
    address: `${id}@outlook.com`,
    workDomains: [],
    ...(step ? { step } : {}),
    browser: {
      endpoint: 'ws://127.0.0.1:9/devtools/browser/fixture',
      account: { provider: 'microsoft', accountKey: `tenant:${id}@outlook.com` },
      origins: { signIn: 'http://signin.microsoft.localhost:9', app: {}, siteDataDomains: [] },
    },
  });

  it('keeps Outlook file batches separate from Microsoft metadata', () => {
    expect(backfillExecutionKey(spec('a'))).toEqual({ key: 'outlook-mail:a', lane: 'microsoft' });
    expect(backfillExecutionKey(spec('b', 'files'))).toEqual({
      key: 'outlook-mail:b',
      lane: 'mail-files:outlook-mail:b',
    });
    for (const s of [spec('a'), spec('b', 'metadata'), spec('c', 'files')])
      expect(backfillExecutionKey(s).lane).not.toBe('google');
  });
});
