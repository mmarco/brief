/**
 * The response shapes that the Outlook browser client validates before it uses a response (add-browser-session-sources
 * D7). A response of another form throws `BrowserNeedsUpdateError` through `parseShape`, so nothing from it is stored
 * and a short or malformed read never counts as evidence of deletion. The shapes are the fixture's recorded shapes of
 * the Outlook web app's `service.svc` actions; tasks 15.x confirm them on a real account.
 */
import { z } from 'zod';

const ID = z.object({ Id: z.string().min(1).max(1024), ChangeKey: z.string().max(1024).nullish() });
const TEXT = z.string().max(4_000_000);

const owaMailbox = z.object({
  Name: z.string().max(1024).nullish(),
  EmailAddress: z.string().max(998).nullish(),
});
const owaSingleRecipient = z.object({ Mailbox: owaMailbox });

export const owaAttachmentMetaShape = z.object({
  __type: z.string().max(128),
  AttachmentId: ID,
  Name: z.string().max(1024).nullish(),
  ContentType: z.string().max(256).nullish(),
  Size: z.number().int().min(0).nullish(),
  IsInline: z.boolean().nullish(),
  ContentId: z.string().max(998).nullish(),
  AttachLongPathName: z.string().max(4096).nullish(),
});

export const owaMessageShape = z.object({
  ItemId: ID,
  ParentFolderId: ID,
  ConversationId: ID.nullish(),
  Subject: z.string().max(10_000).nullish(),
  Preview: z.string().max(10_000).nullish(),
  // Real app (2026-12-06): the body also has `IsTruncated`. Preserve absence separately from an explicit empty value.
  Body: z.object({ BodyType: z.enum(['HTML', 'Text']), Value: TEXT, IsTruncated: z.boolean().optional() }).nullish(),
  DateTimeReceived: z.string().max(64).nullish(),
  DateTimeSent: z.string().max(64).nullish(),
  IsRead: z.boolean(),
  IsDraft: z.boolean().nullish(),
  Flag: z.object({ FlagStatus: z.enum(['NotFlagged', 'Flagged', 'Complete']) }).nullish(),
  Categories: z.array(z.string().max(256)).max(500).nullish(),
  From: owaSingleRecipient.nullish(),
  Sender: owaSingleRecipient.nullish(),
  ToRecipients: z.array(owaMailbox).max(1000).nullish(),
  CcRecipients: z.array(owaMailbox).max(1000).nullish(),
  BccRecipients: z.array(owaMailbox).max(1000).nullish(),
  ReplyTo: z.array(owaMailbox).max(1000).nullish(),
  InternetMessageId: z.string().max(998).nullish(),
  InternetMessageHeaders: z
    // Real app (2026-12-06): each header is `{ HeaderName, Value }`.
    .array(z.object({ HeaderName: z.string().max(998), Value: z.string().max(100_000) }))
    .max(1000)
    .nullish(),
  HasAttachments: z.boolean().nullish(),
  Attachments: z.array(owaAttachmentMetaShape).max(500).nullish(),
});
export type OwaMessage = z.infer<typeof owaMessageShape>;

/** One response item of an action that answers each asked id: a success or an error code. */
const responseItem = <T extends z.ZodRawShape>(success: T) =>
  z.union([
    z.object({ ResponseClass: z.literal('Success'), ResponseCode: z.literal('NoError'), ...success }),
    z.object({ ResponseClass: z.enum(['Error', 'Warning']), ResponseCode: z.string().max(128) }),
  ]);
const responseMessages = <T extends z.ZodTypeAny>(item: T) =>
  z.object({ Body: z.object({ ResponseMessages: z.object({ Items: z.array(item).max(500) }) }) });

export const owaFindFolderShape = responseMessages(
  responseItem({
    RootFolder: z.object({
      IncludesLastItemInRange: z.boolean(),
      TotalItemsInView: z.number().int().min(0).optional(),
      Folders: z
        .array(
          z.object({
            FolderId: ID,
            ParentFolderId: ID.nullish(),
            FolderClass: z.string().max(256).nullish(),
            DisplayName: z.string().max(1024).nullish(),
            DistinguishedFolderId: z.string().max(64).nullish(),
            ChildFolderCount: z.number().int().min(0).nullish(),
          }),
        )
        .max(5000),
    }),
  }),
);

