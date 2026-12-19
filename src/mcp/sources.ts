/**
 * The one frozen-copy shape of a source record (D45): metadata lines, then
 * the whole sanitized body. The Ask tools build their results and the saved
 * copies of what they sent through it (mcp-tool-ask); legacy chats keep the
 * copies they already hold.
 */

import type { SourceEntry } from '../shared/web/types.js';
import type { RetrievalRead, RetrievalIdentifier, RetrievalTime } from '../shared/web/sourceRetrieval.js';
import { isAllDayMetadata } from '../shared/web/sourceRetrieval.js';
import type { AttachmentFacts } from '../shared/web/sourceRetrieval.js';

export function sourceEntryFromRead(read: RetrievalRead, attachmentFacts?: AttachmentFacts): SourceEntry {
  const m = read.metadata;
  const parties: RetrievalIdentifier[] = 'participants' in m ? m.participants : 'identifiers' in m ? m.identifiers : [];
  const roleLines = parties.map(
    (p) =>
      `${p.role}: ${p.name ? `${p.name} <${p.value}>` : p.value}${p.self ? ' (self)' : ''}${p.resource ? ' (resource)' : ''}`,
  );
  const time = (label: string, value: RetrievalTime): string =>
    `${label}: ${value.date ?? (value.instant === null ? 'Unknown' : new Date(value.instant).toISOString())}${value.timeZone ? ` (${value.timeZone})` : ''}`;
  const lines = (() => {
    switch (m.source) {
      case 'gmail':
        return [...(m.labels.length ? [`Labels: ${m.labels.join(', ')}`] : []), ...roleLines];
      case 'outlook-mail':
        return [`Folder: ${m.folder}`, ...roleLines];
      case 'apple-mail':
        return [`Mailbox: ${m.mailbox}`, ...roleLines];
      case 'imessage':
        return [`Chat: ${m.chatName || m.chatIdentifier}`, `Direction: ${m.direction}`, ...roleLines];
      case 'whatsapp':
        return [
          `WhatsApp ${m.chatKind === 'group' ? 'group chat' : 'chat'}: ${m.chatName}`,
          `Direction: ${m.direction}`,
          ...(m.deleted ? ['Deleted: yes (text removed)'] : []),
          ...roleLines,
        ];
      case 'slack':
        return m.record === 'message'
          ? [
              `Slack ${{ channel: 'channel', private: 'private channel', im: 'DM', mpim: 'group DM' }[m.chatKind]}: ${m.chatName}`,
              `Direction: ${m.direction}`,
              ...(m.threadRole === 'reply'
                ? ['Reply in a thread: yes']
                : m.threadRole === 'parent'
                  ? ['Starts a thread: yes']
                  : []),
              ...(m.mentionsSelf ? ['Mentions the user: yes'] : []),
              ...(m.system ? ['System message: yes'] : []),
              ...roleLines,
            ]
          : [
              `Slack profile: ${m.displayName || m.fields[0] || 'no name'}`,
              ...m.fields.map((f) => `Profile: ${f}`),
              ...(m.bot ? ['Bot or app: yes'] : []),
              ...(m.deactivated ? ['Deactivated: yes'] : []),
              ...(m.external ? ['From another organization: yes'] : []),
              ...roleLines,
            ];
      case 'apple-notes':
        return m.folder ? [`Folder: ${m.folder}`] : [];
      case 'obsidian':
        return [
          `Vault: ${m.vault}`,
          ...(m.folder ? [`Folder: ${m.folder}`] : []),
          `Note date: ${m.noteDate} (from ${m.dateSource})`,
          ...(m.tags.length ? [`Tags: ${m.tags.map((t) => `#${t}`).join(', ')}`] : []),
          ...m.properties.map((p) => `Property ${p.name}: ${p.value}`),
        ];
      case 'apple-calendar':
        return [
          `Calendar: ${m.calendar}`,
          time('Starts', m.start),
          time('Ends', m.end),
          ...(m.location ? [`Location: ${m.location}`] : []),
          ...(m.allDay ? ['All day: yes'] : []),
          ...(m.floating ? ['Floating time: yes'] : []),
          ...(m.cancelled ? ['Cancelled: yes'] : []),
          ...(m.removed ? ['Removed from calendar: yes'] : []),
          ...roleLines,
        ];
      case 'google-calendar':
        return [
          `Calendar: ${m.calendar}`,
          time('Starts', m.start),
          time('Ends', m.end),
          ...(m.location ? [`Location: ${m.location}`] : []),
          ...(m.allDay ? ['All day: yes'] : []),
          ...(m.cancelled ? ['Cancelled: yes'] : []),
          ...roleLines,
        ];
      case 'google-drive':
        return [
          `MIME type: ${m.mimeType}`,
          ...(m.description ? [`Description: ${m.description}`] : []),
          ...m.ownerNames.map((x) => `Owner: ${x}`),
          ...m.ownerEmails.map((x) => `Owner email: ${x}`),
          ...m.parentNames.map((x) => `Folder: ${x}`),
          ...(m.createdAt === null ? [] : [`Created: ${new Date(m.createdAt).toISOString()}`]),
          ...(m.modifiedAt === null ? [] : [`Modified: ${new Date(m.modifiedAt).toISOString()}`]),
          ...(m.size === null ? [] : [`Size: ${m.size} bytes`]),
          'File body: not imported into Brief',
        ];
      case 'apple-contacts':
      case 'google-contacts':
        return [...m.fields, ...roleLines];
      case 'teams':
        return [
          `Microsoft Teams ${{ direct: 'chat', group: 'group chat', meeting: 'meeting chat', channel: 'channel' }[m.chatKind]}: ${m.chatName}`,
          `Direction: ${m.direction}`,
          ...(m.threadRole === 'reply' ? ['Reply in a thread: yes'] : []),
          ...(m.mentionsSelf ? ['Mentions the user: yes'] : []),
        ];
    }
  })();
  const threadId = 'threadKey' in m ? m.threadKey : 'chatKey' in m ? m.chatKey : 'seriesKey' in m ? m.seriesKey : null;
  return {
    contentId: read.recordId,
    source: read.source,
    reference: { kind: 'source', source: read.source, accountId: read.accountId, recordId: read.recordId },
    sentRevision: read.revision,
    context: read.context,
    timestamp: read.timestamp,
    ...(isAllDayMetadata(m) ? { allDay: true as const } : {}),
    title: read.title,
    threadId,
    bodyStatus: read.bodyStatus,
    deepLink: null,
    participants: parties.map((p) => ({ name: p.name ?? p.value, identifiers: [p.value] })),
    metadataLines: lines,
    ...(attachmentFacts ? { attachmentFacts } : {}),
    topics: [],
    bodyMd: read.body,
    bodyFormat: read.bodyFormat,
  };
}
