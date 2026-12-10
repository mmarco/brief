/**
 * The Apple structure probe of the real-account check runner (add-browser-session-sources task 12.3, D3, D12):
 * `--source apple [--diagnose]`. The spike recorded the iCloud data calls of Mail, Contacts, Calendar and Notes. The
 * identity comes from the app's session check (`readSignedInIdentity`). This probe lets the next pass learn the rest of
 * the real page read-only, after the owner signed in.
 *
 * It loads `https://www.icloud.com/` (the sign-in address of D3) in a hidden page, waits for the app, and reads:
 *
 * - The identity read of the product (`readSignedInIdentity`): `signed_in`, `signed_out` and `needs_update`.
 * - Counts of the page: elements, frames, controls and storage keys.
 * - With `--diagnose`, 3 lines on stderr: the page (its facts and DOM structure), its frames (masked address, facts)
 *   and the data requests of the page (masked, `network.ts`).
 *
 * Everything is masked: tag names, attribute names, plain key names, counts, string lengths and character classes. No
 * text, attribute value, storage value, cookie or address leaves the page. The in-page code is passed as strings, so it
 * needs no helper of the compiled script in the page. The runner also masks the in-page answer again (`maskFacts`).
 */
import type { Frame, Page } from 'playwright-core';
import type { ProviderOriginSet } from '../../../src/shared/node/browser-session/providerOrigins';
import { identityUrl, readSignedInIdentity } from '../../../src/main/browser-session/identity';
import { recordExchanges } from './network';
import { isPlainName, maskHost, maskPath } from './structure';

/** How long the probe lets the iCloud app load before it reads the page. */
export const APPLE_SETTLE_MS = 10_000;
/** The most frames that a diagnosis describes. */
const FRAME_LIMIT = 8;
/** The most data requests that a diagnosis lists. */
const REQUEST_LIMIT = 40;

/**
 * Runs in the page: masked facts of the document. Counts, tag names, plain attribute and key names, and for each text
 * (the title, a label, a storage value) only its length and character classes.
 */
export const APPLE_PAGE_FACTS = `(() => {
  const plain = (k) => (/^[A-Za-z_$][\\w$.:-]{0,47}$/.test(k) && !/\\d{3,}/.test(k) && !/^[A-Z][A-Z0-9]{6,}$/.test(k)) ? k : '<key>';
  const shape = (value) => {
    const s = String(value == null ? '' : value);
    return { length: s.length, at: s.indexOf('@') >= 0, digit: /\\d/.test(s), upper: /[A-Z]/.test(s), lower: /[a-z]/.test(s), space: /\\s/.test(s), other: /[^A-Za-z0-9\\s@]/.test(s) };
  };
  const all = Array.from(document.getElementsByTagName('*'));
  const count = (selector) => document.querySelectorAll(selector).length;
  const names = new Set();
  for (const el of all) for (const a of Array.from(el.attributes)) names.add(plain(a.name));
  const labelled = all
    .filter((el) => el.hasAttribute('aria-label') || el.hasAttribute('title') || el.hasAttribute('alt'))
    .slice(0, 40)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      attrs: Array.from(el.attributes, (a) => plain(a.name)).sort(),
      ariaLabel: el.hasAttribute('aria-label') ? shape(el.getAttribute('aria-label')) : null,
      title: el.hasAttribute('title') ? shape(el.getAttribute('title')) : null,
      text: shape((el.textContent || '').trim()),
    }));
  const storage = (area) => {
    try {
      const keys = [];
      for (let i = 0; i < area.length && keys.length < 60; i++) {
        const key = area.key(i) || '';
        const value = area.getItem(key) || '';
        let json = false;
        try { JSON.parse(value); json = true; } catch (e) { json = false; }
        keys.push({ key: plain(key), value: shape(value), json });
      }
      return { count: area.length, keys };
    } catch (e) {
      return null;
    }
  };
  return {
    title: shape(document.title),
    elements: all.length,
    iframes: count('iframe'),
    buttons: count('button,[role="button"]'),
    inputs: count('input'),
    forms: count('form'),
    links: count('a[href]'),
    scripts: count('script'),
    customElements: all.filter((el) => el.tagName.indexOf('-') >= 0).length,
    attributeNames: Array.from(names).sort().slice(0, 80),
    labelled,
    localStorage: storage(window.localStorage),
    sessionStorage: storage(window.sessionStorage),
  };
})()`;

/** Runs in the page: the DOM structure of the body to depth 6. Tag names and plain attribute names only. */
export const APPLE_DOM_STRUCTURE = `(() => {
  const plain = (k) => (/^[A-Za-z_$][\\w$.:-]{0,47}$/.test(k) && !/\\d{3,}/.test(k)) ? k : '<key>';
  const LIMIT = 12;
  const describe = (el, depth) => {
    const out = { tag: el.tagName.toLowerCase() };
    const attrs = Array.from(el.attributes, (a) => plain(a.name)).sort();
    if (attrs.length > 0) out.attrs = attrs;
    if (depth <= 0 || el.children.length === 0) return out;
    const kids = [];
    let more = 0;
    for (const child of Array.from(el.children)) {
      const shape = describe(child, depth - 1);
      const key = JSON.stringify(shape);
      const last = kids[kids.length - 1];
      if (last && last.key === key) last.repeat += 1;
      else if (kids.length < LIMIT) kids.push({ shape, key, repeat: 1 });
      else more += 1;
    }
    out.children = kids.map((k) => (k.repeat > 1 ? Object.assign({}, k.shape, { repeat: k.repeat }) : k.shape));
    if (more > 0) out.more = more;
    return out;
  };
  return document.body ? describe(document.body, 6) : null;
})()`;

