/**
 * Outlook Mail probe (add-microsoft-outlook-mail task 4.4): records the SHAPES of real Microsoft Graph responses,
 * never their values, so the connector's types can be checked against what Microsoft sends.
 *
 *   npm run probe:outlook-mail -- --yes-real-account
 *
 * That runs `vite-node --script`, so the probe knows it is the entry (`isEntryModule`); importing this file for
 * `redactShape` never runs it.
 *
 * - It refuses to start without `--yes-real-account` and `BRIEF_MICROSOFT_CLIENT_ID` (from `.env`, or the main
 *   checkout's from a linked worktree), before any sign-in or network call.
 * - Sign-in goes through Brief's own `createMsalAuth`, with the system browser opened by `open`, into a fresh
 *   in-memory token cache that is dropped on exit: nothing is saved, and the token is never printed.
 * - Every read goes through `createOutlookGraph`, whose guard refuses any method but GET and any URL outside
 *   Brief's read operations: `/me`, the folder tree, the well-known folders, Inbox's delta pages (5 messages each,
 *   following Microsoft's own nextLinks up to MAX_DELTA_PAGES), one message and its attachment list. Nothing is
 *   changed at Microsoft.
 * - For every returned `@odata.nextLink` / `@odata.deltaLink` it records, as a boolean, whether the link passed the
 *   Graph guard (`linksAllowed`, R1-C1), never the link itself.
 * - Each response is written as `redactShape(body)` (keys and types, never a value) to
 *   src/connectors/outlook-mail/__fixtures__/probe-shapes.json, under an operation label (never a URL, which
 *   carries ids). It prints counts only.
 */
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createOutlookGraph,
  GRAPH_FOLDER_KEY,
  GRAPH_ROOT,
  isAllowedGraphUrl,
} from '../src/connectors/outlook-mail/graph-client';
import { resolveDotenvFile } from '../src/main/dotenv';
import { createMsalAuth } from '../src/main/microsoft/msalAuth';
import { scopesFor } from '../src/main/microsoft/scopes';
import { OUTLOOK_FOLDER_ROLES } from '../src/source/payloads/outlook-mail';
import { isEntryModule } from './lib/entryModule';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = resolve(ROOT, 'src/connectors/outlook-mail/__fixtures__/probe-shapes.json');
const GATE = '--yes-real-account';
const SIGN_IN_TIMEOUT_MS = 5 * 60_000;
const DELTA_PAGE_SIZE = 5;
const DELTA_WINDOW_MS = 30 * 86_400_000;

/**
 * The shape of a JSON value: each primitive becomes its type (`null` is `'null'`), each object keeps its keys,
 * and each array becomes `{ arrayOf: <shape of its first element>, length }`. An `internetMessageHeaders` array
 * also says whether any header name repeats (case-insensitively), which design.md leaves open.
 *
 * Keys fail closed: an object keeps its keys only when every one reads as a Graph property or annotation name
 * (`PROPERTY_NAME`); any other object (a dictionary keyed by addresses, say) becomes
 * `{ mapOf: <shape of its first value> }`, so a value-shaped key never reaches the file.
 */
export function redactShape(value: unknown): unknown {
  return shapeOf(value, null);
}

/** A Graph property (`parentFolderId`) or annotation (`@odata.nextLink`, `@removed`) name. */
const PROPERTY_NAME = /^@?[A-Za-z][A-Za-z0-9_.]*$/;

function shapeOf(value: unknown, key: string | null): unknown {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    const shape: Record<string, unknown> = {
      arrayOf: value.length > 0 ? shapeOf(value[0], null) : null,
      length: value.length,
    };
    if (key === 'internetMessageHeaders') shape.duplicateNames = repeatsAName(value);
    return shape;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.some(([k]) => !PROPERTY_NAME.test(k)))
      return { mapOf: entries.length > 0 ? shapeOf(entries[0]![1], null) : null };
    return Object.fromEntries(entries.map(([k, v]) => [k, shapeOf(v, k)]));
  }
  return typeof value;
}

