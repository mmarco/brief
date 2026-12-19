/**
 * The self-chat step (import-full-teams-history, design decision 8). A cold Teams page sends its chat-service request,
 * `GET …/users/ME/properties`, only after the self-chat ("You") opens (task 1.20). The self-chat is the one
 * conversation that Brief may open in the Teams interface: it has no other party. Opening it can mark the user's own
 * notes-to-self chat as read; no other conversation is opened.
 */
import type { Page } from '../../shared/node/browser-session/attach';
import { PROVIDER_ORIGINS } from '../../shared/node/browser-session/providerOrigins';
import type { OutlookPrincipal } from './identity';

export type SelfChatStage = 'search' | 'people' | 'result' | 'click' | 'open-wait';

export interface SelfChatOptions {
  /** The Teams origin. A page on another origin clicks nothing. */
  origin?: string;
  /** Runs after the unique "(You)" result is found and before the click. */
  beforeClick?: () => void;
  /** Names each wait as it starts, so that a diagnosis can say which one timed out. */
  onStage?: (stage: SelfChatStage) => void;
  /** How long to wait for the people search result. Default 10 s. */
  resultTimeoutMs?: number;
  /** An abort before the click clicks nothing. */
  signal?: AbortSignal;
}

const isTimeout = (error: unknown): boolean => error instanceof Error && error.name === 'TimeoutError';

/**
 * Opens the self-chat ("You") through the people search: it types the member's own address and clicks the result only
 * when exactly 1 "(You)" result shows and the page is on the Teams origin. False when the page is not on the Teams
 * origin, the search box or the result does not show in time, or the result is not unique; no result was clicked then.
 * Throws when the opened chat does not show after the click.
 */
export async function openSelfChat(
  page: Page,
  principal: Pick<OutlookPrincipal, 'address'>,
  o: SelfChatOptions = {},
): Promise<boolean> {
  const origin = o.origin ?? PROVIDER_ORIGINS.microsoft.app.teams;
  const onTeams = (): boolean => {
    try {
      return new URL(page.url()).origin === origin;
    } catch {
      return false;
    }
  };
  const stage = o.onStage ?? (() => undefined);
  if (!onTeams()) return false;
  try {
    stage('search');
    await page.getByRole('combobox', { name: /Search or ask Copilot/i }).click({ timeout: 8000 });
    stage('people');
    await page.getByRole('combobox', { name: /Look for people/i }).fill(principal.address, { timeout: 5000 });
    stage('result');
    const self = page.getByRole('option', { name: /^Person .+ \(You\)( |$)/ });
    // `first()`: a locator that matches 2 results would fail the wait instead of reporting them.
    await self.first().waitFor({ timeout: o.resultTimeoutMs ?? 10000 });
    if ((await self.count()) !== 1 || !onTeams()) return false;
    o.signal?.throwIfAborted();
    o.beforeClick?.();
    stage('click');
    await self.click({ timeout: 5000 });
  } catch (error) {
    // A missing search box or result, or a page that went elsewhere: nothing was clicked.
    if (isTimeout(error) || !onTeams()) return false;
    throw error;
  }
  stage('open-wait');
  await page.getByRole('listitem', { name: /\(You\)/ }).waitFor({ timeout: 10000 });
  return true;
}
