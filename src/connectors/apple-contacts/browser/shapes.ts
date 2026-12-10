/**
 * The answer forms of the iCloud Contacts calls, as the real web app received them on 2026-12-06. `co/startup` gives the
 * tokens, the first cards and the order of every card id; `co/contacts/card/` gives full cards by offset; `co/changeset`
 * gives the changes after a sync token, with `deletes.contactIds` for removed cards.
 */
import { z } from 'zod';

const labeled = z.object({ field: z.string().max(2000), label: z.string().max(200).optional() }).passthrough();

export const icloudCardShape = z
  .object({
    contactId: z.string().min(1).max(200),
    etag: z.string().max(200).optional(),
    prefix: z.string().max(500).optional(),
    firstName: z.string().max(500).optional(),
    middleName: z.string().max(500).optional(),
    lastName: z.string().max(500).optional(),
    suffix: z.string().max(500).optional(),
    nickName: z.string().max(500).optional(),
    companyName: z.string().max(500).optional(),
    department: z.string().max(500).optional(),
    jobTitle: z.string().max(500).optional(),
    birthday: z.string().max(40).optional(),
    phones: z.array(labeled).max(500).optional(),
    emailAddresses: z.array(labeled).max(500).optional(),
    urls: z.array(labeled).max(500).optional(),
    streetAddresses: z
      .array(
        z
          .object({
            label: z.string().max(200).optional(),
            field: z
              .object({
                street: z.string().max(2000).optional(),
                city: z.string().max(500).optional(),
                state: z.string().max(500).optional(),
                postalCode: z.string().max(100).optional(),
                country: z.string().max(500).optional(),
              })
              .passthrough(),
          })
          .passthrough(),
      )
      .max(500)
      .optional(),
    IMs: z
      .array(
        z
          .object({
            label: z.string().max(200).optional(),
            field: z.object({ IMService: z.string().max(200).optional(), userName: z.string().max(500) }).passthrough(),
          })
          .passthrough(),
      )
      .max(500)
      .optional(),
    profiles: z
      .array(
        z
          .object({
            label: z.string().max(200).optional(),
            field: z.union([z.string().max(2000), z.object({}).passthrough()]).optional(),
            user: z.string().max(500).optional(),
            url: z.string().max(2000).optional(),
          })
          .passthrough(),
      )
      .max(500)
      .optional(),
    relatedNames: z.array(labeled).max(500).optional(),
    dates: z.array(labeled).max(500).optional(),
    dateModified: z.string().max(40).optional(),
  })
  .passthrough();
export type IcloudCard = z.infer<typeof icloudCardShape>;

/**
 * 1 contact group (2026-12-08): its id, its name and the card ids of its members. The member list is optional for 1
 * group; the client refuses a read in which no group has one.
 */
export const icloudGroupShape = z
  .object({
    groupId: z.string().min(1).max(200),
    name: z.string().max(1000),
    contactIds: z.array(z.string().min(1).max(200)).max(200_000).optional(),
  })
  .passthrough();
export type IcloudGroup = z.infer<typeof icloudGroupShape>;

export const icloudStartupShape = z
  .object({
    syncToken: z.string().min(1).max(1000),
    prefToken: z.string().min(1).max(1000),
    contactsOrder: z.array(z.string().max(200)).max(200_000),
    // The first cards of the book. The client reads every card from the card pages, so 1 card of another form here
    // does not stop the read (make-source-imports-resilient 12.2).
    contacts: z.array(z.unknown()).max(200_000).optional(),
    // Required: a startup answer with no group list is a changed app, never an account with no groups.
    groups: z.array(icloudGroupShape).max(20_000),
  })
  .passthrough();

/**
 * The frame of a card page: the list of cards. Each card is checked on its own with `icloudCardShape`
 * (`parseItems`), so 1 card of another form does not fail the page (make-source-imports-resilient 12.2).
 */
export const icloudCardPageFrame = z.object({ contacts: z.array(z.unknown()).max(5000) }).passthrough();

/** The id of a raw card of a card page, or null. */
export function icloudCardKey(raw: unknown): string | null {
  const id = raw !== null && typeof raw === 'object' ? (raw as { contactId?: unknown }).contactId : undefined;
  return typeof id === 'string' && id.length > 0 && id.length <= 200 ? id : null;
}

export const icloudChangesetShape = z
  .object({
    syncToken: z.string().min(1).max(1000).optional(),
    prefToken: z.string().min(1).max(1000).optional(),
    deletes: z
      .object({
        contactIds: z.array(z.string().max(200)).max(200_000).optional(),
        groupIds: z.array(z.string().max(200)).max(20_000).optional(),
      })
      .passthrough()
      .optional(),
  })
  .passthrough();