/**
 * The frame of a `FindConversation` answer (make-source-imports-resilient D2): the paging fields and a list whose
 * entries are checked 1 by 1 with `owaConversationEntryShape`. A refusal of the folder has no list.
 */
export const owaFindConversationFrame = z.object({
  Body: z.union([
    z.object({
      ResponseClass: z.literal('Success'),
      ResponseCode: z.literal('NoError'),
      Conversations: z.array(z.unknown()).max(1000),
      TotalConversationsInView: z.number().int().min(0),
      IndexedOffset: z.number().int().min(0),
    }),
    z.object({ ResponseClass: z.enum(['Error', 'Warning']), ResponseCode: z.string().max(128) }),
  ]),
});

/** 1 conversation of a `FindConversation` list. Its delivery time must be a time. */
export const owaConversationEntryShape = z.object({
  ConversationId: ID,
  LastDeliveryTime: z
    .string()
    .max(64)
    .refine((at) => Number.isFinite(Date.parse(at))),
});

/** The frame of an answer that gives 1 item for each asked id: the items are checked 1 by 1. */
export const owaResponseItemsFrame = z.object({
  Body: z.object({ ResponseMessages: z.object({ Items: z.array(z.unknown()).max(500) }) }),
});

/** An error item of an answer that gives 1 item for each asked id. */
export const owaErrorItemShape = z.object({
  ResponseClass: z.enum(['Error', 'Warning']),
  ResponseCode: z.string().max(128),
});

/**
 * 1 conversation of a `GetConversationItems` answer, a success or an error. The messages of its nodes are checked
 * 1 by 1 with `owaMessageShape`, so 1 message of another form does not hide the others.
 */
export const owaConversationAnswerShape = responseItem({
  Conversation: z.object({
    ConversationId: ID,
    /** The nodes of the conversation in every folder. More than the answer holds: the answer was cut. */
    TotalConversationNodesCount: z.number().int().min(0).nullish(),
    ConversationNodes: z.array(z.object({ Items: z.array(z.unknown()).max(500) })).max(1000),
  }),
});

/** The success item of a `GetItem` answer for 1 message. */
export const owaGetItemSuccessShape = z.object({
  ResponseClass: z.literal('Success'),
  ResponseCode: z.literal('NoError'),
  Items: z.array(owaMessageShape).min(1).max(1),
});

export const owaConversationItemsShape = responseMessages(
  responseItem({
    Conversation: z.object({
      ConversationId: ID,
      /** The nodes of the conversation in every folder. More than the answer holds: the answer was cut. */
      TotalConversationNodesCount: z.number().int().min(0).nullish(),
      ConversationNodes: z.array(z.object({ Items: z.array(owaMessageShape).max(500) })).max(1000),
    }),
  }),
);

export const owaGetItemShape = responseMessages(responseItem({ Items: z.array(owaMessageShape).min(1).max(1) }));

export const attachedItem = z.object({
  __type: z.string().max(128).optional(),
  Subject: z.string().max(4096).nullish(),
  From: owaSingleRecipient.nullish(),
  DateTimeSent: z.string().max(64).nullish(),
  Start: z.string().max(64).nullish(),
  End: z.string().max(64).nullish(),
  HasAttachments: z.boolean().optional(),
  Body: z.object({ BodyType: z.enum(['HTML', 'Text']), Value: TEXT, IsTruncated: z.boolean().optional() }).nullish(),
});
export type AttachedItem = z.infer<typeof attachedItem>;

export const owaGetAttachmentShape = responseMessages(
  responseItem({
    Attachments: z
      .array(
        z.object({
          __type: z.string().max(128),
          AttachmentId: ID,
          Content: z.string().nullish(),
          Item: z
            .object({ MimeContent: z.object({ Value: z.string() }).nullish() })
            .passthrough()
            .nullish(),
        }),
      )
      .min(1)
      .max(1),
  }),
);
