/**
 * Pure helpers of the Gmail compose probe (scripts/probe-gmail-compose.ts, add-gmail-compose task 1.1). The probe
 * runs on import (its npm form, `vite-node <script> --`, does not name the script as the entry), so everything a
 * test needs lives here instead.
 *
 * gog's JSON envelope for the draft commands is exactly what the probe exists to learn, so every reader below is
 * shape-agnostic: it walks the whole document by key, and says null (not observed) rather than guess.
 */
import { classifyGogFailure, type GogRunResult } from '../../src/connectors/gmail/gog-client';

export const PROBE_GATE = '--yes-real-account';

export const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';

/**
 * The only commands the probe's gog may run, per phase; names checked against gog v0.40.0. Each process is started
 * with just the command(s) its own step runs (`stepCommands`), so `gmail.drafts.send` is enabled only for the send
 * step and the `users.drafts.list` passthrough only for cleanup. gog refuses a Discovery method that is not listed
 * even when `api.call` is enabled.
 */
export const PROBE_GOG_COMMANDS = {
  probe: [
    'api.call',
    'api.gmail.users.getprofile',
    'api.gmail.users.messages.list',
    'api.gmail.users.messages.get',
    'gmail.drafts.create',
    'gmail.drafts.update',
    'gmail.drafts.reply',
    'gmail.drafts.reply-all',
    'gmail.drafts.forward',
    'gmail.drafts.get',
    'gmail.drafts.send',
  ],
  /** Deleting the probe's drafts, and finding by marker one whose id a draft command's output did not show. */
  cleanup: ['api.call', 'api.gmail.users.drafts.list', 'gmail.drafts.delete'],
} as const satisfies Record<string, readonly string[]>;

export type ProbePhase = keyof typeof PROBE_GOG_COMMANDS;

/**
 * The `--enable-commands-exact` list for one gog invocation: `api call gmail v1 <method>` needs `api.call` and
 * `api.gmail.<method>` (lowercase, as gog names Discovery methods), `gmail drafts <verb>` needs `gmail.drafts.<verb>`.
 * Throws for anything else, or for a command outside the phase's list.
 */
export function stepCommands(args: readonly string[], phase: ProbePhase): string[] {
  const [group, verb, service, , method] = args;
  let commands: string[] | null = null;
  if (group === 'api' && verb === 'call' && service === 'gmail' && method) {
    commands = ['api.call', `api.gmail.${method.toLowerCase()}`];
  } else if (group === 'gmail' && verb === 'drafts' && service) {
    commands = [`gmail.drafts.${service}`];
  }
  const allowed: readonly string[] = PROBE_GOG_COMMANDS[phase];
  if (!commands || commands.some((c) => !allowed.includes(c)))
    throw Object.assign(new Error('command outside the probe list'), { code: 'COMMAND_NOT_ALLOWED' });
  return commands;
}

export const PROBE_USAGE = `Gmail compose probe (add-gmail-compose task 1.1)

  npm run probe:gmail-compose -- --yes-real-account

Opens Google consent for gmail.readonly, gmail.compose, openid and email (needs gmail.compose on the Cloud
project's OAuth consent screen), keeps the tokens in memory only and revokes the grant at the end. With a
temporary GOG_HOME it creates reply, forward and reply-all drafts on received mail (never sent; deleted at the
end), and sends ONE draft addressed only to the account's own address. It prints each step's JSON as key paths
and types, never values, plus six booleans. Paste the output into docs/validation/gmail-compose.md.`;

/** How long after the first stop signal a repeat is taken as the same Ctrl-C. */
export const STOP_SIGNAL_GRACE_MS = 2_000;

export type StopSignalAction = 'stop' | 'ignore' | 'force';

/**
 * What each SIGINT/SIGTERM does. The first stops the probe, which still cleans up. Under `npm run` one Ctrl-C arrives
 * as two SIGINTs (npm forwards it on top of the process group's delivery), so a repeat within `graceMs` of the first
 * is ignored; a signal after that, or a third signal, forces an exit without cleanup.
 */
