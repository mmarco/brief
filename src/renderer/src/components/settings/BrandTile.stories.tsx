import type { Meta, StoryObj } from '@storybook/react-vite';
import { BrandTile } from './BrandTile';

const meta = { title: 'Components/Settings/BrandTile', component: BrandTile } satisfies Meta<typeof BrandTile>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { id: 'google', label: 'Google' } };
