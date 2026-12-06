import type { Meta, StoryObj } from '@storybook/react-vite';
import { BriefBlock, ChatTurn, CitePill, ToolActivityChoicesProvider } from './AnswerPresentation';

const meta = { title: 'Components/Ask/Answer Presentation' } satisfies Meta;
export default meta;
type Story = StoryObj;

export const AnswerFrame: Story = {
  render: () => (
    <ToolActivityChoicesProvider>
      <ol className="ask-thread">
        <ChatTurn role="answer" messageId="storybook-answer">
          <BriefBlock id="storybook-answer" status="complete">
            <p>
              Maya recommended a quieter Inbox and clearer priority groups.{' '}
              <CitePill number={1} title="Atlas review notes" href="/content/storybook-record" />
            </p>
          </BriefBlock>
        </ChatTurn>
      </ol>
    </ToolActivityChoicesProvider>
  ),
};

export const UnavailableCitation: Story = {
  render: () => <CitePill number={1} title="Source no longer available" href={null} />,
};
