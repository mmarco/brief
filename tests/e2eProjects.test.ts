/**
 * run-e2e-in-parallel: every e2e spec runs in exactly one Playwright project,
 * and the specs that share something outside the machine run in `real`, one
 * at a time. Reads the pattern module, never playwright.config.ts, which would
 * load `@playwright/test` under Vitest.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { e2eProject } from '../e2e/helpers/projects';

const specs = readdirSync(join(import.meta.dirname, '..', 'e2e')).filter((f) => f.endsWith('.spec.ts'));

describe('e2e projects', () => {
  it('finds the specs', () => {
    expect(specs.length).toBeGreaterThan(0);
  });

  // gate is testIgnore(REAL_SPEC) and real is testMatch(REAL_SPEC), so each
  // spec is in exactly one; what can drift is how a path is matched.
  it('matches a spec the same way by bare name or absolute path', () => {
    for (const spec of specs) {
      expect(e2eProject(spec), spec).toBe(e2eProject(join('/repo', 'e2e', spec)));
    }
  });

  it('runs the specs that share an outside resource one at a time', () => {
    const shared = [
      'qa-real-llm.spec.ts', // LLM API: 30 requests per minute per account
      'qa-real-tool-ask.spec.ts',
      'qa-real-gmail.spec.ts', // Google consent in the browser
      'qa-real-gmail-compose.spec.ts', // Google consent; sends one message to the account itself
      'qa-real-google-calendar.spec.ts',
      'qa-real-google-contacts.spec.ts',
      'qa-real-whatsapp.spec.ts', // a person scans the linking code
      'qa-real-slack.spec.ts', // a person signs in to Slack; one workspace's request pace
      ...specs.filter((f) => f.startsWith('manuscript-')), // one evidence folder
    ];
    for (const spec of shared) {
      expect(specs, spec).toContain(spec);
      expect(e2eProject(spec), spec).toBe('real');
    }
  });

  // complete-uat-ws10-navigation-recovery tasks 3.5 and 3.6: the fixture measurement runs beside the gate specs; the
  // real-copy measurement reads the normal profile, so it runs alone in `real`.
  it('puts the WS-10 measurement specs in their projects', () => {
    expect(specs).toContain('perf-navigation.spec.ts');
    expect(e2eProject('perf-navigation.spec.ts')).toBe('gate');
    expect(specs).toContain('qa-real-perf-navigation.spec.ts');
    expect(e2eProject('qa-real-perf-navigation.spec.ts')).toBe('real');
  });

  // compact-inbox-density-and-controls 8.1: reference captures run only in the opt-in `references` project.
  it('puts the reference captures in the opt-in references project', () => {
    expect(e2eProject('inbox-density-references.spec.ts')).toBe('references');
    expect(e2eProject('/repo/e2e/inbox-density-references.spec.ts')).toBe('references');
    expect(e2eProject('inbox-filters.spec.ts')).toBe('gate');
  });

  it('keeps fixture specs in the gate project', () => {
    for (const spec of ['increment-3.spec.ts', 'reader-media.spec.ts', 'whatsapp.spec.ts', 'obsidian.spec.ts']) {
      expect(e2eProject(spec), spec).toBe('gate');
    }
    // A name that only contains the prefix mid-word stays in gate.
    expect(e2eProject('e2e/not-qa-real-thing.spec.ts')).toBe('gate');
  });
});
