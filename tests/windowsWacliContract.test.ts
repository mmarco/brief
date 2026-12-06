import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WacliClient, wacliSupportsReactions } from '../src/connectors/whatsapp/wacli-client';
import { buildBriefReactionRequest } from '../src/connectors/whatsapp/send-protocol';

const require = createRequire(import.meta.url);
const lock = JSON.parse(readFileSync(new URL('../wacli.lock.json', import.meta.url), 'utf8')) as {
  sha256: string;
  version: string;
  artifacts?: Record<
    string,
    { binaryRelativePath: string; executableSha256: string; target: string; sourceCommit: string; url: string }
  >;
};
const executable = fileURLToPath(new URL('../resources/wacli/wacli.exe', import.meta.url));

it('requires a distinct Windows ARM64 fork artifact while retaining the Mac trust anchor', () => {
  // add-emoji-reactions-and-picker: the macOS helper moves to brief-v0.19.0.6 (the reaction kind).
  expect(lock.version).toBe('brief-v0.19.0.6');
  expect(lock.sha256).toBe('10231023e49beb9d4046f1486f82b9b958364df230913bd69579c62bb0ac0e97');
  expect(lock.artifacts?.['win32-arm64']).toMatchObject({
    binaryRelativePath: 'wacli.exe',
    target: 'win32-arm64',
  });
  expect(lock.artifacts?.['win32-arm64']?.executableSha256).toMatch(/^[a-f0-9]{64}$/);
  // The Windows build stays the brief-v0.19.0.5 source build, which has no reaction kind.
  expect(lock.artifacts?.['win32-arm64']).toMatchObject({
    sourceCommit: '3aeaf6ae1a55f8b58b340b6eb2f785b1333ac649',
    executableSha256: 'ab6578a62ed3913fad964738782a5160e8d9452ac872856c419dd4551a5c3a9c',
  });
  expect(lock.artifacts?.['win32-arm64']?.url).toContain('brief-v0.19.0.5-windows-arm64');
});

// add-emoji-reactions-and-picker: reactions are unavailable on Windows while reading and text sending stay as they are.
it('refuses a reaction on Windows before a process starts', async () => {
  expect(wacliSupportsReactions('win32')).toBe(false);
  const spawned: string[][] = [];
  const client = new WacliClient({
    binaryPath: executable,
    storeDir: '/profile/whatsapp/stores/windows',
    platform: 'win32',
    spawnFn: (_file, args) => {
      spawned.push([...args]);
      throw new Error('no process may start');
    },
  });
  const request = buildBriefReactionRequest({
    protocolVersion: 1,
    operationId: '11111111-1111-4111-8111-111111111111',
    authorizationId: '22222222-2222-4222-8222-222222222222',
    accountJid: '14155550001@s.whatsapp.net',
    storeBinding: 'store-epoch-1',
    targetJid: '14155550002@s.whatsapp.net',
    reaction: { messageId: 'msg-1', senderJid: null, emoji: '👍' },
  });
  await expect(client.executeOperation(request)).rejects.toMatchObject({ code: 'whatsapp-command-refused' });
  expect(spawned).toEqual([]);
});

it.runIf(process.platform === 'win32' && process.arch === 'arm64')(
  'verifies an actual ARM64 Brief fork executable before any contract acceptance',
  () => {
    const { requireArm64 } = require('../scripts/windows/native-artifact.cjs');
    expect(requireArm64(executable)).toMatchObject({
      arch: 'arm64',
      sha256: lock.artifacts?.['win32-arm64']?.executableSha256,
    });
  },
);
