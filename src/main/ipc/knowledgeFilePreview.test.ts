import { EventEmitter } from 'node:events';
import type { IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { KnowledgePdfState } from '../../shared/web/knowledge';
import { createKnowledgeFilePreview } from './knowledgeFilePreview';

const key = { kind: 'added', id: 'e5708922-969d-42e7-8123-e8b7b1a5395a' } as const;
const bounds = { x: 25, y: 60, width: 610, height: 580 };
const lease = '0bfebc09-a0a1-493f-9303-af17831e8f99';
const nativeLease = '2f9de4fe-0c9a-4c44-b0a9-64a8d6f5e31c';

function event(id: number): IpcMainInvokeEvent {
  return { sender: Object.assign(new EventEmitter(), { id, isDestroyed: () => false }) } as never;
}

describe('Knowledge file preview ownership', () => {
  it('ends a failed preview and releases its selected file exactly once', async () => {
    const sender = event(1);
    const release = vi.fn();
    const send = vi.fn();
    let changed: ((state: KnowledgePdfState) => void) | undefined;
    let signal: AbortSignal | undefined;
    const broker = createKnowledgeFilePreview(
      async (_event, _key, ownerSignal) => {
        signal = ownerSignal;
        return {
          document: { id: key.id, filename: 'example.pdf', signal: ownerSignal, open: async () => null },
          current: () => true,
          release,
        };
      },
      {
        open: async (_event, _document, _bounds, _position, onChange) => {
          changed = onChange;
          return nativeLease;
        },
        close: vi.fn(() => null),
        update: vi.fn(),
        send,
      },
    );
    await broker.open(sender, key, bounds, null, lease);
    changed?.({ phase: 'unavailable', position: null });
    expect(send).toHaveBeenCalledWith(sender, { leaseId: lease, phase: 'unavailable', position: null });
    expect(signal?.aborted).toBe(true);
    expect(broker.close(sender, lease)).toBeNull();
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('takes layout and close requests only from the window that owns the lease', async () => {
    const sender = event(1);
    const update = vi.fn();
    const position = { page: 2, scale: 'page-width', offset: 0.5 } as const;
    const broker = createKnowledgeFilePreview(
      async (_event, _key, signal) => ({
        document: { id: key.id, filename: 'example.pdf', signal, open: async () => null },
        current: () => true,
        release: vi.fn(),
      }),
      { open: async () => nativeLease, update, close: () => position, send: vi.fn() },
    );
    await broker.open(sender, key, bounds, null, lease);
    broker.update(event(2), lease, bounds);
    expect(broker.close(event(2), lease)).toBeNull();
    expect(update).not.toHaveBeenCalled();
    broker.update(sender, lease, null);
    expect(update).toHaveBeenCalledWith(sender, nativeLease, null);
    expect(broker.close(sender, lease)).toEqual(position);
  });

  it('cancels an opening view when the pane closes before receiving the open result', async () => {
    const sender = event(1);
    const release = vi.fn();
    const close = vi.fn(() => null);
    const send = vi.fn();
    let signal: AbortSignal | undefined;
    let finish: (lease: string) => void = () => undefined;
    const pending = new Promise<string>((resolve) => (finish = resolve));
    const broker = createKnowledgeFilePreview(
      async (_event, _key, ownerSignal) => ({
        document: { id: key.id, filename: 'example.pdf', signal: ownerSignal, open: async () => null },
        current: () => true,
        release,
      }),
      {
        open: async (_event, document, _bounds, _position, changed) => {
          signal = document.signal;
          changed({ phase: 'loading', position: null });
          return pending;
        },
        close,
        update: vi.fn(),
        send,
      },
    );
    const opening = broker.open(sender, key, bounds, null, lease);
    const failure = expect(opening).rejects.toThrow('knowledge-preview-unavailable');
    await Promise.resolve();
    expect(signal?.aborted).toBe(false);
    broker.close(sender, lease);
    expect(signal?.aborted).toBe(true);
    expect(release).toHaveBeenCalledTimes(1);
    finish(nativeLease);
    await failure;
    expect(close).toHaveBeenCalledWith(sender, nativeLease);
    expect(send).not.toHaveBeenCalled();
  });
});
