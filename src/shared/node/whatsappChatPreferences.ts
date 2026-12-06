/** Pinned wacli v0.19.0 internal/app/chat_state.go: 0, -1, or Unix seconds. */
export interface WhatsappChatPreference {
  jid: string;
  state: 'unmuted' | 'until' | 'permanent' | null;
  until: number | null;
}
export function whatsappMutePreference(jid: string, value: unknown): WhatsappChatPreference {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return { jid, state: null, until: null };
  if (value === 0) return { jid, state: 'unmuted', until: null };
  if (value === -1) return { jid, state: 'permanent', until: null };
  if (value > 0 && value <= 8_640_000_000_000) return { jid, state: 'until', until: value * 1000 };
  return { jid, state: null, until: null };
}
