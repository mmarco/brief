/**
 * self-contained-mac-install task 5.3 (ask-backends "Brief manages the local model"): with Bonsai selected and no
 * llama-server answering, the question box and Settings say the model is not downloaded and nothing downloads until
 * Download. Download shows progress, verifies the file, starts Brief's own server (loading, then ready) and the next
 * question is answered with provider `local`. Choosing Claude stops that server.
 *
 * The dev-only BRIEF_LOCAL_ASK_MODEL_FIXTURE swaps the Hugging Face recipe for a 2 MB file served from loopback and the
 * bundled llama-server for e2e/helpers/llamaServerStub.cjs, which forwards chat requests to the scripted model. Nothing
 * leaves this Mac and no real model or server runs.
 */
import { expect, test } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createAskLab, type AskLab } from './helpers/askLab';
import { text } from './helpers/scriptedModel';
import { BONSAI_MODEL, LOCAL_ASK_BLOCKED_TEXT } from '../src/shared/web/localAskModels';

const MODEL = randomBytes(2 * 1024 * 1024);
const CHUNKS = 16;

/** Serves the fixture model with Range support, slowly enough (about 2.4 s) that Settings shows it downloading. */
async function startModelServer(): Promise<{
  url: string;
  requests: IncomingMessage['headers'][];
  close: () => Promise<void>;
}> {
  const requests: IncomingMessage['headers'][] = [];
  const server: Server = createServer((req, res) => {
    requests.push(req.headers);
    const start = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
    const body = MODEL.subarray(start);
    res.writeHead(start > 0 ? 206 : 200, {
      'content-length': String(body.length),
      ...(start > 0 ? { 'content-range': `bytes ${start}-${MODEL.length - 1}/${MODEL.length}` } : {}),
    });
    const size = Math.ceil(body.length / CHUNKS);
    let offset = 0;
    const next = (): void => {
      if (res.destroyed) return;
      if (offset >= body.length) {
        res.end();
        return;
      }
      res.write(body.subarray(offset, offset + size));
      offset += size;
      setTimeout(next, 150);
    };
    next();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/${BONSAI_MODEL.fileName}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

test('Bonsai without a model: Download, verify, Brief starts its own server, answers locally, and Claude stops it', async () => {
  test.skip(process.platform !== 'darwin', 'Brief manages the bundled local model on macOS only.');
  test.setTimeout(180_000);
  const lab: AskLab = await createAskLab();
  const download = await startModelServer();
  lab.model.script(() => text('Answered by the local model.'));
  const record = join(lab.dir, 'llama-server-start.json');
  const stub = join(lab.dir, 'llama-server');
  writeFileSync(
    stub,
    `#!/bin/sh\nexec "${process.execPath}" "${join(process.cwd(), 'e2e', 'helpers', 'llamaServerStub.cjs')}" --upstream "${lab.model.url}" --record "${record}" "$@"\n`,
  );
  chmodSync(stub, 0o755);
  const fixture = join(lab.dir, 'local-model-fixture.json');
  writeFileSync(
    fixture,
    JSON.stringify({
      url: download.url,
      sha256: createHash('sha256').update(MODEL).digest('hex'),
      bytes: MODEL.length,
      binaryPath: stub,
      documentedPath: join(lab.dir, 'no-hand-downloaded-model', BONSAI_MODEL.fileName),
      // Nothing answers here, so Brief manages the model. BRIEF_LLM_LLAMACPP_URL would name a server the user runs.
      externalUrl: 'http://127.0.0.1:1',
    }),
  );
  try {
    const page = await lab.launch({
      BRIEF_LOCAL_ASK_MODEL_FIXTURE: fixture,
    });
    await lab.selectBackend('llamacpp');
    const chats = () => lab.count('SELECT count(*) n FROM chats');

    await test.step('the question box says the model is not downloaded, and Send waits', async () => {
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      await expect(page.getByTestId('ask-caption')).toHaveText(`${LOCAL_ASK_BLOCKED_TEXT['not-downloaded']} Settings`);
      await expect(page.getByTestId('ask-settings-link')).toHaveAttribute(
        'href',
        '#/settings/search-and-assistant?tab=ai-provider',
      );
      await page.getByTestId('ask-question').fill('What is on this Mac?');
      await expect(page.getByTestId('ask-send')).toBeDisabled();
      await page.getByTestId('ask-question').press('Enter');
      expect(chats()).toBe(0);
    });

    await test.step('Settings names the model, its size and the disk it needs; nothing downloads before Download', async () => {
      await page.getByTestId('ask-settings-link').click();
      const status = page.getByTestId('ai-ask-local-status');
      await expect(status).toHaveAttribute('data-status', 'not-downloaded');
      await expect(status).toHaveAttribute('data-managed', 'true');
      await expect(status).toContainText(BONSAI_MODEL.name);
      await expect(page.getByTestId('ai-local-needs')).toContainText('free disk space');
      await expect(page.getByTestId('ai-local-memory')).toContainText('memory');
      expect(download.requests).toHaveLength(0);
      expect(existsSync(record)).toBe(false);
    });

    await test.step('Download shows progress, then Brief starts its server: loading, then ready', async () => {
      await page.getByTestId('ai-local-download').click();
      const status = page.getByTestId('ai-ask-local-status');
      await expect(status).toHaveAttribute('data-status', 'downloading', { timeout: 10_000 });
      await expect(page.getByTestId('ai-local-progress')).toBeVisible();
      await expect(status).toHaveAttribute('data-status', 'ready', { timeout: 60_000 });
      await expect(status).toContainText("Brief's local server is running");
      expect(download.requests).toHaveLength(1);
      expect(
        existsSync(join(lab.dir, 'profile', 'models', 'bonsai', BONSAI_MODEL.fileName)),
        'the verified model is in the profile',
      ).toBe(true);
      const started = JSON.parse(readFileSync(record, 'utf8')) as { args: string[]; envKeys: string[] };
      const at = (flag: string) => started.args[started.args.indexOf(flag) + 1];
      expect(at('--host')).toBe('127.0.0.1');
      expect(at('-m')).toBe(join(lab.dir, 'profile', 'models', 'bonsai', BONSAI_MODEL.fileName));
      expect(started.args).toEqual(expect.arrayContaining(['-ngl', '99', '-fa', 'on', '-c', '65536', '--jinja']));
      expect(started.envKeys.filter((k) => /_API_KEY$|^BRIEF_/.test(k))).toEqual([]);
    });

    await test.step('the question box names the local model and the answer runs with provider local', async () => {
      await page.evaluate(() => {
        location.hash = '/ask';
      });
      await expect(page.getByTestId('ask-model')).toHaveText('Ternary-Bonsai-2-27B');
      const box = page.getByTestId('ask-question');
      await box.fill('What is on this Mac?');
      await expect(page.getByTestId('ask-send')).toBeEnabled();
      await box.press('Enter');
      await expect.poll(() => chats()).toBe(1);
      const answer = lab.rows<{ id: string }>("SELECT id FROM chat_messages WHERE role='assistant'")[0]!;
      expect(await lab.settled(answer.id)).toBe('complete');
      expect(
        lab.rows<{ provider: string }>('SELECT provider FROM chat_messages WHERE id=?', answer.id)[0]?.provider,
      ).toBe('local');
      expect(lab.model.requests.length).toBeGreaterThanOrEqual(1);
    });

    await test.step("choosing Claude stops Brief's own server", async () => {
      const { pid } = JSON.parse(readFileSync(record, 'utf8')) as { pid: number };
      expect(alive(pid)).toBe(true);
      await page.evaluate(() => window.brief.setLlmSettings({ ask: { backend: 'anthropic' } }));
      await expect.poll(() => alive(pid), { timeout: 15_000 }).toBe(false);
    });
  } finally {
    await lab.cleanup();
    await download.close();
  }
});

test('Windows uses the configured local server without download or start controls and leaves it running', async () => {
  test.skip(process.platform !== 'win32', 'Windows uses a server that the user runs.');
  const lab = await createAskLab();
  lab.model.script(() => text('Answered by the configured local server.'));
  try {
    const page = await lab.launch();
    await lab.selectBackend('llamacpp');
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    const status = page.getByTestId('ai-ask-local-status');
    await expect(status).toHaveAttribute('data-status', 'external');
    await expect(status).toHaveAttribute('data-managed', 'false');
    await expect(page.getByTestId('ai-local-download')).toHaveCount(0);
    await expect(page.getByTestId('ai-local-start')).toHaveCount(0);
    await page.evaluate(() => {
      location.hash = '/ask';
    });
    await page.getByTestId('ask-question').fill('Answer with the local server.');
    await expect(page.getByTestId('ask-send')).toBeEnabled();
    await page.getByTestId('ask-send').click();
    await expect.poll(() => lab.count('SELECT count(*) n FROM chats')).toBe(1);
    const answer = lab.rows<{ id: string }>("SELECT id FROM chat_messages WHERE role='assistant'")[0]!;
    expect(await lab.settled(answer.id)).toBe('complete');
    expect(
      lab.rows<{ provider: string }>('SELECT provider FROM chat_messages WHERE id=?', answer.id)[0]?.provider,
    ).toBe('local');
    await lab.selectBackend('anthropic');
    expect((await fetch(`${lab.model.url}/health`)).ok).toBe(true);
    await lab.selectBackend('llamacpp');
    await page.evaluate(() => {
      location.hash = '/settings/ask';
    });
    await expect(status).toHaveAttribute('data-status', 'external');
    await expect(status).toHaveAttribute('data-managed', 'false');
  } finally {
    await lab.cleanup();
  }
});
