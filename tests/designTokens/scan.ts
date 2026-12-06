/**
 * Type guard (tighten-manuscript-design, docs/DESIGN.md "Typography"): six
 * roles on four sizes, nothing below 10pt, only the weights Brief ships as
 * font files, one label tracking, and no legacy color aliases.
 *
 * Every owned renderer stylesheet and every inline font style in a component
 * is read. Third-party CSS (Plyr, the lightbox, PDF.js) lives in
 * node_modules or resources and is never Brief's typography, so it is not
 * read. The exemptions are the Material Symbols glyph, whose font-size is an
 * icon's size, not text, and the collapsed rail's Inbox count (RAIL_COUNT_RULE).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import * as csstree from 'css-tree';

export const ROOT = join(__dirname, '..', '..', 'src', 'renderer', 'src');

function files(dir: string, ext: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return files(path, ext);
    return path.endsWith(ext) && !/\.test\.tsx?$/.test(path) ? [path] : [];
  });
}

/** The four sizes, in the units the tokens use and their pixel equivalents. */
const SIZES = new Set(['30pt', '40px', '15pt', '20px', '15px', '11.25pt', '10pt', '13.33px', 'inherit', '1em', '100%']);
const WEIGHTS = new Set(['400', '700', 'normal', 'bold', 'inherit']);
const TRACKING = new Set(['var(--brief-tracking-label)', '0', 'normal', 'inherit', '0.32em', '.32em']);
/** Legacy aliases the pre-Manuscript stylesheet used; the roles have their own names. */
const LEGACY_ALIAS = /var\(--(bg|fg|muted|border|accent|serif|sans|mono)\s*[,)]/;
/** A shorthand that only names a type token is a role by construction. */
const TOKEN_SHORTHAND = /^var\(--brief-type-[a-z-]+\)$/;
const ICON_RULE = /brief-icon/;
/**
 * The collapsed rail's Inbox count: 10px Mono, below the 10pt floor, the owner's 2026-12-04 choice for this count only
 * (unify-inbox-reader-headers D6; docs/DESIGN.md "Navigation").
 */
const RAIL_COUNT_RULE = /^\.brief-theme \.sidebar\[data-collapsed=["']true["']\] \.sidebar__count$/;

export interface Finding {
  file: string;
  line: number;
  text: string;
}

export function cssFindings(): Finding[] {
  const found: Finding[] = [];
  for (const path of files(ROOT, '.css')) {
    const file = relative(ROOT, path);
    const source = readFileSync(path, 'utf8');
    const ast = csstree.parse(source, { positions: true, parseValue: false, parseCustomProperty: false });
    csstree.walk(ast, {
      visit: 'Rule',
      enter(rule: csstree.Rule) {
        const selector = csstree.generate(rule.prelude);
        if (ICON_RULE.test(selector) || RAIL_COUNT_RULE.test(selector)) return;
        csstree.walk(rule.block, {
          visit: 'Declaration',
          enter(decl: csstree.Declaration) {
            const value = csstree
              .generate(decl.value)
              .trim()
              .replace(/\s*!important$/, '');
            const at = { file, line: decl.loc?.start.line ?? 0 };
            const bad = (why: string): void => {
              found.push({ ...at, text: `${decl.property}: ${value} (${why})` });
            };
            if (LEGACY_ALIAS.test(value)) bad('legacy alias');
            if (decl.property.startsWith('--')) return;
            if (decl.property === 'font-size' && !SIZES.has(value)) bad('size');
            if (decl.property === 'font-weight' && !WEIGHTS.has(value)) bad('weight');
            if (decl.property === 'letter-spacing' && !TRACKING.has(value)) bad('tracking');
            if (decl.property === 'font') {
              if (TOKEN_SHORTHAND.test(value) || value === 'inherit') return;
              const size = value.match(/(?:^|\s)(\d*\.?\d+(?:px|pt|em|rem|%))(?:\/|\s|$)/)?.[1];
              const weight = value.match(/(?:^|\s)(\d{3})(?:\s)/)?.[1];
              if (!size || !SIZES.has(size)) bad('size');
              if (weight && !WEIGHTS.has(weight)) bad('weight');
            }
          },
        });
      },
    });
  }
  return found;
}

export function inlineFindings(): Finding[] {
  const found: Finding[] = [];
  for (const path of files(ROOT, '.tsx')) {
    const file = relative(ROOT, path);
    if (file === join('components', 'ui', 'Icon.tsx')) continue;
    readFileSync(path, 'utf8')
      .split('\n')
      .forEach((text, index) => {
        if (
          /\b(fontSize|fontWeight|letterSpacing)\s*:/.test(text) ||
          /\btext-(xs|sm|base|lg|[2-9]?xl)\b/.test(text) ||
          LEGACY_ALIAS.test(text)
        ) {
          found.push({ file, line: index + 1, text: text.trim() });
        }
      });
  }
  return found;
}
