/**
 * The Gmail compose probe (scripts/probe-gmail-compose.ts, add-gmail-compose task 1.1): it signs in to a REAL Google
 * account and writes drafts there, so `npm test` never runs it. These tests cover its pure helpers
 * (scripts/lib/gmailComposeProbe.ts): what it prints (key paths and types, never values), how it reads the five
 * booleans from gog's JSON whatever its shape, and that the script refuses to start without its gate flag and the
 * OAuth client, before any consent or network call.
 */
import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  attachmentCount,
  cleanUpDrafts,
  type CleanupPorts,
  type DraftTracking,
  draftIdOf,
  excludesAddress,
  headerOf,
  keptAfterUpdate,
  keyPathTypes,
  markerQuery,
  trackDraftStep,
  trackUpdate,
  draftGone,
  draftIdsOf,
  messageIdsOf,
  probeRefusal,
  stepCommands,
  stopSignalPolicy,
  replyAllCandidate,
  stringAt,
  tailsAfterMarker,
} from '../scripts/lib/gmailComposeProbe';

const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64url');

// Value: protects=the probe's printed output and the validation doc carry key paths and types only, never a
// subject, address, body or id; fails_when=a primitive value or a value-shaped key (an address, an id) reaches the
// output; why_new=task 1.1; seam=keyPathTypes
describe('keyPathTypes', () => {
  it('replaces every value with its type, keyed by path', () => {
    const shape = keyPathTypes({
      id: 'r-123456',
      message: {
        threadId: '18f0abc',
        labelIds: ['DRAFT'],
        payload: { headers: [{ name: 'To', value: 'ana@example.com' }], sizeEstimate: 12 },
      },
      attachments: [],
      deleted: null,
      ok: true,
    });
    expect(shape).toEqual({
      '$.attachments[]': 'empty',
      '$.deleted': 'null',
      '$.id': 'string',
      '$.message.labelIds[]': 'string',
      '$.message.payload.headers[].name': 'string',
      '$.message.payload.headers[].value': 'string',
      '$.message.payload.sizeEstimate': 'number',
      '$.message.threadId': 'string',
      '$.ok': 'boolean',
    });
    expect(JSON.stringify(shape)).not.toMatch(/ana@|r-123456|18f0abc|DRAFT/);
  });

  it('merges the element types of an array and folds value-shaped keys', () => {
    const shape = keyPathTypes({
      parts: [{ size: 1 }, { size: 'x', filename: 'a.pdf' }],
      byAddress: { 'ana@example.com': { n: 1 }, '18f0abc': { n: 2 } },
      '': 1,
    });
    expect(shape['$.parts[].size']).toBe('number|string');
    expect(shape['$.parts[].filename']).toBe('string');
    expect(shape['$.byAddress.{key}.n']).toBe('number');
    expect(shape['$.{key}']).toBe('number');
    expect(JSON.stringify(shape)).not.toMatch(/ana@|18f0abc|a\.pdf/);
  });

  it('describes a bare primitive, an empty object and a top-level array', () => {
    expect(keyPathTypes('secret')).toEqual({ $: 'string' });
    expect(keyPathTypes({})).toEqual({ $: 'object' });
    expect(keyPathTypes([{ id: 'x' }])).toEqual({ '$[].id': 'string' });
  });
});

