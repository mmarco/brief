import { describe, expect, it } from 'vitest';
import { openAiDecide } from './openAiDecisions';
import { openRouterDecide } from './openRouterDecisions';
import { llmapiDecide } from '../providers/llmapi';
import { fakeDecisionApi } from './testing';
import { decisionStateBudget } from './types';
import { groundPriorityTarget } from '../../shared/node/groundPriorityTarget';

describe('grounded decision input', () => {
  it.each([openAiDecide, openRouterDecide, llmapiDecide])('asks about only the target in one call', async (client) => {
    const { requests, fetchImpl } = fakeDecisionApi(() => Response.json({ answers: [] }));
    const state = JSON.stringify({ earlier: ['Which feature?'], target: 'Who owns it?' });
    await client(
      { model: 'fixture', apiKey: 'fixture', fetchImpl },
      { state, questions: { p1: 'Decide scope', p2: 'Print PDFs' }, grounded: true },
      new AbortController().signal,
    );
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests[0]!.body)).toContain('ownership');
    expect(JSON.stringify(requests[0]!.body)).toContain('acknowledgment');
  });

  const turn = (text: string, n: number) => ({ itemId: String(n), text, outgoing: false });
  it('drops the oldest turn first, preserves the target and quotes message labels as data', () => {
    const target = 'Which one?';
    const newest = 'quoted "target"';
    const rows = [turn('x'.repeat(500), 1), turn(newest, 2)];
    const prepared = groundPriorityTarget(target, rows, 140);
    expect(JSON.parse(prepared.state)).toEqual({ earlier: [{ direction: 'incoming', text: newest }], target });
    expect(prepared.used.map((r) => r.itemId)).toEqual(['2']);
  });
  it('bounds a marked excerpt of the newest turn by encoded UTF-8 size', () => {
    const prepared = groundPriorityTarget('target', [turn('🚀'.repeat(200), 3)], 140);
    expect(Buffer.byteLength(prepared.state)).toBeLessThanOrEqual(140);
    expect(prepared.state).toContain('[excerpt]');
    expect(prepared.state).not.toMatch(/\\ud[89ab][0-9a-f]{2}/i);
    expect(groundPriorityTarget('target', [], 140).state).toBe('target');
    expect(groundPriorityTarget('target', [turn('abc', 3)], 2).state).toBe('target');
  });
  it('reserves room for the questions, response and provider envelope', () => {
    expect(decisionStateBudget('openrouter', { p: 'x'.repeat(190) })).toBeLessThan(
      decisionStateBudget('openrouter', { p: 'x' }),
    );
    expect(decisionStateBudget('openai', { p: 'x' })).toBeGreaterThan(2400);
  });
});
