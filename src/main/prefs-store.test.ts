import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { resolveGroupSuggestionRoute } from '../ask/groupSuggestions.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_LLM_SETTINGS, DEFAULT_PREFERENCES } from '../shared/web/types.js';
import { DEFAULT_ASK_SYSTEM_PROMPT, FORMER_ASK_SYSTEM_PROMPTS } from '../shared/web/askPrompt.js';
import {
  addRecentEmoji,
  readPrefs,
  updateGroupSuggestionSettings,
  updatePrefs,
  updateSetup,
  writePrefs,
} from './prefs-store.js';
import { DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS } from '../shared/web/contactGroupSuggestions.js';
import { matchingRoutes } from '../shared/web/matchingRoutes.js';

let dir: string;
let path: string;
/** An existing file without consent reads as the defaults with consent not given (v23, D7). */
const LLM_WITHOUT_CONSENT = { ...DEFAULT_LLM_SETTINGS, priorityMatchingConsent: false };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'brief-prefs-'));
  path = join(dir, 'preferences.json');
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('readPrefs', () => {
  it('persists only source download overrides and resets them', () => {
    expect(readPrefs(path).automaticDownloads).toEqual({});
    expect(updatePrefs(path, { automaticDownloads: { slack: 50 } }).automaticDownloads).toEqual({ slack: 50 });
    expect(readPrefs(path).automaticDownloads).toEqual({ slack: 50 });
    expect(updatePrefs(path, { automaticDownloads: { slack: 25 } }).automaticDownloads).toEqual({});
  });

  it('rejects invalid automatic download values without saving them', () => {
    expect(() => updatePrefs(path, { automaticDownloads: { slack: 12 as 25 } })).toThrow();
    expect(readPrefs(path).automaticDownloads).toEqual({});
  });
  it('returns defaults when the file is missing', () => {
    expect(readPrefs(path)).toEqual(DEFAULT_PREFERENCES);
  });

  it('routes fresh Ask and Inbox summaries to free Nemotron on OpenRouter and keeps the ranked matching defaults', () => {
    const llm = readPrefs(path).llm!;
    const { backend, models, efforts } = llm.ask;
    expect(
      resolveGroupSuggestionRoute(
        { backend, modelId: models[backend], llmapiEffort: efforts.llmapi },
        { OPENROUTER_API_KEY: 'test-key' },
      ),
    ).toMatchObject({ ready: true, route: { backend: 'openrouter', modelId: 'nvidia/nemotron-3.5-lightning:free' } });
    expect(matchingRoutes(llm, null)).toEqual({
      shortlist: { provider: 'openrouter', model: 'mongodb/rerank-2.5-lite' },
      classifier: { provider: 'openrouter', kind: 'decision', model: '~typesafe/jev-latest' },
    });
    expect(llm.priorityMatchingConsent).toBe(true);
  });

  it('returns defaults without matching consent when the file is malformed JSON', () => {
    writeFileSync(path, '{not json', 'utf-8');
    expect(readPrefs(path)).toEqual({ ...DEFAULT_PREFERENCES, llm: LLM_WITHOUT_CONSENT });
  });

  it('round-trips a valid v2 preferences file', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 2,
        permissions: {
          contacts: 'granted',
          calendars: 'unprompted',
          full_disk_access: 'denied',
          automation: 'unprompted',
        },
      }),
      'utf-8',
    );
    expect(readPrefs(path)).toEqual({
      // The contacts and calendars keys are read no more (v23).
      permissions: {
        full_disk_access: 'denied',
        automation: 'unprompted',
      },
      // A v2 file predates the LLM block, so it reads as the defaults (D74), with matching and consent on at the
      // upgrade (default-on-matching-at-upgrade).
      llm: { ...DEFAULT_LLM_SETTINGS, ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'anthropic' } },
      sourceEmbeddings: DEFAULT_PREFERENCES.sourceEmbeddings,
      setup: null,
      people: DEFAULT_PREFERENCES.people,
      recentEmoji: [],
      automaticDownloads: {},
    });
  });

  it('migrates v1 (notes) → v2 (full_disk_access) on read', () => {
    // v1 shipped permissions: { contacts, notes }. The Notes connector
    // was the only consumer of the `notes` flag. FDA covers Notes (and
    // soon iMessage + Mail), so we preserve the flag's value under the
    // new TCC-category-keyed name.
    writeFileSync(
      path,
      JSON.stringify({
        version: 1,
        permissions: { contacts: 'granted', notes: 'granted' },
      }),
      'utf-8',
    );
    const prefs = readPrefs(path);
    expect(prefs.permissions.full_disk_access).toBe('granted');
    // automation was not in v1; it defaults to unprompted. contacts is read no more (v23).
    expect(prefs.permissions.automation).toBe('unprompted');
    expect(prefs.permissions).not.toHaveProperty('contacts');
  });

  it('fills in missing per-TCC-category permissions with unprompted', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 2,
        permissions: { automation: 'granted' },
      }),
      'utf-8',
    );
    const prefs = readPrefs(path);
    expect(prefs.permissions.automation).toBe('granted');
    expect(prefs.permissions.full_disk_access).toBe('unprompted');
  });

  it('preserves fda_check_pending across reads', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 2,
        permissions: DEFAULT_PREFERENCES.permissions,
        fda_check_pending: true,
      }),
      'utf-8',
    );
    expect(readPrefs(path).fda_check_pending).toBe(true);
  });
});

describe('writePrefs', () => {
  it('writes a file that includes the version 12 field', () => {
    writePrefs(path, {
      permissions: {
        full_disk_access: 'unprompted',
        automation: 'granted',
      },
    });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.permissions.automation).toBe('granted');
    expect(onDisk.permissions.full_disk_access).toBe('unprompted');
  });

  it('readPrefs round-trips writePrefs', () => {
    const prefs: Parameters<typeof writePrefs>[1] = {
      permissions: {
        full_disk_access: 'granted',
        automation: 'unprompted',
      },
    };
    writePrefs(path, prefs);
    expect(readPrefs(path)).toEqual({
      ...prefs,
      llm: LLM_WITHOUT_CONSENT,
      sourceEmbeddings: DEFAULT_PREFERENCES.sourceEmbeddings,
      setup: null,
      people: DEFAULT_PREFERENCES.people,
      recentEmoji: [],
      automaticDownloads: {},
    });
  });
});

