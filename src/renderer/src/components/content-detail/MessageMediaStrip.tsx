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
  onPreview,
}: {
  recordId: string;
  files: readonly MessageMediaFile[];
  onPreview(id: string): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const local = files.filter((file) => ['ready', 'available', 'downloaded', 'copied'].includes(file.state));
  const signature = JSON.stringify(local.map((file) => [file.id, file.state]));
  const thumbnails = useVisibleAttachmentThumbnails(ref, recordId, signature).get(recordId);
  return (
    <div ref={ref} className="message-media-strip">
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
            onClick={() => onPreview(file.id)}
          >
            {url ? <img src={url} alt="" decoding="async" /> : <Icon name={attachmentIcon(file.mimeType)} size={20} />}
          </button>
        );
      })}
    </div>
  );
}
