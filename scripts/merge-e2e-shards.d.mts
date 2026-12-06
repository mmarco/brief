import type { E2eShardPlan } from './e2e-shard-plan.mjs';
export function validateZip(bytes: Buffer): void;
export function validateReportCoverage(report: unknown, listing: unknown, files: string[]): void;
export function validateShardSet(
  directories: string[],
  expected: { runId: string; revision: string; inventory?: string[] },
): { blobs: string[]; plan: E2eShardPlan };
export function main(args?: string[]): number;
