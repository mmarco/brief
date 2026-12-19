import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { WhatsappDetailView } from './WhatsappDetail';
export default { title: 'Components/Readers/Whatsapp', component: WhatsappDetailView } satisfies Meta;
export const Whatsapp = {
  render: () => <WhatsappDetailView detail={readerExamples.whatsapp} onAttachment={() => {}} />,
};

export const AttachmentOnly = {
  render: () => (
    <WhatsappDetailView
      detail={{ ...readerExamples.whatsapp, bodyMd: null, bodyStatus: 'source-empty' }}
      onAttachment={() => {}}
    />
  ),
};
