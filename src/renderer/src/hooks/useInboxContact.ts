/**
 * The Contact the Inbox People filter names (harmonize-inbox-view-controls D5): its name for the trigger and the list
 * head, and whether it is gone. A deleted Contact answers nothing; a merged one answers the Contact it merged into,
 * which is not the chosen one. Both are gone (inbox-filters "Contact deleted while chosen"). It is read again on every
 * Contacts change. A failed read keeps the filter and leaves the name unknown.
 */
import { useCallback, useEffect, useState } from 'react';
import { brief } from '../lib/brief.js';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';

export function useInboxContact(contactId: string | undefined): { name: string | null; gone: boolean } {
  const [state, setState] = useState<{ id: string; name: string | null; gone: boolean } | null>(null);
  const [revision, setRevision] = useState(0);
  // Without a Contact nothing is kept, so choosing one again (the same id, recreated) never starts out gone.
  if (!contactId && state) setState(null);
  useSourceDataChanged(
    useCallback((change) => {
      if (change.accountId === 'contacts') setRevision((value) => value + 1);
    }, []),
  );
  useEffect(() => {
    if (!contactId) return;
    let live = true;
    void brief()
      .getContact(contactId)
      .then(
        (detail) => {
          if (live)
            setState({
              id: contactId,
              name: detail?.id === contactId ? detail.displayName : null,
              gone: detail?.id !== contactId,
            });
        },
        () => undefined,
      );
    return () => {
      live = false;
    };
  }, [contactId, revision]);
  const current = contactId && state?.id === contactId ? state : null;
  return { name: current?.name ?? null, gone: current?.gone ?? false };
}
