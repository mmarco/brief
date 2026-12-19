import { expect, it, vi } from 'vitest';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import { readSignedInIdentity } from './identity';
import { openTeamsMemberPage } from '../../connectors/teams/memberPage';
import type { Page } from '../../shared/node/browser-session/attach';
import { withTeamsIdentity, teamsMemberIdentity, isTeamsMembershipUrl } from '../../connectors/teams/identity';

const tenant = '72f988bf-86f1-41af-91ab-2d7cd011db47';
const address = 'ada@example.org';
const held = { provider: 'microsoft', accountKey: tenant + ':' + address } as const;
const active = { url: 'https://teams.cloud.microsoft/', tenant, address, guest: false };
const current = () => true;

const userId = '11111111-2222-4333-8444-555555555555';
const member = { tenantId: tenant, userId, userType: 'member' };
const label = 'Sign out from ' + address.toUpperCase();
const outlook = { ...held, objectId: userId, address, tenant };

it('returns only the active Microsoft object and only for a requested comparison', async () => {
  const origin = 'https://outlook.cloud.microsoft';
  const items = new Map([
    ['msal.3.account.keys', JSON.stringify(['a', 'b'])],
    ['a', JSON.stringify({ username: address, realm: tenant, localAccountId: tenant, homeAccountId: 'other' })],
    ['b', JSON.stringify({ username: address, realm: tenant, localAccountId: userId, homeAccountId: 'home' })],
    ['msal.fixture.active-account-filters', JSON.stringify({ homeAccountId: 'home', localAccountId: userId })],
  ]);
  vi.stubGlobal('location', { origin });
  vi.stubGlobal('localStorage', {
    length: items.size,
    key: (n: number) => Array.from(items.keys())[n],
    getItem: (key: string) => items.get(key) ?? null,
  });
  try {
    const page = {
      url: () => origin,
      evaluate: async (fn: (arg: unknown) => unknown, arg: unknown) => fn(arg),
    } as unknown as Page;
    const read = (compareMicrosoftObject: boolean) =>
      readSignedInIdentity(page, 'microsoft', PROVIDER_ORIGINS.microsoft, { compareMicrosoftObject, timeoutMs: 0 });
    expect(await read(false)).toEqual({ kind: 'signed-in', identity: { ...held, label: address, tenant } });
    expect(await read(true)).toEqual({
      kind: 'signed-in',
      identity: { ...held, label: address, tenant, microsoftObjectId: userId },
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

function memberFixture() {
  let notify: ((r: unknown) => void) | undefined;
  const frame = {};
  const response = {
    url: () => active.url + 'api/mt/part/emea/beta/users/tenantsV2',
    ok: () => true,
    request: () => ({ method: () => 'GET', frame: () => frame }),
    json: async () => [member],
  };
  const control = {
    waitFor: vi.fn(async (_options: { timeout: number }) => {}),
    count: async () => 0,
    click: async () => {},
    getAttribute: async () => label,
    elementHandle: vi.fn(async (_options: { timeout: number }) => ({
      evaluate: async () => true,
      dispose: async () => {},
    })),
  };
  const page = {
    url: () => active.url,
    mainFrame: () => frame,
    locator: () => control,
    keyboard: { press: async () => {} },
    goto: vi.fn(async (_url: string) => {}),
    waitForResponse: vi.fn(async (_match: unknown, _options: { timeout: number }) => response),
    on: (_event: string, callback: typeof notify) => {
      notify = callback;
    },
    off: () => {
      notify = undefined;
    },
  };
  return {
    page,
    control,
    notify: () => notify,
    response,
    open: (signal = new AbortController().signal) => openTeamsMemberPage(page as unknown as Page, outlook, signal),
  };
}
it('invalidates a verified turn when Teams refreshes membership in the same page', async () => {
  const { open, notify, response } = memberFixture();
  const lease = await open();
  expect(await lease.identity()).toEqual(active);
  notify()?.({ ...response });
  expect(await lease.identity()).toBeNull();
  await lease.close();
  expect(notify()).toBeUndefined();
});

it.each([
  [52_000, 61_000],
  [62_000, 51_000],
])('keeps membership at %i ms and the avatar at %i ms in one startup window', async (proof, avatar) => {
  const { open, page, control, response } = memberFixture();
  vi.useFakeTimers();
  try {
    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    page.goto.mockImplementation(async (url) => {
      if (url !== 'about:blank') await sleep(4_000);
    });
    page.waitForResponse.mockImplementation(async (_, o) => {
      await sleep(Math.min(proof, o.timeout));
      if (proof > o.timeout) throw new Error('expired');
      return response;
    });
    control.waitFor.mockImplementationOnce(async (o) => {
      await sleep(Math.min(avatar - 4_000, o.timeout));
      if (avatar - 4_000 > o.timeout) throw Object.assign(new Error('expired'), { name: 'TimeoutError' });
    });
    const [lease] = await Promise.all([open(), vi.advanceTimersByTimeAsync(64_000)]);
    expect(await lease.identity()).toEqual(active);
    expect(page.goto).toHaveBeenCalledTimes(2);
    expect(page.waitForResponse.mock.calls[0]?.[1].timeout).toBe(75_000);
    expect(control.waitFor.mock.calls[0]?.[0].timeout).toBe(71_000);
    await lease.close();
  } finally {
    vi.useRealTimers();
  }
});

it('counts the previous document reset against the Teams startup window', async () => {
  const { open, page, control } = memberFixture();
  vi.useFakeTimers();
  try {
    page.goto.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 12_000));
    });
    const [lease] = await Promise.all([open(), vi.advanceTimersByTimeAsync(12_000)]);
    expect(page.goto).toHaveBeenNthCalledWith(1, 'about:blank', { waitUntil: 'commit', timeout: 30_000 });
    expect(page.waitForResponse.mock.calls[0]?.[1].timeout).toBe(63_000);
    expect(control.waitFor.mock.calls[0]?.[0].timeout).toBe(63_000);
    await lease.close();
  } finally {
    vi.useRealTimers();
  }
});

it('uses the remaining startup time to pin the Teams document on a busy page', async () => {
  const { open, control } = memberFixture();
  vi.useFakeTimers();
  try {
    control.waitFor.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 70_000));
    });
    control.elementHandle.mockImplementationOnce(async ({ timeout }) => {
      await new Promise((resolve) => setTimeout(resolve, Math.min(timeout, 3000)));
      if (timeout < 3000) throw Object.assign(new Error('expired'), { name: 'TimeoutError' });
      return { evaluate: async () => true, dispose: async () => {} };
    });
    const [lease] = await Promise.all([open(), vi.advanceTimersByTimeAsync(73_000)]);
    expect(control.elementHandle).toHaveBeenCalledWith({ timeout: 5000 });
    await expect(lease.identity()).resolves.toBeTruthy();
    await lease.close();
  } finally {
    vi.useRealTimers();
  }
});

