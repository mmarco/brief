import type { Meta } from '@storybook/react-vite';
import { TeamsImportChoices } from './TeamsImportChoices';

const key = '11111111-1111-1111-1111-111111111111:ada@contoso.test';
const actions = {
  getTeamsImportSettings: async () => ({ windowDays: 365, selected: ['chat-1'] }),
  setTeamsImportWindow: async (_account: string, days: number) => ({ windowDays: days, selected: ['chat-1'] }),
  setTeamsImportChoice: async (_account: string, id: string, selected: boolean) => ({
    windowDays: 365,
    selected: selected ? ['chat-1', id] : [],
  }),
};

export default { title: 'Components/settings/TeamsImportChoices' } satisfies Meta;

export const SavedConversationChoices = {
  render: () => <TeamsImportChoices accountKey={key} actions={actions} />,
  parameters: {
    briefHandlers: {
      readTeamsView: () => ({
        accounts: [{ key, address: 'ada@contoso.test' }],
        conversations: [
          { account: key, id: 'chat-1', name: 'Ada', kind: 'direct' },
          { account: key, id: 'channel-1', name: 'Engineering', kind: 'channel' },
        ],
        messages: [],
        more: false,
        older: false,
      }),
    },
  },
  play: async ({ canvasElement }: { canvasElement: HTMLElement }) => {
    canvasElement.querySelector('button')?.click();
  },
};
