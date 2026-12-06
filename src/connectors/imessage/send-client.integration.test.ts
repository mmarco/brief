import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createImessageSendClient } from './send-client';
import { ImsgClient } from './imsg-client';

// AppleScript/imsg source integration uses the POSIX fixture; no native transport is offered on Windows.
const macFixtureIt = it.runIf(process.platform === 'darwin');
const prior = process.env.IMSG_STUB_SEND_STATE;
const priorScenario = process.env.IMSG_STUB_SCENARIO;
let root: string | null = null;
afterEach(async () => {
  if (prior === undefined) delete process.env.IMSG_STUB_SEND_STATE;
  else process.env.IMSG_STUB_SEND_STATE = prior;
  if (priorScenario === undefined) delete process.env.IMSG_STUB_SCENARIO;
  else process.env.IMSG_STUB_SCENARIO = priorScenario;
  if (root) await rm(root, { recursive: true, force: true });
  root = null;
});

const binaryPath = resolve(__dirname, '..', '..', '..', 'seeds', 'imsg-fixture', 'imsg-stub.sh');

macFixtureIt('uses the real imsg stdio client and keeps one send across helper restarts', async () => {
  root = await mkdtemp(join(tmpdir(), 'imsg-send-fixture-'));
  const state = join(root, 'native-history.json');
  process.env.IMSG_STUB_SEND_STATE = state;
  const part = {
    kind: 'text' as const,
    target: { kind: 'direct' as const, address: '+14155550123' },
    service: 'sms' as const,
    text: 'Hello fixture',
  };
  const client = createImessageSendClient({ binaryPath, dbPath: join(root, 'chat.db') });
  try {
    await expect(client.sendPart(part)).resolves.toMatchObject({ accepted: true });
  } finally {
    await client.close();
  }
  const stored = JSON.parse(await readFile(state, 'utf8')) as { sends: unknown[] };
  expect(stored.sends).toHaveLength(1);
  expect(stored.sends[0]).toMatchObject({
    params: { to: '+14155550123', text: 'Hello fixture', service: 'sms', transport: 'applescript' },
  });
  const readOnly = new ImsgClient({ binaryPath, dbPath: join(root, 'chat.db'), capabilities: ['read'] });
  try {
    const chats = (await readOnly.request('chats.list', { limit: 50 })) as {
      chats: Array<{ id: number; identifier: string }>;
    };
    const chat = chats.chats.find((row) => row.identifier === '+14155550123');
    expect(chat).toBeDefined();
    const history = (await readOnly.request('messages.history', { chat_id: chat!.id, limit: 50 })) as {
      messages: Array<{ guid: string; text: string; is_from_me: boolean }>;
    };
    expect(history.messages).toContainEqual(
      expect.objectContaining({ guid: 'FX-SEND-0001', text: 'Hello fixture', is_from_me: true }),
    );
  } finally {
    await readOnly.kill();
  }
  expect((JSON.parse(await readFile(state, 'utf8')) as { sends: unknown[] }).sends).toHaveLength(1);
});

macFixtureIt.each([
  ['send-post-native-exit', true],
  ['send-malformed-reply', true],
  ['send-before-dispatch-fail', false],
] as const)('%s separates native handoff from reply certainty', async (scenario, persisted) => {
  root = await mkdtemp(join(tmpdir(), 'imsg-send-fixture-'));
  const state = join(root, 'native-history.json');
  process.env.IMSG_STUB_SEND_STATE = state;
  process.env.IMSG_STUB_SCENARIO = scenario;
  const client = createImessageSendClient({ binaryPath, dbPath: join(root, 'chat.db') });
  try {
    await expect(
      client.sendPart({
        kind: 'text',
        target: { kind: 'direct', address: '+14155550123' },
        service: 'imessage',
        text: 'one request',
      }),
    ).rejects.toThrow();
  } finally {
    await client.close();
  }
  if (persisted) expect((JSON.parse(await readFile(state, 'utf8')) as { sends: unknown[] }).sends).toHaveLength(1);
  else await expect(readFile(state, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

macFixtureIt('holds after native persistence until quiescence terminates the helper', async () => {
  root = await mkdtemp(join(tmpdir(), 'imsg-send-fixture-'));
  const state = join(root, 'native-history.json');
  process.env.IMSG_STUB_SEND_STATE = state;
  process.env.IMSG_STUB_SCENARIO = 'send-post-native-hold';
  const client = createImessageSendClient({ binaryPath, dbPath: join(root, 'chat.db') });
  let settled = false;
  const pending = client
    .sendPart({
      kind: 'text',
      target: { kind: 'direct', address: '+14155550123' },
      service: 'imessage',
      text: 'held native request',
    })
    .then(
      () => 'accepted',
      () => 'lost',
    )
    .finally(() => {
      settled = true;
    });
  try {
    let saved: { sends: unknown[] } | null = null;
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        saved = JSON.parse(await readFile(state, 'utf8')) as { sends: unknown[] };
      } catch {
        /* fixture still starting */
      }
      if (saved?.sends.length === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    expect(saved?.sends).toHaveLength(1);
    expect(settled).toBe(false);
  } finally {
    await client.close();
  }
  expect(await pending).toBe('lost');
});

macFixtureIt('sends a file as its own RPC and accepts an acknowledgement with no native ID', async () => {
  root = await mkdtemp(join(tmpdir(), 'imsg-send-fixture-'));
  const state = join(root, 'native-history.json');
  const filePath = join(root, 'owned.txt');
  await writeFile(filePath, 'owned bytes');
  process.env.IMSG_STUB_SEND_STATE = state;
  const client = createImessageSendClient({ binaryPath, dbPath: join(root, 'chat.db') });
  try {
    await expect(
      client.sendPart({ kind: 'file', target: { kind: 'direct', address: '+14155550123' }, service: 'sms', filePath }),
    ).resolves.toEqual({ accepted: true, nativeGuid: null, nativeRowId: null });
  } finally {
    await client.close();
  }
  expect((JSON.parse(await readFile(state, 'utf8')) as { sends: unknown[] }).sends).toEqual([
    expect.objectContaining({
      params: { to: '+14155550123', file: filePath, service: 'sms', transport: 'applescript' },
    }),
  ]);
});