// Value: protects=the five booleans the compose feature is built on are read the same way whatever JSON envelope gog
// prints (flattened fields, a Draft resource with MIME parts, base64url bodies), and say null rather than guess when
// the evidence is missing; fails_when=a quote or forwarded text that survived an update reads as dropped (or the
// reverse), an attachment count or recipient list is misread, or a missing draft is not read as 404;
// why_new=task 1.1; seam=tailsAfterMarker, keptAfterUpdate, attachmentCount, excludesAddress, draftGone
describe('reading the probe booleans', () => {
  const draftResource = (body: string, extra: Record<string, unknown> = {}): unknown => ({
    id: 'r-1',
    message: {
      id: 'm-1',
      payload: {
        headers: [
          { name: 'Subject', value: 'Re: Plans' },
          { name: 'From', value: 'Me <me@example.com>' },
          { name: 'To', value: 'Ana <ana@example.com>' },
          { name: 'Cc', value: 'bo@example.com, me@example.com' },
        ],
        parts: [{ mimeType: 'text/plain', body: { data: b64(body) } }],
        ...extra,
      },
    },
  });

  it('finds the text after a marker in plain fields and in base64url MIME data', () => {
    expect(tailsAfterMarker({ body: 'probe-a\n\nOn Tue, Ana wrote:\n> see you at noon' }, 'probe-a')).toEqual([
      'On Tue, Ana wrote: see you at noon',
    ]);
    expect(tailsAfterMarker(draftResource('probe-a\r\n> see you at noon'), 'probe-a')).toEqual(['see you at noon']);
    expect(tailsAfterMarker({ body: 'no marker here' }, 'probe-a')).toBeNull();
    expect(tailsAfterMarker({ body: 'probe-a' }, 'probe-a')).toEqual([]);
  });

  it('strips markup so an HTML body compares with its plain text', () => {
    expect(
      tailsAfterMarker({ html: '<p>probe-a</p><blockquote>see&nbsp;you <b>at</b> noon</blockquote>' }, 'probe-a'),
    ).toEqual(['see you at noon']);
  });

  it('says kept only when the text after the first marker is still there after the update', () => {
    const before = tailsAfterMarker(draftResource('probe-a\n> see you at noon'), 'probe-a');
    expect(keptAfterUpdate(before, tailsAfterMarker(draftResource('probe-b\n> see you at noon'), 'probe-b'))).toBe(
      true,
    );
    expect(keptAfterUpdate(before, tailsAfterMarker(draftResource('probe-b'), 'probe-b'))).toBe(false);
    // Nothing to keep, or no sight of the update's own text: not observed, never a guess.
    expect(keptAfterUpdate([], ['x'])).toBeNull();
    expect(keptAfterUpdate(null, ['x'])).toBeNull();
    expect(keptAfterUpdate(before, null)).toBeNull();
  });

  it('counts attachments by distinct file name across representations', () => {
    expect(
      attachmentCount({
        attachments: [{ filename: 'a.pdf' }, { filename: 'b.png' }],
        message: { payload: { parts: [{ filename: '' }, { filename: 'a.pdf' }, { filename: 'b.png' }] } },
      }),
    ).toBe(2);
    expect(attachmentCount(draftResource('x'))).toBe(0);
  });

  it("reads To and Cc from headers or flattened fields, and checks the account's own address", () => {
    expect(excludesAddress(draftResource('x'), 'ME@example.com')).toBe(false);
    expect(excludesAddress({ to: ['ana@example.com'], cc: 'bo@example.com' }, 'me@example.com')).toBe(true);
    expect(excludesAddress({ to: [{ email: 'me@example.com' }] }, 'me@example.com')).toBe(false);
    // From alone is not a recipient.
    expect(excludesAddress({ from: 'me@example.com', to: 'ana@example.com' }, 'me@example.com')).toBe(true);
    expect(excludesAddress({ id: 'r-1' }, 'me@example.com')).toBeNull();
  });

  it('reads a sent draft as gone on 404, still there on success, and not observed on any other failure', () => {
    // gog's exit codes: 5 is not_found, 4 auth_required.
    expect(
      draftGone({ code: 5, stdout: '', stderr: 'Google API error (404 notFound): Requested entity was not found.' }),
    ).toBe(true);
    expect(draftGone({ code: 1, stdout: JSON.stringify({ error: { code: 404 } }), stderr: '' })).toBe(true);
    expect(draftGone({ code: 0, stdout: '{"id":"r-1"}', stderr: '' })).toBe(false);
    expect(draftGone({ code: 4, stdout: '', stderr: 'Google API error (401 authError): bad token' })).toBeNull();
    expect(draftGone({ code: 2, stdout: '', stderr: 'unknown flag' })).toBeNull();
  });
});

