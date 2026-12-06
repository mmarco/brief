import { expect, it, vi } from 'vitest';
import { createRuntime } from './runtime';

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
}

it('restores one deployment, rejects incompatible data, and resets only its own overlay', () => {
  const storage = memory(),
    notice = vi.fn();
  const open = (path = '/pm/') => createRuntime(storage, path, notice);
  open().write('draft', 'launch gate');
  expect(open().read('draft', '')).toBe('launch gate');
  expect(open('/other/').read('draft', '')).toBe('');
  open('/other/').write('draft', 'other');
  open().reset();
  expect(open().read('draft', '')).toBe('');
  expect(open('/other/').read('draft', '')).toBe('other');
  storage.setItem('brief-sandbox:/pm/', '{"version":0}');
  expect(open().read('draft', '')).toBe('');
  expect(notice).toHaveBeenCalled();
});

it('keeps working in memory when storage refuses writes and unsubscribes listeners', () => {
  const notice = vi.fn(),
    heard = vi.fn();
  const runtime = createRuntime(
    {
      ...memory(),
      setItem() {
        throw Error('unavailable');
      },
    },
    '/',
    notice,
  );
  runtime.write('read', true);
  expect(runtime.read('read', false)).toBe(true);
  expect(notice).toHaveBeenCalled();
  const off = runtime.subscribe('onConnectorStatusChanged', heard);
  runtime.emit('onConnectorStatusChanged', undefined);
  off();
  runtime.emit('onConnectorStatusChanged', undefined);
  expect(heard).toHaveBeenCalledTimes(1);
});