export function stopSignalPolicy(graceMs: number = STOP_SIGNAL_GRACE_MS): (nowMs: number) => StopSignalAction {
  let first: number | null = null;
  let count = 0;
  return (nowMs) => {
    count += 1;
    if (first === null) {
      first = nowMs;
      return 'stop';
    }
    return count >= 3 || nowMs - first > graceMs ? 'force' : 'ignore';
  };
}

/** Why the probe will not start, or null when it may. Checked before any consent or network call. */
export function probeRefusal(
  args: readonly string[],
  clientId: string | undefined,
  clientSecret: string | undefined,
): string | null {
  if (!args.includes(PROBE_GATE))
    return `[probe] refused: this signs in to a REAL Google account, writes drafts there and sends one message to the account itself; pass ${PROBE_GATE} to run it.`;
  if (!clientId) return '[probe] refused: BRIEF_GMAIL_OAUTH_CLIENT_ID is not set (.env).';
  if (!clientSecret) return '[probe] refused: BRIEF_GMAIL_OAUTH_CLIENT_SECRET is not set (.env).';
  return null;
}

// ─── shapes ────────────────────────────────────────────────────────────────

/** A key that names a field; anything else (an address, an id, an empty key) prints as `{key}`. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A JSON value as its key paths, each mapped to its type: `$.message.payload.headers[].name: string`. Array elements
 * share one `[]` path whose types are merged (`number|string`); an empty array is `empty`, an empty object `object`.
 * Keys fail closed: one that does not read as a field name becomes `{key}`, so a value-shaped key never prints.
 */
export function keyPathTypes(value: unknown): Record<string, string> {
  const types = new Map<string, Set<string>>();
  const add = (path: string, type: string): void => {
    const set = types.get(path) ?? new Set<string>();
    set.add(type);
    types.set(path, set);
  };
  const walk = (node: unknown, path: string): void => {
    if (node === null) return add(path, 'null');
    if (Array.isArray(node)) {
      if (node.length === 0) return add(`${path}[]`, 'empty');
      for (const item of node) walk(item, `${path}[]`);
      return;
    }
    if (isRecord(node)) {
      const entries = Object.entries(node);
      if (entries.length === 0) return add(path, 'object');
      for (const [key, child] of entries) walk(child, `${path}.${FIELD_NAME.test(key) ? key : '{key}'}`);
      return;
    }
    add(path, typeof node);
  };
  walk(value, '$');
  return Object.fromEntries(
    [...types.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([path, set]) => [path, [...set].sort().join('|')]),
  );
}

// ─── walking gog's JSON ────────────────────────────────────────────────────

/** Every record in the document, depth first. */
function records(value: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) for (const item of value) records(item, out);
  else if (isRecord(value)) {
    out.push(value);
    for (const child of Object.values(value)) records(child, out);
  }
  return out;
}

/** The first string anywhere in the document under `key`. */
export function stringAt(value: unknown, key: string): string | null {
  for (const rec of records(value)) {
    const found = rec[key];
    if (typeof found === 'string') return found;
  }
  return null;
}

/** A header's value, from a Gmail `headers: [{ name, value }]` list or a flattened field, case-insensitively. */
export function headerOf(value: unknown, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const rec of records(value)) {
    if (typeof rec.name === 'string' && rec.name.toLowerCase() === wanted && typeof rec.value === 'string')
      return rec.value;
  }
  for (const rec of records(value)) {
    for (const [key, field] of Object.entries(rec))
      if (key.toLowerCase() === wanted && typeof field === 'string') return field;
  }
  return null;
}

/** The draft id a draft command returned: a Draft resource (`id` + `message`), `draftId`, or either one wrapped. */
export function draftIdOf(value: unknown): string | null {
  for (const rec of records(value)) {
    for (const key of ['draftId', 'draft_id']) if (typeof rec[key] === 'string') return rec[key];
    if (typeof rec.id === 'string' && isRecord(rec.message)) return rec.id;
  }
  for (const rec of records(value)) {
    if (isRecord(rec.draft) && typeof rec.draft.id === 'string') return rec.draft.id;
  }
  return null;
}

