/**
 * complete-uat-ws06-ask-sessions task 3.1: the standalone scripted-model runner for computer UAT. Each named scenario
 * replies like the matching helper builder, it listens on loopback only, and it prints the URL and request counts,
 * never a request's content.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { SCENARIOS, parseRunnerArgs, startRunner, type Runner } from '../scripts/uat/scripted-model';

const question = (content: string) => ({ messages: [{ role: 'user', content }], tools: [{}] });
const post = (url: string, body: object) =>
  fetch(`${url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('UAT scripted-model runner', () => {
  let runner: Runner | null = null;
  afterEach(async () => {
    await runner?.stop();
    runner = null;
  });

  it('each named scenario replies as the matching helper builder', { timeout: 30_000 }, async () => {
    const seen: Record<string, number> = {};
    // `hold` keeps its response open for two minutes by design; it is the helper's hold().
    for (const scenario of SCENARIOS.filter((s) => s !== 'hold')) {
      runner = await startRunner({ scenario, host: '127.0.0.1', port: 0, log: () => undefined });
      const res = await post(runner.url, question('Q'));
      seen[scenario] = res.status;
      await res.text().catch(() => '');
      await runner.stop();
      runner = null;
    }
    expect(seen).toMatchObject({
      answer: 200,
      'slow-stream': 200,
      'error-500': 500,
      'rate-limit': 429,
      'rate-limit-twice': 429,
      'failing-tool': 200,
    });
    expect(SCENARIOS).toContain('hold');
  });

  // complete-uat-ws10-navigation-recovery task 3.4 (F01-f): Ask's scope reads run before the answer.
  it('tool-scope calls count_records, then list_threads, then answers', async () => {
    runner = await startRunner({ scenario: 'tool-scope', host: '127.0.0.1', port: 0, log: () => undefined });
    const toolNames = (raw: string): string[] =>
      [...raw.matchAll(/"function":\{"name":"([a-z_]+)"/g)].map((m) => m[1]!);
    const user = { role: 'user', content: 'How many threads?' };
    const first = await (await post(runner.url, { messages: [user], tools: [{}] })).text();
    expect(toolNames(first)).toEqual(['count_records']);
    expect(first).toContain('\\"groupBy\\":\\"source\\"');
    const afterCount = [
      user,
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'count_records' } }] },
      { role: 'tool', content: '{}' },
    ];
    const second = await (await post(runner.url, { messages: afterCount, tools: [{}] })).text();
    expect(toolNames(second)).toEqual(['list_threads']);
    const afterThreads = [
      ...afterCount,
      { role: 'assistant', content: '', tool_calls: [{ function: { name: 'list_threads' } }] },
      { role: 'tool', content: '{}' },
    ];
    const third = await (await post(runner.url, { messages: afterThreads, tools: [{}] })).text();
    expect(toolNames(third)).toEqual([]);
    expect(third).toContain('finish_reason');
    // A new question starts the scene again.
    const again = await (await post(runner.url, { messages: [...afterThreads, user], tools: [{}] })).text();
    expect(toolNames(again)).toEqual(['count_records']);
  });

  it('refuses a non-loopback --host', () => {
    expect(() => parseRunnerArgs(['--scenario', 'answer', '--host', '0.0.0.0'])).toThrow(/loopback/);
    expect(() => parseRunnerArgs(['--scenario', 'nope'])).toThrow(/scenario/);
    expect(parseRunnerArgs(['--scenario', 'slow-stream', '--port', '5555'])).toEqual({
      scenario: 'slow-stream',
      host: '127.0.0.1',
      port: 5555,
    });
  });

  it('prints no request content', async () => {
    const lines: string[] = [];
    runner = await startRunner({ scenario: 'answer', host: '127.0.0.1', port: 0, log: (line) => lines.push(line) });
    await (await post(runner.url, question('secret-question-text'))).text();
    expect(lines.join('\n')).toContain(runner.url);
    expect(lines.join('\n')).toMatch(/requests: 1/);
    expect(lines.join('\n')).not.toContain('secret-question-text');
  });
});
