#!/usr/bin/env node
/**
 * Probe the real Google Calendar API before the Google Calendar connector's
 * walk and catch-up are built on it (openspec/changes/archive/2026-09-19-google-calendar-source-storage,
 * task 1.1, design decision 5). Read-only: every Calendar and Gmail call is a
 * GET; nothing is created, changed or deleted at Google.
 *
 * It asks for the product's two read-only scopes (gmail.readonly and
 * calendar.readonly), so the primary calendar id can be compared with the
 * Gmail profile address. Before running it, cancel one occurrence of a test
 * series (or delete a test event) in Google Calendar by hand; the probe cannot
 * write, and it needs a cancellation to observe.
 *
 *   BRIEF_GMAIL_OAUTH_CLIENT_ID / _SECRET from .env (Calendar API enabled and
 *   calendar.readonly added to the consent screen: docs/BUILD.md)
 *          │
 *   loopback 127.0.0.1:0 ── prints the consent URL ── user consents in a browser
 *          │
 *   token exchange → Gmail profile → calendarList → calendars/primary
 *     → events (bounded window, 2 pages) → events?updatedMin (7 d, 25 d, 40 d, 400 d)
 *     → a series master per cancelled occurrence
 *          │
 *   seeds/google-calendar-fixture/probe/*.json  (gitignored, 0600; tokens stripped)
 *   seeds/google-calendar-fixture/probe/summary.json  (aggregates only: copy these to the validation report)
 *
 * Usage: node scripts/probe-google-calendar-api.mjs   (or npm run probe:google-calendar)
 * Env:   BRIEF_GOOGLE_CALENDAR_PROBE_OUT_DIR (default seeds/google-calendar-fixture/probe)
 */
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDotenvFile } from '../src/main/dotenv.ts';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENV = resolveDotenvFile(ROOT)?.path;
if (ENV && existsSync(ENV)) {
  try {
    process.loadEnvFile(ENV);
  } catch (e) {
    console.warn('[probe] .env load failed:', e.message);
  }
}
const CLIENT_ID = process.env.BRIEF_GMAIL_OAUTH_CLIENT_ID;
const CLIENT_SECRET = process.env.BRIEF_GMAIL_OAUTH_CLIENT_SECRET;
if (!CLIENT_ID || !CLIENT_SECRET) {
  console.error(
    '[probe] BRIEF_GMAIL_OAUTH_CLIENT_ID / _SECRET missing (see docs/BUILD.md → Google Cloud OAuth client)',
  );
  process.exit(2);
}
const OUT = resolve(ROOT, process.env.BRIEF_GOOGLE_CALENDAR_PROBE_OUT_DIR ?? 'seeds/google-calendar-fixture/probe');
mkdirSync(OUT, { recursive: true, mode: 0o700 });

const SCOPES = ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/calendar.readonly'];
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CAL = 'https://www.googleapis.com/calendar/v3';
const DAY = 86_400_000;
const NOW = Date.now();

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const verifier = b64url(randomBytes(48));
const challenge = b64url(createHash('sha256').update(verifier).digest());
const state = b64url(randomBytes(16));

function save(name, data) {
  const p = join(OUT, name);
  writeFileSync(p, typeof data === 'string' ? data : JSON.stringify(data, null, 2), { mode: 0o600 });
  console.log(`[probe] wrote ${p}`);
}
function stripTokens(obj) {
  const clone = JSON.parse(JSON.stringify(obj));
  for (const k of ['access_token', 'refresh_token', 'id_token'])
    if (k in clone) clone[k] = `<${k} stripped, len=${String(obj[k]).length}>`;
  return clone;
}

// 1. Consent on the loopback.
const { code, redirect } = await new Promise((resolveCode, reject) => {
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1');
    if (u.pathname !== '/callback') {
      res.writeHead(404).end();
      return;
    }
    const err = u.searchParams.get('error');
    if (err) {
      res
        .writeHead(200, { 'content-type': 'text/plain' })
        .end(`Brief probe: consent error ${err}. You can close this tab.`);
      server.close();
      reject(new Error(`consent error: ${err}`));
      return;
    }
    if (u.searchParams.get('state') !== state) {
      res.writeHead(400).end('state mismatch');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' }).end('Brief probe: signed in. You can close this tab.');
    server.close();
    resolveCode({ code: u.searchParams.get('code'), redirect: globalThis.__redirect });
  });
  server.listen(0, '127.0.0.1', () => {
    const redirect = `http://127.0.0.1:${server.address().port}/callback`;
    const url = new URL(AUTH_URL);
    for (const [k, v] of Object.entries({
      client_id: CLIENT_ID,
      redirect_uri: redirect,
      response_type: 'code',
      scope: SCOPES.join(' '),
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state,
      access_type: 'offline',
      prompt: 'consent',
    }))
      url.searchParams.set(k, v);
    globalThis.__redirect = redirect;
    console.log(`[probe] open this URL and consent:\n${url.toString()}`);
    console.log('[probe] waiting for consent callback (10 min timeout)…');
  });
  setTimeout(
    () => {
      server.close();
      reject(new Error('timeout waiting for callback'));
    },
    10 * 60 * 1000,
  ).unref();
});