it('defaults the independent source model to disabled Nomic and validates stored intent', () => {
  expect(readPrefs(path).sourceEmbeddings).toEqual({
    enabled: false,
    selectedModel: 'nomic-embed-text-v1.5',
    activeModel: null,
    pendingModel: null,
  });
  writeFileSync(
    path,
    JSON.stringify({ version: 5, permissions: DEFAULT_PREFERENCES.permissions, semanticSearch: 'on' }),
  );
  expect(readPrefs(path)).toMatchObject({
    sourceEmbeddings: { enabled: false, selectedModel: 'nomic-embed-text-v1.5', activeModel: null },
  });
  writeFileSync(
    path,
    JSON.stringify({
      version: 6,
      permissions: DEFAULT_PREFERENCES.permissions,
      sourceEmbeddings: { enabled: true, selectedModel: 'unknown', activeModel: 'nomic-embed-text-v1.5' },
    }),
  );
  expect(readPrefs(path).sourceEmbeddings).toEqual({
    enabled: true,
    selectedModel: 'nomic-embed-text-v1.5',
    activeModel: 'nomic-embed-text-v1.5',
    pendingModel: null,
  });
  writeFileSync(
    path,
    JSON.stringify({
      version: 6,
      permissions: DEFAULT_PREFERENCES.permissions,
      sourceEmbeddings: { enabled: true, selectedModel: 'nomic-embed-text-v1.5', activeModel: 'unknown' },
    }),
  );
  expect(readPrefs(path).sourceEmbeddings).toEqual({
    enabled: false,
    selectedModel: 'nomic-embed-text-v1.5',
    activeModel: null,
    pendingModel: null,
  });
  // basic-rag-search: a retired Qwen selection reads as Nomic, disabled, with the notice flag.
  writeFileSync(
    path,
    JSON.stringify({
      version: 6,
      permissions: DEFAULT_PREFERENCES.permissions,
      sourceEmbeddings: {
        enabled: false,
        selectedModel: 'qwen3-embedding-8b',
        activeModel: null,
        pendingModel: 'qwen3-embedding-8b',
      },
    }),
  );
  expect(readPrefs(path).sourceEmbeddings).toEqual({
    enabled: false,
    selectedModel: 'nomic-embed-text-v1.5',
    activeModel: null,
    pendingModel: null,
    qwenRetired: true,
  });
  writeFileSync(
    path,
    JSON.stringify({
      version: 6,
      permissions: DEFAULT_PREFERENCES.permissions,
      sourceEmbeddings: {
        enabled: true,
        selectedModel: 'qwen3-embedding-8b',
        activeModel: 'qwen3-embedding-8b',
        pendingModel: null,
      },
    }),
  );
  expect(readPrefs(path).sourceEmbeddings).toEqual({
    enabled: false,
    selectedModel: 'nomic-embed-text-v1.5',
    activeModel: null,
    pendingModel: null,
    qwenRetired: true,
  });
});

describe('updatePrefs', () => {
  it('merges over disk state', () => {
    writePrefs(path, DEFAULT_PREFERENCES);
    const after = readPrefs(path);
    expect(after.permissions).toEqual(DEFAULT_PREFERENCES.permissions);
  });

  it('partial permissions patch keeps unspecified TCC categories', () => {
    writePrefs(path, {
      permissions: {
        full_disk_access: 'unprompted',
        automation: 'granted',
      },
    });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const after = readPrefs(path);
    expect(after.permissions.automation).toBe('granted');
    expect(after.permissions.full_disk_access).toBe('granted');
  });

  it('sets fda_check_pending when patch includes true', () => {
    updatePrefs(path, { fda_check_pending: true });
    expect(readPrefs(path).fda_check_pending).toBe(true);
  });

  it('clears fda_check_pending when patch includes false', () => {
    updatePrefs(path, { fda_check_pending: true });
    updatePrefs(path, { fda_check_pending: false });
    expect(readPrefs(path).fda_check_pending).toBeUndefined();
  });

  it('creates the file when missing', () => {
    expect(existsSync(path)).toBe(false);
    updatePrefs(path, { fda_check_pending: true });
    expect(existsSync(path)).toBe(true);
  });
});

it('drops the retired QMD consent key while preserving current source model intent', () => {
  writeFileSync(
    path,
    JSON.stringify({
      version: 6,
      permissions: DEFAULT_PREFERENCES.permissions,
      semanticSearch: 'on',
      sourceEmbeddings: {
        enabled: false,
        selectedModel: 'nomic-embed-text-v1.5',
        activeModel: null,
        pendingModel: null,
      },
    }),
  );
  expect(readPrefs(path)).not.toHaveProperty('semanticSearch');
  updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
  expect(JSON.parse(readFileSync(path, 'utf-8'))).not.toHaveProperty('semanticSearch');
});

describe('per-feature LLM settings (PREFS_VERSION 5, D74)', () => {
  it('a v4 file reads as Anthropic for every feature, with the shipped prompt', () => {
    writeFileSync(path, JSON.stringify({ version: 4, permissions: DEFAULT_PREFERENCES.permissions }), 'utf-8');
    expect(readPrefs(path).llm).toEqual({
      ...DEFAULT_LLM_SETTINGS,
      ask: { ...DEFAULT_LLM_SETTINGS.ask, backend: 'anthropic' },
    });
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
  });

  it('keeps stored values and falls back field by field on junk', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 5,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: { provider: 'local', modelId: '  llama3.1:8b  ', systemPrompt: 'Answer briefly.' },
          briefs: { provider: 'sideways', modelId: '   ' },
        },
      }),
      'utf-8',
    );
    const llm = readPrefs(path).llm!;
    // v5–v10 stored a provider: 'local' reads as the Ollama vendor with no model saved (v24, D5).
    expect(llm.ask).toEqual({
      backend: 'ollama',
      models: DEFAULT_LLM_SETTINGS.ask.models,
      efforts: { llmapi: null },
      systemPrompt: 'Answer briefly.',
    });
    // A saved Briefs entry is ignored (v13).
    expect(llm).not.toHaveProperty('briefs');
  });

  it('reads an empty prompt as the shipped one, so no call goes out uninstructed', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 5,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: { ask: { provider: 'anthropic', modelId: null, systemPrompt: '   ' } },
      }),
      'utf-8',
    );
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
  });

  it('patches only the fields it names', () => {
    updatePrefs(path, { llm: { ask: { backend: 'ollama', models: { ollama: 'qwen3:14b' } } } });
    updatePrefs(path, { llm: { ask: { models: { anthropic: 'claude-haiku-4-5' } } } });
    const llm = readPrefs(path).llm!;
    expect(llm.ask).toMatchObject({
      backend: 'ollama',
      models: { anthropic: 'claude-haiku-4-5', llmapi: null, ollama: 'qwen3:14b' },
    });
    expect(llm.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
  });

  it('keeps an edited prompt across unrelated patches, and Reset to default restores it', () => {
    updatePrefs(path, { llm: { ask: { systemPrompt: 'Cite everything.' } } });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe('Cite everything.');
    updatePrefs(path, { llm: { ask: { systemPrompt: DEFAULT_ASK_SYSTEM_PROMPT } } });
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
  });
});

