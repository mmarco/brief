/** Transient evidence from one verified member's own conversation catalog. */
export interface ChatSample {
  id: string;
  kind: string;
  latest: string;
  at: number;
  horizon: string;
  bookmark: string;
  read: boolean;
}
export interface ChatPosition {
  id: string;
  through: number;
  latest: number;
  marked?: number;
}

function messageTime(id: string): number {
  return /^[1-9]\d{12}$/.test(id) ? Number(id) : NaN;
}

function sameSample(a: ChatSample, b: ChatSample): boolean {
  const fields = ['id', 'kind', 'latest', 'at', 'horizon', 'bookmark', 'read'] as const;
  return fields.every((field) => a[field] === b[field]);
}

export function verifyChatPosition(first: ChatSample, second: ChatSample, now: number): ChatPosition | null {
  const { id, kind, latest, at, horizon, bookmark, read } = first;
  if (!sameSample(first, second)) return null;
  if (!id.startsWith('19:') || (kind !== 'Chat' && kind !== 'Meeting')) return null;
  if (messageTime(latest) !== at || at > now) return null;
  // Only the first component identifies a message. The sequence can exceed MAX_SAFE_INTEGER.
  const parts = /^([1-9]\d{12});\d+;(\d+)$/.exec(horizon);
  if (!parts) return null;
  const through = Number(parts[1]);
  if (through > at) return null;
  // Mark chat unread leaves the read horizon in place. Only the observed last-message
  // bookmark can reverse it. A cleared bookmark has a zero first component.
  if (bookmark !== '') {
    const mark = /^(0|[1-9]\d{12});[1-9]\d{12};(\d+)$/.exec(bookmark);
    if (!mark) return null;
    if (mark[1] !== '0') {
      if (read || through !== at || Number(mark[1]) + 1 !== at || mark[2] !== parts[2]) return null;
      return { id, through: at - 1, latest: at, marked: at };
    }
  }
  if ((through === at) !== read) return null;
  return { id, through, latest: at };
}
export function readAtPosition(position: ChatPosition, id: string, sentAt: number): boolean | undefined {
  if (messageTime(id) !== sentAt || sentAt > position.latest) return undefined;
  return sentAt <= position.through;
}
export function stablePositions(
  before: readonly ChatSample[],
  after: readonly ChatSample[],
  now: number,
): Map<string, ChatPosition> {
  const prior = new Map(before.map((s) => [s.id, s]));
  const result = new Map<string, ChatPosition>();
  for (const sample of after) {
    const first = prior.get(sample.id);
    const p = first && verifyChatPosition(first, sample, now);
    if (p) result.set(p.id, p);
  }
  return result;
}
