/**
 * ExplainerModal copy + structure tests.
 *
 * Renders to static markup (no DOM events). Interactive behavior — Esc
 * to cancel, click-backdrop to cancel, primary button focus on open —
 * needs the real DOM and is covered by e2e/increment-6.spec.ts in a
 * follow-up. The structural and copy assertions here protect against
 * accidental copy regressions, which is the real risk for an
 * informational pre-prompt.
 */

import React from 'react';
import { describe, expect, test } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExplainerModal, EXPLAINER_COPY } from './ExplainerModal.js';

function render(connectorId: 'apple-contacts' | 'apple-notes'): string {
  return renderToStaticMarkup(
    React.createElement(ExplainerModal, {
      connectorId,
      onContinue: () => {},
      onCancel: () => {},
    }),
  );
}

describe('ExplainerModal copy', () => {
  test('apple-contacts: title + every paragraph + primary button text appear', () => {
    const html = render('apple-contacts');
    const copy = EXPLAINER_COPY['apple-contacts'];
    expect(html).toContain(copy.title);
    for (const p of copy.paragraphs) expect(html).toContain(p);
    expect(html).toContain(copy.primary);
    expect(html).toContain('Cancel');
  });

  test('apple-notes: explainer mentions Full Disk Access and "open System Settings" CTA', () => {
    const html = render('apple-notes');
    const copy = EXPLAINER_COPY['apple-notes'];
    expect(html).toContain(copy.title);
    expect(html).toContain('Full Disk Access');
    expect(html).toContain('NoteStore.sqlite');
    expect(copy.primary).toBe('Open System Settings');
    expect(html).toContain(copy.primary);
  });

  test('both variants emit the modal role with aria-modal and labelled title', () => {
    for (const id of ['apple-contacts', 'apple-notes'] as const) {
      const html = render(id);
      expect(html).toMatch(/role="dialog"/);
      expect(html).toMatch(/aria-modal="true"/);
      expect(html).toMatch(/aria-labelledby="explainer-title"/);
      expect(html).toContain(`data-testid="explainer-${id}"`);
    }
  });

  test('every connector has at least 3 paragraphs of explainer copy', () => {
    expect(EXPLAINER_COPY['apple-contacts'].paragraphs.length).toBeGreaterThanOrEqual(3);
    expect(EXPLAINER_COPY['apple-notes'].paragraphs.length).toBeGreaterThanOrEqual(3);
  });

  test('copy never claims write access (we are read-only)', () => {
    const all = [...EXPLAINER_COPY['apple-contacts'].paragraphs, ...EXPLAINER_COPY['apple-notes'].paragraphs].join(' ');
    expect(all).not.toMatch(/\b(write|modify|edit|change)\s+(your|the)/i);
    // Sanity: each connector explicitly says we don't modify.
    expect(EXPLAINER_COPY['apple-contacts'].paragraphs.join(' ')).toMatch(/never modify/);
    expect(EXPLAINER_COPY['apple-notes'].paragraphs.join(' ')).toMatch(/never modify/);
  });

  test('copy promises data stays local', () => {
    expect(EXPLAINER_COPY['apple-contacts'].paragraphs.join(' ')).toMatch(/stays on your Mac/);
    expect(EXPLAINER_COPY['apple-notes'].paragraphs.join(' ')).toMatch(/stays on your Mac/);
  });
});
