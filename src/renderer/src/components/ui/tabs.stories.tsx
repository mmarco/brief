import type { Meta, StoryObj } from '@storybook/react-vite';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs';

const meta = {
  title: 'Shared controls/Tabs',
  component: Tabs,
  parameters: { productionOwner: 'src/renderer/src/components/ui/tabs.tsx' },
} satisfies Meta<typeof Tabs>;
export default meta;
type Story = StoryObj<typeof meta>;
export const SegmentedPanels: Story = {
  render: () => (
    <Tabs defaultValue="topic">
      <TabsList>
        <TabsTrigger value="topic">Topic</TabsTrigger>
        <TabsTrigger value="files">Files</TabsTrigger>
      </TabsList>
      <TabsContent value="topic">
        <p>Topic details</p>
      </TabsContent>
      <TabsContent value="files">
        <p>2 files</p>
      </TabsContent>
    </Tabs>
  ),
};
export const ScopePanels: Story = {
  render: () => (
    <Tabs defaultValue="all">
      <TabsList variant="scope">
        <TabsTrigger value="all">All</TabsTrigger>
        <TabsTrigger value="mail">Mail</TabsTrigger>
      </TabsList>
      <TabsContent value="all">All records</TabsContent>
      <TabsContent value="mail">Mail records</TabsContent>
    </Tabs>
  ),
};
