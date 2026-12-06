/**
 * Opt-in, read-only probe of the real Messages store through the pinned imsg
 * helper, run inside the shared dev bundle so its Full Disk Access applies.
 * It records field names, types, orderings and counts only: never message
 * text, handles, chat names or file names. Nothing is written to chat.db,
 * nothing leaves the Mac, and no Brief profile is touched.
 *
 *   npx esbuild scripts/probe-imessage.ts --bundle --platform=node --format=esm \
 *     --packages=external --outfile=node_modules/.cache/probe-imessage.mjs
 *   node scripts/dev-launch.cjs node_modules/.cache/probe-imessage.mjs \
 *     --user-data-dir=$(mktemp -d)/profile --qa-result=$(mktemp -d)/probe.json
 *
 * Shape captures go to the gitignored seeds/imsg-fixture/probe/; the result
 * file holds the aggregates the validation report quotes.
 */
import { app } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImsgClient } from '../src/connectors/imessage/imsg-client';
import { validateImsgChats, validateImsgMessages } from '../src/connectors/imessage/source-mapper';
process.chdir(fileURLToPath(new URL('../../', import.meta.url)));
const arg = (name: string) => process.argv.find((a) => a.startsWith(name + '='))?.slice(name.length + 1);
const result = arg('--qa-result');
if (
  !result?.startsWith(tmpdir()) &&
  !result?.startsWith('/private' + tmpdir()) &&
  !result?.startsWith('/var/folders') &&
  !result?.startsWith('/private/var/folders')
)
  throw Error('Explicit temporary result path required');
