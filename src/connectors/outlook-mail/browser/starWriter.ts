/**
 * Outlook message flags through the account's signed-in Outlook web app (add-browser-session-sources D6; message-stars
 * "Supported stars sync to the provider with truthful status"). A Brief star sets Outlook's flag of one exact message
 * to Flagged, and an unstar sets it to NotFlagged, with the web app's own `UpdateItem` service action, as the spike
 * recorded. The writer then confirms the flag from Outlook's own record of that message. It changes nothing else: the
 * request carries 1 flag update and nothing more (`OUTLOOK_STAR_ACTIONS`). It writes once: a missing confirmation is a
 * failure (`interrupted`), never a second write.
 *
 * Failures reuse the existing codes: a lost session is `consent` (Reconnect), a changed page is `refused`, a message
 * that is gone is `gone`, a server failure or no confirmation is `interrupted`. A flag change that got no answer (its
 * time limit, a quit, a lost page) may have applied, so it is `interrupted` too.
 */
import type { Page } from '../../../shared/node/browser-session/attach';
import type { Clock } from '../../../shared/node/browser-session/clock';
import { BrowserNeedsUpdateError, BrowserSignInNeededError } from '../../../shared/node/browser-session/errors';
import { createPacer, PACING } from '../../../shared/node/browser-session/pacing';
import type { ProviderOriginSet } from '../../../shared/node/browser-session/providerOrigins';
import { parseShape } from '../../../shared/node/browser-session/shape';
import { z } from 'zod';
import { OutlookGraphError } from '../types';
import type { OutlookStarResult, OutlookStarTarget } from '../types';
import { createOwaAppSession, OWA_REQUEST_HEADER, OWA_SERVICE_PATH } from './app';
import { toEwsId } from './client';
import { owaGetItemShape } from './shapes';

/** The only service actions the star path calls: the flag change and the read of the same message. */
export const OUTLOOK_STAR_ACTIONS: readonly string[] = Object.freeze(['UpdateItem', 'GetItem']);

/** Throws before any request that the star path may not make. */
export function assertOutlookStarCall(method: string, pathWithQuery: string): void {
  let url: URL;
  try {
    url = new URL(pathWithQuery, 'http://outlook.invalid');
  } catch {
    throw new Error('outlook-call-not-allowed');
  }
  const names = [...url.searchParams.keys()];
  if (method.toUpperCase() === 'GET' && url.pathname === '/mail/' && names.every((n) => n === 'login_hint')) return;
  const action = url.searchParams.get('action');
  if (
    method.toUpperCase() === 'POST' &&
    url.pathname === OWA_SERVICE_PATH &&
    action !== null &&
    OUTLOOK_STAR_ACTIONS.includes(action) &&
    names.every((n) => n === 'action' || n === 'app')
  )
    return;
  throw new Error('outlook-call-not-allowed');
}

/** The id forms that the web app gives: Exchange ids, which the REST form maps from. */
const MESSAGE_ID = /^[A-Za-z0-9_+=-]{1,1024}$/;

const updateAnswerShape = z.object({
  Body: z.object({
    ResponseMessages: z.object({
      Items: z
        .array(
          z.union([
            z.object({ ResponseClass: z.literal('Success'), ResponseCode: z.literal('NoError') }),
            z.object({ ResponseClass: z.enum(['Error', 'Warning']), ResponseCode: z.string().max(128) }),
          ]),
        )
        .length(1),
    }),
  }),
});

export interface OutlookBrowserStarWriterOptions {
  origins: ProviderOriginSet;
  clock: Clock;
  /** The account's address: the writer opens that account's mailbox. */
  account: string;
}

const request = (type: string, body: Record<string, unknown>) => ({
  __type: `${type}JsonRequest:#Exchange`,
  Header: OWA_REQUEST_HEADER,
  Body: { __type: `${type}Request:#Exchange`, ...body },
});

/** The failure of a write that changed nothing at Outlook. */
function failureBefore(error: unknown): 'consent' | 'refused' | 'network' {
  if (error instanceof BrowserSignInNeededError) return 'consent';
  if (error instanceof BrowserNeedsUpdateError) return 'refused';
  return 'network';
}

