import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import type { AskBackendReadiness } from '../../../../shared/web/askBackends';
import { AskComposer } from './AskComposer';

function Example({
  initial = '',
  streaming = false,
  busy = false,
  error = null,
  readiness = null,
}: {
  initial?: string;
  streaming?: boolean;
  busy?: boolean;
  error?: string | null;
  readiness?: AskBackendReadiness | null;
}): JSX.Element {
  const [value, setValue] = useState(initial);
  const [answering, setAnswering] = useState(streaming);
  const [sent, setSent] = useState('');
  return (
    <div style={{ width: 'min(100%, 640px)', padding: 16 }}>
      <AskComposer
        value={value}
        onChange={setValue}
        onSend={() => {
          setSent(value);
          setAnswering(true);
        }}
        onStop={() => setAnswering(false)}
        streaming={answering}
        busy={busy}
        readiness={readiness}
        placeholder="Ask about your records…"
        error={error}
      />
      {sent && <p className="muted">Question sent: {sent}</p>}
    </div>
  );
}

const meta = {
  title: 'Components/Ask/Ask Composer',
  component: AskComposer,
} satisfies Meta<typeof AskComposer>;
export default meta;
type Story = StoryObj;

export const Empty: Story = { render: () => <Example /> };
export const DraftQuestion: Story = { render: () => <Example initial="What changed in the Atlas plan this week?" /> };
export const Streaming: Story = { render: () => <Example initial="Summarize Maya's feedback" streaming /> };
export const Error: Story = {
  render: () => <Example initial="Show the decision" error="The answer could not start. Try again." />,
};
export const WaitingToSend: Story = { render: () => <Example initial="What changed in the plan?" busy /> };
export const MissingCloudKey: Story = {
  render: () => (
    <Example
      initial="What changed in the plan?"
      readiness={{
        anthropic: false,
        llmapi: false,
        openrouter: false,
        openai: false,
        keyStatus: { anthropic: 'missing', llmapi: 'missing', openrouter: 'missing', openai: 'missing' },
      }}
    />
  ),
};
