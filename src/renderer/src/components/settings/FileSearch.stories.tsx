import type { Meta, StoryObj } from '@storybook/react-vite';
import { FileSearchForm } from './FileSearch';
import { ActiveProvider, ProviderVisionForm } from './FileAnalysis';
const status = {
  policy: null,
  vendor: 'anthropic',
  available: true,
  vision: false,
  downloading: false,
  suggested: 'claude-haiku-4-5',
  semantic: true,
  files: 18,
  pages: 24,
  completed: 0,
  failed: 0,
  used: 0,
  message: '',
};
const meta = {
  title: 'Components/Settings/File search',
  component: FileSearchForm,
  args: { status, onRefresh: async () => {} },
} satisfies Meta<typeof FileSearchForm>;
export default meta;
export const Review: StoryObj<typeof meta> = {};
export const Provider: StoryObj<typeof meta> = {
  render: () => (
    <>
      <ActiveProvider vendor="anthropic" />
      <ProviderVisionForm
        vendor="anthropic"
        status={{
          ...status,
          policy: { paused: false, excluded: [], model: status.suggested, vendor: status.vendor, allowance: 1000 },
        }}
        disabled={false}
        onDraft={() => {}}
      />
    </>
  ),
};
export const Active: StoryObj<typeof meta> = {
  args: {
    status: {
      ...status,
      coverage: [
        {
          source: 'gmail',
          files: 18,
          complete: 8,
          local: 12,
          oldestLocal: Date.UTC(2026, 10, 15),
          provider: 6,
          oldest: Date.UTC(2026, 10, 19),
          oldestProvider: Date.UTC(2026, 10, 21),
          newestGap: Date.UTC(2026, 10, 24),
        },
      ],
      policy: { paused: false, vendor: 'anthropic', model: status.suggested, allowance: 200, excluded: [] },
      vision: true,
      used: 6,
      completed: 8,
      failed: 1,
    },
  },
};
export const CoverageBySource: StoryObj<typeof meta> = {
  ...Active,
  play: async ({ canvasElement }) => {
    canvasElement.querySelector('summary')?.click();
  },
};
export const EditLimit: StoryObj<typeof meta> = {
  ...Active,
  play: async ({ canvasElement }) => {
    Array.from(canvasElement.querySelectorAll('button'))
      .find((b) => b.textContent === 'Edit limit')
      ?.click();
  },
};
export const StaleCoverage: StoryObj<typeof meta> = { args: { ...Active.args, stale: true } };