// Value: protects=the probe addresses its steps to the right drafts and messages whatever gog's envelope, and only
// replies-all on a message where the account and someone else were recipients; fails_when=an id or header is read
// from the wrong field, or a message without another recipient is chosen for reply-all; why_new=task 1.1;
// seam=draftIdOf, messageIdsOf, headerOf, stringAt, replyAllCandidate
describe('finding ids and headers', () => {
  it('reads the draft id from a Draft resource, a flattened result or a wrapper', () => {
    expect(draftIdOf({ id: 'r-1', message: { id: 'm-1' } })).toBe('r-1');
    expect(draftIdOf({ draftId: 'r-2', messageId: 'm-2' })).toBe('r-2');
    expect(draftIdOf({ draft: { id: 'r-3', message: { id: 'm-3' } } })).toBe('r-3');
    expect(draftIdOf({ messageId: 'm-4' })).toBeNull();
    expect(draftIdOf(null)).toBeNull();
  });

  it('reads message ids from a list result and nested strings by key', () => {
    expect(messageIdsOf({ messages: [{ id: 'm-1', threadId: 't' }, { id: 'm-2' }, { nope: 1 }] })).toEqual([
      'm-1',
      'm-2',
    ]);
    expect(messageIdsOf({ result: { messages: [{ id: 'm-3' }] } })).toEqual(['m-3']);
    expect(messageIdsOf({})).toEqual([]);
    expect(
      draftIdsOf({ drafts: [{ id: 'r-1', message: { id: 'm-1' } }, { id: 'r-2' }], resultSizeEstimate: 2 }),
    ).toEqual(['r-1', 'r-2']);
    expect(draftIdsOf({ resultSizeEstimate: 0 })).toEqual([]);
    expect(stringAt({ result: { emailAddress: 'me@example.com' } }, 'emailAddress')).toBe('me@example.com');
    expect(stringAt({ emailAddress: 3 }, 'emailAddress')).toBeNull();
  });

  it('reads a header from a headers list or a flattened field, case-insensitively', () => {
    expect(headerOf({ payload: { headers: [{ name: 'subject', value: 'Re: Plans' }] } }, 'Subject')).toBe('Re: Plans');
    expect(headerOf({ subject: 'Plans' }, 'Subject')).toBe('Plans');
    expect(headerOf({ id: 'x' }, 'Subject')).toBeNull();
  });

  it('chooses for reply-all only a message the account received beside another recipient', () => {
    const self = 'me@example.com';
    expect(replyAllCandidate({ from: 'ana@example.com', to: 'Me <ME@example.com>', cc: 'bo@example.com' }, self)).toBe(
      true,
    );
    expect(replyAllCandidate({ from: 'ana@example.com', to: 'me@example.com, bo@example.com', cc: null }, self)).toBe(
      true,
    );
    expect(replyAllCandidate({ from: 'ana@example.com', to: 'me@example.com', cc: null }, self)).toBe(false);
    expect(replyAllCandidate({ from: 'ana@example.com', to: 'list@example.com', cc: 'bo@example.com' }, self)).toBe(
      false,
    );
    expect(replyAllCandidate({ from: 'me@example.com', to: 'me@example.com', cc: 'bo@example.com' }, self)).toBe(false);
  });
});

