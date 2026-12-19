import { describe, expect, it } from 'vitest';
import { planTargetedRuns, runTargeted } from '../scripts/run-e2e-targeted.mjs';

describe('focused Electron execution', () => {
  it('runs only selected files, keeping foreground acceptance serial and delivery bounded', () => {
    const runs = planTargetedRuns({ full: false, specs: ['e2e/navigation-history.spec.ts', 'e2e/slack-send.spec.ts'] });
    expect(runs).toEqual([
      [
        'test',
        '--config=playwright.parallel.config.ts',
        '--project=isolated-delivery',
        '--no-deps',
        '--workers=2',
        '--reporter=list',
        'e2e/slack-send\\.spec\\.ts$',
      ],
      [
        'test',
        '--config=playwright.parallel.config.ts',
        '--project=gate',
        '--no-deps',
        '--workers=1',
        '--reporter=list',
        'e2e/navigation-history\\.spec\\.ts$',
      ],
    ]);
  });

  it('keeps focused evidence on the list reporter so phases cannot overwrite the full HTML report', () => {
    for (const args of planTargetedRuns({
      full: false,
      specs: ['e2e/slack-send.spec.ts', 'e2e/whatsapp-sending.spec.ts'],
    })) {
      expect(args).toContain('--reporter=list');
    }
  });

  it('keeps the real project out of branch iteration and refuses an empty selection', () => {
    expect(() => planTargetedRuns({ full: false, specs: [] })).toThrow(/empty/i);
    expect(() => planTargetedRuns({ full: false, specs: ['e2e/qa-real-llm.spec.ts'] })).toThrow(/real/i);
    expect(() => planTargetedRuns({ full: false, specs: ['e2e/inbox-density-references.spec.ts'] })).toThrow(
      /BRIEF_REFERENCE_CAPTURE/,
    );
    // add-personal-test-profiles task 1.3: no gate lane runs a personal or live spec.
    expect(() => planTargetedRuns({ full: false, specs: ['e2e/personal-smoke.spec.ts'] })).toThrow(
      /BRIEF_PERSONAL_TESTS/,
    );
    expect(() => planTargetedRuns({ full: false, specs: ['e2e/live-send.spec.ts'] })).toThrow(/BRIEF_LIVE_TESTS/);
  });

  it('caps delivery concurrency and permits serial diagnostics without widening foreground', () => {
    expect(() => planTargetedRuns({ full: false, specs: ['e2e/slack-send.spec.ts'] }, 4)).toThrow(/one or two/i);
    expect(planTargetedRuns({ full: false, specs: ['e2e/slack-send.spec.ts'] }, 1)[0]).toContain('--workers=1');
  });

  it('prepares once, invokes the pinned Node CLI and stops after the first failed lane', () => {
    const calls: Array<{ command: string; args: string[] }> = [];
    const code = runTargeted([], (command, args) => {
      calls.push({ command, args });
      if (args[0] === 'scripts/select-e2e.mjs')
        return {
          status: 0,
          stdout: JSON.stringify({ full: false, specs: ['e2e/slack-send.spec.ts', 'e2e/navigation-history.spec.ts'] }),
        };
      return { status: args.includes('--project=isolated-delivery') ? 7 : 0, stdout: '' };
    });
    expect(code).toBe(7);
    expect(calls).toHaveLength(3);
    expect(calls.every((call) => call.command === process.execPath)).toBe(true);
    expect(calls[1]?.args).toEqual(['scripts/e2e-prepare.cjs']);
    expect(calls[2]?.args[0]?.replaceAll('\\', '/')).toMatch(/node_modules\/playwright\/cli\.js$/);
  });

  it('honors no-build, exposes full fixture fallback, and never silently claims full real acceptance', () => {
    const calls: string[][] = [];
    expect(
      runTargeted(['--no-build', '--base=HEAD', '--explain'], (_command, args) => {
        calls.push(args);
        return args[0] === 'scripts/select-e2e.mjs'
          ? { status: 0, stdout: JSON.stringify({ full: true, specs: ['e2e/navigation-history.spec.ts'] }) }
          : { status: 0, stdout: '' };
      }),
    ).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(['scripts/select-e2e.mjs', '--base', 'HEAD', '--json', '--explain']);
    expect(calls[1]).toContain('e2e/navigation-history\\.spec\\.ts$');
    expect(calls[1]).toContain('--no-deps');
  });

  it('accepts explicit smoke specs without diff selection or preparation when no-build is requested', () => {
    const calls: string[][] = [];
    expect(
      runTargeted(
        ['--no-build', '--spec=e2e/slack-send.spec.ts', '--spec=e2e/whatsapp-sending.spec.ts'],
        (_command, args) => {
          calls.push(args);
          return { status: 0, stdout: '' };
        },
      ),
    ).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toContain('--project=isolated-delivery');
    expect(calls[1]).toContain('--project=gate');
    expect(calls[1]).toContain('--workers=1');
    const pattern = calls[0]?.at(-1)!;
    expect(new RegExp(pattern).test('/repo/e2e/slack-send.spec.ts')).toBe(true);
    expect(new RegExp(pattern).test('/repo/e2e/slack-sendZspecXts')).toBe(false);
  });
});