/** The `id` of each record in the first `key` array anywhere in the document. */
function idsUnder(value: unknown, key: string): string[] {
  for (const rec of records(value)) {
    const list = rec[key];
    if (Array.isArray(list)) return list.flatMap((m) => (isRecord(m) && typeof m.id === 'string' ? [m.id] : []));
  }
  return [];
}

/** The message ids of a `users.messages.list` result, wherever its `messages` array sits. */
export const messageIdsOf = (value: unknown): string[] => idsUnder(value, 'messages');

/** The draft ids of a `users.drafts.list` result, wherever its `drafts` array sits. */
export const draftIdsOf = (value: unknown): string[] => idsUnder(value, 'drafts');

// ─── text and the update booleans ──────────────────────────────────────────

const BASE64URL = /^[A-Za-z0-9_-]{4,}={0,2}$/;

/** Every string in the document, plus the decoded text of each base64url MIME `data` field. */
function textLeaves(value: unknown): string[] {
  const out: string[] = [];
  const walk = (node: unknown, key: string | null): void => {
    if (typeof node === 'string') {
      out.push(node);
      if ((key === 'data' || key === 'raw') && BASE64URL.test(node))
        out.push(Buffer.from(node, 'base64url').toString('utf8'));
    } else if (Array.isArray(node)) for (const item of node) walk(item, key);
    else if (isRecord(node)) for (const [k, child] of Object.entries(node)) walk(child, k);
  };
  walk(value, null);
  return out;
}