function repeatsAName(headers: readonly unknown[]): boolean {
  const names = headers.flatMap((h) => {
    const name = h && typeof h === 'object' ? (h as { name?: unknown }).name : undefined;
    return typeof name === 'string' ? [name.toLowerCase()] : [];
  });
  return new Set(names).size < names.length;
}

/** Why the probe will not start, or null when it may. Checked before any sign-in or network call. */
export function probeRefusal(args: readonly string[], clientId: string | undefined): string | null {
  if (!args.includes(GATE))
    return `[probe] refused: this signs in to a REAL Microsoft account and reads its mail (read-only); pass ${GATE} to run it.`;
  if (!clientId) return '[probe] refused: BRIEF_MICROSOFT_CLIENT_ID is not set (.env).';
  return null;
}

/**
 * The delta page size: `--delta-page-size=N` (1 to 50), else DELTA_PAGE_SIZE. A quiet Inbox with a few messages
 * returns a nextLink only when the page is smaller than its message count.
 */
export function deltaPageSizeOf(args: readonly string[]): number {
  const value = args.find((a) => a.startsWith('--delta-page-size='))?.slice('--delta-page-size='.length);
  if (value === undefined) return DELTA_PAGE_SIZE;
  const size = Number(value);
  if (!Number.isInteger(size) || size < 1 || size > 50) throw new Error('--delta-page-size must be 1 to 50');
  return size;
}

/** The operation a Graph URL performs, as a fixed label: the URL itself carries ids and is never written. */
const LABELS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^\/me$/i, 'me'],
  [/^\/me\/mailFolders$/i, 'mailFolders'],
  [new RegExp(`^/me/mailFolders/(${OUTLOOK_FOLDER_ROLES.join('|')})$`, 'i'), 'wellKnownFolder'],
  // Microsoft's own links write the folder key as `('{id}')` and the names in lowercase, as the guard accepts.
  [new RegExp(`^/me/mailFolders${GRAPH_FOLDER_KEY}/childFolders$`, 'i'), 'childFolders'],
  [new RegExp(`^/me/mailFolders${GRAPH_FOLDER_KEY}/messages/delta$`, 'i'), 'messageDelta'],
  [/^\/me\/messages\/[^/]+$/i, 'message'],
  [/^\/me\/messages\/[^/]+\/attachments$/i, 'attachments'],
  [/^\/me\/messages\/[^/]+\/attachments\/[^/]+$/i, 'attachment'],
  [/^\/me\/messages\/[^/]+\/attachments\/[^/]+\/\$value$/i, 'attachmentContent'],
];
export const labelOf = (url: string): string => {
  const path = new URL(url).pathname.slice(new URL(GRAPH_ROOT).pathname.length);
  return LABELS.find(([pattern]) => pattern.test(path))?.[1] ?? 'other';
};

/** Whether a returned `@odata.nextLink` / `@odata.deltaLink` passes the Graph guard: booleans only, never the link. */
type LinkFacts = Partial<Record<'nextLink' | 'deltaLink', { allowed: boolean }>>;
export function linkFacts(body: unknown): LinkFacts {
  const facts: LinkFacts = {};
  if (!body || typeof body !== 'object') return facts;
  for (const name of ['nextLink', 'deltaLink'] as const) {
    const link = (body as Record<string, unknown>)[`@odata.${name}`];
    if (typeof link === 'string') facts[name] = { allowed: isAllowedGraphUrl(link) };
  }
  return facts;
}

/** A delta request's Prefer header with its page size lowered to `size`; every other preference is kept. */
export const withDeltaPageSize = (prefer: string, size: number): string =>
  prefer.replace(/odata\.maxpagesize=\d+/, `odata.maxpagesize=${size}`);

interface Recorded {
  count: number;
  statuses: Record<string, number>;
  shapes: unknown[];
  /** Whether every returned link of each kind passed the guard (R1-C1); booleans only, never a link. */
  links: LinkFacts;
}

