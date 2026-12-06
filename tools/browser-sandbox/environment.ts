import type { SandboxRuntime } from './runtime';

// Renderer preferences normally use origin-wide localStorage. Store only the sandbox copy in this tab.
export function installBrowserEnvironment(runtime: SandboxRuntime, now: number) {
  const values = () => runtime.read<Record<string, string>>('rendererPreferences', {});
  const local: Storage = {
    get length() {
      return Object.keys(values()).length;
    },
    clear() {
      runtime.write('rendererPreferences', {});
    },
    getItem(key) {
      const data = values();
      return Object.hasOwn(data, key) ? data[key]! : null;
    },
    key(index) {
      return Object.keys(values())[index] ?? null;
    },
    removeItem(key) {
      const data = values();
      delete data[key];
      runtime.write('rendererPreferences', data);
    },
    setItem(key, value) {
      runtime.write('rendererPreferences', { ...values(), [String(key)]: String(value) });
    },
  };
  Object.defineProperty(window, 'localStorage', { configurable: true, value: local });
  // Calendar dates and relative labels use the same fictional day. Timers still use the browser clock.
  const WallDate = Date;
  const elapsed = performance.now(),
    clock = () => now + Math.floor(performance.now() - elapsed);
  window.Date = new Proxy(WallDate, {
    construct(target, args, type) {
      return Reflect.construct(target, args.length ? args : [clock()], type);
    },
    apply() {
      return new WallDate(clock()).toString();
    },
    get(target, key, receiver) {
      return key === 'now' ? clock : Reflect.get(target, key, receiver);
    },
  });
}
