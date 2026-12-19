import { expect, it } from 'vitest';
import { fileMatchForTool, filePageForTool } from './files';
import type { FileEvidence } from '../../shared/web/fileIndex';

const file: FileEvidence = {
  id: 'added:a',
  revision: 'r2',
  page: 2,
  pageCount: 4,
  title: 'Agenda.pdf',
  source: 'added',
  recordId: null,
  accountId: null,
  snippet: 'itinerary',
  matchedBy: 'visual',
  pages: [2, 3],
  nativeText: 'native '.repeat(1000),
  ocr: 'ocr '.repeat(1000),
  description: 'describe '.repeat(1000),
  model: 'local',
  status: 'partial',
};

it('reports a bounded match with its exact page citation', () => {
  const match = fileMatchForTool(file);
  expect(match.cite).toBe('{{cite:file:added%3Aa:r2:2}}');
  expect(match.snippet).toBe('itinerary');
  expect(match.pages).toEqual([2, 3]);
  expect(match).not.toHaveProperty('key');
});

it('bounds full page evidence and names incomplete coverage', () => {
  const page = filePageForTool(file);
  expect(page.nativeText.length).toBeLessThanOrEqual(4000);
  expect(page.ocr.length).toBeLessThanOrEqual(4000);
  expect(page.description.length).toBeLessThanOrEqual(4000);
  expect(page.status).toBe('partial');
  expect(page).not.toHaveProperty('key');
});
