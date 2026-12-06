import type { Meta, StoryObj } from '@storybook/react-vite';
import { AssistantDockResizer } from './AssistantDockResizer';

const meta = { title: 'Components/Ask/Dock Resize Handle', component: AssistantDockResizer } satisfies Meta<
  typeof AssistantDockResizer
>;
export default meta;
type Story = StoryObj;

export const KeyboardResizable: Story = {
  render: () => (
    <div className="shell__main" style={{ position: 'relative', width: 640, height: 360 }}>
      <aside
        id="assistant-dock"
        style={{
          position: 'absolute',
          right: 0,
          width: 320,
          height: '100%',
          borderLeft: '1px solid var(--brief-line)',
        }}
      >
        <AssistantDockResizer />
        <div style={{ padding: 16 }}>Assistant</div>
      </aside>
    </div>
  ),
};
