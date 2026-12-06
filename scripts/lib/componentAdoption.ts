/**
 * Read-only adoption check. Exceptions are explicit reviewed source shapes, not file allowlists.
 * The checks read literal attribute initializer text, so a class passed through a variable or prop is not detected.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectControlSites, type ControlSite } from '../component-census';

export interface ControlException {
  path: string;
  shape: string;
  count: number;
  reason: string;
}
interface AdoptionIssue {
  path: string;
  line: number;
  owner: string;
  kind:
    | 'raw-button'
    | 'private-modifier'
    | 'legacy-skin-class'
    | 'exception-count'
    | 'unrecorded-style-override'
    | 'stale-style-exception'
    | 'unrecorded-button-rule'
    | 'stale-button-rule'
    | 'unknown-button-class';
  reason: string;
}
/** A stylesheet rule outside the shared skin that selects a shared-control class. */
export interface StyleOverride {
  path: string;
  selector: string;
}
export interface StyleException extends StyleOverride {
  pattern: string;
  reason: string;
}
const SHARED_SKIN = 'src/renderer/src/components/ui/ui.css';
const SHARED_CONTROL_CLASS = /brief-ui-(?:button|icon-button)/;
const FOUNDATION = 'src/renderer/src/components/ui/button.tsx';
const SHARED_ACTIONS = new Set(['Button', 'IconButton', 'InlineAction']);
/** Global native-button skin classes in styles.css; shared actions express them through `variant` and `size`. */
export const LEGACY_SKIN_CLASSES = ['secondary', 'compact'] as const;
const LEGACY_SKIN = new Set<string>(LEGACY_SKIN_CLASSES);

export function controlShape(site: ControlSite): string {
  const attributes = Object.fromEntries(
    Object.entries(site.attributes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => [key, value.replace(/\s+/g, ' ')]),
  );
  return JSON.stringify({ owner: site.owner, tag: site.tag, attributes, text: site.text.replace(/\s+/g, ' ') });
}

export function inspectControlAdoption(
  sites: readonly ControlSite[],
  exceptions: readonly ControlException[],
): AdoptionIssue[] {
  const issues: AdoptionIssue[] = [];
  const key = (path: string, shape: string) => JSON.stringify([path, shape]);
  const allowed = new Map(exceptions.map((entry) => [key(entry.path, entry.shape), entry]));
  const observed = new Map<string, number>();
  for (const site of sites) {
    if (site.path !== FOUNDATION && site.attributes.className?.includes('brief-ui-button--')) {
      issues.push({
        path: site.path,
        line: site.line,
        owner: site.owner,
        kind: 'private-modifier',
        reason: 'Use Button/IconButton semantic props instead of private class assembly.',
      });
    }
    if (
      site.path !== FOUNDATION &&
      SHARED_ACTIONS.has(site.tag) &&
      (site.attributes.className ?? '').split(/[^A-Za-z0-9_-]+/).some((token) => LEGACY_SKIN.has(token))
    ) {
      issues.push({
        path: site.path,
        line: site.line,
        owner: site.owner,
        kind: 'legacy-skin-class',
        reason: 'Use the variant and size props; do not pass the global secondary/compact skin classes.',
      });
    }
    if (site.tag !== 'button') continue;
    const shapeKey = key(site.path, controlShape(site));
    if (!allowed.has(shapeKey)) {
      issues.push({
        path: site.path,
        line: site.line,
        owner: site.owner,
        kind: 'raw-button',
        reason: 'Use a shared action interface, or record a reviewed specialized interaction shape.',
      });
    } else observed.set(shapeKey, (observed.get(shapeKey) ?? 0) + 1);
  }
  for (const [shapeKey, entry] of allowed) {
    const count = observed.get(shapeKey) ?? 0;
    if (!entry.reason.trim() || !Number.isInteger(entry.count) || entry.count < 1 || count !== entry.count) {
      issues.push({
        path: entry.path,
        line: 1,
        owner: 'exception record',
        kind: 'exception-count',
        reason: `Expected ${entry.count} documented specialized controls; found ${count}. Review the exception instead of regenerating it.`,
      });
    }
  }
  return issues;
}

