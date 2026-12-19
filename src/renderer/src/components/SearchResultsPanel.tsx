import { conversationHref } from '../../../shared/web/chat';
import { fileLink, type FileMatch } from '../../../shared/web/fileIndex';
import { Button } from './ui/button';
/**
 * SearchResultsPanel — the People and Content groups of Search.
 *
 * Renders in the top-bar dropdown and on /search; `mode` only sets the row
 * density. There is no AI answer here: Ask is reached through the Search page's
 * mode toggle or ⌘↵ in the dropdown (search-ask-together).
 *
 * Every Content row is two lines (search-ask-together, row text in
 * lib/searchRowText.ts): what the record says (its title, or a message's
 * sender, then the excerpt with the typed words marked), and where it lives
 * (source › place · people, date at the end). Snippets from the search engine
 * are plain text rendered by React; nothing here uses dangerouslySetInnerHTML,
 * and connector content must never reach it.
 *
 * Google Drive's online matches join Content (google-drive-files): a file that
 * is already a local row is marked "also matched inside the file", others are
 * appended after the local rows so nothing already shown moves. There is no
 * loading or no-match line; one line says Drive matches come from Google
 * while Drive is connected, and names missing coverage when there is some.
 *
 * The People group lists each matched Contact once (read-contacts-through-
 * identities), with what matched when it was not the name, else how many
 * records Brief holds for them and when they last interacted
 * (add-search-source-filters): cards in a grid on /search, a row of at most
 * three chips in the dropdown, then a "+N" chip that opens /search. Under a
 * Search page tab other than All there is no People group. Main folds a card
 * hit into its Contact; only a card whose Contact is not projected yet stays a
 * row here, linking to its card. A record that came through a matched Contact
 * carries a "with <name>" badge.
 *
 * The Content group reads `results.contentStatus`. The search engine can still
 * be indexing, or be unavailable, while contacts are fine, and "No matching
 * content" would be untrue in both cases. SearchStatus, the line SearchBar and
 * SearchPage render above this panel, says "Updating search index…" while
 * records are still being indexed or embedded, or that the newest search
 * failed. A keyword-only answer says so at the top of Content.
 *
 * Keyboard (the dropdown): rows are numbered People first, then "+N", then
 * Content, in the order `resultRows` returns; `highlight` marks one and `optionId` gives
 * each an id for the input's aria-activedescendant.
 */

import { SourceStatusBadge } from './SourceStatus.js';
import { brief } from '../lib/brief.js';
import { DrilldownLink as Link, RootLink } from './NavigationLink.js';
import type { SearchResults, SearchContentStatus, ContactSummary, SearchHitPlace } from '../../../shared/web/types.js';
import { ContactProfileHover } from './ContactProfileHover.js';
import type { DriveOnlineHit, DriveOnlineSearchResult } from '../../../shared/web/googleDriveSearch.js';
import { Avatar } from './Avatar.js';
import { SOURCE_STYLES, UNKNOWN_SOURCE_STYLE } from './contentSourceStyles.js';
import { formatListDate } from '../lib/listDate.js';
import { RecordRowContent, recordRowClass } from './RecordRow.js';
import { isSlackCard, sourceRecordHref } from '../lib/openContent.js';
import { KEYWORD_ONLY_COPY, keywordOnlyCopy } from '../lib/searchWarningCopy.js';
import {
  DRIVE_ALSO_IN_FILE,
  DRIVE_ONLINE_NOTE,
  markTerms,
  matchHint,
  personLine,
  mergeDriveMatches,
  onlinePlace,
  rowLead,
  rowPeople,
  rowWhere,
  type ContentRow,
} from '../lib/searchRowText.js';

/** Online Drive matches as the panel needs them (lib/useOnlineDriveMatches.ts). */
export interface PanelDrive {
  result: DriveOnlineSearchResult | null;
  resultQuery: string | null;
  status: DriveOnlineSearchResult['status'] | null;
  pending: boolean;
  opening: string | null;
  onOpen: (hit: DriveOnlineHit) => void;
}

