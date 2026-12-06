import { useEffect, useMemo, useState } from 'react';
import { DrilldownLink } from '../NavigationLink.js';
import type { ChatView } from '../../../../shared/web/types.js';
import { SourceLogo } from '../ui/SourceLogo.js';
import { IconButton } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';

import { savedCopyMarkdownPreview } from '../markdown/markdown.js';
import { rowLead, rowWhere } from '../../lib/searchRowText.js';
import { SOURCE_STYLES, UNKNOWN_SOURCE_STYLE } from '../contentSourceStyles.js';
import { formatListDate } from '../../lib/listDate.js';
import type { SourceEntry } from '../../../../shared/web/types.js';
import { SOURCE_STATUS_LABELS } from '../SourceStatus.js';

/**
 * A saved copy's two lines (search-ask-together), like a search result: what
 * it is (a message's sender, else its title), then source › where it lived ·
 * date, from the place frozen with the copy. An older copy without a place
 * shows its source and date only; nothing is re-derived from live data.
 */
function copyLines(entry: SourceEntry, now: number): { title: string; meta: string } {
  const label = (SOURCE_STYLES[entry.source as keyof typeof SOURCE_STYLES] ?? UNKNOWN_SOURCE_STYLE).label;
  const lead = rowLead({ source: entry.source, title: entry.title, place: entry.place }).lead;
  const where = rowWhere(entry.place);
  const date = typeof entry.timestamp === 'number' ? formatListDate(entry.timestamp, entry.allDay === true, now) : '';
  return {
    title: lead && lead !== '(no title)' ? lead : entry.title || label,
    meta: [where ? `${label} › ${where}` : label, date].filter(Boolean).join(' · '),
  };
}

const PAGE_SIZE = 5;
function SourceExcerpt({ entry }: { entry: SourceEntry }): JSX.Element | null {
  const excerpt = useMemo(() => savedCopyMarkdownPreview(entry), [entry, entry.bodyMd]);
  // The source's own words, quoted (polish-manuscript-red-screens).
  return excerpt ? <p className="brief-sources__excerpt">{`\u201C${excerpt}\u201D`}</p> : null;
}

/** Reads only the chat's frozen evidence. Opening this rail never reads a live record. */
export function SavedSourcesRail({ chat }: { chat: ChatView | null }): JSX.Element {
  const [page, setPage] = useState(0);
  const branch = `${chat?.chat.id ?? ''}:${chat?.chat.headMessageId ?? ''}`;
  useEffect(() => setPage(0), [branch]);
  const messageIds = new Set(chat?.messages.map((message) => message.id) ?? []);
  const items = chat?.items.filter((item) => messageIds.has(item.messageId)) ?? [];
  const lastPage = Math.max(0, Math.ceil(items.length / PAGE_SIZE) - 1);
  const visiblePage = Math.min(page, lastPage);
  const start = visiblePage * PAGE_SIZE;
  return (
    <section className="brief-sources" aria-label="Saved sources">
      <div className="brief-sources__header">
        <h2>Sources</h2>
        {items.length > 0 && (
          <div className="brief-sources__paging">
            <IconButton
              size="compact"
              label="Previous sources"
              disabled={visiblePage === 0}
              onClick={() => setPage(visiblePage - 1)}
            >
              <Icon name="chevron_left" size={18} />
            </IconButton>
            <span role="status">
              {start + 1}–{Math.min(start + PAGE_SIZE, items.length)} of {items.length}
            </span>
            <IconButton
              size="compact"
              label="Next sources"
              disabled={visiblePage >= lastPage}
              onClick={() => setPage(visiblePage + 1)}
            >
              <Icon name="chevron_right" size={18} />
            </IconButton>
          </div>
        )}
      </div>
      <p className="brief-sources__explanation">Copies the model received on this branch.</p>
      {items.length === 0 ? (
        <p>No saved sources on this branch.</p>
      ) : (
        <>
          <ol start={start + 1} className="brief-sources__list">
            {items.slice(start, start + PAGE_SIZE).map((item, index) => {
              // Deleted from Brief: the number and identity stay; no title, excerpt, date or saved-copy link.
              if (item.lifecycle === 'deleted-from-brief')
                return (
                  <li key={item.id} data-testid="saved-source-purged">
                    <div className="brief-sources__title">
                      <span>{SOURCE_STATUS_LABELS['deleted-from-brief']}</span>
                      <span className="citation-chip brief-sources__number" aria-label={`Source ${start + index + 1}`}>
                        {start + index + 1}
                      </span>
                    </div>
                    <p className="brief-sources__meta">Its source content is no longer in Brief.</p>
                  </li>
                );
              const lines = copyLines(item.entry, Date.now());
              return (
                <li key={item.id}>
                  <div className="brief-sources__title">
                    <SourceLogo source={item.entry.source} size={16} />
                    <DrilldownLink
                      to={`/ask/${encodeURIComponent(item.chatId)}/sources/${encodeURIComponent(item.id)}`}
                    >
                      {lines.title}
                    </DrilldownLink>
                    <span className="citation-chip brief-sources__number" aria-label={`Source ${start + index + 1}`}>
                      {start + index + 1}
                    </span>
                  </div>
                  <SourceExcerpt entry={item.entry} />
                  <p className="brief-sources__meta">
                    {lines.meta} · {item.sentAs === 'snippet' ? 'Snippet only' : 'Whole record'}
                    {item.lifecycle === 'deleted-at-source' ? ` · ${SOURCE_STATUS_LABELS['deleted-at-source']}` : ''}
                  </p>
                  {item.sourceRemoved && item.lifecycle !== 'deleted-at-source' ? (
                    <p className="brief-sources__removed">Current source removed; saved copy available.</p>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </>
      )}
    </section>
  );
}
