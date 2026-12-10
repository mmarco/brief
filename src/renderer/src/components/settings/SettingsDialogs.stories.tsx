import type { Meta } from '@storybook/react-vite';
import { SettingsDialogs } from './SettingsDialogs';
import { useSettingsActions } from '../../lib/useSettingsActions';
export default { title: 'Components/settings/SettingsDialogs' } satisfies Meta;
/** Connect of Messages without Full Disk Access. */
export const FullDiskAccess = {
  render: function FullDiskAccess() {
    const actions = useSettingsActions();
    return <SettingsDialogs actions={{ ...actions, pendingFdaConnect: true }} />;
  },
};
