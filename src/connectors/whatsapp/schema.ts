/**
 * The wacli.db schema the pinned wacli (wacli.lock.json) produces, and the
 * columns Brief's reader relies on. A store at any other schema version, or
 * missing any of these columns, is refused before a row is read
 * (`whatsapp-schema-drift`): wacli documents that its schema can change
 * between releases, and Brief reads it directly.
 *
 * Upgrading wacli: bump wacli.lock.json, run `node scripts/capture-wacli-schema.mjs`,
 * set WACLI_SCHEMA_VERSION to the version it prints, and make the contract
 * test (schema.test.ts) pass against the new __fixtures__/schema-shapes.json.
 */
export const WACLI_SCHEMA_VERSION = 27;

/** Independent, helper-owned noncredential operation ledger. */
export const BRIEF_SCHEMA_VERSION = 1;
export const BRIEF_REQUIRED_COLUMNS = {
  brief_schema_migrations: ['version'],
  brief_store_binding: ['singleton', 'account_jid', 'store_binding'],
  brief_operations: [
    'operation_id',
    'authorization_id',
    'account_jid',
    'store_binding',
    'request_digest',
    'kind',
    'state',
    'native_id',
    'upload_fact',
    'envelope',
    'reason',
  ],
} as const satisfies Record<string, readonly string[]>;

export const WACLI_REQUIRED_COLUMNS = {
  schema_migrations: ['version'],
  chats: ['jid', 'kind', 'name', 'muted_until'],
  contacts: ['jid', 'push_name', 'full_name', 'first_name', 'business_name'],
  group_participants: ['group_jid', 'user_jid'],
  groups: ['jid', 'name'],
  messages: [
    'rowid',
    'chat_jid',
    'chat_name',
    'msg_id',
    'sender_jid',
    'sender_name',
    'ts',
    'from_me',
    'text',
    'quoted_msg_id',
    'is_forwarded',
    'reaction_to_id',
    'reaction_emoji',
    'media_type',
    'media_caption',
    'filename',
    'mime_type',
    'direct_path',
    'media_key',
    'file_length',
    'media_unavailable_at',
    'local_path',
    'revoked',
    'deleted_for_me',
    'deleted_at',
    'deletion_reason',
    'payload_purged_at',
    'edited',
    'edited_ts',
  ],
  message_payload_purges: ['chat_jid', 'msg_id', 'deleted_at', 'deletion_reason'],
  polls: ['chat_jid', 'msg_id'],
  poll_votes: ['chat_jid', 'vote_msg_id'],
} as const satisfies Record<string, readonly string[]>;
