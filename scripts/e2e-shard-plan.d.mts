export interface E2eShardPlan {
  version: number;
  inventory: string[];
  assignments: string[][];
  loads: number[];
  hash: string;
}
export interface PlaywrightListedTest {
  projectName: string;
}
export interface PlaywrightListedSpec {
  tests: PlaywrightListedTest[];
}
export interface PlaywrightListedSuite {
  file?: string;
  suites?: PlaywrightListedSuite[];
  specs?: PlaywrightListedSpec[];
}
export function filesFromPlaywrightList(value: unknown): string[];
export function buildShardPlan(inventory: string[], count: number, weights?: Record<string, number>): E2eShardPlan;