/** One row of the panel, in keyboard order: People first, then the dropdown's "+N", then Content. */
export type ResultRow =
  | { kind: 'contact'; contact: ContactSummary }
  | { kind: 'more'; count: number }
  | { kind: 'file'; file: FileMatch }
  | ContentRow;

/** The most People chips the dropdown shows before its "+N" chip. */
export const DROPDOWN_PEOPLE = 3;

/** How the panel is laid out: the dropdown cuts People to chips; a Search page tab other than All leaves them out. */
export interface RowOptions {
  mode?: 'dropdown' | 'full' | undefined;
  showPeople?: boolean | undefined;
}

function peopleRows(contacts: readonly ContactSummary[], opts: RowOptions): ResultRow[] {
  if (opts.showPeople === false) return [];
  const shown = opts.mode === 'dropdown' ? contacts.slice(0, DROPDOWN_PEOPLE) : contacts;
  const rows: ResultRow[] = shown.map((contact) => ({ kind: 'contact' as const, contact }));
  if (contacts.length > shown.length) rows.push({ kind: 'more', count: contacts.length - shown.length });
  return rows;
}

/** The rows the panel shows, in the order it shows them. */
export function resultRows(
  results: SearchResults,
  query: string,
  drive: PanelDrive | null | undefined,
  opts: RowOptions = {},
): ResultRow[] {
  return [
    ...peopleRows(results.contacts, opts),
    ...(results.files ?? []).map((file) => ({ kind: 'file' as const, file })),
    // A Slack profile card is listed through its Contact or not at all, as main folds it (D117).
    ...mergeDriveMatches(
      (results.sourceHits ?? []).filter((hit) => !isSlackCard(hit)),
      drive?.result?.hits ?? null,
      drive?.resultQuery === query,
    ),
  ];
}

/** Where a People or local Content row opens; null for an online match, which resolves first, and for "+N", which opens /search. */
export function rowHref(row: ResultRow): string | null {
  if (row.kind === 'contact') return `/contact/${encodeURIComponent(row.contact.id)}`;
  if (row.kind === 'file') return fileLink(row.file);
  if (row.kind === 'online' || row.kind === 'more') return null;
  const hit = row.hit;
  if (hit.source === 'teams' && hit.chatTarget)
    return conversationHref(
      { source: 'teams', accountId: hit.accountId, nativeConversationId: hit.chatTarget.nativeConversationId },
      hit.recordId,
      hit.chatTarget.parentId ?? undefined,
    );
  // A card reaches here only before its Contact is projected (main folds the rest).
  return sourceRecordHref(hit.source, hit.recordId, hit.accountId);
}

/**
 * The disclosure line for the online Drive leg, or null when Drive is not
 * connected. It shows while a query is on its way to Google, before the first
 * reply says whether Drive is connected, so no query leaves unannounced.
 */
export function driveLine(
  status: DriveOnlineSearchResult['status'] | null | undefined,
  pending = false,
): string | null {
  switch (status) {
    case null:
    case undefined:
      return pending ? DRIVE_DISCLOSURE : null;
    case 'not-connected':
      return null;
    case 'ok':
      return DRIVE_DISCLOSURE;
    case 'partial':
      return `${DRIVE_DISCLOSURE} · some files may be missing`;
    case 'unavailable':
      return `${DRIVE_DISCLOSURE} · Google Drive search is unavailable right now`;
  }
}
export const DRIVE_DISCLOSURE = 'Drive matches come from Google';

interface Props {
  results: SearchResults;
  query: string;
  mode: 'dropdown' | 'full';
  onResultClick?: (() => void) | undefined;
  drive?: PanelDrive | null | undefined;
  highlight?: number | null | undefined;
  optionId?: ((index: number) => string) | undefined;
  /** The current time, for row dates (tests pin it). */
  now?: number | undefined;
  /** False under a Search page tab other than All (add-search-source-filters): no People group. */
  showPeople?: boolean | undefined;
  /** The dropdown's "+N" chip: open /search for the typed text. */
  onMore?: (() => void) | undefined;
}

