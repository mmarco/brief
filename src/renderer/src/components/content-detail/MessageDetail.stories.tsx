import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { ImessageDetailView } from './MessageDetail';
export default { title: 'Components/Readers/Message', component: ImessageDetailView } satisfies Meta;
export const Imessage = {
  render: () => <ImessageDetailView detail={readerExamples.imessage} onAttachment={() => {}} />,
};