describe('Ask backends (PREFS_VERSION 11, mcp-tool-ask)', () => {
  it('reads a v10 file: provider becomes the backend, question filters and the source maximum are dropped', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 10,
        permissions: DEFAULT_PREFERENCES.permissions,
        features: { ask: true },
        llm: {
          ask: { provider: 'anthropic', modelId: 'claude-opus-5', systemPrompt: 'Mine.', sources: { maxSources: 20 } },
          briefs: { provider: 'local', modelId: null },
          queryFilters: { enabled: true, modelId: 'qwen3:14b', systemPrompt: 'label' },
          askRerank: { enabled: true },
        },
      }),
    );
    const prefs = readPrefs(path);
    expect(prefs.llm).toEqual({
      ask: {
        backend: 'anthropic',
        models: { ...DEFAULT_LLM_SETTINGS.ask.models, anthropic: 'claude-opus-5' },
        efforts: { llmapi: null },
        systemPrompt: 'Mine.',
      },
      priorityMatching: true,
      decisionModels: DEFAULT_LLM_SETTINGS.decisionModels,
      matchingModels: DEFAULT_LLM_SETTINGS.matchingModels,
      shortlistModel: null,
      priorityMatchingConsent: true,
    });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm).not.toHaveProperty('queryFilters');
    expect(onDisk.llm.ask).not.toHaveProperty('sources');
  });

  it("replaces a saved former default prompt with today's, and keeps an edited one", () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 10,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: { ask: { provider: 'anthropic', systemPrompt: FORMER_ASK_SYSTEM_PROMPTS[0] } },
      }),
    );
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
    expect(DEFAULT_ASK_SYSTEM_PROMPT).not.toContain('<source>');
  });

  it('reads an unknown saved backend as OpenRouter with a note, and a save of a known backend clears it', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 15,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: {
            backend: 'codex',
            models: { anthropic: null, llmapi: 'gpt-6-sol', llamacpp: 'bonsai-ptq1' },
            systemPrompt: 'x',
          },
        },
      }),
    );
    expect(readPrefs(path).llm?.ask).toEqual({
      backend: 'openrouter',
      models: { ...DEFAULT_LLM_SETTINGS.ask.models, llmapi: 'gpt-6-sol' },
      efforts: { llmapi: null },
      systemPrompt: 'x',
      unavailableBackend: 'codex',
    });
    updatePrefs(path, { llm: { ask: { backend: 'llmapi' } } });
    expect(readPrefs(path).llm?.ask).toEqual({
      backend: 'llmapi',
      models: { ...DEFAULT_LLM_SETTINGS.ask.models, llmapi: 'gpt-6-sol' },
      efforts: { llmapi: null },
      systemPrompt: 'x',
    });
  });

  it('keeps a model per backend: switching backends keeps both, null returns to the default, a bad Ollama name keeps the current one', () => {
    updatePrefs(path, {
      llm: {
        ask: { models: { anthropic: 'claude-opus-5', llmapi: null, ollama: 'qwen3:14b' } },
      },
    });
    updatePrefs(path, { llm: { ask: { backend: 'ollama' } } });
    expect(readPrefs(path).llm?.ask.models).toEqual({
      ...DEFAULT_LLM_SETTINGS.ask.models,
      anthropic: 'claude-opus-5',
      ollama: 'qwen3:14b',
    });
    updatePrefs(path, { llm: { ask: { models: { ollama: 'has spaces in it' } } } });
    expect(readPrefs(path).llm?.ask.models.ollama).toBe('qwen3:14b');
    updatePrefs(path, { llm: { ask: { models: { anthropic: null } } } });
    expect(readPrefs(path).llm?.ask.models).toEqual({
      ...DEFAULT_LLM_SETTINGS.ask.models,
      ollama: 'qwen3:14b',
    });
  });

  it('ignores a patch for a backend this build does not know', () => {
    updatePrefs(path, { llm: { ask: { models: { codex: 'gpt-5' } as never } } });
    expect(readPrefs(path).llm?.ask.models).toEqual(DEFAULT_LLM_SETTINGS.ask.models);
  });
});

describe('no Ask switch (PREFS_VERSION 12, ask-always-on)', () => {
  it('ignores a saved features.ask, on or off, and no longer writes it', () => {
    for (const ask of [true, false]) {
      writeFileSync(
        path,
        JSON.stringify({ version: 11, permissions: DEFAULT_PREFERENCES.permissions, features: { ask } }),
      );
      expect(readPrefs(path)).not.toHaveProperty('features');
      updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
      const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
      expect(onDisk.version).toBe(26);
      expect(onDisk).not.toHaveProperty('features');
    }
  });
});

describe('Ollama Ask replaced by llama.cpp (PREFS_VERSION 15, replace-ollama-ask-with-bonsai)', () => {
  it('reads a v14 file with Ollama selected as the Ollama vendor with no model saved, keeping the Claude model', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 14,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: {
            backend: 'ollama',
            models: { anthropic: 'claude-opus-5', ollama: 'qwen2.5:14b' },
            systemPrompt: 'Mine.',
          },
        },
      }),
    );
    expect(readPrefs(path).llm?.ask).toEqual({
      backend: 'ollama',
      models: { ...DEFAULT_LLM_SETTINGS.ask.models, anthropic: 'claude-opus-5' },
      efforts: { llmapi: null },
      systemPrompt: 'Mine.',
    });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm.ask).toEqual({
      backend: 'ollama',
      models: { ...DEFAULT_LLM_SETTINGS.ask.models, anthropic: 'claude-opus-5' },
      efforts: { llmapi: null },
      systemPrompt: 'Mine.',
    });
  });

  it('reads a v14 file with Claude selected unchanged', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 14,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: {
            backend: 'anthropic',
            models: { anthropic: 'claude-opus-5', ollama: 'qwen2.5:14b' },
            systemPrompt: 'Mine.',
          },
        },
      }),
    );
    expect(readPrefs(path).llm?.ask).toEqual({
      backend: 'anthropic',
      models: { ...DEFAULT_LLM_SETTINGS.ask.models, anthropic: 'claude-opus-5' },
      efforts: { llmapi: null },
      systemPrompt: 'Mine.',
    });
  });
});

describe('LLM API model slot (PREFS_VERSION 16, add-llmapi-ask-backend)', () => {
  it('reads a v15 file with Claude selected unchanged, with no LLM API model, and the next save writes v16', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 15,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: {
            backend: 'anthropic',
            models: { anthropic: 'claude-opus-5', llamacpp: 'bonsai-ptq1' },
            systemPrompt: 'Mine.',
          },
        },
      }),
    );
    expect(readPrefs(path).llm?.ask).toEqual({
      backend: 'anthropic',
      models: { ...DEFAULT_LLM_SETTINGS.ask.models, anthropic: 'claude-opus-5' },
      efforts: { llmapi: null },
      systemPrompt: 'Mine.',
    });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm.ask.models).toEqual({
      ...DEFAULT_LLM_SETTINGS.ask.models,
      anthropic: 'claude-opus-5',
    });
  });

  it('reads a v15 file with Bonsai selected as the Ollama vendor', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 15,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: { backend: 'llamacpp', models: { anthropic: null, llamacpp: null }, systemPrompt: 'Mine.' },
        },
      }),
    );
    expect(readPrefs(path).llm?.ask).toEqual({
      backend: 'ollama',
      models: DEFAULT_LLM_SETTINGS.ask.models,
      efforts: { llmapi: null },
      systemPrompt: 'Mine.',
    });
  });

  it('reads a saved LLM API choice, trimming its model and reading a blank one as the default', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 16,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: {
            backend: 'llmapi',
            models: { anthropic: null, llmapi: '  gpt-6-sol ', llamacpp: null },
            systemPrompt: 'Mine.',
          },
        },
      }),
    );
    expect(readPrefs(path).llm?.ask).toMatchObject({ backend: 'llmapi', models: { llmapi: 'gpt-6-sol' } });
    writeFileSync(
      path,
      JSON.stringify({
        version: 16,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: { backend: 'llmapi', models: { anthropic: null, llmapi: '  ', llamacpp: null }, systemPrompt: 'Mine.' },
        },
      }),
    );
    expect(readPrefs(path).llm?.ask).toMatchObject({ backend: 'llmapi', models: { llmapi: null } });
  });

  it("keeps each backend's model when switching between the three", () => {
    updatePrefs(path, {
      llm: { ask: { backend: 'llmapi', models: { llmapi: 'gpt-6-sol', anthropic: 'claude-opus-5' } } },
    });
    updatePrefs(path, { llm: { ask: { backend: 'anthropic' } } });
    updatePrefs(path, { llm: { ask: { backend: 'llmapi' } } });
    expect(readPrefs(path).llm?.ask).toMatchObject({
      backend: 'llmapi',
      models: { anthropic: 'claude-opus-5', llmapi: 'gpt-6-sol', ollama: null },
    });
    updatePrefs(path, { llm: { ask: { models: { llmapi: null } } } });
    expect(readPrefs(path).llm?.ask.models.llmapi).toBeNull();
  });
});

