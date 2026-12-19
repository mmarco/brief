import { IconButton } from '../ui/button';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '../ui/dropdown-menu';
import { rendererRevealLabel } from '../../lib/platform';
import type { OnAttachment } from './DetailParts';
import { Icon } from '../ui/Icon';
import type { PreviewItem } from './PaneMediaPreview';
import { useInspectedContent } from '../../lib/useInspectedContent';
import { ChatMessageActions } from '../chat/ChatMessageActions';
import { AttachmentActionProvider } from './AttachmentActions';
import { MessageReactions } from './MessageReactions';
import { WhatsappAttachments } from './WhatsappDetail';

export function PreviewFileMenu({ fileId, onAttachment }: { fileId: string; onAttachment: OnAttachment }) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <IconButton label="File actions" title="File actions">
          <Icon name="more_horiz" />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem onSelect={() => onAttachment(fileId, 'reveal')}>{rendererRevealLabel()}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onAttachment(fileId, 'save-copy')}>Save a copy</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Read the selected record again if the list recycles its row. Do not retain
// stale callbacks or use a displayed HD copy as the message owner.
export function RecoveredPreviewActions({ item, album }: { item: PreviewItem; album: boolean }) {
  const { detail, attachmentAction } = useInspectedContent(item.recordId);
  if (!detail || detail.accountId !== item.accountId || detail.id !== item.recordId) return null;
  if (album && detail.source === 'whatsapp')
    return (
      <AttachmentActionProvider>
        <div className="album-grid__viewer-actions">
          <ChatMessageActions
            timestamp={detail.timestamp}
            localDelete={{}}
            recordId={detail.id}
            expected={{ source: 'whatsapp', accountId: item.accountId }}
            unavailable={!!detail.deleted}
            density="compact"
            canReact={detail.canReact}
            copyText={detail.deleted ? null : detail.bodyMd}
          />
        </div>
        <MessageReactions detail={detail} reactable={detail.canReact !== undefined} />
        <WhatsappAttachments
          attachments={detail.attachments}
          enabled={detail.enabled && detail.deleted === null}
          onAttachment={attachmentAction}
        />
      </AttachmentActionProvider>
    );
  if (!('attachments' in detail) || detail.source === 'google-calendar') return null;
  const file = detail.attachments.find((f) => f.id === item.fileId);
  if (!file || !['ready', 'downloaded', 'copied', 'available'].includes(file.state)) return null;
  return <PreviewFileMenu fileId={file.id} onAttachment={attachmentAction} />;
}
