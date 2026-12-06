import type { Meta } from '@storybook/react-vite';
import { ConversationEntryView } from './ConversationRow';
import { useExpandedMessages } from '../../lib/useExpandedMessages';
import { threadHandlers } from '../../../preview/data/threads';
import { PEOPLE } from '../../../preview/data/cast';
export default { title: 'Components/contact-conversation/ConversationRow' } satisfies Meta;
export const Message = {
  loaders: [async () => ({ history: await threadHandlers.listContactInteractions!(PEOPLE.maya.id, { limit: 5 }) })],
  render: function Message(
    _: unknown,
    {
      loaded,
    }: { loaded: { history: Awaited<ReturnType<NonNullable<typeof threadHandlers.listContactInteractions>>> } },
  ) {
    const row = loaded.history.items[0]!;
    const expansion = useExpandedMessages(PEOPLE.maya.id);
    return (
      <ConversationEntryView
        entry={{ type: 'record', key: row.recordId, row, runStart: true, runEnd: true, provenanceStart: true }}
        context={{ contactName: 'Maya Chen', avatarUri: null, thumbnails: new Map(), onOpen: () => {}, expansion }}
      />
    );
  },
};