const MASK_DEPTH = 10;

/**
 * The facts of a page answer, masked again on the runner's side: numbers, booleans and null stay; a string stays only
 * as a plain name (a tag or attribute name), else it is `<text>`; a key that is not a plain name is `<key>`.
 */
export function maskFacts(value: unknown, depth = MASK_DEPTH): unknown {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') return value === '<key>' || isPlainName(value) ? value : '<text>';
  if (depth <= 0) return '<deep>';
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => maskFacts(item, depth - 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 100))
      out[isPlainName(key) ? key : '<key>'] = maskFacts(child, depth - 1);
    return out;
  }
  return '<other>';
}

const numberAt = (facts: unknown, ...path: string[]): number => {
  let at = facts;
  for (const key of path) at = at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined;
  return typeof at === 'number' && Number.isFinite(at) ? at : 0;
};

const evaluate = (target: Page | Frame, code: string): Promise<unknown> =>
  (target.evaluate(code) as Promise<unknown>).catch((): unknown => null);

const pathOf = (url: string): string => {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return '/';
  }
};

export interface AppleProbeOptions {
  page: Page;
  origins: ProviderOriginSet;
  /** The provider's domains and app hosts, whose request hosts and paths a diagnosis prints. */
  domains: readonly string[];
  diagnose: boolean;
  /** Receives each diagnosis line (`diagnose <json>`). */
  diagnostic: (line: string) => void;
  settleMs?: number;
  /** How long the identity read waits for a signal. */
  identityTimeoutMs?: number;
}

/** Runs the probe in `page` and returns its counts. Numbers and booleans only. */
export async function probeApplePage(o: AppleProbeOptions): Promise<Record<string, number | boolean>> {
  const { page } = o;
  const recorder = o.diagnose ? recordExchanges(page, o.domains) : undefined;
  try {
    await page.goto(identityUrl('apple', o.origins), { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    await page.waitForTimeout(o.settleMs ?? APPLE_SETTLE_MS).catch(() => undefined);
    const read = await readSignedInIdentity(page, 'apple', o.origins, {
      navigate: false,
      ...(o.identityTimeoutMs !== undefined ? { timeoutMs: o.identityTimeoutMs } : {}),
    });
    let onApp = false;
    try {
      onApp = new URL(page.url()).origin === new URL(identityUrl('apple', o.origins)).origin;
    } catch {
      onApp = false;
    }
    const facts = maskFacts(await evaluate(page, APPLE_PAGE_FACTS));
    const frames = page.frames();
    const counts: Record<string, number | boolean> = {
      signed_in: read.kind === 'signed-in',
      signed_out: read.kind === 'signed-out',
      needs_update: read.kind === 'needs-update',
      on_app_origin: onApp,
      frames: frames.length,
      elements: numberAt(facts, 'elements'),
      iframes: numberAt(facts, 'iframes'),
      buttons: numberAt(facts, 'buttons'),
      inputs: numberAt(facts, 'inputs'),
      labelled_elements: Array.isArray((facts as { labelled?: unknown } | null)?.labelled)
        ? (facts as { labelled: unknown[] }).labelled.length
        : 0,
      local_storage_keys: numberAt(facts, 'localStorage', 'count'),
      session_storage_keys: numberAt(facts, 'sessionStorage', 'count'),
    };
    if (!o.diagnose) return counts;

    const dom = maskFacts(await evaluate(page, APPLE_DOM_STRUCTURE));
    o.diagnostic(`diagnose ${JSON.stringify({ source: 'apple', operation: 'page', page: facts, dom })}`);
    const described = [];
    for (const frame of frames.slice(0, FRAME_LIMIT))
      described.push({
        main: frame === page.mainFrame(),
        host: maskHost(frame.url(), o.domains),
        path: maskPath(pathOf(frame.url())),
        facts: frame === page.mainFrame() ? null : maskFacts(await evaluate(frame, APPLE_PAGE_FACTS)),
      });
    o.diagnostic(
      `diagnose ${JSON.stringify({ source: 'apple', operation: 'frames', frames: described, more: Math.max(0, frames.length - FRAME_LIMIT) })}`,
    );
    const requests = recorder ? await recorder.since(0, REQUEST_LIMIT) : [];
    counts.requests_seen = recorder?.mark() ?? 0;
    o.diagnostic(`diagnose ${JSON.stringify({ source: 'apple', operation: 'requests', requests })}`);
    return counts;
  } finally {
    recorder?.stop();
  }
}
