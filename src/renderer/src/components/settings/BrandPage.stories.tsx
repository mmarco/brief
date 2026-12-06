import type { Meta } from '@storybook/react-vite';
import { BrandPage } from './BrandPage';
import { useSettingsActions } from '../../lib/useSettingsActions';
import { brandViews } from '../../lib/settingsBrands';
export default { title: 'Components/settings/BrandPage' } satisfies Meta;
export const GoogleAccount = {
  render: function GoogleAccount() {
    const actions = useSettingsActions();
    const brand = brandViews(actions.statuses).find((b) => b.id === 'google')!;
    return <BrandPage brand={brand} actions={actions} />;
  },
};
