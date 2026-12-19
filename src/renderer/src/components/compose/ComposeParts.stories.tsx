import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ComposeConflict } from './ComposeConflict';
import { ComposeLeavePrompt } from './ComposeLeavePrompt';
import { ComposerActions, ComposerFormatRow, composerControlMeta, type ComposerControl } from './ComposerControls';
import { EmailBodyEditor } from './EmailBodyEditor';
import { RecipientField } from './RecipientField';

const meta = { title: 'Components/Compose/Editor Parts' } satisfies Meta;
export default meta;
type Story = StoryObj;

export const RecipientChips: Story = {
  parameters: {
    briefHandlers: {
      emailRecipientSuggestions: () => [
        { address: 'maya@northwind.example', name: 'Maya Chen', contactId: null, kind: 'person' },
      ],
    },
  },
  render: () => {
    function Example(): JSX.Element {
      const [value, setValue] = useState('Maya Chen <maya@northwind.example>');
      return (
        <div style={{ width: 580 }}>
          <RecipientField
            id="story-recipient"
            label="To"
            name="to"
            value={value}
            onChange={setValue}
            suggest={async () => [
              { address: 'jonas@northwind.example', name: 'Jonas Berg', contactId: null, kind: 'person' },
            ]}
          />
        </div>
      );
    }
    return <Example />;
  },
};

export const RecipientLoading: Story = {
  render: () => (
    <RecipientField id="story-recipient-loading" label="To" name="to" value="" onChange={() => {}} loading />
  ),
};

export const RichBody: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [markdown, setMarkdown] = useState(
        'Hi Maya,\n\n**Atlas review** is ready for Thursday. Read the [agenda](https://example.com/agenda).',
      );
      return (
        <div style={{ maxWidth: 680 }}>
          <EmailBodyEditor markdown={markdown} onChange={setMarkdown} readOnly={false} />
        </div>
      );
    }
    return <Example />;
  },
};

export const InvalidBody: Story = {
  render: () => (
    <div style={{ maxWidth: 680 }}>
      <EmailBodyEditor markdown="" onChange={() => {}} readOnly={false} error="Add a message before you send." />
    </div>
  ),
};

export const DraftConflict: Story = {
  render: () => (
    <ComposeConflict
      kind="changed"
      hasUnsavedChanges
      onLoadProviderVersion={() => {}}
      onKeepBriefSeparate={() => {}}
      onCheckAgain={() => {}}
    />
  ),
};
export const UnknownOutcome: Story = {
  render: () => (
    <ComposeConflict
      kind="unknown"
      hasUnsavedChanges={false}
      onLoadProviderVersion={() => {}}
      onKeepBriefSeparate={() => {}}
      onCheckAgain={() => {}}
    />
  ),
};

export const UnsavedLeavePrompt: Story = {
  render: () => <ComposeLeavePrompt open onKeepEditing={() => {}} onLeave={() => {}} />,
};

export const FormattingControls: Story = {
  render: () => {
    function Example(): JSX.Element {
      const [active, setActive] = useState('');
      const controls: ComposerControl[] = (['bold', 'italic', 'quote'] as const).map((id) => ({
        id,
        ...composerControlMeta(id, 'slack'),
        pressed: active === id,
        onActivate: () => setActive(id),
      }));
      return <ComposerFormatRow controls={controls} label="Format message" />;
    }
    return <Example />;
  },
};

export const ActionControls: Story = {
  render: () => (
    <ComposerActions
      controls={[
        { id: 'emoji', ...composerControlMeta('emoji', 'slack'), onActivate: () => {} },
        {
          id: 'attach',
          ...composerControlMeta('attach', 'slack'),
          disabled: 'Files are unavailable for Slack',
          onActivate: () => {},
        },
      ]}
    />
  ),
};
