import { DEFAULT_EMBEDDING_MODEL, type EmbeddingModelId, type EmbeddingSnapshot } from '../shared/web/embeddingModels';
import type { VerifiedEmbeddingModel } from './localEmbedding';

export interface EmbeddingSelection {
  readonly selected: EmbeddingModelId;
  readonly active: EmbeddingModelId | null;
  readonly pending: EmbeddingModelId | null;
  readonly enabled: boolean;
  /** A pre-v10 profile had the retired Qwen3-Embedding 8B selected: Settings says so until Nomic is enabled. */
  readonly qwenRetired?: boolean;
}
export interface EmbeddingAcquirer {
  useInstalled(id: EmbeddingModelId, signal?: AbortSignal): Promise<VerifiedEmbeddingModel>;
  downloadAndUse(
    id: EmbeddingModelId,
    onProgress: (value: { status: string; completed: number; total: number }) => void,
    signal?: AbortSignal,
  ): Promise<VerifiedEmbeddingModel>;
}
export interface SelectionStore {
  read(): EmbeddingSelection;
  write(value: EmbeddingSelection): void;
}
/** Main-process state owner. A synchronous activation transaction is the linearization point. */
export class SourceEmbeddingController {
  private state: EmbeddingSnapshot;
  private operation: AbortController | null = null;
  constructor(
    private readonly acquirer: EmbeddingAcquirer,
    private readonly store: SelectionStore,
    private readonly activate: (id: EmbeddingModelId | null) => void,
    private readonly notify: (state: EmbeddingSnapshot) => void = () => {},
  ) {
    const { qwenRetired, ...saved } = store.read();
    this.state = {
      ...saved,
      sequence: 0,
      phase: saved.pending || (saved.enabled && saved.active) ? 'interrupted' : 'off',
      progress: null,
      error: saved.pending ? 'model-download-interrupted' : qwenRetired && !saved.enabled ? 'qwen-retired' : null,
    };
  }
  snapshot(): EmbeddingSnapshot {
    return this.state;
  }
  private emit(patch: Partial<EmbeddingSnapshot>): EmbeddingSnapshot {
    this.state = { ...this.state, ...patch, sequence: this.state.sequence + 1 };
    this.notify(this.state);
    return this.state;
  }
  private save(): void {
    this.store.write({
      selected: this.state.selected,
      active: this.state.active,
      pending: this.state.pending,
      enabled: this.state.enabled,
    });
  }
  private stopOperation(): void {
    this.operation?.abort(new Error('selection changed'));
    this.operation = null;
  }
  select(id: EmbeddingModelId): EmbeddingSnapshot {
    this.stopOperation();
    this.emit({ selected: id, pending: null, phase: this.state.active ? 'ready' : 'off', progress: null, error: null });
    this.save();
    return this.state;
  }
  cancel(): EmbeddingSnapshot {
    this.stopOperation();
    this.emit({ pending: null, phase: this.state.active ? 'ready' : 'off', progress: null, error: null });
    this.save();
    return this.state;
  }
  disable(): EmbeddingSnapshot {
    this.stopOperation();
    this.activate(null);
    this.emit({ active: null, pending: null, enabled: false, phase: 'off', progress: null, error: null });
    this.save();
    return this.state;
  }
  async boot(): Promise<EmbeddingSnapshot> {
    if (!this.state.enabled || !this.state.active) return this.state;
    const active = this.state.active;
    try {
      await this.acquirer.useInstalled(active);
      if (this.state.active !== active || !this.state.enabled) return this.state;
      this.activate(active);
      return this.emit({
        phase: this.state.pending ? 'interrupted' : 'indexing',
        error: this.state.pending ? 'model-download-interrupted' : null,
      });
    } catch {
      if (this.state.active === active) return this.emit({ phase: 'unavailable', error: 'active-model-unavailable' });
      return this.state;
    }
  }
  /**
   * The search model's runtime went away after it started (Brief's own child
   * crashed). Semantic work has already stopped; say so instead of "ready",
   * and let Retry (useInstalled) start it again. The selection is kept.
   */
  runtimeLost(): EmbeddingSnapshot {
    if (!this.state.enabled || !this.state.active || this.operation) return this.state;
    if (this.state.phase !== 'ready' && this.state.phase !== 'indexing') return this.state;
    return this.emit({ phase: 'unavailable', progress: null, error: 'runtime-start-failed' });
  }
  useInstalled(): Promise<EmbeddingSnapshot> {
    return this.run(false);
  }
  downloadAndUse(): Promise<EmbeddingSnapshot> {
    return this.run(true);
  }
  private async run(download: boolean): Promise<EmbeddingSnapshot> {
    this.stopOperation();
    const operation = new AbortController();
    this.operation = operation;
    const id = this.state.selected;
    const sequence = this.emit({
      pending: id,
      phase: download ? 'downloading' : 'verifying',
      progress: null,
      error: null,
    }).sequence;
    this.save();
    try {
      if (download)
        await this.acquirer.downloadAndUse(
          id,
          (progress) => {
            if (this.operation === operation && this.state.sequence >= sequence && this.state.selected === id)
              this.emit({ phase: 'downloading', progress });
          },
          operation.signal,
        );
      else await this.acquirer.useInstalled(id, operation.signal);
      if (this.operation !== operation || this.state.selected !== id) return this.state;
      this.emit({ phase: 'verifying', progress: null });
      // No await between the fence and activation: cancelled work cannot activate late.
      this.activate(id);
      this.operation = null;
      this.emit({ active: id, pending: null, enabled: true, phase: 'indexing', progress: null, error: null });
      this.save();
      return this.state;
    } catch (error) {
      if (this.operation !== operation) return this.state;
      this.operation = null;
      const code = error instanceof Error ? error.message : 'local-model-unavailable';
      this.emit({ pending: null, phase: this.state.active ? 'ready' : 'unavailable', progress: null, error: code });
      this.save();
      return this.state;
    }
  }
}
export function defaultEmbeddingSelection(): EmbeddingSelection {
  return { selected: DEFAULT_EMBEDDING_MODEL, active: null, pending: null, enabled: false };
}
