import type { LlmSettings } from './types/settings';
import type { PriorityContextSettings } from './types/priorities';
import type { FilePolicy } from './fileIndex';
export type SaveGroup = 'llm' | 'history' | 'vision' | 'key';
export interface ProviderSaveResult {
  saved: SaveGroup[];
  error?: SaveGroup | 'stale' | 'busy' | 'invalid';
  llm?: LlmSettings;
  history?: PriorityContextSettings;
}
export function visionVersion(policy: FilePolicy | null) {
  return JSON.stringify([policy?.vendor, policy?.model]);
}