export function SearchResultsPanel({
  results,
  query,
  mode,
  onResultClick,
  drive,
  highlight = null,
  optionId,
  now = Date.now(),
  showPeople = true,
  onMore,
}: Props): JSX.Element {
  const isDropdown = mode === 'dropdown';
  const rows = resultRows(results, query, drive, { showPeople, mode });
  const people = rows.filter(
    (r): r is Extract<ResultRow, { kind: 'contact' | 'more' }> => r.kind === 'contact' || r.kind === 'more',
  );
  const contentRows = rows.filter((r): r is ContentRow => r.kind === 'local' || r.kind === 'online');
  const fileRows = rows.filter((r): r is Extract<ResultRow, { kind: 'file' }> => r.kind === 'file');
  const line = driveLine(drive?.status, drive?.pending);
  const props = (index: number) => ({
    id: optionId?.(index),
    highlighted: highlight === index,
  });

  return (
    <div
      className={`search-panel${isDropdown ? ' search-panel--dropdown' : ' search-panel--full'}`}
      role="listbox"
      aria-label={`Search results for "${query}"`}
      data-content-status={results.contentStatus}
    >
      {/* No People group at all when no Contact matched (basic-search "People in Search"). */}
      {showPeople && people.length ? (
        <Group title="People" count={results.contacts.length}>
          <div
            className={isDropdown ? 'search-people-chips' : 'search-people-cards'}
            data-testid={isDropdown ? 'search-people-chips' : 'search-people-cards'}
          >
            {people.map((row, i) =>
              row.kind === 'contact' ? (
                <PersonResult
                  key={row.contact.id}
                  contact={row.contact}
                  chip={isDropdown}
                  now={now}
                  onClick={onResultClick}
                  {...props(i)}
                />
              ) : (
                <button
                  key="more"
                  type="button"
                  id={props(i).id}
                  role="option"
                  aria-selected={props(i).highlighted}
                  className={`search-person search-person--chip search-person--more${props(i).highlighted ? ' search-person--highlighted' : ''}`}
                  data-testid="search-people-more"
                  aria-label={`${row.count} more ${row.count === 1 ? 'person' : 'people'}: all results`}
                  onClick={onMore}
                >
                  +{row.count}
                </button>
              ),
            )}
          </div>
        </Group>
      ) : null}

      {fileRows.length ? (
        <Group title="Files" count={fileRows.length}>
          {fileRows.map((row, i) => (
            <FileResultRow
              key={`${row.file.id}:${row.file.revision}`}
              file={row.file}
              query={query}
              dense={isDropdown}
              onClick={onResultClick}
              {...props(people.length + i)}
            />
          ))}
        </Group>
      ) : null}
      <Group title="Content" count={contentRows.length} note={!isDropdown ? line : null}>
        {results.warning ? (
          <div className="search-row search-row--notice" role="note" data-testid="search-keyword-only">
            {results.warning === 'model-disabled' ? (
              // The same words, with "Settings" opening Settings › Search.
              <span>
                {KEYWORD_ONLY_COPY}: semantic search is off in{' '}
                <RootLink to="/settings/search-and-assistant?tab=search" className="search-row__settings">
                  Settings
                </RootLink>
                .
              </span>
            ) : (
              keywordOnlyCopy(results.warning)
            )}
          </div>
        ) : null}
        {results.contentStatus === 'unavailable' && contentRows.length ? (
          // Local search failed while online Drive rows are still shown: say so once, here.
          <div className="search-row search-row--notice" role="note" data-testid="search-local-unavailable">
            {SEARCH_FAILED_COPY}
          </div>
        ) : null}
        {contentRows.map((row, i) => {
          const index = people.length + fileRows.length + i;
          return row.kind === 'local' ? (
            <LocalResultRow
              key={`${row.hit.accountId}:${row.hit.recordId}`}
              row={row}
              query={query}
              dense={isDropdown}
              now={now}
              onClick={onResultClick}
              {...props(index)}
            />
          ) : (
            <OnlineResultRow
              key={`drive:${row.hit.accountId}:${row.hit.fileId}`}
              hit={row.hit}
              dense={isDropdown}
              now={now}
              busy={drive?.opening === row.hit.fileId}
              onOpen={() => drive?.onOpen(row.hit)}
              {...props(index)}
            />
          );
        })}
        {!contentRows.length ? <EmptyRow label={CONTENT_EMPTY_COPY[results.contentStatus]} /> : null}
      </Group>
      {isDropdown && line ? (
        <p className="search-panel__drive-line" data-testid="search-drive-line">
          {line}
        </p>
      ) : null}
    </div>
  );
}