/** Split on a separator character that is not inside parentheses or brackets. */
function splitTopLevel(text: string, separator: RegExp): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of text) {
    if (char === '(' || char === '[') depth += 1;
    if (char === ')' || char === ']') depth -= 1;
    if (depth === 0 && separator.test(char)) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

/**
 * True when a selector's subject can be any `<button>`: the subject compound names the `button` type without a class,
 * attribute or id on it, and does not exclude shared controls with `:not(.brief-ui-button…)`.
 */
export function selectsBareButton(selector: string): boolean {
  return splitTopLevel(selector, /,/).some((complex) => {
    const subject = splitTopLevel(complex, /[\s>+~]/).at(-1) ?? '';
    if (subject.includes(':not(.brief-ui-button')) return false;
    return [...subject.matchAll(/(^|[^\w.#-])button(?![\w-])/g)].some((match) => {
      const next = subject[match.index! + match[0].length];
      return next !== '.' && next !== '[' && next !== '#';
    });
  });
}

/** Properties a screen may set on a control it places: position in the flow, width limits and text wrapping, never appearance. */
const PLACEMENT_PROPERTY =
  /^(margin(-[a-z-]+)?|order|align-self|justify-self|place-self|flex(-[a-z-]+)?|grid(-[a-z-]+)?|max-width|min-width|white-space|text-align)$/;

/** True when every declaration in a rule body only places the element. */
export function onlyPlacesElements(body: string): boolean {
  const properties = body
    .split(';')
    .map((declaration) => declaration.split(':')[0]!.trim().toLowerCase())
    .filter(Boolean);
  return properties.length > 0 && properties.every((property) => PLACEMENT_PROPERTY.test(property));
}

/**
 * Rule preludes that reach every button in a region, so they can restyle shared controls (work package 5 backlog).
 * Rules that only place elements (margins, order, self-alignment) are screen placement and are not reported.
 */
export function parseButtonRegionRules(text: string, path: string): StyleOverride[] {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: StyleOverride[] = [];
  for (const match of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const selector = match[1]!.trim().replace(/\s+/g, ' ');
    if (!selector.startsWith('@') && selectsBareButton(selector) && !onlyPlacesElements(match[2]!))
      found.push({ path: path.replaceAll('\\', '/'), selector });
  }
  return found;
}

export function collectButtonRegionRules(root: string, projectRoot = process.cwd()): StyleOverride[] {
  return collectCss(root, projectRoot, parseButtonRegionRules);
}

/** Compares found stylesheet rules with reviewed records: an unrecorded rule and a stale record are both issues. */
function inspectRecorded(
  found: readonly StyleOverride[],
  records: readonly StyleException[],
  unrecorded: { kind: AdoptionIssue['kind']; reason: string },
  stale: { kind: AdoptionIssue['kind']; reason: string },
): AdoptionIssue[] {
  const key = (entry: StyleOverride) => JSON.stringify([entry.path, entry.selector]);
  const recorded = new Set(records.map(key));
  const present = new Set(found.map(key));
  const issue = (entry: StyleOverride, kind: { kind: AdoptionIssue['kind']; reason: string }): AdoptionIssue => ({
    path: entry.path,
    line: 1,
    owner: entry.selector,
    ...kind,
  });
  return [
    ...found.filter((entry) => !recorded.has(key(entry))).map((entry) => issue(entry, unrecorded)),
    ...records.filter((entry) => !present.has(key(entry)) || !entry.reason.trim()).map((entry) => issue(entry, stale)),
  ];
}

export function inspectButtonRegionRules(
  found: readonly StyleOverride[],
  records: readonly StyleException[],
): AdoptionIssue[] {
  return inspectRecorded(
    found,
    records,
    {
      kind: 'unrecorded-button-rule',
      reason:
        'A rule that selects every button in a region also restyles shared controls. Select a named class instead, exclude .brief-ui-button, or record it in component-button-region-rules.json.',
    },
    {
      kind: 'stale-button-rule',
      reason: 'The recorded region rule no longer exists or has no reason. Remove or update the record.',
    },
  );
}

/**
 * `button.<class>` selectors whose class appears in no renderer source file. A typo or a shell-mangled pseudo-class
 * (`button:hover` written as `button.over`) passes the region-rule check but styles nothing.
 */
export function findUnknownButtonClasses(found: readonly StyleOverride[], sourceText: string): AdoptionIssue[] {
  // Class names live in string and template literals; compare whole tokens, not substrings ("over" is in "hover").
  const tokens = new Set<string>();
  const code = sourceText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  for (const literal of code.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g)) {
    for (const token of (literal[1] ?? literal[2] ?? literal[3] ?? '').split(/[^\w-]+/)) if (token) tokens.add(token);
  }
  const issues: AdoptionIssue[] = [];
  for (const entry of found) {
    for (const match of entry.selector.matchAll(/(?:^|[^\w.#-])button\.([a-zA-Z][\w-]*)/g)) {
      if (!tokens.has(match[1]!)) {
        issues.push({
          path: entry.path,
          line: 1,
          owner: entry.selector,
          kind: 'unknown-button-class',
          reason: `No renderer source uses the class "${match[1]}". Fix the selector or remove the rule.`,
        });
      }
    }
  }
  return issues;
}

/** Every rule prelude in a stylesheet, for checks that read all selectors. */
export function parseRulePreludes(text: string, path: string): StyleOverride[] {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  return [...css.matchAll(/([^{};]+)\{/g)]
    .map((match) => match[1]!.trim().replace(/\s+/g, ' '))
    .filter((selector) => !selector.startsWith('@'))
    .map((selector) => ({ path: path.replaceAll('\\', '/'), selector }));
}

export function collectRulePreludes(root: string, projectRoot = process.cwd()): StyleOverride[] {
  return collectCss(root, projectRoot, parseRulePreludes);
}

/** Text of every non-test renderer TypeScript source, for class-usage checks. */
export function collectRendererSourceText(root: string): string {
  const parts: string[] = [];
  function walk(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.(test|spec)\./.test(entry.name)) {
        parts.push(readFileSync(path, 'utf8'));
      }
    }
  }
  walk(root);
  return parts.join('\n');
}

/** Rule preludes (not at-rules) that name a shared-control class, with comments removed and whitespace normalized. */
export function parseStyleOverrides(text: string, path: string): StyleOverride[] {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: StyleOverride[] = [];
  for (const match of css.matchAll(/([^{};]+)\{/g)) {
    const selector = match[1]!.trim().replace(/\s+/g, ' ');
    // A shared-control class inside :not() excludes shared controls; it does not restyle them.
    const named = selector.replace(/:not\([^()]*\)/g, '');
    if (!selector.startsWith('@') && SHARED_CONTROL_CLASS.test(named)) {
      found.push({ path: path.replaceAll('\\', '/'), selector });
    }
  }
  return found;
}

/** Every stylesheet under `root` except the shared skin, parsed with `parse`. */
function collectCss(
  root: string,
  projectRoot: string,
  parse: (text: string, path: string) => StyleOverride[],
): StyleOverride[] {
  const found: StyleOverride[] = [];
  function walk(directory: string): void {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      const rel = relative(projectRoot, path).replaceAll('\\', '/');
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && rel.endsWith('.css') && rel !== SHARED_SKIN) {
        found.push(...parse(readFileSync(path, 'utf8'), rel));
      }
    }
  }
  walk(root);
  return found;
}

export function collectStyleOverrides(root: string, projectRoot = process.cwd()): StyleOverride[] {
  return collectCss(root, projectRoot, parseStyleOverrides);
}

export function inspectStyleOverrides(
  found: readonly StyleOverride[],
  exceptions: readonly StyleException[],
): AdoptionIssue[] {
  return inspectRecorded(
    found,
    exceptions,
    {
      kind: 'unrecorded-style-override',
      reason:
        'Use a shared variant or size, keep screen CSS to placement, or record a reviewed reason in component-style-exceptions.json.',
    },
    {
      kind: 'stale-style-exception',
      reason: 'The recorded rule no longer exists or has no reason. Remove or update the record.',
    },
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sites = collectControlSites(resolve('src/renderer/src'));
  const exceptions = JSON.parse(
    readFileSync(resolve('docs/designs/component-control-exceptions.json'), 'utf8'),
  ) as ControlException[];
  const styleExceptions = JSON.parse(
    readFileSync(resolve('docs/designs/component-style-exceptions.json'), 'utf8'),
  ) as StyleException[];
  const regionRules = JSON.parse(
    readFileSync(resolve('docs/designs/component-button-region-rules.json'), 'utf8'),
  ) as StyleException[];
  const issues = [
    ...inspectControlAdoption(sites, exceptions),
    ...inspectStyleOverrides(collectStyleOverrides(resolve('src/renderer/src')), styleExceptions),
    ...inspectButtonRegionRules(collectButtonRegionRules(resolve('src/renderer/src')), regionRules),
    ...findUnknownButtonClasses(
      collectRulePreludes(resolve('src/renderer/src')),
      collectRendererSourceText(resolve('src/renderer/src')),
    ),
  ];
  process.stdout.write(
    JSON.stringify(
      {
        auditedSites: sites.length,
        documentedNativeShapes: exceptions.length,
        documentedStyleOverrides: styleExceptions.length,
        recordedButtonRegionRules: regionRules.length,
        issues,
      },
      null,
      2,
    ) + '\n',
  );
  if (issues.length) process.exitCode = 1;
}
