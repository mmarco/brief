import type { Meta, StoryObj } from '@storybook/react-vite';
import { DrilldownLink, RootLink, RootNavLink } from './NavigationLink';

const meta = {
  title: 'Components/Navigation links',
  parameters: { productionOwner: 'src/renderer/src/components/NavigationLink.tsx' },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
export const Root: Story = { render: () => <RootLink to="/inbox">Inbox</RootLink> };
export const Drilldown: Story = {
  render: () => <DrilldownLink to="/people/fictional-contact">Alex Rivera</DrilldownLink>,
};
export const ActiveNavigation: Story = { render: () => <RootNavLink to="/inbox">Inbox</RootNavLink> };
