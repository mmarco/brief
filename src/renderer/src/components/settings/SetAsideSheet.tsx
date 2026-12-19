/**
 * The set-aside list of 1 app of 1 account (clarify-source-connection-settings D7, docs/DESIGN.md "App row: what
 * Brief holds"). The app row's action "Show the 2" opens a Sheet with 1 line for each part: its kind, the reason in
 * plain words, when it first failed and when Brief tries it again. The Sheet reads the list when it opens. It shows no
 * provider id and no code. The words come from `lib/sourceSetAside.ts`; this component holds no sentence of its own.
 */
import { useEffect, useRef, useState } from 'react';
import './brand-account.css';
import type { SourceKind } from '../../../../shared/web/sourceDescriptors';
import {
  SET_ASIDE_SHEET_TEXT,
  readSourceSetAside,
  setAsideActionLabel,
  setAsideActionName,
  setAsideLine,
  setAsideSheetTitle,
  setAsideTotal,
  type SetAsideCounts,
  type SetAsideRow,
} from '../../lib/sourceSetAside.js';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '../ui/sheet.js';
import { Button } from '../ui/button.js';

export interface SetAsideSheetProps {
  source: SourceKind;
  /** The app's name in its brand ("Outlook Mail", "Calendar"). */
  appName: string;
  /** The source account whose list the Sheet reads. */
  accountId: string;
  /** The set-aside counts of the status facts, by kind. */
  counts: SetAsideCounts;
  compact?: boolean;
  /** The test id of the action. The Sheet adds `-sheet`, `-list`, `-loading`, `-failed` and `-empty`. */
  testId: string;
  /** The time the lines count from. Default: the time the Sheet opens. */
  now?: number | undefined;
  /** Reads the list. Default: the IPC read `sourceSetAside`. */
  read?: ((accountId: string) => Promise<SetAsideRow[]>) | undefined;
  /** Stories only: the Sheet is open at first. */
  defaultOpen?: boolean | undefined;
}

type ListState = { state: 'loading' } | { state: 'failed' } | { state: 'ready'; rows: SetAsideRow[]; at: number };

export function SetAsideSheet({
  source,
  appName,
  accountId,
  counts,
  compact = false,
  testId,
  now,
  read = readSourceSetAside,
  defaultOpen = false,
}: SetAsideSheetProps): JSX.Element {
  const [list, setList] = useState<ListState>({ state: 'loading' });
  const [open, setOpen] = useState(defaultOpen);
  // Only the newest read may set the list: a Sheet closed and opened again ignores an older answer.
  const request = useRef(0);
  const load = (): void => {
    const id = ++request.current;
    setList({ state: 'loading' });
    read(accountId).then(
      (rows) => {
        if (id === request.current) setList({ state: 'ready', rows, at: now ?? Date.now() });
      },
      () => {
        if (id === request.current) setList({ state: 'failed' });
      },
    );
  };
  // A story opens the Sheet at first: it reads the list once, as an opened Sheet does.
  const first = useRef(defaultOpen);
  useEffect(() => {
    if (first.current) load();
    first.current = false;
    // Only the first render opens the Sheet by itself.
  }, []);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) load();
        else request.current += 1;
      }}
    >
      <SheetTrigger asChild>
        <Button
          type="button"
          variant={compact ? 'ghost' : 'secondary'}
          size="compact"
          aria-label={compact ? `Review set aside for ${appName}` : setAsideActionName(appName, counts, source)}
          data-testid={testId}
        >
          {compact ? 'Review set aside' : setAsideActionLabel(setAsideTotal(counts))}
        </Button>
      </SheetTrigger>
      <SheetContent
        side="right"
        className="set-aside-sheet"
        data-testid={`${testId}-sheet`}
        aria-describedby={undefined}
      >
        <SheetTitle className="set-aside-sheet__title">{setAsideSheetTitle(appName, counts, source)}</SheetTitle>
        {list.state === 'loading' ? (
          <p className="settings-note" role="status" data-testid={`${testId}-loading`}>
            {SET_ASIDE_SHEET_TEXT.loading}
          </p>
        ) : list.state === 'failed' ? (
          <p className="settings-failure" role="alert" data-testid={`${testId}-failed`}>
            {SET_ASIDE_SHEET_TEXT.failed}
          </p>
        ) : list.rows.length === 0 ? (
          <p className="settings-note" data-testid={`${testId}-empty`}>
            {SET_ASIDE_SHEET_TEXT.empty}
          </p>
        ) : (
          <ul className="set-aside-sheet__list" data-testid={`${testId}-list`}>
            {list.rows.map((row, i) => {
              const line = setAsideLine(row, source, list.at);
              return (
                <li key={i} className="set-aside-sheet__part">
                  <p className="set-aside-sheet__kind">{line.kind}</p>
                  <p className="set-aside-sheet__reason">{line.reason}</p>
                  <p className="settings-note">{line.when}</p>
                </li>
              );
            })}
          </ul>
        )}
      </SheetContent>
    </Sheet>
  );
}
