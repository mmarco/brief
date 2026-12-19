import { usePanePreview, PreviewActions } from './PaneMediaPreview';
import { PreviewFileMenu } from './PreviewFileActions';
import type { OnAttachment } from './DetailParts';
import { attachmentIcon } from './attachmentIcon';
import { useRef } from 'react';
import { useVisibleAttachmentThumbnails } from '../../lib/useVisibleAttachmentThumbnails';
import { Icon } from '../ui/Icon';

export interface MessageMediaFile {
  id: string;
  filename?: string | null;
  name?: string | null;
  mimeType: string | null;
  state: string;
}

/** Thumbnails never start a transfer. Opening one hands the selected file to the existing reader. */
export function MessageMediaStrip({
  recordId,
  files,
  accountId,
  onAttachment,
  onPreview,
  whatsapp = false,
}: {
  recordId: string;
  files: readonly MessageMediaFile[];
  accountId?: string | null;
  onAttachment?: OnAttachment | undefined;
  onPreview(id: string, trigger: HTMLButtonElement): void;
  whatsapp?: boolean;
}) {
  const pane = usePanePreview();
  const ref = useRef<HTMLDivElement>(null);
  const local = files.filter((file) => ['ready', 'available', 'downloaded', 'copied'].includes(file.state));
  const signature = JSON.stringify(local.map((file) => [file.id, file.state]));
  const thumbnails = useVisibleAttachmentThumbnails(ref, recordId, signature).get(recordId);
  const active = pane?.item;
  const chosen = active?.recordId === recordId ? local.find((f) => f.id === active.fileId) : undefined;
  return (
    <div ref={ref} className={`message-media-strip${whatsapp ? ' message-media-strip--whatsapp' : ''}`}>
      {local.map((file) => {
        const image = file.mimeType?.startsWith('image/');
        const url = image && thumbnails?.find((item) => item.id === file.id)?.url;
        const label = file.filename || file.name || 'Attachment';
        return (
          <button
            key={file.id}
            type="button"
            data-thumbnail-record={image ? recordId : undefined}
            className="message-media-strip__preview"
            title={label}
            aria-label={`Preview ${label}`}
            onClick={(event) => {
              if (image && pane && accountId) {
                pane.open(
                  {
                    items: [{ recordId, accountId, fileId: file.id, displayId: recordId }],
                    selectedRecordId: recordId,
                    selectedFileId: file.id,
                  },
                  event.currentTarget,
                );
              } else onPreview(file.id, event.currentTarget);
            }}
          >
            {url ? <img src={url} alt="" decoding="async" /> : <Icon name={attachmentIcon(file.mimeType)} size={20} />}
          </button>
        );
      })}
      {chosen && onAttachment && (
        <PreviewActions recordId={recordId}>
          <PreviewFileMenu fileId={chosen.id} onAttachment={onAttachment} />
        </PreviewActions>
      )}
    </div>
  );
}
