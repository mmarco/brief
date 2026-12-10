/**
 * The answer forms of the iCloud Calendar calls, as the real web app received them on 2026-12-06. A date is an array of
 * 7 numbers: `[yyyymmdd, year, month, day, hour, minute, minutes of the day]`, in the zone that the call's `usertz`
 * names. `ca/events/` gives the occurrences of a date range (a recurring event's occurrences each with their own
 * `guid`) and the rules of their series (`Recurrence`); `ca/eventdetail/<calendar>/<guid>` adds the description, the
 * address, the organizer and the invitees.
 */
import { z } from 'zod';

export const icloudDateShape = z.array(z.number()).min(6).max(8);

export const icloudCollectionShape = z
  .object({
    guid: z.string().min(1).max(200),
    title: z.string().max(500).optional(),
    readOnly: z.boolean().optional(),
    objectType: z.string().max(80).optional(),
    isPublished: z.boolean().optional(),
    supportedType: z.string().max(80).optional(),
  })
  .passthrough();

export const icloudCollectionsShape = z.object({ Collection: z.array(icloudCollectionShape).max(500) }).passthrough();

export const icloudEventShape = z
  .object({
    guid: z.string().min(1).max(300),
    pGuid: z.string().min(1).max(200),
    etag: z.string().max(200).optional(),
    title: z.string().max(5000).optional(),
    location: z.string().max(5000).optional(),
    description: z.string().max(200_000).optional(),
    url: z.string().max(5000).optional(),
    tz: z.string().max(100).optional(),
    allDay: z.boolean().optional(),
    startDate: icloudDateShape,
    endDate: icloudDateShape,
    createdDate: icloudDateShape.optional(),
    lastModifiedDate: icloudDateShape.optional(),
    recurrence: z.string().max(300).optional(),
    recurrenceException: z.boolean().optional(),
    recurrenceMaster: z.boolean().optional(),
    transparent: z.boolean().optional(),
    organizer: z.string().max(500).optional(),
    invitees: z.array(z.string().max(500)).max(5000).optional(),
  })
  .passthrough();
export type IcloudEvent = z.infer<typeof icloudEventShape>;

export const icloudRecurrenceShape = z
  .object({
    guid: z.string().min(1).max(300),
    freq: z.string().max(40).optional(),
    interval: z.number().optional(),
    count: z.number().optional(),
    until: icloudDateShape.nullable().optional(),
    weekStart: z.string().max(10).optional(),
    byDay: z.array(z.string().max(20)).max(50).optional(),
    byMonthDay: z.array(z.number()).max(50).optional(),
    byMonth: z.array(z.number()).max(20).optional(),
  })
  .passthrough();

/**
 * The frame of a range answer (make-source-imports-resilient 13.2): the list of occurrences and the rules of their
 * series. Each occurrence is checked on its own with `icloudEventShape` (`parseItems`), so 1 occurrence of another
 * form does not fail the slice.
 */
export const icloudEventsFrame = z
  .object({
    Event: z.array(z.unknown()).max(50_000).optional(),
    Recurrence: z.array(icloudRecurrenceShape).max(50_000).optional(),
  })
  .passthrough();

export const icloudInviteeShape = z
  .object({
    email: z.string().max(500).optional(),
    commonName: z.string().max(500).optional(),
    isMe: z.boolean().optional(),
    isOrganizer: z.boolean().optional(),
    inviteeStatus: z.string().max(80).optional(),
    cutype: z.string().max(80).optional(),
    role: z.string().max(80).optional(),
  })
  .passthrough();

/**
 * The frame of a detail answer (make-source-imports-resilient 13.2). The answer can hold more events than the
 * occurrence's own, for example the exceptions of its series: each is checked on its own (`parseItems`), and the client
 * chooses the own event by its guid. The bound is a safety limit, not a count that iCloud promises.
 */
export const icloudEventDetailFrame = z
  .object({
    Event: z.array(z.unknown()).max(500),
    Invitee: z.array(icloudInviteeShape).max(5000).optional(),
    Recurrence: z.array(icloudRecurrenceShape).max(500).optional(),
  })
  .passthrough();

/** The guid of a raw event of an answer, or null. */
export function icloudEventGuid(raw: unknown): string | null {
  const guid = raw !== null && typeof raw === 'object' ? (raw as { guid?: unknown }).guid : undefined;
  return typeof guid === 'string' && guid.length > 0 && guid.length <= 300 ? guid : null;
}
