import { describe, expect, it, vi } from 'vitest';
import { requireSourceOperation, requireSourceRequest, nativeAppleBoot } from './capabilities';
import { SOURCE_DESCRIPTOR_KINDS, type SourceKind } from '../../shared/web/sourceDescriptors';
import { bootConnectorPlan } from '../bootConnectors';
import { buildSourceModules, PLANNED_BOOT_ORDER } from '../sources/registry';
import type { SourceModule } from '../sources/module';
import { createSourcesIpc, type SourceOperations } from '../ipc/sources';
import { registered } from '../ipc/testing/registered';
import { IpcArgumentError, registerAll } from '../ipc/registry';
import type { Handlers } from '../ipc/registry';
import { REQUESTS } from '../../shared/web/ipc/contract';

const APPLE = ['apple-mail', 'apple-notes', 'apple-calendar', 'apple-contacts', 'imessage'] as const;
const OPERATIONS = ['connect', 'reimport', 'native-open', 'permission', 'send'] as const;
const facts = {
  contactsBinding: true,
  contactsEnabled: true,
  permissions: { contacts: 'granted' as const, calendars: 'granted' as const },
  calendarEnabled: true,
  mailConnected: true,
  mailConfigExists: true,
  imessageEnabled: true,
};

describe('main source platform boundary', () => {
  for (const source of APPLE)
    for (const operation of OPERATIONS) {
      it('rejects Windows ' + source + ' ' + operation + ' with a fixed code', () => {
        expect(() => requireSourceOperation('win32', source, operation)).toThrow(/^source-platform-unsupported$/);
        expect(() => requireSourceOperation('darwin', source, operation)).not.toThrow();
      });
    }
  it('allows Gmail but fails closed for unknown host platforms', () => {
    expect(() => requireSourceOperation('win32', 'gmail', 'connect')).not.toThrow();
    expect(() => requireSourceOperation('linux', 'gmail', 'connect')).toThrow('source-platform-unsupported');
  });
  it('does not resolve native boot facts, stores or FDA permission probes on Windows', () => {
    const native = vi.fn(() => facts);
    expect(bootConnectorPlan(native, 'win32')).toEqual([]);
    expect(native).not.toHaveBeenCalled();
    const probe = vi.fn(() => 'fda-granted');
    expect(nativeAppleBoot('win32', probe)).toBeUndefined();
    expect(probe).not.toHaveBeenCalled();
    expect(bootConnectorPlan(native, 'darwin')).toContain('apple-contacts');
    expect(nativeAppleBoot('darwin', probe)).toBe('fda-granted');
  });
});

function modules(calls: string[]): Record<SourceKind, SourceModule> {
  const result = {} as Record<SourceKind, SourceModule>;
  for (const kind of SOURCE_DESCRIPTOR_KINDS)
    result[kind] = {
      kind,
      connect: async () => {
        calls.push('connect:' + kind);
        return { id: kind, status: 'connected' };
      },
      boot: PLANNED_BOOT_ORDER.includes(kind as (typeof PLANNED_BOOT_ORDER)[number]) ? 'planned' : 'detached',
      resume: async () => {
        calls.push('resume:' + kind);
      },
      runScheduled: async () => {
        calls.push('scheduled:' + kind);
        return { state: 'completed' };
      },
      afterReplay: async () => {
        calls.push('housekeeping:' + kind);
      },
      statusExtras: () => ({ retainedData: true }),
      retention: { quiesce: async () => {}, release: () => {}, cleanupFiles: async () => {} },
    };
  return result;
}

it('keeps every stored module while blocking acquisition and skipping Apple boot/housekeeping', async () => {
  const calls: string[] = [];
  const registry = buildSourceModules(modules(calls), 'win32');
  expect(Object.keys(registry)).toHaveLength(13);
  for (const source of APPLE) {
    await expect(registry[source].connect()).rejects.toThrow('source-platform-unsupported');
    await expect(registry[source].runScheduled!('held', 1, 'held')).rejects.toThrow('source-platform-unsupported');
    await registry[source].resume!([]);
    await registry[source].afterReplay!();
    expect(registry[source].statusExtras!()).toEqual({ retainedData: true });
  }
  expect(calls).toEqual([]);
  await expect(registry.gmail.connect()).resolves.toMatchObject({ id: 'gmail', status: 'connected' });
  expect(calls).toEqual(['connect:gmail']);
});

