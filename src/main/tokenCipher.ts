/** Two-method port over Electron's safeStorage (or the identity cipher in tests and fixture mode). */
export interface TokenCipher {
  encrypt(plain: string): Buffer;
  decrypt(buf: Buffer): string;
}

/** Test and fixture cipher: no encryption. Never wire this in production. */
export const identityCipher: TokenCipher = {
  encrypt: (plain) => Buffer.from(plain, 'utf8'),
  decrypt: (buf) => buf.toString('utf8'),
};
