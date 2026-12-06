import { afterEach, expect, it, vi } from 'vitest';
import { RetrievalClient } from './retrieval-client';
import type { WorkerHandle } from './utility-client';
class Worker implements WorkerHandle {
  sent: Array<{ id: number; type: string }> = [];
  killed = false;
  message: (msg: unknown) => void = () => {};
  exit: (code: number) => void = () => {};
  on(event: 'message' | 'exit', cb: ((msg: unknown) => void) | ((code: number) => void)): void {
    if (event === 'message') this.message = cb as (msg: unknown) => void;
    else this.exit = cb as (code: number) => void;
  }
  postMessage(msg: unknown): void {
    this.sent.push(msg as { id: number; type: string });
  }
  kill(): boolean {
    this.killed = true;
    this.exit(0);
    return true;
  }
  reply(index: number, value: unknown): void {
    this.message({ id: this.sent[index]!.id, type: 'result', value });
  }
}
afterEach(() => vi.useRealTimers());
it('shares metadata across consumers; deadlines and repeated retries do not kill or backlog Search', async () => {
  vi.useFakeTimers();
  const worker = new Worker();
  const client = new RetrievalClient('/worker', '/owned-db', () => worker);
  const first = client.sourceFacts(),
    second = client.sourceFacts();
  const timed = Promise.all([
    expect(first).rejects.toThrow('source-status-timeout'),
    expect(second).rejects.toThrow('source-status-timeout'),
  ]);
  await vi.advanceTimersByTimeAsync(5000);
  await timed;
  expect(worker.sent).toHaveLength(1);
  expect(worker.killed).toBe(false);
  const retry = client.sourceFacts(),
    query = client.query({ query: 'x', mode: 'lexical' });
  expect(worker.sent).toHaveLength(2);
  worker.reply(1, { hits: [] });
  await expect(query).resolves.toMatchObject({ hits: [] });
  worker.reply(0, {});
  await expect(retry).resolves.toEqual({});
  const later = client.sourceFacts();
  expect(worker.sent).toHaveLength(3);
  worker.reply(2, {});
  await later;
  await client.stop();
});
it('worker exit releases its flight and a subsequent read reforks', async () => {
  const workers: Worker[] = [];
  const client = new RetrievalClient('/worker', '/owned-db', () => {
    const w = new Worker();
    workers.push(w);
    return w;
  });
  const pending = client.whatsappHistory();
  const rejected = expect(pending).rejects.toThrow();
  workers[0]!.exit(1);
  await rejected;
  const recovered = client.whatsappHistory();
  expect(workers).toHaveLength(2);
  workers[1]!.reply(0, {});
  await expect(recovered).resolves.toEqual({});
  await client.stop();
});
it('sends counts as their own cancellable request (add-search-source-filters)', async () => {
  const worker = new Worker();
  const client = new RetrievalClient('/worker', '/owned-db', () => worker);
  const counts = client.counts('budget');
  expect(worker.sent[0]).toMatchObject({ type: 'counts', query: 'budget' });
  worker.reply(0, { counts: { gmail: 2 }, capped: [], indexing: false });
  await expect(counts).resolves.toEqual({ counts: { gmail: 2 }, capped: [], indexing: false });
  const controller = new AbortController();
  const cancelled = client.counts('x', controller.signal);
  controller.abort();
  await expect(cancelled).rejects.toThrow('retrieval-cancelled');
  expect(worker.sent.at(-1)).toMatchObject({ type: 'cancel', requestId: worker.sent[1]!.id });
  await client.stop();
});
it('keeps the worker on the current embedding runtime: posted to a live worker, in the env of a new one', async () => {
  const envs: (Record<string, string> | undefined)[] = [];
  const workers: Worker[] = [];
  const client = new RetrievalClient('/worker', '/owned-db', (_path, options) => {
    envs.push(options.env);
    const w = new Worker();
    workers.push(w);
    return w;
  });
  client.setEmbeddingOrigin('http://127.0.0.1:50001');
  expect(workers).toHaveLength(0);
  const status = client.status();
  expect(envs[0]?.BRIEF_EMBEDDING_ORIGIN).toBe('http://127.0.0.1:50001');
  workers[0]!.reply(0, {});
  await status;
  client.setEmbeddingOrigin(null);
  expect(workers[0]!.sent.at(-1)).toEqual({ id: 0, type: 'embedding-origin', origin: null });
  workers[0]!.exit(1);
  const again = client.status();
  expect(envs[1]).not.toHaveProperty('BRIEF_EMBEDDING_ORIGIN');
  workers[1]!.reply(0, {});
  await again;
  await client.stop();
});
