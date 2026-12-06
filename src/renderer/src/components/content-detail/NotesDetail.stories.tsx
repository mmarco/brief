import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { AppleNotesDetailView } from './NotesDetail';
export default { title: 'Components/Readers/Notes', component: AppleNotesDetailView } satisfies Meta;
export const Notes = { render: () => <AppleNotesDetailView detail={readerExamples.notes} onOpenExternal={() => {}} /> };