describe('Briefs retired (PREFS_VERSION 13, refactor-reliability-foundation)', () => {
  it('reads a v12 file with a Briefs entry: the next save drops the entry', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 12,
        permissions: { ...DEFAULT_PREFERENCES.permissions, full_disk_access: 'granted' },
        llm: {
          ask: { backend: 'ollama', models: { anthropic: null, ollama: 'qwen2.5:14b' }, systemPrompt: 'Mine.' },
          briefs: { provider: 'local', modelId: 'llama3.1:8b' },
        },
      }),
    );
    const prefs = readPrefs(path);
    // The saved Ollama backend reads as the Ollama vendor with no model saved (v24, D5).
    expect(prefs.llm).toEqual({
      ask: {
        backend: 'ollama',
        models: DEFAULT_LLM_SETTINGS.ask.models,
        efforts: { llmapi: null },
        systemPrompt: 'Mine.',
      },
      priorityMatching: true,
      decisionModels: DEFAULT_LLM_SETTINGS.decisionModels,
      matchingModels: DEFAULT_LLM_SETTINGS.matchingModels,
      shortlistModel: null,
      priorityMatchingConsent: true,
    });
    expect(prefs.permissions.full_disk_access).toBe('granted');
    updatePrefs(path, { llm: { ask: { systemPrompt: 'Mine.' } } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm).not.toHaveProperty('briefs');
    expect(onDisk.llm.ask).toEqual({
      backend: 'ollama',
      models: DEFAULT_LLM_SETTINGS.ask.models,
      efforts: { llmapi: null },
      systemPrompt: 'Mine.',
    });
    expect(onDisk.permissions.full_disk_access).toBe('granted');
  });

  it('reads a malformed file as the defaults rather than failing to launch', () => {
    writeFileSync(path, '{not json');
    expect(readPrefs(path)).toEqual({ ...DEFAULT_PREFERENCES, llm: LLM_WITHOUT_CONSENT });
  });
});

describe('LLM API reasoning effort (PREFS_VERSION 17, benchmark-fast-ask-models D3)', () => {
  const v16 = JSON.stringify({
    version: 16,
    permissions: DEFAULT_PREFERENCES.permissions,
    llm: {
      ask: {
        backend: 'llmapi',
        models: { anthropic: null, llmapi: 'gpt-6-luna', llamacpp: null },
        systemPrompt: 'Mine.',
      },
    },
  });

  it('reads a v16 file with no effort chosen, and the next save writes v17', () => {
    writeFileSync(path, v16, 'utf-8');
    expect(readPrefs(path).llm?.ask.efforts).toEqual({ llmapi: null });
    updatePrefs(path, { llm: { ask: { efforts: { llmapi: 'none' } } } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm.ask.efforts).toEqual({ llmapi: 'none' });
    expect(onDisk.llm.ask.models.llmapi).toBe('gpt-6-luna');
  });

  it('clears the effort when the LLM API model changes, keeps it otherwise, and an explicit effort in the same save wins', () => {
    writeFileSync(path, v16, 'utf-8');
    updatePrefs(path, { llm: { ask: { efforts: { llmapi: 'none' } } } });
    updatePrefs(path, { llm: { ask: { systemPrompt: 'Other.' } } });
    expect(readPrefs(path).llm?.ask.efforts.llmapi).toBe('none');
    updatePrefs(path, { llm: { ask: { models: { llmapi: 'gpt-6-luna' } } } });
    expect(readPrefs(path).llm?.ask.efforts.llmapi).toBe('none');
    updatePrefs(path, { llm: { ask: { models: { llmapi: 'gemini-3.5-flash-lite' } } } });
    expect(readPrefs(path).llm?.ask.efforts.llmapi).toBeNull();
    updatePrefs(path, { llm: { ask: { models: { llmapi: 'gpt-6-sol' }, efforts: { llmapi: 'low' } } } });
    expect(readPrefs(path).llm?.ask).toMatchObject({ models: { llmapi: 'gpt-6-sol' }, efforts: { llmapi: 'low' } });
    updatePrefs(path, { llm: { ask: { efforts: { llmapi: null } } } });
    expect(readPrefs(path).llm?.ask.efforts.llmapi).toBeNull();
  });

  it('reads an unknown saved effort as none chosen', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 17,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: {
            backend: 'llmapi',
            models: { anthropic: null, llmapi: null, llamacpp: null },
            efforts: { llmapi: 'turbo' },
            systemPrompt: 'Mine.',
          },
        },
      }),
      'utf-8',
    );
    expect(readPrefs(path).llm?.ask.efforts).toEqual({ llmapi: null });
  });
});

describe('bounded re-searching default (benchmark-fast-ask-models)', () => {
  const MCP_TOOL_ASK_DEFAULT = FORMER_ASK_SYSTEM_PROMPTS.find((p) => p.includes('search again with other words'))!;
  const v16 = (systemPrompt: string) =>
    JSON.stringify({
      version: 16,
      permissions: DEFAULT_PREFERENCES.permissions,
      llm: { ask: { backend: 'llmapi', models: { anthropic: null, llmapi: null, llamacpp: null }, systemPrompt } },
    });

  it('replaces the unedited mcp-tool-ask default, which invited open-ended re-searching', () => {
    expect(MCP_TOOL_ASK_DEFAULT).toContain('search again with other words');
    expect(DEFAULT_ASK_SYSTEM_PROMPT).toContain('try once more with other words');
    writeFileSync(path, v16(MCP_TOOL_ASK_DEFAULT), 'utf-8');
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
  });

  it('keeps an edited copy of it word for word', () => {
    const edited = `${MCP_TOOL_ASK_DEFAULT} Answer in Portuguese.`;
    writeFileSync(path, v16(edited), 'utf-8');
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(edited);
  });
});

describe('question-first default (broaden-ask-tools)', () => {
  const PEOPLE_FIRST_DEFAULT = FORMER_ASK_SYSTEM_PROMPTS.at(-1)!;
  const v17 = (systemPrompt: string) =>
    JSON.stringify({
      version: 17,
      permissions: DEFAULT_PREFERENCES.permissions,
      llm: {
        ask: {
          backend: 'llmapi',
          models: { anthropic: null, llmapi: null, llamacpp: null },
          efforts: { llmapi: null },
          systemPrompt,
        },
      },
    });

  it('replaces the unedited people-first default, and the new one sends no miss back to a Contact', () => {
    expect(PEOPLE_FIRST_DEFAULT).toContain("the person's Contact");
    expect(DEFAULT_ASK_SYSTEM_PROMPT).not.toMatch(/Contact\./);
    expect(DEFAULT_ASK_SYSTEM_PROMPT).toContain('the whole collection');
    writeFileSync(path, v17(PEOPLE_FIRST_DEFAULT), 'utf-8');
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
  });

  it('keeps an edited prompt word for word', () => {
    const edited = `${PEOPLE_FIRST_DEFAULT} Answer in Portuguese.`;
    writeFileSync(path, v17(edited), 'utf-8');
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(edited);
  });
});