/** Whether each link kind was seen and passed the guard in every response that carried it. */
export function linkCheckOf(all: LinkFacts[]): Record<keyof LinkFacts, 'allowed' | 'refused' | 'not-seen'> {
  const one = (name: keyof LinkFacts) => {
    const seen = all.flatMap((links) => (links[name] ? [links[name].allowed] : []));
    return seen.length === 0 ? 'not-seen' : seen.every(Boolean) ? 'allowed' : 'refused';
  };
  return { nextLink: one('nextLink'), deltaLink: one('deltaLink') };
}

/** Delta pages followed at most (5 messages each) while looking for Microsoft's final deltaLink. */
const MAX_DELTA_PAGES = 20;

/**
 * The fetch under the Graph client's own guard: it records each response's label, status and redacted shape
 * (distinct shapes only), and lowers the delta page size to `pageSize`. It changes nothing else.
 */
function recordingFetch(recorded: Map<string, Recorded>, pageSize: number): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const label = labelOf(url);
    const headers = new Headers(init?.headers);
    const prefer = headers.get('Prefer');
    if (label === 'messageDelta' && prefer) headers.set('Prefer', withDeltaPageSize(prefer, pageSize));
    const res = await fetch(input, { ...init, headers });
    const entry = recorded.get(label) ?? { count: 0, statuses: {}, shapes: [], links: {} };
    recorded.set(label, entry);
    entry.count += 1;
    entry.statuses[res.status] = (entry.statuses[res.status] ?? 0) + 1;
    if (res.ok) {
      const body: unknown = await res
        .clone()
        .json()
        .catch(() => undefined);
      if (body !== undefined) {
        const shape = redactShape(body);
        if (!entry.shapes.some((s) => JSON.stringify(s) === JSON.stringify(shape))) entry.shapes.push(shape);
        for (const [name, fact] of Object.entries(linkFacts(body)) as Array<[keyof LinkFacts, { allowed: boolean }]>)
          entry.links[name] = { allowed: (entry.links[name]?.allowed ?? true) && fact.allowed };
      }
    }
    return res;
  }) as typeof fetch;
}

const openInBrowser = (url: string): Promise<void> =>
  new Promise((done, fail) => execFile('/usr/bin/open', [url], (error) => (error ? fail(error) : done())));

/**
 * For the first file attachment among `ids` (at most 20 messages looked at): its declared Graph `size` minus the
 * bytes `$value` returned, as numbers only. The file goes to a temporary folder and is deleted at once.
 */
