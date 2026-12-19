/**
 * simplify-ai-provider-settings task 8.1: the loopback Ollama stub (e2e/helpers/ollamaStub.cjs) answers the four routes
 * Brief uses, and a test build of Brief reads its catalog through BRIEF_OLLAMA_ORIGIN, not the standard address.
 */
import { test, expect } from '@playwright/test';
import { startOllamaStub, type OllamaStub } from './helpers/ollamaStub.cjs';
import { createTestProfile } from './helpers/profileOwnership';
import { launchServices } from './helpers/launchServices';

test('the stub answers version, tags, show and a streamed chat completion on loopback', async () => {
  const stub: OllamaStub = await startOllamaStub({ answer: 'Hello from the stub.' });
  try {
    expect(stub.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(`${stub.url}/api/version`)).json()).toEqual({ version: '0.13.0' });

    const tags = (await (await fetch(`${stub.url}/api/tags`)).json()) as {
      models: Array<{ name: string; digest: string; modified_at: string }>;
    };
    expect(tags.models.map((m) => m.name)).toEqual(['stub-tools:latest', 'stub-chat:latest', 'stub-embed:latest']);
    expect(tags.models.every((m) => m.digest !== '' && m.modified_at !== '')).toBe(true);

    const show = async (model: string): Promise<Response> =>
      fetch(`${stub.url}/api/show`, { method: 'POST', body: JSON.stringify({ model }) });
    expect(await (await show('stub-tools:latest')).json()).toMatchObject({ capabilities: ['completion', 'tools'] });
    expect((await show('not-installed:latest')).status).toBe(404);

    const chat = await fetch(`${stub.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: 'stub-tools:latest', stream: true, messages: [{ role: 'user', content: 'Hi' }] }),
    });
    expect(chat.headers.get('content-type')).toContain('text/event-stream');
    const events = (await chat.text())
      .split('\n\n')
      .map((block) => block.replace(/^data: /, '').trim())
      .filter((data) => data !== '' && data !== '[DONE]')
      .map((data) => JSON.parse(data) as { choices: Array<{ delta: { content?: string } }> });
    expect(events.map((e) => e.choices[0]?.delta.content ?? '').join('')).toBe('Hello from the stub.');

    expect(stub.requests.map((r) => `${r.method} ${r.path} ${r.model ?? ''}`.trim())).toEqual([
      'GET /api/version',
      'GET /api/tags',
      'POST /api/show stub-tools:latest',
      'POST /api/show not-installed:latest',
      'POST /v1/chat/completions stub-tools:latest',
    ]);
  } finally {
    await stub.stop();
  }
});

test("Brief reads the stub's catalog through BRIEF_OLLAMA_ORIGIN", async () => {
  test.setTimeout(90_000);
  const stub = await startOllamaStub({ failShow: ['stub-chat:latest'] });
  const profile = createTestProfile();
  let app: Awaited<ReturnType<typeof launchServices>> | undefined;
  try {
    app = await launchServices(profile.profileDir, { BRIEF_OLLAMA_ORIGIN: stub.url });
    const page = await app.firstWindow();
    await page.waitForFunction(() => !!window.brief);
    const catalog = await page.evaluate(() => window.brief.getOllamaCatalog(true));
    expect(catalog.state).toBe('running');
    expect(catalog.installed).toBe(3);
    // The model whose /api/show fails is in neither list; the others still show (Review Focus 2).
    expect(catalog.ask.map((m) => m.name)).toEqual(['stub-tools:latest']);
    expect(catalog.matching.map((m) => m.name)).toEqual(['stub-tools:latest']);
    expect(stub.requests.some((r) => r.path === '/api/version')).toBe(true);
  } finally {
    await app?.close();
    await stub.stop();
    profile.cleanup();
  }
});
