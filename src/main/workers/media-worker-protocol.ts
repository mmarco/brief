import type { SourceFileIdentity } from '../storage/sourceFileSafety';
import type { SourcePreviewType } from '../../shared/node/sourceFileType';
export interface MediaOriginal {
  root: string;
  account: string;
  relative: string;
  identity: SourceFileIdentity;
  digest: string;
}
export type MediaWork =
  | { type: 'stage'; original: MediaOriginal; directory: string; limit: number }
  | { type: 'verify'; original: MediaOriginal; limit: number }
  | { type: 'recognize'; original: MediaOriginal; mime: string | null; uti: string | null }
  /** The first frame of a saved custom emoji as a PNG at `output` (add-slack-custom-emoji-images D6). */
  | { type: 'still'; input: string; output: string }
  | {
      type: 'image';
      input: string;
      output: string;
      conversion: 'heif' | 'tiff' | 'svg' | 'native';
      page: number;
      font: string;
      edge?: number;
    };
export interface PreparedImage {
  mimeType: 'image/png' | 'image/jpeg';
  pages: number;
  page: number;
  width: number;
  height: number;
  limited: boolean;
}
export type MediaWorkerValue = string | SourcePreviewType | PreparedImage | null;
export type MediaWorkerReply =
  { id: number; type: 'result'; value: MediaWorkerValue } | { id: number; type: 'error'; code: string };
export type MediaWorkerRequest = MediaWork & { id: number };