describe('memory parked (PREFS_VERSION 14, park-hindsight-memory)', () => {
  const v14 = (systemPrompt: string) =>
    JSON.stringify({
      version: 14,
      permissions: DEFAULT_PREFERENCES.permissions,
      llm: { ask: { backend: 'anthropic', models: { anthropic: null, ollama: null }, systemPrompt } },
      memory: { mode: 'cloud' },
    });

  it("reads the unedited memory-era default as today's default and never keeps a memory key", () => {
    writeFileSync(path, v14(FORMER_ASK_SYSTEM_PROMPTS[0]!), 'utf-8');
    const prefs = readPrefs(path);
    expect(prefs.llm?.ask.systemPrompt).toBe(DEFAULT_ASK_SYSTEM_PROMPT);
    expect(prefs).not.toHaveProperty('memory');
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk).not.toHaveProperty('memory');
  });

  it('keeps a user-edited prompt word for word', () => {
    const edited = `${FORMER_ASK_SYSTEM_PROMPTS[0]!} Always answer in Portuguese.`;
    writeFileSync(path, v14(edited), 'utf-8');
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe(edited);
  });
});

describe('first-run setup (PREFS_VERSION 18, self-contained-mac-install D6)', () => {
  const v17 = JSON.stringify({ version: 17, permissions: DEFAULT_PREFERENCES.permissions });

  it('reads a v17 file with no setup recorded, and the next save writes the current version keeping it null', () => {
    writeFileSync(path, v17, 'utf-8');
    expect(readPrefs(path).setup).toBeNull();
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.setup).toBeNull();
  });

  it('starts a pending setup on the first partial update and merges later ones', () => {
    writeFileSync(path, v17, 'utf-8');
    expect(updateSetup(path, { checked: ['gmail', 'apple-notes'] }, () => 100)).toEqual({
      status: 'pending',
      checked: ['gmail', 'apple-notes'],
      importWindow: null,
      updatedAt: 100,
      startedFrom: 'first-run',
    });
    expect(updateSetup(path, { importWindow: 180 }, () => 200)).toEqual({
      status: 'pending',
      checked: ['gmail', 'apple-notes'],
      importWindow: 180,
      updatedAt: 200,
      startedFrom: 'first-run',
    });
    expect(readPrefs(path).setup).toMatchObject({ importWindow: 180, checked: ['gmail', 'apple-notes'] });
  });

  it('keeps setup through other preference saves', () => {
    updateSetup(path, { status: 'skipped' }, () => 5);
    updatePrefs(path, { llm: { ask: { backend: 'llmapi' } } });
    expect(readPrefs(path).setup).toEqual({
      status: 'skipped',
      checked: [],
      importWindow: null,
      updatedAt: 5,
      startedFrom: 'first-run',
    });
  });

  // Value: protects=first-run-setup "Upgraded profile … Inbox opens as before" and "Relaunch mid-setup"; fails_when=where
  // Setup started is lost or an older record reads as settings-started; seam=updateSetup / readPrefs
  it('records where Setup started on the first update, keeps it after, and reads older records as first-run', () => {
    writeFileSync(path, v17, 'utf-8');
    expect(updateSetup(path, { checked: ['gmail'], startedFrom: 'settings' }, () => 1).startedFrom).toBe('settings');
    expect(updateSetup(path, { importWindow: 90, startedFrom: 'first-run' }, () => 2).startedFrom).toBe('settings');
    expect(readPrefs(path).setup?.startedFrom).toBe('settings');
    writeFileSync(
      path,
      JSON.stringify({
        version: 18,
        permissions: DEFAULT_PREFERENCES.permissions,
        setup: { status: 'pending', checked: [], importWindow: null, updatedAt: 3, startedFrom: 'elsewhere' },
      }),
      'utf-8',
    );
    expect(readPrefs(path).setup?.startedFrom).toBe('first-run');
  });

  it('reads an unknown status, source or window as invalid and drops it', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 18,
        permissions: DEFAULT_PREFERENCES.permissions,
        setup: { status: 'pending', checked: ['gmail', 'fax', 'gmail'], importWindow: 45, updatedAt: 9 },
      }),
      'utf-8',
    );
    expect(readPrefs(path).setup).toEqual({
      status: 'pending',
      checked: ['gmail'],
      importWindow: null,
      updatedAt: 9,
      startedFrom: 'first-run',
    });
    writeFileSync(
      path,
      JSON.stringify({ version: 18, permissions: DEFAULT_PREFERENCES.permissions, setup: { status: 'done' } }),
      'utf-8',
    );
    expect(readPrefs(path).setup).toBeNull();
  });
});

describe('People group suggestions (PREFS_VERSION 19, refresh-people-and-suggest-groups D3)', () => {
  const v18 = (extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      version: 18,
      permissions: DEFAULT_PREFERENCES.permissions,
      llm: { ask: { backend: 'anthropic', models: { anthropic: 'claude-x' }, systemPrompt: 'Ask in Portuguese.' } },
      ...extra,
    });

  it('defaults new profiles off with the shipped prompt and no route consent', () => {
    expect(DEFAULT_PREFERENCES.people).toEqual({
      groupSuggestions: {
        enabled: false,
        instructions: DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS,
        instructionsRevision: 0,
        consentedRoute: null,
        generation: 0,
      },
    });
    expect(readPrefs(path).people).toEqual(DEFAULT_PREFERENCES.people);
  });

  it('reads an upgraded v18 profile with a cloud backend as off, and the next save writes v19', () => {
    writeFileSync(path, v18(), 'utf-8');
    expect(readPrefs(path).people?.groupSuggestions).toEqual({
      enabled: false,
      instructions: DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS,
      instructionsRevision: 0,
      consentedRoute: null,
      generation: 0,
    });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.people.groupSuggestions.enabled).toBe(false);
    // The Ask prompt is untouched.
    expect(readPrefs(path).llm?.ask.systemPrompt).toBe('Ask in Portuguese.');
  });

  it('never reads enablement without a consented route', () => {
    writeFileSync(
      path,
      v18({ version: 19, people: { groupSuggestions: { enabled: true, instructions: 'x', consentedRoute: null } } }),
      'utf-8',
    );
    expect(readPrefs(path).people?.groupSuggestions.enabled).toBe(false);
  });

  it('enables with a route consent, saves instructions with a revision, and keeps Ask settings', () => {
    writeFileSync(path, v18(), 'utf-8');
    const enabled = updateGroupSuggestionSettings(path, { enabled: true, consentedRoute: 'anthropic:claude-x' });
    expect(enabled).toMatchObject({ enabled: true, consentedRoute: 'anthropic:claude-x', generation: 1 });
    const saved = updateGroupSuggestionSettings(path, { instructions: 'Favor project and family groups.' });
    expect(saved).toMatchObject({
      enabled: true,
      instructions: 'Favor project and family groups.',
      instructionsRevision: 1,
      generation: 2,
    });
    expect(readPrefs(path).llm?.ask).toMatchObject({ backend: 'anthropic', systemPrompt: 'Ask in Portuguese.' });
    // Saving while disabled does not enable.
    updateGroupSuggestionSettings(path, { enabled: false });
    expect(updateGroupSuggestionSettings(path, { instructions: 'Only family.' })).toMatchObject({
      enabled: false,
      instructionsRevision: 2,
    });
  });

  it('refuses enablement without a route and a blank prompt, keeping the committed prompt', () => {
    writeFileSync(path, v18(), 'utf-8');
    expect(() => updateGroupSuggestionSettings(path, { enabled: true })).toThrow(/route-consent-required/);
    expect(() => updateGroupSuggestionSettings(path, { instructions: '   \n' })).toThrow(/instructions-required/);
    expect(readPrefs(path).people?.groupSuggestions.instructions).toBe(DEFAULT_GROUP_SUGGESTION_INSTRUCTIONS);
  });

  it('keeps the group settings through other preference saves', () => {
    updateGroupSuggestionSettings(path, { enabled: true, consentedRoute: 'llmapi:default' });
    updatePrefs(path, { llm: { ask: { backend: 'llmapi' } } });
    updateSetup(path, { status: 'skipped' }, () => 5);
    expect(readPrefs(path).people?.groupSuggestions).toMatchObject({ enabled: true, consentedRoute: 'llmapi:default' });
  });
});

