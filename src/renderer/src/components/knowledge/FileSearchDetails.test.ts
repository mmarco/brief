// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import type { FileEvidence } from '../../../../shared/web/fileIndex';
import { FileSearchDetails } from './KnowledgeFilePreview';

vi.mock('../../lib/platform', () => ({ rendererRevealLabel: () => 'Reveal' }));

describe('FileSearchDetails', () => {
  it('shows exact page fields and labels a visual vector as an embedding', () => {
    const document = {
      id: 'f',
      revision: 'r',
      page: 1,
      pageCount: 5,
      title: 'Report',
      source: 'added',
      recordId: null,
      accountId: null,
      snippet: '',
      matchedBy: 'both' as const,
      pages: [3],
      nativeText: '',
      ocr: '',
      description: '',
      model: 'nomic',
      status: 'partial',
    } satisfies FileEvidence;
    const html = renderToStaticMarkup(
      React.createElement(FileSearchDetails, {
        page: 3,
        pdf: true,
        document,
        inspection: {
          state: 'partial',
          pageCount: 5,
          chunks: [{ field: 'OCR', text: 'Gate 7', embedded: true }],
          evidence: {
            id: 'f',
            revision: 'r',
            page: 3,
            pageCount: 5,
            title: 'Report',
            source: 'added',
            recordId: null,
            accountId: null,
            snippet: '',
            matchedBy: 'both',
            pages: [3],
            nativeText: '',
            ocr: 'Gate 7',
            description: '',
            model: 'nomic',
            status: 'partial',
            visual: true,
          },
        },
      }),
    );
    expect(html).toContain('Document details');
    expect(html).toContain('Page search details · Page 3');
    expect(html).toContain('OCR');
    expect(html).toContain('Gate 7');
    expect(html).toContain('Visual vector: image or page embedding');
  });
});