async function fileSizeEvidence(
  graph: ReturnType<typeof createOutlookGraph>,
  ids: readonly string[],
): Promise<Record<string, number>> {
  for (const messageId of ids.slice(0, 20)) {
    const file = (await graph.attachments(messageId)).find(
      (a) => a['@odata.type'] === '#microsoft.graph.fileAttachment' && a.size !== null,
    );
    if (!file) continue;
    const dir = mkdtempSync(join(tmpdir(), 'brief-probe-'));
    try {
      const bytes = await graph.downloadAttachment(
        messageId,
        file.id,
        'file',
        join(dir, 'f'),
        AbortSignal.timeout(60_000),
      );
      return { fileAttachmentsChecked: 1, fileDeclaredMinusBytes: (file.size ?? 0) - bytes };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  return { fileAttachmentsChecked: 0 };
}

/** An error as printed: its code when it is code-shaped, else its class; never a message that could carry a value. */
const errorLabel = (e: unknown): string => {
  const code = e && typeof e === 'object' ? (e as { code?: unknown }).code : undefined;
  if (typeof code === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(code)) return code;
  return e instanceof Error ? e.name : 'Error';
};

async function main(): Promise<void> {
  const dotenv = resolveDotenvFile(ROOT);
  if (dotenv) process.loadEnvFile(dotenv.path);
  const clientId = process.env.BRIEF_MICROSOFT_CLIENT_ID;
  const refusal = probeRefusal(process.argv.slice(2), clientId);
  if (refusal || !clientId) {
    console.error(refusal);
    process.exit(2);
  }
  const pageSize = deltaPageSizeOf(process.argv.slice(2));

  const signal = new AbortController().signal;
  const auth = createMsalAuth(clientId, openInBrowser, SIGN_IN_TIMEOUT_MS);
  console.error('[probe] opening Microsoft sign-in in your browser…');
  // `cache: null` is a fresh in-memory cache; the serialized cache it returns is dropped, never saved.
  const { result } = await auth.interactive({
    scopes: scopesFor('outlook-mail'),
    prompt: 'select_account',
    cache: null,
    signal,
  });

  const recorded = new Map<string, Recorded>();
  const graph = createOutlookGraph({
    accessToken: result.accessToken,
    expiresAtMs: result.expiresAtMs,
    fetchImpl: recordingFetch(recorded, pageSize),
    signal,
  });

  await graph.me();
  const folders = await graph.folders();
  const wellKnown = await graph.wellKnownFolderIds();
  const counts: Record<string, number> = { folders: folders.length, wellKnownFolders: Object.keys(wellKnown).length };
  let followed: string | null = null;
  if (wellKnown.inbox) {
    const lowerMs = Date.now() - DELTA_WINDOW_MS;
    const page = await graph.messageDelta(wellKnown.inbox, null, lowerMs);
    counts.deltaItems = page.items.length;
    counts.deltaRemoved = page.items.filter((i) => i.removed).length;
    // Follow Microsoft's own nextLinks (R1-C1) until its deltaLink, a bounded number of small pages: the recording
    // fetch notes whether each returned link passed the guard. A refusal is reported by its code, never its link.
    let next = page.nextLink;
    let pages = 0;
    const ids = page.items.filter((i) => !i.removed).map((i) => i.id);
    try {
      while (next && pages < MAX_DELTA_PAGES) {
        pages += 1;
        const more = await graph.messageDelta(wellKnown.inbox, next, lowerMs);
        ids.push(...more.items.filter((i) => !i.removed).map((i) => i.id));
        next = more.nextLink;
      }
      followed = 'ok';
    } catch (error) {
      followed = errorLabel(error);
    }
    counts.deltaPagesFollowed = pages;
    const first = page.items.find((i) => !i.removed);
    if (first) {
      const message = await graph.message(first.id);
      counts.messages = message ? 1 : 0;
      counts.attachments = (await graph.attachments(first.id)).length;
    }
    Object.assign(counts, await fileSizeEvidence(graph, ids));
  }

  const responses = Object.fromEntries([...recorded].sort(([a], [b]) => a.localeCompare(b)));
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, `${JSON.stringify({ capturedAt: new Date().toISOString(), responses }, null, 2)}\n`);
  console.log(
    JSON.stringify({
      ...counts,
      followed,
      responses: Object.fromEntries(Object.entries(responses).map(([label, r]) => [label, r.count])),
      // Booleans only: whether a real nextLink / deltaLink passed the guard (a precondition of task 14.2).
      linksAllowed: Object.fromEntries(Object.entries(responses).map(([label, r]) => [label, r.links])),
      // Each link kind across every response: 'not-seen' when Microsoft never returned one (for example an Inbox too
      // large to reach its deltaLink within MAX_DELTA_PAGES), so the 14.2 precondition cannot pass untested.
      linkCheck: linkCheckOf(Object.values(responses).map((r) => r.links)),
    }),
  );
  console.log(`[probe] wrote ${OUT.slice(ROOT.length + 1)}`);
}

// `npm run probe:outlook-mail` runs `vite-node --script`; importing this module never signs in.
if (isEntryModule(import.meta.url, process.argv[1]))
  main().then(
    () => process.exit(0),
    (error: unknown) => {
      console.error(`[probe] failed: ${errorLabel(error)}`);
      process.exit(1);
    },
  );
