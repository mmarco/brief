/**
 * The WhatsApp mute and star shape probe of the check runner (add-browser-session-sources, owner decision
 * 2026-12-07). It reads, in the page and read-only, where WhatsApp Web keeps a chat's mute state and a message's star:
 * the React properties of the chat list rows and of the open chat's message rows, and the markup icons of both. It
 * clicks nothing and opens no chat.
 *
 * The page part returns field paths (`d<depth>.<prop>.<field>:<kind>`), icon names and counts. The Node part keeps only
 * safe names and numbers: no value of a field, no chat id, no name and no text leaves it.
 */

/** What the page part returns. Field paths and icon names, each with a count. */
export interface WhatsappProbeRaw {
  rows: number;
  messages: number;
  /** Field paths of mute candidates on the chat rows, with the number of rows that have each. */
  muteFields: Record<string, number>;
  /** Field paths of star candidates on the message rows and on the chat rows' loaded messages. */
  starFields: Record<string, number>;
  /** For each numeric mute path: how many rows hold 0, -1, a future time and a past time. */
  muteValues: Record<string, { zero: number; always: number; future: number; past: number; other: number }>;
  /** For each boolean star path: how many hold true. */
  starTrue: Record<string, number>;
  /** Markup: the `data-icon` and `data-testid` names that contain "mute" or "star", with counts. */
  muteIcons: Record<string, number>;
  starIcons: Record<string, number>;
  /** Rows with a mute icon whose value path says muted, and rows where icon and value disagree. */
  iconAgrees: number;
  iconDisagrees: number;
}

/** The arguments of the page part. */
export interface WhatsappProbeArgs {
  fiber: string;
  row: string;
  cell: string;
  messageRow: string;
  now: number;
}

/**
 * Runs in the page. Self-contained. It reads properties only; it never calls a function of the page.
 */
export function probeWhatsappInPage(s: WhatsappProbeArgs): WhatsappProbeRaw {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- page objects, reduced to names and counts
  type Any = any;
  const d = (globalThis as Any).document;
  const safe = <T>(read: () => T): T | undefined => {
    try {
      return read();
    } catch {
      return undefined;
    }
  };
  const NAME = /^[A-Za-z_$][\w$]{0,40}$/;
  const MUTE = /mute/i;
  const STAR = /star/i;
  const kind = (v: unknown): string =>
    v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'object' : typeof v;
  const bump = (into: Record<string, number>, key: string, n = 1): void => {
    into[key] = (into[key] ?? 0) + n;
  };
  /** The names of an object: own keys and the getters of its first 2 prototypes, safe names only. */
  const namesOf = (o: Any): string[] => {
    const names = new Set<string>();
    for (const k of safe(() => Object.keys(o)) ?? []) if (NAME.test(k)) names.add(k);
    let proto = safe(() => Object.getPrototypeOf(o));
    for (let i = 0; proto && proto !== Object.prototype && i < 2; i++) {
      for (const k of safe(() => Object.getOwnPropertyNames(proto)) ?? []) {
        const desc = safe(() => Object.getOwnPropertyDescriptor(proto, k));
        if (desc?.get && NAME.test(k)) names.add(k);
      }
      proto = safe(() => Object.getPrototypeOf(proto));
    }
    return [...names].slice(0, 400);
  };
  const plain = (v: unknown): boolean => !!v && typeof v === 'object' && !Array.isArray(v) && !(v as Any).nodeType;
  /** Each field path below `o` (2 levels) whose name matches `re`, or that is inside such a field, with its value. */
  const matches = (o: Any, prefix: string, re: RegExp, depth: number, out: Map<string, unknown>, inside = false) => {
    for (const k of namesOf(o)) {
      const v = safe(() => o[k]);
      if (typeof v === 'function') continue;
      const hit = inside || re.test(k);
      if (hit) out.set(`${prefix}.${k}:${kind(v)}`, v);
      if (depth > 0 && plain(v) && (hit || /^(chat|contact|msg|model|data)$/i.test(k)))
        matches(v, `${prefix}.${k}`, re, depth - 1, out, hit);
    }
  };
  const fiberOf = (el: Any): Any => {
    const key = el ? Object.keys(el).find((k) => k.startsWith(s.fiber)) : undefined;
    return key ? el[key] : null;
  };
  const walk = (el: Any, levels: number, re: RegExp): Map<string, unknown> => {
    const out = new Map<string, unknown>();
    let fiber = fiberOf(el);
    for (let i = 0; fiber && i < levels; i++, fiber = fiber.return) {
      const props = fiber.memoizedProps;
      if (props && typeof props === 'object') matches(props, `d${i}`, re, 2, out);
    }
    return out;
  };
  const icons = (scope: Any, re: RegExp, into: Record<string, number>): boolean => {
    let any = false;
    for (const el of Array.from(scope.querySelectorAll('[data-icon], [data-testid]')) as Any[]) {
      for (const attr of ['data-icon', 'data-testid']) {
        const v = el.getAttribute(attr);
        if (v && re.test(v) && /^[\w-]{1,60}$/.test(v)) {
          bump(into, `${attr}=${v}`);
          any = true;
        }
      }
    }
    return any;
  };

  const raw: WhatsappProbeRaw = {
    rows: 0,
    messages: 0,
    muteFields: {},
    starFields: {},
    muteValues: {},
    starTrue: {},
    muteIcons: {},
    starIcons: {},
    iconAgrees: 0,
    iconDisagrees: 0,
  };
  for (const row of Array.from(d.querySelectorAll(s.row)) as Any[]) {
    const cell = row.querySelector(s.cell);
    if (!cell) continue;
    raw.rows += 1;
    const icon = icons(row, MUTE, raw.muteIcons);
    icons(row, STAR, raw.starIcons);
    let muted: boolean | null = null;
    for (const [path, v] of walk(cell, 20, MUTE)) {
      bump(raw.muteFields, path);
      if (typeof v === 'number') {
        const tally = (raw.muteValues[path] ??= { zero: 0, always: 0, future: 0, past: 0, other: 0 });
        if (v === 0) tally.zero += 1;
        else if (v === -1) tally.always += 1;
        else if (v > 0 && v * 1000 > s.now) tally.future += 1;
        else if (v > 0) tally.past += 1;
        else tally.other += 1;
        if (/expiration/i.test(path)) muted = v === -1 || (v > 0 && v * 1000 > s.now);
      }
      if (typeof v === 'boolean' && muted === null && /isMuted/i.test(path)) muted = v;
    }
    if (muted !== null) {
      if (muted === icon) raw.iconAgrees += 1;
      else raw.iconDisagrees += 1;
    }
    // The chat's loaded messages, when the row's chat holds them: a star without opening the chat.
    let fiber = fiberOf(cell);
    for (let i = 0; fiber && i < 20; i++, fiber = fiber.return) {
      const chat = safe(() => fiber.memoizedProps?.chat);
      if (!plain(chat)) continue;
      const models = safe(() => chat.msgs?._models) ?? safe(() => chat.msgs?.models);
      if (!Array.isArray(models)) break;
      bump(raw.starFields, `row.d${i}.chat.msgs:array`);
      for (const msg of models.slice(0, 500)) {
        const star = safe(() => msg?.star);
        bump(raw.starFields, `row.chat.msgs[].star:${kind(star)}`);
        if (star === true) bump(raw.starTrue, 'row.chat.msgs[].star');
      }
      break;
    }
  }
  for (const row of Array.from(d.querySelectorAll(s.messageRow)) as Any[]) {
    raw.messages += 1;
    icons(row.closest('[role="row"]') ?? row, STAR, raw.starIcons);
    for (const [path, v] of walk(row, 12, STAR)) {
      bump(raw.starFields, path);
      if (v === true) bump(raw.starTrue, path);
    }
  }
  return raw;
}