describe('recent emoji (PREFS_VERSION 20, add-emoji-reactions-and-picker D7)', () => {
  const ACCOUNT_A = '00000000-0000-4000-8000-00000000000a';
  const ACCOUNT_B = '00000000-0000-4000-8000-00000000000b';

  it('reads as an empty list on a profile without one', () => {
    writeFileSync(path, JSON.stringify({ version: 19, permissions: DEFAULT_PREFERENCES.permissions }), 'utf-8');
    expect(readPrefs(path).recentEmoji).toEqual([]);
    expect(DEFAULT_PREFERENCES.recentEmoji).toEqual([]);
  });

  it('keeps the newest entry first', () => {
    addRecentEmoji(path, { char: '👍' });
    expect(addRecentEmoji(path, { char: '🎉' })).toEqual([{ char: '🎉' }, { char: '👍' }]);
    expect(readPrefs(path).recentEmoji).toEqual([{ char: '🎉' }, { char: '👍' }]);
  });

  it('keeps one entry for a repeated emoji, and tells custom emoji of two accounts apart', () => {
    addRecentEmoji(path, { char: '👍' });
    addRecentEmoji(path, { custom: 'shipit', accountId: ACCOUNT_A });
    addRecentEmoji(path, { char: '🎉' });
    addRecentEmoji(path, { custom: 'shipit', accountId: ACCOUNT_B });
    addRecentEmoji(path, { custom: 'shipit', accountId: ACCOUNT_A });
    expect(addRecentEmoji(path, { char: '👍' })).toEqual([
      { char: '👍' },
      { custom: 'shipit', accountId: ACCOUNT_A },
      { custom: 'shipit', accountId: ACCOUNT_B },
      { char: '🎉' },
    ]);
  });

  it('stops at 24 entries and drops the oldest', () => {
    const chars = [...'😀😃😄😁😆😅🤣😂🙂🙃😉😊😇🥰😍🤩😘😗😚😙😋😛😜🤪😝🤑'];
    for (const char of chars) addRecentEmoji(path, { char });
    const recent = readPrefs(path).recentEmoji ?? [];
    expect(recent).toHaveLength(24);
    expect(recent[0]).toEqual({ char: '🤑' });
    expect(recent).not.toContainEqual({ char: '😀' });
    expect(recent).not.toContainEqual({ char: '😃' });
  });

  it('keeps a custom entry with its account through a write and a read', () => {
    addRecentEmoji(path, { custom: 'shipit', accountId: ACCOUNT_A });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.recentEmoji).toEqual([{ custom: 'shipit', accountId: ACCOUNT_A }]);
    expect(readPrefs(path).recentEmoji).toEqual([{ custom: 'shipit', accountId: ACCOUNT_A }]);
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    expect(readPrefs(path).recentEmoji).toEqual([{ custom: 'shipit', accountId: ACCOUNT_A }]);
  });

  it('drops invalid stored entries and refuses an invalid new one', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 20,
        permissions: DEFAULT_PREFERENCES.permissions,
        recentEmoji: [
          { char: '🎉' },
          { custom: 'shipit' },
          { char: '' },
          'x',
          { char: '🎉', custom: 'a', accountId: ACCOUNT_A },
        ],
      }),
      'utf-8',
    );
    expect(readPrefs(path).recentEmoji).toEqual([{ char: '🎉' }]);
    expect(() => addRecentEmoji(path, { custom: 'ship it', accountId: ACCOUNT_A })).toThrow('invalid-recent-emoji');
    expect(() => addRecentEmoji(path, { char: 'x'.repeat(100) })).toThrow('invalid-recent-emoji');
  });

  it('replaces the list through a patch, with the same limits', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ char: String.fromCodePoint(0x1f600 + i) }));
    const saved = updatePrefs(path, { recentEmoji: [...many, many[0]!] });
    expect(saved.recentEmoji).toHaveLength(24);
    expect(saved.recentEmoji?.[0]).toEqual(many[0]);
  });
});

describe('priority matching switch (PREFS_VERSION 21, add-inbox-priorities D2)', () => {
  it('is on by default, and a v20 file reads it as on', () => {
    expect(DEFAULT_LLM_SETTINGS.priorityMatching).toBe(true);
    writeFileSync(
      path,
      JSON.stringify({
        version: 20,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: { ask: { backend: 'llmapi', models: { llmapi: 'gpt-6-sol' } } },
      }),
      'utf-8',
    );
    const llm = readPrefs(path).llm!;
    expect(llm.priorityMatching).toBe(true);
    expect(llm.ask.backend).toBe('llmapi');
  });

  it('keeps a saved off through a write, a read and unrelated patches', () => {
    updatePrefs(path, { llm: { priorityMatching: false } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm.priorityMatching).toBe(false);
    updatePrefs(path, { llm: { ask: { backend: 'anthropic' } } });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    expect(readPrefs(path).llm?.priorityMatching).toBe(false);
    updatePrefs(path, { llm: { priorityMatching: true } });
    expect(readPrefs(path).llm?.priorityMatching).toBe(true);
  });

  it('reads a value that is not a boolean as on', () => {
    writeFileSync(
      path,
      JSON.stringify({ version: 21, permissions: DEFAULT_PREFERENCES.permissions, llm: { priorityMatching: 'no' } }),
      'utf-8',
    );
    expect(readPrefs(path).llm?.priorityMatching).toBe(true);
  });
});

describe('one AI provider (PREFS_VERSION 22, unify-ai-provider D2)', () => {
  function writeV21(llm: unknown): void {
    writeFileSync(path, JSON.stringify({ version: 21, permissions: DEFAULT_PREFERENCES.permissions, llm }), 'utf-8');
  }

  it('reads a v21 file on Claude as Claude, turns the switch on and has no decision models', () => {
    writeV21({ ask: { backend: 'anthropic', models: { anthropic: 'claude-opus-5-5' } }, priorityMatching: false });
    const llm = readPrefs(path).llm!;
    expect(llm.ask.backend).toBe('anthropic');
    expect(llm.ask.models.anthropic).toBe('claude-opus-5-5');
    expect(llm.ask.models.openai).toBeNull();
    // The upgrade to v24 turns the switch on once (default-on-matching-at-upgrade).
    expect(llm.priorityMatching).toBe(true);
    expect(llm.decisionModels).toEqual({ llmapi: null, openrouter: null, openai: null });
  });

  it('reads a v21 file on LLM API with its model and effort', () => {
    writeV21({ ask: { backend: 'llmapi', models: { llmapi: 'gpt-6-sol' }, efforts: { llmapi: 'none' } } });
    const llm = readPrefs(path).llm!;
    expect(llm.ask.backend).toBe('llmapi');
    expect(llm.ask.models.llmapi).toBe('gpt-6-sol');
    expect(llm.ask.efforts.llmapi).toBe('none');
    expect(llm.priorityMatching).toBe(true);
  });

  it('reads an empty decision model as null and keeps a valid one', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 22,
        permissions: DEFAULT_PREFERENCES.permissions,
        llm: {
          ask: { backend: 'openai', models: { openai: 'gpt-6-luna' } },
          decisionModels: { llmapi: '  ', openrouter: 7, openai: 'gpt-6-luna' },
        },
      }),
      'utf-8',
    );
    const llm = readPrefs(path).llm!;
    expect(llm.ask.backend).toBe('openai');
    expect(llm.ask.models.openai).toBe('gpt-6-luna');
    expect(llm.decisionModels).toEqual({ llmapi: null, openrouter: null, openai: 'gpt-6-luna' });
  });

  it('patches one decision model and keeps the others', () => {
    updatePrefs(path, { llm: { decisionModels: { llmapi: 'gemini-decision-1', openai: 'gpt-6-luna' } } });
    updatePrefs(path, { llm: { decisionModels: { openrouter: '~typesafe/jev-latest' } } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(readPrefs(path).llm?.decisionModels).toEqual({
      llmapi: 'gemini-decision-1',
      openrouter: '~typesafe/jev-latest',
      openai: 'gpt-6-luna',
    });
    updatePrefs(path, { llm: { decisionModels: { llmapi: null } } });
    expect(readPrefs(path).llm?.decisionModels.llmapi).toBeNull();
  });

  it('keeps the decision models when a patch changes the provider only', () => {
    updatePrefs(path, { llm: { decisionModels: { openrouter: 'google/gemini-decision-1' } } });
    updatePrefs(path, { llm: { ask: { backend: 'openai' } } });
    const llm = readPrefs(path).llm!;
    expect(llm.ask.backend).toBe('openai');
    expect(llm.decisionModels.openrouter).toBe('google/gemini-decision-1');
  });
});