interface RowProps {
  id?: string | undefined;
  highlighted: boolean;
  dense: boolean;
  now: number;
}

function ProfileText({
  text,
  contacts,
}: {
  text: string;
  contacts?: readonly { id: string; displayName: string }[] | undefined;
}): JSX.Element {
  return contacts?.length ? (
    <ContactProfileHover contacts={contacts} interactiveChild>
      {text}
    </ContactProfileHover>
  ) : (
    <>{text}</>
  );
}

function SearchWhere({ place }: { place: SearchHitPlace | null | undefined }): JSX.Element | string | null {
  const where = place?.where;
  if (where?.kind === 'dm' && where.with && where.contacts?.length)
    return (
      <>
        DM with <ProfileText text={where.with} contacts={where.contacts} />
      </>
    );
  if (where?.kind === 'group' && !where.name && where.contacts?.some((contacts) => contacts.length)) {
    const rest = where.members - 1 - where.firstNames.length;
    return (
      <>
        {where.firstNames.map((name, index) => (
          <span key={index}>
            {index ? ', ' : null}
            <ProfileText text={name} contacts={where.contacts?.[index]} />
          </span>
        ))}
        {rest > 0 ? ` +${rest}` : ''}
      </>
    );
  }
  return rowWhere(place);
}

function SearchPeople({
  place,
  maxNames,
}: {
  place: SearchHitPlace | null | undefined;
  maxNames: number;
}): JSX.Element | string | null {
  const people = place?.people;
  if (!people?.contacts?.some((contacts) => contacts.length)) return rowPeople(place, maxNames);
  const shown = people.names.slice(0, Math.max(1, maxNames));
  const rest = people.total - shown.length;
  return (
    <>
      {shown.map((name, index) => (
        <span key={index}>
          {index ? ', ' : null}
          <ProfileText text={name} contacts={people.contacts?.[index]} />
        </span>
      ))}
      {rest > 0 ? ` +${rest}` : ''}
    </>
  );
}

