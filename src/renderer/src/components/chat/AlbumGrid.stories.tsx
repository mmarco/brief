import { PaneMediaPreview } from '../content-detail/PaneMediaPreview';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { ChatMessage, ChatWhatsappDetail } from '../../../../shared/web/chat';
import type { PreviewHandlers } from '../../../preview/bridge';
import { NOW } from '../../../preview/data/cast';
import { AlbumGrid } from './AlbumGrid';

const ACCOUNT = 'preview-whatsapp';
const COLORS = ['#7a9e7e', '#c9a66b', '#6b8fb5', '#b56b6b', '#8a7ab5', '#5f9ea0', '#d4a373'];
/** A solid still per file, so each tile reads as its own photo. */
const still = (fileId: string): string => {
  const n = Number(/\d+/.exec(fileId)?.[0] ?? 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="320" height="320" fill="${COLORS[n % COLORS.length]}"/>${fileId.startsWith('hd') ? '<text x="16" y="48" font-size="32" fill="white" font-family="sans-serif">HD</text>' : ''}</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

function member(n: number, over: { caption?: string; hdOf?: string } = {}): ChatMessage {
  const id = over.hdOf ? `preview-album-hd-${n}` : `preview-album-${n}`;
  const fileId = over.hdOf ? `hd-file-${n}` : `file-${n}`;
  const caption = over.caption ?? null;
  const detail: ChatWhatsappDetail = {
    id,
    accountId: ACCOUNT,
    accountLabel: '+1 555 0100',
    timestamp: NOW + n,
    context: 'personal',
    title: null,
    preview: caption ?? '',
    bodyMd: caption,
    bodyFormat: 'text',
    bodyStatus: caption ? 'ok' : 'source-empty',
    direction: 'incoming',
    enabled: true,
    fields: [],
    source: 'whatsapp',
    chat: { name: 'Family', kind: 'group', contact: null },
    participants: [{ role: 'sender', self: false, name: 'Bo', address: '+15550003333', contact: null }],
    quoted: null,
    forwarded: false,
    editedAt: null,
    deleted: null,
    reactions: [],
    attachments: [
      {
        id: fileId,
        mediaType: 'image',
        filename: `photo-${n}.jpg`,
        mimeType: 'image/jpeg',
        size: 120_000,
        bytes: 120_000,
        state: 'downloaded',
        error: null,
      },
    ],
    albumKey: over.hdOf ? null : 'PREVIEWALBUM',
    hdOfKey: over.hdOf ?? null,
  };
  return {
    id,
    nativeId: over.hdOf ? `PREVIEWHD${n}` : `PREVIEWMEMBER${n}`,
    conversation: { source: 'whatsapp', accountId: ACCOUNT, nativeConversationId: '120363001@g.us' },
    timestamp: NOW + n,
    order: String(n),
    direction: 'incoming',
    context: 'personal',
    preview: caption ?? '',
    bodyMd: caption,
    abbreviated: false,
    deleted: false,
    unread: false,
    who: null,
    parentId: null,
    replyCount: null,
    detail,
  };
}
const album = (count: number, caption?: string): ChatMessage[] =>
  Array.from({ length: count }, (_, i) => member(i + 1, i === 0 && caption ? { caption } : {}));

/** Thumbnail grants for every record in view, as main's lease answers them. */
const thumbnailHandlers: PreviewHandlers = {
  contentMedia: (recordId) => {
    const n = /\d+$/.exec(recordId)?.[0] ?? '0';
    const id = (recordId.includes('-hd-') ? 'hd-file' : 'file') + '-' + n;
    return {
      recordId,
      accountId: ACCOUNT,
      source: 'whatsapp',
      revision: 1,
      grantId: 'preview' + n,
      attachments: [
        {
          id,
          filename: 'photo-' + n + '.jpg',
          kind: 'image',
          mimeType: 'image/jpeg',
          state: 'downloaded',
          url: still(id),
        },
      ],
    };
  },
  contactMediaPreviews: (recordIds) =>
    recordIds.map((recordId) => {
      const hd = recordId.includes('-hd-');
      const n = /\d+$/.exec(recordId)?.[0] ?? '0';
      const fileId = `${hd ? 'hd-file' : 'file'}-${n}`;
      return {
        recordId,
        accountId: ACCOUNT,
        source: 'whatsapp',
        revision: 1,
        grantId: 'a'.repeat(63) + n.slice(-1),
        attachments: [
          {
            id: fileId,
            filename: `photo-${n}.jpg`,
            kind: 'image',
            mimeType: 'image/jpeg',
            state: 'downloaded',
            preview: 'unprepared',
            url: null,
          },
        ],
      };
    }),
  prepareContentMedia: (request) => ({
    id: request.fileId,
    filename: request.fileId,
    kind: 'image',
    mimeType: 'image/svg+xml',
    state: 'downloaded',
    preview: 'ready',
    url: still(request.fileId),
  }),
  releaseContentMedia: () => undefined,
};

const meta = {
  title: 'Components/Chat/AlbumGrid',
  component: AlbumGrid,
  parameters: { briefHandlers: thumbnailHandlers },
  decorators: [
    (Story) => (
      <div className="chat-message chat-message--whatsapp" style={{ width: 360, height: 'min(500px, 85vh)' }}>
        <PaneMediaPreview readerKey="album">
          <Story />
        </PaneMediaPreview>
      </div>
    ),
  ],
} satisfies Meta<typeof AlbumGrid>;
export default meta;
type Story = StoryObj<typeof meta>;

/** Two members side by side. */
export const TwoMembers: Story = { args: { members: album(2) } };
/** Three members: the first takes the whole first row. */
export const ThreeMembers: Story = { args: { members: album(3) } };
/** Four members in 2 × 2, with the caption once under the grid. */
export const FourWithCaption: Story = { args: { members: album(4, 'Lake weekend'), caption: 'Lake weekend' } };
/** Four members without a caption: no empty-body text. */
export const FourWithoutCaption: Story = { args: { members: album(4) } };
/** Six members: the fourth tile counts the other 2 loaded members. */
export const SixMembers: Story = { args: { members: album(6, 'Lake weekend'), caption: 'Lake weekend' } };
/** Member 2 has an HD copy with a thumbnail grant: its tile shows the HD still. */
export const HdTile: Story = {
  args: {
    members: album(4),
    hdCopies: new Map([['preview-album-2', member(2, { hdOf: 'PREVIEWMEMBER2' })]]),
  },
};
