import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { GoogleDriveDetailView } from './GoogleDriveDetail';
export default { title: 'Components/Readers/GoogleDrive', component: GoogleDriveDetailView } satisfies Meta;
export const Drive = { render: () => <GoogleDriveDetailView detail={readerExamples.drive} /> };
