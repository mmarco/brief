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
