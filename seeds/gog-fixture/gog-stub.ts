/** Native Node transport for the existing synthetic shell fixture contract. */
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createGmailFixture, defaultFixtureMessages, GMAIL_FIXTURE_STAR_OUTCOMES } from '../../src/connectors/gmail/test-fixtures';

async function main(): Promise<void> {
  const home = process.env.GOG_HOME;
  if (!home) throw new Error('gog-stub requires owned GOG_HOME');
  mkdirSync(home, { recursive: true });
  const knobs: Record<string, string> = {};
  const file = join(home, 'knobs.sh');
  if (existsSync(file)) for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) continue;
    const match = /^(GOG_STUB_[A-Z_]+)=([A-Za-z0-9,._-]*)$/.exec(line.trim());
    if (!match) throw new Error('Unsupported literal gog fixture knob');
    knobs[match[1]!] = match[2]!;
  }
  if (knobs.GOG_STUB_FAIL) { process.stderr.write('gog: fatal: stub failure injected\n'); process.exitCode = Number(knobs.GOG_STUB_FAIL); return; }
  if (knobs.GOG_STUB_GARBAGE === '1') { process.stdout.write('not json at all\n'); return; }
  const args = process.argv.slice(2), token = process.env.GOG_ACCESS_TOKEN;
  if (token && args.some((arg) => arg.includes(token) || arg.startsWith('--access-token'))) {
    process.stderr.write('gog-stub: FATAL: access token found in argv — it must travel in GOG_ACCESS_TOKEN only\n'); process.exitCode = 64; return;
  }
  const drafts = args[0] === 'gmail' && args[1] === 'drafts';
  const stars = args[0] === 'gmail' && args[1] === 'messages' && args[2] === 'modify';
  if ((drafts || stars) && knobs.GOG_STUB_ALLOW_WRITES !== '1') {
    process.stderr.write('gog-stub: FATAL: gmail drafts needs GOG_STUB_ALLOW_WRITES=1 in $GOG_HOME/knobs.sh (written only under BRIEF_GMAIL_FIXTURE)\n'); process.exitCode = 64; return;
  }
  // A hung external helper must keep its event loop alive, without taking the shared state lock.
  if (stars && knobs.GOG_STUB_STARS === 'hang') { while (true) await delay(1000); }
  let stdin = ''; for await (const chunk of process.stdin) stdin += chunk.toString();
  // Serialize the shared synthetic draft model across real helper processes.
  const lock = join(home, '.node-fixture-lock');
  let held = false;
  for (let attempt = 0; attempt < 1000; attempt++) {
    try { mkdirSync(lock); writeFileSync(join(lock, 'pid'), String(process.pid)); held = true; break; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      // Like the shell fixture, wait boundedly. Never remove a contender's lock using a stale PID check.
      await delay(10);
    }
  }
  if (!held) throw new Error('Owned fixture lock timeout');
  try {
    const state = join(home, 'stub-state'); mkdirSync(state, { recursive: true }); appendFileSync(join(state, 'invocations'), '.');
    const rateLimitOnce = (knobs.GOG_STUB_RATE_LIMIT_ONCE?.split(',') ?? []).filter((key) => {
      if (!(key === 'search' ? args[0] === 'gmail' && args[1] === 'messages' : args[0] === 'gmail' && args[1] === 'raw' && args[2] === key)) return false;
      try { writeFileSync(join(state, 'rl-' + key), '', { flag: 'wx' }); return true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; return false; }
    });
    const now = Date.now(), first = defaultFixtureMessages(now)[0]!;
    const messages = [
      { ...first, bodyText: 'Can we move the Q3 launch sync to Thursday?\n\nTwo reasons: design review runs long on Wednesday, and Priya is out until Thursday morning.\n' },
      { id: 'fx000002', threadId: 'fx000002', from: '"Bob Chen" <bob@icloud.com>', to: 'fixture-user@gmail.com', subject: 'Lunch?', snippet: 'Ramen on Friday?', bodyText: 'Ramen on Friday?\nThere is a new place near the office.\n', internalDate: now - 120000, historyId: 7442020 },
    ];
    const messageCount = Number(knobs.GOG_STUB_MESSAGE_COUNT);
    // The shell's generated corpus reuses fx000001 with each declared mN identity.
    const effectiveMessages = !token?.startsWith('fixture-work-') && Number.isSafeInteger(messageCount) && messageCount > 0
      ? Array.from({ length: messageCount }, (_, i) => ({ ...messages[0]!, id: 'm' + i, threadId: 'm' + i }))
      : messages;
    const fixture = createGmailFixture({ stateDir: home, messages: effectiveMessages, nowMs: () => now, quotaContention: knobs.GOG_STUB_QUOTA_CONTENTION === '1', starOutcome: GMAIL_FIXTURE_STAR_OUTCOMES.find((value) => value === knobs.GOG_STUB_STARS), rateLimitOnce });
    const flag = (name: string): string | undefined => { const at = args.indexOf('--' + name); return at < 0 ? undefined : args[at + 1]; };
    const params = JSON.parse(flag('params') ?? '{}') as Record<string, string>;
    const inputArgs = [...args];
    if (params.pageToken === 'history-next') { const index = inputArgs.indexOf('--params'); inputArgs[index + 1] = JSON.stringify({ ...params, pageToken: '0' }); }
    let result = await fixture.spawnFn(inputArgs, process.env as Record<string, string>, undefined, stdin || undefined);
    if (result.code === 0) {
      let body = JSON.parse(result.stdout) as Record<string, unknown>;
      const work = token?.startsWith('fixture-work-');
      if (!work && args[0] === 'api' && args[4] === 'users.messages.list') {
        const count = Number(knobs.GOG_STUB_MESSAGE_COUNT);
        if (Number.isSafeInteger(count) && count > 0) {
          const start = Number(params.pageToken ?? 0), end = Math.min(start + 25, count);
          body = { messages: Array.from({ length: end - start }, (_, i) => ({ id: 'm' + (start + i) })), resultSizeEstimate: count, ...(end < count ? { nextPageToken: String(end) } : {}) };
        } else body = params.pageToken === 'next' ? { messages: [{ id: 'fx000002' }], resultSizeEstimate: 2 } : { messages: [{ id: 'fx000001' }], nextPageToken: 'next', resultSizeEstimate: 2 };
      }
      if (!work && args[0] === 'api' && args[4] === 'users.history.list') {
        if (knobs.GOG_STUB_MESSAGE_COUNT) body = { historyId: '7442020' };
        else if (knobs.GOG_STUB_HISTORY_PAGES === '1' && params.pageToken !== 'history-next') body = { historyId: '7442020', nextPageToken: 'history-next', history: [{ id: '7442010', messagesAdded: [{ message: { id: 'fx000001' } }] }] };
        else if (Array.isArray(body.history)) {
          body.history = body.history.filter((entry: { id: string }) => entry.id !== '7442010');
          if (!(body.history as unknown[]).length) delete body.history;
        }
      }
      const addPartIds = (message: unknown): void => {
        const payload = (message as { payload?: { parts?: Array<{ partId?: string }> } } | null)?.payload;
        payload?.parts?.forEach((part, i) => { part.partId = String(i); });
      };
      addPartIds(body); if (Array.isArray(body.messages)) body.messages.forEach(addPartIds);
      result = { ...result, stdout: JSON.stringify(body) + '\n' };
    }
    if (token && args[0] === 'gmail' && args[1] === 'attachment') {
      const output = flag('out'); if (!output || !isAbsolute(output)) result = { code: 2, stdout: '', stderr: 'absolute output required\n' };
      else { writeFileSync(output, '<p>Fixture attachment body</p>', { mode: 0o600 }); result = { code: 0, stdout: '{"size":30}\n', stderr: '' }; }
    }
    if (result.stdout && !result.stdout.endsWith('\n')) result.stdout += '\n';
    process.stdout.write(result.stdout); process.stderr.write(result.stderr); process.exitCode = result.code;
  } finally { unlinkSync(join(lock, 'pid')); rmdirSync(lock); }
}
void main().catch((error: NodeJS.ErrnoException) => { process.stderr.write('gog-stub: invalid fixture input ' + (error.code ?? error.name) + ':' + (error.syscall ?? 'none') + '\n'); process.exitCode = 2; });