// 2. Token exchange.
const tokRes = await fetch(TOKEN_URL, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({
    code,
    client_id: CLIENT_ID,
    client_secret: CLIENT_SECRET,
    redirect_uri: redirect,
    grant_type: 'authorization_code',
    code_verifier: verifier,
  }),
});
const tok = await tokRes.json();
save('token-exchange.json', { status: tokRes.status, body: stripTokens(tok) });
if (tokRes.status !== 200) {
  console.error('[probe] token exchange failed', tokRes.status);
  process.exit(1);
}
const H = { authorization: `Bearer ${tok.access_token}` };
const granted = String(tok.scope ?? '')
  .split(/\s+/)
  .filter(Boolean);

async function get(url) {
  const res = await fetch(url, { headers: H });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _raw: text.slice(0, 500) };
  }
  return { status: res.status, date: res.headers.get('date'), json };
}
const iso = (ms) => new Date(ms).toISOString();
const events = (calendarId, params) => {
  const u = new URL(`${CAL}/calendars/${encodeURIComponent(calendarId)}/events`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return get(u.toString());
};

// 3. Identity: Gmail profile address vs the primary calendar id.
const profile = await get('https://gmail.googleapis.com/gmail/v1/users/me/profile');
const primary = await get(`${CAL}/calendars/primary`);
save('primary-calendar.json', primary);

// 4. Calendar list, every page.
const calendars = [];
let pageToken;
let listPages = 0;
do {
  const page = await get(
    `${CAL}/users/me/calendarList?minAccessRole=reader&showHidden=false&maxResults=250${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`,
  );
  save(`calendar-list-${listPages}.json`, page);
  calendars.push(...(page.json.items ?? []));
  pageToken = page.json.nextPageToken;
  listPages++;
} while (pageToken && listPages < 5);

// 5. A bounded walk of the primary calendar: two pages of 50.
const windowParams = {
  singleEvents: 'true',
  showDeleted: 'true',
  timeMin: iso(NOW - 730 * DAY),
  timeMax: iso(NOW + 365 * DAY),
  maxResults: '50',
};
const walk1 = await events('primary', windowParams);
save('events-page-0.json', walk1);
const walk2 = walk1.json.nextPageToken
  ? await events('primary', { ...windowParams, pageToken: walk1.json.nextPageToken })
  : null;
if (walk2) save('events-page-1.json', walk2);
const walked = [...(walk1.json.items ?? []), ...(walk2?.json.items ?? [])];
const badToken = await events('primary', { ...windowParams, pageToken: 'not-a-real-token' });
save('events-bad-page-token.json', badToken);

// 6. Change queries: updatedMin combined with the window, and how old it may be.
const changes = {};
const changed = [];
for (const days of [7, 25, 40, 400]) {
  const r = await events('primary', { ...windowParams, maxResults: '250', updatedMin: iso(NOW - days * DAY) });
  save(`events-updated-min-${days}d.json`, r);
  const items = r.json.items ?? [];
  changed.push(...items);
  changes[`${days}d`] = {
    status: r.status,
    error: r.json.error?.errors?.[0]?.reason ?? r.json.error?.status ?? null,
    items: items.length,
    cancelled: items.filter((e) => e.status === 'cancelled').length,
    nextSyncToken: Boolean(r.json.nextSyncToken),
  };
}

const count = (items, key) =>
  items.reduce((m, e) => ({ ...m, [e[key] ?? '(absent)']: (m[e[key] ?? '(absent)'] ?? 0) + 1 }), {});
// 7. Every other calendar: a bounded walk and a 7-day change query each, so a
// test series on a secondary calendar is seen. Aggregates only, per calendar index.
const perCalendar = [];
const seriesOwners = new Map();
for (const [index, cal] of calendars.entries()) {
  if (cal.primary) continue;
  const w = await events(cal.id, { ...windowParams, maxResults: '250' });
  const c = await events(cal.id, { ...windowParams, maxResults: '250', updatedMin: iso(NOW - 7 * DAY) });
  save(`calendar-${index}-walk.json`, w);
  save(`calendar-${index}-changes-7d.json`, c);
  const items = [...(w.json.items ?? []), ...(c.json.items ?? [])];
  walked.push(...(w.json.items ?? []));
  changed.push(...(c.json.items ?? []));
  for (const e of items) if (e.recurringEventId) seriesOwners.set(e.recurringEventId, cal.id);
  perCalendar.push({
    index,
    accessRole: cal.accessRole,
    walkStatus: w.status,
    walkItems: (w.json.items ?? []).length,
    changeStatus: c.status,
    changeItems: (c.json.items ?? []).length,
    recurringInstances: items.filter((e) => e.recurringEventId).length,
    cancelled: items.filter((e) => e.status === 'cancelled').length,
    eventTypes: count(w.json.items ?? [], 'eventType'),
  });
}

// 8. Cancelled entries and their series masters (rules, including UNTIL from a split).
const cancelled = [...walked, ...changed].filter((e) => e.status === 'cancelled');
const cancelledKeys = [...new Set(cancelled.flatMap((e) => Object.keys(e)))].sort();
// Series of cancelled occurrences first: a "this and following" split shows as an UNTIL on the old series.
const seriesIds = [
  ...new Set([...cancelled, ...walked].filter((e) => e.recurringEventId).map((e) => e.recurringEventId)),
].slice(0, 5);
const series = [];
for (const [index, id] of seriesIds.entries()) {
  const owner = seriesOwners.get(id) ?? 'primary';
  const r = await get(`${CAL}/calendars/${encodeURIComponent(owner)}/events/${encodeURIComponent(id)}`);
  save(`series-${index}.json`, r);
  series.push({
    status: r.status,
    recurrenceLines: (r.json.recurrence ?? []).length,
    until: (r.json.recurrence ?? []).some((l) => /UNTIL=/.test(l)),
  });
}
const cancelledShapes = cancelled.map((e) => ({
  keys: Object.keys(e).sort().join(','),
  hasOriginalStart: Boolean(e.originalStartTime),
  hasSummary: 'summary' in e,
}));

// 9. Aggregates only: counts, key names, booleans. No event text, ids or addresses.
const summary = {
  capturedAt: new Date(NOW).toISOString(),
  grantedScopes: granted.map((s) => s.replace('https://www.googleapis.com/auth/', '')),
  primaryIdEqualsGmailAddress:
    typeof primary.json.id === 'string' &&
    primary.json.id.toLowerCase() === String(profile.json.emailAddress ?? '').toLowerCase(),
  primaryStatus: primary.status,
  calendars: {
    count: calendars.length,
    pages: listPages,
    accessRoles: count(calendars, 'accessRole'),
    primaryCount: calendars.filter((c) => c.primary).length,
    keys: [...new Set(calendars.flatMap((c) => Object.keys(c)))].sort(),
  },
  walk: {
    status: walk1.status,
    pageItems: (walk1.json.items ?? []).length,
    secondPage: Boolean(walk2),
    nextSyncTokenOnLastPage: Boolean((walk2 ?? walk1).json.nextSyncToken),
    dateHeader: Boolean(walk1.date),
    statuses: count(walked, 'status'),
    eventTypes: count(walked, 'eventType'),
    allDay: walked.filter((e) => e.start?.date).length,
    recurringInstances: walked.filter((e) => e.recurringEventId).length,
    eventKeys: [...new Set(walked.flatMap((e) => Object.keys(e)))].sort(),
  },
  badPageToken: { status: badToken.status, reason: badToken.json.error?.errors?.[0]?.reason ?? null },
  changes,
  otherCalendars: perCalendar,
  cancelledEntries: {
    count: cancelled.length,
    keys: cancelledKeys,
    shapes: [...new Set(cancelledShapes.map((x) => JSON.stringify(x)))].map((x) => JSON.parse(x)),
  },
  seriesMasters: series,
};
save('summary.json', summary);
console.log('[probe] summary (aggregates only):');
console.log(JSON.stringify(summary, null, 2));
