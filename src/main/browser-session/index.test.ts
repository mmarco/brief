import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrowserAccountKey, BrowserProvider } from '../../shared/web/browserSession';
import { PROVIDER_ORIGINS, type ProviderOriginSet } from '../../shared/node/browser-session/providerOrigins';
import { TEST_CHROMIUM_ARGS, testChromiumPath } from '../../shared/node/browser-session/testing/chromium';
import {
  ChromeUnavailableError,
  createBrowserSession,
  createLazyBrowserSession,
  createMainBrowserSession,
  type BrowserSession,
} from './index';

const gmail: BrowserAccountKey = { provider: 'google', accountKey: 'a@example.com' };
const never = () => new AbortController().signal;

describe('createLazyBrowserSession', () => {
  it('creates no session, and so starts no Chrome, until the first use', async () => {
    let created = 0;
    const lazy = createLazyBrowserSession(async () => {
      created += 1;
      return { shutdown: async () => undefined } as unknown as BrowserSession;
    });
    expect(created).toBe(0);
    expect(lazy.current()).toBeNull();
    await lazy.shutdown();
    expect(created).toBe(0);
    const first = await lazy.get();
    expect(await lazy.get()).toBe(first);
    expect(lazy.current()).toBe(first);
    expect(created).toBe(1);
  });

  it('shuts down the session it created', async () => {
    let stopped = 0;
    const lazy = createLazyBrowserSession(
      async () =>
        ({
          shutdown: async () => {
            stopped += 1;
          },
        }) as unknown as BrowserSession,
    );
    await lazy.get();
    await lazy.shutdown();
    expect(stopped).toBe(1);
  });

  it('shuts down a session that is still being created', async () => {
    let stopped = 0;
    let finish: (session: BrowserSession) => void = () => undefined;
    const lazy = createLazyBrowserSession(() => new Promise<BrowserSession>((resolve) => (finish = resolve)));
    const pending = lazy.get();
    const shutdown = lazy.shutdown();
    finish({ shutdown: async () => void (stopped += 1) } as unknown as BrowserSession);
    await pending;
    await shutdown;
    expect(stopped).toBe(1);
  });
});

const ORIGINS = (provider: BrowserProvider): ProviderOriginSet => PROVIDER_ORIGINS[provider];

describe('createMainBrowserSession', () => {
  it('makes its launch plan only on the first use, and starts no Chrome then', async () => {
    let plans = 0;
    const lazy = createMainBrowserSession({
      userData: '/tmp/brief-unused',
      plan: async () => {
        plans += 1;
        return {
          kind: 'launch',
          executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          extraArgs: [],
          origins: ORIGINS,
        };
      },
    });
    expect(plans).toBe(0);
    expect(lazy.current()).toBeNull();
    const session = await lazy.get();
    expect(plans).toBe(1);
    expect(session.runtime.mode()).toBe('stopped');
    await lazy.shutdown();
  });

  it('refuses with the reason when Chrome is not available, and looks again on the next use', async () => {
    let plans = 0;
    const lazy = createMainBrowserSession({
      userData: '/tmp/brief-unused',
      plan: async () => {
        plans += 1;
        return { kind: 'unavailable', reason: 'not-installed' };
      },
    });
    await expect(lazy.get()).rejects.toBeInstanceOf(ChromeUnavailableError);
    await expect(lazy.get()).rejects.toMatchObject({ reason: 'not-installed' });
    expect(plans).toBe(2);
    expect(lazy.current()).toBeNull();
  });

  it('starts the executable of the plan with its extra flags, as fixture mode gives them', async () => {
    const userData = mkdtempSync(join(tmpdir(), 'brief-main-session-'));
    const spawned: Array<{ command: string; args: string[] }> = [];
    try {
      const lazy = createMainBrowserSession({
        userData,
        plan: async () => ({
          kind: 'launch',
          executablePath: '/fixtures/chromium',
          extraArgs: ['--use-mock-keychain'],
          origins: ORIGINS,
        }),
        spawn: (command, args) => {
          spawned.push({ command, args });
          return spawn(process.execPath, ['-e', 'process.exit(1)'], { stdio: 'ignore' });
        },
      });
      const session = await lazy.get();
      await expect(session.runtime.start('hidden')).rejects.toThrow(/exited/);
      expect(spawned).toHaveLength(1);
      expect(spawned[0]!.command).toBe('/fixtures/chromium');
      expect(spawned[0]!.args).toContain('--use-mock-keychain');
    } finally {
      rmSync(userData, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === 'win32')('createBrowserSession on the test Chromium', () => {
  let userData: string | undefined;
  let session: BrowserSession | undefined;

  afterEach(async () => {
    await session?.shutdown();
    if (userData) rmSync(userData, { recursive: true, force: true });
  });

  function create(): { spawned: () => number } {
    userData = mkdtempSync(join(tmpdir(), 'brief-session-'));
    let spawned = 0;
    session = createBrowserSession({
      userData,
      executablePath: testChromiumPath(),
      isUsable: () => true,
      spawn: (command, args, options) => {
        spawned += 1;
        return spawn(command, args, options);
      },
      extraArgs: TEST_CHROMIUM_ARGS,
    });
    return { spawned: () => spawned };
  }

  it('starts no Chrome when it is created', () => {
    const { spawned } = create();
    expect(spawned()).toBe(0);
    expect(session!.runtime.mode()).toBe('stopped');
  });

  it('starts Chrome hidden on the first withAccountPage and releases the lease after run', async () => {
    const { spawned } = create();
    const url = await session!.withAccountPage(gmail, async (page) => page.url(), never());
    expect(url).toBe('about:blank');
    expect(spawned()).toBe(1);
    expect(session!.runtime.mode()).toBe('hidden');
    expect(session!.leases.busy()).toBe(false);
  }, 60_000);

  it('releases the lease after run throws, and gives the same page to the next call', async () => {
    create();
    let first: unknown;
    await expect(
      session!.withAccountPage(
        gmail,
        async (page) => {
          first = page;
          throw new Error('read failed');
        },
        never(),
      ),
    ).rejects.toThrow('read failed');
    expect(session!.leases.busy()).toBe(false);
    const second = await session!.withAccountPage(gmail, async (page) => page, never());
    expect(second).toBe(first);
  }, 60_000);

  it('shutdown stops Chrome', async () => {
    create();
    await session!.withAccountPage(gmail, async () => undefined, never());
    expect(session!.runtime.mode()).toBe('hidden');
    await session!.shutdown();
    expect(session!.runtime.mode()).toBe('stopped');
    expect(session!.runtime.endpoint()).toBeNull();
  }, 60_000);
});
