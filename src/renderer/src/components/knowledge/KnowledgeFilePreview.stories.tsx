import type { Meta, StoryObj } from '@storybook/react-vite';
import { KnowledgeFilePreview } from './KnowledgeFilePreview';
import { attachmentRow, fileRow } from '../../../preview/data/screenExamples';
const meta = { title: 'Components/Knowledge/File preview', component: KnowledgeFilePreview } satisfies Meta<
  typeof KnowledgeFilePreview
>;
export default meta;
export const LocalFile: StoryObj<typeof meta> = {
  args: {
    row: fileRow,
    revision: 1,
    savedPosition: undefined,
    onPosition: () => {},
    onOpenSource: () => {},
    onClose: () => {},
    onRemoved: () => {},
  },
};

export const MessageAttachment: StoryObj<typeof meta> = {
  args: { ...LocalFile.args, row: attachmentRow },
};
export const WithMessagePane: StoryObj<typeof meta> = { args: { ...MessageAttachment.args, messageVisible: true } };
export const MatchingPdfPage: StoryObj<typeof meta> = { args: { ...LocalFile.args, matchedPage: 3 } };
