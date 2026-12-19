import { Button } from './ui/button';
import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { AiSettingsSection, AskBackendEntry, LlmapiEffortSelect } from './AiSettingsSection';
import { refreshAskReadiness } from '../lib/useAskReadiness';
import { OLLAMA_STORY_NOT_RUNNING, OLLAMA_STORY_RUNNING } from '../../preview/data/settings';
import type {
  AskBackendId,
  AskBackendReadiness,
  AskKeyStatus,
  AskModelList,
  KeyedAskBackendId,
  LlmapiEffort,
  LlmapiModelList,
} from '../../../shared/web/askBackends';
import { DEFAULT_LLM_SETTINGS, type LlmSettings } from '../../../shared/web/types/settings';

/**
 * One story per page of the approved Subframe canvas "AI provider · one vendor unlocks its options"
 * (simplify-ai-provider-settings 5.3): OpenRouter (default), Claude, OpenAI, Ollama running, Ollama not running and
 * LLM API. Each vendor has its key saved, matching on and consent given, as the designs show.
 */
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

export const PreviewBeforeActivation: Story = {
  render: () => (
    <AskBackendEntry
      ask={settingsOn('openrouter').ask}
      activeVendor="openai"
      saveControl={
        <Button type="button" size="compact" disabled>
          Save
        </Button>
      }
      disabled={false}
      llmapiModels={null}
      readiness={keys({ openai: 'saved' })}
      onBackend={() => {}}
      onActivate={() => {}}
      onEffort={() => {}}
      onModel={() => {}}
    />
  ),
};

const settingsOn = (backend: AskBackendId, extra: Partial<LlmSettings> = {}): LlmSettings => ({
  ...DEFAULT_LLM_SETTINGS,
  ask: { ...DEFAULT_LLM_SETTINGS.ask, backend },
  ...extra,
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
const llmapiModels: LlmapiModelList = {
  status: 'ok',
  models: [
    { id: 'gpt-6-sol', name: 'gpt-6-sol', family: 'gpt', deprecated: false, reasoningLevels: ['none', 'low', 'high'] },
    { id: 'gpt-6-luna', name: 'gpt-6-luna', family: 'gpt', deprecated: false, reasoningLevels: ['none', 'low'] },
  ],
};
const history = { historyEnabled: true, includeSentReplies: true, modeRevision: 1 };

/** Page 1: OpenRouter, the default vendor, with its two links, the Shortlist model and the grouped Matching model. */
export const OpenRouterDefault: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('openrouter'),
      getAskBackendReadiness: () => keys({ openrouter: 'saved' }),
      getOpenRouterModels: () => models('nvidia/nemotron-3.5-lightning:free', 'z-ai/glm-5.3'),
      getDecisionModels: () => models('~typesafe/jev-latest', 'google/gemini-decision-1'),
      getOpenRouterStructuredModels: () => models('z-ai/glm-5.3'),
      getPriorityContextSettings: () => history,
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** Page 2: Claude, with one Anthropic key, the Claude model lists and no shortlist. */
export const Claude: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('anthropic'),
      getAskBackendReadiness: () => keys({ anthropic: 'saved' }),
      getPriorityContextSettings: () => history,
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** Page 3: OpenAI, with its account's chat models for Ask and its decision models for matching. */
export const OpenAi: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('openai'),
      getAskBackendReadiness: () => keys({ openai: 'saved' }),
      getOpenAiModels: () => models('gpt-6-sol', 'gpt-6-luna'),
      getDecisionModels: () => models('gpt-6-luna'),
      getPriorityContextSettings: () => history,
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

export const OpenAiTeamsHistoryOn: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('openai'),
      getAskBackendReadiness: () => keys({ openai: 'saved' }),
      getOpenAiModels: () => models('gpt-6-sol', 'gpt-6-luna'),
      getDecisionModels: () => models('gpt-6-luna'),
      getPriorityContextSettings: () => ({
        ...history,
        teamsHistoryEnabled: true,
        teamsIncludeSentReplies: true,
        teamsModeRevision: 2,
      }),
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** Page 4: Ollama runs on this Mac; both lists offer the installed models and no key or consent shows. */
export const OllamaRunning: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('ollama'),
      getAskBackendReadiness: () => keys({}),
      getOllamaCatalog: () => OLLAMA_STORY_RUNNING,
      ollamaAppInstalled: () => true,
      getPriorityContextSettings: () => history,
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** Page 5: Ollama is installed but not running; both lists keep the saved model and wait. */
export const OllamaNotRunning: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () =>
        settingsOn('ollama', {
          ask: {
            ...DEFAULT_LLM_SETTINGS.ask,
            backend: 'ollama',
            models: { ...DEFAULT_LLM_SETTINGS.ask.models, ollama: 'qwen3:14b' },
          },
          matchingModels: { ...DEFAULT_LLM_SETTINGS.matchingModels, ollama: 'qwen3:14b' },
        }),
      getAskBackendReadiness: () => keys({}),
      getOllamaCatalog: () => OLLAMA_STORY_NOT_RUNNING,
      ollamaAppInstalled: () => true,
      getPriorityContextSettings: () => history,
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** Page 6: LLM API, with the gateway's models, the reasoning effort and its decision models. */
export const LlmApi: Story = {
  parameters: {
    briefHandlers: {
      getLlmSettings: () => settingsOn('llmapi'),
      getAskBackendReadiness: () => keys({ llmapi: 'saved' }),
      getLlmapiModels: () => llmapiModels,
      getDecisionModels: () => models('jev-latest'),
      getPriorityContextSettings: () => history,
      getPriorityMatchingStatus: () => ({ state: 'idle' }),
    },
  },
};

/** First-run Setup shows only the vendor row, its disclosure and its key. */
export const Setup: Story = { args: { section: 'setup' } };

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
async function stageEdit({ canvasElement }: { canvasElement: HTMLElement }) {
  const input = canvasElement.querySelector<HTMLInputElement>('[data-testid="ai-priority-consent"]');
  input?.click();
}
export const UnsavedChanges: Story = { ...OpenRouterDefault, play: stageEdit };
export const SaveFailed: Story = {
  parameters: {
    briefHandlers: {
      ...OpenRouterDefault.parameters?.briefHandlers,
      saveProviderSettings: async () => ({ saved: [], error: 'llm' }),
    },
  },
  play: async (context) => {
    await stageEdit(context);
    context.canvasElement.querySelector<HTMLButtonElement>('[data-testid="ai-provider-save"]')?.click();
  },
};
export const CompactToolbar: Story = {
  ...OpenRouterDefault,
  decorators: [
    (Story) => (
      <div style={{ width: 330, maxHeight: 520, overflow: 'auto' }}>
        <Story />
      </div>
    ),
  ],
};
