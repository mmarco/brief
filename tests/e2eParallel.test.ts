import { describe, expect, it } from 'vitest';
import { readdirSync } from 'node:fs';
import serial from '../playwright.config';
import parallel from '../playwright.parallel.config';
import { ISOLATED_DELIVERY_SPEC } from '../e2e/helpers/executionLanes';
import { GATE_IGNORE, LIVE_SPEC, PERSONAL_SPEC, REFERENCE_SPEC } from '../e2e/helpers/projects';

describe('isolated Electron delivery phase', () => {
  it('preserves the default serial Windows gate', () => {
    expect(serial.workers).toBe(process.platform === 'win32' ? 1 : 3);
    expect(serial.projects?.map((p) => p.name)).toEqual(['gate', 'real']);
  });

  it('finishes two-worker delivery before serial foreground and real acceptance', () => {
    expect(parallel.workers).toBe(2);
    const [delivery, gate, real] = parallel.projects!;
    expect(delivery).toMatchObject({ name: 'isolated-delivery', workers: 2 });
    expect(gate).toMatchObject({ name: 'gate', workers: 1, dependencies: ['isolated-delivery'] });
    expect(real).toMatchObject({ name: 'real', workers: 1, dependencies: ['gate'] });
    expect(parallel.fullyParallel).toBe(false);
  });

  // compact-inbox-density-and-controls 8.1: a reference capture is in no gate project; only the opt-in `references`
  // project of the serial config runs it, and that project exists only while BRIEF_REFERENCE_CAPTURE=1.
  it('keeps the reference captures out of every gate', () => {
    expect(REFERENCE_SPEC.test('e2e/inbox-density-references.spec.ts')).toBe(true);
    expect(REFERENCE_SPEC.test('C:\\test\\e2e\\inbox-density-references.spec.ts')).toBe(true);
    expect(REFERENCE_SPEC.test('e2e/inbox-filters.spec.ts')).toBe(false);
    const ignored = (project: { testIgnore?: unknown }): boolean =>
      Array.isArray(project.testIgnore) && project.testIgnore.includes(REFERENCE_SPEC);
    expect(serial.projects?.find((p) => p.name === 'gate')).toSatisfy(ignored);
    expect(parallel.projects?.find((p) => p.name === 'gate')).toSatisfy(ignored);
  });

  // add-personal-test-profiles task 1.3: the personal and live specs are in no gate project; only their opt-in projects
  // of the serial config run them, and each exists only while its switch is 1.
  it('keeps the personal and live specs out of every gate', () => {
    const ignored = (project: { testIgnore?: unknown } | undefined): boolean =>
      Array.isArray(project?.testIgnore) &&
      GATE_IGNORE.every((pattern) => (project.testIgnore as unknown[]).includes(pattern)) &&
      project.testIgnore.includes(PERSONAL_SPEC) &&
      project.testIgnore.includes(LIVE_SPEC);
    expect(serial.projects?.find((p) => p.name === 'gate')).toSatisfy(ignored);
    expect(parallel.projects?.find((p) => p.name === 'gate')).toSatisfy(ignored);
    expect(parallel.projects?.map((p) => p.name)).not.toContain('personal');
    expect(parallel.projects?.map((p) => p.name)).not.toContain('live');
  });

  it('assigns every existing spec to exactly one project', () => {
    const matches = (pattern: unknown, file: string): boolean =>
      Array.isArray(pattern)
        ? pattern.some((p: unknown) => matches(p, file))
        : pattern instanceof RegExp && pattern.test(file);
    const optIn = (name: string): boolean => [REFERENCE_SPEC, PERSONAL_SPEC, LIVE_SPEC].some((p) => p.test(name));
    for (const file of readdirSync('e2e').filter((name) => name.endsWith('.spec.ts') && !optIn(name))) {
      const owners = parallel.projects!.filter(
        (project) => (!project.testMatch || matches(project.testMatch, file)) && !matches(project.testIgnore, file),
      );
      expect(
        owners.map((p) => p.name),
        file,
      ).toHaveLength(1);
    }
  });

  it('admits only explicitly audited delivery specs on both path styles', () => {
    for (const file of [
      'slack-send-crash',
      'slack-send',
      'whatsapp-sending-recovery',
      'whatsapp-sending-text',
      'whatsapp-sending-groups',
      'whatsapp-sending-files',
      'whatsapp-sending-file-recovery',
    ]) {
      expect(ISOLATED_DELIVERY_SPEC.test(`C:\\test\\e2e\\${file}.spec.ts`)).toBe(true);
    }
    for (const file of [
      'reader-media-formats',
      'navigation-history',
      'whatsapp-sending',
      'whatsapp-sending-quote',
      'qa-real-slack',
    ]) {
      expect(ISOLATED_DELIVERY_SPEC.test(`/test/e2e/${file}.spec.ts`)).toBe(false);
    }
  });
});
