/**
 * Structure summaries for the real-account check runner (add-browser-session-sources task 12.3, `--diagnose` and
 * `--observe`). A summary tells the owner how a provider answer or a page region is built, so that a client can be
 * corrected against the real site. It never holds a value: no string, no number, no text content, no token, no cookie,
 * no address and no message content. It holds key names, value types, array lengths and element tag and attribute
 * names only, to depth 6.
 *
 * Key names can be values too (a map keyed by ids or addresses). A key that does not look like a plain field name is
 * replaced by `<key>`, and all such keys of one object are merged into 1 entry with their count.
 */

export const STRUCTURE_DEPTH = 6;
/** The most elements of one array that a summary describes one by one. */
const ARRAY_SAMPLE = 8;
/** The most keys of one object that a summary names. */
const KEY_LIMIT = 40;

export type Structure = string | { [key: string]: Structure } | Structure[];

/** A plain field name: letters first, at most 2 digits in a row, no address sign, not too long. */
export function isPlainName(name: string): boolean {
  if (!/^[A-Za-z_$][\w$.:-]{0,47}$/.test(name)) return false;
  if (/\d{3,}/.test(name)) return false;
  // Slack-style ids (T0123ABCD, C08XYZ) and long upper-case runs look like ids, not field names.
  if (/^[A-Z][A-Z0-9]{6,}$/.test(name)) return false;
  return true;
}

/** The structure of a JSON value: types, key names and array lengths only. */
export function describeValue(value: unknown, depth: number = STRUCTURE_DEPTH): Structure {
  if (value === null) return 'null';
  if (Array.isArray(value)) {
    if (depth <= 0) return `array(${value.length})`;
    const items = value.slice(0, ARRAY_SAMPLE).map((item) => describeValue(item, depth - 1));
    const distinct = new Set(items.map((item) => JSON.stringify(item)));
    if (items.length > 0 && distinct.size === 1) return { [`array(${value.length})`]: items[0]! };
    const out: Structure[] = [`array(${value.length})`, ...items];
    if (value.length > ARRAY_SAMPLE) out.push(`+${value.length - ARRAY_SAMPLE}`);
    return out;
  }
  switch (typeof value) {
    case 'string':
      return 'string';
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'object': {
      if (depth <= 0) return 'object';
      const out: { [key: string]: Structure } = {};
      const keys = Object.keys(value as object).sort();
      let masked = 0;
      let maskedShape: Structure | undefined;
      let named = 0;
      for (const key of keys) {
        const child = (value as Record<string, unknown>)[key];
        if (!isPlainName(key)) {
          masked += 1;
          maskedShape ??= describeValue(child, depth - 1);
          continue;
        }
        if (named >= KEY_LIMIT) continue;
        named += 1;
        out[key] = describeValue(child, depth - 1);
      }
      if (masked > 0) out[`<key>*${masked}`] = maskedShape ?? 'unknown';
      if (keys.length - masked > KEY_LIMIT) out['+keys'] = `${keys.length - masked - KEY_LIMIT}`;
      return out;
    }
    default:
      return typeof value;
  }
}

/** Google answers start with `)]}'` to stop script inclusion. */
const XSSI_PREFIX = /^\)\]\}'[^\n]*\n/;

/** The structure of an answer body: JSON when it parses, else its kind and length. */
export function describeBody(body: string | null | undefined, contentType: string | null | undefined): Structure {
  if (body === null || body === undefined) return 'none';
  const text = body.replace(XSSI_PREFIX, '');
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return describeValue(JSON.parse(text) as unknown);
    } catch {
      // Not JSON: fall through to the kind.
    }
  }
  const type = (contentType ?? '').toLowerCase();
  const kind = type.includes('html')
    ? 'html'
    : type.includes('json')
      ? 'json-unparsed'
      : type.includes('text')
        ? 'text'
        : type.includes('protobuf')
          ? 'protobuf'
          : 'other';
  return { [kind]: `length(${body.length})` };
}

/** The structure of a request body: JSON, form fields or multipart field names. */
export function describeRequestBody(
  body: string | null | undefined,
  contentType: string | null | undefined,
): Structure {
  if (body === null || body === undefined || body === '') return 'none';
  const type = (contentType ?? '').toLowerCase();
  if (type.includes('multipart/form-data')) {
    const names = [...body.matchAll(/name="([^"]{1,64})"/g)].map((m) => m[1]!);
    return { multipart: names.map((name) => (isPlainName(name) ? name : '<key>')) };
  }
  if (type.includes('application/x-www-form-urlencoded')) {
    const fields: { [key: string]: Structure } = {};
    for (const key of new URLSearchParams(body).keys()) fields[isPlainName(key) ? key : '<key>'] = 'string';
    return { form: fields };
  }
  return describeBody(body, contentType);
}