// Value: protects=each gog process may run only the command it was started for, so the one send is possible only in
// the send step and the drafts.list passthrough only in cleanup; fails_when=a step's command list widens, send or
// drafts.list leaks into another step, or an unlisted command runs; why_new=task 1.1 review; seam=stepCommands
describe('stepCommands', () => {
  it('enables exactly the command a step runs', () => {
    expect(stepCommands(['gmail', 'drafts', 'send', 'r-1'], 'probe')).toEqual(['gmail.drafts.send']);
    expect(stepCommands(['gmail', 'drafts', 'reply-all', 'm-1', '--body-file', '-'], 'probe')).toEqual([
      'gmail.drafts.reply-all',
    ]);
    expect(stepCommands(['api', 'call', 'gmail', 'v1', 'users.getProfile', '--params', '{}'], 'probe')).toEqual([
      'api.call',
      'api.gmail.users.getprofile',
    ]);
    expect(stepCommands(['api', 'call', 'gmail', 'v1', 'users.drafts.list', '--params', '{}'], 'cleanup')).toEqual([
      'api.call',
      'api.gmail.users.drafts.list',
    ]);
    expect(stepCommands(['gmail', 'drafts', 'delete', 'r-1', '--force'], 'cleanup')).toEqual(['gmail.drafts.delete']);
  });

  it('refuses a command outside its phase', () => {
    expect(() => stepCommands(['api', 'call', 'gmail', 'v1', 'users.drafts.list'], 'probe')).toThrow();
    expect(() => stepCommands(['gmail', 'drafts', 'send', 'r-1'], 'cleanup')).toThrow();
    expect(() => stepCommands(['api', 'call', 'gmail', 'v1', 'users.messages.trash'], 'probe')).toThrow();
    expect(() => stepCommands(['gmail', 'send'], 'probe')).toThrow();
    expect(() => stepCommands(['api', 'call', 'drive', 'v3', 'files.list'], 'probe')).toThrow();
  });
});

