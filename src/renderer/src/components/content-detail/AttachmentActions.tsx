import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';

type Actions = ReadonlyMap<string, () => void>;
interface Owner {
  register: (actions: Actions) => () => void;
  canOpenPdf: (id: string) => boolean;
  activate: (id: string, fallback?: () => void) => void;
}
const AttachmentActions = createContext<Owner | null>(null);
const EMPTY: Actions = new Map();

/** Source metadata is only a presentation hint; main still verifies the file and grant. */
export function isPdfAttachment(filename: string | null | undefined, mimeType: string | null | undefined): boolean {
  return mimeType?.split(';', 1)[0]?.trim().toLowerCase() === 'application/pdf' || /\.pdf$/i.test(filename ?? '');
}

/** A PDF filename never silently becomes Reveal while its verified viewer owner is absent. */
export function attachmentFilenameAction(
  owner: Owner | null,
  id: string,
  filename: string | null | undefined,
  mimeType: string | null | undefined,
  state: string,
  ready: boolean,
  reveal: () => void,
): { disabled: boolean; unavailableReason: string; onActivate: () => void } {
  const pdf = isPdfAttachment(filename, mimeType);
  return {
    disabled: !ready || (pdf && !owner?.canOpenPdf(id)),
    unavailableReason: !ready
      ? `File is ${state}. Use the available file actions below.`
      : pdf
        ? 'PDF preview is preparing or unavailable here. Open the full record to view it; Reveal remains available below.'
        : `File is ${state}. Use the available file actions below.`,
    onActivate: pdf ? () => owner?.activate(id) : reveal,
  };
}

/** A record-scoped bridge to the already mounted media owner; it acquires nothing. */
export function AttachmentActionProvider({ children }: { children: ReactNode }): JSX.Element {
  const current = useRef<Actions>(EMPTY);
  const [registered, setRegistered] = useState<Actions>(EMPTY);
  const register = useCallback((actions: Actions) => {
    current.current = actions;
    setRegistered(actions);
    return () => {
      if (current.current === actions) {
        current.current = EMPTY;
        setRegistered(EMPTY);
      }
    };
  }, []);
  const activate = useCallback((id: string, fallback?: () => void) => {
    const action = current.current.get(id);
    if (action) action();
    else fallback?.();
  }, []);
  return (
    <AttachmentActions.Provider value={{ register, canOpenPdf: (id) => registered.has(id), activate }}>
      {children}
    </AttachmentActions.Provider>
  );
}

export function useAttachmentActions(): Owner | null {
  return useContext(AttachmentActions);
}