/** Field name → sorted set of JSON types seen, across every sampled object. */
function shape(target: Map<string, Set<string>>, value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [k, v] of Object.entries(value))
    (target.get(k) ?? target.set(k, new Set()).get(k)!).add(
      v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v,
    );
}
const asObject = (m: Map<string, Set<string>>) => Object.fromEntries([...m].sort().map(([k, v]) => [k, [...v].sort()]));
void app.whenReady().then(async () => {
  let stage = 'start';
  const out: Record<string, unknown> = {
    helper: 'pinned imsg 0.8.1 (embedded in Brief-Dev.app)',
    store: 'default ~/Library/Messages/chat.db',
  };
  const binary = app.isPackaged ? join(process.resourcesPath, 'imsg', 'imsg') : resolve('resources/imsg/imsg');
  const client = new ImsgClient<'read'>({
    binaryPath: binary,
    capabilities: ['read'] as const,
    dbPath: join(homedir(), 'Library', 'Messages', 'chat.db'),
    respawn: false,
    requestTimeoutMs: 60_000,
    stderr: () => {},
  });
  try {
    stage = 'chats';
    const raw = (await client.request('chats.list', { limit: 100000 })) as { chats: unknown[] };
    const chatShape = new Map<string, Set<string>>();
    for (const c of raw.chats) shape(chatShape, c);
    const chats = validateImsgChats(raw);
    out.chats = {
      count: chats.length,
      defaultLimitWouldReturn: Math.min(20, chats.length),
      undatedChats: chats.filter((c) => c.lastMessageAt === null).length,
      groups: chats.filter((c) => c.isGroup).length,
      services: Object.fromEntries(
        [...new Set(chats.map((c) => c.service))].map((s) => [s, chats.filter((c) => c.service === s).length]),
      ),
    };
    const recent = [...chats]
      .filter((c) => c.lastMessageAt !== null)
      .sort((a, b) => b.lastMessageAt! - a.lastMessageAt!)
      .slice(0, 30);
    stage = 'history';
    const messageShape = new Map<string, Set<string>>(),
      attachmentShape = new Map<string, Set<string>>(),
      reactionShape = new Map<string, Set<string>>();
    let rows = 0,
      newestFirst = true,
      outgoing = 0,
      outgoingSenderIsChatIdentifier = 0,
      outgoingSenderEmpty = 0,
      outgoingSenderIsReceivingHandle = 0,
      outgoingSenderOther = 0,
      attachments = 0,
      missing = 0,
      underRoot = 0,
      reactions = 0,
      emptyText = 0,
      validationFailures = 0;
    const root = join(homedir(), 'Library', 'Messages', 'Attachments');
    for (const chat of recent) {
      const history = (await client.request('messages.history', {
        chat_id: chat.id,
        limit: 100,
        attachments: true,
      })) as { messages: unknown[] };
      for (const m of history.messages) shape(messageShape, m);
      let parsed;
      try {
        parsed = validateImsgMessages(history, chat.id);
      } catch {
        validationFailures++;
        continue;
      }
      for (let i = 1; i < parsed.length; i++) if (parsed[i - 1]!.createdAt < parsed[i]!.createdAt) newestFirst = false;
      for (const m of parsed) {
        rows++;
        if (!m.text.trim()) emptyText++;
        if (m.isFromMe) {
          outgoing++;
          if (!m.sender) outgoingSenderEmpty++;
          else if (m.sender === m.chatIdentifier) outgoingSenderIsChatIdentifier++;
          else if (m.sender === m.destinationCallerId) outgoingSenderIsReceivingHandle++;
          else outgoingSenderOther++;
        }
        for (const a of m.attachments) {
          attachments++;
          if (a.missing) missing++;
          if (a.originalPath.startsWith(root + '/')) underRoot++;
        }
        reactions += m.reactions.length;
      }
      for (const m of history.messages as Array<Record<string, unknown>>) {
        for (const a of (m.attachments as unknown[]) ?? []) shape(attachmentShape, a);
        for (const r of (m.reactions as unknown[]) ?? []) shape(reactionShape, r);
      }
    }
    out.history = {
      sampledChats: recent.length,
      rows,
      newestFirst,
      emptyText,
      validationFailures,
      outgoing,
      outgoingSenderIsChatIdentifier,
      outgoingSenderEmpty,
      outgoingSenderIsReceivingHandle,
      outgoingSenderOther,
      attachments,
      attachmentsMissingOnThisMac: missing,
      attachmentPathsUnderMessagesRoot: underRoot,
      reactions,
      editOrUnsendFields: [...messageShape.keys()].filter((k) => /edit|retract|unsen/i.test(k)),
    };
    stage = 'boundaries';
    // start is inclusive and end exclusive, measured on one chat with enough messages.
    const busy = recent[0];
    if (busy) {
      const page = validateImsgMessages(
        await client.request('messages.history', { chat_id: busy.id, limit: 3 }),
        busy.id,
      );
      if (page.length === 3) {
        const t = page[1]!.createdAt;
        const endExclusive = validateImsgMessages(
          await client.request('messages.history', { chat_id: busy.id, end: new Date(t).toISOString(), limit: 50 }),
          busy.id,
        ).every((m) => m.createdAt < t);
        const startInclusive = validateImsgMessages(
          await client.request('messages.history', {
            chat_id: busy.id,
            start: new Date(t).toISOString(),
            end: new Date(t + 1).toISOString(),
            limit: 50,
          }),
          busy.id,
        ).some((m) => m.guid === page[1]!.guid);
        out.boundaries = { endExclusive, startInclusive, limitHonoured: page.length === 3 };
      }
    }
    const probeDir = resolve('seeds/imsg-fixture/probe');
    mkdirSync(probeDir, { recursive: true });
    writeFileSync(
      join(probeDir, 'shapes.json'),
      JSON.stringify(
        {
          chat: asObject(chatShape),
          message: asObject(messageShape),
          attachment: asObject(attachmentShape),
          reaction: asObject(reactionShape),
        },
        null,
        2,
      ),
    );
    out.shapeFields = {
      chat: [...chatShape.keys()].sort(),
      message: [...messageShape.keys()].sort(),
      attachment: [...attachmentShape.keys()].sort(),
      reaction: [...reactionShape.keys()].sort(),
    };
    out.attachmentsRootExists = existsSync(root);
    writeFileSync(result!, JSON.stringify(out, null, 2), { mode: 0o600 });
  } catch (error) {
    writeFileSync(
      result!,
      JSON.stringify({
        failed: true,
        stage,
        errorType: error instanceof Error ? error.name : 'unknown',
        message: error instanceof Error ? error.message.slice(0, 120) : '',
      }),
      { mode: 0o600 },
    );
    process.exitCode = 1;
  } finally {
    await client.kill();
    app.exit(Number(process.exitCode ?? 0));
  }
});
