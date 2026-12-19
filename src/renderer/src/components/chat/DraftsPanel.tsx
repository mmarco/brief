import type { InboxOutboxRow } from '../../../../shared/web/inboxConversations';
import { formatListDate } from '../../lib/listDate.js';
import { IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import { ChatSourceLogo } from './ChatSourceLogo';

/** The element id of New message's Drafts panel, for the Drafts button's `aria-controls`. */
export const DRAFTS_PANEL_ID = 'new-message-drafts';

/**
 * New message's list of local chat drafts (messaging-polish D7), newest first. Each row shows the source, the
 * destination name, the time and one line of the text; the draft open in the composer is marked. Choosing a row only
 * reports it: the page decides where the draft opens.
 */
export function DraftsPanel({
  drafts,
  openDraftId,
  onChoose,
  onClose,
}: {
  /** Null until the first read answers: the panel then claims neither drafts nor an empty list. */
  drafts: readonly InboxOutboxRow[] | null;
  openDraftId: string | null;
  onChoose: (draft: InboxOutboxRow) => void;
  onClose: () => void;
}): JSX.Element {
  const now = Date.now();
  const sorted = [...(drafts ?? [])].sort((a, b) => b.timestamp - a.timestamp);
  return (
    <aside id={DRAFTS_PANEL_ID} className="drafts-panel" aria-label="Drafts">
      <header className="drafts-panel__header">
        <h2>Drafts</h2>
        <IconButton type="button" size="compact" variant="ghost" label="Close drafts" onClick={onClose}>
          <Icon name="close" size={18} />
        </IconButton>
      </header>
      {sorted.length ? (
        <ul className="drafts-panel__list">
          {sorted.map((draft) => {
            const open = draft.draftId !== null && draft.draftId === openDraftId;
            return (
              <li key={draft.id}>
                <button
                  type="button"
                  className={`drafts-panel__row${open ? ' drafts-panel__row--open' : ''}`}
                  aria-current={open ? 'true' : undefined}
                  onClick={() => onChoose(draft)}
                >
                  <ChatSourceLogo source={draft.source} size={16} />
                  <span className="drafts-panel__to">{draft.to}</span>
                  <time className="drafts-panel__time" dateTime={new Date(draft.timestamp).toISOString()}>
                    {formatListDate(draft.timestamp, false, now)}
                  </time>
                  <span className="drafts-panel__text">{draft.excerpt}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : drafts ? (
        <p className="drafts-panel__empty">No drafts</p>
      ) : null}
    </aside>
  );
}
