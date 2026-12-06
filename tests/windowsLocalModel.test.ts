import { expect, it, vi } from 'vitest';
import { LLAMACPP_NOT_RUNNING, loopbackBaseUrl, probeLlamaServer } from '../src/llm/providers/llamacpp';
it('reports local runtime availability using platform-neutral computer copy', () => {
  expect(LLAMACPP_NOT_RUNNING).toBe('llama-server is not running on this computer');
  expect(() => loopbackBaseUrl('https://example.test')).toThrow('must run on this computer');
});
it('refuses a remote local-runtime URL without issuing a health request', async () => {
  const fetchImpl = vi.fn<typeof fetch>();
  expect(await probeLlamaServer({ baseUrl: 'https://example.test', fetchImpl })).toBe('not-running');
  expect(fetchImpl).not.toHaveBeenCalled();
});
