import { describe, expect, it } from 'vitest';
import {
  DEFAULT_EMBEDDING_MODEL,
  EMBEDDING_MODEL_IDS,
  EMBEDDING_MODELS,
  RETIRED_EMBEDDING_MODEL_IDS,
  embeddingInput,
  isEmbeddingModelId,
} from './embeddingModels';

describe('search embedding recipe', () => {
  it('is Nomic (768) only, with pinned artifacts; Qwen is retired and cannot be requested', () => {
    expect(DEFAULT_EMBEDDING_MODEL).toBe('nomic-embed-text-v1.5');
    expect(EMBEDDING_MODEL_IDS).toEqual(['nomic-embed-text-v1.5']);
    expect(EMBEDDING_MODELS['nomic-embed-text-v1.5']).toMatchObject({
      tag: 'nomic-embed-text:v1.5',
      dimensions: 768,
      quantization: 'F16',
    });
    for (const recipe of Object.values(EMBEDDING_MODELS))
      for (const digest of [recipe.manifestSha256, recipe.modelLayerSha256, recipe.configLayerSha256])
        expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(isEmbeddingModelId('qwen3-embedding-8b')).toBe(false);
    expect(RETIRED_EMBEDDING_MODEL_IDS).toContain('qwen3-embedding-8b');
    expect(Object.keys(EMBEDDING_MODELS)).toEqual(['nomic-embed-text-v1.5']);
  });
  it("adds Nomic's task prefixes without removing literal user content", () => {
    expect(embeddingInput('nomic-embed-text-v1.5', 'document', 'search_document: text')).toBe(
      'search_document: search_document: text',
    );
    expect(embeddingInput('nomic-embed-text-v1.5', 'query', 'text')).toBe('search_query: text');
  });
});
