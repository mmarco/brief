import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { ObsidianDetailView } from './ObsidianDetail';
export default { title: 'Components/Readers/Obsidian', component: ObsidianDetailView } satisfies Meta;
export const Obsidian = {
  render: () => <ObsidianDetailView detail={readerExamples.obsidian} onOpenRecord={() => {}} onAttachment={() => {}} />,
};
