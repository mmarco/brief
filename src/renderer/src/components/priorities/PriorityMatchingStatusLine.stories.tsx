import type { Meta, StoryObj } from '@storybook/react-vite';
import { PriorityMatchingStatusLine } from './PriorityMatchingStatusLine';

const meta = {
  title: 'Components/Priorities/PriorityMatchingStatusLine',
  component: PriorityMatchingStatusLine,
} satisfies Meta<typeof PriorityMatchingStatusLine>;
export default meta;
export const Example: StoryObj<typeof meta> = { args: { status: { state: 'matching', done: 3, total: 12 } } };
/** OpenRouter only: the Shortlist model ranks before matching. */
export const Ranking: StoryObj<typeof meta> = { args: { status: { state: 'ranking', done: 2, total: 6 } } };
export const RankingLimit: StoryObj<typeof meta> = { args: { status: { state: 'ranking-limit' } } };
export const Unavailable: StoryObj<typeof meta> = {
  args: { status: { state: 'unavailable', provider: 'anthropic' } },
};
/** Ollama is the vendor, nothing is saved for matching and Ollama is not running: matching waits for it. */
export const OllamaWaiting: StoryObj<typeof meta> = {
  args: { status: { state: 'unavailable', provider: 'ollama' } },
};
/** Paused: the vendor did not answer (also Ollama stopping during a run). */
export const Paused: StoryObj<typeof meta> = { args: { status: { state: 'paused' } } };
