import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { GmailDetailView, AppleMailDetailView, OutlookMailDetailView } from './MailDetail';
export default { title: 'Components/Readers/Mail', component: GmailDetailView } satisfies Meta;
export const Gmail = {
  render: () => <GmailDetailView detail={readerExamples.gmail} onAttachment={() => {}} onOpenExternal={() => {}} />,
};
export const AppleMail = {
  render: () => (
    <AppleMailDetailView detail={readerExamples.appleMail} onAttachment={() => {}} onOpenExternal={() => {}} />
  ),
};
export const Outlook = {
  render: () => (
    <OutlookMailDetailView detail={readerExamples.outlook} onAttachment={() => {}} onOpenExternal={() => {}} />
  ),
};
export const OutlookItemPreview = {
  render: () => (
    <OutlookMailDetailView
      detail={{
        ...readerExamples.outlook,
        attachments: [
          {
            id: 'item-preview',
            filename: 'Outlook preview - Planning notes.txt',
            kind: 'item',
            mimeType: 'text/plain',
            size: 1035,
            bytes: 1035,
            state: 'downloaded',
            error: null,
            link: null,
          },
        ],
      }}
      onAttachment={() => {}}
      onOpenExternal={() => {}}
    />
  ),
};