export function createOutlookBrowserStarWriter(
  page: Page,
  o: OutlookBrowserStarWriterOptions,
): { write(target: OutlookStarTarget, starred: boolean, signal: AbortSignal): Promise<OutlookStarResult> } {
  return {
    async write(target, starred, signal) {
      const id = target.nativeMessageId;
      if (!MESSAGE_ID.test(id)) return { ok: false, failure: 'refused' };
      const app = createOwaAppSession(page, {
        origins: o.origins,
        pacer: createPacer({ delayMs: 0, maxBackoffMs: PACING.microsoft.maxBackoffMs, clock: o.clock }),
        signal,
        account: o.account,
        // The flag change is sent once.
        maxAttempts: 1,
        assertCall: assertOutlookStarCall,
      });
      /** Whether the last call got an answer from Outlook. */
      let answered = false;
      const call = async (action: string, body: Record<string, unknown>): Promise<unknown> => {
        answered = false;
        const response = await app.service(action, request(action, body));
        answered = true;
        if (response.status === 440 || response.status === 403) throw new BrowserSignInNeededError();
        if (response.status === 400 || response.status === 404) throw new BrowserNeedsUpdateError(`outlook.${action}`);
        if (response.status !== 200) throw new OutlookGraphError('outlook-mail-unavailable', response.status, null);
        return response.json;
      };
      try {
        await app.open();
      } catch (error) {
        return { ok: false, failure: failureBefore(error) };
      }
      try {
        const answer = parseShape(
          updateAnswerShape,
          await call('UpdateItem', {
            ItemChanges: [
              {
                __type: 'ItemChange:#Exchange',
                ItemId: { __type: 'ItemId:#Exchange', Id: toEwsId(id) },
                // Exactly 1 update: the flag. Nothing else of the message changes.
                Updates: [
                  {
                    __type: 'SetItemField:#Exchange',
                    Path: { __type: 'PropertyUri:#Exchange', FieldURI: 'Flag' },
                    Item: {
                      __type: 'Message:#Exchange',
                      Flag: { __type: 'FlagType:#Exchange', FlagStatus: starred ? 'Flagged' : 'NotFlagged' },
                    },
                  },
                ],
              },
            ],
            ConflictResolution: 'AlwaysOverwrite',
            MessageDisposition: 'SaveOnly',
          }),
          'outlook.UpdateItem',
        );
        const item = answer.Body.ResponseMessages.Items[0]!;
        if (item.ResponseClass !== 'Success')
          return { ok: false, failure: item.ResponseCode === 'ErrorItemNotFound' ? 'gone' : 'refused' };
      } catch (error) {
        // A server failure, or no answer, may have applied the flag: it is not confirmed, and it is not written again.
        if (!answered || (error instanceof OutlookGraphError && error.status !== null && error.status >= 500))
          return { ok: false, failure: 'interrupted' };
        return { ok: false, failure: failureBefore(error) };
      }
      // Confirmed only from Outlook's own record of that exact message, never from the answer alone.
      try {
        const read = parseShape(
          owaGetItemShape,
          await call('GetItem', {
            ItemShape: { __type: 'ItemResponseShape:#Exchange', BaseShape: 'AllProperties', BodyType: 'HTML' },
            ItemIds: [{ __type: 'ItemId:#Exchange', Id: toEwsId(id) }],
          }),
          'outlook.GetItem',
        );
        const found = read.Body.ResponseMessages.Items[0];
        if (!found || found.ResponseClass !== 'Success' || !('Items' in found))
          return found?.ResponseCode === 'ErrorItemNotFound'
            ? { ok: false, failure: 'gone' }
            : { ok: false, failure: 'interrupted' };
        const status = found.Items[0]!.Flag?.FlagStatus ?? 'NotFlagged';
        return (status === 'Flagged') === starred ? { ok: true } : { ok: false, failure: 'interrupted' };
      } catch {
        return { ok: false, failure: 'interrupted' };
      }
    },
  };
}
