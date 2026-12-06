/**
 * erase-helper-cached-records, contract: the pinned wacli (resources/wacli/wacli, installed from wacli.lock.json)
 * erases one message from an owned store, offline, and no byte of it is left in any file of the store directory. The
 * store is built from the captured pinned schema with a stand-in linked device (the read-only status reads only
 * `whatsmeow_device.jid`); nothing here can reach WhatsApp: the command never constructs a client, and the child gets
 * no network-related environment. `BRIEF_WACLI_CONTRACT_BINARY` points it at another build of the same pin.
 */
import { afterEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WacliClient } from './wacli-client';
import { WacliStoreReader } from './store-reader';
import { addChat, addMessage, createWacliDb } from './testing/wacliDb';

const BINARY =
  process.env.BRIEF_WACLI_CONTRACT_BINARY ??
  resolve(__dirname, '../../../resources/wacli', process.platform === 'win32' ? 'wacli.exe' : 'wacli');
const NATIVE_CONTRACT_TIMEOUT = process.platform === 'win32' ? 30_000 : undefined;
const SELF = '15550000099@s.whatsapp.net';
const ANA = '15550000001@s.whatsapp.net';
const MARKER = 'contract-marker-7f3a9c-erase-me';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function linkedStore(): string {
  const dir = mkdtempSync(join(tmpdir(), 'brief-wacli-erase-'));
  dirs.push(dir);
  const store = join(dir, 'store');
  const db = createWacliDb(store);
  addChat(db, ANA, 'dm', 'Ana');
  addMessage(db, { chat: ANA, id: 'KEEP1', ts: 1000, sender: ANA, text: 'an unrelated message stays' });
  addMessage(db, { chat: ANA, id: 'GONE1', ts: 1001, sender: ANA, text: `${MARKER} body` });
  // A reply names the message it quotes by ID (`quoted_msg_id`); the reply's own text is unrelated.
  addMessage(db, { chat: ANA, id: 'REPLY1', ts: 1002, fromMe: true, text: 'my reply', quoted: 'GONE1' });
  db.close();
  const session = new Database(join(store, 'session.db'));
  session.exec('CREATE TABLE whatsmeow_device (jid TEXT PRIMARY KEY)');
  session.prepare('INSERT INTO whatsmeow_device(jid) VALUES(?)').run(SELF);
  session.close();
  return store;
}

/** The files under the store directory (database, WAL, media) whose raw bytes contain `marker`. */
function filesHolding(dir: string, marker: string): string[] {
  const out: string[] = [];
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (readFileSync(p).includes(marker)) out.push(p.slice(dir.length + 1));
    }
  };
  walk(dir);
  return out;
}

describe.skipIf(!existsSync(BINARY))('wacli brief erase-message (pinned helper contract)', () => {
  it(
    'erases the message and every copy of its text, keeps the rest, and suppresses it',
    async () => {
      const store = linkedStore();
      expect(filesHolding(store, MARKER)).not.toEqual([]);
      const client = new WacliClient({ binaryPath: BINARY, storeDir: store });
      const request = {
        protocolVersion: 1 as const,
        accountJid: SELF,
        storeBinding: 'unbound',
        chatJid: ANA,
        messageId: 'GONE1',
      };
      expect(await client.eraseMessage(request)).toMatchObject({ erased: true });
      expect(filesHolding(store, MARKER)).toEqual([]);

      const reader = WacliStoreReader.open(store);
      try {
        expect(reader.message(ANA, 'GONE1')).toBeUndefined();
        expect(reader.message(ANA, 'KEEP1')?.text).toBe('an unrelated message stays');
        // Brief's own erase is never read back as a deletion at source.
        expect(reader.tombstones().map((t) => t.msg_id)).not.toContain('GONE1');
      } finally {
        reader.close();
      }
      const raw = new Database(join(store, 'wacli.db'), { readonly: true });
      try {
        // The suppression ledger keeps later sync and history from storing it again.
        const purges = raw.prepare('SELECT count(*) n FROM message_payload_purges WHERE msg_id=?').get('GONE1') as {
          n: number;
        };
        expect(purges.n).toBeGreaterThan(0);
      } finally {
        raw.close();
      }
      // Idempotent: a second erase finds nothing and still succeeds.
      expect(await client.eraseMessage(request)).toMatchObject({ erased: false });
    },
    NATIVE_CONTRACT_TIMEOUT,
  );

  it(
    'refuses another account’s store before touching it',
    async () => {
      const store = linkedStore();
      const client = new WacliClient({ binaryPath: BINARY, storeDir: store });
      await expect(
        client.eraseMessage({
          protocolVersion: 1,
          accountJid: '15550000777@s.whatsapp.net',
          storeBinding: 'unbound',
          chatJid: ANA,
          messageId: 'GONE1',
        }),
      ).rejects.toThrow();
      expect(filesHolding(store, MARKER)).not.toEqual([]);
    },
    NATIVE_CONTRACT_TIMEOUT,
  );
});
