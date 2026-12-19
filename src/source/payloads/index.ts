/**
 * The payload of every source kind, registered once (refactoring-roadmap-2026-10
 * S3, design.md D12). A kind's payload type and its own checks live in
 * `<kind>.ts`; `validatePayload` (`contract.ts`) runs the checks every payload
 * shares (`base.ts`) and then the kind's validator from `PAYLOAD_VALIDATORS`.
 * A kind added to `SOURCE_KINDS` fails the typecheck here until its module
 * exists and is registered.
 */
import type { PayloadFields } from '../checks';
import type { SourceKind } from '../kinds';
import { validateAppleCalendarPayload, type AppleCalendarPayload } from './apple-calendar';
import { validateAppleContactsPayload, type AppleContactsPayload } from './apple-contacts';
import { validateAppleMailPayload, type AppleMailPayload } from './apple-mail';
import { validateAppleNotesPayload, type AppleNotesPayload } from './apple-notes';
import { validateGmailPayload, type GmailPayload } from './gmail';
import { validateGoogleCalendarPayload, type GoogleCalendarPayload } from './google-calendar';
import { validateGoogleContactsPayload, type GoogleContactsPayload } from './google-contacts';
import { validateGoogleDrivePayload, type GoogleDrivePayload } from './google-drive';
import { validateImessagePayload, type ImessagePayload } from './imessage';
import { validateObsidianPayload, type ObsidianPayload } from './obsidian';
import { validateOutlookMailPayload, type OutlookMailPayload } from './outlook-mail';
import { validateSlackPayload, type SlackPayload } from './slack';
import { validateTeamsPayload, type TeamsPayload } from './teams';
import { validateWhatsappPayload, type WhatsappPayload } from './whatsapp';
export interface SourcePayloads {
  gmail: GmailPayload;
  'apple-mail': AppleMailPayload;
  imessage: ImessagePayload;
  whatsapp: WhatsappPayload;
  slack: SlackPayload;
  'apple-notes': AppleNotesPayload;
  obsidian: ObsidianPayload;
  'apple-calendar': AppleCalendarPayload;
  'google-calendar': GoogleCalendarPayload;
  'apple-contacts': AppleContactsPayload;
  'google-contacts': GoogleContactsPayload;
  'google-drive': GoogleDrivePayload;
  'outlook-mail': OutlookMailPayload;
  teams: TeamsPayload;
}
/**
 * A kind's own checks, run on a payload that passed the shared ones
 * (`validateBasePayload`). A kind missing here fails the typecheck. TypeScript
 * does not compare assertion targets, so a validator filed under the wrong
 * kind is caught by `tests/sourceRegistries.test.ts` instead.
 */
export type PayloadValidator = (value: PayloadFields) => asserts value is PayloadFields & SourcePayloads[SourceKind];
export const PAYLOAD_VALIDATORS: Record<SourceKind, PayloadValidator> = {
  gmail: validateGmailPayload,
  'apple-mail': validateAppleMailPayload,
  imessage: validateImessagePayload,
  'apple-notes': validateAppleNotesPayload,
  'apple-calendar': validateAppleCalendarPayload,
  'apple-contacts': validateAppleContactsPayload,
  'google-calendar': validateGoogleCalendarPayload,
  'google-contacts': validateGoogleContactsPayload,
  'google-drive': validateGoogleDrivePayload,
  whatsapp: validateWhatsappPayload,
  obsidian: validateObsidianPayload,
  slack: validateSlackPayload,
  'outlook-mail': validateOutlookMailPayload,
  teams: validateTeamsPayload,
};
