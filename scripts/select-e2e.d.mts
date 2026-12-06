export interface SpecIndex {
  specs: Array<{ path: string; content: string }>;
  appSource: string;
  helpers?: Record<string, string>;
}

export interface DiffText {
  [file: string]: { patch: string; content: string };
}

export interface E2eSelection {
  full: boolean;
  specs: string[];
  reasons: Record<string, string[]>;
}

export function selectE2e(changedFiles: string[], diffText: DiffText, specIndex: SpecIndex): E2eSelection;
export function createSpecIndex(root?: string): SpecIndex;
