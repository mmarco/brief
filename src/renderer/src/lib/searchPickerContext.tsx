import { createContext, useContext, useState, type ReactNode } from 'react';

interface SearchPickerState {
  open: boolean;
  setOpen(open: boolean): void;
}

const SearchPickerContext = createContext<SearchPickerState>({ open: false, setOpen: () => undefined });

export function SearchPickerProvider({ children }: { children: ReactNode }): JSX.Element {
  const [open, setOpen] = useState(false);
  return <SearchPickerContext.Provider value={{ open, setOpen }}>{children}</SearchPickerContext.Provider>;
}

export function useSearchPickerState(): SearchPickerState {
  return useContext(SearchPickerContext);
}