// Value: protects=cleanup is all that stands between the probe and drafts left in the owner's real mailbox: it deletes
// exactly the probe's own drafts, finds the ones it lost by marker, never deletes a search hit it cannot vouch for, and
// says which drafts may remain; fails_when=a branch deletes more than one search hit or another draft id, a draft known
// to exist goes unreported, a failed step's possible draft goes unnoted, or a draft's later body is not searched;
// why_new=task 1.1 review round 3 (R15); seam=markerQuery, trackDraftStep, trackUpdate, cleanUpDrafts
describe('draft cleanup', () => {
  const fakes = (opts: { search?: Array<string[] | null>; remove?: Record<string, boolean[]> }) => {
    const searches: string[][] = [];
    const removed: string[] = [];
    const warnings: string[] = [];
    const waits: number[] = [];
    const searchAnswers = [...(opts.search ?? [])];
    const removeAnswers = Object.fromEntries(Object.entries(opts.remove ?? {}).map(([k, v]) => [k, [...v]]));
    const ports: CleanupPorts = {
      search: async (markers) => {
        searches.push([...markers]);
        const answer = searchAnswers.shift();
        if (answer === undefined) throw new Error('unexpected search');
        return answer;
      },
      remove: async (draftId) => {
        removed.push(draftId);
        return removeAnswers[draftId]?.shift() ?? true;
      },
      wait: async (ms) => {
        waits.push(ms);
      },
      warn: (line) => warnings.push(line),
    };
    return { ports, searches, removed, warnings, waits };
  };
  const tracked = (): DraftTracking => ({ lost: [], toDelete: [] });

  it('quotes each marker and joins them with OR, refusing anything else', () => {
    expect(markerQuery(['probe reply 0a1b2c3d4e5f'])).toBe('"probe reply 0a1b2c3d4e5f"');
    expect(markerQuery(['probe reply aa', 'probe reply update bb'])).toBe(
      '"probe reply aa" OR "probe reply update bb"',
    );
    expect(() => markerQuery([])).toThrow();
    expect(() => markerQuery(['probe" OR in:drafts "x'])).toThrow();
    expect(() => markerQuery(['in:drafts'])).toThrow();
  });

  it('tracks a step by its outcome: an id to delete, else a lost draft (made only on exit 0)', () => {
    const t = tracked();
    expect(
      trackDraftStep(t, { step: 'drafts reply', marker: 'probe reply aa', ok: true, json: { id: 'r-1', message: {} } }),
    ).toBe('r-1');
    expect(
      trackDraftStep(t, { step: 'drafts forward', marker: 'probe forward bb', ok: true, json: { nope: 1 } }),
    ).toBeNull();
    expect(trackDraftStep(t, { step: 'drafts create', marker: 'probe create cc', ok: false, json: null })).toBeNull();
    trackUpdate(t, 'r-1', 'probe reply update dd');
    trackUpdate(t, 'r-unknown', 'probe x ee');
    expect(t.toDelete).toEqual([
      { step: 'drafts reply', markers: ['probe reply aa', 'probe reply update dd'], draftId: 'r-1' },
    ]);
    expect(t.lost).toEqual([
      { step: 'drafts forward', markers: ['probe forward bb'], made: true },
      { step: 'drafts create', markers: ['probe create cc'], made: false },
    ]);
  });

  it('deletes each tracked draft by its own id and reports nothing when all succeed', async () => {
    const f = fakes({});
    const t = tracked();
    t.toDelete.push(
      { step: 'drafts reply', markers: ['probe a'], draftId: 'r-1' },
      { step: 'drafts forward', markers: ['probe b'], draftId: 'r-2' },
    );
    const facts = await cleanUpDrafts(t, f.ports);
    expect(f.removed).toEqual(['r-1', 'r-2']);
    expect(f.searches).toEqual([]);
    expect(facts).toEqual({
      unparsedDrafts: 0,
      unparsedDraftLeft: 0,
      unconfirmedDraftSteps: 0,
      refusedDeletes: 0,
      cleanupFailures: 0,
    });
    expect(f.warnings).toEqual([]);
  });

  it('after a failed delete: an empty search means gone, nothing reported', async () => {
    const f = fakes({ search: [[]], remove: { 'r-1': [false] } });
    const t = tracked();
    t.toDelete.push({ step: 'drafts reply', markers: ['probe a'], draftId: 'r-1' });
    const facts = await cleanUpDrafts(t, f.ports);
    expect(f.removed).toEqual(['r-1']);
    expect(facts.unparsedDraftLeft).toBe(0);
    expect(facts.cleanupFailures).toBe(1);
  });

  it('after a failed delete: a hit on its own id is deleted once more; still failing is reported left', async () => {
    const ok = fakes({ search: [['r-1']], remove: { 'r-1': [false, true] } });
    const t1 = tracked();
    t1.toDelete.push({ step: 'drafts reply', markers: ['probe a', 'probe b'], draftId: 'r-1' });
    expect((await cleanUpDrafts(t1, ok.ports)).unparsedDraftLeft).toBe(0);
    expect(ok.removed).toEqual(['r-1', 'r-1']);
    // One search covers every marker the draft's bodies carried.
    expect(ok.searches).toEqual([['probe a', 'probe b']]);

    const stuck = fakes({ search: [['r-1']], remove: { 'r-1': [false, false] } });
    const t2 = tracked();
    t2.toDelete.push({ step: 'drafts reply', markers: ['probe a'], draftId: 'r-1' });
    expect((await cleanUpDrafts(t2, stuck.ports)).unparsedDraftLeft).toBe(1);
    expect(stuck.warnings.join('\n')).toMatch(/drafts reply.*"probe a"/);
  });

  it('after a failed delete: a failed search is reported left, and a hit on another id is refused', async () => {
    const failed = fakes({ search: [null], remove: { 'r-1': [false] } });
    const t1 = tracked();
    t1.toDelete.push({ step: 'drafts reply', markers: ['probe a'], draftId: 'r-1' });
    const facts1 = await cleanUpDrafts(t1, failed.ports);
    expect(facts1.unparsedDraftLeft).toBe(1);
    expect(facts1.cleanupFailures).toBe(2);

    const other = fakes({ search: [['r-9']], remove: { 'r-1': [false] } });
    const t2 = tracked();
    t2.toDelete.push({ step: 'drafts reply', markers: ['probe a'], draftId: 'r-1' });
    const facts2 = await cleanUpDrafts(t2, other.ports);
    expect(other.removed).toEqual(['r-1']);
    expect(facts2.refusedDeletes).toBe(1);
    expect(other.warnings.join('\n')).toMatch(/deleting none/);
  });

  it('finds a lost draft by marker (after one retry) and deletes that single hit', async () => {
    const f = fakes({ search: [[], ['r-5']] });
    const t = tracked();
    t.lost.push({ step: 'drafts forward', markers: ['probe f'], made: true });
    const facts = await cleanUpDrafts(t, f.ports);
    expect(f.waits).toHaveLength(1);
    expect(f.removed).toEqual(['r-5']);
    expect(facts).toMatchObject({ unparsedDrafts: 1, unparsedDraftLeft: 0 });
  });

  it('refuses to delete when a lost draft search finds more than one draft', async () => {
    const f = fakes({ search: [['r-5', 'r-6']] });
    const t = tracked();
    t.lost.push({ step: 'drafts forward', markers: ['probe f'], made: true });
    const facts = await cleanUpDrafts(t, f.ports);
    expect(f.removed).toEqual([]);
    expect(facts.refusedDeletes).toBe(1);
  });

  it('counts a made draft that is never found as left, and notes a failed step that may have made one', async () => {
    const f = fakes({ search: [[], [], null] });
    const t = tracked();
    t.lost.push(
      { step: 'drafts forward', markers: ['probe f'], made: true },
      { step: 'drafts create', markers: ['probe c'], made: false },
    );
    const facts = await cleanUpDrafts(t, f.ports);
    expect(f.removed).toEqual([]);
    expect(facts).toMatchObject({ unparsedDrafts: 1, unparsedDraftLeft: 1, unconfirmedDraftSteps: 1 });
    expect(f.warnings.filter((w) => w.includes('drafts create'))).toHaveLength(1);
  });

  it('notes once a failed step whose searches find nothing (Gmail search may lag)', async () => {
    const f = fakes({ search: [[], []] });
    const t = tracked();
    t.lost.push({ step: 'drafts create', markers: ['probe c'], made: false });
    const facts = await cleanUpDrafts(t, f.ports);
    expect(facts).toMatchObject({ unparsedDraftLeft: 0, unconfirmedDraftSteps: 1 });
    expect(f.warnings).toHaveLength(1);
    expect(f.warnings[0]).toMatch(/drafts create.*"probe c"/);
  });

  it('keeps going when a port throws', async () => {
    const f = fakes({});
    f.ports.remove = async (id) => {
      f.removed.push(id);
      if (id === 'r-1') throw new Error('spawn');
      return true;
    };
    f.ports.search = async () => {
      throw new Error('spawn');
    };
    const t = tracked();
    t.toDelete.push(
      { step: 'a', markers: ['probe a'], draftId: 'r-1' },
      { step: 'b', markers: ['probe b'], draftId: 'r-2' },
    );
    const facts = await cleanUpDrafts(t, f.ports);
    expect(f.removed).toEqual(['r-1', 'r-2']);
    expect(facts).toMatchObject({ unparsedDraftLeft: 1, cleanupFailures: 2 });
  });
});

