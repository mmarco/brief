import type { E2eShardPlan } from './e2e-shard-plan.mjs';
export interface ShardPlan {
  args: string[];
  output: string;
  runId: string;
  index: number;
  count: number;
  shardPlan: E2eShardPlan;
}

export function planShard(
  args: string[],
  root: string,
  inventory: string[],
  weights?: Record<string, number>,
): ShardPlan;
export function prepareShardOutput(plan: ShardPlan): void;
export function committedRevision(root: string): string;
export function listGateFiles(root: string): string[];
export function listGateInventory(root: string): unknown;
export function main(args?: string[]): number;
