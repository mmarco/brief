import type { Meta, StoryObj } from '@storybook/react-vite';
import { IconButton } from './button';
import { Icon } from './Icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from './tooltip';

const meta = {
  title: 'Shared controls/Tooltip',
  component: Tooltip,
  parameters: { productionOwner: 'src/renderer/src/components/ui/tooltip.tsx' },
} satisfies Meta<typeof Tooltip>;
export default meta;
type Story = StoryObj<typeof meta>;
export const HelpText: Story = {
  render: () => (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <IconButton label="More information">
            <Icon name="info" />
          </IconButton>
        </TooltipTrigger>
        <TooltipContent>More information</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  ),
};
