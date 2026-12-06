import { describe, expect, it } from 'vitest';
import { sampleQuestions, scopedQuestions, selectSampleAnswer } from './ask';
import { createWorkspace } from './workspace';

const workspace = createWorkspace();
const annaId = workspace.contacts.find((contact) => contact.displayName === 'Anna Lopez')!.id;

describe('prepared Ask', () => {
  it('supports topic-only, contact-only and contact-topic questions with different evidence', () => {
    const topic = selectSampleAnswer(workspace, 'What was the Q3 paid tier decision?');
    const person = selectSampleAnswer(workspace, 'What is the latest with Anna?', annaId);
    const combined = selectSampleAnswer(workspace, 'What is the latest with Anna on Q3 pricing?', annaId);
    expect(topic?.recordIds.length).toBeGreaterThan(1);
    expect(person?.recordIds.length).toBeGreaterThan(1);
    expect(combined?.recordIds.length).toBeGreaterThan(1);
    expect(new Set([topic?.text, person?.text, combined?.text]).size).toBe(3);
    expect(combined?.recordIds.every((id) => workspace.recordContacts[id]?.includes(annaId))).toBe(true);
  });

  it('grounds rollout and renewal answers in separate source records', () => {
    const rollout = selectSampleAnswer(workspace, 'Why was the on-call rollout paused?');
    const renewal = selectSampleAnswer(workspace, 'Who owns GTM for the legacy refund window?');
    expect(rollout?.recordIds).toEqual(expect.arrayContaining(['sandbox-migration-slack', 'sandbox-migration-email']));
    expect(renewal?.recordIds).toEqual(expect.arrayContaining(['sandbox-refund-outlook', 'sandbox-refund-slack']));
    expect(rollout?.text).toContain('{{cite:content:sandbox-migration-slack}}');
    expect(renewal?.text).toContain('{{cite:content:sandbox-refund-outlook}}');
  });

  it('offers examples for a question outside the prepared set', () => {
    expect(selectSampleAnswer(workspace, 'What is the weather in London?')).toBeNull();
    expect(selectSampleAnswer(workspace, 'What is Anna’s home address?')).toBeNull();
    expect(selectSampleAnswer(workspace, 'Predict pricing for 2029')).toBeNull();
    expect(sampleQuestions.length).toBeGreaterThanOrEqual(3);
  });

  it('offers a Today synthesis and a useful question for each Contact', () => {
    const today = selectSampleAnswer(workspace, 'What needs my attention today?');
    expect(today?.recordIds).toEqual(
      expect.arrayContaining(['sandbox-pricing-anna-slack', 'sandbox-migration-slack', 'sandbox-refund-outlook']),
    );
    for (const contact of workspace.contacts) {
      const questions = scopedQuestions(workspace, contact.id);
      expect(questions.length).toBeGreaterThan(0);
      for (const question of questions) {
        const result = selectSampleAnswer(workspace, question, contact.id);
        expect(result, question).not.toBeNull();
        expect(result?.recordIds.every((id) => workspace.recordContacts[id]?.includes(contact.id))).toBe(true);
      }
    }
  });

  it('answers Anna priority questions and keeps Contact scope on Anna', () => {
    const answer = selectSampleAnswer(workspace, 'Which priorities need Anna’s input?');
    expect(answer?.recordIds).toEqual(expect.arrayContaining(['sandbox-pricing-anna-email', 'sandbox-offsite-event']));
    expect(scopedQuestions(workspace, annaId)).toContain('Which priorities need Anna’s input?');
    const samId = workspace.contacts.find((contact) => contact.displayName === 'Sam Rivera')!.id;
    expect(selectSampleAnswer(workspace, 'What was the Q3 paid tier decision?', samId)).toBeNull();
    expect(selectSampleAnswer(workspace, 'Why was the on-call rollout paused?', annaId)).toBeNull();
  });
});
