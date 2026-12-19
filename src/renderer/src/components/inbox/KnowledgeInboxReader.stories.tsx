import type { Meta, StoryObj } from '@storybook/react-vite';
import { KnowledgeInboxReader } from './KnowledgeInboxReader';
import { fileRow } from '../../../preview/data/screenExamples';
import { INBOX_ROWS } from '../../../preview/data/records';
import { threadHandlers } from '../../../preview/data/threads';
import { detailHandlers } from '../../../preview/data/details';
import type { PreviewHandlers } from '../../../preview/bridge';

const row = INBOX_ROWS.find((row) => row.targetId === 'preview-gmail-roadmap')!;
const selection = { recordId: row.targetId, conversation: row.conversation };
const handlers: PreviewHandlers = {
  resolveKnowledgeAttachment: () => selection,
  knowledgeEmailHistory: (_key, target, window) =>
    threadHandlers.inboxEmailHistory!({ ...window, ...target, scope: {} }),
  knowledgeAttachmentDetail: (_key, id) => detailHandlers.inspectContent!(id),
};
const meta = {
  title: 'Components/Inbox/Knowledge attachment reader',
  component: KnowledgeInboxReader,
  parameters: { briefHandlers: handlers },
} satisfies Meta<typeof KnowledgeInboxReader>;
export default meta;
export const MailAttachment: StoryObj<typeof meta> = {
  args: {
    row: {
      ...fileRow,
      source: 'gmail',
      key: { kind: 'attachment', recordId: row.targetId, attachmentId: row.targetId + '-plan' },
    },
    backToFile: true,
    onClose: () => {},
  },
};
export const ContextPane: StoryObj<typeof meta> = {
  args: { ...MailAttachment.args, backToFile: false, contextPane: true },
};
