import { useRef } from 'react';
import type { Meta } from '@storybook/react-vite';
import { SlackMentionPicker } from './SlackMentionPicker';
import { discussionHandlers } from '../../../preview/data/chatExamples';
export default {
  title: 'Components/Chat/Slack mention picker',
  component: SlackMentionPicker,
  parameters: { briefHandlers: discussionHandlers },
} satisfies Meta<typeof SlackMentionPicker>;
export const Suggestions = {
  render: function Suggestions() {
    const textarea = useRef<HTMLTextAreaElement>(null);
    return (
      <>
        <textarea aria-label="Message" ref={textarea} defaultValue="@may" />
        <SlackMentionPicker
          textarea={textarea}
          accountId="preview-slack"
          query="may"
          onChoose={(person) => {
            if (textarea.current) textarea.current.value = '@' + person.label;
          }}
          onDismiss={() => {}}
        />
      </>
    );
  },
};
