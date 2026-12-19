/**
 * One WhatsApp album as one grid (messaging-polish D3). Each member stays its own record: its tile keeps its message
 * actions and reactions, and opening a tile shows that member's file in the shared media viewer (ContentMedia), which
 * moves through every loaded member. Thumbnails use the existing conversation thumbnail grants, at one per record;
 * nothing here starts a transfer.
 */
import { useRef, useState, type ReactNode } from 'react';
import type { ChatMessage, ChatWhatsappDetail } from '../../../../shared/web/chat';
import type { OnAttachment } from '../content-detail/DetailParts';
import { PreviewActions, usePanePreview } from '../content-detail/PaneMediaPreview';
import { ContentMedia } from '../content-detail/ContentMedia';
import { AttachmentActionProvider } from '../content-detail/AttachmentActions';
import { MessageReactions } from '../content-detail/MessageReactions';
import { WhatsappAttachments } from '../content-detail/WhatsappDetail';
import { attachmentIcon } from '../content-detail/attachmentIcon';
import { useVisibleAttachmentThumbnails } from '../../lib/useVisibleAttachmentThumbnails';
import { useMessageReactionsChanged } from '../../lib/useMessageReaction';
import { Button, IconButton } from '../ui/button';
import { Icon } from '../ui/Icon';
import './album-grid.css';

/** The grid shows this many tiles; the last one counts the other loaded members as "+N". */
export const ALBUM_TILES = 4;
/** Local files that a thumbnail grant can show, as the message media strip reads them. */
const LOCAL = ['ready', 'available', 'downloaded', 'copied'];

