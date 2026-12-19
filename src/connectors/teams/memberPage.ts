import type { Page } from '../../shared/node/browser-session/attach';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import { providerStartup, ProviderStartupTimeout } from '../../shared/node/browser-session/providerStartup';
import { isTeamsMembershipUrl, teamsMemberIdentity, type OutlookPrincipal, type TeamsIdentity } from './identity';

/** One operation on a leased page. Never reuse membership evidence across a document navigation. */
export async function openTeamsMemberPage(page: Page, held: OutlookPrincipal, signal: AbortSignal) {
  const origin = PROVIDER_ORIGINS.microsoft.app.teams;
  if (!origin) throw new Error('teams-unavailable');
  signal.throwIfAborted();
  let valid = true;
  let first: { url(): string } | undefined;
  const invalidate = (next: { url(): string }) => {
    if (!isTeamsMembershipUrl(new URL(next.url()))) return;
    if (first && first !== next) valid = false;
    first = next;
  };
  let stage = 'reset';
  try {
    const startup = providerStartup(signal);
    // Clear the previous document before listening for proof, within the same startup window.
    await page.goto('about:blank', { waitUntil: 'commit', timeout: startup.remaining(30_000) });
    stage = 'navigation';
    page.on('response', invalidate);
    const response = page
      .waitForResponse(
        (r) =>
          r.ok() &&
          r.request().method() === 'GET' &&
          isTeamsMembershipUrl(new URL(r.url())) &&
          r.request().frame() === page.mainFrame(),
        { timeout: startup.remaining() },
      )
      .catch((error: unknown) =>
        error instanceof Error && error.name === 'TimeoutError' ? ('timeout' as const) : null,
      );
    await startup.navigate(page, origin);
    stage = 'avatar';
    const profile = page.locator('#idna-me-control-avatar-trigger');
    await profile.waitFor({ timeout: startup.remaining() });
    stage = 'response';
    const r = await startup.read(() => response);
    startup.remaining();
    if (r === 'timeout') throw new ProviderStartupTimeout();
    if (!r || new URL(page.url()).origin !== origin) throw new Error('teams-membership-unavailable');
    invalidate(r);
    stage = 'body';
    const membership: unknown = await startup.read(() => r.json());
    stage = 'document';
    const document = await page.locator('html').elementHandle({ timeout: startup.remaining() });
    if (!document) throw new Error('teams-document-unavailable');
    const sameDocument = async () =>
      valid &&
      !signal.aborted &&
      new URL(page.url()).origin === origin &&
      (await document.evaluate((el) => 'isConnected' in el && el.isConnected === true).catch(() => false));
    const identity = async (): Promise<TeamsIdentity | null> => {
      if (!(await sameDocument())) return null;
      const control = page.locator('#me-control-sign-out-button');
      if (await control.count()) return null;
      try {
        await profile.click({ timeout: 5000 });
        await control.waitFor({ timeout: 5000 });
        const label = await control.getAttribute('aria-label', { timeout: 1500 });
        const verified = teamsMemberIdentity(page.url(), label, membership, held);
        await page.keyboard.press('Escape');
        await control.waitFor({ state: 'detached', timeout: 2000 });
        return (await sameDocument()) ? verified : null;
      } catch (error) {
        if ((await sameDocument()) && (await control.count())) await page.keyboard.press('Escape');
        throw error;
      }
    };
    return {
      identity,
      close: () => {
        valid = false;
        page.off('response', invalidate);
        return document.dispose();
      },
    };
  } catch (error) {
    page.off('response', invalidate);
    if (!signal.aborted && error instanceof Error && error.name === 'TimeoutError') {
      console.warn(`[teams-history] stage=member-${stage} reason=timeout`);
    }
    throw error;
  }
}
