/**
 * The emoji picker (add-emoji-reactions-and-picker D7; emoji-picker spec). One offline popover for standard emoji,
 * recent emoji and one Slack account's custom emoji. It knows nothing of reactions or composers: the caller passes the
 * trigger, the custom list and the recent list, and receives the chosen emoji.
 *
 * Standard emoji are characters drawn with the system emoji font, from the generated table that loads on the first
 * open. Nothing here makes a network request: a custom emoji shows its saved image through `brief-emoji:` (main serves
 * the saved file), or its name with a placeholder when no image is saved. Category tabs limit the grid to one
 * category, and the custom section and search results draw in pages of PAGE_SIZE as the person scrolls.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import type { PickerEmoji } from '../../../../shared/web/emojiPickerData.js';
import type { SlackEmojiListItem } from '../../../../shared/web/sourceEmoji.js';
import type { RecentEmoji } from '../../../../shared/web/types.js';
import { SourceEmojiImage } from '../markdown/sourceEmoji';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/tabs';
import './emojiPicker.css';

/** What the person chose: a standard character, or a custom name of the account the picker shows. */
export type PickedEmoji = { char: string } | { custom: string };

export interface EmojiPickerProps {
  /** The control that opens the picker: an icon from the bundled set, never an emoji. */
  trigger: React.ReactNode;
  /** The custom emoji of the Slack account, or undefined for a picker without a custom section. */
  custom?: readonly SlackEmojiListItem[] | undefined;
  /** The Slack account of `custom`; a recent custom emoji shows only when it belongs to this account. */
  accountId?: string | undefined;
  /** The recent emoji, newest first (useRecentEmoji). */
  recent?: readonly RecentEmoji[] | undefined;
  onPick(emoji: PickedEmoji): void;
  /**
   * Called when the picker closes, before it returns focus to the trigger. Call `preventDefault()` to put focus
   * somewhere else, such as back in the composer field after a pick.
   */
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
  /** Called when the picker opens or closes, for a host that keeps its controls in sight while the picker is open. */
  onOpenChange?: ((open: boolean) => void) | undefined;
}

/** Custom emoji and search results draw this many cells, then this many more when the person scrolls near the end. */
export const PAGE_SIZE = 120;
/** Cells per grid row: the arrow keys move by one cell or by one row. */
const COLUMNS = 8;
const CUSTOM_TAB = 'custom';

/** Bundled icons for the emojibase groups (emojiPickerData EMOJI_GROUPS ids). */
const GROUP_ICONS: Readonly<Record<number, string>> = {
  0: 'mood',
  1: 'emoji_people',
  3: 'pets',
  4: 'emoji_food_beverage',
  5: 'emoji_transportation',
  6: 'sports_soccer',
  7: 'emoji_objects',
  8: 'emoji_symbols',
  9: 'flag',
};

type PickerData = typeof import('../../../../shared/web/emojiPickerData.js');
let dataLoad: Promise<PickerData> | null = null;
/** The generated table, loaded one time when a picker first opens. */
const loadPickerData = (): Promise<PickerData> => (dataLoad ??= import('../../../../shared/web/emojiPickerData.js'));

/** One cell of the grid. */
interface Cell {
  key: string;
  label: string;
  title: string;
  pick: PickedEmoji;
  content: ReactNode;
}

const charContent = (char: string): ReactNode => <span className="emoji-picker__char">{char}</span>;

function standardCell(emoji: PickerEmoji): Cell {
  return {
    key: `c:${emoji.char}`,
    label: emoji.name,
    title: emoji.name,
    pick: { char: emoji.char },
    content: charContent(emoji.char),
  };
}

function customCell(item: SlackEmojiListItem): Cell {
  const content =
    item.image !== null ? (
      <SourceEmojiImage name={item.name} emoji={{ image: item.image, animated: item.animated }} lazy />
    ) : item.aliasChar !== null ? (
      charContent(item.aliasChar)
    ) : (
      // No saved image yet: the name shows in a dashed box (cut with an ellipsis); the full name is the cell's label.
      <span className="emoji-picker__placeholder" aria-hidden="true">
        {item.name}
      </span>
    );
  return { key: `s:${item.name}`, label: item.name, title: `:${item.name}:`, pick: { custom: item.name }, content };
}

/** Text that search compares: lower case, without the colons of a typed `:name:`. */
const searchText = (text: string): string =>
  text
    .trim()
    .toLowerCase()
    .replace(/^:+|:+$/g, '');

const matchesStandard = (emoji: PickerEmoji, query: string): boolean =>
  emoji.name.toLowerCase().includes(query) || emoji.keywords.some((keyword) => keyword.toLowerCase().includes(query));

