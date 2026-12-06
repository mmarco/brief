#!/usr/bin/env node
/**
 * Inc 12 Step 0 — probe the real Gmail API before locking client types.
 *
 * Mirrors scripts/probe-mail-schema.sh in spirit: capture the REAL response
 * shapes (token exchange, getProfile, messages.list, a 50-part batch of
 * messages.get?format=metadata, history.list with a stale id, refresh) so
 * the Gmail connector's types are built from observed data, not
 * documentation samples (the Inc 11 lesson).
 *
 * NOTE: the HTTP client this originally validated (client.ts + batch.ts) is
 * gone — gogcli owns the fetch and the MIME walk now. What this script still
 * proves is the SHAPE of the Gmail API resources, which is exactly what
 * src/connectors/gmail/gog-client.ts normalizes to and what
 * src/connectors/gmail/mime.ts walks. Pair it with `gog schema --json` when
 * bumping gog.lock.json: this pins Google's shapes, that pins gogcli's
 * subcommand spellings.
 *
 *   BRIEF_GMAIL_OAUTH_CLIENT_ID / _SECRET from .env
 *          │
 *   loopback http server 127.0.0.1:0 ─── prints auth URL ─── user consents in browser
 *          │                                                       │
 *          ◀────────────── GET /callback?code=…&state=… ───────────┘
 *          │
 *   POST oauth2.googleapis.com/token (code + PKCE verifier + client secret)
 *          │
 *   getProfile → messages.list → batch(messages.get × ≤50) → history.list(stale) → refresh
 *          │
 *   seeds/gmail-fixture/probe/*.{json,txt}   (gitignored; tokens stripped)
 *
 * Usage: node scripts/probe-gmail-api.mjs            (or npm run probe:gmail)
 * Env:   BRIEF_GMAIL_PROBE_OUT_DIR (default seeds/gmail-fixture/probe)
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
const OUT = resolve(ROOT, process.env.BRIEF_GMAIL_PROBE_OUT_DIR ?? 'seeds/gmail-fixture/probe');
mkdirSync(OUT, { recursive: true, mode: 0o700 });

const SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://gmail.googleapis.com/gmail/v1/users/me';
const BATCH_URL = 'https://gmail.googleapis.com/batch/gmail/v1';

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

// 1. loopback server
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
    const port = server.address().port;
    const redirect = `http://127.0.0.1:${port}/callback`;
    const url = new URL(AUTH_URL);
    url.searchParams.set('client_id', CLIENT_ID);
    url.searchParams.set('redirect_uri', redirect);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', SCOPE);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'consent');
    globalThis.__redirect = redirect;
    console.log(`[probe] redirect_uri=${redirect}`);
    console.log(`[probe] AUTH_URL=${url.toString()}`);
    writeFileSync(join(OUT, 'auth-url.txt'), url.toString(), { mode: 0o600 });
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

// 2. token exchange
async function tokenPost(form) {
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _raw: text };
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), json };
}
const tok = await tokenPost({
  code,
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET,
  redirect_uri: redirect,
  grant_type: 'authorization_code',
  code_verifier: verifier,
});
save('token-exchange.json', { status: tok.status, headers: tok.headers, body: stripTokens(tok.json) });
if (tok.status !== 200) {
  console.error('[probe] token exchange failed', tok.status);
  process.exit(1);
}
const access = tok.json.access_token;
const refresh = tok.json.refresh_token;
const H = { authorization: `Bearer ${access}` };

async function get(path) {
  const res = await fetch(`${API}/${path}`, { headers: H });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { _raw: text };
  }
  return { status: res.status, headers: Object.fromEntries(res.headers), json };
}

// 3. profile
if (process.env.BRIEF_GMAIL_PROBE_MUTES_ONLY === '1') {
  let next = null;
  let total = 0;
  const seen = new Set();
  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({
      q: 'is:muted',
      maxResults: '500',
      fields: 'threads(id),nextPageToken,resultSizeEstimate',
    });
    if (next) params.set('pageToken', next);
    const muted = await get(`threads?${params}`);
    save(`muted-threads-${page}.json`, muted);
    const rows = muted.json.threads ?? [];
    if (
      muted.status !== 200 ||
      !Array.isArray(rows) ||
      rows.length > 500 ||
      rows.some((row) => typeof row.id !== 'string')
    )
      throw new Error('Invalid muted-thread probe response');
    total += rows.length;
    next = muted.json.nextPageToken ?? null;
    console.log(
      '[probe] muted threads page=',
      page,
      'status=',
      muted.status,
      'count=',
      rows.length,
      'more=',
      next !== null,
    );
    if (next === null) {
      console.log('[probe] mute-only probe complete, native thread count=', total);
      process.exit(0);
    }
    if (seen.has(next)) throw new Error('Repeated mute probe continuation');
    seen.add(next);
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('Mute probe exceeded its bounded page limit');
}

const profile = await get('profile');
save('profile.json', profile);
console.log('[probe] profile', profile.status, Object.keys(profile.json));

// 4. Bounded two-page list (25 per page, last 365 days, no spam/trash).
const d = new Date(Date.now() - 365 * 86400_000);
const q = `after:${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()} -in:spam -in:trash`;
const list = await get(`messages?maxResults=25&q=${encodeURIComponent(q)}`);
save('messages-list.json', list);
const ids = (list.json.messages ?? []).map((m) => m.id);
console.log(
  '[probe] list',
  list.status,
  'messages=',
  ids.length,
  'nextPageToken?',
  Boolean(list.json.nextPageToken),
  'resultSizeEstimate=',
  list.json.resultSizeEstimate,
);

// Preserve the provider continuation shape without walking the whole mailbox.
if (list.json.nextPageToken) {
  const next = await get(
    `messages?maxResults=25&q=${encodeURIComponent(q)}&pageToken=${encodeURIComponent(list.json.nextPageToken)}`,
  );
  save('messages-list-page-2.json', next);
}

// Lossless full resources: all returned headers, roles, labels and MIME metadata.
// At most ten ordinary and five attachment-bearing messages, acquired serially.
const attachmentList = await get(`messages?maxResults=5&q=${encodeURIComponent(`${q} has:attachment`)}`);
save('attachment-messages-list.json', attachmentList);
const fullIds = [...new Set([...ids.slice(0, 10), ...(attachmentList.json.messages ?? []).map((m) => m.id)])];
let attachmentReferences = 0;
let bodyReferences = 0;
const mimeTypes = new Set();
function inspectPart(part) {
  if (!part || typeof part !== 'object') return;
  if (typeof part.mimeType === 'string') mimeTypes.add(part.mimeType);
  if (part.body?.attachmentId) {
    attachmentReferences++;
    if (!part.filename && ['text/plain', 'text/html'].includes(part.mimeType)) bodyReferences++;
  }
  for (const child of part.parts ?? []) inspectPart(child);
}
for (let index = 0; index < fullIds.length; index++) {
  const full = await get(`messages/${encodeURIComponent(fullIds[index])}?format=full`);
  save(`message-full-${index}.json`, full);
  inspectPart(full.json.payload);
}
save('source-contract-coverage.json', {
  fullResources: fullIds.length,
  attachmentReferences,
  bodyReferences,
  mimeTypes: [...mimeTypes],
  secondListPage: Boolean(list.json.nextPageToken),
  // Zero is missing live evidence, never a fabricated fixture success.
  attachmentBackedBodyObserved: bodyReferences > 0,
});
console.log(
  '[probe] full resource count=',
  fullIds.length,
  'attachment references=',
  attachmentReferences,
  'body references=',
  bodyReferences,
);

// 5. batch of up to 50 gets, format=metadata
const boundary = `brief_batch_${b64url(randomBytes(9))}`;
const headersQ = ['From', 'To', 'Cc', 'Subject', 'Date', 'Message-ID'].map((h) => `metadataHeaders=${h}`).join('&');
const partIds = ids.slice(0, 10);
const bogusId = '18f00000deadbeef'; // deliberately non-existent → expect a 404 part
const allIds = [...partIds, bogusId];
const body =
  allIds
    .map((id) =>
      [
        `--${boundary}`,
        'Content-Type: application/http',
        `Content-ID: <msg-${id}>`,
        '',
        `GET /gmail/v1/users/me/messages/${id}?format=metadata&${headersQ}`,
        '',
        '',
      ].join('\r\n'),
    )
    .join('') + `--${boundary}--\r\n`;
const bres = await fetch(BATCH_URL, {
  method: 'POST',
  headers: { ...H, 'content-type': `multipart/mixed; boundary=${boundary}` },
  body,
});
const btext = await bres.text();
save('batch-request.txt', body);
save('batch-response-headers.json', { status: bres.status, headers: Object.fromEntries(bres.headers) });
save('batch-response.txt', btext);
const partStatuses = [...btext.matchAll(/HTTP\/1\.1 (\d{3})/g)].map((m) => m[1]);
console.log(
  '[probe] batch',
  bres.status,
  'content-type=',
  bres.headers.get('content-type'),
  'parts=',
  partStatuses.length,
  'statuses=',
  JSON.stringify(Object.fromEntries(partStatuses.map((s) => [s, partStatuses.filter((x) => x === s).length]))),
);

// 6. history with stale id (expect 404) and with the profile's id (expect 200)
const staleHist = await get('history?startHistoryId=1&maxResults=25');
save('history-stale.json', staleHist);
const freshHist = await get(`history?startHistoryId=${profile.json.historyId}&maxResults=25`);
save('history-fresh.json', freshHist);
if (freshHist.json.nextPageToken) {
  save(
    'history-page-2.json',
    await get(
      `history?startHistoryId=${profile.json.historyId}&maxResults=25&pageToken=${encodeURIComponent(freshHist.json.nextPageToken)}`,
    ),
  );
}
console.log('[probe] history stale=', staleHist.status, 'fresh=', freshHist.status, Object.keys(freshHist.json));

// 7. refresh
const ref = await tokenPost({
  refresh_token: refresh,
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET,
  grant_type: 'refresh_token',
});
save('token-refresh.json', { status: ref.status, headers: ref.headers, body: stripTokens(ref.json) });
console.log('[probe] refresh', ref.status, Object.keys(ref.json));

// 8. bad refresh (expect 400 invalid_grant)
const bad = await tokenPost({
  refresh_token: '1//0bogus',
  client_id: CLIENT_ID,
  client_secret: CLIENT_SECRET,
  grant_type: 'refresh_token',
});
save('token-refresh-invalid.json', { status: bad.status, body: bad.json });
console.log('[probe] bad refresh', bad.status, JSON.stringify(bad.json));

console.log('[probe] DONE — captures in', OUT);
