/**
 * The local Ask model Brief can provide itself (self-contained-mac-install D5): the pinned file identity main downloads
 * or verifies, and the states Settings and the question box show. Main owns the file, the hash and the llama-server
 * process (src/main/localAskModel.ts); the window only reads `LocalAskModelStatus` and asks for Download, Cancel, Use
 * found file and Start.
 */

/** Ternary Bonsai 2 27B, PQ2_0 packing: the file Prism's llama-server runs (docs/BUILD.md "Local Ask model"). */
export const BONSAI_MODEL = {
  name: 'Ternary Bonsai 2 27B',
  fileName: 'Ternary-Bonsai-2-27B-PQ2_0.gguf',
  url: 'https://huggingface.co/prism-ml/Ternary-Bonsai-2-27B-gguf/resolve/main/Ternary-Bonsai-2-27B-PQ2_0.gguf',
  /** Hugging Face's LFS oid for the file, which is its sha256 (read 2026-10-27). */
  sha256: '3907dc1658db1f78a9826bf8d5bcb8dc65db0d466388937af57f2294fae62ec1',
  bytes: 7_206_168_928,
  /** Where docs/BUILD.md told the owner to download it by hand; used in place after verification, never copied. */
  documentedPath: '~/Models/Ternary-Bonsai-2-27B/Ternary-Bonsai-2-27B-PQ2_0.gguf',
} as const;

/** A model file's identity: what a download fetches and what verification compares. */
export interface LocalModelRecipe {
  name: string;
  fileName: string;
  url: string;
  sha256: string;
  bytes: number;
  documentedPath: string;
}

/**
 * Where the local model stands. `external`: a llama-server Brief did not start answers and is ready (Brief uses it and
 * never stops it). `not-downloaded`: no verified file. `verify-failed`: a downloaded or found file did not match.
 * `starting` / `loading` / `ready`: Brief's own server. `not-running`: nothing answers (Brief's own server stopped or
 * crashed with a verified model present, or, where Brief does not manage the model, the user's server is down).
 */
export type LocalAskState =
  | 'external'
  | 'not-downloaded'
  | 'downloading'
  | 'verifying'
  | 'verify-failed'
  | 'starting'
  | 'loading'
  | 'ready'
  | 'not-running';

export interface LocalAskModelStatus {
  state: LocalAskState;
  /** True when the server is, or would be, Brief's own; false for a server Brief did not start, and on Windows. */
  managed: boolean;
  /** Bytes downloaded or hashed so far; also the kept partial download while not-downloaded. */
  progress: { done: number; total: number } | null;
  /** The documented hand-downloaded file, when one of the right size is there and not known to be wrong. */
  foundPath: string | null;
  /** Why the last action failed, in words for Settings; never a path outside Brief's own model files. */
  error: string | null;
}

/** What the question box says while Brief's own model cannot answer (beside a link to Ask settings). */
export const LOCAL_ASK_BLOCKED_TEXT = {
  'not-downloaded':
    "Bonsai's model isn't downloaded yet. Download it in Settings › AI provider, or choose another provider.",
  downloading:
    "Bonsai's model is still downloading. Ask can answer once it's ready, or choose another provider in Settings › AI provider.",
  verifying:
    "Bonsai's model is being checked. Ask can answer once it's ready, or choose another provider in Settings › AI provider.",
  'verify-failed':
    "Bonsai's model file didn't verify. Retry the download in Settings › AI provider, or choose another provider.",
  'not-running': "Brief's local server isn't running. Start it in Settings › AI provider, or choose another provider.",
} as const satisfies Partial<Record<LocalAskState, string>>;

/**
 * The question box's guidance while Brief's own model cannot answer, or null when it can (or when the server is one
 * Brief does not manage, or the state is unknown: main's error then stays the authority).
 */
export function localAskBlockedText(status: LocalAskModelStatus | null): string | null {
  if (status === null || !status.managed) return null;
  const blocked: Partial<Record<LocalAskState, string>> = LOCAL_ASK_BLOCKED_TEXT;
  return blocked[status.state] ?? null;
}

/** "7.2 GB": decimal gigabytes, as macOS Finder reports file sizes. */
export function formatGigabytes(bytes: number): string {
  return `${(bytes / 1e9).toFixed(1)} GB`;
}
