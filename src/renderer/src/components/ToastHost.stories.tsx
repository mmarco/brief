import { useEffect } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { showToast } from '../lib/openInSource';
import { ToastHost } from './ToastHost';

function ToastExample({ action }: { action: boolean }): JSX.Element {
  useEffect(() => {
    const timer = window.setTimeout(
      () =>
        showToast(
          action
            ? { message: 'Message archived', action: { label: 'Undo', run: () => undefined }, durationMs: 60_000 }
            : { message: 'Changes saved', durationMs: 60_000 },
        ),
      0,
    );
    return () => window.clearTimeout(timer);
  }, [action]);
  return <ToastHost />;
}
const meta = {
  title: 'Components/Toast',
  component: ToastHost,
  parameters: { productionOwner: 'src/renderer/src/components/ToastHost.tsx' },
} satisfies Meta<typeof ToastHost>;
export default meta;
type Story = StoryObj<typeof meta>;
export const Status: Story = { render: () => <ToastExample action={false} /> };
export const WithAction: Story = { render: () => <ToastExample action /> };
