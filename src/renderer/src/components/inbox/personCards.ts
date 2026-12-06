/**
 * The intro cards' Contact reads (brief().getContact, the reader
 * worker). Each Contact is read once, on the first hover or focus of its
 * avatar, and kept for the page; a new list page starts a new cache, so a
 * merge or split shows on the next page load.
 */
import { brief } from '../../lib/brief.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ContactDetail } from '../../../../shared/web/types';

export interface PersonCards {
  read(id: string): Promise<ContactDetail | null>;
}

/** One cache per list page: pass a new one when the page's rows change. */
export function usePersonCards(page: unknown): PersonCards {
  return useMemo(() => {
    const reads = new Map<string, Promise<ContactDetail | null>>();
    return {
      read(id: string) {
        let read = reads.get(id);
        if (!read) {
          // A failed read shows the card without its facts and tries again next time.
          read = brief()
            .getContact(id)
            .catch(() => {
              reads.delete(id);
              return null;
            });
          reads.set(id, read);
        }
        return read;
      },
    };
  }, [page]);
}

/** A card's Contact: 'loading' while the read runs, null when there is none or it failed. */
export function usePersonCard(
  cards: PersonCards,
  id: string | null,
): { detail: ContactDetail | null | 'loading'; load(): void } {
  const [detail, setDetail] = useState<ContactDetail | null | 'loading'>(null);
  const [wanted, setWanted] = useState(false);
  useEffect(() => {
    if (!wanted || !id) return;
    let live = true;
    setDetail('loading');
    void cards.read(id).then((found) => {
      if (live) setDetail(found);
    });
    return () => {
      live = false;
    };
  }, [wanted, id, cards]);
  const load = useCallback(() => setWanted(true), []);
  return { detail, load };
}
