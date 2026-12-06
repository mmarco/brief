export interface Selection {
  full: boolean;
  specs: string[];
}
export type Runner = (command: string, args: string[], options?: object) => { status: number | null; stdout?: string };
export function planTargetedRuns(selection: Selection, workers?: number): string[][];
export function runTargeted(args?: string[], run?: Runner): number;
