import type { Meta } from '@storybook/react-vite';
import type { TeamsDetail } from '../../../../shared/web/sourceInspection';
import { teamsMessage } from '../../../preview/data/chatExamples';
import { TeamsDetailView } from './TeamsDetail';

export default { title: 'Components/Readers/Teams', component: TeamsDetailView } satisfies Meta;
const post = teamsMessage().detail as TeamsDetail;

/** A received channel post in Content: its conversation facts, then the body. */
export const ChannelPost = { render: () => <TeamsDetailView detail={post} /> };

/** The user's own reply to a channel post: Sent, and the Thread fact. */
export const ThreadReply = {
  render: () => (
    <TeamsDetailView detail={{ ...post, direction: 'outgoing', parent: 'post', bodyMd: 'Let’s group them by task.' }} />
  ),
};
