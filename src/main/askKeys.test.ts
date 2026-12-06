/** self-contained-mac-install task 3.1 (D3): the cloud Ask keys main saves, through the TokenCipher port. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { identityCipher, type TokenCipher } from '../connectors/gmail/auth.js';
import { AskKeyRejected, createAskKeyStore, type AskKeyStore } from './askKeys.js';

let dir: string;
let env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-ask-keys-'));
  env = {};
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function store(overrides: { cipher?: TokenCipher; encryptionAvailable?: () => boolean } = {}): AskKeyStore {
  return createAskKeyStore({
    stateDir: dir,
    cipher: overrides.cipher ?? identityCipher,
    encryptionAvailable: overrides.encryptionAvailable ?? (() => true),
    env: () => env,
  });
}

/** What a rejected save threw, so its message can be checked for the key. */
function rejection(run: () => unknown): AskKeyRejected {
  try {
    run();
  } catch (err) {
    if (err instanceof AskKeyRejected) return err;
    throw err;
  }
  throw new Error('expected AskKeyRejected');
}

describe('createAskKeyStore', () => {
  it('uses a saved OpenRouter key before the environment and keeps the LLM API key separate', () => {
    env = { OPENROUTER_API_KEY: 'openrouter-environment-fixture' };
    const keys = store();
    keys.save('llmapi', 'llmapi-fixture');
    expect(keys.keyStatus()).toMatchObject({ openrouter: 'environment' });
    expect(keys.save('openrouter', '  openrouter-saved-fixture\n')).toMatchObject({ openrouter: 'saved' });
    expect(store().resolveRouterEnv().OPENROUTER_API_KEY).toBe('openrouter-saved-fixture');
    expect(keys.save('openrouter', 'openrouter-replacement-fixture')).toMatchObject({ openrouter: 'saved' });
    expect(keys.resolveRouterEnv().OPENROUTER_API_KEY).toBe('openrouter-replacement-fixture');
    expect(keys.remove('openrouter')).toMatchObject({ llmapi: 'saved', openrouter: 'environment' });
    expect(keys.resolveRouterEnv()).toMatchObject({
      LLMAPI_API_KEY: 'llmapi-fixture',
      OPENROUTER_API_KEY: 'openrouter-environment-fixture',
    });
    env = { OPENROUTER_API_KEY: ' ' };
    expect(keys.keyStatus()).toMatchObject({ openrouter: 'missing' });
  });

  it('a saved key wins over the environment, and removing it falls back to the environment, then to missing', () => {
    env = { ANTHROPIC_API_KEY: 'sk-env', BRIEF_LLM_MODEL_T1: 'claude-x' };
    const keys = store();
    expect(keys.keyStatus()).toEqual({
      anthropic: 'environment',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'missing',
    });
    expect(keys.save('anthropic', 'sk-a')).toEqual({
      anthropic: 'saved',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'missing',
    });
    expect(keys.resolveRouterEnv().ANTHROPIC_API_KEY).toBe('sk-a');
    // The rest of the environment still reaches routing.
    expect(keys.resolveRouterEnv().BRIEF_LLM_MODEL_T1).toBe('claude-x');
    // A fresh store (a relaunch) reads the saved file.
    expect(store().resolveRouterEnv().ANTHROPIC_API_KEY).toBe('sk-a');

    expect(keys.remove('anthropic')).toEqual({
      anthropic: 'environment',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'missing',
    });
    expect(keys.resolveRouterEnv().ANTHROPIC_API_KEY).toBe('sk-env');
    env = {};
    expect(keys.keyStatus()).toEqual({
      anthropic: 'missing',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'missing',
    });
    expect(keys.resolveRouterEnv().ANTHROPIC_API_KEY).toBeUndefined();
    expect(existsSync(join(dir, 'ask-keys.bin'))).toBe(false);
  });

  it('trims a pasted key before saving it, and keeps the two backends apart', () => {
    const keys = store();
    keys.save('llmapi', '  k1\n');
    expect(keys.resolveRouterEnv().LLMAPI_API_KEY).toBe('k1');
    expect(keys.resolveRouterEnv().ANTHROPIC_API_KEY).toBeUndefined();
    expect(store().keyStatus()).toEqual({
      anthropic: 'missing',
      llmapi: 'saved',
      openrouter: 'missing',
      openai: 'missing',
    });
    // The file is written through a temp file and rename: nothing else is left behind.
    expect(readdirSync(dir)).toEqual(['ask-keys.bin']);
  });

  it('refuses a whitespace-only key and leaves the status unchanged', () => {
    const keys = store();
    keys.save('llmapi', 'k1');
    const err = rejection(() => keys.save('llmapi', '   '));
    expect(err.reason).toBe('empty');
    expect(keys.keyStatus()).toEqual({
      anthropic: 'missing',
      llmapi: 'saved',
      openrouter: 'missing',
      openai: 'missing',
    });
    expect(keys.resolveRouterEnv().LLMAPI_API_KEY).toBe('k1');
  });

  it('refuses to save when encryption is unavailable and writes nothing', () => {
    const keys = store({ encryptionAvailable: () => false });
    const err = rejection(() => keys.save('anthropic', 'sk-plain-secret'));
    expect(err.reason).toBe('encryption-unavailable');
    expect(err.message).not.toContain('sk-plain-secret');
    expect(existsSync(join(dir, 'ask-keys.bin'))).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
    expect(keys.keyStatus()).toEqual({
      anthropic: 'missing',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'missing',
    });
  });

  it('a cipher whose encrypt throws is refused the same way, without the key in the message', () => {
    const failing: TokenCipher = {
      encrypt: (plain) => {
        throw new Error(`cannot encrypt ${plain}`);
      },
      decrypt: identityCipher.decrypt,
    };
    const err = rejection(() => store({ cipher: failing }).save('anthropic', 'sk-leaky'));
    expect(err.reason).toBe('encryption-unavailable');
    expect(err.message).not.toContain('sk-leaky');
    expect(String(err.stack)).not.toContain('sk-leaky');
    expect(existsSync(join(dir, 'ask-keys.bin'))).toBe(false);
  });

  it('never writes the key in plaintext with a real cipher', () => {
    const xor: TokenCipher = {
      encrypt: (plain) => Buffer.from([...Buffer.from(plain, 'utf8')].map((b) => b ^ 0x5a)),
      decrypt: (buf) => Buffer.from([...buf].map((b) => b ^ 0x5a)).toString('utf8'),
    };
    const keys = store({ cipher: xor });
    keys.save('anthropic', 'sk-ant-visible');
    expect(readFileSync(join(dir, 'ask-keys.bin')).toString('utf8')).not.toContain('sk-ant-visible');
    expect(store({ cipher: xor }).resolveRouterEnv().ANTHROPIC_API_KEY).toBe('sk-ant-visible');
  });

  it('a saved key that no longer decrypts reads as unreadable and is omitted, even with an environment key', () => {
    store().save('anthropic', 'sk-a');
    env = { ANTHROPIC_API_KEY: 'sk-env', LLMAPI_API_KEY: 'lk-env' };
    // The Keychain item changed: blobs from before cannot be decrypted, new ones can.
    const broken: TokenCipher = {
      encrypt: (plain) => Buffer.from(`v2:${plain}`, 'utf8'),
      decrypt: (buf) => {
        const text = buf.toString('utf8');
        if (!text.startsWith('v2:')) {
          throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.');
        }
        return text.slice(3);
      },
    };
    const keys = store({ cipher: broken });
    expect(keys.keyStatus()).toEqual({
      anthropic: 'unreadable',
      llmapi: 'environment',
      openrouter: 'missing',
      openai: 'missing',
    });
    const routed = keys.resolveRouterEnv();
    expect('ANTHROPIC_API_KEY' in routed && routed.ANTHROPIC_API_KEY !== undefined).toBe(false);
    expect(routed.LLMAPI_API_KEY).toBe('lk-env');
    // Saving it again restores it.
    expect(keys.save('anthropic', 'sk-b')).toEqual({
      anthropic: 'saved',
      llmapi: 'environment',
      openrouter: 'missing',
      openai: 'missing',
    });
    expect(keys.resolveRouterEnv().ANTHROPIC_API_KEY).toBe('sk-b');
  });

  it('a damaged file reads as unreadable for every cloud backend, and a save replaces it', () => {
    const keys = store();
    keys.save('anthropic', 'sk-a');
    writeFileSync(join(dir, 'ask-keys.bin'), 'not json');
    const reread = store();
    expect(reread.keyStatus()).toEqual({
      anthropic: 'unreadable',
      llmapi: 'unreadable',
      openrouter: 'unreadable',
      openai: 'unreadable',
    });
    expect(reread.save('llmapi', 'k1')).toEqual({
      anthropic: 'missing',
      llmapi: 'saved',
      openrouter: 'missing',
      openai: 'missing',
    });
  });

  it('saves, reads and removes an OpenAI key, and uses it before OPENAI_API_KEY (unify-ai-provider)', () => {
    env = { OPENAI_API_KEY: 'openai-environment-fixture' };
    const keys = store();
    expect(keys.keyStatus()).toMatchObject({ openai: 'environment' });
    expect(keys.save('openai', '  openai-saved-fixture\n')).toEqual({
      anthropic: 'missing',
      llmapi: 'missing',
      openrouter: 'missing',
      openai: 'saved',
    });
    expect(store().resolveRouterEnv().OPENAI_API_KEY).toBe('openai-saved-fixture');
    expect(keys.remove('openai')).toMatchObject({ openai: 'environment' });
    expect(keys.resolveRouterEnv().OPENAI_API_KEY).toBe('openai-environment-fixture');
    env = {};
    expect(keys.keyStatus()).toMatchObject({ openai: 'missing' });
    expect(keys.resolveRouterEnv().OPENAI_API_KEY).toBeUndefined();
  });

  it('no thrown message contains the key', () => {
    const secret = 'sk-ant-never-shown-0123456789';
    const messages: string[] = [];
    const attempts: Array<() => unknown> = [
      () => store({ encryptionAvailable: () => false }).save('anthropic', secret),
      () => store({ encryptionAvailable: () => false }).save('llmapi', `  ${secret}\n`),
      () =>
        store({
          cipher: {
            encrypt: () => {
              throw new Error(secret);
            },
            decrypt: identityCipher.decrypt,
          },
        }).save('anthropic', secret),
    ];
    for (const attempt of attempts) messages.push(rejection(attempt).message);
    expect(messages).toHaveLength(3);
    for (const m of messages) expect(m).not.toContain(secret);
  });
});
