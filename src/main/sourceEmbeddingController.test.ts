import { describe, expect, it } from 'vitest';
import { EMBEDDING_MODELS, type EmbeddingModelId } from '../shared/web/embeddingModels';
import type { VerifiedEmbeddingModel } from './localEmbedding';
import {
  SourceEmbeddingController,
  defaultEmbeddingSelection,
  type EmbeddingSelection,
} from './sourceEmbeddingController';
const n = 'nomic-embed-text-v1.5';
function verified(id: EmbeddingModelId): VerifiedEmbeddingModel {
  return {
    id,
    digest: EMBEDDING_MODELS[id].manifestSha256,
    dimensions: EMBEDDING_MODELS[id].dimensions,
    contextLength: 2048,
    runtimeVersion: '0.23.2',
  };
}
function fixture(initial: EmbeddingSelection = defaultEmbeddingSelection()) {
  let saved = initial;
  const activated: (EmbeddingModelId | null)[] = [];
  const pending = new Map<EmbeddingModelId, Array<(value: VerifiedEmbeddingModel) => void>>();
  let downloads = 0;
  const acquirer = {
    useInstalled: async (id: EmbeddingModelId) => verified(id),
    downloadAndUse: (id: EmbeddingModelId) => {
      downloads++;
      return new Promise<VerifiedEmbeddingModel>((resolve) => pending.set(id, [...(pending.get(id) ?? []), resolve]));
    },
  };
  const controller = new SourceEmbeddingController(
    acquirer,
    {
      read: () => saved,
      write: (v) => {
        saved = v;
      },
    },
    (id) => activated.push(id),
  );
  return {
    controller,
    pending,
    activated,
    get saved() {
      return saved;
    },
    get downloads() {
      return downloads;
    },
  };
}
describe('source embedding selection', () => {
  it('defaults to Nomic and performs no boot download', async () => {
    const f = fixture();
    expect(f.controller.snapshot()).toMatchObject({ selected: n, active: null, enabled: false, phase: 'off' });
    await f.controller.boot();
    expect(f.downloads).toBe(0);
  });
  it('fences a cancelled download so only the current operation activates', async () => {
    const f = fixture();
    const first = f.controller.downloadAndUse();
    f.controller.cancel();
    const second = f.controller.downloadAndUse();
    f.pending.get(n)![0]!(verified(n));
    await first;
    expect(f.activated).toEqual([]);
    f.pending.get(n)![1]!(verified(n));
    await second;
    expect(f.activated).toEqual([n]);
    expect(f.saved).toEqual({ selected: n, active: n, pending: null, enabled: true });
  });
  it('says a retired Qwen selection is no longer supported until Nomic is enabled', () => {
    const f = fixture({ selected: n, active: null, pending: null, enabled: false, qwenRetired: true });
    expect(f.controller.snapshot()).toMatchObject({ phase: 'off', error: 'qwen-retired', active: null });
    expect(f.downloads).toBe(0);
  });
  it('reconciles an interrupted launch without reacquisition', async () => {
    const f = fixture({ selected: n, active: n, pending: null, enabled: true });
    expect(f.controller.snapshot().phase).toBe('interrupted');
    await f.controller.boot();
    expect(f.controller.snapshot().phase).toBe('indexing');
    expect(f.activated).toEqual([n]);
    expect(f.downloads).toBe(0);
  });
  it('disables, fences and never deletes shared model storage', () => {
    const f = fixture({ selected: n, active: n, pending: null, enabled: true });
    f.controller.disable();
    expect(f.activated).toEqual([null]);
    expect(f.saved).toEqual({ selected: n, active: null, pending: null, enabled: false });
  });
  it('persists an unfinished action and does not restart its download on boot', async () => {
    const f = fixture();
    const pending = f.controller.downloadAndUse();
    expect(f.saved).toEqual({ selected: n, active: null, pending: n, enabled: false });
    const afterCrash = fixture(f.saved);
    await afterCrash.controller.boot();
    expect(afterCrash.controller.snapshot()).toMatchObject({
      phase: 'interrupted',
      pending: n,
      error: 'model-download-interrupted',
    });
    expect(afterCrash.downloads).toBe(0);
    f.controller.cancel();
    f.pending.get(n)![0]!(verified(n));
    await pending;
  });
  it('shows a lost runtime as unavailable with Retry, keeping the selection (self-contained-mac-install 4.2)', async () => {
    const f = fixture({ selected: n, active: n, pending: null, enabled: true });
    await f.controller.boot();
    expect(f.controller.snapshot().phase).toBe('indexing');
    f.controller.runtimeLost();
    expect(f.controller.snapshot()).toMatchObject({
      phase: 'unavailable',
      error: 'runtime-start-failed',
      active: n,
      enabled: true,
    });
    expect(f.saved).toEqual({ selected: n, active: n, pending: null, enabled: true });
  });
  it('ignores a lost runtime while the engine is off', () => {
    const f = fixture();
    const before = f.controller.snapshot();
    expect(f.controller.runtimeLost()).toBe(before);
  });
});