function sourceOps(): SourceOperations {
  return {
    connect: vi.fn(async (id) => ({ id, status: 'connected' as const })),
    statuses: async () => [],
    syncStatus: async () => [],
    whatsappHistory: async () => ({}),
    cancel: (id) => ({ id, status: 'not-connected' }),
    disconnect: async (id) => ({ id, status: 'not-connected' }),
    deleteRetained: async (id) => ({ id, status: 'not-connected' }),
    retryRetention: async () => 'complete',
  };
}
it('refuses forged connect/reimport requests before reaching source operations and keeps strict validation', async () => {
  const ops = sourceOps();
  const invoke = registered(createSourcesIpc(ops), 'win32');
  for (const source of APPLE) {
    expect(() => invoke('connectConnector', source)).toThrow('source-platform-unsupported');
    expect(() => invoke('connectConnector', source, { backfillDays: 30 })).toThrow('source-platform-unsupported');
  }
  expect(ops.connect).not.toHaveBeenCalled();
  expect(() => invoke('connectConnector', 'imessage', { platform: 'darwin' })).toThrow(IpcArgumentError);
  await expect(invoke('connectConnector', 'gmail')).resolves.toMatchObject({ id: 'gmail' });
  expect(ops.connect).toHaveBeenCalledTimes(1);
});

it.each([
  ['probeFda', []],
  ['requestFdaRestart', []],
  ['startFdaWatcher', []],
  ['openExternal', ['x-apple.systempreferences:com.apple.preference.security?Privacy_Contacts']],
  ['imessageStartDraft', [{ accountId: 'held', address: 'person@example.test', service: 'imessage' }]],
  ['imessageSendAction', [{ action: 'check', accountId: 'held', batchId: 'batch', partId: 'part' }]],
  ['openImessageInMessages', [{ kind: 'reply', recordId: 'held' }]],
] as const)('refuses direct %s before a native effect', (name, args) => {
  const effect = vi.fn();
  // Each case supplies the exact declared arguments; only the external effect is replaced.
  const invoke = registered({ [name]: effect } as Partial<Handlers>, 'win32');
  expect(() => invoke(name, ...args)).toThrow('source-platform-unsupported');
  expect(effect).not.toHaveBeenCalled();
});

it('retains registered stored Apple reads and main read lanes', async () => {
  const read = vi.fn(async () => null);
  const invoke = registered({ inspectContent: read }, 'win32');
  await expect(invoke('inspectContent', 'held')).resolves.toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

it('checks sender and tuple validation before platform policy', () => {
  const map = new Map<string, (event: never, ...args: unknown[]) => unknown>();
  const handlers = Object.fromEntries(Object.keys(REQUESTS).map((name) => [name, vi.fn()])) as unknown as Handlers;
  registerAll(
    { handle: (name, fn) => map.set(name, fn as never) },
    handlers,
    {
      rendererUrl: () => 'file:///Brief.app/renderer/index.html',
      isBriefWindow: () => false,
    },
    undefined,
    'win32',
  );
  expect(() => map.get(REQUESTS.connectConnector.channel)!({} as never, 'imessage')).toThrow(/not Brief's window/);
});

describe('the Slack browser sign-in request', () => {
  it('is macOS-only: Windows refuses it with the fixed code', () => {
    const args = [{ signInId: 'browser-attempt-1' }] as const;
    expect(() => requireSourceRequest('win32', 'slackSignInWithBrowser', args)).toThrow('source-platform-unsupported');
    expect(() => requireSourceRequest('darwin', 'slackSignInWithBrowser', args)).not.toThrow();
  });
});