type WhatsappMessage = ChatMessage & { detail: ChatWhatsappDetail };
const whatsapp = (m: ChatMessage | undefined): m is WhatsappMessage => m?.detail?.source === 'whatsapp';
const mediaOf = (m: ChatMessage | undefined) =>
  whatsapp(m) ? m.detail.attachments.find((a) => /^(image|video)\//.test(a.mimeType)) : undefined;

/** The member whose caption the grid shows once: WhatsApp puts it on one member, usually the first. */
export function albumCaption(members: readonly ChatMessage[]): ChatMessage | undefined {
  return members.find((m) => !m.deleted && !!m.bodyMd?.trim());
}

export interface AlbumGridProps {
  /** The loaded members in import order, 2 or more. "+N" counts loaded members only. */
  members: readonly ChatMessage[];
  /** The loaded HD copy of a member, by the member's record id. */
  hdCopies?: ReadonlyMap<string, ChatMessage> | undefined;
  /** The caption, shown once under the grid. */
  caption?: ReactNode;
  /** The message actions of one member, on its tile and in the viewer. */
  renderActions?: ((member: ChatMessage) => ReactNode) | undefined;
  /** Whether the user can react to a member now (a live record). */
  reactable?: ((member: ChatMessage) => boolean) | undefined;
  /** Reads the history again after a member's reactions change. */
  onReactionsChanged?: (() => void) | undefined;
  /** The file actions of the member open in the viewer. */
  onAttachment?: OnAttachment | undefined;
}

export function AlbumGrid({
  members,
  hdCopies,
  caption,
  renderActions,
  reactable,
  onReactionsChanged,
  onAttachment,
}: AlbumGridProps): JSX.Element {
  const grid = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<number | null>(null);
  const tiles = members.slice(0, ALBUM_TILES);
  const more = members.length - tiles.length;
  const signature = JSON.stringify(
    tiles.flatMap((m) => [m.id, mediaOf(m)?.state, hdCopies?.get(m.id)?.id, mediaOf(hdCopies?.get(m.id))?.state]),
  );
  const thumbnails = useVisibleAttachmentThumbnails(grid, `album:${members[0]?.id ?? ''}`, signature);
  /** The record whose media the tile and the viewer show: the HD copy when it has a thumbnail grant. */
  const shownRecord = (member: ChatMessage): ChatMessage => {
    const hd = hdCopies?.get(member.id);
    return hd && (thumbnails.get(hd.id)?.length ?? 0) > 0 ? hd : member;
  };
  const thumbnailOf = (record: ChatMessage): string | null => {
    const file = mediaOf(record);
    return (file && thumbnails.get(record.id)?.find((t) => t.id === file.id)?.url) || null;
  };
  const pane = usePanePreview();
  const selected = pane?.item && members.find((m) => m.id === pane.item?.recordId);
  const memberControls = (current: ChatMessage) => (
    <>
      <div className="album-grid__viewer-actions">{renderActions?.(current)}</div>
      {whatsapp(current) ? (
        <>
          <MessageReactions detail={current.detail} reactable={reactable?.(current) ?? false} />
          {onAttachment ? (
            <WhatsappAttachments
              attachments={current.detail.attachments}
              enabled={current.detail.enabled && current.detail.deleted === null}
              onAttachment={onAttachment}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
  const current = open === null ? undefined : members[open];
  const viewed = current ? shownRecord(current) : undefined;
  const viewedFile = mediaOf(viewed);
  return (
    <div className="album-grid">
      <div
        ref={grid}
        className="album-grid__tiles"
        data-count={Math.min(members.length, ALBUM_TILES)}
        role="group"
        aria-label={`Album, ${members.length} items`}
      >
        {tiles.map((member, index) => {
          const hd = hdCopies?.get(member.id);
          const file = mediaOf(member);
          const hdFile = mediaOf(hd);
          const image = (f: typeof file) => !!f && f.mimeType.startsWith('image/') && LOCAL.includes(f.state);
          // The HD copy's still while its grant prepares it falls back to the member's own still.
          const url = thumbnailOf(shownRecord(member)) ?? thumbnailOf(member);
          const label = file?.filename || (file?.mimeType.startsWith('video/') ? 'Video' : 'Photo');
          const overflow = index === tiles.length - 1 && more > 0;
          return (
            <AlbumTile
              key={member.id}
              member={member}
              thumbnailRecord={image(file) ? member.id : undefined}
              onReactionsChanged={onReactionsChanged}
            >
              <button
                type="button"
                className="album-grid__open"
                data-thumbnail-record={hd && image(hdFile) ? hd.id : undefined}
                aria-label={`Open ${label}, ${index + 1} of ${members.length}${overflow ? `, ${more} more` : ''}`}
                data-open={open === index || undefined}
                onClick={(event) => {
                  if (!pane) {
                    setOpen(index);
                    return;
                  }
                  const items = members.map((m) => {
                    const shown = shownRecord(m);
                    return {
                      recordId: m.id,
                      accountId: m.conversation.accountId,
                      displayId: shown.id,
                      fileId: mediaOf(shown)?.id ?? '',
                    };
                  });
                  pane.open(
                    { items, selectedRecordId: member.id, selectedFileId: items[index]!.fileId },
                    event.currentTarget,
                  );
                }}
              >
                {url ? (
                  <img src={url} alt="" decoding="async" />
                ) : (
                  <Icon name={attachmentIcon(file?.mimeType ?? null)} size={24} />
                )}
                {overflow ? (
                  <span className="album-grid__more" aria-hidden="true">
                    +{more}
                  </span>
                ) : null}
              </button>
              {renderActions?.(member)}
              {whatsapp(member) && member.detail.reactions.length > 0 ? (
                <div className="album-grid__reactions">
                  <MessageReactions detail={member.detail} reactable={reactable?.(member) ?? false} />
                </div>
              ) : null}
            </AlbumTile>
          );
        })}
      </div>
      {caption ? <div className="album-grid__caption">{caption}</div> : null}
      {selected && (
        <PreviewActions recordId={selected.id}>
          <AttachmentActionProvider key={selected.id}>{memberControls(selected)}</AttachmentActionProvider>
        </PreviewActions>
      )}
      {current && viewed ? (
        <section className="album-grid__viewer" aria-label="Album viewer" data-album-member={current.id}>
          {/* Outside the member's keyed owner, so Previous and Next keep focus while the member changes. */}
          <div className="album-grid__viewer-bar">
            <IconButton
              size="compact"
              label="Previous item"
              disabled={open === 0}
              onClick={() => setOpen((value) => Math.max(0, (value ?? 0) - 1))}
            >
              <Icon name="chevron_left" size={18} />
            </IconButton>
            <span className="album-grid__position" role="status">
              {(open ?? 0) + 1} of {members.length}
            </span>
            <IconButton
              size="compact"
              label="Next item"
              disabled={open === members.length - 1}
              onClick={() => setOpen((value) => Math.min(members.length - 1, (value ?? 0) + 1))}
            >
              <Icon name="chevron_right" size={18} />
            </IconButton>
            <Button size="compact" variant="ghost" onClick={() => setOpen(null)}>
              Close preview
            </Button>
          </div>
          <AttachmentActionProvider key={viewed.id}>
            {viewedFile ? (
              <ContentMedia
                compact
                whatsapp
                recordId={viewed.id}
                accountId={viewed.conversation.accountId}
                fileState={JSON.stringify(whatsapp(viewed) ? viewed.detail.attachments : [])}
                selectedFileId={viewedFile.id}
              />
            ) : null}
            {memberControls(current)}
          </AttachmentActionProvider>
        </section>
      ) : null}
    </div>
  );
}

/** One member's tile; it reads the history again when that member's reaction requests change. */
function AlbumTile({
  member,
  thumbnailRecord,
  onReactionsChanged,
  children,
}: {
  member: ChatMessage;
  thumbnailRecord: string | undefined;
  onReactionsChanged: (() => void) | undefined;
  children: ReactNode;
}): JSX.Element {
  useMessageReactionsChanged(onReactionsChanged ? member.id : null, onReactionsChanged ?? (() => undefined));
  return (
    <div className="album-grid__tile" data-album-member={member.id} data-thumbnail-record={thumbnailRecord}>
      {children}
    </div>
  );
}