/** A path segment that names a route, not a record: letters, dots, dashes, underscores and at most 2 digits. */
const PLAIN_SEGMENT = /^(?:[A-Za-z][A-Za-z._~-]{0,47}\d{0,2}|\d{1,2})$/;

/**
 * Query parameters whose value names an operation, not a record (`action=FindItem`, `rpcids=…`). Their value is
 * kept when it is a plain name; every other query value is `<id>`.
 */
const OPERATION_PARAMS: ReadonlySet<string> = new Set([
  'action',
  'app',
  'rpcids',
  'view',
  'act',
  'disp',
  'rt',
  'op',
  'operationName',
  '_x_reason',
  '_x_mode',
]);

const operationValue = (name: string, value: string): string =>
  OPERATION_PARAMS.has(name) && value.split(',').every((part) => isPlainName(part) && !part.includes(':'))
    ? value
    : '<id>';

/** The path of a request with every id replaced by `<id>`, and every query value that is not an operation name. */
export function maskPath(pathWithQuery: string): string {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://mask.invalid');
  } catch {
    return '<path>';
  }
  const path = url.pathname
    .split('/')
    .map((segment) => {
      if (segment === '') return segment;
      let decoded: string;
      try {
        decoded = decodeURIComponent(segment);
      } catch {
        return '<id>';
      }
      // A long segment with upper and lower case letters is an encoded id, not a route name.
      const encodedId = decoded.length > 20 && /[A-Z]/.test(decoded) && /[a-z]/.test(decoded);
      return !encodedId && PLAIN_SEGMENT.test(decoded) && isPlainName(decoded.replace(/^\d{1,2}$/, 'n'))
        ? decoded
        : '<id>';
    })
    .join('/');
  const names = [...new Set(url.searchParams.keys())].sort();
  const query = names
    .map((name) =>
      isPlainName(name) ? `${name}=${operationValue(name, url.searchParams.get(name) ?? '')}` : '<key>=<id>',
    )
    .join('&');
  return query ? `${path}?${query}` : path;
}

/**
 * The host of a request when it belongs to the provider (one of its registrable domains or app hosts), else
 * `<host>`. A host outside the provider can name an organization.
 */
export function maskHost(url: string, providerDomains: readonly string[]): string {
  let host: string;
  try {
    host = new URL(url).host.toLowerCase();
  } catch {
    return '<host>';
  }
  const hostname = host.replace(/:\d+$/, '');
  return providerDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`)) ? host : '<host>';
}

/** Header names only, lower case and sorted. Values never leave. */
export function headerNames(headers: Readonly<Record<string, string>>): string[] {
  return [...new Set(Object.keys(headers).map((name) => name.toLowerCase()))].sort();
}

/** The DOM structure that `describeDomInPage` returns: tags, attribute names and child counts. */
export interface DomStructure {
  tag: string;
  attrs?: string[];
  children?: DomStructure[];
  /** How many siblings in a row had this same structure. */
  repeat?: number;
  /** Children past the limit. */
  more?: number;
}

/**
 * Runs inside the page: the structure of `selector` (or the body) to `depth`. Tag names and attribute names only;
 * never an attribute value or text content. It must not use a name from outside its body.
 */
export function describeDomInPage(args: { selector: string | null; depth: number }): DomStructure | null {
  type El = { tagName: string; attributes: ArrayLike<{ name: string }>; children: ArrayLike<El> };
  const g = globalThis as unknown as { document: { body: El | null; querySelector(selector: string): El | null } };
  const CHILD_LIMIT = 12;
  const describe = (el: El, depth: number): { tag: string; attrs?: string[]; children?: unknown[]; more?: number } => {
    const out: { tag: string; attrs?: string[]; children?: unknown[]; more?: number } = {
      tag: el.tagName.toLowerCase(),
    };
    const attrs = Array.from(el.attributes, (a) => a.name).sort();
    if (attrs.length > 0) out.attrs = attrs;
    if (depth <= 0 || el.children.length === 0) return out;
    const children: Array<{ shape: unknown; key: string; repeat: number }> = [];
    let more = 0;
    for (const child of Array.from(el.children)) {
      const shape = describe(child, depth - 1);
      const key = JSON.stringify(shape);
      const last = children[children.length - 1];
      if (last && last.key === key) last.repeat += 1;
      else if (children.length < CHILD_LIMIT) children.push({ shape, key, repeat: 1 });
      else more += 1;
    }
    out.children = children.map((c) => (c.repeat > 1 ? { ...(c.shape as object), repeat: c.repeat } : c.shape));
    if (more > 0) out.more = more;
    return out;
  };
  let root: El | null = null;
  try {
    root = args.selector ? g.document.querySelector(args.selector) : g.document.body;
  } catch {
    root = null;
  }
  return root ? (describe(root, args.depth) as DomStructure) : null;
}
