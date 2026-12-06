import type { Meta } from '@storybook/react-vite';
import { ConversationSection } from './ConversationSection';
import { useExpandedMessages } from '../../lib/useExpandedMessages';
import { threadHandlers } from '../../../preview/data/threads';
import { PEOPLE } from '../../../preview/data/cast';
export default { title: 'Components/contact-conversation/ConversationSection' } satisfies Meta;
export const Timeline = {
  loaders: [async () => ({ history: await threadHandlers.listContactInteractions!(PEOPLE.maya.id, { limit: 12 }) })],
  render: function Timeline(
    _: unknown,
    {
      loaded,
    }: { loaded: { history: Awaited<ReturnType<NonNullable<typeof threadHandlers.listContactInteractions>>> } },
  ) {
    const expansion = useExpandedMessages(PEOPLE.maya.id);
    const rows = loaded.history.items;
    return (
      <div style={{ height: 600 }}>
        <ConversationSection
          pages={{
            rows,
            cursors: [null],
            loaded: true,
            error: null,
            hasOlder: false,
            loadingOlder: false,
            olderError: null,
            added: 0,
            loadOlder: () => {},
            retry: () => {},
            refresh: () => {},
          }}
          counts={{ gmail: rows.length }}
          total={rows.length}
          filter={null}
          onFilter={() => {}}
          context={{ contactName: 'Maya Chen', avatarUri: null, thumbnails: new Map(), onOpen: () => {}, expansion }}
          clock={{ now: Date.now(), timeZone: 'America/New_York' }}
          onRange={() => {}}
        />
      </div>
    );
  },
};
