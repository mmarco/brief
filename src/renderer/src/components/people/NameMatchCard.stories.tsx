import type { Meta, StoryObj } from '@storybook/react-vite';
import { userEvent } from 'storybook/test';
import { REVIEW_NAME_MATCH } from '../../../preview/data/people';
import { NameMatchCard } from './NameMatchCard';

const meta = {
  title: 'Components/People/NameMatchCard',
  component: NameMatchCard,
  args: { item: REVIEW_NAME_MATCH, onDone: () => {}, onSkip: () => {}, onChanged: () => {} },
} satisfies Meta<typeof NameMatchCard>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Comparison: Story = {};
export const SelectedPair: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(
      canvasElement.querySelector<HTMLInputElement>(`[data-contact-id="${REVIEW_NAME_MATCH.contactId}"] input`)!,
    );
    await userEvent.click(canvasElement.querySelector<HTMLInputElement>('[data-contact-id="maya-lin"] input')!);
  },
};
export const MergePreview: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(
      canvasElement.querySelector<HTMLInputElement>(`[data-contact-id="${REVIEW_NAME_MATCH.contactId}"] input`)!,
    );
    await userEvent.click(canvasElement.querySelector<HTMLInputElement>('[data-contact-id="maya-lin"] input')!);
    await userEvent.click(canvasElement.querySelector<HTMLButtonElement>('[data-testid="review-name-match-preview"]')!);
  },
};
