/**
 * The macOS web-authentication binding's contract, pinned against its own
 * source (slack-sign-in-macos-sheet, D1). The `.node` is darwin-only and may
 * not be built here, so this reads `src/native/mac-web-auth/src/web_auth.mm`: the exported surface is
 * exactly start/cancel, it drives ASWebAuthenticationSession with the caller's
 * ephemeral choice, and it never logs (the callback URL is a credential).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const source = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../../../native/mac-web-auth/src/web_auth.mm'),
  'utf8',
);

describe('macOS web-authentication binding contract', () => {
  it('exports exactly start and cancel', () => {
    expect([...source.matchAll(/exports\.Set\("([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(['cancel', 'start']);
  });

  it('drives ASWebAuthenticationSession with the caller’s ephemeral choice', () => {
    expect(source).toContain('ASWebAuthenticationSession');
    expect(source).toContain('prefersEphemeralWebBrowserSession');
  });

  it("settles only the session a completion belongs to (a cancelled sheet's late completion never settles the next)", () => {
    expect(source).toMatch(/const uint64_t generation = \+\+gGeneration;/);
    expect(source).toMatch(/Settle\(generation, outcome\)/);
    expect(source).toMatch(/if \(generation != gGeneration \|\| !gDeferred\) return;/);
  });

  it('never logs', () => {
    expect(source).not.toMatch(/NSLog|printf|std::cout|std::cerr/);
  });
});