function FileResultRow({
  file,
  query,
  dense,
  onClick,
  id,
  highlighted,
}: {
  file: FileMatch;
  query: string;
  dense: boolean;
  onClick?: (() => void) | undefined;
  id?: string | undefined;
  highlighted: boolean;
}): JSX.Element {
  const otherPages = [...new Set(file.pages)].filter(
    (page) => page !== file.page && page > 0 && page <= file.pageCount,
  );
  return (
    <div className="search-file-result" data-testid="search-file-result">
      <Link
        to={fileLink(file)}
        id={id}
        role="option"
        aria-selected={highlighted}
        className={recordRowClass({ dense, highlighted })}
        data-source={file.source}
        onClick={onClick}
      >
        <RecordRowContent
          source={file.source}
          dense={dense}
          lead={file.title}
          separator=""
          excerpt={markTerms(file.snippet, query).map((run, i) =>
            run.marked ? <mark key={i}>{run.text}</mark> : <span key={i}>{run.text}</span>,
          )}
          label={file.source}
          date=""
          where={`Page ${file.page} of ${file.pageCount} · ${file.matchedBy === 'visual' ? 'Visual match' : file.matchedBy === 'both' ? 'Text and visual match' : 'Text match'}`}
        />
      </Link>
      {otherPages.length ? (
        <nav aria-label={`Other matching pages in ${file.title}`} className="search-file-result__pages">
          {otherPages.map((page) => (
            <Link key={page} to={fileLink({ ...file, page })} onClick={onClick}>
              Page {page}
            </Link>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

function LocalResultRow({
  row,
  query,
  dense,
  now,
  onClick,
  id,
  highlighted,
}: RowProps & {
  row: Extract<ContentRow, { kind: 'local' }>;
  query: string;
  onClick?: (() => void) | undefined;
}): JSX.Element {
  const hit = row.hit;
  const style = SOURCE_STYLES[hit.source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE;
  const { lead, separator } = rowLead(hit);
  const excerpt = hit.excerpt ?? hit.snippet;
  const place = hit.place;
  const contacts = [
    ...new Map(
      [
        ...(place?.sender?.contacts ?? []),
        ...(place?.where?.kind === 'dm' ? (place.where.contacts ?? []) : []),
        ...(place?.where?.kind === 'group' && !place.where.name ? (place.where.contacts ?? []).flat() : []),
        ...(place?.people?.contacts ?? []).slice(0, Math.max(1, dense ? 2 : 3)).flat(),
        ...(hit.via ?? []).map((person) => ({ id: person.contactId, displayName: person.name })),
      ].map((contact) => [contact.id, contact]),
    ).values(),
  ];
  const result = (
    <Link
      to={rowHref(row) ?? '#'}
      id={id}
      role="option"
      aria-selected={highlighted}
      className={recordRowClass({ dense, highlighted })}
      data-source={hit.source}
      onClick={onClick}
    >
      <RecordRowContent
        source={hit.source}
        dense={dense}
        lead={
          hit.place?.sender && !hit.place.sender.self && hit.place.sender.contacts?.length ? (
            <ProfileText text={lead} contacts={hit.place.sender.contacts} />
          ) : (
            lead
          )
        }
        separator={separator}
        excerpt={
          excerpt
            ? markTerms(excerpt, query).map((run, i) =>
                run.marked ? <mark key={i}>{run.text}</mark> : <span key={i}>{run.text}</span>,
              )
            : null
        }
        label={style.label}
        where={rowWhere(hit.place) ? <SearchWhere place={hit.place} /> : null}
        people={
          rowPeople(hit.place, dense ? 2 : 3) ? <SearchPeople place={hit.place} maxNames={dense ? 2 : 3} /> : null
        }
        date={hit.timestamp === null ? '' : formatListDate(hit.timestamp, hit.allDay, now)}
      >
        {hit.via?.length ? (
          <span className="search-row__badge" data-testid="search-via">
            with{' '}
            {hit.via.map((person, index) => (
              <span key={person.contactId}>
                {index ? ', ' : null}
                <ProfileText text={person.name} contacts={[{ id: person.contactId, displayName: person.name }]} />
              </span>
            ))}
          </span>
        ) : null}
        {row.alsoInFile ? (
          <span className="search-row__badge" data-testid="search-also-in-file">
            {DRIVE_ALSO_IN_FILE}
          </span>
        ) : null}
        {/* A retained record's latest acquired text, labelled as historical evidence. */}
        <SourceStatusBadge status={hit.sourceStatus} />
      </RecordRowContent>
    </Link>
  );
  return contacts.length ? (
    <div className="search-row__with-action">
      {result}
      <ContactProfileHover
        contacts={contacts}
        identity={contacts.length > 1 ? 'Message participants' : undefined}
        className="search-row__profile-action"
        label="View people profiles"
      >
        Profiles
      </ContactProfileHover>
    </div>
  ) : (
    result
  );
}

function OnlineResultRow({
  hit,
  dense,
  now,
  busy,
  onOpen,
  id,
  highlighted,
}: RowProps & { hit: DriveOnlineHit; busy: boolean; onOpen: () => void }): JSX.Element {
  const row = (
    <button
      type="button"
      id={id}
      role="option"
      aria-selected={highlighted}
      disabled={busy}
      onClick={onOpen}
      className={recordRowClass({ dense, highlighted }, 'search-row--online')}
      data-source="google-drive"
      data-testid="search-online-drive"
    >
      <RecordRowContent
        source="google-drive"
        dense={dense}
        lead={hit.title}
        excerpt={DRIVE_ONLINE_NOTE}
        excerptClassName="search-row__excerpt--note"
        label={SOURCE_STYLES['google-drive'].label}
        where={null}
        people={rowPeople(onlinePlace(hit), dense ? 2 : 3)}
        date={hit.modifiedAt === null ? '' : formatListDate(hit.modifiedAt, false, now)}
      />
    </button>
  );
  if (dense) return row;
  // On the full page the browser stays one click away, even while the match resolves to a record.
  return (
    <div className="search-row__with-action">
      {row}
      <Button type="button" className="search-row__action" onClick={() => void brief().openExternal(hit.webViewLink)}>
        Open in Google Drive
      </Button>
    </div>
  );
}

/**
 * The one status line above search results: "Updating search index…" while the
 * engine is still indexing or embedding records (shown with results too, so an
 * incomplete index never reads as complete), or "Search is unavailable" when
 * the newest search failed while older rows are still shown. It stays mounted and outside the
 * listbox, which may hold only options, so a screen reader announces each change
 * (a live region that appears already filled is often not read).
 */
export function SearchStatus({
  failed,
  contentStatus,
}: {
  failed: boolean;
  contentStatus: SearchContentStatus | null;
}): JSX.Element {
  const text = failed ? SEARCH_FAILED_COPY : contentStatus === 'indexing' ? INDEX_UPDATING_COPY : '';
  return (
    <div className="search-panel__status" role="status" aria-live="polite" data-testid="search-status">
      {text}
    </div>
  );
}

/** What an empty Content group says, for each state of the search engine. */
export const CONTENT_EMPTY_COPY: Record<SearchContentStatus, string> = {
  ok: 'No matching content',
  indexing: 'No matches yet: the search index is still updating',
  unavailable: 'Search is unavailable',
};

/** The status line while records are still being indexed or embedded. */
export const INDEX_UPDATING_COPY = 'Updating search index…';

/** What a search that failed says, in the status line or in place of "Searching…". */
export const SEARCH_FAILED_COPY = CONTENT_EMPTY_COPY.unavailable;

function Group({
  title,
  count,
  note = null,
  children,
}: {
  title: string;
  count: number;
  note?: string | null;
  children: React.ReactNode;
}): JSX.Element {
  return (
    <section className="search-group">
      <div className="search-group__header">
        <h3 className="search-group__title">
          {title} <span className="search-group__count">{count.toLocaleString()}</span>
        </h3>
        {note ? (
          <span className="search-group__note" data-testid="search-drive-line">
            {note}
          </span>
        ) : null}
      </div>
      <div className="search-group__rows">{children}</div>
    </section>
  );
}

function EmptyRow({ label }: { label: string }): JSX.Element {
  return <div className="search-row search-row--empty">{label}</div>;
}

/** A matched Contact: a card on /search, a chip in the dropdown; avatar, name and one line. */
function PersonResult({
  contact,
  chip,
  now,
  onClick,
  id,
  highlighted,
}: {
  contact: ContactSummary;
  chip: boolean;
  now: number;
  onClick?: (() => void) | undefined;
  id?: string | undefined;
  highlighted: boolean;
}): JSX.Element {
  return (
    <Link
      to={`/contact/${encodeURIComponent(contact.id)}`}
      id={id}
      role="option"
      aria-selected={highlighted}
      className={`search-person ${chip ? 'search-person--chip' : 'search-person--card'}${highlighted ? ' search-person--highlighted' : ''}`}
      data-testid="search-person"
      onClick={onClick}
    >
      <Avatar
        name={contact.displayName}
        uri={contact.avatarUri}
        nameKnown={contact.nameKnown}
        round={chip}
        size={chip ? 'xs' : 'sm'}
      />
      <span className="search-person__body">
        <span className="search-person__name">{contact.displayName}</span>
        <span className="search-person__line" {...(contact.matched ? { 'data-testid': 'search-contact-match' } : {})}>
          {personLine(contact, now)}
        </span>
      </span>
    </Link>
  );
}

export { matchHint };
