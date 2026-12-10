import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AiSettingsSection, LlmapiEffortSelect, LocalModelPanel } from './AiSettingsSection';
import { refreshAskReadiness } from '../lib/useAskReadiness';
import type { LocalAskModelStatus } from '../../../shared/web/localAskModels';
import type {
  AskBackendId,
  AskBackendReadiness,
  AskKeyStatus,
  AskModelList,
  KeyedAskBackendId,
  LlmapiEffort,
} from '../../../shared/web/askBackends';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from '../../../shared/web/types/settings';

const meta = {
  title: 'Components/AI settings',
  component: AiSettingsSection,
  parameters: { productionOwner: 'src/renderer/src/components/AiSettingsSection.tsx' },
  // Key statuses are read once per window: read them again for each story's handlers.
  beforeEach: () => {
    void refreshAskReadiness();
  },
} satisfies Meta<typeof AiSettingsSection>;
export default meta;
type Story = StoryObj<typeof meta>;

const settingsOn = (
  backend: AskBackendId,
  decisionModels: Partial<LlmSettings['decisionModels']> = {},
  matching: Partial<Pick<LlmSettings, 'priorityClassifier' | 'priorityMatchingConsent'>> = {},
): LlmSettings => ({
  ...DEFAULT_LLM_SETTINGS,
  ask: { ...DEFAULT_LLM_SETTINGS.ask, backend },
  decisionModels: { ...DEFAULT_LLM_SETTINGS.decisionModels, ...decisionModels },
  ...matching,
});
const keys = (saved: Partial<Record<KeyedAskBackendId, AskKeyStatus>>): AskBackendReadiness => {
  const keyStatus: Record<KeyedAskBackendId, AskKeyStatus> = {
    anthropic: 'missing',
    llmapi: 'missing',
    openrouter: 'missing',
    openai: 'missing',
    ...saved,
  };
  return {
    anthropic: keyStatus.anthropic === 'saved',
    llmapi: keyStatus.llmapi === 'saved',
    openrouter: keyStatus.openrouter === 'saved',
    openai: keyStatus.openai === 'saved',
    keyStatus,
  };
};
const models = (...ids: string[]): AskModelList => ({
  status: 'ok',
  models: ids.map((id) => ({ id, name: id, family: id.split(/[-/]/)[0] ?? id, deprecated: false })),
});

/** Ask uses OpenAI while both matching stages use OpenRouter with consent. */
export const OpenAiMatchingOn: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('openai', {}, { priorityMatchingConsent: true }),
      getAskBackendReadiness: () => keys({ openai: 'saved', openrouter: 'saved' }),
      getOpenAiModels: () => models('gpt-6-sol', 'gpt-6-luna'),
      getDecisionModels: () => models('gpt-6-luna'),
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** OpenAI matching with earlier Slack messages and sent replies enabled. */
export const OpenAiSlackHistoryOn: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('openai', {}, { priorityMatchingConsent: true }),
      getPriorityContextSettings: () => ({ historyEnabled: true, includeSentReplies: true, modeRevision: 2 }),
      getAskBackendReadiness: () => keys({ openai: 'saved', openrouter: 'saved' }),
      getOpenAiModels: () => models('gpt-6-sol', 'gpt-6-luna'),
      getDecisionModels: () => models('gpt-6-luna'),
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** Ask uses Anthropic while matching waits for its OpenRouter key and consent. */
export const AnthropicAskMatchingPaused: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('anthropic'),
      getAskBackendReadiness: () => keys({ anthropic: 'saved' }),
      getPriorityMatchingStatus: () => ({ state: 'no-key' }),
    },
  },
};

/** Mock 3: OpenRouter before its key is saved. */
export const OpenRouterNoKey: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('openrouter'),
      getAskBackendReadiness: () => keys({}),
      getOpenRouterModels: () => models('z-ai/glm-5.3', 'google/gemini-3.8-flash'),
      getDecisionModels: () => models('~typesafe/jev-latest', 'google/gemini-decision-1'),
      getPriorityMatchingStatus: () => ({ state: 'no-key' }),
    },
  },
};

/** OpenRouter reranks; Anthropic chat classifies after both keys and disclosure are accepted. */
export const AnthropicChatClassifier: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () =>
        settingsOn(
          'openai',
          {},
          {
            priorityClassifier: { provider: 'anthropic', kind: 'chat', model: 'claude-sonnet-5' },
            priorityMatchingConsent: true,
          },
        ),
      getAskBackendReadiness: () => keys({ openai: 'saved', openrouter: 'saved', anthropic: 'saved' }),
      getDecisionModels: () => models('~typesafe/jev-latest'),
      getOpenRouterStructuredModels: () => models('z-ai/glm-5.3'),
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

export const Setup: Story = { args: { section: 'setup' } };

function LocalModelExample(): JSX.Element {
  const [status, setStatus] = useState<LocalAskModelStatus>({
    state: 'not-downloaded',
    managed: true,
    progress: null,
    foundPath: null,
    error: null,
  });
  return (
    <LocalModelPanel
      status={status}
      disabled={false}
      onDownload={() =>
        setStatus({ ...status, state: 'downloading', progress: { done: 2_000_000_000, total: 4_000_000_000 } })
      }
      onCancel={() =>
        setStatus({ ...status, state: 'not-downloaded', progress: { done: 2_000_000_000, total: 4_000_000_000 } })
      }
      onUseFound={() =>
        setStatus({ ...status, state: 'verifying', progress: { done: 1_000_000_000, total: 4_000_000_000 } })
      }
      onStart={() => setStatus({ ...status, state: 'ready' })}
    />
  );
}
export const LocalModel: StoryObj = { render: () => <LocalModelExample /> };

function EffortExample(): JSX.Element {
  const [effort, setEffort] = useState<LlmapiEffort | null>('medium');
  return (
    <LlmapiEffortSelect
      model="preview-reasoning-model"
      value={effort}
      list={{
        status: 'ok',
        models: [
          {
            id: 'preview-reasoning-model',
            name: 'Reasoning model',
            family: 'Preview',
            deprecated: false,
            reasoningLevels: ['low', 'medium', 'high'],
          },
        ],
      }}
      disabled={false}
      onEffort={setEffort}
    />
  );
}
export const ReasoningEffort: StoryObj = { render: () => <EffortExample /> };
