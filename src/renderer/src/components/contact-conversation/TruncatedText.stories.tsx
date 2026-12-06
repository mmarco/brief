import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { TruncatedText } from './TruncatedText';

const meta = {
  title: 'Components/Contact-conversation/TruncatedText',
  component: TruncatedText,
} satisfies Meta<typeof TruncatedText>;
export default meta;
type Story = StoryObj;

function ExpandableExample(): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  return (
    <div style={{ maxWidth: 520 }}>
      <TruncatedText
        text="Maya shared the revised notes for the roadmap review. The product team will confirm the launch date after the design review."
        dialect="literal"
        lines={4}
        excerptTruncated
        expanded={expanded}
        full={{
          state: 'ready',
          text: 'Maya shared the revised notes for the roadmap review. The product team will confirm the launch date after the design review. Please add comments to the document by Thursday so the team can settle the open questions before Friday.',
        }}
        onToggle={() => setExpanded((current) => !current)}
        href="/content/preview-gmail-roadmap"
        onOpen={() => undefined}
      />
    </div>
  );
}

export const Example: Story = { render: () => <ExpandableExample /> };

function EmailExample(): JSX.Element {
  const [opened, setOpened] = useState(false);
  return (
    <div style={{ maxWidth: 520 }}>
      <TruncatedText
        text="The roadmap review moves to 3 pm. Please see the agenda in the email."
        dialect="literal"
        lines={4}
        excerptTruncated={false}
        expanded={false}
        full={undefined}
        onToggle={() => undefined}
        href="/content/preview-gmail-roadmap"
        onOpen={() => undefined}
        onShowEmail={() => setOpened(true)}
      />
      {opened && <p role="status">Email selected for the contact reader.</p>}
    </div>
  );
}

export const EmailLink: Story = { render: () => <EmailExample /> };
