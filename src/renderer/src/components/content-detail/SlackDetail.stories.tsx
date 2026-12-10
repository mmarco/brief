import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { SlackDetailView } from './SlackDetail';
export default { title: 'Components/Readers/Slack', component: SlackDetailView } satisfies Meta;
export const Slack = {
  parameters: { briefHandlers: { attachmentAction: async () => undefined } },
  render: () => (
    <SlackDetailView
      detail={readerExamples.slack}
      onAttachment={() => {}}
      onOpenExternal={() => {}}
      onOpenRecord={() => {}}
    />
  ),
};