// Value: protects=one Ctrl-C under `npm run` (which arrives as two SIGINTs: npm forwards it on top of the process
// group's delivery) stops the probe AND still deletes its drafts, revokes the grant and removes GOG_HOME;
// fails_when=a repeat signal inside the grace window force-exits, or a deliberate later or third signal no longer
// does; why_new=task 1.1 review round 2; seam=stopSignalPolicy
describe('stopSignalPolicy', () => {
  it('stops on the first signal and ignores a repeat in quick succession', () => {
    const onSignal = stopSignalPolicy(2_000);
    expect(onSignal(10_000)).toBe('stop');
    expect(onSignal(10_005)).toBe('ignore');
  });

  it('forces only on a signal after the grace window, or on a third signal', () => {
    const later = stopSignalPolicy(2_000);
    expect(later(10_000)).toBe('stop');
    expect(later(12_001)).toBe('force');
    const third = stopSignalPolicy(2_000);
    expect(third(10_000)).toBe('stop');
    expect(third(10_001)).toBe('ignore');
    expect(third(10_500)).toBe('force');
  });
});

// Value: protects=the probe never opens Google consent or writes a draft by accident; fails_when=the gate flag or the
// OAuth client check is dropped or moved after consent, or --help does more than print; why_new=task 1.1;
// seam=probeRefusal and the script run through its npm form (vite-node … --)
describe('the probe refuses to start', () => {
  it('without the gate flag, then without the OAuth client', () => {
    expect(probeRefusal([], 'id', 'secret')).toMatch(/--yes-real-account/);
    expect(probeRefusal(['--yes-real-account'], undefined, 'secret')).toMatch(/BRIEF_GMAIL_OAUTH_CLIENT_ID/);
    expect(probeRefusal(['--yes-real-account'], 'id', '')).toMatch(/BRIEF_GMAIL_OAUTH_CLIENT_SECRET/);
    expect(probeRefusal(['--yes-real-account'], 'id', 'secret')).toBeNull();
  });

  const viteNode = resolve('node_modules', 'vite-node', 'vite-node.mjs');
  const probe = resolve('scripts', 'probe-gmail-compose.ts');
  // A child outside Vitest whose OAuth client is set EMPTY: process.loadEnvFile fills only missing keys, so a .env
  // holding the real client cannot reach the child, and no refusal can turn into a consent. A second fence: its gog
  // binary does not exist, which the probe also refuses before consent.
  const run = (args: string[], client: { id: string; secret: string } = { id: '', secret: '' }) => {
    const dir = mkdtempSync(join(tmpdir(), 'brief-gmail-compose-probe-'));
    try {
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('VITEST')));
      return spawnSync(process.execPath, [viteNode, probe, '--', ...args], {
        cwd: resolve('.'),
        env: {
          ...env,
          HOME: dir,
          USERPROFILE: dir,
          APPDATA: join(dir, 'AppData', 'Roaming'),
          LOCALAPPDATA: join(dir, 'AppData', 'Local'),
          BRIEF_GMAIL_OAUTH_CLIENT_ID: client.id,
          BRIEF_GMAIL_OAUTH_CLIENT_SECRET: client.secret,
          BRIEF_GOG_BINARY: '/nonexistent',
        },
        encoding: 'utf8',
        timeout: 60_000,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('as a script: exits 2 without the flag, a client or gog, and --help only prints', () => {
    const noFlag = run([]);
    expect(noFlag.status).toBe(2);
    expect(noFlag.stderr).toMatch(/--yes-real-account/);
    const noClient = run(['--yes-real-account']);
    expect(noClient.status).toBe(2);
    expect(noClient.stderr).toMatch(/BRIEF_GMAIL_OAUTH_CLIENT_ID/);
    // Even with a (dummy) client set, a missing gog stops it before consent.
    const noGog = run(['--yes-real-account'], { id: 'dummy-client', secret: 'dummy-secret' });
    expect(noGog.status).toBe(2);
    expect(noGog.stderr).toMatch(/gog is not installed/);
    const help = run(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/probe:gmail-compose -- --yes-real-account/);
    for (const r of [noFlag, noClient, noGog, help])
      expect(`${r.stdout}${r.stderr}`).not.toMatch(/consent in your browser/);
  }, 120_000);
});
