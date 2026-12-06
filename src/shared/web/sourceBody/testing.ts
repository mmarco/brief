/**
 * Test helpers for the source body converters. A test that calls
 * `renderBody` must run in the jsdom environment
 * (`// @vitest-environment jsdom`).
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { obsidianRemarkPlugins, remarkPluginsFor } from '../obsidianMarkdown';
import type { BodyDialect } from './bodyDialect';

/** The part of a DOM element the tests read. This file also compiles without the DOM library. */
export interface RenderedElement {
  readonly tagName: string;
  readonly textContent: string | null;
  querySelector(selector: string): RenderedElement | null;
  querySelectorAll(selector: string): ArrayLike<RenderedElement> & Iterable<RenderedElement>;
  closest(selector: string): RenderedElement | null;
}

/** Every element that shows formatting. A literal body must produce none of them. */
export const FORMATTING_ELEMENTS = [
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'blockquote',
  'pre',
  'code',
  'em',
  'strong',
  'del',
  'table',
  'mark',
  'hr',
] as const;

/**
 * The HTML of display Markdown as the viewer parses it: raw HTML skipped, no
 * images, and the viewer's plugins for `dialect` (`remarkPluginsFor`). With
 * no dialect, the plugins are the shared grammar of an Ask answer.
 */
export function renderMarkup(markdown: string, dialect?: BodyDialect): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, {
      children: markdown,
      remarkPlugins: dialect === undefined ? obsidianRemarkPlugins : remarkPluginsFor(dialect),
      skipHtml: true,
      disallowedElements: ['img'],
    }),
  );
}

/** Render display Markdown as the viewer parses it (see `renderMarkup`). */
export function renderBody(markdown: string, dialect?: BodyDialect): RenderedElement {
  const doc = (globalThis as { document?: { createElement(tag: 'div'): RenderedElement & { innerHTML: string } } })
    .document;
  if (!doc) throw new Error('renderBody needs the jsdom test environment');
  const host = doc.createElement('div');
  host.innerHTML = renderMarkup(markdown, dialect);
  return host;
}

/**
 * The text a reader compares: U+00A0 reads as a space, and line breaks are
 * ignored (a source line break and a paragraph break both separate lines).
 */
export function comparableText(text: string | null): string {
  return (text ?? '').replaceAll(' ', ' ').replace(/[\r\n]/g, '');
}
