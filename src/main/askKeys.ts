/**
 * The cloud Ask keys saved in Settings (self-contained-mac-install D3), owned by main.
 *
 * Each key is encrypted through the TokenCipher port (Electron safeStorage in Brief, the identity cipher under the
 * ask-keys fixture) and kept in `<stateDir>/ask-keys.bin`: a small JSON map from backend to its base64 ciphertext,
 * written as a temp file plus rename. A saved key wins over Brief's environment; a saved key this Mac cannot decrypt
 * reads as `unreadable`, is left out of the RouterEnv and so is refused like a missing one (ask-backends "Routing
 * without context gates"). Callers read `resolveRouterEnv()` on every request, which is what makes a save or removal
 * take effect without a restart.
 *
 * The key never leaves main: no status, error or log carries it.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TokenCipher } from '../connectors/gmail/auth.js';
import { ASK_KEY_ENV_NAMES, askBackendKeyPresent, type RouterEnv } from '../llm/askRoute.js';
import {
  ASK_KEY_REJECTED_CODES,
  KEYED_ASK_BACKEND_IDS,
  type AskKeyRejectedReason,
  type AskKeyStatus,
  type KeyedAskBackendId,
} from '../shared/web/askBackends.js';

export type { AskKeyStatus } from '../shared/web/askBackends.js';

export const ASK_KEYS_FILE = 'ask-keys.bin';

/** A refused save. Its message is the reason's code, never the key. */
export class AskKeyRejected extends Error {
  constructor(readonly reason: AskKeyRejectedReason) {
    super(ASK_KEY_REJECTED_CODES[reason]);
    this.name = 'AskKeyRejected';
  }
}

export interface AskKeyStore {
  /** Brief's environment with each saved key in place of the environment's; an unreadable key is left out. */
  resolveRouterEnv(): RouterEnv;
  keyStatus(): Record<KeyedAskBackendId, AskKeyStatus>;
  /** Trims and saves the key; throws AskKeyRejected('empty' | 'encryption-unavailable') and then writes nothing. */
  save(backend: KeyedAskBackendId, key: string): Record<KeyedAskBackendId, AskKeyStatus>;
  remove(backend: KeyedAskBackendId): Record<KeyedAskBackendId, AskKeyStatus>;
}

export interface AskKeyStoreDeps {
  stateDir: string;
  cipher: TokenCipher;
  encryptionAvailable: () => boolean;
  env: () => NodeJS.ProcessEnv;
}

/** One backend's saved entry as read: its key, or that it is saved but cannot be decrypted. */
type Saved = { key: string } | 'unreadable';
type SavedKeys = Partial<Record<KeyedAskBackendId, Saved>>;
/** The file's shape: base64 ciphertext per backend. */
type StoredFile = Partial<Record<KeyedAskBackendId, string>>;

export function createAskKeyStore(deps: AskKeyStoreDeps): AskKeyStore {
  const file = join(deps.stateDir, ASK_KEYS_FILE);
  // Decrypted once per process and again after each write, so a request does not reach the Keychain each time.
  let cache: { saved: SavedKeys; stored: StoredFile } | null = null;
  const read = (): { saved: SavedKeys; stored: StoredFile } => (cache ??= load());

  const load = (): { saved: SavedKeys; stored: StoredFile } => {
    if (!existsSync(file)) return { saved: {}, stored: {} };
    let stored: StoredFile;
    try {
      stored = parseStored(readFileSync(file, 'utf8'));
    } catch {
      // A damaged file can contain any of the saved keys. Ask the user to save the key again.
      const saved: SavedKeys = {};
      for (const backend of KEYED_ASK_BACKEND_IDS) saved[backend] = 'unreadable';
      return { saved, stored: {} };
    }
    const saved: SavedKeys = {};
    for (const backend of KEYED_ASK_BACKEND_IDS) {
      const blob = stored[backend];
      if (blob === undefined) continue;
      saved[backend] = decryptEntry(blob);
    }
    return { saved, stored };
  };

  const decryptEntry = (blob: string): Saved => {
    try {
      const key = deps.cipher.decrypt(Buffer.from(blob, 'base64')).trim();
      return key === '' ? 'unreadable' : { key };
    } catch {
      return 'unreadable';
    }
  };

  const write = (stored: StoredFile): void => {
    if (Object.keys(stored).length === 0) {
      rmSync(file, { force: true });
      return;
    }
    mkdirSync(deps.stateDir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ v: 1, ...stored }), { mode: 0o600 });
      renameSync(tmp, file);
    } finally {
      rmSync(tmp, { force: true });
    }
  };

  const keyStatus = (): Record<KeyedAskBackendId, AskKeyStatus> => {
    const { saved } = read();
    const env = deps.env() as RouterEnv;
    const statusOf = (backend: KeyedAskBackendId): AskKeyStatus => {
      const entry = saved[backend];
      if (entry === 'unreadable') return 'unreadable';
      if (entry !== undefined) return 'saved';
      return askBackendKeyPresent(backend, env) ? 'environment' : 'missing';
    };
    return {
      anthropic: statusOf('anthropic'),
      llmapi: statusOf('llmapi'),
      openrouter: statusOf('openrouter'),
      openai: statusOf('openai'),
    };
  };

  return {
    resolveRouterEnv: () => {
      const { saved } = read();
      const routed: RouterEnv = { ...(deps.env() as RouterEnv) };
      for (const backend of KEYED_ASK_BACKEND_IDS) {
        const entry = saved[backend];
        if (entry === undefined) continue;
        if (entry === 'unreadable') delete routed[ASK_KEY_ENV_NAMES[backend]];
        else routed[ASK_KEY_ENV_NAMES[backend]] = entry.key;
      }
      return routed;
    },
    keyStatus,
    save: (backend, key) => {
      const trimmed = key.trim();
      if (trimmed === '') throw new AskKeyRejected('empty');
      if (!deps.encryptionAvailable()) throw new AskKeyRejected('encryption-unavailable');
      let blob: string;
      try {
        blob = deps.cipher.encrypt(trimmed).toString('base64');
      } catch {
        // The cipher's own error may echo its input; only the reason leaves.
        throw new AskKeyRejected('encryption-unavailable');
      }
      // A damaged file is replaced: its unreadable entries are gone with it.
      write({ ...read().stored, [backend]: blob });
      cache = null;
      return keyStatus();
    },
    remove: (backend) => {
      const next: StoredFile = { ...read().stored };
      delete next[backend];
      write(next);
      cache = null;
      return keyStatus();
    },
  };
}

function parseStored(text: string): StoredFile {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== 'object' || parsed === null) throw new Error('ask-keys-file-damaged');
  const record = parsed as Record<string, unknown>;
  const stored: StoredFile = {};
  for (const backend of KEYED_ASK_BACKEND_IDS) {
    const value = record[backend];
    if (value === undefined) continue;
    if (typeof value !== 'string') throw new Error('ask-keys-file-damaged');
    stored[backend] = value;
  }
  return stored;
}