export function EmojiPicker({
  trigger,
  custom,
  accountId,
  recent,
  onPick,
  onCloseAutoFocus,
  onOpenChange,
}: EmojiPickerProps): JSX.Element {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<PickerData | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState('');
  const [tab, setTab] = useState<string>('0');
  const [limit, setLimit] = useState(PAGE_SIZE);
  /** The name of the focused or hovered cell, for the preview line: a standard name, or `:name:` for a custom one. */
  const [preview, setPreview] = useState('');
  const searchRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || data) return;
    let live = true;
    loadPickerData().then(
      (loaded) => live && setData(loaded),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [open, data]);

  // A new search or another tab starts again at the first page, and names no emoji that it may not show.
  useEffect(() => {
    setLimit(PAGE_SIZE);
    setPreview('');
  }, [query, tab]);
  // The custom tab shows only while there is a custom section; without one the body shows the first category.
  const shownTab = tab === CUSTOM_TAB && !custom ? '0' : tab;

  const changeOpen = (next: boolean): void => {
    setOpen(next);
    onOpenChange?.(next);
    if (!next) {
      setPreview('');
      setQuery('');
      setLimit(PAGE_SIZE);
    }
  };

  const choose = (cell: Cell): void => {
    changeOpen(false);
    onPick(cell.pick);
  };

  const byChar = useMemo(() => new Map(data?.PICKER_EMOJI.map((emoji) => [emoji.char, emoji]) ?? []), [data]);
  const customByName = useMemo(() => new Map(custom?.map((item) => [item.name, item]) ?? []), [custom]);

  const recentCells = useMemo((): Cell[] => {
    const cells: Cell[] = [];
    for (const entry of recent ?? []) {
      if ('char' in entry) {
        const known = byChar.get(entry.char);
        cells.push(
          known
            ? standardCell(known)
            : {
                key: `c:${entry.char}`,
                label: entry.char,
                title: entry.char,
                pick: { char: entry.char },
                content: charContent(entry.char),
              },
        );
        continue;
      }
      // A custom emoji shows only in a picker of its own account, and only while that account lists it.
      const item =
        custom && accountId !== undefined && entry.accountId === accountId ? customByName.get(entry.custom) : undefined;
      if (item) cells.push(customCell(item));
    }
    return cells;
  }, [recent, byChar, custom, accountId, customByName]);

  const q = searchText(query);
  const results = useMemo((): Cell[] | null => {
    if (!q || !data) return null;
    return [
      ...data.PICKER_EMOJI.filter((emoji) => matchesStandard(emoji, q)).map(standardCell),
      ...(custom ?? []).filter((item) => item.name.toLowerCase().includes(q)).map(customCell),
    ];
  }, [q, data, custom]);

  const groupCells = useMemo(() => {
    const groups = new Map<number, Cell[]>();
    for (const emoji of data?.PICKER_EMOJI ?? []) {
      const list = groups.get(emoji.group) ?? [];
      list.push(standardCell(emoji));
      groups.set(emoji.group, list);
    }
    return groups;
  }, [data]);
  const customCells = useMemo(() => custom?.map(customCell) ?? [], [custom]);

  /** The cells in the body as drawn rows: each grid starts a new row, so Up and Down keep the column. */
  const bodyRows = (): HTMLButtonElement[][] => {
    const rows: HTMLButtonElement[][] = [];
    for (const grid of bodyRef.current?.querySelectorAll('.emoji-picker__grid') ?? []) {
      const cells = [...grid.querySelectorAll<HTMLButtonElement>('[data-emoji-cell]')];
      for (let start = 0; start < cells.length; start += COLUMNS) rows.push(cells.slice(start, start + COLUMNS));
    }
    return rows;
  };

  const onBodyKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const rows = bodyRows();
    const row = rows.findIndex((cells) => cells.includes(event.target as HTMLButtonElement));
    if (row < 0) return;
    const cells = rows[row]!;
    const column = cells.indexOf(event.target as HTMLButtonElement);
    if (event.key === 'Enter') {
      // Return chooses the focused emoji; the browser's own click on Return is cancelled so it chooses one time.
      event.preventDefault();
      cells[column]!.click();
      return;
    }
    const flat = rows.flat();
    const index = flat.indexOf(cells[column]!);
    let next: HTMLButtonElement | undefined;
    if (event.key === 'ArrowRight') next = flat[index + 1];
    else if (event.key === 'ArrowLeft') next = flat[index - 1];
    else if (event.key === 'ArrowDown') next = rows[row + 1]?.[Math.min(column, rows[row + 1]!.length - 1)];
    else if (event.key === 'ArrowUp') next = rows[row - 1]?.[Math.min(column, rows[row - 1]!.length - 1)];
    else return;
    event.preventDefault();
    if (next) next.focus();
    else if (event.key === 'ArrowUp' || (event.key === 'ArrowLeft' && index === 0)) searchRef.current?.focus();
  };

  const onSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      bodyRows()[0]?.[0]?.focus();
    } else if (event.key === 'Enter' && results?.[0]) {
      event.preventDefault();
      choose(results[0]);
    }
  };

  const onBodyScroll = (): void => {
    const body = bodyRef.current;
    if (body && body.scrollTop + body.clientHeight >= body.scrollHeight - 48)
      setLimit((current) => current + PAGE_SIZE);
  };

  /** The grid that Tab reaches: its first cell is the one cell in the tab order (the arrow keys move from there). */
  const entrySection = results
    ? 'results'
    : recentCells.length
      ? 'recent'
      : shownTab === CUSTOM_TAB
        ? 'custom'
        : `group-${shownTab}`;

  const grid = (cells: readonly Cell[], label: string, section: string, paged = false): JSX.Element => {
    const shown = paged ? cells.slice(0, limit) : cells;
    return (
      <div className="emoji-picker__grid" role="group" aria-label={label} data-section={section}>
        {shown.map((cell, index) => (
          <IconButton
            key={cell.key}
            label={cell.label}
            title={cell.title}
            size="compact"
            tabIndex={section === entrySection && index === 0 ? 0 : -1}
            data-emoji-cell=""
            onFocus={() => setPreview(cell.title)}
            onMouseEnter={() => setPreview(cell.title)}
            onClick={() => choose(cell)}
          >
            {cell.content}
          </IconButton>
        ))}
      </div>
    );
  };

  const groups = data?.EMOJI_GROUPS ?? [];
  let body: ReactNode;
  if (failed)
    body = (
      <p role="alert" className="emoji-picker__hint">
        Emoji are unavailable.
      </p>
    );
  else if (!data)
    body = (
      <p role="status" className="emoji-picker__hint">
        Loading emoji…
      </p>
    );
  else if (results) {
    body = results.length ? (
      grid(results, 'Search results', 'results', true)
    ) : (
      <p role="status" className="emoji-picker__hint">
        No emoji matches.
      </p>
    );
  } else {
    body = (
      <>
        {recentCells.length ? (
          <section className="emoji-picker__section">
            <h3 className="emoji-picker__heading">Recent</h3>
            {grid(recentCells, 'Recent', 'recent')}
          </section>
        ) : null}
        {groups.map((group) => (
          <TabsContent key={group.id} value={String(group.id)} className="emoji-picker__section">
            <h3 className="emoji-picker__heading">{group.label}</h3>
            {grid(groupCells.get(group.id) ?? [], group.label, `group-${group.id}`)}
          </TabsContent>
        ))}
        {custom ? (
          <TabsContent value={CUSTOM_TAB} className="emoji-picker__section">
            <h3 className="emoji-picker__heading">Custom emoji</h3>
            {customCells.length ? (
              grid(customCells, 'Custom emoji', 'custom', true)
            ) : (
              <p className="emoji-picker__hint">This workspace has no custom emoji in Brief.</p>
            )}
          </TabsContent>
        ) : null}
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={changeOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Emoji"
        className="emoji-picker"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
        {...(onCloseAutoFocus ? { onCloseAutoFocus } : {})}
      >
        <input
          ref={searchRef}
          className="emoji-picker__search"
          type="search"
          aria-label="Search emoji"
          placeholder="Search emoji…"
          value={query}
          maxLength={100}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onSearchKeyDown}
        />
        <Tabs value={shownTab} onValueChange={setTab} activationMode="manual">
          {data && !results ? (
            <TabsList className="emoji-picker__tabs" aria-label="Emoji categories">
              {groups.map((group) => (
                <TabsTrigger key={group.id} value={String(group.id)} aria-label={group.label} title={group.label}>
                  <Icon name={GROUP_ICONS[group.id] ?? 'category'} size={18} />
                </TabsTrigger>
              ))}
              {custom ? (
                <TabsTrigger value={CUSTOM_TAB} aria-label="Custom emoji" title="Custom emoji">
                  <Icon name="add_reaction" size={18} />
                </TabsTrigger>
              ) : null}
            </TabsList>
          ) : null}
          <div ref={bodyRef} className="emoji-picker__body" onKeyDown={onBodyKeyDown} onScroll={onBodyScroll}>
            {body}
          </div>
        </Tabs>
        {/* Visible to sighted keyboard and pointer users; a screen reader already reads the cell's name. */}
        <p className="emoji-picker__preview" aria-hidden="true">
          {preview}
        </p>
      </PopoverContent>
    </Popover>
  );
}
