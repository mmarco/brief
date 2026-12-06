import type { Meta } from '@storybook/react-vite';
import { readerExamples } from '../../../preview/data/readerExamples';
import { GoogleCalendarDetailView } from './CalendarDetail';
export default { title: 'Components/Readers/Calendar', component: GoogleCalendarDetailView } satisfies Meta;
export const GoogleCalendar = {
  render: () => <GoogleCalendarDetailView detail={readerExamples.googleCalendar} onOpenExternal={() => {}} />,
};
