import type { Meta } from '@storybook/react-vite';
import { SettingsDialogs } from './SettingsDialogs';
import { useSettingsActions } from '../../lib/useSettingsActions';
export default { title: 'Components/settings/SettingsDialogs' } satisfies Meta;
export const PermissionExplainer = {
  render: function PermissionExplainer() {
    const actions = useSettingsActions();
    return <SettingsDialogs actions={{ ...actions, pendingContactsConnect: 'apple-contacts' }} />;
  },
};
