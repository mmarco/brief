export type NavigationVisitStateStore = {
  get<T>(visitId: string, slot: string): T | undefined;
  set<T>(visitId: string, slot: string, value: T): void;
  update<T>(visitId: string, slot: string, change: (current: T | undefined) => T | undefined): void;
  retain(visitIds: ReadonlySet<string>): void;
};

export function createNavigationVisitState(): NavigationVisitStateStore {
  const values = new Map<string, Map<string, unknown>>();
  let live = new Set<string>();
  const get = <T>(visitId: string, slot: string): T | undefined => values.get(visitId)?.get(slot) as T | undefined;
  return {
    get,
    set<T>(visitId: string, slot: string, value: T): void {
      if (!live.has(visitId)) return;
      let slots = values.get(visitId);
      if (!slots) {
        slots = new Map();
        values.set(visitId, slots);
      }
      slots.set(slot, value);
    },
    update<T>(visitId: string, slot: string, change: (current: T | undefined) => T | undefined): void {
      if (!live.has(visitId)) return;
      const next = change(get<T>(visitId, slot));
      if (next === undefined) values.get(visitId)?.delete(slot);
      else this.set(visitId, slot, next);
    },
    retain(visitIds: ReadonlySet<string>): void {
      live = new Set(visitIds);
      for (const id of values.keys()) if (!live.has(id)) values.delete(id);
    },
  };
}
