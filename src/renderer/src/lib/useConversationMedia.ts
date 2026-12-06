/**
 * Thumbnails for the conversation rows in view (D106). Rows with local images
 * are leased as they come into view, 20 rows at most held or asked for at any
 * time; each image is prepared as a small still; a row that leaves the view
 * releases its grant and its stills, and another Contact, filter or decision
 * (`scope`) or leaving the page releases everything. Nothing here fetches,
 * downloads or plays media.
 */
import { brief } from './brief.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ContentMediaDescriptor } from '../../../shared/web/contentMedia.js';

export interface Thumbnail {
  id: string;
  filename: string;
  state: string;
  url: string | null;
  preview: ContentMediaDescriptor['preview'];
}
interface Held {
  grantId: string;
  tokens: string[];
}
/** The most rows holding (or asking for) a thumbnail grant at once, as main's lease allows. */
const LEASE_LIMIT = 20;
const token = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, '0')).join('');

export function useConversationMedia(scope: string): {
  thumbnails: ReadonlyMap<string, Thumbnail[]>;
  inView(recordIds: readonly string[]): void;
} {
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, Thumbnail[]>>(new Map());
  const held = useRef(new Map<string, Held>());
  const pending = useRef(new Set<string>());
  /** Rows in view whose lease came back without a grant; asked again only after they leave and return. */
  const empty = useRef(new Set<string>());
  const visible = useRef(new Set<string>());
  const mounted = useRef(true);

  const release = useCallback((recordId: string) => {
    const lease = held.current.get(recordId);
    if (!lease) return;
    held.current.delete(recordId);
    for (const t of lease.tokens) void brief().releaseContentMedia(t);
    void brief().releaseContentMedia(lease.grantId);
    setThumbnails((map) => {
      const next = new Map(map);
      next.delete(recordId);
      return next;
    });
  }, []);

  const put = (recordId: string, image: Thumbnail) =>
    setThumbnails((map) => {
      const next = new Map(map),
        list = [...(next.get(recordId) ?? [])],
        at = list.findIndex((i) => i.id === image.id);
      if (at >= 0) list[at] = image;
      else list.push(image);
      next.set(recordId, list);
      return next;
    });

  const lease = useCallback(async (recordIds: string[]) => {
    for (const id of recordIds) pending.current.add(id);
    try {
      const manifests = await brief().contactMediaPreviews(recordIds);
      const answered = new Set(manifests.map((m) => m.recordId));
      for (const id of recordIds) if (!answered.has(id)) empty.current.add(id);
      for (const manifest of manifests) {
        const recordId = manifest.recordId;
        if (!mounted.current || !visible.current.has(recordId) || held.current.has(recordId)) {
          void brief().releaseContentMedia(manifest.grantId);
          continue;
        }
        const lease: Held = { grantId: manifest.grantId, tokens: [] };
        held.current.set(recordId, lease);
        for (const image of manifest.attachments) {
          const shown: Thumbnail = {
            id: image.id,
            filename: image.filename,
            state: image.state,
            url: null,
            preview: image.preview,
          };
          put(recordId, shown);
          if (image.preview !== 'unprepared') continue;
          const requestId = token();
          lease.tokens.push(requestId);
          void brief()
            .prepareContentMedia({ grantId: manifest.grantId, fileId: image.id, requestId, page: 0, normalize: false })
            .then(
              (still) => {
                if (held.current.get(recordId) !== lease) return;
                put(recordId, { ...shown, url: still?.url ?? null, preview: still?.preview ?? 'failed' });
              },
              () => {
                if (held.current.get(recordId) === lease) put(recordId, { ...shown, preview: 'failed' });
              },
            );
        }
      }
    } catch {
      for (const id of recordIds) if (visible.current.has(id)) empty.current.add(id);
    } finally {
      for (const id of recordIds) pending.current.delete(id);
      // Slots that came back unused go to rows in view still waiting for one.
      if (mounted.current) fill.current();
    }
  }, []);

  /** Leases rows in view that have none, while fewer than LEASE_LIMIT are held or asked for. */
  const fill = useRef(() => undefined as void);
  fill.current = () => {
    const room = LEASE_LIMIT - held.current.size - pending.current.size;
    const wanted = [...visible.current].filter(
      (id) => !held.current.has(id) && !pending.current.has(id) && !empty.current.has(id),
    );
    if (room > 0 && wanted.length) void lease(wanted.slice(0, room));
  };

  const inView = useCallback(
    (recordIds: readonly string[]) => {
      visible.current = new Set(recordIds);
      for (const id of [...empty.current]) if (!visible.current.has(id)) empty.current.delete(id);
      for (const id of [...held.current.keys()]) if (!visible.current.has(id)) release(id);
      fill.current();
    },
    [release],
  );

  // Another Contact, filter or decision: nothing of the last conversation stays held.
  useEffect(() => {
    mounted.current = true;
    const leases = held.current;
    return () => {
      visible.current = new Set();
      empty.current.clear();
      for (const id of [...leases.keys()]) release(id);
    };
  }, [scope, release]);
  // Set again on every mount: StrictMode unmounts and remounts once in development.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  return { thumbnails, inView };
}
