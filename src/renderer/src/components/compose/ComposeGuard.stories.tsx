import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { claimComposer, type ComposerHandle } from '../../lib/composeRegistry';
import { Button } from '../ui/button';
import { ComposeGuard } from './ComposeGuard';

function UnsavedNavigation(): JSX.Element {
  const navigate = useNavigate();
  useEffect(() => {
    const composer: ComposerHandle = {
      focus: () => {},
      composeId: () => 'storybook-unsaved',
      close: async () => 'unsaved',
      abandon: () => {},
    };
    const release = claimComposer('storybook-unsaved', composer, false);
    return () => {
      if (release) release();
    };
  }, []);
  return (
    <div style={{ padding: 16 }}>
      <ComposeGuard />
      <p>The fictional draft has changes that did not save.</p>
      <Button onClick={() => navigate('/story-leave')}>Go to another page</Button>
    </div>
  );
}

const meta = { title: 'Components/Compose/Navigation Guard', component: ComposeGuard } satisfies Meta<
  typeof ComposeGuard
>;
export default meta;
type Story = StoryObj;

export const UnsavedChanges: Story = { render: () => <UnsavedNavigation /> };
