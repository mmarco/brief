/**
 * The WhatsApp message mapper (add-whatsapp-source): one message row as a source payload, with the names WhatsApp
 * shows, the group members and the message's folded reactions, and the ports a WhatsApp import reads Brief's records
 * through. The page connector (web-connector.ts) and a reaction's read-back use it. This module never opens brief.db.
 */
import type { JsonValue, SourcePayloads } from '../../source/contract';
import { bareJid, mapWhatsappMessage, rowKind } from './source-mapper';
import type { WhatsappMessageReader, WhatsappMessageRow, WhatsappReactionRow } from './rows';

type Payload = SourcePayloads['whatsapp'];

export interface WhatsappRecordState {
  deleted: boolean;
  editedAt: number | null;
}
export interface WhatsappSourcePorts {
  progress(): { checkpoint: JsonValue; sequence: number };
  /** Brief's live records for these native keys. */
  states(nativeKeys: readonly string[]): Map<string, WhatsappRecordState>;
  /** Brief's stored payload of a live record (a purge-ledger deletion whose row is gone). */
  storedPayload(nativeKey: string): Payload | undefined;
}
/** What the store mapper reads: names, group members and a chat's reaction rows. */
export type WhatsappMapperReader = Pick<
  WhatsappMessageReader,
  'reactions' | 'groupMembers' | 'contactName' | 'phoneOf'
>;
export interface WhatsappStoreMapContext {
  region: string;
  /** The linked account, `<digits>@s.whatsapp.net`. */
  ownJid: string;
  ownLid?: string | null;
}

/**
 * A store message row as a source payload, as a check maps it: the names WhatsApp shows, the group members and the
 * message's folded reactions. Reads are cached for the mapper's life: the source does not change under one import.
 */
export class WhatsappStoreMapper {
  private readonly nameCache = new Map<string, string | null>();
  private readonly memberCache = new Map<string, string[]>();
  /** A chat's reactions grouped by target, read once per mapper. */
  private readonly reactionsByChat = new Map<string, Map<string, WhatsappReactionRow[]>>();

  constructor(
    private readonly reader: WhatsappMapperReader,
    private readonly context: WhatsappStoreMapContext,
  ) {}

  /** The name WhatsApp shows the user for a person JID. */
  private name(jid: string): string | null {
    const bare = bareJid(jid);
    if (!this.nameCache.has(bare)) {
      const c = this.reader.contactName(bare);
      const pick = [c?.full_name, c?.first_name, c?.business_name, c?.push_name].find(
        (x) => typeof x === 'string' && x.trim() && x.trim() !== '-',
      );
      this.nameCache.set(bare, pick ? pick.trim() : null);
    }
    return this.nameCache.get(bare) ?? null;
  }

  private members(chatJid: string): string[] {
    let m = this.memberCache.get(chatJid);
    if (!m) {
      m = this.reader.groupMembers(chatJid);
      this.memberCache.set(chatJid, m);
    }
    return m;
  }

  map(row: WhatsappMessageRow): Payload | null {
    // Grouped by target, so each message looks up its own instead of scanning them all.
    let byTarget = this.reactionsByChat.get(row.chat_jid);
    if (!byTarget) {
      byTarget = new Map();
      for (const r of this.reader.reactions(row.chat_jid)) {
        const list = byTarget.get(r.reaction_to_id);
        if (list) list.push(r);
        else byTarget.set(r.reaction_to_id, [r]);
      }
      this.reactionsByChat.set(row.chat_jid, byTarget);
    }
    const reactions = byTarget.get(row.msg_id) ?? [];
    const senderName = row.from_me
      ? null
      : row.sender_name && row.sender_name !== 'me'
        ? row.sender_name.trim() || null
        : null;
    const senderJid = row.sender_jid ? bareJid(row.sender_jid) : null;
    return mapWhatsappMessage(row, {
      region: this.context.region,
      ownJid: this.context.ownJid,
      ownLid: this.context.ownLid ?? null,
      chatName: row.chat_name,
      members: row.chat_kind === 'group' ? this.members(row.chat_jid) : [],
      name: (jid) => this.name(jid) ?? (jid === senderJid ? senderName : null),
      phone: (jid) => this.reader.phoneOf?.(jid) ?? null,
      reactions,
    });
  }
}

/**
 * One message read again from the source by its identity and mapped as a check maps it, with its folded reactions,
 * whatever its age (add-emoji-reactions-and-picker D4: a reaction's read-back names the exact message and does not
 * depend on the backfill window). Null when the source holds no message row with that identity.
 */
export function mapWhatsappStoreMessage(
  reader: WhatsappMapperReader & Pick<WhatsappMessageReader, 'message'>,
  chatJid: string,
  msgId: string,
  context: WhatsappStoreMapContext,
): Payload | null {
  const row = reader.message(chatJid, msgId);
  if (!row || rowKind(row) !== 'message') return null;
  return new WhatsappStoreMapper(reader, context).map(row);
}