it('bounds a stalled membership body and drops its listener before another turn', async () => {
  const { open, response, notify } = memberFixture();
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.useFakeTimers();
  try {
    response.json = () => new Promise(() => {});
    const failed = expect(open()).rejects.toMatchObject({ name: 'TimeoutError' });
    await Promise.all([failed, vi.advanceTimersByTimeAsync(75_001)]);
    expect(warning).toHaveBeenCalledWith('[teams-history] stage=member-body reason=timeout');
    expect(notify()).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
    warning.mockRestore();
  }
}, 2000);

it('distinguishes a membership response timeout from a missing or invalid identity', async () => {
  const { page, open, notify } = memberFixture();
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  page.waitForResponse.mockRejectedValueOnce(Object.assign(new Error(address), { name: 'TimeoutError' }));
  try {
    await expect(open()).rejects.toMatchObject({ name: 'TimeoutError', message: 'provider-startup-timeout' });
    expect(warning).toHaveBeenCalledWith('[teams-history] stage=member-response reason=timeout');
    expect(notify()).toBeUndefined();
  } finally {
    warning.mockRestore();
  }
});

it('stops initialization if the lease is cancelled during navigation', async () => {
  const { open, page, control, notify } = memberFixture();
  const controller = new AbortController();
  page.goto.mockImplementation(async (url) => {
    if (url !== 'about:blank') controller.abort();
  });
  await expect(open(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(control.waitFor).not.toHaveBeenCalled();
  expect(notify()).toBeUndefined();
});

it('reports only the failed readiness stage and releases the response listener', async () => {
  const { open, control, notify } = memberFixture();
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    control.waitFor.mockRejectedValueOnce(Object.assign(new Error(address), { name: 'TimeoutError' }));
    await expect(open()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(warning).toHaveBeenCalledWith('[teams-history] stage=member-avatar reason=timeout');
    expect(notify()).toBeUndefined();
  } finally {
    warning.mockRestore();
  }
});
it('accepts only one verified Teams membership for the signed-in Outlook user', () => {
  expect(teamsMemberIdentity(active.url, label, [member], outlook)).toEqual(active);
  expect(teamsMemberIdentity(active.url, label, [member, { ...member, userType: 'guest' }], outlook)).toBeNull();
  expect(teamsMemberIdentity(active.url, label, [{ ...member, userType: 'guest' }], outlook)).toBeNull();
  expect(teamsMemberIdentity(active.url, label, [{ ...member, userId: tenant }], outlook)).toBeNull();
  expect(teamsMemberIdentity(active.url, label, [{ ...member, tenantId: userId }], outlook)).toBeNull();
  expect(teamsMemberIdentity(active.url, label, [], outlook)).toBeNull();
  expect(teamsMemberIdentity(active.url, 'Sign out from other@example.org', [member], outlook)).toBeNull();
  expect(teamsMemberIdentity('https://example.org/', label, [member], outlook)).toBeNull();
});
it('distinguishes Teams membership evidence from ordinary directory and conversation data', () => {
  const path = '/api/mt/part/emea/beta/users/tenantsV2';
  expect(isTeamsMembershipUrl(new URL(path, active.url))).toBe(true);
  expect(isTeamsMembershipUrl(new URL(path, 'https://example.org/'))).toBe(false);
  expect(isTeamsMembershipUrl(new URL(path + '/other', active.url))).toBe(false);
  expect(isTeamsMembershipUrl(new URL(path.replace('tenantsV2', 'search'), active.url))).toBe(false);
});

it('binds a Teams turn to the Microsoft work account', async () => {
  expect(PROVIDER_ORIGINS.microsoft.app.teams).toBe(new URL(active.url).origin);
  await expect(
    withTeamsIdentity(
      held,
      async () => active,
      current,
      async () => 42,
    ),
  ).resolves.toBe(42);
});
it.each([
  { tenant: '' },
  { tenant: '82f988bf-86f1-41af-91ab-2d7cd011db47' },
  { address: 'eve@example.org' },
  { guest: true },
  { url: 'https://teams.cloud.microsoft.invalid/' },
])('blocks mismatched evidence before dispatch %o', async (change) => {
  const run = vi.fn(async () => 42);
  await expect(withTeamsIdentity(held, async () => ({ ...active, ...change }), current, run)).rejects.toThrow();
  expect(run).not.toHaveBeenCalled();
});
it('rejects late responses after account removal or a tenant switch', async () => {
  const read = vi.fn().mockResolvedValueOnce(active).mockResolvedValue(null);
  await expect(withTeamsIdentity(held, read, current, async () => 42)).rejects.toThrow();
  let valid = true;
  await expect(
    withTeamsIdentity(
      held,
      async () => active,
      () => valid,
      async () => {
        valid = false;
      },
    ),
  ).rejects.toThrow();
});