/** Text as compared: markup and entities dropped, quote marks dropped, whitespace collapsed. */
function normalize(text: string): string {
  return text
    .replace(/<[^<>]{0,2000}>/g, ' ')
    .replace(/&(?:[a-z]{2,8}|#\d{1,6});/gi, ' ')
    .replace(/[>\s]+/g, ' ')
    .trim();
}

/**
 * The normalized text after `marker` in every field that holds it (the draft's own words are the marker; what
 * follows is the quote or the forwarded message). Null when no field holds the marker: the shape was not understood.
 */
export function tailsAfterMarker(value: unknown, marker: string): string[] | null {
  const holders = textLeaves(value).filter((text) => text.includes(marker));
  if (holders.length === 0) return null;
  const tails = holders.map((text) => normalize(text.slice(text.indexOf(marker) + marker.length))).filter(Boolean);
  return [...new Set(tails)];
}

/** How much of a tail must survive to count as kept: its opening, enough to be specific. */
const KEPT_PREFIX = 80;

/**
 * Whether the text that followed the first marker (before the update) still follows the update's own marker.
 * Null when there was nothing to keep or the update's text was never seen: not observed.
 */
export function keptAfterUpdate(before: readonly string[] | null, after: readonly string[] | null): boolean | null {
  if (!before || before.length === 0 || !after) return null;
  return before.some((tail) => after.some((text) => text.includes(tail.slice(0, KEPT_PREFIX))));
}

/** The number of distinct attachment file names anywhere in the draft. */
export function attachmentCount(value: unknown): number {
  const names = new Set<string>();
  for (const rec of records(value))
    if (typeof rec.filename === 'string' && rec.filename !== '') names.add(rec.filename);
  return names.size;
}

// ─── recipients ────────────────────────────────────────────────────────────

const ADDRESS = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}\.[A-Za-z]{2,63}/g;

/** The email addresses in a header value, lowercased. */
export function addressesIn(text: string): string[] {
  return [...text.matchAll(ADDRESS)].map((m) => m[0].toLowerCase());
}

const RECIPIENT_FIELDS = new Set(['to', 'cc']);

/** Every To and Cc address of the draft (headers or flattened fields); null when it has no To or Cc at all. */
function recipientAddresses(value: unknown): string[] | null {
  const texts: string[] = [];
  let seen = false;
  for (const rec of records(value)) {
    if (typeof rec.name === 'string' && RECIPIENT_FIELDS.has(rec.name.toLowerCase()) && typeof rec.value === 'string') {
      seen = true;
      texts.push(rec.value);
    }
    for (const [key, field] of Object.entries(rec)) {
      if (!RECIPIENT_FIELDS.has(key.toLowerCase())) continue;
      seen = true;
      texts.push(...textLeaves(field));
    }
  }
  return seen ? texts.flatMap(addressesIn) : null;
}

/** Whether the draft's To and Cc leave out `address`; null when the draft shows no recipients. */
export function excludesAddress(value: unknown, address: string): boolean | null {
  const recipients = recipientAddresses(value);
  return recipients === null ? null : !recipients.includes(address.toLowerCase());
}

/** A received message reply-all can test: the account is among its To/Cc beside someone who is not its sender. */
export function replyAllCandidate(
  headers: { from: string | null; to: string | null; cc: string | null },
  self: string,
): boolean {
  const me = self.toLowerCase();
  const from = addressesIn(headers.from ?? '');
  if (from.includes(me)) return false;
  const recipients = addressesIn(`${headers.to ?? ''},${headers.cc ?? ''}`);
  return recipients.includes(me) && recipients.some((a) => a !== me && !from.includes(a));
}

/**
 * What `drafts get` on a sent draft's id says: true when gog failed with Google's 404 (the draft is gone), false when
 * the draft is still returned, null for any other failure (not observed).
 */
export function draftGone(res: Pick<GogRunResult, 'code' | 'stdout' | 'stderr'>): boolean | null {
  if (res.code === 0) return false;
  return classifyGogFailure({ ...res }).status === 404 ? true : null;
}

// ─── draft cleanup ─────────────────────────────────────────────────────────

/** Gmail search can lag a just-made draft: one more look after this long before a lost draft is given up on. */
export const SEARCH_RETRY_MS = 5_000;

/** The unique words a probe body carries: `probe <what> <hex>`, and nothing a Gmail query could read as an operator. */
const MARKER = /^probe [a-z0-9 ]{1,80}$/;

/** A Gmail `q` that matches a body holding any of `markers`: each one quoted, joined with OR. Refuses anything else. */
export function markerQuery(markers: readonly string[]): string {
  if (markers.length === 0 || markers.some((m) => !MARKER.test(m)))
    throw Object.assign(new Error('not a probe marker'), { code: 'BAD_MARKER' });
  return markers.map((m) => `"${m}"`).join(' OR ');
}

/** A draft the probe may have made, and every marker a body written to it carried (an update replaces the body). */
export interface TrackedDraft {
  step: string;
  markers: string[];
}

export interface DraftTracking {
  /** Drafts whose id a step showed: deleted by that id, and only that id. */
  toDelete: Array<TrackedDraft & { draftId: string }>;
  /**
   * Drafts a step may have made without showing their id, found again by marker. `made` when the step exited 0 (the
   * draft exists); otherwise it failed, was killed by the timeout or a stop signal, possibly after reaching Google.
   */
  lost: Array<TrackedDraft & { made: boolean }>;
}

/** Records a draft-making step's outcome; returns the draft id it showed, or null. */
export function trackDraftStep(
  tracking: DraftTracking,
  outcome: { step: string; marker: string; ok: boolean; json: unknown },
): string | null {
  const draftId = outcome.ok ? draftIdOf(outcome.json) : null;
  if (draftId) tracking.toDelete.push({ step: outcome.step, markers: [outcome.marker], draftId });
  else tracking.lost.push({ step: outcome.step, markers: [outcome.marker], made: outcome.ok });
  return draftId;
}

/** Records the marker of a body an update wrote (before it runs: a killed update may still apply). */
export function trackUpdate(tracking: DraftTracking, draftId: string, marker: string): void {
  tracking.toDelete.find((t) => t.draftId === draftId)?.markers.push(marker);
}

export interface CleanupPorts {
  /** The ids of the drafts `markerQuery(markers)` finds; null when the lookup failed. */
  search(markers: readonly string[]): Promise<string[] | null>;
  /** Deletes one draft; false when the delete failed. */
  remove(draftId: string): Promise<boolean>;
  wait(ms: number): Promise<void>;
  warn(line: string): void;
}

export interface CleanupFacts {
  /** Lost drafts known to exist (their step exited 0 without showing an id). */
  unparsedDrafts: number;
  /** Drafts known to exist that cleanup could not find or delete: named on stderr for deleting by hand. */
  unparsedDraftLeft: number;
  /** Failed steps that may have made a draft no search found (Gmail search may lag): noted on stderr. */
  unconfirmedDraftSteps: number;
  /** Searches whose hits cleanup would not vouch for (more than one, or another id): nothing deleted, named on stderr. */
  refusedDeletes: number;
  /** Lookups and deletes that failed or threw. */
  cleanupFailures: number;
}

/**
 * Deletes the probe's drafts. Each tracked draft is deleted by its own id; each lost draft is searched for by its
 * markers (once more after SEARCH_RETRY_MS when nothing is found) and deleted only when exactly one draft matches. A
 * failed delete searches again: none found means gone; a hit on the same id is deleted once more; anything else is
 * refused. Nothing else is ever deleted. Each lookup and delete runs on its own: a failure or throw is counted and
 * stops no other. Every draft that may remain is named on stderr by its query.
 */
export async function cleanUpDrafts(tracking: DraftTracking, ports: CleanupPorts): Promise<CleanupFacts> {
  const facts: CleanupFacts = {
    unparsedDrafts: tracking.lost.filter((l) => l.made).length,
    unparsedDraftLeft: 0,
    unconfirmedDraftSteps: 0,
    refusedDeletes: 0,
    cleanupFailures: 0,
  };
  const search = async (markers: readonly string[]): Promise<string[] | null> => {
    try {
      const found = await ports.search(markers);
      if (found !== null) return found;
    } catch {
      // Counted below.
    }
    facts.cleanupFailures += 1;
    return null;
  };
  const remove = async (draftId: string): Promise<boolean> => {
    try {
      if (await ports.remove(draftId)) return true;
    } catch {
      // Counted below.
    }
    facts.cleanupFailures += 1;
    return false;
  };
  const left = (t: TrackedDraft): void => {
    facts.unparsedDraftLeft += 1;
    ports.warn(
      `a draft from "${t.step}" may still be in Drafts; delete it by hand (search ${markerQuery(t.markers)}).`,
    );
  };
  const refuse = (t: TrackedDraft, hits: number): void => {
    facts.refusedDeletes += 1;
    ports.warn(
      `the search for a draft from "${t.step}" found ${hits} drafts, not just its own; deleting none (search ${markerQuery(t.markers)}).`,
    );
  };

  const targets = [...tracking.toDelete];
  for (const entry of tracking.lost) {
    let found = await search(entry.markers);
    if (found?.length === 0) {
      await ports.wait(SEARCH_RETRY_MS);
      found = await search(entry.markers);
    }
    if (found === null || found.length === 0) {
      if (entry.made) left(entry);
      else {
        facts.unconfirmedDraftSteps += 1;
        ports.warn(
          `"${entry.step}" failed and may still have made a draft that no search found (Gmail search can lag); check Drafts (search ${markerQuery(entry.markers)}).`,
        );
      }
      continue;
    }
    const [only, ...more] = found;
    if (only === undefined || more.length > 0) {
      refuse(entry, found.length);
      continue;
    }
    targets.push({ step: entry.step, markers: entry.markers, draftId: only });
  }

  for (const entry of targets) {
    if (await remove(entry.draftId)) continue;
    const still = await search(entry.markers);
    if (still === null) left(entry);
    else if (still.length === 0) continue;
    else if (still.length !== 1 || still[0] !== entry.draftId) refuse(entry, still.length);
    else if (!(await remove(entry.draftId))) left(entry);
  }
  return facts;
}
