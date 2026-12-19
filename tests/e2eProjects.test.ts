/**
 * run-e2e-in-parallel: every e2e spec runs in exactly one Playwright project,
 * and the specs that share something outside the machine run in `real`, one
 * at a time. Reads the pattern module, never playwright.config.ts, which would
 * load `@playwright/test` under Vitest.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { GATE_IGNORE, LIVE_SPEC, PERSONAL_SPEC, REAL_SPEC, e2eProject, optInProjects } from '../e2e/helpers/projects';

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

  // add-personal-test-profiles task 1.3: the personal and live specs run only in their opt-in projects.
  it('puts the personal- and live- specs in their opt-in projects, never in gate or real', () => {
    expect(e2eProject('personal-smoke.spec.ts')).toBe('personal');
    expect(e2eProject('/repo/e2e/personal-smoke.spec.ts')).toBe('personal');
    expect(e2eProject('live-guard.spec.ts')).toBe('live');
    expect(e2eProject('C:\\repo\\e2e\\live-send.spec.ts')).toBe('live');
    // A name that only contains the prefix mid-word stays in gate.
    expect(e2eProject('e2e/not-live-thing.spec.ts')).toBe('gate');
    expect(e2eProject('e2e/impersonal-thing.spec.ts')).toBe('gate');
    for (const file of ['personal-smoke.spec.ts', 'live-send.spec.ts']) expect(REAL_SPEC.test(file), file).toBe(false);
    expect(GATE_IGNORE).toContain(PERSONAL_SPEC);
    expect(GATE_IGNORE).toContain(LIVE_SPEC);
  });

  it('makes each opt-in project only with its switch', () => {
    expect(optInProjects({})).toEqual([]);
    expect(optInProjects({ BRIEF_PERSONAL_TESTS: '0', BRIEF_LIVE_TESTS: 'yes' })).toEqual([]);
    expect(optInProjects({ BRIEF_PERSONAL_TESTS: '1' }).map((p) => p.name)).toEqual(['personal']);
    expect(optInProjects({ BRIEF_LIVE_TESTS: '1' })).toEqual([
      { name: 'live', testMatch: LIVE_SPEC, workers: 1, retries: 0 },
    ]);
    expect(optInProjects({ BRIEF_PERSONAL_TESTS: '1' })[0]).toMatchObject({ testMatch: PERSONAL_SPEC });
    expect(
      optInProjects({ BRIEF_REFERENCE_CAPTURE: '1', BRIEF_PERSONAL_TESTS: '1', BRIEF_LIVE_TESTS: '1' }).map(
        (p) => p.name,
      ),
    ).toEqual(['references', 'personal', 'live']);
  });

  it('sends the output of the personal and live projects to the folder it is given, and of no other project', () => {
    const env = { BRIEF_REFERENCE_CAPTURE: '1', BRIEF_PERSONAL_TESTS: '1', BRIEF_LIVE_TESTS: '1' };
    const projects = optInProjects(env, () => '/owned/test-output');
    expect(projects.map((p) => [p.name, p.outputDir])).toEqual([
      ['references', undefined],
      ['personal', '/owned/test-output'],
      ['live', '/owned/test-output'],
    ]);
    // The folder is asked for only while a personal or live project exists.
    let asked = 0;
    optInProjects({ BRIEF_REFERENCE_CAPTURE: '1' }, () => {
      asked++;
      return '/owned/test-output';
    });
    expect(asked).toBe(0);
  });
});
