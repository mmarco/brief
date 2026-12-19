import { Script } from 'node:vm';
import { expect, it, vi } from 'vitest';
import type { Page } from '../../../shared/node/browser-session/attach';
import { installWaJs, waBundle } from './waRuntime';
it('checks the origin before executing any code', async () => {
  const evaluate = vi.fn();
  await expect(
    installWaJs(
      { url: () => 'https://web.whatsapp.com.invalid', evaluate } as unknown as Page,
      '12345678',
      new AbortController().signal,
      100,
    ),
  ).rejects.toThrow();
  expect(evaluate).not.toHaveBeenCalled();
});
it('uses the audited local entry without analytics, global guard changes or provider wrappers', () => {
  const source = waBundle();
  expect(source.includes('sendBeacon')).toBe(false);
  expect(source.includes('skipGuardGlobal')).toBe(false);
  expect(source.includes('wrapModuleFunction=function(e,r){return;')).toBe(true);
  new Script(source);
});
it('loads the shipped functions offline without sending anything', () => {
  const page = {
    navigator: { userAgent: 'Chrome' },
    console,
    setTimeout: () => 0,
    clearTimeout: () => {},
    require: () => ({ modulesMap: {} }),
    __d: () => {},
    location: { href: 'https://web.whatsapp.com/', protocol: 'https:', hostname: 'web.whatsapp.com' },
    document: {},
    localStorage: { getItem: () => null },
  };
  const context = { ...page, window: page, self: page };
  const w = new Script(waBundle() + ';self.WPP').runInNewContext(context);
  expect(w.config.disableGoogleAnalytics).toBe(true);
  for (const name of [
    'get',
    'find',
    'getMessages',
    'getReactions',
    'getMessageById',
    'sendTextMessage',
    'sendFileMessage',
    'sendReactionToMessage',
    'generateMessageID',
    'downloadMedia',
  ])
    expect(typeof w.chat[name], name).toBe('function');
});
it('separates automatic downloads from explicit recovery and avoids generated captions', () => {
  const bundle = waBundle();
  expect(bundle.includes('isAutoDownload:true,isUserInitiated:false')).toBe(true);
  expect(bundle.includes('caption:r.caption??u')).toBe(true);
});
it('refuses an incompatible page library without replacing it', async () => {
  const origin = 'https://web.whatsapp.com';
  const own = '12345678';
  const evaluate = vi.fn(async (fn: (input: unknown) => unknown, arg: { sha: string }) =>
    new Script('(' + fn.toString() + ')(arg)').runInNewContext({
      arg,
      location: { origin },
      localStorage: { getItem: () => JSON.stringify(own + '@c.us') },
      WPP: {
        briefDigest: arg.sha,
        version: '0.0.0',
        config: { disableGoogleAnalytics: true },
        loader: { isFullReady: true },
        conn: { getMyUserWid: () => ({ user: own }) },
        whatsapp: { ChatStore: { getModelsArray: () => [] } },
      },
    }),
  );
  await expect(
    installWaJs({ url: () => origin, evaluate } as unknown as Page, own, new AbortController().signal, 100),
  ).rejects.toThrow();
  expect(evaluate).toHaveBeenCalledTimes(1);
});
