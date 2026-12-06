import { rendererRevealLabel } from './platform';
import { brief } from './brief.js';
import { useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ContentMediaManifest } from '../../../shared/web/contentMedia';
import { useConnectorStatusChanged } from './useConnectorStatusChanged';
import { useSourceDataChanged } from './useSourceDataChanged';
import { RetainedRecordScope } from './retainedRecordScope';

/** Detail-only lifecycle. It requests local display authority, never a source download. */
export function useContentMedia(
  recordId: string,
  accountId: string,
  fileState: string,
): { manifest: ContentMediaManifest | null; loading: boolean; error: boolean } {
  const selected = useRef(recordId);
  selected.current = recordId;
  // Only the Content page's detail (the retained-record detail owner) may show a retained record's held copies.
  const retained = useRef(false);
  retained.current = useContext(RetainedRecordScope);
  const alive = useRef(false),
    generation = useRef(0),
    ticket = useRef(0);
  const held = useRef<ContentMediaManifest | null>(null);
  const pending = useRef<{ id: string; epoch: number; requestId: string; again: boolean } | null>(null);
  const [state, setState] = useState({
    recordId,
    manifest: null as ContentMediaManifest | null,
    loading: true,
    error: false,
  });
  const release = useCallback((manifest: ContentMediaManifest | null): void => {
    if (manifest)
      void brief()
        .releaseContentMedia(manifest.grantId)
        .catch(() => undefined);
  }, []);
  const read = useCallback(async (): Promise<void> => {
    const id = selected.current,
      epoch = generation.current;
    if (pending.current?.id === id && pending.current.epoch === epoch) {
      pending.current.again = true;
      return;
    }
    const request = ++ticket.current;
    const requestId = Array.from(window.crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    const preparation = { id, epoch, requestId, again: false };
    pending.current = preparation;
    try {
      const manifest = await brief().contentMedia(
        id,
        held.current?.recordId === id ? held.current.grantId : undefined,
        requestId,
        retained.current ? 'retained-detail' : undefined,
      );
      if (!alive.current || id !== selected.current || epoch !== generation.current || request !== ticket.current) {
        if (manifest?.grantId !== held.current?.grantId) release(manifest);
        return;
      }
      const previous = held.current;
      held.current = manifest;
      if (previous?.grantId !== manifest?.grantId) release(previous);
      setState({
        recordId: id,
        manifest: previous?.grantId === manifest?.grantId ? previous : manifest,
        loading: false,
        error: false,
      });
    } catch {
      if (alive.current && id === selected.current && epoch === generation.current && request === ticket.current) {
        release(held.current);
        held.current = null;
        setState({ recordId: id, manifest: null, loading: false, error: true });
      }
    } finally {
      if (pending.current === preparation) {
        pending.current = null;
        if (preparation.again && alive.current && id === selected.current && epoch === generation.current) void read();
      }
    }
  }, [release]);
  useEffect(() => {
    alive.current = true;
    ++generation.current;
    setState({ recordId, manifest: null, loading: true, error: false });
    return () => {
      alive.current = false;
      ++generation.current;
      ++ticket.current;
      if (pending.current) {
        void brief()
          .releaseContentMedia(pending.current.requestId)
          .catch(() => undefined);
        pending.current = null;
      }
      release(held.current);
      held.current = null;
    };
  }, [recordId, release]);
  useEffect(() => {
    void read();
  }, [recordId, fileState, read]);
  useConnectorStatusChanged(
    useCallback(() => {
      void read();
    }, [read]),
  );
  useSourceDataChanged(
    useCallback(
      (change) => {
        if (change.accountId === accountId) void read();
      },
      [accountId, read],
    ),
  );
  return state.recordId === recordId ? state : { manifest: null, loading: true, error: false };
}

/** A selected representation holds one cancellable lease; adjacent slides do no work. */
export function useMediaPreparation(
  grantId: string,
  descriptor: import('../../../shared/web/contentMedia').ContentMediaDescriptor | undefined,
  page: number,
  normalize: boolean,
): { descriptor: import('../../../shared/web/contentMedia').ContentMediaDescriptor | undefined; loading: boolean } {
  const id = descriptor?.id;
  const needed = !!descriptor && (descriptor.preview === 'unprepared' || page > 0 || normalize);
  const key = grantId + ':' + id + ':' + page + ':' + normalize;
  // Returning to the same file creates a new activation: its prior lease was released.
  const selection = useMemo(() => ({ key }), [key, needed]);
  const [result, setResult] = useState<{
    selection: typeof selection | null;
    descriptor: import('../../../shared/web/contentMedia').ContentMediaDescriptor | null;
  }>({ selection: null, descriptor: null });
  useEffect(() => {
    if (!needed || !id) return;
    let current = true;
    const requestId = Array.from(window.crypto.getRandomValues(new Uint8Array(32)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    void brief()
      .prepareContentMedia({ grantId, fileId: id, requestId, page, normalize })
      .then((value) => {
        if (current) setResult({ selection, descriptor: value });
        else
          void brief()
            .releaseContentMedia(requestId)
            .catch(() => undefined);
      })
      .catch(() => {
        if (current)
          setResult({
            selection,
            descriptor: descriptor
              ? {
                  ...descriptor,
                  url: null,
                  preview: 'failed',
                  message: `Local preview unavailable. Use ${rendererRevealLabel()} below.`,
                }
              : null,
          });
      });
    return () => {
      current = false;
      void brief()
        .releaseContentMedia(requestId)
        .catch(() => undefined);
    };
  }, [grantId, id, page, normalize, needed, selection]);
  return needed
    ? {
        descriptor:
          result.selection === selection
            ? (result.descriptor ?? descriptor)
            : descriptor
              ? { ...descriptor, url: null, preview: 'preparing' }
              : undefined,
        loading: result.selection !== selection,
      }
    : { descriptor, loading: false };
}