const SAFE_PATH =
  /^(row\.)?(d\d{1,2}|chat)(\.[A-Za-z_$][\w$]{0,40}(\[\])?){1,4}:(number|boolean|string|object|array|null|undefined|bigint|symbol)$/;
const SAFE_ICON = /^data-(icon|testid)=[\w-]{1,60}$/;
const MAX_ENTRIES = 40;

const keep = <T>(from: Record<string, T>, ok: RegExp): Record<string, T> =>
  Object.fromEntries(
    Object.entries(from)
      .filter(([k]) => ok.test(k))
      .slice(0, MAX_ENTRIES),
  );

/** The probe's facts as the runner prints them: safe names and counts only. */
export function summarizeWhatsappProbe(raw: WhatsappProbeRaw): {
  counts: Record<string, number>;
  structure: {
    muteFields: Record<string, number>;
    starFields: Record<string, number>;
    muteValues: WhatsappProbeRaw['muteValues'];
    starTrue: Record<string, number>;
    muteIcons: Record<string, number>;
    starIcons: Record<string, number>;
  };
} {
  const muteValues = keep(raw.muteValues, SAFE_PATH);
  const starTrue = keep(raw.starTrue, SAFE_PATH);
  const expiration = Object.entries(muteValues).find(([k]) => /expiration:number$/i.test(k))?.[1];
  const iconRows = Object.values(keep(raw.muteIcons, SAFE_ICON)).reduce((a, b) => Math.max(a, b), 0);
  const counts: Record<string, number> = {
    probe_chat_rows: raw.rows,
    probe_message_rows: raw.messages,
    probe_mute_fields: Object.keys(keep(raw.muteFields, SAFE_PATH)).length,
    probe_star_fields: Object.keys(keep(raw.starFields, SAFE_PATH)).length,
    probe_mute_icon_rows: iconRows,
    probe_mute_icon_agrees: raw.iconAgrees,
    probe_mute_icon_disagrees: raw.iconDisagrees,
    probe_starred_messages: Object.values(starTrue).reduce((a, b) => Math.max(a, b), 0),
  };
  if (expiration) {
    counts.probe_muted_until = expiration.future;
    counts.probe_muted_always = expiration.always;
    counts.probe_mute_expired = expiration.past;
    counts.probe_not_muted = expiration.zero;
  }
  return {
    counts,
    structure: {
      muteFields: keep(raw.muteFields, SAFE_PATH),
      starFields: keep(raw.starFields, SAFE_PATH),
      muteValues,
      starTrue,
      muteIcons: keep(raw.muteIcons, SAFE_ICON),
      starIcons: keep(raw.starIcons, SAFE_ICON),
    },
  };
}
