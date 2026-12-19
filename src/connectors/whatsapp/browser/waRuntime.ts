import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Page } from '../../../shared/node/browser-session/attach';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';

import { PROVIDER_ORIGINS } from '../../../shared/node/browser-session/providerOrigins';
const origin = PROVIDER_ORIGINS.whatsapp.app.web!;
const version = '4.8.6';
export { version as WA_JS_VERSION };
const sha = '7083613c1b5da452b13952ab9a3ca2479a737e447f3348d5e801326f890c42db';
let cached: string | undefined;

// Modified entry for @wppconnect/wa-js (Apache-2.0). Module numbers are private to
// this exact digest. Re-audit the entry and dependencies before changing the pin.
// Use only the already paired Meta page. Skip startup listeners, analytics and
// provider patches. Readiness comes from a working store and a matching user.
export function waBundle(): string {
  if (cached) return cached;
  const raw = readFileSync(createRequire(import.meta.url).resolve('@wppconnect/wa-js'), 'utf8');
  if (createHash('sha256').update(raw).digest('hex') !== sha) throw new BrowserNeedsUpdateError('whatsapp.version');
  const minimal =
    raw.slice(0, raw.indexOf('26738(e,t,r){')) +
    '22418(e,t){t.trackException=()=>{}},' +
    raw.slice(raw.indexOf('28156(e,t,r){'), raw.indexOf('let __webpack_exports__='));
  // Use WhatsApp's trusted automatic download path for ordinary downloads.
  // Only explicit recovery passes a user action and a media retry reason.
  // Keep an empty caption empty and never retry by rewriting a video model.
  cached =
    minimal
      .replace('t.downloadMedia=async function e(t){', 't.downloadMedia=async function e(t,recover=false){')
      .replace(
        'await n.downloadMedia({downloadEvenIfExpensive:!0,rmrReason:1,isUserInitiated:!0})',
        'await n.downloadMedia(recover?{downloadEvenIfExpensive:true,rmrReason:1,isUserInitiated:true}:{isAutoDownload:true,isUserInitiated:false,downloadEvenIfExpensive:false})',
      )
      .replace('caption:r.caption||u,filename:u', 'caption:r.caption??u,filename:u')
      .replace('if(!d&&"VIDEO"', 'if(false&&!d&&"VIDEO"')
      .replace('markIsRead:!0', 'markIsRead:!1')
      .replace('e.ErrorGuard.skipGuardGlobal(!0),', '')
      .replace('t.wrapModuleFunction=function(e,r){', 't.wrapModuleFunction=function(e,r){return;')
      .replace(
        'i.internalEv.waitFor("conn.main_init"),c=i.internalEv.waitFor("conn.main_ready")',
        'Promise.resolve(),c=Promise.resolve()',
      ) +
    `
const req=__webpack_require__;
for(const id of [31853,72465,58293,38893,39893,83400,39188,96390,72927])__webpack_modules__[id]=()=>{};
__webpack_modules__[28156]=(e,t)=>{t.config=req(91491).config;t.chat={get:(...args)=>req(63829).get(...args),find:(...args)=>req(36618).find(...args)}};
self.WPPConfig={disableGoogleAnalytics:true,googleAnalyticsId:null,sendStatusToDevice:false,liveLocationLimit:0,deviceName:false,linkPreviewApiServers:null,syncAllStatus:false};
__webpack_modules__[72927]=(e,t)=>Object.assign(t,load(7379,21942,64149,63282));
const load=(...ids)=>Object.assign({},...ids.map(id=>req(id)));
const config=req(91491).config,loader=req(7222);
self.WPP=Object.freeze({briefDigest:"${sha}",version:"${version}",loader,config,leases:new Map(),whatsapp:req(14647),
chat:load(36618,63829,48157,78626,17181,17530,48769,20565,88241,24654,92774,68533),
conn:load(7379,21942),contact:load(53141,94349)});
loader.injectLoader()})();`;
  return cached;
}

export async function installWaJs(page: Page, own: string, signal: AbortSignal, timeout: number): Promise<void> {
  signal.throwIfAborted();
  if (new URL(page.url()).origin !== origin || !/^\d{6,16}$/.test(own))
    throw new BrowserNeedsUpdateError('whatsapp.origin', 'account');
  const end = Date.now() + timeout;
  for (;;) {
    signal.throwIfAborted();
    const state = await page
      .evaluate(
        ({ own, origin, sha, version }) => {
          const p = globalThis as unknown as {
            location: { origin: string };
            localStorage: { getItem(k: string): string | null };
            WPPConfig?: unknown;
            require?: unknown;
            __d?: unknown;
            WPP?: {
              briefDigest: string;
              version: string;
              config: { disableGoogleAnalytics: boolean };
              loader: { isFullReady: boolean };
              conn: { getMyUserWid(): { user: string } };
              whatsapp: { ChatStore: { getModelsArray(): unknown[] } };
            };
          };
          if (p.location.origin !== origin) return 'invalid';
          const id = JSON.parse(p.localStorage.getItem('last-wid-md') || p.localStorage.getItem('last-wid') || 'null');
          if (typeof id !== 'string' || id.split(/[:@]/)[0] !== own) return 'wrong';
          const w = p.WPP;
          if (!w) return !p.WPPConfig && p.require && p.__d ? 'install' : 'invalid';
          if (w.briefDigest !== sha || w.version !== version || w.config.disableGoogleAnalytics !== true)
            return 'invalid';
          if (!w.loader.isFullReady) return 'wait';
          if (w.conn.getMyUserWid()?.user !== own) return 'wrong';
          return typeof w.whatsapp.ChatStore.getModelsArray === 'function' ? 'ok' : 'invalid';
        },
        { own, origin, sha, version },
      )
      .catch(() => 'invalid');
    if (state === 'wrong') throw new BrowserSignInNeededError();
    if (state === 'ok') return;
    if (state === 'invalid' || Date.now() > end) throw new BrowserNeedsUpdateError('whatsapp.runtime', 'account');
    if (state === 'install') {
      signal.throwIfAborted();
      await page
        .evaluate(
          `(()=>{if(location.origin==="${origin}"&&!self.WPP&&!self.WPPConfig&&JSON.parse(localStorage.getItem('last-wid-md')||localStorage.getItem('last-wid')||'null')?.split(/[:@]/)[0]==="${own}"){${waBundle()}}})()`,
        )
        .catch(() => {
          throw new BrowserNeedsUpdateError('whatsapp.install', 'account');
        });
    }
    await sleep(100, undefined, { signal });
  }
}