describe('preferences version 24 (simplify-ai-provider-settings D5, D9)', () => {
  function writeFile(version: number, llm: unknown): void {
    writeFileSync(path, JSON.stringify({ version, permissions: DEFAULT_PREFERENCES.permissions, llm }), 'utf-8');
  }
  const openRouterStages = {
    priorityReranker: { provider: 'openrouter', model: 'mongodb/rerank-3' },
    priorityClassifier: { provider: 'openrouter', kind: 'decision', model: '~typesafe/jev-latest' },
  };

  it('v23 openrouter both stages keeps consent and models', () => {
    writeFile(23, {
      ask: { backend: 'openrouter', models: { openrouter: 'openai/gpt-6-sol' } },
      ...openRouterStages,
      priorityMatchingConsent: true,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.ask.backend).toBe('openrouter');
    expect(llm.ask.models.openrouter).toBe('openai/gpt-6-sol');
    expect(llm.matchingModels).toEqual({
      ...DEFAULT_LLM_SETTINGS.matchingModels,
      openrouter: { id: '~typesafe/jev-latest', kind: 'decision' },
    });
    expect(llm.shortlistModel).toBe('mongodb/rerank-3');
    expect(llm.priorityMatchingConsent).toBe(true);
    expect(llm).not.toHaveProperty('priorityReranker');
    expect(llm).not.toHaveProperty('priorityClassifier');
  });

  it('v23 openrouter chat classifier keeps its kind', () => {
    writeFile(23, {
      ask: { backend: 'openrouter' },
      priorityClassifier: { provider: 'openrouter', kind: 'chat', model: 'anthropic/claude-sonnet-5' },
      priorityMatchingConsent: true,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.matchingModels.openrouter).toEqual({ id: 'anthropic/claude-sonnet-5', kind: 'chat' });
    expect(llm.shortlistModel).toBeNull();
  });

  it('v23 claude with openrouter matching keeps consent and turns the switch on', () => {
    writeFile(23, {
      ask: { backend: 'anthropic', models: { anthropic: 'claude-opus-5-5' } },
      ...openRouterStages,
      priorityMatchingConsent: true,
      priorityMatching: false,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.ask.backend).toBe('anthropic');
    expect(llm.ask.models.anthropic).toBe('claude-opus-5-5');
    expect(llm.matchingModels).toEqual(DEFAULT_LLM_SETTINGS.matchingModels);
    expect(llm.shortlistModel).toBeNull();
    expect(llm.priorityMatchingConsent).toBe(true);
    expect(llm.priorityMatching).toBe(true);
    // The next matching requests go to Claude, and no longer to OpenRouter.
    expect(matchingRoutes(llm, null)).toEqual({
      shortlist: null,
      classifier: { provider: 'anthropic', kind: 'chat', model: 'claude-sonnet-5' },
    });
  });

  it('v23 classifier on the vendor moves to that vendor', () => {
    writeFile(23, {
      ask: { backend: 'anthropic' },
      priorityReranker: { provider: 'openrouter', model: 'mongodb/rerank-3' },
      priorityClassifier: { provider: 'anthropic', kind: 'chat', model: 'claude-haiku-5-5' },
      priorityMatchingConsent: false,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.matchingModels).toEqual({ ...DEFAULT_LLM_SETTINGS.matchingModels, anthropic: 'claude-haiku-5-5' });
    expect(llm.shortlistModel).toBeNull();
    expect(llm.priorityMatchingConsent).toBe(true);
  });

  it('v23 llamacpp reads as ollama', () => {
    writeFile(23, {
      ask: {
        backend: 'llamacpp',
        models: { anthropic: 'claude-opus-5', llamacpp: 'Ternary-Bonsai-2-27B' },
        systemPrompt: 'Mine.',
      },
      ...openRouterStages,
      priorityMatchingConsent: true,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.ask).toEqual({
      backend: 'ollama',
      models: { ...DEFAULT_LLM_SETTINGS.ask.models, anthropic: 'claude-opus-5' },
      efforts: { llmapi: null },
      systemPrompt: 'Mine.',
    });
    expect(llm.ask.models.ollama).toBeNull();
    expect(llm.matchingModels.ollama).toBeNull();
    expect(llm.shortlistModel).toBeNull();
    expect(llm.priorityMatchingConsent).toBe(true);
  });

  it('saved ollama and local read as ollama', () => {
    // v11 to v14 stored the Ollama backend with an Ollama tag; it is dropped (D5).
    writeFile(14, { ask: { backend: 'ollama', models: { ollama: 'qwen2.5:14b' } } });
    expect(readPrefs(path).llm?.ask).toMatchObject({ backend: 'ollama', models: { ollama: null } });
    writeFile(23, { ask: { backend: 'local' } });
    expect(readPrefs(path).llm?.ask.backend).toBe('ollama');
    // v5 to v10 stored a provider: 'local' was the on-device model.
    writeFile(10, { ask: { provider: 'local', modelId: 'llama3.1:8b' } });
    expect(readPrefs(path).llm?.ask).toMatchObject({ backend: 'ollama', models: { ollama: null } });
  });

  it('v22 explicit decision choice moves to the vendor with matching and consent on', () => {
    writeFile(22, {
      ask: { backend: 'llmapi', models: { llmapi: 'gpt-6-sol' } },
      decisionModels: { llmapi: 'gemini-decision-1' },
      priorityMatching: false,
      priorityMatchingConsent: false,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.matchingModels).toEqual({ ...DEFAULT_LLM_SETTINGS.matchingModels, llmapi: 'gemini-decision-1' });
    expect(llm.priorityMatching).toBe(true);
    expect(llm.priorityMatchingConsent).toBe(true);
  });

  it('v23 matching off and no consent reads both on', () => {
    // Owner decision 2026-12-12 (default-on-matching-at-upgrade): the upgrade turns matching and consent on once.
    writeFile(23, {
      ask: { backend: 'anthropic', models: { anthropic: 'claude-opus-5-5' } },
      priorityMatching: false,
      priorityMatchingConsent: false,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.priorityMatching).toBe(true);
    expect(llm.priorityMatchingConsent).toBe(true);
    // Matching sends to Claude once the Anthropic key is saved in Settings.
    expect(matchingRoutes(llm, null)).toEqual({
      shortlist: null,
      classifier: { provider: 'anthropic', kind: 'chat', model: 'claude-sonnet-5' },
    });
    // The next save writes version 24, so the user's later choices persist.
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm.priorityMatching).toBe(true);
    expect(onDisk.llm.priorityMatchingConsent).toBe(true);
  });

  it('v24 consent off stays off', () => {
    writeFile(24, { ask: { backend: 'anthropic' }, priorityMatching: false, priorityMatchingConsent: false });
    const llm = readPrefs(path).llm!;
    expect(llm.priorityMatching).toBe(false);
    expect(llm.priorityMatchingConsent).toBe(false);
    // A choice after the upgrade persists across saves.
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    expect(readPrefs(path).llm).toMatchObject({ priorityMatching: false, priorityMatchingConsent: false });
  });

  it('v24 openrouter unlisted model keeps its kind', () => {
    writeFile(24, {
      ask: { backend: 'openrouter' },
      matchingModels: { openrouter: { id: 'x/y', kind: 'chat' } },
      shortlistModel: 'amazon/rerank-v1',
      priorityMatchingConsent: true,
    });
    const llm = readPrefs(path).llm!;
    expect(llm.matchingModels.openrouter).toEqual({ id: 'x/y', kind: 'chat' });
    expect(llm.shortlistModel).toBe('amazon/rerank-v1');
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    expect(readPrefs(path).llm).toEqual(llm);
  });

  it('v24 keeps ollama models', () => {
    writeFile(24, {
      ask: { backend: 'ollama', models: { ollama: ' qwen3:14b ' } },
      matchingModels: { ollama: 'gemma4:12b' },
    });
    const llm = readPrefs(path).llm!;
    expect(llm.ask.backend).toBe('ollama');
    expect(llm.ask.models.ollama).toBe('qwen3:14b');
    expect(llm.matchingModels.ollama).toBe('gemma4:12b');
  });

  it('invalid matching model reads as null', () => {
    writeFile(24, {
      ask: { backend: 'ollama', models: { ollama: 'has spaces' } },
      matchingModels: {
        openrouter: { id: 'x/y', kind: 'rerank' },
        anthropic: '  ',
        openai: 7,
        ollama: 'has spaces',
        llmapi: { id: 'jev-latest' },
      },
      shortlistModel: 'llmapi/a-reranker',
      priorityMatchingConsent: 'yes',
    });
    const llm = readPrefs(path).llm!;
    expect(llm.ask.models.ollama).toBeNull();
    expect(llm.matchingModels).toEqual(DEFAULT_LLM_SETTINGS.matchingModels);
    expect(llm.shortlistModel).toBeNull();
    expect(llm.priorityMatchingConsent).toBe(false);
  });

  it('next save writes version 24', () => {
    writeFile(23, { ask: { backend: 'openrouter' }, ...openRouterStages, priorityMatchingConsent: true });
    updatePrefs(path, { permissions: { full_disk_access: 'granted' } });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.llm.matchingModels.openrouter).toEqual({ id: '~typesafe/jev-latest', kind: 'decision' });
    expect(onDisk.llm.shortlistModel).toBe('mongodb/rerank-3');
    expect(onDisk.llm.priorityMatchingConsent).toBe(true);
    expect(onDisk.llm).not.toHaveProperty('priorityReranker');
    expect(onDisk.llm).not.toHaveProperty('priorityClassifier');
  });

  it('fresh profile starts with consent and an unreadable file does not', () => {
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(true);
    writeFileSync(path, '{not json', 'utf-8');
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(false);
    writeFileSync(path, 'null', 'utf-8');
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(false);
    // A file without a version is not an upgrade from a known version.
    writeFileSync(path, '{}', 'utf-8');
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(false);
  });
});

describe('mergeLlm keeps consent on a vendor change (simplify-ai-provider-settings D8)', () => {
  it('vendor change keeps consent', () => {
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(true);
    updatePrefs(path, { llm: { ask: { backend: 'openai' } } });
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(true);
    updatePrefs(path, { llm: { ask: { backend: 'ollama' } } });
    updatePrefs(path, { llm: { ask: { backend: 'anthropic' } } });
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(true);
    updatePrefs(path, { llm: { priorityMatchingConsent: false } });
    updatePrefs(path, { llm: { ask: { backend: 'openrouter' } } });
    expect(readPrefs(path).llm?.priorityMatchingConsent).toBe(false);
  });

  it('matching model patch', () => {
    updatePrefs(path, {
      llm: { matchingModels: { anthropic: 'claude-haiku-5-5', openrouter: { id: 'x/y', kind: 'chat' } } },
    });
    updatePrefs(path, { llm: { matchingModels: { openai: 'gpt-6-luna-mini' } } });
    expect(readPrefs(path).llm?.matchingModels).toEqual({
      ...DEFAULT_LLM_SETTINGS.matchingModels,
      anthropic: 'claude-haiku-5-5',
      openrouter: { id: 'x/y', kind: 'chat' },
      openai: 'gpt-6-luna-mini',
    });
    updatePrefs(path, { llm: { matchingModels: { anthropic: null, ollama: 'has spaces' } } });
    expect(readPrefs(path).llm?.matchingModels).toEqual({
      ...DEFAULT_LLM_SETTINGS.matchingModels,
      openrouter: { id: 'x/y', kind: 'chat' },
      openai: 'gpt-6-luna-mini',
    });
  });

  it('shortlist patch null resets to default', () => {
    updatePrefs(path, { llm: { shortlistModel: 'mongodb/rerank-3' } });
    expect(readPrefs(path).llm?.shortlistModel).toBe('mongodb/rerank-3');
    updatePrefs(path, { llm: { ask: { backend: 'anthropic' } } });
    expect(readPrefs(path).llm?.shortlistModel).toBe('mongodb/rerank-3');
    updatePrefs(path, { llm: { shortlistModel: null } });
    expect(readPrefs(path).llm?.shortlistModel).toBeNull();
  });
});

describe('Contacts and Calendars permissions removed (PREFS_VERSION 23, add-browser-session-sources task 17.10)', () => {
  it('upgrades a v22 file: the contacts and calendars keys are dropped, the other permissions stay', () => {
    writeFileSync(
      path,
      JSON.stringify({
        version: 22,
        permissions: { contacts: 'granted', calendars: 'denied', full_disk_access: 'granted', automation: 'denied' },
      }),
      'utf-8',
    );
    expect(readPrefs(path).permissions).toEqual({ full_disk_access: 'granted', automation: 'denied' });
    updatePrefs(path, { fda_check_pending: false });
    const onDisk = JSON.parse(readFileSync(path, 'utf-8'));
    expect(onDisk.version).toBe(26);
    expect(onDisk.permissions).toEqual({ full_disk_access: 'granted', automation: 'denied' });
  });
});
