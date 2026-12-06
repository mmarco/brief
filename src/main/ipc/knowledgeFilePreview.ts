import type { IpcMainInvokeEvent } from 'electron';
import type {
  KnowledgeFileKey,
  KnowledgePdfBounds,
  KnowledgePdfEvent,
  KnowledgePdfPosition,
  KnowledgePdfState,
} from '../../shared/web/knowledge';
import type { PdfDocument } from '../media/contentMedia';

export interface PreparedKnowledgePdf {
  document: PdfDocument;
  current(): boolean;
  release(): void;
}

export interface KnowledgePdfPresenter {
  open(
    event: IpcMainInvokeEvent,
    document: PdfDocument,
    bounds: KnowledgePdfBounds | null,
    position: KnowledgePdfPosition | null,
    onChange: (state: KnowledgePdfState) => void,
  ): Promise<string>;
  update(event: IpcMainInvokeEvent, leaseId: string, bounds: KnowledgePdfBounds | null): void;
  close(event: IpcMainInvokeEvent, leaseId: string): KnowledgePdfPosition | null;
  send(event: IpcMainInvokeEvent, state: KnowledgePdfEvent): void;
}

interface Preview {
  leaseId: string;
  nativeLease: string | null;
  bounds: KnowledgePdfBounds | null;
  stop(): void;
}

/** One selected PDF per trusted Brief window. The isolated viewer owns its native surface. */
export function createKnowledgeFilePreview(
  prepare: (event: IpcMainInvokeEvent, key: KnowledgeFileKey, signal: AbortSignal) => Promise<PreparedKnowledgePdf>,
  presenter?: KnowledgePdfPresenter,
) {
  const previews = new Map<number, Preview>();
  return {
    async open(
      event: IpcMainInvokeEvent,
      key: KnowledgeFileKey,
      bounds: KnowledgePdfBounds,
      position: KnowledgePdfPosition | null,
      leaseId: string,
    ): Promise<string> {
      if (!presenter) throw new Error('knowledge-preview-unavailable');
      const sender = event.sender;
      const owner = sender.id;
      const previous = previews.get(owner);
      if (previous?.leaseId === leaseId) throw new Error('knowledge-preview-unavailable');
      previous?.stop();
      const controller = new AbortController();
      let prepared: PreparedKnowledgePdf | undefined;
      let released = false;
      let timer: ReturnType<typeof setInterval> | undefined;
      let state: KnowledgePdfState | undefined;
      function release(): void {
        if (!prepared || released) return;
        released = true;
        prepared.document.signal.removeEventListener('abort', invalidated);
        prepared.release();
      }
      const preview: Preview = {
        leaseId,
        nativeLease: null,
        bounds,
        stop() {
          if (controller.signal.aborted) return;
          previews.delete(owner);
          controller.abort();
          if (timer !== undefined) clearInterval(timer);
          sender.removeListener('destroyed', preview.stop);
          sender.removeListener('did-start-navigation', onNavigate);
          release();
        },
      };
      function onNavigate(_event: Electron.Event, _url: string, inPlace: boolean, mainFrame: boolean): void {
        if (!inPlace && mainFrame) preview.stop();
      }
      function changed(eventState: KnowledgePdfState): void {
        state = eventState;
        if (!preview.nativeLease || controller.signal.aborted) return;
        if (!sender.isDestroyed()) presenter?.send(event, { ...eventState, leaseId: preview.leaseId });
        if (eventState.phase === 'unavailable') preview.stop();
      }
      function invalidated(): void {
        changed({ phase: 'unavailable', position: null });
        preview.stop();
      }
      previews.set(owner, preview);
      sender.once('destroyed', preview.stop);
      sender.on('did-start-navigation', onNavigate);
      try {
        prepared = await prepare(event, key, controller.signal);
        if (!prepared.current() || controller.signal.aborted || prepared.document.signal.aborted)
          throw new Error('knowledge-preview-unavailable');
        if (prepared.document.signal !== controller.signal)
          prepared.document.signal.addEventListener('abort', invalidated, { once: true });
        timer = setInterval(() => {
          if (!prepared?.current()) invalidated();
        }, 500);
        timer.unref();
        const candidate = prepared.document;
        const startBounds = preview.bounds;
        const nativeLease = await presenter.open(
          event,
          {
            ...candidate,
            signal: controller.signal,
            open: async () => {
              if (!prepared?.current() || controller.signal.aborted) return null;
              const file = await candidate.open();
              if (file && (!prepared?.current() || controller.signal.aborted)) {
                await file.file.close();
                return null;
              }
              return file ? { ...file, signal: controller.signal } : null;
            },
          },
          startBounds,
          position,
          changed,
        );
        if (!prepared.current() || controller.signal.aborted) {
          presenter.close(event, nativeLease);
          throw new Error('knowledge-preview-unavailable');
        }
        preview.nativeLease = nativeLease;
        if (preview.bounds !== startBounds) presenter.update(event, nativeLease, preview.bounds);
        if (state) changed(state);
        return leaseId;
      } catch (error) {
        if (controller.signal.aborted) release();
        else preview.stop();
        throw error;
      }
    },
    update(event: IpcMainInvokeEvent, leaseId: string, bounds: KnowledgePdfBounds | null): void {
      const preview = previews.get(event.sender.id);
      if (preview?.leaseId !== leaseId) return;
      preview.bounds = bounds;
      if (preview.nativeLease) presenter?.update(event, preview.nativeLease, bounds);
    },
    close(event: IpcMainInvokeEvent, leaseId: string): KnowledgePdfPosition | null {
      const preview = previews.get(event.sender.id);
      if (preview?.leaseId !== leaseId) return null;
      const position = preview.nativeLease ? (presenter?.close(event, preview.nativeLease) ?? null) : null;
      preview.stop();
      return position;
    },
  };
}
