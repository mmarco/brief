import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { AppleCalendarDetailView } from './AppleCalendarDetail';
export default { title: 'Components/Readers/AppleCalendar', component: AppleCalendarDetailView } satisfies Meta;
export const AppleCalendar = { render: () => <AppleCalendarDetailView detail={readerExamples.appleCalendar} /> };
